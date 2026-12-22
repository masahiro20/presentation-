// 御社の建った家（ルームツアーの事例ライブラリ）に見た目を寄せる（2026-12-22。docs/HOMELANDICK_STYLE.md 9 章）
//  1. 外観: 玄関の戸は木、基礎は明るい帯、屋根の際は細い笠木（__NO_WOOD_ENTRANCE・__NO_BASE_BAND）
//  2. 内装の木を暖かい茶へ（__NO_WARM_OAK）、天井を壁と同じ調子に（__NO_CEILING_TONE）
//  3. キッチン: 銀の薄いフード・背面のタイルと棚板（__NO_KITCHEN_BACK）
//  4. 寝室: 白い壁と天井・頭板なしの低いベッド（__NO_WHITE_BEDROOM）
//  5. 洗面・トイレ: 造作の洗面・丸い鏡、奥の壁の色・棚板・小さな灯り（__NO_WET_LOOK）、縦位置のカット（__NO_WET_SHOTS・__NO_ENTRY_TALL）
//  6. 地面の塗り分け（__NO_GROUND_PAINT）、食卓のペンダントと昼のダウンライト（__NO_DAY_LAMPS）、テレビをやめて木のボードと額（__NO_TV_BOARD）
// どれも合成の間取りで確かめる（お客様の図面の座標は使わない）。決まりを切ると、元の形・色に戻ることも確かめる
import * as THREE from 'three';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildBuilding, PRIVATE_CEILING_KEY, PRIVATE_WALL_KEY } from '../src/scene/building';
import { ART_KEY, buildFurniture, furnitureItems, KITCHEN_TILE_KEY, setFurnitureVocab, setKitchenFinish, WET_ACCENT_KEY } from '../src/scene/furniture';
import { buildLandscape, DRIVEWAY_JOINT_KEY } from '../src/scene/landscape';
import { groundPaintSpecs, MAIN_LAMP_KEYS, MaterialRegistry, mirrorNoGlare } from '../src/scene/materials';
import { buildRoofs, FASCIA_LOW_KEY } from '../src/scene/roof';
import { rootedOverBasement } from '../src/scene/plantSpace';
import { rateFrame, type FrameStats } from '../src/scene/shotFrame';
import { interiorShots, PORTRAIT_ASPECT, portraitFov, shotSize, toiletWhole } from '../src/scene/shots';
import { wallToneBounce } from '../src/scene/viewer';
import { FINISH_CATEGORIES, interiorFor } from '../src/coordinate/catalog';
import { DEFAULT_DESIGN, exteriorById, interiorById } from '../src/styles/presets';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';
import type { MeshBuilder } from '../src/scene/meshBuilder';

const G = globalThis as Record<string, unknown>;
const FLAGS = ['__NO_WOOD_ENTRANCE', '__NO_BASE_BAND', '__NO_WARM_OAK', '__NO_CEILING_TONE', '__NO_KITCHEN_BACK', '__NO_WHITE_BEDROOM', '__NO_WET_LOOK', '__NO_WET_SHOTS', '__NO_ENTRY_TALL', '__NO_GROUND_PAINT', '__NO_DAY_LAMPS', '__NO_TV_BOARD', '__NO_SUNNY', '__NO_WASH_CLEAR', '__NO_HALL_WASH', '__NO_MIRROR_PROUD', '__NO_MIRROR_CALM', '__NO_COUNTER_LEG', '__NO_TILE_SPAN', '__NO_WIDE_SLIDE_SPLIT', '__NO_PLANT_OVER_BASEMENT', '__NO_TOILET_WHOLE', '__NO_PLANT_AT_DOOR', '__NO_SECOND_BEDROOM'];
afterEach(() => {
  for (const f of FLAGS) delete G[f];
});

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const wall = (id: string, a: Vec2, b: Vec2, extra: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 150, exterior: true, outsideSign: 1 as const, ...extra });
const inner = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 120, exterior: false });
const room = (id: string, type: Room['type'], polygon: Vec2[], extra: Partial<Room> = {}): Room => {
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const area = ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) / 1e6;
  return { id, name: type, type, polygon, labelPos: P((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2), area, ...extra };
};
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const shell = (w: number, d: number): Wall[] => [wall('n', P(0, 0), P(w, 0)), wall('e', P(w, 0), P(w, d)), wall('s', P(0, d), P(w, d), { outsideSign: -1 }), wall('w', P(0, d), P(0, 0))];

/**
 * 平屋: LDK（左）、右の上に主寝室、右の下に 洗面・トイレ・玄関 が並ぶ。玄関の戸は下の外壁、LDK の掃き出し窓も下の外壁
 */
