/**
 * 途中の高さの床（core/midLevels.ts）のまわりの形: 縁の手すり・側面をふさぐ壁・上の階の床の穴。
 * 3D（scene/midFloors3d.ts）・平面図・見積の拾いが、同じ計算を使う。
 */
import type { BuildingModel, Floor, Room, Stair, Vec2, Wall } from './types';
import { MID_FLOOR_THICK, midBox, midLabel, midFlights, midLevelsOf, midOffset, stairSpan } from './midLevels';
import type { MidLevel } from './types';
import { pointInPolygon, polygonArea } from './geometry';
import { skipDecks, skipHoles } from './skipFloor';
import { effectiveStepCount, stairFootprint, stairLayout } from './stairs';

export type Rect = { minX: number; minY: number; maxX: number; maxY: number };
type Run = [number, number];

/** すぐ上（下）の階。f は、描くために写しを作った階のこともある */
const floorBeside = (model: Pick<BuildingModel, 'floors'>, f: Floor, d: 1 | -1): Floor | undefined => model.floors.find((x) => x.level === f.level + d);

/** 上の階の床に、下の階の途中の床・そこから昇る階段があける穴（手すりを付けない縁の判定にも使う） */
export function midHoles(model: Pick<BuildingModel, 'floors'>, f: Floor): Rect[] {
  const below = floorBeside(model, f, -1);
  return midLevelsOf(below).flatMap((m) => [midBox(m.polygon), ...midFlights(below!, m).out.flatMap((s) => stairFootprint(s))]);
}

const minus = (runs: Run[], cut: Run[]): Run[] => cut.reduce<Run[]>((acc, [c0, c1]) => acc.flatMap(([a, b]): Run[] => (c1 <= a || c0 >= b ? [[a, b]] : [...(c0 > a ? [[a, c0] as Run] : []), ...(c1 < b ? [[c1, b] as Run] : [])])), runs);
const both = (p: Run[], q: Run[]) => minus(p, minus([[-1e9, 1e9]], q));
const inside = (r: Rect, p: Vec2) => p.x > r.minX && p.x < r.maxX && p.y > r.minY && p.y < r.maxY;
const rectOf = (s: Stair): Rect => ({ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY });

/** 辺 a→b に沿う壁（芯が 100 以内。天井まで立つもの）の区間（mm） */
function wallRuns(f: Floor, a: Vec2, b: Vec2, ok: (w: Wall) => boolean = () => true): Run[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const off = (p: Vec2) => Math.abs((p.y - a.y) * u.x - (p.x - a.x) * u.y);
  const at = (p: Vec2) => (p.x - a.x) * u.x + (p.y - a.y) * u.y;
  return f.walls
    .filter((w) => !w.arc && w.topMm == null && off(w.a) < 100 && off(w.b) < 100 && ok(w))
    .map((w): Run => [Math.max(0, Math.min(at(w.a), at(w.b))), Math.min(L, Math.max(at(w.a), at(w.b)))])
    .filter(([p, q]) => q - p > 50);
}

/** 途中の床の縁のうち、手すりの要る区間（階段の口・壁・上の階の床に接していない所）。床の内側へ 60 寄せた線 */
export function midGuards(model: Pick<BuildingModel, 'floors'>, f: Floor, m: MidLevel): [Vec2, Vec2][] {
  const up = floorBeside(model, f, 1);
  if (!up) return [];
  const { into, out } = midFlights(f, m);
  const mouths = [...into.map((s) => stairFootprint(s).slice(-1)[0]), ...out.map((s) => stairFootprint(s)[0])];
  const holes = midHoles(model, up);
  const res: [Vec2, Vec2][] = [];
  m.polygon.forEach((a, i) => {
    const b = m.polygon[(i + 1) % m.polygon.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 50) return;
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const alongX = Math.abs(u.x) > 0.5;
    let n = { x: u.y, y: -u.x };
    if (pointInPolygon({ x: (a.x + b.x) / 2 + n.x * 20, y: (a.y + b.y) / 2 + n.y * 20 }, m.polygon)) n = { x: -n.x, y: -n.y };
    const at = (t: number, o = 0): Vec2 => ({ x: a.x + u.x * t + n.x * o, y: a.y + u.y * t + n.y * o });
    const doors = mouths.flatMap((r): Run[] => {
      // 口の範囲の、この床の側の辺が、この縁に重なっているか
      const face = alongX ? (n.y > 0 ? r.minY : r.maxY) : n.x > 0 ? r.minX : r.maxX;
      if (Math.abs(face - (alongX ? a.y : a.x)) > 40) return [];
      const t = (alongX ? [r.minX, r.maxX] : [r.minY, r.maxY]).map((v) => (v - (alongX ? a.x : a.y)) * (alongX ? u.x : u.y));
      return [[Math.min(...t), Math.max(...t)]];
    });
    const beyond: Run[] = [];
    for (let t = 0; t < L; t += 50) {
      const p = at(t + 25, 150);
      if (up.rooms.some((r) => r.type !== 'void' && r.type !== 'stairs' && pointInPolygon(p, r.polygon)) && !holes.some((h) => inside(h, p))) beyond.push([t, Math.min(L, t + 50)]);
    }
    for (const [t0, t1] of minus([[0, L]], [...doors, ...wallRuns(f, a, b), ...wallRuns(up, a, b), ...beyond])) if (t1 - t0 >= 150) res.push([at(t0, -60), at(t1, -60)]);
  });
  return res;
}

