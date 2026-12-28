/**
 * 画像の図面の文字の向きを先に確かめる。
 *
 * 細長い家の図面は、紙に合わせて間取りを 90° 回して描いてあり、室名も横倒しになっている。横書きとして読むと
 * 1 文字も読めないので、数十行だけ試しに読み、室名が出ない紙は、回した向きで読み比べて決める。
 * 切り替え: globalThis.__NO_SCAN_TURN
 */
import type { TextLine } from './scanText';

/** 紙を右へ 90° × turn 回す */
export function turnGray(gray: Uint8Array, w: number, h: number, turn: number): { gray: Uint8Array; w: number; h: number } {
  if (!turn) return { gray, w, h };
  const out = new Uint8Array(w * h);
  const W = turn === 2 ? w : h;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [X, Y] = turn === 1 ? [h - 1 - y, x] : turn === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
      out[Y * W + X] = gray[y * w + x];
    }
  return turn === 2 ? { gray: out, w, h } : { gray: out, w: h, h: w };
}

/** 回した紙の上の点を、もとの紙へ戻す（w・h はもとの紙の大きさ） */
export function turnBack(x: number, y: number, w: number, h: number, turn: number): [number, number] {
  return turn === 1 ? [y, h - x] : turn === 2 ? [w - x, h - y] : turn === 3 ? [w - y, x] : [x, y];
}

/** 試しに読む行（字らしい大きさの横の行から、紙全体に散らして n 行） */
export function sampleLines(lines: TextLine[], mm: number, n: number): TextLine[] {
  const ok = lines.filter((g) => {
    const T = g.y1 - g.y0;
    const r = (g.x1 - g.x0) / T;
    return !g.upright && T >= 1.4 * mm && T <= 4 * mm && r >= 1.6 && r <= 8;
  });
  const step = Math.max(1, ok.length / n);
  return Array.from({ length: Math.min(n, ok.length) }, (_, i) => ok[Math.floor(i * step)]);
}

/** 室名がいちばん多く読める向き（紙を右へ何回 90° 回すか）。そのままの向きで室名が読めれば、ほかは試さない */
export function chooseTurn(names: (turn: number) => number): number {
  const n = names(0);
  if (n >= 2) return 0;
  let best = 0;
  let most = Math.max(2, n);
  for (const turn of [1, 3, 2]) {
    const k = names(turn);
    if (k > most) [best, most] = [turn, k];
    if (k >= 8) break;
  }
  return best;
}
