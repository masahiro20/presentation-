/**
 * 流し・手洗いの記号と、洗面台・便器・洗濯機の取り違え（チケット 46）。
 *
 * 読む形（どれも図面の線だけを根拠にする）:
 *  1. 四角いボウル ＋ 縁をまたぐ水栓の細い四角（30×140〜180）→ 手洗い。水栓の側が壁
 *  2. 二重の四角（外 500〜700 角、内は 1 辺だけ外と重なる）→ 流し（洗濯流し）。重なる辺の反対側が水栓の台 = 壁の側
 *  3. 角の丸い槽（平行な 2 辺・丸い角・前の線）＋ 後ろの真ん中に水栓の細かい線 → 流し
 *  4. 斜めの台（長方形の 4 辺）の中に、ボウルの形（便器と同じ大きさの丸い記号）→ 造作の洗面台
 * 取り違えを外す形:
 *  5. ホール・便所の「手洗い」: 台の 4 辺がそろっていない（雲形の絵・戸の開き）／中にボウルが無い
 *  6. 洗濯機: 椅子の背の形の記号と同じ所
 */
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';
import { coverage, mergeAxisLines, type LineSeg } from './lineSofas';

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
/** ボウル 1 つ。back は水栓（壁）の側への向き */
export interface Basin extends Box {
  back: Vec2;
}
export interface BasinCand {
  cx: number;
  cy: number;
  w: number;
  h: number;
  roomId?: string;
  kind?: string;
}
export interface BasinResult {
  items: FurnitureItem[];
  trace: string[];
}

