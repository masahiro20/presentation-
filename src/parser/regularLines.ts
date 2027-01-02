/**
 * 等間隔に 4 本以上並ぶ、同じ太さの平行な線（タイル・床板の目地、棚板、ハッチング）を見つける。
 * 壁の面・建具の線ではないのに、壁の延長の上を通る 1 本が「引戸の線」に数えられ、部屋の真ん中に引戸ができていた。
 * 壁と建具を探すときだけ使わない（階段の段・家具は、元の線から読む）。スイッチ regularLines
 */
import type { Seg } from './walls';

/** 線の間隔（mm）。これより広い並びは通り芯・壁のことがある */
const MIN_S = 20;
const MAX_S = 620;
/** 並びの端から端まで（mm） */
const MIN_SPAN = 400;
/** 並びの本数 */
const RUN = 4;

/** 等間隔に並ぶ線の番号 */
export function regularLines(segs: Seg[]): Set<number> {
  interface L {
    i: number;
    o: number;
    t0: number;
    t1: number;
  }
  const groups = new Map<string, L[]>();
  segs.forEach((s, i) => {
    if (s.source === 'fill') return;
    const [dx, dy] = [s.b.x - s.a.x, s.b.y - s.a.y];
    const len = Math.hypot(dx, dy);
    if (len < 150) return;
    let a = Math.atan2(dy, dx);
    if (a < -0.0005) a += Math.PI;
    if (a > Math.PI - 0.0005) a -= Math.PI;
    const q = Math.round((a * 180) / Math.PI);
    if (Math.abs((a * 180) / Math.PI - q) > 0.2) return;
    const [u, n] = [{ x: Math.cos((q * Math.PI) / 180), y: Math.sin((q * Math.PI) / 180) }, { x: -Math.sin((q * Math.PI) / 180), y: Math.cos((q * Math.PI) / 180) }];
    const [ta, tb] = [s.a.x * u.x + s.a.y * u.y, s.b.x * u.x + s.b.y * u.y];
    const key = `${q}:${s.width.toFixed(2)}:${s.dashed ? 1 : 0}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push({ i, o: s.a.x * n.x + s.a.y * n.y, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
  });
  const out = new Set<number>();
  for (const ls of groups.values()) {
    if (ls.length < RUN) continue;
    ls.sort((a, b) => a.o - b.o);
    const lap = (a: L, b: L) => Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0) >= Math.min(a.t1 - a.t0, b.t1 - b.t0) * 0.5;
    /** a から d だけ離れた所にある、並んで走る線 */
    const at = (from: number, a: L, d: number): number => {
      const tol = 2 + d * 0.01;
      for (let j = from + 1; j < ls.length && ls[j].o <= a.o + d + tol; j++) if (ls[j].o >= a.o + d - tol && lap(a, ls[j])) return j;
      return -1;
    };
    for (let i = 0; i < ls.length; i++)
      for (let j = i + 1; j < ls.length && ls[j].o - ls[i].o <= MAX_S; j++) {
        const d = ls[j].o - ls[i].o;
        if (d < MIN_S || !lap(ls[i], ls[j])) continue;
        const run = [i, j];
        for (;;) {
          const k = at(run[run.length - 1], ls[run[run.length - 1]], d);
          if (k < 0) break;
          run.push(k);
        }
        // 並びの幅が壁の厚みほどしか無いもの（サッシの線の束）は目地ではない
        if (run.length < RUN || d * (run.length - 1) < MIN_SPAN) continue;
        for (const k of run) out.add(ls[k].i);
      }
  }
  return out;
}
