/**
 * 平面図に描かれた、外の縦格子・ルーバーの読み取り。
 *
 * 縦格子は、同じ大きさの小さな四角（桟の断面）が、等しい間隔で一列に並ぶ形で描かれる。位置・桟の大きさ・ピッチが
 * 全部そこから読めるものだけを採り、「ルーバー」の文字だけで桟の描かれていない所は立てない。
 *
 * - 桟: 4 辺がそろった四角。幅 25〜220mm・奥行 25〜220mm
 * - 並び: 6 本以上・等ピッチ・桟どうしの隙間 20mm 以上（ピッチは桟の幅の 4 倍まで）
 * - 場所: 建物の外（外形の内側の物は、室内の格子・手すりとして別に読む）
 *
 * 高さは平面図に無い。立面図に同じ範囲の格子が描かれていればその高さ、無ければ 3D の標準の高さで立てて「要確認」に出す。
 * globalThis.__NO_EXT_LATTICE = true で読まない（元の動き）。
 */
import type { ExteriorLattice, Floor, PlanSide, Vec2 } from '../core/types';
import { bboxOf, distPointSegment, pointInPolygon } from '../core/geometry';
import type { Seg } from './walls';

const MIN_SLAT = 25;
const MAX_SLAT = 220;
const MIN_COUNT = 6;
/** 外形からこの距離まで (mm) */
const REACH = 6000;

