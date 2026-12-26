/**
 * 1 つの区画につながって読まれた部屋を、書かれた広さ（帖数・㎡）に合う線で分ける（チケット 68）。
 *
 * tatamiSplit.ts は「壁の端からまっすぐ延ばした線 1 本」だけを試す。実際の境目はほかに、
 *   - 床の仕上げの変わり目・段・框・下がり壁の破線（描かれた線。長さは問わない）
 *   - 書かれた広さより 1 割ほど広いだけの、通路・くぼみの口
 * がある。ここでは壁の続きと描かれた線を「壁から壁へ渡る線」としてそろえ、1 本ずつ区画を切ってみて、
 * 広さの字のある側がその広さにぴったり合い（3%）、もう片側に別の室名がある（または口が 1m 以下の通路・くぼみ）ときだけ分ける。
 * 壁の向こうへも続く線（通り芯・寸法線）と、16cm 以下の同じ間隔で並ぶ線（床板・ハッチ）は使わない。
 * 直角に出会う 2 本（L 字）も試したが、床や家具の線の組み合わせで広さが偶然合いやすく、正しく効いた図面が無かったので入れていない。
 * 壁は足さない（升の番号だけを分ける）。切り替え: globalThis.__NO_AREA_SPLIT
 */
import type { Vec2 } from '../core/types';
import { inPattern, mergedLines } from './floorEdges';
import { OUTSIDE, type Grid } from './raster';
import type { WallEnd } from './tatamiSplit';

type GridLike = Pick<Grid, 'w' | 'h' | 'res' | 'cellOf' | 'data'>;
type Stroke = { a: Vec2; b: Vec2; source?: string; dashed?: boolean };

/** 広さの字（pts = 字と、その室名の位置） */
export interface AreaAnchor {
  name: string;
  /** 同じ部屋の中のコーナーの名前（LDK の「キッチン」など） */
  own?: (name: string) => boolean;
  pts: Vec2[];
  m2: number;
  /** 帖数と ㎡ の両方が書かれていて食い違うときの、もう片方（㎡。階段・収納を含む広さなど） */
  alt?: number;
}

/** 壁から区画の中へ延びる線 */
interface Ray {
  p: Vec2;
  dir: Vec2;
  len: number;
  /** 描かれている区間（p からの距離） */
  drawn: [number, number][];
  /** 壁の端の続きか */
  wall: boolean;
}

export interface AreaSplitResult {
  /** 広さに合った字 */
  anchor: AreaAnchor;
  /** 切り離す側の升（合った字の側でないほう。かたまりごと） */
  parts: number[][];
  keptM2: number;
  why: string;
}

const MIN_LEG = 300;
/** 描かれていない線（壁の続き）の長さの上限 */
const MAX_BARE = 2100;
/** 向こうに室名が無いとき（通路・くぼみの口）の、線の長さの上限 */
const MAX_MOUTH = 1000;

/** 階段 1 つの広さ（㎡）。段が読めていない階段があるとき、広い分がこの範囲なら階段かもしれない */
const STAIR_MIN = 2.5;
const STAIR_MAX = 5.5;

/** 線のうち、描かれている割合 */
const covered = (r: Ray) => r.drawn.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, r.len) - Math.max(a, 0)), 0) / r.len;

