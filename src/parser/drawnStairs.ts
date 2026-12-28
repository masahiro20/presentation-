/**
 * 階段の、その階の図に段が描いてある範囲（Stair.drawn）を読む。
 *
 * Stair の minX…maxY は、上下階の図を合わせた階段の全長（3D・段数・上の階の床の穴に要る）。ところが平面図は床から 1.4m ほどで切った図なので、
 * 1 階の図の段は切断線（ジグザグの破れ線）まで、上の階の図も、切断線で止めて描くことが多い。切断線の先は、階段下の収納・廊下・別の部屋。
 * 全長と描いてある範囲は別のものなので、全長は動かさず、描いてある範囲を割合で添える。清書の平面図の切断線は、これに合わせる（core/stairs.ts）。
 *
 *  - 切断線は、少しずれた斜めの 2 本の線を短い斜めの線でつないだ形。段の列を横切るものだけを見る
 *  - 切断線の先にも、同じ間隔の段の線が続いていれば、全長が描いてある（途中の階の図で、下からの階段と上への階段が続けて描かれる）
 *  - 切断線が無くても、段の線が途中で終わり、その先に段 2 枚ぶんより長く線が無ければ、そこまで（階段下を箱の収納にした図）
 * 決めた範囲が全長とほとんど同じなら何も付けない。元の動きに戻す切り替え: globalThis.__NO_STAIR_DRAWN
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import { effectiveStepCount, stairFrame, stairLanesAsDrawn, stairLayout, type StairPiece } from '../core/stairs';
import type { Seg } from './walls';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };
type LineSeg = Pick<Seg, 'a' | 'b'>;

const len = (s: LineSeg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
/** 線の向き（0〜180 度） */
const angleOf = (s: LineSeg) => ((Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI + 360) % 180;
const angleGap = (a: number, b: number) => Math.min(Math.abs(a - b), 180 - Math.abs(a - b));
const offAxis = (s: LineSeg) => Math.min(angleGap(angleOf(s), 0), angleGap(angleOf(s), 90));

export interface BreakLine {
  /** 端から端 */
  a: Vec2;
  b: Vec2;
  /** ジグザグの真ん中 */
  c: Vec2;
}

/** 範囲 r のまわりの切断線（ジグザグの破れ線） */
export function breakLinesIn(segs: LineSeg[], r: Rect, around = 700): BreakLine[] {
  const near = segs.filter(
    (s) => Math.max(s.a.x, s.b.x) > r.minX - around && Math.min(s.a.x, s.b.x) < r.maxX + around && Math.max(s.a.y, s.b.y) > r.minY - around && Math.min(s.a.y, s.b.y) < r.maxY + around,
  );
  const slant = near.filter((s) => len(s) >= 25 && len(s) <= 2600 && offAxis(s) >= 1.5);
  const joints = near.filter((s) => len(s) >= 25 && len(s) <= 420);
  const arms = slant.filter((s) => len(s) >= 150);
  const touch = (s: LineSeg, p: Vec2) => dist(s.a, p) <= 12 || dist(s.b, p) <= 12;
  const out: BreakLine[] = [];
  for (let i = 0; i < arms.length; i++)
    for (let j = i + 1; j < arms.length; j++) {
      const A = arms[i];
      const B = arms[j];
      const g = angleOf(A);
      if (angleGap(g, angleOf(B)) > 4) continue;
      // 向かい合う端
      const ends = [A.a, A.b].flatMap((p) => [B.a, B.b].map((q) => ({ p, q, d: dist(p, q) }))).sort((x, y) => x.d - y.d)[0];
      if (ends.d < 40 || ends.d > 650) continue;
      const pa = ends.p === A.a ? A.b : A.a;
      const qb = ends.q === B.a ? B.b : B.a;
      if (dist(pa, qb) < Math.max(len(A), len(B)) + ends.d * 0.5) continue;
      // 2 本はほぼ一直線（ずれは 180 まで）
      const u = { x: Math.cos((g * Math.PI) / 180), y: Math.sin((g * Math.PI) / 180) };
      if (Math.abs((ends.q.x - ends.p.x) * -u.y + (ends.q.y - ends.p.y) * u.x) > 180) continue;
      // あいだを、向きの違う短い線がつなぐ（縦横の線が混ざる描き方もあるが、斜めの線が 1 本はある）
      const c = { x: (ends.p.x + ends.q.x) / 2, y: (ends.p.y + ends.q.y) / 2 };
      const zig = joints.filter((s) => s !== A && s !== B && angleGap(angleOf(s), g) >= 15 && dist(s.a, c) <= ends.d && dist(s.b, c) <= ends.d);
      if (!zig.some((s) => touch(s, ends.p)) || !zig.some((s) => touch(s, ends.q)) || !zig.some((s) => offAxis(s) >= 1.5)) continue;
      out.push({ a: pa, b: qb, c });
    }
  return out;
}

const alongX = (p: StairPiece) => Math.abs(p.dir.x) > 0.5;

/** 同じ列に続く段のまとまり [k0, k1]（添字）。踊り場・回り段は 1 枚ずつ */
function lanes(ps: StairPiece[]): [number, number][] {
  const out: [number, number][] = [];
  ps.forEach((p, k) => {
    const q = ps[k - 1];
    if (q && p.kind === 'tread' && q.kind === 'tread' && q.dir.x === p.dir.x && q.dir.y === p.dir.y) out[out.length - 1][1] = k;
    else out.push([k, k]);
  });
  return out;
}

const boxOf = (ps: Rect[]): Rect => ({ minX: Math.min(...ps.map((p) => p.minX)), minY: Math.min(...ps.map((p) => p.minY)), maxX: Math.max(...ps.map((p) => p.maxX)), maxY: Math.max(...ps.map((p) => p.maxY)) });

/** 範囲 b の中で、昇る向きと直交して列の幅の半分以上を渡る線（両脇に手すりのある列は、段の線が短い）の位置（昇る向きに沿った座標。30 以内は 1 本） */
function treadLines(b: Rect, x: boolean, segs: LineSeg[]): number[] {
  const [t0, t1] = x ? [b.minY, b.maxY] : [b.minX, b.maxX];
  const [s0, s1] = x ? [b.minX, b.maxX] : [b.minY, b.maxY];
  // 手すりの線・切断線で切れていることがあるので、同じ位置の線は合わせて長さを見る
  const at: { v: number; spans: [number, number][] }[] = [];
  for (const s of segs) {
    if (angleGap(angleOf(s), x ? 90 : 0) > 1 || len(s) < 100) continue;
    const v = x ? (s.a.x + s.b.x) / 2 : (s.a.y + s.b.y) / 2;
    if (v < s0 - 10 || v > s1 + 10) continue;
    const lo = Math.max(t0, x ? Math.min(s.a.y, s.b.y) : Math.min(s.a.x, s.b.x));
    const hi = Math.min(t1, x ? Math.max(s.a.y, s.b.y) : Math.max(s.a.x, s.b.x));
    if (hi - lo < 100) continue;
    const g = at.find((q) => Math.abs(q.v - v) <= 6);
    if (g) g.spans.push([lo, hi]);
    else at.push({ v, spans: [[lo, hi]] });
  }
  const pos = at
    .filter((q) => {
      let sum = 0;
      let e = -Infinity;
      for (const [lo, hi] of q.spans.sort((m, n) => m[0] - n[0])) {
        sum += Math.max(0, hi - Math.max(lo, e));
        e = Math.max(e, hi);
      }
      return sum >= (t1 - t0) * 0.5;
    })
    .map((q) => q.v)
    .sort((m, n) => m - n);
  return pos.filter((v, i) => i === 0 || v - pos[i - 1] > 30);
}

/**
 * 線の位置のうち、段の間隔（踏面 180〜330）で等間隔に続く、いちばん長い並び。段ごとに滑り止めの線を何本も引いた図・
 * 途中の階で下からの階段の線が重なった図では、すべての間隔の中央値では段の間隔が決まらない
 */
function ladderOf(pos: number[]): { run: number[]; pitch: number } | null {
  let best: { run: number[]; pitch: number; err: number } | null = null;
  for (let i = 0; i < pos.length; i++)
    for (let j = i + 1; j < pos.length && pos[j] - pos[i] <= 330; j++) {
      const p = pos[j] - pos[i];
      if (p < 180) continue;
      const run = [pos[i], pos[j]];
      let err = 0;
      for (;;) {
        const want = run[run.length - 1] + p;
        const q = pos.reduce<number | null>((m, v) => (Math.abs(v - want) <= 14 && (m == null || Math.abs(v - want) < Math.abs(m - want)) ? v : m), null);
        if (q == null) break;
        err += Math.abs(q - want);
        run.push(q);
      }
      if (!best || run.length > best.run.length || (run.length === best.run.length && err < best.err)) best = { run, pitch: (run[run.length - 1] - run[0]) / (run.length - 1), err };
    }
  return best;
}

/** 段の線の並び（位置と間隔）を、範囲 [a, b]（昇る向きに沿った座標）へ延ばしたとき、その位置に線がある割合 */
function continues(run: number[], pitch: number, pos: number[], a: number, b: number): number {
  // 段の線よりずっと詰まった線（棚・板張り）は、どの位置にも当たるので数えない
  const per = (p: number, q: number) => pos.filter((v) => v > p - 5 && v < q + 5).length / Math.max(pitch, q - p);
  if (per(a, b) > per(run[0], run[run.length - 1]) * 1.6) return 0;
  let want = 0;
  let hit = 0;
  for (const dir of [1, -1]) {
    let v = dir > 0 ? run[run.length - 1] : run[0];
    for (let i = 0; i < 40; i++) {
      v += dir * pitch;
      if (dir > 0 ? v > b - 40 : v < a + 40) break;
      if (v < a + 40 || v > b - 40) continue;
      want++;
      const q = pos.find((p) => Math.abs(p - v) <= pitch * 0.14);
      if (q == null) continue;
      hit++;
      v = q;
    }
  }
  return want ? hit / want : 0;
}

const trace = (t: string) => (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`  描いてある範囲: ${t}`);

/** 図に描いてある範囲（mm）。全長が描いてある・決められないときは null */
export function drawnStairRect(st: Stair, riseMm: number, segs: LineSeg[]): Rect | null {
  if (st.tilt || st.fromMid != null || st.toMid != null) return null;
  const ps = stairLayout(stairLanesAsDrawn(st), effectiveStepCount(riseMm, st)).pieces;
  if (ps.length < 4) return null;
  const near = segs.filter((s) => Math.max(s.a.x, s.b.x) > st.minX - 100 && Math.min(s.a.x, s.b.x) < st.maxX + 100 && Math.max(s.a.y, s.b.y) > st.minY - 100 && Math.min(s.a.y, s.b.y) < st.maxY + 100);
  const cols = lanes(ps)
    .filter(([k0]) => ps[k0].kind === 'tread')
    .map(([k0, k1]) => {
      const b = boxOf(ps.slice(k0, k1 + 1));
      const x = alongX(ps[k0]);
      const up = (x ? ps[k0].dir.x : ps[k0].dir.y) > 0;
      return { k0, k1, b, x, up, lo: x ? b.minX : b.minY, hi: x ? b.maxX : b.maxY, pos: treadLines(b, x, near) };
    });
  if (!cols.length) return null;

  // --- 切断線まで ---
  const cuts = breakLinesIn(segs, st).flatMap((q) => {
    const k = ps.findIndex((p) => q.c.x > p.minX - 15 && q.c.x < p.maxX + 15 && q.c.y > p.minY - 15 && q.c.y < p.maxY + 15);
    if (k < 0) return [];
    const p = ps[k];
    if (p.kind === 'tread') {
      // 列を横切っている
      const x = alongX(p);
      const [w, d] = x ? [Math.abs(q.b.y - q.a.y), Math.abs(q.b.x - q.a.x)] : [Math.abs(q.b.x - q.a.x), Math.abs(q.b.y - q.a.y)];
      if (w < (x ? p.maxY - p.minY : p.maxX - p.minX) * 0.7 || d > w) return [];
    }
    return [{ q, k }];
  });
  for (const { q, k } of cuts.sort((a, b) => a.k - b.k)) {
    const at = cols.find((c) => k >= c.k0 && k <= c.k1);
    const v = at ? (at.x ? q.c.x : q.c.y) : 0;
    /** 切断線の手前（昇り口の側）・先にある、段の線らしい並び */
    const part = (after: boolean) =>
      cols
        .filter((c) => (after ? c.k1 >= k : c.k0 <= k))
        .map((c) => {
          const pos = c !== at ? c.pos : c.pos.filter((p) => (c.up !== after ? p < v + 40 : p > v - 40));
          const l = ladderOf(pos);
          return { c, pos: l?.run ?? [], pitch: l?.pitch ?? null };
        })
        .sort((m, n) => n.pos.length - m.pos.length)[0];
    const lo = part(false);
    const hi = part(true);
    const good = (m: typeof lo | undefined) => !!m && m.pitch != null && m.pos.length >= 3;
    trace(`${st.id} 切断線 ${Math.round(q.c.x)},${Math.round(q.c.y)} 段${k + 1}/${ps.length} 手前 ${lo?.pos.length ?? 0} 本@${Math.round(lo?.pitch ?? 0)} 先 ${hi?.pos.length ?? 0} 本@${Math.round(hi?.pitch ?? 0)}`);
    if (!good(lo) && !good(hi)) continue;
    // 先にも同じ間隔の段が続く = 全長が描いてある（途中の階の図で、下からの階段と上への階段が続けて描かれる）
    const base = good(lo) ? lo : hi;
    const other = cols.filter((c) => (base === lo ? c.k1 >= k : c.k0 <= k));
    const span = other.map((c) => {
      const [a, b] = c !== at ? [c.lo, c.hi] : c.up === (base === lo) ? [v, c.hi] : [c.lo, v];
      if (b - a < base.pitch! * 1.6) return null;
      const run = c === base.c ? base.pos : null;
      if (run) return continues(run, base.pitch!, c.pos, a, b);
      const pos = c.pos.filter((p) => p > a && p < b);
      const l = ladderOf(pos);
      return l && l.run.length >= 3 && Math.abs(l.pitch - base.pitch!) <= base.pitch! * 0.1 && l.run.length * l.pitch >= (b - a) * 0.5 ? 1 : 0;
    }).filter((r): r is number => r != null);
    if (span.some((r) => r >= 0.6)) {
      trace(`${st.id} 先にも段が続く`);
      return null;
    }
    const front = base === lo;
    const keep = ps.filter((_, i) => (front ? i < k : i > k)) as Rect[];
    // 角の升（踊り場・回り段）を通る切断線は斜めに横切るので、升はまるごと。列の途中なら、切断線まで
    const corner = ps[k].kind !== 'tread';
    let last: Rect = corner ? boxOf(ps.filter((p, i) => p.kind !== 'tread' && Math.abs(i - k) <= 2)) : cutBox(ps[k], ps[k], q.c, !front);
    // 折り返しの踊り場は 2 列ぶんの幅: 切断線までの側だけ
    if (st.kind === 'u' && ps[k].kind === 'landing' && keep.length) {
      const nb = boxOf(keep);
      last = { ...ps[k], ...(alongX(ps[k]) ? { minY: Math.min(nb.minY, q.c.y), maxY: Math.max(nb.maxY, q.c.y) } : { minX: Math.min(nb.minX, q.c.x), maxX: Math.max(nb.maxX, q.c.x) }) };
    }
    return boxOf([...keep, last]);
  }

  // --- 切断線が無い: 最初の列の段の線が途中で終わる ---
  const c = cols[0];
  // 角の升（踊り場・回り段）から始まる階段は、升の先の列で見る
  if (c.k0 > 3) return null;
  const sign = c.up ? 1 : -1;
  const from = c.up ? c.lo : c.hi;
  const d = c.pos.map((p) => (p - from) * sign).sort((m, n) => m - n);
  const L = c.hi - c.lo;
  const lad = ladderOf(d);
  trace(`${st.id} 切断線なし 段の線 ${d.map(Math.round).join(' ')} / ${Math.round(L)}`);
  if (!lad || lad.run.length < 5 || lad.run[0] > lad.pitch * 1.3) return null;
  const { run, pitch } = lad;
  const last = run[run.length - 1];
  if (L - last < pitch * 2.2) return null;
  // その先に、まだ段の線らしい並びがある（読めなかった段がはさまる）なら決めない
  if (continues(run, pitch, d, last, L) >= 0.35) return null;
  const end = from + sign * last;
  const seen = c.x ? { ...c.b, ...(c.up ? { maxX: end } : { minX: end }) } : { ...c.b, ...(c.up ? { maxY: end } : { minY: end }) };
  return boxOf([...ps.slice(0, c.k0), seen]);
}

/** 段 p の昇る向きで、点 c より手前（after なら先）だけにした範囲 */
function cutBox(b: Rect, p: StairPiece, c: Vec2, after: boolean): Rect {
  const x = alongX(p);
  const up = (x ? p.dir.x : p.dir.y) > 0;
  const keepLow = up !== after;
  const v = x ? Math.min(b.maxX, Math.max(b.minX, c.x)) : Math.min(b.maxY, Math.max(b.minY, c.y));
  return x ? { ...b, ...(keepLow ? { maxX: v } : { minX: v }) } : { ...b, ...(keepLow ? { maxY: v } : { minY: v }) };
}

/** 各階の階段に、図に描いてある範囲を付ける */
export function readDrawnStairs(floors: Floor[], segsOf: (f: Floor) => LineSeg[] | undefined): void {
  if ((globalThis as { __NO_STAIR_DRAWN?: boolean }).__NO_STAIR_DRAWN) return;
  for (const f of floors) {
    const segs = segsOf(f);
    if (!segs?.length) continue;
    for (const st of f.stairs) {
      const riseFloor = st.goesUp ? f : floors.find((q) => q.level === f.level - 1);
      const r = drawnStairRect(st, riseFloor?.height || 2900, segs);
      if (!r) continue;
      // 端との差が段 1 枚より短い側は、端まで（切断線の振れ・壁の芯との差）
      if (r.minX - st.minX < 270) r.minX = st.minX;
      if (r.minY - st.minY < 270) r.minY = st.minY;
      if (st.maxX - r.maxX < 270) r.maxX = st.maxX;
      if (st.maxY - r.maxY < 270) r.maxY = st.maxY;
      const area = (q: Rect) => (q.maxX - q.minX) * (q.maxY - q.minY);
      if (area(r) > area(st) * 0.95 || area(r) < area(st) * 0.1) continue;
      const F = stairFrame(st);
      const s = [r.minX, r.maxX].flatMap((x) => [r.minY, r.maxY].map((y) => ({ s: ((x - F.o.x) * F.u.x + (y - F.o.y) * F.u.y) / F.Ls, t: ((x - F.o.x) * F.r.x + (y - F.o.y) * F.r.y) / F.Lt })));
      const rd = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
      st.drawn = { s0: rd(Math.min(...s.map((q) => q.s))), s1: rd(Math.max(...s.map((q) => q.s))), t0: rd(Math.min(...s.map((q) => q.t))), t1: rd(Math.max(...s.map((q) => q.t))) };
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${f.level}F ${st.id} 図に描いてある範囲: ${[r.minX, r.minY, r.maxX, r.maxY].map(Math.round).join(',')}（全長 ${[st.minX, st.minY, st.maxX, st.maxY].map(Math.round).join(',')}）`);
    }
  }
}
