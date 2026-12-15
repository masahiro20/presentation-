// 柱の印（壁の中の □）を「短い壁」にしない。
// ARCHITREND の平面図は、壁の中の柱を壁厚ほどの正方形の塗りで描く。その 2 辺を「長さ 10cm の壁」として読んでいて、
// 格子へ寄せると 455 に伸び、通り芯が格子の半分の位置にある壁（車庫の壁など）では外壁の両側へ「ひれ」になって出ていた。
// 細長い塗りで描かれた袖壁・控え壁は、短くても壁のまま残す
import { afterEach, describe, expect, it } from 'vitest';
import { absorbPostMarks, squareMarksOf, type SquareMark } from '../src/parser/postMarks';
import { assembleModel, snapFloorWalls, type MmText, type PageMm } from '../src/parser/assemble';
import type { ModuleFit } from '../src/parser/module';
import type { Seg } from '../src/parser/walls';
import type { Floor, Opening, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const T = 106;
const H = T / 2;
const GRAY = '#808080';
const BEIGE = '#eedbbb';
const wall = (id: string, x0: number, y0: number, x1: number, y1: number, extra: Partial<Wall> = {}): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: T, exterior: false, ...extra });
/** 柱の印を読んだ短い壁: 中心 (x, y)、向き（'v' = 縦・'h' = 横）、長さ 106 */
const stub = (id: string, x: number, y: number, dir: 'v' | 'h', extra: Partial<Wall> = {}): Wall => (dir === 'v' ? wall(id, x, y - H, x, y + H, extra) : wall(id, x - H, y, x + H, y, extra));
const mark = (x: number, y: number, wallColor = true): SquareMark => ({ x, y, size: T, wallColor });
const opening = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000 }) as Opening;
const floor = (walls: Wall[], openings: Opening[] = []): Floor =>
  ({ level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [], rooms: [], walls, openings, stairs: [] }) as unknown as Floor;
const fit: ModuleFit = { size: 910, grid: 455, phaseX: 0, phaseY: 0, onGrid: 1, fit: 1, walls: 10 };
const lenOf = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
const ids = (f: Floor) => f.walls.map((w) => w.id).sort();

const g = globalThis as { __NO_POST_MARKS?: boolean };
afterEach(() => {
  delete g.__NO_POST_MARKS;
});

describe('図面の正方形の塗り（柱の印の候補）を拾う', () => {
  it('壁厚ほどの正方形だけを拾い、細長い塗り（袖壁・壁の帯）は拾わない', () => {
    const fills = [
      { poly: rect(1000, 1000, 1106, 1106), color: GRAY },
      // 閉じた形（始点に戻る 5 点）で描かれた正方形
      { poly: [...rect(2000, 1000, 2104, 1106), P(2000, 1000)], color: BEIGE },
      // 袖壁（106 × 682）・短い袖壁（106 × 200）・壁の帯
      { poly: rect(3000, 1000, 3106, 1682), color: GRAY },
      { poly: rect(4000, 1000, 4106, 1200), color: GRAY },
      { poly: rect(0, 0, 9100, 106), color: GRAY },
      // 大きな四角（家具・設備）
      { poly: rect(5000, 1000, 5450, 1450), color: GRAY },
    ];
    const marks = squareMarksOf(fills, new Set([GRAY]));
    expect(marks).toHaveLength(2);
    expect(marks[0]).toMatchObject({ x: 1053, y: 1053, size: 106, wallColor: true });
    expect(marks[1].wallColor).toBe(false);
    expect(marks[1].x).toBeCloseTo(2052, 0);
  });
});

