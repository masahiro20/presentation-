// 家具・設備・造作の記号の読み違いと読み落とし（チケット 23）
//   ホールの造作洗面カウンター・LDK のスタディカウンター（counterSymbols.ts）、枠の中の字（symbolLabels.ts）、
//   1 脚だけの椅子・ラウンジチェアを植物にしない（symbols.ts）、壁の面にじかに描いた厚めのテレビ（wallTv.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { readCounterSymbols, type CounterCand, type CounterSeg } from '../src/parser/counterSymbols';
import { applySymbolLabels, labelClass } from '../src/parser/symbolLabels';
import { detectSymbols, markTableShapes, symbolsToItems, type PlanSymbol } from '../src/parser/symbols';
import { readWallTvs } from '../src/parser/wallTv';
import type { FurnitureItem, Room, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_TABLE_NOT_SOFA', '__NO_COUNTER_SYMBOLS', '__NO_SYMBOL_LABELS', '__NO_CHAIR_NOT_PLANT', '__NO_THICK_TV']) delete g[k];
});

const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name: id, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const s = (ax: number, ay: number, bx: number, by: number): CounterSeg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
/** 角の丸い四角（短い線の連なり）: ボウル・排水口 */
const roundRect = (cx: number, cy: number, w: number, h: number, r: number): CounterSeg[] => {
  const out: CounterSeg[] = [];
  const corners = [
    [cx + w / 2 - r, cy + h / 2 - r, 0],
    [cx - w / 2 + r, cy + h / 2 - r, 90],
    [cx - w / 2 + r, cy - h / 2 + r, 180],
    [cx + w / 2 - r, cy - h / 2 + r, 270],
  ];
  for (const [x, y, a0] of corners)
    for (let i = 0; i < 4; i++) {
      const t0 = ((a0 + i * 22.5) * Math.PI) / 180;
      const t1 = ((a0 + (i + 1) * 22.5) * Math.PI) / 180;
      out.push(s(x + r * Math.cos(t0), y + r * Math.sin(t0), x + r * Math.cos(t1), y + r * Math.sin(t1)));
    }
  // 丸い角どうしをつなぐ辺
  out.push(s(cx + w / 2, cy - h / 2 + r, cx + w / 2, cy + h / 2 - r), s(cx + w / 2 - r, cy + h / 2, cx - w / 2 + r, cy + h / 2));
  out.push(s(cx - w / 2, cy + h / 2 - r, cx - w / 2, cy - h / 2 + r), s(cx - w / 2 + r, cy - h / 2, cx + w / 2 - r, cy - h / 2));
  return out;
};

