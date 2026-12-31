/**
 * 平面図の植栽の記号（樹木・低木）を、線の並び方で読む。
 *
 * 端点のつながった線のまとまりだけを見る読み方（symbols.ts）では、ばらばらの短い線で描く木が 1 本も読めず、
 * 逆に、車の屋根の丸み・破線の車・方位記号を木と読んでいた。ここでは木の描き方の決まりだけを見る。
 *
 * 1. 毛並みの輪: 短い線（または小さな箱の点）が、1 つの中心を向いて円周に並ぶ（車・家具・方位の丸は、線が円周に沿うので当たらない）
 * 2. 枝の木: 1 点から 8 本以上の枝が四方へ出て、枝の先に細かな線が茂る
 *
 * globalThis.__NO_TREE_SYMBOLS = true で以前の動き（点の輪だけ・車や方位記号も木と読む）。
 */
import type { Vec2 } from '../core/types';
import { focusOn } from '../core/focusSwitches';
import type { Seg } from './walls';
import { leaderTips, type MarkText } from './shelfMarks';

export interface TreeMark {
  x: number;
  y: number;
  r: number;
  /** 記号の線の数 */
  n: number;
}

const MIN_R = 150;
const MAX_R = 1400;

const len = (s: { a: Vec2; b: Vec2 }) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const mid = (s: { a: Vec2; b: Vec2 }) => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });

/** 角度の抜けと、15°ごとの升の埋まり方 */
function around(angles: number[]): { gap: number; filled: number } {
  const a = [...angles].sort((p, q) => p - q);
  if (!a.length) return { gap: Math.PI * 2, filled: 0 };
  let gap = a[0] + Math.PI * 2 - a[a.length - 1];
  for (let i = 1; i < a.length; i++) gap = Math.max(gap, a[i] - a[i - 1]);
  return { gap, filled: new Set(a.map((v) => Math.floor(((v + Math.PI) / (Math.PI * 2)) * 24) % 24)).size / 24 };
}

/** 最小二乗の円（中心） */
function circleCenter(pts: Vec2[]): Vec2 | null {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const my = pts.reduce((s, p) => s + p.y, 0) / n;
  let suu = 0;
  let svv = 0;
  let suv = 0;
  let su = 0;
  let sv = 0;
  for (const p of pts) {
    const u = p.x - mx;
    const v = p.y - my;
    const q = u * u + v * v;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    su += (u * q) / 2;
    sv += (v * q) / 2;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-6) return null;
  return { x: mx + (su * svv - sv * suv) / det, y: my + (sv * suu - su * suv) / det };
}

/** 半径ごとの本数の升 (mm) */
const BIN = 20;
/**
 * いちばん線の多い半径の幅（下の「幅 14%」）が、どの範囲にありうるか。幅に入る本数を升ごとに多め・少なめに見積もり、
 * いちばん多くなりうる升だけを残す。16 本に届かないなら null。境目の丸めの分は 0.01mm の余裕でのみ込む
 */
function bandRange(bins: Uint32Array): [number, number] | null {
  const end = (at: number) => Math.min(bins.length, Math.max(0, Math.floor(at / BIN)));
  const upper: number[] = [];
  let sure = 0;
  let hi = 0;
  let sum = 0;
  for (let b = 0; b < bins.length; b++) {
    const to = end((b + 1) * BIN * 1.15 + 10.01) + 1;
    while (hi < to && hi < bins.length) sum += bins[hi++];
    upper.push(bins[b] ? sum : 0);
    if (bins[b]) {
      let least = sum;
      for (let e = Math.max(b + 1, end(b * BIN * 1.15 + 9.99)); e < hi; e++) least -= bins[e];
      if (least > sure) sure = least;
    }
    sum -= bins[b];
  }
  const need = Math.max(16, sure);
  let from = -1;
  let last = -1;
  upper.forEach((n, b) => {
    if (n < need) return;
    if (from < 0) from = b;
    last = b;
  });
  return from < 0 ? null : [from * BIN - 0.01, (last + 1) * BIN * 1.15 + 10.02];
}

