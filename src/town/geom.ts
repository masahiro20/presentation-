/** 平面の幾何と、決まった種からの乱数（three に依らない純粋な関数） */
import type { EN, Rect } from './types';

/** 文字列 → 32 ビットの種（FNV-1a） */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** 種つきの乱数（mulberry32） */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export function area2(ring: EN[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.e * b.n - b.e * a.n;
  }
  return s;
}

/** 反時計回り（東を右・北を上に見て）にそろえ、短い辺・一直線の点を除く */
export function tidyRing(ring: EN[], minLen = 0.25): EN[] {
  let r = ring.filter((p) => Number.isFinite(p.e) && Number.isFinite(p.n));
  if (area2(r) < 0) r = r.slice().reverse();
  let changed = true;
  while (changed && r.length > 4) {
    changed = false;
    for (let i = 0; i < r.length; i++) {
      const a = r[(i + r.length - 1) % r.length];
      const b = r[i];
      const c = r[(i + 1) % r.length];
      const l1 = Math.hypot(b.e - a.e, b.n - a.n);
      const l2 = Math.hypot(c.e - b.e, c.n - b.n);
      const cross = (b.e - a.e) * (c.n - b.n) - (b.n - a.n) * (c.e - b.e);
      if (l1 < minLen || Math.abs(cross) < 0.035 * l1 * l2) {
        r = r.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return r;
}

export function inRing(p: EN, ring: EN[]): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.n > p.n !== b.n > p.n && p.e < ((b.e - a.e) * (p.n - a.n)) / (b.n - a.n) + a.e) c = !c;
  }
  return c;
}

export function segDist(p: EN, a: EN, b: EN): number {
  const dx = b.e - a.e;
  const dy = b.n - a.n;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? clamp(((p.e - a.e) * dx + (p.n - a.n) * dy) / l2, 0, 1) : 0;
  const ex = p.e - a.e - dx * t;
  const ey = p.n - a.n - dy * t;
  return Math.sqrt(ex * ex + ey * ey);
}

/** 輪郭までの距離。内側は負 */
export function ringSigned(p: EN, ring: EN[]): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, segDist(p, ring[i], ring[(i + 1) % ring.length]));
  return inRing(p, ring) ? -d : d;
}

export function centroid(ring: EN[]): EN {
  const c = { e: 0, n: 0 };
  for (const p of ring) {
    c.e += p.e / ring.length;
    c.n += p.n / ring.length;
  }
  return c;
}

/** 建物の主な向き: 辺の向きを 90 度で折りたたんで、長さで重み付けした平均 */
export function mainAxis(ring: EN[]): EN {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const l = Math.hypot(b.e - a.e, b.n - a.n);
    const t = Math.atan2(b.n - a.n, b.e - a.e) * 4;
    sx += Math.cos(t) * l;
    sy += Math.sin(t) * l;
  }
  const t = Math.atan2(sy, sx) / 4;
  return { e: Math.cos(t), n: Math.sin(t) };
}

/** 主な向きに合わせた外接長方形 */
export function boundRect(ring: EN[]): Rect {
  const u = mainAxis(ring);
  const v = { e: -u.n, n: u.e };
  let a0 = Infinity;
  let a1 = -Infinity;
  let b0 = Infinity;
  let b1 = -Infinity;
  for (const p of ring) {
    const a = p.e * u.e + p.n * u.n;
    const b = p.e * v.e + p.n * v.n;
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    b0 = Math.min(b0, b);
    b1 = Math.max(b1, b);
  }
  return makeRect(u, a0, a1, b0, b1);
}

function makeRect(u: EN, a0: number, a1: number, b0: number, b1: number): Rect {
  const v = { e: -u.n, n: u.e };
  const am = (a0 + a1) / 2;
  const bm = (b0 + b1) / 2;
  const c = { e: u.e * am + v.e * bm, n: u.n * am + v.n * bm };
  const la = a1 - a0;
  const lb = b1 - b0;
  return la >= lb ? { c, u, long: la, short: lb } : { c, u: v, long: lb, short: la };
}

