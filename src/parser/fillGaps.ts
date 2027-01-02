/**
 * 壁を濃い色で塗りつぶす図面では、建具は必ず「塗りの切れ目」にある。
 * 切れ目でない所（タイルの目地・棚板・開いた戸の板）の線を建具と読んだり、切れ目からはみ出した幅で読んだりしていた。
 * 塗り重ねた順に、紙の上で見えている色を調べ、建具を塗りの切れ目に合わせる（スイッチ fillGaps）。
 *  - 塗りの上にはみ出した分は切り取り、少し足りない分は切れ目の端まで広げる
 *  - 1 つの円弧を「閉じた戸」と「開いた板」の 2 通りに読んだものは、両端が塗りに届く方だけ
 *  - 塗りの壁と並んで走る線（開いた戸の板・巾木）は建具にしない
 *  - 同じ切れ目に 2 つ以上あれば、確かな方を残す
 */
import type { Opening, Vec2, Wall } from '../core/types';

export interface Paint {
  polygon: Vec2[];
  color?: string;
}

const inPoly = (p: Vec2, poly: Vec2[]): boolean => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
};

const light = (c: string): number => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return m ? Math.max(...m.slice(1).map((h) => parseInt(h, 16))) : 255;
};

const STEP = 20;
/** 切れ目の端をさがす範囲 */
const REACH = 2000;
/** 読んだ幅と切れ目の端の差が、これまでなら合わせる */
const NEAR = 400;
const GROW = 120;

interface Frame {
  L: number;
  at: (t: number, s: number) => Vec2;
}
const frameOf = (w: Wall): Frame => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  return { L, at: (t, s) => ({ x: w.a.x + u.x * t - u.y * s, y: w.a.y + u.y * t + u.x * s }) };
};