/** 中心を向く短い線が円周に並ぶ輪 */
export function tickRings(segs: { a: Vec2; b: Vec2 }[]): TreeMark[] {
  const CELL = 100;
  const ticks = segs.filter((s) => len(s) >= 10 && len(s) <= 220).map((s) => ({ m: mid(s), u: { x: (s.b.x - s.a.x) / len(s), y: (s.b.y - s.a.y) / len(s) } }));
  if (ticks.length < 18) return [];
  const key = (x: number, y: number) => x * 100003 + y;
  // 線の延長の上にある中心の候補へ票を入れる
  const votes = new Map<number, { n: number; x: number; y: number }>();
  for (const t of ticks) {
    const seen = new Set<number>();
    for (let r = MIN_R; r <= MAX_R; r += 60)
      for (const sg of [1, -1]) {
        const cx = Math.round((t.m.x + t.u.x * r * sg) / CELL);
        const cy = Math.round((t.m.y + t.u.y * r * sg) / CELL);
        const k = key(cx, cy);
        if (seen.has(k)) continue;
        seen.add(k);
        const v = votes.get(k);
        if (v) v.n++;
        else votes.set(k, { n: 1, x: cx, y: cy });
      }
  }
  // 点の升（中心のまわりの線を早く引く）
  const bucket = new Map<number, typeof ticks>();
  const B = 500;
  for (const t of ticks) {
    const k = key(Math.floor(t.m.x / B), Math.floor(t.m.y / B));
    const l = bucket.get(k);
    if (l) l.push(t);
    else bucket.set(k, [t]);
  }
  const near = (c: Vec2) => {
    const out: typeof ticks = [];
    for (let x = Math.floor((c.x - MAX_R) / B); x <= Math.floor((c.x + MAX_R) / B); x++) for (let y = Math.floor((c.y - MAX_R) / B); y <= Math.floor((c.y + MAX_R) / B); y++) out.push(...(bucket.get(key(x, y)) ?? []));
    return out;
  };
  const cands = [...votes.values()].filter((v) => v.n >= 10).sort((p, q) => q.n - p.n).slice(0, 3000);
  const out: TreeMark[] = [];
  const cos = Math.cos((14 * Math.PI) / 180);
  const fast = focusOn('fastRead');
  const bins = new Uint32Array(Math.ceil(MAX_R / BIN) + 2);
  const R2_MAX = MAX_R * MAX_R * (1 + 1e-9);
  // 候補のまわりの線（中点と向き）を数の並びに写したもの・その中で残った線の番号
  const xyuv = new Float64Array(fast ? ticks.length * 4 : 0);
  const picked = new Int32Array(fast ? ticks.length : 0);
  const radius = new Float64Array(fast ? ticks.length : 0);
  let listed = 0;
  const R2_MIN = MIN_R * 0.8 * MIN_R * 0.8 * (1 - 1e-9);
  /** 中心を向く線のうち、いちばん線の多い半径になりうる線を picked に拾って本数を返す。輪になりえないときは -1 */
  const nearLines = (c: Vec2, loose: number): number => {
    bins.fill(0);
    const { x: cx, y: cy } = c;
    const l2 = loose * loose * (1 - 1e-9);
    let n = 0;
    for (let i = 0, k = 0; i < listed; i++, k += 4) {
      const dx = xyuv[k] - cx;
      const dy = xyuv[k + 1] - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > R2_MAX || d2 < R2_MIN) continue;
      const dot = dx * xyuv[k + 2] + dy * xyuv[k + 3];
      if (dot * dot < l2 * d2) continue;
      const d = Math.sqrt(d2);
      radius[n] = d;
      picked[n++] = i;
      bins[(d / BIN) | 0]++;
    }
    const range = bandRange(bins);
    if (!range) return -1;
    let m = 0;
    for (let i = 0; i < n; i++) if (radius[i] >= range[0] && radius[i] <= range[1]) picked[m++] = picked[i];
    return m;
  };
  for (const cand of cands) {
    let c = { x: cand.x * CELL, y: cand.y * CELL };
    if (out.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < Math.max(200, o.r * 0.6))) continue;
    const list = near(c);
    listed = list.length;
    if (fast)
      for (let i = 0, k = 0; i < listed; i++) {
        const { m, u } = list[i];
        xyuv[k++] = m.x;
        xyuv[k++] = m.y;
        xyuv[k++] = u.x;
        xyuv[k++] = u.y;
      }
    let found: TreeMark | null = null;
    for (let turn = 0; turn < 4; turn++) {
      const loose = turn === 0 ? Math.cos((25 * Math.PI) / 180) : cos;
      const hit: { t: (typeof ticks)[number]; d: number }[] = [];
      if (fast) {
        // 数を 2 乗のまま比べて、明らかに外れる線を外し、残りのおおよその半径を数える。正確な距離（Math.hypot）は、残った候補だけで測る
        const n = nearLines(c, loose);
        // どの半径の幅にも 16 本は入らないと分かった候補はここでやめる（下の「16 本未満」と同じ結論）
        if (n < 0) {
          found = null;
          break;
        }
        for (let i = 0; i < n; i++) {
          const t = list[picked[i]];
          const d = Math.hypot(t.m.x - c.x, t.m.y - c.y);
          if (d >= MIN_R * 0.8 && d <= MAX_R && Math.abs((t.m.x - c.x) * t.u.x + (t.m.y - c.y) * t.u.y) / d >= loose) hit.push({ t, d });
        }
      } else
        for (const t of list) {
          const d = Math.hypot(t.m.x - c.x, t.m.y - c.y);
          if (d >= MIN_R * 0.8 && d <= MAX_R && Math.abs((t.m.x - c.x) * t.u.x + (t.m.y - c.y) * t.u.y) / d >= loose) hit.push({ t, d });
        }
      // いちばん線の多い半径（幅 14%）
      let best: typeof hit = [];
      if (fast) {
        // 距離だけを並べて幅を決め、その幅に入る線だけを並べ替える（同じ距離の線は必ず一緒に入るので、下と同じ線が同じ順に並ぶ）
        const ds = Float64Array.from(hit, (h) => h.d).sort();
        let at = 0;
        let most = 0;
        for (let i = 0, j = 0; i < ds.length; i++) {
          while (j < ds.length && ds[j] <= ds[i] * 1.15 + 10) j++;
          if (j - i > most) [at, most] = [i, j - i];
        }
        if (most) best = hit.filter((h) => h.d >= ds[at] && h.d <= ds[at + most - 1]).sort((p, q) => p.d - q.d);
      } else {
        hit.sort((p, q) => p.d - q.d);
        for (let i = 0, j = 0; i < hit.length; i++) {
          while (j < hit.length && hit[j].d <= hit[i].d * 1.15 + 10) j++;
          if (j - i > best.length) best = hit.slice(i, j);
        }
      }
      found = null;
      if (best.length < 16) break;
      const c2 = circleCenter(best.map((h) => h.t.m));
      if (!c2) break;
      c = c2;
      // 中心を寄せている途中の回は、輪かどうかの判定を使わない（最後の回の判定だけが残る）
      if (fast && turn < 3) continue;
      const ang = around(best.map((h) => Math.atan2(h.t.m.y - c.y, h.t.m.x - c.x)));
      const r = best.reduce((s, h) => s + Math.hypot(h.t.m.x - c.x, h.t.m.y - c.y), 0) / best.length;
      if (turn > 0 && ang.filled >= 0.85 && ang.gap <= Math.PI / 4 && r >= MIN_R && r <= MAX_R) found = { x: c.x, y: c.y, r, n: best.length };
    }
    if (!found) continue;
    // 円周に沿って続く線（車の丸み・方位の丸）の方が多い所は違う
    const f = found;
    const along = list.filter((t) => {
      const d = Math.hypot(t.m.x - f.x, t.m.y - f.y);
      return Math.abs(d - f.r) < f.r * 0.12 && Math.abs((t.m.x - f.x) * t.u.x + (t.m.y - f.y) * t.u.y) / d < 0.25;
    }).length;
    if (along > f.n * 1.3) continue;
    if (out.some((o) => Math.hypot(o.x - f.x, o.y - f.y) < Math.max(o.r, f.r) * 0.35)) continue;
    out.push(f);
  }
  return out;
}

