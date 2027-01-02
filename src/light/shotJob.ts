/**
 * 「決めの 1 枚」の依頼（スイッチ heroShot）。歩く画面と同じ形・カメラ・日時・素材から作る。
 * 形は光を焼くときと同じ部品（lightJob.collectParts）、素材は画面の材料をそのまま写した絵（shotPasses）。別の形・別の素材は持たない。
 */
import * as THREE from 'three';
import { pointInPolygon } from '../core/geometry';
import { focusState } from '../core/focusSwitches';
import { FINISH_CATEGORIES, selectedProduct } from '../coordinate/catalog';
import { inferredNotes } from '../scene/renderJob';
import type { Viewer } from '../scene/viewer';
import { bakeFingerprint } from './bakeLayout';
import { collectParts, DEFAULT_LIGHT_AT, lightConditions, lightGlb, lightMaterials, type LightConditions, type LightJob } from './lightJob';
import { drawShotPasses, segmentColor, toPng, type ShotPass } from './shotPasses';
import type { V3 } from './vec';

/** 下見 = 構図と光を見る / 仕上げ = ご提案書に使う */
export const SHOT_QUALITY = {
  draft: { label: '下見', long: 960, samples: 48, scale: 1 },
  final: { label: '仕上げ', long: 1920, samples: 320, scale: 2 },
} as const;
export type ShotQuality = keyof typeof SHOT_QUALITY;

/** 画像に残す記録。お客様のお名前・住所は入れない */
export interface ShotRecord {
  /** 建物モデルの版（形と光の条件の照合値） */
  model: string;
  madeAt: string;
  quality: string;
  /** 光の日時（画面の太陽を手で動かしたときは、向きだけ） */
  light: { season: string; timeOfDay: string; sunAltitude: number; sunDirection: V3; lampKelvin?: number };
  camera: { position: V3; eyeHeight: number | null; horizontalFov: number; verticalFov: number; shiftY: number };
  materials: string[];
  estimated: string[];
  switches: string[];
}

export interface ShotJob {
  conditions: LightConditions;
  /** in = 室内の側（部屋の露出で写す）／ out = 屋外の側 ／ glass */
  materials: Record<string, LightJob['materials'][string] & { side: 'in' | 'out' | 'glass'; segment: string; emission: V3 | null }>;
  camera: { pos: V3; quaternion: [number, number, number, number]; fovY: number; shiftY: number; width: number; height: number };
  interior: boolean;
  samples: number;
  images: Partial<Record<ShotPass, string>>;
  imageSize: [number, number];
  /** 空だけの絵（画面に出る色） */
  sky: string;
  record: ShotRecord;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000 || 0;
const v4 = (v: THREE.Vector3): V3 => [r4(v.x), r4(v.y), r4(v.z)];

export const horizontalFov = (fovY: number, aspect: number) => (2 * Math.atan(Math.tan((fovY * Math.PI) / 360) * aspect) * 180) / Math.PI;
export const verticalFov = (fovX: number, aspect: number) => (2 * Math.atan(Math.tan((fovX * Math.PI) / 360) / aspect) * 180) / Math.PI;

/** 屋外の灯り（ポーチ・足元・植栽）。歩く画面の夜景で点いているものと同じ位置・向き。強さは、室内のダウンライト（5.4）と同じ物差しに直した見立て */
function outdoorLamps(v: Viewer): LightConditions['lamps'] {
  const out: LightConditions['lamps'] = [];
  const K = 0.28;
  v.scene.getObjectByName('exterior-lights')?.traverse((o) => {
    const l = o as THREE.SpotLight;
    if (!l.isLight || l.intensity <= 0) return;
    const base = { pos: v4(l.getWorldPosition(new THREE.Vector3())), candela: r4(l.intensity * K), color: l.color.toArray().map(r4) as V3 };
    if (l.isSpotLight) out.push({ ...base, kind: 'spot', to: v4(l.target.getWorldPosition(new THREE.Vector3())), angle: r4(THREE.MathUtils.radToDeg(l.angle)) });
    else if ((o as THREE.PointLight).isPointLight) out.push({ ...base, kind: 'bulb' });
  });
  return out;
}

/** 空だけを、画面と同じ階調で描く（太陽の高さに合った空の絵。街並み・建物は出さない） */
function skyPlate(v: Viewer, width: number, height: number): string {
  const { renderer, scene, camera } = v;
  const layers = camera.layers.mask;
  // 歩く画面が写真の空（photoSky）で描いているときは、その空。無いときだけ計算の空（粗いので、星が大きな玉になる）
  const photo = ['photoSky', 'photoHaze'].map((n) => scene.getObjectByName(n)).filter((o) => o?.visible);
  const domes = photo.length ? photo : [scene.getObjectByName('skydome')];
  const size = renderer.getSize(new THREE.Vector2());
  const pr = renderer.getPixelRatio();
  const exposure = renderer.toneMappingExposure;
  const aspect = camera.aspect;
  try {
    for (const d of domes) d?.layers.enable(5);
    camera.layers.set(5);
    renderer.toneMappingExposure = v.light.on ? v.look.bakedExposure : 1;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/jpeg', 0.95).split(',')[1];
  } finally {
    for (const d of domes) d?.layers.disable(5);
    camera.layers.mask = layers;
    renderer.toneMappingExposure = exposure;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pr);
    renderer.setSize(size.x, size.y, false);
    v.resize();
    v.invalidate();
  }
}

