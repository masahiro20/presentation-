// 御社のテイストの手早い反映（2026-12-15。docs/HOMELANDICK_STYLE.md 8 章）
//  1. ラグを既定で敷かない
//  2. 小物は 1 室 0〜3 点・キッチンの天板の上は 0 点・大きい鉢は 1 邸に 1 つ
//  3. 昼の LDK の天井に器具を描かない（LDK の器具は別の鍵にして、昼・朝は材料の側で見せない）
//  4. 写真仕上げの説明文で、色・巾木・器具・小物を 1 つずつ固定する
//  5. アクセントの壁は 1 室 1 面
//  6. 四角い食卓はキッチンのカウンターにつなぐ（丸は離す。通路が取れなければ今までどおり離す）
//  7. タイル・モルタルの床のテイストでは、テラスの床を LDK の床と同じ素材に
//  8. 庇の裏・ポーチの天井は木の板
// どれも合成の間取りで確かめる（お客様の図面の座標は使わない）
import * as THREE from 'three';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { accentFacesOf, accentRoomIdsOf, buildBuilding, CANOPY_SOFFIT_KEY, PORCH_SOFFIT_KEY, splitAtAccentRoom } from '../src/scene/building';
import { accentHintsOf, buildFurniture, counterOf, PROP_MAX, setFurnitureVocab, setModelsAvailable } from '../src/scene/furniture';
import { deepEavesWood, hardFloor, MAIN_LAMP_KEYS, MaterialRegistry, outdoorCeilingBoard, soffitBoardSpec } from '../src/scene/materials';
import { baseboardLook, colorWords, cupboardLook, exteriorLock, interiorLock, materialWords, sameLook } from '../src/app/cutWords';
import { accentRoomsFor, cutPrompt } from '../src/app/cuts';
import { boardEntries, tasteLookFor } from '../src/app/materialBoard';
import { state } from '../src/app/state';
import { DEFAULT_DESIGN } from '../src/styles/presets';
import type { Shot } from '../src/scene/shots';
import { exteriorById, interiorById } from '../src/styles/presets';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const wall = (id: string, a: Vec2, b: Vec2, extra: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 150, exterior: true, outsideSign: 1 as const, ...extra });
const inner = (id: string, a: Vec2, b: Vec2, extra: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 120, exterior: false, ...extra });
const room = (id: string, type: Room['type'], polygon: Vec2[], extra: Partial<Room> = {}): Room => {
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  return { id, name: type, type, polygon, labelPos: P((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2), area: 20, ...extra };
};
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const style = exteriorById('hl-jolypat-grey');

/** 外周の壁 4 枚（外向きの印つき） */
const shell = (w: number, d: number): Wall[] => [wall('n', P(0, 0), P(w, 0)), wall('e', P(w, 0), P(w, d)), wall('s', P(0, d), P(w, d), { outsideSign: -1 }), wall('w', P(0, d), P(0, 0))];
const floor1 = (w: number, d: number, rooms: Room[], extra: Partial<Floor> = {}): Floor => ({ level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [rect(0, 0, w, d)], rooms, stairs: [], openings: [], walls: shell(w, d), ...extra });
const house = (f: Floor): BuildingModel => ({ name: 't', floors: [f], northAngleDeg: 0, report });

/** 素材の鍵ごとの頂点 */
function vertsOf(m: BuildingModel, opts: Partial<Parameters<typeof buildBuilding>[1]> = {}): Record<string, THREE.Vector3[]> {
  const { mb } = buildBuilding(m, { exterior: style, ...opts });
  const g = mb.build(() => new THREE.MeshBasicMaterial());
  const pts: Record<string, THREE.Vector3[]> = {};
  for (const mesh of g.children as THREE.Mesh[]) {
    const pos = mesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) (pts[mesh.name] ??= []).push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  }
  return pts;
}

/** 画面（canvas）の代わり: 描く命令を受け流すだけ（模様の絵は確かめない） */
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

const plank = () => setFurnitureVocab({ id: 'x', vocab: { pendant: 'none', chair: 'y', table: 'plank' } });
const round = () => setFurnitureVocab({ id: 'x', vocab: { pendant: 'none', chair: 'y', table: 'round' } });
setModelsAvailable(false);
afterEach(() => {
  plank();
  delete (globalThis as { __NO_DINING_JOIN?: boolean }).__NO_DINING_JOIN;
});

/** 8m × 5m の LDK と、東に 寝室・玄関 が並ぶ平屋 */
const family = (planItems: FurnitureItem[] = []): BuildingModel => {
  const f = floor1(12000, 5000, [room('ldk', 'ldk', rect(0, 0, 8000, 5000)), room('bed', 'bedroom', rect(8000, 0, 12000, 3200), { name: '主寝室' }), room('ent', 'entrance', rect(8000, 3200, 12000, 5000))], {
    planItems,
  });
  f.walls.push(inner('p1', P(8000, 0), P(8000, 5000)), inner('p2', P(8000, 3200), P(12000, 3200)));
  f.openings.push({ id: 'w1', wallId: 's', kind: 'window', t0: 1500, t1: 6500, sill: 0, height: 2200 } as Opening);
  return house(f);
};

describe('1・2 ラグを敷かない・小物を減らす', () => {
  it('自動の配置にラグが無い。小物は 1 室 3 点まで。大きい鉢は 1 邸に 1 つ（LDK）', () => {
    plank();
    const r = buildFurniture(family());
    const all = [...r.items.values()].flat();
    expect(all.some((it) => it.kind === 'rug')).toBe(false);
    for (const n of r.props.values()) expect(n).toBeLessThanOrEqual(PROP_MAX);
    const plants = all.filter((it) => it.kind === 'plant');
    expect(plants.length).toBeLessThanOrEqual(1);
    // 寝室に鉢は置かない。LDK に置けたら玄関には置かない
    expect(plants.every((it) => it.roomId !== 'bed')).toBe(true);
    if (r.potRoom === 'ldk') expect(plants.every((it) => it.roomId === 'ldk')).toBe(true);
    expect(r.potRoom === null || plants.length === 1).toBe(true);
  });

  it('LDK に鉢を置かない家は、玄関の下足入れの脇に 1 つ', () => {
    plank();
    // LDK の無い家（玄関と寝室だけ）
    const f = floor1(8000, 5000, [room('bed', 'bedroom', rect(0, 0, 4000, 5000), { name: '主寝室' }), room('ent', 'entrance', rect(4000, 0, 8000, 5000))]);
    f.walls.push(inner('p1', P(4000, 0), P(4000, 5000)));
    const r = buildFurniture(house(f));
    const plants = [...r.items.values()].flat().filter((it) => it.kind === 'plant');
    expect(plants.map((it) => it.roomId)).toEqual(['ent']);
    expect(r.potRoom).toBe('ent');
  });

  it('図面に植物の記号がある家は、その記号だけ（自動の鉢を足さない）', () => {
    plank();
    const r = buildFurniture(family([{ id: 'pp', kind: 'plant', x: 7300, y: 4300, rot: 0, roomId: 'ldk' }]));
    const plants = [...r.items.values()].flat().filter((it) => it.kind === 'plant');
    expect(plants.map((it) => it.id)).toEqual(['pp']);
    expect(r.potRoom).toBeNull();
  });

  it('キッチンの天板の上・食卓の上・ローテーブルの上に物が無い', () => {
    plank();
    const r = buildFurniture(family());
    const occ = r.occupancy.get('ldk') ?? [];
    // 対面のカウンターの天板の範囲（世界座標 m）
    const kit = [...r.items.values()].flat().find((it) => it.kind === 'kitchen')!;
    const c = counterOf(kit)!;
    const a = (kit.rot * Math.PI) / 180;
    const at = (u: number, v: number) => ({ x: kit.x / 1000 + Math.cos(a) * u - Math.sin(a) * v, z: kit.y / 1000 + Math.sin(a) * u + Math.cos(a) * v });
    const p0 = at(c.u0, c.v0);
    const p1 = at(c.u1, c.v1);
    const box = { minX: Math.min(p0.x, p1.x), maxX: Math.max(p0.x, p1.x), minZ: Math.min(p0.z, p1.z), maxZ: Math.max(p0.z, p1.z) };
    // 天板（床から 0.85m）より上に底がある物は、水栓だけ（IH は天板に落とし込み、フードは 1.6m より上）
    const fl = 0.5;
    const onTop = occ.filter((o) => (o.baseY ?? fl) - fl > 0.86 && (o.baseY ?? fl) - fl < 1.5 && o.minX < box.maxX && o.maxX > box.minX && o.minZ < box.maxZ && o.maxZ > box.minZ);
    expect(onTop.map((o) => o.key).filter((k) => k !== 'f.chrome')).toEqual([]);
    // 器・皿・碗・湯のみ（白い陶器）、掛け布、卓上の本、ラグの素材が、家具のメッシュに 1 つも無い
    // （この家には水まわりが無いので、白い陶器の素材を使う物は小物だけ）
    const keys = (r.mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[]).map((m) => m.name);
    for (const k of ['f.white', 'f.throw', 'f.book2', 'f.book3', 'f.rug']) expect(keys).not.toContain(k);
    // 器・花器の回転体（lathe）を置いていない = 食卓・ローテーブルの上の小物の実物モデルも無い
    expect(r.models.some((m) => m.id === 'ceramic_vase_01' || m.id === 'side_table_01')).toBe(false);
  });

  it('輪切りでも、鉢を置く部屋は家全体で決めたものと同じ', () => {
    plank();
    const m = family();
    const whole = buildFurniture(m);
    const cut = buildFurniture(m, { cut: { level: 1, y: 0.5 + 1.35 } });
    expect(cut.potRoom).toBe(whole.potRoom);
    const given = buildFurniture(m, { cut: { level: 1, y: 0.5 + 1.35 }, potRoom: null });
    expect([...given.items.values()].flat().some((it) => it.kind === 'plant')).toBe(false);
  });
});

