/**
 * 「玄関」と「ホール」の字が 1 つの区画に入ったとき、上がり框の線で 2 つに分ける。
 *
 * 実施図・詳細図は土間のタイルの目地を描かないので、床の描き方の違い（entranceFloor.ts）では分けられない。
 * 框は、区画の縁から縁まで通る 1〜3 本の折れ線（まっすぐ・L 字・斜め）で、玄関の字とホールの字の間を通る。
 * 線の候補を縁から縁へつなぎ、2 つの字を分けるものを採る:
 *   - 框は幅を持つので 2 本線のことが多い。2 本線（150mm まで）の候補があれば、それだけを見る
 *   - 残った候補が離れた所に 2 つ以上あれば、どれが框か決められないので分けない
 *   - 土間に目地が縦横に描かれていれば、目地はすべて玄関の側。ホールにいちばん近い線で分ける
 * 通り芯・寸法線・引出し線（区画の縁を越えて長く続く線）は框ではない。
 *
 * 切り替え: globalThis.__NO_ENTRANCE_FRAME
 */
import type { Vec2 } from '../core/types';
import { chainBits } from './hallJoin';
import type { Grid } from './raster';

type GridLike = Pick<Grid, 'w' | 'h' | 'res' | 'cellOf' | 'centerOf'>;
interface Line {
  a: Vec2;
  b: Vec2;
  /** 端が区画の縁に着いているか */
  endA: boolean;
  endB: boolean;
  double: boolean;
}

const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);

/** 通り芯の一点鎖線の部品（縦横の線だけ）と、吹抜の × を除く。玄関を横切って、床を細かく区切ってしまう */
export function withoutChainLines<T extends { a: Vec2; b: Vec2 }>(segs: T[]): T[] {
  if ((globalThis as { __NO_ENTRANCE_FRAME?: boolean }).__NO_ENTRANCE_FRAME) return segs;
  const drop = new Set<T>();
  for (const [t, o] of [
    ['x', 'y'],
    ['y', 'x'],
  ] as const) {
    const by = new Map<number, { t0: number; t1: number; o: number; s: T }[]>();
    for (const s of segs) {
      const L = Math.abs(s.a[t] - s.b[t]);
      if (L < 6 || L > 3000 || Math.abs(s.a[o] - s.b[o]) > 2) continue;
      const key = Math.round(s.a[o] / 4);
      const bit = { t0: Math.min(s.a[t], s.b[t]), t1: Math.max(s.a[t], s.b[t]), o: s.a[o], s };
      by.set(key, [...(by.get(key) ?? []), bit]);
    }
    for (const bits of by.values()) if (bits.length >= 3 && bits.length < 400) for (const c of chainBits(bits)) drop.add(c.s);
  }
  // 上の階の吹抜の ×（同じ四角の対角線 2 本）
  const diag = segs.filter((s) => Math.abs(s.a.x - s.b.x) >= 700 && Math.abs(s.a.y - s.b.y) >= 700);
  if (diag.length < 400)
    for (const p of diag)
      for (const q of diag) {
        const slope = (s: T) => Math.sign((s.b.x - s.a.x) * (s.b.y - s.a.y));
        if (slope(p) <= slope(q)) continue;
        const lo = (s: T, k: 'x' | 'y') => Math.min(s.a[k], s.b[k]);
        const hi = (s: T, k: 'x' | 'y') => Math.max(s.a[k], s.b[k]);
        if ((['x', 'y'] as const).every((k) => Math.abs(lo(p, k) - lo(q, k)) < 30 && Math.abs(hi(p, k) - hi(q, k)) < 30)) drop.add(p).add(q);
      }
  return drop.size ? segs.filter((s) => !drop.has(s)) : segs;
}

/** 点から線分への距離 */
function toSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2));
  return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
}

/** 玄関の字のまわりに、同じ間隔（200〜650mm）で並ぶ縦横の線（タイルの目地）が、両方の向きにあるか */
function hasTiles(lines: Line[], at: Vec2): boolean {
  return (['x', 'y'] as const).every((k) => {
    const o = k === 'x' ? 'y' : 'x';
    const pos = [...new Set(lines.filter((l) => Math.abs(l.a[k] - l.b[k]) < 5 && Math.min(l.a[o], l.b[o]) < at[o] + 700 && Math.max(l.a[o], l.b[o]) > at[o] - 700 && Math.abs(l.a[k] - at[k]) < 1500).map((l) => Math.round(l.a[k])))];
    return pos.some((p) => pos.some((q) => q - p >= 200 && q - p <= 650 && [2, 3].every((n) => pos.some((r) => Math.abs(p + (q - p) * n - r) <= 6))));
  });
}

