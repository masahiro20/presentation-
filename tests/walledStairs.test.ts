// 地下のある家の 1 階: 上へ昇るかね折れ階段と、地下へ降りる折り返し階段が、壁 1 枚をはさんで並ぶ図（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { cornerFlight, detectStairs, splitWalledStairs } from '../src/parser/stairs';
import { joinCornerStairs } from '../src/parser/assemble';
import type { Seg } from '../src/parser/walls';
import type { Floor, Stair } from '../src/core/types';

const line = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 10, dashed: false, source: 'stroke' }) as Seg;
/** 北から南へ 4 段 → 角の升 → 東へ 5 段（切断線まで）。その南に壁をはさんで、東西に進む 2 列の階段 */
const upper = (): Seg[] => {
  const s: Seg[] = [];
  for (let i = 0; i < 5; i++) s.push(line(1000, 1000 + 230 * i, 1800, 1000 + 230 * i));
  for (let i = 0; i < 5; i++) s.push(line(1810 + 230 * i, 2000, 1810 + 230 * i, 2800));
  return s;
};
const lower = (): Seg[] => {
  const s: Seg[] = [];
  for (let i = 0; i < 8; i++) for (const y of [2910, 3820]) s.push(line(1400 + 230 * i, y, 1400 + 230 * i, y + 800));
  return s;
};
const page = { minX: 0, minY: 0, maxX: 9000, maxY: 9000 };
const wallY = (y0: number, y1: number, x0 = 0, x1 = 9000) => (p: { x: number; y: number }) => p.y > y0 && p.y < y1 && p.x > x0 && p.x < x1;
const flags = globalThis as { __NO_WALLED_STAIRS?: boolean; __NO_CORNER_FLIGHT?: boolean };
afterEach(() => {
  delete flags.__NO_WALLED_STAIRS;
  delete flags.__NO_CORNER_FLIGHT;
});

describe('壁 1 枚をはさんで並ぶ別々の階段', () => {
  it('範囲の端から端まで壁が通っていれば、壁の両側を別の階段にする', () => {
    const segs = [...upper(), ...lower()];
    const c = detectStairs(segs, page);
    expect(c).toHaveLength(1);
    const out = splitWalledStairs(c, segs, wallY(2820, 2900));
    expect(out).toHaveLength(2);
    expect(out.every((q) => q.maxY < 2850 || q.minY > 2850)).toBe(true);
    flags.__NO_WALLED_STAIRS = true;
    expect(splitWalledStairs(c, segs, wallY(2820, 2900))).toHaveLength(1);
  });
  it('壁が途中までしか無い（折り返しの中壁・手すり壁）ときは分けない', () => {
    const segs = [...upper(), ...lower()];
    const c = detectStairs(segs, page);
    expect(splitWalledStairs(c, segs, wallY(2820, 2900, 0, 2200))).toHaveLength(1);
    expect(splitWalledStairs(c, segs, () => false)).toHaveLength(1);
  });
  it('往復の 2 列だけの折り返し階段は、間に壁が通っていても 1 つの階段のまま', () => {
    const segs = lower();
    const c = detectStairs(segs, page);
    expect(c).toHaveLength(1);
    expect(splitWalledStairs(c, segs, wallY(3710, 3820))).toHaveLength(1);
  });
});

describe('かね折れの 2 列（直角に向き合う段の線の並び）', () => {
  it('文字のある列の端が昇り口、もう 1 列のほうへ曲がる', () => {
    const c = detectStairs(upper(), page)[0];
    expect(c.runs).toHaveLength(2);
    // 北の端の UP: 南へ歩いて東へ曲がる = 左
    expect(cornerFlight(c.runs!, { x: 1500, y: 800 })).toMatchObject({ entry: 'n', turn: 'left', flightWidth: 800 });
    // 東の端の UP: 西へ歩いて北へ曲がる = 右
    expect(cornerFlight(c.runs!, { x: 3000, y: 2400 })).toMatchObject({ entry: 'e', turn: 'right' });
    flags.__NO_CORNER_FLIGHT = true;
    expect(cornerFlight(c.runs!, { x: 1500, y: 800 })).toBeNull();
  });
  it('T 字・離れた列・3 列はかね折れにしない', () => {
    const c = detectStairs(upper(), page)[0];
    const [a, b] = c.runs!;
    expect(cornerFlight([a], { x: 1500, y: 800 })).toBeNull();
    expect(cornerFlight([a, b, b], { x: 1500, y: 800 })).toBeNull();
    const shift = { ...b, minX: b.minX + 1500, maxX: b.maxX + 1500 };
    expect(cornerFlight([a, shift], { x: 1500, y: 800 })).toBeNull();
    const t = { ...b, minX: b.minX - 1300, maxX: b.maxX - 1300 };
    expect(cornerFlight([a, t], { x: 1500, y: 800 })).toBeNull();
  });
});

describe('下の階でかね折れと読めた階段と、上の階の先の列', () => {
  const floor = (level: number, stairs: Stair[]): Floor => ({ level, walls: [], openings: [], rooms: [], stairs, outline: [[{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }, { x: 0, y: 9000 }]] }) as unknown as Floor;
  it('上の階の列の先まで範囲を伸ばし、両方の階を同じかね折れにする', () => {
    const lo: Stair = { id: 'a', minX: 1000, minY: 1000, maxX: 2700, maxY: 2800, kind: 'l', turn: 'left', entry: 'n', goesUp: true, flightWidth: 800 } as Stair;
    const up: Stair = { id: 'b', minX: 1850, minY: 2000, maxX: 4000, maxY: 2800, kind: 'straight', entry: 'e', goesUp: false } as Stair;
    joinCornerStairs([floor(1, [lo]), floor(2, [up])]);
    expect(lo).toMatchObject({ kind: 'l', minX: 1000, minY: 1000, maxX: 4000, maxY: 2800, entry: 'n', turn: 'left' });
    expect(up).toMatchObject({ kind: 'l', minX: 1000, minY: 1000, maxX: 4000, maxY: 2800, entry: 'e', turn: 'right' });
  });
  it('曲がった先と逆へ出る列・ずれた列は合わせない', () => {
    const mk = (o: Partial<Stair>) => ({ id: 'b', minX: 1850, minY: 2000, maxX: 4000, maxY: 2800, kind: 'straight', entry: 'e', goesUp: false, ...o }) as Stair;
    for (const o of [{ entry: 'w' as const }, { minY: 3200, maxY: 4000 }]) {
      const lo: Stair = { id: 'a', minX: 1000, minY: 1000, maxX: 2700, maxY: 2800, kind: 'l', turn: 'left', entry: 'n', goesUp: true, flightWidth: 800 } as Stair;
      const up = mk(o);
      joinCornerStairs([floor(1, [lo]), floor(2, [up])]);
      expect(up.kind).toBe('straight');
      expect(lo.maxX).toBe(2700);
    }
  });
});
