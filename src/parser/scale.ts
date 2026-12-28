/**
 * 縮尺の推定
 *  1. 寸法線と寸法値の対応 (最も信頼できる。縮小印刷された PDF にも対応)
 *  2. 図面上の「S=1/100」「1:100」表記
 *  3. 既定値 1/100
 */
import { classifyRoomName, parseAreaLabel } from './labels';
import type { PageVectors, RawSegment, RawText } from './pdfExtract';

export const PT_TO_MM = 25.4 / 72;
export const STANDARD = [10, 20, 30, 50, 60, 100, 150, 200, 250, 300, 400, 500, 600];

export interface ScaleResult {
  mmPerPt: number;
  denominator: number | null;
  source: 'dimension' | 'text' | 'default';
  matches: number;
}

/** 縮尺の表記としてよく使う、STANDARD に無いもの（「S=1/75」とはっきり書いてあるときだけ採る） */
const EXTRA = [40, 75, 80, 120];

/** 標準の縮尺に 1.5% 以内なら、その縮尺にそろえた mm/pt */
export function snapScale(mmPerPt: number): number {
  const n = STANDARD.find((x) => Math.abs(x / (mmPerPt / PT_TO_MM) - 1) < 0.015);
  return n ? n * PT_TO_MM : mmPerPt;
}

