/** つまみの重ね合わせ（overlay.ts）と 3D の行き来 */
import * as THREE from 'three';
import type { EN } from '../../sun/plannedHouse';
import { previewMatrix, type PlaceBox } from '../../sun/placeMath';
import type { PlaceView, XY } from './overlay';

export interface View3dOptions {
  host: HTMLElement;
  canvas: HTMLElement;
  /** 今のカメラ（回している間は回し始めのカメラを返してもよい） */
  camera: () => THREE.Camera;
  /** 画面の点を地面へ落とすときのカメラ（既定は camera） */
  rayCamera?: () => THREE.Camera;
  /** 家の足元の高さ（ワールドの y） */
  groundY: () => number;
  toWorld: (e: number, n: number, y: number) => THREE.Vector3;
  fromWorld: (p: THREE.Vector3) => EN;
}

/** これより遠い地面はつかめない（地平線のすぐ下で 1 px が何百 m にもなる） */
const FAR_M = 1500;

export interface View3d extends PlaceView {
  /** 高さ y の水平面での東・北 */
  at(clientX: number, clientY: number, y: number): EN | null;
}

export function view3d(o: View3dOptions): View3d {
  const rc = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const v = new THREE.Vector3();
  const at = (x: number, y: number, h: number): EN | null => {
    const r = o.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const cam = (o.rayCamera ?? o.camera)();
    cam.updateMatrixWorld();
    rc.setFromCamera(ndc, cam);
    const hit = rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -h), new THREE.Vector3());
    return hit && hit.distanceTo(rc.ray.origin) < FAR_M ? o.fromWorld(hit) : null;
  };
  return {
    host: o.host,
    project(p: EN, up = 0): XY | null {
      const cam = o.camera();
      cam.updateMatrixWorld();
      v.copy(o.toWorld(p.e, p.n, o.groundY() + up)).applyMatrix4(cam.matrixWorldInverse);
      // カメラの後ろは投影が裏返る
      if (v.z > -0.1) return null;
      v.applyMatrix4(cam.projectionMatrix);
      const c = o.canvas.getBoundingClientRect();
      const s = o.host.getBoundingClientRect();
      return { x: c.left - s.left + ((v.x + 1) / 2) * c.width, y: c.top - s.top + ((1 - v.y) / 2) * c.height };
    },
    unproject: (x, y) => at(x, y, o.groundY()),
    at,
  };
}

/** 動かしている間、家のメッシュだけを付いてこさせる（作り直すのは離したときの 1 回だけ） */
export class MeshPreview {
  private items: { o: THREE.Object3D; base: THREE.Matrix4; auto: boolean }[] = [];
  constructor(
    private readonly before: PlaceBox,
    objs: readonly THREE.Object3D[],
    private readonly toWorld: (e: number, n: number) => { x: number; z: number },
  ) {
    this.items = objs.map((o) => {
      o.updateMatrix();
      return { o, base: o.matrix.clone(), auto: o.matrixAutoUpdate };
    });
  }
  apply(b: PlaceBox): void {
    const m = new THREE.Matrix4().fromArray(previewMatrix(this.before, b, this.toWorld));
    for (const it of this.items) {
      it.o.matrixAutoUpdate = false;
      it.o.matrix.multiplyMatrices(m, it.base);
      it.o.matrixWorldNeedsUpdate = true;
    }
  }
  restore(): void {
    for (const it of this.items) {
      it.o.matrix.copy(it.base);
      it.o.matrixAutoUpdate = it.auto;
      it.o.matrixWorldNeedsUpdate = true;
    }
  }
}
