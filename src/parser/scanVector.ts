/**
 * 画像の図面（スキャン・画像で貼った図面）から線を起こして、CAD から出した PDF と同じ形（線・曲線・塗り）にする。
 *
 * 前の読み方（rasterWalls.ts）は太い線の帯だけを壁として拾うので、戸の弧・引戸の細い線・階段の段・設備の形は、描いてあっても読めなかった。
 * 線に起こせば、線のある図面のために育てた読み方（戸・階段・設備・部屋の分かれ方）をそのまま使える。
 *
 *  1. 墨だけを見る: 画素のいちばん明るい色（R・G・B の最大）を明るさとする。着色のマーカー・色の方眼は、1 つの色が明るいので消える
 *  2. 太い実線・黒い塗り → 縦横の帯は四角い塗り、残り（曲がった壁・黒い家具）は輪郭の多角形の塗り
 *  3. 細い線 → まわりより暗い細い所（塗りの上に描いた線も拾う）。文字の大きさの塊は除く
 *  4. 縦横に続く線は 1 本の線に。残りは 1 画素の太さまで細らせてたどり、直線と円弧にする
 */
import type { Vec2 } from '../core/types';
import type { RawCurve, RawFill, RawSegment } from './pdfExtract';
import { Grid, traceMask } from './raster';

export interface ScanVectors {
  segments: RawSegment[];
  curves: RawCurve[];
  fills: RawFill[];
  /** タイル・方眼の目地が並ぶ所の四角（線としては渡さない） */
  tiles: { x0: number; y0: number; x1: number; y1: number }[];
}

/** 決まりごとの切り替え（globalThis.__NO_SCAN_◯◯ = true で前の動き） */
const off = (name: 'HALF_WALL' | 'LOOSE' | 'BUTT' | 'FACE' | 'LOOSE_LINE' | 'MAIN_THICK'): boolean => !!(globalThis as Record<string, unknown>)[`__NO_SCAN_${name}`];

const INK = '#000000';
/** 壁・黒い塗りの色（黒の塗りは白抜きの相手・文字とまぎれるので、わずかに外した色にする） */
export const SCAN_FILL = '#404040';
/** 壁より厚い黒い塊（台所・食卓・車）の色 */
export const SCAN_BLOCK = '#1c1c1c';

/** にじんだ画像（線のふちがゆるやか）か: 墨のふちの明るさの変わり方の、急な方から 2 割の所を見る。CAD から出した画像は 140 以上、100dpi で撮った物は 110 以下 */
export function isBlurred(gray: Uint8Array, w: number, h: number): boolean {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let y = 1; y < h - 1; y += 2)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (gray[i] >= 200) continue;
      const d = Math.max(Math.abs(gray[i + 1] - gray[i - 1]), Math.abs(gray[i + w] - gray[i - w]));
      if (d > 40) {
        hist[d]++;
        n++;
      }
    }
  let c = 0;
  let k = 255;
  while (k > 0 && (c += hist[k]) < n * 0.2) k--;
  return n > 0 && k < 118;
}

/**
 * 色の画像から墨の明るさを作る。明るさは R・G・B の最大（マーカーの色・色の線は明るくなって消える）。
 * 色の線が墨の上を横切った所は、両側が墨なら墨とみなす（方眼の線で壁が切れない）
 */
export function inkGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Uint8Array {
  const g = new Uint8Array(w * h);
  const tint = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) {
    const r = rgba[i * 4];
    const gg = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const mx = Math.max(r, gg, b);
    g[i] = mx;
    if (mx - Math.min(r, gg, b) > 45) tint[i] = 1;
  }
  const out = g.slice();
  const reach = 9;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!tint[i] || g[i] < 90) continue;
      const side = (d: number, room: number) => {
        for (let k = 1; k <= Math.min(reach, room); k++) if (!tint[i + d * k]) return g[i + d * k];
        return 255;
      };
      const hor = Math.max(side(-1, x), side(1, w - 1 - x));
      const ver = Math.max(side(-w, y), side(w, h - 1 - y));
      out[i] = Math.min(hor, ver);
    }
  return out;
}

/** 縦横それぞれの幅 2r+1 の最大（max = true）・最小 */
export function slide(src: Uint8Array, w: number, h: number, r: number, max: boolean): Uint8Array {
  if (r < 1) return src.slice();
  const L = 2 * r + 1;
  const pad = max ? 0 : 255;
  // van Herk: 幅ごとの区切りの、前からの最大と後ろからの最大の組。幅によらず 1 画素 3 回の比較で済む。縦は行をまとめて進める
  const mid = new Uint8Array(w * h);
  const N = w + 2 * r;
  const v = new Uint8Array(N).fill(pad);
  const f = new Uint8Array(N);
  const g = new Uint8Array(N);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) v[x + r] = src[o + x];
    for (let i = 0; i < N; i++) {
      const p = i % L ? f[i - 1] : pad;
      f[i] = max ? (p > v[i] ? p : v[i]) : i % L === 0 || v[i] < p ? v[i] : p;
    }
    for (let i = N - 1; i >= 0; i--) {
      const edge = i === N - 1 || (i + 1) % L === 0;
      g[i] = edge ? v[i] : max ? (g[i + 1] > v[i] ? g[i + 1] : v[i]) : g[i + 1] < v[i] ? g[i + 1] : v[i];
    }
    for (let x = 0; x < w; x++) {
      const p = g[x];
      const q = f[x + 2 * r];
      mid[o + x] = max ? (p > q ? p : q) : p < q ? p : q;
    }
  }
  const out = new Uint8Array(w * h);
  const M = h + 2 * r;
  const blank = new Uint8Array(w).fill(pad);
  const row = (i: number) => (i < r || i >= h + r ? blank : mid.subarray((i - r) * w, (i - r + 1) * w));
  const F = new Uint8Array(M * w);
  for (let i = 0; i < M; i++) {
    const c = row(i);
    if (i % L === 0) F.set(c, i * w);
    else for (let x = 0, k = i * w; x < w; x++, k++) F[k] = max ? (F[k - w] > c[x] ? F[k - w] : c[x]) : F[k - w] < c[x] ? F[k - w] : c[x];
  }
  const G = new Uint8Array(w);
  for (let i = M - 1; i >= 0; i--) {
    const c = row(i);
    if (i === M - 1 || (i + 1) % L === 0) G.set(c);
    else for (let x = 0; x < w; x++) G[x] = max ? (G[x] > c[x] ? G[x] : c[x]) : G[x] < c[x] ? G[x] : c[x];
    if (i < h) for (let x = 0, k = i * w, q = (i + 2 * r) * w; x < w; x++, k++, q++) out[k] = max ? (G[x] > F[q] ? G[x] : F[q]) : G[x] < F[q] ? G[x] : F[q];
  }
  return out;
}

const grow = (m: Uint8Array, w: number, h: number, k: number) => slide(m, w, h, k, true);
const shrink = (m: Uint8Array, w: number, h: number, k: number) => slide(m, w, h, k, false);

/** 8 方向につながる塊ごとに、外枠と画素の並びを渡す */
export function eachBlob(mask: Uint8Array, w: number, h: number, fn: (px: Int32Array, x0: number, y0: number, x1: number, y1: number) => void): void {
  const seen = new Uint8Array(w * h);
  let q = new Int32Array(1 << 16);
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    let head = 0;
    let tail = 0;
    seen[s] = 1;
    q[tail++] = s;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    while (head < tail) {
      const i = q[head++];
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X;
          if (mask[j] && !seen[j]) {
            seen[j] = 1;
            if (tail === q.length) {
              const big = new Int32Array(q.length * 2);
              big.set(q);
              q = big;
            }
            q[tail++] = j;
          }
        }
    }
    fn(q.subarray(0, tail), x0, y0, x1, y1);
  }
}

interface Bar {
  /** 横線 = true */
  hor: boolean;
  o: number;
  d: number;
  t0: number;
  t1: number;
}

/**
 * 縦（横）に続く帯・線を拾う。行ごとの長い連続を、隣の行と重なる限りつないで 1 本にする
 * @param minRun 1 行の連続の下限、maxD 太さの上限（画素）
 */
