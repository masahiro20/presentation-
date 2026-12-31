/**
 * 屋根の「箱」（three 非依存）: つながった 1 枚の屋根を線で分け、箱ごとに高さ・掛け方を変える。
 *
 * 御社の 3D では、2 階を 2 つの箱に分けて片方の屋根を 0.4〜0.5m 高くする家がある。平面図には高さが書かれていないので、画面で分けて決める。
 * 箱 = RoofPatch の loop（階の座標 mm）に box の印を付けたもの。範囲は「loop の中で、その階の外形に入り、上の階が載らない所」。
 * 分ける前の塊の手直しは一覧に残しておき（箱に覆われて効かない）、箱をひとつに戻すとそのまま生き返る。
 */
import { distToLoops, floorGrid, manualLoopsOf, maskComponents, patchFor, patchLoop, roofLoops } from './roofGrid';
import { raiseOf } from './roofHeight';
import { diagonalEdges } from './roofFootprint';
import { bboxOf, insideLoops } from './geometry';
import { rectArea, rectsOutline, type Rect } from './rects';
import type { BuildingModel, Floor, RoofHigh, RoofKind, RoofPatch, Vec2 } from './types';

/** 分けた箱の、いちばん細い幅（mm） */
export const BOX_MIN_MM = 900;
/** 箱を高くする範囲（壁の上端から mm） */
export const BOX_RAISE_MAX = 3000;

export const isRoofBox = (p: RoofPatch): boolean => !!p.box && !p.omit && !!patchLoop(p);
export const boxesOf = (patches: RoofPatch[] | undefined, level: number): RoofPatch[] => (patches ?? []).filter((p) => p.level === level && isRoofBox(p));

export type CutAxis = 'x' | 'z';
export interface RoofCut {
  /** x = 図面の縦の線（左右に分ける）、z = 横の線（上下に分ける） */
  axis: CutAxis;
  at: number;
}
export interface CutChoice extends RoofCut {
  /** corner = 外壁の角、upper = 上の階の外壁の線、wall = 間仕切りの線 */
  why: 'corner' | 'upper' | 'wall';
}
export const CUT_WHY_LABEL: Record<CutChoice['why'], string> = { corner: '外壁の角', upper: '上の階の外壁', wall: '間仕切り' };

const clip = (r: Rect, axis: CutAxis, lo: number, hi: number): Rect => (axis === 'x' ? { ...r, minX: Math.max(r.minX, lo), maxX: Math.min(r.maxX, hi) } : { ...r, minY: Math.max(r.minY, lo), maxY: Math.min(r.maxY, hi) });
const solid = (r: Rect) => r.maxX - r.minX > 1 && r.maxY - r.minY > 1;
/** 辺で接しているか（角だけの接しは数えない） */
const joined = (a: Rect, b: Rect) => {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return (w > -1 && h > 1) || (h > -1 && w > 1);
};
function pieces(rects: Rect[]): Rect[][] {
  const left = [...rects];
  const out: Rect[][] = [];
  while (left.length) {
    const g = [left.pop()!];
    for (let i = 0; i < g.length; i++)
      for (let k = left.length - 1; k >= 0; k--) if (joined(g[i], left[k])) g.push(...left.splice(k, 1));
    out.push(g);
  }
  return out;
}

/** 塊（重ならない四角形）を線で分けた、つながりごとの四角形。分けられないとき（細すぎる箱ができる・片側が空）は null */
export function cutRects(rects: Rect[], cut: RoofCut): Rect[][] | null {
  const sides = [clip2(rects, cut.axis, -Infinity, cut.at), clip2(rects, cut.axis, cut.at, Infinity)];
  if (sides.some((s) => !s.length)) return null;
  const parts = sides.flatMap(pieces);
  for (const p of parts) {
    const b = bboxOfRects(p);
    if (Math.min(b.maxX - b.minX, b.maxY - b.minY) < BOX_MIN_MM || p.reduce((s, r) => s + rectArea(r), 0) < 1.5e6) return null;
  }
  return parts;
}
const clip2 = (rects: Rect[], axis: CutAxis, lo: number, hi: number) => rects.map((r) => clip(r, axis, lo, hi)).filter(solid);
const bboxOfRects = (rs: Rect[]): Rect => ({ minX: Math.min(...rs.map((r) => r.minX)), maxX: Math.max(...rs.map((r) => r.maxX)), minY: Math.min(...rs.map((r) => r.minY)), maxY: Math.max(...rs.map((r) => r.maxY)) });