/** 1 点から四方へ枝の出る木 */
export function branchTrees(segs: { a: Vec2; b: Vec2 }[]): TreeMark[] {
  const CELL = 40;
  const short = segs.filter((s) => {
    const l = len(s);
    return l > 0.5 && l <= 700;
  });
  const key = (x: number, y: number) => x * 100003 + y;
  const ends = new Map<number, { p: Vec2; q: Vec2 }[]>();
  for (const s of short)
    for (const [p, q] of [
      [s.a, s.b],
      [s.b, s.a],
    ]) {
      if (len(s) < 25) continue;
      const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
      const l = ends.get(k);
      if (l) l.push({ p, q });
      else ends.set(k, [{ p, q }]);
    }
  const out: TreeMark[] = [];
  const hubs: { c: Vec2; n: number }[] = [];
  for (const [, l0] of ends) {
    if (l0.length < 3) continue;
    const at = l0[0].p;
    const cx = Math.floor(at.x / CELL);
    const cy = Math.floor(at.y / CELL);
    const l: { p: Vec2; q: Vec2 }[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) l.push(...(ends.get(key(cx + i, cy + j)) ?? []));
    for (const e of l0.slice(0, 4)) {
      // 枝の元が 1 点（または小さな丸）に集まり、枝の線がその点を向く
      const at0 = l.filter((o) => Math.hypot(o.p.x - e.p.x, o.p.y - e.p.y) <= 45);
      if (at0.length < 8) continue;
      const c = { x: at0.reduce((s, o) => s + o.p.x, 0) / at0.length, y: at0.reduce((s, o) => s + o.p.y, 0) / at0.length };
      const root = at0.filter((o) => {
        const L = Math.hypot(o.q.x - o.p.x, o.q.y - o.p.y);
        return Math.hypot(o.q.x - c.x, o.q.y - c.y) > L * 0.8 && Math.abs((c.x - o.p.x) * (o.q.y - o.p.y) - (c.y - o.p.y) * (o.q.x - o.p.x)) / L < 7;
      });
      if (root.length < 8) continue;
      const dirs = root.map((o) => Math.atan2(o.q.y - c.y, o.q.x - c.x));
      const uniq = new Set(dirs.map((v) => Math.round(v / 0.15)));
      if (uniq.size < 8 || around(dirs).gap > Math.PI / 2) continue;
      if (!hubs.some((h) => Math.hypot(h.c.x - c.x, h.c.y - c.y) < 60)) hubs.push({ c, n: root.length });
    }
  }
  for (const { c } of hubs.sort((p, q) => q.n - p.n)) {
    // 線が四方に続いている所まで外へ広げる
    const rel = short
      .map((s) => ({ m: mid(s), l: len(s) }))
      .map((o) => ({ d: Math.hypot(o.m.x - c.x, o.m.y - c.y), a: Math.atan2(o.m.y - c.y, o.m.x - c.x), l: o.l }))
      .filter((o) => o.d <= MAX_R);
    const step = 40;
    let r = 0;
    for (let d = step; d < MAX_R; d += step) {
      if (around(rel.filter((o) => o.d >= d - step && o.d < d + step * 0.75).map((o) => o.a)).filled < 0.45) break;
      r = d;
    }
    if (r < MIN_R) continue;
    if (out.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < Math.max(o.r, r) * 0.6)) continue;
    // 外周がなめらかな円（車輪）は木ではない
    const rim = short.reduce((sum, s) => {
      const m = mid(s);
      const d = Math.hypot(m.x - c.x, m.y - c.y);
      const l = len(s);
      return d > r * 0.75 && d < r * 1.4 && Math.abs((m.x - c.x) * (s.b.x - s.a.x) + (m.y - c.y) * (s.b.y - s.a.y)) < d * l * 0.12 ? sum + l : sum;
    }, 0);
    if (rim > r * Math.PI * 2) continue;
    const inside = rel.filter((o) => o.d <= r);
    // 枝先が細かく茂る（車輪・放射の模様は、長い線だけでできている）
    if (inside.length < 80 || inside.filter((o) => o.l < r * 0.25).length < inside.length * 0.6) continue;
    out.push({ x: c.x, y: c.y, r, n: inside.length });
  }
  return out;
}

