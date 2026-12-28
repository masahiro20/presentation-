/**
 * 屋根の軒先の外形（three 非依存）。
 *
 * 片流れの屋根は、塊（階の外形のうち上の階が載らない範囲のつながった所）ごとに 1 枚の面。
 * これまでは塊を四角形に分け、四角形ごとに軒を出して張っていたので、入隅・斜めの角・外形の小さな段で
 * 鼻隠しが切れたり、軒先が壁の段どおりに段になったり、継ぎ目に点線が出たりしていた。
 * ここでは塊の升目から「軒先の外形」を 1 つの多角形（穴あり）として求める:
 *   1. 外形の小さな段（既定 300mm 未満）は、外側の線に合わせて軒先をまっすぐ通す（壁はそのまま。段のぶん軒が深くなる）
 *   2. 外に面する辺は軒・けらばの出だけ外へ、上の階に取り付く辺は壁の位置で止める。出隅は角まで回す
 *   3. 斜めの外壁（隅切り・振れた棟）は、壁に平行な線で切り落とす。外形の先へ伸びる袖壁があれば、その先端まで覆う
 * 上面・下面・鼻隠しは、この外形から作る（scene/roof.ts）。外形の辺 = 鼻隠しなので、角で切れない。
 */
import type { RoofHigh, Vec2 } from './types';
import { insideLoops } from './geometry';
import { rectsOutline, type Rect } from './rects';

export interface FootprintInput {
  /** 屋根の升目の座標（mm。core/roofGrid） */
  xs: number[];
  zs: number[];
  /** この塊の升目 */
  cmask: Uint8Array;
  /** 上の階の升目（取り付く辺の判定） */
  maskUpper: Uint8Array;
  /** この階の屋根の範囲の輪郭（建物の中の境・斜めの辺の判定） */
  polys: Vec2[][];
  /** 外に面する辺の出（mm。図面の上 n・右 e・下 s・左 w） */
  out: Record<RoofHigh, number>;
  /** 辺の位置（n・s は y、e・w は x。mm）で出を変えるとき。無ければ out */
  outAt?: (side: RoofHigh, c: number) => number;
  /** 上の階に取り付く辺の出（mm。ふつう 0 = 上の階の壁芯で止める） */
  attach: number;
  /** 建物の中の境（屋根なしのバルコニーとの境）の出（mm） */
  inner: number;
  /** これ未満の段（mm）は軒先をまっすぐ通す。0 = ならさない */
  jog: number;
  /** 斜めの辺の、壁芯から軒先までの出（mm） */
  diagOff: number;
  /** 外壁の線（外形の先へ伸びる袖壁を探す） */
  sleeves?: { a: Vec2; b: Vec2 }[];
  /** 袖壁の厚みの半分（mm）。袖壁の先端の角まで屋根で覆う */
  sleeveHalf?: number;
}

export interface Footprint {
  /** 軒先の外形（外周と穴。向きは不定） */
  loops: Vec2[][];
  /** この屋根の下に入る袖壁（外形の先へ伸びる外壁の区間）。root = 付け根から壁に沿って 150mm 建物側へ入った点 */
  sleeves: { a: Vec2; b: Vec2; root: Vec2 }[];
  /** ならした段の升目の数 */
  smoothed: number;
  /** 切り落とした斜めの辺の数 */
  cuts: number;
}

/** 斜めの辺で切り落とす箱: 辺 a → b に沿う t（mm）が t0〜t1、外向きの距離 d が d0〜d1 の範囲 */
export interface DiagCut {
  a: Vec2;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  t0: number;
  t1: number;
  d0: number;
  d1: number;
}

const uniq = (vals: number[], tol: number): number[] => {
  const s = vals.slice().sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (!out.length || v - out[out.length - 1] > tol) out.push(v);
  return out;
};

/** 外形の斜めの辺（長さ 300 以上・縦横とも 30 以上振れている辺）。n は外向き */
export function diagonalEdges(polys: Vec2[][]): { a: Vec2; b: Vec2; ux: number; uy: number; nx: number; ny: number; L: number }[] {
  const out: { a: Vec2; b: Vec2; ux: number; uy: number; nx: number; ny: number; L: number }[] = [];
  for (const l of polys)
    for (let i = 0; i < l.length; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L = Math.hypot(dx, dy);
      if (L < 300 || Math.abs(dx) < 30 || Math.abs(dy) < 30) continue;
      const ux = dx / L;
      const uy = dy / L;
      let nx = -uy;
      let ny = ux;
      if (insideLoops({ x: (a.x + b.x) / 2 + nx * 80, y: (a.y + b.y) / 2 + ny * 80 }, polys)) [nx, ny] = [-nx, -ny];
      out.push({ a, b, ux, uy, nx, ny, L });
    }
  return out;
}

