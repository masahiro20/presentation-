/**
 * 道路の場（敷地の周りの地面のどこが道路か・道の端までの距離）。
 *
 * 国土地理院の道路縁（RdEdg。実測の線）と中心線（RdCL）から作る。中心線は幅員が 4 区分しか無いので、
 * 中心線から左右へ道路縁までの距離を測って実際の幅を出す。道路縁の無い細い道は、区分の代表の幅。
 * 結果は「道の端までの距離」（道路の中が正）の格子。描く側は、この距離だけで舗装・側溝・歩道・外側線を地形の上に
 * 塗り分ける（別の板を敷かないので、坂でも浮かない・ちらつかない）。
 */
import { clamp, drain, segDist } from './geom';
import type { EN, TownRoad } from './types';

export interface RoadLine {
  pts: EN[];
  /** 測った幅 (m) と、中心線から左・右の縁までの距離 */
  width: number;
  left: number;
  right: number;
  /** 道路縁で測れたか（測れなければ区分の代表値） */
  measured: boolean;
  /** 歩道の幅 (m)。無ければ 0（幅の広い道だけ。推測） */
  walk: number;
}

export interface RoadField {
  /** 1 辺の画素数・画素の大きさ (m)・範囲の半分 (m)。原点はピン */
  n: number;
  cell: number;
  half: number;
  /** 道の端までの距離 (m)。道路の中が正。±FIELD_RANGE で頭打ち */
  dist: Float32Array;
  /** その場所の歩道の幅 (m) */
  walk: Float32Array;
  /** 白線を引いてよい強さ 0..1（交差点の中・細い道は 0） */
  lines: Float32Array;
  roads: RoadLine[];
  junctions: EN[];
}

export const FIELD_RANGE = 6.3;

/** 測った幅から歩道の幅を見立てる（車道を 2 車線 6〜7 m 残す） */
export function sidewalkWidth(width: number): number {
  return width < 9.5 ? 0 : clamp((width - 7) / 2, 1.3, 3.2);
}

/** 点から向き d へ進んで、最初に当たる線分までの距離（無ければ null） */
function castRay(p: EN, d: EN, segs: [EN, EN][], max: number): number | null {
  let best = Infinity;
  for (const [a, b] of segs) {
    const sx = b.e - a.e;
    const sy = b.n - a.n;
    const den = d.e * sy - d.n * sx;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a.e - p.e) * sy - (a.n - p.n) * sx) / den;
    const k = ((a.e - p.e) * d.n - (a.n - p.n) * d.e) / den;
    if (t > 0.3 && t < max && k >= 0 && k <= 1 && t < best) best = t;
  }
  return best < Infinity ? best : null;
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** 中心線の左右の幅を、道路縁の線で測る */
export function measureRoad(road: TownRoad, segsNear: (p: EN, r: number) => [EN, EN][]): RoadLine {
  const L: number[] = [];
  const R: number[] = [];
  for (let i = 0; i + 1 < road.pts.length; i++) {
    const a = road.pts[i];
    const b = road.pts[i + 1];
    const len = Math.hypot(b.e - a.e, b.n - a.n);
    if (len < 0.5) continue;
    const u = { e: (b.e - a.e) / len, n: (b.n - a.n) / len };
    const k = Math.max(1, Math.round(len / 3));
    for (let j = 0; j < k; j++) {
      const t = (j + 0.5) / k;
      const p = { e: a.e + (b.e - a.e) * t, n: a.n + (b.n - a.n) * t };
      const near = segsNear(p, 14);
      const l = castRay(p, { e: -u.n, n: u.e }, near, 14);
      const r = castRay(p, { e: u.n, n: -u.e }, near, 14);
      if (l != null) L.push(l);
      if (r != null) R.push(r);
    }
  }
  const measured = L.length > 0 && R.length > 0;
  const left = measured ? median(L) : road.width / 2;
  const right = measured ? median(R) : road.width / 2;
  const width = left + right;
  return { pts: road.pts, width, left, right, measured, walk: sidewalkWidth(width) };
}

/** 端点が 3 本以上集まる所 = 交差点 */
export function findJunctions(roads: { pts: EN[] }[]): EN[] {
  const m = new Map<string, { p: EN; n: number }>();
  for (const r of roads)
    for (const p of [r.pts[0], r.pts[r.pts.length - 1]]) {
      const k = `${Math.round(p.e / 1.5)},${Math.round(p.n / 1.5)}`;
      const v = m.get(k);
      if (v) v.n++;
      else m.set(k, { p, n: 1 });
    }
  return [...m.values()].filter((v) => v.n >= 3).map((v) => v.p);
}

