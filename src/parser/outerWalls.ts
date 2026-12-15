/**
 * 建物の外に立つ壁（上の階を受ける袖壁・控え壁・門型の壁）の読み取り。
 *
 * 図面の描き方の決まり:
 * - ピロティ（1 階が小さく、上の階が駐車スペースの上に載る家）では、上の階を受ける壁が 1 階の部屋から離れて描かれる
 *   （敷地の端の袖壁・車の横の控え壁・表札の壁）。壁の線は本体の壁と同じ太さ・同じ塗りだが、本体の壁とつながっていない。
 * - 階ごとの図を「つながった壁の塊」で切り出す段階では、室名の無い離れた壁は、凡例・図面枠・表と区別が付かないので捨てている。
 *
 * 建築の決まり:
 * - 上の階の外形の真下（外周の線の上か内側）にある 1 階の壁は、上の階を受けている壁。塀（建物の外の低い壁）ではない。
 *   離れた壁でも、上の階の外形の真下にあることが分かれば、図面に描かれた壁として立てる。
 * - それにつながる短い壁（表札の壁の折れ）も一緒に立てる。上の階の真下に無い所の高さは図面からは分からないので、
 *   3D では塀の高さ（要確認）。
 * - 上の階の真下で、壁の厚みほどの四角い印（柱の印）が本体から離れて描かれていれば、図面の柱として立てる。
 *
 * 上の階の外形が分かるのは階の重ね位置が決まったあとなので、切り出しの段階では「図の近くの、どの図にも入らなかった壁」を
 * 覚えておくだけにして（collectStrayWalls）、重ね位置が決まってから採る（adoptOuterWalls）。
 * globalThis.__NO_OUTER_WALLS = true で元の動き（離れた壁は捨てる）。
 */
import { coveredByOutlines, distToLoops, insideLoops, UNDER_EDGE_TOL } from '../core/supportWalls';
import type { Floor, Post, Vec2, Wall } from '../core/types';

