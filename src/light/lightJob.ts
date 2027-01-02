/**
 * 光を焼く依頼を作る（スイッチ bakedLight）。画面の 3D と同じ部品・同じ太陽から作り、別の形は持たない。
 *
 * 渡すもの（.glb ＋ 依頼書 1 つ）:
 *  - 形: 焼く面（名前 T|鍵。UV = 光の画像の中の位置）と、光をさえぎる・はね返すだけの面（O|鍵）
 *  - 面が返す光の色: 材料ごとの平均の色（写真は渡さない。光だけを焼くので、模様は要らない）
 *  - 太陽（画面の日差しと同じ向き・同じ強さ）・空・照明・島の並べ方・部屋の中の「光の点」の並び・照合値
 * お客様のお名前・住所・図面は入れない。想定の街並み（推測の隣家）も入れない。
 */
import * as THREE from 'three';
import { interiorFor } from '../coordinate/catalog';
import { lampTint } from '../scene/materials';
import { localDate, sunDirectionWorld, sunPosition } from '../sun/solar';
import type { Viewer } from '../scene/viewer';
import { bakeFingerprint, layoutBake, type BakeLayout, type BakePart } from './bakeLayout';
import type { V3 } from './vec';

export const LIGHT_VERSION = 4;
/** 窓ガラスを通る光の割合（Low-E 複層ガラスの可視光透過率の目安。要確認: 採用するガラスの値で決める） */
export const GLASS_T = 0.75;
/** 「光の点」の間隔（m） */
const GRID_STEP = 0.3;

export interface LightGrid {
  min: V3;
  step: number;
  n: V3;
}

export interface LightConditions {
  version: number;
  tod: string;
  /** 太陽へ向かう向き・強さ（画面の日差しと同じ単位。面に真っすぐ当たったときの照度）・色 */
  sun: { dir: V3; e: number; color: V3 };
  /** 空だけで、開けた水平な面が受ける照度・色 */
  sky: { e: number; color: V3 };
  /** spot = 向きのある灯り（屋外のポーチ・植栽。to = 照らす先、angle = 半分の開き・度） */
  lamps: { pos: V3; kind: 'down' | 'bulb' | 'spot'; candela: number; color: V3; to?: V3; angle?: number }[];
  /** 間接照明の光る帯（材料 f.cove）の輝度と色。無ければ null */
  strip: { radiance: number; color: V3 } | null;
  glass: number;
}

export interface LightJob {
  fingerprint: string;
  conditions: LightConditions;
  materials: Record<string, { kind: 'diffuse' | 'glass' | 'frosted' | 'leaf' | 'leafSolid'; color: V3 }>;
  layout: { width: number; height: number; charts: BakeLayout['charts']; scale: number };
  grid: LightGrid;
  rooms: { id: string; name: string; level: number; min: V3; max: V3; poly: [number, number][] }[];
}

export interface Collected {
  parts: BakePart[];
  meshes: (THREE.Mesh | null)[];
  /** 集めた元のメッシュ */
  objects: THREE.Mesh[];
}

const r3 = (x: number) => Math.round(x * 1000) / 1000 || 0;
const v3 = (v: THREE.Vector3): V3 => [r3(v.x), r3(v.y), r3(v.z)];
const rgb = (c: THREE.Color): V3 => [+c.r.toFixed(4), +c.g.toFixed(4), +c.b.toFixed(4)];

/** 光の計算に入れない物: 光の帯・影の板・想定の街並み */
const SKIP = /^(f\.coveGlow|l\.nb|x\.)/;

function worldTriangles(m: THREE.Mesh, at: THREE.Matrix4): Float32Array {
  const pos = m.geometry.attributes.position;
  const idx = m.geometry.index;
  const n = idx ? idx.count : pos.count;
  const out = new Float32Array(n * 3);
  const p = new THREE.Vector3();
  const flip = at.determinant() < 0;
  for (let i = 0; i < n; i++) {
    const k = flip ? i - (i % 3) + (2 - (i % 3)) : i;
    p.fromBufferAttribute(pos, idx ? idx.getX(k) : k).applyMatrix4(at);
    out[i * 3] = p.x;
    out[i * 3 + 1] = p.y;
    out[i * 3 + 2] = p.z;
  }
  return out;
}

