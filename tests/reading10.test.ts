// 読み取りの 10 巡目（チケット 61: 端だけ曲がる階段・かね折れの短い先の脚・段の番号の位置・重なった階段）。
// どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Stair, Vec2 } from '../src/core/types';
import { effectiveStair, effectiveStepCount, mouthSpan, stairDrawing, stairFootprint, stairLayout } from '../src/core/stairs';
import { stairArrivalBlock, stairFirstStepBlock, stairMouthBlock } from '../src/core/stairCheck';
import { bendStackedStairs, buildFloor, detectPlans, reconcileStairs, splitStackedStairs, type MmText, type PageMm } from '../src/parser/assemble';
import { cornerMouth, endCorner, joinUpperCorner, noteLeg, straightenNarrow, yieldLeg } from '../src/parser/stairCorners';
import { mergeNumberedStairs, readNumberedStairs, stepNumberShift } from '../src/parser/stepNumbers';
import type { Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.2, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const T = 106;
const O = 5000;
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] => {
  const [a, b, c, d] = [O + Math.min(x0, x1) - T / 2, O + Math.min(y0, y1) - T / 2, O + Math.max(x0, x1) + T / 2, O + Math.max(y0, y1) + T / 2];
  return [P(a, b), P(c, b), P(c, d), P(a, d)];
};
const text = (str: string, x: number, y: number, size = 200): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
const st = (minX: number, minY: number, maxX: number, maxY: number, o: Partial<Stair>): Stair => ({ id: 'S', minX, minY, maxX, maxY, kind: 'straight', entry: 'w', goesUp: true, ...o });
const floor = (level: number, stairs: Stair[]): Floor => ({ level, stairs, rooms: [], walls: [], openings: [], outline: [[P(-1000, -1000), P(9000, -1000), P(9000, 9000), P(-1000, 9000)]], height: 2900 }) as unknown as Floor;
const box = (s: Stair) => [s.minX, s.minY, s.maxX, s.maxY].map((v) => Math.round(v));

/**
 * 上の壁に沿う直階段（段は x 910〜2,957 の 10 本、幅 910）。左の端 0〜910 が角の升で、下（ホール）から入る。
 * how: 升の中に描くもの（回り段の斜め線／折れた歩行線／段の番号／何も無い）
 */
