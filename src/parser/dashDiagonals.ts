/**
 * 短い破線（1 本 40〜250mm）が一直線に並んだ対角線（吹抜の×印）を、1 本の線につなぐ（チケット 62）。
 *
 * 長い断片を基準に同じ直線上をつなぐ読み方では、断片が短いと向きの誤差が先へ行くほど広がり、4m 先の断片が拾えなかった。
 * となりの断片へ順に渡り、つないだ全体の向きで次を探す。
 */
import type { Vec2 } from '../core/types';

type L2 = { a: Vec2; b: Vec2 };
const len = (s: L2) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);

export function dashDiagonals(raw: readonly L2[], min = 1500): L2[] {
  if ((globalThis as { __NO_VOID_DASH?: boolean }).__NO_VOID_DASH) return [];
  const ds = raw.map((s) => (s.a.x <= s.b.x ? { a: s.a, b: s.b } : { a: s.b, b: s.a })).filter((s) => { const L = len(s); return L >= 40 && L <= 250; });
  if (ds.length < 8 || ds.length > 20000) return [];
  ds.sort((p, q) => p.a.x - q.a.x);
  const CELL = 200;
  const hash = new Map<string, number[]>();
  const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  ds.forEach((s, i) => (hash.get(key(s.a.x, s.a.y)) ?? hash.set(key(s.a.x, s.a.y), []).get(key(s.a.x, s.a.y))!).push(i));
  const used = new Uint8Array(ds.length);
  const out: L2[] = [];
  for (let i = 0; i < ds.length; i++) {
    if (used[i]) continue;
    const a = ds[i].a;
    let end = ds[i].b;
    const chain = [i];
    let drawn = len(ds[i]);
    for (;;) {
      const R = Math.hypot(end.x - a.x, end.y - a.y);
      const u = { x: (end.x - a.x) / R, y: (end.y - a.y) / R };
      // 文字・階段の線で途切れた所は、向きが定まってから（10 本以上）だけ 700mm まで飛び越える
      const reach = chain.length >= 10 ? 700 : 200;
      let best = -1;
      let bestGap = Infinity;
      const n = Math.ceil(reach / CELL);
      const cx = Math.floor(end.x / CELL);
      const cy = Math.floor(end.y / CELL);
      for (let gx = cx - 1; gx <= cx + n; gx++)
        for (let gy = cy - n; gy <= cy + n; gy++)
          for (const j of hash.get(`${gx},${gy}`) ?? []) {
            if (used[j] || j === i || chain[chain.length - 1] === j) continue;
            const q = ds[j];
            const gap = (q.a.x - end.x) * u.x + (q.a.y - end.y) * u.y;
            if (gap < -5 || gap > reach || gap >= bestGap) continue;
            const o = (p: Vec2) => Math.abs((p.x - a.x) * -u.y + (p.y - a.y) * u.x);
            const tol = 6 + Math.min(20, (gap + len(q)) * 0.06);
            if (o(q.a) > tol || o(q.b) > tol) continue;
            best = j;
            bestGap = gap;
          }
      if (best < 0) break;
      chain.push(best);
      drawn += len(ds[best]);
      end = ds[best].b;
    }
    const total = Math.hypot(end.x - a.x, end.y - a.y);
    if (chain.length < 8 || total < min || drawn < total * 0.35) continue;
    for (const j of chain) used[j] = 1;
    out.push({ a, b: end });
  }
  return out;
}

/** 2 本の線が、囲む長方形の 2 本の対角線か（どちらも対角線の線上にあり、7 割以上を描いている。端が家具・手すりで欠けていてもよい） */
export function areDiagonalsOf(A: L2, B: L2, bb: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  const W = bb.maxX - bb.minX;
  const H = bb.maxY - bb.minY;
  const D = Math.hypot(W, H);
  const on = (s: L2, down: boolean) => {
    const p0 = down ? { x: bb.minX, y: bb.minY } : { x: bb.minX, y: bb.maxY };
    const u = { x: W / D, y: (down ? H : -H) / D };
    const o = (p: Vec2) => Math.abs((p.x - p0.x) * -u.y + (p.y - p0.y) * u.x);
    return o(s.a) < 130 && o(s.b) < 130 && len(s) >= D * 0.7;
  };
  return (on(A, true) && on(B, false)) || (on(A, false) && on(B, true));
}