describe('壁の厚みの中に収まる柱の印は、壁にしない', () => {
  /** 通り芯が格子の半分の位置（y = 2,502）にある壁と、その中の柱の印 */
  const offGrid = () => floor([wall('H', 0, 2502, 9100, 2502), stub('S', 4550, 2502, 'v')]);

  it('切り替えを切ると（今までの動き）、格子へ寄せたときに柱の印が 455 に伸びて、壁の両側へ出る', () => {
    g.__NO_POST_MARKS = true;
    const f = offGrid();
    snapFloorWalls(f, fit);
    const s = f.walls.find((w) => w.id === 'S')!;
    expect(lenOf(s)).toBeGreaterThan(400);
    expect(Math.min(s.a.y, s.b.y)).toBeLessThan(2502 - 200);
    expect(Math.max(s.a.y, s.b.y)).toBeGreaterThan(2502 + 200);
  });

  it('整理すると柱の印は壁の一部になり、壁は元のまま', () => {
    const f = offGrid();
    const r = absorbPostMarks(f, [mark(4550, 2502)]);
    expect(r.absorbed).toEqual(['S']);
    expect(r.removed.map((w) => w.id)).toEqual(['S']);
    expect(ids(f)).toEqual(['H']);
    snapFloorWalls(f, fit, r.removed);
    expect(f.walls).toHaveLength(1);
    expect(f.walls[0]).toMatchObject({ a: P(0, 2502), b: P(9100, 2502) });
    expect(f.posts ?? []).toHaveLength(0);
  });

  it('正方形の塗りが読めていない図面でも、形（壁の厚みの中に収まる）で壁の一部にする', () => {
    const f = offGrid();
    expect(absorbPostMarks(f).absorbed).toEqual(['S']);
  });

  it('壁の端をつなぐ処理で少し伸びた柱の印も、正方形の塗りの大きさで判断する', () => {
    // 通り芯から 50 外して描かれた柱（壁の端をつなぐ処理で、短い壁が相手の芯まで 157 に伸びている）
    const f = floor([wall('H', 0, 0, 9100, 0), wall('S', 4550, -51, 4550, 106)]);
    expect(absorbPostMarks(f).absorbed).toEqual([]);
    const f2 = floor([wall('H', 0, 0, 9100, 0), wall('S', 4550, -51, 4550, 106)]);
    expect(absorbPostMarks(f2, [mark(4550, 0)]).absorbed).toEqual(['S']);
  });

  it('角・壁の交わる所の柱の印も壁の一部（向きは、どちらかの壁と直交していればよい）', () => {
    // 角の壁は、相手の壁の外の面まで伸ばして接合してある（読み取りの壁と同じ形）
    const f = floor([wall('N', -H, 0, 9100, 0), wall('W', 0, -H, 0, 5460), stub('C', 0, 0, 'h'), stub('M', 0, 2730, 'h'), stub('E', 9100 - H, 0, 'v')]);
    const r = absorbPostMarks(f, [mark(0, 0), mark(0, 2730), mark(9100 - H, 0)]);
    expect(r.absorbed.sort()).toEqual(['C', 'E', 'M']);
    expect(ids(f)).toEqual(['N', 'W']);
  });
});

describe('本物の袖壁・控え壁は残す', () => {
  it('壁から飛び出す細長い壁（250・455・681）は、短くても壁のまま', () => {
    const f = floor([
      wall('H', 0, 2730, 9100, 2730),
      // 壁の面から出る短い袖壁（長さ 250）。塗りは 106 × 250 の細長い形なので、柱の印（正方形）には当たらない
      wall('A', 1820, 2730 + H, 1820, 2730 + H + 250),
      wall('B', 3640, 2730, 3640, 3185),
      wall('C', 5460, 2730, 5460, 3411),
    ]);
    const marks = squareMarksOf([{ poly: rect(1820 - H, 2730 + H, 1820 + H, 2730 + H + 250), color: GRAY }], new Set([GRAY]));
    expect(marks).toHaveLength(0);
    const r = absorbPostMarks(f, marks);
    expect([...r.absorbed, ...r.capped, ...r.posted]).toEqual([]);
    expect(ids(f)).toEqual(['A', 'B', 'C', 'H']);
  });

  it('窓・戸の付いた短い壁は触らない', () => {
    const f = floor([wall('H', 0, 0, 9100, 0), wall('S', 4550, -H, 4550, H + 150)], [opening('o', 'S', 'window', 20, 180)]);
    absorbPostMarks(f, [mark(4550, 0)]);
    expect(ids(f)).toEqual(['H', 'S']);
  });

  it('R 壁の弦（少しずつ向きを変えて並ぶ短い壁）の取り付きは触らない', () => {
    // 600 の壁の先から、10° ずつ向きを変える弦が続く。取り付きの柱の印は、弦の端が掛かっているので今のまま
    const chord = wall('R1', 200, 0, 397, 35);
    const f = floor([wall('L', -400, 0, 200, 0), chord, stub('S', 140, 0, 'v')]);
    expect(absorbPostMarks(f, [mark(140, 0)]).absorbed).toEqual([]);
    expect(ids(f)).toEqual(['L', 'R1', 'S']);
    // 弦が無ければ、同じ柱の印は壁の一部
    const f2 = floor([wall('L', -400, 0, 200, 0), stub('S', 140, 0, 'v')]);
    expect(absorbPostMarks(f2, [mark(140, 0)]).absorbed).toEqual(['S']);
  });
});

