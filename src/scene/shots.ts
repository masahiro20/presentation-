/**
 * 見どころカメラの自動生成
 *  - 外観: 道路側の2点透視（縦線補正）、庭側、鳥瞰、夜景
 *  - 内観: 部屋ごとに、奥行き・窓の見え方・家具との干渉を評価して最適な視点を選ぶ
 */
import * as THREE from 'three';
import { floorName } from '../core/basement';
import type { BuildingModel, Room } from '../core/types';
import { isHabitable, ROOM_TYPE_LABEL } from '../core/types';
import { skipDecks, skipOpenings } from '../core/skipFloor';
import { largestInnerRect } from '../core/rects';
import { pointInPolygon } from '../core/geometry';
import { isElevatorRoom } from '../core/furnitureFit';
import { openCourtyards } from '../core/courtyard';
import { sunDirectionWorld } from '../sun/solar';
import type { BuildingMeta } from './building';
import type { SiteFence, SiteInfo } from './landscape';
import type { CameraView } from './viewer';
import { CHAIR_KEY, furnitureItems, type Footprint } from './furniture';
import type { RoofInfo } from './roof';
import { MM } from './building';
import { effectiveStair, stairFrame } from '../core/stairs';
import { planStairs } from '../core/stairPlan';
import { retitleSection, settleSection, showpieceSection } from './sectionCut';
import { AERIAL_ELEV, extPickOn, extUprightOn, pickExterior, type ExteriorFacts, type ExteriorPick, type ExtPose, type RoofFace } from './exteriorPick';
import { frameStats, frameStatsUnless, frameSubjects, furnClass, isBlankWallKey, rateFrame, shotCost, sureFailLimits, thinWindowShare, topCutShare, type FrameBox, type FrameGoal, type FrameRating, type FrameRect, type FrameScene, type FrameStats, type RayFn, type WinQuad } from './shotFrame';

export interface Shot {
  id: string;
  kind: 'exterior' | 'interior' | 'aerial' | 'cutaway' | 'section';
  title: string;
  caption: string;
  view: CameraView;
  /** パース用の太陽（ワールド方向）。null なら実際の太陽位置 */
  sunDir: THREE.Vector3 | null;
  timeOfDay?: 'morning' | 'day' | 'evening' | 'night';
  roomId?: string;
  level?: number;
  /** 輪切り模型: 切る階 */
  cutaway?: number;
  /** 断面: 鉛直の切断面（n の側を取り除く） */
  section?: { nx: number; nz: number; d: number };
  /** 3D 間取り図: 輪切りの階だけを、敷地・街並み・空を消した無地の台の上で、真上に近い角度から見せる */
  plan?: boolean;
  /** 内観: 画面に何がどれだけ写るか（割合）。カットを選んだ根拠。点検と説明文に使う */
  frame?: FrameStats;
  /** 内観: 画面の主役（割合の大きい順） */
  subjects?: string[];
  /**
   * 縦位置（3:4）で撮るカット（洗面・トイレなど狭い部屋。御社の建った家の写真は、洗面 11/12・トイレ全部が縦位置）。
   * view.fov は 3:4 の画面の縦の画角。横長の画面に出すときは、横の画角を保って縦を切る（viewer の applyShot。shotSize・portraitFov）
   */
  portrait?: boolean;
}

/** 縦位置のカットの縦横比（幅 ÷ 高さ） */
export const PORTRAIT_ASPECT = 3 / 4;

/** カットを書き出す大きさ: 縦位置のカットは、高さをそのままに 3:4 にする（横長の指定のとき） */
export function shotSize(shot: Pick<Shot, 'portrait'>, width: number, height: number): { width: number; height: number } {
  return shot.portrait && width > height ? { width: Math.round(height * PORTRAIT_ASPECT), height } : { width, height };
}

/** 縦位置のカットを、縦横比 aspect の画面に出すときの縦の画角（横の画角を保つ。3:4 より縦長なら元の画角） */
export function portraitFov(fov: number, aspect: number): number {
  if (aspect <= PORTRAIT_ASPECT + 0.01) return fov;
  const tanH = Math.tan((fov * Math.PI) / 360) * PORTRAIT_ASPECT;
  return (Math.atan(tanH / aspect) * 360) / Math.PI;
}

/** 斜め上から見下ろすカメラで、点群が収まる距離を探す */
function fitOblique(pts: THREE.Vector3[], target: THREE.Vector3, fromDir: THREE.Vector3, elevRad: number, vfov: number, aspect: number, margin = 1.1): number {
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const hdir = fromDir.clone().setY(0).normalize();
  const fits = (dist: number) => {
    const pos = target.clone().addScaledVector(hdir, dist * Math.cos(elevRad)).add(new THREE.Vector3(0, dist * Math.sin(elevRad), 0));
    const fwd = target.clone().sub(pos).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    for (const p of pts) {
      const r = p.clone().sub(pos);
      const z = r.dot(fwd);
      if (z < 0.5) return false;
      if ((Math.abs(r.dot(right)) / z) * margin > tanH) return false;
      if ((Math.abs(r.dot(up)) / z) * margin > tanV) return false;
    }
    return true;
  };
  let lo = 1;
  let hi = 400;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

function sunForView(pos: THREE.Vector3, target: THREE.Vector3, sideSign = -1, elevDeg = 38, sideDeg = 55): THREE.Vector3 {
  // カメラの左後方 55° から光が当たるように（朝・夕は横から低く差し込む）
  const d = new THREE.Vector3().subVectors(target, pos).setY(0).normalize();
  const back = d.clone().negate();
  const ang = (sideSign * sideDeg * Math.PI) / 180;
  const h = back.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), ang);
  const el = (elevDeg * Math.PI) / 180;
  return new THREE.Vector3(h.x * Math.cos(el), Math.sin(el), h.z * Math.cos(el)).normalize();
}

/** 太陽とカメラの真ん中の向きと、屋根の面の向きの差がこれより小さいと、金属の屋根が日を照り返して白っぽく写る（度） */
const ROOF_GLARE_DEG = 20;
/** 屋根のうち、日の照り返しがカメラへ向かう面の割合（0〜1） */
export function roofGlare(sun: THREE.Vector3, pos: THREE.Vector3, target: THREE.Vector3, roofs: RoofFace[]): number {
  const h = pos.clone().sub(target).normalize().add(sun).normalize();
  const lim = Math.cos((ROOF_GLARE_DEG * Math.PI) / 180);
  const all = roofs.reduce((s, f) => s + f.area, 0);
  return all > 0 ? roofs.reduce((s, f) => s + (f.n.dot(h) > lim ? f.area : 0), 0) / all : 0;
}
/** 上空から見る絵の太陽。濃い色の屋根が照り返しで薄い灰色に見えない向きを選ぶ（now = いまの太陽。照り返さなければそのまま） */
export function aerialSun(pos: THREE.Vector3, target: THREE.Vector3, roofs: RoofFace[] = [], now = sunForView(pos, target, -1, 45)): THREE.Vector3 {
  let best = { sun: now, g: roofGlare(now, pos, target, roofs) };
  if ((globalThis as { __NO_ROOF_GLARE?: boolean }).__NO_ROOF_GLARE) return now;
  for (const side of [55, 75, 95])
    for (const sign of [-1, 1]) {
      if (best.g < 0.1) return best.sun;
      const sun = sunForView(pos, target, sign, 45, side);
      const g = roofGlare(sun, pos, target, roofs);
      if (g < best.g - 1e-6) best = { sun, g };
    }
  return best.sun;
}

/**
 * 食卓の天板に落ちた日が、カメラへ照り返して白く飛ぶか。天板（t.maxY = 天板の高さ。ワールド）の上の 9 点のうち、(1) 画面の中で (2) 太陽へ向かう線が窓を通り
 * (3) 太陽とカメラの真ん中の向きが、ほぼ真上（32° 以内 = 塗装の木のつやで強く返る）の点があるとき。__NO_TABLE_GLARE で切る
 */
export function tableGlare(sun: THREE.Vector3, pos: THREE.Vector3, view: THREE.Vector3, t: Footprint, wins: Pick<WinInfo, 'center' | 'inward' | 'width'>[]): boolean {
  if ((globalThis as { __NO_TABLE_GLARE?: boolean }).__NO_TABLE_GLARE) return false;
  for (const i of [0.1, 0.5, 0.9])
    for (const k of [0.1, 0.5, 0.9]) {
      const p = new THREE.Vector3(t.minX + (t.maxX - t.minX) * i, t.maxY, t.minZ + (t.maxZ - t.minZ) * k);
      const toCam = pos.clone().sub(p);
      const flat = toCam.clone().setY(0);
      if (flat.length() > 5 || flat.length() < 0.2 || -flat.normalize().dot(view) < 0.6) continue;
      if (toCam.normalize().add(sun).normalize().y < Math.cos((32 * Math.PI) / 180)) continue;
      for (const w of wins) {
        // 太陽へ向かう線が窓の面を通る所（窓の幅の中・真ん中から上下 1.2m まで）
        const den = -sun.dot(w.inward);
        if (den < 0.1) continue;
        const d = p.clone().sub(w.center).dot(w.inward) / den;
        if (d <= 0) continue;
        const q = p.clone().addScaledVector(sun, d).sub(w.center);
        if (Math.abs(q.y) < 1.2 && Math.hypot(q.x, q.z) < Math.max(0.6, w.width / 2)) return true;
      }
    }
  return false;
}

/**
 * 内観の日差しの向き。部屋の窓から、斜めに日が差し込む向きを選ぶ（床と壁に日なたの帯が落ち、庭の木の影がまだらに映る）。
 *  - 太陽が実際に通る方位（東〜南〜西）だけから選ぶ。北向きの窓しか無い部屋は null（直射は入らない。今の光のまま）
 *  - 窓に対して斜め（正面すぎず、壁に平行すぎず）、日なたがカメラの前に落ちる向きを優先する
 * @returns 太陽へ向かう単位ベクトル（setSunDirection に渡す向き）
 */
export function sunForInterior(pos: THREE.Vector3, target: THREE.Vector3, wins: WinInfo[], northAngleDeg: number, tables: Footprint[] = []): THREE.Vector3 | null {
  if (!wins.length) return null;
  const view = new THREE.Vector3().subVectors(target, pos).setY(0);
  if (view.lengthSq() < 1e-6) return null;
  view.normalize();
  const ELEV = 38;
  let best: { dir: THREE.Vector3; score: number } | null = null;
  for (let az = 80; az <= 280; az += 10) {
    const sun = sunDirectionWorld(az, ELEV, northAngleDeg);
    // 光の進む向き（水平）
    const ray = new THREE.Vector3(-sun.x, 0, -sun.z).normalize();
    let score = 0;
    for (const w of wins) {
      const into = ray.dot(w.inward);
      if (into < 0.3) continue;
      // 日なたの落ちる所（窓から光の向きへ、窓の高さの分だけ進んだ床）
      const reach = Math.min(3.2, (w.center.y - pos.y + 1.6) / Math.tan((ELEV * Math.PI) / 180));
      const spot = w.center.clone().addScaledVector(ray, reach * 0.6).setY(pos.y);
      const to = spot.clone().sub(pos).setY(0);
      const dist = to.length();
      const ahead = dist > 0.3 ? to.normalize().dot(view) : 0;
      // 画面の中（視線から 50° 以内）に落ちる日なたを優先。斜め 30〜55° がいちばん絵になる
      const oblique = 1 - Math.abs(into - 0.72) * 1.4;
      score += w.weight * Math.max(0.15, oblique) * (ahead > 0.64 ? 1.6 : ahead > 0.2 ? 1 : 0.45);
    }
    // 真南に近い（昼の高い日差しに近い）ほうを、わずかに優先
    score *= 1 - Math.abs(az - 180) / 600;
    // 食卓の天板が日を照り返して真っ白に飛ぶ向きは、ほかに無いときだけ
    if (tables.some((t) => tableGlare(sun, pos, view, t, wins))) score *= 0.3;
    if (score > 0 && (!best || score > best.score)) best = { dir: sun, score };
  }
  return best ? best.dir : null;
}

/** 建物の点群が収まる距離を探す（水平視線 + シフト前提） */
/** カメラ（pos・水平の向き dir）から見た点群の、左右の見かけの角度の範囲（rad。右が正）。後ろに回る点は数えない */
function hSpan(pts: THREE.Vector3[], pos: THREE.Vector3, dir: THREE.Vector3): { pan: number; half: number } | null {
  const fwd = dir.clone().setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    const r = p.clone().sub(pos);
    const z = r.dot(fwd);
    if (z < 0.5) continue;
    const a = Math.atan2(r.dot(right), z);
    lo = Math.min(lo, a);
    hi = Math.max(hi, a);
  }
  return Number.isFinite(lo) ? { pan: (lo + hi) / 2, half: (hi - lo) / 2 } : null;
}

/** 水平の向き dir を、pan（rad。右が正）だけ振った向き */
function panDir(dir: THREE.Vector3, pan: number): THREE.Vector3 {
  const fwd = dir.clone().setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  return fwd.multiplyScalar(Math.cos(pan)).addScaledVector(right, Math.sin(pan));
}

/**
 * 点群が画面に収まる距離（center から dir の逆へ引く）。
 * pan = true: 建物の見かけの左右の真ん中へ視線を振る前提で測る。斜めから見ると、手前の角は奥の角より大きく振れるので、
 * 中心を見たままでは片側に余白が残り、そのぶん遠くから撮ることになる（家が画面の 4 割にしか写らなかった）
 */
function fitDistance(pts: THREE.Vector3[], center: THREE.Vector3, dir: THREE.Vector3, eye: number, vfov: number, aspect: number, margin = 1.12, pan = false, marginV = margin): number {
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const fits = (dist: number) => {
    const cam = center.clone().addScaledVector(dir, -dist).setY(eye);
    let fwd = dir.clone().setY(0).normalize();
    if (pan) {
      for (const p of pts) if (p.clone().sub(cam).dot(fwd) < 0.5) return false;
      fwd = panDir(fwd, hSpan(pts, cam, fwd)!.pan);
    }
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      const r = p.clone().sub(cam);
      const z = r.dot(fwd);
      if (z < 0.5) return false;
      const x = r.dot(right) / z;
      const y = r.y / z;
      if (Math.abs(x) * margin > tanH) return false;
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    // シフトで上下を合わせたときに収まるか
    return (maxY - minY) * marginV <= 2 * tanV;
  };
  let lo = 2;
  let hi = 200;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (fits(m)) hi = m;
    else lo = m;
  }
  return hi;
}

/** その位置・向きで、建物の点群が収まる縦の画角（度。水平視線 + シフト前提）。カメラの後ろに回る点は数えない */
function fitFov(pts: THREE.Vector3[], pos: THREE.Vector3, dir: THREE.Vector3, aspect: number, margin = 1.12, pan = false): number {
  let fwd = dir.clone().setY(0).normalize();
  if (pan) {
    const sp = hSpan(pts, pos, fwd);
    if (sp) fwd = panDir(fwd, sp.pan);
  }
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  let maxX = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const r = p.clone().sub(pos);
    const z = r.dot(fwd);
    if (z < 0.5) continue;
    maxX = Math.max(maxX, Math.abs(r.dot(right)) / z);
    minY = Math.min(minY, r.y / z);
    maxY = Math.max(maxY, r.y / z);
  }
  if (!Number.isFinite(minY)) return 0;
  const tanV = Math.max((maxX * margin) / aspect, ((maxY - minY) * margin) / 2);
  return (Math.atan(tanV) * 360) / Math.PI;
}

/** 平面で、線分 p→q と線分 a→b が交わる位置（p→q 上の割合 0〜1）。交わらなければ -1 */
function segCrossAt(px: number, pz: number, qx: number, qz: number, ax: number, az: number, bx: number, bz: number): number {
  const d = (qx - px) * (bz - az) - (qz - pz) * (bx - ax);
  if (Math.abs(d) < 1e-9) return -1;
  const t = ((ax - px) * (bz - az) - (az - pz) * (bx - ax)) / d;
  const u = ((ax - px) * (qz - pz) - (az - pz) * (qx - px)) / d;
  return t > 0.001 && t < 0.999 && u >= 0 && u <= 1 ? t : -1;
}

/**
 * カメラ（pos。y が目の高さ）から建物の足もと（カメラに向いた面に沿った地面の点）への視線のうち、塀・手前の木に遮られる割合（0〜1）。
 * 塀は、視線が塀の位置を通る高さより天端が高いときに遮る（目の高さ 1.5m では 1.7m の塀は必ず遮る。高い所からは塀越しに見える）。
 * 木は、カメラに近い（視線の手前半分にある）ものだけ、7 割の重みで数える（建物のそばの木は、外観の添景）
 */
export function viewBlocked(pos: THREE.Vector3, box: THREE.Box3, fences: SiteFence[], trees: { x: number; z: number; r: number }[] = []): number {
  if (!fences.length && !trees.length) return 0;
  const { min, max } = box;
  const faces: [THREE.Vector3, THREE.Vector3, number, number][] = [
    [new THREE.Vector3(min.x, 0, min.z), new THREE.Vector3(max.x, 0, min.z), 0, -1],
    [new THREE.Vector3(max.x, 0, min.z), new THREE.Vector3(max.x, 0, max.z), 1, 0],
    [new THREE.Vector3(max.x, 0, max.z), new THREE.Vector3(min.x, 0, max.z), 0, 1],
    [new THREE.Vector3(min.x, 0, max.z), new THREE.Vector3(min.x, 0, min.z), -1, 0],
  ];
  let n = 0;
  let hit = 0;
  for (const [a, b, nx, nz] of faces) {
    // カメラに向いた面だけ
    if ((pos.x - a.x) * nx + (pos.z - a.z) * nz <= 0.05) continue;
    for (let i = 0; i < 5; i++) {
      const q = a.clone().lerp(b, (i + 0.5) / 5);
      n++;
      const fenced = fences.some((f) => {
        const t = segCrossAt(pos.x, pos.z, q.x, q.z, f.a.x, f.a.z, f.b.x, f.b.z);
        return t >= 0 && f.top > pos.y * (1 - t) + 0.1;
      });
      if (fenced) {
        hit++;
        continue;
      }
      const dx = q.x - pos.x;
      const dz = q.z - pos.z;
      const L = Math.hypot(dx, dz) || 1;
      const near = trees.some((t) => {
        const along = ((t.x - pos.x) * dx + (t.z - pos.z) * dz) / L;
        if (along < 0.2 || along > L * 0.5) return false;
        const off = Math.abs((t.x - pos.x) * dz - (t.z - pos.z) * dx) / L;
        return off < t.r * 0.75;
      });
      if (near) hit += 0.7;
    }
  }
  return n ? hit / n : 0;
}

/** 外壁の窓（外向きの法線・面積）。外観パースで窓の多い面を選ぶのに使う */
export interface FacadeWindow {
  center: THREE.Vector3;
  normal: THREE.Vector3;
  area: number;
  /** 開口の種類・幅・高さ・床からの高さ (m)。外観のカット選び（exteriorPick.ts）が、写る物を数えるのに使う */
  kind?: 'window' | 'sliding' | 'entrance' | 'shutter';
  width?: number;
  height?: number;
  sill?: number;
  /** その階の外形の辺（m。[ax, az, bx, bz]）。その向きから見たとき、建物のほかの部分に隠れる窓を数えないのに使う */
  segs?: number[][];
}

export function facadeWindows(model: BuildingModel): FacadeWindow[] {
  const out: FacadeWindow[] = [];
  const decks = skipDecks(model);
  for (const f of model.floors) {
    const segs: number[][] = [];
    for (const l of f.outline) for (let i = 0; i < l.length; i++) segs.push([l[i].x * MM, l[i].y * MM, l[(i + 1) % l.length].x * MM, l[(i + 1) % l.length].y * MM]);
    for (const op of skipOpenings(decks, f)) {
      // ガレージの扉も、正面の表情（道路側の面のいちばん大きな要素）として数える
      if (op.kind !== 'window' && op.kind !== 'sliding' && op.kind !== 'entrance' && op.kind !== 'shutter') continue;
      const w = f.walls.find((x) => x.id === op.wallId);
      if (!w || !w.exterior) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const t = (op.t0 + op.t1) / 2;
      const cx = w.a.x + ux * t;
      const cy = w.a.y + uy * t;
      // 外向き: 外形の内外で確かめる
      let sgn = w.outsideSign ?? 1;
      const probe = (sg: number) => f.outline.some((l) => {
        const q = { x: cx - uy * sg * (w.thickness / 2 + 300), y: cy + ux * sg * (w.thickness / 2 + 300) };
        let inside = false;
        for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
          if (l[i].y > q.y !== l[j].y > q.y && q.x < ((l[j].x - l[i].x) * (q.y - l[i].y)) / (l[j].y - l[i].y) + l[i].x) inside = !inside;
        }
        return inside;
      });
      const pin = probe(1);
      const min = probe(-1);
      if (pin !== min) sgn = pin ? -1 : 1;
      const area = ((op.t1 - op.t0) * Math.max(600, op.height)) / 1e6;
      out.push({ center: new THREE.Vector3(cx * MM, (f.elevation + op.sill + op.height / 2) * MM, cy * MM), normal: new THREE.Vector3(-uy * sgn, 0, ux * sgn), area: area * (op.kind === 'entrance' ? 1.5 : 1), segs, kind: op.kind, width: (op.t1 - op.t0) * MM, height: op.height * MM, sill: op.sill * MM });
    }
  }
  return out;
}

/**
 * その方向（建物から見たカメラの方向）から見える窓の量。
 * 建物のほかの部分（張り出した棟・中庭の向かいの壁）に隠れる窓は数えない: 事例01は、中庭に面した居間の大きな窓を数えて
 * 南東の斜めから撮り、車庫の窓の無い側壁が画面の半分を占めていた（その向きからは、車庫の棟に隠れて窓は見えない）
 */
function facadeScore(wins: FacadeWindow[], fromDir: THREE.Vector3): number {
  let s = 0;
  for (const w of wins) {
    const c = w.normal.dot(fromDir);
    if (c <= 0.15) continue;
    if (w.segs) {
      // 窓の少し外から、カメラの方向へ 40m。同じ階の外形の辺を横切れば隠れている
      const px = w.center.x + w.normal.x * 0.25;
      const pz = w.center.z + w.normal.z * 0.25;
      const qx = px + fromDir.x * 40;
      const qz = pz + fromDir.z * 40;
      if (w.segs.some(([ax, az, bx, bz]) => segCrossAt(px, pz, qx, qz, ax, az, bx, bz) >= 0)) continue;
    }
    s += w.area * c;
  }
  return s;
}

/**
 * 外観・鳥瞰・輪切りのカット。
 * facts（写る物の事実。exteriorPick.ts）があれば、外観の向きは「何が写るか」で選ぶ。選んだ向きは memo.pick に覚え、
 * 次に呼んだとき（別の縦横比・一覧の作り直し）は選び直さない。facts が無ければ、窓の量と道路の向きだけで選ぶ
 */
