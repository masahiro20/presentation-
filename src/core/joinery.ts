/**
 * 造作（カウンター・棚・壁面収納・テレビボード・ニッチ・キッチンの腰壁）を、寸法から板の一覧にする。
 * 3D（scene/furniture.ts）・寸法の表示・ぶつかりの点検・テストは、すべてここの joineryParts を使う（別に形を持たない）。
 *
 * 局所の座標（mm）: u = 壁に沿う向き（中心が 0。部屋側から見て右が +…家具の Frame と同じ向き）、v = 壁の面からの距離（部屋側が +）、y = 床からの高さ
 */
import type { BuildingModel, Floor, FurnitureItem, JoineryFinish, JoineryFront, JoineryKind, JoinerySpec, Niche, Opening, Vec2, Wall } from './types';
import { pointInPolygon } from './geometry';
import { roomFloorOffsetMm } from './types';

export const JOINERY_KINDS: [JoineryKind, string][] = [
  ['counter', 'カウンター'],
  ['shelf', '棚'],
  ['storage', '壁面収納'],
  ['tvboard', 'テレビボード'],
  ['niche', 'ニッチ'],
  ['kitchenWall', 'キッチンの腰壁'],
];
export const joineryLabel = (k: JoineryKind) => JOINERY_KINDS.find((x) => x[0] === k)![1];

const BASE: Omit<JoinerySpec, 'kind' | 'w' | 'd' | 'h'> = {
  base: 0, t: 20, tiers: 0, cols: 1, leaf: 1, rows: [], skirt: 0, skirtIn: 50, topFill: 0, gap: 3, fillL: 0, fillR: 0,
  topT: 0, overF: 0, overS: 0, legs: 'none', back: false, body: 'wood', face: 'paint', top: 'wood', pull: 'none', from: 'person', known: [],
};
const START: Record<JoineryKind, Partial<JoinerySpec> & { w: number; d: number; h: number }> = {
  counter: { w: 1800, d: 450, h: 30, base: 690, topT: 30, legs: 'bracket' },
  shelf: { w: 1200, d: 250, h: 800, base: 1000, t: 30, tiers: 3 },
  storage: { w: 2400, d: 450, h: 2400, tiers: 5, cols: 4, rows: [{ h: 0, front: 'door' }], skirt: 60, skirtIn: 40, back: true, body: 'paint' },
  tvboard: { w: 2400, d: 420, h: 350, base: 250, cols: 3, rows: [{ h: 0, front: 'drawer' }], topT: 20, back: true, tv: 65 },
  niche: { w: 600, d: 90, h: 300, base: 1100, t: 15 },
  kitchenWall: { w: 2400, d: 120, h: 1100, topT: 30, overF: 10, overS: 0, body: 'paint' },
};
/** その種類の、はじめの寸法（全部「推定」） */
export const joineryDefault = (kind: JoineryKind): JoinerySpec => structuredClone({ ...BASE, ...START[kind], kind });

const r2 = (n: number) => Math.round(n * 100) / 100;
const r05 = (n: number) => Math.round(n * 2) / 2;
const lim = (n: unknown, lo: number, hi: number, or: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, r05(n))) : or);

/** 成り立つ寸法に直す（読み込んだ型・手で入れた数字の両方に通す） */
export function normalizeJoinery(s: JoinerySpec): JoinerySpec {
  const o = { ...joineryDefault(s.kind), ...s };
  o.w = lim(o.w, 100, 12000, 1800);
  o.d = lim(o.d, 10, 2000, 450);
  o.h = lim(o.h, 6, 6000, 800);
  o.base = lim(o.base, 0, 5000, 0);
  o.t = lim(o.t, 3, 150, 20);
  for (const k of ['skirt', 'skirtIn', 'topFill', 'gap', 'fillL', 'fillR', 'topT', 'overF', 'overS'] as const) o[k] = lim(o[k], 0, 1000, 0);
  o.tiers = Math.round(lim(o.tiers, 0, 20, 0));
  // 天板だけのカウンター（持ち送り・支えなし）は、高さ = 天板の厚み
  if (o.kind === 'counter') {
    if (!o.topT) o.topT = 30;
    const top = o.base + o.h;
    if (o.legs === 'panel' || o.legs === 'waterfall') [o.base, o.h] = [0, top];
    else [o.base, o.h] = [Math.max(0, top - o.topT), o.topT];
  }
  if (o.kind === 'kitchenWall') o.base = 0;
  if (o.kind === 'tvboard' || o.kind === 'storage') if (o.base > 0) o.skirt = 0;
  return o;
}

