/**
 * 方立（細い縦枠）で分かれた連窓を、1 つの窓にまとめる。
 *
 * 同じ枠の中の FIX と引違い・FIX の並びは、間に幅 30〜50mm の方立が描かれる。骨組みから壁を読む図面では、方立が間柱 1 本の壁片になり、
 * 1 つの連窓が 2〜4 個の窓に分かれていた。柱（75mm 以上）をはさんで並ぶ窓は、これまでどおり別々の窓。
 * 切り替え: globalThis.__NO_MULLION_JOIN
 */
import type { DetectedOpening, WallPiece } from './walls';

/** 方立の幅の上限。これより広いものは柱・壁 */
const MULLION = 60;

/** openings・pieces を書き換える。まとめた数を返す */
export function joinMullioned(openings: DetectedOpening[], pieces: WallPiece[]): number {
  if ((globalThis as { __NO_MULLION_JOIN?: boolean }).__NO_MULLION_JOIN) return 0;
  let n = 0;
  const glazed = (o: DetectedOpening) => o.kind === 'window' && o.confidence >= 0.8 && o.t1 - o.t0 >= 350;
  for (let i = 0; i < openings.length; i++)
    for (let j = 0; j < openings.length; j++) {
      const [a, b] = [openings[i], openings[j]];
      if (i === j || a.g !== b.g || Math.abs(a.o - b.o) > 10 || !glazed(a) || !glazed(b)) continue;
      const gap = b.t0 - a.t1;
      if (gap < 0 || gap > MULLION || b.t1 - a.t0 > 6000) continue;
      const post = pieces.findIndex((p) => p.g === a.g && Math.abs(p.o - a.o) <= 20 && p.t0 >= a.t1 - 10 && p.t1 <= b.t0 + 10);
      if (post >= 0) pieces.splice(post, 1);
      openings[i] = { ...a, t1: b.t1, confidence: Math.min(a.confidence, b.confidence) };
      openings.splice(j, 1);
      n++;
      // 並びの続きをもう一度見る
      if (j < i) i--;
      j = -1;
    }
  return n;
}
