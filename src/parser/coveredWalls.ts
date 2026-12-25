// 同じ位置に二重に読めた壁を 1 枚にする。
// 長い外壁の線の上に、開口の無い短い壁がもう 1 枚重なっていると、長い壁にある玄関ドア・窓が 3D では塞がって見える。
import type { Floor, Opening, Wall } from '../core/types';

/** 重なりとみなす、壁の芯どうしのずれ (mm) */
const OFF = 30;
/** これより短い壁（壁の端の切れ残り・取り合い）は触らない (mm) */
const MIN_LEN = 300;

/** 壁 w が、別の壁 q の線の上にすっぽり収まっているときの、q の始点から測った範囲 */
function spanOn(w: Wall, q: Wall): [number, number] | null {
  const L = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
  if (L < 1) return null;
  const ux = (q.b.x - q.a.x) / L;
  const uy = (q.b.y - q.a.y) / L;
  const t = [w.a, w.b].map((p) => (p.x - q.a.x) * ux + (p.y - q.a.y) * uy);
  const off = [w.a, w.b].map((p) => Math.abs((p.y - q.a.y) * ux - (p.x - q.a.x) * uy));
  if (Math.max(...off) > OFF) return null;
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  return lo >= -OFF && hi <= L + OFF ? [lo, hi] : null;
}

/**
 * 相手の壁の開口（戸・窓）を塞いでいる重なりだけを外す。自分の開口がある壁は、それが相手の開口と同じ所の「開口（戸なし）」のときだけ。
 * 返り値は外した壁の数。globalThis.__NO_COVERED_WALLS = true で元の動き
 */
export function dropCoveredWalls(f: Pick<Floor, 'walls' | 'openings'>): number {
  if ((globalThis as { __NO_COVERED_WALLS?: boolean }).__NO_COVERED_WALLS) return 0;
  const len = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const gone = new Set<Wall>();
  for (const w of [...f.walls].sort((p, q) => len(p) - len(q))) {
    if (w.arc || len(w) < MIN_LEN) continue;
    for (const q of f.walls) {
      if (q === w || q.arc || gone.has(q) || len(q) <= len(w) || !!q.exterior !== !!w.exterior || w.thickness > q.thickness + 10) continue;
      const s = spanOn(w, q);
      if (!s) continue;
      const theirs = f.openings.filter((o) => o.wallId === q.id && Math.min(o.t1, s[1]) - Math.max(o.t0, s[0]) > 50);
      if (!theirs.length) continue;
      const L = len(q);
      const at = (o: Opening): [number, number] => {
        const k = len(w) || 1;
        const on = (t: number) => {
          const x = w.a.x + ((w.b.x - w.a.x) * t) / k;
          const y = w.a.y + ((w.b.y - w.a.y) * t) / k;
          return ((x - q.a.x) * (q.b.x - q.a.x) + (y - q.a.y) * (q.b.y - q.a.y)) / L;
        };
        const [u, v] = [on(o.t0), on(o.t1)];
        return [Math.min(u, v), Math.max(u, v)];
      };
      const own = f.openings.filter((o) => o.wallId === w.id);
      const same = own.every((o) => {
        const [u, v] = at(o);
        return o.kind === 'open' && theirs.some((p) => Math.min(p.t1, v) - Math.max(p.t0, u) >= (v - u) * 0.5);
      });
      if (!same) continue;
      gone.add(w);
      break;
    }
  }
  if (!gone.size) return 0;
  const ids = new Set([...gone].map((w) => w.id));
  f.walls = f.walls.filter((w) => !gone.has(w));
  f.openings = f.openings.filter((o) => !ids.has(o.wallId));
  return gone.size;
}
