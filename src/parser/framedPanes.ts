/**
 * 枠のついたガラスの記号: 壁厚の中心を通る太めの線 1 本と、その両端の「枠」（壁厚と同じ長さの、線に直交する短い線）。
 *
 * 壁の塗りに白抜きをして描いた窓は walls.ts が読む。ガラス張りの間仕切り（猫部屋・土間の間仕切り）は、壁の塗りが無く、
 * 枠つきのガラスだけが並ぶので、壁としても窓としても読めず、部屋の境に何も無いことになっていた。
 * 読んだガラスのうち、いまの壁の開口に無いものを返す（壁の上なら開口を足し、壁が無ければ壁ごと足すのは assemble.ts）。
 * 切り替え: globalThis.__NO_FRAMED_PANES
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

export interface FramedPane {
  /** ガラスの線の両端（枠の外側まで） */
  a: Vec2;
  b: Vec2;
  /** 枠の長さ（壁の厚み） */
  d: number;
}

export function findFramedPanes(segs: Seg[]): FramedPane[] {
  if ((globalThis as { __NO_FRAMED_PANES?: boolean }).__NO_FRAMED_PANES) return [];
  const heavy = segs.filter((s) => s.source === 'stroke' && !s.dashed && s.width >= 0.3);
  const len = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
  const caps = heavy.filter((s) => len(s) >= 80 && len(s) <= 200);
  const out: FramedPane[] = [];
  for (const s of heavy) {
    const L = len(s);
    if (L < 300 || L > 4600) continue;
    const u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
    /** 端 p に、線に直交して p を真ん中に持つ枠の線があるか。その長さと、外側の枠の線までの奥行 */
    const cap = (p: Vec2, sign: number): { d: number; out: number } | null => {
      let best: { d: number; out: number } | null = null;
      const depth: { d: number; t: number }[] = [];
      for (const c of caps) {
        const cl = len(c);
        if (Math.abs(((c.b.x - c.a.x) * u.x + (c.b.y - c.a.y) * u.y) / cl) > 0.05) continue;
        const m = { x: (c.a.x + c.b.x) / 2 - p.x, y: (c.a.y + c.b.y) / 2 - p.y };
        if (Math.abs(-m.x * u.y + m.y * u.x) > 8) continue;
        const t = (m.x * u.x + m.y * u.y) * sign;
        if (t >= -6 && t <= 45) depth.push({ d: cl, t });
      }
      for (const q of depth) if (q.t <= 6 && depth.some((r) => r.t >= 12 && Math.abs(r.d - q.d) <= 6)) best = { d: q.d, out: Math.max(...depth.filter((r) => Math.abs(r.d - q.d) <= 6).map((r) => r.t)) };
      return best;
    };
    const A = cap(s.a, -1);
    const B = cap(s.b, 1);
    if (!A || !B || Math.abs(A.d - B.d) > 6) continue;
    const a = { x: s.a.x - u.x * A.out, y: s.a.y - u.y * A.out };
    const b = { x: s.b.x + u.x * B.out, y: s.b.y + u.y * B.out };
    if (out.some((q) => Math.min(Math.hypot(q.a.x - a.x, q.a.y - a.y), Math.hypot(q.a.x - b.x, q.a.y - b.y)) < 30)) continue;
    out.push({ a, b, d: A.d });
  }
  return out;
}

/** 読み取り途中の壁（assemble.ts の WWall） */
interface PaneWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  g: number;
  openings: { g: number; o: number; d: number; t0: number; t1: number; kind: string; confidence: number }[];
  joinedA: boolean;
  joinedB: boolean;
}

const distSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2));
  return Math.hypot(p.x - a.x - (b.x - a.x) * t, p.y - a.y - (b.y - a.y) * t);
};

/**
 * 読んだガラスのうち、いまの壁の開口に無いものを walls に足す。
 *  - ガラスが壁の上にある（向きが 5° 以内）→ その壁に窓を足す
 *  - 壁が無い → 両端が、ほかの壁か、ほかのガラスの端に届く（250mm 以内）ものだけ、壁ごと足す（家具の枠・庭の柵を拾わないように）
 */
