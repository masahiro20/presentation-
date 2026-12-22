/**
 * パースに立ち上げるとき（内観・外観・断面のカットを決めた直後、撮る前）の点検と自動の直し
 * （docs/specs/auto-repair/spec.md の「3. パースに立ち上げるとき」）。
 *
 * カットの選び方（shots.ts）には手を入れず、決まったカットを 1 枚ずつ点検して「直す・外す」層。
 *   1. 撮る前に、光線で数を出す（inspectShot）: カメラが壁・家具の中／部屋の外・目の前をふさぐ物・画面を占める面の種類・奥行き。
 *   2. 成り立たないカットは、位置を動かす → 向きを変える → 同じ部屋の別の立ち位置に入れ替える、の順に試し、
 *      もう一度同じ点検を通って、前より良くなったときだけ採る。どれも通らなければ外す（枚数が足りなくなるときは外さず、要確認に残す）。
 *   3. 直しはモデルを変えない（カメラだけ）。記録は report.autoFixes（stage: 'perspective'）、直せなかった所は report.repairLeft。
 *      設計士が取り消した直しは、同じモデルでは直し直さない。
 * 撮ったあとの絵で分かるもの（真っ暗・真っ白・ほぼ単色）は inspectShotImage。
 *
 * アプリ・資料の自動作成・体験リンク・撮影ページのどれも、Viewer.shots() の中でここの planShotRepairs / applyShotPatches を通る。
 */
import * as THREE from 'three';
import { REPAIR_MAX_ROUNDS, type RepairLeft, type RepairRecord } from '../core/repair';
import { isRepairDeclined, setRepairLeft } from '../core/repairLog';
import type { AutoFix, BuildingModel } from '../core/types';
import type { BuildingMeta, RoomInfo } from './building';
import { MM } from './building';
import type { Footprint } from './furniture';
import { TriGrid } from './selfCheck';
import type { Shot } from './shots';
import type { CameraView } from './viewer';

// ---------------------------------------------------------------------------
// 点検の相手
// ---------------------------------------------------------------------------

export interface ShotProbe {
  model: BuildingModel;
  meta: BuildingMeta;
  occupancy: Map<string, Footprint[]>;
  /** 建物と屋根（壁・床・天井・ガラス・戸） */
  solid: TriGrid;
  /** 家具・室内の植物（無ければ null） */
  things: TriGrid | null;
  /** 外構の塀・庭の壁（無ければ null）。外観のカットの見通しに使う */
  site: TriGrid | null;
  /** 外構の木（幹と葉。無ければ null）。上の階の下に植わった庭木が床を抜けて部屋の中に出ることがあり、内観のカットの目の前をふさぐ */
  plants: TriGrid | null;
}

/** 画面の 3D から点検の相手を作る（groups は Viewer.groups） */
export function shotProbeOf(state: { model: BuildingModel; meta: BuildingMeta; occupancy: Map<string, Footprint[]> }, groups: { building: THREE.Object3D; roof: THREE.Object3D; furniture?: THREE.Object3D; landscape?: THREE.Object3D }): ShotProbe {
  const meshes = (gs: (THREE.Object3D | undefined)[]) => {
    const out: THREE.Object3D[] = [];
    for (const g of gs) {
      if (!g) continue;
      g.updateWorldMatrix(true, true);
      g.traverse((o) => (o as THREE.Mesh).isMesh && o.visible && out.push(o));
    }
    return out;
  };
  const f = meshes([groups.furniture]);
  const l = meshes([groups.landscape]);
  return {
    model: state.model,
    meta: state.meta,
    occupancy: state.occupancy,
    solid: new TriGrid(meshes([groups.building, groups.roof])),
    things: f.length ? new TriGrid(f) : null,
    site: l.length ? new TriGrid(l, (k) => SITE_BLOCKER.test(k)) : null,
    plants: l.length ? new TriGrid(l, (k) => SITE_PLANT.test(k)) : null,
  };
}

// ---------------------------------------------------------------------------
// 光線
// ---------------------------------------------------------------------------

/**
 * 外観の見通しをふさぐ物: 塀と庭の壁だけ（撮影ページの点検 __auditShots と同じ）。
 * 植栽・生垣・車は外観の添景で、葉の板は透けた所も当たりになるので数えない。視線をふさぐ隣家は、描くときに消しているので数えない
 */
const SITE_BLOCKER = /^l\.(fence|gardenWall)/;
const SITE_PLANT = /^l\.(trunk|leaf)/;
const GLASS = /glass(?!Frosted)/i;
const FLOOR = /^int\.(floor|wetFloor|tatami|entranceFloor|slab|stairs)|^ext\.(terrace|balcony)|^l\.(deck|porch)/;
const CEILING = /^int\.ceiling|^ext\.soffit/;
const WALL = /^(int\.(wall|accent|bathWall|wallTop)|ext\.(wall|accent|wallTop|concrete|foundation))/;

export type HitClass = 'wall' | 'floor' | 'ceiling' | 'thing' | 'outside' | 'other';
interface Hit {
  dist: number;
  cls: HitClass;
}

const SEG = 3;
/** 窓の先がこの距離（m）より近くでふさがっていたら、外が見えているとは数えない */
const BEYOND_GLASS = 1.5;
const tmpO = new THREE.Vector3();
/** 升目の表は光線を囲む四角の升を全部見るので、3 m ずつに区切って当てる（斜めの長い光線が速くなる） */
function firstIn(grid: TriGrid, o: THREE.Vector3, d: THREE.Vector3, far: number, skip?: RegExp): { dist: number; key: string; glassAt: number } | null {
  let glassAt = Infinity;
  for (let t0 = 0; t0 < far; t0 += SEG) {
    tmpO.copy(o).addScaledVector(d, t0);
    for (const h of grid.cast(tmpO, d, Math.min(SEG, far - t0) + 1e-4)) {
      if (skip && skip.test(h.key)) {
        glassAt = Math.min(glassAt, t0 + h.distance);
        continue;
      }
      return { dist: t0 + h.distance, key: h.key, glassAt };
    }
  }
  return glassAt < Infinity ? { dist: Infinity, key: '', glassAt } : null;
}