describe('壁沿いの細長い長方形: 造作の洗面カウンター・スタディカウンター', () => {
  // ホール 0..1820 × 0..3000。西の壁（x = 0）沿いに 550×2140 のカウンター
  const hall = room('hall', 'hall', 0, 0, 1820, 3000);
  const counter: CounterCand = { id: 1, cx: 275, cy: 1500, w: 550, h: 2140, inner: 30, arcs: 0, roomId: 'hall' };
  const bowl = [...roundRect(300, 1500, 390, 690, 40), ...roundRect(240, 1500, 45, 45, 15)];

  it('ホールの、中にボウルのある長方形 → 造作の洗面台（幅 = 長さ・背は壁）', () => {
    const r = readCounterSymbols([counter], bowl, [], [hall], [], [], 1);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: 'washstand', washStyle: 'custom', w: 2.14, roomId: 'hall', x: 0, y: 1500 });
    // inward（along を +90° 回した向き）は、壁から部屋（東）へ
    const a = (r.items[0].rot * Math.PI) / 180;
    expect(-Math.sin(a)).toBeCloseTo(1);
    // 中の小さな四角（ボウルを長方形で描いた図面）でも読む
    const bowlRect: CounterCand = { id: 2, cx: 290, cy: 1500, w: 360, h: 560, inner: 4, arcs: 0, roomId: 'hall' };
    expect(readCounterSymbols([counter, bowlRect], [], [], [hall], [], [], 1).items).toHaveLength(1);
  });

  it('ボウルが無い・中に字がある・コンロの輪・すでに洗面台がある・壁から離れている ときは読まない', () => {
    expect(readCounterSymbols([counter], [], [], [hall], [], [], 1).items).toHaveLength(0);
    // 戸の開きの弧（開いた線の連なり）はボウルではない
    const arc: CounterSeg[] = [];
    for (let i = 0; i < 16; i++) {
      const t0 = (i / 16) * (Math.PI / 2);
      const t1 = ((i + 1) / 16) * (Math.PI / 2);
      arc.push(s(50 + 480 * Math.cos(t0), 900 + 480 * Math.sin(t0), 50 + 480 * Math.cos(t1), 900 + 480 * Math.sin(t1)));
    }
    expect(readCounterSymbols([counter], arc, [], [hall], [], [], 1).items).toHaveLength(0);
    // 戸の板（吊元から開いた先まで）と弧の扇形も
    expect(readCounterSymbols([counter], [...arc, s(50, 900, 50, 1380)], [], [hall], [], [], 1).items).toHaveLength(0);
    expect(readCounterSymbols([counter], bowl, [{ str: '猫ちゃん', x: 275, y: 1200 }], [hall], [], [], 1).items).toHaveLength(0);
    expect(readCounterSymbols([{ ...counter, arcs: 3 }], bowl, [], [hall], [], [], 1).items).toHaveLength(0);
    const ws: FurnitureItem = { id: 'w', kind: 'washstand', x: 1820, y: 500, rot: 90, roomId: 'hall' };
    expect(readCounterSymbols([counter], bowl, [], [hall], [], [ws], 1).items).toHaveLength(0);
    expect(readCounterSymbols([{ ...counter, cx: 900 }], bowl.map((q) => s(q.a.x + 625, q.a.y, q.b.x + 625, q.b.y)), [], [hall], [], [], 1).items).toHaveLength(0);
  });

  it('LDK の壁沿いの長方形の前に椅子 → 造作のカウンター（席 1）。椅子が無ければ読まない', () => {
    const ldk = room('ldk', 'ldk', 0, 0, 6000, 5000);
    // 南の壁（y = 5000）沿いに 3535×643
    const desk: CounterCand = { id: 3, cx: 3000, cy: 5000 - 321, w: 3535, h: 643, inner: 3, arcs: 0, roomId: 'ldk' };
    const r = readCounterSymbols([desk], [], [], [ldk], [{ x: 3800, y: 4100 }], [], 1);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: 'builtin', variant: 'counter', seats: 1, w: 3.54, d: 0.64 });
    expect(r.items[0].y).toBeCloseTo(5000, -1);
    expect(readCounterSymbols([desk], [], [], [ldk], [], [], 1).items).toHaveLength(0);
    // シンクの形がある台（キッチン）は読まない
    expect(readCounterSymbols([desk], roundRect(3000, 4700, 400, 300, 40), [], [ldk], [{ x: 3800, y: 4100 }], [], 1).items).toHaveLength(0);
  });

  it('__NO_COUNTER_SYMBOLS で以前の動き（読まない）', () => {
    g.__NO_COUNTER_SYMBOLS = true;
    expect(readCounterSymbols([counter], bowl, [], [hall], [], [], 1).items).toHaveLength(0);
  });
});

