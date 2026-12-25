// 天井の高い部屋のある最上階: 外壁の上端（＝屋根の掛かる高さ）が、天井と間仕切りより上にある
import { describe, expect, it } from 'vitest';
import { wallCeilingMm, wallTopOf } from '../src/scene/building';
import type { BuildingModel, Floor, Room, Wall } from '../src/core/types';

const P = (x: number, y: number) => ({ x, y });
const room = (id: string, type: Room['type'], x0: number, x1: number, ceilingHeight?: number): Room => ({
  id, name: id, type, polygon: [P(x0, 0), P(x1, 0), P(x1, 6000), P(x0, 6000)], area: 24, labelPos: P((x0 + x1) / 2, 3000), ...(ceilingHeight ? { ceilingHeight } : {}),
} as Room);
const mid = { id: 'm', a: P(4000, 0), b: P(4000, 6000), thickness: 120, exterior: false } as Wall;
const model = (ch?: number, type: Room['type'] = 'void', height = 3500) => {
  const f = { level: 2, height, elevation: 3091, ceilingHeight: 2400, outline: [], rooms: [room('a', 'storage', 0, 4000, 2400), room('b', type, 4000, 8000, ch)], walls: [mid], openings: [], stairs: [] } as unknown as Floor;
  return { m: { floors: [f] } as unknown as BuildingModel, f };
};
const top = (x: ReturnType<typeof model>) => wallTopOf(x.m, x.f) - x.f.elevation;

describe('天井の高い部屋と外壁の上端', () => {
  it('天井高 3,200 の吹抜: 外壁は 3,350 まで上がり、間仕切りは屋根の下に納まる', () => {
    const x = model(3200);
    expect(top(x)).toBe(3350);
    expect(wallCeilingMm(x.f, mid)).toBeLessThan(top(x));
  });
  it('ふつうの天井高・階高を超える書き込み・屋外では、上げすぎない', () => {
    expect(top(model())).toBe(2750);
    expect(top(model(2550))).toBe(2750);
    expect(top(model(6000, 'void', 2900))).toBe(3050);
    expect(top(model(3200, 'balcony'))).toBe(2750);
  });
});
