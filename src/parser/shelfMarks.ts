/**
 * 棚の注記（可動棚5段・木板3段・固定棚・飾り棚・枕棚H1800・HP）と、そのそばの線から、棚の位置と大きさを読む。
 *
 * 平面詳細図の描き方（御社の実施図面 15 件で共通）:
 *   可動棚・木板の棚 … 棚の範囲に、板の長手に平行な細い線を等間隔（40〜110mm）で引く。注記は棚の中か、引出線の先が棚の中
 *   枕棚＋ハンガーパイプ … 破線（実線の図面もある）の四角に対角線（1 本か ×）。パイプは四角の中の二重の破線。注記は四角の中か、すぐ脇
 *   固定棚・可動棚（簡単な描き方）… 四角に対角線 1 本／線 1 本で棚の前面だけ
 * 注記と、対応する線の形の両方があるときだけ棚にする（注記だけ・線だけでは置かない）。高さは注記にあるもの（枕棚 H1800）だけを使う。
 *
 * globalThis.__NO_SHELF_MARKS = true で読まない（元の動き）。
 */
import { distPointSegment, pointInPolygon } from '../core/geometry';
import { OUTDOOR_TYPES, type FurnitureItem, type FurnitureKind, type Room, type Vec2 } from '../core/types';

export interface MarkText {
  str: string;
  x: number;
  y: number;
  size: number;
  angle?: number;
}
type Seg = { a: Vec2; b: Vec2 };
/** 軸に平行な線。o = 'h' なら y = c、x が lo〜hi */
interface Line {
  o: 'h' | 'v';
  c: number;
  lo: number;
  hi: number;
}
export interface ShelfBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  how: 'hatch' | 'diag' | 'front';
  /** 板の長手の向き（hatch・front は線の向き。diag は長い辺） */
  o: 'h' | 'v';
}
export type ShelfLabel = { kind: 'shelf' | 'fixed' | 'pillow' | 'pipe'; tiers?: number; h?: number; pipe?: boolean; depth?: number };

const nfkc = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');

/** 「D300」「D=600」= 奥行 */
const depthOf = (str: string): number | undefined => {
  const m = /(?:^|[^A-Z0-9])D=?(\d{3})(?!\d)/i.exec(nfkc(str));
  return m && Number(m[1]) >= 100 && Number(m[1]) <= 900 ? Number(m[1]) : undefined;
};

/** 棚の注記か。室名・家具の商品名・別の図への案内は null */
export function parseShelfLabel(str: string): ShelfLabel | null {
  const s = nfkc(str);
  if (/商品|棚柱|棚復活|棚方式|方式棚|タオル棚|神棚|本棚あり|※|吊り?棚|背面レール|D×|なし/.test(s)) return null;
  const n = /(\d{1,2})(?:段|枚)/.exec(s) ?? /^(?:可|固)(\d)$/.exec(s);
  const tiers = n && Number(n[1]) >= 1 && Number(n[1]) <= 12 ? { tiers: Number(n[1]) } : {};
  if (/枕棚/.test(s) && !/枕棚下/.test(s)) {
    const h = /H=?(\d{4})/i.exec(s);
    const v = h ? Number(h[1]) : NaN;
    return { kind: 'pillow', ...(/パイプ|HP/i.test(s) ? { pipe: true } : {}), ...(v >= 1200 && v <= 2400 ? { h: v } : {}) };
  }
  // 「HP H枕棚下」だけ。枕棚を言わないパイプ（「HP：施主支給品」「ハンガーパイプ」）は、棚板があるか分からないので読まない
  if (/枕棚下/.test(s)) return { kind: 'pipe', pipe: true };
  if (/可動(?:本)?棚|^可\d$/.test(s)) return { kind: 'shelf', ...tiers, ...(/\+HP/.test(s) ? { pipe: true } : {}) };
  if (/^(?:木板|棚板)\d{1,2}段/.test(s) || /^本棚\d{0,2}段?$/.test(s)) return { kind: 'shelf', ...tiers };
  if (/固定棚|飾り?棚|^固\d$/.test(s)) return { kind: 'fixed', ...tiers };
  return null;
}

