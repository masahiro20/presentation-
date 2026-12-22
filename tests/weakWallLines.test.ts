// 弱い壁の「線の無い区間」（weakWallLines.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { cutWeakSpans, lineCoverAlong, linelessSpans } from '../src/parser/weakWallLines';
import type { NameCrossWall } from '../src/parser/nameCrossWalls';

const P = (x: number, y: number) => ({ x, y });
/** x 軸に沿った弱い壁（y = 1,000、x = 0〜4,000、厚み 100） */
const wall = (openings: { t0: number; t1: number }[] = []): NameCrossWall => ({ a: P(0, 1000), b: P(4000, 1000), u: P(1, 0), n: P(0, 1), d: 100, t0: 0, t1: 4000, o: 1000, openings, joinedA: false, joinedB: false, weak: true });
afterEach(() => {
  delete (globalThis as Record<string, unknown>).__NO_WEAK_WALL_LINES;
});

describe('弱い壁の線の無い区間', () => {
  // 階段の縁の線は x = 0〜1,800 まで。その先（ホール）には何も描かれていない
  const segs = [{ a: P(0, 1010), b: P(900, 1010) }, { a: P(1000, 1010), b: P(1800, 1010) }, { a: P(2500, 0), b: P(2500, 3000) }, { a: P(0, 1400), b: P(4000, 1400) }];
  it('帯の中の平行な線のある区間（短い切れ目はつなぐ・直交する線と帯の外の線は数えない）', () => {
    expect(lineCoverAlong(wall(), segs)).toEqual([[0, 1800]]);
  });
  it('線が 600mm 以上続けて無い区間を返す', () => {
    expect(linelessSpans(wall(), segs)).toEqual([[1800, 4000]]);
    // 全長に線があれば無し
    expect(linelessSpans(wall(), [{ a: P(0, 990), b: P(4000, 990) }])).toEqual([]);
  });
  it('切り替え（__NO_WEAK_WALL_LINES）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_WEAK_WALL_LINES = true;
    expect(linelessSpans(wall(), segs)).toEqual([]);
  });
});

describe('線の無い区間を壁から切り取る', () => {
  it('残りの壁に、元の開口の物をそのまま使う（印の無い開口の覚えが物で引かれているため）', () => {
    const op = { t0: 100, t1: 3900 };
    const w = wall([op]);
    const walls = [w];
    cutWeakSpans(walls, w, [[1800, 4000]]);
    expect(walls.length).toBe(1);
    expect(walls[0].t0).toBe(0);
    expect(walls[0].t1).toBe(1800);
    expect(walls[0].openings[0]).toBe(op);
    expect(op.t1).toBe(1800);
  });
  it('真ん中を切ると 2 枚になり、開口は残りごとに切り詰める', () => {
    const op = { t0: 100, t1: 3900 };
    const w = wall([op]);
    const walls = [w];
    cutWeakSpans(walls, w, [[1500, 2500]]);
    expect(walls.map((x) => [x.t0, x.t1])).toEqual([[0, 1500], [2500, 4000]]);
    expect(walls[0].openings[0]).toBe(op);
    expect(walls[1].openings[0]).not.toBe(op);
    expect(walls[1].openings[0].t0).toBe(2500);
  });
});

import { PATTERN_CROSS_MIN, patternCrossings } from '../src/parser/weakWallLines';
describe('床の目地が横切る「印の無い弱い開口」', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__NO_FLOOR_PATTERN_CROSS;
  });
  // タイルの升目（300 角）: 壁（y = 1,000）と直交する線が、壁の両側へ続いている
  const tiles = Array.from({ length: 10 }, (_, i) => ({ a: P(300 + i * 300, 0), b: P(300 + i * 300, 3000) }));
  it('壁と直交して両側へ 300mm 以上続く線を数える（目地は 4 本以上）', () => {
    expect(patternCrossings(wall(), 0, 4000, tiles)).toBe(10);
    expect(patternCrossings(wall(), 0, 4000, tiles)).toBeGreaterThanOrEqual(PATTERN_CROSS_MIN);
    // 区間の外の線は数えない
    expect(patternCrossings(wall(), 0, 1000, tiles)).toBe(3);
  });
  it('壁で止まる線（片側だけの棚・家具の線）・壁と平行な線は数えない', () => {
    const oneSide = tiles.map((s) => ({ a: P(s.a.x, 1000), b: P(s.a.x, 3000) }));
    expect(patternCrossings(wall(), 0, 4000, oneSide)).toBe(0);
    expect(patternCrossings(wall(), 0, 4000, [{ a: P(0, 1010), b: P(4000, 1010) }])).toBe(0);
  });
  it('切り替え（__NO_FLOOR_PATTERN_CROSS）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_FLOOR_PATTERN_CROSS = true;
    expect(patternCrossings(wall(), 0, 4000, tiles)).toBe(0);
  });
});
