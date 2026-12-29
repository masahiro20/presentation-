/**
 * 外皮（外壁のつながり）の後処理。読み取った壁と外形（outline）を突き合わせ、3D で家に穴が開く読み落としを直す。
 *
 * 1. 一部だけ外周に面する内壁を分ける: 長い内壁の一部が外形の辺に重なっている（例: 玄関ポーチの奥で外に面するトイレの壁）と、
 *    壁全体が「内壁」として作られ、外から見ると室内の仕上げが見える。外に面する区間を外壁として切り出す。
 * 2. 外形の辺に壁が無い区間を外壁で補う: 中庭に面した LDK のガラス面・土間収納の外側などで壁の線が読めないと、
 *    外から室内が素通しになる。半間（455）以上の抜けには外壁を足す。LDK・リビングの長い抜けは中庭・庭に面した
 *    掃き出しのガラス面のことが多いので、掃き出し窓を入れる。車庫・カーポート・ポーチの面は開いたままにする（車の出入口）。
 */
import { pointInPolygon } from '../core/geometry';
import type { Floor, Opening, Room, Vec2, Wall } from '../core/types';

const OPEN_SIDE = new Set(['garage', 'carport', 'parking', 'porch', 'deck', 'terrace', 'balcony']);
const GLAZED = new Set(['ldk', 'living', 'dining']);

