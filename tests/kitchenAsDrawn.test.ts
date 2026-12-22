// 図面どおりのキッチン（チケット 32）:
//   - Ⅱ型: 壁側の列は図面の長さ・位置、コンロは図面の丸の位置、対面の台は図面の長さ（製品の W1,840 の箱 2 つに丸めない）
//   - 壁付け I 型・ミニキッチン: 図面の台の長さ
//   - 壁付け I 型と読んだ台の前の、線で描いた島（二重線の外形／食卓とつないで描いた台）
// 形はすべて作り物（お客様の図面は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import { readContextItems } from '../src/parser/context';
import { readKitchenIslands } from '../src/parser/kitchenIslands';
import { clearDrawnKitchen, counterOf, furnitureDims, furnitureFootprint } from '../src/scene/furniture';
import type { Seg } from '../src/parser/walls';
import type { FurnitureItem, Room, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_DRAWN_KITCHEN', '__NO_KITCHEN_ISLAND', '__NO_TABLE_CENTER', '__NO_RECT_COFFEE_TABLE']) delete g[k];
});

const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name: id, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.12, dashed: false, source: 'stroke' });
const rectSegs = (x0: number, y0: number, x1: number, y1: number): Seg[] => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
/** 丸（12 角形） */
const ring = (cx: number, cy: number, r: number): Seg[] => {
  const out: Seg[] = [];
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * Math.PI * 2;
    const a1 = ((i + 1) / 12) * Math.PI * 2;
    out.push(seg(Math.round(cx + Math.cos(a0) * r), Math.round(cy + Math.sin(a0) * r), Math.round(cx + Math.cos(a1) * r), Math.round(cy + Math.sin(a1) * r)));
  }
  return out;
};
const wallsOf = (x0: number, y0: number, x1: number, y1: number): Wall[] =>
  [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ].map(([ax, ay, bx, by], i) => ({ id: `w${i}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 130, exterior: true }) as Wall);

describe('Ⅱ型: 図面の壁側の列と対面の台', () => {
  // LDK 7,280 × 5,460。左の壁沿いに 3.5m の台（コンロの丸は上寄り）、その前 1m に 1.7m の島（シンク）。島は台の下端寄り
  const ldk = room('ldk', 'ldk', 0, 0, 7280, 5460);
  const segs: Seg[] = [
    ...rectSegs(65, 800, 715, 4300), // 壁側の台 650 × 3,500
    ...ring(300, 1300, 110),
    ...ring(480, 1500, 110),
    ...ring(300, 1700, 110),
    ...rectSegs(1700, 2400, 2610, 4100), // 島 910 × 1,700
    ...rectSegs(1900, 2700, 2400, 3500), // シンク
    ...ring(2150, 3100, 60), // 排水口
  ];
  const read = () => readContextItems(segs, [], [ldk], wallsOf(0, 0, 7280, 5460), 1).items.find((i) => i.kind === 'kitchen')!;

  it('壁側の列の長さ・ずれ、コンロの位置、島の長さを図面から持つ', () => {
    const k = read();
    expect(k.kitchenType).toBe('two');
    expect(k.drawnLen).toBeCloseTo(1.7, 1);
    expect(k.backLen).toBeCloseTo(3.5, 1);
    // 基準点 = 島の中心（y=3,250）を壁に下ろした点。壁側の列の中心は y=2,550、コンロは y≈1,500
    const along = { x: Math.cos((k.rot * Math.PI) / 180), y: Math.sin((k.rot * Math.PI) / 180) };
    expect(k.y).toBeCloseTo(3250, -1);
    expect(k.backOff! * along.y * 1000).toBeCloseTo(2550 - 3250, -2);
    expect(k.stoveOff! * along.y * 1000).toBeCloseTo(1500 - 3250, -2);
  });

  it('3D の外形: 壁側は図面の長さの 1 列、対面は図面の長さ', () => {
    const k = read();
    const fp = furnitureFootprint(k);
    expect(fp.parts).toHaveLength(2);
    const [back, isl] = fp.parts!;
    expect(back.u1 - back.u0).toBeCloseTo(3.5, 1);
    expect((back.u0 + back.u1) / 2).toBeCloseTo(k.backOff!, 2);
    expect(isl.u1 - isl.u0).toBeCloseTo(1.7, 1);
    const c = counterOf(k)!;
    expect(c.u1 - c.u0).toBeCloseTo(1.7, 1);
    expect((c.u0 + c.u1) / 2).toBeCloseTo(0, 5);
  });

  it('規則を切ると、製品の箱（W1,840 × 2）のまま', () => {
    g.__NO_DRAWN_KITCHEN = true;
    const k = read();
    expect(k.backLen).toBeUndefined();
    expect(k.drawnLen).toBeUndefined();
    const c = counterOf(k)!;
    expect(c.u1 - c.u0).toBeCloseTo(1.84, 2);
  });

  it('手で型・長さを変えたら、図面の寸法を外す', () => {
    const k = read();
    clearDrawnKitchen(k);
    expect(k.drawnLen ?? k.backLen ?? k.backOff ?? k.stoveOff).toBeUndefined();
    expect(counterOf(k)!.u1 - counterOf(k)!.u0).toBeCloseTo(1.84, 2);
  });
});

describe('壁付け I 型: 図面の台の長さ', () => {
  const base: FurnitureItem = { id: 'k', kind: 'kitchen', x: 0, y: 0, rot: 0, roomId: 'r', kitchenType: 'wall', len: 2.3, fridge: 'none' };
  it('ミニキッチン 1,950 は 1.95m、3.14m の台は 3.14m で作る（今までは len−0.3）', () => {
    expect(furnitureDims({ ...base, drawnLen: 1.95 }).w).toBeCloseTo(1.95, 2);
    expect(furnitureDims({ ...base, len: 3.4, drawnLen: 3.14 }).w).toBeCloseTo(3.14, 2);
    expect(furnitureDims(base).w).toBeCloseTo(2.0, 2);
  });
  it('3.6m を超える台（壁一面の収納カウンター）は、今までどおり', () => {
    expect(furnitureDims({ ...base, len: 3.4, drawnLen: 5.8 }).w).toBeCloseTo(3.1, 2);
  });
  it('規則を切ると今までどおり', () => {
    g.__NO_DRAWN_KITCHEN = true;
    expect(furnitureDims({ ...base, drawnLen: 1.95 }).w).toBeCloseTo(2.0, 2);
  });
});

describe('壁付け I 型と読んだ台の前の、線で描いた島', () => {
  const ldk = room('ldk', 'ldk', 0, 0, 9100, 6370);
  // 文脈読みの壁付け I 型: 左の壁（x=65）沿いの台 650 × 3,100（y 1,000〜4,100）。基準点は台の手前の辺、向きは壁向き（文脈読みの決まり）
  const wallK: FurnitureItem = { id: 'pc1_1', kind: 'kitchen', x: 715, y: 2550, rot: 90, roomId: 'ldk', kitchenType: 'wall', len: 3.4, stoveSide: 'right', fridge: 'none', drawnLen: 3.1 };
  const burners = [
    { minX: 200, minY: 3300, maxX: 420, maxY: 3520 },
    { minX: 380, minY: 3550, maxX: 600, maxY: 3770 },
  ];
  // 島と食卓を一直線につないだ台（x 1,700〜2,600）: 上 1.5m が食卓（椅子 4）、下 1.85m が島（シンク）
  const joined = [...rectSegs(1700, 800, 2600, 2300), ...rectSegs(1700, 2300, 2600, 4150)];
  const sink = { cx: 2000, cy: 3500, w: 440, h: 800 };
  const chairs = [
    { cx: 1450, cy: 1200, w: 450, h: 450 },
    { cx: 1450, cy: 1900, w: 450, h: 450 },
    { cx: 2850, cy: 1200, w: 450, h: 450 },
    { cx: 2850, cy: 1900, w: 450, h: 450 },
  ];
  const longTable: FurnitureItem = { id: 'pc1_2', kind: 'dining', x: 2150, y: 2475, rot: 270, roomId: 'ldk', w: 2.6 };

  it('食卓とつないで描いた台: シンクのある側がⅡ型の島、残りが食卓', () => {
    const r = readKitchenIslands(joined, [ldk], [sink, ...chairs], [wallK, longTable], burners, 1);
    const k = r.items.find((i) => i.kind === 'kitchen')!;
    expect(k.kitchenType).toBe('two');
    expect(k.drawnLen).toBeCloseTo(1.85, 2);
    expect(k.backLen).toBeCloseTo(3.1, 2);
    // 基準点は壁の面（x=65）で、島の中心（y=3,225）の正面。島の方（+x）を向く
    expect(k.x).toBe(65);
    expect(k.y).toBeCloseTo(3225, -1);
    expect(-Math.sin((k.rot * Math.PI) / 180)).toBeCloseTo(1, 5);
    expect(k.d).toBeCloseTo((2150 - 65) / 1000, 1);
    const along = { x: Math.cos((k.rot * Math.PI) / 180), y: Math.sin((k.rot * Math.PI) / 180) };
    expect(k.backOff! * along.y * 1000).toBeCloseTo(2550 - 3225, -2);
    expect(k.stoveOff! * along.y * 1000).toBeCloseTo(3535 - 3225, -2);
    const d = r.items.find((i) => i.kind === 'dining')!;
    expect(d.y).toBeCloseTo(1550, -1);
    expect(d.w).toBeCloseTo(1.5, 1);
    expect(d.seats).toBe(4);
  });

  it('外形だけの島（中にシンク・壁側にコンロの丸なし）→ アイランド（壁側は背面の収納）', () => {
    const r = readKitchenIslands(rectSegs(1700, 1500, 2600, 4000), [ldk], [{ ...sink, cy: 2000 }], [wallK], [], 1);
    const k = r.items.find((i) => i.kind === 'kitchen')!;
    expect(k.kitchenType).toBe('island');
    expect(k.backLen).toBeUndefined();
    expect(k.drawnLen).toBeCloseTo(2.5, 2);
  });

  it('シンクの無い台・両脇に椅子の並ぶ台（食卓）は島にしない', () => {
    expect(readKitchenIslands(rectSegs(1700, 1500, 2600, 4000), [ldk], [], [wallK], [], 1).items[0].kitchenType).toBe('wall');
    const table = rectSegs(1700, 800, 2600, 2300);
    expect(readKitchenIslands(table, [ldk], [{ ...sink, cy: 1500 }, ...chairs], [wallK], [], 1).items[0].kitchenType).toBe('wall');
  });

  it('規則を切ると壁付け I 型＋長い食卓のまま', () => {
    g.__NO_KITCHEN_ISLAND = true;
    const r = readKitchenIslands(joined, [ldk], [sink, ...chairs], [wallK, longTable], burners, 1);
    expect(r.items.find((i) => i.kind === 'kitchen')!.kitchenType).toBe('wall');
    expect(r.items.find((i) => i.kind === 'dining')!.w).toBe(2.6);
  });
});

describe('食卓の基準点は卓の中心', () => {
  // 左の壁沿いの台（コンロの丸）と、その前 0.9m の食卓 900 × 1,800（両脇に椅子 4）
  const ldk = room('ldk', 'ldk', 0, 0, 7280, 5460);
  const segs: Seg[] = [
    ...rectSegs(65, 800, 715, 3900),
    ...ring(300, 1300, 110),
    ...ring(480, 1500, 110),
    ...rectSegs(1615, 1500, 2515, 3300), // 食卓
    ...rectSegs(1150, 1700, 1600, 2150),
    ...rectSegs(1150, 2600, 1600, 3050),
    ...rectSegs(2530, 1700, 2980, 2150),
    ...rectSegs(2530, 2600, 2980, 3050),
  ];
  const dining = () => readContextItems(segs, [], [ldk], wallsOf(0, 0, 7280, 5460), 1).items.find((i) => i.kind === 'dining')!;
  it('3D の食卓（基準点 = 卓の中心）が、図面の卓の上に立つ', () => {
    const d = dining();
    expect(d).toBeTruthy();
    expect(Math.hypot(d.x - 2065, d.y - 2400)).toBeLessThan(5);
  });
  it('規則を切ると、卓の長い辺の上（図面から 45cm ずれる。以前の形）', () => {
    g.__NO_TABLE_CENTER = true;
    const d = dining();
    expect(Math.hypot(d.x - 2065, d.y - 2400)).toBeGreaterThan(400);
  });
});

describe('図面に長方形で描いたローテーブル', () => {
  const table: FurnitureItem = { id: 'pl1_3', kind: 'coffeeTable', x: 0, y: 0, rot: 0, w: 1.2, d: 0.7 };
  it('3D の大きさは図面の縦横（中心は基準点から 0.3m 先のまま）', () => {
    const dm = furnitureDims(table);
    expect(dm.w).toBeCloseTo(1.2, 2);
    expect(dm.d).toBeCloseTo(0.7, 2);
    expect(dm.v0 + dm.d / 2).toBeCloseTo(0.3, 2);
  });
  it('規則を切ると既製の大きさ。丸いテーブル・奥行の無いものは今までどおり', () => {
    expect(furnitureDims({ ...table, d: undefined })).toMatchObject({ w: 1.0, d: 0.5 });
    expect(furnitureDims({ ...table, round: true })).toMatchObject({ w: 1.0, d: 0.5 });
    g.__NO_RECT_COFFEE_TABLE = true;
    expect(furnitureDims(table)).toMatchObject({ w: 1.0, d: 0.5 });
  });
});