export function exteriorShots(meta: BuildingMeta, site: SiteInfo, roof: RoofInfo, aspect = 16 / 9, northAngleDeg = 0, wins: FacadeWindow[] = [], facts?: ExteriorFacts, memo: { pick?: ExteriorPick } = {}): Shot[] {
  const b = meta.bbox;
  const picking = !!facts && extPickOn();
  const topY = Math.max(roof.maxY, meta.topY) + 0.2;
  const pts: THREE.Vector3[] = [];
  for (const x of [b.min.x - 0.6, b.max.x + 0.6])
    for (const z of [b.min.z - 0.6, b.max.z + 0.6]) for (const y of [0, topY]) pts.push(new THREE.Vector3(x, y, z));
  // 地下階のある建物: 低い側から見える地下の足もと（ガレージの床）まで画面に入れる
  if (meta.basement) for (const p of pts.slice()) if (p.y === 0) pts.push(p.clone().setY(meta.basement.floorMm / 1000));
  // 写る物で選ぶとき: 建物の大きさは階ごとの外形で測る（L 字の家・上の階が小さい家で、何も無い角まで画面に入れて家が小さくなっていた）
  if (picking) pts.splice(0, pts.length, ...facts!.hull);
  const center = new THREE.Vector3((b.min.x + b.max.x) / 2, 0, (b.min.z + b.max.z) / 2);
  const road = site.roadDir.clone();
  const shots: Shot[] = [];
  // 目の高さ 1.5m、35mm 相当の画角（広角の歪みを避ける）、建物のまわりに余白を取る
  const eye = 1.5;
  // スマホの縦長の画面では、横の画角が狭いぶん家が遠く小さくなる（芝生ばかりの絵になっていた）。縦の画角を広げ、余白も詰める
  const portrait = aspect < 1;
  const vfov = portrait ? 62 : 38;
  // 道路側から、玄関が見える向きに 35° 振る
  const ent = meta.entrance;
  const along = new THREE.Vector3(-road.z, 0, road.x);
  // 道路面と一緒に見せる側面は、南向き（日の当たる明るい面）を優先する
  const na = (northAngleDeg * Math.PI) / 180;
  const south = new THREE.Vector3(-Math.sin(na), 0, Math.cos(na));
  const southSide = Math.sign(along.dot(south));
  const entSide = Math.abs(along.dot(south)) > 0.3 ? southSide : ent ? Math.sign(ent.pos.clone().sub(center).dot(along)) || 1 : 1;
  // 塀の向こうから撮らない: 敷地の際・庭を囲む塀（高さ 1.7m）の外にカメラが出ると、目の高さでは塀しか写らない
  // （事例36: 庭側のカットが塀の角の外からで、1 階と庭が塀に隠れていた。事例02: 北の塀の 1m 外で、画面いっぱいが塀）。
  // 向きを少し振り（15° 刻みで ±45° まで）、建物へ寄って（0.5m 刻み）、足もとまで見える所を探す。寄ったぶんは画角を広げる（62° まで）。
  // すぐ手前に庭木が来る位置も避ける（木が画面の 1/3 を覆って、建物が隠れていた）
  const fences = site.fences ?? [];
  const nearTrees = site.trees ?? [];
  const yAxis = new THREE.Vector3(0, 1, 0);
  const half = new THREE.Vector3((b.max.x - b.min.x) / 2, 0, (b.max.z - b.min.z) / 2);
  const maxFov = portrait ? 70 : 62;
  const fovMargin = portrait ? 1.06 : 1.14;
  const place = (fromDir0: THREE.Vector3, margin: number, marginV: number, turns = [0, 1, -1, 2, -2, 3, -3]) => {
    const at = (fd: THREE.Vector3, ey: number) => {
      const dir = fd.clone().negate().normalize();
      return { fd, dir, dist: fitDistance(pts, center, dir, ey, vfov, aspect, margin, true, marginV) };
    };
    const base = at(fromDir0, eye);
    let best = { ...base, d: base.dist, eye, score: -Infinity, clear: 1 };
    if (!fences.length && !nearTrees.length) return best;
    for (const k of turns) {
      const c = k === 0 ? base : at(fromDir0.clone().applyAxisAngle(yAxis, (k * Math.PI) / 12), eye);
      // 建物の外形から 3m は離れる
      const exit = Math.min(half.x / Math.max(1e-6, Math.abs(c.dir.x)), half.z / Math.max(1e-6, Math.abs(c.dir.z)));
      const minD = Math.max(exit + 3, c.dist * 0.35);
      for (let d = c.dist; d >= minD; d -= 0.5) {
        const p = center.clone().addScaledVector(c.dir, -d).setY(eye);
        // 画角を広げても建物が収まらない近さまでは寄らない（足もとや屋根が切れる）
        if (d < c.dist && fitFov(pts, p, c.dir, aspect, fovMargin, true) > maxFov) break;
        const clear = 1 - viewBlocked(p, b, fences, nearTrees);
        const score = clear - 0.5 * (1 - d / c.dist) - 0.08 * Math.abs(k);
        if (score > best.score + 1e-6) best = { ...c, d, eye, score, clear };
        if (clear > 0.999) break;
      }
    }
    // 目の高さでは塀に隠れる（敷地が狭くて、塀の内側に引けない）: 塀越しに、少し高い所から見る（隣家の 2 階の窓くらいまで）
    if (best.score < 0.6) {
      for (const ey of [2.4, 3.0, 3.6, 4.2, 4.8]) {
        const c = at(fromDir0, ey);
        const p = center.clone().addScaledVector(c.dir, -c.dist).setY(ey);
        const clear = 1 - viewBlocked(p, b, fences, nearTrees);
        const score = clear - 0.1 * (ey - eye);
        if (score > best.score + 1e-6) best = { ...c, d: c.dist, eye: ey, score, clear };
        if (clear > 0.95) break;
      }
    }
    return best;
  };
  /** 水平の視線（縦の線がまっすぐ）で、建物を画面のまん中に収める */
  const aimLevel = (pos: THREE.Vector3, dir: THREE.Vector3, fov: number): CameraView => {
    const dist = Math.hypot(center.x - pos.x, center.z - pos.z);
    // 視線は、建物の見かけの左右の真ん中へ振る（左右の余白をそろえる）
    const span = hSpan(pts, pos, dir);
    const fwd = span ? panDir(dir, span.pan) : dir.clone().setY(0).normalize();
    // シフト量は、建物の上端と下端の見かけの高さの真ん中に合わせる（以前は高さの 4 割に固定で、3 階建てでは屋根が切れていた）
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      const r = p.clone().sub(pos);
      const z = r.dot(fwd);
      if (z < 0.5) continue;
      lo = Math.min(lo, r.y / z);
      hi = Math.max(hi, r.y / z);
    }
    const midTan = Number.isFinite(lo) ? (lo + hi) / 2 : (topY * 0.4 - pos.y) / dist;
    return { pos, target: pos.clone().addScaledVector(fwd, dist).setY(pos.y + midTan * dist), fov, architectural: true };
  };
  let lastClear = 1;
  const mk = (id: string, title: string, caption: string, fromDir0: THREE.Vector3, tod: Shot['timeOfDay'] = 'day', sideSign = -1, sun?: THREE.Vector3): Shot => {
    // 余白: 横は建物の幅の 2 割（御社スタッフの外観パースは、家が画面の幅の 7〜8 割を占める。以前は 3 割で、
    // さらに建物の中心を見たままだったので、家が画面の 4 割ほどにしか写らなかった）。縦は 3 割のまま（空と地面を残す）
    const margin = portrait ? 1.08 : 1.2;
    // （写る物で選ぶときは縦 2 割: 家が画面の主役になる大きさに）
    const marginV = portrait ? 1.08 : picking ? 1.2 : 1.3;
    // 写る物で選んだ向きは、もう振らない（隣のカットと同じ立ち位置に寄ってしまう）
    const placed = place(fromDir0, margin, marginV, picking ? [0] : undefined);
    lastClear = placed.clear;
    const fromDir = placed.fd;
    const dir = placed.dir; // 建物の中心へ向かう方向（カメラの位置を決める）
    const dist = placed.d;
    // 傾斜地: 目の高さは、カメラの立つ地面（道路・庭）から 1.5 m（道路から見上げる・庭から見下ろす）
    const pos0 = center.clone().addScaledVector(dir, -dist);
    const ey = placed.eye + (site.groundAt ? site.groundAt(pos0.x, pos0.z) : 0);
    const pos = pos0.setY(ey);
    // 寄ったときは、建物が収まる画角へ広げる（余白は少し詰める）
    const fov = dist < placed.dist - 0.01 ? Math.min(maxFov, Math.max(vfov, fitFov(pts, pos, dir, aspect, fovMargin, true))) : vfov;
    const { target } = aimLevel(pos, dir, fov);
    // 時間帯ごとの太陽: 昼は高く（38°）、朝は低く横から（長い影と靄）、夕景はさらに低く逆光気味
    const elev = tod === 'morning' ? 16 : tod === 'evening' ? 9 : 38;
    let side = tod === 'morning' ? 88 : tod === 'evening' ? 112 : 55;
    let sunSide = sideSign;
    if (tod === 'day') {
      // 昼の外観: 主役の面（カメラがいちばん正面から見ている面）を斜め 38° から照らし、もう一方の見えている面は陰にする。
      // 建築写真の定石（面の向きで明暗が分かれて形が立ち、軒や窓の見込みの影が主役の面に落ちる）。
      // 以前はカメラの左後ろ 55° に固定で、家によっては道路側の正面が陰になっていた
      const f = fromDir.clone().setY(0).normalize();
      const main = Math.abs(f.x) > Math.abs(f.z) ? new THREE.Vector3(Math.sign(f.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(f.z));
      const a = Math.atan2(-(f.x * main.z - f.z * main.x), f.dot(main));
      sunSide = Math.abs(a) < 0.05 ? sideSign : Math.sign(a);
      side = (Math.abs(a) * 180) / Math.PI + 38;
    }
    return { id, kind: 'exterior', title, caption, view: { pos, target, fov, architectural: true }, sunDir: sun ?? sunForView(pos, target, sunSide, elev, side), timeOfDay: tod };
  };
  let frontDir = road.clone().multiplyScalar(Math.cos(0.6)).addScaledVector(along, entSide * Math.sin(0.6)).normalize();
  // 窓の情報があれば、道路側の半分の中で窓（＝表情）が最も多く見える角度を選ぶ（窓の無い壁ばかり写さない）
  let gardenPick: THREE.Vector3 | null = null;
  if (wins.length) {
    const cands: { dir: THREE.Vector3; score: number }[] = [];
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      // 正面だけ・側面だけの真横より、2面が見える斜めの角度を少し優先
      const diag = Math.abs(Math.sin(2 * a)) * 0.15 + 0.85;
      cands.push({ dir: d, score: facadeScore(wins, d) * diag });
    }
    // 道路側の正面: 御社の外観パースは道路から玄関のある面を正面寄りに撮る（事例37: 道路に面した細い面と R 壁の玄関）。
    // 窓の多さだけで選ぶと、道路から 70° 以上振れて窓の多い長手の面を撮ってしまうので、道路から ±50° に絞り、
    // 道路の正面ほど・玄関が見えるほど高く評価する
    const maxScore = Math.max(1e-6, ...cands.map((c) => c.score));
    const entOut = ent ? ent.outward.clone().setY(0).normalize() : null;
    const roadSide = cands
      .filter((c) => c.dir.dot(road) > 0.64)
      .map((c) => ({ ...c, score: (c.score / maxScore) * (0.5 + 0.5 * c.dir.dot(road)) + (entOut ? Math.max(0, entOut.dot(c.dir)) * 0.6 : 0) }))
      .sort((a, b) => b.score - a.score);
    if (roadSide[0] && roadSide[0].score > 0) frontDir = roadSide[0].dir.clone();
    const rest = cands.filter((c) => c.dir.dot(frontDir) < 0.2).sort((a, b) => b.score - a.score);
    if (rest[0] && rest[0].score > 0) gardenPick = rest[0].dir.clone();
  }
  /** 見上げ（御社の提案セットにある、道路際から低い目線で壁と空を見上げるカット） */
  const lowShot = (fromDir: THREE.Vector3, title: string, caption: string): Shot => {
    const dir = fromDir.clone().negate().normalize();
    const lowEye = 0.6;
    const dist = fitDistance(pts, center, dir, lowEye, 48, aspect, picking ? 1.08 : 1.15) * 1.05;
    const pos = center.clone().addScaledVector(dir, -dist).setY(lowEye);
    if (picking && site.groundAt) pos.y += site.groundAt(pos.x, pos.z);
    const target = center.clone().setY(topY * 0.62);
    return { id: 'ext-low', kind: 'exterior', title, caption, view: { pos, target, fov: 48, architectural: false }, sunDir: sunForView(pos, target, -1, 42, 60), timeOfDay: 'day' };
  };
  /**
   * 見上げ（縦の線をまっすぐに保つ）: 視線は水平のまま、レンズの上下のシフトで上を入れる（建築写真の撮り方）。
   * 目の高さ 0.4 m・少し広い画角で近くに立つので、壁の高さと空の広がりは残り、壁が後ろへ倒れて見えない
   */
  const uprightLow = (fromDir: THREE.Vector3): CameraView => {
    const dir = fromDir.clone().negate().normalize();
    const fov = portrait ? 70 : 56;
    const ground = (p: THREE.Vector3) => (site.groundAt ? site.groundAt(p.x, p.z) : 0);
    let lowEye = 0.4;
    let pos = center.clone();
    // 傾斜地: 立つ所の地面の高さで距離が変わるので、2 回で合わせる
    for (let i = 0; i < 2; i++) {
      pos = center.clone().addScaledVector(dir, -fitDistance(pts, center, dir, lowEye, fov, aspect, 1.12, true, 1.16)).setY(lowEye);
      lowEye = 0.4 + ground(pos);
    }
    pos.setY(lowEye);
    return aimLevel(pos, dir, fov);
  };
  if (picking) {
    // 写る物で選んだ外観（exteriorPick.ts）。撮る物が無いカットは出さない
    const poseAt = (d: THREE.Vector3): ExtPose => {
      const v = mk('', '', '', d).view;
      return { pos: v.pos, target: v.target, fov: v.fov ?? vfov, clear: lastClear };
    };
    const pick = (memo.pick ??= pickExterior(facts!, road, ent, poseAt, aspect));
    for (const r of pick.roles) {
      if (r.id === 'ext-low') {
        // 玄関の寄りは、全体のカット（正面・別アングル・庭側）の次に置く
        const s = lowShot(r.dir, r.title, r.caption);
        if (extUprightOn()) {
          s.view = uprightLow(r.dir);
          // 日の当て方も、ほかの昼のカットと同じ（主役の面に斜めから当てる）
          s.sunDir = mk('', '', '', r.dir).sunDir;
        }
        shots.push(s);
        continue;
      }
      const tod = r.id === 'ext-morning' ? 'morning' : r.id === 'ext-evening' ? 'evening' : r.id === 'ext-night' ? 'night' : 'day';
      shots.push(mk(r.id, r.title, r.caption, r.dir, tod, -1, r.sun));
    }
    if (pick.entry) {
      const { pos, target, fov, caption, sun } = pick.entry;
      const at = shots.findIndex((s) => !['ext-front', 'ext-front2', 'ext-garden', 'ext-side'].includes(s.id));
      shots.splice(at < 0 ? shots.length : at, 0, { id: 'ext-entry', kind: 'exterior', title: '玄関まわりのパース', caption, view: { pos: pos.clone(), target: target.clone(), fov: portrait ? 56 : fov, architectural: true }, sunDir: sun.clone(), timeOfDay: 'day' });
    }
    // 鳥瞰: 庭・玄関の側から。建物が画面の主役になる距離まで寄る
    const c0 = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
    const tgt = c0.clone().setY(c0.y * 0.7);
    const el = (AERIAL_ELEV * Math.PI) / 180;
    const d = fitOblique(pts, tgt, pick.aerial.dir, el, 40, aspect, 1.25);
    const apos = tgt.clone().addScaledVector(pick.aerial.dir, d * Math.cos(el)).add(new THREE.Vector3(0, d * Math.sin(el), 0));
    shots.push({ id: 'aerial', kind: 'aerial', title: '鳥瞰パース', caption: pick.aerial.caption, view: { pos: apos, target: tgt, fov: 40 }, sunDir: aerialSun(apos, tgt, facts!.roofs), timeOfDay: 'day' });
  } else {
    shots.push(mk('ext-front', '外観パース（道路側）', '道路から見た正面の外観。玄関まわりのデザインと全体のバランスをご確認いただけます。', frontDir));
    const otherDir = road.clone().multiplyScalar(Math.cos(0.7)).addScaledVector(along, -entSide * Math.sin(0.7)).normalize();
    shots.push(mk('ext-front2', '外観パース（別アングル）', '反対側の角から見た外観。建物の奥行きと屋根の形がよくわかります。', otherDir, 'day', 1));
    // 庭側（道路の反対 or 最も窓の多い面）
    const gardenDir = gardenPick ?? road.clone().negate().multiplyScalar(Math.cos(0.45)).addScaledVector(along, Math.sin(0.45)).normalize();
    shots.push(mk('ext-garden', '外観パース（庭側）', '庭側からの外観。大きな窓からの明るさと、庭とのつながりをイメージしてください。', gardenDir));
    shots.push(lowShot(frontDir, '外観パース（見上げ）', '道路際から見上げた外観。塗り壁の面と空の広がり、軒の薄さが際立ちます。'));
    shots.push(mk('ext-morning', '朝のパース', '朝の光が横から差し込む外観。長い影と薄い靄が、塗り壁の質感を引き立てます。', frontDir, 'morning'));
    shots.push(mk('ext-evening', '夕景パース', '夕暮れどき、室内の灯りがともる外観。帰宅したくなる佇まいを演出します。', frontDir, 'evening'));
    shots.push(mk('ext-night', '夜景パース', '夜の外観。窓からこぼれる灯りが、暮らしのぬくもりを伝えます。', frontDir, 'night'));
    // 鳥瞰
    const aerialDir = frontDir.clone();
    const dist = fitDistance(pts, center, aerialDir.clone().negate(), eye, 45, aspect) * 1.6;
    const pos = center.clone().addScaledVector(aerialDir, dist * 0.85).setY(dist * 0.62);
    shots.push({
      id: 'aerial',
      kind: 'aerial',
      title: '鳥瞰パース',
      caption: '上空から見た建物と敷地。駐車スペースやアプローチ、庭の配置を一目でご確認いただけます。',
      view: { pos, target: center.clone().setY(1.5), fov: 45 },
      sunDir: sunForView(pos, center, -1, 45),
      timeOfDay: 'day',
    });
  }
  // 輪切り模型（階ごと）: 壁を腰の高さで切って、道路側の斜め上から見下ろす
  for (const o of meta.outlines) {
    const bb = new THREE.Box2();
    for (const poly of o.polys) for (const p of poly) bb.expandByPoint(p);
    if (bb.isEmpty()) continue;
    const cpts: THREE.Vector3[] = [];
    for (const x of [bb.min.x - 0.4, bb.max.x + 0.4]) for (const z of [bb.min.y - 0.4, bb.max.y + 0.4]) for (const y of [o.y - 0.3, o.y + 1.5]) cpts.push(new THREE.Vector3(x, y, z));
    const tgt = new THREE.Vector3((bb.min.x + bb.max.x) / 2, o.y + 0.5, (bb.min.y + bb.max.y) / 2);
    const elev = (36 * Math.PI) / 180;
    const cfov = 36;
    const d = fitOblique(cpts, tgt, frontDir, elev, cfov, aspect, 1.06);
    const cpos = tgt.clone().addScaledVector(frontDir.clone().setY(0).normalize(), d * Math.cos(elev)).add(new THREE.Vector3(0, d * Math.sin(elev), 0));
    shots.push({
      id: `cut-${o.level}`,
      kind: 'cutaway',
      title: `${floorName(o.level)} 輪切り模型`,
      caption: `${floorName(o.level)}の壁を腰の高さで水平に切り、斜め上から見下ろした模型。部屋のつながり・広さ・家具の配置が一目でわかります。`,
      view: { pos: cpos, target: tgt, fov: cfov },
      sunDir: sunForView(cpos, tgt, -1, 52),
      timeOfDay: 'day',
      level: o.level,
      cutaway: o.level,
    });
  }
  // 3D 間取り図（階ごと）: 海外の 3D フロアプランの見せ方。真上に近い角度・狭い画角（遠近の歪みが少なく図面のように読める）。
  // 向きは図面と同じ（図面の上 = 画面の上。図面の下側 = +Z から見る）: お客様は平面図と見比べるので、道路の向きで回すと
  // 部屋の位置が左右・上下で入れ替わって見えた。周りは消して無地の台の上に置く（Viewer.setPlanLook）
  const axis = plan3dAxis(frontDir);
  for (const o of meta.outlines) {
    const bb = new THREE.Box2();
    for (const poly of o.polys) for (const p of poly) bb.expandByPoint(p);
    if (bb.isEmpty()) continue;
    const ppts: THREE.Vector3[] = [];
    for (const x of [bb.min.x - 0.25, bb.max.x + 0.25]) for (const z of [bb.min.y - 0.25, bb.max.y + 0.25]) for (const y of [o.y, o.y + 1.2]) ppts.push(new THREE.Vector3(x, y, z));
    const tgt = new THREE.Vector3((bb.min.x + bb.max.x) / 2, o.y + 0.4, (bb.min.y + bb.max.y) / 2);
    const elev = (62 * Math.PI) / 180;
    const pfov = 24;
    // 上の道具の帯・下の構図の帯に隠れない余白を取る（図面は端まで見えてこそ）
    const d = fitOblique(ppts, tgt, axis, elev, pfov, aspect, 1.3);
    const ppos = tgt.clone().addScaledVector(axis, d * Math.cos(elev)).add(new THREE.Vector3(0, d * Math.sin(elev), 0));
    shots.push({
      id: `plan3d-${o.level}`,
      kind: 'cutaway',
      title: `${floorName(o.level)} 3D間取り図`,
      caption: `${floorName(o.level)}を真上に近い角度から見た立体の間取り図。周りを消して、部屋の広さ・つながり・家具の置き方だけを見せます。`,
      view: { pos: ppos, target: tgt, fov: pfov },
      sunDir: sunForView(ppos, tgt, -1, 64),
      timeOfDay: 'day',
      level: o.level,
      cutaway: o.level,
      plan: true,
    });
  }
  return shots;
}

/**
 * 3D 間取り図を見る向き（建物からカメラへ。水平）。図面の下側（+Z）から見るので、図面の上が画面の上になる。
 * __NO_PLAN3D_DRAWING_UP を立てると以前の向き（道路側に最も近い壁の軸）
 */
export function plan3dAxis(frontDir: THREE.Vector3): THREE.Vector3 {
  if (!(globalThis as { __NO_PLAN3D_DRAWING_UP?: boolean }).__NO_PLAN3D_DRAWING_UP) return new THREE.Vector3(0, 0, 1);
  const f = frontDir.clone().setY(0).normalize();
  const cands = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)];
  return cands.reduce((a, b) => (b.dot(f) > a.dot(f) ? b : a));
}

/**
 * 断面パース: 建物を鉛直に切って、階段・吹抜・天井高のつながりを見せる。
 * 1 枚目は階段の進行方向に沿って（階段があれば）、2 枚目はそれと直交する向き。
 */
