// 中庭は空に開く: 壁だけが 1 階から屋根まで立ち上がり、上の階の床・天井・屋根は張らない（src/core/courtyard.ts）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { courtsAbove, openCourtyards, roomsUnderSky, splitWallAtCourt, subtractPolygon, skyOpenRegions } from '../src/core/courtyard';
import { insideLoops, pointInPolygon as pointInPolygonT, polygonArea } from '../src/core/geometry';
import { applyUseValue, useValueOf } from '../src/core/roomUse';
import { rebuildFloor } from '../src/parser/assemble';
import { floorGrid } from '../src/core/roofGrid';
import { areaLegendNames, withAreaLegendNames } from '../src/parser/areaLegend';
import { buildBuilding } from '../src/scene/building';
import { buildRoofs } from '../src/scene/roof';
import { windowPortals } from '../src/scene/interiorLights';
import { resolveSpec } from '../src/styles/spec';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, extra: Partial<Room> = {}): Room => ({
  id,
  name,
  type,
  polygon: rect(x0, y0, x1, y1),
  area: ((x1 - x0) * (y1 - y0)) / 1e6,
  labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
  ...extra,
});
const wall = (id: string, ax: number, ay: number, bx: number, by: number, exterior: boolean, outsideSign: 1 | -1 = 1): Wall => ({
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: exterior ? 160 : 130,
  exterior,
  ...(exterior ? { outsideSign } : {}),
});
const opening = (id: string, wallId: string, t0: number, t1: number, kind: Opening['kind'], extra: Partial<Opening> = {}): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, ...extra });
const floor = (level: number, outline: Vec2[][], rooms: Room[], walls: Wall[], openings: Opening[] = []): Floor => ({
  level,
  elevation: 500 + (level - 1) * 2900,
  height: 2900,
  ceilingHeight: 2400,
  walls,
  openings,
  rooms,
  outline,
  stairs: [],
});
const modelOf = (floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } });

// ロの字の家: 外形 10,920 × 9,100、中庭 3,640 角（x 3,640〜7,280 / y 2,730〜6,370）
const W = 10920;
const D = 9100;
const C = { x0: 3640, y0: 2730, x1: 7280, y1: 6370 };
const courtPoly = rect(C.x0, C.y0, C.x1, C.y1);
const outer = (p: string): Wall[] => [wall(p + 'n', 0, 0, W, 0, true, -1), wall(p + 'e', W, 0, W, D, true, -1), wall(p + 's', W, D, 0, D, true, -1), wall(p + 'w', 0, D, 0, 0, true, -1)];
/** 中庭を囲む 4 本の壁（北・東・南・西）。1 階は外壁（外向き = 中庭の側）、2 階は読み取りのまま室内の壁 */
const courtWalls = (p: string, exterior: boolean): Wall[] => [
  wall(p + 'cn', C.x0, C.y0, C.x1, C.y0, exterior, 1),
  wall(p + 'ce', C.x1, C.y0, C.x1, C.y1, exterior, 1),
  wall(p + 'cs', C.x1, C.y1, C.x0, C.y1, exterior, 1),
  wall(p + 'cw', C.x0, C.y1, C.x0, C.y0, exterior, 1),
];
const ring = (p: string): Room[] => [
  room(p + 'N', 'ＬＤＫ', 'ldk', 0, 0, W, C.y0),
  room(p + 'S', '洋室', 'bedroom', 0, C.y1, W, D),
  room(p + 'W', 'ホール', 'hall', 0, C.y0, C.x0, C.y1),
  room(p + 'E', '和室', 'japanese', C.x1, C.y0, W, C.y1),
];
/** 1 階: 中庭は外形の穴（読み取りは「庭」の名の区画を外形から除く）。中庭に面して掃き出し窓 */
const f1ro = (): Floor =>
  floor(1, [rect(0, 0, W, D), courtPoly], [...ring('1'), room('1C', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1)], [...outer('1'), ...courtWalls('1', true)], [opening('1o', '1cn', 900, 2700, 'window', { windowStyle: 'hakidashi' })]);
/** 2 階: 中庭の真上を壁で囲み、名前を書かない（読み取りは隣から名前を推定した部屋にし、窓の記号を室内の引戸にする） */
const f2blank = (above: Room, extraOps: Opening[] = []): Floor =>
  floor(2, [rect(0, 0, W, D)], [...ring('2'), above], [...outer('2'), ...courtWalls('2', false)], [opening('2o1', '2cn', 900, 2700, 'sliding'), opening('2o2', '2cw', 900, 2700, 'sliding'), ...extraOps]);

