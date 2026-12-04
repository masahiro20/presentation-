import { describe, expect, it } from 'vitest';
import { pinGroundEllipH, studyEarthFrame } from '../src/sunstudy/earth';

describe('日照だけの実写 3D: 地面の楕円体高', () => {
  it('周辺の PLATEAU の建物のジオイド高（足元の楕円体高 − 標高）の中央値 + ピンの標高', () => {
    const r = pinGroundEllipH(3.2, [
      { baseEllipH: 43.4, zmin: 3.0 },
      { baseEllipH: 43.6, zmin: 3.2 },
      { baseEllipH: 44.0, zmin: 3.5 },
      undefined,
      { baseEllipH: 120, zmin: 3 }, // 外れ値（ジオイド 117 m）は使わない
    ]);
    expect(r.ellipH).toBeCloseTo(3.2 + 40.4, 5);
    expect(r.guess).toBeCloseTo(r.ellipH!, 5);
  });
  it('建物の情報が無ければ目安（標高 + 37 m）だけで、決めつけない', () => {
    const r = pinGroundEllipH(12, []);
    expect(r.ellipH).toBeUndefined();
    expect(r.guess).toBe(49);
  });
  it('ワールドの向き: 東 = +x、北 = -z、原点 = ピン', () => {
    const f = studyEarthFrame(35, 137);
    expect(f.east.toArray()).toEqual([1, 0, 0]);
    expect(f.north.toArray()).toEqual([0, 0, -1]);
    expect(f.origin.length()).toBe(0);
  });
});
