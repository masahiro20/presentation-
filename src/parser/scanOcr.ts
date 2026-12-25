/**
 * 画像の図面の文字を読む（Tesseract。端末の中だけで動き、図面はどこへも送らない）。
 *
 * 部品（public/ocr）は自分のサイトから配り、画像の図面を読み込んだときだけ取りに行く:
 *   tesseract-core.wasm 2.9MB（圧縮 1.1MB）・日本語の言語データ 2.0MB。
 * 取りに行けない所（部品を配れない公開先など）では null を返し、文字なしで読み進める。
 */

/** 1 行ぶんの画像（明るさ。白地に黒い字）から文字を読む。conf は 0〜100 */
export interface OcrEngine {
  /** digits: 数字だけの行として読む（寸法の数字を、かな・漢字と取り違えない） */
  line(gray: Uint8Array, w: number, h: number, digits?: boolean): { text: string; conf: number };
}

async function bytes(url: string): Promise<Uint8Array> {
  if (url.startsWith('file:')) {
    const { readFile } = await import(/* @vite-ignore */ 'node:fs/promises');
    return new Uint8Array(await readFile(new URL(url)));
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** gzip をほどく（配る側が Content-Encoding でほどいて渡してくることもあるので、頭の 2 バイトで見る） */
async function gunzip(b: Uint8Array): Promise<Uint8Array> {
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b;
  const s = new Response(b as unknown as BodyInit).body!.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const loaded = new Map<string, Promise<OcrEngine | null>>();

/** @param base 部品の置き場（末尾は /） */
export function loadOcr(base: string): Promise<OcrEngine | null> {
  let p = loaded.get(base);
  if (!p) loaded.set(base, (p = start(base).catch((e) => ((globalThis as { __ocrTrace?: unknown[] }).__ocrTrace?.push(e), null))));
  return p;
}

async function start(base: string): Promise<OcrEngine> {
  const [core, wasmBinary, lang] = await Promise.all([import(/* @vite-ignore */ `${base}tesseract-core.mjs`), bytes(`${base}tesseract-core.wasm`), bytes(`${base}jpn.traineddata.gz`).then(gunzip)]);
  const m = await core.default({ wasmBinary, print: () => {}, printErr: () => {} });
  m.FS.writeFile('./jpn.traineddata', lang);
  const api = new m.TessBaseAPI();
  // 1 = LSTM だけ
  if (api.Init(null, 'jpn', 1, '') !== 0) throw new Error('Tesseract の準備ができません');
  api.SetVariable('tessedit_pageseg_mode', '7');
  api.SetVariable('debug_file', '/dev/null');
  let mode = false;
  return {
    line(gray, w, h, digits = false) {
      if (digits !== mode) api.SetVariable('tessedit_char_whitelist', (mode = digits) ? '0123456789.,' : '');
      // PGM（白黒の生データ）で渡す
      const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
      const file = new Uint8Array(head.length + gray.length);
      file.set(head);
      file.set(gray, head.length);
      m.FS.writeFile('/input', file);
      if (api.SetImageFile(1, 0) === 1) return { text: '', conf: 0 };
      api.SetSourceResolution?.(300);
      api.Recognize(null);
      return { text: String(api.GetUTF8Text() ?? '').trim(), conf: api.MeanTextConf() };
    },
  };
}
