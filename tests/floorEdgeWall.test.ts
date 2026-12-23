// 壁の中を通る床の塗りの縁は、窓・引戸の線ではない（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { detectWalls, type Seg } from '../src/parser/walls';
import type { Vec2 } from '../src/core/types';

const G = globalThis as { __NO_FLOOR_EDGE?: boolean };
afterEach(() => { delete G.__NO_FLOOR_EDGE; });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const fill = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const line = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.12, dashed: false, source: 'stroke' });
const T = 53;
/** 7,000 × 6,000 の車庫。上の壁の芯まで床の色が塗られ、そのすぐ上に床の見切り線が通る */
const segs = (): Seg[] => [
  ...[rect(-T, -T, 7000 + T, T), rect(-T, 6000 - T, 7000 + T, 6000 + T), rect(-T, T, T, 6000 - T), rect(7000 - T, T, 7000 + T, 6000 - T)].flatMap((w) => fill(w, '#969696')),
  ...fill(rect(0, 0, 7000, 6000), '#ffff80'),
  line(100, -9, 6900, -9),
];
const top = () => {
  const r = detectWalls(segs(), []);
  const g = r.groups.findIndex((q) => Math.abs(q.u.x) > 0.9);
  return r.pieces.filter((p) => p.g === g && Math.abs(p.o) < 20).reduce((s, p) => s + p.t1 - p.t0, 0);
};
describe('壁の中を通る床の塗りの縁', () => {
  it('床の縁と見切り線の 2 本が通っていても、両面の塗りが続く壁は壁のまま', () => {
    expect(top()).toBeGreaterThan(6900);
    G.__NO_FLOOR_EDGE = true;
    expect(top()).toBeLessThan(1500);
  });
});
