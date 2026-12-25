/**
 * 影の地図の描き直しは「次の描画で 1 回」。映り込みを測るために家具を隠して描く 1 回に使われると、家具の影が無い地図が、そのあとの絵に残る。
 * 描く前に呼んで、頼まれていた描き直しを覚えておき、描いたあとに返り値を呼んで頼み直す。globalThis.__NO_PROBE_SHADOW = true で切る
 */
export function keepShadowDue(map: { needsUpdate: boolean }): () => void {
  const due = map.needsUpdate;
  return () => {
    if (due && !(globalThis as { __NO_PROBE_SHADOW?: boolean }).__NO_PROBE_SHADOW) map.needsUpdate = true;
  };
}
