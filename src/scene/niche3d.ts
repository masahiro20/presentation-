/**
 * ニッチ（壁のくぼみ。Floor.niches）の 3D: 壁に、くぼみの高さの分だけ穴をあけ（壁の側は開口として切る）、奥に壁の残りの厚みを張る。
 * 窓・戸と重なる所、壁の端に掛かる所には作らない。くぼみは壁の厚みの中で止め、裏の部屋へは抜けない。
 */
import * as THREE from 'three';
import type { Wall } from '../core/types';
import type { NicheCut } from '../core/niche';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;
/** 奥に残す壁の厚み (mm) */
const BACK = 25;
/** くぼみの奥の板。shell = 立てた壁の天端と両面の仕上げ */
export function buildNiche(mb: MeshBuilder, w: Wall, { niche: n, op }: NicheCut, fl: number, shell: { top: number; kPlus: string; kMinus: string }) {
  const height = Math.min(op.height * MM, shell.top - fl - op.sill * MM);
  if (height < 0.05) return;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  // 奥の向きは、壁の + の面（法線 −uy, ux）の側か
  const sg = -u.y * n.dir.x + u.x * n.dir.y > 0 ? 1 : -1;
  const thick = Math.max(BACK, w.thickness - n.depth);
  const off = sg * (w.thickness / 2 - thick / 2);
  const c = (op.t0 + op.t1) / 2;
  const at = new THREE.Vector3((w.a.x + u.x * c - u.y * off) * MM, fl + op.sill * MM, (w.a.y + u.y * c + u.x * off) * MM);
  mb.box([shell.kPlus, shell.kMinus, null, null, null, null], at, new THREE.Vector3(u.x, 0, u.y), (op.t1 - op.t0) * MM, height, thick * MM, { start: 0.0015, end: 0.0015, bottom: 0.0015, top: 0.0015 });
}
