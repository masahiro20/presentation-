/**
 * 柱の印（壁の中の □）を「短い壁」にしない。
 *
 * ARCHITREND の平面図は、壁の中の柱を壁厚ほどの正方形（塗り・線）で描く。壁の検出はこの正方形の向かい合う 2 辺を
 * 「長さ 10cm ほどの壁」として拾う（図面 1 枚に数十本。その壁と直交する向き）。そのまま持つと
 *  - 格子へ寄せるときに端が半間の格子へ引かれて 455 に伸び、外壁の外へ「ひれ」が出る（通り芯が格子の半分の位置にある車庫の壁など）
 *  - 通り芯から外して描かれた外壁（ふかし）の柱が、通り芯まで伸びて室内に柱型が出る
 *  - 起こした平面図の寸法が、伸びた端まで拾う
 * ので、部屋の区切りを決め終えたあと・格子へ寄せる前に整理する。
 *
 * 見分け（図面の描き方の決まり）:
 *  1. 別の壁の厚みの中に収まる短い壁 = その壁の中の柱の印。壁にしない（その壁の一部）
 *  2. 壁の端にぴったり続く短い壁 = 壁の端の柱。壁をその柱の先まで延ばして、柱の壁は外す
 *  3. どの壁の中でもなく、壁の色の正方形の塗りに重なる短い壁 = 壁から離れて立つ柱・壁付きの柱。柱（Floor.posts）にする
 *  4. 細長い塗り・線で描かれた短い壁（袖壁・控え壁・壁の段）は、長さが短くても壁のまま
 * 窓・戸の付いた短い壁、R 壁の弦は触らない。手すり壁・腰壁（高さの指定がある壁）の中の、天井まで立つ柱は、
 * 図面で壁の色の正方形として描かれているときだけ残す（手すり壁と同じ色の正方形は、手すり壁の一部）
 */
import type { Floor, Opening, Post, Vec2, Wall } from '../core/types';

/** 図面の正方形の塗り（柱の印の候補） */
export interface SquareMark {
  /** 中心（図面座標 mm） */
  x: number;
  y: number;
  /** 一辺（2 辺の平均 mm） */
  size: number;
  /** 壁の色の塗りか（手すり壁・框の色の正方形は false） */
  wallColor: boolean;
}

/** これより長い壁は柱の印として見ない（mm）。柱は 105〜150 角。壁の端へつないだ分の伸びを見込む */
const MARK_MAX = 300;
/** 柱の印の一辺の範囲（mm） */
const SQ_MIN = 70;
const SQ_MAX = 200;
/** 厚みの向きの許し（mm）: 柱の印は壁厚と同じか、線の太さ分だけ大きい */
const TOL_N = 14;
/** 壁に沿った向きの許し（mm） */
const TOL_T = 14;
/** 詰めたあとの開口の幅の下限（mm） */
const OPEN_MIN = 600;

/** 色付きの塗りから、正方形（柱の印の候補）を拾う。4 つの角が直角で、2 辺がほぼ同じ長さ（1.35 倍まで）・70〜200mm */
export function squareMarksOf(fills: { poly: Vec2[]; color: string }[], wallColors: Set<string>): SquareMark[] {
  const out: SquareMark[] = [];
  for (const f of fills) {
    const p = f.poly.slice();
    if (p.length >= 2 && Math.hypot(p[0].x - p[p.length - 1].x, p[0].y - p[p.length - 1].y) < 1) p.pop();
    if (p.length !== 4) continue;
    const e = p.map((q, i) => ({ x: p[(i + 1) % 4].x - q.x, y: p[(i + 1) % 4].y - q.y }));
    const len = e.map((v) => Math.hypot(v.x, v.y));
    if (len.some((l) => l < SQ_MIN || l > SQ_MAX)) continue;
    if (Math.abs(len[0] - len[2]) > 6 || Math.abs(len[1] - len[3]) > 6) continue;
    if (Math.max(len[0], len[1]) > Math.min(len[0], len[1]) * 1.35) continue;
    // 直角（隣り合う辺の内積が 0 に近い）
    if (Math.abs(e[0].x * e[1].x + e[0].y * e[1].y) > len[0] * len[1] * 0.05) continue;
    out.push({ x: (p[0].x + p[1].x + p[2].x + p[3].x) / 4, y: (p[0].y + p[1].y + p[2].y + p[3].y) / 4, size: (len[0] + len[1]) / 2, wallColor: wallColors.has(f.color) });
  }
  return out;
}

interface Hit {
  host: Wall;
  /** host.a からの距離での、柱の範囲 */
  t0: number;
  t1: number;
  /** host の長さ */
  wl: number;
}

const lenOf = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

/** 柱の印の四角: 中心・向き（短い壁の向き）・その向きの半分の長さ・直交する向きの半分の長さ */
interface Foot {
  x: number;
  y: number;
  sx: number;
  sy: number;
  hl: number;
  ht: number;
}

