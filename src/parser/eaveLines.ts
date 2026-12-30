/**
 * 1 階の平面図に破線で描かれた軒先の線（屋根付きテラス・玄関ポーチの屋根・車庫の前の庇）を読む。
 *
 * 床から 1.4m ほどで切った平面図では、頭の上にある屋根の縁は破線で描く。壁に囲まれていないので外形には入らず、
 * 屋根付きのテラスとポーチが丸ごと無い家になっていた（建築面積が図面の面積表より 15% 小さい提案図）。
 *
 * 破線は軒先のほかにもある（引戸の引き込み・吊戸棚・上の階の外形・境界線）ので、線だけでは決めない:
 *   1. 建物の外にある、縦か横の長い破線。その線から建物の外壁まで（線の全部の長さで）の範囲を、屋根の候補にする
 *   2. 各階の外形を重ねた面積に候補を足すと、面積表の「建築面積」にぴったり（1% 以内）合うときだけ屋根にする
 * 面積表が無い・合わない図面では何もしない（面積の差は、読み取りの点数の「建築面積」に出る）。
 * 高さ・勾配は平面図に無いので推定のまま。元の動きに戻す切り替え: globalThis.__NO_EAVE_LINES
 */
import type { Floor, RoofHigh, RoofPatch, Vec2 } from '../core/types';
import { insideLoops } from '../core/geometry';
import { polygonToRects, rectArea, rectsMinus, rectsOutline, type Rect } from '../core/rects';
import { groupLoops, unionRects } from '../core/roofFootprint';
import { withoutParking } from './houseStandard';
import type { Seg } from './walls';

export interface EaveRoof {
  level: number;
  /** 屋根の範囲（モデル座標 mm。外壁の芯から軒先の線まで） */
  loop: Vec2[];
  /** 片流れにするときの高い側（建物に長く接する側） */
  high: RoofHigh;
  areaM2: number;
}
export interface EaveReading {
  roofs: EaveRoof[];
  /** 外形だけの建築面積・屋根を足した建築面積・面積表の値（㎡） */
  before: number;
  after: number;
  table: number;
}

/** 縦か横の破線 1 本。h = 横の線（c は y）、v = 縦の線（c は x） */
export interface DashLine {
  axis: 'h' | 'v';
  c: number;
  lo: number;
  hi: number;
}

/** 破線とみなす 1 本の長さの上限（mm） */
const DASH_MAX = 260;
/** 軒先の線の最小の長さ（mm） */
const MIN_LEN = 1500;
/** 軒先の線から外壁までの深さの上限（mm） */
const MAX_DEPTH = 4600;
/** 面積表の建築面積と合っているとする差 */
const FIT = 0.01;

/** 短い線（破線の 1 本ずつ）を、同じ線の上に並ぶものどうしでつないで、長い破線にする。2 本ひと組（150mm 以内）は真ん中の 1 本に */
export function dashLines(segs: Seg[]): DashLine[] {
  const out: DashLine[] = [];
  for (const axis of ['h', 'v'] as const) {
    const bits: { c: number; lo: number; hi: number }[] = [];
    for (const s of segs) {
      if (s.source !== 'stroke' || s.width > 0.3) continue;
      const [ac, bc, a, b] = axis === 'h' ? [s.a.y, s.b.y, s.a.x, s.b.x] : [s.a.x, s.b.x, s.a.y, s.b.y];
      const len = Math.abs(a - b);
      if (Math.abs(ac - bc) > 2 || len < 15 || (len > DASH_MAX && !s.dashed)) continue;
      bits.push({ c: (ac + bc) / 2, lo: Math.min(a, b), hi: Math.max(a, b) });
    }
    bits.sort((p, q) => p.c - q.c || p.lo - q.lo);
    const lines: DashLine[] = [];
    for (let i = 0; i < bits.length; ) {
      let j = i;
      while (j < bits.length && bits[j].c - bits[i].c <= 5) j++;
      const row = bits.slice(i, j).sort((p, q) => p.lo - q.lo);
      i = j;
      let run: { lo: number; hi: number; n: number; ink: number } | null = null;
      const c = row.reduce((t, q) => t + q.c, 0) / row.length;
      const flush = () => {
        // 1 本ずつ離れて並ぶ（インクが全長の 4〜9 割）ものだけ。つながった実線の細切れ・まばらな点は除く
        if (run && run.hi - run.lo >= MIN_LEN && run.n >= 8 && run.ink >= (run.hi - run.lo) * 0.4 && run.ink <= (run.hi - run.lo) * 0.92) lines.push({ axis, c, lo: run.lo, hi: run.hi });
        run = null;
      };
      for (const b of row) {
        if (run && b.lo - run.hi <= 200) {
          run.ink += Math.max(0, b.hi - Math.max(run.hi, b.lo));
          if (b.lo - run.hi > 5) run.n++;
          run.hi = Math.max(run.hi, b.hi);
        } else {
          flush();
          run = { lo: b.lo, hi: b.hi, n: 1, ink: b.hi - b.lo };
        }
      }
      flush();
    }
    // 2 本ひと組（桁・幕板の両面）は、その芯の 1 本に
    const used = new Set<DashLine>();
    for (const p of lines) {
      if (used.has(p)) continue;
      used.add(p);
      const q = lines.find((l) => !used.has(l) && l.c - p.c > 0 && l.c - p.c <= 150 && Math.min(l.hi, p.hi) - Math.max(l.lo, p.lo) >= Math.min(l.hi - l.lo, p.hi - p.lo) * 0.8);
      if (q) used.add(q);
      out.push(q ? { axis, c: (p.c + q.c) / 2, lo: Math.min(p.lo, q.lo), hi: Math.max(p.hi, q.hi) } : p);
    }
  }
  return out;
}

