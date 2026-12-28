/**
 * 直角でない角（斜めの壁の L 字の取り合い）を、図面どおりのとがった留めの角にする。
 *
 * 3D の壁は壁芯に厚みを付けた箱なので、直角でない角では外側にくさび形のすき間が残る。以前はそこへ壁の厚みの丸柱を立てて埋めていて、
 * 図面ではとがっている角が丸く見え、窓の脇や低い手すり壁の角に丸い柱が立っていた。
 * ここでは、角で終わる 2 本の端を壁芯の交点へそろえ（closeSlantCorners）、外側のくさびを
 * 「交点・それぞれの壁の外の面・外の面どうしの交点（留めの先）」の四角で埋める（miterKite。面を張るのは 3D の側）。
 * 直交の角は wallCorners.ts、R 壁の弦どうしは 3D の曲面が受け持つ。globalThis.__NO_SLANT_CORNERS = true で元の丸柱に戻る
 */
import { isArcChord } from './arcWalls';
import type { Floor, Opening, Vec2, Wall } from './types';

/** 元の丸柱に戻す切り替えが入っているか */
export const slantCornersOff = () => !!(globalThis as { __NO_SLANT_CORNERS?: boolean }).__NO_SLANT_CORNERS;
/** 直角・まっすぐとみなす範囲（sin・cos）。3° まで */
const SQUARE = 0.0524;
/** 留めの先を、壁の半分の厚みの何倍まで延ばすか。これより鋭い角（約 23° 未満）は丸柱のまま */
const MITER_MAX = 5;

export interface SlantEnd {
  w: Wall;
  end: 'a' | 'b';
  /** 角から壁の胴体へ向かう向き */
  d: Vec2;
}
export interface SlantCorner {
  /** 壁芯の交点 */
  p: Vec2;
  /** 角の外側（180° より広い側）を挟む 2 本。e1 から左回り（x→y の向き）に外側を回ると e2 */
  e1: SlantEnd;
  e2: SlantEnd;
}

interface Geo {
  w: Wall;
  L: number;
  u: Vec2;
  h: number;
}
const geo = (w: Wall): Geo => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  return { w, L, u: L > 0 ? { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L } : { x: 1, y: 0 }, h: w.thickness / 2 };
};
const usable = (g: Geo) => !isArcChord(g.w) && g.L >= Math.max(220, g.w.thickness * 1.6);
const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
const slanted = (g: Geo, v: Geo) => Math.abs(cross(g.u, v.u)) > SQUARE && Math.abs(g.u.x * v.u.x + g.u.y * v.u.y) > SQUARE;
/** 点 p の、壁に沿った位置（a から）と、壁芯からの距離 */
const along = (g: Geo, p: Vec2) => (p.x - g.w.a.x) * g.u.x + (p.y - g.w.a.y) * g.u.y;
const away = (g: Geo, p: Vec2) => Math.abs(-(p.x - g.w.a.x) * g.u.y + (p.y - g.w.a.y) * g.u.x);

/** 壁芯どうしの交点 */
function meet(g: Geo, v: Geo): Vec2 {
  const t = cross({ x: v.w.a.x - g.w.a.x, y: v.w.a.y - g.w.a.y }, v.u) / cross(g.u, v.u);
  return { x: g.w.a.x + g.u.x * t, y: g.w.a.y + g.u.y * t };
}

/** 壁 g は交点 p のところで終わっているか（どちらの端か）。通り過ぎていれば（袖壁など）'through'、届いていなければ null */
function endAt(g: Geo, p: Vec2, reach: number): 'a' | 'b' | 'through' | null {
  const t = along(g, p);
  if (t < -reach || t > g.L + reach) return null;
  if (t <= reach && t <= g.L / 2) return 'a';
  if (t >= g.L - reach && t > g.L / 2) return 'b';
  return 'through';
}

