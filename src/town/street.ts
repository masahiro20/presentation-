/**
 * 家のまわりと道の物の割り付け（three に依らない純粋な関数）: 電柱と電線・道の白線（敷地の中の物は lots.ts）。
 * すべて推測（日本の住宅地の決まり: 塀は敷地の境、駐車場と門柱は道路側、電柱は道の片側に約 30 m 間隔）。
 * 道の位置・幅は実測（国土地理院）。敷地と計画の家の中・真上には何も置かない
 */
import { hashSeed, ringSigned, rng, toRect } from './geom';
import type { Box, HouseLook } from './house';
import { lotSteps, type Patch, type YardTree } from './lots';
import { roadDist, type RoadField, type RoadLine } from './roadField';
import type { EN, Rect } from './types';

export interface Hedge {
  a: EN;
  b: EN;
  y0: number;
  y1: number;
  h: number;
  w: number;
}
export interface CarSpot {
  /** 地面の傾き（上向きの水平の成分）。無ければ水平 */
  up?: EN;
  c: EN;
  y: number;
  /** 前の向き */
  dir: EN;
  /** 車体の色の番号 0..5 */
  tone: number;
}
export interface Pole {
  p: EN;
  y: number;
  /** 道の向き（腕金は道に直角） */
  u: EN;
  h: number;
  transformer: boolean;
  /** 腕金の出る向き（道の側） */
  side: EN;
}
export interface Wire {
  a: [number, number, number];
  b: [number, number, number];
  sag: number;
  /** 太い線（通信線） */
  thick: boolean;
}
export interface Shrub {
  e: number;
  n: number;
  y: number;
  r: number;
  /** 高さ (m)。無ければ半径から */
  h?: number;
}
/** 道の白線（地形に沿わせて敷く帯） */
export interface Mark {
  a: EN;
  b: EN;
  w: number;
}

export interface StreetPlan {
  boxes: Box[];
  hedges: Hedge[];
  cars: CarSpot[];
  poles: Pole[];
  wires: Wire[];
  shrubs: Shrub[];
  marks: Mark[];
  /** 庭の舗装・砂利・芝・植え込み（地面の上に敷く薄い面） */
  patches: Patch[];
  /** 庭木（推測） */
  trees: YardTree[];
  /** 造成の後の地面の高さ */
  level?: (p: EN) => number;
}

export interface StreetCtx {
  field: RoadField | null;
  houses: HouseLook[];
  groundY: (e: number, n: number) => number;
  site: EN[] | null;
  house: EN[] | null;
  radius: number;
  light?: boolean;
  /** 近くの建物・道の端までの距離（割り付けの中で渡し合う） */
  nearHouses?: (p: EN, r: number) => HouseLook[];
  roadAt?: (p: EN) => number;
  /** 歩行者だけの道の線（電柱・白線を付けない） */
  foot?: Set<EN[]>;
  /** 庭の色を写真から引く（0..255 の RGB と緑の強さ） */
  yard?: (p: EN) => { rgb: [number, number, number]; green: number } | null;
}

/** 敷地と計画の家からの距離（中は負。どちらも無ければ Infinity） */
export function siteGap(o: { site: EN[] | null; house: EN[] | null }, p: EN): number {
  let d = Infinity;
  // 点検用: この決まりを切ると、敷地に塀や木が入る（テストが落ちることを確かめる）
  if ((globalThis as { __NO_townSite?: boolean }).__NO_townSite) return d;
  if (o.site && o.site.length >= 3) d = Math.min(d, ringSigned(p, o.site));
  if (o.house && o.house.length >= 3) d = Math.min(d, ringSigned(p, o.house));
  return d;
}

/** 線分が敷地・計画の家の真上を通るか（余裕 pad） */
export function crossesSite(o: { site: EN[] | null; house: EN[] | null }, a: EN, b: EN, pad: number): boolean {
  const n = Math.max(2, Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / 0.8));
  for (let i = 0; i <= n; i++) if (siteGap(o, { e: a.e + ((b.e - a.e) * i) / n, n: a.n + ((b.n - a.n) * i) / n }) < pad) return true;
  return false;
}

