/**
 * 引戸の板の並び（読み方のスイッチ slidingClearWidth・slidingPartition）。
 *
 * 閉まった引戸は、同じ長さの板（650〜1,300mm）を、端を 15〜110mm 重ね、板の厚みだけずらして並べて描く。
 * 板は 1 本の線のことも、2 本線の細い四角のこともある。戸袋に入る側は破線なので、実線の板の並びの端から端までが「通れる幅」になる。
 *
 * 棚板や手すりと取り違えないよう、通り口の印が並びを横切るか、板が 2 本線で描かれているものだけを使う。
 */
import type { Opening, Vec2, Wall } from '../core/types';
import { marksCrossing, type PassMark } from './passMarks';
import type { DetectedOpening, Seg } from './walls';

export interface LeafRun {
  h: boolean;
  o: number;
  t0: number;
  t1: number;
  n: number;
}

interface Ln {
  o: number;
  t0: number;
  t1: number;
}

export function leafRuns(segs: readonly Seg[], marks: PassMark[]): LeafRun[] {
  const out: LeafRun[] = [];
  for (const h of [true, false]) {
    const all: Ln[] = [];
    for (const s of segs) {
      if (s.source !== 'stroke' || s.dashed) continue;
      const [ta, tb, oa, ob] = h ? [s.a.x, s.b.x, s.a.y, s.b.y] : [s.a.y, s.b.y, s.a.x, s.b.x];
      const L = Math.abs(ta - tb);
      if (Math.abs(oa - ob) > 2 || L < 550 || L > 1300) continue;
      const q = { o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) };
      if (!all.some((k) => Math.abs(k.o - q.o) < 2 && Math.abs(k.t0 - q.t0) < 3 && Math.abs(k.t1 - q.t1) < 3)) all.push(q);
    }
    all.sort((p, q) => p.t0 - q.t0);
    const twin = (p: Ln) => all.some((q) => q !== p && Math.abs(q.o - p.o) >= 15 && Math.abs(q.o - p.o) <= 50 && Math.abs(q.t0 - p.t0) < 15 && Math.abs(q.t1 - p.t1) < 15);
    const next = (p: Ln) =>
      all.filter((q) => {
        const lap = p.t1 - q.t0;
        const d = Math.abs(q.o - p.o);
        const seam = (q.t0 + p.t1) / 2;
        const o = (p.o + q.o) / 2;
        const at = (t: number): Vec2 => (h ? { x: t, y: o } : { x: o, y: t });
        // 引戸 1 枚と戸袋の薄い板も同じ形に並ぶ。板の重なり目に印があるか、板が 2 枚とも 2 本線のものだけをつなぐ
        if (!marksCrossing(marks, at(0), at(1000), seam, seam, 130) && !(twin(p) && twin(q))) return false;
        return lap >= 15 && lap <= 110 && d >= 8 && d <= 65 && Math.abs(q.t1 - q.t0 - (p.t1 - p.t0)) <= 45;
      });
    const best = (p: Ln): Ln[] => next(p).reduce<Ln[]>((b, q) => (([p, ...best(q)].length > b.length ? [p, ...best(q)] : b)), [p]);
    const runs = all.map(best).filter((r) => r.length >= 2 && r.length <= 6).sort((p, q) => q.length - p.length);
    for (const r of runs) {
      const os = r.map((k) => k.o);
      const o = (Math.min(...os) + Math.max(...os)) / 2;
      if (Math.max(...os) - Math.min(...os) > 170) continue;
      const t0 = r[0].t0;
      const t1 = r[r.length - 1].t1;
      if (out.some((q) => q.h === h && Math.abs(q.o - o) < 200 && Math.min(q.t1, t1) - Math.max(q.t0, t0) > 100)) continue;
      const at = (t: number): Vec2 => (h ? { x: t, y: o } : { x: o, y: t });
      const seams = r.slice(1).filter((k, i) => marksCrossing(marks, at(0), at(1000), (k.t0 + r[i].t1) / 2, (k.t0 + r[i].t1) / 2, 130)).length;
      // 印が重なり目に無く、板の途中だけにあるのは、引戸 1 枚と戸袋
      if (seams < r.length - 1 && (seams || marksCrossing(marks, at(t0), at(t1), 0, t1 - t0, 0))) continue;
      out.push({ h, o, t0, t1, n: r.length });
    }
  }
  return out;
}

