// 外形の斜めの辺: 升目でなぞったぎざぎざを、斜めの外壁の壁芯の線にそろえる（parser/skewOutline.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { alignSkewLoop, alignSkewOutline } from '../src/parser/skewOutline';
import type { Floor, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
/** 図面に合わせて deg 振った、w × h の長方形の角 */
const rect = (w: number, h: number, deg: number) => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return [P(0, 0), P(w, 0), P(w, h), P(0, h)].map((p) => P(5000 + p.x * c - p.y * s, 1000 + p.x * s + p.y * c));
};
const ring = (O: Vec2[]): Wall[] => O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
/** 升目（grid mm）で丸めながら、辺を step ごとに刻んだ輪郭 */
const jag = (O: Vec2[], step = 700, grid = 80) =>
  O.flatMap((a, i) => {
    const b = O[(i + 1) % O.length];
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / step));
    return Array.from({ length: n }, (_, k) => P(Math.floor((a.x + ((b.x - a.x) * k) / n) / grid) * grid, Math.floor((a.y + ((b.y - a.y) * k) / n) / grid) * grid));
  });

describe('斜めの外形', () => {
  afterEach(() => void delete (globalThis as Record<string, unknown>).__NO_SKEW_OUTLINE);
  it('振った家のぎざぎざの輪郭が、壁芯の 4 つの角だけになる', () => {
    const O = rect(9000, 6000, 31);
    const got = alignSkewLoop(jag(O), ring(O));
    expect(got).toHaveLength(4);
    for (const p of O) expect(Math.min(...got.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))).toBeLessThan(1);
  });
  it('縦横だけの家・壁の無い斜めの辺は、そのまま（同じ配列）', () => {
    const O = rect(9000, 6000, 0);
    expect(alignSkewLoop(O, ring(O))).toBe(O);
    const cut = [P(0, 0), P(8000, 0), P(8000, 4000), P(6000, 6000), P(0, 6000)];
    expect(alignSkewLoop(cut, ring(cut).filter((w) => w.id !== 'w2'))).toBe(cut);
  });
  it('斜めの壁につながる縦横の壁の辺は動かさず、角だけを交点にする', () => {
    const cut = [P(0, 0), P(8000, 0), P(8000, 4000), P(6000, 6000), P(0, 6000)];
    const got = alignSkewLoop([P(0, 0), P(8000, 0), P(8000, 4060), P(7000, 5040), P(6940, 5040), P(6040, 6000), P(0, 6000)], ring(cut));
    expect(got.map((p) => [Math.round(p.x), Math.round(p.y)]).sort()).toEqual(cut.map((p) => [p.x, p.y]).sort());
  });
  it('階の外形を直す。切り替えで元の動き', () => {
    const O = rect(9000, 6000, 31);
    const f = { outline: [jag(O)], walls: ring(O) } as unknown as Floor;
    (globalThis as Record<string, unknown>).__NO_SKEW_OUTLINE = true;
    alignSkewOutline(f);
    expect(f.outline[0].length).toBeGreaterThan(10);
    delete (globalThis as Record<string, unknown>).__NO_SKEW_OUTLINE;
    alignSkewOutline(f);
    expect(f.outline[0]).toHaveLength(4);
  });
});