/**
 * 斜めの辺ごとの切り落とす箱。切り落とす側に建物が入るとき（ギザギザの外形の短い斜めの辺など）は切らない。
 * 外形の先へ伸びる外壁（袖壁）の先端が切り落とす側にあれば、その先端まで軒先の線を外へ送る
 */
export function diagCuts(
  polys: Vec2[][],
  diagOff: number,
  maxOut: number,
  sleeves: { a: Vec2; b: Vec2 }[] = [],
  sleeveHalf = 0,
  /** 切り落としてはいけない所（既定 = 外形の中）。塊ごとに架けるときは「この塊の屋根の升目」だけにする（上の階の載る所・ほかの塊は切っても困らない） */
  solid: (p: Vec2) => boolean = (p) => insideLoops(p, polys),
): DiagCut[] {
  const cuts: DiagCut[] = [];
  for (const e of diagonalEdges(polys)) {
    const depth = (Math.abs(e.b.x - e.a.x) * Math.abs(e.b.y - e.a.y)) / e.L;
    // 袖壁の先端（外形の外・この辺の前）
    let shift = 0;
    for (const s of sleeves)
      for (const p of [s.a, s.b]) {
        const t = (p.x - e.a.x) * e.ux + (p.y - e.a.y) * e.uy;
        const d = (p.x - e.a.x) * e.nx + (p.y - e.a.y) * e.ny;
        if (d > 30 && d < depth + 300 && t > -700 && t < e.L + 700 && !insideLoops({ x: p.x - e.nx * 20, y: p.y - e.ny * 20 }, polys)) shift = Math.max(shift, d + sleeveHalf);
      }
    // 端が出隅なら、隣の辺の軒との取り合いまで箱を延ばす。入隅の端は辺の端で止める（その先は建物）。
    // 入隅でも、その先が上の階の載る所・ほかの塊なら（solid でなければ）延ばす
    const convex = (p: Vec2, dir: number) => !solid({ x: p.x + e.ux * dir * 150 - e.nx * 20, y: p.y + e.uy * dir * 150 - e.ny * 20 });
    const M = maxOut * 1.5 + 300 + shift * 2;
    const t0 = convex(e.a, -1) ? -M : 0;
    const t1 = convex(e.b, 1) ? e.L + M : e.L;
    const d0 = diagOff + shift;
    const d1 = d0 + depth + 900 + maxOut * 1.5;
    // 切り落とす側に建物があれば切らない
    let bad = false;
    for (let i = 0; i <= 12 && !bad; i++)
      for (let j = 0; j <= 8; j++) {
        const t = t0 + ((t1 - t0) * i) / 12;
        const d = Math.max(60, shift + 60) + ((d1 - Math.max(60, shift + 60)) * j) / 8;
        if (solid({ x: e.a.x + e.ux * t + e.nx * d, y: e.a.y + e.uy * t + e.ny * d })) {
          bad = true;
          break;
        }
      }
    if (bad) continue;
    cuts.push({ a: e.a, ux: e.ux, uy: e.uy, nx: e.nx, ny: e.ny, t0, t1, d0, d1 });
  }
  return cuts;
}

/**
 * 外形の輪のうち、箱の中へ出っ張った所（升目の階段・角）を、箱の手前の辺（d = d0）に沿う弦で置き換える。
 * 手前の辺から入って手前の辺から出る出っ張りだけを切る（横や奥から入る輪はそのまま）
 */
