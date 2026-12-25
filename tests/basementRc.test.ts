import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingModel, Floor, Opening, ParseReport, Room, Vec2 } from '../src/core/types';
import { areaFieldsFor, midFloorSplit, takeoff, applyOverrides, type Areas } from '../src/estimate/areas';
import { areaBasis, basisTotalsMatch, roofBasis } from '../src/estimate/basis';
import { backfillVolume, deepVolume, digVolume, rcEdges, rcParts, rcVolume, shoreArea } from '../src/estimate/basementRc';
import { computeEstimate, newChoice } from '../src/estimate/calc';
import { estimateNotes, suggestOptions } from '../src/estimate/suggest';
import { basisSheets } from '../src/drawings/basis';

/** 地下（RC 造）・途中の高さの床・戸の仕上げの見積（記録 57 番） */
const G = globalThis as { __NO_RC_BASEMENT?: boolean };
afterEach(() => {
  delete G.__NO_RC_BASEMENT;
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const INFO = { project: '作り物の家 新築工事', drawing: '数量の根拠', date: '2026.12.25', designer: '' };
let seq = 0;
const room = (name: string, type: Room['type'], p: Vec2[], extra: Partial<Room> = {}): Room => ({ id: `r${seq++}`, name, type, polygon: p, labelPos: { x: (p[0].x + p[2].x) / 2, y: (p[0].y + p[2].y) / 2 }, area: Math.abs((p[2].x - p[0].x) * (p[2].y - p[0].y)) / 1e6, ...extra });
const wall = (id: string, a: Vec2, b: Vec2, exterior = true) => ({ id, a, b, thickness: 150, exterior });
const floor = (level: number, o: Vec2[], rooms: Room[]): Floor => ({ level, elevation: level < 1 ? -2500 : 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2500, outline: [o], rooms, walls: o.map((a, i) => wall(`F${level}-w${i}`, a, o[(i + 1) % 4])), openings: [], stairs: [] }) as Floor;
const OPTS = { grade: 'P' as const, eavesMm: 300, pitch: 0.5, roofType: 'shed' as const, solido: 'none' as const };

/** 地下 7.3 × 7.3（前面 y=0 に車の出入口）。1 階は地下の上 ＋ 右に 5m 張り出す木造。2 階は地下の上だけ */
function house(): BuildingModel {
  const b = floor(0, rect(0, 0, 7300, 7300), [room('車庫', 'garage', rect(0, 0, 7300, 5300), { garageKind: 'builtin' }), room('階段', 'stairs', rect(0, 5300, 7300, 7300))]);
  b.openings = [{ id: 'g', wallId: 'F0-w0', kind: 'shutter', t0: 900, t1: 6400, sill: 0, height: 2200 } as unknown as Opening];
  const f1 = floor(1, rect(0, 0, 12300, 7300), [room('LDK', 'ldk', rect(0, 0, 12300, 7300))]);
  const f2 = floor(2, rect(0, 0, 7300, 7300), [room('洋室', 'bedroom', rect(0, 0, 7300, 7300))]);
  return { name: 't', floors: [b, f1, f2], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } as ParseReport };
}
const lines = (a: Areas, grade: 'P' | 'S' = 'P') => Object.fromEntries(computeEstimate(a, newChoice(grade, a)).categories.flatMap((c) => c.lines.map((l) => [l.id, l])));

describe('社内の積算の計算メモの数量を、同じ式で再現する', () => {
  const memo = { rcArea: 7.3 * 7.3, rcInnerH: 2.5, rcWallLen: 7.3 + 7 + 7, rcFront: 7.3, rcStairs: 1, rcDeepLen: 30, rcDeepH: 2.8, rcShoreLen: 30, rcDigDepth: 4 };
  it('ガレージ 7,300 × 7,300・内法 2,500 の躯体 = 66.87㎥（部位ごとの値も）', () => {
    const p = rcParts(memo).map((x) => x.m3);
    [18.65, 15.99, 5.48 + 10.5, 6.25, 3, 7].forEach((v, i) => expect(p[i]).toBeCloseTo(v, 1));
    expect(rcVolume(memo)).toBeCloseTo(66.87, 1);
  });
  it('深基礎 33.66㎥・山留め 120㎡・掘削 460㎥・埋戻し 150㎥', () => {
    expect(deepVolume(memo)).toBeCloseTo(33.66, 2);
    expect(shoreArea(memo)).toBeCloseTo(120, 6);
    expect(digVolume(memo)).toBeCloseTo(460, 6);
    expect(backfillVolume(memo)).toBeCloseTo(150, 6);
  });
  it('掘削・山留めの原価の合計が、メモの 5,832,972 円に合う（山留めだけの 343 万円にならない）', () => {
    const cost = 120 * (28600 + 2288) + 460 * 2160 + 150 * 3240 + 648000;
    expect(Math.abs(cost - 5832972)).toBeLessThan(3000);
  });
});

describe('地下のある家の拾い', () => {
  it('図面から、外形・壁の長さ・前面・深基礎の長さを拾う', () => {
    const m = house();
    const a = takeoff(m, OPTS);
    expect(a.rcArea).toBeCloseTo(53.29, 2);
    expect(a.rcFront).toBeCloseTo(7.3, 2);
    // 参考の式と同じ取り方: 背面 7.3 ＋ 左右 7.0 × 2
    expect(a.rcWallLen).toBeCloseTo(21.3, 2);
    expect(rcVolume(a)).toBeCloseTo(66.87, 1);
    // 外側に 1 階の木造だけが載るのは右の辺だけ
    expect(a.rcDeepLen).toBeCloseTo(7.3, 1);
    expect(a.rcDeepH).toBeCloseTo(2.8, 6);
    expect(a.rcShoreLen).toBeCloseTo(29.2, 2);
    expect(a.rcDigDepth).toBeCloseTo(2.85, 2);
    expect(rcEdges(m).filter((e) => e.front)).toHaveLength(1);
  });
  it('外壁・施工面積・階段は地上の階だけ。地下の車庫に木造の単価を掛けない', () => {
    const a = takeoff(house(), OPTS);
    const up = house();
    up.floors = up.floors.filter((f) => f.level >= 1);
    const u = takeoff(up, OPTS);
    expect(a.extWall).toBe(u.extWall);
    expect(a.soffitArea).toBe(u.soffitArea);
    expect(a.roofArea).toBe(u.roofArea);
    expect(a.stairs).toBe(u.stairs);
    expect(a.extraArea).toBe(u.extraArea);
    expect(a.garageArea).toBe(0);
    expect(a.rcGarage).toBeCloseTo(7.3 * 5.3, 1);
    // プレカットは地下の床を除く
    expect(lines(a)['wood.precutSe'].qty).toBeCloseTo(u.constArea, 1);
  });
  it('木造の基礎は、建築面積から地下の分を引く。残土は 8,000 円の行だけ', () => {
    const a = takeoff(house(), OPTS);
    const l = lines(a);
    expect(l['found.se'].qty).toBeCloseTo(a.buildArea - 53.29, 1);
    expect(l['found.soil']).toBeUndefined();
    expect(l['found.rcSoil'].unitPrice).toBe(11420);
    expect(l['found.rcSoil'].qty).toBeCloseTo(a.buildArea, 2);
    for (const id of ['found.rc', 'found.rcDeep', 'found.rcWater', 'found.rcShore', 'found.rcDig', 'found.rcBackfill', 'found.rcDigSet']) expect(l[id].amount, id).toBeGreaterThan(0);
  });
  it('推定の数量は画面で直せて、金額が動く', () => {
    const a = takeoff(house(), OPTS);
    const b = applyOverrides(a, { rcShoreLen: 10 });
    expect(lines(b)['found.rcShore'].qty).toBeCloseTo(28.5, 1);
    expect(areaFieldsFor(a).filter((f) => f.est).map((f) => f.key)).toEqual(['rcDeepLen', 'rcDeepH', 'rcShoreLen', 'rcDigDepth', 'rcExposed']);
  });
  it('根拠の数字が見積と合い、地下の根拠シートが出る。但し書きに予算組と書く', () => {
    const m = house();
    expect(basisTotalsMatch(m, OPTS)).toBe(true);
    const [a, ab, rb] = [takeoff(m, OPTS), areaBasis(m, OPTS), roofBasis(m, OPTS)];
    expect(ab.areas.constArea).toBe(a.constArea);
    expect(rb.areas.soffitArea).toBe(a.soffitArea);
    const sh = basisSheets(m, OPTS, INFO);
    expect(sh.map((s) => s.id)).toEqual(['area', 'wall', 'roof', 'interior', 'basement']);
    expect(sh[4].svg).toContain('推定');
    expect(estimateNotes(m, takeoff(m, OPTS)).join()).toContain('予算組');
  });
  it('地下の無い家には、行も欄もシートも但し書きも出ない', () => {
    const m = house();
    m.floors = m.floors.filter((f) => f.level >= 1);
    const a = takeoff(m, OPTS);
    const ids = Object.keys(lines(a));
    expect(ids.filter((i) => i.startsWith('found.rc'))).toEqual([]);
    expect(ids).toContain('found.soil');
    expect(areaFieldsFor(a).some((f) => f.key.startsWith('rc') || f.key === 'floorB' || f.key === 'midVoid')).toBe(false);
    expect(basisSheets(m, OPTS, INFO)).toHaveLength(4);
    expect(estimateNotes(m, a)).toEqual([]);
  });
  it('決まりを切ると RC の行は出ない（前との比べに使う）', () => {
    G.__NO_RC_BASEMENT = true;
    expect(takeoff(house(), OPTS).rcArea).toBeUndefined();
  });
});

describe('途中の高さの床・戸の仕上げ', () => {
  const mid = (upper: Room[]) => {
    const m = house();
    m.floors = m.floors.filter((f) => f.level >= 1);
    m.floors[0].midLevels = [{ id: 'm', polygon: rect(1000, 1000, 3000, 3000), offset: 1500 }] as never;
    m.floors[1].rooms = upper;
    return m;
  };
  it('上の階が吹抜なら床仕上げと大工手間を足す。上の階の部屋に数えてある分は足さない', () => {
    expect(midFloorSplit(mid([room('吹抜', 'void', rect(0, 0, 7300, 7300))]))).toEqual({ floor: 4, inVoid: 4 });
    expect(midFloorSplit(mid([room('ホール', 'hall', rect(0, 0, 7300, 7300))]))).toEqual({ floor: 0, inVoid: 0 });
  });
  it('クロスになじむ戸は建具クロス張りに数え、木・ガラスの戸は別途と出す（金額は作らない）', () => {
    const m = house();
    m.floors = m.floors.filter((f) => f.level >= 1);
    const f1 = m.floors[0];
    f1.rooms = [room('LDK', 'ldk', rect(0, 0, 5000, 7300)), room('洋室', 'bedroom', rect(5000, 0, 12300, 7300))];
    f1.walls.push(wall('in', { x: 5000, y: 0 }, { x: 5000, y: 7300 }, false) as never);
    f1.openings = [1000, 3000, 5000].map((y, i) => ({ id: `d${i}`, wallId: 'in', kind: 'door', t0: y, t1: y + 780, sill: 0, height: 2100 })) as unknown as Opening[];
    const before = takeoff(m, OPTS);
    expect(before.doorCloth).toBe(0);
    f1.openings[0].finish = 'blend';
    f1.openings[1].finish = 'wood';
    const a = takeoff(m, OPTS);
    expect(a.doorCloth).toBe(1);
    expect(a.doors).toBe(before.doors);
    const sep = suggestOptions(m, a, newChoice('P', a)).filter((s) => s.separate);
    expect(sep.some((s) => /1 枚/.test(s.label) && /要見積/.test(s.reason))).toBe(true);
    expect(estimateNotes(m, a).join()).toContain('別途お見積り');
  });
});
