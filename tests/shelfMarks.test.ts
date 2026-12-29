import { describe, expect, it, afterEach } from 'vitest';
import { mergeDiagonals, parseShelfLabel, readShelfMarks } from '../src/parser/shelfMarks';
import type { FurnitureItem, Room } from '../src/core/types';

type P = { x: number; y: number };
const g = globalThis as Record<string, unknown>;
const seg = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 } });
const rect = (x0: number, y0: number, x1: number, y1: number) => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
/** 破線（30 描いて 30 あける。座標は 2mm に丸める = 短い切れ端の向きがずれる） */
const dash = (a: P, b: P) => {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const q = (v: number) => Math.round(v / 2) * 2;
  const out = [];
  for (let s = 0; s + 30 <= L; s += 60) out.push(seg(q(a.x + ((b.x - a.x) * s) / L), q(a.y + ((b.y - a.y) * s) / L), q(a.x + ((b.x - a.x) * (s + 30)) / L), q(a.y + ((b.y - a.y) * (s + 30)) / L)));
  return out;
};
const text = (str: string, x: number, y: number, size = 125, angle = 0) => ({ str, x, y, size, angle });
/** 内法 (0,0)-(2600,1800) の収納（部屋の多角形は壁の芯 = 65 外） */
const room = (over: Partial<Room> = {}): Room => ({ id: 'r1', name: 'WIC', type: 'closet', polygon: [{ x: -65, y: -65 }, { x: 2665, y: -65 }, { x: 2665, y: 1865 }, { x: -65, y: 1865 }], area: 5.27, labelPos: { x: 1300, y: 1200 }, ...over }) as Room;
const walls = rect(0, 0, 2600, 1800);

describe('棚の注記', () => {
  afterEach(() => delete g.__NO_SHELF_MARKS);

  it('文字: 段数・高さ・種類', () => {
    expect(parseShelfLabel('可動棚5段')).toMatchObject({ kind: 'shelf', tiers: 5 });
    expect(parseShelfLabel('可5')).toMatchObject({ tiers: 5 });
    expect(parseShelfLabel('枕棚H1800')).toMatchObject({ kind: 'pillow', h: 1800 });
    expect(parseShelfLabel('HP H枕棚下')).toMatchObject({ pipe: true });
    expect(parseShelfLabel('ステンレスパイプ・枕棚')).toMatchObject({ kind: 'pillow', pipe: true });
    expect(parseShelfLabel('HP：施主支給品')).toBeNull();
    expect(parseShelfLabel('食器棚')).toBeNull();
    expect(parseShelfLabel('冷蔵庫')).toBeNull();
  });

  it('短い切れ端の破線の対角線を、1 本につなぐ', () => {
    const d = mergeDiagonals(dash({ x: 0, y: 390 }, { x: 2000, y: 0 }));
    expect(d.length).toBe(1);
    expect(Math.abs(d[0].a.x - d[0].b.x)).toBeGreaterThan(1900);
  });

  it('枕棚: 破線の四角と × → 奥行どおりの枕棚。注記の高さ', () => {
    const segs = [...walls, ...dash({ x: 0, y: 390 }, { x: 2600, y: 390 }), ...dash({ x: 0, y: 0 }, { x: 2600, y: 390 }), ...dash({ x: 0, y: 390 }, { x: 2600, y: 0 })];
    const r = readShelfMarks([text('枕棚H1900', 1300, 500), text('HP H枕棚下', 1300, 250)], segs, [room()], [], 1);
    expect(r.items.length).toBe(1);
    const h = r.items[0];
    expect(h).toMatchObject({ kind: 'hanger', h: 1.9 });
    expect(h.pipe).toBeUndefined();
    expect(h.w!).toBeCloseTo(2.6, 1);
    expect(h.d!).toBeCloseTo(0.39, 1);
    expect(Math.abs(h.y)).toBeLessThan(20);
  });

  it('HP の注記が無い枕棚は、パイプ無し', () => {
    const segs = [...walls, seg(0, 390, 2600, 390), seg(0, 0, 2600, 390)];
    const r = readShelfMarks([text('枕棚', 1300, 200)], segs, [room()], [], 1);
    expect(r.items[0]).toMatchObject({ kind: 'hanger', pipe: false });
  });

  it('可動棚: 等間隔の線の束 → 段数つきの棚。注記は引出線の先でもよい', () => {
    const board = [60, 120, 180, 240, 300].map((y) => seg(0, y, 1500, y));
    const r = readShelfMarks([text('可動棚5段', 700, 150)], [...walls, ...board, seg(1500, 0, 1500, 300)], [room()], [], 1);
    expect(r.items[0]).toMatchObject({ kind: 'builtin', variant: 'shelves', tiers: 5 });
    expect(r.items[0].d!).toBeGreaterThan(0.22);
    expect(r.items[0].d!).toBeLessThan(0.33);
  });

  it('線の無い注記だけでは棚を足さない。読めている洗濯機の上にも足さない', () => {
    expect(readShelfMarks([text('可動棚', 1300, 900)], walls, [room({ area: 9 })], [], 1).items).toEqual([]);
    const washer = { id: 'f1', kind: 'washer', x: 320, y: 0, rot: 0, roomId: 'r1', w: 0.64, d: 0.6 } as FurnitureItem;
    const board = [60, 120, 180, 240, 300].map((y) => seg(0, y, 700, y));
    const r = readShelfMarks([text('可動棚', 350, 150)], [...walls, ...board, seg(700, 0, 700, 300)], [room()], [washer], 1);
    expect(r.items.filter((i) => i.kind === 'builtin')).toEqual([]);
  });

  it('__NO_SHELF_MARKS で元のまま', () => {
    g.__NO_SHELF_MARKS = true;
    expect(readShelfMarks([text('枕棚', 1300, 200)], [...walls, seg(0, 390, 2600, 390), seg(0, 0, 2600, 390)], [room()], [], 1).items).toEqual([]);
  });
});
