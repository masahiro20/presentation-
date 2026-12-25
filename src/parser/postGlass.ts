/**
 * 独立した柱と柱の間に張ったガラス（中庭・坪庭まわりのガラス壁）を、窓のある壁として読む。
 *
 * 柱（壁と同じ塗りの小さな四角）だけが並び、間は細い平行線 2〜3 本で描かれる。壁の塗りも、窓の両脇の壁も無いので、
 * 壁の読み取りからは何も出ず、中庭がまわりの LDK・廊下とひと続きの大きな 1 部屋になっていた（チケット 62）。
 *  A. 柱の間: 幅いっぱいに渡る平行線 2 本以上が柱の太さの中に収まり、少なくとも片端がどの壁にも属さない柱
 *  B. 柱の塗りの無い図面: 壁厚の両面の線と、その真ん中の太めのガラスの線の 3 本組（引違いは中の太い線が 2 本）。両端が壁・ほかの 3 本組に届く
 *  C. 柱と壁の端の間の、閉まった引戸 1 枚（戸の厚みの平行線）。切り替え: globalThis.__NO_POST_PANEL
 * 切り替え: globalThis.__NO_POST_GLASS
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

interface Band {
  a: Vec2;
  b: Vec2;
  d: number;
}

export interface GlassRun {
  a: Vec2;
  b: Vec2;
  d: number;
  /** a・b の両端で柱・壁の中へ延ばす長さ */
  e0: number;
  e1: number;
}

interface Line {
  /** 向き（0 = 横、1 = 縦） */
  v: 0 | 1;
  o: number;
  t0: number;
  t1: number;
  w: number;
}

const MIN = 500;
const MAX = 4600;

const inBand = (p: Vec2, w: Band, pad: number): boolean => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
  const o = Math.abs(-(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x);
  return t >= -pad && t <= L + pad && o <= w.d / 2 + pad;
};

