// 外構（2026-12-22。お客様の図面の点検から）:
//  - 図面に車の記号があるとき、駐車場はその区画だけ（標準の駐車場を重ねない）。車の量塊は既定では置かない（__PLAN_CARS で置く）
//  - 玄関アプローチは、玄関から建物をよけて道路まで続く（横向き・奥まった玄関でも、建物の中を通らない）
//  - 標準の駐車場は、掃き出し窓・勝手口の前をふさがない
//  - 庭のしつらえ（デッキ・芝）は、敷地の線の外へ出ない
//  - 階ごとに敷地の線を描いた図面では、隣の階の図の敷地線・文字を混ぜない
//  - 図面に根拠が無く標準にした外構（道路の向き・敷地の広さ・駐車場）は「要確認」に出る
// 図面はどれも合成（お客様の図面の座標は入れない）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { buildLandscape, planExteriorOf } from '../src/scene/landscape';
import { beforeCarGate, groundOpenings, inPoly, routeApproach, STALL_L, STALL_W } from '../src/scene/exteriorWorks';
import { PLAN_CAR_KEY, buildPlanCar } from '../src/scene/planCar3d';
import { applyGroundMix, applyThinLineFade } from '../src/scene/groundMix';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { keepOwnSiteMarks, type SiteText } from '../src/parser/site';
import { unknownsOf } from '../src/core/readiness';
import { exteriorById } from '../src/styles/presets';
import type { Seg } from '../src/parser/walls';
import type { BuildingModel, Floor, Opening, Room, SiteData, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const wallsOf = (O: Vec2[]): Wall[] => O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
const flags = globalThis as { __NO_OPENING_CLEAR?: boolean; __NO_PLAN_STALLS?: boolean; __PLAN_CARS?: boolean; __NO_APPROACH_ROUTE?: boolean; __NO_SITE_CLIP?: boolean; __NO_SITE_OWN?: boolean; __NO_SITE_UNKNOWN?: boolean; __NO_STALL_FIT?: boolean; __NO_STALL_DRIVE?: boolean; __NO_GROUND_MIX?: boolean; __NO_DRIP_CLEAN?: boolean };
afterEach(() => {
  for (const k of ['__NO_OPENING_CLEAR', '__NO_PLAN_STALLS', '__PLAN_CARS', '__NO_APPROACH_ROUTE', '__NO_SITE_CLIP', '__NO_SITE_OWN', '__NO_SITE_UNKNOWN', '__NO_STALL_FIT', '__NO_STALL_DRIVE', '__NO_GROUND_MIX', '__NO_DRIP_CLEAN'] as const) delete flags[k];
});

const SITE: SiteData = { roads: [{ side: 'top', source: 'manual', widthMm: 4000 }], bounds: { top: -7000, bottom: 11000, left: -3000, right: 11500 } };
/**
 * 8m × 6m の平屋。北（図面の上）が道路。w0 = 北、w1 = 東、w2 = 南、w3 = 西。
 * 窓・戸は引数で。車は図面の記号（mm と向き）
 */
function house(openings: Opening[], cars: { x: number; y: number; rot: number }[] = [], site: SiteData = SITE): BuildingModel {
  const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: O, labelPos: P(4000, 3000), area: 48 }];
  const f1: Floor = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings, walls: wallsOf(O), exterior: { cars, trees: [] } };
  return { name: 't', floors: [f1], northAngleDeg: 0, site, report };
}
const ENT_N: Opening = { id: 'e1', wallId: 'w0', kind: 'entrance', t0: 1000, t1: 1900, sill: 0, height: 2300 };
/** 東の壁（w1: (8000,0) → (8000,6000)）の奥のほうの玄関 */
const ENT_E: Opening = { id: 'e1', wallId: 'w1', kind: 'entrance', t0: 4000, t1: 4900, sill: 0, height: 2300 };
const SWEEP_S: Opening = { id: 's1', wallId: 'w2', kind: 'window', t0: 2500, t1: 5000, sill: 0, height: 2000 };

