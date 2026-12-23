/**
 * 道と家の間の地面を、航空写真から読み取る（three に依らない純粋な関数）。
 *
 * 写真をそのまま貼ると、車の跡・ぼけた白線・圧縮の色むらまで地面の模様になる。そこで写真からは
 *  - 地面の種類（舗装・コンクリート・砂利・土・草）と、大きな明るさの違いだけ
 *  - 駐車場の区画の並び（向き・幅・位置）
 *  - 横断歩道の場所
 * を読み、絵は描き直す。写真で場所が分からない物（マンホールなど）は作らない
 */
import { area2, boundRect, clamp, drain, inRing, mainAxis, ringSigned } from './geom';
import { pixelOf, type PhotoRead } from './photoRead';
import { roadDist, type RoadField, type RoadLine } from './roadField';
import type { EN, Photo } from './types';

/** 地面の種類 */
export const PAVE = 0;
export const CONCRETE = 1;
export const GRAVEL = 2;
export const SOIL = 3;
export const GRASS = 4;
/** 種類ごとの色（sRGB 0..255） */
const TONE: [number, number, number][] = [
  [126, 126, 125],
  [150, 148, 142],
  [150, 143, 130],
  [143, 127, 106],
  [108, 114, 82],
];

export interface GroundMap {
  /** 1 辺のます数・ますの大きさ (m)・範囲の半分 (m)。原点はピン、行は南から */
  n: number;
  cell: number;
  half: number;
  kind: Uint8Array;
  /** RGB と、A = 草の強さ */
  rgba: Uint8Array;
}

/** 駐車場の区画の並び。o から u の向きに count 台、奥行は v の向き */
export interface StallRow {
  o: EN;
  u: EN;
  v: EN;
  count: number;
  width: number;
  depth: number;
  /** 確かさ 0..1 */
  score: number;
}

/** 横断歩道: 道の中心 c、道の向き u、渡る幅（左右の端まで）、奥行 */
export interface Crossing {
  c: EN;
  u: EN;
  left: number;
  right: number;
  depth: number;
}

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** 半径 r の箱の合計（縦横に分けて、足し引きで動かす） */
function boxSum(v: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let a = 0;
    const o = y * w;
    for (let x = 0; x < Math.min(r, w); x++) a += v[o + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) a += v[o + x + r];
      if (x - r - 1 >= 0) a -= v[o + x - r - 1];
      t[o + x] = a;
    }
  }
  const out = new Float32Array(w * h);
  const col = new Float32Array(w);
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) col[x] += t[y * w + x];
  for (let y = 0; y < h; y++) {
    const add = y + r < h ? (y + r) * w : -1;
    const sub = y - r - 1 >= 0 ? (y - r - 1) * w : -1;
    const o = y * w;
    for (let x = 0; x < w; x++) {
      if (add >= 0) col[x] += t[add + x];
      if (sub >= 0) col[x] -= t[sub + x];
      out[o + x] = col[x];
    }
  }
  return out;
}

/** 写真の細かい明暗: まわりの平均に対する比 − 1（日なた・影のどちらでも同じ強さで出る） */
export interface Detail {
  w: number;
  h: number;
  /** 明暗。開けた地面でない所は 0 */
  d: Float32Array;
  /** 開けた地面か */
  open: Uint8Array;
}

export function openDetail(p: Photo, field: RoadField | null, rings: EN[][], half: number): Detail {
  const { width: w, height: h, data } = p;
  const mx = (p.east - p.west) / w;
  const my = (p.north - p.south) / h;
  const open = new Uint8Array(w * h);
  const L = new Float32Array(w * h);
  const wt = new Float32Array(w * h);
  const q = { e: 0, n: 0 };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      q.e = p.west + (x + 0.5) * mx;
      q.n = p.north - (y + 0.5) * my;
      if (Math.abs(q.e) > half || Math.abs(q.n) > half) continue;
      L[k] = lum(data[k * 4], data[k * 4 + 1], data[k * 4 + 2]);
      if (!field || roadDist(field, q) < -0.4) open[k] = 1;
    }
  // 建物は、写真の倒れ込みの分（2 画素）広げて除く
  const hit: number[] = [];
  for (const ring of rings) {
    const pts = ring.map((q) => pixelOf(p, q)).map((q) => ({ e: q.x, n: q.y }));
    const x0 = clamp(Math.floor(Math.min(...pts.map((q) => q.e))), 2, w - 3);
    const x1 = clamp(Math.ceil(Math.max(...pts.map((q) => q.e))), 2, w - 3);
    const y0 = clamp(Math.floor(Math.min(...pts.map((q) => q.n))), 2, h - 3);
    const y1 = clamp(Math.ceil(Math.max(...pts.map((q) => q.n))), 2, h - 3);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inRing({ e: x + 0.5, n: y + 0.5 }, pts)) hit.push(y * w + x);
  }
  for (const k of hit) {
    open[k] = 0;
    for (const o of [-1, 1, -2, 2]) open[k + o] = open[k + o * w] = 0;
  }
  for (let k = 0; k < wt.length; k++) wt[k] = open[k];
  const r = Math.max(2, Math.round(1.6 / mx));
  const sw = boxSum(wt, w, h, r);
  for (let k = 0; k < wt.length; k++) wt[k] *= L[k];
  const sv = boxSum(wt, w, h, r);
  const d = new Float32Array(w * h);
  for (let k = 0; k < d.length; k++)
    if (open[k]) {
      const m = sv[k] / Math.max(1, sw[k]);
      d[k] = clamp((L[k] - m) / (m + 12), -0.45, 0.45);
    }
  return { w, h, d, open };
}

