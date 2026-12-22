// 木の色で塗った階段（列ごとの四角の塗り）と、歩行線の所で切れた段の線の読み取りを、合成の図面で確かめる。
// どの決まりも、切り替え（globalThis.__NO_…）を入れると元の読みに戻り、ここの期待は成り立たなくなる。
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, joinCornerStairs, splitStairRooms, type MmText, type PageMm } from '../src/parser/assemble';
import { detectStairs, isStairFlightFill } from '../src/parser/stairs';
import type { Seg } from '../src/parser/walls';
import type { Floor, Stair, Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const WALL = '#808080';
const WOOD = '#eedbbb';
const O = 5000;
const T = 106;
const fillSegs = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.18): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - T / 2, O + Math.min(y0, y1) - T / 2, O + x0 + T / 2, O + Math.max(y0, y1) + T / 2) : rect(O + Math.min(x0, x1) - T / 2, O + y0 - T / 2, O + Math.max(x0, x1) + T / 2, O + y0 + T / 2);
const outer = () => [wallPoly(0, 0, 7280, 0), wallPoly(0, 5460, 7280, 5460), wallPoly(0, 0, 0, 5460), wallPoly(7280, 0, 7280, 5460)];
const wood = (x0: number, y0: number, x1: number, y1: number): Vec2[] => rect(O + x0, O + y0, O + x1, O + y1);

function page(walls: Vec2[][], woods: Vec2[][], strokes: Seg[], texts: MmText[]): PageMm {
  const segs: Seg[] = [...walls.flatMap((w) => fillSegs(w, WALL)), ...woods.flatMap((w) => fillSegs(w, WOOD)), ...strokes];
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' });
  return {
    pageIndex: 0,
    segs,
    arcs: [],
    texts: [...texts, text('1 階', 3000, 6500, 398), text('平 面 図', 4450, 6500, 398)],
    fills: [],
    masks: [],
    colorFills: [...walls.map((poly) => ({ poly, color: WALL })), ...woods.map((poly) => ({ poly, color: WOOD }))],
  };
}
const read = (pg: PageMm): Floor => {
  const plans = detectPlans([pg], []);
  expect(plans.length).toBe(1);
  const f = buildFloor(plans[0], 1, 0, []);
  splitStairRooms(f);
  return f;
};
const boxOf = (s: Stair) => [s.minX, s.minY, s.maxX, s.maxY].map((v) => Math.round((v - O) / 10) * 10);

const g = globalThis as Record<string, unknown>;
const SWITCHES = ['__NO_TREAD_GAP_JOIN', '__NO_WEAK_TWIN_RUNS', '__NO_STAIR_FILL_ROOM', '__NO_STAIR_FILL_TREADS', '__NO_STAIR_FILL_RANGE', '__NO_CORNER_JOIN_FILLED', '__NO_L_STAIR_LEGS'];
afterEach(() => {
  for (const k of SWITCHES) delete g[k];
});
const WITHIN = { minX: O - 500, minY: O - 500, maxX: O + 8000, maxY: O + 6000 };

/** 北西の角の折り返し階段（階段室 1,820 × 2,730）。西の列だけ段の線があり、東の列は塗りだけ。昇り口は南。short: 昇り始めの 1 列（806 × 910）だけの塗り */
const uHouse = (opts: { label?: string; short?: boolean } = {}) => {
  const strokes: Seg[] = [];
  for (let k = 0; k <= (opts.short ? 4 : 8); k++) strokes.push(stroke(53, 910 + 227.5 * k, 850, 910 + 227.5 * k));
  return page(
    [...outer(), wallPoly(1820, 0, 1820, 2730)],
    opts.short ? [wood(53, 910, 850, 1820)] : [wood(53, 53, 850, 2730), wood(970, 53, 1767, 2730)],
    strokes,
    [text('UP', 450, 2950, 250), text('ＬＤＫ', 4600, 3200), text('（20.0帖）', 4600, 3600, 250), ...(opts.label ? [text(opts.label, 450, opts.short ? 1400 : 1800, 250)] : [])],
  );
};