describe('6 四角い食卓はキッチンのカウンターにつなぐ', () => {
  /** 8m × 5m の LDK。北の壁の西寄りに、図面のアイランド（間口 2,440）。東の端の先が空いている */
  const islandHouse = (type: FurnitureItem['kitchenType'] = 'island', w = 8000, d = 5000, kx = 2300): BuildingModel =>
    house(floor1(w, d, [room('ldk', 'ldk', rect(0, 0, w, d))], { planItems: [{ id: 'pk', kind: 'kitchen', kitchenType: type, x: kx, y: 75, rot: 0, len: 3.0, roomId: 'ldk' }] }));
  const diningOf = (m: BuildingModel) => [...buildFurniture(m).items.values()].flat().find((it) => it.kind === 'dining')!;

  it('アイランドの端に一直線: 天板の芯がそろい、端から 5mm で付く。先端の先に 900 以上の通路', () => {
    plank();
    const m = islandHouse();
    const kit = m.floors[0].planItems![0];
    const c = counterOf(kit)!;
    const dn = diningOf(m);
    // 長手はキッチンと平行
    expect(Math.abs(dn.rot % 180)).toBe(0);
    // 天板の芯（奥行の中心）がそろう
    expect(dn.y).toBeCloseTo(kit.y + ((c.v0 + c.v1) / 2) * 1000, -1);
    // カウンターの東の端（シンクの反対。西の端は壁まで 1m しか無い）から 5mm あけて、幅 1.8m の食卓
    const east = kit.x + c.u1 * 1000;
    expect(dn.x - 900).toBeGreaterThanOrEqual(east);
    expect(dn.x - 900 - east).toBeLessThan(15);
    // 先端の先（東の壁まで）に 900 以上
    expect(8000 - 75 - (dn.x + 900)).toBeGreaterThanOrEqual(900);
  });

  it('丸い食卓のテイストは、つながずに離して置く', () => {
    round();
    const m = islandHouse();
    const kit = m.floors[0].planItems![0];
    const c = counterOf(kit)!;
    const dn = diningOf(m);
    // カウンターのダイニング側の面から 0.4m 以上離れる
    expect(dn.y - (kit.y + c.v1 * 1000)).toBeGreaterThan(400);
  });

  it('一直線が入らない幅の部屋は、カウンターのダイニング側の面に直交でつなぐ（両脇に通路）', () => {
    plank();
    // 幅 4.5m: カウンターの両端の先に、食卓（1.8m）と通路（0.9m）が入らない。奥行 8m（食卓の先に居間が残る）
    const m = islandHouse('peninsula', 4500, 8000, 2250);
    const kit = m.floors[0].planItems![0];
    const c = counterOf(kit)!;
    const dn = diningOf(m);
    // 長手はキッチンの奥行の向き
    expect(Math.abs(dn.rot % 180)).toBe(90);
    // 短い辺がカウンターの面に 5mm で付く
    const near = dn.y - 900 - (kit.y + c.v1 * 1000);
    expect(near).toBeGreaterThanOrEqual(0);
    expect(near).toBeLessThan(15);
    // 両脇（椅子の後ろ）: 片側 900・もう片側 600 以上
    const left = dn.x - 450 - 450 - 75;
    const right = 4500 - 75 - (dn.x + 450 + 450);
    expect(Math.max(left, right)).toBeGreaterThanOrEqual(900);
    expect(Math.min(left, right)).toBeGreaterThanOrEqual(600);
    // 先端の先に 900 以上
    expect(8000 - 75 - (dn.y + 900)).toBeGreaterThanOrEqual(900);
  });

  it('食卓をつなぐと居間（奥行 2.4m）が残らない部屋は、今までどおり離して置く', () => {
    plank();
    const m = islandHouse('peninsula', 4500, 6400, 2250);
    const dn = diningOf(m);
    expect(Math.abs(dn.rot % 180)).toBe(0);
  });

  it('通路が取れない狭い部屋は、今までどおり離して置く（つながない）', () => {
    plank();
    // 幅 3.2m: 直交でも両脇の通路（900 と 600）が取れない
    const m = islandHouse('peninsula', 3200, 7000, 1600);
    const kit = m.floors[0].planItems![0];
    const c = counterOf(kit)!;
    const dn = diningOf(m);
    expect(Math.abs(dn.rot % 180)).toBe(0);
    expect(dn.y - 450 - (kit.y + c.v1 * 1000)).toBeGreaterThan(100);
  });

  it('切り替え（__NO_DINING_JOIN）で、つなぐ前の動き（離して置く）に戻る', () => {
    plank();
    const m = islandHouse();
    const kit = m.floors[0].planItems![0];
    const c = counterOf(kit)!;
    const joined = diningOf(m);
    (globalThis as { __NO_DINING_JOIN?: boolean }).__NO_DINING_JOIN = true;
    const apart = diningOf(m);
    // つないだときは、天板の芯がカウンターとそろう。切り替えると、カウンターのダイニング側の面から離れる（丸い食卓と同じ置き方）
    expect(joined.y).toBeCloseTo(kit.y + ((c.v0 + c.v1) / 2) * 1000, -1);
    expect(apart.y - (kit.y + c.v1 * 1000)).toBeGreaterThan(400);
    round();
    delete (globalThis as { __NO_DINING_JOIN?: boolean }).__NO_DINING_JOIN;
    const roundTable = diningOf(m);
    expect([apart.x, apart.y, apart.rot]).toEqual([roundTable.x, roundTable.y, roundTable.rot]);
  });

  it('壁付け・L 型のキッチンには対面のカウンターが無いので、つながない', () => {
    expect(counterOf({ kitchenType: 'wall', len: 3 })).toBeNull();
    expect(counterOf({ kitchenType: 'l', len: 3 })).toBeNull();
    const two = counterOf({ kitchenType: 'two', len: 3.4, stoveSide: 'right' })!;
    expect(two.u1 - two.u0).toBeCloseTo(1.84, 5);
    expect(two.sinkSign).toBe(-1);
  });

  it('キッチンの無い浅い居間に置く食卓は、部屋の中に収まる（奥の壁の向こうへ出ない）', () => {
    plank();
    // 1 階に LDK、同じ階に奥行 3.2m の居間（多目的の部屋）
    const f = floor1(9000, 6000, [room('ldk', 'ldk', rect(0, 0, 5000, 6000)), room('sub', 'living', rect(5000, 0, 9000, 3200)), room('bed', 'bedroom', rect(5000, 3200, 9000, 6000))]);
    f.walls.push(inner('p1', P(5000, 0), P(5000, 6000)), inner('p2', P(5000, 3200), P(9000, 3200)));
    const r = buildFurniture(house(f));
    const dn = [...r.items.values()].flat().filter((it) => it.kind === 'dining' && it.roomId === 'sub');
    for (const it of dn) {
      expect(it.x).toBeGreaterThan(5000);
      expect(it.x).toBeLessThan(9000);
      expect(it.y).toBeGreaterThan(0);
      expect(it.y).toBeLessThan(3200);
    }
  });
});

