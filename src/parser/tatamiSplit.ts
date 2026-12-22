/**
 * 図面の帖数に合うように、広く読みすぎた区画を「壁の続きの線」で分ける。
 *
 * 図面の部屋には、壁でも戸でもなく、壁の端と端の間（袖壁の間の口・壁の角の先）で終わる部屋がある:
 *   - キッチンの奥のパントリー（袖壁 2 枚の間が口。「pantry①（2.6帖）」）
 *   - 廊下の突き当たりのファミリークローゼット（「FC（3帖）」。廊下との間に壁も戸も無い）
 * 区画は壁で囲まれた範囲として読むので、こういう部屋は隣（LDK・廊下）とひと続きになり、室名の帖数よりずっと広く読まれる
 * （pantry① 2.6 帖が LDK のキッチン側と一緒に 11.8 帖に、FC 3 帖が廊下と一緒に 4.1 帖に）。
 *
 * 決まり: 室名に帖数があり、読み取った面積がそれより 15% 以上（かつ 1㎡ 以上）広い区画は、
 * 壁の端から壁の向きにまっすぐ伸ばした線（次の壁に当たるまで・1 間 = 1,900mm 以内）で切ってみる。
 * 室名のある側の面積が図面の帖数に合う（6% か 0.35㎡ 以内）切り方があれば、そこで分ける。合う切り方が無ければ何もしない。
 * 壁は足さない（升のラベルだけを分ける。図面にも壁は無い）。
 *
 * 元の動きは globalThis.__NO_TATAMI_SPLIT
 */
import type { Vec2 } from '../core/types';

export interface TatamiSplitGrid {
  w: number;
  h: number;
  res: number;
  cellOf(p: Vec2): [number, number];
}

/** 壁の端（p = 壁の軸の端の点、dir = 壁の外へ向かう向きの単位ベクトル、d = 壁の厚み） */
export interface WallEnd {
  p: Vec2;
  dir: Vec2;
  d: number;
}

const MAX_CUT = 1900;
const MIN_CUT = 300;
const TATAMI_M2 = 1.62;

export interface TatamiSplitResult {
  /** 新しい区画にする升（室名の無い側。つながったかたまりごと） */
  parts: number[][];
  /** 切った線の長さ（mm） */
  cutLen: number;
  /** 室名の側に残る面積の見込み（㎡） */
  keptM2: number;
}

/**
 * 区画 label を、帖数 tatami に合う「壁の続きの線」で分ける。分けないときは null。
 * @param areaM2 区画の今の面積（壁芯まで。㎡）
 * @param anchors 室名・帖数の文字の位置（すべて同じ側に残ること）
 * @param ends 壁の端（切る線の出どころ）。切る線は壁（ラベルの無い升）で終わること
 */
