import { afterEach, describe, expect, it } from 'vitest';
import { closeExteriorGaps } from '../src/parser/wallGaps';
import type { Floor } from '../src/core/types';

// 合成の家だけで確かめる（お客様の図面は使わない）
const P = (x: number, y: number) => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const wall = (id: string, a: { x: number; y: number }, b: { x: number; y: number }) => ({ id, a, b, thickness: 150, exterior: true, joinedA: true, joinedB: true });
/** 上の辺の x = 4000〜4000+gap が空いた 8 × 6m の家。flip = 右の壁を逆向きに描く */
const house = (gap: number, flip = false, type = 'ldk'): Floor =>
  ({
    level: 1, name: '1階', height: 2900, ceilingHeight: 2500, outline: [rect(0, 0, 8000, 6000)], furniture: [], stairs: [],
    rooms: [{ id: 'r', name: '室', type, polygon: rect(0, 0, 8000, 6000), area: 48 }],
    walls: [wall('w1', P(0, 0), P(4000, 0)), flip ? wall('w2', P(8000, 0), P(4000 + gap, 0)) : wall('w2', P(4000 + gap, 0), P(8000, 0)), wall('w3', P(8000, 0), P(8000, 6000)), wall('w4', P(8000, 6000), P(0, 6000)), wall('w5', P(0, 6000), P(0, 0))],
    openings: [{ id: 'o', wallId: 'w2', kind: 'window', t0: 500, t1: 1300, sill: 900, height: 1100 }],
  }) as unknown as Floor;
const g = globalThis as { __NO_WALL_GAP_CLOSE?: boolean };
afterEach(() => { delete g.__NO_WALL_GAP_CLOSE; });
/** 窓の実際の位置（x） */
const winX = (f: Floor) => {
  const o = f.openings.find((q) => q.id === 'o')!;
  const w = f.walls.find((q) => q.id === o.wallId)!;
  const s = Math.sign(w.b.x - w.a.x);
  return [w.a.x + s * o.t0, w.a.x + s * o.t1].sort((a, b) => a - b);
};

describe('外壁の途中の、窓でも戸でもない隙間をふさぐ', () => {
  it.each([false, true])('半間の隙間は 1 枚の壁につなぎ、窓の位置は動かさない（逆向き %s）', (flip) => {
    const f = house(455, flip);
    const before = winX(f);
    expect(closeExteriorGaps(f)).toEqual({ solid: 1, doors: 0 });
    expect(f.walls).toHaveLength(4);
    const top = f.walls.find((w) => w.a.y === 0 && w.b.y === 0)!;
    expect(Math.abs(top.b.x - top.a.x)).toBe(8000);
    expect(winX(f)[0]).toBeCloseTo(before[0], 3);
    expect(winX(f)[1]).toBeCloseTo(before[1], 3);
  });
  it('戸 1 枚の幅の隙間には、確信度の低い外への戸を置く', () => {
    const f = house(780);
    expect(closeExteriorGaps(f)).toEqual({ solid: 0, doors: 1 });
    const d = f.openings.find((o) => o.kind === 'door')!;
    expect(d.t1 - d.t0).toBeCloseTo(780, 3);
    expect(d.confidence).toBeLessThan(0.5);
  });
  it('戸 1 枚の幅でも、収納や 2 階は壁の描き落としとみて、戸を置かず壁だけつなぐ', () => {
    expect(closeExteriorGaps(house(780, false, 'storage'))).toEqual({ solid: 1, doors: 0 });
    const f = house(780);
    f.level = 2;
    expect(closeExteriorGaps(f)).toEqual({ solid: 1, doors: 0 });
  });
  it('広い間口・車庫の間口・外形の通らない隙間・切り替えのときは触らない', () => {
    expect(closeExteriorGaps(house(2700))).toEqual({ solid: 0, doors: 0 });
    expect(closeExteriorGaps(house(455, false, 'garage'))).toEqual({ solid: 0, doors: 0 });
    const f = house(455);
    f.outline = [rect(0, 1000, 8000, 6000)];
    expect(closeExteriorGaps(f)).toEqual({ solid: 0, doors: 0 });
    g.__NO_WALL_GAP_CLOSE = true;
    expect(closeExteriorGaps(house(455))).toEqual({ solid: 0, doors: 0 });
  });
});