const span = (r: LeafRun): [Vec2, Vec2] => (r.h ? [{ x: r.t0, y: r.o }, { x: r.t1, y: r.o }] : [{ x: r.o, y: r.t0 }, { x: r.o, y: r.t1 }]);

/**
 * 引戸の幅を、板の並び（通れる幅）に合わせる。戸袋の側・戸が重なる側は壁に戻る。
 * 印の無い引戸が、印のある引戸のすぐ隣（150mm 以内）で、中に破線の板があるときは戸袋なので消す。直した数を返す
 */
export function fitClearWidth(walls: Wall[], openings: Opening[], segs: readonly Seg[], marks: PassMark[], runs = leafRuns(segs, marks)): number {
  let n = 0;
  const frame = (w: Wall) => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    return { L, u, along: (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, off: (p: Vec2) => (p.y - w.a.y) * u.x - (p.x - w.a.x) * u.y };
  };
  for (const r of runs) {
    const [a, b] = span(r);
    for (const w of walls) {
      const { L, u, along, off } = frame(w);
      if (Math.abs(r.h ? u.y : u.x) > 0.02 || Math.abs(off(a)) > w.thickness / 2 + 150) continue;
      const [t0, t1] = [along(a), along(b)].sort((p, q) => p - q);
      if (t0 < -60 || t1 > L + 60) continue;
      const mine = openings.filter((o) => o.wallId === w.id && Math.min(o.t1, t1) - Math.max(o.t0, t0) > 100);
      const doors = mine.filter((o) => o.kind === 'sliding' || (o.kind === 'open' && o.t1 - o.t0 <= (t1 - t0) * 1.2));
      if (!doors.some((o) => o.kind === 'sliding') || doors.length !== mine.length) continue;
      const keep = doors.sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0))[0];
      const c0 = Math.max(0, t0);
      const c1 = Math.min(L, t1);
      if (doors.length === 1 && Math.abs(keep.t0 - c0) < 120 && Math.abs(keep.t1 - c1) < 120) continue;
      Object.assign(keep, { kind: 'sliding', t0: c0, t1: c1, confidence: Math.max(keep.confidence ?? 0, 0.85) });
      for (const o of doors) if (o !== keep) openings.splice(openings.indexOf(o), 1);
      n++;
      break;
    }
  }
  const marked = (w: Wall, o: Opening) => marksCrossing(marks, w.a, w.b, o.t0, o.t1, 0) > 0;
  for (const o of [...openings]) {
    if (o.kind !== 'sliding' || !marks.length) continue;
    const w = walls.find((x) => x.id === o.wallId);
    if (!w || marked(w, o)) continue;
    const { along, off } = frame(w);
    const beside = openings.some((q) => q !== o && q.wallId === w.id && q.kind === 'sliding' && marked(w, q) && Math.max(q.t0 - o.t1, o.t0 - q.t1) <= 150);
    if (!beside) continue;
    // 破線の板: 短い線（300mm まで）が同じ通りに 4 本以上並ぶか、破線の指定のある線
    const row = new Map<number, number>();
    for (const s of segs) {
      const [p, q] = [along(s.a), along(s.b)];
      if (s.source !== 'stroke' || Math.abs(off(s.a) - off(s.b)) > 2 || Math.abs(off(s.a)) > w.thickness / 2 + 30 || Math.min(p, q) < o.t0 - 20 || Math.max(p, q) > o.t1 + 20) continue;
      const len = Math.abs(p - q);
      if (!s.dashed && (len < 15 || len > 300)) continue;
      const k = Math.round(off(s.a) / 6);
      row.set(k, (row.get(k) ?? 0) + (s.dashed && len > 300 ? 4 : 1));
    }
    if (![...row.values()].some((c) => c >= 4)) continue;
    openings.splice(openings.indexOf(o), 1);
    n++;
  }
  return n;
}

