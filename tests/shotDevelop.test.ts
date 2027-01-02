import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { autoGain, groupTint, outsideGain, type ShotFile } from '../src/light/develop';

const W = 16;
const layer = (rgb: number[]) => {
  const a = new Uint16Array(W * W * 4);
  for (let i = 0; i < W * W; i++) for (let k = 0; k < 4; k++) a[i * 4 + k] = THREE.DataUtils.toHalfFloat(k < 3 ? rgb[k] : 1);
  return new THREE.DataTexture(a as never, W, W, THREE.RGBAFormat, THREE.HalfFloatType);
};
const shot = (timeOfDay: string, interior = true): ShotFile =>
  ({
    width: W,
    height: W,
    interior,
    record: { light: { timeOfDay } },
    layers: new Map([
      ['albedo', layer([0.5, 0.5, 0.5])],
      ['in.alpha', layer([1, 1, 1])],
      ['in.sky', layer([0.6, 0.9, 1.5])],
      ['in.lamp', layer([1.6, 0.9, 0.4])],
    ]),
  }) as unknown as ShotFile;
const spread = (c: number[]) => Math.max(...c) / Math.min(...c);

describe('昼の室内の色', () => {
  it('窓の青い光と電球色を、明るさを変えずに、別々に半分ほど戻す', () => {
    const t = groupTint(shot('day'));
    const sky = [0.6, 0.9, 1.5];
    const lamp = [1.6, 0.9, 0.4];
    const on = (c: number[], w: number[]) => c.map((v, k) => v * w[k]);
    const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    expect(spread(on(sky, t.sky))).toBeLessThan(spread(sky) ** 0.6);
    expect(spread(on(lamp, t.lamp))).toBeLessThan(spread(lamp) ** 0.6);
    expect(lum(on(sky, t.sky)) / lum(sky)).toBeCloseTo(1, 2);
    expect(lum(on(lamp, t.lamp)) / lum(lamp)).toBeCloseTo(1, 2);
    expect(autoGain(shot('day')).every((v) => v > 0 && Number.isFinite(v))).toBe(true);
  });
  it('夕方・夜・外観では戻さない', () => {
    for (const f of [shot('evening'), shot('night'), shot('day', false)]) expect(groupTint(f)).toEqual({ sky: [1, 1, 1], lamp: [1, 1, 1] });
  });
});

describe('昼の室内から見た窓の外の明るさ', () => {
  const view = (tod: string, light: number, interior = true) => {
    const f = shot(tod, interior);
    f.layers.set('out.alpha', layer([1, 1, 1]));
    f.layers.set('out.sky', layer([light, light, light]));
    return outsideGain(f);
  };
  it('日陰だけが見える窓は上げる（2.4 倍まで）。日なたが見える窓・夕方・夜・外観は変えない', () => {
    expect(view('day', 0.3)).toBeCloseTo(0.95 / 0.6, 2);
    expect(view('day', 0.01)).toBe(2.4);
    expect(view('day', 1)).toBe(1);
    for (const g of [view('evening', 0.01), view('night', 0.01), view('day', 0.01, false), outsideGain(shot('day'))]) expect(g).toBe(1);
  });
});
