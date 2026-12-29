/**
 * 真ん中に短い目盛りの付いた引戸の板。
 *
 * 他社の CAD では、閉まった片引戸・上吊り戸を「1 本の線（板）＋その真ん中を直角に横切る短い線」で描く。板が 1 本線なので
 * 四角の板（outsetDoors.ts）にも、壁の途切れの中の 2 本線（窓・引戸）にも当たらず、通り口が「建具なし」のままか、開口ごと抜けていた。
 *
 * 決まり: 長さ 500〜1400mm の実線を、長さ 50〜215mm の短い線が、板の中ほど（35〜65%）で、短い線の真ん中どうしで横切る。
 * 両端に丸の付いた印（passMarks.ts）は、線の長さ（200〜950mm）と丸で別に読む。切り替え: globalThis.__NO_TICK_LEAF
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

/** 目盛りの長さ (mm)。これより長いものは寸法線・棚板 */
const TICK_MIN = 50;
const TICK_MAX = 215;

/** 向き u・直角 n の座標での板。t = 目盛りの位置 */
export interface TickLeaf { o: number; t0: number; t1: number; t: number }

export function tickLeaves(segs: readonly Seg[], u: Vec2, n: Vec2): TickLeaf[] {
  if ((globalThis as { __NO_TICK_LEAF?: boolean }).__NO_TICK_LEAF) return [];
  const leaves: { o: number; t0: number; t1: number }[] = [];
  const cross: { o0: number; o1: number; t: number }[] = [];
  const ticks = new Map<number, { o: number; t: number }[]>();
  for (const s of segs) {
    if (s.source !== 'stroke' || s.dashed) continue;
    const [ta, tb] = [s.a.x * u.x + s.a.y * u.y, s.b.x * u.x + s.b.y * u.y];
    const [oa, ob] = [s.a.x * n.x + s.a.y * n.y, s.b.x * n.x + s.b.y * n.y];
    const [dt, dn] = [Math.abs(ta - tb), Math.abs(oa - ob)];
    if (dn <= 3 && dt >= 500 && dt <= 1400) leaves.push({ o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
    else if (dt <= 3 && dn >= 12) cross.push({ o0: Math.min(oa, ob), o1: Math.max(oa, ob), t: (ta + tb) / 2 });
  }
  cross.sort((p, q) => p.t - q.t);
  cross.forEach((c, i) => {
    if (c.o1 - c.o0 < TICK_MIN || c.o1 - c.o0 > TICK_MAX) return;
    // 一点鎖線の 1 節（同じ通りに、すき間をあけて線が続く）は目盛りではない
    for (const d of [-1, 1]) for (let j = i + d; j >= 0 && j < cross.length && Math.abs(cross[j].t - c.t) <= 3; j += d) if (cross[j].o0 > c.o1 - 2 ? cross[j].o0 < c.o1 + 60 : cross[j].o1 < c.o0 + 2 && cross[j].o1 > c.o0 - 60) return;
    const k = Math.round((c.o0 + c.o1) / 200);
    (ticks.get(k) ?? ticks.set(k, []).get(k)!).push({ o: (c.o0 + c.o1) / 2, t: c.t });
  });
  return leaves.flatMap((l) => {
    const L = l.t1 - l.t0;
    const k = Math.round(l.o / 100);
    const on = [k - 1, k, k + 1].flatMap((i) => ticks.get(i) ?? []).filter((c) => Math.abs(c.o - l.o) <= 20 && c.t > l.t0 + 40 && c.t < l.t1 - 40);
    // 目盛りは 1 本だけ（目地・棚の割り付け・定規の目盛りは何本も並ぶ）
    const at = on.filter((c, i) => on.findIndex((q) => Math.abs(q.t - c.t) < 12) === i);
    if (at.length !== 1 || at[0].t < l.t0 + L * 0.35 || at[0].t > l.t1 - L * 0.35) return [];
    return [{ ...l, t: at[0].t }];
  });
}

/** 開口（壁 a から u の向きへ t0〜t1）を、目盛りの付いた板がふさいでいるか。half = 壁の厚みの半分 */
export function hasTickLeaf(segs: readonly Seg[], a: Vec2, u: Vec2, t0: number, t1: number, half: number): boolean {
  const n = { x: -u.y, y: u.x };
  const [ta, oa] = [a.x * u.x + a.y * u.y, a.x * n.x + a.y * n.y];
  const w = t1 - t0;
  return w >= 500 && w <= 1500 && tickLeaves(segs, u, n).some((l) => {
    const [p, q] = [l.t0 - ta, l.t1 - ta];
    return Math.abs(l.o - oa) <= half + 90 && Math.min(q, t1) - Math.max(p, t0) >= w * 0.75 && q - p <= w * 1.35 && Math.abs(l.t - ta - (t0 + t1) / 2) <= w * 0.15;
  });
}

/**
 * 開き戸の閉じた位置の真ん中を横切る短い目盛り。返す関数は、吊元 c から弧の端 e までの真ん中（±60mm、壁の厚みの向きに 100mm まで）に
 * 目盛りが、真ん中どうしで直角に掛かっているか。両側に出る長さが違う線（枠・壁の小口）は数えない。切り替え: globalThis.__NO_DOOR_TICK
 */
export function doorTicks(segs: readonly Seg[]): ((c: Vec2, e: Vec2) => boolean) | undefined {
  if ((globalThis as { __NO_DOOR_TICK?: boolean }).__NO_DOOR_TICK) return undefined;
  const ticks = segs.flatMap((s) => {
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    return s.source === 'stroke' && !s.dashed && L >= TICK_MIN && L <= TICK_MAX ? [{ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2, ux: (s.b.x - s.a.x) / L, uy: (s.b.y - s.a.y) / L }] : [];
  });
  return (c, e) => {
    const L = Math.hypot(e.x - c.x, e.y - c.y);
    if (L < 500 || L > 1200) return false;
    const u = { x: (e.x - c.x) / L, y: (e.y - c.y) / L };
    const near = ticks.filter((k) => Math.abs(k.ux * u.x + k.uy * u.y) < 0.12 && Math.abs(-(k.x - c.x) * u.y + (k.y - c.y) * u.x) <= 100);
    const at = near.map((k) => (k.x - c.x) * u.x + (k.y - c.y) * u.y).filter((t) => t > L * 0.15 && t < L * 0.85);
    // 目盛りは真ん中に 1 か所だけ（目地・段鼻の並びではない）
    return at.length > 0 && at.every((t) => Math.abs(t - L / 2) <= 60);
  };
}
