/**
 * 新しい読み方の入・切（既定は「切」。局長が了承して本番に出したものだけ DEFAULT_ON で「入」）。
 *
 * 採点で「良くなった数 > 増えた間違い」を確かめたものだけをここに置く。本番の読みを変えるかどうかは、結果を見てから決めるので、
 * 何も指定しなければ本番と 1 つも変わらない。
 * 入れ方: globalThis.__READ = { wallEvidence: true, … }
 */
export type ReadingSwitch =
  | 'wallEvidence'
  | 'thinPartition'
  | 'openingTagFirst'
  | 'slidingClearWidth'
  | 'slidingPartition'
  | 'boundaryByFloor'
  | 'openSideRoom'
  | 'weakSpotMarks'
  // 3D の立ち上げ（平面図に書かれていない高さ・軒）: parser/houseStandard.ts
  | 'houseHeights'
  | 'doorSideGlass'
  | 'stairMustMeet'
  | 'courtStatement'
  | 'slimHighWindow'
  | 'windowBySymbol'
  | 'eavesFromPlan'
  | 'parkingNotEaves'
  // 手描き風の線の図面: parser/desketch.ts
  | 'sketchFills'
  | 'sketchWalls'
  // 他社のソフト・間取り作成サービスの図面（2027-01-02〜）
  | 'pdfState'
  | 'strokeWalls'
  | 'sheetNames'
  | 'sameUpright'
  | 'stackedMasks'
  | 'pocketBands'
  | 'casementWindows'
  | 'fillGaps'
  | 'regularLines'
  | 'panelFolds'
  | 'solidWalls'
  | 'winderStairs'
  | 'roomNames'
  | 'sectionSheet';

/** 本番へ出したもの（2026-12-30。courtStatement は 12-31） */
const DEFAULT_ON: ReadonlySet<ReadingSwitch> = new Set(['pdfState', 'strokeWalls', 'sheetNames', 'sameUpright', 'sketchFills', 'sketchWalls', 'openingTagFirst', 'slidingClearWidth', 'slidingPartition', 'wallEvidence', 'thinPartition', 'boundaryByFloor', 'openSideRoom', 'stackedMasks', 'pocketBands', 'casementWindows', 'fillGaps', 'regularLines', 'panelFolds', 'solidWalls', 'winderStairs', 'roomNames', 'sectionSheet', 'slimHighWindow', 'windowBySymbol', 'parkingNotEaves', 'doorSideGlass', 'stairMustMeet', 'courtStatement']);

export function readingOn(name: ReadingSwitch): boolean {
  return (globalThis as { __READ?: Partial<Record<ReadingSwitch, boolean>> }).__READ?.[name] ?? DEFAULT_ON.has(name);
}