/**
 * 枝だけで描いた木: 端点のつながった線のまとまりで、つながっていない枝先が 16 本以上、四方の外を向く。
 * 家具・設備・車の線は閉じた形なので、枝先（どこにもつながらない端）がほとんど無い
 */
export function twigTrees(segs: { a: Vec2; b: Vec2 }[]): TreeMark[] {
  const use = segs.filter((s) => len(s) > 8 && len(s) <= 900 && (Math.abs(s.a.x - s.b.x) > 2 || Math.abs(s.a.y - s.b.y) > 2));
  const TOL = 10;
  const parent = use.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const cells = new Map<string, { i: number; p: Vec2 }[]>();
  const deg = new Map<string, number>();
  use.forEach((s, i) => {
    for (const [e, p] of [s.a, s.b].entries()) {
      const cx = Math.floor(p.x / TOL);
      const cy = Math.floor(p.y / TOL);
      let touch = 0;
      for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++)
          for (const o of cells.get(`${cx + x},${cy + y}`) ?? []) {
            if (Math.hypot(o.p.x - p.x, o.p.y - p.y) > TOL || o.i === i) continue;
            touch++;
            parent[find(o.i)] = find(i);
            const k = `${o.i}:${o.p === use[o.i].a ? 0 : 1}`;
            deg.set(k, (deg.get(k) ?? 0) + 1);
          }
      deg.set(`${i}:${e}`, (deg.get(`${i}:${e}`) ?? 0) + touch);
      const k = `${cx},${cy}`;
      const l = cells.get(k);
      if (l) l.push({ i, p });
      else cells.set(k, [{ i, p }]);
    }
  });
  const groups = new Map<number, number[]>();
  use.forEach((_, i) => {
    const g = find(i);
    const l = groups.get(g);
    if (l) l.push(i);
    else groups.set(g, [i]);
  });
  interface Part {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    n: number;
    tips: { p: Vec2; q: Vec2 }[];
  }
  // 1 本の木が、幹の小さな輪のまわりで数本の枝に分かれて描かれることがある。重なる枝どうしは 1 本の木にまとめる
  const parts: Part[] = [];
  for (const g of groups.values()) {
    if (g.length < 8) continue;
    const tips = g
      .flatMap((i) => [
        { p: use[i].a, q: use[i].b, d: deg.get(`${i}:0`) ?? 0 },
        { p: use[i].b, q: use[i].a, d: deg.get(`${i}:1`) ?? 0 },
      ])
      .filter((t) => t.d === 0);
    if (tips.length < 4 || tips.length < g.length * 0.25) continue;
    const pts = g.flatMap((i) => [use[i].a, use[i].b]);
    parts.push({ x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), y1: Math.max(...pts.map((p) => p.y)), n: g.length, tips });
  }
  const area = (p: { x0: number; x1: number; y0: number; y1: number }) => Math.max(0, p.x1 - p.x0) * Math.max(0, p.y1 - p.y0);
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const [p, q] = [parts[i], parts[j]];
      const both = area({ x0: Math.max(p.x0, q.x0), x1: Math.min(p.x1, q.x1), y0: Math.max(p.y0, q.y0), y1: Math.min(p.y1, q.y1) });
      if (both < Math.min(area(p), area(q)) * 0.5) continue;
      parts[i] = { x0: Math.min(p.x0, q.x0), x1: Math.max(p.x1, q.x1), y0: Math.min(p.y0, q.y0), y1: Math.max(p.y1, q.y1), n: p.n + q.n, tips: [...p.tips, ...q.tips] };
      parts.splice(j, 1);
      j = i;
    }
  const out: TreeMark[] = [];
  for (const g of parts) {
    const L = Math.max(g.x1 - g.x0, g.y1 - g.y0);
    if (g.n < 25 || g.tips.length < 10 || L < MIN_R * 2 || L > MAX_R * 2 || Math.min(g.x1 - g.x0, g.y1 - g.y0) < L * 0.6) continue;
    const c = { x: (g.x0 + g.x1) / 2, y: (g.y0 + g.y1) / 2 };
    const outward = g.tips.filter((t) => (t.p.x - t.q.x) * (t.p.x - c.x) + (t.p.y - t.q.y) * (t.p.y - c.y) > 0).length;
    if (outward < g.tips.length * 0.75 || around(g.tips.map((t) => Math.atan2(t.p.y - c.y, t.p.x - c.x))).filled < 0.4) continue;
    out.push({ ...c, r: L / 2, n: g.n });
  }
  return out;
}