function insideOutline(p: Vec2, loops: Vec2[][]): boolean {
  return loops.filter((l) => l.length >= 3 && pointInPolygon(p, l)).length % 2 === 1;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

function roomAt(rooms: Room[], p: Vec2): Room | undefined {
  return rooms.find((r) => pointInPolygon(p, r.polygon));
}

export interface EnvelopeReport {
  split: number;
  added: number;
  addedLen: number;
  glazed: number;
  /** 補った外壁（既存の壁を分けたものは含まない） */
  ids: string[];
}

export function repairEnvelope(f: Floor): EnvelopeReport {
  const rep: EnvelopeReport = { split: 0, added: 0, addedLen: 0, glazed: 0, ids: [] };
  const loops = f.outline.filter((l) => l.length >= 3);
  if (!loops.length) return rep;
  const extT = (() => {
    const ts = f.walls.filter((w) => w.exterior).map((w) => w.thickness).sort((a, b) => a - b);
    return ts.length ? ts[Math.floor(ts.length / 2)] : 160;
  })();
  let seq = f.walls.length + 1;
  const newId = () => {
    let id = `F${f.level}-W${seq++}`;
    while (f.walls.some((w) => w.id === id)) id = `F${f.level}-W${seq++}`;
    return id;
  };
  const outsideSide = (w: { a: Vec2; b: Vec2; thickness: number }, t: number): 1 | -1 | 0 => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const nx = -uy;
    const ny = ux;
    const p = { x: w.a.x + ux * t, y: w.a.y + uy * t };
    const off = w.thickness / 2 + 120;
    const plusOut = !insideOutline({ x: p.x + nx * off, y: p.y + ny * off }, loops);
    const minusOut = !insideOutline({ x: p.x - nx * off, y: p.y - ny * off }, loops);
    if (plusOut === minusOut) return 0;
    return plusOut ? 1 : -1;
  };

  // 1. 一部だけ外に面する内壁を分ける
  const walls: Wall[] = [];
  /**
   * 外壁のうち、外の向きが途中で反対になる壁を分ける。1 本の長い壁が、ある区間では西が外、別の区間では東（中庭）が外、
   * その間は両側とも部屋、ということがある（棟と棟の間の中庭に面した壁が、離れの外壁まで 1 本で続く家）。
   * 外の向きは壁 1 本に 1 つなので、向きが反対の区間では室内の仕上げの面が外を向き、外から見ると外壁が抜けて見えた。
   * 反対向きの区間（半間以上）がある壁だけ、向きごと・両側とも部屋の区間（内壁）ごとに分ける。無ければ何もしない（false）
   */
  const splitFlippedExterior = (w: Wall, L: number): boolean => {
    if ((globalThis as { __NO_SPLIT_FLIPPED_EXTERIOR?: boolean }).__NO_SPLIT_FLIPPED_EXTERIOR) return false;
    const own = w.outsideSign!;
    type Kind = 'own' | 'opp' | 'in';
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const off = w.thickness / 2 + 120;
    const kindAt = (t: number): Kind => {
      const p = { x: w.a.x + ux * t, y: w.a.y + uy * t };
      const plusOut = !insideOutline({ x: p.x - uy * off, y: p.y + ux * off }, loops);
      const minusOut = !insideOutline({ x: p.x + uy * off, y: p.y - ux * off }, loops);
      // 両側とも外（ポーチ・ピロティの囲い）は、今までどおりその壁の向きの外壁
      if (plusOut && minusOut) return 'own';
      if (!plusOut && !minusOut) return 'in';
      return (plusOut ? 1 : -1) === own ? 'own' : 'opp';
    };
    const step = 100;
    const runs: { t0: number; t1: number; k: Kind }[] = [];
    for (let t0 = 0; t0 < L; t0 += step) {
      const k = kindAt(Math.min(L, t0 + step / 2));
      const last = runs[runs.length - 1];
      if (last && last.k === k) last.t1 = Math.min(L, t0 + step);
      else runs.push({ t0, t1: Math.min(L, t0 + step), k });
    }
    // 半間未満の区間は、その壁の向きのまま
    for (const r of runs) if (r.k !== 'own' && r.t1 - r.t0 < 455) r.k = 'own';
    const merged: typeof runs = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && last.k === r.k) last.t1 = r.t1;
      else merged.push({ ...r });
    }
    if (!merged.some((r) => r.k === 'opp')) return false;
    // 壁の端の短い切れはし（角の壁の厚みのぶん、両側とも外に出た 100mm ほど）は、隣の区間に含める
    for (let i = 0; i < merged.length; i++) {
      const r = merged[i];
      if (r.k !== 'own' || r.t1 - r.t0 >= 455) continue;
      const nb = [merged[i - 1], merged[i + 1]].filter(Boolean);
      const to = nb.find((x) => x.k === 'opp') ?? nb[0];
      if (to) r.k = to.k;
    }
    for (let i = merged.length - 1; i > 0; i--)
      if (merged[i].k === merged[i - 1].k) {
        merged[i - 1].t1 = merged[i].t1;
        merged.splice(i, 1);
      }
    // 開口をまたいで切らない
    const ops = f.openings.filter((o) => o.wallId === w.id);
    for (let i = 1; i < merged.length; i++) {
      let t = merged[i].t0;
      for (const o of ops) if (t > o.t0 && t < o.t1) t = t - o.t0 < o.t1 - t ? o.t0 : o.t1;
      merged[i - 1].t1 = t;
      merged[i].t0 = t;
    }
    const at = (t: number) => ({ x: Math.round(w.a.x + ux * t), y: Math.round(w.a.y + uy * t) });
    merged
      .filter((r) => r.t1 - r.t0 > 1)
      .forEach((r, i, arr) => {
        const id = i === 0 ? w.id : newId();
        const piece: Wall = { ...w, id, a: at(r.t0), b: at(r.t1), exterior: r.k !== 'in', outsideSign: r.k === 'in' ? undefined : r.k === 'own' ? own : own === 1 ? -1 : 1, joinedA: i === 0 ? w.joinedA : true, joinedB: i === arr.length - 1 ? w.joinedB : true };
        walls.push(piece);
        for (const o of ops)
          if (o.t0 >= r.t0 - 1 && o.t1 <= r.t1 + 1) {
            o.wallId = id;
            o.t0 -= r.t0;
            o.t1 -= r.t0;
          }
      });
    rep.split++;
    return true;
  };
  for (const w of f.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (w.exterior && L >= 900 && w.outsideSign != null && splitFlippedExterior(w, L)) continue;
    if (w.exterior || L < 900) {
      walls.push(w);
      continue;
    }
    const step = 100;
    const states: (1 | -1 | 0)[] = [];
    for (let t = step / 2; t < L; t += step) states.push(outsideSide(w, t));
    // 連続区間にまとめる（半間未満の外向き区間は無視）
    const runs: { t0: number; t1: number; s: 1 | -1 | 0 }[] = [];
    states.forEach((s, i) => {
      const t0 = i * step;
      const last = runs[runs.length - 1];
      if (last && last.s === s) last.t1 = Math.min(L, t0 + step);
      else runs.push({ t0, t1: Math.min(L, t0 + step), s });
    });
    for (const r of runs) if (r.s !== 0 && r.t1 - r.t0 < 455) r.s = 0;
    const merged: typeof runs = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && last.s === r.s) last.t1 = r.t1;
      else merged.push({ ...r });
    }
    if (!merged.some((r) => r.s !== 0)) {
      walls.push(w);
      continue;
    }
    // 開口をまたいで切らない: 区間の境目が開口の中にあるときは開口の端へずらす
    const ops = f.openings.filter((o) => o.wallId === w.id);
    for (let i = 1; i < merged.length; i++) {
      let t = merged[i].t0;
      for (const o of ops) if (t > o.t0 && t < o.t1) t = t - o.t0 < o.t1 - t ? o.t0 : o.t1;
      merged[i - 1].t1 = t;
      merged[i].t0 = t;
    }
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const at = (t: number) => ({ x: Math.round(w.a.x + ux * t), y: Math.round(w.a.y + uy * t) });
    merged
      .filter((r) => r.t1 - r.t0 > 1)
      .forEach((r, i, arr) => {
        const id = i === 0 ? w.id : newId();
        const piece: Wall = {
          ...w,
          id,
          a: at(r.t0),
          b: at(r.t1),
          exterior: r.s !== 0,
          outsideSign: r.s !== 0 ? r.s : undefined,
          joinedA: i === 0 ? w.joinedA : true,
          joinedB: i === arr.length - 1 ? w.joinedB : true,
        };
        if (r.s !== 0) piece.thickness = Math.max(w.thickness, extT);
        walls.push(piece);
        for (const o of ops)
          if (o.t0 >= r.t0 - 1 && o.t1 <= r.t1 + 1) {
            o.wallId = id;
            o.t0 -= r.t0;
            o.t1 -= r.t0;
          }
      });
    rep.split++;
  }
  f.walls = walls;

  // 2. 外形の辺に沿って壁の無い区間を外壁で補う
  const covered = (p: Vec2, ux: number, uy: number) =>
    f.walls.some((w) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const par = Math.abs(((w.b.x - w.a.x) / L) * ux + ((w.b.y - w.a.y) / L) * uy);
      return par > 0.97 && segDist(p, w.a, w.b) <= w.thickness / 2 + 90;
    });
  const added: { w: Wall; ops: Opening[] }[] = [];
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 455) continue;
      const ux = (b.x - a.x) / L;
      const uy = (b.y - a.y) / L;
      const step = 50;
      let run: [number, number] | null = null;
      const runs: [number, number][] = [];
      for (let t = 0; t <= L; t += step) {
        const p = { x: a.x + ux * t, y: a.y + uy * t };
        const hole = !covered(p, ux, uy);
        if (hole) {
          if (!run) run = [t, t];
          run[1] = t;
        } else if (run) {
          runs.push(run);
          run = null;
        }
      }
      if (run) runs.push(run);
      for (const [r0, r1] of runs) {
        // 角の近くは隣の辺の壁が受ける（壁厚の半分ほど）。端まで抜けている区間は辺の端までつなぐ
        const t0 = r0 <= step ? 0 : r0 - step;
        const t1 = r1 >= L - step ? L : r1 + step;
        if (t1 - t0 < 455) continue;
        const mid = (t0 + t1) / 2;
        const pm = { x: a.x + ux * mid, y: a.y + uy * mid };
        // 内側の部屋（外形の内向きに 450mm）
        let nx = -uy;
        let ny = ux;
        if (!insideOutline({ x: pm.x + nx * 300, y: pm.y + ny * 300 }, loops)) [nx, ny] = [-nx, -ny];
        const room = roomAt(f.rooms, { x: pm.x + nx * 450, y: pm.y + ny * 450 });
        if (room && OPEN_SIDE.has(room.type)) continue;
        const w: Wall = {
          id: newId(),
          a: { x: Math.round(a.x + ux * t0), y: Math.round(a.y + uy * t0) },
          b: { x: Math.round(a.x + ux * t1), y: Math.round(a.y + uy * t1) },
          thickness: extT,
          exterior: true,
          joinedA: true,
          joinedB: true,
        };
        // 外側の法線の向き（a→b の左 = +1）
        w.outsideSign = -uy * -nx + ux * -ny > 0 ? 1 : -1;
        const ops: Opening[] = [];
        const len = t1 - t0;
        if (room && GLAZED.has(room.type) && len >= 1365) {
          const m = Math.min(455, Math.max(150, len * 0.08));
          ops.push({ id: `${w.id}-O1`, wallId: w.id, kind: 'window', t0: m, t1: len - m, sill: 0, height: 2200, windowStyle: 'hakidashi', confidence: 0.4 });
          rep.glazed++;
        }
        added.push({ w, ops });
        rep.added++;
        rep.addedLen += len;
      }
    }
  }
  for (const { w, ops } of added) {
    f.walls.push(w);
    f.openings.push(...ops);
    rep.ids.push(w.id);
  }
  return rep;
}

