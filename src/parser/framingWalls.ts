/**
 * 骨組み（柱の ×・間柱の ／）で描かれた平面図から、壁を読む。
 *
 * 平面詳細図・設備図など、柱と間柱まで描いた図面では、1 枚の壁が「仕上げ・下地・柱・断熱材・下地・仕上げ」の
 * 何本もの線になり、「平行な 2 本の太線 = 壁」という読みでは、二重・三重の壁や、壁の抜けた階になる。
 * 一方で、柱（× の入った四角）と間柱（／ の入った細い四角）は、線の太さ・色・縮尺・用紙の向きが違っても同じ形で描かれ、
 * 必ず壁の芯の上に並ぶ。そこで骨組みを先に見つけ、並んだ骨組みの間を壁の面の線で確かめて、壁の帯を作る。
 *
 * 作った帯は「壁を塗りで描いた図面」と同じ形（塗りの多角形）にして、後の読み（窓・戸・部屋）へ渡す。
 * 帯の中の線（柱・間柱・断熱材・仕上げ）は外し、骨組みの無い所（窓・戸・開口）の線はそのまま残す。
 *
 * 元の動きに戻す切り替え: globalThis.__NO_FRAMING_WALLS
 */
import { outsetSashRow, type Sash } from './outsetSash';
import { intervalsLength, mergeIntervals, pointInPolygon } from '../core/geometry';
import type { Vec2 } from '../core/types';
import { circleOf, dashTrains, type Arc, type Seg } from './walls';
import type { PageMm } from './assemble';

/** 骨組みの 1 つ（柱・間柱）。angle = 壁の走る向き（柱は angle とその直角の両方） */
export interface FrameMember {
  x: number;
  y: number;
  /** 壁の厚みの向きの寸法 */
  depth: number;
  /** 壁の走る向きの寸法 */
  len: number;
  /** 壁の走る向き (rad, 0〜π)。柱は 0〜π/2 */
  angle: number;
  post: boolean;
  /** 長方形の柱（門形の柱など）: それだけでは通りを作らず、柱の通りがその中を抜けるときに、そこに柱があると見る */
  wide?: true;
  /** 斜線の無い、四角だけの間柱 */
  plain?: true;
}

/** 骨組みから読んだ、窓・戸の無い壁の 1 区間（芯の両端） */
export interface FrameRun {
  a: Vec2;
  b: Vec2;
  depth: number;
}

/** 作った壁の塗りの色 */
export const FRAME_WALL_COLOR = '#7f7f7e';

const cellKey = (x: number, y: number, c: number) => `${Math.round(x / c)},${Math.round(y / c)}`;
const around = <T>(m: Map<string, T[]>, x: number, y: number, c: number): T[] => {
  const out: T[] = [];
  const i = Math.round(x / c);
  const j = Math.round(y / c);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) out.push(...(m.get(`${i + di},${j + dj}`) ?? []));
  return out;
};
const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};
const lenOf = (s: { a: Vec2; b: Vec2 }) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const mod = (v: number, m: number) => ((v % m) + m) % m;

/** 柱: 同じ中心で直角に近く交わる、同じ長さの 2 本の線（× 印）。住宅の柱は 75〜200mm 角 */
export function findPosts(segs: Seg[]): FrameMember[] {
  const grid = new Map<string, { x: number; y: number; l: number; t: number }[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const l = lenOf(s);
    if (l < 105 || l > 290) continue;
    const x = (s.a.x + s.b.x) / 2;
    const y = (s.a.y + s.b.y) / 2;
    push(grid, cellKey(x, y, 20), { x, y, l, t: mod(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), Math.PI) });
  }
  const out: FrameMember[] = [];
  const seen = new Map<string, FrameMember[]>();
  for (const list of grid.values())
    for (const p of list)
      for (const q of around(grid, p.x, p.y, 20)) {
        const d = mod(q.t - p.t, Math.PI);
        if (d < 1.08 || d > Math.PI - 1.08 || Math.hypot(p.x - q.x, p.y - q.y) > 8 || Math.abs(p.l - q.l) > 0.06 * p.l) continue;
        if (around(seen, p.x, p.y, 30).some((r) => Math.hypot(r.x - p.x, r.y - p.y) < 30)) continue;
        const w = p.l * Math.cos(d / 2);
        const h = p.l * Math.sin(d / 2);
        if (Math.min(w, h) < 70 || Math.max(w, h) > 205) continue;
        const mid = mod(p.t + d / 2, Math.PI);
        const m: FrameMember = { x: p.x, y: p.y, depth: h, len: w, angle: mid, post: true };
        if (mid >= Math.PI / 2 - 1e-6) Object.assign(m, { angle: mid - Math.PI / 2, depth: w, len: h });
        if (Math.PI / 2 - m.angle < 0.01) m.angle = 0;
        out.push(m);
        push(seen, cellKey(p.x, p.y, 30), m);
      }
  return out;
}

/**
 * 長方形の柱: 同じ中心で交わる同じ長さの 2 本の線（× 印）で、短い辺 75〜205・長い辺 205〜450mm（門形フレームの柱・壁柱）。
 * ふつうの柱が 12 本以上ある図面だけ。切り替え: globalThis.__NO_WIDE_POST
 */
export function findWidePosts(segs: Seg[], posts: readonly FrameMember[]): FrameMember[] {
  if (posts.length < 12 || (globalThis as { __NO_WIDE_POST?: boolean }).__NO_WIDE_POST) return [];
  const diag = segs.filter((s) => s.source !== 'fill' && lenOf(s) >= 215 && lenOf(s) <= 495).map((s) => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2, l: lenOf(s), t: mod(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), Math.PI) }));
  const out: FrameMember[] = [];
  for (let i = 0; i < diag.length; i++)
    for (let j = i + 1; j < diag.length; j++) {
      const [p, q] = [diag[i], diag[j]];
      if (Math.abs(p.x - q.x) > 15 || Math.abs(p.y - q.y) > 15 || Math.abs(p.l - q.l) > 0.06 * p.l) continue;
      const d = mod(q.t - p.t, Math.PI);
      const mid = mod(p.t + d / 2, Math.PI);
      // mid の向きの辺と、それに直角の辺。長い方を len にする
      const [w, h] = [p.l * Math.cos(d / 2), p.l * Math.sin(d / 2)];
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, len: Math.max(w, h), depth: Math.min(w, h), angle: w >= h ? mid : mod(mid + Math.PI / 2, Math.PI), post: true, wide: true as const };
      if (m.depth < 75 || m.depth > 205 || m.len < 205 || m.len > 450 || out.some((r) => Math.hypot(r.x - m.x, r.y - m.y) < 30)) continue;
      // 図面の 4 辺のどれか（柱の縦横）と同じ向きで、柱の辺が実際に描いてあること
      const u = { x: Math.cos(m.angle), y: Math.sin(m.angle) };
      const side = (k: number) => segs.some((s) => {
        if (s.source === 'fill' || Math.abs(lenOf(s) - m.len) > m.len * 0.12) return false;
        return [s.a, s.b].every((v) => Math.abs(-(v.x - m.x) * u.y + (v.y - m.y) * u.x - (k * m.depth) / 2) <= 12 && Math.abs((v.x - m.x) * u.x + (v.y - m.y) * u.y) <= m.len / 2 + 15);
      });
      if (side(1) && side(-1)) out.push(m);
    }
  // 門形の柱は組で並ぶ。1〜3 か所だけの × は、点検口・収納の印
  return out.length >= 4 ? out : [];
}

/**
 * × の無い柱: × 印の柱と同じ大きさの、線だけの四角（管柱・見えがかりの柱を、四角だけで描き分ける図面）。
 * 四角だけでは設備や注記の枠と区別できないので、× 印の柱と同じ通り（芯のずれ 15mm まで）に、縦横どちらかで並ぶものだけ。
 * 切り替え: globalThis.__NO_BOX_POST
 */
