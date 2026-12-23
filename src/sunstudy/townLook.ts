/**
 * 想定の街並み（src/town）を日照の画面につなぐ所。
 *
 * 決まり: 解析（日照時間・日影図）が読む groups.terrain / neighbors / building の形には触らない。
 *  - 街並みの部品は groups.town にだけ入れる（解析は groups.town を読まない。部品にも noShadow・overlay の印を付ける）
 *  - 周辺建物の実測の箱は、材料だけを「描かない」に替え、画面の影は同じ形をまとめた 1 つの面から落とす（影の形は今までと同じ）
 *  - 切る・実写 3D を出す・周辺を作り直すときは、元の材料に戻す
 */
import * as THREE from 'three';
import { fetchRoadData, type RoadData } from '../town/gsiRoads';
import { drawSteps, drawTown, farGround, type TownScene } from '../town/draw';
import { planSteps, type TownPlan } from '../town/plan';
import type { EN, Photo, TownBuilding, TownInput, TownRoofKind } from '../town/types';
import type { StudyScene } from './scene';
import { clearGroup } from './scene';
import type { ShadowRegion } from './shadowFit';
import { study } from './state';
import type { Neighbor } from './types';

/** 街並みを作る範囲 (m)。周辺建物 150 m・地形 160 m の範囲に合わせる（広げない） */
export const TOWN_RADIUS = 160;
/** 画面と資料に出す注記 */
export const TOWN_NOTE = '想定の街並み: 道路の位置と建物の大きさは公開データ、屋根と地面の色・駐車場の区画・横断歩道は航空写真から。窓・外壁・塀・車・電柱・植栽は想定で、影の計算には入れていません';

interface TownState {
  town: TownScene | null;
  saved: Map<THREE.Mesh, { mat: THREE.Material | THREE.Material[]; cast: boolean }>;
  hidden: THREE.MeshBasicMaterial;
  suspended: boolean;
  run: number;
  timer: ReturnType<typeof setTimeout> | null;
  getInput: (() => TownSource) | null;
}

export interface TownSource {
  neighbors: Neighbor[];
  site: EN[] | null;
  house: EN[] | null;
  groundY: (e: number, n: number) => number;
}

const KEY = 'townCtl';
const roadCache = new Map<string, Promise<RoadData>>();

function ctl(scene: StudyScene): TownState | null {
  if (!scene.userData || !scene.groups?.town) return null;
  return (scene.userData[KEY] ??= {
    town: null,
    saved: new Map(),
    hidden: new THREE.MeshBasicMaterial({ visible: false }),
    suspended: false,
    run: 0,
    timer: null,
    getInput: null,
  }) as TownState;
}

/** 街並みが今出ているか（資料の注記に使う） */
export function townShown(scene: StudyScene | null | undefined): boolean {
  const c = scene?.userData?.[KEY] as TownState | undefined;
  return !!c?.town && !c.suspended && study.show.town && study.show.neighbors;
}

/** 航空写真を、画素の並びとして読む（もとの写真は 1 画素 約 0.5 m なので、1024 px まで縮める。読めなければ null） */
function readAerial(): Photo | null {
  const a = study.show.aerial ? study.aerial : null;
  if (!a || typeof document === 'undefined') return null;
  try {
    const k = Math.min(1, 1024 / Math.max(a.canvas.width, a.canvas.height));
    const w = Math.max(2, Math.round(a.canvas.width * k));
    const h = Math.max(2, Math.round(a.canvas.height * k));
    let cv = a.canvas;
    if (k < 1) {
      cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const g = cv.getContext('2d', { willReadFrequently: true })!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(a.canvas, 0, 0, w, h);
    }
    const data = cv.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    return { data, width: w, height: h, west: a.west, east: a.east, south: a.south, north: a.north };
  } catch {
    return null;
  }
}

