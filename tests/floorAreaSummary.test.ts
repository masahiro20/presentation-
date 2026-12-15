// 延床・各階の床面積の表示: 面積表の値を先に、形から数える値に吹抜・屋外を入れない、階別の合計 = 延床、車庫は面積表に合わせる
import { afterEach, describe, expect, it } from 'vitest';
import { areaCountOf, areaMismatchLines, estimateFloorArea, floorAreaSummary, tableBuildArea, totalAreaLine, tsuboOf } from '../src/core/floorArea';
import { removeFloor, renumberFloors } from '../src/core/floors';
import { buildOverviewRows } from '../src/core/deckOverview';
import { takeoff } from '../src/estimate/areas';
import { areaBasis } from '../src/estimate/basis';
import { summarizeModel } from '../src/mcp/tools';
import { areaTableSvg } from '../src/drawings/plan';
import type { BuildingModel, Floor, ParseReport, Room, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
let seq = 0;
const room = (name: string, type: Room['type'], poly: Vec2[], extra: Partial<Room> = {}): Room => {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  return { id: `r${seq++}`, name, type, polygon: poly, labelPos: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, area: ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) / 1e6, ...extra };
};
const floor = (level: number, outline: Vec2[], rooms: Room[], stairs: Floor['stairs'] = []): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, outline: [outline], rooms, walls: [], openings: [], stairs });
const report = (areaTable?: ParseReport['areaTable']): ParseReport => ({ pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {}, ...(areaTable ? { areaTable } : {}) });
const OPTS = { grade: 'P' as const, eavesMm: 100, pitch: 0.5, roofType: 'shed' as const, solido: 'none' as const };

/**
 * 1 階 12 × 8 m の外形: LDK 40・洗面 8・階段 8（計 56）＋ ビルトイン車庫 30 ＋ ポーチ 10（外形の中）。外形の外にテラス 12。
 * 2 階 8 × 7 m: 洋室 28・ホール 12（計 40）＋ 吹抜 12（LDK の上。階段の上ではない）＋ バルコニー 4。
 */
function house(areaTable?: ParseReport['areaTable']): BuildingModel {
  const f1 = floor(
    1,
    rect(0, 0, 12000, 8000),
    [
      room('LDK', 'ldk', rect(0, 0, 5000, 8000)),
      room('洗面', 'washroom', rect(5000, 0, 7000, 4000)),
      room('階段', 'stairs', rect(5000, 4000, 7000, 8000)),
      room('車庫', 'garage', rect(7000, 0, 12000, 6000), { garageKind: 'builtin' }),
      room('ポーチ', 'porch', rect(7000, 6000, 12000, 8000)),
      room('テラス', 'terrace', rect(0, 8000, 6000, 10000)),
    ],
    [{ id: 's1', minX: 5000, minY: 4000, maxX: 7000, maxY: 8000, goesUp: true, kind: 'straight', entry: 's', steps: 14 }],
  );
  const f2 = floor(2, rect(0, 0, 8000, 7000), [room('洋室', 'bedroom', rect(4000, 0, 8000, 7000)), room('ホール', 'hall', rect(0, 0, 4000, 3000)), room('吹抜', 'void', rect(0, 3000, 3000, 7000)), room('バルコニー', 'balcony', rect(3000, 3000, 4000, 7000))]);
  return { name: 't', floors: [f1, f2], northAngleDeg: 0, report: report(areaTable) };
}

afterEach(() => {
  delete (globalThis as { __NO_TABLE_FLOOR_AREA?: boolean }).__NO_TABLE_FLOOR_AREA;
});