/** 破線の切れ端・重なった線を、ひと続きの線にまとめる（切れ目は 130mm まで） */
export function mergeAxisLines(segs: Seg[]): Line[] {
  const by = new Map<string, Line[]>();
  for (const s of segs) {
    const dx = Math.abs(s.a.x - s.b.x);
    const dy = Math.abs(s.a.y - s.b.y);
    if (dx < 4 && dy < 4) continue;
    const o = dy <= Math.min(2, dx * 0.1 + 0.3) ? 'h' : dx <= Math.min(2, dy * 0.1 + 0.3) ? 'v' : null;
    if (!o) continue;
    const c = o === 'h' ? (s.a.y + s.b.y) / 2 : (s.a.x + s.b.x) / 2;
    const [p, q] = o === 'h' ? [s.a.x, s.b.x] : [s.a.y, s.b.y];
    const key = `${o}${Math.round(c / 4)}`;
    const l = { o, c, lo: Math.min(p, q), hi: Math.max(p, q) } as Line;
    const list = by.get(key);
    if (list) list.push(l);
    else by.set(key, [l]);
  }
  const out: Line[] = [];
  for (const list of by.values()) {
    list.sort((p, q) => p.lo - q.lo);
    let cur: Line | null = null;
    for (const l of list) {
      if (cur && l.lo - cur.hi <= 130) cur.hi = Math.max(cur.hi, l.hi);
      else out.push((cur = { ...l }));
    }
  }
  return out;
}

/**
 * 斜めの線（対角線）。破線・点線・一点鎖線の切れ端（短い切れ端は座標の丸めで向きが数度ずれる）は、
 * まっすぐ並ぶ隣の切れ端を順につないで、両端を結ぶ線にする
 */
export function mergeDiagonals(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  const isAxis = (dx: number, dy: number) => Math.min(Math.abs(dx), Math.abs(dy)) < Math.max(Math.abs(dx), Math.abs(dy)) * 0.05;
  const CELL = 110;
  const lenOf = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
  const ps = segs
    .filter((s) => {
      const L = lenOf(s);
      return L >= 4 && !(L > 40 && isAxis(s.b.x - s.a.x, s.b.y - s.a.y));
    })
    .sort((p, q) => lenOf(q) - lenOf(p));
  const grid = new Map<string, number[]>();
  ps.forEach((s, i) => {
    for (const e of [s.a, s.b]) {
      const key = `${Math.floor(e.x / CELL)},${Math.floor(e.y / CELL)}`;
      const list = grid.get(key);
      if (list) list.push(i);
      else grid.set(key, [i]);
    }
  });
  const used = new Uint8Array(ps.length);
  const around = (p: Vec2) => {
    const [cx, cy] = [Math.floor(p.x / CELL), Math.floor(p.y / CELL)];
    const r: number[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) r.push(...(grid.get(`${cx + i},${cy + j}`) ?? []));
    return r;
  };
  /** 端 e から向き u の先にある、同じ直線の上のいちばん近い切れ端。u が無ければ（最初の 2 片目）どの向きでも */
  const nextOf = (start: Vec2, e: Vec2, skip: number, tol: number) => {
    const L = Math.hypot(e.x - start.x, e.y - start.y);
    let best: { i: number; far: Vec2; d: number } | null = null;
    for (const i of around(e)) {
      if (used[i] || i === skip) continue;
      const s = ps[i];
      const near = Math.hypot(s.a.x - e.x, s.a.y - e.y) < Math.hypot(s.b.x - e.x, s.b.y - e.y) ? s.a : s.b;
      const far = near === s.a ? s.b : s.a;
      const d = Math.hypot(near.x - e.x, near.y - e.y);
      if (d > 110) continue;
      const D = Math.hypot(far.x - start.x, far.y - start.y);
      if (D < L + 4) continue;
      const u = { x: (far.x - start.x) / D, y: (far.y - start.y) / D };
      const off = (p: Vec2) => Math.abs(-(p.x - start.x) * u.y + (p.y - start.y) * u.x);
      const bent = Math.max(off(e), off(near));
      if (bent > tol) continue;
      // 切れ端そのものの向きも、つないだ線と大きく違わない（丸めで傾くぶんだけ許す）
      const l = lenOf(s);
      if (Math.abs(-(far.x - near.x) * u.y + (far.y - near.y) * u.x) > Math.max(2.4, l * 0.08)) continue;
      // 近さとまっすぐさの両方で選ぶ（交わるほかの破線へ乗り移らない）
      const cost = d + bent * 25;
      if (!best || cost < best.d) best = { i, far, d: cost };
    }
    return best;
  };
  for (let k = 0; k < ps.length; k++) {
    if (used[k]) continue;
    let [a, b] = [ps[k].a, ps[k].b];
    const mine = [k];
    used[k] = 1;
    for (let q = nextOf(a, b, k, 2.5); q; q = nextOf(a, b, k, 4)) {
      b = q.far;
      used[q.i] = 1;
      mine.push(q.i);
    }
    for (let q = nextOf(b, a, k, mine.length > 2 ? 4 : 2.5); q; q = nextOf(b, a, k, 4)) {
      a = q.far;
      used[q.i] = 1;
      mine.push(q.i);
    }
    if (Math.hypot(b.x - a.x, b.y - a.y) >= 250 && !isAxis(b.x - a.x, b.y - a.y)) out.push({ a, b });
    else for (const i of mine.slice(1)) used[i] = 0;
  }
  // ほかの線（点検口の枠など）と交わる所で切れた 2 本を、同じ直線の上なら 1 本に（すき間 400mm まで）
  for (let again = true; again; ) {
    again = false;
    outer: for (let i = 0; i < out.length; i++)
      for (let k = i + 1; k < out.length; k++) {
        const pts = [out[i].a, out[i].b, out[k].a, out[k].b];
        let far: Seg = out[i];
        for (const p of pts) for (const q of pts) if (Math.hypot(p.x - q.x, p.y - q.y) > lenOf(far)) far = { a: p, b: q };
        const D = lenOf(far);
        if (D <= Math.max(lenOf(out[i]), lenOf(out[k])) + 1 || D > lenOf(out[i]) + lenOf(out[k]) + 400) continue;
        const u = { x: (far.b.x - far.a.x) / D, y: (far.b.y - far.a.y) / D };
        if (pts.some((p) => Math.abs(-(p.x - far.a.x) * u.y + (p.y - far.a.y) * u.x) > 8)) continue;
        out.splice(k, 1);
        out[i] = far;
        again = true;
        break outer;
      }
  }
  return out;
}

