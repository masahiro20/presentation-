// 想定の街並み（見た目だけ）: 解析の結果が 1 値も変わらないこと・決まった種・敷地に入らない・推測の影を敷地へ届かせない・街の決まり
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStudyOccluder, clearStudyOccluderCache, disposeStudyOccluder, groundSunHoursStudy, isShadedStudy } from '../src/sunstudy/analysis';
import { rebuildEnvironment } from '../src/sunstudy/environment';
import type { StudyScene } from '../src/sunstudy/scene';
import { study } from '../src/sunstudy/state';
import { attachTown, dropTown, mergedCaster, suspendTown, syncTown, townInput, townShown } from '../src/sunstudy/townLook';
import type { Neighbor } from '../src/sunstudy/types';
import { frameFromLocal } from '../src/sunstudy/types';
import { drawTown } from '../src/town/draw';
import { inRing } from '../src/town/geom';
import { rankWidth, roadsFromTile } from '../src/town/gsiRoads';
import { balancePhoto, findTrees, readPhoto, roofTone, readRoofKind } from '../src/town/photoRead';
import { planTown, type TownPlan } from '../src/town/plan';
import { buildRoadField, roadDist } from '../src/town/roadField';
import { shadowHitsGuard, siteGuard } from '../src/town/shade';
import { crossesSite } from '../src/town/street';
import type { EN, Photo, TownBuilding, TownInput } from '../src/town/types';

const rect = (e: number, n: number, w: number, d: number): EN[] => [
  { e, n },
  { e: e + w, n },
  { e: e + w, n: n + d },
  { e, n: n + d },
];
const SITE = rect(-7, 4, 14, 16);
const HOUSE = rect(-4, 9, 8, 7);
const FRAME = { lat: 35.6, lon: 139.6, address: 'テスト', groundElev: 10 };

/** 南北に家が並ぶ、幅 5 m の東西の道と、幅 12 m の南北の道 */
function street(): { rings: { id: string; ring: EN[] }[]; roads: TownInput['roads']; edges: EN[][] } {
  const rings: { id: string; ring: EN[] }[] = [];
  for (let i = -5; i <= 5; i++) {
    if (i !== 0) rings.push({ id: `n${i}`, ring: rect(i * 14 - 4.5, 9, 9, 7.5) });
    if (i !== 4) rings.push({ id: `s${i}`, ring: rect(i * 14 - 4.5, -14.5, 9, 7) });
  }
  return {
    rings,
    roads: [
      { pts: [{ e: -90, n: 0 }, { e: 56, n: 0 }], width: 4.5 },
      { pts: [{ e: 56, n: 0 }, { e: 90, n: 0 }], width: 4.5 },
      { pts: [{ e: 56, n: -90 }, { e: 56, n: 0 }], width: 8 },
      { pts: [{ e: 56, n: 0 }, { e: 56, n: 90 }], width: 8 },
    ],
    edges: [
      [{ e: -90, n: 2.5 }, { e: 50, n: 2.5 }, { e: 50, n: 90 }],
      [{ e: -90, n: -2.5 }, { e: 50, n: -2.5 }, { e: 50, n: -90 }],
      [{ e: 90, n: 2.5 }, { e: 62, n: 2.5 }, { e: 62, n: 90 }],
      [{ e: 90, n: -2.5 }, { e: 62, n: -2.5 }, { e: 62, n: -90 }],
    ],
  };
}
function photo(paint?: (e: number, n: number) => [number, number, number]): Photo {
  const w = 400;
  const data = new Uint8ClampedArray(w * w * 4);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const c = paint?.((x + 0.5) / 2 - 100, 100 - (y + 0.5) / 2) ?? [150, 145, 135];
      data.set([...c, 255], (y * w + x) * 4);
    }
  return { data, width: w, height: w, west: -100, east: 100, south: -100, north: 100 };
}
function input(over: Partial<TownInput> = {}): TownInput {
  const s = street();
  const buildings = s.rings.map((r): TownBuilding => ({ ...r, baseY: 0, bottomY: -0.3, height: 7.5, eave: 5.8, ridge: 7.5, storeys: 2, usage: '住宅' }));
  return { radius: 90, buildings, roads: s.roads, edges: s.edges, photo: photo(), site: SITE, house: HOUSE, groundY: () => 0, ...over };
}
let shared: TownPlan | null = null;
const plan = () => (shared ??= planTown(input()));

