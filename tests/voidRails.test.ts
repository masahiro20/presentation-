// 吹抜の範囲: 手すり壁の切れ目からまわりのホールへあふれさせない（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { cellsOutsideRails } from '../src/parser/voidRails';
import { Grid, WALL } from '../src/parser/raster';

const G = globalThis as { __NO_VOID_RAILS?: boolean };
afterEach(() => { delete G.__NO_VOID_RAILS; });
const RES = 20;
/** 6,000 × 5,000 の区画。左上に 3,500 × 3,000 の吹抜: 右の手すり壁は上の壁から、下の手すり壁は左の壁の手前 gap まで */
const make = (gap: number) => {
  const g = Grid.around(0, 0, 6000, 5000, RES, 400);
  const walls: [number, number, number, number][] = [[0, 0, 6000, 0], [6000, 0, 6000, 5000], [6000, 5000, 0, 5000], [0, 5000, 0, 0], [3500, 0, 3500, 3000], [gap, 3000, 3500, 3000]];
  for (const [ax, ay, bx, by] of walls) g.fillThickSegment({ x: ax, y: ay }, { x: bx, y: by }, 100, WALL);
  g.floodOutside();
  const { labels } = g.labelComponents();
  const at = (x: number, y: number) => { const [cx, cy] = g.cellOf({ x, y }); return cy * g.w + cx; };
  return { g, labels, l: labels[at(1000, 1000)], at, rails: [{ a: { x: 3500, y: 0 }, b: { x: 3500, y: 3000 }, d: 100 }, { a: { x: gap, y: 3000 }, b: { x: 3500, y: 3000 }, d: 100 }] };
};
describe('吹抜の縁は手すり壁まで', () => {
  it('手すり壁が 1m 切れていても、その先の壁までを縁として、外の床を分ける', () => {
    const { g, labels, l, at, rails } = make(1000);
    expect(labels[at(5000, 4000)]).toBe(l); // 切れ目でつながっている
    const parts = cellsOutsideRails(g, labels, l, { x: 1000, y: 1000 }, rails);
    expect(parts).toHaveLength(1);
    const cells = new Set(parts[0]);
    expect(cells.has(at(5000, 1000))).toBe(true);
    expect(cells.has(at(1000, 4000))).toBe(true);
    expect(cells.has(at(1000, 1000))).toBe(false);
    expect((parts[0].length * RES * RES) / 1e6).toBeCloseTo(18, 0);
    G.__NO_VOID_RAILS = true;
    expect(cellsOutsideRails(g, labels, l, { x: 1000, y: 1000 }, rails)).toEqual([]);
  });
  it('切れ目が広い・手すり壁が無いときは分けない', () => {
    const a = make(1900);
    expect(cellsOutsideRails(a.g, a.labels, a.l, { x: 1000, y: 1000 }, a.rails)).toEqual([]);
    const b = make(1000);
    expect(cellsOutsideRails(b.g, b.labels, b.l, { x: 1000, y: 1000 }, [])).toEqual([]);
  });
});
