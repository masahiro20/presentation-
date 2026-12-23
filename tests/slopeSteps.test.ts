// 高低差のある敷地・地下のある家の、玄関まわりの土間と段（2026-12-23。core/stepGround.ts）:
//  - 段の足元の地面（宅盤・地形・道路の際の路面）から、土間までの高低差を求め、図面の段の数で割る
//  - 1 段が低すぎ・高すぎになるときは、無理に合わせない（余る段は立てない・足りない段は標準の踏面を足す・だめなら段なし）
//  - 段は地面に埋まらず、浮かない。車路・車庫の前には立てない
//  - 平地の家は、これまでと同じ
// 図面はどれも合成（お客様の図面の座標は入れない）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { hasSlopedGround, siteFrame, slopedStepPlan } from '../src/core/stepGround';
import { unknownsOf } from '../src/core/readiness';
import { buildBuilding } from '../src/scene/building';
import { buildLandscape, planExteriorOf } from '../src/scene/landscape';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { buildTerrainLandscape, type TerrainLandscapeInput } from '../src/scene/terrainLandscape';
import { stepSolidsOf } from '../src/scene/exteriorSteps3d';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, ExteriorStep, Floor, Opening, Room, SiteData, SiteTerrain, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const R = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const flags = globalThis as { __NO_SLOPE_STEPS?: boolean; __NO_EXT_STEPS?: boolean; __NO_CURB_CUT?: boolean; __NO_PARK_CLEAR_STEPS?: boolean };
afterEach(() => {
  delete flags.__NO_SLOPE_STEPS;
  delete flags.__NO_EXT_STEPS;
  delete flags.__NO_CURB_CUT;
  delete flags.__NO_PARK_CLEAR_STEPS;
});
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const style = exteriorById('hl-jolypat-grey');
const SITE: SiteData = { roads: [{ side: 'top', source: 'manual', widthMm: 4000 }], bounds: { top: -7000, bottom: 11000, left: -3000, right: 11500 } };

/** 8m × 6m の家。上（道路の側）の壁に玄関。土間は奥行 1500、その先へ踏面 n 枚（奥行 300） */
function house(treads: number, o: { site?: SiteData; stepless?: boolean; floor?: number; slabDepth?: number } = {}): BuildingModel {
  const O = R(0, 0, 8000, 6000);
  const walls: Wall[] = O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % 4], thickness: 150, exterior: true, outsideSign: -1 as const }));
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: O, labelPos: P(4000, 3000), area: 48 }];
  const ent: Opening = { id: 'e1', wallId: 'w0', kind: 'entrance', t0: 3000, t1: 3900, sill: 0, height: 2300 };
  const d = o.slabDepth ?? 1500;
  const steps: ExteriorStep[] = [
    { kind: 'slab', polygon: R(2500, -d, 4500, -75), top: 1, low: 1, for: 'door', ...(o.stepless ? { stepless: true } : {}) },
    ...Array.from({ length: treads }, (_, i): ExteriorStep => {
      const t = 1 - (i + 1) / (treads + 1);
      return { kind: 'tread', polygon: R(2500, -d - (i + 1) * 300, 4500, -d - i * 300), top: t, low: t, depth: i + 1, of: treads, for: 'door' };
    }),
  ];
  const f: Floor = { level: 1, elevation: o.floor ?? 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings: [ent], walls, exterior: { cars: [], trees: [], steps } };
  return { name: 't', floors: [f], northAngleDeg: 0, site: o.site ?? SITE, report };
}
/** 図面の上から下へ grad（1m あたり mm）で上がる地形。建物の上の壁（y = 0）で GL */
const slopeY = (grad: number, glMm = 0, padMm?: number): SiteTerrain => ({
  points: [P(-3000, -7000), P(11500, -7000), P(11500, 11000), P(-3000, 11000)].map((p) => ({ ...p, mm: (p.y / 1000) * grad })),
  glMm,
  roads: { top: [-7 * grad, -7 * grad] },
  ...(padMm != null ? { padMm } : {}),
});
const on = (m: BuildingModel, terrain: SiteTerrain): BuildingModel => ({ ...m, siteLevels: { source: 'manual', terrain } });
const land = (m: BuildingModel) => {
  const { meta } = buildBuilding(m, { exterior: style });
  return { meta, ...buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false }) };
};
const u = (m: BuildingModel) => unknownsOf(m).find((x) => x.key === 'exteriorSteps')!;

