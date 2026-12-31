/**
 * MCP の render_views（scripts/mcp-render.mjs）が裏の Chrome で開く撮影ページ。
 *   render.html?src=<JSON の URL>   JSON = { model: BuildingModel, design?: Partial<DesignOptions> }
 * 読み込みが終わると window.__ready = true。window.__shots() でカット一覧、
 * window.__renderShot(id, w, h, grade) で 1 カットを PNG の data URL にする（grade = 写真の仕上げを掛ける）。
 */
window.addEventListener('error', () => ((window as unknown as { __failed: boolean }).__failed = true));
window.addEventListener('unhandledrejection', () => ((window as unknown as { __failed: boolean }).__failed = true));
import * as THREE from 'three';
import { buildRenderJob } from './scene/renderJob';
import { Viewer } from './scene/viewer';
import { aerialSun, shotSize, type Shot } from './scene/shots';
import { roofFaces } from './scene/exteriorPick';
import { auditCorners, auditEnvelope, auditPartitions, type CornerAudit, type EnvelopeAudit, type PartitionAudit } from './scene/selfCheck';
import { setModelRepaired, type ElevationRepairResult } from './scene/elevationRepair';
import { applyShotPatches, inspectShot, inspectShotCanvas, planShotRepairs, shotProbeOf, type ShotImageCheck, type ShotRepairPlan } from './scene/shotRepair';
import { DEFAULT_DESIGN, type DesignOptions } from './styles/presets';
import { sunPosition, sunDirectionWorld, localDate } from './sun/solar';
import { finishPhoto } from './scene/photoFinish';
import { planLookClean } from './scene/planLabels';
import { exportAr } from './scene/exportAr';
import { renderStudio } from './scene/studio';
import { loadHdri } from './scene/hdri';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BuildingModel } from './core/types';
import { designerNotes } from './core/planNotes';

interface Payload {
  model: BuildingModel;
  design?: Partial<DesignOptions>;
}

const params = new URLSearchParams(location.search);
const src = params.get('src');
if (!src) throw new Error('src（間取り JSON の URL）がありません');
const payload = (await (await fetch(src)).json()) as Payload;
if (!payload?.model?.floors?.length) throw new Error('JSON に model がありません');
// お客様に出る絵と同じ見え方で撮る: 読み取りが足した注記・設計の作業メモ（社内向けの札）は、体験リンク（view.ts）と同じふるいで外す。
// 社内の画面と同じ札を点検したいときだけ render.html?...&staff=1
const staffView = params.get('staff') === '1';
if (!staffView) for (const f of payload.model.floors) if (f.notes) f.notes = designerNotes(f);
// 点検用: 絵づくりの値・テイストを差し替えて見比べる（globalThis.__DESIGN = テイストの指定、__LOOK = viewer.look の値。ふだんは無い）
const tryOut = globalThis as { __DESIGN?: Partial<DesignOptions>; __LOOK?: Record<string, number> };
const design: DesignOptions = { ...DEFAULT_DESIGN, ...(payload.design ?? {}), ...(tryOut.__DESIGN ?? {}) };
const viewer = new Viewer(document.getElementById('v')!, design);
viewer.quality = 'high';
viewer.viewMode = 'finish';
if (tryOut.__LOOK) {
  Object.assign(viewer.look, tryOut.__LOOK);
  viewer.applyLook();
}
const sp = sunPosition(localDate(2026, 5, 10, 10), 35.68, 139.77);
viewer.setSunDirection(sunDirectionWorld(sp.azimuth, sp.elevation, payload.model.northAngleDeg));
// 成り立たない所は、直してから撮る（アプリ・体験リンクと同じ自動修正）。?norepair=1 は直さずに撮る（点検で、直す前の形を見るとき）
const repair: ElevationRepairResult | null = params.get('norepair') ? (viewer.setModel(payload.model), null) : setModelRepaired(viewer, payload.model);
(window as unknown as { __repair: ElevationRepairResult | null }).__repair = repair;
// パースのカットも同じ: 成り立たないカットは直してから撮る。?norepair=1 は、決まったカットをそのまま撮る
if (params.get('norepair')) viewer.shotRepair = false;
/** 点検用: カットの直し（どのカットを・なぜ・どう直したか、直せなかった所、かかった時間） */
(window as unknown as { __shotRepair: () => ShotRepairPlan | null }).__shotRepair = () => {
  viewer.shots(16 / 9);
  return viewer.lastShotRepair();
};
/** 点検用: カットごとの点検の数字（直す前の構図 raw と、直したあとの構図 fixed） */
(window as unknown as { __inspectShots: (aspect?: number) => unknown[] }).__inspectShots = (aspect = 16 / 9) => {
  const v = viewer as unknown as { state: Parameters<typeof shotProbeOf>[0]; groups: { building: THREE.Object3D; roof: THREE.Object3D; furniture: THREE.Object3D; landscape: THREE.Object3D } };
  const probe = shotProbeOf(v.state, v.groups);
  const on = viewer.shotRepair;
  viewer.shotRepair = false;
  const raw = viewer.shots(aspect);
  viewer.shotRepair = on;
  const fixed = new Map(viewer.shots(aspect).map((s) => [s.id, s]));
  return raw.map((s) => {
    const f = fixed.get(s.id);
    return { id: s.id, kind: s.kind, title: s.title, raw: inspectShot(s, probe, aspect), fixed: f ? (f === s ? 'same' : inspectShot(f, probe, aspect)) : 'dropped', pos: s.view.pos.toArray().map((x) => +x.toFixed(2)), fixedPos: f && f !== s ? f.view.pos.toArray().map((x) => +x.toFixed(2)) : null };
  });
};
/**
 * 点検用「わざと壊す」: 成り立っている内観のカットのカメラを、壁の中（mode 'wall' = いちばん近い壁の芯の上）か
 * 建物の外（'outside' = 建物の箱の 1.5 m 外）へずらし、自動の直しで部屋の中へ戻るかを返す
 */
