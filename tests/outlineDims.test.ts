// 起こした平面図の四周の寸法は、外形（外壁の通り芯）から作る。
// 以前は壁の端（角を埋めるために壁厚の半分だけ伸ばした端・外形の外へ出る袖壁・伸びた柱の印）まで測っていて、
// 全幅 15,015 の家が 15,550 と出ていた
import { afterEach, describe, expect, it } from 'vitest';
import { outlineDimTicks, planDimTicks } from '../src/core/dims';
import { floorPlanSvg } from '../src/drawings/plan';
import type { BuildingModel, Floor, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];

const g = globalThis as { __NO_OUTLINE_DIMS?: boolean };
afterEach(() => {
  delete g.__NO_OUTLINE_DIMS;
});

describe('外形から四周の寸法の刻みを作る', () => {
  it('四角い家: 両端だけ', () => {
    const o = [rect(0, 0, 9100, 5460)];
    expect(outlineDimTicks(o, 'top')).toEqual([0, 9100]);
    expect(outlineDimTicks(o, 'bottom')).toEqual([0, 9100]);
    expect(outlineDimTicks(o, 'left')).toEqual([0, 5460]);
    expect(outlineDimTicks(o, 'right')).toEqual([0, 5460]);
  });

  it('L 字の家: 段のある側は段の位置を刻み、まっすぐな側は両端だけ', () => {
    // 右上が欠けた L 字（上の辺は x = 5,460 で 1,820 下がる）
    const o = [[P(0, 0), P(5460, 0), P(5460, 1820), P(9100, 1820), P(9100, 5460), P(0, 5460)]];
    expect(outlineDimTicks(o, 'top')).toEqual([0, 5460, 9100]);
    expect(outlineDimTicks(o, 'bottom')).toEqual([0, 9100]);
    expect(outlineDimTicks(o, 'right')).toEqual([0, 1820, 5460]);
    expect(outlineDimTicks(o, 'left')).toEqual([0, 5460]);
  });

  it('反対側の凹凸・手前の壁に隠れる入隅は拾わない', () => {
    // 下の辺に、幅 1,820 の出っ張り（x = 2,730〜4,550）
    const o = [[P(0, 0), P(9100, 0), P(9100, 5460), P(4550, 5460), P(4550, 6370), P(2730, 6370), P(2730, 5460), P(0, 5460)]];
    expect(outlineDimTicks(o, 'top')).toEqual([0, 9100]);
    expect(outlineDimTicks(o, 'bottom')).toEqual([0, 2730, 4550, 9100]);
    // 左右から見ると、出っ張りの付け根（y = 5,460）で段になる
    expect(outlineDimTicks(o, 'left')).toEqual([0, 5460, 6370]);
  });

  it('斜めの壁: 折れる所を刻む', () => {
    const o = [[P(0, 0), P(7280, 0), P(9100, 1820), P(9100, 5460), P(0, 5460)]];
    expect(outlineDimTicks(o, 'top')).toEqual([0, 7280, 9100]);
  });

  it('近すぎる刻み（15cm 以内の小さな段）はまとめ、両端は残す', () => {
    const o = [[P(0, 0), P(100, 0), P(100, -60), P(9000, -60), P(9000, 0), P(9100, 0), P(9100, 5460), P(0, 5460)]];
    expect(outlineDimTicks(o, 'top')).toEqual([0, 9100]);
  });

  it('外形が無ければ空', () => {
    expect(outlineDimTicks([], 'top')).toEqual([]);
  });
});

const wall = (id: string, a: Vec2, b: Vec2, exterior = true, extra: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: exterior ? 160 : 130, exterior, ...extra });

