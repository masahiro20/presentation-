// 日照: 中庭の壁の窓・庭に足した壁の足元・屋根を外して室内の日なたを見る（2026-12。チケット 20 の見直し）
//
// 起きていたこと:
//  - 中庭の区画（種類は「バルコニー・中庭」）に面して立てた壁は、手すり壁（床 +1.1 m）の扱いが先に決まり、
//    窓の枠とガラスだけが低い壁の上に浮いていた。ロの字の中庭（外形の穴）の中の壁は「内壁」「室内窓」と表示されていた
//  - 3D の道具で庭に足した壁（外壁の印が無い）は、家の床の高さから立っていて、地面から約 0.5 m 浮いていた
//  - 腰高のある「開口」（素通しの窓）の腰壁を固定するテストが無かった
//  - 図面から起こした家は、窓から入った日が室内に落ちていても、それが見える見え方が無かった
//
// 決まり（ここで固定する）:
//  - 地面に立つ階の「両側とも屋外の壁」は、足元は地面まで。窓があれば天端は窓の上まで（手すり壁・塀の扱いでも）
//  - 屋外 = 外形の外・外形の穴の中・屋外の区画の中
//  - 屋根を外す見え方は、見えなくした屋根・壁と同じ形の「影だけのメッシュ」で影を落とす（ガラスは入れない）
//  - 「日だまりへ」は、計算と同じ光線（ガラスは通る・壁は止める）で日のいちばん広く落ちる部屋を探す
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildOccluderFrom, isShadedFrom } from '../src/sun/analysis';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import { groundOutdoorWall, isGardenWall, raiseTopForWindows, setGardenOpeningGlazed, wallStandsOutdoors } from '../src/core/gardenWall';
import { buildShadowProxy, findSunPatch } from '../src/app/steps/sunInside';
import { BIG_PART_SHARE, bigPartShare } from '../src/sunstudy/glassPick';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
type G = { __NO_GARDEN_WALL_GROUND?: boolean; __NO_OPEN_SILL?: boolean };

type Kind = 'U' | 'Umid' | 'O';
/**
 * 10 m 角の家と中庭。
 *  - U: コの字（南に開く）。中庭 x 3〜7 m・y 4〜8 m。中庭を閉じる壁 y = 8 m
 *  - Umid: 同じコの字で、中庭の中ほど（y = 6.5 m）に立つ壁（両端はどこにも付かない）
 *  - O: ロの字。中庭（外形の穴）x 3〜7 m・y 3〜7 m。中庭の中（y = 6 m）に立つ壁
 * 壁の中ほど 1.6 m に窓（腰高 900・高さ 1100）。court = 中庭の区画（種類「バルコニー・中庭」）を置く
 */
