import type { Canopy } from './types';

/**
 * 庇の、壁の始点からの範囲（mm）。L = 壁の長さ。
 * 手で足した庇は壁の長さまで。立面図から読んだ庇は、壁の端より外へも延びる（家の角を回り込むポーチの屋根）
 */
export function canopySpan(c: Pick<Canopy, 't0' | 't1' | 'source'>, L: number): [number, number] {
  const a = Math.min(c.t0, c.t1);
  const b = Math.max(c.t0, c.t1);
  return c.source === 'elevation' ? [a, b] : [Math.max(0, a), Math.min(L, b)];
}
