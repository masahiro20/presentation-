/**
 * 傾斜地の外構（SiteLevels.terrain があるとき）: 敷地の地面・敷地の外の地面・道路の坂・擁壁を作る。
 *
 * 高さの約束: ワールド y = 0 は設計 GL（建物の地盤）。地形の高さは「基準からの高さ − GL」。
 *
 * 作り方
 *  - 敷地の地面は約 20 cm の格子。三角形ごとに「区画」を決め、その区画の高さの面で頂点の高さを取る。
 *    区画 = 宅盤（建物のまわり・庭・アプローチ = GL）、駐車場（GL か道路の高さ）、玄関の階段、自然の地面（段の上・下で別）。
 *    三角形が区画の境をまたぐときは、低い方の区画にする（高い地面が擁壁の面より外へ張り出さない。
 *    切れ目は擁壁の天端の厚みで隠れる）
 *  - 擁壁は「境の線の両側の高さの差」から作る帯（高さが場所ごとに変わる）。体は高い側に置く。
 *    境の線 = 敷地の境界（内: 敷地の地面、外: 道路の路面・隣地の地盤）、区画の縁、段の線
 *  - 法面を選んだときは、道路沿いと宅盤の縁を 1:1.5 でなだらかにつなぐ（差が無くなるので擁壁は立たない）
 *  - 敷地の外の地面は縁の高さ（道路側は路面）を延ばし、25〜45 m 先で一番低い高さへ下ろす
 */
import * as THREE from 'three';
import { MeshBuilder, V } from './meshBuilder';
import type { ApproachKind, PlanSide, RetainingKind, SiteTerrain } from '../core/types';
import { evalTerrain, DEFAULT_PAD_MM, SLOPE_RUN, stepSide, type Extents } from '../core/siteTerrain';
import { sideOfOutward, stepCount } from '../core/siteLevels';

/** 軸に平行な四角（ワールド x・z） */
export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface TerrainLandscapeInput {
  terrain: SiteTerrain;
  /** 道路沿い・宅盤の縁の段差の処理 */
  retain: RetainingKind;
  approachKind: ApproachKind;
  parkingAtRoad: boolean;
  /** 敷地の外接枠（図面座標 mm）。道路の両端の位置の基準 */
  ext: Extents;
  /** 敷地の四角（ワールド） */
  min: THREE.Vector2;
  max: THREE.Vector2;
  /** 敷地の形（ワールド。無ければ四角） */
  poly: THREE.Vector3[] | null;
  /** 建物の外接箱 */
  bbox: THREE.Box3;
  roadSide: PlanSide;
  roadSides: Set<PlanSide>;
  /** 道路の幅（辺ごと m） */
  roadWidths: Partial<Record<PlanSide, number>>;
  /** アプローチの帯（建物 → 道路境界） */
  approach: Rect | null;
  /** 駐車場の四角 */
  parking: Rect | null;
  /** GL にならす庭（デッキ・芝） */
  glRects: Rect[];
  /** 地下階の取り合い（scene/basementGround.ts が作る）。無ければ今までどおり */
  basement?: BasementZones;
  /**
   * 図面から立てた土間・段の足元（core/stepGround.ts）。digs = 段が埋まらないように下げる所、landings = 段の下の平らな所、
   * rects = 段そのものの範囲（道路の際まで下りる段の前は、縁石を切り下げる）。
   * approachY = アプローチの帯の高さ（段の足元の高さ。既定は GL = 0）
   */
  steps?: { digs: { r: Rect; y: number }[]; landings: { r: Rect; y: number }[]; under?: (x: number, z: number) => boolean; rects?: Rect[] };
  approachY?: number;
}

/** 地下階のある建物の、地面の区画（ワールド m） */
export interface BasementZones {
  /** GL にならす四角（1 階だけが載る所・玄関の前）。既定の「建物の外接箱のまわりの宅盤」の代わりに使う */
  pads: Rect[];
  /** 掘り下げる四角（車の出入口の前・外へ出る戸の前・窓の前のドライエリア）。地面は y と自然の地面の低い方。pave = 車路の舗装を敷く */
  cuts: { r: Rect; y: number; pave?: boolean }[];
  /** 地面を張らない所（地下の部屋の中） */
  hole: (x: number, z: number) => boolean;
  /** 地面の格子に足す線（地下の外壁の外面・区画の縁）。格子をそろえて、地面が壁の内側へはみ出さないようにする */
  xs: number[];
  zs: number[];
  /** 玄関アプローチの帯（GL の通路と階段）を作らない（玄関が低い側に無いとき。低い側の地面に高い通路が立ってしまう） */
  noApproach?: boolean;
}

export interface TerrainLandscape {
  /** 地面の高さ（敷地の中は区画を考えた地面、外は外の地面） */
  height: (x: number, z: number) => number;
  /** 敷地の外の地面の高さ */
  outer: (x: number, z: number) => number;
  /** 敷地の中か */
  inside: (x: number, z: number) => boolean;
  /** 道路の路面（主の道路の、敷地の中央の前） */
  roadY: number;
  /** 駐車場の地面の高さ */
  parkingY: number;
}

const WALL_T = 0.3;
const CURB = 0.2;

const rectHas = (r: Rect, x: number, z: number) => x >= r.x0 - 1e-6 && x <= r.x1 + 1e-6 && z >= r.z0 - 1e-6 && z <= r.z1 + 1e-6;
const rectDist = (r: Rect, x: number, z: number) => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1));

