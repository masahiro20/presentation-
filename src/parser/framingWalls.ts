/**
 * 骨組み（柱の ×・間柱の ／）で描かれた平面図から、壁を読む。
 *
 * 平面詳細図・設備図など、柱と間柱まで描いた図面では、1 枚の壁が「仕上げ・下地・柱・断熱材・下地・仕上げ」の
 * 何本もの線になり、「平行な 2 本の太線 = 壁」という読みでは、二重・三重の壁や、壁の抜けた階になる。
 * 一方で、柱（× の入った四角）と間柱（／ の入った細い四角）は、線の太さ・色・縮尺・用紙の向きが違っても同じ形で描かれ、
 * 必ず壁の芯の上に並ぶ。そこで骨組みを先に見つけ、並んだ骨組みの間を壁の面の線で確かめて、壁の帯を作る。
 *
 * 作った帯は「壁を塗りで描いた図面」と同じ形（塗りの多角形）にして、後の読み（窓・戸・部屋）へ渡す。
 * 帯の中の線（柱・間柱・断熱材・仕上げ）は外し、骨組みの無い所（窓・戸・開口）の線はそのまま残す。
 *
 * 元の動きに戻す切り替え: globalThis.__NO_FRAMING_WALLS
 */
import { intervalsLength, mergeIntervals } from '../core/geometry';
import type { Vec2 } from '../core/types';
import { circleOf, detectWalls, type Arc, type Seg } from './walls';
import type { PageMm } from './assemble';

/** 骨組みの 1 つ（柱・間柱）。angle = 壁の走る向き（柱は angle とその直角の両方） */
export interface FrameMember {
  x: number;
  y: number;
  /** 壁の厚みの向きの寸法 */
  depth: number;
  /** 壁の走る向きの寸法 */
  len: number;
  /** 壁の走る向き (rad, 0〜π)。柱は 0〜π/2 */
  angle: number;
  post: boolean;
}

/** 骨組みから読んだ、窓・戸の無い壁の 1 区間（芯の両端） */
export interface FrameRun {
  a: Vec2;
  b: Vec2;
  depth: number;
}

/** 作った壁の塗りの色 */
export const FRAME_WALL_COLOR = '#7f7f7e';

const cellKey = (x: number, y: number, c: number) => `${Math.round(x / c)},${Math.round(y / c)}`;
const around = <T>(m: Map<string, T[]>, x: number, y: number, c: number): T[] => {
  const out: T[] = [];
  const i = Math.round(x / c);
  const j = Math.round(y / c);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) out.push(...(m.get(`${i + di},${j + dj}`) ?? []));
  return out;
};
const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};
const lenOf = (s: { a: Vec2; b: Vec2 }) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const mod = (v: number, m: number) => ((v % m) + m) % m;

/** 柱: 同じ中心で直角に近く交わる、同じ長さの 2 本の線（× 印）。住宅の柱は 75〜200mm 角 */
export function findPosts(segs: Seg[]): FrameMember[] {
  const grid = new Map<string, { x: number; y: number; l: number; t: number }[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const l = lenOf(s);
    if (l < 105 || l > 290) continue;
    const x = (s.a.x + s.b.x) / 2;
    const y = (s.a.y + s.b.y) / 2;
    push(grid, cellKey(x, y, 20), { x, y, l, t: mod(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), Math.PI) });
  }
  const out: FrameMember[] = [];
  const seen = new Map<string, FrameMember[]>();
  for (const list of grid.values())
    for (const p of list)
      for (const q of around(grid, p.x, p.y, 20)) {
        const d = mod(q.t - p.t, Math.PI);
        if (d < 1.08 || d > Math.PI - 1.08 || Math.hypot(p.x - q.x, p.y - q.y) > 8 || Math.abs(p.l - q.l) > 0.06 * p.l) continue;
        if (around(seen, p.x, p.y, 30).some((r) => Math.hypot(r.x - p.x, r.y - p.y) < 30)) continue;
        const w = p.l * Math.cos(d / 2);
        const h = p.l * Math.sin(d / 2);
        if (Math.min(w, h) < 70 || Math.max(w, h) > 205) continue;
        const mid = mod(p.t + d / 2, Math.PI);
        const m: FrameMember = { x: p.x, y: p.y, depth: h, len: w, angle: mid, post: true };
        if (mid >= Math.PI / 2 - 1e-6) Object.assign(m, { angle: mid - Math.PI / 2, depth: w, len: h });
        if (Math.PI / 2 - m.angle < 0.01) m.angle = 0;
        out.push(m);
        push(seen, cellKey(p.x, p.y, 30), m);
      }
  return out;
}