const off = (k: string) => !!(globalThis as Record<string, unknown>)[`__NO_${k}`];
const DIRS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const len = (s: LineSeg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const boxOf = (c: BasinCand): Box => ({ minX: c.cx - c.w / 2, maxX: c.cx + c.w / 2, minY: c.cy - c.h / 2, maxY: c.cy + c.h / 2 });
const inBox = (b: Box, p: Vec2, m = 0) => p.x >= b.minX - m && p.x <= b.maxX + m && p.y >= b.minY - m && p.y <= b.maxY + m;
const mid = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
/** 背の向き → 家具の rot（部屋側を向く） */
const rotOfBack = (back: Vec2) => {
  const inward = { x: -back.x, y: -back.y };
  return Math.round((((Math.atan2(-inward.x, inward.y) * 180) / Math.PI) % 360 + 360) % 360);
};

interface Ax {
  /** 線の位置（縦線なら x） */
  c: number;
  a: number;
  b: number;
}
/** 縦横の線（1 本ずつ。つながない） */
function axes(segs: LineSeg[], lo: number, hi: number): { h: Ax[]; v: Ax[] } {
  const h: Ax[] = [];
  const v: Ax[] = [];
  for (const s of segs) {
    if (s.dashed || s.source === 'fill') continue;
    const L = len(s);
    if (L < lo || L > hi) continue;
    if (Math.abs(s.a.y - s.b.y) < 3) h.push({ c: (s.a.y + s.b.y) / 2, a: Math.min(s.a.x, s.b.x), b: Math.max(s.a.x, s.b.x) });
    else if (Math.abs(s.a.x - s.b.x) < 3) v.push({ c: (s.a.x + s.b.x) / 2, a: Math.min(s.a.y, s.b.y), b: Math.max(s.a.y, s.b.y) });
  }
  return { h, v };
}
const sameSpan = (p: Ax, q: Ax, tol: number) => Math.abs(p.a - q.a) <= tol && Math.abs(p.b - q.b) <= tol;

/** 1. 四角いボウル ＋ 縁をまたぐ水栓の四角 */
export function faucetBowls(segs: LineSeg[]): Basin[] {
  if (off('FAUCET_BOWL')) return [];
  const small = axes(segs, 20, 210);
  const large = axes(segs, 190, 900);
  const out: Basin[] = [];
  for (const vertical of [true, false]) {
    // vertical: 水栓の長手が縦（ボウルの縁は横線）
    const along = (vertical ? small.v : small.h).filter((l) => l.b - l.a >= 100);
    const caps = (vertical ? small.h : small.v).filter((l) => l.b - l.a <= 80);
    const edges = (vertical ? large.h : large.v).filter((l) => l.b - l.a >= 380);
    const sides = vertical ? large.v : large.h;
    for (let i = 0; i < along.length; i++) {
      for (let j = 0; j < along.length; j++) {
        const p = along[i];
        const q = along[j];
        const T = q.c - p.c;
        if (T < 22 || T > 80 || !sameSpan(p, q, 5)) continue;
        const cap = (at: number) => caps.some((l) => Math.abs(l.c - at) <= 5 && Math.abs(l.a - p.c) <= 6 && Math.abs(l.b - q.c) <= 6);
        if (!cap(p.a) || !cap(p.b)) continue;
        const c = (p.c + q.c) / 2;
        for (const e of edges) {
          // 縁が水栓の途中を横切り、水栓は縁の真ん中あたり
          if (e.c < p.a + 20 || e.c > p.b - 20 || Math.abs((e.a + e.b) / 2 - c) > (e.b - e.a) * 0.15) continue;
          for (const f of edges) {
            const D = Math.abs(f.c - e.c);
            if (D < 190 || D > 540 || !sameSpan(e, f, 8)) continue;
            const s0 = Math.min(e.c, f.c);
            const s1 = Math.max(e.c, f.c);
            const side = (at: number) => sides.some((l) => Math.abs(l.c - at) <= 6 && l.a <= s0 + 8 && l.b >= s1 - 8);
            if (!side(e.a) || !side(e.b)) continue;
            const b: Box = vertical ? { minX: e.a, maxX: e.b, minY: s0, maxY: s1 } : { minX: s0, maxX: s1, minY: e.a, maxY: e.b };
            if (out.some((o) => Math.hypot(mid(o).x - mid(b).x, mid(o).y - mid(b).y) < 100)) continue;
            const sg = e.c > f.c ? 1 : -1;
            out.push({ ...b, back: vertical ? { x: 0, y: sg } : { x: sg, y: 0 } });
          }
        }
      }
    }
  }
  return out;
}

/** 2. 二重の四角の流し（×印のあるものは洗濯機パン・冷蔵庫） */
export function doubleSquareSinks(cands: BasinCand[], segs: LineSeg[]): Basin[] {
  const out: Basin[] = [];
  for (const o of cands) {
    if (Math.min(o.w, o.h) < 500 || Math.max(o.w, o.h) > 720 || Math.min(o.w, o.h) / Math.max(o.w, o.h) < 0.85) continue;
    const ob = boxOf(o);
    for (const n of cands) {
      if (n === o || Math.min(n.w, n.h) < 360 || Math.max(n.w, n.h) > 560) continue;
      const nb = boxOf(n);
      const gaps: [number, Vec2][] = [
        [nb.minX - ob.minX, { x: -1, y: 0 }],
        [ob.maxX - nb.maxX, { x: 1, y: 0 }],
        [nb.minY - ob.minY, { x: 0, y: -1 }],
        [ob.maxY - nb.maxY, { x: 0, y: 1 }],
      ];
      if (gaps.some(([d]) => d < -5)) continue;
      const shared = gaps.filter(([d]) => d <= 8);
      if (shared.length !== 1 || gaps.some(([d]) => d > 8 && d < 35)) continue;
      const open = shared[0][1];
      const wide = gaps.find(([, v]) => v.x === -open.x && v.y === -open.y)!;
      // 重なる辺の反対側がいちばん広い（水栓の台）
      if (wide[0] < 90 || gaps.some(([d]) => d > wide[0] + 1)) continue;
      // 中に斜めの線（×印）があれば流しではない
      if (segs.some((s) => len(s) > 200 && inBox(ob, s.a, 5) && inBox(ob, s.b, 5) && Math.min(Math.abs(s.a.x - s.b.x), Math.abs(s.a.y - s.b.y)) > 100)) continue;
      if (!out.some((b) => Math.hypot(mid(b).x - o.cx, mid(b).y - o.cy) < 200)) out.push({ ...ob, back: { x: -open.x, y: -open.y } });
    }
  }
  return out;
}

/** 3. 角の丸い槽 ＋ 後ろの真ん中の水栓 */
export function roundedBasins(segs: LineSeg[]): Basin[] {
  const solid = segs.filter((s) => !s.dashed && s.source !== 'fill' && len(s) <= 700);
  const ax = axes(solid, 230, 420);
  const out: Basin[] = [];
  for (const vertical of [true, false]) {
    const ls = vertical ? ax.v : ax.h;
    for (const p of ls) {
      for (const q of ls) {
        const G = q.c - p.c;
        if (G < 320 || G > 560 || !sameSpan(p, q, 12)) continue;
        const c = (p.c + q.c) / 2;
        const lat = (o: Vec2) => (vertical ? o.x : o.y) - c;
        const pos = (o: Vec2) => (vertical ? o.y : o.x);
        for (const sg of [1, -1]) {
          // sg: 前（丸い角と前の線）の向き。dep は前の端からの奥行（前が正）
          const end = sg > 0 ? Math.min(p.b, q.b) : Math.max(p.a, q.a);
          const back = sg > 0 ? Math.max(p.a, q.a) : Math.min(p.b, q.b);
          const D = Math.abs(end - back);
          const dep = (o: Vec2) => (pos(o) - end) * sg;
          const near = solid.filter((s) => [s.a, s.b].every((o) => Math.abs(lat(o)) <= G / 2 + 12 && dep(o) >= -D - 180 && dep(o) <= 115));
          if (near.length < 20) continue;
          const front = near.filter((s) => dep(s.a) >= 15 && dep(s.b) >= 15);
          const cover = front.filter((s) => Math.abs(dep(s.a) - dep(s.b)) < 12).reduce((t, s) => t + Math.abs(lat(s.a) - lat(s.b)), 0);
          if (cover < G * 0.5) continue;
          // 左右の丸い角: 端から前の線まで、短い線が続く
          const corner = (k: number) => near.filter((s) => len(s) < 60 && [s.a, s.b].every((o) => dep(o) >= -6 && lat(o) * k > G * 0.3)).length;
          if (corner(1) < 3 || corner(-1) < 3) continue;
          // 水栓: 後ろ半分の、真ん中 ±110 の短い線。それ以外の中身は空
          const faucet = near.filter((s) => len(s) < 80 && [s.a, s.b].every((o) => Math.abs(lat(o)) <= 110 && dep(o) < -D * 0.45));
          if (faucet.length < 10) continue;
          const other = near.filter((s) => {
            const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
            return Math.abs(lat(m)) > 110 && Math.abs(lat(m)) < G / 2 - 45 && dep(m) < -20 && dep(m) > -D + 60;
          });
          if (other.length > 4) continue;
          const b0 = Math.min(end + sg * 60, back);
          const b1 = Math.max(end + sg * 60, back);
          const b: Box = vertical ? { minX: p.c, maxX: q.c, minY: b0, maxY: b1 } : { minX: b0, maxX: b1, minY: p.c, maxY: q.c };
          if (out.some((o) => Math.hypot(mid(o).x - mid(b).x, mid(o).y - mid(b).y) < 200)) continue;
          out.push({ ...b, back: vertical ? { x: 0, y: -sg } : { x: -sg, y: 0 } });
        }
      }
    }
  }
  return out;
}

/** 4. 斜めの長方形（4 辺が線で、端どうしがつながる）。長手 900〜2,600・奥行 430〜720 */
export function tiltedCounters(segs: LineSeg[]): { corners: Vec2[]; L: number; S: number }[] {
  const tilt = segs.filter((s) => !s.dashed && s.source !== 'fill' && len(s) >= 430 && len(s) <= 2600 && Math.min(Math.abs(s.a.x - s.b.x), Math.abs(s.a.y - s.b.y)) > len(s) * 0.05);
  const same = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) <= 12;
  const next = (from: Vec2, not: LineSeg[]) => tilt.flatMap((s) => (not.includes(s) ? [] : same(s.a, from) ? [{ s, to: s.b }] : same(s.b, from) ? [{ s, to: s.a }] : []));
  const out: { corners: Vec2[]; L: number; S: number }[] = [];
  for (const s of tilt) {
    const L = len(s);
    if (L < 900) continue;
    for (const e of next(s.b, [s])) {
      const S = len(e.s);
      if (S > 720 || Math.abs((s.b.x - s.a.x) * (e.to.x - s.b.x) + (s.b.y - s.a.y) * (e.to.y - s.b.y)) > L * S * 0.03) continue;
      for (const f of next(e.to, [s, e.s])) {
        if (Math.abs(len(f.s) - L) > 15) continue;
        if (!next(f.to, [s, e.s, f.s]).some((g) => same(g.to, s.a))) continue;
        const corners = [s.a, s.b, e.to, f.to];
        const cx = corners.reduce((t, p) => t + p.x / 4, 0);
        const cy = corners.reduce((t, p) => t + p.y / 4, 0);
        if (!out.some((o) => Math.hypot(o.corners.reduce((t, p) => t + p.x / 4, 0) - cx, o.corners.reduce((t, p) => t + p.y / 4, 0) - cy) < 50)) out.push({ corners, L, S });
      }
    }
  }
  return out;
}

