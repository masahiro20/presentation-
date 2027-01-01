/**
 * 白い箱の部屋で、Blender（Cycles）の絵と画面（three.js）の絵の明るさを比べる検査（scripts/audit/lightBox.mjs から使う。画面の機能ではない）。
 * 同じ光・同じカメラで描き、面ごとの明るさ（階調を付ける前の値）の差を出す。円周率の掛け忘れ・二重の足し込み・上下の取り違えが、ここで分かる。
 */
import * as THREE from 'three';
import { patchRoomProbe } from '../scene/roomProbe';
import { bakeFingerprint, layoutBake, type BakePart } from './bakeLayout';
import { readLight } from './bakedLight';
import { useLight } from './bakedShader';
import type { LightJob } from './lightJob';

const W = 4;
const H = 2.5;
const D = 5;
const WHITE: [number, number, number] = [0.7, 0.7, 0.7];
const RED: [number, number, number] = [0.5, 0.12, 0.1];

function quad(a: number[], b: number[], c: number[], d: number[]): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

/** 床・天井・壁 4 枚（1 枚は赤い壁、正面は窓の穴あき）と、真ん中の台 */
function boxParts(): BakePart[] {
  const p = (key: string, ...q: number[][]): BakePart => ({ key, pos: new Float32Array(q.flat()) });
  const w0 = 1;
  const w1 = 3;
  const s0 = 0.5;
  const s1 = 2;
  const front = [
    quad([0, 0, D], [w0, 0, D], [w0, H, D], [0, H, D]),
    quad([w1, 0, D], [W, 0, D], [W, H, D], [w1, H, D]),
    quad([w0, 0, D], [w1, 0, D], [w1, s0, D], [w0, s0, D]),
    quad([w0, s1, D], [w1, s1, D], [w1, H, D], [w0, H, D]),
  ].map((q) => q.slice());
  // 室内側（−z）を表にする
  const flip = (q: number[]) => {
    const o: number[] = [];
    for (let i = 0; i < q.length; i += 9) o.push(...q.slice(i, i + 3), ...q.slice(i + 6, i + 9), ...q.slice(i + 3, i + 6));
    return o;
  };
  return [
    p('int.floor', quad([0, 0, 0], [0, 0, D], [W, 0, D], [W, 0, 0])),
    p('int.ceiling', quad([0, H, 0], [W, H, 0], [W, H, D], [0, H, D])),
    p('int.wall', quad([0, 0, 0], [W, 0, 0], [W, H, 0], [0, H, 0]), quad([0, 0, D], [0, 0, 0], [0, H, 0], [0, H, D]), ...front.map(flip)),
    p('int.accent', quad([W, 0, 0], [W, 0, D], [W, H, D], [W, H, 0])),
    // 光の画像に入れない台（「光の点」から引く）
    p('f.fabric', quad([1, 0.4, 1], [1, 0.4, 1.8], [1.8, 0.4, 1.8], [1.8, 0.4, 1]), quad([1, 0, 1.8], [1.8, 0, 1.8], [1.8, 0.4, 1.8], [1, 0.4, 1.8]), quad([1.8, 0, 1.8], [1.8, 0, 1], [1.8, 0.4, 1], [1.8, 0.4, 1.8]), flip(quad([1, 0, 1], [1.8, 0, 1], [1.8, 0.4, 1], [1, 0.4, 1])), quad([1, 0, 1], [1, 0, 1.8], [1, 0.4, 1.8], [1, 0.4, 1])),
  ];
}