function courtModel(kind: Kind, opts: { court?: boolean; two?: boolean; open?: boolean } = {}): { m: BuildingModel; g: { a: Vec2; b: Vec2 } } {
  let O: Vec2[];
  let loops: Vec2[][];
  let g: { a: Vec2; b: Vec2 };
  let court: Vec2[];
  let roomPoly: Vec2[];
  if (kind === 'O') {
    O = [P(0, 0), P(10000, 0), P(10000, 10000), P(0, 10000)];
    court = [P(3000, 3000), P(7000, 3000), P(7000, 7000), P(3000, 7000)];
    loops = [O, [...court].reverse()];
    g = { a: P(3500, 6000), b: P(6500, 6000) };
    // 部屋は中庭の北側の帯（中庭にはかぶらない）
    roomPoly = [P(0, 0), P(10000, 0), P(10000, 3000), P(0, 3000)];
  } else {
    O = [P(0, 0), P(10000, 0), P(10000, 8000), P(7000, 8000), P(7000, 4000), P(3000, 4000), P(3000, 8000), P(0, 8000)];
    court = [P(3000, 4000), P(7000, 4000), P(7000, 8000), P(3000, 8000)];
    loops = [O];
    g = kind === 'U' ? { a: P(3000, 8000), b: P(7000, 8000) } : { a: P(3500, 6500), b: P(6500, 6500) };
    roomPoly = O;
  }
  const walls: Wall[] = [];
  for (const l of loops) l.forEach((a, i) => walls.push({ id: `w${walls.length}`, a, b: l[(i + 1) % l.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
  walls.push({ id: 'g1', ...g, thickness: 150, exterior: false });
  const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
  const op: Opening = { id: 'gw', wallId: 'g1', kind: 'window', t0: L / 2 - 800, t1: L / 2 + 800, sill: 900, height: 1100 };
  setGardenOpeningGlazed(op, !opts.open);
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: roomPoly, labelPos: P(1500, 1500), area: 60 }];
  const courtRoom: Room = { id: 'c1', name: '中庭', type: 'balcony', polygon: court, labelPos: P(5000, 5500), area: 16 };
  const mk = (level: number): Floor => ({
    level,
    elevation: level === 1 ? 500 : 3400,
    height: 2900,
    ceilingHeight: 2400,
    outline: loops,
    rooms: level === 1 && opts.court ? [...rooms, courtRoom] : rooms,
    stairs: [],
    openings: level === 1 ? [op] : [],
    walls: level === 1 ? walls : walls.filter((w) => w.id !== 'g1'),
  });
  return { m: { name: 't', floors: opts.two ? [mk(1), mk(2)] : [mk(1)], northAngleDeg: 0, report }, g };
}

function occluderOf(m: BuildingModel) {
  const grp = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
  grp.updateMatrixWorld(true);
  return { grp, occ: buildOccluderFrom([grp], (mesh) => !String(mesh.userData.matKey ?? '').startsWith('ext.glass')) };
}

/** 壁の 0.3 m 手前から、壁に直角に 0.6 m だけ水平の光線を飛ばす（壁そのものに当たるか）。x は壁の端 a からの距離 (m) */
function hitsWall(occ: ReturnType<typeof occluderOf>['occ'], g: { a: Vec2; b: Vec2 }, alongM: number, h: number): boolean {
  const z = g.a.y / 1000;
  const x = Math.min(g.a.x, g.b.x) / 1000 + alongM;
  return !!occ.bvh.raycastFirst(new THREE.Ray(new THREE.Vector3(x, h, z - 0.3), new THREE.Vector3(0, 0, 1)), THREE.DoubleSide, 0, 0.6);
}

afterEach(() => {
  delete (globalThis as G).__NO_GARDEN_WALL_GROUND;
  delete (globalThis as G).__NO_OPEN_SILL;
});

describe('屋外に立つ壁の見分け（wallStandsOutdoors・isGardenWall）', () => {
  it('外形の穴（ロの字の中庭）の中の壁は屋外。区画が無くても、中庭の区画があっても', () => {
    for (const court of [false, true]) {
      const { m, g } = courtModel('O', { court });
      const f = m.floors[0];
      expect(wallStandsOutdoors(f, { ...g, thickness: 150 }), `court=${court}`).toBe(true);
      expect(isGardenWall(f, { ...g, thickness: 150, exterior: false }), `court=${court}`).toBe(true);
    }
  });

  it('外形の中に描かれた中庭の区画（バルコニー・中庭）に両側が面する壁は屋外。区画が屋内の部屋なら屋内', () => {
    const O = [P(0, 0), P(10000, 0), P(10000, 8000), P(0, 8000)];
    const court: Room = { id: 'c', name: '中庭', type: 'balcony', polygon: [P(3000, 2000), P(7000, 2000), P(7000, 6000), P(3000, 6000)], labelPos: P(5000, 4000), area: 16 };
    const w = { a: P(3500, 4000), b: P(6500, 4000), thickness: 150, exterior: false };
    expect(isGardenWall({ outline: [O], rooms: [court], level: 1 }, w)).toBe(true);
    expect(isGardenWall({ outline: [O], rooms: [{ ...court, type: 'ldk' }], level: 1 }, w)).toBe(false);
    expect(isGardenWall({ outline: [O], rooms: [], level: 1 }, w)).toBe(false);
    // 片側だけ中庭（中庭と部屋の境）は屋外の壁ではない
    expect(isGardenWall({ outline: [O], rooms: [court], level: 1 }, { a: P(3000, 2000), b: P(7000, 2000), thickness: 150, exterior: false })).toBe(false);
  });

  it('2 階のバルコニーの壁は「外の壁」と呼ばない。地面まで下ろす決まりも 1 階だけ', () => {
    const O = [P(0, 0), P(10000, 0), P(10000, 8000), P(0, 8000)];
    const w = { a: P(2000, 9000), b: P(6000, 9000), thickness: 150, exterior: false };
    expect(isGardenWall({ outline: [O], level: 1 }, w)).toBe(true);
    expect(isGardenWall({ outline: [O], level: 2 }, w)).toBe(false);
    expect(groundOutdoorWall({ outline: [O], level: 1, elevation: 500 }, w)).toBe(true);
    expect(groundOutdoorWall({ outline: [O], level: 2, elevation: 3400 }, w)).toBe(false);
  });

  it('窓の上まで上げる天端: 窓が無ければそのまま。あれば窓の上端 +0.3 m（階の天端は越えない・今より下げない）', () => {
    expect(raiseTopForWindows(1.6, 0.5, [], 3.4)).toBe(1.6);
    expect(raiseTopForWindows(1.6, 0.5, [{ kind: 'door', sill: 0, height: 2000 }], 3.4)).toBe(1.6);
    expect(raiseTopForWindows(1.6, 0.5, [{ kind: 'window', sill: 900, height: 1100 }], 3.4)).toBeCloseTo(2.8, 6);
    expect(raiseTopForWindows(1.6, 0.5, [{ kind: 'open', sill: 900, height: 1100 }], 3.4)).toBeCloseTo(2.8, 6);
    expect(raiseTopForWindows(1.6, 0.5, [{ kind: 'window', sill: 1700, height: 1500 }], 3.4)).toBeCloseTo(3.4, 6);
    expect(raiseTopForWindows(3.4, 0.5, [{ kind: 'window', sill: 900, height: 1100 }], 3.4)).toBe(3.4);
  });
});

describe('中庭の壁の窓・庭に足した壁の足元（3D の形）', () => {
  const cases: [Kind, boolean, boolean][] = [];
  for (const kind of ['U', 'Umid', 'O'] as Kind[]) for (const court of [false, true]) for (const two of [false, true]) cases.push([kind, court, two]);

  it.each(cases)('%s 中庭の区画=%s 2 階建て=%s: 壁は地面から窓の上まで立ち、窓の所だけ抜ける', (kind, court, two) => {
    const { m, g } = courtModel(kind, { court, two });
    const { occ } = occluderOf(m);
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) / 1000;
    // 窓の横（端から 0.3 m）: 地面のすぐ上（0.2 m）から窓の上端の高さまで壁
    for (const h of [0.2, 0.45, 1.0, 1.7, 2.3, 2.6]) expect(hitsWall(occ, g, 0.3, h), `窓の横 h=${h}`).toBe(true);
    // 窓の下の腰壁は止め、窓の中（ガラス 2 枚の片方の中ほど）は抜ける
    expect(hitsWall(occ, g, L / 2 - 0.4, 1.0), '腰壁').toBe(true);
    expect(hitsWall(occ, g, L / 2 - 0.4, 2.0), '窓の中').toBe(false);
  });

  it('切り替え __NO_GARDEN_WALL_GROUND: 以前の動き（足元は床の高さから。中庭の区画に面した壁は手すり壁の高さで切れる）', () => {
    (globalThis as G).__NO_GARDEN_WALL_GROUND = true;
    const { m, g } = courtModel('Umid', { court: true });
    const { occ } = occluderOf(m);
    expect(hitsWall(occ, g, 0.3, 0.2), '足元').toBe(false);
    expect(hitsWall(occ, g, 0.3, 2.3), '窓の横').toBe(false);
  });

  it('素通しの窓（腰高のある開口）: 腰壁は残り、窓の所は全部抜ける。切り替え __NO_OPEN_SILL で以前の「床からの開口」', () => {
    const { m, g } = courtModel('Umid', { open: true });
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) / 1000;
    const a = occluderOf(m).occ;
    expect(hitsWall(a, g, L / 2, 1.0), '腰壁').toBe(true);
    expect(hitsWall(a, g, L / 2, 2.0), '窓の中').toBe(false);
    expect(hitsWall(a, g, L / 2 - 0.4, 2.0), '窓の中').toBe(false);
    (globalThis as G).__NO_OPEN_SILL = true;
    const b = occluderOf(courtModel('Umid', { open: true }).m).occ;
    expect(hitsWall(b, g, L / 2, 1.0), '以前は腰壁が無い').toBe(false);
  });
});

