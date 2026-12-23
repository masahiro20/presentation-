/**
 * のっぺりした壁: ある立ち位置から見た建物のうち、窓・戸・壁の折れ目や段差が 1 つも無い、いちばん大きな四角の割合。
 * 窓の少ない面を正面から大写しにした絵は、この値が大きい（外観のカット選び exteriorPick.ts が避けるのに使う）。
 *
 * 建物の見かけの範囲を升目に分けて、1 升に 1 本ずつ光線を飛ばす。視線が水平の構図（縦の線がまっすぐ）では、
 *  - 上下に隣り合う升は、同じ壁なら同じ奥行き
 *  - 左右に並ぶ升は、同じ壁なら奥行きの逆数が等しい間隔で変わる
 * ので、そこから外れた升が、壁の角・段差・軒・バルコニーになる。
 */
import * as THREE from 'three';
import type { RayFn } from './shotFrame';

export interface BlankQuad {
  /** 開口の四隅 */
  corners: THREE.Vector3[];
}

const COLS = 40;
const ROWS = 22;
/** この奥行きの差（m）から、壁の折れ目・段差に数える */
const STEP = 0.15;

/** 窓も折れ目も無い、いちばん大きな四角が、建物の見かけの面積に占める割合（0〜1）。width = その四角が画面に占める割合 */
export function wallBlank(ray: RayFn, view: { pos: THREE.Vector3; target: THREE.Vector3; fov: number }, hull: THREE.Vector3[], quads: BlankQuad[], aspect = 16 / 9, groundAt: (x: number, z: number) => number = () => 0): { blank: number; frame: number } {
  const { pos } = view;
  const fwd = view.target.clone().sub(pos).setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const flat = (p: THREE.Vector3) => {
    const r = p.clone().sub(pos);
    const z = r.dot(fwd);
    return z > 0.3 ? { u: r.dot(right) / z, v: r.y / z } : null;
  };
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of hull) {
    const q = flat(p);
    if (!q) continue;
    u0 = Math.min(u0, q.u);
    u1 = Math.max(u1, q.u);
    v0 = Math.min(v0, q.v);
    v1 = Math.max(v1, q.v);
  }
  if (!(u1 > u0) || !(v1 > v0)) return { blank: 0, frame: 0 };
  const du = (u1 - u0) / COLS;
  const dv = (v1 - v0) / ROWS;
  const z = new Float32Array(COLS * ROWS);
  const d = new THREE.Vector3();
  let n = 0;
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) {
      d.copy(fwd).addScaledVector(right, u0 + (i + 0.5) * du);
      d.y += v0 + (j + 0.5) * dv;
      const len = d.length();
      const t = ray(pos, d.divideScalar(len), 80);
      // 地面の下（地下階の壁・基礎）は写らない
      if (t >= 79.9 || pos.y + d.y * t < groundAt(pos.x + d.x * t, pos.z + d.z * t)) continue;
      z[j * COLS + i] = t / len;
      n++;
    }
  if (!n) return { blank: 0, frame: 0 };
  const free = new Uint8Array(COLS * ROWS);
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) {
      const k = j * COLS + i;
      const a = z[k];
      if (!a) continue;
      if (j > 0 && Math.abs(z[k - COLS] - a) > STEP) continue;
      if (i > 0 && !z[k - 1]) continue;
      if (i > 1 && z[k - 2]) {
        const w = 2 / z[k - 1] - 1 / z[k - 2];
        if (w <= 0 || Math.abs(1 / w - a) > STEP) continue;
      }
      free[k] = 1;
    }
  for (const q of quads) {
    const c = q.corners.map(flat);
    if (c.some((p) => !p)) continue;
    const us = c.map((p) => (p!.u - u0) / du);
    const vs = c.map((p) => (p!.v - v0) / dv);
    const at = (x: number, m: number) => Math.max(0, Math.min(m - 1, Math.floor(x)));
    for (let j = at(Math.min(...vs), ROWS); j <= at(Math.max(...vs), ROWS); j++) for (let i = at(Math.min(...us), COLS); i <= at(Math.max(...us), COLS); i++) free[j * COLS + i] = 0;
  }
  // いちばん大きな四角（升の数）
  const h = new Int32Array(COLS);
  let most = 0;
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) h[i] = free[j * COLS + i] ? h[i] + 1 : 0;
    for (let i = 0; i < COLS; i++) {
      let low = h[i];
      for (let e = i; e < COLS && low > 0; e++) {
        low = Math.min(low, h[e]);
        most = Math.max(most, low * (e - i + 1));
      }
    }
  }
  const tan = Math.tan((view.fov * Math.PI) / 360);
  return { blank: most / n, frame: (most * du * dv) / (4 * tan * tan * aspect) };
}
