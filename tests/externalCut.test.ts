// 日照の「室内の日なた（屋根を外す）」を、取り込んだ 3DS の表示中にも使えるようにする（2026-12）
//
// 起きていたこと:
//  - 3DS（ARCHITREND ZERO の書き出し）を表示している間は、「屋根を外す」を押すと「使えません」の案内だけが出ていた。
//    PDF の家の「屋根を外す」は PDF の建物を腰の高さで作り直す仕組みで、3DS の形には効かなかった
//  - 3DS の名前は連番（マテリアル PM90・オブジェクト 00573 など）で、名前からは屋根も床も分からない
//
// 決まり（ここで固定する）:
//  - その階の床は 3DS の形から探す: 図面の床の高さ ±0.6 m の中で、上を向いた水平な面がいちばん多い高さ。
//    下を向いた面（下の階の天井）は数えない
//  - 床 + 腰の高さ（CUT_HEIGHT）より上を表示から外す。外した所も影は落とす（clipShadows = false）
//  - 屋根は「切る高さより上にまるごとあり、上を向いた面が 1 ㎡ 以上ある部品」（名前に屋根の語があればそれも）
//  - 見分けられなかったこと（床が無い・屋根が壁と同じ部品・切る高さより上に何も無い）は案内の文に書く
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { importModelFile } from '../src/sunstudy/importModel';
import { createExternal, installExternal, type ExternalController } from '../src/app/externalBuilding';
import { cutMessage, findFloorY, planExternalCut, type CutPart } from '../src/app/externalCut';
import { CUT_HEIGHT } from '../src/scene/building';
import { state } from '../src/app/state';
import type { Viewer } from '../src/scene/viewer';
import type { BuildingModel, Floor } from '../src/core/types';
import { buildOccluderFrom } from '../src/sun/analysis';
import { findSunPatch } from '../src/app/steps/sunInside';
import { box, writeTds, type TdsObject, type TdsPart } from './helpers/tds';

type V3 = [number, number, number];

/** 下を向いた 1 枚の板（天井の仕上げ面。3DS では片面だけのことが多い） */
const ceiling = (x0: number, x1: number, y0: number, y1: number, z: number, material: number): TdsPart => ({
  verts: [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ] as V3[],
  // 下から見て反時計回り = 法線が下
  faces: [
    [0, 3, 2],
    [0, 2, 1],
  ],
  material,
});

/**
 * 2 階建ての合成の家（mm・Z-up）。8 × 6 m、1 階の床の上面 500、2 階の床の上面 3,400、2 階の壁の上 6,000、屋根の上 6,200。
 * 名前は国産 CAD の書き出しと同じ連番（手がかりにならない）。roofInWalls = 屋根が 2 階の壁と同じ部品（オブジェクト・マテリアル）
 */
function twoStoryTds(opts: { roofInWalls?: boolean; noFloors?: boolean } = {}): ArrayBuffer {
  const W = 8000;
  const D = 6000;
  const t = 150;
  const hx = W / 2;
  const hy = D / 2;
  const mats = [
    { name: 'PM2', color: [240, 236, 228] as [number, number, number] },
    { name: 'PM15', color: [250, 250, 250] as [number, number, number] },
    { name: 'PM90', color: [70, 72, 76] as [number, number, number] },
  ];
  const walls = (z0: number, z1: number, m: number): TdsPart[] => [
    { ...box(-hx, hx, -hy, -hy + t, z0, z1), material: m },
    { ...box(-hx, hx, hy - t, hy, z0, z1), material: m },
    { ...box(-hx, -hx + t, -hy + t, hy - t, z0, z1), material: m },
    { ...box(hx - t, hx, -hy + t, hy - t, z0, z1), material: m },
  ];
  const roof: TdsPart = { ...box(-hx - 450, hx + 450, -hy - 450, hy + 450, 6000, 6200), material: opts.roofInWalls ? 0 : 2 };
  const objects: TdsObject[] = [];
  if (!opts.noFloors) {
    objects.push({ name: '00001', parts: [{ ...box(-hx, hx, -hy, hy, 0, 500), material: 0 }] });
    objects.push({ name: '00004', parts: [{ ...box(-hx, hx, -hy, hy, 3200, 3400), material: 0 }] });
  }
  objects.push({ name: '00002', parts: walls(opts.noFloors ? 0 : 500, 3200, 0) });
  // 1 階の天井（下向きの 1 枚。2 階の床を探すときに取り違えない）
  objects.push({ name: '00003', parts: [ceiling(-hx + t, hx - t, -hy + t, hy - t, 2900, 1)] });
  objects.push({ name: '00005', parts: opts.roofInWalls ? [...walls(3400, 6000, 0), roof] : walls(3400, 6000, 0) });
  if (!opts.roofInWalls) objects.push({ name: '00573', parts: [roof] });
  return writeTds(mats, objects);
}