describe('歩行線の所で切れた段の線（231＋空き 103＋231）を 1 本の段の線として読む（detectStairs）', () => {
  const segs = (): Seg[] => {
    const out: Seg[] = [];
    for (let k = 0; k <= 8; k++) out.push(stroke(0, 227.5 * k, 231, 227.5 * k), stroke(334, 227.5 * k, 565, 227.5 * k));
    return out;
  };
  it('両側の切れ端をつないだ幅 565 の列になる', () => {
    const c = detectStairs(segs(), WITHIN);
    expect(c.length).toBe(1);
    expect(Math.round(c[0].treadLen ?? 0)).toBe(565);
    expect(Math.round(c[0].maxY - c[0].minY)).toBe(1820);
  });
  it('切り替え __NO_TREAD_GAP_JOIN を入れると、階段として読めない', () => {
    g.__NO_TREAD_GAP_JOIN = true;
    expect(detectStairs(segs(), WITHIN).length).toBe(0);
  });
});

describe('段の線が 3 本ずつしか無い 2 列が、手すりの幅で並んでいれば折り返しの 2 列（detectStairs）', () => {
  const segs = (): Seg[] => {
    const out: Seg[] = [];
    for (let k = 0; k <= 2; k++) out.push(stroke(0, 227.5 * k, 800, 227.5 * k), stroke(920, 227.5 * k, 1720, 227.5 * k));
    return out;
  };
  it('2 列の候補になる', () => {
    const c = detectStairs(segs(), WITHIN);
    expect(c.length).toBe(1);
    expect(c[0].flights).toBe(2);
    expect(Math.round(c[0].maxX - c[0].minX)).toBe(1720);
  });
  it('切り替え __NO_WEAK_TWIN_RUNS を入れると、どちらの列も捨てられる', () => {
    g.__NO_WEAK_TWIN_RUNS = true;
    expect(detectStairs(segs(), WITHIN).length).toBe(0);
  });
});

describe('階段の 1 列を塗った四角の見分け（isStairFlightFill）', () => {
  const bb = { minX: O + 53, minY: O + 910, maxX: O + 850, maxY: O + 1820 };
  it('幅いっぱいの線が等間隔に 3 本以上あれば、段の線の向きを返す', () => {
    const segs: Seg[] = [];
    for (let k = 0; k <= 4; k++) segs.push(stroke(53, 910 + 227.5 * k, 850, 910 + 227.5 * k));
    expect(isStairFlightFill(bb, segs)).toBe('h');
  });
  it('線の無い四角（棚・カウンター）と、広い四角は階段の列ではない', () => {
    expect(isStairFlightFill(bb, [])).toBe(null);
    const segs: Seg[] = [];
    for (let k = 0; k <= 4; k++) segs.push(stroke(53, 910 + 227.5 * k, 2500, 910 + 227.5 * k));
    expect(isStairFlightFill({ ...bb, maxX: O + 2500 }, segs)).toBe(null);
  });
});

describe('木の色の塗りが 2 列ぶん並ぶ階段は、段の線が片方の列にしか無くても塗りの範囲までの折り返し階段（buildFloor）', () => {
  it('範囲は 2 列ぶん・階段室の奥まで。折り返しとして読む', () => {
    const f = read(uHouse());
    expect(f.stairs.length).toBe(1);
    expect(boxOf(f.stairs[0])).toEqual([50, 50, 1770, 2730]);
    expect(f.stairs[0].kind).toBe('u');
    expect(f.stairs[0].entry).toBe('s');
  });
  it('切り替え __NO_STAIR_FILL_RANGE を入れると、段の線のある 1 列だけの直階段に戻る', () => {
    g.__NO_STAIR_FILL_RANGE = true;
    const f = read(uHouse());
    expect(f.stairs[0].maxX - f.stairs[0].minX).toBeLessThan(1000);
    expect(f.stairs[0].kind).toBe('straight');
  });
});

describe('階段の列の塗りに、隣の部屋の名前（ホール）が掛かって書かれていても、その部屋の塗りにしない（detectPlans）', () => {
  it('「階段」の区画ができる', () => {
    const f = read(uHouse({ label: 'ホール' }));
    expect(f.stairs.length).toBe(1);
    expect(f.rooms.some((r) => r.type === 'stairs')).toBe(true);
  });
  it('切り替え __NO_STAIR_FILL_ROOM を入れると、列の塗りが「ホール」の部屋になり、階段の区画が無くなる', () => {
    g.__NO_STAIR_FILL_ROOM = true;
    const f = read(uHouse({ label: 'ホール' }));
    expect(f.rooms.some((r) => r.type === 'stairs')).toBe(false);
  });
});