/** 窓の両側を見て、どちらも屋外なら「開いた面」。屋内扱いの車庫は含めない */
const OUTDOOR_ROOM = new Set(['carport', 'parking', 'porch', 'deck', 'terrace', 'balcony']);

/**
 * 1 階のポーチ・タイルデッキの開いた側（袖壁と袖壁の間）にできた「窓」は、壁も窓も無い開いた所。
 *
 * 袖壁の間を渡る線（軒先・床の見切り・通り芯・タイルの目地）を、サッシの線と読んでいた。
 * 見分け: 線だけを根拠にした窓（確信度 0.7 まで。窓の札・立面図で確かめた窓は除く）で、両側のどこを見ても屋内の部屋が無い（外形の外か、屋外の区画）。
 * 元に戻す切り替え: globalThis.__NO_PORCH_OPEN
 */
export function openPorchSides(f: Floor): number {
  if (f.level !== 1 || (globalThis as { __NO_PORCH_OPEN?: boolean }).__NO_PORCH_OPEN) return 0;
  const loops = f.outline.filter((l) => l.length >= 3);
  if (!loops.length) return 0;
  const outdoor = (p: Vec2) => {
    const r = roomAt(f.rooms, p);
    return r ? OUTDOOR_ROOM.has(r.type) : !insideOutline(p, loops);
  };
  let n = 0;
  for (const o of f.openings) {
    if (o.kind !== 'window' || o.interior || o.heightFrom || (o.confidence ?? 1) > 0.7 || (o.confidence ?? 1) < 0.5) continue;
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const at = (t: number, off: number) => ({ x: w.a.x + u.x * t - u.y * off, y: w.a.y + u.y * t + u.x * off });
    const ts = [0.15, 0.5, 0.85].map((k) => o.t0 + (o.t1 - o.t0) * k);
    if (![1, -1].every((sd) => ts.every((t) => [250, 600].every((d) => outdoor(at(t, sd * (w.thickness / 2 + d))))))) continue;
    o.kind = 'open';
    o.sill = 0;
    o.height = 2200;
    o.confidence = 0.5;
    delete o.windowStyle;
    delete o.sash;
    n++;
  }
  return n;
}