export function splitRegionByTatami(grid: TatamiSplitGrid, labels: Int32Array, label: number, tatami: number, areaM2: number, anchors: Vec2[], ends: WallEnd[]): TatamiSplitResult | null {
  if ((globalThis as { __NO_TATAMI_SPLIT?: boolean }).__NO_TATAMI_SPLIT) return null;
  const target = tatami * TATAMI_M2;
  if (!(tatami >= 1) || areaM2 < target * 1.15 || areaM2 - target < 1.0 || !anchors.length) return null;
  const { w, h, res } = grid;
  const N = w * h;
  const idx = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  let total = 0;
  for (let i = 0; i < N; i++) if (labels[i] === label) total++;
  if (!total) return null;
  const anchorCells = anchors.map(idx).filter((i) => i >= 0 && labels[i] === label);
  if (!anchorCells.length) return null;
  const tol = Math.max(0.35, target * 0.06);
  let best: (TatamiSplitResult & { err: number }) | null = null;
  const seen = new Set<string>();
  for (const e of ends) {
    // 軸平行の壁だけ
    if (Math.abs(e.dir.x) > 0.02 && Math.abs(e.dir.y) > 0.02) continue;
    const nrm = { x: -e.dir.y, y: e.dir.x };
    // 壁の端から外へ: 区画に入るまで（壁の角・直交する壁の厚み）を飛ばし、区画の中を、区画を出るまで進む
    const skipMax = e.d + 3 * res;
    let s = 0;
    let i = -1;
    for (; s <= skipMax; s += res / 2) {
      i = idx({ x: e.p.x + e.dir.x * s, y: e.p.y + e.dir.y * s });
      if (i >= 0 && labels[i] === label) break;
    }
    if (i < 0 || labels[i] !== label) continue;
    const s0 = s;
    const cut: number[] = [];
    let endsAtWall = false;
    for (; s - s0 <= MAX_CUT + res; s += res / 2) {
      const c = { x: e.p.x + e.dir.x * s, y: e.p.y + e.dir.y * s };
      const k = idx(c);
      if (k < 0) break;
      if (labels[k] !== label) {
        // 区画の外の升: 壁（ラベルなし）なら線の終わり。別の区画なら、壁で終わっていないので切らない
        endsAtWall = labels[k] === 0;
        break;
      }
      // 4 近傍で通り抜けられないように、線の両脇の升も入れる（2〜3 升の太さ）
      for (const off of [-res / 2, 0, res / 2]) {
        const q = idx({ x: c.x + nrm.x * off, y: c.y + nrm.y * off });
        if (q >= 0 && labels[q] === label) cut.push(q);
      }
    }
    const cutLen = s - s0;
    if (!endsAtWall || cutLen < MIN_CUT || cutLen > MAX_CUT) continue;
    const key = [...new Set(cut)].sort((a, b) => a - b).slice(0, 4).join(',') + ':' + Math.round(cutLen / res);
    if (seen.has(key)) continue;
    seen.add(key);
    const blocked = new Uint8Array(N);
    for (const k of cut) blocked[k] = 1;
    // 室名のある側（切った線を越えずに届く升）
    const side = new Uint8Array(N);
    const stack: number[] = [];
    for (const a of anchorCells) {
      if (blocked[a] || side[a]) continue;
      side[a] = 1;
      stack.push(a);
    }
    if (!stack.length) continue;
    let kept = 0;
    while (stack.length) {
      const c = stack.pop()!;
      kept++;
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (d < 0 || d >= N || labels[d] !== label || blocked[d] || side[d]) continue;
        side[d] = 1;
        stack.push(d);
      }
    }
    // 室名・帖数の文字が全部同じ側にあること
    if (anchorCells.some((a) => !side[a] && !blocked[a])) continue;
    const cutCells = new Set(cut).size;
    const rest = total - kept - cutCells;
    if (rest <= 0) continue;
    // 切った線の升は室名の側に入れる
    const keptM2 = (areaM2 * (kept + cutCells)) / total;
    const err = Math.abs(keptM2 - target);
    if (err > tol || areaM2 - keptM2 < 0.8) continue;
    if (best && (best.err < err - 1e-6 || (Math.abs(best.err - err) <= 1e-6 && best.cutLen <= cutLen))) continue;
    // 残りを、つながったかたまりごとに分ける（0.4㎡ に満たないかけらは室名の側に残す）
    const minCells = (0.4 * 1e6) / (res * res);
    const done = new Uint8Array(N);
    const parts: number[][] = [];
    for (let k = 0; k < N; k++) {
      if (labels[k] !== label || side[k] || blocked[k] || done[k]) continue;
      const part: number[] = [];
      const st = [k];
      done[k] = 1;
      while (st.length) {
        const c = st.pop()!;
        part.push(c);
        const x = c % w;
        for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
          if (d < 0 || d >= N || labels[d] !== label || side[d] || blocked[d] || done[d]) continue;
          done[d] = 1;
          st.push(d);
        }
      }
      if (part.length >= minCells) parts.push(part);
    }
    if (!parts.length) continue;
    best = { parts, cutLen, keptM2, err };
  }
  return best ? { parts: best.parts, cutLen: best.cutLen, keptM2: best.keptM2 } : null;
}
