/**
 * ビルトインガレージの「壁の無い辺」= シャッターの開口。
 * 図面ではシャッターは壁として描かれないので、読み取った区画のその辺には壁が無い。壁だけから部屋を作り直すと
 * ガレージが閉じず消えてしまい、3D にもシャッターが出ない。ここで、その辺に外壁とシャッターの開口を足して、
 * 「壁＋開口」の普通の形にそろえる（読み取り直後と、方眼で描き直すときの両方で呼ぶ）。
 */
import type { Floor, Opening, PlanSide, Room, Vec2, Wall } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';
import { autoShutterLayout, shutterSpans } from '../core/shutter';

const MIN_EDGE = 1500;

/** 辺の中点の近く（150mm）に、その辺とほぼ平行な壁があるか */
function hasWallAlong(a: Vec2, b: Vec2, walls: Wall[]): boolean {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const q1 = { x: a.x + ux * L * 0.25, y: a.y + uy * L * 0.25 };
  const q2 = { x: a.x + ux * L * 0.75, y: a.y + uy * L * 0.75 };
  for (const w of walls) {
    const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const wx = (w.b.x - w.a.x) / wl;
    const wy = (w.b.y - w.a.y) / wl;
    if (Math.abs(wx * uy - wy * ux) > 0.1) continue; // 平行でない
    const near = (p: Vec2) => distPointSegment(p, w.a, w.b) < 150;
    if (near(m) || (near(q1) && near(q2))) return true;
  }
  return false;
}

/**
 * 辺 a→b のうち、平行な壁（辺から 150mm 以内）が掛かっていない区間を長い順に返す（辺の始点からの距離 mm）。
 * 出入口の両脇に袖壁が読めている辺では、袖壁の間だけが開口。辺いっぱいに推定の壁を足すと、本物の袖壁と重なる
 */
export function wallFreeRuns(a: Vec2, b: Vec2, walls: Wall[]): { t0: number; t1: number }[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  const cover: [number, number][] = [];
  for (const w of walls) {
    const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    if (Math.abs(((w.b.x - w.a.x) / wl) * uy - ((w.b.y - w.a.y) / wl) * ux) > 0.1) continue;
    const off = (p: Vec2) => Math.abs(-(p.x - a.x) * uy + (p.y - a.y) * ux);
    if (off(w.a) > 150 || off(w.b) > 150) continue;
    const ta = (w.a.x - a.x) * ux + (w.a.y - a.y) * uy;
    const tb = (w.b.x - a.x) * ux + (w.b.y - a.y) * uy;
    const lo = Math.max(0, Math.min(ta, tb));
    const hi = Math.min(L, Math.max(ta, tb));
    if (hi > lo) cover.push([lo, hi]);
  }
  cover.sort((p, q) => p[0] - q[0]);
  const out: { t0: number; t1: number }[] = [];
  let cur = 0;
  for (const [lo, hi] of cover) {
    if (lo > cur) out.push({ t0: cur, t1: lo });
    cur = Math.max(cur, hi);
  }
  if (L > cur) out.push({ t0: cur, t1: L });
  return out.sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0));
}

/**
 * 出入口 a→b の中ほど（幅の 30〜70%）に、ガレージの中へ直角に伸びる細い線（オーバースライダーの中央のレール。長さ 1.5m 以上）があるか。
 * あれば扉は 2 枚（中央の方立ての両側）、無ければ 1 枚
 */
export function hasCenterRail(a: Vec2, b: Vec2, inward: Vec2, lines: { a: Vec2; b: Vec2 }[]): boolean {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  for (const s of lines) {
    const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    if (len < 1500 || len > 9000) continue;
    if (Math.abs(((s.b.x - s.a.x) / len) * ux + ((s.b.y - s.a.y) / len) * uy) > 0.08) continue;
    // 出入口の線に近い端と、遠い端
    const depth = (p: Vec2) => (p.x - a.x) * inward.x + (p.y - a.y) * inward.y;
    const [near, far] = Math.abs(depth(s.a)) <= Math.abs(depth(s.b)) ? [s.a, s.b] : [s.b, s.a];
    if (Math.abs(depth(near)) > 300 || depth(far) < 1500) continue;
    const t = (near.x - a.x) * ux + (near.y - a.y) * uy;
    if (t >= L * 0.3 && t <= L * 0.7) return true;
  }
  return false;
}

