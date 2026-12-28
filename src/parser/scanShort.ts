/**
 * 画像の図面の、離れて置かれた 2〜3 文字の英字（階段の UP・DN、UB・FC・WC・CL などの略した室名）。
 *
 * 1 行の文字としては短すぎて行にならない（半角の「UP」は横より縦が長い）・2 文字がくっついて 1 つの塊になる・
 * 階段の昇り口では横向きや逆さに書かれる、ので、行とは別に探し、使われる英字だけの中から読む。
 * 切り替え: globalThis.__NO_SCAN_SHORT
 */
import { lineImage, type TextLine } from './scanText';
import type { OcrEngine } from './scanOcr';

const WORDS = /^(UP|DN|UB|WC|FC|FCL|CL|SC|SCL|WIC|SIC|LDK)$/;
const LETTERS = 'BCDFIKLNPSTUW';

interface Cell extends TextLine {
  /** 塊の数 */
  n: number;
  /** 字の高さ */
  t: number;
  /** 字の間が広い（「U B」） */
  spaced: boolean;
}

/** 前後に字の無い、2〜3 文字ぶんの塊の並び */
export function shortCells(blobs: TextLine[], ink: Uint8Array, w: number, mm: number): Cell[] {
  const big = blobs.filter((c) => {
    const a = Math.max(c.x1 - c.x0, c.y1 - c.y0);
    return a >= 0.9 * mm && a <= 4.5 * mm;
  });
  const out: Cell[] = [];
  for (const hor of [true, false]) {
    // 横書きは左から、左へ 90° 回した字は下から上へ並ぶ。並びの向きを a → b、字の高さの向きを lo → hi とする
    const lo = (c: TextLine) => (hor ? c.y0 : c.x0);
    const hi = (c: TextLine) => (hor ? c.y1 : c.x1);
    const a = (c: TextLine) => (hor ? c.x0 : c.y0);
    const b = (c: TextLine) => (hor ? c.x1 : c.y1);
    const T = (c: TextLine) => hi(c) - lo(c);
    const ord = [...big].sort((p, q) => a(p) - a(q));
    const next = (g: TextLine, t: number, i: number, gap: number) => {
      for (let k = i + 1; k < ord.length && a(ord[k]) <= b(g) + gap * t; k++) {
        const q = ord[k];
        if (a(q) >= b(g) - 0.2 * t && Math.abs(T(q) - t) < 0.2 * t && Math.abs(lo(q) - lo(g)) < 0.18 * t) return k;
      }
      return -1;
    };
    const used = new Set<number>();
    ord.forEach((c, i) => {
      const t = T(c);
      if (used.has(i) || t < 1.2 * mm || t > 4 * mm) return;
      const g: Cell = { ...c, upright: !hor, n: 1, t, spaced: false };
      for (let at = i; g.n < 5; ) {
        let k = next(g, t, at, 0.75);
        if (k < 0 && g.n === 1 && b(g) - a(g) > 0.4 * t && b(g) - a(g) < 1.15 * t) g.spaced = (k = next(g, t, at, 1.8)) >= 0;
        if (k < 0) break;
        used.add(k);
        const q = ord[k];
        [g.x0, g.y0, g.x1, g.y1] = [Math.min(g.x0, q.x0), Math.min(g.y0, q.y0), Math.max(g.x1, q.x1), Math.max(g.y1, q.y1)];
        g.n++;
        at = k;
        if (g.spaced) break;
      }
      const L = (b(g) - a(g)) / t;
      // 1 つの塊は、2 文字がくっついたものだけ
      if (g.n > 3 || L > 3.4 || L < 1.02 || (g.n === 1 && (L < 1.2 || L > 1.75))) return;
      if (big.some((q) => ((b(q) <= a(g) && a(g) - b(q) < 0.6 * t) || (a(q) >= b(g) && a(q) - b(g) < 0.6 * t)) && Math.min(hi(q), hi(g)) - Math.max(lo(q), lo(g)) > 0.5 * t)) return;
      let k = 0;
      for (let y = g.y0; y < g.y1; y++) for (let x = g.x0; x < g.x1; x++) k += ink[y * w + x];
      const d = k / ((g.x1 - g.x0) * (g.y1 - g.y0));
      if (d < (g.spaced ? 0.12 : 0.25) || d > 0.56) return;
      out.push(g);
    });
  }
  return out.sort((p, q) => (q.n > 1 ? 1 : 0) - (p.n > 1 ? 1 : 0));
}

/** 短い英字を読む。turned は、逆さに書かれていた */
export function readShort(gray: Uint8Array, w: number, h: number, found: { blobs: TextLine[]; ink: Uint8Array }, mm: number, ocr: OcrEngine, done: (g: TextLine) => boolean): { str: string; g: TextLine; turned: boolean }[] {
  const out: { str: string; g: TextLine; turned: boolean }[] = [];
  let left = 260;
  for (const g of shortCells(found.blobs, found.ink, w, mm)) {
    if (done(g) || out.some((o) => o.g.x0 < g.x1 && o.g.x1 > g.x0 && o.g.y0 < g.y1 && o.g.y1 > g.y0)) continue;
    if (left-- <= 0) break;
    const im = lineImage(gray, found.ink, w, h, g, 1, g.t < 20 ? 1 : 0.35);
    for (const turned of [false, true]) {
      const r = ocr.line(turned ? im.gray.slice().reverse() : im.gray, im.w, im.h, LETTERS);
      const str = r.text.replace(/\s/g, '');
      if (!WORDS.test(str) || r.conf < (g.spaced ? 80 : 70)) continue;
      // 逆さに書かれるのは階段の字だけ
      if (turned && !/^(UP|DN)$/.test(str)) continue;
      out.push({ str, g, turned });
      break;
    }
  }
  return out;
}
