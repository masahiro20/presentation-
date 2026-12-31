/**
 * 外壁の塗り分け（three 非依存）: 階・箱・壁ごとに、外壁の仕上げを変える。
 *
 * 御社のパースは「2 階の箱は明るく、1 階は濃く」のように、箱ごとに外壁の色が分かれる。平面図には色が書かれていないので、画面で決める。
 * 持ち方は 3 段で、細かい指定が勝つ: 壁 1 枚（Wall.finish）→ 箱（WallPaint.loop の中）→ その階ぜんぶ（loop なし）。
 * 仕上げは商品の id（coordinate/catalog の ext.* / acc.*）か、色の指定（#rrggbb。肌理は家の外壁のまま）。
 */
import { distToLoops } from './roofGrid';
import { insideLoops } from './geometry';
import type { BuildingModel, Floor, Vec2, Wall, WallPaint } from './types';

/** 上の階の色は、床からこの分だけ下（床の厚み。張り出しの裾と同じ高さ）から始まる（mm） */
export const PAINT_LAP = 255;

type Painted = Pick<BuildingModel, 'floors' | 'wallPaints'>;

export const hasPaints = (m: Painted): boolean => !!m.wallPaints?.length || m.floors.some((f) => f.walls.some((w) => !!w.finish));

const near = (w: Wall, p: Vec2, reach: number): number | null => {
  const [dx, dy] = [w.b.x - w.a.x, w.b.y - w.a.y];
  const L = Math.hypot(dx, dy) || 1;
  const t = ((p.x - w.a.x) * dx + (p.y - w.a.y) * dy) / L;
  const d = Math.abs((p.x - w.a.x) * dy - (p.y - w.a.y) * dx) / L;
  return t > -reach && t < L + reach && d < w.thickness / 2 + 60 ? d : null;
};

/** 外壁の面が属する階と、その階の外形の内側へ入れた点。n = 外へ向く向き（上を向く面は 0,0） */
export function faceOwner(floors: Floor[], p: Vec2, n: Vec2, z: number): { floor: Floor; q: Vec2; inside: boolean } | null {
  const fs = floors.filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  if (!fs.length) return null;
  let k = 0;
  fs.forEach((f, i) => {
    if (z >= f.elevation - PAINT_LAP - 1) k = i;
  });
  // その高さの階 → 下の階（下屋の屋根より上に出た立ち上がり）→ 上の階
  const order = [fs[k], ...fs.slice(0, k).reverse(), ...fs.slice(k + 1, k + 2)];
  const up = !n.x && !n.y;
  const S = up ? [p, ...[[150, 0], [-150, 0], [0, 150], [0, -150]].map(([x, y]) => ({ x: p.x + x, y: p.y + y }))] : [250, 100, 0].map((d) => ({ x: p.x - n.x * d, y: p.y - n.y * d }));
  for (const f of order) for (const q of S) if (insideLoops(q, f.outline)) return { floor: f, q, inside: true };
  // 外形の外（バルコニーの腰壁・庭の塀・袖壁）: その壁を描いた階。背の高い塀が、階の境で 2 色に割れないように
  if (!up) for (const f of order) if (f.walls.some((w) => near(w, p, 100) != null)) return { floor: f, q: S[0], inside: false };
  return { floor: fs[k], q: S[0], inside: false };
}

/** 外壁の面の仕上げ（塗り分けていない所は undefined）。wall = 分かっていれば、その面の壁 */
export function finishAt(m: Painted, p: Vec2, n: Vec2, z: number, wall?: Wall): string | undefined {
  const own = faceOwner(m.floors, p, n, z);
  if (!own) return undefined;
  const { floor, q, inside } = own;
  let w = wall;
  if (!w && floor.walls.some((x) => x.finish || x.accent != null)) {
    let best = Infinity;
    for (const x of floor.walls) {
      const L = Math.hypot(x.b.x - x.a.x, x.b.y - x.a.y) || 1;
      // 面の向きと平行な壁だけ（角で隣の壁の色を拾わない）
      if ((n.x || n.y) && Math.abs((x.b.x - x.a.x) * n.x + (x.b.y - x.a.y) * n.y) / L > 0.3) continue;
      const d = near(x, p, 100);
      if (d != null && d < best) (best = d), (w = x);
    }
  }
  if (w?.finish) return w.finish;
  const list = (m.wallPaints ?? []).filter((x) => x.level === floor.level);
  if (!list.length || w?.accent === true) return undefined;
  const boxes = list.filter((x) => x.loop);
  const toOutline = inside || !boxes.length ? 0 : distToLoops(q, floor.outline);
  const box = boxes.find((x) => (inside ? insideLoops(q, [x.loop!]) : distToLoops(q, [x.loop!]) <= toOutline + 5));
  return (box ?? list.find((x) => !x.loop))?.finish;
}