const spanOf = (b: { minX: number; minY: number; maxX: number; maxY: number }, o: 'h' | 'v') => (o === 'h' ? [b.minX, b.maxX, b.minY, b.maxY] : [b.minY, b.maxY, b.minX, b.maxX]);

/** 等間隔の平行線の束（板の長手の線）→ 棚の範囲 */
export function hatchBoxes(lines: Line[]): ShelfBox[] {
  const out: ShelfBox[] = [];
  for (const o of ['h', 'v'] as const) {
    const ls = lines.filter((l) => l.o === o && l.hi - l.lo >= 180 && l.hi - l.lo <= 5000).sort((a, b) => a.c - b.c);
    const used = new Set<Line>();
    for (const s of ls) {
      if (used.has(s)) continue;
      const run = [s];
      let pitch = 0;
      for (const l of ls) {
        const last = run[run.length - 1];
        const d = l.c - last.c;
        if (d < 25 || Math.abs(l.lo - s.lo) > 12 || Math.abs(l.hi - s.hi) > 12) continue;
        if (d > 125) break;
        // 2 本目からは同じ間隔（端の 1 本だけは半端でよい）
        if (pitch && Math.abs(d - pitch) > pitch * 0.2) {
          if (d < pitch) run.push(l);
          break;
        }
        pitch = pitch || d;
        run.push(l);
      }
      if (run.length < 3) continue;
      for (const l of run) used.add(l);
      const [lo, hi] = [s.lo, s.hi];
      let [c0, c1] = [run[0].c, run[run.length - 1].c];
      // 端の線が無く、壁の面・前面の線（範囲の 8 割以上を渡る線）が 1 間隔以内にあれば、そこまで
      const edge = (from: number, sg: number) => {
        const q = lines
          .filter((l) => l.o === o && !run.includes(l) && Math.min(l.hi, hi) - Math.max(l.lo, lo) >= (hi - lo) * 0.8 && (l.c - from) * sg > 3 && (l.c - from) * sg <= pitch * 1.25)
          .sort((a, b) => (a.c - b.c) * sg)[0];
        return q ? q.c : from;
      };
      c0 = edge(c0, -1);
      c1 = edge(c1, 1);
      if (c1 - c0 < 90 || c1 - c0 > 1300) continue;
      out.push(o === 'h' ? { minX: lo, maxX: hi, minY: c0, maxY: c1, how: 'hatch', o } : { minX: c0, maxX: c1, minY: lo, maxY: hi, how: 'hatch', o });
    }
  }
  return out;
}

