/**
 * 将来の間仕切り（子供室①・②のように、いまは 1 室で、後から壁を立てる所）
 *
 * 壁の厚みの 2 本の破線（間 60〜200mm）が、向かい合う壁の間を渡って描かれる。破線は、線種ではなく短い線の並びで書き出されることが多いので、
 * 同じ直線に並ぶ短い線（10〜150mm が 8 本以上、すき間 120mm まで）を 1 本につないでから、2 本の組を探す。
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

interface Run {
  h: boolean;
  o: number;
  t0: number;
  t1: number;
}

/** 組になった 2 本の破線の真ん中の線（長さ 1.5〜5m）。元に戻す切り替え: globalThis.__NO_FUTURE_PARTITION */
export function futurePartitions(segs: Seg[]): { a: Vec2; b: Vec2 }[] {
  if ((globalThis as { __NO_FUTURE_PARTITION?: boolean }).__NO_FUTURE_PARTITION) return [];
  const runs: Run[] = [];
  const bits = new Map<string, Run[]>();
  for (const s of segs) {
    if (s.source !== 'stroke') continue;
    const dx = Math.abs(s.b.x - s.a.x);
    const dy = Math.abs(s.b.y - s.a.y);
    if (Math.min(dx, dy) > 2) continue;
    const h = dx > dy;
    const L = Math.max(dx, dy);
    const o = h ? (s.a.y + s.b.y) / 2 : (s.a.x + s.b.x) / 2;
    const r = { h, o, t0: h ? Math.min(s.a.x, s.b.x) : Math.min(s.a.y, s.b.y), t1: h ? Math.max(s.a.x, s.b.x) : Math.max(s.a.y, s.b.y) };
    if (s.dashed) {
      if (L >= 1500 && L <= 5000) runs.push(r);
    } else if (L >= 10 && L <= 150) {
      const k = `${h ? 'h' : 'v'}${Math.round(o / 3)}`;
      const l = bits.get(k);
      if (l) l.push(r);
      else bits.set(k, [r]);
    }
  }
  for (const l of bits.values()) {
    if (l.length < 8) continue;
    l.sort((a, b) => a.t0 - b.t0);
    let cur: Run | null = null;
    let n = 0;
    const flush = () => {
      if (cur && n >= 8 && cur.t1 - cur.t0 >= 1500 && cur.t1 - cur.t0 <= 5000) runs.push(cur);
    };
    for (const q of l) {
      if (cur && q.t0 - cur.t1 >= 5 && q.t0 - cur.t1 <= 120) {
        cur.t1 = q.t1;
        n++;
      } else if (!cur || q.t0 - cur.t1 > 120) {
        flush();
        cur = { ...q };
        n = 1;
      }
    }
    flush();
  }
  const out: { a: Vec2; b: Vec2 }[] = [];
  runs.forEach((p, i) => {
    for (const q of runs.slice(i + 1)) {
      const gap = Math.abs(p.o - q.o);
      if (p.h !== q.h || gap < 60 || gap > 200 || Math.abs(p.t0 - q.t0) > 60 || Math.abs(p.t1 - q.t1) > 60) continue;
      const o = (p.o + q.o) / 2;
      const [t0, t1] = [Math.min(p.t0, q.t0), Math.max(p.t1, q.t1)];
      out.push(p.h ? { a: { x: t0, y: o }, b: { x: t1, y: o } } : { a: { x: o, y: t0 }, b: { x: o, y: t1 } });
    }
  });
  return out;
}