describe('段の足元の高さ', () => {
  it('足元が斜面にあるとき、そこの地面までの高低差を図面の段の数で割る', () => {
    // 段の足元 y = -2700（宅盤 1m の外）。その先の地面は -3150 あたりで -315mm
    const p = slopedStepPlan(on(house(4), slopeY(100)))!;
    expect(p.feet).toHaveLength(1);
    expect(p.feet[0].y).toBeCloseTo(-315, -1);
    expect(p.notes[0]).toMatchObject({ kind: 'drawn', drawn: 5, built: 5, foot: 'ground' });
    expect(p.notes[0].rise).toBe(Math.round((470 + 315) / 5));
    const y = p.solids.filter((s) => s.kind === 'tread').map((s) => s.y).sort((a, b) => b - a);
    const all = [470, ...y, p.feet[0].y];
    for (let i = 1; i < all.length; i++) expect(all[i - 1] - all[i]).toBeCloseTo(157, 0);
  });
  it('斜面の地面までは 1 段が高くなりすぎるとき、GL にならした宅盤までの段にする', () => {
    const p = slopedStepPlan(on(house(2), slopeY(200)))!;
    expect(p.notes[0]).toMatchObject({ kind: 'drawn', built: 3, foot: 'gl', rise: 157 });
    expect(p.feet[0].y).toBe(0);
  });
  it('段が道路の際まで下りているときは、足元は路面', () => {
    const near: SiteData = { ...SITE, bounds: { ...SITE.bounds, top: -4300 } };
    const t = slopeY(0);
    t.roads = { top: [-900, -900] };
    const p = slopedStepPlan(on(house(7, { site: near }), t))!;
    expect(p.feet[0]).toMatchObject({ atRoad: true, y: -900 });
    expect(p.notes[0]).toMatchObject({ kind: 'drawn', built: 8, foot: 'road', rise: Math.round(1370 / 8) });
  });
  it('__NO_SLOPE_STEPS で切ると立てない（標準のポーチ）', () => {
    const m = on(house(4), slopeY(100));
    expect(stepSolidsOf(m)).toHaveLength(5);
    flags.__NO_SLOPE_STEPS = true;
    expect(stepSolidsOf(m)).toHaveLength(0);
    expect(u(m).value).toContain('標準の形');
  });
  it('平地の家は対象にしない', () => {
    expect(hasSlopedGround(house(2))).toBe(false);
    expect(slopedStepPlan(house(2))).toBeNull();
    expect(stepSolidsOf(house(2)).every((s) => s.base === undefined)).toBe(true);
  });
});