/**
 * 駐車場の区画: 白線（と、並んだ車）は 2.3〜2.9 m おきに、奥行 4 m 以上そろって繰り返す。
 * 道・家の向きに合わせた 10 × 4.5 m の窓ごとに、奥行の各段で繰り返しの強さと位相を測り、位相がそろっている所だけを区画とする
 */
export function findStalls(...a: Parameters<typeof stallSteps>): StallRow[] {
  return drain(stallSteps(...a));
}

/** avoid = 区画を探さない所（農地・水面。うねや刈り跡の筋を白線と取り違えない） */
function* stallSteps(p: Photo, det: Detail, field: RoadField | null, rings: EN[][], site: EN[] | null, radius: number, avoid?: (p: EN) => boolean): Generator<void, StallRow[]> {
  const mx = (p.east - p.west) / det.w;
  const my = (p.north - p.south) / det.h;
  const px = (e: number, n: number) => {
    const x = (e - p.west) / mx - 0.5;
    const y = (p.north - n) / my - 0.5;
    const i = Math.floor(x);
    const j = Math.floor(y);
    if (i < 0 || j < 0 || i + 1 >= det.w || j + 1 >= det.h) return NaN;
    const k = j * det.w + i;
    if (!det.open[k] || !det.open[k + 1] || !det.open[k + det.w] || !det.open[k + det.w + 1]) return NaN;
    const a = x - i;
    const b = y - j;
    return (det.d[k] * (1 - a) + det.d[k + 1] * a) * (1 - b) + (det.d[k + det.w] * (1 - a) + det.d[k + det.w + 1] * a) * b;
  };
  const raw = (e: number, n: number) => {
    const k = (clamp(Math.floor((p.north - n) / my), 0, det.h - 1) * det.w + clamp(Math.floor((e - p.west) / mx), 0, det.w - 1)) * 4;
    return lum(p.data[k], p.data[k + 1], p.data[k + 2]);
  };
  const NV = 9;
  const DV = 0.5;
  const DU = 0.3;
  const periods = [2.3, 2.4, 2.5, 2.6, 2.7, 2.85];
  const table = new Map<string, { c: Float32Array; s: Float32Array }>();
  const basis = (per: number, nu: number) => {
    const key = `${per}|${nu}`;
    let t = table.get(key);
    if (!t) {
      t = { c: new Float32Array(nu), s: new Float32Array(nu) };
      for (let i = 0; i < nu; i++) {
        const a = (((i + 0.5) * DU - (nu * DU) / 2) / per) * Math.PI * 2;
        // 端をなめらかに落とす（窓の端の影響を減らす）
        const win = 0.5 - 0.5 * Math.cos(((i + 0.5) / nu) * Math.PI * 2);
        t.c[i] = Math.cos(a) * win;
        t.s[i] = Math.sin(a) * win;
      }
      table.set(key, t);
    }
    return t;
  };
  const buf = new Float32Array(NV * 64);
  /** 中心 c・並びの向き u の窓。len = 長さ (m) */
  const test = (c: EN, u: EN, len: number, pers: number[]) => {
    const nu = Math.min(64, Math.round(len / DU));
    let ok = 0;
    for (let j = 0; j < NV; j++) {
      const t = (j - (NV - 1) / 2) * DV;
      for (let i = 0; i < nu; i++) {
        const s = (i + 0.5) * DU - (nu * DU) / 2;
        const v = px(c.e + u.e * s - u.n * t, c.n + u.n * s + u.e * t);
        if (v === v) {
          buf[j * nu + i] = v;
          ok++;
        } else buf[j * nu + i] = 0;
      }
      if (j === 2 && ok < nu * 3 * 0.8) return null;
    }
    if (ok < nu * NV * 0.88) return null;
    let best: { score: number; per: number; phase: number; amp: number; coh: number } | null = null;
    for (const per of pers) {
      const b = basis(per, nu);
      let C = 0;
      let S = 0;
      let A = 0;
      let E = 0;
      for (let j = 0; j < NV; j++) {
        let cc = 0;
        let ss = 0;
        for (let i = 0; i < nu; i++) {
          const v = buf[j * nu + i];
          cc += v * b.c[i];
          ss += v * b.s[i];
          E += v * v;
        }
        C += cc;
        S += ss;
        A += Math.hypot(cc, ss);
      }
      const amp = (Math.hypot(C, S) * 4) / (nu * NV);
      const coh = Math.hypot(C, S) / Math.max(1e-6, A);
      const share = (amp * amp) / 2 / Math.max(1e-6, E / (nu * NV));
      const score = coh * Math.min(1, amp / 0.05) * Math.min(1, share / 0.22);
      if (!best || score > best.score) best = { score, per, phase: Math.atan2(S, C), amp, coh };
    }
    return best;
  };

  // 向きの候補: 近くの道と家の向き（区画はどちらかに直角・平行に切られる）
  const axes: { p: EN; a: number }[] = [];
  const fold = (e: number, n: number) => {
    const a = Math.atan2(n, e) % (Math.PI / 2);
    return a < 0 ? a + Math.PI / 2 : a;
  };
  for (const r of field?.roads ?? [])
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i];
      const b = r.pts[i + 1];
      const l = Math.hypot(b.e - a.e, b.n - a.n);
      for (let s = 4; s < l; s += 12) axes.push({ p: { e: a.e + ((b.e - a.e) * s) / l, n: a.n + ((b.n - a.n) * s) / l }, a: fold(b.e - a.e, b.n - a.n) });
    }
  for (const r of rings) {
    const u = mainAxis(r);
    axes.push({ p: boundRect(r).c, a: fold(u.e, u.n) });
  }
  // 向きの候補は 12 m のます目ごとに 1 度だけ選ぶ
  const seen = new Map<number, number[]>();
  const near = (c0: EN) => {
    const gx = Math.floor(c0.e / 12);
    const gy = Math.floor(c0.n / 12);
    const key = gx * 1000 + gy;
    const old = seen.get(key);
    if (old) return old;
    const c = { e: (gx + 0.5) * 12, n: (gy + 0.5) * 12 };
    const got: number[] = [];
    seen.set(key, got);
    for (const x of axes.map((q) => ({ a: q.a, d: Math.hypot(q.p.e - c.e, q.p.n - c.n) })).filter((q) => q.d < 34).sort((q, r) => q.d - r.d)) {
      if (got.every((g) => Math.min(Math.abs(g - x.a), Math.PI / 2 - Math.abs(g - x.a)) > 0.055)) got.push(x.a);
      if (got.length >= 3) break;
    }
    return got;
  };
  const cand: { c: EN; u: EN; score: number; per: number; phase: number }[] = [];
  const STEP = 3;
  for (let n = -radius + 6, line = 0; n <= radius - 6; n += STEP, line++) {
    if (line % 6 === 5) yield;
    for (let e = -radius + 6; e <= radius - 6; e += STEP) {
      const c = { e, n };
      if (e * e + n * n > radius * radius) continue;
      if (Number.isNaN(px(e, n)) || (site && site.length > 2 && inRing(c, site)) || avoid?.(c)) continue;
      for (const a0 of near(c))
        for (const a of [a0, a0 + Math.PI / 2]) {
          const u = { e: Math.cos(a), n: Math.sin(a) };
          const r = test(c, u, 10.2, periods);
          if (r && r.score > 0.42) cand.push({ c, u, score: r.score, per: r.per, phase: r.phase });
        }
    }
  }
  yield;
  cand.sort((a, b) => b.score - a.score);
  const out: StallRow[] = [];
  const overlaps = (c: EN, pad: number) =>
    out.some((r) => {
      const x = (c.e - r.o.e) * r.u.e + (c.n - r.o.n) * r.u.n;
      const y = (c.e - r.o.e) * r.v.e + (c.n - r.o.n) * r.v.n;
      return x > -pad && x < r.count * r.width + pad && y > -pad && y < r.depth + pad;
    });
  const road = roadTone(p, field);
  yield;
  let tries = 0;
  for (const k of cand) {
    if (overlaps(k.c, 1)) continue;
    if (++tries % 40 === 0) yield;
    // 向き・奥行の位置・間隔を細かく合わせる
    let best = { ...k, score: 0 };
    const a0 = Math.atan2(k.u.n, k.u.e);
    for (const da of [0, -0.035, 0.035, -0.07, 0.07]) {
      const u = { e: Math.cos(a0 + da), n: Math.sin(a0 + da) };
      for (let t = -2; t <= 2; t += 0.5) {
        const c = { e: k.c.e - u.n * t, n: k.c.n + u.e * t };
        const r = test(c, u, 10.2, [k.per - 0.07, k.per, k.per + 0.07]);
        if (r && r.score * (1 + r.amp) > best.score) best = { c, u, score: r.score * (1 + r.amp), per: r.per, phase: r.phase };
      }
    }
    if (best.score < 0.6) continue;
    const { u, per } = best;
    // 白線（明るい所）の位置
    const s0 = (best.phase / (Math.PI * 2)) * per;
    const at = (s: number): EN => ({ e: best.c.e + u.e * s, n: best.c.n + u.n * s });
    const good = (s: number) => {
      const c = at(s + per / 2);
      if (site && site.length > 2 && ringSigned(c, site) < 3) return false;
      if (overlaps(c, 0.6)) return false;
      const r = test(c, u, per * 2.6, [per]);
      if (!r || r.score < 0.33) return false;
      const d = Math.abs(((((r.phase / (Math.PI * 2)) * per + (s + per / 2) - s0) % per) + per * 1.5) % per - per / 2);
      return d < per * 0.24;
    };
    let i0 = 0;
    let i1 = 0;
    while (i0 > -30 && good(s0 + (i0 - 1) * per)) i0--;
    while (i1 < 30 && good(s0 + i1 * per)) i1++;
    const v = { e: -u.n, n: u.e };
    const depth = 4.8;
    // 前か後ろに、車が出入りできる通路（道でもよい）がある所だけ
    const aisle = (sg: number) => {
      let ok = 0;
      let all = 0;
      for (let i = i0; i < i1; i++)
        for (const d of [3.2, 4.4, 5.6]) {
          const c = at(s0 + (i + 0.5) * per);
          const q = { e: c.e + v.e * sg * d, n: c.n + v.n * sg * d };
          all++;
          if (px(q.e, q.n) === px(q.e, q.n) || (field && roadDist(field, q) > -0.6)) ok++;
        }
      return ok / Math.max(1, all);
    };
    const way = [aisle(-1), aisle(1)];
    if (i1 - i0 < 3 || Math.max(...way) < 0.8 || (i1 - i0 === 3 && best.score < 0.85)) continue;
    // 並びの全体で、線に重なる明るさが一番大きくなる間隔・位置・向きに合わせ直す（窓ごとの測りのずれを溜めない）
    const half = (i0 + i1) / 2;
    const mid0 = at(s0 + half * per);
    const lineAt = (ang: number, pp: number, off: number, i: number) => {
      const uu = { e: Math.cos(ang), n: Math.sin(ang) };
      const x = (i - half) * pp + off;
      let a = 0;
      let c = 0;
      for (const y of [-1.8, -0.9, 0, 0.9, 1.8]) {
        const d0 = px(mid0.e + uu.e * x - uu.n * y, mid0.n + uu.n * x + uu.e * y);
        if (d0 !== d0) continue;
        a += d0;
        c++;
      }
      return c ? a / c : 0;
    };
    const ang0 = Math.atan2(u.n, u.e);
    let fit = { v: -Infinity, ang: ang0, pp: per, off: 0 };
    for (const da of [0, -0.02, 0.02, -0.04, 0.04])
      for (let pp = per - 0.16; pp <= per + 0.161; pp += 0.04)
        for (let off = -0.6; off <= 0.61; off += 0.15) {
          let v2 = 0;
          for (let i = i0; i <= i1; i++) v2 += lineAt(ang0 + da, pp, off, i);
          if (v2 > fit.v + 1e-9) fit = { v: v2, ang: ang0 + da, pp, off };
        }
    // 1 台ぶんの明るい跡だけで並びと取り違えない: 半分以上の線が、それぞれはっきり見えること
    const each: number[] = [];
    for (let i = i0; i <= i1; i++) each.push(lineAt(fit.ang, fit.pp, fit.off, i));
    each.sort((x, y) => x - y);
    if (each[each.length >> 1] < 0.022 || each[Math.floor(each.length * 0.3)] < 0.01) continue;
    const U = { e: Math.cos(fit.ang), n: Math.sin(fit.ang) };
    const V = { e: -U.n, n: U.e };
    const on2 = (s: number, y: number) => raw(mid0.e + U.e * s + V.e * y, mid0.n + U.n * s + V.n * y);
    // 明るい筋が白線（細い）でなく並んだ白い車（太い）なら、半区画ずらす
    const strip = (s: number) => {
      let a = 0;
      for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) for (const y of [-1, 0, 1]) a += on2(s + x, y);
      return a / 15;
    };
    let on = 0;
    let off = 0;
    for (let i = i0; i < i1; i++) {
      on += strip((i - half) * fit.pp + fit.off) / (i1 - i0);
      off += strip((i + 0.5 - half) * fit.pp + fit.off) / (i1 - i0);
    }
    const cars = on > off * 1.2;
    let count = i1 - i0 + (cars ? 1 : 0);
    let x0 = (i0 - (cars ? 0.5 : 0) - half) * fit.pp + fit.off;
    // 先に決めた並びと重なる端の区画は外す（角で直角に並ぶ所）
    const taken = (x: number) => [-0.45, 0, 0.45].some((k2) => [-2, 0, 2].some((y) => overlaps({ e: mid0.e + U.e * (x + (0.5 + k2) * fit.pp) + V.e * y, n: mid0.n + U.n * (x + (0.5 + k2) * fit.pp) + V.n * y }, 0)));
    while (count > 0 && taken(x0)) {
      x0 += fit.pp;
      count--;
    }
    while (count > 0 && taken(x0 + (count - 1) * fit.pp)) count--;
    // 3 台以下の並びは、家の影や 1 台の車と見分けにくいので描かない
    if (count < 4 || !isPaved(p, mid0, U, V, x0, count * fit.pp, road)) continue;
    out.push({ o: { e: mid0.e + U.e * x0 - (V.e * depth) / 2, n: mid0.n + U.n * x0 - (V.n * depth) / 2 }, u: U, v: V, count, width: fit.pp, depth, score: Math.min(1, best.score) });
  }
  return out;
}