/** 途中の床・そこから昇る列の側面をふさぐ壁 1 枚 */
export interface MidSide {
  a: Vec2;
  b: Vec2;
  thickness: number;
  /** 下端（途中の床のある階の床から mm）。上端は上の階の床 */
  low: number;
  /** b の端の下端（直階段の脇は、桁の下の線なりに斜め）。無ければ low と同じ */
  lowB?: number;
  /** 下の階の壁の上の、天井の懐だけを埋める所 */
  cavity: boolean;
}

/**
 * 途中の床と、着く・出る階段の範囲の外まわりで、上の階の壁が沿う所。
 *  - 下の階に壁が無い所は、床の下の面（列は桁の下の線なり）から上の階の床まで（ふさがないと、下の階から途中の床の上が見える）
 *  - 下の階に壁がある所は、天井の高さから上の階の床まで（天井の懐の高さのくぼみを残さない）
 */
export function midSides(model: Pick<BuildingModel, 'floors'>, f: Floor, m: MidLevel): MidSide[] {
  const up = floorBeside(model, f, 1);
  if (!up) return [];
  const rise = up.elevation - f.elevation;
  const bb = midBox(m.polygon);
  const { into, out } = midFlights(f, m);
  const deck = midOffset(m, rise) - MID_FLOOR_THICK;
  // 着く階段の範囲は、下の階の壁の上の懐だけ（下の階の床から昇る段の脇は、下の階の壁のとおり）
  const zones: { r: Rect; s?: Stair; fill: boolean }[] = [{ r: bb, fill: true }, ...out.map((s) => ({ r: rectOf(s), s, fill: true })), ...into.map((s) => ({ r: rectOf(s), s, fill: false }))];
  const res: MidSide[] = [];
  // 向こう側もスキップフロア（同じく途中の高さ）の壁は、床の高さまで下ろした壁と戸を作るので、ここではふさがない
  const beside = skipHoles(skipDecks(model), up);
  const besideSkip = (w: Wall, p: Vec2) => beside.some((d) => [1, -1].some((k) => pointInPolygon(w.a.y === w.b.y ? { x: p.x, y: p.y + k * (w.thickness / 2 + 80) } : { x: p.x + k * (w.thickness / 2 + 80), y: p.y }, d.room.polygon)));
  const done = new Map<string, Run[]>();
  for (const { r, s, fill } of zones)
    for (const [a, b] of [
      [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }],
      [{ x: r.minX, y: r.maxY }, { x: r.maxX, y: r.maxY }],
      [{ x: r.minX, y: r.minY }, { x: r.minX, y: r.maxY }],
      [{ x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }],
    ]) {
      const alongX = a.y === b.y;
      const org = alongX ? a.x : a.y;
      const pt = (t: number, w?: Wall): Vec2 => (alongX ? { x: a.x + t, y: w ? w.a.y : a.y } : { x: w ? w.a.x : a.x, y: a.y + t });
      const lowWalls = wallRuns(f, a, b, (q) => !q.exterior);
      for (const w of up.walls) {
        if (w.exterior || w.drawn === 'thin') continue;
        const had = done.get(w.id) ?? [];
        const todo = minus(wallRuns(up, a, b, (q) => q === w), had.map(([p, q]): Run => [p - org, q - org]));
        done.set(w.id, [...had, ...todo.map(([p, q]): Run => [p + org, q + org])]);
        const put = (t0: number, t1: number, low: number, cavity: boolean, lowB = low) => {
          if (beside.length && besideSkip(w, pt((t0 + t1) / 2, w))) return;
          if (t1 - t0 >= 20 && rise - Math.max(low, lowB) >= 20) res.push({ a: pt(t0, w), b: pt(t1, w), thickness: w.thickness, low, ...(lowB !== low ? { lowB } : {}), cavity });
        };
        const line = s && slopeLine(s, f, rise, alongX, org);
        for (const run of todo) {
          for (const [t0, t1] of both([run], lowWalls)) put(t0, t1, f.ceilingHeight, true);
          if (!fill) continue;
          for (const [t0, t1] of minus([run], lowWalls)) {
            if (line) {
              // 天井の高さに届く所から先は、天井の高さで水平に
              const at = (t: number) => Math.min(f.ceilingHeight, line.h0 + line.k * t);
              const tc = (f.ceilingHeight - line.h0) / line.k;
              const cuts = tc > t0 + 20 && tc < t1 - 20 ? [t0, tc, t1] : [t0, t1];
              for (let k = 0; k + 1 < cuts.length; k++) put(cuts[k], cuts[k + 1], at(cuts[k]), false, at(cuts[k + 1]));
              continue;
            }
            const cuts = [t0, ...(s ? stepLines(s, alongX, org) : []).filter((t) => t > t0 + 1 && t < t1 - 1), t1].sort((p, q) => p - q);
            for (let k = 0; k + 1 < cuts.length; k++) put(cuts[k], cuts[k + 1], Math.min(f.ceilingHeight, s ? underside(s, f, rise, pt((cuts[k] + cuts[k + 1]) / 2)) : deck), false);
          }
        }
      }
    }
  return res;
}