/** Viewer のうち externalBuilding が触る部分だけの偽物 */
function fakeViewer(model: BuildingModel): Viewer {
  const groups: Record<string, THREE.Group> = {};
  for (const k of ['external', 'building', 'roof', 'furniture', 'lights', 'context', 'landscape', 'overlay']) groups[k] = new THREE.Group();
  const v = {
    groups,
    userData: { externalMounted: true } as Record<string, unknown>,
    externalBounds: null,
    renderer: { localClippingEnabled: false },
    design: { furniture: true },
    state: { model, meta: { bbox: new THREE.Box3(new THREE.Vector3(-4, 0, -3), new THREE.Vector3(4, 6, 3)), rooms: [], outlines: [] } },
    applyExternalReplace() {},
    invalidateOccluders() {},
    fitShadow() {},
    invalidate() {},
  };
  return v as unknown as Viewer;
}

const plan2 = { floors: [{ level: 1, elevation: 500, height: 2900, rooms: [] }, { level: 2, elevation: 3400, height: 2900, rooms: [] }], northAngleDeg: 0 } as unknown as BuildingModel;

async function load(tds: ArrayBuffer): Promise<{ v: Viewer; ctrl: ExternalController; parts: CutPart[] }> {
  const m = await importModelFile({ name: 'house.3ds', data: tds });
  state.model = plan2;
  const v = fakeViewer(plan2);
  const ctrl = installExternal(v, createExternal(m))!;
  return { v, ctrl, parts: ctrl.cutParts() };
}

afterEach(() => {
  installExternal(fakeViewer(plan2), null);
  state.model = null;
  state.external = null;
});

describe('3DS の床を形から探す（findFloorY）', () => {
  it('図面の床の高さ ±0.6 m の中の、上を向いた水平な面がいちばん多い高さ。図面と 0.2 m ずれていても 3DS の床を取る', async () => {
    const { parts } = await load(twoStoryTds());
    expect(findFloorY(parts, 0.5)).toBeCloseTo(0.5, 2);
    expect(findFloorY(parts, 3.4)).toBeCloseTo(3.4, 2);
    // 図面の 2 階が 3.2 m（3DS は 3.4 m）
    expect(findFloorY(parts, 3.2)).toBeCloseTo(3.4, 2);
  });

  it('下を向いた面（1 階の天井 2.9 m）は床と取り違えない', async () => {
    const { parts } = await load(twoStoryTds());
    // 図面の 2 階を 2.95 m とする: 範囲 2.35〜3.55 m に天井（下向き 2.9）と 2 階の床（上向き 3.4）がある → 3.4
    expect(findFloorY(parts, 2.95)).toBeCloseTo(3.4, 2);
  });

  it('床の板の無い 3DS では見つからない（null）', async () => {
    const { parts } = await load(twoStoryTds({ noFloors: true }));
    expect(findFloorY(parts, 0.5)).toBeNull();
  });
});