describe('3 昼の LDK の天井に器具を描かない', () => {
  it('LDK の器具・壁に落ちる光は「:main」の鍵、個室・廊下は今までの鍵', () => {
    const f = floor1(12000, 5000, [room('ldk', 'ldk', rect(0, 0, 8000, 5000)), room('bed', 'bedroom', rect(8000, 0, 12000, 5000))]);
    f.walls.push(inner('p1', P(8000, 0), P(8000, 5000)));
    const pts = vertsOf(house(f));
    const inLdk = (v: THREE.Vector3) => v.x < 7.9;
    expect((pts['f.downlight:main'] ?? []).length).toBeGreaterThan(0);
    expect((pts['f.downlight:main'] ?? []).every(inLdk)).toBe(true);
    expect((pts['f.downlightRing:main'] ?? []).every(inLdk)).toBe(true);
    expect((pts['f.downlight'] ?? []).length).toBeGreaterThan(0);
    expect((pts['f.downlight'] ?? []).some(inLdk)).toBe(false);
    expect((pts['f.coveGlowScallop'] ?? []).some(inLdk)).toBe(false);
  });

  it('昼・朝に見せない材料の鍵は、器具 2 つと壁に落ちる光', () => {
    expect([...MAIN_LAMP_KEYS].sort()).toEqual(['f.coveGlowScallop:main', 'f.downlight:main', 'f.downlightRing:main']);
  });
});

/**
 * 材料そのもの（MaterialRegistry）を作って確かめる。模様の絵は画面（canvas）で作るので、ここでは描く命令を受け流すだけの代わりを置く
 * （色の絵は確かめない。見え隠れ・どの材料と同じか・模様の種類ごとの艶の層だけを見る）
 */
describe('材料: 昼の LDK の器具の見え隠れ・テラスの床・外の天井の木', () => {
  const g = globalThis as { OffscreenCanvas?: unknown };
  const keep = g.OffscreenCanvas;
  beforeAll(() => {
    g.OffscreenCanvas = class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return fakeCtx();
      }
    };
  });
  afterAll(() => {
    g.OffscreenCanvas = keep;
  });
  const reg = (interiorId: string, opts: ConstructorParameters<typeof MaterialRegistry>[2] = {}) => new MaterialRegistry(style, interiorById(interiorId), opts);

  it('3: 昼・朝は LDK の壁の光だまりを見せない（器具は見せる。2026-12-22 実物の家に寄せた）。夕景・夜は見せる。個室の器具はいつも見せる', () => {
    const day = reg('hl-grey-oak');
    for (const k of MAIN_LAMP_KEYS) expect(day.get(k).visible, k).toBe(!/Scallop/.test(k));
    expect(day.get('f.downlight').visible).toBe(true);
    expect(day.get('f.downlightRing').visible).toBe(true);
    for (const opts of [{ evening: true }, { night: true }]) {
      const r = reg('hl-grey-oak', opts);
      for (const k of MAIN_LAMP_KEYS) expect(r.get(k).visible).toBe(true);
      expect(r.get('f.downlight').visible).toBe(true);
    }
    // 夜は、器具が光る（消えていない）
    expect((reg('hl-grey-oak', { night: true }).get('f.downlight:main') as THREE.MeshStandardMaterial).emissiveIntensity).toBeGreaterThan(1);
  });

  it('7: タイル・石の床のテイストは、テラスと庭のデッキが LDK の床と同じ模様。木の床のテイストは、テラスは玄関の床・デッキは木のまま', () => {
    const coat = (m: THREE.Material) => (m as THREE.MeshPhysicalMaterial).clearcoat;
    const rep = (m: THREE.Material) => (m as THREE.MeshStandardMaterial).map?.repeat.x;
    for (const id of ['hl-dark-stone', 'hl-light-gray', 'hl-slate-cedar']) {
      const r = reg(id);
      expect(hardFloor(interiorById(id).floor)).toBe(true);
      // テラスとデッキは同じ材料で、タイルの艶の層・模様の送りが LDK の床と同じ
      expect(r.get('l.deck')).toBe(r.get('ext.terrace'));
      expect(coat(r.get('l.deck'))).toBe(coat(r.get('int.floor')));
      expect(coat(r.get('l.deck'))).toBeCloseTo(0.45, 5);
      expect(rep(r.get('l.deck'))).toBe(rep(r.get('int.floor')));
    }
    const oak = reg('hl-grey-oak');
    expect(oak.get('ext.terrace')).toBe(oak.get('int.entranceFloor'));
    expect(oak.get('l.deck')).not.toBe(oak.get('ext.terrace'));
    // 木のデッキ（塗装の床の艶の層）
    expect(coat(oak.get('l.deck'))).toBeCloseTo(0.3, 5);
  });

  it('8: 庇の裏・ポーチの天井は同じ木の板。軒天は、軒の出 600 以上（soffitWood）のときだけ同じ板', () => {
    const r = reg('hl-grey-oak');
    expect(r.get(CANOPY_SOFFIT_KEY)).toBe(r.get(PORCH_SOFFIT_KEY));
    expect((r.get(CANOPY_SOFFIT_KEY) as THREE.MeshStandardMaterial).map).toBeTruthy();
    expect(r.get('ext.soffit')).not.toBe(r.get(PORCH_SOFFIT_KEY));
    // 庇の本体（上・小口）は、今までの黒い板のまま
    expect(r.get('ext.canopy')).not.toBe(r.get(CANOPY_SOFFIT_KEY));
    const deep = reg('hl-grey-oak', { soffitWood: true });
    expect(deep.get('ext.soffit')).toBe(deep.get(PORCH_SOFFIT_KEY));
  });
});

