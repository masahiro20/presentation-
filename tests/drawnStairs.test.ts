// 階段の、図に段が描いてある範囲（Stair.drawn）。全長（3D・段数）は動かさず、別に持つ。どれも作り物の形
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Stair, Vec2 } from '../src/core/types';
import { drawnRectOf, stairDrawing, stairLayout } from '../src/core/stairs';
import { dropFlightsIfReshaped } from '../src/core/stairEdit';
import { breakLinesIn, readDrawnStairs } from '../src/parser/drawnStairs';
import { joinShortLegStairs } from '../src/parser/shortLegStair';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1) });
const G0 = 227.5;
/** 直階段（西から昇る 13 段・幅 910） */
const straight = (o: Partial<Stair> = {}): Stair => ({ id: 'S', minX: 0, minY: 0, maxX: G0 * 13, maxY: 910, kind: 'straight', entry: 'w', goesUp: true, ...o });
const treads = (i0: number, i1: number, y0 = 0, y1 = 910) => Array.from({ length: i1 - i0 + 1 }, (_, i) => ln((i0 + i) * G0, y0, (i0 + i) * G0, y1));
/** x のあたりで列を横切る切断線（ジグザグの破れ線） */
const cut = (x: number) => [ln(x - 60, -100, x - 10, 380), ln(x - 10, 380, x + 90, 430), ln(x + 90, 430, x - 90, 480), ln(x - 90, 480, x + 10, 530), ln(x + 10, 530, x + 60, 1010)];
const read = (st: Stair, segs: ReturnType<typeof ln>[]) => {
  readDrawnStairs([{ level: 1, height: 2900, stairs: [st] } as unknown as Floor], () => segs);
  return st;
};

describe('階段の、図に描いてある範囲', () => {
  it('切断線までを別に持ち、全長・段の割り付けは変えない', () => {
    const before = straight();
    const st = read(straight(), [...treads(0, 6), ...cut(6.5 * G0)]);
    expect(st).toMatchObject({ minX: 0, maxX: G0 * 13, kind: 'straight', entry: 'w' });
    const r = drawnRectOf(st);
    expect(r.minX).toBeCloseTo(0, 0);
    expect(Math.abs(r.maxX - 6.5 * G0)).toBeLessThan(60);
    expect(r.maxY - r.minY).toBeCloseTo(910, 0);
    expect(stairLayout(st, 14).pieces).toEqual(stairLayout(before, 14).pieces);
    no('STAIR_DRAWN');
    expect(read(straight(), [...treads(0, 6), ...cut(6.5 * G0)]).drawn).toBeUndefined();
  });
  it('切断線の先にも同じ間隔の段が続く（途中の階の図）なら、全長が描いてある', () => {
    expect(read(straight(), [...treads(0, 13), ...cut(6.5 * G0)]).drawn).toBeUndefined();
  });
  it('切断線が無くても、段の線が途中で終わればそこまで（階段下が箱の収納）', () => {
    const r = drawnRectOf(read(straight(), treads(0, 7)));
    expect(Math.abs(r.maxX - 7 * G0)).toBeLessThan(5);
    // その先の、段より詰まった線（棚・板張り）は段に数えない
    const shelves = Array.from({ length: 26 }, (_, i) => ln(7 * G0 + 50 + i * 50, 0, 7 * G0 + 50 + i * 50, 910));
    expect(Math.abs(drawnRectOf(read(straight(), [...treads(0, 7), ...shelves])).maxX - 7 * G0)).toBeLessThan(60);
    // 段が 4 本以下しか読めないとき・全部描いてあるときは決めない
    expect(read(straight(), treads(0, 3)).drawn).toBeUndefined();
    expect(read(straight(), treads(0, 13)).drawn).toBeUndefined();
  });
  it('ただの斜めの線・段の外の破れ線は、切断線ではない', () => {
    expect(breakLinesIn(cut(1000), straight())).toHaveLength(1);
    expect(breakLinesIn([ln(900, -100, 950, 380), ln(960, 530, 1010, 1010)], straight())).toHaveLength(0);
    expect(read(straight(), [...treads(0, 13), ...cut(-400)]).drawn).toBeUndefined();
  });
  it('平行移動・昇り口を回しても、描いてある範囲は階段についてくる', () => {
    const st = read(straight(), [...treads(0, 6), ...cut(6.5 * G0)]);
    const moved = { ...st, minX: st.minX + 1000, maxX: st.maxX + 1000 };
    expect(drawnRectOf(moved).maxX - drawnRectOf(st).maxX).toBeCloseTo(1000, 3);
    const turned: Stair = { ...st, entry: 'n', minX: 0, maxX: 910, minY: 0, maxY: G0 * 13 };
    expect(drawnRectOf(turned).maxY).toBeCloseTo(drawnRectOf(st).maxX, 3);
  });
  it('清書の平面図の切断線は、元の図面の切断線の段に入る', () => {
    const solid = (s: Stair) => stairDrawing(s, 2900).risers.filter((r) => !r.above).length;
    const st = read(straight(), [...treads(0, 9), ...cut(9.5 * G0)]);
    expect(st.drawn).toBeTruthy();
    expect(solid(st)).toBeGreaterThan(solid(straight()));
  });
  it('人が大きさ・昇り口を変えたら、元の図面の範囲はやめる（移動だけなら残す）', () => {
    const st = straight({ drawn: { s0: 0, s1: 0.5, t0: 0, t1: 1 } });
    const moved = { ...st, minX: 500, maxX: st.maxX + 500 };
    dropFlightsIfReshaped(st, moved);
    expect(moved.drawn).toBeTruthy();
    const wide = { ...st, maxY: 1200 };
    dropFlightsIfReshaped(st, wide);
    expect(wide.drawn).toBeUndefined();
  });
});

describe('最初の列が短いかね折れ（角の升が手すりだけの図）', () => {
  // 上の階は、長い列の手前まで（升は範囲に入っていない）で、幅だけ広い直階段と読まれている
  const run = (up: Vec2) => {
    const a = straight({ minX: 910, maxX: 3185, goesUp: true });
    const b = straight({ minX: 910, maxX: 3185, maxY: 1365, entry: 'e', goesUp: false });
    joinShortLegStairs([{ level: 1, stairs: [a] }, { level: 2, stairs: [b] }] as unknown as Floor[], (f) => (f.level === 1 ? { up: [up] } : undefined));
    return [a, b];
  };
  it('UP の文字が、範囲の先の 1 升ぶんの横にあれば、升まで伸ばす', () => {
    expect(run(P(455, 1500))).toMatchObject([{ kind: 'l', entry: 's', minX: 0, maxX: 3185, maxY: 1365, flightWidth: 910 }, { kind: 'l', entry: 'e', minX: 0 }]);
    no('SHORT_LEG_BEYOND');
    expect(run(P(455, 1500))[0].kind).toBe('straight');
  });
  it('UP の文字がまっすぐの昇り口にあれば、そのまま', () => {
    expect(run(P(700, 455))[0]).toMatchObject({ kind: 'straight', minX: 910 });
  });
});
