// 建物の足元の土台（坂の下側で建物が浮かないように）: 平らな地面では作らない、低い側だけ地面まで下ろす
import { describe, expect, it } from 'vitest';
import { skirtGeometry } from '../src/sun/foundationSkirt';

const square = [
  { x: 0, z: 0 },
  { x: 10, z: 0 },
  { x: 10, z: 8 },
  { x: 0, z: 8 },
];

describe('建物の足元の土台', () => {
  it('平らな地面（底と同じ高さ）では作らない', () => {
    expect(skirtGeometry(square, 0, () => 0)).toBeNull();
    // 地面が底より高い（坂の上側に埋まる）所も作らない
    expect(skirtGeometry(square, 0, () => 1.5)).toBeNull();
  });
  it('坂の下側だけ、地面（少し潜らせる）まで下ろす', () => {
    // x が大きいほど地面が低い（x = 10 で 2 m 下がる）。底は 0
    const geo = skirtGeometry(square, 0, (x) => -0.2 * x)!;
    expect(geo).not.toBeNull();
    const pos = geo.getAttribute('position');
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    for (let i = 0; i < pos.count; i++) {
      minY = Math.min(minY, pos.getY(i));
      maxY = Math.max(maxY, pos.getY(i));
      minX = Math.min(minX, pos.getX(i));
    }
    expect(maxY).toBeCloseTo(0, 5);
    expect(minY).toBeLessThan(-2);
    expect(minY).toBeGreaterThan(-2.4);
    // 地面と底が同じ x = 0 の辺（法線 −x）には作らない
    expect(minX).toBeGreaterThanOrEqual(0);
    // 法線は外向き（x = 10 の辺は +x）
    const nor = geo.getAttribute('normal');
    let plusX = 0;
    let minusX = 0;
    for (let i = 0; i < nor.count; i++) {
      if (pos.getX(i) > 9.99 && nor.getX(i) > 0.9) plusX++;
      if (nor.getX(i) < -0.9) minusX++;
    }
    expect(plusX).toBeGreaterThan(0);
    expect(minusX).toBe(0);
  });
});
