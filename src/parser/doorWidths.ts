/**
 * 戸の記号から、種類と幅を読み直す（チケット 46）。どちらも図面に描かれた記号そのものが根拠。
 *
 * 1. 自由戸（両側に開く戸）: 戸の板を壁の両側へ 90 度開いた所に描き、戸先の道すじが半円になる。
 *    開き戸の記号（1/4 円）ではないので読めず、壁の切れ目の全幅の引戸になっていた。
 *    半円の中心と、半円の真ん中の点が、どちらも壁の上にある → 中心（吊元）からその点（戸先）までの開き戸。
 * 2. 3 枚以上の引戸: 同じ長さの板の線が、少しずつ（10〜40mm）ずれた平行な線の上に、端を重ねて順に並ぶ。
 *    白抜きの継ぎ目で途中までの幅に読まれていた → 板の並びの端から端までの幅にする。
 */
import type { Opening, Vec2, Wall } from '../core/types';
import { bez, circleOf } from './doorLeaves';
import type { Arc, Seg } from './walls';

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/** 半円（1〜4 本の円弧をつないだもの）: 中心・半径・真ん中の点 */
export function halfCircles(arcs: Arc[]): { c: Vec2; r: number; mid: Vec2 }[] {
  const groups: { c: Vec2; r: number; pts: Vec2[]; sweep: number }[] = [];
  for (const a of arcs) {
    const m = bez(a, 0.5);
    const q = circleOf(a.p0, m, a.p3);
    if (!q || q.r < 550 || q.r > 1150) continue;
    // 円弧でない曲線は外す
    if ([0.25, 0.75].some((t) => Math.abs(dist(bez(a, t), q.c) - q.r) > q.r * 0.04)) continue;
    const half = Math.asin(Math.min(1, dist(a.p0, a.p3) / 2 / q.r)) * 2;
    const g = groups.find((x) => dist(x.c, q.c) < 60 && Math.abs(x.r - q.r) < 40);
    if (g) {
      g.pts.push(a.p0, m, a.p3);
      g.sweep += half;
    } else groups.push({ c: q.c, r: q.r, pts: [a.p0, m, a.p3], sweep: half });
  }
  const out: { c: Vec2; r: number; mid: Vec2 }[] = [];
  for (const g of groups) {
    if (g.sweep < Math.PI * 0.85 || g.sweep > Math.PI * 1.12) continue;
    let e: [Vec2, Vec2] = [g.pts[0], g.pts[1]];
    for (const p of g.pts) for (const q of g.pts) if (dist(p, q) > dist(...e)) e = [p, q];
    if (dist(...e) < g.r * 1.9) continue;
    const c = { x: (e[0].x + e[1].x) / 2, y: (e[0].y + e[1].y) / 2 };
    const n = { x: -(e[1].y - e[0].y) / dist(...e), y: (e[1].x - e[0].x) / dist(...e) };
    const side = Math.sign(g.pts.reduce((s, p) => s + (p.x - c.x) * n.x + (p.y - c.y) * n.y, 0));
    out.push({ c, r: g.r, mid: { x: c.x + n.x * side * g.r, y: c.y + n.y * side * g.r } });
  }
  return out;
}

function frame(w: Wall) {
  const L = dist(w.a, w.b) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  return { L, along: (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, off: (p: Vec2) => -(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x };
}

/** 自由戸の記号のある開口を、その幅の開き戸にする。直した数を返す */
export function freeSwingDoors(walls: Wall[], openings: Opening[], arcs: Arc[]): number {
  if ((globalThis as { __NO_FREE_SWING?: boolean }).__NO_FREE_SWING) return 0;
  let n = 0;
  for (const h of halfCircles(arcs))
    for (const w of walls) {
      const { L, along, off } = frame(w);
      if (Math.abs(off(h.c)) > w.thickness / 2 + 40 || Math.abs(off(h.mid)) > w.thickness / 2 + 40) continue;
      const [t0, t1] = [along(h.c), along(h.mid)].sort((x, y) => x - y);
      if (t0 < -20 || t1 > L + 20) continue;
      const op = openings.find((o) => o.wallId === w.id && (o.kind === 'sliding' || o.kind === 'open' || o.kind === 'door') && Math.min(o.t1, t1) - Math.max(o.t0, t0) > (t1 - t0) * 0.7);
      if (!op) continue;
      Object.assign(op, { kind: 'door', t0: Math.max(0, t0), t1: Math.min(L, t1), hingeAtStart: along(h.c) < along(h.mid), swingSide: op.swingSide ?? 1, confidence: 0.95 });
      delete op.leaf;
      n++;
      break;
    }
  return n;
}

/** 3 枚以上の板が端を重ねて並ぶ引戸を、並びの幅にする。直した数を返す */
export function panelRunSliding(walls: Wall[], openings: Opening[], segs: Seg[]): number {
  if ((globalThis as { __NO_PANEL_RUN?: boolean }).__NO_PANEL_RUN) return 0;
  let n = 0;
  for (const op of openings) {
    if (op.kind !== 'sliding' || (op.confidence ?? 1) <= 0.5) continue;
    const w = walls.find((x) => x.id === op.wallId);
    if (!w) continue;
    const { L, along, off } = frame(w);
    const ps = segs
      .filter((s) => s.source === 'stroke' && Math.abs(off(s.a)) < w.thickness / 2 + 120 && Math.abs(off(s.a) - off(s.b)) < 3)
      .map((s) => ({ t0: Math.min(along(s.a), along(s.b)), t1: Math.max(along(s.a), along(s.b)), o: off(s.a) }))
      .filter((p) => p.t1 - p.t0 >= 550 && p.t1 - p.t0 <= 1300)
      .sort((p, q) => p.t0 - q.t0);
    let best: typeof ps = [];
    for (const first of ps) {
      const run = [first];
      let step = 0;
      for (;;) {
        const last = run[run.length - 1];
        const next = ps.find((q) => {
          const lap = last.t1 - q.t0;
          const d = q.o - last.o;
          return lap >= 15 && lap <= 110 && Math.abs(q.t1 - q.t0 - (first.t1 - first.t0)) <= 12 && Math.abs(d) >= 8 && Math.abs(d) <= 45 && (!step || Math.sign(d) === step);
        });
        if (!next) break;
        step = Math.sign(next.o - last.o);
        run.push(next);
      }
      if (run.length >= 3 && run.length > best.length) best = run;
    }
    if (!best.length) continue;
    const t0 = Math.max(0, best[0].t0);
    const t1 = Math.min(L, best[best.length - 1].t1);
    if (t0 > op.t0 + 60 || t1 < op.t1 - 60 || t1 - t0 < op.t1 - op.t0 + 200) continue;
    if (openings.some((o) => o !== op && o.wallId === w.id && o.t1 > t0 && o.t0 < t1)) continue;
    op.t0 = t0;
    op.t1 = t1;
    n++;
  }
  return n;
}
