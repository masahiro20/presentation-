/**
 * 文字（UP・DN）も矢印も読めない図面で、直角に向き合う 2 列の階段（かね折れ）の細部と、昇る向きを決める。
 *  - legEnds: 列に沿う線（側桁・側板）が最後の段の線の先へ 1 段ぶん伸びていれば、そこまでが列
 *  - cornerDiagonals: 角の升の斜めの線の本数から、回り段の段数（線が無ければ踊り場 = 1）
 *  - exitByUpperFloor: 昇り切る端の先には、上の階の床がある。片方の端の先だけが吹抜・建物の外なら、そちらが昇り口
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { stairLayout } from '../core/stairs';
import type { StairRunBox } from './stairs';
import type { Seg } from './walls';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };
type Side = Stair['entry'];
const off = (name: string): boolean => !!(globalThis as Record<string, unknown>)[`__NO_${name}`];
const trace = (s: string) => (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(s);

/** 各列の外側の端を、側桁の線の端まで伸ばす長さ（列ごと。伸ばさない列は 0） */
export function legEnds(runs: StairRunBox[], ends: Side[], segs: Seg[]): number[] {
  if (off('LEG_STRINGER')) return runs.map(() => 0);
  return runs.map((q, i) => {
    const vert = q.orient === 'h'; // 段の線が横 = 列は縦に進む
    const out = ends[i] === 's' || ends[i] === 'e' ? 1 : -1;
    const edge = vert ? (out > 0 ? q.maxY : q.minY) : out > 0 ? q.maxX : q.minX;
    const [c0, c1] = vert ? [q.minX, q.maxX] : [q.minY, q.maxY];
    const pitch = (vert ? q.maxY - q.minY : q.maxX - q.minX) / Math.max(1, q.n - 1);
    let best = 0;
    for (const s of segs) {
      if (s.dashed || s.source === 'fill') continue;
      const [a, b, ca, cb] = vert ? [s.a.y, s.b.y, s.a.x, s.b.x] : [s.a.x, s.b.x, s.a.y, s.b.y];
      if (Math.abs(ca - cb) > 5 || Math.min(Math.abs(ca - c0), Math.abs(ca - c1)) > 60) continue;
      const far = (Math.max(a * out, b * out) - edge * out);
      const near = (Math.min(a * out, b * out) - edge * out);
      // 列の半分以上に沿っていて、先へ段 1 つぶん
      if (near > -pitch * 2 || far < pitch * 0.7 || far > pitch * 1.3) continue;
      best = Math.max(best, far);
    }
    return best;
  });
}

/** 角の升の中の、向きの違う斜めの線の本数 + 1（1 = 踊り場、2・3 = 回り段） */
export function cornerDiagonals(V: Rect, H: Rect, segs: Seg[]): 1 | 2 | 3 {
  const sq = { x0: V.minX, x1: V.maxX, y0: H.minY, y1: H.maxY };
  const angs: number[] = [];
  for (const s of segs) {
    if (s.dashed || s.source === 'fill') continue;
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    if (Math.hypot(dx, dy) < 450) continue;
    if ([s.a, s.b].some((p) => p.x < sq.x0 - 80 || p.x > sq.x1 + 80 || p.y < sq.y0 - 80 || p.y > sq.y1 + 80)) continue;
    const ang = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
    if (ang < 18 || ang > 72 || angs.some((x) => Math.abs(x - ang) < 10)) continue;
    angs.push(ang);
  }
  return angs.length >= 2 ? 3 : angs.length === 1 ? 2 : 1;
}

const RIGHT_OF: Record<Side, Side> = { n: 'w', s: 'e', w: 's', e: 'n' };
const OPP: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };

/** 同じ範囲・形のまま、昇り口と昇り切る端を入れ替えた階段（直階段・かね折れ） */
export function reversedStair(s: Stair): Stair {
  if (s.kind === 'straight') return { ...s, entry: OPP[s.entry] };
  const exit = s.turn === 'left' ? OPP[RIGHT_OF[s.entry]] : RIGHT_OF[s.entry];
  return { ...s, entry: exit, turn: s.turn === 'left' ? 'right' : 'left' };
}

export function exitByUpperFloor(floors: Floor[], unsure: (s: Stair) => boolean): number {
  if (off('EXIT_BY_UPPER')) return 0;
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++) {
    const up = floors[i + 1];
    /** 上の階のその位置: 床がある / 無い（吹抜・建物の外） / 分からない（階段の区画） */
    const floorAt = (p: Vec2): boolean | null => {
      const r = up.rooms.find((q) => pointInPolygon(p, q.polygon));
      if (r) return r.type === 'void' ? false : r.type === 'stairs' ? null : true;
      return up.outline.some((l) => pointInPolygon(p, l)) ? null : false;
    };
    for (const s of floors[i].stairs) {
      if (!s.goesUp || (s.kind !== 'straight' && s.kind !== 'l') || s.tilt || s.flights || !unsure(s)) continue;
      if (up.stairs.some((o) => !o.goesUp && Math.min(o.maxX, s.maxX) > Math.max(o.minX, s.minX) && Math.min(o.maxY, s.maxY) > Math.max(o.minY, s.minY))) continue;
      const ps = stairLayout(s, 14).pieces;
      const ahead = (k: number, sign: 1 | -1): Vec2 => {
        const q = ps[k];
        const d = sign > 0 ? (q.out ?? q.dir) : q.dir;
        const half = Math.abs(d.x) > 0.5 ? (q.maxX - q.minX) / 2 : (q.maxY - q.minY) / 2;
        return { x: (q.minX + q.maxX) / 2 + d.x * sign * (half + 450), y: (q.minY + q.maxY) / 2 + d.y * sign * (half + 450) };
      };
      if (floorAt(ahead(ps.length - 1, 1)) !== false || floorAt(ahead(0, -1)) !== true) continue;
      Object.assign(s, reversedStair(s));
      n++;
      trace(`${floors[i].level}F 昇り切る端の先に上の階の床が無いので、昇り口を入れ替えた: 昇り口=${s.entry}${s.turn ? ` 回り=${s.turn}` : ''}`);
    }
  }
  return n;
}