/**
 * 対角線（1 本か ×）の引かれた四角。四辺のうち 3 辺以上に線（壁の面・破線）がある。
 * 破線の対角線は、端の切れ端が角まで届かないことがある（× の交点・ほかの線との重なり）ので、辺は 160mm 外の線まで広げて合わせる
 */
export function diagonalBoxes(lines: Line[], diags: Seg[]): ShelfBox[] {
  const out: ShelfBox[] = [];
  type B = { minX: number; minY: number; maxX: number; maxY: number };
  const bb = (d: Seg): B => ({ minX: Math.min(d.a.x, d.b.x), maxX: Math.max(d.a.x, d.b.x), minY: Math.min(d.a.y, d.b.y), maxY: Math.max(d.a.y, d.b.y) });
  const all = diags.map((d) => ({ b: bb(d), up: (d.b.x - d.a.x) * (d.b.y - d.a.y) > 0 }));
  const cands: B[] = [];
  for (const [i, p] of all.entries()) {
    const w = p.b.maxX - p.b.minX;
    const h = p.b.maxY - p.b.minY;
    if (Math.min(w, h) < 90 || Math.min(w, h) > 950 || Math.max(w, h) > 5000) continue;
    for (const q of all.slice(i + 1)) {
      if (q.up === p.up) continue;
      const near = (a: number, b: number) => Math.abs(a - b) <= 170;
      if (near(p.b.minX, q.b.minX) && near(p.b.maxX, q.b.maxX) && near(p.b.minY, q.b.minY) && near(p.b.maxY, q.b.maxY)) cands.push({ minX: Math.min(p.b.minX, q.b.minX), maxX: Math.max(p.b.maxX, q.b.maxX), minY: Math.min(p.b.minY, q.b.minY), maxY: Math.max(p.b.maxY, q.b.maxY) });
    }
    cands.push(p.b);
  }
  for (const c of cands) {
    const [w0, h0] = [c.maxX - c.minX, c.maxY - c.minY];
    const side = (o: 'h' | 'v', at: number, sg: number) => {
      const [lo, hi] = spanOf(c, o);
      return lines
        .filter((l) => l.o === o && (l.c - at) * sg >= -45 && (l.c - at) * sg <= 160 && Math.min(l.hi, hi) - Math.max(l.lo, lo) >= (hi - lo) * 0.75)
        .sort((p, q) => Math.abs(p.c - at) - Math.abs(q.c - at))[0]?.c;
    };
    const s = [side('h', c.minY, -1), side('h', c.maxY, 1), side('v', c.minX, -1), side('v', c.maxX, 1)];
    if (s.filter((v) => v != null).length < 3) continue;
    const b = { minY: s[0] ?? c.minY, maxY: s[1] ?? c.maxY, minX: s[2] ?? c.minX, maxX: s[3] ?? c.maxX };
    const [w, h] = [b.maxX - b.minX, b.maxY - b.minY];
    // 四辺とも線があれば、短い辺は大きめに広げてよい（奥行 390 の浅い対角線は、つないだ端が少しずれるだけで大きく違う）
    const grow = s.every((v) => v != null) ? 1.75 : 1.35;
    if (Math.min(w, h) < 120 || Math.min(w, h) > 950 || w > w0 * (w < h ? grow : 1.35) || h > h0 * (h <= w ? grow : 1.35)) continue;
    if (out.some((q) => Math.abs(q.minX - b.minX) < 60 && Math.abs(q.maxX - b.maxX) < 60 && Math.abs(q.minY - b.minY) < 60 && Math.abs(q.maxY - b.maxY) < 60)) continue;
    out.push({ ...b, how: 'diag', o: w >= h ? 'h' : 'v' });
  }
  return out;
}

/**
 * 注記の引出線の先。文字の枠のすぐそば（文字の高さの 1.3 倍以内）から始まる線を、つながる端をたどって 3 本まで進む。
 * 先が文字から 300mm 以上離れているものだけ返す
 */