const style = exteriorById('hl-jolypat-grey');
const land = (m: BuildingModel) => {
  const { meta } = buildBuilding(m, { exterior: style });
  return { meta, ...buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false }) };
};
type Pave = { key: string; pts: { x: number; z: number }[] };
const boxOf = (p: Pave) => ({ x0: Math.min(...p.pts.map((q) => q.x)), x1: Math.max(...p.pts.map((q) => q.x)), z0: Math.min(...p.pts.map((q) => q.z)), z1: Math.max(...p.pts.map((q) => q.z)) });
const paving = (l: ReturnType<typeof land>, key: string) => (l.plan.paving as unknown as Pave[]).filter((p) => p.key === key).map(boxOf);

const hasKey = (l: ReturnType<typeof land>, key: string) => {
  let n = 0;
  for (const part of [l.mb, ...l.parts.props.map((q) => q.mb)]) part.build(() => new THREE.MeshBasicMaterial()).traverse((o) => { if ((o as THREE.Mesh).isMesh && o.userData.matKey === key) n++; });
  return n;
};

describe('図面の車の記号があるとき', () => {
  // 車は建物の北、道路（北）へ頭を向けて 1 台
  const m = () => house([ENT_N, SWEEP_S], [{ x: 5500, y: -3600, rot: 90 }]);
  it('駐車場は車の区画と道路までの乗り入れだけ（幅は 1 台分）。標準の 2 台分を重ねない', () => {
    const d = paving(land(m()), 'l.driveway');
    expect(d.length).toBeGreaterThan(0);
    for (const b of d) {
      expect(b.x0).toBeGreaterThan(5.5 - STALL_W / 2 - 0.05);
      expect(b.x1).toBeLessThan(5.5 + STALL_W / 2 + 0.05);
    }
    // 区画は車の長さ、乗り入れは道路の際まで
    expect(Math.min(...d.map((b) => b.z0))).toBeCloseTo(-7, 1);
    expect(Math.max(...d.map((b) => b.z1))).toBeCloseTo(-3.6 + STALL_L / 2, 1);
  });
  it('__NO_PLAN_STALLS で切ると、標準の駐車場（2 台分の幅）が重なる', () => {
    flags.__NO_PLAN_STALLS = true;
    expect(paving(land(m()), 'l.driveway').some((b) => b.x1 - b.x0 > STALL_W + 1)).toBe(true);
  });
  it('車の量塊は、既定では置かない（駐車の位置は区画と目地で伝える）', () => {
    const l = land(m());
    expect(l.site.cars ?? []).toHaveLength(0);
    expect(hasKey(l, PLAN_CAR_KEY)).toBe(0);
    expect(hasKey(l, 'l.drivewayJoint')).toBeGreaterThan(0);
  });
  it('__PLAN_CARS を立てると、車がその位置・向きに置かれ、外観の手がかり（site.cars）にも入る', () => {
    flags.__PLAN_CARS = true;
    const l = land(m());
    expect(l.site.cars).toHaveLength(1);
    expect(l.site.cars![0].x).toBeCloseTo(5.5, 2);
    expect(l.site.cars![0].z).toBeCloseTo(-3.6, 2);
    expect(Math.abs(l.site.cars![0].dirZ)).toBeCloseTo(1, 3);
    expect(hasKey(l, PLAN_CAR_KEY)).toBeGreaterThan(0);
  });
  it('高低差のある敷地では、旗を立てても車は置かない（浮く・埋まるのを避ける）', () => {
    flags.__PLAN_CARS = true;
    const mm = m();
    mm.siteLevels = { roadMm: -600 };
    const l = land(mm);
    expect(l.site.cars ?? []).toHaveLength(0);
    expect(hasKey(l, PLAN_CAR_KEY)).toBe(0);
  });
});

