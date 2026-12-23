// 想定の街並みの光と地面: 影と日なたの差が決めた範囲に入ること・画面の影の向きと範囲が計算と同じこと・地面を写真から読む決まり
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { localDate, sunDirectionWorld, sunPosition } from '../src/sun/solar';
import { buildStudyOccluder, clearStudyOccluderCache, disposeStudyOccluder, isShadedStudy } from '../src/sunstudy/analysis';
import { rebuildEnvironment } from '../src/sunstudy/environment';
import type { StudyScene } from '../src/sunstudy/scene';
import { buildTerrainMesh, sampleHeight } from '../src/sunstudy/terrain';
import { fitShadowBox } from '../src/sunstudy/shadowFit';
import { study } from '../src/sunstudy/state';
import { attachTown, drawnGround, mergedCaster, shadowRegion, syncTown, townInput } from '../src/sunstudy/townLook';
import type { Neighbor } from '../src/sunstudy/types';
import { frameFromLocal } from '../src/sunstudy/types';
import { drawTown } from '../src/town/draw';
import { ringSigned } from '../src/town/geom';
import { lumRGB, skyIrradiance, splitAmbient, townLight, type RGB } from '../src/town/light';
import { findCrossings, GRASS, groundMap, inStalls, groundMarks, openDetail, findStalls, PAVE, SOIL, GRAVEL } from '../src/town/ground';
import { readPhoto } from '../src/town/photoRead';
import { planSteps, planTown } from '../src/town/plan';
import { buildRoadField, roadDist } from '../src/town/roadField';
import { makeSkyTexture } from '../src/scene/sky';
import type { EN, Photo, TownInput } from '../src/town/types';

const deg = Math.PI / 180;
const FRAME = { lat: 35.08, lon: 136.96, address: 'テスト', groundElev: 10 };
/** 春分の昼・冬至の朝・春分の夕・冬至の昼・夏至の昼・冬至の日の入り前 */
const TIMES: [number, number, number][] = [[3, 20, 12], [12, 22, 8.5], [3, 20, 16.75], [12, 22, 12], [6, 21, 12], [12, 22, 16]];
const sunAt = (t: [number, number, number]) => {
  const p = sunPosition(localDate(2026, t[0], t[1], t[2]), FRAME.lat, FRAME.lon);
  return { elev: p.elevation * deg, dir: sunDirectionWorld(p.azimuth, p.elevation, 0) };
};
const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

describe('画面の光: 影がひと目で読める', () => {
  it('太陽の高さ 7°〜78° のどこでも、地面の影は日なたの 0.2〜0.36 倍（線形）。朝夕でも薄まらない', () => {
    for (let e = 7; e <= 78; e += 1) {
      const L = townLight(e * deg);
      const direct = L.sun * Math.sin(e * deg) * lumRGB(L.sunColor);
      const a = lumRGB(L.ambient);
      const ratio = a / (a + direct);
      expect(ratio, `${e}°`).toBeGreaterThan(0.2);
      expect(ratio, `${e}°`).toBeLessThan(0.36);
      expect(ratio).toBeCloseTo(L.shade, 5);
    }
  });
  it('影の色は青黒くない（灰色の地面で、青が赤の 1.35 倍まで・画面の明るさ 45/255 以上）', () => {
    for (let e = 7; e <= 78; e += 3) {
      const L = townLight(e * deg);
      expect(L.ambient[2] / L.ambient[0]).toBeLessThan(1.35);
      expect(L.ambient[2] / L.ambient[0]).toBeGreaterThan(1);
      expect(srgb((lumRGB(L.ambient) * L.exposure * 0.25) / Math.PI) * 255, `${e}°`).toBeGreaterThan(45);
    }
  });
  it('日が低いほど、日なたはあたたかい色。高さに対してなめらかに変わる', () => {
    const w = (e: number) => townLight(e * deg).sunColor[2] / townLight(e * deg).sunColor[0];
    expect(w(10)).toBeLessThan(w(30));
    expect(w(30)).toBeLessThan(w(55));
    for (let e = 1; e < 78; e += 0.25) {
      const a = townLight(e * deg);
      const b = townLight((e + 0.25) * deg);
      for (const k of ['sun', 'exposure', 'shade'] as const) expect(Math.abs(a[k] - b[k]), `${k} ${e}°`).toBeLessThan(0.14);
    }
  });
  it('空の絵と半球の光に分けても、足し合わせは決めた間接光のまま。どちらも負にならない', () => {
    for (const t of TIMES) {
      const { elev, dir } = sunAt(t);
      const im = makeSkyTexture({ sunDir: dir, mode: dir.x > 0 ? 'morning' : 'evening', sunDisk: false, width: 128 }).image;
      const sky = skyIrradiance(im.data as Float32Array, im.width as number, im.height as number);
      const L = townLight(elev);
      const { env, hemi } = splitAmbient(L.ambient, sky);
      expect(env).toBeGreaterThan(0);
      hemi.forEach((h, i) => {
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h + env * sky[i]).toBeCloseTo((L.ambient as RGB)[i], 6);
      });
    }
  });
  it('日が沈んだら直射は 0', () => expect(townLight(-0.05).sun).toBe(0));
});

