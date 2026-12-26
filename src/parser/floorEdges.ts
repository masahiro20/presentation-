/**
 * 壁の無い所にある「床の境目」を、図面に描かれた線から決める（玄関の土間とホール）。
 *
 * 壁で囲まれた範囲を部屋にする読み方では、玄関とホールは 1 つの区画になるか、図面に描かれていない壁の芯の延長で切られる。
 * 設計者は境目を必ず描いている:
 * 玄関では上がり框 = 間隔 1〜16cm の平行な 2 本線で、壁（柱）から壁まで続き、途中で折れたり、斜めになったりする。
 * その線の升を作り、両側の室名から床を塗り広げて、線で止まるかどうかだけを見る。
 * 線が壁から壁まで続いていなければ塗りは回り込むので、家具・戸・寸法の線を境目と取り違えない。形（直線・L 字・斜め）は問わない。
 */
import type { Vec2 } from '../core/types';
import type { Grid } from './raster';

type GridLike = Pick<Grid, 'w' | 'h' | 'res' | 'cellOf'>;
type Stroke = { a: Vec2; b: Vec2; source?: string };

export interface Line {
  u: Vec2;
  n: Vec2;
  /** 法線の向きの位置・線に沿った範囲 */
  o: number;
  t0: number;
  t1: number;
}

const GAP_MIN = 10;
const GAP_MAX = 160;
const PIECE_MIN = 300;