export type JoineryRole = 'top' | 'side' | 'divider' | 'shelf' | 'bottom' | 'back' | 'door' | 'drawer' | 'skirt' | 'filler' | 'topFill' | 'bracket' | 'pull' | 'frame' | 'wall';
/** 板 1 枚（mm） */
export interface JoineryPart {
  role: JoineryRole;
  finish: JoineryFinish | 'shadow';
  u0: number; u1: number;
  v0: number; v1: number;
  y0: number; y1: number;
}

/** 合計 total を、指定の幅で割る。等分の数なら等しく、幅の並びなら最後の 1 つで合わせる */
export function splitLengths(total: number, by: number | number[]): number[] {
  if (typeof by === 'number') {
    const n = Math.max(1, Math.min(30, Math.round(by)));
    return Array.from({ length: n }, () => total / n);
  }
  const out: number[] = [];
  let rest = total;
  for (const [i, w] of by.entries()) {
    if (rest <= 1) break;
    const x = i === by.length - 1 || w <= 0 ? rest : Math.min(w, rest);
    out.push(x);
    rest -= x;
  }
  if (rest > 1 && out.length) out[out.length - 1] += rest;
  return out.length ? out : [total];
}

/** 扉・引出しの厚み */
export const FACE_T = 20;

/** 板の一覧。外形（すべての板の端から端まで）は、総幅 w ＋ 天板の左右の出・総奥行 d ＋ 天板の前の出・高さ h に一致する */
export function joineryParts(raw: JoinerySpec): JoineryPart[] {
  const s = normalizeJoinery(raw);
  const out: JoineryPart[] = [];
  const add = (role: JoineryRole, finish: JoineryPart['finish'], u0: number, u1: number, v0: number, v1: number, y0: number, y1: number) => {
    if (u1 - u0 > 0.4 && v1 - v0 > 0.4 && y1 - y0 > 0.4) out.push({ role, finish, u0, u1, v0, v1, y0, y1 });
  };
  const L = -s.w / 2;
  const R = s.w / 2;
  const y0 = s.base;
  const yTop = s.base + s.h;
  switch (s.kind) {
    case 'counter': {
      add('top', s.top, L - s.overS, R + s.overS, 0, s.d + s.overF, yTop - s.topT, yTop);
      const under = yTop - s.topT;
      if (s.legs === 'waterfall') for (const [a, b] of [[L, L + s.topT], [R - s.topT, R]]) add('side', s.top, a, b, 0, s.d, 0, under);
      if (s.legs === 'panel') for (const [a, b] of [[L, L + s.t], [R - s.t, R]]) add('side', s.body, a, b, 0, s.d, 0, under);
      if (s.legs === 'bracket') {
        const n = Math.max(2, Math.round(s.w / 1200) + 1);
        for (let k = 0; k < n; k++) {
          const c = L + 60 + ((s.w - 120) * k) / (n - 1);
          add('bracket', 'metal', c - 3, c + 3, 0, s.d * 0.7, under - 40, under);
        }
      }
      return out;
    }
    case 'shelf': {
      const ends = s.legs === 'panel';
      const a = ends ? L + s.t : L;
      const b = ends ? R - s.t : R;
      if (ends) for (const [p, q] of [[L, a], [b, R]]) add('side', s.body, p, q, 0, s.d, y0, yTop);
      if (s.back) add('back', s.body, a, b, 0, 4, y0, yTop);
      const bays = splitLengths(b - a, s.cols);
      if (ends) {
        let u = a;
        for (const w of bays.slice(0, -1)) {
          u += w;
          add('divider', s.body, u - s.t / 2, u + s.t / 2, s.back ? 4 : 0, s.d, y0, yTop);
        }
      }
      const d1 = Math.min(s.d, s.shelfD ?? s.d);
      for (const y of shelfTops(s, s.h)) {
        let u = a;
        for (const [i, w] of (ends ? bays : [b - a]).entries()) {
          const p = u + (ends && i > 0 ? s.t / 2 : 0);
          const q = u + w - (ends && i < bays.length - 1 ? s.t / 2 : 0);
          add('shelf', s.body, p, q, s.back ? 4 : 0, d1, y0 + y - s.t, y0 + y);
          u += w;
        }
      }
      return out;
    }
    case 'storage':
    case 'tvboard': {
      const a = L + s.fillL;
      const b = R - s.fillR;
      const yb = y0 + s.skirt;
      const yt = yTop - s.topFill - s.topT;
      const faces = s.rows.some((r) => r.front !== 'open');
      const inner = s.d - (faces ? FACE_T : 0);
      if (s.topT) add('top', s.top, L - s.overS, R + s.overS, 0, s.d + s.overF, yt, yt + s.topT);
      if (s.skirt) add('skirt', s.face, a, b, Math.max(0, s.d - s.skirtIn - s.t), Math.max(s.t, s.d - s.skirtIn), y0, yb);
      if (s.topFill) add('topFill', s.face, a, b, Math.max(0, inner - s.t), inner, yTop - s.topFill, yTop);
      if (s.fillL) add('filler', s.face, L, a, Math.max(0, inner - s.t), inner, y0, yTop - s.topT);
      if (s.fillR) add('filler', s.face, b, R, Math.max(0, inner - s.t), inner, y0, yTop - s.topT);
      add('side', s.body, a, a + s.t, 0, inner, yb, yt);
      add('side', s.body, b - s.t, b, 0, inner, yb, yt);
      add('bottom', s.body, a + s.t, b - s.t, 0, inner, yb, yb + s.t);
      add('shelf', s.body, a + s.t, b - s.t, 0, inner, yt - s.t, yt);
      if (s.back) add('back', s.body, a + s.t, b - s.t, 0, 4, yb + s.t, yt - s.t);
      const bays = splitLengths(b - a, s.cols);
      const rows = rowSpans(s, yt - yb);
      let u = a;
      for (const [i, w] of bays.entries()) {
        const first = i === 0;
        const last = i === bays.length - 1;
        if (!last) add('divider', s.body, u + w - s.t / 2, u + w + s.t / 2, s.back ? 4 : 0, inner, yb + s.t, yt - s.t);
        const p = u + (first ? s.t : s.t / 2);
        const q = u + w - (last ? s.t : s.t / 2);
        for (const y of shelfTops(s, yt - yb, s.skirt)) {
          if (y - s.t < s.t + 20 || y > yt - yb - s.t - 20) continue;
          add('shelf', s.body, p, q, s.back ? 4 : 0, Math.min(inner - 5, s.shelfD ?? inner), yb + y - s.t, yb + y);
        }
        for (const r of rows) {
          if (r.front === 'open') continue;
          const n = r.front === 'drawer' ? 1 : s.leaf;
          for (let k = 0; k < n; k++) {
            const g = s.gap / 2;
            const l0 = u + (w / n) * k + (first && k === 0 ? 0 : g);
            const l1 = u + (w / n) * (k + 1) - (last && k === n - 1 ? 0 : g);
            const [f0, f1] = [yb + r.y0 + (r.y0 > 0 ? g : 0), yb + r.y1 - (r.y1 < yt - yb - 0.5 ? g : 0)];
            add(r.front, s.face, l0, l1, inner, s.d, f0, f1);
            if (s.pull === 'bar') {
              // 取っ手は扉の外へ出るが、外形の寸法には数えない
              if (r.front === 'drawer') add('pull', 'metal', (l0 + l1) / 2 - 80, (l0 + l1) / 2 + 80, s.d + 18, s.d + 28, f1 - 45, f1 - 35);
              else {
                const right = n === 2 ? k === 0 : i % 2 === 0;
                const c = right ? l1 - 40 : l0 + 40;
                const m = Math.min(f1 - 100, Math.max(f0 + 100, 1000));
                add('pull', 'metal', c - 5, c + 5, s.d + 18, s.d + 28, m - 80, m + 80);
              }
            }
          }
        }
        u += w;
      }
      return out;
    }
    case 'niche': {
      // くぼみの内側に張る枠（板厚 t）。v は壁の面から奥へ −d
      add('frame', s.body, L, L + s.t, -s.d, 0, y0, yTop);
      add('frame', s.body, R - s.t, R, -s.d, 0, y0, yTop);
      add('frame', s.body, L + s.t, R - s.t, -s.d, 0, y0, y0 + s.t);
      add('frame', s.body, L + s.t, R - s.t, -s.d, 0, yTop - s.t, yTop);
      for (const y of shelfTops(s, s.h)) if (y > s.t * 2 && y < s.h - s.t) add('shelf', s.body, L + s.t, R - s.t, -s.d, 0, y0 + y - s.t, y0 + y);
      return out;
    }
    case 'kitchenWall':
      add('wall', s.body, L, R, 0, s.d, 0, yTop - s.topT);
      if (s.topT) add('top', s.top, L - s.overS, R + s.overS, -s.overF, s.d + s.overF, yTop - s.topT, yTop);
      return out;
  }
}

