/**
 * 2 つの室名が入った区画を分ける線の選び方（チケット 62）。
 *
 * 前は「いちばん短い線」だけで選んでいた。廊下の幅はどこで切っても同じなので、廊下の途中（どの壁の続きでもない所）で切り、
 * トイレの戸の手前・廊下の真ん中に部屋の境が来ていた。設計士が部屋の境を置くのは
 *   1. 通り口の印（人が通る建具の印）が横切る所  2. 壁の続き（壁の端・角から、その壁の向きに延ばした線）  3. 図面に引いてある 1 本の線（框）
 * なので、これらに当たらない線には「余分の長さ」を足して後回しにする。
 */
import type { Vec2 } from '../core/types';

const off = () => (globalThis as { __NO_SPLIT_ALIGN?: boolean }).__NO_SPLIT_ALIGN === true;

/**
 * どの壁の続きでもない線に足す長さ（mm）。長さがほぼ同じ候補どうしの決め手にとどめる。
 * 1,500 にすると、壁の続きでない所にある本当の境（階段のわき・収納の口）まで後回しになり、初めて読む図面で部屋が合わなくなった
 */
const LOOSE_PENALTY = 300;
/** 壁の続きと認める、線の先の壁の長さ（mm）。直角の壁の厚み（〜200mm）では足りない長さ */
const RUN_MIN = 400;

/** 格子の上の線（start の次から dir へ進み end で壁に当たる）の両端で、同じ向きに壁が何 mm 続いているか（長い方） */
export function wallRunBeyond(isWall: (x: number, y: number) => boolean, start: [number, number], end: [number, number], dir: [number, number], res: number): number {
  const run = (x0: number, y0: number, dx: number, dy: number) => {
    let n = 0;
    for (let k = 0; k < 60 && isWall(x0 + dx * k, y0 + dy * k); k++) n++;
    return n * res;
  };
  return Math.max(run(start[0], start[1], -dir[0], -dir[1]), run(end[0], end[1], dir[0], dir[1]));
}

export function loosePenalty(runMm: number): number {
  return off() || runMm >= RUN_MIN ? 0 : LOOSE_PENALTY;
}

/**
 * 通り口の印の真ん中を直角に横切る線を、両側の壁まで延ばした物（戸の閉じた位置）。幅 500〜1,900mm。
 * 壁まで届かない・縦横でない印は null
 */
export function markCut(m: { a: Vec2; b: Vec2 }, isWall: (p: Vec2) => boolean, res: number): { a: Vec2; b: Vec2 } | null {
  if ((globalThis as { __NO_SPLIT_MARK?: boolean }).__NO_SPLIT_MARK) return null;
  const L = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
  if (L < 1) return null;
  const horizontal = Math.abs(m.b.y - m.a.y) < L * 0.05;
  if (!horizontal && Math.abs(m.b.x - m.a.x) >= L * 0.05) return null;
  const v = horizontal ? { x: 0, y: 1 } : { x: 1, y: 0 };
  const c = { x: (m.a.x + m.b.x) / 2, y: (m.a.y + m.b.y) / 2 };
  if (isWall(c)) return null;
  const reach = (sg: number): Vec2 | null => {
    for (let k = res; k <= 1300; k += res) {
      const p = { x: c.x + v.x * sg * k, y: c.y + v.y * sg * k };
      if (isWall(p)) return p;
    }
    return null;
  };
  const a = reach(-1);
  const b = reach(1);
  if (!a || !b) return null;
  const W = Math.hypot(b.x - a.x, b.y - a.y);
  return W >= 500 && W <= 1900 ? { a, b } : null;
}
