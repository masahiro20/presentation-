// 地下の外壁に、図面に無い窓を作らない:
//  - 壁の色の塗りが通り抜けている区間は窓ではない（柱と柱の間の壁の面の線を、サッシの線と読んでいた）
//  - 地下の階の外壁で、サッシの線が 1 本も無い「窓」は壁
//  - 2 面道路の敷地で、道路に面した辺に置けていた車庫のシャッターを、別の道路の側の壁へ動かさない
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, isBlindBasementWindow, type MmText, type PageMm } from '../src/parser/assemble';
import { relocateAutoShutters } from '../src/parser/ensureOpenings';
import { fillThroughWindows, type AngleGroup, type DetectedOpening, type Seg } from '../src/parser/walls';
import type { Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_FILL_THROUGH', '__NO_BASEMENT_BLIND_WALL', '__NO_KEEP_ROAD_SHUTTER']) delete G[k];
});

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const fillSegs = (poly: Vec2[], color = '#808080'): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const stroke = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.48, dashed: false, source: 'stroke' });
const T = 106;

describe('壁の色の塗りが通り抜けている「窓」', () => {
  const groups: AngleGroup[] = [{ theta: 0, u: P(1, 0), n: P(0, 1) }];
  const win = (t0: number, t1: number, sash = 0): DetectedOpening => ({ g: 0, o: 0, d: T, t0, t1, kind: 'window', confidence: 0.85, inner: sash, sash });
  it('1 本の長い塗りが開口の両端の先まで両面とも続いていれば、窓ではない', () => {
    const segs = fillSegs(rect(0, -T / 2, 10000, T / 2));
    const ops = [win(2000, 3700), win(8200, 9950)];
    expect(fillThroughWindows(groups, ops, segs)).toEqual(ops);
  });
  it('塗りが開口の端で切れている（塗りの壁に開けた窓）・片面だけ・白い塗り・白い抜きが重なる窓は、窓のまま', () => {
    const cut = [...fillSegs(rect(0, -T / 2, 2000, T / 2)), ...fillSegs(rect(3700, -T / 2, 10000, T / 2))];
    expect(fillThroughWindows(groups, [win(2000, 3700)], cut)).toEqual([]);
    const oneSide = fillSegs(rect(0, T / 2, 10000, 3000), '#e8d8b8'); // 部屋の床の塗りの縁（片面だけ）
    expect(fillThroughWindows(groups, [win(2000, 3700)], oneSide)).toEqual([]);
    const white = fillSegs(rect(0, -T / 2, 10000, T / 2), '#ffffff');
    expect(fillThroughWindows(groups, [win(2000, 3700)], white)).toEqual([]);
    const through = fillSegs(rect(0, -T / 2, 10000, T / 2));
    expect(fillThroughWindows(groups, [win(2000, 3700)], through, [rect(2000, -T / 2, 3700, T / 2)])).toEqual([]);
    // サッシの線のある窓（塗りを切らずに、塗りの上へサッシを描く図面）は窓のまま
    expect(fillThroughWindows(groups, [win(2000, 3700, 2)], through)).toEqual([]);
    // 戸・引戸の開口は見ない
    expect(fillThroughWindows(groups, [{ ...win(2000, 3700), kind: 'door' }], through)).toEqual([]);
  });
  it('塗りが柱の所で分かれていても、つないで切れ目が無ければ窓ではない。すき間があれば窓のまま', () => {
    const parts = [...fillSegs(rect(0, -T / 2, 2500, T / 2)), ...fillSegs(rect(2500, -T / 2, 2606, T / 2), '#c0c0c0'), ...fillSegs(rect(2606, -T / 2, 10000, T / 2))];
    const op = win(2000, 3700);
    expect(fillThroughWindows(groups, [op], parts)).toEqual([op]);
    G.__NO_FILL_CHAIN = true;
    expect(fillThroughWindows(groups, [op], parts)).toEqual([]);
    delete G.__NO_FILL_CHAIN;
    const gap = [...fillSegs(rect(0, -T / 2, 2500, T / 2)), ...fillSegs(rect(2900, -T / 2, 10000, T / 2))];
    expect(fillThroughWindows(groups, [op], gap)).toEqual([]);
    // 直交する壁が下から取り付く所（下の面の輪郭だけ 120mm 切れる）は、切れ目に数えない
    const tee = [...fillSegs([P(0, -T / 2), P(10000, -T / 2), P(10000, T / 2), P(2660, T / 2), P(2660, 900), P(2540, 900), P(2540, T / 2), P(0, T / 2)])];
    expect(fillThroughWindows(groups, [op], tee)).toEqual([op]);
  });
  it('決まりを切ると何も返さない', () => {
    G.__NO_FILL_THROUGH = true;
    expect(fillThroughWindows(groups, [win(2000, 3700)], fillSegs(rect(0, -T / 2, 10000, T / 2)))).toEqual([]);
  });
});

