// 設備の点数の読みの、部屋の名前・線の途切れで落ちていたもの（parser/fixtureMore.ts）。どれも作り物の形
import { afterEach, describe, expect, it } from 'vitest';
import type { FurnitureItem, Room, Vec2 } from '../src/core/types';
import { readFixtures } from '../src/parser/fixtureRead';
import { crossBoxes } from '../src/parser/fixtureScore';
import type { Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.2, dashed: false, source: 'stroke' });
const box = (x0: number, y0: number, x1: number, y1: number) => [ln(x0, y0, x1, y0), ln(x1, y0, x1, y1), ln(x1, y1, x0, y1), ln(x0, y1, x0, y0)];
const room = (name: string, type: Room['type'], w: number, h: number): Room => ({ id: 'r', name, type, polygon: [P(0, 0), P(w, 0), P(w, h), P(0, h)], area: (w * h) / 1e6, labelPos: P(w / 2, h / 2) }) as unknown as Room;
const read = (r: Room, segs: Seg[], items: FurnitureItem[] = [], texts: { str: string; x: number; y: number }[] = []) => readFixtures(segs, [], [r], texts, items, 1).items;
const kinds = (its: FurnitureItem[]) => its.map((i) => i.kind);

describe('部屋の名前によらない手洗い', () => {
  // 壁ぎわの 1,200 の台の中に、角を落とした 600 × 360 のボウルと水栓
  const bowl = (x: number) => [ln(x + 40, 120, x + 560, 120), ln(x + 560, 120, x + 600, 160), ln(x + 600, 160, x + 600, 440), ln(x + 600, 440, x + 560, 480), ln(x + 560, 480, x + 40, 480), ln(x + 40, 480, x, 440), ln(x, 440, x, 160), ln(x, 160, x + 40, 120)];
  const counter = [...box(60, 60, 1260, 560), ...bowl(360), ...box(640, 200, 690, 250)];
  const kitchen: FurnitureItem = { id: 'k', kind: 'kitchen', x: 8000, y: 60, rot: 0, d: 0, roomId: 'r' };
  it('階段・吹抜と読まれた所でも、台とボウルの形がそろっていれば洗面', () => {
    expect(kinds(read(room('階段', 'stairs', 2730, 2730), counter))).toEqual(['washstand']);
    no('BASIN_ANYROOM');
    expect(kinds(read(room('階段', 'stairs', 2730, 2730), counter))).toEqual([]);
  });
  it('LDK では、台所がほかに読めていて、離れているときだけ', () => {
    const only = (its: FurnitureItem[]) => kinds(its).filter((k) => k === 'washstand').length;
    expect(only(read(room('廊下', 'ldk', 9100, 4550), counter, [kitchen]))).toBe(1);
    expect(only(read(room('廊下', 'ldk', 9100, 4550), counter, [{ ...kitchen, x: 2500 }]))).toBe(0);
    expect(only(read(room('廊下', 'ldk', 9100, 4550), counter))).toBe(0);
  });
});

describe('小さな流し・腰掛け・浴槽の四角', () => {
  it('洗濯の部屋の、幅 45〜70cm の箱の中に槽が 1 つ → 流し', () => {
    const sink = [...box(100, 100, 655, 480), ...box(200, 160, 555, 390), ...box(350, 250, 400, 300)].slice(0, 12);
    const r = () => room('ランドリー', 'washroom', 2730, 1820);
    expect(kinds(read(r(), sink))).toEqual(['washstand']);
    no('SMALL_SINK');
    expect(kinds(read(r(), sink))).toEqual([]);
  });
  it('店舗の、中に何も描いていない真円は洗面ボウルではない', () => {
    // 32 角形で描いた直径 400 の円（上下左右の辺は縦横の線）
    const N = 32;
    const at = (i: number) => P(1500 + 200 * Math.cos((2 * Math.PI * (i + 0.5)) / N), 320 + 200 * Math.sin((2 * Math.PI * (i + 0.5)) / N));
    const stool = Array.from({ length: N }, (_, i) => ln(at(i).x, at(i).y, at(i + 1).x, at(i + 1).y));
    const tiles = [ln(60, 640, 3500, 640)];
    const r = () => room('サロン', 'other', 3640, 3640);
    expect(kinds(read(r(), [...stool, ...tiles]))).toEqual([]);
    no('STOOL_BASIN');
    expect(kinds(read(r(), [...stool, ...tiles]))).toEqual(['washstand']);
  });
  it('名前のある浴室の、角の丸みの無い浴槽の四角', () => {
    const r = () => room('UB', 'bath', 1820, 1820);
    expect(kinds(read(r(), box(860, 200, 1690, 1610)))).toEqual(['bath']);
    no('PLAIN_TUB');
    expect(kinds(read(r(), box(860, 200, 1690, 1610)))).toEqual([]);
  });
});

