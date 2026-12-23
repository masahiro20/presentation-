import { afterEach, expect, it } from 'vitest';
import type { Floor, Room, Wall } from '../src/core/types';
import { wallCeilingMm } from '../src/scene/building';

// 隣の部屋の天井だけを下げたとき、境の壁は高い側の天井まで立てる
const g = globalThis as { __NO_WALL_HIGH_SIDE?: boolean };
afterEach(() => { delete g.__NO_WALL_HIGH_SIDE; });
const room = (id: string, x0: number, x1: number, y0: number, y1: number, ceilingHeight?: number) =>
  ({ id, name: id, type: 'other', polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], ceilingHeight }) as unknown as Room;
const wall = { id: 'w', a: { x: 0, y: 2000 }, b: { x: 6000, y: 2000 }, thickness: 120 } as Wall;
const floor = (rooms: Room[]) => ({ level: 1, ceilingHeight: 2400, rooms, walls: [wall] }) as unknown as Floor;

it('片側だけ天井を下げた壁は、下げていない側の高さのまま', () => {
  const f = floor([room('a', 0, 6000, 0, 2000, 2200), room('b', 0, 6000, 2000, 4000)]);
  expect(wallCeilingMm(f, wall)).toBe(2400);
  g.__NO_WALL_HIGH_SIDE = true;
  expect(wallCeilingMm(f, wall)).toBe(2200);
});
it('真ん中ではない所で接する高い部屋も数える', () => {
  const f = floor([room('a', 0, 6000, 0, 2000, 2200), room('b', 0, 4500, 2000, 4000, 2200), room('c', 4500, 6000, 2000, 4000)]);
  expect(wallCeilingMm(f, wall)).toBe(2400);
});
it('両側とも下げた壁は、下げた高さ', () => {
  expect(wallCeilingMm(floor([room('a', 0, 6000, 0, 2000, 2200), room('b', 0, 6000, 2000, 4000, 2200)]), wall)).toBe(2200);
});
