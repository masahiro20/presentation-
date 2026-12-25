// 画像の図面の外周つなぎ・仮の LDK・玄関、階段の表の階高、天井高の納まる階高（scanOutline.ts・heightNotes.ts）
import { describe, expect, it } from 'vitest';
import { oneScanLdk, scanEntrance, traceScanOutline, type OutlineWall } from '../src/parser/scanOutline';
import { fitGuessedStories, readHouseHeightNotes, storyFromStairTable } from '../src/parser/heightNotes';
import type { BinaryImage } from '../src/parser/rasterWalls';
import type { Floor, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const RES = 20;
/** 8,000 × 6,000 の家。南の外壁の x=3000〜5000 は、線の描き方を選ぶ */
function house(gap: 'thin' | 'none' | 'solid') {
  const d = 150;
  const mk = (a: Vec2, b: Vec2): OutlineWall => {
    const h = a.y === b.y;
    const u = h ? P(1, 0) : P(0, 1);
    const n = h ? P(0, 1) : P(-1, 0);
    return { a, b, u, n, d, t0: h ? a.x : a.y, t1: h ? b.x : b.y, o: h ? a.y : -a.x, g: h ? 0 : 1, openings: [], joinedA: false, joinedB: false };
  };
  const walls = [mk(P(0, 0), P(8000, 0)), mk(P(0, 0), P(0, 6000)), mk(P(8000, 0), P(8000, 6000)), mk(P(0, 6000), P(3000, 6000)), mk(P(5000, 6000), P(8000, 6000))];
  const w = 500;
  const h = 400;
  const img: BinaryImage = { data: new Uint8Array(w * h), solid: new Uint8Array(w * h), w, h, res: RES, ox: -1000, oy: -1000 } as BinaryImage;
  const fill = (x0: number, y0: number, x1: number, y1: number, solid: boolean) => {
    for (let y = Math.floor((y0 + 1000) / RES); y < (y1 + 1000) / RES; y++)
      for (let x = Math.floor((x0 + 1000) / RES); x < (x1 + 1000) / RES; x++) {
        img.data[y * w + x] = 1;
        if (solid) img.solid![y * w + x] = 1;
      }
  };
  for (const k of walls) fill(Math.min(k.a.x, k.b.x) - 75, Math.min(k.a.y, k.b.y) - 75, Math.max(k.a.x, k.b.x) + 75, Math.max(k.a.y, k.b.y) + 75, true);
  if (gap === 'thin') fill(3000, 5990, 5000, 6010, false);
  if (gap === 'solid') fill(3000, 5925, 5000, 6075, true);
  return { walls, img };
}
const south = (r: OutlineWall[]) => r.filter((w) => Math.abs(w.u.x) > 0.9 && Math.abs(w.o - 6000) < 60);

describe('画像の図面: 途切れた外壁を線の続く所だけつなぐ', () => {
  it('細い線だけの所は、窓のある外壁でつなぐ', () => {
    const { walls, img } = house('thin');
    const r = south(traceScanOutline(walls, img, []));
    expect(r).toHaveLength(1);
    expect(r[0].t0).toBeGreaterThan(2900);
    expect(r[0].t1).toBeLessThan(5100);
    expect(r[0].openings).toHaveLength(1);
    expect(r[0].openings[0].kind).toBe('window');
  });
  it('太い実線の所は、窓の無い外壁でつなぐ', () => {
    const { walls, img } = house('solid');
    const r = south(traceScanOutline(walls, img, []));
    expect(r).toHaveLength(1);
    expect(r[0].openings).toHaveLength(0);
  });
  it('何も描かれていない所（車庫の口・ポーチ）はつながない', () => {
    const { walls, img } = house('none');
    expect(traceScanOutline(walls, img, [])).toHaveLength(0);
  });
  it('切り替えで元の動きに戻る', () => {
    const g = globalThis as { __NO_SCAN_OUTLINE?: boolean };
    g.__NO_SCAN_OUTLINE = true;
    try {
      const { walls, img } = house('thin');
      expect(traceScanOutline(walls, img, [])).toHaveLength(0);
    } finally {
      delete g.__NO_SCAN_OUTLINE;
    }
  });
});

const rm = (id: string, type: Room['type'], x0: number, x1: number, more: Partial<Room> = {}): Room =>
  ({ id, name: id, type, polygon: [P(x0, 0), P(x1, 0), P(x1, 6000), P(x0, 6000)], area: ((x1 - x0) * 6000) / 1e6, labelPos: P((x0 + x1) / 2, 3000), ...more }) as Room;
const fl = (level: number, rooms: Room[], more: Partial<Floor> = {}): Floor =>
  ({ level, height: 2900, elevation: 500 + (level - 1) * 2900, ceilingHeight: 2400, outline: [[P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)]], rooms, walls: [], openings: [], stairs: [], ...more }) as unknown as Floor;

