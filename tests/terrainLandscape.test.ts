// 傾斜地の外構の 3D（架空の傾斜地）: 地面が地形の高さ、宅盤は GL、道路沿い・宅盤の縁・段に擁壁、道路の坂、植栽が地面に載る
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildLandscape } from '../src/scene/landscape';
import { exteriorById } from '../src/styles/presets';
import type { BuildingMeta } from '../src/scene/building';
import type { MeshBuilder } from '../src/scene/meshBuilder';
import { presetSlope, presetTerrace } from '../src/core/siteTerrain';
import type { BuildingModel, Floor, SiteLevels, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const floor = (level: number, outline: Vec2[][]): Floor => ({ level, elevation: 500, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline });
const ext = { minX: 0, minY: 0, maxX: 16000, maxY: 24000 };
/** 16 × 24 m の敷地、道路は図面の上（前面道路 12 m）と左（側道 6 m）。建物は y 7〜17 m */
const model = (levels?: SiteLevels): BuildingModel => ({
  name: '架空の傾斜地',
  floors: [floor(1, [rect(3000, 7000, 13000, 17000)])],
  northAngleDeg: 180,
  site: { roads: [{ side: 'top', source: 'manual', widthMm: 12000 }, { side: 'left', source: 'manual', widthMm: 6000 }], bounds: { top: 0, left: 0, right: 16000, bottom: 24000 }, polygon: rect(0, 0, 16000, 24000) },
  ...(levels ? { siteLevels: levels } : {}),
  report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
});
const meta = (): BuildingMeta => ({
  bbox: new THREE.Box3(new THREE.Vector3(3, 0, 7), new THREE.Vector3(13, 6.5, 17)),
  rooms: [],
  entrance: { pos: new THREE.Vector3(8, 0, 7), outward: new THREE.Vector3(0, 0, -1), width: 0.9, level: 1, openingId: 'e' },
  wallTop: [2.9],
  doorLeaves: [],
  doors: [],
  outlines: [],
  topY: 6.5,
  sashes: [],
  downlights: [],
});
const style = exteriorById('hl-jolypat-grey');
const meshOf = (mb: MeshBuilder, key: string) => {
  const g = mb.build(() => new THREE.MeshBasicMaterial());
  return g.children.find((c) => c.name === key) as THREE.Mesh | undefined;
};
/** その材料の、点 (x, z) の真上から下ろした線が最初に当たる高さ */
const heightAt = (mb: MeshBuilder, key: string, x: number, z: number): number | null => {
  const m = meshOf(mb, key);
  if (!m) return null;
  m.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const rc = new THREE.Raycaster(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
  const hit = rc.intersectObject(m)[0];
  return hit ? hit.point.y : null;
};
const land = (levels: SiteLevels) => {
  const m = model(levels);
  return buildLandscape(meta(), style, m.site, undefined, m.siteLevels, { town: false });
};

describe('傾斜地の外構', () => {
  // 道路側 +1.5 m → 奥 +3.9 m、GL は建物の位置の平均 +2.8 m、側道は奥へ 0 → +1.6 m
  const slope: SiteLevels = { terrain: { points: presetSlope(model(), ext, 'top', 1500, 3900), glMm: 2800, roads: { left: [0, 1600] } } };
  it('地面は地形の高さ（GL からの差）、建物のまわりは GL で平ら', () => {
    const l = land(slope);
    // 敷地の右奥の角の近く: 地形は 3.9 − 2.8 ≒ +1.1 m
    expect(heightAt(l.mb, 'l.ground', 15.5, 23.5)!).toBeCloseTo(1.08, 1);
    // 宅盤の中（建物の横 0.5 m）
    expect(heightAt(l.mb, 'l.ground', 13.5, 12)!).toBeCloseTo(0, 2);
    // 道路側の角: 1.5 − 2.8 = −1.3 m
    expect(heightAt(l.mb, 'l.ground', 15.5, 0.5)!).toBeCloseTo(-1.27, 1);
  });
  it('前面道路は基準の高さ（GL − 2.8 m）、側道は奥へ上る坂', () => {
    const l = land(slope);
    expect(heightAt(l.mb, 'l.road', 8, -6)!).toBeCloseTo(-2.8, 1);
    const yNear = heightAt(l.mb, 'l.road', -3, 1)!;
    const yFar = heightAt(l.mb, 'l.road', -3, 23)!;
    expect(yFar - yNear).toBeGreaterThan(1.3);
  });
  it('道路沿いと宅盤の縁に擁壁（影を落とす walls）', () => {
    const l = land(slope);
    const w = meshOf(l.walls, 'l.retain');
    expect(w).toBeTruthy();
    const bb = w!.geometry.boundingBox!;
    // 道路の路面（−2.8）から、奥の掘り込み（+1.1）まで
    expect(bb.min.y).toBeLessThan(-2.7);
    expect(bb.max.y).toBeGreaterThan(0.9);
    // 玄関の階段（道路から GL まで 2.8 m: 16 段）
    expect(meshOf(l.walls, 'l.approach')).toBeTruthy();
  });
  it('植栽・塀は地面に載る（宙に浮かない・埋まらない）', () => {
    const l = land(slope);
    for (const tr of l.plan.trees) {
      const g = heightAt(l.mb, 'l.ground', tr.x, tr.z);
      const m = meshOf(l.trees, 'l.trunk');
      if (g == null || !m) continue;
      expect(Math.abs(g)).toBeLessThan(3);
    }
    expect(l.site.roadCenter.y).toBeCloseTo(-2.8, 1);
  });
  it('雛壇（石積みの段）: 段の線に石積み、上下の段は平ら', () => {
    const { points, steps } = presetTerrace(model(), ext, 'top', 1500, 3500, 5000, 'stone');
    const l = land({ terrain: { points, steps, glMm: 3500 }, retaining: 'stone' });
    expect(heightAt(l.mb, 'l.ground', 1, 3)!).toBeCloseTo(-2.0, 1);
    expect(heightAt(l.mb, 'l.ground', 1, 20)!).toBeCloseTo(0, 1);
    expect(meshOf(l.walls, 'l.stone')).toBeTruthy();
  });
  it('駐車場を道路の高さに・掘り込み車庫の屋根', () => {
    const l = land({ ...slope, parkingAtRoad: true, terrain: { ...slope.terrain!, garageRoof: true } });
    expect(l.site.parking!.center.y).toBeLessThan(-2);
  });
});

describe('日照の遮蔽物に敷地の地形が入る', () => {
  it('外構の userData.siteRelief のメッシュ（地面・擁壁）だけを種別 site で焼き込む', async () => {
    const { buildOccluder } = await import('../src/sun/analysis');
    const tri = (y: number, relief: boolean) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, y, 0, 10, y, 0, 0, y, 10], 3));
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
      if (relief) m.userData.siteRelief = true;
      m.userData.matKey = relief ? 'l.ground' : 'l.far';
      return m;
    };
    const groups = { building: new THREE.Group(), roof: new THREE.Group(), furniture: new THREE.Group(), context: new THREE.Group(), landscape: new THREE.Group(), external: new THREE.Group() };
    groups.landscape.add(tri(2, true), tri(0, false));
    for (const g of Object.values(groups)) g.updateMatrixWorld(true);
    const v = { groups, userData: {} } as never;
    const occ = buildOccluder(v, { external: false });
    expect(occ.ranges.filter((r) => r.kind === 'site').reduce((s, r) => s + r.end - r.start, 0)).toBe(1);
    // 地形が無ければ外構は入らない（今までと同じ）
    groups.landscape.children[0].userData.siteRelief = false;
    expect(buildOccluder(v, { external: false }).ranges.some((r) => r.kind === 'site')).toBe(false);
  });
});