/**
 * 図面に描かれた扉の範囲: 出入口 a→b の両側に、ガレージの中へ直角に伸びるレール（長さ 1.5m 以上）が 1 本ずつあれば、そのレールの間が扉
 * （辺いっぱいではない。7.2m の辺の中ほどに 5.6m の扉が描いてあるのに、辺いっぱいに 2 枚置いていた）。
 * onePanel = 扉の線がレールからレールまで切れずに通っている（中央のレールは開閉機のもので、扉は 1 枚）。
 * 切り替え: globalThis.__NO_GS_SPAN
 */
export function drawnDoorSpan(a: Vec2, b: Vec2, inward: Vec2, lines: { a: Vec2; b: Vec2 }[]): { t0: number; t1: number; onePanel: boolean } | null {
  if ((globalThis as { __NO_GS_SPAN?: boolean }).__NO_GS_SPAN) return null;
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  const along = (p: Vec2) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const depth = (p: Vec2) => (p.x - a.x) * inward.x + (p.y - a.y) * inward.y;
  const rails: number[] = [];
  for (const s of lines) {
    const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    if (len < 1500 || len > 9000 || Math.abs(((s.b.x - s.a.x) / len) * ux + ((s.b.y - s.a.y) / len) * uy) > 0.08) continue;
    const [near, far] = Math.abs(depth(s.a)) <= Math.abs(depth(s.b)) ? [s.a, s.b] : [s.b, s.a];
    // 側壁の線（奥まで続く壁の面）はレールではない: 辺の端から 150mm 以内は数えない
    if (Math.abs(depth(near)) > 400 || depth(far) < 1500 || along(near) < 150 || along(near) > L - 150) continue;
    rails.push(along(near));
  }
  const lo = rails.filter((t) => t < L * 0.35);
  const hi = rails.filter((t) => t > L * 0.65);
  if (!lo.length || !hi.length) return null;
  const t0 = Math.max(...lo);
  const t1 = Math.min(...hi);
  // 両側のレールはほぼ左右対称で、扉 1 枚分（2.2m）以上あいている
  if (t1 - t0 < 2200 || Math.abs(t0 - (L - t1)) > 600) return null;
  const onePanel = lines.some((s) => {
    if (Math.abs(depth(s.a)) > 200 || Math.abs(depth(s.b)) > 200) return false;
    const p = Math.min(along(s.a), along(s.b));
    const q = Math.max(along(s.a), along(s.b));
    // 辺の全長の線（床の塗りの縁）ではなく、扉の範囲の線
    return p <= t0 + 60 && q >= t1 - 60 && p > 60 && q < L - 60;
  });
  return { t0, t1, onePanel };
}

/**
 * 壁の塗り（柱・袖壁）の間に、補ったシャッターを合わせる。シャッターの線は壁の塗りが無い所にしか引けないので、
 * 壁の上で塗りの切れている区間（1.8m 以上）の数がシャッターの枚数と同じなら、その区間がシャッターの位置と幅。
 * 直した枚数を返す。切り替え: globalThis.__NO_SHUTTER_TO_POSTS
 */