export function cutLoop(loop: Vec2[], c: DiagCut): { loop: Vec2[]; cut: boolean } {
  const n = loop.length;
  const tOf = (p: Vec2) => (p.x - c.a.x) * c.ux + (p.y - c.a.y) * c.uy;
  const dOf = (p: Vec2) => (p.x - c.a.x) * c.nx + (p.y - c.a.y) * c.ny;
  const eps = 0.01;
  const isIn = loop.map((p) => {
    const t = tOf(p);
    const d = dOf(p);
    return d > c.d0 + eps && d < c.d1 && t > c.t0 && t < c.t1;
  });
  if (!isIn.some(Boolean) || isIn.every(Boolean)) return { loop, cut: false };
  const cross = (p: Vec2, q: Vec2): Vec2 | null => {
    const dp = dOf(p);
    const dq = dOf(q);
    if (dp > c.d0 + eps === dq > c.d0 + eps) return null;
    const k = (c.d0 - dp) / (dq - dp);
    const x = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
    const t = tOf(x);
    return t >= c.t0 - eps && t <= c.t1 + eps ? x : null;
  };
  const out: Vec2[] = [];
  let cut = false;
  // 箱の外の頂点から歩き始める
  const start = isIn.findIndex((v) => !v);
  for (let k = 0; k < n; ) {
    const i = (start + k) % n;
    if (!isIn[i]) {
      out.push(loop[i]);
      k++;
      continue;
    }
    // 出っ張り: i から箱の中の頂点が続く間
    let m = 0;
    while (k + m < n && isIn[(start + k + m) % n]) m++;
    const prev = loop[(i + n - 1) % n];
    const last = loop[(start + k + m - 1) % n];
    const next = loop[(start + k + m) % n];
    const E = cross(prev, loop[i]);
    const X = cross(last, next);
    if (E && X) {
      if (Math.hypot(E.x - prev.x, E.y - prev.y) > eps) out.push(E);
      if (Math.hypot(X.x - next.x, X.y - next.y) > eps && Math.hypot(X.x - E.x, X.y - E.y) > eps) out.push(X);
      cut = true;
    } else {
      for (let q = 0; q < m; q++) out.push(loop[(start + k + q) % n]);
    }
    k += m;
  }
  return out.length >= 3 ? { loop: out, cut } : { loop, cut: false };
}

/**
 * 外形の小さな段をならす: 幅が jog 未満の升目の列（行）で、屋根の升目に接して空いている所が、
 * その列の続きで屋根になっているなら（= 軒先がそこで jog 未満だけ段になる）、空いている所も屋根にする。
 * 返り値 = 屋根にした升目の数
 */
export function smoothJogs(xs: number[], zs: number[], mask: Uint8Array, fillable: (i: number, j: number) => boolean, jog: number): number {
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  if (jog <= 0 || nx <= 0 || nz <= 0) return 0;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz ? 0 : mask[j * nx + i]);
  let total = 0;
  for (let iter = 0; iter < 8; iter++) {
    let filled = 0;
    // 細い列（x 方向の段）
    for (let i = 0; i < nx; i++) {
      if (xs[i + 1] - xs[i] >= jog) continue;
      for (const side of [-1, 1]) {
        let j = 0;
        while (j < nz) {
          const ok = (jj: number) => !at(i, jj) && at(i + side, jj) === 1 && fillable(i, jj);
          if (!ok(j)) {
            j++;
            continue;
          }
          let k = j;
          while (k + 1 < nz && ok(k + 1)) k++;
          if (at(i, j - 1) || at(i, k + 1)) {
            for (let q = j; q <= k; q++) mask[q * nx + i] = 1;
            filled += k - j + 1;
          }
          j = k + 1;
        }
      }
    }
    // 細い行（y 方向の段）
    for (let j = 0; j < nz; j++) {
      if (zs[j + 1] - zs[j] >= jog) continue;
      for (const side of [-1, 1]) {
        let i = 0;
        while (i < nx) {
          const ok = (ii: number) => !at(ii, j) && at(ii, j + side) === 1 && fillable(ii, j);
          if (!ok(i)) {
            i++;
            continue;
          }
          let k = i;
          while (k + 1 < nx && ok(k + 1)) k++;
          if (at(i - 1, j) || at(k + 1, j)) {
            for (let q = i; q <= k; q++) mask[j * nx + q] = 1;
            filled += k - i + 1;
          }
          i = k + 1;
        }
      }
    }
    total += filled;
    if (!filled) break;
  }
  return total;
}