/** 向き（1° 刻み）ごとに、つながる線を 1 本にまとめる */
export function mergedLines(segs: readonly Stroke[], joinGap = 60): Map<number, Line[]> {
  const raw = new Map<number, { o: number; t0: number; t1: number }[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    if (L < 40) continue;
    let deg = Math.round((Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI);
    deg = ((deg % 180) + 180) % 180;
    const r = (deg * Math.PI) / 180;
    const u = { x: Math.cos(r), y: Math.sin(r) };
    const n = { x: -u.y, y: u.x };
    const ta = s.a.x * u.x + s.a.y * u.y;
    const tb = s.b.x * u.x + s.b.y * u.y;
    (raw.get(deg) ?? raw.set(deg, []).get(deg)!).push({ o: ((s.a.x + s.b.x) * n.x + (s.a.y + s.b.y) * n.y) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
  }
  const out = new Map<number, Line[]>();
  for (const [deg, list] of raw) {
    const r = (deg * Math.PI) / 180;
    const u = { x: Math.cos(r), y: Math.sin(r) };
    const n = { x: -u.y, y: u.x };
    list.sort((p, q) => p.o - q.o || p.t0 - q.t0);
    const lines: Line[] = [];
    for (const s of list) {
      let hit: Line | null = null;
      for (let k = lines.length - 1; k >= 0 && s.o - lines[k].o <= 6; k--) if (s.t0 <= lines[k].t1 + joinGap && s.t1 >= lines[k].t0 - joinGap) (hit = lines[k]), (k = -1);
      if (hit) {
        hit.t0 = Math.min(hit.t0, s.t0);
        hit.t1 = Math.max(hit.t1, s.t1);
      } else lines.push({ u, n, ...s });
    }
    out.set(deg, lines.filter((l) => l.t1 - l.t0 >= 150).sort((p, q) => p.o - q.o));
  }
  return out;
}

const overlap = (p: Line, q: Line) => Math.min(p.t1, q.t1) - Math.max(p.t0, q.t0);

/** 同じ間隔で 4 本以上並ぶ線（床板・段・格子・ハッチ）か */
export function inPattern(lines: Line[], i: number): boolean {
  const me = lines[i];
  const near: number[] = [];
  for (let k = i - 1; k >= 0 && me.o - lines[k].o <= 700; k--) if (overlap(me, lines[k]) >= (me.t1 - me.t0) * 0.5) near.push(lines[k].o - me.o);
  for (let k = i + 1; k < lines.length && lines[k].o - me.o <= 700; k++) if (overlap(me, lines[k]) >= (me.t1 - me.t0) * 0.5) near.push(lines[k].o - me.o);
  const has = (d: number) => near.some((v) => Math.abs(v - d) <= Math.max(4, Math.abs(d) * 0.06));
  for (const g of near) {
    if (Math.abs(g) > GAP_MAX || Math.abs(g) < 8) continue;
    // 自分を含む等間隔の並びが 4 本以上
    let n = 1;
    for (let k = 1; k <= 3 && has(g * k); k++) n++;
    for (let k = 1; k <= 3 && has(-g * k); k++) n++;
    if (n >= 4) return true;
  }
  return false;
}

/** 上がり框の候補: 間隔 1〜16cm の平行な 2 本線の、並んでいる区間 */
export function stepPieces(segs: readonly Stroke[]): { a: Vec2; b: Vec2; gap: number }[] {
  const out: { a: Vec2; b: Vec2; gap: number }[] = [];
  for (const [deg, lines] of mergedLines(segs)) {
    const found: typeof out = [];
    const pat = lines.map((_, i) => inPattern(lines, i));
    for (let i = 0; i < lines.length; i++)
      for (let j = i + 1; j < lines.length && lines[j].o - lines[i].o <= GAP_MAX; j++) {
        const [p, q] = [lines[i], lines[j]];
        const gap = q.o - p.o;
        if (gap < GAP_MIN || pat[i] || pat[j]) continue;
        const ov = overlap(p, q);
        if (ov < PIECE_MIN || ov < Math.min(p.t1 - p.t0, q.t1 - q.t0) * 0.7) continue;
        const [t0, t1] = [Math.max(p.t0, q.t0), Math.min(p.t1, q.t1)];
        const o = (p.o + q.o) / 2;
        const at = (t: number) => ({ x: p.u.x * t + p.n.x * o, y: p.u.y * t + p.n.y * o });
        found.push({ a: at(t0), b: at(t1), gap });
      }
    // 斜めの向きに、同じ間隔の組がいくつも並んでいるのは、土間・段の仕上げのハッチ（框は 1 か所だけ）
    const slant = Math.min(deg % 90, 90 - (deg % 90)) > 3;
    if (!slant || found.length < 4) out.push(...found);
  }
  return out;
}

const NB = (w: number) => [1, -1, w, -w];

/**
 * 区画（inside の升）を、境目の升 barrier で a の側と b の側に分ける。分かれないときは null。
 * 返すのは境目の升（ここを壁の升にすると 2 つの区画になる）と、a の側の升。
 * 境目の帯は両側から同時に塗り広げ、出会った所（帯の真ん中）を境にする。どちらにも属さない切れ端は、長く接している側へ
 */
export function splitByBarrier(grid: GridLike, inside: (i: number) => boolean, barrier: Uint8Array, a: number[], b: number[]): { cut: number[]; sideA: number[]; sideB: number[] } | null {
  const { w, h } = grid;
  const N = w * h;
  const side = new Uint8Array(N);
  const ok = (n: number, c: number) => n >= 0 && n < N && !(c % w === 0 && n === c - 1) && !(c % w === w - 1 && n === c + 1) && inside(n);
  const flood = (seeds: number[], v: number): number[] => {
    const q: number[] = [];
    for (const s of seeds) if (inside(s) && !barrier[s] && !side[s]) (side[s] = v), q.push(s);
    for (let k = 0; k < q.length; k++) for (const d of NB(w)) {
      const n = q[k] + d;
      if (!ok(n, q[k]) || barrier[n] || side[n]) continue;
      side[n] = v;
      q.push(n);
    }
    return q;
  };
  const qa = flood(a, 1);
  if (!qa.length || b.some((s) => side[s] === 1)) return null;
  const qb = flood(b, 2);
  if (!qb.length) return null;
  // 切れ端（どちらの塗りも届かない範囲）は、いったん番号を付けておき、先に触れた側へまるごと入れる
  const piece = new Int32Array(N);
  const pieces: number[][] = [[]];
  for (let i = 0; i < N; i++) {
    if (!inside(i) || barrier[i] || side[i] || piece[i]) continue;
    const id = pieces.length;
    const cells = [i];
    piece[i] = id;
    for (let k = 0; k < cells.length; k++) for (const d of NB(w)) {
      const n = cells[k] + d;
      if (!ok(n, cells[k]) || barrier[n] || side[n] || piece[n]) continue;
      piece[n] = id;
      cells.push(n);
    }
    pieces.push(cells);
  }
  let front = [...qa, ...qb];
  while (front.length) {
    const votes = new Map<number, [number, number]>();
    const next: number[] = [];
    for (const c of front) for (const d of NB(w)) {
      const n = c + d;
      if (!ok(n, c) || side[n]) continue;
      if (piece[n]) {
        const v = votes.get(piece[n]) ?? votes.set(piece[n], [0, 0]).get(piece[n])!;
        v[side[c] - 1]++;
        continue;
      }
      side[n] = side[c];
      next.push(n);
    }
    for (const [id, [va, vb]] of votes) for (const c of pieces[id]) if (!side[c]) (side[c] = va >= vb ? 1 : 2), next.push(c);
    front = next;
  }
  const cut: number[] = [];
  const sideA: number[] = [];
  const sideB: number[] = [];
  for (let i = 0; i < N; i++) {
    if (side[i] === 2) sideB.push(i);
    if (side[i] !== 1) continue;
    sideA.push(i);
    if (NB(w).some((d) => ok(i + d, i) && side[i + d] === 2)) cut.push(i);
  }
  return cut.length ? { cut, sideA, sideB } : null;
}

/** 線（中心）を半幅 r の帯にして升に描く。端は end だけ延ばす（框の線は柱の面・仕上げの面の手前で止まる） */
export function paintBarrier(grid: GridLike, out: Uint8Array, pieces: readonly { a: Vec2; b: Vec2; gap: number }[], end = 100): void {
  const { w, h, res } = grid;
  for (const p of pieces) {
    const L = Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) || 1;
    const u = { x: (p.b.x - p.a.x) / L, y: (p.b.y - p.a.y) / L };
    const r = Math.max(p.gap / 2, 30);
    for (let t = -end; t <= L + end; t += res / 2)
      for (let s = -r; s <= r; s += res / 2) {
        const [x, y] = grid.cellOf({ x: p.a.x + u.x * t - u.y * s, y: p.a.y + u.y * t + u.x * s });
        if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = 1;
      }
  }
}

/** 区画のうち、start から塗り広げて線で止まった先の、いちばん広い範囲の升 */
export function largestBeyond(grid: GridLike, inside: (i: number) => boolean, barrier: Uint8Array, start: number): number[] | null {
  const { w, h } = grid;
  const N = w * h;
  const seen = new Uint8Array(N);
  const flood = (s: number): number[] => {
    const q = [s];
    seen[s] = 1;
    for (let k = 0; k < q.length; k++) for (const d of NB(w)) {
      const c = q[k];
      const n = c + d;
      if (n < 0 || n >= N || (c % w === 0 && n === c - 1) || (c % w === w - 1 && n === c + 1) || seen[n] || barrier[n] || !inside(n)) continue;
      seen[n] = 1;
      q.push(n);
    }
    return q;
  };
  if (barrier[start]) return null;
  flood(start);
  let best: number[] | null = null;
  for (let i = 0; i < N; i++) {
    if (seen[i] || barrier[i] || !inside(i)) continue;
    const q = flood(i);
    if (!best || q.length > best.length) best = q;
  }
  return best;
}

/** 框の線 p が、壁 w の開口 op の区間を突き抜けているか（壁の面から両側へ 15cm 以上出ている） */
export function crossesWall(w: { u: Vec2; n: Vec2; o: number; d: number }, op: { t0: number; t1: number }, p: { a: Vec2; b: Vec2 }): boolean {
  const na = p.a.x * w.n.x + p.a.y * w.n.y - w.o;
  const nb = p.b.x * w.n.x + p.b.y * w.n.y - w.o;
  const out = w.d / 2 + 150;
  if (na * nb >= 0 || Math.min(Math.abs(na), Math.abs(nb)) < out) return false;
  const k = na / (na - nb);
  const t = (p.a.x + (p.b.x - p.a.x) * k) * w.u.x + (p.a.y + (p.b.y - p.a.y) * k) * w.u.y;
  return t > op.t0 + 50 && t < op.t1 - 50;
}

/** 床の目地が、境目をまたいで両側へ続いているか（縦か横の同じ向きの線 3 本以上が、どちらの側にも 30cm 以上通る）。続いていれば同じ土間 */
export function jointsContinue(grid: GridLike, a: readonly number[], b: readonly number[], segs: readonly Stroke[]): boolean {
  const { w, h, res } = grid;
  const side = new Uint8Array(w * h);
  for (const i of a) side[i] = 1;
  for (const i of b) side[i] = 2;
  // 文字・建具で切れた目地はつないで見る
  const lines = mergedLines(segs, 900);
  return [0, 90].some((deg) => {
    const os: number[] = [];
    for (const l of lines.get(deg) ?? []) {
      const n = [0, 0, 0];
      for (let t = l.t0; t <= l.t1; t += res) {
        const [x, y] = grid.cellOf({ x: l.u.x * t + l.n.x * l.o, y: l.u.y * t + l.n.y * l.o });
        if (x >= 0 && y >= 0 && x < w && y < h) n[side[y * w + x]]++;
      }
      if (n[1] * res >= 300 && n[2] * res >= 300 && !os.some((o) => Math.abs(o - l.o) < 100)) os.push(l.o);
    }
    return os.length >= 3;
  });
}