/** 短い壁そのものの四角（芯 ± 厚みの半分） */
function footOf(s: Wall): Foot {
  const L = lenOf(s) || 1;
  return { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2, sx: (s.b.x - s.a.x) / L, sy: (s.b.y - s.a.y) / L, hl: L / 2, ht: s.thickness / 2 };
}

/** 四角 ft を、壁 w の向きで測った範囲（t = w.a からの距離、n = 芯からのずれ）。向きが w と平行・直交でなければ null */
function spanIn(ft: Foot, w: Wall): { t0: number; t1: number; n0: number; n1: number; wl: number } | null {
  const wl = lenOf(w);
  if (wl < 1) return null;
  const ux = (w.b.x - w.a.x) / wl;
  const uy = (w.b.y - w.a.y) / wl;
  const dot = Math.abs(ft.sx * ux + ft.sy * uy);
  const cross = Math.abs(ft.sx * uy - ft.sy * ux);
  // 柱の印は壁と同じ向きの格子に乗る。R 壁の弦（少しずつ向きの変わる短い壁）は、ここで外れる
  const perp = dot <= 0.01;
  const para = cross <= 0.01;
  if (!perp && !para) return null;
  const t = (ft.x - w.a.x) * ux + (ft.y - w.a.y) * uy;
  const n = -(ft.x - w.a.x) * uy + (ft.y - w.a.y) * ux;
  const ht = perp ? ft.ht : ft.hl;
  const hn = perp ? ft.hl : ft.ht;
  return { t0: t - ht, t1: t + ht, n0: n - hn, n1: n + hn, wl };
}

export interface PostMarkResult {
  /** 壁の一部として外した柱の印（壁の id） */
  absorbed: string[];
  /** 壁の端へつないだ柱の印 */
  capped: string[];
  /** 柱（Floor.posts）にした柱の印 */
  posted: string[];
  /** 外した短い壁そのもの（格子へ寄せるとき、壁の端・部屋の頂点の寄せ先としては残す） */
  removed: Wall[];
}

/**
 * 柱の印を読んだ短い壁を整理する（f を書き換える）。格子へ寄せる前の、図面の座標のままの階に使う。
 * marks はその階の図面の正方形の塗り（無ければ形だけで判断する: 1 と 2 だけ）
 */
