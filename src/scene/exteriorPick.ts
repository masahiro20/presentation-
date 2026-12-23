/**
 * 外観のカットの選び方: 建物のまわりの 32 方向に実際に立ってみて、「何が写るか」で役ごとの向きを決める。
 *
 *  - 以前は、見上げ・朝・夕景・夜景が正面と同じ立ち位置で、外観 7 枚のうち 5 枚が光だけ違う同じ絵だった。
 *    庭側のカットは窓の多い向きを選ぶだけで、庭も掃き出し窓も写らない絵に「庭とのつながり」と書いていた。
 *  - ここでは、玄関の戸・窓・庭（芝・デッキ）が画面にどれだけ写るか、手前の木が隠していないかを数え、
 *    22° より近い立ち位置を重ねない。撮る物が無いカット（庭が写らない庭側・朝日が当たる面の見えない朝）は出さない。
 *  - 題と説明文は、写る物だけで組む。
 *
 * 計算は 3D を作り直したときに 1 回だけ（Viewer が覚える）。形・光源・テクスチャは足さない。
 * 点検用: globalThis.__NO_EXT_PICK で元の選び方に戻る。
 */
import * as THREE from 'three';
import type { BuildingModel } from '../core/types';
import { sunDirectionWorld } from '../sun/solar';
import { MM, type BuildingMeta } from './building';
import type { SiteFence, SiteInfo } from './landscape';
import type { RoofInfo } from './roof';
import type { RayFn } from './shotFrame';
import type { FacadeWindow } from './shots';
import { wallBlank } from './wallBlank';

/** 外から見える開口 1 つ（面の少し外の点で、見えるかを確かめる） */
export interface ExtOpening {
  kind: 'window' | 'entrance' | 'shutter';
  /** 床からの大きな窓（庭とのつながりを見せる窓） */
  big: boolean;
  normal: THREE.Vector3;
  area: number;
  pts: THREE.Vector3[];
  corners: THREE.Vector3[];
}

/** 視線をさえぎる添景（木・車）: 平面の円と、高さの範囲 */
export interface ExtBlocker {
  x: number;
  z: number;
  r: number;
  lo: number;
  hi: number;
  /** その立ち位置では描かれない（想定の街並みは、カメラの入る区画・家を塞ぐ区画を丸ごと隠す） */
  gone?: (pos: THREE.Vector3, target: THREE.Vector3) => boolean;
}

/** 上を向いた屋根の面 */
export interface RoofFace {
  n: THREE.Vector3;
  area: number;
}

export interface ExteriorFacts {
  openings: ExtOpening[];
  /** 建物の見かけの大きさを測る点（階ごとの外形の角。L 字の家で、何も無い角まで画面に入れない） */
  hull: THREE.Vector3[];
  /** 敷地の庭（芝・デッキ・テラス）の点と面積 */
  greens: { p: THREE.Vector3; area: number }[];
  blockers: ExtBlocker[];
  /** 目の高さより高い塀（庭を囲む塀など）。塀の向こうの窓・庭は写らない */
  fences: SiteFence[];
  northAngleDeg: number;
  /** 建物に当たるまでの距離（3D の光線）。無ければ外形の線で代える */
  ray?: RayFn;
  outlines: BuildingMeta['outlines'];
  /** 屋根の面の向きと広さ（鳥瞰で、日の照り返しを避けるのに使う） */
  roofs?: RoofFace[];
  /** 地面の高さ（傾斜地）。無ければ 0 */
  groundAt?: (x: number, z: number) => number;
}

/** ある立ち位置から見えるもの。面積はどれも画面に占める割合（0〜1） */
export interface ExtSight {
  /** 玄関の戸の見える割合（0〜1。建物・木・車に隠れる分を引く） */
  entrance: number;
  /** 玄関の戸をどれだけ正面から見ているか（0〜1）。すれすれの向きでは戸の形が分からない */
  entFace: number;
  windows: number;
  bigWindow: number;
  shutter: number;
  green: number;
  /** 建物（まん中ほど重く）を木が隠す割合 */
  mid: number;
  /** 建物の手前に、塀・庭の壁が立つ割合 */
  wall: number;
  /** 建物が画面の幅に占める割合 */
  width: number;
}

export interface ExtPose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  /** 塀・すぐ手前の木に遮られない割合（0〜1） */
  clear: number;
}

export interface ExtRole {
  id: 'ext-front' | 'ext-front2' | 'ext-garden' | 'ext-side' | 'ext-low' | 'ext-morning' | 'ext-evening' | 'ext-night';
  /** 建物から見たカメラの向き */
  dir: THREE.Vector3;
  title: string;
  caption: string;
  sun?: THREE.Vector3;
}

export interface ExteriorPick {
  roles: ExtRole[];
  entry: { pos: THREE.Vector3; target: THREE.Vector3; fov: number; caption: string; sun: THREE.Vector3 } | null;
  aerial: { dir: THREE.Vector3; caption: string };
}

const flagOff = (k: string) => !!(globalThis as unknown as Record<string, boolean>)[k];
export const extPickOn = () => !flagOff('__NO_EXT_PICK');

/** 立ってみる向きの数（11.25° 刻み。2 つ離れれば 22.5°） */
const DIRS = 32;
/** この角度（度）より近い立ち位置は「同じ構図」。重ねない */
export const EXT_APART = 22;
/** 「大きな窓」「庭」が写っていると言える割合（画面に対して） */
export const BIG_WINDOW_MIN = 0.006;
export const GREEN_MIN = 0.004;
/** 窓も折れ目も無い壁が、建物の見かけの面積のこれだけを占めたら「のっぺりした面」。その役は選び直す（wallBlank.ts） */
export const PLAIN_MAX = 0.34;
/** 選び直すときに使える向き（正面・別アングルは PLAIN_MAX まで） */
export const DULL_MAX = 0.295;
/** 選び直して、壁の広さがこれだけ減らなければ、元の向きのまま（似たような絵に替えない） */
const PLAIN_GAIN = 0.1;
/** 選び直しで数える、シャッターの広さの頭打ち（画面に対して） */
const SHUTTER_CAP = 0.04;
/** のっぺりした面を避けるか */
export const extFaceOn = () => !flagOff('__NO_EXT_FACE');
/** 見上げのカットを、縦の線がまっすぐな撮り方にするか */
export const extUprightOn = () => !flagOff('__NO_EXT_UPRIGHT');
/** 玄関が見えていると言える割合 */
export const ENTRANCE_MIN = 0.6;