export function splitRegionByAreas(grid: GridLike, labels: Int32Array, label: number, areaM2: number, anchors: readonly AreaAnchor[], others: readonly { name: string; p: Vec2 }[], ends: readonly WallEnd[], segs: readonly Stroke[], stairs: readonly { minX: number; minY: number; maxX: number; maxY: number }[] = [], stairMark = false): AreaSplitResult | null {
  if ((globalThis as { __NO_AREA_SPLIT?: boolean }).__NO_AREA_SPLIT || !anchors.length) return null;
  const { w, h, res } = grid;
  const N = w * h;
  const idx = (x: number, y: number): number => {
    const [cx, cy] = grid.cellOf({ x, y });
    return cx < 0 || cy < 0 || cx >= w || cy >= h ? -1 : cy * w + cx;
  };
  const inside = (i: number) => i >= 0 && labels[i] === label;
  let total = 0;
  for (let i = 0; i < N; i++) if (labels[i] === label) total++;
  if (!total) return null;
  const perCell = areaM2 / total;
  let stairM2 = 0;
  for (const st of stairs) {
    for (let y = st.minY + res / 2; y < st.maxY; y += res) for (let x = st.minX + res / 2; x < st.maxX; x += res) if (inside(idx(x, y))) stairM2 += perCell;
  }
  const usable = anchors
    .map((a) => ({ a, cells: a.pts.map((p) => idx(p.x, p.y)).filter(inside), tol: Math.max(0.3, a.m2 * 0.03) }))
    // 階段を除いた広さでもう合っている（階段は後で別の区画に分ける）
    .filter((q) => (Math.abs(areaM2 - stairM2 - q.a.m2) > Math.max(q.tol, q.a.m2 * 0.08) || !stairM2) && (!stairMark || stairM2 >= STAIR_MIN || areaM2 - q.a.m2 > STAIR_MAX))
    .filter((q) => !q.a.alt || Math.abs(areaM2 - q.a.alt) > q.a.alt * 0.08)
    .filter((q) => q.cells.length && areaM2 - q.a.m2 >= Math.max(0.8, q.a.m2 * 0.05));
  if (!usable.length) return null;

  // 壁から延びる線
  const rays: Ray[] = [];
  /** p から dir へ、区画を出るまでの長さ。壁（番号の無い升）で終わらないときは負 */
  const reach = (p: Vec2, dir: Vec2, max: number): number => {
    for (let s = 0; s <= max; s += res / 2) {
      const i = idx(p.x + dir.x * s, p.y + dir.y * s);
      if (inside(i)) continue;
      return i >= 0 && labels[i] === 0 ? s : -s;
    }
    return -max;
  };
  const drawnOn = new Map<string, [number, number][]>();
  const flat = segs.filter((s) => s.source !== 'fill');
  /** 縦横の線の上（±40mm）に描かれている区間（向きの座標） */
  const strokesAt = (vert: boolean, o: number): [number, number][] => {
    const key = `${vert}${Math.round(o / 10)}`;
    let list = drawnOn.get(key);
    if (!list) {
      list = [];
      for (const s of flat) {
        const [oa, ob, ta, tb] = vert ? [s.a.x, s.b.x, s.a.y, s.b.y] : [s.a.y, s.b.y, s.a.x, s.b.x];
        if (Math.abs(oa - o) > 40 || Math.abs(ob - o) > 40 || Math.abs(oa - ob) > 8) continue;
        const pad = s.dashed ? 60 : 5;
        list.push([Math.min(ta, tb) - pad, Math.max(ta, tb) + pad]);
      }
      list.sort((a, b) => a[0] - b[0]);
      const m: [number, number][] = [];
      for (const q of list) {
        const last = m[m.length - 1];
        // 破線の切れ目・文字で切れた所はつなぐ
        if (last && q[0] <= last[1] + 160) last[1] = Math.max(last[1], q[1]);
        else m.push([...q]);
      }
      drawnOn.set(key, (list = m));
    }
    return list;
  };
  /** 線が、端 t の先の壁を越えて、ほかの区画か外まで 20cm 以上続いているか */
  const runsOn = (p: Vec2, dir: Vec2, drawn: readonly [number, number][], t: number, sg: number): boolean => {
    let run = 0;
    for (let s = res; s <= 700; s += res) {
      const q = t + sg * s;
      if (!drawn.some(([a, b]) => a <= q && b >= q)) return false;
      const i = idx(p.x + dir.x * q, p.y + dir.y * q);
      if (i < 0 || (labels[i] !== label && labels[i] > 0) || grid.data[i] === OUTSIDE) run += res;
      if (run >= 200) return true;
    }
    return false;
  };
  const push = (p: Vec2, dir: Vec2, len: number, wall: boolean) => {
    if (len < MIN_LEG) return;
    const vert = Math.abs(dir.y) > 0.5;
    const sg = vert ? dir.y : dir.x;
    const s0 = vert ? p.y : p.x;
    const drawn = strokesAt(vert, vert ? p.x : p.y).map(([a, b]) => (sg > 0 ? [a - s0, b - s0] : [s0 - b, s0 - a]) as [number, number]).filter(([a, b]) => b > -800 && a < len + 800);
    // 壁の向こうへも続いている線は、通り芯・寸法の線（床の境目は壁で終わる）
    if (!wall && (runsOn(p, dir, drawn, 0, -1) || runsOn(p, dir, drawn, len, 1))) return;
    if (!wall && rays.some((r) => r.dir.x === dir.x && r.dir.y === dir.y && Math.hypot(r.p.x - p.x, r.p.y - p.y) < 45)) return;
    rays.push({ p, dir, len, drawn, wall });
  };
  for (const e of ends) {
    if (Math.abs(e.dir.x) > 0.02 && Math.abs(e.dir.y) > 0.02) continue;
    const dir = Math.abs(e.dir.x) > 0.5 ? { x: Math.sign(e.dir.x), y: 0 } : { x: 0, y: Math.sign(e.dir.y) };
    for (let s = 0; s <= e.d + 3 * res; s += res / 2) {
      const p = { x: e.p.x + dir.x * s, y: e.p.y + dir.y * s };
      if (!inside(idx(p.x, p.y))) continue;
      push(p, dir, Math.abs(reach(p, dir, 12000)), true);
      break;
    }
  }
  const lines = mergedLines(flat, 160);
  for (const deg of [0, 90]) {
    const list = lines.get(deg) ?? [];
    list.forEach((l, i) => {
      if (l.t1 - l.t0 < 600 || inPattern(list, i)) return;
      const vert = deg === 90;
      const o = l.o * (vert ? l.n.x : l.n.y);
      const at = (t: number): Vec2 => (vert ? { x: o, y: t } : { x: t, y: o });
      // 描かれた線の真ん中の点から、両側の壁まで
      for (const f of [0.15, 0.5, 0.85]) {
        const m = l.t0 + (l.t1 - l.t0) * f;
        const c = at(m);
        if (!inside(idx(c.x, c.y))) continue;
        for (const sg of [1, -1]) {
          const dir = vert ? { x: 0, y: sg } : { x: sg, y: 0 };
          const back = reach(c, { x: -dir.x, y: -dir.y }, 12000);
          if (back <= 0) continue;
          const p = at(m - sg * (back - res / 2));
          push(p, dir, Math.abs(reach(p, dir, 12000)), false);
        }
      }
    });
  }

  /** 部屋の境として使える線か: 端から端まで 7 割以上描かれているか、壁の端の続き（短い）。どちらも壁で終わる */
  const usableLine = (r: Ray) => (covered(r) >= 0.7 || (r.wall && r.len <= MAX_BARE)) && labels[idx(r.p.x + r.dir.x * (r.len + res), r.p.y + r.dir.y * (r.len + res))] === 0;
  /** 線の升（太さ 2〜3 升。4 近傍で通り抜けられない） */
  const cellsOf = (r: Ray): number[] => {
    const out = new Set<number>();
    for (let s = -res; s <= r.len + res / 2; s += res / 2)
      for (const off of [-res / 2, 0, res / 2]) {
        const i = idx(r.p.x + r.dir.x * s - r.dir.y * off, r.p.y + r.dir.y * s + r.dir.x * off);
        if (inside(i)) out.add(i);
      }
    return [...out];
  };
  /** 区画の中を start から、blocked と done を越えずに塗り広げる */
  const flood = (start: number, blocked: Uint8Array, done: Uint8Array): number[] => {
    const q = [start];
    done[start] = 1;
    for (let k = 0; k < q.length; k++) {
      const c = q[k];
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (d < 0 || d >= N || labels[d] !== label || blocked[d] || done[d]) continue;
        done[d] = 1;
        q.push(d);
      }
    }
    return q;
  };
  const names = [...anchors.flatMap((a) => a.pts.map((p) => ({ name: a.name, i: idx(p.x, p.y) }))), ...others.map((o) => ({ name: o.name, i: idx(o.p.x, o.p.y) }))].filter((q) => inside(q.i));
  const blocked = new Uint8Array(N);
  const side = new Uint8Array(N);
  let best: { score: number; anchor: AreaAnchor; ray: Ray; cut: number[]; keptM2: number } | null = null;
  for (const r of rays) {
    if (!usableLine(r)) continue;
    const cut = cellsOf(r);
    for (const c of cut) blocked[c] = 1;
    for (const u of usable) {
      if (u.cells.some((c) => blocked[c])) continue;
      side.fill(0);
      const kept = flood(u.cells[0], blocked, side).length;
      if (kept + cut.length >= total || u.cells.some((c) => !side[c])) continue;
      const keptM2 = (kept + cut.length / 2) * perCell;
      const err = Math.abs(keptM2 - u.a.m2);
      // 向こうに室名が無くてもよい: 通路・くぼみの口（壁の続きで 1m 以下）か、書かれた広さより 2 割以上広い区画を、端から端まで描かれた線で切るとき
      const mouth = r.wall && r.len <= MAX_MOUTH;
      const full = areaM2 >= u.a.m2 * 1.2 && covered(r) >= 0.95 && !stairMark;
      if (err > (mouth ? Math.max(u.tol, u.a.m2 * 0.05) : u.tol) || areaM2 - keptM2 < 0.8) continue;
      const strangers = names.filter((q) => q.name !== u.a.name && !u.a.own?.(q.name) && !blocked[q.i]);
      const beyond = strangers.filter((q) => !side[q.i]);
      // 別の室名は、みな向こう側に。残っていたら分けたことにならない
      if (beyond.length < strangers.length || (!beyond.length && !mouth && !full)) continue;
      // 向こう側の部屋にも広さの字があるなら、そちらも大きくは外れないこと
      const rest = anchors.filter((o) => o !== u.a);
      if (rest.length === 1 && beyond.some((q) => q.name === rest[0].name) && Math.abs(areaM2 - keptM2 - rest[0].m2) > rest[0].m2 * 0.2) continue;
      const score = (err / u.a.m2) * 100 + (r.len * (1 - covered(r))) / 700 - (beyond.length ? 2 : 0);
      if (!best || score < best.score) best = { score, anchor: u.a, ray: r, cut, keptM2 };
    }
    for (const c of cut) blocked[c] = 0;
  }
  if (!best) return null;
  const { anchor, ray, cut, keptM2 } = best;
  // 残りを、つながったかたまりごとに（切った線の升と、0.4㎡ に満たないかけらは、合った側に残す）
  for (const c of cut) blocked[c] = 1;
  const done = new Uint8Array(N);
  for (const p of anchor.pts) {
    const i = idx(p.x, p.y);
    if (inside(i) && !done[i]) flood(i, blocked, done);
  }
  const minCells = (0.4 * 1e6) / (res * res);
  const parts: number[][] = [];
  for (let k = 0; k < N; k++) {
    if (labels[k] !== label || blocked[k] || done[k]) continue;
    const part = flood(k, blocked, done);
    if (part.length >= minCells) parts.push(part);
  }
  if (!parts.length) return null;
  return { anchor, parts, keptM2, why: `${ray.wall ? '壁の続き' : '描かれた線'} ${Math.round(ray.len)}mm（描かれた割合 ${Math.round(covered(ray) * 100)}%）` };
}
