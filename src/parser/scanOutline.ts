/**
 * 画像の図面（スキャン）: 途切れた外壁を、図面の線の続く所だけつないで外周を閉じる。
 *
 * 画像からは「太い線の帯」だけを壁として拾うので、次の所で外壁が途切れる:
 *   - 長い窓・角の窓（細い線だけで描かれ、片側に壁の実線が無い）
 *   - 造作・浴槽の黒い塗りが壁に接している所（帯が壁の太さを超えて、壁として拾われない）
 * 外周が 1 か所でも開くと、その部屋は床も屋根も無くなり、壁の板だけが庭に立つ。
 *
 * 決まり: 壁の端から、壁の軸の先（と直角の向き）へ、線の描かれている所をたどる。
 *   - 線が続く所だけを壁にする（何も描かれていない所 = ポーチの前・車庫の口は、つながない）
 *   - たどった線の片側が家の中・反対側が外になるものだけを残す（間仕切り・家具の線は足さない）
 *   - 太い実線の所は壁、細い線だけの所は窓
 * globalThis.__NO_SCAN_OUTLINE = true で元の動き。
 */
import type { Floor, Opening, Vec2, Wall } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import type { DetectedOpening } from './walls';
import type { BinaryImage } from './rasterWalls';
import { Grid, OUTSIDE, WALL } from './raster';

export interface OutlineWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  g: number;
  openings: DetectedOpening[];
  joinedA: boolean;
  joinedB: boolean;
}

/** 線の途切れとして許す長さ（かすれ・引戸の召し合わせ） */
const BREAK = 250;
/** つなぐ長さの下限（これより短いすき間は joinWalls が閉じる） */
const MIN_RUN = 450;
/** 窓とみなす、実線の無い区間の下限 */
const MIN_WINDOW = 350;

const has = (img: BinaryImage, data: Uint8Array, p: Vec2) => {
  const x = Math.floor((p.x - img.ox) / img.res);
  const y = Math.floor((p.y - img.oy) / img.res);
  return x >= 0 && y >= 0 && x < img.w && y < img.h && !!data[y * img.w + x];
};

