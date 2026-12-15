import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { pinGroundEllipH, studyEarthFrame } from '../src/sunstudy/earth';
import { rebuildEnvironment, refreshEarthErase } from '../src/sunstudy/environment';
import { applyProject, serializeProject } from '../src/sunstudy/project';
import type { StudyScene } from '../src/sunstudy/scene';
import { setNeighborsHidden, study } from '../src/sunstudy/state';
import { frameFromLocal, type Neighbor, type ProjectJson } from '../src/sunstudy/types';

describe('日照だけの実写 3D: 地面の楕円体高', () => {
  it('周辺の PLATEAU の建物のジオイド高（足元の楕円体高 − 標高）の中央値 + ピンの標高', () => {
    const r = pinGroundEllipH(3.2, [
      { baseEllipH: 43.4, zmin: 3.0 },
      { baseEllipH: 43.6, zmin: 3.2 },
      { baseEllipH: 44.0, zmin: 3.5 },
      undefined,
      { baseEllipH: 120, zmin: 3 }, // 外れ値（ジオイド 117 m）は使わない
    ]);
    expect(r.ellipH).toBeCloseTo(3.2 + 40.4, 5);
    expect(r.guess).toBeCloseTo(r.ellipH!, 5);
  });
  it('建物の情報が無ければ目安（標高 + 37 m）だけで、決めつけない', () => {
    const r = pinGroundEllipH(12, []);
    expect(r.ellipH).toBeUndefined();
    expect(r.guess).toBe(49);
  });
  it('ワールドの向き: 東 = +x、北 = -z、原点 = ピン', () => {
    const f = studyEarthFrame(35, 137);
    expect(f.east.toArray()).toEqual([1, 0, 0]);
    expect(f.north.toArray()).toEqual([0, 0, -1]);
    expect(f.origin.length()).toBe(0);
  });
});

describe('日照だけの実写 3D: 1 棟ずつ消す', () => {
  const FRAME = { lat: 35.6, lon: 139.6, address: 'テスト', groundElev: 10 };
  const square = (e0: number, n0: number, size: number) => [
    { e: e0, n: n0 },
    { e: e0 + size, n: n0 },
    { e: e0 + size, n: n0 + size },
    { e: e0, n: n0 + size },
  ];
  const nb = (id: string, ring: { e: number; n: number }[], extra: Partial<Neighbor> = {}): Neighbor => ({ id, ring, height: 7, source: 'gsi', heightKind: 'estimated', ...extra });
  const fakeScene = () => {
    const g = () => new THREE.Group();
    const groups = { terrain: g(), neighbors: g(), building: g(), site: g(), sunpath: g(), overlay: g(), markers: g(), align: g(), select: g() };
    return { groups, userData: {} as Record<string, unknown>, invalidate: () => {} } as unknown as StudyScene;
  };
  const erased = (sc: StudyScene) => ((sc.userData as Record<string, unknown>).earthErase as { ring: { e: number; n: number }[] }[]) ?? [];

  beforeEach(() => {
    study.frame = { ...FRAME };
    study.sitePolygon = [];
    study.grid = null;
    study.aerial = null;
    study.neighborOverrides = {};
    study.earthErase = [];
    study.env = { loaded: true, loading: false, error: null, attribution: '' };
    study.neighbors = [nb('far', square(40, 0, 8)), nb('onsite', square(-3, -3, 6)), nb('manual1', square(0, -40, 6), { source: 'manual', heightKind: 'manual' })];
  });

  it('計画の家に重なる既存の建物と、隠した建物を消す（手動の隣家は消さない）', () => {
    const sc = fakeScene();
    rebuildEnvironment(sc, square(-5, -5, 10));
    expect(erased(sc).map((r) => r.ring[0])).toEqual([{ e: -3, n: -3 }]);
    setNeighborsHidden(['far'], true, { mode: 'exclude', reason: 'other' });
    rebuildEnvironment(sc, square(-5, -5, 10));
    expect(erased(sc)).toHaveLength(2);
    setNeighborsHidden(['far'], false);
    rebuildEnvironment(sc, square(-5, -5, 10));
    expect(erased(sc)).toHaveLength(1);
  });

  it('囲んで消した範囲は緯度経度で持ち、ピンからの東・北に直して足す。保存データで往復する', async () => {
    const sc = fakeScene();
    rebuildEnvironment(sc, null);
    const ring = square(20, 20, 5).map((p) => frameFromLocal(FRAME, p.e, p.n));
    study.earthErase = [ring];
    refreshEarthErase(sc);
    const last = erased(sc).at(-1)!;
    expect(last.ring[0].e).toBeCloseTo(20, 3);
    expect(last.ring[2].n).toBeCloseTo(25, 3);
    const json = JSON.parse(JSON.stringify(serializeProject())) as ProjectJson;
    expect(json.earthErase).toHaveLength(1);
    study.earthErase = [];
    await applyProject(json);
    expect(study.earthErase).toHaveLength(1);
    expect(study.earthErase[0][1].lon).toBeCloseTo(ring[1].lon, 9);
  });
});

describe('実写 3D で消した所にかぶせる航空写真', () => {
  const f = studyEarthFrame(35, 137);
  const photo = { west: -100, east: 100, south: -50, north: 150 };
  it('輪郭の形の平らな面を地面の高さに作り、写真の同じ場所を貼る（西→東・南→北 = 0→1）', async () => {
    const { coverGeometry } = await import('../src/sun/googleEarth');
    const geo = coverGeometry([{ e: 0, n: 0 }, { e: 20, n: 0 }, { e: 20, n: 10 }, { e: 0, n: 10 }], 1.5, photo, f)!;
    expect(geo).not.toBeNull();
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      // 東 = +x、北 = -z、高さは一定
      expect(pos.getY(i)).toBeCloseTo(1.5, 6);
      const e = pos.getX(i);
      const n = -pos.getZ(i);
      expect(uv.getX(i)).toBeCloseTo((e + 100) / 200, 6);
      expect(uv.getY(i)).toBeCloseTo((n + 50) / 200, 6);
    }
    geo.computeBoundingBox();
    expect(geo.boundingBox!.max.x - geo.boundingBox!.min.x).toBeCloseTo(20, 6);
    expect(geo.boundingBox!.max.z - geo.boundingBox!.min.z).toBeCloseTo(10, 6);
  });
  it('写真の範囲から出る輪郭にはかぶせない（端の色を引き伸ばさない）', async () => {
    const { coverGeometry } = await import('../src/sun/googleEarth');
    expect(coverGeometry([{ e: 90, n: 0 }, { e: 120, n: 0 }, { e: 120, n: 10 }], 0, photo, f)).toBeNull();
    expect(coverGeometry([{ e: 0, n: 0 }, { e: 1, n: 0 }], 0, photo, f)).toBeNull();
  });
});

describe('日照だけ: 周辺環境の読み込み範囲と太陽の軌跡', () => {
  it('読み込みは敷地のまわり 150〜160 m（以前の半分）', async () => {
    const env = await import('../src/sunstudy/environment');
    expect(env.NEIGHBOR_RADIUS).toBe(150);
    expect(env.TERRAIN_RADIUS).toBe(160);
    expect(env.AERIAL_RADIUS).toBe(160);
  });
  it('3D の太陽の軌跡（季節の弧・時刻の印）は出さない。方位の輪と太陽の印は残す', async () => {
    const { SUN_ARCS_IN_3D } = await import('../src/sun/sunDiagram');
    expect(SUN_ARCS_IN_3D).toBe(false);
  });
});
