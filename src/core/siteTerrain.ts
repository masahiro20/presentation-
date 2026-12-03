/**
 * 敷地の中の地形（傾斜・段）: SiteLevels.terrain の計算（DOM・THREE に依存しない。テストで固定する）
 *
 * 入力は「高さの点」（図面座標 mm と、基準からの高さ mm）と「段」（擁壁・法面の線）だけ。
 *  - 点どうしは三角形でつなぐ（Delaunay）。三角形の外は、いちばん近い外周の辺の高さをそのまま延ばす
 *  - 段（擁壁・石積み）は敷地を横切る線。線の両側の地面は、その側の点だけで別々に補間する（段で高さが飛ぶ）
 *  - 段が法面なら、低い側の 1:1.5 の幅で上の高さからなだらかにつなぐ（高さは飛ばない）
 *  - 設計 GL（建物の地盤）は同じ基準の高さ。3D・日照では GL を y = 0 にするので、使う側は「基準の高さ − GL」で受け取る
 *  - 道路の路面は辺ごとに両端の高さ（側道の坂）。間は直線、辺の外は延ばした所で頭打ち
 * 早い入力の雛形（道路側と奥・雛壇）、設計 GL の候補、今までの SiteLevels（道路・隣地の段差）への同期もここ
 */
import type { BuildingModel, PlanSide, RetainingKind, SiteLevels, SiteTerrain, TerrainPoint, TerrainStep, Vec2 } from './types';

const SIDES: readonly PlanSide[] = ['top', 'right', 'bottom', 'left'];

/** 法面の勾配（高さ 1 に対する水平の長さ） */
export const SLOPE_RUN = 1.5;
/** 建物のまわりに平らにならす幅の既定 (mm)（犬走り・通路） */
export const DEFAULT_PAD_MM = 1000;

// ---------------------------------------------------------------------------
// Delaunay（Bowyer-Watson）と三角形の補間
// ---------------------------------------------------------------------------

interface P3 {
  x: number;
  y: number;
  z: number;
}

/** 点の三角形分割（点の番号の 3 つ組）。3 点未満・一直線なら [] */
export function delaunay(pts: { x: number; y: number }[]): [number, number, number][] {
  const n = pts.length;
  if (n < 3) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const d = Math.max(maxX - minX, maxY - minY, 1) * 20;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const all = [...pts.map((p) => ({ x: p.x, y: p.y })), { x: cx - d, y: cy - d }, { x: cx + d, y: cy - d }, { x: cx, y: cy + d }];
  type Tri = { a: number; b: number; c: number; ox: number; oy: number; r2: number };
  const circ = (a: number, b: number, c: number): Tri => {
    const A = all[a];
    const B = all[b];
    const C = all[c];
    const D = 2 * (A.x * (B.y - C.y) + B.x * (C.y - A.y) + C.x * (A.y - B.y));
    if (Math.abs(D) < 1e-12) return { a, b, c, ox: 0, oy: 0, r2: Infinity };
    const a2 = A.x * A.x + A.y * A.y;
    const b2 = B.x * B.x + B.y * B.y;
    const c2 = C.x * C.x + C.y * C.y;
    const ox = (a2 * (B.y - C.y) + b2 * (C.y - A.y) + c2 * (A.y - B.y)) / D;
    const oy = (a2 * (C.x - B.x) + b2 * (A.x - C.x) + c2 * (B.x - A.x)) / D;
    return { a, b, c, ox, oy, r2: (A.x - ox) ** 2 + (A.y - oy) ** 2 };
  };
  let tris: Tri[] = [circ(n, n + 1, n + 2)];
  for (let i = 0; i < n; i++) {
    const p = all[i];
    const bad: Tri[] = [];
    const keep: Tri[] = [];
    for (const t of tris) ((p.x - t.ox) ** 2 + (p.y - t.oy) ** 2 < t.r2 * (1 + 1e-9) ? bad : keep).push(t);
    // 穴の縁（悪い三角形のうち、ほかの悪い三角形と共有しない辺）
    const edges = new Map<string, [number, number]>();
    for (const t of bad)
      for (const [u, v] of [
        [t.a, t.b],
        [t.b, t.c],
        [t.c, t.a],
      ] as [number, number][]) {
        const k = u < v ? `${u},${v}` : `${v},${u}`;
        if (edges.has(k)) edges.delete(k);
        else edges.set(k, [u, v]);
      }
    tris = keep;
    for (const [u, v] of edges.values()) tris.push(circ(u, v, i));
  }
  return tris
    .filter((t) => t.a < n && t.b < n && t.c < n)
    .filter((t) => {
      const A = pts[t.a];
      const B = pts[t.b];
      const C = pts[t.c];
      return Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) > 1e-6;
    })
    .map((t) => [t.a, t.b, t.c]);
}

