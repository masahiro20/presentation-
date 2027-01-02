/**
 * 戸の記号の形から、板の形（折れ戸・両開き・親子）を読む。
 *
 * 提案図（ARCHITREND などの CAD の書き出し）の戸の記号は、種類ごとに形が決まっている:
 *  - 片開き = 円弧 1 つ（walls.ts の detectDoorSymbols が読む。吊元・開く向きはそこで決まる）
 *  - 両開き = 開口の両端を吊元にした、向かい合う同じ大きさの円弧 2 つ（仏間・収納の観音開き。板 1 枚が 400 未満のことも多い）
 *  - 親子   = 大小の円弧 2 つ（玄関の親子ドア）
 *  - 折れ戸 = 「くの字」（頂点を共有する同じ長さの線 2 本。足は開口の線の上、頂点は壁から離れた所）。
 *             板 2 枚 1 組で、片側へ畳むなら 1 つ、両側へ畳むなら開口の両端に 1 つずつ、片側 4 枚なら 2 つ並ぶ
 *
 * 以前は、くの字を読まず「壁の途切れの中の細い線」として引戸にしていた（クロゼット・浴室の折れ戸が引戸に）。
 * 円弧は半径 400 以上しか見ず（仏間の観音開きは引戸に）、並んだ 2 つの円弧は幅を足して板 1 枚の開き戸にしていた。
 *
 * ここは読んだ開口に「板の形」を足すだけ。片開きの吊元・開く向きは触らない。開口の幅を変えるのは、
 * 親子・両開きの片方の板だけが開口として読めていたとき（もう 1 枚の円弧まで広げる）だけ。
 */
import type { DoorLeaf, Opening, Vec2, Wall } from '../core/types';
import { dashedChevrons } from './dashedFolds';
import { panelChevrons } from './panelFolds';
import { readingOn } from './readingSwitches';
import type { Arc, Seg } from './walls';

