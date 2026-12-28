/**
 * 階の壁の天端と、外壁の窓の上端の納まり（three 非依存）。
 *
 * 立面図から軒の低い屋根を読むと、壁の天端もそこまで下がる（core/roofHeight）。立面図・札で高さを読めた窓は天端より下に納まるが、
 * 相手の見つからない窓は標準の高さ（仕様の「サッシ上端＝天井」）のままなので、天端を突き抜けて上が切れ、細い帯に見えていた。
 *   - 読み込みのとき（fitHeadsUnderEaves）: はみ出す窓の上端を、同じ面の読めた窓の上端にそろえる。無ければ軒の下
 *   - 3D を作るとき（clipHead）: それでも天端より上に出る外壁の窓・戸を、天端の下で止める（屋根・天井高をあとから直したとき）
 * globalThis.__NO_HEAD_FIT = true で元の動き
 */
import { effectiveOpening, type BuilderSpec } from '../styles/spec';
import { loweredWallTop, massTopMm } from './roofHeight';
import { cellIndex, floorGrid, manualLoopsOf, maskComponents, patchFor } from './roofGrid';
import { isExteriorWorks, isSeparateGarage, type BuildingModel, type Floor, type Opening, type RoofHigh, type RoofPatch, type Vec2, type Wall } from './types';

type RoofedModel = Pick<BuildingModel, 'floors' | 'roofPatches'>;
/** 天端の下に残す壁（mm） */
const HEAD_GAP = 60;

/**
 * 最上階の部屋の天井高のうち、いちばん高いもの（階高まで。屋外は数えない）。外壁の上端がこれに届かないと、
 * 間仕切りと天井が屋根の上に突き出る（天井高 3,200 の吹抜の間仕切りが、2,750 の軒の上に出ていた）。globalThis.__NO_CEILING_WALL_TOP = true で元の動き
 */
function highCeilingMm(f: Floor): number {
  if ((globalThis as { __NO_CEILING_WALL_TOP?: boolean }).__NO_CEILING_WALL_TOP) return 0;
  const outdoor = (t: Floor['rooms'][number]) => t.type === 'balcony' || t.type === 'porch' || isExteriorWorks(t.type) || isSeparateGarage(t);
  return Math.max(0, ...f.rooms.filter((r) => r.ceilingHeight && !outdoor(r)).map((r) => Math.min(r.ceilingHeight!, f.height)));
}

/**
 * 最上階で、図面から読めた外壁の窓の上端の、いちばん高い所（床から）。壁の上端（既定 2,750）がこれに届かないと、
 * 「FL+3,030」のような高窓が屋根に隠れて細い線になる。推定の高さの窓では上げない。切り替え: globalThis.__NO_HEAD_WALL_TOP
 */
function readHeadMm(f: Floor): number {
  if ((globalThis as { __NO_HEAD_WALL_TOP?: boolean }).__NO_HEAD_WALL_TOP) return 0;
  return Math.max(0, ...f.openings.filter((o) => o.kind === 'window' && !o.interior && isRead(o) && f.walls.some((w) => w.id === o.wallId && w.exterior)).map((o) => o.sill + o.height));
}
const isRead = (o: Opening) => o.heightFrom === 'note' || o.heightFrom === 'elevation';

/** その階の壁の天端の高さ（GL から mm）。上に階があればその床、最上階は軒の高さ */
export function wallTopOf(model: RoofedModel, f: Floor, opts?: { topWallHeight?: number }): number {
  const idx = model.floors.indexOf(f);
  const next = model.floors[idx + 1];
  if (next) return next.elevation;
  const auto = opts?.topWallHeight ?? Math.max(2750, readHeadMm(f) + 150, highCeilingMm(f) + 150);
  // 立面図の屋根がこの天端より低い（急な勾配で軒を下げた家）: 壁の天端を屋根の軒に合わせて下げる（core/roofHeight）
  return f.elevation + loweredWallTop(model.floors, f, model.roofPatches, auto, readHeadMm(f) + 60);
}

/**
 * 窓・戸の上端が、その階の壁の天端 wallTopMm（床から）より上にあるとき、3D では壁の中（天端から 60mm 下）で止める。
 * 壁の穴は壁の上端で切れるのに、枠とガラスが屋根を突き抜けていた。モデルの高さは変えない（parser/sashTags の headsAboveStorey が知らせる）。
 * 高さを保って上に寄せてある小窓・高窓は、高さを保って下げる
 */
export function clipHead(o: Opening, wallTopMm: number, w?: Pick<Wall, 'exterior'>): Opening {
  if (o.sill + o.height <= wallTopMm) return o;
  if (o.kind === 'window' && isRead(o)) return { ...o, height: Math.max(100, wallTopMm - HEAD_GAP - o.sill) };
  if ((globalThis as { __NO_HEAD_FIT?: boolean }).__NO_HEAD_FIT || !w?.exterior || o.interior || o.kind === 'open') return o;
  return { ...o, ...under(o, wallTopMm - HEAD_GAP) };
}