/** 棚板の上端（下端からの高さ）。指定があればそのまま、無ければ等しい間隔 */
function shelfTops(s: JoinerySpec, H: number, lift = 0): number[] {
  if (s.shelfAt?.length) return s.shelfAt.map((y) => y - lift);
  const n = s.tiers;
  if (!n) return [];
  if (s.kind === 'shelf' && s.legs !== 'panel') return n === 1 ? [H] : Array.from({ length: n }, (_, k) => s.t + ((H - s.t) * k) / (n - 1));
  return Array.from({ length: n }, (_, k) => (H * (k + 1)) / (n + 1) + s.t / 2);
}
/** 扉の段（本体の下端からの範囲） */
function rowSpans(s: JoinerySpec, H: number): { y0: number; y1: number; front: JoineryFront }[] {
  if (!s.rows.length) return [];
  const hs = splitLengths(H, s.rows.map((r) => r.h));
  let y = 0;
  return hs.map((h, i) => ({ y0: y, y1: (y += h), front: s.rows[i].front }));
}

export interface JoineryBox { u0: number; u1: number; v0: number; v1: number; y0: number; y1: number }
/** 板の端から端まで（取っ手は数えない） */
export function joineryBounds(parts: JoineryPart[]): JoineryBox {
  const b = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const p of parts) {
    if (p.role === 'pull') continue;
    b.u0 = Math.min(b.u0, p.u0); b.u1 = Math.max(b.u1, p.u1);
    b.v0 = Math.min(b.v0, p.v0); b.v1 = Math.max(b.v1, p.v1);
    b.y0 = Math.min(b.y0, p.y0); b.y1 = Math.max(b.y1, p.y1);
  }
  return b;
}