/** 台所の流しは台所の読み（context.ts・uKitchens.ts）に任せる */
const NO_BASIN: RoomType[] = ['ldk', 'kitchen', 'dining', 'bath', 'void', 'stairs'];

export function readBasins(segs: LineSeg[], rooms: Room[], cands: BasinCand[], bowlSyms: Vec2[], chairSyms: Vec2[], items: FurnitureItem[], level: number): BasinResult {
  const trace: string[] = [];
  let out = items;
  const bowls = faucetBowls(segs);

  // --- 6. 椅子の背の形と同じ所の洗濯機 ---
  if (!off('CHAIR_NOT_WASHER')) {
    out = out.filter((it) => {
      if (it.kind !== 'washer' || !it.id.startsWith('pc')) return true;
      const c = cands.find((o) => o.kind === 'washer' && inBox(boxOf(o), it, 60));
      if (!c || !chairSyms.some((s) => Math.hypot(s.x - c.cx, s.y - c.cy) < 80)) return true;
      trace.push(`${level}F 椅子の背の形と同じ所の洗濯機を外した`);
      return false;
    });
  }
  // --- 5. 台・ボウルの形の無い「手洗い」 ---
  if (!off('BASIN_CHECK')) {
    out = out.filter((it) => {
      const room = rooms.find((r) => r.id === it.roomId);
      if (it.kind !== 'washstand' || !it.id.startsWith('pc') || !room || (room.type !== 'hall' && room.type !== 'toilet')) return true;
      const c = cands.find((o) => o.kind === 'washstand' && inBox(boxOf(o), it, 60));
      if (!c) return true;
      const why = notBasin(boxOf(c), segs, cands, c);
      if (!why) return true;
      trace.push(`${level}F ${room.name}: 手洗いを外した（${why}）`);
      return false;
    });
  }

  const found: { b: Basin; what: string }[] = bowls.map((b) => ({ b, what: '四角いボウルと水栓' }));
  if (!off('SLOP_SINK')) found.push(...doubleSquareSinks(cands, segs).map((b) => ({ b, what: '二重の四角の流し' })));
  if (!off('ROUND_BASIN')) found.push(...roundedBasins(segs).map((b) => ({ b, what: '角の丸い槽と水栓' })));
  let seq = 0;
  for (const { b, what } of found) {
    const c = mid(b);
    const room = rooms.find((r) => pointInPolygon(c, r.polygon));
    if (!room || NO_BASIN.includes(room.type)) continue;
    // もう読めている洗面台・キッチンの中のボウル
    if (out.some((it) => (it.kind === 'washstand' || it.kind === 'kitchen' || it.kind === 'washer') && covers(it, c))) continue;
    // ボウルの載る台（同じ向きに長い四角）があれば、その長さの造作の台
    const horiz = b.back.y !== 0;
    const top = cands
      .filter((o) => {
        const ob = boxOf(o);
        const L = horiz ? o.w : o.h;
        const S = horiz ? o.h : o.w;
        return L >= 700 && L <= 2600 && S >= 380 && S <= 760 && inBox(ob, { x: b.minX, y: b.minY }, 10) && inBox(ob, { x: b.maxX, y: b.maxY }, 10) && !(o.kind && o.kind !== 'washstand');
      })
      .sort((p, q) => p.w * p.h - q.w * q.h)[0];
    const t = top ? boxOf(top) : b;
    const edge: Vec2 = { x: b.back.x > 0 ? t.maxX : b.back.x < 0 ? t.minX : mid(t).x, y: b.back.y > 0 ? t.maxY : b.back.y < 0 ? t.minY : mid(t).y };
    // 背を部屋の壁まで下げる（ボウルの後ろ 350 以内の壁。壁芯から 60 手前）
    const wall = wallBehind(room, edge, b.back);
    const back = wall == null || wall > 350 ? 0 : Math.max(0, wall - 60);
    // 台の中のボウルの位置（並びの向き = 背を後ろにして右）
    const r = (rotOfBack(b.back) * Math.PI) / 180;
    const bowlOff = +(((c.x - mid(t).x) * Math.cos(r) + (c.y - mid(t).y) * Math.sin(r)) / 1000).toFixed(2);
    const w = top ? (horiz ? top.w : top.h) : Math.max(500, (horiz ? b.maxX - b.minX : b.maxY - b.minY) + 60);
    out = [...out, { id: `pn${level}_${++seq}`, kind: 'washstand', x: Math.round(edge.x + b.back.x * back), y: Math.round(edge.y + b.back.y * back), rot: rotOfBack(b.back), roomId: room.id, w: +(w / 1000).toFixed(2), ...(top ? { washStyle: 'custom' as const, bowls: [bowlOff] } : {}) }];
    trace.push(`${level}F ${room.name}: ${what} → 流し・手洗い`);
  }

  // --- 4. 斜めの台 ---
  if (!off('TILT_BASIN')) {
    for (const t of tiltedCounters(segs)) {
      const n = bowlSyms.filter((p) => pointInPolygon(p, t.corners)).length;
      if (!n) continue;
      const c = { x: t.corners.reduce((s, p) => s + p.x / 4, 0), y: t.corners.reduce((s, p) => s + p.y / 4, 0) };
      const room = rooms.find((r) => pointInPolygon(c, r.polygon));
      if (!room || NO_BASIN.includes(room.type)) continue;
      if (out.some((it) => it.kind === 'washstand' && Math.hypot(it.x - c.x, it.y - c.y) < 900)) continue;
      // 長手の 2 辺のうち、部屋の壁に近い方が背
      const [a, b, d, e] = t.corners;
      const m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const m2 = { x: (d.x + e.x) / 2, y: (d.y + e.y) / 2 };
      const dist = (p: Vec2) => Math.min(...room.polygon.map((q, i) => distPointSegment(p, q, room.polygon[(i + 1) % room.polygon.length])));
      const back = dist(m1) <= dist(m2) ? m1 : m2;
      if (dist(back) > 250) continue;
      const u = { x: (back.x - c.x) / (t.S / 2), y: (back.y - c.y) / (t.S / 2) };
      out = [...out, { id: `pn${level}_${++seq}`, kind: 'washstand', washStyle: 'custom', x: Math.round(back.x), y: Math.round(back.y), rot: rotOfBack(u), roomId: room.id, w: +(t.L / 1000).toFixed(2) }];
      trace.push(`${level}F ${room.name}: 斜めの台 ${Math.round(t.S)}×${Math.round(t.L)} の中にボウル ${n} → 造作の洗面台`);
    }
  }
  return { items: out, trace };
}

