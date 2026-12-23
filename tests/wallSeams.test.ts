// 外壁の面に、縦の黒い筋・小さな点を出さない（scene/building の壁の継ぎ目・scene/roof の袖壁の立ち上がり）。
// 形はどれも合成（図面の丸写しではない）
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { buildRoofs } from '../src/scene/roof';
import type { MeshBuilder } from '../src/scene/meshBuilder';
import { EXTERIOR_STYLES } from '../src/styles/presets';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const wall = (id: string, a: Vec2, b: Vec2, o: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 160, exterior: true, joinedA: true, joinedB: true, ...o });
const room = (id: string, polygon: Vec2[]): Room => ({ id, name: '洋室', type: 'bedroom', polygon, area: 10, labelPos: P(3640, 2730) });
const floor = (level: number, walls: Wall[], outline: Vec2[], openings: Opening[] = []): Floor => ({ level, elevation: level === 1 ? 500 : 3400, height: 2900, ceilingHeight: 2400, walls, openings, rooms: [room(`R${level}`, outline)], stairs: [], outline: [outline] });
const modelOf = (floors: Floor[]): BuildingModel => ({ floors, northAngleDeg: 0 }) as unknown as BuildingModel;

type T = { key: string; p: [number, number, number][] };
const trisOf = (mb: MeshBuilder): T[] => {
  const out: T[] = [];
  for (const [key, b] of (mb as unknown as { buckets: Map<string, { pos: number[] }> }).buckets)
    for (let i = 0; i < b.pos.length; i += 9) out.push({ key, p: [0, 3, 6].map((k) => [b.pos[i + k], b.pos[i + k + 1], b.pos[i + k + 2]]) as T['p'] });
  return out;
};
/** 北の外壁の外の面（z = −0.08）に乗る三角形で、点 (x, y) が覆われているか */
const covered = (ts: T[], x: number, y: number) =>
  ts.some(({ p }) => {
    if (p.some((q) => Math.abs(q[2] + 0.08) > 1e-4)) return false;
    const c = p.map((q, i) => {
      const r = p[(i + 1) % 3];
      return (r[0] - q[0]) * (y - q[1]) - (r[1] - q[1]) * (x - q[0]);
    });
    return c.every((v) => v >= -1e-9) || c.every((v) => v <= 1e-9);
  });

const g = globalThis as { __NO_WALL_SEAMS?: boolean; __NO_SLEEVE_ROOT?: boolean; __NO_SOFFIT_INSET?: boolean; __NO_TILT_RISE?: boolean; __NO_OVERHANG_SKIRT?: boolean; __NO_INNER_END_TRIM?: boolean; __NO_BASE_OVER_BASEMENT?: boolean };
afterEach(() => {
  delete g.__NO_WALL_SEAMS;
  delete g.__NO_SLEEVE_ROOT;
  delete g.__NO_SOFFIT_INSET;
  delete g.__NO_TILT_RISE;
  delete g.__NO_OVERHANG_SKIRT;
  delete g.__NO_INNER_END_TRIM;
  delete g.__NO_BASE_OVER_BASEMENT;
});

const box: Vec2[] = [P(0, 0), P(7280, 0), P(7280, 5460), P(0, 5460)];
const boxWalls = (lv: number) => [wall(`N${lv}`, P(-80, 0), P(7360, 0), { outsideSign: -1 }), wall(`E${lv}`, P(7280, -80), P(7280, 5540), { outsideSign: -1 }), wall(`S${lv}`, P(7360, 5460), P(-80, 5460), { outsideSign: -1 }), wall(`W${lv}`, P(0, 5540), P(0, -80), { outsideSign: -1 })];
const win = (lv: number, t0: number): Opening => ({ id: `O${lv}`, wallId: `N${lv}`, kind: 'window', t0, t1: t0 + 1690, sill: 900, height: 1100 });

