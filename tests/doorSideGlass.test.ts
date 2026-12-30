/** 戸とガラスを 1 つの白抜きで続けて描いた所（doorSideGlass）。図形はすべて作り物 */
import { afterEach, describe, expect, it } from 'vitest';
import { detectWalls, type Arc, type Seg } from '../src/parser/walls';
import type { Vec2 } from '../src/core/types';

const G = globalThis as { __READ?: Record<string, boolean> };
afterEach(() => { delete G.__READ; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const H = 65;
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const fill = (poly: Vec2[]): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color: '#808080' }));
const line = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.3, dashed: false, source: 'stroke' });
/** 下の壁（y=5,460）の 2,000〜4,600 が 1 つの白抜き。左 780 が開き戸、残りはガラス（glass のとき壁の芯に線） */
function read(glass: boolean) {
  const k = 0.5523 * 780;
  const arc: Arc = { p0: P(2000, 5460 - 780), p1: P(2000 + k, 5460 - 780), p2: P(2780, 5460 - k), p3: P(2780, 5460) };
  const segs = [
    ...[rect(-H, -H, 7280 + H, H), rect(-H, 5460 - H, 7280 + H, 5460 + H), rect(-H, -H, H, 5460 + H), rect(7280 - H, -H, 7280 + H, 5460 + H)].flatMap(fill),
    line(2000, 5460, 2000, 5460 - 780),
    line(2780, 5460 - H, 2780, 5460 + H),
    ...(glass ? [line(2800, 5460, 3680, 5460), line(3700, 5460, 4600, 5460)] : []),
  ];
  return detectWalls(segs, [arc], {}, [rect(2000, 5460 - H, 4600, 5460 + H)]).openings.map((o) => ({ kind: o.kind, w: Math.round(o.t1 - o.t0) }));
}

describe('doorSideGlass: 戸の横のガラスを壁にしない', () => {
  it('壁の芯を通るガラスの線があれば、戸を除いた残りを窓にする', () => {
    G.__READ = { doorSideGlass: false };
    expect(read(true).filter((o) => o.kind === 'window')).toHaveLength(0);
    delete G.__READ; // 既定は入
    const on = read(true);
    expect(on.some((o) => o.kind === 'door')).toBe(true);
    const win = on.filter((o) => o.kind === 'window').reduce((n, o) => n + o.w, 0);
    expect(win).toBeGreaterThan(1600);
    expect(win).toBeLessThan(1900);
  });
  it('ガラスの線が無ければ、窓を足さない', () => {
    G.__READ = { doorSideGlass: false };
    const off = read(false);
    delete G.__READ;
    expect(read(false)).toEqual(off);
  });
});
