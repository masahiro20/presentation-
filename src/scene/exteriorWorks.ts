/**
 * 外構の決まり（landscape.ts から使う部品）
 *
 *  - 図面の車: 車 1 台ごとの区画（目地で割る）と、道路までの乗り入れ、車の量塊（無彩色）
 *  - 玄関アプローチ: ポーチの先から道路の際まで、建物を横切らない道筋でつなぐ
 *  - 窓・戸の前: 地面に近い大きな窓（掃き出し）と外に出る戸の前は、標準の駐車場・デッキでふさがない
 *
 * どれも「図面に描いてあればそのとおり、無ければ標準」。標準で置いた所は core/readiness の「外構」で要確認に出す。
 */
import * as THREE from 'three';
import { MeshBuilder, V } from './meshBuilder';
import type { BuildingMeta } from './building';

/** 図面の車の量塊の材料（materials.ts）。無彩色の明るいグレー: 建物より目立たせない */
export const PLAN_CAR_KEY = 'l.planCar';

/** 駐車 1 台の区画（m）: 長さ 5.4 × 幅 2.7 */
export const STALL_L = 5.4;
export const STALL_W = 2.7;
/** 区画から道路の際までの乗り入れを足す距離の上限 (m)。これより遠い車は、進入路が図面から決まらないので足さない */
export const DRIVE_GAP_MAX = 6;
/** アプローチの幅 (m) */
export const APPROACH_W = 1.3;
/** ポーチ（奥行 1.3 ＋ 段 0.4）の先。アプローチはここから始める (m) */
export const PORCH_REACH = 1.75;

type P2 = { x: number; z: number };

/** 点が多角形（x・z）の内側か */
export function inPoly(x: number, z: number, poly: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a.z > z !== c.z > z && x < ((c.x - a.x) * (z - a.z)) / (c.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** 点から多角形の縁までの距離 */
function edgeDist(x: number, z: number, poly: P2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - a.x - dx * u, z - a.z - dz * u));
  }
  return best;
}

/** 窓・戸の前の空けておく帯: 壁に沿った a〜b と、外向き n */
export interface OpeningZone {
  kind: 'entrance' | 'door' | 'window';
  a: THREE.Vector3;
  b: THREE.Vector3;
  n: THREE.Vector3;
}

/**
 * 地面の高さから外へ出入りする開口（玄関・勝手口・掃き出し窓）の前の帯。
 * 掃き出し窓 = 1 階の窓で、下端が床から 0.3m 以内・幅 1.2m 以上。勝手口 = 1 階の外形の辺の上にある開き戸・引戸（シャッターは除く）
 */
export function groundOpenings(meta: BuildingMeta): OpeningZone[] {
  const out: OpeningZone[] = [];
  const lv1 = meta.outlines.find((o) => o.level === 1);
  const fy = lv1?.y ?? 0.5;
  // 窓: 開口ごとにまとめる（障子 1 枚ずつ入っている）
  const groups = new Map<string, (typeof meta.sashes)[number][]>();
  for (const sh of meta.sashes) {
    if (sh.level !== 1) continue;
    const g = groups.get(sh.openingId);
    if (g) g.push(sh);
    else groups.set(sh.openingId, [sh]);
  }
  for (const g of groups.values()) {
    const n = g[0].outN.clone().setY(0);
    if (n.lengthSq() < 0.5) continue;
    n.normalize();
    const u = V(-n.z, 0, n.x);
    const pts = g.flatMap((sh) => sh.corners);
    const us = pts.map((q) => q.dot(u));
    const y0 = Math.min(...pts.map((q) => q.y));
    const u0 = Math.min(...us);
    const u1 = Math.max(...us);
    if (u1 - u0 < 1.2 || y0 - fy > 0.3) continue;
    const d = pts[0].dot(n);
    out.push({ kind: 'window', a: u.clone().multiplyScalar(u0).addScaledVector(n, d), b: u.clone().multiplyScalar(u1).addScaledVector(n, d), n });
  }
  const ent = meta.entrance;
  if (ent) {
    const n = V(ent.outward.x, 0, ent.outward.z).normalize();
    const u = V(-n.z, 0, n.x);
    const c = V(ent.pos.x, 0, ent.pos.z);
    out.push({ kind: 'entrance', a: c.clone().addScaledVector(u, -ent.width / 2), b: c.clone().addScaledVector(u, ent.width / 2), n });
  }
  // 勝手口: 1 階の外形の辺の上にある戸
  for (const d of meta.doors) {
    if (d.level !== 1 || d.kind === 'roll' || (ent && d.id === ent.openingId)) continue;
    for (const pl of lv1?.polys ?? []) {
      let area2 = 0;
      for (let i = 0, j = pl.length - 1; i < pl.length; j = i++) area2 += pl[j].x * pl[i].y - pl[i].x * pl[j].y;
      const sg = area2 > 0 ? 1 : -1;
      for (let i = 0; i < pl.length; i++) {
        const A = pl[i];
        const B = pl[(i + 1) % pl.length];
        const len = A.distanceTo(B);
        if (len < 0.3) continue;
        const ux = (B.x - A.x) / len;
        const uz = (B.y - A.y) / len;
        const t = (d.origin.x - A.x) * ux + (d.origin.z - A.y) * uz;
        const off = Math.abs((d.origin.x - A.x) * -uz + (d.origin.z - A.y) * ux);
        if (off > 0.25 || t < -0.05 || t > len + 0.05) continue;
        const n = V(uz * sg, 0, -ux * sg);
        const c = V(A.x + ux * t, 0, A.y + uz * t);
        const w = Math.max(0.6, d.width);
        out.push({ kind: 'door', a: c.clone().addScaledVector(V(ux, 0, uz), -w), b: c.clone().addScaledVector(V(ux, 0, uz), w), n });
      }
    }
  }
  return out;
}