/** どの階の図にも入らなかった壁片（図面の座標。階の図と一緒に動かす） */
export interface StrayWall {
  a: Vec2;
  b: Vec2;
  /** 壁の厚み（2 本の線の間隔） */
  d: number;
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 図の範囲からこの距離までにある離れた壁を候補にする（2 台の駐車スペースの奥行 + 余裕） */
export const STRAY_REACH = 7500;

const len = (w: { a: Vec2; b: Vec2 }) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/**
 * 階の図を切り出したあと、同じページの壁片のうち、どの図にも入らなかったものを、いちばん近い図（STRAY_REACH 以内）に預ける。
 * ほかの図の範囲の中にあるものは預けない（別の階の図の一部）。
 */
export function collectStrayWalls<W extends StrayWall, P extends { bbox: Box; walls: W[] }>(pageWalls: W[], plans: P[]): Map<P, StrayWall[]> {
  const out = new Map<P, StrayWall[]>();
  if ((globalThis as { __NO_OUTER_WALLS?: boolean }).__NO_OUTER_WALLS || !plans.length) return out;
  const used = new Set<W>(plans.flatMap((p) => p.walls));
  const gap = (w: StrayWall, b: Box) => {
    const gx = Math.max(0, b.minX - Math.max(w.a.x, w.b.x), Math.min(w.a.x, w.b.x) - b.maxX);
    const gy = Math.max(0, b.minY - Math.max(w.a.y, w.b.y), Math.min(w.a.y, w.b.y) - b.maxY);
    return Math.hypot(gx, gy);
  };
  for (const w of pageWalls) {
    if (used.has(w)) continue;
    let best: { p: P; g: number } | null = null;
    for (const p of plans) {
      const g = gap(w, p.bbox);
      if (!best || g < best.g) best = { p, g };
    }
    if (!best || best.g > STRAY_REACH) continue;
    const list = out.get(best.p) ?? [];
    list.push({ a: { ...w.a }, b: { ...w.b }, d: w.d });
    out.set(best.p, list);
  }
  return out;
}

export function translateStrayWalls(strays: StrayWall[] | undefined, d: Vec2): StrayWall[] | undefined {
  return strays?.map((s) => ({ a: { x: s.a.x + d.x, y: s.a.y + d.y }, b: { x: s.b.x + d.x, y: s.b.y + d.y }, d: s.d }));
}

export interface AdoptResult {
  /** 立てた壁（上の階を受ける壁と、それにつながる壁） */
  walls: Wall[];
  /** 図面の柱の印から立てた柱 */
  posts: Post[];
}

/**
 * 預かっていた離れた壁のうち、上の階の外形の真下にあるものを、その階の壁（外壁の仕上げ・両側とも屋外）として足す。
 * - 本体の外形の内側にあるもの（家具・設備の太い線）と、すでにある壁に重なるものは採らない
 * - 壁の厚みほどの四角い印は柱の印: 柱として足す
 * - 採った壁に端が触れる壁（表札の壁の折れなど）は、上の階の真下から外れていても採る
 */
export function adoptOuterWalls(f: Floor, upperOutlines: Vec2[][], strays: StrayWall[] | undefined): AdoptResult {
  const res: AdoptResult = { walls: [], posts: [] };
  if ((globalThis as { __NO_OUTER_WALLS?: boolean }).__NO_OUTER_WALLS || !strays?.length) return res;
  const upper = upperOutlines.filter((l) => l.length >= 3);
  const own = f.outline.filter((l) => l.length >= 3);
  if (!upper.length || !own.length) return res;
  const mid = (s: StrayWall) => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
  // 本体の中・本体の外壁の線の上にあるものは対象外
  const outsideOwn = (s: StrayWall) => [s.a, s.b, mid(s)].every((p) => !insideLoops(p, own)) && distToLoops(mid(s), own) > s.d / 2 + 60;
  // すでにある壁と同じ所（同じ通りで、長さの半分以上が重なる）
  const dup = (s: StrayWall) =>
    f.walls.some((w) => {
      const L = len(s) || 1;
      const n = Math.max(2, Math.ceil(L / 100));
      let on = 0;
      for (let i = 0; i <= n; i++) {
        const p = { x: s.a.x + ((s.b.x - s.a.x) * i) / n, y: s.a.y + ((s.b.y - s.a.y) * i) / n };
        if (segDist(p, w.a, w.b) <= w.thickness / 2 + 40) on++;
      }
      return on / (n + 1) >= 0.5;
    });
  const cands = strays.filter((s) => s.d >= 90 && s.d <= 420 && outsideOwn(s) && !dup(s));
  const isMark = (s: StrayWall) => len(s) <= Math.max(160, s.d * 1.6);
  const picked = new Set<StrayWall>();
  for (const s of cands) {
    if (isMark(s)) continue;
    if (len(s) >= 600 && coveredByOutlines(s.a, s.b, upper) >= 0.5) picked.add(s);
  }
  // 採った壁に端が触れる壁（L 字・コの字に折れる門型の壁）
  let grew = picked.size > 0;
  while (grew) {
    grew = false;
    for (const s of cands) {
      if (picked.has(s) || isMark(s) || len(s) < 300) continue;
      const touch = [...picked].some((q) => Math.min(segDist(s.a, q.a, q.b), segDist(s.b, q.a, q.b), segDist(q.a, s.a, s.b), segDist(q.b, s.a, s.b)) <= Math.max(s.d, q.d) / 2 + 60);
      if (touch) {
        picked.add(s);
        grew = true;
      }
    }
  }
  // 太い壁（控え壁の黒い塗りなど）は、平行な壁片が 2 枚重なって読める: 長い方に寄せて 1 本にする
  const list = [...picked].sort((p, q) => len(q) - len(p));
  const kept: StrayWall[] = [];
  for (const s of list) {
    const same = kept.find((q) => {
      const L = len(q) || 1;
      const u = { x: (q.b.x - q.a.x) / L, y: (q.b.y - q.a.y) / L };
      const off = (p: Vec2) => Math.abs(-(p.x - q.a.x) * u.y + (p.y - q.a.y) * u.x);
      const t = (p: Vec2) => (p.x - q.a.x) * u.x + (p.y - q.a.y) * u.y;
      if (off(s.a) > (s.d + q.d) / 2 + 60 || off(s.b) > (s.d + q.d) / 2 + 60) return false;
      const ov = Math.min(L, Math.max(t(s.a), t(s.b))) - Math.max(0, Math.min(t(s.a), t(s.b)));
      return ov >= len(s) * 0.5;
    });
    if (same) same.d = Math.min(420, Math.max(same.d, s.d) + Math.min(same.d, s.d) / 2);
    else kept.push({ a: s.a, b: s.b, d: s.d });
  }
  let k = 0;
  for (const s of kept) {
    const a = { x: Math.round(s.a.x), y: Math.round(s.a.y) };
    const b = { x: Math.round(s.b.x), y: Math.round(s.b.y) };
    res.walls.push({ id: `F${f.level}-W-outer${++k}`, a, b, thickness: Math.round(s.d), exterior: true, outsideSign: 1 });
  }
  // 柱の印: 上の階の真下にあり、壁（すでにある壁・採った壁）から離れている四角い印
  let n = 0;
  for (const s of cands) {
    if (!isMark(s)) continue;
    const c = mid(s);
    if (!insideLoops(c, upper) && distToLoops(c, upper) > UNDER_EDGE_TOL) continue;
    if ([...f.walls, ...res.walls].some((w) => segDist(c, w.a, w.b) <= w.thickness / 2 + 150)) continue;
    if ([...(f.posts ?? []), ...res.posts].some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 300)) continue;
    // 印の大きさ = 柱の太さ（105〜240 に丸める。細い印は 105、太い印はそのまま）
    const size = Math.min(240, Math.max(105, Math.round(Math.max(s.d, len(s)) / 15) * 15));
    res.posts.push({ id: `F${f.level}-P-mark${++n}-${Math.round(c.x)}-${Math.round(c.y)}`, x: Math.round(c.x), y: Math.round(c.y), size, kind: 'free' });
  }
  return res;
}

