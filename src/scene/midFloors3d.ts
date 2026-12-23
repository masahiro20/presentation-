/**
 * 途中の高さの床（core/midLevels.ts）の 3D: 床の板・縁の手すり・まわりの側面（形は core/midGeometry.ts）。
 * 階段そのものは building.ts の buildStairs が、途中の床の高さから・高さまで立てる。
 */
import * as THREE from 'three';
import type { BuildingModel, Floor, Vec2 } from '../core/types';
import { MID_FLOOR_THICK, midBox, midLevelsOf, midOffset } from '../core/midLevels';
import { midGuards, midSides } from '../core/midGeometry';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;

export function buildMidFloors(mb: MeshBuilder, model: BuildingModel, f: Floor, host: { floorKey: string; guard: (pts: THREE.Vector3[], y: number) => void }): void {
  const up = model.floors[model.floors.indexOf(f) + 1];
  if (!up) return;
  const y0 = f.elevation * MM;
  const y1 = up.elevation * MM;
  const V = (p: Vec2, h: number) => new THREE.Vector3(p.x * MM, h, p.y * MM);
  for (const m of midLevelsOf(f)) {
    const y = y0 + midOffset(m, up.elevation - f.elevation) * MM;
    const bb = midBox(m.polygon);
    mb.aabb('int.ceiling', V({ x: bb.minX, y: bb.minY }, y - MID_FLOOR_THICK * MM), V({ x: bb.maxX, y: bb.maxY }, y - 0.004));
    mb.polygon(host.floorKey, m.polygon.map((p) => V(p, y)), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1));
    for (const g of midGuards(model, f, m)) host.guard(g.map((p) => V(p, y)), y);
    for (const s of midSides(model, f, m)) {
      sideWall(mb, V(s.a, y0 + s.low * MM), V(s.b, y0 + (s.lowB ?? s.low) * MM), y1 - 0.001, s.thickness * MM);
    }
  }
}

/** 上端が水平で、下端が a から b へ斜めの壁（a・b は下端の芯。水平なら直方体） */
function sideWall(mb: MeshBuilder, a: THREE.Vector3, b: THREE.Vector3, top: number, t: number): void {
  const d = b.clone().sub(a).setY(0);
  const L = d.length();
  d.normalize();
  if (Math.abs(a.y - b.y) < 0.002) {
    mb.box('int.wall', a.clone().add(b).multiplyScalar(0.5).setY(Math.min(a.y, b.y)), d, L, top - Math.min(a.y, b.y), t);
    return;
  }
  const n = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).multiplyScalar(t / 2);
  const at = (p: THREE.Vector3, side: number, y: number) => p.clone().addScaledVector(n, side).setY(y);
  // 0〜3 = 下端（a の左・b の左・b の右・a の右）、4〜7 = 上端
  const c = [at(a, -1, a.y), at(b, -1, b.y), at(b, 1, b.y), at(a, 1, a.y), at(a, -1, top), at(b, -1, top), at(b, 1, top), at(a, 1, top)];
  for (const [i, j, k, l] of [[3, 2, 6, 7], [1, 0, 4, 5], [4, 7, 6, 5], [0, 1, 2, 3], [0, 3, 7, 4], [2, 1, 5, 6]]) mb.quad('int.wall', c[i], c[j], c[k], c[l]);
  mb.capConvex('int.wall', c, [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]);
}
