/**
 * 立面図から、下屋のパラペット（屋根より高く立ち上がる外壁）の範囲と高さを読む。
 *
 * 3D の下屋の外壁は屋根の下で止まるので、立ち上がりの壁で屋根を隠した家では、屋根の縁と勾配がそのまま見えていた。
 * 立面図では、立ち上がりは
 *   - 正面の面: 屋根の面より高い水平な線（笠木）が、建物の角の縦線の上に載る。もう一方の端も角か、2 階の壁の縦線に突き当たる
 *   - 横の面: その壁の外面の位置に、同じ高さで終わる縦線が立つ
 * の両方で描かれる。両方がそろった範囲だけ立てる（奥にある別の壁の立ち上がり・軒先の線・横張りの目地を取り違えない）。
 * 正面の線のすぐ内側に、壁の厚みぶん離れた縦線が 1〜2 本だけあるときは、見えているのは横の壁の切り口で、線は奥の壁のもの。
 * 角で終わる立ち上がりは、横の面にその壁の厚みの切り口が見えているか、角を回った先の壁も立ち上がっているときだけ立てる
 * （平面図と立面図の角の位置が合わない家で、屋根の上に 1 枚だけ壁が立つのを防ぐ）。
 * globalThis.__NO_ELEV_PARAPET = true で元の動き
 */
import type { Floor, RoofPatch, Vec2, Wall } from '../core/types';
import { massTopMm, ROOF_SURFACE_MM } from '../core/roofHeight';
import { cellIndex, floorGrid, maskComponents, patchFor, roofLoops, type RoofComp, type RoofGrid } from '../core/roofGrid';
import { insideLoops } from '../core/geometry';
import { AXES, facadeExtent } from './elevationWindows';
import type { PlacedView } from './elevationRoof';

/** 角・縦線の位置のずれの許容（mm）。笠木は壁の角から少し出る */
const CORNER = 170;
const NEAR = 60;
/** 笠木の見付け: 縦線の上端は笠木の下端で止まる */
const COPING = 130;
/** これより高い立ち上がりは 2 階の壁とみなす */
const RISE_MAX = 1500;

export interface ParapetReading {
  wall: Wall;
  level: number;
  t0: number;
  t1: number;
  topMm: number;
}
/** 角で終わる側の点と、横の面に切り口が見えているか */
interface Run {
  reads: ParapetReading[];
  corners: Vec2[];
  cut: boolean;
}
const dot = (p: Vec2, q: Vec2) => p.x * q.x + p.y * q.y;

interface Side {
  walls: Wall[];
  n: Vec2;
  /** 壁の外面の位置（n に沿って） */
  face: number;
}
/** 同じ面に続く外壁をまとめる（途中で切り分けた壁を 1 枚として見る） */
function sidesOf(f: Floor): Side[] {
  const out: Side[] = [];
  for (const w of f.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (!w.exterior || !w.outsideSign || w.arc || w.topMm != null || L < 1) continue;
    const n = { x: (-(w.b.y - w.a.y) / L) * w.outsideSign, y: ((w.b.x - w.a.x) / L) * w.outsideSign };
    const face = dot(w.a, n) + w.thickness / 2;
    const s = out.find((q) => dot(q.n, n) > 0.999 && Math.abs(q.face - face) <= 20 && q.walls.some((v) => [v.a, v.b].some((p) => [w.a, w.b].some((r) => Math.hypot(p.x - r.x, p.y - r.y) <= 200))));
    if (s) s.walls.push(w);
    else out.push({ walls: [w], n, face });
  }
  return out;
}

