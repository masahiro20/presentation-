/**
 * 洗面・浴室の鏡に、部屋をはっきり映す（書き出す 1 枚だけ）。
 *
 * ふだんの鏡は、部屋の映り込み（roomProbe.ts。低い解像度のキューブマップ）で描いていて、灰緑の平らな面に見えていた。
 * 絵を書き出すとき（Viewer.capture）だけ、鏡の面で折り返したカメラでもう 1 回描き、その絵を鏡の面に貼る。
 * 画面で動かしている間・止まった 1 コマには使わない（描画の回数は増えない）。鏡が写っていないカットでも描かない。
 *
 * 鏡の面は、出来上がった形（素材キー f.mirror の三角形）から見つける。同じ平面の鏡（2 連の丸い鏡など）は 1 回で済む。
 * 向きの違う鏡が 2 面写るときは、画面に大きく写る 1 面だけに効かせる。globalThis.__NO_PLANAR_MIRROR = true で切る
 */
import * as THREE from 'three';

export const planarMirrorUniforms = {
  planarMirrorOn: { value: 0 },
  planarMirrorMap: { value: null as THREE.Texture | null },
  /** ワールド座標 → 貼る絵の座標 */
  planarMirrorMatrix: { value: new THREE.Matrix4() },
  /** 鏡の平面（法線 xyz・定数 w。法線はカメラの側） */
  planarMirrorPlane: { value: new THREE.Vector4() },
};