const style = exteriorById('hl-jolypat-grey');
/**
 * 中庭の内側（壁から 0.7m 内）の点から真上へ光線を飛ばし、当たった面の数と名前を返す。
 * 三角形の重心で数えると、家全体に掛かる大きな三角形（陸屋根など）が中庭を覆っていても数に入らないので、光線で見る。
 * fromY〜toY（m）の間に当たる面だけ数える（床のすぐ上にかぶさる屋根 = 低い範囲、屋根まで = toY を省く）
 */
function raysUp(grp: THREE.Group, fromY: number, toY = Infinity, box = C): { n: number; names: Set<string> } {
  const names = new Set<string>();
  let n = 0;
  grp.traverse((o) => {
    const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (mat) mat.side = THREE.DoubleSide;
  });
  grp.updateMatrixWorld(true);
  const rc = new THREE.Raycaster();
  rc.far = toY - fromY;
  for (let x = box.x0 + 700; x <= box.x1 - 700; x += 560)
    for (let y = box.y0 + 700; y <= box.y1 - 700; y += 560) {
      rc.set(new THREE.Vector3(x / 1000, fromY, y / 1000), new THREE.Vector3(0, 1, 0));
      const hit = rc.intersectObject(grp, true)[0];
      if (hit) {
        n++;
        names.add((hit.object as THREE.Mesh).name);
      }
    }
  return { n, names };
}
const trianglesInCourt = raysUp;
const ROOFS = ['gable', 'hip', 'shed', 'flat'] as const;
const g = globalThis as { __NO_COURT_OPEN?: boolean; __NO_AREA_LEGEND?: boolean };
afterEach(() => {
  delete g.__NO_COURT_OPEN;
  delete g.__NO_AREA_LEGEND;
});

