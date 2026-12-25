import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel } from '../src/core/types';
import { cutPolygon, cutRoom, headIssues, joinCut, removeSkipFloor, risersFor, setSkipFloor, skipDecks, skipGuards, skipLabel, skipSteps, skipTakeoff, syncSkipFloors } from '../src/core/skipFloor';
import { heightTodos } from '../src/core/heightTodo';
import { settleBasement } from '../src/core/basement';
import { translateFloor } from '../src/core/floorAlign';
import { polygonArea } from '../src/core/geometry';
import { buildBuilding } from '../src/scene/building';
import { floorPlanSvg } from '../src/drawings/plan';
import { modelToDxf } from '../src/drawings/dxf';
import { takeoff } from '../src/estimate/areas';
import { rebuildFloor, type RoomLabel } from '../src/parser/assemble';
import { midLevelsOf } from '../src/core/midLevels';
import { findRoom, plainHouse, twoStepHouse } from './fixtures/skipHouses';

const G = globalThis as { __NO_SKIP_FLOOR?: boolean };
afterEach(() => {
  delete G.__NO_SKIP_FLOOR;
});
const skip = (m: BuildingModel, level: number, name: string, side: 'lo' | 'up', h: number) => setSkipFloor(m, m.floors.find((f) => f.level === level)!, findRoom(m, level, name), side, h)!;
const deck = (m: BuildingModel, name: string) => skipDecks(m).find((d) => d.room.name === name)!;
const mesh3d = (m: BuildingModel) => {
  const { mb } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
  return mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[];
};
const OPTS = { grade: 'P' as const, eavesMm: 100, pitch: 0.5, roofType: 'gable' as const, solido: 'none' as const };
/** 範囲の中の、上向きの面の高さ (m)。1 階の床から測る */
const topsAt = (m: BuildingModel, x: number, z: number) => {
  const ray = new THREE.Raycaster();
  const ys: number[] = [];
  for (const o of mesh3d(m)) {
    (o.material as THREE.Material).side = THREE.DoubleSide;
    ray.set(new THREE.Vector3(x, 20, z), new THREE.Vector3(0, -1, 0));
    for (const h of ray.intersectObject(o)) ys.push(Math.round((h.point.y - m.floors[0].elevation / 1000) * 100) / 100);
  }
  return ys;
};
const all = (m: BuildingModel) => JSON.stringify([takeoff(m, OPTS), floorPlanSvg(m, m.floors[0]), floorPlanSvg(m, m.floors[1]), modelToDxf(m), mesh3d(m).map((o) => [o.name, o.geometry.getAttribute('position').count])]);

describe('スキップフロア: 決まり', () => {
  it('段の数は蹴上 200 を目安に、230 以下', () => {
    expect([150, 230, 400, 700, 900, 1400, 1500].map(risersFor)).toEqual([1, 1, 2, 4, 5, 7, 8]);
    for (let d = 150; d < 3000; d += 10) expect(d / risersFor(d)).toBeLessThanOrEqual(230);
  });

  it('範囲を切り出すと、面積の合計は変わらず、戻すと元の形になる', () => {
    const m = plainHouse();
    const f = m.floors[0];
    const r = findRoom(m, 1, 'LDK');
    const before = Math.abs(polygonArea(r.polygon));
    const piece = cutRoom(f, r, { minX: 100, minY: 200, maxX: 2730, maxY: 2730 })!;
    expect(piece.cut).toEqual({ minX: 0, minY: 0, maxX: 2730, maxY: 2730 });
    expect(Math.abs(polygonArea(piece.polygon)) + Math.abs(polygonArea(r.polygon))).toBeCloseTo(before, 0);
    expect(joinCut(f, piece)).toBe(r);
    expect(Math.abs(polygonArea(r.polygon))).toBeCloseTo(before, 0);
    expect(r.polygon).toHaveLength(4);
    // 部屋を 2 つに割る囲み方・小さすぎる範囲は断る
    expect(cutPolygon(r.polygon, { minX: 0, minY: 3000, maxX: 5460, maxY: 4000 })).toBeNull();
    expect(cutPolygon(r.polygon, { minX: 1000, minY: 1000, maxX: 1400, maxY: 1600 })).toBeNull();
  });
});

