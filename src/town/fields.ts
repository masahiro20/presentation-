/**
 * 農地と水面（three に依らない純粋な関数）。
 * 農地の場所は地図記号（田・畑。国土地理院）から、道・建物・水面に当たるまで広げる。色は航空写真のまま、
 * 土・草の質感になるように整える。うね・切り株の列・あぜの盛り上がりは推測
 */
import { clamp, inRing } from './geom';
import type { HouseLook } from './house';
import type { Patch } from './lots';
import { pixelOf, type PhotoRead } from './photoRead';
import { roadDist, type RoadField } from './roadField';
import type { EN, MapSpot, Photo } from './types';

export interface FieldMap {
  n: number;
  cell: number;
  half: number;
  /** 0 = 農地でない、1 = 田、2 = 畑・果樹 */
  kind: Uint8Array;
}

export interface Ridge {
  /** 列の線（地面に沿わせる）と、高さ・底の幅 (m) */
  a: EN;
  b: EN;
  h: number;
  w: number;
  color: string;
  /** 端を地面へすぼめる（始点・終点） */
  taper?: [boolean, boolean];
}

export function mapFields(spots: MapSpot[] | undefined, half: number, field: RoadField | null, houses: HouseLook[], water: EN[][] | undefined, site: (p: EN) => number, photo: Photo | null, read: PhotoRead | null): FieldMap | null {
  const seeds = (spots ?? []).filter((s) => s.kind === 'paddy' || s.kind === 'field' || s.kind === 'orchard');
  if (!seeds.length || (globalThis as { __NO_townFields?: boolean }).__NO_townFields) return null;
  const cell = 2;
  const n = Math.round((half * 2) / cell);
  const kind = new Uint8Array(n * n);
  /** 0 = 分からない 1 = 通れる 2 = 止める */
  const stop = new Uint8Array(n * n);
  const ix = (v: number) => Math.floor((v + half) / cell);
  const mark = (ring: EN[], pad: number) => {
    const es = ring.map((p) => p.e);
    const ns = ring.map((p) => p.n);
    for (let j = clamp(ix(Math.min(...ns) - pad), 0, n - 1); j <= clamp(ix(Math.max(...ns) + pad), 0, n - 1); j++)
      for (let i = clamp(ix(Math.min(...es) - pad), 0, n - 1); i <= clamp(ix(Math.max(...es) + pad), 0, n - 1); i++) stop[j * n + i] = 2;
  };
  for (const h of houses) mark(h.ring, 3.5);
  const at = (i: number, j: number): EN => ({ e: (i + 0.5) * cell - half, n: (j + 0.5) * cell - half });
  const wet = water ?? [];
  // 写真の明るさ: 砂利敷き・舗装の庭（明るい灰色）と、木立は農地にしない
  const px = (p: EN) => {
    if (!photo || !read) return null;
    const q = pixelOf(photo, p);
    const x = Math.floor(q.x);
    const y = Math.floor(q.y);
    if (x < 0 || y < 0 || x >= read.w || y >= read.h) return null;
    const k = y * read.w + x;
    const [r, g, b] = [read.ground[k * 3], read.ground[k * 3 + 1], read.ground[k * 3 + 2]];
    return { l: 0.3 * r + 0.59 * g + 0.11 * b, tree: read.tree[k] };
  };
  const ls: number[] = [];
  for (const s of seeds) {
    const q = px(s.p);
    if (q) ls.push(q.l);
  }
  ls.sort((a, b) => a - b);
  const mid = ls.length ? ls[ls.length >> 1] : 0;
  const blocked = (i: number, j: number) => {
    const k = j * n + i;
    if (stop[k]) return stop[k] === 2;
    const p = at(i, j);
    let bad = (field ? roadDist(field, p) > -0.9 : false) || site(p) < 1.5 || wet.some((w) => inRing(p, w));
    if (!bad && mid) {
      const q = px(p);
      if (q && (q.l > mid * 1.55 + 12 || q.tree > 0.75)) bad = true;
    }
    stop[k] = bad ? 2 : 1;
    return bad;
  };
  let any = false;
  for (const s of seeds) {
    const i0 = ix(s.p.e);
    const j0 = ix(s.p.n);
    const v = s.kind === 'paddy' ? 1 : 2;
    const R = Math.round(62 / cell);
    // 記号の場所が範囲の外でも、中へ届く分は塗る: 記号に一番近い範囲内のますから
    const si = clamp(i0, 0, n - 1);
    const sj = clamp(j0, 0, n - 1);
    if (Math.abs(si - i0) > R || Math.abs(sj - j0) > R || blocked(si, sj)) continue;
    const stack = [sj * n + si];
    const seen = new Set(stack);
    while (stack.length) {
      const k = stack.pop()!;
      if (!kind[k]) kind[k] = v;
      any = true;
      const i = k % n;
      const j = (k / n) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= n || b >= n || (a - i0) * (a - i0) + (b - j0) * (b - j0) > R * R) continue;
        const q = b * n + a;
        if (seen.has(q) || blocked(a, b)) continue;
        seen.add(q);
        stack.push(q);
      }
    }
  }
  return any ? { n, cell, half, kind } : null;
}