describe('窓の脇の壁の継ぎ目', () => {
  const build = () => trisOf(buildBuilding(modelOf([floor(1, boxWalls(1), box, [win(1, 1000)]), floor(2, boxWalls(2), box, [win(2, 2000)])]), { exterior: EXTERIOR_STYLES[0] }).mb);
  /** 2 階の窓の右の縁（x = −0.08 + 3.69）で、壁の厚みの中に立つ小口（窓の枠は除く）の高さの範囲 */
  const jambRange = (ts: T[]) => {
    const x = -0.08 + 3.69;
    const ys = ts.filter((t) => t.key.startsWith('int.') && t.p.every((q) => Math.abs(q[0] - x) < 1e-6 && q[2] >= -0.0801 && q[2] <= 0.0801 && q[1] > 3.35)).flatMap((t) => t.p.map((q) => q[1]));
    return [Math.min(...ys), Math.max(...ys)];
  };

  it('小口は窓の高さにだけ張る（腰壁・垂れ壁の奥に、見えない小口を埋めない）', () => {
    const [lo, hi] = jambRange(build());
    expect(lo).toBeCloseTo(4.3, 3);
    expect(hi).toBeCloseTo(5.8, 3); // 窓の上端は、仕様で天井の高さにそろう
    g.__NO_WALL_SEAMS = true;
    const [lo0, hi0] = jambRange(build());
    expect(lo0).toBeCloseTo(3.4, 3);
    expect(hi0).toBeGreaterThan(6);
  });

  it('腰壁・垂れ壁は両脇の壁へ、上の階の壁は下の階の壁へ、面を重ねる', () => {
    const faces = (ts: T[]) => ts.filter((t) => t.key === 'ext.wall' && t.p.every((q) => Math.abs(q[2] + 0.08) < 1e-6));
    // 腰壁の面の右の端は、窓の縁 x = 3.61 より先
    const sillEnd = (ts: T[]) => Math.max(...faces(ts).filter((t) => Math.max(...t.p.map((q) => q[1])) < 4.31 && Math.min(...t.p.map((q) => q[1])) > 3.3 && Math.max(...t.p.map((q) => q[0])) < 5).flatMap((t) => t.p.map((q) => q[0])));
    const upperFoot = (ts: T[]) => Math.min(...faces(ts).filter((t) => Math.max(...t.p.map((q) => q[1])) > 3.5 && Math.min(...t.p.map((q) => q[1])) > 3).flatMap((t) => t.p.map((q) => q[1])));
    const now = build();
    expect(sillEnd(now)).toBeCloseTo(3.6115, 4);
    expect(upperFoot(now)).toBeCloseTo(3.3985, 4);
    g.__NO_WALL_SEAMS = true;
    const old = build();
    expect(sillEnd(old)).toBeCloseTo(3.61, 4);
    expect(upperFoot(old)).toBeCloseTo(3.4, 4);
  });
});

describe('袖壁の付け根の、軒下の立ち上がり', () => {
  it('斜めの壁の角の先へ伸びる袖壁と、外壁との間にすき間が残らない', () => {
    // 北西の角を斜めに落とし、北の壁だけが角の先へ 455mm 伸びる
    const o: Vec2[] = [P(1941, 0), P(7280, 0), P(7280, 5460), P(121, 5460), P(121, 1861)];
    const walls = [wall('N', P(1486, 0), P(7360, 0), { outsideSign: -1, joinedA: false }), wall('E', P(7280, -80), P(7280, 5540), { outsideSign: -1 }), wall('S', P(7360, 5460), P(41, 5460), { outsideSign: -1 }), wall('W', P(121, 5540), P(121, 1820), { outsideSign: -1 }), wall('D', P(121, 1861), P(1941, 0), { outsideSign: -1 })];
    const m = modelOf([floor(1, walls, o)]);
    const top = Math.max(...buildBuilding(m, { exterior: EXTERIOR_STYLES[0] }).meta.wallTop);
    const holes = () => {
      const ts = trisOf(buildRoofs(m, EXTERIOR_STYLES[0]).mb);
      const out: number[] = [];
      for (let x = 1500; x <= 7000; x += 5) if (!covered(ts, x / 1000, top + 0.03)) out.push(x);
      return out;
    };
    expect(holes()).toEqual([]);
    g.__NO_SLEEVE_ROOT = true;
    expect(holes().length).toBeGreaterThan(5);
  });
});