interface W {
  a: Vec2;
  b: Vec2;
  d: number;
  openings: DetectedOpening[];
}

/** 戸袋の薄い板: 並びの端から続く実線（400〜1,500mm）の先の端 */
function pocketEnd(r: LeafRun, t: number, dir: 1 | -1, segs: readonly Seg[]): number | null {
  let far: number | null = null;
  for (const s of segs) {
    if (s.source !== 'stroke' || s.dashed) continue;
    const [ta, tb, oa, ob] = r.h ? [s.a.x, s.b.x, s.a.y, s.b.y] : [s.a.y, s.b.y, s.a.x, s.b.x];
    if (Math.abs(oa - ob) > 2 || Math.abs(oa - r.o) > 110) continue;
    const near = dir > 0 ? Math.min(ta, tb) : Math.max(ta, tb);
    const end = dir > 0 ? Math.max(ta, tb) : Math.min(ta, tb);
    const L = Math.abs(ta - tb);
    if (Math.abs(near - t) > 120 || L < 400 || L > 1500) continue;
    if (far == null || (end - far) * dir > 0) far = end;
  }
  return far;
}

/** 引戸の付いた壁が、戸袋の手前で止まっている所: 戸袋の先の、直交する壁まで延ばす。延ばした数を返す */
export function extendOverPockets(runs: LeafRun[], walls: (W & { u: Vec2; n: Vec2; t0: number; t1: number; o: number })[], segs: readonly Seg[]): number {
  let n = 0;
  for (const r of runs) {
    for (const w of walls) {
      if ((Math.abs(w.u.x) > 0.99) !== r.h || Math.abs((r.h ? w.a.y : w.a.x) - r.o) > w.d / 2 + 60) continue;
      const pos = (p: Vec2) => (r.h ? p.x : p.y);
      const [lo, hi] = pos(w.a) <= pos(w.b) ? (['a', 'b'] as const) : (['b', 'a'] as const);
      if (pos(w[lo]) > r.t0 + 200 || pos(w[hi]) < r.t1 - 200) continue;
      for (const [key, dir, t] of [[lo, -1, r.t0], [hi, 1, r.t1]] as const) {
        const e = pos(w[key]);
        const cross = (q: number) => walls.find((k) => k !== w && Math.abs(k.u.x * w.u.x + k.u.y * w.u.y) < 0.05 && Math.abs((r.h ? k.a.x : k.a.y) - q) <= k.d / 2 + 60 && Math.min(r.h ? k.a.y : k.a.x, r.h ? k.b.y : k.b.x) <= r.o + 60 && Math.max(r.h ? k.a.y : k.a.x, r.h ? k.b.y : k.b.x) >= r.o - 60);
        if (cross(e)) continue;
        const far = pocketEnd(r, t, dir, segs);
        const hit = far != null && (far - e) * dir > 300 ? cross(far) : undefined;
        if (!hit) continue;
        const q = r.h ? hit.a.x : hit.a.y;
        w[key] = r.h ? { x: q, y: w[key].y } : { x: w[key].x, y: q };
        const s = w[key].x * w.u.x + w[key].y * w.u.y;
        if (key === 'a') w.t0 = s;
        else w.t1 = s;
        n++;
      }
    }
  }
  return n;
}