/** 今ある造作（図面から読んだカウンター・棚・収納など）を、寸法で直せる造作にする。図面にある幅・奥行だけを「根拠あり」にする */
export function joineryFrom(it: FurnitureItem, dims: { w: number; d: number }): JoinerySpec | null {
  const map: Partial<Record<string, JoineryKind>> = { counter: 'counter', openShelf: 'shelf', shelves: 'storage', wallShelf: 'storage', tallStorage: 'storage', lowShelf: 'storage', floatTv: 'tvboard' };
  const kind = it.kind === 'tv' ? 'tvboard' : it.kind === 'builtin' ? map[it.variant ?? 'wallShelf'] : undefined;
  if (!kind) return null;
  const s = joineryDefault(kind);
  const drawn = !/^(u|jn)/.test(it.id) && (it.w != null || it.d != null);
  Object.assign(s, { w: dims.w * 1000, d: dims.d * 1000, from: drawn ? 'plan' : 'person', known: [...(it.w != null ? ['w'] : []), ...(it.d != null ? ['d'] : [])] });
  if (it.h) [s.h, s.known] = [it.h * 1000 - s.base, [...s.known, 'h']];
  if (it.tiers) [s.tiers, s.known] = [it.tiers, [...s.known, 'tiers']];
  if (it.variant === 'shelves' || it.variant === 'wallShelf' || it.variant === 'lowShelf') {
    s.rows = [];
    s.skirt = 0;
    s.body = 'wood';
    s.cols = Math.max(1, Math.round(s.w / 900));
    if (!it.h) s.h = it.variant === 'lowShelf' ? 900 : 2100;
  }
  return normalizeJoinery(s);
}

