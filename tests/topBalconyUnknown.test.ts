// 最上階の「バルコニー」の上に屋根が掛かるか（インナーバルコニーか）は平面図だけでは決まらない → 未確定の項目として確かめてもらう
import { afterEach, describe, expect, it } from 'vitest';
import { unknownsOf } from '../src/core/readiness';
import { isOpenSkyBalcony } from '../src/core/balcony';
import type { BuildingModel, Floor, Room, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
let seq = 0;
const room = (name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({ id: `r${seq++}`, name, type, polygon: rect(x0, y0, x1, y1), labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, area: ((x1 - x0) * (y1 - y0)) / 1e6 });
const floor = (level: number, rooms: Room[]): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, outline: [rect(0, 0, 8000, 6000)], rooms, walls: [], openings: [], stairs: [] });
/** 3 階建て。3 階（最上階）の角に 2 × 2 m の屋外の床（名前は name）。2 階にも同じ位置にバルコニー */
const house = (name: string, top = 3): BuildingModel => {
  const floors = [1, 2, 3].slice(0, top).map((lv) => floor(lv, lv === 1 ? [room('LDK', 'ldk', 0, 0, 8000, 6000)] : [room('洋室', 'bedroom', 0, 0, 6000, 6000), room(lv === top ? name : 'バルコニー', 'balcony', 6000, 0, 8000, 2000)]));
  return { name: 't', floors, northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } };
};
const item = (m: BuildingModel) => unknownsOf(m).find((u) => u.key === 'topBalcony');

afterEach(() => {
  delete (globalThis as { __NO_TOP_BALCONY_UNKNOWN?: boolean }).__NO_TOP_BALCONY_UNKNOWN;
});

describe('最上階のバルコニーの上（屋根の有無）', () => {
  it('室名「バルコニー」だけでは決まらない: 屋根の下として立ち上げ、未確定の項目に出す（最上階のものだけ）', () => {
    const m = house('バルコニー');
    expect(isOpenSkyBalcony(m.floors, 2, m.floors[2].rooms[1])).toBe(false);
    const u = item(m)!;
    expect(u).toBeTruthy();
    expect(u.value).toContain('3階 バルコニー 4.0㎡');
    expect(u.value).not.toContain('2階');
    expect(u.impact).toBe('high');
    expect(u.howToFix).toContain('ルーフバルコニー');
  });
  it('室名で決まっているもの（インナーバルコニー・ルーフバルコニー・屋上）は出さない', () => {
    for (const name of ['インナーバルコニー', 'ルーフバルコニー', '屋上テラス']) expect(item(house(name)), name).toBeUndefined();
  });
  it('最上階にバルコニーが無い家・平屋は出さない', () => {
    const m = house('バルコニー');
    m.floors[2].rooms.pop();
    expect(item(m)).toBeUndefined();
    expect(item(house('バルコニー', 1))).toBeUndefined();
  });
  it('決まりを切ると出ない（直す前）', () => {
    (globalThis as { __NO_TOP_BALCONY_UNKNOWN?: boolean }).__NO_TOP_BALCONY_UNKNOWN = true;
    expect(item(house('バルコニー'))).toBeUndefined();
  });
});