(window as unknown as { __breakShot: (id: string, mode: 'wall' | 'outside', aspect?: number) => unknown }).__breakShot = (id, mode, aspect = 16 / 9) => {
  const v = viewer as unknown as { state: Parameters<typeof shotProbeOf>[0]; groups: { building: THREE.Object3D; roof: THREE.Object3D; furniture: THREE.Object3D; landscape: THREE.Object3D } };
  const probe = shotProbeOf(v.state, v.groups);
  const on = viewer.shotRepair;
  viewer.shotRepair = false;
  const s = viewer.shots(aspect).find((x) => x.id === id);
  viewer.shotRepair = on;
  if (!s) throw new Error(`カット ${id} がありません`);
  const pos = s.view.pos.clone();
  if (mode === 'outside') {
    const b = v.state.meta.bbox;
    pos.x = b.min.x - 1.5;
  } else {
    const f = v.state.model.floors.find((x) => x.level === s.level);
    let best = Infinity;
    for (const w of f?.walls ?? []) {
      const ax = w.a.x / 1000;
      const az = w.a.y / 1000;
      const dx = w.b.x / 1000 - ax;
      const dz = w.b.y / 1000 - az;
      const L2 = dx * dx + dz * dz;
      if (L2 < 1) continue;
      const t = Math.max(0.3, Math.min(0.7, ((s.view.pos.x - ax) * dx + (s.view.pos.z - az) * dz) / L2));
      const qx = ax + dx * t;
      const qz = az + dz * t;
      const d = Math.hypot(qx - s.view.pos.x, qz - s.view.pos.z);
      if (d < best) {
        best = d;
        pos.x = qx;
        pos.z = qz;
      }
    }
  }
  const broken = { ...s, view: { ...s.view, pos, target: s.view.target.clone().add(pos).sub(s.view.pos) } };
  const before = inspectShot(broken, probe, aspect);
  // 外されないように、成り立つカットを 2 枚添える（内観が 3 枚あるときと同じ扱い）
  const plan = planShotRepairs([s, { ...s, id: `${s.id}-b` }, broken], probe, aspect);
  const fixed = applyShotPatches([broken], plan.patches.filter((x) => x.shotId === broken.id))[0] ?? null;
  const a3 = (q: THREE.Vector3) => q.toArray().map((x) => +x.toFixed(2));
  return { id, mode, orig: a3(s.view.pos), broken: a3(pos), brokenTarget: a3(broken.view.target), fov: s.view.fov, before: before.issues, fix: plan.patches.map((x) => x.fix), fixed: fixed && fixed !== broken ? a3(fixed.view.pos) : null, fixedTarget: fixed && fixed !== broken ? a3(fixed.view.target) : null, after: fixed && fixed !== broken ? inspectShot(fixed, probe, aspect).issues : null, ms: plan.ms };
};
/** 点検用: 撮った絵の点検（真っ暗・真っ白・ほぼ単色）。__renderShot のたびに、カットの id ごとに入る */
const shotImages: Record<string, ShotImageCheck> = {};
(window as unknown as { __shotImages: Record<string, ShotImageCheck> }).__shotImages = shotImages;

