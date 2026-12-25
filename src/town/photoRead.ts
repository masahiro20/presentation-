/**
 * 航空写真から読み取る物（three に依らない純粋な関数）:
 *  - 地面の色: 建物・影・木を除いて、周りの日なたの色で埋めたもの（写真に写り込んだ影と、こちらの太陽の影が二重にならないように）
 *  - 緑の強さ（芝・木）と、木の位置・大きさ
 *  - 屋根の形: 屋根の面ごとの明るさの違いから、寄棟／切妻（棟の向き）／陸屋根を見分ける
 */
import { centroid, clamp, drain, inRing, rectPoint } from './geom';
import type { EN, Photo, Rect, TownRoofKind } from './types';

export interface PhotoRead {
  w: number;
  h: number;
  /** 地面の色（0..255 の RGB。影・建物・木を埋めた後） */
  ground: Float32Array;
  /** 緑の強さ 0..1 */
  green: Float32Array;
  /** 木らしさ 0..1（暗めの緑） */
  tree: Float32Array;
}

const lumOf = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** 緑の強さ: 緑が赤・青より勝っているか（影の中の緑も拾えるよう、明るさで割る） */
export function greenness(r: number, g: number, b: number): number {
  const s = r + g + b + 1;
  return clamp(((2 * g - r - b) / s - 0.035) / 0.07, 0, 1);
}

export function pixelOf(p: Photo, q: EN): { x: number; y: number } {
  return { x: ((q.e - p.west) / (p.east - p.west)) * p.width, y: ((p.north - q.n) / (p.north - p.south)) * p.height };
}

/**
 * 重み付きの縮小 → 拡大で穴を埋める（push-pull）。val は 3 色、w は重み（0 = 穴）
 */
export function fillHoles(...a: Parameters<typeof fillSteps>): Float32Array {
  return drain(fillSteps(...a));
}

function* fillSteps(val: Float32Array, wt: Float32Array, w: number, h: number): Generator<void, Float32Array> {
  const levels: { v: Float32Array; m: Float32Array; w: number; h: number }[] = [{ v: val, m: wt, w, h }];
  while (levels[levels.length - 1].w > 2 && levels[levels.length - 1].h > 2) {
    const a = levels[levels.length - 1];
    const nw = (a.w + 1) >> 1;
    const nh = (a.h + 1) >> 1;
    const v = new Float32Array(nw * nh * 3);
    const m = new Float32Array(nw * nh);
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const k = y * a.w + x;
        const q = (y >> 1) * nw + (x >> 1);
        const g = a.m[k];
        m[q] += g;
        v[q * 3] += a.v[k * 3] * g;
        v[q * 3 + 1] += a.v[k * 3 + 1] * g;
        v[q * 3 + 2] += a.v[k * 3 + 2] * g;
      }
    for (let q = 0; q < nw * nh; q++) {
      const g = m[q];
      if (g > 0) {
        v[q * 3] /= g;
        v[q * 3 + 1] /= g;
        v[q * 3 + 2] /= g;
      }
      m[q] = Math.min(1, g);
    }
    levels.push({ v, m, w: nw, h: nh });
    yield;
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const a = levels[l];
    const c = levels[l + 1];
    for (let y = 0; y < a.h; y++) {
      if (y % 300 === 299) yield;
      const fy = clamp(y / 2 - 0.25, 0, c.h - 1);
      const y0 = Math.floor(fy);
      const y1 = Math.min(c.h - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < a.w; x++) {
        const k = y * a.w + x;
        const g = a.m[k];
        if (g >= 1) continue;
        const fx = clamp(x / 2 - 0.25, 0, c.w - 1);
        const x0 = Math.floor(fx);
        const x1 = Math.min(c.w - 1, x0 + 1);
        const tx = fx - x0;
        for (let ch = 0; ch < 3; ch++) {
          const s =
            (c.v[(y0 * c.w + x0) * 3 + ch] * (1 - tx) + c.v[(y0 * c.w + x1) * 3 + ch] * tx) * (1 - ty) +
            (c.v[(y1 * c.w + x0) * 3 + ch] * (1 - tx) + c.v[(y1 * c.w + x1) * 3 + ch] * tx) * ty;
          a.v[k * 3 + ch] = a.v[k * 3 + ch] * g + s * (1 - g);
        }
      }
    }
  }
  return val;
}

