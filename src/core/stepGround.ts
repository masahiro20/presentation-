/**
 * 高低差・地形のある敷地と、地下のある家の、玄関まわりの土間と段の高さ（DOM・3D に依存しない。3D・外構・要確認で同じ結果を使う）。
 *
 * 平地の家は「1 階の床の少し下から GL まで」を段の数で割れば足りる。ここでは、段の足元の地面が GL とは限らないので、次の順に決める:
 *  1. 足元の地面の高さ = 段を下りきった所の地形（宅盤の中なら GL、道路の際なら路面）。土間からの高低差を図面の段の数で割り、
 *     1 段が 75〜220mm に入れば、図面のとおりに立てる
 *  2. 入らなければ、足元を GL の宅盤（敷地をならした高さ）にして同じように見る
 *  3. それでも合わないとき、無理な蹴上にはしない:
 *     - 段が余る（高低差が小さい）→ 上から要る段だけ立てる
 *     - 段が足りない → 標準の踏面（300）を足す。足元に余地があれば外へ、道路の際なら土間の側へ。足すのは図面の段の 1/3 まで
 *     - どれも合わない → 段は立てず、土間だけを図面の形で立てる
 *  4. 車路・車庫の口・ドライエリアに掛かる段は立てない
 * どれを採ったかは StepPlan.notes に残し、「要確認」に出す（core/exteriorUnknown.ts）。
 * globalThis.__NO_SLOPE_STEPS = true で立てない（元の動き: 標準のポーチ）。
 */
import { BASEMENT_APRON_DROP_MM, basementShape, basementTerrain, groundFloorOf, hasBasement, sideVec, type BasementShape } from './basement';
import { bboxOf, interiorPoint, pointInPolygon, polygonArea } from './geometry';
import { polygonMinusPolygons } from './polyMinus';
import { polygonToRects, type Rect } from './rects';
import { DEFAULT_PAD_MM, SLOPE_RUN, evalTerrain, type Extents } from './siteTerrain';
import type { BuildingModel, ExteriorStep, Floor, PlanSide, SiteLevels, Vec2 } from './types';

/** 戸の下端から土間までの下がり・標準の踏面の奥行・段の下の平らな所の奥行 (mm) */
const DROP = 30;
const TREAD = 300;
const LANDING = 900;
/** 図面の段の数で割った 1 段の高さとして受け入れる範囲、段を足す・減らすときの目標の上限 (mm) */
export const RISE_MIN = 75;
export const RISE_MAX = 220;
const RISE_GOOD = 210;
/** スロープの勾配の上限 */
const RAMP_MAX = 1 / 6;
/** 段の先から敷地の際までがこれより短ければ、足元は道路の路面 (mm) */
const AT_ROAD = 1200;
/** 宅盤: 地下のある家で、1 階だけが載る所・玄関の前をならす幅（scene/basementGround.ts と同じ） */
const BASEMENT_PAD = 600;
const ENTRANCE_PAD = 1600;

export interface GroundedStep {
  kind: 'slab' | 'tread' | 'ramp';
  /** 図面座標 mm */
  poly: Vec2[];
  /** 上の面の高さ（GL からの mm）。スロープは高い側・低い側 */
  y: number;
  low: number;
  /** 側面の下の端（地面より下） */
  base: number;
  dir?: Vec2;
  for: 'door' | 'window';
  last: boolean;
}

/** 段の足元 */
export interface StepFoot {
  /** 下りる辺の真ん中・外向き・幅 */
  at: Vec2;
  out: Vec2;
  width: number;
  /** 足元の地面（GL からの mm） */
  y: number;
  /** 段の下の平らな所 */
  landing: Rect;
  atRoad: boolean;
  for: 'door' | 'window';
}

export interface StepNote {
  /** drawn = 図面の段の数のまま／fewer = 上から要る段だけ／more = 標準の踏面を足した／none = 段は立てない／blocked = 車路・車庫の前なので立てない */
  kind: 'drawn' | 'fewer' | 'more' | 'none' | 'blocked';
  for: 'door' | 'window';
  /** 図面の段の数（蹴上の数。線が無ければ 0）・立てた段の数 */
  drawn: number;
  built: number;
  /** 土間から足元までの高低差・1 段の高さ (mm)。スロープだけなら rise は 0 */
  diff: number;
  rise: number;
  foot: 'road' | 'gl' | 'ground';
}

