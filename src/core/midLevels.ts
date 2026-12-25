/**
 * 途中の高さの床（中間の高さのホール・スキップフロア。Floor.midLevels）。
 *
 * 階は増やさず、「その階の床から上の階の床までの間にある床」として階の中に持つ（面積・延床・上下階の対応は変わらない）。
 * 着く・出る階段は Stair.toMid／fromMid で指す。階段は 1 本ずつに分かれる: 下の階 → 途中の床（toMid）、途中の床 → 上の階（fromMid）。
 * 上の階の図に描かれた同じ階段（降りる側）も、下の階の途中の床の id を同じ欄に持つ。
 *
 * 高さは図の段数で決める（risers = 途中の床までの蹴上の数／階から階までの蹴上の数）。階高を直すと、途中の床も同じ割合で動く。
 * 元の動き（途中の床を作らず、階段は階から階まで）に戻す切り替え: globalThis.__NO_MID_FLOOR
 */
import type { BuildingModel, Floor, MidLevel, Stair, Vec2 } from './types';

const off = () => !!(globalThis as { __NO_MID_FLOOR?: boolean }).__NO_MID_FLOOR;

/** 途中の床の板の厚み（mm。仕上げ・下地・下の天井まで）。図面に無いので、3D と「床の下の高さ」の目安に使う仮の値 */
export const MID_FLOOR_THICK = 180;

/** この階段は、途中の床に着く・途中の床から出る階段か */
export const isMidStair = (s: Pick<Stair, 'fromMid' | 'toMid'>): boolean => !off() && (s.fromMid != null || s.toMid != null);

/** 図面から読んだ途中の床。人が入れたスキップフロア（hand。部屋として持つ）は core/skipFloor.ts */
export const midLevelsOf = (f: Pick<Floor, 'midLevels'> | undefined): MidLevel[] => (off() || !f?.midLevels ? [] : f.midLevels.some((m) => m.hand) ? f.midLevels.filter((m) => !m.hand) : f.midLevels);

/** 途中の床の、その階の床からの高さ (mm)。rise = その階の床から上の階の床まで */
export function midOffset(m: MidLevel, rise: number): number {
  return m.risers ? Math.round((rise * m.risers.below) / m.risers.total) : m.offsetMm;
}

/** 下の階の床から上の階の床まで (mm)。上の階が無ければ階高 */
export function riseAbove(model: Pick<BuildingModel, 'floors'>, f: Floor): number {
  const up = model.floors[model.floors.indexOf(f) + 1];
  return up ? up.elevation - f.elevation : f.height;
}

/** 階段の下の端・上の端の高さ（階段が立つ階 lo の床から mm）。途中の床に掛からない階段は 0 〜 rise */
export function stairSpan(s: Pick<Stair, 'fromMid' | 'toMid'>, lo: Pick<Floor, 'midLevels'> | undefined, rise: number): { from: number; to: number } {
  const at = (id: string | undefined, none: number) => {
    const m = id != null ? midLevelsOf(lo).find((x) => x.id === id) : undefined;
    return m ? midOffset(m, rise) : none;
  };
  return { from: at(s.fromMid, 0), to: at(s.toMid, rise) };
}

/** 階段 1 本が昇る高さ (mm)。lo = 階段が立つ階（降りる階段なら 1 つ下の階） */
export function stairRiseMm(s: Pick<Stair, 'fromMid' | 'toMid'>, lo: Pick<Floor, 'midLevels'> | undefined, rise: number): number {
  const { from, to } = stairSpan(s, lo, rise);
  return to - from;
}

/** 途中の床と、そこに着く階段・出る階段（下の階の側） */
export function midFlights(f: Pick<Floor, 'midLevels' | 'stairs'>, m: MidLevel): { into: Stair[]; out: Stair[] } {
  return { into: f.stairs.filter((s) => s.goesUp && s.toMid === m.id), out: f.stairs.filter((s) => s.goesUp && s.fromMid === m.id) };
}

export const midBox = (p: Vec2[]) => ({ minX: Math.min(...p.map((q) => q.x)), minY: Math.min(...p.map((q) => q.y)), maxX: Math.max(...p.map((q) => q.x)), maxY: Math.max(...p.map((q) => q.y)) });

/** 図面・一覧に出す高さの文字（「+1,994」） */
export const midLabel = (m: MidLevel, rise: number): string => `+${midOffset(m, rise).toLocaleString('ja-JP')}`;

/** 途中の床を、図の位置ごと動かす（階の移動・原点の引き直し） */
export function moveMidLevel(m: MidLevel, tr: (p: Vec2) => Vec2): void {
  m.polygon = m.polygon.map(tr);
  if (m.at) m.at = tr(m.at);
  for (const s of m.steps ?? []) Object.assign(s, tr({ x: s.x, y: s.y }));
}

/** 部屋から切り出した範囲（Room.cut）を動かす */
export const moveCut = <T extends { cut?: { minX: number; minY: number; maxX: number; maxY: number } }>(r: T, dx: number, dy: number): void => {
  if (r.cut) r.cut = { minX: r.cut.minX + dx, maxX: r.cut.maxX + dx, minY: r.cut.minY + dy, maxY: r.cut.maxY + dy };
};