// 点検用: render.html?...&shotdebug=件数 で、内観のカット選びの途中経過（部屋ごとの候補の上位と、出せない理由）を window.__shotDebug に残す。
// 名指しで確かめたい構図は &shotat=部屋id,x,z,向き(度);… で渡す
const shotDebug = Number(params.get('shotdebug') ?? 0);
if (shotDebug > 0) {
  const at = (params.get('shotat') ?? '')
    .split(';')
    .filter(Boolean)
    .map((q) => q.split(','))
    .map(([roomId, x, z, yaw]) => ({ roomId, x: Number(x), z: Number(z), yaw: Number(yaw) }));
  viewer.shotPickProbe = { keep: shotDebug, rooms: {}, at };
  (window as unknown as { __shotDebug: unknown }).__shotDebug = viewer.shotPickProbe.rooms;
}

(window as unknown as { __viewer: Viewer }).__viewer = viewer;
const w = window as unknown as {
  __ready: boolean;
  __shots: (aspect?: number) => { id: string; kind: string; title: string; caption: string; level: number | null; roomId: string | null; subjects?: string[]; frame?: Record<string, number> }[];
  __renderShot: (id: string, W: number, H: number, grade: boolean) => Promise<string>;
};
// 内観のカットには、画面の主役（subjects）と、画面に占める割合（frame: 窓の外・何も無い壁・家具…）も返す（点検で「何が写っているか」を数字で確かめる）
w.__shots = (aspect = 16 / 9) =>
  viewer.shots(aspect).map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    caption: s.caption,
    level: s.level ?? null,
    roomId: s.roomId ?? null,
    ...(s.subjects ? { subjects: s.subjects } : {}),
    ...(s.portrait ? { portrait: true } : {}),
    ...(s.frame ? { frame: Object.fromEntries(Object.entries(s.frame).map(([k, v]) => [k, Math.round((v as number) * 100) / 100])) } : {}),
  }));
/**
 * カットを当てる。札の出し方は、お客様に渡る絵（カット集の書き出し・提案資料の下絵）と同じにする:
 * 輪切り・断面のカットは札なし、3D 間取り図は室名の札だけ（メモの札は 3D 間取り図では出ない）
 */
function applyForCustomer(s: Shot) {
  viewer.setRoomLabels(staffView || !!s.plan);
  viewer.applyShot(s);
}
w.__renderShot = async (id, W, H, grade) => {
  const s = viewer.shots(W / H).find((x) => x.id === id);
  if (!s) throw new Error(`カット ${id} がありません`);
  // 縦位置のカット（洗面・トイレ）は、横長の指定でも 3:4 で撮る（お客様に渡る絵と同じ）
  ({ width: W, height: H } = shotSize(s, W, H));
  applyForCustomer(s);
  await viewer.ensurePhotoSky();
  await new Promise((r) => setTimeout(r, 400));
  const url = await viewer.capture(W, H, 'image/png');
  if (!grade) return url;
  const im = new Image();
  im.src = url;
  await im.decode();
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  cv.getContext('2d')!.drawImage(im, 0, 0);
  shotImages[id] = inspectShotCanvas(cv);
  return finishPhoto(cv, { interior: s.kind === 'interior', tod: s.timeOfDay ?? viewer.design.timeOfDay, flat: !!s.plan && planLookClean() });
};
/**
 * 点検用: 建物の箱の中心を、方位角 az（度。0 = 図面の下側＝+Z から、時計回り）・仰角 el（度）から見た 1 枚。
 * 道路側・庭側のカットに入らない裏側や妻側の崩れ（壁の欠け・屋根の穴）を見るために使う
 */