/** 影の計算に使っている周辺建物の形から、街並みの入力を作る（高さ・足元はその形から読むので、食い違わない） */
export function townBuildings(list: Neighbor[], root: THREE.Object3D): TownBuilding[] {
  const mesh = new Map<string, THREE.Mesh>();
  const skirt = new Map<string, number>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.shadowOnly) return;
    if (m.userData.skirtOf) {
      m.geometry.computeBoundingBox();
      skirt.set(m.userData.skirtOf as string, m.geometry.boundingBox!.min.y);
    } else if (m.userData.neighborId) mesh.set(m.userData.neighborId as string, m);
  });
  const out: TownBuilding[] = [];
  for (const nb of list) {
    const m = mesh.get(nb.id);
    if (!m || nb.ring.length < 3) continue;
    m.geometry.computeBoundingBox();
    const bb = m.geometry.boundingBox!;
    const fb = m.geometry.getAttribute('facadeBase');
    const g = fb ? fb.getX(0) : bb.min.y;
    const lifted = !!nb.mesh || !!nb.roofSpec;
    const baseY = lifted ? g + 0.3 : g;
    const est = nb.roofSpec ?? nb.plateau?.roofEstimate;
    // 利用者が置いた隣家（手入力・想定の家）は、今までの見た目のまま。塀などがぶつからないよう場所だけ渡す
    const skip = !!nb.planned || nb.source === 'manual';
    const b: TownBuilding = {
      id: nb.id,
      ring: nb.ring,
      baseY,
      bottomY: Math.min(bb.min.y, skirt.get(nb.id) ?? Infinity),
      height: Math.max(1, bb.max.y - baseY),
      storeys: nb.plateau?.storeys ?? est?.storeys,
      usage: nb.plateau?.usage,
      label: nb.source === 'gsi' ? nb.label : undefined,
      wallColor: nb.wallColor,
      roofColor: nb.roofColor,
      skip,
    };
    if (est && est.kind !== 'flat') {
      const k = est.ridge > 0.1 ? b.height / est.ridge : 1;
      b.ridge = b.height;
      b.eave = est.eave * k;
      if (est.user) b.roofLocked = est.kind as TownRoofKind;
    } else if (est?.user) b.roofLocked = 'flat';
    if (nb.mesh && (nb.plateau?.lod ?? 1) >= 2 && m.geometry.groups.length) b.solid = splitSolid(m.geometry);
    out.push(b);
  }
  return out;
}

function splitSolid(g: THREE.BufferGeometry): NonNullable<TownBuilding['solid']> {
  const pos = g.getAttribute('position');
  const idx = g.index;
  const take = (k: number) => {
    const v: number[] = [];
    for (const gr of g.groups) {
      if (gr.materialIndex !== k) continue;
      for (let i = gr.start; i < gr.start + gr.count; i++) {
        const j = idx ? idx.getX(i) : i;
        v.push(pos.getX(j), pos.getY(j), pos.getZ(j));
      }
    }
    return Float32Array.from(v);
  };
  return { roof: take(0), wall: take(1) };
}

/** 街並みに替える建物（利用者の置いた隣家を除く）の面 */
function replacedMeshes(scene: StudyScene, plan: TownPlan): THREE.Mesh[] {
  const ids = new Set(plan.houses.filter((h) => !h.skip).map((h) => h.id));
  const out: THREE.Mesh[] = [];
  scene.groups.neighbors.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.userData.shadowOnly && ids.has((m.userData.neighborId ?? m.userData.skirtOf) as string)) out.push(m);
  });
  return out;
}