export function findBoxPosts(segs: Seg[], posts: readonly FrameMember[]): FrameMember[] {
  if (posts.length < 12 || (globalThis as { __NO_BOX_POST?: boolean }).__NO_BOX_POST) return [];
  const size = posts.map((p) => (p.depth + p.len) / 2).sort((a, b) => a - b)[posts.length >> 1];
  const ends = new Map<string, { p: Vec2; q: Vec2 }[]>();
  const sides = segs.filter((s) => s.source !== 'fill' && !s.dashed && Math.abs(lenOf(s) - size) <= size * 0.08);
  for (const s of sides) {
    push(ends, cellKey(s.a.x, s.a.y, 10), { p: s.a, q: s.b });
    push(ends, cellKey(s.b.x, s.b.y, 10), { p: s.b, q: s.a });
  }
  const has = (p: Vec2, q: Vec2) => around(ends, p.x, p.y, 10).some((e) => Math.hypot(e.p.x - p.x, e.p.y - p.y) <= 6 && Math.hypot(e.q.x - q.x, e.q.y - q.y) <= 6);
  const out: FrameMember[] = [];
  for (const s of sides) {
    const L = lenOf(s);
    const n = { x: (-(s.b.y - s.a.y) / L) * L, y: ((s.b.x - s.a.x) / L) * L };
    for (const k of [1, -1]) {
      const a = { x: s.a.x + n.x * k, y: s.a.y + n.y * k };
      const b = { x: s.b.x + n.x * k, y: s.b.y + n.y * k };
      if (!has(s.a, a) || !has(s.b, b) || !has(a, b)) continue;
      const x = (s.a.x + b.x) / 2;
      const y = (s.a.y + b.y) / 2;
      // 通り芯の一点鎖線が四角の中で交わると、小さな × に見える（大きさが合わない）。それは柱がもう読めている印ではない
      if ([...posts, ...out].some((q) => Math.hypot(q.x - x, q.y - y) < size && Math.abs((q.depth + q.len) / 2 - size) <= size * 0.1)) continue;
      const angle = mod(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), Math.PI / 2);
      const m: FrameMember = { x, y, depth: L, len: L, angle: Math.PI / 2 - angle < 0.01 ? 0 : angle, post: true };
      const u = { x: Math.cos(m.angle), y: Math.sin(m.angle) };
      const row = (v: Vec2) => posts.some((q) => Math.abs(-(q.x - x) * v.y + (q.y - y) * v.x) <= 15 && Math.hypot(q.x - x, q.y - y) < 4000);
      if (row(u) || row({ x: -u.y, y: u.x })) out.push(m);
    }
  }
  return out;
}

/** 間柱: 細い四角（15〜65 × 80〜135）に、角から角への線が 1 本入った記号 */
export function findStuds(segs: Seg[]): FrameMember[] {
  const ends = new Map<string, { p: Vec2; q: Vec2; l: number }[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const l = lenOf(s);
    if (l < 80 || l > 135) continue;
    push(ends, cellKey(s.a.x, s.a.y, 10), { p: s.a, q: s.b, l });
    push(ends, cellKey(s.b.x, s.b.y, 10), { p: s.b, q: s.a, l });
  }
  const out: FrameMember[] = [];
  const seen = new Map<string, FrameMember[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const L = lenOf(s);
    if (L < 86 || L > 150) continue;
    // 線の端 p から、もう一方の端 q の横（四角の短い辺ぶん）まで伸びる辺
    const side = (p: Vec2, q: Vec2) => {
      for (const e of around(ends, p.x, p.y, 10)) {
        if (Math.hypot(e.p.x - p.x, e.p.y - p.y) > 6 || e.l >= L * 0.995) continue;
        const w = Math.hypot(e.q.x - q.x, e.q.y - q.y);
        if (w < 15 || w > 65) continue;
        const dot = (e.q.x - p.x) * (q.x - e.q.x) + (e.q.y - p.y) * (q.y - e.q.y);
        if (Math.abs(dot) < 0.1 * e.l * w) return { t: Math.atan2(e.q.y - e.p.y, e.q.x - e.p.x), l: e.l, w };
      }
      return null;
    };
    const r = side(s.a, s.b);
    if (!r || !side(s.b, s.a)) continue;
    const x = (s.a.x + s.b.x) / 2;
    const y = (s.a.y + s.b.y) / 2;
    if (around(seen, x, y, 20).some((m) => Math.hypot(m.x - x, m.y - y) < 12)) continue;
    const m: FrameMember = { x, y, depth: r.l, len: r.w, angle: mod(r.t + Math.PI / 2, Math.PI), post: false };
    out.push(m);
    push(seen, cellKey(x, y, 20), m);
  }
  return out;
}

/**
 * 角から角への線が無い（途中で切れている・破線の）間柱: 線だけの細い四角（15〜65 × 80〜205）。
 * 家具・枠の四角と区別できないので、× 印の柱と同じ通りに、壁を横切る向きで並ぶものだけ。斜線の入った間柱で描く図面では見ない。
 * 切り替え: globalThis.__NO_BOX_STUD
 */
export function findBoxStuds(segs: Seg[], posts: readonly FrameMember[], studs: readonly FrameMember[]): FrameMember[] {
  if (posts.length < 12 || studs.length >= 10 || (globalThis as { __NO_BOX_STUD?: boolean }).__NO_BOX_STUD) return [];
  const long: { x: number; y: number; l: number; t: number; a: Vec2; b: Vec2 }[] = [];
  const grid = new Map<string, (typeof long)[number][]>();
  const caps = new Map<string, Seg[]>();
  for (const s of segs) {
    if (s.source === 'fill' || s.dashed) continue;
    const l = lenOf(s);
    if (l >= 12 && l <= 70) for (const e of [s.a, s.b]) push(caps, cellKey(e.x, e.y, 10), s);
    if (l < 80 || l > 205) continue;
    const q = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2, l, t: mod(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), Math.PI), a: s.a, b: s.b };
    long.push(q);
    push(grid, cellKey(q.x, q.y, 70), q);
  }
  /** 点 p と q を結ぶ短い辺 */
  const cap = (p: Vec2, q: Vec2) =>
    around(caps, p.x, p.y, 10).some((s) => (Math.hypot(s.a.x - p.x, s.a.y - p.y) <= 6 && Math.hypot(s.b.x - q.x, s.b.y - q.y) <= 6) || (Math.hypot(s.b.x - p.x, s.b.y - p.y) <= 6 && Math.hypot(s.a.x - q.x, s.a.y - q.y) <= 6));
  const out: FrameMember[] = [];
  const seen = new Map<string, FrameMember[]>();
  for (const p of long)
    for (const q of around(grid, p.x, p.y, 70)) {
      const w = Math.hypot(q.x - p.x, q.y - p.y);
      if (q === p || w < 15 || w > 65 || Math.abs(p.l - q.l) > 6 || angDiff(p.t, q.t) > 1.5 * DEG) continue;
      const [c, d] = Math.hypot(p.a.x - q.a.x, p.a.y - q.a.y) < Math.hypot(p.a.x - q.b.x, p.a.y - q.b.y) ? [q.a, q.b] : [q.b, q.a];
      if (!cap(p.a, c) || !cap(p.b, d)) continue;
      const m: FrameMember = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, depth: p.l, len: w, angle: mod(p.t + Math.PI / 2, Math.PI), post: false, plain: true };
      if (around(seen, m.x, m.y, 30).some((r) => Math.hypot(r.x - m.x, r.y - m.y) < 12)) continue;
      const u = { x: Math.cos(m.angle), y: Math.sin(m.angle) };
      const off = (r: FrameMember) => -(r.x - m.x) * u.y + (r.y - m.y) * u.x;
      const row = posts.filter((r) => Math.abs(off(r)) <= 25 && Math.hypot(r.x - m.x, r.y - m.y) < 4000);
      if (!row.length) continue;
      // 柱より少し薄い間柱は、面をそろえるので芯が少しずれる。柱の通りに寄せて、同じ壁として読む
      const o = off(row.reduce((a, b) => (Math.hypot(b.x - m.x, b.y - m.y) < Math.hypot(a.x - m.x, a.y - m.y) ? b : a)));
      m.x -= u.y * o;
      m.y += u.x * o;
      out.push(m);
      push(seen, cellKey(m.x, m.y, 30), m);
    }
  // 間柱をこの描き方でそろえている図面だけ（ほかの描き方の図面にも、柱の通りに乗る枠・方立の小さな四角は少しある）
  return out.length >= Math.max(6, posts.length * 0.3) ? out : [];
}