/** 壁が無く、引戸の板だけで仕切っている所。両端は、直交する壁か、直交する板の並びまで伸ばす */
export function partitionRuns(runs: LeafRun[], walls: readonly W[], segs: readonly Seg[]): { a: Vec2; b: Vec2; t0: number; t1: number }[] {
  const ax = walls.map((w) => {
    const h = Math.abs(w.b.x - w.a.x) > Math.abs(w.b.y - w.a.y);
    return { h, d: w.d, o: h ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2, t0: h ? Math.min(w.a.x, w.b.x) : Math.min(w.a.y, w.b.y), t1: h ? Math.max(w.a.x, w.b.x) : Math.max(w.a.y, w.b.y) };
  });
  const bare = runs.filter((r) => !ax.some((w) => w.h === r.h && Math.abs(w.o - r.o) <= w.d / 2 + 190 && Math.min(w.t1, r.t1) - Math.max(w.t0, r.t0) > (r.t1 - r.t0) * 0.25));
  const cross = [...ax, ...bare.map((r) => ({ h: r.h, d: 60, o: r.o, t0: r.t0, t1: r.t1 }))];
  const out: { a: Vec2; b: Vec2; t0: number; t1: number }[] = [];
  for (const r of bare) {
    const pocket = (t: number, dir: 1 | -1) => pocketEnd(r, t, dir, segs);
    const reach = (t: number, dir: 1 | -1): number | null => touch(t, dir) ?? ((q) => (q == null ? null : touch(q, dir)))(pocket(t, dir));
    const touch = (t: number, dir: 1 | -1): number | null =>
      cross
        .filter((w) => w.h !== r.h && w.t0 <= r.o + 200 && w.t1 >= r.o - 200 && (w.o - t) * dir >= -w.d / 2 - 60 && (w.o - t) * dir <= w.d / 2 + 260)
        .sort((p, q) => Math.abs(p.o - t) - Math.abs(q.o - t))[0]?.o ??
      // 同じ通りに続く壁の端
      ax.filter((w) => w.h === r.h && Math.abs(w.o - r.o) <= w.d / 2 + 60).map((w) => (dir > 0 ? w.t0 : w.t1)).filter((q) => (q - t) * dir >= -60 && (q - t) * dir <= 300)[0] ??
      null;
    const e0 = reach(r.t0, -1);
    const e1 = reach(r.t1, 1);
    (globalThis as { __slideTrace?: string[] }).__slideTrace?.push(`板だけの境 ${r.h ? 'h' : 'v'} o${Math.round(r.o)} ${Math.round(r.t0)}-${Math.round(r.t1)} n${r.n} 端 ${e0 == null ? '×' : Math.round(e0)}/${e1 == null ? '×' : Math.round(e1)}`);
    if (e0 == null || e1 == null) continue;
    const at = (t: number): Vec2 => (r.h ? { x: t, y: r.o } : { x: r.o, y: t });
    const [p, q] = [Math.min(e0, r.t0), Math.max(e1, r.t1)];
    out.push({ a: at(p), b: at(q), t0: r.t0 - p, t1: r.t1 - p });
  }
  return out;
}

/** 「建具なしの開口」と読んだ境の中に、引戸の板の並びがある所: 板の分だけ引戸にし、残り（350mm 以上）は開口のまま残す */
export function runsInOpens(walls: Wall[], openings: Opening[], runs: LeafRun[]): number {
  let n = 0;
  for (const r of runs) {
    const [a, b] = span(r);
    for (const w of walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const along = (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
      const off = (a.y - w.a.y) * u.x - (a.x - w.a.x) * u.y;
      if (Math.abs(r.h ? u.y : u.x) > 0.02 || Math.abs(off) > w.thickness / 2 + 60) continue;
      const [t0, t1] = [along(a), along(b)].sort((p, q) => p - q);
      const mine = openings.filter((o) => o.wallId === w.id && Math.min(o.t1, t1) - Math.max(o.t0, t0) > 60);
      const o = mine[0];
      if (mine.length !== 1 || o.kind !== 'open' || t0 < o.t0 - 150 || t1 > o.t1 + 150) continue;
      const [s0, s1] = [Math.max(o.t0, t0), Math.min(o.t1, t1)];
      const rest = ([[o.t0, s0], [s1, o.t1]] as const).filter(([p, q]) => q - p >= 350);
      rest.forEach(([p, q], i) => openings.push({ ...o, id: `${o.id}r${i}`, t0: p, t1: q }));
      Object.assign(o, { kind: 'sliding', t0: s0, t1: s1, height: 2000, sill: 0, confidence: 0.8 });
      n++;
      break;
    }
  }
  return n;
}