/** 上端を head に下げた腰高・高さ。小窓・高窓と、高さが 300 に足りなくなる窓は、高さを保って（300 まで詰めて）腰高を下げる */
function under(o: Pick<Opening, 'kind' | 'sill' | 'height' | 'windowStyle'>, head: number): { sill: number; height: number } {
  const keep = o.kind === 'window' && (o.windowStyle === 'small' || o.windowStyle === 'high');
  const h = keep ? Math.min(o.height, head) : head - o.sill;
  if (h >= 300 || o.kind !== 'window') return { sill: Math.max(0, head - h), height: h };
  const min = Math.min(300, o.height);
  return { sill: Math.max(0, head - min), height: min };
}

function normalOf(w: Wall): Vec2 | null {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 1 || !w.outsideSign) return null;
  return { x: (-(w.b.y - w.a.y) / L) * w.outsideSign, y: ((w.b.x - w.a.x) / L) * w.outsideSign };
}

/** 窓の前に掛かる軒先の下端（床からの mm）。軒の無い側（けらば・片流れの高い側）や、塊の高さが読めていない所は壁の天端 */
function eaveUnderMm(model: RoofedModel, f: Floor, w: Wall, n: Vec2, o: Opening, wallTop: number): number {
  const sorted = [...model.floors].sort((a, b) => a.level - b.level);
  const g = floorGrid(sorted, sorted.indexOf(f), manualLoopsOf(model.roofPatches, f.level));
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const t = (o.t0 + o.t1) / 2 / L;
  const i = cellIndex(g.xs, w.a.x + (w.b.x - w.a.x) * t - n.x * 300);
  const j = cellIndex(g.zs, w.a.y + (w.b.y - w.a.y) * t - n.y * 300);
  const comp = i >= 0 && j >= 0 ? maskComponents(g.xs, g.zs, g.mask).find((c) => c.cells.has(j * g.nx + i)) : undefined;
  const p: RoofPatch | undefined = comp && patchFor(model.roofPatches, f.level, comp, g.xs, g.zs, g.nx);
  const top = massTopMm(p);
  if (!p || top == null) return wallTop;
  const side: RoofHigh = Math.abs(n.x) >= Math.abs(n.y) ? (n.x > 0 ? 'e' : 'w') : n.y < 0 ? 'n' : 's';
  const opposite: Record<RoofHigh, RoofHigh> = { n: 's', s: 'n', e: 'w', w: 'e' };
  const falls = p.kind === 'hip' || (p.kind === 'shed' && p.high === opposite[side]) || (p.kind === 'gable' && (p.ridge === 'x') === (side === 'n' || side === 's'));
  if (!falls) return wallTop;
  return Math.min(wallTop, Math.round(top + 40 - ((p.pitch ?? 0) / 10) * (p.eavesBy?.[side] ?? p.eaves ?? 0)));
}

/**
 * 壁の天端より上に出る外壁の窓（高さが推定のもの）の上端を、同じ階の同じ向きの面で高さを読めた窓の上端（いちばん多い高さ）にそろえる。
 * 無ければ軒先の下端の下。返り値: 直した窓の数
 */
export function fitHeadsUnderEaves(model: RoofedModel, spec: BuilderSpec): number {
  if ((globalThis as { __NO_HEAD_FIT?: boolean }).__NO_HEAD_FIT) return 0;
  let done = 0;
  for (const f of model.floors) {
    const top = wallTopOf(model, f) - f.elevation;
    const wallOf = (o: Opening) => f.walls.find((w) => w.id === o.wallId && w.exterior);
    for (const o of f.openings) {
      const w = o.kind === 'window' && !o.interior && (!o.heightFrom || o.heightFrom === 'eave') ? wallOf(o) : undefined;
      const n = w && normalOf(w);
      if (!w || !n) continue;
      const eff = effectiveOpening(o, f.ceilingHeight, spec);
      if (eff.sill + eff.height <= top) continue;
      const heads = new Map<number, number>();
      for (const q of f.openings) {
        const qw = q.kind === 'window' && !q.interior && isRead(q) ? wallOf(q) : undefined;
        const qn = qw && normalOf(qw);
        const head = q.sill + q.height;
        if (qn && qn.x * n.x + qn.y * n.y > 0.99 && head <= top) heads.set(head, (heads.get(head) ?? 0) + 1);
      }
      const same = [...heads].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
      Object.assign(o, under({ ...o, ...eff }, same ?? Math.min(eaveUnderMm(model, f, w, n, o, top), top) - HEAD_GAP));
      o.heightFrom = 'eave';
      done++;
    }
  }
  return done;
}
