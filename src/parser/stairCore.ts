/**
 * 折り返し階段の中壁（往復の 2 列の間に立つ、壁の色で塗った短い壁）を、普通の壁として読む。
 *
 * まわりの壁とつながらない短い壁なので、壁の読み取りからは落ちやすい。両端に柱の印があるときだけ
 * 「柱の間のガラス壁」（postGlass.ts）に当たって、窓の付いた壁として拾われ、印が片方しか無い階では抜けていた。
 * 根拠は塗りと段の線の両方:
 *  - 壁の色の塗り（柱の印とつながるものは 1 本にまとめる）。木目・白抜きの帯は腰壁・手すりなので、壁にしない
 *  - 塗りの両側に、塗りと直交する段の線が等間隔に並ぶ（片側 3 本以上、反対側は切断線で途切れるので 2 本以上）
 * 切り替え: globalThis.__NO_STAIR_CORE_WALL
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

interface Band {
  a: Vec2;
  b: Vec2;
  d: number;
}

const near = (p: Vec2, w: Band, pad: number): boolean => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const t = (p.x - w.a.x) * ux + (p.y - w.a.y) * uy;
  return t >= -pad && t <= L + pad && Math.abs((p.y - w.a.y) * ux - (p.x - w.a.x) * uy) <= w.d / 2 + pad;
};

/** 等間隔（180〜320）に続く線の、いちばん長い並びの本数 */
function ladder(os: number[]): number {
  const s = [...os].sort((a, b) => a - b).filter((o, i, all) => i === 0 || o - all[i - 1] > 15);
  let best = Math.min(1, s.length);
  for (let i = 0; i + 1 < s.length; i++)
    for (let j = i + 1; j < s.length; j++) {
      const p = s[j] - s[i];
      if (p < 180 || p > 320) continue;
      let n = 2;
      for (let at = s[j]; ; n++) {
        const q = s.find((o) => Math.abs(o - at - p) <= 25);
        if (q == null) break;
        at = q;
      }
      best = Math.max(best, n);
    }
  return best;
}

export function findStairCores(segs: readonly Seg[], fills: readonly (readonly Vec2[])[], walls: readonly Band[]): Band[] {
  if ((globalThis as { __NO_STAIR_CORE_WALL?: boolean }).__NO_STAIR_CORE_WALL) return [];
  const rects = fills.map((p) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)), n: p.length }));
  const out: Band[] = [];
  for (const v of [0, 1] as const) {
    // v = 1: 縦の壁。t = 壁に沿った位置、o = 直交方向の位置
    const bands = rects.map((r) => (v ? { t0: r.y0, t1: r.y1, o0: r.x0, o1: r.x1 } : { t0: r.x0, t1: r.x1, o0: r.y0, o1: r.y1 })).filter((b) => b.o1 - b.o0 >= 60 && b.o1 - b.o0 <= 260);
    for (const b0 of bands) {
      if (b0.t1 - b0.t0 < Math.max(450, (b0.o1 - b0.o0) * 3)) continue;
      const b = { ...b0 };
      // 同じ帯の上で触れ合う塗り（柱の印・切れ目）をつなぐ
      for (let grew = true; grew; ) {
        grew = false;
        for (const q of bands) {
          if (Math.abs(q.o0 - b.o0) > 15 || Math.abs(q.o1 - b.o1) > 15 || q.t0 > b.t1 + 15 || q.t1 < b.t0 - 15 || (q.t0 >= b.t0 && q.t1 <= b.t1)) continue;
          b.t0 = Math.min(b.t0, q.t0);
          b.t1 = Math.max(b.t1, q.t1);
          grew = true;
        }
      }
      if (b.t1 - b.t0 > 3200) continue;
      const o = (b.o0 + b.o1) / 2;
      const at = (t: number): Vec2 => (v ? { x: o, y: t } : { x: t, y: o });
      const core: Band = { a: at(b.t0), b: at(b.t1), d: Math.round(b.o1 - b.o0) };
      const mid = at((b.t0 + b.t1) / 2);
      if (walls.some((w) => near(mid, w, 40)) || out.some((w) => near(mid, w, 40))) continue;
      const side: [number[], number[]] = [[], []];
      for (const s of segs) {
        if (s.source !== 'stroke' || s.dashed) continue;
        const [sa, sb, ta, tb] = v ? [s.a.x, s.b.x, s.a.y, s.b.y] : [s.a.y, s.b.y, s.a.x, s.b.x];
        if (Math.abs(ta - tb) > 6 || ta < b.t0 - 30 || ta > b.t1 + 30) continue;
        const lo = Math.min(sa, sb);
        const hi = Math.max(sa, sb);
        // 段の線は、側板の幅（〜20cm）を残して塗りの面まで来る
        if (hi - lo > 1300) continue;
        const len = (x: number, y: number) => Math.min(hi, y) - Math.max(lo, x);
        if (lo > b.o0 - 30 && lo < b.o1 + 200 && len(b.o1, hi) > 450) side[1].push(ta);
        if (hi < b.o1 + 30 && hi > b.o0 - 200 && len(lo, b.o0) > 450) side[0].push(ta);
      }
      const [n0, n1] = side.map(ladder);
      if (Math.max(n0, n1) < 3 || Math.min(n0, n1) < 2) continue;
      out.push(core);
    }
  }
  return out;
}
