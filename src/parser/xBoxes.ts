/**
 * ×印の入った四角（家電の置き場）を、部屋の名前と隣の物から読む。
 *
 * ARCHITREND の初回プランは、洗濯機・乾燥機・冷蔵庫を「0.6〜0.9m 角の四角に対角線 2 本（実線か破線）」で描く。
 * 形の読み（symbols.ts の xbox）は部屋の種類だけで決めていたので、
 *   パントリー（storage）の冷蔵庫 →「この部屋には無いはず」で落ちる、
 *   ランドリー（other）の洗濯機・乾燥機 → 冷蔵庫、洗濯機と乾燥機の 2 台 → 1 台、
 *   0.8m 角・破線の×印 → 記号として拾えず、隣の流しの四角が「洗濯機」
 * になっていた（12 邸の見比べで 9 邸）。
 * ここでは、×印の四角（形の読みの xbox ＋ 対角線のある正方形の候補）を集め、
 *   部屋の名前がランドリー・脱衣・洗面・洗濯・リネン、または種類が washroom → 洗濯機（乾燥機と 2 台まで）
 *   部屋の名前がパントリー・キッチン・給湯・LDK・DK、または種類が ldk / kitchen / dining → 冷蔵庫（キッチン 1 つに 1 台。近いもの）
 *   ホール・物入など → キッチンの記号から 3.5m 以内なら冷蔵庫。それ以外は決めない
 * にする。×印のある部屋で、×印の無い所に置かれた洗濯機・冷蔵庫（形だけで決めたもの）は外す。
 * 浴室の×印（ユニットバスの洗い場）・屋外は読まない。
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';

export interface XBoxRect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  kind?: string;
}

export interface XBoxSeg {
  a: Vec2;
  b: Vec2;
  source?: string;
}

export interface XBoxResult {
  items: FurnitureItem[];
  trace: string[];
}

const WASH_NAME = /ランドリ|洗濯|脱衣|洗面|リネン|ユーティリティ|家事/;
const FOOD_NAME = /パントリ|pantry|食品|キッチン|給湯|LDK|DK|台所|厨房/i;

/** 四角の中に、対角線が 2 本とも描かれているか（実線・破線。各対角線の 35% 以上が線で覆われている） */
export function hasCross(r: XBoxRect, segs: XBoxSeg[]): boolean {
  const x0 = r.cx - r.w / 2;
  const x1 = r.cx + r.w / 2;
  const y0 = r.cy - r.h / 2;
  const y1 = r.cy + r.h / 2;
  const diag = Math.hypot(r.w, r.h);
  const cover = (p: Vec2, q: Vec2) => {
    const ux = (q.x - p.x) / diag;
    const uy = (q.y - p.y) / diag;
    let sum = 0;
    for (const s of segs) {
      if (s.source === 'fill') continue;
      if (Math.min(s.a.x, s.b.x) < x0 - 20 || Math.max(s.a.x, s.b.x) > x1 + 20 || Math.min(s.a.y, s.b.y) < y0 - 20 || Math.max(s.a.y, s.b.y) > y1 + 20) continue;
      const da = Math.abs((s.a.x - p.x) * uy - (s.a.y - p.y) * ux);
      const db = Math.abs((s.b.x - p.x) * uy - (s.b.y - p.y) * ux);
      if (da > 35 || db > 35) continue;
      sum += Math.abs((s.b.x - s.a.x) * ux + (s.b.y - s.a.y) * uy);
    }
    return sum;
  };
  return cover({ x: x0, y: y0 }, { x: x1, y: y1 }) >= diag * 0.35 && cover({ x: x0, y: y1 }, { x: x1, y: y0 }) >= diag * 0.35;
}

/**
 * @param boxes 形の読みで拾った×印の四角（symbols.ts の xbox）
 * @param cands 文脈読みの長方形の候補（種類の付いていない正方形のうち、対角線のあるものを足す）
 * @param existing 読めている家具（×印に重なる洗濯機・冷蔵庫は置き直す。×印の無い所の洗濯機・冷蔵庫は外す）
 */