describe('玄関アプローチの道筋', () => {
  // 北が道路。玄関は東の壁の奥（北の角から 4.45m）
  const inHouse = (b: { x0: number; x1: number; z0: number; z1: number }) => b.x0 < 7.9 && b.x1 > 0.1 && b.z0 < 5.9 && b.z1 > 0.1;
  it('横向きの玄関でも、玄関の前から建物をよけて道路の際まで続く', () => {
    const a = paving(land(house([ENT_E, SWEEP_S])), 'l.approach');
    expect(a.length).toBeGreaterThan(0);
    // 玄関の前（東へ 1.75m 出た所）を通る
    expect(a.some((b) => b.x0 < 9.75 && b.x1 > 9.75 && b.z0 < 4.45 && b.z1 > 4.4)).toBe(true);
    // 道路の際まで
    expect(Math.min(...a.map((b) => b.z0))).toBeLessThan(-6.9);
    // 建物の中を通らない
    expect(a.some(inHouse)).toBe(false);
  });
  it('__NO_APPROACH_ROUTE で切ると、玄関の前に届かない（道路側の壁の前の帯だけ）', () => {
    flags.__NO_APPROACH_ROUTE = true;
    const a = paving(land(house([ENT_E, SWEEP_S])), 'l.approach');
    expect(a.some((b) => b.x0 < 9.75 && b.x1 > 9.75 && b.z0 < 4.45 && b.z1 > 4.4)).toBe(false);
  });
  it('routeApproach: 建物の角を回り、曲がりは少なく、建物の外形から幅の半分は離れる', () => {
    const blocked = [[{ x: 0, z: 0 }, { x: 8, z: 0 }, { x: 8, z: 6 }, { x: 0, z: 6 }]];
    // 南の面の玄関（道路は北）: 南へ出て、東か西を回って北へ
    const pts = routeApproach({ start: { x: 4, z: 7.75 }, startDir: { x: 0, z: 1 }, min: { x: -3, z: -7 }, max: { x: 11.5, z: 11 }, road: { x: 0, z: -1 }, blocked, slow: [] })!;
    expect(pts).toBeTruthy();
    expect(pts.length).toBeLessThanOrEqual(4);
    expect(pts[pts.length - 1].z).toBeLessThan(-6.5);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      for (let t = 0; t <= 1; t += 0.05) {
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        expect(x > -0.6 && x < 8.6 && z > -0.6 && z < 6.6).toBe(false);
      }
    }
  });
  it('routeApproach: 敷地の形の外は通らない', () => {
    const site = [{ x: -3, z: -7 }, { x: 11.5, z: -7 }, { x: 11.5, z: 11 }, { x: -3, z: 11 }];
    // 東側は建物で敷地の線までふさがっている → 西を回る
    const blocked = [[{ x: 0, z: 0 }, { x: 11.5, z: 0 }, { x: 11.5, z: 6 }, { x: 0, z: 6 }]];
    const pts = routeApproach({ start: { x: 9, z: 7.75 }, startDir: { x: 0, z: 1 }, min: { x: -3, z: -7 }, max: { x: 11.5, z: 11 }, road: { x: 0, z: -1 }, site, blocked, slow: [] })!;
    expect(pts).toBeTruthy();
    expect(Math.min(...pts.map((q) => q.x))).toBeLessThan(-0.6);
    for (const q of pts) expect(inPoly(q.x, q.z, site) || q.z <= -6.7).toBe(true);
  });
});

describe('開口の前を空ける', () => {
  // 北の面: 掃き出し窓（x = 3.0〜6.2m）と、東寄りの玄関
  const m = () => house([{ ...ENT_N, t0: 6800, t1: 7700 }, { id: 'n1', wallId: 'w0', kind: 'window', t0: 3000, t1: 6200, sill: 0, height: 2000 }]);
  const before = (b: { x0: number; x1: number; z0: number; z1: number }) => Math.max(0, Math.min(b.x1, 6.2) - Math.max(b.x0, 3.0)) * (b.z1 > -1.5 ? 1 : 0);
  it('1 階の掃き出し窓・玄関・外への戸の前の帯を拾う（腰窓は拾わない）', () => {
    const { meta } = buildBuilding(house([ENT_N, SWEEP_S, { id: 'n1', wallId: 'w0', kind: 'window', t0: 5000, t1: 6500, sill: 900, height: 1100 }]), { exterior: style });
    const z = groundOpenings(meta);
    expect(z.filter((q) => q.kind === 'entrance')).toHaveLength(1);
    expect(z.filter((q) => q.kind === 'window')).toHaveLength(1);
    expect(z).toHaveLength(2);
  });
  it('標準の駐車場は、掃き出し窓の前に掛からない位置へ寄る', () => {
    const d = paving(land(m()), 'l.driveway');
    expect(d.length).toBeGreaterThan(0);
    for (const b of d) expect(before(b)).toBeLessThan(0.31);
  });
  it('__NO_OPENING_CLEAR で切ると、掃き出し窓の前に駐車場が掛かる', () => {
    flags.__NO_OPENING_CLEAR = true;
    expect(paving(land(m()), 'l.driveway').some((b) => before(b) > 1)).toBe(true);
  });
});

