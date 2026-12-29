/**
 * 細い線だけの間仕切りと、斜めの壁に付いた戸（読み方のスイッチ thinPartition）。
 *
 * 1. 塗りの無い 2 本線で、線の間隔がその図面の壁厚に合い、両端がほかの壁か同じ 2 本線につながるもの
 *    = 腰壁・手すり壁・ガラスの間仕切りの候補。近くの文字（腰壁・手摺・ガラス）で種類を決め、無ければ「種類が決まらない」とする
 * 2. 通り口の印が斜めに置かれ、その所に壁が無いとき: 印に直角な向きの両側に壁の塗りがあれば、斜めの壁と戸を足す
 */
import type { Vec2 } from '../core/types';
import type { PassMark } from './passMarks';
import { usualThickness, type EvidenceWall } from './wallEvidence';
import type { Arc, Seg } from './walls';

export interface ThinWall {
  a: Vec2;
  b: Vec2;
  d: number;
  kind: '腰壁' | '手摺' | 'ガラス' | '薄壁' | null;
}

const sub = (p: Vec2, q: Vec2) => ({ x: p.x - q.x, y: p.y - q.y });
const dot = (p: Vec2, q: Vec2) => p.x * q.x + p.y * q.y;
const len = (p: Vec2) => Math.hypot(p.x, p.y);
export function distTo(p: Vec2, a: Vec2, b: Vec2): number {
  const d = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / (dot(d, d) || 1)));
  return len(sub(p, { x: a.x + d.x * t, y: a.y + d.y * t }));
}

/** 線分 p–q が、線分 a–b を横切るか */
function crosses(p: Vec2, q: Vec2, a: Vec2, b: Vec2): boolean {
  const s = (o: Vec2, u: Vec2, v: Vec2) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  return s(p, q, a) * s(p, q, b) < 0 && s(a, b, p) * s(a, b, q) < 0;
}

