/**
 * 現況図（現況測量図）の高さの点を、敷地の地形（SiteLevels.terrain の高さの点）に取り込む計算（DOM に依存しない）。
 *  1. 図面の文字から高さらしい数字を拾う（12.350・+1.25・H=12.35・GH12.35・▽12.35・KBM±0.000 など。小数 1〜3 桁）
 *  2. 図面の 2 点と、敷地の 2 つの角を合わせる相似変換（拡大・回転・平行移動）で、図面の位置 → 間取りの図面座標 mm
 *  3. 基準（前面道路の路面）の高さを引いて、基準からの mm の高さの点にする
 */
import type { TerrainPoint, Vec2 } from './types';

export interface HeightLabel {
  /** 高さ (m)。図面に書かれた値 */
  value: number;
  /** 図面上の位置（取り込み画面の画素など、呼び出し側の座標） */
  x: number;
  y: number;
  /** 元の文字 */
  text: string;
}

/** 高さの書き方: 前置き（H= GH TP KBM ▽ ▼ BM FH GL）＋符号＋数字（小数 1〜3 桁、または ±0） */
const HEIGHT_RE = /^(?:(?:KBM|BM|GH|FH|GL|TP|T\.P\.|H|EL)\s*[=＝:：]?\s*|[▽▼△]\s*)?([+＋\-−－±]?)\s*(\d{1,3}(?:\.\d{1,3})|0)(?:\s*m)?$/i;

/** 1 つの文字列を高さとして読む（読めなければ null） */
export function parseHeightText(raw: string): number | null {
  const s = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!s || /,/.test(s)) return null; // 3,640 などの寸法
  const m = HEIGHT_RE.exec(s);
  if (!m) return null;
  const sign = m[1] === '-' || m[1] === '−' || m[1] === '－' ? -1 : 1;
  const v = parseFloat(m[2]);
  if (!Number.isFinite(v)) return null;
  // 「0」だけは ± や前置きが付いているときだけ（寸法の 0 を拾わない）
  if (m[2] === '0' && !m[1] && !/^[A-Z▽▼△]/i.test(s)) return null;
  // 小数の無い数字（寸法・番号）は、前置き（H= など）があるときだけ
  if (!m[2].includes('.') && m[2] !== '0' && !/^[A-Z▽▼△]/i.test(s)) return null;
  return sign * v;
}

/**
 * 文字の一覧から高さの候補を拾う。値のまとまり（中央値 ± 20 m）から外れるもの（面積 365.77・座標など）は除く
 */
export function findHeightLabels(texts: { str: string; x: number; y: number }[]): HeightLabel[] {
  const raw: HeightLabel[] = [];
  for (const t of texts) {
    const v = parseHeightText(t.str);
    if (v == null || Math.abs(v) > 3000) continue;
    raw.push({ value: v, x: t.x, y: t.y, text: t.str.trim() });
  }
  if (raw.length < 3) return raw;
  const vals = raw.map((r) => r.value).sort((a, b) => a - b);
  const med = vals[vals.length >> 1];
  return raw.filter((r) => Math.abs(r.value - med) <= 20);
}

/** 2 点の対応から相似変換（拡大・回転・平行移動）。src の 2 点が同じ所なら null */
export function similarityFrom2(a: Vec2, b: Vec2, A: Vec2, B: Vec2): ((p: Vec2) => Vec2) | null {
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const s2 = sx * sx + sy * sy;
  if (s2 < 1e-9) return null;
  // 複素数で (d / s): 回転と拡大
  const re = (dx * sx + dy * sy) / s2;
  const im = (dy * sx - dx * sy) / s2;
  return (p: Vec2) => {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return { x: A.x + re * px - im * py, y: A.y + im * px + re * py };
  };
}

/** 変換の拡大率（図面の 1 単位 → mm）。縮尺の確かめ用 */
export function similarityScale(a: Vec2, b: Vec2, A: Vec2, B: Vec2): number {
  const s = Math.hypot(b.x - a.x, b.y - a.y);
  return s > 0 ? Math.hypot(B.x - A.x, B.y - A.y) / s : 0;
}

/**
 * 高さの候補 → 敷地の地形の高さの点（基準からの mm）。datum = 基準（前面道路の路面）の図面上の高さ (m)。
 * 近すぎる点（50 cm 以内）は 1 つにまとめる
 */
export function surveyToTerrainPoints(labels: HeightLabel[], toPlan: (p: Vec2) => Vec2, datum: number): TerrainPoint[] {
  const out: TerrainPoint[] = [];
  for (const l of labels) {
    const p = toPlan({ x: l.x, y: l.y });
    const mm = Math.round(((l.value - datum) * 1000) / 10) * 10;
    if (out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 500)) continue;
    out.push({ x: Math.round(p.x), y: Math.round(p.y), mm, label: `現況図 ${l.text}` });
  }
  return out;
}

/** 基準の候補: 高さの候補のうち、いちばん低い値（ふつうは前面道路の路面） */
export function defaultDatum(labels: HeightLabel[]): number {
  return labels.length ? Math.min(...labels.map((l) => l.value)) : 0;
}

/**
 * 高さの文字を、そばにある測量の点の印（小さな丸・黒丸）に吸い付ける（文字の中心は点から少し離れているので）。
 * 近い組から順に 1 対 1 で結ぶ。maxDist より遠い印には付けない（その文字は文字の位置のまま）
 */
export function snapLabels(labels: HeightLabel[], marks: Vec2[], maxDist: number): (HeightLabel & { snapped?: boolean })[] {
  const pairs: { i: number; j: number; d: number }[] = [];
  labels.forEach((l, i) => marks.forEach((m, j) => {
    const d = Math.hypot(l.x - m.x, l.y - m.y);
    if (d <= maxDist) pairs.push({ i, j, d });
  }));
  pairs.sort((a, b) => a.d - b.d);
  const usedL = new Set<number>();
  const usedM = new Set<number>();
  const out: (HeightLabel & { snapped?: boolean })[] = labels.map((l) => ({ ...l }));
  for (const p of pairs) {
    if (usedL.has(p.i) || usedM.has(p.j)) continue;
    usedL.add(p.i);
    usedM.add(p.j);
    out[p.i] = { ...out[p.i], x: marks[p.j].x, y: marks[p.j].y, snapped: true };
  }
  return out;
}
