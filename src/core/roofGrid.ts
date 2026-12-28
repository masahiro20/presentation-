/**
 * 屋根の塊の分け方（three 非依存）。
 *
 * 屋根は「階の外形のうち、上の階が載らない範囲のつながった所（塊）」ごとに掛ける。
 * 3D の屋根（scene/roof.ts）と、立面図の屋根の線から塊ごとの掛け方を読む処理（parser/elevationRoof.ts）が
 * 同じ分け方を使えるよう、格子と塊の計算だけをここに置く。
 */
import { OUTDOOR_TYPES, type Floor, type RoofPatch, type Vec2 } from './types';
import { insideLoops } from './geometry';
import { isOpenSkyBalcony } from './balcony';
import { courtsAbove } from './courtyard';
import { splitSlants, type Rect } from './rects';

/**
 * 屋根を架ける範囲の輪郭。外形が読めていない階（壁に隙間があって外形が追えなかった・画像の図面）は、
 * 屋根が丸ごと出ない（「屋根が表示されない」）ので、屋内の部屋の区画を代わりに使う
 */
export function roofLoops(f: Floor): Vec2[][] {
  const loops = f.outline.filter((l) => l.length >= 3);
  if (loops.length) return loops;
  return f.rooms.filter((r) => r.polygon.length >= 3 && !OUTDOOR_TYPES.includes(r.type)).map((r) => r.polygon);
}

/** 手で描いた屋根の範囲（足した屋根・屋根なし）: 多角形（loop）か四角形（rect）。無ければ自動の塊の手直し */
export function patchLoop(p: RoofPatch): Vec2[] | undefined {
  if (p.loop && p.loop.length >= 3) return p.loop;
  if (p.rect) {
    const r = p.rect;
    return [
      { x: r.minX, y: r.minY },
      { x: r.maxX, y: r.minY },
      { x: r.maxX, y: r.maxY },
      { x: r.minX, y: r.maxY },
    ];
  }
  return undefined;
}
/** この階の手で描いた範囲（足した屋根・屋根なし）。自動の屋根からはこの範囲を除く */
export const manualLoopsOf = (patches: RoofPatch[] | undefined, level: number): Vec2[][] => (patches ?? []).filter((p) => p.level === level).map(patchLoop).filter((l): l is Vec2[] => !!l);

/** 上の階の外壁とほぼ同じ線とみなす、外形どうしのずれ (mm) */
const SLIVER = 120;
function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * u - p.x, a.y + dy * u - p.y);
}

/** 屋根の格子（座標を圧縮した升目）と、この範囲・上の範囲のマスク */
export interface RoofGrid {
  polys: Vec2[][];
  xs: number[];
  zs: number[];
  nx: number;
  nz: number;
  mask: Uint8Array;
  maskUpper: Uint8Array;
}

/**
 * 屋根の格子: 輪郭の頂点で座標を圧縮し、この範囲（上の範囲が載らず、除く範囲にも入らない所）と上の範囲をマスクにする。
 * 格子の目が範囲に入るかは、中心 1 点ではなく 3 × 3 の点で見る（斜めの外壁の目は中心がちょうど辺の上に乗り、
 * 入らない扱いになって屋根に穴が開いていた: 事例01の隅切りの LDK）。3 点以上入れば屋根を掛け、斜めの辺で切り落とす
 */
