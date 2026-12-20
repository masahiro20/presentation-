/**
 * 外形の角・継ぎ目のすき間の検査。
 *
 * 3D の壁は、壁芯（a→b）に厚みを付けた箱を 1 本ずつ立てる。箱どうしが外形の上でつながっていないと、外観・夜景・内観に
 * 床から軒までの縦の筋（向こうが見える・夜は室内の光が漏れる）が出る。ここでは、階の外形（壁芯の輪郭）の上を一周して
 *  - 切れ目（slit）: 外形の線の上に、どの壁の箱も掛かっていない区間（5mm 以上・半間未満）
 *  - 欠け（notch）: 外形の直角の角で、2 本の壁の面の交点（外の角・内の角）まで箱が届いていない所
 * を数える。外形の線がすべて壁の箱に覆われていれば、平面の上では外から中へ抜ける道が無い。
 *
 * 半間（455）以上の抜けは、車庫・ポーチの開いた面か、読み取りで壁が無い所（parser/envelope.ts が補う）なので、ここでは数えない。
 */
import { isArcChord } from './arcWalls';
import type { Floor, Vec2, Wall } from './types';

export interface EnvelopeGap {
  kind: 'slit' | 'notch';
  /** 場所（外形の上の点。mm） */
  at: Vec2;
  /** すき間の幅（mm。欠けは欠けている角の一辺） */
  width: number;
  /** 取り合う壁の id */
  walls: string[];
}

/** これより狭いすき間は数えない（mm） */
export const GAP_MIN = 5;
/** これ以上の抜けは「開いた面」（mm） */
export const GAP_OPEN = 455;

interface Box {
  w: Wall;
  L: number;
  ux: number;
  uy: number;
  h: number;
}

function boxOf(w: Wall): Box | null {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 1) return null;
  return { w, L, ux: (w.b.x - w.a.x) / L, uy: (w.b.y - w.a.y) / L, h: w.thickness / 2 };
}

const along = (b: Box, p: Vec2) => (p.x - b.w.a.x) * b.ux + (p.y - b.w.a.y) * b.uy;
const offset = (b: Box, p: Vec2) => -(p.x - b.w.a.x) * b.uy + (p.y - b.w.a.y) * b.ux;

function inBox(b: Box, p: Vec2, tol: number): boolean {
  const t = along(b, p);
  return t >= -tol && t <= b.L + tol && Math.abs(offset(b, p)) <= b.h + tol;
}

/** 線分 p→q のうち、箱 b（tol だけ広げる）の中にある区間（p からの距離）。無ければ null */
function clipToBox(b: Box, p: Vec2, q: Vec2, tol: number): [number, number] | null {
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  if (len < 1e-6) return null;
  let s0 = 0;
  let s1 = len;
  const cut = (v0: number, v1: number, lo: number, hi: number): boolean => {
    const d = (v1 - v0) / len;
    if (Math.abs(d) < 1e-9) return v0 >= lo && v0 <= hi;
    let a = (lo - v0) / d;
    let c = (hi - v0) / d;
    if (a > c) [a, c] = [c, a];
    s0 = Math.max(s0, a);
    s1 = Math.min(s1, c);
    return s1 > s0;
  };
  if (!cut(along(b, p), along(b, q), -tol, b.L + tol)) return null;
  if (!cut(offset(b, p), offset(b, q), -b.h - tol, b.h + tol)) return null;
  return [s0, s1];
}

function uncovered(len: number, iv: [number, number][]): [number, number][] {
  const s = iv.slice().sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  let cur = 0;
  for (const [a, b] of s) {
    if (a > cur) out.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < len) out.push([cur, len]);
  return out;
}

/**
 * 階の外形の角・継ぎ目に残ったすき間。walls は 3D に立てる壁（省いた壁・手すりに置き換わる壁は渡さない）。
 * 渡さなければ階の壁すべて。
 */