describe('記号の枠の中の字で種類を正す', () => {
  const bed: FurnitureItem = { id: 'b', kind: 'bed', x: 736, y: 417, rot: 0, roomId: 'r', w: 1.17 };
  const frame = { cx: 736, cy: 1418, w: 1173, h: 2002, kind: 'bed' };

  it('字の分類', () => {
    expect(labelClass('猫ちゃんｽﾍﾟｰｽ')?.kind).toBe('pet');
    expect(labelClass('AC')?.kind).toBe('equipment');
    expect(labelClass('室外機')?.kind).toBe('equipment');
    expect(labelClass('本棚')?.kind).toBe('shelf');
    expect(labelClass('ACCENT')).toBeNull();
    expect(labelClass('和子さん寝室')).toBeNull();
  });

  it('「猫ちゃんｽﾍﾟｰｽ」の枠のベッドは外して要確認、「AC」の四角の洗面台も外す', () => {
    const r = applySymbolLabels([bed], [frame], [{ str: '猫ちゃんｽﾍﾟｰｽ', x: 1009, y: 859 }], 2);
    expect(r.items).toHaveLength(0);
    expect(r.notes[0].text).toMatch(/猫ちゃん.*要確認/);
    const ws: FurnitureItem = { id: 'w', kind: 'washstand', x: 2480, y: 71, rot: 0, roomId: 'h', w: 0.84 };
    expect(applySymbolLabels([ws], [{ cx: 2480, cy: 270, w: 842, h: 398, kind: 'washstand' }], [{ str: 'AC', x: 2400, y: 300 }], 1).items).toHaveLength(0);
  });

  it('「本棚」の区画のテレビ台は造作の棚に。家具の名前も書いた枠（乾燥洗濯機・AC）はそのまま', () => {
    const tv: FurnitureItem = { id: 't', kind: 'tv', x: 3186, y: 2729, rot: 90, roomId: 'l', w: 1.82 };
    const r = applySymbolLabels([tv], [{ cx: 3413, cy: 2730, w: 457, h: 1820, kind: 'tv' }], [{ str: '本棚', x: 3400, y: 2700 }], 1);
    expect(r.items[0]).toMatchObject({ id: 't', kind: 'builtin', variant: 'shelves', w: 1.82, d: 0.46 });
    const washer: FurnitureItem = { id: 'x', kind: 'washer', x: 3070, y: 10437, rot: 180, roomId: 'w' };
    const both = [{ str: '乾燥洗濯機', x: 3050, y: 10100 }, { str: 'AC', x: 3100, y: 10300 }];
    expect(applySymbolLabels([washer], [{ cx: 3070, cy: 10100, w: 800, h: 800 }], both, 2).items).toHaveLength(1);
    // 字の無い枠・枠の外の家具はそのまま
    expect(applySymbolLabels([bed], [frame], [], 2).items).toHaveLength(1);
    expect(applySymbolLabels([{ ...bed, x: 5000 }], [frame], [{ str: '猫ちゃんｽﾍﾟｰｽ', x: 1009, y: 859 }], 2).items).toHaveLength(1);
  });

  it('__NO_SYMBOL_LABELS で以前の動き（字を見ない）', () => {
    g.__NO_SYMBOL_LABELS = true;
    expect(applySymbolLabels([bed], [frame], [{ str: '猫ちゃんｽﾍﾟｰｽ', x: 1009, y: 859 }], 2).items).toHaveLength(1);
  });
});

describe('椅子の記号を植物にしない', () => {
  /** 椅子の記号: 角の丸い座面の外形（細かい線）と、座面の前の縁のまっすぐな線 1 本 */
  const chair = (cx: number, cy: number) => {
    const out = roundRect(cx, cy, 540, 500, 120).map((q) => ({ ...q, width: 0.18, dashed: false, source: 'stroke' }));
    // 丸い角をもっと細かく（線の数を増やす）
    const fine: typeof out = [];
    for (const q of out)
      for (let i = 0; i < 4; i++) {
        const t0 = i / 4;
        const t1 = (i + 1) / 4;
        fine.push({ ...q, a: { x: q.a.x + (q.b.x - q.a.x) * t0, y: q.a.y + (q.b.y - q.a.y) * t0 }, b: { x: q.a.x + (q.b.x - q.a.x) * t1, y: q.a.y + (q.b.y - q.a.y) * t1 } });
      }
    // 辺（丸い角の間）も短い線で
    const edges: [number, number, number, number][] = [
      [cx - 150, cy + 250, cx + 150, cy + 250],
      [cx - 270, cy - 130, cx - 270, cy + 130],
      [cx + 270, cy - 130, cx + 270, cy + 130],
    ];
    for (const [ax, ay, bx, by] of edges) for (let i = 0; i < 8; i++) fine.push({ a: { x: ax + ((bx - ax) * i) / 8, y: ay + ((by - ay) * i) / 8 }, b: { x: ax + ((bx - ax) * (i + 1)) / 8, y: ay + ((by - ay) * (i + 1)) / 8 }, width: 0.18, dashed: false, source: 'stroke' });
    // 背の側の辺はまっすぐな線 1 本（外形の 4 割以上）
    fine.push({ a: { x: cx - 150, y: cy - 250 }, b: { x: cx + 150, y: cy - 250 }, width: 0.18, dashed: false, source: 'stroke' });
    return fine;
  };

  it('1 脚だけの椅子（机の前）は植物にならない。__NO_CHAIR_NOT_PLANT で以前の動き（植物）', () => {
    const segs = chair(3000, 3000) as never;
    const kinds = detectSymbols(segs).map((q) => q.kind);
    expect(kinds).not.toContain('plant');
    g.__NO_CHAIR_NOT_PLANT = true;
    expect(detectSymbols(segs).map((q) => q.kind)).toContain('plant');
  });
});