/** 四角形の集まり（重なってよい）を、座標を圧縮した升目に塗って、重ならない四角形にまとめ直す。skip の升目は塗らない */
export function unionRects(rects: Rect[], skip?: (x: number, y: number) => boolean): Rect[] {
  const X = uniq(rects.flatMap((r) => [r.minX, r.maxX]), 0.5);
  const Y = uniq(rects.flatMap((r) => [r.minY, r.maxY]), 0.5);
  const nx = X.length - 1;
  const ny = Y.length - 1;
  if (nx <= 0 || ny <= 0) return [];
  const m = new Uint8Array(nx * ny);
  const idx = (axis: number[], v: number) => {
    let best = 0;
    for (let i = 1; i < axis.length; i++) if (Math.abs(axis[i] - v) < Math.abs(axis[best] - v)) best = i;
    return best;
  };
  for (const r of rects) {
    const i0 = idx(X, r.minX);
    const i1 = idx(X, r.maxX);
    const j0 = idx(Y, r.minY);
    const j1 = idx(Y, r.maxY);
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) m[j * nx + i] = 1;
  }
  if (skip) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (m[j * nx + i] && skip((X[i] + X[i + 1]) / 2, (Y[j] + Y[j + 1]) / 2)) m[j * nx + i] = 0;
  const runs: { j0: number; j1: number; i0: number; i1: number }[] = [];
  for (let j = 0; j < ny; j++) {
    let i = 0;
    while (i < nx) {
      if (!m[j * nx + i]) {
        i++;
        continue;
      }
      let k = i;
      while (k + 1 < nx && m[j * nx + k + 1]) k++;
      const prev = runs.find((r) => r.j1 === j - 1 && r.i0 === i && r.i1 === k);
      if (prev) prev.j1 = j;
      else runs.push({ j0: j, j1: j, i0: i, i1: k });
      i = k + 1;
    }
  }
  return runs.map((r) => ({ minX: X[r.i0], maxX: X[r.i1 + 1], minY: Y[r.j0], maxY: Y[r.j1 + 1] }));
}

/**
 * 袖壁: 外壁の線のうち、外形の先へ伸びて両側とも建物の外にある区間（長さ 150〜2000mm）。
 * root = 付け根から壁に沿って 150mm 建物側へ入った点（どの屋根の塊の下かを決める）。付け根の無い壁（庭の塀など）は袖壁にしない
 */
export function sleeveParts(polys: Vec2[][], walls: { a: Vec2; b: Vec2 }[]): { a: Vec2; b: Vec2; root: Vec2 }[] {
  const out: { a: Vec2; b: Vec2; root: Vec2 }[] = [];
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 150) continue;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const at = (t: number): Vec2 => ({ x: w.a.x + ux * t, y: w.a.y + uy * t });
    const free = (t: number) => {
      const p = at(t);
      return !insideLoops({ x: p.x - uy * 90, y: p.y + ux * 90 }, polys) && !insideLoops({ x: p.x + uy * 90, y: p.y - ux * 90 }, polys);
    };
    const n = Math.max(1, Math.ceil(L / 50));
    let t0: number | null = null;
    for (let k = 0; k <= n; k++) {
      const ok = k < n && free((L * (k + 0.5)) / n);
      if (ok && t0 == null) t0 = (L * k) / n;
      if (!ok && t0 != null) {
        const t1 = (L * k) / n;
        const len = t1 - t0;
        // 付け根: 区間の端のうち、壁がその先も続いている側
        const root = t0 > 1 ? at(t0 - 150) : t1 < L - 1 ? at(t1 + 150) : null;
        if (root && len >= 150 && len <= 2000) out.push({ a: at(t0), b: at(t1), root });
        t0 = null;
      }
    }
  }
  return out;
}

/** 軒先の外形（mm） */
/** 斜めの辺の格子で外形の外に入れた升目を残す、升目の中心から斜めの辺までの距離（mm。core/roofGrid の 70cm に升目の半分を足した程度） */
const FAR_CELL = 1000;

