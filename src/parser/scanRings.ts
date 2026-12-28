/**
 * 画像の図面の、コンロの丸。
 *
 * 線を起こすとき（scanVector.ts）は、文字の切れ端を線にしないよう 2.6mm より小さい塊を捨てる。1/100 の図面ではコンロの火口（直径 1〜3mm）も
 * 一緒に消えて、キッチンが読めない。白い中の空いた正しい丸が 2〜4 個、近くに集まる所だけを丸として戻す（丸数字・点・文字の O は 1 つずつか、
 * 中が埋まっているか、縦長）。切り替え: globalThis.__NO_SCAN_RINGS
 */
import type { RawCurve } from './pdfExtract';

interface Ring {
  x: number;
  y: number;
  r: number;
}

/** 中の空いた丸（画素）。erase は文字として読めた所 */
export function findRings(gray: Uint8Array, w: number, h: number, mm: number, erase: { x0: number; y0: number; x1: number; y1: number }[] = []): Ring[] {
  const [lo, hi] = [1 * mm, 3.6 * mm];
  const seen = new Uint8Array(w * h);
  const rings: Ring[] = [];
  const stack: number[] = [];
  for (let s = 0; s < gray.length; s++) {
    if (seen[s] || gray[s] > 150) continue;
    let [x0, y0, x1, y1] = [w, h, 0, 0];
    const px: number[] = [];
    seen[s] = 1;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      const [x, y] = [i % w, (i / w) | 0];
      if (x1 - x0 <= hi && y1 - y0 <= hi) px.push(i);
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const [u, v] = [x + dx, y + dy];
          if (u < 0 || v < 0 || u >= w || v >= h) continue;
          const j = v * w + u;
          if (!seen[j] && gray[j] <= 150) {
            seen[j] = 1;
            stack.push(j);
          }
        }
    }
    const [W, H] = [x1 - x0 + 1, y1 - y0 + 1];
    if (Math.max(W, H) > hi || Math.min(W, H) < lo || Math.max(W, H) > 1.12 * Math.min(W, H) + 1) continue;
    const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, r: (W + H) / 4 };
    // どの向きにも縁があり、縁と真ん中の間（6 割から 8 割の所）はほとんど白い
    const far = new Float32Array(36);
    let gap = 0;
    for (const i of px) {
      const [dx, dy] = [(i % w) - c.x, ((i / w) | 0) - c.y];
      const d = Math.hypot(dx, dy);
      const k = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * 35.999);
      far[k] = Math.max(far[k], d);
      if (d > 0.55 * c.r && d < 0.75 * c.r) gap++;
    }
    const edge = far.filter((d) => Math.abs(d - c.r) <= Math.max(1.6, 0.12 * c.r)).length;
    if (edge < 34 || gap > 0.25 * Math.PI * (0.75 ** 2 - 0.55 ** 2) * c.r * c.r) continue;
    if (erase.some((e) => c.x > e.x0 && c.x < e.x1 && c.y > e.y0 && c.y < e.y1)) continue;
    rings.push(c);
  }
  return rings;
}

/** コンロらしく集まった丸を、線の読みに足す曲線（pt）で返す */
export function stoveRings(gray: Uint8Array, w: number, h: number, scale: number, erase: { x0: number; y0: number; x1: number; y1: number }[]): RawCurve[] {
  if ((globalThis as { __NO_SCAN_RINGS?: boolean }).__NO_SCAN_RINGS) return [];
  const mm = (scale * 72) / 25.4;
  const rings = findRings(gray, w, h, mm, erase);
  const out: RawCurve[] = [];
  const used = new Set<Ring>();
  for (const s of rings) {
    if (used.has(s)) continue;
    const g = [s];
    for (const a of g) for (const q of rings) if (!g.includes(q) && Math.hypot(q.x - a.x, q.y - a.y) < 2.6 * (q.r + a.r)) g.push(q);
    g.forEach((q) => used.add(q));
    if (g.length < 2 || g.length > 4 || Math.max(...g.map((q) => q.r)) > 2.2 * Math.min(...g.map((q) => q.r))) continue;
    for (const { x, y, r } of g)
      for (let i = 0; i < 4; i++) {
        const [a, b] = [(i * Math.PI) / 2, ((i + 1) * Math.PI) / 2];
        const k = 0.5523 * r;
        const [A, B] = [a, b].map((t) => ({ x: x + 0.5 + r * Math.cos(t), y: y + 0.5 + r * Math.sin(t) }));
        const pt = (u: number, v: number) => ({ x: u / scale, y: v / scale });
        out.push({ p0: pt(A.x, A.y), p1: pt(A.x - k * Math.sin(a), A.y + k * Math.cos(a)), p2: pt(B.x + k * Math.sin(b), B.y - k * Math.cos(b)), p3: pt(B.x, B.y), width: Math.max(0.1, 2.5 / scale), dashed: false });
      }
  }
  return out;
}
