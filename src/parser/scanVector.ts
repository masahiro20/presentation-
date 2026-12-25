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
import { dilateMask, erodeMask, Grid, traceMask } from './raster';

export interface ScanVectors {
  segments: RawSegment[];
  curves: RawCurve[];
  fills: RawFill[];
}

const INK = '#000000';
/** 壁・黒い塗りの色（黒の塗りは白抜きの相手・文字とまぎれるので、わずかに外した色にする） */
export const SCAN_FILL = '#404040';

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
function slide(src: Uint8Array, w: number, h: number, r: number, max: boolean): Uint8Array {
  const pass = (a: Uint8Array, n: number, m: number, at: (i: number, j: number) => number): Uint8Array => {
    const out = new Uint8Array(a.length);
    const L = 2 * r + 1;
    // van Herk: 区切りごとの前からの最大・後ろからの最大の組で、幅によらず 1 画素 3 回の比較
    const f = new Uint8Array(n + 2 * r);
    const g = new Uint8Array(n + 2 * r);
    const pad = max ? 0 : 255;
    const op = max ? Math.max : Math.min;
    for (let j = 0; j < m; j++) {
      const N = n + 2 * r;
      const v = (i: number) => (i < r || i >= n + r ? pad : a[at(i - r, j)]);
      for (let i = 0; i < N; i++) f[i] = i % L === 0 ? v(i) : op(f[i - 1], v(i));
      for (let i = N - 1; i >= 0; i--) g[i] = i === N - 1 || (i + 1) % L === 0 ? v(i) : op(g[i + 1], v(i));
      for (let i = 0; i < n; i++) out[at(i, j)] = op(g[i], f[i + 2 * r]);
    }
    return out;
  };
  return pass(pass(src, w, h, (i, j) => j * w + i), h, w, (i, j) => i * w + j);
}