/** 影を落とす形: 周辺建物の実測の形そのまま（描画回数を減らすため 1 つにまとめる） */
export function mergedCaster(meshes: THREE.Mesh[]): THREE.Mesh {
  let n = 0;
  for (const m of meshes) n += m.geometry.index?.count ?? m.geometry.getAttribute('position').count;
  const pos = new Float32Array(n * 3);
  let k = 0;
  const v = new THREE.Vector3();
  for (const m of meshes) {
    m.updateMatrixWorld();
    const p = m.geometry.getAttribute('position');
    const idx = m.geometry.index;
    const c = idx?.count ?? p.count;
    for (let i = 0; i < c; i++) {
      v.fromBufferAttribute(p, idx ? idx.getX(i) : i).applyMatrix4(m.matrixWorld);
      pos[k++] = v.x;
      pos[k++] = v.y;
      pos[k++] = v.z;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  mesh.name = 'town-measured-caster';
  mesh.castShadow = true;
  mesh.raycast = () => {};
  mesh.userData = { noShadow: true, overlay: true };
  return mesh;
}

const terrainMesh = (scene: StudyScene) => scene.groups.terrain.children.find((o) => o.userData.terrain) as THREE.Mesh | undefined;

/** 画面の影を描く範囲: 周辺建物のある所の全部（遠くの家にも影が付く）と、その中の高さ */
export function shadowRegion(scene: StudyScene): ShadowRegion {
  const box = new THREE.Box3();
  for (const g of [scene.groups.neighbors, scene.groups.building, scene.groups.terrain]) box.expandByObject(g);
  if (box.isEmpty()) return { x: 0, z: 0, radius: TOWN_RADIUS + 5, y0: -10, y1: 30 };
  return { x: 0, z: 0, radius: TOWN_RADIUS + 5, y0: box.min.y - 1, y1: box.max.y + 2 };
}

/** 今の状態（切り替え・実写 3D・周辺建物の表示）に合わせて、街並みを出す／元に戻す */
export function syncTown(scene: StudyScene): void {
  const c = ctl(scene);
  if (!c) return;
  const on = !!c.town && study.show.town && study.show.neighbors && !c.suspended;
  scene.groups.town.visible = on;
  // 電柱・電線だけを外せる（計画の家の前を横切って見づらいとき）
  scene.groups.town.traverse((o) => {
    if (o.name === 'town-wires' || o.name === 'town-poles') o.visible = study.show.wires;
  });
  if (on && !c.saved.size) {
    const put = (m: THREE.Mesh, mat: THREE.Material, cast: boolean) => {
      c.saved.set(m, { mat: m.material, cast: m.castShadow });
      m.material = mat;
      m.castShadow = cast;
    };
    for (const m of replaced.get(c) ?? []) put(m, c.hidden, false);
    const t = terrainMesh(scene);
    if (t && c.town!.ground) put(t, c.town!.ground, t.castShadow);
  } else if (!on && c.saved.size) {
    for (const [m, s] of c.saved) {
      m.material = s.mat;
      m.castShadow = s.cast;
    }
    c.saved.clear();
  }
  scene.setTownMode?.(on ? shadowRegion(scene) : null);
  scene.invalidate();
}
const replaced = new WeakMap<TownState, THREE.Mesh[]>();

/** 実写 3D を出している間は、街並みを引っ込める */
export function suspendTown(scene: StudyScene, on: boolean): void {
  const c = scene.userData?.[KEY] as TownState | undefined;
  if (!c || c.suspended === on) return;
  c.suspended = on;
  syncTown(scene);
}

/** 周辺を作り直す前に呼ぶ: 元の材料に戻して、街並みを捨てる */
export function dropTown(scene: StudyScene): void {
  const c = scene.userData?.[KEY] as TownState | undefined;
  if (!c) return;
  c.run++;
  if (c.timer) clearTimeout(c.timer);
  c.timer = null;
  const t = c.town;
  c.town = null;
  syncTown(scene);
  clearGroup(scene.groups.town);
  if (t?.ground) {
    for (const x of t.textures) x.dispose();
    t.ground.dispose();
  }
  t?.dispose();
  scene.userData.townPending = false;
}

/** 周辺が出てから、後で街並みを足す（画面は待たせない） */
export function scheduleTown(scene: StudyScene, src: () => TownSource): void {
  const c = ctl(scene);
  if (!c || typeof document === 'undefined') return;
  c.getInput = src;
  if (!study.show.town || !study.frame) return;
  const run = ++c.run;
  scene.userData.townPending = true;
  if (c.timer) clearTimeout(c.timer);
  c.timer = setTimeout(() => void build(scene, c, run), 60);
}

/** 切り替え: 入れたときにまだ作っていなければ作る */
export function setTownShown(scene: StudyScene, on: boolean): void {
  study.show.town = on;
  const c = ctl(scene);
  if (on && c && !c.town && c.getInput) scheduleTown(scene, c.getInput);
  syncTown(scene);
}

const isLight = () => typeof matchMedia !== 'undefined' && (matchMedia('(pointer: coarse)').matches || matchMedia('(max-width: 820px)').matches);
const rest = () => new Promise((r) => setTimeout(r, 0));

/**
 * 画面に見えている地面（地形の三角形の面）の高さ。地形の網は格子を取り直して作るので、格子の補間とは傾きの変わり目で
 * 数 cm〜数十 cm 違う。敷物・あぜ・白線を格子の高さに置くと、土手の裾で一部だけが地面から突き出て、とがった濃い欠けに見える。
 * 見た目だけに使い、日照の計算には使わない
 */
export function drawnGround(mesh: THREE.Mesh | undefined, fallback: (e: number, n: number) => number): (e: number, n: number) => number {
  const pos = mesh?.geometry.getAttribute('position');
  if (!pos || pos.count < 4 || (globalThis as { __NO_townDrawnGround?: boolean }).__NO_townDrawnGround) return fallback;
  let cols = 1;
  while (cols < pos.count && pos.getZ(cols) === pos.getZ(0)) cols++;
  const rows = pos.count / cols;
  if (cols < 2 || rows < 2 || !Number.isInteger(rows)) return fallback;
  const [w, z0] = [pos.getX(0), pos.getZ(0)];
  const dx = (pos.getX(cols - 1) - w) / (cols - 1);
  const dz = (pos.getZ(pos.count - 1) - z0) / (rows - 1);
  return (e, n) => {
    const x = (e - w) / dx;
    const y = (-n - z0) / dz;
    if (!(x >= 0 && y >= 0 && x <= cols - 1 && y <= rows - 1)) return fallback(e, n);
    const i = Math.min(cols - 2, Math.floor(x));
    const j = Math.min(rows - 2, Math.floor(y));
    const [s, t] = [x - i, y - j];
    const a = j * cols + i;
    const [b, c] = [pos.getY(a + 1), pos.getY(a + cols)];
    // 三角形は buildTerrainMesh と同じ割り方（右上と左下を結ぶ）
    return s + t <= 1 ? pos.getY(a) + (b - pos.getY(a)) * s + (c - pos.getY(a)) * t : pos.getY(a + cols + 1) * (s + t - 1) + b * (1 - t) + c * (1 - s);
  };
}

export function townInput(scene: StudyScene, src: TownSource, roads: RoadData, photo: Photo | null, light = false): TownInput {
  return { radius: TOWN_RADIUS, buildings: townBuildings(src.neighbors, scene.groups.neighbors), roads: roads.roads, edges: roads.edges, water: roads.water, spots: roads.spots, photo, site: src.site, house: src.house, groundY: drawnGround(terrainMesh(scene), src.groundY), light };
}

/** 割り付けから形を作り、groups.town に置いて出す */
export function attachTown(scene: StudyScene, plan: TownPlan, input: TownInput, town: TownScene = drawTown(plan, input)): TownScene {
  const c = ctl(scene)!;
  const terrain = terrainMesh(scene);
  // 太陽の向きは、画面の太陽と同じものを見る
  town.guard.uSun.value = scene.sunDir;
  setGuard(town, input, scene);
  const swap = replacedMeshes(scene, plan);
  replaced.set(c, swap);
  clearGroup(scene.groups.town);
  scene.groups.town.add(town.group);
  if (swap.length) scene.groups.town.add(mergedCaster(swap));
  if (terrain) scene.groups.town.add(farGround(terrain.geometry, town.farColor));
  c.town = town;
  syncTown(scene);
  return town;
}

async function build(scene: StudyScene, c: TownState, run: number): Promise<void> {
  const f = study.frame;
  if (!f || !c.getInput) return;
  try {
    const key = `${f.lat.toFixed(6)},${f.lon.toFixed(6)}`;
    let job = roadCache.get(key);
    if (!job) {
      job = fetchRoadData(f.lat, f.lon, TOWN_RADIUS);
      roadCache.set(key, job);
      // 失敗は覚えない（次に開いたときに取り直す）
      job.catch(() => roadCache.delete(key));
    }
    // 道の線が取れなくても、家と庭は出す
    const roads = await job.catch((): RoadData => ({ roads: [], edges: [] }));
    if (c.run !== run) return;
    const src = c.getInput();
    const t0 = performance.now();
    const input = townInput(scene, src, roads, readAerial(), isLight());
    const t1 = performance.now();
    // 割り付けと描画で 1〜2 秒かかる。続けて行うと画面が固まるので、約 20 ms ごとに操作と描画を通す
    let maxStep = 0;
    let maxAt = '';
    let name = 'plan';
    const paced = async <T>(g: Generator<void, T>): Promise<T | null> => {
      let from = performance.now();
      for (let k = 0; ; k++) {
        const r = g.next();
        const ms = performance.now() - from;
        if (ms > maxStep) {
          maxStep = ms;
          maxAt = `${name} ${k}`;
        }
        if (r.done) return r.value;
        if (ms < 20) continue;
        await rest();
        if (c.run !== run) return null;
        from = performance.now();
      }
    };
    const plan = await paced(planSteps(input));
    if (!plan) return;
    const t2 = performance.now();
    await rest();
    if (c.run !== run) return;
    name = 'draw';
    const town = await paced(drawSteps(plan, input));
    if (!town) return;
    await rest();
    if (c.run !== run) return town.dispose();
    const t3 = performance.now();
    attachTown(scene, plan, input, town);
    const t4 = performance.now();
    scene.userData.townStats = { ...town.stats, ...plan.summary, readMs: Math.round(t1 - t0), planMs: Math.round(t2 - t1), drawMs: Math.round(t4 - t2), longestMs: Math.round(Math.max(maxStep, t4 - t3)), longestAt: t4 - t3 > maxStep ? 'attach' : maxAt };
  } catch (e) {
    console.warn('想定の街並みを作れませんでした', e);
  } finally {
    if (c.run === run) scene.userData.townPending = false;
  }
}

/** 推測の物の影を届かせない範囲: 敷地と計画の家を囲む直方体（建物の高さ + 余裕） */
function setGuard(t: TownScene, src: Pick<TownSource, 'site' | 'house' | 'groundY'>, scene: StudyScene) {
  const pts = [...(src.site ?? []), ...(src.house ?? [])];
  if (pts.length < 3) return;
  const box = new THREE.Box3().setFromObject(scene.groups.building);
  t.setGuard(pts, box.isEmpty() ? 10 : box.max.y + 0.5, src.groundY);
}
