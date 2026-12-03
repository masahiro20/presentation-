// 敷地の中の地形（傾斜・段）: 高さの点の補間、段（擁壁・法面）、雛形、設計 GL の候補、今までの高低差への同期
// 架空の傾斜地（間口 16 m × 奥行 24 m、道路は図面の上。奥へ 2.4 m 上がる）で確かめる
import { describe, expect, it } from 'vitest';
import { delaunay, evalTerrain, glCandidates, heightSurface, presetSlope, presetTerrace, syncLevelsFromTerrain, terrainRelief, terrainSummary } from '../src/core/siteTerrain';
import { hasLevels } from '../src/core/siteLevels';
import type { BuildingModel, Floor, SiteLevels, SiteTerrain, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const floor = (level: number, outline: Vec2[][]): Floor => ({ level, elevation: 500, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline });
const ext = { minX: 0, minY: 0, maxX: 16000, maxY: 24000 };
/** 建物は敷地の奥寄り（y 8〜18 m） */
const model = (levels?: SiteLevels): BuildingModel => ({
  name: '架空の傾斜地',
  floors: [floor(1, [rect(3000, 8000, 13000, 18000)])],
  northAngleDeg: 0,
  site: { roads: [{ side: 'top', source: 'manual', widthMm: 12000 }], bounds: { top: 0, left: 0, right: 16000, bottom: 24000 }, polygon: rect(0, 0, 16000, 24000) },
  ...(levels ? { siteLevels: levels } : {}),
  report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
});

describe('高さの点の補間', () => {
  it('三角形分割と、三角形の中は平面・外は外周の高さ', () => {
    const pts = [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 10, y: 10, z: 1000 },
      { x: 0, y: 10, z: 1000 },
    ];
    expect(delaunay(pts)).toHaveLength(2);
    const s = heightSurface(pts);
    expect(s.at(5, 5)).toBeCloseTo(500);
    expect(s.at(3, 2.5)).toBeCloseTo(250);
    // 外: 外周の辺の高さを延ばす
    expect(s.at(5, 20)).toBeCloseTo(1000);
    expect(s.at(-5, 5)).toBeCloseTo(500);
  });
  it('点が 1・2 つ・一直線', () => {
    expect(heightSurface([]).at(1, 1)).toBe(0);
    expect(heightSurface([{ x: 0, y: 0, z: 700 }]).at(9, 9)).toBe(700);
    const two = heightSurface([
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 10, z: 2000 },
    ]);
    expect(two.at(4, 5)).toBeCloseTo(1000);
    expect(two.at(0, 20)).toBeCloseTo(2000);
    const line = heightSurface([
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 5, z: 500 },
      { x: 0, y: 10, z: 2500 },
    ]);
    expect(line.at(3, 7.5)).toBeCloseTo(1500);
  });
});

describe('雛形と段', () => {
  it('道路側と奥の高さ: 角の点を奥行に比例して置く', () => {
    const pts = presetSlope(model(), ext, 'top', 1500, 3900);
    expect(pts).toHaveLength(4);
    const t: SiteTerrain = { points: pts, glMm: 2000 };
    const ev = evalTerrain(t, ext);
    expect(ev.natural(8000, 0)).toBeCloseTo(1500);
    expect(ev.natural(8000, 24000)).toBeCloseTo(3900);
    expect(ev.natural(8000, 12000)).toBeCloseTo(2700);
    expect(terrainRelief(t, ext)).toBeCloseTo(2400);
  });
  it('雛壇: 擁壁の線で高さが飛び、それぞれの段は平ら', () => {
    const { points, steps } = presetTerrace(model(), ext, 'top', 1500, 3500, 6000, 'stone');
    const t: SiteTerrain = { points, steps, glMm: 3500 };
    const ev = evalTerrain(t, ext);
    expect(ev.natural(8000, 3000)).toBeCloseTo(1500);
    expect(ev.natural(8000, 5950)).toBeCloseTo(1500);
    expect(ev.natural(8000, 6050)).toBeCloseTo(3500);
    expect(ev.natural(2000, 20000)).toBeCloseTo(3500);
    expect(ev.region(8000, 3000)).not.toBe(ev.region(8000, 9000));
    // 区画の面は敷地全体に延びている（擁壁の上下の高さを、線の上で両側から引ける）
    expect(ev.naturalIn(ev.region(8000, 9000), 8000, 6000)).toBeCloseTo(3500);
    expect(ev.naturalIn(ev.region(8000, 3000), 8000, 6000)).toBeCloseTo(1500);
  });
  it('法面の段: 低い側を 1:1.5 でなだらかにつなぐ', () => {
    const { points, steps } = presetTerrace(model(), ext, 'top', 0, 2000, 10000, 'slope');
    const ev = evalTerrain({ points, steps, glMm: 0 }, ext);
    // 上の段（奥）は 2000、線の上も 2000、低い側は 3 m（2 m × 1.5）でつながる
    expect(ev.natural(8000, 12000)).toBeCloseTo(2000);
    expect(ev.natural(8000, 9000)).toBeCloseTo(2000 - (2000 * 1000) / 3000, 0);
    expect(ev.natural(8000, 6500)).toBeCloseTo(0);
    // 法面は区画を分けない
    expect(ev.region(8000, 2000)).toBe(ev.region(8000, 20000));
  });
  it('側道の坂: 辺の両端の高さを直線で、外は端の高さ', () => {
    const ev = evalTerrain({ points: [{ x: 0, y: 0, mm: 2000 }], glMm: 2000, roads: { left: [0, 1800] } }, ext);
    expect(ev.road('left', 0, 12000)).toBeCloseTo(900);
    expect(ev.road('left', 0, 40000)).toBeCloseTo(1800);
    expect(ev.road('top', 8000, 0)).toBe(0);
  });
});

describe('設計 GL と、今までの高低差への同期', () => {
  it('GL の候補は建物の位置の地面から', () => {
    const t: SiteTerrain = { points: presetSlope(model(), ext, 'top', 1500, 3900), glMm: 0 };
    const c = glCandidates(t, model(), ext, 'top');
    // 建物は奥行 8〜18 m: 地面は 2300〜3300
    expect(c.low).toBe(2300);
    expect(c.high).toBe(3300);
    expect(c.average).toBe(2800);
    expect(c.road).toBe(0);
  });
  it('道路の路面・隣地の地盤を GL からの差にする（日照の足元・擁壁の数量が使う）', () => {
    const lv: SiteLevels = { terrain: { points: presetSlope(model(), ext, 'top', 1500, 3900), glMm: 2800, roads: { left: [0, 1600] }, neighborStepMm: { bottom: 500 } } };
    syncLevelsFromTerrain(lv, ext, 'top');
    expect(lv.roadMm).toBe(-2800);
    // 奥（下）の隣地: 縁の地面 3900 + 段差 500 − GL 2800
    expect(lv.neighborMm?.bottom).toBe(1600);
    // 左は側道: 路面の中央 800 − 2800
    expect(lv.neighborMm?.left).toBe(-2000);
    // 右の隣地は地続き: 縁の中央 2700 − 2800
    expect(lv.neighborMm?.right).toBe(-100);
    expect(hasLevels(lv)).toBe(true);
    expect(hasLevels({ terrain: { points: [], glMm: 0 } })).toBe(false);
    const lines = terrainSummary(lv.terrain!, ext, 'top');
    expect(lines[0]).toContain('道路側 +1.50 m → 奥 +3.90 m');
    expect(lines[1]).toContain('+2.80 m');
  });
});
