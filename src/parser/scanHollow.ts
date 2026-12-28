/**
 * 壁を 2 本の線（中空・断熱材の模様・柱の×印入り）で描いた画像の図面: 壁の中を黒く塗り、「塗りつぶした壁」の図面と同じ形にしてから線を起こす。
 *
 * 画像から起こした線には切れ・ずれ・余りがあり、2 本線のままでは CAD の図面の決まり（面のずれ 3〜6mm まで）で壁に組めない。
 * 塗った壁の図面は、同じ画像でもよく読めるので、そちらに寄せる。
 *
 *  1. 縦横の線を拾い、壁の厚みほど離れて並ぶ 2 本を組にする
 *  2. 組の間に、間柱・柱・壁の端の短い線が渡っている長さがいちばん長い間隔を、この図面の壁の厚みとする
 *  3. その厚みの組のうち、間に窓のガラスの線が通っていない所を塗る
 */
import { bars, dashedBars, rejoin, slide, tileLines } from './scanVector';

type Bar = ReturnType<typeof bars>[number];

const off = (): boolean => !!(globalThis as Record<string, unknown>).__NO_SCAN_HOLLOW;

export interface HollowWall {
  hor: boolean;
  /** 2 本の線の外側の縁 */
  lo: number;
  hi: number;
  t0: number;
  t1: number;
}

/** 区間の引き算 */
function cut(from: [number, number][], by: [number, number]): [number, number][] {
  return from.flatMap(([a, b]): [number, number][] => (by[1] <= a || by[0] >= b ? [[a, b]] : [[a, Math.min(b, by[0])], [Math.max(a, by[1]), b]].filter(([p, q]) => q > p) as [number, number][]));
}

/**
 * 線の並びから、中空の壁を探す
 * @param lines 縦横の線（破線・タイルの目地を除いた実線）、lanes: 通り芯など破線の通る線
 * @param mm 紙の 1mm の画素数、perMm: 紙の 1mm の実寸（mm。分からなければ null）
 */
