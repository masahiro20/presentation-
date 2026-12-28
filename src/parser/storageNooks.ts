/**
 * 戸の無い収納（ウォークイン・パントリー・本棚の奥まり）を、隣のホール・LDK から分ける。
 *
 * 袖壁と袖壁の間が口になっている収納は、戸も床の線も無いので、隣の部屋とひと続きの区画になり、
 * 1 つの区画に「ホール」と「ウォークインクローゼット」の 2 つの室名が入る（帖数が書いてあれば tatamiSplit.ts が分けるが、
 * 収納と廊下にはふつう帖数が書かれない）。
 *
 * 決まり: 収納の室名と、収納でない室名が同じ区画に入っているとき、壁の端から壁の向きへまっすぐ伸ばした線
 * （次の壁に当たるまで）を口とみて、1 か所か 2 か所（通り抜け）ふさぐと収納の室名だけが囲まれるなら、そこで分ける。
 * 囲まれた範囲の縁は、口でない所（壁）のほうが長いこと。壁は足さない（升のラベルだけを分ける）。
 *
 * 切り替え: globalThis.__NO_STORAGE_NOOK
 */
import type { Vec2 } from '../core/types';
import type { TatamiSplitGrid, WallEnd } from './tatamiSplit';

const MIN_MOUTH = 400;
const MAX_MOUTH = 2000;
/** 収納の広さ（内法。㎡） */
const MIN_M2 = 0.4;
const MAX_M2 = 9;
/** 縁のうち口の割合の上限 */
const MAX_OPEN = 0.3;

export interface StorageNook {
  cells: number[];
  /** ふさいだ口の長さ（mm） */
  mouths: number[];
}

/**
 * @param at 収納の室名の位置
 * @param others 同じ区画の、収納でない室名・帖数の文字の位置（1 つ以上）
 */
export function storageNook(grid: TatamiSplitGrid, labels: ArrayLike<number>, label: number, at: Vec2, others: Vec2[], ends: WallEnd[]): StorageNook | null {
  if ((globalThis as { __NO_STORAGE_NOOK?: boolean }).__NO_STORAGE_NOOK || !others.length) return null;
  const { w, h, res } = grid;
  const idx = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  const start = idx(at);
  if (start < 0 || labels[start] !== label) return null;
  const banned = new Set(others.map(idx));
  if (banned.has(start)) return null;
  const maxCells = (MAX_M2 * 1e6) / (res * res);
  // 口の候補: 壁の端から、次の壁まで
  const rays: { cells: number[]; len: number }[] = [];
  const seen = new Set<string>();
  for (const e of ends) {
    if (Math.abs(e.dir.x) > 0.02 && Math.abs(e.dir.y) > 0.02) continue;
    if (Math.hypot(e.p.x - at.x, e.p.y - at.y) > 5000) continue;
    const cell = (s: number) => idx({ x: e.p.x + e.dir.x * s, y: e.p.y + e.dir.y * s });
    let s = 0;
    while (s <= e.d + 3 * res && labels[cell(s)] !== label) s += res / 2;
    if (labels[cell(s)] !== label) continue;
    const s0 = s;
    const cells = new Set<number>();
    for (; s - s0 <= MAX_MOUTH && labels[cell(s)] === label; s += res / 2) cells.add(cell(s));
    if (s - s0 > MAX_MOUTH || s - s0 < MIN_MOUTH || cells.has(start)) continue;
    // 上下（左右）に 2 升の太さで、斜めの漏れをふさぐ
    const side = Math.abs(e.dir.x) > 0.5 ? w : 1;
    const thick = [...cells].flatMap((c) => (labels[c + side] === label ? [c, c + side] : [c]));
    const key = `${Math.min(...cells)}-${Math.max(...cells)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rays.push({ cells: thick, len: s - s0 });
  }
  if (!rays.length || rays.length > 80) return null;
  const close = (use: { cells: number[]; len: number }[]): StorageNook | null => {
    const block = new Set(use.flatMap((r) => r.cells));
    if (block.has(start)) return null;
    const got = new Set<number>([start]);
    const stack = [start];
    let edge = 0;
    const hit = use.map(() => false);
    while (stack.length) {
      const c = stack.pop()!;
      if (banned.has(c) || got.size > maxCells) return null;
      for (const d of [1, -1, w, -w]) {
        const n = c + d;
        if (got.has(n)) continue;
        if (block.has(n) && labels[n] === label) {
          use.forEach((r, i) => (hit[i] = hit[i] || r.cells.includes(n)));
          continue;
        }
        if (labels[n] !== label) {
          edge++;
          continue;
        }
        got.add(n);
        stack.push(n);
      }
    }
    const open = use.reduce((s, r) => s + r.len, 0);
    if (hit.some((x) => !x) || (got.size * res * res) / 1e6 < MIN_M2 || open > (open + edge * res) * MAX_OPEN) return null;
    return { cells: [...got], mouths: use.map((r) => Math.round(r.len)) };
  };
  let best: StorageNook | null = null;
  const total = (n: StorageNook) => n.mouths.reduce((s, m) => s + m, 0);
  const take = (n: StorageNook | null) => {
    // 口の合計が短いもの。同じなら広いほう（壁の外の面の線）
    if (n && (!best || total(n) < total(best) - 1.5 * res || (total(n) <= total(best) + 1.5 * res && n.cells.length > best.cells.length))) best = n;
  };
  for (const r of rays) take(close([r]));
  if (best) return best;
  for (let i = 0; i < rays.length; i++) for (let j = i + 1; j < rays.length; j++) if (rays[i].len + rays[j].len <= 2 * 1400) take(close([rays[i], rays[j]]));
  return best;
}
