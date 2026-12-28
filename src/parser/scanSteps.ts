/**
 * 画像の図面の、階段の段の番号（1・2・3…）。
 *
 * 1〜2 文字だけの数字は、紙の汚れ・破線の切れ端と見分けがつかないので、1 つずつは信じない。同じ大きさの塊が同じ間隔でまっすぐ
 * 4 つ以上並び、読めた数字が 1 ずつ増える（減る）ときだけ段の番号とし、読み違えた物もその並びから直す。
 * 階段は parser/stepNumbers.ts がこの番号から読む。切り替え: globalThis.__NO_SCAN_STEPS
 */
import { lineImage, type TextLine } from './scanText';
import type { OcrEngine } from './scanOcr';

export interface StepMark {
  n: number;
  g: TextLine;
}
interface Cell extends TextLine {
  cx: number;
  cy: number;
  t: number;
}

/** 数字 1〜2 文字ぶんの、まわりに字の無い塊（upright は左へ 90° 回して書かれた数字） */
function cells(blobs: TextLine[], mm: number, upright: boolean): Cell[] {
  const v = upright ? blobs.map((b) => ({ s: b.y0, e: b.y1, lo: b.x0, hi: b.x1, b })) : blobs.map((b) => ({ s: b.x0, e: b.x1, lo: b.y0, hi: b.y1, b }));
  const ok = v.filter((c) => c.hi - c.lo >= 0.85 * mm && c.hi - c.lo <= 3 * mm && c.e - c.s <= 0.95 * (c.hi - c.lo)).sort((a, b) => a.s - b.s);
  const out: Cell[] = [];
  const used = new Set<number>();
  ok.forEach((c, i) => {
    if (used.has(i)) return;
    const t = c.hi - c.lo;
    const mem = [c];
    for (let k = i + 1; k < ok.length && ok[k].s - mem[mem.length - 1].e < 0.55 * t; k++) {
      const q = ok[k];
      if (used.has(k) || q.s < mem[mem.length - 1].e - 1 || Math.abs(q.hi - q.lo - t) > 0.2 * t || Math.abs(q.lo - c.lo) > 0.2 * t) continue;
      mem.push(q);
      used.add(k);
    }
    if (mem.length > 2) return;
    const g = mem.reduce<TextLine>((o, m) => ({ x0: Math.min(o.x0, m.b.x0), y0: Math.min(o.y0, m.b.y0), x1: Math.max(o.x1, m.b.x1), y1: Math.max(o.y1, m.b.y1), upright }), { ...c.b, upright });
    out.push({ ...g, cx: (g.x0 + g.x1) / 2, cy: (g.y0 + g.y1) / 2, t });
  });
  return out;
}

/** 同じ間隔でまっすぐ並ぶ 4 つ以上（長い並びから） */
function rows(cs: Cell[], mm: number): Cell[][] {
  const out: Cell[][] = [];
  for (const hor of [true, false]) {
    const a = (c: Cell) => (hor ? c.cx : c.cy);
    const o = (c: Cell) => (hor ? c.cy : c.cx);
    const ord = [...cs].sort((p, q) => a(p) - a(q));
    const find = (from: Cell, d: number, tol: number) => ord.find((q) => Math.abs(a(q) - a(from) - d) <= tol && Math.abs(o(q) - o(from)) <= 0.35 * from.t && Math.abs(q.t - from.t) <= 0.22 * from.t);
    ord.forEach((c, i) => {
      for (let k = i + 1; k < ord.length && a(ord[k]) - a(c) <= 9 * mm; k++) {
        const q = ord[k];
        const d = a(q) - a(c);
        if (d < 1.6 * mm || d < 0.9 * c.t || Math.abs(o(q) - o(c)) > 0.35 * c.t || Math.abs(q.t - c.t) > 0.22 * c.t) continue;
        // 並びの途中からは始めない
        if (find(c, -d, 0.1 * d)) continue;
        const run = [c, q];
        for (let n = find(q, d, 0.1 * d); n && run.length < 20; n = find(n, d, 0.1 * d)) run.push(n);
        if (run.length >= 4 && run.filter((r) => (r.upright ? r.y1 - r.y0 : r.x1 - r.x0) > 0.4 * r.t).length >= 2) out.push(run);
      }
    });
  }
  return out.sort((p, q) => q.length - p.length);
}

export function readSteps(gray: Uint8Array, w: number, h: number, found: { blobs: TextLine[]; ink: Uint8Array }, mm: number, ocr: OcrEngine): StepMark[] {
  const out: StepMark[] = [];
  let left = 160;
  for (const upright of [false, true]) {
    const memo = new Map<Cell, number | null>();
    const read = (c: Cell): number | null => {
      let v = memo.get(c);
      if (v !== undefined) return v;
      left--;
      const im = lineImage(gray, found.ink, w, h, c, 1, c.t < 20 ? 1 : 0.35);
      const r = ocr.line(im.gray, im.w, im.h, '0123456789');
      const s = r.text.replace(/\s/g, '');
      memo.set(c, (v = /^\d{1,2}$/.test(s) && +s >= 1 && +s <= 20 && r.conf >= 40 ? +s : null));
      return v;
    };
    for (const run of rows(cells(found.blobs, mm, upright), mm)) {
      if (left <= 0) break;
      if (run.some((c) => out.some((o) => o.g.x0 < c.x1 && o.g.x1 > c.x0 && o.g.y0 < c.y1 && o.g.y1 > c.y0))) continue;
      const n = run.map(read);
      let best = { hit: 0, base: 0, step: 1 };
      for (const step of [1, -1])
        for (let base = 1; base <= 20; base++) {
          const hit = n.filter((v, i) => v === base + step * i).length;
          if (hit > best.hit) best = { hit, base, step };
        }
      const end = best.base + best.step * (run.length - 1);
      if (best.hit < Math.max(3, 0.6 * run.length) || end < 1 || end > 20) continue;
      run.forEach((g, i) => out.push({ n: best.base + best.step * i, g }));
    }
    if (out.length) break;
  }
  return out;
}