export function bars(mask: Uint8Array, w: number, h: number, hor: boolean, minRun: number, maxD: number, minAspect: number, straight = 0): Bar[] {
  const n = hor ? w : h;
  const m = hor ? h : w;
  const at = hor ? (t: number, o: number) => mask[o * w + t] : (t: number, o: number) => mask[t * w + o];
  type R = { a: number; b: number; o: number; g: number };
  const runs: R[] = [];
  const parent: number[] = [];
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  let prev: R[] = [];
  for (let o = 0; o < m; o++) {
    const cur: R[] = [];
    let s = -1;
    let gap = 0;
    for (let t = 0; t <= n; t++) {
      if (t < n && at(t, o)) {
        if (s < 0) s = t;
        gap = 0;
      } else if (s >= 0 && (++gap > 1 || t === n)) {
        const e = t - gap;
        if (e - s + 1 >= minRun) {
          const r = { a: s, b: e, o, g: runs.length };
          parent.push(r.g);
          runs.push(r);
          cur.push(r);
        }
        s = -1;
        gap = 0;
      }
    }
    let i = 0;
    for (const r of cur) {
      while (i < prev.length && prev[i].b < r.a - 1) i++;
      // 帯は、長さの近い行どうしだけをつなぐ（直交する厚い壁の行を伝って、離れた壁までひとつながりになる）
      for (let k = i; k < prev.length && prev[k].a <= r.b + 1; k++)
        if (straight || Math.min(prev[k].b, r.b) - Math.max(prev[k].a, r.a) >= 0.4 * Math.max(prev[k].b - prev[k].a, r.b - r.a)) parent[find(r.g)] = find(prev[k].g);
    }
    prev = cur;
  }
  const by = new Map<number, R[]>();
  for (const r of runs) {
    const g = find(r.g);
    if (!by.has(g)) by.set(g, []);
    by.get(g)!.push(r);
  }
  const out: Bar[] = [];
  for (const rs of by.values()) {
    const t0 = Math.min(...rs.map((r) => r.a));
    const t1 = Math.max(...rs.map((r) => r.b)) + 1;
    // 列ごとの厚みと芯
    const cnt = new Int32Array(t1 - t0);
    const sum = new Float64Array(t1 - t0);
    for (const r of rs)
      for (let t = r.a; t <= r.b; t++) {
        cnt[t - t0]++;
        sum[t - t0] += r.o + 0.5;
      }
    const ds = [...cnt].filter((v) => v > 0).sort((a, b) => a - b);
    const d = ds[ds.length >> 1];
    if (!d || d > maxD) continue;
    // 芯は、列ごとの芯の真ん中の値（直交する壁の付いた列に引っぱられない）
    const mids: number[] = [];
    for (let k = 0; k < cnt.length; k++) if (cnt[k] && cnt[k] <= d * 1.5 + 1) mids.push(sum[k] / cnt[k]);
    if (!mids.length || t1 - t0 < d * minAspect) continue;
    mids.sort((a, b) => a - b);
    const q = mids.length >> 2;
    const core = mids.slice(q, mids.length - q);
    const O = core.reduce((a, b) => a + b, 0) / core.length;
    if (straight) {
      // 弧の、縦横に近い所（戸の弧の端）は線にしない: 両端と中ほどの芯が同じ直線に乗らなければ、曲がっている
      const mid = (f0: number, f1: number) => {
        const a = Math.floor(cnt.length * f0);
        const b = Math.max(a + 1, Math.ceil(cnt.length * f1));
        const v: number[] = [];
        for (let k = a; k < b; k++) if (cnt[k] && cnt[k] <= d * 1.5 + 1) v.push(sum[k] / cnt[k]);
        return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN;
      };
      const [p, q, r] = [mid(0, 0.15), mid(0.42, 0.58), mid(0.85, 1)];
      if (t1 - t0 < straight ? Math.abs(q - (p + r) / 2) > 0.7 || Math.abs(p - r) > 1.6 : Math.abs(p - r) > Math.max(3, (t1 - t0) * 0.012)) continue;
    }
    out.push({ hor, o: O, d, t0, t1 });
  }
  return out;
}

/** 1 画素の太さまで細らせる（Zhang-Suen） */
export function thinMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const m = mask.slice();
  for (let x = 0; x < w; x++) m[x] = m[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) m[y * w] = m[y * w + w - 1] = 0;
  let list: number[] = [];
  for (let i = 0; i < m.length; i++) if (m[i]) list.push(i);
  for (let it = 0; it < 60; it++) {
    let changed = false;
    for (const step of [0, 1]) {
      const del: number[] = [];
      for (const i of list) {
        const p2 = m[i - w];
        const p3 = m[i - w + 1];
        const p4 = m[i + 1];
        const p5 = m[i + w + 1];
        const p6 = m[i + w];
        const p7 = m[i + w - 1];
        const p8 = m[i - 1];
        const p9 = m[i - w - 1];
        const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (b < 2 || b > 6) continue;
        const a = +(!p2 && !!p3) + +(!p3 && !!p4) + +(!p4 && !!p5) + +(!p5 && !!p6) + +(!p6 && !!p7) + +(!p7 && !!p8) + +(!p8 && !!p9) + +(!p9 && !!p2);
        if (a !== 1) continue;
        if (step === 0 ? p2 * p4 * p6 || p4 * p6 * p8 : p2 * p4 * p8 || p2 * p6 * p8) continue;
        del.push(i);
      }
      if (del.length) {
        changed = true;
        for (const i of del) m[i] = 0;
        list = list.filter((i) => m[i]);
      }
    }
    if (!changed) break;
  }
  return m;
}

/** 細らせた線をたどって折れ線にする（分かれ目で切る） */
function tracePaths(sk: Uint8Array, w: number): Vec2[][] {
  const nb = (i: number) => [i - w, i + 1, i + w, i - 1, i - w - 1, i - w + 1, i + w + 1, i + w - 1].filter((j) => sk[j]);
  const used = new Uint8Array(sk.length);
  const P = (i: number): Vec2 => ({ x: (i % w) + 0.5, y: ((i / w) | 0) + 0.5 });
  const out: Vec2[][] = [];
  const walk = (s: number, first: number) => {
    const path = [s];
    let prev = s;
    let cur = first;
    for (;;) {
      path.push(cur);
      if (nb(cur).length !== 2 || used[cur]) break;
      used[cur] = 1;
      const nx = nb(cur).find((j) => j !== prev && !path.slice(-3).includes(j));
      if (nx == null) break;
      prev = cur;
      cur = nx;
    }
    if (path.length >= 3) out.push(path.map(P));
  };
  const idx: number[] = [];
  for (let i = 0; i < sk.length; i++) if (sk[i]) idx.push(i);
  for (const i of idx) {
    const n = nb(i);
    if (n.length === 2) continue;
    used[i] = 1;
    for (const j of n) if (!used[j]) walk(i, j);
  }
  // 輪（端の無い線）
  for (const i of idx) {
    if (used[i] || nb(i).length !== 2) continue;
    used[i] = 1;
    walk(i, nb(i)[0]);
  }
  return out;
}