describe('「階段」と書かれた列の塗り（部屋の塗りとして輪郭が区切りになる）の中の段の線も、段の線として読む（buildFloor）', () => {
  it('昇り始めの 1 列が階段として読める', () => {
    const f = read(uHouse({ label: '階段', short: true }));
    expect(f.stairs.length).toBe(1);
    expect(boxOf(f.stairs[0])).toEqual([50, 910, 850, 1820]);
  });
  it('切り替え __NO_STAIR_FILL_TREADS を入れると、階段が 1 本も読めない', () => {
    g.__NO_STAIR_FILL_TREADS = true;
    const f = read(uHouse({ label: '階段', short: true }));
    expect(f.stairs.length).toBe(0);
  });
});

describe('かね折れ階段: 下の階の図で角の升まで塗ってある列も、上の階の列とまとめる（joinCornerStairs）', () => {
  const stair = (id: string, x0: number, y0: number, x1: number, y1: number, kind: Stair['kind'], entry: Stair['entry'], goesUp: boolean): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind, entry, goesUp });
  const floor = (level: number, stairs: Stair[]): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs, outline: [rect(0, 0, 9100, 7280)] }) as unknown as Floor;
  // 1 階の図: 北の壁に沿って東から西へ昇る列（角の升まで塗ってあり、縦横の比から「折り返し」と読めている）。2 階の図: 西の壁に沿って南へ上がり切る列
  const house = () => [floor(1, [stair('F1-S1', 2730, 1365, 4550, 2275, 'u', 'e', true)]), floor(2, [stair('F2-S1', 2730, 2275, 3640, 3867, 'straight', 's', false)])];
  it('両方の階が同じ範囲のかね折れになる（東から昇って左＝南へ曲がる）', () => {
    const floors = house();
    joinCornerStairs(floors, []);
    const [a] = floors[0].stairs;
    const [b] = floors[1].stairs;
    expect(a.kind).toBe('l');
    expect([a.minX, a.minY, a.maxX, a.maxY]).toEqual([2730, 1365, 4550, 3867]);
    expect(a.entry).toBe('e');
    expect(a.turn).toBe('left');
    expect(b.kind).toBe('l');
    expect([b.minX, b.minY, b.maxX, b.maxY]).toEqual([2730, 1365, 4550, 3867]);
    expect(b.entry).toBe('s');
  });
  it('切り替え __NO_CORNER_JOIN_FILLED を入れると、切れ端のまま', () => {
    g.__NO_CORNER_JOIN_FILLED = true;
    const floors = house();
    joinCornerStairs(floors, []);
    expect(floors[0].stairs[0].kind).toBe('u');
    expect(floors[1].stairs[0].kind).toBe('straight');
  });
});

describe('かね折れ階段: 片方の列と残りの 1/4 が吹抜の区画に入っているとき、ホールに入っている列だけを「階段」として切り出す', () => {
  // 西の壁に沿って北へ昇る列（ホールとつながっている）。北の列と残りの 1/4 は壁で仕切られた「吹抜」
  const house = () => {
    const strokes: Seg[] = [];
    for (let k = 1; k <= 7; k++) strokes.push(stroke(53, 910 + 227.5 * k, 857, 910 + 227.5 * k));
    for (let k = 1; k <= 3; k++) strokes.push(stroke(910 + 227.5 * k, 53, 910 + 227.5 * k, 857));
    const pg = page([...outer(), wallPoly(1820, 0, 1820, 2730), wallPoly(910, 0, 910, 2730), wallPoly(910, 2730, 1820, 2730)], [], strokes, [text('ホール', 4600, 3200), text('吹抜', 1365, 1800, 200)]);
    const f = buildFloor(detectPlans([pg], [])[0], 1, 0, []);
    // 上下の階の図をまとめたあとの形（joinCornerStairs の結果）を入れる
    f.stairs = [{ id: 'F1-S1', minX: O, minY: O, maxX: O + 1820, maxY: O + 2730, kind: 'l', entry: 's', turn: 'right', goesUp: true } as Stair];
    splitStairRooms(f);
    return f;
  };
  it('「階段」の区画が 1 列ぶん（約 1.6 帖）でき、吹抜はそのまま', () => {
    const f = house();
    const st = f.rooms.find((r) => r.type === 'stairs');
    expect(st).toBeTruthy();
    expect(st!.area / 1.62).toBeGreaterThan(1.2);
    expect(st!.area / 1.62).toBeLessThan(2.0);
    expect(f.rooms.some((r) => r.type === 'void')).toBe(true);
  });
  it('切り替え __NO_L_STAIR_LEGS を入れると、外接四角の半分がホールに無いので切り出せない', () => {
    g.__NO_L_STAIR_LEGS = true;
    expect(house().rooms.some((r) => r.type === 'stairs')).toBe(false);
  });
});
