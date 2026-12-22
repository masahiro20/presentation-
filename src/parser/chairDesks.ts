/**
 * 椅子の前の、まだ読めていない台（チケット 32）。
 *
 * 机・カウンターの読み（context.ts・counterSymbols.ts）は「奥行 500〜730・長さ 1.2m 以上の閉じた長方形」が相手なので、
 *  - 奥行 450 の浅いカウンター・長さ 0.85m の小さな机（長方形の候補にはなっている）
 *  - 3 辺だけ線で描いて、残りの 1 辺が壁の台（長方形の候補にならない）
 * は、椅子が描いてあっても読めていなかった。
 * 図面の根拠: 椅子の記号（0.4〜0.7m 角の候補）が、その台の縁に付いている。
 * 造作のカウンター（builtin / counter・席 1）として、図面の長さ・奥行で置く。
 */
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import { distPointSegment } from '../core/geometry';
import { coverage, mergeAxisLines, type LineSeg } from './lineSofas';

export interface ChairDeskResult {
  items: FurnitureItem[];
  trace: string[];
}

const ROOMS: RoomType[] = ['hall', 'study', 'bedroom', 'kids', 'ldk', 'living', 'dining', 'other'];
const TABLE_KINDS = ['desk', 'dining', 'builtin', 'kitchen', 'washstand', 'lowTable', 'coffeeTable'];

const rotOf = (inward: Vec2) => {
  const along = { x: inward.y, y: -inward.x };
  return Math.round((((Math.atan2(along.y, along.x) * 180) / Math.PI) % 360 + 360) % 360);
};

