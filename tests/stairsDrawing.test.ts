// 階段の読み取り: 図面の線・文字から階段の範囲と向きを決める決まり（detectStairs・buildFloor）を、合成の図面で確かめる。
// どの決まりも、切り替え（globalThis.__NO_…）を入れると元の読みに戻り、ここの期待は成り立たなくなる。
// 図面はすべて合成（7,280 × 5,460 の 1 階の左上に階段。寸法は木造の半間の割）
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, splitStairRooms, type MmText, type PageMm } from '../src/parser/assemble';
import { detectStairs } from '../src/parser/stairs';
import { livingCheck } from '../src/parser/livingCheck';
import { pointInPolygon } from '../src/core/geometry';
import type { Seg } from '../src/parser/walls';
import type { BuildingModel, Floor, Stair, Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const WALL = '#808080';
const O = 5000;
const T = 106;
const fillSegs = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
/** 細い実線（段の線は 0.18） */
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.18): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - T / 2, O + Math.min(y0, y1) - T / 2, O + x0 + T / 2, O + Math.max(y0, y1) + T / 2) : rect(O + Math.min(x0, x1) - T / 2, O + y0 - T / 2, O + Math.max(x0, x1) + T / 2, O + y0 + T / 2);
const outer = () => [wallPoly(0, 0, 7280, 0), wallPoly(0, 5460, 7280, 5460), wallPoly(0, 0, 0, 5460), wallPoly(7280, 0, 7280, 5460)];
const LDK = (x = 4600) => [text('ＬＤＫ', x, 3200), text('（20.0帖）', x, 3600, 250)];

function page(walls: Vec2[][], strokes: Seg[], texts: MmText[]): PageMm {
  const segs: Seg[] = [...walls.flatMap((w) => fillSegs(w, WALL)), ...strokes];
  // 用紙の枠の代わり（縮尺の基準）
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' });
  return { pageIndex: 0, segs, arcs: [], texts: [...texts, text('1 階', 3000, 6500, 398), text('平 面 図', 4450, 6500, 398)], fills: [], masks: [], colorFills: walls.map((poly) => ({ poly, color: WALL })) };
}
const read = (pg: PageMm): Floor => {
  const plans = detectPlans([pg], []);
  expect(plans.length).toBe(1);
  const f = buildFloor(plans[0], 1, 0, []);
  splitStairRooms(f);
  return f;
};
/** 階段の範囲（図面の原点からの mm。10mm に丸める） */
const boxOf = (s: Stair) => [s.minX, s.minY, s.maxX, s.maxY].map((v) => Math.round((v - O) / 10) * 10);
const roomAt = (f: Floor, x: number, y: number) => f.rooms.find((r) => pointInPolygon(P(O + x, O + y), r.polygon));
/** 2 列の折り返し階段の段の線（西の列 x = 53〜850、東の列 x = 970〜1,767。y0 から 227.5 ごとに n 本ずつ） */
const lanes = (y0: number, n: number): Seg[] => {
  const out: Seg[] = [];
  for (let k = 0; k < n; k++) out.push(stroke(53, y0 + 227.5 * k, 850, y0 + 227.5 * k), stroke(970, y0 + 227.5 * k, 1767, y0 + 227.5 * k));
  return out;
};

const g = globalThis as Record<string, unknown>;
const SWITCHES = ['__NO_STAIR_RUN_CLOSURE', '__NO_WRAP_MARK_GUARD', '__NO_TRIMMED_SIDE_KEEP', '__NO_BAND_LINE_WEIGHT', '__NO_DEEP_LANDING', '__NO_UTURN_MARK_LANE', '__NO_STAIR_HALL_NAME_INSIDE', '__NO_STAIR_FRONT_HALL'];
afterEach(() => {
  for (const k of SWITCHES) delete g[k];
});

describe('コの字の、線が 3 本しか見えない脇の列を、向かいの脇の列と奥の列から同じ階段と読む（detectStairs）', () => {
  // 西の脇の列（横線 5 本）→ 奥の列（縦線 5 本）→ 東の脇の列（切断線の先で横線 3 本だけ）
  const segs = (): Seg[] => {
    const out: Seg[] = [];
    for (let k = 0; k <= 4; k++) out.push(stroke(0, 910 + 227.5 * k, 910, 910 + 227.5 * k), stroke(910 + 227.5 * k, 0, 910 + 227.5 * k, 910));
    for (let k = 0; k <= 2; k++) out.push(stroke(1820, 910 + 227.5 * k, 2730, 910 + 227.5 * k));
    return out;
  };
  const within = { minX: O - 1000, minY: O - 1000, maxX: O + 8000, maxY: O + 6000 };
  const widest = () => Math.max(...detectStairs(segs(), within).map((c) => c.maxX - c.minX));

  it('3 本の列まで入って、階段の幅は 2,730', () => {
    expect(Math.round(widest())).toBe(2730);
  });
  it('切り替え（__NO_STAIR_RUN_CLOSURE）で、3 本の列は階段に入らない（幅 1,820）', () => {
    g.__NO_STAIR_RUN_CLOSURE = true;
    expect(Math.round(widest())).toBe(1820);
  });
});