/** 点がどれかの階の外形の中か（階ごとに見る。上下の階の輪を一緒に偶奇で数えると、重なった所が外になる） */
const insideAny = (p: Vec2, floors: Vec2[][][]) => floors.some((l) => insideLoops(p, l));

/**
 * 破線から建物の外壁までの範囲（四角の集まり）。線のどこからも、同じ側に MAX_DEPTH 以内で外壁に当たること
 * （一部しか当たらない線 = 庭・駐車場の線は屋根ではない）。hit = 外壁に当たった側
 */
export function spanToWall(line: DashLine, outlines: Vec2[][][]): { rects: Rect[]; side: RoofHigh } | null {
  const loops = outlines.flat();
  const along = (p: Vec2) => (line.axis === 'h' ? p.x : p.y);
  const across = (p: Vec2) => (line.axis === 'h' ? p.y : p.x);
  const at = (s: number, c: number): Vec2 => (line.axis === 'h' ? { x: s, y: c } : { x: c, y: s });
  // 線の端は、近くの外壁の芯（250mm 以内）にそろえる
  const ends = [...new Set(loops.flat().map(along))];
  const snap = (v: number) => ends.filter((e) => Math.abs(e - v) <= 250).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0] ?? v;
  const lo = snap(line.lo);
  const hi = snap(line.hi);
  if (hi - lo < MIN_LEN) return null;
  const cuts = [lo, ...ends.filter((e) => e > lo + 1 && e < hi - 1).sort((a, b) => a - b), hi];
  const faces = [...new Set(loops.flat().map(across))];
  for (const dir of [-1, 1] as const) {
    const rects: Rect[] = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const m = (cuts[i] + cuts[i + 1]) / 2;
      if (insideAny(at(m, line.c), outlines)) break;
      const wall = faces.filter((f) => (f - line.c) * dir > 0 && Math.abs(f - line.c) <= MAX_DEPTH && insideAny(at(m, f + dir * 20), outlines)).sort((a, b) => Math.abs(a - line.c) - Math.abs(b - line.c))[0];
      if (wall == null) break;
      const c0 = Math.min(wall, line.c);
      const c1 = Math.max(wall, line.c);
      rects.push(line.axis === 'h' ? { minX: cuts[i], maxX: cuts[i + 1], minY: c0, maxY: c1 } : { minX: c0, maxX: c1, minY: cuts[i], maxY: cuts[i + 1] });
    }
    // 深さ 300 未満だけの線（外壁の仕上げ・雨樋）は除く
    if (rects.length === cuts.length - 1 && rects.some((r) => (line.axis === 'h' ? r.maxY - r.minY : r.maxX - r.minX) >= 300)) return { rects, side: line.axis === 'h' ? (dir < 0 ? 'n' : 's') : dir < 0 ? 'w' : 'e' };
  }
  return null;
}

const sum = (rs: Rect[]) => unionRects(rs).reduce((s, r) => s + rectArea(r), 0) / 1e6;