/** 建物までの距離を早く引くための、ます目の一覧 */
export function houseIndex(houses: HouseLook[]): (p: EN, r: number) => HouseLook[] {
  const G = 20;
  const m = new Map<string, HouseLook[]>();
  for (const h of houses) {
    const es = h.ring.map((p) => p.e);
    const ns = h.ring.map((p) => p.n);
    for (let x = Math.floor(Math.min(...es) / G); x <= Math.floor(Math.max(...es) / G); x++)
      for (let y = Math.floor(Math.min(...ns) / G); y <= Math.floor(Math.max(...ns) / G); y++) {
        const k = `${x},${y}`;
        const b = m.get(k);
        if (b) b.push(h);
        else m.set(k, [h]);
      }
  }
  return (p, r) => {
    const out = new Set<HouseLook>();
    for (let x = Math.floor((p.e - r) / G); x <= Math.floor((p.e + r) / G); x++) for (let y = Math.floor((p.n - r) / G); y <= Math.floor((p.n + r) / G); y++) for (const h of m.get(`${x},${y}`) ?? []) out.add(h);
    return [...out];
  };
}

/** 交差点で切れている中心線を、まっすぐ続く道どうしでつなぐ（電柱の並びが区画ごとに途切れないように） */
export function chainRoads(roads: RoadLine[]): RoadLine[] {
  const pool = roads.map((r) => ({ ...r, pts: r.pts.slice() }));
  const near = (p: EN, q: EN) => Math.hypot(p.e - q.e, p.n - q.n) < 0.6;
  const dir = (a: EN, b: EN) => {
    const l = Math.hypot(b.e - a.e, b.n - a.n) || 1;
    return { e: (b.e - a.e) / l, n: (b.n - a.n) / l };
  };
  const out: RoadLine[] = [];
  while (pool.length) {
    const cur = pool.shift()!;
    for (const end of [0, 1]) {
      for (;;) {
        if (end) cur.pts.reverse();
        const tail = cur.pts[cur.pts.length - 1];
        const d = dir(cur.pts[cur.pts.length - 2], tail);
        let best: { i: number; rev: boolean; dot: number } | null = null;
        pool.forEach((r, i) => {
          if (Math.abs(r.width - cur.width) > 2.5) return;
          const a = r.pts[0];
          const z = r.pts[r.pts.length - 1];
          if (near(a, tail)) {
            const q = dir(a, r.pts[1]);
            const dot = d.e * q.e + d.n * q.n;
            if (dot > 0.9 && (!best || dot > best.dot)) best = { i, rev: false, dot };
          }
          if (near(z, tail)) {
            const q = dir(z, r.pts[r.pts.length - 2]);
            const dot = d.e * q.e + d.n * q.n;
            if (dot > 0.9 && (!best || dot > best.dot)) best = { i, rev: true, dot };
          }
        });
        const b = best as { i: number; rev: boolean; dot: number } | null;
        if (b) {
          const r = pool.splice(b.i, 1)[0];
          const q = b.rev ? r.pts.slice().reverse() : r.pts;
          cur.pts.push(...q.slice(1));
        }
        if (end) {
          cur.pts.reverse();
          if (b) [cur.left, cur.right] = [cur.left, cur.right];
        }
        if (!b) break;
      }
    }
    out.push(cur);
  }
  return out;
}

export function* streetSteps(o: StreetCtx): Generator<void, StreetPlan> {
  const out: StreetPlan = { boxes: [], hedges: [], cars: [], poles: [], wires: [], shrubs: [], marks: [], patches: [], trees: [] };
  const near = houseIndex(o.houses);
  const rd = (p: EN) => (o.field ? roadDist(o.field, p) : -9);
  yield* lotSteps(o, out, near, rd);
  yield;
  if (o.field) {
    poles(o, out, near, rd);
    marks(o, out);
  }
  return out;
}

