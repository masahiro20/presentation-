/**
 * 階段の段を、図に描かれた段の線どおりに並べる（Stair.flights）。
 *
 * 3D・段数は、これまで階段の範囲（四角）と種類から段を割り直していた。範囲の奥行を段数で等分するので、図面と比べると
 *  - 上がり切りの 1 段（上の階の床の縁）まで踏板を 1 枚ぶん置いていて、段の線が少しずつずれる
 *  - 折り返しの踊り場が範囲の 4 割しか無く（図は列の幅 910）、段が詰まる・段数が足りない
 *  - 踊り場・回り段を分ける線（斜めの線、踊り場の中央の線）が、折り返しでは 1 枚の踊り場になる
 * ここでは、下の階の図（切断線まで）と上の階の図（その先）の線を合わせて、列ごとの最初の線・最後の線・間隔、曲がり角を分ける線を読み、
 * そのままの位置で持たせる。段数 = 踏面の数 ＋ 上がり切りの 1 段。
 *
 * 線が足りない・段数が階高に合わない（蹴上 150〜230 に入らない）・図に書かれた段数と合わないときは、何もしない（今までの割り方）。
 * 元の動きに戻す切り替え: globalThis.__NO_STAIR_LINES
 */
import type { Floor, Stair, StairFlight, Vec2 } from '../core/types';
import { lowerStairFromUpper } from '../core/stairPlan';
import { cornerStepsOf, effectiveStair, lFlightWidth, stairFrame, wrapFlights } from '../core/stairs';
import { reversedFlights } from '../core/stairFlights';
import { midWallReachesUp } from './stairMidWall';
import type { Seg } from './walls';

type Pt = [number, number];
interface Mark {
  str: string;
  x: number;
  y: number;
}
/** 階段の枠（s = 昇り口の辺からの奥行、t = 昇る人の左手の辺からの幅。mm）で見た線 */
interface L {
  a: Pt;
  b: Pt;
  dashed: boolean;
  /** 塗りの縁（踊り場を 2 枚の塗りに分けた図では、縁が線のように並ぶ。段の線の裏付けにはなるが、それだけでは段と見ない） */
  fill: boolean;
}
type LineSeg = Pick<Seg, 'a' | 'b'> & Partial<Pick<Seg, 'dashed' | 'source'>>;

const trace = (t: string) => (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`  段の線: ${t}`);
const len = (l: L) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);

function toLocal(st: Stair, segs: LineSeg[]): L[] {
  const F = stairFrame(st);
  const q = (p: Vec2): Pt => [(p.x - F.o.x) * F.u.x + (p.y - F.o.y) * F.u.y, (p.x - F.o.x) * F.r.x + (p.y - F.o.y) * F.r.y];
  const out: L[] = [];
  for (const s of segs) {
    const a = q(s.a);
    const b = q(s.b);
    if (Math.max(a[0], b[0]) < -2600 || Math.min(a[0], b[0]) > F.Ls + 1200 || Math.max(a[1], b[1]) < -1200 || Math.min(a[1], b[1]) > F.Lt + 1200) continue;
    out.push({ a, b, dashed: !!s.dashed, fill: s.source === 'fill' });
  }
  return out;
}

/** 列（幅 [w0, w1]）を幅の半分以上渡る線の位置。axis = 0: s の位置（列は s に沿う）、1: t の位置 */
function crossings(lines: L[], axis: 0 | 1, w0: number, w1: number, lo: number, hi: number): number[] {
  const o = (1 - axis) as 0 | 1;
  const at: { v: number; spans: [number, number][] }[] = [];
  for (const l of lines) {
    if (Math.abs(l.a[axis] - l.b[axis]) > 6 || l.dashed) continue;
    const v = (l.a[axis] + l.b[axis]) / 2;
    if (v < lo || v > hi) continue;
    const c0 = Math.max(w0, Math.min(l.a[o], l.b[o]));
    const c1 = Math.min(w1, Math.max(l.a[o], l.b[o]));
    if (c1 - c0 < 60) continue;
    const g = at.find((q) => Math.abs(q.v - v) <= 6);
    if (g) g.spans.push([c0, c1]);
    else at.push({ v, spans: [[c0, c1]] });
  }
  return at
    .filter((q) => {
      let sum = 0;
      let e = -Infinity;
      for (const [c0, c1] of q.spans.sort((m, n) => m[0] - n[0])) {
        sum += Math.max(0, c1 - Math.max(c0, e));
        e = Math.max(e, c1);
      }
      return sum >= (w1 - w0) * 0.5;
    })
    .map((q) => q.v)
    .sort((m, n) => m - n);
}

export interface Ladder {
  from: number;
  to: number;
  n: number;
  pitch: number;
  /** 実際に線のある本数 */
  hits: number;
}