describe('面積表が無い図面: 形から数える', () => {
  it('吹抜・屋外（ポーチ・テラス・バルコニー）は入れず、ビルトイン車庫は延床に入れて「うち車庫」を出す。階別の合計 = 延床', () => {
    const s = floorAreaSummary(house());
    expect(s.source).toBe('count');
    expect(s.floors.map((r) => r.area)).toEqual([86, 40]); // 1 階 56 ＋ 車庫 30、2 階 40（吹抜 12・バルコニー 4 は入れない）
    expect(s.total).toBe(126);
    expect(s.total).toBeCloseTo(s.floors.reduce((a, r) => a + r.area, 0), 6);
    expect(s.totalTsubo).toBeCloseTo(s.floors.reduce((a, r) => a + r.tsubo, 0), 6);
    expect(s.garageIncluded).toBe(30);
    expect(s.voids).toBe(12);
    expect(s.outdoor).toBe(26); // ポーチ 10 ＋ テラス 12 ＋ バルコニー 4
    expect(s.mismatch).toBe(false);
    expect(totalAreaLine(s)).toBe('延床 約38.1坪（126.0㎡・うち車庫 30.0㎡）');
  });
  it('離れの車庫・カーポートは延床に入れない', () => {
    const m = house();
    m.floors[0].rooms.find((r) => r.type === 'garage')!.garageKind = 'detached';
    const s = floorAreaSummary(m);
    expect(s.floors[0].area).toBe(56);
    expect(s.garageIncluded).toBe(0);
    expect(totalAreaLine(s)).toBe('延床 約29.0坪（96.0㎡）');
  });
  it('見積の拾いは今までどおり（車庫は床面積に入れず施工面積に）', () => {
    const a = takeoff(house(), OPTS);
    expect(a.floor1).toBeCloseTo(66, 1); // 外形 96 − 車庫 30（ポーチは見積では外形のうち）
    expect(a.garageArea).toBe(30);
  });
});

describe('面積表が読めている図面: 面積表の値を出す', () => {
  it('車庫を床面積に入れていない面積表: その値をそのまま。延床は各階の合計、坪も各階（小数 2 桁）の合計', () => {
    const s = floorAreaSummary(house({ 1: 55.61, 2: 39.75, total: 95.36, build: 104 }));
    expect(s.source).toBe('table');
    expect(s.floors.map((r) => r.area)).toEqual([55.61, 39.75]);
    expect(s.floors.map((r) => r.garageIncluded)).toEqual([false, false]);
    expect(s.total).toBe(95.36);
    expect(s.floors.map((r) => r.tsubo)).toEqual([16.82, 12.02]);
    expect(s.totalTsubo).toBe(28.84); // 95.36 × 0.3025 = 28.85 ではなく、各階の合計（図面の面積表と同じ足し方）
    expect(s.garageExcluded).toBe(30);
    expect(s.mismatch).toBe(false);
    expect(totalAreaLine(s)).toBe('延床 28.84坪（95.36㎡・図面の面積表・車庫 30.0㎡ は含まず）');
  });
  it('車庫を床面積に入れている面積表: 入れた値と比べ、見積の拾いにはその階の面積表の値を使わない', () => {
    const m = house({ 1: 85.5, 2: 40, total: 125.5 });
    const s = floorAreaSummary(m);
    expect(s.floors[0].garageIncluded).toBe(true);
    expect(s.floors[0].area).toBe(85.5);
    expect(s.floors[0].mismatch).toBe(false);
    expect(s.garageIncluded).toBe(30);
    expect(totalAreaLine(s)).toContain('うち車庫 30.0㎡');
    expect(estimateFloorArea(s.floors[0])).toBeNull();
    expect(takeoff(m, OPTS).floor1).toBeCloseTo(66, 1);
  });
  it('3% 以上違う階: 面積表の値を出したまま、差と数えていない所（車庫・吹抜・屋外）を知らせる', () => {
    // 2 階の面積表は 36（設計者は 4 ㎡ ぶんを屋外として数えていない）。形から数えると 40 → 11% の差
    const s = floorAreaSummary(house({ 1: 56, 2: 36, total: 92 }));
    expect(s.floors[1].area).toBe(36);
    expect(s.floors[1].mismatch).toBe(true);
    expect(s.floors[0].mismatch).toBe(false);
    expect(s.total).toBe(92);
    const lines = areaMismatchLines(s);
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe(2);
    expect(lines[0].text).toContain('面積表 36.00㎡ に対して、形から数えると 40.00㎡（＋4.00㎡・11%）');
    expect(lines[0].text).toContain('吹抜 12.0㎡');
    expect(lines[0].text).toContain('屋外 4.0㎡');
  });
  it('表の足し算が合わず、形から数えた値と 15% を超えて違う値は使わない（別の数字の読み違い）', () => {
    const s = floorAreaSummary(house({ 1: 56, 2: 24.5 }));
    expect(s.floors[0].source).toBe('table');
    expect(s.floors[1].source).toBe('count');
    expect(s.floors[1].area).toBe(40);
    expect(s.floors[1].tableRejected).toBe(24.5);
    expect(s.source).toBe('mixed');
    expect(s.total).toBe(96);
    expect(areaMismatchLines(s)[0].text).toContain('使っていません');
  });
  it('平屋で「延床面積」だけの面積表は、その値を 1 階に使う', () => {
    const m = house({ total: 55.8 });
    m.floors = [m.floors[0]];
    const s = floorAreaSummary(m);
    expect(s.floors[0].area).toBe(55.8);
    expect(s.source).toBe('table');
  });
  it('面積表の建築面積は、自動で数えた値の 0.9〜1.5 倍のときだけ使う', () => {
    const m = house({ 1: 56, 2: 40, build: 104 });
    expect(tableBuildArea(m, 96)).toBe(104);
    expect(tableBuildArea(m, 60)).toBeNull();
    expect(tableBuildArea(house(), 96)).toBeNull();
  });
});