/** くの字: 頂点 apex と 2 本の足 f0・f1、足の長さ leg（= 板 1 枚の幅） */
export interface Chevron {
  apex: Vec2;
  f0: Vec2;
  f1: Vec2;
  leg: number;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * くの字（折れ戸の記号）を拾う: 実線の線 2 本が端点を共有し、長さがほぼ同じ（差 12% 以内）で、なす角が 14〜66°。
 * 矢印の先（頂点から軸の線が出る）・ハッチの折り返しは、頂点に 3 本目の線が付くので外す。
 * 板 1 枚は 180〜700mm（それより短いのは矢印・記号、長いのは家具や敷地の線）
 */
export function detectChevrons(segs: Seg[]): Chevron[] {
  const JOIN = 12;
  const cand = segs.filter((s) => s.source === 'stroke' && !s.dashed).map((s) => ({ s, len: dist(s.a, s.b) }));
  const legs = cand.filter((c) => c.len >= 180 && c.len <= 700);
  // 開けた形を破線で描く図面（dashedFolds.ts）
  const dashed = dashedChevrons(segs);
  if (legs.length < 2) return [...dashed];
  // 端点を 50mm の升目に入れて、近い端点どうしだけを比べる
  const CELL = 50;
  const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  const grid = new Map<string, { i: number; end: 0 | 1 }[]>();
  legs.forEach((c, i) => {
    for (const end of [0, 1] as const) {
      const p = end ? c.s.b : c.s.a;
      const k = key(p.x, p.y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push({ i, end });
    }
  });
  // 頂点に付く 3 本目の線（長さ 100 以上）を数えるための、すべての実線の端点
  const allEnds = new Map<string, Vec2[]>();
  for (const c of cand) {
    if (c.len < 100) continue;
    for (const p of [c.s.a, c.s.b]) {
      const k = key(p.x, p.y);
      if (!allEnds.has(k)) allEnds.set(k, []);
      allEnds.get(k)!.push(p);
    }
  }
  const endsNear = (p: Vec2) => {
    let n = 0;
    const cx = Math.floor(p.x / CELL);
    const cy = Math.floor(p.y / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const q of allEnds.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(p, q) <= JOIN) n++;
    return n;
  };
  const out: Chevron[] = [...dashed];
  const seen = new Set<string>();
  legs.forEach((c, i) => {
    for (const end of [0, 1] as const) {
      const apex = end ? c.s.b : c.s.a;
      const foot = end ? c.s.a : c.s.b;
      const cx = Math.floor(apex.x / CELL);
      const cy = Math.floor(apex.y / CELL);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (q.i <= i) continue;
            const d = legs[q.i];
            const apex2 = q.end ? d.s.b : d.s.a;
            if (dist(apex, apex2) > JOIN) continue;
            const foot2 = q.end ? d.s.a : d.s.b;
            if (Math.abs(c.len - d.len) > Math.max(c.len, d.len) * 0.12) continue;
            const cos = ((foot.x - apex.x) * (foot2.x - apex.x) + (foot.y - apex.y) * (foot2.y - apex.y)) / (c.len * d.len);
            const ang = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
            if (ang < 14 || ang > ((globalThis as { __NO_FOLD_ON_WALL?: boolean }).__NO_FOLD_ON_WALL ? 60 : 66)) continue;
            // 頂点には、この 2 本の端点だけ（3 本目があれば矢印・折れ線の途中）
            if (endsNear(apex) > 2) continue;
            const k = `${i}:${q.i}`;
            if (seen.has(k)) continue;
            seen.add(k);
            out.push({ apex, f0: foot, f1: foot2, leg: (c.len + d.len) / 2 });
          }
    }
  });
  return out;
}

/** 折れ戸だけで仕切られた収納の前（壁の切れ目として読めていない所） */
export interface FoldFront {
  a: Vec2;
  b: Vec2;
}

/**
 * 収納の前いっぱいの折れ戸: 両側が奥へ向かう壁で、正面に垂れ壁・袖壁が無いと、「壁の切れ目」が無いので開口として読めない。
 * くの字の足の並ぶ線を両側へたどり、2.8m 以内で両側とも壁に当たり、板の幅の合計がその間口に合う（7 割〜1.3 倍）なら、そこが折れ戸の間口。
 * くの字が 1 枚の板を 2 本の線で描いてあるもの（内と外）は 1 つに数える。
 * 元に戻す切り替え: globalThis.__NO_FOLD_FRONT
 */
export function foldFronts(segs: Seg[], walls: { a: Vec2; b: Vec2; d: number }[]): FoldFront[] {
  if ((globalThis as { __NO_FOLD_FRONT?: boolean }).__NO_FOLD_FRONT) return [];
  const uniq: { h: boolean; o: number; m: number; side: 1 | -1; leg: number }[] = [];
  for (const c of detectChevrons(segs)) {
    const dx = Math.abs(c.f1.x - c.f0.x);
    const dy = Math.abs(c.f1.y - c.f0.y);
    const h = dx > dy;
    // 足の並ぶ線は壁と同じ向き（水平・垂直）
    if (Math.min(dx, dy) > Math.max(dx, dy) * 0.08) continue;
    const o = h ? (c.f0.y + c.f1.y) / 2 : (c.f0.x + c.f1.x) / 2;
    const m = h ? (c.f0.x + c.f1.x) / 2 : (c.f0.y + c.f1.y) / 2;
    const side = (h ? c.apex.y : c.apex.x) > o ? 1 : -1;
    const same = uniq.find((q) => q.h === h && q.side === side && Math.abs(q.o - o) < 70 && Math.abs(q.m - m) < 90);
    if (same) {
      // 外側の線（長いほう）が板の幅
      same.leg = Math.max(same.leg, c.leg);
      continue;
    }
    uniq.push({ h, o, m, side, leg: c.leg });
  }
  const inWall = (p: Vec2, w: { a: Vec2; b: Vec2; d: number }) => {
    const L = dist(w.a, w.b) || 1;
    const t = ((p.x - w.a.x) * (w.b.x - w.a.x) + (p.y - w.a.y) * (w.b.y - w.a.y)) / L;
    const n = Math.abs(((p.x - w.a.x) * (w.b.y - w.a.y) - (p.y - w.a.y) * (w.b.x - w.a.x)) / L);
    return t >= -w.d / 2 - 5 && t <= L + w.d / 2 + 5 && n <= w.d / 2 + 5;
  };
  const out: FoldFront[] = [];
  const used = new Set<(typeof uniq)[number]>();
  for (const q of uniq) {
    if (used.has(q)) continue;
    // 間口の線は、足の線から収納の側へ少し入った所（戸は壁の面に付く）
    const o = q.o - q.side * 40;
    const at = (t: number): Vec2 => (q.h ? { x: t, y: o } : { x: o, y: t });
    const cross = walls.filter((w) => (Math.abs(w.b.x - w.a.x) > Math.abs(w.b.y - w.a.y)) !== q.h);
    const along = walls.filter((w) => !cross.includes(w));
    const reach = (dir: 1 | -1): number | null => {
      for (let k = 0; k <= 2800; k += 20) {
        const p = at(q.m + dir * k);
        if (along.some((w) => inWall(p, w))) return null; // 正面に壁がある（ふつうの開口として読める所）
        if (cross.some((w) => inWall(p, w))) return q.m + dir * k;
      }
      return null;
    };
    const t0 = reach(-1);
    const t1 = reach(1);
    if (t0 == null || t1 == null || t1 - t0 < 600 || t1 - t0 > 3000) continue;
    const mates = uniq.filter((c) => c.h === q.h && c.side === q.side && Math.abs(c.o - q.o) < 60 && c.m > t0 && c.m < t1);
    const total = mates.reduce((n, c) => n + c.leg * 2, 0);
    if (mates.length > 4 || total < (t1 - t0) * 0.7 || total > (t1 - t0) * 1.3) continue;
    // くの字が間口の端に寄せて畳まれている（家具・屋根の線がたまたま真ん中にあるのではない）
    if (!mates.every((c) => Math.min(c.m - t0, t1 - c.m) < c.leg * 1.6 + 100)) continue;
    mates.forEach((c) => used.add(c));
    out.push({ a: at(t0), b: at(t1) });
  }
  return out;
}

/** 戸の円弧（1/4 円）: 中心 = 吊元、半径 = 板の幅、s = 閉じた位置の戸先、tip = 開いた位置の戸先 */
export interface Quarter {
  c: Vec2;
  r: number;
  e0: Vec2;
  e1: Vec2;
}

export function circleOf(a: Vec2, b: Vec2, c: Vec2): { c: Vec2; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const ux = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const uy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { c: { x: ux, y: uy }, r: Math.hypot(a.x - ux, a.y - uy) };
}

export function bez(a: Arc, t: number): Vec2 {
  const m = 1 - t;
  return {
    x: m * m * m * a.p0.x + 3 * m * m * t * a.p1.x + 3 * m * t * t * a.p2.x + t * t * t * a.p3.x,
    y: m * m * m * a.p0.y + 3 * m * m * t * a.p1.y + 3 * m * t * t * a.p2.y + t * t * t * a.p3.y,
  };
}

/** 円弧をまとめて 1/4 円にする（半径 150〜1,400。分かれて描かれた弧は中心と半径でつなぐ） */
export function quarterArcs(arcs: Arc[]): Quarter[] {
  const parts: Quarter[] = [];
  for (const a of arcs) {
    const circ = circleOf(a.p0, bez(a, 0.5), a.p3);
    if (!circ || circ.r < 150 || circ.r > 1400) continue;
    const q = bez(a, 0.25);
    if (Math.abs(dist(q, circ.c) - circ.r) > Math.max(8, circ.r * 0.04)) continue;
    const m = parts.find((p) => dist(p.c, circ.c) < 30 && Math.abs(p.r - circ.r) < 30);
    if (!m) {
      parts.push({ c: circ.c, r: circ.r, e0: a.p0, e1: a.p3 });
      continue;
    }
    // いちばん離れた 2 点を両端にする
    const pts = [m.e0, m.e1, a.p0, a.p3];
    let bd = -1;
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const dd = dist(pts[i], pts[j]);
        if (dd > bd) {
          bd = dd;
          m.e0 = pts[i];
          m.e1 = pts[j];
        }
      }
  }
  return parts.filter((p) => {
    const v0 = { x: p.e0.x - p.c.x, y: p.e0.y - p.c.y };
    const v1 = { x: p.e1.x - p.c.x, y: p.e1.y - p.c.y };
    const cos = (v0.x * v1.x + v0.y * v1.y) / (Math.hypot(v0.x, v0.y) * Math.hypot(v1.x, v1.y) || 1);
    return Math.abs(cos) <= 0.3;
  });
}

