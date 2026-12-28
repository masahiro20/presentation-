/**
 * 吹抜の縁の腰壁: 図面で、壁の太さ（85〜170mm）の 2 本線だけで描かれ（壁の色では塗られていない）、吹抜に面する内壁は、
 * 天井までの壁でも細い手すりでもなく、腰壁。3D は仕様の「吹抜の手すり」ではなく、図のとおり腰壁で立てる（Wall.guard = 'half'）。
 *
 * 細い手すりは 30〜50mm の二重線で描かれるので、線の間隔で見分けられる（壁の太さの 2 本線に「H1000」「1100」と書いた図がある）。
 * 壁を色で塗らない図面（drawn の印が無い）では、天井までの壁との違いが分からないので何もしない。
 * 人の指定（吹抜ごとの手すりの種類・「納まり」の手すり）が優先。元の動きに戻す切り替え: globalThis.__NO_VOID_EDGE_WALLS
 */
import type { Floor, Room, Vec2, Wall } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { uncoveredSpans } from '../core/guardRuns';

interface Line {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
}

const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);

/** a–b に平行な実線（芯から reach まで）のうち、長さの share 以上を通っているものの、芯からのずれ */
function alongRows(a: Vec2, b: Vec2, lines: Line[], reach: number, share: number): number[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const at = (p: Vec2) => ({ s: (p.x - a.x) * u.x + (p.y - a.y) * u.y, o: (p.y - a.y) * u.x - (p.x - a.x) * u.y });
  const rows: { o: number; parts: [number, number][] }[] = [];
  for (const l of lines) {
    if (l.dashed) continue;
    const p = at(l.a);
    const q = at(l.b);
    if (Math.abs(p.o - q.o) > 8 || Math.abs(p.o) > reach) continue;
    const s0 = Math.max(0, Math.min(p.s, q.s));
    const s1 = Math.min(L, Math.max(p.s, q.s));
    if (s1 - s0 < 40) continue;
    const o = (p.o + q.o) / 2;
    const row = rows.find((r) => Math.abs(r.o - o) < 8);
    if (row) row.parts.push([s0, s1]);
    else rows.push({ o, parts: [[s0, s1]] });
  }
  return rows
    .filter((r) => {
      let e = 0;
      let sum = 0;
      for (const [s0, s1] of r.parts.sort((m, n) => m[0] - n[0])) {
        sum += Math.max(0, s1 - Math.max(s0, e));
        e = Math.max(e, s1);
      }
      return sum >= L * share;
    })
    .map((r) => r.o);
}

/** 壁の芯に沿う 2 本線の間隔が、壁の太さか（それぞれ長さの 6 割以上を通っている） */
export function wallWidePair(a: Vec2, b: Vec2, lines: Line[]): boolean {
  if (dist(a, b) < 300) return false;
  const long = alongRows(a, b, lines, 130, 0.6);
  return long.some((p) => p < -25 && long.some((q) => q > 25 && q - p >= 85 && q - p <= 170));
}

/** 縁に沿って、細い手すりの二重線（間隔 25〜70mm。長さの半分以上）がはっきり描かれているか */
export function railPair(a: Vec2, b: Vec2, lines: Line[]): boolean {
  const o = alongRows(a, b, lines, 200, 0.5);
  return o.some((p) => o.some((q) => q - p >= 25 && q - p <= 70));
}

/** 縁の外がこれなら、部屋側の縁ではない（階段の脇は階段の手すりの範囲） */
const NOT_ROOM = new Set<Room['type']>(['balcony', 'terrace', 'porch', 'void', 'stairs']);

/**
 * ひと続きの縁（端が 250mm 以内でつながる、吹抜に面した低い壁・手すりになる壁・壁の無い縁）で、長さの過半が腰壁なら、
 * 残りも腰壁でそろえる。細い手すりの線がはっきり描かれている所と、天井までの壁（drawn = cut）は、図の描き分けのまま。
 * 壁の無い縁は Room.lowEdges に入れる（階段の脇は階段の手すりの範囲なので含めない）。切り替え: globalThis.__NO_VOID_EDGE_EVEN
 */
function evenEdges(f: Floor, voids: Room[], faces: (w: Wall) => boolean, segs: Line[]): void {
  if ((globalThis as { __NO_VOID_EDGE_EVEN?: boolean }).__NO_VOID_EDGE_EVEN) return;
  const parts: { a: Vec2; b: Vec2; low: boolean; set: () => void }[] = [];
  for (const w of f.walls) if (!w.exterior && w.drawn !== 'cut' && faces(w)) parts.push({ a: w.a, b: w.b, low: w.guard === 'half' || w.topMm != null, set: () => (w.guard = 'half') });
  if (!parts.some((p) => p.low)) return;
  for (const r of voids)
    r.polygon.forEach((p, i) => {
      const q = r.polygon[(i + 1) % r.polygon.length];
      const L = dist(p, q);
      if (L < 300) return;
      const u = { x: (q.x - p.x) / L, y: (q.y - p.y) / L };
      for (const [s0, s1] of uncoveredSpans({ a: p, b: q }, f.walls, 150, 300)) {
        const at = (t: number, o = 0) => ({ x: p.x + u.x * L * t - u.y * o, y: p.y + u.y * L * t + u.x * o });
        const m = (s0 + s1) / 2;
        const out = pointInPolygon(at(m, 150), r.polygon) ? -200 : 200;
        const other = f.rooms.find((k) => pointInPolygon(at(m, out), k.polygon));
        // 階段の降り口には、立てるときに付けない（scene/stairMouths.ts）
        if (!other || NOT_ROOM.has(other.type)) continue;
        const [a, b] = [at(s0), at(s1)].map((k) => ({ x: Math.round(k.x), y: Math.round(k.y) }));
        parts.push({ a, b, low: false, set: () => (r.lowEdges = [...(r.lowEdges ?? []), { a, b }]) });
      }
    });
  const todo = new Set(parts);
  for (const first of parts) {
    if (!todo.delete(first)) continue;
    const run = [first];
    for (const p of run) for (const q of todo) if (Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) < 250 && todo.delete(q)) run.push(q);
    const sum = (ps: typeof run) => ps.reduce((n, p) => n + dist(p.a, p.b), 0);
    if (sum(run.filter((p) => p.low)) <= sum(run) / 2) continue;
    for (const p of run) if (!p.low && !railPair(p.a, p.b, segs)) p.set();
  }
}

export function readVoidEdges(floors: Floor[], planOf: (f: Floor) => { segs: Line[] } | undefined): void {
  if ((globalThis as { __NO_VOID_EDGE_WALLS?: boolean }).__NO_VOID_EDGE_WALLS) return;
  for (const f of floors) {
    if (f.level < 2) continue;
    const voids = f.rooms.filter((r) => r.type === 'void');
    const segs = voids.length ? planOf(f)?.segs : undefined;
    if (!segs) continue;
    const faces = (w: Wall) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const n = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
      const c = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
      const off = w.thickness / 2 + 80;
      const side = (sg: number) => voids.some((r) => pointInPolygon({ x: c.x + n.x * sg * off, y: c.y + n.y * sg * off }, r.polygon));
      return side(1) !== side(-1);
    };
    for (const w of f.walls) if (!w.exterior && w.drawn === 'thin' && w.topMm == null && !w.arc && faces(w) && wallWidePair(w.a, w.b, segs)) w.guard = 'half';
    evenEdges(f, voids, faces, segs);
  }
}