describe('5 アクセントの壁は 1 室 1 面', () => {
  /** 10m × 6m の LDK に、開口の無い間仕切りが 2 面（東 6m・北側の箱の南面 3m）ある家 */
  const twoFaces = (extra: (f: Floor) => void = () => {}): Floor => {
    const ldk = [P(0, 0), P(4000, 0), P(4000, 2000), P(7000, 2000), P(7000, 0), P(10000, 0), P(10000, 6000), P(0, 6000)];
    const f = floor1(13000, 6000, [room('ldk', 'ldk', ldk), room('box', 'closet', rect(4000, 0, 7000, 2000)), room('bed', 'bedroom', rect(10000, 0, 13000, 6000))]);
    f.walls.push(inner('east', P(10000, 0), P(10000, 6000)), inner('boxS', P(4000, 2000), P(7000, 2000)), inner('boxW', P(4000, 0), P(4000, 2000)), inner('boxE', P(7000, 0), P(7000, 2000)));
    extra(f);
    return f;
  };
  const pieces = (f: Floor) => f.walls.map((w) => ({ w, ops: f.openings.filter((o) => o.wallId === w.id) }));
  const picked = (f: Floor, hints: { x: number; y: number }[] = []) => [...accentFacesOf(f, pieces(f), hints).keys()].map((w) => w.id).sort();

  it('手掛かりが無ければ、いちばん長い開口の無い室内壁の 1 面だけ', () => {
    expect(picked(twoFaces())).toEqual(['east']);
  });

  it('テレビの壁が先: テレビのそばの面を選ぶ（短くてもよい）', () => {
    expect(picked(twoFaces(), [{ x: 5500, y: 2300 }])).toEqual(['boxS']);
  });

  it('テレビの壁に窓・戸があれば、いちばん長い面へ', () => {
    const f = twoFaces((fl) => fl.openings.push({ id: 'd1', wallId: 'boxS', kind: 'door', t0: 1000, t1: 1800, sill: 0, height: 2000 } as Opening));
    expect(picked(f, [{ x: 5500, y: 2300 }])).toEqual(['east']);
  });

  it('手で指定した壁がある部屋には、自動では足さない', () => {
    const f = twoFaces((fl) => (fl.walls.find((w) => w.id === 'boxS')!.accent = true));
    expect(picked(f)).toEqual([]);
  });

  it('同じ直線でつながる壁は 1 面として選ぶ（入隅から入隅）。どこかに戸があれば、その面は選ばない', () => {
    const split = (door: boolean) =>
      twoFaces((fl) => {
        fl.walls = fl.walls.filter((w) => w.id !== 'east');
        fl.walls.push(inner('eastA', P(10000, 0), P(10000, 2500)), inner('eastB', P(10000, 2500), P(10000, 6000)));
        if (door) fl.openings.push({ id: 'd1', wallId: 'eastA', kind: 'door', t0: 800, t1: 1600, sill: 0, height: 2000 } as Opening);
      });
    expect(picked(split(false))).toEqual(['eastA', 'eastB']);
    expect(picked(split(true))).toEqual(['boxS']);
  });

  it('3D: アクセントの素材の面は 1 枚（同じ平面）だけ', () => {
    const pts = vertsOf(house(twoFaces()));
    const acc = pts['int.accent'] ?? [];
    expect(acc.length).toBeGreaterThan(0);
    // 東の間仕切りの LDK 側の面（x = 10 − 0.06）
    expect(acc.every((v) => Math.abs(v.x - 9.94) < 0.01)).toBe(true);
  });

  it('間仕切りが無ければ、窓の無い外壁の室内側の面。間仕切りの面があれば、そちらが先', () => {
    // 北の外壁（窓なし）の外向きを正しく付けた LDK だけの家
    const only = floor1(8000, 5000, [room('ldk', 'ldk', rect(0, 0, 8000, 5000))]);
    only.walls = only.walls.map((w) => (w.id === 'n' ? { ...w, outsideSign: -1 as const } : w));
    expect(picked(only)).toEqual(['n']);
    const both = twoFaces((fl) => (fl.walls = fl.walls.map((w) => (w.id === 'n' ? { ...w, outsideSign: -1 as const } : w))));
    expect(picked(both)).toEqual(['east']);
  });

  /** LDK（6m × 4m）と収納（3m × 4m）が並び、その南の間仕切り（9m）が 1 本で読めている家 */
  const through = (extra: (f: Floor) => void = () => {}): Floor => {
    const f = floor1(9000, 6000, [room('ldk', 'ldk', rect(0, 0, 6000, 4000)), room('st', 'closet', rect(6000, 0, 9000, 4000)), room('bed', 'bedroom', rect(0, 4000, 9000, 6000))]);
    f.walls.push(inner('mid', P(0, 4000), P(9000, 4000)), inner('sep', P(6000, 0), P(6000, 4000)));
    extra(f);
    return f;
  };
  const splitPieces = (f: Floor) => pieces(f).flatMap((p) => splitAtAccentRoom(f, p.w, p.ops));

  it('隣の部屋まで 1 本で続く間仕切りは、部屋の境で分けてから選ぶ（収納の中まで塗らない・0 面にもしない）', () => {
    const f = through();
    // 分けないと、長い間仕切りは「LDK に面していない所がある」ので候補にならない
    expect(picked(f)).toEqual(['sep']);
    const ps = splitPieces(f);
    expect(ps.filter((p) => p.w.id === 'mid').map((p) => [Math.round(p.w.a.x), Math.round(p.w.b.x)])).toEqual([
      [0, 6000],
      [6000, 9000],
    ]);
    const got = [...accentFacesOf(f, ps).keys()];
    expect(got.map((w) => [w.id, Math.round(w.a.x), Math.round(w.b.x)])).toEqual([['mid', 0, 6000]]);
  });

  it('LDK に面する区間に戸がある壁・全長が LDK に面する壁・手で指定した壁は、分けない', () => {
    const door = through((fl) => fl.openings.push({ id: 'd1', wallId: 'mid', kind: 'door', t0: 2000, t1: 2800, sill: 0, height: 2000 } as Opening));
    expect(splitPieces(door).filter((p) => p.w.id === 'mid')).toHaveLength(1);
    expect(splitPieces(through()).filter((p) => p.w.id === 'sep')).toHaveLength(1);
    const manual = through((fl) => (fl.walls.find((w) => w.id === 'mid')!.accent = false));
    expect(splitPieces(manual).filter((p) => p.w.id === 'mid')).toHaveLength(1);
  });

  it('3D: 分けた壁のアクセントは、LDK の入隅で止まる（収納の側へ続かない）', () => {
    const acc = vertsOf(house(through()))['int.accent'] ?? [];
    expect(acc.length).toBeGreaterThan(0);
    // 間仕切りの北の面（z = 4 − 0.06）で、x は 0〜6m
    expect(acc.every((v) => Math.abs(v.z - 3.94) < 0.01 && v.x < 6.06)).toBe(true);
  });

  /** 8m × 5m の LDK の北西の隅に収納の箱（1 間 × 1.5m）。長い間仕切り（東）には戸があり、2.2m を超える開口なしの面が無い家 */
  const sleeve = (): Floor => {
    const ldk = [P(1820, 0), P(8000, 0), P(8000, 5000), P(0, 5000), P(0, 1500), P(1820, 1500)];
    const f = floor1(12000, 5000, [room('ldk', 'ldk', ldk), room('box', 'closet', rect(0, 0, 1820, 1500)), room('bed', 'bedroom', rect(8000, 0, 12000, 5000))]);
    f.walls.push(inner('east', P(8000, 0), P(8000, 5000)), inner('boxS', P(0, 1500), P(1820, 1500)), inner('boxE', P(1820, 0), P(1820, 1500)));
    f.openings.push({ id: 'd1', wallId: 'east', kind: 'door', t0: 2000, t1: 2800, sill: 0, height: 2000 } as Opening);
    return f;
  };

  it('テレビを掛けた壁は、1 間（1.82m）の壁でも 1 面として選ぶ。テレビが付いていない短い壁は選ばない（0 面のまま）', () => {
    // 手掛かりなし: 2.2m を超える面が無いので 0 面
    expect(picked(sleeve())).toEqual([]);
    // テレビが箱の南の面（1.82m）に付いている: その面
    expect(picked(sleeve(), [{ x: 910, y: 1660 }])).toEqual(['boxS']);
    // テレビがその壁から 0.6m 離れている（別の壁の前）: 短い面は選ばない
    expect(picked(sleeve(), [{ x: 910, y: 2200 }])).toEqual([]);
    // 1.6m に足りない面（箱の東の面 1.5m）は、テレビが付いていても選ばない
    expect(picked(sleeve(), [{ x: 1980, y: 750 }])).toEqual([]);
  });

  it('アクセントの面がある部屋を取り出す（説明文用）: 自動で選んだ面の部屋だけ。手で指定した壁は両側の部屋', () => {
    // 自動: LDK だけ（隣の寝室・収納には無い）
    expect([...accentRoomIdsOf(house(twoFaces()))]).toEqual(['ldk']);
    expect([...accentRoomIdsOf(house(through()))]).toEqual(['ldk']);
    // どの面も選べない LDK は、面なし
    expect([...accentRoomIdsOf(house(sleeve()))]).toEqual([]);
    expect([...accentRoomIdsOf(house(sleeve()), [{ level: 1, x: 910, y: 1660 }])]).toEqual(['ldk']);
    // 手で指定した間仕切りは、両側（LDK と寝室）がアクセントの素材になる
    const manual = house(twoFaces((fl) => (fl.walls.find((w) => w.id === 'east')!.accent = true)));
    expect([...accentRoomIdsOf(manual)].sort()).toEqual(['bed', 'ldk']);
    // 3D と同じ: 面なしの家には、アクセントの素材のメッシュが無い。面ありの家にはある
    expect((vertsOf(house(sleeve()))['int.accent'] ?? []).length).toBe(0);
    expect((vertsOf(house(sleeve()), { accentHints: [{ level: 1, x: 910, y: 1660 }] })['int.accent'] ?? []).length).toBeGreaterThan(0);
    expect((vertsOf(house(twoFaces()))['int.accent'] ?? []).length).toBeGreaterThan(0);
  });

  it('吹抜に面して手すりだけになる壁は、アクセントの面にしない（説明文の部屋と 3D の面がそろう）', () => {
    // 2 階の LDK の東の間仕切りが、吹抜との境。ほかの LDK の壁は窓があるか、吹抜まで続く外壁
    const twoStory = (guard: 'steel' | 'wall'): BuildingModel => {
      const f1 = floor1(8000, 6000, [room('ldk1', 'ldk', rect(0, 0, 8000, 6000))]);
      f1.openings.push({ id: 'w1', wallId: 'w', kind: 'window', t0: 1000, t1: 2600, sill: 900, height: 1100 } as Opening);
      const f2: Floor = { ...floor1(8000, 6000, [room('ldk2', 'ldk', rect(0, 0, 5000, 6000)), room('void', 'void', rect(5000, 0, 8000, 6000), { voidGuard: guard })]), level: 2, elevation: 3400 };
      f2.walls.push(inner('edge', P(5000, 0), P(5000, 6000)));
      f2.openings = [{ id: 'w2', wallId: 'w', kind: 'window', t0: 1000, t1: 2600, sill: 900, height: 1100 } as Opening];
      return { name: 't', floors: [f1, f2], northAngleDeg: 0, report };
    };
    const accentY = (m: BuildingModel) => (vertsOf(m)['int.accent'] ?? []).map((v) => v.y);
    // 手すり: 壁が立たないので、面にも選ばない（説明文にもアクセントの文を書かない）
    expect([...accentRoomIdsOf(twoStory('steel'))]).not.toContain('ldk2');
    expect(accentY(twoStory('steel')).some((y) => y > 3.4)).toBe(false);
    // 天井までの壁: これまでどおり面に選ぶ
    expect([...accentRoomIdsOf(twoStory('wall'))]).toContain('ldk2');
    expect(accentY(twoStory('wall')).some((y) => y > 3.4)).toBe(true);
  });

  it('テレビ・造作のテレビボードの位置を、手掛かりとして取り出す', () => {
    const items = new Map<number, FurnitureItem[]>([[1, [{ id: 'a', kind: 'tv', x: 100, y: 200, rot: 0 }, { id: 'b', kind: 'sofa', x: 0, y: 0, rot: 0 }, { id: 'c', kind: 'builtin', variant: 'floatTv', x: 300, y: 400, rot: 0 }]]]);
    expect(accentHintsOf(items)).toEqual([
      { level: 1, x: 100, y: 200 },
      { level: 1, x: 300, y: 400 },
    ]);
  });
});