describe('室名の読めない図面', () => {
  it('仮の LDK は、いちばん広い 1 つだけ', () => {
    const f = [fl(1, [rm('a', 'ldk', 0, 7000, { inferred: true } as Partial<Room>)]), fl(2, [rm('b', 'ldk', 0, 5000, { inferred: true } as Partial<Room>)])];
    oneScanLdk(f);
    expect(f.map((x) => x.rooms[0].type)).toEqual(['ldk', 'other']);
  });
  it('袖壁の脇の開口を玄関にする。袖壁が無ければ何もしない', () => {
    const wall = (id: string, a: Vec2, b: Vec2) => ({ id, a, b, thickness: 150, exterior: true }) as Wall;
    const make = (wing: boolean) =>
      fl(1, [], {
        walls: [wall('s', P(0, 6000), P(8000, 6000)), ...(wing ? [wall('k', P(4500, 6000), P(4500, 7500))] : [])],
        openings: [{ id: 'o', wallId: 's', kind: 'window', t0: 3000, t1: 3900, sill: 900, height: 1100 } as Floor['openings'][number]],
      });
    const a = make(true);
    expect(scanEntrance(a)).toContain('玄関ドア');
    expect(a.openings[0].kind).toBe('entrance');
    const b = make(false);
    expect(scanEntrance(b)).toBeNull();
    expect(b.openings[0].kind).toBe('window');
  });
});

describe('階高', () => {
  const table = (rise: string, riser: string) => [
    { str: '1F～2F', cx: 100, cy: 100, size: 10 }, { str: '蹴上', cx: 200, cy: 100, size: 10 },
    { str: rise, cx: 100, cy: 120, size: 10 }, { str: riser, cx: 200, cy: 120, size: 10 },
  ];
  it('階段の表から読む。段数が整数にならない表は採らない', () => {
    const ok = readHouseHeightNotes([]);
    storyFromStairTable(table('2,800', '200'), ok);
    expect(ok.story.get(1)?.value).toBe(2800);
    const ng = readHouseHeightNotes([]);
    storyFromStairTable(table('2,800', '190'), ng);
    expect(ng.story.size).toBe(0);
  });
  it('推定の階高に天井高が納まらなければ、天井高 + 300 まで上げて要確認に出す', () => {
    const f = [fl(1, [rm('ldk', 'ldk', 0, 8000, { ceilingHeight: 2800 })]), fl(2, [rm('room', 'room' as Room['type'], 0, 8000)])];
    expect(fitGuessedStories(f, () => false)).toHaveLength(1);
    expect(f[0].height).toBe(3100);
    expect(f[1].elevation).toBe(3600);
    expect(f[0].heightNotes?.[0].kind).toBe('storyFit');
  });
  it('図面に階高があれば触らない・上が吹抜の部屋は数えない', () => {
    const a = [fl(1, [rm('ldk', 'ldk', 0, 8000, { ceilingHeight: 2800 })]), fl(2, [rm('r', 'closet', 0, 8000)])];
    expect(fitGuessedStories(a, () => true)).toHaveLength(0);
    const b = [fl(1, [rm('ldk', 'ldk', 0, 8000, { ceilingHeight: 4500 })]), fl(2, [rm('v', 'void', 0, 8000)])];
    expect(fitGuessedStories(b, () => false)).toHaveLength(0);
    expect(b[0].height).toBe(2900);
  });
});