describe('壁から離れて立つ柱・壁付きの柱は、柱（posts）として持つ', () => {
  it('どの壁の中でもない壁の色の正方形: 独立柱。壁の面に付いていれば管柱', () => {
    const f = floor([wall('H', 0, 2730, 9100, 2730), stub('F', 6000, 1000, 'h'), stub('K', 2000, 2730 + T, 'h')]);
    const r = absorbPostMarks(f, [mark(6000, 1000), mark(2000, 2730 + T)]);
    expect(r.posted.sort()).toEqual(['F', 'K']);
    expect(ids(f)).toEqual(['H']);
    const free = f.posts!.find((q) => q.kind === 'free')!;
    expect(free).toMatchObject({ x: 6000, y: 1000, size: 105 });
    const kuda = f.posts!.find((q) => q.kind === 'kuda')!;
    expect(kuda).toMatchObject({ x: 2000, y: 2730 + T });
    // id は重ならない
    expect(new Set(f.posts!.map((q) => q.id)).size).toBe(2);
  });

  it('壁の色でない正方形（手すり・框の色）や、塗りの無い短い壁は、柱と決めつけない', () => {
    const f = floor([wall('H', 0, 2730, 9100, 2730), stub('F', 6000, 1000, 'h'), stub('G', 7000, 1000, 'h')]);
    const r = absorbPostMarks(f, [mark(6000, 1000, false)]);
    expect(r.posted).toEqual([]);
    expect(ids(f)).toEqual(['F', 'G', 'H']);
    expect(f.posts ?? []).toHaveLength(0);
  });
});

describe('手すり壁・腰壁の中の柱', () => {
  const rail = () => floor([wall('R', 0, 0, 3640, 0, { topMm: 1100 }), stub('S', 1820, 0, 'v')]);

  it('手すり壁と同じ色の正方形は、手すり壁の一部', () => {
    const f = rail();
    expect(absorbPostMarks(f, [mark(1820, 0, false)]).absorbed).toEqual(['S']);
    expect(ids(f)).toEqual(['R']);
  });

  it('壁の色の正方形（天井まで立つ柱）は残す。塗りが読めていないときも残す', () => {
    const f = rail();
    absorbPostMarks(f, [mark(1820, 0, true)]);
    expect(ids(f)).toEqual(['R', 'S']);
    const f2 = rail();
    absorbPostMarks(f2);
    expect(ids(f2)).toEqual(['R', 'S']);
  });
});

describe('壁の端・開口の端の柱', () => {
  it('壁の端にぴったり続く柱は、壁をその柱の先まで延ばす', () => {
    const f = floor([wall('H', 0, 0, 2000, 0), stub('S', 2040, 0, 'v')]);
    const r = absorbPostMarks(f, [mark(2040, 0)]);
    expect(r.capped).toEqual(['S']);
    expect(ids(f)).toEqual(['H']);
    expect(f.walls[0].b.x).toBeCloseTo(2093, 0);
  });

  it('始点の側へ延ばしたときは、開口の位置（始点からの距離）もずらす', () => {
    const f = floor([wall('H', 2000, 0, 6000, 0), stub('S', 1960, 0, 'v')], [opening('o', 'H', 'door', 500, 1300)]);
    absorbPostMarks(f, [mark(1960, 0)]);
    expect(f.walls[0].a.x).toBeCloseTo(1907, 0);
    expect(f.openings[0].t0).toBeCloseTo(593, 0);
    expect(f.openings[0].t1).toBeCloseTo(1393, 0);
  });

  it('建具の無い開口の端に掛かる柱: 柱のぶんだけ開口を詰める。窓・戸の開口は触らない', () => {
    const f = floor([wall('H', 0, 0, 6000, 0), stub('S', 2040, 0, 'v')], [opening('o', 'H', 'open', 2000, 3800)]);
    expect(absorbPostMarks(f, [mark(2040, 0)]).absorbed).toEqual(['S']);
    expect(f.openings[0].t0).toBeCloseTo(2093, 0);
    expect(f.openings[0].t1).toBe(3800);
    const f2 = floor([wall('H', 0, 0, 6000, 0), stub('S', 2040, 0, 'v')], [opening('o', 'H', 'window', 2000, 3800)]);
    expect(absorbPostMarks(f2, [mark(2040, 0)]).absorbed).toEqual([]);
    expect(ids(f2)).toEqual(['H', 'S']);
    expect(f2.openings[0].t0).toBe(2000);
  });
});