(w as unknown as { __renderOrbit: (az: number, el: number, W: number, H: number) => Promise<string> }).__renderOrbit = async (az, el, W, H) => {
  const b = (viewer as unknown as { state: { meta: { bbox: THREE.Box3 } } }).state.meta.bbox;
  const c = b.getCenter(new THREE.Vector3());
  const size = b.getSize(new THREE.Vector3());
  const r = Math.max(size.x, size.z, size.y * 1.6) * 1.35 + 4;
  const a = (az * Math.PI) / 180;
  const e = (el * Math.PI) / 180;
  const pos = new THREE.Vector3(c.x + Math.sin(a) * Math.cos(e) * r, c.y + Math.sin(e) * r, c.z + Math.cos(a) * Math.cos(e) * r);
  viewer.setCut(null);
  viewer.applyView({ pos, target: c, fov: 40, architectural: false });
  // 上空からの絵は、屋根が日を照り返す向きだと色が違って見えるので、太陽をずらして撮る（ほかの向きの絵には残さない）
  const sun = viewer.sunDir.clone();
  if (el >= 40) viewer.setSunDirection(aerialSun(pos, c, roofFaces((viewer as unknown as { groups: { roof: THREE.Object3D } }).groups.roof), sun));
  await new Promise((res) => setTimeout(res, 300));
  const url = await viewer.capture(W, H, 'image/png');
  if (!viewer.sunDir.equals(sun)) viewer.setSunDirection(sun);
  return url;
};
(w as unknown as { __auditScene: () => EnvelopeAudit }).__auditScene = () => auditEnvelope(viewer);
// 間取りの壁（内壁も）が 3D に立っているか（壁が無くて隣の部屋が丸見えの所）
(w as unknown as { __auditPartitions: () => PartitionAudit }).__auditPartitions = () => auditPartitions(viewer);
/** 点検用: 外壁の角・継ぎ目に、向こうが見えるすき間が無いか（光線で調べる） */
(w as unknown as { __auditCorners: () => CornerAudit }).__auditCorners = () => auditCorners(viewer);
/**
 * 点検用: お客様に出す外観のカット（道路側・別アングル・庭側）が、塀の向こうから撮られていないか。
 * カメラから、建物のカメラに向いた面に沿った点（高さ 0.6m・1.3m）へ光線を飛ばし、建物より手前で塀（木の縦格子）に当たる割合を返す
 * （植栽・生垣・車は数えない: 外観の添景で、葉の板は透けている所も当たりになる。視線をふさぐ隣家は、描くときに消しているので数えない）。
 * カメラの置き方（shots.ts の viewBlocked）とは別に、出来上がった 3D そのものに当てて数える
 */
(w as unknown as { __auditShots: () => { id: string; eye: number; fov: number; blocked: number }[] }).__auditShots = () => {
  const b = (viewer as unknown as { state: { meta: { bbox: THREE.Box3 } } }).state.meta.bbox;
  const own = (o: THREE.Object3D | null): boolean => {
    for (let q = o; q; q = q.parent) if (/^(building|roof|door|furniture|stairs)/.test(q.name)) return true;
    return false;
  };
  const rc = new THREE.Raycaster();
  const faces: [THREE.Vector3, THREE.Vector3, number, number][] = [
    [new THREE.Vector3(b.min.x, 0, b.min.z), new THREE.Vector3(b.max.x, 0, b.min.z), 0, -1],
    [new THREE.Vector3(b.max.x, 0, b.min.z), new THREE.Vector3(b.max.x, 0, b.max.z), 1, 0],
    [new THREE.Vector3(b.max.x, 0, b.max.z), new THREE.Vector3(b.min.x, 0, b.max.z), 0, 1],
    [new THREE.Vector3(b.min.x, 0, b.max.z), new THREE.Vector3(b.min.x, 0, b.min.z), -1, 0],
  ];
  return viewer
    .shots(16 / 9)
    .filter((s) => ['ext-front', 'ext-front2', 'ext-garden'].includes(s.id))
    .map((s) => {
      const pos = s.view.pos;
      let n = 0;
      let hit = 0;
      for (const [a, c, nx, nz] of faces) {
        if ((pos.x - a.x) * nx + (pos.z - a.z) * nz <= 0.05) continue;
        for (let i = 0; i < 5; i++)
          for (const y of [0.6, 1.3]) {
            const q = a.clone().lerp(c, (i + 0.5) / 5).setY(y);
            const d = q.clone().sub(pos);
            rc.set(pos, d.clone().normalize());
            rc.far = Math.max(0.1, d.length() - 0.3);
            const first = rc
              .intersectObjects(viewer.scene.children, true)
              .find((h) => h.object.visible && (h.object as THREE.Mesh).isMesh && (own(h.object) || /^l\.(fence|gardenWall)/.test(h.object.name)));
            n++;
            if (first && !own(first.object)) hit++;
          }
      }
      return { id: s.id, eye: +pos.y.toFixed(2), fov: Math.round(s.view.fov), blocked: n ? +(hit / n).toFixed(2) : 0 };
    });
};
/** 点検用: AR のデータ（体験リンクで使う）を書き出し、大きさと置き方（中心が原点・地盤面が 0）を返す */
(w as unknown as { __checkAr: (fmt: 'glb' | 'usdz', scale: number, o?: { furniture?: boolean; tex?: number }) => Promise<{ bytes: number; box?: number[]; tris?: number; tex?: number }> }).__checkAr = async (fmt, scale, o) => {
  const data = await exportAr(viewer, fmt, scale, o);
  if (fmt !== 'glb') return { bytes: data.byteLength };
  const gltf = await new GLTFLoader().parseAsync(data.slice().buffer, '');
  const b = new THREE.Box3().setFromObject(gltf.scene);
  let tris = 0;
  const texs = new Set<unknown>();
  gltf.scene.traverse((m) => {
    const mesh = m as THREE.Mesh;
    if (!mesh.isMesh) return;
    tris += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    for (const t of [mat.map, mat.normalMap, mat.roughnessMap]) if (t) texs.add(t.image);
  });
  return { tris: Math.round(tris), tex: texs.size, bytes: data.byteLength, box: [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((v) => +v.toFixed(2)) };
};
/** 点検用: カット集と同じ高品質描画（実写の空・柔らかい影）で 1 カット */
(w as unknown as { __renderStudio: (id: string, W: number, H: number, exposure?: number) => Promise<string> }).__renderStudio = async (id, W, H, exposure) => {
  const s = viewer.shots(W / H).find((x) => x.id === id);
  if (!s) throw new Error(`カット ${id} がありません`);
  applyForCustomer(s);
  await new Promise((r) => setTimeout(r, 300));
  return renderStudio(viewer, { width: W, height: H, interior: s.kind === 'interior', exposure });
};
(w as unknown as { __hdri: typeof loadHdri }).__hdri = loadHdri;
(w as unknown as { __studioNow: (W: number, H: number) => Promise<string> }).__studioNow = (W, H) => renderStudio(viewer, { width: W, height: H, interior: false, exposure: 1 });
/** 点検用: 好きな立ち位置を、カット集と同じ高品質描画で（interior = 室内の光の配分と露出で） */
(w as unknown as { __studioView: (pos: number[], target: number[], fov: number, W: number, H: number, interior?: boolean, exposure?: number, architectural?: boolean) => Promise<string> }).__studioView = async (pos, target, fov, W, H, interior = false, exposure, architectural = false) => {
  viewer.setCut(null);
  viewer.applyView({ pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target), fov, architectural });
  await new Promise((r) => setTimeout(r, 200));
  return renderStudio(viewer, { width: W, height: H, interior, exposure: exposure ?? (interior ? 1.6 : 1) });
};
/**
 * 【検証用】ブラウザの中のパストレーシングで 1 カット。失敗したら（GPU のリセット・シェーダーの失敗・真っ黒）今の高品質描画に戻して、その理由を返す。
 * 本体の画面からは呼ばない
 */