/** 直階段の脇の辺に沿った、桁の下の線（踏板の天端から 230 下）: 辺の始まりからの長さ t の所で h0 + k × t */
function slopeLine(s: Stair, f: Floor, rise: number, alongX: boolean, org: number): { h0: number; k: number } | null {
  if (s.kind !== 'straight' || (s.entry === 'w' || s.entry === 'e') !== alongX) return null;
  const { from, to } = stairSpan(s, f, rise);
  const n = effectiveStepCount(to - from, s);
  const ps = stairLayout(s, n).pieces;
  if (ps.length < 2) return null;
  const mid = (q: (typeof ps)[number]) => (alongX ? q.minX + q.maxX : q.minY + q.maxY) / 2 - org;
  const [a, b] = [ps[0], ps[ps.length - 1]];
  const h = (to - from) / n;
  const k = (h * (b.i - a.i)) / (mid(b) - mid(a));
  return { h0: from + h * a.i - 230 - k * mid(a), k };
}

/** 階段の、その位置の段の下の線（桁の下まで = 段の天端から 1 段と 100 下。その階の床から mm） */
function underside(s: Stair, f: Floor, rise: number, p: Vec2): number {
  const { from, to } = stairSpan(s, f, rise);
  const n = effectiveStepCount(to - from, s);
  const h = (to - from) / n;
  const hit = stairLayout(s, n).pieces.filter((q) => p.x >= q.minX - 1 && p.x <= q.maxX + 1 && p.y >= q.minY - 1 && p.y <= q.maxY + 1);
  return hit.length ? Math.max(0, from + h * (Math.min(...hit.map((q) => q.i)) - 1) - 100) : Infinity;
}

/** 階段の段の境の位置（辺に沿った mm） */
function stepLines(s: Stair, alongX: boolean, org: number): number[] {
  return [...new Set(stairLayout(s, effectiveStepCount(0, s)).pieces.flatMap((q) => (alongX ? [q.minX, q.maxX] : [q.minY, q.maxY])).map((v) => Math.round(v - org)))];
}

export interface MidTakeoff {
  count: number;
  /** 途中の床の面積（㎡。延床には入れない） */
  area: number;
  /** 途中の床の縁の手すり（m） */
  guard: number;
  /** 側面をふさぐ壁（㎡。下の階の壁の無い所） */
  side: number;
}

