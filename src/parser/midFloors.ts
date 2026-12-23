/**
 * 途中の高さの床（中間の高さのホール・スキップフロア）を読む（チケット 50）。
 *
 * 図面の根拠: 上の階の図で、両端に UP と DN の書かれた段の列が 2 つ、同じ向きに一直線に並び、手前の列の DN と先の列の UP が向き合っていて、間が床。
 * 手前の列を昇り切った所から先の列をまた昇るので、間の床は、上の階の床より低い（列が 1 つだけなら、ふつうの折り返し階段の戻る列に両方の向きを書いた図）。
 *
 * 形にするのは、次もそろうときだけ（どちらかが欠ければ作らず、「要確認」に出す）:
 *  - 下の階の図: UP の付いた昇り始めの列 R が、踊り場をはさんで P につながる（折り返し）、または P と同じ場所・同じ向き（まっすぐ）
 *  - 段の数から出した蹴上が 150〜230
 * 高さは「途中の床までの蹴上の数 ÷ 全部の蹴上の数 × 階から階まで」。踏面 n 枚の列の蹴上は n + 1（上がり切りの 1 段は着く床の縁）。
 * 床の下の使い方・途中の床に向く戸の先の床の高さは図に無いので、決めずに確かめてもらう（core/heightTodo.ts）。
 * 部屋・面積には触らない。切り替え: globalThis.__NO_MID_FLOOR
 */
import type { Floor, MidLevel, Opening, Stair, StairFlight, Vec2 } from '../core/types';
import { floorName } from '../core/basement';

interface LineSeg {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
  source?: string;
}
export interface MidSheet {
  segs: LineSeg[];
  texts: { str: string; x: number; y: number }[];
}

/** 段の並び 1 つ。c = 昇り降りの向きの軸（vert なら x、そうでなければ y）、w = 幅の向きの軸 */
interface Ladder {
  vert: boolean;
  c0: number;
  c1: number;
  w0: number;
  w1: number;
  n: number;
  /** UP・DN の字が付いた端の位置（c0 か c1） */
  up?: number;
  dn?: number;
}

const near = (a: number, b: number, t: number) => Math.abs(a - b) <= t;

/** 等しい間隔（180〜300）で並ぶ、同じ長さの線（踏面 2 枚以上） */
export function treadLadders(segs: LineSeg[], shift: Vec2 = { x: 0, y: 0 }): Ladder[] {
  const out: Ladder[] = [];
  for (const vert of [true, false]) {
    // 同じ線の上の切れ端（段の両脇の側板の線で切れる）をつなぐ
    const at = new Map<number, [number, number][]>();
    const keys: number[] = [];
    for (const s of segs) {
      if (s.dashed || (s.source && s.source !== 'stroke')) continue;
      const a = { x: s.a.x + shift.x, y: s.a.y + shift.y };
      const b = { x: s.b.x + shift.x, y: s.b.y + shift.y };
      const [ca, cb, wa, wb] = vert ? [a.x, b.x, a.y, b.y] : [a.y, b.y, a.x, b.x];
      if (!near(ca, cb, 2) || Math.abs(wa - wb) < 20) continue;
      let k = keys.find((q) => near(q, ca, 4));
      if (k == null) keys.push((k = ca));
      if (!at.has(k)) at.set(k, []);
      at.get(k)!.push([Math.min(wa, wb), Math.max(wa, wb)]);
    }
    const lines: { c: number; w0: number; w1: number }[] = [];
    for (const [c, runs] of at) {
      runs.sort((p, q) => p[0] - q[0]);
      let cur: [number, number] | null = null;
      for (const r of runs) {
        if (cur && r[0] <= cur[1] + 70) cur[1] = Math.max(cur[1], r[1]);
        else {
          if (cur) lines.push({ c, w0: cur[0], w1: cur[1] });
          cur = [r[0], r[1]];
        }
      }
      if (cur) lines.push({ c, w0: cur[0], w1: cur[1] });
    }
    const pool = lines.filter((l) => l.w1 - l.w0 >= 600 && l.w1 - l.w0 <= 2800).sort((p, q) => p.c - q.c);
    const used = new Set<object>();
    for (const l of pool) {
      if (used.has(l)) continue;
      const row = pool.filter((q) => !used.has(q) && q.c >= l.c && near(q.w0, l.w0, 40) && near(q.w1, l.w1, 40));
      let run = [row[0]];
      let pitch = 0;
      for (const q of row.slice(1)) {
        const d = q.c - run[run.length - 1].c;
        if (d < 40) continue;
        if (pitch ? !near(d, pitch, 12) : d < 180 || d > 300) break;
        pitch ||= d;
        run = [...run, q];
      }
      if (run.length < 2) continue;
      // 端の段鼻の線は、続く床の縁の線とひと続きで、長く引かれていることがある（半分の幅の列の上がり口など）
      const cover = (c: number) => lines.find((q) => !run.includes(q) && near(q.c, c, 12) && q.w0 <= l.w0 + 40 && q.w1 >= l.w1 - 40);
      const head = cover(run[0].c - pitch);
      const tail = cover(run[run.length - 1].c + pitch);
      run = [...(head ? [head] : []), ...run, ...(tail ? [tail] : [])];
      if (run.length < 3) continue;
      run.forEach((q) => used.add(q));
      out.push({ vert, c0: run[0].c, c1: run[run.length - 1].c, w0: l.w0, w1: l.w1, n: run.length - 1 });
    }
  }
  return out;
}

