/**
 * 表計算ソフトで描いた図面: 罫線が「線」ではなく、マス目ごとの細長い黒い塗り（幅 0.1〜1pt の長方形）で書き出される。
 * 塗りのままでは壁の面の線が 1 マスごとに切れ、壁の塗り・タイルの模様とも区別できないので、つながる塗りを 1 本の線に戻す。
 * CAD の図面にも細長い塗りは少しあるので、描かれた線より細長い塗りのほうが多いときだけ。切り替え: globalThis.__NO_CELL_BORDERS
 */
import type { Vec2 } from '../core/types';
import type { PageVectors, RawFill, RawSegment } from './pdfExtract';

interface Bar {
  hor: boolean;
  /** 線の芯の位置・太さ・両端 */
  o: number;
  w: number;
  t0: number;
  t1: number;
  color: string;
}

/** 細長い四角の塗りなら、その芯の線 */
function barOf(f: RawFill): Bar | null {
  const p = f.polygon;
  if (p.length < 4 || p.length > 5) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const q of p) [x0, y0, x1, y1] = [Math.min(x0, q.x), Math.min(y0, q.y), Math.max(x1, q.x), Math.max(y1, q.y)];
  if (p.some((q) => Math.min(q.x - x0, x1 - q.x) > 0.02 || Math.min(q.y - y0, y1 - q.y) > 0.02)) return null;
  const [w, h] = [x1 - x0, y1 - y0];
  const thin = Math.min(w, h);
  if (thin > 1.2 || thin <= 0 || Math.max(w, h) < thin * 2.5) return null;
  return w > h ? { hor: true, o: (y0 + y1) / 2, w: h, t0: x0, t1: x1, color: f.color } : { hor: false, o: (x0 + x1) / 2, w, t0: y0, t1: y1, color: f.color };
}

/** 細長い塗りの罫線を線に戻したページ（そういう図面でなければ、もとのまま） */
export function cellBorderPage(p: PageVectors): PageVectors {
  if ((globalThis as { __NO_CELL_BORDERS?: boolean }).__NO_CELL_BORDERS || p.raster || p.fills.length < 1000) return p;
  const bars = new Map<RawFill, Bar>();
  for (const f of p.fills) {
    const b = barOf(f);
    if (b) bars.set(f, b);
  }
  // 線で描いた図面には、線のほうがずっと多い
  if (bars.size < 1000 || p.segments.filter((s) => s.source === 'stroke').length > bars.size) return p;
  const rows = new Map<string, Bar[]>();
  for (const b of bars.values()) {
    const k = `${b.hor}|${b.color}|${b.w.toFixed(2)}|${b.o.toFixed(1)}`;
    rows.set(k, [...(rows.get(k) ?? []), b]);
  }
  const lines: RawSegment[] = [];
  const put = (b: Bar) => {
    const at = (t: number): Vec2 => (b.hor ? { x: t, y: b.o } : { x: b.o, y: t });
    lines.push({ a: at(b.t0), b: at(b.t1), width: b.w, dashed: false, source: 'stroke', color: b.color });
  };
  for (const list of rows.values()) {
    list.sort((a, b) => a.t0 - b.t0);
    let cur = { ...list[0] };
    for (const b of list.slice(1)) {
      // 破線の罫線は、すき間（太さほど）があくのでつながない
      if (b.t0 <= cur.t1 + 0.1) cur.t1 = Math.max(cur.t1, b.t1);
      else {
        put(cur);
        cur = { ...b };
      }
    }
    put(cur);
  }
  // 塗りの輪郭の線は、線に戻した塗りの分だけ外す（端の点が塗りの角にある）
  const key = (q: Vec2) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`;
  const edges = new Set<string>();
  for (const f of bars.keys()) f.polygon.forEach((q, i) => edges.add(`${key(q)}|${key(f.polygon[(i + 1) % f.polygon.length])}`));
  (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(`罫線 p${p.pageIndex + 1} 細い塗り ${bars.size} → 線 ${lines.length}`);
  return {
    ...p,
    segments: [...p.segments.filter((s) => s.source !== 'fill' || !edges.has(`${key(s.a)}|${key(s.b)}`)), ...lines],
    fills: p.fills.filter((f) => !bars.has(f)),
  };
}
