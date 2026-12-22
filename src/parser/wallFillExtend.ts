/**
 * 壁の色の塗りに沿って、途中で切れた壁の端を伸ばす。
 *
 * 壁は「平行な 2 本の線の組」として読むので、片方の面の線が途中で切れると、そこで壁も切れる。
 * 階段の破断線（斜めのジグザグ）が壁の面に重なる所では、壁の面の線が破断線で途切れるが、
 * 壁の色の塗り（灰色の帯）は壁の端まで続いている。塗りが続く所までを壁とする
 * （トイレと階段室の間の壁が北半分しか無く、便器の横が階段室へ抜けていた）。
 *
 * 根拠は図面の塗りだけ: 壁の端のすぐ内側を含む「壁の色の塗り」の中を、壁の中心線に沿って進める所まで伸ばす。
 * 白抜き（開口を白く抜いて描く図面の窓・戸）に入ったら止める。元の動きは globalThis.__NO_WALL_FILL_EXTEND
 */
import type { Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';

export interface ExtendableWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  joinedA: boolean;
  joinedB: boolean;
}

/** 伸ばす長さの上限（mm）。これより長く塗りが続くなら、別の壁の塗りとつながっている */
const MAX_EXTEND = 1500;
/** これより短い伸びは、柱の塗り・角の重なりなので触らない */
const MIN_EXTEND = 60;
const STEP = 10;

/**
 * 端がほかの壁とつながっていない壁を、壁の色の塗りの中で伸ばす。伸ばした壁の数を返す（壁は書き換える）。
 * fills はページの塗り（多角形と色。白抜き・黒も含む）、wallColors は壁の色（黒は含まない）、masks は白抜きの多角形。
 * 壁を黒で塗る図面は、黒の塗りの多くが壁の面に沿っているときだけ、黒を壁の色として使う
 */
export function extendWallsAlongFills(
  walls: ExtendableWall[],
  fills: { polygon: Vec2[]; color?: string }[],
  wallColors: Set<string>,
  masks: Vec2[][] = [],
): number {
  if ((globalThis as { __NO_WALL_FILL_EXTEND?: boolean }).__NO_WALL_FILL_EXTEND) return 0;
  const colors = new Set(wallColors);
  const black = fills.filter((f) => f.color === '#000000' && f.polygon.length >= 3);
  if (black.length >= 5 && blackIsWall(black, walls)) colors.add('#000000');
  // 頂点の多い塗り（12 点以上）は曲がった壁の帯（円弧の壁）なので使わない: 直線の壁を帯の中へ伸ばすと、
  // 円弧の壁が「直線の壁と重なる」として読まれなくなる（物入の角の R の壁が消えた）
  const wallFills = fills.filter((f) => !!f.color && colors.has(f.color) && f.polygon.length >= 3 && f.polygon.length < 12).map((f) => ({ poly: f.polygon }));
  if (!wallFills.length) return 0;
  const boxes = wallFills.map((f) => bbox(f.poly));
  const maskBoxes = masks.map(bbox);
  const inFill = (p: Vec2, k: number) => {
    const b = boxes[k];
    return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && pointInPolygon(p, wallFills[k].poly);
  };
  const inMask = (p: Vec2) => masks.some((m, i) => {
    const b = maskBoxes[i];
    return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && pointInPolygon(p, m);
  });
  const at = (w: ExtendableWall, t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  let count = 0;
  for (const w of walls) {
    const len = w.t1 - w.t0;
    if (len < 200) continue;
    let changed = false;
    for (const end of [0, 1] as const) {
      if (end === 0 ? w.joinedA : w.joinedB) continue;
      const dir = end === 0 ? -1 : 1;
      const tEnd = end === 0 ? w.t0 : w.t1;
      // 端のすぐ内側（壁の中）を含む壁の色の塗り。両面の近くも塗りの中であること（壁の帯そのものの塗り）
      const inner = at(w, tEnd - dir * Math.min(40, len / 4));
      const k = wallFills.findIndex((_, i) => inFill(inner, i));
      if (k < 0) continue;
      let s = 0;
      while (s + STEP <= MAX_EXTEND) {
        const q = at(w, tEnd + dir * (s + STEP));
        if (!inFill(q, k) || inMask(q)) break;
        s += STEP;
      }
      if (s >= MAX_EXTEND || s < MIN_EXTEND) continue;
      if (end === 0) w.t0 -= s;
      else w.t1 += s;
      changed = true;
    }
    if (changed) {
      w.a = at(w, w.t0);
      w.b = at(w, w.t1);
      count++;
    }
  }
  return count;
}

/** 黒の塗りの頂点の 6 割以上が壁の面の近く（壁の厚みの半分＋40mm 以内）にある（多い図面は 2,000 点に間引いて数える） */
function blackIsWall(black: { polygon: Vec2[] }[], walls: ExtendableWall[]): boolean {
  const pts = black.flatMap((f) => f.polygon);
  if (!pts.length || !walls.length) return false;
  const step = Math.max(1, Math.floor(pts.length / 2000));
  const boxes = walls.map((w) => ({ minX: Math.min(w.a.x, w.b.x) - w.d / 2 - 40, maxX: Math.max(w.a.x, w.b.x) + w.d / 2 + 40, minY: Math.min(w.a.y, w.b.y) - w.d / 2 - 40, maxY: Math.max(w.a.y, w.b.y) + w.d / 2 + 40 }));
  let n = 0;
  let on = 0;
  for (let i = 0; i < pts.length; i += step) {
    const q = pts[i];
    n++;
    if (walls.some((w, k) => q.x >= boxes[k].minX && q.x <= boxes[k].maxX && q.y >= boxes[k].minY && q.y <= boxes[k].maxY && distToSeg(q, w.a, w.b) <= w.d / 2 + 40)) on++;
  }
  return on / n >= 0.6;
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function bbox(poly: Vec2[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}