/** 点群の高さの面（三角形の中は平面、外は外周の辺の高さを延ばす） */
export interface HeightSurface {
  at(x: number, y: number): number;
}

function segClosest(px: number, py: number, a: P3, b: P3): { d2: number; z: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / L2)) : 0;
  const qx = a.x + dx * t;
  const qy = a.y + dy * t;
  return { d2: (px - qx) ** 2 + (py - qy) ** 2, z: a.z + (b.z - a.z) * t };
}

export function heightSurface(pts: P3[]): HeightSurface {
  if (!pts.length) return { at: () => 0 };
  if (pts.length === 1) return { at: () => pts[0].z };
  const tris = delaunay(pts);
  if (!tris.length) {
    // 一直線（2 点も）: いちばん離れた 2 点を結ぶ線に投影して直線で補間（線の外は端の高さ）
    let a = pts[0];
    let b = pts[1];
    let best = -1;
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const d = (pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2;
        if (d > best) {
          best = d;
          a = pts[i];
          b = pts[j];
        }
      }
    // 線上の点を並べて折れ線にする
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L2 = dx * dx + dy * dy || 1;
    const sorted = pts.map((p) => ({ t: ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2, z: p.z })).sort((p, q) => p.t - q.t);
    return {
      at(x, y) {
        const t = ((x - a.x) * dx + (y - a.y) * dy) / L2;
        if (t <= sorted[0].t) return sorted[0].z;
        for (let i = 1; i < sorted.length; i++) {
          if (t <= sorted[i].t) {
            const s0 = sorted[i - 1];
            const s1 = sorted[i];
            const u = s1.t - s0.t > 1e-9 ? (t - s0.t) / (s1.t - s0.t) : 0;
            return s0.z + (s1.z - s0.z) * u;
          }
        }
        return sorted[sorted.length - 1].z;
      },
    };
  }
  // 外周の辺（1 つの三角形にだけ属する辺）
  const count = new Map<string, [number, number, number]>();
  for (const [a, b, c] of tris)
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as [number, number][]) {
      const k = u < v ? `${u},${v}` : `${v},${u}`;
      const e = count.get(k);
      if (e) e[2]++;
      else count.set(k, [u, v, 1]);
    }
  const hull = [...count.values()].filter((e) => e[2] === 1).map(([u, v]) => [pts[u], pts[v]] as [P3, P3]);
  return {
    at(x, y) {
      for (const [ia, ib, ic] of tris) {
        const A = pts[ia];
        const B = pts[ib];
        const C = pts[ic];
        const det = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
        const l1 = ((B.y - C.y) * (x - C.x) + (C.x - B.x) * (y - C.y)) / det;
        const l2 = ((C.y - A.y) * (x - C.x) + (A.x - C.x) * (y - C.y)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * A.z + l2 * B.z + l3 * C.z;
      }
      let best = Infinity;
      let z = 0;
      for (const [a, b] of hull) {
        const r = segClosest(x, y, a, b);
        if (r.d2 < best) {
          best = r.d2;
          z = r.z;
        }
      }
      return z;
    },
  };
}

// ---------------------------------------------------------------------------
// 段（擁壁・法面）
// ---------------------------------------------------------------------------

/** 点が段の線のどちら側か（+1 / -1）。線の上は +1 */
export function stepSide(s: TerrainStep, x: number, y: number): 1 | -1 {
  const c = (s.b.x - s.a.x) * (y - s.a.y) - (s.b.y - s.a.y) * (x - s.a.x);
  return c >= 0 ? 1 : -1;
}

/** 段の線までの距離 (mm)（線は両方向に延ばしたもの） */
export function stepDistance(s: TerrainStep, x: number, y: number): number {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const L = Math.hypot(dx, dy) || 1;
  return Math.abs(dx * (y - s.a.y) - dy * (x - s.a.x)) / L;
}