const DEG = Math.PI / 180;
const angDiff = (a: number, b: number) => {
  const d = mod(a - b, Math.PI);
  return Math.min(d, Math.PI - d);
};

/** 区間 [t0,t1] のうち、並び iv が覆う長さの割合 */
function coverage(iv: [number, number][], t0: number, t1: number): number {
  const s = iv.map(([a, b]) => [Math.max(a, t0), Math.min(b, t1)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let c = 0;
  let e = t0;
  for (const [a, b] of s) {
    c += Math.max(0, b - Math.max(a, e));
    e = Math.max(e, b);
  }
  return t1 > t0 ? c / (t1 - t0) : 1;
}

/**
 * 柱の描かれていない角・突き当たりをつなぐ: 壁の端の先 500mm までに、直交する壁（またはその切れ目 1m まで）の芯があり、
 * 端から先にも壁の面の線が続いているとき、そこまで伸ばす。切れ目の側も、外の面の線が通っていればつなぐ。
 * 戸は 550mm より狭くは作らないので、戸の幅をふさぐことはない
 */
function closeCorners(runs: FrameRun[], segs: Seg[]): FrameRun[] {
  if ((globalThis as { __NO_FRAME_CORNER?: boolean }).__NO_FRAME_CORNER) return runs;
  const long = segs.filter((s) => s.source !== 'fill' && !s.dashed && lenOf(s) > 60);
  /** 区間 a→b の両側の面の線の通り具合のうち、大きい方 */
  const faceInk = (a: Vec2, b: Vec2, d: number): number => {
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const iv: [[number, number][], [number, number][]] = [[], []];
    for (const s of long) {
      const oa = -(s.a.x - a.x) * u.y + (s.a.y - a.y) * u.x;
      const ob = -(s.b.x - a.x) * u.y + (s.b.y - a.y) * u.x;
      if (Math.abs(oa - ob) > 6 || Math.abs(oa) < d / 2 - 12 || Math.abs(oa) > d / 2 + 45) continue;
      const ta = (s.a.x - a.x) * u.x + (s.a.y - a.y) * u.y;
      const tb = (s.b.x - a.x) * u.x + (s.b.y - a.y) * u.y;
      iv[oa > 0 ? 0 : 1].push([Math.min(ta, tb) - 3, Math.max(ta, tb) + 3]);
    }
    return Math.max(coverage(iv[0], 0, L), coverage(iv[1], 0, L));
  };
  const out = runs.map((r) => ({ a: { ...r.a }, b: { ...r.b }, depth: r.depth }));
  const added: FrameRun[] = [];
  for (const r of out)
    for (const key of ['a', 'b'] as const) {
      const e = r[key];
      const f = r[key === 'a' ? 'b' : 'a'];
      const L = Math.hypot(e.x - f.x, e.y - f.y);
      if (L < r.depth * 1.5) continue;
      const u = { x: (e.x - f.x) / L, y: (e.y - f.y) / L };
      let best: { s: number; q: Vec2; join: FrameRun | null } | null = null;
      for (const w of out) {
        const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
        const v = { x: (w.b.x - w.a.x) / wl, y: (w.b.y - w.a.y) / wl };
        if (Math.abs(u.x * v.x + u.y * v.y) > 0.05) continue;
        const s = (w.a.x - e.x) * u.x + (w.a.y - e.y) * u.y;
        if (s <= w.depth / 2 + 5 || s > 500 || (best && best.s <= s)) continue;
        const q = { x: e.x + u.x * s, y: e.y + u.y * s };
        const t = (q.x - w.a.x) * v.x + (q.y - w.a.y) * v.y;
        if (t >= -10 && t <= wl + 10) {
          best = { s, q, join: null };
          continue;
        }
        // 同じ通りの、切れ目の向こう側の壁
        const near = t < 0 ? w.a : w.b;
        const sg = t < 0 ? -1 : 1;
        const over = Math.abs(t < 0 ? t : t - wl);
        const mate = out.find((m) => {
          if (m === w) return false;
          for (const g of [m.a, m.b]) {
            const tt = ((g.x - near.x) * v.x + (g.y - near.y) * v.y) * sg;
            const oo = -(g.x - near.x) * v.y + (g.y - near.y) * v.x;
            if (Math.abs(oo) <= 20 && tt > over && tt <= 1000 && faceInk(near, g, w.depth) >= 0.9) return true;
          }
          return false;
        });
        if (mate) {
          const g = [mate.a, mate.b].sort((p, q2) => Math.hypot(p.x - near.x, p.y - near.y) - Math.hypot(q2.x - near.x, q2.y - near.y))[0];
          best = { s, q, join: { a: near, b: g, depth: w.depth } };
        } else if (over <= 500 && faceInk(near, q, w.depth) >= 0.8) best = { s, q, join: { a: near, b: q, depth: w.depth } };
      }
      if (!best || faceInk(e, best.q, r.depth) < 0.8) continue;
      r[key] = best.q;
      if (best.join) added.push({ a: { ...best.join.a }, b: { ...best.join.b }, depth: best.join.depth });
    }
  return [...out, ...added];
}

/** 柱の列から外れたサッシ: a→b は芯の上の区間、o0〜o1 は芯から見た帯の位置（a→b の左手が +） */
export type FrameSash = FrameRun & { o0: number; o1: number };

/**
 * 骨組みの並びから壁の区間を読む。
 * doors を渡すと、柱と柱の間に描かれた、閉まった引戸の板（1 枚・連動・壁の外を滑る板）の間口も返す。sashes を渡すと、柱の列から外れたサッシの間口も。
 * painted: 塗りを多く使って描いた図面（作図ソフト・プレゼン図）。そうでない線の CAD は、サッシを芯の上に描く。外れた帯の多くは棚・框・壁の外を
 * 滑る引戸なので、ほかに窓・戸・壁として読めない柱の間に、2.4m 以上の帯が壁の外に付くとき（庭に面した大きな引違い窓）だけサッシと見る
 */
export function framingRuns(segs: Seg[], all: FrameMember[], arcs: Arc[] = [], doors: FrameRun[] = [], sashes: FrameSash[] = [], painted = true): FrameRun[] {
  const members = all.filter((m) => !m.wide);
  const wides = all.filter((m) => m.wide);
  if (!members.some((m) => m.post)) return [];
  // 壁の向き: 柱・間柱の向きを 2° でまとめる（斜めの壁も同じ扱い）
  const angles: { t: number; n: number; all: number[] }[] = [];
  const addAngle = (t: number) => {
    const h = angles.find((a) => angDiff(a.t, t) < 2 * DEG);
    if (h) {
      h.n++;
      h.all.push(mod(t - h.t + Math.PI / 2, Math.PI) - Math.PI / 2);
    } else angles.push({ t, n: 1, all: [0] });
  };
  for (const m of members) {
    addAngle(m.angle);
    if (m.post) addAngle(mod(m.angle + Math.PI / 2, Math.PI));
  }
  // 向きは、まとめた柱の真ん中の値にする（短い辺から出した向きは 1° ほどぶれる。長い壁では、面の線が芯から 10cm 以上ずれて見えていた）
  for (const h of angles) h.t = mod(h.t + h.all.sort((p, q) => p - q)[h.all.length >> 1], Math.PI);
  // 間柱まで描いてある図面か（間柱の間隔は 500mm まで。それより広く空いて、中に線があれば窓・戸）
  const studStyle = members.filter((m) => !m.post).length >= Math.max(10, members.length * 0.25);
  const runs: FrameRun[] = [];
  for (const { t } of angles.filter((a) => a.n >= 2)) {
    const u = { x: Math.cos(t), y: Math.sin(t) };
    const n = { x: -u.y, y: u.x };
    const T = (p: Vec2) => p.x * u.x + p.y * u.y;
    const N = (p: Vec2) => p.x * n.x + p.y * n.y;
    const mem = members
      .filter((m) => angDiff(m.angle, t) < 2 * DEG || (m.post && angDiff(m.angle + Math.PI / 2, t) < 2 * DEG))
      .map((m) => {
        const along = angDiff(m.angle, t) < 2 * DEG;
        return { t: T(m), o: N(m), half: (along ? m.len : m.depth) / 2, d: along ? m.depth : m.len, post: m.post };
      })
      .sort((p, q) => p.o - q.o);
    const lines = segs
      .filter((s) => s.source !== 'fill' && !s.dashed && lenOf(s) > 20 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), t) < 1.2 * DEG)
      .map((s) => ({ o: (N(s.a) + N(s.b)) / 2, t0: Math.min(T(s.a), T(s.b)), t1: Math.max(T(s.a), T(s.b)) }));
    // 壁を横切る向きの短い線（戸の板の端・枠）
    const caps = segs
      .filter((s) => s.source !== 'fill' && !s.dashed && lenOf(s) >= 18 && lenOf(s) <= 260 && Math.abs(T(s.a) - T(s.b)) <= 3)
      .map((s) => ({ t: (T(s.a) + T(s.b)) / 2, o0: Math.min(N(s.a), N(s.b)), o1: Math.max(N(s.a), N(s.b)) }));
    // 引き込んだ戸の隠れ線（破線の線・短い線の並び）
    const dashes = [
      ...segs
        .filter((s) => s.source !== 'fill' && s.dashed && lenOf(s) > 200 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), t) < 1.2 * DEG)
        .map((s) => ({ o: (N(s.a) + N(s.b)) / 2, t0: Math.min(T(s.a), T(s.b)), t1: Math.max(T(s.a), T(s.b)) })),
      ...dashTrains(lines.slice().sort((p, q) => p.o - q.o || p.t0 - q.t0)),
    ];
    // 断熱材の波線など、壁の厚みより短い線・曲線
    const bits = [
      ...segs.filter((s) => s.source !== 'fill' && lenOf(s) < 160 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), t) > 5 * DEG).map((s) => ({ a: s.a, b: s.b })),
      ...arcs.filter((c) => Math.hypot(c.p3.x - c.p0.x, c.p3.y - c.p0.y) < 160).map((c) => ({ a: c.p0, b: c.p3 })),
    ].map((s) => ({ o: (N(s.a) + N(s.b)) / 2, t: (T(s.a) + T(s.b)) / 2 }));
    // 壁を横切る短い線（窓・戸の縦枠の候補）
    const crosses = segs
      .filter((s) => s.source !== 'fill' && lenOf(s) >= 8 && lenOf(s) < 320 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), mod(t + Math.PI / 2, Math.PI)) < 3 * DEG)
      .map((s) => ({ t: (T(s.a) + T(s.b)) / 2, o0: Math.min(N(s.a), N(s.b)), o1: Math.max(N(s.a), N(s.b)) }));
    // 開き戸の軌跡: 吊元と、弧の両端
    const swings = arcs.flatMap((c) => {
      const mid = { x: (c.p0.x + 3 * c.p1.x + 3 * c.p2.x + c.p3.x) / 8, y: (c.p0.y + 3 * c.p1.y + 3 * c.p2.y + c.p3.y) / 8 };
      const q = circleOf(c.p0, mid, c.p3);
      return q && q.r > 450 && q.r < 1100 ? [{ r: q.r, t: T(q.c), o: N(q.c), e: [c.p0, c.p3].map((p) => ({ t: T(p), o: N(p) })) }] : [];
    });
    // 同じ通りに並ぶ骨組み（芯のずれ 15mm まで）
    for (let i = 0; i < mem.length; ) {
      let j = i + 1;
      while (j < mem.length && mem[j].o - mem[j - 1].o <= 15 && mem[j].o - mem[i].o <= 40) j++;
      const row = mem.slice(i, j);
      i = j;
      const o = row.map((r) => r.o).sort((p, q) => p - q)[row.length >> 1];
      const d = row.map((r) => r.d).sort((p, q) => p - q)[row.length >> 1];
      // 通りが中を抜ける長方形の柱
      if (row.some((r) => r.post))
        for (const w of wides) {
          const along = angDiff(w.angle, t) < 2 * DEG;
          if (!along && angDiff(w.angle + Math.PI / 2, t) >= 2 * DEG) continue;
          const q = { t: T(w), o, half: (along ? w.len : w.depth) / 2, d, post: true };
          if (Math.abs(N(w) - o) <= (along ? w.depth : w.len) / 2 - d * 0.3 && !row.some((r) => Math.abs(r.t - q.t) < r.half + q.half - 5)) row.push(q);
        }
      row.sort((p, q) => p.t - q.t);
      const near = lines.filter((l) => Math.abs(l.o - o) <= d / 2 + 60);
      const face = (sg: number): [number, number][] => near.filter((l) => (l.o - o) * sg >= d / 2 - 12 && (l.o - o) * sg <= d / 2 + 45).map((l) => [l.t0 - 3, l.t1 + 3]);
      const fa = face(1);
      const fb = face(-1);
      /** 窓・引戸の線: 壁の中（面から 12mm 以上内側）を、区間いっぱいに通る線の位置の数。区間を越えて続く線（通り芯）は数えない */
      const inner = (t0: number, t1: number) => {
        const os: number[] = [];
        for (const l of near) {
          if (Math.abs(l.o - o) > d / 2 - 12) continue;
          if (Math.min(l.t1, t1) - Math.max(l.t0, t0) < (t1 - t0) * 0.35 || l.t0 < t0 - 250 || l.t1 > t1 + 250) continue;
          if (!os.some((q) => Math.abs(q - l.o) < 6)) os.push(l.o);
        }
        return os.length;
      };
      const rowCross = crosses.filter((c) => c.o1 > o - d / 2 && c.o0 < o + d / 2).sort((p, q) => p.t - q.t);
      /**
       * 壁の面の線が柱から柱まで通っていても、間に窓・戸の枠があれば、その間は壁ではない:
       * 壁の厚みの大半を横切る線の束が 2 か所あり、その間に、面と別の位置の線が 2 本以上通っている
       */
      /** 区間の中で、壁の厚みの半分以上を横切る線の束（枠・壁の小口）の位置。t0・t1 = 束の手前と奥 */
      const jambs = (t0: number, t1: number): { t: number; t0: number; t1: number }[] => {
        const at: { t: number; t0: number; t1: number }[] = [];
        const ins = rowCross.filter((c) => c.t > t0 + 5 && c.t < t1 - 5);
        for (let p = 0; p < ins.length; ) {
          let q = p + 1;
          while (q < ins.length && ins[q].t - ins[p].t < 45) q++;
          const w = intervalsLength(mergeIntervals(ins.slice(p, q).map((c) => [Math.max(c.o0, o - d / 2), Math.min(c.o1, o + d / 2)] as [number, number])));
          if (w >= d * 0.5) at.push({ t: (ins[p].t + ins[q - 1].t) / 2, t0: ins[p].t, t1: ins[q - 1].t });
          p = q;
        }
        return at;
      };
      /**
       * サッシの窓: 窓の枠の細線 2 本（間 50〜110mm）が柱から柱まで通っていて、その間に障子・ガラスの線が 2 本以上、左右の両方に届いている。
       * 引違いの障子は左右で位置がずれるので、片側だけが壁の帯に入り、もう片側が「戸を引き込む壁」に見えて、窓が半分になっていた。
       * 引込み戸で端から端まで通るのは、壁の片面の線 1 本だけ。切り替え: globalThis.__NO_SASH_BAY
       */
      const sashBay = (t0: number, t1: number): boolean => {
        const w = t1 - t0;
        if (w < 550 || w > 4200 || (globalThis as { __NO_SASH_BAY?: boolean }).__NO_SASH_BAY) return false;
        const wide = lines.filter((l) => Math.abs(l.o - o) <= d / 2 + 130 && l.t0 > t0 - 40 && l.t1 < t1 + 40);
        const full = wide.filter((l) => l.t1 - l.t0 >= w * 0.88);
        /** 家の中（両側に骨組みがある所）か */
        const beside = (sg: number) => mem.some((m) => (m.o - o) * sg > 800 && m.t > t0 - 1500 && m.t < t1 + 1500);
        const indoor = beside(1) && beside(-1);
        // 家の中では、端から端まで通る線ばかりのもの（吹抜けの腰壁の笠木と下地の線）があるので、障子は途中で終わる線だけを数える
        const panes = (p: number, q: number) => {
          const ins = wide.filter((l) => l.o > p + 4 && l.o < q - 4 && l.t1 - l.t0 >= w * 0.36 && (!indoor || l.t1 - l.t0 < w * 0.88));
          return new Set(ins.map((l) => Math.round(l.o / 6))).size >= 2 && ins.some((l) => l.t0 - t0 <= 150) && ins.some((l) => t1 - l.t1 <= 150) && coverage(ins.map((l) => [l.t0, l.t1] as [number, number]), t0, t1) >= 0.85;
        };
        if (full.some((l) => full.some((m) => m.o - l.o >= 50 && m.o - l.o <= 110 && panes(l.o, m.o)))) return true;
        // 枠の線がそろっていない同じ形は、家の中では閉まった引違い戸。下の決まりが戸として読む
        if (indoor) return false;
        // 障子の四角（15〜50mm あけた同じ長さの線 2 本）が左右に 1 枚ずつ、位置をずらして、同じ厚みで描いてある引違い（窓の枠の線は片側だけでよい）。
        // 引込み戸は、戸の板と「柱の面まで薄くした壁」の厚みが違うので当たらない
        const leaves: { o: number; h: number; t0: number; t1: number }[] = [];
        const halves = wide.filter((l) => l.t1 - l.t0 >= w * 0.4 && l.t1 - l.t0 <= w * 0.62);
        for (const l of halves) for (const m of halves) if (m.o - l.o >= 15 && m.o - l.o <= 50 && Math.abs(l.t0 - m.t0) <= 15 && Math.abs(l.t1 - m.t1) <= 15) leaves.push({ o: (l.o + m.o) / 2, h: m.o - l.o, t0: l.t0, t1: l.t1 });
        return full.length > 0 && leaves.some((l) => l.t0 - t0 <= 150 && leaves.some((m) => t1 - m.t1 <= 150 && Math.abs(m.h - l.h) <= 4 && Math.abs(m.o - l.o) >= 12 && Math.abs(m.o - l.o) <= 60 && m.t0 - l.t1 <= 60 && m.t0 - l.t0 >= w * 0.3));
      };
      /**
       * 片引き戸: 柱と柱の間の半分に戸の板（2 本 1 組の線）、もう半分は戸を引き込む壁（戸袋・控え壁）。
       * 壁の側には、壁の面・仕上げの線が、戸の板の側より多く通る。通れるのは板の描かれた半分だけ。返すのは壁の側の区間
       */
      const slidePocket = (t0: number, t1: number): [number, number] | null => {
        const w = t1 - t0;
        if (w < 1250 || w > 2700 || (globalThis as { __NO_BAY_POCKET?: boolean }).__NO_BAY_POCKET) return null;
        const inside = near.filter((l) => l.t0 > t0 - 40 && l.t1 < t1 + 40 && l.t1 - l.t0 >= w * 0.38 && l.t1 - l.t0 <= w * 0.62);
        /** 面・仕上げの線の数（位置の違うものだけ数える） */
        const faces = (p: number, q: number) => {
          const os: number[] = [];
          for (const l of near) {
            if (Math.abs(l.o - o) < d / 2 - 12 || Math.min(l.t1, q) - Math.max(l.t0, p) < (q - p) * 0.85) continue;
            if (!os.some((v) => Math.abs(v - l.o) < 5)) os.push(l.o);
          }
          return os.length;
        };
        // 外壁（片側に骨組みが無い）で、両側に障子がある所は、引き違いの窓。全体が開口。
        // 家の中では、引き込んだ戸の位置をもう一度描くことが多いので、両側に板があっても片引き戸のことがある
        const beside = (sg: number) => mem.some((m) => (m.o - o) * sg > 800 && m.t > t0 - 1500 && m.t < t1 + 1500);
        const inside2 = beside(1) && beside(-1);
        const leafIn = (p: number, q: number) =>
          inside.some((l) => inside.some((m) => m.o - l.o >= 12 && m.o - l.o <= 46 && Math.abs(l.t0 - m.t0) <= 25 && Math.abs(l.t1 - m.t1) <= 25 && Math.min(l.t1, q) - Math.max(l.t0, p) >= (q - p) * 0.8));
        for (const l of inside)
          for (const m of inside) {
            if (m.o - l.o < 16 || m.o - l.o > 52 || Math.abs(l.t0 - m.t0) > 12 || Math.abs(l.t1 - m.t1) > 12) continue;
            const first = l.t0 - t0 < t1 - l.t1;
            if ((first ? l.t0 - t0 : t1 - l.t1) > 120) continue;
            const wall: [number, number] = first ? [l.t1, t1] : [t0, l.t0];
            const nW = faces(wall[0], wall[1]);
            if (nW >= 1 && nW > faces(l.t0, l.t1) && (inside2 || !leafIn(wall[0], wall[1]))) return wall;
          }
        return null;
      };
      const framed = (t0: number, t1: number): [number, number] | null => {
        const at = jambs(t0, t1);
        let best: [number, number] | null = null;
        for (const p of at)
          for (const q of at) {
            if (q.t - p.t < 380 || q.t - p.t > 4000) continue;
            const os: number[] = [];
            for (const l of near) {
              if (Math.min(l.t1, q.t) - Math.max(l.t0, p.t) < (q.t - p.t) * 0.6 || l.t0 < p.t - 120 || l.t1 > q.t + 120) continue;
              if (!os.some((v) => Math.abs(v - l.o) < 6)) os.push(l.o);
            }
            if (os.length >= 2 && (!best || q.t - p.t > best[1] - best[0])) best = [p.t, q.t];
          }
        return best;
      };
      /**
       * 閉まった引戸の板: 実線 2 本 1 組（厚み 16〜46mm・両端がそろう）が、柱の間の端から端まで、または半分に並ぶ。
       * 残り半分は、戸を引き込む壁（面の線が通る）か、引き込んだ戸の破線。通れるのは板の側だけで、残りは壁。
       * 家の中（両側に骨組みがある所）だけ。外壁の同じ形は引違いの窓。切り替え: globalThis.__NO_BAY_PANEL
       */
      const panelBay = (t0: number, t1: number, solid: boolean): [number, number] | null => {
        if (t1 - t0 < 560 || t1 - t0 > 2800 || (globalThis as { __NO_BAY_PANEL?: boolean }).__NO_BAY_PANEL) return null;
        const beside = (sg: number) => mem.some((m) => (m.o - o) * sg > 800 && m.t > t0 - 1500 && m.t < t1 + 1500);
        if (!beside(1) || !beside(-1)) return null;
        // 面の線が両隣の柱を越えて通っていれば、壁のくぼみ（ニッチ・タオル掛け）
        if (near.some((l) => Math.abs(l.o - o) >= d / 2 - 12 && Math.abs(l.o - o) <= d / 2 + 45 && l.t0 <= t0 - 20 && l.t1 >= t1 + 20)) return null;
        const wide = lines.filter((l) => Math.abs(l.o - o) <= d / 2 + 90 && l.t0 > t0 - 70 && l.t1 < t1 + 70 && l.t1 - l.t0 >= 380);
        // 板のすぐ脇（25mm）にも同じ長さの線が並ぶものは、窓の枠・引き込む側の薄い壁
        type Ln = (typeof wide)[number];
        const plain = (p: Ln, r: Ln) => !wide.some((l) => l !== p && l !== r && l.o > p.o - 25 && l.o < r.o + 25 && Math.abs(l.t0 - r.t0) <= 60 && Math.abs(l.t1 - r.t1) <= 60);
        const capped = (o0: number, o1: number, at: number) => caps.some((c) => Math.abs(c.t - at) <= 45 && c.o0 <= o0 + 8 && c.o1 >= o1 - 8 && c.o0 >= o0 - 12 && c.o1 <= o1 + 12);
        /** 開いた開き戸の板（端から弧が出ている）が、この通りに重なっている */
        const swingLeaf = (a: number, b: number, at: number) => swings.some((s) => Math.abs(s.o - at) <= 90 && Math.min(Math.abs(s.t - a), Math.abs(s.t - b)) <= 90 && s.e.some((e) => Math.abs(e.o - at) <= 90 && Math.min(Math.abs(e.t - a), Math.abs(e.t - b)) <= 90));
        /** 戸の端から柱までの、縦枠の分 */
        const END = 130;
        const leaves: { t0: number; t1: number; o: number }[] = [];
        for (const l of wide)
          for (const m of wide) if (m.o - l.o >= 22 && m.o - l.o <= 46 && Math.abs(l.t0 - m.t0) <= 40 && Math.abs(l.t1 - m.t1) <= 40) {
              if (!plain(l, m)) continue;
              // 板は四角（端を結ぶ短い線がある）。ハンガーパイプ・棚の縁は 2 本線だけ
              if (!capped(l.o, m.o, Math.min(l.t0, m.t0)) && !capped(l.o, m.o, Math.max(l.t1, m.t1))) continue;
              if (swingLeaf(Math.min(l.t0, m.t0), Math.max(l.t1, m.t1), (l.o + m.o) / 2)) continue;
              leaves.push({ t0: Math.min(l.t0, m.t0), t1: Math.max(l.t1, m.t1), o: (l.o + m.o) / 2 });
            }
        // 柱から途中の枠まで壁になっている分を除いた、戸の入る幅
        const js = jambs(t0, t1);
        const wallUpTo = (p: number, q: number) => Math.min(coverage(fa, p, q), coverage(fb, p, q)) >= 0.9;
        let lo = Math.max(t0, ...js.filter((q) => t1 - q.t1 >= 480 && wallUpTo(t0, q.t0)).map((q) => q.t0));
        let hi = Math.min(t1, ...js.filter((q) => q.t0 - t0 >= 480 && wallUpTo(q.t1, t1)).map((q) => q.t1));
        // 柱のすぐ脇（60mm まで）の枠は柱に含める
        if (lo - t0 < 60) lo = t0;
        if (t1 - hi < 60) hi = t1;
        // 連動の戸は、板が少しずつずれて並ぶ
        const used: typeof leaves = [];
        const grow = (q: (typeof leaves)[number]) => {
          if (used.includes(q)) return;
          used.push(q);
          for (const r of leaves) if (Math.abs(r.o - q.o) <= 60 && Math.min(r.t1, q.t1) - Math.max(r.t0, q.t0) > -40 && Math.min(r.t1, q.t1) - Math.max(r.t0, q.t0) < Math.min(r.t1 - r.t0, q.t1 - q.t0) * 0.6) grow(r);
        };
        const start = leaves.find((q) => q.t0 - lo <= END || hi - q.t1 <= END);
        if (!start) return null;
        grow(start);
        const p0 = Math.min(...used.map((q) => q.t0));
        const p1 = Math.max(...used.map((q) => q.t1));
        // 戸 1 枚は 1.3m まで（それより長い板は、手すり・下がり壁）。同じ面に並ぶ板が戸になるのは、閉めると壁の面とそろう戸だけ
        // （壁の芯の上に一直線に並ぶ板は、ライン照明など）
        if (used.some((q) => q.t1 - q.t0 > 1300 || used.some((r) => r !== q && Math.abs(r.o - q.o) < 12 && Math.abs(q.o - o) < d / 2 - 12))) return null;
        if (hi - lo < 480 || p0 < lo - 70 || p1 > hi + 70) return null;
        const tight = (sg: number) => coverage(near.filter((l) => Math.abs((l.o - o) * sg - d / 2) <= 8).map((l) => [l.t0 - 3, l.t1 + 3] as [number, number]), lo, hi) >= 0.9;
        if (p1 - p0 >= (hi - lo) * 0.85) return tight(1) && tight(-1) ? null : [lo, hi];
        if (solid || p1 - p0 < (hi - lo) * 0.35) return null;
        const first = p0 - lo <= END;
        if (!first && hi - p1 > END) return null;
        // 引き込む壁: 板と反対の端から始まる面の線。連動の戸では、板の裏まで伸びている
        const rest: [number, number] = first ? [p1, hi] : [lo, p0];
        const pocket = near.filter((l) => Math.min(l.t1, rest[1]) - Math.max(l.t0, rest[0]) >= (rest[1] - rest[0]) * 0.85 && (first ? l.t1 >= hi - END && l.t0 > lo + 200 : l.t0 <= lo + END && l.t1 < hi - 200) && !leaves.some((q) => Math.abs(q.o - l.o) < 25 && Math.min(q.t1, l.t1) - Math.max(q.t0, l.t0) > 300));
        // 面の線が片側だけのときは、引き込んだ戸の破線がある所だけ
        const hidden = dashes.some((l) => Math.abs(l.o - o) <= d / 2 + 90 && Math.min(l.t1, rest[1]) - Math.max(l.t0, rest[0]) >= (rest[1] - rest[0]) * 0.6);
        if (pocket.length < (hidden ? 1 : 2)) return null;
        const at = first ? Math.min(...pocket.map((l) => l.t0)) : Math.max(...pocket.map((l) => l.t1));
        const out: [number, number] = first ? [lo, at] : [at, hi];
        return out[1] - out[0] >= 480 ? out : null;
      };
      const rowBits = bits.filter((q) => Math.abs(q.o - o) < d / 2 + 8);
      /** 断熱材の入った区間: 細かい線が、区間のほぼ全体に詰まっている（窓・戸の中には無い） */
      const stuffed = (t0: number, t1: number) => {
        const n = Math.max(2, Math.round((t1 - t0) / 60));
        const hit = new Set<number>();
        for (const q of rowBits) if (q.t > t0 + 5 && q.t < t1 - 5) hit.add(Math.floor(((q.t - t0) / (t1 - t0)) * n));
        return hit.size >= n * 0.8;
      };
      /** 開き戸の軌跡が、この区間を閉じている（吊元が片端、弧の端がもう片端の近く） */
      const swung = (t0: number, t1: number) =>
        swings.some((s) => {
          if (Math.abs(s.o - o) > d / 2 + 150 || t1 - t0 < s.r - 60 || t1 - t0 > s.r + 260) return false;
          const far = Math.abs(s.t - t0) < 230 ? t1 : Math.abs(s.t - t1) < 230 ? t0 : null;
          return far != null && s.e.some((e) => Math.abs(e.t - far) < 230 && Math.abs(e.o - s.o) < s.r * 0.3);
        });
      let cur: { t0: number; t1: number; k: number; lone?: boolean } | null = null;
      const flush = () => {
        // 1 本だけの柱も、窓・戸の線がどちらかの隣の骨組みまで続いていれば、窓と窓の間の壁
        if (cur && (cur.k >= 2 || cur.lone || cur.t1 - cur.t0 > d * 1.5)) runs.push({ a: { x: u.x * cur.t0 + n.x * o, y: u.y * cur.t0 + n.y * o }, b: { x: u.x * cur.t1 + n.x * o, y: u.y * cur.t1 + n.y * o }, depth: d });
        cur = null;
      };
      /** 隣の骨組みまでの間に、壁の面か窓・戸の線が続いているか */
      const linked = (t0: number, t1: number) => t1 - t0 <= 4200 && (inner(t0, t1) >= 2 || (Math.min(coverage(fa, t0, t1), coverage(fb, t0, t1)) >= 0.5 && Math.max(coverage(fa, t0, t1), coverage(fb, t0, t1)) >= 0.8));
      for (const m of row) {
        const t0 = m.t - m.half;
        const t1 = m.t + m.half;
        if (!cur) {
          cur = { t0, t1, k: 1 };
          continue;
        }
        const gap: number = t0 - cur.t1;
        const os = outsetSashRow(lines, o, d, cur.t1, t0);
        /** 柱から窓の枠までが壁か（すぐ脇か、壁の面の線が通っている） */
        const beside = (p: number, q: number) => q - p <= 150 || Math.max(coverage(fa, p, q), coverage(fb, p, q)) >= 0.8;
        // 芯の上にも線があるときは、壁より厚いか、帯の真ん中が壁の外にあるものだけ
        const out = (w: Sash) => w.o1 - w.o0 > d + 50 || Math.abs((w.o0 + w.o1) / 2 - o) > d / 2;
        if (os.length && (os.length > 1 || (beside(cur.t1, os[0].t0) && beside(os[0].t1, t0))) && ((inner(cur.t1, t0) < 2 && !sashBay(cur.t1, t0) && !(!painted && (swung(cur.t1, t0) || os.some((w) => w.t1 - w.t0 < 2400 || Math.abs((w.o0 + w.o1) / 2 - o) <= d / 2)))) || (painted && os.every(out)))) {
          // 窓の脇は、柱から窓の枠まで壁（方立も）
          const P = (t: number) => ({ x: u.x * t + n.x * o, y: u.y * t + n.y * o });
          for (const w of os) {
            cur.t1 = w.t0;
            cur.lone = true;
            flush();
            sashes.push({ a: P(w.t0), b: P(w.t1), depth: d, o0: w.o0 - o, o1: w.o1 - o });
            cur = { t0: w.t1, t1: w.t1, k: 1, lone: true };
          }
          cur.t1 = t1;
          continue;
        }
        if (sashBay(cur.t1, t0)) {
          cur.lone = true;
          flush();
          cur = { t0, t1, k: 1, lone: true };
          continue;
        }
        let solid: boolean = gap <= 30;
        if (!solid) {
          const ca = coverage(fa, cur.t1, t0);
          const cb = coverage(fb, cur.t1, t0);
          const lo = Math.min(ca, cb);
          const hi = Math.max(ca, cb);
          const k = inner(cur.t1, t0);
          solid = (gap <= 3700 && hi >= 0.6 && lo >= 0.3 && stuffed(cur.t1, t0)) || (gap > 400 && swung(cur.t1, t0) ? false : gap <= 520 ? hi >= 0.8 && lo >= 0.35 && k < 2 : gap <= (studStyle ? 1000 : 4000) && lo >= 0.85 && k < (studStyle ? 1 : 2));
        }
        const pan = panelBay(cur.t1, t0, solid);
        if (pan) {
          cur.t1 = pan[0];
          cur.lone = true;
          flush();
          cur = { t0: pan[1], t1, k: 1, lone: true };
          const P = (t: number) => ({ x: u.x * t + n.x * o, y: u.y * t + n.y * o });
          doors.push({ a: P(pan[0]), b: P(pan[1]), depth: d });
          continue;
        }
        const win: [number, number] | null = solid && gap > 400 && !(globalThis as { __NO_BAY_FRAME?: boolean }).__NO_BAY_FRAME ? framed(cur.t1, t0) : null;
        if (win) {
          cur.t1 = win[0];
          cur.lone = true;
          flush();
          cur = { t0: win[1], t1, k: 1, lone: true };
          continue;
        }
        if (solid) {
          cur.t1 = Math.max(cur.t1, t1);
          cur.k++;
        } else {
          const link = linked(cur.t1, t0);
          if (link) cur.lone = true;
          let from = t0;
          if (gap > 750 && gap <= 4200 && !(globalThis as { __NO_BAY_TRIM?: boolean }).__NO_BAY_TRIM) {
            // 柱と柱の間が、途中の枠まで壁・その先が戸: 両面の線が通り、中に戸や窓の線の無い側は壁に入れる
            const js = jambs(cur.t1, t0);
            const wallUpTo = (p: number, q: number) => q - p >= 100 && Math.min(coverage(fa, p, q), coverage(fb, p, q)) >= 0.9 && inner(p, q) === 0;
            const s0 = cur.t1;
            const L = js.filter((q) => t0 - q.t >= 480 && wallUpTo(s0, q.t0)).map((q) => q.t0);
            const R = js.filter((q) => q.t - s0 >= 480 && wallUpTo(q.t1, t0)).map((q) => q.t1);
            const l = L.length ? Math.max(...L) : s0;
            const r = R.length ? Math.min(...R) : t0;
            const pk = slidePocket(s0, t0);
            if (pk) {
              if (pk[0] <= s0) {
                cur.t1 = pk[1];
                cur.lone = true;
              } else from = pk[0];
            } else if (r - l >= 480) {
              if (l > s0) {
                cur.t1 = l;
                cur.lone = true;
              }
              from = r;
            }
          }
          flush();
          cur = { t0: from, t1, k: 1, lone: link || from < t0 };
        }
      }
      flush();
    }
  }
  return closeCorners(runs, segs);
}

