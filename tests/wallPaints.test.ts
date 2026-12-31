import { describe, expect, it } from 'vitest';
import { clearPaints, faceOwner, finishAt, hasPaints, paintedRuns, paintFinishes, setPaint } from '../src/core/wallPaints';
import { removeFloor } from '../src/core/floors';
import { buildBuilding } from '../src/scene/building';
import { buildRoofs } from '../src/scene/roof';
import { paintWalls } from '../src/scene/wallPaint3d';
import { finishOfKey, paintKey, paintLine, paintPlace, paintProducts, paintSpec } from '../src/coordinate/wallPaint';
import { exteriorById, DEFAULT_DESIGN } from '../src/styles/presets';
import { FINISH_CATEGORIES } from '../src/coordinate/catalog';
import { exteriorFinishRows } from '../src/drawings/finishTable';
import { takeoff } from '../src/estimate/areas';
import { computeEstimate, newChoice } from '../src/estimate/calc';
import { boxOfWall, pickPaintWall } from '../src/app/wallPaintPanel';
import { roofMasses } from '../src/scene/roof';
import type { BuildingModel, Floor, Vec2, Wall } from '../src/core/types';
import type { MeshBuilder } from '../src/scene/meshBuilder';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const floor = (level: number, elevation: number, loop: Vec2[]): Floor =>
  ({
    level, elevation, height: 2900, ceilingHeight: 2500, openings: [], stairs: [],
    walls: loop.map((a, i): Wall => ({ id: `w${level}-${i}`, a: { ...a }, b: { ...loop[(i + 1) % loop.length] }, thickness: 150, exterior: true })),
    rooms: [{ id: `r${level}`, name: 'LDK', type: 'ldk', polygon: loop, area: 60, labelPos: { x: 1000, y: 1000 } }],
    outline: [loop],
  }) as unknown as Floor;
/** 1 階 10 × 8m、2 階は左の 6m だけで、手前に 900 張り出す */
const house = (): BuildingModel => ({ name: 't', northAngleDeg: 0, floors: [floor(1, 500, rect(0, 0, 10000, 8000)), floor(2, 3400, rect(0, 0, 6000, 8900))], report: {} }) as unknown as BuildingModel;
const ext = exteriorById('jolypat-grey');
const opts = { grade: 'P' as const, eavesMm: 100, pitch: 1, roofType: 'flat' as const, solido: 'none' as const };
const area = (mb: MeshBuilder, re: RegExp) => {
  let s = 0;
  for (const k of mb.keys().filter((x) => re.test(x))) {
    const b = mb.take(k);
    for (let i = 0; i < b.pos.length; i += 9) {
      const [a, c, d] = [0, 3, 6].map((o) => b.pos.slice(i + o, i + o + 3));
      const u = c.map((v, j) => v - a[j]);
      const w = d.map((v, j) => v - a[j]);
      s += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
    }
    mb.put(k, b);
  }
  return s;
};
const build = (m: BuildingModel) => buildBuilding(m, { exterior: ext }).mb;

