/**
 * 壁を濃い灰色・黒で塗りつぶす図面で、「ここは塗りの帯（壁）か」を答える。
 * 壁の厚みは図面でいちばん多い厚みから決めているので、ユニットバスのまわり・階段の外壁など、そこだけ厚みの違う壁が捨てられていた。
 * 塗りつぶされた帯は、厚みによらず壁（スイッチ solidWalls）。
 */
import type { Vec2 } from '../core/types';

const inPoly = (p: Vec2, poly: Vec2[]): boolean => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
};

/** 壁の塗りの色になり得る濃い無彩色か */
function isSolid(c?: string): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c ?? '');
  if (!m) return false;
  const v = m.slice(1).map((h) => parseInt(h, 16));
  return Math.max(...v) <= 0xc8 && Math.max(...v) - Math.min(...v) <= 12;
}

/** 帯（芯の位置・厚み）が濃い塗りで埋まっていて、両脇は塗りでないか。塗りの壁の無い図面なら null */
export function solidBandTest(fills: { polygon: Vec2[]; color?: string }[]): ((at: (t: number, s: number) => Vec2, t0: number, t1: number, d: number) => boolean) | null {
  const items = fills
    .filter((f) => f.polygon.length >= 3)
    .map((f) => {
      const [xs, ys] = [f.polygon.map((p) => p.x), f.polygon.map((p) => p.y)];
      return { poly: f.polygon, solid: isSolid(f.color), x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    })
    .reverse();
  if (items.filter((q) => q.solid).length < 6) return null;
  const solidAt = (p: Vec2) => items.find((q) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && inPoly(p, q.poly))?.solid ?? false;
  const N = 7;
  return (at, t0, t1, d) => {
    let [on, out] = [0, 0];
    for (let i = 0; i < N; i++) {
      const t = t0 + ((t1 - t0) * (i + 0.5)) / N;
      if ([-0.35, 0, 0.35].every((k) => solidAt(at(t, d * k)))) on++;
      if (solidAt(at(t, d / 2 + 15)) || solidAt(at(t, -d / 2 - 15))) out++;
    }
    return on >= N * 0.7 && out <= N * 0.3;
  };
}
