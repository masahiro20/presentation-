// 框・敷居の帯の上に読まれた「引戸」は、帯の区間だけの建具なしの開口（作り物の形）
import { describe, expect, it } from 'vitest';
import { longestSpan, sillBandSpan } from '../src/parser/sillBand';

const w = { a: { x: 1000, y: 2000 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, d: 106 };
const band = (x0: number, x1: number, y = 2000, h = 100) => [{ x: x0, y: y - h / 2 }, { x: x1, y: y - h / 2 }, { x: x1, y: y + h / 2 }, { x: x0, y: y + h / 2 }];
describe('框の帯の上の開口', () => {
  it('帯が開口の 6 割以上なら、帯の区間だけを返す（帯の外は壁のまま）', () => {
    expect(sillBandSpan(w, 0, 4500, [band(2400, 5500)])).toEqual([1400, 4500]);
  });
  it('残りが 300mm に満たなければ端まで。帯が短い・壁の帯から外れているときは null', () => {
    expect(sillBandSpan(w, 0, 3000, [band(1200, 4000)])).toEqual([0, 3000]);
    expect(sillBandSpan(w, 0, 4500, [band(1000, 2500)])).toBeNull();
    expect(sillBandSpan(w, 0, 3000, [band(1000, 4000, 2100)])).toBeNull();
    expect(sillBandSpan(w, 0, 3000, [])).toBeNull();
  });
  it('個室に面した区間を除いた、いちばん長い所', () => {
    expect(longestSpan(1400, 4500, (t) => t > 2250)).toEqual([2250, 4500]);
    expect(longestSpan(0, 1000, () => true)).toEqual([0, 1000]);
    const none = longestSpan(0, 1000, () => false);
    expect(none[1] - none[0]).toBe(0);
  });
});
