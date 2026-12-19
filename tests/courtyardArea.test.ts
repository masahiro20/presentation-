// 空に開いた区画（中庭の真上の、床も屋根も無い区画）は、延床・施工床面積・見積の数量に入れず、平面図では部屋ではなく中庭／吹抜として描く。
// 3D（src/core/courtyard.ts の openCourtyards）と同じ判定で数える
import { describe, expect, it } from 'vitest';
import { floorAreaOf, floorAreaSummary } from '../src/core/floorArea';
import { displayBuildArea, takeoff, type TakeoffOptions } from '../src/estimate/areas';
import { computeEstimate, newChoice } from '../src/estimate/calc';
import { floorPlanSvg } from '../src/drawings/plan';
import type { BuildingModel, Floor, Room, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, extra: Partial<Room> = {}): Room => ({
  id,
  name,
  type,
  polygon: rect(x0, y0, x1, y1),
  area: ((x1 - x0) * (y1 - y0)) / 1e6,
  labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  ...extra,
});
const wall = (id: string, ax: number, ay: number, bx: number, by: number, exterior: boolean): Wall => ({
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: exterior ? 160 : 130,
  exterior,
  ...(exterior ? { outsideSign: -1 as const } : {}),
});
const floor = (level: number, outline: Vec2[][], rooms: Room[], walls: Wall[]): Floor => ({
  level,
  elevation: 500 + (level - 1) * 2900,
  height: 2900,
  ceilingHeight: 2400,
  walls,
  openings: [],
  rooms,
  outline,
  stairs: [],
});
const modelOf = (floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } });
const opts: TakeoffOptions = { grade: 'P', eavesMm: 600, pitch: 3, roofType: 'gable', solido: 'none' };

// ロの字の家: 外形 10,920 × 9,100（99.372 ㎡）、中庭 3,640 角（13.2496 ㎡）。まわりの部屋は 86.1224 ㎡
const W = 10920;
const D = 9100;
const C = { x0: 3640, y0: 2730, x1: 7280, y1: 6370 };
const outer = (p: string): Wall[] => [wall(p + 'n', 0, 0, W, 0, true), wall(p + 'e', W, 0, W, D, true), wall(p + 's', W, D, 0, D, true), wall(p + 'w', 0, D, 0, 0, true)];
const courtWalls = (p: string, exterior: boolean): Wall[] => [
  wall(p + 'cn', C.x0, C.y0, C.x1, C.y0, exterior),
  wall(p + 'ce', C.x1, C.y0, C.x1, C.y1, exterior),
  wall(p + 'cs', C.x1, C.y1, C.x0, C.y1, exterior),
  wall(p + 'cw', C.x0, C.y1, C.x0, C.y0, exterior),
];
const ring = (p: string): Room[] => [
  room(p + 'N', 'ＬＤＫ', 'ldk', 0, 0, W, C.y0),
  room(p + 'S', '主寝室', 'bedroom', 0, C.y1, W, D),
  room(p + 'W', 'ホール', 'hall', 0, C.y0, C.x0, C.y1),
  room(p + 'E', '和室', 'japanese', C.x1, C.y0, W, C.y1),
];
const RING = 86.1224;
/** 1 階: 中庭は外形の穴 */
const f1 = (): Floor => floor(1, [rect(0, 0, W, D), rect(C.x0, C.y0, C.x1, C.y1)], [...ring('1'), room('1C', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1)], [...outer('1'), ...courtWalls('1', true)]);
/** 2 階: 中庭の真上を壁で囲んだ区画（外形は四角のまま。図面に室名が無く、読み取りが隣から名前を推定した） */
const f2 = (above: Room): Floor => floor(2, [rect(0, 0, W, D)], [...ring('2'), above], [...outer('2'), ...courtWalls('2', false)]);
const blankAbove = () => room('2X', 'ＷＩＣ', 'closet', C.x0, C.y0, C.x1, C.y1, { inferred: true });