/** 使っている仕上げ（出てくる順: 階 → 箱 → 壁）。立面図の番号・仕上表の並びに使う */
export function paintFinishes(m: Painted): string[] {
  const lv = [...m.floors].sort((a, b) => a.level - b.level);
  const all = [...(m.wallPaints ?? []).filter((p) => lv.some((f) => f.level === p.level)).sort((a, b) => a.level - b.level || Number(!!a.loop) - Number(!!b.loop)).map((p) => p.finish), ...lv.flatMap((f) => f.walls.flatMap((w) => (w.finish ? [w.finish] : [])))];
  return [...new Set(all)];
}

const sameLoop = (a: Vec2[] | undefined, b: Vec2[] | undefined): boolean =>
  !a || !b ? !a && !b : a.length === b.length && a.every((p) => b.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 60));

export const paintOf = (m: Painted, level: number, loop?: Vec2[]): WallPaint | undefined => (m.wallPaints ?? []).find((p) => p.level === level && sameLoop(p.loop, loop));

/** 階（loop なし）か箱の仕上げを決める。null で元に戻す。階ぜんぶに塗るときは、その階の箱・壁の指定を外す（塗ったのに変わらない所を残さない） */
export function setPaint(m: Painted, level: number, loop: Vec2[] | undefined, finish: string | null): void {
  const cur = paintOf(m, level, loop);
  const f = m.floors.find((x) => x.level === level);
  let list = (m.wallPaints ?? []).filter((p) => p !== cur && (loop || p.level !== level));
  if (loop) {
    // 箱の中の小さな範囲の指定も外す
    list = list.filter((p) => p.level !== level || !p.loop || !p.loop.every((q) => distToLoops(q, [loop]) < 60));
  }
  for (const w of f?.walls ?? []) {
    if (!w.finish && !(finish && w.exterior && w.accent)) continue;
    const c = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
    if (!loop || distToLoops(c, [loop]) < 100) {
      delete w.finish;
      // 前に選んだアクセントの指定も、塗り直しで上書きする
      if (finish && w.exterior && w.accent) delete w.accent;
    }
  }
  if (finish) list.push({ id: `W${level}-${Date.now().toString(36)}`, level, ...(loop ? { loop: loop.map((p) => ({ ...p })) } : {}), finish });
  if (list.length) m.wallPaints = list;
  else delete m.wallPaints;
}

/** 塗り分けをすべて外す */
export function clearPaints(m: Painted): void {
  delete m.wallPaints;
  for (const f of m.floors) for (const w of f.walls) delete w.finish;
}

/** 階の外周の、同じ仕上げが続く区間（長さ m）。見積の面積に使う */
export function paintedRuns(m: Painted, f: Floor): { finish: string; len: number }[] {
  const out: { finish: string; len: number }[] = [];
  const z = f.elevation + f.height / 2;
  for (const l of f.outline)
    l.forEach((a, i) => {
      const b = l[(i + 1) % l.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 1) return;
      let n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
      const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (insideLoops({ x: c.x + n.x * 100, y: c.y + n.y * 100 }, f.outline)) n = { x: -n.x, y: -n.y };
      const k = Math.max(1, Math.round(L / 200));
      for (let j = 0; j < k; j++) {
        const t = (j + 0.5) / k;
        const fin = finishAt(m, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, n, z);
        if (!fin) continue;
        const same = out.find((o) => o.finish === fin);
        if (same) same.len += L / k / 1000;
        else out.push({ finish: fin, len: L / k / 1000 });
      }
    });
  return out;
}
