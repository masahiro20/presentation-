/**
 * 見どころカメラの自動生成
 *  - 外観: 道路側の2点透視（縦線補正）、庭側、鳥瞰、夜景
 *  - 内観: 部屋ごとに、奥行き・窓の見え方・家具との干渉を評価して最適な視点を選ぶ
 */
import * as THREE from 'three';
import { floorName } from '../core/basement';
import type { BuildingModel, Room } from '../core/types';
import { isHabitable, ROOM_TYPE_LABEL } from '../core/types';
import { largestInnerRect } from '../core/rects';
import { pointInPolygon } from '../core/geometry';
import { openCourtyards } from '../core/courtyard';
import { sunDirectionWorld } from '../sun/solar';
import type { BuildingMeta } from './building';
import type { SiteFence, SiteInfo } from './landscape';
import type { CameraView } from './viewer';
import type { Footprint } from './furniture';
import type { RoofInfo } from './roof';
import { MM } from './building';
import { effectiveStair, stairFrame } from '../core/stairs';
import { planStairs } from '../core/stairPlan';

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

/**
 * 内観の日差しの向き。部屋の窓から、斜めに日が差し込む向きを選ぶ（床と壁に日なたの帯が落ち、庭の木の影がまだらに映る）。
 *  - 太陽が実際に通る方位（東〜南〜西）だけから選ぶ。北向きの窓しか無い部屋は null（直射は入らない。今の光のまま）
 *  - 窓に対して斜め（正面すぎず、壁に平行すぎず）、日なたがカメラの前に落ちる向きを優先する
 * @returns 太陽へ向かう単位ベクトル（setSunDirection に渡す向き）
 */
function sunForInterior(pos: THREE.Vector3, target: THREE.Vector3, wins: WinInfo[], northAngleDeg: number): THREE.Vector3 | null {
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
  /** その階の外形の辺（m。[ax, az, bx, bz]）。その向きから見たとき、建物のほかの部分に隠れる窓を数えないのに使う */
  segs?: number[][];
}

export function facadeWindows(model: BuildingModel): FacadeWindow[] {
  const out: FacadeWindow[] = [];
  for (const f of model.floors) {
    const segs: number[][] = [];
    for (const l of f.outline) for (let i = 0; i < l.length; i++) segs.push([l[i].x * MM, l[i].y * MM, l[(i + 1) % l.length].x * MM, l[(i + 1) % l.length].y * MM]);
    for (const op of f.openings) {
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
      out.push({ center: new THREE.Vector3(cx * MM, (f.elevation + op.sill + op.height / 2) * MM, cy * MM), normal: new THREE.Vector3(-uy * sgn, 0, ux * sgn), area: area * (op.kind === 'entrance' ? 1.5 : 1), segs });
    }
  }
  return out;
}