/** 等間隔の段の線の並び。間の 1〜3 本が（切断線・文字で）欠けていても、その先に 2 本以上続けて乗る線があればつなぐ */
export function ladderIn(pos: number[], hint?: number): Ladder | null {
  let best: (Ladder & { err: number }) | null = null;
  const near = (v: number, tol: number) => pos.reduce<number | null>((m, q) => (Math.abs(q - v) <= tol && (m == null || Math.abs(q - v) < Math.abs(m - v)) ? q : m), null);
  for (let i = 0; i < pos.length; i++)
    for (let j = i + 1; j < pos.length && pos[j] - pos[i] <= 310; j++) {
      const p0 = pos[j] - pos[i];
      if (p0 < 180 || (hint && Math.abs(p0 - hint) > hint * 0.07)) continue;
      const p = hint ?? p0;
      const run = [pos[i], pos[j]];
      let k = 1;
      let err = 0;
      for (;;) {
        const last = run[run.length - 1];
        let hit: number | null = null;
        let skip = 1;
        for (; skip <= 4; skip++) {
          const q = near(last + p * skip, skip === 1 ? p * 0.1 : 10 + skip * 4);
          if (q == null) continue;
          if (skip === 1 || near(q + p, 14) != null) {
            hit = q;
            break;
          }
        }
        if (hit == null) break;
        err += Math.abs(hit - last - p * skip);
        run.push(hit);
        k += skip;
      }
      const from = run[0];
      const to = run[run.length - 1];
      if (!best || run.length > best.hits || (run.length === best.hits && err < best.err)) best = { from, to, n: k, pitch: (to - from) / k, hits: run.length, err };
    }
  return best && { from: best.from, to: best.to, n: best.n, pitch: best.pitch, hits: best.hits };
}

type Box = { s0: number; s1: number; t0: number; t1: number };

/** 外まわりの折れ線（入る縁の外の端 → 角 → 出る縁の外の端）の上の位置 */
class Rim {
  private acc = [0];
  constructor(private path: Pt[]) {
    for (let i = 0; i + 1 < path.length; i++) this.acc.push(this.acc[i] + Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]));
  }
  get total(): number {
    return this.acc[this.acc.length - 1];
  }
  get corners(): number[] {
    return this.acc.slice(1, -1);
  }
  point(v: number): Pt {
    let i = 0;
    while (i + 2 < this.path.length && v > this.acc[i + 1]) i++;
    const f = (v - this.acc[i]) / (this.acc[i + 1] - this.acc[i] || 1);
    return [this.path[i][0] + (this.path[i + 1][0] - this.path[i][0]) * f, this.path[i][1] + (this.path[i + 1][1] - this.path[i][1]) * f];
  }
  /** 点 p から向き d へ延ばした線が当たる所（角の近くなら角） */
  hit(p: Pt, d: Pt): number | null {
    let best: { k: number; v: number } | null = null;
    for (let i = 0; i + 1 < this.path.length; i++) {
      const [a, b] = [this.path[i], this.path[i + 1]];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = d[0] * ey - d[1] * ex;
      if (Math.abs(den) < 1e-6) continue;
      const k = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / den;
      const w = ((a[0] - p[0]) * d[1] - (a[1] - p[1]) * d[0]) / den;
      if (k > 0 && w >= -0.02 && w <= 1.02 && (!best || k < best.k)) best = { k, v: this.acc[i] + Math.max(0, Math.min(1, w)) * (this.acc[i + 1] - this.acc[i]) };
    }
    if (!best) return null;
    const c = this.corners.find((k) => Math.abs(k - best!.v) < 160);
    return c ?? best.v;
  }
}

/** 曲がり角を分ける線 1 本: 外まわりの上の位置 v。weak = 塗りの縁だけ、through = 角の外まで続く線（通り芯・吹抜の×印のことがある） */
interface Ray {
  v: number;
  weak: boolean;
  through: boolean;
}

/**
 * 曲がり角の四角 R の中で、軸（列の間の角。pivot = 軸の点の範囲）から外まわりへ渡る線。
 * 手すりの二重線の所で切れて描かれるので、同じ直線の上の切れ端は合わせて長さを見る。middle = 折り返しの踊り場の中央の線も見る
 */
