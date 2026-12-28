/**
 * 図面の段の線から読んだ列の並び（Stair.flights）の、向きの付け替えと段割り。
 * flights は階段の範囲・昇り口の辺を基準にした割合で持つので、同じ階段を上の階の図の「降りる階段」として持つときは、
 * 実際の位置を保ったまま、その階段の範囲と口の辺に合わせて書き直す（昇る順 ↔ 降りる順も入れ替わる）。
 */
import type { Stair, StairFlight } from './types';

type P = { x: number; y: number };
export interface StairFrame {
  u: P;
  r: P;
  o: P;
  Ls: number;
  Lt: number;
}

const rd = (v: number) => Math.round(v * 1e4) / 1e4;
const at = (F: StairFrame, s: number, t: number): P => ({ x: F.o.x + F.u.x * s * F.Ls + F.r.x * t * F.Lt, y: F.o.y + F.u.y * s * F.Ls + F.r.y * t * F.Lt });
const back = (F: StairFrame, p: P): [number, number] => [rd(((p.x - F.o.x) * F.u.x + (p.y - F.o.y) * F.u.y) / F.Ls), rd(((p.x - F.o.x) * F.r.x + (p.y - F.o.y) * F.r.y) / F.Lt)];

/** 列の並び fl（枠 A）を、枠 B から見た、逆にたどる並びにする（昇る階段 ↔ 上の階の図の降りる階段） */
export function reversedFlights(fl: StairFlight[], A: StairFrame, B: StairFrame): StairFlight[] {
  return [...fl].reverse().map((f) => {
    // 進む向きの始点・終点の側の角を、逆の順に
    const a = back(B, at(A, f.s1, f.t1));
    const b = back(B, at(A, f.s0, f.t0));
    const lo = (i: 0 | 1) => Math.min(a[i], b[i]);
    const hi = (i: 0 | 1) => Math.max(a[i], b[i]);
    const turned = Math.abs(A.u.x * B.u.x + A.u.y * B.u.y) < 0.5;
    if (f.polys) return { ...f, s0: lo(0), s1: hi(0), t0: lo(1), t1: hi(1), polys: [...f.polys].reverse().map((q) => [...q].reverse().map(([s, t]) => back(B, at(A, s, t)))) };
    const across = !!f.across !== turned;
    const out: StairFlight = { n: f.n, s0: across ? lo(0) : a[0], s1: across ? hi(0) : b[0], t0: across ? a[1] : lo(1), t1: across ? b[1] : hi(1) };
    if (f.landing) return { ...out, s0: lo(0), s1: hi(0), t0: lo(1), t1: hi(1), landing: true };
    return across ? { ...out, across: true } : out;
  });
}

/** 図の段の線から読んだ列の並びを持つ、階から階までの階段か（途中の高さの床につながる階段の flights は、つくりが別） */
export const isLinedStair = (s: Pick<Stair, 'flights' | 'fromMid' | 'toMid'>): boolean => !!s.flights && s.fromMid == null && s.toMid == null;