export function sectionShots(model: BuildingModel, meta: BuildingMeta, roadDir: THREE.Vector3, aspect = 16 / 9): Shot[] {
  const b = meta.bbox;
  if (b.isEmpty()) return [];
  const c = b.getCenter(new THREE.Vector3());
  const road = new THREE.Vector3(roadDir.x, 0, roadDir.z).normalize();
  // 階段は、3D に実際に立てる形（core/stairPlan.ts。上の階の図から立てた階段・成り立つ形に直した階段も含む）で見る
  const noPlan = !!(globalThis as { __NO_SECTION_STAIR_PLAN?: boolean }).__NO_SECTION_STAIR_PLAN;
  const planned = noPlan ? [] : planStairs(model).stairs;
  // 立てていない階段（成り立つ形が無い）は、図面の階段の形で「階段まわり」を切らない（成り立たない階段をお客様の断面に出さない）
  const rawStair = () => model.floors[0]?.stairs.find((s) => s.goesUp) ?? model.floors.flatMap((f) => f.stairs)[0];
  const stair = (planned.find((p) => p.level === model.floors[0]?.level) ?? planned[0])?.stair ?? (noPlan || (globalThis as { __NO_SECTION_SKIP_UNBUILT?: boolean }).__NO_SECTION_SKIP_UNBUILT ? rawStair() : undefined);
  // 1 枚目の切断面の法線（取り除く側 = カメラ側）。階段があれば階段の進行方向を含む面
  let n1: THREE.Vector3;
  let through: THREE.Vector3;
  let quarter = 0;
  if (stair) {
    const F = stairFrame(stair);
    n1 = new THREE.Vector3(F.r.x, 0, F.r.y).normalize();
    if (stair.tilt) n1.applyAxisAngle(new THREE.Vector3(0, 1, 0), (-stair.tilt * Math.PI) / 180);
    through = new THREE.Vector3(((stair.minX + stair.maxX) / 2) * MM, 0, ((stair.minY + stair.maxY) / 2) * MM);
    // 折り返し階段（2 列の間に腰壁）は、真ん中で切ると腰壁の中を切ることになり、切り口が白い板 1 枚になって段が 1 段も見えない。
    // 手前の列の真ん中（幅の 1/4 だけカメラ側）で切って、踏板の切り口と、その奥の桁・腰壁を見せる
    if (!noPlan && effectiveStair(stair).kind === 'u') quarter = (F.Lt / 4) * MM;
  } else {
    n1 = road.clone();
    through = c.clone();
  }
  if (n1.dot(road) < -0.05) n1.negate();
  if (quarter) {
    // 列の真ん中が、どこかの階の平行な壁の中に来るときは、列の中で少しずらす（壁の中を切ると、切り口が大きな白い板になる）
    const base = through.clone();
    const hitsWall = (off: number) => {
      const px = (base.x + n1.x * off) / MM;
      const py = (base.z + n1.z * off) / MM;
      return model.floors.some((f) =>
        f.walls.some((w) => {
          const dx = w.b.x - w.a.x;
          const dy = w.b.y - w.a.y;
          const len = Math.hypot(dx, dy);
          if (len < 600 || Math.abs((dx * n1.x + dy * n1.z) / len) > 0.1) return false;
          return Math.abs((w.a.x - px) * n1.x + (w.a.y - py) * n1.z) < (w.thickness || 120) / 2 + 25;
        }),
      );
    };
    const room = Math.max(0, quarter - 0.15);
    let off = quarter;
    if (!(globalThis as { __NO_SECTION_WALL_NUDGE?: boolean }).__NO_SECTION_WALL_NUDGE && hitsWall(quarter)) {
      for (let k = 1; k * 0.05 <= room + 1e-6; k++) {
        const cand = [quarter - k * 0.05, quarter + k * 0.05].find((o) => !hitsWall(o));
        if (cand != null) {
          off = cand;
          break;
        }
      }
    }
    through.addScaledVector(n1, off);
  }
  const topY = b.max.y + 0.3;
  const corners: THREE.Vector3[] = [];
  for (const x of [b.min.x - 0.5, b.max.x + 0.5]) for (const z of [b.min.z - 0.5, b.max.z + 0.5]) for (const y of [meta.basement ? meta.basement.floorMm / 1000 - 0.5 : -0.2, topY]) corners.push(new THREE.Vector3(x, y, z));
  const mk = (id: string, title: string, caption: string, n: THREE.Vector3, p: THREE.Vector3): Shot => {
    const d = n.dot(p);
    // 残る側の点群（取り除く側の角は切断面の上に寄せる）
    const pts = corners.map((q) => {
      const f = q.dot(n) - d;
      return f > 0 ? q.clone().addScaledVector(n, -f) : q.clone();
    });
    const tgt = c.clone().addScaledVector(n, -(c.dot(n) - d)).setY(topY * 0.42);
    const elev = (14 * Math.PI) / 180;
    const fov = 34;
    const dist = fitOblique(pts, tgt, n, elev, fov, aspect, 1.08);
    const pos = tgt.clone().addScaledVector(n, dist * Math.cos(elev)).add(new THREE.Vector3(0, dist * Math.sin(elev), 0));
    return { id, kind: 'section', title, caption, view: { pos, target: tgt, fov }, sunDir: sunForView(pos, tgt, -1, 42), timeOfDay: 'day', section: { nx: n.x, nz: n.z, d } };
  };
  // 切る位置の見直し（sectionCut.ts）: 壁に沿って切れる所・すぐ奥に壁が立つ所を避ける。階段を通る断面は階段の幅の中で、
  // ほかは建物の中ほど（奥行きの 1/4 まで）で
  const range = (n: THREE.Vector3, p: THREE.Vector3): [number, number] => {
    const cs = [b.min.x, b.max.x].flatMap((x) => [b.min.z, b.max.z].map((z) => x * n.x + z * n.z));
    const half = (Math.max(...cs) - Math.min(...cs)) / 4;
    return [p.dot(n) - half, p.dot(n) + half];
  };
  const settle = (n: THREE.Vector3, p: THREE.Vector3, [lo, hi]: [number, number], showpiece = false) => {
    const d0 = n.dot(p);
    let d = settleSection(model, { nx: n.x, nz: n.z }, d0, lo, hi);
    if (showpiece) {
      // 見せ場（主室・吹抜）を通らない断面は、建物の端から 0.9m 入った中で、見せ場を長く通る位置へ移す
      const cs = [b.min.x, b.max.x].flatMap((x) => [b.min.z, b.max.z].map((z) => x * n.x + z * n.z));
      d = showpieceSection(model, { nx: n.x, nz: n.z }, d, Math.min(...cs) + 0.9, Math.max(...cs) - 0.9);
    }
    return d === d0 ? p : p.clone().addScaledVector(n, d - d0);
  };
  let r1 = range(n1, through);
  if (stair) {
    const cs = [stair.minX, stair.maxX].flatMap((x) => [stair.minY, stair.maxY].map((y) => x * MM * n1.x + y * MM * n1.z));
    r1 = [Math.min(...cs) + 0.15, Math.max(...cs) - 0.15];
  }
  const p1 = settle(n1, through, r1, !stair);
  const shots: Shot[] = [];
  shots.push(
    mk(
      'section-1',
      stair ? '断面パース（階段まわり）' : '断面パース',
      '建物を縦に切った断面。各階の天井の高さ、階段や吹抜のつながり、窓の高さの関係が一目でわかります。',
      n1,
      p1,
    ),
  );
  const n2 = new THREE.Vector3(-n1.z, 0, n1.x);
  if (n2.dot(road) < -0.05) n2.negate();
  shots.push(mk('section-2', '断面パース（直交方向）', '反対の向きに切った断面。LDK の奥行きと天井高、上下階の関係をご確認いただけます。', n2, settle(n2, c, range(n2, c), true)));
  return shots.map((s) => retitleSection(model, s));
}

interface WinInfo {
  center: THREE.Vector3;
  width: number;
  weight: number;
  /** 窓から部屋の内側へ向かう水平の単位ベクトル */
  inward: THREE.Vector3;
  /** 腰高（m）。掃き出し窓は 0 */
  sill: number;
}

export type { RayFn } from './shotFrame';

const COURT_NAME = /中庭|坪庭|パティオ|ライトコート|ドッグラン/;
const LIVING_TYPES = ['ldk', 'living', 'dining'];
/** 器具（便器・浴槽）を内観のカットに写さない部屋 */
const SANITARY_TYPES = ['toilet', 'bath'];

function inPoly2(x: number, z: number, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distToPoly2(p: THREE.Vector3, poly: THREE.Vector2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    best = Math.min(best, distToSeg2(p, new THREE.Vector3(a.x, 0, a.y), new THREE.Vector3(b.x, 0, b.y)));
  }
  return best;
}

function rotY(v: THREE.Vector3, deg: number): THREE.Vector3 {
  const a = (deg * Math.PI) / 180;
  return new THREE.Vector3(v.x * Math.cos(a) - v.z * Math.sin(a), 0, v.x * Math.sin(a) + v.z * Math.cos(a));
}

/** 1 つの階の、カット選びに使う手掛かり（家具の箱・階段・吹抜） */
interface LevelCtx {
  level: number;
  boxes: FrameBox[];
  stairs: FrameRect[];
  floorHoles: THREE.Vector2[][];
  ceilHoles: THREE.Vector2[][];
  /** 立てない所（この階の吹抜・中庭） */
  holes: THREE.Vector2[][];
  /** トイレ・浴室の区画 */
  sanitaryRooms: THREE.Vector2[][];
  /** ベッドの範囲（寝具の箱を、枠・ヘッドボードの分 0.25m 広げ、高さは床から 1.2m まで） */
  beds: FrameBox[];
  /** 閉じた戸の板の位置（平面の線分）。ガラスの戸ごしの絵を見分ける */
  leaves: { ax: number; az: number; bx: number; bz: number }[];
  /**
   * この階で、画面の主役になりうる物の平面の範囲（家具・設備の全部、外に面した窓、階段、吹抜と階段の口、玄関戸）。
   * 見える範囲にどれも無い向きは、壁と床と天井しか写らない（光線を飛ばす前に落とす）
   */
  spots: Spot[];
}

/** 主役になりうる物の平面の範囲（furn = 家具・設備） */
type Spot = FrameRect & { furn?: boolean };

/**
 * 点検用: カット選びの途中経過（部屋ごとに、採点した候補の上位と、出せない理由）を受け取る入れ物。
 * 点検用の撮影ページ（render.html?shotdebug=件数）だけが渡す。本体の画面・お客様に出る経路では渡さない（何も記録しない）
 */
export interface ShotPickProbe {
  /** 部屋ごとに残す候補の数 */
  keep: number;
  /** 「部屋 id + 室名」ごとの記録（pts = 立てる所の数、top = 候補の良い順、at = 名指しで確かめた構図） */
  rooms: Record<string, { pts: number; top: ShotPickCand[]; at?: ShotPickCand[]; screened?: Record<string, number> }>;
  /** 名指しで確かめたい構図（その部屋の決まりで数えて、出せるか・なぜ出せないかを rooms[…].at に残す）。x・z は m、yaw は度 */
  at?: { roomId: string; x: number; z: number; yaw: number }[];
}
export interface ShotPickCand {
  ok: boolean;
  why: string;
  score: number;
  x: number;
  z: number;
  yaw: number;
  frontal: boolean;
  st: Record<string, number>;
}
const probeCand = (c: { pos: THREE.Vector3; dir: THREE.Vector3; st: FrameStats; score: number; frontal?: boolean; whole?: number }, ok: boolean, why: string): ShotPickCand => ({
  ok,
  why,
  score: +c.score.toFixed(2),
  x: +c.pos.x.toFixed(2),
  z: +c.pos.z.toFixed(2),
  yaw: Math.round((Math.atan2(c.dir.z, c.dir.x) * 180) / Math.PI),
  frontal: !!c.frontal,
  st: { ...Object.fromEntries(Object.entries(c.st).map(([k, v]) => [k, +(v as number).toFixed(2)])), ...(c.whole === undefined ? {} : { whole: +c.whole.toFixed(2) }) },
});

/** カット選びの入れ物（部屋ごとに、画面の内訳を数えるための手掛かりを作る） */
interface ShotCtx {
  model: BuildingModel;
  meta: BuildingMeta;
  occupancy: Map<string, Footprint[]>;
  aspect: number;
  ray: RayFn;
  wins: WinQuad[];
  levels: Map<number, LevelCtx>;
  entry?: { x: number; z: number; r: number; level: number };
  probe?: ShotPickProbe;
}

/** 光線の関数が渡されないとき（3D を作らずに呼ぶとき）の代わり: 立っている部屋の多角形の辺までの距離 */
function polyRay(meta: BuildingMeta): RayFn {
  return (o, d, far) => {
    const h = Math.hypot(d.x, d.z);
    if (h < 1e-6) return far;
    const ri = meta.rooms.filter((r) => r.floorY <= o.y + 0.3 && o.y - r.floorY < 2.8 && r.poly.length >= 3 && inPoly2(o.x, o.z, r.poly)).sort((a, b) => a.room.area - b.room.area)[0];
    if (!ri) return far;
    let t = Infinity;
    for (let i = 0; i < ri.poly.length; i++) {
      const a = ri.poly[i];
      const b = ri.poly[(i + 1) % ri.poly.length];
      const ex = b.x - a.x;
      const ez = b.y - a.y;
      const den = d.x * ez - d.z * ex;
      if (Math.abs(den) < 1e-9) continue;
      const k = ((a.x - o.x) * ez - (a.y - o.z) * ex) / den;
      const u = ((a.x - o.x) * d.z - (a.y - o.z) * d.x) / den;
      if (k > 1e-4 && u >= 0 && u <= 1) t = Math.min(t, k);
    }
    return Math.min(far, t);
  };
}

function makeShotCtx(model: BuildingModel, meta: BuildingMeta, occupancy: Map<string, Footprint[]>, aspect: number, ray: RayFn | undefined, probe?: ShotPickProbe): ShotCtx {
  const wins: WinQuad[] = [];
  const winSpots = new Map<number, FrameRect[]>();
  const decks = skipDecks(model);
  for (const f of model.floors) {
    for (const o of skipOpenings(decks, f)) {
      if (o.kind !== 'window' || o.interior) continue;
      const w = f.walls.find((x) => x.id === o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const y0 = (f.elevation + o.sill) * MM;
      const q = { ax: (w.a.x + ux * o.t0) * MM, az: (w.a.y + uy * o.t0) * MM, bx: (w.a.x + ux * o.t1) * MM, bz: (w.a.y + uy * o.t1) * MM, y0, y1: y0 + o.height * MM };
      wins.push(q);
      if (!winSpots.has(f.level)) winSpots.set(f.level, []);
      winSpots.get(f.level)!.push({ minX: Math.min(q.ax, q.bx), maxX: Math.max(q.ax, q.bx), minZ: Math.min(q.az, q.bz), maxZ: Math.max(q.az, q.bz) });
    }
  }
  const levels = new Map<number, LevelCtx>();
  for (const f of model.floors) {
    const rooms = meta.rooms.filter((r) => r.floor.level === f.level);
    const boxes: FrameBox[] = [];
    const beds: FrameBox[] = [];
    for (const ri of rooms) {
      for (const o of occupancy.get(ri.room.id) ?? []) {
        if (/bedding/.test(o.key ?? '') && (o.maxX - o.minX) * (o.maxZ - o.minZ) >= 0.8) beds.push({ minX: o.minX - 0.25, maxX: o.maxX + 0.25, minZ: o.minZ - 0.25, maxZ: o.maxZ + 0.25, y0: ri.floorY, y1: ri.floorY + 1.2, cls: 'bed' });
      }
      // トイレ・浴室の中の器具（便器・手洗い・浴槽）は、どの部屋のカットにも写さない
      const sanitary = SANITARY_TYPES.includes(ri.room.type);
      for (const o of occupancy.get(ri.room.id) ?? []) {
        // 天井の間接照明・照明器具・ラグは、家具（主役）にも障害物にも数えない
        if (/cove|lamp|shade|rug|curtain|glow|downlight/i.test(o.key ?? '')) continue;
        const y1 = ri.floorY + o.maxY;
        const y0 = Math.min(o.baseY ?? ri.floorY, y1 - 0.02);
        boxes.push({ minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ, y0, y1, cls: furnClass(o.key), hood: /hood/i.test(o.key ?? ''), ...(o.key === CHAIR_KEY ? { chair: true } : {}), ...(sanitary ? { sanitary } : {}) });
      }
    }
    const rect = (s: { minX: number; minY: number; maxX: number; maxY: number }): FrameRect => ({ minX: s.minX * MM, maxX: s.maxX * MM, minZ: s.minY * MM, maxZ: s.maxY * MM });
    const rectPoly = (r: FrameRect) => [new THREE.Vector2(r.minX, r.minZ), new THREE.Vector2(r.maxX, r.minZ), new THREE.Vector2(r.maxX, r.maxZ), new THREE.Vector2(r.minX, r.maxZ)];
    const voidsHere = rooms.filter((r) => r.room.type === 'void' && r.poly.length >= 3).map((r) => r.poly);
    const voidsAbove = meta.rooms.filter((r) => r.floor.level === f.level + 1 && r.room.type === 'void' && r.poly.length >= 3).map((r) => r.poly);
    const courts = rooms.filter((r) => COURT_NAME.test(r.room.name) && r.poly.length >= 3).map((r) => r.poly);
    const polyRect = (poly: THREE.Vector2[]): FrameRect => ({ minX: Math.min(...poly.map((q) => q.x)), maxX: Math.max(...poly.map((q) => q.x)), minZ: Math.min(...poly.map((q) => q.y)), maxZ: Math.max(...poly.map((q) => q.y)) });
    const spots: Spot[] = [];
    for (const ri of rooms) for (const o of occupancy.get(ri.room.id) ?? []) spots.push({ minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ, furn: true });
    spots.push(...(winSpots.get(f.level) ?? []), ...f.stairs.map(rect), ...voidsHere.map(polyRect), ...voidsAbove.map(polyRect), ...courts.map(polyRect));
    const ent = meta.entrance;
    if (ent && ent.level === f.level) spots.push({ minX: ent.pos.x - ent.width / 2, maxX: ent.pos.x + ent.width / 2, minZ: ent.pos.z - ent.width / 2, maxZ: ent.pos.z + ent.width / 2 });
    levels.set(f.level, {
      level: f.level,
      boxes,
      spots,
      stairs: f.stairs.map(rect),
      // 1 階の void は中庭（空に開いた区画）。床の穴ではない
      floorHoles: [...(f.level > 1 ? voidsHere : []), ...f.stairs.filter((s) => !s.goesUp).map((s) => rectPoly(rect(s)))],
      ceilHoles: [...voidsAbove, ...f.stairs.filter((s) => s.goesUp).map((s) => rectPoly(rect(s)))],
      holes: [...voidsHere, ...courts],
      sanitaryRooms: rooms.filter((r) => SANITARY_TYPES.includes(r.room.type) && r.poly.length >= 3).map((r) => r.poly),
      beds,
      // 室内の戸は閉じて描く（building.ts の DoorInfo）。開き戸は吊元から、引戸は板の中心から、閉じた向きに板の幅
      leaves: meta.doors
        .filter((d) => d.level === f.level && d.kind !== 'roll' && d.staticOpen < 0.5)
        .map((d) => {
          const cx = Math.cos(d.yaw0);
          const cz = -Math.sin(d.yaw0);
          const k0 = d.kind === 'swing' ? 0 : -d.width / 2;
          const k1 = d.kind === 'swing' ? d.width : d.width / 2;
          return { ax: d.origin.x + cx * k0, az: d.origin.z + cz * k0, bx: d.origin.x + cx * k1, bz: d.origin.z + cz * k1 };
        }),
    });
  }
  const e = meta.entrance;
  return { model, meta, occupancy, aspect, ray: ray ?? polyRay(meta), wins, levels, entry: e ? { x: e.pos.x, z: e.pos.z, r: e.width / 2 + 0.12, level: e.level } : undefined, probe };
}

/** その部屋に立ったときの、画面の内訳を数える手掛かり */
function sceneOf(ctx: ShotCtx, ri: BuildingMeta['rooms'][number], ownOnly = false): FrameScene {
  const lv = ctx.levels.get(ri.floor.level)!;
  return {
    own: ownOnly ? ri.poly : undefined,
    room: ri.poly,
    outdoor: lv.holes,
    sanitaryRooms: lv.sanitaryRooms,
    beds: lv.beds,
    ray: ctx.ray,
    floorY: ri.floorY,
    // スキップフロアの天井は階の床から測る（床だけが動いている）
    ceilY: ri.floor.elevation * MM + (ri.room.ceilingHeight ?? ri.floor.ceilingHeight) * MM,
    boxes: lv.boxes,
    wins: ctx.wins,
    stairs: lv.stairs,
    floorHoles: lv.floorHoles,
    ceilHoles: lv.ceilHoles,
    entry: ctx.entry && ctx.entry.level === ri.floor.level ? ctx.entry : undefined,
    leaves: lv.leaves.map((l) => ({ ...l, y0: ri.floorY, y1: ri.floorY + 2.0 })),
  };
}

/**
 * 部屋の中の、カメラを置ける所（床の高さ）。部屋の形（L 字・コの字）どおりに格子を歩き、
 * 壁の際・家具の上と際・階段の上・吹抜と中庭・中に入れ子になった小部屋・戸の前は除く
 * （ベッドの真上や棚の中から撮ったカットがあった: 低い家具も「上には立たない」）
 */
function standPoints(ctx: ShotCtx, ri: BuildingMeta['rooms'][number], margin: number, step: number, corners = false, tight = false): THREE.Vector3[] {
  // 玄関・ホール（tight）は狭いので、家具・戸からの離れを詰める（下足入れの 0.6m 手前・戸の 0.6m 手前を除くと、立てる所がほとんど残らない）
  const tallGap = tight ? 0.35 : 0.6;
  const lowGap = tight ? 0.2 : 0.3;
  const doorGap = tight ? 0.4 : 0.6;
  const lv = ctx.levels.get(ri.floor.level)!;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of ri.poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.y);
    maxZ = Math.max(maxZ, p.y);
  }
  const nested = ctx.meta.rooms.filter((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area && o.poly.length >= 3);
  const out: THREE.Vector3[] = [];
  const nxs = Math.max(1, Math.round((maxX - minX - 2 * margin) / step));
  const nzs = Math.max(1, Math.round((maxZ - minZ - 2 * margin) / step));
  for (let i = 0; i <= nxs; i++) {
    for (let j = 0; j <= nzs; j++) {
      const x = minX + margin + ((maxX - minX - 2 * margin) * i) / nxs;
      const z = minZ + margin + ((maxZ - minZ - 2 * margin) * j) / nzs;
      if (!inPoly2(x, z, ri.poly)) continue;
      const pos = new THREE.Vector3(x, ri.floorY, z);
      if (distToPoly2(pos, ri.poly) < margin - 1e-6) continue;
      if (lv.holes.some((h) => inPoly2(x, z, h))) continue;
      if (nested.some((o) => inPoly2(x, z, o.poly))) continue;
      if (lv.stairs.some((r) => x > r.minX - 0.15 && x < r.maxX + 0.15 && z > r.minZ - 0.15 && z < r.maxZ + 0.15)) continue;
      const blocked = lv.boxes.some((b) => {
        const top = b.y1 - ri.floorY;
        if (top < 0.25 || b.y0 - ri.floorY > 2.0) return false;
        const c = top > 1.4 ? tallGap : lowGap;
        return x > b.minX - c && x < b.maxX + c && z > b.minZ - c && z < b.maxZ + c;
      });
      if (blocked) continue;
      if (ctx.meta.doorLeaves.some((d) => Math.abs(d.a.y - ri.floorY) < 0.5 && distToSeg2(pos, d.a, d.b) < doorGap)) continue;
      out.push(pos);
    }
  }
  if (corners) {
    // 小さな個室は、建築写真の作法どおり「部屋の隅」と「入口の内側」にも立つ（対角を広角で撮ると、ベッド・机の全体と窓が 1 枚に入る）。
    // 格子の点だけだと、家具から 30cm 離れた所しか残らず、ベッドが画面の下の縁で切れる絵になる
    const extra: THREE.Vector3[] = [];
    const inner = largestInnerRect(ri.room.polygon, 5);
    if (inner) {
      const R = { minX: inner.minX * MM, maxX: inner.maxX * MM, minZ: inner.minY * MM, maxZ: inner.maxY * MM };
      for (const [x, z] of [
        [R.minX + 0.3, R.minZ + 0.3],
        [R.maxX - 0.3, R.minZ + 0.3],
        [R.minX + 0.3, R.maxZ - 0.3],
        [R.maxX - 0.3, R.maxZ - 0.3],
      ])
        extra.push(new THREE.Vector3(x, ri.floorY, z));
    }
    const cx = ri.poly.reduce((a, q) => a + q.x, 0) / ri.poly.length;
    const cz = ri.poly.reduce((a, q) => a + q.y, 0) / ri.poly.length;
    for (const d of ctx.meta.doorLeaves) {
      if (Math.abs(d.a.y - ri.floorY) > 0.5) continue;
      const mid = d.a.clone().add(d.b).multiplyScalar(0.5).setY(ri.floorY);
      if (distToPoly2(mid, ri.poly) > 0.35) continue;
      const toC = new THREE.Vector3(cx - mid.x, 0, cz - mid.z);
      if (toC.lengthSq() < 0.04) continue;
      extra.push(mid.addScaledVector(toC.normalize(), 0.55));
    }
    for (const pos of extra) {
      const { x, z } = pos;
      if (!inPoly2(x, z, ri.poly) || distToPoly2(pos, ri.poly) < 0.22) continue;
      if (lv.holes.some((h) => inPoly2(x, z, h)) || nested.some((o) => inPoly2(x, z, o.poly))) continue;
      if (lv.stairs.some((r) => x > r.minX - 0.15 && x < r.maxX + 0.15 && z > r.minZ - 0.15 && z < r.maxZ + 0.15)) continue;
      // 家具の上には立たない（背の高い家具は 30cm 離れる）
      const over = lv.boxes.some((b) => {
        const top = b.y1 - ri.floorY;
        if (top < 0.25 || b.y0 - ri.floorY > 2.0) return false;
        const c = top > 1.4 ? 0.3 : 0.1;
        return x > b.minX - c && x < b.maxX + c && z > b.minZ - c && z < b.maxZ + c;
      });
      if (over) continue;
      if (out.some((q) => Math.hypot(q.x - x, q.z - z) < 0.2)) continue;
      out.push(pos);
    }
  }
  return out;
}

/** 部屋の壁の向き（度。0〜90）。長い辺の向きを 90° で畳んだもの = 正対のカットの軸 */
function roomAxisDeg(poly: THREE.Vector2[]): number {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ang = Math.atan2(b.y - a.y, b.x - a.x) * 4;
    sx += Math.cos(ang) * len;
    sy += Math.sin(ang) * len;
  }
  const deg = ((Math.atan2(sy, sx) / 4) * 180) / Math.PI;
  return ((deg % 90) + 90) % 90;
}