/** 植栽の記号。スキャンでない図面の線から */
export function readTreeMarks(segs: Seg[]): TreeMark[] {
  const use = segs.filter((s) => s.source !== 'fill' && !s.dashed);
  const trees = branchTrees(use);
  for (const t of twigTrees(use)) if (!trees.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < Math.max(o.r, t.r) * 0.6)) trees.push(t);
  const branched = trees.length;
  // 枝の木の葉先の並びは、毛並みの輪にも見えるので、枝の木の中に中心のある輪は数えない
  for (const t of tickRings(use)) if (!trees.some((o, i) => Math.hypot(o.x - t.x, o.y - t.y) < (i < branched ? o.r * 0.95 : Math.max(o.r, t.r) * 0.5))) trees.push(t);
  return trees;
}

/** 点線の丸が、1 つの円周にすき間なくそろっているか（文字・ハッチの点がたまたま輪に見えたものを除く） */
export function evenDots(ring: { x: number; y: number; w: number }, segs: Seg[]): boolean {
  const r = ring.w / 2;
  const d = segs.filter((s) => s.source !== 'fill' && len(s) <= 30).map((s) => ({ m: mid(s), l: len(s), d: Math.hypot(mid(s).x - ring.x, mid(s).y - ring.y) }));
  const on = d.filter((o) => Math.abs(o.d - r) <= Math.max(15, r * 0.04));
  // 輪のすぐ内・外に、輪と同じくらい点があれば、点の散らばりの一部
  const beside = d.filter((o) => Math.abs(o.d - r) > r * 0.08 && Math.abs(o.d - r) <= r * 0.3).length;
  const a = around(on.map((o) => Math.atan2(o.m.y - ring.y, o.m.x - ring.x)));
  // 円周の半分近くを線が埋めている丸は、実線・破線の円（食卓・設備・方位）
  if (on.reduce((s, o) => s + o.l, 0) > r * Math.PI * 2 * 0.45) return false;
  return on.length >= 24 && a.filled >= 0.95 && a.gap <= Math.PI / 6 && beside < on.length * 0.35;
}

