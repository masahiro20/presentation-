// 地下の車庫の読み取り: 塗りだけで描かれた車庫（車の出入口の辺に線が無い）と、地下の図に重ねて描かれた上の階の外形。
// 以前は車庫が「外」と読まれて消え、重ねて描かれた 1 階の外形の枠が地下の部屋（「室」→「アプローチ」）になっていた。
// 3D では地下が 1 階の大きさまで広がり、車の出入口が無いので「インナーガレージの出入口以外は土」にならなかった
import { describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, garageFillsOf, type MmText, type PageMm } from '../src/parser/assemble';
import { keepOneBasementGarageEntrance } from '../src/parser/garageShutter';
import { polygonArea } from '../src/core/geometry';
import type { Seg } from '../src/parser/walls';
import type { Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const fillSegs = (poly: Vec2[]): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color: '#969696' }));
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x, y, size, angle: 0 });
const T = 106;
const O = 5000;
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - T / 2, O + Math.min(y0, y1) - T / 2, O + x0 + T / 2, O + Math.max(y0, y1) + T / 2) : rect(O + Math.min(x0, x1) - T / 2, O + y0 - T / 2, O + Math.max(x0, x1) + T / 2, O + y0 + T / 2);

/**
 * 地下 1 階の図（b01 に似せた形）:
 *  - 車庫 0〜6,000 × 3,000〜9,000（36㎡）は塗りだけ。左と下の辺に線が無い（左が車の出入口）。上と右は壁
 *  - 階段 3,000〜4,820 × 1,180〜3,000（室名「階段」「UP」）
 *  - 1 階の外形の枠（3,000〜12,000 × 0〜9,000 から車庫を除いた形）を壁と同じ線で重ねて描いてある。枠の中に文字は無い
 */
function page(): PageMm {
  const walls = [
    wallPoly(3000, 0, 12000, 0), // 枠の上
    wallPoly(12000, 0, 12000, 9000), // 枠の右
    wallPoly(6000, 9000, 12000, 9000), // 枠の下
    wallPoly(6000, 3000, 6000, 9000), // 車庫の右（枠の内側の線）
    wallPoly(0, 3000, 6000, 3000), // 車庫の上
    wallPoly(3000, 0, 3000, 3000), // 枠の左
    wallPoly(4820, 1180, 4820, 3000), // 階段の右
    wallPoly(3000, 1180, 4820, 1180), // 階段の上
  ];
  const garage = rect(O, O + 3000, O + 6000, O + 9000);
  const segs: Seg[] = [...walls.flatMap(fillSegs)];
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' });
  const texts = [text('車庫', O + 3000, O + 6000), text('階段', O + 3910, O + 2000), text('UP', O + 3910, O + 2500, 200)];
  return {
    pageIndex: 0,
    segs,
    arcs: [],
    texts,
    fills: [],
    masks: [],
    colorFills: [...walls.map((poly) => ({ poly, color: '#969696' })), { poly: garage, color: '#eaeaea' }],
  };
}

const read = (level: number, warnings: string[] = []): Floor => {
  const plans = detectPlans([page()], []);
  expect(plans.length).toBe(1);
  return buildFloor(plans[0], level, 0, warnings);
};
const areaOf = (loops: Vec2[][]) => loops.reduce((s, l) => s + Math.abs(polygonArea(l)), 0) / 1e6;

