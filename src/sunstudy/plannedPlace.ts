/** 日照だけの画面（地図・3D）で共通の、想定の家の置き場・吸い付く相手・置く形（src/app/place の操作に渡す） */
import type { HouseStore, PlaceShape } from '../app/place/housePlacer';
import { h } from '../app/dom';
import { DEFAULT_PLANNED_PRESET, PLANNED_PRESETS, houseFromPreset, isPlannedPresetId, plannedFootprint, plannedPreset, type PlannedPresetId } from '../sun/plannedHouse';
import { plannedPlacementRotation, presetOptionText, sameShapeHouse } from '../sun/plannedFields';
import { snapTargets, type SnapTarget } from '../sun/placeMath';
import { pointInPolygon } from '../sun/align';
import { currentPlaced } from './building';
import { sitePolygonEN } from './environment';
import { addPlannedHouse, plannedHouses, plannedSnapshot, removePlannedHouse, restorePlanned, study, updatePlannedHouse } from './state';
import type { EN, PlannedHouse } from '../sun/plannedHouse';

/**
 * 想定の家と一緒に作った区画（家の中心からの東・北 m）。建設地の地図に破線で出すだけで保存はしない。
 * 家の中心からの相対で持つので、ピンを動かして家がずれても区画は家に付いていく（家を手で動かしたときは区画をその場に残す）
 */
export const plannedLots = new Map<string, EN[]>();

interface Snap {
  houses: PlannedHouse[];
  /** 区画（ピンからの東・北） */
  lots: [string, EN[]][];
}
const shift = (r: readonly EN[], e: number, n: number): EN[] => r.map((q) => ({ e: q.e + e, n: q.n + n }));
const centerOf = (id: string) => plannedHouses().find((n) => n.id === id)?.planned;

export const plannedStore: HouseStore = {
  list: () => plannedHouses().map((n) => ({ id: n.id, house: n.planned })),
  add: (p) => addPlannedHouse(p).id,
  update: (id, patch) => {
    const a = centerOf(id);
    const lot = plannedLots.get(id);
    if (a && lot) plannedLots.set(id, shift(lot, a.ce - (patch.ce ?? a.ce), a.cn - (patch.cn ?? a.cn)));
    const ok = updatePlannedHouse(id, patch);
    if (!ok && lot) plannedLots.set(id, lot);
    return ok;
  },
  remove: (id) => {
    if (!removePlannedHouse(id)) return false;
    plannedLots.delete(id);
    return true;
  },
  snapshot: (): Snap => {
    const houses = plannedSnapshot();
    return { houses, lots: houses.filter((p) => plannedLots.has(p.id)).map((p) => [p.id, shift(plannedLots.get(p.id)!, p.ce, p.cn)]) };
  },
  restore: (s) => {
    const { houses, lots } = s as Snap;
    plannedLots.clear();
    for (const [id, lot] of lots) {
      const p = houses.find((x) => x.id === id);
      if (p) plannedLots.set(id, shift(lot, -p.ce, -p.cn));
    }
    restorePlanned(houses);
  },
};

/** 区画を家と組にして覚える（lot はピンからの東・北） */
export function rememberLot(id: string, lot: readonly EN[]): void {
  const p = centerOf(id);
  if (p) plannedLots.set(id, shift(lot, -p.ce, -p.cn));
}

/** 吸い付く相手: 敷地の辺・計画の建物・真北 */
export function studySnapTargets(): SnapTarget[] {
  return snapTargets({ site: sitePolygonEN(), building: study.model ? study.placement.headingDeg : null });
}

/** 置く形: プリセットか、計画の建物と同じ大きさの箱（'same'） */
export type ShapeChoice = PlannedPresetId | 'same';
let lastShape: ShapeChoice = DEFAULT_PLANNED_PRESET;
/** 区画の中に置くときの形（「同じ大きさの箱」は区画に合わせられないので標準の形） */
export const lotPreset = (): PlannedPresetId => (lastShape === 'same' ? DEFAULT_PLANNED_PRESET : lastShape);

const r2 = (v: number) => Math.round(v * 100) / 100;

/** 置く形の中身（向きは敷地の輪郭か計画の建物に合わせる）。計画の建物が無いのに「同じ形」なら null */
export function studyShape(c: ShapeChoice = lastShape): PlaceShape | null {
  if (c === 'same') {
    const placed = study.model ? currentPlaced() : null;
    if (!placed) return null;
    const mk = (p: { e: number; n: number }) => sameShapeHouse(placed.dimensions(), study.placement.headingDeg, p.e, p.n, '');
    const b = mk({ e: 0, n: 0 });
    return { label: '計画の建物と同じ大きさ', width: b.width!, depth: b.depth!, height: b.ridgeHeight!, rotDeg: b.rotDeg!, make: mk };
  }
  const p = plannedPreset(c);
  const rot = plannedPlacementRotation(sitePolygonEN(), study.model ? study.placement.headingDeg : null);
  return { label: p.label, width: p.width, depth: p.depth, height: p.ridgeHeight, rotDeg: rot, make: (q) => houseFromPreset(c, r2(q.e), r2(q.n), rot) };
}

/** 置く形を選ぶ欄（置くモードの帯に出す） */
export function shapeSelect(onPick: () => void): HTMLSelectElement {
  if (lastShape === 'same' && !study.model) lastShape = DEFAULT_PLANNED_PRESET;
  const sel = h(
    'select',
    { class: 'pbar-shape', 'aria-label': '置く家の形' },
    ...PLANNED_PRESETS.map((p) => h('option', { value: p.id, selected: p.id === lastShape }, presetOptionText(p))),
    study.model ? h('option', { value: 'same', selected: lastShape === 'same' }, '計画の建物と同じ大きさの箱') : null,
  ) as HTMLSelectElement;
  sel.addEventListener('change', () => {
    lastShape = sel.value === 'same' ? 'same' : isPlannedPresetId(sel.value) ? sel.value : DEFAULT_PLANNED_PRESET;
    onPick();
    sel.blur();
  });
  return sel;
}

function segmentsCross(a: EN, b: EN, c: EN, d: EN): boolean {
  const o = (p: EN, q: EN, r: EN) => (q.e - p.e) * (r.n - p.n) - (q.n - p.n) * (r.e - p.e);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** 2 つの輪郭が重なるか（どちらかの頂点が相手の内側にある、または辺どうしが交わる。接するだけは重ならない） */
export function ringsOverlap(a: readonly EN[], b: readonly EN[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const A = [...a];
  const B = [...b];
  if (A.some((p) => pointInPolygon(p, B)) || B.some((p) => pointInPolygon(p, A))) return true;
  for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) if (segmentsCross(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length])) return true;
  return false;
}

/** 置いた家が計画の建物・敷地の輪郭に重なっていれば注意の文（無ければ null） */
export function overlapWarning(h: Pick<PlannedHouse, 'ce' | 'cn' | 'rotDeg' | 'width' | 'depth'>, building: readonly EN[] | null, site: readonly EN[] | null): string | null {
  const fp = plannedFootprint(h);
  if (building && ringsOverlap(fp, building)) return '計画の建物と重なっています。隣地へ動かしてください';
  if (site && ringsOverlap(fp, site)) return '敷地の輪郭に重なっています';
  return null;
}
