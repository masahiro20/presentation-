/**
 * 下屋のパラペット（Wall.parapets。立面図から読んだ範囲と高さ: parser/elevationParapet）の 3D。
 * 外壁の天端から上へ同じ外壁で立ち上げ、笠木を載せる。下屋の屋根の縁は、立ち上がりの壁の中で止める
 */
import * as THREE from 'three';
import { insideLoops } from '../core/geometry';
import type { Floor, RoofHigh, Vec2, Wall } from '../core/types';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;
/** 屋根の縁を止める位置（壁の外面から内側へ mm） */
const INSIDE = 30;
const COPING_MM = 40;
/** 外壁の天端への重ね（m） */
const LAP = 0.05;

const lengthOf = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

/** 壁の天端 wallTopM（m）の上に、読んだ範囲の立ち上がりを足す。extT = 外壁の標準の厚み（m。屋根の下の立ち上がりの厚み）。返り値: いちばん高い所（m） */
export function buildParapets(mb: MeshBuilder, f: Floor, wallTopM: number, extT: number): number {
  let maxY = 0;
  for (const w of f.walls) {
    const L = lengthOf(w);
    for (const p of w.parapets ?? []) {
      const [t0, t1] = [Math.max(0, p.t0), Math.min(L, p.t1)];
      const top = (f.elevation + p.topMm) * MM;
      if (!w.exterior || t1 - t0 < 50 || top - wallTopM < 0.1) continue;
      const dir = new THREE.Vector3((w.b.x - w.a.x) / L, 0, (w.b.y - w.a.y) / L);
      const c = (y: number) => new THREE.Vector3(w.a.x * MM, y, w.a.y * MM).addScaledVector(dir, ((t0 + t1) / 2) * MM);
      const len = (t1 - t0) * MM;
      // 屋根の下の壁の立ち上がり（scene/roof）を包み、外面が重なってちらつかないよう 2mm だけ外に
      const t = Math.max(w.thickness * MM, extT) + 0.004;
      // 外壁の天端との継ぎ目から光が漏れて明るい線にならないよう、天端より下まで重ねる。底の面は作らない
      mb.box(['ext.wall', 'ext.wall', 'ext.wall', null, 'ext.wall', 'ext.wall'], c(wallTopM - LAP), dir, len, top - COPING_MM * MM - wallTopM + LAP + 0.002, t);
      mb.box('ext.fascia', c(top - COPING_MM * MM), dir, len + 0.02, COPING_MM * MM, t + 0.03);
      maxY = Math.max(maxY, top);
    }
  }
  return maxY;
}

/** 屋根の縁の掛かる所が全部立ち上がる外壁の側と位置（n・s は y、e・w は x。mm）: 屋根の縁を壁の中で止める。upper = 上の階の外形（その下には屋根の縁が無い） */
export function parapetEdges(f: Floor, upper: Vec2[][]): { side: RoofHigh; c: number; out: number }[] {
  const out: { side: RoofHigh; c: number; out: number }[] = [];
  for (const w of f.walls) {
    const L = lengthOf(w);
    if (!w.exterior || !w.outsideSign || !w.parapets?.length || L < 1) continue;
    const nx = (-(w.b.y - w.a.y) / L) * w.outsideSign;
    const ny = ((w.b.x - w.a.x) / L) * w.outsideSign;
    const bare = Array.from({ length: 19 }, (_, i) => ((i + 1) / 20) * L).some((t) => {
      if (w.parapets!.some((p) => t >= p.t0 - 300 && t <= p.t1 + 300)) return false;
      const q = t / L;
      return !insideLoops({ x: w.a.x + (w.b.x - w.a.x) * q - nx * 200, y: w.a.y + (w.b.y - w.a.y) * q - ny * 200 }, upper);
    });
    if (bare) continue;
    if (Math.max(Math.abs(nx), Math.abs(ny)) < 0.999) continue;
    const side: RoofHigh = Math.abs(nx) > 0.5 ? (nx > 0 ? 'e' : 'w') : ny < 0 ? 'n' : 's';
    out.push({ side, c: side === 'e' || side === 'w' ? w.a.x : w.a.y, out: w.thickness / 2 - INSIDE });
  }
  return out;
}

/**
 * 勾配が図面から読めていない下屋の片流れの、いちばん急な勾配: 高い側にパラペットがあれば、その笠木の下に納まるまで
 * （立ち上がりは屋根を隠す壁なので、正面から屋根が上にのぞく標準の勾配は図面と合わない）。
 * eaveM = 低い側の屋根の上面の高さ、spanM = 流れの長さ（m）。パラペットが無ければ Infinity
 */
export function slopeUnderParapet(f: Floor, high: RoofHigh, eaveM: number, spanM: number): number {
  const tops = f.walls.flatMap((w) => {
    if (!w.parapets?.length || !w.outsideSign) return [];
    const n = high === 'n' ? { x: 0, y: -1 } : high === 's' ? { x: 0, y: 1 } : high === 'w' ? { x: -1, y: 0 } : { x: 1, y: 0 };
    const L = lengthOf(w) || 1;
    const d = ((-(w.b.y - w.a.y) * n.x + (w.b.x - w.a.x) * n.y) / L) * w.outsideSign;
    return d > 0.99 ? w.parapets.map((p) => (f.elevation + p.topMm) * MM) : [];
  });
  return tops.length ? Math.max(0.01, (Math.min(...tops) - COPING_MM * MM * 2 - eaveM) / Math.max(0.5, spanM)) : Infinity;
}
