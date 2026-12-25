import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Room, Wall } from '../src/core/types';
import { readMidFloors, type MidSheet } from '../src/parser/midFloors';
import { midLevelsOf, midOffset, stairRiseMm } from '../src/core/midLevels';
import { midDrawnRooms, midGuards, midSides, midTakeoff } from '../src/core/midGeometry';
import { effectiveStepCount, stairLayout } from '../src/core/stairs';
import { planStairs } from '../src/core/stairPlan';
import { heightTodos } from '../src/core/heightTodo';
import { stairCheck } from '../src/core/stairCheck';
import { buildCheck } from '../src/core/buildCheck';
import { linkedStairs, midGroupOf, settleMidLevels } from '../src/core/stairEdit';
import { translateFloor } from '../src/core/floorAlign';
import { buildBuilding } from '../src/scene/building';
import { floorPlanSvg } from '../src/drawings/plan';
import { modelToDxf } from '../src/drawings/dxf';
import { roomGraph } from '../src/core/circulation';
import { takeoff } from '../src/estimate/areas';

/**
 * 作り物の家: 1 階から 4 段 → 踊り場 → 戻る 3 段（下半分の幅）で途中のホール → 3 段で 2 階。
 * 蹴上は 5 ＋ 4 ＋ 4 ＝ 13。階高 2,600 なら蹴上 200、途中の床は 9/13 × 2,600 = 1,800
 *
 *   x:  0 ── 2000 ── 2750 ──── 4000 ──────── 4750 ── 5000 ── 6000（外壁）
 *       2階ホール  Q(3段)  途中のホール   P(3段)／R は 4000→5000     踊り場 5000→6000
 */