/** 端どうしが近く、向きが滑らかに続く折れ線をつなぐ（縦横の線を抜いた跡の切れ目・線の交わり） */
function joinPaths(paths: Vec2[][], gap: number): Vec2[][] {
  const cell = Math.max(4, gap);
  const live = paths.map((p) => p);
  const key = (p: Vec2) => `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
  const ends = new Map<string, Set<number>>();
  const put = (i: number, add: boolean) => {
    for (const p of [live[i][0], live[i][live[i].length - 1]]) {
      const k = key(p);
      if (add) (ends.get(k) ?? ends.set(k, new Set()).get(k)!).add(i);
      else ends.get(k)?.delete(i);
    }
  };
  const dead = new Uint8Array(live.length);
  live.forEach((_, i) => put(i, true));
  /** 端から外へ向かう向き */
  const head = (p: Vec2[], end: boolean): Vec2 => {
    const e = end ? p[p.length - 1] : p[0];
    const k = Math.min(p.length - 1, 9);
    const f = end ? p[p.length - 1 - k] : p[k];
    const L = Math.hypot(e.x - f.x, e.y - f.y) || 1;
    return { x: (e.x - f.x) / L, y: (e.y - f.y) / L };
  };
  for (let i = 0; i < live.length; i++) {
    if (dead[i]) continue;
    for (let again = true; again; ) {
      again = false;
      for (const end of [true, false]) {
        const p = live[i];
        if (p.length < 5) break;
        const e = end ? p[p.length - 1] : p[0];
        const u = head(p, end);
        let best: { j: number; je: boolean; s: number } | null = null;
        const cx = Math.floor(e.x / cell);
        const cy = Math.floor(e.y / cell);
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const j of ends.get(`${cx + dx},${cy + dy}`) ?? []) {
              if (j === i || dead[j] || live[j].length < 5) continue;
              for (const je of [true, false]) {
                const q = live[j];
                const f = je ? q[q.length - 1] : q[0];
                const d = Math.hypot(f.x - e.x, f.y - e.y);
                if (d > gap) continue;
                const v = head(q, je);
                const cos = -(u.x * v.x + u.y * v.y);
                if (cos < 0.8) continue;
                // 横へずれた続き（平行な 2 本線の隣どうし）はつながない
                if (d > 2.5 && Math.abs((f.x - e.x) * u.y - (f.y - e.y) * u.x) > Math.max(1.5, d * 0.45)) continue;
                const s = d / gap + (1 - cos) * 4;
                if (!best || s < best.s) best = { j, je, s };
              }
            }
        if (!best) continue;
        put(i, false);
        put(best.j, false);
        const a = end ? p : p.slice().reverse();
        const b = best.je ? live[best.j].slice().reverse() : live[best.j];
        live[i] = [...a, ...b];
        dead[best.j] = 1;
        put(i, true);
        again = true;
      }
    }
  }
  return live.filter((_, i) => !dead[i]);
}

interface Circle {
  c: Vec2;
  r: number;
}

/** 点の並びに合う円（最小二乗） */
function fitCircle(p: Vec2[]): Circle | null {
  const n = p.length;
  let mx = 0;
  let my = 0;
  for (const q of p) {
    mx += q.x / n;
    my += q.y / n;
  }
  let suu = 0;
  let svv = 0;
  let suv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (const q of p) {
    const u = q.x - mx;
    const v = q.y - my;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const D = suu * svv - suv * suv;
  if (Math.abs(D) < 1e-6) return null;
  const a = (suuu + suvv) / 2;
  const b = (svvv + svuu) / 2;
  const uc = (a * svv - b * suv) / D;
  const vc = (b * suu - a * suv) / D;
  return { c: { x: uc + mx, y: vc + my }, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / n) };
}

/** 折れ線を、直線と円弧に分ける */
function fitPath(p: Vec2[], line: (a: Vec2, b: Vec2) => void, arc: (c: Circle, a0: number, sweep: number) => void, tol: number, minLen: number): void {
  if (p.length < 2) return;
  const a = p[0];
  const b = p[p.length - 1];
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const closed = L < 6 && p.length > 20;
  let dev = 0;
  let at = p.length >> 1;
  if (!closed && L > 0)
    for (let i = 1; i < p.length - 1; i++) {
      const d = Math.abs((p[i].x - a.x) * (b.y - a.y) - (p[i].y - a.y) * (b.x - a.x)) / L;
      if (d > dev) {
        dev = d;
        at = i;
      }
    }
  if (!closed && dev <= tol) {
    if (L >= minLen) line(a, b);
    return;
  }
  if (p.length >= 14) {
    const c = fitCircle(p);
    if (c && c.r >= 4 && c.r < 2000) {
      let worst = 0;
      for (const q of p) worst = Math.max(worst, Math.abs(Math.hypot(q.x - c.c.x, q.y - c.c.y) - c.r));
      if (worst <= tol * 1.4) {
        let sweep = 0;
        let prev = Math.atan2(a.y - c.c.y, a.x - c.c.x);
        const a0 = prev;
        for (const q of p) {
          const t = Math.atan2(q.y - c.c.y, q.x - c.c.x);
          let d = t - prev;
          if (d > Math.PI) d -= 2 * Math.PI;
          if (d < -Math.PI) d += 2 * Math.PI;
          sweep += d;
          prev = t;
        }
        if (Math.abs(sweep) > 0.35) {
          arc(c, a0, sweep);
          return;
        }
      }
    }
  }
  if (p.length < 4) {
    if (L >= minLen) line(a, b);
    return;
  }
  at = Math.min(p.length - 2, Math.max(1, at));
  fitPath(p.slice(0, at + 1), line, arc, tol, minLen);
  fitPath(p.slice(at), line, arc, tol, minLen);
}

/**
 * 壁の帯をそろえる。画素のにじみは縮尺 1/100 で 8mm になり、CAD の線を読む決まり（面のずれ 3〜6mm まで）には粗すぎるので、
 * 同じはずの物を同じ値にしてから渡す:
 *  1. 長さの方向に裂けている帯（壁の中を方眼の線が通った跡）を 1 本に戻す
 *  2. 厚みが 1 割ほどしか違わない帯は、同じ厚みにする
 *  3. 芯が 2 画素ほどしかずれていない帯は、同じ線の上にそろえる
 *  4. 家具の塗りに面を削られて細くなった帯は、続きの壁と同じ厚みに戻す
 *  5. 同じ線の上で少しだけ切れている帯は、1 本につなぐ
 *  6. ほかの帯の中に収まる切れ端を捨てる
 */
export function tidyBands(list: Bar[], mm: number, inked?: (hor: boolean, o: number, t0: number, t1: number) => number): Bar[] {
  const out = list.map((b) => ({ ...b }));
  const len = (b: Bar) => b.t1 - b.t0;
  const alive = () => out.filter((b) => b.d > 0);
  // 1（3 枚に裂けていることもあるので、つながる物が無くなるまで）
  for (let again = true, n = 0; again && n < 4; n++) {
    again = false;
    for (const a of out) for (const b of out) {
      if (a === b || !a.d || !b.d || a.hor !== b.hor || a.d < b.d) continue;
      const gap = Math.abs(a.o - b.o) - (a.d + b.d) / 2;
      const ov = Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0);
      if (gap < -1 || gap > 0.45 * mm || ov < 0.7 * Math.min(len(a), len(b)) || len(b) < 0.6 * len(a) || a.d + b.d > 3 * mm) continue;
      const lo = Math.min(a.o - a.d / 2, b.o - b.d / 2);
      const hi = Math.max(a.o + a.d / 2, b.o + b.d / 2);
      a.o = (lo + hi) / 2;
      a.d = hi - lo;
      a.t0 = Math.min(a.t0, b.t0);
      a.t1 = Math.max(a.t1, b.t1);
      b.d = 0;
      again = true;
    }
  }
  // 2
  const ds = alive().sort((a, b) => a.d - b.d);
  /** いちばん多い厚み。紙の 0.7mm より細い帯（用紙の枠の太線）は、それしか無い図面でだけ数える */
  let main = 0;
  if (!off('MAIN_THICK') && ds.length) {
    // そのまわりを先にまとめる（細い方から区切ると、同じ壁の厚みが画素のゆれで 2 組に分かれ、少ない方が壁に読まれない）
    const sum = (l: Bar[]) => l.reduce((s, b) => s + len(b), 0);
    const thick = ds.filter((b) => b.d >= 0.7 * mm);
    const of = sum(thick) >= 40 * mm ? thick : ds;
    const round = (d: number) => of.filter((b) => Math.abs(b.d - d) <= Math.max(0.12 * d, 1.5));
    const top = round(of.reduce((a, b) => (sum(round(b.d)) > sum(round(a.d)) ? b : a)).d);
    let c = 0;
    main = top.find((b) => (c += len(b)) * 2 >= sum(top))!.d;
    for (const b of top) b.d = main;
  }
  for (let i = 0; i < ds.length; ) {
    let j = i;
    const d0 = ds[i].d;
    while (j < ds.length && ds[j].d <= Math.max(d0 * 1.14, d0 + 1.5)) j++;
    const L = ds.slice(i, j).reduce((s, b) => s + len(b), 0);
    let c = 0;
    let d = d0;
    for (const b of ds.slice(i, j)) {
      d = b.d;
      if ((c += len(b)) * 2 >= L) break;
    }
    for (const b of ds.slice(i, j)) b.d = d;
    i = j;
  }
  /** いちばん長く使われている厚み = ふつうの壁 */
  const total = new Map<number, number>();
  for (const b of alive()) total.set(b.d, (total.get(b.d) ?? 0) + len(b));
  const usual = [...total].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  // 面の線を 2 重に描いた所・窓枠の付いた所だけ厚くなった壁、線の細い所だけ薄くなった壁も、いちばん多い厚みにそろえる（少ない厚みは、壁の厚みとして拾われない）。広く使われた厚みは、別の厚みの壁として残す
  if (main)
    for (const [lo, hi] of [[1, 1.45], [0.8, 1]]) {
      const odd = alive().filter((b) => b.d !== main && b.d >= lo * main && b.d <= hi * main);
      const long = odd.filter((b) => len(b) >= 2 * main);
      if (long.reduce((s, b) => s + len(b), 0) >= 0.35 * (total.get(main) ?? 0)) continue;
      // 短い物は、その壁の並びの上の柱だけ（曲がった壁を四角で写した切れ端は、そろえるとつながりが切れる）
      const line = alive().filter((b) => len(b) >= 2 * main && b.d >= 0.8 * main && b.d <= 1.45 * main);
      for (const b of odd) if (long.includes(b) || line.some((a) => a.hor === b.hor && Math.abs(a.o - b.o) <= 0.3 * main)) b.d = main;
    }
  for (const hor of [true, false]) {
    const ls = alive().filter((b) => b.hor === hor);
    // 3
    const os = [...ls].sort((a, b) => a.o - b.o);
    for (let i = 0; i < os.length; ) {
      let j = i + 1;
      let w = len(os[i]);
      let o = os[i].o;
      while (j < os.length && os[j].o - o <= Math.max(2, 0.17 * mm)) {
        o = (o * w + os[j].o * len(os[j])) / (w + len(os[j]));
        w += len(os[j++]);
      }
      for (const b of os.slice(i, j)) b.o = o;
      i = j;
    }
    // 4
    for (const b of ls)
      for (const a of ls) {
        if (a === b || a.d <= b.d || b.d < 0.5 * a.d || b.d < 0.7 * mm) continue;
        const gap = Math.max(a.t0 - b.t1, b.t0 - a.t1);
        // 引戸の戸袋の所も、壁は半分の厚みで描かれる（間に戸の幅が空く）
        if (gap > 14 * mm || gap < -0.3 * len(b)) continue;
        if (b.o - b.d / 2 < a.o - a.d / 2 - 1.5 || b.o + b.d / 2 > a.o + a.d / 2 + 1.5) continue;
        [b.d, b.o] = [a.d, a.o];
      }
    // 続きの壁の無い半分の壁（引戸の戸袋だけでできた壁）: 直交する壁に突き当たっていれば、ふつうの壁の厚みにする。
    // 広げるのは、戸の線・点線のある側。線のはっきりしている物から決め、同じ並びの物はそれにそろえる
    if (usual && inked && !off('HALF_WALL')) {
      const half = ls
        .filter((b) => b.d >= 0.42 * usual && b.d <= 0.87 * usual && len(b) >= 3 * usual)
        .map((b) => {
          const at = (from: number, dir: number) => {
            let best = 0;
            for (let k = 3; k <= (usual - b.d) * 1.1; k++) best = Math.max(best, inked(hor, from + dir * k, b.t0, b.t1));
            return best;
          };
          const [p, q] = [at(b.o - b.d / 2, -1), at(b.o + b.d / 2, 1)];
          return { b, p, q };
        })
        .sort((x, y) => Math.max(y.p, y.q) - Math.max(x.p, x.q));
      for (const { b, p, q } of half) {
        const [lo, hi] = [b.o - b.d / 2, b.o + b.d / 2];
        const line = ls.filter((a) => a !== b && a.d >= 0.87 * usual && lo >= a.o - a.d / 2 - 2 && hi <= a.o + a.d / 2 + 2).sort((x, y) => Math.max(x.t0 - b.t1, b.t0 - x.t1) - Math.max(y.t0 - b.t1, b.t0 - y.t1))[0];
        if (line) {
          [b.o, b.d] = [line.o, line.d];
          continue;
        }
        // となりに重なって並ぶ壁があれば、それ自体が 1 枚の壁
        if (Math.max(p, q) < 0.35 || ls.some((a) => a !== b && a.d >= 0.2 * usual && Math.abs(a.o - b.o) < usual && Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0) > 0.3 * len(b))) continue;
        if (!alive().some((a) => a.hor !== hor && a.d >= 0.42 * usual && lo < a.t1 + 2 && hi > a.t0 - 2 && [b.t0, b.t1].some((t) => Math.abs(t - a.o) <= a.d / 2 + 0.5 * mm))) continue;
        b.o = p > q ? hi - usual / 2 : lo + usual / 2;
        b.d = usual;
      }
    }
    // 5
    ls.sort((a, b) => a.t0 - b.t0);
    for (let i = 0; i < ls.length; i++) {
      const a = ls[i];
      if (!a.d) continue;
      for (let j = i + 1; j < ls.length; j++) {
        const b = ls[j];
        if (!b.d || b.d !== a.d || Math.abs(a.o - b.o) > 0.5 || b.t0 - a.t1 > 0.9 * mm) continue;
        a.t1 = Math.max(a.t1, b.t1);
        b.d = 0;
        j = i;
      }
    }
    // 6. ほかの帯の中に収まる切れ端と、壁の面に張り付いた細い筋を捨てる
    for (const b of ls)
      for (const a of ls) {
        if (a === b || !a.d || !b.d || b.d > a.d || (b.d === a.d && len(b) > len(a))) continue;
        if (b.t0 < a.t0 - 0.3 * mm || b.t1 > a.t1 + 0.3 * mm) continue;
        const out = Math.max(a.o - a.d / 2 - (b.o - b.d / 2), b.o + b.d / 2 - (a.o + a.d / 2));
        if (out <= 2 || (b.d < 0.42 * usual && Math.abs(a.o - b.o) - (a.d + b.d) / 2 <= 0.2 * mm)) b.d = 0;
      }
  }
  return alive();
}

/** 家具の枠: つながった帯の集まりで、差し渡しが紙の 14mm（1/100 で 1.4m）より小さく、ふつうの壁の並びの中に収まっていない物 */
export function looseBands(bands: Bar[], mm: number): Set<Bar> {
  const box = (b: Bar) => (b.hor ? [b.t0, b.o - b.d / 2, b.t1, b.o + b.d / 2] : [b.o - b.d / 2, b.t0, b.o + b.d / 2, b.t1]);
  const bs = bands.map(box);
  const parent = bands.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const g = 0.4 * mm;
  for (let i = 0; i < bs.length; i++)
    for (let j = i + 1; j < bs.length; j++) {
      const [p, q] = [bs[i], bs[j]];
      if (p[0] - g <= q[2] && q[0] - g <= p[2] && p[1] - g <= q[3] && q[1] - g <= p[3]) parent[find(i)] = find(j);
    }
  const sets = new Map<number, number[]>();
  bands.forEach((_, i) => sets.set(find(i), [...(sets.get(find(i)) ?? []), i]));
  const extent = (is: number[]) => Math.max(Math.max(...is.map((i) => bs[i][2])) - Math.min(...is.map((i) => bs[i][0])), Math.max(...is.map((i) => bs[i][3])) - Math.min(...is.map((i) => bs[i][1])));
  const out = new Set<Bar>();
  const wall = new Set([...sets.values()].filter((is) => extent(is) >= 14 * mm));
  const big = [...wall].flat().map((i) => bands[i]);
  /** a と同じ厚みの b が、a の線の続き（同じ向き）か、a に突き当たる線（直交）の上の、紙の 20mm 以内にある */
  const follows = (a: Bar, b: Bar): boolean => {
    if (a.d < 0.7 * mm || Math.abs(a.d - b.d) > 0.1 * a.d) return false;
    if (a.hor === b.hor) return Math.abs(a.o - b.o) <= 1.5 && Math.max(a.t0 - b.t1, b.t0 - a.t1) <= 20 * mm;
    return b.o >= a.t0 - 2 && b.o <= a.t1 + 2 && Math.max(a.o - b.t1, b.t0 - a.o) <= 20 * mm && Math.min(Math.abs(b.o - b.d / 2 - a.t0), Math.abs(b.o + b.d / 2 - a.t1)) <= 2;
  };
  // 窓と窓の間に同じ間隔で立つ柱: ばらばらに見えても、大きな壁から同じ線の上に同じ厚みで続いていれば、壁の並び（図の外の▼の並びは、壁から続かない）
  if (!off('LOOSE_LINE'))
    for (let i = 0; i < big.length; i++)
      for (const is of sets.values()) {
        if (wall.has(is) || !is.some((k) => follows(big[i], bands[k]))) continue;
        wall.add(is);
        big.push(...is.map((k) => bands[k]));
      }
  if (!big.length || off('LOOSE')) return out;
  for (const is of sets.values()) {
    if (wall.has(is)) continue;
    // 窓の間の方立・独立した袖壁: どの帯も、続きの壁の幅の中にある
    const inLine = (b: Bar) => big.some((a) => {
      const [x0, y0, x1, y1] = box(b);
      const [lo, hi] = a.hor ? [y0, y1] : [x0, x1];
      return lo >= a.o - a.d / 2 - 2 && hi <= a.o + a.d / 2 + 2;
    });
    if (!is.every((i) => inLine(bands[i]))) for (const i of is) out.add(bands[i]);
  }
  return out;
}

/**
 * 破線・一点鎖線の切れ端: 同じ線の上に、同じくらいの隙間で 4 本以上続く物。
 * 通り芯の一点鎖線は壁の真ん中を通るので、実線のままだと壁の面の線と組になって、細い壁に化ける
 */
export function dashedBars(bars: Bar[], mm: number): Set<Bar> {
  const out = new Set<Bar>();
  for (const hor of [true, false]) {
    const ls = bars.filter((b) => b.hor === hor).sort((a, b) => a.o - b.o);
    const used = new Set<Bar>();
    for (let i = 0; i < ls.length; i++) {
      if (used.has(ls[i])) continue;
      const row: Bar[] = [];
      for (let j = i; j < ls.length && ls[j].o - ls[i].o <= 0.2 * mm + 1; j++) if (!used.has(ls[j])) row.push(ls[j]);
      row.sort((a, b) => a.t0 - b.t0);
      let run: Bar[] = [];
      const flush = () => {
        if (run.length >= 4) {
          const gaps = run.slice(1).map((b, k) => b.t0 - run[k].t1);
          const mid = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
          if (gaps.filter((g) => Math.abs(g - mid) <= Math.max(0.25 * mm, mid * 0.3)).length >= gaps.length * 0.6) for (const b of run) {
            out.add(b);
            used.add(b);
          }
        }
        run = [];
      };
      for (const b of row) {
        const gap = run.length ? b.t0 - run[run.length - 1].t1 : 0;
        if (run.length && (gap < 0.25 * mm || gap > 2.5 * mm)) flush();
        run.push(b);
      }
      flush();
    }
  }
  return out;
}

/**
 * 墨の画像（明るさ 0〜255）を線・曲線・塗りにする。戻り値の座標はページの pt（1pt = scale 画素）
 * @param erase 文字として読めた所（画素の四角）。線にしない
 */
export function vectorizeScan(gray: Uint8Array, w: number, h: number, scale: number, erase: { x0: number; y0: number; x1: number; y1: number }[] = []): ScanVectors {
  const mm = (scale * 72) / 25.4; // 紙の 1mm の画素数
  const out: ScanVectors = { segments: [], curves: [], fills: [], tiles: [] };
  const pt = (p: Vec2): Vec2 => ({ x: p.x / scale, y: p.y / scale });
  // --- 太い実線・黒い塗り
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < 165 ? 1 : 0;
  const k = Math.max(1, Math.round(0.27 * mm));
  // 帯の中の細い切れ（方眼の線が横切った跡・外壁の中の細い線）は埋める
  const c = Math.max(1, Math.round(0.13 * mm));
  const solid = shrink(grow(grow(shrink(bin, w, h, k), w, h, k), w, h, c), w, h, c);
  // 壁より厚い塊（黒く塗った台所・食卓・車）は、壁の帯と分けて別の色の塗りにする。壁に付いた家具が、壁の線をくずさない
  const cr = Math.round(2.1 * mm);
  const cores = slide(slide(solid, w, h, cr, false), w, h, cr, true);
  const poly = (pts: Vec2[], color: string) => {
    const q = pts.map(pt);
    out.fills.push({ polygon: q, color });
    // 家具の塊の輪郭は、壁の塗りの面ではなく線として渡す
    const line = color === SCAN_BLOCK;
    q.forEach((a, i) => out.segments.push({ a, b: q[(i + 1) % q.length], width: line ? 0.1 : 0, dashed: false, source: line ? 'stroke' : 'fill', color }));
  };
  const outline = (m0: Uint8Array, minPx: number, color: string) =>
    eachBlob(m0, w, h, (px, x0, y0, x1, y1) => {
      if (Math.max(x1 - x0, y1 - y0) < 1.6 * mm || px.length < minPx) return;
      const g = new Grid(x1 - x0 + 3, y1 - y0 + 3, 1, x0 - 1, y0 - 1);
      const m = new Uint8Array(g.w * g.h);
      for (const i of px) m[(((i / w) | 0) - y0 + 1) * g.w + (i % w) - x0 + 1] = 1;
      // ほぼ四角の塊（柱・袖壁の端）は、まっすぐな四角にする（角の丸まりで斜めの辺になると、壁の面にならない）
      if (px.length >= 0.86 * (x1 - x0 + 1) * (y1 - y0 + 1)) {
        const [a, b, c, d] = color === SCAN_FILL ? post(x0, y0, x1 + 1, y1 + 1) : [x0, y0, x1 + 1, y1 + 1];
        return poly([{ x: a, y: b }, { x: c, y: b }, { x: c, y: d }, { x: a, y: d }], color);
      }
      const loops = traceMask(m, g, 1.5);
      if (loops.length) poly(loops[0], color);
    });
  if (cores.some((v) => v)) {
    const wide = grow(cores, w, h, 2);
    // 塊と壁の濃さが違えば（黒い台所の後ろの灰色の壁）、塊に接した壁の画素は残す
    const mid = (hist: Uint32Array) => {
      const n = hist.reduce((a, b) => a + b, 0);
      let c = 0;
      for (let v = 0; v < 256; v++) if ((c += hist[v]) * 2 >= n && n) return v;
      return 0;
    };
    const wh = new Uint32Array(256);
    for (let i = 0; i < solid.length; i++) if (solid[i] && !wide[i]) wh[gray[i]]++;
    const vw = mid(wh);
    eachBlob(wide, w, h, (px) => {
      const ch = new Uint32Array(256);
      for (const i of px) if (cores[i]) ch[gray[i]]++;
      const vc = mid(ch);
      for (const i of px) if (Math.abs(vc - vw) < 18 || Math.abs(gray[i] - vc) <= Math.abs(gray[i] - vw)) solid[i] = 0;
    });
    solid.set(grow(shrink(solid, w, h, k), w, h, k));
  }
  /** 横（縦）の線 o の上（±1 画素）に、墨のある割合 */
  const inked = (hor: boolean, o: number, t0: number, t1: number): number => {
    let n = 0;
    for (let t = t0; t < t1; t++) {
      for (let k = -1; k <= 1; k++) {
        const v = Math.round(o - 0.5) + k;
        if (v < 0 || v >= (hor ? h : w)) continue;
        if (gray[hor ? v * w + t : t * w + v] < 170) {
          n++;
          break;
        }
      }
    }
    return n / Math.max(1, t1 - t0);
  };
  const thick = tidyBands([...bars(solid, w, h, true, Math.round(2 * mm), Math.round(3.6 * mm), 1.2), ...bars(solid, w, h, false, Math.round(2 * mm), Math.round(3.6 * mm), 1.2)], mm, inked);
  // 壁から離れた、小さな帯の集まり（濃い色の椅子・机の枠）は家具
  const loose = looseBands(thick, mm);
  const rest = solid.slice();
  /** いちばん長く使われている厚み */
  const lengths = new Map<number, number>();
  for (const b of thick) lengths.set(b.d, (lengths.get(b.d) ?? 0) + b.t1 - b.t0);
  const usual = [...lengths].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  /** 帯の並びの先にある小さな塊（出隅の柱・方立）は、面を帯の面にそろえる */
  const post = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number] => {
    const r: [number, number, number, number] = [x0, y0, x1, y1];
    for (const hor of [true, false]) {
      const [a, b] = hor ? [y0, y1] : [x0, x1];
      const near = thick
        .filter((q) => q.hor === hor && Math.min(b, q.o + q.d / 2) - Math.max(a, q.o - q.d / 2) >= 0.8 * Math.min(q.d, b - a) && b - a <= 1.6 * q.d && b - a >= 0.6 * q.d)
        .map((q) => ({ q, gap: hor ? Math.max(q.t0 - x1, x0 - q.t1) : Math.max(q.t0 - y1, y0 - q.t1) }))
        .filter((e) => e.gap < 40 * mm)
        .sort((e, f) => e.gap - f.gap)[0];
      if (near) [r[hor ? 1 : 0], r[hor ? 3 : 2]] = [near.q.o - near.q.d / 2, near.q.o + near.q.d / 2];
      // 帯の太さの上限を少し超えた壁（面の線が 2 重の外壁）
      else if (!off('MAIN_THICK') && b - a > usual && b - a <= 1.45 * usual && (hor ? x1 - x0 : y1 - y0) >= 3 * (b - a)) [r[hor ? 1 : 0], r[hor ? 3 : 2]] = [(a + b - usual) / 2, (a + b + usual) / 2];
    }
    return r;
  };
  for (const b of thick) {
    const lo = b.o - b.d / 2;
    const hi = b.o + b.d / 2;
    poly(b.hor ? [{ x: b.t0, y: lo }, { x: b.t1, y: lo }, { x: b.t1, y: hi }, { x: b.t0, y: hi }] : [{ x: lo, y: b.t0 }, { x: hi, y: b.t0 }, { x: hi, y: b.t1 }, { x: lo, y: b.t1 }], loose.has(b) ? SCAN_BLOCK : SCAN_FILL);
    for (let o = Math.max(0, Math.floor(lo - 2)); o < Math.min(b.hor ? h : w, hi + 2); o++) for (let t = b.t0; t < b.t1; t++) rest[b.hor ? o * w + t : t * w + o] = 0;
  }
  // 家具の塊は、壁の帯と重なる所を除いてから輪郭にする（壁の面の内側に家具の線が入ると、壁が引戸に読める）
  const free = cores.slice();
  for (const b of thick) {
    if (loose.has(b)) continue;
    const [lo, hi] = [Math.max(0, Math.floor(b.o - b.d / 2) - 1), Math.min(b.hor ? h : w, Math.ceil(b.o + b.d / 2) + 1)];
    for (let o = lo; o < hi; o++) for (let t = b.t0; t < b.t1; t++) free[b.hor ? o * w + t : t * w + o] = 0;
  }
  if (free.some((v) => v)) outline(grow(shrink(free, w, h, k), w, h, k), 1, SCAN_BLOCK);
  // 壁の突き当たり: 窓と窓の間に間仕切りだけが来る所は、外壁の帯が無い。外壁の並びの上に、間仕切りの幅だけの帯を足す（CAD の壁の塗りと同じ形）
  for (const v of thick)
    if (!loose.has(v) && !off('BUTT')) for (const end of [v.t0, v.t1]) {
      const on = thick.filter((q) => !loose.has(q) && q.hor !== v.hor && end >= q.o - q.d / 2 - 2 && end <= q.o + q.d / 2 + 2);
      if (!on.length || on.some((q) => q.t0 < v.o + v.d / 2 + 1 && q.t1 > v.o - v.d / 2 - 1)) continue;
      const q = on.map((e) => ({ e, gap: Math.max(e.t0 - v.o, v.o - e.t1) })).sort((a, b) => a.gap - b.gap)[0];
      if (q.gap > 32 * mm) continue;
      const [lo, hi] = [q.e.o - q.e.d / 2, q.e.o + q.e.d / 2];
      poly(v.hor ? [{ x: lo, y: v.o - v.d / 2 }, { x: hi, y: v.o - v.d / 2 }, { x: hi, y: v.o + v.d / 2 }, { x: lo, y: v.o + v.d / 2 }] : [{ x: v.o - v.d / 2, y: lo }, { x: v.o + v.d / 2, y: lo }, { x: v.o + v.d / 2, y: hi }, { x: v.o - v.d / 2, y: hi }], SCAN_FILL);
    }
  outline(rest, 1.6 * mm * k * 2, SCAN_FILL);
  // --- 細い線: まわり（紙・塗り）より暗い、幅 0.8mm までの所
  const R = Math.max(2, Math.round(0.42 * mm));
  const closed = slide(slide(gray, w, h, R, true), w, h, R, false);
  for (let i = 0; i < solid.length; i++) if (cores[i]) solid[i] = 1;
  const near = grow(solid, w, h, 2);
  const thin = new Uint8Array(w * h);
  // はっきりした所（48 以上）から、続いている薄い所（26 以上）までを 1 本の線とみなす（かすれた線・細い線の途切れを減らす）
  const faint = new Uint8Array(w * h);
  for (let i = 0; i < thin.length; i++) if (!near[i] && closed[i] - gray[i] > 26) faint[i] = 1;
  eachBlob(faint, w, h, (px) => {
    let strong = 0;
    for (const i of px) if (closed[i] - gray[i] > 48) strong++;
    if (strong >= px.length * 0.15) for (const i of px) thin[i] = 1;
  });
  for (const r of erase) for (let y = Math.max(0, r.y0 | 0); y < Math.min(h, r.y1); y++) thin.fill(0, y * w + Math.max(0, r.x0 | 0), y * w + Math.min(w, Math.ceil(r.x1)));
  // 文字の大きさの塊を除く（細長い物 = 破線の 1 本は残す）
  const small = 2.6 * mm;
  eachBlob(thin, w, h, (px, x0, y0, x1, y1) => {
    const a = Math.max(x1 - x0, y1 - y0) + 1;
    const b = Math.min(x1 - x0, y1 - y0) + 1;
    if (a < 0.5 * mm || (a < small && !(b <= 0.45 * mm && a >= b * 3))) for (const i of px) thin[i] = 0;
  });
  const allThin = thin.slice();
  const lines: Bar[] = [...bars(thin, w, h, true, Math.round(0.9 * mm), Math.round(0.75 * mm), 2.5, 9 * mm), ...bars(thin, w, h, false, Math.round(0.9 * mm), Math.round(0.75 * mm), 2.5, 9 * mm)];
  rejoin(lines, 0.35 * mm);
  const dashed = dashedBars(lines, mm);
  /** 線の太さ: 幅の画素数は 1 画素の差が大きすぎるので、線を横切る濃さの合計を、黒い線の幅に直す */
  const inkWidth = (b: Bar): number => {
    const hw = Math.ceil(b.d / 2) + 2;
    const N = 24;
    const v: number[] = [];
    for (let i = 0; i < N; i++) {
      const t = Math.round(b.t0 + ((i + 0.5) * (b.t1 - b.t0)) / N);
      let q = 0;
      for (let o = Math.max(0, Math.round(b.o) - hw); o <= Math.min((b.hor ? h : w) - 1, Math.round(b.o) + hw); o++) {
        const j = b.hor ? o * w + t : t * w + o;
        q += Math.max(0, closed[j] - gray[j]);
      }
      v.push(q);
    }
    v.sort((x, y) => x - y);
    return Math.max(0.5, v[N >> 1] / 235);
  };
  const walls = thick.filter((b) => !loose.has(b));
  const tiles = (globalThis as { __NO_SCAN_TILES?: boolean }).__NO_SCAN_TILES ? new Set<Bar>() : tileLines(lines, mm);
  for (const g of tileAreas(tiles, mm)) out.tiles.push({ x0: g[0] / scale, y0: g[1] / scale, x1: g[2] / scale, y1: g[3] / scale });
  for (const b of lines) {
    const wide = Math.ceil(b.d / 2) + 1;
    const at = b.o;
    b.o = ontoFace(b, walls, mm);
    const a = b.hor ? { x: b.t0, y: b.o } : { x: b.o, y: b.t0 };
    const c = b.hor ? { x: b.t1, y: b.o } : { x: b.o, y: b.t1 };
    if (!tiles.has(b)) out.segments.push({ a: pt(a), b: pt(c), width: inkWidth(b) / scale, dashed: dashed.has(b), source: 'stroke', color: INK });
    for (let o = Math.max(0, Math.floor(at) - wide); o <= Math.min((b.hor ? h : w) - 1, Math.floor(at) + wide); o++) for (let t = b.t0; t < b.t1; t++) thin[b.hor ? o * w + t : t * w + o] = 0;
  }
  // --- 残り（斜めの線・弧）
  eachBlob(thin, w, h, (px, x0, y0, x1, y1) => {
    if (Math.max(x1 - x0, y1 - y0) < 0.5 * mm) for (const i of px) thin[i] = 0;
  });
  const found: { c: Circle; a0: number; sweep: number }[] = [];
  const paths = joinPaths(tracePaths(thinMask(thin, w, h), w), Math.round(0.8 * mm));
  const width = Math.max(0.1, 2.5 / scale);
  for (const p of paths)
    fitPath(
      p,
      (a, b) => out.segments.push({ a: pt(a), b: pt(b), width, dashed: false, source: 'stroke', color: INK }),
      (c, a0, sweep) => found.push({ c, a0, sweep }),
      Math.max(1.1, 0.12 * mm),
      0.4 * mm,
    );
  // --- 切れ切れの弧を 1 本に: 見つかった弧の円の上を、もとの墨のある限りたどる（弧の端は縦横の線として先に拾われ、短く切れている）
  const whole: { c: Circle; a0: number; sweep: number }[] = [];
  const onArc = (q: Vec2, A: { c: Circle; a0: number; sweep: number }, tol: number) => {
    if (Math.abs(Math.hypot(q.x - A.c.c.x, q.y - A.c.c.y) - A.c.r) > tol) return false;
    const t = (((Math.atan2(q.y - A.c.c.y, q.x - A.c.c.x) - A.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    return t <= A.sweep + tol / A.c.r || t >= 2 * Math.PI - tol / A.c.r;
  };
  const tol = Math.max(2, 0.2 * mm);
  const G = globalThis as { __NO_SCAN_ARC_GROW?: boolean };
  for (const f of G.__NO_SCAN_ARC_GROW ? [] : [...found].sort((p, q) => Math.abs(q.sweep) * q.c.r - Math.abs(p.sweep) * p.c.r)) {
    if (f.c.r < 2.5 * mm || f.c.r > 25 * mm) continue;
    const mid = { x: f.c.c.x + Math.cos(f.a0 + f.sweep / 2) * f.c.r, y: f.c.c.y + Math.sin(f.a0 + f.sweep / 2) * f.c.r };
    if (whole.some((A) => onArc(mid, A, tol))) continue;
    const A = growArc(allThin, w, h, f, 0.9 * mm);
    // 戸の弧（90° 前後）と丸い机・柱（1 周）。間の物は、角の丸い浴槽・家具の辺まで円としてたどっている
    if (A && A.sweep >= 1.2 && A.sweep <= 2.1) {
      // 戸の弧は縦横から縦横まで。端は、枠や壁の線に重なって行き過ぎる・手前で止まるので、縦横の向きにそろえる
      const q = Math.PI / 2;
      const [a, b] = [Math.round(A.a0 / q) * q, Math.round((A.a0 + A.sweep) / q) * q];
      const [da, db] = [Math.abs(a - A.a0), Math.abs(b - A.a0 - A.sweep)];
      // 片端がぴったりなら、もう片端は接する線（壁の面・枠）の上へ大きく行き過ぎていてもよい
      if (Math.abs(b - a - q) < 0.01 && Math.max(da, db) < (Math.min(da, db) < 0.1 ? 0.45 : 0.3)) [A.a0, A.sweep] = [a, q];
    }
    if (A && ((A.sweep >= 1.1 && A.sweep <= 2.1) || A.sweep > 5.6)) whole.push(A);
  }
  if (whole.length) {
    // たどれた弧の上の切れ端（弧・斜めの短い線・短い縦横の線）は捨てる
    const px = (q: Vec2) => ({ x: q.x * scale, y: q.y * scale });
    out.segments = out.segments.filter((g) => {
      if (g.source === 'fill') return true;
      const [a, b] = [px(g.a), px(g.b)];
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return !whole.some((A) => Math.hypot(a.x - b.x, a.y - b.y) < A.c.r * 0.7 && onArc(a, A, tol) && onArc(b, A, tol) && onArc(m, A, tol));
    });
  }
  // 戸の弧の、閉じた側に引かれた線（枠・下枠）を除く。板のある側と区別が付かず、戸が窓・引戸に読める
  if (!(globalThis as { __NO_SCAN_DOOR_SIDE?: boolean }).__NO_SCAN_DOOR_SIDE)
    for (const A of whole) {
      const side = closedSide(A.c, A.a0, A.sweep, thick.filter((b) => !loose.has(b)), mm);
      if (!side) continue;
      const { hor, t0, t1, band, tip } = side;
      const px = (q: Vec2) => ({ x: q.x * scale, y: q.y * scale });
      out.segments = out.segments.filter((g) => {
        if (g.source === 'fill') return true;
        const [a, b] = [px(g.a), px(g.b)];
        if (Math.abs(hor ? a.y - b.y : a.x - b.x) > 2) return true;
        const o = hor ? (a.y + b.y) / 2 : (a.x + b.x) / 2;
        const [s, e] = hor ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] : [Math.min(a.y, b.y), Math.max(a.y, b.y)];
        return Math.abs(o - band.o) > band.d / 2 + 0.6 * mm || s < t0 - 1.2 * mm || e > t1 + 1.2 * mm;
      });
      out.segments.push({ a: pt(A.c.c), b: pt(tip), width, dashed: false, source: 'stroke', color: INK });
    }
  const rest2 = found.filter((f) => !whole.some((A) => [0.1, 0.5, 0.9].every((k) => onArc({ x: f.c.c.x + Math.cos(f.a0 + f.sweep * k) * f.c.r, y: f.c.c.y + Math.sin(f.a0 + f.sweep * k) * f.c.r }, A, tol))));
  for (const { c, a0, sweep } of [...whole, ...rest2]) {
    const n = Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 0.05) || 1;
    const st = sweep / n;
    const kk = (4 / 3) * Math.tan(st / 4) * c.r;
    for (let i = 0; i < n; i++) {
      const [s, e] = [a0 + st * i, a0 + st * (i + 1)];
      const A = { x: c.c.x + Math.cos(s) * c.r, y: c.c.y + Math.sin(s) * c.r };
      const B = { x: c.c.x + Math.cos(e) * c.r, y: c.c.y + Math.sin(e) * c.r };
      out.curves.push({ p0: pt(A), p1: pt({ x: A.x - Math.sin(s) * kk, y: A.y + Math.cos(s) * kk }), p2: pt({ x: B.x + Math.sin(e) * kk, y: B.y - Math.cos(e) * kk }), p3: pt(B), width, dashed: false });
    }
  }
  return out;
}

/** 方眼の線・交わる線の所で切れた細い線を、1 本に戻す（切れたままだと、窓の枠の半分だけが壁の面の対に読める） */
export function rejoin(lines: Bar[], maxGap: number): void {
  lines.sort((a, b) => +a.hor - +b.hor || a.t0 - b.t0);
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j];
      if (b.hor !== a.hor || b.t0 - a.t1 > maxGap) break;
      if (Math.abs(b.o - a.o) > 1 || b.t0 - a.t1 < -maxGap || b.t1 <= a.t1) continue;
      const [p, q] = [a.t1 - a.t0, b.t1 - b.t0];
      a.o = (a.o * p + b.o * q) / (p + q);
      a.d = (a.d * p + b.d * q) / (p + q);
      a.t1 = b.t1;
      lines.splice(j, 1);
      j = i;
    }
  }
}

/** タイル・方眼の目地: 4 本以上の線と交わる線が、縦にも横にも並んでいる所。片方の向きだけが階段の段の線に読めてしまう */
export function tileLines(lines: Bar[], mm: number): Set<Bar> {
  const tol = 0.6 * mm;
  let set = lines.filter((b) => b.t1 - b.t0 >= 3 * mm);
  for (let n = -1; n !== set.length; ) {
    n = set.length;
    set = set.filter((a) => {
      const at = set.filter((b) => b.hor !== a.hor && b.o >= a.t0 - tol && b.o <= a.t1 + tol && a.o >= b.t0 - tol && a.o <= b.t1 + tol).map((b) => b.o).sort((p, q) => p - q);
      // 近い間隔（紙の 1〜6mm）で続く本数
      let run = 1;
      let best = 1;
      for (let i = 1; i < at.length; i++) {
        const g = at[i] - at[i - 1];
        if (g < 0.8 * mm) continue;
        run = g <= 6 * mm ? run + 1 : 1;
        best = Math.max(best, run);
      }
      return best >= 4;
    });
  }
  return new Set(set);
}

/** 目地のひとまとまり（紙の 6mm 角以上）ごとの四角 [x0, y0, x1, y1] */
export function tileAreas(tiles: Set<Bar>, mm: number): number[][] {
  const box = (b: Bar) => (b.hor ? [b.t0, b.o, b.t1, b.o] : [b.o, b.t0, b.o, b.t1]);
  let groups: number[][] = [];
  for (const t of tiles) {
    let b = box(t);
    const rest: number[][] = [];
    for (const g of groups) {
      if (g[0] - mm <= b[2] && b[0] - mm <= g[2] && g[1] - mm <= b[3] && b[1] - mm <= g[3]) b = [Math.min(g[0], b[0]), Math.min(g[1], b[1]), Math.max(g[2], b[2]), Math.max(g[3], b[3])];
      else rest.push(g);
    }
    groups = [...rest, b];
  }
  return groups.filter((g) => Math.min(g[2] - g[0], g[3] - g[1]) >= 6 * mm);
}

/**
 * 壁の切れ目に、壁の面の続きとして引かれた線（窓・戸の枠）は、壁の面にそろえる。
 * 画像では線の太さの半分ほど壁の外へずれていて、「壁の帯の中を通る線」に数えられない
 */
export function ontoFace(line: Bar, walls: Bar[], mm: number): number {
  if (off('FACE')) return line.o;
  let best: { gap: number; o: number } | null = null;
  for (const w of walls) {
    if (w.hor !== line.hor || w.d < 0.9 * mm) continue;
    const gap = Math.max(w.t0 - line.t1, line.t0 - w.t1);
    if (gap < -1.2 * mm || gap > 2 * mm) continue;
    for (const s of [-1, 1]) {
      const face = w.o + (s * w.d) / 2;
      const out = (line.o - face) * s;
      if (out > 0 && out <= 0.35 * mm && (!best || gap < best.gap)) best = { gap, o: face };
    }
  }
  return best ? best.o : line.o;
}

/**
 * 戸の弧（縦横から縦横までの 90°）の、閉じた位置の側を決める: 吊元と弧の端の両方の先に同じ並びの壁（または突き当たる壁）があり、間に壁の無い側。
 * 決まらなければ null
 */
export function closedSide(c: Circle, a0: number, sweep: number, bands: Bar[], mm: number): { hor: boolean; t0: number; t1: number; band: Bar; tip: Vec2 } | null {
  const ends = [a0, a0 + sweep].map((t) => ({ x: c.c.x + Math.cos(t) * c.r, y: c.c.y + Math.sin(t) * c.r }));
  if (Math.abs(sweep - Math.PI / 2) > 0.02) return null;
  const score = (e: Vec2): { s: number; hor: boolean; t0: number; t1: number; band: Bar | null } => {
    const hor = Math.abs(e.x - c.c.x) > Math.abs(e.y - c.c.y);
    const o = hor ? c.c.y : c.c.x;
    const [p, q] = hor ? [c.c.x, e.x] : [c.c.y, e.y];
    const [t0, t1] = [Math.min(p, q), Math.max(p, q)];
    const near = 1.6 * mm;
    const same = bands.filter((b) => b.hor === hor && Math.abs(b.o - o) <= b.d / 2 + 0.8 * mm);
    const none = { s: 0, hor, t0, t1, band: null };
    if (same.some((b) => Math.min(b.t1, t1) - Math.max(b.t0, t0) > 0.2 * (t1 - t0))) return none;
    const lo = same.find((b) => Math.abs(b.t1 - t0) <= near);
    const hi = same.find((b) => Math.abs(b.t0 - t1) <= near);
    const cross = (t: number) => bands.some((b) => b.hor !== hor && Math.abs(b.o - t) <= b.d / 2 + near && b.t0 - near <= o && b.t1 + near >= o);
    const band = lo ?? hi ?? null;
    if (!band) return none;
    // 閉じた戸は壁の厚みの中、開いた板は壁の面の外に描かれる
    const inside = Math.abs(o - band.o) < band.d / 2 - 0.05 * mm ? 0.1 : 0;
    return { s: (lo ? 1 : cross(t0) ? 0.8 : 0) + (hi ? 1 : cross(t1) ? 0.8 : 0) + inside, hor, t0, t1, band };
  };
  const [p, q] = ends.map(score);
  const [best, other, tip] = p.s >= q.s ? [p, q, ends[1]] : [q, p, ends[0]];
  return best.band && best.s >= 1.7 && best.s > other.s ? { hor: best.hor, t0: best.t0, t1: best.t1, band: best.band, tip } : null;
}

/** 弧の切れ端の円の上を、墨の続く限り両側へたどって 1 本の弧にする。たどるたびに円を合わせ直す */
function growArc(ink: Uint8Array, w: number, h: number, f: { c: Circle; a0: number; sweep: number }, maxGap: number): { c: Circle; a0: number; sweep: number } | null {
  let c = f.c;
  let lo = Math.min(f.a0, f.a0 + f.sweep);
  let hi = Math.max(f.a0, f.a0 + f.sweep);
  const hit = (t: number): Vec2 | null => {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let d = -3; d <= 3; d++) {
      const x = Math.round(c.c.x + Math.cos(t) * (c.r + d) - 0.5);
      const y = Math.round(c.c.y + Math.sin(t) * (c.r + d) - 0.5);
      if (x < 0 || y < 0 || x >= w || y >= h || !ink[y * w + x]) continue;
      sx += x + 0.5;
      sy += y + 0.5;
      n++;
    }
    // 円を横切る線（引手・壁）は、幅いっぱいに墨がある
    return n && n < 7 ? { x: sx / n, y: sy / n } : null;
  };
  for (let round = 0; round < 6; round++) {
    const st = 1 / c.r;
    const pts: Vec2[] = [];
    for (let t = lo; t <= hi; t += st) {
      const p = hit(t);
      if (p) pts.push(p);
    }
    if (pts.length < (hi - lo) * c.r * 0.6) return null;
    // 1 回にのばすのは今の弧の長さの半分まで（円の合わせ直しをはさむ）
    const ext = Math.max(0.15, (hi - lo) * 0.5);
    let grew = false;
    for (const dir of [1, -1]) {
      let gap = 0;
      let end = dir > 0 ? hi : lo;
      for (let k = 1; k * st <= ext; k++) {
        const t = (dir > 0 ? hi : lo) + dir * k * st;
        const p = hit(t);
        if (p) {
          pts.push(p);
          end = t;
          gap = 0;
        } else if ((gap += 1) > maxGap) break;
      }
      if (Math.abs(end - (dir > 0 ? hi : lo)) > 2 * st) grew = true;
      if (dir > 0) hi = end;
      else lo = end;
    }
    const q = fitCircle(pts);
    if (!q || q.r < c.r * 0.6 || q.r > c.r * 1.6) return null;
    // 円が動いた分だけ、両端の向きを合わせ直す
    const [pl, ph] = [lo, hi].map((t) => ({ x: c.c.x + Math.cos(t) * c.r, y: c.c.y + Math.sin(t) * c.r }));
    const L = Math.atan2(pl.y - q.c.y, pl.x - q.c.x);
    let H = Math.atan2(ph.y - q.c.y, ph.x - q.c.x);
    while (H < L) H += 2 * Math.PI;
    c = q;
    lo = L;
    hi = H;
    if (hi - lo > 6 || !grew) break;
  }
  return { c, a0: lo, sweep: hi - lo };
}