export function absorbPostMarks(f: Floor, marks: SquareMark[] = []): PostMarkResult {
  const res: PostMarkResult = { absorbed: [], capped: [], posted: [], removed: [] };
  const withOpening = new Set(f.openings.map((o) => o.wallId));
  const drop = new Set<string>();
  const trim = new Map<string, { t0: number; t1: number }>();
  const cur = (o: Opening) => trim.get(o.id) ?? { t0: o.t0, t1: o.t1 };
  const posts: Post[] = [];
  /** s に重なる正方形の塗り（中心が s の芯から 30mm 以内）。s は、壁の端をつなぐ処理で正方形より少し長くなっていることがある */
  const markAt = (s: Wall): SquareMark | null => {
    let best: SquareMark | null = null;
    let bd = 30;
    for (const q of marks) {
      const d = segDist(q, s.a, s.b);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  };
  /** R 壁の弦の並びの一部・その取り付きか: 向きの違う（平行でも直交でもない）短い壁の端が、この壁の四角の中にある */
  const inChordChain = (s: Wall): boolean => {
    const L = lenOf(s);
    const sx = (s.b.x - s.a.x) / L;
    const sy = (s.b.y - s.a.y) / L;
    return f.walls.some((w) => {
      if (w === s) return false;
      const wl = lenOf(w);
      if (wl < 1 || wl > 400) return false;
      const dot = Math.abs((sx * (w.b.x - w.a.x) + sy * (w.b.y - w.a.y)) / wl);
      if (dot <= 0.02 || dot >= 0.9998) return false;
      return [w.a, w.b].some((q) => segDist(q, s.a, s.b) <= s.thickness / 2 + 10);
    });
  };
  const cand = f.walls.filter((s) => !s.arc && !withOpening.has(s.id) && lenOf(s) >= 1 && lenOf(s) <= MARK_MAX && !inChordChain(s));
  for (const s of cand) {
    const L = lenOf(s);
    const mark = markAt(s);
    // 柱の印の四角: 正方形の塗りに重なっていれば、その正方形（壁の端をつなぐ処理で伸びた分を見ない）
    const base = footOf(s);
    const ft: Foot = mark && L <= mark.size * 1.6 ? { ...base, x: mark.x, y: mark.y, hl: mark.size / 2, ht: mark.size / 2 } : base;
    // --- 1. 別の壁の厚みの中に収まる ---
    let hit: Hit | null = null;
    for (const w of f.walls) {
      if (w === s || w.arc || drop.has(w.id)) continue;
      const sp = spanIn(ft, w);
      // 相手は、この柱の倍以上の長さの壁（同じ大きさの柱の印どうしを食い合わせない）
      if (!sp || sp.wl < Math.max(2 * L, 300)) continue;
      const h = w.thickness / 2;
      if (sp.n0 < -h - TOL_N || sp.n1 > h + TOL_N) continue;
      if (sp.t0 < -TOL_T || sp.t1 > sp.wl + TOL_T) continue;
      if (!hit || sp.wl > hit.wl) hit = { host: w, t0: sp.t0, t1: sp.t1, wl: sp.wl };
    }
    if (hit) {
      const host = hit.host;
      // 手すり壁・腰壁の中の、天井まで立つ柱: 図面で手すり壁と同じ色の正方形なら手すり壁の一部。壁の色の正方形・塗りの無い図面では残す
      if (host.topMm != null && s.topMm == null && !(mark && !mark.wallColor)) continue;
      if (host.topMm != null && s.topMm != null && s.topMm > host.topMm + 1) continue;
      const over = f.openings.filter((o) => o.wallId === host.id && cur(o).t0 < hit!.t1 - 1 && cur(o).t1 > hit!.t0 + 1);
      if (over.length) {
        // 建具の無い開口の端に掛かる柱: 柱のぶんだけ開口を詰める（壁を柱の先まで延ばす）。窓・戸の開口や、開口の真ん中の柱は触らない
        if (over.length > 1 || over[0].kind !== 'open') continue;
        const o = over[0];
        const c = cur(o);
        const fromStart = hit.t0 <= c.t0 + 1;
        const fromEnd = hit.t1 >= c.t1 - 1;
        if (fromStart === fromEnd) continue;
        const next = fromStart ? { t0: hit.t1, t1: c.t1 } : { t0: c.t0, t1: hit.t0 };
        if (next.t1 - next.t0 < OPEN_MIN) continue;
        trim.set(o.id, next);
      }
      drop.add(s.id);
      res.absorbed.push(s.id);
      continue;
    }
    // --- 2. 壁の端にぴったり続く（壁の厚みの中で、端をまたぐ・端に接する） ---
    let cap: { host: Wall; atA: boolean; ext: number } | null = null;
    for (const w of f.walls) {
      if (w === s || w.arc || drop.has(w.id)) continue;
      const sp = spanIn(ft, w);
      if (!sp || sp.wl < Math.max(2 * L, 300)) continue;
      const h = w.thickness / 2;
      if (sp.n0 < -h - TOL_N || sp.n1 > h + TOL_N) continue;
      // 端より外へ出る長さ（柱 1 本分まで）。端との間は 20mm まで
      const extA = -sp.t0;
      const extB = sp.t1 - sp.wl;
      if (extA > TOL_T && extA <= SQ_MAX && sp.t1 >= -20 && sp.t1 <= sp.wl) cap = { host: w, atA: true, ext: extA };
      else if (extB > TOL_T && extB <= SQ_MAX && sp.t0 <= sp.wl + 20 && sp.t0 >= 0) cap = { host: w, atA: false, ext: extB };
      if (cap) break;
    }
    if (cap) {
      const w = cap.host;
      // 高さの違う壁の端（腰壁の端に立つ天井までの柱）は、壁の色の正方形なら柱のまま
      const sameHeight = (w.topMm ?? null) === (s.topMm ?? null);
      if (sameHeight || (w.topMm != null && s.topMm == null && mark && !mark.wallColor)) {
        const wl = lenOf(w);
        const ux = (w.b.x - w.a.x) / wl;
        const uy = (w.b.y - w.a.y) / wl;
        if (cap.atA) {
          w.a = { x: w.a.x - ux * cap.ext, y: w.a.y - uy * cap.ext };
          // 開口の位置は a からの距離なので、a が動いた分だけずらす
          for (const o of f.openings) {
            if (o.wallId !== w.id) continue;
            const c = cur(o);
            trim.set(o.id, { t0: c.t0 + cap.ext, t1: c.t1 + cap.ext });
          }
        } else w.b = { x: w.b.x + ux * cap.ext, y: w.b.y + uy * cap.ext };
        drop.add(s.id);
        res.capped.push(s.id);
        continue;
      }
    }
    // --- 3. どの壁の中でもない、壁の色の正方形 = 柱 ---
    if (mark && mark.wallColor && s.topMm == null && L <= mark.size * 1.6) {
      const size = Math.max(90, Math.round(mark.size / 5) * 5);
      const near = f.walls.some((w) => w !== s && !drop.has(w.id) && segDist(mark, w.a, w.b) <= w.thickness / 2 + mark.size / 2 + 20);
      posts.push({ id: `F${f.level}-P-m${posts.length + 1}-${Math.round(mark.x)}-${Math.round(mark.y)}`, x: Math.round(mark.x * 10) / 10, y: Math.round(mark.y * 10) / 10, size, kind: near ? 'kuda' : 'free' });
      drop.add(s.id);
      res.posted.push(s.id);
    }
  }
  if (!drop.size) return res;
  res.removed = f.walls.filter((w) => drop.has(w.id));
  f.walls = f.walls.filter((w) => !drop.has(w.id));
  if (trim.size) for (const o of f.openings) if (trim.has(o.id)) Object.assign(o, trim.get(o.id)!);
  if (posts.length) f.posts = [...(f.posts ?? []), ...posts];
  return res;
}

function segDist(p: { x: number; y: number }, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}
