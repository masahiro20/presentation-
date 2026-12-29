/**
 * 外の土間（ポーチ・テラス）・段・スロープの読み取り。
 *
 * 図面の描き方の決まり:
 * - 外の土間は、玄関の戸・掃き出し窓の前を、細い線と建物の壁で囲って描く（室名は付かないことが多い）。
 * - 段は、土間の縁に平行な線を 1 段の奥行（20〜56cm）ごとに引く。線と線の間が踏面 1 枚。
 * - スロープは、囲いの中に「スロープ」と書く。
 * - タイル貼りの土間は、縦横に同じ間隔の線（30〜60cm）を引く。
 *
 * 読み方: 1 階の外形の外を細かい升目にして、線と壁を仕切りにして塗り分ける。戸・掃き出し窓の前の「閉じた囲い」を土間にし、
 * その縁を越えた隣の細長い囲いを段、と外へたどる。囲いが閉じていない所（地面がそのまま続く所）は、土間にしない。
 *
 * 高さは平面図に無い。ここでは「土間を 1・地面を 0」とした割合だけを決める（段の数で等分）。高さにするのは 3D（scene/exteriorSteps3d.ts）。
 * globalThis.__NO_EXT_STEPS = true で読まない（元の動き: 玄関の前に標準のポーチ、窓の前は地面）。
 */
import type { ExteriorFence, ExteriorStep, Floor, SiteData, SiteEdge, Vec2 } from '../core/types';
import { bboxOf, distPointSegment, pointInPolygon, polygonArea, removeCollinear, simplifyClosed } from '../core/geometry';
import { readExteriorFences } from './exteriorFences';
import { openWallsAtLattices, readExteriorLattices } from './exteriorLattice';
import { treesOnSite } from './treeSymbols';
import { normalizeText } from './labels';
import { Grid, traceMask } from './raster';
import type { Seg } from './walls';

/** 升目の細かさ (mm) */
const RES = 40;
/** 外形からこの距離までを見る (mm) */
const REACH = 4600;
/** 外形の線から、壁の面の少し外まで (mm)。この帯は建物の側 */
const SKIN = 100;
/** 段の奥行 (mm) */
const TREAD_MIN = 200;
const TREAD_MAX = 560;
/** 土間として読む最小の奥行 (mm) と、最大の広さ (㎡) */
const SLAB_MIN = 600;
const SLAB_MAX_AREA = 45;
/** スロープの勾配の目安（1/12）と、床の高さの目安 (mm)。踊り場までの下がりを割合にするのに使う */
const RAMP_PITCH = 12;
const NOMINAL_H = 470;

export interface StepText {
  str: string;
  x: number;
  y: number;
  /** 文字の高さ (mm)・向き (rad)。線の途切れが文字のためかを見る */
  size?: number;
  angle?: number;
}

export interface ExteriorSteps {
  steps: ExteriorStep[];
}

interface Comp {
  id: number;
  /** 囲いの中の升目を 1 つ */
  first: number;
  n: number;
  open: boolean;
  /** 内側に入る最大の円の直径 (mm) = 奥行 */
  thick: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const segLen = (s: { a: Vec2; b: Vec2 }) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const isH = (s: { a: Vec2; b: Vec2 }) => Math.abs(s.b.y - s.a.y) <= 3 && Math.abs(s.b.x - s.a.x) > 3;
const isV = (s: { a: Vec2; b: Vec2 }) => Math.abs(s.b.x - s.a.x) <= 3 && Math.abs(s.b.y - s.a.y) > 3;

/**
 * 寸法線の区間か: 両端に、同じ長さ 500 の引出し線の先（直交する短い線の端）が当たっている線。
 * 数字は、図面によって文字ではなく線で描かれているので、形で見る
 */
function dimensionLines(lines: Seg[]): Set<Seg> {
  const ticks: Vec2[] = [];
  const hTick = lines.filter((s) => isH(s) && Math.abs(segLen(s) - 500) <= 2);
  const vTick = lines.filter((s) => isV(s) && Math.abs(segLen(s) - 500) <= 2);
  const out = new Set<Seg>([...hTick, ...vTick]);
  const near = (p: Vec2, q: Vec2) => Math.abs(p.x - q.x) <= 4 && Math.abs(p.y - q.y) <= 4;
  for (const s of lines) {
    if (out.has(s)) continue;
    ticks.length = 0;
    for (const t of isH(s) ? vTick : isV(s) ? hTick : []) ticks.push(t.a, t.b);
    if (ticks.some((p) => near(p, s.a)) && ticks.some((p) => near(p, s.b))) out.add(s);
  }
  return out;
}

/** 戸の板（3cm ほど離れた同じ長さの 2 本線）・戸の印（壁を直角にまたぐ 40cm の線） */
function doorMarks(lines: Seg[], outline: Vec2[][]): Set<Seg> {
  const out = new Set<Seg>();
  const inside = (p: Vec2) => outline.some((l) => pointInPolygon(p, l));
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    const L = segLen(s);
    if (L >= 370 && L <= 420 && inside(s.a) !== inside(s.b)) out.add(s);
    if (L < 350 || L > 1100) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j];
      if (Math.abs(segLen(t) - L) > 6) continue;
      const pair = (isH(s) && isH(t) && Math.abs(Math.min(s.a.x, s.b.x) - Math.min(t.a.x, t.b.x)) <= 6 && Math.abs(s.a.y - t.a.y) >= 15 && Math.abs(s.a.y - t.a.y) <= 50) || (isV(s) && isV(t) && Math.abs(Math.min(s.a.y, s.b.y) - Math.min(t.a.y, t.b.y)) <= 6 && Math.abs(s.a.x - t.a.x) >= 15 && Math.abs(s.a.x - t.a.x) <= 50);
      if (pair) {
        out.add(s);
        out.add(t);
      }
    }
  }
  return out;
}