function raysIn(lines: L[], R: Box, pivot: { s: number; t0: number; t1: number }, rim: Rim, middle: boolean): Ray[] {
  const pad = 40;
  const inR = (p: Pt) => p[0] > R.s0 - 260 && p[0] < R.s1 + pad && p[1] > R.t0 - pad && p[1] < R.t1 + pad;
  const bound = (p: Pt) => Math.min(R.s1 - p[0], p[1] - R.t0, R.t1 - p[1]);
  const groups: { d: Pt; p: Pt; parts: [number, number][]; weak: boolean }[] = [];
  for (const l of lines) {
    const L0 = len(l);
    if (l.dashed || L0 < 60) continue;
    const d: Pt = [(l.b[0] - l.a[0]) / L0, (l.b[1] - l.a[1]) / L0];
    const ang = (Math.atan2(Math.abs(d[1]), Math.abs(d[0])) * 180) / Math.PI;
    const mid = middle && ang < 1 && Math.abs((l.a[1] + l.b[1]) / 2 - (pivot.t0 + pivot.t1) / 2) < 30 && Math.max(l.a[0], l.b[0]) > R.s0 + 60 && Math.min(l.a[0], l.b[0]) < R.s1 - 60;
    if (!mid && (ang < 12 || ang > 78 || !inR(l.a) || !inR(l.b))) continue;
    const g = groups.find((q) => Math.abs(q.d[0] * d[1] - q.d[1] * d[0]) < 0.03 && Math.abs((l.a[0] - q.p[0]) * q.d[1] - (l.a[1] - q.p[1]) * q.d[0]) < 25);
    if (g) {
      const x = [l.a, l.b].map((p) => (p[0] - g.p[0]) * g.d[0] + (p[1] - g.p[1]) * g.d[1]).sort((m, n) => m - n);
      g.parts.push([x[0], x[1]]);
      g.weak &&= l.fill;
    } else groups.push({ d, p: l.a, parts: [[0, L0]], weak: l.fill });
  }
  const out: Ray[] = [];
  for (const g of groups) {
    const isMid = Math.abs(g.d[1]) < 0.02;
    let lo = Math.min(...g.parts.map((p) => p[0]));
    let hi = Math.max(...g.parts.map((p) => p[1]));
    if (isMid) {
      // 中央の線は、列の間の壁・手すりの線や通り芯とひと続きのことがある: 踊り場の中だけを見る
      const x = [R.s0, R.s1].map((v) => (v - g.p[0]) / g.d[0]).sort((m, n) => m - n);
      lo = Math.max(lo, x[0]);
      hi = Math.min(hi, x[1]);
    }
    let sum = 0;
    let e = lo;
    for (const [a, b] of g.parts.sort((m, n) => m[0] - n[0])) {
      sum += Math.max(0, Math.min(b, hi) - Math.max(a, e));
      e = Math.max(e, b);
    }
    const ends = [lo, hi].map((v): Pt => [g.p[0] + g.d[0] * v, g.p[1] + g.d[1] * v]);
    // 軸に近い端・外まわりに近い端
    const dp = (p: Pt) => Math.hypot(p[0] - pivot.s, p[1] - Math.max(pivot.t0, Math.min(pivot.t1, p[1])));
    const [q, f] = dp(ends[0]) <= dp(ends[1]) ? ends : [ends[1], ends[0]];
    const size = Math.min(R.s1 - R.s0, (R.t1 - R.t0) / (middle ? 2 : 1));
    if (dp(q) > size * 0.75 || bound(f) > 330 || hi - lo < size * 0.35 || sum < (hi - lo) * 0.55) continue;
    // 軸へ延ばした線が、軸のすぐそばを通ること
    const D = Math.hypot(f[0] - q[0], f[1] - q[1]);
    const u: Pt = [(f[0] - q[0]) / D, (f[1] - q[1]) / D];
    const c: Pt = [pivot.s, Math.max(pivot.t0, Math.min(pivot.t1, q[1]))];
    if (Math.abs((c[0] - q[0]) * u[1] - (c[1] - q[1]) * u[0]) > 200 || u[0] < -0.02) continue;
    const v = rim.hit(q, u);
    if (v == null || v < 100 || v > rim.total - 100) continue;
    // 同じ直線の上に、角の外（外まわりの先・軸の手前）にも線がある
    const through = lines.some((l) => {
      if (len(l) < 60 || l.fill) return false;
      const x = [l.a, l.b].map((p) => ({ x: (p[0] - q[0]) * u[0] + (p[1] - q[1]) * u[1], o: Math.abs((p[0] - q[0]) * u[1] - (p[1] - q[1]) * u[0]) }));
      if (x.some((p) => p.o > 20)) return false;
      const [x0, x1] = [Math.min(x[0].x, x[1].x), Math.max(x[0].x, x[1].x)];
      return (x1 > D + 330 && x0 < D + 700) || (!isMid && x0 < -dp(q) - 330 && x1 > -dp(q) - 700);
    });
    const same = out.find((r) => Math.abs(r.v - v) < 120);
    if (same) {
      same.weak &&= g.weak;
      same.through &&= through;
    } else out.push({ v, weak: g.weak, through });
  }
  return out.sort((m, n) => m.v - n.v);
}

/** 曲がり角の段の形。vs = 分ける線の位置、inner = 入る縁・出る縁の内の端（軸） */
function turnPolys(vs0: number[], rim: Rim, inner: Pt): Pt[][] {
  const vs = [0, ...vs0, rim.total];
  const out: Pt[][] = [];
  for (let i = 0; i + 1 < vs.length; i++) {
    const poly: Pt[] = [[...inner], rim.point(vs[i])];
    for (const c of rim.corners) if (c > vs[i] + 1 && c < vs[i + 1] - 1) poly.push(rim.point(c));
    poly.push(rim.point(vs[i + 1]), [...inner]);
    out.push(poly);
  }
  return out;
}

const RISER_MIN = 145;
const RISER_MAX = 232;

interface Sheet {
  lines: L[];
}

/** 段の読み方 1 つ（cost = 線に見えるままの読みからの直しの数） */
interface Variant {
  flights: StairFlight[];
  cost: number;
}

interface Reading {
  flights: StairFlight[];
  hits: number;
}

/** 2 枚の図の線の位置を合わせる（10 以内は 1 本） */
function merge(...lists: number[][]): number[] {
  const all = lists.flat().sort((a, b) => a - b);
  return all.filter((v, i) => i === 0 || v - all[i - 1] > 10);
}