const classOf = (key: string): HitClass => (FLOOR.test(key) ? 'floor' : CEILING.test(key) ? 'ceiling' : WALL.test(key) ? 'wall' : 'other');

/** カメラから 1 本。ガラスは抜ける（その先に見える物は「外」）。何にも当たらない（空・吹きさらし）も「外」 */
function look(probe: ShotProbe, o: THREE.Vector3, d: THREE.Vector3, far: number): Hit {
  const s = firstIn(probe.solid, o, d, far, GLASS);
  const reach = Math.min(far, s && s.dist < Infinity ? s.dist : far);
  let t = probe.things ? firstIn(probe.things, o, d, reach) : null;
  const pl = probe.plants ? firstIn(probe.plants, o, d, Math.min(reach, t?.dist ?? reach)) : null;
  if (pl && pl.dist < (t?.dist ?? Infinity)) t = pl;
  const glassAt = s?.glassAt ?? Infinity;
  if (t && t.dist < (s?.dist ?? Infinity)) return t.dist > glassAt ? { dist: glassAt, cls: 'outside' } : { dist: t.dist, cls: 'thing' };
  if (!s || s.dist === Infinity) return { dist: glassAt < Infinity ? glassAt : far, cls: 'outside' };
  if (s.dist <= glassAt) return { dist: s.dist, cls: classOf(s.key) };
  // 窓のすぐ先（BEYOND_GLASS 以内）が自分の家の壁（バルコニーの袖壁など）なら、開けた「外」ではなく面として数える
  return s.dist - glassAt < BEYOND_GLASS ? { dist: s.dist, cls: 'other' } : { dist: glassAt, cls: 'outside' };
}

/** 構図の光線の向き（Viewer.applyView と同じ: architectural = 水平の視線＋上下のシフト） */
function frameOf(view: CameraView, aspect: number) {
  const fwd = view.target.clone().sub(view.pos);
  const halfTan = Math.tan((view.fov * Math.PI) / 360);
  let shift = 0;
  if (view.architectural) {
    const horiz = Math.hypot(fwd.x, fwd.z);
    shift = Math.max(-0.9, Math.min(0.9, fwd.y / Math.max(0.001, horiz) / halfTan));
    fwd.y = 0;
  }
  if (fwd.lengthSq() < 1e-9) fwd.set(0, 0, -1);
  fwd.normalize();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0));
  if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd);
  return (u: number, v: number) =>
    fwd
      .clone()
      .addScaledVector(right, u * halfTan * aspect)
      .addScaledVector(up, (v + shift) * halfTan)
      .normalize();
}

// ---------------------------------------------------------------------------
// 点検（撮る前に数で分かるもの）
// ---------------------------------------------------------------------------

export type ShotIssueKind =
  | 'camera-in-wall'
  | 'camera-in-furniture'
  | 'camera-outside-room'
  | 'camera-too-close'
  | 'view-blocked'
  | 'view-one-surface'
  | 'view-no-space'
  | 'section-along-wall'
  | 'exterior-blocked';

export const SHOT_ISSUE_LABEL: Record<ShotIssueKind, string> = {
  'camera-in-wall': 'カメラが壁の中',
  'camera-in-furniture': 'カメラが家具の中',
  'camera-outside-room': 'カメラが部屋の外',
  'camera-too-close': 'カメラが壁・家具にめり込む',
  'view-blocked': '目の前を物がふさぐ',
  'view-one-surface': '画面のほとんどが 1 枚の面',
  'view-no-space': '床も天井も写らず、空間が分からない',
  'section-along-wall': '断面が壁に沿って切れている',
  'exterior-blocked': '建物の手前を塀・庭の壁がふさぐ',
};

/** 点検のしきい値（お客様の図面 11 邸の内観・断面・外観の絵と、数字を見比べて決めた。docs/specs/auto-repair/issues/03-perspective.md） */
export const SHOT_LIMITS = {
  /** これより近い面が画面に入ると、面がカメラを横切って見える（m） */
  tooClose: 0.12,
  /** 「目の前」の距離（m）と、その割合の上限 */
  nearM: 0.55,
  near: 0.3,
  /** 壁の面（壁・戸・枠）または家具が画面を占める割合の上限 */
  oneSurface: 0.85,
  /** 床と天井を合わせた割合の下限（これより少ないと、空間の形が読めない） */
  space: 0.02,
  /** 断面: 切断面に沿って切れる壁の長さ（m）の上限 */
  sectionAlong: 0.9,
  /** 外観: 建物へ向けた光線のうち、塀・庭の壁が先に当たる割合の上限 */
  exteriorBlocked: 0.45,
};

/**
 * 直したあとの構図に求める数字（点検のしきい値より厳しい）。しきい値すれすれの構図へ直しても、見た目はほとんど変わらないため。
 * front = 1.2 m より近い家具・植物が画面を占める割合の上限
 */
export const SHOT_TARGET = { near: 0.12, oneSurface: 0.75, space: 0.06, front: 0.2 };

export interface ShotMetrics {
  rays: number;
  inRoom: boolean;
  inWall: boolean;
  inThing: boolean;
  /** 画面に入るいちばん近い面までの距離（m） */
  minHit: number;
  /** nearM より近い面の割合 */
  near: number;
  /** 1.2 m より近い家具・植物の割合 */
  front: number;
  /** 最初の面までの距離の中央値（m。外は遠いものとして数える） */
  depth: number;
  wall: number;
  floor: number;
  ceiling: number;
  thing: number;
  outside: number;
  other: number;
  /** 断面: 切断面に沿って切れる壁の長さ（m）／外観: ふさがれた割合 */
  along?: number;
  blocked?: number;
}

