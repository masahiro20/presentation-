/**
 * ×印の範囲に当たる区画を選ぶ。
 *
 * 吹抜を L 字・コの字に囲むホールは、頂点の平均が吹抜の中に落ち、広さも近いことがある。頂点の平均だけで選ぶと、
 * まわりのホールが「吹抜」になり、本物の吹抜は「ホール」になっていた（床面積が 2 割前後減る）。
 * 区画の升が×印の範囲に入っている割合で選ぶ。切り替え: globalThis.__NO_VOID_OVERLAP
 */
import type { BBox } from '../core/geometry';
import type { Vec2 } from '../core/types';

export interface VoidGrid {
  w: number;
  h: number;
  centerOf(x: number, y: number): Vec2;
}

/** 区画ごとの、升が範囲 vr に入っている割合（0〜1） */
export function shareInside(grid: VoidGrid, labels: ArrayLike<number>, vr: BBox): Map<number, number> {
  const all = new Map<number, number>();
  const inside = new Map<number, number>();
  for (let y = 0; y < grid.h; y++)
    for (let x = 0; x < grid.w; x++) {
      const l = labels[y * grid.w + x];
      if (l <= 0) continue;
      all.set(l, (all.get(l) ?? 0) + 1);
      const p = grid.centerOf(x, y);
      if (p.x > vr.minX && p.x < vr.maxX && p.y > vr.minY && p.y < vr.maxY) inside.set(l, (inside.get(l) ?? 0) + 1);
    }
  return new Map([...inside].map(([l, n]) => [l, n / all.get(l)!]));
}

/** 候補（広さが合う・頂点の平均が範囲の中）から、範囲に最もよく入っている区画。半分も入っていない区画は選ばない */
export function voidRoomIndex(cands: { index: number; label: number }[], share: Map<number, number>): number {
  if ((globalThis as { __NO_VOID_OVERLAP?: boolean }).__NO_VOID_OVERLAP) return cands[0]?.index ?? -1;
  const best = cands.map((c) => ({ ...c, s: share.get(c.label) ?? 0 })).sort((a, b) => b.s - a.s)[0];
  return best && best.s >= 0.5 ? best.index : -1;
}