/** 長方形の座標（長手 s・短手 t。中心が 0） */
export function rectPoint(r: Rect, s: number, t: number): EN {
  return { e: r.c.e + r.u.e * s - r.u.n * t, n: r.c.n + r.u.n * s + r.u.e * t };
}
export function toRect(r: Rect, p: EN): { s: number; t: number } {
  const x = p.e - r.c.e;
  const y = p.n - r.c.n;
  return { s: x * r.u.e + y * r.u.n, t: -x * r.u.n + y * r.u.e };
}

/**
 * L 字・T 字の輪郭を、重なってよい長方形に分ける（屋根を長方形ごとに掛け、重なりは高い方が見える）。
 * 主な向きに回して頂点の座標で格子に切り、内側だけでできた最大の長方形を、まだ覆っていない面積の大きい順に取る。
 * 長方形で覆えない（斜め・丸い）建物は null
 */
export function coverRects(ringIn: EN[], maxRects = 4, minCover = 0.93): Rect[] | null {
  const ring = tidyRing(ringIn, 0.45);
  if (ring.length < 4) return null;
  const u = mainAxis(ring);
  const v = { e: -u.n, n: u.e };
  const loc = ring.map((p) => ({ e: p.e * u.e + p.n * u.n, n: p.e * v.e + p.n * v.n }));
  const uniq = (vals: number[]) => {
    const s = [...vals].sort((a, b) => a - b);
    const out: number[][] = [];
    for (const x of s) {
      const last = out[out.length - 1];
      if (last && x - last[last.length - 1] < 0.5) last.push(x);
      else out.push([x]);
    }
    return out.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
  };
  const xs = uniq(loc.map((p) => p.e));
  const ys = uniq(loc.map((p) => p.n));
  if (xs.length < 2 || ys.length < 2 || xs.length > 14 || ys.length > 14) return null;
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const inside: boolean[][] = [];
  const cell = (i: number, j: number) => (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
  for (let i = 0; i < nx; i++) {
    inside.push([]);
    for (let j = 0; j < ny; j++) inside[i].push(inRing({ e: (xs[i] + xs[i + 1]) / 2, n: (ys[j] + ys[j + 1]) / 2 }, loc));
  }
  const covered = inside.map((r) => r.map(() => false));
  const total = Math.abs(area2(loc)) / 2;
  const out: Rect[] = [];
  let got = 0;
  while (out.length < maxRects) {
    let best: { i0: number; i1: number; j0: number; j1: number; gain: number; size: number } | null = null;
    for (let i0 = 0; i0 < nx; i0++)
      for (let j0 = 0; j0 < ny; j0++) {
        if (!inside[i0][j0]) continue;
        let jMax = ny;
        for (let i1 = i0; i1 < nx && inside[i1][j0]; i1++) {
          let j = j0;
          while (j < jMax && inside[i1][j]) j++;
          jMax = j;
          for (let j1 = j0; j1 < jMax; j1++) {
            let gain = 0;
            let size = 0;
            for (let i = i0; i <= i1; i++)
              for (let k = j0; k <= j1; k++) {
                const c = cell(i, k);
                size += c;
                if (!covered[i][k]) gain += c;
              }
            if (!best || gain > best.gain + 0.01 || (gain > best.gain - 0.01 && size > best.size)) best = { i0, i1, j0, j1, gain, size };
          }
        }
      }
    if (!best || best.gain < Math.max(1.5, total * 0.03)) break;
    for (let i = best.i0; i <= best.i1; i++) for (let k = best.j0; k <= best.j1; k++) covered[i][k] = true;
    got += best.gain;
    const r = makeRect(u, xs[best.i0], xs[best.i1 + 1], ys[best.j0], ys[best.j1 + 1]);
    if (r.short > 1.2) out.push(r);
  }
  return out.length && got >= total * minCover && got <= total * 1.12 ? out : null;
}

/** 段に分けた計算（generator）を、最後まで続けて行う */
export function drain<T>(g: Generator<void, T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}
