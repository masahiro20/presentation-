/**
 * 寸法の表示（CAD・ウォークインホームの「選ぶと寸法が出る」）に使う純粋な計算。
 * 家具の足元から部屋の壁までの距離、窓・戸の両端から壁の端（隣の窓・戸）までの距離。座標は図面座標 mm
 */
import type { Floor, Opening, Vec2, Wall } from './types';

/** 点 p から向き dir（単位ベクトル）に進んで多角形の辺に最初に当たるまでの距離（mm）。当たらなければ null */
export function rayToPolygon(p: Vec2, dir: Vec2, poly: Vec2[]): number | null {
  let best: number | null = null;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = dir.x * ey - dir.y * ex;
    if (Math.abs(denom) < 1e-9) continue;
    const apx = a.x - p.x;
    const apy = a.y - p.y;
    const t = (apx * ey - apy * ex) / denom;
    const u = (apx * dir.y - apy * dir.x) / denom;
    if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 && (best == null || t < best)) best = t;
  }
  return best;
}

/** 家具の足元の寸法（m）: 幅 w・奥行 d・背面の位置 v0（中心から部屋側へ） */
export interface FootDims {
  w: number;
  d: number;
  v0: number;
}

/** 家具から部屋の壁までの距離（mm。壁芯の多角形までの距離から壁の半分の厚さを引いた、仕上げ面までの概算）。当たらなければ null */
export interface FurnitureGaps {
  /** 背面（壁ぎわ側）の壁まで */
  back: number | null;
  /** 正面（部屋側）の壁まで */
  front: number | null;
  /** 向かって左（家具の −u 側）の壁まで */
  sideA: number | null;
  /** 向かって右（家具の +u 側）の壁まで */
  sideB: number | null;
}

/** 家具のローカル座標（u = 幅方向、v = 奥行方向で部屋側が +）→ 図面座標 mm */
export function furnitureLocalToPlan(pos: { x: number; y: number; rot: number }, u: number, v: number): Vec2 {
  const r = (pos.rot * Math.PI) / 180;
  return { x: pos.x + (u * Math.cos(r) - v * Math.sin(r)) * 1000, y: pos.y + (u * Math.sin(r) + v * Math.cos(r)) * 1000 };
}

export function furnitureGaps(pos: { x: number; y: number; rot: number }, dims: FootDims, room: Vec2[], wallHalf = 60): FurnitureGaps {
  const r = (pos.rot * Math.PI) / 180;
  const uDir = { x: Math.cos(r), y: Math.sin(r) };
  const vDir = { x: -Math.sin(r), y: Math.cos(r) };
  const neg = (a: Vec2): Vec2 => ({ x: -a.x, y: -a.y });
  const gap = (from: Vec2, dir: Vec2): number | null => {
    const t = rayToPolygon(from, dir, room);
    return t == null ? null : Math.max(0, Math.round(t - wallHalf));
  };
  const { w, d, v0 } = dims;
  return {
    back: gap(furnitureLocalToPlan(pos, 0, v0), neg(vDir)),
    front: gap(furnitureLocalToPlan(pos, 0, v0 + d), vDir),
    sideA: gap(furnitureLocalToPlan(pos, -w / 2, v0 + d / 2), neg(uDir)),
    sideB: gap(furnitureLocalToPlan(pos, w / 2, v0 + d / 2), uDir),
  };
}

/** 窓・戸の両側の空き: 壁の始点側は手前の窓・戸の端（無ければ壁の端 0）まで、終点側は次の窓・戸（無ければ壁の端 L）まで */
export function openingGaps(op: Pick<Opening, 'id' | 'wallId' | 't0' | 't1'>, wallLen: number, others: Pick<Opening, 'id' | 'wallId' | 't0' | 't1'>[]): { lo: number; hi: number; left: number; right: number } {
  let lo = 0;
  let hi = wallLen;
  for (const o of others) {
    if (o.wallId !== op.wallId || o.id === op.id) continue;
    if (o.t1 <= op.t0 + 1) lo = Math.max(lo, o.t1);
    else if (o.t0 >= op.t1 - 1) hi = Math.min(hi, o.t0);
  }
  return { lo, hi, left: Math.max(0, Math.round(op.t0 - lo)), right: Math.max(0, Math.round(hi - op.t1)) };
}

/** mm の表示（3 桁区切り） */
export const mmText = (v: number) => Math.round(v).toLocaleString();

/** 平面図の寸法を入れる側 */
export type PlanDimSide = 'top' | 'bottom' | 'left' | 'right';

/**
 * 平面図の四周の寸法の刻み（外壁の通り芯の位置。小さい順）。外形（壁芯の多角形）だけから作る:
 * 袖壁・控え壁・柱の印・角を埋めるために伸ばした壁の端は拾わない（図面の寸法は通り芯で書かれている）。
 *
 * その側から建物を見たときの輪郭（top なら、各 x で一番上にある外形の辺）が段になる所・折れる所と、輪郭の両端を刻む。
 * 反対側の凹凸や、手前の壁に隠れる入隅は拾わない。minStep より近い刻みは 1 つにまとめる（両端は必ず残す）
 */