/** 注記の続きの行（すぐ下に同じ書き出し・同じ中心で並ぶ文字。「木板 t20」「D300」など 4 行まで。次の棚の注記で止める） */
export function noteBlock(t: MarkText, texts: MarkText[]): MarkText[] {
  const turned = Math.abs(Math.sin(t.angle ?? 0)) > 0.7;
  const sg = turned ? (Math.sin(t.angle ?? 0) < 0 ? 1 : -1) : Math.cos(t.angle ?? 0) < -0.7 ? -1 : 1;
  const uv = (q: MarkText) => (turned ? { u: -q.y * sg, v: q.x * sg } : { u: q.x * sg, v: q.y * sg });
  const half = (q: MarkText) => (nfkc(q.str).length * q.size * 0.62) / 2;
  const out = [t];
  for (let k = 0; k < 4; k++) {
    const last = out[out.length - 1];
    const [p, b] = [uv(last), half(last)];
    const next = texts.find((q) => {
      if (out.includes(q) || Math.abs(q.size - t.size) > t.size * 0.35 || Math.abs(Math.sin((q.angle ?? 0) - (t.angle ?? 0))) > 0.2) return false;
      const r = uv(q);
      return r.v - p.v > t.size * 0.7 && r.v - p.v < t.size * 2 && (Math.abs(r.u - p.u) < t.size || Math.abs(r.u - half(q) - (p.u - b)) < t.size * 1.2);
    });
    if (!next || parseShelfLabel(next.str) || /CH|FL±|帖|㎡/.test(nfkc(next.str))) break;
    out.push(next);
  }
  return out;
}

export function leaderTips(t: MarkText, segs: Seg[]): Vec2[] {
  const half = (nfkc(t.str).length * t.size * 0.62) / 2;
  const turned = Math.abs(Math.sin(t.angle ?? 0)) > 0.7;
  const [hx, hy] = turned ? [t.size * 0.5, half] : [half, t.size * 0.5];
  const gap = (p: Vec2) => Math.hypot(Math.max(Math.abs(p.x - t.x) - hx, 0), Math.max(Math.abs(p.y - t.y) - hy, 0));
  const len = (s: Seg) => Math.hypot(s.a.x - s.b.x, s.a.y - s.b.y);
  const near = segs.filter((s) => len(s) >= 80 && (Math.abs(s.a.x - t.x) < 6000 || Math.abs(s.a.y - t.y) < 6000));
  const tips: Vec2[] = [];
  const walk = (from: Vec2, prev: Seg, depth: number) => {
    const next = depth < 3 ? near.filter((s) => s !== prev && Math.min(Math.hypot(s.a.x - from.x, s.a.y - from.y), Math.hypot(s.b.x - from.x, s.b.y - from.y)) < 12) : [];
    // 引出線の曲がり角には線が 1 本だけつながる。何本もつながる所（壁の角）ではたどらない
    if (next.length === 1) {
      const s = next[0];
      walk(Math.hypot(s.a.x - from.x, s.a.y - from.y) < 12 ? s.b : s.a, s, depth + 1);
    }
    if (gap(from) >= 250) tips.push(from);
  };
  for (const s of near) {
    const [ga, gb] = [gap(s.a), gap(s.b)];
    const lim = t.size * 1.3;
    // 文字の下に引いた線（文字の幅いっぱい）は、両方の端が文字のそば → 両方の端から先を見る
    if (ga <= lim) walk(s.b, s, 0);
    if (gb <= lim) walk(s.a, s, 0);
  }
  return tips;
}

