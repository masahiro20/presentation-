/** ブラウザ用の pdf.js 読み込み */
import type { BuildingModel } from '../core/types';
import { focusOn } from '../core/focusSwitches';
import { readElevationPdf, readElevationSheet } from './index';
import { extractPageVectors } from './pdfExtract';
import { assetBase, FallbackBinaryDataFactory, pdfjs, readPlanHere, type PlanInput, type ReadOptions } from './readHere';
import { readInWorker } from './readInWorker';

export { assetBase };

/** data は 1 つの PDF、または階ごとに分かれた何枚かの PDF（1 つにまとめたのと同じに読む） */
export async function parsePdfInBrowser(data: PlanInput, opts: ReadOptions = {}): Promise<BuildingModel> {
  if (focusOn('readInWorker') && typeof Worker !== 'undefined') {
    // 裏の働き手で読む。使えない環境・途中で止まったときは、これまでと同じ読み方で読み直す（読めない PDF の知らせも、これまでと同じものが出る）
    const model = await readInWorker(data, opts).catch((e) => {
      console.warn('裏での読み取りをやめて、画面の側で読み直します', e);
      return null;
    });
    if (model) return model;
  }
  return readPlanHere(data, opts);
}

/** 立面図だけの PDF（別ファイル）から高さ・屋根勾配を読む。立面図のページが無ければ null */
export async function readElevationPdfInBrowser(data: Uint8Array) {
  const base = assetBase();
  return readElevationPdf(data, pdfjs as any, {
    cMapUrl: `${base}pdfjs/cmaps/`,
    standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
    wasmUrl: `${base}pdfjs/wasm/`,
    BinaryDataFactory: FallbackBinaryDataFactory,
  });
}

/** 立面図だけの PDF（別ファイル）から、高さの寸法・4 面の窓・外部仕上表を読む */
export async function readElevationSheetInBrowser(data: Uint8Array, mmHint?: number) {
  const base = assetBase();
  return readElevationSheet(data, pdfjs as any, {
    cMapUrl: `${base}pdfjs/cmaps/`,
    standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
    wasmUrl: `${base}pdfjs/wasm/`,
    BinaryDataFactory: FallbackBinaryDataFactory,
    mmHint,
  });
}

/**
 * PDF の文字をそのまま取り出す（ヒアリングシート・要望書のメモ用）。
 * 行は y 座標でまとめ、同じ行の文字は x 順に並べる。文字の無いスキャン PDF は空文字になる
 */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  const base = assetBase();
  const doc = await pdfjs.getDocument({ data, cMapUrl: `${base}pdfjs/cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}pdfjs/standard_fonts/`, useSystemFonts: false } as Parameters<typeof pdfjs.getDocument>[0]).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const items = (tc.items as { str?: string; transform?: number[] }[]).filter((it) => it.str && it.transform).map((it) => ({ s: it.str!, x: it.transform![4], y: it.transform![5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: string[] = [];
    let cur: typeof items = [];
    let y: number | null = null;
    for (const it of items) {
      if (y != null && Math.abs(it.y - y) > 3) {
        lines.push(cur.sort((a, b) => a.x - b.x).map((c) => c.s).join(''));
        cur = [];
      }
      cur.push(it);
      y = it.y;
    }
    if (cur.length) lines.push(cur.sort((a, b) => a.x - b.x).map((c) => c.s).join(''));
    pages.push(lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));
  }
  await doc.destroy();
  return pages.filter(Boolean).join('\n\n');
}

export { pdfjs };

/**
 * PDF の 1 ページを JPEG（data URL）に描く（AI 設計士に図面の画像を渡す用）。長辺 maxSide px、白地
 */
export async function renderPdfPageJpeg(data: Uint8Array, pageIndex = 0, maxSide = 1600, quality = 0.85): Promise<string> {
  const base = assetBase();
  // pdf.js はバッファをワーカーへ渡して空にすることがあるので写しを渡す
  const doc = await pdfjs.getDocument({ data: data.slice(), cMapUrl: `${base}pdfjs/cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}pdfjs/standard_fonts/`, useSystemFonts: false } as Parameters<typeof pdfjs.getDocument>[0]).promise;
  try {
    const page = await doc.getPage(Math.min(doc.numPages, pageIndex + 1));
    const vp0 = page.getViewport({ scale: 1 });
    const scale = maxSide / Math.max(vp0.width, vp0.height);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp } as Parameters<typeof page.render>[0]).promise;
    return c.toDataURL('image/jpeg', quality);
  } finally {
    await doc.destroy();
  }
}