const home = (planItems: FurnitureItem[] = [], extraOpenings: Opening[] = []): BuildingModel => {
  const W = 13000;
  const D = 6000;
  const f: Floor = {
    level: 1,
    elevation: 500,
    height: 2900,
    ceilingHeight: 2400,
    outline: [rect(0, 0, W, D)],
    rooms: [
      room('ldk', 'ldk', rect(0, 0, 7000, D), { name: 'LDK' }),
      room('bed', 'bedroom', rect(7000, 0, W, 3000), { name: '主寝室' }),
      room('wash', 'washroom', rect(7000, 3000, 9500, D), { name: '洗面' }),
      room('wc', 'toilet', rect(9500, 3000, 10500, D), { name: 'トイレ' }),
      room('ent', 'entrance', rect(10500, 3000, W, D), { name: '玄関' }),
    ],
    stairs: [],
    openings: [
      { id: 'w1', wallId: 's', kind: 'window', t0: 1500, t1: 5500, sill: 0, height: 2200 } as Opening,
      { id: 'e1', wallId: 's', kind: 'entrance', t0: 11300, t1: 12200, sill: 0, height: 2200 } as Opening,
      ...extraOpenings,
    ],
    walls: [...shell(W, D), inner('p1', P(7000, 0), P(7000, D)), inner('p2', P(7000, 3000), P(W, 3000)), inner('p3', P(9500, 3000), P(9500, D)), inner('p4', P(10500, 3000), P(10500, D))],
    planItems,
  };
  return { name: 't', floors: [f], northAngleDeg: 0, report };
};

/** 鍵の面の頂点のうち、範囲（x・z。m）の中のもの */
const vertsIn = (mb: MeshBuilder, key: string, x0: number, x1: number, z0: number, z1: number): THREE.Vector3[] => {
  const out: THREE.Vector3[] = [];
  for (const m of mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[]) {
    if (m.name !== key) continue;
    const pos = m.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (v.x >= x0 && v.x <= x1 && v.z >= z0 && v.z <= z1) out.push(v);
    }
  }
  return out;
};
const keysOf = (mb: MeshBuilder): Set<string> => new Set(mb.build(() => new THREE.MeshBasicMaterial()).children.map((c) => c.name));
const boxOf = (mb: MeshBuilder, key: string): THREE.Box3 | null => {
  const m = mb.build(() => new THREE.MeshBasicMaterial()).children.find((c) => c.name === key) as THREE.Mesh | undefined;
  return m ? m.geometry.boundingBox! : null;
};
const vocabOak = () => setFurnitureVocab(interiorById('hl-grey-oak'));

/** プリセットは読み込むときに切り替えを見るので、切り替えを入れてから読み直す */
async function presetsWith(flags: string[]) {
  for (const f of flags) G[f] = true;
  vi.resetModules();
  const m = await import('../src/styles/presets');
  for (const f of flags) delete G[f];
  vi.resetModules();
  return m;
}