describe('屋根を外して室内の日なたを見る（影だけのメッシュ・日だまりの探し方）', () => {
  it('影だけのメッシュ: 影を落とすメッシュだけを同じ形・同じ位置で写す。ガラス（影を落とさない）は入れない。画面には描かない', () => {
    const root = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    wall.position.set(3, 1, 2);
    wall.castShadow = true;
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    glass.castShadow = false;
    const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    hidden.castShadow = true;
    hidden.visible = false;
    root.add(wall, glass, hidden);
    const proxy = buildShadowProxy([root]);
    expect(proxy.children.length).toBe(1);
    const p = proxy.children[0] as THREE.Mesh;
    expect(p.geometry).toBe(wall.geometry);
    expect(p.castShadow).toBe(true);
    expect(new THREE.Vector3().setFromMatrixPosition(p.matrixWorld).toArray()).toEqual([3, 1, 2]);
    const mat = p.material as THREE.Material;
    expect(mat.colorWrite).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.side).toBe(THREE.DoubleSide);
    // 計算の遮る物には入らない（二重に数えない）
    expect(p.userData.noShadow).toBe(true);
  });

  /** 8 m × 6 m の平屋。南（図面の下 = +z）の壁に掃き出し窓 2 m、北側に窓の無い部屋 */
  function house(): BuildingModel {
    const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
    const walls: Wall[] = O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
    walls.push({ id: 'p1', a: P(0, 2500), b: P(8000, 2500), thickness: 100, exterior: false });
    // w2 = (8000,6000)→(0,6000) の南の壁
    const openings: Opening[] = [{ id: 's1', wallId: 'w2', kind: 'window', t0: 3000, t1: 5000, sill: 0, height: 2000, windowStyle: 'hakidashi' }];
    const rooms: Room[] = [
      { id: 'n', name: '納戸', type: 'storage', polygon: [P(0, 0), P(8000, 0), P(8000, 2500), P(0, 2500)], labelPos: P(4000, 1200), area: 20 },
      { id: 'l', name: 'LDK', type: 'ldk', polygon: [P(0, 2500), P(8000, 2500), P(8000, 6000), P(0, 6000)], labelPos: P(4000, 4200), area: 28 },
    ];
    return { name: 't', floors: [{ level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings, walls }], northAngleDeg: 0, report };
  }

  it('日だまりへ: 窓のある部屋が選ばれ、日だまりは窓の内側（床全体が日なたにはならない）', () => {
    const m = house();
    const { occ } = occluderOf(m);
    // 屋根の代わりに、家の上をふさぐ板（屋根は別の作りなので、ここでは板で代える）
    const lid = new THREE.Mesh(new THREE.BoxGeometry(9, 0.1, 7));
    lid.position.set(4, 3.5, 3);
    lid.updateMatrixWorld(true);
    const { grp } = occluderOf(m);
    const full = buildOccluderFrom([grp, lid], (mesh) => !String(mesh.userData.matKey ?? '').startsWith('ext.glass'));
    void occ;
    // 南から、高さ 35° の日
    const sun = new THREE.Vector3(0, Math.sin((35 * Math.PI) / 180), Math.cos((35 * Math.PI) / 180));
    const patch = findSunPatch(m.floors, full, sun);
    expect(patch).not.toBeNull();
    expect(patch!.room.name).toBe('LDK');
    // 窓は x 3〜5 m。日だまりの中心はその幅の中、南の壁（z = 6 m）から 3 m 以内
    expect(patch!.center.x).toBeGreaterThan(3);
    expect(patch!.center.x).toBeLessThan(5);
    expect(patch!.center.z).toBeGreaterThan(3);
    expect(patch!.center.z).toBeLessThan(6);
    expect(patch!.area).toBeGreaterThan(1);
    expect(patch!.area).toBeLessThan(8); // 床全体（28 ㎡）が日なたにはならない
    // 日が北から（窓の無い側）なら、どの部屋にも落ちない
    expect(findSunPatch(m.floors, full, new THREE.Vector3(0, sun.y, -sun.z))).toBeNull();
    // 日没後は探さない
    expect(findSunPatch(m.floors, full, new THREE.Vector3(0, -0.1, 1).normalize())).toBeNull();
    expect(isShadedFrom(full, new THREE.Vector3(patch!.center.x, 0.55, patch!.center.z), sun)).toBe(false);
    // 階を指定すると、その階だけ探す
    expect(findSunPatch(m.floors, full, sun, 2)).toBeNull();
    expect(findSunPatch(m.floors, full, sun, 1)?.room.name).toBe('LDK');
  });
});

