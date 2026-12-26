// 読み取りの 15 巡目（チケット 68: つながって読まれる部屋・帖数に合わない広さ）の決まり。作り物の形だけ
import { afterEach, describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/types';
import { openShortRooms, type LabeledRoom, type ShortGap } from '../src/parser/areaFit';
import { splitRegionByAreas, type AreaAnchor } from '../src/parser/areaSplit';
import { FREE, Grid, WALL } from '../src/parser/raster';
import type { WallEnd } from '../src/parser/tatamiSplit';

const G = globalThis as Record<string, unknown>;
afterEach(() => { delete G.__NO_AREA_SPLIT; delete G.__NO_SHORT_ROOM; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const RES = 20;
/** 全部が壁の升目に、床の長方形（mm）をあける */
const gridOf = (...floors: [number, number, number, number][]): Grid => {
  const g = new Grid(500, 400, RES, 0, 0);
  g.data.fill(WALL);
  for (const [x0, y0, x1, y1] of floors) for (let y = y0 / RES; y < y1 / RES; y++) for (let x = x0 / RES; x < x1 / RES; x++) g.data[y * g.w + x] = FREE;
  return g;
};
const line = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1), source: 'stroke' });
const anchor = (name: string, m2: number, ...pts: Vec2[]): AreaAnchor => ({ name, m2, pts });

describe('つながった部屋を、書かれた広さに合う線で分ける', () => {
  // LDK（5m × 4m = 20㎡）と畳コーナー（2m × 4m = 8㎡）が、床の線 1 本だけでひと続き（28㎡）
  const plan = (segs: ReturnType<typeof line>[], ldk = 20, stairMark = false, others = [{ name: '畳コーナー', p: P(7000, 3000) }]) => {
    const g = gridOf([1000, 1000, 8000, 5000]);
    return splitRegionByAreas(g, g.labelComponents().labels, 1, 28, [anchor('LDK', ldk, P(3000, 3000))], others, [], segs, [], stairMark);
  };
  const edge = line(6000, 1000, 6000, 5000);

  it('端から端まで描かれた線で切ると広さが合い、別の室名が向こう側に残るなら分ける', () => {
    const sp = plan([edge])!;
    expect(sp.anchor.name).toBe('LDK');
    expect(sp.keptM2).toBeCloseTo(20, 0);
    expect(sp.parts).toHaveLength(1);
    // 分けた側は、線の右だけ
    expect(Math.min(...sp.parts[0].map((i) => (i % 500) * RES))).toBeGreaterThanOrEqual(6000);
    G.__NO_AREA_SPLIT = true;
    expect(plan([edge])).toBeNull();
  });
  it('線が描かれていなければ、広さが違っていても分けない', () => {
    expect(plan([])).toBeNull();
  });
  it('線はあっても、書かれた広さに合わなければ分けない', () => {
    expect(plan([edge], 23)).toBeNull();
  });
  it('壁の向こうの部屋まで続く線（通り芯・寸法の線）では分けない', () => {
    const g = gridOf([1000, 1000, 8000, 5000], [1000, 5120, 8000, 7000]);
    const run = (s: ReturnType<typeof line>) => splitRegionByAreas(g, g.labelComponents().labels, 1, 28, [anchor('LDK', 20, P(3000, 3000))], [{ name: '畳コーナー', p: P(7000, 3000) }], [], [s]);
    expect(run(edge)).not.toBeNull();
    expect(run(line(6000, 1000, 6000, 6500))).toBeNull();
  });
  it('細かい同じ間隔で並ぶ線（床板・ハッチ）では分けない', () => {
    expect(plan([5700, 5800, 5900, 6000, 6100, 6200, 6300].map((x) => line(x, 1000, x, 5000)))).toBeNull();
  });
  it('「階段」の字があって段が読めていないとき、階段 1 つ分だけ広い区画は、階段かもしれないので触らない', () => {
    const far = line(7000, 1000, 7000, 5000);
    const other = [{ name: '畳コーナー', p: P(7500, 3000) }];
    expect(plan([far], 24, false, other)).not.toBeNull();
    expect(plan([far], 24, true, other)).toBeNull();
  });
  it('通路の口: 線が無くても、1m 以下の壁の続きで広さが合えば分ける。書かれた広さと違えば分けない', () => {
    // 部屋（5m × 4m）の右の壁に、幅 80cm の通路（2.4m）が開く
    const g = gridOf([1000, 1000, 6000, 5000], [6000, 2000, 8400, 2800]);
    const ends: WallEnd[] = [{ p: P(6040, 2000), dir: P(0, 1), d: 100 }, { p: P(6040, 2800), dir: P(0, -1), d: 100 }];
    const run = (m2: number) => splitRegionByAreas(g, g.labelComponents().labels, 1, 21.9, [anchor('LDK', m2, P(3000, 3000))], [], ends, []);
    expect(run(20)!.parts[0].length * RES * RES / 1e6).toBeCloseTo(1.9, 0);
    expect(run(17)).toBeNull();
  });
});

describe('帖数よりずっと小さく読まれた部屋の、取られた床を戻す', () => {
  // LDK の字のある側（4m × 4m）と、台の縁の線で切れたキッチン側（2.4m × 4m）。その先は別の部屋
  const D = 120;
  const make = (ldk: number, next?: LabeledRoom) => {
    const g = gridOf([1000, 1000, 5000, 5000], [5000 + D, 1000, 7400, 5000]);
    const cells: number[] = [];
    for (let y = 1000 / RES; y < 5000 / RES; y++) for (let x = 5000 / RES; x < (5000 + D) / RES; x++) cells.push(y * g.w + x);
    const gap: ShortGap = { cells, sides: [P(4900, 3000), P(5220, 3000)] };
    const rooms: LabeledRoom[] = [{ name: 'LDK', p: P(3000, 3000), m2: ldk }, ...(next ? [next] : [])];
    const named = [P(3000, 3000), ...(next ? [next.p] : [])];
    const joined = (labels: Int32Array) => named.length - new Set(named.map((p) => { const [x, y] = g.cellOf(p); return labels[y * g.w + x]; })).size;
    return openShortRooms(g, rooms, [gap], D, () => {}, joined, () => false);
  };
  it('開口を外すと書かれた広さに合うなら外す', () => {
    expect(make(26)).toEqual([0]);
    G.__NO_SHORT_ROOM = true;
    expect(make(26)).toEqual([]);
  });
  it('2 割までの違い、外しても合わないときは、そのまま', () => {
    expect(make(19)).toEqual([]);
    expect(make(35)).toEqual([]);
  });
  it('外すと別の名前の部屋がつながるなら、そのまま', () => {
    expect(make(26, { name: '洋室', p: P(6500, 3000), m2: 9.8 })).toEqual([]);
  });
});