/** 点での下屋の屋根の面の高さ（GL から mm）。下屋の掛かっていない所は null。高さが読めていない塊は標準の下屋の縁（壁の天端 + 厚み） */
function roofSurface(g: RoofGrid & { f: Floor }, comps: RoofComp[], patches: RoofPatch[] | undefined, wallTop: number, p: Vec2): number | null {
  const i = cellIndex(g.xs, p.x);
  const j = cellIndex(g.zs, p.y);
  const comp = i >= 0 && j >= 0 ? comps.find((c) => c.cells.has(j * g.nx + i)) : undefined;
  if (!comp) return null;
  const patch = patchFor(patches, g.f.level, comp, g.xs, g.zs, g.nx);
  const top = massTopMm(patch);
  if (!patch || top == null) return wallTop + ROOF_SURFACE_MM;
  const b = comp.bbox;
  const k = (patch.pitch ?? 0) / 10;
  const run =
    patch.kind === 'shed'
      ? patch.high === 'n' ? b.maxY - p.y : patch.high === 's' ? p.y - b.minY : patch.high === 'w' ? b.maxX - p.x : p.x - b.minX
      : patch.kind === 'gable'
        ? patch.ridge === 'x' ? Math.min(p.y - b.minY, b.maxY - p.y) : Math.min(p.x - b.minX, b.maxX - p.x)
        : 0;
  return g.f.elevation + top + ROOF_SURFACE_MM + Math.max(0, run) * k;
}

