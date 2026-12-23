/**
 * 吹抜の手すりの区間（図面の壁・吹抜の縁から集めた線分）の整え方。3D の手すり（scene/building.ts）が使う。
 *
 * 曲がった縁の手すりは、弦に分けた壁・まっすぐな壁・角の切れ端に分かれて読まれる。そのまま 1 本ずつ立てると、
 * 角に腰高の壁の切れ端が残り、支柱が 2〜3 本重なり、短い横桟が柱の脇へ飛び出す。座標は図面 mm。
 */
import type { Vec2, Wall } from './types';
import { sameArc } from './arcWalls';

export interface Seg {
  a: Vec2;
  b: Vec2;
}

/** これより短い線分だけを「切れ端」とみなす */
const NUB = 300;
/** 端どうしが同じ点とみなす距離 */
const SAME = 20;

const len = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
const mid = (s: Seg): Vec2 => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });

/** 点から線分までの距離 */
export function distToSeg(p: Vec2, s: Seg): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const u = Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - s.a.x - dx * u, p.y - s.a.y - dy * u);
}

/**
 * 手すりの線の上に残った切れ端か: 300mm 未満で、どちらの端もほかの手すりの端とつながらず、真ん中がほかの手すりの線に乗っている
 * （曲がった手すりの弦は、端が次の弦とつながるので当たらない）
 */
export function isGuardNub(s: Seg, guards: readonly Seg[]): boolean {
  if (len(s) >= NUB) return false;
  const rest = guards.filter((g) => g !== s);
  if (rest.some((g) => [s.a, s.b].some((p) => dist(p, g.a) < SAME || dist(p, g.b) < SAME))) return false;
  const m = mid(s);
  return rest.some((g) => distToSeg(m, g) < 60);
}

/** 重なりを除いた手すりの区間: 切れ端と、ほかの長い区間にすっかり重なる短い区間（45mm 以内）を落とす */
export function cleanGuards<T extends Seg>(segs: readonly T[]): T[] {
  let out = segs.filter((s) => !isGuardNub(s, segs));
  for (const s of [...out].sort((p, q) => len(p) - len(q))) {
    if (len(s) >= NUB) break;
    if (out.some((g) => g !== s && len(g) > len(s) * 1.5 && distToSeg(s.a, g) < 45 && distToSeg(s.b, g) < 45)) out = out.filter((g) => g !== s);
  }
  return out;
}

/**
 * 吹抜の部屋に接しない（吹抜の形の角の外にある）ために手すりと見なされなかった、曲がった手すりの続きの弦。
 * 同じ円弧の弦が手すりで、腰の高さ（1.2m 以下）に指定された弦を、つながる限り足す
 */
export function arcGuardMates(walls: readonly Wall[], isGuard: (w: Wall) => boolean): Wall[] {
  const on = new Set(walls.filter(isGuard));
  const out: Wall[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of walls) {
      if (on.has(w) || w.exterior || w.drawn === 'cut' || !(w.topMm != null && w.topMm <= 1200)) continue;
      if (![...on].some((g) => sameArc(g, w) && [w.a, w.b].some((p) => dist(p, g.a) < SAME || dist(p, g.b) < SAME))) continue;
      on.add(w);
      out.push(w);
      grew = true;
    }
  }
  return out;
}

/** 線分 a→b のうち、cover の（ほぼ平行で reach 以内の）線分が沿っていない区間。minGap より短い区間は捨てる。戻り値は 0〜1 の割合の組 */
export function uncoveredSpans(s: Seg, cover: readonly Seg[], reach: number, minGap: number): [number, number][] {
  const L = len(s);
  if (L < 1) return [];
  const ux = (s.b.x - s.a.x) / L;
  const uy = (s.b.y - s.a.y) / L;
  const spans: [number, number][] = [];
  for (const c of cover) {
    const cl = len(c);
    if (cl < 1 || Math.abs((c.b.x - c.a.x) * uy - (c.b.y - c.a.y) * ux) / cl > Math.sin((8 * Math.PI) / 180)) continue;
    const off = (p: Vec2) => Math.abs((p.x - s.a.x) * uy - (p.y - s.a.y) * ux);
    if (Math.min(off(c.a), off(c.b)) >= reach) continue;
    const t = [c.a, c.b].map((p) => (p.x - s.a.x) * ux + (p.y - s.a.y) * uy).sort((p, q) => p - q);
    if (t[1] > 0 && t[0] < L) spans.push([Math.max(0, t[0]), Math.min(L, t[1])]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  let at = 0;
  for (const [t0, t1] of [...spans, [L, L] as [number, number]]) {
    if (t0 - at >= minGap) out.push([at / L, t0 / L]);
    at = Math.max(at, t1);
  }
  return out;
}