/** 線への投影 */
function projectOnStep(s: TerrainStep, x: number, y: number): Vec2 {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = ((x - s.a.x) * dx + (y - s.a.y) * dy) / L2;
  return { x: s.a.x + dx * t, y: s.a.y + dy * t };
}

const isWallStep = (s: TerrainStep) => (s.kind ?? 'rc') !== 'slope';

// ---------------------------------------------------------------------------
// 地形の評価
// ---------------------------------------------------------------------------

/** 地形の評価（高さはすべて基準からの mm） */
export interface TerrainEval {
  /** 自然の地面（段・法面を含む。宅盤のならしは含まない） */
  natural(x: number, y: number): number;
  /** 段で区切られた区画の名前（擁壁の段の両側で違う。法面は区切らない） */
  region(x: number, y: number): string;
  /** その区画の地面を、別の点で評価（区画の面は敷地全体に延ばしてある） */
  naturalIn(region: string, x: number, y: number): number;
  /** 道路の路面（その辺の両端の高さを直線で。辺の外は端の高さ） */
  road(side: PlanSide, x: number, y: number): number;
  /** 隣地の地盤（敷地の縁の自然の地面＋その辺の段差） */
  neighbor(side: PlanSide, x: number, y: number): number;
  glMm: number;
}

/** 敷地の外形（図面座標 mm）の外接枠。道路の両端の位置の基準 */
export interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 辺に沿った位置 0〜1（top/bottom は x、left/right は y） */
export function alongSide(side: PlanSide, ext: Extents, x: number, y: number): number {
  if (side === 'top' || side === 'bottom') return (x - ext.minX) / Math.max(1, ext.maxX - ext.minX);
  return (y - ext.minY) / Math.max(1, ext.maxY - ext.minY);
}

/**
 * 地形を評価する関数を作る。ext は敷地の外接枠（道路の両端の位置に使う）。
 * 段の区画に点が 1 つも無ければ、全部の点で補間する
 */
export function evalTerrain(t: SiteTerrain, ext: Extents): TerrainEval {
  const steps = t.steps ?? [];
  const wallSteps = steps.filter(isWallStep);
  const sig = (x: number, y: number, flip = -1) => wallSteps.map((s, i) => ((i === flip ? -stepSide(s, x, y) : stepSide(s, x, y)) > 0 ? '+' : '-')).join('');
  const allPts: P3[] = t.points.map((p) => ({ x: p.x, y: p.y, z: p.mm }));
  const whole = heightSurface(allPts);
  const groups = new Map<string, HeightSurface>();
  const surfaceOf = (region: string): HeightSurface => {
    let s = groups.get(region);
    if (s) return s;
    const pts = t.points.filter((p) => sig(p.x, p.y) === region).map((p) => ({ x: p.x, y: p.y, z: p.mm }));
    s = pts.length ? heightSurface(pts) : whole;
    groups.set(region, s);
    return s;
  };
  const slopeSteps = steps.filter((s) => !isWallStep(s));
  // 法面の段: 区画は分けず、線の両側の点で別々の面を作る（線のどちら側か）
  const slopeSide = new Map<TerrainStep, { pos: HeightSurface; neg: HeightSurface }>();
  for (const s of slopeSteps) {
    const pos = t.points.filter((p) => stepSide(s, p.x, p.y) > 0).map((p) => ({ x: p.x, y: p.y, z: p.mm }));
    const neg = t.points.filter((p) => stepSide(s, p.x, p.y) < 0).map((p) => ({ x: p.x, y: p.y, z: p.mm }));
    slopeSide.set(s, { pos: pos.length ? heightSurface(pos) : whole, neg: neg.length ? heightSurface(neg) : whole });
  }
  const base = (region: string, x: number, y: number): number => {
    if (!slopeSteps.length) return surfaceOf(region).at(x, y);
    // 法面: 線の上での上側の高さから、低い側へ 1:1.5 でつなぐ。いちばん効く（高い）ものを採る
    let h = surfaceOf(region).at(x, y);
    for (const s of slopeSteps) {
      const sd = slopeSide.get(s)!;
      const side = stepSide(s, x, y);
      const mine = side > 0 ? sd.pos : sd.neg;
      const other = side > 0 ? sd.neg : sd.pos;
      const q = projectOnStep(s, x, y);
      const hMineQ = mine.at(q.x, q.y);
      const hOtherQ = other.at(q.x, q.y);
      if (hOtherQ <= hMineQ + 1) continue;
      // こちらが低い側: 上の縁 hOtherQ から、法面の幅（高さの 1.5 倍）で自分の高さへ
      const L = (hOtherQ - hMineQ) * SLOPE_RUN;
      const d = stepDistance(s, x, y);
      if (d < L) h = hOtherQ + (h - hOtherQ) * (d / L);
    }
    return h;
  };
  const roads = t.roads ?? {};
  return {
    glMm: t.glMm,
    natural: (x, y) => base(sig(x, y), x, y),
    region: (x, y) => sig(x, y),
    naturalIn: (region, x, y) => base(region, x, y),
    road(side, x, y) {
      const r = roads[side];
      if (!r) return 0;
      const u = Math.max(0, Math.min(1, alongSide(side, ext, x, y)));
      return r[0] + (r[1] - r[0]) * u;
    },
    neighbor(side, x, y) {
      // 縁の点（敷地の外接枠の辺へ寄せた点）の自然の地面＋段差
      const cx = Math.max(ext.minX, Math.min(ext.maxX, x));
      const cy = Math.max(ext.minY, Math.min(ext.maxY, y));
      return base(sig(cx, cy), cx, cy) + (t.neighborStepMm?.[side] ?? 0);
    },
  };
}