/** 斜めの外壁に掛かる塊は分けない（箱の縁が四角の階段になる） */
export function canCut(f: Floor, rects: Rect[]): boolean {
  const near = (e: { a: Vec2; b: Vec2 }) => rects.some((r) => [0.1, 0.5, 0.9].some((t) => {
    const p = { x: e.a.x + (e.b.x - e.a.x) * t, y: e.a.y + (e.b.y - e.a.y) * t };
    return p.x > r.minX - 200 && p.x < r.maxX + 200 && p.y > r.minY - 200 && p.y < r.maxY + 200;
  }));
  return !diagonalEdges(roofLoops(f)).some((e) => e.L >= 300 && near(e));
}

/** 分ける線の候補（外壁の角 → 上の階の外壁 → 長い間仕切り）。先頭がいちばんのおすすめ */
export function cutChoices(floors: Floor[], f: Floor, rects: Rect[]): CutChoice[] {
  if (!canCut(f, rects)) return [];
  const b = bboxOfRects(rects);
  const upper = floors.filter((x) => x.level > f.level).flatMap(roofLoops);
  const raw: (CutChoice & { rank: number })[] = [];
  const add = (axis: CutAxis, at: number, why: CutChoice['why']) => {
    const [lo, hi] = axis === 'x' ? [b.minX, b.maxX] : [b.minY, b.maxY];
    if (at < lo + BOX_MIN_MM - 1 || at > hi - BOX_MIN_MM + 1) return;
    const mid = Math.abs((at - lo) / (hi - lo) - 0.5);
    raw.push({ axis, at: Math.round(at), why, rank: { corner: 0, upper: 1, wall: 2 }[why] + mid });
  };
  const near = (p: Vec2) => distToLoops(p, rects.map((r) => [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }])) < 150;
  for (const p of roofLoops(f).flat()) if (near(p)) (add('x', p.x, 'corner'), add('z', p.y, 'corner'));
  for (const p of upper.flat()) if (near(p)) (add('x', p.x, 'upper'), add('z', p.y, 'upper'));
  for (const w of f.walls) {
    const [dx, dy] = [Math.abs(w.b.x - w.a.x), Math.abs(w.b.y - w.a.y)];
    if (w.exterior || Math.max(dx, dy) < 1800 || Math.min(dx, dy) > 5 || !near({ x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 })) continue;
    if (dx < dy) add('x', w.a.x, 'wall');
    else add('z', w.a.y, 'wall');
  }
  const out: typeof raw = [];
  for (const c of raw.sort((p, q) => p.rank - q.rank)) if (!out.some((o) => o.axis === c.axis && Math.abs(o.at - c.at) < 200) && cutRects(rects, c)) out.push(c);
  return out.map(({ axis, at, why }) => ({ axis, at, why }));
}

/** いまの塊の姿（分けた箱が受け継ぐ） */
export interface MassLook {
  level: number;
  rects: Rect[];
  patch?: RoofPatch;
  kind: RoofKind;
  high: RoofHigh;
}

/** 塊（または箱）を線で分けて、箱の手直しを model に入れる。掛け方・向き・勾配・軒は元のまま。できた箱を返す（分けられなければ空） */
export function splitMass(model: Pick<BuildingModel, 'roofPatches'>, ms: MassLook, cut: RoofCut, stamp: string): RoofPatch[] {
  const parts = cutRects(ms.rects, cut);
  if (!parts) return [];
  const { id: _id, at: _at, loop: _loop, rect: _rect, source: _source, box: _box, ...look } = ms.patch ?? ({} as RoofPatch);
  const made = parts.map((rs, i): RoofPatch => {
    const big = [...rs].sort((a, b) => rectArea(b) - rectArea(a))[0];
    const loop = rectsOutline(rs).sort((a, b) => boxArea(b) - boxArea(a))[0];
    return { ...JSON.parse(JSON.stringify(look)), id: `B${ms.level}-${stamp}-${i}`, level: ms.level, at: { x: (big.minX + big.maxX) / 2, y: (big.minY + big.maxY) / 2 }, kind: ms.kind, ...(ms.kind === 'shed' ? { high: ms.high } : {}), loop, box: true };
  });
  model.roofPatches = [...(model.roofPatches ?? []).filter((p) => !(ms.patch?.box && p.id === ms.patch.id)), ...made];
  return made;
}
const boxArea = (l: Vec2[]) => {
  const b = bboxOf(l);
  return (b.maxX - b.minX) * (b.maxY - b.minY);
};

/** 2 つの箱が辺で接しているか */
export function boxesTouch(p: RoofPatch, q: RoofPatch): boolean {
  const [a, b] = [patchLoop(p)!, patchLoop(q)!];
  // a の辺のどこかの両側 60mm が、片方ずつの箱に入る
  return a.some((s, i) => {
    const e = a[(i + 1) % a.length];
    const L = Math.hypot(e.x - s.x, e.y - s.y);
    if (L < 1) return false;
    const n = { x: -(e.y - s.y) / L, y: (e.x - s.x) / L };
    const steps = Math.max(2, Math.ceil(L / 400));
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps;
      const m = { x: s.x + (e.x - s.x) * t, y: s.y + (e.y - s.y) * t };
      for (const sg of [60, -60]) if (insideLoops({ x: m.x + n.x * sg, y: m.y + n.y * sg }, [b])) return true;
    }
    return false;
  });
}

