/**
 * 開いた扉の線を、廊下を横切る引戸・窓と読んだ所を外す。
 *
 * 廊下に開く戸の扉（開いた姿の 1 本の線）は、戸の脇の壁の延長の上に描かれる。廊下の向かい側にも壁の端があると、
 * 「壁の切れ目に、面に沿った線がある」＝窓・引戸と読まれ、ホールが戸の所で 2 つに割れていた。
 * 切れ目の中の線が、直角に向く戸の扉 1 本だけなら、そこには建具も壁も無い（廊下が続いている）。
 *
 * 切り替え: globalThis.__NO_LEAF_GAP
 */
import type { Vec2 } from '../core/types';
import type { Quarter } from './doorLeaves';

export interface LeafWall {
  u: Vec2;
  n: Vec2;
  d: number;
  o: number;
  t0: number;
  t1: number;
  openings: { kind: string; confidence: number; t0: number; t1: number }[];
}

export function leafOnlyGaps<W extends LeafWall>(walls: W[], quarters: Quarter[], segs: { a: Vec2; b: Vec2 }[]): { wall: W; span: [number, number] }[] {
  if ((globalThis as { __NO_LEAF_GAP?: boolean }).__NO_LEAF_GAP) return [];
  const out: { wall: W; span: [number, number] }[] = [];
  for (const w of walls)
    for (const op of w.openings) {
      if (op.kind !== 'window' || op.confidence > 0.65) continue;
      const gap = op.t1 - op.t0;
      if (gap < 600 || gap > 2000) continue;
      const T = (p: Vec2) => p.x * w.u.x + p.y * w.u.y;
      const O = (p: Vec2) => p.x * w.n.x + p.y * w.n.y - w.o;
      // 戸の軌跡の、吊元から先端への 1 辺が切れ目に沿い、もう 1 辺（閉じた姿）が直角の壁の切れ目にある
      const leaf = quarters.find((q) =>
        [
          [q.e0, q.e1],
          [q.e1, q.e0],
        ].some(([tip, shut]) => {
          if (Math.abs(O(q.c)) > w.d / 2 + 25 || Math.abs(O(tip)) > w.d / 2 + 25) return false;
          const lo = Math.max(op.t0, Math.min(T(q.c), T(tip)));
          const hi = Math.min(op.t1, Math.max(T(q.c), T(tip)));
          if (hi - lo < gap * 0.55) return false;
          return walls.some((v) => (v as LeafWall) !== w && Math.abs(v.u.x * w.u.x + v.u.y * w.u.y) < 0.1 && v.openings.some((s) => {
            const m = { x: (q.c.x + shut.x) / 2, y: (q.c.y + shut.y) / 2 };
            const t = m.x * v.u.x + m.y * v.u.y;
            return Math.abs(m.x * v.n.x + m.y * v.n.y - v.o) <= v.d / 2 + 60 && t > s.t0 && t < s.t1;
          }));
        }),
      );
      if (!leaf) continue;
      const at = O(leaf.c);
      // 切れ目の中に、扉のほかの線（枠・召し合わせ・敷居）があれば建具
      const other = segs.some((s) => {
        if (Math.abs(O(s.a) - O(s.b)) > 5) return false;
        if (Math.abs(O(s.a)) > w.d / 2 + 25 || Math.abs(O(s.a) - at) <= 15) return false;
        return Math.min(op.t1, Math.max(T(s.a), T(s.b))) - Math.max(op.t0, Math.min(T(s.a), T(s.b))) >= 150;
      });
      if (!other) out.push({ wall: w, span: [op.t0, op.t1] });
    }
  return out;
}