describe('中庭は空に開く（openCourtyards）', () => {
  it('2 階建ての真ん中の中庭: 真上の「名前の無い囲い」を外し、2 階の外形に穴をあける。面した建具は外の窓になる', () => {
    const m = modelOf([f1ro(), f2blank(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1, { inferred: true }))]);
    const d = openCourtyards(m);
    expect(d).not.toBe(m);
    // 元のモデルは書き換えない
    expect(m.floors[1].rooms.some((r) => r.id === '2X')).toBe(true);
    const f2 = d.floors[1];
    expect(f2.rooms.some((r) => r.id === '2X')).toBe(false);
    expect(f2.outline.length).toBe(2);
    expect(insideLoops({ x: 5460, y: 4550 }, f2.outline)).toBe(false);
    expect(insideLoops({ x: 1820, y: 4550 }, f2.outline)).toBe(true);
    // 室内の引戸として読めていた窓の記号 → 腰窓（人は出られない）
    for (const id of ['2o1', '2o2']) {
      const o = f2.openings.find((x) => x.id === id)!;
      expect(o.kind).toBe('window');
      expect(o.windowStyle).toBe('koshi');
      expect(o.sill).toBe(900);
    }
    // 1 階は変えない（中庭はもう外形の外。掃き出し窓もそのまま）
    expect(d.floors[0]).toBe(m.floors[0]);
    expect(skyOpenRegions(d.floors[0]).length).toBe(1);
    expect(skyOpenRegions(f2).length).toBe(1);
    // 屋根の升目: 中庭の真上には掛からない
    const grid = floorGrid(d.floors, 1);
    const ix = grid.xs.findIndex((x, i) => x <= 5460 && grid.xs[i + 1] > 5460);
    const iz = grid.zs.findIndex((z, i) => z <= 4550 && grid.zs[i + 1] > 4550);
    expect(ix >= 0 && iz >= 0 ? grid.mask[iz * grid.nx + ix] : 0).toBe(0);
  });

  it('中庭に面した 2 階の壁は外壁として立つ（外向き = 中庭の側。壁の id は変えない）', () => {
    const d = openCourtyards(modelOf([f1ro(), f2blank(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1, { inferred: true }))]));
    const f2 = d.floors[1];
    for (const id of ['2cn', '2ce', '2cs', '2cw']) {
      const w = f2.walls.find((x) => x.id === id)!;
      expect(w.exterior).toBe(false);
      const ps = splitWallAtCourt(f2, w, f2.openings.filter((o) => o.wallId === id));
      expect(ps.length).toBe(1);
      expect(ps[0].w.id).toBe(id);
      expect(ps[0].w.exterior).toBe(true);
      // 外向きの先は中庭の中
      const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      const n = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
      const s = ps[0].w.outsideSign!;
      expect(mid.x + n.x * s * 500 > C.x0 && mid.x + n.x * s * 500 < C.x1 && mid.y + n.y * s * 500 > C.y0 && mid.y + n.y * s * 500 < C.y1).toBe(true);
    }
    // 中庭に面さない壁は、受け取った物そのまま
    const n = f2.walls.find((x) => x.id === '2n')!;
    const whole = splitWallAtCourt(f2, n, []);
    expect(whole.length).toBe(1);
    expect(whole[0].w).toBe(n);
  });

  it('3D: 中庭の真上に、2 階の床・天井・屋根・家具のどれも無い（切妻・寄棟・片流れ・陸屋根）', () => {
    const m = modelOf([f1ro(), f2blank(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1, { inferred: true }))]);
    const { mb } = buildBuilding(m, { exterior: style });
    const body = trianglesInCourt(mb.build(() => new THREE.MeshBasicMaterial()), 1.5);
    expect([...body.names]).toEqual([]);
    for (const type of ROOFS) {
      const roof = trianglesInCourt(buildRoofs(m, style, type).mb.build(() => new THREE.MeshBasicMaterial()), 1.5);
      expect([type, ...roof.names]).toEqual([type]);
    }
    // 切り替えを入れると元の動き（中庭の上に 2 階の床・屋根が掛かる）
    g.__NO_COURT_OPEN = true;
    const old = trianglesInCourt(buildBuilding(m, { exterior: style }).mb.build(() => new THREE.MeshBasicMaterial()), 1.5);
    expect(old.n).toBeGreaterThan(0);
    expect(openCourtyards(m)).toBe(m);
  });

  it('上の階の図面が「吹抜」「中庭」と書いた囲いも空に開く。手すりだけで仕切った室内の吹抜は変えない', () => {
    const v = openCourtyards(modelOf([f1ro(), f2blank(room('2X', '吹抜', 'void', C.x0, C.y0, C.x1, C.y1))]));
    expect(v.floors[1].rooms.some((r) => r.id === '2X')).toBe(false);
    expect(insideLoops({ x: 5460, y: 4550 }, v.floors[1].outline)).toBe(false);
    // 「中庭」と書いた 2 階（読み取りは外形から除いている）: 宙に浮く床の区画を外す。外形はそのまま
    const f2 = f2blank(room('2X', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1));
    f2.outline = [rect(0, 0, W, D), courtPoly];
    const c = openCourtyards(modelOf([f1ro(), f2]));
    expect(c.floors[1].rooms.some((r) => r.id === '2X')).toBe(false);
    expect(c.floors[1].outline).toEqual(f2.outline);
    // 西の壁が無い吹抜（ホールから手すり越しに見下ろす）= 室内の吹抜。部屋のまま
    const open = f2blank(room('2X', '吹抜', 'void', C.x0, C.y0, C.x1, C.y1));
    open.walls = open.walls.filter((w) => w.id !== '2cw');
    open.openings = open.openings.filter((o) => o.wallId !== '2cw');
    const m = modelOf([f1ro(), open]);
    expect(openCourtyards(m)).toBe(m);
  });

  it('真上に部屋が描かれている所は、屋根のある庭のまま（室名がある・開き戸でつながる）', () => {
    const named = modelOf([f1ro(), f2blank(room('2X', '書斎', 'study', C.x0, C.y0, C.x1, C.y1))]);
    expect(openCourtyards(named)).toBe(named);
    const door = modelOf([f1ro(), f2blank(room('2X', '納戸', 'storage', C.x0, C.y0, C.x1, C.y1, { inferred: true }), [opening('2d', '2ce', 900, 1700, 'door')])]);
    expect(openCourtyards(door)).toBe(door);
  });

  it('2 階が中庭の一部に張り出す: 部屋の載る所は残し、残りだけ空に開く', () => {
    const mx = (C.x0 + C.x1) / 2;
    const f2 = floor(
      2,
      [rect(0, 0, W, D)],
      [...ring('2'), room('2A', '主寝室', 'bedroom', C.x0, C.y0, mx, C.y1), room('2X', 'ＷＩＣ', 'closet', mx, C.y0, C.x1, C.y1, { inferred: true })],
      [...outer('2'), ...courtWalls('2', false), wall('2m', mx, C.y0, mx, C.y1, false)],
      [opening('2o', '2ce', 900, 2700, 'sliding')],
    );
    const d = openCourtyards(modelOf([f1ro(), f2]));
    const o = d.floors[1].outline;
    expect(d.floors[1].rooms.map((r) => r.id)).not.toContain('2X');
    expect(d.floors[1].rooms.map((r) => r.id)).toContain('2A');
    expect(insideLoops({ x: mx - 800, y: 4550 }, o)).toBe(true);
    expect(insideLoops({ x: mx + 800, y: 4550 }, o)).toBe(false);
  });

  it('1 階だけの中庭（2 階が載らない）・中庭の無い家は、受け取ったモデルをそのまま返す', () => {
    // 2 階は北側だけ（中庭の上に掛からない）
    const f2 = floor(2, [rect(0, 0, W, C.y0)], [room('2N', '洋室', 'bedroom', 0, 0, W, C.y0)], [wall('2n', 0, 0, W, 0, true, -1), wall('2e', W, 0, W, C.y0, true, -1), wall('2s', W, C.y0, 0, C.y0, true, -1), wall('2w', 0, C.y0, 0, 0, true, -1)]);
    const one = modelOf([f1ro(), f2]);
    expect(openCourtyards(one)).toBe(one);
    const hiraya = modelOf([f1ro()]);
    expect(openCourtyards(hiraya)).toBe(hiraya);
    const none = modelOf([floor(1, [rect(0, 0, W, D)], [room('a', 'ＬＤＫ', 'ldk', 0, 0, W, D)], outer('1')), floor(2, [rect(0, 0, W, D)], [room('b', '洋室', 'bedroom', 0, 0, W, D)], outer('2'))]);
    expect(openCourtyards(none)).toBe(none);
    for (const f of none.floors) for (const w of f.walls) expect(splitWallAtCourt(f, w, [])[0].w).toBe(w);
  });

  it('外周に接する中庭（コの字）: 外から囲う壁は 1 階から 2 階へ続けて立ち、2 階の外形は切り欠きになる', () => {
    // 中庭は南の外周に接する（x 3,640〜7,280 / y 6,370〜9,100）。南側は 1・2 階とも目隠しの壁
    const K = { x0: 3640, y0: 6370, x1: 7280, y1: D };
    const notch = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: D },
      { x: K.x1, y: D },
      { x: K.x1, y: K.y0 },
      { x: K.x0, y: K.y0 },
      { x: K.x0, y: D },
      { x: 0, y: D },
    ];
    const rooms = (p: string): Room[] => [room(p + 'N', 'ＬＤＫ', 'ldk', 0, 0, W, K.y0), room(p + 'W', '洋室', 'bedroom', 0, K.y0, K.x0, D), room(p + 'E', '和室', 'japanese', K.x1, K.y0, W, D)];
    const inner = (p: string, ext: boolean): Wall[] => [wall(p + 'kn', K.x0, K.y0, K.x1, K.y0, ext, 1), wall(p + 'kw', K.x0, K.y0, K.x0, D, ext, -1), wall(p + 'ke', K.x1, K.y0, K.x1, D, ext, 1)];
    const f1 = floor(1, [notch], [...rooms('1'), room('1C', '中庭', 'balcony', K.x0, K.y0, K.x1, K.y1)], [wall('1n', 0, 0, W, 0, true, -1), wall('1e', W, 0, W, D, true, -1), wall('1w', 0, D, 0, 0, true, -1), wall('1sw', K.x0, D, 0, D, true, -1), wall('1se', W, D, K.x1, D, true, -1), ...inner('1', true), wall('1screen', K.x1, D, K.x0, D, false)]);
    const f2 = floor(2, [rect(0, 0, W, D)], [...rooms('2'), room('2X', 'ホール', 'hall', K.x0, K.y0, K.x1, K.y1, { inferred: true })], [...outer('2'), ...inner('2', false)], [opening('2o', '2kn', 900, 2700, 'sliding')]);
    const d = openCourtyards(modelOf([f1, f2]));
    const o2 = d.floors[1].outline;
    expect(o2.length).toBe(1);
    expect(o2[0].length).toBe(8);
    expect(Math.abs(polygonArea(o2[0])) / 1e6).toBeCloseTo((W * D - (K.x1 - K.x0) * (K.y1 - K.y0)) / 1e6, 1);
    // 1 階の目隠しの壁: 上の階にも同じ位置に壁が続くので、腰の高さで止めずに階の高さまで
    const s1 = splitWallAtCourt(d.floors[0], f1.walls.find((w) => w.id === '1screen')!, []);
    expect(s1.length).toBe(1);
    expect(s1[0].w.exterior).toBe(true);
    expect(s1[0].w.topMm).toBe(2900);
    // 2 階の南の外壁（全長 10,920）: 中庭に面する区間だけ分ける（分けないと、区間の中央の部屋で面の仕上げが決まり、中庭の側が室内の仕上げになる）
    const s2 = splitWallAtCourt(d.floors[1], f2.walls.find((w) => w.id === '2s')!, []);
    expect(s2.length).toBe(3);
    expect(s2.every((p) => p.w.id === '2s')).toBe(true);
    const lens = s2.map((p) => Math.round(Math.hypot(p.w.b.x - p.w.a.x, p.w.b.y - p.w.a.y)));
    expect(lens.reduce((a, b) => a + b, 0)).toBe(W);
    expect(Math.abs(lens[1] - (K.x1 - K.x0))).toBeLessThanOrEqual(200);
  });

  it('地下の上に載る 1 階の中庭（下に階がある）も、上は空に開く', () => {
    const b1 = floor(1, [rect(0, 0, W, D)], [room('0', '車庫', 'garage', 0, 0, W, D)], outer('0'));
    const f1 = { ...f1ro(), level: 2, elevation: 3400 };
    const f2 = { ...f2blank(room('2X', '室', 'other', C.x0, C.y0, C.x1, C.y1)), level: 3, elevation: 6300 };
    const d = openCourtyards(modelOf([b1, f1, f2]));
    expect(d.floors[2].rooms.some((r) => r.id === '2X')).toBe(false);
    expect(insideLoops({ x: 5460, y: 4550 }, d.floors[2].outline)).toBe(false);
    expect(d.floors[0]).toBe(b1);
    // 地下の階の屋根は、中庭の床の下には掛けない（真上を開いたとたんに「上の階が載らない所」になるので、
    // 除かないと中庭の床のすぐ上に下の階の屋根が出て、掃き出し窓の足元を隠す）
    expect(courtsAbove(d.floors[0]).length).toBe(1);
    const m = modelOf([b1, f1, f2]);
    const floorY = 3.4;
    const mat = () => new THREE.MeshBasicMaterial();
    expect(raysUp(buildBuilding(m, { exterior: style }).mb.build(mat), floorY + 0.05).n).toBe(0);
    for (const type of ROOFS) {
      const roof = buildRoofs(m, style, type).mb.build(mat);
      expect([type, 'low', ...raysUp(roof, floorY + 0.05, floorY + 1.2).names]).toEqual([type, 'low']);
      expect([type, 'sky', ...raysUp(roof, floorY + 0.05).names]).toEqual([type, 'sky']);
      // 床より下（地下の階の高さ）にも、中庭の範囲に屋根の面は無い
      expect([type, 'under', ...raysUp(roof, 0.6, floorY + 0.05).names]).toEqual([type, 'under']);
    }
    // 切り替えを入れると、下の階の屋根の升目は元のまま
    g.__NO_COURT_OPEN = true;
    expect(courtsAbove(d.floors[0]).length).toBe(0);
  });

  it('もう一度通しても同じ結果（直したモデルを渡しても、空に開いた範囲の覚えが消えない）', () => {
    const d = openCourtyards(modelOf([f1ro(), f2blank(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1, { inferred: true }))]));
    const again = openCourtyards(d);
    expect(again).toBe(d);
    expect(skyOpenRegions(again.floors[1]).length).toBe(1);
    expect(skyOpenRegions(again.floors[0]).length).toBe(1);
    const w = again.floors[1].walls.find((x) => x.id === '2cn')!;
    expect(splitWallAtCourt(again.floors[1], w, [])[0].w.exterior).toBe(true);
  });

  it('外した区画には、部屋名の札も、窓からの光の入口の抜けも無い（1 階の「中庭」の札は残る）', () => {
    const m = modelOf([f1ro(), f2blank(room('2X', '洋室', 'bedroom', C.x0, C.y0, C.x1, C.y1, { inferred: true }))]);
    expect(roomsUnderSky(m, 2).map((r) => r.id)).not.toContain('2X');
    expect(roomsUnderSky(m, 2).map((r) => r.id)).toContain('2N');
    expect(roomsUnderSky(m, 1).map((r) => r.name)).toContain('中庭');
    // 中庭に面した 2 階の窓（図面のモデルでは室内の壁の引戸）も、窓からの光の入口に数える。向きは室内の側
    const portals = windowPortals(m, resolveSpec(undefined, undefined)).filter((p) => p.level === 2);
    expect(portals.length).toBe(2);
    const north = portals.find((p) => Math.abs(p.pos.z - C.y0 / 1000) < 0.2)!;
    expect(north.normal.z).toBeLessThan(-0.9);
    g.__NO_COURT_OPEN = true;
    expect(roomsUnderSky(m, 2).map((r) => r.id)).toContain('2X');
    expect(windowPortals(m, resolveSpec(undefined, undefined)).filter((p) => p.level === 2).length).toBe(0);
  });

  it('囲いの壁が中庭より両端に長い: 面さない端の区間も一緒に階の高さまで立つ（上の階の壁の下に縦のすき間をあけない）', () => {
    // 東の外周に接する中庭（x 7,280〜10,920 / y 3,000〜6,000）。東の囲いの壁は中庭より北に 500・南に 400 長く、端の外は屋外（ポーチ・何も無い所）
    const K = { x0: 7280, y0: 3000, x1: W, y1: 6000 };
    const f1 = floor(
      1,
      [rect(0, 0, K.x0, D)],
      [room('1A', 'ＬＤＫ', 'ldk', 0, 0, K.x0, D), room('1C', '坪庭', 'balcony', K.x0, K.y0, K.x1, K.y1), room('1P', 'ポーチ', 'porch', K.x0, K.y0 - 500, K.x1, K.y0)],
      [wall('1n', 0, 0, K.x0, 0, true, -1), wall('1e', K.x0, 0, K.x0, D, true, -1), wall('1s', K.x0, D, 0, D, true, -1), wall('1w', 0, D, 0, 0, true, -1), wall('1screen', W, K.y0 - 500, W, K.y1 + 400, true, -1)],
    );
    const f2 = floor(2, [rect(0, 0, K.x0, D)], [room('2A', '洋室', 'bedroom', 0, 0, K.x0, D)], [wall('2n', 0, 0, K.x0, 0, true, -1), wall('2e', K.x0, 0, K.x0, D, true, -1), wall('2s', K.x0, D, 0, D, true, -1), wall('2w', 0, D, 0, 0, true, -1), wall('2screen', W, K.y0 - 500, W, K.y1 + 400, true, -1)]);
    const d = openCourtyards(modelOf([f1, f2]));
    const ps = splitWallAtCourt(d.floors[0], f1.walls.find((w) => w.id === '1screen')!, []);
    expect(ps.length).toBe(3);
    expect(ps.map((p) => p.w.topMm)).toEqual([2900, 2900, 2900]);
    // 先に別の決まり（バルコニー・ポーチの境）で区間に分かれた端だけを渡しても、囲いの続きとして立つ
    const screen = f1.walls.find((w) => w.id === '1screen')!;
    const endN: Wall = { ...screen, b: { x: W, y: K.y0 } };
    const endS: Wall = { ...screen, a: { x: W, y: K.y1 } };
    for (const e of [endN, endS]) expect(splitWallAtCourt(d.floors[0], e, []).map((p) => p.w.topMm)).toEqual([2900]);
    // 中庭から離れた壁は立てない
    const far: Wall = { ...screen, a: { x: W, y: 0 }, b: { x: W, y: 1500 } };
    expect(splitWallAtCourt(d.floors[0], far, [])[0].w).toBe(far);
    // 上の階に壁が続かない囲いは、端も含めて今までどおり（腰の高さ）
    const low = openCourtyards(modelOf([f1, { ...f2, walls: f2.walls.filter((w) => w.id !== '2screen') }]));
    expect(splitWallAtCourt(low.floors[0], f1.walls.find((w) => w.id === '1screen')!, []).every((p) => p.w.topMm == null)).toBe(true);
    // 端の片側が室内の部屋なら、その区間は部屋の壁（立てない）
    const f1in = { ...f1, rooms: [...f1.rooms.filter((r) => r.id !== '1P'), room('1P', '物入', 'storage', K.x0, K.y0 - 500, K.x1, K.y0)] };
    const mix = splitWallAtCourt(openCourtyards(modelOf([f1in, f2])).floors[0], f1.walls.find((w) => w.id === '1screen')!, []);
    expect(mix.map((p) => p.w.topMm)).toEqual([undefined, 2900, 2900]);
  });
});

