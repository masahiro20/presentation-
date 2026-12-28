// 斜めの壁の角: 図面ではとがった留め。丸柱で埋めず、2 本の外の面が 1 点で合う形にする
import { afterEach, describe, expect, it } from 'vitest';
import { closeSlantCorners, miterKite, slantCorners, slantJointClosed } from '../src/core/slantCorners';
import type { Opening, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { delete G.__NO_SLANT_CORNERS; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const W = (id: string, a: Vec2, b: Vec2, thickness = 160): Wall => ({ id, a, b, thickness, exterior: true }) as Wall;
/** 点から壁芯までの距離 */
const dist = (p: Vec2, w: Wall) => Math.abs((w.b.x - w.a.x) * (p.y - w.a.y) - (w.b.y - w.a.y) * (p.x - w.a.x)) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

describe('斜めの壁の角', () => {
  const base = W('A', P(0, 0), P(5000, 0));
  it('45° に折れる角は、両方の壁の外の面が 1 点で合う', () => {
    const d = Math.SQRT1_2;
    const walls = [base, W('B', P(5000 + 60 * d, 60 * d), P(8000, 3000))];
    const f = closeSlantCorners({ walls, openings: [{ id: 'o', wallId: 'B', kind: 'window', t0: 500, t1: 1500 }] as Opening[] });
    expect(f.walls[1].a.x).toBeCloseTo(5000, 3);
    expect(f.walls[1].a.y).toBeCloseTo(0, 3);
    // 窓は、動かした a 点の分だけ送る（図面の位置は変わらない）
    expect(f.openings[0].t0).toBeCloseTo(560, 3);
    const cs = slantCorners(f.walls);
    expect(cs).toHaveLength(1);
    const k = miterKite(cs[0])!;
    expect(dist(k.tip, f.walls[0])).toBeCloseTo(80, 3);
    expect(dist(k.tip, f.walls[1])).toBeCloseTo(80, 3);
    expect(k.tip.y).toBeLessThan(0); // 折れの外側
    expect(slantJointClosed(cs, f.walls, cs[0].p, 78)).toBe(true);
  });
  it('交点を行き過ぎた端は、交点まで縮める。外の面の側は壁の向きに合わせる', () => {
    const walls = [W('A', P(5080, 0), P(0, 0)), W('B', P(8000, 3000), P(5000, 0))];
    const f = closeSlantCorners({ walls, openings: [{ id: 'o', wallId: 'A', kind: 'window', t0: 500, t1: 1500 }] as Opening[] });
    expect(f.walls[0].a.x).toBeCloseTo(5000, 3);
    expect(f.openings[0].t0).toBeCloseTo(420, 3);
    const c = slantCorners(f.walls)[0];
    const k = miterKite(c)!;
    for (const [e, s, q] of [[c.e1, k.s1, k.f1], [c.e2, k.s2, k.f2]] as const) {
      const L = Math.hypot(e.w.b.x - e.w.a.x, e.w.b.y - e.w.a.y);
      const n = { x: -(e.w.b.y - e.w.a.y) / L, y: (e.w.b.x - e.w.a.x) / L };
      expect((q.x - k.p.x) * n.x + (q.y - k.p.y) * n.y).toBeCloseTo(80 * s, 3);
    }
  });
  it('直角の角・まっすぐな続き・通り抜ける壁への突き当たりは、角にしない', () => {
    expect(slantCorners([base, W('B', P(5000, 0), P(5000, 3000))])).toEqual([]);
    expect(slantCorners([base, W('B', P(5000, 0), P(9000, 100))])).toEqual([]);
    const t = [base, W('B', P(2500, 0), P(4500, 2000))];
    expect(slantCorners(t)).toEqual([]);
    expect(slantJointClosed([], t, P(2500, 0), 78)).toBe(true);
    expect(slantJointClosed([], [base], P(5000, 0), 78)).toBe(false); // 端の先は隠れていない
    // 2 本に分かれて続く壁の継ぎ目に突き当たるときも、角ではない
    expect(slantCorners([W('A', P(0, 0), P(2500, 0)), W('A2', P(2500, 0), P(5000, 0)), t[1]])).toEqual([]);
  });
  it('突き当たりの手前で止まっている斜めの壁は、相手の壁芯まで延ばす。届いていれば触らない', () => {
    const short = { walls: [base, W('B', P(2650, 150), P(4500, 2000))], openings: [] as Opening[] };
    expect(closeSlantCorners(short).walls[1].a.y).toBeCloseTo(0, 3);
    const ok = { walls: [base, W('B', P(2550, 50), P(4500, 2000))], openings: [] as Opening[] };
    expect(closeSlantCorners(ok)).toBe(ok);
  });
  it('23° より鋭い角・切り替えでは、元の丸柱のまま', () => {
    expect(slantCorners([base, W('B', P(5000, 0), P(2000, 1000))])).toEqual([]);
    G.__NO_SLANT_CORNERS = true;
    expect(slantCorners([base, W('B', P(5000, 0), P(8000, 3000))])).toEqual([]);
  });
});