/** 角の 2 本。取り合いの点に集まるすべての壁の向きを見て、いちばん広い（180° を超える）あきを挟む 2 本が直角でないときだけ */
export function slantCorners(walls: Wall[]): SlantCorner[] {
  if (slantCornersOff()) return [];
  const gs = walls.map(geo).filter(usable);
  const out: SlantCorner[] = [];
  for (let i = 0; i < gs.length; i++)
    for (let j = i + 1; j < gs.length; j++) {
      const g = gs[i];
      const v = gs[j];
      if (!slanted(g, v)) continue;
      const p = meet(g, v);
      const reach = g.h + v.h + 60;
      const eg = endAt(g, p, reach);
      const ev = endAt(v, p, reach);
      if (!eg || !ev || eg === 'through' || ev === 'through') continue;
      if (out.some((c) => Math.hypot(c.p.x - p.x, c.p.y - p.y) < Math.max(g.h, v.h))) continue;
      // この点に集まる壁の端。通り抜けている壁があれば、角ではなく突き当たり
      const ends: SlantEnd[] = [];
      let through = false;
      for (const k of gs) {
        const own = k === g ? eg : k === v ? ev : null;
        const e = own ?? (away(k, p) <= k.h + 20 ? endAt(k, p, k.h + 40) : null);
        if (!e) continue;
        if (e === 'through') through = true;
        else ends.push({ w: k.w, end: e, d: e === 'a' ? k.u : { x: -k.u.x, y: -k.u.y } });
      }
      if (through) continue;
      const ang = (e: SlantEnd) => Math.atan2(e.d.y, e.d.x);
      ends.sort((a, b) => ang(a) - ang(b));
      for (let q = 0; q < ends.length; q++) {
        const e1 = ends[q];
        const e2 = ends[(q + 1) % ends.length];
        const open = (ang(e2) - ang(e1) + Math.PI * 4) % (Math.PI * 2);
        // e1 → e2 の間が 180° より広い所が、角の外側
        if (open <= Math.PI + 0.05) continue;
        if ((e1.w !== g.w && e1.w !== v.w) || (e2.w !== g.w && e2.w !== v.w)) continue;
        const c = { p, e1, e2 };
        if (miterKite(c)) out.push(c);
      }
    }
  return out;
}

export interface Kite {
  /** 交点・e1 の外の面・留めの先・e2 の外の面（面は壁の側へ lap だけ重ねる） */
  p: Vec2;
  f1: Vec2;
  tip: Vec2;
  f2: Vec2;
  /** 外の面は、壁の a→b の左（+1: 向き (−uy, ux)）か右（−1）か */
  s1: 1 | -1;
  s2: 1 | -1;
}

/** 外側のくさびを埋める四角。壁の面から inset だけ細く作るとき（基礎）は inset、壁の面へ重ねる長さは lap。鋭すぎる角は null */
export function miterKite(c: SlantCorner, inset = 0, lap = 0): Kite | null {
  const { p } = c;
  const d1 = c.e1.d;
  const d2 = c.e2.d;
  const h1 = c.e1.w.thickness / 2 - inset;
  const h2 = c.e2.w.thickness / 2 - inset;
  // e1 から左回りに外側へ出る向きの法線、e2 はその逆回り
  const n1 = { x: -d1.y, y: d1.x };
  const n2 = { x: d2.y, y: -d2.x };
  const den = cross(d1, d2);
  if (Math.abs(den) < SQUARE / 2) return null;
  // p + n1·h1 + d1·t = p + n2·h2 + d2·s
  const t = cross({ x: n2.x * h2 - n1.x * h1, y: n2.y * h2 - n1.y * h1 }, d2) / den;
  const tip = { x: p.x + n1.x * h1 + d1.x * t, y: p.y + n1.y * h1 + d1.y * t };
  if (Math.hypot(tip.x - p.x, tip.y - p.y) > MITER_MAX * Math.max(h1, h2)) return null;
  return {
    p,
    f1: { x: p.x + n1.x * h1 + d1.x * lap, y: p.y + n1.y * h1 + d1.y * lap },
    tip,
    f2: { x: p.x + n2.x * h2 + d2.x * lap, y: p.y + n2.y * h2 + d2.y * lap },
    s1: c.e1.end === 'a' ? 1 : -1,
    s2: c.e2.end === 'a' ? -1 : 1,
  };
}

