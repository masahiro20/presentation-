/**
 * 図面からの起こし方の入・切。採点（scripts/audit/shape3d.ts）で確かめ、局長が了承したものだけ既定を「入」にする（2026-12-30）。
 * 切って比べる: globalThis.__READ = { slimHighWindow: false, … }
 */
export type ReadingSwitch = 'slimHighWindow' | 'windowBySymbol' | 'parkingNotEaves' | 'doorSideGlass' | 'stairMustMeet' | 'courtStatement';

const DEFAULT_ON: ReadonlySet<ReadingSwitch> = new Set(['slimHighWindow', 'windowBySymbol', 'parkingNotEaves', 'doorSideGlass', 'stairMustMeet', 'courtStatement']);

export function readingOn(name: ReadingSwitch): boolean {
  return (globalThis as { __READ?: Partial<Record<ReadingSwitch, boolean>> }).__READ?.[name] ?? DEFAULT_ON.has(name);
}
