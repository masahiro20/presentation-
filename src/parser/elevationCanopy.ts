/**
 * 立面図から、玄関の庇（ポーチの屋根）の高さ・幅・出を読む。
 *
 * 3D は、玄関の戸の外が 2 階や下屋の下でなければ、決まった大きさの庇（奥行 1.2m・戸の幅 + 1.1m）を戸のすぐ上に必ず付けていた。
 * 立面図には、庇があれば戸の正面の面に戸をまたぐ水平な線（上端・下端）が、横の面には壁から外へ突き出す同じ高さの線が描かれる。
 *   - 正面と横の両方に同じ高さの線がある → その高さ・幅・出の庇を置く。家の角を回り込んでいれば、隣の壁の上にも続ける
 *   - 戸の枠の線は描かれているのに、正面にも横にも庇の線が無い → 庇を付けない
 *   - 片方だけ・外壁の横張りの目地が並ぶ面 → 決めない（今までの庇のまま）
 * globalThis.__NO_ELEV_CANOPY = true で元の動き
 */
import type { Canopy, Floor, Opening, Vec2, Wall } from '../core/types';
import { insideLoops } from '../core/geometry';
import { AXES, facadeExtent } from './elevationWindows';
import type { PlacedView } from './elevationRoof';

/** 横の面で、庇の線の根元が壁の芯から外へ離れてよい長さ・庇の出の範囲（mm） */
const ROOT_MAX = 150;
const OUT_MIN = 300;
const OUT_MAX = 2000;
/** 正面で、戸の枠の線（戸の幅とほぼ同じ）と庇の線を分ける、戸の幅より長い分 */
const FRAME_EXTRA = 200;

export interface CanopyReading {
  opening: Opening;
  level: number;
  /** 空 = 立面図に庇が無い */
  canopies: Canopy[];
}

const dot = (p: Vec2, q: Vec2) => p.x * q.x + p.y * q.y;
interface Row {
  z: number;
  s0: number;
  s1: number;
}

/** 同じ長さで等間隔に 4 本以上並ぶ線は、外壁の横張りの目地 */
function dropSiding(rows: Row[]): Row[] {
  return rows.filter((a) => rows.filter((b) => Math.abs(a.s0 - b.s0) < 60 && Math.abs(a.s1 - b.s1) < 60).length < 4);
}

function wallFrame(w: Wall): { u: Vec2; n: Vec2; L: number } | null {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 1 || !w.outsideSign || w.arc) return null;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  return { u, n: { x: -u.y * w.outsideSign, y: u.x * w.outsideSign }, L };
}