const shown = (o: THREE.Object3D, top: THREE.Object3D) => {
  for (let p: THREE.Object3D | null = o; p && p !== top; p = p.parent) if (!p.visible) return false;
  return true;
};

/** 画面の 3D から、光の計算に入れる部品を集める（世界の座標） */
export function collectParts(v: Viewer, withTown = false): Collected {
  const parts: BakePart[] = [];
  const objects: THREE.Mesh[] = [];
  const meshes: Collected['meshes'] = [];
  const loaded: { key: string; pos: Float32Array }[] = [];
  const g = v.groups;
  for (const top of [g.building, g.roof, g.furniture, g.landscape]) {
    top.updateWorldMatrix(true, true);
    top.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !shown(m, top) || !m.geometry.attributes.position) return;
      for (let p: THREE.Object3D | null = m; p && p !== top; p = p.parent) if ((!withTown && /^town/i.test(p.name)) || /contactShadow|edge/i.test(p.name) || p.userData.decal || p.userData.noBake) return;
      const key = m.userData.matKey as string | undefined;
      const mat = m.material as THREE.MeshStandardMaterial;
      if (key ? SKIP.test(key) && !(withTown && key.startsWith('l.nb')) : !mat?.isMeshStandardMaterial) return;
      objects.push(m);
      const inst = m as THREE.InstancedMesh;
      if (key && !inst.isInstancedMesh) {
        parts.push({ key, pos: worldTriangles(m, m.matrixWorld) });
        // 家具のうち、まとめて作った部品だけが割付の対象（読み込んだ実物のモデルは「光の点」から引く）
        meshes.push(m.geometry.index ? null : m);
        return;
      }
      const at = new THREE.Matrix4();
      for (let i = 0; i < (inst.isInstancedMesh ? inst.count : 1); i++) {
        if (inst.isInstancedMesh) inst.getMatrixAt(i, at), at.premultiply(m.matrixWorld);
        else at.copy(m.matrixWorld);
        loaded.push({ key: `m.${mat.color.getHexString()}`, pos: worldTriangles(m, at) });
      }
    });
  }
  // 読み込みの順番で並びが変わらないように、形の位置で並べ替える
  const tag = (p: BakePart) => `${p.key}|${p.pos.length}|${[0, 1, 2].map((i) => Math.round(p.pos[i] * 1000))}`;
  loaded.sort((a, b) => (tag(a) < tag(b) ? -1 : 1));
  for (const p of loaded) {
    parts.push(p);
    meshes.push(null);
  }
  return { parts, meshes, objects };
}

/** 材料の平均の色（面が返す光の色。反射率の範囲に収める） */
function albedo(m: THREE.Material | undefined, key: string): V3 {
  if (key.startsWith('m.')) return rgb(new THREE.Color(`#${key.slice(2)}`).multiplyScalar(0.55));
  const s = m as THREE.MeshStandardMaterial | undefined;
  // 葉は、切り抜きの絵に色が入っていて、材料の色は白。絵の葉の平均の色にする
  if (/leaf/i.test(key) && s?.map && s.color.getHex() === 0xffffff) return rgb(new THREE.Color(/dark|low|grass/i.test(key) ? '#56703f' : '#788a58'));
  const c = new THREE.Color(s?.userData.heroSpec?.color ?? s?.userData.tone ?? (s?.color ? `#${s.color.getHexString()}` : '#b0b0b0'));
  const top = Math.max(c.r, c.g, c.b);
  if (top > 0.82) c.multiplyScalar(0.82 / top);
  return rgb(c);
}