/** 端のすぐ外（450mm まで。文字の中心）にある UP・DN を付ける */
function mark(ladders: Ladder[], texts: MidSheet['texts'], shift: Vec2): Ladder[] {
  const words = texts
    .map((t) => ({ s: t.str.normalize('NFKC').trim().toUpperCase(), x: t.x + shift.x, y: t.y + shift.y }))
    .filter((t) => t.s === 'UP' || t.s === 'DN');
  for (const l of ladders)
    for (const t of words) {
      const [c, w] = l.vert ? [t.x, t.y] : [t.y, t.x];
      if (w < l.w0 - 60 || w > l.w1 + 60) continue;
      const end = c <= l.c0 && l.c0 - c <= 450 ? l.c0 : c >= l.c1 && c - l.c1 <= 450 ? l.c1 : null;
      if (end == null) continue;
      if (t.s === 'UP') l.up ??= end;
      else l.dn ??= end;
    }
  return ladders;
}

/** 幅の向きの端を、すぐ外（130 まで）の壁の芯へ */
function toWall(f: Floor, vert: boolean, c: number, w: number, dir: 1 | -1): number {
  let best = w;
  for (const q of f.walls) {
    const [ca, cb, wa, wb] = vert ? [q.a.x, q.b.x, q.a.y, q.b.y] : [q.a.y, q.b.y, q.a.x, q.b.x];
    if (!near(wa, wb, 3) || Math.min(ca, cb) > c || Math.max(ca, cb) < c) continue;
    const d = (wa - w) * dir;
    if (d >= -10 && d <= 130 && d > (best - w) * dir) best = wa;
  }
  return best;
}

/** 点（c, w）から向き dir へ、いちばん近い直交する壁の芯までの距離 */
function wallAhead(f: Floor, vert: boolean, c: number, w: number, dir: number): number {
  let best = Infinity;
  for (const q of f.walls) {
    const [ca, cb, wa, wb] = vert ? [q.a.x, q.b.x, q.a.y, q.b.y] : [q.a.y, q.b.y, q.a.x, q.b.x];
    if (!near(ca, cb, 3) || Math.min(wa, wb) > w || Math.max(wa, wb) < w) continue;
    const d = (ca - c) * dir;
    if (d > 60) best = Math.min(best, d);
  }
  return best;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };
