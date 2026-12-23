// 吹抜を囲む木の色の手すり壁・吹抜の外の床・名前の無い床と「ホール」のひと続き（作り物の図面で、読み取りの流れ全体を通す）
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, splitStairRooms, straightPartsOfCurves, type MmText, type PageMm } from '../src/parser/assemble';
import type { Seg } from '../src/parser/walls';
import type { Floor, Vec2 } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { for (const k of ['__NO_HALL_MERGE', '__NO_VOID_RAILS', '__NO_LABEL_INSIDE', '__NO_CURVE_STRAIGHT']) delete G[k]; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const O = 5000;
const H = 53;
/** 7,280 × 9,100 の 2 階。上半分（奥行 4,095）に吹抜 3,640 × 2,730（右・左・下が手すり壁。下の手すりは左の 1,220 が切れている）。下に廊下「ホール」と洋室 2 つ */
function page(): PageMm {
  const segs: Seg[] = [];
  const colorFills: { poly: Vec2[]; color: string }[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number, color = '#808080') => {
    const r = x0 === x1 ? rect(O + x0 - H, O + y0 - H, O + x0 + H, O + y1 + H) : rect(O + x0 - H, O + y0 - H, O + x1 + H, O + y0 + H);
    colorFills.push({ poly: r, color });
    r.forEach((a, i) => segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' }));
  };
  wall(0, 0, 7280, 0);
  wall(0, 9100, 7280, 9100);
  wall(0, 0, 0, 9100);
  wall(7280, 0, 7280, 9100);
  wall(0, 4095, 2730, 4095);
  wall(3640, 4095, 7280, 4095);
  wall(2730, 4095, 2730, 9100);
  wall(3640, 4095, 3640, 9100);
  const WOOD = '#eedbbb';
  wall(1820, 0, 1820, 2730, WOOD);
  wall(5460, 0, 5460, 2730, WOOD);
  wall(3040, 2730, 5460, 2730, WOOD);
  // 左上の直階段（段の線 11 本・DN）
  for (let k = 0; k < 11; k++) segs.push({ a: P(O + 60, O + 200 + 227.5 * k), b: P(O + 850, O + 200 + 227.5 * k), width: 0.2, dashed: false, source: 'stroke' });
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' });
  const t = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
  return { pageIndex: 0, segs, arcs: [], texts: [t('DN', 455, 2900, 250), t('吹抜', 3640, 1300), t('洋室', 1300, 6600), t('寝室', 5400, 6600), t('ホール', 3185, 6600), t('2 階', 1500, 10400, 398), t('平 面 図', 2950, 10400, 398)], fills: [], masks: [], colorFills };
}
const read = (): Floor => {
  const plans = detectPlans([page()], []);
  expect(plans).toHaveLength(1);
  const f = buildFloor(plans[0], 2, 0, []);
  splitStairRooms(f);
  return f;
};
const area = (f: Floor, type: string) => f.rooms.filter((r) => r.type === type).reduce((s, r) => s + r.area, 0);

describe('吹抜と、まわりのホール', () => {
  it('吹抜は手すり壁の内側だけ。まわりの床は、廊下の「ホール」とひと続きの 1 室', () => {
    const f = read();
    expect(area(f, 'void')).toBeLessThan(11);
    const halls = f.rooms.filter((r) => r.type === 'hall');
    expect(halls).toHaveLength(1);
    expect(halls[0].area).toBeGreaterThan(22);
  });
  it('手すり壁の決まりを切ると、吹抜がまわりの床まで広がる（直す前）', () => {
    G.__NO_VOID_RAILS = true;
    expect(area(read(), 'void')).toBeGreaterThan(20);
  });
  it('ホールをつなぐ決まりを切ると、名前の無い床が別の区画になる（直す前）', () => {
    G.__NO_HALL_MERGE = true;
    const f = read();
    expect(f.rooms.filter((r) => r.type === 'hall').length).toBeGreaterThan(1);
  });
});

describe('R 壁の続きの真っすぐな区間', () => {
  const w = (a: Vec2, b: Vec2, joinedA: boolean, joinedB: boolean) => {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    return { a, b, u, n: { x: -u.y, y: u.x }, d: 104, t0: 0, t1: L, o: 0, g: -1000, openings: [], joinedA, joinedB };
  };
  // 左の R の端 (2000, 1000) と、右の R の端 (3820, 1000) の間の帯
  const curved = [w(P(1200, 1800), P(1500, 1200), false, true), w(P(1500, 1200), P(2000, 1000), true, false), w(P(3820, 1000), P(4600, 700), false, false)];
  const strip = rect(2000, 947, 3820, 1053);
  it('R の端につながる同じ塗りの帯を壁に足す', () => {
    const got = straightPartsOfCurves([strip], curved, []);
    expect(got).toHaveLength(1);
    expect(Math.round(got[0].t1)).toBe(1820);
    G.__NO_CURVE_STRAIGHT = true;
    expect(straightPartsOfCurves([strip], curved, [])).toEqual([]);
  });
  it('R の端から離れた帯・もう壁になっている帯は足さない', () => {
    expect(straightPartsOfCurves([rect(2400, 947, 3400, 1053)], curved, [])).toEqual([]);
    expect(straightPartsOfCurves([strip], curved, [w(P(1900, 1000), P(3900, 1000), false, false)])).toEqual([]);
    expect(straightPartsOfCurves([strip], [], [])).toEqual([]);
  });
});
