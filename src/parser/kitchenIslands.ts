/**
 * 壁付け I 型と読んだキッチンの前に、線で描いた島（シンクの台）があるときの読み直し。
 *
 * 文脈読み（parser/context.ts）は「閉じた長方形」を台の候補にするので、次の 2 つの描き方で島を読み落としていた:
 *  - 島の外形が二重線で、長方形の候補にならない → 壁側の台だけを読んで「壁付け I 型」
 *  - 島と食卓を一直線につないで描いてあり、1 つの長い長方形（食卓・椅子 8）に読む → 「壁付け I 型＋長い食卓」
 *
 * 図面の根拠: 壁側の台に平行で、通路（0.6〜1.7m）を空けた奥行 650〜1,150 の台の 4 辺が線で描かれていて、
 * その中にシンク（小さな長方形）があり、両脇に椅子が並んでいない。
 * 仕切りの線で食卓とつながっているときは、シンクのある側だけが島で、残りが食卓。
 * 壁側の台にコンロの丸があればⅡ型、無ければ島（壁側は背面の収納）。
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { coverage, mergeAxisLines, type LineSeg } from './lineSofas';

export interface IslandResult {
  items: FurnitureItem[];
  trace: string[];
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function readKitchenIslands(
  segs: LineSeg[],
  rooms: Room[],
  cands: { cx: number; cy: number; w: number; h: number; kind?: string }[],
  items: FurnitureItem[],
  /** コンロの丸（直径 120〜330 の輪）の外接の四角 */
  burners: Box[],
  level: number,
): IslandResult {
  const trace: string[] = [];
  if ((globalThis as { __NO_KITCHEN_ISLAND?: boolean }).__NO_KITCHEN_ISLAND) return { items, trace };
  let out = items;
  for (const k of items) {
    if (k.kind !== 'kitchen' || k.kitchenType !== 'wall' || !k.id.startsWith('pc') || !k.drawnLen || k.rot % 90 !== 0) continue;
    const room = rooms.find((r) => r.id === k.roomId);
    if (!room || !['ldk', 'kitchen', 'dining', 'living'].includes(room.type)) continue;
    const r = (k.rot * Math.PI) / 180;
    const a0: Vec2 = { x: Math.round(Math.cos(r)), y: Math.round(Math.sin(r)) };
    const n0: Vec2 = { x: -a0.y, y: a0.x };
    const vertical = Math.abs(a0.y) > 0.5; // 台の長手が縦
    // 文脈読みの壁付け I 型は、基準点から n0 の向きに台の奥行（約 650）がある。台の芯から両側を探す
    const centreC = (vertical ? k.x : k.y) + (vertical ? n0.x : n0.y) * 325;
    const xs = room.polygon.map((p) => p.x);
    const ys = room.polygon.map((p) => p.y);
    const bb = { minX: Math.min(...xs) - 50, maxX: Math.max(...xs) + 50, minY: Math.min(...ys) - 50, maxY: Math.max(...ys) + 50 };
    const inBB = (p: Vec2) => p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY;
    const { h, v } = mergeAxisLines(segs.filter((s) => inBB(s.a) && inBB(s.b)));
    const long = vertical ? v : h;
    const cross = vertical ? h : v;
    const mid = vertical ? k.y : k.x;
    const Lb = k.drawnLen * 1000;
    let best: { cA: number; cB: number; t0: number; t1: number; p: number; sgn: number } | null = null;
    for (const sg of [1, -1]) {
      const pos = (c: number) => (c - centreC) * sg + 325;
      for (const A of long) {
        const pA = pos(A.c);
        if (pA < 1150 || pA > 2600 || A.b - A.a < 1400) continue;
        for (const B of long) {
          const depth = pos(B.c) - pA;
          if (depth < 650 || depth > 1150) continue;
          const t0 = Math.max(A.a, B.a);
          const t1 = Math.min(A.b, B.b);
          if (t1 - t0 < 1400 || t1 - t0 > 4200) continue;
          if (Math.abs(A.a - B.a) > 120 || Math.abs(A.b - B.b) > 120) continue;
          // 壁側の台と並んでいる
          if (Math.min(t1, mid + Lb / 2 + 800) - Math.max(t0, mid - Lb / 2 - 800) < 1000) continue;
          const lo = Math.min(A.c, B.c);
          const hi = Math.max(A.c, B.c);
          if (coverage(cross, t0, lo, hi, 40) < 0.7 || coverage(cross, t1, lo, hi, 40) < 0.7) continue;
          if (!best || pA < best.p) best = { cA: lo, cB: hi, t0, t1, p: pA, sgn: sg };
        }
      }
    }
    if (!best) continue;
    const { cA, cB, t0, t1 } = best;
    const sgn = best.sgn;
    const wallC = centreC - sgn * 325; // 壁の面（台の背）
    const pos = (c: number) => (c - wallC) * sgn;
    const n: Vec2 = vertical ? { x: sgn, y: 0 } : { x: 0, y: sgn }; // 壁から島への向き
    const a: Vec2 = { x: n.y, y: -n.x };
    const rot = Math.round((((Math.atan2(a.y, a.x) * 180) / Math.PI) % 360 + 360) % 360);
    const backMid = vertical ? { x: wallC, y: mid } : { x: mid, y: wallC };
    // 仕切りの線で分ける
    const cuts: number[] = [t0];
    for (const c of cross.map((l) => l.c).sort((p, q) => p - q)) {
      if (c < t0 + 900 || c > t1 - 900 || c - cuts[cuts.length - 1] < 900) continue;
      if (coverage(cross, c, cA, cB, 40) >= 0.9) cuts.push(c);
    }
    cuts.push(t1);
    const parts = cuts.slice(0, -1).map((c, i) => ({ t0: c, t1: cuts[i + 1] }));
    const boxOf = (p: { t0: number; t1: number }): Box => (vertical ? { minX: cA, maxX: cB, minY: p.t0, maxY: p.t1 } : { minX: p.t0, maxX: p.t1, minY: cA, maxY: cB });
    const inBox = (b: Box, x: number, y: number, m = 0) => x > b.minX - m && x < b.maxX + m && y > b.minY - m && y < b.maxY + m;
    const sinkIn = (p: { t0: number; t1: number }) => {
      const b = boxOf(p);
      const area = (b.maxX - b.minX) * (b.maxY - b.minY);
      return cands.some((c) => inBox(b, c.cx, c.cy) && Math.min(c.w, c.h) >= 250 && Math.max(c.w, c.h) <= 1100 && c.w * c.h < area * 0.6);
    };
    const chairsBy = (p: { t0: number; t1: number }) => {
      const b = boxOf(p);
      // つながった隣の台の脇の椅子は数えない（並びの向きで、この台の範囲か、空いている端の先だけ）
      const lo = p.t0 === t0 ? p.t0 - 500 : p.t0;
      const hi = p.t1 === t1 ? p.t1 + 500 : p.t1;
      return cands.filter((c) => {
        const t = vertical ? c.cy : c.cx;
        return Math.min(c.w, c.h) >= 300 && Math.max(c.w, c.h) <= 700 && !inBox(b, c.cx, c.cy) && inBox(b, c.cx, c.cy, 500) && t >= lo && t <= hi;
      }).length;
    };
    const isl = parts.find((p) => p.t1 - p.t0 >= 1400 && p.t1 - p.t0 <= 3400 && sinkIn(p) && chairsBy(p) < 2);
    if (!isl) continue;
    const full = boxOf({ t0, t1 });
    const ib = boxOf(isl);
    const ic = { x: (ib.minX + ib.maxX) / 2, y: (ib.minY + ib.maxY) / 2 };
    const Li = isl.t1 - isl.t0;
    const dist = pos(vertical ? ic.x : ic.y);
    const origin = vertical ? { x: wallC, y: ic.y } : { x: ic.x, y: wallC };
    // 壁側の台のコンロの丸
    const backBox: Box = vertical
      ? { minX: Math.min(wallC, wallC + sgn * 800), maxX: Math.max(wallC, wallC + sgn * 800), minY: mid - Lb / 2, maxY: mid + Lb / 2 }
      : { minX: mid - Lb / 2, maxX: mid + Lb / 2, minY: Math.min(wallC, wallC + sgn * 800), maxY: Math.max(wallC, wallC + sgn * 800) };
    const rings = burners.filter((g) => inBox(backBox, (g.minX + g.maxX) / 2, (g.minY + g.maxY) / 2));
    const two = rings.length >= 1;
    const along = (x: number, y: number) => ((x - origin.x) * a.x + (y - origin.y) * a.y) / 1000;
    const next: FurnitureItem = {
      ...k,
      x: Math.round(origin.x),
      y: Math.round(origin.y),
      rot,
      kitchenType: two ? 'two' : 'island',
      d: +(dist / 1000).toFixed(2),
      len: +Math.min(3.4, Math.max(2.3, (Li + 500) / 1000)).toFixed(2),
      drawnLen: +(Li / 1000).toFixed(2),
    };
    if (two) {
      next.backLen = +(Lb / 1000).toFixed(2);
      next.backOff = +along(backMid.x, backMid.y).toFixed(2);
      next.stoveOff = +(rings.reduce((s, g) => s + along((g.minX + g.maxX) / 2, (g.minY + g.maxY) / 2), 0) / rings.length).toFixed(2);
      next.stoveSide = next.stoveOff >= next.backOff ? 'right' : 'left';
    }
    trace.push(`${level}F ${room.name}: 壁側の台の前に、線で描いた台 ${Math.round(cB - cA)}×${Math.round(Li)}（中にシンク）→ ${two ? 'Ⅱ型（壁側にコンロの丸）' : 'アイランド（壁側は背面の収納）'}`);
    out = out.map((it) => (it === k ? next : it));
    // この台を食卓と読んでいたもの: つながった食卓が残っていればそこへ、無ければ外す
    const rest = parts.filter((p) => p !== isl && p.t1 - p.t0 >= 1000).sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0))[0];
    for (const dn of out.filter((it) => it.kind === 'dining' && it.roomId === k.roomId && inBox(full, it.x, it.y, 50))) {
      if (!rest) {
        out = out.filter((it) => it !== dn);
        trace.push(`${level}F ${room.name}: 島を食卓と読んでいた分は外す`);
        continue;
      }
      const tc = (rest.t0 + rest.t1) / 2;
      const moved: FurnitureItem = { ...dn, ...(vertical ? { y: Math.round(tc) } : { x: Math.round(tc) }), w: +Math.min(2.6, Math.max(1.2, (rest.t1 - rest.t0) / 1000)).toFixed(2) };
      const nChairs = chairsBy(rest);
      if (nChairs >= 2) moved.seats = Math.min(8, nChairs);
      out = out.map((it) => (it === dn ? moved : it));
      trace.push(`${level}F ${room.name}: 食卓は、島につながった残りの台（長さ ${Math.round(rest.t1 - rest.t0)}・椅子 ${nChairs}）`);
    }
  }
  return { items: out, trace };
}
