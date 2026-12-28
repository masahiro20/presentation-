/**
 * 階段が重なる家（1→2 階の階段の真上に 2→3 階の階段がある）: 上の階段の足元は床ではなく、下の階段の吹抜。
 * 昇り口の列・踊り場を床まで木の箱で詰めると、箱が吹抜の宙に浮いて、下の階段の頭の上をふさぐ。箱にせず、ふつうの段で立てる。
 * 元の動きに戻す切り替え: globalThis.__NO_STAIR_OVER_HOLE
 */
import type { StairPlan } from '../core/stairPlan';
import { stairFootprint, stairLayout } from '../core/stairs';
import type { Stair } from '../core/types';

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const area = (r: Rect) => Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
const cross = (a: Rect, b: Rect): Rect => ({ minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) });

/** level 階から昇る階段 s の、昇り口の列と踊り場の下の 3 割以上が、下の階から上がってくる階段の開口か */
export function stairOverHole(plan: StairPlan, s: Stair, level: number, steps: number): boolean {
  if ((globalThis as { __NO_STAIR_OVER_HOLE?: boolean }).__NO_STAIR_OVER_HOLE) return false;
  const holes = plan.stairs.filter((p) => p.level === level - 1 && !p.stair.tilt).flatMap((p) => stairFootprint(p.stair));
  if (!holes.length || s.tilt) return false;
  const ps = stairLayout(s, steps).pieces;
  const turn = ps.findIndex((p) => p.kind !== 'tread');
  let end = turn;
  while (end >= 0 && end + 1 < ps.length && ps[end + 1].kind !== 'tread') end++;
  const foot = turn < 0 ? ps : ps.slice(0, end + 1);
  const all = foot.reduce((m, p) => m + area(p), 0);
  const over = foot.reduce((m, p) => m + Math.max(0, ...holes.map((h) => area(cross(p, h)))), 0);
  return all > 0 && over >= all * 0.3;
}