/** 間柱: 細い四角（15〜65 × 80〜135）に、角から角への線が 1 本入った記号 */
export function findStuds(segs: Seg[]): FrameMember[] {
  const ends = new Map<string, { p: Vec2; q: Vec2; l: number }[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const l = lenOf(s);
    if (l < 80 || l > 135) continue;
    push(ends, cellKey(s.a.x, s.a.y, 10), { p: s.a, q: s.b, l });
    push(ends, cellKey(s.b.x, s.b.y, 10), { p: s.b, q: s.a, l });
  }
  const out: FrameMember[] = [];
  const seen = new Map<string, FrameMember[]>();
  for (const s of segs) {
    if (s.source === 'fill') continue;
    const L = lenOf(s);
    if (L < 86 || L > 150) continue;
    // 線の端 p から、もう一方の端 q の横（四角の短い辺ぶん）まで伸びる辺
    const side = (p: Vec2, q: Vec2) => {
      for (const e of around(ends, p.x, p.y, 10)) {
        if (Math.hypot(e.p.x - p.x, e.p.y - p.y) > 6 || e.l >= L * 0.995) continue;
        const w = Math.hypot(e.q.x - q.x, e.q.y - q.y);
        if (w < 15 || w > 65) continue;
        const dot = (e.q.x - p.x) * (q.x - e.q.x) + (e.q.y - p.y) * (q.y - e.q.y);
        if (Math.abs(dot) < 0.1 * e.l * w) return { t: Math.atan2(e.q.y - e.p.y, e.q.x - e.p.x), l: e.l, w };
      }
      return null;
    };
    const r = side(s.a, s.b);
    if (!r || !side(s.b, s.a)) continue;
    const x = (s.a.x + s.b.x) / 2;
    const y = (s.a.y + s.b.y) / 2;
    if (around(seen, x, y, 20).some((m) => Math.hypot(m.x - x, m.y - y) < 12)) continue;
    const m: FrameMember = { x, y, depth: r.l, len: r.w, angle: mod(r.t + Math.PI / 2, Math.PI), post: false };
    out.push(m);
    push(seen, cellKey(x, y, 20), m);
  }
  return out;
}

const DEG = Math.PI / 180;
const angDiff = (a: number, b: number) => {
  const d = mod(a - b, Math.PI);
  return Math.min(d, Math.PI - d);
};

