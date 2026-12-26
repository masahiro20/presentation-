/**
 * 図面に書かれた帖数・㎡ よりずっと小さく読まれた部屋の、取られた床を戻す（チケット 68）。
 *
 * 離れた壁の芯がたまたま一直線に並ぶと、間のキッチンの台の縁などの細い線が「開口だけの壁」（幅 2.4m 以上で、通り口の印が無い）になり、
 * LDK のキッチン側が隣の区画（ホール・物入・階段）に取られることがある。その開口を外して分け直したら書かれた広さに合うときだけ外す。
 * 合う答えが無い・別の名前の部屋がつながる・ほかの部屋の広さが悪くなるときは、何もしない。切り替え: globalThis.__NO_SHORT_ROOM
 */
import type { Vec2 } from '../core/types';
import { WALL, type Grid } from './raster';

/** 広さの書かれた部屋（字の位置と、書かれた ㎡） */
export interface LabeledRoom {
  name: string;
  p: Vec2;
  m2: number;
}

/** 区画ごとの広さ（壁芯まで。升の広さに、まわりの壁の厚みの半分を足した見積り） */
export function regionAreas(grid: Grid, labels: Int32Array, count: number, wallD: number): Float64Array {
  const { w, h, res, data } = grid;
  const cells = new Float64Array(count);
  const edge = new Float64Array(count);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (!l) continue;
    cells[l]++;
    const x = i % w;
    if (x > 0 && data[i - 1] === WALL) edge[l]++;
    if (x < w - 1 && data[i + 1] === WALL) edge[l]++;
    if (i >= w && data[i - w] === WALL) edge[l]++;
    if (i < w * (h - 1) && data[i + w] === WALL) edge[l]++;
  }
  return cells.map((n, l) => (n * res * res + (edge[l] * res * wallD) / 2) / 1e6);
}

/** 開口を外す前に小さすぎると見る割合・外した後に合うと見る割合 */
const SHORT = 0.8;
const FIT = 0.06;
/** 部屋の中の階段（後で別の区画に分ける）の広さの上限（㎡） */
const STAIR_MAX = 4.6;

export interface ShortGap {
  /** 外すと通れるようになる升 */
  cells: number[];
  /** 両側の点 */
  sides: [Vec2, Vec2];
}

/**
 * 帖数より小さく読まれた部屋について、外すと帖数に合う開口（gaps の添字）を選ぶ。
 * split は、升の写しを室名で分け直す関数（assemble.ts の splitMergedRegions）。broken は分け直した後に残る「別の名前どうしがつながった区画」の数
 */
export function openShortRooms(grid: Grid, rooms: readonly LabeledRoom[], gaps: readonly ShortGap[], wallD: number, split: (g: Grid) => void, broken: (labels: Int32Array) => number, stairsIn: (labels: Int32Array, l: number) => boolean, trace?: string[]): number[] {
  if ((globalThis as { __NO_SHORT_ROOM?: boolean }).__NO_SHORT_ROOM || !rooms.length || !gaps.length) return [];
  const { w, h } = grid;
  const at = (labels: Int32Array, p: Vec2) => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < w && y < h ? labels[y * w + x] : 0;
  };
  const measure = (open: readonly number[]) => {
    const g = Object.create(Object.getPrototypeOf(grid), Object.getOwnPropertyDescriptors(grid)) as Grid;
    Object.defineProperty(g, 'data', { value: grid.data.slice() });
    for (const k of open) for (const c of gaps[k].cells) g.data[c] = 0;
    split(g);
    const { labels, sizes } = g.labelComponents();
    const m2 = regionAreas(g, labels, sizes.length, wallD);
    const err = rooms.map((r) => {
      const l = at(labels, r.p);
      if (!l) return -1;
      // 部屋の中に階段があれば、階段の分だけ広くてよい
      const over = m2[l] - r.m2;
      return (stairsIn(labels, l) && over > 0 ? Math.max(0, over - STAIR_MAX) : over) / r.m2;
    });
    return { err, broken: broken(labels), labels };
  };
  let now = measure([]);
  const chosen: number[] = [];
  for (let guard = 0; guard < 3; guard++) {
    let best: { k: number; m: typeof now; room: number } | null = null;
    for (let ri = 0; ri < rooms.length; ri++) {
      if (now.err[ri] >= SHORT - 1) continue;
      const l = at(now.labels, rooms[ri].p);
      if (!l) continue;
      gaps.forEach((gp, k) => {
        if (chosen.includes(k)) return;
        const [a, b] = gp.sides.map((p) => at(now.labels, p));
        if (a === b || (a !== l && b !== l) || !a || !b) return;
        const m = measure([...chosen, k]);
        trace?.push(`帖数に足りない ${rooms[ri].name}: ${(now.err[ri] * 100).toFixed(0)}% → 開口 ${k} を外すと ${(m.err[ri] * 100).toFixed(1)}%（つながり ${now.broken}→${m.broken}）`);
        if (Math.abs(m.err[ri]) > FIT || m.broken > now.broken) return;
        // ほかの部屋の広さを悪くしない
        if (m.err.some((e, i) => i !== ri && Math.abs(e) > Math.abs(now.err[i]) + 0.03)) return;
        if (!best || Math.abs(m.err[ri]) < Math.abs(best.m.err[best.room])) best = { k, m, room: ri };
      });
    }
    if (!best) break;
    const b = best as { k: number; m: typeof now; room: number };
    chosen.push(b.k);
    now = b.m;
  }
  return chosen;
}
