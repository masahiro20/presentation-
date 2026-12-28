/**
 * 壁を「2 本の濃い線＋中は灰色（または細かい斜線）」で描いた画像の図面: 壁の中を黒く塗り、「塗りつぶした壁」の図面と同じ形にしてから線を起こす。
 *
 * 灰色の塗りは明るさ 150〜180、細かい斜線はならすと 130〜170 になり、墨かどうかの境（165）をまたぐ。
 * 同じ図面の壁が、所々だけ塗りに・残りは 2 本の線になって、部屋が閉じない（読めた壁が 1 割にも届かず、階ごと落ちていた）。
 *
 *  1. 小さくならした明るさで、紙でも墨でもない帯を拾う（斜線の 1 本 1 本は消える）
 *     間に紙の白が見える所（図面枠の二重線・詰まった字・壁に寄せて描いた戸の板）は、塗りではないので除く
 *  2. 両側の面に、中より濃い線がある帯だけを数え、中の明るさの真ん中の値を、この図面の壁の色とする
 *  3. その色の帯とつながる、壁の厚みの所を塗る（曲がった壁も）。同じ厚みの帯は、中に芯の線が通って暗くなっていても塗る。
 *     窓と窓の間の柱は、壁の並びの上にあれば塗る
 */
import { bars, eachBlob, slide } from './scanVector';

/** 幅 2r+1 の四角でならす */
function smooth(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const mid = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const L = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[y * w + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      mid[y * w + x] = s / L;
      s += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  const sum = new Int32Array(w);
  for (let k = -r; k <= r; k++) for (let x = 0; x < w; x++) sum[x] += mid[Math.min(h - 1, Math.max(0, k)) * w + x];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      out[y * w + x] = sum[x] / L;
      sum[x] += mid[Math.min(h - 1, y + r + 1) * w + x] - mid[Math.max(0, y - r) * w + x];
    }
  return out;
}

/** 紙の白 */
const PAPER = 208;
const middle = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];

