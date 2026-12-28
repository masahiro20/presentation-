/**
 * 折り返し階段の中央の壁の高さ: 上の階の図で、2 列の間が壁の太さ（85〜170mm）の帯で描かれ、その先の列の側に
 * 手すりの細い二重線（幅 30〜70mm。帯の面から持ち出した壁付け）が、上がり切る所の近くまで付いている階段は、
 * 中央の壁が上の階の腰の高さまで立っている（壁が無ければ、そこに手すりは付けられない）。
 * 帯だけ・手すりだけの図は、上から見下ろした低い壁の天端のことがあるので、今までの高さのまま。
 * 元の動きに戻す切り替え: globalThis.__NO_STAIR_MID_WALL
 */
import type { Stair, Vec2 } from '../core/types';
import { stairLayout } from '../core/stairs';
import { wallWidePair } from './voidEdges';

interface Line {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
}

export function midWallReachesUp(s: Stair, upper: Line[]): boolean {
  if ((globalThis as { __NO_STAIR_MID_WALL?: boolean }).__NO_STAIR_MID_WALL) return false;
  if (s.kind !== 'u' || !s.flights) return false;
  const lay = stairLayout(s, 14);
  const w = lay.wall;
  if (!w) return false;
  const alongX = w.maxX - w.minX > w.maxY - w.minY;
  const cut = (p: Vec2) => (alongX ? { s: p.x, o: p.y } : { s: p.y, o: p.x });
  const [s0, s1] = alongX ? [w.minX, w.maxX] : [w.minY, w.maxY];
  const o0 = alongX ? (w.minY + w.maxY) / 2 : (w.minX + w.maxX) / 2;
  const at = (v: number): Vec2 => (alongX ? { x: v, y: o0 } : { x: o0, y: v });
  if (!wallWidePair(at(s0), at(s1), upper)) return false;
  const last = lay.pieces[lay.pieces.length - 1];
  const side = Math.sign((alongX ? (last.minY + last.maxY) / 2 : (last.minX + last.maxX) / 2) - o0);
  const L = s1 - s0;
  const rails: number[] = [];
  for (const l of upper) {
    if (l.dashed) continue;
    const a = cut(l.a);
    const b = cut(l.b);
    if (Math.abs(a.o - b.o) > 5) continue;
    if (Math.min(s1, Math.max(a.s, b.s)) - Math.max(s0, Math.min(a.s, b.s)) < L * 0.8) continue;
    rails.push(((a.o + b.o) / 2 - o0) * side);
  }
  return rails.some((p) => p > 85 && p < 170 && rails.some((q) => q - p >= 30 && q - p <= 70));
}
