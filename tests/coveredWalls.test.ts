// 同じ位置に二重に読めた壁が、玄関ドア・窓を塞がない（合成の形だけ）
import { describe, expect, it } from 'vitest';
import { dropCoveredWalls } from '../src/parser/coveredWalls';
import type { Opening, Wall } from '../src/core/types';

const wall = (id: string, x0: number, x1: number, y = 0, exterior = true): Wall => ({ id, a: { x: x0, y }, b: { x: x1, y }, thickness: 160, exterior }) as Wall;
const op = (id: string, wallId: string, t0: number, t1: number, kind: Opening['kind']): Opening => ({ id, wallId, t0, t1, kind, sill: 0, height: 2200 }) as Opening;

describe('二重に読めた壁', () => {
  it('長い外壁の玄関ドアを塞ぐ短い壁を外す。開口は残る', () => {
    const f = { walls: [wall('w', 0, 8000), wall('s', 2000, 2900)], openings: [op('o', 'w', 2020, 2940, 'entrance')] };
    expect(dropCoveredWalls(f)).toBe(1);
    expect(f.walls.map((w) => w.id)).toEqual(['w']);
    expect(f.openings.length).toBe(1);
  });
  it('何も塞いでいない重なり・離れた平行な壁・自分に戸のある壁は触らない', () => {
    const o = [op('o', 'w', 2020, 2940, 'entrance')];
    expect(dropCoveredWalls({ walls: [wall('w', 0, 8000), wall('s', 5000, 5900)], openings: o })).toBe(0);
    expect(dropCoveredWalls({ walls: [wall('w', 0, 8000), wall('s', 2000, 2900, 200)], openings: o })).toBe(0);
    expect(dropCoveredWalls({ walls: [wall('w', 0, 8000), wall('s', 2000, 2900)], openings: [...o, op('d', 's', 100, 800, 'door')] })).toBe(0);
  });
  it('逆向きに描かれた長い壁でも同じ', () => {
    const w = { ...wall('w', 0, 8000), a: { x: 8000, y: 0 }, b: { x: 0, y: 0 } };
    const f = { walls: [w, wall('s', 2000, 2900)], openings: [op('o', 'w', 5100, 6000, 'window')] };
    expect(dropCoveredWalls(f)).toBe(1);
  });
  it('切り替えで元の動き', () => {
    const g = globalThis as { __NO_COVERED_WALLS?: boolean };
    g.__NO_COVERED_WALLS = true;
    try {
      expect(dropCoveredWalls({ walls: [wall('w', 0, 8000), wall('s', 2000, 2900)], openings: [op('o', 'w', 2020, 2940, 'entrance')] })).toBe(0);
    } finally {
      delete g.__NO_COVERED_WALLS;
    }
  });
});