/** 車道の舗装の明るさ（写真の中央値）。道が無ければ 0 */
function roadTone(p: Photo, field: RoadField | null): number {
  if (!field) return 0;
  const v: number[] = [];
  for (let e = -field.half + 2; e < field.half - 2; e += 2.3)
    for (let n = -field.half + 2; n < field.half - 2; n += 2.3) {
      if (roadDist(field, { e, n }) < 1) continue;
      const q = pixelOf(p, { e, n });
      const x = Math.floor(q.x);
      const y = Math.floor(q.y);
      if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue;
      const k = (y * p.width + x) * 4;
      v.push(lum(p.data[k], p.data[k + 1], p.data[k + 2]));
    }
  v.sort((a, b) => a - b);
  return v[v.length >> 1] ?? 0;
}

/**
 * 並びの足元が舗装か。植え込み・林・畑の土・色の付いた屋根・濃い日陰にも同じくらいの間隔の縞があり、白線と取り違えるため、
 * 灰色の所（と赤い車）が大半で、緑・青緑・暗がりが少なく、道の舗装より暗すぎない所だけを区画とする
 */
function isPaved(p: Photo, m: EN, u: EN, v: EN, x0: number, L: number, road: number): boolean {
  if ((globalThis as { __NO_townPaved?: boolean }).__NO_townPaved) return true;
  const ls: number[] = [];
  const warm: number[] = [];
  const c = { ok: 0, green: 0, dark: 0, teal: 0 };
  for (let x = 0.2; x < L; x += 0.4)
    for (let y = -2.9; y < 3; y += 0.4) {
      const q = pixelOf(p, { e: m.e + u.e * (x0 + x) + v.e * y, n: m.n + u.n * (x0 + x) + v.n * y });
      const k = (clamp(Math.floor(q.y), 0, p.height - 1) * p.width + clamp(Math.floor(q.x), 0, p.width - 1)) * 4;
      const [r, g, b] = [p.data[k], p.data[k + 1], p.data[k + 2]];
      const l = lum(r, g, b) + 1;
      ls.push(l);
      if (l < 58) c.dark++;
      if ((g - b) / l > 0.12 && g >= r * 0.94) c.green++;
      if (g - r > 0.15 * l) c.teal++;
      if (l >= 58 && (Math.max(r, g, b) - Math.min(r, g, b) < 0.17 * l || r - g > 0.25 * l)) c.ok++;
    }
  // 土・砂・枯れ草は黄み、青い屋根は青みに寄る（赤い車は数えない）
  for (let x = 0.2; x < L; x += 0.4)
    for (let y = -4.9; y < 5; y += 0.4) {
      const q = pixelOf(p, { e: m.e + u.e * (x0 + x) + v.e * y, n: m.n + u.n * (x0 + x) + v.n * y });
      const k = (clamp(Math.floor(q.y), 0, p.height - 1) * p.width + clamp(Math.floor(q.x), 0, p.width - 1)) * 4;
      const l = lum(p.data[k], p.data[k + 1], p.data[k + 2]) + 1;
      if (p.data[k] - p.data[k + 1] < 0.2 * l) warm.push((p.data[k] - p.data[k + 2]) / l);
    }
  warm.sort((a, b) => a - b);
  const w = warm[warm.length >> 1] ?? 0;
  ls.sort((a, b) => a - b);
  const n = ls.length;
  return w < 0.066 && w > -0.08 && c.ok / n > 0.66 && c.green / n < 0.05 && c.dark / n < 0.2 && c.teal / n < 0.2 && ls[n >> 1] > road * 0.86;
}