describe('図面の段の数と高低差が合わないとき', () => {
  it('段が余るときは、上から要る段だけ立てる', () => {
    const m = on(house(8), slopeY(0));
    const p = slopedStepPlan(m)!;
    expect(p.notes[0].kind).toBe('fewer');
    expect(p.notes[0].rise).toBeGreaterThanOrEqual(130);
    expect(p.notes[0].rise).toBeLessThanOrEqual(210);
    expect(p.solids.filter((s) => s.kind === 'tread')).toHaveLength(p.notes[0].built - 1);
    expect(u(m).basis).toContain('図面の段は 9 段だが');
  });
  it('段が足りないときは、標準の踏面を足して、1 段を高くしない', () => {
    // 床が高い: 3 段で割ると 1 段 257mm
    const m = on(house(2, { floor: 800 }), slopeY(0));
    const p = slopedStepPlan(m)!;
    expect(p.notes[0]).toMatchObject({ kind: 'more', drawn: 3, built: 4 });
    expect(p.notes[0].rise).toBeLessThanOrEqual(210);
    expect(p.solids.filter((s) => s.kind === 'tread')).toHaveLength(3);
    expect(u(m).basis).toContain('標準の踏み面で足した');
  });
  it('道路の際で外へ足せないときは、土間の側へ足し、その分の土間を切る', () => {
    const near: SiteData = { ...SITE, bounds: { ...SITE.bounds, top: -5700 } };
    const t = slopeY(0);
    t.roads = { top: [-1100, -1100] };
    const p = slopedStepPlan(on(house(6, { site: near, slabDepth: 3600 }), t))!;
    expect(p.notes[0]).toMatchObject({ kind: 'more', drawn: 7, built: 8, foot: 'road' });
    const slab = p.solids.filter((s) => s.kind === 'slab').flatMap((s) => s.poly.map((q) => q.y));
    expect(Math.min(...slab)).toBeCloseTo(-3300, -1);
  });
  it('どうしても合わないときは段を立てず、土間だけにして理由を出す', () => {
    const m = on(house(1, { floor: 1600 }), slopeY(0));
    const p = slopedStepPlan(m)!;
    expect(p.notes[0].kind).toBe('none');
    expect(p.solids.map((s) => s.kind)).toEqual(['slab']);
    expect(u(m).value).toContain('立てていない');
    expect(u(m).basis).toContain('合わない');
    expect(u(m).confidence).toBeLessThan(0.5);
  });
  it('段の線が無い土間には標準の踏み段を付ける', () => {
    expect(slopedStepPlan(on(house(0, { stepless: true }), slopeY(0)))!.notes[0]).toMatchObject({ kind: 'more', drawn: 0, built: 3, rise: 157 });
  });
});