describe('スキップフロア: 部屋の広さ', () => {
  it('上の階の図の部屋を 1 階の床から 1,400 に: 床・天井高・面積・段・手すり', () => {
    const m = plainHouse();
    const area = takeoff(m, OPTS).totalArea;
    skip(m, 2, '書斎', 'up', 1400);
    const d = deck(m, '書斎');
    expect(skipLabel(d)).toBe('1FL+1,400');
    expect(d.room.floorOffset).toBe(-1500);
    const steps = skipSteps(m, [d], d);
    expect(steps.length).toBeGreaterThan(0);
    for (const s of steps) expect(s.riser).toBeLessThanOrEqual(230);
    // 2 階のホール（2,900）へ昇る段: 1,500 を 8 段
    expect(steps.map((s) => [Math.round(s.from), Math.round(s.to), s.risers])).toContainEqual([1400, 2900, 8]);
    expect(topsAt(m, 8.6, 0.5)).toContain(1.4);
    expect(topsAt(m, 8.6, 0.5)).not.toContain(2.9);
    expect(topsAt(m, 1, 1)).toContain(2.9);
    expect(takeoff(m, OPTS).totalArea).toBeCloseTo(area, 5); // 二重に数えない
    // ホールに面した縁（3640〜5460）に手すり
    const g = skipGuards(m, [d], d);
    expect(g.length).toBeGreaterThan(0);
    expect(skipTakeoff(m)!.guard).toBeGreaterThan(0);
  });

  it('1 階の図の部屋を 700 上げる: 台の床と段。手すりは人が選べる', () => {
    const m = plainHouse();
    const piece = cutRoom(m.floors[0], findRoom(m, 1, 'LDK'), { minX: 0, minY: 0, maxX: 2730, maxY: 2730 })!;
    setSkipFloor(m, m.floors[0], piece, 'lo', 700);
    const d = deck(m, piece.name);
    expect(topsAt(m, 1, 1)).toContain(0.7);
    const [s] = skipSteps(m, [d], d);
    expect([s.from, s.to, s.risers]).toEqual([0, 700, 4]);
    expect(skipGuards(m, [d], d).length).toBeGreaterThan(0);
    d.m.guard = 'none';
    expect(skipGuards(m, [d], d)).toEqual([]);
    d.m.steps = [];
    expect(skipSteps(m, [d], d)).toEqual([]);
  });

  it('平面図・DXF に「1FL+…」が入り、下の階の図には頭の上を渡る床が出る', () => {
    const m = plainHouse();
    skip(m, 2, '書斎', 'up', 1400);
    expect(floorPlanSvg(m, m.floors[1])).toMatch(/1FL\+1,400/);
    expect(floorPlanSvg(m, m.floors[0])).toMatch(/上部/);
    expect(modelToDxf(m)).toMatch(/1FL\+1,400/);
  });

  it('階高を変えても 1 階の床からの高さは変わらない。部屋の側で段差を変えると高さが付いてくる。やめると元に戻る', () => {
    const m = plainHouse();
    const before = all(m);
    const mid = skip(m, 2, '書斎', 'up', 1400);
    m.floors[0].height = 3000;
    m.floors[1].elevation = 3500;
    settleBasement(m);
    expect(findRoom(m, 2, '書斎').floorOffset).toBe(-1600);
    expect(deck(m, '書斎').h).toBe(1400);
    findRoom(m, 2, '書斎').floorOffset = -1000;
    syncSkipFloors(m);
    expect(deck(m, '書斎').h).toBe(2000);
    translateFloor(m.floors[0], { x: 0, y: 0 });
    m.floors[0].height = 2900;
    m.floors[1].elevation = 3400;
    removeSkipFloor(m, mid);
    expect(m.floors[0].midLevels).toBeUndefined();
    expect(all(m)).toBe(before);
  });

  it('保存・読み込み（JSON）で変わらず、切り替えを切ると床も段も手すりも出ない', () => {
    const m = plainHouse();
    skip(m, 2, '書斎', 'up', 1400);
    const copy = JSON.parse(JSON.stringify(m)) as BuildingModel;
    expect(all(copy)).toBe(all(m));
    G.__NO_SKIP_FLOOR = true;
    expect(skipDecks(m)).toEqual([]);
    expect(skipTakeoff(m)?.count ?? 0).toBe(0);
  });

  it('方眼の作り直しで、高さ・切り出した範囲が残る（面積の合計も）', () => {
    const m = plainHouse();
    const f = m.floors[0];
    const piece = cutRoom(f, findRoom(m, 1, 'LDK'), { minX: 0, minY: 0, maxX: 2730, maxY: 2730 })!;
    setSkipFloor(m, f, piece, 'lo', 700);
    skip(m, 2, '書斎', 'up', 1400);
    const labels: RoomLabel[] = f.rooms.map((r) => ({ name: r.name, type: r.type, x: r.labelPos.x, y: r.labelPos.y, floorOffset: r.floorOffset, ...(r.cut ? { cut: r.cut } : {}) }));
    const nf = rebuildFloor(f, labels, 0);
    m.floors[0] = nf;
    syncSkipFloors(m);
    expect(nf.midLevels).toHaveLength(2);
    const p = nf.rooms.find((r) => r.cut)!;
    expect(p.floorOffset).toBe(700);
    expect(p.area).toBeCloseTo(7.45, 1);
    expect(deck(m, '書斎').h).toBe(1400);
  });
});

