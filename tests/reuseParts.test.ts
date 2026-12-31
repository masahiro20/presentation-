import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingMeta } from '../src/scene/building';
import { partsKey } from '../src/scene/keepParts';
import { buildLandscape } from '../src/scene/landscape';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { exteriorById } from '../src/styles/presets';

/** 使い回し（reuseParts）: 形は元の作り方と同じで、元の値が変わったら必ず作り直すこと */
const store = globalThis as { __FOCUS?: Record<string, boolean>; __NO_TREE_FIT?: boolean };
afterEach(() => {
  store.__FOCUS = {};
  delete store.__NO_TREE_FIT;
});
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('角丸の箱', () => {
  it('寸法・向き・位置がばらばらでも、置いた形が元の作り方と同じ', () => {
    let s = 5;
    const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const boxes = Array.from({ length: 120 }, (_, i) => {
      const a = i % 3 ? (i % 4) * (Math.PI / 2) : r() * 7;
      return { at: V(r() * 20 - 10, r() * 6, r() * 20 - 10), dir: V(Math.cos(a), i % 5 ? 0 : 0.3, Math.sin(a)), size: [0.02 + r() * 2, 0.02 + r(), i % 7 ? 0.02 + r() : 0.5] as const, round: 0.001 + r() * 0.05, seg: 2 + (i % 3) };
    });
    const make = (on: boolean) => {
      store.__FOCUS = { reuseParts: on };
      const mb = new MeshBuilder();
      // 2 回ずつ: 使い回した形が、1 回目に置いた計算で書き換わっていないこと
      for (const b of [...boxes, ...boxes]) mb.roundedBox('f.wood', b.at, b.dir, ...b.size, b.round, b.seg);
      const g = (mb.build(() => new THREE.MeshBasicMaterial()).children[0] as THREE.Mesh).geometry;
      return ['position', 'normal', 'uv'].map((k) => g.getAttribute(k).array as Float32Array);
    };
    const [slow, fast] = [make(false), make(true)];
    for (const k of [0, 1, 2]) expect(Buffer.compare(Buffer.from(fast[k].buffer), Buffer.from(slow[k].buffer))).toBe(0);
  });
});

describe('使い回しの鍵', () => {
  it('深い所の値・Map の中・点検の切り替えが変わったら、鍵も変わる', () => {
    const v = () => ({ rooms: [{ name: '洋室', at: V(1, 2, 3) }], m: new Map([['a', [1]]]) });
    const base = partsKey([v()]);
    expect(partsKey([v()])).toBe(base);
    const room = v();
    room.rooms[0].at.x = 1.001;
    const map = v();
    map.m.get('a')![0] = 2;
    expect(partsKey([room])).not.toBe(base);
    expect(partsKey([map])).not.toBe(base);
    expect(partsKey([{ x: NaN }])).not.toBe(partsKey([{ x: null }]));
    store.__NO_TREE_FIT = true;
    expect(partsKey([v()])).not.toBe(base);
  });

  it('街並みは、道路と敷地が同じなら作り直さず、道路の幅が変われば作り直す', () => {
    const meta: BuildingMeta = { bbox: new THREE.Box3(V(0, 0, 0), V(10, 6.5, 8)), rooms: [], wallTop: [2.9], doorLeaves: [], doors: [], outlines: [], topY: 6.5, sashes: [], downlights: [] };
    const land = (widthMm: number, taste: string, keptTown?: string) => buildLandscape(meta, exteriorById(taste), { roads: [{ side: 'bottom', source: 'manual', widthMm }], bounds: {} }, undefined, undefined, { keptTown });
    const first = land(4000, 'hl-jolypat-grey');
    expect(first.town.lots.length).toBeGreaterThan(3);
    const again = land(4000, 'hl-jolypat-grey', first.townKey);
    expect([again.townSame, again.town.lots.length]).toEqual([true, 0]);
    const wider = land(6000, 'hl-jolypat-grey', first.townKey);
    expect(wider.townSame).toBe(false);
    expect(wider.town.lots.length).toBeGreaterThan(3);
  });
});
