/**
 * 図面から読んだ外の土間・段・スロープ（Floor.exterior.steps）を 3D に立てる。
 *
 * 平面図に高さは無いので、戸の下端（1 階の床）の 30mm 下を土間の高さとし、段は読み取りの割合（段の数で等分）で下げる。
 * 図面に段が無い土間は、1 段 21cm 以下になる数の標準の踏み段を、建物に付いていない辺に足す（「要確認」に出す）。
 * 地下階・地形のある敷地は、段の足元の地面の高さから決める（core/stepGround.ts）。
 * globalThis.__NO_EXT_STEPS = true で立てない（元の動き）。
 */
import type { BuildingModel } from '../core/types';
import { groundFloorOf } from '../core/basement';
import { hasSlopedGround, slopedStepPlan } from '../core/stepGround';
import { interiorPoint, pointInPolygon, polygonArea } from '../core/geometry';
import { polygonMinusPolygons } from '../core/polyMinus';
import { MeshBuilder, V } from './meshBuilder';

type P2 = { x: number; z: number };

export interface StepSolid {
  kind: 'slab' | 'tread' | 'ramp';
  /** 輪郭（ワールド m） */
  poly: P2[];
  /** 上の面の高さ (m)。スロープは高い側 */
  y: number;
  /** スロープの低い側 */
  low: number;
  dir?: P2;
  for: 'door' | 'window';
  /** ここから先が地面（いちばん下の段・地面に着くスロープ） */
  last: boolean;
  /** 側面の下の端 (m)。無ければ 0（平地） */
  base?: number;
}

/** 戸の下端から土間までの下がり (m) */
const DROP = 0.03;
/** 標準の踏み段: 1 段の高さの上限・奥行 (m) */
const RISER_MAX = 0.21;
const TREAD = 0.3;

const inside = (p: P2, poly: P2[]) => pointInPolygon({ x: p.x, y: p.z }, poly.map((q) => ({ x: q.x, y: q.z })));

/** 辺と、その外向き（図形の外へ向く単位ベクトル） */
export function edgesOf(poly: P2[]): { a: P2; b: P2; n: P2; len: number }[] {
  const ccw = polygonArea(poly.map((q) => ({ x: q.x, y: q.z }))) > 0 ? 1 : -1;
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1e-9;
    return { a, b, len, n: { x: (ccw * (b.z - a.z)) / len, z: (-ccw * (b.x - a.x)) / len } };
  });
}

/** 建物の外形・外に立つ壁の中か (m) */
/** 長さの無い壁（形を整えた残り）は数えない。数えると、どの点も「家の中」になって段の側面が抜ける。globalThis.__NO_FLAT_STEP_SIDES = true で、平地の家だけ数える（元の動き） */
function houseTest(model: BuildingModel, sloped = false): (p: P2) => boolean {
  const f = groundFloorOf(model);
  if (!f) return () => false;
  const dropNil = sloped || !(globalThis as { __NO_FLAT_STEP_SIDES?: boolean }).__NO_FLAT_STEP_SIDES;
  return (p) => {
    const q = { x: p.x * 1000, y: p.z * 1000 };
    if (f.outline.some((l) => pointInPolygon(q, l))) return true;
    return f.walls.some((w) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      if (dropNil && L <= 1) return false;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const t = (q.x - w.a.x) * u.x + (q.y - w.a.y) * u.y;
      return t > -40 && t < L + 40 && Math.abs((q.x - w.a.x) * -u.y + (q.y - w.a.y) * u.x) < w.thickness / 2 + 30;
    });
  };
}

