/**
 * ひと続きのホールの読み直し（室名「ホール」の床と、その先の室名の無い床を分けている、図面に描かれていない区切りを見つける）
 *
 * 壁の読み取りは、同じ直線上の壁の端と端の間（2m ほどまで）を「戸か出入口があるかもしれない所」として区切る。
 * ホールは壁の端が向かい合う所が多く、床が続いているだけの所も区切られやすい。
 * 区切りの帯の中に、区切りに沿った線（戸の板・サッシ・上がり框・見切り・手すり）が 1 本も描かれていなければ、床はひと続き。
 */
import type { Vec2 } from '../core/types';

export interface JoinWall {
  u: Vec2;
  n: Vec2;
  o: number;
  d: number;
  t0: number;
  t1: number;
  openings: { t0: number; t1: number; kind: string; confidence: number }[];
}

export interface HallJoinSpan<W> {
  wall: W;
  t0: number;
  t1: number;
  /** なくなる側（室名の無い床）の区画 */
  from: number;
  /** 残る側（「ホール」と書いた床）の区画 */
  to: number;
}

/** 床がひと続きと言えるのに要る、線の無い区間の長さ（人が通れる幅） */
const MIN_SPAN = 700;

export function hallJoinSpans<W extends JoinWall>(
  walls: W[],
  labelAt: (p: Vec2) => number,
  isHall: (label: number) => boolean,
  isNameless: (label: number) => boolean,
  segs: { a: Vec2; b: Vec2 }[],
  res: number,
): HallJoinSpan<W>[] {
  const out: HallJoinSpan<W>[] = [];
  const STEP = 50;
  for (const w of walls) {
    const gaps = w.openings.filter((op) => op.kind === 'open' || (op.kind === 'window' && op.confidence <= 0.7));
    if (!gaps.length) continue;
    // 区切りに沿った線（帯の中。両端の柱の面をかすめる短い線は数えない）
    const drawn: [number, number][] = [];
    const bits: { t0: number; t1: number; o: number }[] = [];
    for (const s of segs) {
      const oa = s.a.x * w.n.x + s.a.y * w.n.y - w.o;
      const ob = s.b.x * w.n.x + s.b.y * w.n.y - w.o;
      if (Math.abs(oa) > w.d / 2 + 15 || Math.abs(ob) > w.d / 2 + 15 || Math.abs(oa - ob) > 20) continue;
      const ta = s.a.x * w.u.x + s.a.y * w.u.y;
      const tb = s.b.x * w.u.x + s.b.y * w.u.y;
      const L = Math.abs(tb - ta);
      if (L >= 6 && L < 1000) bits.push({ t0: Math.min(ta, tb), t1: Math.max(ta, tb), o: oa });
      if (L >= 60) drawn.push([Math.min(ta, tb), Math.max(ta, tb)]);
    }
    // 通り芯の一点鎖線（長い線と点が交互に並ぶ）は、床に描かれた区切りではない。切り替え: globalThis.__NO_HALL_CHAIN_LINE
    if (!(globalThis as { __NO_HALL_CHAIN_LINE?: boolean }).__NO_HALL_CHAIN_LINE)
      for (const c of chainBits(bits)) {
        const k = drawn.findIndex(([a, b]) => a === c.t0 && b === c.t1);
        if (k >= 0) drawn.splice(k, 1);
      }
    const at = (t: number, off: number): number => labelAt({ x: w.u.x * t + w.n.x * (w.o + off), y: w.u.y * t + w.n.y * (w.o + off) });
    const off = w.d / 2 + 2.5 * res;
    for (const op of gaps) {
      let run: { t0: number; t1: number; from: number; to: number } | null = null;
      const flush = () => {
        if (run && run.t1 - run.t0 >= MIN_SPAN) out.push({ wall: w, ...run });
        run = null;
      };
      for (let t = op.t0; t + STEP <= op.t1 + 1e-6; t += STEP) {
        const m = t + STEP / 2;
        const la = at(m, off);
        const lb = at(m, -off);
        const from = isNameless(la) && la ? la : isNameless(lb) && lb ? lb : 0;
        const to = from === la ? lb : la;
        const ok = from && to && from !== to && isHall(to) && !drawn.some(([a, b]) => a < t + STEP - 5 && b > t + 5);
        if (!ok) {
          flush();
          continue;
        }
        if (run && (run as { from: number }).from === from && (run as { to: number }).to === to) (run as { t1: number }).t1 = t + STEP;
        else {
          flush();
          run = { t0: t, t1: t + STEP, from, to };
        }
      }
      flush();
    }
  }
  return out;
}

/**
 * 一点鎖線の部品: 長い線と、その 1/3 以下の点が、同じくらいのすき間（10cm 以下）で交互に並ぶもの。
 * 6 つ以上続くか、同じ長さの長い線 2 本の間に点が 1 つある形（切れ端）が見えていれば、そう読む
 */
export function chainBits<T extends { t0: number; t1: number; o: number }>(bits: T[]): T[] {
  const out: T[] = [];
  const left = bits.slice().sort((a, b) => a.t0 - b.t0);
  const len = (q: T) => q.t1 - q.t0;
  while (left.length) {
    const run = [left.shift()!];
    for (let i = 0; i < left.length; i++) {
      const p = run[run.length - 1];
      const q = left[i];
      if (Math.abs(q.o - p.o) > 3) continue;
      const gap = q.t0 - p.t1;
      if (gap > 100) break;
      const [s, l] = [len(p), len(q)].sort((a, b) => a - b);
      if (gap < 1 || l < 40 || s > l / 3 || gap > s * 1.6 + 25) continue;
      const g0 = run.length > 1 ? p.t0 - run[run.length - 2].t1 : gap;
      if (Math.abs(gap - g0) > g0 * 0.4 + 6) continue;
      run.push(q);
    }
    const piece = run.length >= 3 && run.some((q, i) => i >= 2 && len(q) > 3 * len(run[i - 1]) && Math.abs(len(q) - len(run[i - 2])) < len(q) * 0.05 && Math.abs(q.t0 - run[i - 1].t1 - (run[i - 1].t0 - run[i - 2].t1)) < 6);
    if (run.length < 6 && !piece) continue;
    out.push(...run);
    for (const q of run) if (left.includes(q)) left.splice(left.indexOf(q), 1);
  }
  return out;
}