/** 家具が画面の左右の端で切れる数（ソファ・食卓が縁で半分になるカットを避ける。長い物・小さい物・キッチンの部品は軽く） */
function edgeCut(occ: Footprint[], pos: THREE.Vector3, dir: THREE.Vector3, halfH: number, diag: number): number {
  let cut = 0;
  for (const o of occ) {
    if (o.maxY < 0.4) continue;
    const size = Math.max(o.maxX - o.minX, o.maxZ - o.minZ);
    let inside = 0;
    let edge = 0;
    let behind = 0;
    for (const [cx, cz] of [
      [o.minX, o.minZ],
      [o.maxX, o.minZ],
      [o.minX, o.maxZ],
      [o.maxX, o.maxZ],
    ]) {
      const vx = cx - pos.x;
      const vz = cz - pos.z;
      const d = Math.hypot(vx, vz);
      const dot = d < 0.05 ? -1 : (vx * dir.x + vz * dir.z) / d;
      if (dot <= 0) {
        behind++;
        continue;
      }
      const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
      if (ang < halfH) inside++;
      else if (d < diag && d > 1.2) edge++;
    }
    if (inside > 0 && edge > 0 && behind === 0) {
      const unit = /cabinet|counter|handle|carcass|stainless|hood|screen|cupboard/.test(o.key ?? '');
      cut += unit ? 0.15 : size > 2.0 || size < 0.6 ? 0.35 : 1;
    }
  }
  return cut;
}

/** カットの候補 1 つ（立ち位置・向き・画面の内訳・点） */
interface Cand {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  st: FrameStats;
  rate: FrameRating;
  score: number;
  /** 壁に正対（1 点透視）か */
  frontal: boolean;
  /** 部屋の主役の家具（ベッド・机・食卓）の全体が画面に入っている割合（0〜1。主役の家具を決めていない部屋は 1） */
  whole: number;
  /** 手前の椅子の肘掛けが縁にのぞく絵・戸の大写しがふさぐ玄関の絵だけに付く: それをよけてずらした絵（無ければ自分）を返す */
  clear?: () => Cand;
  /** 縦位置 3:4 で出す（画角は TALL_VFOV） */
  portrait?: boolean;
}

/**
 * 家具の箱の全体が画面に入っている割合（0〜1）: 天面の 4 隅と、床に接する 4 隅のうち、画面の中（縁から 3% 内側）に入っている数。
 * 個室のカットは、ベッド・机の全体が見えて初めて部屋の広さが伝わる。カメラの真下・すぐ手前で下の縁に切れる家具は、
 * 画面に占める割合は大きくても「全体が見える」には数えない
 */
export function boxInFrame(b: FrameBox, floorY: number, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number): number {
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  let n = 0;
  for (const y of [b.y1, Math.max(floorY, b.y0 - 0.3)]) {
    for (const [x, z] of [
      [b.minX, b.minZ],
      [b.maxX, b.minZ],
      [b.minX, b.maxZ],
      [b.maxX, b.maxZ],
    ]) {
      const vx = x - pos.x;
      const vz = z - pos.z;
      const depth = vx * dir.x + vz * dir.z;
      if (depth < 0.4) continue;
      const sx = (-vx * dir.z + vz * dir.x) / depth / tanH;
      const sy = ((y - pos.y) / depth - tilt) / tanV;
      if (Math.abs(sx) <= 0.97 && Math.abs(sy) <= 0.97) n++;
    }
  }
  return n / 8;
}

/**
 * 2.2m 以内のラウンジチェアが、画面の縁に一部だけのぞくか（全体の半分も入らないのに、どこかが画面に入る）。
 * 椅子は後から届くのでカット選びの光線には当たらず、すぐ横に立って肘掛けだけが下の縁に写っていた。__NO_CHAIR_PEEK で切る
 */
export function chairPeeks(boxes: FrameBox[], floorY: number, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number): boolean {
  if ((globalThis as { __NO_CHAIR_PEEK?: boolean }).__NO_CHAIR_PEEK) return false;
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  return boxes.some((b) => {
    if (!b.chair || Math.hypot((b.minX + b.maxX) / 2 - pos.x, (b.minZ + b.maxZ) / 2 - pos.z) > 2.2) return false;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    let n = 0;
    let all = 0;
    // 椅子は斜めに置くので、箱の四隅（椅子の無い所）ではなく、座と肘掛けの広がり（半径 35cm・床から 35〜60cm）で見る
    for (const r of [0.12, 0.24, 0.35])
      for (let i = 0; i < 16; i++)
        for (const y of [0.35, 0.5, 0.6]) {
          all++;
          const vx = cx + r * Math.cos((i * Math.PI) / 8) - pos.x;
          const vz = cz + r * Math.sin((i * Math.PI) / 8) - pos.z;
          const depth = vx * dir.x + vz * dir.z;
          if (depth < 0.1) continue;
          if (Math.abs((-vx * dir.z + vz * dir.x) / depth / tanH) <= 1 && Math.abs(((floorY + y - pos.y) / depth - tilt) / tanV) <= 1) n++;
        }
    const share = n / all;
    return share > 0 && share < 0.5;
  });
}

/** 玄関・ホールの横長の絵で、戸の大写しが画面の 1/3 をふさいでいて、階段も写っているか（__NO_ENTRY_DOOR_WIDE で切る） */
export const doorTooWide = (st: FrameStats): boolean => !(globalThis as { __NO_ENTRY_DOOR_WIDE?: boolean }).__NO_ENTRY_DOOR_WIDE && st.door >= 0.35 && st.stairs + st.open >= 0.04;

/** 戸の大写しの絵（old）の代わりに、階段を主役にした縦位置の絵（st）を出してよいか。よければ点、だめなら null */
export function stairOverDoor(old: FrameStats, st: FrameStats): number | null {
  const stairs = st.stairs + st.open;
  if (st.door > 0.1 || stairs < Math.max(0.06, old.stairs + old.open) || st.mid < 0.2 || st.sanitary > 0 || st.nearWall > 0.12 || st.block > 0.03 || st.wall > 0.7 || st.floor < 0.08) return null;
  return Math.min(stairs, 0.25) * 14 + Math.min(st.mid, 0.6) * 4 + st.depth * 0.3 - st.door * 20 - st.wall * 4 - st.nearWall * 10 - st.cut * 4;
}

/** 縦位置のカットの縦の画角（横 62°） */
const TALL_VFOV = (Math.atan(Math.tan((62 * Math.PI) / 360) / PORTRAIT_ASPECT) * 360) / Math.PI;

interface EvalOpts {
  /** 点検用: 光線を飛ばす前・途中で落とした候補の数を、理由ごとに足し込む入れ物 */
  tally?: Record<string, number>;
  eyeH: number;
  /** 見る先の高さ（床から m）と距離（m）。レンズのずらし量になる */
  lookY: number;
  lookL: number;
  vfov: number;
  goal: FrameGoal;
  /** 部屋の家具（画面の端で切れる家具の減点用） */
  occ: Footprint[];
  diag: number;
  /** 部屋ごとの加点（見せたい物の方を向いている、など） */
  extra?: (pos: THREE.Vector3, dir: THREE.Vector3, st: FrameStats) => number;
  /** 部屋の主役の家具（寝室のベッド・書斎の机・個室の食卓や机）。全体が画面に入る向きを選ぶ。空なら見ない */
  mains?: FrameBox[];
  floorY: number;
  /** この階で主役になりうる物の平面の範囲（LevelCtx.spots） */
  spots: Spot[];
}

/** 目の高さで水平に一周する光線の本数（7.5° 刻み）と長さ（m。これより先は「ひらけている」とだけ分かればよい） */
const RING_N = 48;
const RING_FAR = 4;
/** 「目の前がふさがっている」: 画面の横幅のうち、この距離（m）以内に物がある割合が、この値以上（玄関・ホールは決まりが厳しいので低め） */
const RING_NEAR = 1.1;
const RING_SHUT = 0.35;
const RING_SHUT_ENTRY = 0.25;
/** 「壁しか写らない」: 画面の横幅のうち、何も無い壁の列（手前に家具・窓・階段が無い）がこの割合以上 */
const RING_BLANK = 0.95;
/** 「何も無い壁が大半」: 何も無い壁の列だけで、出せない上限をこれだけ超える */
const RING_WALL_OVER = 0.08;

/**
 * 立ち位置から見て、平面の範囲 r が掛かる方角（輪の番号ごと）に、そこまでの距離（いちばん近い点）を書き込む。
 * 方角は 4 隅の最小〜最大に、輪 1 刻み分の余裕を足して広めに取る（見落とさない側）
 */
function markSpot(near: Float64Array, r: FrameRect, px: number, pz: number): void {
  const nx = Math.max(r.minX, Math.min(r.maxX, px));
  const nz = Math.max(r.minZ, Math.min(r.maxZ, pz));
  const d = Math.hypot(nx - px, nz - pz);
  if (d > RING_FAR + 0.5) return;
  const n = near.length;
  if (d < 1e-6) {
    for (let k = 0; k < n; k++) near[k] = 0;
    return;
  }
  const mid = Math.atan2((r.minZ + r.maxZ) / 2 - pz, (r.minX + r.maxX) / 2 - px);
  let lo = 0;
  let hi = 0;
  for (const x of [r.minX, r.maxX]) {
    for (const z of [r.minZ, r.maxZ]) {
      let a = Math.atan2(z - pz, x - px) - mid;
      a = Math.atan2(Math.sin(a), Math.cos(a));
      lo = Math.min(lo, a);
      hi = Math.max(hi, a);
    }
  }
  const step = (2 * Math.PI) / n;
  const k0 = Math.floor((mid + lo) / step - 1);
  const k1 = Math.ceil((mid + hi) / step + 1);
  for (let k = k0; k <= k1 && k < k0 + n; k++) {
    const i = ((k % n) + n) % n;
    if (d < near[i]) near[i] = d;
  }
}

/**
 * 立てる所 × 向き（22.5° 刻み＋壁に正対の 4 方向）を採点して、出せる見込みのある候補を良い順に返す。
 * 粗い格子（9×5）で全部を見て、上位だけ細かい格子（15×9）で数え直す。
 *
 * 候補の 9 割は「出せない」向き（壁に張り付き・目の前に物・主役の家具が見切れる）なので、そこに光線を使わない:
 *  1. 主役の家具（ベッド・机）が画面に半分も入らない向きは、箱の位置だけで分かる。光線を飛ばさずに落とす（どの格子で数えても落ちる）
 *  2. 立ち位置ごとに、目の高さで水平に一周（48 本・長さ 4m の光線）して、まわりの見通しを知る。これを全部の向きで使い回す:
 *     a. 画面の横幅の 35% 以上（玄関・ホールは 25%）が 1.1m 以内でふさがっている向きは落とす（壁・背の高い家具・戸のすぐ前。
 *        画面の 2 割が近い壁、または 7% が目の高さの物なら出せない決まりなので、どの格子で数えても落ちる）
 *     b. 輪の光線が何も無い壁に当たり、そこまでの間に家具・窓・階段・吹抜・玄関戸のどれも無い方角は「何も無い壁の列」。
 *        画面の横幅の 95% 以上がこの列なら落とす（壁と床と天井しか写らない = 主役なし）。この列の壁だけで、何も無い壁の上限
 *        （68%。玄関・ホールは 45%）を 8 ポイント以上超える向きも落とす
 *  3. 粗い格子も細かい格子も、数えている途中で「出せない」と決まったら（壁に張り付き・目の高さの物・何も無い壁・窓の外だけ などの本数が
 *     上限を超えたら）、残りの光線を飛ばさずに見切る。出せない候補の点は、どこでも使わない。見通しの短い列・画面の真ん中の行から先に数えて、早く決める
 *  4. 細かく見直すのは、粗い格子で出せる候補から先に 48 件まで。足りない分は、主役が写らなかっただけの候補で埋める（細かい格子なら写ることがある）。
 *     粗い格子で上限を超えた候補は、細かく見直さない
 * 返すのは、細かい格子で最後まで数えた候補だけ（出せるもの = rate.ok と、主役が足りずに落ちたもの）
 */
function evalViews(ctx: ShotCtx, sc: FrameScene, pts: THREE.Vector3[], axisDeg: number, o: EvalOpts): Cand[] {
  const halfH = Math.atan(Math.tan((o.vfov * Math.PI) / 360) * ctx.aspect);
  const tilt = (o.lookY - o.eyeH) / o.lookL;
  const yaws: { deg: number; frontal: boolean }[] = [];
  for (let k = 0; k < 4; k++) yaws.push({ deg: axisDeg + k * 90, frontal: true });
  for (let k = 0; k < 16; k++) {
    const deg = k * 22.5;
    if (yaws.some((y) => Math.abs(((deg - y.deg + 540) % 360) - 180) < 8)) continue;
    yaws.push({ deg, frontal: false });
  }
  /** 主役の家具の全体が見える割合（家具ごと）。主役を決めていない部屋は空 */
  const wholeOf = (pos: THREE.Vector3, dir: THREE.Vector3) => (o.mains?.length ? o.mains.map((b) => boxInFrame(b, o.floorY, pos, dir, tilt, o.vfov, ctx.aspect)) : []);
  const rateOf = (pos: THREE.Vector3, dir: THREE.Vector3, frontal: boolean, each: number[], nx: number, ny: number, nearAt?: (sx: number) => number): Cand | null => {
    const st = frameStatsUnless(o.goal, sc, pos, dir, tilt, o.vfov, ctx.aspect, nx, ny, nearAt);
    if (!st) return null;
    // 細かい格子で数えたとき: 行の間に落ちる横長の高窓・細い窓を、窓の形から数え直す（その分は、壁に数えられていた）
    if (ny >= 9 && st.win < 0.08) {
      const thin = thinWindowShare(sc, pos, dir, tilt, o.vfov, ctx.aspect, ny);
      if (thin > st.win) {
        st.wall = Math.max(0, st.wall - (thin - st.win));
        st.win = thin;
      }
    }
    const rate = rateFrame(st, o.goal);
    let score = rate.score;
    score -= Math.min(edgeCut(o.occ, pos, dir, halfH, o.diag), 3) * 0.7;
    // 正対のカットは、左右の壁が同じくらいの幅で入る（左右対称ぎみ）ほど良い
    if (frontal) score += 0.6 * (Math.min(st.left, st.right) / Math.max(0.5, st.left, st.right));
    if (o.extra) score += o.extra(pos, dir, st);
    // 主役の家具の全体が見えるほど良い。半分も入らない向き（ベッドの真上・机のすぐ横）は出さない
    let whole = 1;
    if (each.length) {
      whole = Math.max(...each);
      score += whole * 3;
      // ベッドが 2 台並ぶ寝室は、2 台とも入る引きの絵が良い（1 台だけ全体が見えて、もう 1 台が下の縁で切れる絵にしない）
      if (each.length > 1) score += (each.reduce((p, q) => p + q, 0) / each.length) * 4 - 2;
    }
    return { pos, dir, st, rate, score, frontal, whole };
  };
  shotCost.rooms++;
  const ringDir = new THREE.Vector3();
  const halfDeg = (halfH * 180) / Math.PI;
  const tanH = Math.tan(halfH);
  const tanV = Math.tan((o.vfov * Math.PI) / 360);
  // 玄関・ホールは、遠くに見える隣の部屋の家具を主役に数えない（frameStats の own: 部屋の外 0.4m より先で、立ち位置から 1.5m より遠い家具）。
  // 主役になりうる物からも同じに外す。家具の縁を 0.2m 刻みで見るので、0.1m ずつ余裕を足す（見落とさない側）
  const own = sc.own;
  const inOwn = new Set<Spot>();
  if (own) {
    for (const r of o.spots) {
      if (!r.furn) continue;
      const nx = Math.max(1, Math.ceil((r.maxX - r.minX) / 0.2));
      const nz = Math.max(1, Math.ceil((r.maxZ - r.minZ) / 0.2));
      let hit = own.some((q) => q.x >= r.minX && q.x <= r.maxX && q.y >= r.minZ && q.y <= r.maxZ);
      for (let i = 0; i <= nx && !hit; i++) {
        for (let j = 0; j <= nz && !hit; j++) {
          if (i > 0 && i < nx && j > 0 && j < nz) continue;
          const x = r.minX + ((r.maxX - r.minX) * i) / nx;
          const z = r.minZ + ((r.maxZ - r.minZ) * j) / nz;
          hit = inPoly2(x, z, own) || distToPoly2(new THREE.Vector3(x, 0, z), own) <= 0.5;
        }
      }
      if (hit) inOwn.add(r);
    }
  }
  const wallMax = sureFailLimits(o.goal).wall + RING_WALL_OVER;
  const coarse: { c: Cand; each: number[]; ring: Float64Array }[] = [];
  for (const p of pts) {
    const pos = p.clone();
    pos.y += o.eyeH;
    // 壁の中・柱の際には立たない（四方のどこかが 0.3m 以内）
    shotCost.rays += 4;
    if ([0, 90, 180, 270].some((a) => sc.ray(pos, rotY(new THREE.Vector3(1, 0, 0), a + axisDeg), 5) < 0.18)) continue;
    // 目の高さの輪（この立ち位置の全部の向きで使い回す）: 見通しの距離・何も無い壁の列か・その列で壁が画面の縦に占める割合
    let ring: Float64Array | null = null;
    const blank = new Uint8Array(RING_N);
    const wallRows = new Float64Array(RING_N);
    const scanRing = () => {
      const dist = new Float64Array(RING_N);
      const spotAt = new Float64Array(RING_N).fill(Infinity);
      for (const r of o.spots) {
        if (own && r.furn && !inOwn.has(r) && Math.hypot(Math.max(r.minX - pos.x, 0, pos.x - r.maxX), Math.max(r.minZ - pos.z, 0, pos.z - r.maxZ)) > 1.6) continue;
        markSpot(spotAt, r, pos.x, pos.z);
      }
      shotCost.rays += RING_N;
      for (let k = 0; k < RING_N; k++) {
        const b = (k * 2 * Math.PI) / RING_N;
        ringDir.set(Math.cos(b), 0, Math.sin(b));
        const h = sc.ray.hit ? sc.ray.hit(pos, ringDir, RING_FAR) : null;
        const c = h ? h.dist : sc.ray(pos, ringDir, RING_FAR);
        dist[k] = c;
        if (c >= RING_FAR || (h && !isBlankWallKey(h.key)) || spotAt[k] <= c + 0.5) continue;
        blank[k] = 1;
        // その壁が、画面の縦のどれだけを占めるか（細かい格子の行のうち、床・天井より先に壁に届く行の割合）
        let rows = 0;
        for (let iy = 0; iy < 9; iy++) {
          const rise = ((1 - (2 * (iy + 0.5)) / 9) * tanV + tilt) * c;
          if (rise > sc.floorY - pos.y && rise < sc.ceilY - pos.y) rows++;
        }
        wallRows[k] = rows / 9;
      }
      return dist;
    };
    for (const y of yaws) {
      shotCost.cands++;
      const a = (y.deg * Math.PI) / 180;
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const each = wholeOf(pos, dir);
      if (each.length && Math.max(...each) < 0.75) {
        shotCost.screened++;
        if (o.tally) o.tally.whole = (o.tally.whole ?? 0) + 1;
        continue;
      }
      const rg = (ring ??= scanRing());
      // 画面の横幅に占める割合で見る（画面の端ほど、同じ角度でも幅を取る）
      let width = 0;
      let shut = 0;
      let blankW = 0;
      let wallW = 0;
      let edgeBlank = true;
      for (let k = 0; k < RING_N; k++) {
        const off = Math.abs((((k * 360) / RING_N - y.deg + 540) % 360) - 180);
        if (off > halfDeg + 360 / RING_N) continue;
        if (off > halfDeg) {
          if (!blank[k]) edgeBlank = false;
          continue;
        }
        const w = 1 / Math.cos((off * Math.PI) / 180) ** 2;
        width += w;
        if (rg[k] < RING_NEAR) shut += w;
        if (blank[k]) {
          blankW += w;
          wallW += w * wallRows[k];
        }
      }
      const why = shut >= width * (o.goal === 'entry' ? RING_SHUT_ENTRY : RING_SHUT) ? 'near' : edgeBlank && blankW >= width * RING_BLANK ? 'nothing' : wallW > width * wallMax ? 'wall' : '';
      if (why) {
        shotCost.screened++;
        if (o.tally) o.tally[why] = (o.tally[why] ?? 0) + 1;
        continue;
      }
      /** 画面の横の位置ごとの、目の高さの見通し（近い物のある列から先に数えて、早く見切る） */
      const nearAt = (sx: number) => {
        const deg = y.deg + (Math.atan(sx * tanH) * 180) / Math.PI;
        return rg[(((Math.round((deg * RING_N) / 360) % RING_N) + RING_N) % RING_N)];
      };
      const c = rateOf(pos, dir, y.frontal, each, 9, 5, nearAt);
      if (c) coarse.push({ c, each, ring: rg });
      else if (o.tally) o.tally.gaveUp = (o.tally.gaveUp ?? 0) + 1;
      if (c && !c.rate.ok && o.tally) o.tally[`粗:${c.rate.why}`] = (o.tally[`粗:${c.rate.why}`] ?? 0) + 1;
    }
  }
  // 細かく見直すのは、条件を満たす候補から先に（点が高くても落ちる候補で 48 件が埋まると、残りの良い候補を見ないままになる）
  coarse.sort((a, b) => (b.c.rate.ok ? 1 : 0) - (a.c.rate.ok ? 1 : 0) || b.c.score - a.c.score);
  /** その立ち位置に立てるか（部屋の中・家具と戸の際を避ける） */
  const canStand = (pos: THREE.Vector3): boolean => {
    const foot = pos.clone().setY(sc.floorY);
    if (sc.room && (!inPoly2(pos.x, pos.z, sc.room) || distToPoly2(foot, sc.room) < 0.35)) return false;
    if (sc.boxes.some((b) => b.y1 - sc.floorY > 0.25 && b.y0 - sc.floorY < 2 && pos.x > b.minX - 0.25 && pos.x < b.maxX + 0.25 && pos.z > b.minZ - 0.25 && pos.z < b.maxZ + 0.25)) return false;
    return !(sc.leaves ?? []).some((l) => distToSeg2(foot, new THREE.Vector3(l.ax, 0, l.az), new THREE.Vector3(l.bx, 0, l.bz)) < 0.5);
  };
  /**
   * 玄関・ホールの絵で、戸の大写しが画面の 1/3 をふさぐとき（doorTooWide）、階段を主役にした縦位置の絵に替える（向きは 50°・位置は 0.6m まで）。
   * 細いホールでは、横長のまま戸をよけると、すぐ横の壁が画面の 8 割になる。階段が今より大きく真ん中に写り、戸が 1 割以下に収まるときだけ。無ければ元のまま
   */
  const clearOfDoor = (f: Cand): Cand => {
    const side = new THREE.Vector3(-f.dir.z, 0, f.dir.x);
    let best: Cand | null = null;
    let bestScore = -Infinity;
    for (const along of [0, -0.3, -0.6, 0.3])
      for (const across of [0, 0.3, -0.3, 0.6, -0.6])
        for (let turn = -50; turn <= 50; turn += 5) {
          const pos = f.pos.clone().addScaledVector(f.dir, along).addScaledVector(side, across);
          if ((along || across) && !canStand(pos)) continue;
          const dir = rotY(f.dir.clone(), turn);
          const st = frameStats(sc, pos, dir, tilt, TALL_VFOV, PORTRAIT_ASPECT, 9, 12);
          const score = stairOverDoor(f.st, st);
          if (score !== null && score > bestScore) {
            bestScore = score;
            best = { ...f, pos, dir, st, frontal: false, portrait: true };
          }
        }
    return best ?? f;
  };
  /** 椅子が縁にのぞく絵を、ほぼ同じ構図のまま、のぞかない所へ少しずらす（0.6m・12° まで）。点が大きく落ちるなら元のまま */
  const clearOfChair = (f: Cand, each: number[]): Cand => {
    const side = new THREE.Vector3(-f.dir.z, 0, f.dir.x);
    let best: Cand | null = null;
    for (const along of [0, 0.2, 0.4, 0.6, -0.2])
      for (const across of [0, 0.2, -0.2, 0.4, -0.4, 0.6, -0.6])
        for (const turn of [0, 4, -4, 8, -8, 12, -12]) {
          const pos = f.pos.clone().addScaledVector(f.dir, along).addScaledVector(side, across);
          const dir = rotY(f.dir.clone(), turn);
          if (chairPeeks(sc.boxes, sc.floorY, pos, dir, tilt, o.vfov, ctx.aspect)) continue;
          if ((along || across) && !canStand(pos)) continue;
          const g = rateOf(pos, dir, f.frontal && !turn, each, 15, 9);
          if (!g || !g.rate.ok || (best && g.score <= best.score)) continue;
          g.st.topCrop = topCutShare(sc, pos, dir, tilt, o.vfov, ctx.aspect);
          best = g;
        }
    return best && best.score >= f.score - 1.5 ? best : f;
  };
  const fine: Cand[] = [];
  for (const { c, each, ring } of coarse.slice(0, 48)) {
    const deg0 = (Math.atan2(c.dir.z, c.dir.x) * 180) / Math.PI;
    const nearAt = (sx: number) => ring[(((Math.round(((deg0 + (Math.atan(sx * tanH) * 180) / Math.PI) * RING_N) / 360) % RING_N) + RING_N) % RING_N)];
    const f = rateOf(c.pos, c.dir, c.frontal, each, 15, 9, nearAt);
    if (!f) continue;
    if (o.goal === 'ldk' && f.rate.ok) {
      f.st.topCrop = topCutShare(sc, f.pos, f.dir, tilt, o.vfov, ctx.aspect);
      if (chairPeeks(sc.boxes, sc.floorY, f.pos, f.dir, tilt, o.vfov, ctx.aspect)) f.clear = () => clearOfChair(f, each);
    }
    if (o.goal === 'entry' && f.rate.ok && doorTooWide(f.st)) f.clear = () => clearOfDoor(f);
    fine.push(f);
  }
  fine.sort((a, b) => b.score - a.score);
  return fine;
}