export interface LeafReading {
  leaf: DoorLeaf;
  swingSide: 1 | -1;
  hingeAtStart?: boolean;
  foldPanels?: [number, number];
  subLeaf?: number;
  /** 開口を広げる範囲（片方の板だけが開口として読めていた両開き・親子） */
  extend?: { t0: number; t1: number };
}

/**
 * 1 つの開口（壁 a→b の上の t0〜t1、壁の厚さ d）に付いた記号から板の形を読む。記号が無ければ null。
 * くの字（折れ戸）を先に見る。円弧 2 つは、両端の吊元から向かい合っていて、半径の和が開口幅に合うときだけ
 */
export function readLeaf(wall: Pick<Wall, 'a' | 'b' | 'thickness'>, t0: number, t1: number, chevrons: Chevron[], quarters: Quarter[]): LeafReading | null {
  const L = dist(wall.a, wall.b) || 1;
  const u = { x: (wall.b.x - wall.a.x) / L, y: (wall.b.y - wall.a.y) / L };
  const n = { x: -u.y, y: u.x };
  const T = (p: Vec2) => (p.x - wall.a.x) * u.x + (p.y - wall.a.y) * u.y;
  const N = (p: Vec2) => (p.x - wall.a.x) * n.x + (p.y - wall.a.y) * n.y;
  const w = t1 - t0;
  const half = wall.thickness / 2;
  // ---- 折れ戸 ----
  const mine = chevrons.filter((c) => {
    const nf0 = N(c.f0);
    const nf1 = N(c.f1);
    const na = N(c.apex);
    // 足は開口の線の上（壁の厚みの中か、その縁から 150 以内）で、開口の幅の中
    if (Math.abs(nf0) > half + 150 || Math.abs(nf1) > half + 150 || Math.abs(nf0 - nf1) > 60) return false;
    if (Math.min(T(c.f0), T(c.f1)) < t0 - 150 || Math.max(T(c.f0), T(c.f1)) > t1 + 150) return false;
    // 頂点は壁から離れた側（足より、板の幅の 6 割以上）
    return Math.abs(na - (nf0 + nf1) / 2) >= c.leg * 0.6;
  });
  if (mine.length) {
    const sideOf = (c: Chevron) => (N(c.apex) - (N(c.f0) + N(c.f1)) / 2 > 0 ? 1 : -1);
    const plus = mine.filter((c) => sideOf(c) > 0).length;
    const side: 1 | -1 = plus * 2 >= mine.length ? 1 : -1;
    const same = mine.filter((c) => sideOf(c) === side);
    const mid = (t0 + t1) / 2;
    const nStart = same.filter((c) => (T(c.f0) + T(c.f1)) / 2 < mid).length;
    const nEnd = same.length - nStart;
    // 板の幅の合計が開口の幅に合う（7 割〜1.3 倍）。合わなければ別の物の線
    const total = same.reduce((s, c) => s + c.leg * 2, 0);
    if (same.length <= 4 && total >= w * 0.7 && total <= w * 1.3) {
      return { leaf: 'fold', swingSide: side, hingeAtStart: nStart >= nEnd, foldPanels: [nStart * 2, nEnd * 2] };
    }
  }
  // ---- 両開き・親子 ----
  /** 1/4 円 q が、吊元から dir の向きへ閉じる戸か。そうなら板が開く側（±1）。片方の端は壁の線の上（閉じた戸先）、もう片方は壁に直角（開いた戸先） */
  const facing = (q: Quarter, dir: 1 | -1): 1 | -1 | null => {
    if (Math.abs(N(q.c)) > half + 150) return null;
    for (const [s, tip] of [
      [q.e0, q.e1],
      [q.e1, q.e0],
    ]) {
      const su = (T(s) - T(q.c)) * dir;
      const sn = Math.abs(N(s) - N(q.c));
      const tn = N(tip) - N(q.c);
      if (su < q.r * 0.8 || sn > q.r * 0.3 || Math.abs(tn) < q.r * 0.8) continue;
      return tn > 0 ? 1 : -1;
    }
    return null;
  };
  /** 開口の端 tj を吊元にして、開口の中（dir の向き）へ閉じる 1/4 円（いちばん大きいもの） */
  const at = (tj: number, dir: 1 | -1) => {
    let best: { q: Quarter; r: number; side: 1 | -1 } | null = null;
    for (const q of quarters) {
      if (Math.abs(T(q.c) - tj) > 150) continue;
      const side = facing(q, dir);
      if (side && (!best || q.r > best.r)) best = { q, r: q.r, side };
    }
    return best;
  };
  const pairOf = (r0: number, r1: number, side: 1 | -1, width: number): LeafReading => {
    const small = Math.min(r0, r1);
    const big = Math.max(r0, r1);
    if (small >= big * 0.8) return { leaf: 'double', swingSide: side };
    return { leaf: 'oyako', swingSide: side, hingeAtStart: r0 >= r1, subLeaf: Math.round((width * small) / (r0 + r1)) };
  };
  const q0 = at(t0, 1);
  const q1 = at(t1, -1);
  if (q0 && q1 && q0.side === q1.side) {
    const sum = q0.r + q1.r;
    if (sum >= w * 0.78 && sum <= w * 1.12) return pairOf(q0.r, q1.r, q0.side, w);
  }
  // 片方の板だけが開口として読めている（円弧 1 つ = 片開きの幅）: その戸先の先に、向かい合うもう 1 枚の円弧があれば、
  // 開口をそこまで広げて両開き・親子にする（子扉が小さくて戸の記号として読めなかった親子ドア）
  for (const [main, dir] of [
    [q0, 1],
    [q1, -1],
  ] as const) {
    if (!main || main.r < w * 0.88 || main.r > w * 1.12) continue;
    for (const q of quarters) {
      if (q === main.q || q.r > main.r * 1.1 || q.r < main.r * 0.25) continue;
      // もう 1 枚の吊元は、こちらの吊元から 板 2 枚の幅だけ先
      const far = T(main.q.c) + dir * (main.r + q.r);
      if (Math.abs(T(q.c) - far) > 120 || facing(q, dir > 0 ? -1 : 1) !== main.side) continue;
      const lo = dir > 0 ? t0 : Math.min(t0, Math.round(T(q.c)));
      const hi = dir > 0 ? Math.max(t1, Math.round(T(q.c))) : t1;
      const r = dir > 0 ? pairOf(main.r, q.r, main.side, hi - lo) : pairOf(q.r, main.r, main.side, hi - lo);
      return { ...r, extend: { t0: lo, t1: hi } };
    }
  }
  return null;
}

