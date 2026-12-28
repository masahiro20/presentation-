/**
 * 丸い手洗いのボウル（二重の輪）
 *
 * 実施図では、トイレの隅やホールの台に置く丸い手洗いを、縁と槽の 2 本の円だけで描く。四角いボウル・水栓の細かい線・便器のような
 * だ円ではないので、どの読み方にもかからず、手洗いが 3D に出ていなかった。
 *
 * 決まり: 同じ中心の円が 2 本（外の直径 270〜540、縁の幅 8〜50）、部屋の壁から半径＋20cm 以内（床の真ん中の丸は、椅子・テーブル・照明）。
 * 円の中に字のあるもの（煙感知器・建具の番号）は使わない。切り替え: globalThis.__NO_RING_BASIN
 */
import { distPointSegment, pointInPolygon } from '../core/geometry';
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import type { Arc, Seg } from './walls';
import { findCircles, findLoops } from './context';

export interface RingBowl extends Vec2 {
  d: number;
}

/** 手洗いを置く部屋（LDK・個室の丸は、椅子・テーブル・観葉植物とまぎれる） */
const BASIN_ROOMS: RoomType[] = ['toilet', 'washroom', 'hall', 'entrance'];
const MIN_D = 270;
const MAX_D = 540;
/** 縁の幅（直径の差） */
const MIN_RIM = 16;
const MAX_RIM = 100;

/** 二重の輪。円は、つながった短い線（折れ線の円）と、円弧（曲線の円）のどちらで描いてあってもよい */
export function ringBowls(segs: Seg[], arcs: Arc[]): RingBowl[] {
  // 1. 折れ線の円
  const rings = findLoops(segs, MIN_D - MAX_RIM, MAX_D, 300)
    .map((l) => ({ x: (l.minX + l.maxX) / 2, y: (l.minY + l.maxY) / 2, d: Math.max(l.maxX - l.minX, l.maxY - l.minY), s: Math.min(l.maxX - l.minX, l.maxY - l.minY), round: l.round }))
    .filter((r) => r.round >= 0.75 && r.s >= r.d * 0.94);
  const out: RingBowl[] = rings
    .filter((r) => r.d >= MIN_D && rings.some((q) => Math.hypot(q.x - r.x, q.y - r.y) <= 15 && r.d - q.d >= MIN_RIM && r.d - q.d <= MAX_RIM))
    .map(({ x, y, d }) => ({ x, y, d }));
  // 2. 円弧の円: 同じ中心の弧の端が、2 つの半径に分かれている
  for (const c of findCircles(arcs, MIN_D / 2 - MAX_RIM / 2, MAX_D / 2 + 10)) {
    const near = arcs.filter((a) => [a.p0, a.p3].every((q) => Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - c.r) < MAX_RIM / 2 + 10));
    const rad = near.map((a) => (Math.hypot(a.p0.x - c.x, a.p0.y - c.y) + Math.hypot(a.p3.x - c.x, a.p3.y - c.y)) / 2);
    const [lo, hi] = [Math.min(...rad), Math.max(...rad)];
    if (2 * hi < MIN_D || 2 * hi > MAX_D || 2 * (hi - lo) < MIN_RIM || 2 * (hi - lo) > MAX_RIM) continue;
    if ([lo, hi].some((v) => rad.filter((q) => Math.abs(q - v) < 4).length < 3)) continue;
    out.push({ x: c.x, y: c.y, d: 2 * hi });
  }
  return out.filter((r, i) => !out.some((q, j) => j !== i && Math.hypot(q.x - r.x, q.y - r.y) <= 15 && (q.d > r.d || (q.d === r.d && j < i))));
}

export function readRingBasins(segs: Seg[], arcs: Arc[], texts: Vec2[], rooms: Room[], items: FurnitureItem[], level: number): { items: FurnitureItem[]; trace: string[] } {
  const out: FurnitureItem[] = [];
  const trace: string[] = [];
  if ((globalThis as { __NO_RING_BASIN?: boolean }).__NO_RING_BASIN) return { items: out, trace };
  for (const b of ringBowls(segs, arcs)) {
    const room = rooms.find((r) => pointInPolygon(b, r.polygon));
    // 縁側の丸は、植木鉢・腰掛け
    if (!room || !BASIN_ROOMS.includes(room.type) || /縁側|土間/.test(room.name)) continue;
    if (texts.some((t) => Math.hypot(t.x - b.x, t.y - b.y) < b.d * 0.25)) continue;
    if ([...items, ...out].some((it) => it.kind === 'washstand' && Math.hypot(it.x - b.x, it.y - b.y) < 800)) continue;
    // 背 = いちばん近い壁（芯）の側
    const walls = room.polygon
      .map((p, i) => ({ p, q: room.polygon[(i + 1) % room.polygon.length] }))
      .map(({ p, q }) => ({ p, q, dist: distPointSegment(b, p, q) }))
      .sort((m, n) => m.dist - n.dist);
    const w = walls[0];
    if (!w || w.dist > b.d / 2 + 260) continue;
    const L = Math.hypot(w.q.x - w.p.x, w.q.y - w.p.y) || 1;
    let n = { x: -(w.q.y - w.p.y) / L, y: (w.q.x - w.p.x) / L };
    if ((w.p.x - b.x) * n.x + (w.p.y - b.y) * n.y < 0) n = { x: -n.x, y: -n.y };
    const back = Math.max(0, w.dist - 60);
    // rot = 0 は背が上（y の小さい方）
    const rot = ((Math.round((Math.atan2(n.x, -n.y) * 180) / Math.PI) % 360) + 360) % 360;
    out.push({ id: `ring${level}_${out.length + 1}`, kind: 'washstand', washStyle: 'custom', x: Math.round(b.x + n.x * back), y: Math.round(b.y + n.y * back), rot, roomId: room.id, w: +(Math.max(500, b.d + 100) / 1000).toFixed(2) });
    trace.push(`${level}F ${room.name}: 二重の輪（直径 ${Math.round(b.d)}）→ 丸い手洗い`);
  }
  return { items: out, trace };
}