describe('破線の×印の洗濯機', () => {
  /** 50 描いて 52 空ける破線。gap の範囲は、字で消えている */
  const dashes = (x0: number, y0: number, x1: number, y1: number, hide: [number, number] = [2, 2]) => {
    const L = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.floor(L / 102);
    const at = (d: number) => P(x0 + ((x1 - x0) * d) / L, y0 + ((y1 - y0) * d) / L);
    return Array.from({ length: n + 1 }, (_, i) => [i * 102, Math.min(L, i * 102 + 50)] as const)
      .filter(([a, b]) => b > a && !((a + b) / 2 / L > hide[0] && (a + b) / 2 / L < hide[1]))
      .map(([a, b]) => ln(at(a).x, at(a).y, at(b).x, at(b).y));
  };
  const cross = (hide?: [number, number]) => [...dashes(100, 100, 780, 780, hide), ...dashes(100, 780, 780, 100, hide)];
  it('線と切れ目が半々の破線でも、×印の四角として見つける', () => {
    expect(crossBoxes(cross())).toHaveLength(1);
    no('CROSS_DASH');
    expect(crossBoxes(cross())).toHaveLength(0);
  });
  it('真ん中が「洗」の字で消えていても続きとみる。字が無ければ別の線', () => {
    expect(crossBoxes(cross([0.35, 0.65]), [P(440, 440)])).toHaveLength(1);
    expect(crossBoxes(cross([0.35, 0.65]))).toHaveLength(0);
  });
  it('×印の四角が読めたら、大きさだけで当てた洗濯機は外す', () => {
    const guess: FurnitureItem = { id: 'pc1_1', kind: 'washer', x: 2000, y: 60, rot: 0, roomId: 'r' };
    const got = read(room('脱衣室', 'washroom', 2730, 1820), cross(), [guess]);
    expect(got.map((i) => i.id)).not.toContain('pc1_1');
    expect(kinds(got)).toEqual(['washer']);
    expect(Math.abs(got[0].x - 440) < 400).toBe(true);
  });
});

describe('洗面ボウルと同じ所の洗濯機', () => {
  it('台の中のボウルと水栓がそろっていれば、×印の線の無い「洗濯機」は読み違い', () => {
    const N = 24;
    const at = (i: number) => P(800 + 280 * Math.cos((2 * Math.PI * i) / N), 330 + 200 * Math.sin((2 * Math.PI * i) / N));
    const bowl = Array.from({ length: N }, (_, i) => ln(at(i).x, at(i).y, at(i + 1).x, at(i + 1).y));
    const segs = [...box(60, 60, 1700, 640), ...bowl, ...box(700, 200, 740, 240), ...box(780, 200, 820, 240), ...box(860, 200, 900, 240)];
    const wrong: FurnitureItem = { id: 'px1_1', kind: 'washer', x: 800, y: 60, rot: 0, w: 0.59, roomId: 'r' };
    const r = () => room('洗面室', 'washroom', 1820, 1820);
    expect(kinds(read(r(), segs, [wrong], [{ str: '洗面室', x: 900, y: 1300 }]))).toEqual(['washstand']);
    no('BOWL_OVER_WASHER');
    expect(kinds(read(r(), segs, [wrong], [{ str: '洗面室', x: 900, y: 1300 }]))).toEqual(['washer']);
  });
  it('読めている洗面カウンターの上の、×印も字も無い四角は洗濯機ではない', () => {
    const counter: FurnitureItem = { id: 'pc1_1', kind: 'washstand', x: 1300, y: 60, rot: 0, w: 2.4, roomId: 'r' };
    const sink = [ln(1040, 100, 1560, 100), ln(1600, 140, 1600, 600), ln(1560, 640, 1040, 640), ln(1000, 600, 1000, 140), ln(1560, 100, 1600, 140), ln(1600, 600, 1560, 640), ln(1040, 640, 1000, 600), ln(1000, 140, 1040, 100)];
    const washers = (extra: Seg[] = []) => kinds(read(room('洗面室', 'washroom', 2730, 1820), [...sink, ...extra], [counter], [{ str: '洗面室', x: 900, y: 1300 }])).filter((k) => k === 'washer').length;
    expect(washers()).toBe(0);
    expect(washers([ln(1000, 100, 1600, 640), ln(1000, 640, 1600, 100)])).toBe(1);
    no('WASHER_ON_COUNTER');
    expect(washers()).toBe(1);
  });
});
