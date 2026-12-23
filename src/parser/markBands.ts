/**
 * 通り口の印が横切っているのに、壁も建具も読めていない所: 塗りの無い枠の線だけで描いた幅の広い引戸・引込戸。
 *
 * 壁を塗りで描く図面では、壁の候補を塗りの輪郭だけに絞る（家具・サッシの線を除くため）。端から端まで引戸の壁は塗りが無いので、
 * 壁ごと消えて、部屋と部屋の間が何も無い穴になっていた（個室と LDK の間の 1.6m の引戸、ホールと階段の間の 1.9m の引戸、LDK を仕切る 3.4m の引込戸）。
 * 決まり: 印（passMarks.ts）を直角にはさむ、平行な 2 本の枠の線（間隔 80〜180mm、どちらも印の両側へ 400mm 以上続く）があり、
 * 重なる長さが 1,200〜4,000mm なら、そこを引戸の壁にする。もう壁のある所・塗りのある所には足さない。
 * 同じ帯を 2 つの印が横切っていれば 1 つにする。元に戻す切り替え: globalThis.__NO_MARK_BAND
 */
import type { Vec2 } from '../core/types';
import type { PassMark } from './passMarks';
import type { Seg } from './walls';

export interface MarkBand {
  a: Vec2;
  b: Vec2;
  /** 2 本の枠の線の間隔（壁の厚み） */
  d: number;
}

/** covered: その点がもう壁の上か */
export function bandsAtMarks(marks: PassMark[], segs: Seg[], covered: (p: Vec2) => boolean): MarkBand[] {
  if ((globalThis as { __NO_MARK_BAND?: boolean }).__NO_MARK_BAND) return [];
  const out: MarkBand[] = [];
  const free = marks.filter((k) => k.len >= 350 && !covered({ x: (k.a.x + k.b.x) / 2, y: (k.a.y + k.b.y) / 2 }));
  if (!free.length) return out;
  const strokes = segs.filter((s) => s.source === 'stroke' && !s.dashed && s.width >= 0.3 && Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) >= 500);
  for (const k of free) {
    const c = { x: (k.a.x + k.b.x) / 2, y: (k.a.y + k.b.y) / 2 };
    const n = { x: (k.b.x - k.a.x) / k.len, y: (k.b.y - k.a.y) / k.len };
    const u = { x: -n.y, y: n.x };
    if (out.some((w) => distToBand(c, w) <= w.d / 2)) continue;
    // 印に直角な線を、印の中心からのずれ o と、帯に沿った区間で並べる
    const lines: { o: number; t0: number; t1: number }[] = [];
    for (const s of strokes) {
      const oa = (s.a.x - c.x) * n.x + (s.a.y - c.y) * n.y;
      const ob = (s.b.x - c.x) * n.x + (s.b.y - c.y) * n.y;
      if (Math.abs(oa - ob) > 4 || Math.abs(oa) > 130) continue;
      const ta = (s.a.x - c.x) * u.x + (s.a.y - c.y) * u.y;
      const tb = (s.b.x - c.x) * u.x + (s.b.y - c.y) * u.y;
      if (Math.min(ta, tb) > -400 || Math.max(ta, tb) < 400) continue;
      lines.push({ o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
    }
    let best: { o: number; d: number; t0: number; t1: number } | null = null;
    for (const p of lines)
      for (const q of lines) {
        const d = q.o - p.o;
        if (p.o >= -25 || q.o <= 25 || d < 80 || d > 180) continue;
        const t0 = Math.max(p.t0, q.t0);
        const t1 = Math.min(p.t1, q.t1);
        if (t1 - t0 < 1200 || t1 - t0 > 4000 || t0 > -400 || t1 < 400) continue;
        // いちばん長く重なる組。同じ長さなら外側の 2 本
        if (!best || t1 - t0 > best.t1 - best.t0 + 20 || (t1 - t0 > best.t1 - best.t0 - 20 && d > best.d)) best = { o: (p.o + q.o) / 2, d, t0, t1 };
      }
    if (!best) continue;
    const at = (t: number): Vec2 => ({ x: c.x + u.x * t + n.x * best!.o, y: c.y + u.y * t + n.y * best!.o });
    const L = best.t1 - best.t0;
    // 帯の中ほどがもう壁なら足さない
    if ([0.2, 0.35, 0.5, 0.65, 0.8].filter((f) => covered(at(best!.t0 + L * f))).length >= 2) continue;
    out.push({ a: at(best.t0), b: at(best.t1), d: best.d });
  }
  return out;
}

function distToBand(p: Vec2, w: MarkBand): number {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const t = Math.max(0, Math.min(L, (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y));
  return Math.hypot(p.x - w.a.x - u.x * t, p.y - w.a.y - u.y * t);
}