// ---- 建物の中での位置 ----

const axes = (rot: number) => {
  const r = (rot * Math.PI) / 180;
  return { u: { x: Math.cos(r), y: Math.sin(r) }, v: { x: -Math.sin(r), y: Math.cos(r) } };
};
type Placed = Pick<FurnitureItem, 'x' | 'y' | 'rot'>;
const world = (it: Placed, u: number, v: number): Vec2 => {
  const a = axes(it.rot);
  return { x: it.x + a.u.x * u + a.v.x * v, y: it.y + a.u.y * u + a.v.y * v };
};
const local = (it: Placed, p: Vec2) => {
  const a = axes(it.rot);
  const [dx, dy] = [p.x - it.x, p.y - it.y];
  return { u: dx * a.u.x + dy * a.u.y, v: dx * a.v.x + dy * a.v.y };
};

/**
 * 壁に背を付ける。最も近い壁の面に、向きも壁に合わせる（角度は丸めない。斜めの壁で端がずれないように）。
 * 左右の端が、直角に当たる壁の面から 60mm 以内なら、そこにもぴったり付ける
 */
export function snapJoinery(f: Floor, it: Placed & { joinery?: JoinerySpec }, p: Vec2, maxD = 2500): { x: number; y: number; rot: number } | null {
  let best: { d: number; w: Wall; n: Vec2; q: Vec2 } | null = null;
  for (const w of f.walls) {
    const Ln = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (Ln < 1) continue;
    const u = { x: (w.b.x - w.a.x) / Ln, y: (w.b.y - w.a.y) / Ln };
    const t = Math.max(0, Math.min(Ln, (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y));
    const q = { x: w.a.x + u.x * t, y: w.a.y + u.y * t };
    const d = Math.hypot(p.x - q.x, p.y - q.y) - w.thickness / 2;
    if (d > maxD || (best && d >= best.d)) continue;
    const sg = (p.x - w.a.x) * -u.y + (p.y - w.a.y) * u.x < 0 ? -1 : 1;
    best = { d, w, n: { x: -u.y * sg, y: u.x * sg }, q };
  }
  if (!best) return null;
  const { n, q, w } = best;
  const pos = { x: r2(q.x + (n.x * w.thickness) / 2), y: r2(q.y + (n.y * w.thickness) / 2), rot: (Math.atan2(-n.x, n.y) * 180) / Math.PI };
  if (it.joinery) {
    const half = it.joinery.w / 2;
    let shift = 0;
    let near = 60;
    for (const c of f.walls) {
      if (c === w) continue;
      const a = local(pos, c.a);
      const b = local(pos, c.b);
      if (Math.abs(a.u - b.u) > 20 || Math.max(a.v, b.v) < 30 || Math.min(a.v, b.v) > it.joinery.d) continue;
      for (const sg of [-1, 1]) {
        const gap = (a.u - sg * (c.thickness / 2)) - sg * half;
        if (Math.abs(gap) < near) [near, shift] = [Math.abs(gap), gap];
      }
    }
    const s = world(pos, shift, 0);
    return { ...s, rot: pos.rot };
  }
  return pos;
}

/**
 * 造作の左右にある、直角に当たる壁の面の位置（造作の中心からの u、mm）。無ければ null。
 * 「端から端まで」「壁からの距離」「幅を壁まで伸ばす」に使う
 */
export function sideWalls(f: Floor, it: Placed, d: number): { left: number | null; right: number | null } {
  let left: number | null = null;
  let right: number | null = null;
  for (const c of f.walls) {
    const a = local(it, c.a);
    const b = local(it, c.b);
    if (Math.abs(a.u - b.u) > 20 || Math.max(a.v, b.v) < 30 || Math.min(a.v, b.v) > Math.max(30, d)) continue;
    const u = (a.u + b.u) / 2;
    const face = u > 0 ? u - c.thickness / 2 : u + c.thickness / 2;
    if (u > 0 && (right == null || face < right)) right = face;
    if (u <= 0 && (left == null || face > left)) left = face;
  }
  return { left, right };
}
/** 造作の後ろ・前にある、平行な壁の面の位置（造作の背の線からの v、mm。後ろは 0 以下）。無ければ null。通路の幅・作業台の位置決めに使う */
export function facingWalls(f: Floor, it: Placed, w: number): { back: number | null; front: number | null } {
  let back: number | null = null;
  let front: number | null = null;
  for (const c of f.walls) {
    const a = local(it, c.a);
    const b = local(it, c.b);
    if (Math.abs(a.v - b.v) > 20 || Math.min(Math.max(a.u, b.u), w / 2) - Math.max(Math.min(a.u, b.u), -w / 2) < 30) continue;
    const v = (a.v + b.v) / 2;
    if (v > 0 && (front == null || v - c.thickness / 2 < front)) front = v - c.thickness / 2;
    if (v <= 0 && (back == null || v + c.thickness / 2 > back)) back = v + c.thickness / 2;
  }
  return { back, front };
}
/** 造作を、壁に沿って du・部屋側へ dv（mm）ずらした位置 */
export const slideJoinery = (it: Placed, du: number, dv = 0) => world(it, du, dv);

/** 図面から読んだニッチを、寸法で直せる造作にする（部屋の床からの高さに直す） */
export function joineryFromNiche(f: Floor, n: Niche, id: string): FurnitureItem {
  const c = { x: (n.a.x + n.b.x) / 2, y: (n.a.y + n.b.y) / 2 };
  const v = { x: -n.dir.x, y: -n.dir.y };
  const room = f.rooms.find((r) => pointInPolygon({ x: c.x + v.x * 100, y: c.y + v.y * 100 }, r.polygon));
  const s = { ...joineryDefault('niche'), w: Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y), d: n.depth, h: n.height, base: n.sill - (room ? roomFloorOffsetMm(room) : 0), from: 'plan' as const, known: ['w', 'd', ...(n.guess ? [] : ['h', 'base'])] };
  return { id, kind: 'builtin', variant: 'openShelf', x: c.x, y: c.y, rot: (Math.atan2(-v.x, v.y) * 180) / Math.PI, roomId: room?.id, joinery: normalizeJoinery(s) };
}

