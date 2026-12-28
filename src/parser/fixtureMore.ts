/**
 * 設備の点数の読み（parser/fixtureRead.ts）の、部屋の名前・線の途切れで落ちていたものの決まり。
 *  - 部屋の名前に頼らない手洗い: 区切りがつながった広い部屋・階段の脇・吹抜と読まれた所でも、台の中にボウルの形がそろっていれば洗面
 *  - 小さな流し（SK）: 幅 45〜70cm の箱の中に槽が 1 つ
 *  - 丸い腰掛け: 中に何も描いていない真円は、洗面ボウルではない（店舗・その他の部屋）
 *  - 洗面ボウルと同じ所の、×印の無い「洗濯機」
 *  - 読めている洗面カウンターの上の、×印も字も無い「洗濯機」
 * 切り替え: __NO_WASHER_ON_COUNTER / __NO_BASIN_ANYROOM / __NO_SMALL_SINK / __NO_STOOL_BASIN / __NO_BOWL_OVER_WASHER / __NO_PLAIN_TUB
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import type { Hit } from './fixtureScore';

const off = (k: string) => !!(globalThis as Record<string, unknown>)[`__NO_${k}`];
const topLen = (h: Hit) => (h.top ? h.top[1] - h.top[0] : 0);
const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);

/** 名前からは水まわりの無い部屋か（階段・吹抜・LDK。区切りがつながって、そう呼ばれているだけのことがある） */
export const basinAnyRoom = (r: Room): boolean => !off('BASIN_ANYROOM') && ['ldk', 'dining', 'living', 'stairs', 'void'].includes(r.type);

/**
 * 上の部屋で採ってよい手洗いか。台所の流しと紛れるので、台は 2.1m まで・台所の設備から 2.5m 以上離れ、
 * LDK では台所がもう読めている（流しがほかにある）ときだけ
 */
export function basinInAnyRoom(h: Hit, room: Room, items: FurnitureItem[], stoves: Vec2[]): boolean {
  const L = topLen(h);
  if (!h.firm || (h.shape ?? 0) < 6.2 || !h.small || L < 700 || L > 2100 || h.along < 330) return false;
  // 読めたキッチンは、背の壁から d だけ前に台がある。背と台の両方から離れていること
  const kitchens = items.filter((it) => it.kind === 'kitchen').flatMap((it) => {
    const r = (it.rot * Math.PI) / 180;
    const d = (it.d ?? 0) * 1000;
    return [{ x: it.x, y: it.y }, { x: it.x - Math.sin(r) * d, y: it.y + Math.cos(r) * d }];
  });
  if ([...kitchens, ...stoves].some((p) => dist(p, h.c) < 2500)) return false;
  return room.type === 'stairs' || room.type === 'void' || kitchens.length > 0;
}

/** 小さな流し（SK）: 幅 45〜70cm の箱の中に、箱より小さい槽が 1 つ。洗濯・脱衣の部屋だけ */
export function smallSink(h: Hit, room: Room): boolean {
  if (off('SMALL_SINK') || room.type !== 'washroom' || !h.firm || (h.shape ?? 0) < 5 || h.small !== 1 || (h.curve ?? 1) > 0.2 || h.depth > h.along * 0.8) return false;
  // 箱そのものが輪郭として読めた（中に槽）か、槽の前に箱の縁の線がある
  return h.nest ? h.along >= 450 && h.along <= 700 : topLen(h) >= 450 && topLen(h) <= 700 && h.along >= 300;
}

/** 中に何も描いていない真円（腰掛け・置物）。洗面の部屋・便所・ホールでは、簡単に描いた丸いボウルのことがあるので見ない */
export const isStool = (h: Hit, room: Room): boolean => !off('STOOL_BASIN') && room.type === 'other' && !h.small && !h.nest && (h.curve ?? 0) > 0.7 && Math.abs(h.along - h.depth) < h.along * 0.06;

/** 台の中のボウルと水栓の形がそろっている（同じ所の、×印の線が無い「洗濯機」は読み違い） */
export const bowlOverWasher = (h: Hit): boolean => !off('BOWL_OVER_WASHER') && h.score >= 7.4 && !!h.firm && (h.small ?? 0) >= 3 && topLen(h) >= 700;

/** 名前のあるユニットバスの、角の丸みの無い浴槽の四角（ほかに浴槽が読めていないときだけ） */
export const plainTub = (h: Hit): boolean => !off('PLAIN_TUB') && h.score >= 6 && (h.ring ?? 0) >= 0.95 && h.along >= 1250 && h.along <= 1650 && h.depth >= 600 && h.depth <= 900;

/** 読めている洗面カウンター（長さ 1m 以上）の上の、×印も「洗濯機」などの字も無い四角か（流し・ボウルを洗濯機と当てたもの） */
export function onBasinCounter(h: Hit, room: Room, items: FurnitureItem[]): boolean {
  if (off('WASHER_ON_COUNTER') || h.cross || h.word) return false;
  return items.some((it) => {
    if (it.kind !== 'washstand' || it.roomId !== room.id || (it.w ?? 0) < 1) return false;
    const r = (it.rot * Math.PI) / 180;
    const u = (h.c.x - it.x) * Math.cos(r) + (h.c.y - it.y) * Math.sin(r);
    const v = -(h.c.x - it.x) * Math.sin(r) + (h.c.y - it.y) * Math.cos(r);
    return Math.abs(u) <= (it.w! * 1000) / 2 && v >= 0 && v <= 600;
  });
}