describe('中庭の真上の、空に開いた区画は床として数えない', () => {
  it('室名の無い区画（読み取りが名前を推定した）は、2 階の床面積に入らない', () => {
    const m = modelOf([f1(), f2(blankAbove())]);
    expect(floorAreaOf(m.floors[1], m.floors)).toBeCloseTo(RING, 2);
    expect(floorAreaOf(m.floors[0], m.floors)).toBeCloseTo(RING, 2);
  });

  it('見積の延床・施工床面積に入らない（吹抜の内部足場にも数えない）', () => {
    for (const above of [blankAbove(), room('2X', '吹抜', 'void', C.x0, C.y0, C.x1, C.y1)]) {
      const a = takeoff(modelOf([f1(), f2(above)]), opts);
      expect(a.floor2).toBeCloseTo(RING, 1);
      expect(a.totalArea).toBeCloseTo(RING * 2, 1);
      expect(a.voidArea).toBe(0);
      expect(a.constArea).toBeCloseTo(RING * 2, 1);
    }
  });

  it('屋根の下の天井に中庭を数えない・中庭に面した外壁を拾う。見積の金額は、中庭の上が部屋として数えられていたときより下がる', () => {
    const open = takeoff(modelOf([f1(), f2(blankAbove())]), opts);
    // 比べる相手: 中庭の真上に、名前のある部屋（洋室）が載る家（屋根のある庭。2 階の床は 99.372 ㎡）
    const roofed = takeoff(modelOf([f1(), f2(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1))]), opts);
    expect(roofed.floor2).toBeCloseTo(99.37, 1);
    // 断熱（屋根の下の天井＋外気に接する床）は、まわりの部屋の上だけ（中庭の上の天井も、中庭に張り出す床も無い）
    expect(open.insulArea).toBeCloseTo(RING, 0);
    expect(roofed.insulArea).toBeCloseTo(99.37 + 13.25, 0);
    // 中庭の 4 辺（14.56 m）× 2 階の階高 2.9 m が外壁に加わる
    expect(open.extWall - roofed.extWall).toBeCloseTo(14.56 * 2.9, 0);
    expect(computeEstimate(open, newChoice('P', open)).total).toBeLessThan(computeEstimate(roofed, newChoice('P', roofed)).total);
  });

  it('2 階の中庭のデッキ（床はあるが屋根なし）は延床に入れない（バルコニーと同じ）', () => {
    // 1 階はふつうの四角い家、2 階のまん中に方眼で用途を「中庭」にしたデッキ
    const g1 = floor(1, [rect(0, 0, W, D)], [room('1A', 'ＬＤＫ', 'ldk', 0, 0, W, D)], outer('1'));
    const g2 = f2(room('2C', '洋室', 'balcony', C.x0, C.y0, C.x1, C.y1, { court: true }));
    const m = modelOf([g1, g2]);
    expect(floorAreaOf(m.floors[1], m.floors)).toBeCloseTo(RING, 2);
    const a = takeoff(m, opts);
    expect(a.floor2).toBeCloseTo(RING, 1);
    expect(a.totalArea).toBeCloseTo(99.37 + RING, 1);
    // デッキの下の 1 階には屋根を掛けない（デッキの床が下の階の屋根の代わり。屋根・天井の断熱に数えない）
    expect(a.insulArea).toBeCloseTo(RING, 0);
  });

  it('中庭の無い家の数量は変わらない', () => {
    const g1 = floor(1, [rect(0, 0, W, D)], [room('1A', 'ＬＤＫ', 'ldk', 0, 0, W, D)], outer('1'));
    const g2 = floor(2, [rect(0, 0, W, D)], [room('2A', '洋室', 'bedroom', 0, 0, W, D)], outer('2'));
    const a = takeoff(modelOf([g1, g2]), opts);
    expect(a.totalArea).toBeCloseTo(198.74, 1);
    expect(a.voidArea).toBe(0);
  });
});

describe('平面図（清書）', () => {
  it('中庭の真上の区画は部屋として描かず、中庭として書く。面積表の延床にも入らない', () => {
    const m = modelOf([f1(), f2(blankAbove())]);
    const svg = floorPlanSvg(m, m.floors[1], { sheet: { project: 'テスト邸', drawing: '2階平面図', date: '2026.12.18', designer: '' } });
    expect(svg).not.toContain('ＷＩＣ');
    expect(svg).toMatch(/中庭/);
    // 延床 = 86.12 × 2
    expect(svg).toContain('172.24');
  });
});

// 延床の表示（core/floorArea.ts の floorAreaSummary）: 図面の面積表があればその値、無ければ形から数えた値（中庭の真上は入れない）
describe('延床の表示と中庭の真上', () => {
  const withTable = (t: Record<number, number> & { total?: number; build?: number }, atRead?: Record<number, number>): BuildingModel => {
    const m = modelOf([f1(), f2(blankAbove())]);
    m.report.areaTable = t;
    if (atRead) m.report.areaCountAtRead = atRead;
    return m;
  };

  it('面積表が無い: 形から数える。中庭の真上の区画は延床にも、吹抜・屋外の内訳にも入れない', () => {
    const s = floorAreaSummary(modelOf([f1(), f2(blankAbove())]));
    expect(s.source).toBe('count');
    expect(s.floors[1].area).toBeCloseTo(RING, 2);
    expect(s.total).toBeCloseTo(RING * 2, 2);
    // 2 階の内訳: 外した区画は吹抜でも屋外でもない（もう無い）
    expect(s.floors[1].voids).toBe(0);
    expect(s.floors[1].outdoor).toBe(0);
    // 中庭の真上を「吹抜」と読んだ区画も、吹抜の内訳に入れない（空に開いていて、家の中の吹抜ではない）
    const v = floorAreaSummary(modelOf([f1(), f2(room('2X', '吹抜', 'void', C.x0, C.y0, C.x1, C.y1))]));
    expect(v.floors[1].area).toBeCloseTo(RING, 2);
    expect(v.voids).toBe(0);
    // 建築面積: 中庭（外形の穴）を引いた 86.12 ㎡（50mm の格子で数えるので小数 1 桁までは合わない。引かなければ 99.37）
    expect(displayBuildArea(modelOf([f1(), f2(blankAbove())])).area).toBeCloseTo(RING, 0);
  });

  it('面積表が中庭を入れていない（形から数えた値と合う）: 面積表の値を出し、見積にも使う', () => {
    const m = withTable({ 1: 86.12, 2: 86.12, total: 172.24 });
    const s = floorAreaSummary(m);
    expect(s.source).toBe('table');
    expect(s.total).toBeCloseTo(172.24, 2);
    expect(s.mismatch).toBe(false);
    expect(takeoff(m, opts).floor2).toBeCloseTo(86.12, 2);
  });

  it('面積表と、中庭を外して数えた値が食い違う（面積表が中庭の真上を床に入れている）: 表示は面積表の値で差を知らせ、見積は形から数えた値', () => {
    const m = withTable({ 1: 86.12, 2: 99.37, total: 185.49 });
    const s = floorAreaSummary(m);
    expect(s.floors[1].area).toBeCloseTo(99.37, 2);
    expect(s.floors[1].counted).toBeCloseTo(RING, 2);
    expect(s.floors[1].mismatch).toBe(true);
    expect(s.mismatch).toBe(true);
    expect(takeoff(m, opts).floor2).toBeCloseTo(RING, 1);
  });
});
