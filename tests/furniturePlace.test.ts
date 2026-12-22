// 家具の自動配置の点検（第 4 部 種類 10・27）:
//  壁の外へ出る・家具どうしが重なる・戸の前をふさぐ自動の家具を置かない、3 帖の和室に座卓を置かない、
//  図面の洗面台・洗濯機とは別にもう 1 組を足さない、浴槽で浴室の戸をふさがない、本棚・収納を黒い無地の箱にしない、
//  ホームエレベーター（EV）を空き部屋にしない
import { afterEach, describe, expect, it } from 'vitest';
import { buildFurniture, furnitureDims, furnitureFootprint, setModelsAvailable } from '../src/scene/furniture';
import { doorZones, furnitureFaults, isElevatorRoom, itemCorners, overlapArea } from '../src/core/furnitureFit';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';

setModelsAvailable(false);
const g = globalThis as Record<string, unknown>;
const FLAGS = ['FURN_FIT', 'WASH_DEDUP', 'SMALL_WASHITSU', 'BATH_DOOR', 'KITCHEN_SIDE_NEAR', 'EV_CAR', 'FURN_LOOK'];
afterEach(() => {
  for (const k of FLAGS) delete g[`__NO_${k}`];
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const room = (id: string, name: string, type: Room['type'], poly: Vec2[]): Room =>
  ({ id, name, type, polygon: poly, labelPos: { x: (poly[0].x + poly[2].x) / 2, y: (poly[0].y + poly[2].y) / 2 }, area: Math.abs((poly[2].x - poly[0].x) * (poly[2].y - poly[0].y)) / 1e6 }) as Room;
const wall = (id: string, a: Vec2, b: Vec2, exterior = true): Wall => ({ id, a, b, thickness: 120, exterior, outsideSign: exterior ? 1 : undefined }) as Wall;
/** 長方形の外周の壁 4 枚（id = <p>n, <p>e, <p>s, <p>w） */
const box = (p: string, x0: number, y0: number, x1: number, y1: number, exterior = true): Wall[] => [
  wall(`${p}n`, { x: x0, y: y0 }, { x: x1, y: y0 }, exterior),
  wall(`${p}e`, { x: x1, y: y0 }, { x: x1, y: y1 }, exterior),
  wall(`${p}s`, { x: x1, y: y1 }, { x: x0, y: y1 }, exterior),
  wall(`${p}w`, { x: x0, y: y1 }, { x: x0, y: y0 }, exterior),
];
const floor = (level: number, rooms: Room[], walls: Wall[], openings: Opening[] = [], planItems: FurnitureItem[] = []): Floor =>
  ({ level, height: 2900, ceilingHeight: 2400, elevation: 500 + (level - 1) * 2900, outline: [], rooms, walls, openings, stairs: [], planItems }) as unknown as Floor;
const house = (...floors: Floor[]): BuildingModel => ({ floors, northAngleDeg: 0 }) as unknown as BuildingModel;
const itemsOf = (m: BuildingModel) => [...buildFurniture(m).items.values()].flat();
const faultsOf = (m: BuildingModel) => furnitureFaults(m.floors, buildFurniture(m).items, furnitureFootprint);

describe('家具の外形と戸の前（furnitureFit）', () => {
  it('外形は向きどおりに回した長方形、重なりの面積が出る', () => {
    const a = itemCorners({ id: 'a', kind: 'cabinet', x: 0, y: 0, rot: 0 }, furnitureDims);
    const b = itemCorners({ id: 'b', kind: 'cabinet', x: 600, y: 0, rot: 0 }, furnitureDims);
    // 1.2 × 0.45 を 0.6 ずらす → 0.6 × 0.45 = 0.27 ㎡
    expect(overlapArea(a, b) / 1e6).toBeCloseTo(0.27, 2);
    const r = itemCorners({ id: 'c', kind: 'cabinet', x: 0, y: 0, rot: 90 }, furnitureDims);
    const xs = r.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(450, 0);
  });
  it('開き戸は板の回る扇形と通り口の前、引戸は両側の通り口の前', () => {
    const f = floor(1, [], [wall('w', { x: 0, y: 0 }, { x: 3000, y: 0 })], []);
    const door = { id: 'd', wallId: 'w', kind: 'door', t0: 1000, t1: 1800, sill: 0, height: 2000, swingSide: 1, hingeAtStart: true } as Opening;
    expect(doorZones(f, door).length).toBe(3);
    expect(doorZones(f, { ...door, kind: 'sliding' }).length).toBe(2);
    expect(doorZones(f, { ...door, kind: 'window' })).toEqual([]);
  });
  it('EV・ELV・エレベーターの区画を見分ける', () => {
    expect(isElevatorRoom({ name: 'ＥＶ' })).toBe(true);
    expect(isElevatorRoom({ name: 'EV' })).toBe(true);
    expect(isElevatorRoom({ name: 'ホームエレベーター' })).toBe(true);
    expect(isElevatorRoom({ name: 'EVホール' })).toBe(false);
    expect(isElevatorRoom({ name: '洋室' })).toBe(false);
  });
});

describe('和室の座卓', () => {
  const washitsu = (w: number, d: number) => house(floor(1, [room('j', '和室', 'japanese', rect(0, 0, w, d))], box('j', 0, 0, w, d)));
  it('3 帖（2,730 × 1,820）の和室には座卓と座布団を置かない', () => {
    expect(itemsOf(washitsu(2730, 1820)).some((i) => i.kind === 'lowTable')).toBe(false);
  });
  it('4 帖（2,730 × 2,370。座卓は入るが畳が隠れる）にも置かず、6 帖の和室には置く', () => {
    expect(itemsOf(washitsu(2730, 2370)).some((i) => i.kind === 'lowTable')).toBe(false);
    expect(itemsOf(washitsu(3640, 2730)).some((i) => i.kind === 'lowTable')).toBe(true);
  });
  it('決まりを切ると、4 帖にも座卓が出る（以前の形）', () => {
    g.__NO_SMALL_WASHITSU = true;
    expect(itemsOf(washitsu(2730, 2370)).some((i) => i.kind === 'lowTable')).toBe(true);
  });
});

describe('洗面台・洗濯機は図面どおり、無ければ階に 1 組', () => {
  // 洗面室（図面に洗面台）｜脱衣室｜ランドリー
  const m = () =>
    house(
      floor(
        1,
        [room('a', '洗面室', 'washroom', rect(0, 0, 1820, 1820)), room('b', '脱衣室', 'washroom', rect(1820, 0, 3640, 1820)), room('c', 'ランドリー', 'washroom', rect(3640, 0, 5460, 1820))],
        [...box('o', 0, 0, 5460, 1820), wall('i1', { x: 1820, y: 0 }, { x: 1820, y: 1820 }, false), wall('i2', { x: 3640, y: 0 }, { x: 3640, y: 1820 }, false)],
        [],
        [{ id: 'pw', kind: 'washstand', x: 900, y: 80, rot: 0, roomId: 'a', w: 0.9 }],
      ),
    );
  it('図面の洗面台があれば自動の洗面台は足さず、洗濯機はランドリーに 1 台', () => {
    const its = itemsOf(m());
    expect(its.filter((i) => i.kind === 'washstand').map((i) => i.id)).toEqual(['pw']);
    const ws = its.filter((i) => i.kind === 'washer');
    expect(ws.length).toBe(1);
    expect(ws[0].roomId).toBe('c');
  });
  it('決まりを切ると、脱衣室・ランドリーにもう 1 組ずつ並ぶ（以前の形）', () => {
    g.__NO_WASH_DEDUP = true;
    const its = itemsOf(m());
    expect(its.filter((i) => i.kind === 'washstand').length).toBeGreaterThan(1);
  });
});

describe('自動の家具を、図面の家具・部屋の外・戸の前に重ねない', () => {
  // 寝室 3,640 角。図面のソファ（2.4m）が北の壁に付いている。ベッドは窓の無い北の壁から探す
  const bedroom = () =>
    house(floor(1, [room('r', '寝室', 'bedroom', rect(0, 0, 3640, 3640))], box('r', 0, 0, 3640, 3640), [], [{ id: 'ps', kind: 'sofa', x: 1820, y: 80, rot: 0, roomId: 'r', w: 2.4 }]));
  it('図面のソファの上にベッドを重ねない', () => {
    const its = itemsOf(bedroom());
    expect(its.some((i) => i.kind === 'bed')).toBe(true);
    expect(faultsOf(bedroom()).filter((x) => x.kind === 'overlap')).toEqual([]);
  });
  it('決まりを切ると、ソファの上にベッドが重なる（以前の形）', () => {
    g.__NO_FURN_FIT = true;
    expect(faultsOf(bedroom()).some((x) => x.kind === 'overlap' && x.itemKind === 'bed')).toBe(true);
  });

  // LDK（6,370 × 5,460）: 図面のキッチン（Ⅱ型）が東の壁、図面の食卓が東の外壁の芯の上（キッチンに食い込む）
  const ldk = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 6370, 5460))], box('l', 0, 0, 6370, 5460), [], [
        { id: 'pk', kind: 'kitchen', x: 6264, y: 3378, rot: 90, roomId: 'l', len: 3.23, kitchenType: 'two', fridge: 'none', d: 2.1 },
        { id: 'pd', kind: 'dining', x: 6370, y: 2061, rot: 90, roomId: 'l', w: 1.4 },
      ]),
    );
  it('外壁の芯の上に読めた食卓は、部屋の中に収める（収まらなければ自動で置き直す）', () => {
    const its = itemsOf(ldk());
    expect(its.some((i) => i.kind === 'dining')).toBe(true);
    const bad = faultsOf(ldk()).filter((x) => x.itemKind === 'dining' && (x.kind === 'out' || x.kind === 'overlap'));
    expect(bad).toEqual([]);
  });
  it('決まりを切ると、食卓が外壁の外へ出てキッチンに食い込む（以前の形）', () => {
    g.__NO_FURN_FIT = true;
    expect(faultsOf(ldk()).some((x) => x.itemKind === 'dining' && x.kind === 'out')).toBe(true);
  });
});