/** 区間 [t0,t1] のうち、並び iv が覆う長さの割合 */
function coverage(iv: [number, number][], t0: number, t1: number): number {
  const s = iv.map(([a, b]) => [Math.max(a, t0), Math.min(b, t1)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let c = 0;
  let e = t0;
  for (const [a, b] of s) {
    c += Math.max(0, b - Math.max(a, e));
    e = Math.max(e, b);
  }
  return t1 > t0 ? c / (t1 - t0) : 1;
}

/** 骨組みの並びから壁の区間を読む */
export function framingRuns(segs: Seg[], members: FrameMember[], arcs: Arc[] = []): FrameRun[] {
  if (!members.some((m) => m.post)) return [];
  // 壁の向き: 柱・間柱の向きを 2° でまとめる（斜めの壁も同じ扱い）
  const angles: { t: number; n: number }[] = [];
  const addAngle = (t: number) => {
    const h = angles.find((a) => angDiff(a.t, t) < 2 * DEG);
    if (h) h.n++;
    else angles.push({ t, n: 1 });
  };
  for (const m of members) {
    addAngle(m.angle);
    if (m.post) addAngle(mod(m.angle + Math.PI / 2, Math.PI));
  }
  // 間柱まで描いてある図面か（間柱の間隔は 500mm まで。それより広く空いて、中に線があれば窓・戸）
  const studStyle = members.filter((m) => !m.post).length >= Math.max(10, members.length * 0.25);
  const runs: FrameRun[] = [];
  for (const { t } of angles.filter((a) => a.n >= 2)) {
    const u = { x: Math.cos(t), y: Math.sin(t) };
    const n = { x: -u.y, y: u.x };
    const T = (p: Vec2) => p.x * u.x + p.y * u.y;
    const N = (p: Vec2) => p.x * n.x + p.y * n.y;
    const mem = members
      .filter((m) => angDiff(m.angle, t) < 2 * DEG || (m.post && angDiff(m.angle + Math.PI / 2, t) < 2 * DEG))
      .map((m) => {
        const along = angDiff(m.angle, t) < 2 * DEG;
        return { t: T(m), o: N(m), half: (along ? m.len : m.depth) / 2, d: along ? m.depth : m.len, post: m.post };
      })
      .sort((p, q) => p.o - q.o);
    const lines = segs
      .filter((s) => s.source !== 'fill' && !s.dashed && lenOf(s) > 20 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), t) < 1.2 * DEG)
      .map((s) => ({ o: (N(s.a) + N(s.b)) / 2, t0: Math.min(T(s.a), T(s.b)), t1: Math.max(T(s.a), T(s.b)) }));
    // 断熱材の波線など、壁の厚みより短い線・曲線
    const bits = [
      ...segs.filter((s) => s.source !== 'fill' && lenOf(s) < 160 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), t) > 5 * DEG).map((s) => ({ a: s.a, b: s.b })),
      ...arcs.filter((c) => Math.hypot(c.p3.x - c.p0.x, c.p3.y - c.p0.y) < 160).map((c) => ({ a: c.p0, b: c.p3 })),
    ].map((s) => ({ o: (N(s.a) + N(s.b)) / 2, t: (T(s.a) + T(s.b)) / 2 }));
    // 壁を横切る短い線（窓・戸の縦枠の候補）
    const crosses = segs
      .filter((s) => s.source !== 'fill' && lenOf(s) >= 8 && lenOf(s) < 320 && angDiff(Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), mod(t + Math.PI / 2, Math.PI)) < 3 * DEG)
      .map((s) => ({ t: (T(s.a) + T(s.b)) / 2, o0: Math.min(N(s.a), N(s.b)), o1: Math.max(N(s.a), N(s.b)) }));
    // 開き戸の軌跡: 吊元と、弧の両端
    const swings = arcs.flatMap((c) => {
      const mid = { x: (c.p0.x + 3 * c.p1.x + 3 * c.p2.x + c.p3.x) / 8, y: (c.p0.y + 3 * c.p1.y + 3 * c.p2.y + c.p3.y) / 8 };
      const q = circleOf(c.p0, mid, c.p3);
      return q && q.r > 450 && q.r < 1100 ? [{ r: q.r, t: T(q.c), o: N(q.c), e: [c.p0, c.p3].map((p) => ({ t: T(p), o: N(p) })) }] : [];
    });
    // 同じ通りに並ぶ骨組み（芯のずれ 15mm まで）
    for (let i = 0; i < mem.length; ) {
      let j = i + 1;
      while (j < mem.length && mem[j].o - mem[j - 1].o <= 15 && mem[j].o - mem[i].o <= 40) j++;
      const row = mem.slice(i, j).sort((p, q) => p.t - q.t);
      i = j;
      const o = row.map((r) => r.o).sort((p, q) => p - q)[row.length >> 1];
      const d = row.map((r) => r.d).sort((p, q) => p - q)[row.length >> 1];
      const near = lines.filter((l) => Math.abs(l.o - o) <= d / 2 + 60);
      const face = (sg: number): [number, number][] => near.filter((l) => (l.o - o) * sg >= d / 2 - 12 && (l.o - o) * sg <= d / 2 + 45).map((l) => [l.t0 - 3, l.t1 + 3]);
      const fa = face(1);
      const fb = face(-1);
      /** 窓・引戸の線: 壁の中（面から 12mm 以上内側）を、区間いっぱいに通る線の位置の数。区間を越えて続く線（通り芯）は数えない */
      const inner = (t0: number, t1: number) => {
        const os: number[] = [];
        for (const l of near) {
          if (Math.abs(l.o - o) > d / 2 - 12) continue;
          if (Math.min(l.t1, t1) - Math.max(l.t0, t0) < (t1 - t0) * 0.35 || l.t0 < t0 - 250 || l.t1 > t1 + 250) continue;
          if (!os.some((q) => Math.abs(q - l.o) < 6)) os.push(l.o);
        }
        return os.length;
      };
      const rowCross = crosses.filter((c) => c.o1 > o - d / 2 && c.o0 < o + d / 2).sort((p, q) => p.t - q.t);
      /**
       * 壁の面の線が柱から柱まで通っていても、間に窓・戸の枠があれば、その間は壁ではない:
       * 壁の厚みの大半を横切る線の束が 2 か所あり、その間に、面と別の位置の線が 2 本以上通っている
       */
      const framed = (t0: number, t1: number): [number, number] | null => {
        const at: { t: number; w: number }[] = [];
        const ins = rowCross.filter((c) => c.t > t0 + 5 && c.t < t1 - 5);
        for (let p = 0; p < ins.length; ) {
          let q = p + 1;
          while (q < ins.length && ins[q].t - ins[p].t < 45) q++;
          const w = intervalsLength(mergeIntervals(ins.slice(p, q).map((c) => [Math.max(c.o0, o - d / 2), Math.min(c.o1, o + d / 2)] as [number, number])));
          if (w >= d * 0.5) at.push({ t: (ins[p].t + ins[q - 1].t) / 2, w });
          p = q;
        }
        let best: [number, number] | null = null;
        for (const p of at)
          for (const q of at) {
            if (q.t - p.t < 380 || q.t - p.t > 4000) continue;
            const os: number[] = [];
            for (const l of near) {
              if (Math.min(l.t1, q.t) - Math.max(l.t0, p.t) < (q.t - p.t) * 0.6 || l.t0 < p.t - 120 || l.t1 > q.t + 120) continue;
              if (!os.some((v) => Math.abs(v - l.o) < 6)) os.push(l.o);
            }
            if (os.length >= 2 && (!best || q.t - p.t > best[1] - best[0])) best = [p.t, q.t];
          }
        return best;
      };
      const rowBits = bits.filter((q) => Math.abs(q.o - o) < d / 2 + 8);
      /** 断熱材の入った区間: 細かい線が、区間のほぼ全体に詰まっている（窓・戸の中には無い） */
      const stuffed = (t0: number, t1: number) => {
        const n = Math.max(2, Math.round((t1 - t0) / 60));
        const hit = new Set<number>();
        for (const q of rowBits) if (q.t > t0 + 5 && q.t < t1 - 5) hit.add(Math.floor(((q.t - t0) / (t1 - t0)) * n));
        return hit.size >= n * 0.8;
      };
      /** 開き戸の軌跡が、この区間を閉じている（吊元が片端、弧の端がもう片端の近く） */
      const swung = (t0: number, t1: number) =>
        swings.some((s) => {
          if (Math.abs(s.o - o) > d / 2 + 150 || t1 - t0 < s.r - 60 || t1 - t0 > s.r + 260) return false;
          const far = Math.abs(s.t - t0) < 230 ? t1 : Math.abs(s.t - t1) < 230 ? t0 : null;
          return far != null && s.e.some((e) => Math.abs(e.t - far) < 230 && Math.abs(e.o - s.o) < s.r * 0.3);
        });
      let cur: { t0: number; t1: number; k: number; lone?: boolean } | null = null;
      const flush = () => {
        // 1 本だけの柱も、窓・戸の線がどちらかの隣の骨組みまで続いていれば、窓と窓の間の壁
        if (cur && (cur.k >= 2 || cur.lone || cur.t1 - cur.t0 > d * 1.5)) runs.push({ a: { x: u.x * cur.t0 + n.x * o, y: u.y * cur.t0 + n.y * o }, b: { x: u.x * cur.t1 + n.x * o, y: u.y * cur.t1 + n.y * o }, depth: d });
        cur = null;
      };
      /** 隣の骨組みまでの間に、壁の面か窓・戸の線が続いているか */
      const linked = (t0: number, t1: number) => t1 - t0 <= 4200 && (inner(t0, t1) >= 2 || (Math.min(coverage(fa, t0, t1), coverage(fb, t0, t1)) >= 0.5 && Math.max(coverage(fa, t0, t1), coverage(fb, t0, t1)) >= 0.8));
      for (const m of row) {
        const t0 = m.t - m.half;
        const t1 = m.t + m.half;
        if (!cur) {
          cur = { t0, t1, k: 1 };
          continue;
        }
        const gap: number = t0 - cur.t1;
        let solid: boolean = gap <= 30;
        if (!solid) {
          const ca = coverage(fa, cur.t1, t0);
          const cb = coverage(fb, cur.t1, t0);
          const lo = Math.min(ca, cb);
          const hi = Math.max(ca, cb);
          const k = inner(cur.t1, t0);
          solid = (hi >= 0.6 && stuffed(cur.t1, t0)) || (gap > 400 && swung(cur.t1, t0) ? false : gap <= 520 ? hi >= 0.8 && lo >= 0.35 && k < 2 : gap <= (studStyle ? 1000 : 4000) && lo >= 0.85 && k < (studStyle ? 1 : 2));
        }
        const win: [number, number] | null = solid && gap > 400 && !(globalThis as { __NO_BAY_FRAME?: boolean }).__NO_BAY_FRAME ? framed(cur.t1, t0) : null;
        if (win) {
          cur.t1 = win[0];
          cur.lone = true;
          flush();
          cur = { t0: win[1], t1, k: 1, lone: true };
          continue;
        }
        if (solid) {
          cur.t1 = Math.max(cur.t1, t1);
          cur.k++;
        } else {
          const link = linked(cur.t1, t0);
          if (link) cur.lone = true;
          flush();
          cur = { t0, t1, k: 1, lone: link };
        }
      }
      flush();
    }
  }
  return runs;
}

