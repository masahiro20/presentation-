/**
 * 枕の四角が外形の線をまたぐベッドを読む。
 *
 * ARCHITREND の家具の記号には、ベッドを「外形の長方形の上に、枕（掛け布団の折り返し）の帯を重ねて」描くものがある。
 * 帯が外形の長い辺を隠すので、外形は閉じた長方形にならず、文脈読み（context.ts）は帯（奥行 250〜420・長さ 0.9〜1.9m）
 * だけを候補に挙げて、ベッドを読み落としていた（寝室にベッドが 1 台も無い）。
 * ここでは、寝室の種類の付かなかった帯の候補から、帯の長い辺に直角に付く長い線（1.2m 以上。ベッドの足側の辺）を探し、
 * 頭側の短い線と合わせて全長 1.85〜2.3m・幅 0.85〜1.9m になれば、ベッド（頭 = 帯の側）にする。
 */
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';

export interface PillowCand {
  cx: number;
  cy: number;
  w: number;
  h: number;
  roomId: string;
  kind?: string;
}

export interface PillowSeg {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
  source?: string;
}

const BED_ROOMS: RoomType[] = ['bedroom', 'kids', 'study', 'japanese', 'other'];

export function readPillowBeds(cands: PillowCand[], segs: PillowSeg[], rooms: Room[], existing: FurnitureItem[], level: number): { items: FurnitureItem[]; trace: string[]; drop: string[] } {
  const items: FurnitureItem[] = [];
  const trace: string[] = [];
  /** 読めたベッドの上にある、枕の帯を背もたれに読んだソファ（外す） */
  const drop: string[] = [];
  // `__NO_PILLOW_BEDS` で以前の動き（読まない）
  if ((globalThis as { __NO_PILLOW_BEDS?: boolean }).__NO_PILLOW_BEDS) return { items, trace, drop };
  let seq = 0;
  const done: Vec2[] = [];
  for (const c of cands) {
    if (c.kind) continue;
    const L = Math.max(c.w, c.h);
    const S = Math.min(c.w, c.h);
    if (S < 250 || S > 420 || L < 900 || L > 1900) continue;
    const room = rooms.find((r) => r.id === c.roomId) ?? rooms.find((r) => pointInPolygon({ x: c.cx, y: c.cy }, r.polygon));
    if (!room || !BED_ROOMS.includes(room.type)) continue;
    if (done.some((p) => Math.hypot(p.x - c.cx, p.y - c.cy) < 400)) continue;
    // 帯の長手 = ベッドの幅の向き（u）、直角 = ベッドの長さの向き（v）
    const vertical = c.h >= c.w;
    const U = (p: Vec2) => (vertical ? p.y - c.cy : p.x - c.cx);
    const V = (p: Vec2) => (vertical ? p.x - c.cx : p.y - c.cy);
    // 帯の長い辺から直角に出る線（u は帯の幅の中・片方の端が帯の辺から 60 以内）
    let foot = { len: 0, sign: 1 };
    const reach = { plus: [] as { u: number; len: number }[], minus: [] as { u: number; len: number }[] };
    for (const sg of segs) {
      if (sg.dashed || sg.source === 'fill') continue;
      const ua = U(sg.a);
      const ub = U(sg.b);
      if (Math.abs(ua - ub) > 12 || Math.abs(ua) > L / 2 + 40) continue;
      const va = V(sg.a);
      const vb = V(sg.b);
      const lo = Math.min(va, vb);
      const hi = Math.max(va, vb);
      if (Math.abs(lo - S / 2) <= 60 && hi - lo >= 80) reach.plus.push({ u: ua, len: hi - lo });
      if (Math.abs(hi + S / 2) <= 60 && hi - lo >= 80) reach.minus.push({ u: ua, len: hi - lo });
    }
    const longest = (l: { u: number; len: number }[]) => l.reduce((m, o) => Math.max(m, o.len), 0);
    foot = longest(reach.plus) >= longest(reach.minus) ? { len: longest(reach.plus), sign: 1 } : { len: longest(reach.minus), sign: -1 };
    if (foot.len < 1200) continue;
    const footSide = foot.sign > 0 ? reach.plus : reach.minus;
    const headSide = foot.sign > 0 ? reach.minus : reach.plus;
    // 足側の長い線が 2 本（ベッドの両側の辺）: 間 = ベッドの幅
    const sides = footSide.filter((o) => o.len >= foot.len - 80);
    const us = sides.map((o) => o.u);
    const width = Math.max(...us) - Math.min(...us);
    if (sides.length < 2 || width < 850 || width > 1900) continue;
    const head = Math.min(500, longest(headSide.filter((o) => o.len <= 500)));
    const total = head + S + foot.len;
    if (total < 1850 || total > 2300) continue;
    // 頭の端の中央（家具の基準点）と向き（inward = 頭から足へ）
    const uMid = (Math.max(...us) + Math.min(...us)) / 2;
    const vHead = -foot.sign * (S / 2 + head);
    const at = (u: number, v: number): Vec2 => (vertical ? { x: c.cx + v, y: c.cy + u } : { x: c.cx + u, y: c.cy + v });
    const origin = at(uMid, vHead);
    const inward = vertical ? { x: foot.sign, y: 0 } : { x: 0, y: foot.sign };
    const mid = at(uMid, vHead + (foot.sign * total) / 2);
    // すでに読めたベッドが同じ所にある
    if ([...existing, ...items].some((it) => it.kind === 'bed' && it.roomId === room.id && Math.hypot(it.x - origin.x, it.y - origin.y) < 900)) continue;
    if (!pointInPolygon(mid, room.polygon)) continue;
    const along = { x: inward.y, y: -inward.x };
    const rot = Math.round(((Math.atan2(along.y, along.x) * 180) / Math.PI + 360) % 360);
    items.push({ id: `pb${level}_${++seq}`, kind: 'bed', x: Math.round(origin.x), y: Math.round(origin.y), rot, roomId: room.id, w: +(width / 1000).toFixed(2) });
    done.push({ x: c.cx, y: c.cy });
    // 同じ部屋の、このベッドの上にあるソファ（枕の帯を背もたれに読んだもの）は外す
    for (const it of existing) {
      if (it.kind !== 'sofa' || it.roomId !== room.id || drop.includes(it.id)) continue;
      const d = { x: it.x - origin.x, y: it.y - origin.y };
      const v = d.x * inward.x + d.y * inward.y;
      const u = d.x * along.x + d.y * along.y;
      if (v > -200 && v < total + 200 && Math.abs(u) < width / 2 + 200) drop.push(it.id);
    }
    trace.push(`${level}F ${room.name}: 枕の帯 ${Math.round(S)}×${Math.round(L)} と足側の線 ${Math.round(foot.len)} → ベッド ${Math.round(width)}×${Math.round(total)}`);
  }
  return { items, trace, drop };
}
