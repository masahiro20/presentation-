/**
 * 設備の記号を「描き方」に頼らずに読むための、形の材料（parser/fixtureScore.ts が使う）。
 *
 * 部屋ごとに、部屋の向き（斜めの部屋なら、その角度）に合わせた座標で
 *  - 端点のつながる線のひとまとまり（chain）
 *  - 重なる・触れ合う chain を寄せた、記号ひとつ分のまとまり（cluster）
 * を作り、大きさ・輪郭が中心のまわりをどれだけ囲んでいるか・丸み・先のすぼまりなどの「弱い手がかり」を数える。
 * 線の本数・並び・部品の分け方は見ない（同じ物でも CAD と部品集でまったく違うため）。
 */
import type { Room, Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';

export interface ShapeSeg {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
  source?: string;
}
export interface ShapeArc {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
  poly?: boolean;
}
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
/** 部屋の向きに合わせた座標（回転だけ）。to: 図面 → 部屋、back: 部屋 → 図面 */
export interface Frame {
  deg: number;
  to(p: Vec2): Vec2;
  back(p: Vec2): Vec2;
}
export interface Shape extends Box {
  segs: ShapeSeg[];
  /** 斜めの短い線の長さの割合（丸み） */
  curve: number;
  /** 中心から見て、輪郭の線がある向きの割合（0〜1。閉じた輪は 1） */
  ring: number;
}

export function frameOf(deg: number): Frame {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  if (!deg) return { deg, to: (p) => p, back: (p) => p };
  return { deg, to: (p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c }), back: (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }) };
}

