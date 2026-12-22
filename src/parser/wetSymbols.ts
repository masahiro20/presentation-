/**
 * 水まわりの記号の読み落とし・読み違い（チケット 32）。
 *
 *  1. 便器: 便所の部屋に、D 形の便座（椅子と同じ大きさの候補）＋ その後ろに同じ幅のタンクの四角 が描いてある → 便器。
 *     形の決め打ち（symbols.ts）は、便座とタンクがひと続きの丸い外形のものだけを便器に読むので、
 *     タンクを別の四角で描いた便器は「椅子の形の候補」のまま残っていた。
 *  2. 浴槽: ユニットバスの中を 1 本の線で洗い場と浴槽に分けて描いてあり、浴槽の側に内側の線（浴槽の縁）がある → 浴槽。
 *     ユニットバス全体が 1 つの長方形の候補になるので、中の浴槽を読めていなかった。
 *  3. 洗面ボウルを便器に読んだもの: 洗面脱衣室で、洗面台に重なる（または接する）便器は、洗面台のボウル → 外す。
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { coverage, mergeAxisLines, type LineSeg } from './lineSofas';

export interface WetResult {
  items: FurnitureItem[];
  trace: string[];
}

const rotOf = (inward: Vec2) => {
  const along = { x: inward.y, y: -inward.x };
  return Math.round((((Math.atan2(along.y, along.x) * 180) / Math.PI) % 360 + 360) % 360);
};
const bboxOf = (r: Room) => {
  const xs = r.polygon.map((p) => p.x);
  const ys = r.polygon.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};

export function readWetSymbols(segs: LineSeg[], rooms: Room[], cands: { cx: number; cy: number; w: number; h: number; roomId: string; kind?: string }[], items: FurnitureItem[], level: number): WetResult {
  const g = globalThis as { __NO_TANK_TOILET?: boolean; __NO_UB_TUB?: boolean; __NO_BOWL_NOT_TOILET?: boolean };
  const trace: string[] = [];
  let out = items;
  let seq = 0;
  const id = () => `pu${level}_${++seq}`;
  const linesIn = (room: Room, pad = 80) => {
    const bb = bboxOf(room);
    const inBB = (p: Vec2) => p.x >= bb.minX - pad && p.x <= bb.maxX + pad && p.y >= bb.minY - pad && p.y <= bb.maxY + pad;
    return mergeAxisLines(segs.filter((s) => !s.dashed && inBB(s.a) && inBB(s.b)));
  };

  // --- 3. 洗面台のボウルを便器に読んだもの ---
  if (!g.__NO_BOWL_NOT_TOILET) {
    for (const t of out.filter((it) => it.kind === 'toilet')) {
      const room = rooms.find((r) => r.id === t.roomId);
      if (!room || room.type !== 'washroom' || /トイレ|便所|WC/i.test(room.name.normalize('NFKC'))) continue;
      const hit = out.find((w) => {
        if (w.kind !== 'washstand' || w.roomId !== t.roomId) return false;
        // 洗面台の外形（背の中心から、幅 w・奥行 0.6m）を 0.15m 広げた範囲に、便器の基準点か中心がある
        const r = (w.rot * Math.PI) / 180;
        const a = { x: Math.cos(r), y: Math.sin(r) };
        const n = { x: -a.y, y: a.x };
        const tr = (t.rot * Math.PI) / 180;
        const tn = { x: -Math.sin(tr), y: Math.cos(tr) };
        return [
          { x: t.x, y: t.y },
          { x: t.x + tn.x * 350, y: t.y + tn.y * 350 },
        ].some((p) => {
          const u = (p.x - w.x) * a.x + (p.y - w.y) * a.y;
          const v = (p.x - w.x) * n.x + (p.y - w.y) * n.y;
          return Math.abs(u) <= ((w.w ?? 0.9) * 1000) / 2 + 150 && v >= -150 && v <= 750;
        });
      });
      if (!hit) continue;
      out = out.filter((it) => it !== t);
      trace.push(`${level}F ${room.name}: 洗面台に重なる便器は洗面ボウルの読み違い → 外す`);
    }
  }

  // --- 1. タンクを別の四角で描いた便器 ---
  if (!g.__NO_TANK_TOILET) {
    for (const room of rooms) {
      if (room.type !== 'toilet' || out.some((it) => it.kind === 'toilet' && it.roomId === room.id)) continue;
      const { h, v } = linesIn(room);
      for (const c of cands) {
        if (c.roomId !== room.id || c.kind) continue;
        if (Math.min(c.w, c.h) < 320 || Math.max(c.w, c.h) > 560) continue;
        const b = { minX: c.cx - c.w / 2, maxX: c.cx + c.w / 2, minY: c.cy - c.h / 2, maxY: c.cy + c.h / 2 };
        let found: { dir: Vec2; T: number } | null = null;
        for (const dir of [
          { x: 1, y: 0 },
          { x: -1, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: -1 },
        ]) {
          const horiz = dir.x !== 0; // タンクが左右に付く
          const edge = horiz ? (dir.x > 0 ? b.maxX : b.minX) : dir.y > 0 ? b.maxY : b.minY;
          const lo = horiz ? b.minY : b.minX;
          const hi = horiz ? b.maxY : b.maxX;
          const par = horiz ? v : h; // タンクの奥の面に平行な線
          const side = horiz ? h : v;
          const sgn = horiz ? dir.x : dir.y;
          for (const l of par) {
            const T = (l.c - edge) * sgn;
            if (T < 180 || T > 420) continue;
            if (coverage(par, l.c, lo, hi, 20) < 0.8) continue;
            const s0 = Math.min(edge, l.c);
            const s1 = Math.max(edge, l.c);
            if (coverage(side, lo, s0, s1, 45) < 0.7 || coverage(side, hi, s0, s1, 45) < 0.7) continue;
            if (!found || T < found.T) found = { dir, T };
          }
        }
        if (!found) continue;
        const { dir, T } = found;
        const origin = { x: c.cx + dir.x * ((dir.x ? c.w / 2 : 0) + T), y: c.cy + dir.y * ((dir.y ? c.h / 2 : 0) + T) };
        out = [...out, { id: id(), kind: 'toilet', x: Math.round(origin.x), y: Math.round(origin.y), rot: rotOf({ x: -dir.x, y: -dir.y }), roomId: room.id }];
        trace.push(`${level}F ${room.name}: D 形の便座 ${Math.round(c.w)}×${Math.round(c.h)} ＋ 後ろのタンクの四角（奥行 ${Math.round(T)}）→ 便器`);
        break;
      }
    }
  }

  // --- 2. ユニットバスの中の浴槽 ---
  if (!g.__NO_UB_TUB) {
    for (const room of rooms) {
      if (room.type !== 'bath' || out.some((it) => it.kind === 'bath' && it.roomId === room.id)) continue;
      const bb = bboxOf(room);
      const W = bb.maxX - bb.minX;
      const H = bb.maxY - bb.minY;
      if (W < 1100 || H < 1100 || W > 2400 || H > 2400) continue;
      const { h, v } = linesIn(room, 0);
      type Zone = { vertical: boolean; wall: number; split: number; lo: number; hi: number; score: number; depth: number };
      const zones: Zone[] = [];
      for (const vertical of [true, false]) {
        // vertical: 分ける線が縦（x = c）。浴槽は左右どちらかの壁ぎわ
        const split = vertical ? v : h;
        const span = vertical ? H : W;
        const lo = vertical ? bb.minY : bb.minX;
        const hi = vertical ? bb.maxY : bb.maxX;
        const w0 = vertical ? bb.minX : bb.minY;
        const w1 = vertical ? bb.maxX : bb.maxY;
        for (const s of split) {
          if (s.b - s.a < span * 0.72 || s.c - w0 < 550 || w1 - s.c < 550) continue;
          for (const wall of [w0, w1]) {
            const depth = Math.abs(s.c - wall);
            if (depth < 600 || depth > 980) continue;
            const z0 = Math.min(wall, s.c);
            const z1 = Math.max(wall, s.c);
            // 浴槽の縁: 分ける線・壁の線のすぐ内側（40〜200）の平行な線。長さは間口の 4〜8 割（ユニットバスの枠の線は間口いっぱいなので違う）
            const inset = (edge: number, dir: number) => split.some((l) => (l.c - edge) * dir >= 40 && (l.c - edge) * dir <= 200 && l.b - l.a >= span * 0.42 && l.b - l.a <= span * 0.8 && l.c > z0 && l.c < z1);
            const score = (inset(s.c, wall > s.c ? 1 : -1) ? 1 : 0) + (inset(wall, wall > s.c ? -1 : 1) ? 1 : 0);
            zones.push({ vertical, wall, split: s.c, lo, hi, score, depth });
          }
        }
      }
      // 縁の線のある区画。同じ点数の区画が別の壁ぎわにもあれば、どちらが浴槽か決められないので読まない
      zones.sort((p, q) => q.score - p.score);
      const top = zones[0];
      const best = top && top.score >= 1 && !zones.some((z) => z.score === top.score && (z.vertical !== top.vertical || Math.abs(z.wall - top.wall) > 1)) ? top : undefined;
      if (!best) continue;
      const mid = (best.lo + best.hi) / 2;
      const sgn = best.split > best.wall ? 1 : -1;
      // 壁の面（壁芯から半分の厚み）: 部屋の外形は壁芯なので 60 内側
      const face = best.wall + sgn * 60;
      const origin = best.vertical ? { x: face, y: mid } : { x: mid, y: face };
      const inward = best.vertical ? { x: sgn, y: 0 } : { x: 0, y: sgn };
      const len = +Math.min(1.8, Math.max(1.2, (best.hi - best.lo - 200) / 1000)).toFixed(2);
      out = [...out, { id: id(), kind: 'bath', x: Math.round(origin.x), y: Math.round(origin.y), rot: rotOf(inward), roomId: room.id, len }];
      trace.push(`${level}F ${room.name}: ユニットバスを分ける線の片側（奥行 ${Math.round(best.depth)}）に浴槽の縁の線 → 浴槽`);
    }
  }
  return { items: out, trace };
}
