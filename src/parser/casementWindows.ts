/**
 * 縦すべり出し窓を、外へ開く 1/4 円で描く図面がある（間取り作成ソフトに多い）。弧があるので開き戸と読み、
 * 寝室・階段の外壁に「幅 59cm の外へ出る戸」ができていた。
 * 外壁にあって外へ開き、人が出入りする戸にしては狭い（72cm 以下）ものは、玄関・ポーチ・車庫に面していなければ窓にする。同じ階に 2 か所以上あるときだけ
 * （スイッチ casementWindows）。勝手口・玄関の戸は有効幅のため 75cm 以上で描かれる。
 */
import type { Opening, Room, Vec2, Wall } from '../core/types';

const inPoly = (p: Vec2, poly: Vec2[]): boolean => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = [poly[i], poly[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
};

/** 線分 ab と cd が交わるか */
const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const side = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

const PASSAGE: ReadonlySet<string> = new Set(['entrance', 'porch', 'garage']);
const OUTSIDE: ReadonlySet<string> = new Set(['porch', 'balcony', 'deck', 'terrace', 'court', 'outdoor']);

/** 直した数を返す */
export function casementWindows(walls: Wall[], openings: Opening[], rooms: Room[], hasArc: (o: Opening) => boolean, maxWidth = 720): number {
  /** 開口の両側の部屋（外なら undefined） */
  const sides = (op: Opening, w: Wall): (Room | undefined)[] => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (op.t0 + op.t1) / 2;
    return [1, -1].map((k) => k * (w.thickness / 2 + 250)).map((s) => rooms.find((r) => inPoly({ x: w.a.x + u.x * t - u.y * s, y: w.a.y + u.y * t + u.x * s }, r.polygon)));
  };
  const wallOf = (op: Opening) => walls.find((x) => x.id === op.wallId);
  // 玄関ドアの候補は、ほかに人の通れる幅の玄関の戸（玄関の部屋と、ポーチか外との間）があるときだけ窓にしてよい
  const hasEntrance = openings.some((o) => {
    const w = wallOf(o);
    if (!w || (o.kind !== 'door' && o.kind !== 'entrance' && o.kind !== 'sliding') || o.t1 - o.t0 <= maxWidth) return false;
    const near = sides(o, w);
    return near.some((r) => r?.type === 'entrance') && near.some((r) => !r || r.type === 'porch');
  });
  const found: Opening[] = [];
  for (const op of openings) {
    // 円弧が小さくて戸の記号に読めず、建具なしの開口になっていることもある
    if ((op.kind !== 'door' && !(op.kind === 'entrance' && hasEntrance) && !(op.kind === 'open' && hasArc(op))) || op.leaf || op.t1 - op.t0 > maxWidth || op.t1 - op.t0 < 250) continue;
    const w = wallOf(op);
    if (!w?.exterior) continue;
    const near = sides(op, w);
    // 片側が部屋、もう片側が建物の外（ポーチ・バルコニー・デッキなら、そこへ出る戸）
    if (near.filter(Boolean).length !== 1 || near.some((r) => r && (PASSAGE.has(r.type) || OUTSIDE.has(r.type)))) continue;
    // 外と思った側の先に別の部屋があれば、読めていない部屋に面した室内の戸
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (op.t0 + op.t1) / 2;
    const k = near[0] ? -1 : 1;
    const far = (d: number) => ({ x: w.a.x + u.x * t - u.y * k * d, y: w.a.y + u.y * t + u.x * k * d });
    if (walls.some((q) => q !== w && crosses(far(w.thickness), far(3000), q.a, q.b))) continue;
    if ([600, 1200, 1800, 2700, 3600].some((d) => rooms.some((r) => inPoly(far(d), r.polygon)))) continue;
    // 弧が外側へ開いている（内側へ開く戸は窓ではない）
    if (op.swingSide && w.outsideSign && op.swingSide !== w.outsideSign) continue;
    found.push(op);
  }
  // 1 か所だけなら、バルコニー・外の設備置場へ出る狭い戸のことがある
  if (found.length < 2) return 0;
  for (const op of found) {
    op.kind = 'window';
    Object.assign(op, { windowStyle: 'koshi', sash: 'awning', sill: 900, height: 1100, confidence: Math.min(op.confidence ?? 0.8, 0.8) });
    delete op.hingeAtStart;
    delete op.swingSide;
    delete op.service;
  }
  return found.length;
}
