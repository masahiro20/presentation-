// 階段の段を、図の段の線のとおりに並べる（Stair.flights）。どれも作り物の形
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Stair, Vec2 } from '../src/core/types';
import { reversedFlights } from '../src/core/stairFlights';
import { stairFootprint, stairFrame, stairLayout, stairTreadDepth } from '../src/core/stairs';
import { readStairLines, stairFlightsFromLines, writtenSteps } from '../src/parser/stairLines';
import { applyElevationHeights, type ElevationHeights } from '../src/parser/elevationText';
import type { Seg as LineSeg } from '../src/parser/walls';
import { midWallReachesUp } from '../src/parser/stairMidWall';
import { lowerStairFromUpper, planStairs } from '../src/core/stairPlan';
import { stairOverHole } from '../src/scene/stairOverHole';
import type { BuildingModel } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { for (const k of ['STAIR_LINES', 'STAIR_MID_WALL', 'STAIR_OVER_HOLE']) delete G[`__NO_${k}`]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, o: Partial<LineSeg> = {}) => ({ a: P(x0, y0), b: P(x1, y1), width: 0.1, ...o }) as LineSeg;
const T = 227.5;
/** x = i×T の所の、y0〜y1 の段の線 */
const cols = (i0: number, i1: number, y0: number, y1: number) => Array.from({ length: i1 - i0 + 1 }, (_, i) => ln((i0 + i) * T, y0, (i0 + i) * T, y1));
const st = (o: Partial<Stair>): Stair => ({ id: 'S', minX: 0, minY: 0, maxX: T * 14, maxY: 910, kind: 'straight', entry: 'w', goesUp: true, ...o });
/** 折り返し（西から昇り、東の奥で北 → 南へ折り返す）: 列 y 0〜910 と 910〜1820、踊り場 x 910〜1820 */
const u = (o: Partial<Stair> = {}) => st({ kind: 'u', maxX: 1820, maxY: 1820, turn: 'left', ...o });
const uTreads = [...cols(0, 4, 0, 910), ...cols(0, 4, 910, 1820)];
const count = (fl: { n: number }[] | null | undefined) => fl?.reduce((m, f) => m + f.n, 0);