describe('浴槽で浴室の戸をふさがない', () => {
  // 1,820 × 1,820 の浴室。北の壁に戸（浴槽を置きたい辺）
  const bath = () =>
    house(
      floor(1, [room('b', '浴室', 'bath', rect(0, 0, 1820, 1820))], box('b', 0, 0, 1820, 1820), [
        { id: 'd', wallId: 'bn', kind: 'door', t0: 500, t1: 1300, sill: 0, height: 2000, swingSide: -1, hingeAtStart: true, leaf: 'fold' } as Opening,
      ]),
    );
  it('浴槽は戸の無い側の壁へ', () => {
    expect(faultsOf(bath()).filter((x) => x.itemKind === 'bath')).toEqual([]);
  });
  it('決まりを切ると、浴槽が戸の前に来る（以前の形）', () => {
    g.__NO_BATH_DOOR = true;
    expect(faultsOf(bath()).some((x) => x.itemKind === 'bath' && x.kind === 'door')).toBe(true);
  });
});

describe('図面のキッチンの向きが逆に読めていても、居間を作る', () => {
  // 8,000 × 5,000 の LDK。西の壁の I 型キッチン（向きが 180° 逆: 奥行きが西へ向く）と、その前の食卓
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 8000, 5000))], box('l', 0, 0, 8000, 5000), [], [
        { id: 'pk', kind: 'kitchen', x: 760, y: 2500, rot: 90, roomId: 'l', len: 3.4, kitchenType: 'wall', fridge: 'none' },
        { id: 'pd', kind: 'dining', x: 1900, y: 2500, rot: 270, roomId: 'l', w: 1.8 },
      ]),
    );
  it('キッチンに近い辺を基準にして、反対の端にソファを置く', () => {
    const sofa = itemsOf(m()).find((i) => i.kind === 'sofa');
    expect(sofa).toBeTruthy();
    expect(sofa!.x).toBeGreaterThan(4000);
  });
  it('決まりを切ると、ソファが無い（以前の形）', () => {
    g.__NO_KITCHEN_SIDE_NEAR = true;
    expect(itemsOf(m()).some((i) => i.kind === 'sofa')).toBe(false);
  });
});

