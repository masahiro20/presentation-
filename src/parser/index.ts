/**
 * 平面図 PDF → 建物モデル
 */
import { eavesFromPlanRoofs } from './houseStandard';
import { desketchedPage } from './desketch';
import { framedPage, type FrameMemo } from './framingWalls';
import { alignByTiltedStairs } from './tiltedStairs';
import { dropCoveredWalls } from './coveredWalls';
import { repairPlan, repairWarnings } from './planRepair';
import { areaCountOf } from '../core/floorArea';
import { compareReadings, criticalSpots, readingStats } from './readingGate';
import { guessedOf } from './readingScore';
import { legacyOverhangPosts, overhangNotes, planOverhangPosts } from '../core/posts';
import { oneScanLdk, scanEntrance } from './scanOutline';
import { mergeStackedWalls, openPorchSides, repairEnvelope } from './envelope';
import { openUnnamedGaps } from './wallEvidence';
import { readingOn } from './readingSwitches';
import { closeWallCorners } from '../core/wallCorners';
import { clearStairWalls } from './stairWalls';
import { settleThinWalls, thinWallNotes } from './thinLines';
import { applyHouseHeightNotes, fitGuessedStories, readHouseHeightNotes, storyFromStairTable } from './heightNotes';
import { readElevationHeights, applyElevationHeights, type ElevationHeights } from './elevationText';
import { readElevationViews, applyElevationWindows, floorShiftsFromElevation, planScaleFromElevation, type ElevationView } from './elevationWindows';
import { attachFacadeMarks, facadeNotes, heightsFromElevation, placeFacade } from './elevationFinish';
import { applyRoofHints, describeRoofHints, placeViews, roofHintsFromElevation } from './elevationRoof';
import { fitHeadsUnderEaves } from '../core/wallTop';
import { resolveSpec } from '../styles/spec';
import { applyParapets, readParapets } from './elevationParapet';
import { applyEntranceCanopies, readEntranceCanopies } from './elevationCanopy';
import { applyPlanRoofs } from './planRoof';
import { applyEaveRoofs } from './eaveLines';
import { translateFloor, stairIoU } from '../core/floorAlign';
import { classifyPage, type PageInfo } from './pageMap';
import { readExteriorFinishTable } from './finishTable';
import type { BuildingModel, RoofPatch } from '../core/types';
import { basementWords, floorName, hasBasement, isBasementLevel, settleBasement } from '../core/basement';
import { extractPageVectors, type RawText, type PageVectors, type PdfPageLike } from './pdfExtract';
import { detectScale, estimateFromChains, parseScaleText, PT_TO_MM, STANDARD } from './scale';
import { headsAboveStorey } from './sashTags';
import { byFileName, joinPages, pageScaleRatios, pageWorth, thinPages, uprightPage } from './pageFrame';
import { hasOutlinedText, readOutlinedText } from './outlinedText';
import { cellBorderPage } from './cellBorders';
import { evenPage } from './unevenScale';
import { floorSheetNotes, roomTextCount } from './floorSheets';
import { assembleModel, pageToMm, moduleScaleFromWalls, dominantTilt, rotatePageMm, type PageMm } from './assemble';
import type { ModuleMode } from './module';
/** 骨組みの読みの覚え（ページ × 縮尺） */
const frameMemos = new WeakMap<PageVectors, Map<number, FrameMemo>>();

export { moduleScaleFromWalls };
export type { ModuleMode };
import { thickStrokeMask } from './rasterWalls';
import { applyPhoto, measurePhoto, type PhotoFix } from './scanPhoto';
import { dxfToPages } from './dxf';

export interface PdfjsLike {
  getDocument(src: any): { promise: Promise<{ numPages: number; getPage(i: number): Promise<PdfPageLike>; canvasFactory?: any }> };
  OPS: Record<string, number>;
}

export interface ParseOptions {
  cMapUrl?: string;
  standardFontDataUrl?: string;
  /** JBIG2・JPEG2000 などの画像デコーダ（スキャン図面用） */
  wasmUrl?: string;
  /** 画像の図面の文字を読む部品（public/ocr）の置き場。末尾は /。無ければ文字は読まない */
  ocrUrl?: string;
  /** CMap・フォントの取得方法（ブラウザで base64 版に切り替える用） */
  BinaryDataFactory?: unknown;
  /** 手動で縮尺を指定 (例: 100 → 1/100) */
  scaleDenominator?: number;
  name?: string;
  onProgress?: (msg: string, ratio: number) => void;
  /** 線のあるページでも、大きな画像の部分を画像として解析する（平面図が画像で貼られた資料用） */
  rasterImages?: boolean;
  /** 太い線の帯だけで読み直す（自動で読んで壁が見つからなかったときの読み直し用） */
  bandsOnly?: boolean;
  /** ページの多い PDF で読まなかったページの数（読み込みの側が入れる。お知らせに使う） */
  skippedPages?: number;
  /** 図面全体が傾いている PDF を水平に戻してから読む */
  straighten?: boolean;
  /** 座標 1 単位あたりの mm（DXF のように実寸のデータでは 1） */
  mmPerPt?: number;
  /** 木造のモジュール: auto = 図面から判定, shaku = 尺 910, meter = メーター 1000, none = 格子へ寄せない */
  module?: ModuleMode;
}

const MAX_PAGES = 12;
/**
 * 読むページの番号（1 始まり）。12 ページまでは全部。それより多い図面一式は、文字だけ先に見て、平面図・立面図らしいページから 12 ページを選ぶ
 * （先頭の 12 ページだけを読むと、後ろに綴じた 2 階の平面図が落ちる）。切り替え: globalThis.__NO_PICK_PAGES
 */
export async function pagesToRead(doc: { numPages: number; getPage(i: number): Promise<PdfPageLike> }): Promise<number[]> {
  const all = Array.from({ length: doc.numPages }, (_, i) => i + 1);
  if (all.length <= MAX_PAGES) return all;
  if ((globalThis as { __NO_PICK_PAGES?: boolean }).__NO_PICK_PAGES) return all.slice(0, MAX_PAGES);
  const rows: { i: number; v: number }[] = [];
  for (const i of all.slice(0, 120)) {
    try {
      const tc = await (await doc.getPage(i)).getTextContent();
      rows.push({ i, v: pageWorth((tc.items as { str?: string }[]).filter((t) => t.str?.trim()).map((t) => ({ str: t.str! }))) });
    } catch {
      rows.push({ i, v: 0 });
    }
  }
  return rows.sort((a, b) => b.v - a.v || a.i - b.i).slice(0, MAX_PAGES).map((r) => r.i).sort((a, b) => a - b);
}

