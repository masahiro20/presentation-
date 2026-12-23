/**
 * 框・敷居・手すりの笠木（木の色の細長い帯）の上に読まれた「引戸」。
 *
 * 玄関の土間と靴収納の境のように、床の見切りだけがあって建具の無い所に、木の色の帯が 1 本描かれる図面がある。帯の 2 本の縁と、
 * 帯の中を通るタイルの目地が建具の線に見えて「引戸」になり、同じ直線の先の壁まで 1 つの開口に飲み込んでいた。
 * 帯が開口の長さの 6 割以上（900mm 以上）を占めるときだけ、帯の区間を返す（呼ぶ側で「建具なしの開口」にし、帯の外は壁のまま残す）。
 * 引戸の通り口の印があるかどうかは、呼ぶ側で見る
 */
import type { Vec2 } from '../core/types';

export function sillBandSpan(w: { a: Vec2; u: Vec2; n: Vec2; d: number }, t0: number, t1: number, bands: Vec2[][]): [number, number] | null {
  let best: [number, number] | null = null;
  for (const poly of bands) {
    let lo = Infinity;
    let hi = -Infinity;
    let off = 0;
    for (const p of poly) {
      const dx = p.x - w.a.x;
      const dy = p.y - w.a.y;
      const t = dx * w.u.x + dy * w.u.y;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
      off = Math.max(off, Math.abs(dx * w.n.x + dy * w.n.y));
    }
    // 壁の帯の中に収まる（帯は壁芯から 30mm までずれてよい）
    if (off > w.d / 2 + 30) continue;
    const a = Math.max(t0, lo);
    const b = Math.min(t1, hi);
    if (b - a < 900 || b - a < (t1 - t0) * 0.6) continue;
    if (!best || b - a > best[1] - best[0]) best = [a, b];
  }
  if (!best) return null;
  // 帯の外の残りが 300mm に満たなければ、開口の端まで
  if (best[0] - t0 < 300) best[0] = t0;
  if (t1 - best[1] < 300) best[1] = t1;
  return best;
}

/** 区間 [t0, t1] のうち、ok が続くいちばん長い所（50mm きざみ） */
export function longestSpan(t0: number, t1: number, ok: (t: number) => boolean): [number, number] {
  const STEP = 50;
  let best: [number, number] = [t0, t0];
  let from: number | null = null;
  for (let t = t0; ; t += STEP) {
    const end = t >= t1;
    const good = !end && ok(Math.min(t + STEP / 2, t1));
    if (good && from == null) from = t;
    if (!good && from != null) {
      const to = Math.min(t, t1);
      if (to - from > best[1] - best[0]) best = [from, to];
      from = null;
    }
    if (end) return best;
  }
}