describe('車の口の前', () => {
  it('間口の前 5m には木を植えない。脇と先は植えてよい', () => {
    const gate = [{ a: { x: 0, z: 0 }, b: { x: 3, z: 0 } }] as unknown as Parameters<typeof beforeCarGate>[0];
    expect(beforeCarGate(gate, { x: 1.5, z: -2 }, 0.5)).toBe(true);
    expect(beforeCarGate(gate, { x: 3.4, z: -2 }, 0.5)).toBe(true);
    expect(beforeCarGate(gate, { x: 4, z: -2 }, 0.5)).toBe(false);
    expect(beforeCarGate(gate, { x: 1.5, z: -6 }, 0.5)).toBe(false);
    expect(beforeCarGate(undefined, { x: 1.5, z: -2 })).toBe(false);
  });
});

describe('敷地の線の外へ出さない', () => {
  // 南の境界が斜め（東で建物から 0.2m、西で 3m）
  const poly = [P(-3000, -7000), P(11500, -7000), P(11500, 6200), P(-3000, 9000)];
  const m = () => house([ENT_N, SWEEP_S], [], { roads: SITE.roads, bounds: SITE.bounds, polygon: poly });
  const sp = poly.map((q) => ({ x: q.x / 1000, z: q.y / 1000 }));
  const outside = (l: ReturnType<typeof land>) => (l.plan.paving as unknown as Pave[]).filter((p) => /deck|lawn/.test(p.key) && p.pts.some((q) => !inPoly(q.x, q.z, sp)));
  it('掃き出し窓の前のデッキ・芝は、敷地の線の中に収まるときだけ', () => {
    expect(outside(land(m()))).toHaveLength(0);
  });
  it('__NO_SITE_CLIP で切ると、デッキが敷地の線の外へ出る', () => {
    flags.__NO_SITE_CLIP = true;
    expect(outside(land(m())).length).toBeGreaterThan(0);
  });
});

describe('階ごとに敷地の線を描いた図面（keepOwnSiteMarks）', () => {
  const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.5, dashed: false, source: 'stroke' });
  const text = (str: string, x: number, y: number): SiteText => ({ str, x, y, size: 280, angle: 0 });
  /** 6m × 8m の図。まわり 1m に敷地の線 4 本と、境界線の文字 4 つ（上が道路） */
  const sheet = (ox: number) => ({
    segs: [seg(ox - 1000, -1000, ox + 7000, -1000), seg(ox + 7000, -1000, ox + 7000, 9000), seg(ox + 7000, 9000, ox - 1000, 9000), seg(ox - 1000, 9000, ox - 1000, -1000)],
    texts: [text('道路境界線', ox + 3000, -1200), text('隣地境界線', ox + 7200, 4000), text('隣地境界線', ox + 3000, 9200), text('隣地境界線', ox - 1200, 4000)],
  });
  const plans = (labelsOnBoth = true) => {
    const a = sheet(0);
    const b = sheet(12000);
    const all = { segs: [...a.segs, ...b.segs], texts: labelsOnBoth ? [...a.texts, ...b.texts] : a.texts };
    return [
      { bbox: { minX: 0, minY: 0, maxX: 6000, maxY: 8000 }, pageIndex: 0, siteSegs: all.segs.slice(), siteTexts: all.texts.slice() },
      { bbox: { minX: 12000, minY: 0, maxX: 18000, maxY: 8000 }, pageIndex: 0, siteSegs: all.segs.slice(), siteTexts: all.texts.slice() },
    ];
  };
  it('隣の階の図の敷地線・文字は、その図のもの。自分の図の 4 本と 4 つだけ残す', () => {
    const p = plans();
    keepOwnSiteMarks(p);
    expect(p[0].siteSegs).toHaveLength(4);
    expect(p[0].siteTexts).toHaveLength(4);
    expect(Math.max(...p[0].siteSegs.flatMap((s) => [s.a.x, s.b.x]))).toBe(7000);
    expect(Math.min(...p[1].siteSegs.flatMap((s) => [s.a.x, s.b.x]))).toBe(11000);
    expect(p[0].siteTexts.filter((t) => t.str === '道路境界線')).toHaveLength(1);
  });
  it('__NO_SITE_OWN で切ると、隣の図の「道路境界線」も混ざる', () => {
    flags.__NO_SITE_OWN = true;
    const p = plans();
    keepOwnSiteMarks(p);
    expect(p[0].siteTexts.filter((t) => t.str === '道路境界線')).toHaveLength(2);
  });
  it('境界線の文字が片方の図のまわりにしか無い図面（1 つの敷地に 2 つの階を並べた図）では、何もしない', () => {
    const p = plans(false);
    keepOwnSiteMarks(p);
    expect(p[0].siteSegs).toHaveLength(8);
    expect(p[1].siteSegs).toHaveLength(8);
    expect(p[1].siteTexts).toHaveLength(4);
  });
  it('別のページの図は関係しない', () => {
    const p = plans();
    p[1].pageIndex = 1;
    keepOwnSiteMarks(p);
    expect(p[0].siteSegs).toHaveLength(8);
  });
});