function poles(o: StreetCtx, out: StreetPlan, near: (p: EN, r: number) => HouseLook[], rd: (p: EN) => number) {
  const f = o.field!;
  const R = o.radius - 6;
  const chains = chainRoads(f.roads.filter((r) => !o.foot?.has(r.pts))).filter((r) => r.width >= 2.8);
  // 長い道から先に決める
  const len = (r: RoadLine) => r.pts.slice(1).reduce((a, p, i) => a + Math.hypot(p.e - r.pts[i].e, p.n - r.pts[i].n), 0);
  chains.sort((a, b) => len(b) - len(a) || a.pts[0].e - b.pts[0].e);
  const spans: [Pole, Pole][] = [];
  for (const r of chains) {
    const seed = hashSeed(`${Math.round(r.pts[0].e)},${Math.round(r.pts[0].n)},${r.pts.length}`);
    const rnd = rng(seed);
    const total = len(r);
    if (total < 24) continue;
    const at = (s: number) => {
      let t = s;
      for (let i = 0; i + 1 < r.pts.length; i++) {
        const a = r.pts[i];
        const b = r.pts[i + 1];
        const l = Math.hypot(b.e - a.e, b.n - a.n);
        if (t <= l || i + 2 === r.pts.length) return { p: { e: a.e + ((b.e - a.e) * t) / l, n: a.n + ((b.n - a.n) * t) / l }, u: { e: (b.e - a.e) / l, n: (b.n - a.n) / l } };
        t -= l;
      }
      return null;
    };
    const tryAt = (s: number, side: number): Pole | null => {
      const q = at(s);
      if (!q) return null;
      const nrm = { e: -q.u.n * side, n: q.u.e * side };
      // 道の端を、中心線から探す
      let d = 0.5;
      while (d < 12 && rd({ e: q.p.e + nrm.e * d, n: q.p.n + nrm.n * d }) > 0.28) d += 0.1;
      if (d < 1 || d >= 12 || Math.abs(d - r.width / 2) > 1.4) return null;
      const p = { e: q.p.e + nrm.e * d, n: q.p.n + nrm.n * d };
      if (Math.hypot(p.e, p.n) > R || rd(p) < 0.05) return null;
      // 敷地の前には立てない（計画の家を隠さない）
      if (siteGap(o, p) < 9 || out.poles.some((x) => Math.hypot(x.p.e - p.e, x.p.n - p.n) < 15)) return null;
      if (near(p, 0.6).some((h) => ringSigned(p, h.ring) < 0.45)) return null;
      if (f.junctions.some((j) => Math.hypot(j.e - p.e, j.n - p.n) < r.width / 2 + 0.6)) return null;
      return { p, y: o.groundY(p.e, p.n), u: q.u, h: 9.6 + (seed % 3) * 0.7, transformer: rnd() < 0.34, side: { e: -nrm.e, n: -nrm.n } };
    };
    // 片側にそろえる: 多く立てられる側
    let best: Pole[] = [];
    for (const side of [1, -1]) {
      const got: Pole[] = [];
      let s = 5 + (seed % 7);
      while (s < total - 2) {
        let hit: Pole | null = null;
        for (const off of [0, 2, -2, 4, -4, 6]) {
          hit = tryAt(s + off, side);
          if (hit && !got.some((x) => Math.hypot(x.p.e - hit!.p.e, x.p.n - hit!.p.n) < 15)) break;
          hit = null;
        }
        if (hit) got.push(hit);
        s += 30;
      }
      if (got.length > best.length) best = got;
    }
    out.poles.push(...best);
    for (let i = 0; i + 1 < best.length; i++) if (Math.hypot(best[i].p.e - best[i + 1].p.e, best[i].p.n - best[i + 1].p.n) < 46) spans.push([best[i], best[i + 1]]);
  }
  // 交差する道の電柱どうしを 1 本つなぐ（道ごとに電線が切れないように）
  const linked = (p: Pole) => spans.filter((s) => s[0] === p || s[1] === p).length;
  for (const p of out.poles) {
    if (linked(p) > 1) continue;
    const q = out.poles
      .filter((x) => x !== p && !spans.some((s) => (s[0] === p && s[1] === x) || (s[1] === p && s[0] === x)) && Math.abs(x.u.e * p.u.e + x.u.n * p.u.n) < 0.8)
      .map((x) => ({ x, d: Math.hypot(x.p.e - p.p.e, x.p.n - p.p.n) }))
      .filter((x) => x.d < 34)
      .sort((a, b) => a.d - b.d)[0];
    if (!q) continue;
    // 建物の真上を通る線は引かない
    const n = 12;
    let clear = true;
    for (let i = 1; i < n && clear; i++) {
      const c = { e: p.p.e + ((q.x.p.e - p.p.e) * i) / n, n: p.p.n + ((q.x.p.n - p.p.n) * i) / n };
      if (near(c, 0.2).some((h) => ringSigned(c, h.ring) < 0)) clear = false;
    }
    if (clear) spans.push([p, q.x]);
  }
  for (const [a, b] of spans) {
    if (crossesSite(o, a.p, b.p, 1.2)) continue;
    const y = (p: Pole, d: number) => p.y + p.h - d;
    // 腕金の向きを b でそろえる（線がねじれないように）
    const flip = a.side.e * b.side.e + a.side.n * b.side.n < 0 ? -1 : 1;
    const wire = (off: number, d: number, sag: number, thick: boolean) =>
      out.wires.push({
        a: [a.p.e + a.side.e * off, y(a, d), a.p.n + a.side.n * off],
        b: [b.p.e + b.side.e * off * flip, y(b, d), b.p.n + b.side.n * off * flip],
        sag,
        thick,
      });
    for (const off of [-0.55, 0.15, 0.75]) wire(off, 0.35, 0.45, false);
    wire(0.2, 1.75, 0.55, false);
    wire(0.2, 2.0, 0.55, false);
    wire(0.22, 3.7, 0.7, true);
    if (!o.light) wire(0.24, 4.05, 0.75, true);
  }
  // 引き込み線: 電柱から近い家の軒へ
  if (!o.light)
    for (const p of out.poles) {
      const cand = near(p.p, 14)
        .filter((h) => h.cls === 'house')
        .map((h) => {
          let best = h.ring[0];
          let bd = Infinity;
          for (const v of h.ring) {
            const d = Math.hypot(v.e - p.p.e, v.n - p.p.n);
            if (d < bd) [bd, best] = [d, v];
          }
          return { h, v: best, d: bd };
        })
        .filter((x) => x.d > 2.5 && x.d < 16 && !crossesSite(o, p.p, x.v, 0.8))
        .sort((a, b) => a.d - b.d)
        .slice(0, 3);
      for (const c of cand) out.wires.push({ a: [p.p.e, p.y + p.h - 2.0, p.p.n], b: [c.v.e, Math.min(c.h.wallTopY - 0.35, p.y + p.h - 2.4), c.v.n], sag: 0.3, thick: false });
    }
}

