/**
 * 家のまわりと道の物の割り付け（three に依らない純粋な関数）: 塀・フェンス・生垣・門柱・駐車場・カーポート・電柱と電線・道の白線。
 * すべて推測（日本の住宅地の決まり: 塀は敷地の境、駐車場と門柱は道路側、電柱は道の片側に約 30 m 間隔）。
 * 道の位置・幅は実測（国土地理院）。敷地と計画の家の中・真上には何も置かない
 */
import { area2, boundRect, clamp, hashSeed, rectPoint, ringSigned, rng, toRect } from './geom';
import type { Box, HouseLook } from './house';
import { shade } from './house';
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
}

export interface StreetCtx {
  field: RoadField | null;
  houses: HouseLook[];
  groundY: (e: number, n: number) => number;
  site: EN[] | null;
  house: EN[] | null;
  radius: number;
  light?: boolean;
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

export function planStreet(o: StreetCtx): StreetPlan {
  const out: StreetPlan = { boxes: [], hedges: [], cars: [], poles: [], wires: [], shrubs: [], marks: [] };
  const near = houseIndex(o.houses);
  const rd = (p: EN) => (o.field ? roadDist(o.field, p) : -9);
  if (!o.light || o.houses.length) lots(o, out, near, rd);
  if (o.field) {
    poles(o, out, near, rd);
    marks(o, out);
  }
  return out;
}

const BLOCK = ['#b8b5ad', '#aeaaa1', '#c2beb4', '#a5a199'];

function lots(o: StreetCtx, out: StreetPlan, near: (p: EN, r: number) => HouseLook[], rd: (p: EN) => number) {
  const list = o.houses
    .filter((h) => h.cls === 'house' && !h.skip && Math.abs(area2(h.ring)) / 2 >= 30)
    .map((h) => ({ h, r: boundRect(h.ring) }))
    .filter((x) => Math.hypot(x.r.c.e, x.r.c.n) < (o.light ? 70 : Math.min(130, o.radius - 12)));
  const rank = new Map(list.map((x) => [x.h.id, x.h.seed] as const));
  for (const { h, r } of list) {
    const rnd = rng(h.seed ^ 0x9e37);
    const hl = r.long / 2;
    const hs = r.short / 2;
    /** 4 辺の外に何があるか: 道・隣の建物・空き地 */
    const probe = (side: number) => {
      const along = side < 2 ? hl : hs;
      const face = side < 2 ? hs : hl;
      const sg = side % 2 ? -1 : 1;
      const P = (k: number, d: number) => (side < 2 ? rectPoint(r, k * along, sg * (face + d)) : rectPoint(r, sg * (face + d), k * along));
      const hits: { d: number; t: 'road' | 'house' | 'open'; other?: HouseLook }[] = [];
      for (const k of [-0.6, 0, 0.6]) {
        let hit: { d: number; t: 'road' | 'house' | 'open'; other?: HouseLook } = { d: 7, t: 'open' };
        for (let d = 0.15; d < 7; d += 0.25) {
          const q = P(k, d);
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
      if (roads.length >= 2) return { t: 'road' as const, d: Math.min(...roads.map((x) => x.d)), P, along, side };
      const hs2 = hits.filter((x) => x.t === 'house');
      if (hs2.length) return { t: 'house' as const, d: Math.min(...hs2.map((x) => x.d)), P, along, side, other: hs2[0].other };
      return { t: 'open' as const, d: 7, P, along, side };
    };
    const sides = [0, 1, 2, 3].map(probe);
    /** 塀を置く線（家の面からの距離） */
    const ext = sides.map((s) => (s.t === 'road' ? Math.max(0, s.d - 0.12) : s.t === 'house' ? s.d / 2 : 2.4));
    const ok = (p: EN, self = 0.25) => rd(p) < -0.06 && siteGap(o, p) > 0.35 && near(p, 0.4).every((x) => ringSigned(p, x.ring) > self);
    /** 線に沿って、置ける所だけ塀・生垣を置く */
    const run = (a: EN, b: EN, kind: 'block' | 'low' | 'mesh' | 'hedge' | 'panel', height: number, gaps: [EN, number][]) => {
      const L = Math.hypot(b.e - a.e, b.n - a.n);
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
          const g0 = o.groundY(p0.e, p0.n);
          const g1 = o.groundY(p1.e, p1.n);
          const lo = Math.min(g0, g1);
          const hi = Math.max(g0, g1);
          if (kind === 'hedge') {
            out.hedges.push({ a: p0, b: p1, y0: g0, y1: g1, h: height, w: 0.55 });
            continue;
          }
          const col = BLOCK[h.seed % BLOCK.length];
          const base = kind === 'low' || kind === 'panel' || kind === 'mesh' ? 0.42 : height;
          const face = kind === 'panel' ? shade(h.wall, 0.97) : col;
          out.boxes.push({ c, y: lo - 0.15, u, lx: len + (i < parts - 1 ? 0.01 : 0), ly: hi - lo + (kind === 'panel' ? height : base) + 0.15, lz: 0.12, color: face, prov: 'assumed', part: 'fence' });
          if (kind === 'block' || kind === 'panel') out.boxes.push({ c, y: hi + (kind === 'panel' ? height : base), u, lx: len, ly: 0.05, lz: 0.16, color: shade(face, 1.06), prov: 'assumed', part: 'fence' });
          if (kind === 'mesh') {
            const y = hi + base;
            const c2 = h.seed % 3 ? '#c9cac7' : '#5d5049';
            for (const q of [0.12, height - base - 0.03]) out.boxes.push({ c, y: y + q, u, lx: len, ly: 0.03, lz: 0.03, color: c2, prov: 'assumed', part: 'fence' });
            const n = Math.max(1, Math.round(len / (Math.hypot(c.e, c.n) < 60 ? 0.15 : 0.4)));
            const posts = Math.max(1, Math.round(len / 1.2));
            for (let k = 0; k <= n; k += o.light ? 3 : 1) {
              const t = (k / n - 0.5) * len;
              out.boxes.push({ c: { e: c.e + u.e * t, n: c.n + u.n * t }, y: y, u, lx: k % Math.max(1, Math.round(n / posts)) === 0 ? 0.045 : 0.014, ly: height - base, lz: k % Math.max(1, Math.round(n / posts)) === 0 ? 0.045 : 0.014, color: c2, prov: 'assumed', part: 'fence' });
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
    const old = h.roofStyle === 0;

    // 隣との境: ブロック塀かフェンス（2 軒のうち番号の若い方が 1 本だけ建てる）
    for (const s of sides) {
      if (s.t !== 'house' || s.d < 0.9 || !s.other) continue;
      const mine = rank.get(s.other.id);
      if (mine != null && (mine < h.seed || (mine === h.seed && s.other.id < h.id))) continue;
      const d = ext[s.side];
      const [e0, e1] = s.side < 2 ? [ext[3], ext[2]] : [ext[1], ext[0]];
      const k0 = -1 - Math.min(e0, 3.2) / s.along;
      const k1 = 1 + Math.min(e1, 3.2) / s.along;
      const q = rnd();
      run(s.P(k0, d), s.P(k1, d), q < (old ? 0.7 : 0.35) ? 'block' : 'mesh', q < (old ? 0.7 : 0.35) ? 1.2 : 1.1, []);
    }

    // 道路側
    const roads = sides.filter((s) => s.t === 'road').sort((a, b) => (h.door ? doorGap(a, h.door.p) - doorGap(b, h.door.p) : a.d - b.d));
    function doorGap(s: { P: (k: number, d: number) => EN }, p: EN) {
      const m = s.P(0, 0);
      return Math.hypot(m.e - p.e, m.n - p.n);
    }
    roads.forEach((s, idx) => {
      const d = ext[s.side];
      if (d < 0.35) return;
      const [e0, e1] = s.side < 2 ? [ext[3], ext[2]] : [ext[1], ext[0]];
      const [t0, t1] = s.side < 2 ? [sides[3].t, sides[2].t] : [sides[1].t, sides[0].t];
      const k0 = -1 - (t0 === 'road' ? Math.max(0, e0 - 0.1) : Math.min(e0, 3)) / s.along;
      const k1 = 1 + (t1 === 'road' ? Math.max(0, e1 - 0.1) : Math.min(e1, 3)) / s.along;
      const A = s.P(k0, d);
      const B = s.P(k1, d);
      const gaps: [EN, number][] = [];
      const outDir = (() => {
        const p = s.P(0, 0);
        const q = s.P(0, 1);
        return { e: q.e - p.e, n: q.n - p.n };
      })();
      const uu = { e: -outDir.n, n: outDir.e };
      /** この間口に沿った位置（m） */
      const alongOf = (p: EN) => (p.e - s.P(0, 0).e) * uu.e + (p.n - s.P(0, 0).n) * uu.n;
      const L0 = Math.min(alongOf(A), alongOf(B));
      const L1 = Math.max(alongOf(A), alongOf(B));
      const pt = (al: number, dd: number): EN => {
        const c = s.P(0, dd);
        return { e: c.e + uu.e * al, n: c.n + uu.n * al };
      };
      if (idx === 0) {
        const doorAl = h.door ? clamp(alongOf(h.door.p), L0 + 0.8, L1 - 0.8) : (L0 + L1) / 2;
        // 門柱と玄関までの石敷き
        if (d > 1.1) {
          gaps.push([pt(doorAl, d), 1.5]);
          const gp = pt(doorAl + (doorAl > (L0 + L1) / 2 ? -1.0 : 1.0), d - 0.25);
          if (ok(gp, 0.3)) {
            const y = o.groundY(gp.e, gp.n);
            const gc = old ? '#b7b2a7' : rnd() < 0.5 ? '#e2ded5' : '#8b8984';
            out.boxes.push({ c: gp, y: y - 0.1, u: uu, lx: old ? 0.36 : 0.6, ly: 1.5, lz: old ? 0.36 : 0.18, color: gc, prov: 'assumed', part: 'gate' });
            const q = { e: gp.e + outDir.e * (old ? 0.19 : 0.1), n: gp.n + outDir.n * (old ? 0.19 : 0.1) };
            out.boxes.push({ c: q, y: y + 0.88, u: uu, lx: 0.34, ly: 0.14, lz: 0.03, color: '#4a4b4d', prov: 'assumed', part: 'gate' });
          }
        }
        // 駐車場: 道路側の空きか、家の脇の空きに 1〜2 台
        const spots: { al: number; back: number }[] = [];
        if (d >= 4.6) {
          const w = L1 - L0;
          const n = w > 9 ? 2 : 1;
          const left = doorAl > (L0 + L1) / 2;
          for (let i = 0; i < n; i++) spots.push({ al: left ? L0 + 1.6 + i * 2.6 : L1 - 1.6 - i * 2.6, back: d - 0.35 });
        } else {
          for (const [e, sg, t] of [[e0, -1, t0], [e1, 1, t1]] as [number, number, string][]) if (t !== 'road' && e >= 2.55) spots.push({ al: sg * (alongOf(s.P(1, 0)) > 0 ? 1 : -1) * (s.along + Math.min(e, 3) / 2 + 0.1), back: d - 0.35 });
        }
        spots.slice(0, 2).forEach((sp) => {
          const front = pt(sp.al, sp.back);
          const c = { e: front.e - outDir.e * 2.45, n: front.n - outDir.n * 2.45 };
          // 4 隅と中心が、建物・道・敷地に掛からない所だけ
          const corners = [[-1.2, 0], [1.2, 0], [-1.2, -4.9], [1.2, -4.9], [0, -2.4]].map(([a, b]) => ({ e: front.e + uu.e * a + outDir.e * b, n: front.n + uu.n * a + outDir.n * b }));
          if (!corners.every((q) => siteGap(o, q) > 0.6 && rd(q) < 0.05 && near(q, 0.3).every((x) => ringSigned(q, x.ring) > 0.05))) return;
          const ys = corners.map((q) => o.groundY(q.e, q.n));
          if (Math.max(...ys) - Math.min(...ys) > 0.5) return;
          const y = ys[4];
          gaps.push([front, 2.7]);
          out.boxes.push({ c, y: Math.min(...ys) - 0.12, u: uu, lx: 2.6, ly: Math.max(...ys) - Math.min(...ys) + 0.15, lz: 5.0, color: rnd() < 0.7 ? '#bdbab2' : '#a9a69e', prov: 'assumed', part: 'pad' });
          if (rnd() < 0.62) out.cars.push({ c, y: Math.max(...ys) + 0.03, dir: rnd() < 0.3 ? outDir : { e: -outDir.e, n: -outDir.n }, tone: Math.floor(rnd() * 6) });
          if (rnd() < 0.42) carport(out, c, y, uu, outDir, rnd);
        });
      }
      const q = rnd();
      const kind = old ? (q < 0.6 ? 'block' : q < 0.86 ? 'hedge' : 'mesh') : q < 0.26 ? null : q < 0.46 ? 'low' : q < 0.66 ? 'mesh' : q < 0.82 ? 'panel' : 'hedge';
      if (kind) run(A, B, kind as 'block', kind === 'block' ? 1.35 : kind === 'low' ? 0.42 : kind === 'panel' ? 1.05 : kind === 'hedge' ? 1.25 : 1.1, gaps);
      // 塀の内側の植え込み
      if (d > 1.3) {
        const n = Math.floor((L1 - L0) / 1.7);
        for (let i = 0; i < n; i++) {
          if (rnd() < 0.45) continue;
          const p = pt(L0 + ((i + 0.5) / n) * (L1 - L0) + (rnd() - 0.5) * 0.5, d - 0.6);
          if (gaps.some(([g, w]) => Math.abs((p.e - g.e) * uu.e + (p.n - g.n) * uu.n) < w / 2 + 0.3) || !ok(p, 0.5)) continue;
          out.shrubs.push({ ...p, y: o.groundY(p.e, p.n), r: 0.22 + rnd() * 0.24 });
        }
      }
    });
  }
}

/** カーポート: 片持ちの柱 2 本・梁・薄い屋根 */
function carport(out: StreetPlan, c: EN, y: number, u: EN, outDir: EN, rnd: () => number) {
  const col = rnd() < 0.6 ? '#c4c5c3' : '#55504b';
  const sg = rnd() < 0.5 ? 1 : -1;
  const at = (a: number, b: number): EN => ({ e: c.e + u.e * a + outDir.e * b, n: c.n + u.n * a + outDir.n * b });
  for (const b of [-1.5, 1.5]) {
    out.boxes.push({ c: at(sg * 1.25, b), y: y - 0.1, u, lx: 0.12, ly: 2.35, lz: 0.14, color: col, prov: 'assumed', part: 'carport' });
    out.boxes.push({ c: at(0, b), y: y + 2.22, u, lx: 2.6, ly: 0.09, lz: 0.08, color: col, prov: 'assumed', part: 'carport' });
  }
  out.boxes.push({ c: at(0, 0), y: y + 2.31, u, lx: 2.75, ly: 0.05, lz: 5.0, color: '#8f979c', prov: 'assumed', part: 'carport' });
  for (const e of [-1, 1]) out.boxes.push({ c: at(e * 1.36, 0), y: y + 2.27, u, lx: 0.06, ly: 0.13, lz: 5.04, color: col, prov: 'assumed', part: 'carport' });
}

function poles(o: StreetCtx, out: StreetPlan, near: (p: EN, r: number) => HouseLook[], rd: (p: EN) => number) {
  const f = o.field!;
  const R = o.radius - 6;
  const chains = chainRoads(f.roads).filter((r) => r.width >= 2.8);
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
      const others = f.roads.filter((x) => x !== r && [x.pts[0], x.pts[x.pts.length - 1]].some((q) => Math.hypot(q.e - j.e, q.n - j.n) < 0.8));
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