/** その点が区画の並びの中か */
export function inStalls(rows: StallRow[], p: EN, pad = 0): boolean {
  return rows.some((r) => {
    const x = (p.e - r.o.e) * r.u.e + (p.n - r.o.n) * r.u.n;
    const y = (p.e - r.o.e) * r.v.e + (p.n - r.o.n) * r.v.n;
    return x > -pad && x < r.count * r.width + pad && y > -pad && y < r.depth + pad;
  });
}

/** 小さな飛び地は、まわりの種類に合わせる（1 か所だけ色の違う斑を残さない） */
function dropSmall(kind: Uint8Array, n: number, cell: number) {
  const seen = new Uint8Array(kind.length);
  const min = [60, 90, 45, 45, 18].map((a) => a / (cell * cell));
  for (let s = 0; s < kind.length; s++) {
    if (seen[s]) continue;
    const k0 = kind[s];
    const list = [s];
    const rim = new Uint32Array(5);
    seen[s] = 1;
    for (let q = 0; q < list.length; q++) {
      const k = list[q];
      const i = k % n;
      for (const [o, ok] of [[-1, i > 0], [1, i < n - 1], [-n, k >= n], [n, k < kind.length - n]] as [number, boolean][]) {
        if (!ok) continue;
        if (kind[k + o] !== k0) rim[kind[k + o]]++;
        else if (!seen[k + o]) {
          seen[k + o] = 1;
          list.push(k + o);
        }
      }
    }
    if (list.length >= min[k0]) continue;
    let b = -1;
    for (let m = 0; m < 5; m++) if (rim[m] && (b < 0 || rim[m] > rim[b])) b = m;
    if (b >= 0) for (const k of list) kind[k] = b;
  }
}