export interface ApplyLeavesInput {
  walls: (Pick<Wall, 'id' | 'a' | 'b' | 'thickness'> & { exterior?: boolean })[];
  openings: Opening[];
  segs: Seg[];
  arcs: Arc[];
  /** その点が屋外（外・中庭・バルコニー・ポーチ）か。塀の門扉・屋外の伸縮門扉を室内の戸にしないために使う */
  outdoorAt?: (p: Vec2) => boolean;
}

/**
 * 読んだ開口に板の形を足す。変えるのは:
 *  - くの字が付いた「引戸」「建具なしの開口」→ 折れ戸（開き戸の一種。板が出る側・畳む側は記号から）
 *  - 向かい合う円弧が付いた「引戸」→ 両開き／親子の開き戸
 *  - 向かい合う円弧が付いた開き戸・玄関ドア（幅を足して 1 枚になっていたもの）→ 両開き／親子
 * 窓（室内窓を含む）・シャッターは触らない。元に戻す切り替え: globalThis.__NO_DOOR_LEAVES
 */
export function applyDoorLeaves(input: ApplyLeavesInput): number {
  if ((globalThis as { __NO_DOOR_LEAVES?: boolean }).__NO_DOOR_LEAVES) return 0;
  const panelOn = readingOn('panelFolds');
  const chevrons = detectChevrons(input.segs);
  // 2 本線の板のくの字。1 本線としても読めた所は、そちらだけ（幅を 2 重に数えない）
  if (panelOn) chevrons.push(...panelChevrons(input.segs).filter((c) => !chevrons.some((q) => dist(q.apex, c.apex) < 100 && Math.min(dist(q.f0, c.f0) + dist(q.f1, c.f1), dist(q.f0, c.f1) + dist(q.f1, c.f0)) < 250)));
  const quarters = quarterArcs(input.arcs);
  if (!chevrons.length && quarters.length < 2) return 0;
  const byId = new Map(input.walls.map((w) => [w.id, w]));
  let changed = 0;
  for (const o of input.openings) {
    // 室内の壁の「窓」でも、くの字の記号が幅に合って付いていれば折れ戸
    const foldOnly = o.kind === 'window' && panelOn;
    if (o.kind !== 'door' && o.kind !== 'entrance' && o.kind !== 'sliding' && o.kind !== 'open' && !foldOnly) continue;
    const w = byId.get(o.wallId);
    if (!w || (foldOnly && w.exterior)) continue;
    const r = readLeaf(w, o.t0, o.t1, chevrons, quarters);
    if (!r || (foldOnly && r.leaf !== 'fold')) continue;
    const isDoor = o.kind === 'door' || o.kind === 'entrance';
    // 片開きとして読めている戸（円弧 1 つ）に、くの字は付かない。折れ戸にするのは引戸・開口だけ
    if (r.leaf === 'fold' && isDoor) continue;
    // 建具なしの開口は、折れ戸の記号があるときだけ戸にする（円弧だけでは、塀の門扉などを室内の戸にしてしまう）
    if (r.leaf !== 'fold' && o.kind === 'open') continue;
    if (!isDoor && input.outdoorAt) {
      const L = dist(w.a, w.b) || 1;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const c = { x: w.a.x + u.x * ((o.t0 + o.t1) / 2), y: w.a.y + u.y * ((o.t0 + o.t1) / 2) };
      const off = w.thickness / 2 + 60;
      if (input.outdoorAt({ x: c.x - u.y * off, y: c.y + u.x * off }) || input.outdoorAt({ x: c.x + u.y * off, y: c.y - u.x * off })) continue;
    }
    if (r.extend) {
      // 広げた先が壁の中に収まり、隣の開口に掛からないときだけ
      const L = dist(w.a, w.b);
      const { t0, t1 } = r.extend;
      if (t0 < 0 || t1 > L || input.openings.some((q) => q !== o && q.wallId === o.wallId && q.t1 > t0 - 50 && q.t0 < t1 + 50)) continue;
      o.t0 = t0;
      o.t1 = t1;
    }
    if (!isDoor) {
      o.kind = 'door';
      o.sill = 0;
      if (foldOnly) {
        o.height = 2000;
        delete o.windowStyle;
        delete o.sash;
        delete o.interior;
      }
    }
    o.leaf = r.leaf;
    o.swingSide = r.swingSide;
    if (r.hingeAtStart != null) o.hingeAtStart = r.hingeAtStart;
    if (r.foldPanels) o.foldPanels = r.foldPanels;
    if (r.subLeaf != null) o.subLeaf = r.subLeaf;
    changed++;
  }
  return changed;
}