/**
 * PDF の 1 ページを画像（canvas）に描き、ページの文字とその位置（canvas の画素）を返す（現況図の取り込み用）。
 * maxPx = 長辺の画素数の上限
 */
export async function renderPdfPageWithTexts(data: Uint8Array, pageNo = 1, maxPx = 2000): Promise<{ canvas: HTMLCanvasElement; texts: { str: string; x: number; y: number }[]; marks: { x: number; y: number }[]; markDist: number; numPages: number }> {
  const base = assetBase();
  const doc = await pdfjs.getDocument({ data, cMapUrl: `${base}pdfjs/cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}pdfjs/standard_fonts/`, useSystemFonts: false } as Parameters<typeof pdfjs.getDocument>[0]).promise;
  const page = await doc.getPage(Math.max(1, Math.min(doc.numPages, pageNo)));
  const v1 = page.getViewport({ scale: 1 });
  const scale = Math.min(4, maxPx / Math.max(v1.width, v1.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas } as Parameters<typeof page.render>[0]).promise;
  const tc = await page.getTextContent();
  const texts: { str: string; x: number; y: number }[] = [];
  for (const it of tc.items as { str?: string; transform?: number[]; width?: number }[]) {
    if (!it.str || !it.transform) continue;
    const t = pdfjs.Util.transform(viewport.transform, it.transform) as number[];
    const fh = Math.hypot(t[2], t[3]);
    const w = (it.width ?? 0) * scale;
    // 文字の向き（回った文字も中心を取る）
    const ux = t[0] / (Math.hypot(t[0], t[1]) || 1);
    const uy = t[1] / (Math.hypot(t[0], t[1]) || 1);
    texts.push({ str: it.str, x: t[4] + ux * (w / 2), y: t[5] + uy * (w / 2) - fh / 2 });
  }
  // 測量の点の印（小さな丸・黒丸・小さな塗り）: 高さの文字を吸い付ける先（canvas の画素）
  const marks: { x: number; y: number }[] = [];
  // 文字の中心は、図形と同じ読み方（pdfExtract）のものを使う（取れなければ getTextContent から求めたもの）
  let vecTexts: { str: string; x: number; y: number }[] = [];
  try {
    const vec = await extractPageVectors(page as never, (pdfjs as unknown as { OPS: Record<string, number> }).OPS);
    vecTexts = vec.texts.map((t) => ({ str: t.str, x: t.cx * scale, y: t.cy * scale }));
    const small = 7; // pt（紙の上で約 2.5 mm 以下）
    for (const f of vec.fills) {
      const xs = f.polygon.map((p) => p.x);
      const ys = f.polygon.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const hh = Math.max(...ys) - Math.min(...ys);
      if (w > 0.3 && hh > 0.3 && w <= small && hh <= small) marks.push({ x: ((Math.max(...xs) + Math.min(...xs)) / 2) * scale, y: ((Math.max(...ys) + Math.min(...ys)) / 2) * scale });
    }
    for (const c of vec.curves) {
      const xs = [c.p0.x, c.p1.x, c.p2.x, c.p3.x];
      const ys = [c.p0.y, c.p1.y, c.p2.y, c.p3.y];
      const w = Math.max(...xs) - Math.min(...xs);
      const hh = Math.max(...ys) - Math.min(...ys);
      if (w <= small && hh <= small && (w > 0.3 || hh > 0.3)) marks.push({ x: ((Math.max(...xs) + Math.min(...xs)) / 2) * scale, y: ((Math.max(...ys) + Math.min(...ys)) / 2) * scale });
    }
  } catch {
    // 図形を読めない PDF は吸い付けない
  }
  // 丸を 4 本の曲線で描いた印は、同じ所に何個も出るのでまとめる（中心が 1.5 pt 以内）
  const merged: { x: number; y: number; n: number }[] = [];
  for (const m of marks) {
    const q = merged.find((o) => Math.hypot(o.x / o.n - m.x, o.y / o.n - m.y) < 4 * scale);
    if (q) {
      q.x += m.x;
      q.y += m.y;
      q.n++;
    } else merged.push({ x: m.x, y: m.y, n: 1 });
  }
  return { canvas, texts: vecTexts.length ? vecTexts : texts, marks: merged.map((o) => ({ x: o.x / o.n, y: o.y / o.n })), markDist: 24 * scale, numPages: doc.numPages };
}
