/**
 * 壁の両面の線だけが切れ目を渡っている区間。戸の板・枠の線が切れ目の中に 1 本も無い（inner・sash とも 0）。
 *
 * 戸に通り口の印（矢羽根・三角）を付ける図面では、印も板の線も無いこの切れ目は、建具の無い通り口か、中を見せる棚・框。
 * 印の無い図面では、引戸をこの形だけで描くことがあるので使わない（呼ぶ側で、印を使う図面だけに限る）。
 * 切り替え: globalThis.__NO_BARE_GAP
 */
export function isBareGap(op: { kind: string; confidence: number; inner?: number | null; sash?: number | null }): boolean {
  if ((globalThis as { __NO_BARE_GAP?: boolean }).__NO_BARE_GAP) return false;
  return op.kind === 'window' && op.confidence > 0.7 && op.confidence < 0.8 && op.inner === 0 && op.sash === 0;
}

/** 車庫の外まわりの 2m 以上の開口のそばに「シャッター」と書いてある: 窓ではなく車の出入口。切り替え: globalThis.__NO_SHUTTER_NOTE */
export function isShutterFront(width: number, notes: string[]): boolean {
  if ((globalThis as { __NO_SHUTTER_NOTE?: boolean }).__NO_SHUTTER_NOTE) return false;
  return width >= 2000 && notes.some((s) => /シャッター?(ゲート)?$/.test(s.normalize('NFKC').replace(/\s/g, '')));
}