(w as unknown as { __pathTrace: (id: string, W: number, H: number, samples: number, timeLimit?: number) => Promise<{ url: string; engine: string; ms: number; error?: string }> }).__pathTrace = async (id, W, H, samples, timeLimit = 120000) => {
  const s = viewer.shots(W / H).find((x) => x.id === id);
  if (!s) throw new Error(`カット ${id} がありません`);
  viewer.applyShot(s);
  await new Promise((r) => setTimeout(r, 300));
  const interior = s.kind === 'interior';
  const t0 = performance.now();
  try {
    const { renderPhotoreal } = await import('./lab/photoreal');
    const { withPlainPhotos } = await import('./styles/photoTextures');
    const url = await withPlainPhotos([viewer.scene], () => renderPhotoreal(viewer, { width: W, height: H, samples, timeLimit, interior, denoise: false, safe: true, textureSize: 512 }));
    return { url, engine: 'pathtracer', ms: Math.round(performance.now() - t0) };
  } catch (e) {
    const url = await renderStudio(viewer, { width: W, height: H, interior });
    return { url, engine: 'studio (fallback)', ms: Math.round(performance.now() - t0), error: `${(e as Error).name}: ${(e as Error).message}` };
  }
};
/** 高品質パース（Blender）へ渡す依頼を作る: カット id（省略時は今の視点）→ GLB（base64）と job.json */
(w as unknown as { __renderJob: (id: string | null, aspect?: number) => Promise<{ glb: string; job: unknown }> }).__renderJob = async (id, aspect = 16 / 9) => {
  const s = id ? viewer.shots(aspect).find((x) => x.id === id) : null;
  if (id && !s) throw new Error(`カット ${id} がありません`);
  if (s) viewer.applyShot(s);
  const { glb, job } = await buildRenderJob(viewer, s ? s.view : viewer.currentView(), aspect);
  const bytes = new Uint8Array(glb);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { glb: btoa(bin), job };
};
(w as unknown as { THREE: typeof THREE }).THREE = THREE;
w.__ready = true;