export interface StepPlan {
  solids: GroundedStep[];
  /** 地面をこの高さまで下げる所（段・土間が埋まらないように） */
  digs: { r: Rect; y: number }[];
  feet: StepFoot[];
  notes: StepNote[];
  /** 土間の高さ（GL からの mm） */
  top: number;
  /** 地盤の高さの根拠: 地下の形から置いた仮の地形／標高データ／入力 */
  source: 'basement' | 'dem' | 'input';
}

type Bump = (p: Vec2) => boolean;
const grow = (r: Rect, d: number): Rect => ({ minX: r.minX - d, minY: r.minY - d, maxX: r.maxX + d, maxY: r.maxY + d });
const has = (r: Rect, p: Vec2) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
const boxOf = (p: Vec2[]): Rect => { const b = bboxOf(p); return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }; };
const areaOf = (r: Rect) => (r.maxX - r.minX) * (r.maxY - r.minY);
const along = (p: Vec2, d: Vec2, k: number): Vec2 => ({ x: p.x + d.x * k, y: p.y + d.y * k });

interface Edge { a: Vec2; b: Vec2; n: Vec2; len: number }
/** 辺と外向き（polygonArea の符号で向きを決める） */
function edges(poly: Vec2[]): Edge[] {
  const s = polygonArea(poly) > 0 ? 1 : -1;
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1e-9;
    return { a, b, len, n: { x: (s * (b.y - a.y)) / len, y: (-s * (b.x - a.x)) / len } };
  });
}

/** 高低差・地形のある敷地か（地下のある家を含む）。違えば、平地の決まり（scene/exteriorSteps3d.ts）で立てる */
export function hasSlopedGround(model: BuildingModel): boolean {
  return hasBasement(model) || !!model.siteLevels?.terrain?.points.length;
}

/** 玄関の外向き（1 階の玄関の戸） */
function entranceOf(f: Floor): { at: Vec2; out: Vec2; width: number } | null {
  for (const o of f.openings) {
    if (o.kind !== 'entrance') continue;
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const at = along(w.a, u, (o.t0 + o.t1) / 2);
    const left = { x: -u.y, y: u.x };
    const inL = f.outline.some((l) => pointInPolygon(along(at, left, w.thickness / 2 + 300), l));
    const inR = f.outline.some((l) => pointInPolygon(along(at, left, -(w.thickness / 2 + 300)), l));
    const sg = inL === inR ? (w.outsideSign ?? 1) : inL ? -1 : 1;
    return { at, out: { x: left.x * sg, y: left.y * sg }, width: o.t1 - o.t0 };
  }
  return null;
}

/** 外構（scene/landscape.ts）と同じ決め方の、主の道路の側と敷地の四角 */
export function siteFrame(model: BuildingModel): { box: Rect; site: Rect; road: PlanSide; roads: Set<PlanSide> } | null {
  const pts = model.floors.flatMap((f) => f.walls.flatMap((w) => [w.a, w.b]));
  if (pts.length < 3) return null;
  const box = boxOf(pts);
  const f = groundFloorOf(model);
  const ent = f ? entranceOf(f) : null;
  const bd = model.site?.bounds ?? {};
  const depth = (s: PlanSide): number | null => (bd[s] == null ? null : s === 'top' ? box.minY - bd[s]! : s === 'bottom' ? bd[s]! - box.maxY : s === 'left' ? box.minX - bd[s]! : bd[s]! - box.maxX);
  const list = model.site?.roads ?? [];
  const score = (r: (typeof list)[number]) => {
    const d = depth(r.side);
    const v = sideVec(r.side);
    return (ent ? (v.x * ent.out.x + v.y * ent.out.y) * 6 : 0) + (d == null ? 0 : d >= 5500 ? 8 : d >= 3000 ? 2 : -8) + (r.widthMm ?? 4000) / 1000 + (r.source === 'manual' ? 100 : 0);
  };
  const e = ent?.out ?? { x: 0, y: 1 };
  const low = list.length ? null : basementShape(model)?.lowSide;
  const road: PlanSide = list.length ? list.slice().sort((a, b) => score(b) - score(a))[0].side : low ?? (Math.abs(e.x) > Math.abs(e.y) ? (e.x > 0 ? 'right' : 'left') : e.y < 0 ? 'top' : 'bottom');
  const opp: Record<PlanSide, PlanSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const edge = (s: PlanSide): number => {
    const d0 = depth(s);
    const d = d0 == null ? (s === road ? 6000 : s === opp[road] ? 2200 : 1600) : Math.max(300, Math.min(20000, d0));
    return s === 'left' ? box.minX - d : s === 'right' ? box.maxX + d : s === 'top' ? box.minY - d : box.maxY + d;
  };
  const roads = new Set<PlanSide>([road]);
  for (const r of list) if (r.source === 'manual') roads.add(r.side);
  for (const g of model.site?.edges ?? []) {
    if (g.kind !== 'road') continue;
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
    let n = { x: -(g.b.y - g.a.y) / (L || 1), y: (g.b.x - g.a.x) / (L || 1) };
    if (L < 50 || (Math.min(Math.abs(n.x), Math.abs(n.y)) > 0.35 && L < 4500)) continue;
    const m = { x: (g.a.x + g.b.x) / 2 - (box.minX + box.maxX) / 2, y: (g.a.y + g.b.y) / 2 - (box.minY + box.maxY) / 2 };
    if (n.x * m.x + n.y * m.y < 0) n = { x: -n.x, y: -n.y };
    roads.add(Math.abs(n.x) >= Math.abs(n.y) ? (n.x >= 0 ? 'right' : 'left') : n.y >= 0 ? 'bottom' : 'top');
  }
  return { box, site: { minX: edge('left'), maxX: edge('right'), minY: edge('top'), maxY: edge('bottom') }, road, roads };
}

