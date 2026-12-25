// 読み取りの 8 巡目（チケット 58: 階段と、図面に無い戸）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Opening, Stair, Vec2, Wall } from '../src/core/types';
import { buildFloor, detectPlans, type MmText, type PageMm } from '../src/parser/assemble';
import { foldFronts, hasOutsetSlider } from '../src/parser/doorLeaves';
import { futurePartitions } from '../src/parser/futurePartition';
import { detectPassMarks, markedSpan, soleMarkAt } from '../src/parser/passMarks';
import { detectStairs, dropMouthSliders, isTwinFlight } from '../src/parser/stairs';
import { detectWalls, type Arc, type Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.2, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const D = Math.PI / 180;
/** 中心 c・半径 r の弧（a0 から a1 へ。度） */
const arc = (c: Vec2, r: number, a0: number, a1: number): Arc => {
  const at = (t: number) => P(c.x + r * Math.cos(t * D), c.y + r * Math.sin(t * D));
  const k = ((4 / 3) * Math.tan(((a1 - a0) * D) / 4)) * r;
  const [p0, p3] = [at(a0), at(a1)];
  return { p0, p1: P(p0.x - Math.sin(a0 * D) * k, p0.y + Math.cos(a0 * D) * k), p2: P(p3.x + Math.sin(a1 * D) * k, p3.y - Math.cos(a1 * D) * k), p3, width: 0.2 };
};
/** 両端に片羽の付いた印（横向き・縦向き） */
const barb = (cx: number, cy: number, vertical = false, len = 500): Seg[] => {
  const h = len / 2;
  const s: [number, number, number, number][] = [[-h, 0, h, 0], [-h, 0, -h + 90, 45], [h, 0, h - 90, -45]];
  return s.map(([a, b, c, d]) => (vertical ? ln(cx + b, cy + a, cx + d, cy + c) : ln(cx + a, cy + b, cx + c, cy + d)));
};
/** 塗りの壁（輪郭の線つき） */
const wall = (x0: number, y0: number, x1: number, y1: number): Seg[] => {
  const r = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
  return r.flatMap((a, i) => [{ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#404040' }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' as const }]);
};
const doors = (segs: Seg[], arcs: Arc[]) =>
  detectWalls(segs, arcs).openings.filter((o) => o.kind === 'door').map((o) => ({ w: Math.round(o.t1 - o.t0), conf: o.confidence, o: Math.round(Math.abs(o.o)) })).sort((a, b) => a.o - b.o);

describe('通り口の印の描き方', () => {
  it('両端に片羽の付いた短い線も印。片方の端だけに羽が 2 本の矢印は印ではない', () => {
    expect(detectPassMarks(barb(1000, 1000))).toHaveLength(1);
    const arrow = [ln(0, 0, 500, 0), ln(500, 0, 410, 45), ln(500, 0, 410, -45)];
    expect(detectPassMarks(arrow)).toHaveLength(0);
    no('BARB_MARKS');
    expect(detectPassMarks(barb(1000, 1000))).toHaveLength(0);
  });
  it('手描き風の図: 両端を塗りつぶした線が 4 本以上あれば印。1 本だけなら数えない', () => {
    const blob = (x: number, y: number): Seg[] => Array.from({ length: 16 }, (_, i) => {
      const q = (k: number) => P(x + 22 * Math.cos(k * 1.3), y + 16 * Math.sin(k * 1.3));
      return { a: q(i), b: q(i + 1), width: 0.36, dashed: false, source: 'stroke' as const };
    });
    const mark = (x: number, y: number) => [ln(x - 200, y, x + 200, y, 0.36), ...blob(x - 228, y), ...blob(x + 228, y)];
    const four = [0, 1, 2, 3].flatMap((i) => mark(1000, 1000 + i * 1500));
    expect(detectPassMarks(four)).toHaveLength(4);
    expect(detectPassMarks(mark(1000, 1000))).toHaveLength(0);
    no('SCRIBBLE_MARKS');
    expect(detectPassMarks(four)).toHaveLength(0);
  });
  it('壁の切れ目の片側に寄った印: 戸は印をはさんで左右同じ幅、残りは戸袋', () => {
    expect(markedSpan(0, 1700, 420)).toEqual({ span: [0, 840], rest: [840, 1700] });
    expect(markedSpan(0, 1700, 1280)).toEqual({ span: [860, 1700], rest: [0, 860] });
    expect(markedSpan(0, 1700, 850)).toBeNull(); // 引違い
    expect(markedSpan(0, 1700, 200)).toBeNull(); // 戸として狭い
    const k = (x: number) => ({ a: P(x, -250), b: P(x, 250), len: 500 });
    expect(soleMarkAt([k(420)], P(0, 0), P(3000, 0), 0, 1700)).toBe(420);
    expect(soleMarkAt([k(420), k(1300)], P(0, 0), P(3000, 0), 0, 1700)).toBeNull();
    no('MARKED_SPAN');
    expect(markedSpan(0, 1700, 420)).toBeNull();
  });
});

describe('開き戸の閉じた位置', () => {
  // 横の壁（y = 0）の切れ目 1,000〜1,900 の戸。吊元は (1,050, 0)、開いた板は縦（y の +）。たて向きの壁も同じ吊元から下へのびている
  const base = [...wall(0, -60, 1000, 60), ...wall(1900, -60, 4000, 60)];
  const r = 760;
  const q = arc(P(1050, 0), r, 0, 90);
  it('印が横切るほうの端が閉じた位置', () => {
    // 板の線を両方の向きに描いて、線だけではどちらが板か決められない形にする
    const both = [...base, ln(1050, 0, 1050, r), ln(1050, 0, 1050 + r, 0)];
    const horizontal = (segs: Seg[]) => detectWalls(segs, [q]).openings.some((o) => o.kind === 'door' && Math.abs(o.o) < 80 && o.t1 - o.t0 > 700);
    expect(horizontal([...both, ...barb(1430, 0, true)])).toBe(true);
    const upright = [...both, ...barb(1050, 380)];
    const vertical = (segs: Seg[]) => detectWalls(segs, [q]).openings.some((o) => o.kind === 'door' && Math.abs(Math.abs(o.o) - 1050) < 80);
    expect(vertical(upright)).toBe(true);
    no('DOOR_SIDE_MARK');
    expect(vertical(upright)).toBe(false);
  });
  it('戸の板と壁の端の間の 12cm までのすき間は枠。戸を壁の端まで広げる', () => {
    const segs = [...base, ln(1050, 0, 1050, r), ...barb(1430, 0, true)];
    expect(doors(segs, [q])[0].w).toBeGreaterThan(840);
    no('DOOR_FRAME_FILL');
    expect(doors(segs, [q])[0].w).toBeLessThan(800);
  });
  it('開きかけ（75° まで）で描いた両開き', () => {
    const w = [...wall(0, -60, 1000, 60), ...wall(1760, -60, 4000, 60)];
    const leaf = (x: number, deg: number) => ln(x, 0, x + 370 * Math.cos(deg * D), 370 * Math.sin(deg * D));
    const arcs = [arc(P(1010, 0), 370, 0, 70), arc(P(1750, 0), 370, 180, 110)];
    const segs = [...w, leaf(1010, 70), leaf(1750, 110)];
    expect(doors(segs, arcs).some((d) => d.w > 650)).toBe(true);
    no('AJAR_DOOR');
    expect(doors(segs, arcs)).toHaveLength(0);
  });
  it('背中合わせに並んだ両開き 2 組を、1 つの半円にしない', () => {
    const w = [...wall(0, -60, 1000, 60), ...wall(3560, -60, 5000, 60)];
    const R = 630;
    const xs: [number, number, number][] = [[1010, 0, 90], [2270, 180, 90], [2290, 0, 90], [3550, 180, 90]];
    const arcs = xs.map(([x, a, b]) => arc(P(x, 0), R, a, b));
    const segs = [...w, ...xs.map(([x]) => ln(x, 0, x, R))];
    expect(doors(segs, arcs).map((d) => d.w).filter((v) => v > 1200 && v < 1320)).toHaveLength(2);
    no('BACK_TO_BACK_DOORS');
    expect(doors(segs, arcs).map((d) => d.w).filter((v) => v > 1200 && v < 1320)).not.toHaveLength(2);
  });
});

describe('印のある階の、壁の切れ目', () => {
  const O = 5000;
  const H = 53;
  /** 7,280 × 4,550 の階。真ん中の壁に 900 の切れ目。marks = 外周の印の数、crossed = 切れ目を印が横切る、thin = 切れ目に細い線 */
  const read = (o: { marks: number; crossed: boolean; thin: boolean; bySet?: boolean }): string[] => {
    const segs: Seg[] = [];
    const colorFills: { poly: Vec2[]; color: string }[] = [];
    const w = (x0: number, y0: number, x1: number, y1: number) => {
      const s = wall(O + x0 - H, O + y0 - H, O + x1 + H, O + y1 + H).map((q) => (q.color ? { ...q, color: '#808080' } : q));
      segs.push(...s);
      colorFills.push({ poly: s.filter((q) => q.source === 'fill').map((q) => q.a), color: '#808080' });
    };
    w(0, 0, 7280, 0); w(0, 4550, 7280, 4550); w(0, 0, 0, 4550); w(7280, 0, 7280, 4550); w(3640, 0, 3640, 1800); w(3640, 2700, 3640, 4550);
    if (o.thin) segs.push(ln(O + 3625, O + 1853, O + 3625, O + 2647, 0.12), ln(O + 3655, O + 1853, O + 3655, O + 2647, 0.12));
    for (let i = 0; i < o.marks; i++) segs.push(...barb(O, O + 600 + i * 900));
    if (o.crossed) segs.push(...barb(O + 3640, O + 2250));
    segs.push(ln(0, 0, 500, 0), ln(29000, 20500, 29700, 20500), ln(29700, 20000, 29700, 21000));
    const t = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
    const page: PageMm = { pageIndex: 0, segs, arcs: [], texts: [t('LDK', 1800, 2275), t('洋室', 5400, 2275), t('2 階', 1500, 5900, 398), t('平 面 図', 2950, 5900, 398)], fills: [], masks: [], colorFills };
    const plans = detectPlans([page], []);
    const f: Floor = buildFloor(plans[0], 2, 0, [], undefined, { singleStorey: false, marksDoors: !!o.bySet });
    return f.openings.filter((q) => { const x = f.walls.find((v) => v.id === q.wallId)!; return Math.abs(x.a.x - x.b.x) < 5 && Math.abs(x.a.x - (O + 3640)) < 120; }).map((q) => q.kind);
  };
  it('線の無い切れ目でも、印が横切っていれば引戸。印が無ければ建具なしの開口', () => {
    expect(read({ marks: 4, crossed: true, thin: false })).toEqual(['sliding']);
    expect(read({ marks: 4, crossed: false, thin: false })).toEqual(['open']);
    no('MARKED_IS_DOOR');
    expect(read({ marks: 4, crossed: true, thin: false })).toEqual(['open']);
  });
  it('印が 2 つしかない階でも、同じ図面のほかの階が印を使っていれば、印の無い細い線は建具にしない', () => {
    expect(read({ marks: 2, crossed: false, thin: true, bySet: true })).toEqual(['open']);
    expect(read({ marks: 2, crossed: false, thin: true })).toEqual(['sliding']);
    no('MARKS_BY_SET');
    expect(read({ marks: 2, crossed: false, thin: true, bySet: true })).toEqual(['sliding']);
  });
});

describe('壁の切れ目として読めない戸', () => {
  it('収納の前いっぱいの折れ戸（両側が奥へ向かう壁だけ）', () => {
    const walls = [{ a: P(0, 0), b: P(0, 1000), d: 100 }, { a: P(1700, 0), b: P(1700, 1000), d: 100 }];
    const v = (x: number) => [ln(x, 1000, x + 100, 1390), ln(x + 100, 1390, x + 200, 1000)];
    const segs = [...v(60), ...v(1440)];
    const got = foldFronts(segs, walls);
    expect(got).toHaveLength(1);
    expect(got[0].b.x - got[0].a.x).toBeGreaterThan(1500);
    expect(foldFronts(v(60), walls)).toHaveLength(0); // 板の幅が間口に合わない
    expect(foldFronts(segs, [walls[0]])).toHaveLength(0); // 片側に壁が無い
    expect(foldFronts(segs, [...walls, { a: P(0, 980), b: P(1700, 980), d: 100 }])).toHaveLength(0); // 正面に壁がある
    no('FOLD_FRONT');
    expect(foldFronts(segs, walls)).toHaveLength(0);
  });
  it('アウトセット引戸: 壁の外側の板の 2 本線と、開けたときの位置の破線', () => {
    const leaf = [ln(980, 70, 1830, 70), ln(980, 100, 1830, 100)];
    const track = ln(1840, 85, 2690, 85, 0.2, true);
    const at = (s: Seg[]) => hasOutsetSlider(s, P(0, 0), P(1, 0), 1000, 1810, 55);
    expect(at([...leaf, track])).toBe(true);
    expect(at(leaf)).toBe(false); // 破線が無い（棚・カウンター）
    expect(at([leaf[0], track])).toBe(false); // 線が 1 本
    no('OUTSET_SLIDER');
    expect(at([...leaf, track])).toBe(false);
  });
});

describe('将来の間仕切り', () => {
  it('壁の厚みの 2 本の破線（短い線の並び）を 1 本の区切りにする', () => {
    const dashes = (y: number, n = 40) => Array.from({ length: n }, (_, i) => ln(i * 60, y, i * 60 + 30, y));
    const got = futurePartitions([...dashes(0), ...dashes(130)]);
    expect(got).toHaveLength(1);
    expect(got[0].a.y).toBe(65);
    expect(got[0].b.x - got[0].a.x).toBe(39 * 60 + 30);
    expect(futurePartitions(dashes(0))).toHaveLength(0); // 1 本だけ（梁・吊戸棚の線）
    expect(futurePartitions([...dashes(0), ...dashes(400)])).toHaveLength(0); // 壁の厚みでない
    expect(futurePartitions([...dashes(0, 12), ...dashes(130, 12)])).toHaveLength(0); // 短い
    no('FUTURE_PARTITION');
    expect(futurePartitions([...dashes(0), ...dashes(130)])).toHaveLength(0);
  });
});

describe('階段', () => {
  /** 段の線（横線）を n 本 */
  const treads = (x0: number, x1: number, y0: number, n: number, pitch: number, width: number) => Array.from({ length: n }, (_, i) => ln(x0, y0 + i * pitch, x1, y0 + i * pitch, width));
  const within = { minX: -1000, minY: -1000, maxX: 9000, maxY: 9000 };
  const flights = [...treads(0, 690, 0, 6, 227, 0.18), ...treads(790, 1480, 0, 6, 227, 0.18)];
  it('隣の部屋の床板の目地（段より細い線）を、階段の列に入れない', () => {
    const s = [...flights, ...treads(1700, 2780, 0, 7, 200, 0.12)];
    const main = () => detectStairs(s, within).sort((a, b) => a.minX - b.minX)[0];
    expect(main().maxX).toBeLessThan(1500);
    no('FLOORBOARD_WIDTH');
    expect(main().maxX).toBeGreaterThan(2700);
  });
  it('中壁をはさんだ同じ長さ・同じ間隔の 2 列は、文字が無くても折り返し階段', () => {
    const [c] = detectStairs(flights, within);
    expect(isTwinFlight(c)).toBe(true);
    // 長さの違う 2 列・すき間の無い 2 列（床の目地）は違う
    expect(isTwinFlight(detectStairs([...treads(0, 690, 0, 6, 227, 0.18), ...treads(790, 1700, 0, 6, 227, 0.18)], within)[0])).toBe(false);
    expect(isTwinFlight(detectStairs(treads(0, 690, 0, 6, 227, 0.18), within)[0])).toBe(false);
    no('TWIN_FLIGHT');
    expect(isTwinFlight(c)).toBe(false);
  });
  it('折り返し階段の口いっぱいに渡る細い線は引戸ではない。片方の列だけの幅の戸・印のある戸は残す', () => {
    const walls = [{ id: 'W', a: P(0, 0), b: P(4000, 0) }] as unknown as Wall[];
    const st = [{ minX: 0, minY: 0, maxX: 1820, maxY: 2700, kind: 'u', entry: 'n' }] as unknown as Stair[];
    const op = (t0: number, t1: number, confidence = 0.7) => [{ id: 'O', wallId: 'W', kind: 'sliding', t0, t1, confidence }] as unknown as Opening[];
    const kind = (o: Opening[], marked = false) => { dropMouthSliders(walls, o, st, () => marked); return o[0].kind; };
    expect(kind(op(30, 1790))).toBe('open');
    expect(kind(op(30, 850))).toBe('sliding');
    expect(kind(op(30, 1790), true)).toBe('sliding');
    expect(kind(op(30, 1790, 0.85))).toBe('sliding');
    no('STAIR_MOUTH_OPEN');
    expect(kind(op(30, 1790))).toBe('sliding');
  });
});