/** 主役の言葉を選ぶための、部屋の種類 */
const placeOf = (type: string): 'living' | 'bedroom' | 'other' => (type === 'bedroom' || type === 'kids' ? 'bedroom' : KITCHEN_LIVING_TYPES.includes(type) ? 'living' : 'other');

const angleBetween = (a: THREE.Vector3, b: THREE.Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;

const KITCHEN_LIVING_TYPES = [...LIVING_TYPES, 'kitchen'];

/**
 * 帖数の言い方。図面の帖数がモデルの部屋の広さと合わないとき（2 室が 1 室に読めた、など）は、モデルの広さで言う。
 * 1 つの LDK が 2 つの区画（リビング側・キッチン側）に読めたときは、どちらのカットも図面の帖数で言う:
 * 壁をはさまずに隣り合う LDK・リビング・ダイニング・キッチンの区画を足すと、図面の帖数（区画のどれか 1 つにだけ書いてある）に 15% 以内で合うとき
 * （図面に LDK の帖数が 1 つ書いてあるのに、カットの説明に区画ごとの帖数を書くと、お客様の手元の図面と食い違う）
 */
export function tatamiOf(ri: RoomInfoT, rooms: RoomInfoT[] = []): string {
  const room = ri.room;
  const calc = room.area / 1.62;
  const lab = room.labeledTatami;
  const fits = (a: number, b: number, tol: number) => Math.abs(a - b) / Math.max(a, b) <= tol;
  if (lab && fits(lab, calc, 0.2)) return lab.toFixed(1);
  if (KITCHEN_LIVING_TYPES.includes(room.type)) {
    const zones = [ri, ...rooms.filter((o) => o !== ri && o.floor.level === ri.floor.level && KITCHEN_LIVING_TYPES.includes(o.room.type) && o.poly.length >= 3 && roomsTouch(ri, o))];
    const labels = zones.map((z) => z.room.labeledTatami).filter((t): t is number => !!t);
    if (zones.length > 1 && labels.length === 1 && fits(labels[0], zones.reduce((a, z) => a + z.room.area, 0) / 1.62, 0.15)) return labels[0].toFixed(1);
  }
  return calc.toFixed(1);
}

/**
 * LDK の 1 枚目（ご提案の最初の絵）を選ぶ点。構図の点に、1 枚目らしさを足し引きする:
 *  - 窓の外と、ソファ・食卓がそろって写る（庭に面した窓の前に家具のまとまりがある絵）ほど良い
 *  - 画面の真ん中 1/3 に主役がある
 *  - 手前の家具が画面の下を埋める（下の縁から続く家具が 15% を超える）・横幅の 6 割を超えて下の縁で切れる絵は避ける
 */
export function heroScore(c: { score: number; st: FrameStats }): number {
  const st = c.st;
  const group = Math.min(st.win, 0.3) * 3 * Math.min(1, st.seat / 0.04) * Math.min(1, st.wood / 0.04);
  if (noForegroundClear()) return c.score + group + Math.min(st.mid, 0.6) * 1.5 - Math.max(0, st.crop - 0.15) * 14 - Math.max(0, st.cut - 0.6) * 3;
  return c.score + group + Math.min(st.mid, 0.6) * 1.5 - foregroundPenalty(st) + ensembleBonus(st);
}

/** __NO_LDK_FOREGROUND_CLEAR を立てると、LDK のカット選びを以前のまま（2 枚目は手前の家具を見ない・1 枚目は 15% まで許す） */
const noForegroundClear = () => !!(globalThis as { __NO_LDK_FOREGROUND_CLEAR?: boolean }).__NO_LDK_FOREGROUND_CLEAR;

/**
 * LDK のカットの減点: 手前の家具が画面をふさぐ分。
 *  - 下の縁から続く手前（2.6m 以内）の家具のかたまりが、画面の 6% を超えた分（背面収納・天板・食卓のすぐ後ろに立った絵。
 *    手前に低い家具が「少し」入るのは御社の構図なので、6% までは引かない）
 *  - 下の縁の横幅の 4 割を超えて、手前の家具で切れている分（家具の真上・すぐ後ろから撮ったように見える）
 *  - テレビが画面の 1 割を超えた分（壁掛けテレビのすぐ脇に立った絵。黒い面が画面の 1/3 を占める）
 * 家具の置き方が良くなって家具が増えた居間で、黒い背面収納や食卓が画面の下 1/3 をふさぐ絵が選ばれていた
 */
export function foregroundPenalty(st: FrameStats): number {
  return Math.max(0, st.crop - 0.06) * 22 + Math.max(0, st.cut - 0.4) * 3 + Math.max(0, st.tv - 0.1) * 25 + closeUpPenalty(st);
}

/** __NO_LDK_CLOSEUP を立てると、天板・冷蔵庫の大写しと、上の縁で切れる照明を見ない（以前のまま） */
const noCloseUp = () => !!(globalThis as { __NO_LDK_CLOSEUP?: boolean }).__NO_LDK_CLOSEUP;

/**
 * LDK のカットの減点: 下の縁から続かない大写し（crop では小さく数えられていた分）。
 *  - 食卓・調理台の天板の面が画面の 8% を超えた分（食卓が画面の下 1/3 を横切る絵）
 *  - 手前の冷蔵庫が画面の 3% を超えた分（白い箱の大写し）
 *  - 照明の笠・レンジフードが上の縁で切れている幅
 */
export function closeUpPenalty(st: FrameStats): number {
  if (noCloseUp()) return 0;
  return Math.max(0, (st.slab ?? 0) - 0.08) * 30 + Math.max(0, (st.fridge ?? 0) - 0.03) * 30 + (st.topCrop ?? 0) * 14;
}

/**
 * LDK のカットの加点: 暮らしの全体が写る分。
 *  - 主な家具（キッチン・食卓・ソファ）が 2 つ写れば半分、3 つとも写れば満点（1 つだけの絵には付かない。食卓だけの絵より、キッチンまで入る絵。
 *    キッチン側の区画で、食卓と窓だけの絵が選ばれて、その家のどのカットにもキッチンが写らなくなった）
 *  - 家具から一歩引いている（家具までの距離の平均が 2.6m を超えた分。4.2m で頭打ち）: 家具の全体が、縁で切れずに入る
 * 採点（rateFrame）は家具が画面に大きく写るほど高いので、これが無いと、家具のすぐ脇に立った大写しが、部屋を見渡す絵に勝つ
 */
export function ensembleBonus(st: FrameStats): number {
  // それぞれが「写っている」度合い（0〜1）。小さい方から 2 つ目までの合計 = 2 つ写れば 1、3 つとも写れば 2
  const seen = [st.fit / 0.03, st.wood / 0.04, st.seat / 0.04].map((v) => Math.min(1, v)).sort((p, q) => p - q);
  return (seen[0] + seen[1]) * 0.6 + Math.min(Math.max(0, st.furnDist - 2.6), 1.6);
}

/** LDK の 2 枚目に出せる下限: 画面の真ん中 1/3 のうち、主役（家具・窓・階段・吹抜）が写る割合。これ未満は、真ん中が何も無い壁の絵 */
export const SECOND_MID_MIN = 0.22;

type Pose = { pos: THREE.Vector3; dir: THREE.Vector3 };

/** すでに採ったカット（taken）と、立ち位置・向きがほぼ同じでないか（同じ絵を 2 枚出さない）。near（m）より離れているか、階が違えば別の絵 */
function differsFrom(taken: Pose[], c: Pose, minAngle = 60, near = 6): boolean {
  return taken.every((t) => {
    const far = Math.hypot(t.pos.x - c.pos.x, t.pos.z - c.pos.z) > near || Math.abs(t.pos.y - c.pos.y) > 1.5;
    return far || angleBetween(t.dir, c.dir) >= minAngle;
  });
}

/** LDK のカットを選ぶ材料（出せる候補 1 つ） */
export interface LivingCand extends Pose {
  st: FrameStats;
  score: number;
  frontal?: boolean;
}

/**
 * LDK の 1 枚目と 2 枚目を、出せる候補（ok）から選ぶ。taken = 先に決めたカット（キッチンから）。
 *  - 1 枚目: 先に決めたカットと向きが 50° 以上違う候補を 4 点優先して、heroScore がいちばん高いもの
 *  - 2 枚目: 1 枚目・先に決めたカットのどれとも向きが 60° 以上違い、画面の真ん中に主役がある（SECOND_MID_MIN 以上）もの。
 *    1 枚目に写っていない物（キッチン・窓）が写るほど良く、正対（1 点透視）のカットがまだ無ければ正対を優先する（御社のご提案パースの約 3 割が正対）。
 *    向きが離れているほど加点。条件を満たす候補が無ければ 2 枚目は出さない（b = null）
 */
export function pickLivingPair<C extends LivingCand>(ok: C[], taken: Pose[]): { a: C | null; b: C | null } {
  const pool = ok.filter((c) => differsFrom(taken, c, 50));
  // 先に決めたカットと向きが近い候補も、4 点の差をつけて残す（違う向きが、食卓・冷蔵庫の大写ししか無いときのため）
  const soft = noCloseUp() ? null : new Map(ok.map((c) => [c, heroScore(c) - (pool.length && !pool.includes(c) ? 4 : 0)]));
  const a = soft ? ok.slice().sort((p, q) => soft.get(q)! - soft.get(p)!)[0] ?? null : ((pool.length ? pool : ok).slice().sort((p, q) => heroScore(q) - heroScore(p))[0] ?? null);
  if (!a) return { a: null, b: null };
  const all = [...taken, a];
  const sep = (c: C) => Math.min(...all.map((t) => (Math.hypot(t.pos.x - c.pos.x, t.pos.z - c.pos.z) > 6 || Math.abs(t.pos.y - c.pos.y) > 1.5 ? 180 : angleBetween(t.dir, c.dir))), 180);
  // 2 枚目も、手前の家具が画面をふさぐ絵は避ける。1 枚目に写っていない主な家具（ソファ・食卓）が写るほど良い（キッチン・窓と同じ扱い）
  const clear = !noForegroundClear();
  const bScore = (c: C) =>
    c.score +
    (c.frontal && !a.frontal ? 1.6 : 0) +
    (a.st.fit < 0.04 ? Math.min(c.st.fit, 0.12) * 14 : 0) +
    (a.st.win < 0.05 ? Math.min(c.st.win, 0.2) * 6 : 0) +
    (Math.min(sep(c), 150) / 150) * 1.5 +
    (clear ? (a.st.seat < 0.03 ? Math.min(c.st.seat, 0.1) * 10 : 0) + (a.st.wood < 0.03 ? Math.min(c.st.wood, 0.1) * 8 : 0) - foregroundPenalty(c.st) + ensembleBonus(c.st) : 0);
  // 向きは 60° 以上違えば別の絵になる（75° 以上を条件にすると、見せ場が窓の側に寄った LDK で 2 枚目が無くなった）
  const b = ok.filter((c) => c !== a && differsFrom(all, c, 60) && c.st.mid >= SECOND_MID_MIN).sort((p, q) => bScore(q) - bScore(p))[0] ?? null;
  return { a, b };
}

/**
 * その部屋の家具（食卓・机・ソファ・ベッド・造作。0.3㎡ 以上）のどれかが、部屋の外に置かれているか（箱の真ん中が、部屋の多角形の外に 0.3m 以上）。
 * 置き方が崩れた部屋（掃き出し窓の外に食卓が出ている、など）は、どの向きから撮っても崩れが写るので、カットに足さない
 */
export function furnitureOutsideRoom(poly: THREE.Vector2[], fps: Footprint[]): boolean {
  if (poly.length < 3) return false;
  return fps.some((o) => {
    if (!['wood', 'seat', 'bed', 'fit'].includes(furnClass(o.key)) || (o.maxX - o.minX) * (o.maxZ - o.minZ) < 0.3) return false;
    const c = new THREE.Vector3((o.minX + o.maxX) / 2, 0, (o.minZ + o.maxZ) / 2);
    return !inPoly2(c.x, c.z, poly) && distToPoly2(c, poly) >= 0.3;
  });
}

/**
 * 寝室のカットが 1 枚も無い家で、緩めて出してよい絵か: 緩めるのは壁の広さだけ（窓が写れば 66% まで・窓が写らなければ 56% まで）。
 * ベッドの全体（7 割半）が画面に入り、手前で切れず、すぐ横の壁・目の高さをふさぐ物が無いことは、ふだんの決まりより厳しく見る
 */
export function bedroomSecondOk(st: FrameStats, whole: number): boolean {
  return whole >= 0.75 && st.bed >= 0.07 && st.sanitary === 0 && st.wall <= (st.win >= 0.02 ? 0.66 : 0.56) && st.nearWall <= 0.12 && st.block <= 0.03 && st.glass <= 0.1 && st.cut <= 0.4 && st.crop <= 0.15 && st.stairsNear <= 0.05 && st.depth >= 1.9;
}

/** __NO_SECOND_BEDROOM を立てると、寝室のカットは主寝室の 1 枚だけ（以前のまま） */
const noSecondBedroom = () => !!(globalThis as { __NO_SECOND_BEDROOM?: boolean }).__NO_SECOND_BEDROOM;

/** 窓の光の言い方（窓が画面に写っているときだけ光の話をする） */
function lightPhrase(st: FrameStats): string {
  return st.win >= 0.12 ? '大きな窓から光が入る、' : st.win >= 0.04 ? '窓からの光が届く、' : '';
}

/** カット選びを途中で止めたしるし（PausableRun.pause が投げる。続きは同じ PausableRun でもう一度呼ぶ） */
export const SHOT_PAUSE = Symbol('カット選びの途中');

/**
 * カット選びを、画面へ返しながら少しずつ進めるための控え。
 * 時間の大半は「部屋ごとの候補の採点」なので、1 部屋終えるごとに控えに残し、時間を使い切っていたら止める。
 * もう一度呼ぶと控えのある所まではすぐ進む。決まるカットは、止めずに 1 回で行ったときと同じ
 */
export class PausableRun {
  readonly views = new Map<unknown, Map<string, unknown>>();
  /** 途中で止めるか（false なら最後まで行う） */
  pausable = false;
  private t0 = 0;
  private fresh = 0;
  constructor(private readonly budget = 40, private readonly now = () => performance.now()) {}
  /** 呼び直すたびに */
  resume(pausable: boolean) {
    this.pausable = pausable;
    this.t0 = this.now();
    this.fresh = 0;
  }
  /** 重い仕事の前に呼ぶ。この回に 1 つは進めていて、時間を使い切っていれば止める */
  check() {
    if (this.pausable && this.fresh > 0 && this.now() - this.t0 > this.budget) throw SHOT_PAUSE;
    this.fresh++;
  }
}

/**
 * @param probe 点検用（ShotPickProbe）。渡したときだけ、部屋ごとの候補と出せない理由を記録する
 * @param run 途中で止めながら進めるときの控え（PausableRun）
 */
export function interiorShots(model: BuildingModel, meta: BuildingMeta, occupancy: Map<string, Footprint[]>, aspect = 16 / 9, rayIn?: RayFn, probe?: ShotPickProbe, run?: PausableRun): Shot[] {
  // 中庭の真上の「部屋ではない区画」は部屋に数えない（空中に視点を置いた内観パースを作らない。core/courtyard.ts）
  model = openCourtyards(model);
  const ctx = makeShotCtx(model, meta, occupancy, aspect, rayIn, probe);
  const wide = aspect > 1.4;
  type RI = BuildingMeta['rooms'][number];
  const labelOf = (ri: RI) => ri.room.name || ROOM_TYPE_LABEL[ri.room.type];
  const diagOf = (ri: RI) => {
    const inner = largestInnerRect(ri.room.polygon, 5);
    return inner ? Math.hypot((inner.maxX - inner.minX) * MM, (inner.maxY - inner.minY) * MM) : Math.sqrt(ri.room.area) * 1.4;
  };
  const voidsAbove = (ri: RI) =>
    meta.rooms
      .filter((v) => v.room.type === 'void' && v.floor.level === ri.floor.level + 1 && v.poly.length >= 3)
      .filter((v) => pointInPolygon({ x: (v.poly.reduce((a, q) => a + q.x, 0) / v.poly.length) / MM, y: (v.poly.reduce((a, q) => a + q.y, 0) / v.poly.length) / MM }, ri.room.polygon));
  /**
   * 部屋 1 つの候補を良い順に。同じ部屋を同じ目的で 2 度たずねられたら（玄関に続くホールは、玄関のカットとホールのカットの両方で見る）、
   * 数え直さずに前の結果を返す（結果は同じ。光線を飛ばす回数だけが減る）
   */
  const viewsMemo = (run?.views ?? new Map()) as Map<RI, Map<FrameGoal, Views>>;
  const viewsOf = (ri: RI, goal: FrameGoal, extra?: EvalOpts['extra']): Views => {
    if (extra) return viewsOfRoom(ri, goal, extra);
    let m = viewsMemo.get(ri);
    if (!m) viewsMemo.set(ri, (m = new Map()));
    let v = m.get(goal);
    if (!v) {
      run?.check();
      m.set(goal, (v = viewsOfRoom(ri, goal)));
    }
    return v;
  };
  const viewsOfRoom = (ri: RI, goal: FrameGoal, extra?: EvalOpts['extra']): Views => {
    const room = ri.room;
    const living = LIVING_TYPES.includes(room.type) && room.area >= 13;
    const small = !living && room.area < 16;
    // 建築写真の広角より気持ち広め（16:9 で水平約 86°、20mm 相当）。小さな部屋はさらに広角（16mm 相当）
    const vfov = small ? (wide ? 66 : 74) : wide ? 56 : 64;
    // カメラの高さ: 御社のご提案パースは LDK で 1.1〜1.3m（座った目線に近い低め）。和室は座の目線。
    // 小さな個室は少し高め（1.35m）: 低いと、ベッド・机の天面が見えず、手前の家具で画面の下が埋まる
    const eyeH = room.type === 'japanese' ? 1.1 : living ? 1.2 : small ? 1.35 : 1.25;
    const lookY = eyeH - 0.12;
    const diag = diagOf(ri);
    const lookL = Math.max(2, diag * 0.7);
    // 壁を背にして立つ（壁から 0.3m）。画面に入るのは前だけなので、背中の壁は近くてよい。引きが取れて、家具の全体が入る
    const margin = 0.3;
    const step = Math.max(0.36, Math.min(0.6, Math.sqrt(room.area) / 8));
    // 玄関・ホールも、隅と入口の内側に立つ（狭い場所ほど、隅から対角に見ないと引きが取れない）
    const pts = standPoints(ctx, ri, margin, step, small, goal === 'entry');
    // 玄関・ホールは、その場所にある物（階段・造作・吹抜・窓）で採点する。隣の部屋の家具は数えない
    const sc = sceneOf(ctx, ri, goal === 'entry');
    const occ = occupancy.get(room.id) ?? [];
    // 家具を置いていない部屋（「家具を描かない」設定・家具の決まらない部屋）は、家具が写ることを条件にしない（窓・階段・吹抜が主役）
    const g2: FrameGoal = occ.some((o) => o.maxY >= 0.3) || goal === 'entry' ? goal : 'room';
    // 個室の主役の家具: 寝室はベッド、ほかの個室は机・食卓・ソファ（天面が 0.3〜1.1m で、0.45㎡ 以上の箱）。LDK・玄関は決めない（手前の家具が切れてよい）
    const mains: FrameBox[] = [];
    if (g2 === 'bedroom' || g2 === 'study' || g2 === 'room') {
      for (const f of occ) {
        const top = f.maxY;
        const area = (f.maxX - f.minX) * (f.maxZ - f.minZ);
        if (top < 0.3 || top > 1.1 || area < 0.45) continue;
        const cls = furnClass(f.key);
        if (cls === 'fit' || cls === 'green' || cls === 'tv' || cls === 'other') continue;
        mains.push({ minX: f.minX, maxX: f.maxX, minZ: f.minZ, maxZ: f.maxZ, y0: Math.min(f.baseY ?? ri.floorY, ri.floorY + top - 0.02), y1: ri.floorY + top, cls });
      }
      const bedsOnly = mains.filter((m) => m.cls === 'bed');
      if (g2 === 'bedroom' && bedsOnly.length) mains.splice(0, mains.length, ...bedsOnly);
    }
    const tally: Record<string, number> | undefined = probe ? {} : undefined;
    const cands = evalViews(ctx, sc, pts, roomAxisDeg(ri.poly), { eyeH, lookY, lookL, vfov, goal: g2, occ, diag, extra, mains, floorY: ri.floorY, spots: ctx.levels.get(ri.floor.level)!.spots, tally });
    if (probe) {
      const tilt = (lookY - eyeH) / lookL;
      const at = (probe.at ?? [])
        .filter((q) => q.roomId === room.id)
        .map((q) => {
          const a = (q.yaw * Math.PI) / 180;
          const pos = new THREE.Vector3(q.x, ri.floorY + eyeH, q.z);
          const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
          const st = frameStats(sc, pos, dir, tilt, vfov, aspect, 15, 9);
          const rate = rateFrame(st, g2);
          const whole = mains.length ? Math.max(...mains.map((b) => boxInFrame(b, ri.floorY, pos, dir, tilt, vfov, aspect))) : 1;
          return probeCand({ pos, dir, st, score: rate.score, whole }, rate.ok, rate.why);
        });
      probe.rooms[`${room.id} ${labelOf(ri)}`] = { pts: pts.length, top: cands.slice(0, probe.keep).map((c) => probeCand(c, c.rate.ok, c.rate.why)), ...(at.length ? { at } : {}), screened: tally };
    }
    return { cands, vfov, eyeH, lookY, lookL };
  };
  const mkShot = (id: string, title: string, caption: string, ri: RI, c: Cand, v: { vfov: number; lookY: number; lookL: number }): Shot => {
    // 吹抜が見える向きなら視線を上げて、上の空間（2 階のホール・高窓）を画面に入れる（事例37の LDK のパース）
    const seesVoid = c.st.open >= 0.05 && voidsAbove(ri).length > 0;
    const target = c.pos.clone().addScaledVector(c.dir, v.lookL).setY(ri.floorY + (seesVoid ? 1.75 : v.lookY));
    const subjects = frameSubjects(c.st, placeOf(ri.room.type));
    return { id, kind: 'interior', title, caption, view: { pos: c.pos, target, fov: c.portrait ? TALL_VFOV : v.vfov, architectural: true }, sunDir: null, roomId: ri.room.id, level: ri.floor.level, frame: c.st, subjects, ...(c.portrait ? { portrait: true } : {}) };
  };

  const shots: Shot[] = [];
  /** すでに採ったカットと、立ち位置・向きがほぼ同じか（同じ絵を 2 枚出さない） */
  const taken: { pos: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  const differs = (c: Pose, minAngle = 60, near = 6) => differsFrom(taken, c, minAngle, near);
  const push = (s: Shot) => {
    shots.push(s);
    taken.push({ pos: s.view.pos, dir: s.view.target.clone().sub(s.view.pos).setY(0).normalize() });
  };

  // ---- 1. LDK（暮らしの中心）: 部屋ごとに主のカット、いちばん広い部屋には向きの違う 2 枚目 ----
  const livings = meta.rooms.filter((r) => LIVING_TYPES.includes(r.room.type) && r.room.area >= 13).sort((a, b) => b.room.area - a.room.area).slice(0, 2);
  const kitchenRooms = meta.rooms.filter((r) => (r.room.type === 'ldk' || r.room.type === 'kitchen') && r.room.area >= 16);
  // キッチンから（天板越し）を先に決める: LDK のほかのカットは、これと違う向きにする
  const kitchenShots = kitchenFromShots(ctx, kitchenRooms);
  for (const k of kitchenShots) taken.push({ pos: k.view.pos, dir: k.view.target.clone().sub(k.view.pos).setY(0).normalize() });
  // 1 つの LDK が 2 つの区画（リビング側・キッチン側）に読めた家は、区画ごとに 1 枚ずつ出る。そのときは、広い方の 2 枚目（同じ LDK の 3 枚目）は出さない
  // （家具の少ない側をもう 1 度、別の向きから撮ると、食卓と何も無い壁だけの絵になった）。もう一方の区画に出せる絵が無いときだけ、2 枚目を出す
  const twoZones = livings.length > 1 && livings[0].floor.level === livings[1].floor.level && roomsTouch(livings[0], livings[1]);
  let heldSecond: (() => void) | null = null;
  livings.forEach((ri, idx) => {
    const v = viewsOf(ri, 'ldk');
    const ok = v.cands.filter((c) => c.rate.ok);
    const label = labelOf(ri);
    // 1 枚目はご提案の最初の絵: キッチンからのカットと違う向きの中で、窓と家具のまとまりが写り、手前の家具で画面の下が埋まらないもの。
    // 2 枚目は、いちばん広い部屋にだけ: 1 枚目・キッチンからのカットと向きが 60° 以上違い、画面の真ん中に主役があるもの（pickLivingPair）
    const pair = pickLivingPair(ok, taken);
    const a = pair.a?.clear?.() ?? pair.a;
    const second = pair.b?.clear?.() ?? pair.b;
    if (!a) {
      if (idx > 0) heldSecond?.();
      return;
    }
    push(mkShot(`int-${ri.room.id}`, `内観パース（${label}）`, `${tatamiOf(ri, meta.rooms)}帖の${label}。${lightPhrase(a.st)}家族が集まる空間です。`, ri, a, v));
    if (idx > 0) return;
    const b = second;
    if (!b) return;
    // キッチンの中に立って撮った絵（手前に天板とレンジフードが写るだけ）は「キッチンを望む」と呼ばない
    const inKitchen = kitchenShots.some((k) => Math.hypot(k.view.pos.x - b.pos.x, k.view.pos.z - b.pos.z) < 1.8);
    const what = !inKitchen && b.st.fit >= 0.06 && b.st.fit >= b.st.win * 0.5 ? 'キッチンを望む' : b.st.win >= 0.15 ? '窓の方を望む' : b.st.seat >= 0.03 && b.st.seat >= b.st.wood * 0.7 ? 'リビングを望む' : b.st.wood >= 0.04 ? 'ダイニングを望む' : '別の向き';
    const cap =
      what === 'キッチンを望む'
        ? // 食卓の話は、食卓が写っているときだけ
          (b.st.wood >= 0.03
            ? `${label}をキッチンの方へ見たところ。食卓からキッチンまでがひと続きで、配膳も片づけも短い動きで済みます。`
            : `${label}をキッチンの方へ見たところ。調理台のまわりの広さと、収納の並びが分かります。`) +
          // 窓が大きく写る絵なら、光の話も添える（窓が写っているのに、光に触れない説明文にしない）
          (b.st.win >= 0.12 ? '窓からの光が、手もとまで届きます。' : '')
        : what === '窓の方を望む'
          ? `${label}を窓の方へ見たところ。室内から外の緑と空へ、視線が抜けます。`
          : `${label}を別の向きから見たところ。${lightPhrase(b.st)}ひと続きの広がりが分かります。`;
    const pushSecond = () => push(mkShot(`int-${ri.room.id}-b`, `内観パース（${label}・${what}）`, cap, ri, b, v));
    if (twoZones) heldSecond = pushSecond;
    else pushSecond();
  });
  shots.push(...kitchenShots);

  // ---- 2. 玄関〜ホール（迎える場所）: 階段・造作・窓が見える向きを 1 枚。見せる物が無ければ出さない ----
  const entryShot = entranceShot(ctx, viewsOf, mkShot, labelOf);
  // 玄関・ホールは LDK と壁で分かれた別の場所なので、LDK のカットと向きが近くても別の絵。ほぼ同じ立ち位置（2.5m 以内）で同じ向きのときだけ見送る
  if (entryShot && differs({ pos: entryShot.view.pos, dir: entryShot.view.target.clone().sub(entryShot.view.pos).setY(0).normalize() }, 40, 2.5)) push(entryShot);

  /** 家具が部屋の外に置かれている（置き方が崩れている）部屋 */
  const misplaced = (ri: RI) => furnitureOutsideRoom(ri.poly, occupancy.get(ri.room.id) ?? []);

  // ---- 3. 主寝室: 寝室のうち「主寝室」と名の付く部屋、無ければいちばん広い寝室。ベッドと窓が写る向き ----
  const beds = meta.rooms
    .filter((r) => r.room.type === 'bedroom' && r.room.area >= 7)
    .sort((a, b) => (/主寝室/.test(b.room.name) ? 1 : 0) - (/主寝室/.test(a.room.name) ? 1 : 0) || b.room.area - a.room.area);
  let bedDone: RI | null = null;
  for (const ri of beds) {
    if (misplaced(ri)) continue;
    const v = viewsOf(ri, 'bedroom');
    const c = v.cands.find((x) => x.rate.ok);
    if (!c) continue;
    const label = labelOf(ri);
    push(mkShot(`int-${ri.room.id}`, `内観パース（${label}）`, `${tatamiOf(ri, meta.rooms)}帖の${label}。${lightPhrase(c.st)}一日の終わりにくつろぐ部屋です。`, ri, c, v));
    bedDone = ri;
    break;
  }
  // どの寝室にも出せる絵が無かった家: 主寝室が 1 枚も無いご提案にしない。壁の広さの決まりだけを少し緩めて、ベッドの全体が写る向きを 1 枚
  // （9㎡ ほどの寝室では、部屋の隅まで下がっても壁が 6 割になる）
  if (!bedDone && !(globalThis as { __NO_BEDROOM_SECOND_TRY?: boolean }).__NO_BEDROOM_SECOND_TRY) {
    for (const ri of beds) {
      if (misplaced(ri)) continue;
      const v = viewsOf(ri, 'bedroom');
      const c = v.cands.find((x) => bedroomSecondOk(x.st, x.whole));
      if (!c) continue;
      const label = labelOf(ri);
      push(mkShot(`int-${ri.room.id}`, `内観パース（${label}）`, `${tatamiOf(ri, meta.rooms)}帖の${label}。${lightPhrase(c.st)}一日の終わりにくつろぐ部屋です。`, ri, c, v));
      bedDone = ri;
      break;
    }
  }

  // ---- 4. 中庭を望む・吹抜を見下ろすホール（その家の見せ場） ----
  for (const s of courtShots(ctx)) if (differs({ pos: s.view.pos, dir: s.view.target.clone().sub(s.view.pos).setY(0).normalize() }, 45)) push(s);
  for (const s of hallShots(ctx, viewsOf, mkShot, labelOf, entryShot?.roomId)) push(s);

  // ---- 5. ほかの部屋: 良い構図が作れる部屋だけ、点の高い順に。全部で 8 枚まで。窓の写らないカットは、見せ場が 4 枚に満たないときだけ ----
  const used = new Set(shots.map((s) => s.roomId));
  // ホームエレベーター（室名 EV）は部屋ではないので、内観のカットにしない（第 4 部 種類 27）
  const rest = meta.rooms.filter((r) => !used.has(r.room.id) && r !== bedDone && (isHabitable(r.room.type) || (r.room.type === 'other' && !isElevatorRoom(r.room))) && r.room.area >= 5 && !livings.includes(r));
  const furnished = !(globalThis as { __NO_BARE_ROOM_SKIP?: boolean }).__NO_BARE_ROOM_SKIP && [...occupancy.values()].some((o) => o.some((b) => b.maxY >= 0.3));
  const extras: { ri: RI; c: Cand; v: ReturnType<typeof viewsOf> }[] = [];
  const seenNames = new Set<string>();
  /** 主寝室のほかの寝室・子ども室（1 室だけ） */
  let second: { ri: RI; c: Cand; v: ReturnType<typeof viewsOf> } | null = null;
  for (const ri of rest.sort((a, b) => b.room.area - a.room.area)) {
    // 同じ名前の部屋（洋室が 3 つ、仕事部屋が 2 つ）は、いちばん広い 1 室だけ
    const name = labelOf(ri);
    if (seenNames.has(name)) continue;
    // 寝室・子ども室は主寝室の 1 枚があれば足さない（ベッドと壁だけのカットが続いても見せ場にならない）
    // （窓とベッドの全体がしっかり写る 1 室だけは、いちばん後ろに足す: 下の second）
    if ((ri.room.type === 'bedroom' || ri.room.type === 'kids') && bedDone) {
      if (!second && !noSecondBedroom() && !misplaced(ri)) {
        const v = viewsOf(ri, 'bedroom');
        const c = v.cands.find((x) => (x.rate.ok || bedroomSecondOk(x.st, x.whole)) && x.st.win >= 0.05 && x.whole >= 0.75 && x.st.wall <= 0.6);
        if (c) second = { ri, c, v };
      }
      continue;
    }
    if (misplaced(ri)) continue;
    const goal: FrameGoal = ri.room.type === 'bedroom' || ri.room.type === 'kids' ? 'bedroom' : ri.room.type === 'study' ? 'study' : LIVING_TYPES.includes(ri.room.type) || ri.room.type === 'kitchen' ? 'ldk' : 'room';
    const v = viewsOf(ri, goal);
    // 用途の決まった部屋（ジム・音楽室など。type other）は、家具か階段・吹抜が写る向きだけ。床と壁と窓だけの空き部屋の絵は、お客様に何も伝わらない
    // （図面に描かれていない器械・道具は足さない。家具を描かない設定の家は、どの部屋も家具が無いので見ない）
    const bare = (x: Cand) => ri.room.type === 'other' && furnished && x.st.furnW < 0.03 && x.st.stairs + x.st.open < 0.1;
    const c = v.cands.find((x) => x.rate.ok && !bare(x));
    if (!c) continue;
    seenNames.add(name);
    extras.push({ ri, c, v });
  }
  extras.sort((a, b) => b.c.score - a.c.score);
  for (const e of extras) {
    if (shots.length >= 8) break;
    if (e.c.st.win < 0.04 && shots.length >= 4) continue;
    const { ri, c } = e;
    const label = labelOf(ri);
    const t = tatamiOf(ri, meta.rooms);
    const caption =
      ri.room.type === 'japanese'
        ? `${t}帖の和室。来客時や子どもの遊び場、お昼寝にも使える多目的な空間です。`
        : ri.room.type === 'study'
          ? `${t}帖の${label}。${lightPhrase(c.st)}机に向かって集中できる部屋です。`
          : LIVING_TYPES.includes(ri.room.type) && /リビング|ダイニング|居間|茶の間|LDK|ＬＤＫ/i.test(label)
            ? `${t}帖の${label}。${lightPhrase(c.st)}家族が集まる空間です。`
            : `${t}帖の${label}。${lightPhrase(c.st).replace(/、$/, '') || '落ち着いた'}空間です。`;
    push(mkShot(`int-${ri.room.id}`, `内観パース（${label}）`, caption, ri, c, e.v));
  }

  // 主寝室のほかの個室を 1 枚（子ども室になる洋室など）。ご家族のほかの方の部屋が 1 枚も無いご提案にしない
  const s2 = second as { ri: RI; c: Cand; v: ReturnType<typeof viewsOf> } | null;
  if (s2 && shots.length < 8) {
    const label = labelOf(s2.ri);
    const same = !!bedDone && labelOf(bedDone) === label;
    push(mkShot(`int-${s2.ri.room.id}`, `内観パース（${label}${same ? '・もう一室' : ''}）`, `${tatamiOf(s2.ri, meta.rooms)}帖の${label}。${lightPhrase(s2.c.st).replace(/、$/, '')}個室です。`, s2.ri, s2.c, s2.v));
  }

  // ---- 6. 洗面・トイレ（縦位置）: こだわりが出る所。器具の正面に立てる部屋だけ ----
  for (const s of wetShots(ctx, labelOf)) if (!(s.id === 'int-entry-tall' && s.frame && weakEntryTall(s.frame, shots))) shots.push(s);

  // ---- 7. 小さな個室（6 帖まで）を縦位置で 1 枚: 横長の画面ではベッド・机の全体が入らず、1 枚も出せなかった部屋から、いちばん良く撮れる 1 室 ----
  const shown = new Set(shots.map((s) => s.roomId));
  const named = (label: string) => meta.rooms.filter((r) => shown.has(r.room.id) && labelOf(r) === label).length;
  // 同じ名前の部屋がもう 2 室出ている家では足さない（「洋室・もう一室」が 2 枚並ぶ）。内観が 10 枚ある家にも足さない
  if (shots.length < 10) {
    const small = meta.rooms.filter((r) => !shown.has(r.room.id) && ['bedroom', 'kids', 'study'].includes(r.room.type) && r.room.area >= 5 && r.room.area < 10 && named(labelOf(r)) < 2 && !misplaced(r));
    const s3 = smallRoomTall(ctx, small, (ri) => (named(labelOf(ri)) ? '・もう一室' : ''), labelOf);
    if (s3) shots.push(s3);
  }

  // 内観の光: 部屋の窓から日が斜めに差し込む向きを選ぶ（写真家が時間を選ぶのと同じ）
  for (const sh of shots) {
    if (sh.kind !== 'interior' || sh.sunDir || !sh.roomId) continue;
    const ri = meta.rooms.find((r) => r.room.id === sh.roomId);
    if (!ri) continue;
    const wins = windowsOf(model, ri.floor.level, ri.room, ri.floorY);
    // 食卓（高さ 0.6〜0.8m の木の天板で、大きさ 0.7m 以上）
    const tables = (occupancy.get(ri.room.id) ?? []).filter((o) => /wood|table/i.test(o.key ?? '') && o.maxY > 0.6 && o.maxY < 0.8 && Math.min(o.maxX - o.minX, o.maxZ - o.minZ) >= 0.7).map((o) => ({ ...o, maxY: o.maxY + ri.floorY }));
    // 吹抜の下の部屋は、上の階の窓（ハイサイド）からも日が入る
    for (const v of meta.rooms) {
      if (v.room.type !== 'void' || v.floor.level !== ri.floor.level + 1 || !pointInPolygon({ x: v.center.x, y: v.center.z }, ri.poly)) continue;
      wins.push(...windowsOf(model, v.floor.level, v.room, v.floorY));
    }
    sh.sunDir = sunForInterior(sh.view.pos, sh.view.target, wins, model.northAngleDeg ?? 0, tables);
  }
  return shots;
}

type RoomInfoT = BuildingMeta['rooms'][number];

/**
 * 小さな個室の縦位置のカット（洗面・玄関と同じ 3:4・横の画角 62°）。御社の建った家の写真も、狭い部屋は縦位置で撮っている。
 * 窓が 4.5% 以上、ベッド・机の全体が画面に入り、手前が家具でふさがらない立ち位置・向きだけ。無ければ null。__NO_SMALL_ROOM_TALL で切る
 */
function smallRoomTall(ctx: ShotCtx, rooms: RoomInfoT[], suffix: (ri: RoomInfoT) => string, labelOf: (ri: RoomInfoT) => string): Shot | null {
  if ((globalThis as { __NO_SMALL_ROOM_TALL?: boolean }).__NO_SMALL_ROOM_TALL) return null;
  const vfov = (Math.atan(Math.tan((62 * Math.PI) / 360) / PORTRAIT_ASPECT) * 360) / Math.PI;
  const eyeH = 1.4;
  const lookY = 1.05;
  const lookL = 2.2;
  const tilt = (lookY - eyeH) / lookL;
  let best: { ri: RoomInfoT; pos: THREE.Vector3; dir: THREE.Vector3; st: FrameStats; score: number } | null = null;
  for (const ri of rooms) {
    const bed = ri.room.type !== 'study';
    // 主役: 寝室はベッド、書斎は机（天面 0.3〜1.1m・0.35㎡ 以上の布か木の箱のうち、いちばん大きい物）
    const main = (ctx.occupancy.get(ri.room.id) ?? [])
      .filter((o) => o.maxY >= 0.3 && o.maxY <= 1.1 && (o.maxX - o.minX) * (o.maxZ - o.minZ) >= 0.35 && (bed ? furnClass(o.key) === 'bed' || furnClass(o.key) === 'seat' : furnClass(o.key) === 'wood'))
      .sort((p, q) => (q.maxX - q.minX) * (q.maxZ - q.minZ) - (p.maxX - p.minX) * (p.maxZ - p.minZ))[0];
    if (!main) continue;
    const box: FrameBox = { minX: main.minX, maxX: main.maxX, minZ: main.minZ, maxZ: main.maxZ, y0: ri.floorY + main.maxY - 0.02, y1: ri.floorY + main.maxY, cls: furnClass(main.key) };
    const sc = sceneOf(ctx, ri);
    const wins = windowsOf(ctx.model, ri.floor.level, ri.room, ri.floorY);
    if (!wins.length) continue;
    for (const p of standPoints(ctx, ri, 0.3, 0.45, true)) {
      const pos = p.clone().setY(ri.floorY + eyeH);
      if ([0, 90, 180, 270].some((a) => ctx.ray(pos, rotY(new THREE.Vector3(1, 0, 0), a + roomAxisDeg(ri.poly)), 1) < 0.18)) continue;
      for (let deg = 0; deg < 360; deg += 15) {
        const a = (deg * Math.PI) / 180;
        const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
        // 光線を使う前に: 窓が画面の内側にあり、主役の家具の全体が入る向きだけ
        if (!wins.some((w) => Math.abs(angleBetween(dir, w.center.clone().sub(pos).setY(0).normalize())) < 26)) continue;
        const whole = boxInFrame(box, ri.floorY, pos, dir, tilt, vfov, PORTRAIT_ASPECT);
        if (whole < 1) continue;
        const st = frameStats(sc, pos, dir, tilt, vfov, PORTRAIT_ASPECT, 9, 12);
        const own = bed ? st.bed + st.seat : st.wood;
        if (st.win < 0.045 || st.cut > 0.6 || own < (bed ? 0.07 : 0.04) || st.wall > 0.6 || st.nearWall > 0.12 || st.block > 0.04 || st.glass > 0.1 || st.sanitary > 0 || st.foreAll > 0.36 || st.depth < 1.8) continue;
        const score = Math.min(st.win, 0.2) * 12 + Math.min(own, 0.2) * 12 + whole * 3 + st.depth * 0.5 - Math.max(0, st.wall - 0.4) * 10 - st.nearWall * 10 - Math.max(0, st.sideWall - 0.5) * 3 - st.cut * 2;
        if (!best || score > best.score + 1e-6) best = { ri, pos, dir, st, score };
      }
    }
  }
  if (!best) return null;
  const { ri, pos, dir, st } = best as { ri: RoomInfoT; pos: THREE.Vector3; dir: THREE.Vector3; st: FrameStats };
  const label = labelOf(ri);
  const target = pos.clone().addScaledVector(dir, lookL).setY(ri.floorY + lookY);
  const light = lightPhrase(st);
  const what = ri.room.type === 'study' ? `${light}机に向かって集中できる部屋です。` : `${light.replace(/、$/, '')}個室です。`;
  return { id: `int-${ri.room.id}`, kind: 'interior', title: `内観パース（${label}${suffix(ri)}）`, caption: `${tatamiOf(ri, ctx.meta.rooms)}帖の${label}。${what}`, view: { pos, target, fov: vfov, architectural: true }, sunDir: null, roomId: ri.room.id, level: ri.floor.level, frame: st, subjects: frameSubjects(st, placeOf(ri.room.type)), portrait: true };
}
type Views = { cands: Cand[]; vfov: number; eyeH: number; lookY: number; lookL: number };
type ViewsOf = (ri: RoomInfoT, goal: FrameGoal, extra?: EvalOpts['extra']) => Views;
type MkShot = (id: string, title: string, caption: string, ri: RoomInfoT, c: Cand, v: { vfov: number; lookY: number; lookL: number }) => Shot;

/** 2 つの部屋が壁をはさまずに隣り合うか（多角形の辺が 0.6m 以上重なる） */
function roomsTouch(a: RoomInfoT, b: RoomInfoT): boolean {
  let n = 0;
  for (let i = 0; i < a.poly.length; i++) {
    const p = a.poly[i];
    const q = a.poly[(i + 1) % a.poly.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const steps = Math.max(1, Math.round(len / 0.2));
    for (let k = 0; k <= steps; k++) {
      const x = p.x + ((q.x - p.x) * k) / steps;
      const z = p.y + ((q.y - p.y) * k) / steps;
      if (distToPoly2(new THREE.Vector3(x, 0, z), b.poly) < 0.12) n++;
    }
  }
  return n >= 4;
}

/**
 * 洗面・トイレのカット（縦位置 3:4）。洗面（1.5 帖以上）とトイレ（いちばん下の階）を 1 枚ずつ。
 * 御社の建った家の写真は、洗面・お風呂 98 枚・トイレ 35 枚（事例ライブラリ）。造作の洗面・奥の壁の色・小さな灯りが見える所で、
 * 以前は 1 枚も出していなかった。洗面台・便器の正面（洗面は斜め 30° まで）に、部屋の中で下がれるだけ下がって立つ。
 * 立てる所が無い（0.9m 下がれない・間に物がある）部屋は出さない。__NO_WET_SHOTS で出さない。
 * 同じ縦位置で、玄関の土間と上がり框のカットも 1 枚（__NO_ENTRY_TALL で出さない）
 */
function wetShots(ctx: ShotCtx, labelOf: (ri: RoomInfoT) => string): Shot[] {
  const flags = globalThis as { __NO_WET_SHOTS?: boolean; __NO_ENTRY_TALL?: boolean };
  const { model, meta, occupancy, ray } = ctx;
  const out: Shot[] = [];
  const hfov = 62;
  const vfov = (Math.atan(Math.tan((hfov * Math.PI) / 360) / PORTRAIT_ASPECT) * 360) / Math.PI;
  const blocked = (ri: RoomInfoT, p: THREE.Vector3) => (occupancy.get(ri.room.id) ?? []).some((f) => f.maxY - ri.floorY > 0.3 && p.x > f.minX - 0.1 && p.x < f.maxX + 0.1 && p.z > f.minZ - 0.1 && p.z < f.maxZ + 0.1);
  const mk = (id: string, ri: RoomInfoT, title: string, caption: string, pos: THREE.Vector3, target: THREE.Vector3, d: number): Shot => {
    const dir = target.clone().sub(pos).setY(0).normalize();
    const st = frameStats(sceneOf(ctx, ri), pos, dir, (target.y - pos.y) / Math.max(0.5, d), vfov, PORTRAIT_ASPECT, 9, 12);
    return { id, kind: 'interior', title, caption, view: { pos, target, fov: vfov, architectural: true }, sunDir: null, roomId: ri.room.id, level: ri.floor.level, frame: st, subjects: frameSubjects(st, 'other'), portrait: true };
  };

  // ---- 玄関（土間と上がり框）: 玄関の戸の正面、ホールの側に下がって立つ。土間と框が画面の下に入る ----
  // 御社の建った家の玄関の写真は、縦位置 6/12・土間はグレーのタイルかモルタル 10/10 で、框の線が写る（事例ライブラリ）。
  // 横長の玄関のカットは、階段・造作が見える向きを選ぶので、土間が写らないことが多かった
  const e = meta.entrance;
  if (e && !flags.__NO_ENTRY_TALL) {
    const inward = e.outward.clone().setY(0).normalize().negate();
    const along = new THREE.Vector3(-inward.z, 0, inward.x);
    const c = new THREE.Vector3(e.pos.x, 0, e.pos.z);
    const rooms = meta.rooms.filter((r) => r.floor.level === e.level && r.poly.length >= 3 && !SANITARY_TYPES.includes(r.room.type) && r.room.type !== 'void');
    type Tall = { ri: RoomInfoT; pos: THREE.Vector3; d: number; score: number; target?: THREE.Vector3 };
    let best: Tall | null = null;
    /** 立てる所の全部（あとで画面の内訳を数えて、手前がふさがる絵・ガラス戸ごしの絵を後ろへ回す） */
    const all: Tall[] = [];
    // 戸の正面から左右へ振った向きごとに、いちばん下がれる所を探す。奥行きの浅い玄関（戸の正面がすぐ壁）は、斜めのホールの側から撮る。
    // 点数 = 下がれた距離（3.2m で頭打ち）− 斜めの度合い − 土間の中に立つ分（框が写らない）
    for (const deg of [0, 10, -10, 20, -20, 32, -32, 44, -44]) {
      const a = (deg * Math.PI) / 180;
      const dir = inward.clone().multiplyScalar(Math.cos(a)).addScaledVector(along, Math.sin(a));
      for (let d = 4.0; d >= 1.5 - 1e-6; d -= 0.1) {
        const p = c.clone().addScaledVector(dir, d);
        const ri = rooms.find((r) => inPoly2(p.x, p.z, r.poly));
        if (!ri || distToPoly2(p, ri.poly) < 0.25 || blocked(ri, p)) continue;
        const eye = p.clone().setY(ri.floorY + 1.45);
        if (ray(eye, dir.clone().negate(), d) < d - 0.35) continue;
        // 腰の高さでも戸まで見通せること（下足入れ・カウンターが手前をふさぐ向きは選ばない）
        if (ray(p.clone().setY(ri.floorY + 0.6), dir.clone().negate(), d) < d - 0.35) continue;
        const score = Math.min(d, 3.2) - Math.abs(deg) / 40 - (ri.room.type === 'entrance' ? 0.8 : 0);
        const cand: Tall = { ri, pos: eye, d, score };
        all.push(cand);
        if (!best || score > best.score + 1e-6) best = cand;
        if (ri.room.type !== 'entrance' && noTallPick()) break;
      }
    }
    const er = meta.rooms.find((r) => r.room.type === 'entrance' && r.floor.level === e.level && distToPoly2(c, r.poly) < 0.6);
    let b = best as Tall | null;
    const doorAt = c.clone().setY((er ?? b?.ri)?.floorY ?? 0).setY(((er ?? b?.ri)?.floorY ?? 0) + 0.95);
    const aimOf = (t: Tall) => (!t.target || t.target === doorAt ? 0 : t.target.y > (er?.floorY ?? 0) + 0.75 ? 1 : 2);
    /** 画面の内訳での点。同じ所のすぐ隣（0.4m 以内・向き 6° 以内）は数え直さず、良い順に 24 件まで */
    const bestSeen = (list: Tall[]): { t: Tall; score: number } | null => {
      const kept: Tall[] = [];
      for (const t of list.slice().sort((p, q) => q.score - p.score)) {
        if (kept.length >= 24) break;
        if (!kept.some((k) => k.pos.distanceTo(t.pos) < 0.4 && aimOf(k) === aimOf(t))) kept.push(t);
      }
      let top: { t: Tall; score: number } | null = null;
      for (const t of kept) {
        const target = t.target ?? doorAt;
        const dir = target.clone().sub(t.pos).setY(0).normalize();
        const st = frameStats(sceneOf(ctx, t.ri), t.pos, dir, (target.y - t.pos.y) / Math.max(0.5, t.d), vfov, PORTRAIT_ASPECT, 9, 12);
        // 玄関戸が画面の端へ寄る・外れる向きは引く（壁と床だけの、何の部屋か分からない絵になる）
        const toDoor = c.clone().sub(t.pos).setY(0).normalize();
        const score = t.score + entryTallBonus(st) - Math.max(0, Math.acos(Math.min(1, dir.dot(toDoor))) - 0.12) * 4;
        if (!top || score > top.score + 1e-6) top = { t, score };
      }
      return top;
    };
    const seen = noTallPick() ? null : bestSeen(all);
    if (seen) b = seen.t;
    // 戸の正面に下がれない玄関（奥行きが 1 間ほどで、ホールが横へ続く）: 土間の真ん中を、まわりの部屋から見る。戸の側を向ける所を優先
    const second: Tall[] = [];
    if ((!b || b.ri.room.type === 'entrance' || (seen && seen.score < 1.6)) && er) {
      const g = new THREE.Vector3(er.center.x, 0, er.center.z);
      for (let deg = 0; deg < 360; deg += 15) {
        const a = (deg * Math.PI) / 180;
        const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
        for (let d = 3.4; d >= 1.6 - 1e-6; d -= 0.1) {
          const p = g.clone().addScaledVector(dir, d);
          const ri = rooms.find((r) => r.room.type !== 'entrance' && inPoly2(p.x, p.z, r.poly));
          if (!ri || distToPoly2(p, ri.poly) < 0.25 || blocked(ri, p)) continue;
          const eye = p.clone().setY(ri.floorY + 1.45);
          if (ray(eye, dir.clone().negate(), d) < d - 0.1) continue;
          if (ray(p.clone().setY(ri.floorY + 0.6), dir.clone().negate(), d) < d - 0.6) continue;
          // 戸の側を向く（dir は土間から立つ所への向き = 内向きに近いほど、戸が正面に来る）
          const score = Math.min(d, 3) + 0.8 * dir.dot(inward) - 0.4;
          const cand: Tall = { ri, pos: eye, d, score, target: g.clone().setY(er.floorY + 0.7) };
          second.push(cand);
          if (noTallPick() && (!b || score > b.score + 1e-6)) b = cand;
          // 同じ所から、玄関戸そのものを真ん中に見る向きも比べる（土間の真ん中を見ると、戸が画面の端に寄って壁と床だけになる玄関がある）
          const toC = c.clone().sub(p).setY(0);
          const dc = toC.length();
          if (!noTallPick() && ray(eye, toC.clone().normalize(), dc) >= dc - 0.35) second.push({ ri, pos: eye, d: dc, score, target: doorAt });
          // その間（土間と戸の両方が入る向き）も比べる。ごく小さい玄関では、戸を真ん中に置くと片側の 1/3 が袖壁で埋まり、窮屈な絵になる
          if (!noTallMid()) second.push({ ri, pos: eye, d: (d + dc) / 2, score, target: g.clone().lerp(c, 0.5).setY(er.floorY + 0.82) });
          if (noTallPick()) break;
        }
      }
      const s2 = noTallPick() ? null : bestSeen(second);
      if (s2 && (!seen || s2.score > seen.score)) b = s2.t;
    }
    // 選んだ絵が、戸を真横から見ている（戸のある壁の先に立っている）: 戸が細い帯になるか、戸の脇の壁に隠れ、残りは何も無い壁になる。
    // 戸を正面寄りに見られて、戸の全部が見えて画面に入る立ち位置（玄関の中も含む）があれば、そちらにする
    if (b && !noDoorFacing() && doorAngle(c, inward, b.pos) > DOOR_ANGLE_MAX) {
      const facing: { t: Tall; score: number }[] = [];
      const half = e.width / 2 - 0.06;
      const ends = [-half, 0, half].map((u) => c.clone().addScaledVector(along, u));
      const tanH = Math.tan((hfov * Math.PI) / 360);
      for (let deg = -55; deg <= 55; deg += 5) {
        const a = (deg * Math.PI) / 180;
        const out2 = inward.clone().multiplyScalar(Math.cos(a)).addScaledVector(along, Math.sin(a));
        for (let d = 3.4; d >= 1.3 - 1e-6; d -= 0.1) {
          const p = c.clone().addScaledVector(out2, d);
          const ri = rooms.find((r) => inPoly2(p.x, p.z, r.poly));
          if (!ri || distToPoly2(p, ri.poly) < 0.25 || blocked(ri, p)) continue;
          const eye = p.clone().setY(ri.floorY + 1.45);
          const seesAll = ends.every((q) => [0.6, 1.45].every((h) => {
            const from = p.clone().setY(ri.floorY + h);
            const to = q.clone().setY(ri.floorY + h).sub(from);
            const L = to.length();
            return ray(from, to.normalize(), L) >= L - 0.35;
          }));
          if (!seesAll) continue;
          // 戸の真ん中から、部屋の広い側へ少しずつ向きを振る。戸の両端が画面に入る範囲で
          for (const turn of [0, 8, -8, 14, -14]) {
            const dir = c.clone().sub(p).setY(0).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), (turn * Math.PI) / 180);
            const side = new THREE.Vector3(-dir.z, 0, dir.x);
            const inFrame = ends.every((q) => {
              const v = q.clone().sub(p).setY(0);
              return Math.abs(v.dot(side)) < v.dot(dir) * tanH * 0.94;
            });
            if (!inFrame) continue;
            const target = p.clone().addScaledVector(dir, d).setY((er ?? ri).floorY + 0.95);
            const st = frameStats(sceneOf(ctx, ri), eye, dir, (target.y - eye.y) / d, vfov, PORTRAIT_ASPECT, 9, 12);
            // 土間が写らない（戸だけの）絵は出さない。框が写るホールの側・階段が見える向きを優先し、何も無い壁の分は大きく引く
            if (st.floor < 0.08) continue;
            const score = Math.min(d, 2.4) - Math.abs(deg) / 60 - Math.abs(turn) / 60 - (ri.room.type === 'entrance' ? 0.5 : 0) + entryTallBonus(st) + Math.min(st.stairs, 0.1) * 12 + Math.min(st.floor, 0.14) * 4 - st.wall * 5;
            facing.push({ t: { ri, pos: eye, d, score, target }, score });
          }
        }
      }
      const top = facing.sort((p, q) => q.score - p.score)[0];
      if (top) b = top.t;
    }
    if (b) {
      out.push(mk('int-entry-tall', b.ri, '内観パース（玄関・土間）', '玄関の土間と上がり框。靴を脱ぐ所と、家の床との段差が分かります。', b.pos, b.target ?? c.clone().setY((er ?? b.ri).floorY + 0.95), b.d));
    }
  }

  // ---- 洗面・トイレ ----
  if (flags.__NO_WET_SHOTS) return out;
  const roomsOf = (type: Room['type'], minArea: number) =>
    meta.rooms.filter((r) => r.room.type === type && r.room.area >= minArea && r.poly.length >= 3).sort((a, b) => a.floor.level - b.floor.level || b.room.area - a.room.area);
  const jobs: { rooms: RoomInfoT[]; kind: 'washstand' | 'toilet'; angs: number[]; eyeH: number; lookY: number; minD: number; idp: string; cap: (label: string) => string }[] = [
    // 洗面台がホールの一角にある家（脱衣室と分けた造作の洗面）も多い。洗面室で撮れなければ、ホールの洗面を撮る
    { rooms: [...roomsOf('washroom', 2.4), ...((globalThis as { __NO_HALL_WASH?: boolean }).__NO_HALL_WASH ? [] : roomsOf('hall', 2.4))], kind: 'washstand', angs: [30, -30, 15, -15, 0], eyeH: 1.35, lookY: 1.2, minD: 1.0, idp: 'int-wash', cap: (l) => `${l}。カウンターと鏡、洗面ボウルの納まりが分かります。` },
    { rooms: roomsOf('toilet', 0.8), kind: 'toilet', angs: [0, 12, -12, 22, -22], eyeH: 1.3, lookY: 0.85, minD: 0.9, idp: 'int-toilet', cap: (l) => `${l}。奥の壁の色と小さな灯りで、落ち着いた個室にします。` },
  ];
  if (!jobs.some((j) => j.rooms.length)) return out;
  const items = furnitureItems(model);
  for (const j of jobs) {
    for (const ri of j.rooms) {
      const its = items.get(ri.floor.level) ?? [];
      const it = its.find((x) => x.kind === j.kind && x.roomId === ri.room.id) ?? its.find((x) => x.kind === j.kind && inPoly2(x.x * MM, x.y * MM, ri.poly));
      if (!it) continue;
      const r = (it.rot * Math.PI) / 180;
      const along = new THREE.Vector3(Math.cos(r), 0, Math.sin(r));
      const inward = new THREE.Vector3(-Math.sin(r), 0, Math.cos(r));
      const c = new THREE.Vector3(it.x * MM, 0, it.y * MM).addScaledVector(inward, 0.25);
      // 便器のすぐそばに手洗いカウンターが重なって読めたトイレは、形が確かでないので撮らない
      if (j.kind === 'toilet' && its.some((x) => x.kind === 'washstand' && Math.hypot(x.x - it.x, x.y - it.y) < 900)) continue;
      // 洗面のカウンターに洗濯機が重なって読めた部屋は、カウンターが隠れるので撮らない
      if (j.kind === 'washstand' && its.some((x) => x.kind === 'washer' && inPoly2(x.x * MM, x.y * MM, ri.poly) && Math.hypot(x.x - it.x, x.y - it.y) < 700)) continue;
      // 洗面のすぐ脇に便器がある部屋（洗面トイレ）: トイレの棚板が鏡の前を横切り、便器も端に写るので撮らない（ほかの洗面があれば、そちら）
      if (j.kind === 'washstand' && !(globalThis as { __NO_WASH_CLEAR?: boolean }).__NO_WASH_CLEAR && its.some((x) => x.kind === 'toilet' && Math.hypot(x.x - it.x, x.y - it.y) < 1100)) continue;
      // 器具の背中に壁が無い部屋（読み取りで壁が欠けた・LDK に開いた手洗いの一角）は、隣の部屋まで写るので撮らない
      if (ray(c.clone().setY(ri.floorY + 1.7), inward.clone().negate(), 1.5) > 0.9) continue;
      let best: { pos: THREE.Vector3; d: number; eff: number } | null = null;
      /** 洗濯機が、洗面より手前で画面に入る向きか（m に直した減点）。下がれる距離だけで決めると、洗濯機が画面の下をふさぐ絵になる */
      const washers = j.kind === 'washstand' && !(globalThis as { __NO_WASH_CLEAR?: boolean }).__NO_WASH_CLEAR ? its.filter((x) => x.kind === 'washer' && inPoly2(x.x * MM, x.y * MM, ri.poly)) : [];
      const inFront = (eye: THREE.Vector3) => {
        const f = c.clone().sub(eye).setY(0).normalize();
        const D = eye.distanceTo(c.clone().setY(eye.y));
        let pen = 0;
        for (const w of washers) {
          const a = (w.rot * Math.PI) / 180;
          const dx = w.x * MM - Math.sin(a) * 0.3 - eye.x;
          const dz = w.y * MM + Math.cos(a) * 0.3 - eye.z;
          const fwd = dx * f.x + dz * f.z;
          if (fwd < 0.1 || fwd > D - 0.1) continue;
          // 画面に入る幅の割合 × 手前に出ている度合い
          const inView = (fwd * Math.tan((vfov * Math.PI) / 360) * PORTRAIT_ASPECT - Math.abs(-dx * f.z + dz * f.x) + 0.35) / 0.7;
          pen += Math.max(0, Math.min(1, inView)) * (1 - fwd / D) * 3.2;
        }
        return pen;
      };
      for (const deg of j.angs) {
        const a = (deg * Math.PI) / 180;
        const dir = inward.clone().multiplyScalar(Math.cos(a)).addScaledVector(along, Math.sin(a));
        for (let d = 2.4; d >= j.minD - 1e-6; d -= 0.1) {
          const p = c.clone().addScaledVector(dir, d);
          if (!inPoly2(p.x, p.z, ri.poly) || distToPoly2(p, ri.poly) < 0.2 || blocked(ri, p)) continue;
          const eye = p.clone().setY(ri.floorY + j.eyeH);
          // 器具までの間に、壁・戸・ほかの物が無いこと（器具の 0.45m 手前まで見通せる）
          if (ray(eye, dir.clone().negate(), d) < d - 0.45) continue;
          // 洗面: 腰の高さでもカウンターまで見通せること（洗濯機・収納が手前をふさぐ向きは選ばない）
          if (j.kind === 'washstand' && ray(p.clone().setY(ri.floorY + 0.7), dir.clone().negate(), d) < d - 0.45) continue;
          // 先に試した向き（斜めから）を優先。あとの向きは、0.25m より多く下がれるときだけ
          if (j.kind === 'toilet' && !toiletWhole(d, j.eyeH, j.lookY, vfov)) break;
          const eff = d - inFront(eye);
          if (!best || eff > best.eff + 0.25) best = { pos: eye, d, eff };
          break;
        }
      }
      const b = best as { pos: THREE.Vector3; d: number } | null;
      if (!b) continue;
      const label = j.kind === 'washstand' && ri.room.type === 'hall' ? `${labelOf(ri)}の洗面` : labelOf(ri);
      out.push(mk(`${j.idp}-${ri.room.id}`, ri, `内観パース（${label}）`, j.cap(label), b.pos, c.clone().setY(ri.floorY + j.lookY), b.d));
      break;
    }
  }
  return out;
}

/**
 * 便器が、手前の床から上まで画面に入るか（d = 便器の少し手前の点からの距離 m）。奥行き 1.7m ほどのふつうのトイレでは、いちばん下がっても
 * 便器の手前が下の縁で切れ、どの家も「便器を真上から見下ろす同じ絵」になる。その絵は出さない（トイレの絵は、引きの取れる家だけ）。
 * __NO_TOILET_WHOLE で切る
 */
export function toiletWhole(d: number, eyeH: number, lookY: number, vfov: number): boolean {
  if ((globalThis as { __NO_TOILET_WHOLE?: boolean }).__NO_TOILET_WHOLE) return true;
  // 便器の手前の端は、基準の点から 0.5m 手前。その所で、画面の下の縁が見る高さ
  const down = Math.tan((vfov * Math.PI) / 360) + (eyeH - lookY) / Math.max(0.5, d);
  return eyeH - (d - 0.5) * down <= 0.12;
}

/** __NO_ENTRY_TALL_PICK を立てると、縦位置の玄関を以前のまま（下がれる距離だけで）選ぶ */
const noTallPick = () => !!(globalThis as { __NO_ENTRY_TALL_PICK?: boolean }).__NO_ENTRY_TALL_PICK;

/** __NO_ENTRY_TALL_MID を立てると、土間と戸の間を向く構図を比べない・片側の壁を引かない（以前のまま） */
const noTallMid = () => !!(globalThis as { __NO_ENTRY_TALL_MID?: boolean }).__NO_ENTRY_TALL_MID;

/** 縦位置の玄関で、戸を見る角度の上限（度。0 = 正面） */
const DOOR_ANGLE_MAX = 50;
/** __NO_ENTRY_DOOR_FACING を立てると、戸を真横から見る絵でもそのまま出す（以前のまま） */
const noDoorFacing = () => noTallPick() || !!(globalThis as { __NO_ENTRY_DOOR_FACING?: boolean }).__NO_ENTRY_DOOR_FACING;
/** 立ち位置から戸の真ん中を見たとき、戸の正面からの振れ（度） */
function doorAngle(door: THREE.Vector3, inward: THREE.Vector3, pos: THREE.Vector3): number {
  const v = pos.clone().sub(door).setY(0);
  return (Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(inward)))) * 180) / Math.PI;
}