const rect = (e: number, n: number, w: number, d: number): EN[] => [{ e, n }, { e: e + w, n }, { e: e + w, n: n + d }, { e, n: n + d }];
const SITE = rect(-7, 4, 14, 16);
const HOUSE = rect(-4, 9, 8, 7);
function fakeScene(): StudyScene {
  const names = ['terrain', 'neighbors', 'building', 'town', 'site', 'sunpath', 'overlay', 'markers', 'align', 'select'];
  return { groups: Object.fromEntries(names.map((n) => [n, new THREE.Group()])), userData: {}, sunDir: new THREE.Vector3(0.3, 0.6, 0.7).normalize(), invalidate: () => {} } as unknown as StudyScene;
}
type Switch = '__NO_townLight' | '__NO_townShadowFit' | '__NO_townStalls';
const flags = globalThis as unknown as Record<Switch, boolean | undefined>;
afterEach(() => {
  clearStudyOccluderCache();
  for (const k of ['__NO_townLight', '__NO_townShadowFit', '__NO_townStalls'] as const) delete flags[k];
});
describe('決まりを切ると、直す前の困りごとが戻る', () => {
  it('光: 切ると、夕方の影は日なたの半分より明るく、読めない', () => {
    flags.__NO_townLight = true;
    expect(townLight(15 * deg).shade).toBeGreaterThan(0.6);
    delete flags.__NO_townLight;
    expect(townLight(15 * deg).shade).toBeLessThan(0.36);
  });
  it('影の範囲: 切ると、110 m より先の家に影が無い', () => {
    const r = { x: 0, z: 0, radius: 165, y0: 0, y1: 20 };
    expect(fitShadowBox({ x: 0.5, y: 0.5, z: 0.707 }, r).right).toBe(165);
    flags.__NO_townShadowFit = true;
    expect(fitShadowBox({ x: 0.5, y: 0.5, z: 0.707 }, r).right).toBe(110);
  });
  it('区画と横断歩道: 切ると出ない', () => {
    const inp: TownInput = { radius: 90, buildings: [], ...ROADS, photo: photo(lotPhoto), site: null, house: null, groundY: () => 0 };
    expect(planTown(inp).summary.stallsFromPhoto).toBeGreaterThan(4);
    flags.__NO_townStalls = true;
    const off = planTown(inp).summary;
    expect([off.stallsFromPhoto, off.crossingsFromPhoto]).toEqual([0, 0]);
  });
});