describe('図の段の線から段を並べる', () => {
  it('直階段: 段数は踏面の数 ＋ 1（上がり切りは床の縁）。段鼻は図の線の上', () => {
    const s = st({});
    const fl = stairFlightsFromLines(s, 2900, [cols(0, 14, 0, 910)]);
    expect(count(fl)).toBe(14);
    const lay = stairLayout({ ...s, flights: fl! }, 13);
    expect(lay.n).toBe(15);
    lay.pieces.forEach((p, i) => expect(p.minX).toBeCloseTo(i * T, 0));
  });
  it('折り返し: 踊り場の縁は図の線の所。中央の線があれば踊り場は 2 段', () => {
    const plain = stairFlightsFromLines(u(), 2100, [uTreads])!;
    expect(plain.map((f) => f.n)).toEqual([4, 1, 4]);
    expect(plain[1].landing).toBe(true);
    const split = stairFlightsFromLines(u(), 2100, [[...uTreads, ln(910, 910, 1820, 910)]])!;
    expect(split.map((f) => f.n)).toEqual([4, 2, 4]);
    const lay = stairLayout({ ...u(), flights: split }, 14);
    const turn = lay.pieces.filter((p) => p.kind === 'winder');
    expect(turn).toHaveLength(2);
    for (const p of turn) {
      expect(p.minX).toBeCloseTo(910, 0);
      expect(p.maxY - p.minY).toBeCloseTo(910, 0);
    }
    // 番号は昇る順、列の間に中央の腰壁
    expect(lay.pieces.map((p) => p.i)).toEqual(lay.pieces.map((_, i) => i + 1));
    expect(lay.wall!.maxX).toBeCloseTo(910, 0);
  });
  it('折り返しの角の斜めの線 2 本と中央の線は 4 段（面積の合計は踊り場と同じ）', () => {
    const turn = [ln(910, 910, 1820, 0), ln(910, 910, 1820, 910), ln(910, 910, 1820, 1820)];
    const fl = stairFlightsFromLines(u(), 2900, [[...uTreads, ...turn], [...uTreads, ...turn]])!;
    expect(fl.map((f) => f.n)).toEqual([4, 4, 4]);
    const area = stairLayout({ ...u(), flights: fl }, 14)
      .pieces.filter((p) => p.poly)
      .reduce((m, p) => m + Math.abs(p.poly!.reduce((q, a, i) => q + a.x * p.poly![(i + 1) % p.poly!.length].y - p.poly![(i + 1) % p.poly!.length].x * a.y, 0) / 2), 0);
    expect(area).toBeCloseTo(910 * 1820, -3);
  });
  it('2 つの列の段数が違う折り返し（先の列が長い）', () => {
    // 南の列は x 910 から、北の列は x 0 から。踊り場は 1820〜2730
    const s = u({ maxX: 2730 });
    const lines = [...cols(4, 8, 0, 910), ...cols(0, 8, 910, 1820)];
    const fl = stairFlightsFromLines(s, 2900, [lines])!;
    expect([fl[0].n, fl[2].n].sort()).toEqual([4, 8]);
    expect(count(fl)).toBe(13);
  });
  it('かね折れ: 角は図の線の所。斜めの線があれば 2 段', () => {
    // 西から昇り（y 0〜910）、東の角で南（y の増える側）へ曲がる
    const s = st({ kind: 'l', maxX: 4 * T + 910, maxY: 910 + 7 * T, turn: 'right' });
    const x1 = 4 * T + 910;
    const lines = [...cols(0, 4, 0, 910), ...Array.from({ length: 8 }, (_, i) => ln(4 * T, 910 + i * T, x1, 910 + i * T))];
    const one = stairFlightsFromLines(s, 2700, [lines])!;
    expect(one.map((f) => f.n)).toEqual([4, 1, 7]);
    const two = stairFlightsFromLines(s, 2700, [[...lines, ln(4 * T, 910, x1, 0)]])!;
    expect(two.map((f) => f.n)).toEqual([4, 2, 7]);
    const lay = stairLayout({ ...s, flights: two }, 14);
    expect(lay.pieces[lay.pieces.length - 1].maxY).toBeCloseTo(s.maxY, 0);
    expect(lay.pieces[lay.pieces.length - 1].dir).toEqual({ x: 0, y: 1 });
  });
  it('段数の指定・蹴上に合わない読みは使わない。塗りの縁だけの中央の線は段にしない', () => {
    expect(stairFlightsFromLines(st({ steps: 12 }), 2900, [cols(0, 14, 0, 910)])).toBeNull();
    expect(stairFlightsFromLines(st({ maxX: T * 6 }), 2900, [cols(0, 6, 0, 910)])).toBeNull();
    expect(stairFlightsFromLines(u(), 2100, [[...uTreads, ln(910, 910, 1820, 910, { source: 'fill' } as Partial<LineSeg>)]])!.map((f) => f.n)).toEqual([4, 1, 4]);
    expect(stairFlightsFromLines(st({}), 2900, [[]])).toBeNull();
  });
  it('段の番号・「15DN」の文字から段数を読む（寸法の数字は数えない）', () => {
    const at = (str: string, i = 0) => ({ str, x: 100 + i * 50, y: 400 });
    expect(writtenSteps(st({}), [[], [at('15DN')]])).toBe(15);
    expect(writtenSteps(st({}), [[], Array.from({ length: 14 }, (_, i) => at(String(i + 1), i))])).toBe(14);
    expect(writtenSteps(st({}), [[], [at('16'), at('3')]])).toBeUndefined();
  });
  it('番号の段数に合わせて、通り芯と重なる中央の線を段に数える・数えない', () => {
    const axis = ln(-900, 910, 2700, 910);
    expect(count(stairFlightsFromLines(u(), 2100, [[...uTreads, axis]]))).toBe(9);
    expect(count(stairFlightsFromLines(u(), 2100, [[...uTreads, axis]], 11))).toBe(10);
  });
});

describe('上下の階の片割れ', () => {
  const floors = () => [{ level: 1, height: 2900, stairs: [st({})], walls: [], rooms: [] }, { level: 2, height: 2900, stairs: [st({ id: 'D', entry: 'e', goesUp: false })], walls: [], rooms: [] }] as unknown as Floor[];
  it('降りる階段にも同じ段が付き、昇る階段に直すと元の並びに戻る', () => {
    const f = floors();
    readStairLines(f, () => ({ segs: cols(0, 14, 0, 910) }));
    const [a] = f[0].stairs;
    const [d] = f[1].stairs;
    expect(count(a.flights)).toBe(14);
    expect(count(d.flights)).toBe(14);
    expect(stairLayout(lowerStairFromUpper(d), 14).pieces.map((p) => [Math.round(p.minX), p.i])).toEqual(stairLayout(a, 14).pieces.map((p) => [Math.round(p.minX), p.i]));
    expect(stairTreadDepth(a, 14)).toBeCloseTo(T, 0);
  });
  it('切り替えで元の動き', () => {
    G.__NO_STAIR_LINES = true;
    const f = floors();
    readStairLines(f, () => ({ segs: cols(0, 14, 0, 910) }));
    expect(f[0].stairs[0].flights).toBeUndefined();
  });
  it('並びを 2 回逆にすると元どおり', () => {
    const s = u();
    const fl = stairFlightsFromLines(s, 2900, [[...uTreads, ln(910, 910, 1820, 0), ln(910, 910, 1820, 910), ln(910, 910, 1820, 1820)]])!;
    const d = u({ goesUp: false, turn: 'right' });
    const back = reversedFlights(reversedFlights(fl, stairFrame(s), stairFrame(d)), stairFrame(d), stairFrame(s));
    expect(stairLayout({ ...s, flights: back }, 14).pieces.map((p) => [p.i, Math.round(p.minX), Math.round(p.minY)])).toEqual(stairLayout({ ...s, flights: fl }, 14).pieces.map((p) => [p.i, Math.round(p.minX), Math.round(p.minY)]));
  });
  it('先の列が範囲の途中で着く折り返し: その先は上の階の床', () => {
    const fl = stairFlightsFromLines(u({ maxX: 2730 }), 2900, [[...cols(0, 8, 910, 1820), ...cols(4, 8, 0, 910)]])!;
    const first = fl[0].n;
    expect(stairFootprint({ ...u({ maxX: 2730 }), flights: fl })).toHaveLength(first === 8 ? 2 : 1);
  });
});