/**
 * 縦位置の玄関のカットの足し引き（画面の内訳から）。
 * 目の高さをふさぐ物・手前の家具・ガラス戸ごし・すぐ横の壁・隣の部屋の家具（食卓の向こうに戸が小さく見えるだけの絵）を引き、玄関戸と土間がしっかり写る分を足す。
 * 以前は下がれる距離だけで決めていて、造作の側板が画面の 1/3 をふさぐ絵・ガラス戸の向こうのかすんだ玄関が選ばれていた
 */
export function entryTallBonus(st: FrameStats): number {
  if (noTallPick()) return 0;
  return Math.min(st.door, 0.16) * 6 + Math.min(st.floor, 0.25) * 3 - st.block * 14 - st.foreAll * 5 - st.glass * 5 - st.nearWall * 5 - (st.wood + st.seat) * 4 - Math.max(0, st.wall - 0.45) * 4 - (noTallMid() ? 0 : Math.max(0, st.sideWall - 0.6) * 2);
}

/**
 * 縦位置の玄関を出さないか。画面の半分より多くが壁で、横長の玄関のカット（題に「玄関」）がもうある家（壁と床ばかりの絵を足さない）。
 * ほかに玄関の絵が無い家では出す。__NO_ENTRY_TALL_PICK で切る
 */