/**
 * 家のまわり（壁から 4.5 m まで）は、1 軒ごとに 1 種類にそろえる。隣との境は 2 軒のまん中のまっすぐな線になり、
 * 写真の色むらの形がそのまま庭の形にならない
 */
function yards(kind: Uint8Array, fixed: Uint8Array, rings: EN[][], n: number, cell: number, H: number) {
  const own = new Int32Array(n * n).fill(-1);
  const d = new Float32Array(n * n).fill(1e6);
  rings.forEach((r, id) => {
    const px = (v: number) => clamp(Math.floor((v + H) / cell), 0, n - 1);
    for (let j = px(Math.min(...r.map((q) => q.n))); j <= px(Math.max(...r.map((q) => q.n))); j++)
      for (let i = px(Math.min(...r.map((q) => q.e))); i <= px(Math.max(...r.map((q) => q.e))); i++)
        if (inRing({ e: (i + 0.5) * cell - H, n: (j + 0.5) * cell - H }, r)) {
          own[j * n + i] = id;
          d[j * n + i] = 0;
        }
  });
  const pass = (from: number, to: number, st: number, nb: [number, number, number][]) => {
    for (let j = from; j !== to; j += st)
      for (let i = from; i !== to; i += st) {
        const k = j * n + i;
        for (const [dx, dy, w] of nb) {
          const x = i + dx;
          const y = j + dy;
          if (x < 0 || y < 0 || x >= n || y >= n) continue;
          const v = d[y * n + x] + w * cell;
          if (v < d[k]) {
            d[k] = v;
            own[k] = own[y * n + x];
          }
        }
      }
  };
  pass(0, n, 1, [[-1, 0, 1], [0, -1, 1], [-1, -1, 1.414], [1, -1, 1.414]]);
  pass(n - 1, -1, -1, [[1, 0, 1], [0, 1, 1], [1, 1, 1.414], [-1, 1, 1.414]]);
  const cnt = new Float32Array(rings.length * 5);
  for (let k = 0; k < kind.length; k++) if (own[k] >= 0 && d[k] > 0 && d[k] < 4.5) cnt[own[k] * 5 + kind[k]]++;
  const pick = rings.map((_, id) => {
    const c = cnt.subarray(id * 5, id * 5 + 5);
    const all = c[0] + c[1] + c[2] + c[3] + c[4] || 1;
    if (c[GRASS] / all > 0.45) return GRASS;
    if ((c[SOIL] + c[GRAVEL] + c[GRASS]) / all > 0.3) return c[SOIL] > c[GRAVEL] ? SOIL : GRAVEL;
    return c[CONCRETE] / all > 0.4 ? CONCRETE : PAVE;
  });
  const small = rings.map((r) => Math.abs(area2(r)) / 2 < 160);
  for (let k = 0; k < kind.length; k++) {
    if (fixed[k] || own[k] < 0 || d[k] >= 4.5) continue;
    // 舗装と読めた小さな家のまわりは、壁から 2.2 m までをコンクリートの犬走り・土間に（道の舗装と見分けるため。推測）
    kind[k] = pick[own[k]] === PAVE && small[own[k]] && d[k] < 2.2 ? CONCRETE : pick[own[k]];
  }
}