export function readXBoxes(boxes: XBoxRect[], cands: XBoxRect[], segs: XBoxSeg[], rooms: Room[], existing: FurnitureItem[], level: number): XBoxResult {
  const trace: string[] = [];
  // `__NO_XBOX_ROOMS` で以前の動き（部屋の種類だけで決める・候補の×印は読まない）
  if ((globalThis as { __NO_XBOX_ROOMS?: boolean }).__NO_XBOX_ROOMS) return { items: existing, trace };
  const all: XBoxRect[] = [];
  const add = (r: XBoxRect) => {
    if (!all.some((o) => Math.hypot(o.cx - r.cx, o.cy - r.cy) < 300)) all.push(r);
  };
  for (const b of boxes) add(b);
  for (const c of cands) {
    const L = Math.max(c.w, c.h);
    const S = Math.min(c.w, c.h);
    if (c.kind && c.kind !== 'washer' && c.kind !== 'fridge') continue;
    if (L < 550 || L > 950 || S / L < 0.7) continue;
    if (hasCross(c, segs)) add(c);
  }
  if (!all.length) return { items: existing, trace };
  const roomAt = (p: Vec2) => rooms.find((r) => pointInPolygon(p, r.polygon));
  const kitchens = existing.filter((it) => it.kind === 'kitchen');
  const kitchenDist = (r: XBoxRect) => Math.min(Infinity, ...kitchens.map((k) => Math.hypot(k.x - r.cx, k.y - r.cy)));
  type Hit = { r: XBoxRect; room: Room; kind: 'washer' | 'fridge' };
  const hits: Hit[] = [];
  for (const r of all) {
    const room = roomAt({ x: r.cx, y: r.cy });
    if (!room || ['bath', 'balcony', 'terrace', 'porch', 'garage', 'void', 'stairs', 'toilet', 'entrance'].includes(room.type)) continue;
    const name = room.name.normalize('NFKC');
    let kind: Hit['kind'] | null = null;
    if (WASH_NAME.test(name) || room.type === 'washroom') kind = 'washer';
    else if (FOOD_NAME.test(name) || ['ldk', 'kitchen', 'dining'].includes(room.type)) kind = 'fridge';
    else if (kitchenDist(r) <= 3500) kind = 'fridge';
    if (!kind) continue;
    hits.push({ r, room, kind });
  }
  // 冷蔵庫はキッチン 1 つに 1 台（いちばん近いもの。5m 以内）。キッチンが読めていない階は、名前で決まったもの 1 台。
  // 洗濯機は部屋ごとに 2 台まで（洗濯機と乾燥機）
  const fridges = hits.filter((h) => h.kind === 'fridge');
  const keep = new Set<Hit>();
  for (const k of kitchens) {
    const near = fridges.filter((h) => !keep.has(h) && Math.hypot(k.x - h.r.cx, k.y - h.r.cy) <= 5000).sort((a, b) => Math.hypot(k.x - a.r.cx, k.y - a.r.cy) - Math.hypot(k.x - b.r.cx, k.y - b.r.cy))[0];
    if (near) keep.add(near);
  }
  if (!kitchens.length && fridges.length) keep.add(fridges[0]);
  const washByRoom = new Map<Room, Hit[]>();
  for (const h of hits) if (h.kind === 'washer') washByRoom.set(h.room, [...(washByRoom.get(h.room) ?? []), h]);
  for (const list of washByRoom.values()) for (const h of list.slice(0, 2)) keep.add(h);
  const onBox = (it: FurnitureItem) => all.some((r) => Math.abs(it.x - r.cx) <= r.w / 2 + 150 && Math.abs(it.y - r.cy) <= r.h / 2 + 150);
  const boxRooms = new Map<string, Set<string>>();
  for (const h of keep) boxRooms.set(h.room.id, new Set([...(boxRooms.get(h.room.id) ?? []), h.kind]));
  const out = existing.filter((it) => {
    if (it.kind !== 'washer' && it.kind !== 'fridge') return true;
    // ×印の上の物は置き直す。×印のある部屋の、×印の無い所の同じ種類は外す（流しの四角を洗濯機と読んだもの）
    if (onBox(it)) return false;
    if (it.roomId && boxRooms.get(it.roomId)?.has(it.kind)) {
      trace.push(`${level}F ×印の無い所の ${it.kind} を外した（同じ部屋に×印の四角がある）`);
      return false;
    }
    return true;
  });
  const edgeOf = (room: Room) => (p: Vec2) => {
    let d = Infinity;
    for (let i = 0; i < room.polygon.length; i++) d = Math.min(d, distPointSegment(p, room.polygon[i], room.polygon[(i + 1) % room.polygon.length]));
    return d;
  };
  const sidesOf = (h: Hit) => {
    const { r } = h;
    const edge = edgeOf(h.room);
    return [
      { inward: { x: 0, y: 1 }, p: { x: r.cx, y: r.cy - r.h / 2 }, S: r.w },
      { inward: { x: 0, y: -1 }, p: { x: r.cx, y: r.cy + r.h / 2 }, S: r.w },
      { inward: { x: 1, y: 0 }, p: { x: r.cx - r.w / 2, y: r.cy }, S: r.h },
      { inward: { x: -1, y: 0 }, p: { x: r.cx + r.w / 2, y: r.cy }, S: r.h },
    ]
      .map((s) => ({ ...s, d: edge(s.p) }))
      .sort((a, b) => a.d - b.d);
  };
  const kept = hits.filter((h) => keep.has(h));
  let seq = 0;
  for (const h of kept) {
    const { r, room } = h;
    // 壁にいちばん近い辺を背にする。並んだ 2 台（洗濯機と乾燥機）は、どちらも壁に付いている同じ向きにそろえる
    const sides = sidesOf(h);
    let s = sides[0];
    const mate = kept.find((o) => o !== h && o.room === room && o.kind === h.kind);
    if (mate) {
      const ms = sidesOf(mate);
      const common = sides.find((a) => a.d <= sides[0].d + 120 && ms.some((b) => b.inward.x === a.inward.x && b.inward.y === a.inward.y && b.d <= ms[0].d + 120));
      if (common) s = common;
    }
    const along = { x: s.inward.y, y: -s.inward.x };
    const rot = Math.round(((Math.atan2(along.y, along.x) * 180) / Math.PI + 360) % 360);
    out.push({ id: `px${level}_${++seq}`, kind: h.kind, x: Math.round(s.p.x), y: Math.round(s.p.y), rot, roomId: room.id, w: +(Math.min(0.85, s.S / 1000)).toFixed(2) });
    trace.push(`${level}F ${room.name}: ×印の四角 ${Math.round(r.w)}×${Math.round(r.h)} → ${h.kind === 'washer' ? '洗濯機' : '冷蔵庫'}`);
  }
  return { items: out, trace };
}
