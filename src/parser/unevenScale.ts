/**
 * 縦と横で縮尺の違う図面（表計算ソフトで描いた・用紙に合わせて縦横べつべつに伸び縮みさせた PDF）を、等しい縮尺に戻す。
 *
 * 寸法の数字を、横書き（横の長さ）と縦書き（縦の長さ）に分けて、それぞれの縮尺を測る。CAD から出た図面では 0.3% も違わない（150 枚で確かめた）。
 * 2% 以上違うときだけ、縦を伸び縮みさせて横に合わせる。片方しか測れないときは何もしない。
 * 切り替え: globalThis.__NO_UNEVEN_SCALE
 */
import type { Vec2 } from '../core/types';
import type { PageVectors, RawText } from './pdfExtract';
import { parseDimensionValue } from './scale';

/** 1 つの向きの寸法の数字から mm/pt を測る */
export function dimensionScaleAlong(texts: RawText[], vertical: boolean): { mmPerPt: number; matches: number } | null {
  const dims = texts
    .filter((t) => (vertical ? Math.abs(Math.sin(t.angle)) > 0.99 : Math.abs(Math.sin(t.angle)) < 0.01))
    .map((t) => ({ t, v: parseDimensionValue(t.str), at: vertical ? t.cy : t.cx, off: vertical ? t.cx : t.cy }))
    .filter((d): d is { t: RawText; v: number; at: number; off: number } => d.v != null)
    .sort((a, b) => a.at - b.at);
  const ratios: { r: number; gap: number }[] = [];
  dims.forEach((d, i) => {
    const next = dims.slice(i + 1).find((q) => q.at - d.at > d.t.size && Math.abs(q.off - d.off) <= d.t.size * 0.5);
    if (!next) return;
    const gap = next.at - d.at;
    // 隣り合う区間の長さ（中心の距離 = 半分ずつの和）と、端からの距離を並べた目盛り（1000・2000・3000。差 = 距離）
    ratios.push({ r: (d.v + next.v) / 2 / gap, gap });
    if (d.v !== next.v) ratios.push({ r: Math.abs(next.v - d.v) / gap, gap });
  });
  let best: { mmPerPt: number; matches: number } | null = null;
  for (const c of ratios) {
    const near = ratios.filter((q) => Math.abs(q.r / c.r - 1) < 0.01);
    if (best && near.length <= best.matches) continue;
    // 長い区間ほど、数字の置き場所のずれが効かない
    const len = near.reduce((a, q) => a + q.gap, 0);
    best = { mmPerPt: near.reduce((a, q) => a + q.r * q.gap, 0) / len, matches: near.length };
  }
  return best && best.matches >= 6 && best.matches >= dims.length * 0.2 ? best : null;
}

/** 縦の縮尺 ÷ 横の縮尺（等しい・測れないときは 1） */
export function unevenRatio(p: PageVectors): number {
  if ((globalThis as { __NO_UNEVEN_SCALE?: boolean }).__NO_UNEVEN_SCALE || p.raster || p.fromScan) return 1;
  const h = dimensionScaleAlong(p.texts, false);
  const v = h && dimensionScaleAlong(p.texts, true);
  if (!h || !v) return 1;
  const k = v.mmPerPt / h.mmPerPt;
  return Math.abs(k - 1) >= 0.02 && k > 0.8 && k < 1.25 ? k : 1;
}

/** 縦横で縮尺の違うページの縦を、横の縮尺に合わせる */
export function evenPage(p: PageVectors): PageVectors {
  const k = unevenRatio(p);
  if (k === 1) return p;
  (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(`縦横の縮尺 p${p.pageIndex + 1} 縦 ÷ 横 = ${k.toFixed(3)}`);
  const f = (q: Vec2): Vec2 => ({ x: q.x, y: q.y * k });
  return {
    ...p,
    yStretch: k,
    height: p.height * k,
    segments: p.segments.map((s) => ({ ...s, a: f(s.a), b: f(s.b) })),
    curves: p.curves.map((c) => ({ ...c, p0: f(c.p0), p1: f(c.p1), p2: f(c.p2), p3: f(c.p3) })),
    fills: p.fills.map((c) => ({ ...c, polygon: c.polygon.map(f) })),
    texts: p.texts.map((t) => ({ ...t, cy: t.cy * k, ...(Math.abs(Math.sin(t.angle)) > 0.7 ? { width: t.width * k } : { size: t.size * k }) })),
    ...(p.images ? { images: p.images.map((r) => ({ ...r, y0: r.y0 * k, y1: r.y1 * k })) } : {}),
  };
}