function toHalfWidth(s: string): string {
  return s.replace(/[０-９Ａ-Ｚａ-ｚ．，：／＝]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

export function parseScaleText(texts: RawText[]): number | null {
  // 1 文字ずつ離して書いた表記（「S : 1 / 1 0 0」）は、1 つの文字列の中の数字の間の空きを詰める
  const all = texts.map((t) => { const s = toHalfWidth(t.str); return /[/:]/.test(s) ? s.replace(/(\d) (?=\d)/g, '$1') : s; }).join(' \n ');
  const re1 = /S\s*[=:]\s*1\s*[/:]\s*(\d{2,3})/gi;
  const re2 = /(?:縮尺|scale)\s*[=:]?\s*1\s*[/:]\s*(\d{2,3})/gi;
  const re3 = /(?:^|[^\d./])1\s*[/:]\s*(\d{2,3})(?![\d/])/g;
  for (const re of [re1, re2, re3]) {
    re.lastIndex = 0;
    const m = re.exec(all);
    if (m) {
      const n = parseInt(m[1], 10);
      if (STANDARD.includes(n) || (re !== re3 && EXTRA.includes(n))) return n;
    }
  }
  return null;
}

export function parseDimensionValue(str: string): number | null {
  const s = toHalfWidth(str).replace(/[,，\s]/g, '');
  if (!/^\d{3,5}(\.\d+)?$/.test(s)) return null;
  const v = parseFloat(s);
  if (v < 300 || v > 40000) return null;
  return v;
}

/**
 * 寸法値テキストと、その近傍にある平行な線分（寸法線）の長さの比から mm/pt を推定
 */
export function estimateFromDimensions(page: PageVectors): { mmPerPt: number; matches: number } | null {
  const ratios: number[] = [];
  const segs = page.segments.filter((s) => s.source === 'stroke' && !s.dashed);
  // 軸ごとの簡易インデックス（全探索でも実用上問題ない件数だが高速化）
  for (const t of page.texts) {
    const val = parseDimensionValue(t.str);
    if (val == null) continue;
    const ux = Math.cos(t.angle);
    const uy = Math.sin(t.angle);
    let best: RawSegment | null = null;
    let bestScore = Infinity;
    for (const s of segs) {
      const dx = s.b.x - s.a.x;
      const dy = s.b.y - s.a.y;
      const L = Math.hypot(dx, dy);
      if (L < t.width * 1.05) continue; // 寸法線は文字より長い
      const cosang = Math.abs((dx * ux + dy * uy) / L);
      if (cosang < 0.999) continue;
      // 文字中心から線分への垂直距離 & 投影位置
      const px = t.cx - s.a.x;
      const py = t.cy - s.a.y;
      const along = (px * dx + py * dy) / L;
      if (along < 0 || along > L) continue;
      const perpD = Math.abs(px * dy - py * dx) / L;
      if (perpD > t.size * 2.2) continue;
      // 文字中心が線分の中央付近にあるほど良い
      const centerOff = Math.abs(along - L / 2) / L;
      const score = perpD / t.size + centerOff * 2;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (best) {
      const L = Math.hypot(best.b.x - best.a.x, best.b.y - best.a.y);
      ratios.push(val / L);
    }
  }
  return modeOf(ratios);
}

/** 比の最頻値（±2%） */
function modeOf(ratios: number[]): { mmPerPt: number; matches: number } | null {
  if (ratios.length < 2) return null;
  // 対数ヒストグラムで最頻値を探す
  ratios.sort((a, b) => a - b);
  let bestCount = 0;
  let bestCenter = 0;
  for (let i = 0; i < ratios.length; i++) {
    const c = ratios[i];
    const members = ratios.filter((r) => Math.abs(r / c - 1) < 0.02);
    if (members.length > bestCount) {
      bestCount = members.length;
      bestCenter = members.reduce((a, b) => a + b, 0) / members.length;
    }
  }
  if (bestCount < Math.max(2, ratios.length * 0.3)) return null;
  return { mmPerPt: bestCenter, matches: bestCount };
}

/**
 * 寸法の並びから: 1 列に並ぶ寸法値は、隣どうしの中心の距離が「2 つの値の半分ずつの和」になる。
 * 寸法線が手描き風に揺れている・途切れているなど、線の長さから読めない図面でも縮尺が分かる
 */
export function estimateFromChains(page: PageVectors): { mmPerPt: number; matches: number } | null {
  const dims = page.texts.map((t) => ({ t, v: parseDimensionValue(t.str) })).filter((d): d is { t: RawText; v: number } => d.v != null);
  const ratios: number[] = [];
  for (const { t, v } of dims) {
    const ux = Math.cos(t.angle);
    const uy = Math.sin(t.angle);
    let best: { d: number; v: number } | null = null;
    for (const q of dims) {
      if (q.t === t || Math.abs(Math.sin(q.t.angle - t.angle)) > 0.05) continue;
      const dx = q.t.cx - t.cx;
      const dy = q.t.cy - t.cy;
      const along = dx * ux + dy * uy;
      if (along <= t.size || Math.abs(dy * ux - dx * uy) > t.size * 0.5) continue;
      if (!best || along < best.d) best = { d: along, v: q.v };
    }
    if (best) ratios.push((v + best.v) / 2 / best.d);
  }
  // 画像の図面は、寸法でない数字（品番・注記）も「寸法」に読めて、ありえない縮尺（1/17）で並びがそろうことがある。平面図の縮尺（1/30〜1/300）だけで見る
  const sane = page.fromScan && !(globalThis as { __NO_SCAN_SANE_SCALE?: boolean }).__NO_SCAN_SANE_SCALE ? ratios.filter((r) => r > 28 * PT_TO_MM && r < 320 * PT_TO_MM) : ratios;
  return modeOf(sane.sort((a, b) => a - b));
}

export function detectScale(pages: PageVectors[]): ScaleResult {
  // 寸法から
  // 平面図のページ（室名の文字がいちばん多いページ）の寸法を先に見る: 意匠図一式では、立面図・矩計図・展開図の縮尺が平面図と違い、
  // 寸法の数はそちらが多いことがある。平面図のページで 6 か所以上そろえば、そのページで決める。切り替え: globalThis.__NO_PLAN_PAGE_SCALE
  const nameCount = pages.map((p) => p.texts.filter((t) => parseAreaLabel(t.str) != null || classifyRoomName(t.str) != null).length);
  const top = Math.max(0, ...nameCount);
  const onPlan = (globalThis as { __NO_PLAN_PAGE_SCALE?: boolean }).__NO_PLAN_PAGE_SCALE || top < 5 ? [] : pages.filter((_, i) => nameCount[i] >= top * 0.5).map((p) => { const e = estimateFromDimensions(p); return e && e.matches >= 6 ? e : estimateFromChains(p); }).filter((x): x is { mmPerPt: number; matches: number } => !!x && x.matches >= 6);
  const dimResults = onPlan.length ? onPlan : pages.map(estimateFromDimensions).filter((x): x is { mmPerPt: number; matches: number } => !!x);
  // 画像から起こした図面: 寸法線は目盛りの点で切れず 1 本につながるので、長さでは比べられない。数字の並びの間隔からも読む
  for (const p of pages) if (p.fromScan) {
    const e = estimateFromChains(p);
    if (e && e.matches >= 3) dimResults.push(e);
  }
  const textDen = parseScaleText(pages.flatMap((p) => p.texts));
  if (dimResults.length) {
    const best = dimResults.sort((a, b) => b.matches - a.matches)[0];
    if (best.matches >= 3) {
      let den: number | null = best.mmPerPt / PT_TO_MM;
      const snapped = STANDARD.find((n) => Math.abs(n / den! - 1) < 0.015);
      den = snapped ?? null;
      return {
        mmPerPt: snapped ? snapped * PT_TO_MM : best.mmPerPt,
        denominator: den,
        source: 'dimension',
        matches: best.matches,
      };
    }
  }
  if (textDen) return { mmPerPt: textDen * PT_TO_MM, denominator: textDen, source: 'text', matches: 0 };
  return { mmPerPt: 100 * PT_TO_MM, denominator: 100, source: 'default', matches: 0 };
}
