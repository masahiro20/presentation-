/**
 * 開き戸の円弧（吊元を中心にした 1/4 円）が描いてあるのに、窓・引戸・建具なしの開口と読んでいた所を、開き戸にする。
 *
 * 外壁のテラスドア・勝手口はサッシの線の中に描かれるので「窓」に、枠と沓摺の 2 本の線がある室内の戸は、
 * 閉じた位置の 2 本の線から「引戸」になっていた。円弧は開き戸にしか付かないので、開口の端に吊元があり、
 * 半径が開口の幅と合い、片方の端が閉じた戸先・もう片方が開いた戸先になっているものは、開き戸。
 *
 * 直角に曲がった先の壁の戸は、開いた板がこちらの壁に沿うので同じ形に見える。その円弧をほかの戸が使っているときは変えない。
 * 切り替え: globalThis.__NO_SWING_ARC
 */
import type { Opening, Vec2, Wall } from '../core/types';
import type { Arc } from './walls';
import { quarterArcs, type Quarter } from './doorLeaves';

type W = Pick<Wall, 'id' | 'a' | 'b' | 'thickness'>;

const frame = (w: W) => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  return {
    T: (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y,
    N: (p: Vec2) => -(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x,
  };
};

/**
 * 戸の開く弧だけ。曲がった壁（R 壁）は、壁の厚さだけ離れた同心の弧 2 本で描かれ、端が戸の枠に付くと戸の弧と同じ形に見えるので外す。
 * 切り替え: globalThis.__NO_ROUND_WALL_ARC
 */
export function swingQuarters(arcs: Arc[]): Quarter[] {
  const qs = quarterArcs(arcs);
  if ((globalThis as { __NO_ROUND_WALL_ARC?: boolean }).__NO_ROUND_WALL_ARC) return qs;
  const mid = (q: Quarter) => Math.atan2((q.e0.y + q.e1.y) / 2 - q.c.y, (q.e0.x + q.e1.x) / 2 - q.c.x);
  return qs.filter((q) => !qs.some((o) => {
    const dr = Math.abs(o.r - q.r);
    return dr >= 60 && dr <= 260 && Math.hypot(o.c.x - q.c.x, o.c.y - q.c.y) <= 60 && Math.cos(mid(o) - mid(q)) > 0.95;
  }));
}

/** 円弧 q が、壁 w の区間 t0〜t1 を閉じる戸のものか。吊元の側と、開く側 */
export function swingOf(w: W, t0: number, t1: number, q: Quarter): { hingeAtStart: boolean; swingSide: 1 | -1 } | null {
  const { T, N } = frame(w);
  const width = t1 - t0;
  if (q.r < 450 || q.r < width * 0.78 || q.r > width * 1.15) return null;
  const n0 = N(q.c);
  if (Math.abs(n0) > w.thickness / 2 + 60) return null;
  for (const [tj, dir] of [[t0, 1], [t1, -1]] as const) {
    if (Math.abs(T(q.c) - tj) > 150) continue;
    for (const [shut, open] of [[q.e0, q.e1], [q.e1, q.e0]]) {
      const along = (T(shut) - T(q.c)) * dir;
      const out = N(open) - n0;
      if (along < q.r * 0.8 || Math.abs(N(shut) - n0) > q.r * 0.3 || Math.abs(out) < q.r * 0.8) continue;
      return { hingeAtStart: dir > 0, swingSide: out > 0 ? 1 : -1 };
    }
  }
  return null;
}

/** 円弧のある窓・引戸・開口を開き戸にする（openings を書き換える）。直した数を返す */
export function swingByArc(walls: W[], openings: Opening[], arcs: Arc[]): number {
  if ((globalThis as { __NO_SWING_ARC?: boolean }).__NO_SWING_ARC) return 0;
  const quarters = swingQuarters(arcs);
  const byId = new Map(walls.map((w) => [w.id, w]));
  const hits = (o: Opening) => {
    const w = byId.get(o.wallId);
    return w ? quarters.flatMap((q) => { const s = swingOf(w, o.t0, o.t1, q); return s ? [{ q, s }] : []; }) : [];
  };
  const taken = new Set(openings.filter((o) => o.kind === 'door' || o.kind === 'entrance').flatMap((o) => hits(o).map((h) => h.q)));
  let n = 0;
  for (const o of openings) {
    if (o.kind !== 'window' && o.kind !== 'sliding' && o.kind !== 'open') continue;
    // 幅の狭い窓の円弧は、縦すべり出し窓の開き勝手
    if (o.kind === 'window' && o.t1 - o.t0 < 650) continue;
    const h = hits(o).find((x) => !taken.has(x.q));
    if (!h) continue;
    taken.add(h.q);
    Object.assign(o, { kind: 'door', sill: 0, height: 2000, ...h.s });
    delete o.windowStyle;
    n++;
  }
  return n;
}

/** 開口 o に、開き戸の円弧が描いてあるか */
export function hasSwingArc(walls: W[], arcs: Arc[]): (o: Opening) => boolean {
  if ((globalThis as { __NO_SWING_ARC?: boolean }).__NO_SWING_ARC) return () => false;
  const quarters = swingQuarters(arcs);
  return (o) => {
    const w = walls.find((x) => x.id === o.wallId);
    return !!w && quarters.some((q) => swingOf(w, o.t0, o.t1, q));
  };
}