describe('2 階の中庭と、その上の 3 階の吹抜（屋根なし）', () => {
  // 1 階は中庭の下も部屋。2 階の中庭は床（デッキ）があって上は空。3 階は中庭の真上を壁で囲む
  const f1full = (): Floor => floor(1, [rect(0, 0, W, D)], [...ring('1'), room('1C', 'ＬＤＫ', 'ldk', C.x0, C.y0, C.x1, C.y1)], [...outer('1')]);
  const fUp = (level: number, center: Room): Floor => floor(level, [rect(0, 0, W, D)], [...ring(String(level)), center], [...outer(String(level)), ...courtWalls(String(level), false)], [opening(level + 'o1', level + 'cn', 900, 2700, 'window')]);
  const mat = () => new THREE.MeshBasicMaterial();
  const deckY = (500 + 2900) / 1000;
  /** 2 階の中庭の床の上（0.3m）から上へ: 当たる面。1 階の天井の上から 2 階の床まで: 中庭の床 */
  const look = (m: BuildingModel) => {
    const grp = new THREE.Group();
    grp.add(buildBuilding(m, { exterior: style }).mb.build(mat));
    grp.add(buildRoofs(m, style, 'flat').mb.build(mat));
    return { above: raysUp(grp, deckY + 0.3), deck: raysUp(grp, 0.5 + 2.4 + 0.05, deckY + 0.3) };
  };
  // 方眼で用途を変えた区画は、2 階の外形に残ったまま（読み取りなら外形から外れている）
  const cases: [string, Room, Room][] = [
    ['2 階・3 階とも「中庭」の名', room('2C', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1), room('3C', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1)],
    ['3 階は吹抜', room('2C', '中庭', 'balcony', C.x0, C.y0, C.x1, C.y1), room('3C', '吹抜', 'void', C.x0, C.y0, C.x1, C.y1)],
    ['方眼の用途「中庭」（名前は洋室のまま）', room('2C', '洋室', 'balcony', C.x0, C.y0, C.x1, C.y1, { court: true }), room('3C', '洋室', 'balcony', C.x0, C.y0, C.x1, C.y1, { court: true })],
  ];
  for (const [name, c2, c3] of cases)
    it(`${name}: 中庭の上に 3 階の床・天井・屋根が無く、2 階の中庭の床（デッキ）はある`, () => {
      const { above, deck } = look(modelOf([f1full(), fUp(2, c2), fUp(3, c3)]));
      expect([...above.names]).toEqual([]);
      expect([...deck.names]).toEqual(['ext.balcony']);
    });

  it('ふつうのバルコニーを上下に重ねた家は、今までどおり 3 階のバルコニーの床が 2 階のバルコニーの屋根になる', () => {
    const { above } = look(modelOf([f1full(), fUp(2, room('2C', 'バルコニー', 'balcony', C.x0, C.y0, C.x1, C.y1)), fUp(3, room('3C', 'バルコニー', 'balcony', C.x0, C.y0, C.x1, C.y1))]));
    expect(above.n).toBeGreaterThan(0);
  });

  it('方眼の用途: 「中庭（屋根なし・上は空）」で印が付き、「バルコニー」に戻すと外れる。室名に「庭」があれば印が無くても中庭', () => {
    const l: { type?: Room['type']; court?: boolean } = {};
    applyUseValue(l, 'balcony:court');
    expect(l).toEqual({ type: 'balcony', court: true });
    expect(useValueOf({ type: 'balcony', name: '洋室', court: true })).toBe('balcony:court');
    applyUseValue(l, 'balcony');
    expect(l).toEqual({ type: 'balcony' });
    expect(useValueOf({ type: 'balcony', name: '洋室' })).toBe('balcony');
    expect(useValueOf({ type: 'balcony', name: '坪庭' })).toBe('balcony:court');
  });

  it('方眼で作り直しても、札の「中庭」の印が部屋に残る', () => {
    const f = fUp(2, room('2C', '洋室', 'balcony', C.x0, C.y0, C.x1, C.y1));
    const labels = f.rooms.map((r) => ({ name: r.name, x: r.labelPos.x, y: r.labelPos.y, ...(r.id === '2C' ? { type: 'balcony' as const, court: true } : {}) }));
    const nf = rebuildFloor(f, labels, 0);
    const c = nf.rooms.find((r) => pointInPolygonT(r.labelPos, courtPoly));
    expect(c?.court).toBe(true);
    expect(nf.rooms.filter((r) => r.court).length).toBe(1);
  });
});