describe('本棚・収納を黒い無地の箱にしない', () => {
  const study = () => house(floor(1, [room('s', '書斎', 'study', rect(0, 0, 3640, 2730))], box('s', 0, 0, 3640, 2730)));
  it('本棚は木のオープン棚（キッチンの収納の色の箱を使わない）', () => {
    const r = buildFurniture(study());
    expect([...r.items.values()].flat().some((i) => i.kind === 'bookshelf')).toBe(true);
    expect(r.mb.has('f.cabinet')).toBe(false);
    expect(r.mb.has('f.book1') || r.mb.has('f.book2') || r.mb.has('f.book3')).toBe(true);
  });
  it('決まりを切ると、扉も棚も見えない箱（以前の形）', () => {
    g.__NO_FURN_LOOK = true;
    expect(buildFurniture(study()).mb.has('f.cabinet')).toBe(true);
  });
});

describe('ホームエレベーター', () => {
  // 1・2 階に EV（1,820 角）。南の壁に引戸
  const ev = (level: number) =>
    floor(level, [room(`e${level}`, 'ＥＶ', 'other', rect(0, 0, 1820, 1820))], box(`e${level}`, 0, 0, 1820, 1820), [
      { id: `d${level}`, wallId: `e${level}s`, kind: 'sliding', t0: 500, t1: 1300, sill: 0, height: 2000 } as Opening,
    ]);
  it('一番下の階にかご（白い壁・ステンレスの戸）、上の階は昇降路（暗い穴）。どちらも家具は置かない', () => {
    const r1 = buildFurniture(house(ev(1)));
    expect(r1.mb.has('f.steelWhite')).toBe(true);
    expect(r1.mb.has('f.stainless')).toBe(true);
    const r2 = buildFurniture(house(ev(1), ev(2)), { cut: { level: 2, y: 4.5 } });
    expect(r2.mb.has('f.carcass')).toBe(true);
    expect([...r2.items.values()].flat()).toEqual([]);
  });
  it('決まりを切ると、空き部屋のまま（以前の形）', () => {
    g.__NO_EV_CAR = true;
    expect(buildFurniture(house(ev(1))).mb.has('f.steelWhite')).toBe(false);
  });
});