describe('地下の階の外壁: サッシの線の無い「窓」は壁', () => {
  const O = 5000;
  const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x, y, size, angle: 0 });
  const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
    x0 === x1 ? rect(O + x0 - T / 2, O + Math.min(y0, y1) - T / 2, O + x0 + T / 2, O + Math.max(y0, y1) + T / 2) : rect(O + Math.min(x0, x1) - T / 2, O + y0 - T / 2, O + Math.max(x0, x1) + T / 2, O + y0 + T / 2);
  /**
   * 納戸 6,000 × 4,000。上の壁は、左の角の柱（壁厚の四角）から 910 までが壁の両面の線だけ（塗りなし）、910 から右が塗りの壁。
   * 内側の面の線は、塗りの壁の所まで続いている（柱と柱の間に壁の面の線を引いた描き方）。
   * sash: 開口の内に、芯を通るサッシの線を足す
   */
  function page(sash: boolean): PageMm {
    const post = rect(O - T / 2, O - T / 2, O + T / 2, O + T / 2);
    const post2 = rect(O + 963 - T / 2, O - T / 2, O + 963 + T / 2, O + T / 2);
    const walls = [wallPoly(1016 + T / 2, 0, 6000, 0), wallPoly(6000, 0, 6000, 4000), wallPoly(0, 4000, 6000, 4000), wallPoly(0, T, 0, 4000)];
    const segs: Seg[] = [...walls.flatMap((w) => fillSegs(w, '#969696')), ...fillSegs(post, '#c8c8c8'), ...fillSegs(post2, '#969696')];
    for (const q of [post, post2]) for (let i = 0; i < 4; i++) segs.push(stroke(q[i].x, q[i].y, q[(i + 1) % 4].x, q[(i + 1) % 4].y));
    segs.push(stroke(O + T / 2, O - T / 2, O + 910 - T / 2, O - T / 2), stroke(O + T / 2, O + T / 2, O + 1820, O + T / 2));
    if (sash) segs.push(stroke(O + T / 2, O - 12, O + 520, O - 12), stroke(O + 440, O + 12, O + 910 - T / 2, O + 12));
    segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' });
    return { pageIndex: 0, segs, arcs: [], texts: [text('納戸', O + 3000, O + 2000)], fills: [], masks: [], colorFills: [...walls.map((poly) => ({ poly, color: '#969696' })), { poly: post, color: '#c8c8c8' }, { poly: post2, color: '#969696' }] } as unknown as PageMm;
  }
  const read = (level: number, sash = false, warnings: string[] = []): Floor => {
    const plans = detectPlans([page(sash)], []);
    expect(plans.length).toBe(1);
    return buildFloor(plans[0], level, 0, warnings);
  };
  const windows = (f: Floor) => f.openings.filter((o) => o.kind === 'window');

  it('見分け: 地下の階の外壁の窓で、開口の内に収まる線（サッシの線）が 1 本も無いもの', () => {
    expect(isBlindBasementWindow(0, true, { kind: 'window', sash: 0 })).toBe(true);
    expect(isBlindBasementWindow(-1, true, { kind: 'window', sash: 0 })).toBe(true);
    // 地上の階・間仕切り・サッシの線のある窓・戸・線を数えていない開口は対象外
    expect(isBlindBasementWindow(1, true, { kind: 'window', sash: 0 })).toBe(false);
    expect(isBlindBasementWindow(0, false, { kind: 'window', sash: 0 })).toBe(false);
    expect(isBlindBasementWindow(0, true, { kind: 'window', sash: 2 })).toBe(false);
    expect(isBlindBasementWindow(0, true, { kind: 'door', sash: 0 })).toBe(false);
    expect(isBlindBasementWindow(0, true, { kind: 'window' })).toBe(false);
  });
  it('決まりを切ると当たらない（直す前）', () => {
    G.__NO_BASEMENT_BLIND_WALL = true;
    expect(isBlindBasementWindow(0, true, { kind: 'window', sash: 0 })).toBe(false);
  });
  it('サッシの線のある窓は、地下の階でも地上の階でも窓のまま', () => {
    expect(windows(read(0, true)).length).toBe(1);
    expect(windows(read(1, true)).length).toBe(1);
  });
  it('両面の線だけの区間は、地下の階で窓にならない', () => {
    expect(windows(read(0)).length).toBe(0);
  });
});

describe('常識で補った車庫のシャッターの置き直し: 道路が 2 面のとき', () => {
  const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 160, exterior: true });
  const build = () => {
    const garage: Room = { id: 'g', name: '車庫', type: 'garage', polygon: rect(0, 0, 8000, 6000), labelPos: P(4000, 3000), area: 48 };
    const walls = [wall('top', P(0, 0), P(8000, 0)), wall('right', P(8000, 0), P(8000, 6000)), wall('bottom', P(8000, 6000), P(0, 6000)), wall('left', P(0, 6000), P(0, 0))];
    const openings: Opening[] = [{ id: 'bottom-ASH1', wallId: 'bottom', kind: 'shutter', t0: 1000, t1: 7000, sill: 0, height: 2300, hingeAtStart: true, confidence: 0.5 }];
    return { walls, openings, rooms: [garage] };
  };
  it('いまの辺がもう 1 つの道路に面していれば動かさない', () => {
    const f = build();
    expect(relocateAutoShutters(f.walls, f.openings, f.rooms, 'top', 0, ['top', 'bottom'])).toBe(false);
    expect(f.openings.map((o) => o.wallId)).toEqual(['bottom']);
  });
  it('道路が 1 面だけなら、今までどおり道路側へ置き直す', () => {
    const f = build();
    expect(relocateAutoShutters(f.walls, f.openings, f.rooms, 'top', 0, ['top'])).toBe(true);
    expect(f.openings.every((o) => o.wallId === 'top')).toBe(true);
  });
  it('決まりを切ると、2 面道路でも 1 つ目の道路の側へ動く（直す前）', () => {
    G.__NO_KEEP_ROAD_SHUTTER = true;
    const f = build();
    expect(relocateAutoShutters(f.walls, f.openings, f.rooms, 'top', 0, ['top', 'bottom'])).toBe(true);
    expect(f.openings.every((o) => o.wallId === 'top')).toBe(true);
  });
});