/** 塗りの縁のうち、壁の面になれる長さ（300mm 以上）の合計 */
const fillLength = (page: PageMm) => page.segs.reduce((n, q) => n + (q.source === 'fill' && lenOf(q) >= 300 ? lenOf(q) : 0), 0);

/** 骨組みから読んだ壁（骨組みが少ない図面・壁を塗りで描いた図面は null） */
function frameOf(page: PageMm, doors: FrameRun[], sashes: FrameSash[]): FrameRun[] | null {
  const posts = findPosts(page.segs);
  if (posts.length < 12) return null;
  const studs = findStuds(page.segs);
  const members = [...posts, ...findBoxPosts(page.segs, posts), ...studs, ...findBoxStuds(page.segs, posts, studs), ...findWidePosts(page.segs, posts)];
  const fillLen = fillLength(page);
  // 塗りの縁が、柱 1 本あたり 1.5m より長い（柱・設備だけに塗りを使う CAD の図面は 0.3m ほど）
  // 間柱に斜線を入れず、四角だけで描く図面も同じ
  const painted = fillLen >= posts.length * 1500 || members.filter((m) => m.plain).length >= 60;
  const runs = framingRuns(page.segs, members, page.arcs, doors, sashes, painted);
  const total = runs.reduce((s, r) => s + Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y), 0);
  if (total < 12000) return null;
  // 壁を塗りで描いた図面は、塗りの輪郭がいちばん確かな壁。柱の印が付いていても、塗りのまま読む
  (globalThis as { __frameTrace?: string[] }).__frameTrace?.push(`p${page.pageIndex + 1} 柱 ${posts.length}・間柱 ${members.length - posts.length}・四角だけの柱 ${findBoxPosts(page.segs, posts).length}・壁 ${runs.length} 本 ${(total / 1000).toFixed(1)}m・塗り ${(fillLen / 1000).toFixed(0)}m`);
  if (fillLen < total) return runs;
  // 塗りの多い図面でも、塗りが壁のものとは限らない（タイル・植栽・家具・注記の塗り）。骨組みから読んだ壁の芯が塗りの中に無ければ、骨組みで読む。
  // 切り替え: globalThis.__NO_FRAME_FILL_INSIDE
  if ((globalThis as { __NO_FRAME_FILL_INSIDE?: boolean }).__NO_FRAME_FILL_INSIDE) return null;
  const share = filledShare(page.colorFills, page.fills, runs);
  (globalThis as { __frameTrace?: string[] }).__frameTrace?.push(`p${page.pageIndex + 1} 壁の芯が塗りの中にある割合 ${share.toFixed(2)}`);
  return share >= 0.5 ? null : runs;
}