describe('屋根を外す切り方（planExternalCut）と案内の文', () => {
  it('2 階: 3DS の 2 階の床 + 腰の高さで切る。屋根の部品（連番の名前）を形で見分ける', async () => {
    const { parts } = await load(twoStoryTds());
    const p = planExternalCut(parts, 3.4, CUT_HEIGHT);
    expect(p.floorFound).toBe(true);
    expect(p.cutY).toBeCloseTo(3.4 + CUT_HEIGHT, 2);
    expect(p.roofParts).toEqual(['00573（PM90）']);
    expect(p.partsAbove).toBeGreaterThanOrEqual(2); // 2 階の壁（上半分）と屋根
    const msg = cutMessage(2, p, true);
    expect(msg.kind).toBe('ok');
    expect(msg.text).toContain('3DS の2階床（高さ 3.4 m）');
    expect(msg.text).toContain('屋根（3DS の部品 1 個）とこの階の壁の上半分・天井');
  });

  it('1 階: 1 階の腰の高さで切る（2 階の床・壁・屋根もまとめて外れる）。屋根は 2 階の腰より上の部品だけ（2 階の床の板を屋根と数えない）', async () => {
    const { parts } = await load(twoStoryTds());
    const p = planExternalCut(parts, 0.5, CUT_HEIGHT, 3.4);
    expect(p.cutY).toBeCloseTo(0.5 + CUT_HEIGHT, 2);
    expect(p.roofParts).toEqual(['00573（PM90）']);
    expect(p.upper).toBe(true);
    expect(cutMessage(1, p, true).text).toContain('屋根（3DS の部品 1 個）と上の階と、この階の壁の上半分');
    // いちばん上の階を渡さないと、2 階の床の板（上を向いた面がある）まで屋根に数えてしまう
    expect(planExternalCut(parts, 0.5, CUT_HEIGHT).roofParts.length).toBeGreaterThan(1);
  });

  it('屋根が壁と同じ部品のとき: 屋根は見分けられないと書き、その高さより上をまとめて外す', async () => {
    const { parts } = await load(twoStoryTds({ roofInWalls: true }));
    const p = planExternalCut(parts, 3.4, CUT_HEIGHT);
    expect(p.roofParts).toEqual([]);
    expect(p.partsAbove).toBeGreaterThan(0);
    const msg = cutMessage(2, p, true);
    expect(msg.kind).toBe('info');
    expect(msg.text).toContain('屋根は部品として見分けられなかった');
  });

  it('3DS の床が図面と 0.3 m 以上ずれているとき: 高さ合わせを確かめる案内を足す（地下のある家で 3DS が持ち上がっているなど）', async () => {
    const { parts } = await load(twoStoryTds());
    // 図面の 2 階が 2.95 m・3DS は 3.4 m（0.45 m 高い）
    const p = planExternalCut(parts, 2.95, CUT_HEIGHT);
    expect(p.floorY).toBeCloseTo(3.4, 2);
    const msg = cutMessage(2, p, true);
    expect(msg.kind).toBe('info');
    expect(msg.text).toContain('0.5 m 高い位置にあります');
    expect(msg.text).toContain('「1階の床の高さ」');
    // 0.2 m のずれは案内しない
    expect(cutMessage(2, planExternalCut(parts, 3.2, CUT_HEIGHT), true).text).not.toContain('位置にあります');
  });

  it('床が見つからないとき（壁の天端 3.2 m は床にしない）: 図面の床の高さで切り、そのことを書く', async () => {
    const { parts } = await load(twoStoryTds({ noFloors: true }));
    const p = planExternalCut(parts, 3.4, CUT_HEIGHT);
    expect(p.floorFound).toBe(false);
    expect(p.cutY).toBeCloseTo(3.4 + CUT_HEIGHT, 2);
    expect(cutMessage(2, p, true).text).toContain('3DS の中に床の面が見つからなかった');
  });

  it('切る高さより上に何も無いとき（3DS が低い・高さが合っていない）: 外す物が無いと書く', async () => {
    const { parts } = await load(twoStoryTds());
    const p = planExternalCut(parts, 6.5, CUT_HEIGHT);
    expect(p.partsAbove).toBe(0);
    const msg = cutMessage(3, p, true);
    expect(msg.kind).toBe('info');
    expect(msg.text).toContain('より上の部分がありません');
  });

  it('名前に屋根の語がある部品は、上を向いた面が少なくても屋根（日本語の名前の 3DS・サンプル住宅の roof）', () => {
    const tri = (y: number) => [0, y, 0, 1, y + 0.001, 0, 0, y + 1, 0.0001]; // ほぼ鉛直の小さな面
    const parts: CutPart[] = [
      { name: 'roof', material: 'roof', tris: tri(7) },
      { name: '00009', material: 'PM3', tris: tri(7) },
    ];
    expect(planExternalCut(parts, 3, CUT_HEIGHT).roofParts).toEqual(['roof（roof）']);
  });
});