/** 図面の線をたどって足す外壁（walls は変えない） */
export function traceScanOutline<T extends OutlineWall>(walls: T[], img: BinaryImage, closers: { a: Vec2; b: Vec2 }[]): OutlineWall[] {
  if ((globalThis as { __NO_SCAN_OUTLINE?: boolean }).__NO_SCAN_OUTLINE || !img.solid || walls.length < 4) return [];
  const step = img.res;
  const at = (w: Pick<OutlineWall, 'u' | 'n'>, t: number, o: number): Vec2 => ({ x: w.u.x * t + w.n.x * o, y: w.u.y * t + w.n.y * o });
  const cands: OutlineWall[] = [];
  /** 軸（u・n・o）に沿って t から dir の向きへ線をたどる */
  const trace = (ax: Pick<OutlineWall, 'u' | 'n' | 'g' | 'd' | 'o'>, start: number, dir: 1 | -1, self: T) => {
    const half = ax.d / 2 + 100;
    const m = Math.ceil(half / step);
    const flags: ('solid' | 'thin' | 'none')[] = [];
    let blank = 0;
    for (let k = 1; k * step <= 12000; k++) {
      const t = start + dir * k * step;
      // すでに読めている同じ向きの壁に着いたら終わり
      if (walls.some((v) => v !== self && Math.abs(v.u.x * ax.u.x + v.u.y * ax.u.y) > 0.98 && spanHit(v, at(ax, t, ax.o)))) break;
      let line = 0;
      let solid = 0;
      for (let j = -m; j <= m; j++) {
        const p = at(ax, t, ax.o + j * step);
        if (has(img, img.data, p)) line++;
        if (Math.abs(j * step) <= ax.d / 2 + 60 && has(img, img.solid!, p)) solid++;
      }
      const f = solid * step >= ax.d * 0.6 ? 'solid' : line ? 'thin' : 'none';
      flags.push(f);
      blank = f === 'none' ? blank + step : 0;
      if (blank > BREAK) break;
    }
    while (flags.length && flags[flags.length - 1] === 'none') flags.pop();
    const len = flags.length * step;
    if (len < MIN_RUN) return;
    // 実線の無い区間 = 窓。端の壁の厚みぶんと、短い切れ・方立はならす
    const runs: { s: number; e: number; solid: boolean }[] = [];
    flags.forEach((f, i) => {
      const last = runs[runs.length - 1];
      if (last && last.solid === (f === 'solid')) last.e = i + 1;
      else runs.push({ s: i, e: i + 1, solid: f === 'solid' });
    });
    const openings: DetectedOpening[] = [];
    for (const r of runs) {
      if (r.solid) continue;
      let s = Math.max(r.s * step, 60);
      let e = Math.min(r.e * step, len - ax.d / 2 - 60);
      if (e - s < MIN_WINDOW) continue;
      const [t0, t1] = dir > 0 ? [start + s, start + e] : [start - e, start - s];
      const prev = openings.find((x) => Math.min(Math.abs(x.t0 - t1), Math.abs(x.t1 - t0)) < 120);
      if (prev) {
        prev.t0 = Math.min(prev.t0, t0);
        prev.t1 = Math.max(prev.t1, t1);
      } else openings.push({ g: ax.g, o: ax.o, d: ax.d, t0, t1, kind: 'window', confidence: 0.5 });
    }
    // 窓の途中に突き当たる間仕切りがあれば、そこで窓を分ける（1 枚の窓が 2 部屋にまたがらない）
    for (const v of walls) {
      if (Math.abs(v.u.x * ax.u.x + v.u.y * ax.u.y) > 0.05) continue;
      const e = [v.a, v.b].find((p) => Math.abs(p.x * ax.n.x + p.y * ax.n.y - ax.o) <= ax.d / 2 + 150);
      if (!e) continue;
      const t = e.x * ax.u.x + e.y * ax.u.y;
      const op = openings.find((x) => x.t0 < t - 200 && x.t1 > t + 200);
      if (!op) continue;
      const gap = v.d / 2 + 60;
      if (t + gap < op.t1 - MIN_WINDOW) openings.push({ ...op, t0: t + gap });
      op.t1 = t - gap;
    }
    for (let i = openings.length - 1; i >= 0; i--) if (openings[i].t1 - openings[i].t0 < MIN_WINDOW) openings.splice(i, 1);
    const [t0, t1] = dir > 0 ? [start, start + len] : [start - len, start];
    cands.push({ a: at(ax, t0, ax.o), b: at(ax, t1, ax.o), u: ax.u, n: ax.n, d: ax.d, t0, t1, o: ax.o, g: ax.g, openings, joinedA: false, joinedB: false });
  };
  for (const w of walls)
    for (const dir of [1, -1] as const) {
      const end = dir > 0 ? w.t1 : w.t0;
      trace(w, end, dir, w);
      // 直角の向き: 図面にその向きの壁があるときだけ（軸の番号を借りる）
      const v = walls.find((x) => Math.abs(x.u.x * w.u.x + x.u.y * w.u.y) < 0.05);
      if (!v) continue;
      const p = at(w, end - (dir * w.d) / 2, w.o);
      const ax = { u: v.u, n: v.n, g: v.g, d: w.d, o: p.x * v.n.x + p.y * v.n.y };
      const t = p.x * v.u.x + p.y * v.u.y;
      for (const side of [1, -1] as const) if (!walls.some((x) => x !== w && spanHit(x, at(ax, t + side * (w.d + 100), ax.o)))) trace(ax, t + (side * w.d) / 2, side, w);
    }
  // 何も描かれていない、戸 1 枚ぶんの切れ目（開いた戸の円弧は細い線なので消えている）: 外壁なら、外へ出る戸
  for (const c of closers) {
    const L = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
    if (L < 650 || L > 1700) continue;
    const w = walls.find((x) => Math.abs(((c.b.x - c.a.x) * x.u.x + (c.b.y - c.a.y) * x.u.y) / L) > 0.98 && (near(x.a, c) || near(x.b, c)));
    if (!w) continue;
    const mid = { x: (c.a.x + c.b.x) / 2, y: (c.a.y + c.b.y) / 2 };
    const m = Math.ceil((w.d / 2) / step);
    let line = 0;
    for (let j = -m; j <= m; j++) for (const k of [-0.25, 0, 0.25]) if (has(img, img.data, { x: mid.x + w.n.x * j * step + w.u.x * k * L, y: mid.y + w.n.y * j * step + w.u.y * k * L })) line++;
    if (line) continue;
    const o = mid.x * w.n.x + mid.y * w.n.y;
    const tm = mid.x * w.u.x + mid.y * w.u.y;
    const [t0, t1] = [tm - L / 2, tm + L / 2];
    if (walls.some((x) => x.openings.some((q) => Math.abs(x.u.x * w.u.x + x.u.y * w.u.y) > 0.98 && Math.abs(x.o - o) < 100 && q.t0 < t1 - 100 && q.t1 > t0 + 100))) continue;
    cands.push({ a: at(w, t0, o), b: at(w, t1, o), u: w.u, n: w.n, d: w.d, t0, t1, o, g: w.g, openings: [{ g: w.g, o, d: w.d, t0: t0 + 30, t1: t1 - 30, kind: 'door', confidence: 0.6 }], joinedA: true, joinedB: true });
  }
  if (!cands.length) return [];
  // 長いものから取り、同じ所を通るものは 1 本にする
  cands.sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0));
  const uniq: OutlineWall[] = [];
  for (const c of cands) if (!uniq.some((k) => Math.abs(k.u.x * c.u.x + k.u.y * c.u.y) > 0.98 && Math.abs(k.o - c.o) < 200 && Math.min(k.t1, c.t1) - Math.max(k.t0, c.t0) > 0.3 * (c.t1 - c.t0))) uniq.push(c);
  // 片側が家の中・反対側が外のものだけを残す（間仕切りと家具の線は、両側とも中。通り芯・外構の線は、両側とも外）
  let keep = uniq;
  for (let pass = 0; pass < 3; pass++) {
    const all = [...walls, ...keep];
    const xs = all.flatMap((w) => [w.a.x, w.b.x]);
    const ys = all.flatMap((w) => [w.a.y, w.b.y]);
    const grid = Grid.around(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), 50, 1000);
    for (const w of all) grid.fillThickSegment({ x: w.a.x - w.u.x * 150, y: w.a.y - w.u.y * 150 }, { x: w.b.x + w.u.x * 150, y: w.b.y + w.u.y * 150 }, w.d, WALL);
    for (const c of closers) grid.fillThickSegment(c.a, c.b, 60, WALL);
    grid.floodOutside();
    const next = keep.filter((c) => {
      let edge = 0;
      let n = 0;
      for (let t = c.t0 + 150; t < c.t1 - 150; t += 100) {
        n++;
        const side = [1, -1].map((s) => {
          const [x, y] = grid.cellOf(at(c, t, c.o + s * (c.d / 2 + 200)));
          return grid.get(x, y) === OUTSIDE;
        });
        if (side[0] !== side[1]) edge++;
      }
      return n > 0 && edge >= n * 0.6;
    });
    if (next.length === keep.length) break;
    keep = next;
  }
  return keep;

  function near(p: Vec2, c: { a: Vec2; b: Vec2 }): boolean {
    return Math.min(Math.hypot(p.x - c.a.x, p.y - c.a.y), Math.hypot(p.x - c.b.x, p.y - c.b.y)) < 60;
  }

  function spanHit(v: OutlineWall, p: Vec2): boolean {
    const t = p.x * v.u.x + p.y * v.u.y;
    const o = p.x * v.n.x + p.y * v.n.y;
    return t >= v.t0 - 30 && t <= v.t1 + 30 && Math.abs(o - v.o) <= v.d / 2 + 60;
  }
}