const deg = (a: THREE.Vector3, b: THREE.Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;

function convexHull(pts: THREE.Vector2[]): THREE.Vector2[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 4) return p;
  const half = (q: THREE.Vector2[]) => {
    const h: THREE.Vector2[] = [];
    for (const c of q) {
      while (h.length > 1 && (h[h.length - 1].x - h[h.length - 2].x) * (c.y - h[h.length - 2].y) - (h[h.length - 1].y - h[h.length - 2].y) * (c.x - h[h.length - 2].x) <= 1e-9) h.pop();
      h.push(c);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half(p.reverse())];
}

/** 想定の街並みの 1 区画（viewer の town） */
export interface TownBlock {
  box: THREE.Box3;
  solid: THREE.Box3 | null;
  trees: { x: number; z: number; r: number; lo: number; hi: number }[];
}
/** 置いた構図で、その区画が隠れるか（viewer の cullTown と同じ決まり: カメラが区画の中・家を塞ぐ） */
function townHidden(l: TownBlock, pos: THREE.Vector3, target: THREE.Vector3): boolean {
  if (l.box.clone().expandByScalar(1).containsPoint(pos)) return true;
  if (!l.solid) return false;
  const d = target.clone().sub(pos);
  const L = d.length();
  const hit = new THREE.Ray(pos, d.divideScalar(L)).intersectBox(l.solid.clone().expandByScalar(3), new THREE.Vector3());
  return !!hit && hit.distanceTo(pos) < L - 1;
}

/** 3D と図面から、外観のカット選びに使う事実を集める。greens = 芝・デッキの三角形の重心と面積（gardenSpots） */
export function exteriorFacts(model: BuildingModel, meta: BuildingMeta, roof: RoofInfo, site: SiteInfo, wins: FacadeWindow[], greens: ExteriorFacts['greens'] = [], ray?: RayFn, town: TownBlock[] = [], eaves: THREE.Vector3[] = []): ExteriorFacts {
  const openings: ExtOpening[] = wins
    .filter((w) => w.width && w.height)
    .map((w) => {
      const u = new THREE.Vector3(-w.normal.z, 0, w.normal.x);
      const pts: THREE.Vector3[] = [];
      for (const [a, y] of [[0, 0], [-0.36, 0.3], [0.36, 0.3], [-0.36, -0.3], [0.36, -0.3]]) pts.push(w.center.clone().addScaledVector(w.normal, 0.2).addScaledVector(u, a * w.width!).add(new THREE.Vector3(0, y * w.height!, 0)));
      const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([a, y]) => w.center.clone().addScaledVector(u, a * w.width!).add(new THREE.Vector3(0, y * w.height!, 0)));
      const kind = w.kind === 'entrance' ? 'entrance' : w.kind === 'shutter' ? 'shutter' : 'window';
      return { kind, big: kind === 'window' && w.width! >= 1.5 && w.height! >= 1.8 && (w.sill ?? 1) <= 0.3, normal: w.normal.clone(), area: w.width! * w.height!, pts, corners } as ExtOpening;
    });
  // 建物の大きさ: 階ごとの外形の角（外壁の厚み・庇の分 0.35 m を見込む）を、その階の足もとから上の階の床（最上階は屋根）まで
  const hull: THREE.Vector3[] = [];
  const outs = meta.outlines.slice().sort((a, b) => a.level - b.level);
  const top = Math.max(roof.maxY, meta.topY) + 0.2;
  outs.forEach((o, i) => {
    const y1 = i + 1 < outs.length ? outs[i + 1].y + 0.4 : top;
    const y0 = i === 0 ? Math.min(0, meta.basement ? meta.basement.floorMm / 1000 : 0) : o.y;
    // 見かけの幅は、いちばん外の角（凸包）だけで決まる
    const q = o.polys.flatMap((poly) => poly.flatMap((p) => [[-0.35, -0.35], [0.35, -0.35], [-0.35, 0.35], [0.35, 0.35]].map(([dx, dz]) => new THREE.Vector2(p.x + dx, p.y + dz))));
    for (const p of convexHull(q)) for (const y of [y0, y1]) hull.push(new THREE.Vector3(p.x, y, p.y));
  });
  if (!hull.length) for (const x of [meta.bbox.min.x, meta.bbox.max.x]) for (const z of [meta.bbox.min.z, meta.bbox.max.z]) for (const y of [0, top]) hull.push(new THREE.Vector3(x, y, z));
  // 深い軒・下屋の先まで画面に入れる
  hull.push(...eaves);
  const at = (x: number, z: number) => (site.groundAt ? site.groundAt(x, z) : 0);
  // 車は、手で置いたものだけが 3D に立つ（図面の記号の車は平面図だけ）
  const cars = (model.exteriorItems ?? []).filter((t) => t.kind === 'car').map((t) => ({ x: t.x * MM, z: t.y * MM }));
  const blockers: ExtBlocker[] = [
    // 図面の木の円は幹の印だけのことがある。枝葉は半径 1.1 m より小さくならない
    ...(site.trees ?? []).map((t) => ({ x: t.x, z: t.z, r: Math.max(t.r, 1.1) * 0.75, lo: at(t.x, t.z) + 0.5, hi: at(t.x, t.z) + 4 })),
    ...cars.map((c) => ({ x: c.x, z: c.z, r: 1.6, lo: at(c.x, c.z), hi: at(c.x, c.z) + 1.5 })),
    ...town.flatMap((l) => l.trees.map((t) => ({ ...t, gone: (pos: THREE.Vector3, target: THREE.Vector3) => townHidden(l, pos, target) }))),
  ];
  return { openings, hull, greens, blockers, fences: site.fences ?? [], northAngleDeg: model.northAngleDeg, ray, outlines: meta.outlines, groundAt: site.groundAt };
}

