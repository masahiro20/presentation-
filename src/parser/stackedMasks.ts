/**
 * 壁の上の白抜きを、壁の厚みの中で 2 枚（サッシの分と額縁の分など）に分けて重ねる図面がある。
 * 1 枚ずつ見ると壁の厚みの半分しか抜けていないので、開口ではないと読んでいた（外壁の窓が 1 つも出ない）。
 * 長い辺どうしが接していて、長さがほぼ同じ白い四角は、1 枚の白抜きとして扱う（スイッチ stackedMasks）。
 */
import type { Vec2 } from '../core/types';

interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** 軸に沿った四角なら外枠（mm）。そうでなければ null */
function rectOf(poly: Vec2[]): Rect | null {
  const closed = poly.length === 5 && Math.hypot(poly[0].x - poly[4].x, poly[0].y - poly[4].y) < 1;
  if (poly.length !== 4 && !closed) return null;
  const q = poly.slice(0, 4);
  for (let i = 0; i < 4; i++) {
    const [a, b] = [q[i], q[(i + 1) % 4]];
    if (Math.abs(a.x - b.x) > 2 && Math.abs(a.y - b.y) > 2) return null;
  }
  const [xs, ys] = [q.map((p) => p.x), q.map((p) => p.y)];
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** 重ねて 1 枚になる白抜きをまとめる（mm） */
export function joinStackedMasks(masks: Vec2[][]): Vec2[][] {
  const out: Vec2[][] = [];
  const rects: Rect[] = [];
  for (const m of masks) {
    const r = rectOf(m);
    // 壁の厚みの中の白抜き（長さ 25cm 以上・厚み 2〜30cm）だけ
    const [w, h] = r ? [r.x1 - r.x0, r.y1 - r.y0] : [0, 0];
    if (r && Math.max(w, h) >= 250 && Math.min(w, h) >= 20 && Math.min(w, h) <= 300) rects.push(r);
    else out.push(m);
  }
  const touch = (a: Rect, b: Rect): boolean => {
    const along = (a0: number, a1: number, b0: number, b1: number, c0: number, c1: number, d0: number, d1: number) => {
      const long = Math.max(a1 - a0, b1 - b0);
      if (long < 250 || a1 - a0 <= c1 - c0 || b1 - b0 <= d1 - d0) return false;
      if (Math.min(a1, b1) - Math.max(a0, b0) < long * 0.9) return false;
      // 長い辺どうしが接している（すき間・重なり 15mm まで）。まとめても壁の厚み（35cm まで）に収まる
      return Math.abs(Math.max(c0, d0) - Math.min(c1, d1)) <= 15 && Math.max(c1, d1) - Math.min(c0, d0) <= 350;
    };
    return along(a.x0, a.x1, b.x0, b.x1, a.y0, a.y1, b.y0, b.y1) || along(a.y0, a.y1, b.y0, b.y1, a.x0, a.x1, b.x0, b.x1);
  };
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++)
      if (touch(rects[i], rects[j])) {
        const [a, b] = [rects[i], rects[j]];
        rects[i] = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) };
        rects.splice(j, 1);
        j = i;
      }
  return [...out, ...rects.map((r) => [{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 }])];
}