export async function loadPdfVectors(data: Uint8Array, pdfjs: PdfjsLike, opts: ParseOptions = {}): Promise<PageVectors[]> {
  const doc = await pdfjs.getDocument({
    data,
    cMapUrl: opts.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: opts.standardFontDataUrl,
    wasmUrl: opts.wasmUrl,
    ...(opts.BinaryDataFactory ? { BinaryDataFactory: opts.BinaryDataFactory, useWorkerFetch: false } : {}),
    isEvalSupported: false,
    useSystemFonts: false,
  }).promise;
  const pages: PageVectors[] = [];
  const nos = await pagesToRead(doc);
  const n = nos.length;
  opts.skippedPages = (opts.skippedPages ?? 0) + doc.numPages - n;
  for (const [k, i] of nos.entries()) {
    opts.onProgress?.(`${k + 1}/${n} ページを読み込み中`, (k / n) * 0.5);
    const page = await doc.getPage(i);
    let pv = await extractPageVectors(page, pdfjs.OPS, i - 1);
    // 文字が図形になっている図面は、文字の形の塗りを読んで文字に戻す（室名・寸法・縮尺が分からないと、何も始まらない）
    if (opts.ocrUrl && hasOutlinedText(pv)) {
      const { loadOcr } = await import('./scanOcr');
      const ocr = await loadOcr(opts.ocrUrl);
      if (ocr) pv = await readOutlinedText(pv, ocr, (d, all) => opts.onProgress?.(`図形になった文字を読んでいます（${d}/${all}）`, ((k + 0.5) / n) * 0.5));
    }
    // 線がほとんど無く画像だけのページ（スキャン図面）は、画像にして太い線（壁）を取り出す
    const bigImages = (pv.images ?? []).filter((r) => (r.x1 - r.x0) * (r.y1 - r.y0) > pv.width * pv.height * 0.04);
    // 紙をそのままスキャンしたページは、種類を手で選んでも「自動」と同じ読み方にする（文字と線も起こす）
    const imagePlan = opts.rasterImages && bigImages.length > 0 && (opts.bandsOnly || !isPaperScan(pv));
    if (isPaperScan(pv) || imagePlan) {
      try {
        opts.onProgress?.(`${k + 1}/${n} ページ: スキャン画像を解析中`, ((k + 0.5) / n) * 0.5);
        pv.raster = await renderThickMask(page, doc.canvasFactory, pv.width, pv.height, imagePlan ? bigImages : undefined, bigImages);
      } catch {
        // 描画できない環境では線のみで解析
      }
    }
    pages.push(pv);
  }
  // 平面図らしい太い線のある画像のページは、300dpi でもう一度描いて線を起こす（parser/scanVector.ts）
  if (onlyScans(pages) && !opts.bandsOnly && (!opts.rasterImages || pages.some(isPaperScan)) && !(globalThis as { __NO_SCAN_TRACE?: boolean }).__NO_SCAN_TRACE)
    // 1 ページに 10〜30 秒かかるので、始めの 6 ページまで
    for (const { pv, i } of pages.map((pv, k) => ({ pv, i: nos[k] })).filter((q) => q.pv.raster && (!opts.rasterImages || isPaperScan(q.pv))).slice(0, 6)) {
      const page = (await doc.getPage(i)) as PdfPageLike;
      // 描画できない環境では、太い線の帯だけで解析
      pv.traced = await traceScanPage(page, doc.canvasFactory, pv.width, pv.height, opts, pv.raster?.photo, (t) => opts.onProgress?.(`${i} ページ目: ${t}`, 0.5)).catch(() => undefined);
    }
  return pages;
}

/** 線がほとんど無く、画像でできたページか（紙のスキャンなど。余白を残して置いた画像も含む） */
export function isPaperScan(p: Pick<PageVectors, 'segments' | 'imageCount'>): boolean {
  return p.segments.length < 50 && (p.imageCount ?? 0) > 0;
}

/** 図面が画像のページだけか。CAD の線で描いたページがあれば、図面はそちらで読めるので、混じった画像（表紙・付録など）は起こさない */
export function onlyScans(pages: PageVectors[]): boolean {
  return pages.some((p) => p.raster) && pages.every((p) => p.raster || p.segments.length < 200);
}

/** ページを画素にする（白地に描く） */
async function renderPage(page: PdfPageLike, factory: any, scale: number): Promise<{ rgba: Uint8ClampedArray; w: number; h: number }> {
  const vp = (page as any).getViewport({ scale });
  const w = Math.ceil(vp.width);
  const h = Math.ceil(vp.height);
  let canvas: any;
  let ctx: any;
  if (factory?.create) {
    const cc = factory.create(w, h);
    canvas = cc.canvas;
    ctx = cc.context;
  } else if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(w, h);
    ctx = canvas.getContext('2d');
  } else {
    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    ctx = canvas.getContext('2d');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  await (page as any).render({ canvasContext: ctx, viewport: vp, canvas }).promise;
  return { rgba: ctx.getImageData(0, 0, w, h).data as Uint8ClampedArray, w, h };
}

/** 画像の図面を 300dpi（最大 1,800 万画素）で描き、線・曲線・塗り・文字を起こす */
async function traceScanPage(page: PdfPageLike, factory: any, wPt: number, hPt: number, opts: ParseOptions, photo: PhotoFix | undefined, say: (text: string) => void): Promise<PageVectors['traced']> {
  // 画像の図面のときだけ読み込む（ふだんの読み込みを重くしない）
  const [{ inkGray, vectorizeScan }, { loadOcr }, { readScanText }, { fillHollowWalls }, { fillGrayWalls }, { stoveRings }] = await Promise.all([import('./scanVector'), import('./scanOcr'), import('./scanText'), import('./scanHollow'), import('./scanGray'), import('./scanRings')]);
  const scale = Math.min(300 / 72, Math.sqrt(18e6 / (wPt * hPt)));
  const { rgba, w, h } = await renderPage(page, factory, scale);
  const ink = inkGray(photo ? applyPhoto(rgba, w, h, scale, photo) : rgba, w, h);
  const ocr = opts.ocrUrl && !(globalThis as { __NO_SCAN_TEXT?: boolean }).__NO_SCAN_TEXT ? await loadOcr(opts.ocrUrl) : null;
  const read = ocr ? await readScanText(ink, w, h, scale, ocr, (d, all) => say(`画像の文字を読んでいます（${d}/${all}）`)) : { texts: [], erase: [], fixed: [] };
  say('画像から線を起こしています');
  await new Promise((r) => setTimeout(r, 0));
  // 壁の厚みの見当に使う、文字だけから分かる縮尺（寸法の数字の並び・「1/100」の表記）
  const chain = estimateFromChains({ texts: read.texts, fromScan: true } as PageVectors);
  const perMm = chain && chain.matches >= 3 ? chain.mmPerPt / PT_TO_MM : parseScaleText(read.texts);
  const grayed = fillGrayWalls(ink, w, h, scale);
  const filled = fillHollowWalls(ink, w, h, scale, perMm, read.erase);
  (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(`文字の縮尺 1/${perMm?.toFixed(0) ?? '？'} 塗った灰色の壁 ${grayed.toFixed(0)}mm・中空の壁 ${filled.toFixed(0)}mm`);
  const { tiles, ...lines } = vectorizeScan(ink, w, h, scale, read.erase);
  // 小さな塊として捨てられた、コンロの丸
  for (const c of stoveRings(ink, w, h, scale, read.erase)) lines.curves.push(c);
  return { ...lines, texts: [...read.texts, ...tilePorches(tiles, read.texts)], fixedTexts: read.fixed };
}

/** 玄関のとなりの、タイルの目地が並び、名前の読めなかった所はポーチ（目地に字が重なっていると読めない） */
export function tilePorches(tiles: { x0: number; y0: number; x1: number; y1: number }[], texts: RawText[]): RawText[] {
  return tiles.flatMap((t) => {
    const [cx, cy] = [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2];
    if (texts.some((q) => q.cx > t.x0 && q.cx < t.x1 && q.cy > t.y0 && q.cy < t.y1)) return [];
    const door = texts.find((q) => /玄関/.test(q.str) && Math.hypot(q.cx - cx, q.cy - cy) < 85);
    return door ? [{ ...door, str: 'ポーチ', cx, cy, angle: 0 }] : [];
  });
}

/** ページを約150dpi（最大 600万画素）で描画し、太い線だけの2値画像にする */
async function renderThickMask(page: PdfPageLike, factory: any, wPt: number, hPt: number, only?: { x0: number; y0: number; x1: number; y1: number }[], images?: { x0: number; y0: number; x1: number; y1: number }[]): Promise<PageVectors['raster']> {
  const scale = Math.min(150 / 72, Math.sqrt(6e6 / (wPt * hPt)));
  const drawn = await renderPage(page, factory, scale);
  const { w, h } = drawn;
  // 撮った・手で置いてスキャンした紙は、影と傾きを直してから見る（ページ全体が画像のときだけ。parser/scanPhoto.ts）
  const photo = only?.length ? null : measurePhoto(drawn.rgba, w, h, scale);
  const rgba = photo ? applyPhoto(drawn.rgba, w, h, scale, photo) : drawn.rgba;
  // 点検用: 直した紙からもとの紙への対応（ページの順に残す。無ければ null）
  (globalThis as { __scanWarps?: unknown[] }).__scanWarps?.push(photo?.warp ?? null);
  // 貼られている画像が「図面」か「写真」かを見分ける（提案資料の航空写真・パース写真から壁を読んで、板が林立した家になっていた）。
  // 図面は白地に黒い線（白が多く、色のついた画素がほとんど無い）。写真は白が少なく色が多い
  if (!isDrawingLike(rgba, w, h, (images ?? []).map((r) => ({ x0: r.x0 * scale, y0: r.y0 * scale, x1: r.x1 * scale, y1: r.y1 * scale })))) return undefined;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11) | 0;
  // 紙で約0.7mm 未満の細い線（寸法線・家具・文字・手書き）を消す
  const k = Math.max(1, Math.round(2 * (scale / (150 / 72))));
  // 資料の中に貼られた平面図の画像だけを見る（表題・説明の帯や写真は除く）
  if (only?.length) {
    const keep = new Uint8Array(w * h);
    for (const r of only) {
      const x0 = Math.max(0, Math.floor(r.x0 * scale));
      const x1 = Math.min(w, Math.ceil(r.x1 * scale));
      const y0 = Math.max(0, Math.floor(r.y0 * scale));
      const y1 = Math.min(h, Math.ceil(r.y1 * scale));
      for (let y = y0; y < y1; y++) keep.fill(1, y * w + x0, y * w + x1);
    }
    for (let i = 0; i < gray.length; i++) if (!keep[i]) gray[i] = 255;
  }
  // 着色した図面の部屋の色（parser/scanColors.ts）: 4 画素ずつ平均して縮小した色の画像
  const cf = 4;
  const cw = Math.floor(w / cf);
  const ch = Math.floor(h / cf);
  const color = new Uint8Array(cw * ch * 3);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < cf; dy++)
        for (let dx = 0; dx < cf; dx++) {
          const i = ((y * cf + dy) * w + x * cf + dx) * 4;
          r += rgba[i];
          g += rgba[i + 1];
          b += rgba[i + 2];
        }
      const o = (y * cw + x) * 3;
      color[o] = r / (cf * cf);
      color[o + 1] = g / (cf * cf);
      color[o + 2] = b / (cf * cf);
    }
  // mask: 2 本の細い線の間を先に埋めてから細い線を消したもの（細い線 2 本で描いた壁も帯になる。窓の 2 本線も帯になる）
  // solid: 埋めずに細い線を消したもの（太い実線・黒い塗りで描いた壁だけが残る。窓の細い線は消える）
  return { mask: thickStrokeMask(gray, w, h, k, undefined, k), solid: thickStrokeMask(gray, w, h, k), color: { data: color, w: cw, h: ch, f: cf }, w, h, scale, ...(photo ? { photo } : {}) };
}