/** 屋根の 3D から、軒の先の角（高さ 1.5 m ごとの、いちばん外の角）を拾う */
export function eaveCorners(roof: THREE.Object3D): THREE.Vector3[] {
  const bands = new Map<number, { q: THREE.Vector2[]; lo: number; hi: number }>();
  const v = new THREE.Vector3();
  roof.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.updateWorldMatrix(true, false);
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      const k = Math.floor(v.y / 1.5);
      const b = bands.get(k) ?? { q: [], lo: Infinity, hi: -Infinity };
      bands.set(k, b);
      b.q.push(new THREE.Vector2(v.x, v.z));
      b.lo = Math.min(b.lo, v.y);
      b.hi = Math.max(b.hi, v.y);
    }
  });
  return [...bands.values()].flatMap((b) => convexHull(b.q).flatMap((p) => [new THREE.Vector3(p.x, b.lo, p.y), new THREE.Vector3(p.x, b.hi, p.y)]));
}

/** 屋根の 3D から、上を向いた面を向きごとにまとめる */
export function roofFaces(roof: THREE.Object3D): RoofFace[] {
  const out = new Map<string, RoofFace>();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  roof.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !String(m.userData.matKey ?? '').startsWith('ext.roof')) return;
    m.updateWorldMatrix(true, false);
    const pos = m.geometry.attributes.position;
    const idx = m.geometry.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < n; i += 3) {
      const at = (k: number, v: THREE.Vector3) => v.fromBufferAttribute(pos, idx ? idx.getX(i + k) : i + k).applyMatrix4(m.matrixWorld);
      at(0, a);
      const nn = at(1, b).sub(a).cross(at(2, c).sub(a));
      const area = nn.length() / 2;
      if (area < 0.02) continue;
      nn.divideScalar(area * 2);
      if (nn.y < 0.4) continue;
      const key = nn.toArray().map((x) => x.toFixed(1)).join();
      const f = out.get(key) ?? { n: nn.clone(), area: 0 };
      f.area += area;
      out.set(key, f);
    }
  });
  return [...out.values()];
}

/** 外構の 3D から、敷地の庭（芝・デッキ）と建物のテラスの面を拾う。想定の街並みの庭は数えない */
export function gardenSpots(groups: THREE.Object3D[]): ExteriorFacts['greens'] {
  const out: ExteriorFacts['greens'] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const walk = (o: THREE.Object3D) => {
    if (/^town/.test(o.name)) return;
    const m = o as THREE.Mesh;
    if (m.isMesh && /^(l\.(lawn|deck)|ext\.terrace)$/.test(String(m.userData.matKey ?? ''))) {
      m.updateWorldMatrix(true, false);
      const pos = m.geometry.attributes.position;
      const idx = m.geometry.index;
      const n = idx ? idx.count : pos.count;
      for (let i = 0; i + 2 < n; i += 3) {
        const [i0, i1, i2] = idx ? [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)] : [i, i + 1, i + 2];
        a.fromBufferAttribute(pos, i0).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(pos, i1).applyMatrix4(m.matrixWorld);
        c.fromBufferAttribute(pos, i2).applyMatrix4(m.matrixWorld);
        const p = a.clone().add(b).add(c).divideScalar(3);
        const cr = b.clone().sub(a).cross(c.clone().sub(a));
        const area = cr.length() / 2;
        // 上向きの面だけ（デッキの側面を除く）
        if (area > 0.05 && Math.abs(cr.y) / (area * 2) > 0.9) out.push({ p, area });
      }
    }
    for (const q of o.children) walk(q);
  };
  for (const g of groups) walk(g);
  return out;
}

/** 平面で、線分 p→q が線分 a→b と交わる位置（p→q 上の割合）。交わらなければ -1 */
const crossAt = (px: number, pz: number, qx: number, qz: number, ax: number, az: number, bx: number, bz: number) => {
  const d = (qx - px) * (bz - az) - (qz - pz) * (bx - ax);
  if (Math.abs(d) < 1e-9) return -1;
  const t = ((ax - px) * (bz - az) - (az - pz) * (bx - ax)) / d;
  const u = ((ax - px) * (qz - pz) - (az - pz) * (qx - px)) / d;
  return t > 0.001 && t < 0.999 && u >= 0 && u <= 1 ? t : -1;
};

const fenceHides = (w: SiteFence, from: THREE.Vector3, p: THREE.Vector3) => {
  const t = crossAt(from.x, from.z, p.x, p.z, w.a.x, w.a.z, w.b.x, w.b.z);
  return t >= 0 && from.y + (p.y - from.y) * t < w.top;
};

/** 建物・塀に隠れずに見えるか */
function seen(f: ExteriorFacts, from: THREE.Vector3, p: THREE.Vector3): boolean {
  if (f.fences.some((w) => fenceHides(w, from, p))) return false;
  if (f.ray) {
    const d = p.clone().sub(from);
    const L = d.length();
    return f.ray(from, d.divideScalar(L), L - 0.04) >= L - 0.05;
  }
  // その点の高さの階の外形（線）を横切れば隠れている
  let lv = f.outlines[0];
  for (const o of f.outlines) if (o.y <= p.y + 0.01 && (!lv || o.y > lv.y)) lv = o;
  return !lv?.polys.some((q) => q.some((a, i) => crossAt(p.x, p.z, from.x, from.z, a.x, a.y, q[(i + 1) % q.length].x, q[(i + 1) % q.length].y) >= 0));
}