/** 棚の前面の線 1 本だけの描き方: 部屋の辺（壁）から 150〜700 の所に、辺に平行で端から端までの線があり、注記がその間にある */
function frontLineBox(p: Vec2, room: Room, lines: Line[], tol: number): ShelfBox | null {
  const xs = room.polygon.map((q) => q.x);
  const ys = room.polygon.map((q) => q.y);
  const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  let best: { box: ShelfBox; d: number } | null = null;
  for (let i = 0; i < room.polygon.length; i++) {
    const a = room.polygon[i];
    const c = room.polygon[(i + 1) % room.polygon.length];
    const o = Math.abs(a.y - c.y) < 3 ? 'h' : Math.abs(a.x - c.x) < 3 ? 'v' : null;
    if (!o) continue;
    const [e0, e1, k] = o === 'h' ? [Math.min(a.x, c.x), Math.max(a.x, c.x), a.y] : [Math.min(a.y, c.y), Math.max(a.y, c.y), a.x];
    const [pu, pv] = o === 'h' ? [p.x, p.y] : [p.y, p.x];
    if (e1 - e0 < 450 || e1 - e0 > 4000 || pu < e0 || pu > e1) continue;
    for (const l of lines) {
      if (l.o !== o || l.hi - l.lo < (e1 - e0) * 0.6 || l.lo < e0 - 40 || l.hi > e1 + 40) continue;
      const d = Math.abs(l.c - k);
      // 辺は壁の芯。壁の面から棚の前面まで 150〜700
      if (d < 210 || d > 780 || (pv - k) * (pv - l.c) > (Math.abs(pv - l.c) < tol ? Infinity : 0)) continue;
      const c0 = o === 'h' ? [b.minY, b.maxY] : [b.minX, b.maxX];
      if (l.c < c0[0] + 100 || l.c > c0[1] - 100) continue;
      if (best && best.d <= d) continue;
      const [m0, m1] = [Math.min(l.c, k), Math.max(l.c, k)];
      best = { d, box: o === 'h' ? { minX: l.lo, maxX: l.hi, minY: m0, maxY: m1, how: 'front', o } : { minX: m0, maxX: m1, minY: l.lo, maxY: l.hi, how: 'front', o } };
    }
  }
  return best?.box ?? null;
}

const REPLACE: FurnitureKind[] = ['desk', 'bookshelf', 'cabinet', 'shoeCabinet', 'cupboard', 'hanger', 'builtin', 'tv', 'lowTable', 'coffeeTable', 'sofa', 'dining', 'plant', 'chair', 'bed', 'washstand'];
const FIXED_KINDS: FurnitureKind[] = ['kitchen', 'toilet', 'bath', 'fridge', 'washer'];

function boxOf(it: FurnitureItem): { minX: number; minY: number; maxX: number; maxY: number } {
  const W = ((it.w ?? it.len ?? 0.8) * 1000) / 2;
  const D = (it.d ?? 0.5) * 1000;
  const r = (it.rot * Math.PI) / 180;
  const inward = { x: -Math.sin(r), y: Math.cos(r) };
  const c = { x: it.x + (inward.x * D) / 2, y: it.y + (inward.y * D) / 2 };
  const hx = Math.abs(inward.y) * W + (Math.abs(inward.x) * D) / 2;
  const hy = Math.abs(inward.x) * W + (Math.abs(inward.y) * D) / 2;
  return { minX: c.x - hx, maxX: c.x + hx, minY: c.y - hy, maxY: c.y + hy };
}

export interface ShelfMarkResult {
  items: FurnitureItem[];
  trace: string[];
  /** 注記はあるが、棚の線が見つからなかったもの */
  missed: { text: string; x: number; y: number }[];
}

