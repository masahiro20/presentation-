/**
 * 階段の脇の手すり壁（チケット 46）。
 *
 * 木の色の帯（幅 70〜140mm）で描いた手すり壁は、段の手すりの二重線・段の線と重なって「壁」に読めないことがあり、
 * 階段とホールの間が何も無い縁になっていた。
 * 図面の根拠: 木の色の帯が、階段の昇り降りの向きの辺（脇の辺）に沿って 9 割以上通っていて、その外側が人の通る部屋。
 * 昇り口・降り口の辺の帯は、口をふさぐかもしれないので読まない。
 */
import type { Room, RoomType, Stair, Vec2, Wall } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';

const PASS: RoomType[] = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'study', 'other', 'stairs'];

export function stairSideRails(bands: Vec2[][], stairs: Stair[], walls: Pick<Wall, 'a' | 'b' | 'thickness'>[], rooms: Room[]): { a: Vec2; b: Vec2; thickness: number }[] {
  if ((globalThis as { __NO_STAIR_BAND_RAIL?: boolean }).__NO_STAIR_BAND_RAIL) return [];
  const out: { a: Vec2; b: Vec2; thickness: number }[] = [];
  for (const poly of bands) {
    const xs = poly.map((p) => p.x);
    const ys = poly.map((p) => p.y);
    const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const vertical = b.maxY - b.minY > b.maxX - b.minX;
    const T = vertical ? b.maxX - b.minX : b.maxY - b.minY;
    const [t0, t1] = vertical ? [b.minY, b.maxY] : [b.minX, b.maxX];
    if (T < 70 || T > 140 || t1 - t0 < 1200) continue;
    const c = vertical ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2;
    for (const s of stairs) {
      if (s.tilt) continue;
      // 昇り降りの向きに沿った辺だけ（かね折れは、昇り口の列に沿った辺）
      if ((s.entry === 'n' || s.entry === 's') !== vertical) continue;
      const [lo, hi, s0, s1] = vertical ? [s.minX, s.maxX, s.minY, s.maxY] : [s.minY, s.maxY, s.minX, s.maxX];
      const side = Math.abs(c - lo) <= 120 ? -1 : Math.abs(c - hi) <= 120 ? 1 : 0;
      if (!side || Math.min(t1, s1) - Math.max(t0, s0) < (s1 - s0) * 0.9 || t1 > s1 + 200 || t0 < s0 - 200) continue;
      const at = (t: number, off: number): Vec2 => (vertical ? { x: c + off, y: t } : { x: t, y: c + off });
      const mids = [0.2, 0.5, 0.8].map((k) => t0 + (t1 - t0) * k);
      // もう壁がある
      if (mids.some((t) => walls.some((w) => distPointSegment(at(t, 0), w.a, w.b) < w.thickness / 2 + 90))) continue;
      // 外側が人の通る部屋（吹抜の側は 3D が仕様の手すりを付ける）。階段とホールがまだ 1 つの「階段」の区画のこともある
      if (mids.some((t) => stairs.some((q) => { const p = at(t, side * 200); return p.x > q.minX && p.x < q.maxX && p.y > q.minY && p.y < q.maxY; }))) continue;
      if (!mids.every((t) => rooms.some((r) => PASS.includes(r.type) && pointInPolygon(at(t, side * 200), r.polygon)))) continue;
      if (out.some((o) => distPointSegment(at(mids[1], 0), o.a, o.b) < 150)) continue;
      out.push({ a: at(t0, 0), b: at(t1, 0), thickness: Math.round(T) });
    }
  }
  return out;
}
