/**
 * 吹抜の範囲を、手すり壁の内側だけにする。
 *
 * 吹抜を囲む手すり壁（腰壁。壁の色ではない木の色・薄い灰の帯）は、階段の昇り口のそばなどで 1m ほど切れていることがある。
 * 壁で囲まれた区画として見ると、その切れ目で吹抜とまわりのホールが 1 つにつながり、ホールまで床の無い所になっていた
 * （2 階の床面積が図面の面積表より 2 割近く小さくなり、部屋の前の廊下が 3D で抜けていた）。
 * 手すり壁の切れた端から、まっすぐ（または直角に）1,300mm 以内に別の壁があれば、そこを吹抜の縁として区画を分ける。
 * 分けるのは、どの部屋にも名前を付けずに済む広さ（1.2 ㎡以上）が両側に残るときだけ。壁は足さない。
 *
 * 元の動きは globalThis.__NO_VOID_RAILS
 */
import type { Vec2 } from '../core/types';
import { distPointSegment } from '../core/geometry';
import { FREE, type Grid } from './raster';

/** 手すり壁 1 本（芯の両端・厚み） */
export interface Rail {
  a: Vec2;
  b: Vec2;
  d: number;
}

const MAX_GAP = 1300;
const MIN_M2 = 1.2;

/** ラベル l（吹抜の区画）から、手すり壁の外に出ている升の集まりを返す（labels は書き換えない）。分けないときは [] */
export function cellsOutsideRails(grid: Grid, labels: Int32Array, l: number, voidAt: Vec2, rails: Rail[]): number[][] {
  if ((globalThis as { __NO_VOID_RAILS?: boolean }).__NO_VOID_RAILS || !rails.length) return [];
  const { w, h, res } = grid;
  const idx = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1;
  };
  const bar = new Set<number>();
  for (const r of rails) {
    const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    if (L < 300) continue;
    const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
    for (const [p, s] of [[r.a, -1], [r.b, 1]] as [Vec2, number][]) {
      // 別の手すり壁に出会う端（L 字の角）は閉じている
      if (rails.some((o) => o !== r && distPointSegment(p, o.a, o.b) <= (r.d + o.d) / 2 + 40)) continue;
      const out = { x: u.x * s, y: u.y * s };
      const dirs = [out, { x: -out.y, y: out.x }, { x: out.y, y: -out.x }];
      const ray = (dir: Vec2): { d: number; cells: number[] } | null => {
        const cells: number[] = [];
        let left = false;
        for (let d = 0; d <= MAX_GAP + r.d; d += res / 2) {
          const i = idx({ x: p.x + dir.x * d, y: p.y + dir.y * d });
          if (i < 0) return null;
          if (grid.data[i] !== FREE) {
            // 手すり壁そのものの升（出たあとに当たる升だけが相手の壁）
            if (left || d > r.d) return { d, cells };
            continue;
          }
          if (labels[i] !== l) return left ? { d, cells } : null;
          left = true;
          cells.push(i);
        }
        return null;
      };
      // まっすぐ先がすぐ壁なら、端は閉じている
      const straight = ray(dirs[0]);
      if (straight && straight.d <= r.d) continue;
      const pick = straight ?? dirs.slice(1).map(ray).filter((q): q is { d: number; cells: number[] } => !!q && q.d > r.d).sort((x, y) => x.d - y.d)[0];
      if (!pick) continue;
      for (const i of pick.cells) {
        // 斜めのすり抜けを防ぐため、1 升ぶん太くする
        for (const j of [i, i + 1, i - 1, i + w, i - w]) if (labels[j] === l) bar.add(j);
      }
    }
  }
  if (!bar.size) return [];
  const seen = new Uint8Array(labels.length);
  const flood = (s: number): number[] => {
    const out = [s];
    seen[s] = 1;
    for (let k = 0; k < out.length; k++) {
      const i = out[k];
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= labels.length || seen[j] || labels[j] !== l || bar.has(j)) continue;
        seen[j] = 1;
        out.push(j);
      }
    }
    return out;
  };
  const s0 = idx(voidAt);
  if (s0 < 0 || labels[s0] !== l || bar.has(s0)) return [];
  const m2 = (n: number) => (n * res * res) / 1e6;
  const inner = flood(s0);
  if (m2(inner.length) < MIN_M2) return [];
  // 吹抜の外側は、引いた縁の升も含めてひと続きに見る（手すり壁の 2 つの端から引いた縁で、外の床まで分かれないように）
  bar.clear();
  const parts: number[][] = [];
  for (let i = 0; i < labels.length; i++) if (labels[i] === l && !seen[i]) parts.push(flood(i));
  return parts.filter((q) => m2(q.length) >= MIN_M2);
}