export function buildRoadField(...a: Parameters<typeof fieldSteps>): RoadField {
  return drain(fieldSteps(...a));
}

/** 段に分けて作る（画面では yield の所で操作と描画を通す） */
export function* fieldSteps(roadsIn: TownRoad[], edges: EN[][], half: number, cell = 0.25): Generator<void, RoadField> {
  const n = Math.round((half * 2) / cell);
  const N = n * n;
  const dist = new Float32Array(N).fill(-FIELD_RANGE);
  const walk = new Float32Array(N);
  const lines = new Float32Array(N);
  // 道路縁の線分を 16 m のます目に
  const G = 16;
  const buckets = new Map<string, [EN, EN][]>();
  const segs: [EN, EN][] = [];
  for (const line of edges)
    for (let i = 0; i + 1 < line.length; i++) {
      const s: [EN, EN] = [line[i], line[i + 1]];
      if (Math.min(Math.abs(s[0].e), Math.abs(s[1].e)) > half + 20 || Math.min(Math.abs(s[0].n), Math.abs(s[1].n)) > half + 20) continue;
      segs.push(s);
      for (let x = Math.floor(Math.min(s[0].e, s[1].e) / G); x <= Math.floor(Math.max(s[0].e, s[1].e) / G); x++)
        for (let y = Math.floor(Math.min(s[0].n, s[1].n) / G); y <= Math.floor(Math.max(s[0].n, s[1].n) / G); y++) {
          const k = `${x},${y}`;
          const b = buckets.get(k);
          if (b) b.push(s);
          else buckets.set(k, [s]);
        }
    }
  const segsNear = (p: EN, r: number) => {
    const out = new Set<[EN, EN]>();
    for (let x = Math.floor((p.e - r) / G); x <= Math.floor((p.e + r) / G); x++) for (let y = Math.floor((p.n - r) / G); y <= Math.floor((p.n + r) / G); y++) for (const s of buckets.get(`${x},${y}`) ?? []) out.add(s);
    return [...out];
  };
  const roads = roadsIn.filter((r) => r.pts.length > 1 && r.pts.some((p) => Math.abs(p.e) < half + 25 && Math.abs(p.n) < half + 25)).map((r) => measureRoad(r, segsNear));

  const ix = (e: number) => Math.floor((e + half) / cell);
  const iy = (nn: number) => Math.floor((nn + half) / cell);
  const px = (i: number) => (i + 0.5) * cell - half;
  /** 線分の周り pad m の画素を回す（線分の座標での位置で帯だけを通る） */
  const band = (a: EN, b: EN, pad: number, f: (k: number, d: number) => void) => {
    const x0 = clamp(ix(Math.min(a.e, b.e) - pad), 0, n - 1);
    const x1 = clamp(ix(Math.max(a.e, b.e) + pad), 0, n - 1);
    const y0 = clamp(iy(Math.min(a.n, b.n) - pad), 0, n - 1);
    const y1 = clamp(iy(Math.max(a.n, b.n) + pad), 0, n - 1);
    const dx = b.e - a.e;
    const dy = b.n - a.n;
    const l2 = Math.max(1e-9, dx * dx + dy * dy);
    const pad2 = pad * pad;
    for (let j = y0; j <= y1; j++) {
      const qy = px(j) - a.n;
      for (let i = x0; i <= x1; i++) {
        const qx = px(i) - a.e;
        let t = (qx * dx + qy * dy) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = qx - dx * t;
        const ey = qy - dy * t;
        const d2 = ex * ex + ey * ey;
        if (d2 <= pad2) f(j * n + i, Math.sqrt(d2));
      }
    }
  };

  yield;
  // 1. 中心線のまわり（道路になりうる範囲）と、縁の無い道の距離
  const near = new Float32Array(N).fill(Infinity);
  const can = new Uint8Array(N);
  const seedPx: number[] = [];
  for (const [ri, r] of roads.entries()) {
    if (ri % 12 === 11) yield;
    const cap = r.measured ? Math.max(r.left, r.right) * 1.45 + 1.2 : r.width / 2;
    for (let i = 0; i + 1 < r.pts.length; i++)
      band(r.pts[i], r.pts[i + 1], Math.max(cap, r.width / 2) + 3, (k, d) => {
        const rel = d - r.width / 2;
        if (rel < near[k]) {
          near[k] = rel;
          walk[k] = r.walk;
          lines[k] = r.width >= 5.6 ? 1 : 0;
        }
        if (r.measured) {
          if (d <= cap) can[k] = 1;
          if (d <= 0.4) seedPx.push(k);
        } else dist[k] = Math.max(dist[k], r.width / 2 - d);
      });
  }
  yield;
  // 2. 道路縁までの距離と、縁の線の画素（塗り広げを止める壁）
  const ed = new Float32Array(N).fill(FIELD_RANGE);
  const seg = new Int32Array(N).fill(-1);
  for (const [si, s] of segs.entries()) {
    if (si % 150 === 149) yield;
    band(s[0], s[1], FIELD_RANGE, (k, d) => {
      if (d < ed[k]) {
        ed[k] = d;
        seg[k] = si;
      }
    });
  }
  yield;
  const wall = cell * 0.72;
  // 3. 中心線から、縁の線に当たるまで塗り広げる
  const road = new Uint8Array(N);
  const stack: number[] = [];
  for (const k of seedPx)
    if (!road[k] && ed[k] > wall) {
      road[k] = 1;
      stack.push(k);
    }
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % n;
    const visit = (q: number) => {
      if (!road[q] && can[q] && ed[q] > wall) {
        road[q] = 1;
        stack.push(q);
      }
    };
    if (i > 0) visit(k - 1);
    if (i < n - 1) visit(k + 1);
    if (k >= n) visit(k - n);
    if (k < N - n) visit(k + n);
  }
  yield;
  // 4. 距離に符号を付ける。縁の線の上の画素は、近くの道路の画素と線の同じ側かどうかで決める
  const side = (s: [EN, EN], e: number, nn: number) => (s[1].e - s[0].e) * (nn - s[0].n) - (s[1].n - s[0].n) * (e - s[0].e);
  for (let j = 0; j < n; j++) {
    if (j % 200 === 199) yield;
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      let inRoad = road[k] === 1;
      if (!inRoad && ed[k] <= wall && seg[k] >= 0 && can[k]) {
        const s = segs[seg[k]];
        for (let dj = -2; dj <= 2 && !inRoad; dj++)
          for (let di = -2; di <= 2; di++) {
            const x = i + di;
            const y = j + dj;
            if (x < 0 || y < 0 || x >= n || y >= n || !road[y * n + x]) continue;
            if (side(s, px(x), px(y)) * side(s, px(i), px(j)) >= 0) {
              inRoad = true;
              break;
            }
          }
      }
      if (inRoad) dist[k] = Math.max(dist[k], Math.min(ed[k], FIELD_RANGE));
      else if (dist[k] < 0) dist[k] = Math.max(dist[k], -Math.min(ed[k], FIELD_RANGE));
    }
  }
  yield;
  // 5. 交差点の中には白線を引かない
  const junctions = findJunctions(roads).filter((p) => Math.abs(p.e) < half && Math.abs(p.n) < half);
  for (const c of junctions) {
    const w = Math.max(4, ...roads.filter((r) => segDist(c, r.pts[0], r.pts[0]) < 2 || segDist(c, r.pts[r.pts.length - 1], r.pts[r.pts.length - 1]) < 2).map((r) => r.width));
    const rad = w * 0.5 + 4;
    band(c, { e: c.e + 0.01, n: c.n }, rad + 1.5, (k, d) => {
      lines[k] = Math.min(lines[k], clamp((d - rad) / 1.5, 0, 1));
    });
  }
  return { n, cell, half, dist, walk, lines, roads, junctions };
}

/** その場所の「道の端までの距離」（道路の中が正）。範囲の外は −FIELD_RANGE */
export function roadDist(f: RoadField, p: EN): number {
  // 画素の中心の値を、間は直線でつなぐ（描画と同じ）
  const x = (p.e + f.half) / f.cell - 0.5;
  const y = (p.n + f.half) / f.cell - 0.5;
  const i = Math.floor(x);
  const j = Math.floor(y);
  if (i < 0 || j < 0 || i + 1 >= f.n || j + 1 >= f.n) return -FIELD_RANGE;
  const u = x - i;
  const v = y - j;
  const k = j * f.n + i;
  return (f.dist[k] * (1 - u) + f.dist[k + 1] * u) * (1 - v) + (f.dist[k + f.n] * (1 - u) + f.dist[k + f.n + 1] * u) * v;
}