/**
 * 描画したページ（または貼られた画像の範囲）が図面らしいか。
 * 図面は白地に細い線で、中間調（灰色）の画素がほとんど無い。写真（航空写真・パース・内観）は中間調が半分以上を占める。
 * 計測例: 航空写真の範囲 = 白 0.3・中間調 0.5〜0.6、線画の図面 = 白 0.99・中間調 0.00
 */
export function isDrawingLike(rgba: Uint8ClampedArray, w: number, h: number, rects: { x0: number; y0: number; x1: number; y1: number }[]): boolean {
  const areas = rects.length ? rects : [{ x0: 0, y0: 0, x1: w, y1: h }];
  let n = 0;
  let white = 0;
  let mid = 0;
  const step = 3;
  for (const r of areas) {
    const x0 = Math.max(0, Math.floor(r.x0));
    const x1 = Math.min(w, Math.ceil(r.x1));
    const y0 = Math.max(0, Math.floor(r.y0));
    const y1 = Math.min(h, Math.ceil(r.y1));
    for (let y = y0; y < y1; y += step)
      for (let x = x0; x < x1; x += step) {
        const i = (y * w + x) * 4;
        const R = rgba[i];
        const G = rgba[i + 1];
        const B = rgba[i + 2];
        n++;
        if (R > 225 && G > 225 && B > 225) white++;
        else {
          const l = 0.3 * R + 0.59 * G + 0.11 * B;
          if (l > 60 && l < 200) mid++;
        }
      }
  }
  if (!n) return true;
  return mid / n < 0.35 || white / n >= 0.6;
}

