/**
 * 読み取り 4 巡目の追加（チケット 40）: 破線の軒先、踊り場で折り返す階段、長音の書き方。形はすべて作り物
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, RoofPatch, Room, Stair, Vec2 } from '../src/core/types';
import type { Seg } from '../src/parser/walls';
import { applyEaveRoofs, dashLines, eaveRoofM2, readEaveRoofs } from '../src/parser/eaveLines';
import { foldAtLanding } from '../src/parser/landingStairs';
import { stairRangeGap } from '../src/core/stairCheck';
import { classifyRoomName, fixLongVowel } from '../src/parser/labels';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_EAVE_LINES', '__NO_LANDING_FOLD', '__NO_LONG_VOWEL']) delete g[k];
});
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const floor = (level: number, outline: Vec2[][], extra: Partial<Floor> = {}): Floor => ({ level, name: `${level}F`, elevation: 0, height: 2900, walls: [], openings: [], rooms: [], stairs: [], outline, ...extra }) as unknown as Floor;
/** 80mm の線と 60mm のすき間の破線 */
const dashed = (a: Vec2, b: Vec2): Seg[] => {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const out: Seg[] = [];
  for (let t = 0; t + 80 <= L; t += 140) out.push({ a: { x: a.x + u.x * t, y: a.y + u.y * t }, b: { x: a.x + u.x * (t + 80), y: a.y + u.y * (t + 80) }, width: 0.12, source: 'stroke' } as Seg);
  return out;
};

describe('破線の軒先（屋根付きテラス）', () => {
  // L 字の家（1 階 61.8㎡）。南の入隅（幅 5,460）に、深さ 1,820 の破線。2 階は北の半分
  const L1 = [{ x: 0, y: 0 }, { x: 9100, y: 0 }, { x: 9100, y: 5460 }, { x: 3640, y: 5460 }, { x: 3640, y: 9100 }, { x: 0, y: 9100 }];
  const floors = () => [floor(1, [L1]), floor(2, [box(0, 0, 9100, 5460)])];
  const pair = [...dashed({ x: 3700, y: 7230 }, { x: 9090, y: 7230 }), ...dashed({ x: 3700, y: 7330 }, { x: 9090, y: 7330 })];
  const base = (9100 * 5460 + 3640 * 3640) / 1e6;
  const table = base + (5460 * 1820) / 1e6;

  it('2 本ひと組の破線は、芯の 1 本に読む。実線は破線にしない', () => {
    const l = dashLines(pair);
    expect(l).toHaveLength(1);
    expect(l[0].c).toBeCloseTo(7280, 0);
    expect(dashLines([{ a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, width: 0.12, source: 'stroke' } as Seg])).toHaveLength(0);
  });
  it('面積表の建築面積に合えば、外壁から破線までを屋根にする（上下の階の外形が重なる辺でも）', () => {
    const r = readEaveRoofs(floors(), pair, { x: 0, y: 0 }, table)!;
    expect(r.roofs).toHaveLength(1);
    expect(r.roofs[0].high).toBe('n');
    expect(r.after).toBeCloseTo(table, 1);
    const m: { floors: Floor[]; roofPatches?: RoofPatch[] } = { floors: floors() };
    expect(applyEaveRoofs(m, r)).toContain('建築面積');
    expect(m.roofPatches![0].source).toBe('plan');
    expect(eaveRoofM2(m)).toBeCloseTo((5460 * 1820) / 1e6, 1);
  });
  it('面積表が無い・合わない・外形だけで足りている・決まりを切ったときは、何もしない', () => {
    expect(readEaveRoofs(floors(), pair, { x: 0, y: 0 }, undefined)).toBeNull();
    expect(readEaveRoofs(floors(), pair, { x: 0, y: 0 }, table + 6)).toBeNull();
    expect(readEaveRoofs(floors(), pair, { x: 0, y: 0 }, base)).toBeNull();
    g.__NO_EAVE_LINES = true;
    expect(readEaveRoofs(floors(), pair, { x: 0, y: 0 }, table)).toBeNull();
  });
  it('線の一部しか外壁に向かい合わない破線（敷地・駐車場の線）は、屋根の候補にしない', () => {
    const wide = dashed({ x: 1000, y: 10900 }, { x: 14000, y: 10900 });
    expect(readEaveRoofs(floors(), wide, { x: 0, y: 0 }, base + 13)).toBeNull();
  });
});

describe('踊り場で折り返す階段', () => {
  const room = (p: Vec2[]): Room => ({ id: 'R1', name: '階段', type: 'stairs', polygon: p, area: 3.7, labelPos: p[0] }) as Room;
  const make = (depth = 910) => {
    const lo: Stair = { id: 'S1', minX: 2000, minY: 0, maxX: 2000 + 5 * 227.5, maxY: 1820, kind: 'straight', entry: 'w', goesUp: true, treadPitch: 227.5 };
    const up: Stair = { id: 'S2', minX: 1318, minY: 910, maxX: 2000 + 5 * 227.5, maxY: 1820, kind: 'u', entry: 'w', goesUp: false, treadPitch: 227.5 };
    const o = [box(0, -3000, 8000, 6000)];
    return { lo, up, floors: [floor(1, o, { stairs: [lo], rooms: [room(box(2000, 0, 2000 + 5 * 227.5 + depth, 1820))] }), floor(2, o, { stairs: [up] })] };
  };
  it('5 段の先が踊り場で、上の階の半分の幅の列が同じ端から戻る → 踊り場まで含めた折り返し', () => {
    const { lo, up, floors } = make();
    const w: string[] = [];
    expect(foldAtLanding(floors, w)).toBe(1);
    expect(lo.kind).toBe('u');
    expect(lo.turn).toBe('right');
    expect(Math.round(lo.maxX)).toBe(Math.round(2000 + 5 * 227.5 + 910 - 0.5));
    expect(lo.overrun).toBeGreaterThan(600);
    expect(2900 / lo.steps!).toBeLessThanOrEqual(230);
    expect(stairRangeGap(lo, up).mismatch).toBe(false);
    expect(w[0]).toContain('確かめてください');
  });
  it('踊り場が無い・上の階の列が無い・段が階高に足りる・決まりを切ったときは、そのまま', () => {
    const a = make(200);
    expect(foldAtLanding(a.floors)).toBe(0);
    const b = make();
    b.floors[1].stairs = [];
    expect(foldAtLanding(b.floors)).toBe(0);
    const c = make();
    c.lo.minX -= 7 * 227.5;
    expect(foldAtLanding(c.floors)).toBe(0);
    g.__NO_LANDING_FOLD = true;
    const d = make();
    expect(foldAtLanding(d.floors)).toBe(0);
    expect(d.lo.kind).toBe('straight');
  });
});

describe('長音の書き方', () => {
  it('カタカナのあとの横棒は長音に直して、用途を決める', () => {
    expect(fixLongVowel('ランドリ－')).toBe('ランドリー');
    expect(classifyRoomName('ランドリ－')).toBe('washroom');
    expect(classifyRoomName('パントリ—')).toBe('storage');
    g.__NO_LONG_VOWEL = true;
    expect(classifyRoomName('ランドリ－')).toBeNull();
  });
  it('番号の区切りは直さない', () => {
    expect(fixLongVowel('タイプ－2')).toBe('タイプ－2');
    expect(fixLongVowel('パース-A')).toBe('パース-A');
    expect(fixLongVowel('1－2')).toBe('1－2');
  });
});