/** 写真を読む。rings = 建物の輪郭（写真の倒れ込みの分、少し広げて除く） */
export function readPhoto(p: Photo, rings: EN[][]): PhotoRead {
  return drain(readSteps(p, rings));
}

export function* readSteps(p: Photo, rings: EN[][]): Generator<void, PhotoRead> {
  const { width: w, height: h, data } = p;
  const N = w * h;
  const green = new Float32Array(N);
  const tree = new Float32Array(N);
  const val = new Float32Array(N * 3);
  const wt = new Float32Array(N).fill(1);
  const mPerPx = (p.east - p.west) / w;
  // 影のしきい値: 写真全体の明るさの中央値の 6 割（地域・撮影の日で明るさが違う）
  const hist = new Uint32Array(256);
  for (let k = 0; k < N; k++) hist[Math.round(lumOf(data[k * 4], data[k * 4 + 1], data[k * 4 + 2]))]++;
  let acc = 0;
  let med = 0;
  while (med < 255 && (acc += hist[med]) < N / 2) med++;
  const shadow = med * 0.68;
  for (let k = 0; k < N; k++) {
    const r = data[k * 4];
    const g = data[k * 4 + 1];
    const b = data[k * 4 + 2];
    val[k * 3] = r;
    val[k * 3 + 1] = g;
    val[k * 3 + 2] = b;
    const l = lumOf(r, g, b);
    const gr = greenness(r, g, b);
    green[k] = gr;
    tree[k] = gr * clamp((med * 1.02 - l) / (med * 0.3), 0, 1);
    if (l < shadow) wt[k] = 0;
    // 車・建物の白い面（周りの地面の色を白く濁らせる）
    else if (l > med * 1.32) wt[k] = 0.05;
    // 赤・青の車や旗
    else if (r - g > 42 || b - r > 30) wt[k] = 0.05;
    if (tree[k] > 0.5) wt[k] = Math.min(wt[k], 0.1);
  }
  yield;
  // 影のふち（半影・圧縮のにじみ）も 1 画素ぶん除く
  const shadowMask = wt.slice();
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (shadowMask[k] > 0 && (shadowMask[k - 1] === 0 || shadowMask[k + 1] === 0 || shadowMask[k - w] === 0 || shadowMask[k + w] === 0)) wt[k] *= 0.15;
    }
  // 建物（1.2 m 広げる）
  for (const ring of rings) {
    const pts = ring.map((q) => pixelOf(p, q));
    const c = pts.reduce((a, q) => ({ x: a.x + q.x / pts.length, y: a.y + q.y / pts.length }), { x: 0, y: 0 });
    const grow = pts.map((q) => {
      const dx = q.x - c.x;
      const dy = q.y - c.y;
      const l = Math.hypot(dx, dy) || 1;
      const k = 1 + 1.6 / mPerPx / l;
      return { e: c.x + dx * k, n: c.y + dy * k };
    });
    const x0 = clamp(Math.floor(Math.min(...grow.map((q) => q.e))), 0, w - 1);
    const x1 = clamp(Math.ceil(Math.max(...grow.map((q) => q.e))), 0, w - 1);
    const y0 = clamp(Math.floor(Math.min(...grow.map((q) => q.n))), 0, h - 1);
    const y1 = clamp(Math.ceil(Math.max(...grow.map((q) => q.n))), 0, h - 1);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        if (inRing({ e: x + 0.5, n: y + 0.5 }, grow)) {
          const k = y * w + x;
          wt[k] = 0;
        }
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const k = y * w + x;
        if (green[k] > 0 && inRing({ e: x + 0.5, n: y + 0.5 }, pts.map((q) => ({ e: q.x, n: q.y })))) green[k] = tree[k] = 0;
      }
  }
  yield;
  const ground = yield* fillSteps(val, wt, w, h);
  return { w, h, ground, green, tree };
}