export interface JoineryClash {
  what: 'window' | 'door' | 'outlet' | 'wall' | 'ceiling' | 'stair' | 'item' | 'depth';
  /** 画面に出す文 */
  text: string;
  /** 重なりの長さ (mm) */
  mm: number;
}

/** その部屋の床の段差（階の床から。土間・小上がり） */
const offsetAt = (f: Floor, p: Vec2): number => {
  const r = f.rooms.find((x) => pointInPolygon(p, x.polygon));
  return r ? roomFloorOffsetMm(r) : 0;
};
/** 天井の高さ（その部屋の床から） */
export function ceilingAt(f: Floor, p: Vec2): number {
  const r = f.rooms.find((x) => pointInPolygon(p, x.polygon));
  return (r?.ceilingHeight ?? f.ceilingHeight) - offsetAt(f, p);
}

/** 窓・戸・コンセント・壁・天井・階段・ほかの造作とぶつかる所。1mm までは付いているとみなす */
export function joineryClash(f: Floor, it: FurnitureItem, others: FurnitureItem[] = []): JoineryClash[] {
  if (!it.joinery) return [];
  const out: JoineryClash[] = [];
  const s = normalizeJoinery(it.joinery);
  const parts = joineryParts(s);
  const b = joineryBounds(parts);
  const TOL = 1;
  const over = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);
  const hitParts = (u0: number, u1: number, v0: number, v1: number, y0: number, y1: number) =>
    parts.reduce((m, p) => Math.max(m, over(p.v0, p.v1, v0, v1) > TOL && over(p.y0, p.y1, y0, y1) > TOL ? over(p.u0, p.u1, u0, u1) : 0), 0);
  const front = world(it, 0, Math.max(60, b.v1 / 2));
  const ch = ceilingAt(f, front);
  // 窓・戸・壁の高さは階の床から、造作の高さは部屋の床から
  const step = offsetAt(f, front);
  if (b.y1 - ch > TOL) out.push({ what: 'ceiling', mm: b.y1 - ch, text: `天井（${ch.toLocaleString()}mm）より ${Math.round(b.y1 - ch)}mm 高い` });
  for (const o of f.openings as Opening[]) {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const Ln = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const at = (t: number) => local(it, { x: w.a.x + ((w.b.x - w.a.x) * t) / Ln, y: w.a.y + ((w.b.y - w.a.y) * t) / Ln });
    const [a, c] = [at(o.t0), at(o.t1)];
    const win = o.kind === 'window';
    const half = w.thickness / 2;
    // 窓は面の前 30mm、戸は通れるように前 300mm（開き戸は戸の幅まで）を空ける
    const reach = half + (win ? 30 : o.kind === 'door' || o.kind === 'entrance' ? Math.max(300, o.t1 - o.t0) : 300);
    let m: number;
    if (Math.abs(a.v - c.v) < 60) m = hitParts(Math.min(a.u, c.u), Math.max(a.u, c.u), a.v - reach, a.v + reach, o.sill - step, o.sill + o.height - step);
    else if (Math.abs(a.u - c.u) < 60) m = hitParts(a.u - reach, a.u + reach, Math.min(a.v, c.v), Math.max(a.v, c.v), o.sill - step, o.sill + o.height - step);
    else continue;
    if (m > TOL) out.push({ what: win ? 'window' : 'door', mm: m, text: win ? `窓に横 ${Math.round(m)}mm 掛かる` : '戸の前をふさぐ' });
  }
  for (const o of f.outlets ?? []) {
    const q = local(it, o);
    if (Math.abs(q.v) > 60) continue;
    const m = hitParts(q.u - 35, q.u + 35, -5, 20, o.h - 60, o.h + 60);
    if (m > TOL) out.push({ what: 'outlet', mm: m, text: `${o.kind === 'switch' ? 'スイッチ' : 'コンセント'}（高さ ${o.h}mm）が隠れる` });
  }
  if (s.kind === 'niche') {
    const w = f.walls.find((x) => Math.abs(local(it, x.a).v + x.thickness / 2) < 5 && Math.abs(local(it, x.b).v + x.thickness / 2) < 5 && over(Math.min(local(it, x.a).u, local(it, x.b).u), Math.max(local(it, x.a).u, local(it, x.b).u), b.u0, b.u1) > s.w - 2);
    if (!w) out.push({ what: 'wall', mm: 0, text: '1 枚の壁に収まっていない（壁の端・別の壁に掛かる）' });
    else if (s.d > w.thickness - 25) out.push({ what: 'depth', mm: s.d - (w.thickness - 25), text: `壁の厚み ${Math.round(w.thickness)}mm では、奥行は ${Math.round(w.thickness - 25)}mm まで` });
  } else {
    let deep = 0;
    for (const w of f.walls) {
      if (w.topMm != null && w.topMm - step <= b.y0) continue;
      const [a, c] = [local(it, w.a), local(it, w.b)];
      const h = w.thickness / 2;
      if (Math.abs(a.v - c.v) < 5) { if (over(Math.min(a.u, c.u), Math.max(a.u, c.u), b.u0, b.u1) > 5) deep = Math.max(deep, over(a.v - h, a.v + h, b.v0, b.v1)); }
      else if (Math.abs(a.u - c.u) < 5) { if (over(Math.min(a.v, c.v), Math.max(a.v, c.v), b.v0, b.v1) > 5) deep = Math.max(deep, over(a.u - h, a.u + h, b.u0, b.u1)); }
    }
    if (deep > TOL) out.push({ what: 'wall', mm: deep, text: `壁に ${Math.round(deep)}mm 食い込む` });
  }
  for (const st of f.stairs ?? []) {
    const c = [[b.u0, b.v0], [b.u1, b.v0], [b.u1, b.v1], [b.u0, b.v1]].map(([u, v]) => world(it, u, v));
    const ox = over(Math.min(...c.map((q) => q.x)), Math.max(...c.map((q) => q.x)), st.minX, st.maxX);
    const oy = over(Math.min(...c.map((q) => q.y)), Math.max(...c.map((q) => q.y)), st.minY, st.maxY);
    if (ox > 20 && oy > 20) out.push({ what: 'stair', mm: Math.min(ox, oy), text: '階段の範囲に掛かる' });
  }
  for (const q of others) {
    if (q.id === it.id || !q.joinery || Math.abs(Math.sin(((q.rot - it.rot) * Math.PI) / 90)) > 0.02) continue;
    // 向きがそろう（90 度ごとの）造作どうしは、板ごとに重なりを見る
    let m = 0;
    for (const p of joineryParts(q.joinery)) {
      const c0 = local(it, world(q, p.u0, p.v0));
      const c1 = local(it, world(q, p.u1, p.v1));
      const [u0, u1, v0, v1] = [Math.min(c0.u, c1.u), Math.max(c0.u, c1.u), Math.min(c0.v, c1.v), Math.max(c0.v, c1.v)];
      for (const e of parts) m = Math.max(m, Math.min(over(e.u0, e.u1, u0, u1), over(e.v0, e.v1, v0, v1), over(e.y0, e.y1, p.y0, p.y1)));
    }
    if (m > TOL) out.push({ what: 'item', mm: m, text: `ほかの造作（${joineryLabel(q.joinery.kind)}）と ${Math.round(m)}mm 重なる` });
  }
  return out;
}

// ---- ニッチを壁に開ける ----

const NICHE_ID = 'jn:';
/** 造作のニッチを Floor.niches（壁に穴を開ける側）へ写す。図面から読んだニッチはそのまま。変わったら true */
export function syncJoineryNiches(model: BuildingModel): boolean {
  let changed = false;
  for (const f of model.floors) {
    const items = model.furniture?.find((x) => x.level === f.level)?.items ?? [];
    const made: Niche[] = items.filter((it) => it.joinery?.kind === 'niche').map((it) => {
      const s = normalizeJoinery(it.joinery!);
      const dir = axes(it.rot).v;
      return { id: NICHE_ID + it.id, a: world(it, -s.w / 2, 0), b: world(it, s.w / 2, 0), dir: { x: -dir.x, y: -dir.y }, depth: s.d, sill: s.base + offsetAt(f, world(it, 0, 100)), height: s.h };
    });
    const kept = (f.niches ?? []).filter((n) => !n.id.startsWith(NICHE_ID));
    const next = [...kept, ...made];
    if (JSON.stringify(next) === JSON.stringify(f.niches ?? [])) continue;
    changed = true;
    if (next.length) f.niches = next;
    else delete f.niches;
  }
  return changed;
}
