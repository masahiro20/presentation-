/**
 * 天井の凹み（カーテンBOX・折上げ天井。Floor.ceilingRecesses）の 3D: 天井の面に穴をあけ、その上に天井の面と側面を張る。
 * 図面に間接照明と書いてある凹みだけ、中に光の線を入れる。
 */
import * as THREE from 'three';
import type { CeilingRecess, Floor, Room } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const mid = (c: CeilingRecess) => ({ x: (c.minX + c.maxX) / 2, y: (c.minY + c.maxY) / 2 });

/** その部屋の天井にある凹み。上が吹抜・階段で天井の無い所（voids）に掛かるものは除く */
export function recessesIn(f: Floor, r: Room, voids: { minX: number; minY: number; maxX: number; maxY: number }[]): CeilingRecess[] {
  if (!f.ceilingRecesses?.length) return [];
  return f.ceilingRecesses.filter((c) => pointInPolygon(mid(c), r.polygon) && !voids.some((v) => Math.min(v.maxX, c.maxX) - Math.max(v.minX, c.minX) > 60 && Math.min(v.maxY, c.maxY) - Math.max(v.minY, c.minY) > 60));
}

/** その点（mm）が、描かれた凹みの中か（80mm までの外れは中とみなす） */
export const recessAt = (f: Floor, x: number, y: number) => !!f.ceilingRecesses?.some((c) => x > c.minX - 80 && x < c.maxX + 80 && y > c.minY - 80 && y < c.maxY + 80);

/** 凹みの上の面（天井の仕上げ）と 4 つの側面。y = 天井の面の高さ (m)、max = 上の床・屋根までに上げられる高さ (m) */
export function buildCeilingRecess(mb: MeshBuilder, key: string, c: CeilingRecess, y: number, max: number, all: CeilingRecess[]) {
  const h = Math.max(0.03, Math.min(c.depth * MM, max));
  const [x0, x1, z0, z1] = [c.minX * MM, c.maxX * MM, c.minY * MM, c.maxY * MM];
  const top = y + h;
  mb.quad(key, V(x0, top, z0), V(x1, top, z0), V(x1, top, z1), V(x0, top, z1), V(1, 0, 0), V(0, 0, 1));
  // 角で続く隣の凹みに開いている辺には、側面を張らない
  const open = (x: number, z: number) => all.some((q) => q !== c && x / MM > q.minX - 5 && x / MM < q.maxX + 5 && z / MM > q.minY - 5 && z / MM < q.maxY + 5);
  const T = 0.01;
  const face = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number) => {
    // 隣の凹みに開いている区間を除いて張る（50mm 刻み）
    const L = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.round(L / 0.05));
    let from = -1;
    for (let i = 0; i <= n; i++) {
      const k = (i + 0.5) / n;
      const shut = i < n && !open(ax + (bx - ax) * k - nx * 0.02, az + (bz - az) * k - nz * 0.02);
      if (shut && from < 0) from = i / n;
      if (!shut && from >= 0) {
        const m = (from + i / n) / 2;
        const len = (i / n - from) * L;
        mb.box(key, V(ax + (bx - ax) * m - (nx * T) / 2, y - 0.001, az + (bz - az) * m - (nz * T) / 2), V((bx - ax) / L, 0, (bz - az) / L), len, h + 0.001, T);
        from = -1;
      }
    }
  };
  face(x0, z0, x1, z0, 0, 1);
  face(x0, z1, x1, z1, 0, -1);
  face(x0, z0, x0, z1, 1, 0);
  face(x1, z0, x1, z1, -1, 0);
  if (c.light) {
    // 光の線は、部屋側の側面の裏に隠れる向き（幅の中央）に、上の面へ付ける
    const along = x1 - x0 >= z1 - z0;
    const L = Math.max(x1 - x0, z1 - z0) - 0.1;
    mb.box('f.cove', V((x0 + x1) / 2, top - 0.02, (z0 + z1) / 2), along ? V(1, 0, 0) : V(0, 0, 1), L, 0.012, 0.03);
  }
}
