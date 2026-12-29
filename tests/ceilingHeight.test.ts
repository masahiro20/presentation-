import { describe, expect, it } from 'vitest';
import { flFromCh, highCeilingBasis, roomCh, setRoomCh } from '../src/core/ceilingHeight';
import type { Room, RoomType } from '../src/core/types';

const room = (type: RoomType, name: string, p: Partial<Room> = {}): Room => ({ id: 'r', name, type, polygon: [], area: 4, labelPos: { x: 0, y: 0 }, ...p }) as Room;
const f = { ceilingHeight: 2500 };

describe('天井高は、図面の CH と同じ「その部屋の床から」で見せる・入れる', () => {
  it('玄関（FL-150）: 天井が FL+2500 なら CH2650。2650 と打てば同じ天井に戻る', () => {
    const r = room('entrance', '玄関', { floorOffset: -150, ceilingHeight: 2500 });
    expect(roomCh(f, r)).toBe(2650);
    expect(flFromCh(r, 2650)).toBe(2500);
    setRoomCh({ ceilingHeight: 2400 }, r, 2650);
    expect(r.ceilingHeight).toBe(2500);
  });
  it('階の天井と同じ高さになる CH は、個別の高さを持たない', () => {
    const r = room('entrance', '玄関', { floorOffset: -150, ceilingHeight: 2300 });
    setRoomCh(f, r, 2650);
    expect(r.ceilingHeight).toBeUndefined();
  });
  it('段差の無い部屋は、そのままの値', () => {
    expect(roomCh(f, room('ldk', 'LDK', { ceilingHeight: 2700 }))).toBe(2700);
  });
  it('高天井に数えるのは、FL からも床からも 2500 を超える部屋だけ（玄関の段差・小上がりは数えない）', () => {
    expect(highCeilingBasis(f, room('entrance', '玄関', { floorOffset: -150 }))).toBe(2500);
    expect(highCeilingBasis(f, room('japanese', '小上がり', { floorOffset: 350, ceilingHeight: 2600 }))).toBe(2250);
    expect(highCeilingBasis(f, room('ldk', 'LDK', { ceilingHeight: 3500 }))).toBe(3500);
  });
});