/** 中央線（幅 11 m 以上で 2 車線取れる道だけ。細い道には引かない）と、広い道へ出る所の停止線 */
function marks(o: StreetCtx, out: StreetPlan) {
  const f = o.field!;
  const clear = (p: EN) => f.junctions.every((j) => Math.hypot(j.e - p.e, j.n - p.n) > 9) && Math.hypot(p.e, p.n) < o.radius - 4;
  for (const r of f.roads) {
    if (o.foot?.has(r.pts)) continue;
    const lane = r.width - r.walk * 2;
    if (r.width >= 11 && lane >= 6.5) {
      let carry = 0;
      for (let i = 0; i + 1 < r.pts.length; i++) {
        const a = r.pts[i];
        const b = r.pts[i + 1];
        const l = Math.hypot(b.e - a.e, b.n - a.n);
        const shift = (r.left - r.right) / 2;
        const nrm = { e: (-(b.n - a.n) / l) * shift, n: ((b.e - a.e) / l) * shift };
        for (let s = carry; s < l; s += 10) {
          const s1 = Math.min(l, s + 5);
          const p = { e: a.e + ((b.e - a.e) * s) / l + nrm.e, n: a.n + ((b.n - a.n) * s) / l + nrm.n };
          const q = { e: a.e + ((b.e - a.e) * s1) / l + nrm.e, n: a.n + ((b.n - a.n) * s1) / l + nrm.n };
          if (s1 - s > 1 && clear(p) && clear(q)) out.marks.push({ a: p, b: q, w: 0.15 });
        }
        carry = (((carry - l) % 10) + 10) % 10;
      }
    }
    // 停止線: 自分より広い道へ出る端
    for (const end of [0, 1]) {
      const pts = end ? r.pts.slice().reverse() : r.pts;
      const j = pts[0];
      if (r.width > 9 || r.width < 3.6 || Math.hypot(j.e, j.n) > o.radius - 14) continue;
      const others = f.roads.filter((x) => x !== r && !o.foot?.has(x.pts) && [x.pts[0], x.pts[x.pts.length - 1]].some((q) => Math.hypot(q.e - j.e, q.n - j.n) < 0.8));
      const wide = Math.max(0, ...others.map((x) => x.width));
      if (others.length < 2 || wide < r.width + 1.5) continue;
      const l = Math.hypot(pts[1].e - j.e, pts[1].n - j.n);
      if (l < wide / 2 + 6) continue;
      const u = { e: (pts[1].e - j.e) / l, n: (pts[1].n - j.n) / l };
      const s = wide / 2 + 2.2;
      const nrm = { e: -u.n, n: u.e };
      const c = { e: j.e + u.e * s, n: j.n + u.n * s };
      // 左側通行: 交差点へ向かう車の左半分（交差点から見て右側 = u の右）… 進む向きは −u、その左は (u.n, −u.e)
      const w = (end ? r.left : r.right) - 0.55;
      if (w > 1) out.marks.push({ a: { e: c.e + nrm.e * -0.1, n: c.n + nrm.n * -0.1 }, b: { e: c.e - nrm.e * w, n: c.n - nrm.n * w }, w: 0.42 });
    }
  }
}

/** 車・カーポートの置き場所の点検用: 長方形の中に点が入るか */
export function inRect(r: Rect, p: EN, pad = 0): boolean {
  const q = toRect(r, p);
  return Math.abs(q.s) <= r.long / 2 + pad && Math.abs(q.t) <= r.short / 2 + pad;
}