export function fitShuttersToPosts(walls: Wall[], openings: Opening[], cutPolys: Vec2[][], masks: Vec2[][] = []): number {
  if ((globalThis as { __NO_SHUTTER_TO_POSTS?: boolean }).__NO_SHUTTER_TO_POSTS || !cutPolys.length) return 0;
  let n = 0;
  for (const w of walls) {
    const mine = openings.filter((o) => o.wallId === w.id && o.kind === 'shutter' && /-ASH\d+$/.test(o.id)).sort((p, q) => p.t0 - q.t0);
    if (!mine.length || openings.some((o) => o.wallId === w.id && !mine.includes(o))) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const nn = { x: -u.y, y: u.x };
    const near = cutPolys.filter((poly) => poly.length >= 3);
    // 芯の近くの 3 本で見て、2 本以上が塗りの中（白抜きの外）なら壁
    const filled = (t: number) => [0, 25, -25].filter((o) => { const p = { x: w.a.x + u.x * t + nn.x * o, y: w.a.y + u.y * t + nn.y * o }; return near.some((poly) => pointInPolygon(p, poly)) && !masks.some((poly) => pointInPolygon(p, poly)); }).length >= 2;
    const gaps: { t0: number; t1: number }[] = [];
    let run: number | null = null;
    let any = false;
    for (let t = 0; t <= L; t += 20) {
      if (filled(t)) {
        any = true;
        if (run != null && t - run >= 1800) gaps.push({ t0: run, t1: t });
        run = null;
      } else run ??= t;
    }
    // 端は壁か柱で終わる所だけ（端まで塗りが無い区間は、どこまでが出入口か決められない）
    if (!any || gaps.length !== mine.length || gaps.some((q) => q.t0 < 40)) continue;
    mine.forEach((o, i) => Object.assign(o, gaps[i]));
    n += mine.length;
  }
  return n;
}

/**
 * ビルトインガレージの壁の無い辺に、外壁とシャッターの開口を足す（walls・openings を書き換える）。
 * 戻り値は足した数。離れ・後付けのガレージは 3D 側（buildAnnexRoof）が壁の無い辺にシャッターを描くので対象外
 */
export function ensureGarageShutters(walls: Wall[], openings: Opening[], rooms: Room[], level: number, lines?: { a: Vec2; b: Vec2 }[]): number {
  let added = 0;
  const thick = walls.length ? [...walls].sort((p, q) => p.thickness - q.thickness)[Math.floor(walls.length / 2)].thickness : 120;
  for (const r of rooms) {
    if (r.type !== 'garage' || (r.garageKind && r.garageKind !== 'builtin')) continue;
    const poly = r.polygon;
    for (let i = 0; i < poly.length; i++) {
      let a = poly[i];
      let b = poly[(i + 1) % poly.length];
      let L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < MIN_EDGE || hasWallAlong(a, b, walls)) continue;
      // 辺の両脇に袖壁が読めていれば、袖壁の間（壁の無い区間のいちばん長い所）だけを開口にする。
      // 以前は辺いっぱいに推定の壁を足していて、本物の袖壁と重なり、開口も袖壁の分だけ広かった
      if (!(globalThis as { __NO_GS_CLIP?: boolean }).__NO_GS_CLIP) {
        const run = wallFreeRuns(a, b, walls)[0];
        if (!run || run.t1 - run.t0 < MIN_EDGE) continue;
        if (run.t0 > 1 || run.t1 < L - 1) {
          const ex = (b.x - a.x) / L;
          const ey = (b.y - a.y) / L;
          [a, b] = [
            { x: a.x + ex * run.t0, y: a.y + ey * run.t0 },
            { x: a.x + ex * run.t1, y: a.y + ey * run.t1 },
          ];
          L = run.t1 - run.t0;
        }
      }
      // 辺の外側（ガレージの反対側）に他の部屋があれば、それは内部の仕切り（壁が無い＝つながっている）なので足さない
      const ux = (b.x - a.x) / L;
      const uy = (b.y - a.y) / L;
      const leftN = { x: -uy, y: ux };
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const leftIn = pointInPolygon({ x: mid.x + leftN.x * 300, y: mid.y + leftN.y * 300 }, poly);
      const outSide = leftIn ? -1 : 1;
      const outPt = { x: mid.x + leftN.x * outSide * 400, y: mid.y + leftN.y * outSide * 400 };
      if (rooms.some((q) => q !== r && pointInPolygon(outPt, q.polygon))) continue;
      let k = 1;
      while (walls.some((w) => w.id === `F${level}-GS${k}`)) k++;
      const id = `F${level}-GS${k}`;
      walls.push({ id, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, thickness: thick, exterior: true, outsideSign: outSide as 1 | -1, joinedA: true, joinedB: true });
      // 扉の枚数: 図面の線があれば、中央のレールがあるときだけ 2 枚（無ければ 1 枚の広い扉）。線が無ければ幅から
      const inward = { x: -leftN.x * outSide, y: -leftN.y * outSide };
      const layout = lines && !(globalThis as { __NO_GS_RAIL?: boolean }).__NO_GS_RAIL ? (hasCenterRail(a, b, inward, lines) ? 'double' : L < 4200 ? 'single' : 'wide') : autoShutterLayout(L);
      // 図面に扉の範囲（両側のレール）が描いてあれば、その間に置く
      const drawn = lines ? drawnDoorSpan(a, b, inward, lines) : null;
      const W = drawn ? drawn.t1 - drawn.t0 : L;
      const spans = drawn ? (layout === 'double' && !drawn.onePanel ? [{ t0: drawn.t0, t1: drawn.t0 + W / 2 - 100 }, { t0: drawn.t0 + W / 2 + 100, t1: drawn.t1 }] : [{ t0: drawn.t0, t1: drawn.t1 }]) : shutterSpans(L, layout);
      spans.forEach((sp, j) => openings.push({ id: `${id}-SH${j + 1}`, wallId: id, kind: 'shutter', t0: sp.t0, t1: sp.t1, sill: 0, height: 2300, hingeAtStart: true, swingSide: 1, confidence: 0.8 }));
      added++;
    }
  }
  return added;
}