/** 部屋の辺の向き（90° 周期）。長さの 15% 以上を占める向きだけ、長い順 */
export function roomAngles(room: Room): number[] {
  const acc: { deg: number; L: number }[] = [];
  let all = 0;
  room.polygon.forEach((a, i) => {
    const b = room.polygon[(i + 1) % room.polygon.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 300) return;
    all += L;
    let d = (((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 90 + 90) % 90;
    if (d > 89) d -= 90;
    const hit = acc.find((o) => Math.abs(o.deg - d) < 1.5);
    if (hit) {
      hit.deg = (hit.deg * hit.L + d * L) / (hit.L + L);
      hit.L += L;
    } else acc.push({ deg: d, L });
  });
  const out = acc.filter((o) => o.L >= all * 0.15).sort((p, q) => q.L - p.L).map((o) => (Math.abs(o.deg) < 0.6 ? 0 : o.deg));
  return out.length ? out : [0];
}

export const boxOfPts = (pts: Vec2[]): Box => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
};
export const segLen = (s: ShapeSeg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

/** 部屋の中の線（部屋の向きの座標）。円弧は短い線に。edge: 部屋の外形（壁芯）からこれより近い線は壁・建具なので外す */
export function linesInRoom(room: Room, segs: ShapeSeg[], arcs: ShapeArc[], f: Frame, edge: number): ShapeSeg[] {
  const bb = boxOfPts(room.polygon);
  const near = (p: Vec2) => p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY;
  const poly = room.polygon;
  const ok = (p: Vec2) => {
    if (!near(p) || !pointInPolygon(p, poly)) return false;
    for (let i = 0; i < poly.length; i++) if (distPointSegment(p, poly[i], poly[(i + 1) % poly.length]) < edge) return false;
    return true;
  };
  const out: ShapeSeg[] = [];
  for (const s of segs) {
    if (s.source === 'fill') continue;
    if (!near(s.a) || !near(s.b)) continue;
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    // 両端とも壁ぎわ（壁の中・壁に沿う線）なら外す。端だけが壁に触れる線（台の側面・便器の背の角）は残す
    if (!ok(m) && !(ok(s.a) && ok(s.b))) continue;
    out.push({ a: f.to(s.a), b: f.to(s.b), dashed: s.dashed, source: s.source });
  }
  for (const c of arcs) {
    if (c.poly || !near(c.p0) || !near(c.p3)) continue;
    let prev = c.p0;
    const pts: ShapeSeg[] = [];
    for (let i = 1; i <= 6; i++) {
      const t = i / 6;
      const u = 1 - t;
      const p = { x: u * u * u * c.p0.x + 3 * u * u * t * c.p1.x + 3 * u * t * t * c.p2.x + t * t * t * c.p3.x, y: u * u * u * c.p0.y + 3 * u * u * t * c.p1.y + 3 * u * t * t * c.p2.y + t * t * t * c.p3.y };
      pts.push({ a: f.to(prev), b: f.to(p), source: 'arc' });
      prev = p;
    }
    if (ok({ x: (c.p0.x + c.p3.x) / 2, y: (c.p0.y + c.p3.y) / 2 })) out.push(...pts);
  }
  return out;
}

/** 端点（tol 以内）でつながる線のまとまり */
export function chainsOf(segs: ShapeSeg[], tol = 6): ShapeSeg[][] {
  const up = segs.map((_, i) => i);
  const find = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const grid = new Map<string, { p: Vec2; i: number }[]>();
  segs.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const gx = Math.floor(p.x / tol);
      const gy = Math.floor(p.y / tol);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.hypot(q.p.x - p.x, q.p.y - p.y) <= tol) up[find(q.i)] = find(i);
      const k = `${gx},${gy}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push({ p, i });
    }
  });
  const by = new Map<number, ShapeSeg[]>();
  segs.forEach((s, i) => {
    const r = find(i);
    if (!by.has(r)) by.set(r, []);
    by.get(r)!.push(s);
  });
  return [...by.values()];
}

const N = 36;
export function shapeOf(segs: ShapeSeg[]): Shape {
  const b = boxOfPts(segs.flatMap((s) => [s.a, s.b]));
  let curve = 0;
  let all = 0;
  for (const s of segs) {
    const dx = Math.abs(s.b.x - s.a.x);
    const dy = Math.abs(s.b.y - s.a.y);
    const L = Math.hypot(dx, dy);
    all += L;
    if (Math.min(dx, dy) > L * 0.09 && L < 260) curve += L;
  }
  const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const hx = Math.max(1, (b.maxX - b.minX) / 2);
  const hy = Math.max(1, (b.maxY - b.minY) / 2);
  // 外形の半分より外を通る線だけで、中心のまわりを何割囲むか
  const hit = new Uint8Array(N);
  for (const s of segs) {
    const n = Math.max(1, Math.ceil(segLen(s) / 25));
    for (let i = 0; i <= n; i++) {
      const x = (s.a.x + ((s.b.x - s.a.x) * i) / n - c.x) / hx;
      const y = (s.a.y + ((s.b.y - s.a.y) * i) / n - c.y) / hy;
      if (Math.max(Math.abs(x), Math.abs(y)) < 0.6) continue;
      hit[Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * N) % N] = 1;
    }
  }
  return { ...b, segs, curve: all ? curve / all : 0, ring: hit.reduce((p, q) => p + q, 0) / N };
}

/** 重なる・触れ合う（gap 以内）まとまりを寄せる。寄せた後の外形が maxL を超えるなら寄せない */
export function clusterShapes(chains: ShapeSeg[][], gap: number, maxL: number): Shape[] {
  let list = chains.map((c) => ({ b: boxOfPts(c.flatMap((s) => [s.a, s.b])), c }));
  list = list.filter((o) => Math.max(o.b.maxX - o.b.minX, o.b.maxY - o.b.minY) <= maxL);
  let moved = list.length < 1500;
  while (moved) {
    moved = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const p = list[i].b;
        const q = list[j].b;
        if (p.minX - gap > q.maxX || q.minX - gap > p.maxX || p.minY - gap > q.maxY || q.minY - gap > p.maxY) continue;
        const u = { minX: Math.min(p.minX, q.minX), minY: Math.min(p.minY, q.minY), maxX: Math.max(p.maxX, q.maxX), maxY: Math.max(p.maxY, q.maxY) };
        if (Math.max(u.maxX - u.minX, u.maxY - u.minY) > maxL) continue;
        list[i] = { b: u, c: [...list[i].c, ...list[j].c] };
        list.splice(j, 1);
        j = i;
        moved = true;
      }
    }
  }
  return list.map((o) => shapeOf(o.c));
}

/** 向き dir の先から share の奥行の中の、線の広がり（幅。0〜1、外形の幅に対して） */
export function tipWidth(s: Shape, dir: Vec2, share: number): number {
  const horiz = dir.x !== 0;
  const lo = horiz ? s.minX : s.minY;
  const hi = horiz ? s.maxX : s.maxY;
  const D = (hi - lo) * share;
  let a = Infinity;
  let b = -Infinity;
  for (const q of s.segs) {
    const n = Math.max(1, Math.ceil(segLen(q) / 15));
    for (let i = 0; i <= n; i++) {
      const x = q.a.x + ((q.b.x - q.a.x) * i) / n;
      const y = q.a.y + ((q.b.y - q.a.y) * i) / n;
      const d = horiz ? (dir.x > 0 ? hi - x : x - lo) : dir.y > 0 ? hi - y : y - lo;
      if (d > D) continue;
      const w = horiz ? y : x;
      a = Math.min(a, w);
      b = Math.max(b, w);
    }
  }
  return b > a ? (b - a) / Math.max(1, horiz ? s.maxY - s.minY : s.maxX - s.minX) : 0;
}

/** 点から dir の向きの、部屋の外形（壁芯）までの距離。部屋の向きの座標 */
export function rayToEdge(poly: Vec2[], p: Vec2, dir: Vec2): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a.x - p.x) * ey - (a.y - p.y) * ex) / den;
    const u = ((a.x - p.x) * dir.y - (a.y - p.y) * dir.x) / den;
    if (u < -1e-6 || u > 1 + 1e-6 || t < -5) continue;
    best = Math.min(best, Math.max(0, t));
  }
  return best;
}
export const DIRS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/** 部屋の色ぼかし（同じ中心の輪が何重にも重なる塗り）の円弧を除く。物の輪郭は、同じ中心の輪が多くて 3〜4 重 */
export function withoutGlowRings(arcs: ShapeArc[]): ShapeArc[] {
  const key = (a: ShapeArc): { k: string; r: number } | null => {
    const m = { x: (a.p0.x + 3 * a.p1.x + 3 * a.p2.x + a.p3.x) / 8, y: (a.p0.y + 3 * a.p1.y + 3 * a.p2.y + a.p3.y) / 8 };
    const d = 2 * (a.p0.x * (m.y - a.p3.y) + m.x * (a.p3.y - a.p0.y) + a.p3.x * (a.p0.y - m.y));
    if (Math.abs(d) < 1) return null;
    const q = (p: Vec2) => p.x * p.x + p.y * p.y;
    const x = (q(a.p0) * (m.y - a.p3.y) + q(m) * (a.p3.y - a.p0.y) + q(a.p3) * (a.p0.y - m.y)) / d;
    const y = (q(a.p0) * (a.p3.x - m.x) + q(m) * (a.p0.x - a.p3.x) + q(a.p3) * (m.x - a.p0.x)) / d;
    return { k: `${Math.round(x / 40)},${Math.round(y / 40)}`, r: Math.round(Math.hypot(a.p0.x - x, a.p0.y - y) / 5) };
  };
  const by = new Map<string, Set<number>>();
  const ks = arcs.map((a) => (a.poly ? null : key(a)));
  for (const k of ks) if (k) (by.get(k.k) ?? by.set(k.k, new Set()).get(k.k)!).add(k.r);
  return arcs.filter((_, i) => !ks[i] || by.get(ks[i]!.k)!.size < 6);
}

/** 長い線（1.2m 以上）の向き（90° 周期）。平行な線が 2 本以上そろう向きだけ、長さの順に 3 つまで */
export function lineAngles(segs: ShapeSeg[]): number[] {
  const acc: { deg: number; L: number; n: number }[] = [];
  for (const s of segs) {
    const L = segLen(s);
    if (s.dashed || L < 1200) continue;
    let d = (((Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI) % 90 + 90) % 90;
    if (d > 89.4) d = 0;
    const hit = acc.find((o) => Math.abs(o.deg - d) < 1);
    if (hit) {
      hit.L += L;
      hit.n++;
    } else acc.push({ deg: d, L, n: 1 });
  }
  return acc.filter((o) => o.n >= 2).sort((p, q) => q.L - p.L).slice(0, 3).map((o) => (o.deg < 0.6 ? 0 : o.deg));
}
