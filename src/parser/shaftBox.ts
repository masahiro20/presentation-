/**
 * 配管・ダクトの縦穴（PS・DS・EPS・MB）の区画（チケット 67）
 *
 * 平面詳細図では、ウォークインや洗面の隅に、線で囲んだ小さな四角と「PS」の字で描く。壁の太さではないので部屋の一部になり、
 * 部屋の広さ・家具の置ける所が縦穴の分だけ大きく読まれていた。字のまわりの 4 辺が、描いた線か壁で閉じている四角だけを縦穴とする。
 * （字だけで囲みの無いもの・部屋ほど大きいものは、ここでは決めない）
 */
import type { Vec2 } from '../core/types';

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 縦穴の内法の幅（mm）と広さ（㎡） */
const MIN_W = 120;
const MAX_W = 2000;
const MAX_M2 = 1.6;
/** 1 辺のうち、線か壁のある割合 */
const COVER = 0.85;
/** 下地と仕上げの線のように重なる 2 本目の線までの間（mm） */
const LAYER = 100;
/** 重なった線ぜんぶの厚み（mm）。これより先は、隣の棚板などの別の線 */
const LAYERS = 130;

interface Ln {
  o: number;
  t0: number;
  t1: number;
}

/**
 * p（字の中心）を囲む四角。isWall = その点が壁か
 */
export function shaftBox(p: Vec2, segs: { a: Vec2; b: Vec2; dashed?: boolean }[], isWall: (q: Vec2) => boolean): Box | null {
  const V: Ln[] = [];
  const H: Ln[] = [];
  for (const s of segs) {
    if (s.dashed) continue;
    const dx = Math.abs(s.b.x - s.a.x);
    const dy = Math.abs(s.b.y - s.a.y);
    if (Math.max(dx, dy) < 60) continue;
    if (dx < 5) V.push({ o: (s.a.x + s.b.x) / 2, t0: Math.min(s.a.y, s.b.y), t1: Math.max(s.a.y, s.b.y) });
    else if (dy < 5) H.push({ o: (s.a.y + s.b.y) / 2, t0: Math.min(s.a.x, s.b.x), t1: Math.max(s.a.x, s.b.x) });
  }
  const STEP = 20;
  /** o の線の上の t0〜t1 が、線（±12mm）か壁で覆われているか */
  const covered = (lines: Ln[], vertical: boolean, o: number, t0: number, t1: number): boolean => {
    const near = lines.filter((l) => Math.abs(l.o - o) <= 12 && l.t1 > t0 && l.t0 < t1);
    let n = 0;
    let hit = 0;
    for (let t = t0 + STEP / 2; t < t1; t += STEP) {
      n++;
      if (near.some((l) => t >= l.t0 - 5 && t <= l.t1 + 5) || isWall(vertical ? { x: o, y: t } : { x: t, y: o })) hit++;
    }
    return n > 0 && hit >= n * COVER;
  };
  /** p から 4 方向に、近い順の辺の候補（線・壁の面） */
  const sides = (lines: Ln[], vertical: boolean, sgn: 1 | -1): number[] => {
    const c = vertical ? p.x : p.y;
    // 囲みの辺は、字の真横（真上・真下）を通る。図面のほかの所の線まで候補に入れると、近い順の 10 本がそれで埋まり、本当の辺が落ちていた。
    // 切り替え: globalThis.__NO_SHAFT_BESIDE
    const at = vertical ? p.y : p.x;
    const beside = (l: Ln) => (globalThis as { __NO_SHAFT_BESIDE?: boolean }).__NO_SHAFT_BESIDE || (l.t0 <= at + 60 && l.t1 >= at - 60);
    const out = new Set<number>();
    for (const l of lines) if (beside(l) && (l.o - c) * sgn > 40 && (l.o - c) * sgn < MAX_W) out.add(Math.round(l.o));
    for (let k = 40; k < MAX_W; k += 10)
      if (isWall(vertical ? { x: c + sgn * k, y: p.y } : { x: p.x, y: c + sgn * k })) {
        out.add(Math.round(c + sgn * k));
        break;
      }
    return [...out].sort((a, b) => (a - b) * sgn).slice(0, 10);
  };
  const [L, R, T, B] = [sides(V, true, -1), sides(V, true, 1), sides(H, false, -1), sides(H, false, 1)];
  let best: (Box & { area: number }) | null = null;
  for (const x0 of L)
    for (const x1 of R) {
      if (x1 - x0 < MIN_W || x1 - x0 > MAX_W) continue;
      for (const y0 of T)
        for (const y1 of B) {
          const area = ((x1 - x0) * (y1 - y0)) / 1e6;
          if (y1 - y0 < MIN_W || y1 - y0 > MAX_W || area > MAX_M2 || (best && area >= best.area)) continue;
          if (covered(V, true, x0, y0, y1) && covered(V, true, x1, y0, y1) && covered(H, false, y0, x0, x1) && covered(H, false, y1, x0, x1)) best = { minX: x0, maxX: x1, minY: y0, maxY: y1, area };
        }
    }
  if (!best) return null;
  // 囲みの線が 2 重・3 重（下地・仕上げ）なら、外側の線まで
  const grow = (list: number[], from: number, ok: (o: number) => boolean): number => {
    let o = from;
    for (const q of list) if (Math.abs(q - o) <= LAYER && Math.abs(q - from) <= LAYERS && ok(q)) o = q;
    return o;
  };
  const b = best;
  return {
    minX: grow(L.filter((q) => q < b.minX), b.minX, (o) => covered(V, true, o, b.minY, b.maxY)),
    maxX: grow(R.filter((q) => q > b.maxX), b.maxX, (o) => covered(V, true, o, b.minY, b.maxY)),
    minY: grow(T.filter((q) => q < b.minY), b.minY, (o) => covered(H, false, o, b.minX, b.maxX)),
    maxY: grow(B.filter((q) => q > b.maxY), b.maxY, (o) => covered(H, false, o, b.minX, b.maxX)),
  };
}