// ---------------------------------------------------------------------------
// 雛形・候補・同期
// ---------------------------------------------------------------------------

/** 敷地の角（多角形の頂点。無ければ外接枠の 4 隅）と外接枠 */
export function siteCorners(model: BuildingModel, ext: Extents): Vec2[] {
  const poly = model.site?.polygon;
  if (poly && poly.length >= 3) return poly.map((p) => ({ x: p.x, y: p.y }));
  return [
    { x: ext.minX, y: ext.minY },
    { x: ext.maxX, y: ext.minY },
    { x: ext.maxX, y: ext.maxY },
    { x: ext.minX, y: ext.maxY },
  ];
}

/** 道路境界からの奥行 (mm)（道路の辺 → 反対の辺へ） */
export function depthFromRoad(side: PlanSide, ext: Extents, p: Vec2): number {
  if (side === 'top') return p.y - ext.minY;
  if (side === 'bottom') return ext.maxY - p.y;
  if (side === 'left') return p.x - ext.minX;
  return ext.maxX - p.x;
}

/** 敷地の奥行（道路の辺から反対の辺まで mm） */
export function siteDepth(side: PlanSide, ext: Extents): number {
  return side === 'top' || side === 'bottom' ? ext.maxY - ext.minY : ext.maxX - ext.minX;
}

const r10 = (mm: number) => Math.round(mm / 10) * 10;
const CORNER_NAME: Record<string, string> = { tl: '左上の角', tr: '右上の角', br: '右下の角', bl: '左下の角' };

function cornerLabel(p: Vec2, ext: Extents): string {
  const l = p.x - ext.minX < (ext.maxX - ext.minX) / 2;
  const t = p.y - ext.minY < (ext.maxY - ext.minY) / 2;
  return CORNER_NAME[(t ? 't' : 'b') + (l ? 'l' : 'r')];
}

/**
 * 早い入力 ①: 道路側の境界の高さ front と、奥の境界の高さ back（基準からの mm）。敷地の角に、奥行に比例した高さの点を置く
 */
export function presetSlope(model: BuildingModel, ext: Extents, roadSide: PlanSide, frontMm: number, backMm: number): TerrainPoint[] {
  const D = siteDepth(roadSide, ext);
  return siteCorners(model, ext).map((p) => ({ x: r10(p.x), y: r10(p.y), mm: r10(frontMm + (backMm - frontMm) * Math.max(0, Math.min(1, depthFromRoad(roadSide, ext, p) / D))), label: cornerLabel(p, ext) }));
}