describe('外形から多角形を切り取る（subtractPolygon）', () => {
  const o = [rect(0, 0, 10000, 8000)];
  const area = (ls: Vec2[][]) => ls.reduce((s, l) => s + Math.abs(polygonArea(l)), 0);
  it('外形の辺に触れない: 穴として足す', () => {
    const r = subtractPolygon(o, rect(3000, 3000, 5000, 5000));
    expect(r.length).toBe(2);
    expect(insideLoops({ x: 4000, y: 4000 }, r)).toBe(false);
  });
  it('辺に接する: 切り欠きになる（輪郭は 1 本）。数 cm のずれは外形へ寄せる', () => {
    const r = subtractPolygon(o, rect(3000, 5030, 5000, 8000));
    expect(r.length).toBe(1);
    expect(r[0].length).toBe(8);
    expect(insideLoops({ x: 4000, y: 7000 }, r)).toBe(false);
    expect(insideLoops({ x: 4000, y: 4000 }, r)).toBe(true);
    const corner = subtractPolygon(o, rect(7000, 5000, 10020, 8010));
    expect(corner.length).toBe(1);
    expect(corner[0].length).toBe(6);
    expect(area(corner) / 1e6).toBeCloseTo(80 - 9, 1);
  });
  it('斜めの辺のある形も切り取れる', () => {
    const tri = [
      { x: 4000, y: 8000 },
      { x: 6000, y: 8000 },
      { x: 5000, y: 6000 },
    ];
    const r = subtractPolygon(o, tri);
    expect(insideLoops({ x: 5000, y: 7500 }, r)).toBe(false);
    expect(insideLoops({ x: 5000, y: 5500 }, r)).toBe(true);
    expect(area(r) / 1e6).toBeCloseTo(80 - 2, 1);
  });
  it('外形の外の多角形は何もしない', () => {
    expect(subtractPolygon(o, rect(11000, 0, 12000, 1000))).toBe(o);
  });
});

