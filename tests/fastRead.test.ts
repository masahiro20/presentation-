import { afterEach, describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/types';
import { dilateMask, traceMask, type Grid } from '../src/parser/raster';
import { dashedOutlines } from '../src/parser/symbols';
import { tickRings } from '../src/parser/treeSymbols';

/** 速い読み方（fastRead）は、元の読み方と 1 ビットも違わない答えを返すこと。違えば図面の読み取りが黙って変わる */
const store = globalThis as { __FOCUS?: Record<string, boolean> };
const both = <T>(run: () => T): [T, T] => {
  store.__FOCUS = {};
  const slow = run();
  store.__FOCUS = { fastRead: true };
  return [slow, run()];
};
afterEach(() => {
  store.__FOCUS = {};
});
/** 毎回同じ並びの乱数 */
const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
type S = { a: Vec2; b: Vec2; color: string; source: 'stroke'; dashed: boolean };
const seg = (a: Vec2, b: Vec2): S => ({ a, b, color: '#000', source: 'stroke', dashed: false });

describe('速い読み方と元の読み方が同じ答えになる', () => {
  it('部屋の塗り絵を太らせて、輪郭をたどる', () => {
    const r = rng(7);
    for (let n = 0; n < 60; n++) {
      const [w, h] = [20 + Math.floor(r() * 30), 20 + Math.floor(r() * 30)];
      const mask = new Uint8Array(w * h);
      // 端に接する部屋・何も無い図面も入れる
      for (let k = 0; k < n % 4; k++) {
        const [x0, y0] = [Math.floor(r() * w), Math.floor(r() * h)];
        for (let y = y0; y < Math.min(h, y0 + 9); y++) for (let x = x0; x < Math.min(w, x0 + 12); x++) if (r() > 0.1) mask[y * w + x] = 1;
      }
      const wall = Array.from({ length: w * h }, () => r() > 0.3);
      const grid = { w, h, res: 50, originX: -300, originY: 120, data: new Uint8Array(w * h) } as unknown as Grid;
      const [a, b] = both(() => dilateMask(mask, w, h, n % 5, (i) => wall[i]));
      expect(b).toEqual(a);
      const [ta, tb] = both(() => traceMask(a, grid));
      expect(tb).toEqual(ta);
    }
  });

  it('木の印（中心を向く短い線の輪）', () => {
    const r = rng(11);
    let found = 0;
    for (let n = 0; n < 12; n++) {
      const segs: S[] = [];
      for (let k = 0; k < 3; k++) {
        const c = { x: 1500 + k * 3200, y: 1500 + r() * 900 };
        const R = 300 + r() * 500;
        const many = 18 + Math.floor(r() * 30);
        for (let i = 0; i < many; i++) {
          const t = (i / many) * Math.PI * 2 + r() * 0.05;
          const q = R + (r() - 0.5) * 60;
          segs.push(seg({ x: c.x + Math.cos(t) * q, y: c.y + Math.sin(t) * q }, { x: c.x + Math.cos(t) * (q + 60), y: c.y + Math.sin(t) * (q + 60) }));
        }
      }
      for (let i = 0; i < 400; i++) {
        const p = { x: r() * 11000, y: r() * 4000 };
        segs.push(seg(p, { x: p.x + (r() - 0.5) * 200, y: p.y + (r() - 0.5) * 200 }));
      }
      const [a, b] = both(() => tickRings(segs));
      expect(b).toEqual(a);
      found += a.length;
    }
    expect(found).toBeGreaterThan(5);
  });

  it('点線の囲い（途切れた線をつなぐ）', () => {
    const r = rng(23);
    let found = 0;
    for (let n = 0; n < 12; n++) {
      const segs: S[] = [];
      for (let k = 0; k < 3; k++) {
        const [x0, y0, W, H] = [k * 3000, 0, 700 + Math.round(r() * 900), 500 + Math.round(r() * 700)];
        const pts = [{ x: x0, y: y0 }, { x: x0 + W, y: y0 }, { x: x0 + W, y: y0 + H }, { x: x0, y: y0 + H }];
        pts.forEach((p, i) => {
          const q = pts[(i + 1) % 4];
          const L = Math.hypot(q.x - p.x, q.y - p.y);
          for (let t = 0; t < L; t += 60) segs.push(seg({ x: p.x + ((q.x - p.x) * t) / L, y: p.y + ((q.y - p.y) * t) / L }, { x: p.x + ((q.x - p.x) * Math.min(L, t + 36)) / L, y: p.y + ((q.y - p.y) * Math.min(L, t + 36)) / L }));
        });
      }
      for (let i = 0; i < (n % 3) * 150; i++) {
        const p = { x: r() * 9000, y: r() * 2000 };
        segs.push(seg(p, { x: p.x + (r() - 0.5) * 90, y: p.y + (r() - 0.5) * 90 }));
      }
      const [a, b] = both(() => dashedOutlines(segs as never));
      expect(b).toEqual(a);
      found += a.length;
    }
    expect(found).toBeGreaterThan(5);
  });
});