export function shedFootprint(o: FootprintInput): Footprint {
  const { xs, zs, polys } = o;
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  if (nx <= 0 || nz <= 0) return { loops: [], sleeves: [], smoothed: 0, cuts: 0 };
  const mask = o.cmask.slice();
  const diagsAll = diagonalEdges(polys);
  // 斜めの辺の格子で外形の外に入れた升目（core/roofGrid の「振れた辺の外 70cm まで」）のうち、升目の中心が斜めの辺から
  // 遠い物は落とす。斜めの壁の先が上の階の角に取り付く所では、斜めの辺の端の先の升目が大きく（2〜3m）、1 点が近いだけで
  // 丸ごと屋根になり、切り落としの箱にも収まらずに、斜めの壁から何 m も外まで下屋が張り出していた
  const segDist = (p: Vec2, e: (typeof diagsAll)[number]) => {
    const t = Math.max(0, Math.min(e.L, (p.x - e.a.x) * e.ux + (p.y - e.a.y) * e.uy));
    return Math.hypot(e.a.x + e.ux * t - p.x, e.a.y + e.uy * t - p.y);
  };
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      if (!mask[j * nx + i]) continue;
      const c = { x: (xs[i] + xs[i + 1]) / 2, y: (zs[j] + zs[j + 1]) / 2 };
      if (insideLoops(c, polys)) continue;
      if (!diagsAll.some((e) => segDist(c, e) <= FAR_CELL)) mask[j * nx + i] = 0;
    }
  const upperAt = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && o.maskUpper[j * nx + i] === 1;
  const center = (i: number, j: number): Vec2 => ({ x: (xs[i] + xs[i + 1]) / 2, y: (zs[j] + zs[j + 1]) / 2 });
  const diags = diagonalEdges(polys);
  const nearDiag = (i: number, j: number) => diags.some((e) => Math.max(e.a.x, e.b.x) > xs[i] - 50 && Math.min(e.a.x, e.b.x) < xs[i + 1] + 50 && Math.max(e.a.y, e.b.y) > zs[j] - 50 && Math.min(e.a.y, e.b.y) < zs[j + 1] + 50);
  // 1. 小さな段をならす（上の階・建物の中の屋根なしの所・斜めの辺のそばは埋めない）
  const smoothed = smoothJogs(xs, zs, mask, (i, j) => !upperAt(i, j) && !nearDiag(i, j) && !insideLoops(center(i, j), polys), o.jog);
  // 2. 升目ごとに、屋根でない隣の向きへ出の帯を足す（出隅は角の四角も）
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && mask[j * nx + i] === 1;
  const offOf = (i: number, j: number, side: RoofHigh, c: number): number => {
    if (at(i, j)) return 0;
    if (upperAt(i, j)) return o.attach;
    if (i >= 0 && j >= 0 && i < nx && j < nz && insideLoops(center(i, j), polys)) return o.inner;
    return o.outAt ? o.outAt(side, c) : o.out[side];
  };
  const rects: Rect[] = [];
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      if (!mask[j * nx + i]) continue;
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const y0 = zs[j];
      const y1 = zs[j + 1];
      rects.push({ minX: x0, maxX: x1, minY: y0, maxY: y1 });
      const n = offOf(i, j - 1, 'n', y0);
      const s = offOf(i, j + 1, 's', y1);
      const w = offOf(i - 1, j, 'w', x0);
      const e = offOf(i + 1, j, 'e', x1);
      if (n > 0) rects.push({ minX: x0, maxX: x1, minY: y0 - n, maxY: y0 });
      if (s > 0) rects.push({ minX: x0, maxX: x1, minY: y1, maxY: y1 + s });
      if (w > 0) rects.push({ minX: x0 - w, maxX: x0, minY: y0, maxY: y1 });
      if (e > 0) rects.push({ minX: x1, maxX: x1 + e, minY: y0, maxY: y1 });
      // 出隅（両方の隣が屋根でない角）
      if (n > 0 && w > 0 && !at(i - 1, j - 1)) rects.push({ minX: x0 - w, maxX: x0, minY: y0 - n, maxY: y0 });
      if (n > 0 && e > 0 && !at(i + 1, j - 1)) rects.push({ minX: x1, maxX: x1 + e, minY: y0 - n, maxY: y0 });
      if (s > 0 && w > 0 && !at(i - 1, j + 1)) rects.push({ minX: x0 - w, maxX: x0, minY: y1, maxY: y1 + s });
      if (s > 0 && e > 0 && !at(i + 1, j + 1)) rects.push({ minX: x1, maxX: x1 + e, minY: y1, maxY: y1 + s });
    }
  if (!rects.length) return { loops: [], sleeves: [], smoothed, cuts: 0 };
  const cellOf = (axis: number[], v: number) => {
    for (let i = 0; i + 1 < axis.length; i++) if (v >= axis[i] && v < axis[i + 1]) return i;
    return -1;
  };
  // 袖壁（外形の先へ伸びる外壁）: 付け根がこの塊の下にある物は、先端まで屋根で覆う（壁の面より 15mm 外まで）
  const compAt = (x: number, y: number) => {
    const i = cellOf(xs, x);
    const j = cellOf(zs, y);
    return i >= 0 && j >= 0 && o.cmask[j * nx + i] === 1;
  };
  const half = (o.sleeveHalf ?? 0) + 15;
  const sleeves = sleeveParts(polys, o.sleeves ?? []).filter((p) => {
    const L = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1;
    // 外壁の面から 150mm も出ない短い壁（柱型・壁の端の切れ残り）の上に、屋根の小さな出っ張りを作らない
    if (L < 150 + (o.sleeveHalf ?? 0) && !(globalThis as { __ROOF_SHORT_SLEEVE?: boolean }).__ROOF_SHORT_SLEEVE) return false;
    const px = (-(p.b.y - p.a.y) / L) * 60;
    const py = ((p.b.x - p.a.x) / L) * 60;
    return compAt(p.root.x + px, p.root.y + py) || compAt(p.root.x - px, p.root.y - py);
  });
  for (const p of sleeves) {
    if (Math.abs(p.a.x - p.b.x) > 5 && Math.abs(p.a.y - p.b.y) > 5) continue;
    // 先端（付け根と反対の端）は、壁の端の面の 15mm 外で止める。壁の厚みの半分まで足すと、壁の先に 10cm ほどの箱が載って見える。
    // 直交する壁がその端の芯に取り付くときだけ、角が欠けないように厚みの半分まで延ばす。globalThis.__NO_SLEEVE_TIP = true で元の動き
    const tipAtA = Math.hypot(p.root.x - p.a.x, p.root.y - p.a.y) > Math.hypot(p.root.x - p.b.x, p.root.y - p.b.y);
    const tip = tipAtA ? p.a : p.b;
    const horiz = Math.abs(p.a.y - p.b.y) <= 5;
    const corner = (o.sleeves ?? []).some((w) => (horiz ? Math.abs(w.a.x - w.b.x) <= 5 && Math.abs(w.a.x - tip.x) <= 5 : Math.abs(w.a.y - w.b.y) <= 5 && Math.abs(w.a.y - tip.y) <= 5) &&
      (Math.hypot(w.a.x - tip.x, w.a.y - tip.y) <= 100 || Math.hypot(w.b.x - tip.x, w.b.y - tip.y) <= 100));
    const end = corner || (globalThis as { __NO_SLEEVE_TIP?: boolean }).__NO_SLEEVE_TIP ? half : 15;
    const ea = tipAtA ? end : half;
    const eb = tipAtA ? half : end;
    const ext = (a: number, b: number) => (a <= b ? [a - ea, b + eb] : [b - eb, a + ea]);
    const [x0, x1] = horiz ? ext(p.a.x, p.b.x) : [Math.min(p.a.x, p.b.x) - half, Math.max(p.a.x, p.b.x) + half];
    const [y0, y1] = horiz ? [Math.min(p.a.y, p.b.y) - half, Math.max(p.a.y, p.b.y) + half] : ext(p.a.y, p.b.y);
    rects.push({ minX: x0, maxX: x1, minY: y0, maxY: y1 });
  }
  // 出の帯が上の階の中へ入り込まないように（深い軒を入隅に向けて出したとき）
  const inUpper = (x: number, y: number) => {
    const i = cellOf(xs, x);
    const j = cellOf(zs, y);
    return i >= 0 && j >= 0 && upperAt(i, j) && !at(i, j);
  };
  let loops = rectsOutline(unionRects(rects, o.attach > 0 ? undefined : inUpper));
  // 3. 斜めの辺で切り落とす
  let cuts = 0;
  const maxOut = Math.max(o.out.n, o.out.e, o.out.s, o.out.w, o.diagOff);
  // 切り落とす箱の中に建物があるかは、この塊の屋根の升目（外形の中にある物）で見る。上の階の載る所まで建物に数えると、
  // 上の階の脇から斜めに出る下屋で、入隅側の箱が上の階に掛かって切り落としごと取りやめになり、斜めの辺の格子に入れた升目が
  // 斜めの壁から何 m も外まで残っていた
  const solid = (p: Vec2) => compAt(p.x, p.y) && insideLoops(p, polys);
  const boxes = diagCuts(polys, o.diagOff, maxOut, sleeves, o.sleeveHalf ?? 0, solid);
  const done = new Set<DiagCut>();
  // 隣り合う斜めの辺の出っ張りが 1 つながりのときは、片方を切ってから、もう片方が切れるようになる。変わらなくなるまで回す
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const c of boxes) {
      let any = false;
      loops = loops.map((l) => {
        const r = cutLoop(l, c);
        if (r.cut) any = true;
        return r.loop;
      });
      if (any) {
        changed = true;
        done.add(c);
      }
    }
    if (!changed) break;
  }
  cuts = done.size;
  if (done.size) loops = loops.map(cleanLoop).filter((l) => l.length >= 3);
  return { loops, sleeves: sleeves.map((p) => ({ a: p.a, b: p.b, root: p.root })), smoothed, cuts };
}

