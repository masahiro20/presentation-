/**
 * 家 1 軒ごとの敷地の割り付け（three に依らない純粋な関数）: ひな壇の擁壁と階段・塀・門柱・アプローチ・駐車場・カーポート・物置・庭の敷物・植栽。
 * すべて推測（日本の住宅地の決まり: 塀は敷地の境、駐車場と門柱は道路側、庭は南、物置は奥）。庭の種類（芝・土・舗装）は航空写真の色に合わせる。
 * 道・計画の敷地・ほかの建物の中には何も置かない
 */
import { area2, boundRect, clamp, rectPoint, ringSigned, rng, toRect } from './geom';
import { hexRgb, shade, type Box, type HouseLook } from './house';
import { siteGap, type StreetCtx, type StreetPlan } from './street';
import type { EN, Rect } from './types';

/** 敷物の種類: 0 コンクリート 1 石・タイル敷き 2 砂利 3 芝 4 土・植え込み 5 畑のうね 6 草 */
export type PatchKind = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export interface Patch {
  /** 四角形（反時計回り） */
  pts: [EN, EN, EN, EN];
  kind: PatchKind;
  color: string;
  /** 重なる順（大きいほど上） */
  z: number;
  /** 高さ（ワールド y）。無ければ地面に沿わせる */
  y?: number;
}
export interface YardTree {
  e: number;
  n: number;
  y: number;
  r: number;
  h: number;
}

/** 造成した平らな面（ひな壇の 1 段）。長方形は家の長方形の座標 */
interface Terrace {
  r: Rect;
  s0: number;
  s1: number;
  t0: number;
  t1: number;
  y: number;
  /** 階段・掘り込みの駐車場で欠けた所 */
  cuts: { s0: number; s1: number; t0: number; t1: number }[];
}

type Near = (p: EN, r: number) => HouseLook[];
const BLOCK = ['#bab8b2', '#aeaca6', '#c4c1b9', '#a5a29b'];
const RETAIN = ['#b3b0a8', '#a8a59d', '#bdbab2'];
const SHED = ['#cfd0cb', '#8a8279', '#b3b8b8', '#75777a'];

export function* lotSteps(o: StreetCtx, out: StreetPlan, near: Near, rd: (p: EN) => number): Generator<void, void> {
  const list = o.houses
    .filter((h) => h.cls === 'house' && !h.skip && Math.abs(area2(h.ring)) / 2 >= 30)
    .map((h) => ({ h, r: boundRect(h.ring) }))
    .filter((x) => Math.hypot(x.r.c.e, x.r.c.n) < (o.light ? 70 : Math.min(130, o.radius - 12)));
  const rank = new Map(list.map((x) => [x.h.id, x.h.seed] as const));
  o = { ...o, nearHouses: near, roadAt: rd };
  const lots: Lot[] = [];
  for (const [k, { h, r }] of list.entries()) {
    lots.push(survey(o, h, r, near, rd));
    if (k % 8 === 7) yield;
  }
  yield;
  // 1. 造成の段（先に全部決める。塀や車の高さがこれに従う）
  const terraces: Terrace[] = [];
  const cells = new Map<string, Terrace[]>();
  const G = 20;
  for (const [k, l] of lots.entries()) {
    if (k % 8 === 7) yield;
    const t = terrace(o, l);
    if (!t) continue;
    l.terrace = t;
    terraces.push(t);
    const c = [[t.s0, t.t0], [t.s1, t.t0], [t.s1, t.t1], [t.s0, t.t1]].map(([s, q]) => rectPoint(t.r, s, q));
    for (let x = Math.floor(Math.min(...c.map((p) => p.e)) / G); x <= Math.floor(Math.max(...c.map((p) => p.e)) / G); x++)
      for (let y = Math.floor(Math.min(...c.map((p) => p.n)) / G); y <= Math.floor(Math.max(...c.map((p) => p.n)) / G); y++) {
        const k = `${x},${y}`;
        (cells.get(k) ?? cells.set(k, []).get(k)!).push(t);
      }
  }
  /** 造成の後の地面の高さ */
  const level = (p: EN): number => {
    let y = o.groundY(p.e, p.n);
    for (const t of cells.get(`${Math.floor(p.e / G)},${Math.floor(p.n / G)}`) ?? []) {
      if (t.y <= y) continue;
      const q = toRect(t.r, p);
      if (q.s < t.s0 - 0.06 || q.s > t.s1 + 0.06 || q.t < t.t0 - 0.06 || q.t > t.t1 + 0.06 || t.cuts.some((c) => q.s > c.s0 && q.s < c.s1 && q.t > c.t0 && q.t < c.t1)) continue;
      y = t.y;
    }
    return y;
  };
  out.level = level;
  yield;
  for (const [k, l] of lots.entries()) {
    dress(o, out, l, near, rd, level, rank);
    if (k % 6 === 5) yield;
  }
  for (const l of lots) if (l.terrace) emitTerrace(o, out, l.terrace, l.h);
}