/**
 * その方向（建物から見たカメラの方向）から見える窓の量。
 * 建物のほかの部分（張り出した棟・中庭の向かいの壁）に隠れる窓は数えない: 吉田様邸は、中庭に面した居間の大きな窓を数えて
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

export function exteriorShots(meta: BuildingMeta, site: SiteInfo, roof: RoofInfo, aspect = 16 / 9, northAngleDeg = 0, wins: FacadeWindow[] = []): Shot[] {
  const b = meta.bbox;
  const topY = Math.max(roof.maxY, meta.topY) + 0.2;
  const pts: THREE.Vector3[] = [];
  for (const x of [b.min.x - 0.6, b.max.x + 0.6])
    for (const z of [b.min.z - 0.6, b.max.z + 0.6]) for (const y of [0, topY]) pts.push(new THREE.Vector3(x, y, z));
  // 地下階のある建物: 低い側から見える地下の足もと（ガレージの床）まで画面に入れる
  if (meta.basement) for (const p of pts.slice()) if (p.y === 0) pts.push(p.clone().setY(meta.basement.floorMm / 1000));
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
  // （林様邸: 庭側のカットが塀の角の外からで、1 階と庭が塀に隠れていた。大崎様邸: 北の塀の 1m 外で、画面いっぱいが塀）。
  // 向きを少し振り（15° 刻みで ±45° まで）、建物へ寄って（0.5m 刻み）、足もとまで見える所を探す。寄ったぶんは画角を広げる（62° まで）。
  // すぐ手前に庭木が来る位置も避ける（木が画面の 1/3 を覆って、建物が隠れていた）
  const fences = site.fences ?? [];
  const nearTrees = site.trees ?? [];
  const yAxis = new THREE.Vector3(0, 1, 0);
  const half = new THREE.Vector3((b.max.x - b.min.x) / 2, 0, (b.max.z - b.min.z) / 2);
  const maxFov = portrait ? 70 : 62;
  const fovMargin = portrait ? 1.06 : 1.14;
  const place = (fromDir0: THREE.Vector3, margin: number, marginV: number) => {
    const at = (fd: THREE.Vector3, ey: number) => {
      const dir = fd.clone().negate().normalize();
      return { fd, dir, dist: fitDistance(pts, center, dir, ey, vfov, aspect, margin, true, marginV) };
    };
    const base = at(fromDir0, eye);
    let best = { ...base, d: base.dist, eye, score: -Infinity };
    if (!fences.length && !nearTrees.length) return best;
    for (const k of [0, 1, -1, 2, -2, 3, -3]) {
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
        if (score > best.score + 1e-6) best = { ...c, d, eye, score };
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
        if (score > best.score + 1e-6) best = { ...c, d: c.dist, eye: ey, score };
        if (clear > 0.95) break;
      }
    }
    return best;
  };
  const mk = (id: string, title: string, caption: string, fromDir0: THREE.Vector3, tod: Shot['timeOfDay'] = 'day', sideSign = -1): Shot => {
    // 余白: 横は建物の幅の 2 割（御社スタッフの外観パースは、家が画面の幅の 7〜8 割を占める。以前は 3 割で、
    // さらに建物の中心を見たままだったので、家が画面の 4 割ほどにしか写らなかった）。縦は 3 割のまま（空と地面を残す）
    const margin = portrait ? 1.08 : 1.2;
    const marginV = portrait ? 1.08 : 1.3;
    const placed = place(fromDir0, margin, marginV);
    const fromDir = placed.fd;
    const dir = placed.dir; // 建物の中心へ向かう方向（カメラの位置を決める）
    const dist = placed.d;
    // 傾斜地: 目の高さは、カメラの立つ地面（道路・庭）から 1.5 m（道路から見上げる・庭から見下ろす）
    const pos0 = center.clone().addScaledVector(dir, -dist);
    const ey = placed.eye + (site.groundAt ? site.groundAt(pos0.x, pos0.z) : 0);
    const pos = pos0.setY(ey);
    // 寄ったときは、建物が収まる画角へ広げる（余白は少し詰める）
    const fov = dist < placed.dist - 0.01 ? Math.min(maxFov, Math.max(vfov, fitFov(pts, pos, dir, aspect, fovMargin, true))) : vfov;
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
    const midTan = Number.isFinite(lo) ? (lo + hi) / 2 : (topY * 0.4 - ey) / dist;
    const target = pos.clone().addScaledVector(fwd, dist).setY(ey + midTan * dist);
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
    return { id, kind: 'exterior', title, caption, view: { pos, target, fov, architectural: true }, sunDir: sunForView(pos, target, sunSide, elev, side), timeOfDay: tod };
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
    // 道路側の正面: 御社の外観パースは道路から玄関のある面を正面寄りに撮る（堀様邸: 道路に面した細い面と R 壁の玄関）。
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
  shots.push(mk('ext-front', '外観パース（道路側）', '道路から見た正面の外観。玄関まわりのデザインと全体のバランスをご確認いただけます。', frontDir));
  const otherDir = road.clone().multiplyScalar(Math.cos(0.7)).addScaledVector(along, -entSide * Math.sin(0.7)).normalize();
  shots.push(mk('ext-front2', '外観パース（別アングル）', '反対側の角から見た外観。建物の奥行きと屋根の形がよくわかります。', otherDir, 'day', 1));
  // 庭側（道路の反対 or 最も窓の多い面）
  const gardenDir = gardenPick ?? road.clone().negate().multiplyScalar(Math.cos(0.45)).addScaledVector(along, Math.sin(0.45)).normalize();
  shots.push(mk('ext-garden', '外観パース（庭側）', '庭側からの外観。大きな窓からの明るさと、庭とのつながりをイメージしてください。', gardenDir));
  // 見上げ（御社の提案セットにある、道路際から低い目線で壁と空を見上げるカット）
  {
    const dir = frontDir.clone().negate().normalize();
    const lowEye = 0.6;
    const dist = fitDistance(pts, center, dir, lowEye, 48, aspect, 1.15) * 1.05;
    const pos = center.clone().addScaledVector(dir, -dist).setY(lowEye);
    const target = center.clone().setY(topY * 0.62);
    shots.push({ id: 'ext-low', kind: 'exterior', title: '外観パース（見上げ）', caption: '道路際から見上げた外観。塗り壁の面と空の広がり、軒の薄さが際立ちます。', view: { pos, target, fov: 48, architectural: false }, sunDir: sunForView(pos, target, -1, 42, 60), timeOfDay: 'day' });
  }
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
  // 3D 間取り図（階ごと）: 海外の 3D フロアプランの見せ方。真上に近い角度・狭い画角（遠近の歪みが少なく図面のように読める）で、
  // 建物の向きは壁に揃える（道路側に最も近い軸から見る）。周りは消して無地の台の上に置く（Viewer.setPlanLook）
  const axis = (() => {
    const f = frontDir.clone().setY(0).normalize();
    const cands = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)];
    return cands.reduce((a, b) => (b.dot(f) > a.dot(f) ? b : a));
  })();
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
  const stair = (planned.find((p) => p.level === model.floors[0]?.level) ?? planned[0])?.stair ?? model.floors[0]?.stairs.find((s) => s.goesUp) ?? model.floors.flatMap((f) => f.stairs)[0];
  // 1 枚目の切断面の法線（取り除く側 = カメラ側）。階段があれば階段の進行方向を含む面
  let n1: THREE.Vector3;
  let through: THREE.Vector3;
  let quarter = 0;
  if (stair) {
    const F = stairFrame(stair);
    n1 = new THREE.Vector3(F.r.x, 0, F.r.y).normalize();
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
  const shots: Shot[] = [];
  shots.push(
    mk(
      'section-1',
      stair ? '断面パース（階段まわり）' : '断面パース',
      '建物を縦に切った断面。各階の天井の高さ、階段や吹抜のつながり、窓の高さの関係が一目でわかります。',
      n1,
      through,
    ),
  );
  const n2 = new THREE.Vector3(-n1.z, 0, n1.x);
  if (n2.dot(road) < -0.05) n2.negate();
  shots.push(mk('section-2', '断面パース（直交方向）', '反対の向きに切った断面。LDK の奥行きと天井高、上下階の関係をご確認いただけます。', n2, c));
  return shots;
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

/** 原点から方向へのレイの到達距離（障害物がなければ far） */
export type RayFn = (origin: THREE.Vector3, dir: THREE.Vector3, far: number) => number;