/**
 * 全部の階で、預かっていた離れた壁・柱の印を採る（上に階がある階だけ）。お知らせに、何を立てたかを残す。
 */
export function adoptOuterWallsAll(floors: Floor[], straysOf: (f: Floor) => StrayWall[] | undefined, warnings?: string[]): void {
  for (const f of floors) {
    // 地下の階（level < 1）は土の中: 上の階を受ける離れた壁は立てない
    if (f.level < 1) continue;
    const upper = floors.filter((x) => x.level > f.level).flatMap((x) => x.outline);
    if (!upper.length) continue;
    const r = adoptOuterWalls(f, upper, straysOf(f));
    // 確かめ用: globalThis.__outerTrace に配列を置くと、預かった壁片と上の階の真下にある割合が入る
    const trace = (globalThis as { __outerTrace?: string[] }).__outerTrace;
    if (trace) for (const s of straysOf(f) ?? []) trace.push(`F${f.level} (${Math.round(s.a.x)},${Math.round(s.a.y)})-(${Math.round(s.b.x)},${Math.round(s.b.y)}) L=${Math.round(len(s))} d=${Math.round(s.d)} 上の階の下 ${Math.round(coveredByOutlines(s.a, s.b, upper) * 100)}%`);
    if (r.walls.length) {
      f.walls.push(...r.walls);
      const total = r.walls.reduce((s, w) => s + len(w), 0);
      warnings?.push(`${f.level}階: 建物から離れて描かれた壁 ${r.walls.length} 本（計 ${(total / 1000).toFixed(1)} m）を、上の階を受ける壁（袖壁・控え壁）として立てました。高さは上の階の床までにしています（方眼で確認してください）`);
    }
    if (r.posts.length) {
      f.posts = [...(f.posts ?? []), ...r.posts];
      warnings?.push(`${f.level}階: 上の階の下に描かれた柱の印 ${r.posts.length} か所に柱を立てました（修正画面の「柱」で変更できます）`);
    }
  }
}