export interface TilePatch {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  pitch: number;
}

/**
 * タイルの目地: 縦横とも同じ間隔（25〜65cm）で並ぶ線。目地の線と、タイルの範囲を返す。
 * 外周の線（目地の端が止まる線）は、土間の縁なので残す
 */
export function findTilePatches(lines: Seg[]): { patches: TilePatch[]; joints: Set<Seg> } {
  const joints = new Set<Seg>();
  const patches: TilePatch[] = [];
  const hs = lines.filter((s) => isH(s) && segLen(s) >= 250).map((s) => ({ s, c: (s.a.y + s.b.y) / 2, lo: Math.min(s.a.x, s.b.x), hi: Math.max(s.a.x, s.b.x) }));
  const vs = lines.filter((s) => isV(s) && segLen(s) >= 250).map((s) => ({ s, c: (s.a.x + s.b.x) / 2, lo: Math.min(s.a.y, s.b.y), hi: Math.max(s.a.y, s.b.y) }));
  type L = (typeof hs)[number];
  const over = (a: L, b: L) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
  /** 同じ間隔で並ぶ線の組（3 本以上） */
  const runs = (ls: L[]): { pitch: number; ls: L[] }[] => {
    const out: { pitch: number; ls: L[] }[] = [];
    const sorted = ls.slice().sort((a, b) => a.c - b.c);
    for (const a of sorted)
      for (const b of sorted) {
        const p = b.c - a.c;
        if (p < 250 || p > 650 || over(a, b) < 250) continue;
        const run = [a, b];
        for (let k = 2; k < 60; k++) {
          const q = sorted.filter((t) => Math.abs(t.c - (a.c + p * k)) <= 12 && run.some((r) => over(r, t) >= 200));
          if (!q.length) break;
          run.push(...q);
        }
        if (new Set(run.map((r) => Math.round(r.c / 20))).size >= 3) out.push({ pitch: p, ls: run });
      }
    return out.sort((a, b) => b.ls.length - a.ls.length);
  };
  const hr = runs(hs);
  const vr = runs(vs);
  const test = (major: L[], minor: L[], pitch: number, majorIsH: boolean) => {
    // もう一方の向きに、同じ間隔の線が 2 本以上、並びの範囲と交わっているか
    const lo = Math.min(...major.map((l) => l.c));
    const hi = Math.max(...major.map((l) => l.c));
    const cross = minor.filter((m) => m.lo < hi - 50 && m.hi > lo + 50 && major.some((l) => m.c > l.lo - 20 && m.c < l.hi + 20));
    const ok = cross.filter((m) => cross.some((o) => o !== m && Math.abs(Math.abs(o.c - m.c) - pitch) <= 15));
    if (new Set(ok.map((m) => Math.round(m.c / 20))).size < 2) return;
    // 目地は、どちらの向きの線も途中で十字に交わる（段の線は両端で止まるだけ。段と段の脇の線を目地と取り違えない）
    const plus = ok.filter((m) => new Set(major.filter((l) => m.c > l.lo + 60 && m.c < l.hi - 60 && l.c > m.lo + 60 && l.c < m.hi - 60).map((l) => Math.round(l.c / 20))).size >= 2);
    if (new Set(plus.map((m) => Math.round(m.c / 20))).size < 2) return;
    const range = (own: L[], other: L[]) => [Math.min(...own.map((l) => l.lo), ...other.map((l) => l.c)), Math.max(...own.map((l) => l.hi), ...other.map((l) => l.c))];
    const [a0, a1] = range(major, ok);
    const [b0, b1] = range(ok, major);
    const pt: TilePatch = majorIsH ? { minX: a0, maxX: a1, minY: b0, maxY: b1, pitch } : { minX: b0, maxX: b1, minY: a0, maxY: a1, pitch };
    if (patches.some((q) => Math.min(q.maxX, pt.maxX) > Math.max(q.minX, pt.minX) && Math.min(q.maxY, pt.maxY) > Math.max(q.minY, pt.minY))) return;
    patches.push(pt);
    const c0 = majorIsH ? pt.minY : pt.minX;
    const c1 = majorIsH ? pt.maxY : pt.maxX;
    for (const l of major) if (l.c > c0 + 60 && l.c < c1 - 60) joints.add(l.s);
    const d0 = majorIsH ? pt.minX : pt.minY;
    const d1 = majorIsH ? pt.maxX : pt.maxY;
    for (const l of ok) if (l.c > d0 + 60 && l.c < d1 - 60) joints.add(l.s);
  };
  for (const r of hr) test(r.ls, vs, r.pitch, true);
  for (const r of vr) test(r.ls, hs, r.pitch, false);
  return { patches, joints };
}