/** A が長方形の角から角への線、B がその長方形のもう 1 本の対角線の上を、両側へ延びて通っているとき、その長方形（一辺 1〜4m） */
export function innerCross(A: L2, B: L2): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const bb = { minX: Math.min(A.a.x, A.b.x), maxX: Math.max(A.a.x, A.b.x), minY: Math.min(A.a.y, A.b.y), maxY: Math.max(A.a.y, A.b.y) };
  const W = bb.maxX - bb.minX;
  const H = bb.maxY - bb.minY;
  if (W < 1000 || H < 1000 || W > 4000 || H > 4000) return null;
  const down = (A.b.x - A.a.x) * (A.b.y - A.a.y) > 0;
  const [p, q] = down ? [{ x: bb.minX, y: bb.maxY }, { x: bb.maxX, y: bb.minY }] : [{ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.maxY }];
  const L = len(B);
  const D = Math.hypot(W, H);
  if (L < D * 1.2) return null;
  const u = { x: (B.b.x - B.a.x) / L, y: (B.b.y - B.a.y) / L };
  const ok = (c: Vec2) => {
    const t = (c.x - B.a.x) * u.x + (c.y - B.a.y) * u.y;
    return Math.abs((c.x - B.a.x) * -u.y + (c.y - B.a.y) * u.x) < 130 && t > -150 && t < L + 150;
  };
  return ok(p) && ok(q) ? bb : null;
}

/** 2 本の線の交点を囲む 4 枚の壁（縦・横）の長方形。線の傾きと交点が、その長方形の対角線に合うときだけ */
export function crossInWalls(A: L2, B: L2, walls: readonly L2[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const r = { x: A.b.x - A.a.x, y: A.b.y - A.a.y };
  const s = { x: B.b.x - B.a.x, y: B.b.y - B.a.y };
  const d = r.x * s.y - r.y * s.x;
  if (Math.abs(d) < 1) return null;
  const t = ((B.a.x - A.a.x) * s.y - (B.a.y - A.a.y) * s.x) / d;
  if (t < 0.2 || t > 0.8) return null;
  const c = { x: A.a.x + r.x * t, y: A.a.y + r.y * t };
  let [x0, x1, y0, y1] = [-Infinity, Infinity, -Infinity, Infinity];
  for (const w of walls) {
    const dx = Math.abs(w.b.x - w.a.x);
    const dy = Math.abs(w.b.y - w.a.y);
    if (dx < dy * 0.05 && c.y > Math.min(w.a.y, w.b.y) - 50 && c.y < Math.max(w.a.y, w.b.y) + 50) {
      const x = (w.a.x + w.b.x) / 2;
      if (x < c.x) x0 = Math.max(x0, x);
      else x1 = Math.min(x1, x);
    } else if (dy < dx * 0.05 && c.x > Math.min(w.a.x, w.b.x) - 50 && c.x < Math.max(w.a.x, w.b.x) + 50) {
      const y = (w.a.y + w.b.y) / 2;
      if (y < c.y) y0 = Math.max(y0, y);
      else y1 = Math.min(y1, y);
    }
  }
  const W = x1 - x0;
  const H = y1 - y0;
  if (!Number.isFinite(W + H) || W < 1200 || H < 1200) return null;
  const slope = (v: Vec2) => Math.abs(v.y) / Math.max(1, Math.abs(v.x));
  const want = H / W;
  if ([r, s].some((v) => Math.abs(slope(v) / want - 1) > 0.12) || r.x * r.y * (s.x * s.y) >= 0) return null;
  if (Math.abs(c.x - (x0 + x1) / 2) > W * 0.08 || Math.abs(c.y - (y0 + y1) / 2) > H * 0.08) return null;
  if (len(A) < Math.hypot(W, H) * 0.6 || len(B) < Math.hypot(W, H) * 0.6) return null;
  return { minX: x0, maxX: x1, minY: y0, maxY: y1 };
}
