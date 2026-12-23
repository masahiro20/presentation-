/**
 * 書き出しの絵を何倍の大きさで描いてから縮めるか。
 *
 * 影（1 画素ごとに向きを変える 5 点のぼかし）と陰影（GTAO）は、どちらも画素ごとの散らしで軽くしているので、
 * 等倍で書き出すと軒下・外壁の角・入隅・玄関戸の上に、数画素の周期の点々・ギザギザが残る。
 * 提案資料のパース（studio.ts）は前から 2 倍で描いて縮めている。日照の絵・点検の絵など、viewer.capture をそのまま使う所も同じにする。
 * 2 倍で描いて縮めると散らしが均され、細い線の途切れも直る。重くなるのは書き出しの 1 コマだけで、画面を動かすときは変わらない。
 */
export const CAPTURE_SCALE = 2;
/** 描く大きさの上限（画素）。3840×2160 なら約 1.4 倍まで。端末の絵のメモリを使い切らないため */
export const CAPTURE_MAX_PIXELS = 16_800_000;

/** globalThis.__NO_CAPTURE_SCALE = true で等倍のまま */
export function captureScale(width: number, height: number, maxSide: number): number {
  if ((globalThis as { __NO_CAPTURE_SCALE?: boolean }).__NO_CAPTURE_SCALE) return 1;
  const s = Math.min(CAPTURE_SCALE, Math.sqrt(CAPTURE_MAX_PIXELS / (width * height)), maxSide / Math.max(width, height));
  // ごくわずかな倍率は、ぼけるだけで得が無い
  return s >= 1.2 ? s : 1;
}
