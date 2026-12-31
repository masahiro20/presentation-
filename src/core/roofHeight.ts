/**
 * 屋根の塊ごとの軒の高さ（three 非依存）。
 *
 * 3D の屋根は、壁の天端 H の 40mm 上に屋根の下面、その上に厚み 160 を載せる。だから屋根の上の面は、軒側の外壁の芯で H + 200 を通る。
 * 立面図に描かれた屋根の線（上の面）は、軒高の 0〜170mm 上を通り、下屋ごとにも違う。塊に軒の高さ（RoofPatch.topMm）があれば、
 * 屋根はその高さに掛け、壁の立ち上がりは壁の天端から足す。globalThis.__NO_ROOF_MASS_TOP = true で元の動き（どの塊も壁の天端）
 */
import type { Floor, RoofPatch } from './types';
import { floorGrid, manualLoopsOf, maskComponents, patchFor, patchLoop } from './roofGrid';

/** 屋根の軒の高さ（壁の天端にあたる高さ）から、外壁の芯での屋根の上の面まで（mm。40 + 厚み 160） */
export const ROOF_SURFACE_MM = 200;
/** 外壁の芯から、壁の天端を隠すのに要る出（mm。壁厚の半分 + 15） */
const FACE_MM = 95;

/** 塊の手直しの軒の高さ（その階の床からの mm）。無ければ null。手で足した屋根（loop・rect）は別に扱う */
export function massTopMm(p: RoofPatch | undefined): number | null {
  if ((globalThis as { __NO_ROOF_MASS_TOP?: boolean }).__NO_ROOF_MASS_TOP) return null;
  return p?.topMm != null && (p.box || !patchLoop(p)) ? p.topMm : null;
}

/** 壁の天端 wallTop（床からの mm）が屋根の上に突き出さない、いちばん低い軒の高さ */
const lowestTop = (wallTop: number, slope: number) => wallTop + 10 - ROOF_SURFACE_MM + slope * FACE_MM;

/** 画面で持ち上げた高さ（mm）。手で足した屋根は topMm で決めるので 0 */
export const raiseOf = (p: RoofPatch | undefined): number => (p?.raiseMm && (p.box || !patchLoop(p)) ? Math.max(0, p.raiseMm) : 0);

/** 塊の軒の高さ（床からの mm）。壁の天端が屋根の上に出ない所まで上げる */
export function massEaveMm(p: RoofPatch | undefined, wallTop: number, slope: number): number {
  const t = massTopMm(p);
  return (t == null ? wallTop : Math.max(t, lowestTop(wallTop, slope))) + raiseOf(p);
}

/**
 * 最上階の屋根がどの塊も壁の天端 wallTop（床からの mm）より低く描かれているとき、壁の天端を下げる高さ。下げなくてよければ wallTop。
 * floor = これより下げない高さ（図面から読めた窓の上端など）
 */
export function loweredWallTop(floors: Floor[], f: Floor, patches: RoofPatch[] | undefined, wallTop: number, floor: number): number {
  const own = (patches ?? []).filter((p) => p.level === f.level && massTopMm(p) != null);
  if (!own.length || own.every((p) => p.topMm! >= lowestTop(wallTop, (p.pitch ?? 0) / 10))) return wallTop;
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  const g = floorGrid(sorted, sorted.indexOf(f), manualLoopsOf(patches, f.level));
  const tops: number[] = [];
  for (const c of maskComponents(g.xs, g.zs, g.mask)) {
    const p = patchFor(patches, f.level, c, g.xs, g.zs, g.nx);
    const t = massTopMm(p);
    if (t != null) tops.push(t);
    else if (c.rects.reduce((s, r) => s + (r.maxX - r.minX) * (r.maxY - r.minY), 0) >= 1e6) return wallTop;
  }
  // 箱に分けた屋根（core/roofBoxes）: 高さの無い箱が 1 つでもあれば、壁は下げない
  for (const p of patches ?? []) {
    if (p.level !== f.level || !p.box || p.omit) continue;
    const t = massTopMm(p);
    if (t == null) return wallTop;
    tops.push(t);
  }
  return tops.length ? Math.min(wallTop, Math.max(floor, ...tops)) : wallTop;
}
