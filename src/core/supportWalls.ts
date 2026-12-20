/**
 * 上の階を受ける壁か、塀（建物の外の低い壁）かの見分け（three 非依存の純関数）。
 *
 * 建築の決まり:
 * - 下の階の部屋から離れて立つ壁（両側とも屋外）でも、上の階の外形の真下（外周の線の上か内側）にあれば、
 *   上の階を受けている壁（ピロティの袖壁・控え壁・玄関ポーチの壁）。上の階の床まで届く。
 * - 上の階の真下に無い、家から離れた壁は塀。高さは図面からは分からないので目隠し塀の高さ（1.8m）にする。
 * - 壁の一部だけが上の階の真下にあるときは、長さの半分以上が真下なら受ける壁（真下から外へ延びた先は袖壁として同じ高さ）、
 *   半分に満たなければ塀（敷地の塀が張り出しの下を少し通るだけ）。
 * 図面の線の太さ・塗りは、受ける壁も塀も同じ描き方の図面が多く（御社の提案図は両方とも壁の塗り）、見分けには使わない。
 * 「塀」「フェンス」の文字は、付いていれば読み取りの側で壁にしない（外構の線）。
 */
import { pointInPolygon } from './geometry';
import type { Vec2 } from './types';

/** 上の階の外周の線の「真下」とみなす幅（mm。壁芯と外形の線の読み取りのずれ） */
export const UNDER_EDGE_TOL = 250;
/** 家の外形からこの距離（mm）までの屋外の壁は、家に取り付く囲い（中庭の袖壁・ポーチの壁）として建物と同じ高さ */
export const ATTACHED_WALL_REACH = 900;

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/** 点から輪（複数）の辺までの最短距離。輪が無ければ Infinity */
export function distToLoops(p: Vec2, loops: Vec2[][]): number {
  let d = Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) d = Math.min(d, segDist(p, l[i], l[(i + 1) % l.length]));
  return d;
}

export const insideLoops = (p: Vec2, loops: Vec2[][]): boolean => loops.some((l) => l.length >= 3 && pointInPolygon(p, l));

/** 線分のうち、輪（上の階の外形）の真下（内側か、外周の線から tol 以内）にある長さの割合（0〜1） */
export function coveredByOutlines(a: Vec2, b: Vec2, outlines: Vec2[][], tol = UNDER_EDGE_TOL): number {
  const loops = outlines.filter((l) => l.length >= 3);
  if (!loops.length) return 0;
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 100));
  let hit = 0;
  for (let i = 0; i <= n; i++) {
    const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
    if (insideLoops(p, loops) || distToLoops(p, loops) <= tol) hit++;
  }
  return hit / (n + 1);
}

/** その壁が上の階を受ける壁か（長さの半分以上が、上の階の外形の真下にある） */
export function carriesUpperFloor(w: { a: Vec2; b: Vec2 }, upperOutlines: Vec2[][]): boolean {
  return coveredByOutlines(w.a, w.b, upperOutlines) >= 0.5;
}

/** 壁（両端と中点）から自分の階の外形までの最短距離。どれかが外形の内側なら 0 */
export function wallDistToOutline(w: { a: Vec2; b: Vec2 }, outline: Vec2[][]): number {
  const loops = outline.filter((l) => l.length >= 3);
  if (!loops.length) return 0;
  let d = Infinity;
  for (const p of [w.a, w.b, { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 }]) {
    if (insideLoops(p, loops)) return 0;
    d = Math.min(d, distToLoops(p, loops));
  }
  return d;
}