/** 写真の色から、地面の種類の地図を作る。細かい斑は多数決で消す */
/** keep = 読み取った色のまま残す所（農地・水面。1 枚ごとの色の違いが手がかりになる） */
export function groundMap(...a: Parameters<typeof mapSteps>): GroundMap {
  return drain(mapSteps(...a));
}

export function* mapSteps(p: Photo, read: PhotoRead, rows: StallRow[], rings: EN[][], half: number, keep?: (p: EN) => boolean): Generator<void, GroundMap> {
  const cell = 1;
  const H = Math.min(half, -p.west, p.east, -p.south, p.north);
  const n = Math.max(8, Math.round((H * 2) / cell));
  const N = n * n;
  const col = new Float32Array(N * 3);
  const green = new Float32Array(N);
  for (let j = 0; j < n; j++) {
    if (j % 40 === 39) yield;
    for (let i = 0; i < n; i++) {
      const x0 = Math.round((((i + 0.5) * cell - H - p.west) / (p.east - p.west)) * p.width);
      const y0 = Math.round(((p.north - (j + 0.5) * cell + H) / (p.north - p.south)) * p.height);
      const k = j * n + i;
      let c = 0;
      for (let y = Math.max(0, y0 - 1); y <= Math.min(read.h - 1, y0 + 1); y++)
        for (let x = Math.max(0, x0 - 1); x <= Math.min(read.w - 1, x0 + 1); x++) {
          const s = y * read.w + x;
          for (let m = 0; m < 3; m++) col[k * 3 + m] += read.ground[s * 3 + m];
          green[k] += read.green[s];
          c++;
        }
      for (let m = 0; m < 3; m++) col[k * 3 + m] /= Math.max(1, c);
      green[k] /= Math.max(1, c);
    }
  }
  const Y = new Float32Array(N);
  for (let k = 0; k < N; k++) Y[k] = lum(col[k * 3], col[k * 3 + 1], col[k * 3 + 2]);
  const kept = new Uint8Array(N);
  if (keep) for (let k = 0; k < N; k++) {
    if (k % 8000 === 7999) yield;
    if (keep({ e: ((k % n) + 0.5) * cell - H, n: (Math.floor(k / n) + 0.5) * cell - H })) kept[k] = 1;
  }
  yield;
  const some = Y.filter((_, i) => i % 7 === 0 && !kept[i]).sort();
  const med = some[some.length >> 1] || 1;
  let kind = new Uint8Array(N);
  for (let k = 0; k < N; k++) {
    const r = col[k * 3];
    const g = col[k * 3 + 1];
    const b = col[k * 3 + 2];
    // 赤・紫のかぶりは地面の色ではない（車・看板・圧縮のにじみ）: 黄みだけを土の手がかりにする
    const warm = (Math.min(r, g * 1.06) * 0.5 + g * 0.5 - b) / (Y[k] + 1);
    kind[k] = green[k] > 0.42 ? GRASS : warm > 0.115 ? SOIL : warm > 0.06 ? GRAVEL : Y[k] > med * 1.2 ? CONCRETE : PAVE;
  }
  // 区画の並びとその前の通路は、ひと続きの舗装
  const fixed = kept.slice();
  for (const r of rows) {
    const L = r.count * r.width;
    for (let x = -1.4; x <= L + 1.4; x += cell / 2)
      for (let y = -1.4; y <= r.depth + 1.4; y += cell / 2) {
        const i = Math.floor((r.o.e + r.u.e * x + r.v.e * y + H) / cell);
        const j = Math.floor((r.o.n + r.u.n * x + r.v.n * y + H) / cell);
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        kind[j * n + i] = PAVE;
        fixed[j * n + i] = 1;
      }
  }
  yield;
  // 細かい斑は、まわりの多数決で消す
  const best = new Float32Array(N);
  for (const R of [2, 3]) {
    const from = kind;
    const v = new Float32Array(N);
    const to = kind.slice();
    for (let k = 0; k < N; k++) best[k] = 0;
    for (let m = 0; m < 5; m++) {
      for (let k = 0; k < N; k++) v[k] = from[k] === m ? 1 : 0;
      const c = boxSum(v, n, n, R);
      for (let k = 0; k < N; k++) {
        // 同数なら、もとの種類を残す
        const s = c[k] + (from[k] === m ? 0.5 : 0);
        if (s > best[k]) {
          best[k] = s;
          if (!fixed[k]) to[k] = m;
        }
      }
      yield;
    }
    kind = to;
  }
  dropSmall(kind, n, cell);
  yield;
  yards(kind, fixed, rings, n, cell, H);
  yield;
  // 大きな明るさの違い（6 m の平均）だけは写真のまま
  const R = Math.round(6 / cell);
  const wide = boxSum(Y, n, n, R);
  const area = (i: number) => Math.min(n - 1, i + R) - Math.max(0, i - R) + 1;
  const rgba = new Uint8Array(N * 4);
  for (let k = 0; k < N; k++) {
    if (kept[k]) {
      for (let m = 0; m < 3; m++) rgba[k * 4 + m] = clamp(Math.round(col[k * 3 + m]), 0, 255);
      rgba[k * 4 + 3] = clamp(Math.round(green[k] * 255), 0, 255);
      continue;
    }
    const t = TONE[kind[k]];
    const g = clamp(Math.pow(wide[k] / (area(k % n) * area(Math.floor(k / n))) / med, 0.45), 0.9, 1.1);
    for (let m = 0; m < 3; m++) rgba[k * 4 + m] = clamp(Math.round(t[m] * g), 0, 255);
    rgba[k * 4 + 3] = kind[k] === GRASS ? 255 : 0;
  }
  return { n, cell: (H * 2) / n, half: H, kind, rgba };
}