/** 木・車に隠れる割合（0〜1）。株立ちの葉は透けるので 1 本で 6 割まで */
function screened(f: ExteriorFacts, from: THREE.Vector3, p: THREE.Vector3): number {
  const dx = p.x - from.x;
  const dz = p.z - from.z;
  const L = Math.hypot(dx, dz) || 1;
  let open = 1;
  for (const b of f.blockers) {
    const t = ((b.x - from.x) * dx + (b.z - from.z) * dz) / (L * L);
    if (t < 0.03 || t > 0.995) continue;
    const off = Math.abs((b.x - from.x) * dz - (b.z - from.z) * dx) / L;
    if (off > b.r) continue;
    const y = from.y + (p.y - from.y) * t;
    if (y < b.lo || y > b.hi) continue;
    open *= 0.4;
  }
  return 1 - open;
}

/** その立ち位置で描かれる木・車だけにする */
const drawn = (f: ExteriorFacts, pos: THREE.Vector3, target: THREE.Vector3): ExteriorFacts => ({ ...f, blockers: f.blockers.filter((b) => !b.gone?.(pos, target)) });

/** 窓も折れ目も無い壁の、いちばん大きな広がり（建物の見かけの面積に対する割合。光線が無ければ 0 = 分からない） */
export function blankOf(f: ExteriorFacts, view: { pos: THREE.Vector3; target: THREE.Vector3; fov: number }, aspect = 16 / 9): number {
  if (!f.ray) return 0;
  const shown = f.openings.filter((o) => view.pos.clone().sub(o.pts[0]).dot(o.normal) > 0 && o.pts.some((p) => seen(f, view.pos, p)));
  return wallBlank(f.ray, view, f.hull, shown, aspect, f.groundAt).blank;
}

/** その立ち位置から、何がどれだけ写るか */
export function sightOf(f0: ExteriorFacts, view: { pos: THREE.Vector3; target: THREE.Vector3; fov: number }, aspect = 16 / 9): ExtSight {
  const { pos } = view;
  const f = drawn(f0, pos, view.target);
  const fwd = view.target.clone().sub(pos).setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const tanV = Math.tan((view.fov * Math.PI) / 360);
  const frame = 4 * tanV * tanV * aspect;
  const out: ExtSight = { entrance: 0, entFace: 0, windows: 0, bigWindow: 0, shutter: 0, green: 0, mid: 0, wall: 0, width: 0 };
  const inX = (p: THREE.Vector3) => {
    const z = (p.x - pos.x) * fwd.x + (p.z - pos.z) * fwd.z;
    return z > 0.5 && Math.abs((p.x - pos.x) * right.x + (p.z - pos.z) * right.z) / z < tanV * aspect ? z : 0;
  };
  for (const o of f.openings) {
    const c = o.pts[0];
    const to = pos.clone().sub(c);
    const L = to.length();
    const cos = to.dot(o.normal) / L;
    if (cos <= 0.08) continue;
    let vis = 0;
    for (const p of o.pts) if (inX(p) && seen(f, pos, p)) vis += 1 - screened(f, pos, p);
    vis /= o.pts.length;
    const z = inX(c) || L;
    const frac = (o.area * cos * vis) / (z * z) / frame;
    if (o.kind === 'entrance') {
      if (cos > 0.17 && vis > out.entrance) {
        out.entrance = vis;
        out.entFace = cos;
      }
    }
    else if (o.kind === 'shutter') out.shutter += frac;
    else {
      out.windows += frac;
      if (o.big) out.bigWindow += frac;
    }
  }
  for (const g of f.greens) {
    const z = inX(g.p);
    if (!z) continue;
    const q = g.p.clone().setY(g.p.y + 0.08);
    const L = q.distanceTo(pos);
    if (pos.y <= q.y || !seen(f, pos, q)) continue;
    out.green += (g.area * ((pos.y - q.y) / L)) / (z * z) / frame;
  }
  // 建物の見かけの幅を 9 つに分けて、下から 1〜3 m を木・塀が隠す割合（端の木は添景なので 4 割に数える）
  let lo = Infinity;
  let hi = -Infinity;
  let zc = 0;
  let nz = 0;
  for (const p of f.hull) {
    const z = (p.x - pos.x) * fwd.x + (p.z - pos.z) * fwd.z;
    if (z < 0.5) continue;
    const a = ((p.x - pos.x) * right.x + (p.z - pos.z) * right.z) / z;
    lo = Math.min(lo, a);
    hi = Math.max(hi, a);
    zc += z;
    nz++;
  }
  if (nz) {
    zc /= nz;
    out.width = (hi - lo) / (2 * tanV * aspect);
    let n = 0;
    for (const u of [-0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4])
      for (const y of [1, 2, 3]) {
        const k = Math.abs(u) < 0.25 ? 1 : 0.4;
        const a = (lo + hi) / 2 + u * (hi - lo);
        const p = pos.clone().addScaledVector(fwd, zc).addScaledVector(right, a * zc).setY(y);
        out.mid += k * screened(f, pos, p);
        if (y < 3 && f.fences.some((w) => fenceHides(w, pos, p))) out.wall += (k * 3) / 2;
        n += k;
      }
    out.mid /= n;
    out.wall /= n;
    // カメラのすぐ前の木は、画面の端でも大きく写り込む
    for (const b of f.blockers) {
      const z = (b.x - pos.x) * fwd.x + (b.z - pos.z) * fwd.z;
      if (z < 0.3 || z > zc * 0.5) continue;
      const u = Math.abs((b.x - pos.x) * right.x + (b.z - pos.z) * right.z) / z;
      const half = b.r / 0.75 / z;
      const W = tanV * aspect;
      out.mid += (1.5 * Math.max(0, Math.min(W, u + half) - Math.max(-W, u - half))) / (2 * W);
    }
  }
  return out;
}