export function findPostGlass(segs: readonly Seg[], polys: readonly (readonly Vec2[])[], walls: readonly Band[]): GlassRun[] {
  if ((globalThis as { __NO_POST_GLASS?: boolean }).__NO_POST_GLASS) return [];
  const lines: Line[] = [];
  for (const s of segs) {
    if (s.source !== 'stroke' || s.dashed) continue;
    const dx = Math.abs(s.b.x - s.a.x);
    const dy = Math.abs(s.b.y - s.a.y);
    if (Math.min(dx, dy) > 6 || Math.max(dx, dy) < MIN || Math.max(dx, dy) > MAX) continue;
    const v = dy > dx ? 1 : 0;
    const [p, q] = v ? [s.a.y, s.b.y] : [s.a.x, s.b.x];
    lines.push({ v, o: v ? (s.a.x + s.b.x) / 2 : (s.a.y + s.b.y) / 2, t0: Math.min(p, q), t1: Math.max(p, q), w: s.width });
  }
  const at = (v: 0 | 1, t: number, o: number): Vec2 => (v ? { x: o, y: t } : { x: t, y: o });
  // 独立した柱: 壁の中に入っていない、ほぼ正方形の塗り
  const posts = polys
    .map((p) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) }))
    .filter((r) => {
      const W = r.x1 - r.x0;
      const H = r.y1 - r.y0;
      if (Math.min(W, H) < 80 || Math.max(W, H) > 260 || Math.max(W, H) > Math.min(W, H) * 1.5) return false;
      const c = { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
      return !walls.some((w) => inBand(c, w, 20));
    });
  const out: GlassRun[] = [];
  const add = (r: GlassRun) => {
    const c = { x: (r.a.x + r.b.x) / 2, y: (r.a.y + r.b.y) / 2 };
    if (walls.some((w) => inBand(c, w, 40)) || out.some((q) => inBand(c, q, 40))) return;
    out.push(r);
  };
  // ---- A. 柱の間 ----
  for (const p of posts)
    for (const v of [0, 1] as const)
      for (const dir of [1, -1] as const) {
        const face = v ? (dir > 0 ? p.y1 : p.y0) : dir > 0 ? p.x1 : p.x0;
        const [o0, o1] = v ? [p.x0, p.x1] : [p.y0, p.y1];
        const from = lines.filter((l) => l.v === v && l.o > o0 - 15 && l.o < o1 + 15 && Math.abs((dir > 0 ? l.t0 : l.t1) - face) < 60);
        if (from.length < 2) continue;
        // 向こうの端がそろっている組
        for (const l of from) {
          const far = dir > 0 ? l.t1 : l.t0;
          const set = from.filter((q) => Math.abs((dir > 0 ? q.t1 : q.t0) - far) < 60);
          const os = set.map((q) => q.o).sort((a, b) => a - b);
          if (os[os.length - 1] - os[0] < 20) continue;
          const o = (o0 + o1) / 2;
          const probe = at(v, far + dir * 40, o);
          const q = posts.find((r) => r !== p && probe.x > r.x0 - 15 && probe.x < r.x1 + 15 && probe.y > r.y0 - 15 && probe.y < r.y1 + 15);
          const w = q ? null : walls.find((x) => inBand(probe, x, 15));
          if (!q && !w) continue;
          const A = at(v, Math.min(face, far), o);
          const B = at(v, Math.max(face, far), o);
          add({ a: A, b: B, d: Math.min(150, o1 - o0), e0: 60, e1: 60 });
          break;
        }
      }
  // ---- C. 柱と壁の端の間の、閉まった引戸 1 枚（アウトセットの引戸・引込み戸） ----
  if (!(globalThis as { __NO_POST_PANEL?: boolean }).__NO_POST_PANEL) {
    const boxes = polys.map((p) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) }));
    for (const p of posts)
      for (const v of [0, 1] as const)
        for (const dir of [1, -1] as const) {
          const face = v ? (dir > 0 ? p.y1 : p.y0) : dir > 0 ? p.x1 : p.x0;
          const [o0, o1] = v ? [p.x0, p.x1] : [p.y0, p.y1];
          const o = (o0 + o1) / 2;
          // 戸の厚み（28〜45mm）の平行線の組。柱の幅の中か、面から 6cm まで
          const from = lines.filter((l) => l.v === v && l.o > o0 - 60 && l.o < o1 + 60 && l.t1 - l.t0 > 600 && l.t1 - l.t0 < 1800 && Math.abs((dir > 0 ? l.t0 : l.t1) - face) < 60);
          const set = from.find((l) => from.some((q) => q.o - l.o > 27 && q.o - l.o < 46 && Math.abs(q.t0 - l.t0) < 6 && Math.abs(q.t1 - l.t1) < 6));
          if (!set) continue;
          const far = dir > 0 ? set.t1 : set.t0;
          const hit = [-60, 0, 60].map((k) => at(v, far + dir * 40, o + k));
          const A = at(v, Math.min(face, far), o);
          const B = at(v, Math.max(face, far), o);
          let e = -1;
          if (walls.some((x) => inBand(hit[1], x, 15))) e = 100;
          else {
            // 壁として読めていない短い壁（戸の引込みの壁）に着く: その壁の先まで壁にする
            const box = boxes.find((b) => hit.some((h) => h.x > b.x0 && h.x < b.x1 && h.y > b.y0 && h.y < b.y1) && (v ? b.x1 - b.x0 : b.y1 - b.y0) >= 80 && (v ? b.x1 - b.x0 : b.y1 - b.y0) < 160);
            if (box) e = dir > 0 ? (v ? box.y1 : box.x1) - far : far - (v ? box.y0 : box.x0);
          }
          if (e < 0 || e > 1800) continue;
          add({ a: A, b: B, d: Math.min(150, o1 - o0), e0: dir > 0 ? 60 : e, e1: dir > 0 ? e : 60 });
        }
  }
  // ---- B. 壁厚の両面＋真ん中の太いガラスの線 ----
  const panes: GlassRun[] = [];
  for (const m of lines) {
    const mate = (sign: 1 | -1) => lines.filter((l) => l.v === m.v && l.w < m.w * 0.8 && Math.abs(l.t0 - m.t0) < 30 && Math.abs(l.t1 - m.t1) < 30 && (l.o - m.o) * sign > 35 && (l.o - m.o) * sign < 100);
    const lo = mate(-1);
    const hi = mate(1);
    const pair = lo.flatMap((l) => hi.map((h) => [l, h] as const)).find(([l, h]) => Math.abs(h.o + l.o - 2 * m.o) < 12);
    if (pair) panes.push({ a: at(m.v, m.t0, m.o), b: at(m.v, m.t1, m.o), d: pair[1].o - pair[0].o, e0: 0, e1: 0 });
  }
  // 引違い: 太い線 2 本が、両面の線の中で半分ずつ重なって並ぶ
  for (const m of lines)
    for (const k of lines) {
      if (k.v !== m.v || k.w !== m.w || k.t0 <= m.t0 + 200 || k.t1 <= m.t1 + 200 || m.t1 - k.t0 < 20 || m.t1 - k.t0 > 250) continue;
      const gap = Math.abs(k.o - m.o);
      if (gap < 15 || gap > 80) continue;
      const mid = (k.o + m.o) / 2;
      const full = lines.filter((l) => l.v === m.v && l.w < m.w * 0.8 && Math.abs(l.t0 - m.t0) < 30 && Math.abs(l.t1 - k.t1) < 30 && Math.abs(l.o - mid) < 100 && Math.abs(l.o - mid) > gap / 2);
      const lo = full.find((l) => l.o < mid);
      const hi = full.find((l) => l.o > mid && lo && Math.abs(l.o + lo.o - 2 * mid) < 20);
      if (lo && hi) panes.push({ a: at(m.v, m.t0, (lo.o + hi.o) / 2), b: at(m.v, k.t1, (lo.o + hi.o) / 2), d: hi.o - lo.o, e0: 0, e1: 0 });
    }
  const reach = (r: GlassRun, end: 0 | 1, live: GlassRun[]): number | null => {
    const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const s = end ? 1 : -1;
    const u = { x: ((r.b.x - r.a.x) / L) * s, y: ((r.b.y - r.a.y) / L) * s };
    const p = end ? r.b : r.a;
    for (let e = 0; e <= 260; e += 10) {
      const x = { x: p.x + u.x * e, y: p.y + u.y * e };
      if (walls.some((w) => inBand(x, w, 0))) return e + 40;
      // 角では、となりの 3 本組の端が斜め先（柱 1 本ぶん）にある
      if (live.some((q) => q !== r && inBand(x, q, e < 20 ? 0 : 120))) return e + 60;
    }
    return null;
  };
  let live = panes;
  for (;;) {
    const next = live.filter((r) => reach(r, 0, live) != null && reach(r, 1, live) != null);
    if (next.length === live.length) break;
    live = next;
  }
  for (const r of live) add({ ...r, e0: reach(r, 0, live)!, e1: reach(r, 1, live)! });
  return out;
}