/** 四角（x0〜x1・z0〜z1）が、開口の前の帯（奥行 depth）に掛かる長さ (m)。掛からなければ 0 */
export function zoneOverlap(z: OpeningZone, x0: number, x1: number, z0: number, z1: number, depth: number): number {
  const u = z.b.clone().sub(z.a);
  const L = u.length();
  if (L < 1e-6) return 0;
  u.normalize();
  // 帯の四角（壁の面の少し内側から、外へ depth）を軸に平行な四角で囲んで重なりを見る（帯は壁に沿うので、縦横の壁では正確）
  const p = [z.a.clone().addScaledVector(z.n, 0.05), z.b.clone().addScaledVector(z.n, 0.05), z.b.clone().addScaledVector(z.n, depth), z.a.clone().addScaledVector(z.n, depth)];
  const bx0 = Math.min(...p.map((q) => q.x));
  const bx1 = Math.max(...p.map((q) => q.x));
  const bz0 = Math.min(...p.map((q) => q.z));
  const bz1 = Math.max(...p.map((q) => q.z));
  const ox = Math.min(x1, bx1) - Math.max(x0, bx0);
  const oz = Math.min(z1, bz1) - Math.max(z0, bz0);
  if (ox <= 0.02 || oz <= 0.02) return 0;
  return Math.abs(u.x) > Math.abs(u.z) ? ox : oz;
}

/**
 * 玄関アプローチの道筋: ポーチの先（start）から、道路の際（goal の線）まで。0.25m の方眼を縦横にたどる最短の道
 * （曲がる回数が少ない方を選ぶ）。建物（blocked）と敷地の外は通らない。駐車の区画（slow）は、遠回りになるときだけ通る。
 * 戻り値は折れ点の列（始点・曲がり角・終点）。道が無ければ null
 */