export function hollowWalls(lines: Bar[], lanes: Bar[], mm: number, perMm: number | null, inkOf: (b: Bar) => number = () => 1): HollowWall[] {
  const min = perMm ? Math.max(0.75, 78 / perMm) * mm : 0.9 * mm;
  const max = perMm ? (215 / perMm) * mm : 4.2 * mm;
  if (max <= min) return [];
  const near = Math.max(2, 0.2 * mm);
  interface Pair {
    a: Bar;
    b: Bar;
    g: number;
    t0: number;
    t1: number;
    ties: number[];
    /** 2 本の線の間にぴったり収まる短い線（間柱・柱の面・壁の端）の数 */
    studs: number;
  }
  const pairs: Pair[] = [];
  for (const hor of [true, false]) {
    const ls = lines.filter((b) => b.hor === hor).sort((p, q) => p.o - q.o);
    const cross = lines.filter((b) => b.hor !== hor);
    const long = ls.filter((b) => b.t1 - b.t0 >= 1.6 * mm);
    /** 同じ間隔で 4 本以上続く線の 1 本（段・板張り・ガラリ） */
    const next = (o: number, t0: number, t1: number) => long.some((c) => Math.abs(c.o - o) <= near && Math.min(c.t1, t1) - Math.max(c.t0, t0) > 0.6 * (t1 - t0));
    for (let i = 0; i < long.length; i++)
      for (let j = i + 1; j < long.length && long[j].o - long[i].o <= max; j++) {
        const [a, b] = [long[i], long[j]];
        const g = b.o - a.o;
        if (g < min) continue;
        const t0 = Math.max(a.t0, b.t0);
        const t1 = Math.min(a.t1, b.t1);
        if (t1 - t0 < 1.6 * mm) continue;
        if ((next(a.o - g, t0, t1) && (next(b.o + g, t0, t1) || next(a.o - 2 * g, t0, t1))) || (next(b.o + g, t0, t1) && next(b.o + 2 * g, t0, t1))) continue;
        const ties = cross.filter((c) => c.t0 <= a.o + near && c.t1 >= b.o - near && c.o >= t0 - 0.6 * mm && c.o <= t1 + 0.6 * mm).map((c) => c.o).sort((p, q) => p - q);
        const fit = cross.filter((c) => Math.abs(c.t0 - a.o) <= a.d / 2 + near && Math.abs(c.t1 - b.o) <= b.d / 2 + near && c.o >= t0 - 0.6 * mm && c.o <= t1 + 0.6 * mm).map((c) => c.o).sort((p, q) => p - q);
        const apart = (v: number[]) => v.filter((x, k) => !k || x - v[k - 1] > 0.4 * mm);
        pairs.push({ a, b, g, t0, t1, ties: apart(ties), studs: apart(fit).length });
      }
  }
  // 壁の厚み: 間に短い線の渡った組の長さが、いちばん長い間隔
  const step = 0.1 * mm;
  const votes = new Float64Array(Math.ceil(max / step) + 4);
  for (const p of pairs) if (p.studs >= 2) votes[Math.round(p.g / step)] += Math.min(p.t1 - p.t0, p.studs * 9 * mm);
  let usual = 0;
  let best = 0;
  const sum = (k: number) => votes[k - 1] + votes[k] + votes[k + 1];
  for (let k = 1; k < votes.length - 1; k++) if (sum(k) > best) [best, usual] = [sum(k), k * step];
  // 家 1 階分の壁には、少なくとも紙の 60mm（1/100 で 6m）の組がある
  if (!usual || best < 60 * mm) return [];
  const out: HollowWall[] = [];
  const at = (g: number) => Math.abs(g - usual) / usual;
  // 壁の面の線の濃さ: いちばん多い厚みの組の、真ん中の値。それよりずっと細い線（棚・家具・床の目地）の組は壁ではない
  const inks = pairs.filter((p) => p.studs >= 2 && at(p.g) <= 0.12).flatMap((p) => [p.a, p.b].map((b) => ({ v: inkOf(b), n: p.t1 - p.t0 }))).sort((p, q) => p.v - q.v);
  const half = inks.reduce((n, q) => n + q.n, 0) / 2;
  let c = 0;
  const face = inks.find((q) => (c += q.n) >= half)?.v ?? 0;
  /** ほかの厚み（外壁・水まわりのふかし）は、短い線の渡った長さが十分にあるときだけ */
  const known = (p: Pair) => at(p.g) <= 0.12 || (p.studs >= 2 && sum(Math.round(p.g / step)) >= 0.25 * best);
  for (const p of pairs.filter((q) => q.ties.length >= 2 && q.g > 0.78 * usual && q.g < 1.7 * usual && known(q) && Math.min(inkOf(q.a), inkOf(q.b)) >= 0.55 * face).sort((p, q) => Number(at(p.g) > 0.12) - Number(at(q.g) > 0.12) || q.t1 - q.t0 - (p.t1 - p.t0))) {
    const { a, b, g } = p;
    let free: [number, number][] = [[p.t0, p.t1]];
    // 間を通る実線（窓のガラス・障子）のある所は壁ではない。通り芯の一点鎖線の 1 本は数えない
    for (const c of lines) {
      if (c.hor !== a.hor || c.o < a.o + 0.18 * g || c.o > b.o - 0.18 * g || c.t1 - c.t0 < 1.3 * g) continue;
      if (lanes.some((d) => d.hor === c.hor && Math.abs(d.o - c.o) <= near)) continue;
      // にじんで実線に見える通り芯: 壁の外まで長く続いている
      if (lines.some((d) => d.hor === c.hor && Math.abs(d.o - c.o) <= near && (d.t0 < p.t0 - 4 * mm || d.t1 > p.t1 + 4 * mm) && d.t1 - d.t0 > 2 * g)) continue;
      free = cut(free, [c.t0, c.t1]);
    }
    // もう塗った壁と重なる分
    for (const w of out) if (w.hor === a.hor && Math.min(w.hi, b.o) - Math.max(w.lo, a.o) > 0.3 * g) free = cut(free, [w.t0, w.t1]);
    // 壁の面に沿って描いた棚・造作の線: 面の線は、片側の壁のもの（両側を塗ると、厚い塊になって壁に見えなくなる）
    if (!(globalThis as Record<string, unknown>).__NO_SCAN_HOLLOW_SIDE) for (const w of out) if (w.hor === a.hor && (Math.abs(w.hi - a.o) <= a.d / 2 + near || Math.abs(w.lo - b.o) <= b.d / 2 + near)) free = cut(free, [w.t0, w.t1]);
    for (const [t0, t1] of free) {
      if (t1 - t0 < 0.7 * g) continue;
      const ends = p.ties.filter((t) => t >= t0 - 0.6 * mm && t <= t1 + 0.6 * mm);
      if (ends.length < 2 && !(ends.length === 1 && t1 - t0 < 2 * g)) continue;
      out.push({ hor: a.hor, lo: a.o - a.d / 2, hi: b.o + b.d / 2, t0, t1 });
    }
  }
  return joined(out, mm);
}