/** 1 本の階段 st（昇る向き）の段の線を、下の階の図・上の階の図から読む */
export function stairFlightsFromLines(st: Stair, riseMm: number, sheets: LineSeg[][], count?: number): StairFlight[] | null {
  const r = read(st, riseMm, sheets.map((q) => ({ lines: toLocal(st, q) })), count);
  return r?.flights ?? null;
}

function read(st0: Stair, rise: number, sheets: Sheet[], count?: number): Reading | null {
  if (st0.tilt || st0.fromMid != null || st0.toMid != null || st0.wideSteps) return null;
  const st = effectiveStair({ ...st0, flights: undefined });
  if (st.kind !== st0.kind && st0.kind !== 'uOpen') return null;
  const F = stairFrame(st);
  const { Ls, Lt } = F;
  const hint = st.treadPitch != null && st.treadPitch >= 180 && st.treadPitch <= 305 ? st.treadPitch : undefined;
  const lane = (axis: 0 | 1, w0: number, w1: number, lo: number, hi: number) => {
    const each = sheets.map((q) => crossings(q.lines, axis, w0 + 60, w1 - 60, lo, hi));
    const all = merge(...each);
    // 列ごとに踏面が違う階段もある: 読めている間隔で並ばなければ、この列だけの間隔で
    let lad = ladderIn(all, hint);
    if (hint && (lad?.hits ?? 0) < 4) {
      const own = ladderIn(all);
      if (own && own.hits >= 4 && own.hits > (lad?.hits ?? 0)) lad = own;
    }
    trace(`${st0.id} ${axis ? 't' : 's'} ${Math.round(w0)}〜${Math.round(w1)}: ${each.map((q) => q.map(Math.round).join(' ')).join(' / ')} → ${lad ? `${Math.round(lad.from)}〜${Math.round(lad.to)} ${lad.n}@${Math.round(lad.pitch)}` : '-'}`);
    return lad && { ...lad, each };
  };
  const near = (v: number, w: number) => (Math.abs(v - w) < 30 ? w : v);
  const steps = (fl: StairFlight[]) => fl.reduce((m, f) => m + f.n, 0) + 1;
  const fixed = st0.look?.steps ?? st0.steps ?? count;
  /** 図に書かれた段数があれば合うもの、無ければ直しのいちばん少ないもの（蹴上が成り立つ中で） */
  const done = (vs: Variant[], hits: number): Reading | null => {
    const ok = vs.filter((v) => rise / steps(v.flights) >= RISER_MIN && rise / steps(v.flights) <= RISER_MAX && v.flights.every((f) => f.n >= 1)).sort((a, b) => a.cost - b.cost);
    const pick = fixed ? ok.find((v) => steps(v.flights) === fixed) ?? (st0.look?.steps ?? st0.steps ? undefined : ok[0]) : ok[0];
    const show = pick ?? vs[0];
    trace(`${st0.id} ${st.kind} ${show.flights.map((f) => `${f.n}${f.polys ? '回' : f.landing ? '踊' : ''}`).join('+')} = ${steps(show.flights)} 段${fixed ? `（図の段数 ${fixed}）` : ''} 蹴上 ${Math.round(rise / steps(show.flights))}${pick ? '' : ' ×'}`);
    if (!pick) return null;
    const flights = pick.flights;
    const rd = (v: number, m: number) => Math.round((v / m) * 1e4) / 1e4;
    return {
      hits,
      flights: flights.map((f) => ({
        n: f.n,
        s0: rd(f.s0, Ls),
        s1: rd(f.s1, Ls),
        t0: rd(f.t0, Lt),
        t1: rd(f.t1, Lt),
        ...(f.landing ? { landing: true } : {}),
        ...(f.across ? { across: true } : {}),
        ...(f.polys ? { polys: f.polys.map((q) => q.map(([s, t]): Pt => [rd(s, Ls), rd(t, Lt)])) } : {}),
      })),
    };
  };
  /** 曲がり角の段の読み方。両方の図に角が描かれていれば、両方にある線だけ（片方だけの線は、窓の記号・切断線のことがある） */
  const turns = (R: Box, pivot: { s: number; t0: number; t1: number }, path: Pt[], inner: Pt, middle: boolean, seen: boolean[]): { f: StairFlight; cost: number }[] => {
    const rim = new Rim(path);
    const sets = sheets.map((q) => raysIn(q.lines, R, pivot, rim, middle));
    const vis = sets.filter((_, i) => seen[i]);
    const pool = vis.length ? vis : sets;
    const all: Ray[] = [];
    for (const r of sets.flat()) if (!all.some((q) => Math.abs(q.v - r.v) < 120)) all.push(r);
    const near = (set: Ray[], v: number) => set.find((q) => Math.abs(q.v - v) < 120);
    const sure = all.filter((r) => pool.every((q) => near(q, r.v)) && sets.some((q) => near(q, r.v) && !near(q, r.v)!.weak && !near(q, r.v)!.through)).map((r) => r.v);
    const mk = (vs: number[]): StairFlight => (vs.length ? { n: vs.length + 1, ...R, polys: turnPolys([...vs].sort((m, n) => m - n), rim, inner) } : { n: 1, ...R, landing: true });
    const out = [{ f: mk(sure), cost: 0 }];
    const add = (vs: number[], cost: number) => {
      const u = vs.filter((v, i) => vs.findIndex((w) => Math.abs(v - w) < 120) === i);
      out.push({ f: mk(u), cost });
    };
    // 段数が合わないとき: 通り芯と重なった中央の線・片方の図にだけある斜めの線（左右の角でそろう）も数える
    const mid = rim.total / 2;
    const m = middle ? all.filter((r) => Math.abs(r.v - mid) < 60).map((r) => r.v) : [];
    const slant = middle ? all.filter((r) => Math.abs(r.v - mid) >= 60 && !r.through).map((r) => r.v) : [];
    if (m.length && !sure.some((v) => Math.abs(v - mid) < 60)) add([...sure, mid], 1);
    if (slant.length) {
      const both = [...slant, ...slant.map((v) => rim.total - v)];
      add([...sure, ...both], 2);
      if (m.length) add([...sure, ...both, mid], 3);
    }
    if (sure.some((v) => Math.abs(v - mid) < 60)) add(sure.filter((v) => Math.abs(v - mid) >= 60), 2);
    return out;
  };
  /** 列の端: 線に見えるまま、または 1 段ぶん足りない・多い（端の線は、昇り口の○・戸・壁の線に隠れる）。edge = 範囲の縁 */
  const endsOf = (v: number, edge: number, pitch: number, other: boolean): { v: number; k: number; cost: number }[] => {
    const lost = Math.abs(v - edge - pitch) < pitch * 0.2;
    const out = [{ v, k: 0, cost: lost && other ? 0.6 : 0 }];
    if (lost) out.push({ v: edge, k: 1, cost: other ? 0 : 0.6 });
    out.push({ v: v + pitch, k: -1, cost: 2.5 });
    return out;
  };

  if (st.kind === 'straight') {
    const l = lane(0, 0, Lt, -120, Ls + 120);
    if (!l || l.hits < 5) return null;
    const s0 = near(l.from, 0);
    const s1 = near(l.to, Ls);
    // 段の線の無い所が長く残る（角の升・踊り場が付く）ものは、形の読みが違う
    if (s0 > 500 || Ls - s1 > 500) return null;
    return done(
      endsOf(s0, 0, l.pitch, false).flatMap((p) => endsOf(Ls - s1, 0, l.pitch, false).map((q) => ({ cost: p.cost + q.cost, flights: [{ n: l.n + p.k + q.k, s0: p.v, s1: Ls - q.v, t0: 0, t1: Lt }] }))),
      l.hits,
    );
  }

  if (st.kind === 'u') {
    const left = (st.turn ?? 'left') === 'left';
    const A: Pt = left ? [Lt / 2, Lt] : [0, Lt / 2];
    const B: Pt = left ? [0, Lt / 2] : [Lt / 2, Lt];
    const deep = Ls - 550;
    const a = lane(0, A[0], A[1], -60, deep);
    const b = lane(0, B[0], B[1], -Math.max(60, (st.overrun ?? 0) + 120), deep);
    if (!a || !b || a.hits + b.hits < 5) return null;
    const pitch = (a.pitch * a.n + b.pitch * b.n) / (a.n + b.n);
    // 踊り場の縁は 2 列で同じ位置。片方の列が切断線・階段下の物で途中までしか読めないときは、同じ間隔で延ばす
    const sL = Math.max(a.to, b.to);
    const grow = (l: Ladder) => {
      const k = Math.round((sL - l.to) / pitch);
      if (Math.abs(sL - l.to - k * pitch) > pitch * 0.13 || k > 5) return null;
      return { ...l, to: sL, n: l.n + k };
    };
    const ga = grow(a);
    const gb = grow(b);
    if (!ga || !gb || Ls - sL < 600) return null;
    const sA = near(ga.from, 0);
    const sB = near(gb.from, Math.abs(gb.from) < 30 ? 0 : gb.from);
    const R = { s0: sL, s1: Ls, t0: 0, t1: Lt };
    const m = Lt / 2;
    const outA = left ? Lt : 0;
    const outB = left ? 0 : Lt;
    const has = (l: { each: number[][] }, i: number) => l.each[i].some((v) => v > sL - pitch * 1.3 && v < sL + 12);
    const seen = sheets.map((_, i) => has(a, i) && has(b, i));
    const fs = turns(R, { s: sL, t0: m - 60, t1: m + 60 }, [[sL, outA], [Ls, outA], [Ls, outB], [sL, outB]], [sL, m], true, seen);
    const eA = endsOf(sA, 0, ga.pitch, Math.abs(sB) < 40);
    const eB = endsOf(sB, 0, gb.pitch, Math.abs(sA) < 40);
    const vs = fs.flatMap(({ f, cost }) => eA.flatMap((p) => eB.map((q) => ({ cost: cost + p.cost + q.cost, flights: [{ n: ga.n + p.k, s0: p.v, s1: sL, t0: A[0], t1: A[1] }, f, { n: gb.n + q.k, s0: sL, s1: q.v, t0: B[0], t1: B[1] }] }))));
    return done(vs, a.hits + b.hits);
  }

  if (st.kind === 'l') {
    const right = (st.turn ?? 'right') === 'right';
    const fw = lFlightWidth(st, Ls, Lt);
    // t を、最初の列の壁の側からの幅 w で見る
    const T = (w: number) => (right ? w : Lt - w);
    const strip: Pt = right ? [0, fw] : [Lt - fw, Lt];
    const oneRaw = Ls - fw < 150 ? null : lane(0, strip[0], strip[1], -60, Ls - 500);
    const twoRaw = Lt - fw < 150 ? null : lane(1, Ls - fw, Ls, right ? 500 : -60, right ? Lt + 60 : Lt - 500);
    // 最初の列が 1〜2 段だけ（線が足りない）: 先の列の間隔で、範囲の縁までの段数が割り切れれば
    const k1 = twoRaw ? Math.round((Ls - fw) / twoRaw.pitch) : 0;
    const one = oneRaw ?? (twoRaw && twoRaw.hits >= 6 && k1 >= 1 && k1 <= 2 && Math.abs((Ls - fw) / k1 - twoRaw.pitch) < twoRaw.pitch * 0.12 ? { from: 0, to: Ls - fw, n: k1, pitch: (Ls - fw) / k1, hits: 0, each: sheets.map(() => [] as number[]) } : null);
    if ((!one && Ls - fw >= 150) || (!twoRaw && Lt - fw >= 150)) return null;
    const two = twoRaw && (right ? { from: twoRaw.from, to: twoRaw.to, n: twoRaw.n, hits: twoRaw.hits, each: twoRaw.each } : { from: Lt - twoRaw.to, to: Lt - twoRaw.from, n: twoRaw.n, hits: twoRaw.hits, each: twoRaw.each });
    if ((one?.hits ?? 0) + (two?.hits ?? 0) < 5) return null;
    const sC = one ? one.to : 0;
    const wC = two ? two.from : Lt;
    if ((one && Math.abs(sC - (Ls - fw)) > 260) || (two && Math.abs(wC - fw) > 260)) return null;
    const s0 = one ? near(one.from, 0) : 0;
    const w1 = two ? near(two.to, Lt) : Lt;
    // 先の列の終わりにも、列の幅と同じ奥行きの升が残る（上がり切る所でもう一度曲がる）: 踊り場か回り段
    const tail = two && Lt - w1 > 500 && Math.abs(Lt - w1 - (Ls - sC)) < 160 ? Lt - w1 : 0;
    if (s0 > 500 || (Lt - w1 > 500 && !tail)) return null;
    const R = { s0: sC, s1: Ls, t0: Math.min(T(0), T(wC)), t1: Math.max(T(0), T(wC)) };
    const seen = sheets.map((_, i) => (!one || one.each[i].some((v) => Math.abs(v - sC) < 14)) && (!two || two.each[i].some((v) => Math.abs((right ? v : Lt - v) - wC) < 14)));
    let fs = turns(R, { s: sC, t0: T(wC), t1: T(wC) }, [[sC, T(0)], [Ls, T(0)], [Ls, T(wC)]], [sC, T(wC)], false, seen);
    // 角の段数は、別の読み（stairCorners.ts）で決まっていればそちら
    if (st.cornerSteps != null && fs[0].f.n !== st.cornerSteps) fs = [{ f: cornerFlight(R, sC, Ls, T(0), T(wC), cornerStepsOf(st)), cost: 0 }];
    const eA = one ? endsOf(s0, 0, one.pitch, false) : [{ v: 0, k: 0, cost: 0 }];
    const ends: { f: StairFlight; cost: number }[] = [];
    if (tail) {
      // 上がり切る向きは、最初の列の来た側（s の小さい側）。斜めの線は軸 (sC, w1) から
      const E = { s0: sC, s1: Ls, t0: Math.min(T(w1), T(Lt)), t1: Math.max(T(w1), T(Lt)) };
      const seenE = sheets.map((_, i) => two!.each[i].some((v) => Math.abs((right ? v : Lt - v) - w1) < 14));
      ends.push(...turns(E, { s: sC, t0: T(w1), t1: T(w1) }, [[Ls, T(w1)], [Ls, T(Lt)], [sC, T(Lt)]], [sC, T(w1)], false, seenE));
    }
    const eB = two && !tail ? endsOf(Lt - w1, 0, (two.to - two.from) / two.n, false) : [{ v: tail, k: 0, cost: 0 }];
    const vs = fs.flatMap(({ f, cost }) =>
      eA.flatMap((p) =>
        eB.map((q) => {
          const fl: StairFlight[] = [];
          if (one) fl.push({ n: one.n + p.k, s0: p.v, s1: sC, t0: R.t0, t1: R.t1 });
          fl.push(f);
          if (two) fl.push({ n: two.n + q.k, s0: sC, s1: Ls, t0: T(wC), t1: T(Lt - q.v), across: true });
          if (ends.length) fl.push(ends[0].f);
          return { cost: cost + p.cost + q.cost, flights: fl };
        }),
      ),
    );
    return done(vs, (one?.hits ?? 0) + (two?.hits ?? 0));
  }

  // コの字（3 方回り）
  const w = wrapFlights(st);
  if (!w) return null;
  const left = (st.turn ?? 'left') === 'left';
  const T = (q: number) => (left ? Lt - q : q);
  const { fw, len1 } = w;
  const span = (p: number, q: number): Pt => [Math.min(T(p), T(q)), Math.max(T(p), T(q))];
  const mid0 = lane(1, len1, Ls, 500, Lt - 500);
  if (!mid0 || mid0.hits < 3) return null;
  const mid = left ? { ...mid0, from: Lt - mid0.to, to: Lt - mid0.from } : mid0;
  if (Math.abs(mid.from - fw) > 260 || Math.abs(Lt - mid.to - fw) > 260) return null;
  const c = cornerStepsOf(st);
  let hits = mid.hits;
  let a: Ladder | null = null;
  let b: Ladder | null = null;
  if (len1 > 0) {
    const [a0, a1] = span(0, fw);
    const [b0, b1] = span(Lt - fw, Lt);
    a = lane(0, a0, a1, -60, Ls - 500);
    b = lane(0, b0, b1, -60, Ls - 500);
    // 脇の列が短い（2 段ほど）と線が 1〜2 本しか無い: 間隔が分かっていれば、範囲の縁までの段数で
    const short = (l: Ladder | null): Ladder | null => l ?? (hint && Math.abs(len1 / hint - Math.round(len1 / hint)) < 0.15 ? { from: 0, to: len1, n: Math.round(len1 / hint), pitch: hint, hits: 0 } : null);
    a = short(a);
    b = short(b);
    if (!a || !b) return null;
    if (Math.abs(a.to - len1) > 260 || Math.abs(b.to - len1) > 260 || a.from > 500 || b.from > 500) return null;
    hits += a.hits + b.hits;
  }
  if (hits < 6) return null;
  const sA = a ? a.to : 0;
  const sB = b ? b.to : 0;
  const box = (s0: number, p: number, q: number) => ({ s0, s1: Ls, t0: span(p, q)[0], t1: span(p, q)[1] });
  const RA = box(sA, 0, mid.from);
  const RB = box(sB, mid.to, Lt);
  const fA = cornerFlight(RA, sA, Ls, T(0), T(mid.from), c);
  const fB0 = cornerFlight(RB, sB, Ls, T(Lt), T(mid.to), c);
  // 2 つ目の角は、逆にたどる
  const fB = fB0.polys ? { ...fB0, polys: [...fB0.polys].reverse().map((q) => [...q].reverse()) } : fB0;
  const s0 = Math.max(sA, sB);
  const out: StairFlight[] = [];
  if (a) out.push({ n: a.n, s0: near(a.from, 0), s1: sA, t0: RA.t0, t1: RA.t1 });
  out.push(fA, { n: mid.n, s0, s1: Ls, t0: T(mid.from), t1: T(mid.to), across: true }, fB);
  if (b) out.push({ n: b.n, s0: sB, s1: near(b.from, 0), t0: RB.t0, t1: RB.t1 });
  return done([{ flights: out, cost: 0 }], hits);
}