export function readChairDesks(segs: LineSeg[], rooms: Room[], cands: { cx: number; cy: number; w: number; h: number; roomId: string; kind?: string }[], existing: FurnitureItem[], level: number): ChairDeskResult {
  const items: FurnitureItem[] = [];
  const trace: string[] = [];
  if ((globalThis as { __NO_CHAIR_DESK?: boolean }).__NO_CHAIR_DESK) return { items, trace };
  let seq = 0;
  const id = () => `pd${level}_${++seq}`;
  const isChair = (c: { w: number; h: number }) => Math.min(c.w, c.h) >= 380 && Math.max(c.w, c.h) <= 720 && Math.abs(c.w - c.h) <= 250;
  /** もう読めている卓・台のそば（その席）か */
  const served = (p: Vec2, roomId: string) =>
    [...existing, ...items].some((it) => {
      if (!TABLE_KINDS.includes(it.kind) || (it.roomId && it.roomId !== roomId)) return false;
      const r = (it.rot * Math.PI) / 180;
      const a = { x: Math.cos(r), y: Math.sin(r) };
      const n = { x: -a.y, y: a.x };
      const u = (p.x - it.x) * a.x + (p.y - it.y) * a.y;
      const v = (p.x - it.x) * n.x + (p.y - it.y) * n.y;
      const half = ((it.w ?? it.len ?? 1.2) * 1000) / 2;
      return Math.abs(u) <= half + 500 && v >= -1400 && v <= 1400;
    }) || cands.some((c) => c.kind && c.roomId === roomId && Math.abs(p.x - c.cx) <= c.w / 2 + 400 && Math.abs(p.y - c.cy) <= c.h / 2 + 400);

  for (const room of rooms) {
    if (!ROOMS.includes(room.type)) continue;
    const chairs = cands.filter((c) => c.roomId === room.id && !c.kind && isChair(c));
    if (!chairs.length) continue;
    const xs = room.polygon.map((p) => p.x);
    const ys = room.polygon.map((p) => p.y);
    const bb = { minX: Math.min(...xs) - 80, maxX: Math.max(...xs) + 80, minY: Math.min(...ys) - 80, maxY: Math.max(...ys) + 80 };
    const inBB = (p: Vec2) => p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY;
    let lines: ReturnType<typeof mergeAxisLines> | null = null;
    const wallDist = (p: Vec2) => {
      let d = Infinity;
      for (let i = 0; i < room.polygon.length; i++) d = Math.min(d, distPointSegment(p, room.polygon[i], room.polygon[(i + 1) % room.polygon.length]));
      return d;
    };
    for (const ch of chairs) {
      const p = { x: ch.cx, y: ch.cy };
      if (served(p, room.id)) continue;
      // 大きい長方形の中にある「椅子大の四角」は、台の上の物（洗面ボウル・シンク）で、椅子ではない
      if (cands.some((c) => c !== ch && c.w * c.h > ch.w * ch.h * 1.5 && Math.abs(p.x - c.cx) < c.w / 2 - 60 && Math.abs(p.y - c.cy) < c.h / 2 - 60)) continue;
      // --- A. 椅子の付いた、種類の決まっていない長方形（奥行 350〜800・長さ 0.8〜3.0m）。
      //        長方形の中にある「椅子大の四角」は洗面ボウルなど（椅子ではない）---
      const rect = cands
        .filter((c) => c.roomId === room.id && !c.kind && !isChair(c) && Math.min(c.w, c.h) >= 350 && Math.min(c.w, c.h) <= 800 && Math.max(c.w, c.h) >= 800 && Math.max(c.w, c.h) <= 3000)
        .filter((c) => Math.abs(p.x - c.cx) <= c.w / 2 + 420 && Math.abs(p.y - c.cy) <= c.h / 2 + 420 && !(Math.abs(p.x - c.cx) < c.w / 2 - 60 && Math.abs(p.y - c.cy) < c.h / 2 - 60))
        .sort((a, b) => Math.hypot(a.cx - p.x, a.cy - p.y) - Math.hypot(b.cx - p.x, b.cy - p.y))[0];
      if (rect) {
        // 椅子のある側が手前
        const dx = (p.x - rect.cx) / (rect.w / 2);
        const dy = (p.y - rect.cy) / (rect.h / 2);
        const inward: Vec2 = Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
        const W = inward.x ? rect.h : rect.w;
        const D = inward.x ? rect.w : rect.h;
        if (W >= 800 && D <= 900) {
          items.push({ id: id(), kind: 'builtin', variant: 'counter', x: Math.round(rect.cx - inward.x * (D / 2)), y: Math.round(rect.cy - inward.y * (D / 2)), rot: rotOf(inward), roomId: room.id, w: +(W / 1000).toFixed(2), d: +(D / 1000).toFixed(2), seats: 1 });
          trace.push(`${level}F ${room.name}: 椅子の付いた長方形 ${Math.round(W)}×${Math.round(D)} → 造作のカウンター（席 1）`);
          continue;
        }
      }
      // --- B. 3 辺を線で描いて、残りの 1 辺が壁の台。手前の線が椅子の記号にかかっている ---
      lines ??= mergeAxisLines(segs.filter((s) => inBB(s.a) && inBB(s.b)));
      let best: { origin: Vec2; inward: Vec2; W: number; D: number } | null = null;
      for (const vertical of [false, true]) {
        const long = vertical ? lines.v : lines.h; // 手前の線
        const cross = vertical ? lines.h : lines.v;
        const pc = vertical ? p.x : p.y;
        const pt = vertical ? p.y : p.x;
        const half = (vertical ? ch.w : ch.h) / 2;
        for (const F of long) {
          const W = F.b - F.a;
          if (W < 1200 || W > 4000 || Math.abs(F.c - pc) > half + 120 || pt < F.a + 150 || pt > F.b - 150) continue;
          for (const dir of [1, -1]) {
            // 両端から同じ向きに出る、同じ長さの袖の線（奥行 350〜800）。その先が壁（部屋の輪郭から 150 以内）
            let hit: { m: Vec2; D: number; wd: number } | null = null;
            for (let D = 350; D <= 800; D += 10) {
              const end = F.c + dir * D;
              const m = vertical ? { x: end, y: (F.a + F.b) / 2 } : { x: (F.a + F.b) / 2, y: end };
              const wd = wallDist(m);
              if (wd <= 150 && (!hit || wd < hit.wd)) hit = { m, D, wd };
            }
            if (!hit) continue;
            const lo = Math.min(F.c, hit.m.x * (vertical ? 1 : 0) + hit.m.y * (vertical ? 0 : 1));
            const hi = Math.max(F.c, hit.m.x * (vertical ? 1 : 0) + hit.m.y * (vertical ? 0 : 1));
            if (coverage(cross, F.a, lo, hi, 40) < 0.85 || coverage(cross, F.b, lo, hi, 40) < 0.85) continue;
            const inward: Vec2 = vertical ? { x: -dir, y: 0 } : { x: 0, y: -dir };
            if (!best || W > best.W) best = { origin: hit.m, inward, W, D: hit.D };
          }
        }
      }
      if (best) {
        items.push({ id: id(), kind: 'builtin', variant: 'counter', x: Math.round(best.origin.x), y: Math.round(best.origin.y), rot: rotOf(best.inward), roomId: room.id, w: +(best.W / 1000).toFixed(2), d: +(best.D / 1000).toFixed(2), seats: 1 });
        trace.push(`${level}F ${room.name}: 3 辺の線＋壁の台 ${Math.round(best.W)}×${Math.round(best.D)}（縁に椅子）→ 造作のカウンター（席 1）`);
      }
    }
  }
  return { items, trace };
}
