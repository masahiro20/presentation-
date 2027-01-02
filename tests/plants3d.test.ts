import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mulberry32 } from '../src/styles/noise';
import { MeshBuilder, V } from '../src/scene/meshBuilder';
import { bush, gardenTree, leafSpray, SPRAY } from '../src/scene/plants3d';
import { buildTown, type TownFrame } from '../src/scene/town';

const focus = globalThis as { __FOCUS?: Record<string, boolean> };
afterEach(() => void (focus.__FOCUS = undefined));
const reach = (b: { pos: number[] }, c: THREE.Vector3) => {
  let m = 0;
  for (let i = 0; i < b.pos.length; i += 3) m = Math.max(m, Math.hypot(b.pos[i] - c.x, b.pos[i + 1] - c.y, b.pos[i + 2] - c.z));
  return m;
};

describe('葉を 1 枚ずつ形で作る植栽', () => {
  it('葉のまとまりは、札と同じ範囲（中心から一辺 × 0.71 ＋ 4cm）に収まる（壁・塀に当たらない）', () => {
    for (let s = 1; s <= 40; s++) {
      const mb = new MeshBuilder();
      const c = V(1, 2, 3);
      const size = 0.34 + (s % 5) * 0.1;
      leafSpray(mb, 'l.leafTree', c, size, V(Math.sin(s), 0.5, Math.cos(s)), mulberry32(s), s % 2 ? SPRAY.airy : SPRAY.dense);
      expect(reach(mb.take('l.leafTree'), c)).toBeLessThan(size * 0.71 + 0.04);
    }
  });
  it('同じ位置の木は、毎回同じ形。数字でない座標は無い', () => {
    const make = () => {
      const mb = new MeshBuilder();
      gardenTree(mb, 'l.leafTown', V(0, 0, 0), 4, mulberry32(3));
      bush(mb, 'l.leafLow', V(3, 0, 0), 0.6, mulberry32(4));
      return ['l.leafTown', 'l.leafLow', 'l.trunk'].map((k) => mb.take(k).pos);
    };
    const a = make();
    expect(a).toEqual(make());
    expect(a.flat().every(Number.isFinite)).toBe(true);
    // 幹が地面から立ち、樹冠の上が高さの前後に収まる
    const ys = a[0].filter((_, i) => i % 3 === 1);
    expect(Math.max(...[...Array(200)].map((_, i) => ys[Math.floor((i * ys.length) / 200)]))).toBeLessThan(4.6);
  });
});

describe('想定の街並みの作り込み', () => {
  const f: TownFrame = { toWorld: (a, q, y) => V(a, y, -q), a0: 0, a1: 11, depth: 13, roadW: 6, roadY: 0, curb: 0.2, levelLeft: 0, levelRight: 0, levelBack: 0 };
  const shape = () => buildTown(f).lots.map((l) => [l.box.min.toArray(), l.box.max.toArray(), l.trees.map((t) => [t.x, t.z, t.hi])]);
  it('スイッチを入れても、家・木の並びと大きさは変わらない', () => {
    const off = shape();
    focus.__FOCUS = { realPlants: true, townDetail: true };
    expect(shape()).toEqual(off);
  });
});
