/**
 * 斜めの壁を木造の格子へ寄せるときの決まり（assemble.ts の snapFloorWalls から使う）。
 *
 * 斜めの壁の端は、接していた縦・横の壁が格子へ動いた分だけ追う。ただし端を x・y 別々に近くの壁へ合わせると、
 *  - 端が触れてもいない別の壁の通り（160mm 以内）へ引かれて、壁の向きが 1〜7° 曲がる
 *  - 途中の壁・区画で 2〜3 本に分かれた 1 本の斜めの壁が、分かれ目ごとに別々に動いて「く」の字に折れる
 * ので、1 本の線の上に続く壁はまとめて動かし、図面の向き（0.02° まで読めている）を保つ。
 */
import type { Vec2, Wall } from '../core/types';

const off = () => !!(globalThis as { __NO_SKEW_SNAP?: boolean }).__NO_SKEW_SNAP;
const len = (w: Pick<Wall, 'a' | 'b'>) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

/** 端の追い先: 接していた縦の壁の芯（x）・横の壁の芯（y）。無ければ null */
export interface EndGuide {
  x: number | null;
  y: number | null;
}

/** 向きを変えずに寄せてよい振れ（rad）。これを超えて曲がるときは、向きを保って平行にずらす */
const TURN_MAX = 0.01;

/**
 * 1 本の線の両端 a・b の寄せ先。両端がほぼ同じだけ動く（向きが変わらない）ならそのまま、
 * 変わるなら動きの小さい端に合わせて平行にずらし、端は追い先の壁の芯まで線の上を滑らせる。動かさないなら null
 */
export function snapSkewLine(a: Vec2, b: Vec2, ga: EndGuide, gb: EndGuide): { a: Vec2; b: Vec2 } | null {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (L < 1) return null;
  const na = { x: ga.x ?? a.x, y: ga.y ?? a.y };
  const nb = { x: gb.x ?? b.x, y: gb.y ?? b.y };
  if (Math.hypot(na.x - a.x, na.y - a.y) < 1 && Math.hypot(nb.x - b.x, nb.y - b.y) < 1) return null;
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const perp = (p: Vec2, q: Vec2) => -(q.x - p.x) * u.y + (q.y - p.y) * u.x;
  const pa = perp(a, na);
  const pb = perp(b, nb);
  if (Math.abs(pa - pb) <= Math.max(5, L * TURN_MAX)) return { a: na, b: nb };
  const s = Math.abs(pa) <= Math.abs(pb) ? pa : pb;
  const slide = (p: Vec2, g: EndGuide): Vec2 => {
    const q = { x: p.x - u.y * s, y: p.y + u.x * s };
    const alongX = Math.abs(u.x) >= Math.abs(u.y);
    // 線の向きに近い方の座標で、追い先の壁の芯と交わる所まで（200mm より動くのは別の壁）
    const t = alongX && g.x !== null ? (g.x - q.x) / u.x : !alongX && g.y !== null ? (g.y - q.y) / u.y : 0;
    return Math.abs(t) <= 200 ? { x: q.x + u.x * t, y: q.y + u.y * t } : q;
  };
  return { a: slide(a, ga), b: slide(b, gb) };
}

/** 1 本の線の上に端どうしで続く斜めの壁を 1 組にする（芯のずれ 40mm・向き 1°・すき間 60mm まで）。1 本だけの壁も 1 組 */
export function skewChains(walls: Wall[]): Wall[][] {
  if (off()) return walls.map((w) => [w]);
  const out: Wall[][] = [];
  const left = [...walls].sort((p, q) => len(q) - len(p));
  while (left.length) {
    const chain = [left.shift()!];
    for (let k = 0; k < chain.length; k++) {
      const w = chain[k];
      const base = chain[0];
      const L = len(base) || 1;
      const u = { x: (base.b.x - base.a.x) / L, y: (base.b.y - base.a.y) / L };
      const dist = (p: Vec2) => Math.abs(-(p.x - base.a.x) * u.y + (p.y - base.a.y) * u.x);
      for (let i = left.length - 1; i >= 0; i--) {
        const v = left[i];
        const lv = len(v) || 1;
        if (Math.abs(u.x * (v.b.y - v.a.y) - u.y * (v.b.x - v.a.x)) / lv > 0.0175 || dist(v.a) > 40 || dist(v.b) > 40) continue;
        if (![w.a, w.b].some((p) => [v.a, v.b].some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= 60))) continue;
        chain.push(v);
        left.splice(i, 1);
      }
    }
    out.push(chain);
  }
  return out;
}

/** 組の両端（いちばん離れた 2 点。先頭の壁の a → b の向き） */
export function chainEnds(chain: Wall[]): { a: Vec2; b: Vec2 } {
  const w = chain[0];
  const u = { x: w.b.x - w.a.x, y: w.b.y - w.a.y };
  const pts = chain.flatMap((v) => [v.a, v.b]);
  const t = (p: Vec2) => p.x * u.x + p.y * u.y;
  return { a: pts.reduce((m, p) => (t(p) < t(m) ? p : m)), b: pts.reduce((m, p) => (t(p) > t(m) ? p : m)) };
}

/** 組の中の点 p を、動かした後の線（na → nb）の同じ割合の所へ */
export function onChain(p: Vec2, e: { a: Vec2; b: Vec2 }, m: { a: Vec2; b: Vec2 }): Vec2 {
  const L2 = (e.b.x - e.a.x) ** 2 + (e.b.y - e.a.y) ** 2 || 1;
  const t = ((p.x - e.a.x) * (e.b.x - e.a.x) + (p.y - e.a.y) * (e.b.y - e.a.y)) / L2;
  return { x: m.a.x + (m.b.x - m.a.x) * t, y: m.a.y + (m.b.y - m.a.y) * t };
}
/** 元の動き（端を x・y 別々に寄せる）に戻す切り替え: globalThis.__NO_SKEW_SNAP */
export const skewSnapOff = off;