/** 文字で途切れた線（線の上に文字を書くと、CAD は文字の所だけ線を抜く）をつなぐ */
function joinAcrossText(lines: Seg[], texts: StepText[]): Seg[] {
  const out: Seg[] = [];
  for (const horiz of [true, false]) {
    const c = (s: Seg) => (horiz ? (s.a.y + s.b.y) / 2 : (s.a.x + s.b.x) / 2);
    const lo = (s: Seg) => (horiz ? Math.min(s.a.x, s.b.x) : Math.min(s.a.y, s.b.y));
    const hi = (s: Seg) => (horiz ? Math.max(s.a.x, s.b.x) : Math.max(s.a.y, s.b.y));
    const ls = lines.filter(horiz ? isH : isV).sort((a, b) => lo(a) - lo(b));
    const done = new Set<Seg>();
    for (const s0 of ls) {
      if (done.has(s0)) continue;
      let s = s0;
      for (;;) {
        const t = ls.find((q) => q !== s0 && !done.has(q) && Math.abs(c(q) - c(s)) <= 3 && Math.abs(q.width - s.width) < 0.02 && lo(q) - hi(s) > 20 && lo(q) - hi(s) <= 600);
        if (!t) break;
        const m = (hi(s) + lo(t)) / 2;
        const half = (lo(t) - hi(s)) / 2;
        const onText = texts.some((q) => {
          const z = q.size ?? 250;
          const w = (q.str.length * z) / 2 + z;
          const upright = Math.abs(Math.sin(q.angle ?? 0)) > 0.7;
          const [hx, hy] = upright ? [z, w] : [w, z];
          return Math.abs((horiz ? q.x : q.y) - m) <= half && Math.abs((horiz ? q.y : q.x) - c(s)) <= (horiz ? hy : hx);
        });
        if (!onText) break;
        done.add(t);
        s = horiz ? { ...s, a: { x: lo(s), y: c(s) }, b: { x: hi(t), y: c(s) } } : { ...s, a: { x: c(s), y: lo(s) }, b: { x: c(s), y: hi(t) } };
      }
      out.push(s);
    }
  }
  return [...out, ...lines.filter((s) => !isH(s) && !isV(s))];
}

/** 四角の輪郭を線の束から探し、部分的に重なる 2 つの四角のうち、建物から遠い方の、重なりの中に入る線を消す（上の段の下に隠れる線） */
function dropHiddenEdges(lines: Seg[], distToHouse: (p: Vec2) => number): Seg[] {
  type Box = { x0: number; x1: number; y0: number; y1: number };
  const boxes: Box[] = [];
  const vs = lines.filter(isV).map((s) => ({ x: s.a.x, y0: Math.min(s.a.y, s.b.y), y1: Math.max(s.a.y, s.b.y) }));
  const hs = lines.filter(isH).map((s) => ({ y: s.a.y, x0: Math.min(s.a.x, s.b.x), x1: Math.max(s.a.x, s.b.x) }));
  const covH = (y: number, x0: number, x1: number) => {
    const iv = hs.filter((h) => Math.abs(h.y - y) <= 6 && h.x1 > x0 && h.x0 < x1).sort((a, b) => a.x0 - b.x0);
    let cur = x0;
    let miss = 0;
    for (const h of iv) {
      if (h.x0 > cur) miss += h.x0 - cur;
      cur = Math.max(cur, h.x1);
    }
    return miss + Math.max(0, x1 - cur) <= 200;
  };
  for (let i = 0; i < vs.length; i++)
    for (let j = 0; j < vs.length; j++) {
      const a = vs[i];
      const b = vs[j];
      const dx = b.x - a.x;
      const dy = a.y1 - a.y0;
      if (dx < TREAD_MIN || Math.abs(a.y0 - b.y0) > 6 || Math.abs(a.y1 - b.y1) > 6 || dy < TREAD_MIN) continue;
      if (Math.min(dx, dy) > TREAD_MAX) continue;
      if (covH(a.y0, a.x, b.x) && covH(a.y1, a.x, b.x)) boxes.push({ x0: a.x, x1: b.x, y0: a.y0, y1: a.y1 });
    }
  const mid = (b: Box) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
  const cuts: { b: Box; far: Box }[] = [];
  for (const p of boxes)
    for (const q of boxes) {
      if (p === q) continue;
      const ox = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
      const oy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
      if (ox < 60 || oy < 60) continue;
      // 片方が片方に含まれる・同じ幅で並ぶ（複合の四角）は、重なりではない
      const inIt = (a: Box, b: Box) => a.x0 >= b.x0 - 8 && a.x1 <= b.x1 + 8 && a.y0 >= b.y0 - 8 && a.y1 <= b.y1 + 8;
      if (inIt(p, q) || inIt(q, p)) continue;
      const lon = Math.max(p.x1 - p.x0, p.y1 - p.y0) >= 1500;
      if (!lon) continue;
      if (distToHouse(mid(p)) < distToHouse(mid(q)) - 60) cuts.push({ b: p, far: q });
    }
  if (!cuts.length) return lines;
  const out: Seg[] = [];
  for (const s of lines) {
    let rest: Seg[] = [s];
    for (const { b, far } of cuts) {
      rest = rest.flatMap((t) => {
        const h = isH(t);
        const v = isV(t);
        if (!h && !v) return [t];
        const c = h ? t.a.y : t.a.x;
        const [c0, c1] = h ? [b.y0, b.y1] : [b.x0, b.x1];
        if (c <= c0 + 8 || c >= c1 - 8) return [t];
        // 遠い方の四角の縁の線だけ
        const onFar = h ? Math.abs(c - far.y0) <= 6 || Math.abs(c - far.y1) <= 6 : Math.abs(c - far.x0) <= 6 || Math.abs(c - far.x1) <= 6;
        if (!onFar) return [t];
        const lo = h ? Math.min(t.a.x, t.b.x) : Math.min(t.a.y, t.b.y);
        const hi = h ? Math.max(t.a.x, t.b.x) : Math.max(t.a.y, t.b.y);
        const [b0, b1] = h ? [Math.max(b.x0, far.x0), Math.min(b.x1, far.x1)] : [Math.max(b.y0, far.y0), Math.min(b.y1, far.y1)];
        const mk = (u: number, w: number): Seg => (h ? { ...t, a: { x: u, y: c }, b: { x: w, y: c } } : { ...t, a: { x: c, y: u }, b: { x: c, y: w } });
        return [...(b0 - lo > 5 ? [mk(lo, Math.min(hi, b0))] : []), ...(hi - b1 > 5 ? [mk(Math.max(lo, b1), hi)] : [])].filter((q) => segLen(q) > 5);
      });
    }
    out.push(...rest);
  }
  return out;
}