describe('1・2 プリセット: 外観の木の戸・基礎の帯・細い笠木、内装の暖かい木・個室の白・ペンダント', () => {
  it('御社の外観: 玄関の戸は木、基礎は外壁より明るい帯、屋根の際は見付け 50 の笠木で、出はほぼ無い', () => {
    for (const id of ['hl-jolypat-grey', 'hl-jolypat-greige', 'hl-galva-black', 'hl-grey-box', 'hl-dark-tile']) {
      const e = exteriorById(id);
      expect(e.entranceDoor.pattern, id).toBe('wood');
      expect(e.roof.fasciaBand, id).toBe(50);
      expect(e.foundation.color, id).toBe('#a9aaa8');
    }
    const box = exteriorById('hl-jolypat-grey');
    expect(box.roof.eaves).toBeLessThanOrEqual(10);
    expect(box.roof.verge).toBeLessThanOrEqual(10);
  });

  it('切ると、黒い戸・濃い基礎・太い鼻隠しに戻る', async () => {
    const m = await presetsWith(['__NO_WOOD_ENTRANCE', '__NO_BASE_BAND']);
    const e = m.exteriorById('hl-jolypat-grey');
    expect(e.entranceDoor.pattern).not.toBe('wood');
    expect(e.roof.fasciaBand).toBeUndefined();
    expect(e.foundation.color).not.toBe('#a9aaa8');
    expect(e.roof.eaves).toBe(100);
  });

  it('グレーの塗り壁 × オーク: 床と家具の木は暖かい茶、個室の壁と天井は生成りの白、食卓の上は白い PH 型', () => {
    const i = interiorById('hl-grey-oak');
    expect(i.floor.color).toBe('#ad8a5e');
    // 既定の床の商品（オークの挽板）と「同じ見た目」の範囲に収める（素材ボード・説明文が、商品名のまま書ける）
    const ch = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    expect(Math.max(...ch(i.floor.color).map((v, k) => Math.abs(v - ch('#c9a97c')[k])))).toBeLessThanOrEqual(32);
    expect(i.furniture.wood.color).toBe('#b08a5a');
    expect(i.privateWall?.color).toBe('#e8e2d6');
    expect(i.privateCeiling?.color).toBe('#e8e2d6');
    expect(i.vocab?.pendant).toBe('ph5');
    // 既定の家も同じ。コーディネートの「ダイニングの照明」の既定も、テイストの語彙のとおり
    expect(interiorFor(DEFAULT_DESIGN).vocab?.pendant).toBe('ph5');
    expect(FINISH_CATEGORIES.find((c) => c.id === 'pendant')!.defaultFor!(DEFAULT_DESIGN)).toBe('pend.ph5');
    expect(FINISH_CATEGORIES.find((c) => c.id === 'pendant')!.defaultFor!({ ...DEFAULT_DESIGN, interiorId: 'hl-standard' })).toBe('pend.paper');
    // 陰影のテイストは、器具を見せないまま
    expect(FINISH_CATEGORIES.find((c) => c.id === 'pendant')!.defaultFor!({ ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone' })).toBe('pend.none');
  });

  it('切ると、元の木の色・個室も LDK と同じ壁・ペンダントなしに戻る', async () => {
    const m = await presetsWith(['__NO_WARM_OAK', '__NO_WHITE_BEDROOM', '__NO_DAY_LAMPS']);
    const i = m.interiorById('hl-grey-oak');
    expect(i.floor.color).toBe('#b4956e');
    expect(i.privateWall).toBeUndefined();
    expect(i.vocab?.pendant).toBe('none');
  });

  it('内壁・天井をコーディネートで選んだら、個室も家じゅうその色', () => {
    expect(interiorFor(DEFAULT_DESIGN).privateWall?.color).toBe('#e8e2d6');
    const picked = interiorFor({ ...DEFAULT_DESIGN, finishes: { wall: 'wall.cloth.greige' } });
    expect(picked.privateWall).toBeUndefined();
    expect(picked.privateCeiling).toBeUndefined();
    expect(interiorFor({ ...DEFAULT_DESIGN, finishes: { ceiling: 'ceil.white' } }).privateCeiling).toBeUndefined();
  });

  it('天井への照り返し: グレー〜濃い壁の内装は弱く、白い壁の内装は今までどおり', () => {
    expect(wallToneBounce(interiorById('hl-grey-oak').wall.color, 0.28, 0.16)).toBeCloseTo(0.16, 5);
    expect(wallToneBounce('#efede8', 0.28, 0.16)).toBeCloseTo(0.28, 5);
    const mid = wallToneBounce('#cfc8bd', 0.28, 0.16);
    expect(mid).toBeGreaterThan(0.16);
    expect(mid).toBeLessThanOrEqual(0.28);
  });
});

describe('6 外観の昼の光: 晴れの日に寄せる（__NO_SUNNY）', () => {
  const lookWith = async (flag: boolean) => {
    if (flag) G.__NO_SUNNY = true;
    vi.resetModules();
    const m = await import('../src/scene/viewer');
    delete G.__NO_SUNNY;
    vi.resetModules();
    return m.DEFAULT_LOOK;
  };
  it('日差しは空の拡散光より弱くしない範囲で戻す。日陰が沈まないよう、拡散光は 1.5 以上を残す', async () => {
    const l = await lookWith(false);
    expect(l.extSun).toBeGreaterThan(1);
    expect(l.extSun).toBeLessThanOrEqual(1.15);
    expect(l.extHemi).toBeGreaterThanOrEqual(1.5);
    expect(l.extHemi).toBeLessThan(2.2);
  });
  it('切ると、薄曇りの配分に戻る', async () => {
    const l = await lookWith(true);
    expect(l.extSun).toBe(0.85);
    expect(l.extHemi).toBe(2.2);
    expect(l.skyWash).toBe(0.4);
  });
});

describe('1 屋根の際: 細い笠木の下は外壁の色', () => {
  it('笠木の見付けが決まっている屋根は、小口の下の部分を別の鍵（外壁の色）で張り、外壁の天端より下まで垂らす', () => {
    const style = exteriorById('hl-jolypat-grey');
    const { mb } = buildRoofs(home(), style);
    const low = boxOf(mb, FASCIA_LOW_KEY);
    const band = boxOf(mb, 'ext.fascia');
    expect(low).not.toBeNull();
    expect(band).not.toBeNull();
    // 下の部分は、屋根の上端より 50（笠木の見付け）下から、屋根の厚みより下（外壁の天端より 40 下）まで
    expect(band!.max.y - low!.max.y).toBeCloseTo(0.05, 2);
    expect(low!.max.y - low!.min.y).toBeGreaterThan(0.1);
  });

  it('見付けの指定が無い屋根は、今までどおり小口を 1 枚で張る', () => {
    const style = exteriorById('hl-jolypat-grey');
    const { mb } = buildRoofs(home(), { ...style, roof: { ...style.roof, fasciaBand: undefined } });
    expect(boxOf(mb, FASCIA_LOW_KEY)).toBeNull();
    expect(boxOf(mb, 'ext.fascia')).not.toBeNull();
  });
});

describe('3 キッチン: 銀の薄いフード・背面のタイルと棚板', () => {
  const kitchenItem: FurnitureItem = { id: 'k', kind: 'kitchen', x: 3500, y: 0, rot: 0, roomId: 'ldk', len: 3.6, kitchenType: 'peninsula' };
  afterAll(() => setKitchenFinish({ dark: false }));

  it('濃いグレーの面材でもフードは銀。背面の壁にタイルの面（カウンターの天端から 600）と木の棚板 1 枚', () => {
    vocabOak();
    setKitchenFinish({ dark: true, black: false });
    const r = buildFurniture(home([kitchenItem]));
    const keys = keysOf(r.mb);
    expect(keys.has('f.hoodSilver')).toBe(true);
    expect(keys.has('f.hoodDark')).toBe(false);
    const tile = vertsIn(r.mb, KITCHEN_TILE_KEY, 0, 7, 0, 6);
    expect(tile.length).toBeGreaterThan(0);
    expect(Math.min(...tile.map((v) => v.y))).toBeCloseTo(0.5 + 0.85, 2);
    expect(Math.max(...tile.map((v) => v.y))).toBeCloseTo(0.5 + 1.45, 2);
  });

  it('真っ黒な面材のときだけフードも黒', () => {
    vocabOak();
    setKitchenFinish({ dark: true, black: true });
    expect(keysOf(buildFurniture(home([kitchenItem])).mb).has('f.hoodDark')).toBe(true);
  });

  it('背面の壁に窓があるキッチンには、タイルを張らない（窓をふさがない）', () => {
    vocabOak();
    setKitchenFinish({ dark: true });
    const win = { id: 'kw', wallId: 'n', kind: 'window', t0: 2500, t1: 4500, sill: 1000, height: 500 } as Opening;
    expect(vertsIn(buildFurniture(home([kitchenItem], [win])).mb, KITCHEN_TILE_KEY, 0, 7, 0, 6).length).toBe(0);
  });

  it('切ると、タイルは無く、濃い面材のフードは黒い箱に戻る', () => {
    G.__NO_KITCHEN_BACK = true;
    vocabOak();
    setKitchenFinish({ dark: true, black: false });
    const mb = buildFurniture(home([kitchenItem])).mb;
    expect(vertsIn(mb, KITCHEN_TILE_KEY, 0, 7, 0, 6).length).toBe(0);
    expect(keysOf(mb).has('f.hoodDark')).toBe(true);
  });
});

describe('4 寝室: 白い壁と天井・頭板なしの低いベッド', () => {
  it('個室の壁と天井は別の鍵。LDK は今までの鍵', () => {
    const { mb } = buildBuilding(home(), { exterior: exteriorById('hl-jolypat-grey') });
    const keys = keysOf(mb);
    expect(keys.has(PRIVATE_WALL_KEY)).toBe(true);
    expect(keys.has(PRIVATE_CEILING_KEY)).toBe(true);
    expect(keys.has('int.wall')).toBe(true);
    // 個室の壁の面は、寝室の範囲（x 7〜13m・z 0〜3m）の中だけ
    const b = boxOf(mb, PRIVATE_WALL_KEY)!;
    expect(b.min.x).toBeGreaterThan(6.9);
    expect(b.max.z).toBeLessThan(3.1);
  });

  it('ベッドは木の頭板が無く、寝具の上端は床から 0.6m より低い', () => {
    vocabOak();
    const r = buildFurniture(home());
    // 寝室（x 7〜13m・z 0〜3m）の木で、床から 0.8m より高い所（頭板の上端は 0.9m）は無い
    expect(vertsIn(r.mb, 'f.wood', 7, 13, 0, 3).filter((v) => v.y - 0.5 > 0.8).length).toBe(0);
    const bedding = vertsIn(r.mb, 'f.bedding', 7, 13, 0, 3);
    expect(bedding.length).toBeGreaterThan(0);
    // マットレス（寝具の白のいちばん低い所）は、床から 0.25m（以前は 0.28m の木の枠の上）
    expect(Math.min(...bedding.map((v) => v.y - 0.5))).toBeCloseTo(0.25, 2);
  });

  it('切ると、木の頭板のベッドに戻る', () => {
    G.__NO_WHITE_BEDROOM = true;
    vocabOak();
    expect(vertsIn(buildFurniture(home()).mb, 'f.wood', 7, 13, 0, 3).some((v) => v.y - 0.5 > 0.8)).toBe(true);
  });
});

describe('4 寝室のカット: 低いベッドにしても、撮れていた寝室が撮れなくならない', () => {
  // 窓とベッドの写る小さな寝室（頭板が無い分、壁が 56% まで広く写る）
  const st: FrameStats = { win: 0.03, wall: 0.56, graze: 0, nearWall: 0, sideWall: 0, floor: 0.07, ceil: 0.21, furn: 0.13, fit: 0, seat: 0, bed: 0.13, wood: 0, tv: 0, green: 0, stairs: 0, stairsNear: 0, open: 0, door: 0, beyond: 0, glass: 0, accent: 0, fore: 0.08, furnDist: 2.34, furnW: 0.1, cut: 0.33, foreAll: 0, block: 0, sanitary: 0, mid: 0.42, crop: 0.07, depth: 3.75, left: 2.9, right: 3.35 };

  it('ベッドがしっかり写っていれば、頭板の分（5%）だけ壁を許す。壁ばかりの絵は今までどおり出さない', () => {
    expect(rateFrame(st, 'bedroom').ok).toBe(true);
    expect(rateFrame({ ...st, wall: 0.64 }, 'bedroom').why).toBe('何も無い壁が大半');
    // ベッドがほとんど写らない絵・寝室でない部屋には効かない
    expect(rateFrame({ ...st, bed: 0.04, seat: 0.02 }, 'bedroom').why).toBe('何も無い壁が大半');
    expect(rateFrame(st, 'room').why).toBe('何も無い壁が大半');
  });

  it('切ると、元のしきい値', () => {
    G.__NO_WHITE_BEDROOM = true;
    expect(rateFrame(st, 'bedroom').why).toBe('何も無い壁が大半');
  });
});

describe('5 洗面・トイレ: 造作の洗面とタイル、トイレの奥の壁の色、縦位置のカット', () => {
  it('トイレの奥の壁は、入隅から入隅まで色の面（幅 = 部屋の内法）。洗面にはタイルの面', () => {
    vocabOak();
    const r = buildFurniture(home());
    const acc = boxOf(r.mb, WET_ACCENT_KEY)!;
    expect(acc).not.toBeNull();
    // トイレは x 9.5〜10.5m（壁の厚み 120 の内側）
    const w = Math.max(acc.max.x - acc.min.x, acc.max.z - acc.min.z);
    expect(w).toBeGreaterThan(0.8);
    expect(w).toBeLessThan(0.9);
    expect(acc.min.x).toBeGreaterThan(9.5);
    expect(acc.max.x).toBeLessThan(10.5);
    expect(vertsIn(r.mb, KITCHEN_TILE_KEY, 7, 9.5, 3, 6).length).toBeGreaterThan(0);
  });

  it('切ると、色の面もタイルも無い', () => {
    G.__NO_WET_LOOK = true;
    vocabOak();
    const mb = buildFurniture(home()).mb;
    expect(keysOf(mb).has(WET_ACCENT_KEY)).toBe(false);
    expect(vertsIn(mb, KITCHEN_TILE_KEY, 7, 13, 3, 6).length).toBe(0);
  });

  const shotsOf = () => {
    vocabOak();
    const m = home();
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    return interiorShots(m, meta, buildFurniture(m).occupancy, 16 / 9);
  };

  it('洗面・トイレ・玄関（土間）の縦位置のカットが 1 枚ずつ。器具の正面に、部屋の中で下がって立つ', () => {
    const tall = shotsOf().filter((s) => s.portrait);
    expect(tall.map((s) => s.id).sort()).toEqual(['int-entry-tall', 'int-toilet-wc', 'int-wash-wash']);
    for (const s of tall) {
      expect(s.kind).toBe('interior');
      expect(s.view.fov).toBeGreaterThan(70);
      expect(s.view.fov).toBeLessThan(82);
    }
    // トイレのカットはトイレの中から、洗面は洗面の中から
    const at = (id: string) => tall.find((s) => s.id === id)!.view.pos;
    expect(at('int-toilet-wc').x).toBeGreaterThan(9.5);
    expect(at('int-toilet-wc').x).toBeLessThan(10.5);
    expect(at('int-wash-wash').x).toBeGreaterThan(7);
    expect(at('int-wash-wash').x).toBeLessThan(9.5);
    // 玄関のカットは、戸の正面（x 11.75m 付近）で、戸から 1.8m 以上下がる
    const e = tall.find((s) => s.id === 'int-entry-tall')!;
    expect(6 - e.view.pos.z).toBeGreaterThanOrEqual(1.8);
    expect(e.view.target.z).toBeGreaterThan(e.view.pos.z);
  });

  it('洗面のカウンターに洗濯機が重なって読めた部屋は、洗面のカットを出さない（カウンターが隠れる）', () => {
    vocabOak();
    const ws = [...furnitureItems(home()).values()].flat().find((x) => x.kind === 'washstand')!;
    const all = [...furnitureItems(home()).values()].flat();
    const m = home([...all, { ...ws, id: 'wm', kind: 'washer', x: ws.x + 300 }]);
    const its = [...furnitureItems(m).values()].flat();
    expect(its.some((x) => x.kind === 'washer' && Math.hypot(x.x - ws.x, x.y - ws.y) < 700)).toBe(true);
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    const ids = interiorShots(m, meta, buildFurniture(m).occupancy, 16 / 9).map((s) => s.id);
    expect(ids).not.toContain('int-wash-wash');
    expect(ids).toContain('int-toilet-wc');
  });

  it('切ると、縦位置のカットは出ない', () => {
    G.__NO_WET_SHOTS = true;
    G.__NO_ENTRY_TALL = true;
    expect(shotsOf().some((s) => s.portrait)).toBe(false);
  });

  it('縦位置のカットは 3:4 で書き出す。横長の画面に出すときは、横の画角を保って縦を狭める', () => {
    expect(shotSize({ portrait: true }, 1920, 1080)).toEqual({ width: 810, height: 1080 });
    expect(shotSize({}, 1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(shotSize({ portrait: true }, 810, 1080)).toEqual({ width: 810, height: 1080 });
    expect(portraitFov(77, PORTRAIT_ASPECT)).toBe(77);
    const wide = portraitFov(77, 16 / 9);
    expect(wide).toBeLessThan(45);
    // 横の画角は同じ
    const h = (fov: number, aspect: number) => Math.atan(Math.tan((fov * Math.PI) / 360) * aspect);
    expect(h(wide, 16 / 9)).toBeCloseTo(h(77, PORTRAIT_ASPECT), 5);
  });
});

describe('6 テレビをやめて、浮かせた木のボードと額', () => {
  const tv: FurnitureItem = { id: 'tv', kind: 'tv', x: 0, y: 3000, rot: -90, roomId: 'ldk', w: 1.8 };
  it('テレビの画面は無く、額がある', () => {
    vocabOak();
    const mb = buildFurniture(home([tv])).mb;
    // 画面の板（床から 1m 前後の高さの 'f.screen'。キッチンの加熱機器の面は天板の高さ）は無い
    expect(vertsIn(mb, 'f.screen', 0, 7, 0, 6).filter((v) => v.y - 0.5 > 1.0).length).toBe(0);
    expect(keysOf(mb).has(ART_KEY)).toBe(true);
  });
  it('切ると、壁掛けのテレビに戻る', () => {
    G.__NO_TV_BOARD = true;
    vocabOak();
    const mb = buildFurniture(home([tv])).mb;
    expect(vertsIn(mb, 'f.screen', 0, 7, 0, 6).some((v) => v.y - 0.5 > 1.0)).toBe(true);
    expect(keysOf(mb).has(ART_KEY)).toBe(false);
  });
});

describe('6 地面の塗り分け・昼の器具（材料）', () => {
  const g = globalThis as { OffscreenCanvas?: unknown };
  const keep = g.OffscreenCanvas;
  const fakeCtx = () =>
    new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => {
        if (k in t) return t[k];
        if (k === 'getImageData' || k === 'createImageData') return (a: number, b: number, w?: number, h?: number) => ({ data: new Uint8ClampedArray((w ?? a) * (h ?? b) * 4), width: w ?? a, height: h ?? b });
        if (/^create.*Gradient$/.test(k)) return () => ({ addColorStop() {} });
        if (k === 'measureText') return () => ({ width: 10 });
        return () => undefined;
      },
      set: (t, k: string, v) => ((t[k] = v), true),
    });
  beforeAll(() => {
    g.OffscreenCanvas = class {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return fakeCtx();
      }
    };
  });
  afterAll(() => {
    g.OffscreenCanvas = keep;
  });
  const reg = (opts: ConstructorParameters<typeof MaterialRegistry>[2] = {}) => new MaterialRegistry(exteriorById('hl-jolypat-grey'), interiorById('hl-grey-oak'), opts);
  const lum = (hex: string) => {
    const c = new THREE.Color(hex);
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  };

  it('駐車場の土間コンは、砂利の地面よりはっきり明るい（色だけを変える。模様の種類はテイストのまま）', () => {
    const L = exteriorById('hl-jolypat-grey').landscape;
    const p = groundPaintSpecs(L)!;
    expect(lum(p.driveway!.color)).toBeGreaterThan(lum(p.ground!.color) * 2);
    expect(p.ground!.pattern).toBe(L.ground.pattern);
    // 芝の地面・石の駐車場は、テイストの色のまま
    const q = groundPaintSpecs({ ...L, ground: { pattern: 'grass', color: '#7a8a5a' }, driveway: { pattern: 'stone', color: '#8f8c86' } })!;
    expect(q.ground).toBeNull();
    expect(q.driveway).toBeNull();
    expect(reg().get('l.drivewayJoint')).toBeTruthy();
  });

  it('切ると、塗り分けない', () => {
    G.__NO_GROUND_PAINT = true;
    expect(groundPaintSpecs(exteriorById('hl-jolypat-grey').landscape)).toBeNull();
  });

  it('昼も LDK のダウンライトの器具は見せる。壁に落ちる光の形は夕景・夜だけ', () => {
    const day = reg();
    expect(day.get('f.downlight:main').visible).toBe(true);
    expect(day.get('f.downlightRing:main').visible).toBe(true);
    expect(day.get('f.coveGlowScallop:main').visible).toBe(false);
    expect(reg({ night: true }).get('f.coveGlowScallop:main').visible).toBe(true);
    // 白模型では、器具を見せない
    expect(reg({ clay: true }).get('f.downlight:main').visible).toBe(false);
    // 陰影のテイストは、昼の天井を 1 枚の面のまま（器具を見せない）
    expect(new MaterialRegistry(exteriorById('hl-jolypat-grey'), interiorById('hl-dark-stone'), {}).get('f.downlight:main').visible).toBe(false);
  });

  it('切ると、昼の LDK の器具は全部隠れる', () => {
    G.__NO_DAY_LAMPS = true;
    const day = reg();
    for (const k of MAIN_LAMP_KEYS) expect(day.get(k).visible).toBe(false);
  });
});

describe('6 駐車場の目地', () => {
  const meta = () =>
    ({
      bbox: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 6.5, 8)),
      rooms: [],
      entrance: { pos: new THREE.Vector3(5, 0, 8), outward: new THREE.Vector3(0, 0, 1), width: 0.9, level: 1, openingId: 'e' },
      wallTop: [2.9],
      doorLeaves: [],
      doors: [],
      outlines: [],
      topY: 6.5,
      sashes: [],
      downlights: [],
    }) as unknown as Parameters<typeof buildLandscape>[0];
  const site = { roads: [{ side: 'bottom', source: 'manual', widthMm: 4000 }], bounds: {} };
  const jointTris = () => {
    const land = buildLandscape(meta(), exteriorById('hl-jolypat-grey'), site as never);
    const m = land.parts.base.build(() => new THREE.MeshBasicMaterial()).children.find((c) => c.name === DRIVEWAY_JOINT_KEY) as THREE.Mesh | undefined;
    return m ? m.geometry.getAttribute('position').count / 3 : 0;
  };

  it('駐車場の土間コンに、細い目地の面が数枚だけ入る（三角形 12 枚まで）', () => {
    const n = jointTris();
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(12);
  });

  it('切ると、目地は無い', () => {
    G.__NO_GROUND_PAINT = true;
    expect(jointTris()).toBe(0);
  });
});

