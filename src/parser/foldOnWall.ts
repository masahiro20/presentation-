/**
 * 壁の切れ目として読めていない折れ戸（収納の前）
 *
 * 敷居と垂れ壁の線を壁と同じ太さで描く図面では、収納の前が端から端まで 1 枚の壁に読まれ、折れ戸の記号（くの字）だけが
 * 壁の前に残る。戸の無い収納になるので、3D では入れない箱になっていた。
 *
 * 決まり: 壁の面にくの字の足が付き、直角の壁と直角の壁の間（600〜3000mm）の幅と、くの字の板の幅の合計が合う（7 割〜1.3 倍）なら、
 * そこが折れ戸の間口。くの字は間口の端に寄っていること（foldFronts と同じ見方）。開き戸・窓・玄関のある所は触らない。
 * 切り替え: globalThis.__NO_FOLD_ON_WALL
 */
import type { Opening, Wall } from '../core/types';
import type { Seg } from './walls';
import { detectChevrons } from './doorLeaves';

export function foldsOnWalls(walls: Wall[], openings: Opening[], segs: Seg[]): number {
  if ((globalThis as { __NO_FOLD_ON_WALL?: boolean }).__NO_FOLD_ON_WALL) return 0;
  const chevs = detectChevrons(segs);
  if (!chevs.length) return 0;
  let added = 0;
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 700 || w.exterior) continue;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    if (Math.abs(u.x) > 0.02 && Math.abs(u.y) > 0.02) continue;
    const T = (p: { x: number; y: number }) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
    const N = (p: { x: number; y: number }) => -(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x;
    // 壁の面に両足の付いたくの字（1 枚の板を 2 本の線で描いたものは 1 つに数え、長いほうを板の幅とする）
    const on: { m: number; side: number; leg: number }[] = [];
    for (const c of chevs) {
      const [n0, n1] = [N(c.f0), N(c.f1)];
      if (Math.abs(n0 - n1) > 30 || Math.abs(n0) > w.thickness / 2 + 60) continue;
      const m = (T(c.f0) + T(c.f1)) / 2;
      const side = Math.sign(N(c.apex));
      if (Math.abs(N(c.apex)) < c.leg * 0.6) continue;
      const same = on.find((q) => q.side === side && Math.abs(q.m - m) < 90);
      if (same) same.leg = Math.max(same.leg, c.leg);
      else on.push({ m, side, leg: c.leg });
    }
    if (!on.length) continue;
    // 直角の壁の面で区切る
    const cuts: [number, number][] = [[-1e9, 0], [L, 1e9]];
    for (const v of walls) {
      if (v === w) continue;
      const vl = Math.hypot(v.b.x - v.a.x, v.b.y - v.a.y) || 1;
      if (Math.abs(((v.b.x - v.a.x) / vl) * u.x + ((v.b.y - v.a.y) / vl) * u.y) > 0.05) continue;
      const [na, nb] = [N(v.a), N(v.b)];
      if (Math.min(na, nb) > w.thickness / 2 + 40 || Math.max(na, nb) < -w.thickness / 2 - 40) continue;
      const t = T(v.a);
      cuts.push([t - v.thickness / 2, t + v.thickness / 2]);
    }
    cuts.sort((p, q) => p[0] - q[0]);
    let lo = 0;
    for (const [c0, c1] of cuts) {
      const [t0, t1] = [lo, c0];
      lo = Math.max(lo, c1);
      const span = t1 - t0;
      if (span < 600 || span > 3000) continue;
      const mates = on.filter((c) => c.m > t0 && c.m < t1);
      const total = mates.reduce((n, c) => n + c.leg * 2, 0);
      if (!mates.length || mates.length > 4 || mates.some((c) => c.side !== mates[0].side)) continue;
      if (total < span * 0.7 || total > span * 1.3) continue;
      if (!mates.every((c) => Math.min(c.m - t0, t1 - c.m) < c.leg * 1.6 + 100)) continue;
      const here = openings.filter((o) => o.wallId === w.id && o.t1 > t0 && o.t0 < t1);
      if (here.some((o) => o.kind !== 'sliding' && o.kind !== 'open') || here.some((o) => o.t1 - o.t0 > span * 0.8)) continue;
      for (const o of here) openings.splice(openings.indexOf(o), 1);
      let k = openings.length + 1;
      while (openings.some((o) => o.id === `${w.id}-O${k}`)) k++;
      openings.push({ id: `${w.id}-O${k}`, wallId: w.id, kind: 'sliding', t0: Math.round(t0 + 20), t1: Math.round(t1 - 20), sill: 0, height: 2000, confidence: 0.75 });
      added++;
    }
  }
  return added;
}