interface Ground {
  /** 段・土間が無いとしたときの地面（宅盤・掘り下げを含む。GL からの mm） */
  at(p: Vec2): number;
  roadAt(s: PlanSide, p: Vec2): number;
  site: Rect;
  roads: Set<PlanSide>;
  /** 段を置けない所（車の出入口の前・外へ出る戸の前・ドライエリア・図面の車） */
  taken: Rect[];
}

function basementCuts(shape: BasementShape, site: Rect): { r: Rect; y: number }[] {
  return shape.open.map((o) => {
    const d = o.thickness / 2;
    const horiz = Math.abs(o.out.x) >= Math.abs(o.out.y);
    const toEdge = horiz ? (o.out.x > 0 ? site.maxX - o.a.x : o.a.x - site.minX) : o.out.y > 0 ? site.maxY - o.a.y : o.a.y - site.minY;
    const dep = d + (o.kind === 'car' ? Math.max(1000, toEdge) : o.kind === 'door' ? 1500 : 1200);
    const m = o.kind === 'car' ? 250 : 300;
    const q = boxOf([along(o.a, o.out, d), along(o.b, o.out, dep)]);
    const r = horiz ? { ...q, minY: q.minY - m, maxY: q.maxY + m } : { ...q, minX: q.minX - m, maxX: q.maxX + m };
    return { r, y: o.kind === 'window' ? o.floorMm + Math.max(0, o.sillMm - 300) : o.floorMm - BASEMENT_APRON_DROP_MM };
  });
}

function groundOf(model: BuildingModel, f: Floor): Ground | null {
  const fr = siteFrame(model);
  if (!fr) return null;
  const { box, site, roads } = fr;
  const shape = basementShape(model);
  const lv: SiteLevels = model.siteLevels ?? {};
  const terrain = lv.terrain?.points.length ? lv.terrain : shape ? basementTerrain(shape) : null;
  if (!terrain) return null;
  const poly = model.site?.polygon;
  const ext: Extents = poly && poly.length >= 3 ? boxOf(poly) : site;
  const ev = evalTerrain(terrain, ext);
  const gl = terrain.glMm;
  const cuts = shape ? basementCuts(shape, site) : [];
  const pads: Rect[] = [];
  if (shape) {
    pads.push(...shape.upperOnly.map((r) => grow(r, BASEMENT_PAD)));
    const e = entranceOf(f);
    if (e) {
      const u = { x: -e.out.y, y: e.out.x };
      pads.push(boxOf([-1, 1].flatMap((s) => [0, ENTRANCE_PAD].map((d) => along(along(e.at, u, s * (e.width / 2 + 600)), e.out, d)))));
    }
  } else pads.push(grow(box, terrain.padMm ?? DEFAULT_PAD_MM));
  const at = (p: Vec2): number => {
    const nat = ev.natural(p.x, p.y) - gl;
    const c = cuts.find((q) => has(q.r, p));
    if (c) return Math.min(c.y, nat);
    if (pads.some((r) => has(r, p))) return 0;
    if ((lv.retaining ?? 'rc') !== 'slope' || shape) return nat;
    // 法面: 宅盤の縁からなだらかに
    const q = pads[0];
    const d = Math.hypot(Math.max(q.minX - p.x, 0, p.x - q.maxX), Math.max(q.minY - p.y, 0, p.y - q.maxY));
    const L = Math.abs(nat) * SLOPE_RUN;
    return d < L ? (nat * d) / L : nat;
  };
  const cars = (f.exterior?.cars ?? []).map((c) => {
    const a = (c.rot * Math.PI) / 180;
    const hx = Math.abs(Math.cos(a)) * 2350 + Math.abs(Math.sin(a)) * 950;
    const hy = Math.abs(Math.sin(a)) * 2350 + Math.abs(Math.cos(a)) * 950;
    return { minX: c.x - hx, maxX: c.x + hx, minY: c.y - hy, maxY: c.y + hy };
  });
  // 1 階の車庫の口の前も空ける
  const gate = f.openings.filter((o) => o.kind === 'shutter').flatMap((o) => {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) return [];
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const m = along(w.a, u, (o.t0 + o.t1) / 2);
    const n = [{ x: -u.y, y: u.x }, { x: u.y, y: -u.x }].find((q) => !f.outline.some((l) => pointInPolygon(along(m, q, w.thickness / 2 + 300), l)));
    return n ? [boxOf([along(w.a, u, o.t0), along(along(w.a, u, o.t1), n, 5000)])] : [];
  });
  return { at, roadAt: (s, p) => ev.road(s, p.x, p.y) - gl, site, roads, taken: [...cuts.map((c) => c.r), ...cars, ...gate] };
}