/** 8 方向につながる塊ごとに、外枠と画素の並びを渡す */
export function eachBlob(mask: Uint8Array, w: number, h: number, fn: (px: Int32Array, x0: number, y0: number, x1: number, y1: number) => void): void {
  const seen = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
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
      for (let k = i; k < prev.length && prev[k].a <= r.b + 1; k++) parent[find(r.g)] = find(prev[k].g);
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
    let O = 0;
    let c = 0;
    for (let k = 0; k < cnt.length; k++)
      if (cnt[k] && cnt[k] <= d * 1.5 + 1) {
        O += sum[k] / cnt[k];
        c++;
      }
    if (!c || t1 - t0 < d * minAspect) continue;
    if (straight && t1 - t0 < straight) {
      // 弧の、縦横に近い所（戸の弧の端）は線にしない: 両端と中ほどの芯が同じ直線に乗らなければ、曲がっている
      const mid = (f0: number, f1: number) => {
        const a = Math.floor(cnt.length * f0);
        const b = Math.max(a + 1, Math.ceil(cnt.length * f1));
        const v: number[] = [];
        for (let k = a; k < b; k++) if (cnt[k] && cnt[k] <= d * 1.5 + 1) v.push(sum[k] / cnt[k]);
        return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN;
      };
      const [p, q, r] = [mid(0, 0.15), mid(0.42, 0.58), mid(0.85, 1)];
      if (Math.abs(q - (p + r) / 2) > 0.7 || Math.abs(p - r) > 1.6) continue;
    }
    out.push({ hor, o: O / c, d, t0, t1 });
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
 * 墨の画像（明るさ 0〜255）を線・曲線・塗りにする。戻り値の座標はページの pt（1pt = scale 画素）
 * @param erase 文字として読めた所（画素の四角）。線にしない
 */
export function vectorizeScan(gray: Uint8Array, w: number, h: number, scale: number, erase: { x0: number; y0: number; x1: number; y1: number }[] = []): ScanVectors {
  const mm = (scale * 72) / 25.4; // 紙の 1mm の画素数
  const out: ScanVectors = { segments: [], curves: [], fills: [] };
  const pt = (p: Vec2): Vec2 => ({ x: p.x / scale, y: p.y / scale });
  // --- 太い実線・黒い塗り
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < 150 ? 1 : 0;
  const k = Math.max(1, Math.round(0.27 * mm));
  // 帯の中の細い切れ（方眼の線が横切った跡・外壁の中の細い線）は埋める
  const c = Math.max(1, Math.round(0.13 * mm));
  const solid = erodeMask(dilateMask(dilateMask(erodeMask(bin, w, h, k), w, h, k), w, h, c), w, h, c);
  const thick = [...bars(solid, w, h, true, Math.round(2 * mm), Math.round(3.6 * mm), 1.2), ...bars(solid, w, h, false, Math.round(2 * mm), Math.round(3.6 * mm), 1.2)];
  const poly = (pts: Vec2[]) => {
    const q = pts.map(pt);
    out.fills.push({ polygon: q, color: SCAN_FILL });
    q.forEach((a, i) => out.segments.push({ a, b: q[(i + 1) % q.length], width: 0, dashed: false, source: 'fill', color: SCAN_FILL }));
  };
  const rest = solid.slice();
  for (const b of thick) {
    const lo = b.o - b.d / 2;
    const hi = b.o + b.d / 2;
    poly(b.hor ? [{ x: b.t0, y: lo }, { x: b.t1, y: lo }, { x: b.t1, y: hi }, { x: b.t0, y: hi }] : [{ x: lo, y: b.t0 }, { x: hi, y: b.t0 }, { x: hi, y: b.t1 }, { x: lo, y: b.t1 }]);
    for (let o = Math.max(0, Math.floor(lo - 2)); o < Math.min(b.hor ? h : w, hi + 2); o++) for (let t = b.t0; t < b.t1; t++) rest[b.hor ? o * w + t : t * w + o] = 0;
  }
  const lump = Math.round(1.6 * mm);
  eachBlob(rest, w, h, (px, x0, y0, x1, y1) => {
    if (Math.max(x1 - x0, y1 - y0) < lump || px.length < lump * k * 2) return;
    const g = new Grid(x1 - x0 + 3, y1 - y0 + 3, 1, x0 - 1, y0 - 1);
    const m = new Uint8Array(g.w * g.h);
    for (const i of px) m[(((i / w) | 0) - y0 + 1) * g.w + (i % w) - x0 + 1] = 1;
    const loops = traceMask(m, g, 1.5);
    if (loops.length) poly(loops[0]);
  });
  // --- 細い線: まわり（紙・塗り）より暗い、幅 0.8mm までの所
  const R = Math.max(2, Math.round(0.42 * mm));
  const closed = slide(slide(gray, w, h, R, true), w, h, R, false);
  const near = dilateMask(solid, w, h, 2);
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
  const lines = [...bars(thin, w, h, true, Math.round(0.9 * mm), Math.round(0.75 * mm), 2.5, 9 * mm), ...bars(thin, w, h, false, Math.round(0.9 * mm), Math.round(0.75 * mm), 2.5, 9 * mm)];
  for (const b of lines) {
    const a = b.hor ? { x: b.t0, y: b.o } : { x: b.o, y: b.t0 };
    const c = b.hor ? { x: b.t1, y: b.o } : { x: b.o, y: b.t1 };
    out.segments.push({ a: pt(a), b: pt(c), width: b.d / scale, dashed: false, source: 'stroke', color: INK });
    const hw = Math.ceil(b.d / 2) + 1;
    for (let o = Math.max(0, Math.floor(b.o) - hw); o <= Math.min((b.hor ? h : w) - 1, Math.floor(b.o) + hw); o++) for (let t = b.t0; t < b.t1; t++) thin[b.hor ? o * w + t : t * w + o] = 0;
  }
  // --- 残り（斜めの線・弧）
  eachBlob(thin, w, h, (px, x0, y0, x1, y1) => {
    if (Math.max(x1 - x0, y1 - y0) < 0.5 * mm) for (const i of px) thin[i] = 0;
  });
  const paths = joinPaths(tracePaths(thinMask(thin, w, h), w), Math.round(0.8 * mm));
  const width = Math.max(0.1, 2.5 / scale);
  for (const p of paths)
    fitPath(
      p,
      (a, b) => out.segments.push({ a: pt(a), b: pt(b), width, dashed: false, source: 'stroke', color: INK }),
      (c, a0, sweep) => {
        const n = Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 0.05) || 1;
        const st = sweep / n;
        const kk = (4 / 3) * Math.tan(st / 4) * c.r;
        for (let i = 0; i < n; i++) {
          const [s, e] = [a0 + st * i, a0 + st * (i + 1)];
          const A = { x: c.c.x + Math.cos(s) * c.r, y: c.c.y + Math.sin(s) * c.r };
          const B = { x: c.c.x + Math.cos(e) * c.r, y: c.c.y + Math.sin(e) * c.r };
          out.curves.push({ p0: pt(A), p1: pt({ x: A.x - Math.sin(s) * kk, y: A.y + Math.cos(s) * kk }), p2: pt({ x: B.x + Math.sin(e) * kk, y: B.y - Math.cos(e) * kk }), p3: pt(B), width, dashed: false });
        }
      },
      Math.max(1.1, 0.12 * mm),
      0.4 * mm,
    );
  return out;
}
