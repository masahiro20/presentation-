/**
 * 板が 2 枚以上の開き戸（両開き・親子・折れ戸）の 3D の部品。
 *
 * 板 1 枚ずつを独立した部品（DoorInfo）にする。表示側（viewer）は部品を「原点まわりに回す」ことしかしないので、
 * 板ごとに「閉じた位置 → 開いた位置」へ移す回転の中心を求めて、そこを部品の原点にする:
 *  - 開き戸の板・折れ戸の端の板: 中心 = 吊元（ふつうの開き戸と同じ）
 *  - 折れ戸の 2 枚目以降: 吊元が無く、板ごと動く。閉じた位置と畳んだ位置を結ぶ回転の中心を計算する
 *    （途中の姿は実物の折れ方と少し違うが、閉じた姿と畳んだ姿は正しい）
 * 同じ開口の板は同じ id を持ち、いっしょに開け閉めする。
 */
import * as THREE from 'three';
import { MeshBuilder } from './meshBuilder';
import type { DoorInfo } from './building';
import type { Opening } from '../core/types';
import { leafOf, leafPanels, type LeafPanel } from '../core/doorLeaf';

const MM = 0.001;

export interface LeafDoorSpec {
  o: Opening;
  level: number;
  /** 開口の始点（板の面の上・床の高さ 0）。ここから dir の向きへ width の幅 */
  start: THREE.Vector3;
  /** 壁に沿う向き（開口の始点 → 終点） */
  dir: THREE.Vector3;
  /** 板が出る側の向き（壁に直角） */
  out: THREE.Vector3;
  /** 板の入る幅 m（開口幅から逃げを引いたもの） */
  width: number;
  /** 開き戸の板を開く角度（度） */
  swingDeg: number;
  /** 部品の切断面（輪切り・断面の表示用）: 原点と向きから作る */
  clip: (origin: THREE.Vector3, yaw: number) => MeshBuilder['clip'];
  /**
   * 板 1 枚を描く。局所座標は +X = 閉じた板の向き、板は x0 から len の長さ、板の芯は z0。
   * zOut = 局所 +Z が「板の出る側」なら 1、逆なら -1（取っ手を付ける面の判定用）
   */
  draw: (m: MeshBuilder, panel: LeafPanel, x0: number, z0: number, len: number, zOut: 1 | -1) => void;
  /** 開いた板の先が来てよい場所か（建物の外に板が飛び出さないように） */
  inside?: (p: THREE.Vector3) => boolean;
}

export interface LeafDoorParts {
  parts: DoorInfo[];
  /** 開いた板の位置（家具・カメラが避ける線分。床の高さは呼び出し側で入れる） */
  leaves: { a: THREE.Vector3; b: THREE.Vector3 }[];
  /** 開いた板がすべて建物の中に収まる（収まらなければ、輪切り模型でも閉じたままにする） */
  fits: boolean;
}

/** 両開き・親子・折れ戸の部品を作る。片開き（板 1 枚）は呼ばない */
export function leafDoorParts(sp: LeafDoorSpec): LeafDoorParts {
  const widthMm = sp.width / MM;
  const panels = leafPanels(sp.o, sp.swingDeg, widthMm);
  const fold = leafOf(sp.o) === 'fold';
  const at = (q: { t: number; n: number }) => sp.start.clone().addScaledVector(sp.dir, q.t * MM).addScaledVector(sp.out, q.n * MM);
  const fits = !sp.inside || panels.every((p) => sp.inside!(at(p.o0)) && sp.inside!(at(p.o1)));
  const parts: DoorInfo[] = [];
  const leaves: LeafDoorParts['leaves'] = [];
  // 折れ戸は、端の板（吊元のある板）に「片側の閉じた幅」をまとめて持たせる（閉じた戸が視線をふさぐ範囲に使う）
  const sideWidth = (i: number) => {
    let n = 1;
    for (let k = i + 1; k < panels.length && !panels[k].hinged; k++) n++;
    return n;
  };
  panels.forEach((p, i) => {
    const c0 = at(p.c0);
    const c1 = at(p.c1);
    const o0 = at(p.o0);
    const o1 = at(p.o1);
    const len = c0.distanceTo(c1);
    if (len < 0.05) return;
    const cd = c1.clone().sub(c0).normalize();
    const od = o1.clone().sub(o0).normalize();
    // 閉じた向き → 開いた向きの回転（Y 軸まわり。three.js の rotation.y と同じ向き）
    const alpha = Math.atan2(cd.z * od.x - cd.x * od.z, cd.dot(od));
    // 回転の中心 C: o0 = C + R(alpha)(c0 − C)。R は (x, z) → (x cos + z sin, −x sin + z cos)
    const cs = Math.cos(alpha);
    const sn = Math.sin(alpha);
    const vx = o0.x - (c0.x * cs + c0.z * sn);
    const vz = o0.z - (-c0.x * sn + c0.z * cs);
    const det = 2 * (1 - cs);
    const C = det > 1e-6 ? new THREE.Vector3(((1 - cs) * vx + sn * vz) / det, 0, (-sn * vx + (1 - cs) * vz) / det) : c0.clone().setY(0);
    const yaw0 = Math.atan2(-cd.z, cd.x);
    // 局所 +Z の、世界での向き
    const zAxis = new THREE.Vector3(-cd.z, 0, cd.x);
    const rel = c0.clone().sub(C);
    const x0 = rel.dot(cd);
    const z0 = rel.dot(zAxis);
    const mb = new MeshBuilder();
    mb.clip = sp.clip(C, yaw0);
    sp.draw(mb, p, x0, z0, len, zAxis.dot(sp.out) >= 0 ? 1 : -1);
    parts.push({
      id: sp.o.id,
      kind: 'swing',
      level: sp.level,
      origin: C,
      yaw0,
      openAngle: alpha,
      slideDir: new THREE.Vector3(),
      slideDist: 0,
      staticOpen: 0,
      cutOpen: fits ? 1 : 0,
      mb,
      width: fold ? (p.hinged ? len * sideWidth(i) : 0) : len,
    });
    if (fits) leaves.push({ a: o0, b: o1 });
  });
  return { parts, leaves, fits };
}
