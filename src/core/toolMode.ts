/**
 * どの入口から開いたか。
 *
 * - index.html …… 元のツール（図面読込・パース・図面・日照・見積・資料）
 * - perse.html …… パースと日照だけのツール（図面読込・パース・日照）
 *
 * 2 つは同じ建物モデル・同じ保存ファイル（.madori.json）を使う。perse.html は使わない画面を出さないだけで、
 * 見積・資料・図面の入力済みの内容は、開いて保存しても保存ファイルにそのまま残る。
 */
export const perseTool = (): boolean => typeof document !== 'undefined' && !!document.querySelector?.('meta[name="hl-tool"][content="perse"]');