describe('7 テラスの床を LDK の床と同じ素材に（タイル・モルタルの床のテイスト）', () => {
  it('木の床は対象外、タイル・石・モルタルの床は対象', () => {
    expect(hardFloor(interiorById('hl-grey-oak').floor)).toBe(false);
    expect(hardFloor(interiorById('vintage-cafe').floor)).toBe(false);
    expect(hardFloor(interiorById('hl-dark-stone').floor)).toBe(true);
    expect(hardFloor(interiorById('hl-dark-mortar').floor)).toBe(true);
    expect(hardFloor(interiorById('hotel-like').floor)).toBe(true);
  });
});

describe('8 庇の裏・ポーチの天井は木の板', () => {
  it('玄関の庇: 下の面だけ別の鍵（木の板）。上と小口は今までの鍵', () => {
    const f = floor1(8000, 6000, [room('ent', 'entrance', rect(0, 0, 3000, 6000)), room('ldk', 'ldk', rect(3000, 0, 8000, 6000))]);
    f.walls.push(inner('p1', P(3000, 0), P(3000, 6000)));
    f.openings.push({ id: 'e1', wallId: 's', kind: 'entrance', t0: 1000, t1: 1900, sill: 0, height: 2200 } as Opening);
    const pts = vertsOf(house(f));
    const under = pts[CANOPY_SOFFIT_KEY] ?? [];
    expect(under.length).toBeGreaterThan(0);
    // 下の面は水平の 1 枚
    const y = under[0].y;
    expect(under.every((v) => Math.abs(v.y - y) < 1e-6)).toBe(true);
    // 庇の本体（上・小口）は、下の面より上にもある
    expect((pts['ext.canopy'] ?? []).some((v) => v.y > y + 0.1)).toBe(true);
  });

  it('ポーチの天井は別の鍵（木の板）', () => {
    const f = floor1(8000, 6000, [room('por', 'porch', rect(0, 4500, 2000, 6000)), room('ldk', 'ldk', [P(0, 0), P(8000, 0), P(8000, 6000), P(2000, 6000), P(2000, 4500), P(0, 4500)])]);
    const pts = vertsOf(house(f));
    expect((pts[PORCH_SOFFIT_KEY] ?? []).length).toBeGreaterThan(0);
  });

  it('板の色は、内装の木（家具・造作の木）と同じ', () => {
    const i = interiorById('hl-grey-oak');
    const b = soffitBoardSpec(i);
    expect(b.pattern).toBe('woodSiding');
    expect(b.color).toBe(i.furniture.wood.color);
  });
});