export function interiorShots(model: BuildingModel, meta: BuildingMeta, occupancy: Map<string, Footprint[]>, aspect = 16 / 9, ray?: RayFn): Shot[] {
  // 中庭の真上の「部屋ではない区画」は部屋に数えない（空中に視点を置いた内観パースを作らない。core/courtyard.ts）
  model = openCourtyards(model);
  const shots: Shot[] = [];
  const priority = ['ldk', 'living', 'dining', 'kitchen', 'japanese', 'bedroom', 'kids', 'study', 'entrance', 'bath', 'washroom'];
  const rooms = meta.rooms
    .filter((r) => isHabitable(r.room.type) || r.room.type === 'entrance' || r.room.type === 'bath')
    .sort((a, b) => priority.indexOf(a.room.type) - priority.indexOf(b.room.type) || b.room.area - a.room.area);
  // 個室（寝室・子供室）のカットは、いちばん広い 1 室だけ。御社の内観パースの組は LDK・吹抜・キッチン・書斎・ホールが中心で、
  // 小さな洋室を何枚も並べても見せ場にならない（ベッドと壁だけのカットが続いていた）
  let privateShots = 0;
  for (const ri of rooms) {
    const room = ri.room;
    if ((room.type === 'bedroom' || room.type === 'kids') && privateShots >= 1) continue;
    const inner = largestInnerRect(room.polygon, 5);
    if (!inner) continue;
    const R = { minX: inner.minX * MM, maxX: inner.maxX * MM, minZ: inner.minY * MM, maxZ: inner.maxY * MM };
    const W = R.maxX - R.minX;
    const D = R.maxZ - R.minZ;
    if (W < 1.2 || D < 1.2) continue;
    // 狭い部屋（収納・書斎コーナーなど）はパース向きでない
    if (room.area < 5 && room.type !== 'entrance') continue;
    const y0 = ri.floorY;
    const eyeH = room.type === 'japanese' ? 1.15 : room.type === 'bath' ? 1.3 : 1.35;
    const occ = occupancy.get(room.id) ?? [];
    const wins = windowsOf(model, ri.floor.level, room, y0);
    const center = new THREE.Vector3((R.minX + R.maxX) / 2, y0 + 1.1, (R.minZ + R.maxZ) / 2);
    // この部屋の上の吹抜（上の階の void の区画で、重心がこの部屋の上にあるもの）
    const voidsAbove = meta.rooms
      .filter((v) => v.room.type === 'void' && v.floor.level === ri.floor.level + 1 && v.poly.length >= 3)
      .filter((v) => {
        const cx = v.poly.reduce((a, q) => a + q.x, 0) / v.poly.length;
        const cz = v.poly.reduce((a, q) => a + q.y, 0) / v.poly.length;
        return pointInPolygon({ x: cx / MM, y: cz / MM }, room.polygon);
      })
      .map((v) => v.poly);
    let best: { score: number; pos: THREE.Vector3; target: THREE.Vector3; mean: number } | null = null;
    // 小さな個室（寝室・子供室・和室・書斎）は建築写真の作法どおり、入口か部屋の隅に立って対角を広角で撮る。
    // 以前は部屋の中の格子点（ベッドから 30cm 離れた所）から選んでいて、ベッドと壁しか写らないカットが多かった
    const smallRoom = ['bedroom', 'kids', 'japanese', 'study'].includes(room.type) && room.area < 16;
    // 建築写真の広角より気持ち広め（16:9 で水平約 86°、20mm 相当）。小さな個室はさらに広角（16mm 相当）
    const vfov = smallRoom ? (aspect > 1.4 ? 66 : 74) : aspect > 1.4 ? 56 : 64;
    const halfH = Math.atan(Math.tan((vfov * Math.PI) / 360) * aspect);
    // 候補位置: 部屋内の格子点（家具・扉の近くは除外）
    const cands: THREE.Vector3[] = [];
    const step = Math.max(0.4, Math.min(W, D) / 6);
    const ins = Math.min(0.4, Math.min(W, D) * 0.18);
    for (let x = R.minX + ins; x <= R.maxX - ins + 1e-6; x += step)
      for (let z = R.minZ + ins; z <= R.maxZ - ins + 1e-6; z += step) {
        const pos = new THREE.Vector3(x, y0 + eyeH, z);
        if (occ.some((o) => o.maxY > 0.5 && x > o.minX - 0.3 && x < o.maxX + 0.3 && z > o.minZ - 0.3 && z < o.maxZ + 0.3)) continue;
        // 背の高い物（レンジフード・カップボード・トール収納）のすぐそばには立たない（頭上に大きな箱がかぶる構図を避ける）
        if (occ.some((o) => o.maxY > 1.4 && x > o.minX - 0.9 && x < o.maxX + 0.9 && z > o.minZ - 0.9 && z < o.maxZ + 0.9)) continue;
        if (meta.doorLeaves.some((d) => Math.abs(d.a.y - y0) < 0.5 && distToSeg2(pos, d.a, d.b) < 0.7)) continue;
        cands.push(pos);
      }
    if (smallRoom) {
      // 部屋の 4 隅（壁から 30cm）と、入口の内側（扉の脇 50cm）。背の高い家具のすぐそばだけ避ける
      const c2: THREE.Vector3[] = [];
      for (const [x, z] of [
        [R.minX + 0.3, R.minZ + 0.3],
        [R.maxX - 0.3, R.minZ + 0.3],
        [R.minX + 0.3, R.maxZ - 0.3],
        [R.maxX - 0.3, R.maxZ - 0.3],
      ])
        c2.push(new THREE.Vector3(x, y0 + eyeH, z));
      for (const d of meta.doorLeaves) {
        if (Math.abs(d.a.y - y0) > 0.5) continue;
        const mid = d.a.clone().add(d.b).multiplyScalar(0.5);
        const toC = center.clone().sub(mid).setY(0);
        if (toC.length() > Math.hypot(W, D) * 0.75) continue;
        if (mid.x < R.minX - 0.6 || mid.x > R.maxX + 0.6 || mid.z < R.minZ - 0.6 || mid.z > R.maxZ + 0.6) continue;
        c2.push(mid.clone().addScaledVector(toC.normalize(), 0.5).setY(y0 + eyeH));
      }
      for (const p2 of c2) {
        if (occ.some((o) => o.maxY > 1.4 && p2.x > o.minX - 0.3 && p2.x < o.maxX + 0.3 && p2.z > o.minZ - 0.3 && p2.z < o.maxZ + 0.3)) continue;
        if (p2.x < R.minX || p2.x > R.maxX || p2.z < R.minZ || p2.z > R.maxZ) continue;
        cands.push(p2);
      }
    }
    const diag = Math.hypot(W, D);
    // 構図の採点を調べるためのデバッグ出力（裏の Chrome から globalThis.__shotDebugOn = true にすると集める）
    const dbgOn = !!(globalThis as unknown as { __shotDebugOn?: boolean }).__shotDebugOn;
    const dbg: Record<string, unknown>[] = [];
    for (const pos of cands) {
      for (let k = 0; k < 16; k++) {
        const yaw = (k / 16) * Math.PI * 2;
        const dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
        let score: number;
        let meanDist = Infinity;
        const parts: Record<string, number> = {};
        if (ray) {
          // 視野内のレイで開放感・近接障害物・外の眺め（窓）を評価
          let sum = 0;
          let minC = Infinity;
          let outside = 0;
          let centerOut = false;
          // 画面の端（左右それぞれ）のレイが当たった距離（すぐ横の壁や階段の側面で埋まっていないか）
          const edgeL: number[] = [];
          const edgeR: number[] = [];
          const N = 13;
          for (let r = 0; r < N; r++) {
            const a = -halfH * 0.95 + (2 * halfH * 0.95 * r) / (N - 1);
            const d = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a);
            for (const dy of [0, -0.45]) {
              const o = pos.clone();
              o.y += dy;
              const dist = ray(o, d, 9);
              sum += Math.min(dist, diag);
              if (Math.abs(a) < halfH * 0.45) minC = Math.min(minC, dist);
              if (dist > diag + 0.8 && dy === 0) outside++;
              if (dist > diag + 0.8 && dy === 0 && Math.abs(a) < halfH * 0.2) centerOut = true;
              if (dy === 0 && Math.abs(a) > halfH * 0.5) (a < 0 ? edgeL : edgeR).push(dist);
            }
          }
          const mean = sum / (N * 2);
          meanDist = mean;
          const cornerBonus = Math.min(Math.abs(pos.x - center.x) / (W / 2), 1) * Math.min(Math.abs(pos.z - center.z) / (D / 2), 1);
          // 窓は視野の端に入るのが良い（正面に窓だけが見える逆光の構図は避ける）
          score = mean * 1.4 + Math.min(outside, 3) * 0.3 + cornerBonus * 1.5 - (minC < 1.6 ? (1.6 - minC) * 6 : 0) - (centerOut ? 2.5 : 0);
          // 視野の 6 割以上が窓の外へ抜ける構図（窓の前に立って外だけを写す）は、内観パースにならない
          if (outside >= Math.ceil(N * 0.6)) score -= 6;
          // 画面の片側 1/3 が、すぐ横の壁や階段の側面で塗りつぶされる構図は避ける（LDK の左 1/3 が白い壁だけだった）。
          // 「近い」は部屋の奥行きに対して（見通しの平均の 4 割以内）。小さな個室は隅から撮るので片側の壁が近いのは当然
          const nearThr = Math.min(2.9, mean * 0.45);
          const nearL = edgeL.filter((d) => d < nearThr).length;
          const nearR = edgeR.filter((d) => d < nearThr).length;
          if (!smallRoom) score -= (Math.max(nearL, nearR) >= 2 ? 2.0 : 0) + (nearL >= 2 && nearR >= 2 ? 1.0 : 0);
          // 部屋の中心方向を向いているほど良い
          const toC = center.clone().sub(pos).setY(0);
          if (toC.lengthSq() > 0.01) score += toC.normalize().dot(dir) * 2.0;
          // 窓が画面に入る構図を優先（寝室がベッドと扉だけの絵になっていた）。正面ど真ん中の逆光は避け、脇〜端に入るのが良い
          let winIn = 0;
          for (const w of wins) {
            const v = w.center.clone().sub(pos).setY(0);
            if (v.lengthSq() < 0.04) continue;
            const ang = Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(dir))));
            if (ang < halfH * 0.95) winIn += ang > halfH * 0.2 ? 1 : 0.4;
          }
          score += Math.min(winIn, 2) * 1.3;
          if (dbgOn) Object.assign(parts, { mean: +mean.toFixed(2), minC: +minC.toFixed(2), outside, centerOut: +centerOut, corner: +cornerBonus.toFixed(2), winIn, nearL, nearR, eL: edgeL.map((d) => +d.toFixed(1)) as unknown as number, eR: edgeR.map((d) => +d.toFixed(1)) as unknown as number });
        } else {
          const toC = center.clone().sub(pos).setY(0);
          score = toC.length() * 1.5 + (toC.lengthSq() > 0.01 ? toC.normalize().dot(dir) * 2 : 0);
          for (const w of wins) {
            const v = w.center.clone().sub(pos).setY(0);
            const ang = Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(dir))));
            if (ang < halfH * 0.95) score += w.weight;
          }
        }
        // 家具が画面の左右の端で切れる構図は避ける（ソファ・テーブルが縁で半分になるカット）。
        // 手前の家具が画面の下端で切れる（カメラの脇にある）のは建築写真として自然なので数えない。
        // キッチンや収納のような長い物、椅子の脚・小物のような小さい物は端で切れても気にならないので軽く見る
        let cut = 0;
        const cutKeys: string[] = [];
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
            if (d < 0.05) {
              behind++;
              continue;
            }
            const dot = (vx * dir.x + vz * dir.z) / d;
            if (dot <= 0) {
              behind++;
              continue;
            }
            const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
            if (ang < halfH) inside++;
            else if (d < diag && d > 1.2) edge++;
          }
          if (inside > 0 && edge > 0 && behind === 0) {
            // キッチン・カップボード・収納の部品（扉・天板・取っ手…）は 1 台で何個も数えてしまうので軽く
            const unit = /cabinet|counter|handle|carcass|stainless|hood|screen|cupboard/.test(o.key ?? '');
            cut += unit ? 0.15 : size > 2.0 || size < 0.6 ? 0.35 : 1;
            if (dbgOn) cutKeys.push(`${o.key ?? '?'}:${inside}/${edge}/${size.toFixed(1)}`);
          }
        }
        score -= Math.min(cut, 3) * 0.9;
        // カメラのすぐ前（1.25m 以内）に家具がある構図は避ける。御社の提案パース（林様・堀様・吉田様の内観）は、家具を中景に置いて
        // 手前に床を見せる引きの構図。以前はソファの背のすぐ後ろに立っていて、画面の下 1/3 がソファで埋まっていた
        let nearFurn = 0;
        if (!smallRoom)
          for (const o of occ) {
            if (o.maxY < 0.35) continue;
            const nx = Math.max(o.minX, Math.min(pos.x, o.maxX));
            const nz = Math.max(o.minZ, Math.min(pos.z, o.maxZ));
            const d = Math.hypot(nx - pos.x, nz - pos.z);
            if (d < 0.05 || d > 1.25) continue;
            if (((nx - pos.x) * dir.x + (nz - pos.z) * dir.z) / d < Math.cos(halfH * 0.9)) continue;
            nearFurn += 1.25 - d;
          }
        score -= Math.min(nearFurn, 1.6) * 1.4;
        if (dbgOn) dbg.push({ score: +score.toFixed(2), x: +pos.x.toFixed(2), z: +pos.z.toFixed(2), yaw: Math.round((yaw * 180) / Math.PI), cut, cutKeys, ...parts });
        if (!best || score > best.score) {
          // 吹抜が見える向きなら視線を上げて、上の空間（2 階のホール・高窓）を画面に入れる（堀様邸の LDK のパース）
          const seesVoid = voidsAbove.some((vp) => {
            const c = vp.reduce((a, q) => a.add(new THREE.Vector3(q.x, 0, q.y)), new THREE.Vector3()).multiplyScalar(1 / vp.length);
            const v = c.sub(pos).setY(0);
            return v.lengthSq() > 0.25 && Math.acos(Math.max(-1, Math.min(1, v.normalize().dot(dir)))) < halfH * 0.85;
          });
          const target = pos.clone().addScaledVector(dir, Math.max(2, diag * 0.7)).setY(y0 + (seesVoid ? 1.75 : 1.15));
          best = { score, pos, target, mean: ray ? meanDist : Infinity };
        }
      }
    }
    if (!best) {
      best = { score: 0, pos: new THREE.Vector3(R.minX + 0.3, y0 + eyeH, R.minZ + 0.3), target: center.clone(), mean: Infinity };
    }
    const g = globalThis as unknown as { __shotDebug?: Record<string, unknown> };
    if (dbgOn) (g.__shotDebug ??= {})[room.name || room.type] = { R, poly: room.polygon, occ: occ.map((o) => [o.minX, o.minZ, o.maxX, o.maxZ, o.maxY, o.key]), walls: model.floors[ri.floor.level]?.walls?.map((w) => [w.a.x, w.a.y, w.b.x, w.b.y]), top: dbg.sort((a, b) => (b.score as number) - (a.score as number)).slice(0, 8) };
    // どこを向いても壁がすぐ目の前（狭い玄関・土間など）になる部屋は、パースとして成立しないので外す。
    // 玄関は廊下状の土間・SIC だと見せ場にならないので、ゆとりのある玄関ホールだけ
    if (best.mean < (room.type === 'entrance' ? 2.4 : 1.7)) continue;
    const label = room.name || ROOM_TYPE_LABEL[room.type];
    void best;
    const tatami = room.labeledTatami ?? room.area / 1.62;
    const facing = wins.length ? `窓からたっぷりと光が入る` : '落ち着いた';
    const caption =
      room.type === 'ldk' || room.type === 'living'
        ? `${tatami.toFixed(1)}帖の${label}。${facing}家族が集まる空間です。`
        : room.type === 'japanese'
          ? `${tatami.toFixed(1)}帖の和室。来客時や子どもの遊び場、お昼寝にも使える多目的な空間です。`
          : room.type === 'bath'
            ? 'ゆったりとくつろげる浴室。'
            : room.type === 'entrance'
              ? '家族やお客様を迎える玄関。収納をしっかり確保しています。'
              : `${tatami.toFixed(1)}帖の${label}。${facing}空間です。`;
    if (room.type === 'bedroom' || room.type === 'kids') privateShots++;
    shots.push({
      id: `int-${room.id}`,
      kind: 'interior',
      title: `内観パース（${label}）`,
      caption,
      view: { pos: best.pos, target: best.target, fov: vfov, architectural: true },
      sunDir: null,
      roomId: room.id,
      level: ri.floor.level,
    });
  }
  shots.push(...extraInteriorShots(model, meta, occupancy, aspect, ray));
  // 内観の光: 部屋の窓から日が斜めに差し込む向きを選ぶ（写真家が時間を選ぶのと同じ）
  for (const sh of shots) {
    if (sh.kind !== 'interior' || sh.sunDir || !sh.roomId) continue;
    const ri = meta.rooms.find((r) => r.room.id === sh.roomId);
    if (!ri) continue;
    const wins = windowsOf(model, ri.floor.level, ri.room, ri.floorY);
    // 吹抜の下の部屋は、上の階の窓（ハイサイド）からも日が入る
    for (const v of meta.rooms) {
      if (v.room.type !== 'void' || v.floor.level !== ri.floor.level + 1 || !pointInPolygon({ x: v.center.x, y: v.center.z }, ri.poly)) continue;
      wins.push(...windowsOf(model, v.floor.level, v.room, v.floorY));
    }
    sh.sunDir = sunForInterior(sh.view.pos, sh.view.target, wins, model.northAngleDeg ?? 0);
  }
  return shots;
}