describe('面積表の領域名を区画の名前として読む（areaLegend）', () => {
  const t = (str: string, x: number, y: number, size = 240) => ({ str, x, y, size, angle: 0 });
  /** 題・見出し・行（記号）・合計の 1 つの表。左上が (x, y) */
  const table = (title: string, mark: string, x: number, y: number) => [t(title, x + 2200, y), t('形 状', x + 840, y + 400), t('計 算 式', x + 2280, y + 400), t('面 積(㎡)', x + 4000, y + 400), t(mark, x, y + 720, 200), t('矩形', x + 840, y + 800), t('3.640×3.640', x + 2140, y + 800), t('13.249600', x + 4160, y + 800), t('合 計', x + 280, y + 1200), t('13.25', x + 4400, y + 1200)];
  const plan = [t('ＬＤＫ', 10000, 19000, 280), t('A3', 17000, 20000, 246), t('A2', 13600, 10500, 246)];
  it('題が「中庭」の表の記号（A3）と同じ記号の位置を、中庭の名前として返す', () => {
    const texts = [...plan, ...table('ポーチ', 'A2', 23500, 9000), ...table('中庭', 'A3', 23500, 11200)];
    const names = areaLegendNames(texts);
    expect(names).toEqual([{ title: '中庭', mark: 'A3', x: 17000, y: 20000, size: 246 }]);
    const warnings: string[] = [];
    const page = withAreaLegendNames({ pageIndex: 1, texts }, warnings);
    expect(page.texts.filter((x) => x.str === '中庭' && x.x === 17000 && x.y === 20000).length).toBe(1);
    expect(warnings.length).toBe(1);
  });
  it('中庭の表が無い・記号が図の中に無い・同じ記号が別の題の表にもある ときは何も足さない（同じページを返す）', () => {
    const noCourt = { pageIndex: 0, texts: [...plan, ...table('ポーチ', 'A2', 23500, 9000)] };
    expect(withAreaLegendNames(noCourt)).toBe(noCourt);
    const noMark = { pageIndex: 0, texts: [t('ＬＤＫ', 10000, 19000, 280), ...table('中庭', 'A3', 23500, 11200)] };
    expect(withAreaLegendNames(noMark)).toBe(noMark);
    const twice = { pageIndex: 0, texts: [...plan, ...table('中庭', 'A3', 23500, 11200), ...table('ポーチ', 'A3', 23500, 14000)] };
    expect(withAreaLegendNames(twice)).toBe(twice);
  });
  it('切り替え（__NO_AREA_LEGEND）で読まない', () => {
    g.__NO_AREA_LEGEND = true;
    expect(areaLegendNames([...plan, ...table('中庭', 'A3', 23500, 11200)])).toEqual([]);
  });
});
