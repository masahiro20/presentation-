// 地下つきの家の面積・階の呼び方・地下の階高:
// 面積表の地下の行を読む、延床（表示・見積・資料）に地下の階を入れる、「0階」と出さない、地下の階高を立面図の地盤の線から読む
import { afterEach, describe, expect, it } from 'vitest';
import { floorAreaSummary, totalAreaLine } from '../src/core/floorArea';
import { floorCountLabel, floorName, markBasement, settleBasement, storeysLabel } from '../src/core/basement';
import { buildOverviewRows } from '../src/core/deckOverview';
import { unknownsOf } from '../src/core/readiness';
import { takeoff, AREA_FIELDS } from '../src/estimate/areas';
import { looksLikeRoomName, readAreaTable, type MmText, type PageMm } from '../src/parser/assemble';
import { applyElevationHeights, describeElevationHeights, readBasementHeight, readElevationHeights } from '../src/parser/elevationText';
import { chooseEntrance } from '../src/parser/entranceChoice';
import { readingScore } from '../src/parser/readingScore';
import type { RawSegment, RawText } from '../src/parser/pdfExtract';
import type { BuildingModel, Floor, Opening, ParseReport, Room, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
const FLAGS = ['__NO_BASEMENT_AREA_ROW', '__NO_BASEMENT_FLOOR_AREA', '__NO_UNIT_LABELS', '__NO_COURT_ENTRANCE_RANK', '__NO_ELEV_BASEMENT'];
afterEach(() => {
  for (const k of FLAGS) delete G[k];
});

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
const floor = (level: number, outline: Vec2[], rooms: Room[]): Floor => ({ level, elevation: level < 1 ? -2400 : 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, outline: [outline], rooms, walls: [], openings: [], stairs: [] });
const report = (areaTable?: ParseReport['areaTable']): ParseReport => ({ pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {}, ...(areaTable ? { areaTable } : {}) });
const OPTS = { grade: 'P' as const, eavesMm: 100, pitch: 0.5, roofType: 'shed' as const, solido: 'none' as const };

/**
 * 地下 1 階 10 × 6 m: 車庫 50（ビルトイン）＋ 階段・玄関 10。1 階 10 × 8 m = 80。2 階 10 × 5 m = 50。
 * withGarageRow: 面積表の地下の行に車庫を入れる書き方（60）か、入れない書き方（4.17 のような小さな値。ここでは 10 を 4 に縮めた形）か
 */
function house(table?: ParseReport['areaTable'], stairB = 10): BuildingModel {
  const w = stairB / 6; // 階段・玄関の幅 (m)
  const b = floor(0, rect(0, 0, 10000, 6000), [room('車庫', 'garage', rect(0, 0, 10000 - w * 1000, 6000), { garageKind: 'builtin' }), room('階段', 'stairs', rect(10000 - w * 1000, 0, 10000, 6000))]);
  const f1 = floor(1, rect(0, 0, 10000, 8000), [room('LDK', 'ldk', rect(0, 0, 10000, 8000))]);
  const f2 = floor(2, rect(0, 0, 10000, 5000), [room('洋室', 'bedroom', rect(0, 0, 10000, 5000))]);
  return { name: 't', floors: [b, f1, f2], northAngleDeg: 0, report: report(table) };
}

const mt = (str: string, x: number, y: number): MmText => ({ str, x, y, size: 300, angle: 0 });
const page = (texts: MmText[]): PageMm => ({ pageIndex: 0, segs: [], arcs: [], texts, fills: [] }) as unknown as PageMm;

describe('面積表の地下の行', () => {
  const rows = (label: string) => page([mt(label, 0, 0), mt('55.48', 2000, 0), mt('1階', 0, 500), mt('162.51', 2000, 500), mt('2階', 0, 1000), mt('89.43', 2000, 1000), mt('延床面積', 0, 1500), mt('307.42', 2000, 1500)]);
  it('「地下1階」「B1階」「B1F」「地階」の行を、地下 1 階（階の番号 0）の値として読む', () => {
    for (const label of ['地下1階', '地下１階', 'B1階', 'Ｂ１Ｆ', '地階']) {
      const t = readAreaTable([rows(label)]);
      expect(t[0], label).toBe(55.48);
      expect(t[1]).toBe(162.51);
      expect(t.total).toBe(307.42);
    }
  });
  it('「B1」だけ（面積を計算する領域の記号）は階の行にしない', () => {
    expect(readAreaTable([rows('B1')])[0]).toBeUndefined();
  });
  it('決まりを切ると地下の行は読まれない', () => {
    G.__NO_BASEMENT_AREA_ROW = true;
    expect(readAreaTable([rows('地下1階')])[0]).toBeUndefined();
  });
});

describe('延床に地下の階を入れる（表示・見積・資料でそろえる）', () => {
  it('車庫を入れた面積表（地下 60 ＋ 1 階 80 ＋ 2 階 50 = 190）: 表示は面積表のまま、見積は車庫だけ抜いた値', () => {
    const m = house({ 0: 60, 1: 80, 2: 50, total: 190 });
    const s = floorAreaSummary(m);
    expect(s.source).toBe('table');
    expect(s.total).toBeCloseTo(190, 2);
    expect(s.floors.find((r) => r.level === 0)!.area).toBeCloseTo(60, 2);
    expect(s.garageIncluded).toBeCloseTo(50, 1);
    const a = takeoff(m, OPTS);
    expect(a.floorB).toBeCloseTo(10, 1);
    // 地下の車庫は RC の躯体で数える（施工面積＝木造の単価の掛かる面積に入れない。記録 57 番）
    expect(a.garageArea).toBe(0);
    expect(a.rcGarage).toBeCloseTo(50, 1);
    // 見積の延床 = 表示の延床 − 車庫（車庫は床面積に入れず施工面積に、の決まり）
    expect(a.totalArea).toBeCloseTo(s.total - a.rcGarage!, 1);
  });

  it('車庫を入れない面積表（地下 4.17 ＋ 1 階 80 ＋ 2 階 50 = 134.17）: 5㎡ 以下の地下の行も、表の足し算が合えば使う。表示と見積の延床が同じ', () => {
    const m = house({ 0: 4.17, 1: 80, 2: 50, total: 134.17 }, 4.2);
    const s = floorAreaSummary(m);
    expect(s.source).toBe('table');
    expect(s.total).toBeCloseTo(134.17, 2);
    expect(s.floors.find((r) => r.level === 0)!.area).toBeCloseTo(4.17, 2);
    expect(s.garageIncluded).toBe(0);
    expect(totalAreaLine(s)).toContain('134.17');
    const a = takeoff(m, OPTS);
    expect(a.floorB).toBeCloseTo(4.17, 2);
    expect(a.totalArea).toBeCloseTo(134.17, 2);
    expect(a.totalArea).toBeCloseTo(s.total, 2);
  });

  it('表の足し算が合わない小さな数字（別の数字の読み違い）は使わない', () => {
    const m = house({ 0: 4.17, 1: 80, 2: 50, total: 140 }, 4.2);
    const s = floorAreaSummary(m);
    expect(s.floors.find((r) => r.level === 0)!.source).not.toBe('table');
  });

  it('面積表が無いときも、見積の延床に地下の階（車庫を除く）が入る', () => {
    const a = takeoff(house(), OPTS);
    expect(a.floorB).toBeCloseTo(10, 1);
    expect(a.totalArea).toBeCloseTo(10 + 80 + 50, 1);
    expect(a.totalTsubo).toBeCloseTo(140 * 0.3025, 1);
  });

  it('決まりを切ると、見積の延床は地上の階だけに戻る（清書の面積表と食い違う）', () => {
    G.__NO_BASEMENT_FLOOR_AREA = true;
    const a = takeoff(house({ 0: 60, 1: 80, 2: 50, total: 190 }), OPTS);
    expect(a.floorB).toBe(0);
    expect(a.totalArea).toBeCloseTo(130, 1);
  });

  it('決まりを切ると、小さな地下の行は使われない', () => {
    G.__NO_BASEMENT_AREA_ROW = true;
    const s = floorAreaSummary(house({ 0: 4.17, 1: 80, 2: 50, total: 134.17 }, 4.2));
    expect(s.floors.find((r) => r.level === 0)!.area).not.toBeCloseTo(4.17, 2);
  });

  it('地下の無い家は今までどおり（floorB は 0、延床 = 1〜3 階）', () => {
    const m = house();
    m.floors = m.floors.filter((f) => f.level >= 1);
    const a = takeoff(m, OPTS);
    expect(a.floorB).toBe(0);
    expect(a.totalArea).toBeCloseTo(130, 1);
    expect(AREA_FIELDS.some((f) => f.key === 'floorB')).toBe(true);
  });

  it('読み取りの点数: 地下の階は、車庫を入れた値・入れない値のうち面積表に近い方と比べる（車庫を入れた面積表で減点しない）', () => {
    const withGarage = readingScore(house({ 0: 60, 1: 80, 2: 50, total: 190 }));
    const withoutGarage = readingScore(house({ 0: 10, 1: 80, 2: 50, total: 140 }));
    expect(withGarage.score).toBe(withoutGarage.score);
  });
});

describe('階の呼び方: 「0階」と出さない', () => {
  it('階数の言い方', () => {
    const m = house();
    expect(storeysLabel(m)).toBe('地下1階・地上2階建て');
    expect(storeysLabel([1, 2], ' ')).toBe('2 階建て');
    expect(floorCountLabel(m)).toBe('地下1階＋2階');
    expect(storeysLabel([1, 2])).toBe('2階建て');
    expect(floorCountLabel({ floors: [{ level: 1 }, { level: 2 }, { level: 3 }] })).toBe('3階');
    expect(floorName(0)).toBe('地下1階');
  });

  it('建築概要（提案資料）: 規模と階別の床面積の行に「0階」が出ない', () => {
    const m = house({ 0: 60, 1: 80, 2: 50, total: 190 });
    const s = floorAreaSummary(m);
    const rowsOut = buildOverviewRows({ buildArea: 80, floorLevels: s.floors.map((r) => r.level), floorAreas: s.floors.map((r) => r.area), total: s.total } as never);
    const text = rowsOut.map((r) => r.join(' ')).join('\n');
    expect(text).not.toMatch(/0階/);
    expect(text).toContain('地下1階');
    expect(text).not.toContain('3階建て');
  });
});

describe('室名ではない注記', () => {
  it('数字＋単位だけの注記（角度・勾配・台数・面積）は室名にしない', () => {
    for (const s of ['16度', '4寸', '2台', '12.5㎡', '30坪', '14段']) expect(looksLikeRoomName(s), s).toBe(false);
    for (const s of ['洋室', 'LDK', '2階ホール', '車庫', '納戸2']) expect(looksLikeRoomName(s), s).toBe(true);
  });
  it('決まりを切ると室名になる', () => {
    G.__NO_UNIT_LABELS = true;
    expect(looksLikeRoomName('16度')).toBe(true);
  });
});

describe('玄関ドア: 中庭へ出る戸より、外に面した親子ドア', () => {
  const wall = (id: string, a: Vec2, b: Vec2, outsideSign: 1 | -1): Wall => ({ id, a, b, thickness: 160, exterior: true, outsideSign });
  const ent = (id: string, wallId: string, t0: number, w: number, extra: Partial<Opening> = {}): Opening => ({ id, wallId, kind: 'entrance', t0, t1: t0 + w, sill: 0, height: 2200, hingeAtStart: true, confidence: 0.95, ...extra });
  /** 母屋のホール（0..6000 × 0..4000）の北の外壁に親子ドア。離れの小さな「玄関」（8000..10000 × 0..2000）から西の中庭（6000..8000）へ出る片開き戸 */
  const build = () => {
    const rooms = [
      { ...room('ホール', 'hall', rect(0, 0, 6000, 4000)), id: 'h' },
      { ...room('中庭', 'balcony', rect(6000, 0, 8000, 4000)), id: 'c' },
      { ...room('玄関', 'entrance', rect(8000, 0, 10000, 2000)), id: 'e' },
    ];
    const walls = [wall('n', { x: 0, y: 0 }, { x: 6000, y: 0 }, -1), wall('cw', { x: 8000, y: 0 }, { x: 8000, y: 2000 }, 1)];
    const openings = [ent('main', 'n', 2000, 1200, { leaf: 'oyako' } as Partial<Opening>), ent('court', 'cw', 500, 800)];
    return { walls, openings, rooms, outline: [rect(0, 0, 6000, 4000), rect(8000, 0, 10000, 2000)] };
  };
  it('親子ドアが玄関ドア、中庭へ出る戸は勝手口', () => {
    const f = build();
    chooseEntrance(f);
    expect(f.openings.find((o) => o.id === 'main')!.service).toBeFalsy();
    expect(f.openings.find((o) => o.id === 'main')!.kind).toBe('entrance');
    const c = f.openings.find((o) => o.id === 'court')!;
    expect(c.service === true || c.kind !== 'entrance').toBe(true);
  });
  it('決まりを切ると、中庭へ出る戸が玄関ドアになる（直す前）', () => {
    G.__NO_COURT_ENTRANCE_RANK = true;
    const f = build();
    chooseEntrance(f);
    expect(f.openings.find((o) => o.id === 'main')!.service).toBe(true);
  });
  it('中庭へ出る戸しか無ければ、その戸が玄関ドアのまま', () => {
    const f = build();
    f.openings = f.openings.filter((o) => o.id === 'court');
    chooseEntrance(f);
    expect(f.openings[0].kind).toBe('entrance');
    expect(f.openings[0].service).toBeFalsy();
  });
});

describe('地下の階高を立面図の地盤の線から読む', () => {
  const K = 35; // mm / pt（1/100 の図を A3 に縮めた程度）
  const tx = (str: string, cx: number, cy: number, size = 8): RawText => ({ str, cx, cy, size, width: str.length * size, angle: 0 }) as RawText;
  const sg = (x0: number, y0: number, x1: number, y1: number, color = '#000000', extra: Partial<RawSegment> = {}): RawSegment => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.3, dashed: false, source: 'stroke', color, ...extra }) as RawSegment;
  /**
   * 立面図 1 面: 右に「1階FL」「2階FL」の文字と下線（高さの印）、左に「GL」。建物は x0..x0+300pt。
   * GL より depth mm 下（1 階の床から）に、低い側の地面の線と、そこから立ち上がる地下の外壁の線
   */
  const view = (x0: number, y1: number, depth: number | null): { texts: RawText[]; segments: RawSegment[] } => {
    const y2 = y1 - 3000 / K;
    const yGl = y1 + 600 / K;
    const texts = [tx('南側 立面図', x0 + 150, y1 + 200), tx('2階ＦＬ', x0 + 340, y2 - 4), tx('1階ＦＬ', x0 + 340, y1 - 4), tx('ＧＬ', x0 - 30, yGl - 4), tx('3,000（階高）', x0 + 380, (y1 + y2) / 2), tx('600', x0 + 380, y1 + 8)];
    const segments = [
      sg(x0 + 332, y2, x0 + 348, y2),
      sg(x0 + 332, y1, x0 + 348, y1),
      sg(x0 - 40, yGl, x0 - 20, yGl),
      // GL の線（高い側）と建物の外壁
      sg(x0 - 10, yGl, x0 + 120, yGl),
      sg(x0, yGl, x0, y2 - 80),
      sg(x0 + 300, y2 - 80, x0 + 300, depth == null ? yGl : y1 + depth / K),
      sg(x0, y2 - 80, x0 + 300, y2 - 80),
    ];
    if (depth != null) {
      const yb = y1 + depth / K;
      // 低い側の地面の線と、地下の外壁（地面から GL より上まで）
      segments.push(sg(x0 + 120, yb, x0 + 330, yb), sg(x0 + 120, yb, x0 + 120, yGl));
    }
    // 図の下に置かれた表（面積表など）の線: 長い横線だが、GL まで届く縦線は無い
    segments.push(sg(x0, y1 + 5200 / K, x0 + 300, y1 + 5200 / K), sg(x0 + 50, y1 + 4700 / K, x0 + 50, y1 + 5200 / K), sg(x0, y1 + 4700 / K, x0 + 300, y1 + 4700 / K));
    return { texts, segments };
  };
  const merge = (...vs: { texts: RawText[]; segments: RawSegment[] }[]) => ({ texts: vs.flatMap((v) => v.texts), segments: vs.flatMap((v) => v.segments) });
  const ELEV = { storyHeights: [3000], floor1: 600 };

  it('2 面で同じ深さの地盤の線が読めたら、1 階の床からの深さを地下の階高にする（10mm 単位）', () => {
    const pages = [merge(view(100, 300, 3640), view(600, 300, 3640))];
    const r = readBasementHeight(pages, ELEV);
    expect(r).not.toBeNull();
    expect(Math.abs(r!.height - 3640)).toBeLessThanOrEqual(10);
    expect(r!.lines).toBe(2);
    expect(readElevationHeights(pages)!.basementHeight).toBe(r!.height);
  });

  it('1 面だけ・2 面で深さが違う・GL より下に地盤の線が無い図は読まない（既定のまま確かめてもらう）', () => {
    expect(readBasementHeight([view(100, 300, 3640)], ELEV)).toBeNull();
    expect(readBasementHeight([merge(view(100, 300, 3640), view(600, 300, 3000))], ELEV)).toBeNull();
    expect(readBasementHeight([merge(view(100, 300, null), view(600, 300, null))], ELEV)).toBeNull();
    // 線の無い（文字だけの）ページ・立面図でないページ
    expect(readBasementHeight([{ texts: view(100, 300, 3640).texts }], ELEV)).toBeNull();
  });

  it('決まりを切ると読まない', () => {
    G.__NO_ELEV_BASEMENT = true;
    const pages = [merge(view(100, 300, 3640), view(600, 300, 3640))];
    expect(readBasementHeight(pages, ELEV)).toBeNull();
    expect(readElevationHeights(pages)!.basementHeight).toBeUndefined();
  });

  it('読めた階高を地下 1 階に当て、床は 1 階の床から下げる。未確定の項目の根拠が「立面図から読んだ」に変わる', () => {
    const m = house();
    const elev = { storyHeights: [3000, 2800], floor1: 600, basementHeight: 3640 };
    const summary = applyElevationHeights(m.floors, elev);
    settleBasement(m);
    m.heights = { source: 'elevation', ...elev };
    const b = m.floors.find((f) => f.level === 0)!;
    expect(b.height).toBe(3640);
    expect(b.elevation).toBe(600 - 3640);
    expect(b.ceilingHeight).toBeGreaterThanOrEqual(3140);
    expect(summary).toContain('地下の階高 3640');
    expect(describeElevationHeights(elev, true)).toContain('地下の階高 3640');
    // 地下の無い家に当てたときの要約には出さない
    const flat = house();
    flat.floors = flat.floors.filter((f) => f.level >= 1);
    expect(applyElevationHeights(flat.floors, elev)).not.toContain('地下');
    const u = unknownsOf(m).find((x) => x.key === 'basement')!;
    expect(u.basis).toContain('立面図');
    expect(u.confidence).toBeGreaterThan(0.5);
    // 担当者が階高を直したら、読んだ値ではなくなる
    b.height = 3000;
    expect(unknownsOf(m).find((x) => x.key === 'basement')!.basis).not.toContain('立面図の地盤の線');
  });

  it('読めていない家は、標準の階高のまま確かめてもらう', () => {
    const m = house();
    settleBasement(m);
    const u = unknownsOf(m).find((x) => x.key === 'basement')!;
    expect(u.confidence).toBe(0.5);
    expect(u.basis).not.toContain('立面図の地盤の線');
  });

  it('あとから「地下にする」を押した階にも、立面図から読めていた階高を当てる', () => {
    const m = house();
    m.floors = [floor(1, rect(0, 0, 10000, 6000), [room('車庫', 'garage', rect(0, 0, 10000, 6000), { garageKind: 'builtin' })]), floor(2, rect(0, 0, 10000, 8000), [room('LDK', 'ldk', rect(0, 0, 10000, 8000))])];
    m.heights = { source: 'elevation', storyHeights: [3000], floor1: 600, basementHeight: 3640 };
    expect(markBasement(m, 1)).toBe(true);
    const b = m.floors.find((f) => f.level === 0)!;
    expect(b.height).toBe(3640);
  });
});