/** 家具（背の中央・rot）の平面の範囲に点が入るか */
function covers(it: FurnitureItem, p: Vec2): boolean {
  const r = (it.rot * Math.PI) / 180;
  const u = (p.x - it.x) * Math.cos(r) + (p.y - it.y) * Math.sin(r);
  const v = -(p.x - it.x) * Math.sin(r) + (p.y - it.y) * Math.cos(r);
  const half = ((it.drawnLen ?? it.len ?? it.w ?? 0.7) * 1000) / 2 + 80;
  return Math.abs(u) <= half && v >= -150 && v <= (it.kind === 'kitchen' ? (it.d ?? 0) * 1000 + 700 : 750);
}

/** 背の向きにある、いちばん近い部屋の外形（壁芯）までの距離 */
function wallBehind(room: Room, p: Vec2, dir: Vec2): number | null {
  let best: number | null = null;
  room.polygon.forEach((a, i) => {
    const b = room.polygon[(i + 1) % room.polygon.length];
    const [c0, c1, at, lo, hi] = dir.x ? [a.x, b.x, p.y, a.y, b.y] : [a.y, b.y, p.x, a.x, b.x];
    if (Math.abs(c0 - c1) > 5 || at < Math.min(lo, hi) || at > Math.max(lo, hi)) return;
    const d = (c0 - (dir.x ? p.x : p.y)) * (dir.x || dir.y);
    if (d > -60 && (best == null || d < best)) best = d;
  });
  return best;
}