describe('読み込んだあとに形を変えたとき', () => {
  it('面積表と合っていた階を広げたら、面積表の値に広げた分を足す', () => {
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36 });
    m.report.areaCountAtRead = areaCountOf(m.floors);
    expect(m.report.areaCountAtRead).toEqual({ 1: 56, 2: 40 });
    // 2 階の洋室を 1 m のばす（＋4 ㎡）
    const bed = m.floors[1].rooms[0];
    bed.polygon = rect(4000, 0, 8000, 8000);
    bed.area = 32;
    const s = floorAreaSummary(m);
    expect(s.floors[1].source).toBe('table-edited');
    expect(s.floors[1].edited).toBe(4);
    expect(s.floors[1].area).toBe(43.75);
    expect(s.floors[0].source).toBe('table');
    expect(s.total).toBe(99.36);
    expect(totalAreaLine(s)).toContain('読み込んだあと変えた分を足した値');
  });
  it('読み違いを直して面積表に近づいたときは、面積表の値のまま', () => {
    // 読み込んだとき、2 階のバルコニー 4 ㎡ を部屋として読んでいた（44 ㎡。面積表は 39.75）
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36 });
    const bal = m.floors[1].rooms.find((r) => r.type === 'balcony')!;
    bal.type = 'other';
    m.report.areaCountAtRead = areaCountOf(m.floors);
    expect(floorAreaSummary(m).floors[1].mismatch).toBe(true);
    bal.type = 'balcony'; // 方眼で「バルコニー」に直す
    const s = floorAreaSummary(m);
    expect(s.floors[1].source).toBe('table');
    expect(s.floors[1].area).toBe(39.75);
    expect(s.floors[1].mismatch).toBe(false);
  });
});