export async function exportShotJob(v: Viewer, quality: ShotQuality, aspect = 16 / 9): Promise<{ glb: ArrayBuffer; job: ShotJob }> {
  await v.assetsReady();
  const q = SHOT_QUALITY[quality];
  const width = aspect >= 1 ? q.long : Math.round((q.long * aspect) / 2) * 2;
  const height = aspect >= 1 ? Math.round(q.long / aspect / 2) * 2 : q.long;
  const { parts, objects } = collectParts(v, v.townShown());
  const mats = lightMaterials(v, parts);
  const conditions = lightConditions(v, parts, v.sunDir.clone());
  const interior = v.cameraIndoors();
  const night = v.design.timeOfDay === 'night';
  if (!interior) {
    conditions.lamps.push(...outdoorLamps(v));
    // 夜の外観は、日が沈んだ直後の空の明るさを残す（真っ暗にすると、外壁の形が読めない。建築写真の夜景と同じ時間帯）
    if (night) conditions.sky.e = 0.16;
  }
  const materials: ShotJob['materials'] = {};
  for (const [key, m] of Object.entries(mats)) {
    const reg = key.startsWith('m.') ? null : (v.registry.get(key) as THREE.MeshStandardMaterial);
    const e = reg?.emissive && reg.emissiveIntensity > 0 && !/leaf/i.test(key) ? reg.emissive.clone().multiplyScalar(reg.emissiveIntensity) : null;
    materials[key] = {
      ...m,
      // 曇りガラスは向こうが見えないので、室内の側の物として写す（透明なガラスと同じ扱いだと、外の絵が二重に足されて木が透けた）
      side: m.kind === 'glass' ? 'glass' : m.kind === 'frosted' ? 'in' : /^(int\.|f\.|m\.|ext\.(frame|door|glass))/.test(key) ? 'in' : 'out',
      segment: segmentColor(key),
      emission: e && Math.max(e.r, e.g, e.b) > 0.02 ? [r4(e.r), r4(e.g), r4(e.b)] : null,
    };
  }
  const isGlass = (m: THREE.Mesh) => materials[String(m.userData.matKey ?? '')]?.kind === 'glass';
  const [iw, ih] = [width * q.scale, height * q.scale];
  const drawn = drawShotPasses(v, objects, isGlass, iw, ih);
  const images: ShotJob['images'] = {};
  for (const [name, px] of Object.entries(drawn.data) as [ShotPass, Uint8Array][]) images[name] = await toPng(px, iw, ih);
  const cam = v.camera;
  const dir = v.sunDir;
  const at = v.design.lightAt ?? DEFAULT_LIGHT_AT;
  const p = cam.position;
  const room = v.state!.meta.rooms.find((r) => p.y > r.floorY && p.y < r.floorY + (r.floor.ceilingHeight ?? 2400) / 1000 && pointInPolygon({ x: p.x, y: p.z }, r.poly));
  const record: ShotRecord = {
    model: bakeFingerprint(parts, conditions),
    madeAt: new Date().toISOString(),
    quality: q.label,
    light: {
      season: v.light.on ? `${at.month}月${at.day}日 ${v.design.timeOfDay === 'evening' ? '夕方（太陽の高さ5度）' : night ? '夜' : `${at.hour}時`}` : '画面の太陽の向き',
      timeOfDay: v.design.timeOfDay,
      sunAltitude: +((Math.asin(dir.y) * 180) / Math.PI).toFixed(1),
      sunDirection: v4(dir),
    },
    camera: { position: v4(cam.position), eyeHeight: room ? Math.round((cam.position.y - room.floorY) * 1000) : null, horizontalFov: +horizontalFov(cam.fov, aspect).toFixed(1), verticalFov: +cam.fov.toFixed(1), shiftY: r4(cam.shiftY) },
    materials: FINISH_CATEGORIES.map((c) => {
      const p = selectedProduct(c, v.design);
      return `${c.label}: ${[p?.maker, p?.name].filter(Boolean).join(' ')}${v.design.finishes?.[c.id] ? '' : '（テイストの既定）'}`;
    }),
    estimated: [...inferredNotes(v), '窓ガラスが光を通す割合 75%（採用するガラスの値ではない）', '照明の強さ（採用する器具の光束ではない）'],
    switches: Object.entries(focusState()).filter(([, on]) => on).map(([k]) => k),
  };
  const job: ShotJob = {
    conditions,
    materials,
    camera: { pos: v4(cam.position), quaternion: cam.quaternion.toArray() as [number, number, number, number], fovY: cam.fov, shiftY: cam.shiftY, width, height },
    interior,
    samples: q.samples,
    images,
    imageSize: [iw, ih],
    sky: skyPlate(v, width, height),
    record,
  };
  return { glb: await lightGlb(parts, null, job.camera.pos), job };
}