describe('屋根の下面の縁', () => {
  it('小口の面の途中に、下面の縁が重ならない（3mm 内へ引く）', () => {
    const m = modelOf([floor(1, boxWalls(1), box)]);
    const west = () => {
      const ts = trisOf(buildRoofs(m, EXTERIOR_STYLES[0]).mb);
      const min = (key: RegExp) => Math.min(...ts.filter((t) => key.test(t.key)).flatMap((t) => t.p.map((q) => q[0])));
      return min(/^ext\.soffit/) - min(/^ext\.fascia/);
    };
    expect(west()).toBeCloseTo(0.003, 4);
    g.__NO_SOFFIT_INSET = true;
    expect(west()).toBeCloseTo(0, 4);
  });
});

describe('張り出しの下の際', () => {
  it('下の階の無い所の外壁だけを、床の小口の下まで下ろす', () => {
    // 1 階は東の 4550 だけ、2 階は全体（西の 2730 が張り出し）
    const o1: Vec2[] = [P(2730, 0), P(7280, 0), P(7280, 5460), P(2730, 5460)];
    const w1 = [wall('N1', P(2650, 0), P(7360, 0), { outsideSign: -1 }), wall('E1', P(7280, -80), P(7280, 5540), { outsideSign: -1 }), wall('S1', P(7360, 5460), P(2650, 5460), { outsideSign: -1 }), wall('W1', P(2730, 5540), P(2730, -80), { outsideSign: -1 })];
    const m = modelOf([floor(1, w1, o1), floor(2, boxWalls(2), box)]);
    const at = (x: number) => covered(trisOf(buildBuilding(m, { exterior: EXTERIOR_STYLES[0] }).mb).filter((t) => t.key === 'ext.wall'), x, 3.25);
    expect(at(1)).toBe(true);
    expect(at(-0.07)).toBe(true);
    g.__NO_OVERHANG_SKIRT = true;
    expect(at(1)).toBe(false);
    expect(at(5)).toBe(true); // 1 階の壁
  });

  it('地下のある家の 1 階の足元（基礎の帯）には足さない', () => {
    const small: Vec2[] = [P(2730, 0), P(7280, 0), P(7280, 5460), P(2730, 5460)];
    const m = modelOf([{ ...floor(1, boxWalls(9), small), level: 0, elevation: -2400 }, floor(1, boxWalls(1), box)]);
    const count = () => trisOf(buildBuilding(m, { exterior: EXTERIOR_STYLES[0] }).mb).filter((t) => t.key === 'ext.wall').length;
    const now = count();
    g.__NO_OVERHANG_SKIRT = true;
    expect(now).toBe(count());
  });
});

describe('斜めに建つ L 字の家の、軒下の立ち上がり', () => {
  it('外形の壁の面にそろい、途切れも、面から飛び出す箱の角も無い', () => {
    const th = (16 * Math.PI) / 180;
    const rot = (x: number, y: number) => P(x * Math.cos(th) - y * Math.sin(th), x * Math.sin(th) + y * Math.cos(th));
    const o = [rot(0, 0), rot(12000, 0), rot(12000, 4000), rot(5000, 4000), rot(5000, 10000), rot(0, 10000)];
    const m = modelOf([floor(1, o.map((p, i) => wall(`W${i}`, p, o[(i + 1) % o.length])), o)]);
    /** 建物の向きに戻した、外壁の仕上げの三角形（m） */
    const local = () => trisOf(buildRoofs(m, EXTERIOR_STYLES[0]).mb).filter((t) => t.key === 'ext.wall').map((t) => ({ key: t.key, p: t.p.map(([x, y, z]) => [x * Math.cos(th) + z * Math.sin(th), y, -x * Math.sin(th) + z * Math.cos(th)]) as T['p'] }));
    const top = Math.max(...buildBuilding(m, { exterior: EXTERIOR_STYLES[0] }).meta.wallTop);
    const holes = (ts: T[]) => Array.from({ length: 237 }, (_, k) => 0.1 + k * 0.05).filter((x) => !covered(ts, x, top + 0.02)).length;
    const proud = (ts: T[]) => Math.min(...ts.flatMap((t) => t.p.map((q) => q[2])));
    const now = local();
    expect(holes(now)).toBe(0);
    expect(proud(now)).toBeCloseTo(-0.08, 3);
    g.__NO_TILT_RISE = true;
    expect(proud(local())).toBeLessThan(-0.1);
  });
});