/** 1 階の図の線（図の座標。shift でモデル座標へ）と面積表の建築面積から、軒先の線の屋根を読む */
export function readEaveRoofs(floors: Floor[], segs: Seg[] | undefined, shift: Vec2, table: number | undefined): EaveReading | null {
  if ((globalThis as { __NO_EAVE_LINES?: boolean }).__NO_EAVE_LINES || !segs?.length || !table || table <= 5) return null;
  const ground = floors.find((f) => f.level === 1);
  const outlines = floors.filter((f) => f.level >= 1).map((f) => f.outline.filter((l) => l.length >= 3));
  const loops = outlines.flat();
  if (!ground?.outline.length || !loops.length) return null;
  const solid = unionRects(floors.filter((f) => f.level >= 1).flatMap((f) => (f.outline.length ? polygonToRects(f.outline) : [])));
  const before = sum(solid);
  if (before >= table * (1 - FIT * 2)) return null;
  const xs = loops.flat().map((p) => p.x);
  const ys = loops.flat().map((p) => p.y);
  const box = { minX: Math.min(...xs) - MAX_DEPTH, maxX: Math.max(...xs) + MAX_DEPTH, minY: Math.min(...ys) - MAX_DEPTH, maxY: Math.max(...ys) + MAX_DEPTH };
  const moved = segs
    .map((s) => ({ ...s, a: { x: s.a.x + shift.x, y: s.a.y + shift.y }, b: { x: s.b.x + shift.x, y: s.b.y + shift.y } }))
    .filter((s) => [s.a, s.b].every((p) => p.x > box.minX && p.x < box.maxX && p.y > box.minY && p.y < box.maxY));
  const zones = withoutParking(dashLines(moved))
    .map((l) => spanToWall(l, outlines))
    .filter((z): z is NonNullable<typeof z> => !!z)
    .map((z) => ({ ...z, rects: rectsMinus(z.rects, solid) }))
    .filter((z) => sum(z.rects) >= 0.8)
    .sort((a, b) => sum(b.rects) - sum(a.rects))
    .slice(0, 8);
  (globalThis as { __DBG_EAVES?: (o: unknown) => void }).__DBG_EAVES?.({ before, table, lines: dashLines(moved), zones: zones.map((z) => ({ side: z.side, m2: sum(z.rects), rects: z.rects })) });
  // 面積表の建築面積にいちばん近い組み合わせ（同じくらい合うなら、使う線の少ないほう）
  let best: { set: typeof zones; after: number; err: number } | null = null;
  for (let mask = 1; mask < 1 << zones.length; mask++) {
    const set = zones.filter((_, i) => mask & (1 << i));
    const after = before + sum(set.flatMap((z) => z.rects));
    const err = Math.abs(after - table) / table;
    if (err > FIT) continue;
    if (!best || err < best.err - 0.001 || (err < best.err + 0.001 && set.length < best.set.length)) best = { set, after, err };
  }
  if (!best) return null;
  const roofs: EaveRoof[] = [];
  for (const g of groupLoops(rectsOutline(unionRects(best.set.flatMap((z) => z.rects))))) {
    const loop = g.outer.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    // 高い側: 外壁に長く接する向き
    const touch: Record<RoofHigh, number> = { n: 0, s: 0, e: 0, w: 0 };
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const sides: [RoofHigh, Vec2][] = Math.abs(a.y - b.y) < 1 ? [['n', { x: m.x, y: m.y - 60 }], ['s', { x: m.x, y: m.y + 60 }]] : [['w', { x: m.x - 60, y: m.y }], ['e', { x: m.x + 60, y: m.y }]];
      for (const [k, p] of sides) if (insideAny(p, outlines)) touch[k] += L;
    }
    const high = (Object.keys(touch) as RoofHigh[]).sort((a, b) => touch[b] - touch[a])[0];
    roofs.push({ level: 1, loop, high, areaM2: sum(polygonToRects([loop])) });
  }
  return { roofs, before, after: best.after, table };
}

/** 読んだ軒先の線を、足した屋根（RoofPatch。source = 'plan'）として入れる。掛け方・高さは推定のまま。返り値: 読み込み結果に出す文 */
export function applyEaveRoofs(model: { roofPatches?: RoofPatch[] }, r: EaveReading): string {
  const add: RoofPatch[] = r.roofs.map((e, i) => {
    const big = polygonToRects([e.loop]).sort((a, b) => rectArea(b) - rectArea(a))[0];
    return { id: `E${e.level}-${i + 1}`, level: e.level, at: { x: Math.round((big.minX + big.maxX) / 2), y: Math.round((big.minY + big.maxY) / 2) }, loop: e.loop, high: e.high, source: 'plan' };
  });
  model.roofPatches = [...(model.roofPatches ?? []), ...add];
  return `1階: 建物の外に破線で描かれた軒先の線から、テラス・ポーチなどの屋根 ${r.roofs.length} か所（${r.roofs.map((e) => `${e.areaM2.toFixed(1)}㎡`).join('・')}）を読みました。足すと建築面積が ${r.after.toFixed(2)}㎡ になり、面積表の ${r.table.toFixed(2)}㎡ と合います（屋根の高さと勾配は図面に無いので推定です。3D・方眼の「屋根」の道具で直せます）`;
}

/** 外形の外に掛かる、図面から読んだ軒先の線の屋根の面積（㎡）。面積表の建築面積と比べるときに足す */
export function eaveRoofM2(model: { floors: Floor[]; roofPatches?: RoofPatch[] }): number {
  const loops = (model.roofPatches ?? []).filter((p) => p.source === 'plan' && p.id.startsWith('E') && (p.loop?.length ?? 0) >= 3).map((p) => p.loop!);
  if (!loops.length) return 0;
  const solid = model.floors.filter((f) => f.level >= 1 && f.outline.length).flatMap((f) => polygonToRects(f.outline));
  return sum(rectsMinus(loops.flatMap((l) => polygonToRects([l])), solid));
}