export function routeApproach(o: {
  start: P2;
  /** 外へ出る最初の向き（玄関の外向き） */
  startDir: P2;
  min: P2;
  max: P2;
  /** 道路の向き（軸に平行な単位ベクトル） */
  road: P2;
  /** 敷地の形（分かるとき） */
  site?: P2[] | null;
  /** 建物（最下階の外形。0.3m 太らせて見る）とポーチの区画 */
  blocked: P2[][];
  /** 通りたくない所（駐車の区画・芝） */
  slow: { x0: number; x1: number; z0: number; z1: number }[];
}): P2[] | null {
  const G = 0.25;
  const nx = Math.max(2, Math.round((o.max.x - o.min.x) / G));
  const nz = Math.max(2, Math.round((o.max.z - o.min.z) / G));
  if (nx * nz > 40000) return null;
  const cx = (i: number) => o.min.x + (i + 0.5) * ((o.max.x - o.min.x) / nx);
  const cz = (j: number) => o.min.z + (j + 0.5) * ((o.max.z - o.min.z) / nz);
  const half = APPROACH_W / 2;
  const cost = new Float32Array(nx * nz);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const x = cx(i);
      const z = cz(j);
      let c = 1;
      // 道路の際の手前（幅の半分）は、敷地の縁に寄ってよい（道路へ出る所）
      const atRoad = o.road.x > 0 ? x > o.max.x - half - G : o.road.x < 0 ? x < o.min.x + half + G : o.road.z > 0 ? z > o.max.z - half - G : z < o.min.z + half + G;
      if (o.site && o.site.length >= 3 && (!inPoly(x, z, o.site) || (!atRoad && edgeDist(x, z, o.site) < half - 0.25))) c = Infinity;
      else if (!atRoad && (x < o.min.x + half - 0.1 || x > o.max.x - half + 0.1 || z < o.min.z + half - 0.1 || z > o.max.z - half + 0.1)) c = Infinity;
      else if (o.blocked.some((pl) => inPoly(x, z, pl) || edgeDist(x, z, pl) < half)) c = Infinity;
      else if (o.slow.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1)) c = 2.5;
      cost[i * nz + j] = c;
    }
  const cell = (p: P2): [number, number] => [Math.max(0, Math.min(nx - 1, Math.floor((p.x - o.min.x) / ((o.max.x - o.min.x) / nx)))), Math.max(0, Math.min(nz - 1, Math.floor((p.z - o.min.z) / ((o.max.z - o.min.z) / nz))))];
  const [si, sj] = cell(o.start);
  // ポーチのすぐ先が建物に掛かる（入隅の玄関）ことがあるので、始点だけは通れることにする
  cost[si * nz + sj] = 1;
  // 終点: 道路の向きへもう 1 マス進むと敷地を出るマス（敷地の四角の道路側の辺から 1.5m 以内。斜めの道路境界では、辺の手前で終わる）
  const di = o.road.x > 0 ? 1 : o.road.x < 0 ? -1 : 0;
  const dj = o.road.z > 0 ? 1 : o.road.z < 0 ? -1 : 0;
  const isGoal = (i: number, j: number) => {
    const ni = i + di;
    const nj = j + dj;
    if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) return true;
    const toEdge = di > 0 ? o.max.x - cx(i) : di < 0 ? cx(i) - o.min.x : dj > 0 ? o.max.z - cz(j) : cz(j) - o.min.z;
    return toEdge <= 1.5 && !!o.site && o.site.length >= 3 && !inPoly(cx(ni), cz(nj), o.site);
  };
  // 状態 = マス × 来た向き（4）。曲がるたびに 3 を足す（まっすぐな道を選ぶ）
  const DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const N = nx * nz * 4;
  const dist = new Float32Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const d0 = Math.abs(o.startDir.x) > Math.abs(o.startDir.z) ? (o.startDir.x > 0 ? 0 : 1) : o.startDir.z > 0 ? 2 : 3;
  const s0 = (si * nz + sj) * 4 + d0;
  dist[s0] = 0;
  // 小さな方眼なので、バケツ（0.5 刻み）の優先度付き待ち行列で足りる
  const buckets: number[][] = [];
  const push = (s: number, d: number) => {
    const k = Math.floor(d * 2);
    (buckets[k] ??= []).push(s);
  };
  push(s0, 0);
  let goal = -1;
  for (let k = 0; k < buckets.length && goal < 0; k++) {
    const b = buckets[k];
    if (!b) continue;
    for (let q = 0; q < b.length; q++) {
      const s = b[q];
      const d = dist[s];
      if (Math.floor(d * 2) !== k) continue;
      const dir = s & 3;
      const ij = s >> 2;
      const i = Math.floor(ij / nz);
      const j = ij % nz;
      if (isGoal(i, j)) {
        goal = s;
        break;
      }
      for (let nd = 0; nd < 4; nd++) {
        // 引き返さない
        if ((nd ^ 1) === dir && s !== s0) continue;
        const ni = i + DIRS[nd][0];
        const nj = j + DIRS[nd][1];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        const c = cost[ni * nz + nj];
        if (!Number.isFinite(c)) continue;
        const ndist = d + c + (nd === dir || s === s0 ? 0 : 3);
        const ns = (ni * nz + nj) * 4 + nd;
        if (ndist < dist[ns]) {
          dist[ns] = ndist;
          prev[ns] = s;
          push(ns, ndist);
        }
      }
    }
  }
  if (goal < 0) return null;
  const cells: [number, number, number][] = [];
  for (let s = goal; s >= 0; s = prev[s]) {
    const ij = s >> 2;
    cells.push([Math.floor(ij / nz), ij % nz, s & 3]);
  }
  cells.reverse();
  // 折れ点だけにする。始点はポーチの先そのもの、終点は敷地の際
  const pts: P2[] = [{ x: o.start.x, z: o.start.z }];
  for (let k = 1; k < cells.length - 1; k++) if (cells[k + 1][2] !== cells[k][2]) pts.push({ x: cx(cells[k][0]), z: cz(cells[k][1]) });
  const last = cells[cells.length - 1];
  pts.push({ x: o.road.x > 0 ? o.max.x : o.road.x < 0 ? o.min.x : cx(last[0]), z: o.road.z > 0 ? o.max.z : o.road.z < 0 ? o.min.z : cz(last[1]) });
  // 始点と最初の折れ点を縦横にそろえる（方眼の半マスのずれで斜めにならないように）
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    if (Math.abs(b.x - a.x) < Math.abs(b.z - a.z)) b.x = a.x;
    else b.z = a.z;
  }
  return pts.filter((p, k) => k === 0 || Math.hypot(p.x - pts[k - 1].x, p.z - pts[k - 1].z) > 0.05);
}

