// 物入の前の面を、向かい合う柱から読む（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { restBeyondClosetFront } from '../src/parser/closetFront';
import { Grid, WALL } from '../src/parser/raster';

const G = globalThis as { __NO_CLOSET_FRONT?: boolean };
afterEach(() => { delete G.__NO_CLOSET_FRONT; });
/** 1,820 × 3,640 の区画。右端 455mm が「物入」、残りは廊下（部屋の戸が下の壁の左寄りにある） */
const make = () => {
  const g = Grid.around(0, 0, 1820, 3640, 20, 400);
  for (const [a, b, c, d] of [[0, 0, 1820, 0], [1820, 0, 1820, 3640], [1820, 3640, 0, 3640], [0, 3640, 0, 0]]) g.fillThickSegment({ x: a, y: b }, { x: c, y: d }, 106, WALL);
  g.floodOutside();
  const { labels } = g.labelComponents();
  const [x, y] = g.cellOf({ x: 600, y: 1800 });
  return { g, labels, l: labels[y * g.w + x] };
};
const posts = [{ x: 1365, y: 0 }, { x: 1365, y: 3640 }];
const door = { x: 700, y: 3500 };
describe('物入の前の面', () => {
  it('名前のある側が奥行 455mm の細長い所なら、柱の線の手前を分ける', () => {
    const { g, labels, l } = make();
    const rest = restBeyondClosetFront(g, labels, l, { x: 1600, y: 1500 }, posts, [door])!;
    expect((rest.length * 400) / 1e6).toBeCloseTo(1.31 * 3.53, 0);
    G.__NO_CLOSET_FRONT = true;
    expect(restBeyondClosetFront(g, labels, l, { x: 1600, y: 1500 }, posts, [door])).toBeNull();
  });
  it('手前に部屋の戸が無い・名前が手前にある・柱が向かい合わないときは分けない', () => {
    const { g, labels, l } = make();
    expect(restBeyondClosetFront(g, labels, l, { x: 1600, y: 1500 }, posts, [])).toBeNull();
    expect(restBeyondClosetFront(g, labels, l, { x: 600, y: 1500 }, posts, [door])).toBeNull();
    expect(restBeyondClosetFront(g, labels, l, { x: 1600, y: 1500 }, [posts[0]], [door])).toBeNull();
  });
});