type SideKind = 'road' | 'house' | 'open';
interface Lot {
  h: HouseLook;
  r: Rect;
  /** 0: +t 1: −t 2: +s 3: −s の外にある物・そこまでの距離 */
  sides: { t: SideKind; d: number; other?: HouseLook }[];
  /** 家の面から敷地の境まで (m) */
  ext: number[];
  terrace?: Terrace;
}

/** 4 辺の外に何があるか（道・隣の建物・空き地）を調べ、敷地の境までの距離を決める */
function survey(o: StreetCtx, h: HouseLook, r: Rect, near: Near, rd: (p: EN) => number): Lot {
  const hl = r.long / 2;
  const hs = r.short / 2;
  const at = (side: number, k: number, d: number) => {
    const sg = side % 2 ? -1 : 1;
    return side < 2 ? rectPoint(r, k * hl, sg * (hs + d)) : rectPoint(r, sg * (hl + d), k * hs);
  };
  const sides = [0, 1, 2, 3].map((side) => {
    const hits: { d: number; t: SideKind; other?: HouseLook }[] = [];
    for (const k of [-0.6, 0, 0.6]) {
      let hit: { d: number; t: SideKind; other?: HouseLook } = { d: 7, t: 'open' };
      for (let d = 0.15; d < 7; d += 0.25) {
        const q = at(side, k, d);
        if (rd(q) > 0) {
          hit = { d, t: 'road' };
          break;
        }
        const other = near(q, 0.1).find((x) => x !== h && ringSigned(q, x.ring) < 0);
        if (other) {
          hit = { d, t: 'house', other };
          break;
        }
      }
      hits.push(hit);
    }
    const roads = hits.filter((x) => x.t === 'road');
    if (roads.length >= 2) return { t: 'road' as const, d: Math.min(...roads.map((x) => x.d)) };
    const hs2 = hits.filter((x) => x.t === 'house');
    if (hs2.length) return { t: 'house' as const, d: Math.min(...hs2.map((x) => x.d)), other: hs2[0].other };
    return { t: 'open' as const, d: 7 };
  });
  const ext = sides.map((s) => (s.t === 'road' ? Math.max(0, s.d - 0.12) : s.t === 'house' ? s.d / 2 : 2.4));
  return { h, r, sides, ext };
}

/** 敷地の長方形が、道・計画の敷地・ほかの建物に掛からない所まで縮める。[−t側, +t側, −s側, +s側] の出 */
function fitted(o: StreetCtx, l: Lot, near: Near | null, rd: ((p: EN) => number) | null, deep: ((p: EN) => boolean) | null): number[] {
  const { r, h } = l;
  const hl = r.long / 2;
  const hs = r.short / 2;
  const e = l.ext.map((v) => Math.min(v, 6.8));
  for (let pass = 0; pass < 20; pass++) {
    const cut = [0, 0, 0, 0];
    const s0 = -hl - e[3];
    const s1 = hl + e[2];
    const t0 = -hs - e[1];
    const t1 = hs + e[0];
    const test = (s: number, t: number) => {
      const p = rectPoint(r, s, t);
      const bad = (rd && rd(p) > -0.05) || siteGap(o, p) < 0.3 || (near && near(p, 0.2).some((x) => x !== h && ringSigned(p, x.ring) < 0.12)) || deep?.(p);
      if (!bad) return;
      // 家の面から一番はみ出している向きを縮める
      const v = [t - hs, -hs - t, s - hl, -hl - s];
      const k = v.indexOf(Math.max(...v));
      cut[k] = 1;
    };
    const ns = Math.max(2, Math.ceil((s1 - s0) / 1.2));
    const nt = Math.max(2, Math.ceil((t1 - t0) / 1.2));
    for (let i = 0; i <= ns; i++) for (const t of [t0, t1]) test(s0 + ((s1 - s0) * i) / ns, t);
    for (let i = 1; i < nt; i++) for (const s of [s0, s1]) test(s, t0 + ((t1 - t0) * i) / nt);
    if (!cut.some((v) => v)) break;
    cut.forEach((c, k) => {
      if (c) e[k] = Math.max(0, e[k] - (pass < 14 ? 0.25 : 0.6));
    });
  }
  return e;
}