/** 灰色・斜線の壁を塗る。塗った帯の長さ（紙の mm）を返す。そういう壁の図面でなければ何もしない（0） */
export function fillGrayWalls(gray: Uint8Array, w: number, h: number, scale: number): number {
  if ((globalThis as Record<string, unknown>).__NO_SCAN_GRAY) return 0;
  const mm = (scale * 72) / 25.4;
  const soft = smooth(gray, w, h, Math.max(1, Math.round(0.17 * mm)));
  const k = Math.max(1, Math.round(0.27 * mm));
  // 紙の白とその隣は、塗りの中ではない（図面枠の二重線・詰まった字・壁に寄せて描いた戸の板を切り離す）
  const paper = smooth(gray, w, h, 1);
  for (let i = 0; i < paper.length; i++) paper[i] = paper[i] >= PAPER ? 1 : 0;
  // 斜線の間の小さな白は、塗りの中
  eachBlob(paper, w, h, (p, x0, y0, x1, y1) => {
    if (Math.max(x1 - x0, y1 - y0) < 1.5 * mm) for (const i of p) paper[i] = 0;
  });
  const near = slide(paper, w, h, 1, true);
  const inside = (limit: number) => {
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = soft[i] < limit && !near[i] ? 1 : 0;
    const n = Math.max(1, k - 1);
    return slide(slide(m, w, h, n, false), w, h, n, true);
  };
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < solid.length; i++) solid[i] = gray[i] < 165 ? 1 : 0;
  solid.set(slide(slide(solid, w, h, k, false), w, h, k, true));
  const px = (hor: boolean, t: number, o: number) => (hor ? o * w + t : t * w + o);
  /** at: 帯の芯の両端と真ん中の画素 */
  const found: { hor: boolean; o: number; d: number; at: number[]; v: number; n: number; ok: boolean }[] = [];
  const mask = inside(205);
  for (const hor of [true, false])
    for (const b of bars(mask, w, h, hor, Math.round(2 * mm), Math.round(3.6 * mm), 1.5)) {
      if (b.d < 0.55 * mm) continue;
      const O = Math.round(b.o - 0.5);
      const half = Math.ceil(b.d / 2);
      const core: number[] = [];
      let faced = 0;
      let bare = 0;
      for (let t = b.t0; t < b.t1; t += 3) {
        const v = soft[px(hor, t, O)];
        core.push(v);
        for (let q = 1 - half; q < half; q++) if (O + q >= 0 && O + q < (hor ? h : w) && gray[px(hor, t, O + q)] >= PAPER) bare++;
        // 面の線: 帯の縁の近くに、中より濃い所がある
        const face = (s: 1 | -1) => {
          let m = 255;
          for (let q = Math.round(half * 0.5); q <= half + 2; q++) {
            const o = O + s * q;
            if (o >= 0 && o < (hor ? h : w)) m = Math.min(m, gray[px(hor, t, o)]);
          }
          return m;
        };
        if (Math.max(face(1), face(-1)) < v - 35) faced++;
      }
      const n = core.length;
      // 白の透ける帯（目の粗い格子・詰まった字）は塗りではない
      const white = bare / (n * (2 * half - 1));
      if (white > 0.3) continue;
      const v = middle(core);
      found.push({ hor, o: b.o, d: b.d, at: [b.t0 + half, (b.t0 + b.t1) >> 1, b.t1 - 1 - half].map((t) => px(hor, t, O)), v, n: b.t1 - b.t0, ok: white <= 0.06 && v >= 105 && v <= 200 && faced >= 0.6 * n });
    }
  const lined = found.filter((f) => f.ok).sort((a, b) => a.v - b.v);
  // 壁の半分より多くが、もう黒い塗りとして読めるなら、触らない
  const dark = lined.filter((f) => f.at.filter((i) => solid[i]).length >= 2).reduce((s, f) => s + f.n, 0);
  const total = lined.reduce((s, f) => s + f.n, 0);
  (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(`灰色の帯 ${(total / mm).toFixed(0)}mm（もう読める ${(dark / mm).toFixed(0)}mm）`);
  // 家 1 階分の壁には、少なくとも紙の 200mm（1/100 で 20m）の帯がある（それより短いのは、中空の壁の図面の家具・庇の網かけ）
  if (total < 200 * mm || dark > 0.5 * total) return 0;
  let c = 0;
  const level = lined.find((f) => (c += f.n) * 2 >= total)!.v;
  const own = lined.filter((f) => Math.abs(f.v - level) <= 25);
  /** いちばん長く使われている厚み */
  c = 0;
  const usual = [...own].sort((a, b) => a.d - b.d).find((f) => (c += f.n) * 2 >= own.reduce((s, q) => s + q.n, 0))!.d;
  const seeds = found.filter((f) => own.includes(f) || (f.v <= level + 40 && Math.abs(f.d - usual) <= 0.2 * usual));
  const wall = inside(Math.min(205, level + 60));
  // 壁より厚い塊（台所・車・濃い塗り）は除く
  const cr = Math.round(2.1 * mm);
  const core = slide(slide(wall, w, h, cr, false), w, h, cr, true);
  for (let i = 0; i < wall.length; i++) if (core[i]) wall[i] = 0;
  const seed = new Set(seeds.flatMap((f) => f.at));
  /** 壁の並びの上の柱 */
  const post = (x0: number, y0: number, x1: number, y1: number) =>
    seeds.some((f) => {
      const [a, b, s, e] = f.hor ? [y0, y1, x0, x1] : [x0, x1, y0, y1];
      return Math.abs((a + b + 1) / 2 - f.o) <= 2 && Math.abs(b - a + 1 - f.d) <= Math.max(3, 0.25 * f.d) && e - s + 1 >= 0.6 * f.d;
    });
  eachBlob(wall, w, h, (p, x0, y0, x1, y1) => {
    if (!p.some((i) => seed.has(i)) && !post(x0, y0, x1, y1)) return;
    // 白のとなりを除いた分（1〜2 画素）を、面の線まで戻す
    for (const i of p) {
      gray[i] = Math.min(gray[i], 40);
      const x = i % w;
      const y = (i / w) | 0;
      for (let Y = Math.max(0, y - 2); Y <= Math.min(h - 1, y + 2); Y++) for (let X = Math.max(0, x - 2); X <= Math.min(w - 1, x + 2); X++) if (gray[Y * w + X] < 190) gray[Y * w + X] = Math.min(gray[Y * w + X], 40);
    }
  });
  return seeds.reduce((s, f) => s + f.n, 0) / mm;
}