/** 木の位置と樹冠の半径（m）。木らしさのまとまりを、大きい順に円で取っていく */
export function findTrees(p: Photo, r: PhotoRead, ok: (q: EN) => boolean, max = 260): { e: number; n: number; r: number }[] {
  return drain(treeSteps(p, r, ok, max));
}

export function* treeSteps(p: Photo, r: PhotoRead, ok: (q: EN) => boolean, max = 260): Generator<void, { e: number; n: number; r: number }[]> {
  const mPerPx = (p.east - p.west) / r.w;
  // 1 m のます目にならす
  const G = Math.max(1, Math.round(1 / mPerPx));
  const gw = Math.floor(r.w / G);
  const gh = Math.floor(r.h / G);
  const den = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      let s = 0;
      for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) s += r.tree[(y * G + j) * r.w + x * G + i];
      den[y * gw + x] = s / (G * G);
    }
  const u = G * mPerPx;
  yield;
  const at = (x: number, y: number) => ({ e: p.west + (x + 0.5) * u, n: p.north - (y + 0.5) * u });
  const cand: { x: number; y: number; r: number; s: number }[] = [];
  for (let y = 1; y < gh - 1; y++) {
    if (y % 24 === 23) yield;
    for (let x = 1; x < gw - 1; x++) {
      if (den[y * gw + x] < 0.4) continue;
      // 半径を 1 ますずつ広げて、中の緑が 6 割を切ったら止める
      let best = 0.8;
      let score = den[y * gw + x];
      for (let R = 1; R <= 3; R++) {
        let s = 0;
        let c = 0;
        for (let j = -R; j <= R; j++)
          for (let i = -R; i <= R; i++) {
            if (i * i + j * j > (R + 0.3) * (R + 0.3)) continue;
            const X = x + i;
            const Y = y + j;
            c++;
            if (X >= 0 && Y >= 0 && X < gw && Y < gh) s += den[Y * gw + X];
          }
        if (s / c < 0.58) break;
        best = (R + 0.45) * u;
        score = s;
      }
      cand.push({ x, y, r: best, s: score });
    }
  }
  cand.sort((a, b) => b.r - a.r || b.s - a.s || a.y - b.y || a.x - b.x);
  const out: { e: number; n: number; r: number }[] = [];
  yield;
  for (const [ci, c] of cand.entries()) {
    if (ci % 500 === 499) yield;
    const q = at(c.x, c.y);
    if (out.some((t) => Math.hypot(t.e - q.e, t.n - q.n) < Math.max(t.r, c.r) * 1.25)) continue;
    if (!ok(q)) continue;
    out.push({ ...q, r: c.r });
  }
  // 上限を超えたら、敷地（原点）に近い物から残す
  return out.sort((a, b) => Math.hypot(a.e, a.n) - Math.hypot(b.e, b.n)).slice(0, max);
}

/** 地面の色を引く（0..255） */
export function groundColorAt(p: Photo, r: PhotoRead, q: EN): [number, number, number] {
  const a = pixelOf(p, q);
  const k = clamp(Math.floor(a.y), 0, r.h - 1) * r.w + clamp(Math.floor(a.x), 0, r.w - 1);
  return [r.ground[k * 3], r.ground[k * 3 + 1], r.ground[k * 3 + 2]];
}

/**
 * 写真の色かぶりを直す: 道の舗装は本来ほぼ無彩色なので、日の当たった道の色の中央値が灰色になるように 3 色の強さを合わせる。
 * 直しすぎないよう ±18 % まで。道が無い・拾えない所ではそのまま
 */