/**
 * 今までの読み（平行な線の対）で、骨組みの壁がどれだけ読めているか（0〜1）。
 * 骨組みの並びを説明できた割合 ×（骨組みに沿っていない壁の少なさ）。柱を描いた普通の平面図では 0.74 以上、
 * 仕上げ・下地・断熱材まで描いた詳細図では 0.45 以下に分かれる（柱のある図面 8 件で確認）
 */
export function framingExplained(page: Pick<PageMm, 'segs' | 'arcs' | 'masks'>, posts: FrameMember[], runs: FrameRun[]): number {
  const det = detectWalls(page.segs, page.arcs, {}, page.masks);
  const pcs = det.pieces.map((p) => ({ ...p, u: det.groups[p.g].u, n: det.groups[p.g].n }));
  const rs = runs.map((q) => {
    const L = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) || 1;
    return { a: q.a, L, ux: (q.b.x - q.a.x) / L, uy: (q.b.y - q.a.y) / L };
  });
  let all = 0;
  let on = 0;
  for (const q of rs)
    for (let t = 50; t < q.L; t += 100) {
      const x = q.a.x + q.ux * t;
      const y = q.a.y + q.uy * t;
      all++;
      if (pcs.some((p) => Math.abs(p.u.x * q.ux + p.u.y * q.uy) > 0.99 && Math.abs(p.n.x * x + p.n.y * y - p.o) < 30 && p.u.x * x + p.u.y * y > p.t0 - 60 && p.u.x * x + p.u.y * y < p.t1 + 60)) on++;
    }
  const x0 = Math.min(...posts.map((p) => p.x)) - 500;
  const x1 = Math.max(...posts.map((p) => p.x)) + 500;
  const y0 = Math.min(...posts.map((p) => p.y)) - 500;
  const y1 = Math.max(...posts.map((p) => p.y)) + 500;
  let len = 0;
  let stray = 0;
  for (const p of pcs)
    for (let t = p.t0 + 50; t < p.t1; t += 100) {
      const x = p.u.x * t + p.n.x * p.o;
      const y = p.u.y * t + p.n.y * p.o;
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      len++;
      const hit = rs.some((q) => {
        const s = (x - q.a.x) * q.ux + (y - q.a.y) * q.uy;
        return Math.abs(q.ux * p.u.x + q.uy * p.u.y) > 0.99 && Math.abs(-(x - q.a.x) * q.uy + (y - q.a.y) * q.ux) < 30 && s > -300 && s < q.L + 300;
      });
      if (!hit) stray++;
    }
  return all && len ? (on / all) * (1 - stray / len) : 0;
}