/** つながった壁の集まりのうち、差し渡しが紙の 16mm に届かない物（家具・ガラリ・字の切れ端）を捨てる */
function joined(list: HollowWall[], mm: number): HollowWall[] {
  const box = list.map((b) => (b.hor ? [b.t0, b.lo, b.t1, b.hi] : [b.lo, b.t0, b.hi, b.t1]));
  const parent = list.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const near = 0.6 * mm;
  for (let i = 0; i < box.length; i++) for (let j = i + 1; j < box.length; j++) if (box[i][0] - near <= box[j][2] && box[j][0] - near <= box[i][2] && box[i][1] - near <= box[j][3] && box[j][1] - near <= box[i][3]) parent[find(i)] = find(j);
  const size = new Map<number, number[]>();
  box.forEach((b, i) => {
    const g = size.get(find(i));
    size.set(find(i), g ? [Math.min(g[0], b[0]), Math.min(g[1], b[1]), Math.max(g[2], b[2]), Math.max(g[3], b[3])] : [...b]);
  });
  // 並びの先に大きな壁のある小さな壁（窓と窓の間）は残す
  const big = (i: number) => {
    const g = size.get(find(i))!;
    return Math.max(g[2] - g[0], g[3] - g[1]) >= 16 * mm;
  };
  return list.filter((b, i) => big(i) || list.some((a, j) => big(j) && a.hor === b.hor && Math.abs(a.lo + a.hi - b.lo - b.hi) < 0.4 * mm));
}

/** 墨の画像の中空の壁を塗る。塗った長さ（紙の mm）を返す。塗った壁の図面・壁の見つからない図面では何もしない（0） */
export function fillHollowWalls(gray: Uint8Array, w: number, h: number, scale: number, perMm: number | null, erase: { x0: number; y0: number; x1: number; y1: number }[]): number {
  if (off()) return 0;
  const mm = (scale * 72) / 25.4;
  const R = Math.max(2, Math.round(0.7 * mm));
  const closed = slide(slide(gray, w, h, R, true), w, h, R, false);
  const thin = new Uint8Array(w * h);
  for (let i = 0; i < thin.length; i++) if (closed[i] - gray[i] > 40) thin[i] = 1;
  for (const r of erase) for (let y = Math.max(0, r.y0 | 0); y < Math.min(h, r.y1); y++) thin.fill(0, y * w + Math.max(0, r.x0 | 0), y * w + Math.min(w, Math.ceil(r.x1)));
  const all = [true, false].flatMap((hor) => bars(thin, w, h, hor, Math.round(0.75 * mm), Math.round(1.3 * mm), 1.2));
  rejoin(all, 0.6 * mm);
  const dashed = dashedBars(all, mm);
  const tiles = tileLines(all, mm);
  const memo = new Map<Bar, number>();
  /** 線を横切る濃さの合計（黒い線の幅に直した画素数）の真ん中の値 */
  const inkOf = (b: Bar): number => {
    let v = memo.get(b);
    if (v != null) return v;
    const hw = Math.ceil(b.d / 2) + 2;
    const at: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t = Math.round(b.t0 + ((i + 0.5) * (b.t1 - b.t0)) / 25);
      let n = 0;
      for (let o = Math.max(0, Math.round(b.o) - hw); o <= Math.min((b.hor ? h : w) - 1, Math.round(b.o) + hw); o++) {
        const j = b.hor ? o * w + t : t * w + o;
        n += Math.max(0, closed[j] - gray[j]);
      }
      at.push(n / 235);
    }
    memo.set(b, (v = at.sort((p, q) => p - q)[12]));
    return v;
  };
  const found = hollowWalls(all.filter((b) => !dashed.has(b) && !tiles.has(b)), all.filter((b) => dashed.has(b)), mm, perMm, inkOf);
  const length = found.reduce((s, b) => s + b.t1 - b.t0, 0) / mm;
  // もとから塗ってある壁が多ければ、そのまま（塗った壁の図面でも、窓や棚の 2 本線が中空の壁に見える）
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < dark.length; i++) dark[i] = gray[i] < 165 ? 1 : 0;
  const solid = [true, false].flatMap((hor) => bars(dark, w, h, hor, Math.round(3 * mm), Math.round(3.6 * mm), 1.5)).filter((b) => b.d >= 0.85 * mm).reduce((s, b) => s + b.t1 - b.t0, 0) / mm;
  if (solid * 1.5 > length) return 0;
  for (const b of found)
    for (let o = Math.max(0, Math.round(b.lo)); o < Math.min(b.hor ? h : w, Math.round(b.hi)); o++) for (let t = Math.max(0, Math.floor(b.t0)); t < Math.min(b.hor ? w : h, b.t1); t++) gray[b.hor ? o * w + t : t * w + o] = 40;
  return length;
}