/** 骨組みから読んだ壁の芯のうち、細長い塗り（壁の塗り。部屋・家具の広い塗りは数えない）の中を通る割合 */
export function filledShare(colorFills: { poly: Vec2[] }[], fills: { polygon: Vec2[]; color?: string }[], runs: FrameRun[]): number {
  const polys = [...colorFills.map((f) => f.poly), ...fills.filter((f) => f.color === '#000000').map((f) => f.polygon)].flatMap((poly) => {
    let area = 0;
    let round = 0;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length];
      area += (p.x * q.y - q.x * p.y) / 2;
      round += Math.hypot(q.x - p.x, q.y - p.y);
      [x0, y0, x1, y1] = [Math.min(x0, p.x), Math.min(y0, p.y), Math.max(x1, p.x), Math.max(y1, p.y)];
    });
    const wide = round ? (2 * Math.abs(area)) / round : 0;
    return wide >= 12 && wide <= 400 && Math.max(x1 - x0, y1 - y0) >= 60 ? [{ poly, x0, y0, x1, y1 }] : [];
  });
  let all = 0;
  let hit = 0;
  for (const r of runs) {
    const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const n = Math.floor(L / 200);
    const o = { x: (-(r.b.y - r.a.y) / L) * r.depth * 0.3, y: ((r.b.x - r.a.x) / L) * r.depth * 0.3 };
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const c = { x: r.a.x + (r.b.x - r.a.x) * t, y: r.a.y + (r.b.y - r.a.y) * t };
      all++;
      // 芯の線・通り芯に重ならないよう、芯の両側で見る
      if ([1, -1].every((k) => { const p = { x: c.x + o.x * k, y: c.y + o.y * k }; return polys.some((f) => p.x > f.x0 && p.x < f.x1 && p.y > f.y0 && p.y < f.y1 && pointInPolygon(p, f.poly)); })) hit++;
    }
  }
  return all ? hit / all : 0;
}