/** 道路の辺と平行に、道路境界から depth mm の段の線 */
export function stepParallelToRoad(roadSide: PlanSide, ext: Extents, depthMm: number, kind: RetainingKind): TerrainStep {
  if (roadSide === 'top') return { a: { x: ext.minX, y: ext.minY + depthMm }, b: { x: ext.maxX, y: ext.minY + depthMm }, kind };
  if (roadSide === 'bottom') return { a: { x: ext.minX, y: ext.maxY - depthMm }, b: { x: ext.maxX, y: ext.maxY - depthMm }, kind };
  if (roadSide === 'left') return { a: { x: ext.minX + depthMm, y: ext.minY }, b: { x: ext.minX + depthMm, y: ext.maxY }, kind };
  return { a: { x: ext.maxX - depthMm, y: ext.minY }, b: { x: ext.maxX - depthMm, y: ext.maxY }, kind };
}

/**
 * 早い入力 ②: 雛壇（擁壁で 2 段）。道路側の段 frontMm（道路境界から depth まで）、奥の段 backMm。
 * 角の点に加えて、段の線のすぐ両側の両端にも点を置く（それぞれの段が平らになる）
 */
export function presetTerrace(model: BuildingModel, ext: Extents, roadSide: PlanSide, frontMm: number, backMm: number, depthMm: number, kind: RetainingKind): { points: TerrainPoint[]; steps: TerrainStep[] } {
  const step = stepParallelToRoad(roadSide, ext, depthMm, kind);
  const pts: TerrainPoint[] = siteCorners(model, ext).map((p) => ({ x: r10(p.x), y: r10(p.y), mm: r10(depthFromRoad(roadSide, ext, p) < depthMm ? frontMm : backMm), label: cornerLabel(p, ext) }));
  const off = 100;
  const dir = roadSide === 'top' ? { x: 0, y: 1 } : roadSide === 'bottom' ? { x: 0, y: -1 } : roadSide === 'left' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  for (const e of [step.a, step.b]) {
    pts.push({ x: r10(e.x - dir.x * off), y: r10(e.y - dir.y * off), mm: r10(frontMm), label: '段の下' });
    pts.push({ x: r10(e.x + dir.x * off), y: r10(e.y + dir.y * off), mm: r10(backMm), label: '段の上' });
  }
  return { points: pts, steps: [step] };
}

/** 1 階の外形の外接枠（図面座標 mm）。無ければ null */
export function buildingBox(model: BuildingModel): Extents | null {
  const f1 = model.floors.slice().sort((a, b) => a.level - b.level)[0];
  const pts = (f1?.outline ?? []).flat();
  if (pts.length < 3) return null;
  return { minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) };
}

/** 設計 GL の候補（基準からの mm、50 mm 刻み） */
export interface GlCandidates {
  /** 建物の位置の自然の地面の平均 */
  average: number;
  /** 建物の位置でいちばん低い所（道路側を掘り込む・ビルトインガレージ） */
  low: number;
  /** 建物の位置でいちばん高い所（盛り土で上げる） */
  high: number;
  /** 前面道路の路面（建物の前） */
  road: number;
}

export function glCandidates(t: SiteTerrain, model: BuildingModel, ext: Extents, roadSide: PlanSide | null): GlCandidates {
  const ev = evalTerrain(t, ext);
  const b = buildingBox(model) ?? ext;
  const vals: number[] = [];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) vals.push(ev.natural(b.minX + ((b.maxX - b.minX) * i) / 4, b.minY + ((b.maxY - b.minY) * j) / 4));
  const r50 = (mm: number) => Math.round(mm / 50) * 50;
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return { average: r50(avg), low: r50(Math.min(...vals)), high: r50(Math.max(...vals)), road: r50(roadSide ? ev.road(roadSide, cx, cy) : 0) };
}

/** 地形の高低差（敷地の中の最高 − 最低 mm） */
export function terrainRelief(t: SiteTerrain, ext: Extents): number {
  const ev = evalTerrain(t, ext);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i <= 8; i++)
    for (let j = 0; j <= 8; j++) {
      const h = ev.natural(ext.minX + ((ext.maxX - ext.minX) * i) / 8, ext.minY + ((ext.maxY - ext.minY) * j) / 8);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  return Number.isFinite(hi - lo) ? hi - lo : 0;
}