export function balancePhoto(p: Photo, roads: EN[][]): Photo {
  const s: [number[], number[], number[], number[]] = [[], [], [], []];
  for (const pts of roads)
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const L = Math.hypot(b.e - a.e, b.n - a.n);
      for (let d = 1; d < L; d += 1.5) {
        const q = pixelOf(p, { e: a.e + ((b.e - a.e) * d) / L, n: a.n + ((b.n - a.n) * d) / L });
        const x = Math.floor(q.x);
        const y = Math.floor(q.y);
        if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue;
        const k = (y * p.width + x) * 4;
        for (let c = 0; c < 3; c++) s[c].push(p.data[k + c]);
        s[3].push(lumOf(p.data[k], p.data[k + 1], p.data[k + 2]));
      }
    }
  if (s[3].length < 60) return p;
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
  const lit = med(s[3]) * 0.85;
  const m = [0, 1, 2].map((c) => med(s[c].filter((_, i) => s[3][i] >= lit)));
  const l = lumOf(m[0], m[1], m[2]);
  const gain = m.map((v, i) => clamp((l * [1.005, 1, 0.985][i]) / Math.max(1, v), 0.82, 1.18));
  const data = new Uint8ClampedArray(p.data.length);
  for (let k = 0; k < data.length; k += 4) {
    data[k] = p.data[k] * gain[0];
    data[k + 1] = p.data[k + 1] * gain[1];
    data[k + 2] = p.data[k + 2] * gain[2];
    data[k + 3] = 255;
  }
  return { ...p, data };
}