export function modelFromVectors(pages: PageVectors[], opts: ParseOptions = {}): BuildingModel {
  // 実施図（平面詳細図）は、今までの読み方と新しい読み方（薄い線の対を壁にしない）の両方で読み、
  // 読み取りの数字（階・名前の付いた部屋・帖数の一致・重大な警告・戸の数）のどれも悪くならないときだけ新しい方を採る
  // 画像の図面: 線を起こした読みと、太い線の帯だけの読みの、良い方を採る
  if (pages.some((p) => p.traced)) {
    if (onlyScans(pages)) return pickScanReading(pages, opts);
    pages = pages.map(({ traced: _, ...p }) => p);
  }
  pages = pages.map(uprightPage).map(cellBorderPage).map(evenPage);
  const seen: DetailRead['seen'] = { detail: false, pages: [] };
  const readA: DetailRead = { detailMin: false, seen };
  const base = modelFromVectorsOnce(pages, opts, readA);
  if (!seen.detail || (globalThis as { __NO_DETAIL_MIN?: boolean }).__NO_DETAIL_MIN) return base;
  const readB: DetailRead = { detailMin: true };
  const cand = modelFromVectorsOnce(pages, opts, readB);
  // 点検用: 新しい読み方を比べずに採る（scripts の調査だけで使う）
  if ((globalThis as { __DETAIL_FORCE?: boolean }).__DETAIL_FORCE) return cand;
  const verdict = compareReadings(base, cand);
  let chosen = verdict.adopt ? cand : base;
  // 読み方はページごとに選ぶ: 1 階は新しい読み方・2 階は今までの読み方が良いとき、まとめて 1 つに決めると、どちらかの階が悪い方で読まれる
  // （階ごとに別々の PDF なら良い方で読めるのに、まとめると階が落ちていた）。決め方は pageFrame.ts の thinPages
  const dp = [...new Set(seen.pages)];
  if (dp.length > 1) {
    const part = (m: BuildingModel, r: DetailRead, pg: number): BuildingModel => ({ ...m, floors: m.floors.filter((f) => r.floorPages?.[f.level] === pg) });
    const thin = thinPages(dp, verdict.adopt, (pg) => {
      const v = compareReadings(part(base, readA, pg), part(cand, readB, pg));
      (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(`詳細図 p${pg + 1}: ${v.reasons.join('・') || '同じ'}`);
      return v;
    });
    if (thin.size !== (verdict.adopt ? dp.length : 0)) {
      const mixed = thin.size === dp.length ? cand : thin.size === 0 ? base : modelFromVectorsOnce(pages, opts, { detailMin: thin });
      const a = readingStats(chosen);
      const b = readingStats(mixed);
      if (b.floors >= a.floors && b.named >= a.named && b.tatamiMatch >= a.tatamiMatch) {
        (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(`詳細図の読み方をページごとに: ${dp.map((pg) => `p${pg + 1} ${thin.has(pg) ? '新' : '今まで'}`).join('・')}`);
        mixed.report.detailWalls = { adopted: thin.size ? 'thick-only' : 'all', reasons: [`ページごと: ${dp.map((pg) => `${pg + 1} ページ目 ${thin.has(pg) ? '新しい読み方' : '今までの読み方'}`).join('・')}`] };
        return mixed;
      }
    }
  }
  chosen.report.detailWalls = { adopted: verdict.adopt ? 'thick-only' : 'all', reasons: verdict.reasons };
  return chosen;
}

/** 画像の図面の断り書き（読み込みの注意の先頭に出す） */
const SCAN_NOTE = '画像の図面のため、画像から線と文字を起こして読み取りました。室名・窓・戸・設備・階段は、図面と見比べて確かめてください';

/**
 * 起こした線の読みを家として出してよいか。壁を中空の 2 本線で描いた実施図のスキャンなどは、線は起こせても部屋にならず、
 * 切れ端だけの家ができる。そのときは「読めない」と知らせる方が正しい
 */
export function tracedReadable(m: BuildingModel): boolean {
  if (!m.floors.length) return false;
  const area = Math.max(...m.floors.map((f) => f.rooms.reduce((n, r) => n + (r.type === 'balcony' || r.type === 'porch' ? 0 : r.area), 0)));
  const read = m.floors.flatMap((f) => f.rooms).filter((r) => !r.inferred && !/^(室|収納|通路)$/.test(r.name)).length;
  const st = readingStats(m);
  const spots = criticalSpots(m);
  if (area >= 28 && read >= 4 && st.score >= 60 && spots <= 3 * st.floors) return true;
  // 室名が 7 つ以上読めて家の広さに収まっていれば、直す所が残っていても、何も出ないよりよい（直す所は画面に並ぶ）
  return !(globalThis as { __NO_SCAN_GATE?: boolean }).__NO_SCAN_GATE && area >= 28 && area <= 200 && read >= 7 && st.score >= 45 && spots <= 4 * st.floors;
}

/** 画像の図面: 起こした線で CAD の図面と同じに読んだ結果が、家として成り立っていて、太い線の帯だけの読みより階が減らなければ、そちらを返す */
function pickScanReading(pages: PageVectors[], opts: ParseOptions): BuildingModel {
  const cand = modelFromVectors(pages.map(({ traced, raster, ...p }) => (traced ? { ...p, ...traced, fromScan: true } : { ...p, ...(raster ? { raster } : {}) })), opts);
  const ok = tracedReadable(cand);
  // 太い線の帯だけで読むときも、読めた文字（室名・階の見出し・寸法）は使う（切り替え: globalThis.__NO_SCAN_NAMED）
  const named = !(globalThis as { __NO_SCAN_NAMED?: boolean }).__NO_SCAN_NAMED;
  const plain = modelFromVectors(pages.map(({ traced, ...p }) => (named && traced && !p.texts.length ? { ...p, texts: traced.texts, fixedTexts: traced.fixedTexts ?? [] } : p)), opts);
  (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(`起こした線の読み ${cand.floors.length} 階 ${ok ? '○' : '×'} 帯だけの読み ${plain.floors.length} 階`);
  return ok && cand.floors.length >= plain.floors.length ? cand : plain;
}

/** 平面詳細図の読み方（全ページ同じ、またはページごと）と、読んだ結果どの階がどのページか */
interface DetailRead {
  detailMin: boolean | ReadonlySet<number>;
  seen?: { detail: boolean; pages: number[] };
  floorPages?: Record<number, number>;
}

function modelFromVectorsOnce(pages: PageVectors[], opts: ParseOptions, detail: DetailRead): BuildingModel {
  const t0 = performance.now();
  const warnings: string[] = [];
  let sc = detectScale(pages);
  let scaleSource: BuildingModel['report']['scaleSource'] = sc.source;
  if (opts.scaleDenominator) {
    sc = { mmPerPt: opts.scaleDenominator * PT_TO_MM, denominator: opts.scaleDenominator, source: 'text', matches: 0 };
    scaleSource = 'manual';
  }
  if (opts.mmPerPt) {
    sc = { mmPerPt: opts.mmPerPt, denominator: null, source: 'text', matches: 0 };
    scaleSource = 'manual';
  }
  const segCount = pages.reduce((s, p) => s + p.segments.length, 0);
  const scanned = pages.some((p) => p.raster);
  // 画像から起こした線で読んでいる（読み方は CAD の図面と同じ。縮尺の決め方とお知らせの文だけが違う）
  const traced = pages.some((p) => p.fromScan);
  if (segCount < 50 && !scanned) {
    warnings.push('ベクター線がほとんどありません。スキャン画像のPDFの可能性があります（CAD から出力した PDF を推奨）');
  }
  // 図面全体が傾けて配置されている PDF を水平に戻す（opts.straighten 指定時のみ。図面ごとの傾きの判定は未対応）
  const straighten = (mm: PageMm[]) =>
    mm.map((p) => {
      if (p.rasterMask || !opts.straighten) return p;
      const tilt = dominantTilt(p);
      if (Math.abs(tilt) < 1.5) return p;
      warnings.push(`図面が ${Math.abs(tilt).toFixed(1)}° 傾いていたため、水平に戻して読み取りました`);
      return rotatePageMm(p, -tilt);
    });
  const floorShifted: { level: number; dx: number; dy: number }[] = [];
  // 平面図のページごとの縮尺（1 階だけ 1/50 など）。縮尺を手で指定したときは、全ページをその縮尺で読む
  const ownScale = scaleSource === 'manual' ? new Map<number, number>() : pageScaleRatios(pages, sc.mmPerPt);
  // 書類全体の縮尺は、室名のいちばん多い平面図のページにそろえる（根拠の無い平面図のページも、立面図や屋根伏図ではなくこの縮尺で読む）
  const ref = ownScale.size ? (ownScale.get(pages.reduce((a, b) => (roomTextCount(b.texts) > roomTextCount(a.texts) ? b : a)).pageIndex) ?? 1) : 1;
  if (ref !== 1) {
    const den = (sc.mmPerPt * ref) / PT_TO_MM;
    sc = { ...sc, mmPerPt: sc.mmPerPt * ref, denominator: STANDARD.find((n) => Math.abs(n / den - 1) < 0.015) ?? null };
    if (scaleSource === 'default') scaleSource = 'text';
    for (const [pg, r] of [...ownScale]) ownScale.set(pg, Math.abs(r / ref - 1) < 0.03 ? 1 : r / ref);
  }
  const toMm = (p: PageVectors) => {
    // このページの縮尺（1/50 と 1/100 が混ざる図面では、ページごとに違う）
    const mm = sc.mmPerPt * (ownScale.get(p.pageIndex) ?? 1);
    const q = desketchedPage(pageToMm(p, mm));
    const memos = frameMemos.get(p) ?? new Map<number, FrameMemo>();
    frameMemos.set(p, memos);
    const memo = memos.get(mm) ?? {};
    memos.set(mm, memo);
    return framedPage(q, memo) ?? q;
  };
  let mmPages = straighten(pages.map(toMm));
  // 読み直すときは、前の読み取りのメモ（帖数の食い違いなど）を捨てる
  let wAsm = warnings.length;
  let res = assembleModel(mmPages, opts.name ?? '新築計画', warnings, { module: opts.module, ...detail });
  if ((scanned || traced) && res.floors.length) {
    warnings.push(traced || pages.some((p) => p.raster && p.fixedTexts) ? SCAN_NOTE : 'スキャン画像の図面のため、画像から壁を読み取りました。室名は読み取れないため、下の一覧で部屋名と用途を指定してください');
    // 文字の読めないスキャン図面は、壁の芯が 910mm モジュールにそろう性質から縮尺を補正する
    if (sc.source === 'default' && !opts.scaleDenominator) {
      const walls = res.floors.flatMap((f) => f.walls);
      const m = moduleScaleFromWalls(walls);
      if (m.confidence > 0.25 && Math.abs(m.factor - 1) > 0.04) {
        const den = Math.round((sc.mmPerPt * m.factor) / PT_TO_MM);
        sc = { ...sc, mmPerPt: sc.mmPerPt * m.factor, denominator: STANDARD.includes(den) ? den : null };
        scaleSource = 'module';
        warnings.push(`壁の間隔（910mm モジュール）から縮尺を推定しました（約1/${Math.round(sc.mmPerPt / PT_TO_MM)}）`);
        mmPages = straighten(pages.map(toMm));
        // 前の読み取りのメモを捨てる（スキャンの断り書きと縮尺の推定の説明は残す）
        const keep = warnings.splice(-2);
        warnings.splice(wAsm);
        warnings.push(...keep);
        wAsm = warnings.length;
        res = assembleModel(mmPages, opts.name ?? '新築計画', warnings, { module: opts.module, ...detail });
      }
    }
  }

  // 帖数表記による縮尺の検証・補正
  const ratios: number[] = [];
  for (const f of res.floors)
    for (const r of f.rooms) if (r.labeledTatami && r.area > 0.5) ratios.push((r.labeledTatami * 1.62) / r.area);
  if (ratios.length >= 2) {
    ratios.sort((a, b) => a - b);
    const med = ratios[Math.floor(ratios.length / 2)];
    const within = ratios.filter((x) => Math.abs(x / med - 1) < 0.12).length;
    // 縮尺表記が無い／「S=1/100」のまま縮小印刷された（A3→A4 など）図面は、帖数の方が信頼できる
    const trustLabels = sc.source === 'default' || sc.source === 'text' || (sc.source === 'dimension' && sc.matches < 5);
    if (Math.abs(med - 1) > 0.2 && within >= ratios.length * 0.6 && trustLabels && !opts.scaleDenominator) {
      const k = Math.sqrt(med);
      const before = sc.source;
      let den: number | null = (sc.mmPerPt * k) / PT_TO_MM;
      // 標準の縮尺か、表記の縮尺を用紙サイズ違いで縮小／拡大印刷した値（√2 倍など）に合わせる
      const cands = [...STANDARD];
      if (sc.denominator) for (const f of [Math.SQRT2, Math.SQRT1_2, 2, 0.5]) cands.push(sc.denominator * f);
      const snap = cands.find((c) => Math.abs(c / den! - 1) < 0.025);
      den = snap ?? null;
      sc = { ...sc, mmPerPt: snap ? snap * PT_TO_MM : sc.mmPerPt * k, denominator: snap && Number.isInteger(snap) ? snap : null };
      scaleSource = 'area';
      const shown = Math.round(sc.mmPerPt / PT_TO_MM);
      warnings.push(
        before === 'default'
          ? `縮尺表記が見つからないため、帖数表記から縮尺を推定しました (約1/${shown})`
          : `図面の縮尺表記と帖数が合わないため、帖数から縮尺を補正しました（縮小印刷の可能性・約1/${shown}）`,
      );
      mmPages = pages.map(toMm);
      const note = warnings.pop()!;
      warnings.splice(wAsm);
      warnings.push(note);
      wAsm = warnings.length;
      res = assembleModel(mmPages, opts.name ?? '新築計画', warnings, { module: opts.module, ...detail });
    } else if (Math.abs(med - 1) > 0.15) {
      warnings.push('図面の帖数と解析した面積に差があります。縮尺をご確認ください');
    }
  }
  // 立面図の建物の幅で平面図の縮尺を確かめる（立面図の縮尺は「1階FL」「2階FL」の間隔と階高の数字から分かる）。
  // 3 面以上で同じ比だけ平面図が小さい／大きいときは、平面図の縮尺の判定違い（1/50 と 1/60 など）なので読み直す
  if (!scanned && !opts.scaleDenominator && !opts.mmPerPt && res.floors.length) {
    try {
      const elev0 = readElevationHeights(pages);
      const v0 = readElevationViews(pages, sc.mmPerPt, elev0);
      const chk = planScaleFromElevation(res.floors, v0, res.northAngleDeg);
      if (chk && Math.abs(chk.k - 1) > 0.08) {
        const den0 = sc.mmPerPt / PT_TO_MM;
        const raw = den0 * chk.k;
        const cands = [...STANDARD, 60, 75, 80];
        if (sc.denominator) for (const f of [Math.SQRT2, Math.SQRT1_2, 2, 0.5]) cands.push(sc.denominator * f);
        const snap = cands.find((c) => Math.abs(c / raw - 1) < 0.04);
        if (snap) {
          sc = { ...sc, mmPerPt: snap * PT_TO_MM, denominator: Number.isInteger(snap) ? snap : null };
          scaleSource = 'elevation';
          warnings.splice(wAsm);
          warnings.push(`立面図の建物の幅（${chk.n} 面）が平面図の ${chk.k.toFixed(2)} 倍だったため、平面図の縮尺を 約1/${Math.round(den0)} → 1/${Math.round(snap)} に直しました`);
          wAsm = warnings.length;
          mmPages = straighten(pages.map(toMm));
          res = assembleModel(mmPages, opts.name ?? '新築計画', warnings, { module: opts.module, ...detail });
        }
      }
    } catch {
      // 立面図が読めなくても平面図の読み取りはそのまま
    }
  }
  // 画像の線の太さは実際の壁厚と違う（内壁は太線1本など）ので、3D 用に 90〜200mm に収める
  if (scanned) for (const f of res.floors) for (const w of f.walls) w.thickness = Math.min(200, Math.max(90, w.thickness));
  const allRooms = res.floors.flatMap((f) => f.rooms);
  if (!scanned && allRooms.length >= 4 && !allRooms.some((r) => !['室', '収納', '階段'].includes(r.name))) {
    warnings.push('室名の文字を読み取れませんでした（PDF にフォントが埋め込まれていない・文字が図形化されている可能性）。部屋名と用途を下の一覧で指定してください');
  }
  if (sc.source === 'default' && scaleSource === 'default' && !scanned && !traced) warnings.push('縮尺を特定できなかったため 1/100 として解析しました');

  // 立面図のページがあれば、そこに書かれた高さ（GL から 1 階床・階高・最高高さ・屋根勾配）を使う（無ければ標準値）
  const elev = readElevationHeights(pages);
  let heights: BuildingModel['heights'];
  if (elev) {
    const summary = applyElevationHeights(res.floors, elev);
    settleBasement(res);
    heights = { source: 'elevation', ...elev };
    // 地下の階高を立面図から読めたとき: 「既定値です」のお知らせを、読んだ値と根拠に書き換える
    const b1 = res.floors.filter((f) => isBasementLevel(f.level));
    if (elev.basementHeight && b1.length === 1 && b1[0].height === elev.basementHeight) {
      const i = warnings.findIndex((w) => /地下の階高は既定値/.test(w));
      const text = `${floorName(b1[0].level)}を、1階の下の階として読みました。地下の階高は、立面図の GL より下に描かれた地盤の線（1 階の床から ${elev.basementHeight.toLocaleString()} mm 下。地下の床 GL${b1[0].elevation.toLocaleString()}）から読みました。断面図があれば確かめてください（読み込みの「方位・高さ」の「地下の階高」で直せます。地下でなければ、確認カードの「階」で「地上に戻す」）`;
      if (i >= 0) warnings[i] = text;
      else warnings.push(text);
    }
    warnings.push(`立面図の寸法から高さを読みました（${summary}）`);
  }
  // 平面図のページの高さの書き込み（「1階階高 3,000」「1FL=GL+600」「基礎を 200 上げる」「蹴上をそろえる」）
  {
    const planPages = pages.filter((p) => Object.values(res.floorPages).includes(p.pageIndex));
    const house = readHouseHeightNotes(planPages.flatMap((p) => p.texts.map((t) => t.str)));
    for (const p of planPages) storyFromStairTable(p.texts, house);
    const words = applyHouseHeightNotes(res.floors, house, !!elev);
    if (words.length) {
      settleBasement(res);
      warnings.push(`図面の書き込みから高さを読みました（${words.join('・')}）`);
    }
    // 階高が図面に無い階: 書いてある天井高が納まる高さにする（間仕切りが屋根の上に出ないように）
    const fit = fitGuessedStories(res.floors, (lv) => !!elev?.storyHeights[lv - 1] || house.story.has(lv) || (!!house.storyAny && !elev));
    if (fit.length) settleBasement(res);
    warnings.push(...fit);
  }
  // 地下と 1 階の図に同じ斜めの階段があれば、それで重ねる（parser/tiltedStairs.ts）
  {
    const a = alignByTiltedStairs(res.floors);
    if (a) {
      const i = warnings.findIndex((w) => /重ね位置を、斜めの壁の重なりで決めました/.test(w));
      const text = `${floorName(a.level)}と${floorName(a.level + 1)}の重ね位置を、両方の図にある斜めの階段の重なりで決めました（方眼の「上下階」で重なりを確かめてください）`;
      if (i >= 0) warnings[i] = text;
      else warnings.push(text);
    }
  }
  // 立面図の 4 面（窓の並び）: 上下階の重ね位置を確かめる（1 枚の立面図の中では 1 階と 2 階の窓の位置関係が正しい）
  let views: ElevationView[] = [];
  try {
    views = res.floors.length ? readElevationViews(pages, sc.mmPerPt, elev) : [];
    attachFacadeMarks(pages, views);
    if (views.length && res.floors.length >= 2 && !(globalThis as { __NO_ELEV_SHIFT?: boolean }).__NO_ELEV_SHIFT) {
      const grid = res.module ? res.module.size / 2 : undefined;
      const shifts = floorShiftsFromElevation(res.floors, views, res.northAngleDeg, grid);
      // 階ごとの直す量は 1 階に対するもの。根拠の無い上の階は、すぐ下の階と一緒に動かす（上の階は下の階に順に重ねてある）
      let carry = { x: 0, y: 0 };
      for (const f of [...res.floors].sort((a, b) => a.level - b.level)) {
        if (f.level === Math.min(...res.floors.map((x) => x.level))) continue;
        const sh = shifts.find((x) => x.level === f.level);
        const below = res.floors.find((x) => x.level === f.level - 1);
        let d = carry;
        if (sh && below) {
          d = { x: sh.dx, y: sh.dy };
          // 階段の重なりが悪くなる動かし方はしない（階段は上下階で同じ位置に通る）
          const before = bestStairOverlap(below, f);
          translateFloor(f, d);
          const after = bestStairOverlap(below, f);
          translateFloor(f, { x: -d.x, y: -d.y });
          if (before != null && after != null && after < before - 0.15) {
            warnings.push(`立面図の窓の位置からは ${f.level}階が ${describeShift(d.x, d.y)} ずれて見えますが、階段の重なりが悪くなるため動かしていません（方眼の「上下階」で確かめてください）`);
            d = carry;
          } else {
            warnings.push(`立面図の窓の位置と比べて、${f.level}階の重ね位置を ${describeShift(d.x, d.y)} 直しました（根拠: ${sh.evidence.join('・')}）`);
            floorShifted.push({ level: f.level, dx: d.x, dy: d.y });
          }
        }
        if (d.x || d.y) translateFloor(f, d);
        carry = d;
      }
    }
  } catch (e) {
    warnings.push(`立面図の窓を読めませんでした（${(e as Error).message}）`);
    views = [];
  }

  if (scanned) oneScanLdk(res.floors);
  // 外皮の後処理: 一部だけ外に面する内壁を分け、外形に沿って壁の無い区間を外壁で補う（3D で家に穴が開かないように）
  for (const f of res.floors) {
    const stacked = mergeStackedWalls(f);
    if (stacked) warnings.push(`${f.level}階: 平面詳細図の仕上げの線を壁として重ねて読んだ所を ${stacked} 本まとめました（詳細図より提案用の平面図 1/100 の方が正確に立ち上がります）`);
    // 階段の中を通る壁（踊り場まで通った中壁・段を横切る壁）を整理する
    const sw = clearStairWalls(f);
    if (sw.landings + sw.crossings) warnings.push(`${f.level}階: 階段の中を通っていた壁を ${sw.landings + sw.crossings} か所切りました（${[sw.landings ? `踊り場をふさぐ中壁 ${sw.landings}` : '', sw.crossings ? `段を横切る壁 ${sw.crossings}` : ''].filter(Boolean).join('・')}）`);
    // 階段の縁の細い線（壁の色で塗られていない 2 本線）を手すり壁に。どちらとも決められない細い線は「要確認」
    if (!(globalThis as { __NO_THIN_LINES?: boolean }).__NO_THIN_LINES) warnings.push(...thinWallNotes(f.level, settleThinWalls(f)));
    const r = repairEnvelope(f);
    if (readingOn('wallEvidence') && !scanned && r.added && openUnnamedGaps(f, new Set(r.ids))) warnings.push(`${f.level}階: 図面に壁が描かれていない、名前の無い区画を、屋外の通路（アプローチ）として読みました（要確認）`);
    if (r.added) warnings.push(`${f.level}階: 外形に沿って壁が読めなかった ${r.added} か所（計 ${(r.addedLen / 1000).toFixed(1)} m）に外壁を補いました${r.glazed ? `（うち LDK の ${r.glazed} か所は掃き出し窓）` : ''}。修正画面で確認してください`);
    const op = openPorchSides(f);
    if (op) warnings.push(`${f.level}階: 両側とも屋外（ポーチ・デッキ）の窓 ${op} か所を、壁の無い開いた所として読みました`);
  }

  // 画像の図面: 玄関ドアが 1 つも読めない 1 階に、ポーチに面した開口を玄関ドアとして置く（scanOutline.ts）
  if (scanned) {
    const f1 = res.floors.find((f) => f.level === 1);
    const note = f1 && scanEntrance(f1);
    if (note) warnings.push(note);
  }

  // 角・継ぎ目の閉じ直し: 壁の分割・補い・外壁の折りたたみがすべて済んだあとに、直交する壁の取り合いを 1 回閉じ直す
  // （補った外壁・内壁から切り出した外壁は、角の手前で止まっていて、3D で床から軒までの縦のすき間になっていた）
  if (!(globalThis as { __NO_CORNER_CLOSE?: boolean }).__NO_CORNER_CLOSE) {
    for (const f of res.floors) {
      const c = closeWallCorners(f);
      if (c !== f) {
        f.walls = c.walls;
        f.openings = c.openings;
      }
    }
  }

  // 張り出しの足元: 図面に壁も柱の印も無い角にだけ柱を足す（車・戸・窓の前には立てない。決まりは core/posts.ts）。
  // globalThis.__NO_POST_RULES = true で元の動き（間口を等分した位置にも 120 角を立てる）
  for (const up of res.floors) {
    const lo = res.floors.find((x) => x.level === up.level - 1);
    // 地下の階は 1 階の下に埋まる（1 階の張り出しは基礎で受ける）: 地下に柱は足さない
    if (!lo || isBasementLevel(lo.level)) continue;
    if ((globalThis as { __NO_POST_RULES?: boolean }).__NO_POST_RULES) {
      const add = legacyOverhangPosts(lo, up);
      if (!add.length) continue;
      lo.posts = [...(lo.posts ?? []), ...add];
      warnings.push(`${up.level}階の半間を超える張り出しの足元に、${lo.level}階の柱を ${add.length} 本立てました（修正画面の「柱」で変更・削除できます）`);
      continue;
    }
    const plan = planOverhangPosts(lo, up, { moduleSize: res.module?.size, floors: res.floors, trustDrawn: true });
    if (plan.posts.length) lo.posts = [...(lo.posts ?? []), ...plan.posts];
    warnings.push(...overhangNotes(lo, up, plan));
  }

  // 立面図の窓の線から、窓ごとの腰高・高さ（平面図の同じ面の外壁の窓と横の位置で対応させる）
  let elevationWindows: BuildingModel['report']['elevationWindows'];
  try {
    if (views.length) {
      const r = applyElevationWindows(res.floors, views, res.northAngleDeg);
      warnings.push(...r.notes);
      elevationWindows = { views: views.length, facades: r.facades, matched: r.matched, changed: r.changed, added: r.added, total: r.total, ...(r.unmatched.length ? { unmatched: r.unmatched.length } : {}) };
    }
  } catch (e) {
    warnings.push(`立面図の窓を読めませんでした（${(e as Error).message}）`);
  }
  warnings.push(...headsAboveStorey(res.floors));
  // 立面図の屋根の線から、屋根の塊ごとの掛け方（片流れの高い側・切妻の棟の向き・寄棟・勾配）。
  // 平面図には屋根の形が無く、これまでは外観テイストの掛け方（最上階）と「上の階に接する側が高い片流れ」（下屋）の推定だった
  const roofHolder: { floors: typeof res.floors; roofPatches?: RoofPatch[] } = { floors: res.floors };
  let elevationRoof: BuildingModel['report']['elevationRoof'];
  try {
    if (views.length) {
      const hints = roofHintsFromElevation(res.floors, views, res.northAngleDeg, !!elev?.storyHeights.length);
      if (hints.length && applyRoofHints(roofHolder, hints)) {
        const summary = describeRoofHints(hints, res.northAngleDeg);
        elevationRoof = { masses: roofHolder.roofPatches?.length ?? 0, summary };
        warnings.push(`立面図の屋根の線から屋根の形を読みました: ${summary}（3D・方眼の「屋根」の道具で直せます）`);
      }
    }
  } catch (e) {
    warnings.push(`立面図の屋根を読めませんでした（${(e as Error).message}）`);
  }
  // 立面図の玄関の上の庇（高さ・幅・出）。描かれていなければ標準の庇も付けない
  let canopies: BuildingModel['canopies'];
  try {
    if (views.length) {
      const holder: { floors: typeof res.floors; canopies?: BuildingModel['canopies'] } = { floors: res.floors };
      warnings.push(...applyEntranceCanopies(holder, readEntranceCanopies(res.floors, placeViews(res.floors, views, res.northAngleDeg), !!elev?.storyHeights.length)));
      canopies = holder.canopies;
      warnings.push(...applyParapets(res.floors, readParapets(res.floors, placeViews(res.floors, views, res.northAngleDeg), roofHolder.roofPatches, !!elev?.storyHeights.length)));
    }
  } catch (e) {
    warnings.push(`立面図の庇を読めませんでした（${(e as Error).message}）`);
  }
  // 上の階の平面図に描かれた下の階の屋根の線（はぜの並び）から、下屋の範囲と流れの向き
  try {
    if (res.planRoofs.length) warnings.push(...applyPlanRoofs(roofHolder, res.planRoofs, res.northAngleDeg).notes);
  } catch (e) {
    warnings.push(`平面図の屋根の線を読めませんでした（${(e as Error).message}）`);
  }
  // 1 階の平面図の破線の軒先（屋根付きテラス・ポーチ）
  if (res.eaveRoofs) warnings.push(applyEaveRoofs(roofHolder, res.eaveRoofs));
  warnings.push(...eavesFromPlanRoofs(roofHolder));
  // 下がった軒より上に出る推定の高さの窓を、軒の下に納める（core/wallTop）
  const fitted = fitHeadsUnderEaves({ floors: res.floors, roofPatches: roofHolder.roofPatches }, resolveSpec(undefined, undefined));
  if (fitted) warnings.push(`立面図に見当たらない窓 ${fitted} か所は、標準の高さだと軒より上に出るため、上端を同じ面の窓か軒の下にそろえました（推定。方眼・3D で直せます）`);
  const pageMap = buildPageMap(pages, res.floorPages, views, elevationWindows, !!elev);
  // 立面図のページの外部仕上表（屋根・外壁・サッシ・玄関ドアの材料と色）
  let finishTable: BuildingModel['report']['finishTable'];
  try {
    const rows = readExteriorFinishTable(pages);
    if (rows.length) {
      finishTable = rows.map(({ part, text, color }) => ({ part, text, ...(color ? { color } : {}) }));
      const pg = rows[0].pageIndex;
      const info = pageMap.find((p) => p.page === pg);
      if (info) info.used = [info.used, '外部仕上表'].filter(Boolean).join('・');
    }
  } catch {
    // 仕上表が読めなくても読み取りはそのまま
  }
  // 立面図の仕上げの張り分け・縦格子（parser/elevationFinish.ts）
  let facade: BuildingModel['facade'];
  try {
    const read = views.length ? placeFacade(res.floors, placeViews(res.floors, views, res.northAngleDeg), finishTable) : null;
    heightsFromElevation(res.floors, read);
    if (read && (read.zones.length || read.lattices.length)) {
      facade = read;
      warnings.push(...facadeNotes(read));
    }
  } catch (e) {
    warnings.push(`立面図の仕上げの範囲を読めませんでした（${(e as Error).message}）`);
  }

  const nameKey = (t: string) => t.normalize('NFKC').replace(/[\s()（）]/g, '');
  const pageStrs = new Set(pages.flatMap((p) => p.texts.filter((t) => /[・･]/.test(t.str)).map((t) => nameKey(t.str))));
  const drawnNames = [...new Set(res.floors.flatMap((f) => f.rooms.map((r) => r.name)))].filter((n) => /[・･]/.test(n) && pageStrs.has(nameKey(n)));
  const { thicknesses, areaTable, floorPages, floorGuessed, sheetsDropped, maskLevels, alignChecks, planRoofs: _pr, eaveRoofs: _er, ...model } = res;
  detail.floorPages = floorPages;
  // 報告する縮尺は、いちばん下の階の平面図のページのもの（ページごとの縮尺が書類全体と違うとき）
  const basePage = floorPages[Math.min(...res.floors.map((f) => f.level))];
  const baseRatio = ownScale.get(basePage) ?? 1;
  if (baseRatio !== 1) {
    const den = (sc.mmPerPt * baseRatio) / PT_TO_MM;
    sc = { ...sc, mmPerPt: sc.mmPerPt * baseRatio, denominator: Math.abs(den - Math.round(den)) < 0.02 && STANDARD.includes(Math.round(den)) ? Math.round(den) : null };
  }
  const sheetNotes = floorSheetNotes({ floors: res.floors, pages, areaTable, guessed: floorGuessed, dropped: sheetsDropped, scaleGuessed: scaleSource === 'default', ...(scanned && !pages.some((p) => p.texts.length > 20) && scaleSource !== 'manual' ? { scanned: { denominator: Math.round(sc.mmPerPt / PT_TO_MM) } } : {}), skippedPages: opts.skippedPages,
    ...(traced
      ? {
          traced: {
            denominator: Math.round(sc.mmPerPt / PT_TO_MM),
            guessed: res.floors.flatMap((f) => f.rooms.filter((r) => r.inferred && r.type !== 'other' && r.type !== 'void').map((r) => `${f.level}階 ${r.name}`)),
            fixed: [...new Set(pages.flatMap((p) => p.fixedTexts ?? []))],
          },
        }
      : {}),
  });
  const yStretch = pages.find((p) => p.pageIndex === basePage)?.yStretch;
  if (yStretch) warnings.push(`図面の縦と横で縮尺が違う（縦が ${Math.abs((yStretch - 1) * 100).toFixed(1)}% ${yStretch > 1 ? '縮んで' : '伸びて'}描かれている）ため、寸法の数字に合わせて直してから読み取りました`);
  const built: BuildingModel = {
    ...model,
    ...(heights ? { heights } : {}),
    ...(roofHolder.roofPatches?.length ? { roofPatches: roofHolder.roofPatches } : {}),
    ...(canopies?.length ? { canopies } : {}),
    ...(facade ? { facade } : {}),
    report: {
      pages: pages.length,
      scaleDenominator: sc.denominator,
      mmPerPt: sc.mmPerPt,
      ...(yStretch ? { yStretch } : {}),
      scaleSource,
      wallThicknesses: scanned ? [...new Set(res.floors.flatMap((f) => f.walls.map((w) => Math.round(w.thickness))))].sort((a, b) => a - b) : thicknesses,
      warnings: [...new Set(warnings)],
      timingsMs: { analyze: Math.round(performance.now() - t0) },
      northDetected: res.northDetected,
      ...(sheetNotes.length ? { sheetNotes } : {}),
      ...(Object.keys(areaTable).length ? { areaTable } : {}),
      ...(pageMap.length ? { pageMap } : {}),
      ...(elevationWindows ? { elevationWindows } : {}),
      ...(views.length ? { elevationSizes: elevationSizesOf(views) } : {}),
      ...(elevationRoof ? { elevationRoof } : {}),
      ...(finishTable ? { finishTable } : {}),
      ...(alignChecks.length ? { floorAlign: alignChecks } : {}),
      ...(floorShifted.length ? { floorShifts: floorShifted } : {}),
      ...(maskLevels.length ? { openingsByMask: maskLevels } : {}),
      ...(drawnNames.length ? { drawnNames } : {}),
    },
  };
  // 二重に読めた壁が、玄関ドア・窓を塞がないようにする
  for (const f of built.floors) dropCoveredWalls(f);
  // 建物として成り立たない所のうち、根拠が十分なものだけを自動で直す（docs/specs/auto-repair/spec.md の「図面の読み込み」のタイミング）。
  // 修正前の形を report.autoFixes に残すので取り消せる。直さなかった所は理由つきで report.repairLeft に残る
  if (!(globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX) {
    const tFix = performance.now();
    try {
      built.report.warnings.push(...repairWarnings(repairPlan(built).done));
    } catch {
      // 自動修正に失敗しても読み取りはそのまま
    }
    built.report.timingsMs.repair = Math.round(performance.now() - tFix);
  }
  // 地下階のある図面: お知らせの「0階」を「地下1階」に直す
  if (hasBasement(built)) built.report.warnings = built.report.warnings.map(basementWords);
  // 面積表が読めた図面: 読み込んだ時点で形から数えた床面積を残す（あとで形を変えた分だけ、面積表の値に足すため）
  if (built.report.areaTable) built.report.areaCountAtRead = areaCountOf(built.floors);
  // 補って置いた戸・窓は、読んだ時の位置を残す（直したら「見る所」から外すため）
  const guessed = guessedOf(built.floors);
  if (Object.keys(guessed).length) built.report.guessed = guessed;
  return built;
}

/** 立面図の面ごとの外形の幅（同じ向きが 2 つあれば広い方） */
function elevationSizesOf(views: ElevationView[]): { facing: 'N' | 'S' | 'E' | 'W'; width: number }[] {
  const best = new Map<'N' | 'S' | 'E' | 'W', number>();
  for (const v of views) best.set(v.facing as 'N' | 'S' | 'E' | 'W', Math.max(best.get(v.facing as 'N' | 'S' | 'E' | 'W') ?? 0, v.width));
  return [...best].map(([facing, width]) => ({ facing, width }));
}

/** 上下階の階段の重なり（いちばん重なる組の IoU）。どちらかに階段が無ければ null */
function bestStairOverlap(lo: BuildingModel['floors'][number], up: BuildingModel['floors'][number]): number | null {
  if (!lo.stairs.length || !up.stairs.length) return null;
  let best = 0;
  for (const a of lo.stairs) for (const b of up.stairs) best = Math.max(best, stairIoU(a, b));
  return best;
}

/** 「東へ 910mm」「北へ 455mm・東へ 910mm」（図面の上 = 北として） */
function describeShift(dx: number, dy: number): string {
  return [dy ? `${dy < 0 ? '上（北）' : '下（南）'}へ ${Math.abs(dy)}mm` : '', dx ? `${dx > 0 ? '右（東）' : '左（西）'}へ ${Math.abs(dx)}mm` : ''].filter(Boolean).join('・');
}

/** 各ページの中身と、読み取りに使ったこと（何階の平面図・高さの寸法・窓の高さ） */
function buildPageMap(pages: PageVectors[], floorPages: Record<number, number>, views: ElevationView[], ew: BuildingModel['report']['elevationWindows'], heightsRead: boolean): PageInfo[] {
  return pages.map((p) => {
    const floors = Object.entries(floorPages)
      .filter(([, pg]) => pg === p.pageIndex)
      .map(([lv]) => Number(lv))
      .sort((a, b) => a - b);
    const { kind, title } = classifyPage(p.texts, p.segments.length, floors);
    let used: string | undefined;
    if (floors.length) used = `${floors.map(floorName).join('・')}の間取り`;
    else if (kind === 'elevation') {
      const onPage = views.filter((v) => v.pageIndex === p.pageIndex);
      const parts = [heightsRead ? '床・階高・屋根勾配' : '', onPage.length && ew?.matched ? `窓の高さ ${ew.matched} か所` : ''].filter(Boolean);
      used = parts.length ? parts.join('・') : undefined;
    }
    return { page: p.pageIndex, kind, title, ...(used ? { used } : {}) };
  });
}

/**
 * 立面図だけの PDF（平面図と別ファイルで保存されているとき）から高さを読む。立面図のページが無ければ null。
 * 文字だけ読めばよいので、壁の検出はしない（速い）
 */
export async function readElevationPdf(data: Uint8Array, pdfjs: PdfjsLike, opts: ParseOptions = {}): Promise<ElevationHeights | null> {
  const pages = await loadPdfVectors(data, pdfjs, opts);
  return readElevationHeights(pages);
}

/** 別ファイルの立面図から読めるもの一式（高さの寸法・4 面の窓・外部仕上表） */
export interface ElevationSheet {
  heights: ElevationHeights | null;
  views: ElevationView[];
  finishTable: { part: string; text: string; color?: string }[];
}

/**
 * 立面図だけの PDF から、高さの寸法・4 面の窓・外部仕上表を読む（平面図と別に保存されているとき）。
 * @param mmHint 平面図の縮尺（立面図に「N階FL」が無いときに使う）
 */
export async function readElevationSheet(data: Uint8Array, pdfjs: PdfjsLike, opts: ParseOptions & { mmHint?: number } = {}): Promise<ElevationSheet> {
  const pages = await loadPdfVectors(data, pdfjs, opts);
  const heights = readElevationHeights(pages);
  const mm = opts.mmHint ?? detectScale(pages).mmPerPt;
  let views: ElevationView[] = [];
  try {
    views = readElevationViews(pages, mm, heights);
    attachFacadeMarks(pages, views);
  } catch {
    views = [];
  }
  let finishTable: ElevationSheet['finishTable'] = [];
  try {
    finishTable = readExteriorFinishTable(pages).map(({ part, text, color }) => ({ part, text, ...(color ? { color } : {}) }));
  } catch {
    finishTable = [];
  }
  return { heights, views, finishTable };
}

export function parseFloorPlanPdf(data: Uint8Array, pdfjs: PdfjsLike, opts: ParseOptions = {}): Promise<BuildingModel> {
  return parseFloorPlanPdfs([{ name: '', data }], pdfjs, opts);
}

/**
 * 階ごとに分かれた何枚かの PDF（平面図 1 階・2 階・立面図…）を、1 つの PDF にまとめたのと同じように読む。
 * 名前の順（1階 → 2階）につなぐ。選んだ順では結果が変わらない
 */
export async function parseFloorPlanPdfs(input: { name: string; data: Uint8Array }[], pdfjs: PdfjsLike, opts0: ParseOptions = {}): Promise<BuildingModel> {
  const t0 = performance.now();
  const opts = { ...opts0, skippedPages: 0 };
  const files = [...input].sort(byFileName);
  // pdf.js は読み込み時にデータをワーカーへ移すので、写しを渡す（画像として読み直すときに元のデータが要る）
  const loadAll = async (o: ParseOptions) => {
    const read: { name: string; pages: PageVectors[] }[] = [];
    for (const f of files) read.push({ name: f.name, pages: await loadPdfVectors(f.data.slice(), pdfjs, o) });
    return joinPages(read);
  };
  let pages = await loadAll(opts);
  const t1 = performance.now();
  opts.onProgress?.('壁・開口部・部屋を解析中', 0.6);
  let model = modelFromVectors(pages, opts);
  // 線から壁が見つからず、大きな画像が貼られている資料（プラン集・プレゼンボードなど）は、画像から壁を読み直す
  const noWalls = !model.floors.length || model.floors.every((f) => f.walls.length < 4);
  if (noWalls && !opts.bandsOnly && pages.some((p) => (p.images ?? []).some((r) => (r.x1 - r.x0) * (r.y1 - r.y0) > p.width * p.height * 0.04))) {
    opts.onProgress?.('平面図の画像から壁を読み取っています', 0.65);
    pages = await loadAll({ ...opts, rasterImages: true, bandsOnly: true });
    const m2 = modelFromVectors(pages, opts);
    if (m2.floors.some((f) => f.walls.length >= 4)) {
      model = m2;
      model.report.warnings.unshift('平面図が画像で貼られた資料のため、画像から壁を読み取りました');
    }
  }
  model.report.timingsMs.load = Math.round(t1 - t0);
  opts.onProgress?.('完了', 1);
  return model;
}

/** DXF（CAD データ, 実寸 mm）→ 建物モデル */
export function parseDxf(text: string, opts: ParseOptions = {}): BuildingModel {
  const pages = dxfToPages(text);
  const model = modelFromVectors(pages, { ...opts, mmPerPt: 1 });
  model.report.scaleDenominator = null;
  model.report.warnings = model.report.warnings.filter((w) => !/縮尺/.test(w));
  return model;
}