/** @param heightsKnown 階の高さを立面図の寸法から読めているか（推定の階高では、線の高さと壁の高さを比べられない） */
export function readParapets(floorsIn: Floor[], placed: PlacedView[], patches: RoofPatch[] | undefined, heightsKnown = true): ParapetReading[] {
  if ((globalThis as { __NO_ELEV_PARAPET?: boolean }).__NO_ELEV_PARAPET || !heightsKnown) return [];
  const floors = [...floorsIn].sort((a, b) => a.level - b.level);
  const views = placed.map((p) => {
    const base = facadeExtent(floors, AXES[p.axis].r)[0] + p.off;
    return {
      p,
      ax: AXES[p.axis],
      lines: (p.v.levelLines ?? []).map((l) => ({ z: l.z0, s0: base + l.u0, s1: base + l.u1 })),
      ups: (p.v.uprights ?? []).map((q) => ({ s: base + q.u, z0: q.z0, z1: q.z1 })),
    };
  });
  const out: ParapetReading[] = [];
  for (let k = 0; k + 1 < floors.length; k++) {
    const f = floors[k];
    const wallTop = floors[k + 1].elevation;
    const g = floorGrid(floors, k);
    const comps = maskComponents(g.xs, g.zs, g.mask);
    let runs: Run[] = [];
    const upper = floors.slice(k + 1).flatMap((h) => roofLoops(h));
    for (const side of sidesOf(f)) {
      const { n, face } = side;
      const front = views.find((v) => v.p.byWindows && dot(v.ax.n, n) > 0.99);
      if (!front) continue;
      const r = front.ax.r;
      const ends = side.walls.flatMap((w) => [dot(w.a, r), dot(w.b, r)]);
      const [lo, hi] = [Math.min(...ends), Math.max(...ends)];
      const inner = side.walls[0].thickness / 2 + 200;
      const at = (s: number): Vec2 => ({ x: r.x * s + n.x * (face - inner), y: r.y * s + n.y * (face - inner) });
      let best: { z: number; s0: number; s1: number; corners: Vec2[]; cut: boolean } | null = null;
      for (const l of front.lines) {
        if (l.z < wallTop + 150 || l.z > wallTop + RISE_MAX || l.s0 < lo - CORNER || l.s1 > hi + CORNER || l.s1 - l.s0 < 600) continue;
        const near = (s: number) => front.ups.filter((q) => Math.abs(q.s - s) <= NEAR);
        const onCorner = (s: number, c: number) => Math.abs(s - c) <= CORNER && near(s).some((q) => q.z1 <= l.z + 10 && q.z1 >= l.z - COPING);
        const intoWall = (s: number) => near(s).some((q) => q.z0 <= l.z && q.z1 >= l.z + 300);
        const c0 = onCorner(l.s0, lo);
        const c1 = onCorner(l.s1, hi);
        if (!(c0 || c1) || !(c0 || intoWall(l.s0)) || !(c1 || intoWall(l.s1))) continue;
        // 横の壁の切り口（壁の厚みぶん内側の縦線）が見えていれば、線は奥の壁のもの。縦張りの外壁の目地（たくさん並ぶ）とは本数で分ける
        const cut = [...new Set(front.ups.filter((q) => q.s > l.s0 + 90 && q.s < l.s1 - 90 && q.z1 <= l.z + 10 && q.z1 >= l.z - COPING).map((q) => Math.round(q.s / 20)))].map((q) => q * 20);
        if (cut.length <= 2 && cut.some((s) => (c0 && s - l.s0 <= 400) || (c1 && l.s1 - s <= 400))) continue;
        // 横の面で、この高さで終わる縦線の、壁の外面からの深さ（内側が +）
        const depths = views.map((v) => {
          const d = dot(v.ax.r, n);
          return Math.abs(d) > 0.99 ? v.ups.filter((q) => q.z1 <= l.z + 10 && q.z1 >= l.z - COPING).map((q) => face - q.s * d) : [];
        });
        if (!depths.some((ds) => ds.some((q) => Math.abs(q) <= NEAR))) continue;
        // 内側の下屋の屋根の面より高い。家の外（ポーチの袖壁が続く所）は数えず、上の階の下に入る線は立ち上がりではない
        const s0 = Math.max(l.s0, lo + 100);
        const s1 = Math.min(l.s1, hi - 100);
        const pts = [0.05, 0.25, 0.5, 0.75, 0.95].map((t) => at(s0 + (s1 - s0) * t));
        if (pts.some((p) => insideLoops(p, upper))) continue;
        const surf = pts.map((p) => roofSurface(g, comps, patches, wallTop, p)).filter((h): h is number => h != null);
        if (surf.length < 2 || surf.some((h) => l.z < h + 80)) continue;
        if (best && !(l.s1 - l.s0 > (best.s1 - best.s0) * 0.9 && l.z > best.z)) continue;
        const corner = (c: number): Vec2 => ({ x: r.x * c + n.x * face, y: r.y * c + n.y * face });
        best = { z: l.z, s0: l.s0, s1: l.s1, corners: [...(c0 ? [corner(lo)] : []), ...(c1 ? [corner(hi)] : [])], cut: depths.some((ds) => ds.some((a) => Math.abs(a) <= CORNER && ds.some((b) => b - a >= 90 && b - a <= 400))) };
      }
      if (!best) continue;
      // 天端は笠木の上端の線（壁の角から少し出るので、縦線の上には載らない）
      const run = best;
      const top = Math.max(run.z, ...front.lines.filter((l) => l.z > run.z && l.z <= run.z + COPING && l.s0 >= run.s0 - CORNER && l.s1 <= run.s1 + CORNER && l.s1 - l.s0 >= (run.s1 - run.s0) * 0.9).map((l) => l.z));
      const reads: ParapetReading[] = [];
      for (const w of side.walls) {
        const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
        const sa = dot(w.a, r);
        const dir = dot({ x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L }, r);
        const ts = [(run.s0 - sa) * dir, (run.s1 - sa) * dir].map((t) => (t < CORNER ? 0 : t > L - CORNER ? L : Math.round(t)));
        const [t0, t1] = [Math.min(...ts), Math.max(...ts)];
        if (t1 - t0 >= 100) reads.push({ wall: w, level: f.level, t0, t1, topMm: Math.round(top - f.elevation) });
      }
      runs.push({ reads, corners: run.corners, cut: run.cut });
    }
    // 角の先が続いていない立ち上がりを外す（外した先に続いていた分も、もう一度見る）
    for (let n = -1; n !== runs.length; ) {
      n = runs.length;
      runs = runs.filter((a, _, all) => a.cut || a.corners.every((c) => all.some((b) => b !== a && b.corners.some((q) => Math.hypot(q.x - c.x, q.y - c.y) <= 300))));
    }
    out.push(...runs.flatMap((q) => q.reads));
  }
  return out;
}

/** 読んだ立ち上がりを壁に入れる（読み直すと入れ直す）。返り値: 知らせの文 */
export function applyParapets(floors: Floor[], reads: ParapetReading[]): string[] {
  for (const f of floors) for (const w of f.walls) delete w.parapets;
  for (const q of reads) (q.wall.parapets ??= []).push({ t0: q.t0, t1: q.t1, topMm: q.topMm });
  return reads.length ? [`立面図から、下屋の屋根より高く立ち上がる壁（パラペット）${reads.length} か所を読み取りました`] : [];
}