describe('画面の影は、計算した影と同じ所に落ちる', () => {
  const setup = () => {
    study.frame = { ...FRAME };
    const rings: { id: string; ring: EN[]; height: number }[] = [];
    for (let i = -9; i <= 9; i++) for (const [k, n] of [[0, 26], [1, -14.5], [2, 90], [3, -110]]) if (Math.abs(i * 15) < 140) rings.push({ id: `b${i}-${k}`, ring: rect(i * 15 - 4.5, n, 9, 8), height: 6 + ((i + 9 + k) % 5) * 3 });
    study.neighbors = rings.map((r): Neighbor => ({ ...r, source: 'gsi', heightKind: 'estimated' }));
    study.sitePolygon = SITE.map((p) => frameFromLocal(FRAME, p.e, p.n));
    study.show.town = true;
    const scene = fakeScene();
    scene.groups.building.add(new THREE.Mesh(new THREE.BoxGeometry(8, 7, 7).translate(0, 3.5, -12.5), new THREE.MeshStandardMaterial()));
    scene.groups.building.traverse((o) => (o.castShadow = true));
    rebuildEnvironment(scene, HOUSE);
    const inp = townInput(scene, { neighbors: study.neighbors, site: SITE, house: HOUSE, groundY: () => 0 }, { roads: [], edges: [] }, null);
    attachTown(scene, planTown(inp), inp);
    return scene;
  };
  it('影のカメラと同じ向き・範囲で、影を落とす実測の面へ光線を飛ばすと、地面の全部の点で計算と一致する', () => {
    const scene = setup();
    const caster = scene.groups.town.children.find((o) => o.name === 'town-measured-caster') as THREE.Mesh;
    expect(caster.castShadow).toBe(true);
    (caster.material as THREE.Material).side = THREE.DoubleSide;
    const occ = buildStudyOccluder(scene, { building: true, neighbors: true, terrain: true });
    // 画面で影を落とす実測の物（周辺をまとめた面・計画の家）。推測の物は別の決まり（tests/realTown.test.ts）
    const solid = new THREE.Mesh(mergedCaster([caster, ...(scene.groups.building.children as THREE.Mesh[])]).geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    let shaded = 0;
    for (const t of TIMES) {
      const { dir } = sunAt(t);
      const box = fitShadowBox(dir, shadowRegion(scene));
      const cam = new THREE.OrthographicCamera(box.left, box.right, box.top, box.bottom, box.near, box.far);
      cam.position.set(...box.position);
      cam.lookAt(new THREE.Vector3(...box.target));
      cam.updateMatrixWorld();
      const look = cam.getWorldDirection(new THREE.Vector3());
      expect(look.dot(dir)).toBeCloseTo(-1, 6);
      const v = new THREE.Vector3();
      const ray = new THREE.Raycaster();
      for (let x = -119.7; x <= 120; x += 9.7)
        for (let z = -119.6; z <= 120; z += 9.3) {
          if (Math.hypot(x, z) > 160) continue;
          const p = new THREE.Vector3(x, 0.05, z);
          v.copy(p).project(cam);
          expect(Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z))).toBeLessThan(1);
          // 影の地図と同じ: 光源の面から、その点までの間に面があれば影
          const w = new THREE.Vector3(v.x, v.y, -1).unproject(cam);
          ray.set(w, look);
          ray.far = w.distanceTo(p) - 1e-3;
          const screen = ray.intersectObject(solid).length > 0;
          const calc = isShadedStudy(occ, p, dir);
          expect(screen, `${t} (${x}, ${z})`).toBe(calc);
          if (calc) shaded++;
        }
    }
    expect(shaded).toBeGreaterThan(300);
    disposeStudyOccluder(occ);
  });
  it('影の範囲は、周辺建物のいちばん遠い所・高い所まで入る。日が低くても縁の細かさは落ちない', () => {
    const scene = setup();
    const r = shadowRegion(scene);
    const box = new THREE.Box3().setFromObject(scene.groups.neighbors);
    const corners = [box.min.x, box.max.x].flatMap((x) => [box.min.y, box.max.y].flatMap((y) => [box.min.z, box.max.z].map((z) => new THREE.Vector3(x, y, z)))).filter((c) => Math.hypot(c.x, c.z) < r.radius);
    for (const t of TIMES) {
      const { dir } = sunAt(t);
      const b = fitShadowBox(dir, r);
      const cam = new THREE.OrthographicCamera(b.left, b.right, b.top, b.bottom, b.near, b.far);
      cam.position.set(...b.position);
      cam.lookAt(new THREE.Vector3(...b.target));
      cam.updateMatrixWorld();
      for (const c of corners) {
        c.clone().project(cam).toArray().forEach((q) => expect(Math.abs(q)).toBeLessThanOrEqual(1));
      }
      // 地面の上での 1 画素（4096 の地図）
      expect((b.right - b.left) / 4096).toBeLessThan(0.1);
      expect((b.top - b.bottom) / 4096 / dir.y).toBeLessThan(0.16);
    }
  });
  it('電柱・電線だけを外せる。影の計算の形には触らない', () => {
    const scene = setup();
    const g = new THREE.LineSegments();
    g.name = 'town-wires';
    scene.groups.town.add(g);
    study.show.wires = false;
    syncTown(scene);
    expect(g.visible).toBe(false);
    expect(scene.groups.town.getObjectByName('town-walls')!.visible).toBe(true);
    study.show.wires = true;
    syncTown(scene);
    expect(g.visible).toBe(true);
  });
});