/** 骨組みから読んだ壁（骨組みが少ない図面・今までの読みで足りている図面は null） */
function frameOf(page: PageMm): FrameRun[] | null {
  const posts = findPosts(page.segs);
  if (posts.length < 12) return null;
  const members = [...posts, ...findStuds(page.segs)];
  const runs = framingRuns(page.segs, members, page.arcs);
  const total = runs.reduce((s, r) => s + Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y), 0);
  if (total < 12000) return null;
  const explained = framingExplained(page, posts, runs);
  (globalThis as { __frameTrace?: string[] }).__frameTrace?.push(`p${page.pageIndex + 1} 柱 ${posts.length}・間柱 ${members.length - posts.length}・壁 ${runs.length} 本 ${(total / 1000).toFixed(1)}m・今までの読み ${explained.toFixed(2)}`);
  // 今までの読みで壁がほぼ読めている図面（柱の印の付いた普通の平面図）は、今までどおり読む
  return explained >= (Number(process.env.FQ) || 0.6) ? null : runs;
}

/** 同じページを読み直すときに、骨組みを探し直さないための覚え */
export type FrameMemo = { runs?: FrameRun[] | null };

/** 骨組みで描いた図面なら、壁を塗りの帯に置き換えたページを返す（そうでなければ null） */
export function framedPage(page: PageMm, memo: FrameMemo = {}): PageMm | null {
  if ((globalThis as { __NO_FRAMING_WALLS?: boolean }).__NO_FRAMING_WALLS || page.rasterMask) return null;
  if (memo.runs === undefined) memo.runs = frameOf(page);
  const runs = memo.runs;
  if (!runs) return null;
  const bands = runs.map((r) => {
    const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y) || 1;
    const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
    return { r, L, u, n: { x: -u.y, y: u.x }, x0: Math.min(r.a.x, r.b.x) - 160, x1: Math.max(r.a.x, r.b.x) + 160, y0: Math.min(r.a.y, r.b.y) - 160, y1: Math.max(r.a.y, r.b.y) + 160 };
  });
  // 帯の中の線（柱・間柱・断熱材・下地・仕上げの線）は外す。帯より長く外へ続く線は、帯の外の部分だけ残す
  const segs: Seg[] = [];
  for (const s of page.segs) {
    let parts: [Vec2, Vec2][] = [[s.a, s.b]];
    const sx0 = Math.min(s.a.x, s.b.x);
    const sx1 = Math.max(s.a.x, s.b.x);
    const sy0 = Math.min(s.a.y, s.b.y);
    const sy1 = Math.max(s.a.y, s.b.y);
    for (const b of bands) {
      if (!parts.length) break;
      if (sx1 < b.x0 || sx0 > b.x1 || sy1 < b.y0 || sy0 > b.y1) continue;
      const next: [Vec2, Vec2][] = [];
      const A = b.r.a;
      const lim = b.r.depth / 2 + 45;
      for (const [p, q] of parts) {
        const tp = (p.x - A.x) * b.u.x + (p.y - A.y) * b.u.y;
        const tq = (q.x - A.x) * b.u.x + (q.y - A.y) * b.u.y;
        const op = Math.abs((p.x - A.x) * b.n.x + (p.y - A.y) * b.n.y);
        const oq = Math.abs((q.x - A.x) * b.n.x + (q.y - A.y) * b.n.y);
        const lo = Math.min(tp, tq);
        const hi = Math.max(tp, tq);
        if (op > lim || oq > lim || hi <= -5 || lo >= b.L + 5) {
          next.push([p, q]);
          continue;
        }
        const at = (t: number): Vec2 => (Math.abs(tq - tp) < 1e-6 ? p : { x: p.x + ((q.x - p.x) * (t - tp)) / (tq - tp), y: p.y + ((q.y - p.y) * (t - tp)) / (tq - tp) });
        if (lo < -30) next.push([at(lo), at(0)]);
        if (hi > b.L + 30) next.push([at(b.L), at(hi)]);
      }
      parts = next;
    }
    for (const [a, b] of parts) segs.push({ ...s, a, b });
  }
  const polys = bands.map((b) => {
    const h = b.r.depth / 2;
    const c = (p: Vec2, k: number) => ({ x: p.x + b.n.x * h * k, y: p.y + b.n.y * h * k });
    return [c(b.r.a, 1), c(b.r.b, 1), c(b.r.b, -1), c(b.r.a, -1)];
  });
  for (const poly of polys) for (let i = 0; i < 4; i++) segs.push({ a: poly[i], b: poly[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: FRAME_WALL_COLOR });
  return {
    ...page,
    segs,
    arcs: page.arcs.filter((c) => !bands.some((b) => [c.p0, c.p3].every((p) => {
      const t = (p.x - b.r.a.x) * b.u.x + (p.y - b.r.a.y) * b.u.y;
      return t > -5 && t < b.L + 5 && Math.abs((p.x - b.r.a.x) * b.n.x + (p.y - b.r.a.y) * b.n.y) < b.r.depth / 2 + 45;
    }))),
    framed: [...new Set(runs.map((r) => Math.round(r.depth)))],
    fills: [...page.fills, ...polys.map((polygon) => ({ polygon, color: FRAME_WALL_COLOR }))],
    colorFills: [...page.colorFills, ...polys.map((poly) => ({ poly, color: FRAME_WALL_COLOR }))],
  };
}
