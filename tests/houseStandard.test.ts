import { afterEach, describe, expect, it } from 'vitest';
import { defaultFloor1, defaultStorey, eavesFromPlanRoofs, windowsByHouseStandard, withoutParking } from '../src/parser/houseStandard';
import type { DashLine } from '../src/parser/eaveLines';
import type { Floor, Opening, RoofPatch, Room, Vec2, Wall } from '../src/core/types';

const G = globalThis as { __READ?: Record<string, boolean> };
const off = (...k: string[]) => { G.__READ = Object.fromEntries(k.map((x) => [x, false])); };
const on = (...k: string[]) => { G.__READ = Object.fromEntries(k.map((x) => [x, true])); };
afterEach(() => { delete G.__READ; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x: number, y: number, w: number, h: number) => [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 150, exterior: true }) as Wall;
const win = (id: string, t0: number, t1: number, more: Partial<Opening> = {}): Opening => ({ id, wallId: 'w1', kind: 'window', t0, t1, sill: 1700, height: 700, windowStyle: 'high', ...more }) as Opening;
const floor = (level: number, w: number, h: number, openings: Opening[] = [], type: Room['type'] = 'ldk'): Floor =>
  ({ level, elevation: level === 1 ? 500 : 3400, height: 2900, ceilingHeight: 2400, walls: [wall('w1', P(0, 0), P(w, 0))], openings, rooms: [{ id: 'r', name: 'x', type, polygon: rect(0, 0, w, h), area: (w * h) / 1e6 } as Room], stairs: [], outline: [rect(0, 0, w, h)] }) as unknown as Floor;

describe('高さの標準', () => {
  it('切なら 500・2,900、入なら 620・3,000', () => {
    expect([defaultFloor1(), defaultStorey()]).toEqual([500, 2900]);
    on('houseHeights');
    expect([defaultFloor1(), defaultStorey()]).toEqual([620, 3000]);
  });
});

describe('窓の高さ', () => {
  const marks = [win('a', 500, 2200, { sash: 'awning', windowStyle: 'koshi', sill: 900, height: 1100 }), win('b', 2600, 4300, { sash: 'awning' })];
  it('切なら何も変えない', () => {
    off('windowBySymbol', 'slimHighWindow');
    const f = floor(1, 9000, 6000, [...marks.map((o) => ({ ...o })), win('c', 5000, 7000)]);
    const before = JSON.stringify(f);
    expect(windowsByHouseStandard([f])).toEqual([]);
    expect(JSON.stringify(f)).toBe(before);
  });
  it('三角のある横長 = 高さ 500 の高窓、1 階の三角の無い大きな窓 = 床まで', () => {
    on('windowBySymbol', 'slimHighWindow');
    const f = floor(1, 9000, 6000, [...marks.map((o) => ({ ...o })), win('c', 5000, 7000)]);
    windowsByHouseStandard([f]);
    expect(f.openings.map((o) => [o.windowStyle, o.height])).toEqual([['high', 500], ['high', 500], ['hakidashi', 2200]]);
  });
  it('高さの分かっている窓・幅の狭い窓・水まわりの窓は変えない', () => {
    on('windowBySymbol', 'slimHighWindow');
    const f = floor(1, 9000, 6000, [...marks.map((o) => ({ ...o, heightFrom: 'note' as const })), win('c', 5000, 5700)]);
    const wet = floor(1, 9000, 6000, [win('d', 5000, 7000)], 'bath');
    const before = JSON.stringify([f, wet]);
    windowsByHouseStandard([f, wet]);
    expect(JSON.stringify([f, wet])).toBe(before);
  });
});

describe('軒の出', () => {
  const model = (over: number, more: RoofPatch[] = []) => ({
    floors: [floor(1, 10000, 8000), floor(2, 6000, 5000)],
    roofPatches: [{ id: 'P1-1', level: 1, at: P(9000, 7000), loop: rect(-over, -over, 10000 + over * 2, 8000 + over * 2), source: 'plan' } as RoofPatch, ...more],
  });
  it('下の屋根が深く出ている家だけ、最上階にも軒を付ける', () => {
    on('eavesFromPlan');
    const deep = model(1000);
    expect(eavesFromPlanRoofs(deep)).toHaveLength(1);
    expect(deep.roofPatches[1]).toMatchObject({ level: 2, eavesBy: { n: 1000, s: 1000, e: 1000, w: 1000 } });
    const box = model(100);
    expect(eavesFromPlanRoofs(box)).toEqual([]);
    expect(box.roofPatches).toHaveLength(1);
  });
  it('最上階の屋根が図面から読めているとき・切のときは足さない', () => {
    const m = model(1000);
    expect(eavesFromPlanRoofs(m)).toEqual([]);
    on('eavesFromPlan');
    expect(eavesFromPlanRoofs(model(1000, [{ id: 'R2-1', level: 2, at: P(3000, 2000), source: 'elevation' } as RoofPatch]))).toEqual([]);
  });
});

describe('駐車枠の線', () => {
  const h = (c: number, lo: number, hi: number): DashLine => ({ axis: 'h', c, lo, hi });
  const v = (c: number, lo: number, hi: number): DashLine => ({ axis: 'v', c, lo, hi });
  // 2 台分が縦に並び、左右の線は通し。中に車の輪郭
  const cars = [h(0, 0, 5000), h(2500, 0, 5000), h(5000, 0, 5000), v(0, 0, 5000), v(5000, 0, 5000), h(400, 1700, 3300), h(2100, 1700, 3300)];
  const eave = h(-3000, 0, 9000);
  it('枠と中の車の線を外し、軒先の線は残す', () => {
    on('parkingNotEaves');
    expect(withoutParking([...cars, eave])).toEqual([eave]);
  });
  it('片側しか線の無い範囲（ポーチの屋根）は外さない・切なら何もしない', () => {
    off('parkingNotEaves');
    expect(withoutParking(cars)).toHaveLength(cars.length);
    on('parkingNotEaves');
    const porch = [h(0, 0, 5000), h(2500, 0, 5000), v(0, 0, 2500)];
    expect(withoutParking(porch)).toEqual(porch);
  });
});
