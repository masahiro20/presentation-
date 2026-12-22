// 植栽（2026-12-15。お客様の図面の点検から）:
//  - 木の枝・葉・幹・景石は、壁・窓・軒・屋根・上の階・塀を突き抜けない（幹は壁の面から 0.6m 以上。枝は壁から離れる向きへ）
//  - 図面の小さい丸（半径 0.45m 未満）は低木。上の階の下の奥に描かれた木も低木
//  - 御社の決まり: 株立ち 1〜3 本を、玄関脇・窓の無い壁の前・入隅に、壁から 1m 以内で。足もとに必ず景石 3〜5 個と下草
//  - 断面・輪切りでは、切った手前で室内を隠す植栽・塀を描かない
//  - 平面図の木の記号は、壁にかぶらない。図面の木の前のデッキをやめても、芝・塀の有無は変えない
// 図面はどれも合成（お客様の図面の座標は入れない）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { buildLandscape, planExteriorOf, SHRUB_SYMBOL_R, TRUNK_CLEAR, UNDER_DEEP, type PlantPart } from '../src/scene/landscape';
import { boxInFrontOfSection, hiddenForCut, nearestOnPolygon, plantCoversCut, plantInFrontOfSection, plantSpaceOf } from '../src/scene/plantSpace';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, ExteriorItem, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const wallsOf = (O: Vec2[], prefix = 'w'): Wall[] => O.map((a, i) => ({ id: `${prefix}${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
const flags = globalThis as { __NO_PLANT_FIT?: boolean; __NO_TASTE_TREES?: boolean; __NO_PLANT_FOOT?: boolean; __NO_PLANT_CUT?: boolean; __NO_PLANT_BED?: boolean };
afterEach(() => {
  delete flags.__NO_PLANT_FIT;
  delete flags.__NO_TASTE_TREES;
  delete flags.__NO_PLANT_FOOT;
  delete flags.__NO_PLANT_CUT;
  delete flags.__NO_PLANT_BED;
});

/**
 * 8m × 6m の平屋。全体が LDK。北（図面の上）が道路で、北の壁に玄関（x = 1.0〜1.9m）と窓（x = 5.0〜6.5m）。
 * 南の壁に掃き出し窓（x = 3.0〜5.5m）。敷地は建物の四方に 5m 以上
 */
function house(trees: { x: number; y: number; r: number }[] = [], upper?: Vec2[]): BuildingModel {
  const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
  const openings: Opening[] = [
    { id: 'e1', wallId: 'w0', kind: 'entrance', t0: 1000, t1: 1900, sill: 0, height: 2300 },
    { id: 'n1', wallId: 'w0', kind: 'window', t0: 5000, t1: 6500, sill: 900, height: 1100 },
    // 南の面（w2: (8000,6000) → (0,6000)）
    { id: 's1', wallId: 'w2', kind: 'window', t0: 2500, t1: 5000, sill: 0, height: 2000 },
  ];
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: O, labelPos: P(4000, 3000), area: 48 }];
  const f1: Floor = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings, walls: wallsOf(O), exterior: { cars: [], trees } };
  const floors = [f1];
  if (upper) {
    const r2: Room[] = [{ id: 'r2', name: '洋室', type: 'bedroom', polygon: upper, labelPos: P((upper[0].x + upper[2].x) / 2, (upper[0].y + upper[2].y) / 2), area: 20 }];
    floors.push({ level: 2, elevation: 3400, height: 2700, ceilingHeight: 2400, outline: [upper], rooms: r2, stairs: [], openings: [], walls: wallsOf(upper, 'u') });
  }
  return { name: 't', floors, northAngleDeg: 0, site: { roads: [{ side: 'top', source: 'manual', widthMm: 4000 }], bounds: { top: -7000, bottom: 13000, left: -5000, right: 13000 } }, report };
}

const style = exteriorById('hl-jolypat-grey');
const land = (m: BuildingModel, eavesMm?: number) => {
  const { meta } = buildBuilding(m, { exterior: style });
  return { meta, ...buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false, eavesMm }) };
};
/** 植栽 1 つの全部の頂点 */
function vertsOf(pl: PlantPart, key?: RegExp): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  pl.mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (key && !key.test(String(m.userData.matKey)))) return;
    const pos = m.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) out.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  });
  return out;
}
/** 景石の数（1 個 = 20 面体を 1 回割った 80 面 = 240 頂点） */
const rocksOf = (pl: PlantPart) => vertsOf(pl, /^l\.rock$/).length / 240;
/** 平屋（8 × 6m）の壁の面より内側に入った頂点の数 */
const insideBox = (vs: THREE.Vector3[]) => vs.filter((v) => v.x > -0.075 && v.x < 8.075 && v.z > -0.075 && v.z < 6.075).length;

describe('植栽が入れる空間（建物・軒・上の階・塀までの離れ）', () => {
  it('壁の外は、壁の面までの距離。壁の中・屋根の上は 0 以下', () => {
    const { meta } = land(house());
    const sp = plantSpaceOf(meta, 0);
    // 西の壁芯 x = 0 から 1m 外（面まで 0.89m）
    expect(sp.clearance(new THREE.Vector3(-1, 1.2, 3))).toBeCloseTo(0.89, 2);
    expect(sp.clearance(new THREE.Vector3(1, 1.2, 3))).toBeLessThan(0);
    // 屋根の上（建物の真上）も建物のうち: 枝葉を屋根の上へ出さない
    expect(sp.clearance(new THREE.Vector3(4, 6, 3))).toBeLessThan(0);
    // 離れる向きは、壁から外へ
    expect(sp.away(new THREE.Vector3(-0.5, 1.2, 3)).x).toBeCloseTo(-1, 3);
    expect(sp.ceilingAt(-1, 3)).toBe(Infinity);
    expect(sp.ceilingAt(4, 3)).toBe(0);
  });

  it('軒の出 0.6m: 軒の高さでは軒先まで建物。軒の下の低い所は空いている', () => {
    const { meta } = land(house());
    const sp = plantSpaceOf(meta, 0.6);
    const top = meta.wallTop[0];
    expect(sp.clearance(new THREE.Vector3(-0.5, top, 3))).toBeLessThan(0);
    expect(sp.clearance(new THREE.Vector3(-0.5, 1.2, 3))).toBeGreaterThan(0.3);
    // 軒先（壁芯から 0.6 + 0.21m）の外は空いている
    expect(sp.clearance(new THREE.Vector3(-1.2, top, 3))).toBeGreaterThan(0.3);
    // 幹の位置（壁芯から 0.5m）の真上は軒
    expect(sp.ceilingAt(-0.5, 3)).toBeLessThan(top);
    expect(sp.ceilingAt(-0.5, 3)).toBeGreaterThan(2.3);
  });

  it('2 階が 1 階より張り出す: 張り出しの下は 2 階の床の下端まで空いていて、その上は建物', () => {
    // 2 階は西へ 2m 張り出す（x = -2〜4m）
    const { meta } = land(house([], [P(-2000, 0), P(4000, 0), P(4000, 6000), P(-2000, 6000)]));
    const sp = plantSpaceOf(meta, 0);
    const soffit = 3.4 - 0.45;
    expect(sp.ceilingAt(-1, 3)).toBeCloseTo(soffit, 2);
    expect(sp.clearance(new THREE.Vector3(-1, 1.2, 3))).toBeGreaterThan(0.5);
    expect(sp.clearance(new THREE.Vector3(-1, 3.5, 3))).toBeLessThan(0);
    // 1 階の軒が出るのは、上に 2 階が載っていない辺だけ: 東の辺（1 階の屋根）の前は軒、2 階の壁がそのまま立ち上がる北の辺（x = 0〜4m）の前は軒なし
    const eave = plantSpaceOf(meta, 0.6);
    expect(eave.clearance(new THREE.Vector3(8.5, meta.wallTop[0], 3))).toBeLessThan(0);
    expect(eave.clearance(new THREE.Vector3(6, meta.wallTop[0], -0.5))).toBeLessThan(0);
    expect(eave.clearance(new THREE.Vector3(3.4, meta.wallTop[0], -0.5))).toBeGreaterThan(0.3);
    // 玄関（x = 1.0〜1.9m）の庇の高さも建物のうち。庇の下（人の高さ）は空いている
    expect(eave.clearance(new THREE.Vector3(1.45, 2.4, -0.6))).toBeLessThan(0);
    expect(eave.clearance(new THREE.Vector3(1.45, 1.2, -0.6))).toBeGreaterThan(0.3);
  });

  it('外形の外に立つ壁（袖壁）と塀も、天端より下は当たる', () => {
    const m = house();
    // 西の壁から外へ 2m 伸びる袖壁（高さ 2m）
    m.floors[0].walls.push({ id: 'sode', a: P(0, 3000), b: P(-2000, 3000), thickness: 150, exterior: true, topMm: 2000 });
    const { meta } = land(m);
    const fence = { a: new THREE.Vector3(-4, 0, 0), b: new THREE.Vector3(-4, 0, 6), top: 1.9 };
    const sp = plantSpaceOf(meta, 0, [fence]);
    expect(sp.clearance(new THREE.Vector3(-1, 1.2, 3.3))).toBeCloseTo(0.3 - 0.075 - 0.03, 2);
    expect(sp.clearance(new THREE.Vector3(-1, 0.5 + 2.6, 3.0))).toBeGreaterThan(0.5);
    expect(sp.clearance(new THREE.Vector3(-3.7, 1, 3))).toBeCloseTo(0.18, 2);
    expect(sp.clearance(new THREE.Vector3(-4, 2.5, 3))).toBeGreaterThan(0.5);
  });

  it('多角形へのいちばん近い点', () => {
    const sq = [new THREE.Vector2(0, 0), new THREE.Vector2(2, 0), new THREE.Vector2(2, 2), new THREE.Vector2(0, 2)];
    expect(nearestOnPolygon(3, 1, sq)).toMatchObject({ d: 1, px: 2, pz: 1, inside: false });
    expect(nearestOnPolygon(1, 0.5, sq).inside).toBe(true);
  });
});

describe('図面の木: 壁・窓・軒に当たらない', () => {
  // 西の壁（x = 0）から 0.4m の所に、半径 0.9m の木（図面の丸が壁に掛かっている）
  const model = () => house([{ x: -400, y: 3000, r: 900 }]);

  it('幹は壁の面から 0.6m 以上へ寄せ、枝・葉・景石は 1 つも壁の内側に入らない', () => {
    const r = land(model());
    const tree = r.parts.plants.find((p) => p.kind === 'tree' && Math.abs(p.z - 3) < 0.5 && p.x < 0)!;
    expect(tree).toBeTruthy();
    expect(-tree.x - 0.075).toBeGreaterThanOrEqual(TRUNK_CLEAR - 0.05);
    // 図面の位置から大きくは動かさない
    expect(Math.hypot(tree.x + 0.4, tree.z - 3)).toBeLessThan(0.5);
    const vs = vertsOf(tree);
    expect(vs.length).toBeGreaterThan(1000);
    expect(insideBox(vs)).toBe(0);
    // 木らしい高さ（半径 0.9 × 4.5 = 4m 前後）がある
    expect(tree.top).toBeGreaterThan(3);
  });

  it('直す前（__NO_PLANT_FIT）: 図面の位置のまま立って、枝葉が壁の内側に入っていた', () => {
    flags.__NO_PLANT_FIT = true;
    const r = land(model());
    const tree = r.parts.plants.find((p) => p.kind === 'tree' && Math.abs(p.z - 3) < 0.5 && p.x < 0)!;
    expect(tree.x).toBeCloseTo(-0.4, 3);
    expect(insideBox(vertsOf(tree))).toBeGreaterThan(50);
  });

  it('軒の出が大きい家（0.9m）でも、枝葉が軒・屋根の上に出ない', () => {
    const r = land(model(), 900);
    const top = r.meta.wallTop[0];
    for (const pl of r.parts.plants) {
      // 軒の高さより上にある頂点は、軒先（壁芯から 0.9m）より外
      const over = vertsOf(pl).filter((v) => v.y > top - 0.3 && v.x > -0.9 && v.x < 8.9 && v.z > -0.9 && v.z < 6.9);
      expect(over.length).toBe(0);
    }
  });

  it('小さい丸（半径 0.45m 未満）は低木にする。木の本数には数えない', () => {
    expect(SHRUB_SYMBOL_R).toBe(0.45);
    const r = land(house([{ x: -400, y: 3000, r: 300 }]));
    expect(r.plan.shrubs.some((s) => Math.hypot(s.x + 0.4, s.z - 3) < 0.01)).toBe(true);
    expect(r.plan.trees.some((t) => Math.hypot(t.x + 0.4, t.z - 3) < 0.6)).toBe(false);
    const shrub = r.parts.plants.find((p) => p.kind === 'shrub' && Math.hypot(p.x + 0.4, p.z - 3) < 0.01)!;
    expect(shrub.top).toBeLessThan(1.2);
    expect(insideBox(vertsOf(shrub))).toBe(0);
  });

  it('上の階の張り出しの下: 先端の近くの丸は低木、奥（先端から 1m より内側）の丸には何も植えない', () => {
    // 2 階は西へ 3m 張り出す（先端 x = -3m）。その下に、大きい丸（奥 1.5m）と小さい丸（奥 1.5m・先端から 0.5m）
    const up = [P(-3000, 0), P(4000, 0), P(4000, 6000), P(-3000, 6000)];
    const r = land(house([{ x: -1500, y: 1500, r: 1000 }, { x: -1500, y: 4500, r: 300 }, { x: -2500, y: 3000, r: 300 }], up));
    expect(UNDER_DEEP).toBe(1);
    // 奥の 2 つ: 木も低木も無い（車庫・ピロティの中。雨も日も当たらない）
    expect(r.plan.trees.some((t) => t.x > -3 && t.x < 0 && t.z > 0 && t.z < 6)).toBe(false);
    expect(r.parts.plants.some((p) => Math.hypot(p.x + 1.5, p.z - 1.5) < 1.2 || Math.hypot(p.x + 1.5, p.z - 4.5) < 0.5)).toBe(false);
    // 先端の近く: 低木
    const sh = r.parts.plants.find((p) => Math.hypot(p.x + 2.5, p.z - 3) < 0.01)!;
    expect(sh.kind).toBe('shrub');
    for (const pl of r.parts.plants) {
      // 張り出しの下（x = -3〜0）では、2 階の床の下端（2.95m）より上に何も出ない
      const hit = vertsOf(pl).filter((v) => v.x > -3.075 && v.x < 0 && v.z > -0.075 && v.z < 6.075 && v.y > 2.95);
      expect(hit.length).toBe(0);
    }
    // 直す前（__NO_PLANT_FIT）は、奥の丸も木として立っていた
    flags.__NO_PLANT_FIT = true;
    expect(land(house([{ x: -1500, y: 1500, r: 1000 }], up)).plan.trees.some((t) => Math.hypot(t.x + 1.5, t.z - 1.5) < 0.01)).toBe(true);
  });
});

describe('御社の決まりの場所に株立ちを足す', () => {
  it('株立ちは 1〜4 本。どれも足もとに景石 3〜5 個と下草がある', () => {
    const r = land(house());
    const trees = r.parts.plants.filter((p) => p.kind === 'tree');
    expect(trees.length).toBeGreaterThanOrEqual(1);
    expect(trees.length).toBeLessThanOrEqual(4);
    expect(r.plan.trees.length).toBe(trees.length);
    for (const t of trees) {
      expect(rocksOf(t)).toBeGreaterThanOrEqual(3);
      expect(rocksOf(t)).toBeLessThanOrEqual(5);
      // 下草（低い葉。高さ 0.6m まで）
      const low = vertsOf(t, /^l\.leafCardDark$/);
      expect(low.length).toBeGreaterThan(0);
      expect(Math.max(...low.map((v) => v.y))).toBeLessThan(0.7);
      // 景石は高さ 0.2〜0.4m、根もとから 1.4m 以内
      const rocks = vertsOf(t, /^l\.rock$/);
      expect(Math.max(...rocks.map((v) => v.y))).toBeLessThanOrEqual(0.47);
      expect(Math.max(...rocks.map((v) => Math.hypot(v.x - t.x, v.z - t.z)))).toBeLessThan(1.45);
      expect(insideBox(vertsOf(t))).toBe(0);
    }
  });

  it('庭のしつらえの木のほかは、壁から 1m 以内（玄関脇・窓の無い壁の前）。1 階の窓の前と、玄関の戸の前には立てない', () => {
    const r = land(house());
    const sp = plantSpaceOf(r.meta, 0);
    const byWall = r.plan.trees.filter((t) => sp.wallDistance(t.x, t.z) < 1.2);
    expect(byWall.length).toBeGreaterThanOrEqual(1);
    for (const t of byWall) {
      expect(sp.wallDistance(t.x, t.z) - 0.075).toBeGreaterThanOrEqual(TRUNK_CLEAR - 0.05);
      expect(sp.wallDistance(t.x, t.z) - 0.075).toBeLessThanOrEqual(1.0);
      // 北の面: 窓（x = 5.0〜6.5）の端から 1.2m、玄関（x = 1.0〜1.9）の端から 1.8m は空ける
      if (t.z < 0 && t.x > 0 && t.x < 8) {
        expect(t.x < 5.0 - 1.15 || t.x > 6.5 + 1.15).toBe(true);
        expect(t.x < 1.0 - 1.75 || t.x > 1.9 + 1.75).toBe(true);
      }
      // 南の面: 掃き出し窓（x = 3.0〜5.5）の前に立てない
      if (t.z > 6 && t.x > 0 && t.x < 8) expect(t.x < 3.0 - 1.15 || t.x > 5.5 + 1.15).toBe(true);
    }
    // 玄関から 5m 以内に 1 本（玄関と株立ちが 1 枚に入る）
    expect(r.plan.trees.some((t) => Math.hypot(t.x - 1.45, t.z) < 5)).toBe(true);
    // 道路側の敷地の角・庭の真ん中に、壁から離れた木を立てない（庭のしつらえ = 南の窓の前の芝の木は別）
    for (const t of r.plan.trees) if (sp.wallDistance(t.x, t.z) >= 1.2) expect(t.z).toBeGreaterThan(6);
  });

  it('舗装（駐車場）の上に描かれた木は、足もとを植え枡にする（舗装から木が生えない。景石と下草は枡の中）', () => {
    // 駐車場の舗装の真ん中に、図面の木を 1 本
    const drive = land(house()).plan.paving.find((pv) => pv.key === 'l.driveway')!;
    const cx = drive.pts.reduce((a, q) => a + q.x, 0) / drive.pts.length;
    const cz = drive.pts.reduce((a, q) => a + q.z, 0) / drive.pts.length;
    const m = () => house([{ x: Math.round(cx * 1000), y: Math.round(cz * 1000), r: 800 }]);
    const tree = (r: ReturnType<typeof land>) => r.parts.plants.find((p) => p.kind === 'tree' && Math.hypot(p.x - cx, p.z - cz) < 0.7)!;
    const t = tree(land(m()));
    // 枡（芝の四角。幹のまわり 1.6m 角まで）
    const bed = vertsOf(t, /^l\.lawn$/);
    expect(bed.length).toBeGreaterThanOrEqual(3);
    for (const v of bed) expect(Math.max(Math.abs(v.x - t.x), Math.abs(v.z - t.z))).toBeLessThanOrEqual(0.81);
    // 景石は枡の中に 2 個以上
    expect(rocksOf(t)).toBeGreaterThanOrEqual(2);
    for (const v of vertsOf(t, /^l\.rock$/)) expect(Math.max(Math.abs(v.x - t.x), Math.abs(v.z - t.z))).toBeLessThanOrEqual(0.8);
    // 元の振る舞い（__NO_PLANT_PIT）: 枡なし。舗装の上には景石を置かない
    (globalThis as { __NO_PLANT_PIT?: boolean }).__NO_PLANT_PIT = true;
    try {
      const o = tree(land(m()));
      expect(vertsOf(o, /^l\.lawn$/).length).toBe(0);
      expect(rocksOf(o)).toBe(0);
    } finally {
      delete (globalThis as { __NO_PLANT_PIT?: boolean }).__NO_PLANT_PIT;
    }
  });

  it('ぽつんと置く低木は無い（低木は図面・中庭・生垣だけ）', () => {
    expect(land(house()).plan.shrubs.length).toBe(0);
  });

  it('図面に木が 2 本以上あれば、壁の前には足さない（図面どおり）', () => {
    const r = land(house([{ x: -2500, y: 1000, r: 900 }, { x: 10500, y: 5000, r: 800 }]));
    const sp = plantSpaceOf(r.meta, 0);
    expect(r.plan.trees.filter((t) => sp.wallDistance(t.x, t.z) < 1.2).length).toBe(0);
  });

  it('図面の木が窓のすぐ前にある庭には、デッキを敷かない', () => {
    const paved = (m: BuildingModel) => land(m).plan.paving.some((pv) => pv.key === 'l.deck');
    expect(paved(house())).toBe(true);
    expect(paved(house([{ x: 4200, y: 7000, r: 900 }]))).toBe(false);
    // 元の振る舞い（__NO_PLANT_BED）: 図面の木があってもデッキを敷く
    flags.__NO_PLANT_BED = true;
    expect(paved(house([{ x: 4200, y: 7000, r: 900 }]))).toBe(true);
  });

  it('デッキをやめても、芝・目隠しの塀を作るかどうかは変わらない（庭側の外観のカメラが見る塀が増えない）', () => {
    // bottom = 敷地の南の際 (mm)。9000 = 窓の前が 3m 弱の狭い庭（デッキだけ・芝も塀も無い）、13000 = 芝と塀のある庭
    const yard = (bottom: number, trees: { x: number; y: number; r: number }[] = []) => {
      const m = house(trees);
      m.site!.bounds!.bottom = bottom;
      return land(m);
    };
    const tree = [{ x: 4200, y: 7000, r: 900 }];
    for (const bottom of [9000, 13000]) {
      const plain = yard(bottom);
      const planted = yard(bottom, tree);
      expect(planted.plan.paving.some((pv) => pv.key === 'l.deck')).toBe(false);
      // 塀（外観のカメラが避ける物）と、目隠しの塀の有無は、木の無い庭と同じ
      expect(planted.site.fences?.length ?? 0).toBe(plain.site.fences?.length ?? 0);
      expect(planted.parts.props.some((p) => p.mb.has('l.gardenWall'))).toBe(plain.parts.props.some((p) => p.mb.has('l.gardenWall')));
      // デッキの場所は芝の植え込み（砂利のままにしない）
      expect(planted.parts.base.has('l.lawn')).toBe(true);
    }
    // 狭い庭には、木があっても無くても塀を立てない
    expect(yard(9000, tree).site.fences?.length ?? 0).toBe(0);
  });

  it('平面図の木の記号は、壁にかぶらない（壁ぎわの木は、中心を壁と反対へ寄せる。幹は記号の中）', () => {
    // 記号の輪郭は最大 11% ゆらぐ。壁の面は壁芯から 0.075m
    const check = (r: ReturnType<typeof land>) => {
      const sp = plantSpaceOf(r.meta, 0);
      expect(r.plan.trees.length).toBeGreaterThan(0);
      for (const t of r.plan.trees) {
        const c = t.sym ?? t;
        expect(sp.wallDistance(c.x, c.z) - c.r * 1.11).toBeGreaterThan(0.075);
        expect(Math.hypot(c.x - t.x, c.z - t.z)).toBeLessThanOrEqual(c.r * 0.6);
        expect(c.r).toBeGreaterThanOrEqual(0.25);
      }
      return r;
    };
    // 壁の前に寄せた株立ち（壁芯から 0.85m）: 記号を寄せる
    const a = check(land(house()));
    expect(a.plan.trees.some((t) => t.sym)).toBe(true);
    // 図面で壁から 0.4m に描かれた木
    check(land(house([{ x: -400, y: 3000, r: 800 }])));
    // 外観のカメラ・夜の照明が見る木（site.trees）は、根もとと枝張りのまま
    expect(a.site.trees).toEqual(a.plan.trees.map((t) => ({ x: t.x, z: t.z, r: t.r })));
    // 壁から離れた木の記号は、そのまま
    const far = land(house([{ x: -3500, y: 3000, r: 800 }, { x: -3500, y: 9000, r: 800 }]));
    expect(far.plan.trees.find((t) => Math.hypot(t.x + 3.5, t.z - 3) < 0.01)!.sym).toBeUndefined();
  });

  it('手で置いた木: 部屋の中に置いたものは 3D にも平面図にも出さない。壁ぎわに置いたものは位置を変えずに立てる', () => {
    const withItems = (items: ExteriorItem[]) => land({ ...house(), exteriorItems: items });
    const T = (x: number, y: number): ExteriorItem => ({ id: `t${x}_${y}`, kind: 'tree', x, y, rot: 0 });
    const at = (r: ReturnType<typeof land>, x: number, z: number) => ({
      plant: r.parts.plants.find((p) => Math.hypot(p.x - x, p.z - z) < 0.02),
      mark: r.plan.trees.find((t) => Math.hypot(t.x - x, t.z - z) < 0.02),
    });
    const inside = at(withItems([T(4000, 3000)]), 4, 3);
    expect(inside.plant).toBeUndefined();
    expect(inside.mark).toBeUndefined();
    const near = at(withItems([T(-300, 3000)]), -0.3, 3);
    expect(near.plant?.kind).toBe('tree');
    expect(near.mark).toBeTruthy();
    expect(insideBox(vertsOf(near.plant!))).toBe(0);
  });

  it('手で中庭に置いた木・低木は、中庭の木として立つ（枝・葉は中庭の内側）', () => {
    // 8 × 6m の外形の東半分（x = 4〜8m）が、空に開いた中庭
    const m = house();
    const f = m.floors[0];
    const half = (x0: number, x1: number) => [P(x0, 0), P(x1, 0), P(x1, 6000), P(x0, 6000)];
    f.rooms = [
      { id: 'r1', name: 'LDK', type: 'ldk', polygon: half(0, 4000), labelPos: P(2000, 3000), area: 24 },
      { id: 'r2', name: '中庭', type: 'void', polygon: half(4000, 8000), labelPos: P(6000, 3000), area: 24 },
    ];
    f.openings = f.openings.filter((o) => o.kind === 'entrance');
    m.exteriorItems = [{ id: 't', kind: 'tree', x: 6000, y: 3200, rot: 0 }, { id: 's', kind: 'shrub', x: 5000, y: 4500, rot: 0 }];
    const r = land(m);
    for (const [x, z, kind] of [[6, 3.2, 'tree'], [5, 4.5, 'shrub']] as const) {
      const pl = r.parts.plants.find((p) => Math.hypot(p.x - x, p.z - z) < 0.02)!;
      expect(pl.kind).toBe(kind);
      const vs = vertsOf(pl);
      expect(vs.length).toBeGreaterThan(20);
      expect(vs.filter((v) => v.x < 4.075 || v.x > 7.925 || v.z < 0.075 || v.z > 5.925).length).toBe(0);
    }
    expect(r.plan.trees.some((t) => Math.hypot(t.x - 6, t.z - 3.2) < 0.02)).toBe(true);
  });

  it('同じ図面からは、いつも同じ形（木ごとの乱数は位置で決まる）', () => {
    const a = land(house());
    const b = land(house([{ x: 11000, y: 11000, r: 300 }]));
    const ta = a.parts.plants.filter((p) => p.kind === 'tree');
    const tb = b.parts.plants.filter((p) => p.kind === 'tree');
    expect(tb.length).toBe(ta.length);
    // 離れた所に低木を 1 つ足しても、木の形は変わらない
    expect(vertsOf(tb[0]).length).toBe(vertsOf(ta[0]).length);
    expect(tb[0].top).toBeCloseTo(ta[0].top, 6);
  });
});

describe('切断表示で出し入れする単位', () => {
  it('base ＋ props = mb、plants の合計 = trees。庭の塀は props に入る', () => {
    const r = land(house());
    const count = (m: { mark(): Map<string, number> }) => [...m.mark().values()].reduce((a, n) => a + n, 0);
    expect(count(r.parts.base) + r.parts.props.reduce((a, p) => a + count(p.mb), 0)).toBe(count(r.mb));
    expect(r.parts.plants.reduce((a, p) => a + count(p.mb), 0)).toBe(count(r.trees));
    const wall = r.parts.props.find((p) => p.mb.has('l.gardenWall'))!;
    expect(wall).toBeTruthy();
    expect(r.parts.base.has('l.gardenWall')).toBe(false);
    expect(wall.box.max.y).toBeCloseTo(1.93, 2);
  });

  it('窓と塀の位置の間に図面の壁が立っているときは、目隠しの塀を足さない（切り替え __NO_GARDEN_WALL_SCREENED で元に戻る）', () => {
    const screenedHouse = () => {
      const m = house();
      // 南の掃き出し窓（x 3.0〜5.5m）の 2m 先に、庭の囲いの壁（図面に描かれた壁）
      m.floors[0].walls.push({ id: 'g1', a: P(1000, 8000), b: P(7000, 8000), thickness: 150, exterior: false });
      return m;
    };
    const hasWall = (m: BuildingModel) => land(m).parts.props.some((p) => p.mb.has('l.gardenWall'));
    expect(hasWall(house())).toBe(true);
    expect(hasWall(screenedHouse())).toBe(false);
    const g = globalThis as { __NO_GARDEN_WALL_SCREENED?: boolean };
    g.__NO_GARDEN_WALL_SCREENED = true;
    try {
      expect(hasWall(screenedHouse())).toBe(true);
    } finally {
      delete g.__NO_GARDEN_WALL_SCREENED;
    }
  });

  it('断面: 切断面より取り除く側に掛かる木・塀は描かない。残す側の奥の木は描く', () => {
    // z = 3 で切って、+z の側（カメラの側）を取り除く
    const sec = { nx: 0, nz: 1, d: 3 };
    expect(plantInFrontOfSection({ x: 0, z: 5, r: 1 }, sec)).toBe(true);
    // 切断面をまたぐ木（枝張りが手前に出る）も描かない
    expect(plantInFrontOfSection({ x: 0, z: 2.5, r: 1 }, sec)).toBe(true);
    expect(plantInFrontOfSection({ x: 0, z: 1, r: 1 }, sec)).toBe(false);
    const box = (z0: number, z1: number) => new THREE.Box3(new THREE.Vector3(0, 0, z0), new THREE.Vector3(6, 1.9, z1));
    expect(boxInFrontOfSection(box(7.9, 8.1), sec)).toBe(true);
    expect(boxInFrontOfSection(box(-2.1, -1.9), sec)).toBe(false);
    // 切断面をまたぐ塀（手前から奥へ続く）: 建物（x = 0〜8m）の横を通るだけなら残す。切り口の正面に入るなら隠す
    const bbox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(8, 6, 6));
    const side = (x0: number, x1: number) => new THREE.Box3(new THREE.Vector3(x0, 0, -4), new THREE.Vector3(x1, 1.9, 10));
    expect(boxInFrontOfSection(side(-4.1, -3.9), sec, bbox)).toBe(false);
    expect(boxInFrontOfSection(side(11.9, 12.1), sec, bbox)).toBe(false);
    expect(boxInFrontOfSection(side(3.9, 4.1), sec, bbox)).toBe(true);
    // 建物の範囲が分からなければ、またぐものは隠す
    expect(boxInFrontOfSection(side(-4.1, -3.9), sec)).toBe(true);
    // 向きが逆の切断面では逆
    expect(plantInFrontOfSection({ x: 0, z: 1, r: 1 }, { nx: 0, nz: -1, d: -3 })).toBe(true);
  });

  it('輪切り: 切る高さより高い木のうち、カメラから見て建物の上に重なる木だけを隠す', () => {
    const bbox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(8, 6, 6));
    const cam = new THREE.Vector3(4, 14, 16);
    // カメラと建物の間（南の壁のすぐ前）の高い木: 樹冠が室内に重なる
    expect(plantCoversCut({ x: 4, z: 7, r: 1.2, top: 4.5 }, 1.7, cam, bbox)).toBe(true);
    // 建物の向こう側の木・横に離れた木は重ならない
    expect(plantCoversCut({ x: 4, z: -3, r: 1.2, top: 4.5 }, 1.7, cam, bbox)).toBe(false);
    expect(plantCoversCut({ x: 12, z: 7, r: 1.2, top: 4.5 }, 1.7, cam, bbox)).toBe(false);
    // 切る高さより低い植栽は隠さない
    expect(plantCoversCut({ x: 4, z: 7, r: 0.5, top: 1.0 }, 1.7, cam, bbox)).toBe(false);
  });

  it('画面が隠すもの: 断面は手前の木と塀、輪切りは建物に重なる高い木だけ。切っていなければ全部描く（__NO_PLANT_CUT でも全部描く）', () => {
    const bbox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(8, 6, 6));
    const cam = new THREE.Vector3(4, 14, 16);
    // 手前（南）の高い木・奥（北）の木・手前の低木
    const plants = [
      { x: 4, z: 7, r: 1.2, top: 4.5 },
      { x: 4, z: -3, r: 1.2, top: 4.5 },
      { x: 2, z: 7, r: 0.4, top: 0.8 },
    ];
    // 手前の塀・奥の塀・建物の横を手前から奥へ通る塀
    const box = (x0: number, x1: number, z0: number, z1: number) => ({ box: new THREE.Box3(new THREE.Vector3(x0, 0, z0), new THREE.Vector3(x1, 1.9, z1)) });
    const props = [box(0, 8, 10.9, 11.1), box(0, 8, -4.1, -3.9), box(-4.1, -3.9, -4, 11)];
    const sec = { section: { nx: 0, nz: 1, d: 3 } };
    expect(hiddenForCut(plants, props, sec, cam, bbox)).toEqual({ plants: [true, false, true], props: [true, false, false] });
    expect(hiddenForCut(plants, props, { cutY: 1.7 }, cam, bbox)).toEqual({ plants: [true, false, false], props: [false, false, false] });
    expect(hiddenForCut(plants, props, null, cam, bbox)).toEqual({ plants: [false, false, false], props: [false, false, false] });
    flags.__NO_PLANT_CUT = true;
    expect(hiddenForCut(plants, props, sec, cam, bbox)).toEqual({ plants: [false, false, false], props: [false, false, false] });
    expect(hiddenForCut(plants, props, { cutY: 1.7 }, cam, bbox)).toEqual({ plants: [false, false, false], props: [false, false, false] });
  });
});