function plan(night: boolean) {
  const parts = boxParts();
  const layout = layoutBake(parts, 1024, (k) => (k === 'f.fabric' ? 0 : 50));
  const dir = new THREE.Vector3(0.25, 0.62, 0.75).normalize();
  const conditions: LightJob['conditions'] = {
    version: 1,
    tod: night ? 'night' : 'day',
    sun: { dir: [dir.x, dir.y, dir.z], e: night ? 0 : 6, color: [1, 0.93, 0.84] },
    sky: { e: night ? 0.0001 : 0.9, color: [0.9, 0.99, 1.14] },
    lamps: night ? [{ pos: [2, 2.45, 2.5], kind: 'down', candela: 5.4, color: [1, 0.85, 0.7] }] : [],
    strip: null, glass: 1,
  };
  const job: LightJob = {
    fingerprint: bakeFingerprint(parts, conditions),
    conditions,
    materials: Object.fromEntries(parts.map((p) => [p.key, { kind: 'diffuse', color: p.key === 'int.accent' ? RED : WHITE }])) as LightJob['materials'],
    layout: { width: layout.width, height: layout.height, charts: layout.charts, scale: layout.scale },
    grid: { min: [0.1, 0.1, 0.1], step: 0.3, n: [14, 9, 17] },
    rooms: [{ id: 'box', name: 'ldk', level: 1, min: [0, 0, 0], max: [W, H, D], poly: [[0, 0], [W, 0], [W, D], [0, D]] }],
  };
  return { parts, layout, job };
}

/** 依頼（.glb ＋ 依頼書） */
export async function boxJob(night: boolean) {
  const { parts, layout, job } = plan(night);
  const { lightGlb } = await import('./lightJob');
  return { glb: await lightGlb(parts, layout), job };
}

/** 焼いた光で、画面と同じ材料・同じ日差しで描き、階調を付ける前の値を返す（左上から） */
export function boxRender(file: ArrayBuffer, night: boolean, w: number, h: number, cam: { pos: number[]; target: number[]; fov: number }): number[] {
  const { parts, layout, job } = plan(night);
  const pack = readLight(file);
  if (pack.fingerprint !== job.fingerprint) throw new Error('照合値が違います');
  useLight(pack);
  const r = new THREE.WebGLRenderer({ antialias: false });
  r.shadowMap.enabled = true;
  r.setSize(w, h, false);
  const scene = new THREE.Scene();
  // 二重に足していないかを見るため、今までの環境光・空の光もわざと点けておく（焼いた光の面では効かないはず）
  scene.add(new THREE.AmbientLight('#ffffff', 1), new THREE.HemisphereLight('#ffffff', '#ffffff', 1));
  const white = new THREE.Scene();
  white.background = new THREE.Color('#ffffff');
  scene.environment = new THREE.PMREMGenerator(r).fromScene(white).texture;
  const c = job.conditions;
  if (!night) {
    const s = new THREE.DirectionalLight(new THREE.Color(...c.sun.color), c.sun.e);
    s.position.set(2, 1.2, 2.5).addScaledVector(new THREE.Vector3(...c.sun.dir), 12);
    s.target.position.set(2, 1.2, 2.5);
    s.castShadow = true;
    s.shadow.mapSize.set(4096, 4096);
    Object.assign(s.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 25 });
    s.shadow.bias = -0.0004;
    scene.add(s, s.target);
  }
  parts.forEach((p, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3));
    g.setAttribute('bakeUv', new THREE.BufferAttribute(layout.uv[i], 3));
    g.computeVertexNormals();
    const m = patchRoomProbe(new THREE.MeshStandardMaterial({ color: new THREE.Color(...(p.key === 'int.accent' ? RED : WHITE)), roughness: 1, metalness: 0, side: THREE.DoubleSide }), true);
    // 艶を無くして、光の量だけを比べる（Blender の側も拡散だけ）
    const before = m.onBeforeCompile;
    m.onBeforeCompile = (sh, rr) => {
      before.call(m, sh, rr);
      sh.fragmentShader = sh.fragmentShader.replace('vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;', 'vec3 totalSpecular = vec3( 0.0 );').replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\tmaterial.specularColor = vec3( 0.0 ); material.specularF90 = 0.0;');
    };
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  });
  const camera = new THREE.PerspectiveCamera(cam.fov, w / h, 0.05, 50);
  camera.position.fromArray(cam.pos);
  camera.lookAt(new THREE.Vector3(...(cam.target as [number, number, number])));
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType });
  r.setRenderTarget(rt);
  r.render(scene, camera);
  const px = new Float32Array(w * h * 4);
  r.readRenderTargetPixels(rt, 0, 0, w, h, px);
  const out: number[] = [];
  for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) out.push(+px[(y * w + x) * 4 + k].toFixed(5));
  r.dispose();
  useLight(null);
  return out;
}
