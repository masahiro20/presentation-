/** pdf.js の用意と、平面図の PDF を読む本体。画面（browser.ts）と裏の働き手（readWorker.ts）の両方から同じものを使う */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { parseFloorPlanPdf, parseFloorPlanPdfs, type ParseOptions } from './index';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** 公開先の置き場。裏の働き手では場所がずれるので、画面から渡された所を使う */
let base: string | null = null;
export function setAssetBase(url: string) {
  base = url;
}
export function assetBase() {
  return base ?? new URL('./', window.location.href).toString();
}

/**
 * CMap・標準フォントの読み込み。通常はバイナリを取得し、取得できない公開先では
 * base64 テキスト版（/pdfjs/b64/…/*.txt）を使う。
 */
export class FallbackBinaryDataFactory {
  constructor(private readonly opts: { cMapUrl?: string; standardFontDataUrl?: string; wasmUrl?: string }) {}
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const base = kind === 'cMapUrl' ? this.opts.cMapUrl : kind === 'standardFontDataUrl' ? this.opts.standardFontDataUrl : kind === 'wasmUrl' ? this.opts.wasmUrl : null;
    if (!base) throw new Error(`${kind} is not available`);
    try {
      const r = await fetch(base + filename);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
    } catch {
      // 次の方法で取得
    }
    const dir = kind === 'cMapUrl' ? 'cmaps' : kind === 'wasmUrl' ? 'wasm' : 'standard_fonts';
    const r = await fetch(`${assetBase()}pdfjs/b64/${dir}/${filename}.txt`);
    if (!r.ok) throw new Error(`Unable to load ${filename}`);
    const bin = atob((await r.text()).trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
}

export type PlanInput = Uint8Array | { name: string; data: Uint8Array }[];
export type ReadOptions = Omit<ParseOptions, 'cMapUrl' | 'standardFontDataUrl' | 'wasmUrl' | 'BinaryDataFactory'>;

/** この場（呼んだ側と同じ流れ）で読む。data は 1 つの PDF、または階ごとに分かれた何枚かの PDF（1 つにまとめたのと同じに読む） */
export async function readPlanHere(data: PlanInput, opts: ReadOptions = {}) {
  const base = assetBase();
  const o: ParseOptions = {
    ...opts,
    cMapUrl: `${base}pdfjs/cmaps/`,
    standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
    wasmUrl: `${base}pdfjs/wasm/`,
    ocrUrl: `${base}ocr/`,
    BinaryDataFactory: FallbackBinaryDataFactory,
  };
  return Array.isArray(data) ? parseFloorPlanPdfs(data, pdfjs as any, o) : parseFloorPlanPdf(data, pdfjs as any, o);
}

export { pdfjs };