describe('外壁の角', () => {
  it('室内の仕上げの面は、隣の外壁の外の面まで届かない（角に点が出ない）', () => {
    const inner = () => {
      const xs = trisOf(buildBuilding(modelOf([floor(1, boxWalls(1), box), floor(2, boxWalls(2), box)]), { exterior: EXTERIOR_STYLES[0] }).mb)
        .filter((t) => t.key.startsWith('int.wall') && t.p.every((q) => Math.abs(q[2] - 0.08) < 1e-6))
        .flatMap((t) => t.p.map((q) => q[0]));
      return [Math.min(...xs), Math.max(...xs)];
    };
    const [a, b] = inner();
    expect(a).toBeCloseTo(-0.06, 4);
    expect(b).toBeCloseTo(7.34, 4);
    g.__NO_INNER_END_TRIM = true;
    expect(inner()[0]).toBeCloseTo(-0.08, 4);
  });
});

describe('地下の壁の上に乗る 1 階の壁・基礎', () => {
  /** 2 つの素材が、東の庭の壁の外の面で重なっているか */
  const area = (keyA: string, keyB: string) => {
    // 地下は、庭の囲い（1 階の外形の外・両側とも屋外の外壁）の下まで広がる
    const wide = [P(0, 0), P(9280, 0), P(9280, 5460), P(0, 5460)];
    const under = [wall('BN', P(-80, 0), P(9360, 0), { outsideSign: -1 }), wall('BE', P(9280, -80), P(9280, 5540), { outsideSign: -1 }), wall('BS', P(9360, 5460), P(-80, 5460), { outsideSign: -1 }), wall('BW', P(0, 5540), P(0, -80), { outsideSign: -1 })];
    const yard = [wall('Y1', P(9280, -80), P(9280, 5540), { outsideSign: -1 }), wall('Y2', P(7360, 0), P(9360, 0), { outsideSign: -1 })];
    const m = modelOf([{ ...floor(0, under, wide), elevation: -2400 }, floor(1, [...boxWalls(1), ...yard], box)]);
    const ts = trisOf(buildBuilding(m, { exterior: EXTERIOR_STYLES[0] }).mb);
    // 東の庭の壁の外の面（x = 9.36）で、地面の際（y = 0.1）の高さを覆う面
    const at = (key: string, x: number) => ts.some((t) => t.key === key && t.p.every((q) => Math.abs(q[0] - x) < 1e-3) && Math.min(...t.p.map((q) => q[1])) < 0.1 && Math.max(...t.p.map((q) => q[1])) > 0.1 && Math.max(...t.p.map((q) => q[2])) > 3);
    return at(keyA, 9.36) && at(keyB, 9.36);
  };
  it('庭の壁は地下の壁の天端で止め、地下のコンクリートと同じ面で重ねない', () => {
    expect(area('ext.basement', 'ext.basement')).toBe(true);
    expect(area('ext.basement', 'ext.wall')).toBe(false);
    g.__NO_BASE_OVER_BASEMENT = true;
    expect(area('ext.basement', 'ext.wall')).toBe(true);
  });
  it('地下の壁の上には、1 階の基礎の帯を作らない。地下の無い所には作る', () => {
    const band = (basement: boolean) => {
      const fl0 = { ...floor(0, boxWalls(0), box), elevation: -2400 };
      return trisOf(buildBuilding(modelOf([...(basement ? [fl0] : []), floor(1, boxWalls(1), box)]), { exterior: EXTERIOR_STYLES[0] }).mb).filter((t) => t.key === 'ext.foundation').length;
    };
    expect(band(true)).toBe(0);
    expect(band(false)).toBeGreaterThan(0);
    g.__NO_BASE_OVER_BASEMENT = true;
    expect(band(true)).toBeGreaterThan(0);
  });
});