// ---- 地面 ----
const ROADS: Pick<TownInput, 'roads' | 'edges'> = {
  roads: [
    { pts: [{ e: -90, n: 0 }, { e: 0, n: 0 }], width: 8 },
    { pts: [{ e: 0, n: 0 }, { e: 90, n: 0 }], width: 8 },
    { pts: [{ e: 0, n: -90 }, { e: 0, n: 0 }], width: 8 },
  ],
  edges: [
    [{ e: -90, n: 4 }, { e: 90, n: 4 }],
    [{ e: -90, n: -4 }, { e: -4, n: -4 }, { e: -4, n: -90 }],
    [{ e: 90, n: -4 }, { e: 4, n: -4 }, { e: 4, n: -90 }],
  ],
};
/** 1 画素 0.5 m の写真。白線のように 1 画素より細い物は、面積の割合で薄まる */
function photo(paint: (e: number, n: number) => [number, number, number]): Photo {
  const w = 400;
  const data = new Uint8ClampedArray(w * w * 4);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const s = [0, 0, 0];
      for (const a of [0.1, 0.3, 0.5, 0.7, 0.9]) for (const b of [0.25, 0.75]) paint((x + a) / 2 - 100, 100 - (y + b) / 2).forEach((v, i) => (s[i] += v / 10));
      const noise = ((x * 7919 + y * 104729) % 13) - 6;
      data.set([s[0] + noise, s[1] + noise, s[2] + noise, 255], (y * w + x) * 4);
    }
  return { data, width: w, height: w, west: -100, east: 100, south: -100, north: 100 };
}
const ASPHALT: [number, number, number] = [128, 128, 127];
/** 駐車場: 南向きに 8 台。2.5 m おきの白線、奥行 5 m */
const LOT = { e: 20, n: 20, w: 20, d: 5 };
const lotPhoto = (e: number, n: number): [number, number, number] => {
  if (e >= LOT.e - 0.08 && e <= LOT.e + LOT.w + 0.08 && n >= LOT.n && n <= LOT.n + LOT.d) {
    const t = (((e - LOT.e + 1.25) % 2.5) + 2.5) % 2.5;
    if (Math.abs(t - 1.25) < 0.08) return [240, 240, 238];
  }
  // 赤い車 1 台ぶんの跡（区画の外）と、土の空き地
  if (e > 60 && e < 62 && n > 20 && n < 25) return [190, 40, 45];
  if (e > -70 && e < -35 && n > 20 && n < 50) return [176, 156, 128];
  if (e > -70 && e < -35 && n < -30 && n > -60) return [92, 126, 70];
  // 横断歩道: 交差点の西の腕 (−10..−6.5)。0.45 m おきの縞は写真では明るい帯に見える
  if (e > -10 && e < -6.5 && Math.abs(n) < 3.6) return Math.floor((n + 50) / 0.45) % 2 ? [235, 235, 232] : ASPHALT;
  return ASPHALT;
};