/**
 * 開口（壁 a から u の向きへ t0〜t1）の真ん中を、壁に直角の短い実線（長さ 300〜950、壁芯をはさんで両側へ同じだけ出る）が
 * 横切っているか。丸の付かない通り口の印（引違い戸の真ん中を横切る線）で、人が通る建具の印。
 * 丸の付いた印（passMarks.ts）が読めない所でも、この線があれば「室内窓（ガラス）」にしない。元に戻す切り替え: globalThis.__NO_CROSS_TICK
 */
export function hasCrossTick(segs: Seg[], a: Vec2, u: Vec2, t0: number, t1: number): boolean {
  if ((globalThis as { __NO_CROSS_TICK?: boolean }).__NO_CROSS_TICK) return false;
  const n = { x: -u.y, y: u.x };
  const mid = (t0 + t1) / 2;
  const tol = Math.max(60, (t1 - t0) * 0.2);
  for (const s of segs) {
    if (s.source !== 'stroke' || s.dashed) continue;
    const len = dist(s.a, s.b);
    if (len < 300 || len > 950) continue;
    if (Math.abs(((s.b.x - s.a.x) / len) * u.x + ((s.b.y - s.a.y) / len) * u.y) > 0.08) continue;
    const na = (s.a.x - a.x) * n.x + (s.a.y - a.y) * n.y;
    const nb = (s.b.x - a.x) * n.x + (s.b.y - a.y) * n.y;
    // 壁芯をはさんで両側へ、ほぼ同じ長さ
    if (na * nb >= 0 || Math.abs(na + nb) > 60) continue;
    const t = (s.a.x - a.x) * u.x + (s.a.y - a.y) * u.y;
    if (Math.abs(t - mid) <= tol) return true;
  }
  return false;
}

