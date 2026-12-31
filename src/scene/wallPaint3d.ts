/**
 * 外壁の塗り分け（core/wallPaints）を、出来上がった外壁の面に付ける。壁・屋根の立て方は変えず、面を階と箱の境で切って、材料のキーだけを替える。
 * 立面図から読んだ張り分け（facadeZones3d）とテイストのアクセントより、人が画面で決めた色を優先する。
 */
import * as THREE from 'three';
import type { BuildingModel } from '../core/types';
import { finishAt, hasPaints, PAINT_LAP } from '../core/wallPaints';
import { paintKey } from '../coordinate/wallPaint';
import { splitPoly, type FacePoly } from './facadeZones3d';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;
const SKIN = /^ext\.(wall|wallTop|accent(:zone[\w-]*)?|fascia:low)$/;

/** 塗った面積（㎡）を返す */
export function paintWalls(mb: MeshBuilder, model: BuildingModel): number {
  if (!hasPaints(model)) return 0;
  // 切る面: 階の境（床の厚みの下）と、箱の縁
  const planes: { n: THREE.Vector3; d: number }[] = model.floors.filter((f) => f.level > 1).map((f) => ({ n: new THREE.Vector3(0, 1, 0), d: (f.elevation - PAINT_LAP) * MM }));
  for (const p of model.wallPaints ?? [])
    p.loop?.forEach((a, i) => {
      const b = p.loop![(i + 1) % p.loop!.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 1) return;
      const n = new THREE.Vector3(-(b.y - a.y) / L, 0, (b.x - a.x) / L);
      const d = (a.x * n.x + a.y * n.z) * MM;
      if (!planes.some((q) => Math.abs(q.n.dot(n)) > 0.9999 && Math.abs(q.d - d * Math.sign(q.n.dot(n))) < 1e-3)) planes.push({ n, d });
    });
  let area = 0;
  for (const key of mb.keys().filter((k) => SKIN.test(k))) {
    const src = mb.take(key);
    const out = new Map<string, { pos: number[]; nor: number[]; uv: number[] }>();
    for (let i = 0; i < src.pos.length; i += 9) {
      let polys: FacePoly[] = [
        [0, 1, 2].map((k) => ({
          p: new THREE.Vector3(src.pos[i + k * 3], src.pos[i + k * 3 + 1], src.pos[i + k * 3 + 2]),
          n: new THREE.Vector3(src.nor[i + k * 3], src.nor[i + k * 3 + 1], src.nor[i + k * 3 + 2]),
          u: src.uv[(i / 3 + k) * 2],
          v: src.uv[(i / 3 + k) * 2 + 1],
        })),
      ];
      for (const { n, d } of planes)
        polys = polys.flatMap((q) => {
          const s = q.map((v) => v.p.dot(n) - d);
          if (Math.min(...s) > -1e-3 || Math.max(...s) < 1e-3) return [q];
          return splitPoly(q, (p) => p.dot(n) - d).filter((x) => x.length >= 3);
        });
      for (const q of polys) {
        const c = q.reduce((s, v) => s.add(v.p), new THREE.Vector3()).multiplyScalar(1 / q.length);
        const h = Math.hypot(q[0].n.x, q[0].n.z);
        const n = h > 0.5 ? { x: q[0].n.x / h, y: q[0].n.z / h } : { x: 0, y: 0 };
        const fin = finishAt(model, { x: c.x / MM, y: c.z / MM }, n, c.y / MM);
        const k = fin ? paintKey(fin) : key;
        let b = out.get(k);
        if (!b) out.set(k, (b = { pos: [], nor: [], uv: [] }));
        for (let j = 1; j + 1 < q.length; j++) {
          if (fin) area += q[j].p.clone().sub(q[0].p).cross(q[j + 1].p.clone().sub(q[0].p)).length() / 2;
          for (const v of [q[0], q[j], q[j + 1]]) {
            b.pos.push(v.p.x, v.p.y, v.p.z);
            b.nor.push(v.n.x, v.n.y, v.n.z);
            b.uv.push(v.u, v.v);
          }
        }
      }
    }
    for (const [k, b] of out) mb.put(k, b);
  }
  return area;
}