const COMPASS = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
/** 建物から見た向きの方角の名前（8 方位） */
export function compassOf(dir: THREE.Vector3, northAngleDeg: number): string {
  let best = 0;
  for (let i = 1; i < 8; i++) if (sunDirectionWorld(i * 45, 0, northAngleDeg).dot(dir) > sunDirectionWorld(best * 45, 0, northAngleDeg).dot(dir)) best = i;
  return COMPASS[best];
}

/** 朝日（東〜南東・仰角 24°）のうち、見えている面によく当たる向き。lit = 当たり方（0〜1）、look = 朝らしく見えるか（斜めから当たるほど・陰の面も写るほど高い） */
function morningSun(dir: THREE.Vector3, northAngleDeg: number, azs = [95, 105, 115, 125, 135]): { sun: THREE.Vector3; lit: number; look: number } {
  let best = { sun: sunDirectionWorld(110, 24, northAngleDeg), lit: -1, look: -1 };
  const faces = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)].filter((n) => n.dot(dir) > 0.12);
  const all = faces.reduce((s, n) => s + n.dot(dir), 0) || 1;
  for (const az of azs) {
    const sun = sunDirectionWorld(az, 24, northAngleDeg);
    const lit = faces.reduce((s, n) => s + n.dot(dir) * Math.min(1, Math.max(0, n.dot(sun) - 0.1) / 0.45), 0) / all;
    // カメラの後ろからの光は、影が建物に隠れて平らに見える。横から当てる
    const side = 1 - 1.1 * Math.max(0, sun.clone().setY(0).normalize().dot(dir) - 0.45);
    // 日の当たる面と陰の面が両方写ると、形が立つ
    const shade = Math.min(1, faces.reduce((s, n) => s + (n.dot(sun) < 0.1 ? n.dot(dir) : 0), 0) / all / 0.3);
    const look = lit * side + 0.3 * shade;
    if (lit >= 0.5 && (best.lit < 0.5 || look > best.look)) best = { sun, lit, look };
    else if (best.lit < 0.5 && lit > best.lit) best = { sun, lit, look };
  }
  return best;
}

/**
 * 役ごとの向きを決める。
 *
 * 1. 役ごとに、写る物の多い・ほかの役と重ならない向きを選ぶ。
 * 2. のっぺりした壁（窓も折れ目も無い広い面）が主役になった役だけを、表情のある面の中で選び直す。良い面が 1〜2 面しか無い家では、
 *    「違う方向」より「良い面を違う光で」を選ぶ（昼の 1 枚と近い向きも許す）。側面・朝・見上げは、良い面が残っていなければ出さない。
 *    選び直す必要の無い役は動かさない。
 * @param poseAt その向きに立ったときの構図（建物が収まる距離・塀を避けた位置）
 */