/**
 * 横断歩道: 交差点から 2.5〜13 m の所で、道の幅いっぱいに、前後の舗装よりはっきり明るい奥行 2.5〜5 m の帯。
 * 車・日なたと影の境と間違えないよう、道の左右どちらの半分でも明るいことを求める
 */
export function findCrossings(p: Photo, field: RoadField | null, radius: number): Crossing[] {
  if (!field) return [];
  const out: Crossing[] = [];
  const L = (q: EN) => {
    const a = pixelOf(p, q);
    const x = Math.floor(a.x);
    const y = Math.floor(a.y);
    if (x < 0 || y < 0 || x >= p.width || y >= p.height) return NaN;
    const k = (y * p.width + x) * 4;
    return lum(p.data[k], p.data[k + 1], p.data[k + 2]);
  };
  const arm = (r: RoadLine, pts: EN[], left: number, right: number) => {
    const j = pts[0];
    if (Math.hypot(j.e, j.n) > radius - 12 || !field.junctions.some((q) => Math.hypot(q.e - j.e, q.n - j.n) < 2)) return;
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) total += Math.hypot(pts[i + 1].e - pts[i].e, pts[i + 1].n - pts[i].n);
    const at = (s: number) => {
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const l = Math.hypot(b.e - a.e, b.n - a.n) || 1;
        if (s <= l || i + 2 === pts.length) return { p: { e: a.e + ((b.e - a.e) * s) / l, n: a.n + ((b.n - a.n) * s) / l }, u: { e: (b.e - a.e) / l, n: (b.n - a.n) / l } };
        s -= l;
      }
      return { p: pts[0], u: { e: 1, n: 0 } };
    };
    const max = Math.min(26, total - 1);
    const DS = 0.5;
    const side: [number[], number[]] = [[], []];
    for (let s = 0; s <= max; s += DS) {
      const q = at(s);
      for (const h of [0, 1]) {
        const w = (h ? right : left) - r.walk - 0.5;
        const v: number[] = [];
        for (let t = 0.4; t < w; t += 0.4) {
          const x = L({ e: q.p.e + (h ? q.u.n : -q.u.n) * t, n: q.p.n + (h ? -q.u.e : q.u.e) * t });
          if (x === x) v.push(x);
        }
        side[h].push(v.length > 2 ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
      }
    }
    const mean = (a: number[], i0: number, i1: number) => {
      let s = 0;
      for (let i = i0; i < i1; i++) s += a[i];
      return s / (i1 - i0);
    };
    let best: { s: number; d: number; k: number } | null = null;
    for (let d = 5; d <= 9; d += 2)
      for (let i = 5; i + d + 5 < side[0].length && i * DS < 15; i++) {
        let k = Infinity;
        for (const a of side) {
          const m = mean(a, i, i + d);
          const b0 = mean(a, i - 4, i - 1);
          const b1 = mean(a, i + d + 1, i + d + 4);
          k = Math.min(k, m / Math.max(1, b0, b1));
        }
        if (k > 1.13 && (!best || k > best.k)) best = { s: (i + d / 2) * DS, d: d * DS, k };
      }
    if (!best) return;
    const q = at(best.s);
    // 道の本当の端に合わせる
    const edge = (sg: number) => {
      let t = 0.5;
      while (t < 14 && roadDist(field, { e: q.p.e - q.u.n * sg * t, n: q.p.n + q.u.e * sg * t }) > r.walk + 0.05) t += 0.1;
      return t;
    };
    const el = edge(1);
    const er = edge(-1);
    if (el + er < 4 || el > left + 2.5 || er > right + 2.5) return;
    if (out.some((x) => Math.hypot(x.c.e - q.p.e, x.c.n - q.p.n) < 5)) return;
    out.push({ c: q.p, u: q.u, left: el, right: er, depth: clamp(best.d, 3, 4) });
  };
  for (const r of field.roads) {
    if (r.width < 4.8) continue;
    arm(r, r.pts, r.left, r.right);
    arm(r, r.pts.slice().reverse(), r.right, r.left);
  }
  return out;
}

