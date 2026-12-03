// 周辺建物の高さを直したときの反映（推定の屋根の家も）と、現況写真から色を取る計算
import { describe, expect, it } from 'vitest';
import { effectiveNeighbors, study, setNeighborColors } from '../src/sunstudy/state';
import { scaleRoofSpec } from '../src/sun/plateau/roofSpec';
import { averageColor } from '../src/app/photoColorPicker';
import type { Neighbor } from '../src/sunstudy/types';

const ring = [
  { e: 0, n: 0 },
  { e: 8, n: 0 },
  { e: 8, n: 7 },
  { e: 0, n: 7 },
];

describe('日照だけ（sun.html）: 周辺建物の高さ・色の上書き', () => {
  it('推定の屋根の家: 高さを直すと屋根の形のまま、その高さに伸縮する', () => {
    const nb: Neighbor = { id: 'a', ring, height: 7.6, source: 'gsi', heightKind: 'estimated', roofSpec: { kind: 'gable', eave: 6.0, ridge: 7.6, boxHeight: 6.8 } } as Neighbor;
    study.neighbors = [nb];
    study.neighborOverrides = { a: { height: 9.5 } };
    const e = effectiveNeighbors()[0];
    expect(e.height).toBe(9.5);
    expect(e.roofSpec?.kind).toBe('gable');
    expect(e.roofSpec?.ridge).toBe(9.5);
    expect(e.roofSpec?.eave).toBeCloseTo(7.5, 1);
    expect(e.heightKind).toBe('manual');
  });
  it('現況写真の色: 付けると上書きに入り、外すと消える', () => {
    study.neighbors = [{ id: 'b', ring, height: 7, source: 'plateau', heightKind: 'measured' } as Neighbor];
    study.neighborOverrides = {};
    setNeighborColors('b', { wall: '#c8b9a0', roof: '#55595e' });
    expect(effectiveNeighbors()[0].wallColor).toBe('#c8b9a0');
    expect(effectiveNeighbors()[0].roofColor).toBe('#55595e');
    setNeighborColors('b', null);
    expect(study.neighborOverrides.b).toBeUndefined();
  });
});

describe('屋根の伸縮と写真の色', () => {
  it('scaleRoofSpec: 軒・棟・パラペットを同じ比で', () => {
    expect(scaleRoofSpec({ eave: 6, ridge: 8, parapet: 0.5 }, 10)).toEqual({ eave: 7.5, ridge: 10, parapet: 0.63 });
  });
  it('averageColor: 白飛び・黒つぶれを除いた平均', () => {
    const w = 4;
    const data = new Uint8ClampedArray(w * w * 4);
    for (let i = 0; i < w * w; i++) data.set(i % 2 ? [200, 180, 160, 255] : [255, 255, 255, 255], i * 4);
    expect(averageColor(data, w, w, 1.5, 1.5, 3)).toBe('#c8b4a0');
    expect(averageColor(new Uint8ClampedArray(16 * 4).fill(255), 4, 4, 1, 1, 2)).toBeNull();
  });
});