describe('外形の外まで伸びる長い壁の通り芯も、寸法に入れる', () => {
  /**
   * 5,005 × 5,915 の 1 階（上の階が張り出す）。左の外壁が上へ 4,550 伸び、右に 1,365 離れて上の階を受ける長い壁が立つ（壁で囲った車庫）。
   * 右の壁の上の端は、短い折り返しの壁との角を埋めるために 80 伸びている
   */
  const piloti = (walls: Wall[] = []) => ({
    outline: [rect(0, 0, 5005, 5915)],
    walls: [
      wall('N', P(-80, 0), P(5085, 0)), wall('S', P(-80, 5915), P(5085, 5915)), wall('W', P(0, -4550), P(0, 5995)), wall('E', P(5005, -80), P(5005, 5995)),
      wall('G', P(6370, -4630), P(6370, 5915)), wall('Gt', P(5915, -4550), P(6450, -4550)),
      ...walls,
    ],
  });

  it('外形の外の長い壁の通りを、外形の刻みの外に足す', () => {
    const f = piloti();
    expect(planDimTicks(f, 'top')).toEqual([0, 5005, 6370]);
    expect(planDimTicks(f, 'bottom')).toEqual([0, 5005, 6370]);
    // 縦: 伸びた端（-4,630）ではなく、折り返しの壁の芯（-4,550）
    expect(planDimTicks(f, 'left')).toEqual([-4550, 0, 5915]);
    expect(planDimTicks(f, 'right')).toEqual([-4550, 0, 5915]);
  });

  it('短い袖壁・手すり壁や塀（高さの指定がある壁）・外形の幅の中の壁は足さない', () => {
    const f = {
      outline: [rect(0, 0, 9100, 5460)],
      walls: [
        wall('N', P(-80, 0), P(9180, 0)), wall('S', P(-80, 5460), P(9180, 5460)), wall('W', P(0, -80), P(0, 5540)), wall('E', P(9100, -80), P(9100, 5540)),
        // 右へ出る 910 の袖壁、下へ出る 682 の控え壁
        wall('fin', P(9100, 5460), P(10010, 5460), false), wall('pier', P(4550, 5460), P(4550, 6142), false),
        // 敷地の塀（高さ 1,200）
        wall('fence', P(-2000, 7000), P(12000, 7000), false, { topMm: 1200 }),
        // 室内の間仕切り
        wall('in', P(3640, 0), P(3640, 5460), false),
      ],
    };
    expect(planDimTicks(f, 'top')).toEqual([0, 9100]);
    expect(planDimTicks(f, 'bottom')).toEqual([0, 9100]);
    expect(planDimTicks(f, 'left')).toEqual([0, 5460]);
    expect(planDimTicks(f, 'right')).toEqual([0, 5460]);
  });
});

describe('起こした平面図の寸法', () => {
  /** 9,100 × 5,460 の家。外壁の端は角を埋めるために 80 ずつ伸びていて、右下の角から外へ 455 の袖壁が出る */
  const house = (): BuildingModel => {
    const room: Room = { id: 'r1', name: 'ＬＤＫ', type: 'ldk', polygon: rect(0, 0, 9100, 5460), area: 49.7, labelPos: P(4550, 2730) };
    const f = {
      level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [rect(0, 0, 9100, 5460)], rooms: [room],
      walls: [
        wall('N', P(-80, 0), P(9180, 0)), wall('S', P(-80, 5460), P(9180, 5460)), wall('W', P(0, -80), P(0, 5540)), wall('E', P(9100, -80), P(9100, 5540)),
        wall('fin', P(9100, 5460), P(9555, 5460), false),
      ],
      openings: [], stairs: [],
    } as unknown as Floor;
    return { name: 't', floors: [f], northAngleDeg: 0 } as unknown as BuildingModel;
  };
  const dims = (svg: string) => [...svg.matchAll(/>([\d,]{4,})</g)].map((m) => m[1]);

  it('全体の寸法は外壁の通り芯どうし（袖壁・伸ばした壁の端は測らない）', () => {
    const m = house();
    const d = dims(floorPlanSvg(m, m.floors[0], { showFurniture: false, showLandscape: false }));
    expect(d).toContain('9,100');
    expect(d).toContain('5,460');
    expect(d).not.toContain('9,635');
    expect(d).not.toContain('9,260');
    expect(d).not.toContain('5,620');
  });

  it('切り替えを切ると、今までどおり壁の端まで測る', () => {
    g.__NO_OUTLINE_DIMS = true;
    const m = house();
    const d = dims(floorPlanSvg(m, m.floors[0], { showFurniture: false, showLandscape: false }));
    expect(d).toContain('9,635');
    expect(d).not.toContain('9,100');
  });
});