function fakeScene(): StudyScene {
  const names = ['terrain', 'neighbors', 'building', 'town', 'site', 'sunpath', 'overlay', 'markers', 'align', 'select'];
  const groups = Object.fromEntries(names.map((n) => [n, new THREE.Group()]));
  return { groups, userData: {}, sunDir: new THREE.Vector3(0.3, 0.6, 0.7).normalize(), invalidate: () => {} } as unknown as StudyScene;
}

afterEach(() => clearStudyOccluderCache());

describe('解析は、想定の街並みを入れても切っても変わらない', () => {
  const setup = () => {
    study.frame = { ...FRAME };
    study.neighbors = street().rings.map((r): Neighbor => ({ ...r, height: 7.5, source: 'gsi', heightKind: 'estimated' }));
    study.sitePolygon = SITE.map((p) => frameFromLocal(FRAME, p.e, p.n));
    study.show.town = true;
    const scene = fakeScene();
    const b = new THREE.Mesh(new THREE.BoxGeometry(8, 7, 7).translate(0, 3.5, -12.5), new THREE.MeshStandardMaterial());
    scene.groups.building.add(b);
    rebuildEnvironment(scene, HOUSE);
    return scene;
  };
  const measure = (scene: StudyScene) => {
    clearStudyOccluderCache();
    const occ = buildStudyOccluder(scene, { building: true, neighbors: true, terrain: true });
    const box = new THREE.Box3().setFromObject(scene.groups.neighbors);
    const hits: number[] = [];
    // 光線の当たり方そのもの（時刻・向きを総当たり）
    const dirs = [[0.8, 0.3, 0.5], [0.2, 0.5, 0.84], [-0.7, 0.2, 0.6], [0.05, 0.9, 0.4]].map((v) => new THREE.Vector3(...(v as [number, number, number])).normalize());
    for (let x = -30; x <= 30; x += 2.5) for (let z = -30; z <= 20; z += 2.5) for (const d of dirs) hits.push(isShadedStudy(occ, new THREE.Vector3(x, 0.05, z), d) ? 1 : 0);
    const n = occ.mesh.geometry.getAttribute('position').count;
    disposeStudyOccluder(occ);
    return { hits, n, box: [...box.min.toArray(), ...box.max.toArray()] };
  };
  it('影の当たり・三角形の数・形の範囲が、入・切・無しで完全に同じ', () => {
    const scene = setup();
    const before = measure(scene);
    expect(before.hits.reduce((a, b) => a + b, 0)).toBeGreaterThan(100);
    const s = street();
    const inp = townInput(scene, { neighbors: study.neighbors, site: SITE, house: HOUSE, groundY: () => 0 }, { roads: s.roads, edges: s.edges }, photo());
    attachTown(scene, planTown(inp), inp);
    expect(townShown(scene)).toBe(true);
    expect(scene.groups.town.children.length).toBeGreaterThan(1);
    expect(measure(scene)).toEqual(before);
    study.show.town = false;
    syncTown(scene);
    expect(townShown(scene)).toBe(false);
    expect(measure(scene)).toEqual(before);
    study.show.town = true;
    syncTown(scene);
    dropTown(scene);
    expect(scene.groups.town.children.length).toBe(0);
    expect(measure(scene)).toEqual(before);
  });
  it('街並みの面は、うっかり解析に渡しても除かれる印が付いている', () => {
    const { group } = drawTown(plan(), input());
    group.traverse((o) => {
      if (o === group) return;
      expect(o.userData.noShadow, o.name).toBe(true);
      expect(o.userData.overlay, o.name).toBe(true);
    });
  });
  it('切る・実写 3D を出すと元の材料に戻り、入れ直すとまた替わる。画面の影は元の形と同じ三角形から落ちる', () => {
    const scene = setup();
    const nb: THREE.Mesh[] = [];
    scene.groups.neighbors.traverse((o) => (o as THREE.Mesh).isMesh && nb.push(o as THREE.Mesh));
    const mats = nb.map((m) => m.material);
    const inp = townInput(scene, { neighbors: study.neighbors, site: SITE, house: HOUSE, groundY: () => 0 }, { roads: [], edges: [] }, null);
    attachTown(scene, planTown(inp), inp);
    expect(nb.every((m) => !(m.material as THREE.Material).visible && !m.castShadow)).toBe(true);
    suspendTown(scene, true);
    expect(nb.map((m) => m.material)).toEqual(mats);
    expect(nb.every((m) => m.castShadow)).toBe(true);
    suspendTown(scene, false);
    expect(nb.every((m) => !m.castShadow)).toBe(true);
    const c = mergedCaster(nb);
    const tri = nb.reduce((a, m) => a + (m.geometry.index?.count ?? m.geometry.getAttribute('position').count), 0);
    expect(c.geometry.getAttribute('position').count).toBe(tri);
    expect(new THREE.Box3().setFromObject(c).equals(new THREE.Box3().setFromObject(scene.groups.neighbors))).toBe(true);
    dropTown(scene);
    expect(nb.map((m) => m.material)).toEqual(mats);
  });
  it('地面の日照時間の格子も、入・切で 1 値も変わらない', async () => {
    const scene = setup();
    const run = async () => {
      clearStudyOccluderCache();
      const g = await groundSunHoursStudy(scene, { lat: FRAME.lat, lon: FRAME.lon, year: 2026, month: 12, day: 22 } as Parameters<typeof groundSunHoursStudy>[1], { center: new THREE.Vector3(0, 0, 0), half: 16, cell: 2, stepMin: 30, groundY: () => 0 });
      return Array.from(g.values);
    };
    const a = await run();
    const s = street();
    const inp = townInput(scene, { neighbors: study.neighbors, site: SITE, house: HOUSE, groundY: () => 0 }, { roads: s.roads, edges: s.edges }, photo());
    attachTown(scene, planTown(inp), inp);
    const b = await run();
    expect(new Set(a).size).toBeGreaterThan(3);
    expect(b).toEqual(a);
  });
});