const PITCH = 250;
let n = 0;
const wall = (ax: number, ay: number, bx: number, by: number, ext = false): Wall => ({ id: `w${n++}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior: ext });
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } });
const floor = (level: number, rooms: Room[], walls: Wall[], stairs: Floor['stairs']): Floor => ({ level, elevation: level === 1 ? 500 : 3100, height: 2600, ceilingHeight: 2300, walls, openings: [], rooms, stairs, outline: [[{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }]] }) as Floor;
const shell = () => [wall(0, 0, 6000, 0, true), wall(6000, 0, 6000, 5000, true), wall(6000, 5000, 0, 5000, true), wall(0, 5000, 0, 0, true)];
function house(): { floors: Floor[]; sheets: Map<number, MidSheet> } {
  n = 0;
  const lo = floor(
    1,
    [room('a', 'ホール', 'hall', 0, 0, 4000, 5000), room('b', '階段', 'stairs', 4000, 2000, 6000, 4000), room('c', '居間', 'living', 4000, 0, 6000, 2000), room('c2', '物入', 'storage', 4000, 4000, 6000, 5000)],
    [...shell(), wall(4000, 2000, 6000, 2000), wall(4000, 4000, 6000, 4000)],
    [{ id: 'F1-S1', minX: 4000, minY: 2000, maxX: 6000, maxY: 4000, kind: 'u', entry: 'w', goesUp: true, treadPitch: PITCH }],
  );
  const up = floor(
    2,
    [room('d', 'ホール', 'hall', 0, 0, 2000, 5000), room('e', 'ホール', 'hall', 2000, 2000, 2750, 4000), room('f', '吹抜', 'void', 2750, 2000, 6000, 4000), room('g', '寝室', 'bedroom', 2000, 0, 6000, 2000), room('h', '洋室', 'kids', 2000, 4000, 6000, 5000)],
    [...shell(), wall(2000, 2000, 6000, 2000), wall(2000, 4000, 6000, 4000)],
    [{ id: 'F2-S1', minX: 2750, minY: 2000, maxX: 6000, maxY: 4000, kind: 'u', entry: 'w', goesUp: false }],
  );
  const v = (x: number, y0: number, y1: number) => ({ a: { x, y: y0 }, b: { x, y: y1 } });
  const col = (x0: number, k: number, y0: number, y1: number) => Array.from({ length: k + 1 }, (_, i) => v(x0 + i * PITCH, y0, y1));
  return {
    floors: [lo, up],
    sheets: new Map([
      [1, { segs: col(4000, 4, 2060, 3940), texts: [{ str: 'UP', x: 3850, y: 3000 }] }],
      [2, { segs: [...col(2000, 3, 2060, 3940), ...col(4250, 3, 3000, 3940)], texts: [{ str: 'DN', x: 1850, y: 3000 }, { str: 'UP', x: 2900, y: 3000 }, { str: 'DN', x: 4100, y: 3500 }, { str: 'UP', x: 5150, y: 3500 }, { str: 'ホール', x: 3500, y: 2600 }] }],
    ]),
  };
}
const read = (h = house(), warnings: string[] = []) => {
  const count = readMidFloors(h.floors, (f) => h.sheets.get(f.level), { x: 0, y: 0 }, warnings);
  return { model: { name: 't', floors: h.floors, northAngleDeg: 0 } as unknown as BuildingModel, count, warnings };
};
const G = globalThis as { __NO_MID_FLOOR?: boolean };
afterEach(() => {
  delete G.__NO_MID_FLOOR;
});

describe('途中の高さの床: 読み取り', () => {
  it('UP と DN の両方が付いた 2 つの列と、下の階の昇り始めの列から、段数で高さを決める', () => {
    const { model, count, warnings } = read();
    expect(count).toBe(1);
    const [lo, up] = model.floors;
    const [m] = midLevelsOf(lo);
    expect(m.risers).toEqual({ below: 9, total: 13 });
    expect(m.offsetMm).toBe(1800);
    expect(m.name).toBe('ホール');
    expect([m.polygon[0].x, m.polygon[2].x, m.polygon[0].y, m.polygon[2].y].map(Math.round)).toEqual([2750, 4250, 2000, 4000]);
    const [s1, s2] = lo.stairs;
    expect(s1).toMatchObject({ id: 'F1-S1', kind: 'u', entry: 'w', turn: 'right', goesUp: true, toMid: m.id });
    expect(s2).toMatchObject({ kind: 'straight', entry: 'e', goesUp: true, fromMid: m.id });
    expect(up.stairs.map((s) => [s.goesUp, s.toMid, s.fromMid])).toEqual([[false, m.id, undefined], [false, undefined, m.id]]);
    expect(warnings.join()).toMatch(/図の段数から推定/);
  });

  it('部屋・面積には触らない', () => {
    const before = JSON.stringify(house().floors.map((f) => [f.rooms, f.walls, f.outline]));
    expect(JSON.stringify(read().model.floors.map((f) => [f.rooms, f.walls, f.outline]))).toBe(before);
  });

  it('スイッチを切ると、読まない', () => {
    G.__NO_MID_FLOOR = true;
    const before = JSON.stringify(house().floors);
    const { model, count } = read();
    expect(count).toBe(0);
    expect(JSON.stringify(model.floors)).toBe(before);
  });

  it('下の階の段が読めない・蹴上が成り立たないときは、作らずに要確認へ出す', () => {
    const h = house();
    h.sheets.get(1)!.texts = [];
    const a = read(h);
    expect(a.count).toBe(0);
    expect(a.model.floors[0].midLevels).toBeUndefined();
    expect(heightTodos(a.model).some((t) => /途中に、高さの違う床/.test(t.title))).toBe(true);
    const k = house();
    k.floors[0].height = 3600; // 3,600 ÷ 13 = 蹴上 277
    expect(read(k).count).toBe(0);
  });

  it('折り返し階段の戻る列 1 つの両端に UP と DN が書かれた図は、途中の床ではない（要確認にも出さない）', () => {
    const h = house();
    const s2 = h.sheets.get(2)!;
    s2.segs = s2.segs.filter((q) => q.a.x > 4000);
    const before = JSON.stringify(h.floors);
    expect(read(h).count).toBe(0);
    expect(JSON.stringify(h.floors)).toBe(before);
  });

  it('DN だけの階段（ふつうの階段）では、何も変えない', () => {
    const h = house();
    h.sheets.get(2)!.texts = h.sheets.get(2)!.texts.filter((t) => t.str !== 'UP');
    const before = JSON.stringify(h.floors);
    expect(read(h).count).toBe(0);
    expect(JSON.stringify(h.floors)).toBe(before);
  });
});

describe('途中の高さの床: 階段と確認', () => {
  it('階高を直すと、途中の床も段の割合で動く', () => {
    const [m] = midLevelsOf(read().model.floors[0]);
    expect(midOffset(m, 2860)).toBe(1980);
  });

  it('2 本の階段は、途中の床までと途中の床からに分かれ、蹴上がそろう', () => {
    const { model } = read();
    const p = planStairs(model).stairs;
    expect(p.map((s) => s.span)).toEqual([{ from: 0, to: 1800 }, { from: 1800, to: 2600 }]);
    expect(p.map((s) => Math.round(s.riser))).toEqual([200, 200]);
    const s1 = model.floors[0].stairs[0];
    const rise = stairRiseMm(s1, model.floors[0], 2600);
    const nn = effectiveStepCount(rise, s1);
    expect(nn).toBe(9);
    const lay = stairLayout(s1, nn);
    expect(lay.pieces).toHaveLength(8);
    // 戻る列は、下半分の幅で、途中の床の縁（x 4250）まで
    expect(lay.pieces[7]).toMatchObject({ i: 8, kind: 'tread' });
    expect(Math.round(lay.pieces[7].minX)).toBe(4250);
    expect(Math.round(lay.pieces[7].minY)).toBe(3000);
  });

  it('階段の成立の確認・建築の検証に、読みどおりの階段の誤報が出ない', () => {
    const { model } = read();
    expect(stairCheck(model)).toEqual([]);
    expect(buildCheck(model).filter((i) => i.kind.startsWith('stair-') && i.severity !== 'note')).toEqual([]);
  });

  it('高さ・床の下の使い方を「要確認」に出し、確認すると消える', () => {
    const { model } = read();
    const t = heightTodos(model);
    expect(t.map((x) => x.title).join()).toMatch(/\+1,800 mm は、図の段数から推定/);
    expect(t.map((x) => x.title).join()).toMatch(/下（高さ 約 1,620 mm）の使い方/);
    model.confirmed = Object.fromEntries(t.map((x) => [x.key, true])) as never;
    expect(heightTodos(model)).toEqual([]);
  });

  it('階段を動かす・消すときは床ごと。片方が無くなったら、階から階までの階段に戻す', () => {
    const { model } = read();
    const [lo, up] = model.floors;
    expect(linkedStairs(model, 1, lo.stairs[0])).toHaveLength(3);
    expect(midGroupOf(model, 2, up.stairs[0])?.mid).toBe(lo.midLevels![0]);
    lo.stairs = lo.stairs.filter((s) => s.fromMid == null);
    settleMidLevels(model);
    expect(lo.midLevels).toBeUndefined();
    expect(lo.stairs[0].toMid).toBeUndefined();
    expect(lo.stairs[0].flights).toBeUndefined();
    expect(up.stairs).toHaveLength(1);
  });

  it('階を動かすと、途中の床も動く', () => {
    const { model } = read();
    translateFloor(model.floors[0], { x: 100, y: -50 });
    expect(Math.round(model.floors[0].midLevels![0].polygon[0].x)).toBe(2850);
  });

  it('動線: 下の階のホールから、途中の床の階段へ直に昇れることにしない', () => {
    const e = roomGraph(read().model).edges;
    expect(e.get('1:a')?.some((x) => x.stairs)).toBeFalsy();
    expect(e.get('1:b')?.some((x) => x.stairs)).toBe(true);
  });
});

describe('途中の高さの床: 3D・図面・見積', () => {
  it('手すりは、吹抜に開いた縁だけ。側面は、下の階に壁の無い所を床の下の面から', () => {
    const { model } = read();
    const lo = model.floors[0];
    const g = midGuards(model, lo, lo.midLevels![0]);
    expect(g).toHaveLength(1);
    expect(g[0].map((p) => [Math.round(p.x), Math.round(p.y)]).sort((a, b) => a[1] - b[1])).toEqual([[4190, 2000], [4190, 3000]]);
    const sides = midSides(model, lo, lo.midLevels![0]).filter((s) => !s.cavity);
    expect(Math.min(...sides.map((s) => s.low))).toBe(1620);
    // 昇る列の脇の下端は、桁の下の線なりに斜めで、下の階の天井まで
    expect(sides.filter((s) => s.lowB != null).length).toBeGreaterThan(0);
    expect(Math.max(...sides.flatMap((s) => [s.low, s.lowB ?? s.low]))).toBeLessThanOrEqual(lo.ceilingHeight);
    expect(midTakeoff(model)).toMatchObject({ count: 1, area: 3, guard: 1 });
  });

  it('3D: 途中の床の板が、段数の高さに立つ（スイッチを切ると無い）', () => {
    const { model } = read();
    const tops = () => {
      const { mb } = buildBuilding(model, { exterior: exteriorById('hl-jolypat-grey') });
      let hit = false;
      for (const mesh of mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[]) {
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - 2.3) < 0.002 && Math.abs(pos.getX(i) - 2.75) < 0.002 && Math.abs(pos.getZ(i) - 2) < 0.002) hit = true;
      }
      return hit;
    };
    expect(tops()).toBe(true);
    G.__NO_MID_FLOOR = true;
    expect(tops()).toBe(false);
  });

  it('3D: 昇り始めの列の壁付けの手すりは、戻る列が上を通らない側の壁に付く', () => {
    const { mb } = buildBuilding(read().model, { exterior: exteriorById('hl-jolypat-grey') });
    const at = (z0: number, z1: number) => {
      let k = 0;
      for (const mesh of mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[]) {
        if (!mesh.name.startsWith('f.metal')) continue;
        const pos = mesh.geometry.getAttribute('position');
        // 1 段目のあたり（x 3.9〜4.2）で、段鼻から 0.8m 上
        for (let i = 0; i < pos.count; i++) if (pos.getX(i) > 3.9 && pos.getX(i) < 4.2 && pos.getY(i) > 1.35 && pos.getY(i) < 1.75 && pos.getZ(i) > z0 && pos.getZ(i) < z1) k++;
      }
      return k;
    };
    expect(at(2, 2.3)).toBeGreaterThan(0);
    expect(at(3.7, 4)).toBe(0);
  });

  it('平面図: 上の階の図に床の名前と高さ、下の階の図に頭の上の破線。DXF にも高さ', () => {
    const { model } = read();
    expect(floorPlanSvg(model, model.floors[1])).toContain('1FL+1,800');
    // 床の名前と高さは、重ねずに 2 行で（狭い床でも）
    for (const [f, names] of [[model.floors[0], ['上部ホール', '1FL+1,800']], [model.floors[1], ['ホール', '1FL+1,800']]] as const) {
      const ys = names.map((t) => [...floorPlanSvg(model, f).matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]+)</g)].filter((q) => q[3] === t && Math.abs(+q[1] - 3500) < 60).map((q) => +q[2])[0]);
      expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(150);
    }
    expect(modelToDxf(model)).toContain('1FL+1,800');
    expect(midDrawnRooms(model, model.floors[1]).map((r) => r.type)).toEqual(['hall', 'stairs', 'void', 'bedroom', 'kids', 'hall']);
  });

  it('見積: 階段の数・延床は変わらず、縁の手すりだけ増える', () => {
    const { model } = read();
    const a = takeoff(model, { grade: 'P' } as never);
    G.__NO_MID_FLOOR = true;
    const b = takeoff(read().model, { grade: 'P' } as never);
    expect(a.handrailLen).toBe(1);
    expect(b.handrailLen).toBe(0);
    // 床仕上げは、上の階の区画でまだ数えていない分だけ増える（記録 57 番）
    expect(a.flooringArea - b.flooringArea).toBeCloseTo(3, 1);
    expect({ ...a, handrailLen: 0, flooringArea: b.flooringArea, midVoid: undefined }).toEqual(b);
  });
});
