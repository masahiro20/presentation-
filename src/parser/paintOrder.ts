/**
 * 塗りの重ね順: あとから塗った濃い色（壁の黒・濃いグレー）の下に隠れて、紙の上では見えない線・塗りを外す。
 *
 * 床の色（部屋ごとの塗り）を壁の芯まで塗り、その上に壁を濃い色で塗る図面では、床の塗りの縁が壁の真ん中を通る。
 * PDF の中には残っているので、壁の両面の間の線 = 窓・引戸の線と読まれ、壁がどこも窓になっていた。
 * 白い塗り（下地）も、壁の塗りより先に塗ってあれば開口の白抜きではない。
 * 元に戻す切り替え: globalThis.__NO_PAINT_ORDER
 */
import type { Vec2 } from '../core/types';

interface PaintSeg {
  a: Vec2;
  b: Vec2;
  source?: string;
  color?: string;
}
interface PaintFill {
  polygon: Vec2[];
  color: string;
  /** 塗ったときまでに出ていた線の数（この数より前の線が、下にある） */
  at?: number;
}

/** 濃い色か（床・造作の淡い色は、下の線を隠していても数えない） */
function isDarkFill(color: string): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  return !!m && Math.max(...m.slice(1).map((h) => parseInt(h, 16))) <= 0x70;
}

const inside = (p: Vec2, poly: Vec2[]): boolean => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
};

const edgeDist = (p: Vec2, poly: Vec2[]): number => {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
  }
  return best;
};

const box = (pts: Vec2[]) => ({ x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), y1: Math.max(...pts.map((p) => p.y)) });

/** 線分のうち、多角形の内側（縁から EDGE より中）に入っている区間（0〜1） */
function hiddenPart(s: PaintSeg, poly: Vec2[]): [number, number][] {
  const EDGE = 0.2;
  const [dx, dy] = [s.b.x - s.a.x, s.b.y - s.a.y];
  const cuts = [0, 1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [p, q] = [poly[j], poly[i]];
    const [ex, ey] = [q.x - p.x, q.y - p.y];
    const D = dx * ey - dy * ex;
    if (Math.abs(D) < 1e-9) continue;
    const t = ((p.x - s.a.x) * ey - (p.y - s.a.y) * ex) / D;
    const u = ((p.x - s.a.x) * dy - (p.y - s.a.y) * dx) / D;
    if (t > 0 && t < 1 && u >= -1e-6 && u <= 1 + 1e-6) cuts.push(t);
  }
  cuts.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    if (cuts[k + 1] - cuts[k] < 1e-6) continue;
    const m = (cuts[k] + cuts[k + 1]) / 2;
    const p = { x: s.a.x + dx * m, y: s.a.y + dy * m };
    if (inside(p, poly) && edgeDist(p, poly) > EDGE) out.push([cuts[k], cuts[k + 1]]);
  }
  return out;
}

export function dropPaintedOver<S extends PaintSeg, F extends PaintFill>(segments: S[], fills: F[]): { segments: S[]; fills: F[] } {
  if ((globalThis as { __NO_PAINT_ORDER?: boolean }).__NO_PAINT_ORDER) return { segments, fills };
  const covers = fills
    .map((f, k) => ({ f, k }))
    .filter(({ f }) => f.at != null && f.polygon.length >= 3 && f.polygon.length <= 12 && isDarkFill(f.color))
    .map(({ f, k }) => ({ poly: f.polygon, at: f.at!, k, b: box(f.polygon) }))
    // 文字・矢じり・ハッチの小さな塗りは見ない（壁は長い辺が 5pt 以上、短い辺が 1pt 以上）
    .filter(({ b }) => Math.max(b.x1 - b.x0, b.y1 - b.y0) >= 5 && Math.min(b.x1 - b.x0, b.y1 - b.y0) >= 1);
  if (!covers.length) return { segments, fills };
  const outSegs: S[] = [];
  segments.forEach((s, i) => {
    // 濃い塗りどうし（取り合う壁と壁）は、どちらも壁。重なった所の縁を切ると、壁と開口の境目が消える
    if (s.source === 'fill' && s.color && isDarkFill(s.color)) return void outSegs.push(s);
    const b = box([s.a, s.b]);
    let hid: [number, number][] = [];
    for (const c of covers) if (c.at > i && c.b.x0 < b.x1 + 1e-6 && c.b.x1 > b.x0 - 1e-6 && c.b.y0 < b.y1 + 1e-6 && c.b.y1 > b.y0 - 1e-6) hid.push(...hiddenPart(s, c.poly));
    if (!hid.length) return void outSegs.push(s);
    hid = hid.sort((p, q) => p[0] - q[0]);
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    let at = 0;
    const part = (t0: number, t1: number) => {
      if ((t1 - t0) * L < 0.3) return;
      const P = (t: number) => ({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t });
      outSegs.push({ ...s, a: P(t0), b: P(t1) });
    };
    for (const [t0, t1] of hid) {
      if (t0 > at) part(at, t0);
      at = Math.max(at, t1);
    }
    if (at < 1) part(at, 1);
  });
  // 濃い塗りに半分以上隠れた白い塗り（壁の下地と外壁の仕上げ。見えているのは壁の脇の細い帯だけ）
  const outFills = fills.filter((f, k) => {
    if (!/^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(f.color) || f.polygon.length < 3 || f.polygon.length > 12) return true;
    const b = box(f.polygon);
    const near = covers.filter((c) => c.k > k && c.b.x0 < b.x1 && c.b.x1 > b.x0 && c.b.y0 < b.y1 && c.b.y1 > b.y0);
    if (!near.length) return true;
    let n = 0;
    let hit = 0;
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 12; j++) {
        const p = { x: b.x0 + ((i + 0.5) / 12) * (b.x1 - b.x0), y: b.y0 + ((j + 0.5) / 12) * (b.y1 - b.y0) };
        if (!inside(p, f.polygon)) continue;
        n++;
        if (near.some((c) => inside(p, c.poly))) hit++;
      }
    return !n || hit < n * 0.5;
  });
  return { segments: outSegs, fills: outFills };
}