describe('地面: 写真の色むらを貼らず、読み取った物を描き直す', () => {
  const p = photo(lotPhoto);
  const field = buildRoadField(ROADS.roads, ROADS.edges, 90, 0.36);
  it('駐車場の白線の並びから、区画の向き・幅・台数を読む。線の無い舗装・土からは作らない', () => {
    const rows = findStalls(p, openDetail(p, field, [], 90), field, [], null, 80);
    expect(rows.length).toBe(1);
    const r = rows[0];
    expect(Math.abs(r.u.e)).toBeGreaterThan(0.99);
    expect(r.width).toBeGreaterThan(2.4);
    expect(r.width).toBeLessThan(2.6);
    expect(r.count).toBeGreaterThanOrEqual(6);
    expect(r.count).toBeLessThanOrEqual(9);
    // 線の位置（2.5 m おき）と奥行
    const x = r.u.e > 0 ? r.o.e : r.o.e - r.count * r.width;
    const off = (((x - LOT.e) % 2.5) + 2.5) % 2.5;
    expect(Math.min(off, 2.5 - off)).toBeLessThan(0.4);
    expect(Math.abs(r.o.n + (r.v.n * r.depth) / 2 - 22.5)).toBeLessThan(1.3);
  });
  it('植え込み・畑の土・青い屋根・濃い日陰の、同じ間隔の縞は区画にしない', () => {
    // 白線と同じ並び（2.5 m おき）を、舗装でない地面に描く
    const on = (g: [number, number, number], line: [number, number, number]) =>
      photo((e, n) => {
        const w = lotPhoto(e, n);
        if (e < 14 || e > 46 || n < 14 || n > 31) return ASPHALT;
        return w[0] > 230 ? line : g;
      });
    const count = (q: Photo) => findStalls(q, openDetail(q, field, [], 90), field, [], null, 80).reduce((a, r) => a + r.count, 0);
    expect(count(on(ASPHALT, [240, 240, 238]))).toBeGreaterThan(5);
    const other: Record<string, Photo> = { 植え込み: on([70, 98, 62], [120, 150, 105]), 畑の土: on([122, 102, 84], [170, 148, 122]), 青い屋根: on([80, 128, 150], [150, 200, 215]), 日陰: on([38, 46, 58], [66, 74, 84]) };
    for (const [k, q] of Object.entries(other)) expect(count(q), k).toBe(0);
    // 決まりを切ると、縞だけで区画と読み違える
    (globalThis as { __NO_townPaved?: boolean }).__NO_townPaved = true;
    expect(Math.max(...Object.values(other).map(count))).toBeGreaterThan(3);
    delete (globalThis as { __NO_townPaved?: boolean }).__NO_townPaved;
  });
  it('区画は計画の敷地に入らない', () => {
    const site = rect(28, 18, 12, 9);
    const rows = findStalls(p, openDetail(p, field, [], 90), field, [], site, 80);
    for (const r of rows) for (let i = 0; i < r.count; i++) expect(ringSigned({ e: r.o.e + r.u.e * (i + 0.5) * r.width + r.v.e * 2.4, n: r.o.n + r.u.n * (i + 0.5) * r.width + r.v.n * 2.4 }, site)).toBeGreaterThan(1);
  });
  it('横断歩道は、写真で道幅いっぱいの明るい帯がある腕だけ。停止線はその手前の左の車線', () => {
    const cr = findCrossings(p, field, 90);
    expect(cr.length).toBe(1);
    expect(Math.abs(cr[0].c.e + 8.25)).toBeLessThan(0.8);
    expect(cr[0].left + cr[0].right).toBeCloseTo(8, 0);
    const marks = groundMarks([], cr);
    const stop = marks.filter((m) => Math.abs(m.b.e - m.a.e) < 0.1);
    expect(stop.length).toBe(1);
    // 西から東へ向かう車は、左 = 北の車線
    expect(stop[0].a.e).toBeLessThan(-10);
    expect(stop[0].b.n).toBeGreaterThan(2);
    for (const m of marks) for (const q of [m.a, m.b]) expect(roadDist(field, q)).toBeGreaterThan(0);
  });
  it('地面の色は決めた 5 種類だけ: 赤い車の跡・紫のにじみは残らず、土と草は残る', () => {
    const map = groundMap(p, readPhoto(p, []), [], [], 90);
    const at = (e: number, n: number) => {
      const k = Math.floor((n + map.half) / map.cell) * map.n + Math.floor((e + map.half) / map.cell);
      return { kind: map.kind[k], rgb: [...map.rgba.slice(k * 4, k * 4 + 3)] };
    };
    expect(at(61, 22).kind).toBe(PAVE);
    expect([SOIL, GRAVEL]).toContain(at(-52, 35).kind);
    expect(at(-52, -45).kind).toBe(GRASS);
    for (let k = 0; k < map.kind.length; k++) {
      const [r, g, b] = map.rgba.slice(k * 4, k * 4 + 3);
      expect(Math.max(r, b) - g).toBeLessThanOrEqual(21);
      expect(b).toBeLessThanOrEqual(Math.max(r, g));
    }
  });
  it('街並み全体に入れても、区画の上に想定の塀・植え込みは無い。割り付けは毎回同じ', () => {
    const buildings = [rect(20, 28, 9, 7), rect(32, 28, 9, 7), rect(20, 8, 9, 6)].map((ring, i) => ({ id: `h${i}`, ring, baseY: 0, bottomY: -0.3, height: 7, storeys: 2, usage: '住宅' }));
    const inp: TownInput = { radius: 90, buildings, ...ROADS, photo: p, site: null, house: null, groundY: () => 0 };
    const a = planTown(inp);
    expect(a.summary.stallsFromPhoto).toBeGreaterThan(4);
    for (const b of [...a.street.boxes.map((x) => x.c), ...a.street.shrubs, ...a.street.cars.map((c) => c.c)]) expect(inStalls(a.ground!.rows, b)).toBe(false);
    expect(JSON.stringify(planTown(inp).ground!.rows)).toBe(JSON.stringify(a.ground!.rows));
    // 段に分けて間を空けて進めても、続けて作ったものと同じ（画面を固めないための分け方で、中身は変わらない）
    const g = planSteps(inp);
    let steps = 0;
    let r = g.next();
    for (; !r.done; r = g.next()) steps++;
    expect(steps).toBeGreaterThan(20);
    expect(JSON.stringify([r.value.ground, r.value.street.boxes, r.value.trees, r.value.summary])).toBe(JSON.stringify([a.ground, a.street.boxes, a.trees, a.summary]));
    // 描画のまとまりは増えない
    expect(drawTown(a, inp).stats.meshes).toBeLessThanOrEqual(22);
  });
});