const box = (vert: boolean, c0: number, c1: number, w0: number, w1: number): Box => {
  const [a, b] = [Math.min(c0, c1), Math.max(c0, c1)];
  return vert ? { minX: a, maxX: b, minY: w0, maxY: w1 } : { minX: w0, maxX: w1, minY: a, maxY: b };
};
const poly = (b: Box): Vec2[] => [
  { x: b.minX, y: b.minY },
  { x: b.maxX, y: b.minY },
  { x: b.maxX, y: b.maxY },
  { x: b.minX, y: b.maxY },
];
const share = (a: Box, b: Box) => {
  const ix = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const iy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ix > 0 && iy > 0 ? (ix * iy) / Math.min((a.maxX - a.minX) * (a.maxY - a.minY), (b.maxX - b.minX) * (b.maxY - b.minY)) : 0;
};
/** 昇る（降りる）向き dir の、入る側の辺 */
const entryOf = (vert: boolean, dir: number): Stair['entry'] => (vert ? (dir > 0 ? 'w' : 'e') : dir > 0 ? 'n' : 's');
/** 昇る人の左手から測った幅の割合（stairFrame の t の向き: w → +y、n → −x、s → +x、e → −y） */
const across = (entry: Stair['entry'], w0: number, w1: number, L: [number, number]): [number, number] => {
  const W = L[1] - L[0];
  const plus = entry === 'w' || entry === 's';
  const a = plus ? (w0 - L[0]) / W : (L[1] - w1) / W;
  const b = plus ? (w1 - L[0]) / W : (L[1] - w0) / W;
  return [Math.round(a * 1e4) / 1e4, Math.round(b * 1e4) / 1e4];
};
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const nextId = (f: Floor, pre: string, have: { id: string }[]) => {
  let k = have.length + 1;
  while (have.some((q) => q.id === `F${f.level}-${pre}${k}`)) k++;
  return `F${f.level}-${pre}${k}`;
};