describe('ExternalController: 表示だけを切る（影は落とす）', () => {
  it('setCut で 3DS の全マテリアルに切る面（下を残す）を付け、clipShadows は false。ガラスの指定で作り直しても付いたまま。null で外す', async () => {
    const { v, ctrl } = await load(twoStoryTds());
    ctrl.setCut(v, 4.75);
    const mats = () => {
      const out: THREE.Material[] = [];
      ctrl.placed.pivot.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) out.push(...(Array.isArray(m.material) ? m.material : [m.material]));
      });
      return out;
    };
    expect(mats().length).toBeGreaterThan(3);
    for (const m of mats()) {
      expect(m.clippingPlanes?.length).toBe(1);
      expect(m.clipShadows).toBe(false);
      const pl = m.clippingPlanes![0];
      // 下（4.0 m）は残す = 正、上（5.0 m）は外す = 負
      expect(pl.distanceToPoint(new THREE.Vector3(0, 4.0, 0))).toBeGreaterThan(0);
      expect(pl.distanceToPoint(new THREE.Vector3(0, 5.0, 0))).toBeLessThan(0);
    }
    expect((v.renderer as unknown as { localClippingEnabled: boolean }).localClippingEnabled).toBe(true);
    // ガラスの手での指定 → マテリアルが作り直される（refreshGlass → sync）。切る面は付け直される
    ctrl.setGlassOverride(v, '00005｜PM2', 'glass');
    for (const m of mats()) expect(m.clippingPlanes?.length).toBe(1);
    ctrl.setCut(v, null);
    for (const m of mats()) expect(m.clippingPlanes ?? []).toEqual([]);
  });
});

describe('日だまりへ（findSunPatch）: 3DS の床の高さで探す', () => {
  it('3DS の床が無い所（sampleY が NaN = 3DS と図面の部屋がずれた所）は日だまりに数えない。床の高さは sampleY の値', () => {
    // 遮る物は遠くの小さな三角形 1 枚だけ（どこにも影を落とさない）
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([500, 0, 500, 501, 0, 500, 500, 1, 500], 3))));
    const occ = buildOccluderFrom([g]);
    const room = { id: 'r', name: 'LDK', type: 'ldk', polygon: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] };
    const floors = [{ level: 1, elevation: 500, height: 2900, rooms: [room], walls: [], openings: [] }] as unknown as Floor[];
    const sun = new THREE.Vector3(0, 1, 1).normalize();
    // 東半分（x ≥ 2 m）にだけ 3DS の床がある。床の上面は 0.8 m
    const p = findSunPatch(floors, occ, sun, null, 0.25, (x) => (x >= 2 ? 0.8 + 0.03 : NaN))!;
    expect(p).not.toBeNull();
    expect(p.area).toBeCloseTo(8, 0);
    expect(p.points.every((q) => q.x >= 2)).toBe(true);
    expect(p.center.y).toBeCloseTo(0.8, 1);
    // sampleY を渡さなければ、図面の床の高さで部屋全体
    expect(findSunPatch(floors, occ, sun)!.area).toBeCloseTo(16, 0);
  });
});