/** 一直線上で重なる・続く線をつなぐ */
export function mergeCollinear(segs: { a: Vec2; b: Vec2 }[], gap: number): { a: Vec2; b: Vec2 }[] {
  const out = segs.map((s) => ({ a: s.a, b: s.b }));
  for (let changed = true; changed; ) {
    changed = false;
    outer: for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const [p, q] = dist(out[i].a, out[i].b) >= dist(out[j].a, out[j].b) ? [out[i], out[j]] : [out[j], out[i]];
        const L = dist(p.a, p.b);
        const u = { x: (p.b.x - p.a.x) / L, y: (p.b.y - p.a.y) / L };
        const off = (r: Vec2) => Math.abs((r.x - p.a.x) * u.y - (r.y - p.a.y) * u.x);
        if (off(q.a) > 8 || off(q.b) > 8) continue;
        const t = (r: Vec2) => (r.x - p.a.x) * u.x + (r.y - p.a.y) * u.y;
        const lo = Math.min(t(q.a), t(q.b));
        const hi = Math.max(t(q.a), t(q.b));
        if (lo > L + gap || hi < -gap) continue;
        const t0 = Math.min(0, lo);
        const t1 = Math.max(L, hi);
        out[i] = { a: { x: p.a.x + u.x * t0, y: p.a.y + u.y * t0 }, b: { x: p.a.x + u.x * t1, y: p.a.y + u.y * t1 } };
        out.splice(j, 1);
        changed = true;
        break outer;
      }
  }
  return out;
}

/**
 * ホールの側になる升の番号と、框の線。分けられないときは null
 * @param segs 図面の実線（図面座標 mm）
 */
