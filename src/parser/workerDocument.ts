/**
 * 裏の働き手（Web Worker）には画面（document・window）が無い。pdf.js が図面を開くのに要る分だけを用意する。
 * pdf.js より先に読み込むこと。用意していない物を求められたら印を付け、画面の側で読み直す（黙って違う読み方をしない）。
 */
const g = globalThis as unknown as Record<string, unknown>;
export const missing: string[] = [];
g.window ??= globalThis;
g.document ??= {
  fonts: g.fonts,
  baseURI: (g.location as Location).href,
  createElement(tag: string) {
    if (tag === 'canvas' && typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(1, 1);
    missing.push(tag);
    throw new Error(`裏の働き手では <${tag}> を作れません`);
  },
};
