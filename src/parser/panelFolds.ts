/**
 * 板を 2 本線（細長い四角）で描いた折れ戸の「くの字」を拾う。
 * 1 本線のくの字は doorLeaves.ts の detectChevrons が読む。板に厚みを付けて描く図面では、頂点に四角の角が集まって「くの字」と見られず、
 * 収納の折れ戸が引戸・窓になっていた（スイッチ panelFolds）。
 */
import type { Vec2 } from '../core/types';
import type { Chevron } from './doorLeaves';
import type { Seg } from './walls';

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** 板（細長い四角の長い辺 2 本）の中心線 */
function panels(segs: Seg[]): { a: Vec2; b: Vec2; len: number; gap: number }[] {
  const ls = segs
    .filter((s) => s.source !== 'fill' && !s.dashed)
    .map((s) => ({ a: s.a, b: s.b, len: dist(s.a, s.b) }))
    .filter((s) => {
      if (s.len < 180 || s.len > 700) return false;
      // 開いた形で描くので、壁に対して斜め（縦横の線は棚・家具・サッシ）
      const [dx, dy] = [Math.abs(s.b.x - s.a.x), Math.abs(s.b.y - s.a.y)];
      return Math.min(dx, dy) > s.len * 0.1;
    });
  const out: { a: Vec2; b: Vec2; len: number; gap: number }[] = [];
  for (let i = 0; i < ls.length; i++)
    for (let j = i + 1; j < ls.length; j++) {
      const [p, q0] = [ls[i], ls[j]];
      if (Math.abs(p.len - q0.len) > p.len * 0.04 || dist(p.a, q0.a) > 800) continue;
      const q = dist(p.a, q0.a) + dist(p.b, q0.b) <= dist(p.a, q0.b) + dist(p.b, q0.a) ? q0 : { a: q0.b, b: q0.a };
      const [ga, gb] = [dist(p.a, q.a), dist(p.b, q.b)];
      if (ga < 12 || ga > 60 || Math.abs(ga - gb) > 12) continue;
      // 四角: 両端の辺が長い辺に直角
      const cos = ((p.b.x - p.a.x) * (q.a.x - p.a.x) + (p.b.y - p.a.y) * (q.a.y - p.a.y)) / (p.len * ga);
      if (Math.abs(cos) > 0.3) continue;
      const c = { a: mid(p.a, q.a), b: mid(p.b, q.b), len: p.len, gap: ga };
      // 同じ四角を重ねて描いた分は 1 つに
      if (!out.some((o) => Math.min(dist(o.a, c.a) + dist(o.b, c.b), dist(o.a, c.b) + dist(o.b, c.a)) < 20)) out.push(c);
    }
  return out;
}

export function panelChevrons(segs: Seg[]): Chevron[] {
  const ps = panels(segs);
  const out: Chevron[] = [];
  for (let i = 0; i < ps.length; i++)
    for (let j = i + 1; j < ps.length; j++) {
      const [p, q] = [ps[i], ps[j]];
      if (Math.abs(p.len - q.len) > Math.max(p.len, q.len) * 0.12) continue;
      for (const [pa, pf] of [[p.a, p.b], [p.b, p.a]])
        for (const [qa, qf] of [[q.a, q.b], [q.b, q.a]]) {
          // 頂点: 板の厚みの 2 倍ほどまで離れて見える
          if (dist(pa, qa) > Math.max(p.gap, q.gap) * 2 + 10) continue;
          const apex = mid(pa, qa);
          const cos = ((pf.x - apex.x) * (qf.x - apex.x) + (pf.y - apex.y) * (qf.y - apex.y)) / (dist(pf, apex) * dist(qf, apex) || 1);
          const ang = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
          if (ang < 14 || ang > 80) continue;
          out.push({ apex, f0: pf, f1: qf, leg: (p.len + q.len) / 2 });
        }
    }
  return out;
}