/**
 * 晴れた日の、空だけの照度 ÷ 太陽に正対した面の照度（太陽の高さ h から）。
 * 北米照明学会（IES）の昼光の式: 直射 127.5·exp(−0.21/sin h)、晴天の空 0.8 + 15.5·√sin h（kilolux）
 */
export function skyShare(sinH: number): number {
  const s = Math.max(0.05, sinH);
  return (0.8 + 15.5 * Math.sqrt(s)) / (127.5 * Math.exp(-0.21 / s));
}

/** ダウンライトの器具（天井の円盤）の中心。同じ器具の面をまとめる */
function fixtures(parts: BakePart[]): V3[] {
  const out: { c: V3; n: number }[] = [];
  for (const p of parts) {
    if (p.key.split(':')[0] !== 'f.downlight') continue;
    for (let i = 0; i < p.pos.length; i += 9) {
      const q = [0, 1, 2].map((k) => (p.pos[i + k] + p.pos[i + 3 + k] + p.pos[i + 6 + k]) / 3) as V3;
      const f = out.find((x) => Math.hypot(x.c[0] - q[0], x.c[1] - q[1], x.c[2] - q[2]) < 0.12);
      if (f) {
        f.c = f.c.map((v, k) => (v * f.n + q[k]) / (f.n + 1)) as V3;
        f.n++;
      } else out.push({ c: q, n: 1 });
    }
  }
  return out.map((f) => f.c.map(r3) as V3);
}

/** 光を焼く日時（無ければ冬至の 12 時: 日差しがいちばん奥まで入る日） */
export const DEFAULT_LIGHT_AT = { month: 12, day: 22, hour: 12 };

/**
 * 焼く光の太陽の向き。図面の真北と、敷地の緯度経度（無ければ名古屋）から計算する。
 * 夕景は、その日の太陽の高さが 5 度になる時刻（日の入り前の光）
 */
export function plannedSun(v: Viewer): THREE.Vector3 {
  const at = v.design.lightAt ?? DEFAULT_LIGHT_AT;
  const { lat, lon } = v.light.place();
  const north = v.state?.model.northAngleDeg ?? 0;
  const pos = (h: number) => sunPosition(localDate(2026, at.month, at.day, h), lat, lon);
  let sp = pos(at.hour);
  if (v.design.timeOfDay === 'evening') for (let h = 19.5; h > 12; h -= 0.05) if ((sp = pos(h)).elevation >= 5) break;
  return sunDirectionWorld(sp.azimuth, Math.max(3, sp.elevation), north).normalize();
}

export function lightConditions(v: Viewer, parts: BakePart[], dir = plannedSun(v)): LightConditions {
  const tod = v.design.timeOfDay;
  const day = tod === 'day' || tod === 'morning';
  const { e, color } = v.outdoorSun(dir);
  const warm: V3 = rgb(lampTint(interiorFor(v.design).lightKelvin));
  const lamps: LightConditions['lamps'] = [];
  // 照明は昼も点ける（窓の無い玄関・階段・廊下は、昼でも照明の光で暮らす）。
  //  - 昼: 100W 相当（約 810lm・広角）のダウンライト 330cd、60W 相当のペンダント 52cd を、昼の直射（法線面 84,000lx = 6.05）と同じ物差しに直した値。
  //    窓のある部屋では、昼の光の 1 割に満たない
  //  - 夜・夕: 照明が主役。画面の夜の明るさの単位に合わせて、同じ比のまま強くする
  // 要確認: 採用する器具の光束で決める
  const k = day ? 0.0238 / 5.4 : 1;
  for (const pos of fixtures(parts)) lamps.push({ pos: [pos[0], r3(pos[1] - 0.03), pos[2]], kind: 'down', candela: +(5.4 * k).toFixed(4), color: warm });
  for (const l of v.state?.lights ?? []) if (l.kind === 'pendant') lamps.push({ pos: v3(l.pos), kind: 'bulb', candela: +(0.85 * k).toFixed(5), color: warm });
  return {
    version: LIGHT_VERSION,
    tod,
    sun: { dir: v3(dir), e: r3(e), color: color.map((c) => +c.toFixed(4)) as V3 },
    sky: { e: r3(tod === 'night' ? 0.02 : Math.max(0.12, e * skyShare(dir.y))), color: tod === 'evening' ? [1.06, 0.99, 0.95] : tod === 'night' ? [0.6, 0.8, 1.3] : [0.9, 0.99, 1.14] },
    lamps,
    // 間接照明の LED テープ: 帯の輝度 2,000cd/㎡（幅 2cm で 1m あたり約 400lm）。要確認: 採用する器具の値で決める
    strip: parts.some((p) => p.key === 'f.cove') ? { radiance: +(5.4 * k * (2000 / 330)).toFixed(4), color: warm } : null,
    glass: GLASS_T,
  };
}