/** 段のひとまとまり（土間から下りる段・スロープ・踊り場の続き） */
interface Flight {
  parts: ExteriorStep[];
  /** 踊り場・スロープが無く、土間から等分に下りる段だけ */
  plain: boolean;
  for: 'door' | 'window';
}

function flightsOf(steps: ExteriorStep[]): Flight[] {
  const low = steps.filter((s) => s.kind !== 'slab' || s.top < 0.999);
  const touch = (a: ExteriorStep, b: ExteriorStep) => polygonToRects([a.polygon]).some((r) => polygonToRects([b.polygon]).some((q) => overlap(grow(r, 30), grow(q, 30)) > 60 * 200));
  const left = new Set(low);
  const out: Flight[] = [];
  while (left.size) {
    const seed = [...left][0];
    left.delete(seed);
    const parts = [seed];
    for (let i = 0; i < parts.length; i++)
      for (const s of [...left])
        if (touch(parts[i], s)) {
          left.delete(s);
          parts.push(s);
        }
    const of = parts[0].of;
    const plain = parts.every((s) => s.kind === 'tread' && s.of === of && s.depth && Math.abs(s.top - (1 - s.depth / (of! + 1))) < 0.02);
    out.push({ parts, plain, for: parts[0].for });
  }
  return out;
}

/** 下りる辺: いちばん下の段の辺のうち、建物・ほかの段・土間に付いていないもの。長い順 */
function exitsOf(parts: { polygon: Vec2[]; dir?: Vec2 }[], others: Vec2[][], inHouse: Bump): Edge[] {
  return parts
    .flatMap((s) => edges(s.polygon).filter((e) => {
      if (e.len < 800 || (s.dir && e.n.x * s.dir.x + e.n.y * s.dir.y < 0.9)) return false;
      const mid = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
      return [50, 200, 500].every((d) => { const q = along(mid, e.n, d); return !inHouse(q) && !others.some((o) => pointInPolygon(q, o)); });
    }))
    .sort((a, b) => b.len - a.len);
}

const mid = (e: Edge): Vec2 => ({ x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 });
const strip = (e: Edge, d0: number, d1: number): Vec2[] => [along(e.a, e.n, d0), along(e.b, e.n, d0), along(e.b, e.n, d1), along(e.a, e.n, d1)];

/** 下りる辺の外側の、幅 d0〜d1 の踏面。角を回る段（2 辺以上）は、角も埋める */
function ring(es: Edge[], d0: number, d1: number): Vec2[][] {
  const out = es.map((e) => strip(e, d0, d1));
  for (let i = 0; i < es.length; i++)
    for (let j = 0; j < i; j++) {
      const [p, q] = [es[i], es[j]];
      const c = [p.a, p.b].find((v) => [q.a, q.b].some((w) => Math.hypot(v.x - w.x, v.y - w.y) < 5));
      if (!c || Math.abs(p.n.x * q.n.x + p.n.y * q.n.y) > 0.1) continue;
      const at = (u: number, v: number) => along(along(c, p.n, u), q.n, v);
      // 角の四角から、もう 1 段上までの四角を除いた形（L 字）
      if (d0 > 0) out.push([at(d0, 0), at(d1, 0), at(d1, d1), at(d0, d1)], [at(0, d0), at(d0, d0), at(d0, d1), at(0, d1)]);
      else out.push([at(0, 0), at(d1, 0), at(d1, d1), at(0, d1)]);
    }
  return out;
}

