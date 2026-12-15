// 踊り場で直角に曲がるかね折れ階段を、上下階の図の切れ端から 1 つの形にまとめる
// 提案図の形: 1 階の図は西から東へ昇り始める列（切断線まで）だけ、2 階の図は東の壁に沿って北へ上がり切る列だけが読める
import { describe, expect, it } from 'vitest';
import { joinCornerStairs, reconcileStairs } from '../src/parser/assemble';
import { stairFootprint, stairTreadDepth } from '../src/core/stairs';
import type { Floor, Stair, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const stair = (id: string, x0: number, y0: number, x1: number, y1: number, entry: Stair['entry'], goesUp: boolean): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'straight', entry, goesUp });
const floor = (level: number, stairs: Stair[], outline = rect(0, 0, 12285, 7735)): Floor =>
  ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs, outline: [outline] }) as unknown as Floor;

/** 階段室 x 10465〜12285・y 3185〜5915: 南の列を西から東へ → 南東の角の踊り場 → 東の列を北へ */
const house = () => [
  // 1 階の図: 切断線の手前だけ（3 段ぶん短い）
  floor(1, [stair('F1-S1', 10465, 5005, 11147, 5915, 'w', true)]),
  // 2 階の図: 東の列（降り口は北）
  floor(2, [stair('F2-S1', 11375, 3185, 12285, 5005, 'n', false)], rect(5005, 0, 12285, 5915)),
];

describe('かね折れ階段を上下階の図からまとめる', () => {
  it('下の階は「列 → 踊り場 → 列」の範囲のかね折れになる（昇り口は西、左へ曲がる）', () => {
    const floors = house();
    const warnings: string[] = [];
    joinCornerStairs(floors, warnings);
    const s1 = floors[0].stairs[0];
    expect(s1.kind).toBe('l');
    expect([s1.minX, s1.minY, s1.maxX, s1.maxY]).toEqual([10465, 3185, 12285, 5915]);
    expect(s1.entry).toBe('w');
    expect(s1.turn).toBe('left');
    expect(s1.flightWidth).toBe(910);
    expect(s1.goesUp).toBe(true);
    expect(warnings.some((w) => /かね折れ/.test(w))).toBe(true);
    // 占める範囲は L 字: 南の帯（列＋踊り場）と東の帯。北西の角は上の階の床が残る
    const fp = stairFootprint(s1);
    const inFp = (x: number, y: number) => fp.some((r) => x > r.minX && x < r.maxX && y > r.minY && y < r.maxY);
    expect(inFp(10900, 5460)).toBe(true);
    expect(inFp(11830, 5460)).toBe(true);
    expect(inFp(11830, 3600)).toBe(true);
    expect(inFp(10900, 3600)).toBe(false);
  });

  it('上の階は同じ範囲で、降り口（北）から降りていく向きに持つ', () => {
    const floors = house();
    joinCornerStairs(floors);
    const s2 = floors[1].stairs[0];
    expect(s2.kind).toBe('l');
    expect([s2.minX, s2.minY, s2.maxX, s2.maxY]).toEqual([10465, 3185, 12285, 5915]);
    expect(s2.entry).toBe('n');
    expect(s2.turn).toBe('right');
    expect(s2.goesUp).toBe(false);
    // 上下で同じ所を占める
    const key = (s: Stair) =>
      stairFootprint(s)
        .map((r) => [r.minX, r.minY, r.maxX, r.maxY].map(Math.round).join(','))
        .sort()
        .join(' ');
    expect(key(s2)).toBe(key(floors[0].stairs[0]));
  });

  it('13 段を割っても踏面が取れる（切れ端のままだと 682mm に 13 段で踏面 52mm だった）', () => {
    const floors = house();
    joinCornerStairs(floors);
    expect(stairTreadDepth(floors[0].stairs[0], 13)).toBeGreaterThanOrEqual(200);
  });

  it('reconcileStairs の中でまとまり、下の階に 2 本目の階段を補わない', () => {
    const floors = house();
    reconcileStairs(floors, []);
    expect(floors[0].stairs).toHaveLength(1);
    expect(floors[0].stairs[0].kind).toBe('l');
  });

  it('向きの組み合わせ: 東から入って右へ曲がる', () => {
    const floors = [floor(1, [stair('F1-S1', 2000, 1000, 2900, 1910, 'e', true)]), floor(2, [stair('F2-S1', 1090, 1910, 2000, 3730, 's', false)])];
    // 下の列は東 → 西（x 2900 → 2000）、升は x 1090〜2000・y 1000〜1910、上の列は升の南から南へ（降り口は南）
    joinCornerStairs(floors);
    const s1 = floors[0].stairs[0];
    expect(s1.kind).toBe('l');
    expect([s1.minX, s1.minY, s1.maxX, s1.maxY]).toEqual([1090, 1000, 2900, 3730]);
    // 西へ歩く人の右手は北。上の列は南 = 左
    expect(s1.turn).toBe('left');
    expect(floors[1].stairs[0].entry).toBe('s');
  });

  it('重なる直階段どうし・同じ向きの階段どうしはまとめない', () => {
    const same = [floor(1, [stair('F1-S1', 1000, 1000, 1910, 3730, 's', true)]), floor(2, [stair('F2-S1', 1000, 1000, 1910, 3730, 'n', false)])];
    joinCornerStairs(same);
    expect(same[0].stairs[0].kind).toBe('straight');
    // 直角でも、升をはさんでつながらない（離れた所の別の階段）
    const far = [floor(1, [stair('F1-S1', 1000, 5005, 1700, 5915, 'w', true)]), floor(2, [stair('F2-S1', 8000, 1000, 8910, 2820, 'n', false)])];
    joinCornerStairs(far);
    expect(far[0].stairs[0].kind).toBe('straight');
    expect(far[1].stairs[0].kind).toBe('straight');
  });
});