/** 区画に止まっている車: 写真で、区画の中が舗装と違う明るさ・色になっている所（色も写真から） */
export interface LotCar {
  c: EN;
  dir: EN;
  /** 0 白 1 銀 2 黒 3 灰 4 紺 5 赤 */
  tone: number;
}
export function parkedCars(p: Photo, rows: StallRow[], max: number): LotCar[] {
  const out: LotCar[] = [];
  const patch = (c: EN, u: EN, v: EN, a: number, b: number) => {
    const s = [0, 0, 0];
    let n = 0;
    for (let x = -a; x <= a + 1e-6; x += 0.4)
      for (let y = -b; y <= b + 1e-6; y += 0.4) {
        const q = pixelOf(p, { e: c.e + u.e * x + v.e * y, n: c.n + u.n * x + v.n * y });
        const k = (clamp(Math.floor(q.y), 0, p.height - 1) * p.width + clamp(Math.floor(q.x), 0, p.width - 1)) * 4;
        for (let m = 0; m < 3; m++) s[m] += p.data[k + m];
        n++;
      }
    return s.map((v2) => v2 / n);
  };
  for (const r of rows) {
    const cells = Array.from({ length: r.count }, (_, i) => {
      const x = (i + 0.5) * r.width;
      const c = { e: r.o.e + r.u.e * x + (r.v.e * r.depth) / 2, n: r.o.n + r.u.n * x + (r.v.n * r.depth) / 2 };
      return { c, rgb: patch(c, r.u, r.v, 0.6, 1.6) };
    });
    // 舗装の明るさ: 前後の通路と空いた区画のうち、暗い方から 3 割の所
    const base = [...[-4.4, 4.4].map((d) => patch({ e: r.o.e + (r.u.e * r.count * r.width) / 2 + r.v.e * (r.depth / 2 + d), n: r.o.n + (r.u.n * r.count * r.width) / 2 + r.v.n * (r.depth / 2 + d) }, r.u, r.v, (r.count * r.width) / 3, 0.8)), ...cells.map((q) => q.rgb)]
      .map((q) => lum(q[0], q[1], q[2]))
      .sort((x, y) => x - y);
    const m = Math.max(60, base[Math.floor(base.length * 0.3)]);
    cells.forEach(({ c, rgb }, i) => {
      const [R, G, B] = rgb;
      const l = lum(R, G, B);
      const red = R - G > 26;
      const blue = B - R > 24;
      if (!red && !blue && l < m * 1.18 && l > m * 0.7) return;
      const tone = red ? 5 : blue ? 4 : l > m * 1.32 ? 0 : l > m * 1.12 ? 1 : l < m * 0.7 ? 2 : 3;
      // 前向き・後ろ向きは写真では分からない: 並びの中でおおむねそろえる
      const back = (i * 7 + r.count) % 5 !== 0;
      out.push({ c, dir: back ? r.v : { e: -r.v.e, n: -r.v.n }, tone });
    });
  }
  return out.sort((a, b) => Math.hypot(a.c.e, a.c.n) - Math.hypot(b.c.e, b.c.n)).slice(0, max);
}

export interface GroundPlan {
  map: GroundMap | null;
  rows: StallRow[];
  crossings: Crossing[];
  cars: LotCar[];
}

/** 写真（色かぶりを直した後）から、地面の一式を読む。時間がかかるので、段ごとに手を止められる形にする（yield の所で画面の操作を通す） */
export function* groundSteps(o: { photo: Photo; read: PhotoRead; field: RoadField | null; rings: EN[][]; site: EN[] | null; house: EN[] | null; radius: number; light?: boolean; keep?: (p: EN) => boolean }): Generator<void, GroundPlan> {
  // 建物の形が分かっている範囲（150 m）の内側だけで区画を探す（外では屋根を地面と取り違える）
  const R = o.radius - 20;
  const det = openDetail(o.photo, o.field, o.rings, o.radius);
  yield;
  const inside = [...(o.site ?? []), ...(o.house ?? [])];
  const site = o.site && o.site.length > 2 ? o.site : o.house && o.house.length > 2 ? o.house : null;
  // __NO_townStalls: 区画線・横断歩道を写真から読まない
  const off = (globalThis as { __NO_townStalls?: boolean }).__NO_townStalls;
  const rows = (off ? [] : yield* stallSteps(o.photo, det, o.field, o.rings, site, R, o.keep)).filter((r) => !inside.some((q) => inStalls([r], q, 1)));
  yield;
  const crossings = off ? [] : findCrossings(o.photo, o.field, o.radius);
  yield;
  const cars = parkedCars(o.photo, rows, o.light ? 30 : 90);
  yield;
  return { map: yield* mapSteps(o.photo, o.read, rows, o.rings, o.radius + 25, o.keep), rows, crossings, cars };
}

/** 白い線の帯（区画線・横断歩道・停止線）。地形に沿わせて敷く */
export function groundMarks(rows: StallRow[], crossings: Crossing[]): { a: EN; b: EN; w: number }[] {
  const out: { a: EN; b: EN; w: number }[] = [];
  for (const r of rows)
    for (let i = 0; i <= r.count; i++) {
      const a = { e: r.o.e + r.u.e * i * r.width, n: r.o.n + r.u.n * i * r.width };
      out.push({ a, b: { e: a.e + r.v.e * r.depth, n: a.n + r.v.n * r.depth }, w: 0.13 });
    }
  for (const c of crossings) {
    const at = (s: number, t: number): EN => ({ e: c.c.e + c.u.e * s - c.u.n * t, n: c.c.n + c.u.n * s + c.u.e * t });
    const h = c.depth / 2;
    const W = c.left + c.right - 0.5;
    const k = Math.max(3, Math.round((W + 0.45) / 0.9));
    for (let i = 0; i < k; i++) {
      const t = -c.right + 0.25 + 0.225 + ((W - 0.45) * i) / (k - 1);
      out.push({ a: at(-h, t), b: at(h, t), w: 0.45 });
    }
    // 停止線: 交差点へ向かう車（左側通行）の車線だけ。横断歩道の 2 m 手前
    out.push({ a: at(h + 2.2, -0.15), b: at(h + 2.2, -c.right + 0.5), w: 0.42 });
  }
  return out;
}