describe('標準にした外構は「要確認」に出る', () => {
  it('道路が文字で読め、敷地がひと回り読め、車の記号があれば、出ない', () => {
    const m = house([ENT_N], [{ x: 5500, y: -3600, rot: 90 }], { roads: [{ side: 'top', source: 'text', label: '道路境界線' }], bounds: SITE.bounds });
    expect(unknownsOf(m).some((u) => u.key === 'exterior')).toBe(false);
  });
  it('道路が推定・敷地が一部だけ・車の記号なし → 1 つの項目にまとめて出る', () => {
    const m = house([ENT_N], [], { roads: [{ side: 'top', source: 'inferred' }], bounds: { top: -7000 } });
    const u = unknownsOf(m).find((x) => x.key === 'exterior')!;
    expect(u).toBeTruthy();
    expect(u.impact).toBe('mid');
    expect(u.value).toMatch(/道路の向き/);
    expect(u.value).toMatch(/敷地の広さ/);
    expect(u.value).toMatch(/駐車場/);
  });
  it('敷地の読み取りが無い図面でも出る', () => {
    const m = house([ENT_N]);
    delete m.site;
    expect(unknownsOf(m).find((x) => x.key === 'exterior')?.value).toMatch(/道路の向き.*敷地の広さ/);
  });
  it('__NO_SITE_UNKNOWN で切ると、出ない', () => {
    flags.__NO_SITE_UNKNOWN = true;
    const m = house([ENT_N], [], { roads: [{ side: 'top', source: 'inferred' }], bounds: { top: -7000 } });
    expect(unknownsOf(m).some((u) => u.key === 'exterior')).toBe(false);
  });
});

describe('窓が道路側いっぱいの家の、標準の駐車場', () => {
  // 道路側（北）の壁がほぼ全部、掃き出し窓
  const WIN: Opening[] = [
    { id: 'n1', wallId: 'w0', kind: 'window', t0: 2200, t1: 7800, sill: 0, height: 2000 },
  ];
  const near = (l: ReturnType<typeof land>) => Math.max(...paving(l, 'l.driveway').map((b) => b.z1));
  it('奥行があれば、建物から 2m 離して道路側へ寄せる（2 台分のまま）', () => {
    const l = land(house([ENT_N, ...WIN], [], { ...SITE, bounds: { ...SITE.bounds, top: -8000 } }));
    expect(near(l)).toBeLessThan(-1.9);
    expect(paving(l, 'l.driveway').some((b) => b.x1 - b.x0 > 5)).toBe(true);
  });
  it('__NO_STALL_FIT で切ると、窓のすぐ前に残る', () => {
    flags.__NO_STALL_FIT = true;
    expect(near(land(house([ENT_N, ...WIN], [], { ...SITE, bounds: { ...SITE.bounds, top: -8000 } })))).toBeGreaterThan(-0.5);
  });
  it('奥行が足りなければ 1 台分の幅にして、窓に掛かる長さを減らす', () => {
    const d = paving(land(house([ENT_N, ...WIN], [], { ...SITE, bounds: { ...SITE.bounds, top: -5600 } })), 'l.driveway');
    expect(d).toHaveLength(1);
    expect(d[0].x1 - d[0].x0).toBeCloseTo(STALL_W, 2);
  });
});