export function thinPairs(segs: readonly Seg[], walls: readonly EvidenceWall[], texts: readonly { str: string; x: number; y: number }[]): ThinWall[] {
  const usual = usualThickness([...walls]);
  if (!usual.length) return [];
  /** 「薄壁」の字のそば: 図面の壁厚に合わない細い組も、短い組も壁とみてよい */
  const slim = texts.filter((t) => /^薄壁$/.test(t.str.normalize('NFKC').replace(/\s/g, '')));
  const ln = segs
    .filter((s) => s.source === 'stroke' && !s.dashed && len(sub(s.b, s.a)) >= (slim.some((t) => distTo(t, s.a, s.b) < 500) ? 400 : 600))
    .map((s) => {
      const L = len(sub(s.b, s.a));
      let u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
      const flip = u.x < -1e-6 || (Math.abs(u.x) <= 1e-6 && u.y < 0);
      if (flip) u = { x: -u.x, y: -u.y };
      const n = { x: -u.y, y: u.x };
      const [a, b] = flip ? [s.b, s.a] : [s.a, s.b];
      return { u, n, o: dot(a, n), t0: dot(a, u), t1: dot(b, u) };
    });
  const cand: { a: Vec2; b: Vec2; d: number }[] = [];
  for (const p of ln)
    for (const q of ln) {
      const d = q.o - p.o;
      if (d < 30 || d > 220 || dot(p.u, q.u) < 0.9999) continue;
      const mid = { x: p.u.x * ((p.t0 + p.t1) / 2) + (p.n.x * (p.o + q.o)) / 2, y: p.u.y * ((p.t0 + p.t1) / 2) + (p.n.y * (p.o + q.o)) / 2 };
      const thin = d <= 100 && slim.some((t) => len(sub(t, mid)) < 700);
      if (!thin && (d < 60 || p.t1 - p.t0 < 600 || !usual.some((k) => Math.abs(k - d) <= 8))) continue;
      // 2 本の端は、直角か斜めの継ぎ目の分（間隔まで）しかずれない
      if (Math.abs(p.t0 - q.t0) > d * 1.1 || Math.abs(p.t1 - q.t1) > d * 1.1) continue;
      // 間に別の平行線がある組は、サッシ・戸・段
      if (ln.some((k) => k !== p && k !== q && dot(k.u, p.u) > 0.9999 && k.o > p.o + 6 && k.o < q.o - 6 && Math.min(k.t1, p.t1) - Math.max(k.t0, p.t0) > 300)) continue;
      // 外側にも平行線が続く組は、棚板・段・床の目地
      if (!thin && ln.some((k) => k !== p && k !== q && dot(k.u, p.u) > 0.9999 && (Math.abs(k.o - p.o) > 6 && Math.abs(k.o - q.o) > 6) && k.o > p.o - 260 && k.o < q.o + 260 && Math.min(k.t1, p.t1) - Math.max(k.t0, p.t0) > Math.min(p.t1 - p.t0, 900) * 0.5)) continue;
      const o = (p.o + q.o) / 2;
      const at = (t: number) => ({ x: p.u.x * t + p.n.x * o, y: p.u.y * t + p.n.y * o });
      const [a, b] = [at((p.t0 + q.t0) / 2), at((p.t1 + q.t1) / 2)];
      const on = (f: number) => {
        const m = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
        return walls.some((w) => distTo(m, w.a, w.b) < w.d / 2 + 60);
      };
      if ([0.2, 0.5, 0.8].some(on)) continue;
      if (!cand.some((c) => distTo(a, c.a, c.b) < 30 && distTo(b, c.a, c.b) < 30)) cand.push({ a, b, d });
    }
  // 両端がつながらないものを、変わらなくなるまで外す
  let live = cand;
  for (;;) {
    const ok = live.filter((c) => [c.a, c.b].every((p) => walls.some((w) => distTo(p, w.a, w.b) < w.d / 2 + 90) || live.some((k) => k !== c && Math.min(len(sub(p, k.a)), len(sub(p, k.b))) < c.d)));
    if (ok.length === live.length) break;
    live = ok;
  }
  // 室内の細い 2 本線は、造作・框・家具のこともある。間仕切りと言えるのは、吹抜の縁（落ちないための壁か手すりが要る）か、種類の文字がある所
  const voids = texts.filter((t) => /吹き?抜/.test(t.str.normalize('NFKC')) && t.str.length <= 8);
  const word = (t: { str: string }) => /薄壁|腰壁|手摺|手すり|ガラス|硝子/.test(t.str.normalize('NFKC')) && t.str.length <= 14;
  const linked = new Set(live.filter((c) => voids.some((v) => distTo(v, c.a, c.b) < 2800 && [0.25, 0.5, 0.75].some((f) => !walls.some((w) => crosses(v, { x: c.a.x + (c.b.x - c.a.x) * f, y: c.a.y + (c.b.y - c.a.y) * f }, w.a, w.b)))) || texts.some((t) => word(t) && distTo(t, c.a, c.b) < 500)));
  live = live.filter((c) => linked.has(c));
  return live.map((c) => {
    const near = texts.find((t) => /薄壁|腰壁|手摺|手すり|ガラス|硝子/.test(t.str.normalize('NFKC')) && t.str.length <= 14 && distTo(t, c.a, c.b) < 900);
    const s = near?.str.normalize('NFKC') ?? '';
    return { ...c, kind: /薄壁/.test(s) ? '薄壁' : /腰壁/.test(s) ? '腰壁' : /手摺|手すり/.test(s) ? '手摺' : /ガラス|硝子/.test(s) ? 'ガラス' : null };
  });
}