/**
 * 平面詳細図（1/50 など）の仕上げ線: 壁の芯・構造用合板・石膏ボードの線を別々の壁と読み、同じ場所に平行な壁が
 * 何本も重なる（3D で壁が分厚く・ちぐはぐになる）。重なりが多い階（20 組以上）だけ、平行で 40〜300mm 離れて
 * 大半が重なる短い方の壁を長い方へまとめ、壁厚を木造の範囲（90〜200）に収める。
 * 提案用の平面図（1/100）では重なりはほぼ出ないので、そちらには手を付けない。
 */
export function mergeStackedWalls(f: Floor): number {
  const W = f.walls;
  const info = (w: Wall) => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    return { L, ux: (w.b.x - w.a.x) / L, uy: (w.b.y - w.a.y) / L };
  };
  const pairOf = (A: Wall, B: Wall) => {
    const a = info(A);
    const b = info(B);
    if (Math.abs(a.ux * b.ux + a.uy * b.uy) < 0.99) return null;
    // B の中点から A の線までの距離
    const mx = (B.a.x + B.b.x) / 2 - A.a.x;
    const my = (B.a.y + B.b.y) / 2 - A.a.y;
    const dist = Math.abs(mx * -a.uy + my * a.ux);
    if (dist < 40 || dist > 300) return null;
    const t0 = (B.a.x - A.a.x) * a.ux + (B.a.y - A.a.y) * a.uy;
    const t1 = (B.b.x - A.a.x) * a.ux + (B.b.y - A.a.y) * a.uy;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(a.L, Math.max(t0, t1));
    if (hi - lo < 0.7 * b.L) return null;
    return { dist, t0, t1 };
  };
  let pairs = 0;
  for (let i = 0; i < W.length; i++) for (let j = i + 1; j < W.length; j++) if (pairOf(W[i], W[j]) || pairOf(W[j], W[i])) pairs++;
  if (pairs < 20) return 0;
  const sorted = [...W].sort((p, q) => info(q).L - info(p).L);
  const removed = new Set<string>();
  let merged = 0;
  for (const A of sorted) {
    if (removed.has(A.id)) continue;
    for (const B of sorted) {
      if (B === A || removed.has(B.id) || info(B).L > info(A).L) continue;
      const p = pairOf(A, B);
      if (!p) continue;
      removed.add(B.id);
      merged++;
      A.exterior = A.exterior || B.exterior;
      if (B.exterior && A.outsideSign == null) A.outsideSign = B.outsideSign;
      // 開口は A の上の同じ位置へ
      const flip = p.t1 < p.t0;
      for (const o of f.openings)
        if (o.wallId === B.id) {
          const s0 = flip ? p.t0 - o.t1 : p.t0 + o.t0;
          const s1 = flip ? p.t0 - o.t0 : p.t0 + o.t1;
          o.wallId = A.id;
          o.t0 = Math.max(0, s0);
          o.t1 = Math.min(info(A).L, s1);
        }
    }
  }
  f.walls = W.filter((w) => !removed.has(w.id));
  for (const w of f.walls) w.thickness = Math.min(200, Math.max(90, w.thickness > 260 ? (w.exterior ? 160 : 130) : w.thickness));
  // 同じ壁に重なった開口は 1 つに
  const seen: Opening[] = [];
  f.openings = f.openings.filter((o) => {
    const dup = seen.find((q) => q.wallId === o.wallId && Math.min(q.t1, o.t1) - Math.max(q.t0, o.t0) > 0.5 * Math.min(q.t1 - q.t0, o.t1 - o.t0));
    if (dup) return false;
    seen.push(o);
    return true;
  });
  return merged;
}