export function outlineDimTicks(outline: Vec2[][], side: PlanDimSide, minStep = 150): number[] {
  const horiz = side === 'top' || side === 'bottom';
  const sign = side === 'top' || side === 'left' ? 1 : -1;
  // u = 寸法を並べる向きの座標、v = その側からの奥行き（小さいほど手前）
  const edges: { u0: number; v0: number; u1: number; v1: number }[] = [];
  const us: number[] = [];
  for (const loop of outline) {
    if (loop.length < 3) continue;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const ua = horiz ? a.x : a.y;
      const ub = horiz ? b.x : b.y;
      const va = (horiz ? a.y : a.x) * sign;
      const vb = (horiz ? b.y : b.x) * sign;
      us.push(ua);
      if (Math.abs(ub - ua) < 1e-6) continue;
      edges.push(ua < ub ? { u0: ua, v0: va, u1: ub, v1: vb } : { u0: ub, v0: vb, u1: ua, v1: va });
    }
  }
  if (!us.length) return [];
  const cand = [...new Set(us.map((u) => Math.round(u * 10) / 10))].sort((p, q) => p - q);
  /** 区間 [ua, ub] で一番手前にある辺の、両端での奥行き（辺が無ければ null） */
  const front = (ua: number, ub: number): { va: number; vb: number } | null => {
    const um = (ua + ub) / 2;
    let best: { va: number; vb: number; vm: number } | null = null;
    for (const e of edges) {
      if (um < e.u0 || um > e.u1) continue;
      const at = (u: number) => e.v0 + ((e.v1 - e.v0) * (u - e.u0)) / (e.u1 - e.u0);
      const vm = at(um);
      if (!best || vm < best.vm) best = { va: at(ua), vb: at(ub), vm };
    }
    return best;
  };
  const spans = cand.slice(0, -1).map((u, i) => front(u, cand[i + 1]));
  const ticks: number[] = [];
  for (let i = 0; i < cand.length; i++) {
    const L = i > 0 ? spans[i - 1] : null;
    const R = i < spans.length ? spans[i] : null;
    if (!L || !R) {
      // 輪郭の端（建物の端・離れとの間）
      if (L || R) ticks.push(cand[i]);
      continue;
    }
    // 段（奥行きが飛ぶ）か、折れ（向きが変わる）
    const step = Math.abs(L.vb - R.va) > 1;
    const slopeL = (L.vb - L.va) / (cand[i] - cand[i - 1]);
    const slopeR = (R.vb - R.va) / (cand[i + 1] - cand[i]);
    if (step || Math.abs(slopeL - slopeR) > 0.02) ticks.push(cand[i]);
  }
  if (ticks.length <= 2) return ticks;
  // 近すぎる刻みをまとめる（両端は残す）
  const last = ticks[ticks.length - 1];
  const out: number[] = [ticks[0]];
  for (const t of ticks.slice(1, -1)) if (t - out[out.length - 1] > minStep && last - t > minStep) out.push(t);
  out.push(last);
  return out;
}

/** これより長い壁は、外形の外にあっても建物の通り（壁で囲った車庫・ピロティの壁）として寸法に入れる（mm。1 間より長い壁） */
const DIM_LONG_WALL = 1000;

/**
 * 壁の端の、通り芯での位置。角を埋めるために相手の壁厚の半分だけ伸ばしてある端は、相手の壁の芯との交点に戻す。
 * 相手のいない端はそのまま
 */
function centerlineEnd(walls: Pick<Wall, 'id' | 'a' | 'b' | 'thickness'>[], w: Pick<Wall, 'id' | 'a' | 'b' | 'thickness'>, p: Vec2): Vec2 {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  for (const q of walls) {
    if (q.id === w.id) continue;
    const ql = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
    if (ql < 300) continue;
    const vx = (q.b.x - q.a.x) / ql;
    const vy = (q.b.y - q.a.y) / ql;
    const cross = ux * vy - uy * vx;
    if (Math.abs(cross) < 0.5) continue;
    // p から q の芯までの距離と、q に沿った位置
    const n = -(p.x - q.a.x) * vy + (p.y - q.a.y) * vx;
    const t = (p.x - q.a.x) * vx + (p.y - q.a.y) * vy;
    if (Math.abs(n) > q.thickness / 2 + 5 || t < -q.thickness || t > ql + q.thickness) continue;
    // w の芯の線と q の芯の線の交点
    const k = ((q.a.x - p.x) * vy - (q.a.y - p.y) * vx) / cross;
    return { x: p.x + ux * k, y: p.y + uy * k };
  }
  return p;
}

/**
 * 平面図の四周の寸法の刻み。外形の刻み（outlineDimTicks）に、外形の外まで伸びる長い壁（壁で囲った車庫・ピロティ・袖壁ではない長い壁）の
 * 通り芯を足す。短い袖壁・控え壁・柱の印、手すり壁・塀（高さの指定がある壁）、外形の幅の中に収まる壁は足さない
 */
export function planDimTicks(f: Pick<Floor, 'outline' | 'walls'>, side: PlanDimSide, minStep = 150): number[] {
  const ticks = outlineDimTicks(f.outline, side, minStep);
  if (ticks.length < 2) return ticks;
  const horiz = side === 'top' || side === 'bottom';
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const extra: number[] = [];
  for (const w of f.walls) {
    if (w.arc || w.topMm != null) continue;
    if (Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) <= DIM_LONG_WALL) continue;
    for (const p of [w.a, w.b]) {
      const c = centerlineEnd(f.walls, w, p);
      const u = horiz ? c.x : c.y;
      if (u < lo - minStep || u > hi + minStep) extra.push(u);
    }
  }
  if (!extra.length) return ticks;
  // 外形の外の通りは、近いものどうしをまとめる（外側を残す）
  const below = extra.filter((u) => u < lo).sort((p, q) => p - q);
  const above = extra.filter((u) => u > hi).sort((p, q) => q - p);
  const outLo: number[] = [];
  for (const u of below) if (!outLo.length || u - outLo[outLo.length - 1] > minStep) outLo.push(u);
  const outHi: number[] = [];
  for (const u of above) if (!outHi.length || outHi[outHi.length - 1] - u > minStep) outHi.push(u);
  return [...outLo, ...ticks, ...outHi.reverse()];
}