/** 短い線が円周をぐるりと埋めた、実線の丸か */
export function isSolidRing(ring: { x: number; y: number; w: number }, segs: Seg[]): boolean {
  const r = ring.w / 2;
  const on = segs.filter((s) => {
    const m = mid(s);
    const d = Math.hypot(m.x - ring.x, m.y - ring.y);
    const l = len(s);
    return s.source !== 'fill' && l > 1 && l <= r * 0.5 && Math.abs(d - r) <= Math.max(15, r * 0.04) && Math.abs((m.x - ring.x) * (s.b.x - s.a.x) + (m.y - ring.y) * (s.b.y - s.a.y)) < d * l * 0.3;
  });
  const a = around(on.map((s) => Math.atan2(mid(s).y - ring.y, mid(s).x - ring.x)));
  return a.filled >= 0.95 && on.reduce((t, s) => t + len(s), 0) >= r * Math.PI * 2 * 0.8;
}

/**
 * 線のまとまりから「植物」と読んだ記号が、実は方位記号か: なめらかな円の外周があり、その中心を通る線が円の外まで伸びている。
 */
export function isCompass(mark: { x: number; y: number; w: number; h: number }, segs: Seg[]): boolean {
  const r = Math.max(mark.w, mark.h) / 2;
  let smooth = 0;
  let needle = false;
  for (const s of segs) {
    const l = len(s);
    if (l < 1) continue;
    const m = mid(s);
    const d = Math.hypot(m.x - mark.x, m.y - mark.y);
    if (d > r * 3) continue;
    const u = { x: (s.b.x - s.a.x) / l, y: (s.b.y - s.a.y) / l };
    // 円周に沿う線の長さ
    if (Math.abs(d - r) < r * 0.12 && Math.abs((m.x - mark.x) * u.x + (m.y - mark.y) * u.y) / d < 0.12) smooth += l;
    // 中心を通って外へ出る線
    const off = Math.abs((mark.x - s.a.x) * u.y - (mark.y - s.a.y) * u.x);
    const reach = Math.max(Math.hypot(s.a.x - mark.x, s.a.y - mark.y), Math.hypot(s.b.x - mark.x, s.b.y - mark.y));
    if (off < r * 0.15 && l > r * 0.7 && reach > r * 1.2) needle = true;
  }
  return needle && smooth > r * Math.PI * 2 * 0.6;
}