/**
 * 画像の図面の 1 階に玄関ドアが 1 つも無いとき、袖壁の陰（ポーチ）に面した窓・開口を玄関ドアにする。
 * 室名が読めないので「玄関」は分からないが、両側とも外の壁（袖壁）が立つのはポーチの脇なので、そこへ向いた 700〜1,700 の開口が玄関。
 * 候補が無ければ何もしない（ドアの無い家のまま、方眼で足してもらう）。戻り値は知らせの文
 */
export function scanEntrance(f: Floor): string | null {
  if ((globalThis as { __NO_SCAN_OUTLINE?: boolean }).__NO_SCAN_OUTLINE || f.openings.some((o) => o.kind === 'entrance')) return null;
  const inside = (p: Vec2) => f.outline.some((l) => pointInPolygon(p, l));
  const dirOf = (w: Wall) => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    return { L, x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  };
  /** 袖壁の、両側とも外の点 */
  const wing: { p: Vec2; w: Wall }[] = [];
  for (const w of f.walls) {
    if (!w.exterior) continue;
    const d = dirOf(w);
    for (let t = 100; t < d.L; t += 150) {
      const p = { x: w.a.x + d.x * t, y: w.a.y + d.y * t };
      const q = w.thickness / 2 + 120;
      if (!inside({ x: p.x - d.y * q, y: p.y + d.x * q }) && !inside({ x: p.x + d.y * q, y: p.y - d.x * q })) wing.push({ p, w });
    }
  }
  let best: { o: Opening; w: Wall; dist: number } | null = null;
  for (const o of f.openings) {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w?.exterior || o.t1 - o.t0 < 700 || o.t1 - o.t0 > 1700) continue;
    const d = dirOf(w);
    const m = { x: w.a.x + (d.x * (o.t0 + o.t1)) / 2, y: w.a.y + (d.y * (o.t0 + o.t1)) / 2 };
    const q = w.thickness / 2 + 120;
    const out = [1, -1].find((s) => !inside({ x: m.x - d.y * q * s, y: m.y + d.x * q * s }));
    if (!out) continue;
    for (const k of wing) {
      if (k.w === w) continue;
      const depth = (k.p.x - m.x) * -d.y * out + (k.p.y - m.y) * d.x * out;
      const dist = Math.hypot(k.p.x - m.x, k.p.y - m.y);
      if (depth > 150 && dist <= 2000 && (!best || dist < best.dist)) best = { o, w, dist };
    }
  }
  if (!best) return null;
  const { o } = best;
  o.kind = 'entrance';
  o.sill = 0;
  o.height = 2200;
  o.confidence = 0.45;
  delete o.windowStyle;
  return `${f.level}階: 室名が読めないので、袖壁の陰（ポーチ）に面した幅 ${Math.round(o.t1 - o.t0).toLocaleString()} の開口を玄関ドアとして扱いました（要確認。違えば方眼で直せます）`;
}

/** 室名の読めない図面で「LDK」を仮に置くのは家に 1 つ: 2 つ以上の階に置いたときは、いちばん広い 1 つだけ残す */
export function oneScanLdk(floors: Floor[]): void {
  const l = floors.flatMap((f) => f.rooms.filter((r) => r.type === 'ldk' && r.inferred));
  if (l.length < 2 || (globalThis as { __NO_SCAN_OUTLINE?: boolean }).__NO_SCAN_OUTLINE) return;
  l.sort((a, b) => b.area - a.area);
  for (const r of l.slice(1)) {
    r.name = '室';
    r.type = 'other';
  }
}