describe('格子へ寄せるとき、壁にしなかった柱の印は寄せ先として残す', () => {
  /**
   * 下の壁（y = 7,735）から上へ出る壁（x = 5,460）が、半間の格子に乗らない位置（y = 7,128）の柱で止まる。
   * 離れた所に、その端から 250 の位置を通る別の壁（y = 6,825）がある
   */
  const plan = () =>
    floor([wall('B', 0, 7735, 9100, 7735), wall('V', 5460, 7128 - H, 5460, 7735), wall('far', 7280, 6825, 9100, 6825), stub('S', 5460, 7128, 'h')]);

  it('柱の印を寄せ先に使わないと、壁の端が遠くの別の壁の通りまで引かれて 25cm 伸びる', () => {
    const f = plan();
    absorbPostMarks(f, [mark(5460, 7128)]);
    snapFloorWalls(f, fit);
    const v = f.walls.find((w) => w.id === 'V')!;
    expect(Math.min(v.a.y, v.b.y)).toBeLessThan(6900);
  });

  it('柱の印を寄せ先に残すと、壁は柱の外の面で止まる（図面の壁の長さのまま）', () => {
    const f = plan();
    const r = absorbPostMarks(f, [mark(5460, 7128)]);
    expect(r.absorbed).toEqual(['S']);
    snapFloorWalls(f, fit, r.removed);
    const v = f.walls.find((w) => w.id === 'V')!;
    expect(Math.min(v.a.y, v.b.y)).toBeCloseTo(7128 - H, 0);
    expect(ids(f)).toEqual(['B', 'V', 'far']);
  });

  it('壁の一部にできなかった柱ほどの短い壁（開口の中の柱など）は、格子へ寄せても伸ばさない', () => {
    // 通り芯が格子の半分の位置にある壁の、窓の開口の中に立つ柱の印
    const f = floor([wall('H', 0, 2502, 9100, 2502), stub('S', 4550, 2502, 'v')], [opening('o', 'H', 'window', 3640, 5460)]);
    const r = absorbPostMarks(f, [mark(4550, 2502)]);
    expect(r.absorbed).toEqual([]);
    snapFloorWalls(f, fit, r.removed);
    const s = f.walls.find((w) => w.id === 'S')!;
    expect(lenOf(s)).toBeCloseTo(T, 0);
    // 切り替えを切ると、今までどおり 455 に伸びる
    g.__NO_POST_MARKS = true;
    const f2 = floor([wall('H', 0, 2502, 9100, 2502), stub('S', 4550, 2502, 'v')], [opening('o', 'H', 'window', 3640, 5460)]);
    snapFloorWalls(f2, fit);
    expect(lenOf(f2.walls.find((w) => w.id === 'S')!)).toBeGreaterThan(400);
  });

  it('柱が格子の上にあれば、壁の端は格子の柱の外の面', () => {
    const f = floor([wall('B', 0, 7735, 9100, 7735), wall('V', 5470, 7290 - H, 5470, 7735), stub('S', 5470, 7290, 'h')]);
    const r = absorbPostMarks(f, [mark(5470, 7290)]);
    snapFloorWalls(f, fit, r.removed);
    const v = f.walls.find((w) => w.id === 'V')!;
    expect(v.a.x).toBe(5460);
    expect(Math.min(v.a.y, v.b.y)).toBeCloseTo(7280 - H, 0);
  });
});

// ---- 図面から通して読む ----
const fillSegs = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.18): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x, y, size, angle: 0 });
const O = 5000;
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - H, O + Math.min(y0, y1) - H, O + x0 + H, O + Math.max(y0, y1) + H) : rect(O + Math.min(x0, x1) - H, O + y0 - H, O + Math.max(x0, x1) + H, O + y0 + H);
const postPoly = (x: number, y: number): Vec2[] => rect(O + x - H, O + y - H, O + x + H, O + y + H);

/** 車庫の下の壁の通り芯（半間の格子の半分の位置） */
const GY = 6370 + 2502;

/**
 * 8,190 × 6,370 の家（LDK・洋室・納戸）の下に、壁で囲った車庫が付く。車庫の下の壁の通り芯は、格子の半分の位置。
 * 壁は灰色の塗りの帯、柱は同じ色の 106 角の正方形（角・壁の交わる所・壁の途中）。車庫の中に、長さ 682 の控え壁が 1 本
 */
