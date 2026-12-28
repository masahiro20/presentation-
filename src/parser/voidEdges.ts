/**
 * 吹抜の縁の腰壁: 図面で、壁の太さ（85〜170mm）の 2 本線だけで描かれ（壁の色では塗られていない）、吹抜に面する内壁は、
 * 天井までの壁でも細い手すりでもなく、腰壁。3D は仕様の「吹抜の手すり」ではなく、図のとおり腰壁で立てる（Wall.guard = 'half'）。
 *
 * 細い手すりは 30〜50mm の二重線で描かれるので、線の間隔で見分けられる（壁の太さの 2 本線に「H1000」「1100」と書いた図がある）。
 * 壁を色で塗らない図面（drawn の印が無い）では、天井までの壁との違いが分からないので何もしない。
 * 人の指定（吹抜ごとの手すりの種類・「納まり」の手すり）が優先。元の動きに戻す切り替え: globalThis.__NO_VOID_EDGE_WALLS
 */
import type { Floor, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';

interface Line {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
}

/** 壁の芯に沿う 2 本線の間隔が、壁の太さか（それぞれ長さの 6 割以上を通っている） */
export function wallWidePair(a: Vec2, b: Vec2, lines: Line[]): boolean {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (L < 300) return false;
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const at = (p: Vec2) => ({ s: (p.x - a.x) * u.x + (p.y - a.y) * u.y, o: (p.y - a.y) * u.x - (p.x - a.x) * u.y });
  const rows: { o: number; parts: [number, number][] }[] = [];
  for (const l of lines) {
    if (l.dashed) continue;
    const p = at(l.a);
    const q = at(l.b);
    if (Math.abs(p.o - q.o) > 8 || Math.abs(p.o) > 130) continue;
    const s0 = Math.max(0, Math.min(p.s, q.s));
    const s1 = Math.min(L, Math.max(p.s, q.s));
    if (s1 - s0 < 40) continue;
    const o = (p.o + q.o) / 2;
    const row = rows.find((r) => Math.abs(r.o - o) < 8);
    if (row) row.parts.push([s0, s1]);
    else rows.push({ o, parts: [[s0, s1]] });
  }
  const long = rows
    .filter((r) => {
      let e = 0;
      let sum = 0;
      for (const [s0, s1] of r.parts.sort((m, n) => m[0] - n[0])) {
        sum += Math.max(0, s1 - Math.max(s0, e));
        e = Math.max(e, s1);
      }
      return sum >= L * 0.6;
    })
    .map((r) => r.o);
  return long.some((p) => p < -25 && long.some((q) => q > 25 && q - p >= 85 && q - p <= 170));
}

export function readVoidEdges(floors: Floor[], planOf: (f: Floor) => { segs: Line[] } | undefined): void {
  if ((globalThis as { __NO_VOID_EDGE_WALLS?: boolean }).__NO_VOID_EDGE_WALLS) return;
  for (const f of floors) {
    if (f.level < 2) continue;
    const voids = f.rooms.filter((r) => r.type === 'void');
    const segs = voids.length ? planOf(f)?.segs : undefined;
    if (!segs) continue;
    for (const w of f.walls) {
      if (w.exterior || w.drawn !== 'thin' || w.topMm != null || w.arc) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const n = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
      const c = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
      const off = w.thickness / 2 + 80;
      const side = (sg: number) => voids.some((r) => pointInPolygon({ x: c.x + n.x * sg * off, y: c.y + n.y * sg * off }, r.polygon));
      if (side(1) !== side(-1) && wallWidePair(w.a, w.b, segs)) w.guard = 'half';
    }
  }
}