describe('高低差のある敷地の、図面の駐車区画', () => {
  const m = (roadMm: number) => {
    const mm = house([ENT_N, SWEEP_S], [{ x: 6500, y: -3000, rot: 90 }]);
    mm.siteLevels = { roadMm };
    return mm;
  };
  it('段差が小さければ、区画から道路までを斜めの土間でつなぐ（標準の 2 台分は重ねない）', () => {
    const l = land(m(-150));
    const d = (l.plan.paving as unknown as { key: string; pts: { x: number; y: number; z: number }[] }[]).filter((p) => p.key === 'l.driveway');
    for (const p of d) expect(Math.max(...p.pts.map((q) => q.x)) - Math.min(...p.pts.map((q) => q.x))).toBeCloseTo(STALL_W, 1);
    const ys = d.flatMap((p) => p.pts.map((q) => q.y));
    expect(Math.min(...ys)).toBeCloseTo(-0.138, 2);
    expect(Math.max(...ys)).toBeCloseTo(0.012, 3);
  });
  it('段差が大きければ斜めにしない（勾配 1/6 を超える）。区画の幅にはそろえる', () => {
    const d = paving(land(m(-600)), 'l.driveway');
    expect(d.every((b) => b.x1 - b.x0 < STALL_W + 0.05)).toBe(true);
  });
  it('__NO_STALL_DRIVE で切ると、標準の駐車場（2 台分の幅）が重なる', () => {
    flags.__NO_STALL_DRIVE = true;
    expect(paving(land(m(-150)), 'l.driveway').some((b) => b.x1 - b.x0 > STALL_W + 1)).toBe(true);
  });
});

describe('地面と基礎の見え方', () => {
  it('水切りの細い線は、1 画素より細く写る所で壁の色になじむ（点線に見えない）。__NO_DRIP_CLEAN で元の線', () => {
    const src = () => {
      const m = new THREE.MeshStandardMaterial();
      applyThinLineFade(m, 0.02, '#aaaaaa');
      const sh = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, vertexShader: '', uniforms: {} };
      m.onBeforeCompile(sh as never, undefined as never);
      return sh.fragmentShader;
    };
    expect(src()).toContain('metalnessFactor *= 1.0 - tlFade');
    expect(src()).toContain('diffuseColor.rgb = mix(');
    flags.__NO_DRIP_CLEAN = true;
    expect(src()).not.toContain('tlFade');
  });
  it('基礎の上の水切りは、窓枠と別の材料（なじませるのは水切りだけ）', () => {
    let n = 0;
    buildBuilding(house([ENT_N]), { exterior: style }).mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => { if (o.userData.matKey === 'ext.drip') n++; });
    expect(n).toBe(1);
  });
  it('広い地面の素材は、2 枚を混ぜてくり返しを消す。2 度足さない。__NO_GROUND_MIX で足さない', () => {
    const mat = () => new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    const src = (m: THREE.MeshStandardMaterial) => {
      const sh = { fragmentShader: THREE.ShaderLib.standard.fragmentShader, vertexShader: '', uniforms: {} };
      m.onBeforeCompile(sh as never, undefined as never);
      return sh.fragmentShader;
    };
    const a = mat();
    applyGroundMix(a);
    applyGroundMix(a);
    expect(src(a).split('float gmNoise(').length).toBe(2);
    expect(src(a)).toContain('gmUv2( vNormalMapUv )');
    flags.__NO_GROUND_MIX = true;
    const b = mat();
    applyGroundMix(b);
    expect(src(b)).not.toContain('gmNoise');
  });
});

describe('図面の車の形', () => {
  it('1 台 1,500 面以下・全長 4.5m 以内・区画（5.4 × 2.7m）に収まる', () => {
    const mb = new MeshBuilder();
    buildPlanCar(mb, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
    let tri = 0;
    const bb = new THREE.Box3();
    mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (!g) return;
      tri += g.getAttribute('position').count / 3;
      bb.union(g.boundingBox!);
    });
    expect(tri).toBeLessThanOrEqual(1500);
    expect(bb.max.x - bb.min.x).toBeLessThan(4.5);
    expect(bb.max.z - bb.min.z).toBeLessThan(2.1);
    expect(bb.min.y).toBeGreaterThan(-0.01);
  });
});