export function readShelfMarks(texts: MarkText[], segs: Seg[], rooms: Room[], existing: FurnitureItem[], level: number): ShelfMarkResult {
  const trace: string[] = [];
  const missed: ShelfMarkResult['missed'] = [];
  if ((globalThis as { __NO_SHELF_MARKS?: boolean }).__NO_SHELF_MARKS) return { items: existing, trace, missed };
  const labels = texts.map((t) => ({ t, l: parseShelfLabel(t.str) })).filter((q): q is { t: MarkText; l: ShelfLabel } => !!q.l);
  if (!labels.length) return { items: existing, trace, missed };
  const lines = mergeAxisLines(segs);
  const inHouse = (p: Vec2) => rooms.find((r) => r.type !== 'void' && r.type !== 'stairs' && r.type !== 'bath' && !OUTDOOR_TYPES.includes(r.type) && pointInPolygon(p, r.polygon));
  const center = (b: ShelfBox) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
  const hatch = hatchBoxes(lines);
  // 対角線は、棚の注記の近く（2.5m 以内）だけを見る
  const nearLabel = (p: Vec2) => labels.some(({ t }) => Math.abs(p.x - t.x) < 2500 && Math.abs(p.y - t.y) < 2500);
  const diag = diagonalBoxes(lines, mergeDiagonals(segs.filter((s) => nearLabel(s.a) && nearLabel(s.b))));
  const distTo = (p: Vec2, b: ShelfBox) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY));
  const area = (b: ShelfBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
  /** 背になる長い辺: 部屋の辺（壁の芯）か、壁の線に近い方。どちらも 260 より離れていれば壁付けの棚ではない */
  const backOf = (b: ShelfBox, r: Room) => {
    const mid = center(b);
    const sides: [Vec2, Vec2] = b.o === 'h' ? [{ x: mid.x, y: b.minY }, { x: mid.x, y: b.maxY }] : [{ x: b.minX, y: mid.y }, { x: b.maxX, y: mid.y }];
    const edge = (p: Vec2) => Math.min(...r.polygon.map((q, i) => distPointSegment(p, q, r.polygon[(i + 1) % r.polygon.length])));
    const [d0, d1] = [edge(sides[0]), edge(sides[1])];
    if (Math.min(d0, d1) > 260) return null;
    if (Math.abs(d0 - d1) > 40) return d0 < d1 ? 0 : 1;
    const far = (p: Vec2) => Math.hypot(p.x - r.labelPos.x, p.y - r.labelPos.y);
    return far(sides[0]) >= far(sides[1]) ? 0 : 1;
  };
  const found = new Map<ShelfBox, { l: ShelfLabel; words: string[]; room: Room }>();
  for (const { t, l } of labels) {
    const hang = l.kind === 'pillow' || l.kind === 'pipe';
    // ×の入ったほぼ正方形（450〜600 角の破線）は、天井点検口・床下点検口の印。枕棚には使わない
    const pools = hang ? [diag.filter((b) => { const [w, h] = [b.maxX - b.minX, b.maxY - b.minY]; return Math.max(w, h) > Math.min(w, h) * 1.25; })] : [hatch, diag];
    const ok = (b: ShelfBox) => {
      const r = inHouse(center(b));
      const deep = b.o === 'h' ? b.maxY - b.minY : b.maxX - b.minX;
      // 枕棚の奥行は 300〜450。浅い四角は、隣の棚・戸の印
      if (hang ? deep < 270 : l.kind === 'shelf' && !l.tiers && deep < 140) return false;
      return !!r && backOf(b, r) != null && area(b) < r.area * 1e6 * 1.05;
    };
    const block = noteBlock(t, texts);
    // 「可5」「固2」の略記は棚の中に書く。引出線は使わない
    const tips = /^[可固]\d$/.test(nfkc(t.str)) ? [] : block.flatMap((q) => leaderTips(q, segs)).filter((p) => block.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > q.size * 1.5));
    for (const q of block) l.depth ??= depthOf(q.str);
    let box: ShelfBox | undefined;
    const pick = (list: ShelfBox[]) => list.filter(ok).sort((a, b) => area(a) - area(b))[0];
    for (const pool of pools) box ??= pick(pool.filter((b) => distTo(t, b) === 0));
    for (const pool of pools) box ??= pick(pool.filter((b) => tips.some((p) => distTo(p, b) < 40)));
    const here = inHouse(t);
    if (!box && !hang && !tips.length && here && here.area < 3.5) box = frontLineBox(t, here, lines, t.size * 0.7) ?? undefined;
    // すぐ脇に書いた注記（破線の外側の「枕棚H1800」）: 文字の高さの 2.2 倍以内で、いちばん近い
    if (!box) {
      const side = pools
        .flat()
        .filter((b) => ok(b) && distTo(t, b) <= t.size * 2.2 && inHouse(center(b)) === here)
        .sort((a, b) => distTo(t, a) - distTo(t, b))[0];
      box = side;
    }
    if (!box) {
      missed.push({ text: nfkc(t.str), x: t.x, y: t.y });
      trace.push(`${level}F 棚の注記「${nfkc(t.str)}」: 棚の線が見つからない`);
      continue;
    }
    const room = inHouse(center(box))!;
    const was = [...found].find(([b]) => Math.min(b.maxX, box!.maxX) - Math.max(b.minX, box!.minX) > 40 && Math.min(b.maxY, box!.maxY) - Math.max(b.minY, box!.minY) > 40 && (Math.min(area(b), area(box!)) < 1.3 * (Math.min(b.maxX, box!.maxX) - Math.max(b.minX, box!.minX)) * (Math.min(b.maxY, box!.maxY) - Math.max(b.minY, box!.minY))));
    if (was) {
      const m = was[1].l;
      if (l.kind === 'pillow' || (m.kind === 'pipe' && l.kind !== 'pipe')) m.kind = l.kind;
      if (l.pipe) m.pipe = true;
      m.h ??= l.h;
      m.tiers ??= l.tiers;
      m.depth ??= l.depth;
      was[1].words.push(nfkc(t.str));
    } else found.set(box, { l: { ...l }, words: [nfkc(t.str)], room });
  }
  let items = existing;
  let seq = 0;
  // 同じ階の枕棚の高さがどれも同じなら、高さの書いていない枕棚（「HP H枕棚下」だけの注記）も同じ高さ
  const hs = new Set([...found.values()].map((f) => f.l.h).filter((h) => h != null));
  if (hs.size === 1) for (const f of found.values()) if (f.l.kind === 'pillow' || f.l.kind === 'pipe') f.l.h ??= [...hs][0];
  for (const [b, { l, words, room }] of found) {
    const back = backOf(b, room)!;
    const mid = center(b);
    const inward = b.o === 'h' ? { x: 0, y: back === 0 ? 1 : -1 } : { x: back === 0 ? 1 : -1, y: 0 };
    const L = b.o === 'h' ? b.maxX - b.minX : b.maxY - b.minY;
    let D = b.o === 'h' ? b.maxY - b.minY : b.maxX - b.minX;
    // 線の束の端の 1 本が壁・ほかの線と重なって拾えないことがある。注記に奥行があり、2 間隔ほどの違いなら注記の値
    if (b.how === 'hatch' && l.depth && l.depth !== Math.round(D) && Math.abs(l.depth - D) <= 130) D = l.depth;
    // 前面の線だけの描き方の背は壁の芯。壁の面（芯から 65）まで詰める
    const trim = b.how === 'front' ? 65 : 0;
    const at = b.o === 'h' ? { x: mid.x, y: (back === 0 ? b.minY : b.maxY) + inward.y * trim } : { x: (back === 0 ? b.minX : b.maxX) + inward.x * trim, y: mid.y };
    const along = { x: inward.y, y: -inward.x };
    const rot = Math.round(((Math.atan2(along.y, along.x) * 180) / Math.PI + 360) % 360);
    const hang = l.kind === 'pillow' || l.kind === 'pipe';
    if (L < 200 || (D - trim > 950)) continue;
    const base = { id: `sh${level}_${++seq}`, x: Math.round(at.x), y: Math.round(at.y), rot, roomId: room.id, w: +(L / 1000).toFixed(2), d: +((D - trim) / 1000).toFixed(2) };
    const it: FurnitureItem = hang
      ? { ...base, kind: 'hanger', ...(l.h ? { h: l.h / 1000 } : {}), ...(l.pipe ? {} : { pipe: false }) }
      : { ...base, kind: 'builtin', variant: l.kind === 'fixed' && D < 260 ? 'openShelf' : 'shelves', ...(l.tiers ? { tiers: l.tiers } : {}), ...(l.pipe ? { pipe: true } : {}) };
    const mine = boxOf(it);
    const hit = (o: FurnitureItem) => {
      const q = boxOf(o);
      const a = Math.max(0, Math.min(q.maxX, mine.maxX) - Math.max(q.minX, mine.minX)) * Math.max(0, Math.min(q.maxY, mine.maxY) - Math.max(q.minY, mine.minY));
      return a / Math.max(1, Math.min((q.maxX - q.minX) * (q.maxY - q.minY), (mine.maxX - mine.minX) * (mine.maxY - mine.minY)));
    };
    if (!hang && items.some((o) => FIXED_KINDS.includes(o.kind) && o.kind !== 'toilet' && hit(o) > 0.4)) {
      trace.push(`${level}F ${room.name}: 「${words.join('・')}」の棚は、読めている設備と重なるので置かない`);
      continue;
    }
    // 同じ所に当てていた家具（記号からの推定）は、注記のある棚に置き換える
    const gone = items.filter((o) => !o.id.startsWith(`sh${level}_`) && REPLACE.includes(o.kind) && hit(o) > 0.4);
    items = [...items.filter((o) => !gone.includes(o)), it];
    trace.push(`${level}F ${room.name}: 「${words.join('・')}」${b.how} ${Math.round(L)}×${Math.round(D - trim)} → ${it.kind === 'hanger' ? '枕棚' : it.variant}${gone.length ? `（${gone.map((o) => o.kind).join('・')} と置き換え）` : ''}`);
  }
  return { items, trace, missed };
}