describe('地下の車庫: 塗りだけの車庫と、重ねて描かれた上の階の外形', () => {
  it('塗りの中に「車庫」の室名があれば、線の無い辺があっても地下の車庫として読む（地上の階は対象外）', () => {
    const plans = detectPlans([page()], []);
    expect(garageFillsOf(plans[0], 0).length).toBe(1);
    expect(garageFillsOf(plans[0], -1).length).toBe(1);
    expect(garageFillsOf(plans[0], 1)).toEqual([]);
    const f = read(0);
    const g = f.rooms.find((r) => r.type === 'garage');
    expect(g).toBeTruthy();
    expect(g!.area).toBeGreaterThan(33);
    expect(g!.area).toBeLessThan(39);
  });

  it('文字も戸・窓も無い枠の中は地下の部屋にしない。外形は車庫と階段だけ、枠だけの壁も残さない', () => {
    const warnings: string[] = [];
    const f = read(0, warnings);
    expect(f.rooms.some((r) => r.area > 40)).toBe(false);
    expect(f.rooms.some((r) => r.name === '室' || r.name === 'アプローチ')).toBe(false);
    // 車庫 36㎡ ＋ 階段 3.3㎡（枠を入れると 75㎡ を超える）
    expect(areaOf(f.outline)).toBeGreaterThan(36);
    expect(areaOf(f.outline)).toBeLessThan(42);
    // 枠の右の壁（x = 12,000）は残らない
    expect(f.walls.some((w) => Math.abs(w.a.x - (O + 12000)) < 100 && Math.abs(w.b.x - (O + 12000)) < 100)).toBe(false);
    expect(warnings.some((w) => /重ねて描かれた上の階の外形/.test(w))).toBe(true);
  });

  it('戻せる: __NO_BASEMENT_OVERLAY で、枠の中を部屋に残す以前の読み方', () => {
    const g = globalThis as { __NO_BASEMENT_OVERLAY?: boolean };
    g.__NO_BASEMENT_OVERLAY = true;
    try {
      const f = read(0);
      expect(f.rooms.some((r) => r.area > 40)).toBe(true);
    } finally {
      delete g.__NO_BASEMENT_OVERLAY;
    }
  });
});

describe('地下の車庫の出入口は 1 面だけ', () => {
  const wall = (id: string, ax: number, ay: number, bx: number, by: number, outsideSign: 1 | -1): Wall => ({ id, a: P(ax, ay), b: P(bx, by), thickness: 160, exterior: true, outsideSign });
  const shutter = (id: string, wallId: string, t0: number, t1: number): Opening => ({ id, wallId, kind: 'shutter', t0, t1, sill: 0, height: 2300 });
  /** 車庫 0〜6,000 × 0〜6,000。左（x=0、下→上）と下（y=6,000、左→右）に常識で補ったシャッター */
  const garageFloor = (level: number, drawnBottom = false): Floor => {
    const walls = [wall('F0-W1', 0, 0, 6000, 0, -1), wall('F0-W2', 6000, 0, 6000, 6000, -1), wall('F0-GS1', 0, 6000, 0, 0, -1), wall('F0-GS2', 0, 6000, 6000, 6000, 1)];
    const openings = [shutter('F0-GS1-SH1', 'F0-GS1', 100, 2900), shutter('F0-GS1-SH2', 'F0-GS1', 3100, 5900), drawnBottom ? shutter('F0-GS2-O1', 'F0-GS2', 500, 5500) : shutter('F0-GS2-SH1', 'F0-GS2', 100, 5900)];
    const rooms: Room[] = [{ id: 'F0-R1', name: '車庫', type: 'garage', polygon: rect(0, 0, 6000, 6000), area: 36, labelPos: P(3000, 3000), garageKind: 'builtin' }];
    return { level, elevation: -2400, height: 2900, ceilingHeight: 2400, walls, openings, rooms, stairs: [], outline: [rect(0, 0, 6000, 6000)] };
  };
  const shutterWalls = (f: Floor) => [...new Set(f.openings.filter((o) => o.kind === 'shutter').map((o) => o.wallId))].sort();

  it('道路に面した辺のシャッターだけ残し、ほかの辺は壁（土に面する）にする', () => {
    const f = garageFloor(0);
    expect(keepOneBasementGarageEntrance(f, ['top', 'left'])).toBe(true);
    expect(shutterWalls(f)).toEqual(['F0-GS1']);
    // 壁そのものは残る
    expect(f.walls.some((w) => w.id === 'F0-GS2')).toBe(true);
    const g = garageFloor(0);
    keepOneBasementGarageEntrance(g, ['bottom']);
    expect(shutterWalls(g)).toEqual(['F0-GS2']);
  });

  it('道路が分からなければ、出入口のいちばん広い辺。図面に描かれたシャッターがあれば、その辺', () => {
    const f = garageFloor(0);
    keepOneBasementGarageEntrance(f, []);
    expect(shutterWalls(f).length).toBe(1);
    const d = garageFloor(0, true);
    keepOneBasementGarageEntrance(d, ['left']);
    expect(shutterWalls(d)).toEqual(['F0-GS2']);
  });

  it('地上の階は触らない', () => {
    const f = garageFloor(1);
    expect(keepOneBasementGarageEntrance(f, ['left'])).toBe(false);
    expect(shutterWalls(f)).toEqual(['F0-GS1', 'F0-GS2']);
  });
});