/**
 * 御社の提案セット（服部様・林様・池本様の最終パース）から学んだ追加のカット:
 *  - 中庭を望む: 中庭に面した一番大きな部屋から、中庭の窓を正面に
 *  - ホール・廊下: 長い廊下の端から奥へ（突き当たりの窓・中庭の緑を見せる）
 *  - キッチンから: LDK をキッチン側からダイニング・リビングへ（料理をしながら見える景色）
 */
function extraInteriorShots(model: BuildingModel, meta: BuildingMeta, occupancy: Map<string, Footprint[]>, aspect: number, ray?: RayFn): Shot[] {
  const out: Shot[] = [];
  const vfov = aspect > 1.4 ? 56 : 64;
  const eyeH = 1.35;
  const distToPoly = (p: THREE.Vector3, poly: THREE.Vector2[]) => {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      best = Math.min(best, distToSeg2(p, new THREE.Vector3(a.x, 0, a.y), new THREE.Vector3(b.x, 0, b.y)));
    }
    return best;
  };
  const inPoly = (x: number, z: number, poly: THREE.Vector2[]) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  };
  const clear = (pos: THREE.Vector3, dir: THREE.Vector3) => (ray ? ray(pos, dir, 9) : 9);
  // ---- 中庭を望む ----
  // 中庭: 1 階の空に開いた区画（2 階の void は室内の吹抜なので含めない）
  const courts = meta.rooms.filter((r) => (r.room.type === 'void' && r.floor.level === 1) || /中庭|坪庭|パティオ|ライトコート|ドッグラン/.test(r.room.name));
  for (const ct of courts) {
    const cands = meta.rooms
      .filter((r) => r !== ct && r.floor.level === ct.floor.level && isHabitable(r.room.type) && r.room.area >= 6)
      .sort((a, b) => b.room.area - a.room.area);
    let made = false;
    for (const ri of cands) {
      if (made) break;
      const wins = windowsOf(model, ri.floor.level, ri.room, ri.floorY).filter((w) => distToPoly(w.center, ct.poly) < 0.7);
      if (!wins.length) continue;
      // 掃き出し（腰高 0.6m 未満）を優先し、その中で大きい窓。高窓しか無ければ高窓
      const w = wins.sort((a, b) => (a.sill < 0.6 ? 0 : 1) - (b.sill < 0.6 ? 0 : 1) || b.weight - a.weight)[0];
      const inner = largestInnerRect(ri.room.polygon, 5);
      if (!inner) continue;
      const R = { minX: inner.minX * MM, maxX: inner.maxX * MM, minZ: inner.minY * MM, maxZ: inner.maxY * MM };
      // 窓の壁の法線に沿って部屋の奥へ下がる（L 字の部屋で中心へ向かうと窓を横から見てしまう）
      const away = w.inward.clone();
      const occ = occupancy.get(ri.room.id) ?? [];
      // 窓から部屋の奥へ下がる（家具に当たらない、部屋の内側にある位置）
      let pos: THREE.Vector3 | null = null;
      for (let d = Math.min(4.2, Math.hypot(R.maxX - R.minX, R.maxZ - R.minZ) * 0.75); d >= 1.6; d -= 0.3) {
        const p = w.center.clone().setY(0).addScaledVector(away, d);
        p.y = ri.floorY + eyeH;
        if (!inPoly(p.x, p.z, ri.poly)) continue;
        // 部屋の多角形が中庭を囲んでいる（穴になっている）ことがあるので、中庭や他の部屋の中は除く
        if (courts.some((c) => inPoly(p.x, p.z, c.poly))) continue;
        if (meta.rooms.some((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area && inPoly(p.x, p.z, o.poly))) continue;
        if (occ.some((o) => o.maxY > 0.5 && p.x > o.minX - 0.3 && p.x < o.maxX + 0.3 && p.z > o.minZ - 0.3 && p.z < o.maxZ + 0.3)) continue;
        pos = p;
        break;
      }
      if (!pos) continue;
      const target = w.center.clone().setY(ri.floorY + 1.25);
      const dir = target.clone().sub(pos).setY(0).normalize();
      if (clear(pos, dir) < 1.5) continue;
      out.push({
        id: `int-court-${ct.room.id}`,
        kind: 'interior',
        title: `内観パース（${ri.room.name || ROOM_TYPE_LABEL[ri.room.type]}から${ct.room.name || '中庭'}）`,
        caption: `${ri.room.name || ROOM_TYPE_LABEL[ri.room.type]}から${ct.room.name || '中庭'}を望む。窓いっぱいの緑と空が、室内の静けさを引き立てます。`,
        view: { pos, target, fov: vfov, architectural: true },
        sunDir: null,
        roomId: ri.room.id,
        level: ri.floor.level,
      });
      made = true;
    }
  }
  // ---- ホール・廊下 ----
  // 吹抜を囲む L 字・ロの字のホールは「一番大きな内接長方形」が吹抜の上に来てしまうので、
  // ホールの床の上（吹抜・中庭・他室を除く）を 30cm 刻みで歩き、一番奥まで見通せる端と向きを選ぶ
  const holes = meta.rooms.filter((r) => r.room.type === 'void' || /中庭|坪庭|パティオ|ライトコート|ドッグラン/.test(r.room.name));
  for (const ri of meta.rooms.filter((r) => r.room.type === 'hall')) {
    if (ri.room.area < 3.2) continue;
    let bb = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const p of ri.poly) bb = { minX: Math.min(bb.minX, p.x), maxX: Math.max(bb.maxX, p.x), minZ: Math.min(bb.minZ, p.y), maxZ: Math.max(bb.maxZ, p.y) };
    if (bb.maxX - bb.minX < 3.0 && bb.maxZ - bb.minZ < 3.0) continue;
    const others = meta.rooms.filter((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area);
    const dirs = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)];
    let best: { pos: THREE.Vector3; dir: THREE.Vector3; see: number; score: number; voidNear: number } | null = null;
    for (let x = bb.minX + 0.45; x <= bb.maxX - 0.45; x += 0.3) {
      for (let z = bb.minZ + 0.45; z <= bb.maxZ - 0.45; z += 0.3) {
        if (!inPoly(x, z, ri.poly)) continue;
        const pos = new THREE.Vector3(x, ri.floorY + eyeH, z);
        if (distToPoly(pos, ri.poly) < 0.42) continue;
        if (holes.some((h) => h.floor.level === ri.floor.level && inPoly(x, z, h.poly))) continue;
        if (others.some((o) => inPoly(x, z, o.poly))) continue;
        for (const dir of dirs) {
          const see = clear(pos, dir);
          // 3.6m 先まで見通せない廊下は見せ場にならない
          if (see < 3.6) continue;
          // 見る先の 2.4m は自分の床（吹抜の上を見渡すのではなく、廊下を歩く向き）
          let walk = true;
          for (let d = 0.6; d <= 2.4 && walk; d += 0.6) {
            const q = pos.clone().addScaledVector(dir, d);
            if (!inPoly(q.x, q.z, ri.poly) || holes.some((h) => h.floor.level === ri.floor.level && inPoly(q.x, q.z, h.poly))) walk = false;
          }
          if (!walk) continue;
          // 幅 90cm の廊下の真ん中からだと両脇の壁が画面の大半を占め、壁の中に立っているような絵になる。
          // 両脇あわせて 1.5m 以上ひらけている（広いホール・吹抜や階段に面した廊下）所だけを撮る
          const side = new THREE.Vector3(-dir.z, 0, dir.x);
          const l = clear(pos, side);
          const r = clear(pos, side.clone().negate());
          if (Math.min(l, r) < 0.4 || l + r < 1.5) continue;
          // 画角の内側（斜め 25°・45°）もすぐ壁だと、画面の半分が壁の絵になる
          const diag = [25, -25, 45, -45].map((deg) => {
            const a = (deg * Math.PI) / 180;
            return clear(pos, new THREE.Vector3(dir.x * Math.cos(a) - dir.z * Math.sin(a), 0, dir.x * Math.sin(a) + dir.z * Math.cos(a)));
          });
          if (Math.min(diag[0], diag[1]) < 1.6 || Math.min(diag[2], diag[3]) < 0.8) continue;
          const back = clear(pos, dir.clone().negate());
          // 吹抜に面した所（手すり越しに下階と高窓が見える）を優先する。御社の提案パースの 2 階ホールは、吹抜を見下ろす構図
          // （以前は戸の並ぶ廊下の方が長く見通せるので、そちらを選んでいた）
          let voidNear = 0;
          let winSeen = 0;
          for (const hl of holes) {
            if (hl.floor.level !== ri.floor.level || hl.room.type !== 'void') continue;
            const dv = distToPoly(pos, hl.poly);
            if (dv > 2.4) continue;
            // 吹抜が視野の中（前方〜斜め前）にある
            const c = new THREE.Vector3(hl.poly.reduce((a, q) => a + q.x, 0) / hl.poly.length, 0, hl.poly.reduce((a, q) => a + q.y, 0) / hl.poly.length);
            const v = c.sub(pos).setY(0);
            if (v.lengthSq() > 0.01 && v.normalize().dot(dir) > 0.2) voidNear = Math.max(voidNear, 1 - dv / 2.4);
            for (const w of windowsOf(model, hl.floor.level, hl.room, hl.floorY)) {
              const wv = w.center.clone().sub(pos).setY(0);
              if (wv.lengthSq() > 0.04 && wv.normalize().dot(dir) > 0.55) winSeen = 1;
            }
          }
          // 廊下の端に立って奥を見る（背中側はすぐ壁）が廊下らしい
          const score = see + (back < 0.9 ? 0.6 : 0) - back * 0.15 + voidNear * 4 + winSeen * 1.5;
          if (!best || score > best.score) best = { pos, dir, see, score, voidNear };
        }
      }
    }
    // 吹抜を見下ろす（御社の提案パースの 2 階ホール: 手すりの内側に立ち、吹抜の向こうの壁と高窓、下の階を見渡す）。
    // 手すりから 0.5〜1.3m 下がった所で、吹抜の中心の方を向き、3m 以上ひらけている向きを採る
    let over: { pos: THREE.Vector3; dir: THREE.Vector3; score: number } | null = null;
    const rotY = (v: THREE.Vector3, deg: number) => {
      const a = (deg * Math.PI) / 180;
      return new THREE.Vector3(v.x * Math.cos(a) - v.z * Math.sin(a), 0, v.x * Math.sin(a) + v.z * Math.cos(a));
    };
    for (const hl of holes) {
      if (hl.floor.level !== ri.floor.level || hl.room.type !== 'void' || hl.poly.length < 3) continue;
      const vc = new THREE.Vector3(hl.poly.reduce((a, q) => a + q.x, 0) / hl.poly.length, 0, hl.poly.reduce((a, q) => a + q.y, 0) / hl.poly.length);
      const vWins = windowsOf(model, hl.floor.level, hl.room, hl.floorY);
      for (let x = bb.minX + 0.3; x <= bb.maxX - 0.3; x += 0.3) {
        for (let z = bb.minZ + 0.3; z <= bb.maxZ - 0.3; z += 0.3) {
          if (!inPoly(x, z, ri.poly)) continue;
          const pos = new THREE.Vector3(x, ri.floorY + 1.5, z);
          const dv = distToPoly(pos, hl.poly);
          if (dv < 0.5 || dv > 1.3) continue;
          if (holes.some((h) => h.floor.level === ri.floor.level && inPoly(x, z, h.poly))) continue;
          if (others.some((o) => inPoly(x, z, o.poly))) continue;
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
            const score = sum + winSeen * 4 - Math.abs(deg) * 0.05;
            if (!over || score > over.score) over = { pos, dir, score };
          }
        }
      }
    }
    if (over) {
      out.push({
        id: `int-hall-${ri.room.id}`,
        kind: 'interior',
        title: `内観パース（${ri.room.name || 'ホール'}）`,
        caption: `${ri.room.name || 'ホール'}から吹抜を見下ろす。上下の階の気配と光がつながる、家の中心です。`,
        // 手すり越しに下の階が見えるよう、少し見下ろす
        view: { pos: over.pos, target: over.pos.clone().addScaledVector(over.dir, 4).setY(ri.floorY + 1.0), fov: vfov, architectural: true },
        sunDir: null,
        roomId: ri.room.id,
        level: ri.floor.level,
      });
      continue;
    }
    if (!best) continue;
    const byVoid = best.voidNear > 0.2;
    const target = best.pos.clone().addScaledVector(best.dir, Math.max(3, best.see * 0.8)).setY(ri.floorY + 1.2);
    out.push({
      id: `int-hall-${ri.room.id}`,
      kind: 'interior',
      title: `内観パース（${ri.room.name || 'ホール'}）`,
      caption: byVoid
        ? `${ri.room.name || 'ホール'}から吹抜を見下ろす。上下の階の気配と光がつながる、家の中心です。`
        : `${ri.room.name || 'ホール'}の奥行き。突き当たりの光に向かって歩く、家の中の小さな道です。`,
      view: { pos: best.pos, target, fov: vfov, architectural: true },
      sunDir: null,
      roomId: ri.room.id,
      level: ri.floor.level,
    });
  }
  // ---- キッチンから（LDK） ----
  for (const ri of meta.rooms.filter((r) => (r.room.type === 'ldk' || r.room.type === 'kitchen') && r.room.area >= 16)) {
    const occ = occupancy.get(ri.room.id) ?? [];
    // 御社の提案パース（堀様・吉田様・林様）: キッチンの中に立ち、手前に天板（シンク・IH）を入れて、ダイニング・リビングと窓の外を見渡す。
    // 対面のキッチン（アイランド・ペニンシュラ）があれば、まずこの構図にする
    // 見る先: ダイニング・リビングの家具の重心（L 字の LDK では部屋の中心が何も無い所になる）
    const livingFp = occ.filter((o) => o.maxY >= 0.3 && o.maxY <= 1.05 && !/counter|cabinet|stainless|carcass|handle|fridge|hood|cupboard|screen/.test(o.key ?? ''));
    const focus = livingFp.length
      ? new THREE.Vector3(livingFp.reduce((a, o) => a + (o.minX + o.maxX) / 2, 0) / livingFp.length, ri.center.y, livingFp.reduce((a, o) => a + (o.minZ + o.maxZ) / 2, 0) / livingFp.length)
      : ri.center.clone();
    const behind = kitchenInsideView({ poly: ri.poly, center: focus, floorY: ri.floorY }, occ, aspect, vfov, clear, inPoly, windowsOf(model, ri.floor.level, ri.room, ri.floorY));
    if (behind) {
      out.push({
        id: `int-kitchen-${ri.room.id}`,
        kind: 'interior',
        title: '内観パース（キッチンから）',
        caption: 'キッチンに立ったときの景色。料理をしながら家族と会話し、ダイニングとリビングを見渡せます。',
        view: { pos: behind.pos, target: behind.target, fov: vfov, architectural: true },
        sunDir: null,
        roomId: ri.room.id,
        level: ri.floor.level,
      });
      continue;
    }
    // 背の高い物（レンジフード・カップボード）がキッチンの目印
    const tall = occ.filter((o) => o.maxY > 1.4);
    if (!tall.length) continue;
    const kb = tall.reduce((b, o) => ({ minX: Math.min(b.minX, o.minX), maxX: Math.max(b.maxX, o.maxX), minZ: Math.min(b.minZ, o.minZ), maxZ: Math.max(b.maxZ, o.maxZ) }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
    const kc = new THREE.Vector3((kb.minX + kb.maxX) / 2, 0, (kb.minZ + kb.maxZ) / 2);
    // キッチンの前（部屋側）に立ち、見る先（rc）の方を見る。見る先は、まずダイニング・リビングの家具の重心、
    // それで構図が作れなければ部屋の中心（家具の重心がキッチンのすぐ前に来る間取りで、このカットが出なくなっていた）
    const frontView = (rc: THREE.Vector3): { pos: THREE.Vector3; dir: THREE.Vector3 } | null => {
      const toRoom = rc.clone().sub(kc).setY(0);
      if (toRoom.length() < 2.5) return null;
      toRoom.normalize();
      let pos: THREE.Vector3 | null = null;
      for (let d = 1.2; d <= 2.4; d += 0.3) {
        const p = kc.clone().addScaledVector(toRoom, Math.max(kb.maxX - kb.minX, kb.maxZ - kb.minZ) / 2 + d);
        p.y = ri.floorY + eyeH;
        if (!inPoly(p.x, p.z, ri.poly)) continue;
        if (meta.rooms.some((o) => o !== ri && o.floor.level === ri.floor.level && o.room.area < ri.room.area && inPoly(p.x, p.z, o.poly))) continue;
        if (occ.some((o) => o.maxY > 0.5 && p.x > o.minX - 0.25 && p.x < o.maxX + 0.25 && p.z > o.minZ - 0.25 && p.z < o.maxZ + 0.25)) continue;
        pos = p;
        break;
      }
      if (!pos) return null;
      // ダイニング・リビングの方を向くが、正面や画角の内側（斜め 25°）がすぐ壁なら少し振って一番ひらけた向きにする。
      // どの向きも壁が近い（キッチンと居間が壁で仕切られている）なら、このカットは作らない
      const rot = (v: THREE.Vector3, deg: number) => {
        const a = (deg * Math.PI) / 180;
        return new THREE.Vector3(v.x * Math.cos(a) - v.z * Math.sin(a), 0, v.x * Math.sin(a) + v.z * Math.cos(a));
      };
      let look: { dir: THREE.Vector3; score: number } | null = null;
      for (const deg of [0, 15, -15, 30, -30]) {
        const dir = rot(toRoom, deg);
        const c0 = clear(pos, dir);
        // 画角いっぱい（±35°）を 5° 刻みに見渡し、3.5m 以上ひらけている向きが 8 割以上あること
        // （正面だけ抜けていて両脇が壁の板、という絵になっていた）
        let open = 0;
        let sum = 0;
        for (let a = -35; a <= 35; a += 5) {
          const c = clear(pos, rot(dir, a));
          sum += Math.min(c, 9);
          if (c >= 3.5) open++;
        }
        if (c0 < 4.5 || open < 12) continue;
        const score = sum - Math.abs(deg) * 0.3;
        if (!look || score > look.score) look = { dir, score };
      }
      return look ? { pos, dir: look.dir } : null;
    };
    const fv = frontView(focus.clone().setY(0)) ?? frontView(ri.center.clone().setY(0));
    if (!fv) continue;
    const { pos } = fv;
    const look = { dir: fv.dir };
    const target = pos.clone().addScaledVector(look.dir, 4).setY(ri.floorY + 1.15);
    out.push({
      id: `int-kitchen-${ri.room.id}`,
      kind: 'interior',
      title: '内観パース（キッチンから）',
      caption: 'キッチンに立ったときの景色。料理をしながら家族と会話し、ダイニングとリビングを見渡せます。',
      view: { pos, target, fov: vfov, architectural: true },
      sunDir: null,
      roomId: ri.room.id,
      level: ri.floor.level,
    });
  }
  return out;
}

/**
 * 対面キッチンの内側（料理をする人の立ち位置）から、天板越しに部屋を見渡すカメラ。
 * 天板（高さ 0.8〜1.0m・長さ 1.5m 以上）の長辺の外 0.55m に立ち、天板をはさんで向こうが 3m 以上ひらけている向きだけを採る
 * （壁付けのキッチンは、どちらに立っても天板の先が壁なので対象外 = 呼び出し側の従来の構図になる）
 */
function kitchenInsideView(
  ri: { poly: THREE.Vector2[]; center: THREE.Vector3; floorY: number },
  occ: Footprint[],
  aspect: number,
  vfov: number,
  clear: (pos: THREE.Vector3, dir: THREE.Vector3) => number,
  inPoly: (x: number, z: number, poly: THREE.Vector2[]) => boolean,
  wins: WinInfo[],
): { pos: THREE.Vector3; target: THREE.Vector3 } | null {
  const eye = 1.45;
  const halfH = Math.atan(Math.tan((vfov * Math.PI) / 360) * aspect);
  const tops = occ.filter((o) => /counter/.test(o.key ?? '') && o.maxY >= 0.78 && o.maxY <= 1.05 && Math.max(o.maxX - o.minX, o.maxZ - o.minZ) >= 1.5);
  const rot = (v: THREE.Vector3, deg: number) => {
    const a = (deg * Math.PI) / 180;
    return new THREE.Vector3(v.x * Math.cos(a) - v.z * Math.sin(a), 0, v.x * Math.sin(a) + v.z * Math.cos(a));
  };
  let best: { pos: THREE.Vector3; dir: THREE.Vector3; score: number } | null = null;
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
          const dir = rot(across, deg);
          const c0 = clear(pos, dir);
          if (c0 < 3.2) continue;
          let open = 0;
          let sum = 0;
          for (let a = -35; a <= 35; a += 5) {
            const c = clear(pos, rot(dir, a));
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
          const score = sum * 0.5 + facing * 6 + Math.min(winIn, 2) * 1.5 - Math.abs(deg) * 0.04 - Math.abs(f - 0.5) * 2 - (tapMid ? 2.5 : 0);
          if (!best || score > best.score) best = { pos, dir, score };
        }
      }
    }
  }
  if (!best) return null;
  // 天板（シンク・IH）が手前に入るよう、少し見下ろす
  return { pos: best.pos, target: best.pos.clone().addScaledVector(best.dir, 4).setY(ri.floorY + 1.02) };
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
