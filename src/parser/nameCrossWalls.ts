/**
 * 室名の文字を横切る「弱い壁」を、その部屋の範囲だけ切り取る。
 *
 * 弱い壁（壁片は柱の塗りだけで、残りは帯の中の線 1 本を根拠にした窓・開口）は、柱の印・戸の枠・階段の縁の線が
 * 一直線に並んだだけのことがある。図面の壁は室名の文字の上を通らないので、室名の文字を横切る所は壁ではない。
 * 玄関の真ん中を通る線（玄関戸の枠と階段の縁が一直線）が全長「開口」の壁になり、玄関が幅 910 に割れ、
 * 玄関戸の前の床が LDK の一部になっていた。ホールの文字を横切る階段の縁の線で、ホールが 2 室に割れていた。
 *
 * 切り取る範囲: 文字の位置から壁に沿って両側へ進み、壁の軸に「突き当たる」線（片側から来て壁の軸で止まる線:
 * 階段の縁・部屋の境の線）か、直交する壁に当たるまで。軸を横切って両側へ抜ける線（上がり框・目地）では止めない。
 * 残りの区間（階段の縁など）は今までどおりの弱い壁として残す。
 *
 * 元の動きは globalThis.__NO_NAME_CROSS_WALL
 */
import type { Vec2 } from '../core/types';
import { classifyRoomName, normalizeText } from './labels';

export interface NameCrossWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  openings: { t0: number; t1: number }[];
  joinedA: boolean;
  joinedB: boolean;
  weak?: boolean;
}

export interface NameText {
  str: string;
  x: number;
  y: number;
  size: number;
  angle: number;
}

/** 文字列の幅（文字の高さを 1 とした目安。半角は 0.55） */
export function textWidth(t: NameText): number {
  let w = 0;
  for (const c of t.str.trim()) w += /[\u0020-\u007e\uff61-\uff9f]/.test(c) ? 0.55 : 1;
  return w * t.size;
}

/** 弱い壁 w を横切る室名の文字の、壁の軸の上の位置（t）。横切らなければ null */
function crossingAt(w: NameCrossWall, t: NameText): number | null {
  const len = w.t1 - w.t0;
  const vert = Math.abs(w.u.x) < 0.02;
  const horz = Math.abs(w.u.y) < 0.02;
  if (!vert && !horz) return null;
  const half = textWidth(t) / 2;
  const tc = t.x * w.u.x + t.y * w.u.y;
  if (tc <= w.t0 || tc >= w.t1 || len <= 0) return null;
  const across = t.x * w.n.x + t.y * w.n.y - w.o;
  // 縦の壁: 文字の真ん中あたり（横幅の中央 3 割）を通る。文字の端に掛かるだけの線（階段の縁の脇から書き始めた室名）は、
  // 文字の位置の誤差で掛かって見えることがあるので切らない。横の壁: 文字の高さの中ほどを通る
  if (vert ? Math.abs(across) < half * 0.3 : Math.abs(across) < t.size * 0.3) return tc;
  return null;
}

/**
 * 室名の文字を横切る弱い壁を、その部屋の範囲だけ切り取る。切り取った壁の数を返す（walls を書き換える）。
 * segs は図面の線（壁の軸に突き当たる線を探す）
 */
export function cutWeakWallsThroughNames<W extends NameCrossWall>(
  walls: W[],
  texts: NameText[],
  segs: { a: Vec2; b: Vec2 }[],
  isRoomName: (s: string) => boolean = (s) => classifyRoomName(s) != null,
): number {
  if ((globalThis as { __NO_NAME_CROSS_WALL?: boolean }).__NO_NAME_CROSS_WALL) return 0;
  const names = texts.filter((t) => Math.abs(Math.sin(t.angle)) < 0.1 && normalizeText(t.str).length >= 2 && isRoomName(t.str));
  let count = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w.weak) continue;
    const hits = names.map((t) => crossingAt(w, t)).filter((v): v is number => v != null);
    if (!hits.length) continue;
    const stops = stopsAlong(w, walls, segs);
    const spans: [number, number][] = hits.map((tc) => {
      const lo = Math.max(w.t0, ...stops.filter((s) => s < tc - 50));
      const hi = Math.min(w.t1, ...stops.filter((s) => s > tc + 50));
      return [lo, hi];
    });
    const parts = cutSpans(w, spans);
    walls.splice(i, 1, ...parts);
    i += parts.length - 1;
    count++;
  }
  return count;
}

/** 壁 w の軸の上で、止まる位置（直交する壁との交点、軸に突き当たる線の端） */
function stopsAlong(w: NameCrossWall, walls: NameCrossWall[], segs: { a: Vec2; b: Vec2 }[]): number[] {
  const out: number[] = [];
  const reach = w.d / 2 + 40;
  for (const v of walls) {
    if (v === w) continue;
    const den = w.u.x * v.n.x + w.u.y * v.n.y;
    if (Math.abs(den) < 0.9) continue;
    const nwv = w.n.x * v.n.x + w.n.y * v.n.y;
    const t = (v.o - nwv * w.o) / den;
    const p = { x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o };
    const tv = p.x * v.u.x + p.y * v.u.y;
    if (tv < v.t0 - v.d - w.d || tv > v.t1 + v.d + w.d) continue;
    out.push(t);
  }
  for (const s of segs) {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const L = Math.hypot(dx, dy);
    if (L < 300 || Math.abs((dx * w.u.x + dy * w.u.y) / L) > 0.17) continue;
    const na = s.a.x * w.n.x + s.a.y * w.n.y - w.o;
    const nb = s.b.x * w.n.x + s.b.y * w.n.y - w.o;
    // 片方の端が軸の帯の中、もう片方は帯の外（片側から来て軸で止まる線）
    const aIn = Math.abs(na) <= reach;
    const bIn = Math.abs(nb) <= reach;
    if (aIn === bIn) continue;
    const pe = aIn ? s.a : s.b;
    const t = pe.x * w.u.x + pe.y * w.u.y;
    if (t > w.t0 && t < w.t1) out.push(t);
  }
  return out;
}

/** 壁 w から spans を切り取った残り（80mm 未満の端は残さない）。開口は残りの範囲に切り詰める */
export function cutSpans<W extends NameCrossWall>(w: W, spans: [number, number][]): W[] {
  const sorted = spans.map(([a, b]) => [Math.max(w.t0, a), Math.min(w.t1, b)] as [number, number]).sort((p, q) => p[0] - q[0]);
  const keep: [number, number][] = [];
  let cur = w.t0;
  for (const [a, b] of sorted) {
    if (a - cur >= 80) keep.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (w.t1 - cur >= 80) keep.push([cur, w.t1]);
  const at = (t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  return keep.map(([lo, hi]) => ({
    ...w,
    t0: lo,
    t1: hi,
    a: at(lo),
    b: at(hi),
    openings: w.openings
      .map((op) => ({ ...op, t0: Math.max(op.t0, lo), t1: Math.min(op.t1, hi) }))
      .filter((op) => op.t1 - op.t0 >= 100),
    joinedA: lo > w.t0 + 1 ? false : w.joinedA,
    joinedB: hi < w.t1 - 1 ? false : w.joinedB,
  }));
}