describe('地面に沿わせる物の高さ', () => {
  it('敷物・あぜ・白線は、画面に見えている地形の面の高さに置く（土手の裾で一部だけ突き出さない）', () => {
    // 5 m おきの標高。まん中に 2 m の土手
    const nx = 40;
    const values = new Float32Array(nx * nx);
    for (let j = 0; j < nx; j++) for (let i = 0; i < nx; i++) values[j * nx + i] = 10 + (i + j > 42 ? 2 : 0);
    const grid = { west: -100, east: 100, south: -100, north: 100, nx, ny: nx, values, source: 'dem5a', resolution: 5 } as unknown as Parameters<typeof buildTerrainMesh>[0];
    const mesh = buildTerrainMesh(grid, 10);
    const smooth = (e: number, n: number) => sampleHeight(grid, e, n) - 10;
    const g = drawnGround(mesh, smooth);
    const ray = new THREE.Raycaster();
    const gap = (f: typeof g) => {
      let m = 0;
      for (let k = 0; k < 600; k++) {
        const e = ((k * 37.13) % 190) - 95;
        const n = ((k * 71.77) % 190) - 95;
        ray.set(new THREE.Vector3(e, 100, -n), new THREE.Vector3(0, -1, 0));
        m = Math.max(m, Math.abs(ray.intersectObject(mesh)[0].point.y - f(e, n)));
      }
      return m;
    };
    expect(gap(g)).toBeLessThan(0.001);
    expect(gap(smooth)).toBeGreaterThan(0.1);
    // 網の外・地形なしは、もとの高さのまま
    expect(drawnGround(undefined, () => 3)(0, 0)).toBe(3);
    expect(drawnGround(mesh, () => 7)(500, 0)).toBe(7);
  });
});