export interface ShotInspection {
  metrics: ShotMetrics;
  issues: ShotIssueKind[];
  /** 大きいほど良い（直す前と後を比べる物差し） */
  score: number;
}

const NX = 14;
const NY = 8;
const FAR = 14;

function inPoly(x: number, z: number, poly: THREE.Vector2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i].y > z !== poly[j].y > z && x < ((poly[j].x - poly[i].x) * (z - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
  return c;
}
function distToPoly(x: number, z: number, poly: THREE.Vector2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j].x;
    const az = poly[j].y;
    const dx = poly[i].x - ax;
    const dz = poly[i].y - az;
    const L2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** そのカットの部屋（roomId があればそれ、無ければ階とカメラの位置から） */
export function roomOfShot(shot: Shot, meta: BuildingMeta): RoomInfo | null {
  if (shot.roomId) {
    const r = meta.rooms.find((x) => x.room.id === shot.roomId);
    if (r) return r;
  }
  const p = shot.view.pos;
  const on = meta.rooms.filter((r) => (shot.level == null || r.floor.level === shot.level) && r.room.type !== 'void' && p.y > r.floorY && p.y < r.floorY + 2.6);
  return on.find((r) => inPoly(p.x, p.z, r.poly)) ?? null;
}

/** カメラが壁の芯から厚みの中にあるか（戸口・掃き出し窓の中は壁ではない。目より低い壁は数えない） */
function inWall(model: BuildingModel, level: number, pos: THREE.Vector3, floorY: number): boolean {
  const f = model.floors.find((x) => x.level === level);
  if (!f) return false;
  const px = pos.x / MM;
  const py = pos.z / MM;
  const eye = (pos.y - floorY) / MM;
  for (const w of f.walls) {
    if (w.topMm != null && w.topMm < eye) continue;
    const dx = w.b.x - w.a.x;
    const dy = w.b.y - w.a.y;
    const L = Math.hypot(dx, dy);
    if (L < 1) continue;
    const t = ((px - w.a.x) * dx + (py - w.a.y) * dy) / L;
    if (t < 0 || t > L) continue;
    const off = Math.abs((px - w.a.x) * dy - (py - w.a.y) * dx) / L;
    if (off > w.thickness / 2 + 20) continue;
    const open = f.openings.some((o) => o.wallId === w.id && t > o.t0 && t < o.t1 && o.sill < eye && o.sill + o.height > eye);
    if (!open) return true;
  }
  return false;
}

/** カメラが家具の外形の箱の中にあるか（margin = 外形からの余裕 m） */
function inThing(occ: Footprint[], pos: THREE.Vector3, floorY: number, margin = 0): boolean {
  const h = pos.y - floorY;
  return occ.some((o) => pos.x > o.minX - margin && pos.x < o.maxX + margin && pos.z > o.minZ - margin && pos.z < o.maxZ + margin && h < o.maxY + margin && h > (o.baseY ?? floorY) - floorY - margin);
}

const median = (a: number[]) => {
  const s = a.slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** 内観のカットの点検（nx・ny = 画面に当てる光線の数） */
export function inspectInterior(view: CameraView, room: RoomInfo | null, level: number | undefined, probe: ShotProbe, aspect: number, nx = NX, ny = NY): ShotInspection {
  const dirAt = frameOf(view, aspect);
  const n: Record<HitClass, number> = { wall: 0, floor: 0, ceiling: 0, thing: 0, outside: 0, other: 0 };
  const dists: number[] = [];
  let near = 0;
  let front = 0;
  let minHit = Infinity;
  /** 吹抜へ抜けた視線（この部屋の天井より上・床より下の面に当たった分） */
  let atrium = 0;
  const y0 = room?.floorY ?? view.pos.y - 1.35;
  const y1 = y0 + (room ? (room.room.ceilingHeight ?? room.floor.ceilingHeight) * MM : 2.4);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      const dir = dirAt(((i + 0.5) / nx) * 2 - 1, ((j + 0.5) / ny) * 2 - 1);
      const h = look(probe, view.pos, dir, FAR);
      n[h.cls]++;
      const hy = view.pos.y + dir.y * h.dist;
      if (h.cls !== 'outside' && h.cls !== 'thing' && (hy > y1 + 0.3 || hy < y0 - 0.3)) atrium++;
      // ガラスのすぐ内側に立つのは普通（窓ぎわ）。外へ抜けた光線は遠いものとして数える
      const d = h.cls === 'outside' ? FAR : h.dist;
      dists.push(d);
      if (d < SHOT_LIMITS.nearM) near++;
      if (h.cls === 'thing' && h.dist < 1.2) front++;
      if (h.cls !== 'outside') minHit = Math.min(minHit, h.dist);
    }
  const rays = nx * ny;
  const floorY = y0;
  const lv = level ?? room?.floor.level;
  const m: ShotMetrics = {
    rays,
    inRoom: !!room && (inPoly(view.pos.x, view.pos.z, room.poly) || distToPoly(view.pos.x, view.pos.z, room.poly) < 0.08),
    inWall: lv != null && inWall(probe.model, lv, view.pos, floorY),
    inThing: !!room && inThing(probe.occupancy.get(room.room.id) ?? [], view.pos, floorY),
    minHit: +minHit.toFixed(3),
    near: near / rays,
    front: front / rays,
    depth: +median(dists).toFixed(2),
    wall: n.wall / rays,
    floor: n.floor / rays,
    ceiling: n.ceiling / rays,
    thing: n.thing / rays,
    outside: n.outside / rays,
    other: n.other / rays,
  };
  const issues: ShotIssueKind[] = [];
  if (m.inWall) issues.push('camera-in-wall');
  if (m.inThing) issues.push('camera-in-furniture');
  if (!m.inRoom) issues.push('camera-outside-room');
  if (m.minHit < SHOT_LIMITS.tooClose) issues.push('camera-too-close');
  if (m.near >= SHOT_LIMITS.near) issues.push('view-blocked');
  if (Math.max(m.wall + m.other, m.thing) >= SHOT_LIMITS.oneSurface) issues.push('view-one-surface');
  // 吹抜の下の部屋は、天井の代わりに上の階まで続く壁・高窓が写る。その分も「空間の形が読める」に数える
  // （食卓・キッチン・窓・高い天井が写る良い絵が、床も天井も写らないとして外れていた）
  const tall = (globalThis as { __NO_ATRIUM_SPACE?: boolean }).__NO_ATRIUM_SPACE ? 0 : atrium / rays;
  if (m.floor + m.ceiling + tall < SHOT_LIMITS.space) issues.push('view-no-space');
  // 物差し: 奥行きがあり、床・天井・窓が写り、目の前がふさがれていないほど良い
  const score = Math.min(m.depth, 6) / 6 + 1.5 * Math.min(m.floor, 0.25) + Math.min(m.ceiling, 0.2) + Math.min(m.outside, 0.3) - 2 * m.near - Math.max(0, Math.max(m.wall + m.other, m.thing) - 0.5);
  return { metrics: m, issues, score: +score.toFixed(4) };
}

/** 断面: 切断面が壁の厚みの中を、壁に沿って通る長さ（m）。その壁は断面いっぱいの白い切り口になって、奥の部屋を隠す */
export function sectionAlongWalls(model: BuildingModel, sec: { nx: number; nz: number; d: number }): number {
  let total = 0;
  for (const f of model.floors)
    for (const w of f.walls) {
      const dx = (w.b.x - w.a.x) * MM;
      const dz = (w.b.y - w.a.y) * MM;
      const L = Math.hypot(dx, dz);
      if (L < 0.9) continue;
      if (Math.abs((dx * sec.nx + dz * sec.nz) / L) > 0.08) continue;
      const s = ((w.a.x + w.b.x) / 2) * MM * sec.nx + ((w.a.y + w.b.y) / 2) * MM * sec.nz - sec.d;
      if (Math.abs(s) < (w.thickness / 2) * MM + 0.02) total += L;
    }
  return +total.toFixed(2);
}

/** 外観: カメラから建物の箱（カメラに向いた面）へ向けた光線のうち、建物より手前で塀・隣家に当たる割合 */
export function exteriorBlocked(view: CameraView, probe: ShotProbe): number {
  if (!probe.site) return 0;
  const b = probe.meta.bbox;
  if (b.isEmpty()) return 0;
  const pos = view.pos;
  const faces: [number, number, number, number, number, number][] = [
    [b.min.x, b.min.z, b.max.x, b.min.z, 0, -1],
    [b.max.x, b.min.z, b.max.x, b.max.z, 1, 0],
    [b.max.x, b.max.z, b.min.x, b.max.z, 0, 1],
    [b.min.x, b.max.z, b.min.x, b.min.z, -1, 0],
  ];
  const H = Math.max(1, b.max.y);
  let n = 0;
  let hit = 0;
  const d = new THREE.Vector3();
  for (const [ax, az, cx, cz, nx, nz] of faces) {
    if ((pos.x - ax) * nx + (pos.z - az) * nz <= 0.05) continue;
    for (let i = 0; i < 5; i++)
      for (const fy of [0.15, 0.45, 0.8]) {
        d.set(ax + ((cx - ax) * (i + 0.5)) / 5, H * fy, az + ((cz - az) * (i + 0.5)) / 5).sub(pos);
        const far = d.length() - 0.3;
        if (far <= 0.1) continue;
        d.normalize();
        n++;
        const own = firstIn(probe.solid, pos, d, far);
        const blk = firstIn(probe.site, pos, d, own ? Math.min(far, own.dist) : far);
        if (blk && blk.dist < (own?.dist ?? Infinity)) hit++;
      }
  }
  return n ? +(hit / n).toFixed(3) : 0;
}

const EMPTY: ShotMetrics = { rays: 0, inRoom: true, inWall: false, inThing: false, minHit: Infinity, near: 0, front: 0, depth: 0, wall: 0, floor: 0, ceiling: 0, thing: 0, outside: 0, other: 0 };

/** 1 枚のカットの点検（種類ごと）。輪切り・鳥瞰は点検しない（建物の外から全体を見る構図で、室内の物差しが当てはまらない） */
export function inspectShot(shot: Shot, probe: ShotProbe, aspect = 16 / 9): ShotInspection {
  if (shot.kind === 'interior') return inspectInterior(shot.view, roomOfShot(shot, probe.meta), shot.level, probe, aspect);
  if (shot.kind === 'section' && shot.section) {
    const along = sectionAlongWalls(probe.model, shot.section);
    return { metrics: { ...EMPTY, along }, issues: along >= SHOT_LIMITS.sectionAlong ? ['section-along-wall'] : [], score: -along };
  }
  if (shot.kind === 'exterior') {
    const blocked = exteriorBlocked(shot.view, probe);
    return { metrics: { ...EMPTY, blocked }, issues: blocked >= SHOT_LIMITS.exteriorBlocked ? ['exterior-blocked'] : [], score: -blocked };
  }
  return { metrics: EMPTY, issues: [], score: 0 };
}

// ---------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------

export type ShotFix = 'shot-camera' | 'shot-turn' | 'shot-swap' | 'shot-section' | 'shot-drop';
const FIX_LABEL: Record<ShotFix, string> = {
  'shot-camera': 'カメラを部屋の中の空いた所へ動かしました',
  'shot-turn': 'カメラの向きを変えました',
  'shot-swap': '同じ部屋の別の立ち位置のカットに入れ替えました',
  'shot-section': '切る位置を壁の脇へずらしました',
  'shot-drop': 'カットを外しました',
};

/** 1 枚のカットへの直し（モデルは変えない。カットの一覧に当てる） */
export interface ShotPatch {
  shotId: string;
  fix: ShotFix;
  /** 内観: 入れ替える構図 */
  view?: { pos: [number, number, number]; target: [number, number, number] };
  /** 断面: 切断面をずらす量（m。法線の向き） */
  shift?: number;
  /** 外観: 注視点のまわりに回す角度（rad） */
  yaw?: number;
  /** 外したカット: 外すと決めたときの元の構図（同じ構図のままなら、次は探し直さずに外す） */
  from?: { pos: [number, number, number]; target: [number, number, number] };
  record: RepairRecord;
}

export interface ShotRepairPlan {
  patches: ShotPatch[];
  left: RepairLeft[];
  /** 点検したカットの数・成り立たなかったカットの数 */
  inspected: number;
  bad: number;
  ms: number;
}

/** 内観のカットを外しても残す枚数（資料は内観の先頭 2 枚を必ず使い、日当たりの比較は先頭の 1 枚を使う） */
export const MIN_INTERIOR_SHOTS = 2;

const noAutoFix = () => !!(globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX;
export const shotRepairId = (shotId: string) => `shot:${shotId}`;
const arr = (v: THREE.Vector3): [number, number, number] => [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)];
const pct = (v: number) => `${Math.round(v * 100)}%`;
const describe = (m: ShotMetrics) => `目の前の面 ${pct(m.near)}・壁 ${pct(m.wall + m.other)}・家具と植物 ${pct(m.thing)}・床と天井 ${pct(m.floor + m.ceiling)}・奥行き ${m.depth.toFixed(1)} m`;
const issueText = (issues: ShotIssueKind[]) => issues.map((k) => SHOT_ISSUE_LABEL[k]).join('・');

/** 部屋の中の、立てる所（壁から 0.3 m 以上・家具の外形から 0.25 m 以上・壁の中でない） */
function standPoints(room: RoomInfo, probe: ShotProbe, y: number): THREE.Vector3[] {
  const xs = room.poly.map((p) => p.x);
  const zs = room.poly.map((p) => p.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const z0 = Math.min(...zs);
  const z1 = Math.max(...zs);
  const step = Math.max(0.3, Math.min(0.6, Math.min(x1 - x0, z1 - z0) / 6));
  const occ = probe.occupancy.get(room.room.id) ?? [];
  const out: THREE.Vector3[] = [];
  for (let x = x0 + step / 2; x < x1; x += step)
    for (let z = z0 + step / 2; z < z1; z += step) {
      if (!inPoly(x, z, room.poly) || distToPoly(x, z, room.poly) < 0.3) continue;
      const p = new THREE.Vector3(x, y, z);
      if (inThing(occ, p, room.floorY, 0.25)) continue;
      if (inWall(probe.model, room.floor.level, p, room.floorY)) continue;
      out.push(p);
    }
  return out;
}

/** 候補が点検を通り、前より良いか（成り立たない理由が位置そのもの = 壁の中・部屋の外なら、通るだけで良い） */
function accept(cand: ShotInspection, orig: ShotInspection): boolean {
  if (cand.issues.length) return false;
  // カメラの位置そのものが成り立っていなかったカット: 部屋の中へ戻って点検を通れば採る（元の構図に戻すのが目的）
  if (orig.issues.some((k) => k === 'camera-in-wall' || k === 'camera-in-furniture' || k === 'camera-outside-room' || k === 'camera-too-close')) return true;
  // カメラの位置は成り立っていたカット（壁ばかり・ふさがっている）: 直したあとの目安に入り、点数が上がり、奥行きが浅くならないこと
  const m = cand.metrics;
  if (m.near > SHOT_TARGET.near || Math.max(m.wall + m.other, m.thing) > SHOT_TARGET.oneSurface || m.floor + m.ceiling < SHOT_TARGET.space || m.front > SHOT_TARGET.front) return false;
  return cand.score > orig.score && m.depth >= orig.metrics.depth;
}

interface Found {
  fix: ShotFix;
  view: CameraView;
  insp: ShotInspection;
}

/** 内観: 位置を動かす → 向きを変える → 別の立ち位置へ入れ替える、の順に試す（REPAIR_MAX_ROUNDS 回まで） */
function repairInterior(shot: Shot, room: RoomInfo, orig: ShotInspection, probe: ShotProbe, aspect: number): Found | null {
  const v = shot.view;
  const look0 = v.target.clone().sub(v.pos);
  const check = (pos: THREE.Vector3, target: THREE.Vector3, full: boolean) => inspectInterior({ ...v, pos, target }, room, shot.level, probe, aspect, full ? NX : 8, full ? NY : 5);
  const stands = standPoints(room, probe, v.pos.y);
  const byNear = stands.slice().sort((a, b) => a.distanceToSquared(v.pos) - b.distanceToSquared(v.pos));
  const posOk = !orig.issues.some((k) => k === 'camera-in-wall' || k === 'camera-in-furniture' || k === 'camera-outside-room');
  const turned = (pos: THREE.Vector3, a: number) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return pos.clone().add(new THREE.Vector3(look0.x * c - look0.z * s, look0.y, look0.x * s + look0.z * c));
  };
  const best = (cands: { pos: THREE.Vector3; target: THREE.Vector3 }[]): { view: CameraView; insp: ShotInspection } | null => {
    // 粗い光線でふるい、良い順に 4 つだけ細かく確かめる
    const rough = cands
      .map((c) => ({ c, r: check(c.pos, c.target, false) }))
      .filter((x) => !x.r.issues.length)
      .sort((a, b) => b.r.score - a.r.score)
      .slice(0, 4);
    let top: { view: CameraView; insp: ShotInspection } | null = null;
    for (const { c } of rough) {
      const insp = check(c.pos, c.target, true);
      if (accept(insp, orig) && (!top || insp.score > top.insp.score)) top = { view: { ...v, pos: c.pos, target: c.target }, insp };
    }
    return top;
  };
  const rounds: (() => Found | null)[] = [
    // 1. 向きはそのまま、いちばん近い空いた所へ（動かす量が小さい順に、最初に通った所）
    () => {
      for (const p of byNear.slice(0, 10)) {
        if (p.distanceToSquared(v.pos) < 1e-6) continue;
        const target = p.clone().add(look0);
        if (check(p, target, false).issues.length) continue;
        const insp = check(p, target, true);
        if (accept(insp, orig)) return { fix: 'shot-camera', view: { ...v, pos: p, target }, insp };
      }
      return null;
    },
    // 2. 位置はそのまま（位置が成り立たないときは、いちばん近い空いた所から）、向きを 30° ずつ変える
    () => {
      const from = posOk ? v.pos : byNear[0];
      if (!from) return null;
      const r = best([1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].map((k) => ({ pos: from, target: turned(from, (k * Math.PI) / 6) })));
      return r ? { fix: posOk ? 'shot-turn' : 'shot-swap', ...r } : null;
    },
    // 3. 同じ部屋の別の立ち位置から、もとの見せたい所（注視点）か部屋の中心を見る
    () => {
      const spread = stands.filter((_, i) => i % Math.max(1, Math.floor(stands.length / 24)) === 0).slice(0, 24);
      const cands: { pos: THREE.Vector3; target: THREE.Vector3 }[] = [];
      const center = room.center.clone().setY(room.floorY + 1.1);
      for (const p of spread) {
        for (const t of [v.target, center]) {
          const flat = Math.hypot(t.x - p.x, t.z - p.z);
          if (flat < 1.2) continue;
          cands.push({ pos: p, target: t.clone() });
        }
      }
      const r = best(cands);
      return r ? { fix: 'shot-swap', ...r } : null;
    },
  ];
  for (const round of rounds.slice(0, REPAIR_MAX_ROUNDS)) {
    const f = round();
    if (f) return f;
  }
  return null;
}

/** 断面: 切断面を、壁に沿って切れない所までずらす（小さいずれから。階段を通る断面は、階段の幅の中で） */
function repairSection(shot: Shot, probe: ShotProbe): number | null {
  const sec = shot.section!;
  const stairs = probe.model.floors.flatMap((f) => f.stairs);
  // もとの切断面が通っていた階段は、ずらしたあとも通ること
  const span = (st: { minX: number; maxX: number; minY: number; maxY: number }) => {
    const cs = [
      [st.minX, st.minY],
      [st.maxX, st.minY],
      [st.minX, st.maxY],
      [st.maxX, st.maxY],
    ].map(([x, y]) => x * MM * sec.nx + y * MM * sec.nz);
    return [Math.min(...cs), Math.max(...cs)];
  };
  const through = stairs.map(span).filter(([a, b]) => sec.d > a && sec.d < b);
  for (let k = 2; k <= 15; k++)
    for (const sgn of [1, -1]) {
      const shift = sgn * k * 0.06;
      const d = sec.d + shift;
      if (through.some(([a, b]) => d < a + 0.15 || d > b - 0.15)) continue;
      // ずらした先でも、ほかの壁の厚みに掛からないこと（少しも沿って切れない）
      if (sectionAlongWalls(probe.model, { ...sec, d }) === 0 && sectionAlongWalls(probe.model, { ...sec, d: d + 0.05 * sgn }) === 0) return +shift.toFixed(2);
    }
  return null;
}

const rotateAbout = (pos: THREE.Vector3, target: THREE.Vector3, a: number) => {
  const dx = pos.x - target.x;
  const dz = pos.z - target.z;
  return new THREE.Vector3(target.x + dx * Math.cos(a) - dz * Math.sin(a), pos.y, target.z + dx * Math.sin(a) + dz * Math.cos(a));
};

/** 当てたあとのカット（patch を 1 つ当てる。外すときは null） */
export function patchShot(shot: Shot, p: ShotPatch): Shot | null {
  if (p.fix === 'shot-drop') return null;
  if (p.view) return { ...shot, view: { ...shot.view, pos: new THREE.Vector3(...p.view.pos), target: new THREE.Vector3(...p.view.target) } };
  if (p.shift != null && shot.section) {
    const n = new THREE.Vector3(shot.section.nx, 0, shot.section.nz);
    return { ...shot, section: { ...shot.section, d: shot.section.d + p.shift }, view: { ...shot.view, pos: shot.view.pos.clone().addScaledVector(n, p.shift), target: shot.view.target.clone().addScaledVector(n, p.shift) } };
  }
  if (p.yaw != null) return { ...shot, view: { ...shot.view, pos: rotateAbout(shot.view.pos, shot.view.target, p.yaw) } };
  return shot;
}

/**
 * 決まったカットを点検し、成り立たないカットへの直しを決める（モデルもカットも書き換えない）。
 * declined(id) = 設計士が取り消した直しか（取り消したカットは、点検はするが直さない）
 * prev = 前に決めた直し（今の 3D でも点検を通れば、探し直さずにそのまま使う）
 */
export function planShotRepairs(shots: Shot[], probe: ShotProbe, aspect = 16 / 9, declined: (id: string) => boolean = () => false, prev: ShotPatch[] = []): ShotRepairPlan {
  const t0 = performance.now();
  const plan: ShotRepairPlan = { patches: [], left: [], inspected: 0, bad: 0, ms: 0 };
  if (noAutoFix() || !shots.length || !probe.solid.size) return plan;
  let interiors = shots.filter((s) => s.kind === 'interior').length;
  const firstInterior = shots.find((s) => s.kind === 'interior')?.id;
  for (const shot of shots) {
    if (shot.kind !== 'interior' && shot.kind !== 'section' && shot.kind !== 'exterior') continue;
    // 縦位置のカット（洗面・トイレ）は、立ち位置を決めるときに見通しを確かめてある（shots.ts の wetShots）。横長の画面の物差しでは点検しない
    if (shot.portrait) continue;
    plan.inspected++;
    const orig = inspectShot(shot, probe, aspect);
    if (!orig.issues.length) continue;
    plan.bad++;
    const id = shotRepairId(shot.id);
    const why = issueText(orig.issues);
    const leave = (reason: string) => plan.left.push({ stage: 'perspective', kind: orig.issues[0], ...(shot.level != null ? { level: shot.level } : {}), label: `${shot.title}: ${why}`, reason });
    if (declined(id)) {
      leave('設計士が自動の直しを取り消したカットです');
      continue;
    }
    const rec = (fix: ShotFix, before: string, after: string, evidence: string[]): RepairRecord => ({ id, stage: 'perspective', kind: fix, ...(shot.level != null ? { level: shot.level } : {}), label: `${shot.title}: ${why}ため、${FIX_LABEL[fix]}`, evidence, before, after });
    if (shot.kind === 'interior') {
      const room = roomOfShot(shot, probe.meta);
      // 前に決めた直し（3D を作り直す前のもの）が今の 3D でも通るなら、そのまま使う（間取りを少し直すたびに探し直さない）
      const was = prev.find((p) => p.shotId === shot.id && p.view);
      let found: Found | null = null;
      if (was?.view && room) {
        const view = { ...shot.view, pos: new THREE.Vector3(...was.view.pos), target: new THREE.Vector3(...was.view.target) };
        const insp = inspectInterior(view, room, shot.level, probe, aspect);
        if (accept(insp, orig)) found = { fix: was.fix, view, insp };
      }
      // 前に「直らないので外す」と決めたカットが同じ構図のままなら、立つ所を探し直さない（探して見つからないのがいちばん時間がかかる）
      const wasDrop = prev.find((p) => p.shotId === shot.id && p.fix === 'shot-drop' && p.from);
      const sameView = !!wasDrop?.from && shot.view.pos.distanceTo(new THREE.Vector3(...wasDrop.from.pos)) < 2e-3 && shot.view.target.distanceTo(new THREE.Vector3(...wasDrop.from.target)) < 2e-3;
      if (!found && room && !sameView) found = repairInterior(shot, room, orig, probe, aspect);
      if (found) {
        const moved = found.view.pos.distanceTo(shot.view.pos);
        plan.patches.push({
          shotId: shot.id,
          fix: found.fix,
          view: { pos: arr(found.view.pos), target: arr(found.view.target) },
          record: rec(found.fix, describe(orig.metrics), `${describe(found.insp.metrics)}${moved > 0.01 ? `（カメラを ${moved.toFixed(2)} m 移動）` : ''}`, ['カメラから画面に当てた光線で、直す前と後を同じ点検にかけた', '直したあとの構図が点検をすべて通り、前より良い']),
        });
        continue;
      }
      // 直らない: 外す。ただし、先頭の 1 枚（資料の日当たりの比較にも使う主室のカット）と、残りが少なくなるときは外さない
      if (shot.id !== firstInterior && interiors > MIN_INTERIOR_SHOTS) {
        interiors--;
        plan.patches.push({ shotId: shot.id, fix: 'shot-drop', from: { pos: arr(shot.view.pos), target: arr(shot.view.target) }, record: rec('shot-drop', describe(orig.metrics), 'カットの一覧から外した', ['位置・向き・同じ部屋の別の立ち位置を試したが、点検を通る構図が無かった', `内観のカットは ${interiors} 枚残る`]) });
      } else leave(room ? '点検を通る構図が見つからず、外すと内観のカットが足りなくなるので、そのまま残しました。3D で構図を決め直してください' : 'カットの部屋が分からず、動かす先を決められません');
      continue;
    }
    if (shot.kind === 'section') {
      const shift = repairSection(shot, probe);
      if (shift != null) plan.patches.push({ shotId: shot.id, fix: 'shot-section', shift, record: rec('shot-section', `壁に沿って ${orig.metrics.along} m 切れる`, `切る位置を ${Math.abs(shift).toFixed(2)} m ずらし、壁に沿って切れる所なし`, ['切断面が、面と平行な壁の厚みの中を通っていた（壁の切り口が奥の部屋を隠す）', 'ずらした先で、どの壁の厚みにも掛からないことを確かめた']) });
      else leave('壁に掛からない切る位置が、近くに見つかりません');
      continue;
    }
    // 外観: 注視点のまわりに少しずつ回して、ふさがれない所を探す（建物までの距離・目の高さは変えない）
    let bestYaw: number | null = null;
    let bestB = orig.metrics.blocked ?? 1;
    for (const k of [1, -1, 2, -2, 3, -3]) {
      const yaw = (k * 8 * Math.PI) / 180;
      const b = exteriorBlocked({ ...shot.view, pos: rotateAbout(shot.view.pos, shot.view.target, yaw) }, probe);
      if (b < SHOT_LIMITS.exteriorBlocked && b < bestB - 0.1) {
        bestB = b;
        bestYaw = yaw;
      }
    }
    if (bestYaw != null) plan.patches.push({ shotId: shot.id, fix: 'shot-camera', yaw: bestYaw, record: rec('shot-camera', `建物の手前がふさがれる割合 ${pct(orig.metrics.blocked ?? 0)}`, `${pct(bestB)}（建物のまわりを ${Math.round((Math.abs(bestYaw) * 180) / Math.PI)}° 回った所）`, ['カメラから建物へ向けた光線が、建物より手前で塀・隣家に当たる割合を、直す前と後で比べた']) });
    else leave('少し回った所でも、塀・隣家が建物の手前をふさぎます');
  }
  plan.ms = Math.round(performance.now() - t0);
  return plan;
}

/** 決めた直しを、カットの一覧に当てる（縦横比ごとに作り直した一覧にも、同じ直しを当てられる） */
export function applyShotPatches(shots: Shot[], patches: ShotPatch[]): Shot[] {
  if (!patches.length) return shots;
  const by = new Map(patches.map((p) => [p.shotId, p]));
  const out: Shot[] = [];
  for (const s of shots) {
    const p = by.get(s.id);
    const next = p ? patchShot(s, p) : s;
    if (next) out.push(next);
  }
  return out;
}

/**
 * 記録を残す: 直した所は report.autoFixes（stage 'perspective'。カットごとに 1 件。同じカットの前の記録は入れ替える）、
 * 直せなかった所は report.repairLeft。3D を作り直すたびに呼ばれるので、同じ記録を増やさない。
 * 返すのは、今回はじめて載った（または中身が変わった）記録
 */
export function recordShotRepairs(model: BuildingModel, plan: ShotRepairPlan): RepairRecord[] {
  const report = (model.report ??= {} as BuildingModel['report']);
  const live = new Map(plan.patches.map((p) => [p.record.id, p.record]));
  const fresh: RepairRecord[] = [];
  const kept: AutoFix[] = [];
  for (const f of report.autoFixes ?? []) {
    if (f.stage !== 'perspective' || f.undone) {
      kept.push(f);
      continue;
    }
    const r = live.get(f.id);
    // 今は成り立っているカットの、前の記録は消す（間取りを直してカットが変わったとき）
    if (!r) continue;
    live.delete(f.id);
    if (f.label !== r.label || f.after !== r.after) fresh.push(r);
    kept.push({ ...f, kind: r.kind, label: r.label, evidence: r.evidence, before: r.before, after: r.after });
  }
  for (const r of live.values()) {
    if (isRepairDeclined(model, r.id)) continue;
    kept.push({ id: r.id, kind: r.kind, stage: 'perspective', ...(r.level != null ? { level: r.level } : {}), label: r.label, evidence: r.evidence, before: r.before, after: r.after, undo: [] });
    fresh.push(r);
  }
  if (kept.length) report.autoFixes = kept;
  else delete report.autoFixes;
  setRepairLeft(model, 'perspective', plan.left);
  return fresh;
}

/** 設計士が取り消したカットの直しの並び（Viewer が、取り消しのたびに直しを決め直すための鍵） */
export function declinedShotKey(model: BuildingModel): string {
  return (model.report?.autoFixes ?? [])
    .filter((f) => f.stage === 'perspective' && f.undone)
    .map((f) => f.id)
    .join('|');
}

/** 社内向けの知らせ（トースト）の文。知らせることが無ければ null */
export function shotRepairMessage(fresh: RepairRecord[], left: RepairLeft[]): { text: string; ms: number } | null {
  const parts: string[] = [];
  if (fresh.length) {
    const moved = fresh.filter((r) => r.kind !== 'shot-drop').length;
    const dropped = fresh.length - moved;
    parts.push(`パースのカットを自動で直しました: ${[moved ? `構図 ${moved} か所` : '', dropped ? `外したカット ${dropped} 枚` : ''].filter(Boolean).join('・')}（図面読込の「自動で直した所」で確認・取り消しできます）`);
  }
  if (left.length) parts.push(`パースの自己点検: ${left[0].label}（自動で直さない理由: ${left[0].reason}）${left.length > 1 ? ` ほか ${left.length - 1} か所` : ''}`);
  return parts.length ? { text: parts.join('　'), ms: left.length ? 10000 : 7000 } : null;
}

// ---------------------------------------------------------------------------
// 撮ったあとの絵で分かるもの
// ---------------------------------------------------------------------------

export type ShotImageIssue = 'dark' | 'white' | 'flat';
export const SHOT_IMAGE_LABEL: Record<ShotImageIssue, string> = { dark: '真っ暗', white: '真っ白', flat: 'ほぼ単色' };

export interface ShotImageCheck {
  /** 明るさの平均（0〜1）・ばらつき（標準偏差）・明るい画素（0.12 超）と暗い画素（0.9 未満）の割合 */
  mean: number;
  spread: number;
  lit: number;
  shaded: number;
  issue: ShotImageIssue | null;
}

/**
 * 撮った絵の点検（RGBA の画素の並び）。夜景は暗くて正しいので、「明かりの点がほとんど無い」ときだけ真っ暗とする。
 * - 真っ暗: 明るさ 0.12 を超える画素が 0.5% 未満
 * - 真っ白: 明るさ 0.9 に届かない画素が 0.5% 未満
 * - ほぼ単色: 明るさのばらつき（標準偏差）が 0.012 未満
 */
export function inspectShotImage(data: ArrayLike<number>, step = 4): ShotImageCheck {
  let n = 0;
  let sum = 0;
  let sq = 0;
  let lit = 0;
  let shaded = 0;
  for (let i = 0; i + 3 < data.length; i += 4 * step) {
    const l = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    n++;
    sum += l;
    sq += l * l;
    if (l > 0.12) lit++;
    if (l < 0.9) shaded++;
  }
  if (!n) return { mean: 0, spread: 0, lit: 0, shaded: 0, issue: 'dark' };
  const mean = sum / n;
  const spread = Math.sqrt(Math.max(0, sq / n - mean * mean));
  const issue: ShotImageIssue | null = lit / n < 0.005 ? 'dark' : shaded / n < 0.005 ? 'white' : spread < 0.012 ? 'flat' : null;
  return { mean: +mean.toFixed(4), spread: +spread.toFixed(4), lit: +(lit / n).toFixed(4), shaded: +(shaded / n).toFixed(4), issue };
}

/** 画面の絵（canvas）を点検する */
export function inspectShotCanvas(c: HTMLCanvasElement): ShotImageCheck {
  // 大きな絵は縮めてから読む（数万画素あれば足りる）
  const w = Math.min(c.width, 320);
  const h = Math.max(1, Math.round((c.height * w) / Math.max(1, c.width)));
  const t = document.createElement('canvas');
  t.width = w;
  t.height = h;
  const g = t.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(c, 0, 0, w, h);
  return inspectShotImage(g.getImageData(0, 0, w, h).data, 1);
}
