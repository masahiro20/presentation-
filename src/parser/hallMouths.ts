/**
 * 廊下の口: 壁の線の上にある、廊下幅の「戸の無い開口」。
 *
 * 階段の脇の壁の線が廊下の口をまたいで延び、名前の書いてあるホールと、その先の床（推定のホール）が別の部屋になっていた。
 * 戸の無い口でつながる 2 つのホールは、図面ではひと続きの 1 室。壁の線（垂れ壁のこともある）はそのまま残す。
 *
 * 切り替え: globalThis.__NO_HALL_MOUTH
 */
import type { Opening, Vec2, Wall } from '../core/types';

export interface Mouth {
  a: Vec2;
  u: Vec2;
  t0: number;
  t1: number;
  half: number;
}

/** 廊下の口とみる開口の幅（人が通る廊下の有効幅） */
const MIN_MOUTH = 750;

export function hallMouths(openings: Pick<Opening, 'kind' | 'wallId' | 't0' | 't1'>[], walls: Pick<Wall, 'id' | 'a' | 'b' | 'thickness'>[]): Mouth[] {
  if ((globalThis as { __NO_HALL_MOUTH?: boolean }).__NO_HALL_MOUTH) return [];
  return openings.flatMap((o) => {
    if (o.kind !== 'open' || o.t1 - o.t0 < MIN_MOUTH) return [];
    const w = walls.find((q) => q.id === o.wallId);
    if (!w) return [];
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    return [{ a: w.a, u: { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L }, t0: o.t0, t1: o.t1, half: w.thickness / 2 + 10 }];
  });
}

export function inMouth(mouths: Mouth[], p: Vec2): boolean {
  return mouths.some((m) => {
    const dx = p.x - m.a.x;
    const dy = p.y - m.a.y;
    const t = dx * m.u.x + dy * m.u.y;
    return t > m.t0 && t < m.t1 && Math.abs(dx * m.u.y - dy * m.u.x) <= m.half;
  });
}