export function fieldAt(f: FieldMap | null, p: EN): number {
  if (!f) return 0;
  const i = Math.floor((p.e + f.half) / f.cell);
  const j = Math.floor((p.n + f.half) / f.cell);
  return i < 0 || j < 0 || i >= f.n || j >= f.n ? 0 : f.kind[j * f.n + i];
}

/**
 * 地面の色の図を整える: 農地は、写真の色のまま土の色みを足す（灰色のままだと舗装の質感になる）。道の脇は草。
 * 水面は、影として埋められた色を、水の色に戻す
 */
export function tintGround(photo: Photo, read: PhotoRead, map: FieldMap | null, water: EN[][] | undefined, field: RoadField | null): void {
  const mx = (photo.east - photo.west) / read.w;
  const my = (photo.north - photo.south) / read.h;
  if (map)
    for (let y = 0; y < read.h; y++)
      for (let x = 0; x < read.w; x++) {
        const p = { e: photo.west + (x + 0.5) * mx, n: photo.north - (y + 0.5) * my };
        if (!fieldAt(map, p)) continue;
        const k = y * read.w + x;
        const c = [read.ground[k * 3], read.ground[k * 3 + 1], read.ground[k * 3 + 2]];
        const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
        const g = read.green[k];
        const shoulder = field ? clamp((roadDist(field, p) + 2.6) / 1.2, 0, 1) : 0;
        // 土: 赤みへ。もともとの色の差は残す
        const soil = [l * 1.12, l * 0.985, l * 0.8];
        const grass = [l * 0.93, l * 1.06, l * 0.6];
        const w = Math.max(g, shoulder * 0.85);
        for (let i = 0; i < 3; i++) read.ground[k * 3 + i] = c[i] * 0.45 + (soil[i] * (1 - w) + grass[i] * w) * 0.55;
        read.green[k] = Math.max(g * 0.8, shoulder * 0.8);
      }
  for (const ring of water ?? []) {
    const q = ring.map((p) => pixelOf(photo, p));
    const poly = q.map((v) => ({ e: v.x, n: v.y }));
    const x0 = clamp(Math.floor(Math.min(...q.map((v) => v.x))), 0, read.w - 1);
    const x1 = clamp(Math.ceil(Math.max(...q.map((v) => v.x))), 0, read.w - 1);
    const y0 = clamp(Math.floor(Math.min(...q.map((v) => v.y))), 0, read.h - 1);
    const y1 = clamp(Math.ceil(Math.max(...q.map((v) => v.y))), 0, read.h - 1);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        if (inRing({ e: x + 0.5, n: y + 0.5 }, poly)) {
          const k = y * read.w + x;
          read.ground.set([70, 84, 80], k * 3);
          read.green[k] = 0;
        }
  }
}