/** 直角の角の升を c 段に: 入る縁 s = sC（外の端 tOut・内の端 tIn）→ 角 (Ls, tOut) → 出る縁 t = tIn */
function cornerFlight(R: { s0: number; s1: number; t0: number; t1: number }, sC: number, Ls: number, tOut: number, tIn: number, c: 1 | 2 | 3): StairFlight {
  if (c === 1) return { n: 1, ...R, landing: true };
  const V: Pt = [sC, tIn];
  const I: Pt = [sC, tOut];
  const C: Pt = [Ls, tOut];
  const O: Pt = [Ls, tIn];
  if (c === 2) return { n: 2, ...R, polys: [[V, I, C, V], [V, C, O, V]] };
  const k = Math.tan(Math.PI / 6);
  const mix = (p: Pt, q: Pt): Pt => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
  const q1 = mix(I, C);
  const q2 = mix(O, C);
  return { n: 3, ...R, polys: [[V, I, q1, V], [V, q1, C, q2, V], [V, q2, O, V]] };
}

const overlap = (a: Stair, b: Stair) => {
  const ix = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const iy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  const area = (r: Stair) => (r.maxX - r.minX) * (r.maxY - r.minY);
  return ix > 0 && iy > 0 ? (ix * iy) / Math.max(1, Math.min(area(a), area(b))) : 0;
};