export function pickExterior(f: ExteriorFacts, road: THREE.Vector3, ent: BuildingMeta['entrance'], poseAt: (dir: THREE.Vector3) => ExtPose, aspect = 16 / 9): ExteriorPick {
  const cands = Array.from({ length: DIRS }, (_, k) => {
    const a = (k / DIRS) * Math.PI * 2;
    const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const pose = poseAt(dir);
    const see = sightOf(f, pose, aspect);
    // 1 つの面だけの真正面より、2 面が見える斜めを少し優先
    return { dir, pose, see, road: dir.dot(road), diag: 0.85 + 0.15 * Math.abs(Math.sin(2 * a)) };
  });
  type C = (typeof cands)[number];
  // のっぺりした壁の割合は、要る向きだけ測る（1 つの向きで 1000 本ほどの光線）
  const blanks = new Map<C, number>();
  const blank = (c: C): number => {
    let b = blanks.get(c);
    if (b === undefined) blanks.set(c, (b = blankOf(f, c.pose, aspect)));
    return b;
  };
  /** 2 回目（選び直し）か */
  let again = false;
  /** 選び直す前の正面に、玄関の戸が見えていた量（玄関の写る正面を、写らない正面に替えない） */
  let door = 0;
  const openOf = (c: C, capped: boolean) => c.see.windows + (capped ? Math.min(c.see.shutter, SHUTTER_CAP) : c.see.shutter) * 0.5;
  const maxOpen = [false, true].map((capped) => Math.max(1e-6, ...cands.map((c) => openOf(c, capped))));
  // 選び直しでは、大きなシャッターが窓より強くならないように頭打ちにする
  const win = (c: C) => (openOf(c, again) / maxOpen[again ? 1 : 0]) * c.diag;
  const maxGlass = Math.max(1e-6, ...cands.map((c) => c.see.windows));
  /** 灯りのともる窓の量（夕景・夜景） */
  const glass = (c: C) => (c.see.windows / maxGlass) * c.diag;
  /** 窓がどの向きでもごく小さい家の夜景は、窓の灯りより玄関の灯りを頼る（窓の少ない大きな暗い壁を撮らない）。
   *  道路側の玄関が見えるなら、昼のカットと重なってもよい */
  const glow = Math.min(1, maxGlass / 0.025);
  const entOut = ent ? ent.outward.clone().setY(0).normalize() : null;
  const entSee = (c: C) => (c.see.entrance >= ENTRANCE_MIN ? 1 : c.see.entrance * 0.5) * Math.min(1, c.see.entFace * 1.6);
  /** 窓か玄関が見える向き（無地の壁だけの絵にしない） */
  const face = (c: C) => win(c) >= 0.25 || entSee(c) >= 0.5;
  const bad = (c: C) => 1.5 * c.see.mid + 0.8 * c.see.wall + 1.2 * (1 - c.pose.clear);
  /** 建物の見える大きさ（間口の狭い 3 階建てを真正面から撮ると、画面の幅の 3 割しか無い。幅の半分までを数える） */
  const big = (c: C) => Math.min(1, c.see.width / 0.5);
  const taken = new Map<ExtRole['id'], C>();
  const near = (c: C, apart: number) => [...taken.values()].filter((t) => deg(t.dir, c.dir) < apart).length;
  /** 使える向きの中で、いちばん良いもの。share = 立ち位置が重なってもよい枚数（夕景・夜景は、昼の 1 枚と重なってよい）。
   *  選び直しでは、のっぺりした面（limit より広い）を外し、残りも壁の広い向きほど下げる */
  const best = (ok: (c: C) => boolean, score: (c: C) => number, apart = EXT_APART, share = 0, cost = 0.6, limit = DULL_MAX): C | null => {
    let hit: { c: C; s: number } | null = null;
    for (const c of cands) {
      const n = near(c, apart);
      if (n > share || !ok(c) || (again && blank(c) > limit)) continue;
      const s = score(c) - cost * n - (again ? 1.5 * Math.max(0, blank(c) - 0.2) : 0);
      if (!hit || s > hit.s + 1e-9) hit = { c, s };
    }
    return hit?.c ?? null;
  };

  // --- 役ごとの選び方 ---
  /** 正面: 道路から ±50° の中で、玄関・ガレージ・窓が見え、道路の正面に近い向き */
  const pickFront = () =>
    best(
      // 選び直しでは、窓か玄関の見える向きだけ（擁壁やシャッターだけの角にしない）
      (c) => c.road > 0.64 && (!again || ((glass(c) >= 0.25 || entSee(c) >= 0.5) && c.see.entrance >= door)),
      (c) => 0.9 * win(c) * (0.5 + 0.5 * c.road) + entSee(c) * (0.6 + 0.8 * Math.max(0, entOut ? entOut.dot(c.dir) : 0)) + 0.35 * c.road + 1.2 * big(c) + (again && entSee(c) < 0.5 ? glass(c) : 0) - bad(c),
      EXT_APART,
      again ? 1 : 0,
      0.3,
      PLAIN_MAX,
    );
  /** 庭側: 床からの大きな窓と、芝・デッキが、同じ画面に写る向きだけ。無ければ出さない */
  const pickGarden = () =>
    best(
      (c) => c.see.bigWindow >= BIG_WINDOW_MIN && c.see.green >= GREEN_MIN && c.pose.clear > 0.45,
      (c) => Math.min(1, c.see.bigWindow / 0.03) + 0.6 * Math.min(1, c.see.green / 0.03) + 0.3 * win(c) - bad(c),
      35,
    );
  /** 別アングル: 正面・庭側と 35° 以上離れた、道路の側の角 */
  const pickFront2 = (garden: C | null | undefined) =>
    best((x) => x.road > -0.2 && face(x) && (!garden || deg(garden.dir, x.dir) >= 35), (x) => 0.9 * win(x) + 0.5 * entSee(x) + 0.25 * Math.max(0, x.road) - bad(x), again ? EXT_APART : 40, 0, 0.6, PLAIN_MAX) ??
    best(() => true, (x) => 0.9 * win(x) + 0.3 * x.road - bad(x), 40, 0, 0.6, PLAIN_MAX);
  /** 庭が写らない家の側面: 正面・別アングルに写らない面に窓があるとき */
  const pickSide = () => best((c) => c.pose.clear > 0.6 && c.see.windows >= 0.008, (c) => win(c) - 0.2 * c.road - bad(c), again ? EXT_APART + 0.4 : 55);
  /** 見上げ: 道路の側で、ほかと重ならない向き。選び直しでは、正面とだけ重なってよい（同じ良い面を、違う高さから） */
  const apartFrom = (c: C, ids: ExtRole['id'][]) => ids.every((id) => !taken.has(id) || deg(taken.get(id)!.dir, c.dir) >= EXT_APART);
  const pickLow = () => best((c) => c.road > 0.1 && c.pose.clear > 0.6 && face(c) && (!again || apartFrom(c, ['ext-front2', 'ext-garden', 'ext-side'])), (c) => 0.6 * win(c) + 0.4 * entSee(c) + 0.3 * c.road - bad(c), EXT_APART + 0.4, again ? 1 : 0);
  /** 朝: 見えている面に朝日が当たる向きだけ（北向きの面ばかりの向きからは、朝の光は写らない）。
   *  選び直しでは、日の当たり方より、家の顔（道路の側か、窓がよく並ぶ面・庭の写る面）が写ることを先に見る。朝日の向きは
   *  夏至の頃の東北東（80°）から冬の南東（150°）まで広げ、斜めにかすめる光も使う */
  const suns = new Map<C, ReturnType<typeof morningSun>>();
  const pickMorning = () => {
    suns.clear();
    for (const c of cands) suns.set(c, morningSun(c.dir, f.northAngleDeg, again ? [80, 90, 100, 110, 120, 130, 140, 150] : undefined));
    const lit = (c: C) => suns.get(c)!;
    if (!again) return best((c) => lit(c).lit >= 0.5 && c.pose.clear > 0.6 && win(c) > 0.25, (c) => 1.3 * lit(c).look + win(c) + 0.4 * entSee(c) + 0.2 * c.road - bad(c), EXT_APART, 1);
    const at = (min: number) =>
      best((c) => lit(c).lit >= min && c.pose.clear > 0.6 && face(c) && (c.road > -0.3 || win(c) >= 0.6 || c.see.green >= GREEN_MIN), (c) => 0.6 * lit(c).look + win(c) + 0.6 * entSee(c) + 0.2 * c.road - bad(c), EXT_APART, 1);
    return at(0.5) ?? at(0.25);
  };
  /** 夕景・夜景: 灯りのともる窓と玄関がよく見える向き */
  const lamps = (c: C) => c.pose.clear > 0.5 && (glass(c) >= 0.25 || entSee(c) >= 0.5);
  /** 選び直しでは、夕景と夜景を同じ所から撮らない（どちらも暗い絵） */
  const twin = (c: C, id: ExtRole['id']) => (again && taken.has(id) && deg(taken.get(id)!.dir, c.dir) < EXT_APART ? 0.5 : 0);
  const pickEvening = () => best((c) => c.road > 0 && lamps(c), (c) => 1.1 * glass(c) + 0.7 * entSee(c) + 0.3 * c.road - twin(c, 'ext-night') - bad(c), EXT_APART, again ? 2 : 1, 0.45);
  const pickNight = () =>
    best(lamps, (c) => 1.1 * glass(c) + (0.65 + 0.9 * (1 - glow)) * entSee(c) + 0.15 * c.road + (glow < 0.5 && entOut ? 0.8 * entOut.dot(c.dir) * entSee(c) : 0) - twin(c, 'ext-evening') - bad(c), EXT_APART, glow < 0.5 ? 3 : again ? 2 : 1, glow < 0.5 ? 0.15 : 0.45);

  // --- 1 回目 ---
  const front = pickFront() ?? cands[0];
  taken.set('ext-front', front);
  const garden = pickGarden();
  const put = (id: ExtRole['id'], c: C | null) => c && taken.set(id, c);
  put('ext-front2', pickFront2(garden));
  if (garden) taken.set('ext-garden', garden);
  else put('ext-side', pickSide());
  put('ext-low', pickLow());
  const morning = pickMorning();
  put('ext-morning', morning);
  let sun = morning && suns.get(morning)!.sun;
  put('ext-evening', pickEvening() ?? front);
  put('ext-night', pickNight() ?? front);

  // --- 2 回目: のっぺりした壁が主役になった役だけ、選び直す ---
  if (extFaceOn()) {
    const redo: [ExtRole['id'], () => C | null, 'must' | 'may'][] = [
      ['ext-front', pickFront, 'must'],
      ['ext-front2', () => pickFront2(garden), 'must'],
      ['ext-night', pickNight, 'must'],
      ['ext-evening', pickEvening, 'must'],
      ['ext-morning', pickMorning, 'may'],
      ['ext-side', pickSide, 'may'],
      ['ext-low', pickLow, 'may'],
    ];
    const plain = redo.filter(([id]) => taken.has(id) && blank(taken.get(id)!) > PLAIN_MAX);
    const was = new Map(plain.map(([id]) => [id, taken.get(id)!]));
    for (const [id] of plain) taken.delete(id);
    door = Math.min(ENTRANCE_MIN, front.see.entrance);
    again = true;
    for (const [id, pick, need] of plain) {
      const old = was.get(id)!;
      const hit = pick();
      const c = need === 'may' ? hit : hit && blank(old) - blank(hit) >= PLAIN_GAIN ? hit : old;
      put(id, c);
      if (id === 'ext-morning') sun = c && suns.get(c)!.sun;
    }
    again = false;
  }

  // --- 題と説明文: 写る物だけで組む ---
  const words: Record<ExtRole['id'], (c: C) => [title: string, caption: string]> = {
    'ext-front': (c) => [
      '外観パース（道路側）',
      `道路から見た正面の外観。${c.see.entrance >= ENTRANCE_MIN ? '玄関まわりのデザインと全体のバランス' : c.see.shutter > 0.01 ? 'ガレージと建物全体のバランス' : '建物全体の形とバランス'}をご確認いただけます。`,
    ],
    'ext-front2': () => ['外観パース（別アングル）', '角度を変えて見た外観。建物の奥行きと、面の重なりがよくわかります。'],
    'ext-garden': () => ['外観パース（庭側）', '庭側からの外観。大きな窓からの明るさと、庭とのつながりをイメージしてください。'],
    // 庭とは書かず、方角の名前で出す
    'ext-side': (c) => {
      const w = compassOf(c.dir, f.northAngleDeg);
      return [`外観パース（${w}側）`, `${w}側から見た外観。正面からは見えない面の、窓の並びと建物の形をご確認いただけます。`];
    },
    'ext-low': () => ['外観パース（見上げ）', '低い目線から見上げた外観。壁の面と空の広がりが際立ちます。'],
    'ext-morning': () => ['朝のパース', '朝の光が差し込む外観。低い日差しが、壁の表情を引き立てます。'],
    'ext-evening': (c) => ['夕景パース', c.see.windows >= 0.01 ? '夕暮れどき、室内の灯りがともる外観。帰宅したくなる佇まいです。' : '夕暮れどきの外観。やわらかい空の色に、建物の形が浮かびます。'],
    'ext-night': (c) => ['夜景パース', c.see.windows >= 0.01 ? '夜の外観。窓からこぼれる灯りが、暮らしのぬくもりを伝えます。' : c.see.entrance >= ENTRANCE_MIN ? '夜の外観。玄関の灯りが、帰る人を迎えます。' : '夜の外観。静かな夜に、建物の形が浮かびます。'],
  };
  const roles = (Object.keys(words) as ExtRole['id'][]).flatMap((id): ExtRole[] => {
    const c = taken.get(id);
    if (!c) return [];
    const [title, caption] = words[id](c);
    return [{ id, dir: c.dir.clone(), title, caption, ...(id === 'ext-morning' && sun ? { sun } : {}) }];
  });
  return { roles, entry: ent ? pickEntry(f, ent, aspect) : null, aerial: pickAerial(f, road, ent) };
}