/** dropOf: 土間ごとの、つながる戸の下端が 1 階の床より低い分 (m、0 以上)。玄関の土間は床より 180mm 低いので、その前のポーチも同じだけ下げる */
export function stepSolidsOf(model: BuildingModel, dropOf?: (polygon: { x: number; y: number }[]) => number): StepSolid[] {
  if ((globalThis as { __NO_EXT_STEPS?: boolean }).__NO_EXT_STEPS || !model.floors.length) return [];
  const f = groundFloorOf(model);
  const steps = f?.exterior?.steps;
  if (!f || !steps?.length) return [];
  if (hasSlopedGround(model)) {
    const m = (p: { x: number; y: number }) => ({ x: p.x / 1000, z: p.y / 1000 });
    return (slopedStepPlan(model)?.solids ?? []).map((s) => ({ kind: s.kind, poly: s.poly.map(m), y: s.y / 1000, low: s.low / 1000, dir: s.dir ? { x: s.dir.x, z: s.dir.y } : undefined, for: s.for, last: s.last, base: s.base / 1000 }));
  }
  const full = f.elevation / 1000 - DROP;
  if (full < 0.05) return [];
  const house = houseTest(model);
  const out: StepSolid[] = [];
  for (const s of steps) {
    // 方眼で家を広げて、土間の上に建物が載った所は作らない
    if (s.polygon.length < 3 || f.outline.some((l) => pointInPolygon(interiorPoint(s.polygon), l))) continue;
    const poly = s.polygon.map((p) => ({ x: p.x / 1000, z: p.y / 1000 }));
    const H = Math.max(0.05, full - (s.for === 'door' ? (dropOf?.(s.polygon) ?? 0) : 0));
    out.push({ kind: s.kind, poly, y: H * s.top, low: H * s.low, dir: s.dir ? { x: s.dir.x, z: s.dir.y } : undefined, for: s.for, last: (s.kind === 'tread' && s.depth === s.of) || (s.kind === 'ramp' && s.low < 0.02) });
    if (!s.stepless) continue;
    // 標準の踏み段: 建物に付いていない辺のうち、道路の側（分からなければ長い辺）に付ける
    const n = Math.max(0, Math.ceil(H / RISER_MAX) - 1);
    const road = model.site?.roads[0]?.side;
    const rd = road === 'top' ? { x: 0, z: -1 } : road === 'bottom' ? { x: 0, z: 1 } : road === 'left' ? { x: -1, z: 0 } : road === 'right' ? { x: 1, z: 0 } : null;
    const free = edgesOf(poly)
      .filter((e) => e.len >= 0.8 && [0.2, 0.5, 0.8].every((t) => [0.05, 0.2, TREAD * n + 0.4].every((d) => !house({ x: e.a.x + (e.b.x - e.a.x) * t + e.n.x * d, z: e.a.z + (e.b.z - e.a.z) * t + e.n.z * d }))))
      .map((e) => ({ e, score: e.len + (rd ? (e.n.x * rd.x + e.n.z * rd.z) * 4 : 0) }))
      .sort((a, b) => b.score - a.score)[0]?.e;
    if (!free) continue;
    for (let k = 1; k <= n; k++) {
      const at = (p: P2, d: number) => ({ x: p.x + free.n.x * d, z: p.z + free.n.z * d });
      const y = H * (1 - k / (n + 1));
      out.push({ kind: 'tread', poly: [at(free.a, (k - 1) * TREAD), at(free.b, (k - 1) * TREAD), at(free.b, k * TREAD), at(free.a, k * TREAD)], y, low: y, for: s.for, last: k === n });
    }
  }
  return out;
}

/** 点の真下の土間の高さ (m)。土間の上でなければ 0 */
export function stepTopAt(solids: StepSolid[] | undefined, x: number, z: number): number {
  let y = 0;
  for (const s of solids ?? []) if (inside({ x, z }, s.poly)) y = Math.max(y, rampY(s, { x, z }));
  return y;
}

function rampY(s: StepSolid, p: P2): number {
  if (s.kind !== 'ramp' || !s.dir) return s.y;
  const t = s.poly.map((q) => q.x * s.dir!.x + q.z * s.dir!.z);
  const a = Math.min(...t);
  const b = Math.max(...t);
  return s.y + ((s.low - s.y) * (p.x * s.dir.x + p.z * s.dir.z - a)) / Math.max(1e-6, b - a);
}