describe('壁の面にじかに描いた、厚み 105 の壁掛けテレビ', () => {
  const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [s(x0, y0, x1, y0), s(x1, y0, x1, y1), s(x1, y1, x0, y1), s(x0, y1, x0, y0)];
  // 西の壁（x = 0・厚み 160 → 面は x = 80）。テレビ 105×1312 が面に付いている。ソファは東へ 4m
  const w = { id: 'W', a: { x: 0, y: 0 }, b: { x: 0, y: 6000 }, thickness: 160, exterior: true } as Wall;
  const ldk = room('ldk', 'ldk', 0, 0, 6000, 6000);
  const sofa: FurnitureItem = { id: 's', kind: 'sofa', x: 4500, y: 3000, rot: 90, roomId: 'ldk' };
  const tv = rectSegs(80, 2350, 185, 3662);

  it('読める（壁掛けテレビ）。__NO_THICK_TV で以前の動き（読まない）', () => {
    const r = readWallTvs(tv, [w], [], [ldk], [sofa], 3);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: 'tv', mount: 'wall', w: 1.31 });
    g.__NO_THICK_TV = true;
    expect(readWallTvs(tv, [w], [], [ldk], [sofa], 3).items).toHaveLength(0);
  });

  it('ベッドの頭のすぐ後ろの厚い板はヘッドボード（テレビにしない）', () => {
    const br = room('br', 'bedroom', 0, 0, 6000, 6000);
    const headBed: FurnitureItem = { id: 'b', kind: 'bed', x: 200, y: 3000, rot: 90, roomId: 'br', w: 1.34 };
    const farBed: FurnitureItem = { id: 'b2', kind: 'bed', x: 4500, y: 3000, rot: 90, roomId: 'br', w: 1.17 };
    expect(readWallTvs(tv, [w], [], [br], [farBed], 2).items).toHaveLength(1);
    expect(readWallTvs(tv, [w], [], [br], [farBed, headBed], 2).items).toHaveLength(0);
  });

  it('薄い（60）四角が壁の面に付いているもの（見切り・アウトセットの引戸）は、これまでどおり読まない', () => {
    expect(readWallTvs(rectSegs(80, 2350, 140, 3662), [w], [], [ldk], [sofa], 3).items).toHaveLength(0);
  });
});

describe('椅子が脇に並ぶソファの大きさの形 = D 形の食卓', () => {
  const syms = (): PlanSymbol[] => [
    { kind: 'sofa', x: 2463, y: 7478, w: 1274, h: 1909, n: 112 },
    { kind: 'chair', x: 3170, y: 7854, w: 571, h: 520, n: 139 },
    { kind: 'chair', x: 3170, y: 7156, w: 571, h: 520, n: 139 },
  ];
  const ldk = room('ldk', 'ldk', 0, 5000, 7000, 10000);

  it('ソファではなく食卓（天板の中心・幅 = 長さ）。__NO_TABLE_NOT_SOFA で以前の動き（ソファ）', () => {
    const a = syms();
    markTableShapes(a);
    expect(a[0]).toMatchObject({ kind: 'counter', table: true });
    const r = symbolsToItems(a, [ldk], [], [ldk.polygon], 3);
    expect(r.items.map((i) => i.kind)).toEqual(['dining']);
    expect(r.items[0]).toMatchObject({ x: 2463, y: 7478, w: 1.91 });
    expect(r.tableDining).toEqual([r.items[0].id]);
    g.__NO_TABLE_NOT_SOFA = true;
    const b = syms();
    markTableShapes(b);
    expect(b[0].kind).toBe('sofa');
  });

  it('椅子が離れている（食卓の椅子がソファの前に無い）ときはソファのまま', () => {
    const a = syms().map((q) => (q.kind === 'chair' ? { ...q, x: q.x + 1500 } : q));
    markTableShapes(a);
    expect(a[0].kind).toBe('sofa');
  });
});