function housePage(): PageMm {
  const walls = [
    wallPoly(0, 0, 8190, 0), wallPoly(0, 6370, 8190, 6370), wallPoly(0, 0, 0, 6370), wallPoly(8190, 0, 8190, 6370),
    wallPoly(3640, 0, 3640, 6370), wallPoly(3640, 2730, 8190, 2730),
    // 車庫
    wallPoly(0, 6370, 0, GY), wallPoly(8190, 6370, 8190, GY), wallPoly(0, GY, 8190, GY),
    // 車庫の中の控え壁（下の壁から上へ 682）
    wallPoly(5460, GY - 682, 5460, GY),
  ];
  const posts = [
    postPoly(0, 0), postPoly(8190, 0), postPoly(0, 6370), postPoly(8190, 6370), postPoly(3640, 0), postPoly(3640, 6370), postPoly(3640, 2730), postPoly(8190, 2730),
    postPoly(1820, 0), postPoly(6370, 0), postPoly(0, 2730), postPoly(0, 4550), postPoly(8190, 4550), postPoly(3640, 5915),
    postPoly(1820, 6370), postPoly(6370, 6370),
    // 車庫の下の壁の柱（真ん中。入口は左右に 1 つずつ補われる）
    postPoly(0, GY), postPoly(8190, GY), postPoly(4095, GY),
  ];
  const colorFills = [...walls, ...posts].map((poly) => ({ poly, color: GRAY }));
  const segs = [...colorFills.flatMap((f) => fillSegs(f.poly, f.color)), stroke(0, 0, 500, 0), stroke(29000, 20500, 29700, 20500), stroke(29700, 20000, 29700, 21000)];
  const texts = [
    text('ＬＤＫ', O + 1800, O + 3000),
    text('（14.0帖）', O + 1800, O + 3400, 250),
    text('洋室', O + 5900, O + 1300),
    text('（7.5帖）', O + 5900, O + 1700, 250),
    text('納戸', O + 5900, O + 4500),
    text('ガレージ', O + 2500, O + 7500),
    text('1 階', O + 3000, O + 10000, 398),
    text('平 面 図', O + 4450, O + 10000, 398),
  ];
  return { pageIndex: 0, segs, arcs: [], texts, fills: [], masks: [], colorFills };
}

describe('図面から通して読む（壁は塗りの帯・柱は正方形の塗り）', () => {
  const read = () => assembleModel([housePage()], 'テスト', []).floors[0];
  const short = (f: Floor) => f.walls.filter((w) => lenOf(w) <= 500 && !w.arc);

  /** 車庫の下の壁（一番下の横の壁）をまたぐ縦の短い壁 */
  const acrossGarageWall = (f: Floor) => {
    const gy = Math.max(...f.walls.filter((w) => Math.abs(w.a.y - w.b.y) < 1 && lenOf(w) > 3000).map((w) => w.a.y));
    return short(f).filter((w) => Math.abs(w.a.x - w.b.x) < 1 && Math.min(w.a.y, w.b.y) < gy - 1 && Math.max(w.a.y, w.b.y) > gy + 1);
  };

  it('切り替えを切ると、柱の印が短い壁として残り、車庫の下の壁では 455 に伸びて両側へ出る', () => {
    g.__NO_POST_MARKS = true;
    const f = read();
    expect(short(f).length).toBeGreaterThanOrEqual(8);
    const fins = acrossGarageWall(f);
    expect(fins).toHaveLength(1);
    expect(lenOf(fins[0])).toBeGreaterThan(400);
  });

  it('柱の印は壁にならず、部屋・控え壁・長い壁は変わらない', () => {
    g.__NO_POST_MARKS = true;
    const before = read();
    delete g.__NO_POST_MARKS;
    const f = read();
    expect(short(f)).toHaveLength(0);
    expect(acrossGarageWall(f)).toHaveLength(0);
    const rooms = (x: Floor) => x.rooms.map((r) => `${r.name} ${r.area.toFixed(1)}`).sort();
    expect(rooms(f)).toEqual(rooms(before));
    expect(f.rooms.map((r) => r.name).sort()).toEqual(['ガレージ', 'ＬＤＫ', '洋室', '納戸'].sort());
    expect(f.openings.length).toBe(before.openings.length);
    // 控え壁（長さ 682）は残る
    const pier = f.walls.filter((w) => Math.abs(w.a.x - w.b.x) < 1 && lenOf(w) > 500 && lenOf(w) < 900);
    expect(pier).toHaveLength(1);
    expect(lenOf(pier[0])).toBeCloseTo(682, -1);
    // 長い壁は同じ
    const long = (x: Floor) => x.walls.filter((w) => lenOf(w) > 500).map((w) => [w.a.x, w.a.y, w.b.x, w.b.y].map(Math.round).join(',')).sort();
    expect(long(f)).toEqual(long(before));
    expect(f.posts ?? []).toHaveLength(0);
  });
});
