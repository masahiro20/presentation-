/**
 * コの字・向かい合わせの造作キッチン（チケット 46）。
 *
 * 文脈読み（context.ts）は「閉じた長方形」の台だけをキッチンの候補にするので、流しの台・コンロの台・食卓の台が
 * 1 本の外形でつながった造作キッチン（コの字）を読み落としていた。
 * 図面の根拠: キッチンの読めていない居室に、壁ぎわのコンロの丸（3 つ以上）と、通路を挟んで壁に平行な台の中の流しの四角がある。
 * 今のモデルで表せる形（Ⅱ型 = 壁側にコンロの台、向かいに流しの台）にし、つなぎの台は造作のカウンターにする。
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { coverage, mergeAxisLines, type LineSeg } from './lineSofas';
import type { BasinCand, BasinResult, Box } from './basinSymbols';

export function readUKitchens(segs: LineSeg[], rooms: Room[], cands: BasinCand[], burners: Box[], items: FurnitureItem[], level: number): BasinResult {
  const trace: string[] = [];
  // `__NO_U_KITCHEN` で以前の動き（読まない）
  if ((globalThis as { __NO_U_KITCHEN?: boolean }).__NO_U_KITCHEN) return { items, trace };
  let out = items;
  for (const room of rooms) {
    if (!['ldk', 'kitchen', 'dining', 'living'].includes(room.type) || out.some((it) => it.kind === 'kitchen')) continue;
    const rings = burners.map((b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })).filter((p) => pointInPolygon(p, room.polygon));
    const group = rings.map((p) => rings.filter((q) => Math.abs(q.x - p.x) <= 520 && Math.abs(q.y - p.y) <= 520)).sort((p, q) => q.length - p.length)[0] ?? [];
    if (group.length < 3) continue;
    const stove = { x: avg(group.map((p) => p.x)), y: avg(group.map((p) => p.y)) };
    // コンロの後ろの壁（部屋の外形の縦横の辺。壁芯から 60 手前を面とする）
    const walls = room.polygon.flatMap((a, i) => {
      const b = room.polygon[(i + 1) % room.polygon.length];
      const vertical = Math.abs(a.x - b.x) < 5;
      if (!vertical && Math.abs(a.y - b.y) >= 5) return [];
      const at = vertical ? stove.y : stove.x;
      const [lo, hi] = vertical ? [Math.min(a.y, b.y), Math.max(a.y, b.y)] : [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const d = vertical ? stove.x - a.x : stove.y - a.y;
      return at < lo || at > hi || Math.abs(d) > 700 ? [] : [{ vertical, sgn: Math.sign(d), face: (vertical ? a.x : a.y) + Math.sign(d) * 60, d: Math.abs(d) }];
    });
    const wall = walls.sort((p, q) => p.d - q.d)[0];
    if (!wall) continue;
    const { vertical, sgn, face } = wall;
    const pos = (p: Vec2) => ((vertical ? p.x : p.y) - face) * sgn; // 壁からの距離
    const t = (p: Vec2) => (vertical ? p.y : p.x); // 壁に沿う位置
    const at = (c: number) => face + c * sgn;
    const { h, v } = mergeAxisLines(segs.filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) < 6000)); // 通り芯は見ない
    const par = vertical ? v : h;
    const cross = vertical ? h : v;
    for (const c of cands) {
      const p = { x: c.cx, y: c.cy };
      const Ls = vertical ? c.h : c.w; // 流しは台に沿って長い
      const Ds = vertical ? c.w : c.h;
      if (c.kind || Ls < 550 || Ls > 950 || Ds < 330 || Ds > 560 || !pointInPolygon(p, room.polygon)) continue;
      if (pos(p) < 1500 || pos(p) > 2900 || Math.abs(t(p) - t(stove)) > 1500) continue;
      // 流しを挟む台の前後の線（流しの長さをほぼ覆う）
      const edges = par.map((l) => ({ l, p: (l.c - face) * sgn })).filter((e) => e.l.a <= t(p) - Ls / 2 && e.l.b >= t(p) + Ls / 2);
      const inner = edges.filter((e) => e.p <= pos(p) - Ds / 2 - 40 && e.p >= pos(p) - 700).sort((a, b) => b.p - a.p)[0];
      const outer = edges.filter((e) => e.p >= pos(p) + Ds / 2 + 40 && e.p <= pos(p) + 700).sort((a, b) => a.p - b.p)[0];
      if (!inner || !outer) continue;
      const depth = outer.p - inner.p;
      const aisle = inner.p - 650;
      if (depth < 600 || depth > 1150 || aisle < 600 || aisle > 1700) continue;
      const Li = outer.l.b - outer.l.a;
      if (Li < 1400 || Li > 3400) continue;
      // コンロの台: 壁から通路の手前までの、壁に直角な線で区切られた範囲
      const cuts = cross.map((l) => l.c).filter((k) => coverage(cross, k, at(80), at(640), 12) >= 0.95);
      const front = edges.concat(par.map((l) => ({ l, p: (l.c - face) * sgn }))).find((e) => e.p >= 550 && e.p <= 750 && e.l.a <= t(stove) - 200 && e.l.b >= t(stove) + 200);
      const lo = Math.max(...cuts.filter((k) => k < t(stove) - 200), t(stove) - 900, front?.l.a ?? -Infinity);
      const hi = Math.min(...cuts.filter((k) => k > t(stove) + 200), t(stove) + 900, front?.l.b ?? Infinity);
      const mid = (outer.l.a + outer.l.b) / 2;
      const centre = (inner.p + outer.p) / 2;
      const n: Vec2 = vertical ? { x: sgn, y: 0 } : { x: 0, y: sgn };
      const a: Vec2 = { x: n.y, y: -n.x };
      const rotOf = (u: Vec2) => Math.round((((Math.atan2(u.y, u.x) * 180) / Math.PI) % 360 + 360) % 360);
      const along = (k: number) => ((k - mid) * (vertical ? a.y : a.x)) / 1000;
      const xy = (k: number, d: number): Vec2 => (vertical ? { x: Math.round(at(d)), y: Math.round(k) } : { x: Math.round(k), y: Math.round(at(d)) });
      const backOff = +along((lo + hi) / 2).toFixed(2);
      const stoveOff = +along(t(stove)).toFixed(2);
      out = [
        ...out,
        {
          id: `pn${level}_k1`,
          kind: 'kitchen',
          ...xy(mid, 0),
          rot: rotOf(a),
          roomId: room.id,
          kitchenType: 'two',
          d: +(centre / 1000).toFixed(2),
          len: +Math.min(3.4, Math.max(2.3, (Li + 500) / 1000)).toFixed(2),
          drawnLen: +(Li / 1000).toFixed(2),
          backLen: +((hi - lo) / 1000).toFixed(2),
          backOff,
          stoveOff,
          stoveSide: stoveOff >= backOff ? 'right' : 'left',
          fridge: 'none',
        },
      ];
      trace.push(`${level}F ${room.name}: 壁ぎわのコンロの丸 ${group.length} と、向かいの台 ${Math.round(depth)}×${Math.round(Li)} の流し → Ⅱ型`);
      // つなぎの台: 流しの台の端から壁まで続く、奥行 500〜1,000 の台（内側の線 far・外側の線 near の 2 本）
      for (const end of [outer.l.a, outer.l.b]) {
        const s = end === outer.l.a ? 1 : -1;
        if (coverage(cross, end, at(80), at(inner.p), 15) < 0.9) continue;
        const inn = end === outer.l.a ? inner.l.a : inner.l.b;
        const D = (inn - end) * s;
        if (D < 500 || D > 1000 || coverage(cross, inn, at(600), at(inner.p), 15) < 0.85) continue;
        // 背は台所の側（内側の線）、部屋の側を向く
        const inward: Vec2 = vertical ? { x: 0, y: -s } : { x: -s, y: 0 };
        out = [...out, { id: `pn${level}_k2`, kind: 'builtin', variant: 'counter', ...xy(inn, inner.p / 2), rot: rotOf({ x: inward.y, y: -inward.x }), roomId: room.id, w: +(inner.p / 1000).toFixed(2), d: +(D / 1000).toFixed(2) }];
        trace.push(`${level}F ${room.name}: 流しの台と壁をつなぐ台 ${Math.round(D)}×${Math.round(inner.p)} → 造作のカウンター`);
      }
      break;
    }
  }
  return { items: out, trace };
}

const avg = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
