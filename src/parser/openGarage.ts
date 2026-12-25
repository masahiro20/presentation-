/**
 * 前面が開いた車庫（シャッターの無いビルトインガレージ）の間口。
 *
 * 前面は、軒先の線・土間の線・桁の破線が引いてあるだけで壁も建具も無い。外とつながって見えるので「車庫」の字があっても部屋にならず、
 * 建物の角が大きく欠けた形になっていた（チケット 62）。
 * 「車庫」の字を挟む 2 枚の平行な壁の端が、同じ直線の上にそろっていて、その間に沿って線が通っている所を、開いた間口とする。
 * 切り替え: globalThis.__NO_OPEN_GARAGE
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

interface Band {
  a: Vec2;
  b: Vec2;
  d: number;
}

export function openGarageFronts(names: readonly Vec2[], segs: readonly Seg[], walls: readonly Band[]): Band[] {
  if ((globalThis as { __NO_OPEN_GARAGE?: boolean }).__NO_OPEN_GARAGE) return [];
  const out: Band[] = [];
  for (const p of names) {
    let best: { band: Band; dist: number } | null = null;
    for (const v of [true, false]) {
      // v = 間口が縦（x 一定）。間口に突き当たる壁は横向き
      const O = (q: Vec2) => (v ? q.x : q.y);
      const T = (q: Vec2) => (v ? q.y : q.x);
      const ends: { o: number; t: number; dir: number; d: number }[] = [];
      for (const w of walls) {
        if (Math.abs(T(w.a) - T(w.b)) > 5) continue;
        const [lo, hi] = O(w.a) < O(w.b) ? [w.a, w.b] : [w.b, w.a];
        ends.push({ o: O(lo), t: T(lo), dir: 1, d: w.d }, { o: O(hi), t: T(hi), dir: -1, d: w.d });
      }
      for (const e of ends)
        for (const f of ends) {
          const W = f.t - e.t;
          if (e.dir !== f.dir || W < 2200 || W > 7000 || Math.abs(e.o - f.o) > 120) continue;
          if (T(p) < e.t + 300 || T(p) > f.t - 300) continue;
          const o = e.dir > 0 ? Math.min(e.o, f.o) + e.d / 2 : Math.max(e.o, f.o) - e.d / 2;
          const dist = (O(p) - o) * e.dir;
          if (dist < 500 || dist > 7000) continue;
          const [t0, t1] = [e.t + e.d / 2, f.t - f.d / 2];
          // 間口に壁がかかっていない
          if (walls.some((w) => Math.abs(O(w.a) - O(w.b)) < 5 && Math.abs(O(w.a) - o) < 400 && Math.min(Math.max(T(w.a), T(w.b)), t1) - Math.max(Math.min(T(w.a), T(w.b)), t0) > 200)) continue;
          // 間口に沿った線（軒先・桁・土間。実線でも破線でも）が、幅のほとんどに通っている
          const N = 40;
          const hit = new Array<boolean>(N).fill(false);
          for (const s of segs) {
            if (s.source !== 'stroke' || Math.abs(O(s.a) - O(s.b)) > 5 || Math.abs(O(s.a) - o) > 250) continue;
            const [a, b] = [Math.min(T(s.a), T(s.b)) - 60, Math.max(T(s.a), T(s.b)) + 60];
            for (let i = 0; i < N; i++) {
              const t = t0 + ((i + 0.5) / N) * (t1 - t0);
              if (t > a && t < b) hit[i] = true;
            }
          }
          if (hit.filter(Boolean).length < N * 0.85) continue;
          if (best && best.dist <= dist) continue;
          const at = (t: number): Vec2 => (v ? { x: o, y: t } : { x: t, y: o });
          best = { band: { a: at(e.t), b: at(f.t), d: e.d }, dist };
        }
    }
    if (best) out.push(best.band);
  }
  return out;
}
