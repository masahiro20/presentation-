// 延床・各階の床面積の表示: 面積表の値を先に、形から数える値に吹抜・屋外を入れない、階別の合計 = 延床、車庫は面積表に合わせる
import { afterEach, describe, expect, it } from 'vitest';
import { areaCountOf, areaMismatchLines, estimateFloorArea, floorAreaSummary, tableBuildArea, totalAreaLine, tsuboOf } from '../src/core/floorArea';
import { removeFloor, renumberFloors } from '../src/core/floors';
import { buildOverviewRows } from '../src/core/deckOverview';
import { displayBuildArea, takeoff } from '../src/estimate/areas';
import { areaBasis } from '../src/estimate/basis';
import { summarizeModel } from '../src/mcp/tools';
import { areaTableSvg } from '../src/drawings/plan';
import { rebuildFloorTracked, workSignature, type RebuildWork } from '../src/app/rebuildTracked';
import type { RoomLabel } from '../src/parser/assemble';
import type { BuildingModel, Floor, ParseReport, Room, Vec2, Wall } from '../src/core/types';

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
  delete (globalThis as { __NO_AREA_DRIFT?: boolean }).__NO_AREA_DRIFT;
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
  it('3% の境目: 2.9% の階は知らせず見積に面積表の値、3.1% の階は知らせて見積は形から数えた値', () => {
    // 2 階は形から数えると 40。面積表 38.88 → 差 2.88%／38.79 → 差 3.12%
    const near = floorAreaSummary(house({ 1: 56, 2: 38.88, total: 94.88 }));
    expect(near.floors[1].mismatch).toBe(false);
    expect(estimateFloorArea(near.floors[1])).toBe(38.88);
    expect(areaMismatchLines(near)).toHaveLength(0);
    const far = floorAreaSummary(house({ 1: 56, 2: 38.79, total: 94.79 }));
    expect(far.floors[1].area).toBe(38.79);
    expect(far.floors[1].mismatch).toBe(true);
    expect(estimateFloorArea(far.floors[1])).toBeNull();
    expect(areaMismatchLines(far).map((l) => l.kind)).toEqual(['mismatch']);
  });
  it('15% の境目（表の足し算が確かめられないとき）: 14% の値は使って知らせ、16% の値は使わない', () => {
    // 延床面積の行が無い表。2 階は形から数えると 40。面積表 35.0 → 差 14.3%／34.4 → 差 16.3%
    const near = floorAreaSummary(house({ 1: 56, 2: 35 }));
    expect(near.floors[1].source).toBe('table');
    expect(near.floors[1].area).toBe(35);
    expect(near.floors[1].mismatch).toBe(true);
    const far = floorAreaSummary(house({ 1: 56, 2: 34.4 }));
    expect(far.floors[1].source).toBe('count');
    expect(far.floors[1].tableRejected).toBe(34.4);
    // 各階の合計が延床面積と合わない表も同じ（別の数字を拾っている）
    const bad = floorAreaSummary(house({ 1: 56, 2: 34.4, total: 96 }));
    expect(bad.floors[1].source).toBe('count');
    expect(bad.floors[1].tableRejected).toBe(34.4);
  });
  it('表の足し算が合っていれば（各階の合計 = 延床面積）、15% を超えて違っても面積表の値のまま知らせる', () => {
    const s = floorAreaSummary(house({ 1: 56, 2: 34.4, total: 90.4 }));
    expect(s.floors[1].source).toBe('table');
    expect(s.floors[1].area).toBe(34.4);
    expect(s.floors[1].mismatch).toBe(true);
    expect(s.total).toBe(90.4);
    expect(areaMismatchLines(s)[0].text).toContain('面積表 34.40㎡ に対して、形から数えると 40.00㎡');
  });
  it('2 階建てで「延床面積」の行だけの面積表: 形から数えた延床と 3% 未満なら延床は面積表の値（階別は形から数えた値のまま）', () => {
    // 形から数えると 56 ＋ 40 = 96（車庫 30 を入れると 126）。面積表の延床 95.36 は車庫を入れていない
    const m = house({ total: 95.36 });
    const s = floorAreaSummary(m);
    expect(s.totalFromTable).toBe(true);
    expect(s.total).toBe(95.36);
    expect(s.totalTsubo).toBe(28.85);
    expect(s.source).toBe('count');
    expect(s.floors.map((r) => r.area)).toEqual([56, 40]);
    expect(s.garageIncluded).toBe(0);
    expect(s.garageExcluded).toBe(30);
    expect(totalAreaLine(s)).toBe('延床 28.85坪（95.36㎡・図面の面積表の延床面積（階別は形から数えた値）・車庫 30.0㎡ は含まず）');
    // 見積は今までどおり外形から数える
    expect(takeoff(m, OPTS).floor2).toBeCloseTo(40, 1);
    // 車庫を入れた延床の表
    const g = floorAreaSummary(house({ total: 125.2 }));
    expect(g.total).toBe(125.2);
    expect(g.floors.map((r) => r.area)).toEqual([86, 40]);
    expect(g.garageIncluded).toBe(30);
    // 3% 以上違えば使わない（今までどおり形から数えた値）
    const far = floorAreaSummary(house({ total: 110 }));
    expect(far.totalFromTable).toBeUndefined();
    expect(far.total).toBe(126);
  });
  it('階別の行が 1 つだけ欠けた面積表: 延床面積 − ほかの階 で補う（形から数えた値と 15% 以内のときだけ）', () => {
    const s = floorAreaSummary(house({ 1: 55.61, total: 95.36 }));
    expect(s.source).toBe('table');
    expect(s.floors.map((r) => r.area)).toEqual([55.61, 39.75]);
    expect(s.total).toBe(95.36);
    // 延床面積の行が別の数字（補うと 2 階が 94.39）のときは使わない
    const bad = floorAreaSummary(house({ 1: 55.61, total: 150 }));
    expect(bad.floors[1].source).toBe('count');
    expect(bad.floors[1].area).toBe(40);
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
  it('建築面積（資料・図面の面積表）: 各階の外形を真上から重ねた面積と比べる。1 階の小さい 3 階建てでも面積表の値が出る', () => {
    // 1 階は 5 × 4 m（玄関だけ）、2・3 階は 10 × 7 m。面積表の建築面積 71.5（真上から見ると 70）
    const m: BuildingModel = {
      name: 't',
      northAngleDeg: 0,
      floors: [
        floor(1, rect(0, 0, 5000, 4000), [room('玄関', 'entrance', rect(0, 0, 5000, 4000))]),
        floor(2, rect(0, 0, 10000, 7000), [room('LDK', 'ldk', rect(0, 0, 10000, 7000))]),
        floor(3, rect(0, 0, 10000, 7000), [room('洋室', 'bedroom', rect(0, 0, 10000, 7000))]),
      ],
      report: report({ 1: 20, 2: 70, 3: 70, total: 160, build: 71.5 }),
    };
    expect(displayBuildArea(m)).toEqual({ area: 71.5, fromTable: true });
    const s = floorAreaSummary(m);
    const rows = buildOverviewRows({ address: null, buildArea: displayBuildArea(m).area, buildAreaFromTable: true, floorAreas: s.floors.map((r) => r.area), total: s.total, totalTsubo: s.totalTsubo, totalFromTable: true });
    expect(rows.find((r) => r[0] === '建築面積')![1]).toBe('71.50 ㎡（21.63 坪）');
    expect(areaTableSvg(m, 0, 0).svg).toContain('71.50 ㎡');
    // 面積表が無ければ、重ね合わせの面積（1 階の区画の合計 20 ではない）
    m.report = report();
    expect(displayBuildArea(m).fromTable).toBe(false);
    expect(displayBuildArea(m).area).toBeCloseTo(70, 0);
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
  it('面積表と合っていた階は、狭めても（面積表に近づく向きでも）変えた分をそのまま足す。境目で飛ばない', () => {
    // 2 階: 面積表 39.0、読み込んだとき 40（差 2.6%）。洋室を −0.6・−1.0・−3.0・＋0.5 ㎡ 変える
    const at = (d: number) => {
      const m = house({ 1: 56, 2: 39, total: 95 });
      m.report.areaCountAtRead = areaCountOf(m.floors);
      m.floors[1].rooms[0].area += d;
      return floorAreaSummary(m).floors[1];
    };
    expect(at(-0.6).area).toBe(38.4);
    expect(at(-0.6).source).toBe('table-edited');
    expect(at(-1).area).toBe(38);
    expect(at(-3).area).toBe(36);
    expect(at(0.5).area).toBe(39.5);
    // 見積にも同じ値
    expect(estimateFloorArea(at(-0.6))).toBe(38.4);
    // 0.05 ㎡ までは丸めの誤差として変えた分に数えない
    expect(at(0.04).source).toBe('table');
  });
  it('形を大きく変えても、車庫の扱いと面積表を使うかどうかは読み込んだときのまま（延床面積の行が無い表でも）', () => {
    // 1 階: 面積表 55.61（車庫 30 は入れていない）。LDK を 40 → 12 ㎡ に狭める（−28。形から数えた値は 28 になり、車庫を足した 58 の方が面積表に近くなる）
    const m = house({ 1: 55.61, 2: 39.75 });
    m.report.areaCountAtRead = areaCountOf(m.floors);
    m.floors[0].rooms[0].area = 12;
    const r = floorAreaSummary(m).floors[0];
    expect(r.garageIncluded).toBe(false);
    expect(r.source).toBe('table-edited');
    expect(r.area).toBe(27.61);
    expect(r.tableRejected).toBeUndefined();
  });
  it('読み込んだときに 3% 以上違っていた階は、直しても面積表の値のまま。変えた分は黙って飲み込まず知らせる', () => {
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
    expect(s.floors[1].editIgnored).toBe(-4);
    const lines = areaMismatchLines(s);
    expect(lines.map((l) => l.kind)).toEqual(['edit-ignored']);
    expect(lines[0].text).toContain('形を －4.00㎡ 変えています');
    expect(lines[0].text).toContain('面積表の 39.75㎡ のまま');
  });
});

// ---- 方眼の作り直し: 形を変えていない操作（部屋名の直し・窓を足す）で延床が面積表の値から外れない ----
describe('方眼で作り直したとき（作り直しのくせを延床に効かせない）', () => {
  const wall = (id: string, ax: number, ay: number, bx: number, by: number, exterior: boolean): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior });
  // 外周 8,190 × 6,370、x = 4,550 の内壁で LDK と洋室に分かれる平屋
  const walls = (): Wall[] => [wall('W1', 0, 0, 8190, 0, true), wall('W2', 8190, 0, 8190, 6370, true), wall('W3', 8190, 6370, 0, 6370, true), wall('W4', 0, 6370, 0, 0, true), wall('W5', 4550, 0, 4550, 6370, false)];
  const labels0 = (): RoomLabel[] => [
    { name: 'ＬＤＫ', x: 2000, y: 3000 },
    { name: '洋室', x: 6500, y: 3000 },
  ];
  /**
   * 「読み取った階」: 壁から作った部屋のうち LDK を 1.2 ㎡ 大きく読んでいる（実際の図面でも、読み取りと方眼の作り直しは 1〜2 ㎡ 違う）。
   * 面積表は読み取りと 0.3 ㎡ 違い（3% 未満）
   */
  const open = () => {
    const blank: Floor = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls: walls(), openings: [], rooms: [], stairs: [], outline: [] };
    const read = rebuildFloorTracked({ work: { floor: blank, labels: labels0(), removed: [], original: [] }, floors: [blank], northAngleDeg: 0 }).floor;
    delete read.areaDrift;
    read.rooms.find((r) => r.name === 'ＬＤＫ')!.area += 1.2;
    const m: BuildingModel = { name: 't', floors: [read], northAngleDeg: 0, report: report() };
    const counted = areaCountOf(m.floors)[1];
    m.report.areaTable = { 1: Math.round((counted - 0.3) * 100) / 100, total: Math.round((counted - 0.3) * 100) / 100 };
    m.report.areaCountAtRead = areaCountOf(m.floors);
    // 方眼を開く（planEditor と同じ持ち方）
    const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
    const opened = { floor: clone(read), labels: labels0() };
    const work: RebuildWork & { sig?: string } = { floor: clone(read), labels: labels0(), removed: [], original: clone(read.rooms) };
    work.sig = workSignature(work.floor, work.labels);
    const rebuild = () => {
      const r = rebuildFloorTracked({ work, floors: [work.floor], northAngleDeg: 0, prevSig: work.sig, opened, report: m.report });
      work.floor = r.floor;
      work.sig = r.sig;
      m.floors = [work.floor];
    };
    return { m, work, rebuild, table: m.report.areaTable[1] };
  };

  /** 右の外壁を動かす（つながる上下の外壁の端も一緒に。作り直した壁の端は壁厚の半分だけ外へ出ている） */
  const moveEast = (f: Floor, d: number) => {
    for (const w of f.walls) for (const p of [w.a, w.b]) if (p.x > 8000) p.x += d;
  };

  it('何も変えずに作り直す・部屋名だけ直す: 面積表の値のまま（延床・見積とも）', () => {
    const { m, work, rebuild, table } = open();
    const est0 = takeoff(m, OPTS).floor1;
    rebuild();
    expect(work.floor.areaDrift!.self).toBeCloseTo(-1.2, 2);
    let s = floorAreaSummary(m);
    expect(s.floors[0].source).toBe('table');
    expect(s.total).toBe(table);
    work.labels[0].name = 'リビング';
    rebuild();
    work.labels[1].name = '寝室';
    rebuild();
    s = floorAreaSummary(m);
    expect(m.floors[0].rooms.map((r) => r.name).sort()).toEqual(['リビング', '寝室']);
    expect(s.floors[0].source).toBe('table');
    expect(s.total).toBe(table);
    expect(s.mismatch).toBe(false);
    expect(takeoff(m, OPTS).floor1).toBe(est0);
    // 作り直すたびに部屋の合計が少し動く階（実際の図面で 1 回 0.04 ㎡ ほど）でも、形を変えていなければ面積表の値のまま:
    // 前の作り直しの結果が 0.5 ㎡ 大きかったことにして、もう一度部屋名を直す
    work.floor.rooms.find((r) => r.name === 'リビング')!.area += 0.5;
    work.floor.areaDrift = { ...work.floor.areaDrift!, self: work.floor.areaDrift!.self + 0.5 };
    work.labels[0].name = 'ＬＤＫ';
    rebuild();
    s = floorAreaSummary(m);
    expect(s.floors[0].source).toBe('table');
    expect(s.total).toBe(table);
  });
  it('元の動き（__NO_AREA_DRIFT）では、部屋名を直しただけで延床が面積表の値から外れる', () => {
    (globalThis as { __NO_AREA_DRIFT?: boolean }).__NO_AREA_DRIFT = true;
    const { m, work, rebuild, table } = open();
    work.labels[0].name = 'リビング';
    rebuild();
    const s = floorAreaSummary(m);
    expect(s.floors[0].source).toBe('table-edited');
    expect(s.total).toBeCloseTo(table - 1.2, 2);
  });
  it('最初の操作で壁を動かす: 動かした分だけ足す（くせの 1.2 ㎡ は混ざらない）。そのあと部屋名を直しても変わらない', () => {
    const { m, work, rebuild, table } = open();
    // 右の外壁を 910 外へ（＋0.91 × 6.37 = 5.80 ㎡）
    moveEast(work.floor, 910);
    rebuild();
    let s = floorAreaSummary(m);
    expect(s.floors[0].source).toBe('table-edited');
    // 部屋の面積は格子で数えるので ±0.1 ㎡ ほどの幅がある（くせの 1.2 ㎡ が混ざれば 4.6 になる）
    expect(Math.abs(s.floors[0].edited! - 5.8)).toBeLessThan(0.15);
    expect(s.total).toBeCloseTo(table + s.floors[0].edited!, 2);
    const after = s.total;
    work.labels[0].name = 'リビング';
    rebuild();
    s = floorAreaSummary(m);
    expect(s.total).toBe(after);
    // 見積にも、面積表の値に動かした分を足した値
    expect(takeoff(m, OPTS).floor1).toBe(after);
  });
  it('部屋名を直したあとに壁を動かしても、動かした分だけ足す', () => {
    const { m, work, rebuild, table } = open();
    work.labels[0].name = 'リビング';
    rebuild();
    moveEast(work.floor, -910);
    rebuild();
    const s = floorAreaSummary(m);
    expect(Math.abs(s.floors[0].edited! + 5.8)).toBeLessThan(0.15);
    expect(s.total).toBeCloseTo(table + s.floors[0].edited!, 2);
  });
  it('部屋を「吹抜」に変えるのは形の変更: その部屋の分だけ延床が減る', () => {
    const { m, work, rebuild, table } = open();
    const bed = work.floor.rooms.find((r) => r.name === '洋室')!.area;
    work.labels[1].name = '吹抜';
    rebuild();
    const s = floorAreaSummary(m);
    expect(m.floors[0].rooms.find((r) => r.name === '吹抜')!.type).toBe('void');
    expect(s.floors[0].source).toBe('table-edited');
    expect(s.total).toBeCloseTo(table - bed, 1);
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
    // 面積表の値は、坪も図面読込の画面・図面の面積表と同じ数字（各階の坪の合計・小数 2 桁）。形から数えた値は「約」
    const rows = buildOverviewRows({ address: null, buildArea: 104, floorAreas: s.floors.map((r) => r.area), total: s.total, totalTsubo: s.totalTsubo, totalFromTable: s.source === 'table', garageIncluded: s.garageIncluded });
    expect(rows.find((r) => r[0] === '延床面積')![1]).toBe('95.36 ㎡（28.84 坪）');
    expect(rows.find((r) => r[0] === '建築面積')![1]).toBe('104.00 ㎡（約 31.5 坪）');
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
  it('階を消すと、すぐ下の階が持つ「上の階の数え方のくせ」は持ち越さない', () => {
    const m = house({ 1: 55.61, 2: 39.75, total: 95.36 });
    m.floors[0].areaDrift = { self: -1, upper: -2, garage: 0 };
    removeFloor(m, 2);
    expect(m.floors[0].areaDrift).toEqual({ self: -1, upper: 0, garage: 0 });
  });
  it('番号を詰めると、面積表の階の番号も詰まる', () => {
    const m = house({ 1: 55.61, 3: 39.75 });
    m.floors[1].level = 3;
    expect(renumberFloors(m)).toBe(true);
    expect(m.report.areaTable).toEqual({ 1: 55.61, 2: 39.75 });
    expect(floorAreaSummary(m).floors.map((r) => r.area)).toEqual([55.61, 39.75]);
  });
});
