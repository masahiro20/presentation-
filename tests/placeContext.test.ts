/** 本体の日照の配置: 建物を敷地で動かしたときの周辺のずれ・想定の家の控えと戻し（番号・隠した記録も元どおり） */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SunContext } from '../src/sun/context';
import { siteLatLon } from '../src/sun/geo';
import { houseFromPreset } from '../src/sun/plannedHouse';
import type { Viewer } from '../src/scene/viewer';

function fakeViewer(northAngleDeg = 20): Viewer {
  const g = () => new THREE.Group();
  const bbox = new THREE.Box3(new THREE.Vector3(-5, 0, -4), new THREE.Vector3(5, 7, 4));
  return {
    state: { meta: { bbox, outlines: [], rooms: [] }, model: { northAngleDeg }, site: { min: { x: -8, y: -7 }, max: { x: 8, y: 7 }, roadDir: { x: 0, z: 1 } } },
    groups: { building: g(), roof: g(), furniture: g(), landscape: g(), lights: g(), external: g(), context: g(), overlay: g() },
    userData: {},
    camera: new THREE.PerspectiveCamera(),
    invalidate() {},
  } as unknown as Viewer;
}
const SITE = { lat: 35.6, lon: 139.7, address: 'x', offsetE: 0, offsetN: 0 };
const box = (e: number, n: number) => [{ e, n }, { e: e + 8, n }, { e: e + 8, n: n + 6 }, { e, n: n + 6 }];

function setup() {
  const sc = new SunContext(fakeViewer(), { ...SITE });
  sc.state.neighbors = [{ ring: box(12, 5), height: 7, source: 'osm', id: 'osm-1' }];
  (sc as unknown as { neighborsOrigin: unknown }).neighborsOrigin = siteLatLon(SITE);
  return sc;
}

describe('建物を実際の敷地で動かす（moveBuilding）', () => {
  it('周辺の家・想定の家は写真の上の同じ所に残り、直した高さ・隠した記録も外れない', () => {
    const sc = setup();
    const near = sc.state.neighbors[0];
    const key = sc.keyOf(near);
    sc.setHeight(key, 9);
    const k = sc.addPlanned(houseFromPreset('gable2', -15, 3, 40));
    sc.moveBuilding(2, -1.5, { ...SITE, offsetE: 2, offsetN: -1.5 });
    expect(near.ring[0].e).toBeCloseTo(10, 9);
    expect(near.ring[0].n).toBeCloseTo(6.5, 9);
    const p = sc.plannedList()[0].planned;
    expect([p.ce, p.cn, p.rotDeg]).toEqual([-17, 4.5, 40]);
    expect(sc.keyOf(near)).toBe(key);
    expect(sc.heightOf(near)).toBe(9);
    expect(sc.keyOf(sc.plannedList()[0])).toBe(k);
    // 行って戻れば元どおり
    sc.moveBuilding(-2, 1.5, { ...SITE });
    expect(near.ring[0].e).toBeCloseTo(12, 9);
    expect(sc.plannedList()[0].planned.ce).toBeCloseTo(-15, 9);
  });

  it('新しく測ったキーも前と同じ（地点によらない）', () => {
    const sc = setup();
    const key = sc.keyOf(sc.state.neighbors[0]);
    sc.moveBuilding(3, 4, { ...SITE, offsetE: 3, offsetN: 4 });
    expect(sc.keyOf({ ...sc.state.neighbors[0] })).toBe(key);
  });
});

describe('想定の家の控えと戻し', () => {
  it('削除した家が、同じ番号・同じ隠し方で戻る。ほかの建物には触らない', () => {
    const sc = setup();
    const a = sc.addPlanned(houseFromPreset('gable2', -15, 0, 0));
    const b = sc.addPlanned(houseFromPreset('box', 0, 20, 0));
    sc.setHidden([b], true, { mode: 'view', reason: 'other' });
    const snap = sc.plannedSnapshot();
    sc.removePlanned(b);
    sc.updatePlanned(a, { ce: -30 });
    sc.restorePlanned(snap);
    expect(sc.plannedList().map((x) => sc.keyOf(x))).toEqual([a, b]);
    expect(sc.plannedList()[0].planned.ce).toBe(-15);
    expect(sc.findByKey(b)?.hidden).toBe(true);
    expect(sc.hideRecord(b)?.mode).toBe('view');
    expect(sc.state.neighbors.filter((x) => !x.planned)).toHaveLength(1);
    expect(sc.plannedSnapshot()).toEqual(snap);
  });
  it('戻した後に足しても番号が重ならない', () => {
    const sc = setup();
    const snap = sc.plannedSnapshot();
    const a = sc.addPlanned(houseFromPreset('gable2', 0, 20, 0));
    const after = sc.plannedSnapshot();
    sc.restorePlanned(snap);
    sc.restorePlanned(after);
    const b = sc.addPlanned(houseFromPreset('gable2', 0, 40, 0));
    expect(b).not.toBe(a);
  });
});