/**
 * 玄関の寄り: 玄関の戸が、壁・木・車に隠れずに見える立ち位置（正面〜60°・4.5〜8.5 m）。袖壁の内側・奥まった玄関は、
 * 見える向きまで正面へ回り込む。どこからも見えなければ null（絵に玄関が無いのに「玄関まわり」と書かない）。
 * 日の向きも、戸のまわりに日が当たる向きを選ぶ
 */
export function pickEntry(f: ExteriorFacts, ent: NonNullable<BuildingMeta['entrance']>, aspect = 16 / 9): ExteriorPick['entry'] {
  const door = f.openings.filter((o) => o.kind === 'entrance').sort((a, b) => a.pts[0].distanceTo(ent.pos) - b.pts[0].distanceTo(ent.pos))[0];
  if (!door) return null;
  const c = door.pts[0];
  const n = door.normal.clone().setY(0).normalize();
  const fov = 40;
  const base = c.y - 1.1;
  const turn = (a: number) => n.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (a * Math.PI) / 180);
  let hit: { pos: THREE.Vector3; target: THREE.Vector3; s: number; a: number } | null = null;
  for (const a of [25, -25, 12, -12, 38, -38, 0, 50, -50, 60, -60])
    for (const d of [7.5, 6.5, 8.5, 5.5, 4.5]) {
      const dir = turn(a);
      const pos = c.clone().addScaledVector(dir, d).setY(base + 1.15);
      if (f.outlines.some((o) => o.y < pos.y + 1 && o.polys.some((q) => nearPoly(pos, q) < 1))) continue;
      const target = c.clone().setY(base + 2.1);
      const see = sightOf(f, { pos, target, fov }, aspect);
      if (see.entrance < ENTRANCE_MIN) continue;
      // 手前の木・車が画面をふさぐ割合
      const right = new THREE.Vector3(-dir.z, 0, dir.x);
      const g = drawn(f, pos, target);
      let veil = 0;
      for (const u of [-0.6, -0.45, -0.3, -0.15, 0, 0.15, 0.3, 0.45, 0.6]) for (const y of [0.3, 1.5, 2.8]) veil += screened(g, pos, c.clone().addScaledVector(right, u * d).setY(base + y)) / 27;
      const s = see.entrance + 0.2 * Math.min(1, see.windows / 0.03) - 1.5 * veil - Math.abs(Math.abs(a) - 25) / 90 - Math.abs(d - 7.5) / 10;
      if (!hit || s > hit.s) hit = { pos, target, s, a };
    }
  if (!hit) return null;
  let sun = turn(40).multiplyScalar(0.8).setY(0.6).normalize();
  let lit = -1;
  const right = new THREE.Vector3(-n.z, 0, n.x);
  const spots = [-2.4, -1.5, -0.7, 0, 0.7, 1.5, 2.4].flatMap((u) => [0.5, 1.4, 2.6].map((y) => c.clone().addScaledVector(n, 0.05).addScaledVector(right, u).setY(base + y)));
  for (const a of [40, -40, 55, -55, 25, -25, 10, -10])
    for (const el of [32, 42, 24]) {
      const q = turn(a).multiplyScalar(Math.cos((el * Math.PI) / 180)).setY(Math.sin((el * Math.PI) / 180));
      const k = spots.filter((p) => seen(f, p.clone().addScaledVector(q, 30), p)).length / spots.length - Math.abs(Math.abs(a) - 40) / 300 - Math.abs(el - 32) / 300;
      if (k > lit + 1e-6) {
        lit = k;
        sun = q;
      }
    }
  return { pos: hit.pos, target: hit.target, fov, sun, caption: '玄関まわりに寄った外観。玄関の戸と、まわりの壁の表情を近くでご確認いただけます。' };
}