/** 屋根の色: 輪郭の内側（端を除く）の中央値。わずかな色みは灰色へ、強い色みは少し抑える。真っ白・真っ黒は写真の飛び・つぶれなので丸める */
export function roofTone(p: Photo, ring: EN[]): string | null {
  const c = centroid(ring);
  const px: [number, number, number, number][] = [];
  const pts = ring.map((q) => ({ e: c.e + (q.e - c.e) * 0.8, n: c.n + (q.n - c.n) * 0.8 }));
  const a = pixelOf(p, { e: Math.min(...pts.map((q) => q.e)), n: Math.max(...pts.map((q) => q.n)) });
  const b = pixelOf(p, { e: Math.max(...pts.map((q) => q.e)), n: Math.min(...pts.map((q) => q.n)) });
  const st = Math.max(1, Math.floor(Math.sqrt(((b.x - a.x) * (b.y - a.y)) / 900)));
  const mx = (p.east - p.west) / p.width;
  const my = (p.north - p.south) / p.height;
  for (let y = Math.floor(a.y); y <= b.y; y += st)
    for (let x = Math.floor(a.x); x <= b.x; x += st) {
      if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue;
      if (!inRing({ e: p.west + (x + 0.5) * mx, n: p.north - (y + 0.5) * my }, pts)) continue;
      const k = (y * p.width + x) * 4;
      px.push([p.data[k], p.data[k + 1], p.data[k + 2], lumOf(p.data[k], p.data[k + 1], p.data[k + 2])]);
    }
  if (px.length < 6) return null;
  // 明るい方の 6 割（日の当たった面）から
  px.sort((u, v) => v[3] - u[3]);
  const lit = px.slice(0, Math.max(4, Math.ceil(px.length * 0.6)));
  const med = (i: number) => lit.map((q) => q[i]).sort((u, v) => u - v)[lit.length >> 1];
  const rgb = [med(0), med(1), med(2)];
  const l = lumOf(rgb[0], rgb[1], rgb[2]);
  const max = Math.max(...rgb);
  const sat = max ? (max - Math.min(...rgb)) / max : 0;
  const keep = clamp((sat - 0.035) / 0.09, 0, 1) * 0.92;
  // 写真は日の当たった明るさなので、素材の色としては少し暗くする
  const L = clamp(l * 0.86, 48, 184);
  // 橙・赤・茶の屋根は、空気のかすみと白飛びで淡く写る: 彩度を戻す（灰色・青には足さない）
  const warm = rgb[0] - rgb[2] > 0 ? clamp((sat - 0.16) / 0.14, 0, 1) : 0;
  const deep = 1 + 0.42 * warm;
  const D = L * (1 - 0.1 * warm);
  return `#${rgb.map((v) => Math.round(clamp(D + (v - l) * keep * deep * (L / Math.max(1, l)), 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

export interface RoofRead {
  kind: TownRoofKind;
  /** 切妻の棟が長手（true）か短手（false）か */
  ridgeLong: boolean;
  /** 見分けの確かさ 0..1（面ごとの明るさの差で説明できた割合の差） */
  confidence: number;
}

/**
 * 屋根の形を、写真の明るさから見分ける。
 * 屋根の面は向きごとに明るさが違う。長方形を対角で 4 つ・棟で 2 つに分け、「面の中のばらつき」が一番小さくなる分け方を選ぶ。
 * 分ける数が多いほどばらつきは減るので、差が小さいときは少ない面（切妻 → 陸屋根）に倒す
 */
export function readRoofKind(p: Photo, r: Rect): RoofRead | null {
  const N = 12;
  const hl = r.long / 2;
  const hs = r.short / 2;
  const smp: { s: number; t: number; l: number }[] = [];
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const s = ((i + 0.5) / N) * 2 - 1;
      const t = ((j + 0.5) / N) * 2 - 1;
      if (Math.abs(s) > 0.9 || Math.abs(t) > 0.88) continue;
      const a = pixelOf(p, rectPoint(r, s * hl, t * hs));
      const x = Math.floor(a.x);
      const y = Math.floor(a.y);
      if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue;
      const k = (y * p.width + x) * 4;
      smp.push({ s, t, l: lumOf(p.data[k], p.data[k + 1], p.data[k + 2]) });
    }
  if (smp.length < 60) return null;
  // 明るい設備・天窓・圧縮のごみに引っ張られないよう、上下 5% を丸める
  const sorted = smp.map((q) => q.l).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.05)];
  const hi = sorted[Math.floor(sorted.length * 0.95)];
  const cost = (group: (q: { s: number; t: number }) => number) => {
    const m = new Map<number, number[]>();
    for (const q of smp) {
      const g = group(q);
      if (g < 0) continue;
      (m.get(g) ?? m.set(g, []).get(g)!).push(clamp(q.l, lo, hi));
    }
    let ss = 0;
    let n = 0;
    for (const v of m.values()) {
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      for (const x of v) ss += (x - mean) * (x - mean);
      n += v.length;
    }
    return ss / Math.max(1, n);
  };
  const flat = cost(() => 0);
  const gl = cost((q) => (Math.abs(q.t) < 0.1 ? -1 : q.t > 0 ? 1 : 0));
  const gs = cost((q) => (Math.abs(q.s) < 0.1 ? -1 : q.s > 0 ? 1 : 0));
  // 寄棟: 妻側の三角は 45 度（奥行 = 短手の半分）
  const hip = cost((q) => {
    const ds = hl - Math.abs(q.s) * hl;
    const dt = hs - Math.abs(q.t) * hs;
    if (Math.abs(ds - dt) < 0.25) return -1;
    return ds < dt ? (q.s > 0 ? 2 : 3) : q.t > 0 ? 1 : 0;
  });
  const g = Math.min(gl, gs);
  // 面の明るさの差が、圧縮のごみ・汚れの大きさに埋もれている: 見分けられない
  const contrast = flat > 1 ? 1 - Math.min(g, hip) / flat : 0;
  if (flat < 25 || contrast < 0.22) return { kind: 'flat', ridgeLong: true, confidence: clamp(1 - contrast * 2, 0, 1) };
  if (hip < g * 0.78) return { kind: 'hip', ridgeLong: true, confidence: contrast };
  return { kind: 'gable', ridgeLong: gl <= gs, confidence: contrast };
}

/**
 * 太陽光パネルを、写真の屋根の面から読む: 屋根のほかの所よりはっきり暗く青黒い、長方形のまとまり（屋根の縁には届かない）。
 * 影・天窓・暗い瓦と取り違えないよう、北を向いた面は見ず、四角く埋まっている割合と、まわりとの差が大きいときだけ採る
 */
export function readSolar(p: Photo, r: Rect, hip: boolean): { s0: number; s1: number; t0: number; t1: number } | null {
  const hl = r.long / 2;
  const hs = r.short / 2;
  let best: { s0: number; s1: number; t0: number; t1: number; score: number } | null = null;
  for (const sg of [1, -1]) {
    // 面の外向き（t の向き = u を左へ 90 度）の北の成分
    if (r.u.e * sg > 0.35) continue;
    const st = 0.4;
    const nx = Math.floor((r.long - 0.8) / st);
    const ny = Math.floor((hs - 0.5) / st);
    if (nx < 6 || ny < 4) continue;
    const L = new Float32Array(nx * ny).fill(-1);
    const blue = new Float32Array(nx * ny);
    const all: number[] = [];
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const s = -hl + 0.4 + (i + 0.5) * st;
        const t = 0.2 + (j + 0.5) * st;
        if (hip && hl - Math.abs(s) < hs - t) continue;
        const a = pixelOf(p, rectPoint(r, s, sg * t));
        const x = Math.floor(a.x);
        const y = Math.floor(a.y);
        if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue;
        const k = (y * p.width + x) * 4;
        L[j * nx + i] = lumOf(p.data[k], p.data[k + 1], p.data[k + 2]);
        blue[j * nx + i] = p.data[k + 2] - p.data[k];
        all.push(L[j * nx + i]);
      }
    if (all.length < 30) continue;
    all.sort((a, b) => a - b);
    const ref = all[Math.floor(all.length * 0.85)];
    if (ref < 78) continue;
    const dark = (k: number) => L[k] >= 0 && L[k] < ref * 0.64 && blue[k] > 4;
    const col = Array.from({ length: nx }, (_, i) => Array.from({ length: ny }, (_, j) => (dark(j * nx + i) ? 1 : 0)).reduce<number>((a, b) => a + b, 0));
    const row = Array.from({ length: ny }, (_, j) => Array.from({ length: nx }, (_, i) => (dark(j * nx + i) ? 1 : 0)).reduce<number>((a, b) => a + b, 0));
    const span = (v: number[], th: number) => {
      const a = v.findIndex((q) => q >= th);
      let b = v.length - 1;
      while (b >= 0 && v[b] < th) b--;
      return [a, b];
    };
    const [i0, i1] = span(col, ny * 0.35);
    const [j0, j1] = span(row, nx * 0.2);
    if (i0 < 0 || j0 < 0 || (i1 - i0 + 1) * st < 2 || (j1 - j0 + 1) * st < 1.2) continue;
    let inn = 0;
    let cnt = 0;
    let out = 0;
    let oc = 0;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (L[j * nx + i] < 0) continue;
        const inside = i >= i0 && i <= i1 && j >= j0 && j <= j1;
        if (inside) {
          cnt++;
          if (dark(j * nx + i)) inn++;
        } else {
          oc++;
          if (dark(j * nx + i)) out++;
        }
      }
    // まわりの屋根が見えていること（面がまるごと暗い = 影か濃い屋根）
    if (cnt < 14 || inn / cnt < 0.72 || oc < (cnt + oc) * 0.22 || out / Math.max(1, oc) > 0.16) continue;
    const score = inn / cnt - out / Math.max(1, oc);
    const t0 = 0.2 + j0 * st;
    const t1 = 0.2 + (j1 + 1) * st;
    if (!best || score > best.score) best = { s0: -hl + 0.4 + i0 * st, s1: -hl + 0.4 + (i1 + 1) * st, t0: sg > 0 ? t0 : -t1, t1: sg > 0 ? t1 : -t0, score };
  }
  if (!best) return null;
  if (hip) {
    // 寄棟: 主な面（台形）からはみ出さない幅に
    const lim = hl - hs + Math.min(Math.abs(best.t0), Math.abs(best.t1)) - 0.15;
    const w = best.s1 - best.s0;
    best.s0 = Math.max(best.s0, -lim);
    best.s1 = Math.min(best.s1, lim);
    if (best.s1 - best.s0 < Math.max(2, w * 0.6)) return null;
  }
  return { s0: best.s0, s1: best.s1, t0: best.t0, t1: best.t1 };
}

/** 写真が無いときの代わり: 無地の土の色（地面の材料を作るためだけに使う） */
export function blankPhoto(half: number): Photo {
  const w = 128;
  const data = new Uint8ClampedArray(w * w * 4);
  for (let k = 0; k < w * w; k++) data.set([158, 154, 144, 255], k * 4);
  return { data, width: w, height: w, west: -half, east: half, south: -half, north: half };
}