describe('スキップフロア: 2 つ続く形', () => {
  it('1 階の図の部屋（+900）→ 2 階の図の部屋（+1,900）→ 2 階: 3 つの段でつながり、間の下の階の壁は床で止まる', () => {
    const m = twoStepHouse();
    skip(m, 1, '和室', 'lo', 900);
    skip(m, 2, '書斎', 'up', 1900);
    expect(topsAt(m, 8.6, 0.5)).toContain(0.9);
    expect(topsAt(m, 4, 0.6)).toContain(1.9);
    const ds = skipDecks(m);
    expect(ds).toHaveLength(2);
    const steps = ds.flatMap((d) => skipSteps(m, ds, d));
    const legs = steps.map((s) => [Math.round(s.from), Math.round(s.to)]);
    expect(legs).toContainEqual([900, 1900]);
    expect(legs).toContainEqual([1900, 2900]);
    expect(steps.every((s) => s.riser <= 230)).toBe(true);
    // 和室と書斎の間（x=5460）の下の階の壁は、書斎の床より上に出ない（段の口がふさがらない）
    const s = steps.find((q) => Math.round(q.from) === 900 && Math.round(q.to) === 1900)!;
    const above = topsAt(m, 5.46, s.step.y / 1000).filter((y) => y > 1.95 && y < 4.5);
    expect(above).toEqual([]);
  });
});

describe('スキップフロア: 要確認', () => {
  it('床の下の低い所・段・面積と階数の扱いを出し、確認すると消える。途中の床の無い家には何も出ない', () => {
    const m = plainHouse();
    expect(heightTodos(m).filter((t) => t.key.includes('skip'))).toEqual([]);
    skip(m, 2, '書斎', 'up', 1400);
    const heads = headIssues(m);
    expect(heads.some((h) => h.where === 'under' && h.room?.name === '納戸')).toBe(true);
    const list = heightTodos(m).filter((t) => t.key.includes(':skip-'));
    const text = list.map((t) => `${t.title} ${t.detail}`).join('\n');
    expect(text).toMatch(/設計・審査機関に確認/);
    expect(text).toMatch(/推定/);
    expect(text).toMatch(/施行令 23 条/);
    expect(text).toMatch(/社内で確認/); // 納戸は居室でないので、法令の数字は出さない
    expect(new Set(list.map((t) => t.key)).size).toBe(list.length);
    m.confirmed = Object.fromEntries(list.map((t) => [t.key, 'x']));
    expect(heightTodos(m).filter((t) => t.key.includes(':skip-'))).toEqual([]);
  });

  it('居室が低いときは条文つき。戸の前の段差は、その場で段を付けられる', () => {
    const m = plainHouse();
    skip(m, 2, '寝室', 'up', 2000);
    const list = () => heightTodos(m).filter((t) => t.key.includes(':skip-'));
    expect(list().some((t) => /LDK/.test(t.title) && /21 条/.test(t.detail))).toBe(true);
    const d = deck(m, '寝室');
    d.m.steps = [];
    const door = list().find((t) => t.key.includes('skip-door'))!;
    expect(door.title).toMatch(/900 mm の段差/);
    door.fix!.apply(m);
    expect(skipSteps(m, skipDecks(m), deck(m, '寝室')).map((s) => [s.from, s.to])).toEqual([[2000, 2900]]);
    expect(list().some((t) => t.key.includes('skip-door'))).toBe(false);
  });

  it('図面から読んだ途中の床に向いた戸: 「上の階のまま」「途中の高さにする」のどちらかで決まる', () => {
    const make = () => {
      const m = plainHouse();
      // 2 階のホールの右上（3640〜5460 × 0〜3640）を、読み取った途中のホールとし、書斎の戸がそこへ向く
      const [lo, up] = m.floors;
      const w = { ...up.walls.find((q) => q.a.x === 3640 && q.b.x === 3640)!, id: 'wx', a: { x: 5460, y: 0 }, b: { x: 5460, y: 3640 } };
      up.walls.push(w);
      up.openings.push({ id: 'ox', wallId: 'wx', kind: 'door', t0: 1000, t1: 1800, sill: 0, height: 2000 });
      lo.midLevels = [{ id: 'F1-M1', name: 'ホール', offsetMm: 1500, polygon: [{ x: 3640, y: 0 }, { x: 5460, y: 0 }, { x: 5460, y: 3640 }, { x: 3640, y: 3640 }], askDoors: ['ox'] }];
      return m;
    };
    const ask = (m: BuildingModel) => heightTodos(m).find((t) => t.key.includes('mid-door'));
    const a = make();
    expect(ask(a)!.choices!.map((c) => c.label)).toEqual(['書斎は2階の高さのまま', '書斎も途中の高さ（1FL+1,500）にする']);
    ask(a)!.choices![0].apply(a);
    expect(ask(a)).toBeUndefined();
    expect(skipDecks(a)).toEqual([]);
    const b = make();
    ask(b)!.choices![1].apply(b);
    expect(ask(b)).toBeUndefined();
    expect(findRoom(b, 2, '書斎').floorOffset).toBe(-1400);
    expect(midLevelsOf(b.floors[0])).toHaveLength(1);
    expect(topsAt(b, 8.6, 0.5)).toContain(1.5);
  });
});