/** 手洗いの台に見えない理由（見えるなら null） */
function notBasin(b: Box, segs: LineSeg[], cands: BasinCand[], self: BasinCand): string | null {
  const mine = segs.filter((s) => !s.dashed && s.source !== 'fill' && inBox(b, s.a, 60) && inBox(b, s.b, 60));
  const { h, v } = mergeAxisLines(mine);
  const sides = [coverage(h, b.minY, b.minX, b.maxX, 25), coverage(h, b.maxY, b.minX, b.maxX, 25), coverage(v, b.minX, b.minY, b.maxY, 25), coverage(v, b.maxX, b.minY, b.maxY, 25)];
  // 角の丸い台もあるので、向かい合う 2 辺のどちらかの組が半分以上あればよい
  if (Math.min(sides[0], sides[1]) < 0.5 && Math.min(sides[2], sides[3]) < 0.5) return '台の外形の線が無い';
  const S = Math.min(self.w, self.h);
  const rect = cands.some((o) => o !== self && Math.min(o.w, o.h) >= S * 0.4 && Math.max(o.w, o.h) <= 1000 && o.w * o.h < self.w * self.h * 0.85 && inBox(b, { x: o.cx - o.w / 2, y: o.cy - o.h / 2 }, 15) && inBox(b, { x: o.cx + o.w / 2, y: o.cy + o.h / 2 }, 15));
  if (rect) return null;
  // 丸いボウル: 台の中の短い線の、広がりが奥行の 4 割以上（中に収まるもの）
  const short = mine.filter((s) => len(s) < 120 && inBox(b, s.a, -10) && inBox(b, s.b, -10));
  // 両端がほかの線につながる線だけ（斜めの破線のかけらは輪にならない）
  const joined = (p: Vec2, s: LineSeg) => short.some((q) => q !== s && [q.a, q.b].some((r) => Math.hypot(r.x - p.x, r.y - p.y) < 6));
  const pts = short.filter((s) => Math.min(Math.abs(s.a.x - s.b.x), Math.abs(s.a.y - s.b.y)) > 0.5 && joined(s.a, s) && joined(s.b, s)).flatMap((s) => [s.a, s.b]);
  if (pts.length >= 12) {
    const wx = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
    const wy = Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y));
    if (Math.min(wx, wy) >= S * 0.4) return null;
  }
  return '中にボウルの形が無い';
}