/** 土間が区画（mm）をどれだけ覆うか（0〜1）。覆っている区画の床は、建物の側では張らない */
export function stepsCover(solids: StepSolid[], polygon: { x: number; y: number }[]): number {
  const area = Math.abs(polygonArea(polygon));
  if (!area || !solids.length) return 0;
  const rest = polygonMinusPolygons(polygon, solids.map((s) => s.poly.map((q) => ({ x: q.x * 1000, y: q.z * 1000 }))));
  return 1 - rest.reduce((t, r) => t + Math.abs(polygonArea(r)), 0) / area;
}

export function buildStepSolids(mb: MeshBuilder, solids: StepSolid[], model: BuildingModel): void {
  const house = houseTest(model, solids.some((x) => x.base !== undefined));
  const up = V(0, 1, 0);
  for (const s of solids) {
    const base = s.base ?? 0;
    const top = s.poly.map((p) => V(p.x, Math.max(base + 0.012, rampY(s, p)), p.z));
    let n = up;
    if (s.kind === 'ramp' && s.dir) {
      const t = s.poly.map((q) => q.x * s.dir!.x + q.z * s.dir!.z);
      const run = Math.max(...t) - Math.min(...t);
      n = V((s.dir.x * (s.y - s.low)) / run, 1, (s.dir.z * (s.y - s.low)) / run).normalize();
    }
    mb.polygon('l.porch', top, n, V(1, 0, 0), V(0, 0, 1));
    edgesOf(s.poly).forEach((e, i) => {
      const a = top[i];
      const b = top[(i + 1) % top.length];
      // 建物に付く辺・同じか高い土間に付く辺の側面は、見えないので作らない
      const hid = [0.15, 0.5, 0.85].every((t) => {
        const p = { x: e.a.x + (e.b.x - e.a.x) * t + e.n.x * 0.05, z: e.a.z + (e.b.z - e.a.z) * t + e.n.z * 0.05 };
        return house(p) || solids.some((o) => o !== s && inside(p, o.poly) && rampY(o, p) >= rampY(s, p) - 0.002);
      });
      if (hid) return;
      const p = [V(a.x, base, a.z), V(b.x, base, b.z), b, a] as const;
      const c = p[1].clone().sub(p[0]).cross(p[3].clone().sub(p[0]).setY(Math.max(0.01, p[3].y - base)));
      if (c.x * e.n.x + c.z * e.n.z >= 0) mb.quad('l.porch', p[0], p[1], p[2], p[3]);
      else mb.quad('l.porch', p[1], p[0], p[3], p[2]);
    });
  }
}

/** 段・スロープの下りきった所（アプローチの出る所）: 辺の真ん中と外向き。長い辺から */
export function stepExits(solids: StepSolid[], model: { inHouse: (p: P2) => boolean }): { p: P2; n: P2 }[] {
  const lasts = solids.filter((s) => s.last && s.for === 'door');
  const out: { p: P2; n: P2; len: number }[] = [];
  for (const s of lasts)
    for (const e of edgesOf(s.poly)) {
      if (e.len < 0.8) continue;
      if (s.kind === 'ramp' && s.dir && e.n.x * s.dir.x + e.n.z * s.dir.z < 0.9) continue;
      const mid = { x: (e.a.x + e.b.x) / 2, z: (e.a.z + e.b.z) / 2 };
      if ([0.05, 0.2, 0.5].some((d) => { const q = { x: mid.x + e.n.x * d, z: mid.z + e.n.z * d }; return model.inHouse(q) || solids.some((o) => o !== s && inside(q, o.poly)); })) continue;
      out.push({ p: mid, n: e.n, len: e.len });
    }
  return out.sort((a, b) => b.len - a.len).slice(0, 5);
}