function page(how: 'winder' | 'walk' | 'number' | 'none', level = 1): PageMm {
  const walls = [wallPoly(0, 0, 7280, 0), wallPoly(0, 5460, 7280, 5460), wallPoly(0, 0, 0, 5460), wallPoly(7280, 0, 7280, 5460), wallPoly(3230, 0, 3230, 5460), wallPoly(910, 910, 3230, 910)];
  const segs: Seg[] = walls.flatMap((poly) => poly.map((a, i) => ({ a, b: poly[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#808080' })));
  const L = (x0: number, y0: number, x1: number, y1: number) => segs.push(ln(O + x0, O + y0, O + x1, O + y1));
  for (let i = 0; i < 10; i++) L(910 + i * 227.5, 53, 910 + i * 227.5, 857);
  if (how === 'winder') L(910, 857, 53, 53);
  if (how === 'walk') { L(455, 455, 2900, 455); L(455, 455, 455, 940); }
  segs.push(ln(0, 0, 500, 0), ln(29000, 20500, 29700, 20500), ln(29700, 20000, 29700, 21000));
  const nums = how === 'number' ? Array.from({ length: 9 }, (_, i) => text(String(i + 1), i ? 910 + (i - 0.5) * 227.5 : 455, 300, 120)) : [];
  const texts = [text(level === 1 ? 'UP' : 'DN', 455, 1080), text('ホール', 1500, 1900, 300), text('洋室', 5200, 2500, 300), text('（6.0帖）', 5200, 2900, 250), text(`${level} 階`, 3000, 6500, 398), text('平 面 図', 4450, 6500, 398), ...nums];
  return { pageIndex: 0, segs, arcs: [], texts, fills: [], masks: [], colorFills: walls.map((poly) => ({ poly, color: '#808080' })) };
}
const readPage = (pg: PageMm, level = 1) => buildFloor(detectPlans([pg], [])[0], level, 0, []).stairs;

describe('端だけ曲がる階段（列の片方の端に角の升）', () => {
  for (const how of ['winder', 'walk', 'number'] as const)
    it(`升まで範囲に入れ、横から昇る（${how}）`, () => {
      const [s] = readPage(page(how));
      expect(s).toMatchObject({ kind: 'l', entry: 's', turn: 'right', goesUp: true, cornerSteps: how === 'winder' ? 2 : 1 });
      expect(Math.abs(s.minX - O)).toBeLessThan(120);
      expect(s.maxX - O).toBeGreaterThan(2900);
      expect(s.maxY - s.minY).toBeLessThan(1000);
    });
  it('決まりを切ると升が落ちる', () => {
    no('END_CORNER');
    const [s] = readPage(page('winder'));
    expect(s.kind === 'l' && s.minX - O < 120).toBe(false);
  });
  it('上の階の図（DN）も同じ形。降り口が升の横', () => {
    expect(readPage(page('winder', 2), 2)[0]).toMatchObject({ kind: 'l', entry: 's', goesUp: false, cornerSteps: 2 });
  });

  const r = { minX: 1000, minY: 0, maxX: 3000, maxY: 910 };
  const base = { r, alongX: true, gapLo: 910, gapHi: null, marks: [] as Vec2[], numbers: [] };
  it('回り段の線 2 本は 3 段回り。隣の升にも斜めの線がある（折り返しの回り段）・×印・深すぎる升は違う', () => {
    const fan = [ln(1000, 910, 90, 385), ln(1000, 910, 475, 0)];
    expect(endCorner({ ...base, segs: fan })).toMatchObject({ end: 'w', out: 's', steps: 3 });
    expect(endCorner({ ...base, segs: [ln(1000, 910, 90, 0), ln(1000, 910, 90, 1820)] })).toBeNull();
    expect(endCorner({ ...base, segs: [ln(1000, 910, 90, 0), ln(1000, 0, 90, 910)] })).toBeNull();
    expect(endCorner({ ...base, gapLo: 1500, segs: fan })).toBeNull();
    expect(endCorner({ ...base, gapLo: null, segs: fan })).toBeNull();
  });
  it('升の横が壁なら、口ではない', () => {
    const fan = [ln(1000, 910, 90, 0)];
    expect(endCorner({ ...base, segs: fan, wallAt: (p) => p.y > 850 && p.y < 980 })).toBeNull();
    expect(endCorner({ ...base, segs: fan, wallAt: (p) => p.x > 950 && p.y > 850 })).toMatchObject({ out: 's', steps: 2 });
  });
  it('歩行線が隣の列の真ん中まで渡るのは、折り返しの踊り場', () => {
    const walk = (y: number) => [ln(545, 455, 2900, 455), ln(545, 455, 545, y)];
    expect(endCorner({ ...base, segs: walk(950) })).toMatchObject({ out: 's', by: 'walk' });
    expect(endCorner({ ...base, segs: walk(1365) })).toBeNull();
  });
  it('升の先に短い脚（段 2 枚）が続く: 脚の長さまで範囲に入れる。歩行線が升の縁で切れて少しずれていても読む', () => {
    // 升 90〜1000 の中の L、升の下の脚（線は 60 ずれる）、脚の段の線 2 本
    const segs = [ln(480, 455, 1000, 455), ln(1000, 480, 2900, 480), ln(480, 455, 480, 910), ln(540, 910, 540, 1370), ln(90, 1140, 1000, 1140), ln(90, 1370, 1000, 1370)];
    expect(endCorner({ ...base, segs })).toMatchObject({ end: 'w', out: 's', steps: 1, by: 'walk', leg: 460 });
    // 先の線が列の側へ戻る（折り返し）・段の線が無い: 違う
    expect(endCorner({ ...base, segs: [...segs, ln(540, 1370, 2900, 1370)] })).toBeNull();
    expect(endCorner({ ...base, segs: segs.slice(0, 4) })).toBeNull();
    no('CORNER_LEG');
    expect(endCorner({ ...base, segs })).toBeNull();
  });
  it('隣の階の図で 2 つの脚が読めていれば、短い脚の読みは外して任せる。1 列しか読めていなければそのまま', () => {
    const run = (flights: number) => {
      const lo = st(0, 0, 3000, 1190, { kind: 'l', entry: 'e', turn: 'left', cornerSteps: 1, flightWidth: 900 });
      noteLeg(lo, { end: 'w', depth: 900, out: 's', steps: 1, by: 'walk', leg: 280 });
      yieldLeg([floor(1, [lo]), floor(2, [st(0, 0, 3000, 1820, { kind: 'l', entry: 's', goesUp: false })])], () => flights);
      return lo;
    };
    expect(run(2)).toMatchObject({ kind: 'straight', entry: 'e', maxY: 910 });
    expect(run(1)).toMatchObject({ kind: 'l', maxY: 1190 });
  });
  it('口が反対の端なら、まっすぐ進んだ先の升で曲がる', () => {
    const c = { end: 'e', depth: 910, out: 's', steps: 2, by: 'winder' } as const;
    expect(cornerMouth(c, 'w')).toEqual({ entry: 'w', turn: 'right' });
    expect(cornerMouth(c, 'e')).toEqual({ entry: 's', turn: 'left' });
  });
});

describe('端だけ曲がる階段の段割り', () => {
  const foot = st(0, 0, 2957, 910, { kind: 'l', entry: 's', turn: 'right', flightWidth: 910, cornerSteps: 2, treadPitch: 227.5 });
  const top = st(0, 0, 2957, 910, { kind: 'l', entry: 'w', turn: 'right', flightWidth: 910, cornerSteps: 1, treadPitch: 227.5 });
  const areas = (s: Stair, n: number) => stairLayout(s, n).pieces.reduce((a, p) => a + (p.poly ? Math.abs(p.poly.reduce((v, q, i, l) => { const w = l[(i + 1) % l.length]; return v + q.x * w.y - w.x * q.y; }, 0)) / 2 : (p.maxX - p.minX) * (p.maxY - p.minY)), 0);
  it('昇り口の升: 1・2 段目が回り段、残りが列。奥行 0 の段が無く、範囲をちょうど埋める', () => {
    const n = effectiveStepCount(2900, st(0, 0, 3640, 910, { ...foot, minX: 0, minY: 0, maxX: 3640, maxY: 910 }));
    expect(n).toBe(14);
    const { pieces } = stairLayout(foot, 14);
    expect(pieces.map((p) => p.i)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(pieces.slice(0, 2).every((p) => p.kind === 'winder' && p.maxX <= 911)).toBe(true);
    expect(pieces.slice(2).every((p) => p.kind === 'tread' && p.dir.x === 1 && p.maxX - p.minX > 150 && p.maxY - p.minY === 910)).toBe(true);
    expect(areas(foot, 14)).toBeCloseTo(2957 * 910, -2);
    expect(mouthSpan(foot)).toEqual([0, 910]);
  });
  it('昇り切る側の升: 最後の段が升で、横へ出る。直階段に戻さない', () => {
    expect(effectiveStair(top).kind).toBe('l');
    const { pieces } = stairLayout(top, 13);
    const last = pieces[12];
    expect(last).toMatchObject({ kind: 'winder', out: { x: 0, y: 1 }, minX: 2047, maxX: 2957 });
    expect(areas(top, 13)).toBeCloseTo(2957 * 910, -2);
    expect(stairFootprint(top).every((r) => r.minX >= 0 && r.maxX <= 2957 && r.maxY <= 910)).toBe(true);
    const d = stairDrawing(top, 2900);
    expect(d.arrow[0].y).toBeGreaterThan(850); // 矢じりは升の横の縁
    expect(d.arrow[0].x).toBeGreaterThan(2100);
    no('END_CORNER_LAYOUT');
    expect(effectiveStair(top).kind).toBe('straight');
  });
  it('口の先は升の幅だけで見る: 升の前が壁なら、列の前が開いていても塞がっている', () => {
    const hall = { polygon: [P(-2000, 910), P(5000, 910), P(5000, 4000), P(-2000, 4000)], type: 'hall', name: 'ホール' };
    const f = (x0: number, x1: number) => ({ ...floor(1, [foot]), rooms: [hall], walls: [{ id: 'W', a: P(x0, 910), b: P(x1, 910), thickness: 130 }] }) as unknown as Floor;
    expect(stairMouthBlock(f(-100, 950), foot)).toBe('壁');
    expect(stairFirstStepBlock(f(-100, 950), foot)?.what).toBe('壁');
    expect(stairMouthBlock(f(950, 3000), foot)).toBeNull();
    expect(stairFirstStepBlock(f(950, 3000), foot)).toBeNull();
    expect(stairArrivalBlock(floor(1, [top]), f(2000, 3000), top)).toBe('壁');
    expect(stairArrivalBlock(floor(1, [top]), f(0, 2000), top)).toBeNull();
  });
});

describe('かね折れの先の脚が、下の階の図では切断線で切れている', () => {
  const floors = (kind: Stair['kind'] = 'u') => [floor(1, [st(0, 0, 2275, 910, { kind, treadPitch: 227.5 })]), floor(2, [st(0, 0, 2275, 2275, { kind: 'l', entry: 's', turn: 'left', goesUp: false, flightWidth: 910 })])];
  it('1 列の幅の折り返しは直階段にしてから、上の階の図のかね折れに合わせる', () => {
    const f = floors();
    reconcileStairs(f, [], { marksOf: () => undefined, flightsOf: () => undefined });
    expect(f[0].stairs[0]).toMatchObject({ kind: 'l', entry: 'w', turn: 'right', flightWidth: 910 });
    expect(box(f[0].stairs[0])).toEqual([0, 0, 2275, 2275]);
    const g = floors();
    no('NARROW_STRAIGHT');
    no('UPPER_CORNER');
    reconcileStairs(g, [], { marksOf: () => undefined, flightsOf: () => undefined });
    expect(g[0].stairs[0].kind).toBe('u');
  });
  it('昇り口の向き・通りが合わないときは変えない。短い（1.8m 未満）切れ端・2 列の幅の折り返しもそのまま', () => {
    const f = floors('straight');
    f[0].stairs[0].entry = 'e';
    expect(joinUpperCorner(f)).toBe(0);
    const h = floors('straight');
    Object.assign(h[0].stairs[0], { minY: 1365, maxY: 2275 });
    expect(joinUpperCorner(h)).toBe(0);
    const k = [floor(1, [st(0, 0, 1365, 910, { kind: 'u' }), st(0, 0, 2275, 1820, { kind: 'u' })])];
    straightenNarrow(k);
    expect(k[0].stairs.map((s) => s.kind)).toEqual(['u', 'u']);
  });
});

describe('同じ場所に、下からの階段と上への階段が描かれている階', () => {
  /** 2 階: 上の列に 1 階からのかね折れ、下の列に 3 階への直階段（西から昇る）。1・3 階はどちらも 1 列ぶんで「折り返し」と読めている */
  const floors = (x0 = 0) => [
    floor(1, [st(910, 0, 3185, 910, { kind: 'u' })]),
    floor(2, [st(x0, 0, 3185, 2275, { kind: 'u', turn: 'left' })]),
    floor(3, [st(0, 1365, 3185, 2275, { kind: 'u', entry: 'e', goesUp: false })]),
  ];
  const marks = (up: Stair['entry']) => () => ({ up, downPos: P(2730, 2485) });
  it('上への直階段と、角で曲がって上がってくる階段に分ける', () => {
    const f = floors();
    splitStackedStairs(f, [], marks('w'));
    bendStackedStairs(f);
    expect(f[1].stairs[0]).toMatchObject({ kind: 'straight', entry: 'w' });
    expect(box(f[1].stairs[0])).toEqual([0, 1365, 3185, 2275]);
    expect(f[0].stairs[0]).toMatchObject({ kind: 'l', entry: 'w', turn: 'right' });
    expect(box(f[0].stairs[0])).toEqual([910, 0, 3185, 2275]);
    const g = floors();
    no('NARROW_STRAIGHT');
    splitStackedStairs(g, [], marks('w'));
    expect(g[1].stairs[0].kind).toBe('u');
  });
  it('下の階の階段が、升の先の短い脚まで読めてかね折れになっていても分ける', () => {
    const f = floors();
    const lo = st(910, 0, 3185, 1370, { kind: 'l', entry: 'w', turn: 'right', cornerSteps: 1, flightWidth: 910 });
    noteLeg(lo, { end: 'e', depth: 910, out: 's', steps: 1, by: 'walk', leg: 460 });
    f[0].stairs = [lo];
    splitStackedStairs(f, [], marks('w'));
    bendStackedStairs(f);
    expect(f[1].stairs[0]).toMatchObject({ kind: 'straight', entry: 'w' });
    expect(f[0].stairs[0]).toMatchObject({ kind: 'l', entry: 'w', turn: 'right' });
    expect(box(f[0].stairs[0])).toEqual([910, 0, 3185, 2275]);
  });
  it('直線の側の昇り口が、この階の範囲より先にあれば、そこまで', () => {
    const f = floors(910);
    splitStackedStairs(f, [], marks('w'));
    expect(box(f[1].stairs[0])).toEqual([0, 1365, 3185, 2275]);
    const g = floors(910);
    no('STACKED_REACH');
    splitStackedStairs(g, [], marks('w'));
    expect(g[1].stairs[0].minX).toBe(910);
  });
  it('UP が降り口と同じ端・文字が読めないとき（折り返しを重ねた階段の、片方の列だけが読めた）は分けない', () => {
    for (const m of [marks('e'), () => undefined]) {
      const f = floors();
      splitStackedStairs(f, [], m);
      expect(f[1].stairs[0].kind).toBe('u');
    }
  });
});

describe('段の番号が、段の端のほうに縦に並ぶ', () => {
  const nums = (x: number, n: number, y0 = 113) => Array.from({ length: n }, (_, i) => ({ str: String(i + 1), x, y: y0 + i * 227 }));
  /** 段の線（縦に進む直階段、x 0〜910）。cut = 番号の所で線が切れている */
  const treads = (n: number, cut: number | null) => Array.from({ length: n }, (_, i) => (cut == null ? [ln(0, i * 227, 910, i * 227)] : [ln(0, i * 227, cut - 90, i * 227), ln(cut + 90, i * 227, 910, i * 227)])).flat();
  it('幅は段の線の端から（番号の所で切れた線はつなぐ）', () => {
    for (const cut of [null, 780]) {
      const [q] = readNumberedStairs(nums(780, 12), treads(13, cut), () => false);
      expect([q.minX, q.maxX]).toEqual([0, 910]);
      expect([Math.round(q.minY), Math.round(q.maxY)]).toEqual([0, 2724]);
    }
    no('NUMBER_AT_EDGE');
    const [b] = readNumberedStairs(nums(780, 12), treads(13, 780), () => false);
    expect(b.maxX - b.minX === 910 && b.minX === 0).toBe(false);
  });
  it('段の線が無く、番号が片側の壁に寄っているとき: 壁から 910', () => {
    const [q] = readNumberedStairs(nums(780, 12), [], (p) => p.x >= 910);
    expect(q.maxX - q.minX).toBeGreaterThan(850);
    expect(q.maxX).toBeGreaterThan(850);
    no('NUMBER_AT_EDGE');
    const [b] = readNumberedStairs(nums(780, 12), [], (p) => p.x >= 910);
    expect(b.maxX - b.minX).toBeLessThan(700);
  });
  it('線の読みから落ちた最初と最後の段を、番号と段の線のある所まで足す', () => {
    const run = () => {
      const s = [st(0, 227, 910, 2497, { entry: 'n' })];
      mergeNumberedStairs(s, readNumberedStairs(nums(780, 12), treads(13, null), () => false), 1, { up: [], down: [] }, () => true);
      return [Math.round(s[0].minY), Math.round(s[0].maxY)];
    };
    expect(run()).toEqual([0, 2724]);
    no('NUMBER_REACH');
    expect(run()).toEqual([227, 2497]);
  });
});

describe('上下階をつなぐときの、段 1 枚ぶんのずれ', () => {
  it('昇り切る端の差が段 1 枚でも、下の階を上の階の範囲まで伸ばす', () => {
    const f = () => [floor(1, [st(0, 0, 2958, 910, { treadPitch: 227.5 })]), floor(2, [st(0, 0, 3185, 910, { entry: 'e', goesUp: false })])];
    const a = f();
    no('STRAIGHT_RUN_JOIN');
    reconcileStairs(a, [], { marksOf: () => undefined, flightsOf: () => undefined });
    expect(a[0].stairs[0].maxX).toBe(3185);
    no('ONE_TREAD_JOIN');
    const b = f();
    reconcileStairs(b, [], { marksOf: () => undefined, flightsOf: () => undefined });
    expect(b[0].stairs[0].maxX).toBe(2958);
  });
  it('途中の階が、上へ昇る階段に 1 から番号を振っていれば、番号で階の位置を合わせない', () => {
    const col = (y0: number) => Array.from({ length: 6 }, (_, i) => ({ str: String(i + 1), x: 500, y: y0 - i * 227 }));
    const lower = [...col(2000), { str: 'UP', x: 500, y: 2300 }];
    const upper = [...col(1773), { str: 'UP', x: 500, y: 2073 }];
    expect(stepNumberShift(lower, upper, true)).toBeNull();
    expect(stepNumberShift(lower, upper, false)).toEqual(P(0, 227)); // 最上階（下からの階段の番号）
    no('ALIGN_NUMBERS_OWN');
    expect(stepNumberShift(lower, upper, true)).toEqual(P(0, 227));
  });
});