/** 便所の部屋の、壁を背にした長い「椅子」の記号（細かい線で描いた便器）。読めた便器が無い部屋だけ */
export function readDetailToilets(syms: { x: number; y: number; w: number; h: number }[], segs: LineSeg[], rooms: Room[], items: FurnitureItem[], level: number): BasinResult {
  const trace: string[] = [];
  if (off('DETAIL_TOILET')) return { items, trace };
  let out = items;
  for (const room of rooms) {
    if (room.type !== 'toilet' || out.some((it) => it.kind === 'toilet' && it.roomId === room.id)) continue;
    for (const s of syms) {
      const L = Math.max(s.w, s.h);
      const S = Math.min(s.w, s.h);
      if (L < 600 || L > 800 || S < 340 || S > 560 || L / S < 1.25 || !pointInPolygon(s, room.polygon)) continue;
      const horiz = s.w > s.h;
      const b: Box = { minX: s.x - s.w / 2, maxX: s.x + s.w / 2, minY: s.y - s.h / 2, maxY: s.y + s.h / 2 };
      if (segs.filter((q) => inBox(b, q.a, 20) && inBox(b, q.b, 20)).length < 40) continue;
      const hit = DIRS.filter((d) => (d.x !== 0) === horiz)
        .map((d) => {
          const p = { x: s.x + (d.x * s.w) / 2, y: s.y + (d.y * s.h) / 2 };
          return { d, p, w: wallBehind(room, p, d) ?? 9e9 };
        })
        .sort((p, q) => p.w - q.w)[0];
      if (hit.w > 220) continue;
      out = [...out, { id: `pn${level}_t${room.id}`, kind: 'toilet', x: Math.round(hit.p.x), y: Math.round(hit.p.y), rot: rotOfBack(hit.d), roomId: room.id }];
      trace.push(`${level}F ${room.name}: 壁を背にした細かい記号 ${Math.round(S)}×${Math.round(L)} → 便器`);
      break;
    }
  }
  return { items: out, trace };
}

