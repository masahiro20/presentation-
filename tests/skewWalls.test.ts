// 斜めの壁の向きと位置: 向きを壁の線の角度に合わせ直す／格子へ寄せるときに向きを曲げない・途中で折らない
import { afterEach, describe, expect, it } from 'vitest';
import { snapFloorWalls } from '../src/parser/assemble';
import { chainEnds, skewChains, snapSkewLine } from '../src/parser/skewSnap';
import { detectWalls, refineSkewedGroups, type AngleGroup, type Seg } from '../src/parser/walls';
import type { Floor, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { for (const k of ['__NO_SKEW_REFINE', '__NO_SKEW_SNAP']) delete G[k]; });
const RAD = Math.PI / 180;
const P = (x: number, y: number): Vec2 => ({ x, y });
const deg = (a: Vec2, b: Vec2) => (((Math.atan2(b.y - a.y, b.x - a.x) / RAD) % 180) + 180) % 180;
/** 角度 th の線の上の点（s = 線に沿って、o = 直交） */
const at = (th: number, s: number, o: number) => P(s * Math.cos(th) - o * Math.sin(th), s * Math.sin(th) + o * Math.cos(th));
const line = (th: number, s0: number, s1: number, o: number, width = 0.36): Seg => ({ a: at(th, s0, o), b: at(th, s1, o), width, dashed: false, source: 'stroke' });
const band = (th: number, s0: number, s1: number, t = 106): Seg[] => {
  const q = [at(th, s0, -t / 2), at(th, s1, -t / 2), at(th, s1, t / 2), at(th, s0, t / 2)];
  return q.map((a, i) => ({ a, b: q[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#808080' }));
};
const group = (d: number): AngleGroup => ({ theta: d * RAD, u: P(Math.cos(d * RAD), Math.sin(d * RAD)), n: P(-Math.sin(d * RAD), Math.cos(d * RAD)) });

describe('斜めの壁の向き', () => {
  it('敷地の線に引っぱられた向きを、壁の塗りの輪郭の角度に合わせ直す', () => {
    const segs = [...band(80 * RAD, 0, 5600), ...Array.from({ length: 20 }, (_, i) => line(79.2 * RAD, i * 1300, i * 1300 + 1170, 9000))];
    const g = [group(79.47), group(0.2)];
    refineSkewedGroups(g, segs, (s) => s.source === 'fill');
    expect(g[0].theta / RAD).toBeCloseTo(80, 2);
    expect(g[0].u.x).toBeCloseTo(Math.cos(80 * RAD), 4);
    expect(g[1].theta / RAD).toBeCloseTo(0.2, 5); // 縦横の壁は触らない
    // 壁の色で見分けられなくても、長い線の角度を採る（一点鎖線の短い線の数に負けない）
    const h = [group(79.47)];
    refineSkewedGroups(h, segs, () => true);
    expect(h[0].theta / RAD).toBeCloseTo(80, 2);
    G.__NO_SKEW_REFINE = true;
    const k = [group(79.47)];
    refineSkewedGroups(k, segs, () => true);
    expect(k[0].theta / RAD).toBeCloseTo(79.47, 5);
  });
  it('端から端まで塗った斜めの壁は、1 本の壁のまま（途中が窓にならない）', () => {
    const ortho = (x: number) => [P(x, -4000), P(x + 5000, -4000), P(x + 5000, -3894), P(x, -3894)];
    const box = ortho(3000).map((a, i, q) => ({ a, b: q[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#808080' }));
    const segs = [...band(74 * RAD, 0, 6000), ...Array.from({ length: 12 }, (_, i) => line(74.7 * RAD, i * 1300, i * 1300 + 1170, 7000)), ...box];
    const r = detectWalls(segs, []);
    const gi = r.groups.findIndex((g) => Math.abs(g.theta / RAD - 74) < 1);
    expect(r.groups[gi].theta / RAD).toBeCloseTo(74, 1);
    expect(r.openings.filter((o) => o.g === gi)).toEqual([]);
    const ps = r.pieces.filter((p) => p.g === gi);
    expect(Math.max(...ps.map((p) => p.t1)) - Math.min(...ps.map((p) => p.t0))).toBeGreaterThan(5900);
  });
});

describe('斜めの壁を格子へ寄せる', () => {
  const none = { x: null, y: null };
  it('両端が同じだけ動くときはそのまま、片方だけ引かれるときは向きを保ってずらす', () => {
    const a = P(0, 0);
    const b = P(3000, 600);
    const same = snapSkewLine(a, b, { x: 50, y: null }, { x: 3050, y: null })!;
    expect(same.b).toEqual(P(3050, 600));
    const one = snapSkewLine(a, b, none, { x: null, y: 500 })!;
    expect(deg(one.a, one.b)).toBeCloseTo(deg(a, b), 5);
    expect(snapSkewLine(a, b, none, none)).toBeNull();
  });
  const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 130, exterior: false }) as Wall;
  it('途中で 3 本に分かれた 1 本の斜めの壁は、折れずに 1 本の線の上に残る', () => {
    const th = 11.3 * RAD;
    const q = [0, 2900, 3800, 4750].map((s) => P(s * Math.cos(th), 9142 + s * Math.sin(th)));
    const skew = q.slice(1).map((b, i) => wall(`S${i}`, q[i], b));
    expect(skewChains(skew)).toHaveLength(1);
    expect(chainEnds(skewChains(skew)[0]).a).toEqual(q[0]);
    const make = () => ({ level: 3, walls: [wall('V', P(q[1].x - 60, q[1].y), P(q[1].x - 60, 12000)), wall('W', P(-50, 3000), P(-50, 12000)), ...skew.map((w) => ({ ...w, a: { ...w.a }, b: { ...w.b } }))], openings: [], rooms: [], outline: [], stairs: [] }) as unknown as Floor;
    const angles = (f: Floor) => f.walls.filter((w) => w.id.startsWith('S')).map((w) => deg(w.a, w.b));
    const fit = { grid: 455, phaseX: 0, phaseY: 0 } as Parameters<typeof snapFloorWalls>[1];
    const f = make();
    snapFloorWalls(f, fit);
    for (const d of angles(f)) expect(Math.abs(d - 11.3)).toBeLessThan(0.7);
    expect(Math.max(...angles(f)) - Math.min(...angles(f))).toBeLessThan(0.05);
    G.__NO_SKEW_SNAP = true;
    const old = make();
    snapFloorWalls(old, fit);
    expect(Math.max(...angles(old)) - Math.min(...angles(old))).toBeGreaterThan(1);
  });
});