/** 紙の上で見えている色（あとから塗ったものが上）を引く */
function painter(paint: Paint[]) {
  const items = paint
    .filter((f) => f.color && f.polygon.length >= 3)
    .map((f) => {
      const [xs, ys] = [f.polygon.map((p) => p.x), f.polygon.map((p) => p.y)];
      return { f, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    })
    .reverse();
  return (w: Wall, t0: number, t1: number) => {
    const fr = frameOf(w);
    const ps = [fr.at(t0, 0), fr.at(t1, 0)];
    const m = w.thickness;
    const [x0, x1, y0, y1] = [Math.min(ps[0].x, ps[1].x) - m, Math.max(ps[0].x, ps[1].x) + m, Math.min(ps[0].y, ps[1].y) - m, Math.max(ps[0].y, ps[1].y) + m];
    const near = items.filter((q) => q.x0 <= x1 && q.x1 >= x0 && q.y0 <= y1 && q.y1 >= y0);
    return (t: number, s: number): string | undefined => {
      const p = fr.at(t, s);
      return near.find((q) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && inPoly(p, q.f.polygon))?.f.color;
    };
  };
}

/** 壁の塗りの色。壁の長さの 7 割以上が塗られている図面だけ（そうでなければ空） */
export function wallPaintColors(walls: Wall[], openings: Opening[], paint: Paint[]): Set<string> {
  const look = painter(paint);
  const len = new Map<string, number>();
  let all = 0;
  for (const w of walls) {
    const { L } = frameOf(w);
    const color = look(w, 0, L);
    for (let t = 50; t < L - 50; t += 100) {
      if (openings.some((o) => o.wallId === w.id && t > o.t0 - 50 && t < o.t1 + 50)) continue;
      all++;
      const c = color(t, 0);
      if (c && light(c) <= 0xd0) len.set(c, (len.get(c) ?? 0) + 1);
    }
  }
  const main = new Set([...len].filter(([, n]) => n >= all * 0.1).map(([c]) => c));
  const on = [...len].reduce((s, [c, n]) => s + (main.has(c) ? n : 0), 0);
  return all >= 100 && on >= all * 0.7 ? main : new Set();
}

/** 直交する 2 つの建具の端が同じ所にあり、幅もほぼ同じか（1 つの円弧を 2 通りに読んだもの） */
function sharesHinge(walls: Wall[], o: Opening, q: Opening): boolean {
  if (Math.abs(o.t1 - o.t0 - (q.t1 - q.t0)) > 200) return false;
  const [w, v] = [walls.find((x) => x.id === o.wallId), walls.find((x) => x.id === q.wallId)];
  if (!w || !v) return false;
  const [f, g] = [frameOf(w), frameOf(v)];
  const [a, b, c, d] = [f.at(o.t0, 0), f.at(o.t1, 0), g.at(q.t0, 0), g.at(q.t1, 0)];
  const dot = ((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y)) / ((o.t1 - o.t0) * (q.t1 - q.t0) || 1);
  return Math.abs(dot) < 0.2 && [a, b].some((p) => [c, d].some((r) => Math.hypot(p.x - r.x, p.y - r.y) < 200));
}

const rank = (o: Opening): number => (o.kind === 'open' ? 0 : 1) + (o.confidence ?? 0.5) + (o.kind === 'door' || o.kind === 'entrance' ? 0.3 : 0);

/** 建具を塗りの切れ目に合わせる。{ 直した数, 外した数 } を返す（openings を書き換える） */
export function fitToFillGaps(walls: Wall[], openings: Opening[], paint: Paint[]): { fitted: number; dropped: number } {
  const colors = wallPaintColors(walls, openings, paint);
  if (!colors.size) return { fitted: 0, dropped: 0 };
  const look = painter(paint);
  let [fitted, dropped] = [0, 0];
  const gapOf = new Map<Opening, [number, number]>();
  const gone = new Set<Opening>();
  for (const op of openings) {
    const w = walls.find((x) => x.id === op.wallId);
    if (!w) continue;
    const { L } = frameOf(w);
    const color = look(w, op.t0 - REACH, op.t1 + REACH);
    const painted = (t: number, s: number) => colors.has(color(t, w.thickness * s) ?? '');
    const solid = (t: number) => [-0.3, 0, 0.3].filter((s) => painted(t, s)).length >= 2;
    // 塗りの無い区間
    const gaps: [number, number][] = [];
    for (let t = op.t0 - REACH; t <= op.t1 + REACH; t += STEP) {
      if (solid(t)) continue;
      const last = gaps[gaps.length - 1];
      if (last && t - last[1] <= STEP * 1.5) last[1] = t;
      else gaps.push([t, t]);
    }
    const W = op.t1 - op.t0;
    const lap = (g: [number, number]) => Math.min(g[1], op.t1) - Math.max(g[0], op.t0);
    const best = gaps.filter((g) => g[1] - g[0] >= 200).sort((p, q) => lap(q) - lap(p))[0];
    // 塗りの壁の上にある「建具」: 塗りを切らずに建具の線だけを重ねる図面もあるので、そのまま
    if (!best || lap(best) < Math.min(W * 0.3, 300)) continue;
    const closed = [best[0] > op.t0 - REACH + STEP, best[1] < op.t1 + REACH - STEP * 2];
    const [g0, g1] = [best[0] - STEP / 2, best[1] + STEP / 2];
    const reach = [closed[0] && g0 > op.t0 - NEAR, closed[1] && g1 < op.t1 + NEAR];
    // 開き戸の円弧は「閉じた所」と「開いた板」のどちらにも読める。端がどちらも塗りに付いていない方は、開いた板
    const leaf = op.kind === 'door' && !solid(op.t0 - 60) && !solid(op.t1 + 60) && openings.some((q) => q !== op && !gone.has(q) && sharesHinge(walls, op, q));
    if (leaf) {
      gone.add(op);
      continue;
    }
    // すぐ脇に、同じ向きの塗りの壁が並んで通っている: 壁と並ぶ線（開いた戸の板・巾木）を建具と読んだもの
    if (op.kind !== 'door' && op.kind !== 'entrance') {
      let [n, beside] = [0, [0, 0]];
      for (let t = Math.max(op.t0, g0) + 30; t < Math.min(op.t1, g1) - 30; t += STEP * 2) {
        n++;
        [-1, 1].forEach((k, i) => (beside[i] += painted(t, k * 0.75) && painted(t, k) ? 1 : 0));
      }
      if (n && Math.max(...beside) >= n * 0.7) {
        gone.add(op);
        continue;
      }
    }
    if (closed[0] && closed[1]) gapOf.set(op, [g0, g1]);
    // はみ出した分は切り取る。足りない分を広げるのは少しだけ（引込み戸の戸袋・袖のガラスまで含めない）
    const t0 = reach[0] && g0 > op.t0 - GROW ? g0 : op.t0;
    const t1 = reach[1] && g1 < op.t1 + GROW ? g1 : op.t1;
    // 窓の幅は、サッシの線・呼称から読んだ方が確か
    if (op.kind !== 'window' && (Math.abs(t0 - op.t0) > 60 || Math.abs(t1 - op.t1) > 60)) {
      op.t0 = Math.max(0, t0);
      op.t1 = Math.min(L, t1);
      fitted++;
    }
  }
  // 1 つの切れ目を、戸の板の足もとなどで分けて読んだもの: 同じ種類どうしなら切れ目の全幅の 1 つに
  for (const [o, g] of gapOf) {
    if (gone.has(o) || (o.kind === 'door' && o.leaf !== 'fold') || o.kind === 'entrance' || g[1] - g[0] > 3000) continue;
    const mates = [...gapOf].filter(([q, h]) => q !== o && !gone.has(q) && q.wallId === o.wallId && Math.abs(h[0] - g[0]) < 30 && Math.abs(h[1] - g[1]) < 30);
    if (!mates.length || mates.some(([q]) => q.kind !== o.kind || q.leaf !== o.leaf)) continue;
    // 折れ戸の板の数は、全幅になってから数え直す（applyDoorLeaves）
    if (o.leaf) {
      o.kind = 'sliding';
      delete o.leaf;
      delete o.foldPanels;
      delete o.swingSide;
      delete o.hingeAtStart;
    }
    mates.forEach(([q]) => gone.add(q));
    o.t0 = Math.max(0, g[0]);
    o.t1 = Math.min(frameOf(walls.find((x) => x.id === o.wallId)!).L, g[1]);
    fitted++;
  }
  // 同じ切れ目に 2 つ以上（重ねて読んだ別の壁に載っていることもある）
  const ends = (o: Opening): [Vec2, Vec2] => {
    const fr = frameOf(walls.find((x) => x.id === o.wallId)!);
    return [fr.at(o.t0, 0), fr.at(o.t1, 0)];
  };
  const sameGap = (o: Opening, q: Opening): boolean => {
    const [a, b] = ends(o);
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const [p, r] = ends(q).map((e) => ({ t: (e.x - a.x) * u.x + (e.y - a.y) * u.y, s: -(e.x - a.x) * u.y + (e.y - a.y) * u.x }));
    if (Math.abs(p.s) > 80 || Math.abs(r.s) > 80) return false;
    return Math.min(L, Math.max(p.t, r.t)) - Math.max(0, Math.min(p.t, r.t)) > Math.abs(p.t - r.t) * 0.5;
  };
  const list = [...gapOf.keys()].filter((o) => !gone.has(o)).sort((a, b) => rank(b) - rank(a));
  list.forEach((o, i) => {
    if (gone.has(o)) return;
    for (const q of list.slice(i + 1)) if (sameGap(o, q)) gone.add(q);
  });
  dropped = gone.size;
  for (let i = openings.length - 1; i >= 0; i--) if (gone.has(openings[i])) openings.splice(i, 1);
  return { fitted, dropped };
}