export function addFramedPanes<W extends PaneWall>(walls: W[], panes: FramedPane[]): (FramedPane & { newWall: boolean })[] {
  const out: (FramedPane & { newWall: boolean })[] = [];
  const free: FramedPane[] = [];
  const op = (w: PaneWall, t0: number, t1: number) => ({ g: w.g, o: w.o, d: w.d, t0, t1, kind: 'window', confidence: 0.75, inner: 1, sash: 1, filledEnd: true, framed: true }) as unknown as W['openings'][number];
  for (const q of panes) {
    const c = { x: (q.a.x + q.b.x) / 2, y: (q.a.y + q.b.y) / 2 };
    const L = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
    const v = { x: (q.b.x - q.a.x) / L, y: (q.b.y - q.a.y) / L };
    const par = walls.filter((w) => Math.abs(w.u.x * v.x + w.u.y * v.y) > 0.996);
    // もう窓・戸として読めている（外壁の外側の帯に描いた窓は、通り芯の壁へ移してあるので 200mm まで見る）
    const read = par.some((w) => {
      if (Math.abs(c.x * w.n.x + c.y * w.n.y - w.o) > w.d / 2 + 200) return false;
      const t = c.x * w.u.x + c.y * w.u.y;
      return w.openings.some((o) => o.t0 - 20 <= t && o.t1 + 20 >= t);
    });
    if (read) continue;
    const on = par.find((w) => distSeg(c, w.a, w.b) <= w.d / 2);
    if (!on) {
      if (!walls.some((w) => distSeg(c, w.a, w.b) <= w.d / 2 + 60)) free.push(q);
      continue;
    }
    const ts = [q.a, q.b].map((p) => p.x * on.u.x + p.y * on.u.y).sort((x, y) => x - y);
    let lo = Math.max(ts[0], on.t0);
    let hi = Math.min(ts[1], on.t1);
    // となりの窓・戸と枠が重なって描かれた分（10cm まで）は除く
    for (const o of on.openings) {
      if (o.t0 < hi && o.t0 > hi - 100) hi = o.t0;
      if (o.t1 > lo && o.t1 < lo + 100) lo = o.t1;
    }
    if (hi - lo < Math.max(250, L * 0.75) || on.openings.some((o) => o.t0 < hi - 30 && o.t1 > lo + 30)) continue;
    on.openings.push(op(on, lo, hi));
    on.openings.sort((x, y) => x.t0 - y.t0);
    out.push({ ...q, newWall: false });
  }
  // 壁の無いガラス: 端が壁かほかのガラスの端に届くか。届く先まで壁を延ばす
  const REACH = 250;
  const reachOf = (p: Vec2, v: Vec2, self: FramedPane, others: FramedPane[]): number | null => {
    // 端から先へ伸ばした線の上（REACH まで）で、最初に当たる壁・ガラス
    for (let e = 0; e <= REACH; e += 10) {
      const x = { x: p.x + v.x * e, y: p.y + v.y * e };
      const w = walls.find((q) => distSeg(x, q.a, q.b) <= q.d / 2);
      if (w) return e + w.d / 2;
      const f = others.find((q) => q !== self && distSeg(x, q.a, q.b) <= self.d / 2 + 5);
      if (f) return e + self.d / 2;
    }
    return null;
  };
  let live = free.slice();
  for (;;) {
    const next = live.filter((q) => {
      const L = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
      const v = { x: (q.b.x - q.a.x) / L, y: (q.b.y - q.a.y) / L };
      return reachOf(q.a, { x: -v.x, y: -v.y }, q, live) != null && reachOf(q.b, v, q, live) != null;
    });
    if (next.length === live.length) break;
    live = next;
  }
  const made: W[] = [];
  live.forEach((q, i) => {
    const [a, b] = q.b.x - q.a.x + (q.b.y - q.a.y) >= 0 ? [q.a, q.b] : [q.b, q.a];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const n = { x: -u.y, y: u.x };
    const t = a.x * u.x + a.y * u.y;
    const o = a.x * n.x + a.y * n.y;
    const e0 = reachOf(a, { x: -u.x, y: -u.y }, q, live)!;
    const e1 = reachOf(b, u, q, live)!;
    const d = Math.round(q.d);
    const w = { a: { x: a.x - u.x * e0, y: a.y - u.y * e0 }, b: { x: b.x + u.x * e1, y: b.y + u.y * e1 }, u, n, d, t0: t - e0, t1: t + L + e1, o, g: -(8000 + i), openings: [] as W['openings'], joinedA: true, joinedB: true } as unknown as W;
    w.openings.push(op(w, t, t + L));
    made.push(w);
    out.push({ ...q, newWall: true });
  });
  walls.push(...made);
  return out;
}