/** 色の寄りを途中まで戻した色（明るさは変えない） */
export function calmColor(c: V3, keep = 0.45): V3 {
  const lum = (v: number[]) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  const q = c.map((v) => Math.max(v, 1e-4) ** keep);
  return q.map((v) => +((v * lum(c)) / lum(q)).toFixed(4)) as V3;
}

/**
 * 歩く画面に焼く光の色。昼は、窓の青い光と電球色の差を半分ほどにする（人の目は、その場の光に慣れて白い物を白く見る）。
 * そのまま焼くと、照明の部屋に窓の光が少し入る玄関などで、壁が黄色と青のまだらに写る。決めの 1 枚の groupTint と同じ考え方。夕方・夜は変えない
 */
export function bakeConditions(c: LightConditions): LightConditions {
  if (c.tod !== 'day' && c.tod !== 'morning') return c;
  return { ...c, sky: { ...c.sky, color: calmColor(c.sky.color) }, lamps: c.lamps.map((l) => ({ ...l, color: calmColor(l.color) })), strip: c.strip && { ...c.strip, color: calmColor(c.strip.color) } };
}

/** 材料ごとの、光の通し方と平均の色（街並みの窓は、向こうの部屋が無いので、色のついた板として扱う） */
export function lightMaterials(v: Viewer, parts: BakePart[]): LightJob['materials'] {
  const out: LightJob['materials'] = {};
  for (const { key } of parts) {
    if (out[key]) continue;
    const m = key.startsWith('m.') ? undefined : v.registry.get(key);
    out[key] = { kind: key.startsWith('l.nb') ? 'diffuse' : /glassFrosted/.test(key) ? 'frosted' : /glass/i.test(key) ? 'glass' : /^l\.leaf(Tree|Town|Low|Grass)$/.test(key) ? 'leafSolid' : /leaf/i.test(key) ? 'leaf' : 'diffuse', color: albedo(m, key) };
  }
  return out;
}

/** 依頼の中身（形は入れない）。画面に貼るときも、同じ計算で割付と照合値を作り直して比べる */
export function planLight(v: Viewer): { job: LightJob; layout: BakeLayout } & Collected {
  const { parts, meshes, objects } = collectParts(v);
  const conditions = bakeConditions(lightConditions(v, parts));
  const layout = layoutBake(
    parts.map((p, i) => (meshes[i] ? p : { key: '-', pos: p.pos })),
    2048,
  );
  const b = v.state!.meta.bbox;
  const min: V3 = [r3(b.min.x + 0.1), r3(b.min.y + 0.1), r3(b.min.z + 0.1)];
  const n = [b.max.x - 0.1 - min[0], b.max.y - 0.1 - min[1], b.max.z - 0.1 - min[2]].map((d) => Math.max(2, Math.ceil(d / GRID_STEP) + 1)) as V3;
  const materials = lightMaterials(v, parts);
  const rooms = v.state!.meta.rooms.map((ri) => {
    const xs = ri.poly.map((q) => q.x);
    const zs = ri.poly.map((q) => q.y);
    const h = (ri.floor.ceilingHeight ?? 2400) / 1000;
    return { id: ri.room.id, name: ri.room.type, level: ri.floor.level, min: [r3(Math.min(...xs)), r3(ri.floorY), r3(Math.min(...zs))] as V3, max: [r3(Math.max(...xs)), r3(ri.floorY + h), r3(Math.max(...zs))] as V3, poly: ri.poly.map((q) => [r3(q.x), r3(q.y)] as [number, number]) };
  });
  const job: LightJob = {
    fingerprint: bakeFingerprint(parts, conditions),
    conditions,
    materials,
    layout: { width: layout.width, height: layout.height, charts: layout.charts, scale: layout.scale },
    grid: { min, step: GRID_STEP, n },
    rooms,
  };
  return { job, layout, parts, meshes, objects };
}