/** 同じページを読み直すときに、骨組みを探し直さないための覚え */
export type FrameMemo = { runs?: FrameRun[] | null; doors?: FrameRun[]; sashes?: FrameSash[] };

/** 柱の列から外れたサッシの線を、芯の上（壁の厚みの中）へ寄せる */
function sashOnRow(segs: Seg[], w: FrameSash): Seg[] {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const n = { x: -u.y, y: u.x };
  const at = (p: Vec2) => ({ t: (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, o: (p.x - w.a.x) * n.x + (p.y - w.a.y) * n.y });
  return segs.map((s) => {
    const p = at(s.a);
    const q = at(s.b);
    if ([p, q].some((e) => e.t < -70 || e.t > L + 70 || e.o < w.o0 - 5 || e.o > w.o1 + 5)) return s;
    const k = (w.depth - 20) / (w.o1 - w.o0);
    const to = (e: { t: number; o: number }) => {
      const o = (e.o - (w.o0 + w.o1) / 2) * k;
      return { x: w.a.x + u.x * e.t + n.x * o, y: w.a.y + u.y * e.t + n.y * o };
    };
    return { ...s, a: to(p), b: to(q) };
  });
}

/** 骨組みで描いた図面なら、壁を塗りの帯に置き換えたページを返す（そうでなければ null） */
export function framedPage(page: PageMm, memo: FrameMemo = {}): PageMm | null {
  if ((globalThis as { __NO_FRAMING_WALLS?: boolean }).__NO_FRAMING_WALLS || page.rasterMask) return null;
  if (memo.runs === undefined) memo.runs = frameOf(page, (memo.doors = []), (memo.sashes = []));
  const runs = memo.runs;
  if (!runs) return null;
  const bands = runs.map((r) => {
    const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y) || 1;
    const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
    return { r, L, u, n: { x: -u.y, y: u.x }, x0: Math.min(r.a.x, r.b.x) - 160, x1: Math.max(r.a.x, r.b.x) + 160, y0: Math.min(r.a.y, r.b.y) - 160, y1: Math.max(r.a.y, r.b.y) + 160 };
  });
  // 帯の中の線（柱・間柱・断熱材・下地・仕上げの線）は外す。帯より長く外へ続く線は、帯の外の部分だけ残す
  const segs: Seg[] = [];
  for (const s of page.segs) {
    let parts: [Vec2, Vec2][] = [[s.a, s.b]];
    const sx0 = Math.min(s.a.x, s.b.x);
    const sx1 = Math.max(s.a.x, s.b.x);
    const sy0 = Math.min(s.a.y, s.b.y);
    const sy1 = Math.max(s.a.y, s.b.y);
    for (const b of bands) {
      if (!parts.length) break;
      if (sx1 < b.x0 || sx0 > b.x1 || sy1 < b.y0 || sy0 > b.y1) continue;
      const next: [Vec2, Vec2][] = [];
      const A = b.r.a;
      const lim = b.r.depth / 2 + 45;
      for (const [p, q] of parts) {
        const tp = (p.x - A.x) * b.u.x + (p.y - A.y) * b.u.y;
        const tq = (q.x - A.x) * b.u.x + (q.y - A.y) * b.u.y;
        const op = Math.abs((p.x - A.x) * b.n.x + (p.y - A.y) * b.n.y);
        const oq = Math.abs((q.x - A.x) * b.n.x + (q.y - A.y) * b.n.y);
        const lo = Math.min(tp, tq);
        const hi = Math.max(tp, tq);
        if (op > lim || oq > lim || hi <= -5 || lo >= b.L + 5) {
          next.push([p, q]);
          continue;
        }
        const at = (t: number): Vec2 => (Math.abs(tq - tp) < 1e-6 ? p : { x: p.x + ((q.x - p.x) * (t - tp)) / (tq - tp), y: p.y + ((q.y - p.y) * (t - tp)) / (tq - tp) });
        if (lo < -30) next.push([at(lo), at(0)]);
        if (hi > b.L + 30) next.push([at(b.L), at(hi)]);
      }
      parts = next;
    }
    for (const [a, b] of parts) segs.push({ ...s, a, b });
  }
  // 塗りが壁のものではない図面: 残った塗り（タイル・家具・建具の板）の縁は、壁の塗りと紛れないように、ただの線として渡す
  const loose = page.segs.some((s) => s.source === 'fill') && !(globalThis as { __NO_FRAME_FILL_INSIDE?: boolean }).__NO_FRAME_FILL_INSIDE && fillLength(page) >= runs.reduce((n, r) => n + Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y), 0);
  if (loose) segs.forEach((s, i) => { if (s.source === 'fill') segs[i] = { a: s.a, b: s.b, width: 0.1, dashed: false, source: 'stroke' }; });
  for (const w of memo.sashes ?? []) segs.splice(0, segs.length, ...sashOnRow(segs, w));
  const polys = bands.map((b) => {
    const h = b.r.depth / 2;
    const c = (p: Vec2, k: number) => ({ x: p.x + b.n.x * h * k, y: p.y + b.n.y * h * k });
    return [c(b.r.a, 1), c(b.r.b, 1), c(b.r.b, -1), c(b.r.a, -1)];
  });
  for (const poly of polys) for (let i = 0; i < 4; i++) segs.push({ a: poly[i], b: poly[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: FRAME_WALL_COLOR });
  return {
    ...page,
    segs,
    arcs: page.arcs.filter((c) => !bands.some((b) => [c.p0, c.p3].every((p) => {
      const t = (p.x - b.r.a.x) * b.u.x + (p.y - b.r.a.y) * b.u.y;
      return t > -5 && t < b.L + 5 && Math.abs((p.x - b.r.a.x) * b.n.x + (p.y - b.r.a.y) * b.n.y) < b.r.depth / 2 + 45;
    }))),
    framed: [...new Set(runs.map((r) => Math.round(r.depth)))],
    ...(memo.doors?.length ? { framedDoors: memo.doors } : {}),
    ...(memo.sashes?.length ? { framedSashes: memo.sashes } : {}),
    fills: [...page.fills, ...polys.map((polygon) => ({ polygon, color: FRAME_WALL_COLOR }))],
    colorFills: [...page.colorFills, ...polys.map((poly) => ({ poly, color: FRAME_WALL_COLOR }))],
  };
}