/**
 * つながった線の向きがなめらかに変わる形か（車の窓・屋根の丸み、設備の丸、柱の丸）。
 * 木の輪郭は、つなぎ目ごとに向きが大きく変わる（ぎざぎざ）。つなぎ目の 8 割以上が 25° 以内の折れなら、なめらかな形
 */
export function isSmoothShape(segs: { a: Vec2; b: Vec2 }[]): boolean {
  const ends = new Map<string, { u: Vec2 }[]>();
  const key = (p: Vec2) => `${Math.round(p.x / 3)},${Math.round(p.y / 3)}`;
  for (const s of segs) {
    const l = len(s);
    if (l < 2) continue;
    const u = { x: (s.b.x - s.a.x) / l, y: (s.b.y - s.a.y) / l };
    for (const [p, d] of [
      [s.a, u],
      [s.b, { x: -u.x, y: -u.y }],
    ] as [Vec2, Vec2][]) {
      const k = key(p);
      const list = ends.get(k);
      if (list) list.push({ u: d });
      else ends.set(k, [{ u: d }]);
    }
  }
  let joints = 0;
  let soft = 0;
  for (const l of ends.values()) {
    if (l.length < 2) continue;
    joints++;
    // どれか 2 本が、ほぼ真っすぐ（逆向き）につながっている
    if (l.some((p, i) => l.some((q, j) => j > i && p.u.x * q.u.x + p.u.y * q.u.y < -0.906))) soft++;
  }
  return joints >= 20 && soft >= joints * 0.8;
}

/** 線が中心のまわりの全部の向きにあるか（戸の枠と扉・車の窓の丸みのような、片側に寄った形は木ではない） */
export function surrounds(segs: { a: Vec2; b: Vec2 }[]): boolean {
  const pts = segs.flatMap((s) => [s.a, s.b]);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const c = { x: (xs.reduce((a, v) => Math.min(a, v), Infinity) + xs.reduce((a, v) => Math.max(a, v), -Infinity)) / 2, y: (ys.reduce((a, v) => Math.min(a, v), Infinity) + ys.reduce((a, v) => Math.max(a, v), -Infinity)) / 2 };
  const a = around(segs.map((s) => Math.atan2(mid(s).y - c.y, mid(s).x - c.x)));
  return a.filled >= 0.8 && a.gap <= Math.PI / 3;
}

/** 「ツリー」「植栽」などの注記の引き出し線が指している丸（設計士が丸だけで木を描き、言葉で添えた図面） */
export function notedTrees<T extends Vec2 & { w: number; h: number }>(rounds: T[], texts: MarkText[], segs: Seg[]): T[] {
  if (!rounds.length) return [];
  const tips = texts.filter((t) => /ツリー(?!ハウス)|植栽|樹木|植木|観葉植物/.test(t.str.normalize('NFKC'))).flatMap((t) => leaderTips(t, segs));
  return rounds.filter((s) => tips.some((p) => Math.hypot(p.x - s.x, p.y - s.y) < Math.max(s.w, s.h) / 2 + 50));
}

/** 敷地の外（隣地・道路の先・図面の余白）に描かれた丸は、この家の庭木ではない。敷地の線から 1m までは採る */
export function treesOnSite<T extends Vec2>(trees: T[], outline: Vec2[][], bounds: Partial<Record<'left' | 'right' | 'top' | 'bottom', number>> = {}): T[] {
  if ((globalThis as { __NO_TREE_SYMBOLS?: boolean }).__NO_TREE_SYMBOLS || !outline.length) return trees;
  const xs = outline.flat().map((p) => p.x);
  const ys = outline.flat().map((p) => p.y);
  const OUT = 1000;
  // 敷地の線が読めていない側は、家から 8m まで
  const l = (bounds.left ?? Math.min(...xs) - 7000) - OUT;
  const r = (bounds.right ?? Math.max(...xs) + 7000) + OUT;
  const t = (bounds.top ?? Math.min(...ys) - 7000) - OUT;
  const b = (bounds.bottom ?? Math.max(...ys) + 7000) + OUT;
  return trees.filter((p) => p.x >= l && p.x <= r && p.y >= t && p.y <= b);
}
