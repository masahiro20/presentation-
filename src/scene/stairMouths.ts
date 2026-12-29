/**
 * 吹抜の縁のうち、階段があるので落下防止を付けない所。
 *  - 降り口（stairMouths）: 階段を昇り切った先。手すりを付けると降り口をふさぐ
 *  - 階段の開口との境（withoutHoles）: 両側とも床が無いので、上の階の高さの手すりは宙に浮く。落下防止は階段の手すりが受け持つ
 * どちらも縁の外側 200mm の点で見る。元の動きに戻す切り替え: globalThis.__NO_STAIR_MOUTH_OPEN / __NO_STAIR_EDGE_OPEN
 */
import type { StairPlan } from '../core/stairPlan';
import { stairFootprint, stairLayout } from '../core/stairs';

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
type P = { x: number; y: number };
const inside = (p: P, r: Rect) => p.x > r.minX && p.x < r.maxX && p.y > r.minY && p.y < r.maxY;

export function stairMouths(plan: StairPlan, level: number): Rect[] {
  if ((globalThis as { __NO_STAIR_MOUTH_OPEN?: boolean }).__NO_STAIR_MOUTH_OPEN) return [];
  return plan.stairs.flatMap((p) => {
    if (p.level !== level - 1 || p.stair.tilt || p.span) return [];
    const t = stairLayout(p.stair, p.steps).pieces.at(-1);
    if (!t) return [];
    const d = t.out ?? t.dir;
    // 最後の段の先の縁から 400mm。最後の段の踏板は、縁から踏面 1 枚まで手前で終わることがある
    if (Math.abs(d.x) > 0.9) return [{ minX: d.x > 0 ? t.maxX : t.minX - 400, maxX: d.x > 0 ? t.maxX + 400 : t.minX, minY: t.minY, maxY: t.maxY }];
    if (Math.abs(d.y) > 0.9) return [{ minX: t.minX, maxX: t.maxX, minY: d.y > 0 ? t.maxY : t.minY - 400, maxY: d.y > 0 ? t.maxY + 400 : t.minY }];
    return [];
  });
}

/** 下の階から上がってくる階段の開口 */
export function stairHoles(plan: StairPlan, level: number): Rect[] {
  if ((globalThis as { __NO_STAIR_EDGE_OPEN?: boolean }).__NO_STAIR_EDGE_OPEN) return [];
  return plan.stairs.filter((p) => p.level === level - 1 && !p.stair.tilt && !p.span).flatMap((p) => stairFootprint(p.stair));
}

/** 縁 a–b の区間 spans（割合）から、外側の点（out = 外へ 200mm）が階段の開口に入る所を除く。300mm 未満の残りは捨てる */
export function withoutHoles(a: P, b: P, out: P, spans: [number, number][], holes: Rect[]): [number, number][] {
  if (!holes.length) return spans;
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const over = (t: number) => holes.some((h) => inside({ x: a.x + (b.x - a.x) * t + out.x, y: a.y + (b.y - a.y) * t + out.y }, h));
  return spans.flatMap(([s0, s1]) => {
    const n = Math.max(1, Math.round(((s1 - s0) * L) / 25));
    const free = Array.from({ length: n }, (_, i) => !over(s0 + ((s1 - s0) * (i + 0.5)) / n));
    if (free.every(Boolean)) return [[s0, s1] as [number, number]];
    const res: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      let j = i;
      while (j + 1 < n && free[j + 1]) j++;
      if (((j + 1 - i) * (s1 - s0) * L) / n >= 300) res.push([s0 + ((s1 - s0) * i) / n, s0 + ((s1 - s0) * (j + 1)) / n]);
      i = j;
    }
    return res;
  });
}

/** 段の脇の点 q が、階段の範囲 all の中の、段の無い所（曲がる内側の吹抜けた角）か。先の列・踊り場の上なら開いていない */
export function besideSteps(q: P, all: Rect, pieces: Rect[]): boolean {
  return !(globalThis as { __NO_STAIR_EDGE_OPEN?: boolean }).__NO_STAIR_EDGE_OPEN && inside(q, all) && !pieces.some((p) => inside(q, p));
}