/**
 * 切り落としたあとの輪の掃除: 重なった点・行って戻るだけの細いとげ（面積の無い折り返し）・一直線に並んだ点を除く。
 * 隣り合う斜めの辺の箱が、横から入る・出る出っ張りを順に切ると、同じ点を行き来するとげが残ることがある
 */
export function cleanLoop(loop: Vec2[]): Vec2[] {
  let l = loop.slice();
  for (let guard = 0; guard < 4 * loop.length && l.length >= 3; guard++) {
    const n = l.length;
    let hit = -1;
    for (let i = 0; i < n; i++) {
      const a = l[(i + n - 1) % n];
      const b = l[i];
      const c = l[(i + 1) % n];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) {
        hit = i;
        break;
      }
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const bcx = c.x - b.x;
      const bcy = c.y - b.y;
      const lab = Math.hypot(abx, aby);
      const lbc = Math.hypot(bcx, bcy);
      if (lbc < 0.5) continue;
      // b で向きが（ほぼ）変わらない・ちょうど折り返す: どちらも b は要らない
      if (Math.abs(abx * bcy - aby * bcx) / (lab * lbc) < 1e-4) {
        hit = i;
        break;
      }
    }
    if (hit < 0) break;
    l.splice(hit, 1);
  }
  return l;
}