interface Box {
  /** 中心 */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 4 辺のそろった小さな四角（縦横の線だけ） */
export function smallBoxes(segs: { a: Vec2; b: Vec2 }[]): Box[] {
  const near = (a: number, b: number) => Math.abs(a - b) <= 6;
  const vs = new Map<string, { x: number; y0: number; y1: number }[]>();
  const CELL = 50;
  const hs: { y: number; x0: number; x1: number }[] = [];
  for (const s of segs) {
    const dx = Math.abs(s.a.x - s.b.x);
    const dy = Math.abs(s.a.y - s.b.y);
    if (dy <= 3 && dx >= MIN_SLAT && dx <= MAX_SLAT) hs.push({ y: (s.a.y + s.b.y) / 2, x0: Math.min(s.a.x, s.b.x), x1: Math.max(s.a.x, s.b.x) });
    else if (dx <= 3 && dy >= MIN_SLAT && dy <= MAX_SLAT) {
      const v = { x: (s.a.x + s.b.x) / 2, y0: Math.min(s.a.y, s.b.y), y1: Math.max(s.a.y, s.b.y) };
      const k = `${Math.floor(v.x / CELL)},${Math.floor(v.y0 / CELL)}`;
      const list = vs.get(k);
      if (list) list.push(v);
      else vs.set(k, [v]);
    }
  }
  const verticals = (x: number, y0: number) => {
    const out: { x: number; y0: number; y1: number }[] = [];
    const cx = Math.floor(x / CELL);
    const cy = Math.floor(y0 / CELL);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const v of vs.get(`${cx + i},${cy + j}`) ?? []) if (near(v.x, x) && near(v.y0, y0)) out.push(v);
    return out;
  };
  const out: Box[] = [];
  const seen = new Set<string>();
  for (const t of hs) {
    // 上の辺 t の両端から下がる縦の辺が 2 本そろい、下の辺があるか
    const right = verticals(t.x1, t.y);
    for (const l of verticals(t.x0, t.y)) {
      if (!right.some((r) => near(r.y1, l.y1))) continue;
      if (!hs.some((b) => near(b.y, l.y1) && near(b.x0, t.x0) && near(b.x1, t.x1))) continue;
      const box = { x: (t.x0 + t.x1) / 2, y: (t.y + l.y1) / 2, w: t.x1 - t.x0, h: l.y1 - t.y };
      const key = `${Math.round(box.x / 8)},${Math.round(box.y / 8)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(box);
    }
  }
  return out;
}

/** 等しい間隔で一列に並ぶ、同じ大きさの四角 */
export function slatRows(boxes: Box[]): { boxes: Box[]; along: 'x' | 'y'; pitch: number }[] {
  const out: { boxes: Box[]; along: 'x' | 'y'; pitch: number }[] = [];
  const used = new Set<Box>();
  for (const along of ['x', 'y'] as const) {
    const u = (b: Box) => (along === 'x' ? b.x : b.y);
    const v = (b: Box) => (along === 'x' ? b.y : b.x);
    const size = (b: Box) => (along === 'x' ? b.w : b.h);
    const deep = (b: Box) => (along === 'x' ? b.h : b.w);
    const sorted = [...boxes].sort((p, q) => u(p) - u(q));
    for (const first of sorted) {
      if (used.has(first)) continue;
      const row = [first];
      let pitch = 0;
      const same = (b: Box) => !used.has(b) && Math.abs(v(b) - v(first)) <= 12 && Math.abs(size(b) - size(first)) <= 12 && Math.abs(deep(b) - deep(first)) <= 12;
      for (const b of sorted) {
        const last = row[row.length - 1];
        const d = u(b) - u(last);
        if (d <= 5 || !same(b)) continue;
        if (!pitch) {
          if (d < size(first) + 20 || d > size(first) * 4) break;
          pitch = d;
        } else if (Math.abs(d - pitch) > Math.max(6, pitch * 0.06)) break;
        row.push(b);
      }
      if (row.length < MIN_COUNT) continue;
      row.forEach((b) => used.add(b));
      out.push({ boxes: row, along, pitch: (u(row[row.length - 1]) - u(row[0])) / (row.length - 1) });
    }
  }
  return out;
}

export function readExteriorLattices(floor: Floor, segs: Seg[], shift: Vec2 = { x: 0, y: 0 }, bounds: Partial<Record<PlanSide, number>> = {}): ExteriorLattice[] {
  if ((globalThis as { __NO_EXT_LATTICE?: boolean }).__NO_EXT_LATTICE || !floor.outline.length) return [];
  const bb = bboxOf(floor.outline.flat());
  const lim = {
    l: Math.max(bb.minX - REACH, bounds.left != null ? bounds.left - 250 : -Infinity),
    r: Math.min(bb.maxX + REACH, bounds.right != null ? bounds.right + 250 : Infinity),
    t: Math.max(bb.minY - REACH, bounds.top != null ? bounds.top - 250 : -Infinity),
    b: Math.min(bb.maxY + REACH, bounds.bottom != null ? bounds.bottom + 250 : Infinity),
  };
  const moved = segs
    .filter((s) => !s.dashed)
    .map((s) => ({ a: { x: s.a.x + shift.x, y: s.a.y + shift.y }, b: { x: s.b.x + shift.x, y: s.b.y + shift.y } }))
    .filter((s) => s.a.x > lim.l && s.a.x < lim.r && s.a.y > lim.t && s.a.y < lim.b);
  const edgeGap = (p: Vec2) => {
    let d = Infinity;
    for (const l of floor.outline) for (let i = 0; i < l.length; i++) d = Math.min(d, distPointSegment(p, l[i], l[(i + 1) % l.length]));
    return d;
  };
  const out: ExteriorLattice[] = [];
  for (const row of slatRows(smallBoxes(moved))) {
    const [p, q] = [row.boxes[0], row.boxes[row.boxes.length - 1]];
    // 建物の中の列は対象外（外形の線の上 = 外壁と並びの格子は外）
    const room = row.boxes.filter((b) => floor.outline.some((l) => pointInPolygon(b, l)) && edgeGap(b) > 200).length;
    if (room > row.boxes.length * 0.2) continue;
    const mean = (f: (b: Box) => number) => row.boxes.reduce((s, b) => s + f(b), 0) / row.boxes.length;
    const alongX = row.along === 'x';
    out.push({
      a: { x: Math.round(p.x), y: Math.round(p.y) },
      b: { x: Math.round(q.x), y: Math.round(q.y) },
      count: row.boxes.length,
      slat: Math.round(mean((b) => (alongX ? b.w : b.h))),
      depth: Math.round(mean((b) => (alongX ? b.h : b.w))),
    });
  }
  return out;
}

/**
 * 縦格子の並びと同じ線の上に立っている外壁を、格子の範囲だけ外す。
 *
 * ポーチや外の囲いの辺が壁と一直線に描かれていると、桟の並びまで 1 本の外壁として読まれ、3D で格子が壁の中に隠れていた。
 * 桟が描かれている範囲は壁ではない。外した範囲の格子には、その壁の高さ（wall）を付け、壁と同じ高さまで立てる。
 * 窓・戸が乗っている範囲の壁は外さない（どちらが正しいか決まらない）。
 */
export function openWallsAtLattices(floor: Floor, lattices: ExteriorLattice[]): number {
  let n = 0;
  for (const l of lattices) {
    const len = Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
    if (len < 1) continue;
    for (const w of [...floor.walls]) {
      if (!w.exterior || w.arc) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) continue;
      const d = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const t = (p: Vec2) => (p.x - w.a.x) * d.x + (p.y - w.a.y) * d.y;
      const side = (p: Vec2) => Math.abs((p.x - w.a.x) * d.y - (p.y - w.a.y) * d.x);
      if (side(l.a) > w.thickness / 2 || side(l.b) > w.thickness / 2) continue;
      const t0 = Math.max(0, Math.min(t(l.a), t(l.b)) - l.slat / 2);
      const t1 = Math.min(L, Math.max(t(l.a), t(l.b)) + l.slat / 2);
      if (t1 - t0 < len * 0.6) continue;
      const on = floor.openings.filter((o) => o.wallId === w.id);
      if (on.some((o) => o.t1 > t0 + 1 && o.t0 < t1 - 1)) continue;
      const pt = (u: number): Vec2 => ({ x: Math.round((w.a.x + d.x * u) * 10) / 10, y: Math.round((w.a.y + d.y * u) * 10) / 10 });
      const parapets = (from: number, to: number) => {
        const p = (w.parapets ?? []).map((q) => ({ ...q, t0: Math.max(0, q.t0 - from), t1: Math.min(to, q.t1) - from })).filter((q) => q.t1 - q.t0 > 1);
        return p.length ? { parapets: p } : { parapets: undefined };
      };
      const parts: Floor['walls'] = [];
      // 直交する壁の厚みに隠れるだけの切れ端は残さない
      if (t0 > w.thickness * 1.5) parts.push({ ...w, b: pt(t0), joinedB: false, ...parapets(0, t0) });
      if (L - t1 > w.thickness * 1.5) parts.push({ ...w, id: parts.length ? `${w.id}-l` : w.id, a: pt(t1), joinedA: false, ...parapets(t1, L) });
      for (const o of on)
        if (o.t0 >= t1 - 1) {
          o.wallId = parts[parts.length - 1].id;
          o.t0 -= t1;
          o.t1 -= t1;
        }
      floor.walls.splice(floor.walls.indexOf(w), 1, ...parts);
      l.wall = Math.round(floor.elevation + (w.topMm ?? floor.height));
      n++;
    }
  }
  return n;
}