export function gridOfLoops(polys: Vec2[][], higher: Vec2[][][], exclude: Vec2[][] = [], open: Vec2[][] = []): RoofGrid {
  // 上の階の斜めの辺でも升目を細かくする（この階の辺は下で足す）
  const all = [...polys, ...splitSlants(higher.flat()), ...exclude, ...open].flat();
  // 45° ではない斜めの長い辺（振れた棟）: 辺の上に 455mm ごとの点を足して、辺に沿う升目を細かくする。
  // 頂点だけで升目を切ると、振れた棟は大きな升目 2〜3 個になり、「9 点のうち 3 点以上が中」の決まりで
  // 棟の角の三角が丸ごと屋根なしになったり、外へ大きくはみ出した升目を切り落とせなかったりする（事例10の 28.5° 振れた LDK の棟）。
  // 45° の辺（隅切り・事例01の LDK）は升目がちょうど半分に切れるので、今までどおり頂点だけ
  /** 45° ではない斜めの長い辺（a → b。n は外向きの法線） */
  const skew: { a: Vec2; ux: number; uy: number; nx: number; ny: number; L: number }[] = [];
  if (!(globalThis as { __NO_ROOF_DIAG_SPLIT?: boolean }).__NO_ROOF_DIAG_SPLIT)
    for (const l of polys)
      for (let i = 0; i < l.length; i++) {
        const a = l[i];
        const b = l[(i + 1) % l.length];
        const dx = Math.abs(b.x - a.x);
        const dy = Math.abs(b.y - a.y);
        const L = Math.hypot(dx, dy);
        if (L < 1800 || dx < 300 || dy < 300) continue;
        const deg = (Math.atan2(Math.min(dx, dy), Math.max(dx, dy)) * 180) / Math.PI;
        if (deg > 42) continue;
        const n = Math.round(L / 455);
        for (let k = 1; k < n; k++) all.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
        const ux = (b.x - a.x) / L;
        const uy = (b.y - a.y) / L;
        let nx = -uy;
        let ny = ux;
        if (insideLoops({ x: (a.x + b.x) / 2 + nx * 80, y: (a.y + b.y) / 2 + ny * 80 }, polys)) [nx, ny] = [-nx, -ny];
        skew.push({ a, ux, uy, nx, ny, L });
      }
  const uniq = (vals: number[]) => {
    const s = vals.slice().sort((a, b) => a - b);
    const out: number[] = [];
    for (const v of s) if (!out.length || v - out[out.length - 1] > 20) out.push(v);
    return out;
  };
  const xs = uniq(all.map((p) => p.x));
  const zs = uniq(all.map((p) => p.y));
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  const mask = new Uint8Array(Math.max(0, nx * nz));
  const maskUpper = new Uint8Array(Math.max(0, nx * nz));
  const inside = (loops: Vec2[][], i: number, j: number) => {
    let n = 0;
    for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.2, 0.5, 0.8]) if (insideLoops({ x: xs[i] + (xs[i + 1] - xs[i]) * fx, y: zs[j] + (zs[j + 1] - zs[j]) * fy }, loops)) n++;
    return n;
  };
  // 上の階とほとんど同じ線の斜めの外壁の上では、上の階に隠れる升目・上の階の壁のすぐ外の升目に、下の階の屋根を掛けない。
  // 掛けると、上の階の外壁の途中に下の階の軒先だけが突き出て、横の細い黒い線になる。globalThis.__NO_ROOF_SLIVER = true で元の動き
  const oldSliver = !!(globalThis as { __NO_ROOF_SLIVER?: boolean }).__NO_ROOF_SLIVER;
  /** 上の階の範囲の中か、その縁から SLIVER 以内 */
  const underUpper = (p: Vec2) => higher.some((h) => insideLoops(p, h) || h.some((l) => l.some((a, i) => distToSeg(p, a, l[(i + 1) % l.length]) < SLIVER)));
  /** 升目の中の、この階に入る点がどれも上の階の下（か、すぐ脇）にある */
  const hidden = (i: number, j: number) => {
    for (const fx of [0.2, 0.5, 0.8])
      for (const fy of [0.2, 0.5, 0.8]) {
        const p = { x: xs[i] + (xs[i + 1] - xs[i]) * fx, y: zs[j] + (zs[j + 1] - zs[j]) * fy };
        if (insideLoops(p, polys) && !underUpper(p)) return false;
      }
    return true;
  };
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const nIn = inside(polys, i, j);
      // 空に開いたバルコニー（ルーフバルコニー・上の階を欠いて作ったバルコニー）には屋根を掛けない。
      // 斜めの辺のバルコニーは升目の半分しか占めないので、外形に入る点の 6 割以上がバルコニーなら、その升目はバルコニー
      const nOpen = open.length && nIn >= 3 ? inside(open, i, j) : 0;
      const inThis = nIn >= 3 && !(exclude.length && inside(exclude, i, j) >= 5) && !(nOpen >= 3 && nOpen >= nIn * 0.6);
      const inUpper = higher.some((h) => inside(h, i, j) >= 5) || (!oldSliver && inThis && higher.some((h) => inside(h, i, j) > 0) && hidden(i, j));
      mask[j * nx + i] = inThis && !inUpper ? 1 : 0;
      maskUpper[j * nx + i] = inUpper ? 1 : 0;
    }
  // 振れた棟の辺の外 70cm までの升目にも屋根を掛ける（3D では、辺から軒の出だけ外の線で切り落とす）。
  // 升目の「3 点以上が中」だけで決めると、屋根の端が升目の階段になり、軒先がのこぎりの歯になる
  if (skew.length)
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        if (mask[j * nx + i] || maskUpper[j * nx + i]) continue;
        let near = false;
        for (const fx of [0.2, 0.5, 0.8]) {
          for (const fy of [0.2, 0.5, 0.8]) {
            const px = xs[i] + (xs[i + 1] - xs[i]) * fx;
            const py = zs[j] + (zs[j + 1] - zs[j]) * fy;
            if (skew.some((e) => {
              const t = (px - e.a.x) * e.ux + (py - e.a.y) * e.uy;
              const d = (px - e.a.x) * e.nx + (py - e.a.y) * e.ny;
              if (!(t >= -300 && t <= e.L + 300 && d > -150 && d <= 700)) return false;
              if (oldSliver) return true;
              // 辺のすぐ内側が上の階の下なら、ここは軒ではなく上の階の外壁の前
              const c = Math.max(0, Math.min(e.L, t));
              return !underUpper({ x: e.a.x + e.ux * c - e.nx * SLIVER, y: e.a.y + e.uy * c - e.ny * SLIVER });
            })) near = true;
          }
        }
        if (!near) continue;
        // 横に長い升目は、端が辺に近いだけで、反対の端が建物から何 m も離れることがある（屋根の細い棒が突き出る）。遠い点のある升目には掛けない
        if (!(globalThis as { __NO_ROOF_FAR_CELL?: boolean }).__NO_ROOF_FAR_CELL && [0, 1].some((fx) => [0, 1].some((fy) => distToLoops({ x: xs[i + fx], y: zs[j + fy] }, polys) > 1500))) continue;
        if ((exclude.length && inside(exclude, i, j) >= 5) || (open.length && inside(open, i, j) >= 3) || higher.some((h) => inside(h, i, j) >= 5)) continue;
        mask[j * nx + i] = 1;
      }
  // 塊が丸ごと、上の階の下か上の階の外壁のすぐ脇（外形のわずかなずれ）だけなら、下屋ではない
  if (!oldSliver && higher.length)
    for (const comp of maskComponents(xs, zs, mask)) if ([...comp.cells].every((c) => hidden(c % nx, Math.floor(c / nx)))) for (const c of comp.cells) mask[c] = 0;
  return { polys, xs, zs, nx, nz, mask, maskUpper };
}