describe('外壁の塗り分け: どの面がどの階・どの箱か', () => {
  it('張り出しの裾は上の階、下屋の屋根より上の立ち上がりは下の階', () => {
    const m = house();
    // 2 階の張り出し（手前 y=8900）の裾
    expect(faceOwner(m.floors, { x: 3000, y: 8975 }, { x: 0, y: 1 }, 3250)?.floor.level).toBe(2);
    // 下屋（右側）の外壁の上に出たパラペット（2 階の床より上）
    expect(faceOwner(m.floors, { x: 10075, y: 4000 }, { x: 1, y: 0 }, 3700)?.floor.level).toBe(1);
  });

  it('外形の外に立つ背の高い塀は、階の境で色が割れない', () => {
    const m = house();
    m.floors[0].walls.push({ id: 'g', a: { x: 13000, y: 0 }, b: { x: 13000, y: 8000 }, thickness: 150, exterior: false, topMm: 4500 } as Wall);
    setPaint(m, 1, undefined, 'ext.jp.dark');
    setPaint(m, 2, undefined, 'ext.jp.white');
    for (const z of [1000, 3300, 4800]) expect(finishAt(m, { x: 13075, y: 4000 }, { x: 1, y: 0 }, z)).toBe('ext.jp.dark');
  });

  it('細かい指定が勝つ: 壁 → 箱 → 階', () => {
    const m = house();
    setPaint(m, 1, undefined, 'ext.jp.dark');
    setPaint(m, 1, rect(6000, 0, 10000, 8000), 'ext.jp.white');
    m.floors[0].walls[2].finish = 'ext.gl.black';
    expect(finishAt(m, { x: 10000, y: 4000 }, { x: 1, y: 0 }, 1500)).toBe('ext.jp.white');
    expect(finishAt(m, { x: 0, y: 4000 }, { x: -1, y: 0 }, 1500)).toBe('ext.jp.dark');
    expect(finishAt(m, { x: 3000, y: 8000 }, { x: 0, y: 1 }, 1500)).toBe('ext.gl.black');
    expect(finishAt(m, { x: 0, y: 4000 }, { x: -1, y: 0 }, 4500)).toBeUndefined();
    // 角の近くで、隣の壁の色を拾わない
    expect(finishAt(m, { x: 0, y: 7990 }, { x: -1, y: 0 }, 1500)).toBe('ext.jp.dark');
  });

  it('階ぜんぶに塗ると、その階の細かい指定は外れる。元に戻すと何も残らない', () => {
    const m = house();
    const before = JSON.stringify(m);
    setPaint(m, 1, rect(6000, 0, 10000, 8000), 'ext.jp.white');
    m.floors[0].walls[2].finish = 'ext.gl.black';
    setPaint(m, 1, undefined, 'ext.jp.beige');
    expect(paintFinishes(m)).toEqual(['ext.jp.beige']);
    setPaint(m, 1, undefined, null);
    expect(hasPaints(m)).toBe(false);
    expect(JSON.stringify(m)).toBe(before);
    setPaint(m, 2, undefined, '#aabbcc');
    clearPaints(m);
    expect(JSON.stringify(m)).toBe(before);
  });

  it('階を消すと、塗り分けも番号に付いていく', () => {
    const m = house();
    setPaint(m, 2, undefined, 'ext.jp.white');
    removeFloor(m, 1);
    expect(m.wallPaints?.map((p) => p.level)).toEqual([1]);
  });
});

describe('外壁の塗り分け: 3D', () => {
  it('塗り分けが無ければ、外壁の形も材料もそのまま', () => {
    const m = house();
    const a = build(m);
    const b = build(m);
    expect(paintWalls(b, m)).toBe(0);
    expect(b.keys()).toEqual(a.keys());
    for (const k of a.keys()) expect(b.take(k)).toEqual(a.take(k));
  });

  it('面の合計は変えずに、材料だけを替える。塗った面積は外周 × 高さとほぼ同じ', () => {
    const m = house();
    const whole = area(build(m), /^ext\.(wall|accent|fascia:low)/);
    setPaint(m, 2, undefined, 'ext.jp.white');
    const mb = build(m);
    paintWalls(mb, m);
    expect(area(mb, /^ext\.(wall|accent|fascia:low)/)).toBeCloseTo(whole, 2);
    const ys = mb.take(paintKey('ext.jp.white')).pos.filter((_, i) => i % 3 === 1);
    // 2 階の裾（床 − 255）より下には塗らない
    expect(Math.min(...ys)).toBeGreaterThan(3.4 - 0.256);
    expect(Math.max(...ys)).toBeGreaterThan(6);
  });

  it('箱の縁で切る: 箱の外に色がはみ出さない', () => {
    const m = house();
    setPaint(m, 1, rect(6000, 0, 10000, 8000), 'ext.jp.dark');
    const mb = build(m);
    paintWalls(mb, m);
    const xs = mb.take(paintKey('ext.jp.dark')).pos.filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeGreaterThan(5.99);
    const roof = buildRoofs(m, ext).mb;
    const before = area(roof, /./);
    paintWalls(roof, m);
    expect(area(roof, /./)).toBeCloseTo(before, 2);
  });
});

describe('外壁の塗り分け: 画面で選ぶ範囲', () => {
  it('下屋の壁は下屋の箱、2 階の下は 2 階の箱の範囲、2 階は 1 枚の屋根なので箱なし', () => {
    const m = house();
    const ms = roofMasses(m, ext);
    const w = (l: number, i: number) => m.floors[l].walls[i];
    const xs = (loop: Vec2[] | null) => loop && [Math.min(...loop.map((p) => p.x)), Math.max(...loop.map((p) => p.x))].map((v) => Math.round(v / 100) * 100);
    expect(xs(boxOfWall(ms, m.floors[0], w(0, 1)))).toEqual([6000, 10000]);
    expect(xs(boxOfWall(ms, m.floors[0], w(0, 3)))).toEqual([0, 6000]);
    expect(boxOfWall(ms, m.floors[1], w(1, 3))).toBeNull();
    expect(pickPaintWall(m, { x: 10075, y: 4000 }, 3700)?.w.id).toBe('w1-1');
    expect(pickPaintWall(m, { x: -75, y: 4000 }, 4000)?.w.id).toBe('w2-3');
  });
});