const WASH_WORD = /洗濯機|乾燥機|乾太|ドラム/;
/** 「洗濯機」「乾太くん」と書いた枠は、部屋に 1 台の決まりで外れていても置く（並んだ洗濯機と乾燥機） */
export function readWasherWords(cands: BasinCand[], texts: { str: string; x: number; y: number }[], items: FurnitureItem[], level: number): BasinResult {
  const trace: string[] = [];
  if (off('WASHER_WORDS')) return { items, trace };
  let out = items;
  let seq = 0;
  for (const c of cands) {
    if (c.kind !== 'washer') continue;
    const b = boxOf(c);
    const t = texts.find((q) => WASH_WORD.test(q.str.normalize('NFKC')) && inBox(b, q));
    if (!t || out.some((it) => it.kind === 'washer' && inBox(b, it, 60))) continue;
    // 隣の、もう置いた洗濯機と同じ向き・同じ壁に並べる
    const mate = out.find((it) => it.kind === 'washer' && it.roomId === c.roomId);
    if (!mate) continue;
    const r = (mate.rot * Math.PI) / 180;
    const back = { x: Math.round(Math.sin(r)), y: Math.round(-Math.cos(r)) };
    out = [...out, { ...mate, id: `pn${level}_w${++seq}`, x: Math.round(back.x ? c.cx + (back.x * c.w) / 2 : c.cx), y: Math.round(back.y ? c.cy + (back.y * c.h) / 2 : c.cy) }];
    trace.push(`${level}F 枠の字「${t.str}」→ 洗濯機・乾燥機`);
  }
  return { items: out, trace };
}
