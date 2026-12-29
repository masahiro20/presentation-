/**
 * 新しい読み方の入・切（すべて既定は「切」）。
 *
 * 採点で「良くなった数 > 増えた間違い」を確かめたものだけをここに置く。本番の読みを変えるかどうかは、結果を見てから決めるので、
 * 何も指定しなければ今までと 1 つも変わらない。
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
  | 'weakSpotMarks';

export function readingOn(name: ReadingSwitch): boolean {
  return !!(globalThis as { __READ?: Partial<Record<ReadingSwitch, boolean>> }).__READ?.[name];
}