const cache = new WeakMap<object, { key: string; plan: StepPlan | null }>();

/** 高低差・地下のある家の土間と段。図面に段・土間が無い／平地の家なら null */
export function slopedStepPlan(model: BuildingModel): StepPlan | null {
  const sw = globalThis as { __NO_EXT_STEPS?: boolean; __NO_SLOPE_STEPS?: boolean };
  if (sw.__NO_EXT_STEPS || sw.__NO_SLOPE_STEPS || !model.floors.length || !hasSlopedGround(model)) return null;
  const f = groundFloorOf(model);
  const steps = f?.exterior?.steps;
  if (!f || f.level < 1 || !steps?.length) return null;
  const key = JSON.stringify([f.elevation, f.outline, steps, f.exterior?.cars, f.openings, model.siteLevels, model.site, model.floors.map((x) => [x.elevation, x.walls, x.level < 1 ? [x.outline, x.openings] : 0])]);
  const hit = cache.get(f);
  if (hit?.key === key) return hit.plan;
  const plan = makePlan(model, f, steps);
  cache.set(f, { key, plan });
  return plan;
}

function makePlan(model: BuildingModel, f: Floor, steps: ExteriorStep[]): StepPlan | null {
  const G = groundOf(model, f);
  const H = f.elevation - DROP;
  if (!G || H < 50) return null;
  const inHouse: Bump = (p) =>
    f.outline.some((l) => pointInPolygon(p, l)) ||
    f.walls.some((w) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) return false; // 長さの無い壁（形を整えた残り）は、どの点も「中」になってしまう
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
      return t > -40 && t < L + 40 && Math.abs((p.x - w.a.x) * -u.y + (p.y - w.a.y) * u.x) < w.thickness / 2 + 30;
    });
  const blocked = (poly: Vec2[], ratio = 0.05) => {
    const b = boxOf(poly);
    return G.taken.some((r) => overlap(b, r) > ratio * areaOf(b));
  };
  const notes: StepNote[] = [];
  const all = steps.filter((s) => s.polygon.length >= 3 && !f.outline.some((l) => pointInPolygon(interiorPoint(s.polygon), l)));
  // 車路・車庫の口・ドライエリアに掛かる土間は立てない
  const isTop = (s: ExteriorStep) => s.kind === 'slab' && s.top >= 0.999;
  const slabs = all.filter((s) => isTop(s) && !blocked(s.polygon));
  if (all.some((s) => isTop(s) && !slabs.includes(s))) notes.push({ kind: 'blocked', for: 'door', drawn: 0, built: 0, diff: 0, rise: 0, foot: 'ground' });
  if (!slabs.length) return null;
  type S = Omit<GroundedStep, 'base'>;
  let tops: { poly: Vec2[]; for: 'door' | 'window' }[] = slabs.map((s) => ({ poly: s.polygon, for: s.for }));
  const low: S[] = [];
  const feet: StepFoot[] = [];

  /** 足元の地面の高さと、道路の際か */
  const footOf = (e: Edge): { y: number; atRoad: boolean } => {
    const m = mid(e);
    const s: PlanSide = Math.abs(e.n.x) >= Math.abs(e.n.y) ? (e.n.x > 0 ? 'right' : 'left') : e.n.y > 0 ? 'bottom' : 'top';
    const gap = s === 'right' ? G.site.maxX - m.x : s === 'left' ? m.x - G.site.minX : s === 'bottom' ? G.site.maxY - m.y : m.y - G.site.minY;
    if (G.roads.has(s) && gap < AT_ROAD) return { y: G.roadAt(s, m), atRoad: true };
    const ys = [0.2, 0.5, 0.8].map((t) => G.at(along({ x: e.a.x + (e.b.x - e.a.x) * t, y: e.a.y + (e.b.y - e.a.y) * t }, e.n, LANDING / 2)));
    return { y: Math.round(ys.reduce((a, b) => a + b, 0) / ys.length), atRoad: false };
  };
  /** n 段で下りるときの足元: 今の地面で 1 段の高さが収まればそれ、だめなら GL の宅盤。どちらも合わなければ null */
  const settle = (e: Edge, n: number, min: number): { y: number; atRoad: boolean } | null => {
    const g = footOf(e);
    return [g, ...(g.atRoad ? [] : [{ y: 0, atRoad: false }])].find((c) => (H - c.y) / n >= min && (H - c.y) / n <= RISE_GOOD) ?? null;
  };
  const addFeet = (es: Edge[], y: number, atRoad: boolean, kind: 'door' | 'window') => {
    for (const e of es) {
      const q = strip(e, 0, LANDING);
      const r = boxOf(q);
      const c = { minX: Math.max(r.minX, G.site.minX), maxX: Math.min(r.maxX, G.site.maxX), minY: Math.max(r.minY, G.site.minY), maxY: Math.min(r.maxY, G.site.maxY) };
      feet.push({ at: mid(e), out: e.n, width: e.len, y, landing: c, atRoad, for: kind });
    }
  };
  const clear = (poly: Vec2[]) => {
    const pts = [...poly, interiorPoint(poly)].map((p, _i, a) => ({ x: p.x + (a[a.length - 1].x - p.x) * 0.05, y: p.y + (a[a.length - 1].y - p.y) * 0.05 }));
    return !blocked(poly, 0.02) && pts.every((p) => has(G.site, p) && !inHouse(p) && !all.some((s) => pointInPolygon(p, s.polygon)));
  };
  /** 袖の壁・外壁の中に入っている端を、壁の面まで縮める */
  const trim = (e: Edge): Edge => {
    const u = { x: (e.b.x - e.a.x) / e.len, y: (e.b.y - e.a.y) / e.len };
    let [i, j] = [0, 0];
    while (i < 300 && [30, 200].some((d) => inHouse(along(along(e.a, u, i), e.n, d)))) i += 20;
    while (j < 300 && [30, 200].some((d) => inHouse(along(along(e.b, u, -j), e.n, d)))) j += 20;
    return { ...e, a: along(e.a, u, i), b: along(e.b, u, -j), len: e.len - i - j };
  };
  const footKind = (a: { y: number; atRoad: boolean }): StepNote['foot'] => (a.atRoad ? 'road' : Math.abs(a.y) < 30 ? 'gl' : 'ground');
  const ent = entranceOf(f);

  for (const fl of flightsOf(all.filter((s) => !isTop(s)))) {
    if (!fl.parts.some((s) => slabs.some((t) => polygonToRects([s.polygon]).some((r) => polygonToRects([t.polygon]).some((q) => overlap(grow(r, 60), grow(q, 60)) > 0))))) continue;
    const drawn = Math.max(0, ...fl.parts.map((s) => s.of ?? 0)) + (fl.parts.some((s) => s.of) ? 1 : 0);
    if (fl.parts.some((s) => blocked(s.polygon))) {
      notes.push({ kind: 'blocked', for: fl.for, drawn, built: 0, diff: 0, rise: 0, foot: 'ground' });
      continue;
    }
    const others = all.filter((s) => !fl.parts.includes(s)).map((s) => s.polygon);
    const lasts = fl.parts.filter((s) => (s.kind === 'tread' && s.depth === s.of) || (s.kind === 'ramp' && s.low < 0.02));
    const exits = exitsOf(lasts, fl.parts.map((s) => s.polygon).concat(others), inHouse);
    if (!exits.length) {
      notes.push({ kind: 'none', for: fl.for, drawn, built: 0, diff: 0, rise: 0, foot: 'ground' });
      continue;
    }
    const near = footOf(exits[0]);
    // 足元の候補: 今の地面（道路の際は路面）→ GL の宅盤
    const cands = near.atRoad || Math.abs(near.y) < 30 ? [near] : [near, { y: 0, atRoad: false }];
    /** 図面の段の数のまま立てたときの、1 段の高さとスロープの勾配 */
    const fits = (y: number) => {
      const D = H - y;
      const rises = fl.parts.filter((s) => s.kind === 'tread').map((s) => (D * (s.top / (1 - s.depth! / (s.of! + 1)))) / (s.of! + 1));
      const ramps = fl.parts.filter((s) => s.kind === 'ramp' && s.dir).map((s) => {
        const b = boxOf(s.polygon);
        return (D * (s.top - s.low)) / Math.max(1, Math.abs(s.dir!.x) > 0.5 ? b.maxX - b.minX : b.maxY - b.minY);
      });
      return { D, rise: rises.length ? Math.max(...rises) : 0, ok: D > 30 && rises.every((r) => r >= RISE_MIN && r <= RISE_MAX) && ramps.every((r) => r <= RAMP_MAX) };
    };
    const good = cands.map((c) => ({ c, t: fits(c.y) })).find((o) => o.t.ok);
    if (good) {
      const { c, t } = good;
      for (const s of fl.parts) low.push({ kind: s.kind, poly: s.polygon, y: c.y + t.D * s.top, low: c.y + t.D * s.low, dir: s.dir, for: s.for, last: lasts.includes(s) });
      addFeet(exits, c.y, c.atRoad, fl.for);
      notes.push({ kind: 'drawn', for: fl.for, drawn, built: drawn, diff: Math.round(t.D), rise: Math.round(t.rise), foot: footKind(c) });
      continue;
    }
    const D = H - near.y;
    const put = (n: number, y: number, extraOut: Vec2[][][], extraIn: Vec2[][], last: Edge[], atRoad: boolean, kind: 'fewer' | 'more') => {
      // n = 蹴上の数。extraIn は土間の側に足した踏面（土間に近い順）、extraOut は外へ足した踏面
      const d = H - y;
      const at = (k: number) => H - (d * k) / n;
      extraIn.forEach((p, i) => low.push({ kind: 'tread', poly: p, y: at(i + 1), low: at(i + 1), for: fl.for, last: false }));
      let deepest = 0;
      for (const s of fl.parts) {
        const k = s.depth! + extraIn.length;
        if (k >= n) continue;
        deepest = Math.max(deepest, k);
        low.push({ kind: 'tread', poly: s.polygon, y: at(k), low: at(k), for: fl.for, last: k === n - 1 });
      }
      extraOut.forEach((q, i) => q.forEach((p) => low.push({ kind: 'tread', poly: p, y: at(deepest + i + 1), low: at(deepest + i + 1), for: fl.for, last: deepest + i + 1 === n - 1 })));
      if (extraIn.length) tops = tops.flatMap((t) => (extraIn.some((p) => pointInPolygon(interiorPoint(p), t.poly)) ? polygonMinusPolygons(t.poly, extraIn).filter((q) => Math.abs(polygonArea(q)) > 4e4).map((q) => ({ poly: q, for: t.for })) : [t]));
      addFeet(last, y, atRoad, fl.for);
      notes.push({ kind, for: fl.for, drawn, built: n, diff: Math.round(d), rise: Math.round(d / n), foot: footKind({ y, atRoad }) });
    };
    let done = false;
    if (fl.plain && D > 30 && D / drawn < RISE_MIN) {
      // 段が余る: 上から要る段だけ。足元が内側へ動くので、その所の地面で測り直す
      for (let n = drawn - 1; n >= 1 && !done; n--) {
        const top = fl.parts.filter((s) => s.depth === n - 1);
        const from = n === 1 ? slabs.filter((s) => fl.parts.some((p) => p.depth === 1 && polygonToRects([p.polygon]).some((r) => polygonToRects([s.polygon]).some((q) => overlap(grow(r, 60), grow(q, 60)) > 0)))) : top;
        const ex = exitsOf(from, all.filter((s) => !from.includes(s) && !(fl.parts.includes(s) && s.depth! >= n)).map((s) => s.polygon), inHouse).filter((e) => e.n.x * exits[0].n.x + e.n.y * exits[0].n.y > 0.9);
        if (!ex.length) continue;
        const g = settle(ex[0], n, 130);
        if (!g) continue;
        put(n, g.y, [], [], ex, g.atRoad, 'fewer');
        done = true;
      }
    } else if (fl.plain && D / drawn > RISE_MAX) {
      const room = Math.max(1, Math.floor(drawn / 3));
      // 段が足りない: まず外へ（道路の際でないとき）
      for (let k = 1; k <= room && !done && !near.atRoad; k++) {
        const add = Array.from({ length: k }, (_, i) => ring(exits.map(trim), i * TREAD, (i + 1) * TREAD));
        if (!add.every((q) => q.every(clear))) break;
        const next = exits.map(trim).map((e): Edge => ({ ...e, a: along(e.a, e.n, k * TREAD), b: along(e.b, e.n, k * TREAD) }));
        const g = settle(next[0], drawn + k, RISE_MIN);
        if (!g) continue;
        put(drawn + k, g.y, add, [], next, g.atRoad, 'more');
        done = true;
      }
      // 次に土間の側へ（戸の前 1.2m は残す）
      const first = fl.parts.filter((s) => s.depth === 1);
      if (!done && first.length === 1 && exits.length === 1) {
        const n = exits[0].n;
        const e = edges(first[0].polygon).filter((x) => x.n.x * -n.x + x.n.y * -n.y > 0.9).sort((a, b) => b.len - a.len)[0];
        for (let k = 1; e && k <= room && !done; k++) {
          const r = D / (drawn + k);
          if (r > RISE_GOOD) continue;
          // 土間に近い（高い）順
          const add = Array.from({ length: k }, (_, i) => strip(e, (k - 1 - i) * TREAD, (k - i) * TREAD));
          const fitsIn = add.every((p) => [...p, interiorPoint(p)].every((q) => {
            const c = interiorPoint(p);
            const t = { x: q.x + (c.x - q.x) * 0.2, y: q.y + (c.y - q.y) * 0.2 };
            return tops.some((s) => pointInPolygon(t, s.poly)) && !inHouse(t) && (!ent || Math.hypot(q.x - ent.at.x, q.y - ent.at.y) > 1200 + ent.width / 2);
          }));
          if (!fitsIn) break;
          put(drawn + k, near.y, [], add, exits, near.atRoad, 'more');
          done = true;
        }
      }
    }
    if (!done) notes.push({ kind: 'none', for: fl.for, drawn, built: 0, diff: Math.round(D), rise: Math.round(D / Math.max(1, drawn)), foot: footKind(near) });
  }

  // 段の線が無い土間: 標準の踏み段を、道路の側（分からなければ長い辺）に
  const rd = [...G.roads].map(sideVec)[0];
  for (const s of slabs.filter((q) => q.stepless)) {
    const free = edges(s.polygon).map(trim)
      .filter((e) => e.len >= 800 && [0.2, 0.5, 0.8].every((t) => [50, 300, 700].every((d) => { const q = along({ x: e.a.x + (e.b.x - e.a.x) * t, y: e.a.y + (e.b.y - e.a.y) * t }, e.n, d); return !inHouse(q) && !slabs.some((o) => o !== s && pointInPolygon(q, o.polygon)); })))
      .sort((a, b) => b.len + (rd ? (b.n.x * rd.x + b.n.y * rd.y) * 4000 : 0) - a.len - (rd ? (a.n.x * rd.x + a.n.y * rd.y) * 4000 : 0));
    let done = false;
    for (const e of free) {
      for (let n = 1; n <= 8 && !done; n++) {
        const add = Array.from({ length: n - 1 }, (_, i) => strip(e, i * TREAD, (i + 1) * TREAD));
        if (!add.every(clear)) break;
        const e2: Edge = { ...e, a: along(e.a, e.n, (n - 1) * TREAD), b: along(e.b, e.n, (n - 1) * TREAD) };
        const g = settle(e2, n, n > 1 ? 130 : 30);
        if (!g) continue;
        const D = H - g.y;
        add.forEach((p, i) => low.push({ kind: 'tread', poly: p, y: H - (D * (i + 1)) / n, low: H - (D * (i + 1)) / n, for: s.for, last: i === n - 2 }));
        addFeet([e2], g.y, g.atRoad, s.for);
        notes.push({ kind: 'more', for: s.for, drawn: 0, built: n, diff: Math.round(D), rise: Math.round(D / n), foot: footKind(g) });
        done = true;
      }
      if (done) break;
    }
    if (!done) notes.push({ kind: 'none', for: s.for, drawn: 0, built: 0, diff: Math.round(H), rise: 0, foot: 'ground' });
  }

  const solids: S[] = [...tops.map((t): S => ({ kind: 'slab', poly: t.poly, y: H, low: H, for: t.for, last: false })), ...low];
  // 足元（側面の下の端）と、地面を下げる所: 地面が段の上の面より高い所は、足元の高さまで下げる
  const digs: StepPlan['digs'] = [];
  const out = solids.map((s): GroundedStep => {
    const b = boxOf(s.poly);
    const pts = [...s.poly, ...edges(s.poly).map(mid), interiorPoint(s.poly)].flatMap((p) => [p, { x: p.x + Math.sign(p.x - (b.minX + b.maxX) / 2) * 60, y: p.y + Math.sign(p.y - (b.minY + b.maxY) / 2) * 60 }]);
    const gs = pts.map((p) => G.at(p));
    const foot = feet.length ? Math.min(...feet.filter((q) => overlap(grow(q.landing, 20 + TREAD * 9), b) > 0).map((q) => q.y), 0) : 0;
    if (Math.max(...gs) > Math.min(s.y, s.low) - 60) {
      const y = Math.min(foot, Math.min(s.y, s.low) - 50); // 6cm から擁壁が付くので、スロープの裾はその手前まで
      for (const r of polygonToRects([s.poly])) digs.push({ r, y });
    }
    return { ...s, base: Math.round(Math.min(...gs, foot, s.low) - 100) };
  });
  const src = model.siteLevels?.terrain?.points.length ? (model.siteLevels.source === 'dem' ? 'dem' : 'input') : 'basement';
  return { solids: out, digs, feet, notes, top: H, source: src };
}