export function readExteriorSteps(floor: Floor, segs: Seg[], texts: StepText[], siteEdges: Pick<SiteEdge, 'a' | 'b'>[] = [], shift: Vec2 = { x: 0, y: 0 }, fences: ExteriorFence[] = []): ExteriorSteps {
  const none: ExteriorSteps = { steps: [] };
  if ((globalThis as { __NO_EXT_STEPS?: boolean }).__NO_EXT_STEPS || !floor.outline.length) return none;
  const mv = (p: Vec2) => ({ x: p.x + shift.x, y: p.y + shift.y });
  const bb = bboxOf(floor.outline.flat());
  const x0 = bb.minX - REACH;
  const y0 = bb.minY - REACH;
  const W = Math.ceil((bb.maxX - bb.minX + REACH * 2) / RES);
  const H = Math.ceil((bb.maxY - bb.minY + REACH * 2) / RES);
  if (W * H > 1.6e6) return none;
  const cellOf = (p: Vec2) => {
    const i = Math.floor((p.x - x0) / RES);
    const j = Math.floor((p.y - y0) / RES);
    return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i;
  };
  const inside = (p: Vec2) => floor.outline.some((l) => pointInPolygon(p, l));
  const toOutline = (p: Vec2) => {
    let d = Infinity;
    for (const l of floor.outline) for (let i = 0; i < l.length; i++) d = Math.min(d, distPointSegment(p, l[i], l[(i + 1) % l.length]));
    return d;
  };

  // ---- 仕切りになる線（実線・外形の外・縦横の線と、両端がほかの線に当たる斜めの線）----
  const seen = new Set<string>();
  let lines: Seg[] = [];
  for (const s0 of segs) {
    if (s0.dashed || s0.source !== 'stroke') continue;
    const s = { ...s0, a: mv(s0.a), b: mv(s0.b) };
    const L = segLen(s);
    if (L < 150) continue;
    if (Math.max(s.a.x, s.b.x) < x0 || Math.min(s.a.x, s.b.x) > x0 + W * RES || Math.max(s.a.y, s.b.y) < y0 || Math.min(s.a.y, s.b.y) > y0 + H * RES) continue;
    const k = [s.a, s.b].map((p) => `${Math.round(p.x / 3)},${Math.round(p.y / 3)}`).sort().join('/');
    if (seen.has(k)) continue;
    seen.add(k);
    const ps = [0, 0.25, 0.5, 0.75, 1].map((t) => ({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }));
    // 建物の中の線・壁の線
    if (ps.every((p) => inside(p) || toOutline(p) < SKIN + 30)) continue;
    // 敷地の境界の線
    if (siteEdges.some((e) => distPointSegment(ps[0], e.a, e.b) < 40 && distPointSegment(ps[4], e.a, e.b) < 40)) continue;
    lines.push(s);
  }
  const marks = doorMarks(lines, floor.outline);
  lines = lines.filter((s) => !marks.has(s));
  lines = joinAcrossText(lines, texts.map((t) => ({ ...t, ...mv(t) })));
  let straight = lines.filter((s) => isH(s) || isV(s));
  const wallAt = (p: Vec2) => toOutline(p) <= SKIN + 30 || floor.walls.some((w) => distPointSegment(p, w.a, w.b) <= w.thickness / 2 + 40) || fences.some((w) => distPointSegment(p, w.a, w.b) <= w.thickness / 2 + 40);
  const meets = (p: Vec2, me: Seg) => straight.some((s) => s !== me && distPointSegment(p, s.a, s.b) <= 40) || wallAt(p);
  // 両端がどこにも当たらない線は、引出し線・寸法の線。土間の縁ではない
  straight = straight.filter((s) => meets(s.a, s) || meets(s.b, s));
  const touches = (p: Vec2) => straight.some((s) => distPointSegment(p, s.a, s.b) <= 40);
  lines = [...straight, ...lines.filter((s) => !isH(s) && !isV(s) && segLen(s) >= 500 && touches(s.a) && touches(s.b))];
  const { patches, joints } = findTilePatches(lines);
  lines = lines.filter((s) => !joints.has(s));
  const dims = dimensionLines(lines);
  lines = dropHiddenEdges(lines, toOutline);

  // ---- 升目 ----
  const HOUSE = 1;
  const LINE = 2;
  /** 壁の面の外の細い帯（建物の側に数えるが、角を回った隣の囲いは越えて見る） */
  const EDGE = 3;
  const house = new Uint8Array(W * H);
  for (const l of floor.outline) {
    // 外形の中と、外形の線から SKIN まで
    const lb = bboxOf(l);
    for (let j = Math.max(0, Math.floor((lb.minY - 200 - y0) / RES)); j < Math.min(H, (lb.maxY + 200 - y0) / RES); j++)
      for (let i = Math.max(0, Math.floor((lb.minX - 200 - x0) / RES)); i < Math.min(W, (lb.maxX + 200 - x0) / RES); i++) {
        const p = { x: x0 + (i + 0.5) * RES, y: y0 + (j + 0.5) * RES };
        if (pointInPolygon(p, l)) house[j * W + i] = HOUSE;
        else for (let k = 0; k < l.length; k++) if (distPointSegment(p, l[k], l[(k + 1) % l.length]) <= SKIN) house[j * W + i] = EDGE;
      }
  }
  // 外形の外に立つ壁（袖壁・門の壁・塀）
  for (const w of [...floor.walls, ...fences]) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const t = w.thickness / 2;
    for (let s = 0; s <= L; s += RES / 2)
      for (let o = -t; o <= t; o += RES / 2) {
        const u = L > 0 ? { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L } : { x: 1, y: 0 };
        const c = cellOf({ x: w.a.x + u.x * s - u.y * o, y: w.a.y + u.y * s + u.x * o });
        if (c >= 0) house[c] = HOUSE;
      }
  }
  const draw = (g: Uint8Array, s: Seg) => {
    const L = segLen(s);
    const n = Math.max(1, Math.ceil(L / (RES / 2)));
    let last = -1;
    for (let k = 0; k <= n; k++) {
      const c = cellOf({ x: s.a.x + ((s.b.x - s.a.x) * k) / n, y: s.a.y + ((s.b.y - s.a.y) * k) / n });
      if (c < 0) continue;
      if (!g[c]) g[c] = LINE;
      // 斜めの線: 角でつながった升目から漏れないように、横の升目も埋める
      if (last >= 0 && last !== c && Math.floor(last / W) !== Math.floor(c / W) && last % W !== c % W) {
        const side = Math.floor(last / W) * W + (c % W);
        if (!g[side]) g[side] = LINE;
      }
      last = c;
    }
  };
  const gridOf = (ls: Seg[]) => {
    const g = house.slice();
    for (const s of ls) draw(g, s);
    const lab = new Int32Array(W * H).fill(-1);
    // 仕切りまでの距離（升目の数。八近傍の近似）
    const dt = new Float32Array(W * H);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const c = j * W + i;
        if (g[c]) continue;
        let d = i && j ? Math.min(dt[c - 1] + 1, dt[c - W] + 1, dt[c - W - 1] + 1.414) : 99;
        if (i < W - 1 && j) d = Math.min(d, dt[c - W + 1] + 1.414);
        dt[c] = d;
      }
    for (let j = H - 1; j >= 0; j--)
      for (let i = W - 1; i >= 0; i--) {
        const c = j * W + i;
        if (g[c]) continue;
        let d = dt[c];
        if (i < W - 1) d = Math.min(d, dt[c + 1] + 1);
        if (j < H - 1) d = Math.min(d, dt[c + W] + 1);
        if (i < W - 1 && j < H - 1) d = Math.min(d, dt[c + W + 1] + 1.414);
        if (i && j < H - 1) d = Math.min(d, dt[c + W - 1] + 1.414);
        dt[c] = d;
      }
    const comps: Comp[] = [];
    const st: number[] = [];
    for (let c0 = 0; c0 < W * H; c0++) {
      if (g[c0] || lab[c0] >= 0) continue;
      const cp: Comp = { id: comps.length, first: c0, n: 0, open: false, thick: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      st.push(c0);
      lab[c0] = cp.id;
      while (st.length) {
        const c = st.pop()!;
        const i = c % W;
        const j = (c / W) | 0;
        cp.n++;
        cp.thick = Math.max(cp.thick, dt[c]);
        cp.minX = Math.min(cp.minX, i);
        cp.maxX = Math.max(cp.maxX, i);
        cp.minY = Math.min(cp.minY, j);
        cp.maxY = Math.max(cp.maxY, j);
        if (!i || !j || i === W - 1 || j === H - 1) {
          cp.open = true;
          continue;
        }
        for (const q of [c - 1, c + 1, c - W, c + W])
          if (!g[q] && lab[q] < 0) {
            lab[q] = cp.id;
            st.push(q);
          }
      }
      cp.thick = Math.max(RES, (cp.thick * 2 - 1) * RES);
      comps.push(cp);
    }
    return { g, lab, comps };
  };
  const main = gridOf(lines.filter((s) => !dims.has(s)));
  let full: ReturnType<typeof gridOf> | null = null;

  // ---- 記号・文字 ----
  const cars = floor.exterior?.cars ?? [];
  const ramps = texts.filter((t) => /スロ-?ープ|スロープ/.test(normalizeText(t.str))).map((t) => mv(t));

  /** 升目ごとの割り当て: 0 = なし、1.. = parts の番号 + 1 */
  const own = new Int32Array(W * H);
  interface Part {
    kind: ExteriorStep['kind'];
    top: number;
    low: number;
    /** スロープの下る向き */
    dir?: Vec2;
    /** 土間から数えた段の番号（段だけ） */
    depth: number;
    /** スロープの先の踊り場。ここから先へは土間を広げない（段だけ） */
    landing?: boolean;
    for: 'door' | 'window';
    box: Comp;
    /** ほかの段に合わせて消えた */
    gone?: boolean;
  }
  const parts: Part[] = [];
  const area = (cp: Comp) => (cp.n * RES * RES) / 1e6;
  const usable = (cp: Comp, lab: Int32Array) => !cp.open && !cars.some((c) => { const k = cellOf({ x: c.x, y: c.y }); return k >= 0 && lab[k] === cp.id; });
  const claim = (lab: Int32Array, id: number, part: Part) => {
    parts.push(part);
    for (let c = 0; c < own.length; c++) if (lab[c] === id && !own[c]) own[c] = parts.length;
    return parts.length;
  };
  /** part の縁を越えた隣の囲い（線 1〜2 升の向こう）と、接する長さ (mm)・向き */
  const around = (pi: number) => {
    const out = new Map<number, { len: number; dx: number; dy: number }>();
    for (let c = 0; c < own.length; c++) {
      if (own[c] !== pi) continue;
      for (const [d, dx, dy] of [[1, 1, 0], [-1, -1, 0], [W, 0, 1], [-W, 0, -1]] as const) {
        if (own[c + d] === pi) continue;
        for (let k = 1; k <= 4; k++) {
          const q = c + d * k;
          if (q < 0 || q >= own.length || main.g[q] === HOUSE || own[q] === pi) break; // 壁の向こうへは越えない
          const l = main.lab[q];
          if (l < 0) continue;
          if (main.comps[l].thick < 120 && !own[q]) continue; // 二重の線の間
          if (own[q]) break;
          const e = out.get(l) ?? { len: 0, dx: 0, dy: 0 };
          e.len += RES;
          e.dx += dx;
          e.dy += dy;
          out.set(l, e);
          break;
        }
      }
    }
    return out;
  };

  // ---- 入口: 外へ出る戸と、床までの窓 ----
  const wallOf = new Map(floor.walls.map((w) => [w.id, w]));
  const starts: { p: Vec2; for: 'door' | 'window'; along: Vec2; w: number }[] = [];
  for (const o of floor.openings) {
    const w = wallOf.get(o.wallId);
    if (!w || !w.exterior) continue;
    const door = o.kind === 'door' || o.kind === 'entrance' || o.kind === 'sliding';
    const win = o.kind === 'window' && o.sill <= 300 && o.t1 - o.t0 >= 1200;
    if (!door && !win) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (o.t0 + o.t1) / 2;
    for (const sg of [1, -1]) {
      const p = { x: w.a.x + u.x * t - u.y * sg * (w.thickness / 2 + 220), y: w.a.y + u.y * t + u.x * sg * (w.thickness / 2 + 220) };
      if (inside(p)) continue;
      const rm = floor.rooms.find((r) => pointInPolygon(p, r.polygon));
      if (rm && !(rm.type === 'porch' || rm.type === 'terrace' || rm.type === 'deck')) continue;
      starts.push({ p, for: door ? 'door' : 'window', along: u, w: o.t1 - o.t0 });
    }
  }
  starts.sort((a, b) => (a.for === b.for ? 0 : a.for === 'door' ? -1 : 1));
  const at = (s: (typeof starts)[number], f: number) => cellOf({ x: s.p.x + s.along.x * s.w * f, y: s.p.y + s.along.y * s.w * f });
  for (const s of starts) {
    if ([0, -0.25, 0.25].some((f) => own[at(s, f)] > 0)) {
      const k = own[at(s, 0)] || own[at(s, 0.25)] || own[at(s, -0.25)];
      if (s.for === 'door') parts[k - 1].for = 'door';
      continue;
    }
    const pick = (gr: ReturnType<typeof gridOf>) => {
      for (const f of [0, 0.3, -0.3]) {
        const c = at(s, f);
        if (c < 0) continue;
        // 線の上に当たったら、まわりの升目
        const l = [c, c + 1, c - 1, c + W, c - W].map((q) => gr.lab[q]).find((q) => q >= 0);
        if (l == null) continue;
        const cp = gr.comps[l];
        if (usable(cp, gr.lab) && area(cp) >= 0.8 && area(cp) <= SLAB_MAX_AREA && cp.thick >= SLAB_MIN) return cp;
      }
      return null;
    };
    let gr = main;
    let cp = pick(main);
    if (!cp && s.for === 'door' && dims.size) {
      // 寸法線と重なって描かれた縁（寸法の線を外すと閉じない）: 寸法線も仕切りに数えて見直す。戸の前だけ
      full ??= gridOf(lines);
      cp = pick(full);
      gr = full;
    }
    if (!cp) continue;
    claim(gr.lab, cp.id, { kind: 'slab', top: 1, low: 1, depth: 0, for: s.for, box: cp });
  }
  if (!parts.length) return none;

  // ---- 土間の隣: 続きの土間・スロープ・段 ----
  const hasRamp = (cp: Comp) => ramps.some((t) => { const c = cellOf(t); return c >= 0 && [c, c + W, c - W, c + 2, c - 2, c + 2 * W, c - 2 * W].some((q) => main.lab[q] === cp.id); });
  const queue = parts.map((_, i) => i + 1);
  while (queue.length) {
    const pi = queue.shift()!;
    const P = parts[pi - 1];
    // 1) スロープと、続きの土間（同じ高さ）
    for (const [l, e] of around(pi)) {
      const cp = main.comps[l];
      if (!usable(cp, main.lab)) continue;
      if (hasRamp(cp) && e.len >= 600) {
        const dir = Math.abs(e.dx) > Math.abs(e.dy) ? { x: Math.sign(e.dx), y: 0 } : { x: 0, y: Math.sign(e.dy) };
        const chain = [claim(main.lab, l, { kind: 'ramp', top: P.top, low: 0, dir, depth: 0, for: P.for, box: cp })];
        // 続きのスロープ・その先の踊り場
        let landing = 0;
        for (let k = 0; k < 6 && !landing; k++) {
          const next = [...around(chain[chain.length - 1])].filter(([q, r]) => usable(main.comps[q], main.lab) && r.len >= 600 && (dir.x ? Math.sign(r.dx) === dir.x : Math.sign(r.dy) === dir.y) && main.comps[q].thick >= SLAB_MIN).sort((a, b) => b[1].len - a[1].len)[0];
          if (!next) break;
          const nc = main.comps[next[0]];
          const idx = claim(main.lab, next[0], { kind: hasRamp(nc) ? 'ramp' : 'slab', top: 1, low: 0, dir: hasRamp(nc) ? dir : undefined, depth: 0, for: P.for, box: nc });
          if (hasRamp(nc)) chain.push(idx);
          else {
            landing = idx;
            parts[idx - 1].landing = true;
          }
        }
        const lenOf = (q: number) => (dir.x ? parts[q - 1].box.maxX - parts[q - 1].box.minX : parts[q - 1].box.maxY - parts[q - 1].box.minY) * RES;
        const total = chain.reduce((s, q) => s + lenOf(q), 0);
        const end = landing ? P.top - Math.min(P.top * 0.5, total / RAMP_PITCH / NOMINAL_H) : 0;
        let cur = P.top;
        for (const q of chain) {
          parts[q - 1].top = cur;
          cur -= ((P.top - end) * lenOf(q)) / total;
          parts[q - 1].low = Math.max(0, cur);
        }
        if (landing) {
          parts[landing - 1].top = end;
          parts[landing - 1].low = end;
          queue.push(landing);
        }
      } else if (P.depth === 0 && P.kind === 'slab' && !P.landing && P.for === 'door' && cp.thick >= 800 && area(cp) <= 12) {
        // 玄関の土間に続く、同じくらいの広さの囲い: 同じ高さの土間（L 字の土間を 2 つの四角で描いた図面）。囲いのどこかが建物に付いているものだけ
        let atHouse = 0;
        for (let c = W; c < own.length - W; c++) if (main.lab[c] === l && [c + 3, c - 3, c + 3 * W, c - 3 * W].some((q) => main.g[q] === HOUSE || main.g[q] === EDGE)) atHouse += RES;
        if (atHouse >= 600) queue.push(claim(main.lab, l, { kind: 'slab', top: P.top, low: P.top, depth: 0, for: P.for, box: cp }));
      }
    }
  }
  // 2) 段: 土間から外へ、踏面 1 枚ずつ。ひと続きの段ごとに、段の数で等分する
  const bases = parts.map((p, i) => ({ p, i: i + 1 })).filter((q) => q.p.kind === 'slab');
  const flightOf = new Map<number, number>(); // 踏面 → ひと続きの段の、いちばん上の踏面
  const treadOf = new Map<number, number>(); // part → 上がりきった土間
  let front = bases.map((q) => q.i);
  for (const q of bases) treadOf.set(q.i, q.i);
  for (let depth = 1; depth <= 12 && front.length; depth++) {
    const next: number[] = [];
    // 高い土間から順に（踊り場より先に、玄関の土間の段を取る）
    const cand = front.flatMap((pi) => [...around(pi)].map(([l, e]) => ({ pi, l, e }))).sort((a, b) => b.e.len - a.e.len);
    for (const { pi, l, e } of cand) {
      const cp = main.comps[l];
      if (own[cp.first]) continue;
      if (!usable(cp, main.lab) || cp.thick < TREAD_MIN - RES) continue;
      const P = parts[pi - 1];
      if (cp.thick <= TREAD_MAX) {
        if (e.len < Math.min(340, cp.thick * 1.5)) continue;
      } else {
        // 段の先の広い踏面: 段と同じ幅で続くものだけ（駐輪場・植え込みの囲いを段にしない）
        if (P.kind !== 'tread' || area(cp) > 6) continue;
        const horiz = Math.abs(e.dx) > Math.abs(e.dy);
        // 進む向きに細長い囲い（駐輪場・通路）は、段の続きではない
        const run = horiz ? cp.maxX - cp.minX : cp.maxY - cp.minY;
        const wide = horiz ? cp.maxY - cp.minY : cp.maxX - cp.minX;
        if (run > wide * 1.25) continue;
        const [a0, a1] = horiz ? [cp.minY, cp.maxY] : [cp.minX, cp.maxX];
        const [b0, b1] = horiz ? [P.box.minY, P.box.maxY] : [P.box.minX, P.box.maxX];
        if (Math.abs(a0 - b0) * RES > 160 || Math.abs(a1 - b1) * RES > 160) continue;
      }
      // 反対側が建物に当たる細長い囲い: 戸の前に残った土間の続き（段ではない）
      if (cp.thick <= TREAD_MAX && P.kind === 'slab') {
        let back = 0;
        for (let c = W * 4; c < own.length - W * 4; c++) {
          if (main.lab[c] !== l) continue;
          const d = Math.abs(e.dx) > Math.abs(e.dy) ? Math.sign(e.dx) : Math.sign(e.dy) * W;
          if ([1, 2, 3].some((k) => main.g[c + d * k] === HOUSE || main.g[c + d * k] === EDGE)) back += RES / 3;
        }
        if (back >= e.len * 0.7) {
          const idx = claim(main.lab, l, { kind: 'slab', top: P.top, low: P.top, depth: 0, landing: true, for: P.for, box: cp });
          treadOf.set(idx, idx);
          continue;
        }
      }
      const idx = claim(main.lab, l, { kind: 'tread', top: 0, low: 0, depth, for: parts[treadOf.get(pi)! - 1].for, box: cp });
      treadOf.set(idx, treadOf.get(pi)!);
      flightOf.set(idx, flightOf.get(pi) ?? idx);
      next.push(idx);
    }
    front = next;
  }

  // 同じ段が、上に重ねて描いた線（駐輪場の囲い・昇り降りの矢印）で 2 つに割れているものを 1 枚に戻す
  for (let i = 0; i < parts.length; i++)
    for (let j = 0; j < i; j++) {
      const [p, q] = [parts[i], parts[j]];
      if (p.kind !== 'tread' || q.kind !== 'tread' || p.gone || q.gone || p.depth !== q.depth || treadOf.get(i + 1) !== treadOf.get(j + 1)) continue;
      const row = Math.abs(p.box.minY - q.box.minY) <= 2 && Math.abs(p.box.maxY - q.box.maxY) <= 2 && Math.max(p.box.minX, q.box.minX) - Math.min(p.box.maxX, q.box.maxX) <= 3;
      const col = Math.abs(p.box.minX - q.box.minX) <= 2 && Math.abs(p.box.maxX - q.box.maxX) <= 2 && Math.max(p.box.minY, q.box.minY) - Math.min(p.box.maxY, q.box.maxY) <= 3;
      if (!row && !col) continue;
      const u = { minX: Math.min(p.box.minX, q.box.minX), maxX: Math.max(p.box.maxX, q.box.maxX), minY: Math.min(p.box.minY, q.box.minY), maxY: Math.max(p.box.maxY, q.box.maxY) };
      for (let y = u.minY; y <= u.maxY; y++) for (let x = u.minX; x <= u.maxX; x++) if (own[y * W + x] === i + 1 || !own[y * W + x]) own[y * W + x] = j + 1;
      q.box = { ...q.box, ...u };
      p.gone = true;
    }

  // ---- 高さの割合: ひと続きの段を、段の数で等分する（土間の 1 つ下から、地面の 1 つ上まで）----
  const deepest = new Map<number, number>();
  for (const [i, f] of flightOf) deepest.set(f, Math.max(deepest.get(f) ?? 0, parts[i - 1].depth));
  for (const [i, f] of flightOf) {
    const base = parts[treadOf.get(i)! - 1].top;
    const p = parts[i - 1];
    p.top = p.low = base * (1 - p.depth / (deepest.get(f)! + 1));
  }

  // ---- 輪郭: 升目をたどって、描いてある線の位置に合わせる ----
  const edges = lines.filter((s) => full || !dims.has(s));
  const xs = edges.filter(isV).map((s) => s.a.x);
  const ys = edges.filter(isH).map((s) => s.a.y);
  const snap = (v: number, cs: number[]) => {
    let b = v;
    let d = RES * 1.6;
    for (const c of cs) if (Math.abs(c - v) < d) {
      d = Math.abs(c - v);
      b = c;
    }
    return Math.round(b);
  };
  const grid = new Grid(W, H, RES, x0, y0);
  const hasSteps = new Set<number>([...treadOf].filter(([i, b]) => i !== b).map(([, b]) => b));
  const anySteps = hasSteps.size > 0 || parts.some((p) => p.kind === 'ramp');
  const steps: ExteriorStep[] = [];
  for (let k = 0; k < parts.length; k++) {
    if (parts[k].gone) continue;
    const m = new Uint8Array(W * H);
    for (let c = 0; c < m.length; c++) if (own[c] === k + 1) m[c] = 1;
    // 線の上の升目と、壁の中（壁の芯のあたりまで）へまっすぐ広げる。壁に沿って横へは広げない
    const add: number[] = [];
    for (let c = W * 4; c < m.length - W * 4; c++) {
      if (!m[c]) continue;
      for (const d of [1, -1, W, -W]) for (let r = 1; r <= 3 && !own[c + d * r]; r++) {
        const g = main.g[c + d * r];
        if (g === HOUSE || g === EDGE || (g === LINE && r === 1)) add.push(c + d * r);
        else break;
      }
      for (const d of [W + 1, W - 1, -W + 1, -W - 1]) if (!own[c + d] && main.g[c + d] === LINE) add.push(c + d);
    }
    for (const c of add) m[c] = 1;
    const loop = traceMask(m, grid, RES * 1.3)[0];
    if (!loop) continue;
    const poly = removeCollinear(simplifyClosed(loop.map((q) => ({ x: snap(q.x, xs), y: snap(q.y, ys) })), 30), 1);
    if (poly.length < 3) continue;
    const p = parts[k];
    const mid = { x: x0 + ((p.box.minX + p.box.maxX + 1) / 2) * RES, y: y0 + ((p.box.minY + p.box.maxY + 1) / 2) * RES };
    const tile = patches.some((t) => mid.x > t.minX && mid.x < t.maxX && mid.y > t.minY && mid.y < t.maxY);
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    steps.push({ kind: p.kind, polygon: poly, top: r3(p.top), low: r3(p.low), for: p.for, ...(p.dir ? { dir: p.dir } : {}), ...(p.kind === 'tread' ? { depth: p.depth, of: deepest.get(flightOf.get(k + 1)!)! } : {}), ...(p.kind === 'slab' && p.for === 'door' && !anySteps ? { stepless: true } : {}), ...(tile ? { tile: true } : {}) });
  }
  // 段の無い広い囲い（駐輪場・庭）は、戸の前にあっても土間の高さとは言えない
  const big = (s: ExteriorStep) => s.stepless && Math.abs(polygonArea(s.polygon)) > 12e6;
  return { steps: steps.filter((s) => !big(s)) };
}

