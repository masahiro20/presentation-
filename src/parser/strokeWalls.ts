/**
 * 壁を「1 本の太い線」で描く図面（間取り作成サービスの図面など）を、壁の帯の塗りに置き換える。
 *
 * 壁の読み取り（walls.ts）は「向かい合う 2 本の線」か「塗りの輪郭」を壁の面とみなす。壁の芯に太さ 120〜150mm の線を 1 本だけ引く図面では
 * 面の線がどこにも無く、壁が 1 枚も読めなかった（階ごと落ちる）。線の太さを実寸に直し、壁の厚みになる濃い線を、その太さの塗りとみなす。
 *
 * 働くのは、そういう線がページに合計 20m 以上あり、縦と横の両方にあるときだけ（図面枠・立面図の地盤線・見切り線では働かない）。
 */
import type { Vec2 } from '../core/types';
import type { PageVectors } from './pdfExtract';
import type { Seg } from './walls';

/** 壁の厚みとみなす線の太さ（mm） */
const MIN_W = 80;
const MAX_W = 260;
/** ページに必要な長さの合計（mm） */
const MIN_TOTAL = 20000;

const lum = (c: string) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return m ? (parseInt(m[1], 16) * 0.3 + parseInt(m[2], 16) * 0.59 + parseInt(m[3], 16) * 0.11) / 255 : 1;
};

export interface StrokeBand {
  poly: Vec2[];
  color: string;
  a: Vec2;
  b: Vec2;
  width: number;
  /** 塗ったときまでに出ていた線の数（重ね順。RawFill.at と同じ数え方） */
  at: number;
}

/** 太い線を、つながる物どうし 1 本にまとめて帯にする。壁を太い線で描くページでなければ空 */
export function strokeWallBands(p: Pick<PageVectors, 'segments'>, k: number): { bands: StrokeBand[]; used: Set<number> } {
  const none = { bands: [], used: new Set<number>() };
  const cand: { i: number; h: boolean; o: number; t0: number; t1: number; w: number; color: string }[] = [];
  const used = new Set<number>();
  const skew: { i: number; w: number }[] = [];
  p.segments.forEach((s, i) => {
    const w = s.width * k;
    if (s.source !== 'stroke' || s.dashed || w < MIN_W || w > MAX_W || lum(s.color) > 0.5) return;
    const [dx, dy] = [Math.abs(s.b.x - s.a.x) * k, Math.abs(s.b.y - s.a.y) * k];
    const L = Math.hypot(dx, dy);
    if (L < 1) return void used.add(i);
    const h = dy <= L * 0.01;
    if (!h && dx > L * 0.01) return void skew.push({ i, w });
    const [o, a, b] = h ? [((s.a.y + s.b.y) / 2) * k, s.a.x * k, s.b.x * k] : [((s.a.x + s.b.x) / 2) * k, s.a.y * k, s.b.y * k];
    cand.push({ i, h, o, t0: Math.min(a, b), t1: Math.max(a, b), w, color: s.color.toLowerCase() });
  });
  if (!cand.length) return none;
  // 同じ通りで、端が触れている線を 1 本に
  const runs: typeof cand = [];
  for (const c of cand.slice().sort((a, b) => Number(a.h) - Number(b.h) || a.o - b.o || a.t0 - b.t0)) {
    const r = runs.find((q) => q.h === c.h && Math.abs(q.o - c.o) <= 12 && Math.abs(q.w - c.w) <= 12 && c.t0 <= q.t1 + 8 && c.t1 >= q.t0 - 8);
    if (r) {
      r.t0 = Math.min(r.t0, c.t0);
      r.t1 = Math.max(r.t1, c.t1);
    } else runs.push({ ...c });
  }
  const long = runs.filter((r) => r.t1 - r.t0 >= r.w * 2);
  const len = (h: boolean) => long.filter((r) => r.h === h).reduce((s, r) => s + r.t1 - r.t0, 0);
  if (len(true) + len(false) < MIN_TOTAL || Math.min(len(true), len(false)) < MIN_TOTAL * 0.25) return none;
  const bands: StrokeBand[] = [];
  const push = (a: Vec2, b: Vec2, w: number, color: string, at: number) => {
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const n = { x: (-(b.y - a.y) / L) * (w / 2), y: ((b.x - a.x) / L) * (w / 2) };
    const poly = [{ x: a.x + n.x, y: a.y + n.y }, { x: b.x + n.x, y: b.y + n.y }, { x: b.x - n.x, y: b.y - n.y }, { x: a.x - n.x, y: a.y - n.y }];
    bands.push({ poly: [...poly, poly[0]], color, a, b, width: w, at });
  };
  for (const r of long) {
    // 直交する壁の芯で止まっている端は、角が欠けないように厚みの半分だけ延ばす
    const end = (t: number, sgn: number) => (long.some((q) => q.h !== r.h && Math.abs(q.o - t) <= 15 && r.o >= q.t0 - 15 && r.o <= q.t1 + 15) ? t + (sgn * r.w) / 2 : t);
    const [t0, t1] = [end(r.t0, -1), end(r.t1, 1)];
    push(r.h ? { x: t0, y: r.o } : { x: r.o, y: t0 }, r.h ? { x: t1, y: r.o } : { x: r.o, y: t1 }, r.w, r.color, r.i);
  }
  cand.forEach((c) => used.add(c.i));
  for (const { i, w } of skew) {
    const s = p.segments[i];
    const [a, b] = [{ x: s.a.x * k, y: s.a.y * k }, { x: s.b.x * k, y: s.b.y * k }];
    used.add(i);
    // 角を埋める短い斜めの線は捨てる
    if (Math.hypot(b.x - a.x, b.y - a.y) >= Math.max(300, w * 2)) push(a, b, w, s.color.toLowerCase(), i);
  }
  return { bands, used };
}

/** 帯の輪郭を、塗りの輪郭の線にする */
export function bandSegs(bands: StrokeBand[]): Seg[] {
  return bands.flatMap((q) => q.poly.slice(1).map((b, i): Seg => ({ a: q.poly[i], b, width: 0, dashed: false, source: 'fill', color: q.color })));
}