/**
 * 図に書かれた段数: 段の番号（1・2・3…が 5 つ以上続く）のいちばん大きい番号、または「17DN」「UP 15」の数。
 * 上の階の図を先に見る（下の階の図は切断線までしか番号が無い）
 */
export function writtenSteps(s: Stair, sheets: (Mark[] | undefined)[]): number | undefined {
  const inside = (marks: Mark[] | undefined) => (marks ?? []).filter((t) => t.x > s.minX - 500 && t.x < s.maxX + 500 && t.y > s.minY - 500 && t.y < s.maxY + 500).map((t) => t.str.normalize('NFKC').replace(/\s+/g, ''));
  const digits = (list: string[]) => list.filter((t) => /^\d{1,2}$/.test(t)).map(Number);
  // 番号が続いていること（寸法・室番号の数字ではない）は、2 枚の図を合わせて見る（文字が重なって読めない番号がある）
  const every = new Set(digits(sheets.flatMap(inside)));
  for (const [i, marks] of [...sheets].reverse().entries()) {
    const near = inside(marks);
    const word = near.map((t) => /^(?:(\d{2})(?:DN|UP)|(?:DN|UP)(\d{2}))$/i.exec(t)).find((m) => m);
    if (word) return +(word[1] ?? word[2]);
    const nums = new Set(digits(near));
    let n = Math.max(0, ...[...nums].filter((v) => v <= 20));
    while (n > 0 && !(every.has(n - 1) && every.has(n - 2) && every.has(n - 3) && every.has(n - 4))) n = Math.max(0, ...[...nums].filter((v) => v < n));
    if (n >= 12 || (i === 1 && n >= 13)) return n;
  }
  return undefined;
}