describe('折り返しの中央の壁の高さ', () => {
  const band = [ln(0, 857, 910, 857), ln(0, 963, 910, 963)];
  const rail = (y: number) => [ln(0, y, 910, y), ln(0, y + 50, 910, y + 50)];
  const lined = () => { const s = u(); return { ...s, flights: stairFlightsFromLines(s, 2100, [uTreads])! }; };
  /** 先の列（昇り切る列）の側の向き */
  const side = () => { const p = stairLayout(lined(), 14).pieces; return Math.sign((p[p.length - 1].minY + p[p.length - 1].maxY) / 2 - 910); };
  it('上の階の図の壁の太さの帯に、先の列の側の手すりが付いていれば、上の階の腰の高さまで', () => {
    const near = side() > 0 ? rail(1035) : rail(735);
    const far = side() > 0 ? rail(735) : rail(1035);
    expect(midWallReachesUp(lined(), [...band, ...near])).toBe(true);
    expect(stairLayout({ ...lined(), midWallUp: true }, 14).wallUp).toBe(true);
    // 帯だけ・昇り始めの列の手すりだけ・手すりだけでは決めない
    expect(midWallReachesUp(lined(), band)).toBe(false);
    expect(midWallReachesUp(lined(), [...band, ...far])).toBe(false);
    expect(midWallReachesUp(lined(), near)).toBe(false);
    G.__NO_STAIR_MID_WALL = true;
    expect(midWallReachesUp(lined(), [...band, ...near])).toBe(false);
  });
});

describe('階段の真上の階段', () => {
  const model = (x: number) => {
    const s = (id: string, dx: number) => u({ id, minX: dx, maxX: dx + 1820 });
    const rect = [P(-5000, -5000), P(9000, -5000), P(9000, 9000), P(-5000, 9000)];
    const fl = (level: number, stairs: Stair[]) => ({ level, height: 2900, elevation: (level - 1) * 2900, ceilingHeight: 2400, stairs, walls: [], openings: [], outline: [rect], rooms: [] });
    return { floors: [fl(1, [s('A', 0)]), fl(2, [s('B', x)]), fl(3, [])] } as unknown as BuildingModel;
  };
  it('下から上がってくる階段の開口の上では、昇り口を木の箱にしない', () => {
    for (const [x, over] of [[0, true], [4000, false]] as const) {
      const plan = planStairs(model(x));
      const top = plan.stairs.find((p) => p.level === 2)!;
      expect(stairOverHole(plan, top.stair, 2, top.steps)).toBe(over);
      expect(stairOverHole(plan, plan.stairs.find((p) => p.level === 1)!.stair, 1, 14)).toBe(false);
    }
    G.__NO_STAIR_OVER_HOLE = true;
    const plan = planStairs(model(0));
    expect(stairOverHole(plan, plan.stairs.find((p) => p.level === 2)!.stair, 2, 14)).toBe(false);
  });
});

describe('階高が後から変わったとき', () => {
  const floors = () => {
    const fl = stairFlightsFromLines(u(), 2100, [uTreads])!;
    const f = (level: number, s: Stair) => ({ level, elevation: 0, height: 2100, ceilingHeight: 2400, stairs: [{ ...s, flights: fl }] });
    return [f(1, u()), f(2, u({ goesUp: false }))];
  };
  const elev = (h: number) => ({ storyHeights: [h, 2900] }) as unknown as ElevationHeights;
  it('昇れない蹴上になる階段だけ、線の読みを使わない（上の階の図の片割れも同じ階高で見る）', () => {
    const ok = floors();
    applyElevationHeights(ok, elev(2050));
    expect(ok.map((f) => !!f.stairs[0].flights)).toEqual([true, true]);
    const ng = floors();
    applyElevationHeights(ng, elev(4000));
    expect(ng.map((f) => !!f.stairs[0].flights)).toEqual([false, false]);
  });
});
