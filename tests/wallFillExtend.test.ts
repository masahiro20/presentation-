// 破断線で面の線が途切れた壁を、壁の色の塗りが続く所まで伸ばす（wallFillExtend.ts）。
// トイレと階段室の間の壁: 階段の破断線（斜めのジグザグ）が壁の片面に重なり、壁が北半分（455）しか読めず、便器の横が階段室へ抜けていた
import { afterEach, describe, expect, it } from 'vitest';
import { extendWallsAlongFills, type ExtendableWall } from '../src/parser/wallFillExtend';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
/** x = 1,418 の縦の壁（y = 93〜781 まで読めた）。壁の中心線に沿う軸 u = (0,1)、n = (1,0) */
const wall = (t1 = 781): ExtendableWall => ({ a: P(1418, 93), b: P(1418, t1), u: P(0, 1), n: P(1, 0), d: 106, t0: 93, t1, o: 1418, joinedA: true, joinedB: false });
/** 壁の塗り: 東の面は 1,056 まで、西の面は 781 で破断線に沿って斜めに切れる */
const fill = { polygon: [P(1471, 1056), P(1471, 146), P(1365, 146), P(1365, 781), P(1412, 1003)], color: '#000000' };
/** 黒を壁の色と見なせるだけの、ほかの壁の塗り（壁の面に沿う） */
const others = (ws: ExtendableWall[]) => ws.map((w) => ({ polygon: [P(w.a.x - 53, w.a.y), P(w.a.x + 53, w.a.y), P(w.b.x + 53, w.b.y), P(w.b.x - 53, w.b.y)], color: '#000000' }));
const frame: ExtendableWall[] = [0, 1, 2, 3, 4].map((k) => ({ a: P(3000 + k * 900, 0), b: P(3000 + k * 900, 3000), u: P(0, 1), n: P(1, 0), d: 106, t0: 0, t1: 3000, o: 3000 + k * 900, joinedA: true, joinedB: true }));

afterEach(() => {
  delete (globalThis as { __NO_WALL_FILL_EXTEND?: boolean }).__NO_WALL_FILL_EXTEND;
});

describe('壁の色の塗りに沿って壁の端を伸ばす', () => {
  it('破断線で切れた壁を、塗りの続く所（約 1,000）まで伸ばす', () => {
    const w = wall();
    const n = extendWallsAlongFills([w, ...frame], [fill, ...others(frame)], new Set());
    expect(n).toBe(1);
    expect(w.t1).toBeGreaterThan(990);
    expect(w.t1).toBeLessThan(1060);
    expect(w.b.y).toBeCloseTo(w.t1);
  });
  it('つながっている端・塗りの外の端は伸ばさない。白抜き（開口）に入ったら止める', () => {
    const w = { ...wall(), joinedB: true };
    expect(extendWallsAlongFills([w, ...frame], [fill, ...others(frame)], new Set())).toBe(0);
    const w2 = wall();
    const mask = [P(1300, 850), P(1500, 850), P(1500, 1100), P(1300, 1100)];
    extendWallsAlongFills([w2, ...frame], [fill, ...others(frame)], new Set(), [mask]);
    expect(w2.t1).toBeLessThan(860);
  });
  it('黒の塗りが壁に沿っていない図面（家具・記号の黒）は、黒を壁の色にしない', () => {
    const w = wall();
    const furniture = [0, 1, 2, 3, 4, 5].map((k) => ({ polygon: [P(10000 + k * 500, 10000), P(10200 + k * 500, 10000), P(10200 + k * 500, 10200)], color: '#000000' }));
    expect(extendWallsAlongFills([w, ...frame], [fill, ...furniture], new Set())).toBe(0);
  });
  it('切り替え（__NO_WALL_FILL_EXTEND）で元の動き', () => {
    (globalThis as { __NO_WALL_FILL_EXTEND?: boolean }).__NO_WALL_FILL_EXTEND = true;
    const w = wall();
    expect(extendWallsAlongFills([w, ...frame], [fill, ...others(frame)], new Set())).toBe(0);
    expect(w.t1).toBe(781);
  });
});

describe('曲がった壁の帯には伸ばさない', () => {
  it('頂点の多い塗り（円弧の壁の帯）の中へは伸ばさない', () => {
    // x = 1,820 の壁の端（y = 4,096）から、半径 525 の 1/4 円の帯が続く
    const arc: Vec2[] = [];
    for (let k = 0; k <= 10; k++) {
      const a = (Math.PI / 2) * (k / 10);
      arc.push(P(1820 + 525 - (525 + 65) * Math.cos(a), 4096 + (525 + 65) * Math.sin(a)));
    }
    for (let k = 10; k >= 0; k--) {
      const a = (Math.PI / 2) * (k / 10);
      arc.push(P(1820 + 525 - (525 - 65) * Math.cos(a), 4096 + (525 - 65) * Math.sin(a)));
    }
    const band = { polygon: [P(1755, 3185), P(1885, 3185), ...arc.slice(11).reverse().slice(0, 0), P(1885, 4096), ...arc.slice(11), ...arc.slice(0, 11).reverse(), P(1755, 4096)], color: '#000000' };
    const w: ExtendableWall = { a: P(1820, 3185), b: P(1820, 4096), u: P(0, 1), n: P(1, 0), d: 130, t0: 3185, t1: 4096, o: 1820, joinedA: true, joinedB: false };
    expect(extendWallsAlongFills([w, ...frame], [band, ...others(frame)], new Set())).toBe(0);
    expect(w.t1).toBe(4096);
  });
});