/** ガラスは、表と裏の 2 枚の面でできている。両方を渡すと光を 2 度弱めるので、片側（向きの主な成分がプラスの面）だけを渡す */
export function backPane(p: ArrayLike<number>, t: number): boolean {
  const [ax, ay, az] = [p[t + 3] - p[t], p[t + 4] - p[t + 1], p[t + 5] - p[t + 2]];
  const [bx, by, bz] = [p[t + 6] - p[t], p[t + 7] - p[t + 1], p[t + 8] - p[t + 2]];
  const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const k = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
  return n[k] < 0;
}

/** 点 eye から見て、裏を向いている面か。決めの 1 枚では、画面に見えている側のガラスを残す（奥の面を残すと、厚みの分だけ輪郭がずれる） */
export function facesAway(p: ArrayLike<number>, t: number, eye: readonly number[]): boolean {
  const u = [0, 1, 2].map((k) => p[t + 3 + k] - p[t + k]);
  const w = [0, 1, 2].map((k) => p[t + 6 + k] - p[t + k]);
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  return n[0] * (eye[0] - p[t]) + n[1] * (eye[1] - p[t + 1]) + n[2] * (eye[2] - p[t + 2]) < 0;
}

/** 焼く形を .glb に。焼く面（T|鍵）と、光をさえぎる・はね返すだけの面（O|鍵）に分ける */
export async function lightGlb(parts: BakePart[], layout: BakeLayout | null, eye?: readonly number[]): Promise<ArrayBuffer> {
  const scene = new THREE.Scene();
  const mats = new Map<string, THREE.MeshStandardMaterial>();
  const add = (name: string, pos: number[], uv: number[] | null) => {
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const key = name.slice(2);
    if (!mats.has(key)) {
      const m = new THREE.MeshStandardMaterial();
      m.name = key;
      mats.set(key, m);
    }
    const mesh = new THREE.Mesh(geo, mats.get(key)!);
    mesh.name = name;
    scene.add(mesh);
  };
  parts.forEach((p, i) => {
    const uv = layout?.uv[i];
    const a: number[] = [];
    const ua: number[] = [];
    const b: number[] = [];
    const glass = /glass/i.test(p.key) && !p.key.startsWith('l.nb');
    for (let t = 0; t < p.pos.length; t += 9) {
      if (glass && (eye ? facesAway(p.pos, t, eye) : backPane(p.pos, t))) continue;
      const baked = !!uv && uv[t + 2] > 0;
      const to = baked ? a : b;
      for (let k = 0; k < 9; k++) to.push(p.pos[t + k]);
      if (baked) for (let k = 0; k < 9; k += 3) ua.push(uv[t + k], uv[t + k + 1]);
    }
    add(`T|${p.key}`, a, ua);
    add(`O|${p.key}`, b, null);
  });
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const glb = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
  scene.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  return glb;
}

export async function exportLightJob(v: Viewer): Promise<{ glb: ArrayBuffer; job: LightJob }> {
  await v.assetsReady();
  const { job, layout, parts } = planLight(v);
  return { glb: await lightGlb(parts, layout), job };
}