/**
 * アウトセット（壁の外側に付く）引戸: 開口の外側に、板の 2 本線（間 18〜45mm、開口をほぼ覆う長さ）があり、
 * その板の線の続きに、開けたときの位置を示す破線が片側へ板の 6 割以上のびている。壁の切れ目そのものには線が無いので、
 * 建具なしの開口と読んでいた。a = 壁の始点、u = 壁の向き、half = 壁厚の半分。元に戻す切り替え: globalThis.__NO_OUTSET_SLIDER
 */
export function hasOutsetSlider(segs: Seg[], a: Vec2, u: Vec2, t0: number, t1: number, half: number): boolean {
  if ((globalThis as { __NO_OUTSET_SLIDER?: boolean }).__NO_OUTSET_SLIDER) return false;
  const w = t1 - t0;
  if (w < 550 || w > 2000) return false;
  const leaf: number[] = [];
  const track: { o: number; t0: number; t1: number }[] = [];
  for (const s of segs) {
    if (s.source !== 'stroke') continue;
    const ta = (s.a.x - a.x) * u.x + (s.a.y - a.y) * u.y;
    const tb = (s.b.x - a.x) * u.x + (s.b.y - a.y) * u.y;
    const na = -(s.a.x - a.x) * u.y + (s.a.y - a.y) * u.x;
    const nb = -(s.b.x - a.x) * u.y + (s.b.y - a.y) * u.x;
    if (Math.abs(na - nb) > 5 || Math.abs(na) > half + 130) continue;
    const lo = Math.min(ta, tb);
    const hi = Math.max(ta, tb);
    if (s.dashed) {
      if (hi - lo >= w * 0.6 && hi - lo <= w * 1.4) track.push({ o: na, t0: lo, t1: hi });
      continue;
    }
    if (hi - lo < w * 0.9 || hi - lo > w * 1.3 || Math.min(hi, t1) - Math.max(lo, t0) < w * 0.85) continue;
    leaf.push(na);
  }
  return leaf.some((p) =>
    leaf.some(
      (q) =>
        q - p >= 18 &&
        q - p <= 45 &&
        // 板は壁の芯ではなく、片方の面の側
        Math.abs(p + q) / 2 >= 20 &&
        p * q > 0 &&
        track.some((k) => k.o >= p - 8 && k.o <= q + 8 && (k.t1 <= t0 + w * 0.15 || k.t0 >= t1 - w * 0.15)),
    ),
  );
}