describe('地面とのつじつま', () => {
  it.each([['道路が低い', 100], ['道路が高い', -100], ['大きく低い', 220]])('%s: 段は地面に埋まらず、浮かない', (_n, grad) => {
    const m = on(house(4), slopeY(grad));
    const l = land(m);
    const at = l.site.groundAt!;
    const p = slopedStepPlan(m)!;
    for (const s of p.solids) {
      const [x0, x1] = [Math.min(...s.poly.map((q) => q.x)), Math.max(...s.poly.map((q) => q.x))];
      const [y0, y1] = [Math.min(...s.poly.map((q) => q.y)), Math.max(...s.poly.map((q) => q.y))];
      for (const a of [0.03, 0.5, 0.97])
        for (const b of [0.03, 0.5, 0.97]) {
          const g = at((x0 + (x1 - x0) * a) / 1000, (y0 + (y1 - y0) * b) / 1000) * 1000;
          expect(g).toBeLessThan(s.y - 20);
          expect(g).toBeGreaterThan(s.base);
        }
    }
    // 段の下の平らな所は、足元の高さ
    for (const f of p.feet) expect(at(f.at.x / 1000, f.at.y / 1000 - 0.4)).toBeCloseTo(f.y / 1000, 2);
  });
  it('宅盤をならさない地形で、土間・段のまわりが高くても、上の面より地面が出ない', () => {
    const m = on(house(4), slopeY(-250, 0, 0));
    const at = land(m).site.groundAt!;
    for (const s of slopedStepPlan(m)!.solids) {
      const c = { x: s.poly.reduce((t, q) => t + q.x, 0) / 4000, z: s.poly.reduce((t, q) => t + q.y, 0) / 4000 };
      expect(at(c.x, c.z) * 1000).toBeLessThan(s.y - 20);
    }
  });
  it.each([['道路が低い', 100], ['道路が高い', -160]])('%s: 真上から見て、段の上に擁壁・地面が突き出ない。段の横の擁壁の天端も宙に浮かない', (_n, grad) => {
    const m = on(house(4), slopeY(grad));
    const { mb, meta } = buildBuilding(m, { exterior: style });
    const l = buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false });
    const g = new THREE.Group();
    const mat = () => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    g.add(mb.build(mat), l.mb.build(mat), l.walls.build(mat));
    g.updateMatrixWorld(true);
    const down = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 1.2, z), new THREE.Vector3(0, -1, 0), 0, 6).intersectObject(g, true)[0];
    for (let x = 2.55; x < 4.5; x += 0.13) for (let z = -2.65; z < -0.3; z += 0.11) expect(down(x, z).object.userData.matKey).toBe('l.porch');
    // 擁壁の天端は、その下の地面から 10cm も離れない
    const at = l.site.groundAt!;
    for (let x = 1.6; x < 5.4; x += 0.09)
      for (let z = -4.2; z < -1.3; z += 0.13) {
        const h = down(x, z);
        if (h.object.userData.matKey !== 'l.retain') continue;
        const near = Math.max(...[-0.06, 0, 0.06].flatMap((dx) => [-0.06, 0, 0.06].map((dz) => at(x + dx, z + dz))));
        expect(h.point.y - near).toBeLessThan(0.1);
      }
  });
  it('段の掘り込みを横切る宅盤の縁の擁壁は、掘り込みの線で切れる（斜めの切れ端が段の上に出ない）', () => {
    // 宅盤の右の縁 x = 2 が、段の掘り込み（x 1〜3・z -3.1〜-1.05）を横切る
    const corners = [P(-9000, -9000), P(9000, -9000), P(9000, 9000), P(-9000, 9000)].map((p) => ({ ...p, mm: -800 }));
    const walls = new MeshBuilder();
    buildTerrainLandscape(
      {
        terrain: { points: corners, glMm: 0, padMm: 0 },
        ext: { minX: -6000, minY: -6000, maxX: 6000, maxY: 6000 },
        min: new THREE.Vector2(-6, -6),
        max: new THREE.Vector2(6, 6),
        bbox: new THREE.Box3(new THREE.Vector3(-1, 0, 3), new THREE.Vector3(1, 3, 5)),
        roadSide: 'top',
        roadSides: new Set(['top'] as const),
        roadWidths: { top: 4 },
        approach: null,
        parking: null,
        glRects: [{ x0: -2, z0: -5, x1: 2, z1: 2 }],
        steps: { digs: [{ r: { x0: 1, z0: -3.1, x1: 3, z1: -1.05 }, y: -1.5 }], landings: [] },
      } as unknown as TerrainLandscapeInput,
      new MeshBuilder(),
      walls,
    );
    const g = new THREE.Group();
    g.add(walls.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })));
    g.updateMatrixWorld(true);
    const hits = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 2, z), new THREE.Vector3(0, -1, 0), 0, 5).intersectObject(g, true).length;
    for (let x = 1.05; x < 2.97; x += 0.05) for (let z = -3.08; z < -1.07; z += 0.03) expect(hits(x, z)).toBe(0);
    expect(hits(1.9, -3.3)).toBeGreaterThan(0); // 掘り込みの外の擁壁は残る
  });
  it('段が道路の際まで下りる所は、縁石を切り下げる（いちばん下の段の上に掛からない）', () => {
    const near: SiteData = { ...SITE, bounds: { ...SITE.bounds, top: -3530 } }; // 段の先は y = -3600。敷地の線より 7cm 外
    const t = slopeY(0);
    t.roads = { top: [-900, -900] };
    const m = on(house(7, { site: near }), t);
    const curbTop = (x: number) => {
      const g = land(m).mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      g.updateMatrixWorld(true);
      return new THREE.Raycaster(new THREE.Vector3(x, 1, -3.56), new THREE.Vector3(0, -1, 0), 0, 4).intersectObject(g, true).find((h) => h.object.userData.matKey === 'l.curb')!.point.y;
    };
    expect(curbTop(3.5)).toBeCloseTo(-0.88, 2); // 段の前
    expect(curbTop(1)).toBeCloseTo(-0.78, 2); // 段の無い所
    flags.__NO_CURB_CUT = true;
    expect(curbTop(3.5)).toBeCloseTo(-0.78, 2);
  });
  it('標準の駐車場は、段を下りた所の踊り場をよける', () => {
    // 段は右へ下りる（踊り場 x 5.6〜6.5m）。標準の駐車場は玄関の右に寄る
    const m = on(house(0), slopeY(0));
    const f = m.floors[0];
    f.exterior!.steps = [
      { kind: 'slab', polygon: R(2500, -1500, 5000, -75), top: 1, low: 1, for: 'door' },
      ...[1, 2].map((i): ExteriorStep => ({ kind: 'tread', polygon: R(4700 + i * 300, -1500, 5000 + i * 300, -75), top: 1 - i / 3, low: 1 - i / 3, depth: i, of: 2, for: 'door' })),
    ];
    const foot = slopedStepPlan(m)!.feet[0].landing;
    const hit = () => {
      const p = land(m).plan.paving.filter((q) => q.key === 'l.driveway')[0].pts;
      const [x0, x1, z0, z1] = [Math.min(...p.map((q) => q.x)), Math.max(...p.map((q) => q.x)), Math.min(...p.map((q) => q.z)), Math.max(...p.map((q) => q.z))].map((v) => v * 1000);
      return Math.min(x1, foot.maxX) - Math.max(x0, foot.minX) > 0 && Math.min(z1, foot.maxY) - Math.max(z0, foot.minY) > 0;
    };
    expect(hit()).toBe(false);
    flags.__NO_PARK_CLEAR_STEPS = true;
    expect(hit()).toBe(true);
  });
  it('外構と同じ敷地の四角・道路の側で考えている', () => {
    for (const site of [SITE, { roads: [] }, { roads: [{ side: 'left', source: 'text' }, { side: 'bottom', source: 'text' }], bounds: { left: -2000, bottom: 12500 } }] as SiteData[]) {
      const m = on(house(2, { site }), slopeY(50));
      const l = land(m);
      const f = siteFrame(m)!;
      expect([l.site.min.x, l.site.min.y, l.site.max.x, l.site.max.y].map((v) => Math.round(v * 1000))).satisfy((v: number[]) => v.every((x, i) => Math.abs(x - [f.site.minX, f.site.minY, f.site.maxX, f.site.maxY][i]) < 100)); // 角を閉じた壁の厚みの分だけ違う
      const v = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }[f.road];
      expect([l.site.roadDir.x + 0, l.site.roadDir.z + 0]).toEqual(v);
    }
  });
});