/** 鏡の素材に、貼る絵を足す（materials.ts の f.mirror。patchRoomProbe より先に呼ぶ） */
export function patchPlanarMirror<T extends THREE.MeshStandardMaterial>(m: T): T {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (shader, renderer) => {
    prev?.call(m, shader, renderer);
    Object.assign(shader.uniforms, planarMirrorUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMirrorWP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n\tvMirrorWP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMirrorWP;\nuniform float planarMirrorOn;\nuniform sampler2D planarMirrorMap;\nuniform mat4 planarMirrorMatrix;\nuniform vec4 planarMirrorPlane;')
      // 鏡の銀の色（わずかに緑）を掛けて貼る。面から 1cm 以内だけ（鏡の小口・別の向きの鏡には貼らない）
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `if ( planarMirrorOn > 0.5 && abs( dot( planarMirrorPlane.xyz, vMirrorWP ) + planarMirrorPlane.w ) < 0.01 ) {
		vec4 mq = planarMirrorMatrix * vec4( vMirrorWP, 1.0 );
		outgoingLight = texture2D( planarMirrorMap, mq.xy / mq.w ).rgb * vec3( 0.93, 0.95, 0.94 );
	}
	#include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|planarMirror';
  return m;
}

export interface MirrorPlane {
  plane: THREE.Plane;
  /** 画面に写る大きさの目安（見かけの面積の合計） */
  weight: number;
}

/**
 * カメラに写っている鏡の平面を、大きく写る順に返す。
 * @param hidden 点までの間に壁があるか（隣の部屋の鏡を数えない）
 */
export function mirrorPlanesInView(root: THREE.Object3D, camera: THREE.Camera, hidden: (p: THREE.Vector3) => boolean): MirrorPlane[] {
  camera.updateMatrixWorld();
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const found: MirrorPlane[] = [];
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const n = new THREE.Vector3();
  const c = new THREE.Vector3();
  const q = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.matKey !== 'f.mirror') return;
    const pos = m.geometry.getAttribute('position');
    const index = m.geometry.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(pos, index ? index.getX(i + k) : i + k).applyMatrix4(m.matrixWorld);
      n.subVectors(v[1], v[0]).cross(q.subVectors(v[2], v[0]));
      const area = n.length() / 2;
      if (area < 1e-5) continue;
      n.divideScalar(area * 2);
      // 鏡は壁に立っている面だけ（上下の小口は見ない）
      if (Math.abs(n.y) > 0.05) continue;
      c.copy(v[0]).add(v[1]).add(v[2]).divideScalar(3);
      const d = q.subVectors(eye, c).dot(n);
      if (d < 0.03) continue;
      // 三角形のどこか（頂点・真ん中）が画面に入っていること
      const seen = [c, ...v].some((p) => {
        const s = q.copy(p).applyMatrix4(vp);
        return Math.abs(s.x) < 1 && Math.abs(s.y) < 1 && s.z < 1 && s.z > -1;
      });
      if (!seen) continue;
      const dist = eye.distanceTo(c);
      const w = (area * (d / dist)) / (dist * dist);
      const at = found.find((f) => f.plane.normal.dot(n) > 0.9995 && Math.abs(f.plane.distanceToPoint(c)) < 0.004);
      if (at) at.weight += hidden(c) ? 0 : w;
      else found.push({ plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n.clone(), c.clone()), weight: hidden(c) ? 0 : w });
    }
  });
  // 小口（幅 1cm の面）・ごく小さく写る鏡は数えない
  return found.filter((f) => f.weight > 0.01).sort((a, b) => b.weight - a.weight);
}

/** 平面で折り返したカメラ（鏡の面より手前を切り落とす。レンズのずらし・縦横比は元のカメラのまま）と、貼る絵の座標の行列 */
export function mirroredCamera(camera: THREE.PerspectiveCamera, plane: THREE.Plane, out: THREE.PerspectiveCamera, matrix: THREE.Matrix4): void {
  camera.updateMatrixWorld();
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const rot = new THREE.Matrix4().extractRotation(camera.matrixWorld);
  const fwd = new THREE.Vector3(0, 0, -1).applyMatrix4(rot);
  const flip = (p: THREE.Vector3) => p.addScaledVector(plane.normal, -2 * plane.distanceToPoint(p));
  const target = flip(eye.clone().add(fwd));
  out.position.copy(flip(eye.clone()));
  out.up.set(0, 1, 0).applyMatrix4(rot).reflect(plane.normal);
  out.lookAt(target);
  out.near = camera.near;
  out.far = camera.far;
  out.layers.mask = camera.layers.mask;
  out.updateMatrixWorld();
  out.projectionMatrix.copy(camera.projectionMatrix);
  matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(out.projectionMatrix).multiply(out.matrixWorldInverse);
  // 手前の切り口を鏡の面に合わせる（鏡の裏の壁・隣の部屋を描かない）。three.js の Reflector と同じ求め方
  const p = plane.clone().applyMatrix4(out.matrixWorldInverse);
  const e = out.projectionMatrix.elements;
  const clip = new THREE.Vector4(p.normal.x, p.normal.y, p.normal.z, p.constant);
  const w = new THREE.Vector4((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
  clip.multiplyScalar(2 / clip.dot(w));
  e[2] = clip.x;
  e[6] = clip.y;
  e[10] = clip.z + 1;
  e[14] = clip.w;
  out.projectionMatrixInverse.copy(out.projectionMatrix).invert();
}

/**
 * 鏡に映る絵を描いて、素材に渡す。描いたら true。render（本番の 1 枚）のあとで必ず endPlanarMirror を呼ぶ。
 * @param size 書き出す絵の大きさ（映る絵は、長い辺 1600 まで）
 */
export function beginPlanarMirror(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, root: THREE.Object3D, hidden: (p: THREE.Vector3) => boolean, size: { w: number; h: number }): THREE.WebGLRenderTarget | null {
  if ((globalThis as { __NO_PLANAR_MIRROR?: boolean }).__NO_PLANAR_MIRROR) return null;
  const top = mirrorPlanesInView(root, camera, hidden)[0];
  if (!top) return null;
  const k = Math.min(1, 1600 / Math.max(size.w, size.h));
  const U = planarMirrorUniforms;
  const rt = new THREE.WebGLRenderTarget(Math.round(size.w * k), Math.round(size.h * k), { type: THREE.HalfFloatType, samples: 4 });
  const cam = new THREE.PerspectiveCamera();
  mirroredCamera(camera, top.plane, cam, U.planarMirrorMatrix.value);
  const prev = renderer.getRenderTarget();
  U.planarMirrorOn.value = 0;
  try {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(scene, cam);
  } finally {
    renderer.setRenderTarget(prev);
  }
  U.planarMirrorMap.value = rt.texture;
  U.planarMirrorPlane.value.set(top.plane.normal.x, top.plane.normal.y, top.plane.normal.z, top.plane.constant);
  U.planarMirrorOn.value = 1;
  return rt;
}

export function endPlanarMirror(rt: THREE.WebGLRenderTarget | null): void {
  planarMirrorUniforms.planarMirrorOn.value = 0;
  planarMirrorUniforms.planarMirrorMap.value = null;
  rt?.dispose();
}