export function weakEntryTall(st: Pick<FrameStats, 'wall'>, shots: Pick<Shot, 'title'>[]): boolean {
  return !noTallPick() && st.wall > 0.5 && shots.some((x) => x.title.includes('玄関'));
}

/**
 * 玄関〜ホールのカット。玄関と、玄関に続くホールのどこかに立ち、階段・造作（下足入れ・洗面カウンター・棚）・窓・玄関戸が見える向きを選ぶ。
 * 以前は、玄関の土間の中（棚の下・下足入れの真後ろ）や、戸の並ぶ裏の廊下から撮っていた。見せる物が写らなければ、このカットは出さない
 */
/**
 * 玄関のカットに写っているのが、玄関ではなく続きの居室（LDK・リビングなど）か。目の高さの視線（左右 11 本）の届く先の
 * 4 割以上が同じ居室の中で、玄関の中で止まる視線が 2 本以下なら、その部屋を返す（題と説明文を、写っている部屋に合わせる）。__NO_ENTRY_BEYOND で切る
 */
export function roomInView(ctx: Pick<ShotCtx, 'meta' | 'ray'>, ri: RoomInfoT, c: { pos: THREE.Vector3; dir: THREE.Vector3 }): RoomInfoT | null {
  if ((globalThis as { __NO_ENTRY_BEYOND?: boolean }).__NO_ENTRY_BEYOND) return null;
  const hits = new Map<RoomInfoT, number>();
  let own = 0;
  const N = 11;
  for (let i = 0; i < N; i++) {
    const a = ((i / (N - 1)) * 2 - 1) * 0.72;
    const d = new THREE.Vector3(c.dir.x * Math.cos(a) - c.dir.z * Math.sin(a), 0, c.dir.x * Math.sin(a) + c.dir.z * Math.cos(a)).normalize();
    const p = c.pos.clone().addScaledVector(d, Math.max(0, ctx.ray(c.pos, d, 14) - 0.15));
    const at = ctx.meta.rooms.filter((r) => r.floor.level === ri.floor.level && r.poly.length >= 3 && inPoly2(p.x, p.z, r.poly)).sort((x, y) => x.room.area - y.room.area)[0];
    if (!at || at === ri) own += at ? 1 : 0;
    else if (isHabitable(at.room.type)) hits.set(at, (hits.get(at) ?? 0) + 1);
  }
  const [top] = [...hits].sort((x, y) => y[1] - x[1]);
  return top && top[1] >= N * 0.4 && own <= 2 ? top[0] : null;
}

function entranceShot(ctx: ShotCtx, viewsOf: ViewsOf, mkShot: MkShot, labelOf: (ri: RoomInfoT) => string): Shot | null {
  const { meta } = ctx;
  const entries = meta.rooms.filter((r) => r.room.type === 'entrance' && r.poly.length >= 3);
  if (!entries.length) return null;
  const halls = meta.rooms.filter((r) => r.room.type === 'hall' && r.poly.length >= 3 && entries.some((e) => e.floor.level === r.floor.level && roomsTouch(e, r)));
  let best: { ri: RoomInfoT; c: Cand; v: ReturnType<ViewsOf> } | null = null;
  for (const ri of [...entries, ...halls]) {
    if (ri.room.area < 1.5) continue;
    const v = viewsOf(ri, 'entry');
    const c = v.cands.find((x) => x.rate.ok);
    if (c && (!best || c.score > best.c.score)) best = { ri, c, v };
  }
  if (!best) return null;
  const { ri, v } = best;
  const c = best.c.clear?.() ?? best.c;
  const st = c.st;
  const sees = [st.stairs + st.open >= 0.04 ? '階段' : '', st.fit + st.wood >= 0.05 ? '造り付けの収納' : '', st.win >= 0.05 ? '窓の光' : ''].filter(Boolean);
  // 玄関に続くホールは「玄関ホール」。図面に別の名前（縁側・土間 など）があれば、その名前のまま
  const own = labelOf(ri);
  const label = ri.room.type === 'entrance' ? own : /^(ホール|廊下|玄関ホール)$/.test(own) ? '玄関ホール' : own;
  const beyond = roomInView(ctx, ri, c);
  if (beyond) {
    const b = labelOf(beyond);
    return mkShot(ri.room.type === 'entrance' ? `int-${ri.room.id}` : `int-hall-${ri.room.id}`, `内観パース（${label}から${b}を望む）`, `${label}に立って見る${b}。帰ってきて、最初に目に入る景色です。`, ri, c, v);
  }
  const lead = ri.room.type === 'entrance' || label === '玄関ホール' ? `家族やお客様を迎える${label}。` : `玄関から続く${label}。`;
  const caption = sees.length ? `${lead}${sees.join('・')}が、帰ってきた人を迎えます。` : lead;
  return mkShot(ri.room.type === 'entrance' ? `int-${ri.room.id}` : `int-hall-${ri.room.id}`, `内観パース（${label}）`, caption, ri, c, v);
}

/**
 * 御社の提案セット（事例09・事例36・事例05の最終パース）から学んだ追加のカット:
 *  - 中庭を望む: 中庭に面した一番大きな部屋から、中庭の窓を正面に
 */