describe('割り付けの決まり', () => {
  it('同じ入力からは、いつも同じ街（鍵を種にする）', () => {
    const strip = (p: TownPlan) => JSON.stringify({ h: p.houses, s: p.street, t: p.trees, m: p.summary });
    expect(strip(planTown(input()))).toBe(strip(plan()));
  });
  it('敷地と計画の家の中・真上には何も置かない（塀・車・電柱・電線・木・低木）', () => {
    const p = plan();
    const bad = (q: EN) => inRing(q, SITE) || inRing(q, HOUSE);
    expect(p.street.boxes.length).toBeGreaterThan(50);
    for (const b of p.street.boxes) for (const s of [-0.5, 0, 0.5]) expect(bad({ e: b.c.e + b.u.e * b.lx * s, n: b.c.n + b.u.n * b.lx * s }), b.part).toBe(false);
    for (const x of [...p.street.cars.map((c) => c.c), ...p.street.poles.map((c) => c.p), ...p.trees, ...p.street.shrubs]) expect(bad(x)).toBe(false);
    for (const w of p.street.wires) expect(crossesSite({ site: SITE, house: HOUSE }, { e: w.a[0], n: w.a[2] }, { e: w.b[0], n: w.b[2] }, 0)).toBe(false);
  });
  it('（決まりを切ると、敷地に物が入る = 上の点検が効いている）', () => {
    const g = globalThis as { __NO_townSite?: boolean };
    g.__NO_townSite = true;
    try {
      const p = planTown(input({ site: rect(-60, 3, 120, 25), house: null }));
      const S = rect(-60, 3, 120, 25);
      expect(p.street.boxes.some((b) => inRing(b.c, S))).toBe(true);
    } finally {
      delete g.__NO_townSite;
    }
    const q = planTown(input({ site: rect(-60, 3, 120, 25), house: null }));
    expect(q.street.boxes.some((b) => inRing(b.c, rect(-60, 3, 120, 25)))).toBe(false);
  });
  it('塀・門柱・駐車場は道路に出ない。電柱は道の端の片側に、およそ 30 m おき', () => {
    const p = plan();
    for (const b of p.street.boxes) if (/fence|gate/.test(b.part)) expect(roadDist(p.field!, b.c), b.part).toBeLessThanOrEqual(0.05);
    const row = p.street.poles.filter((q) => Math.abs(q.p.n) < 4 && q.p.e < 48).sort((a, b) => a.p.e - b.p.e);
    expect(row.length).toBeGreaterThanOrEqual(3);
    expect(new Set(row.map((q) => Math.sign(q.p.n))).size).toBe(1);
    for (let i = 1; i < row.length; i++) {
      const d = row[i].p.e - row[i - 1].p.e;
      expect(d).toBeGreaterThan(18);
      expect(d).toBeLessThan(70);
    }
  });
  it('細い道に中央線を引かない。広い道には引く', () => {
    const along = (m: { a: EN; b: EN }) => Math.abs(m.a.n) < 2.4 && Math.abs(m.b.n - m.a.n) < 0.2 && Math.abs(m.b.e - m.a.e) > 1 && m.a.e < 48;
    expect(plan().street.marks.filter(along).length).toBe(0);
    expect(plan().street.marks.filter((m) => Math.abs(m.a.e - 56) < 1 && Math.abs(m.b.n - m.a.n) > 2).length).toBeGreaterThan(3);
  });
  it('屋根の棟は、影の計算の形の最高点と同じ高さ。壁はその軒まで', () => {
    for (const h of plan().houses) {
      expect(Math.max(...h.roofs.map((r) => r.ridgeY))).toBeCloseTo(7.5, 1);
      expect(h.wallTopY).toBeLessThan(7.5);
    }
  });
  it('部品には出どころがある: 輪郭・高さ = 実測、屋根の色 = 写真、窓・塀 = 推測', () => {
    const p = plan();
    for (const h of p.houses) {
      expect(h.prov).toMatchObject({ outline: 'measured', height: 'measured', openings: 'assumed' });
      for (const b of h.boxes) expect(b.prov).toBe('assumed');
    }
    for (const b of p.street.boxes) expect(b.prov).toBe('assumed');
    expect(p.summary.roofColorFromPhoto).toBeGreaterThan(0);
    expect(planTown(input({ photo: null })).summary.roofColorFromPhoto).toBe(0);
  });
  it('道の線・写真・敷地が無くても作れる。軽い版は部品が減る', () => {
    const bare = planTown(input({ roads: [], edges: [], photo: null, site: null, house: null }));
    expect(bare.houses.length).toBe(input().buildings.length);
    expect(drawTown(bare, input({ photo: null })).ground).toBeNull();
    const light = drawTown(planTown(input({ light: true })), input({ light: true })).stats;
    const full = drawTown(plan(), input()).stats;
    expect(light.triangles).toBeLessThan(full.triangles * 0.85);
  });
  it('描画のまとまりは、建物の数が増えても増えない（素材の数だけ）', () => {
    const a = drawTown(plan(), input()).stats.meshes;
    expect(a).toBeLessThanOrEqual(22);
  });
  it('場所だけの建物（利用者の置いた隣家）は描かない', () => {
    const i = input();
    const s = drawTown(planTown({ ...i, buildings: i.buildings.map((b) => ({ ...b, skip: true })) }), i);
    expect(s.group.children.find((o) => o.name === 'town-walls')).toBeTruthy();
    expect(((s.group.children.find((o) => o.name === 'town-walls') as THREE.Mesh).geometry.getAttribute('position')).count).toBe(0);
  });
});