/** ひな壇の 1 段: 敷地の高低差が 0.7 m 以上あるとき、家の床の高さに平らな面を作る。低い側は擁壁（高さ 3 m まで） */
function terrace(o: StreetCtx, l: Lot): Terrace | null {
  if ((globalThis as { __NO_townTerrace?: boolean }).__NO_townTerrace) return null;
  const { r, h } = l;
  const hl = r.long / 2;
  const hs = r.short / 2;
  const y = h.baseY - 0.03;
  let lo = Infinity;
  for (const s of [-hl - l.ext[3], 0, hl + l.ext[2]])
    for (const t of [-hs - l.ext[1], 0, hs + l.ext[0]]) {
      const p = rectPoint(r, s, t);
      lo = Math.min(lo, o.groundY(p.e, p.n));
    }
  if (y - lo < 0.55) return null;
  const near = o.nearHouses!;
  const e = fitted(o, l, near, o.roadAt!, (p) => y - o.groundY(p.e, p.n) > 3);
  l.ext = l.ext.map((v, i) => Math.min(v, e[i]));
  return { r, s0: -hl - e[3], s1: hl + e[2], t0: -hs - e[1], t1: hs + e[0], y, cuts: [] };
}

function emitTerrace(o: StreetCtx, out: StreetPlan, t: Terrace, h: HouseLook) {
  // 欠けた所の両端で切って、残りを箱に
  const ss = [...new Set([t.s0, t.s1, ...t.cuts.flatMap((c) => [clamp(c.s0, t.s0, t.s1), clamp(c.s1, t.s0, t.s1)])])].sort((a, b) => a - b);
  const ts = [...new Set([t.t0, t.t1, ...t.cuts.flatMap((c) => [clamp(c.t0, t.t0, t.t1), clamp(c.t1, t.t0, t.t1)])])].sort((a, b) => a - b);
  const color = RETAIN[h.seed % RETAIN.length];
  for (let i = 0; i + 1 < ss.length; i++) {
    // 同じ列で続くます目は 1 つの箱に
    let from = -1;
    const flush = (to: number) => {
      if (from < 0) return;
      const [t0, t1] = [ts[from], ts[to]];
      from = -1;
      if (t1 - t0 < 0.05) return;
      let lo = Infinity;
      for (const s of [ss[i], (ss[i] + ss[i + 1]) / 2, ss[i + 1]])
        for (const q of [t0, (t0 + t1) / 2, t1]) {
          const p = rectPoint(t.r, s, q);
          lo = Math.min(lo, o.groundY(p.e, p.n));
        }
      if (lo > t.y - 0.03) return;
      out.boxes.push({ c: rectPoint(t.r, (ss[i] + ss[i + 1]) / 2, (t0 + t1) / 2), y: lo - 0.4, u: t.r.u, lx: ss[i + 1] - ss[i], ly: t.y - lo + 0.4, lz: t1 - t0, color, prov: 'assumed', part: 'retain' });
    };
    if (ss[i + 1] - ss[i] < 0.05) continue;
    for (let j = 0; j + 1 < ts.length; j++) {
      const s = (ss[i] + ss[i + 1]) / 2;
      const q = (ts[j] + ts[j + 1]) / 2;
      const gone = t.cuts.some((c) => s > c.s0 && s < c.s1 && q > c.t0 && q < c.t1);
      if (gone) flush(j);
      else if (from < 0) from = j;
    }
    flush(ts.length - 1);
  }
}

