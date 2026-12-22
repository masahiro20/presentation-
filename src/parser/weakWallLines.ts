/**
 * 「弱い壁」を、図面に線のある所だけにする。
 *
 * 弱い壁（壁片は柱の塗りだけで、残りは帯の中の線 1 本を根拠にした窓・開口）は、両端の柱の印の間を 1 本につないで読む。
 * 線が途中までしか無い（階段の縁の線が階段の所で終わり、その先のホールには何も描かれていない）と、
 * 何も描かれていない所まで壁（全長「開口」）が通り、1 つのホールが 2 室に分かれていた。
 * 壁の帯の中に、壁と平行な線が 600mm 以上続けて無い区間は、根拠の線が無いので壁にしない。
 * 使う所（assemble.ts）: 玄関の区画から分けた「框の先の床」が、線の無い区間をはさんでホールに接していれば、同じホールにして、その区間を壁から切り取る。
 * （弱い壁を最初に丸ごと切ると、階段の縁として働いている区間まで扱いが変わり、階段の区画が取れなくなる。区画が決まったあとで、線の無い区間だけを外す）
 *
 * 元の動きは globalThis.__NO_WEAK_WALL_LINES
 */
import type { Vec2 } from '../core/types';
import { cutSpans, type NameCrossWall } from './nameCrossWalls';

/** 線の無い区間がこれ以上続いたら切り取る（mm） */
const MIN_GAP = 600;
/** 線の切れ目がこれ以下なら続きとして数える（mm。直交する線・柱の印をまたぐ） */
const JOIN = 150;

/** 弱い壁 w の軸の上で、帯の中に平行な線がある区間（[t0, t1] の並び。つないで昇順） */
export function lineCoverAlong(w: NameCrossWall, segs: { a: Vec2; b: Vec2 }[]): [number, number][] {
  const reach = w.d / 2 + 30;
  const ivs: [number, number][] = [];
  for (const s of segs) {
    const na = s.a.x * w.n.x + s.a.y * w.n.y - w.o;
    const nb = s.b.x * w.n.x + s.b.y * w.n.y - w.o;
    if (Math.abs(na) > reach || Math.abs(nb) > reach) continue;
    const ta = s.a.x * w.u.x + s.a.y * w.u.y;
    const tb = s.b.x * w.u.x + s.b.y * w.u.y;
    const lo = Math.min(ta, tb);
    const hi = Math.max(ta, tb);
    if (hi - lo < 30 || hi <= w.t0 || lo >= w.t1) continue;
    ivs.push([lo, hi]);
  }
  ivs.sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const iv of ivs) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + JOIN) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

/** 弱い壁 w の、帯の中に平行な線が 600mm 以上続けて無い区間 */
export function linelessSpans(w: NameCrossWall, segs: { a: Vec2; b: Vec2 }[]): [number, number][] {
  if ((globalThis as { __NO_WEAK_WALL_LINES?: boolean }).__NO_WEAK_WALL_LINES) return [];
  const gaps: [number, number][] = [];
  let cur = w.t0;
  for (const [a, b] of lineCoverAlong(w, segs)) {
    if (a - cur >= MIN_GAP) gaps.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (w.t1 - cur >= MIN_GAP) gaps.push([cur, w.t1]);
  return gaps;
}

/**
 * 壁 w から spans を切り取った残りに置き換える（walls を書き換える）。
 * 開口は残りの範囲に切り詰める。開口の物（オブジェクト）は最初の残りでそのまま使う（「印の無い開口」などの覚えが、物で引かれているため）
 */
export function cutWeakSpans<W extends NameCrossWall>(walls: W[], w: W, spans: [number, number][]): void {
  const i = walls.indexOf(w);
  if (i < 0 || !spans.length) return;
  const orig = w.openings.map((op) => ({ op, t0: op.t0, t1: op.t1 }));
  const used = new Set<object>();
  const parts = cutSpans(w, spans);
  for (const part of parts) {
    part.openings = orig
      .map(({ op, t0, t1 }) => {
        const lo = Math.max(t0, part.t0);
        const hi = Math.min(t1, part.t1);
        if (hi - lo < 100) return null;
        if (used.has(op)) return { ...op, t0: lo, t1: hi };
        used.add(op);
        op.t0 = lo;
        op.t1 = hi;
        return op;
      })
      .filter((op): op is W['openings'][number] => op != null);
  }
  walls.splice(i, 1, ...parts);
}

/**
 * 壁 w の区間 [t0, t1] を、壁と直交してまっすぐ横切る線（両側へ 300mm 以上はみ出す）の本数（位置 50mm 刻みで数える）。
 *
 * 床の目地（タイルの升目）は、壁・建具のある所では止まる。印の無い弱い開口（柱の印の間に細い線が通っているだけ）を
 * 目地の線が何本も横切って両側へ続いていれば、そこは壁でも建具でもなく、ひと続きの床（土間）に描かれた目地の 1 本を拾ったもの
 * （ひと続きの土間が「土間」と名前の無い「室」に分かれていた）。4 本以上で床の目地とみる。
 * 元の動きは globalThis.__NO_FLOOR_PATTERN_CROSS
 */
export function patternCrossings(w: NameCrossWall, t0: number, t1: number, segs: { a: Vec2; b: Vec2 }[]): number {
  if ((globalThis as { __NO_FLOOR_PATTERN_CROSS?: boolean }).__NO_FLOOR_PATTERN_CROSS) return 0;
  const REACH = 300;
  const at = new Set<number>();
  for (const s of segs) {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const L = Math.hypot(dx, dy);
    if (L < 2 * REACH) continue;
    // 壁と直交（2° 以内）
    if (Math.abs((dx * w.u.x + dy * w.u.y) / L) > 0.035) continue;
    const na = s.a.x * w.n.x + s.a.y * w.n.y - w.o;
    const nb = s.b.x * w.n.x + s.b.y * w.n.y - w.o;
    if (Math.min(na, nb) > -REACH || Math.max(na, nb) < REACH) continue;
    const t = ((s.a.x + s.b.x) / 2) * w.u.x + ((s.a.y + s.b.y) / 2) * w.u.y;
    if (t < t0 + 30 || t > t1 - 30) continue;
    at.add(Math.round(t / 50));
  }
  return at.size;
}

/** 床の目地とみる本数 */
export const PATTERN_CROSS_MIN = 4;
