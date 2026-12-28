/**
 * 窓の幅を、サッシの線（枠・ガラスの平行な線の束）の端にそろえる。
 *
 * 柱を 1 本ずつ描いた実施図では、窓の区間を柱から柱までとしていたので、次の柱まで広がったり、
 * 柱・方立をはさんで並んだ 2 つの窓が 1 つになっていた。サッシは枠・障子・ガラスの線が同じ端でそろって 3 本以上並ぶので、
 * その束がある所だけを窓にする。束が離れて 2 つ以上あれば別々の窓。
 * 切り替え: globalThis.__NO_SASH_SPANS
 */
import type { Opening, Vec2, Wall } from '../core/types';
import type { Seg } from './walls';

type W = Pick<Wall, 'id' | 'a' | 'b' | 'thickness'>;

/** 区間 t0〜t1 の中の、サッシの線の束（端のそろった平行線が 3 段以上）の範囲 */
export function sashSpans(w: W, t0: number, t1: number, segs: Seg[]): [number, number][] {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const T = (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
  const N = (p: Vec2) => -(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x;
  const band = w.thickness / 2 + 40;
  const lines: { a: number; b: number; n: number }[] = [];
  for (const s of segs) {
    if (s.dashed || s.source !== 'stroke') continue;
    const n0 = N(s.a);
    if (Math.abs(n0) > band || Math.abs(n0 - N(s.b)) > 3) continue;
    const a = Math.min(T(s.a), T(s.b));
    const b = Math.max(T(s.a), T(s.b));
    if (b - a < 250 || a < t0 - 120 || b > t1 + 120) continue;
    lines.push({ a, b, n: n0 });
  }
  lines.sort((p, q) => q.b - q.a - (p.b - p.a));
  const groups: { a: number; b: number; ns: number[] }[] = [];
  for (const l of lines) {
    const g = groups.find((q) => Math.abs(q.a - l.a) <= 110 && Math.abs(q.b - l.b) <= 110);
    if (g) {
      if (g.ns.every((n) => Math.abs(n - l.n) > 5)) g.ns.push(l.n);
    } else groups.push({ a: l.a, b: l.b, ns: [l.n] });
  }
  // 引違い窓の障子（半分ずつ重なる）は、枠の束の中。重なる束は 1 つに
  const out: [number, number][] = [];
  for (const g of groups.filter((q) => q.ns.length >= 3).sort((p, q) => p.a - q.a)) {
    const last = out[out.length - 1];
    if (last && g.a < last[1] + 60) last[1] = Math.max(last[1], g.b);
    else out.push([g.a, g.b]);
  }
  return out;
}

/** 外まわりの窓をサッシの束にそろえる（openings を書き換える）。直した数を返す */
export function fitSashSpans(walls: Wall[], openings: Opening[], segs: Seg[]): number {
  if ((globalThis as { __NO_SASH_SPANS?: boolean }).__NO_SASH_SPANS) return 0;
  const byId = new Map(walls.map((w) => [w.id, w]));
  let n = 0;
  for (const o of [...openings]) {
    const w = byId.get(o.wallId);
    if (o.kind !== 'window' || !w?.exterior) continue;
    const width = o.t1 - o.t0;
    const sp = sashSpans(w, o.t0, o.t1, segs).filter(([a, b]) => b - a >= 300);
    if (!sp.length) continue;
    const sum = sp.reduce((s, [a, b]) => s + b - a, 0);
    // 1 つの束が区間とほぼ同じなら、読めたとおり。束が区間の半分に満たないときは、窓のほかの部分を読めていない
    if (sum < width * 0.5 || (sp.length === 1 && width - sum < Math.max(260, sum * 0.2))) continue;
    if (sp.length > 1 && sp.some(([a], i) => i > 0 && a - sp[i - 1][1] > 600)) continue;
    const base = { ...o };
    sp.forEach(([a, b], i) => {
      const t0 = Math.max(base.t0, Math.round(a));
      const t1 = Math.min(base.t1, Math.round(b));
      if (i === 0) Object.assign(o, { t0, t1 });
      else openings.push({ ...base, id: `${base.id}m${i}`, t0, t1 });
    });
    n++;
  }
  return n;
}