/** 斜めの壁に付いた戸: 印に直角な向きの、両側の壁の塗りまでを戸、その先のいちばん近い壁までを壁にする */
export function slantedDoors(marks: PassMark[], segs: readonly Seg[], walls: readonly EvidenceWall[], arcs: readonly Arc[]): { a: Vec2; b: Vec2; d: number; t0: number; t1: number; swing: boolean }[] {
  const out: { a: Vec2; b: Vec2; d: number; t0: number; t1: number; swing: boolean }[] = [];
  const rim = segs.filter((s) => s.source === 'fill');
  for (const k of marks) {
    const m0 = Math.min(Math.abs(k.b.x - k.a.x), Math.abs(k.b.y - k.a.y)) / k.len;
    if (m0 > 0.05) (globalThis as { __slideTrace?: string[] }).__slideTrace?.push(`斜めの戸の印 ${Math.round(k.a.x)},${Math.round(k.a.y)}-${Math.round(k.b.x)},${Math.round(k.b.y)} 壁 ${Math.round(Math.min(...walls.map((w) => distTo({ x: (k.a.x + k.b.x) / 2, y: (k.a.y + k.b.y) / 2 }, w.a, w.b) - w.d / 2)))}`);
    const m = { x: (k.b.x - k.a.x) / k.len, y: (k.b.y - k.a.y) / k.len };
    if (Math.min(Math.abs(m.x), Math.abs(m.y)) < 0.12) continue;
    const c = { x: (k.a.x + k.b.x) / 2, y: (k.a.y + k.b.y) / 2 };
    if (walls.some((w) => distTo(c, w.a, w.b) <= w.d / 2 + 60)) continue;
    const u = { x: -m.y, y: m.x };
    /** 印の中心から壁の向きへ進んで、最初に当たる壁の塗りの縁（戸枠） */
    const edge = (dir: 1 | -1) => {
      let best: number | null = null;
      for (const f of rim) {
        const [p, q] = [sub(f.a, c), sub(f.b, c)];
        const [sp, sq] = [dot(p, m), dot(q, m)];
        if (sp * sq > 0 || Math.abs(sp - sq) < 1) continue;
        const t = (dot(p, u) + ((dot(q, u) - dot(p, u)) * sp) / (sp - sq)) * dir;
        if (t >= 250 && t <= 1500 && (best == null || t < best)) best = t;
      }
      return best == null ? null : best * dir;
    };
    const [e0, e1] = [edge(-1), edge(1)];
    (globalThis as { __slideTrace?: string[] }).__slideTrace?.push(`斜めの戸 縁 ${e0}..${e1}`);
    if (e0 == null || e1 == null || e1 - e0 < 600 || e1 - e0 > 2200) continue;
    // 端の先: 300mm までにある壁の端・壁の芯
    const end = (t: number, dir: 1 | -1): Vec2 | null => {
      const p = { x: c.x + u.x * t, y: c.y + u.y * t };
      const pts = walls.flatMap((w) => [w.a, w.b]).filter((q) => len(sub(q, p)) < 420).sort((x, y) => len(sub(x, p)) - len(sub(y, p)));
      if (pts[0]) return pts[0];
      const w = walls.find((q) => distTo({ x: p.x + u.x * dir * 150, y: p.y + u.y * dir * 150 }, q.a, q.b) < q.d / 2 + 150);
      if (!w) return null;
      const wu = sub(w.b, w.a);
      const s = Math.max(0, Math.min(1, dot(sub(p, w.a), wu) / (dot(wu, wu) || 1)));
      return { x: w.a.x + wu.x * s, y: w.a.y + wu.y * s };
    };
    const [a, b] = [end(e0, -1), end(e1, 1)];
    (globalThis as { __slideTrace?: string[] }).__slideTrace?.push(`斜めの戸 @${Math.round(c.x)},${Math.round(c.y)} ${e0}..${e1} 端 ${a ? `${Math.round(a.x)},${Math.round(a.y)}` : '×'} ${b ? `${Math.round(b.x)},${Math.round(b.y)}` : '×'}`);
    if (!a || !b) continue;
    const L = len(sub(b, a));
    const v = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    if (dot(u, v) < 0.95) continue;
    const tc = dot(sub(c, a), v);
    const t0 = Math.max(20, tc + e0);
    const t1 = Math.min(L - 20, tc + e1);
    const R = e1 - e0;
    const swing = arcs.some((q) => [q.p0, q.p3].some((p) => len(sub(p, { x: c.x + u.x * e0, y: c.y + u.y * e0 })) < 200 || len(sub(p, { x: c.x + u.x * e1, y: c.y + u.y * e1 })) < 200) && len(sub(q.p0, q.p3)) < R * 1.6);
    out.push({ a, b, d: usualThickness([...walls])[0] ?? 130, t0, t1, swing });
  }
  return out;
}