export function envelopeGaps(f: Pick<Floor, 'outline' | 'walls'>, walls: Wall[] = f.walls): EnvelopeGap[] {
  const boxes = walls.map(boxOf).filter((b): b is Box => !!b);
  const out: EnvelopeGap[] = [];
  const near = (p: Vec2) =>
    boxes
      .filter((b) => inBox(b, p, 200))
      .map((b) => b.w.id)
      .slice(0, 4);
  for (const loop of f.outline) {
    const n = loop.length;
    if (n < 3) continue;
    // 1. 切れ目: 外形の辺の上で、どの箱にも入っていない区間。角をまたぐ切れ目は 1 つに数えるので、一周の長さの上でつなぐ
    const edges: { p: Vec2; q: Vec2; len: number; s: number }[] = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const p = loop[i];
      const q = loop[(i + 1) % n];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 1e-6) continue;
      edges.push({ p, q, len, s: total });
      total += len;
    }
    const pointAt = (s: number): Vec2 => {
      const m = ((s % total) + total) % total;
      const e = edges.find((x) => m >= x.s && m <= x.s + x.len) ?? edges[edges.length - 1];
      const k = (m - e.s) / e.len;
      return { x: e.p.x + (e.q.x - e.p.x) * k, y: e.p.y + (e.q.y - e.p.y) * k };
    };
    const holes: [number, number][] = [];
    for (const e of edges) {
      const iv: [number, number][] = [];
      for (const b of boxes) {
        const c = clipToBox(b, e.p, e.q, 1);
        if (c) iv.push(c);
      }
      for (const [s0, s1] of uncovered(e.len, iv)) {
        const last = holes[holes.length - 1];
        if (last && e.s + s0 - last[1] < 1e-6) last[1] = e.s + s1;
        else holes.push([e.s + s0, e.s + s1]);
      }
    }
    if (holes.length > 1 && holes[0][0] < 1e-6 && holes[holes.length - 1][1] > total - 1e-6) {
      const head = holes.shift()!;
      holes[holes.length - 1][1] += head[1] - head[0];
    }
    for (const [s0, s1] of holes) {
      const w = s1 - s0;
      if (w < GAP_MIN || w >= GAP_OPEN) continue;
      const at = pointAt((s0 + s1) / 2);
      out.push({ kind: 'slit', at, width: w, walls: near(at) });
    }

    // 2. 欠け: 直角の角で、両側の壁の面の交点まで箱が届いているか
    for (let i = 0; i < n; i++) {
      const v = loop[i];
      const p = loop[(i + n - 1) % n];
      const q = loop[(i + 1) % n];
      const l1 = Math.hypot(v.x - p.x, v.y - p.y);
      const l2 = Math.hypot(q.x - v.x, q.y - v.y);
      if (l1 < 60 || l2 < 60) continue;
      const u1 = { x: (v.x - p.x) / l1, y: (v.y - p.y) / l1 };
      const u2 = { x: (q.x - v.x) / l2, y: (q.y - v.y) / l2 };
      // 直角だけ（斜めの角は 3D で丸柱を立てて埋める。R 壁は面を突き合わせて作る）
      if (Math.abs(u1.x * u2.x + u1.y * u2.y) > 0.05) continue;
      const pick = (pt: Vec2, u: Vec2): Box | null => {
        let best: Box | null = null;
        for (const b of boxes) {
          if (isArcChord(b.w)) continue;
          if (Math.abs(b.ux * u.x + b.uy * u.y) < 0.998) continue;
          if (!inBox(b, pt, 1)) continue;
          if (!best || b.h > best.h) best = b;
        }
        return best;
      };
      const d = Math.min(40, l1 / 2, l2 / 2);
      const b1 = pick({ x: v.x - u1.x * d, y: v.y - u1.y * d }, u1);
      const b2 = pick({ x: v.x + u2.x * d, y: v.y + u2.y * d }, u2);
      if (!b1 || !b2) continue; // 壁が無い側は切れ目・開いた面として数える
      // 2 本の壁芯の交点
      const o1 = offset(b1, v);
      const c1 = { x: v.x + b1.uy * o1, y: v.y - b1.ux * o1 };
      const o2 = offset(b2, c1);
      const c = { x: c1.x + b2.uy * o2, y: c1.y - b2.ux * o2 };
      let worst = 0;
      for (const s1 of [1, -1])
        for (const s2 of [1, -1]) {
          // b1 の面（±h1）と b2 の面（±h2）の交点から、GAP_MIN だけ内へ入った点
          const k1 = s1 * (b1.h - GAP_MIN);
          const k2 = s2 * (b2.h - GAP_MIN);
          const pt = { x: c.x - b1.uy * k1 - b2.uy * k2, y: c.y + b1.ux * k1 + b2.ux * k2 };
          if (boxes.some((b) => inBox(b, pt, 0.5))) continue;
          worst = Math.max(worst, Math.min(b1.h, b2.h));
        }
      if (worst > 0) out.push({ kind: 'notch', at: v, width: worst, walls: [b1.w.id, b2.w.id] });
    }
  }
  return out;
}
