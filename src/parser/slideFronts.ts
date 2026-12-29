/**
 * 部屋の境いっぱいの引戸（引違い・3 枚連動の襖など）。
 *
 * 他社の CAD では、閉まった引戸の板を「2 本線の細い四角」で描き、板 1 枚ごとに板の厚みだけずらして、端を少し重ねて並べる。
 * 両端が直交する壁に突き当たる所では、同じ通りに壁片が無いので「壁の途切れ」にならず、戸も部屋の境も抜けて、
 * 和室とリビング・押入と和室がひと続きになっていた。
 *
 * 決まり: 段違いに並ぶ板が 2 枚以上あり、並びの両端が、直交する壁（300mm 以内）に届くこと。
 * 外壁の中の引違い窓も同じ形なので、同じ通りに壁か窓・戸が読めている所は触らない（建具なしと読んだ開口だけは引戸に直す）。
 * 切り替え: globalThis.__NO_SLIDE_FRONT
 */
import type { Vec2 } from '../core/types';
import type { DetectedOpening, Seg } from './walls';

interface Ln { o: number; t0: number; t1: number }
interface Leaf { o: number; t0: number; t1: number }
interface W { a: Vec2; b: Vec2; d: number; openings: DetectedOpening[] }

/** 段違いに並ぶ引戸の板の並び。h = 横向き、o = 並びの芯 */
export interface SlideRow { h: boolean; o: number; t0: number; t1: number; n: number }

