import { afterEach, describe, expect, it } from 'vitest';
import { floorAreaOf, floorAreaSummary, isLoftFloor } from '../src/core/floorArea';
import { takeoff } from '../src/estimate/areas';
import { areaBasis } from '../src/estimate/basis';
import type { BuildingModel, Floor, Room, RoomType } from '../src/core/types';

// 合成の家だけで確かめる（お客様の図面は使わない）
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const room = (id: string, name: string, type: RoomType, polygon: { x: number; y: number }[]): Room => {
  const [a, , c] = polygon;
  return { id, name, type, polygon, area: ((c.x - a.x) * (c.y - a.y)) / 1e6 } as unknown as Room;
};
const floor = (level: number, rooms: Room[]): Floor =>
  ({ level, name: `${level}階`, height: 2900, ceilingHeight: 2500, walls: [], openings: [], outline: [rect(0, 0, 10000, 6000)], rooms, furniture: [], stairs: [] }) as unknown as Floor;
const f1 = floor(1, [room('l', 'LDK', 'ldk', rect(0, 0, 10000, 6000))]);
const loft2 = () => floor(2, [room('r', 'ロフト', 'storage', rect(0, 0, 4000, 3000)), room('d', 'DS', 'other', rect(0, 3000, 4000, 6000)), room('v', '吹抜', 'void', rect(4000, 0, 10000, 6000))]);
const house = (f2: Floor) => ({ floors: [f1, f2], northAngleDeg: 0 }) as unknown as BuildingModel;
const opts = { grade: 'P' as const, eavesMm: 450, pitch: 2, roofType: 'shed' as const };
const g = globalThis as { __NO_LOFT_FLOOR?: boolean };
afterEach(() => { delete g.__NO_LOFT_FLOOR; });

describe('ロフトだけの階は延床に入れず、半分にして施工面積に入れる', () => {
  it('延床は 1 階だけ。ロフトの半分と吹抜が施工面積に入る（使えない空間は数えない）', () => {
    const m = house(loft2());
    expect(floorAreaOf(m.floors[1], m.floors)).toBe(0);
    expect(floorAreaSummary(m).total).toBeCloseTo(60, 1);
    const a = takeoff(m, opts);
    expect(a.floor2).toBe(0);
    expect(a.totalArea).toBeCloseTo(60, 1);
    expect(a.loftArea).toBeCloseTo(6, 2);
    expect(a.constArea).toBeCloseTo(60 + a.extraArea + 6 + 36, 1);
    expect(areaBasis(m, opts).floors[1].floorArea).toBe(a.floor2);
  });
  it('寝室のある階に「ロフト」と書いてあっても外さない（部屋の上のロフトの印のことがある）', () => {
    const f2 = floor(2, [room('r', 'ロフト', 'storage', rect(0, 0, 4000, 6000)), room('b', '寝室', 'bedroom', rect(4000, 0, 10000, 6000))]);
    expect(isLoftFloor(f2, [f1, f2])).toBe(false);
    expect(takeoff(house(f2), opts).loftArea).toBe(0);
    // 平屋の 1 階に書かれた「ロフト」も同じ
    const one = floor(1, [room('r', 'ロフト', 'storage', rect(0, 0, 10000, 6000))]);
    expect(isLoftFloor(one, [one])).toBe(false);
  });
  it('ロフトと書いていない収納だけの階は外さない。切り替えで前の数え方に戻る', () => {
    const s2 = floor(2, [room('r', '収納', 'storage', rect(0, 0, 10000, 6000))]);
    expect(isLoftFloor(s2, [f1, s2])).toBe(false);
    g.__NO_LOFT_FLOOR = true;
    expect(takeoff(house(loft2()), opts).floor2).toBeCloseTo(24, 1);
  });
});