export function readEntranceCanopies(floors: Floor[], placed: PlacedView[]): CanopyReading[] {
  if ((globalThis as { __NO_ELEV_CANOPY?: boolean }).__NO_ELEV_CANOPY) return [];
  const out: CanopyReading[] = [];
  const f = floors.find((x) => x.level === 1);
  if (!f) return out;
  const upper = floors.find((x) => x.level === 2);
  const zMax = upper ? upper.elevation - f.elevation + 100 : 3600;
  const rowsOf = (p: PlacedView): Row[] => {
    const base = facadeExtent(floors, AXES[p.axis].r)[0] + p.off;
    return (p.v.levelLines ?? []).map((l) => ({ z: l.z0 - f.elevation, s0: base + l.u0, s1: base + l.u1 })).filter((q) => q.z >= 1900 && q.z <= zMax);
  };
  for (const o of f.openings) {
    if (o.kind !== 'entrance') continue;
    const w = f.walls.find((x) => x.id === o.wallId);
    const fr = w && wallFrame(w);
    if (!w || !fr) continue;
    // 上の階・ポーチの区画（屋根のある所）の下の戸には、もともと庇を付けない。立面図の水平な線は 2 階の張り出しの下端などの別の線
    const tm = (o.t0 + o.t1) / 2;
    const out500 = { x: w.a.x + fr.u.x * tm + fr.n.x * 500, y: w.a.y + fr.u.y * tm + fr.n.y * 500 };
    if (floors.some((g) => g.level > f.level && insideLoops(out500, g.outline)) || f.rooms.some((q) => q.type === 'porch' && insideLoops(out500, [q.polygon]))) continue;
    const front = placed.find((p) => p.byWindows && dot(AXES[p.axis].n, fr.n) > 0.99);
    const sides = placed.filter((p) => Math.abs(dot(AXES[p.axis].n, fr.n)) < 0.01);
    if (!front || !sides.length) continue;
    const r = AXES[front.axis].r;
    const ends = [o.t0, o.t1].map((t) => dot({ x: w.a.x + fr.u.x * t, y: w.a.y + fr.u.y * t }, r)).sort((a, b) => a - b);
    const over = rowsOf(front).filter((q) => q.s0 <= ends[0] + 60 && q.s1 >= ends[1] - 60);
    const wide = over.filter((q) => ends[0] - q.s0 + (q.s1 - ends[1]) >= FRAME_EXTRA);
    const bands = dropSiding(wide);
    // 横の面: 壁の芯からの外への距離に直した線
    const outs = sides.flatMap((p) => {
      const sr = AXES[p.axis].r;
      const sg = dot(sr, fr.n) > 0 ? 1 : -1;
      const c = dot(w.a, sr) * sg;
      return rowsOf(p)
        .map((q) => (sg > 0 ? { z: q.z, lo: q.s0 - c, hi: q.s1 - c, p } : { z: q.z, lo: -q.s1 - c, hi: -q.s0 - c, p }))
        .filter((q) => q.lo <= ROOT_MAX && q.hi >= OUT_MIN && q.hi <= OUT_MAX);
    });
    const hits = bands.flatMap((b) => outs.filter((q) => Math.abs(q.z - b.z) <= 30).map((q) => ({ b, q })));
    if (!hits.length) {
      // 戸の枠は描かれているのに、正面にも横にも庇の線が無い
      if (over.length > wide.length && !wide.length && !outs.length) out.push({ opening: o, level: f.level, canopies: [] });
      continue;
    }
    // いちばん低い線から 400mm の中を 1 枚の庇とする
    const zLow = Math.min(...hits.map((h) => h.b.z));
    const own = hits.filter((h) => h.b.z - zLow <= 400);
    const zTop = Math.max(...own.map((h) => h.b.z));
    const s0 = Math.min(...own.map((h) => h.b.s0));
    const s1 = Math.max(...own.map((h) => h.b.s1));
    const hi = Math.max(...own.map((h) => h.q.hi));
    const along = dot(fr.u, r) > 0 ? 1 : -1;
    const tOf = (s: number) => (s - dot(w.a, r)) * along;
    const mk = (wall: Wall, t0: number, t1: number, depth: number, k: number): Canopy => ({
      id: `EC-${o.id}-${k}`,
      level: f.level,
      wallId: wall.id,
      t0: Math.round(Math.min(t0, t1)),
      t1: Math.round(Math.max(t0, t1)),
      // 図面の下端は水平。3D の庇は先が下がるので、先端が図面の下端に来るように根元を上げる
      bottomMm: Math.round(zLow + depth * 0.05),
      depth: Math.round(depth),
      thickness: Math.round(Math.min(300, Math.max(60, zTop - zLow))),
      pitch: 0.5,
      source: 'elevation',
    });
    const canopies = [mk(w, tOf(s0), tOf(s1), hi - w.thickness / 2, 1)];
    // 家の角を回り込む庇: 横の面の線が、戸の壁より家の側へも続いている
    for (const p of new Set(own.map((h) => h.q.p))) {
      const lo = Math.min(...own.filter((h) => h.q.p === p).map((h) => h.q.lo));
      if (lo > -OUT_MIN) continue;
      const n = AXES[p.axis].n;
      const next = f.walls.find((x) => {
        const g = x.exterior && wallFrame(x);
        if (!g || dot(g.n, n) < 0.99) return false;
        // 戸の壁の端の角に取り付く外壁
        return [x.a, x.b].some((e) => [w.a, w.b].some((c) => Math.hypot(e.x - c.x, e.y - c.y) <= 200));
      });
      const g = next && wallFrame(next);
      if (!next || !g) continue;
      const reach = Math.max(...[s0, s1].map((s) => s * dot(r, n) - dot(next.a, n)));
      if (reach < OUT_MIN) continue;
      const tn = (d: number) => dot({ x: w.a.x + fr.n.x * d - next.a.x, y: w.a.y + fr.n.y * d - next.a.y }, g.u);
      const corner = tn(w.thickness / 2);
      const far = Math.max(0, Math.min(g.L, tn(lo)));
      canopies.push(mk(next, corner, far, reach - next.thickness / 2, canopies.length + 1));
    }
    out.push({ opening: o, level: f.level, canopies });
  }
  return out;
}

/**
 * 読んだ庇を入れる。標準の庇は付けない印（noCanopy）を戸に付け、庇を受ける袖壁（外形の外に立つ外壁）は庇の下で止める。
 * 返り値: 読み込み結果に出す文
 */
export function applyEntranceCanopies(model: { floors: Floor[]; canopies?: Canopy[] }, reads: CanopyReading[]): string[] {
  const notes: string[] = [];
  // 前に立面図から入れた庇は入れ直す（手で足した庇はそのまま）
  if (reads.length && model.canopies) model.canopies = model.canopies.filter((c) => c.source !== 'elevation');
  for (const r of reads) {
    const f = model.floors.find((x) => x.level === r.level)!;
    r.opening.noCanopy = true;
    if (!r.canopies.length) {
      notes.push(`立面図の玄関の上に庇の線が無いため、${r.level}階の玄関に標準の庇を付けていません（3D の「窓・戸」の道具で足せます）`);
      continue;
    }
    model.canopies = [...(model.canopies ?? []), ...r.canopies];
    const c = r.canopies[0];
    const w = f.walls.find((x) => x.id === c.wallId)!;
    const fr = wallFrame(w)!;
    for (const s of f.walls) {
      if (!s.exterior || s === w || s.topMm != null || s.arc) continue;
      const on = [s.a, s.b].map((p) => ({ t: dot({ x: p.x - w.a.x, y: p.y - w.a.y }, fr.u), d: dot({ x: p.x - w.a.x, y: p.y - w.a.y }, fr.n) }));
      const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
      if (!on.every((q) => q.t >= c.t0 - 150 && q.t <= c.t1 + 150 && q.d >= -150 && q.d <= c.depth + w.thickness / 2 + 150) || insideLoops(mid, f.outline)) continue;
      if (Math.max(...on.map((q) => q.d)) < 200) continue;
      s.topMm = c.bottomMm - Math.round(c.depth * 0.05);
    }
    notes.push(`立面図から、${r.level}階の玄関の庇を読みました（床から ${c.bottomMm - Math.round(c.depth * 0.05)} mm・出 ${c.depth} mm・幅 ${c.t1 - c.t0} mm。3D の「窓・戸」の道具で直せます）`);
  }
  return notes;
}