export function splitAtFrame(grid: GridLike, labels: ArrayLike<number>, label: number, segs: { a: Vec2; b: Vec2 }[], entrance: Vec2, halls: Vec2[]): { cells: number[]; path: Vec2[] } | null {
  if ((globalThis as { __NO_ENTRANCE_FRAME?: boolean }).__NO_ENTRANCE_FRAME || !halls.length) return null;
  const { w, h, res } = grid;
  const at = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === label ? y * w + x : -1;
  };
  const inside = (p: Vec2) => at(p) >= 0;
  /** 区画の縁の近くか（端から線の向きの少し先が区画の外） */
  // 目地のある土間は、目地が壁の手前（窓台・巾木の所）で止まることがあるので 350mm まで
  let reach = 200;
  const atEdge = (p: Vec2, u: Vec2) =>
    !inside(p) ||
    !inside({ x: p.x + u.x * reach, y: p.y + u.y * reach }) ||
    // 壁の角・小口に脇から着く線
    [-1, 1].some((k) => !inside({ x: p.x - u.y * 100 * k + u.x * 60, y: p.y + u.x * 100 * k + u.y * 60 }));
  const raw = segs.filter((s) => dist(s.a, s.b) >= 150 && [0, 0.25, 0.5, 0.75, 1].some((t) => inside({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t })));
  if (raw.length > 600) return null;
  const merged = mergeCollinear(raw, 60).filter((s) => dist(s.a, s.b) >= 350);
  const lines: Line[] = [];
  for (const s of merged) {
    const L = dist(s.a, s.b);
    const u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
    // 区画の中を通る範囲
    let t0 = Infinity;
    let t1 = -Infinity;
    let n = 0;
    for (let t = 0; t <= L; t += 20) if (inside({ x: s.a.x + u.x * t, y: s.a.y + u.y * t })) (t0 = Math.min(t0, t)), (t1 = Math.max(t1, t)), n++;
    if (t1 - t0 < 300 || n * 20 < (t1 - t0) * 0.8) continue;
    // 縁を 350mm（壁の厚さと造作）より先へ越える線は、通り芯・寸法・引出し線
    if (t0 > 350 || L - t1 > 350) continue;
    const a = { x: s.a.x + u.x * t0, y: s.a.y + u.y * t0 };
    const b = { x: s.a.x + u.x * t1, y: s.a.y + u.y * t1 };
    lines.push({ a, b, endA: false, endB: false, double: false });
  }
  const tiled = hasTiles(lines, entrance);
  if (tiled) reach = 350;
  for (const q of lines) {
    const L = dist(q.a, q.b);
    const u = { x: (q.b.x - q.a.x) / L, y: (q.b.y - q.a.y) / L };
    q.endA = atEdge(q.a, { x: -u.x, y: -u.y });
    q.endB = atEdge(q.b, u);
  }
  for (const p of lines)
    p.double = lines.some((q) => {
      if (q === p) return false;
      const L = dist(p.a, p.b);
      const M = dist(q.a, q.b);
      const cross = Math.abs((p.b.x - p.a.x) * (q.b.y - q.a.y) - (p.b.y - p.a.y) * (q.b.x - q.a.x)) / (L * M);
      if (cross > 0.03) return false;
      const d = Math.abs((q.a.x - p.a.x) * (p.b.y - p.a.y) - (q.a.y - p.a.y) * (p.b.x - p.a.x)) / L;
      const t = [q.a, q.b].map((r) => ((r.x - p.a.x) * (p.b.x - p.a.x) + (r.y - p.a.y) * (p.b.y - p.a.y)) / L);
      return d >= 5 && d <= 150 && Math.min(L, Math.max(...t)) - Math.max(0, Math.min(...t)) >= Math.min(L, M) * 0.7;
    });
  // 縁から縁へ、角でつながる 1〜3 本の折れ線
  const paths: { pts: Vec2[]; double: boolean }[] = [];
  const grow = (pts: Vec2[], used: Line[], dbl: boolean, open: boolean): void => {
    if (!open) {
      paths.push({ pts, double: dbl });
      return;
    }
    if (used.length >= 3 || paths.length > 200) return;
    const tip = pts[pts.length - 1];
    for (const q of lines) {
      if (used.includes(q) || toSeg(tip, q.a, q.b) > 60) continue;
      for (const [near, far, farEdge] of [
        [q.a, q.b, q.endB],
        [q.b, q.a, q.endA],
      ] as const)
        if (dist(tip, near) <= 150) grow([...pts, far], [...used, q], dbl && q.double, !farEdge);
    }
  };
  for (const q of lines) {
    if (q.endA) grow([q.a, q.b], [q], q.double, !q.endB);
    if (q.endB && !q.endA) grow([q.b, q.a], [q], q.double, true);
  }
  // 玄関とホールを分けるものだけ
  const m2 = (n: number) => (n * res * res) / 1e6;
  const e = at(entrance);
  const hs = halls.map(at).filter((i) => i >= 0);
  if (e < 0 || !hs.length) return null;
  const good: { pts: Vec2[]; double: boolean; cells: number[] }[] = [];
  for (const p of paths) {
    const block = new Set<number>();
    // 縁との隙間もふさぐ
    const pts = p.pts.map((q) => q);
    const ext = (i: number, j: number) => {
      const L = dist(pts[i], pts[j]) || 1;
      return { x: pts[i].x + ((pts[i].x - pts[j].x) / L) * (reach + 20), y: pts[i].y + ((pts[i].y - pts[j].y) / L) * (reach + 20) };
    };
    const line = [ext(0, 1), ...pts, ext(pts.length - 1, pts.length - 2)];
    for (let k = 0; k + 1 < line.length; k++) {
      const n = Math.ceil(dist(line[k], line[k + 1]) / (res * 0.3)) || 1;
      for (let s = 0; s <= n; s++) {
        const [x, y] = grid.cellOf({ x: line[k].x + ((line[k + 1].x - line[k].x) * s) / n, y: line[k].y + ((line[k + 1].y - line[k].y) * s) / n });
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) if (x + dx >= 0 && y + dy >= 0 && x + dx < w && y + dy < h) block.add((y + dy) * w + x + dx);
      }
    }
    if (block.has(e)) continue;
    const seen = new Set<number>([e]);
    const stack = [e];
    while (stack.length) {
      const c = stack.pop()!;
      for (const d of [1, -1, w, -w]) {
        const q = c + d;
        if (q < 0 || q >= labels.length || seen.has(q) || block.has(q) || labels[q] !== label) continue;
        if ((d === 1 && c % w === w - 1) || (d === -1 && c % w === 0)) continue;
        seen.add(q);
        stack.push(q);
      }
    }
    if (hs.some((i) => seen.has(i) || block.has(i))) continue;
    const cells: number[] = [];
    for (let i = 0; i < labels.length; i++) if (labels[i] === label && !seen.has(i)) cells.push(i);
    if (m2(seen.size) < 0.8 || m2(cells.length) < 0.8) continue;
    good.push({ pts: p.pts, double: p.double, cells });
  }
  if (!good.length) return null;
  good.sort((a, b) => a.cells.length - b.cells.length);
  const trace = (globalThis as { __roomTrace?: string[] }).__roomTrace;
  trace?.push(`框の候補 ${good.slice(0, 12).map((g) => `${m2(g.cells.length).toFixed(1)}㎡${g.double ? '=' : '-'}[${g.pts.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(' ')}]`).join(' / ')}`);
  const near = (list: typeof good) => m2(list[list.length - 1].cells.length - list[0].cells.length) <= 0.5;
  const twin = good.filter((g) => g.double);
  // 土間に目地があれば、ホールにいちばん近い線（目地はすべて玄関の側）。無ければ、候補が 1 か所に集まっているときだけ
  const best = tiled ? good[0] : twin.length ? (near(twin) ? twin[twin.length - 1] : null) : near(good) ? good[good.length - 1] : null;
  if (!best) return null;
  // 框の幅はホールの床に入れる（土間側の線）
  return { cells: best.cells, path: best.pts };
}