/** 見積の拾い: 途中の高さの床。階段そのものの手すりは、階段の金額に入っている */
export function midTakeoff(model: Pick<BuildingModel, 'floors'>): MidTakeoff | null {
  const t: MidTakeoff = { count: 0, area: 0, guard: 0, side: 0 };
  for (const f of model.floors) {
    const up = floorBeside(model, f, 1);
    if (!up) continue;
    for (const m of midLevelsOf(f)) {
      t.count++;
      t.area += Math.abs(polygonArea(m.polygon)) / 1e6;
      for (const [a, b] of midGuards(model, f, m)) t.guard += Math.hypot(b.x - a.x, b.y - a.y) / 1000;
      for (const s of midSides(model, f, m)) if (!s.cavity) t.side += (Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) * (up.elevation - f.elevation - (s.low + (s.lowB ?? s.low)) / 2)) / 1e6;
    }
  }
  if (!t.count) return null;
  const r = (v: number, k: number) => Math.round(v * k) / k;
  return { count: t.count, area: r(t.area, 100), guard: r(t.guard, 10), side: r(t.side, 10) };
}

/** 途中の床の端にそろう四角い吹抜から、途中の床の分を除いた形（それ以外の形は、そのまま） */
export function voidWithoutMid(poly: Vec2[], holes: Rect[]): Vec2[] {
  const b = midBox(poly);
  if (Math.abs(Math.abs(polygonArea(poly)) - (b.maxX - b.minX) * (b.maxY - b.minY)) > 1e4) return poly;
  for (const h of holes) {
    const wide = h.minX <= b.minX + 100 && h.maxX >= b.maxX - 100;
    const tall = h.minY <= b.minY + 100 && h.maxY >= b.maxY - 100;
    if (tall && !wide && h.maxX > b.minX && h.minX < b.maxX) {
      if (h.minX <= b.minX + 100) b.minX = h.maxX;
      else if (h.maxX >= b.maxX - 100) b.maxX = h.minX;
    } else if (wide && !tall && h.maxY > b.minY && h.minY < b.maxY) {
      if (h.minY <= b.minY + 100) b.minY = h.maxY;
      else if (h.maxY >= b.maxY - 100) b.maxY = h.minY;
    }
  }
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
}

/** 平面図に描く途中の床: 上の階の図（here = false）では床と室名、床のある階の図（here = true）では頭の上の破線 */
export interface MidMark {
  polygon: Vec2[];
  name: string;
  /** 「1FL+1,994」 */
  text: string;
  guards: [Vec2, Vec2][];
}

export function midMarksAbove(model: Pick<BuildingModel, 'floors'>, f: Floor): MidMark[] {
  const up = floorBeside(model, f, 1);
  if (!up) return [];
  return midLevelsOf(f).map((m) => ({ polygon: m.polygon, name: m.name ?? '途中の床', text: `${f.level < 1 ? `B${1 - f.level}` : f.level}FL${midLabel(m, up.elevation - f.elevation)}`, guards: midGuards(model, f, m) }));
}

export const midMarksBelow = (model: Pick<BuildingModel, 'floors'>, f: Floor): MidMark[] => {
  const below = floorBeside(model, f, -1);
  return below ? midMarksAbove(model, below) : [];
};

/**
 * 上の階の平面図に描く部屋: 途中の床を部屋として足し、吹抜からその分を除き、途中の床から昇る階段の下になる区画は階段として扱う（室名を書かない）。
 * 描くためだけの形（面積・モデルは変えない）。途中の床が無ければ f.rooms そのもの
 */
export function midDrawnRooms(model: Pick<BuildingModel, 'floors'>, f: Floor): Room[] {
  const marks = midMarksBelow(model, f);
  if (!marks.length) return f.rooms;
  const holes = midHoles(model, f);
  const covered = (r: Room) => {
    const b = midBox(r.polygon);
    const over = holes.reduce((s, h) => s + Math.max(0, Math.min(b.maxX, h.maxX) - Math.max(b.minX, h.minX)) * Math.max(0, Math.min(b.maxY, h.maxY) - Math.max(b.minY, h.minY)), 0);
    return over >= 0.8 * (b.maxX - b.minX) * (b.maxY - b.minY);
  };
  return [
    ...f.rooms.map((r): Room => (r.type === 'void' ? { ...r, polygon: voidWithoutMid(r.polygon, holes) } : covered(r) ? { ...r, type: 'stairs' } : r)),
    ...marks.map((m, i): Room => {
      const b = midBox(m.polygon);
      return { id: `mid-${i}`, name: m.name, type: 'hall', polygon: m.polygon, area: Math.abs(polygonArea(m.polygon)) / 1e6, labelPos: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } };
    }),
  ];
}