describe('見積の拾い・根拠・書類', () => {
  it('形から数えた値と 3% 以内の階は面積表の値を使う。__NO_TABLE_FLOOR_AREA で外形からの値に戻る', () => {
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36 });
    // 見積の形からの値: 1 階 = 外形 96 − 車庫 30 = 66（ポーチ 10 を含む）、2 階 = 外形 56 − 吹抜 12 − バルコニー 4 = 40
    const a = takeoff(m, OPTS);
    expect(a.floor1).toBe(55.61);
    expect(a.floor2).toBe(39.75);
    expect(a.totalArea).toBe(95.36);
    const ab = areaBasis(m, OPTS);
    expect(ab.floors[1].tableArea).toBe(39.75);
    expect(ab.floors[1].floorArea).toBeCloseTo(40, 1);
    (globalThis as { __NO_TABLE_FLOOR_AREA?: boolean }).__NO_TABLE_FLOOR_AREA = true;
    const b = takeoff(m, OPTS);
    expect(b.floor1).toBeCloseTo(66, 1);
    expect(b.floor2).toBeCloseTo(40, 1);
    expect(areaBasis(m, OPTS).floors[1].tableArea).toBeUndefined();
  });
  it('3% 以上違う階は、見積では形から数えた値のまま', () => {
    const m = house({ 1: 56, 2: 36, total: 92 });
    const a = takeoff(m, OPTS);
    expect(a.floor1).toBe(56);
    expect(a.floor2).toBeCloseTo(40, 1);
  });
  it('建築概要・図面の面積表・MCP の要約が同じ数字になる', () => {
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36 });
    const s = floorAreaSummary(m);
    const rows = buildOverviewRows({ address: null, buildArea: 104, floorAreas: s.floors.map((r) => r.area), garageIncluded: s.garageIncluded });
    expect(rows.find((r) => r[0] === '延床面積')![1]).toBe('95.36 ㎡（約 28.8 坪）');
    const svg = areaTableSvg(m, 0, 0).svg;
    expect(svg).toContain('95.36 ㎡');
    expect(svg).toContain('28.84 坪');
    const j = summarizeModel(m);
    expect(j.total_floor_area_m2).toBe(95.36);
    expect(j.floors.map((f) => f.floor_area_m2)).toEqual([55.61, 39.75]);
    expect(j.floors[0].floor_area_source).toBe('area_table');
    expect(j.floors[0].garage_in_floor_area).toBe(false);
  });
  it('面積表の無い図面の建築概要: 延床面積の下に「うち車庫」の行を出す', () => {
    const s = floorAreaSummary(house());
    const rows = buildOverviewRows({ address: null, buildArea: 96, floorAreas: s.floors.map((r) => r.area), garageIncluded: s.garageIncluded });
    expect(rows.find((r) => r[0] === '延床面積')![1]).toBe('126.00 ㎡（約 38.1 坪）');
    expect(rows[rows.findIndex((r) => r[0] === '延床面積') + 1]).toEqual(['うち車庫', '30.00 ㎡']);
    expect(rows.find((r) => r[0] === '1階床面積')![1]).toBe('86.00 ㎡');
  });
  it('坪は小数 2 桁（1 ㎡ = 0.3025 坪）', () => {
    expect(tsuboOf(50.05)).toBe(15.14);
    expect(tsuboOf(20.02)).toBe(6.06);
  });
});

describe('階を消す・番号を詰めるとき、面積表も付いていく', () => {
  it('階を消すと、延床・建築面積の行は持ち越さない（消した家には当てはまらない）', () => {
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36, build: 104 });
    m.report.areaCountAtRead = { 1: 56, 2: 40 };
    removeFloor(m, 2);
    expect(m.report.areaTable).toEqual({ 1: 55.61 });
    expect(m.report.areaCountAtRead).toEqual({ 1: 56 });
    expect(floorAreaSummary(m).total).toBe(55.61);
  });
  it('番号を詰めると、面積表の階の番号も詰まる', () => {
    const m = house({ 1: 55.61, 3: 39.75 });
    m.floors[1].level = 3;
    expect(renumberFloors(m)).toBe(true);
    expect(m.report.areaTable).toEqual({ 1: 55.61, 2: 39.75 });
    expect(floorAreaSummary(m).floors.map((r) => r.area)).toEqual([55.61, 39.75]);
  });
});