/** 各階の階段に、図の段の線のとおりの列の並びを付ける（上下の階の片割れにも、同じ段を） */
export function readStairLines(floors: Floor[], planOf: (f: Floor) => { segs: LineSeg[]; texts?: Mark[] } | undefined): void {
  const g = globalThis as { __NO_STAIR_LINES?: boolean; __DBG_STAIR_LINES?: unknown[] };
  g.__DBG_STAIR_LINES?.push(floors.map((f) => ({ level: f.level, plan: planOf(f), stairs: f.stairs.map((s) => ({ ...s })) })));
  if (g.__NO_STAIR_LINES) return;
  for (let i = 0; i + 1 < floors.length; i++) {
    const lo = floors[i];
    const up = floors[i + 1];
    const sheets = [planOf(lo)?.segs ?? [], planOf(up)?.segs ?? []];
    const marks = [planOf(lo)?.texts, planOf(up)?.texts];
    const rise = lo.height || 2900;
    const used = new Set<Stair>();
    for (const s of lo.stairs) {
      if (!s.goesUp || s.flights) continue;
      const mate = up.stairs.filter((u) => !u.goesUp && !u.flights && !u.fromMid && !u.toMid && !u.tilt && overlap(s, u) >= 0.5).sort((a, b) => overlap(s, b) - overlap(s, a))[0];
      const low = mate ? lowerStairFromUpper(mate) : undefined;
      const fl = stairFlightsFromLines(s, rise, sheets, writtenSteps(mate ? { ...s, minX: Math.min(s.minX, mate.minX), minY: Math.min(s.minY, mate.minY), maxX: Math.max(s.maxX, mate.maxX), maxY: Math.max(s.maxY, mate.maxY) } : s, marks));
      if (fl) s.flights = fl;
      if (fl && midWallReachesUp(s, sheets[1])) s.midWallUp = true;
      if (!mate || !low) continue;
      used.add(mate);
      if (fl && low.kind === s.kind && low.entry === s.entry) mate.flights = reversedFlights(fl, stairFrame(s), stairFrame(mate));
      else if (!fl) attach(mate, low, rise, sheets, marks);
    }
    for (const u of up.stairs) if (!u.goesUp && !u.flights && !used.has(u) && !u.tilt && !u.fromMid && !u.toMid && !lo.stairs.some((s) => overlap(s, u) >= 0.2)) attach(u, lowerStairFromUpper(u), rise, sheets, marks);
  }
}

