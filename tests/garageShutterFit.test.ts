// 車庫の出入口: 両脇に袖壁が読めている辺では、推定の壁とシャッターは袖壁の間だけ。扉の枚数は中央のレールで決める
import { describe, expect, it } from 'vitest';
import { ensureGarageShutters, fitGarageShutterWalls, hasCenterRail, wallFreeRuns } from '../src/parser/garageShutter';
import type { Opening, Room, Wall } from '../src/core/types';

const wall = (id: string, ax: number, ay: number, bx: number, by: number): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior: true });
const room = (poly: [number, number][]): Room => ({ id: 'G', name: '車庫', type: 'garage', polygon: poly.map(([x, y]) => ({ x, y })), area: 40, labelPos: { x: 3000, y: 3000 }, garageKind: 'builtin' });

/** 車庫 6,000 × 7,200。東の辺（x = 6000）が出入口で、北に 1,000・南に 800 の袖壁。出入口は y = 1000〜6400 */
const plan = () => {
  const g = room([[0, 0], [6000, 0], [6000, 7200], [0, 7200]]);
  const walls = [wall('W1', 0, 0, 6000, 0), wall('W2', 0, 0, 0, 7200), wall('W3', 0, 7200, 6000, 7200), wall('W4', 6000, 0, 6000, 1000), wall('W5', 6000, 6400, 6000, 7200)];
  return { g, walls };
};

describe('袖壁のある出入口', () => {
  it('壁の無い区間は、袖壁の間だけ', () => {
    const { walls } = plan();
    expect(wallFreeRuns({ x: 6000, y: 0 }, { x: 6000, y: 7200 }, walls)[0]).toEqual({ t0: 1000, t1: 6400 });
  });
  it('推定の壁は袖壁の間だけに足す（袖壁と重ならない）。図面の線が無ければ扉は幅から 1 枚', () => {
    const { g, walls } = plan();
    const openings: Opening[] = [];
    expect(ensureGarageShutters(walls, openings, [g], 1)).toBe(1);
    const gs = walls[5];
    expect([gs.a.y, gs.b.y].sort((p, q) => p - q)).toEqual([1000, 6400]);
    expect(openings).toHaveLength(1);
    expect(openings[0].t1 - openings[0].t0).toBe(5400 - 160);
  });
  it('切り替えで戻すと、辺いっぱいの壁（以前の読み方）', () => {
    const { g, walls } = plan();
    (globalThis as { __NO_GS_CLIP?: boolean }).__NO_GS_CLIP = true;
    try {
      ensureGarageShutters(walls, [], [g], 1);
    } finally {
      delete (globalThis as { __NO_GS_CLIP?: boolean }).__NO_GS_CLIP;
    }
    expect(Math.abs(walls[5].b.y - walls[5].a.y)).toBe(7200);
  });
  it('出入口の中ほどから車庫の中へ伸びる線（中央のレール）があれば扉は 2 枚、両脇のレールだけなら 1 枚', () => {
    const side = [
      { a: { x: 6000, y: 1100 }, b: { x: 2800, y: 1100 } },
      { a: { x: 6000, y: 6300 }, b: { x: 2800, y: 6300 } },
    ];
    const center = { a: { x: 2800, y: 3700 }, b: { x: 5980, y: 3700 } };
    expect(hasCenterRail({ x: 6000, y: 1000 }, { x: 6000, y: 6400 }, { x: -1, y: 0 }, side)).toBe(false);
    expect(hasCenterRail({ x: 6000, y: 1000 }, { x: 6000, y: 6400 }, { x: -1, y: 0 }, [...side, center])).toBe(true);
    // 外へ伸びる線・短い線は、レールではない
    expect(hasCenterRail({ x: 6000, y: 1000 }, { x: 6000, y: 6400 }, { x: -1, y: 0 }, [{ a: { x: 6000, y: 3700 }, b: { x: 9000, y: 3700 } }, { a: { x: 6000, y: 3700 }, b: { x: 5200, y: 3700 } }])).toBe(false);
    const a = plan();
    const one: Opening[] = [];
    ensureGarageShutters(a.walls, one, [a.g], 1, side);
    expect(one).toHaveLength(1);
    const b = plan();
    const two: Opening[] = [];
    ensureGarageShutters(b.walls, two, [b.g], 1, [...side, center]);
    expect(two).toHaveLength(2);
    expect(two[1].t0 - two[0].t1).toBe(400);
  });
  it('壁を格子へ寄せたあとに袖壁の端が動いても、推定の壁の端を合わせ直し、シャッターを同じ枚数で割り付け直す', () => {
    const { g, walls } = plan();
    const openings: Opening[] = [];
    ensureGarageShutters(walls, openings, [g], 1, [{ a: { x: 2800, y: 3700 }, b: { x: 5980, y: 3700 } }]);
    expect(openings).toHaveLength(2);
    // 袖壁が伸びた（北は 1000 → 1130、南は 6400 → 6240）
    walls[3].b.y = 1130;
    walls[4].a.y = 6240;
    expect(fitGarageShutterWalls({ walls, openings })).toBe(1);
    const gs = walls[5];
    expect([gs.a.y, gs.b.y].sort((p, q) => p - q)).toEqual([1130, 6240]);
    const L = 6240 - 1130;
    expect(openings[0].t0).toBe(80);
    expect(openings[1].t1).toBe(L - 80);
    // もう一度呼んでも動かない
    expect(fitGarageShutterWalls({ walls, openings })).toBe(0);
  });
});
