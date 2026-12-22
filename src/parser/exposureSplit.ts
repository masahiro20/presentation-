/**
 * 外壁かどうかを、壁の区間ごとに決める（長い壁を、屋外に面する所と面しない所で分ける）。
 *
 * 1 本の長い壁の一部だけが屋外に面していると、壁全体が外壁（厚み 160・外壁の仕上げ・上の階の床の高さまで立ち上がる）になり、
 * LDK とホール・土間収納の間の内壁や、そこの引戸・戸まで外壁の建具になっていた。
 * 壁に沿って両側を見て、屋外に面する区間と面しない区間がどちらも 900mm 以上あれば、その境で壁を分ける。
 * 境は直交する壁の芯（300mm 以内）に合わせ、直交する壁が無い所では分けない（根拠の無い所で外壁を切らない）。
 * 戸・窓は、中心のある側の壁に入れる（開口の途中では分けない）。
 *
 * 元の動き（壁ごとに 1 つに決める）は globalThis.__NO_EXPOSURE_SPLIT
 */
import type { Vec2 } from '../core/types';

export interface SplittableWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  openings: { t0: number; t1: number }[];
  joinedA: boolean;
  joinedB: boolean;
  topMm?: number;
  balconyEdge?: unknown;
}

const STEP = 100;
const MIN_RUN = 900;
const SNAP = 300;

/** 壁 w を分ける位置（軸上の t）。分けないときは空 */
/** 壁の脇の点の状態: 屋外・部屋の中・どちらでもない（壁・線の上） */
export type SideKind = 'out' | 'room' | 'other';

export function exposureSplitPoints(w: SplittableWall, walls: SplittableWall[], sideAt: (p: Vec2) => SideKind, off: number): number[] {
  const L = w.t1 - w.t0;
  if (L < MIN_RUN * 2) return [];
  const at = (t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  // 屋外に面する（片側が屋外）・面しない（両側とも部屋の中）。どちらとも言えない点（壁・線の上）は数えない
  // 屋外に面する側が途中で入れ替わる壁（北の端は西が屋外・その先は東が中庭）も、そこで分ける: 1 本のままだと外壁の仕上げの向きが
  // 片側に決まり、もう片方の区間は外から見て内壁の面になる。+1 = n の側が屋外、-1 = 反対の側が屋外、0 = 面しない。
  // 両側とも屋外の点（袖壁・塀のような区間）は、向きを決められないので数えない。元の動き（面する・面しないだけ）は globalThis.__NO_EXPOSURE_SIDE_SPLIT
  const bySide = !(globalThis as { __NO_EXPOSURE_SIDE_SPLIT?: boolean }).__NO_EXPOSURE_SIDE_SPLIT;
  const exposed: number[] = [];
  const ts: number[] = [];
  for (let t = w.t0 + STEP / 2; t < w.t1; t += STEP) {
    const p = at(t);
    const s1 = sideAt({ x: p.x + w.n.x * off, y: p.y + w.n.y * off });
    const s2 = sideAt({ x: p.x - w.n.x * off, y: p.y - w.n.y * off });
    if (s1 === 'out' || s2 === 'out') {
      if (!bySide) exposed.push(1);
      else if (s1 === 'out' && s2 === 'out') continue;
      else exposed.push(s1 === 'out' ? 1 : -1);
    } else if (s1 === 'room' && s2 === 'room') exposed.push(0);
    else continue;
    ts.push(t);
  }
  // 続き（run）にまとめ、短い run（600mm 未満: 柱・戸の脇の升）は前の run に混ぜる
  const runs: { e: number; s: number; t: number }[] = [];
  for (let i = 0; i < ts.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.e === exposed[i]) last.t = ts[i] + STEP / 2;
    else runs.push({ e: exposed[i], s: ts[i] - STEP / 2, t: ts[i] + STEP / 2 });
  }
  for (let i = 1; i < runs.length; ) {
    if (runs[i].t - runs[i].s < 600) {
      runs[i - 1].t = runs[i].t;
      runs.splice(i, 1);
      if (i < runs.length && runs[i].e === runs[i - 1].e) {
        runs[i - 1].t = runs[i].t;
        runs.splice(i, 1);
      }
    } else i++;
  }
  if (runs.length < 2) return [];
  // 900mm 以上続く区間が、2 通り以上あること
  if (new Set(runs.filter((r) => r.t - r.s >= MIN_RUN).map((r) => r.e)).size < 2) return [];
  // 境を直交する壁の芯に合わせる
  const out: number[] = [];
  for (let i = 1; i < runs.length; i++) {
    const tb = runs[i].s;
    let best: number | null = null;
    for (const v of walls) {
      if (v === w) continue;
      const den = w.u.x * v.n.x + w.u.y * v.n.y;
      if (Math.abs(den) < 0.9) continue;
      const nwv = w.n.x * v.n.x + w.n.y * v.n.y;
      const t = (v.o - nwv * w.o) / den;
      if (Math.abs(t - tb) > SNAP) continue;
      // 交点が v の範囲（端から壁厚まで）にあること
      const p = at(t);
      const tv = p.x * v.u.x + p.y * v.u.y;
      if (tv < v.t0 - v.d - w.d || tv > v.t1 + v.d + w.d) continue;
      if (best == null || Math.abs(t - tb) < Math.abs(best - tb)) best = t;
    }
    if (best == null || best - w.t0 < 600 || w.t1 - best < 600) continue;
    // 開口の途中では分けない
    if (w.openings.some((op) => op.t0 < best! && op.t1 > best!)) continue;
    out.push(best);
  }
  return out;
}

/**
 * 屋外に面する所と面しない所が混じった長い壁を分ける。分けた壁の数を返す（walls を書き換える）。
 * 腰壁・手すり壁（topMm）とバルコニーの縁の壁は分けない
 */
export function splitWallsByExposure<W extends SplittableWall>(walls: W[], sideAt: (p: Vec2) => SideKind, offOf: (w: W) => number, skip: (w: W) => boolean = () => false): number {
  if ((globalThis as { __NO_EXPOSURE_SPLIT?: boolean }).__NO_EXPOSURE_SPLIT) return 0;
  let count = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.topMm != null || w.balconyEdge || skip(w)) continue;
    const cuts = exposureSplitPoints(w, walls, sideAt, offOf(w));
    if (!cuts.length) continue;
    const bounds = [w.t0, ...cuts.sort((p, q) => p - q), w.t1];
    const parts: W[] = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const t0 = bounds[k];
      const t1 = bounds[k + 1];
      parts.push({
        ...w,
        t0,
        t1,
        a: { x: w.u.x * t0 + w.n.x * w.o, y: w.u.y * t0 + w.n.y * w.o },
        b: { x: w.u.x * t1 + w.n.x * w.o, y: w.u.y * t1 + w.n.y * w.o },
        openings: w.openings.filter((op) => (op.t0 + op.t1) / 2 >= t0 && (op.t0 + op.t1) / 2 < t1),
        joinedA: k === 0 ? w.joinedA : true,
        joinedB: k + 2 === bounds.length ? w.joinedB : true,
      });
    }
    walls.splice(i, 1, ...parts);
    i += parts.length - 1;
    count++;
  }
  return count;
}