describe('列の端の升に UP の文字があり斜めの線が無ければ、そこは回り段の升ではなく昇り口の前の床', () => {
  // 北の帯（y = 0〜910）に、縦線 9 本の列（x = 2,730〜4,550）。西の升（1,820〜2,730）に UP の文字、東の升（4,550〜5,460）に回り段の斜めの線
  const pg = () => {
    const walls = [...outer(), wallPoly(2730, 910, 7280, 910), wallPoly(1820, 0, 1820, 910), wallPoly(5460, 0, 5460, 910)];
    const strokes: Seg[] = [];
    for (let k = 0; k <= 8; k++) strokes.push(stroke(2730 + 227.5 * k, 53, 2730 + 227.5 * k, 857));
    strokes.push(stroke(4550, 857, 5407, 53));
    return page(walls, strokes, [text('UP', 2275, 455, 200), ...LDK(3600)]);
  };
  it('階段は列の範囲のまま。昇り口は UP の文字の側（西）', () => {
    const [st] = read(pg()).stairs;
    expect(boxOf(st)).toEqual([2730, 50, 4550, 860]);
    expect(st.entry).toBe('w');
  });
  it('切り替え（__NO_WRAP_MARK_GUARD）で、昇り口の前の床まで階段になり、昇り口が反対になる', () => {
    g.__NO_WRAP_MARK_GUARD = true;
    const [st] = read(pg()).stairs;
    expect(st.minX - O).toBeLessThan(1900);
    expect(st.entry).toBe('e');
  });
});

describe('段の線が隣の造作の中まで引かれていて詰めた辺は、その先の壁まで広げない', () => {
  // コの字。東の脇の列の段の線が、幅 270 の棚（前面 x = 2,730、壁 x = 3,050）の中まで引かれている
  const pg = () => {
    const walls = [...outer(), wallPoly(3050, 0, 3050, 1820)];
    const strokes: Seg[] = [];
    for (let k = 0; k <= 4; k++) strokes.push(stroke(53, 910 + 227.5 * k, 910, 910 + 227.5 * k), stroke(910 + 227.5 * k, 53, 910 + 227.5 * k, 910), stroke(1820, 910 + 227.5 * k, 2997, 910 + 227.5 * k));
    strokes.push(stroke(2730, 910, 2730, 1820));
    return page(walls, strokes, [text('UP', 455, 2100, 200), ...LDK()]);
  };
  it('階段の東の縁は棚の前面（2,730）', () => {
    const [st] = read(pg()).stairs;
    expect(st.kind).toBe('uOpen');
    expect(boxOf(st)).toEqual([50, 50, 2730, 1820]);
  });
  it('切り替え（__NO_TRIMMED_SIDE_KEEP）で、棚の奥の壁まで階段になる', () => {
    g.__NO_TRIMMED_SIDE_KEEP = true;
    const [st] = read(pg()).stairs;
    expect(st.maxX - O).toBeGreaterThan(2950);
  });
});

describe('階段の横の帯の線が、段の線よりはっきり細ければ床の目地（階段の幅に入れない）', () => {
  // 折り返し（幅 1,820）の東に、壁（x = 2,730）までのホール。ホールの床の目地（横線 6 本）が階段の高さの範囲を通る
  const pg = (jointWidth: number) => {
    const walls = [...outer(), wallPoly(2730, 0, 2730, 2100)];
    const strokes: Seg[] = [...lanes(910, 6)];
    for (const y of [400, 700, 1000, 1300, 1600, 1900]) strokes.push(stroke(1830, y, 2677, y, jointWidth));
    return page(walls, strokes, [text('UP', 455, 2300, 200), ...LDK()]);
  };
  it('細い線（0.09）の帯は階段にしない。段の線と同じ太さ（0.18）なら、切断線の先の列として階段に入れる', () => {
    expect(boxOf(read(pg(0.09)).stairs[0])).toEqual([50, 50, 1770, 2050]);
    expect(Math.round(read(pg(0.18)).stairs[0].maxX - O)).toBeGreaterThan(2600);
  });
  it('切り替え（__NO_BAND_LINE_WEIGHT）で、細い線の帯も階段に入る', () => {
    g.__NO_BAND_LINE_WEIGHT = true;
    expect(Math.round(read(pg(0.09)).stairs[0].maxX - O)).toBeGreaterThan(2600);
  });
});