describe('7 内観の残り: 洗面の選び・鏡・カウンターの支え・タイルの幅・広い引き違い・地下の上の植栽', () => {
  const shotIds = (m: BuildingModel) => {
    vocabOak();
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    return interiorShots(m, meta, buildFurniture(m).occupancy, 16 / 9).filter((s) => s.portrait);
  };
  const auto = () => {
    vocabOak();
    return [...furnitureItems(home()).values()].flat();
  };

  it('洗面のすぐ脇に便器がある部屋の洗面は撮らない。切ると撮る', () => {
    const its = auto();
    const ws = its.find((x) => x.kind === 'washstand')!;
    const m = () => home([...its, { ...ws, id: 'wc2', kind: 'toilet', x: ws.x + 1000 }]);
    expect(shotIds(m()).map((s) => s.id)).not.toContain('int-wash-wash');
    G.__NO_WASH_CLEAR = true;
    expect(shotIds(m()).map((s) => s.id)).toContain('int-wash-wash');
  });

  it('洗面室が無く、ホールに造作の洗面がある家は、ホールの洗面を撮る。切ると撮らない', () => {
    const m = () => {
      const h = home(auto());
      const r = h.floors[0].rooms.find((x) => x.id === 'wash')!;
      r.type = 'hall';
      r.name = 'ホール';
      return h;
    };
    const s = shotIds(m()).find((x) => x.id === 'int-wash-wash');
    expect(s?.title).toContain('ホールの洗面');
    // 絵に無いタイルの話はしない
    expect(s?.caption).not.toContain('タイル');
    G.__NO_HALL_WASH = true;
    expect(shotIds(m()).some((x) => x.id === 'int-wash-wash')).toBe(false);
  });

  it('四角い鏡は壁の仕上げより手前に出る（壁に埋もれない）。切ると壁の芯の近くに戻る', () => {
    const its = auto();
    const ws = its.find((x) => x.kind === 'washstand')!;
    const depth = () => {
      vocabOak();
      const vs = vertsIn(buildFurniture(home([...its.filter((x) => x !== ws), { ...ws, washStyle: 'unit' }])).mb, 'f.mirror', 7, 9.5, 3, 6);
      expect(vs.length).toBeGreaterThan(0);
      const r = (ws.rot * Math.PI) / 180;
      return Math.max(...vs.map((v) => -(v.x - ws.x / 1000) * Math.sin(r) + (v.z - ws.y / 1000) * Math.cos(r)));
    };
    expect(depth()).toBeGreaterThan(0.04);
    G.__NO_MIRROR_PROUD = true;
    expect(depth()).toBeLessThan(0.02);
  });

  it('鏡には、照明の点の光を映さない。切ると素のまま', () => {
    const src = '#include <lights_fragment_end>';
    const compiled = () => {
      const m = mirrorNoGlare(new THREE.MeshStandardMaterial());
      const sh = { fragmentShader: src };
      m.onBeforeCompile(sh as never, null as never);
      return sh.fragmentShader;
    };
    expect(compiled()).toContain('directSpecular = vec3( 0.0 )');
    expect(THREE.ShaderLib.standard.fragmentShader).toContain(src);
    G.__NO_MIRROR_CALM = true;
    expect(compiled()).toBe(src);
  });

  it('席のあるカウンターは、壁に付いていない端に床までの側板。両端が壁なら付けない。切ると付けない', () => {
    // 寝室（x 7〜13m）の北の壁: 左の端は間仕切り（x = 7m）、右の端は部屋の途中
    const counter = (x: number, w: number): FurnitureItem => ({ id: 'c', kind: 'builtin', variant: 'counter', x, y: 75, rot: 0, roomId: 'bed', w, d: 0.5, seats: 1 });
    const legs = (it: FurnitureItem, x0: number, x1: number) => {
      vocabOak();
      return vertsIn(buildFurniture(home([it])).mb, 'f.wood', x0, x1, 0, 0.6).filter((v) => v.y - 0.5 < 0.02).length;
    };
    const a = counter(8060, 2);
    expect(legs(a, 9.0, 9.1)).toBeGreaterThan(0);
    expect(legs(a, 7.0, 7.12)).toBe(0);
    expect(legs(counter(9992, 5.86), 12.8, 13)).toBe(0);
    G.__NO_COUNTER_LEG = true;
    expect(legs(a, 9.0, 9.1)).toBe(0);
  });

  it('キッチンの背面のタイルは、近い入隅まで張る（収納の幅で切れない）。切ると収納の幅', () => {
    setKitchenFinish({ dark: true, black: false });
    const width = () => {
      vocabOak();
      const xs = vertsIn(buildFurniture(home([{ id: 'k', kind: 'kitchen', x: 1950, y: 0, rot: 0, roomId: 'ldk', len: 3.6, kitchenType: 'peninsula' }])).mb, KITCHEN_TILE_KEY, 0, 7, 0, 6).map((v) => v.x);
      return [Math.min(...xs), Math.max(...xs)];
    };
    const on = width();
    G.__NO_TILE_SPAN = true;
    const cut = width();
    setKitchenFinish({ dark: false });
    expect(on[0]).toBeCloseTo(0.075, 2);
    expect(on[1] - on[0]).toBeGreaterThan(cut[1] - cut[0] + 0.3);
  });

  it('幅 1.2m 以上の引戸は 2〜4 枚の引き違いに割れて見える（1 枚おきに面がずれる）。狭い戸は 1 枚。切ると 1 枚', () => {
    const faces = (w: number) => {
      const m = home([], [{ id: 'sd', wallId: 'p1', kind: 'sliding', t0: 1500, t1: 1500 + w, sill: 0, height: 2200 } as Opening]);
      const d = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).meta.doors.find((x) => x.id === 'sd')!;
      const vs = vertsIn(d.mb, 'int.door', -9, 9, -9, 9);
      return { planes: new Set(vs.map((v) => v.z.toFixed(3))).size / 2, span: Math.max(...vs.map((v) => v.x)) - Math.min(...vs.map((v) => v.x)) };
    };
    expect(faces(900).planes).toBe(1);
    expect(faces(2600).planes).toBe(2);
    // 全体の幅（開口をふさぐ幅）は変えない
    expect(faces(2600).span).toBeCloseTo(2.59, 2);
    G.__NO_WIDE_SLIDE_SPLIT = true;
    expect(faces(2600).planes).toBe(1);
    expect(faces(2600).span).toBeCloseTo(2.59, 2);
  });

  it('地下の階の真上に根もとが来る植栽は、3D に描かない。地上だけの家・躯体の外は描く', () => {
    const sq = [new THREE.Vector2(0, 0), new THREE.Vector2(5, 0), new THREE.Vector2(5, 5), new THREE.Vector2(0, 5)];
    const meta = { outlines: [{ level: 0, y: -2.2, polys: [sq] }, { level: 1, y: 0.7, polys: [] }] } as never;
    expect(rootedOverBasement({ x: 2, z: 2 }, meta)).toBe(true);
    expect(rootedOverBasement({ x: 7, z: 2 }, meta)).toBe(false);
    expect(rootedOverBasement({ x: 2, z: 2 }, { outlines: [{ level: 1, y: 0.5, polys: [sq] }] } as never)).toBe(false);
    G.__NO_PLANT_OVER_BASEMENT = true;
    expect(rootedOverBasement({ x: 2, z: 2 }, meta)).toBe(false);
  });
});

