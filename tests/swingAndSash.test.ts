// 円弧のある窓・引戸を開き戸に（swingArcs.ts）、窓の幅をサッシの線の束に（sashSpans.ts）、R の壁の角の弧を戸に残さない（walls.ts）。図形は作り物
import { afterEach, describe, expect, it } from 'vitest';
import { hasSwingArc, swingByArc } from '../src/parser/swingArcs';
import { applySashTags } from '../src/parser/sashTags';
import { isBareGap, isShutterFront } from '../src/parser/bareGap';
import { fitSashSpans, sashSpans } from '../src/parser/sashSpans';
import { curvedWallChords, DEFAULTS, type Arc, type Seg } from '../src/parser/walls';
import type { Opening, Vec2, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.__NO_SWING_ARC;
  delete g.__NO_ROUND_WALL_ARC;
  delete g.__NO_SASH_SPANS;
  delete g.__NO_ROUND_WALL_TWIN;
});
const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.12, dashed: false, source: 'stroke' });
const quarter = (cx: number, cy: number, r: number, a0deg: number): Arc => {
  const k = 0.5523;
  const a0 = (a0deg * Math.PI) / 180;
  const a1 = a0 + Math.PI / 2;
  const p = (a: number): Vec2 => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  const t = (a: number): Vec2 => ({ x: -Math.sin(a), y: Math.cos(a) });
  const p0 = p(a0);
  const p3 = p(a1);
  return { p0, p1: { x: p0.x + t(a0).x * r * k, y: p0.y + t(a0).y * r * k }, p2: { x: p3.x - t(a1).x * r * k, y: p3.y - t(a1).y * r * k }, p3 };
};
const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 160, exterior: true });
const W = wall('W1', { x: 0, y: 0 }, { x: 6000, y: 0 });
const op = (kind: Opening['kind'], t0: number, t1: number, wallId = 'W1'): Opening => ({ id: `${wallId}-${t0}`, wallId, kind, t0, t1, sill: 900, height: 1000, confidence: 0.75 });

describe('開き戸の円弧', () => {
  it('吊元が開口の端にあり、半径が幅と合えば、窓・引戸・開口は開き戸', () => {
    for (const k of ['window', 'sliding', 'open'] as const) {
      const ops = [op(k, 1000, 1800)];
      expect(swingByArc([W], ops, [quarter(1040, 0, 735, 0)])).toBe(1);
      expect(ops[0]).toMatchObject({ kind: 'door', hingeAtStart: true, swingSide: 1, sill: 0 });
    }
  });
  it('円弧のある玄関の候補は、窓の札で窓にしない（テラスドア・勝手口）', () => {
    const texts = [{ str: '床付', x: 1400, y: 900, size: 100, angle: 0 }, { str: 'FIX', x: 1400, y: 750, size: 100, angle: 0 }, { str: '07420', x: 1400, y: 600, size: 100, angle: 0 }];
    for (const arcs of [[quarter(1000, 0, 735, 0)], []]) {
      const o = op('entrance', 1000, 1800);
      applySashTags({ level: 1, walls: [W], openings: [o], rooms: [] }, texts, 2400, hasSwingArc([W], arcs));
      expect(o.kind).toBe(arcs.length ? 'entrance' : 'window');
    }
  });
  it('曲がった壁の内と外の 2 本の弧は、戸の開く弧にしない', () => {
    const ops = [op('sliding', 1000, 1800)];
    const round = [quarter(1040, 0, 735, 0), quarter(1040, 0, 890, 0)];
    expect(swingByArc([W], ops, round)).toBe(0);
    expect(ops[0].kind).toBe('sliding');
    expect(hasSwingArc([W], round)(ops[0])).toBe(false);
    g.__NO_ROUND_WALL_ARC = true;
    expect(swingByArc([W], ops, round)).toBe(1);
  });
  it('幅の狭い窓の円弧（縦すべり出し窓）は、窓のまま', () => {
    expect(swingByArc([W], [op('window', 1000, 1600)], [quarter(1000, 0, 590, 0)])).toBe(0);
  });
  it('幅の合わない円弧・離れた円弧・ほかの戸が使っている円弧では変えない', () => {
    const arc = quarter(1000, 0, 735, 0);
    for (const [o, a] of [[op('window', 1000, 2700), arc], [op('window', 1000, 1800), quarter(1000, 700, 735, 0)]] as const) expect(swingByArc([W], [o], [a])).toBe(0);
    const side = wall('W2', { x: 1000, y: 0 }, { x: 1000, y: 3000 });
    const ops = [op('window', 1000, 1800), op('door', 0, 780, 'W2')];
    expect(swingByArc([W, side], ops, [arc])).toBe(0);
    g.__NO_SWING_ARC = true;
    expect(swingByArc([W], [op('window', 1000, 1800)], [arc])).toBe(0);
  });
});