/** うね・切り株の列と、道沿いのあぜ（敷地の近くだけ） */
export function planRidges(map: FieldMap | null, field: RoadField | null, photo: Photo | null, read: PhotoRead | null, radius: number, groundY: (e: number, n: number) => number): { rows: Ridge[]; banks: Ridge[] } {
  const rows: Ridge[] = [];
  const banks: Ridge[] = [];
  if (!map) return { rows, banks };
  /** 一番近い道の向き（写真から列の向きが読めないとき） */
  const near = (p: EN): EN => {
    let best = { d: Infinity, u: { e: 1, n: 0 } };
    for (const r of field?.roads ?? [])
      for (let i = 0; i + 1 < r.pts.length; i++) {
        const a = r.pts[i];
        const b = r.pts[i + 1];
        const L = Math.hypot(b.e - a.e, b.n - a.n);
        if (L < 6) continue;
        const t = clamp(((p.e - a.e) * (b.e - a.e) + (p.n - a.n) * (b.n - a.n)) / (L * L), 0, 1);
        const d = Math.hypot(p.e - a.e - (b.e - a.e) * t, p.n - a.n - (b.n - a.n) * t);
        if (d < best.d) best = { d, u: { e: (b.e - a.e) / L, n: (b.n - a.n) / L } };
      }
    return best.u;
  };
  const lum = (x: number, y: number) => 0.3 * read!.ground[(y * read!.w + x) * 3] + 0.59 * read!.ground[(y * read!.w + x) * 3 + 1] + 0.11 * read!.ground[(y * read!.w + x) * 3 + 2];
  const tone = (p: EN): { l: number; g: number } => {
    if (!photo || !read) return { l: 118, g: 0 };
    const q = pixelOf(photo, p);
    const x = clamp(Math.floor(q.x), 0, read.w - 1);
    const y = clamp(Math.floor(q.y), 0, read.h - 1);
    return { l: lum(x, y), g: read.green[y * read.w + x] };
  };
  /** 1 枚の農地の中の、筋の向き（明るさの傾きの向きから。はっきりしないときは近い道に平行） */
  const grain = (cells: number[]): EN => {
    let xx = 0;
    let yy = 0;
    let xy = 0;
    let me = 0;
    let mn = 0;
    for (const k of cells) {
      const p = { e: ((k % map.n) + 0.5) * map.cell - map.half, n: (((k / map.n) | 0) + 0.5) * map.cell - map.half };
      me += p.e / cells.length;
      mn += p.n / cells.length;
      if (!photo || !read) continue;
      const q = pixelOf(photo, p);
      const x = Math.floor(q.x);
      const y = Math.floor(q.y);
      if (x < 2 || y < 2 || x > read.w - 3 || y > read.h - 3) continue;
      for (const [dx, dy] of [[0, 0], [1, 1], [-1, 1], [1, -1]]) {
        const gx = clamp(lum(x + dx + 1, y + dy) - lum(x + dx - 1, y + dy), -30, 30);
        const gy = -clamp(lum(x + dx, y + dy + 1) - lum(x + dx, y + dy - 1), -30, 30);
        xx += gx * gx;
        yy += gy * gy;
        xy += gx * gy;
      }
    }
    const c = Math.hypot(xx - yy, 2 * xy) / Math.max(1e-6, xx + yy);
    if (c < 0.12) return near({ e: me, n: mn });
    const a = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
    return { e: Math.cos(a), n: Math.sin(a) };
  };
  const label = new Int32Array(map.n * map.n);
  const R = Math.min(radius - 6, 80);
  const gap = 0.9;
  for (let k0 = 0, id = 0; k0 < label.length; k0++) {
    if (!map.kind[k0] || label[k0]) continue;
    id++;
    const cells = [k0];
    label[k0] = id;
    for (let i = 0; i < cells.length; i++)
      for (const d of [1, -1, map.n, -map.n]) {
        const q = cells[i] + d;
        if (q < 0 || q >= label.length || label[q] || !map.kind[q] || (Math.abs(d) === 1 && ((q / map.n) | 0) !== ((cells[i] / map.n) | 0))) continue;
        label[q] = id;
        cells.push(q);
      }
    if (cells.length < 20) continue;
    const u = grain(cells);
    const v = { e: -u.n, n: u.e };
    const inside = (p: EN) => {
      const i = Math.floor((p.e + map.half) / map.cell);
      const j = Math.floor((p.n + map.half) / map.cell);
      return i >= 0 && j >= 0 && i < map.n && j < map.n && label[j * map.n + i] === id && !(field && roadDist(field, p) > -2.4);
    };
    const kind = map.kind[k0];
    for (let t = -R; t <= R; t += gap) {
      // 遠くで列を終える所は 1 本ごとにずらす（そろえると、畑の中に丸い境目が見える）
      const smax = Math.sqrt(Math.max(0, R * R - t * t)) * (0.72 + 0.28 * Math.abs(Math.sin(t * 12.9898 + id) * 43758.5453 % 1));
      let from: number | null = null;
      const flush = (s1: number) => {
        if (from != null && s1 - from > 8) {
          const a = { e: v.e * t + u.e * from, n: v.n * t + u.n * from };
          const b = { e: v.e * t + u.e * s1, n: v.n * t + u.n * s1 };
          const c = tone({ e: (a.e + b.e) / 2, n: (a.n + b.n) / 2 });
          const crop = kind === 2 && c.g > 0.4;
          const l = clamp(c.l, 60, 175);
          const col = crop ? [l * 0.7, l * 0.8, l * 0.48] : [l * 1.1, l * 1.03, l * 0.86];
          rows.push({ a, b, h: crop ? 0.26 : 0.04, w: crop ? 0.5 : 0.46, color: `#${col.map((q) => Math.round(clamp(q, 0, 255)).toString(16).padStart(2, '0')).join('')}` });
        }
        from = null;
      };
      for (let s = -smax; s <= smax; s += 1.5) {
        const p = { e: v.e * t + u.e * s, n: v.n * t + u.n * s };
        // 土手・溝の斜面には立てない
        const hit = inside(p) && Math.abs(groundY(p.e + v.e, p.n + v.n) - groundY(p.e - v.e, p.n - v.n)) < 0.2;
        if (hit && from == null) from = s;
        else if (!hit) flush(s - 1.5);
      }
      flush(smax);
    }
  }
  // あぜ: 道の縁から 1.2 m 外、その先が農地の所
  for (const r of field?.roads ?? [])
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const a = r.pts[i];
      const b = r.pts[i + 1];
      const L = Math.hypot(b.e - a.e, b.n - a.n);
      const d = { e: (b.e - a.e) / L, n: (b.n - a.n) / L };
      for (const sg of [1, -1]) {
        const off = (sg > 0 ? r.left : r.right) + 1.05;
        const nn = { e: -d.n * sg, n: d.e * sg };
        let line: Ridge[] = [];
        const flush = () => {
          // 途切れ途切れの短い帯は置かない。両端はすぼめる
          if (line.length >= 4) {
            line[0].taper = [true, false];
            line[line.length - 1].taper = [false, true];
            banks.push(...line);
          }
          line = [];
        };
        for (let s = 0; s < L; s += 5) {
          const e = Math.min(L, s + 5);
          const m = (s + e) / 2;
          const q = (k: number, o2: number) => ({ e: a.e + d.e * k + nn.e * o2, n: a.n + d.n * k + nn.n * o2 });
          const steep = (k: number) => Math.abs(groundY(q(k, off + 0.7).e, q(k, off + 0.7).n) - groundY(q(k, off - 0.7).e, q(k, off - 0.7).n)) > 0.16;
          if (!fieldAt(map, q(m, off + 2.4)) || [s, m, e].some((k) => roadDist(field!, q(k, off)) > -0.35 || steep(k)) || Math.hypot(q(m, off).e, q(m, off).n) > radius - 8) flush();
          else line.push({ a: q(s, off), b: q(e, off), h: 0.12, w: 1.3, color: '#5f6344' });
        }
        flush();
      }
    }
  return { rows, banks };
}

export type { Patch };