export function slideRows(segs: readonly Seg[]): SlideRow[] {
  const rows: SlideRow[] = [];
  for (const h of [true, false]) {
    const par: Ln[] = [];
    const caps: { t: number; o0: number; o1: number }[] = [];
    for (const s of segs) {
      if (s.source !== 'stroke' || s.dashed) continue;
      const [ta, tb, oa, ob] = h ? [s.a.x, s.b.x, s.a.y, s.b.y] : [s.a.y, s.b.y, s.a.x, s.b.x];
      const [dt, dn] = [Math.abs(ta - tb), Math.abs(oa - ob)];
      if (dn <= 2 && dt >= 500) par.push({ o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
      else if (dt <= 2 && dn >= 15 && dn <= 90) caps.push({ t: (ta + tb) / 2, o0: Math.min(oa, ob), o1: Math.max(oa, ob) });
    }
    par.sort((p, q) => p.o - q.o);
    caps.sort((p, q) => p.t - q.t);
    const capped = (t: number, o0: number, o1: number) => {
      let lo = 0;
      let hi = caps.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (caps[m].t < t - 8) lo = m + 1;
        else hi = m;
      }
      for (; lo < caps.length && caps[lo].t <= t + 8; lo++) if (caps[lo].o0 <= o0 + 8 && caps[lo].o1 >= o1 - 8) return true;
      return false;
    };
    // 板: 短いほうの線の区間。相手の線は、となりの板と続けて引かれて長いことがある
    const leaves: Leaf[] = [];
    for (let i = 0; i < par.length; i++)
      for (let j = i + 1; j < par.length && par[j].o - par[i].o <= 50; j++) {
        const [p, q] = [par[i], par[j]];
        if (q.o - p.o < 18) continue;
        const l = p.t1 - p.t0 <= q.t1 - q.t0 ? p : q;
        const m = l === p ? q : p;
        if (l.t1 - l.t0 > 1900 || m.t0 > l.t0 + 12 || m.t1 < l.t1 - 12) continue;
        if (!capped(l.t0, p.o, q.o) && !capped(l.t1, p.o, q.o)) continue;
        const o = (p.o + q.o) / 2;
        if (!leaves.some((k) => Math.abs(k.o - o) < 6 && Math.abs(k.t0 - l.t0) < 15 && Math.abs(k.t1 - l.t1) < 15)) leaves.push({ o, t0: l.t0, t1: l.t1 });
      }
    leaves.sort((p, q) => p.t0 - q.t0);
    const used = new Set<Leaf>();
    for (const first of leaves) {
      if (used.has(first)) continue;
      const row = [first];
      for (;;) {
        const last = row[row.length - 1];
        // 段違いに重なる板か、同じ段で突き合わせる板（4 枚建ての真ん中の 2 枚）
        const step = (k: Leaf) => (Math.abs(k.o - last.o) >= 15 && Math.abs(k.o - last.o) <= 60 && k.t0 >= last.t1 - 90) || (Math.abs(k.o - last.o) < 6 && k.t0 >= last.t1 - 15);
        const next = leaves.find((k) => !used.has(k) && !row.includes(k) && k.t0 <= last.t1 + 15 && step(k) && Math.max(k.t1 - k.t0, last.t1 - last.t0) <= Math.min(k.t1 - k.t0, last.t1 - last.t0) * 2.2);
        if (!next) break;
        row.push(next);
      }
      if (!row.some((k) => Math.abs(k.o - first.o) >= 15)) continue;
      row.forEach((k) => used.add(k));
      const os = row.map((k) => k.o);
      rows.push({ h, o: (Math.min(...os) + Math.max(...os)) / 2, t0: first.t0, t1: row[row.length - 1].t1, n: row.length });
    }
  }
  return rows;
}

/** 引戸だけの部屋の境。walls に読めていないものを返し、建具なしと読んだ開口は、その場で引戸（window。室内では引戸になる）に直す */
export function slideFronts(segs: readonly Seg[], walls: readonly W[]): { a: Vec2; b: Vec2 }[] {
  if ((globalThis as { __NO_SLIDE_FRONT?: boolean }).__NO_SLIDE_FRONT) return [];
  const out: { a: Vec2; b: Vec2 }[] = [];
  for (const r of slideRows(segs)) {
    if (r.t1 - r.t0 < 1200 || r.t1 - r.t0 > 5000) continue;
    const ax = walls.map((w) => {
      const h = Math.abs(w.b.x - w.a.x) > Math.abs(w.b.y - w.a.y);
      return { w, h, o: h ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2, t0: h ? Math.min(w.a.x, w.b.x) : Math.min(w.a.y, w.b.y), t1: h ? Math.max(w.a.x, w.b.x) : Math.max(w.a.y, w.b.y) };
    });
    // 同じ通り（250mm まで）に壁・開口がある所: 建具なしの開口なら引戸に直すだけ
    const same = ax.filter((w) => w.h === r.h && Math.abs(w.o - r.o) <= w.w.d / 2 + 190 && Math.min(w.t1, r.t1) - Math.max(w.t0, r.t0) > (r.t1 - r.t0) * 0.25);
    if (same.length) {
      const mid = (r.t0 + r.t1) / 2;
      for (const s of same)
        for (const op of s.w.openings) {
          const L = Math.hypot(s.w.b.x - s.w.a.x, s.w.b.y - s.w.a.y) || 1;
          const at = ((r.h ? mid : r.o) - s.w.a.x) * ((s.w.b.x - s.w.a.x) / L) + ((r.h ? r.o : mid) - s.w.a.y) * ((s.w.b.y - s.w.a.y) / L);
          const base = (s.w as { t0?: number }).t0 ?? 0;
          const w = op.t1 - op.t0;
          if (op.kind === 'open' && Math.abs((op.t0 + op.t1) / 2 - base - at) <= 200 && Math.abs(w - (r.t1 - r.t0)) <= 350) Object.assign(op, { kind: 'window', confidence: 0.8 });
        }
      continue;
    }
    /** 端 t から外へ 300mm までにある、直交する壁の芯 */
    const reach = (t: number, dir: 1 | -1) => {
      const hit = ax.filter((w) => w.h !== r.h && w.t0 <= r.o + 60 && w.t1 >= r.o - 60 && (w.o - t) * dir >= -w.w.d / 2 - 20 && (w.o - t) * dir <= w.w.d / 2 + 240).sort((p, q) => Math.abs(p.o - t) - Math.abs(q.o - t))[0];
      return hit ? hit.o : null;
    };
    const [t0, t1] = [reach(r.t0, -1), reach(r.t1, 1)];
    if (t0 == null || t1 == null) continue;
    const at = (t: number): Vec2 => (r.h ? { x: t, y: r.o } : { x: r.o, y: t });
    out.push({ a: at(t0), b: at(t1) });
  }
  return out;
}