function inPoly(poly: THREE.Vector3[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a.z > z !== c.z > z && x < ((c.x - a.x) * (z - a.z)) / (c.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** 表の向き want に合わせて四角形を足す */
function faceQuad(mb: MeshBuilder, key: string, p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, want: THREE.Vector3) {
  const n = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0));
  if (n.lengthSq() < 1e-12) n.subVectors(p2, p1).cross(new THREE.Vector3().subVectors(p3, p1));
  if (n.dot(want) < 0) mb.quad(key, p0, p3, p2, p1);
  else mb.quad(key, p0, p1, p2, p3);
}

function faceTri(mb: MeshBuilder, key: string, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, want: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3) {
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (n.lengthSq() < 1e-14) return;
  if (n.dot(want) < 0) mb.tri(key, a, c, b, u, v);
  else mb.tri(key, a, b, c, u, v);
}

const UP = V(0, 1, 0);
const UX = V(1, 0, 0);
const UZ = V(0, 0, 1);

/**
 * 境の線 A→B に沿って、両側の高さの差の擁壁を作る。n は A 側の向き（単位・水平）。fA・fB は線の両側の地面の高さ。
 * skip(p) が true の所は作らない。差が 6 cm 未満の所は作らない
 */
export function wallAlong(walls: MeshBuilder, key: string, A: THREE.Vector3, B: THREE.Vector3, n: THREE.Vector3, fA: (x: number, z: number) => number, fB: (x: number, z: number) => number, skip?: (x: number, z: number) => boolean, step = 0.25, thick = WALL_T) {
  const len = Math.hypot(B.x - A.x, B.z - A.z);
  if (len < 0.05) return;
  const cnt = Math.max(1, Math.ceil(len / step));
  const eps = 0.04;
  type S = { p: THREE.Vector3; hA: number; hB: number; ok: boolean };
  const ss: S[] = [];
  for (let i = 0; i <= cnt; i++) {
    const t = i / cnt;
    const p = V(A.x + (B.x - A.x) * t, 0, A.z + (B.z - A.z) * t);
    const hA = fA(p.x + n.x * eps, p.z + n.z * eps);
    const hB = fB(p.x - n.x * eps, p.z - n.z * eps);
    ss.push({ p, hA, hB, ok: !skip?.(p.x, p.z) && Math.abs(hA - hB) >= 0.06 });
  }
  for (let i = 0; i < cnt; i++) {
    const s0 = ss[i];
    const s1 = ss[i + 1];
    if (!s0.ok && !s1.ok) continue;
    // 片方だけ差がある区間は、差のある側へ半分だけ
    let q0 = s0;
    let q1 = s1;
    if (!s0.ok || !s1.ok) {
      const mid: S = { p: s0.p.clone().lerp(s1.p, 0.5), hA: (s0.hA + s1.hA) / 2, hB: (s0.hB + s1.hB) / 2, ok: true };
      if (!s0.ok) q0 = mid;
      else q1 = mid;
    }
    const high = (q0.hA - q0.hB + (q1.hA - q1.hB)) / 2 > 0 ? 1 : -1;
    const hd = n.clone().multiplyScalar(high);
    const lo0 = Math.min(q0.hA, q0.hB) - 0.03;
    const hi0 = Math.max(q0.hA, q0.hB) + 0.02;
    const lo1 = Math.min(q1.hA, q1.hB) - 0.03;
    const hi1 = Math.max(q1.hA, q1.hB) + 0.02;
    const want = hd.clone().negate();
    // 低い側に向いた面
    faceQuad(walls, key, q0.p.clone().setY(lo0), q1.p.clone().setY(lo1), q1.p.clone().setY(hi1), q0.p.clone().setY(hi0), want);
    // 天端（高い側へ厚み）
    faceQuad(walls, key, q0.p.clone().setY(hi0), q1.p.clone().setY(hi1), q1.p.clone().addScaledVector(hd, thick).setY(hi1), q0.p.clone().addScaledVector(hd, thick).setY(hi0), UP);
    // 端の小口（隣が擁壁でない所）
    const dir = q1.p.clone().sub(q0.p).normalize();
    if (!s0.ok || i === 0 || !ss[i - 1].ok) faceQuad(walls, key, q0.p.clone().setY(lo0), q0.p.clone().setY(hi0), q0.p.clone().addScaledVector(hd, thick).setY(hi0), q0.p.clone().addScaledVector(hd, thick).setY(lo0), dir.clone().negate());
    if (!s1.ok || i === cnt - 1 || !ss[i + 2]?.ok) faceQuad(walls, key, q1.p.clone().setY(lo1), q1.p.clone().setY(hi1), q1.p.clone().addScaledVector(hd, thick).setY(hi1), q1.p.clone().addScaledVector(hd, thick).setY(lo1), dir);
  }
}

export function buildTerrainLandscape(inp: TerrainLandscapeInput, mb: MeshBuilder, walls: MeshBuilder): TerrainLandscape {
  const t = inp.terrain;
  const ev = evalTerrain(t, inp.ext);
  const gl = t.glMm;
  const { min, max } = inp;
  const wallKey = (k: RetainingKind | undefined) => (k === 'stone' ? 'l.stone' : 'l.retain');
  const roadH = (s: PlanSide, x: number, z: number) => (ev.road(s, x * 1000, z * 1000) - gl) / 1000;
  const nbH = (s: PlanSide, x: number, z: number) => (ev.neighbor(s, x * 1000, z * 1000) - gl) / 1000;
  const inside = (x: number, z: number) => (inp.poly && inp.poly.length >= 3 ? inPoly(inp.poly, x, z) : x >= min.x && x <= max.x && z >= min.y && z <= max.y);

  // 宅盤（建物のまわり）
  const pad = (t.padMm ?? DEFAULT_PAD_MM) / 1000;
  const b = inp.bbox;
  const padRect: Rect = { x0: b.min.x - pad, z0: b.min.z - pad, x1: b.max.x + pad, z1: b.max.z + pad };
  const slopeEdges = inp.retain === 'slope';

  /** 道路の辺までの距離と、辺の上の点 */
  const edgeOf = (s: PlanSide, x: number, z: number): { d: number; ex: number; ez: number } => {
    if (s === 'top') return { d: z - min.y, ex: x, ez: min.y };
    if (s === 'bottom') return { d: max.y - z, ex: x, ez: max.y };
    if (s === 'left') return { d: x - min.x, ex: min.x, ez: z };
    return { d: max.x - x, ex: max.x, ez: z };
  };
  /** 自然の地面（GL からの m）。法面を選んでいれば、道路沿い・宅盤の縁をなだらかに */
  const natural = (region: string, x: number, z: number): number => {
    let h = (ev.naturalIn(region, x * 1000, z * 1000) - gl) / 1000;
    if (!slopeEdges) return h;
    for (const s of inp.roadSides) {
      const e = edgeOf(s, x, z);
      if (e.d < 0) continue;
      const hr = roadH(s, e.ex, e.ez);
      const he = (ev.natural(e.ex * 1000, e.ez * 1000) - gl) / 1000;
      if (he <= hr + 0.05) continue;
      const L = (he - hr) * SLOPE_RUN;
      if (e.d < L) h = hr + (h - hr) * (e.d / L);
    }
    const d = rectDist(padRect, x, z);
    if (d > 0) {
      const L = Math.abs(h) * SLOPE_RUN;
      if (d < L) h = h * (d / L);
    }
    return h;
  };

  // 区画（優先の高い順）
  type Zone = { key: string; r: Rect; y: number; stairs?: boolean; cut?: boolean };
  const zones: Zone[] = [];
  const bz = inp.basement;
  const hole = bz?.hole ?? (() => false);
  // 地下階: 掘り下げる四角は、ほかの区画より優先
  bz?.cuts.forEach((c, i) => zones.push({ key: `zc${i}`, r: c.r, y: c.y, cut: true }));
  inp.steps?.digs.forEach((c, i) => zones.push({ key: `zd${i}`, r: c.r, y: c.y, cut: true }));
  /** アプローチの帯の高さ */
  const ay = inp.approachY ?? 0;
  const roadMidY = (() => {
    const s = inp.roadSide;
    const x = s === 'left' ? min.x : s === 'right' ? max.x : (min.x + max.x) / 2;
    const z = s === 'top' ? min.y : s === 'bottom' ? max.y : (min.y + max.y) / 2;
    return roadH(s, x, z);
  })();
  const rd = inp.roadSide;
  /** 主の道路の辺へ寄せた点の路面 */
  const roadAt = (x: number, z: number) => {
    const e = edgeOf(rd, x, z);
    return roadH(rd, e.ex, e.ez);
  };
  let stairsRect: Rect | null = null;
  let flatApproach: Rect | null = null;
  let stairDiff = 0;
  if (inp.approach && !bz?.noApproach) {
    const a = inp.approach;
    const ax = (a.x0 + a.x1) / 2;
    const az = (a.z0 + a.z1) / 2;
    const ry = roadAt(ax, az);
    stairDiff = ry - ay;
    const L = rd === 'top' || rd === 'bottom' ? a.z1 - a.z0 : a.x1 - a.x0;
    if (Math.abs(stairDiff) >= 0.03) {
      const st = stepCount(stairDiff * 1000);
      const want = inp.approachKind === 'ramp' ? Math.max(1.0, Math.abs(stairDiff) * 8) : st.runMm / 1000;
      const run = Math.max(0.3, Math.min(L - 0.3, want));
      stairsRect = rd === 'top' ? { ...a, z1: a.z0 + run } : rd === 'bottom' ? { ...a, z0: a.z1 - run } : rd === 'left' ? { ...a, x1: a.x0 + run } : { ...a, x0: a.x1 - run };
      flatApproach = rd === 'top' ? { ...a, z0: a.z0 + run } : rd === 'bottom' ? { ...a, z1: a.z1 - run } : rd === 'left' ? { ...a, x0: a.x0 + run } : { ...a, x1: a.x1 - run };
      zones.push({ key: 'zs', r: stairsRect, y: Math.min(ry, ay), stairs: true });
    } else flatApproach = a;
  }
  const parkingY = inp.parking ? (inp.parkingAtRoad ? roadAt((inp.parking.x0 + inp.parking.x1) / 2, (inp.parking.z0 + inp.parking.z1) / 2) : 0) : 0;
  if (inp.parking) zones.push({ key: 'zp', r: inp.parking, y: parkingY });
  if (flatApproach) zones.push({ key: 'za', r: flatApproach, y: ay });
  inp.steps?.landings.forEach((c, i) => zones.push({ key: `zl${i}`, r: c.r, y: c.y }));
  inp.glRects.forEach((r, i) => zones.push({ key: `zg${i}`, r, y: 0 }));
  if (bz) bz.pads.forEach((r, i) => zones.push({ key: `zb${i}`, r, y: 0 }));
  else zones.push({ key: 'zb', r: padRect, y: 0 });
  const zoneByKey = new Map(zones.map((z) => [z.key, z]));

  const classify = (x: number, z: number, noDig = false): string => {
    for (const zn of zones) if (rectHas(zn.r, x, z) && !(noDig && zn.key.startsWith('zd'))) return zn.key;
    return 'n' + ev.region(x * 1000, z * 1000);
  };
  const hOf = (key: string, x: number, z: number): number => {
    const zn = zoneByKey.get(key);
    // 段の下の掘り込みは、そこの元の地面（宅盤・自然の地面）より下げるだけ。元の地面のほうが低ければそのまま
    if (zn?.key.startsWith('zd')) return Math.min(zn.y, hOf(classify(x, z, true), x, z));
    // 掘り下げる四角は、自然の地面がすでに低い所では地面を持ち上げない
    if (zn) return zn.cut ? Math.min(zn.y, natural(ev.region(x * 1000, z * 1000), x, z)) : zn.y;
    return natural(key.slice(1), x, z);
  };
  const ground = (x: number, z: number) => hOf(classify(x, z), x, z);

  /** 敷地の外の地面: 縁の高さ（道路側は路面）を延ばし、遠くで一番低い高さへ */
  let base = Infinity;
  const outerRaw = (x: number, z: number): number => {
    const dx = Math.max(min.x - x, 0, x - max.x);
    const dz = Math.max(min.y - z, 0, z - max.y);
    let s: PlanSide;
    if (dx === 0 && dz === 0) {
      const ds: [PlanSide, number][] = [
        ['left', x - min.x],
        ['right', max.x - x],
        ['top', z - min.y],
        ['bottom', max.y - z],
      ];
      s = ds.sort((p, q) => p[1] - q[1])[0][0];
    } else if (dx >= dz) s = x < min.x ? 'left' : 'right';
    else s = z < min.y ? 'top' : 'bottom';
    return inp.roadSides.has(s) ? roadH(s, x, z) : nbH(s, x, z);
  };
  // 一番低い高さ（外の地面の裾）
  for (let i = 0; i <= 8; i++)
    for (const [x, z] of [
      [min.x - 3, min.y + ((max.y - min.y) * i) / 8],
      [max.x + 3, min.y + ((max.y - min.y) * i) / 8],
      [min.x + ((max.x - min.x) * i) / 8, min.y - 3],
      [min.x + ((max.x - min.x) * i) / 8, max.y + 3],
    ])
      base = Math.min(base, outerRaw(x, z));
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) base = Math.min(base, ground(min.x + ((max.x - min.x) * i) / 8, min.y + ((max.y - min.y) * j) / 8));
  base = Math.min(base, 0) - 0.05;
  const FADE0 = 25;
  const FADE1 = 45;
  const outer = (x: number, z: number): number => {
    const d = Math.max(min.x - x, 0, x - max.x, min.y - z, 0, z - max.y);
    const h = outerRaw(x, z);
    if (d <= FADE0) return h;
    const u = Math.min(1, (d - FADE0) / (FADE1 - FADE0));
    const s = u * u * (3 - 2 * u);
    return h + (base - h) * s;
  };

  // ---- 敷地の地面（格子） ----
  const area = (max.x - min.x) * (max.y - min.y);
  const cell = area > 1500 ? 0.35 : area > 700 ? 0.25 : 0.2;
  // 格子の線。地下階のある建物は、地下の外壁の面・区画の縁の線を足す（近すぎる元の線は外す）
  const gridLines = (a: number, c: number, extra: number[] | undefined): number[] => {
    const n = Math.max(2, Math.ceil((c - a) / cell));
    const base = Array.from({ length: n + 1 }, (_, i) => a + ((c - a) * i) / n);
    const ex = (extra ?? []).filter((v) => v > a + 0.02 && v < c - 0.02);
    if (!ex.length) return base;
    return [...base.filter((v, i) => i === 0 || i === n || !ex.some((e) => Math.abs(e - v) < 0.06)), ...ex].sort((p, q) => p - q).filter((v, i, arr) => i === 0 || v - arr[i - 1] > 1e-4);
  };
  const sr = [...(inp.steps?.digs ?? []), ...(inp.steps?.landings ?? [])].map((c) => c.r);
  const GX = gridLines(min.x, max.x, sr.length ? [...(bz?.xs ?? []), ...sr.flatMap((r) => [r.x0, r.x1])] : bz?.xs);
  const GZ = gridLines(min.y, max.y, sr.length ? [...(bz?.zs ?? []), ...sr.flatMap((r) => [r.z0, r.z1])] : bz?.zs);
  const nx = GX.length - 1;
  const nz = GZ.length - 1;
  const gx = (i: number) => GX[i];
  const gz = (j: number) => GZ[j];
  const keys: string[][] = [];
  for (let i = 0; i <= nx; i++) {
    const col: string[] = [];
    for (let j = 0; j <= nz; j++) col.push(classify(gx(i), gz(j)));
    keys.push(col);
  }
  const groundTri = (pa: [number, number], pb: [number, number], pc: [number, number], ka: string, kb: string, kc: string) => {
    const cx = (pa[0] + pb[0] + pc[0]) / 3;
    const cz = (pa[1] + pb[1] + pc[1]) / 3;
    // 地下の部屋の中には地面を張らない
    if (hole(cx, cz)) return;
    if (!inside(cx, cz)) {
      // 敷地の四角の中で形の外（隅切りなど）: 外の地面（道路側は道路の色）
      const hy = (p: [number, number]) => outer(p[0], p[1]);
      const sd = sideOfOutward(cx - (min.x + max.x) / 2, cz - (min.y + max.y) / 2);
      faceTri(mb, inp.roadSides.has(sd) ? 'l.road' : 'l.far', V(pa[0], hy(pa) + 0.004, pa[1]), V(pb[0], hy(pb) + 0.004, pb[1]), V(pc[0], hy(pc) + 0.004, pc[1]), UP, UX, UZ);
      return;
    }
    const kc0 = classify(cx, cz);
    let key = kc0;
    if (!(ka === kb && kb === kc && kc === kc0)) {
      let best = Infinity;
      for (const k of new Set([ka, kb, kc, kc0])) {
        const h = hOf(k, cx, cz);
        if (h < best) {
          best = h;
          key = k;
        }
      }
    }
    faceTri(mb, 'l.ground', V(pa[0], hOf(key, pa[0], pa[1]), pa[1]), V(pb[0], hOf(key, pb[0], pb[1]), pb[1]), V(pc[0], hOf(key, pc[0], pc[1]), pc[1]), UP, UX, UZ);
  };
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const p00: [number, number] = [gx(i), gz(j)];
      const p10: [number, number] = [gx(i + 1), gz(j)];
      const p11: [number, number] = [gx(i + 1), gz(j + 1)];
      const p01: [number, number] = [gx(i), gz(j + 1)];
      groundTri(p00, p10, p11, keys[i][j], keys[i + 1][j], keys[i + 1][j + 1]);
      groundTri(p00, p11, p01, keys[i][j], keys[i + 1][j + 1], keys[i][j + 1]);
    }

  // ---- 敷地の外の地面（敷地の四角を除く格子。四角の線に頂点をそろえる） ----
  {
    const E = FADE1 + 5;
    const xs = new Set<number>();
    const zs = new Set<number>();
    const spread = (set: Set<number>, a: number, c: number, n: number) => {
      for (let k = 0; k <= n; k++) set.add(a + ((c - a) * k) / n);
    };
    spread(xs, min.x - E, min.x - 10, 8);
    spread(xs, min.x - 10, min.x, 10);
    spread(xs, min.x, max.x, Math.max(2, Math.ceil((max.x - min.x) / 1.5)));
    spread(xs, max.x, max.x + 10, 10);
    spread(xs, max.x + 10, max.x + E, 8);
    spread(zs, min.y - E, min.y - 10, 8);
    spread(zs, min.y - 10, min.y, 10);
    spread(zs, min.y, max.y, Math.max(2, Math.ceil((max.y - min.y) / 1.5)));
    spread(zs, max.y, max.y + 10, 10);
    spread(zs, max.y + 10, max.y + E, 8);
    const X = [...xs].sort((p, q) => p - q);
    const Z = [...zs].sort((p, q) => p - q);
    for (let i = 0; i + 1 < X.length; i++)
      for (let j = 0; j + 1 < Z.length; j++) {
        const cx = (X[i] + X[i + 1]) / 2;
        const cz = (Z[j] + Z[j + 1]) / 2;
        if (cx > min.x && cx < max.x && cz > min.y && cz < max.y) continue;
        const p = [V(X[i], 0, Z[j]), V(X[i + 1], 0, Z[j]), V(X[i + 1], 0, Z[j + 1]), V(X[i], 0, Z[j + 1])].map((q) => q.setY(outer(q.x, q.z) - 0.01));
        faceTri(mb, 'l.far', p[0], p[1], p[2], UP, UX, UZ);
        faceTri(mb, 'l.far', p[0], p[2], p[3], UP, UX, UZ);
      }
    const R = 420;
    const cx = (min.x + max.x) / 2;
    const cz = (min.y + max.y) / 2;
    mb.quad('l.far', V(cx - R, base - 0.03, cz - R), V(cx - R, base - 0.03, cz + R), V(cx + R, base - 0.03, cz + R), V(cx + R, base - 0.03, cz - R), UX, UZ);
  }

  // ---- 道路（辺ごとの坂）と縁石 ----
  for (const s of inp.roadSides) {
    const w = inp.roadWidths[s] ?? 6;
    const horiz = s === 'top' || s === 'bottom';
    const out = s === 'top' ? V(0, 0, -1) : s === 'bottom' ? V(0, 0, 1) : s === 'left' ? V(-1, 0, 0) : V(1, 0, 0);
    const edge = s === 'top' ? min.y : s === 'bottom' ? max.y : s === 'left' ? min.x : max.x;
    const a0 = horiz ? min.x : min.y;
    const a1 = horiz ? max.x : max.y;
    const RL = s === rd ? 150 : 70;
    const as: number[] = [];
    for (let a = a0 - RL; a < a0 - 20; a += 10) as.push(a);
    for (let a = a0 - 20; a < a0; a += 2) as.push(a);
    const nIn = Math.max(2, Math.ceil((a1 - a0) / 1));
    for (let k = 0; k <= nIn; k++) as.push(a0 + ((a1 - a0) * k) / nIn);
    for (let a = a1 + 2; a <= a1 + 20; a += 2) as.push(a);
    for (let a = a1 + 30; a <= a1 + RL; a += 10) as.push(a);
    const at = (a: number, d: number, y: number) => (horiz ? V(a, y, edge) : V(edge, y, a)).addScaledVector(out, d);
    const ry = (a: number) => (horiz ? roadH(s, a, edge) : roadH(s, edge, a));
    for (let k = 0; k + 1 < as.length; k++) {
      const y0 = ry(as[k]) + 0.006;
      const y1 = ry(as[k + 1]) + 0.006;
      faceQuad(mb, 'l.road', at(as[k], 0, y0), at(as[k + 1], 0, y1), at(as[k + 1], CURB + w, y1), at(as[k], CURB + w, y0), UP);
    }
    // 縁石: 敷地の辺に沿って（幅 20 cm・高さ 12 cm）。図面の段が道路の際まで下りてくる所は、段の幅だけ切り下げる
    // （縁石がいちばん下の段の上に掛かり、またいで上がる形になる）。globalThis.__NO_CURB_CUT = true で切り下げない
    const cuts = (globalThis as { __NO_CURB_CUT?: boolean }).__NO_CURB_CUT ? [] : (inp.steps?.rects ?? []).flatMap((r): [number, number][] => {
      const reach = s === 'top' ? min.y - r.z0 : s === 'bottom' ? r.z1 - max.y : s === 'left' ? min.x - r.x0 : r.x1 - max.x;
      return reach > -0.02 ? [horiz ? [r.x0, r.x1] : [r.z0, r.z1]] : [];
    });
    const FLUSH = 0.02;
    const curbAt = (a: number) => (cuts.some(([p, q]) => a > p && a < q) ? FLUSH : 0.12);
    const cs = [...as.filter((a) => a > a0 - 0.01 && a < a1 + 0.01), ...cuts.flat().filter((a) => a > a0 && a < a1)].sort((p, q) => p - q);
    for (let k = 0; k + 1 < cs.length; k++) {
      if (cs[k + 1] - cs[k] < 1e-4) continue;
      const y0 = ry(cs[k]);
      const y1 = ry(cs[k + 1]);
      const h = curbAt((cs[k] + cs[k + 1]) / 2);
      faceQuad(mb, 'l.curb', at(cs[k], 0, y0 + h), at(cs[k + 1], 0, y1 + h), at(cs[k + 1], CURB, y1 + h), at(cs[k], CURB, y0 + h), UP);
      faceQuad(mb, 'l.curb', at(cs[k], CURB, y0), at(cs[k + 1], CURB, y1), at(cs[k + 1], CURB, y1 + h), at(cs[k], CURB, y0 + h), out);
    }
    // 切り下げの両脇の小口
    for (const a of new Set(cuts.flat())) {
      if (a <= a0 || a >= a1) continue;
      const [l, r] = [curbAt(a - 0.005), curbAt(a + 0.005)];
      if (l === r) continue;
      const y = ry(a);
      faceQuad(mb, 'l.curb', at(a, 0, y + FLUSH), at(a, CURB, y + FLUSH), at(a, CURB, y + 0.12), at(a, 0, y + 0.12), (horiz ? V(1, 0, 0) : V(0, 0, 1)).multiplyScalar(l > r ? 1 : -1));
    }
  }

  // ---- 擁壁 ----
  /**
   * 図面の段があるときの擁壁: 段の掘り込み・踊り場の縁の線で区切って作る。
   * 区切らないと、25cm おきの高さの間をつなぐ斜めの切れ端が、段の上に突き出る
   */
  const edgeWall: typeof wallAlong = (w, key, A, B, n, fA, fB, skip) => {
    if (!sr.length) return wallAlong(w, key, A, B, n, fA, fB, skip);
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const ts = [0, 1];
    for (const { r } of zones) {
      if (Math.abs(dx) > 1e-6) ts.push((r.x0 - A.x) / dx, (r.x1 - A.x) / dx);
      if (Math.abs(dz) > 1e-6) ts.push((r.z0 - A.z) / dz, (r.z1 - A.z) / dz);
    }
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return;
    const cut = ts.filter((v) => v >= 0 && v <= 1).sort((p, q) => p - q).filter((v, i, arr) => i === 0 || (v - arr[i - 1]) * len > 1e-3);
    const at = (v: number): [number, number] => [A.x + dx * v, A.z + dz * v];
    const hs = (v: number): [number, number] => {
      const [x, z] = at(v);
      return [fA(x + n.x * 0.04, z + n.z * 0.04), fB(x - n.x * 0.04, z - n.z * 0.04)];
    };
    type Part = { a: number; b: number; ok: boolean; sg: number; thick: number };
    const parts: Part[] = [];
    for (let i = 0; i + 1 < cut.length; i++) {
      const [a, b] = [cut[i], cut[i + 1]];
      const mid = hs((a + b) / 2);
      const part: Part = { a, b, ok: Math.abs(mid[0] - mid[1]) >= 0.06 && !skip?.(...at((a + b) / 2)), sg: mid[0] > mid[1] ? 1 : -1, thick: WALL_T };
      // 高い側の土が、すぐ先でまた低くなる所（段と駐車場の間の細い残り）: 天端が宙に出ないよう、厚みを残りの幅までにする
      for (const v of [0.1, 0.5, 0.9]) {
        const [hA, hB] = hs(a + (b - a) * v);
        if (Math.abs(hA - hB) < 0.06) continue;
        const [x, z] = at(a + (b - a) * v);
        const sg = hA > hB ? 1 : -1;
        for (let d = 0.06; d < part.thick; d += 0.02) {
          const [px, pz] = [x + n.x * sg * d, z + n.z * sg * d];
          if (!inside(px, pz)) break;
          if (ground(px, pz) < Math.max(hA, hB) - 0.1) part.thick = d - 0.02; // 低くなる手前まで（小口が反対の面に出ない）
        }
      }
      // 続きの擁壁は 1 枚につなぐ（つなぎ目の小口が、細い黒い線に見える）
      const last = parts[parts.length - 1];
      const e = Math.min(0.01, ((b - a) * len) / 4) / len;
      if (last?.ok && part.ok && last.sg === part.sg && Math.abs(last.thick - part.thick) < 0.03) {
        const [h0, h1] = [hs(a - e), hs(a + e)];
        if (Math.abs(h0[0] - h1[0]) < 0.06 && Math.abs(h0[1] - h1[1]) < 0.06) {
          last.b = b;
          last.thick = Math.min(last.thick, part.thick);
          continue;
        }
      }
      parts.push(part);
    }
    for (const q of parts) {
      const P = V(at(q.a)[0], 0, at(q.a)[1]);
      const Q = V(at(q.b)[0], 0, at(q.b)[1]);
      // 端の高さは、区切りの内側で測る（線の上は隣の区画に入る）
      const l = (q.b - q.a) * len;
      const e = Math.min(0.01, l / 4);
      const own = <T,>(f: (x: number, z: number) => T) => (x: number, z: number): T => {
        const u = ((x - P.x) * dx + (z - P.z) * dz) / len;
        const k = (Math.min(l - e, Math.max(e, u)) - u) / len;
        return f(x + dx * k, z + dz * k);
      };
      wallAlong(w, key, P, Q, n, own(fA), own(fB), skip && own(skip), 0.25, q.thick);
    }
  };
  const site = inp.poly && inp.poly.length >= 3 ? inp.poly : [V(min.x, 0, min.y), V(max.x, 0, min.y), V(max.x, 0, max.y), V(min.x, 0, max.y)];
  const cen = V((min.x + max.x) / 2, 0, (min.y + max.y) / 2);
  // 敷地の境界: 内 = 敷地の地面、外 = 道路の路面・隣地の地盤
  for (let i = 0; i < site.length; i++) {
    const A = site[i];
    const B = site[(i + 1) % site.length];
    const dir = B.clone().sub(A).setY(0);
    if (dir.lengthSq() < 1e-6) continue;
    dir.normalize();
    let nIn = V(-dir.z, 0, dir.x);
    const mid = A.clone().add(B).multiplyScalar(0.5);
    if (nIn.dot(cen.clone().sub(mid)) < 0) nIn = nIn.negate();
    const sd = sideOfOutward(-nIn.x, -nIn.z);
    const isRoad = inp.roadSides.has(sd);
    edgeWall(walls, wallKey(inp.retain === 'slope' ? 'rc' : inp.retain), A, B, nIn, (x, z) => ground(x, z), (x, z) => (isRoad ? roadH(sd, x, z) : nbH(sd, x, z)));
  }
  /** 図面の段・その足元に譲った所（区画の内側が、実際は段の区画）。その区画の縁の擁壁は立てない（段の区画の縁が受ける） */
  const given = (zn: Zone, x: number, z: number, ox: number, oz: number) => {
    if (!inp.steps) return false;
    // 段の区画どうしの境で、外側も段の下: 段の蹴込みと同じ面に擁壁が重なってちらつく
    if (/^z[dl]/.test(zn.key)) return !!inp.steps.under?.(ox, oz);
    // 高い側が段の下にある縁: 段の側面が低い地面まで下りているので、擁壁はいらない
    const inHigh = hOf(zn.key, x, z) >= ground(ox, oz);
    if (inp.steps.under?.(inHigh ? x : ox, inHigh ? z : oz)) return true;
    return /^z[dl]/.test(classify(x, z));
  };
  // 区画の縁（宅盤・アプローチ・駐車場・階段の両脇）: 内 = 区画の高さ、外 = 隣の地面
  for (const zn of zones) {
    const r = zn.r;
    const corners = [V(r.x0, 0, r.z0), V(r.x1, 0, r.z0), V(r.x1, 0, r.z1), V(r.x0, 0, r.z1)];
    for (let k = 0; k < 4; k++) {
      const A = corners[k];
      const B = corners[(k + 1) % 4];
      const dir = B.clone().sub(A).normalize();
      let nIn = V(-dir.z, 0, dir.x);
      const mid = A.clone().add(B).multiplyScalar(0.5);
      const rc = V((r.x0 + r.x1) / 2, 0, (r.z0 + r.z1) / 2);
      if (nIn.dot(rc.clone().sub(mid)) < 0) nIn = nIn.negate();
      // 階段の上の端（アプローチへつながる側）は、最後の段の蹴上と重なるので作らない
      if (zn.stairs && nIn.dot(V(-(rd === 'right' ? 1 : rd === 'left' ? -1 : 0), 0, -(rd === 'bottom' ? 1 : rd === 'top' ? -1 : 0))) < -0.5) continue;
      // 外側が敷地の外の所（敷地の境界に重なる辺）は、境界の擁壁に任せる
      // 地下の外壁に沿う辺は、地下の壁が土を受けるので作らない
      edgeWall(walls, wallKey(inp.retain === 'slope' ? 'rc' : inp.retain), A, B, nIn, (x, z) => hOf(zn.key, x, z), (x, z) => ground(x, z), (x, z) => given(zn, x + nIn.x * 0.04, z + nIn.z * 0.04, x - nIn.x * 0.12, z - nIn.z * 0.12) || !inside(x, z) || !inside(x - nIn.x * 0.12, z - nIn.z * 0.12) || hole(x - nIn.x * 0.12, z - nIn.z * 0.12) || hole(x + nIn.x * 0.12, z + nIn.z * 0.12));
    }
  }
  // 地下の車の出入口の前の舗装（車路）
  for (const c of bz?.cuts ?? []) {
    if (!c.pave) continue;
    const r = c.r;
    const y = (x: number, z: number) => ground(x, z) + 0.012;
    faceQuad(mb, 'l.driveway', V(r.x0, y(r.x0, r.z0), r.z0), V(r.x1, y(r.x1, r.z0), r.z0), V(r.x1, y(r.x1, r.z1), r.z1), V(r.x0, y(r.x0, r.z1), r.z1), UP);
  }
  // 段の線（敷地の四角で切る）: 両側の地面の差
  for (const s of t.steps ?? []) {
    if ((s.kind ?? 'rc') === 'slope') continue;
    const a = V(s.a.x / 1000, 0, s.a.y / 1000);
    const c = V(s.b.x / 1000, 0, s.b.y / 1000);
    const dir = c.clone().sub(a).normalize();
    // 線を両方へ延ばして四角で切る
    const far = 1000;
    const P = a.clone().addScaledVector(dir, -far);
    const Q = a.clone().addScaledVector(dir, far);
    let t0 = 0;
    let t1 = 1;
    const dx = Q.x - P.x;
    const dz = Q.z - P.z;
    for (const [p, q] of [
      [-dx, P.x - min.x],
      [dx, max.x - P.x],
      [-dz, P.z - min.y],
      [dz, max.y - P.z],
    ]) {
      if (Math.abs(p) < 1e-12) continue;
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
    if (t0 >= t1) continue;
    const A = P.clone().lerp(Q, t0);
    const B = P.clone().lerp(Q, t1);
    // A 側の向き = 線の + 側（stepSide が +1 の側）
    let n = V(-dir.z, 0, dir.x);
    const probe = A.clone().add(B).multiplyScalar(0.5).addScaledVector(n, 0.5);
    if (stepSide(s, probe.x * 1000, probe.z * 1000) < 0) n = n.negate();
    edgeWall(walls, wallKey(s.kind), A, B, n, (x, z) => ground(x, z), (x, z) => ground(x, z), (x, z) => !inside(x + n.x * 0.12, z + n.z * 0.12) || !inside(x - n.x * 0.12, z - n.z * 0.12));
  }

  // ---- 玄関の階段・スロープと、平らなアプローチ ----
  if (flatApproach) {
    const r = flatApproach;
    if (r.x1 - r.x0 > 0.05 && r.z1 - r.z0 > 0.05) faceQuad(mb, 'l.approach', V(r.x0, ay + 0.018, r.z0), V(r.x1, ay + 0.018, r.z0), V(r.x1, ay + 0.018, r.z1), V(r.x0, ay + 0.018, r.z1), UP);
  }
  // 段の下の平らな所（アプローチと同じ仕上げ）
  for (const c of inp.steps?.landings ?? []) {
    const r = c.r;
    if (r.x1 - r.x0 > 0.1 && r.z1 - r.z0 > 0.1) faceQuad(mb, 'l.approach', V(r.x0, c.y + 0.016, r.z0), V(r.x1, c.y + 0.016, r.z0), V(r.x1, c.y + 0.016, r.z1), V(r.x0, c.y + 0.016, r.z1), UP);
  }
  if (stairsRect && inp.approach) {
    const r = stairsRect;
    /** 道路の路面（階段の下の端）と、上がりきった帯の高さ ay との差 */
    const ry = stairDiff;
    const along = rd === 'top' || rd === 'bottom';
    // 道路側の端から建物側へ
    const runLen = along ? r.z1 - r.z0 : r.x1 - r.x0;
    const fromRoad = (d0: number, d1: number): Rect => {
      if (rd === 'top') return { ...r, z0: r.z0 + d0, z1: r.z0 + d1 };
      if (rd === 'bottom') return { ...r, z0: r.z1 - d1, z1: r.z1 - d0 };
      if (rd === 'left') return { ...r, x0: r.x0 + d0, x1: r.x0 + d1 };
      return { ...r, x0: r.x1 - d1, x1: r.x1 - d0 };
    };
    const yLow = ay + Math.min(ry, 0) - 0.02;
    if (inp.approachKind === 'ramp') {
      const q0 = fromRoad(0, runLen);
      const p = rd === 'top' ? [V(q0.x0, ry + 0.02, q0.z0), V(q0.x1, ry + 0.02, q0.z0), V(q0.x1, 0.02, q0.z1), V(q0.x0, 0.02, q0.z1)] : rd === 'bottom' ? [V(q0.x0, 0.02, q0.z0), V(q0.x1, 0.02, q0.z0), V(q0.x1, ry + 0.02, q0.z1), V(q0.x0, ry + 0.02, q0.z1)] : rd === 'left' ? [V(q0.x0, ry + 0.02, q0.z0), V(q0.x1, 0.02, q0.z0), V(q0.x1, 0.02, q0.z1), V(q0.x0, ry + 0.02, q0.z1)] : [V(q0.x0, 0.02, q0.z0), V(q0.x1, ry + 0.02, q0.z0), V(q0.x1, ry + 0.02, q0.z1), V(q0.x0, 0.02, q0.z1)];
      if (ay) for (const q of p) q.y += ay;
      faceQuad(walls, 'l.approach', p[0], p[1], p[2], p[3], UP);
    } else {
      const sc = stepCount(ry * 1000);
      const n = Math.max(1, sc.n);
      const tread = runLen / n;
      const riser = Math.abs(ry) / n;
      for (let i = 0; i < n; i++) {
        const top = ay + (ry < 0 ? ry + riser * (i + 1) : ry - riser * (i + 1));
        const q = fromRoad(i * tread, (i + 1) * tread);
        walls.aabb('l.approach', V(q.x0, yLow, q.z0), V(q.x1, Math.max(top, yLow + 0.02), q.z1));
      }
    }
  }

  // ---- 掘り込み車庫の屋根（道路の高さの駐車場に） ----
  if (t.garageRoof && inp.parkingAtRoad && inp.parking && parkingY < -0.5) {
    const r = inp.parking;
    const top = Math.max(0, parkingY + 2.5);
    walls.aabb('l.retain', V(r.x0 - 0.15, top - 0.25, r.z0 - 0.15), V(r.x1 + 0.15, top, r.z1 + 0.15));
  }

  const height = (x: number, z: number) => (inside(x, z) ? ground(x, z) : outer(x, z));
  return { height, outer, inside, roadY: roadMidY, parkingY };
}