/**
 * 軒先の外形のうち、外形（階の外形の輪）から limit（mm）より遠くへ出た頂点の数。
 * 斜めの辺の格子の升目が切り落としきれずに残った（軒先が何十 cm ものこぎりの歯・大きな張り出しになる）ことを見つける
 */
export function strayVertices(loops: Vec2[][], polys: Vec2[][], limit: number): number {
  let n = 0;
  for (const l of loops)
    for (const p of l) {
      if (insideLoops(p, polys)) continue;
      let best = Infinity;
      for (const q of polys)
        for (let i = 0; i < q.length && best > limit; i++) {
          const a = q[i];
          const b = q[(i + 1) % q.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
        }
      if (best > limit) n++;
    }
  return n;
}

/** 輪の集まりを、外周とその中の穴の組に分ける（入れ子の深さが偶数 = 外周） */
export function groupLoops(loops: Vec2[][]): { outer: Vec2[]; holes: Vec2[][] }[] {
  const inside = (p: Vec2, l: Vec2[]) => insideLoops(p, [l]);
  // 輪の中の点（辺の中点から少し内へ）ではなく、頂点 3 つの重心が外に出る凹みもあるので、最初の辺の中点で入れ子を数える
  const probe = (l: Vec2[]): Vec2 => ({ x: (l[0].x + l[1].x) / 2, y: (l[0].y + l[1].y) / 2 });
  const depth = loops.map((l, i) => loops.filter((m, k) => k !== i && inside(probe(l), m)).length);
  const out: { outer: Vec2[]; holes: Vec2[][] }[] = [];
  loops.forEach((l, i) => {
    if (depth[i] % 2 === 0) out.push({ outer: l, holes: [] });
  });
  loops.forEach((l, i) => {
    if (depth[i] % 2 === 0) return;
    // すぐ外の外周（この穴を含む外周のうち、入れ子がいちばん深いもの）
    let best = -1;
    loops.forEach((m, k) => {
      if (k === i || depth[k] % 2 !== 0 || !inside(probe(l), m)) return;
      if (best < 0 || depth[k] > depth[best]) best = k;
    });
    const g = out.find((x) => x.outer === loops[best]);
    if (g) g.holes.push(l);
  });
  return out;
}