/**
 * 斜めの取り合いで、端が相手の壁の箱に届かず止まっている壁・通り過ぎている角の壁を、壁芯の交点へそろえる。変える所が無ければ同じ Floor。
 *  - 角（L 字）: 2 本とも交点まで（延ばす・縮める）
 *  - 突き当たり（T 字）: 端が相手の箱に届いていないときだけ交点まで延ばす
 */
export function closeSlantCorners<T extends Pick<Floor, 'walls' | 'openings'>>(f: T): T {
  if (slantCornersOff()) return f;
  const move = new Map<string, { a: number; b: number }>();
  const put = (g: Geo, end: 'a' | 'b', p: Vec2) => {
    const grow = end === 'a' ? -along(g, p) : along(g, p) - g.L;
    if (Math.abs(grow) < 0.5 || g.L + grow < 200) return;
    const cur = move.get(g.w.id) ?? { a: 0, b: 0 };
    if (cur[end]) return;
    cur[end] = grow;
    move.set(g.w.id, cur);
  };
  const done = new Set<string>();
  for (const c of slantCorners(f.walls))
    for (const e of [c.e1, c.e2]) {
      put(geo(e.w), e.end, c.p);
      done.add(`${e.w.id}:${e.end}`);
    }
  const gs = f.walls.map(geo).filter(usable);
  for (const g of gs)
    for (const end of ['a', 'b'] as const) {
      if (done.has(`${g.w.id}:${end}`)) continue;
      const e = end === 'a' ? g.w.a : g.w.b;
      for (const v of gs) {
        if (v === g || !slanted(g, v)) continue;
        const p = meet(g, v);
        if (endAt(g, p, g.h + v.h + 60) !== end || endAt(v, p, v.h) !== 'through') continue;
        // 端の中心が相手の箱の手前（面との間が 1mm 以上あいている）で止まっている
        const short = end === 'a' ? -along(g, p) : along(g, p) - g.L;
        if (short > 0 && away(v, e) > v.h + 1) put(g, end, p);
      }
    }
  if (!move.size) return f;
  const walls = f.walls.map((w) => {
    const m = move.get(w.id);
    if (!m) return w;
    const { u } = geo(w);
    return { ...w, a: m.a ? { x: w.a.x - u.x * m.a, y: w.a.y - u.y * m.a } : w.a, b: m.b ? { x: w.b.x + u.x * m.b, y: w.b.y + u.y * m.b } : w.b };
  });
  // 開口の位置は a 点からの距離なので、a 側を動かした壁はそのぶん送る
  const openings = f.openings.map((o: Opening) => {
    const d = move.get(o.wallId)?.a;
    return d ? { ...o, t0: o.t0 + d, t1: o.t1 + d } : o;
  });
  return { ...f, walls, openings };
}

/**
 * 取り合いの点 p に立てる半径 r の丸柱が、壁の箱と留めの角（slantCorners）の中に隠れきっているか（= 立てなくてよい）。
 * 斜めの壁の突き当たり・2 本に分かれて続く壁の継ぎ目などは、もう隙間が無い
 */
export function slantJointClosed(corners: SlantCorner[], walls: Wall[], p: Vec2, r: number): boolean {
  if (slantCornersOff()) return false;
  // 留めの角は、2 本の外の面がそのまま合っている。丸柱は薄い方の壁の面から外へ出るだけ
  if (corners.some((c) => Math.hypot(c.p.x - p.x, c.p.y - p.y) < 40)) return true;
  const gs = walls.filter((w) => !isArcChord(w)).map(geo).filter((g) => away(g, p) < g.h + r && along(g, p) > -r && along(g, p) < g.L + r);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const q = { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r };
    if (gs.some((g) => away(g, q) <= g.h + 1 && along(g, q) >= -1 && along(g, q) <= g.L + 1)) continue;
    return false;
  }
  return true;
}
