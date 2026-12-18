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
 * ビルトインガレージの壁の無い辺に、外壁とシャッターの開口を足す（walls・openings を書き換える）。
 * 戻り値は足した数。離れ・後付けのガレージは 3D 側（buildAnnexRoof）が壁の無い辺にシャッターを描くので対象外
 */
export function ensureGarageShutters(walls: Wall[], openings: Opening[], rooms: Room[], level: number): number {
  let added = 0;
  const thick = walls.length ? [...walls].sort((p, q) => p.thickness - q.thickness)[Math.floor(walls.length / 2)].thickness : 120;
  for (const r of rooms) {
    if (r.type !== 'garage' || (r.garageKind && r.garageKind !== 'builtin')) continue;
    const poly = r.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < MIN_EDGE || hasWallAlong(a, b, walls)) continue;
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
      shutterSpans(L, autoShutterLayout(L)).forEach((sp, j) => openings.push({ id: `${id}-SH${j + 1}`, wallId: id, kind: 'shutter', t0: sp.t0, t1: sp.t1, sill: 0, height: 2300, hingeAtStart: true, swingSide: 1, confidence: 0.8 }));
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