/** 階 k の屋根の格子: この階の外形（上の階が載らない所。手で描いた範囲は除く）と上の階の範囲 */
export function floorGrid(floors: Floor[], k: number, exclude: Vec2[][] = []): RoofGrid & { f: Floor } {
  const f = floors[k];
  const higher = floors.slice(k + 1).map((h) => roofLoops(h));
  const open = f.rooms.filter((r) => isOpenSkyBalcony(floors, k, r)).map((r) => r.polygon);
  // 上の階に載る中庭（地下の上の中庭など）の下には、この階の屋根を掛けない（core/courtyard.ts）
  const courts = courtsAbove(f);
  return { f, ...gridOfLoops(roofLoops(f), higher, courts.length ? [...exclude, ...courts] : exclude, open) };
}

/** 点から輪郭までの距離（中なら 0） */
export function distToLoops(p: Vec2, loops: Vec2[][]): number {
  if (insideLoops(p, loops)) return 0;
  let best = Infinity;
  for (const l of loops)
    l.forEach((a, i) => {
      const b = l[(i + 1) % l.length];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
    });
  return best;
}

/** 凸の多角形を、直線（a → b）の両側に分ける */
function splitConvex(poly: Vec2[], a: Vec2, b: Vec2): Vec2[][] {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const d = poly.map((p) => ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / L);
  if (d.every((v) => v > -1) || d.every((v) => v < 1)) return [poly];
  const pos: Vec2[] = [];
  const neg: Vec2[] = [];
  poly.forEach((p, i) => {
    const j = (i + 1) % poly.length;
    if (d[i] >= 0) pos.push(p);
    if (d[i] <= 0) neg.push(p);
    if (d[i] * d[j] < 0) {
      const t = d[i] / (d[i] - d[j]);
      const c = { x: p.x + (poly[j].x - p.x) * t, y: p.y + (poly[j].y - p.y) * t };
      pos.push(c);
      neg.push(c);
    }
  });
  return [pos, neg].filter((q) => q.length >= 3);
}