describe('サッシの線の束', () => {
  const sash = (a: number, b: number) => [-55, -19, 20, 51].map((y, i) => seg(a + i * 8, y, b - i * 8, y));
  it('次の柱まで広がった窓を、束の端までにする', () => {
    const ops = [op('window', 60, 2290)];
    expect(fitSashSpans([W], ops, sash(590, 2262))).toBe(1);
    expect([ops[0].t0, ops[0].t1]).toEqual([590, 2262]);
  });
  it('柱をはさんで並ぶ 2 つの束は、2 つの窓', () => {
    const ops = [op('window', 3780, 5520)];
    fitSashSpans([W], ops, [...sash(3800, 4560), ...sash(4710, 5470)]);
    expect(ops.map((o) => [o.t0, o.t1])).toEqual([[3800, 4560], [4710, 5470]]);
  });
  it('枠の中で重なる障子は 1 つの窓。線が 3 段に満たない所・ほぼ同じ幅は変えない', () => {
    const slide = [...sash(1000, 2650), ...[-10, 0, 10].map((y) => seg(1000, y, 1850, y)), ...[30, 38, 46].map((y) => seg(1800, y, 2650, y))];
    expect(sashSpans(W, 950, 2700, slide)).toEqual([[1000, 2650]]);
    const ops = [op('window', 950, 2700)];
    expect(fitSashSpans([W], ops, slide)).toBe(0);
    expect(fitSashSpans([W], [op('window', 60, 2290)], sash(590, 2262).slice(0, 2))).toBe(0);
  });
});

describe('印を使う図面の、板の線の無い切れ目', () => {
  const o = { kind: 'window', confidence: 0.75, inner: 0, sash: 0 };
  it('中に線が 1 本も無い切れ目だけ', () => {
    expect(isBareGap(o)).toBe(true);
    for (const x of [{ inner: 1, sash: 1 }, { confidence: 0.85 }, { kind: 'door' }, { inner: undefined, sash: undefined }]) expect(isBareGap({ ...o, ...x })).toBe(false);
  });
});

describe('車庫のシャッター', () => {
  it('2m 以上の開口のそばに「シャッター」', () => {
    expect(isShutterFront(2600, ['ガレージ', 'ｼｬｯﾀｰ'])).toBe(true);
    expect(isShutterFront(900, ['シャッター'])).toBe(false);
    expect(isShutterFront(2600, ['シャッター付き引違い窓'])).toBe(false);
  });
});

describe('R の壁の角', () => {
  it('二重に描かれた同じ円の弧も、戸の円弧に残さない', () => {
    const ends = [seg(860, -900, 860, 0), seg(965, -900, 965, 0), seg(-900, 860, 0, 860), seg(-900, 965, 0, 965)].map((s) => ({ ...s, width: 0.36 }));
    const arcs = [quarter(0, 0, 860, 0), quarter(0, 0, 965, 0), quarter(1, 1, 968, 3)];
    const O = { ...DEFAULTS };
    expect(curvedWallChords(arcs, ends, null, O).used.size).toBe(3);
    g.__NO_ROUND_WALL_TWIN = true;
    expect(curvedWallChords(arcs, ends, null, O).used.size).toBe(2);
  });
});