const SIDE_DIR: Record<PlanSide, Vec2> = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

/**
 * 地下の車庫（掘り込みの車庫）の車の出入口は 1 面だけ: ほかの面は土に面した壁。
 * 塗りだけで描かれた車庫は線の無い辺がいくつもあり、ensureGarageShutters がその全部にシャッターを置く。
 * 図面に描かれたシャッターのある壁があればその壁、無ければ道路に面した壁（無ければ出入口のいちばん広い壁）のシャッターだけを残し、
 * ほかの壁の、常識で補ったシャッター（id に -GS・-ASH）を外す（壁は残す）。地上の階は触らない。変えたら true
 */
export function keepOneBasementGarageEntrance(f: Floor, roadSides: PlanSide[]): boolean {
  if (f.level >= 1) return false;
  const auto = (o: Opening) => /-GS\d+-SH\d+$|-ASH\d+$/.test(o.id);
  let changed = false;
  for (const r of f.rooms) {
    if (r.type !== 'garage') continue;
    // この車庫の辺に載っている壁ごとのシャッター
    const byWall = new Map<string, Opening[]>();
    for (const o of f.openings) {
      if (o.kind !== 'shutter') continue;
      const w = f.walls.find((q) => q.id === o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const t = (o.t0 + o.t1) / 2;
      const c = { x: w.a.x + ((w.b.x - w.a.x) * t) / L, y: w.a.y + ((w.b.y - w.a.y) * t) / L };
      if (!r.polygon.some((a, i) => distPointSegment(c, a, r.polygon[(i + 1) % r.polygon.length]) < w.thickness / 2 + 100)) continue;
      (byWall.get(w.id) ?? byWall.set(w.id, []).get(w.id)!).push(o);
    }
    if (byWall.size < 2) continue;
    const score = (wallId: string): [number, number, number] => {
      const ops = byWall.get(wallId)!;
      const w = f.walls.find((q) => q.id === wallId)!;
      const drawn = ops.some((o) => !auto(o)) ? 1 : 0;
      // 外向き: 壁の指定があればそれ、無ければ車庫の外に出る側
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const left = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
      const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
      const sg = w.outsideSign ?? (pointInPolygon({ x: mid.x + left.x * 300, y: mid.y + left.y * 300 }, r.polygon) ? -1 : 1);
      const out = { x: left.x * sg, y: left.y * sg };
      const road = roadSides.some((s) => out.x * SIDE_DIR[s].x + out.y * SIDE_DIR[s].y > 0.7) ? 1 : 0;
      const width = ops.reduce((s, o) => s + (o.t1 - o.t0), 0);
      return [drawn, road, width];
    };
    const ranked = [...byWall.keys()].map((id) => ({ id, s: score(id) })).sort((p, q) => q.s[0] - p.s[0] || q.s[1] - p.s[1] || q.s[2] - p.s[2]);
    const keep = ranked[0].id;
    for (let i = f.openings.length - 1; i >= 0; i--) {
      const o = f.openings[i];
      if (o.kind === 'shutter' && o.wallId !== keep && byWall.has(o.wallId) && auto(o)) {
        f.openings.splice(i, 1);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * 推定で足したシャッターの壁（id が GS）の両端を、同じ線の上の袖壁の端に合わせ直す。
 * 足したあとに壁を格子へ寄せる処理が走り、袖壁と推定の壁が別々に動いて、端が重なったり離れたりする。
 * 壁の長さが変わったら、シャッターも同じ枚数のまま割り付け直す。戻り値は直した壁の数
 */
export function fitGarageShutterWalls(f: { walls: Wall[]; openings: Opening[] }): number {
  if ((globalThis as { __NO_GS_CLIP?: boolean }).__NO_GS_CLIP) return 0;
  let fixed = 0;
  for (const g of f.walls) {
    if (!/-GS\d+$/.test(g.id)) continue;
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
    if (L < MIN_EDGE) continue;
    const ux = (g.b.x - g.a.x) / L;
    const uy = (g.b.y - g.a.y) / L;
    let lo = 0;
    let hi = L;
    let loSet = false;
    let hiSet = false;
    for (const w of f.walls) {
      if (w === g) continue;
      const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      if (Math.abs(((w.b.x - w.a.x) / wl) * uy - ((w.b.y - w.a.y) / wl) * ux) > 0.1) continue;
      const off = (p: Vec2) => Math.abs(-(p.x - g.a.x) * uy + (p.y - g.a.y) * ux);
      if (off(w.a) > 150 || off(w.b) > 150) continue;
      const ta = (w.a.x - g.a.x) * ux + (w.a.y - g.a.y) * uy;
      const tb = (w.b.x - g.a.x) * ux + (w.b.y - g.a.y) * uy;
      const s0 = Math.min(ta, tb);
      const s1 = Math.max(ta, tb);
      // 始点側の袖壁（この壁の手前 3 割までに始まり、4 割までに終わる。離れていても 300 まで）
      if (s0 < L * 0.3 && s1 < L * 0.4 && s1 >= -300 && (!loSet || s1 > lo)) {
        lo = s1;
        loSet = true;
      }
      if (s1 > L * 0.7 && s0 > L * 0.6 && s0 <= L + 300 && (!hiSet || s0 < hi)) {
        hi = s0;
        hiSet = true;
      }
    }
    if ((Math.abs(lo) < 1 && Math.abs(hi - L) < 1) || hi - lo < MIN_EDGE) continue;
    const a = { x: g.a.x + ux * lo, y: g.a.y + uy * lo };
    const b = { x: g.a.x + ux * hi, y: g.a.y + uy * hi };
    const mine = f.openings.filter((o) => o.wallId === g.id).sort((p, q) => p.t0 - q.t0);
    const sh = mine.filter((o) => o.kind === 'shutter');
    const layout = sh.length >= 2 ? 'double' : sh.length === 1 && sh[0].t1 - sh[0].t0 >= Math.min(L - 160, 4200) - 1 ? 'wide' : 'single';
    // 図面のレールの間に置いた扉（辺いっぱいの割り付けと違うもの）は、割り付け直さず位置を保つ
    const auto = shutterSpans(L, layout);
    const kept = !(globalThis as { __NO_GS_SPAN?: boolean }).__NO_GS_SPAN && sh.some((o, i) => !auto[i] || Math.abs(o.t0 - auto[i].t0) > 250 || Math.abs(o.t1 - auto[i].t1) > 250);
    const spans = kept ? [] : shutterSpans(hi - lo, layout);
    for (const o of mine) {
      o.t0 = Math.max(0, o.t0 - lo);
      o.t1 = Math.min(hi - lo, o.t1 - lo);
    }
    if (spans.length === sh.length) sh.forEach((o, i) => Object.assign(o, spans[i]));
    g.a = a;
    g.b = b;
    fixed++;
  }
  return fixed;
}