const areaOf = (q: Vec2[]) => Math.abs(q.reduce((s, p, i) => s + p.x * q[(i + 1) % q.length].y - q[(i + 1) % q.length].x * p.y, 0)) / 2;

/**
 * 斜めの上の階の壁の際に残る三角（下屋の屋根が届かない所）。
 * 升目が上の階に載るかは半分以上で決めるので、上の階の斜めの壁が通る升目では、壁の外の三角に屋根が掛からず、
 * 上から下の階の床が見える穴になる（地下の車庫の上に、振れた 1 階が載る家）。
 * 塊（cmask）に続く升目だけを、上の階の外形の線で正確に切り分け、壁の外・この階の中の切れ端を返す。
 */
export function upperWedges(g: RoofGrid, cmask: Uint8Array, higher: Vec2[][][], blocked: (p: Vec2) => boolean, used: Set<number> = new Set()): Vec2[][] {
  if ((globalThis as { __NO_ROOF_WEDGES?: boolean }).__NO_ROOF_WEDGES || !higher.length) return [];
  const { xs, zs, nx, nz, maskUpper, polys } = g;
  const ring = (l: Vec2[]) => l.map((a, i) => ({ a, b: l[(i + 1) % l.length] }));
  const up = higher.flat().flatMap(ring);
  if (!up.some((e) => Math.abs(e.a.x - e.b.x) > 30 && Math.abs(e.a.y - e.b.y) > 30)) return [];
  const own = polys.flatMap(ring);
  const out: Vec2[][] = [];
  const stack = [...cmask.keys()].filter((c) => cmask[c]);
  while (stack.length) {
    const c = stack.pop()!;
    const ci = c % nx;
    const cj = (c - ci) / nx;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const i = ci + di;
      const j = cj + dj;
      const k = j * nx + i;
      if (i < 0 || j < 0 || i >= nx || j >= nz || !maskUpper[k] || used.has(k)) continue;
      const [x0, x1, y0, y1] = [xs[i], xs[i + 1], zs[j], zs[j + 1]];
      const hits = (e: { a: Vec2; b: Vec2 }) => {
        // 線分を升目で切り取った長さが残るか
        let t0 = 0;
        let t1 = 1;
        for (const [p, d, lo, hi] of [[e.a.x, e.b.x - e.a.x, x0, x1], [e.a.y, e.b.y - e.a.y, y0, y1]]) {
          if (Math.abs(d) < 1e-6) {
            if (p <= lo + 1 || p >= hi - 1) return false;
            continue;
          }
          const [u, v] = [(lo - p) / d, (hi - p) / d];
          t0 = Math.max(t0, Math.min(u, v));
          t1 = Math.min(t1, Math.max(u, v));
        }
        return (t1 - t0) * Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) > 5;
      };
      let parts: Vec2[][] = [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]];
      for (const e of [...up, ...own]) if (hits(e)) parts = parts.flatMap((q) => splitConvex(q, e.a, e.b));
      const keep = parts.filter((q) => {
        const m = { x: q.reduce((s, p) => s + p.x, 0) / q.length, y: q.reduce((s, p) => s + p.y, 0) / q.length };
        return areaOf(q) > 400 && insideLoops(m, polys) && !higher.some((h) => insideLoops(m, h)) && !blocked(m);
      });
      if (!keep.length) continue;
      used.add(k);
      out.push(...keep);
      stack.push(k);
    }
  }
  return out;
}