/** 折れ線（縦横）を、幅 w の四角の列にする。角は四角どうしを重ねてつなぐ */
export function routeRects(pts: P2[], w: number): { x0: number; x1: number; z0: number; z1: number }[] {
  const out: { x0: number; x1: number; z0: number; z1: number }[] = [];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    const h = w / 2;
    // 角では、次の区間の幅の分だけ伸ばす（L 字の外の角が欠けない）
    const extA = k > 1 ? h : 0;
    const extB = k < pts.length - 1 ? h : 0;
    if (Math.abs(b.x - a.x) > Math.abs(b.z - a.z)) {
      const s = Math.sign(b.x - a.x);
      out.push({ x0: Math.min(a.x - s * extA, b.x + s * extB), x1: Math.max(a.x - s * extA, b.x + s * extB), z0: a.z - h, z1: a.z + h });
    } else {
      const s = Math.sign(b.z - a.z);
      out.push({ x0: a.x - h, x1: a.x + h, z0: Math.min(a.z - s * extA, b.z + s * extB), z1: Math.max(a.z - s * extA, b.z + s * extB) });
    }
  }
  return out.filter((r) => r.x1 - r.x0 > 0.05 && r.z1 - r.z0 > 0.05);
}

/**
 * 図面の車の量塊: 角を丸めた箱 2 つ（車体・キャビン）と、窓の帯、タイヤ。色は無彩色の明るいグレー（建物より目立たせない）。
 * c = 車の中心（地面）、dir = 車の前後の向き
 */
export function buildPlanCar(mb: MeshBuilder, c: THREE.Vector3, dir: THREE.Vector3): void {
  const L = 4.5;
  const W = 1.76;
  const H = 1.5;
  const d = dir.clone().setY(0).normalize();
  mb.roundedBox(PLAN_CAR_KEY, c.clone().setY(c.y + 0.2), d, L, 0.64, W, 0.14, 1);
  mb.roundedBox(PLAN_CAR_KEY, c.clone().addScaledVector(d, -L * 0.06).setY(c.y + 0.8), d, L * 0.56, H - 0.84, W - 0.1, 0.16, 1);
  // 窓の帯: 前後（キャビンより少し長く、幅は内側）と、両横（キャビンより少し幅広く、長さは内側）。横から見ても車と分かる
  mb.box('x.carGlass', c.clone().addScaledVector(d, -L * 0.06).setY(c.y + 0.9), d, L * 0.58, H - 1.12, W - 0.34);
  mb.box('x.carGlass', c.clone().addScaledVector(d, -L * 0.06).setY(c.y + 0.9), d, L * 0.48, H - 1.12, W - 0.06);
  const side = V(d.z, 0, -d.x);
  for (const du of [-L * 0.31, L * 0.31]) for (const dv of [-W / 2 + 0.1, W / 2 - 0.1]) mb.box('x.tire', c.clone().addScaledVector(d, du).addScaledVector(side, dv).setY(c.y), d, 0.6, 0.5, 0.2);
}