function courtShots(ctx: ShotCtx): Shot[] {
  const { model, meta, occupancy, aspect, ray } = ctx;
  const out: Shot[] = [];
  const vfov = aspect > 1.4 ? 56 : 64;
  const eyeH = 1.25;
  const clear = (pos: THREE.Vector3, dir: THREE.Vector3) => ray(pos, dir, 9);
  // 中庭: 1 階の空に開いた区画（2 階の void は室内の吹抜なので含めない）
  const courts = meta.rooms.filter((r) => (r.room.type === 'void' && r.floor.level === 1) || COURT_NAME.test(r.room.name));
  for (const ct of courts) {
    const cands = meta.rooms
      .filter((r) => r !== ct && r.floor.level === ct.floor.level && isHabitable(r.room.type) && r.room.area >= 6)
      .sort((a, b) => b.room.area - a.room.area);
    let made = false;
    for (const ri of cands) {
      if (made) break;
      const wins = windowsOf(model, ri.floor.level, ri.room, ri.floorY).filter((w) => distToPoly2(w.center, ct.poly) < 0.7);
      if (!wins.length) continue;
      // 掃き出し（腰高 0.6m 未満）を優先し、その中で大きい窓。高窓しか無ければ高窓
      const w = wins.sort((a, b) => (a.sill < 0.6 ? 0 : 1) - (b.sill < 0.6 ? 0 : 1) || b.weight - a.weight)[0];
      const inner = largestInnerRect(ri.room.polygon, 5);
      if (!inner) continue;
      const R = { minX: inner.minX * MM, maxX: inner.maxX * MM, minZ: inner.minY * MM, maxZ: inner.maxY * MM };
      // 窓の壁の法線に沿って部屋の奥へ下がる（L 字の部屋で中心へ向かうと窓を横から見てしまう）
      const away = w.inward.clone();
      const occ = occupancy.get(ri.room.id) ?? [];
      const sc = sceneOf(ctx, ri);
      // 窓から部屋の奥へ下がる（家具に当たらない、部屋の内側にある位置）
      for (let d = Math.min(4.2, Math.hypot(R.maxX - R.minX, R.maxZ - R.minZ) * 0.75); d >= 1.6 && !made; d -= 0.3) {
        const p = w.center.clone().setY(0).addScaledVector(away, d);
        p.y = ri.floorY + eyeH;
        if (!inPoly2(p.x, p.z, ri.poly)) continue;
        // 部屋の多角形が中庭を囲んでいる（穴になっている）ことがあるので、中庭や他の部屋の中は除く
        if (courts.some((c) => inPoly2(p.x, p.z, c.poly))) continue;
        if (meta.rooms.some((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area && inPoly2(p.x, p.z, o.poly))) continue;
        if (occ.some((o) => o.maxY > 0.25 && p.x > o.minX - 0.3 && p.x < o.maxX + 0.3 && p.z > o.minZ - 0.3 && p.z < o.maxZ + 0.3)) continue;
        const target = w.center.clone().setY(ri.floorY + 1.2);
        const dir = target.clone().sub(p).setY(0).normalize();
        if (clear(p, dir) < 1.5) continue;
        // 窓の外だけ・壁だけの絵にならないこと（中庭の窓が画面の 1〜5 割）
        const st = frameStats(sc, p, dir, (1.2 - eyeH) / Math.max(1, d), vfov, aspect, 15, 9);
        if (st.sanitary > 0 || st.win < 0.08 || st.win > 0.55 || st.wall > 0.6 || st.nearWall > 0.2 || st.block > 0.07 || st.foreAll > 0.36) continue;
        out.push({
          id: `int-court-${ct.room.id}`,
          kind: 'interior',
          title: `内観パース（${ri.room.name || ROOM_TYPE_LABEL[ri.room.type]}から${ct.room.name || '中庭'}）`,
          caption: `${ri.room.name || ROOM_TYPE_LABEL[ri.room.type]}から${ct.room.name || '中庭'}を望む。窓いっぱいの緑と空が、室内の静けさを引き立てます。`,
          view: { pos: p, target, fov: vfov, architectural: true },
          sunDir: null,
          roomId: ri.room.id,
          level: ri.floor.level,
          frame: st,
          subjects: frameSubjects(st, placeOf(ri.room.type)),
        });
        made = true;
      }
    }
  }
  return out;
}

/**
 * ホールのカット（玄関に続くホールは entranceShot が担当）:
 *  - 吹抜に面したホール: 手すりの内側に立ち、吹抜の向こうの壁と高窓、下の階を見渡す（御社の提案パースの 2 階ホール）
 *  - それ以外のホール・廊下: 階段・造作・窓が写る向きがあるときだけ。戸と壁しか写らない裏の廊下は出さない
 */
function hallShots(ctx: ShotCtx, viewsOf: ViewsOf, mkShot: MkShot, labelOf: (ri: RoomInfoT) => string, skipRoomId: string | undefined): Shot[] {
  const { model, meta, aspect, ray } = ctx;
  const out: Shot[] = [];
  const vfov = aspect > 1.4 ? 56 : 64;
  const clear = (pos: THREE.Vector3, dir: THREE.Vector3) => ray(pos, dir, 9);
  const holes = meta.rooms.filter((r) => r.room.type === 'void' || COURT_NAME.test(r.room.name));
  for (const ri of meta.rooms.filter((r) => r.room.type === 'hall')) {
    if (ri.room.area < 3.2 || ri.room.id === skipRoomId) continue;
    let bb = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const p of ri.poly) bb = { minX: Math.min(bb.minX, p.x), maxX: Math.max(bb.maxX, p.x), minZ: Math.min(bb.minZ, p.y), maxZ: Math.max(bb.maxZ, p.y) };
    if (bb.maxX - bb.minX < 3.0 && bb.maxZ - bb.minZ < 3.0) continue;
    const others = meta.rooms.filter((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area);
    const sc = sceneOf(ctx, ri);
    // 吹抜を見下ろす: 手すりから 0.5〜1.3m 下がった所で、吹抜の中心の方を向き、3m 以上ひらけている向きを採る
    const overs: { pos: THREE.Vector3; dir: THREE.Vector3; score: number }[] = [];
    for (const hl of holes) {
      if (hl.floor.level !== ri.floor.level || hl.room.type !== 'void' || hl.poly.length < 3) continue;
      const vc = new THREE.Vector3(hl.poly.reduce((a, q) => a + q.x, 0) / hl.poly.length, 0, hl.poly.reduce((a, q) => a + q.y, 0) / hl.poly.length);
      const vWins = windowsOf(model, hl.floor.level, hl.room, hl.floorY);
      for (let x = bb.minX + 0.3; x <= bb.maxX - 0.3; x += 0.3) {
        for (let z = bb.minZ + 0.3; z <= bb.maxZ - 0.3; z += 0.3) {
          if (!inPoly2(x, z, ri.poly)) continue;
          const pos = new THREE.Vector3(x, ri.floorY + 1.5, z);
          const dv = distToPoly2(pos, hl.poly);
          if (dv < 0.5 || dv > 1.3) continue;
          if (holes.some((h) => h.floor.level === ri.floor.level && inPoly2(x, z, h.poly))) continue;
          if (others.some((o) => inPoly2(x, z, o.poly))) continue;
          const d0 = vc.clone().sub(pos).setY(0);
          if (d0.lengthSq() < 0.25) continue;
          d0.normalize();
          for (const deg of [0, 18, -18]) {
            const dir = rotY(d0, deg);
            if (clear(pos, dir) < 3.0) continue;
            let sum = 0;
            let tight = false;
            for (let a = -35; a <= 35; a += 7) {
              const c = clear(pos, rotY(dir, a));
              sum += Math.min(c, 9);
              if (Math.abs(a) <= 28 && c < 1.6) tight = true;
            }
            if (tight) continue;
            let winSeen = 0;
            for (const w of vWins) {
              const wv = w.center.clone().sub(pos).setY(0);
              if (wv.lengthSq() > 0.04 && wv.normalize().dot(dir) > 0.6) winSeen = Math.min(2, winSeen + 1);
            }
            overs.push({ pos, dir, score: sum + winSeen * 4 - Math.abs(deg) * 0.05 });
          }
        }
      }
    }
    overs.sort((a, b) => b.score - a.score);
    let made = false;
    // 手すり越しに下の階が見えるよう、少し見下ろす。見通しの良い順に 16 件を数え、ほかのカットと同じ決まり（rateFrame）で採点して、いちばん良いものを採る:
    // 吹抜（下の階・上の空間）が画面の 1 割以上・壁が半分強まで・すぐ横の壁が 12% まで。満たす向きが無ければ、吹抜のカットは出さない
    let bestOver: { ov: (typeof overs)[number]; st: FrameStats; score: number } | null = null;
    const triedOver: ShotPickCand[] = [];
    for (const ov of overs.slice(0, 16)) {
      const st = frameStats(sc, ov.pos, ov.dir, -0.5 / 4, vfov, aspect, 15, 9);
      const rate = rateFrame(st, 'atrium');
      if (ctx.probe) triedOver.push(probeCand({ pos: ov.pos, dir: ov.dir, st, score: rate.score }, rate.ok, rate.why));
      if (rate.ok && (!bestOver || rate.score > bestOver.score)) bestOver = { ov, st, score: rate.score };
    }
    if (ctx.probe && triedOver.length) ctx.probe.rooms[`atrium ${ri.room.id}`] = { pts: overs.length, top: triedOver };
    if (bestOver) {
      const { ov, st } = bestOver;
      out.push({
        id: `int-hall-${ri.room.id}`,
        kind: 'interior',
        title: `内観パース（${ri.room.name || 'ホール'}）`,
        caption: `${ri.room.name || 'ホール'}から吹抜を見下ろす。上下の階の気配${st.win >= 0.04 ? 'と光' : ''}がつながる、家の中心です。`,
        view: { pos: ov.pos, target: ov.pos.clone().addScaledVector(ov.dir, 4).setY(ri.floorY + 1.0), fov: vfov, architectural: true },
        sunDir: null,
        roomId: ri.room.id,
        level: ri.floor.level,
        frame: st,
        subjects: frameSubjects(st, 'other'),
      });
      made = true;
    }
    if (made) continue;
    const v = viewsOf(ri, 'entry');
    // ホールの主役は階段・吹抜・窓。隣の部屋の家具が見えるだけの向きは、ホールのカットにしない（その部屋のカットで見せる）
    const c = v.cands.find((x) => x.rate.ok && x.st.stairs + x.st.open + x.st.accent + Math.min(x.st.win, 0.15) >= 0.1);
    if (!c) continue;
    const label = labelOf(ri);
    const what = c.st.stairs + c.st.open >= 0.05 ? '階段へ続く' : c.st.win >= 0.05 ? '窓の光が届く' : '';
    out.push(mkShot(`int-hall-${ri.room.id}`, `内観パース（${label}）`, `${what}${label}。部屋と部屋をつなぐ、家の中の通り道です。`, ri, c, v));
  }
  return out;
}

/** __NO_KITCHEN_PICK を立てると、キッチンからのカットを以前のまま（見通しの良い順の、最初に通った向き）選ぶ */
const noKitchenPick = () => !!(globalThis as { __NO_KITCHEN_PICK?: boolean }).__NO_KITCHEN_PICK;

/**
 * キッチンからのカットの足し引き（見通しの点 kitchenInsideViews に足す）:
 * 頭の上のレンジフードの板が上の縁に大きく掛かる向きは引く。天板の向こうに、食卓とソファがそろって見える向きは足す
 */
export function kitchenViewBonus(st: FrameStats): number {
  if (noKitchenPick()) return 0;
  const both = Math.min(1, st.wood / 0.05) + Math.min(1, st.seat / 0.05);
  return both * 2 - (st.topCrop ?? 0) * 16 - Math.max(0, st.wall - 0.35) * 12;
}

/**
 * キッチンから（LDK）。御社の提案パース（事例37・事例01・事例36）: キッチンの中に立ち、手前に天板（シンク・IH）を入れて、
 * ダイニング・リビングと窓の外を見渡す。対面のキッチン（アイランド・ペニンシュラ）があれば、まずこの構図にする。
 * どの候補も、天板の向こうに食卓・ソファ・窓のどれかが写ること（壁だけ・窓の外だけ・棚板の間からの絵は出さない）
 */
function kitchenFromShots(ctx: ShotCtx, rooms: RoomInfoT[]): Shot[] {
  const { model, meta, occupancy, aspect, ray } = ctx;
  const out: Shot[] = [];
  const vfov = aspect > 1.4 ? 56 : 64;
  const eyeH = 1.35;
  const clear = (pos: THREE.Vector3, dir: THREE.Vector3) => ray(pos, dir, 9);
  /** 天板の向こうに見せる物があるか */
  const gate = (st: FrameStats) => {
    const beyond = st.seat + st.wood + st.tv * 2 + st.stairs + st.open + Math.min(st.win, 0.25);
    return st.sanitary === 0 && beyond >= 0.08 && st.seat + st.wood + st.tv >= 0.012 && st.wall <= 0.6 && st.nearWall <= 0.12 && st.win <= 0.55 && st.block <= 0.1 && st.glass <= 0.3;
  };
  for (const ri of rooms) {
    const occ = occupancy.get(ri.room.id) ?? [];
    const sc = sceneOf(ctx, ri);
    // 見る先: ダイニング・リビングの家具の重心（L 字の LDK では部屋の中心が何も無い所になる）
    const livingFp = occ.filter((o) => o.maxY >= 0.3 && o.maxY <= 1.05 && !/counter|cabinet|stainless|carcass|handle|fridge|hood|cupboard|screen/.test(o.key ?? ''));
    const focus = livingFp.length
      ? new THREE.Vector3(livingFp.reduce((a, o) => a + (o.minX + o.maxX) / 2, 0) / livingFp.length, ri.center.y, livingFp.reduce((a, o) => a + (o.minZ + o.maxZ) / 2, 0) / livingFp.length)
      : ri.center.clone();
    const mk = (pos: THREE.Vector3, target: THREE.Vector3, st: FrameStats): Shot => ({
      id: `int-kitchen-${ri.room.id}`,
      kind: 'interior',
      title: '内観パース（キッチンから）',
      caption: `キッチンに立ったときの景色。料理をしながら${st.seat >= 0.02 && st.wood >= 0.02 ? 'ダイニングとリビングを見渡せます' : st.seat >= 0.02 ? 'リビングを見渡せます' : 'ダイニングを見渡せます'}${st.win >= 0.08 ? '。窓の外の緑も目に入ります' : ''}。`,
      view: { pos, target, fov: vfov, architectural: true },
      sunDir: null,
      roomId: ri.room.id,
      level: ri.floor.level,
      frame: st,
      subjects: frameSubjects(st),
    });
    let made = false;
    let pick: { pos: THREE.Vector3; target: THREE.Vector3; st: FrameStats; score: number } | null = null;
    const tried: ShotPickCand[] = [];
    if (ctx.probe) ctx.probe.rooms[`kitchen ${ri.room.id}`] = { pts: 0, top: tried };
    for (const b of kitchenInsideViews({ poly: ri.poly, center: focus, floorY: ri.floorY }, occ, aspect, vfov, clear, inPoly2, windowsOf(model, ri.floor.level, ri.room, ri.floorY)).slice(0, 16)) {
      const target = b.pos.clone().addScaledVector(b.dir, 4).setY(ri.floorY + 1.02);
      const st = frameStats(sc, b.pos, b.dir, (1.02 - 1.45) / 4, vfov, aspect, 15, 9);
      if (ctx.probe) tried.push(probeCand({ pos: b.pos, dir: b.dir, st, score: b.score }, gate(st), ''));
      if (!gate(st)) continue;
      if (noKitchenPick()) {
        out.push(mk(b.pos, target, st));
        made = true;
        break;
      }
      st.topCrop = topCutShare(sc, b.pos, b.dir, (1.02 - 1.45) / 4, vfov, aspect);
      const score = b.score + kitchenViewBonus(st);
      if (!pick || score > pick.score + 1e-6) pick = { pos: b.pos, target, st, score };
    }
    if (pick) {
      out.push(mk(pick.pos, pick.target, pick.st));
      made = true;
    }
    if (made) continue;
    // 壁付けのキッチン: 背の高い物（レンジフード・カップボード）がキッチンの目印。キッチンの前（部屋側）に立ち、ダイニング・リビングの方を見る
    const tall = occ.filter((o) => o.maxY > 1.4);
    if (!tall.length) continue;
    const kb = tall.reduce((b, o) => ({ minX: Math.min(b.minX, o.minX), maxX: Math.max(b.maxX, o.maxX), minZ: Math.min(b.minZ, o.minZ), maxZ: Math.max(b.maxZ, o.maxZ) }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
    const kc = new THREE.Vector3((kb.minX + kb.maxX) / 2, 0, (kb.minZ + kb.maxZ) / 2);
    for (const rc of [focus.clone().setY(0), ri.center.clone().setY(0)]) {
      if (made) break;
      const toRoom = rc.clone().sub(kc).setY(0);
      if (toRoom.length() < 2.5) continue;
      toRoom.normalize();
      for (let d = 1.2; d <= 2.4 && !made; d += 0.3) {
        const p = kc.clone().addScaledVector(toRoom, Math.max(kb.maxX - kb.minX, kb.maxZ - kb.minZ) / 2 + d);
        p.y = ri.floorY + eyeH;
        if (!inPoly2(p.x, p.z, ri.poly)) continue;
        if (meta.rooms.some((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area && inPoly2(p.x, p.z, o.poly))) continue;
        if (occ.some((o) => o.maxY > 0.25 && p.x > o.minX - 0.25 && p.x < o.maxX + 0.25 && p.z > o.minZ - 0.25 && p.z < o.maxZ + 0.25)) continue;
        // ダイニング・リビングの方を向く。正面がすぐ壁なら少し振る。家具が写り、壁・窓の外だけにならない向きだけ採る
        let look: { dir: THREE.Vector3; st: FrameStats; score: number } | null = null;
        for (const deg of [0, 15, -15, 30, -30]) {
          const dir = rotY(toRoom, deg);
          if (clear(p, dir) < 3.5) continue;
          const st = frameStats(sc, p, dir, (1.15 - eyeH) / 4, vfov, aspect, 15, 9);
          const r = rateFrame(st, 'ldk');
          // 食卓・ソファがしっかり写ること（壁と窓の外に、ソファの端だけが写る絵は出さない）
          if (!r.ok || st.seat + st.wood < 0.06 || st.furnW < 0.08) continue;
          const score = r.score - Math.abs(deg) * 0.02;
          if (!look || score > look.score) look = { dir, st, score };
        }
        if (!look) continue;
        out.push(mk(p, p.clone().addScaledVector(look.dir, 4).setY(ri.floorY + 1.15), look.st));
        made = true;
      }
    }
  }
  return out;
}

/**
 * 対面キッチンの内側（料理をする人の立ち位置）から、天板越しに部屋を見渡すカメラの候補（良い順）。
 * 天板（高さ 0.8〜1.0m・長さ 1.5m 以上）の長辺の外 0.55m に立ち、天板をはさんで向こうが 3m 以上ひらけている向きだけを採る
 * （壁付けのキッチンは、どちらに立っても天板の先が壁なので対象外 = 呼び出し側の別の構図になる）
 */
function kitchenInsideViews(
  ri: { poly: THREE.Vector2[]; center: THREE.Vector3; floorY: number },
  occ: Footprint[],
  aspect: number,
  vfov: number,
  clear: (pos: THREE.Vector3, dir: THREE.Vector3) => number,
  inPoly: (x: number, z: number, poly: THREE.Vector2[]) => boolean,
  wins: WinInfo[],
): { pos: THREE.Vector3; dir: THREE.Vector3; score: number }[] {
  const eye = 1.45;
  const halfH = Math.atan(Math.tan((vfov * Math.PI) / 360) * aspect);
  const tops = occ.filter((o) => /counter/.test(o.key ?? '') && o.maxY >= 0.78 && o.maxY <= 1.05 && Math.max(o.maxX - o.minX, o.maxZ - o.minZ) >= 1.5);
  const list: { pos: THREE.Vector3; dir: THREE.Vector3; score: number }[] = [];
  for (const t of tops) {
    const alongX = t.maxX - t.minX >= t.maxZ - t.minZ;
    const len = alongX ? t.maxX - t.minX : t.maxZ - t.minZ;
    const dep = alongX ? t.maxZ - t.minZ : t.maxX - t.minX;
    if (dep > 1.3) continue; // 天板ではなくテーブルや広い台
    for (const sg of [-1, 1]) {
      // 天板をはさんで見る向き（長辺に直交）
      const across = alongX ? new THREE.Vector3(0, 0, -sg) : new THREE.Vector3(-sg, 0, 0);
      for (const f of [0.3, 0.4, 0.5, 0.6, 0.7]) {
        const pos = alongX
          ? new THREE.Vector3(t.minX + len * f, ri.floorY + eye, (sg > 0 ? t.maxZ : t.minZ) + sg * 0.55)
          : new THREE.Vector3((sg > 0 ? t.maxX : t.minX) + sg * 0.55, ri.floorY + eye, t.minZ + len * f);
        if (!inPoly(pos.x, pos.z, ri.poly)) continue;
        if (occ.some((o) => o.maxY > 0.5 && pos.x > o.minX - 0.12 && pos.x < o.maxX + 0.12 && pos.z > o.minZ - 0.12 && pos.z < o.maxZ + 0.12)) continue;
        for (const deg of [0, 14, -14, 26, -26]) {
          const dir = rotY(across, deg);
          const c0 = clear(pos, dir);
          if (c0 < 3.2) continue;
          let open = 0;
          let sum = 0;
          for (let a = -35; a <= 35; a += 5) {
            const c = clear(pos, rotY(dir, a));
            sum += Math.min(c, 9);
            if (c >= 3.0) open++;
          }
          if (open < 11) continue;
          const toC = ri.center.clone().sub(pos).setY(0);
          const facing = toC.lengthSq() > 0.01 ? toC.normalize().dot(dir) : 0;
          // 部屋の中心の方を向くこと（窓の外だけを見る向きは採らない）
          if (facing < 0.35) continue;
          let winIn = 0;
          for (const w of wins) {
            const v = w.center.clone().sub(pos).setY(0);
            if (v.lengthSq() < 0.04) continue;
            const ang = Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(dir))));
            if (ang < halfH * 0.95) winIn += ang > halfH * 0.25 ? 1 : 0.3;
          }
          // 水栓が画面の真ん中（±9°）に立つ構図は避ける（手前の水栓が、見せたいダイニング・リビングを縦に割る）
          const tapMid = occ.some((o) => {
            if (o.key !== 'f.chrome') return false;
            const v = new THREE.Vector3((o.minX + o.maxX) / 2 - pos.x, 0, (o.minZ + o.maxZ) / 2 - pos.z);
            const d = v.length();
            return d > 0.2 && d < 1.6 && Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(dir)))) < (9 * Math.PI) / 180;
          });
          list.push({ pos, dir, score: sum * 0.5 + facing * 6 + Math.min(winIn, 2) * 1.5 - Math.abs(deg) * 0.04 - Math.abs(f - 0.5) * 2 - (tapMid ? 2.5 : 0) });
        }
      }
    }
  }
  return list.sort((a, b) => b.score - a.score);
}

function windowsOf(model: BuildingModel, level: number, room: Room, y0: number): WinInfo[] {
  const f = model.floors.find((f) => f.level === level)!;
  const out: WinInfo[] = [];
  for (const o of f.openings) {
    // 室内窓（部屋と部屋の間のガラス）は外の光・眺めの窓ではないので、構図の手掛かりにしない
    if (o.kind !== 'window' || o.interior) continue;
    const w = f.walls.find((w) => w.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const t = (o.t0 + o.t1) / 2 / L;
    const cx = w.a.x + (w.b.x - w.a.x) * t;
    const cy = w.a.y + (w.b.y - w.a.y) * t;
    // 部屋の境界の近く
    const near = room.polygon.some((p, i) => {
      const q = room.polygon[(i + 1) % room.polygon.length];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const l2 = dx * dx + dy * dy || 1;
      const s = Math.max(0, Math.min(1, ((cx - p.x) * dx + (cy - p.y) * dy) / l2));
      return Math.hypot(p.x + dx * s - cx, p.y + dy * s - cy) < 250;
    });
    if (!near) continue;
    const width = (o.t1 - o.t0) * MM;
    // 壁の法線のうち、部屋の内側を向く方
    let nx = -(w.b.y - w.a.y);
    let ny = w.b.x - w.a.x;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl;
    ny /= nl;
    const probe = { x: cx + nx * 400, y: cy + ny * 400 };
    let inside = false;
    const poly = room.polygon;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > probe.y !== b.y > probe.y && probe.x < ((b.x - a.x) * (probe.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    const inward = new THREE.Vector3(inside ? nx : -nx, 0, inside ? ny : -ny);
    out.push({ center: new THREE.Vector3(cx * MM, y0 + (o.sill + o.height / 2) * MM, cy * MM), width, weight: width * (o.height / 1000), inward, sill: o.sill * MM });
  }
  return out;
}

function distToSeg2(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const l2 = abx * abx + abz * abz || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2));
  return Math.hypot(a.x + abx * t - p.x, a.z + abz * t - p.z);
}