/** この箱とつながる箱をすべて外し、分ける前の 1 枚に戻す。外した数を返す */
export function mergeBoxes(model: Pick<BuildingModel, 'roofPatches'>, box: RoofPatch): number {
  const all = boxesOf(model.roofPatches, box.level);
  const group = all.filter((p) => p.id === box.id);
  for (let i = 0; i < group.length; i++) for (const q of all) if (!group.includes(q) && boxesTouch(group[i], q)) group.push(q);
  model.roofPatches = (model.roofPatches ?? []).filter((p) => !group.includes(p));
  if (!model.roofPatches.length) delete model.roofPatches;
  return group.length;
}

/** 手直しが何も残っていないか（自動の塊の手直しは、空になったら消す） */
export const isEmptyPatch = (p: RoofPatch): boolean => !patchLoop(p) && !p.kind && !p.high && !p.ridge && p.pitch == null && p.eaves == null && !p.eavesBy && p.parapet == null && p.topMm == null && !p.raiseMm;
/** 塊の手直しをおまかせに戻す（箱の範囲は残る） */
export function resetPatch(p: RoofPatch): void {
  for (const k of ['kind', 'high', 'ridge', 'pitch', 'eaves', 'eavesBy', 'parapet', 'topMm', 'raiseMm'] as const) delete p[k];
}

/** 屋根を持ち上げて増えた外壁の 1 区間。out = 外へ向く単位の向き、base〜top = 階の壁の上端からの高さ（mm） */
export interface RaisedWall {
  level: number;
  a: Vec2;
  b: Vec2;
  out: Vec2;
  base: number;
  top: number;
}
/** 屋根を持ち上げて増えた外壁（㎡） */
export const raisedWallArea = (model: Pick<BuildingModel, 'floors' | 'roofPatches'>): number => raisedWalls(model).reduce((s, w) => s + (Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) * (w.top - w.base)) / 1e6, 0);

/** 屋根を持ち上げて増えた外壁。上の階の外壁に接する辺は数えず、隣の箱との境は高さの差だけ数える */
export function raisedWalls(model: Pick<BuildingModel, 'floors' | 'roofPatches'>): RaisedWall[] {
  const raised = (model.roofPatches ?? []).filter((p) => raiseOf(p) > 0);
  if (!raised.length) return [];
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  const out: RaisedWall[] = [];
  for (const f of floors) {
    if (!raised.some((p) => p.level === f.level)) continue;
    const regions: { loops: Vec2[][]; raise: number }[] = boxesOf(model.roofPatches, f.level).map((p) => ({ loops: [patchLoop(p)!], raise: raiseOf(p) }));
    const g = floorGrid(floors, floors.indexOf(f), manualLoopsOf(model.roofPatches, f.level));
    for (const c of maskComponents(g.xs, g.zs, g.mask)) regions.push({ loops: rectsOutline(c.rects), raise: raiseOf(patchFor(model.roofPatches, f.level, c, g.xs, g.zs, g.nx)) });
    const upper = floors.filter((x) => x.level > f.level).map(roofLoops);
    for (const r of regions) {
      if (!r.raise) continue;
      for (const l of r.loops)
        l.forEach((a, i) => {
          const b = l[(i + 1) % l.length];
          const L = Math.hypot(b.x - a.x, b.y - a.y);
          const n = Math.max(1, Math.round(L / 100));
          const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
          let last: RaisedWall | null = null;
          for (let k = 0; k < n; k++) {
            const t = (k + 0.5) / n;
            let o1 = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
            let q = { x: a.x + (b.x - a.x) * t + (-(b.y - a.y) / L) * 60, y: a.y + (b.y - a.y) * t + ((b.x - a.x) / L) * 60 };
            if (insideLoops(q, r.loops)) {
              q = { x: q.x - o1.x * 120, y: q.y - o1.y * 120 };
              o1 = { x: -o1.x, y: -o1.y };
            }
            const covered = upper.some((u) => insideLoops(q, u));
            const beside = regions.find((o) => o !== r && insideLoops(q, o.loops));
            const base = covered ? r.raise : (beside?.raise ?? 0);
            if (base >= r.raise) last = null;
            else if (last && last.base === base) last.b = at((k + 1) / n);
            else out.push((last = { level: f.level, a: at(k / n), b: at((k + 1) / n), out: o1, base, top: r.raise }));
          }
        });
    }
  }
  return out;
}