describe('4 写真仕上げの説明文で設計を固定する', () => {
  it('色の言い方: 白・グレー・黒・木の色を言い分ける', () => {
    expect(colorWords('#ffffff').en).toBe('white');
    expect(colorWords('#f1ede6').en).toBe('warm off-white');
    expect(colorWords('#9c9a95').en).toContain('grey');
    expect(colorWords('#242424').en).toBe('charcoal');
    expect(colorWords('#0c0c0c').en).toBe('black');
    expect(colorWords('#b4956e').en).toContain('oak');
    expect(colorWords('#5e4634').en).toContain('brown');
    expect(colorWords('#f1ede6').ja).toBe('生成りの白');
    // ほぼ灰色（黄みがごくわずか）は「グレー」。グレージュとは呼ばない
    expect(colorWords('#9c9a95')).toEqual({ ja: 'グレー', en: 'mid grey' });
    // グレージュの塗り壁・タイル・面材を、木の色の言葉（オーク・茶）で呼ばない（仕上げで壁が茶色くなる）
    for (const hex of ['#8b8279', '#a29b92', '#d3ccc1', '#c9c2b7', '#6c645c']) {
      expect(colorWords(hex).en).not.toMatch(/oak|tan|brown/);
      expect(colorWords(hex).en).toMatch(/greige|taupe/);
    }
    expect(colorWords('#d3ccc1').ja).toBe('明るいグレージュ');
    expect(colorWords('#8b8279').ja).toBe('グレージュ');
    // 木の色は今までどおり
    expect(colorWords('#c9a97c').en).toContain('oak');
    expect(colorWords('#6d5a48').en).toContain('brown');
  });

  it('素材の言い方: キッチンの扉・天板は、塗りの模様で描いていても「塗り壁・塗装」と書かない', () => {
    expect(materialWords({ pattern: 'plaster', color: '#5a5957' }).ja).toBe('塗り壁');
    expect(materialWords({ pattern: 'plaster', color: '#5a5957' }, 'front')).toEqual({ ja: 'マットな面材', en: 'matte flat panel' });
    expect(materialWords({ pattern: 'paint', color: '#5a5957' }, 'front').en).toBe('matte flat panel');
    expect(materialWords({ pattern: 'paint', color: '#f4f3f0' }, 'top').en).toBe('matte solid worktop');
    expect(materialWords({ pattern: 'marble', color: '#d9d7d2' }, 'top').en).toBe('stone look');
    expect(materialWords({ pattern: 'wood', color: '#c3a06f' }, 'front').en).toBe('wood');
    for (const id of ['hl-grey-oak', 'hl-dark-stone', 'hl-greige-hotel', 'nordic-white']) {
      const en = interiorLock({ int: interiorById(id), tod: 'day', ldk: true }).en;
      expect(en).not.toMatch(/kitchen fronts and side panels #[0-9a-f]{6} \([^)]*(plaster|paint)\)/);
      expect(en).not.toMatch(/kitchen worktop #[0-9a-f]{6} \([^)]*(plaster|paint)\)/);
    }
  });

  it('背面収納: 腰カウンターなら「吊戸なし」、吊戸つきなら「下絵のとおり」', () => {
    expect(cupboardLook('counter').en).toMatch(/no wall cabinets/);
    expect(cupboardLook('counter').ja).toMatch(/吊戸・背の高い収納は付けない/);
    expect(cupboardLook('mix').en).toMatch(/wall cabinets and a tall unit exactly as in the image/);
  });

  it('巾木: 選んでいなければ「見せない」', () => {
    expect(baseboardLook(false).en).toMatch(/no visible baseboard/);
    expect(baseboardLook(false).en).toMatch(/do not add a baseboard/);
    expect(baseboardLook(true).en).toMatch(/very thin baseboard/);
  });

  it('昼の LDK: 壁・天井・戸・キッチンの色を色コードで固定し、天井の器具・ラグ・小物を足さない', () => {
    const int = interiorById('hl-grey-oak');
    const p = interiorLock({ int, tod: 'day', ldk: true });
    expect(p.en).toContain(`walls ${int.wall.color.toLowerCase()}`);
    expect(p.en).toContain(`kitchen fronts and side panels ${int.furniture.cabinet.color.toLowerCase()}`);
    expect(p.en).toContain(`kitchen worktop ${int.furniture.counter.color.toLowerCase()}`);
    // 戸の色を選んでいなければ、壁と同じ色
    expect(p.en).toContain(`interior doors ${int.wall.color.toLowerCase()}`);
    expect(p.en).toMatch(/keep exactly, do not recolour/);
    // 昼も、明るいテイストは 3D に器具が出る（2026-12-22 実物の家に寄せた）ので「下絵にある位置だけ」。陰影のテイストは「描かない」のまま
    expect(p.en).toMatch(/Ceiling lights only where they are in the image/);
    expect(interiorLock({ int: interiorById('hl-dark-stone'), tod: 'day', ldk: true }).en).toMatch(/No recessed downlights/);
    expect(p.en).toMatch(/No rug\./);
    expect(p.en).toMatch(/kitchen worktop stays completely empty/);
    expect(p.en).toMatch(/no visible baseboard/i);
    expect(p.ja).toMatch(/ラグは敷かない/);
    expect(p.ja).toMatch(/下絵にある位置の小さな器具だけ/);
    expect(interiorLock({ int: interiorById('hl-dark-stone'), tod: 'day', ldk: true }).ja).toMatch(/ダウンライトなどの器具を描かない/);
    expect(p.ja).toMatch(/キッチンの天板の上には何も置かない/);
  });

  it('夕景・夜の LDK: 器具は「下絵にある位置だけ」（消さない・増やさない）', () => {
    const int = interiorById('hl-grey-oak');
    for (const tod of ['evening', 'night'] as const) {
      const p = interiorLock({ int, tod, ldk: true });
      expect(p.en).not.toMatch(/No recessed downlights/);
      expect(p.en).toMatch(/Ceiling lights only where they are in the image/);
    }
  });

  it('寝室: キッチン・天井の器具の文は入れない。階段が写るカットは、鉄と踏板の色を固定する', () => {
    const int = interiorById('hl-dark-stone');
    const bed = interiorLock({ int, tod: 'day', ldk: false });
    expect(bed.en).not.toMatch(/kitchen/);
    expect(bed.en).not.toMatch(/downlights/);
    expect(bed.en).not.toMatch(/stair/);
    const hall = interiorLock({ int, tod: 'day', ldk: false, stair: true, stairBuild: 'steel' });
    expect(hall.en).toContain(`stair stringers and balustrade ${int.furniture.metal.toLowerCase()}`);
    // タイルの床の内装は、踏板を家具の木に合わせる
    expect(hall.en).toContain(`stair treads ${int.furniture.wood.color.toLowerCase()}`);
    // 階段ごとの指定（白い鉄・踏板の色）があれば、鉄は白、踏板はそちらの文に任せる
    const white = interiorLock({ int, tod: 'day', ldk: false, stair: true, stairBuild: 'steel', stairLook: { frame: 'white', tread: 'walnut' } });
    expect(white.en).toContain('stair stringers and balustrade #eceae5');
    expect(white.en).not.toMatch(/stair treads/);
  });

  it('戸の色: 木を選べば木の色、建具の商品を選べば内装の建具の色', () => {
    const int = interiorById('hl-grey-oak');
    expect(interiorLock({ int, tod: 'day', ldk: false, doorColor: 'wood' }).en).toContain('interior doors #b89572');
    expect(interiorLock({ int, tod: 'day', ldk: false, doorColor: 'preset' }).en).toContain(`interior doors ${int.door.color.toLowerCase()}`);
  });

  it('床: 内装の床が写る部屋では、床の色も固定する（和室・玄関は書かない）', () => {
    const int = interiorById('hl-dark-stone');
    expect(interiorLock({ int, tod: 'day', ldk: true, floor: true }).en).toContain(`floor ${int.floor.color.toLowerCase()}`);
    expect(interiorLock({ int, tod: 'day', ldk: false }).en).not.toMatch(/floor #/);
  });

  it('説明文の全体: 選んでいない床・壁は、既定の商品名ではなく 3D の素材で書く（タイルの床のテイストで「オークの床・白い壁」と書かない）', () => {
    const shot = { id: 'int-ldk', kind: 'interior', title: '内観パース（LDK）', caption: '', roomId: 'ldk', level: 1, view: {} } as unknown as Shot;
    const keep = { model: state.model, design: state.design };
    try {
      state.model = family();
      // タイルの床・濃い塗り壁のテイスト: 既定の商品（オークの床・白いクロス）とは見た目が違う
      state.design = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone' };
      const int = interiorById('hl-dark-stone');
      expect(sameLook(int.floor, interiorById('hl-grey-oak').floor)).toBe(false);
      const dark = cutPrompt(shot, 0, false);
      expect(dark.en).not.toMatch(/oak flooring/);
      expect(dark.ja).not.toMatch(/オーク 挽板フローリング/);
      expect(dark.ja).not.toMatch(/ビニールクロス（量産・AA 級）（ホワイト）/);
      expect(dark.en).toContain(`Floor: ${int.floor.color.toLowerCase()}`);
      expect(dark.en).toContain(`floor ${int.floor.color.toLowerCase()}`);
      // 以前の誘導（吊戸・薄い巾木・ダウンライトだけ）が残っていない
      expect(dark.en).not.toMatch(/floating wall units/);
      expect(dark.en).not.toMatch(/very thin baseboard, almost invisible/);
      expect(dark.en).not.toMatch(/recessed downlights only/);
      expect(dark.en).toMatch(/No recessed downlights/);
      expect(dark.en).toMatch(/no wall cabinets, no tall units/);
      // 既定のテイスト（オークの床）: 既定の商品と同じ見た目なので、商品名のまま
      state.design = { ...DEFAULT_DESIGN };
      const oak = cutPrompt(shot, 0, false);
      expect(oak.ja).toMatch(/オーク 挽板フローリング/);
      // 床を選んであれば、その商品名
      state.design = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone', finishes: { floor: 'floor.tile.black' } };
      expect(cutPrompt(shot, 0, false).ja).toMatch(/磁器質タイル 600角/);
    } finally {
      state.model = keep.model;
      state.design = keep.design;
    }
  });

  it('アクセントの壁の文は、その部屋にアクセントの面があるときだけ（面の無い部屋には「壁は 1 色・足さない」）', () => {
    const int = interiorById('hl-dark-stone');
    const acc = int.accentWall!.color.toLowerCase();
    // 面のある部屋・部屋の分からないカット: 色の違う 1 面だけ
    for (const accent of [true, undefined]) {
      const p = interiorLock({ int, tod: 'day', ldk: true, accent });
      expect(p.en).toContain(`accent wall is only the one wall that is a different colour in the image, ${acc}`);
      expect(p.ja).toMatch(/アクセントの壁は、下絵で色の違う 1 面だけ/);
      expect(p.en).not.toMatch(/Every wall of this room is the single wall colour/);
    }
    // 面の無い部屋（寝室・ホール・面を選べなかった LDK）: アクセントの色を書かない。濃い壁を足させない
    const none = interiorLock({ int, tod: 'day', ldk: false, accent: false });
    expect(none.en).not.toContain(acc);
    expect(none.en).not.toMatch(/The accent wall is only/);
    expect(none.en).toMatch(/Every wall of this room is the single wall colour above: do not add an accent wall/);
    expect(none.ja).toMatch(/この部屋の壁は、どの面も上の壁の色 1 色。色の濃い壁・石やタイルや板を張った壁を足さない/);
    // アクセントの素材が無いテイストは、面があると言われても「壁は 1 色」
    const plain = interiorLock({ int: interiorById('natural-oak'), tod: 'day', ldk: true, accent: true });
    expect(plain.en).toMatch(/Every wall of this room is the single wall colour/);
    expect(plain.en).not.toMatch(/The accent wall is only/);
  });

  it('色の固定と素材ボード・商品名が食い違うときは、色の固定と下絵を優先すると書く', () => {
    const p = interiorLock({ int: interiorById('hl-dark-stone'), tod: 'day', ldk: true });
    expect(p.en).toMatch(/If a product name above or the attached material board seems to disagree with these fixed colours, the fixed colours and the base image win\./);
    expect(p.ja).toMatch(/素材ボードと、この色の固定が食い違って見えるときは、色の固定と下絵の色を優先する/);
    // 水まわり（色の固定を書かないカット）には入れない
    expect(interiorLock({ int: interiorById('hl-dark-stone'), tod: 'day', ldk: false, wet: true }).en).not.toMatch(/material board/);
  });

  it('説明文の全体: LDK にはアクセントの文、面の無い寝室・面を選べない LDK には出さない。選んだアクセントの商品名も、面のある部屋にだけ', () => {
    const shotOf = (roomId: string) => ({ id: `int-${roomId}`, kind: 'interior', title: roomId === 'ldk' ? '内観パース（LDK）' : '内観パース（寝室）', caption: '', roomId, level: 1, view: {} }) as unknown as Shot;
    const keep = { model: state.model, design: state.design };
    try {
      const int = interiorById('hl-dark-stone');
      const acc = int.accentWall!.color.toLowerCase();
      state.model = family();
      state.design = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone' };
      // この家は、LDK と寝室・玄関の間の間仕切りが LDK のアクセントの面になる
      expect([...accentRoomsFor(state.model)]).toEqual(['ldk']);
      const ldk = cutPrompt(shotOf('ldk'), 0, false);
      expect(ldk.en).toContain(`The accent wall is only the one wall that is a different colour in the image, ${acc}`);
      const bed = cutPrompt(shotOf('bed'), 0, false);
      expect(bed.en).not.toContain(acc);
      expect(bed.en).not.toMatch(/accent wall is only/);
      expect(bed.en).toMatch(/do not add an accent wall/);
      expect(bed.ja).not.toMatch(/アクセントの壁は、下絵で色の違う 1 面だけ/);
      // アクセントの商品を選んである家: 商品名の行（アクセント壁: …）も、面のある部屋のカットにだけ出す
      state.design = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone', finishes: { accentWall: 'aw.solido' } };
      expect(cutPrompt(shotOf('ldk'), 0, false).ja).toMatch(/アクセント壁: /);
      expect(cutPrompt(shotOf('bed'), 0, false).ja).not.toMatch(/アクセント壁: /);
      expect(cutPrompt(shotOf('bed'), 0, false).en).not.toMatch(/Accent wall: /);
      // 面を選べない LDK（東の間仕切りに戸。2.2m を超える開口なしの面が無い）: LDK のカットにもアクセントの文を出さない
      const f = floor1(12000, 5000, [room('ldk', 'ldk', rect(0, 0, 8000, 5000)), room('bed', 'bedroom', rect(8000, 0, 12000, 5000), { name: '主寝室' })]);
      f.walls.push(inner('p1', P(8000, 0), P(8000, 5000)));
      f.openings.push({ id: 'd1', wallId: 'p1', kind: 'door', t0: 2000, t1: 2800, sill: 0, height: 2000 } as Opening);
      for (const id of ['n', 'e', 's', 'w']) f.openings.push({ id: `w-${id}`, wallId: id, kind: 'window', t0: 1000, t1: 2600, sill: 900, height: 1100 } as Opening);
      state.model = house(f);
      state.design = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone' };
      expect([...accentRoomsFor(state.model)]).toEqual([]);
      const bare = cutPrompt(shotOf('ldk'), 0, false);
      expect(bare.en).not.toContain(acc);
      expect(bare.en).toMatch(/do not add an accent wall/);
    } finally {
      state.model = keep.model;
      state.design = keep.design;
    }
  });

  it('素材ボード: 選んでいない部位は、既定の商品が 3D と違う見た目なら 3D の素材（テイストの素材）を載せる', () => {
    const dark = { ...DEFAULT_DESIGN, interiorId: 'hl-dark-stone' };
    const int = interiorById('hl-dark-stone');
    // タイルの床・濃い塗り壁のテイスト: 既定の商品（オークの床・白いクロス）ではなく、3D の素材
    expect(tasteLookFor('floor', dark)).toMatchObject({ pattern: int.floor.pattern, color: int.floor.color });
    expect(tasteLookFor('wall', dark)).toMatchObject({ color: int.wall.color });
    // アクセントは、既定の商品が「なし」でも、テイストにアクセントの素材があれば 3D に出るので載せる
    expect(tasteLookFor('accentWall', dark)).toMatchObject({ color: int.accentWall!.color });
    // 室内の戸: 既定の商品が「壁と同色」で、3D（壁になじむ色）と同じ見た目なので、商品のまま
    expect(tasteLookFor('door', dark)).toBeNull();
    expect(tasteLookFor('door', { ...dark, specPatch: { doorColor: 'wood' } })).toBeNull();
    // 選んである部位・既定の商品が 3D に反映される部位（キッチン）・見た目が同じ部位は、今までどおり商品を載せる
    expect(tasteLookFor('floor', { ...dark, finishes: { floor: 'floor.tile.black' } })).toBeNull();
    expect(tasteLookFor('kitchen', dark)).toBeNull();
    expect(tasteLookFor('floor', { ...DEFAULT_DESIGN })).toBeNull();
    const keep = state.design;
    // ボードの見本の絵は画面（canvas）で作るので、描く命令を受け流すだけの代わりを置く（載せる商品だけを確かめる）
    const gd = globalThis as { document?: unknown };
    const keepDoc = gd.document;
    gd.document = { createElement: () => ({ width: 0, height: 0, getContext: () => fakeCtx(), toDataURL: () => 'data:,' }) };
    try {
      state.design = dark;
      const byCat = new Map(boardEntries(undefined).map((e) => [e.catId, e]));
      expect(byCat.get('floor')!.product.id).toBe('taste.floor');
      expect(byCat.get('floor')!.product.name).toMatch(/タイル/);
      expect(byCat.get('floor')!.product.swatch).toEqual([int.floor.color]);
      expect(byCat.get('wall')!.product.name).toMatch(/塗り壁/);
      expect(byCat.get('accentWall')!.product.swatch).toEqual([int.accentWall!.color]);
      expect(byCat.get('kitchen')!.product.id).not.toMatch(/^taste\./);
      // 巾木: 選んでいなければ載せない（3D に巾木は無く、説明文も「巾木は見せない」）。選んであれば、その商品を載せる
      expect(byCat.has('baseboard')).toBe(false);
      state.design = { ...dark, finishes: { baseboard: 'bb.kamiya.black' } };
      expect(boardEntries(undefined).find((e) => e.catId === 'baseboard')!.product.id).toBe('bb.kamiya.black');
      state.design = { ...dark, finishes: { floor: 'floor.tile.black' } };
      expect(boardEntries(undefined).find((e) => e.catId === 'floor')!.product.id).toBe('floor.tile.black');
      // 既定のテイスト: 床は既定の商品（オークの床）のまま
      state.design = { ...DEFAULT_DESIGN };
      expect(boardEntries(undefined).find((e) => e.catId === 'floor')!.product.id).toMatch(/^floor\./);
    } finally {
      state.design = keep;
      if (keepDoc === undefined) delete gd.document;
      else gd.document = keepDoc;
    }
  });

  it('外観: 外の天井の木（庇の裏・ポーチの天井、軒の深い家は軒天）を、3D の板の色で固定する。木を描いていない家には書かない', () => {
    const int = interiorById('hl-grey-oak');
    const board = outdoorCeilingBoard(style, int);
    // 板は内装の木と同じ色（軒天に木を選んであれば、その木）
    expect(board.color).toBe(int.furniture.wood.color);
    expect(outdoorCeilingBoard({ ...style, roof: { ...style.roof, soffit: { pattern: 'woodSiding', color: '#a88762' } } }, int).color).toBe('#a88762');
    // 軒天を木にするのは、軒の出 600 以上で、軒天の仕上げを選んでいないときだけ
    expect(deepEavesWood(100, false)).toBe(false);
    expect(deepEavesWood(600, false)).toBe(true);
    expect(deepEavesWood(900, true)).toBe(false);
    expect(exteriorLock({ board, underCanopy: false, eavesWood: false })).toBeNull();
    const canopy = exteriorLock({ board, underCanopy: true, eavesWood: false })!;
    expect(canopy.en).toContain(`the underside of the entrance canopy and the porch ceiling are timber boarding exactly as in the image, ${board.color.toLowerCase()}`);
    expect(canopy.en).not.toMatch(/eaves soffit/);
    expect(canopy.ja).toMatch(/玄関の庇の裏・ポーチの天井は、下絵のとおり木の板/);
    expect(exteriorLock({ board, underCanopy: true, eavesWood: true })!.ja).toMatch(/玄関の庇の裏・ポーチの天井・軒天は/);
    expect(exteriorLock({ board, underCanopy: false, eavesWood: true })!.en).toMatch(/the eaves soffit is timber boarding/);

    const shot = { id: 'ext-front', kind: 'exterior', title: '外観パース（道路側）', caption: '', view: {} } as unknown as Shot;
    const keep = { model: state.model, design: state.design };
    try {
      // 玄関の戸もポーチも無く、軒も浅い家: 書かない
      state.model = family();
      state.design = { ...DEFAULT_DESIGN };
      expect(cutPrompt(shot, 0, false).en).not.toMatch(/timber boarding/);
      // 軒の出 900: 軒天を木で描くので、書く
      state.design = { ...DEFAULT_DESIGN, eaves: 900 };
      expect(cutPrompt(shot, 0, false).en).toMatch(/the eaves soffit is timber boarding/);
      // 玄関の戸がある家: 庇の裏が木
      const m = family();
      m.floors[0].openings.push({ id: 'e1', wallId: 's', kind: 'entrance', t0: 9000, t1: 9900, sill: 0, height: 2200 } as Opening);
      state.model = m;
      state.design = { ...DEFAULT_DESIGN };
      const p = cutPrompt(shot, 0, false);
      expect(p.en).toContain(`timber boarding exactly as in the image, ${interiorById(DEFAULT_DESIGN.interiorId).furniture.wood.color.toLowerCase()}`);
      expect(p.ja).toMatch(/外の天井の固定: 玄関の庇の裏・ポーチの天井は/);
    } finally {
      state.model = keep.model;
      state.design = keep.design;
    }
  });

  it('水まわり: 色の固定は書かず、物を足さない文だけ', () => {
    const p = interiorLock({ int: interiorById('hl-grey-oak'), tod: 'day', ldk: false, wet: true });
    expect(p.en).not.toMatch(/Fixed colours/);
    expect(p.en).toMatch(/No rug\./);
  });
});
