// 外壁かどうかを壁の区間ごとに決める（exposureSplit.ts）。
// x = 8,645 の長い壁（y = 3,640〜13,500）: 北の 3,640 は LDK とホール・土間収納の間（内壁）、南の 6,140 は車庫と屋外の間（外壁）。
// 壁全体が外壁になり、内壁の区間まで厚み 160・外壁の建具になっていた
import { afterEach, describe, expect, it } from 'vitest';
import { splitWallsByExposure, type SideKind, type SplittableWall } from '../src/parser/exposureSplit';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
/** 縦の壁（u = (0,1)、n = (1,0)、o = x） */
const vwall = (x: number, y0: number, y1: number, ops: { t0: number; t1: number }[] = []): SplittableWall => ({ a: P(x, y0), b: P(x, y1), u: P(0, 1), n: P(1, 0), d: 130, t0: y0, t1: y1, o: x, openings: ops, joinedA: true, joinedB: true });
/** 横の壁（u = (1,0)、n = (0,1)、o = y） */
const hwall = (y: number, x0: number, x1: number): SplittableWall => ({ a: P(x0, y), b: P(x1, y), u: P(1, 0), n: P(0, 1), d: 130, t0: x0, t1: x1, o: y, openings: [], joinedA: true, joinedB: true });
/** 屋外: x > 8,645 かつ y > 7,280（車庫の東の外）。ほかは部屋の中 */
const outsideAt = (p: Vec2): SideKind => (p.x > 8645 && p.y > 7280 ? 'out' : 'room');

afterEach(() => {
  delete (globalThis as { __NO_EXPOSURE_SPLIT?: boolean }).__NO_EXPOSURE_SPLIT;
  delete (globalThis as { __NO_EXPOSURE_SIDE_SPLIT?: boolean }).__NO_EXPOSURE_SIDE_SPLIT;
});

describe('屋外に面する所と面しない所で壁を分ける', () => {
  it('直交する壁（y = 7,280）の芯で 2 本に分け、引戸は中心のある側に入る', () => {
    const door = { t0: 4500, t1: 5300 };
    const walls = [vwall(8645, 3640, 13500, [door]), hwall(7280, 0, 8645)];
    expect(splitWallsByExposure(walls, outsideAt, (w) => w.d / 2 + 60)).toBe(1);
    const parts = walls.filter((w) => w.o === 8645 && w.u.y === 1);
    expect(parts.map((w) => [w.t0, w.t1])).toEqual([[3640, 7280], [7280, 13500]]);
    expect(parts[0].openings).toEqual([door]);
    expect(parts[1].openings).toEqual([]);
    expect(parts[0].joinedB && parts[1].joinedA).toBe(true);
  });
  it('直交する壁が無い所では分けない', () => {
    const walls = [vwall(8645, 3640, 13500)];
    expect(splitWallsByExposure(walls, outsideAt, (w) => w.d / 2 + 60)).toBe(0);
    expect(walls).toHaveLength(1);
  });
  it('腰壁・手すり壁は分けない。全長が屋外に面する壁も分けない', () => {
    const low = { ...vwall(8645, 3640, 13500), topMm: 1100 };
    expect(splitWallsByExposure([low, hwall(7280, 0, 8645)], outsideAt, (w) => w.d / 2 + 60)).toBe(0);
    expect(splitWallsByExposure([vwall(8645, 7400, 13500), hwall(7280, 0, 8645)], outsideAt, (w) => w.d / 2 + 60)).toBe(0);
  });
  it('外側が屋外とも部屋とも言えない所（外の段・線の上）は、屋外に面しない区間に数えない', () => {
    // 西の外壁 x = 0: 外側は屋外だが、y 3,600〜5,400 は外の土間の線の上（other）
    const side = (p: Vec2): SideKind => (p.x < 0 ? (p.y > 3600 && p.y < 5400 ? 'other' : 'out') : 'room');
    const walls = [vwall(0, 0, 9555), hwall(3640, 0, 2275), hwall(5460, 0, 3705)];
    expect(splitWallsByExposure(walls, side, (w) => w.d / 2 + 60)).toBe(0);
  });
  it('切り替え（__NO_EXPOSURE_SPLIT）で元の動き', () => {
    (globalThis as { __NO_EXPOSURE_SPLIT?: boolean }).__NO_EXPOSURE_SPLIT = true;
    const walls = [vwall(8645, 3640, 13500), hwall(7280, 0, 8645)];
    expect(splitWallsByExposure(walls, outsideAt, (w) => w.d / 2 + 60)).toBe(0);
  });
});

describe('屋外に面する側が入れ替わる所で壁を分ける', () => {
  // x = 7,280 の壁（y = 0〜14,500）: 北の 1,365 は西が屋外（東は土間）、y 4,095 から先は東が中庭（西は LDK）。
  // 間（1,365〜4,095）の西は、屋外とも部屋とも読めない（あとで階段に分ける区画）
  const side = (p: Vec2): SideKind => {
    if (p.x < 7280) return p.y < 1365 ? 'out' : p.y < 4095 ? 'other' : 'room';
    return p.y > 4095 ? 'out' : 'room';
  };
  const make = () => [vwall(7280, 0, 14500), hwall(1365, 0, 7280), hwall(4095, 7280, 12740)];
  it('屋外が西の区間と東の区間を分ける（1 本のままだと、外壁の仕上げの向きが片方の区間で裏返る）', () => {
    const walls = make();
    expect(splitWallsByExposure(walls, side, (w) => w.d / 2 + 60)).toBe(1);
    const parts = walls.filter((w) => w.o === 7280 && w.u.y === 1);
    expect(parts.length).toBe(2);
    expect(parts[0].t0).toBe(0);
    expect(parts[1].t1).toBe(14500);
    // 境は直交する壁の芯
    expect([1365, 4095]).toContain(parts[0].t1);
  });
  it('切り替え（__NO_EXPOSURE_SIDE_SPLIT）で元の動き: 全長が「屋外に面する」ので分けない', () => {
    (globalThis as { __NO_EXPOSURE_SIDE_SPLIT?: boolean }).__NO_EXPOSURE_SIDE_SPLIT = true;
    const walls = make();
    expect(splitWallsByExposure(walls, side, (w) => w.d / 2 + 60)).toBe(0);
  });
});