function nearPoly(p: THREE.Vector3, poly: THREE.Vector2[]): number {
  let inside = false;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (a.y > p.z !== b.y > p.z && p.x < ((b.x - a.x) * (p.z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.y) * (b.y - a.y)) / L2));
    d = Math.min(d, Math.hypot(p.x - a.x - (b.x - a.x) * t, p.z - a.y - (b.y - a.y) * t));
  }
  return inside ? 0 : d;
}

/** 鳥瞰の仰角（度） */
export const AERIAL_ELEV = 42;
/** 鳥瞰の向き: 庭（芝・デッキ）と玄関の側が、建物の陰にならない向き */
function pickAerial(f: ExteriorFacts, road: THREE.Vector3, ent: BuildingMeta['entrance']): ExteriorPick['aerial'] {
  const box = new THREE.Box3().setFromPoints(f.hull);
  const c = box.getCenter(new THREE.Vector3());
  const total = f.greens.reduce((s, g) => s + g.area, 0);
  const el = (AERIAL_ELEV * Math.PI) / 180;
  let hit = { dir: road.clone(), s: -Infinity, green: 0, open: 0 };
  for (let k = 0; k < 16; k++) {
    const a = ((k + 0.5) / 16) * Math.PI * 2;
    const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const pos = c.clone().addScaledVector(dir, 30 * Math.cos(el)).add(new THREE.Vector3(0, 30 * Math.sin(el), 0));
    let g = 0;
    // open = 木の枝葉にも隠れずに見える庭（木の下の小さな芝は、空からは葉しか見えない）
    let open = 0;
    for (const q of f.greens) {
      const p = q.p.clone().setY(q.p.y + 0.1);
      if (!seen(f, pos, p)) continue;
      g += q.area;
      if (screened(f, pos, p) === 0) open += q.area;
    }
    const green = total > 0 ? g / total : 0;
    const e = ent ? Math.max(0, ent.outward.dot(dir)) : 0;
    const s = green * Math.min(1, total / 6) + 0.6 * dir.dot(road) + 0.5 * e + 0.15 * Math.abs(Math.sin(2 * a));
    if (s > hit.s) hit = { dir, s, green: g, open };
  }
  return { dir: hit.dir, caption: `上空から見た建物と敷地。屋根の形と、${(extFaceOn() ? hit.open : hit.green) > 8 && hit.green > 0.35 * total ? '庭・駐車スペース・道路との' : '道路や敷地との'}位置関係を一目でご確認いただけます。` };
}