/** 辺の中点 */
export function sideMid(side: PlanSide, ext: Extents): Vec2 {
  if (side === 'top') return { x: (ext.minX + ext.maxX) / 2, y: ext.minY };
  if (side === 'bottom') return { x: (ext.minX + ext.maxX) / 2, y: ext.maxY };
  if (side === 'left') return { x: ext.minX, y: (ext.minY + ext.maxY) / 2 };
  return { x: ext.maxX, y: (ext.minY + ext.maxY) / 2 };
}

/**
 * 地形から、今までの SiteLevels の値（GL からの道路の路面・辺ごとの隣地の地盤）を作り直す。
 * 資金計画の擁壁の数量・日照の周辺建物の足元・説明の文が、地形を入れた後もそのまま使える
 */
export function syncLevelsFromTerrain(lv: SiteLevels, ext: Extents, roadSide: PlanSide | null): void {
  const t = lv.terrain;
  if (!t) return;
  const ev = evalTerrain(t, ext);
  const gl = t.glMm;
  const r50 = (mm: number) => Math.round(mm / 50) * 50;
  if (roadSide) {
    const m = sideMid(roadSide, ext);
    const r = r50(ev.road(roadSide, m.x, m.y) - gl);
    if (r) lv.roadMm = r;
    else delete lv.roadMm;
  }
  const nb: Partial<Record<PlanSide, number>> = {};
  for (const s of SIDES) {
    if (s === roadSide) continue;
    const m = sideMid(s, ext);
    // 角地の側道は、路面の高さを隣地の地盤として扱う（周辺建物の足元・数量）
    const v = r50((t.roads?.[s] ? ev.road(s, m.x, m.y) : ev.neighbor(s, m.x, m.y)) - gl);
    if (v) nb[s] = v;
  }
  if (Object.keys(nb).length) lv.neighborMm = nb;
  else delete lv.neighborMm;
}

/** 地形の説明（確認用の数行） */
export function terrainSummary(t: SiteTerrain, ext: Extents, roadSide: PlanSide | null): string[] {
  const ev = evalTerrain(t, ext);
  const m = (mm: number) => `${mm >= 0 ? '+' : '−'}${(Math.abs(mm) / 1000).toFixed(2)} m`;
  const out: string[] = [];
  const relief = terrainRelief(t, ext);
  if (roadSide) {
    const D = siteDepth(roadSide, ext);
    const front = sideMid(roadSide, ext);
    const opp: PlanSide = roadSide === 'top' ? 'bottom' : roadSide === 'bottom' ? 'top' : roadSide === 'left' ? 'right' : 'left';
    const back = sideMid(opp, ext);
    const hf = ev.natural(front.x, front.y);
    const hb = ev.natural(back.x, back.y);
    out.push(`敷地の高さ: 道路側 ${m(hf)} → 奥 ${m(hb)}（奥行 ${(D / 1000).toFixed(1)} m、高低差 ${(relief / 1000).toFixed(2)} m）`);
  } else out.push(`敷地の中の高低差 ${(relief / 1000).toFixed(2)} m`);
  out.push(`設計 GL（建物の地盤）${m(t.glMm)}`);
  for (const s of t.steps ?? []) out.push(`段: ${s.kind === 'slope' ? '法面' : s.kind === 'stone' ? '石積み' : 'RC 擁壁'}（敷地を横切る線）`);
  return out;
}

/** 地形が入っているか（点が 1 つ以上） */
export function hasTerrain(lv?: SiteLevels): boolean {
  return !!lv?.terrain && lv.terrain.points.length > 0;
}

/**
 * 傾斜地で駐車場を道路の高さに下げるか: 明示の指定（parkingAtRoad の true／false）があればそれ、
 * 無ければ「建物の地盤が前面道路より 90 cm 以上高い」とき下げる（車が道路から入れない台地にしない）
 */
export function parkingAtRoadOf(lv: SiteLevels | undefined, ext: Extents, roadSide: PlanSide | null): boolean {
  if (!lv) return false;
  if (lv.parkingAtRoad != null) return lv.parkingAtRoad;
  const t = lv.terrain;
  if (!t?.points.length || !roadSide) return false;
  const ev = evalTerrain(t, ext);
  const m = sideMid(roadSide, ext);
  return t.glMm - ev.road(roadSide, m.x, m.y) >= 900;
}