describe('推測の物の影', () => {
  it('敷地と計画の家へ届く影の筋だけを捨てる', () => {
    const t = drawTown(plan(), input());
    t.setGuard([...SITE, ...HOUSE], 8, () => 0);
    t.guard.uSun.value.set(0, 0.6, 0.8).normalize(); // 南から
    // 敷地の南（z > 0）の高い所 → 影は北の敷地へ
    expect(shadowHitsGuard(t.guard, new THREE.Vector3(0, 9, 4))).toBe(true);
    // 敷地の北の物 → 影は北へ逃げる
    expect(shadowHitsGuard(t.guard, new THREE.Vector3(0, 5, -26))).toBe(false);
    // 横に離れた物
    expect(shadowHitsGuard(t.guard, new THREE.Vector3(30, 9, 4))).toBe(false);
    expect(shadowHitsGuard(siteGuard(), new THREE.Vector3(0, 9, 4))).toBe(false);
    // 影を落とす推測の部品は、すべてこの決まりの付いた影の材料を使う
    for (const o of t.group.children as THREE.Mesh[]) if (o.castShadow) expect(o.customDepthMaterial?.customProgramCacheKey(), o.name).toBe('town-guard-1');
  });
  it('敷地の上のどの点から太陽を見ても、間にある推測の部品は影を落とさない側に入る', () => {
    const t = drawTown(plan(), input());
    t.setGuard([...SITE, ...HOUSE], 8, () => 0);
    for (const s of [[0.7, 0.25, 0.6], [-0.5, 0.4, 0.75], [0.1, 0.9, 0.4]]) {
      const d = new THREE.Vector3(...(s as [number, number, number])).normalize();
      t.guard.uSun.value.copy(d);
      for (const q of SITE) for (const k of [2, 8, 25]) expect(shadowHitsGuard(t.guard, new THREE.Vector3(q.e, 0, -q.n).addScaledVector(d, k))).toBe(true);
    }
  });
});