describe('2 列の段の先の、奥行のある踊り場（壁まで 1.2〜2.3m・両脇が壁・階段の外形の線が通る）まで階段にする', () => {
  // 段は y = 1,820〜2,958（6 本 × 2 列）。その北、外壁まで 1,767 が踊り場（階段の外形の縦線 4 本と、奥の横線）
  const pg = (name?: string) => {
    const walls = [...outer(), wallPoly(1820, 0, 1820, 3000)];
    const strokes: Seg[] = [...lanes(1820, 6)];
    for (const x of [110, 850, 970, 1710]) strokes.push(stroke(x, 110, x, 1820));
    strokes.push(stroke(110, 110, 1710, 110));
    return page(walls, strokes, [text('UP', 455, 3250, 200), ...(name ? [text(name, 910, 900)] : []), ...LDK()]);
  };
  it('踊り場まで階段（北の縁が外壁まで伸びる）', () => {
    const [st] = read(pg()).stairs;
    expect(st.kind).toBe('u');
    expect(boxOf(st)).toEqual([50, 60, 1770, 2960]);
  });
  it('その区画に部屋の名前があれば、踊り場にしない', () => {
    // 名前の文字の手前で止まる（外壁 y = 60 までは伸びない）
    expect(Math.round(read(pg('納戸')).stairs[0].minY - O)).toBeGreaterThan(800);
  });
  it('切り替え（__NO_DEEP_LANDING）で、段の線の並ぶ所だけが階段になる', () => {
    g.__NO_DEEP_LANDING = true;
    expect(boxOf(read(pg()).stairs[0])).toEqual([50, 1820, 1770, 2960]);
  });
});

describe('折り返し階段の回る向きを、昇り口の前の UP の文字のある列から決める（buildFloor）', () => {
  const pg = (upX: number) => page([...outer(), wallPoly(1820, 0, 1820, 2047)], lanes(910, 6), [text('UP', upX, 2300, 200), ...LDK()]);
  it('UP が東の列の前なら左へ、西の列の前なら右へ折り返す（昇り口は南）', () => {
    expect(read(pg(1365)).stairs[0]).toMatchObject({ kind: 'u', entry: 's', turn: 'left' });
    expect(read(pg(455)).stairs[0]).toMatchObject({ kind: 'u', entry: 's', turn: 'right' });
  });
  it('切り替え（__NO_UTURN_MARK_LANE）で、回る向きは決めない', () => {
    g.__NO_UTURN_MARK_LANE = true;
    expect(read(pg(1365)).stairs[0].turn).toBeUndefined();
  });
});

describe('「ホール」の名前が階段の範囲の中に書かれていても、階段の前の床はホールとして残す', () => {
  // 階段とその前の廊下（〜y = 4,000）が 1 つの区画。「ホール」の文字は段の線の上に書かれている
  const pg = () => page([...outer(), wallPoly(1820, 0, 1820, 4000), wallPoly(0, 4000, 1820, 4000)], lanes(910, 6), [text('UP', 455, 2300, 200), text('ホール', 910, 1500), ...LDK()]);
  it('階段と、その前のホールに分かれる', () => {
    const f = read(pg());
    expect(roomAt(f, 910, 1000)).toMatchObject({ type: 'stairs' });
    expect(roomAt(f, 910, 3000)).toMatchObject({ type: 'hall', name: 'ホール' });
    expect(roomAt(f, 910, 3000)!.area).toBeLessThan(4.2);
  });
  it('切り替え（__NO_STAIR_HALL_NAME_INSIDE）で、階段ごと 1 つの「ホール」のまま', () => {
    g.__NO_STAIR_HALL_NAME_INSIDE = true;
    const f = read(pg());
    expect(f.rooms.some((r) => r.type === 'stairs')).toBe(false);
    expect(roomAt(f, 910, 1000)).toMatchObject({ type: 'hall' });
  });
});

describe('昇り口の前の床が、狭い口でつながった収納の区画に入っていたら、ホールとして分ける', () => {
  // 階段の前の廊下（y = 2,047〜3,500）と、その東・南を L 字に回る「土間収納」。間の壁の角（R の角）が読めず、500 角のすき間でつながっている
  const pg = () =>
    page(
      [...outer(), wallPoly(1820, 0, 1820, 3000), wallPoly(0, 3500, 1320, 3500), wallPoly(0, 4000, 3640, 4000), wallPoly(1820, 2100, 3640, 2100), wallPoly(3640, 2100, 3640, 4000)],
      lanes(910, 6),
      [text('UP', 455, 2300, 200), text('土間収納', 2730, 3050), ...LDK(5400)],
    );
  const mouthIssue = (f: Floor) => livingCheck({ name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel).filter((i) => /昇り口.*に向いています/.test(i.title));

  it('昇り口の前は「ホール」になり、収納は名前のある側だけ。昇り口の指摘は出ない', () => {
    const f = read(pg());
    expect(roomAt(f, 910, 2700)).toMatchObject({ type: 'hall', inferred: true });
    expect(roomAt(f, 2730, 3050)).toMatchObject({ type: 'storage', name: '土間収納' });
    expect(roomAt(f, 2730, 3050)!.area).toBeLessThan(5.5);
    expect(mouthIssue(f)).toEqual([]);
  });
  it('切り替え（__NO_STAIR_FRONT_HALL）で、昇り口の前まで収納のまま（昇り口が収納に向く指摘が出る）', () => {
    g.__NO_STAIR_FRONT_HALL = true;
    const f = read(pg());
    expect(roomAt(f, 910, 2700)).toMatchObject({ type: 'storage' });
    expect(mouthIssue(f).length).toBe(1);
  });
});