describe('8 内観の残り: トイレの引き・玄関戸の前の鉢・もう一室の寝室', () => {
  it('便器の手前が下の縁で切れるトイレ（奥行き 1.7m ほど）の絵は出さない。切ると出す', () => {
    expect(toiletWhole(1.2, 1.3, 0.85, 77)).toBe(false);
    expect(toiletWhole(1.8, 1.3, 0.85, 77)).toBe(true);
    const m = home();
    // トイレの奥行きを 1.7m に縮める
    m.floors[0].rooms.find((r) => r.id === 'wc')!.polygon = rect(9500, 4300, 10500, 6000);
    m.floors[0].walls.push(inner('p5', P(9500, 4300), P(10500, 4300)));
    const ids = () => {
      vocabOak();
      const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
      return interiorShots(m, meta, buildFurniture(m).occupancy, 16 / 9).map((s) => s.id);
    };
    expect(ids()).not.toContain('int-toilet-wc');
    G.__NO_TOILET_WHOLE = true;
    expect(ids()).toContain('int-toilet-wc');
  });

  it('玄関戸の通り道に立つ鉢植えは置かない。戸の脇・土間の奥の鉢は置く。切ると置く', () => {
    const at = (x: number, y: number) => {
      vocabOak();
      const mb = buildFurniture(home([{ id: 'pl', kind: 'plant', x, y, rot: 0, roomId: 'ent', w: 0.9 }])).mb;
      return [...keysOf(mb)].some((k) => /plant|leaf/i.test(k) && vertsIn(mb, k, x / 1000 - 0.5, x / 1000 + 0.5, y / 1000 - 0.5, y / 1000 + 0.5).length > 0);
    };
    expect(at(11750, 5600)).toBe(false);
    expect(at(11000, 4000)).toBe(true);
    G.__NO_PLANT_AT_DOOR = true;
    expect(at(11750, 5600)).toBe(true);
  });
});