describe('ガラスの手の指定: 建物の大きな部分を占める部品の確かめ（bigPartShare）', () => {
  it('窓 1 枚のガラスは小さい割合、壁と窓がひとつになった本体は大きい割合（確かめの表示が出る境目をまたぐ）', () => {
    // 本体 = 10 × 3 × 8 m の箱（面の広さ 268 ㎡）、窓のガラス = 1.6 × 1.2 m の板（両面で約 4 ㎡）
    const body = new THREE.Mesh(new THREE.BoxGeometry(10, 3, 8));
    body.name = 'body';
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.2, 1, 1));
    pane.name = 'pane';
    pane.position.set(0, 1.5, 4.01);
    const root = new THREE.Group();
    root.add(body, pane);
    root.updateMatrixWorld(true);
    const parts = [body, pane];
    expect(bigPartShare(pane, parts)).toBeLessThan(BIG_PART_SHARE);
    expect(bigPartShare(body, parts)).toBeGreaterThan(0.9);
    // 置き方の拡大（mm → m など）は割合を変えない
    root.scale.setScalar(0.001);
    root.updateMatrixWorld(true);
    expect(bigPartShare(body, parts)).toBeGreaterThan(0.9);
    expect(bigPartShare(pane, [])).toBe(0);
  });
});
