// 図面の帖数より広く読んだ区画を、壁の続きの線で分ける（tatamiSplit.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { splitRegionByTatami, type WallEnd } from '../src/parser/tatamiSplit';
import { looksLikeRoomName } from '../src/parser/assemble';

const RES = 20;
const W = 300;
const H = 400;
const grid = { w: W, h: H, res: RES, cellOf: (p: { x: number; y: number }): [number, number] => [Math.floor(p.x / RES), Math.floor(p.y / RES)] };
/** 升目: 長方形 [x0,x1)×[y0,y1) (mm) を label にする */
const fill = (labels: Int32Array, x0: number, y0: number, x1: number, y1: number, label: number) => {
  for (let y = Math.floor(y0 / RES); y < Math.floor(y1 / RES); y++) for (let x = Math.floor(x0 / RES); x < Math.floor(x1 / RES); x++) labels[y * W + x] = label;
};
/**
 * 奥の小部屋（3,000×1,400 = 4.2㎡ = 2.6 帖）と手前の広い部屋（3,000×4,000）が、袖壁 2 枚の間の口（800mm）でひと続き。
 * 袖壁は y = 2,400〜2,500 の帯（x = 1,000〜1,900 と 2,700〜4,000）
 */
const make = () => {
  const labels = new Int32Array(W * H);
  fill(labels, 1000, 1000, 4000, 2400, 1);
  fill(labels, 1000, 2500, 4000, 6500, 1);
  fill(labels, 1900, 2400, 2700, 2500, 1); // 口
  const ends: WallEnd[] = [
    { p: { x: 1900, y: 2450 }, dir: { x: 1, y: 0 }, d: 100 },
    { p: { x: 2700, y: 2450 }, dir: { x: -1, y: 0 }, d: 100 },
    { p: { x: 1000, y: 2450 }, dir: { x: -1, y: 0 }, d: 100 },
  ];
  return { labels, ends };
};
const AREA = (3000 * 1400 + 3000 * 4000 + 800 * 100) / 1e6;
const anchors = [{ x: 2500, y: 1700 }, { x: 2500, y: 1900 }];

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__NO_TATAMI_SPLIT;
  delete (globalThis as Record<string, unknown>).__NO_UNIT_NOTE_NAME;
});

describe('帖数に合う壁の続きの線で分ける', () => {
  it('袖壁の間の口で切ると帖数に合うなら、口の向こうを別の区画にする', () => {
    const { labels, ends } = make();
    const sp = splitRegionByTatami(grid, labels, 1, 2.6, AREA, anchors, ends);
    expect(sp).not.toBeNull();
    expect(sp!.parts.length).toBe(1);
    expect(Math.abs(sp!.cutLen - 800)).toBeLessThanOrEqual(40);
    expect(Math.abs(sp!.keptM2 - 2.6 * 1.62)).toBeLessThan(0.35);
    // 分けた升は手前の広い部屋（室名の側の升は入らない）
    const ys = sp!.parts[0].map((i) => Math.floor(i / W) * RES);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(2400);
    expect(sp!.parts[0].length * RES * RES).toBeGreaterThan(11.5e6);
  });
  it('どの切り方も帖数に合わなければ分けない（根拠が足りない）', () => {
    const { labels, ends } = make();
    expect(splitRegionByTatami(grid, labels, 1, 4.5, AREA, anchors, ends)).toBeNull();
  });
  it('帖数どおりに読めている区画は切らない', () => {
    const { labels, ends } = make();
    expect(splitRegionByTatami(grid, labels, 1, AREA / 1.62, AREA, anchors, ends)).toBeNull();
  });
  it('切る線が壁で終わらない（別の区画に出る）なら切らない', () => {
    const { labels, ends } = make();
    // 右の袖壁を別の区画にする → 線の先が壁でなくなる
    fill(labels, 2700, 2400, 4000, 2500, 2);
    expect(splitRegionByTatami(grid, labels, 1, 2.6, AREA, anchors, [ends[0]])).toBeNull();
  });
  it('切り替え（__NO_TATAMI_SPLIT）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_TATAMI_SPLIT = true;
    const { labels, ends } = make();
    expect(splitRegionByTatami(grid, labels, 1, 2.6, AREA, anchors, ends)).toBeNull();
  });
});

describe('数字＋単位だけの注記は室名にしない', () => {
  it('建物の振れ角・勾配の「16度」は室名ではない（中庭が「16度」という部屋になっていた）', () => {
    expect(looksLikeRoomName('16度')).toBe(false);
    expect(looksLikeRoomName('4.5寸')).toBe(false);
    // ふつうの室名はそのまま
    expect(looksLikeRoomName('バックヤード')).toBe(true);
    expect(looksLikeRoomName('2階ホール')).toBe(true);
  });
  it('切り替え（__NO_UNIT_NOTE_NAME）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_UNIT_NOTE_NAME = true;
    expect(looksLikeRoomName('16度')).toBe(true);
  });
});
