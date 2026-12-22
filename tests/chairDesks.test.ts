// 椅子の前の、まだ読めていない台（チケット 32）: 浅いカウンター・小さな机（長方形の候補）、3 辺の線＋壁で描いた台。
// 形はすべて作り物（お客様の図面は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import { readChairDesks } from '../src/parser/chairDesks';
import type { LineSeg } from '../src/parser/lineSofas';
import type { FurnitureItem, Room } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.__NO_CHAIR_DESK;
});
const seg = (ax: number, ay: number, bx: number, by: number): LineSeg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const inwardOf = (it: FurnitureItem) => ({ x: -Math.sin((it.rot * Math.PI) / 180), y: Math.cos((it.rot * Math.PI) / 180) });

describe('椅子の付いた長方形', () => {
  const hall = room('h', 'ホール', 'hall', 0, 0, 3640, 2730);
  // 下の壁沿いの浅いカウンター 1,820 × 455 と、その上（部屋側）の椅子
  const counter = { cx: 1500, cy: 2440, w: 1820, h: 455, roomId: 'h' };
  const chair = { cx: 1900, cy: 2020, w: 570, h: 500, roomId: 'h' };

  it('浅いカウンター（奥行 455）＋ 椅子 → 造作のカウンター（図面の長さ・奥行、椅子の側が手前）', () => {
    const r = readChairDesks([], [hall], [counter, chair], [], 2);
    expect(r.items).toHaveLength(1);
    const c = r.items[0];
    expect(c).toMatchObject({ kind: 'builtin', variant: 'counter', w: 1.82, d: 0.46, seats: 1 });
    expect(c.y).toBeCloseTo(2440 + 455 / 2, -1);
    expect(inwardOf(c).y).toBeCloseTo(-1, 5);
  });
  it('規則を切ると読まない', () => {
    g.__NO_CHAIR_DESK = true;
    expect(readChairDesks([], [hall], [counter, chair], [], 2).items).toHaveLength(0);
  });
  it('椅子の無い長方形、もう読めている卓の席、便所の「椅子の形」は読まない', () => {
    expect(readChairDesks([], [hall], [counter], [], 2).items).toHaveLength(0);
    const desk: FurnitureItem = { id: 'pc2_1', kind: 'desk', x: 1500, y: 2670, rot: 180, roomId: 'h', w: 1.8 };
    expect(readChairDesks([], [hall], [counter, chair], [desk], 2).items).toHaveLength(0);
    // 台の中にある椅子大の四角（手洗いのボウル）は椅子ではない
    expect(readChairDesks([], [hall], [{ ...counter, h: 650 }, { ...chair, cx: 1000, cy: 2440, w: 450, h: 450 }], [], 2).items).toHaveLength(0);
    const wc = room('h', 'トイレ', 'toilet', 0, 0, 3640, 2730);
    expect(readChairDesks([], [wc], [counter, chair], [], 2).items).toHaveLength(0);
  });
});

describe('3 辺の線＋壁で描いた台', () => {
  // 上の壁（y=0）沿い: 左の袖 x=500、手前の線 y=600（x 500〜3,200）、右の袖 x=3,200。椅子は手前の線にかかっている
  const study = room('s', '趣味部屋', 'study', 0, 0, 4550, 2730);
  const segs = [seg(500, 0, 500, 600), seg(500, 600, 3200, 600), seg(3200, 600, 3200, 0)];
  const chair = { cx: 2000, cy: 640, w: 520, h: 570, roomId: 's' };

  it('手前の線に椅子 → 造作のカウンター（壁を背に、図面の長さ・奥行）', () => {
    const r = readChairDesks(segs, [study], [chair], [], 3);
    expect(r.items).toHaveLength(1);
    const c = r.items[0];
    expect(c).toMatchObject({ kind: 'builtin', variant: 'counter', w: 2.7, seats: 1 });
    expect(c.d).toBeCloseTo(0.6, 1);
    expect(c.x).toBe(1850);
    expect(c.y).toBeLessThan(60);
    expect(inwardOf(c).y).toBeCloseTo(1, 5);
  });
  it('袖の線が無い（ただの線）・壁に届かない台は読まない', () => {
    expect(readChairDesks([segs[1]], [study], [chair], [], 3).items).toHaveLength(0);
    const floating = [seg(500, 1000, 500, 1600), seg(500, 1600, 3200, 1600), seg(3200, 1600, 3200, 1000)];
    expect(readChairDesks(floating, [study], [{ ...chair, cy: 1640 }], [], 3).items).toHaveLength(0);
  });
});
