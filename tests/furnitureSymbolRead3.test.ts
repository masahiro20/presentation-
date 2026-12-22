// 家具・設備の記号の読み違い（チケット 32・その他）:
//   階段の段を木の色で塗った四角を造作のカウンターにしない、ジムの丸を食卓にしない
// 形はすべて作り物（お客様の図面は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import { isTreadRun, readJoineryFills } from '../src/parser/joineryFills';
import { readContextItems } from '../src/parser/context';
import type { Arc, Seg } from '../src/parser/walls';
import type { Room, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_TREAD_FILL', '__NO_GYM_ROUND']) delete g[k];
});
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.12, dashed: false, source: 'stroke' });

describe('木の色で塗った階段の段', () => {
  const hall = room('h', 'ホール・階段', 'hall', 0, 0, 3640, 4550);
  // 壁沿いの 800 × 1,820 の塗り。踏面の線が 260 おきに 6 本
  const fill = { minX: 60, minY: 1000, maxX: 860, maxY: 2820, color: '#c8a070' } as Parameters<typeof readJoineryFills>[0][number];
  const treads = [1260, 1520, 1780, 2040, 2300, 2560].map((y) => seg(60, y, 860, y));

  it('踏面の線が並ぶ塗りは階段の段（カウンターにしない）。線の無い塗りはカウンター', () => {
    expect(isTreadRun(fill, treads)).toBe(true);
    expect(readJoineryFills([fill], [hall], [], [], [], 2, treads).items).toHaveLength(0);
    expect(readJoineryFills([fill], [hall], [], [], [], 2, [seg(60, 1900, 860, 1900)]).items).toHaveLength(1);
  });
  it('規則を切るとカウンターになる（以前の形）', () => {
    g.__NO_TREAD_FILL = true;
    expect(readJoineryFills([fill], [hall], [], [], [], 2, treads).items).toHaveLength(1);
  });
  it('居室の中の塗りは、線があってもそのまま（可動棚・机）', () => {
    const study = room('h', '書斎', 'study', 0, 0, 3640, 4550);
    expect(readJoineryFills([fill], [study], [], [], [], 2, treads).items).toHaveLength(1);
  });
});

describe('ジムの丸', () => {
  /** 半径 r の円（4 つの弧） */
  const circle = (cx: number, cy: number, r: number): Arc[] => {
    const k = 0.5523 * r;
    return [
      { p0: { x: cx + r, y: cy }, p1: { x: cx + r, y: cy + k }, p2: { x: cx + k, y: cy + r }, p3: { x: cx, y: cy + r } },
      { p0: { x: cx, y: cy + r }, p1: { x: cx - k, y: cy + r }, p2: { x: cx - r, y: cy + k }, p3: { x: cx - r, y: cy } },
      { p0: { x: cx - r, y: cy }, p1: { x: cx - r, y: cy - k }, p2: { x: cx - k, y: cy - r }, p3: { x: cx, y: cy - r } },
      { p0: { x: cx, y: cy - r }, p1: { x: cx + k, y: cy - r }, p2: { x: cx + r, y: cy - k }, p3: { x: cx + r, y: cy } },
    ];
  };
  const walls: Wall[] = [
    [0, 0, 3640, 0],
    [3640, 0, 3640, 4550],
    [3640, 4550, 0, 4550],
    [0, 4550, 0, 0],
  ].map(([ax, ay, bx, by], i) => ({ id: `w${i}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 130, exterior: true }) as Wall);
  const read = (name: string) => readContextItems([], circle(1800, 2200, 640), [room('r', name, 'other', 0, 0, 3640, 4550)], walls, 1).items;

  it('ジムの丸は食卓にしない。多目的室の丸は今までどおり丸テーブル', () => {
    expect(read('ジム').filter((i) => i.kind === 'dining')).toHaveLength(0);
    expect(read('多目的室').filter((i) => i.kind === 'dining')).toHaveLength(1);
  });
  it('規則を切ると食卓になる（以前の形）', () => {
    g.__NO_GYM_ROUND = true;
    expect(read('ジム').filter((i) => i.kind === 'dining')).toHaveLength(1);
  });
});