describe('外壁の塗り分け: 仕上げ・見積・書類', () => {
  it('選べる商品はどれも色と肌理が決まり、材料のキーから元の商品に戻せる', () => {
    for (const p of paintProducts()) {
      expect(finishOfKey(paintKey(p.id))).toBe(p.id);
      expect(paintKey(p.id)).toMatch(/^ext\.accent:[\w-]+$/);
      expect(paintSpec(p.id, ext).color.toLowerCase()).toBe(p.swatch[0].toLowerCase());
    }
    expect(finishOfKey(paintKey('#aabbcc'))).toBe('#aabbcc');
    expect(paintSpec('#aabbcc', ext)).toMatchObject({ color: '#aabbcc', pattern: ext.wall.pattern });
    // 家の外壁は書き換えない
    expect(ext.wall.color).toBe(exteriorById('jolypat-grey').wall.color);
    expect(FINISH_CATEGORIES.length).toBeGreaterThan(0);
  });

  it('同じ塗り壁の色違いは金額を変えない。違う種類は行が分かれ、合計の面積は同じ', () => {
    const m = house();
    const choice = newChoice('P');
    const base = computeEstimate(takeoff(m, opts), choice);
    setPaint(m, 2, undefined, 'ext.jp.white');
    expect(computeEstimate(takeoff(m, opts), choice).rawSubtotal).toBe(base.rawSubtotal);
    setPaint(m, 2, undefined, 'ext.gl.black');
    const a = takeoff(m, opts);
    const want = ((6 + 8.9) * 2) * (2.9 + 0.9);
    expect(a.paintGl).toBeCloseTo(want, 1);
    const lines = computeEstimate(a, choice).categories.find((c) => c.def.id === 'extwall')!.lines;
    const q = (id: string) => lines.find((l) => l.id === id)?.qty ?? 0;
    expect(q('ext.jolypat') + q('ext.paintGl') + q('ext.solido')).toBeCloseTo(a.extWall, 1);
    expect(q('ext.paintGl')).toBeCloseTo(want, 1);
  });

  it('テイストのアクセントより塗り分けが勝つ（同じ所を二重に数えない）', () => {
    const m = house();
    const o = { ...opts, solido: 'upper' as const };
    expect(takeoff(m, o).solidoArea).toBeGreaterThan(0);
    setPaint(m, 2, undefined, 'ext.jp.white');
    expect(takeoff(m, o)).toMatchObject({ solidoArea: 0, solidoCorners: 0 });
    setPaint(m, 2, undefined, 'acc.solido.black');
    expect(takeoff(m, o).solidoArea).toBeCloseTo((6 + 8.9) * 2 * 3.8, 1);
    expect(paintLine('acc.wood')).toBe('solido');
  });

  it('階の外周は、塗り分けの合計と一致する', () => {
    const m = house();
    setPaint(m, 1, undefined, 'ext.jp.dark');
    setPaint(m, 1, rect(6000, 0, 10000, 8000), 'ext.jp.white');
    const runs = paintedRuns(m, m.floors[0]);
    expect(runs.reduce((s, r) => s + r.len, 0)).toBeCloseTo(36, 5);
    expect(runs.find((r) => r.finish === 'ext.jp.white')!.len).toBeCloseTo(16, 1);
  });

  it('外部仕上表に、塗り分けた所と色が載る。無ければ今までどおり', () => {
    const m = house();
    expect(exteriorFinishRows(DEFAULT_DESIGN, m)).toEqual(exteriorFinishRows(DEFAULT_DESIGN));
    setPaint(m, 1, undefined, 'ext.jp.dark');
    setPaint(m, 1, rect(6000, 0, 10000, 8000), 'ext.gl.black');
    m.floors[1].walls[0].finish = '#aabbcc';
    const rows = exteriorFinishRows(DEFAULT_DESIGN, m).flat();
    expect(rows.find((r) => r.label === '外壁②')?.cell).toMatchObject({ ar: '色：ダークグレー', b: '1階のほかの所' });
    const last = rows.find((r) => r.label === '外壁③⑤')!;
    expect(last.cell.a).toContain('ガルバリウム');
    expect(last.cell.b).toContain('#AABBCC');
    expect(paintPlace(m, 'ext.gl.black')).toBe('1階の箱');
  });
});