/** 1 階に、図面から読んだ外の土間・段（exterior.steps）と塀・門柱（exterior.fences）を付ける。地下・スキャンの図面は読まない（線が画像から拾ったもので、升目が閉じない） */
export function attachDrawnExterior(floors: Floor[], planOf: (f: Floor) => { segs: Seg[]; siteSegs?: Seg[]; texts: StepText[]; siteTexts?: StepText[]; scan?: unknown; loose?: unknown } | undefined, site: SiteData | null | undefined, shift: Vec2): void {
  const f = floors.find((x) => x.level === 1);
  const p = f && planOf(f);
  if (!f || !p || p.scan || p.loose) return;
  const segs = [...p.segs, ...(p.siteSegs ?? [])];
  if (f.exterior?.trees.length) f.exterior = { ...f.exterior, trees: treesOnSite(f.exterior.trees, f.outline, site?.bounds) };
  const fences = readExteriorFences(f, segs, shift, site?.bounds);
  const { steps } = readExteriorSteps(f, segs, [...p.texts, ...(p.siteTexts ?? [])], site?.edges ?? [], shift, fences);
  const lattices = readExteriorLattices(f, segs, shift, site?.bounds);
  if (!steps.length && !fences.length && !lattices.length) return;
  openWallsAtLattices(f, lattices);
  f.exterior = { cars: [], trees: [], ...f.exterior, ...(steps.length ? { steps } : {}), ...(fences.length ? { fences } : {}), ...(lattices.length ? { lattices } : {}) };
}