export function readMidFloors(floors: Floor[], sheetOf: (f: Floor) => MidSheet | undefined, shift: Vec2 = { x: 0, y: 0 }, warnings: string[] = []): number {
  if ((globalThis as { __NO_MID_FLOOR?: boolean }).__NO_MID_FLOOR) return 0;
  const trace = (globalThis as { __stairTrace?: string[] }).__stairTrace;
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  let done = 0;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const lo = sorted[i];
    const up = sorted[i + 1];
    const upSheet = sheetOf(up);
    if (!upSheet) continue;
    /** 階段の着く辺を、上の階の部屋の縁（頂点の座標）へ。1cm 未満のすき間を残さない */
    const snap = (v: boolean, c: number) => {
      let best = Math.round(c);
      let d = 30;
      for (const r of up.rooms)
        for (const p of r.polygon) {
          const q = v ? p.x : p.y;
          if (Math.abs(q - c) < d) {
            d = Math.abs(q - c);
            best = q;
          }
        }
      return best;
    };
    const both = mark(treadLadders(upSheet.segs, shift), upSheet.texts, shift).filter((l) => l.up != null && l.dn != null && l.up !== l.dn);
    if (!both.length) continue;
    const loSheet = sheetOf(lo);
    const starts = loSheet ? mark(treadLadders(loSheet.segs, shift), loSheet.texts, shift).filter((l) => l.up != null && l.dn == null) : [];
    trace?.push(`${up.level}F UP と DN の両方が付いた段の並び ${both.length}: ${both.map((l) => `${l.vert ? 'x' : 'y'}${Math.round(l.c0)}-${Math.round(l.c1)} 幅${Math.round(l.w0)}-${Math.round(l.w1)} ${l.n}段 UP=${Math.round(l.up!)} DN=${Math.round(l.dn!)}`).join(' / ')}`);
    const rise = lo.height || 2900;
    let made = false;
    /** 途中の床があると分かったが、形にできなかった所 */
    let seen: Ladder | undefined;
    for (const Q of both) {
      const dir = Math.sign(Q.dn! - Q.up!);
      // P: DN の端が、Q の UP の端の手前（600〜3,000。間が途中の床）。同じ向きに昇り、幅の範囲が Q の中
      const P = both.filter((l) => l !== Q && l.vert === Q.vert && Math.sign(l.dn! - l.up!) === dir && l.w0 >= Q.w0 - 100 && l.w1 <= Q.w1 + 100 && (Q.up! - l.dn!) * dir >= 600 && (Q.up! - l.dn!) * dir <= 3000).sort((a, b) => (Q.up! - a.dn!) * dir - (Q.up! - b.dn!) * dir)[0];
      if (!P) continue;
      seen = Q;
      const v = Q.vert;
      const arrive = snap(v, P.dn!);
      const leave = snap(v, Q.up!);
      const reach = snap(v, Q.dn!);
      // R: 下の階の昇り始め。折り返し = 上の端が P の下の端とそろい、向きが逆で、その先が踊り場／まっすぐ = P と同じ場所
      const top = (l: Ladder) => (l.up === l.c0 ? l.c1 : l.c0);
      const fold = starts.find((l) => l.vert === v && Math.sign(top(l) - l.up!) === -dir && near(top(l), P.up!, 120) && P.w0 >= l.w0 - 100 && P.w1 <= l.w1 + 100);
      const straight = fold ? undefined : starts.find((l) => l.vert === v && Math.sign(top(l) - l.up!) === dir && near(l.up!, P.up!, 120) && near(top(l), P.dn!, 120) && l.n === P.n);
      const R = fold ?? straight;
      if (!R) continue;
      const side = (f: Floor, l: Ladder): [number, number] => {
        const c = (l.c0 + l.c1) / 2;
        return [toWall(f, v, c, l.w0, -1), toWall(f, v, c, l.w1, 1)];
      };
      const Lr = side(lo, R);
      const Lq = side(up, Q);
      const Lp = side(up, P);
      let land = 0;
      if (fold) {
        const ds = [0.2, 0.5, 0.8].map((k) => wallAhead(lo, v, P.up!, R.w0 + (R.w1 - R.w0) * k, -dir));
        land = Math.min(...ds);
        if (Math.max(...ds) - land > 60 || land < 700 || land > 1500) continue;
      }
      const below = R.n + 1 + (fold ? P.n + 1 : 0);
      const total = below + Q.n + 1;
      const riser = rise / total;
      if (riser < 150 || riser > 230) {
        trace?.push(`${lo.level}F 途中の床: 蹴上 ${Math.round(riser)} が 150〜230 に入らないので作らない`);
        continue;
      }

      // 下の階の側の 2 本
      const end = fold ? P.up! - dir * land : arrive;
      const rect = box(v, R.up!, end, Lr[0], Lr[1]);
      const Ls = Math.abs(end - R.up!);
      const entry = entryOf(v, Math.sign(end - R.up!));
      const sOf = (c: number) => r4(Math.abs(c - R.up!) / Ls);
      const rt = across(entry, Lr[0], Lr[1], Lr);
      const flights: StairFlight[] = [{ n: R.n, s0: 0, s1: fold ? sOf(P.up!) : 1, t0: rt[0], t1: rt[1] }];
      if (fold) {
        const pt = across(entry, near(Lp[0], Lr[0], 130) ? Lr[0] : P.w0, near(Lp[1], Lr[1], 130) ? Lr[1] : P.w1, Lr);
        flights.push({ n: 1, s0: sOf(P.up!), s1: 1, t0: 0, t1: 1, landing: true }, { n: P.n, s0: sOf(P.up!), s1: sOf(arrive), t0: pt[0], t1: pt[1] });
      }
      const id = nextId(lo, 'M', lo.midLevels ?? []);
      const old = lo.stairs.filter((s) => s.goesUp && !s.fromMid && !s.toMid && share(s, rect) >= 0.5).sort((a, b) => share(b, rect) - share(a, rect))[0];
      const pitch = Math.round(((R.c1 - R.c0) / R.n) * 10) / 10;
      const S1: Stair = { id: old?.id ?? nextId(lo, 'S', lo.stairs), ...rect, kind: fold ? 'u' : 'straight', entry, goesUp: true, treadPitch: pitch, toMid: id, flights };
      if (fold) S1.turn = (flights[2].t0 + flights[2].t1) / 2 > 0.5 ? 'right' : 'left';
      if (old) lo.stairs[lo.stairs.indexOf(old)] = S1;
      else lo.stairs.push(S1);
      const qEntry = entryOf(v, dir);
      const qRect = box(v, leave, reach, Lq[0], Lq[1]);
      const qPitch = Math.round(((Q.c1 - Q.c0) / Q.n) * 10) / 10;
      lo.stairs.push({ id: nextId(lo, 'S', lo.stairs), ...qRect, kind: 'straight', entry: qEntry, goesUp: true, treadPitch: qPitch, fromMid: id, flights: [{ n: Q.n, s0: 0, s1: 1, t0: 0, t1: 1 }] });

      // 上の階の図の側（降りる階段）: 同じ場所の古い読みを、図の 2 つの列に置き換える
      const pRect = box(v, P.up!, arrive, Lp[0], Lp[1]);
      const whole: Box = { minX: Math.min(pRect.minX, qRect.minX), minY: Math.min(pRect.minY, qRect.minY), maxX: Math.max(pRect.maxX, qRect.maxX), maxY: Math.max(pRect.maxY, qRect.maxY) };
      const gone = up.stairs.filter((s) => !s.goesUp && share(s, whole) >= 0.5);
      up.stairs = up.stairs.filter((s) => !gone.includes(s));
      const down = (r: Box, n: number, p: number, link: Pick<Stair, 'fromMid' | 'toMid'>, keep?: string): Stair => ({ id: keep ?? nextId(up, 'S', up.stairs), ...r, kind: 'straight', entry: entryOf(v, -dir), goesUp: false, treadPitch: p, ...link, flights: [{ n, s0: 0, s1: 1, t0: 0, t1: 1 }] });
      up.stairs.push(down(pRect, P.n, Math.round(((P.c1 - P.c0) / P.n) * 10) / 10, { toMid: id }, gone[0]?.id));
      up.stairs.push(down(qRect, Q.n, qPitch, { fromMid: id }));

      // 途中の床
      const polygon = poly(box(v, arrive, leave, Lq[0], Lq[1]));
      const inside = (p: Vec2) => p.x > polygon[0].x - 60 && p.x < polygon[2].x + 60 && p.y > polygon[0].y - 60 && p.y < polygon[2].y + 60;
      const label = upSheet.texts.find((t) => /ホール|廊下|踊り?場|スキップ|中二?階/.test(t.str) && inside({ x: t.x + shift.x, y: t.y + shift.y }));
      const doors = up.openings.filter((o) => facing(up, o, polygon)).map((o) => o.id);
      const mid: MidLevel = { id, ...(label ? { name: label.str.normalize('NFKC').trim() } : {}), polygon, offsetMm: Math.round((rise * below) / total), risers: { below, total }, ...(doors.length ? { askDoors: doors } : {}) };
      lo.midLevels = [...(lo.midLevels ?? []), mid];
      const drop = warnings.findIndex((w) => w.startsWith(`${lo.level}階: 階段は、図の `) && /踊り場で/.test(w));
      if (drop >= 0) warnings.splice(drop, 1);
      warnings.push(
        `${floorName(lo.level)}: 階段は、図の段のとおり ${R.n} 段${fold ? ` → 踊り場 → ${P.n} 段` : ''}で途中の高さの${mid.name ?? '床'}に着き、そこから ${Q.n} 段で${floorName(up.level)}に上がる形に読みました。途中の床の高さ +${mid.offsetMm.toLocaleString('ja-JP')}mm は図の段数から推定しています（要確認）`,
      );
      trace?.push(`${lo.level}F 途中の床 ${id}: ${R.n}${fold ? `＋踊り場 ${Math.round(land)}＋${P.n}` : ''} → +${mid.offsetMm} → ${Q.n}（全 ${total} 段・蹴上 ${riser.toFixed(1)}）`);
      made = true;
      done++;
    }
    if (!made && seen) {
      const l = seen;
      const c = l.vert ? { x: (l.c0 + l.c1) / 2, y: (l.w0 + l.w1) / 2 } : { x: (l.w0 + l.w1) / 2, y: (l.c0 + l.c1) / 2 };
      up.heightNotes = [...(up.heightNotes ?? []), { kind: 'mid', state: 'ask', text: 'UP・DN', x: Math.round(c.x), y: Math.round(c.y) }];
    }
  }
  return done;
}

/** 開口が、途中の床の縁に沿う壁にあるか */
function facing(f: Floor, o: Opening, p: Vec2[]): boolean {
  if (o.kind === 'window') return false;
  const w = f.walls.find((q) => q.id === o.wallId);
  if (!w) return false;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const t = (o.t0 + o.t1) / 2 / L;
  const c = { x: w.a.x + (w.b.x - w.a.x) * t, y: w.a.y + (w.b.y - w.a.y) * t };
  const alongX = Math.abs(w.b.x - w.a.x) > Math.abs(w.b.y - w.a.y);
  const [x0, x1, y0, y1] = [p[0].x, p[2].x, p[0].y, p[2].y];
  return alongX ? c.x > x0 && c.x < x1 && (near(c.y, y0, 150) || near(c.y, y1, 150)) : c.y > y0 && c.y < y1 && (near(c.x, x0, 150) || near(c.x, x1, 150));
}