/**
 * 階高が後から変わったとき（立面図の階高を当てた後）: 図の段の線から並べた段が、その階高では昇れない蹴上になる階段は、線の読みを使わず元の推定に戻す。
 * 段の線を読んだときの確かめ（RISER_MIN〜RISER_MAX）と同じ物差し。途中の床に着く階段（fromMid・toMid）は別の読みなので触らない
 */
export function dropImpossibleStairLines(floors: Pick<Floor, 'level' | 'height'>[] & { stairs?: Stair[] }[]): void {
  const fl = [...floors].sort((a, b) => a.level - b.level) as { height: number; stairs?: Stair[] }[];
  fl.forEach((f, i) => {
    for (const s of f.stairs ?? []) {
      const lower = s.goesUp ? f : fl[i - 1];
      if (!s.flights || !lower || s.fromMid || s.toMid) continue;
      const riser = lower.height / (s.flights.reduce((m, q) => m + q.n, 0) + 1);
      if (riser >= RISER_MIN && riser <= RISER_MAX) continue;
      delete s.flights;
      delete s.midWallUp;
    }
  });
}

/** 上の階の図の降りる階段だけから読む（下の階に相手が無い・下の階の読みでは段が合わない） */
function attach(u: Stair, low: Stair, rise: number, sheets: LineSeg[][], marks: (Mark[] | undefined)[]): void {
  const fl = stairFlightsFromLines(low, rise, sheets, writtenSteps(u, marks));
  if (fl) u.flights = reversedFlights(fl, stairFrame(low), stairFrame(u));
}
