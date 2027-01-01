/**
 * 決めの 1 枚に渡す、画面の素材の絵（スイッチ heroShot）。
 *
 * Blender に写真や割付の計算を渡す代わりに、同じカメラから見た「面の色・粗さと金属・面の向き・距離」を画面で描いて渡す。
 * Blender は、カメラから直接見える面だけこの絵を使い、光の計算（影・照り返し・映り込み）は形と平均の色で行う。
 * → 板の割付・目地・木目が、歩く画面と 1 画素まで同じになる（素材を 2 か所で作らない）。
 */
import * as THREE from 'three';
import { shotUniforms } from '../scene/roomProbe';
import { SEGMENTS } from '../scene/passes';
import type { Viewer } from '../scene/viewer';

export type ShotPass = 'albedo' | 'rough' | 'normalHi' | 'normalLo' | 'dist' | 'segment';
const PASS: Record<Exclude<ShotPass, 'segment'>, number> = { albedo: 1, rough: 2, normalHi: 3, normalLo: 4, dist: 5 };

/** 輪郭の照らし合わせに使う塗り分け。素材 ID（passes.ts）と同じ色。その他は暗い灰色 */
export const segmentColor = (key: string) => SEGMENTS.find((s) => s.test(key))?.color ?? '#202020';

export interface ShotImages {
  width: number;
  height: number;
  /** 上の行から。RGBA */
  data: Record<ShotPass, Uint8Array>;
}

/** objects = 描く部品。glass = ガラス（色の絵では外し、塗り分けでは出す） */
export function drawShotPasses(v: Viewer, objects: THREE.Mesh[], glass: (m: THREE.Mesh) => boolean, width: number, height: number): ShotImages {
  const { renderer, scene, camera } = v;
  const keep = { target: renderer.getRenderTarget(), bg: scene.background, fog: scene.fog, aspect: camera.aspect, clip: renderer.clippingPlanes, auto: renderer.shadowMap.autoUpdate, tm: renderer.toneMapping, color: new THREE.Color(), alpha: renderer.getClearAlpha() };
  renderer.getClearColor(keep.color);
  const rt = new THREE.WebGLRenderTarget(width, height, { samples: 0, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const hidden: THREE.Object3D[] = [];
  const lights: THREE.Object3D[] = [];
  const show = new Set<THREE.Object3D>(objects);
  const glasses = objects.filter(glass);
  const mats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const flat = new Map<string, THREE.MeshBasicMaterial>();
  const sides = new Set<THREE.Material>();
  const solid = new Set<THREE.Material>();
  const out = {} as ShotImages['data'];
  try {
    scene.traverse((o) => {
      const any = o as THREE.Mesh & THREE.Line & THREE.Sprite & THREE.Points;
      if ((any.isMesh || any.isLine || any.isSprite || any.isPoints) && o.visible && !show.has(o)) {
        // 子を持つ部品もあるので、消すのではなく、描く層から外す
        hidden.push(o);
        o.layers.disable(0);
      }
    });
    for (const name of ['skydome', 'studioSky', 'photoSky', 'photoHaze']) {
      const sky = scene.getObjectByName(name);
      if (sky?.visible) {
        lights.push(sky);
        sky.visible = false;
      }
    }
    // 光の計算は要らないので、灯りを全部外す（影の画像の用意ができていなくても描ける）
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight && o.visible) {
        lights.push(o);
        o.visible = false;
      }
    });
    scene.background = null;
    scene.fog = null;
    renderer.clippingPlanes = [];
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.autoUpdate = false;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const draw = (name: ShotPass) => {
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);
      const px = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, width, height, px);
      const up = new Uint8Array(px.length);
      for (let y = 0; y < height; y++) up.set(px.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
      out[name] = up;
    };
    // 照明の傘の裏のように、歩く画面では表だけ描く家具も、Blender と同じく裏まで描く（描かないと、裏の所に後ろの葉の色が写る）
    for (const o of objects)
      for (const m of [o.material].flat())
        if (/^f\./.test(String(o.userData.matKey ?? '')) && m.side === THREE.FrontSide) {
          m.side = THREE.DoubleSide;
          m.needsUpdate = true;
          sides.add(m);
        }
    for (const g of glasses) g.layers.disable(0);
    // 曇りガラスは、後ろの物と混ぜずに、それ自体の色で描く
    for (const o of objects)
      for (const m of [o.material].flat())
        if (/glassFrosted/.test(String(o.userData.matKey ?? '')) && m.transparent) {
          m.transparent = false;
          solid.add(m);
        }
    for (const [name, n] of Object.entries(PASS) as [ShotPass, number][]) {
      shotUniforms.shotPass.value = n;
      draw(name);
    }
    shotUniforms.shotPass.value = 0;
    // 輪郭の照らし合わせ用の塗り分け。葉は透けた所の形が合わないので、両方で外す
    for (const g of glasses) g.layers.enable(0);
    for (const m of objects) {
      const key = String(m.userData.matKey ?? '');
      if (/leaf/i.test(key) || (m as THREE.InstancedMesh).isInstancedMesh) {
        m.layers.disable(0);
        hidden.push(m);
        continue;
      }
      const c = segmentColor(key);
      if (!flat.has(c)) flat.set(c, new THREE.MeshBasicMaterial({ color: new THREE.Color().setStyle(c, THREE.LinearSRGBColorSpace), side: THREE.DoubleSide, fog: false, toneMapped: false }));
      mats.set(m, m.material);
      m.material = flat.get(c)!;
    }
    draw('segment');
  } finally {
    shotUniforms.shotPass.value = 0;
    for (const [m, mat] of mats) m.material = mat;
    for (const m of solid) m.transparent = true;
    for (const m of sides) {
      m.side = THREE.FrontSide;
      m.needsUpdate = true;
    }
    for (const o of [...hidden, ...glasses]) o.layers.enable(0);
    for (const o of lights) o.visible = true;
    for (const m of flat.values()) m.dispose();
    rt.dispose();
    renderer.setRenderTarget(keep.target);
    renderer.setClearColor(keep.color, keep.alpha);
    renderer.clippingPlanes = keep.clip;
    renderer.toneMapping = keep.tm;
    renderer.shadowMap.autoUpdate = keep.auto;
    scene.background = keep.bg;
    scene.fog = keep.fog;
    camera.aspect = keep.aspect;
    camera.updateProjectionMatrix();
    v.invalidate();
  }
  return { width, height, data: out };
}

/** PNG（可逆）にして base64 に */
export async function toPng(px: Uint8Array, width: number, height: number): Promise<string> {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const d = new ImageData(new Uint8ClampedArray(px), width, height);
  for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255;
  c.getContext('2d')!.putImageData(d, 0, 0);
  return c.toDataURL('image/png').split(',')[1];
}