function dress(o: StreetCtx, out: StreetPlan, l: Lot, near: Near, rd: (p: EN) => number, level: (p: EN) => number, rank: Map<string, number>) {
  const { h, r, sides, ext } = l;
  const rnd = rng(h.seed ^ 0x9e37);
  const hl = r.long / 2;
  const hs = r.short / 2;
  const old = h.roofStyle === 0;
  const push = (c: EN, y: number, u: EN, lx: number, ly: number, lz: number, color: string, part: string) => out.boxes.push({ c, y, u, lx, ly, lz, color, prov: 'assumed', part } as Box);
  const P = (side: number, k: number, d: number) => {
    const sg = side % 2 ? -1 : 1;
    return side < 2 ? rectPoint(r, k * hl, sg * (hs + d)) : rectPoint(r, sg * (hl + d), k * hs);
  };
  const ok = (p: EN, self = 0.25) => rd(p) < -0.06 && siteGap(o, p) > 0.35 && near(p, 0.4).every((x) => ringSigned(p, x.ring) > self);

  // --- 庭の敷物: 写真の色から種類を決める ---
  /** 隣の家の敷物と重なった所でちらつかないよう、家ごとに高さを少し変える */
  const order = (h.seed % 7) * 0.55;
  const e = l.terrace ? ext : fitted(o, l, near, rd, null);
  const box = { s0: -hl - e[3], s1: hl + e[2], t0: -hs - e[1], t1: hs + e[0] };
  const patch = (s0: number, s1: number, t0: number, t1: number, kind: Patch['kind'], color: string, z: number) => {
    if (s1 - s0 < 0.15 || t1 - t0 < 0.15) return;
    out.patches.push({ pts: [rectPoint(r, s0, t0), rectPoint(r, s1, t0), rectPoint(r, s1, t1), rectPoint(r, s0, t1)], kind, color, z: z + order, ...(l.terrace ? { y: l.terrace.y } : {}) });
  };
  /** 道に向く主な辺 */
  const front = [0, 1, 2, 3].filter((s) => sides[s].t === 'road').sort((a, b) => (h.door ? dist(P(a, 0, 0), h.door.p) - dist(P(b, 0, 0), h.door.p) : sides[a].d - sides[b].d))[0] ?? -1;
  const surf = (side: number): { kind: Patch['kind']; color: string } => {
    const q = o.yard?.(P(side, 0, Math.max(0.6, Math.min(e[side], sides[side].d) * 0.6)));
    const x = rnd();
    const tone = (hex: string, k = 0.45) => {
      if (!q) return hex;
      const a = hexRgb(hex);
      const m = (a[0] + a[1] + a[2]) / Math.max(60, q.rgb[0] + q.rgb[1] + q.rgb[2]);
      return `#${a.map((v, i) => Math.round(clamp(v * (1 - k) + q.rgb[i] * clamp(m, 0.7, 1.4) * k, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
    };
    const south = [P(side, 0, 1).n - P(side, 0, 0).n][0] < -0.5;
    if (q && q.green > 0.32) return { kind: 3, color: '#666f4a' };
    if (e[side] < 1.1) return x < 0.6 ? { kind: 2, color: tone('#99958b') } : { kind: 0, color: tone('#a19e97') };
    if (side === front) return x < 0.5 ? { kind: 0, color: tone('#a5a29b') } : x < 0.8 ? { kind: 2, color: tone('#9c988e') } : { kind: 1, color: tone('#a1988c', 0.3) };
    if (south && x < 0.42) return { kind: 3, color: '#69714d' };
    return x < 0.5 ? { kind: 2, color: tone('#99958a') } : x < 0.72 ? { kind: 4, color: '#7b7064' } : { kind: 0, color: tone('#9e9b94') };
  };
  const covers = [surf(0), surf(1), surf(2), surf(3)];
  patch(box.s0, box.s1, hs - 0.02, box.t1, covers[0].kind, covers[0].color, 1);
  patch(box.s0, box.s1, box.t0, -hs + 0.02, covers[1].kind, covers[1].color, 1);
  patch(hl - 0.02, box.s1, -hs, hs, covers[2].kind, covers[2].color, 1);
  patch(box.s0, -hl + 0.02, -hs, hs, covers[3].kind, covers[3].color, 1);

  // L 字の家のへこみ
  if (Math.abs(area2(h.ring)) / 2 < r.long * r.short * 0.94) patch(-hl, hl, -hs, hs, covers[Math.max(0, front)].kind, covers[Math.max(0, front)].color, 1);

  /** 線に沿って、置ける所だけ塀・生垣を置く */
  const run = (a: EN, b: EN, kind: 'block' | 'low' | 'mesh' | 'hedge' | 'panel', height: number, gaps: [EN, number][]) => {
    const L = dist(a, b);
    if (L < 0.8) return;
    const u = { e: (b.e - a.e) / L, n: (b.n - a.n) / L };
    const at = (s: number): EN => ({ e: a.e + u.e * s, n: a.n + u.n * s });
    const step = 0.4;
    let s0 = -1;
    const flush = (s1: number) => {
      if (s0 < 0 || s1 - s0 < 0.9) {
        s0 = -1;
        return;
      }
      // 坂では 2.4 m ごとに段を付ける
      const parts = Math.max(1, Math.ceil((s1 - s0) / 2.4));
      for (let i = 0; i < parts; i++) {
        const p0 = at(s0 + ((s1 - s0) * i) / parts);
        const p1 = at(s0 + ((s1 - s0) * (i + 1)) / parts);
        const c = { e: (p0.e + p1.e) / 2, n: (p0.n + p1.n) / 2 };
        const len = (s1 - s0) / parts;
        const g0 = level(p0);
        const g1 = level(p1);
        const lo = Math.min(g0, g1, o.groundY(p0.e, p0.n), o.groundY(p1.e, p1.n));
        const hi = Math.max(g0, g1);
        if (kind === 'hedge') {
          out.hedges.push({ a: p0, b: p1, y0: g0, y1: g1, h: height, w: 0.55 });
          continue;
        }
        const col = BLOCK[h.seed % BLOCK.length];
        const base = kind === 'low' || kind === 'panel' || kind === 'mesh' ? 0.42 : height;
        const face = kind === 'panel' ? shade(h.wall, 0.97) : col;
        push(c, lo - 0.15, u, len + (i < parts - 1 ? 0.01 : 0), hi - lo + (kind === 'panel' ? height : base) + 0.15, 0.12, face, 'fence');
        if (kind === 'block' || kind === 'panel') push(c, hi + (kind === 'panel' ? height : base), u, len, 0.05, 0.16, shade(face, 1.06), 'fence');
        if (kind === 'mesh') {
          const y = hi + base;
          const c2 = h.seed % 3 ? '#c9cac7' : '#5d5049';
          for (const q of [0.12, height - base - 0.03]) push(c, y + q, u, len, 0.03, 0.03, c2, 'fence');
          const n = Math.max(1, Math.round(len / (Math.hypot(c.e, c.n) < 45 ? 0.15 : 0.4)));
          const posts = Math.max(1, Math.round(n / Math.max(1, Math.round(len / 1.2))));
          for (let k = 0; k <= n; k += o.light ? 3 : 1) {
            const t = (k / n - 0.5) * len;
            const w = k % posts === 0 ? 0.045 : 0.014;
            push({ e: c.e + u.e * t, n: c.n + u.n * t }, y, u, w, height - base, w, c2, 'fence');
          }
        }
      }
      s0 = -1;
    };
    for (let s = 0; s <= L; s += step) {
      const p = at(s);
      const good = ok(p, kind === 'hedge' ? 0.5 : 0.2) && gaps.every(([g, w]) => Math.abs((p.e - g.e) * u.e + (p.n - g.n) * u.n) > w / 2);
      if (good && s0 < 0) s0 = s;
      if (!good && s0 >= 0) flush(s - step);
    }
    if (s0 >= 0) flush(L);
  };

  // --- 隣との境: ブロック塀かフェンス（2 軒のうち番号の若い方が 1 本だけ建てる） ---
  sides.forEach((s, side) => {
    if (s.t !== 'house' || s.d < 0.9 || !s.other) return;
    const mine = rank.get(s.other.id);
    if (mine != null && (mine < h.seed || (mine === h.seed && s.other.id < h.id))) return;
    const along = side < 2 ? hl : hs;
    const [e0, e1] = side < 2 ? [ext[3], ext[2]] : [ext[1], ext[0]];
    const q = rnd();
    const block = q < (old ? 0.7 : 0.35);
    run(P(side, -1 - Math.min(e0, 3.2) / along, ext[side]), P(side, 1 + Math.min(e1, 3.2) / along, ext[side]), block ? 'block' : 'mesh', block ? 1.2 : 1.1, []);
  });

  // --- 道路側 ---
  const roads = [0, 1, 2, 3].filter((s) => sides[s].t === 'road').sort((a, b) => (a === front ? -1 : b === front ? 1 : 0));
  roads.forEach((side, idx) => {
    const d = ext[side];
    if (d < 0.35) return;
    const along = side < 2 ? hl : hs;
    const [i0, i1] = side < 2 ? [3, 2] : [1, 0];
    const k0 = -1 - (sides[i0].t === 'road' ? Math.max(0, ext[i0] - 0.1) : Math.min(ext[i0], 3)) / along;
    const k1 = 1 + (sides[i1].t === 'road' ? Math.max(0, ext[i1] - 0.1) : Math.min(ext[i1], 3)) / along;
    const A = P(side, k0, d);
    const B = P(side, k1, d);
    const gaps: [EN, number][] = [];
    const o0 = P(side, 0, 0);
    const o1 = P(side, 0, 1);
    const outDir = { e: o1.e - o0.e, n: o1.n - o0.n };
    const uu = { e: -outDir.n, n: outDir.e };
    /** この間口に沿った位置（m） */
    const alongOf = (p: EN) => (p.e - o0.e) * uu.e + (p.n - o0.n) * uu.n;
    const L0 = Math.min(alongOf(A), alongOf(B));
    const L1 = Math.max(alongOf(A), alongOf(B));
    const pt = (al: number, dd: number): EN => ({ e: o0.e + outDir.e * dd + uu.e * al, n: o0.n + outDir.n * dd + uu.n * al });
    /** 造成の面の、この間口から見た長方形の欠け */
    const cutAt = (al0: number, al1: number, d0: number, d1: number) => {
      const q = [toRect(r, pt(al0, d0)), toRect(r, pt(al1, d1))];
      l.terrace?.cuts.push({ s0: Math.min(q[0].s, q[1].s), s1: Math.max(q[0].s, q[1].s), t0: Math.min(q[0].t, q[1].t), t1: Math.max(q[0].t, q[1].t) });
    };
    const lay = (al0: number, al1: number, d0: number, d1: number, kind: Patch['kind'], color: string, z: number) => {
      const q: Patch['pts'] = [pt(al0, d0), pt(al1, d0), pt(al1, d1), pt(al0, d1)];
      const c = pt((al0 + al1) / 2, (d0 + d1) / 2);
      if (![...q, c].every((p) => rd(p) < 0.12 && siteGap(o, p) > 0.2)) return;
      out.patches.push({ pts: area2(q) < 0 ? [q[0], q[3], q[2], q[1]] : q, kind, color, z: z + order, ...(l.terrace && level(c) === l.terrace.y ? { y: l.terrace.y } : {}) });
    };
    let gateSide = 1;
    let doorAl = 0;
    if (idx === 0) {
      doorAl = h.door ? clamp(alongOf(h.door.p), L0 + 0.8, L1 - 0.8) : (L0 + L1) / 2;
      gateSide = doorAl > (L0 + L1) / 2 ? -1 : 1;
      // 駐車場: 道路側の空きか、家の脇の空きに 1〜2 台
      const spots: { al: number; back: number }[] = [];
      if (d >= 4.6) {
        const n = L1 - L0 > 9 ? 2 : 1;
        const left = doorAl > (L0 + L1) / 2;
        for (let i = 0; i < n; i++) spots.push({ al: left ? L0 + 1.6 + i * 2.6 : L1 - 1.6 - i * 2.6, back: d - 0.35 });
      } else {
        const sgn = alongOf(P(side, 1, 0)) > 0 ? 1 : -1;
        for (const [i, sg] of [[i0, -1], [i1, 1]]) if (sides[i].t !== 'road' && ext[i] >= 2.55) spots.push({ al: sg * sgn * (along + Math.min(ext[i], 3) / 2 + 0.1), back: d - 0.35 });
      }
      spots.slice(0, 2).forEach((sp) => {
        const f = pt(sp.al, sp.back);
        const c = pt(sp.al, sp.back - 2.45);
        // 4 隅と中心が、建物・道・敷地に掛からない所だけ
        const corners = [[-1.2, 0], [1.2, 0], [-1.2, -4.9], [1.2, -4.9], [0, -2.4]].map(([a, b]) => pt(sp.al + a, sp.back + b));
        if (!corners.every((q) => siteGap(o, q) > 0.6 && rd(q) < 0.05 && near(q, 0.3).every((x) => ringSigned(q, x.ring) > 0.05))) return;
        const ys = corners.map((q) => o.groundY(q.e, q.n));
        const lo = Math.min(...ys);
        let y = Math.max(...ys);
        // 車の向き（奥→道）と横の勾配。ゆるい坂なら、駐車場も車も地面の傾きに合わせる
        const fall = (ys[0] + ys[1] - ys[2] - ys[3]) / 2 / 4.9;
        const side2 = (ys[1] + ys[3] - ys[0] - ys[2]) / 2 / 2.4;
        const flat = ys.every((v, i) => Math.abs(v - (ys[4] + fall * [2.4, 2.4, -2.5, -2.5, 0][i] + side2 * [-1.2, 1.2, -1.2, 1.2, 0][i])) < 0.07) && Math.abs(fall) < 0.13 && Math.abs(side2) < 0.1;
        const dug = !!l.terrace && l.terrace.y - y > 0.15;
        if (flat) y = ys[4];
        // 平らな面を作るときは、道の側に段が付かない所だけ（奥は盛り土で受ける）
        else if (y - lo > 1.4 || y - Math.min(ys[0], ys[1]) > 0.25) return;
        gaps.push([f, 2.8]);
        // ひな壇: 道の高さに掘り込む
        if (dug) cutAt(sp.al - 1.42, sp.al + 1.42, sp.back - 5.05, d + 0.5);
        if (!flat) push(c, lo - 0.12, uu, 2.6, y - lo + 0.15, 5.0, rnd() < 0.7 ? '#a9a69f' : '#98958e', 'pad');
        lay(sp.al - 1.3, sp.al + 1.3, flat ? sp.back - 5 : sp.back - 0.02, d + 0.1, 0, '#a3a099', 3);
        const up = flat ? { e: -(outDir.e * fall + uu.e * side2), n: -(outDir.n * fall + uu.n * side2) } : undefined;
        if (rnd() < 0.62) out.cars.push({ c, y: y + 0.03, up, dir: rnd() < 0.3 ? outDir : { e: -outDir.e, n: -outDir.n }, tone: Math.floor(rnd() * 6) });
        if (rnd() < 0.42) carport(out, c, y, uu, outDir, rnd);
      });
      // 門柱と、玄関までのアプローチ（石・タイル敷き。段があれば階段）
      if (d > 0.7) {
        gaps.push([pt(doorAl, d), 1.5]);
        const road = pt(doorAl, d + 0.15);
        const gr = o.groundY(road.e, road.n);
        const H = l.terrace ? l.terrace.y - gr : 0;
        const pave = ['#a19a8e', '#99958d', '#aba598', '#827e79'][Math.floor(rnd() * 4)];
        let stairs = 0;
        if (H > 0.28) {
          const n = clamp(Math.round(H / 0.175), 2, 18);
          stairs = Math.min(n * 0.28, d - 0.35);
          if (stairs > 0.5) {
            cutAt(doorAl - 0.65, doorAl + 0.65, d - stairs, d + 0.5);
            for (let i = 0; i < n; i++) {
              const dd = d - (stairs * (i + 0.5)) / n;
              const c = pt(doorAl, dd);
              const top = Math.max(gr + (H * (i + 1)) / n, o.groundY(c.e, c.n) + 0.02);
              push(c, gr - 0.4, uu, 1.3, top - gr + 0.4, stairs / n + 0.01, '#bcb8af', 'step');
            }
          } else stairs = 0;
        }
        if (d - stairs > 0.4) lay(doorAl - 0.6, doorAl + 0.6, 0.02, d - stairs, 1, pave, 4);
        const gp = pt(doorAl + gateSide, d - 0.25);
        if (d > 1.1 && ok(gp, 0.3)) {
          const y = level(gp);
          const gc = old ? '#b7b2a7' : rnd() < 0.5 ? '#e2ded5' : '#8b8984';
          push(gp, y - 0.1, uu, old ? 0.36 : 0.6, 1.5, old ? 0.36 : 0.18, gc, 'gate');
          const f = old ? 0.19 : 0.1;
          push({ e: gp.e + outDir.e * f, n: gp.n + outDir.n * f }, y + 0.88, uu, 0.34, 0.14, 0.03, '#4a4b4d', 'gate');
        }
      }
    }
    const q = rnd();
    const kind = old ? (q < 0.5 ? 'block' : q < 0.84 ? 'hedge' : 'mesh') : q < 0.3 ? null : q < 0.46 ? 'low' : q < 0.64 ? 'mesh' : q < 0.78 ? 'panel' : 'hedge';
    // 生垣は塀の線の内側に植える
    const back = kind === 'hedge' ? Math.min(0.38, d * 0.4) : 0;
    const shift = (p: EN): EN => ({ e: p.e - outDir.e * back, n: p.n - outDir.n * back });
    if (kind) run(shift(A), shift(B), kind, kind === 'block' ? 1.25 : kind === 'low' ? 0.42 : kind === 'panel' ? 1.05 : kind === 'hedge' ? 1.2 : 1.1, gaps);
    // 塀の内側の植え込み: 細い帯の土に、大きさの違う低木を寄せて植える
    const free = (p: EN, w = 0.3) => gaps.every(([g, gw]) => Math.abs((p.e - g.e) * uu.e + (p.n - g.n) * uu.n) > gw / 2 + w);
    if (d > 1.3 && kind !== 'hedge') {
      const w = Math.min(0.75, d * 0.3);
      for (let al = L0 + 0.5; al < L1 - 1.2; ) {
        const len = 1.4 + rnd() * 1.8;
        const c = pt(al + len / 2, d - 0.2 - w / 2);
        if (rnd() < 0.62 && al + len < L1 - 0.3 && [al, al + len / 2, al + len].every((a) => free(pt(a, d - 0.4), 0.15) && ok(pt(a, d - 0.35), 0.5))) {
          lay(al, al + len, d - 0.2 - w, d - 0.18, 4, '#6d5f4e', 5);
          const n = Math.round(len / 0.55);
          for (let i = 0; i < n; i++) {
            const p = pt(al + ((i + 0.5) / n) * len + (rnd() - 0.5) * 0.25, d - 0.2 - w * (0.3 + rnd() * 0.4));
            const r0 = 0.17 + rnd() * rnd() * 0.3;
            if (ok(p, 0.4)) out.shrubs.push({ ...p, y: level(p), r: r0, h: r0 * (1.1 + rnd() * 1.6) });
          }
        } else if (rnd() < 0.35 && ok(c, 0.5) && free(c)) out.shrubs.push({ ...c, y: level(c), r: 0.2 + rnd() * 0.18, h: 0.4 + rnd() * 0.5 });
        al += len + 0.6 + rnd() * 1.2;
      }
    }
    // 玄関先の 1 本（シンボルツリー）
    if (idx === 0 && d > 1.9 && rnd() < 0.5) {
      const p = pt(doorAl + gateSide * (1.7 + rnd() * 0.5), d - 1.0 - rnd() * 0.3);
      if (ok(p, 0.75) && free(p, 0.5) && siteGap(o, p) > 1.4) {
        const rr = 0.6 + rnd() * 0.45;
        out.trees.push({ ...p, y: level(p), r: rr, h: 2.3 + rr * 1.5 + rnd() * 0.6 });
        lay(alongOf(p) - 0.55, alongOf(p) + 0.55, (p.e - o0.e) * outDir.e + (p.n - o0.n) * outDir.n - 0.45, (p.e - o0.e) * outDir.e + (p.n - o0.n) * outDir.n + 0.45, 4, '#6d5f4e', 5);
      }
    }
  });

  // --- 奥の庭: 物置と、南の庭の木 ---
  const back = [0, 1, 2, 3].filter((s) => s !== front && sides[s].t !== 'road' && e[s] > 1.25);
  if (back.length && rnd() < (old ? 0.42 : 0.3)) {
    const side = back[Math.floor(rnd() * back.length)];
    const along = side < 2 ? hl : hs;
    const lz = 0.85;
    const lx = 1.3 + rnd() * 0.9;
    const k = (rnd() < 0.5 ? -1 : 1) * Math.max(0, 1 - (lx / 2 + 0.2) / along);
    const c = P(side, k, Math.min(e[side], 2.6) - lz / 2 - 0.12);
    const u = side < 2 ? r.u : { e: -r.u.n, n: r.u.e };
    const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ e: c.e + (u.e * a * lx - u.n * b * lz) / 2, n: c.n + (u.n * a * lx + u.e * b * lz) / 2 }));
    if (cs.every((p) => ok(p, 0.15))) {
      const y = Math.max(...cs.map(level));
      const col = SHED[h.seed % SHED.length];
      const hgt = 1.55 + rnd() * 0.3;
      push(c, Math.min(...cs.map(level)) - 0.1, u, lx, y - Math.min(...cs.map(level)) + hgt + 0.1, lz, col, 'storage');
      push(c, y + hgt, u, lx + 0.1, 0.06, lz + 0.12, shade(col, 0.72), 'storage');
      // 引き戸 2 枚: 少しずらした面と、取っ手の縦の線
      for (const sg of [-1, 1]) {
        push({ e: c.e + u.e * sg * lx * 0.235, n: c.n + u.n * sg * lx * 0.235 }, y + 0.1, u, lx * 0.46, hgt - 0.2, lz + (sg > 0 ? 0.05 : 0.025), shade(col, sg > 0 ? 1.05 : 0.97), 'storage');
        push({ e: c.e + u.e * sg * lx * 0.4, n: c.n + u.n * sg * lx * 0.4 }, y + hgt * 0.42, u, 0.03, 0.3, lz + 0.09, '#4d4f52', 'storage');
      }
    }
  }
  const south = back.filter((s) => P(s, 0, 1).n - P(s, 0, 0).n < -0.3 && e[s] > 1.8)[0];
  if (south != null) {
    const along = south < 2 ? hl : hs;
    const n = old ? 3 : 2;
    for (let i = 0; i < n; i++) {
      if (rnd() < 0.45) continue;
      const p = P(south, (rnd() * 2 - 1) * Math.max(0, 1 - 0.6 / along), Math.min(e[south], 4) - 0.75);
      if (!ok(p, 0.8) || siteGap(o, p) < 1.4) continue;
      if (rnd() < 0.5) {
        const rr = 0.55 + rnd() * 0.5;
        out.trees.push({ ...p, y: level(p), r: rr, h: 1.9 + rr * 1.5 });
      } else out.shrubs.push({ ...p, y: level(p), r: 0.28 + rnd() * 0.25, h: 0.6 + rnd() * 0.6 });
    }
  }
}

const dist = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);

/** カーポート: 片持ちの柱 2 本・梁・薄い屋根 */
function carport(out: StreetPlan, c: EN, y: number, u: EN, outDir: EN, rnd: () => number) {
  const col = rnd() < 0.6 ? '#c4c5c3' : '#55504b';
  const sg = rnd() < 0.5 ? 1 : -1;
  const at = (a: number, b: number): EN => ({ e: c.e + u.e * a + outDir.e * b, n: c.n + u.n * a + outDir.n * b });
  const add = (p: EN, y0: number, lx: number, ly: number, lz: number, color: string) => out.boxes.push({ c: p, y: y0, u, lx, ly, lz, color, prov: 'assumed', part: 'carport' });
  for (const b of [-1.5, 1.5]) {
    add(at(sg * 1.25, b), y - 0.1, 0.12, 2.35, 0.14, col);
    add(at(0, b), y + 2.22, 2.6, 0.09, 0.08, col);
  }
  add(at(0, 0), y + 2.31, 2.75, 0.05, 5.0, '#8f979c');
  for (const e of [-1, 1]) add(at(e * 1.36, 0), y + 2.27, 0.06, 0.13, 5.04, col);
}