/** 格子の座標 v が入る区間の番号（無ければ -1） */
export function cellIndex(axis: number[], v: number): number {
  for (let i = 0; i + 1 < axis.length; i++) if (v >= axis[i] && v < axis[i + 1]) return i;
  return -1;
}

/** この塊に当たる手直し（at がその塊の格子の中にある物） */
export function patchFor(patches: RoofPatch[] | undefined, level: number, comp: { cells: Set<number> }, xs: number[], zs: number[], nx: number): RoofPatch | undefined {
  if (!patches) return undefined;
  for (const p of patches) {
    if (p.level !== level || patchLoop(p)) continue; // 手で描いた範囲（足した屋根・屋根なし）は塊の手直しではない
    const i = cellIndex(xs, p.at.x);
    const j = cellIndex(zs, p.at.y);
    if (i >= 0 && j >= 0 && comp.cells.has(j * nx + i)) return p;
  }
  return undefined;
}

/** 屋根の塊 1 つ: 格子の升目・重ならない四角形・外接する四角形 */
export interface RoofComp {
  cells: Set<number>;
  rects: Rect[];
  bbox: Rect;
}

/** マスク（格子）のつながった範囲（4 近傍）。rects は重ならない四角形（行ごとの連続区間を、同じ区間が続く行でまとめたもの） */
export function maskComponents(xs: number[], zs: number[], mask: Uint8Array): RoofComp[] {
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  const seen = new Uint8Array(nx * nz);
  const out: RoofComp[] = [];
  for (let start = 0; start < nx * nz; start++) {
    if (!mask[start] || seen[start]) continue;
    const cells = new Set<number>();
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      cells.add(c);
      const i = c % nx;
      const j = (c - i) / nx;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
        const k = jj * nx + ii;
        if (mask[k] && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    // 行ごとの連続区間 → 同じ区間が続く行をまとめる
    const runs: { j0: number; j1: number; i0: number; i1: number }[] = [];
    for (let j = 0; j < nz; j++) {
      let i = 0;
      while (i < nx) {
        if (!cells.has(j * nx + i)) {
          i++;
          continue;
        }
        let k = i;
        while (k + 1 < nx && cells.has(j * nx + k + 1)) k++;
        const prev = runs.find((r) => r.j1 === j - 1 && r.i0 === i && r.i1 === k);
        if (prev) prev.j1 = j;
        else runs.push({ j0: j, j1: j, i0: i, i1: k });
        i = k + 1;
      }
    }
    const rects = runs.map((r) => ({ minX: xs[r.i0], maxX: xs[r.i1 + 1], minY: zs[r.j0], maxY: zs[r.j1 + 1] }));
    const bbox = { minX: Math.min(...rects.map((r) => r.minX)), maxX: Math.max(...rects.map((r) => r.maxX)), minY: Math.min(...rects.map((r) => r.minY)), maxY: Math.max(...rects.map((r) => r.maxY)) };
    out.push({ cells, rects, bbox });
  }
  return out;
}

/** 塊の目印の点: いちばん大きい四角形の中心（手直しの at に使う。3D の「屋根」の道具と同じ決め方） */
export function compCenter(comp: { rects: Rect[] }): Vec2 {
  const big = comp.rects.slice().sort((a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY))[0];
  return { x: (big.minX + big.maxX) / 2, y: (big.minY + big.maxY) / 2 };
}
