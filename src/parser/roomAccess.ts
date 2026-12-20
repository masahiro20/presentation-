/**
 * 部屋に「入口があるか」を、図面の通り口（壁の切れ目）まで見て確かめる（ensureOpenings.ts の補いの前の点検）。
 *
 * 戸の無い部屋に戸を補う決まりは「入口が 1 つも無いとき」だけのためのもの。以前は「壁の無い辺」を辺の中点 1 点だけで
 * 見ていたので、辺の途中に通り口（幅 800 ほどの壁の切れ目）があっても、中点が壁に掛かると「閉じている」と読み、
 * すぐ隣の壁に戸を足していた（通り口の 1m 先に引戸、壁の切れ目の隣に開き戸）。また、隣の部屋を通って入れる部屋
 * （壁なしでつながる物入の先に戸がある洋室）にも、別の壁に戸を足していた。
 *
 * ここは判定だけ。戸の置き方・注記の出し方は ensureOpenings.ts のまま。
 */
import type { Opening, Room, RoomType, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { autoShutterLayout, type ShutterLayout } from '../core/shutter';

/** 通り口とみなす、壁の無い区間の最小の長さ（mm）。人が通れる幅 */
const MIN_RUN = 600;
const STEP = 100;

/**
 * room の辺のうち、反対側が other で、壁の無い区間が MIN_RUN 以上続く所があるか（= 壁の切れ目・通り口でつながっている）。
 * 辺に沿って 100mm ごとに調べる（辺の中点だけを見ると、辺の途中の通り口を見落とす）
 */
export function openRun(room: Room, other: Room, walls: Wall[], rooms: Room[]): boolean {
  const poly = room.polygon;
  const frames = walls.map((w) => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    return { w, L, ux: (w.b.x - w.a.x) / L, uy: (w.b.y - w.a.y) / L };
  });
  const roomAt = (p: Vec2) => rooms.find((r) => pointInPolygon(p, r.polygon));
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < MIN_RUN) continue;
    const ux = (b.x - a.x) / L;
    const uy = (b.y - a.y) / L;
    // この辺に沿う壁（ほぼ平行で、辺から 150mm 以内）
    const along = frames.filter((f) => {
      if (Math.abs(f.ux * uy - f.uy * ux) > 0.1) return false;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return Math.abs(-(m.x - f.w.a.x) * f.uy + (m.y - f.w.a.y) * f.ux) < 150 + L * 0.06;
    });
    let run = 0;
    for (let t = STEP / 2; t <= L - STEP / 2; t += STEP) {
      const m = { x: a.x + ux * t, y: a.y + uy * t };
      const r1 = roomAt({ x: m.x - uy * 250, y: m.y + ux * 250 });
      const r2 = roomAt({ x: m.x + uy * 250, y: m.y - ux * 250 });
      const between = (r1 === room && r2 === other) || (r2 === room && r1 === other);
      const wallHere =
        between &&
        along.some((f) => {
          const tt = (m.x - f.w.a.x) * f.ux + (m.y - f.w.a.y) * f.uy;
          if (tt < -50 || tt > f.L + 50) return false;
          return Math.abs(-(m.x - f.w.a.x) * f.uy + (m.y - f.w.a.y) * f.ux) < 150;
        });
      if (between && !wallHere) {
        run += STEP;
        if (run >= MIN_RUN) return true;
      } else run = 0;
    }
  }
  return false;
}

/** 通り抜けて入れる部屋の種類か（屋外・吹抜は通らない） */
const passable = (t: RoomType) => t !== 'void' && !OUTDOOR_TYPES.includes(t);

/**
 * 部屋どうしのつながり（戸・引戸・開口のある壁、または壁の無い区間）をたどって、room から通路（isGoal の部屋）へ行けるか。
 * shared = 壁を両側の部屋の組で分けた区間（ensureOpenings.ts の sharedSegments）
 */
export function reachesGoal(room: Room, rooms: Room[], walls: Wall[], openings: Opening[], shared: { wall: Wall; t0: number; t1: number; plus: Room | null; minus: Room | null }[], isGoal: (r: Room) => boolean): boolean {
  const linked = (a: Room, b: Room) =>
    shared.some((s) => ((s.plus === a && s.minus === b) || (s.plus === b && s.minus === a)) && openings.some((o) => o.wallId === s.wall.id && o.kind !== 'window' && o.kind !== 'shutter' && o.t1 > s.t0 + 50 && o.t0 < s.t1 - 50)) || openRun(a, b, walls, rooms);
  const seen = new Set<Room>([room]);
  const queue = [room];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const o of rooms) {
      if (seen.has(o) || !passable(o.type) || !linked(cur, o)) continue;
      if (isGoal(o)) return true;
      seen.add(o);
      queue.push(o);
    }
  }
  return false;
}

/**
 * 常識で補うシャッターの形: 図面から開口の幅が読めていないので、幅 7.5m までは 1 枚（広い開口 = 1 つの開口・1 枚の扉）。
 * 以前は 6.4m を超えると中柱を立てて 2 枚にしていて、柱の無い 5m 台の開口が「3m のシャッター 2 枚＋中柱」になっていた
 */
export function estimatedShutterLayout(lenMm: number): ShutterLayout {
  if ((globalThis as { __NO_ONE_SHUTTER?: boolean }).__NO_ONE_SHUTTER) return autoShutterLayout(lenMm);
  return lenMm < 4200 ? 'single' : lenMm <= 7500 ? 'wide' : 'double';
}