describe('写真と道の線の読み取り', () => {
  it('道路の端までの距離: 実測の縁の線から測り、交差点もつながる', () => {
    const s = street();
    const f = buildRoadField(s.roads, s.edges, 90, 0.25);
    expect(roadDist(f, { e: 0, n: 0 })).toBeCloseTo(2.5, 0);
    expect(roadDist(f, { e: 0, n: 5 })).toBeLessThan(-2);
    expect(roadDist(f, { e: 56, n: 0 })).toBeGreaterThan(2);
    const r = f.roads.find((x) => x.width > 9)!;
    expect(r.measured).toBe(true);
    expect(r.width).toBeCloseTo(12, 0);
  });
  it('屋根の面の明るさから、切妻の棟の向きを読む', () => {
    const r = { c: { e: 0, n: 0 }, u: { e: 1, n: 0 }, long: 12, short: 8 };
    const lit = readRoofKind(photo((e, n) => (Math.abs(e) < 6 && Math.abs(n) < 4 ? (n < 0 ? [190, 185, 180] : [95, 92, 90]) : [150, 145, 135])), r);
    expect(lit?.kind).toBe('gable');
    expect(lit?.ridgeLong).toBe(true);
    const side = readRoofKind(photo((e, n) => (Math.abs(e) < 6 && Math.abs(n) < 4 ? (e < 0 ? [190, 185, 180] : [95, 92, 90]) : [150, 145, 135])), r);
    expect(side?.kind).toBe('gable');
    expect(side?.ridgeLong).toBe(false);
  });
  it('写真の濃い緑のかたまりを木に、建物の跡・影は地面の色で埋める', () => {
    const p = photo((e, n) => (Math.hypot(e - 20, n - 20) < 3 ? [45, 72, 38] : e > -20 && e < -8 && n > 20 && n < 30 ? [240, 30, 30] : [150, 145, 135]));
    const r = readPhoto(p, [rect(-20, 20, 12, 10)]);
    const t = findTrees(p, r, () => true);
    expect(t.length).toBeGreaterThan(0);
    expect(Math.hypot(t[0].e - 20, t[0].n - 20)).toBeLessThan(3);
    const k = (Math.round((100 - 25) * 2) * 400 + Math.round((100 - 14) * 2)) * 3;
    expect(r.ground[k]).toBeLessThan(175);
    expect(r.ground[k + 1]).toBeGreaterThan(120);
  });
  it('写真の色かぶりを、道の舗装が灰色になるように直す。屋根のわずかな色みは灰色に寄せ、赤い屋根は赤いまま', () => {
    const p = photo((e, n) => (Math.abs(n) < 3 ? [160, 140, 165] : e > 10 && n > 10 ? [185, 90, 85] : [205, 190, 208]));
    const b = balancePhoto(p, [[{ e: -90, n: 0 }, { e: 90, n: 0 }]]);
    const k = (200 * 400 + 200) * 4;
    expect(Math.max(b.data[k], b.data[k + 1], b.data[k + 2]) - Math.min(b.data[k], b.data[k + 1], b.data[k + 2])).toBeLessThan(6);
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const gray = rgb(roofTone(b, rect(-40, 20, 10, 8))!);
    expect(Math.max(...gray) - Math.min(...gray)).toBeLessThan(10);
    const red = rgb(roofTone(b, rect(30, 30, 10, 8))!);
    expect(red[0]).toBeGreaterThan(red[1] * 1.4);
    // 道が無ければ写真はそのまま
    expect(balancePhoto(p, [])).toBe(p);
  });
  it('幅員区分だけを使う（線の太さの値は使わない）。徒歩道は舗装にしない', () => {
    expect(rankWidth({ vt_rnkwidth: '3m-5.5m未満', vt_width: 642 })).toBe(4.5);
    const line = (props: Record<string, string>) => ({ type: 2, props, rings: [[[0, 0], [4096, 4096]] as [number, number][]] });
    const l = { name: 'RdCL', extent: 4096, features: [line({ vt_rnkwidth: '5.5m-13m未満' }), line({ vt_rdctg: '徒歩道' })] };
    const d = roadsFromTile({ RdCL: l, RdEdg: { name: 'RdEdg', extent: 4096, features: [line({})] } }, 58190, 25806, 16, 35.6, 139.6, 1e7);
    expect(d.roads.length).toBe(1);
    expect(d.edges.length).toBe(1);
  });
});
