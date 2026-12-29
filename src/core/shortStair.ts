/**
 * 図に描かれた段だけでは上の階に届かない、短い直階段（小上がり・台へ上がる 2〜3 段、段と読み違えた床の線）。
 * 上の階の図にも着く所が無いので、上の階まで引き伸ばした階段を立てない（リビングや収納の中に、図に無い階段が 1 本立っていた）。
 *
 * 次がそろうときだけ:
 *  - 段の線の間隔と範囲の長さから数えた段数では、蹴上が 230 をこえる（間隔が 180 未満なら踏面ではない）
 *  - 上の階の同じ位置に階段が無い（呼ぶ側で確かめる）
 *  - その 2 つの階をつなぐ、上下の図のそろった階段が別にある（linked）か、真上が上の階の部屋の床（階段・吹抜・ホールでない）
 * 段数・範囲を人が決めた階段は触らない（steps）。元の動きに戻す切り替え: globalThis.__NO_SHORT_STAIR
 */
import type { Floor, Stair } from './types';
import { pointInPolygon } from './geometry';
import { stairFrame } from './stairs';

const RISER_MAX = 230;

/** 図に描かれた段の数（上がり切りの 1 段を含む）。踏面でない間隔なら 0、段の線が読めていなければ null */
export function drawnSteps(s: Stair): number | null {
  if (s.kind !== 'straight' || s.treadPitch == null || s.flights || s.tilt) return null;
  return s.treadPitch < 180 ? 0 : Math.round(stairFrame(s).Ls / s.treadPitch) + 1;
}

export function stopsShort(s: Stair, riseMm: number, up: Floor, linked: boolean): boolean {
  if ((globalThis as { __NO_SHORT_STAIR?: boolean }).__NO_SHORT_STAIR || (s.look?.steps ?? s.steps) != null) return false;
  const n = drawnSteps(s);
  if (n == null || n * RISER_MAX >= riseMm) return false;
  if (linked) return true;
  const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
  const over = up.rooms.find((r) => pointInPolygon(c, r.polygon));
  return !!over && !['stairs', 'void', 'hall', 'entrance'].includes(over.type);
}