describe('地下のある家', () => {
  /** 地下の車庫が左の道路に開く家。gate = 車の出入口の位置（左の壁の上から mm） */
  const base = (): BuildingModel => {
    const m = house(3);
    const O = R(0, 0, 8000, 6000);
    const walls: Wall[] = O.map((a, i) => ({ id: `b${i}`, a, b: O[(i + 1) % 4], thickness: 150, exterior: true, outsideSign: -1 as const }));
    m.site = { roads: [{ side: 'left', source: 'manual', widthMm: 4000 }], bounds: { top: -7000, bottom: 11000, left: -3000, right: 11500 } };
    m.floors.unshift({ level: 0, elevation: -2400, height: 2900, ceilingHeight: 2400, outline: [O], rooms: [], stairs: [], walls, openings: [{ id: 's1', wallId: 'b3', kind: 'shutter', t0: 500, t1: 5500, sill: 0, height: 2300 }] });
    return m;
  };
  it('仮の地形（推定）で足元を決め、推定と断る', () => {
    const m = base();
    const p = slopedStepPlan(m)!;
    expect(p.source).toBe('basement');
    expect(p.solids.length).toBeGreaterThan(1);
    expect(u(m).basis).toContain('仮の地形（推定）');
    expect(u(m).confidence).toBeLessThan(0.5);
  });
  it('車路に掛かる土間・段は立てない', () => {
    const m = base();
    const f = m.floors[1];
    f.exterior!.steps = f.exterior!.steps!.map((s) => ({ ...s, polygon: s.polygon.map((q) => P(q.x - 5000, q.y + 4500)) }));
    expect(slopedStepPlan(m)).toBeNull();
    expect(stepSolidsOf(m)).toHaveLength(0);
  });
});

describe('アプローチ', () => {
  it('段の足元から、足元の高さで道路の側へ出る', () => {
    const m = on(house(4), slopeY(100));
    const l = land(m);
    // 段の足元の先（y = -4.5m）の通路は、足元と同じ高さ
    expect(l.site.groundAt!(3.5, -4)).toBeCloseTo(slopedStepPlan(m)!.feet[0].y / 1000, 2);
    let n = 0;
    l.walls.build(() => new THREE.MeshBasicMaterial()).traverse((o) => { if (o.userData.matKey === 'l.approach') n++; });
    expect(n).toBeGreaterThan(0); // 道路との差は際の階段で
  });
});
