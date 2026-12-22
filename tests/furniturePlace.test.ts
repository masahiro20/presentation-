// 家具の自動配置の点検（第 4 部 種類 10・27）:
//  壁の外へ出る・家具どうしが重なる・戸の前をふさぐ自動の家具を置かない、3 帖の和室に座卓を置かない、
//  図面の洗面台・洗濯機とは別にもう 1 組を足さない、浴槽で浴室の戸をふさがない、本棚・収納を黒い無地の箱にしない、
//  ホームエレベーター（EV）を空き部屋にしない
import { afterEach, describe, expect, it } from 'vitest';
import { buildFurniture, furnitureCheck, furnitureDims, furnitureFootprint, setModelsAvailable } from '../src/scene/furniture';
import { doorZones, furnitureFaults, isElevatorRoom, itemCorners, overlapArea } from '../src/core/furnitureFit';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';

setModelsAvailable(false);
const g = globalThis as Record<string, unknown>;
const FLAGS = ['FURN_FIT', 'WASH_DEDUP', 'SMALL_WASHITSU', 'BATH_DOOR', 'KITCHEN_SIDE_NEAR', 'EV_CAR', 'FURN_LOOK', 'LIVING_FREE', 'LIVING_SIDE_TABLE', 'SECOND_LIVING', 'BED_CORNER', 'BED_NO_CHEST', 'KITCHEN_DOOR', 'DINING_SOFA_GAP', 'LIVING_NARROW'];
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
const faultsOf = (m: BuildingModel) => furnitureCheck(m);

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
    g.__NO_LIVING_FREE = true;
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

describe('矩形に K → D → L が並ばない LDK・居間にも、壁を探して居間を作る', () => {
  // 分かれた LDK: キッチン側（西 3,640 × 5,460）とリビング側（東 5,005 × 4,550）。境は壁なし。
  // リビング側の真ん中に「食卓」と読めた卓（実物はソファの前のローテーブル）
  const m = () =>
    house(
      floor(
        1,
        [room('k', 'ＬＤＫ（キッチン側）', 'ldk', rect(0, 0, 3640, 5460)), room('l', 'ＬＤＫ（リビング側）', 'living', rect(3640, 0, 8645, 4550))],
        [
          wall('n', { x: 0, y: 0 }, { x: 8645, y: 0 }),
          wall('e', { x: 8645, y: 0 }, { x: 8645, y: 4550 }),
          wall('s1', { x: 8645, y: 4550 }, { x: 3640, y: 4550 }),
          wall('s2', { x: 3640, y: 4550 }, { x: 3640, y: 5460 }),
          wall('s3', { x: 3640, y: 5460 }, { x: 0, y: 5460 }),
          wall('w', { x: 0, y: 5460 }, { x: 0, y: 0 }),
        ],
        [],
        [{ id: 'pd', kind: 'dining', x: 6600, y: 2275, rot: 90, roomId: 'l', w: 1.2 }],
      ),
    );
  const living = (its: FurnitureItem[]) => its.filter((i) => i.roomId === 'l');
  it('リビング側の「食卓」はローテーブルにして、テレビの壁とその正面のソファを置く', () => {
    const its = living(itemsOf(m()));
    expect(its.some((i) => i.kind === 'dining')).toBe(false);
    expect(its.some((i) => i.kind === 'coffeeTable')).toBe(true);
    const sofa = its.find((i) => i.kind === 'sofa');
    const tv = its.find((i) => i.kind === 'tv');
    expect(sofa && tv).toBeTruthy();
    // ソファはテレビを向く（向きが 180° 違い、同じ線の上）
    expect((((sofa!.rot - tv!.rot) % 360) + 360) % 360).toBe(180);
    const along = tv!.rot % 180 === 0 ? Math.abs(sofa!.x - tv!.x) : Math.abs(sofa!.y - tv!.y);
    expect(along).toBeLessThan(60);
    // ローテーブルはソファとテレビの間
    const tb = its.find((i) => i.kind === 'coffeeTable')!;
    const mid = (p: number, q: number, v: number) => v > Math.min(p, q) && v < Math.max(p, q);
    expect(tv!.rot % 180 === 0 ? mid(sofa!.y, tv!.y, tb.y) : mid(sofa!.x, tv!.x, tb.x)).toBe(true);
    expect(faultsOf(m()).filter((x) => x.roomId === 'l')).toEqual([]);
  });
  it('決まりを切ると、リビング側に食卓が残る／ソファが無い（以前の形）', () => {
    g.__NO_LIVING_SIDE_TABLE = true;
    expect(living(itemsOf(m())).some((i) => i.kind === 'dining')).toBe(true);
    delete g.__NO_LIVING_SIDE_TABLE;
    g.__NO_LIVING_FREE = true;
    expect(living(itemsOf(m())).some((i) => i.kind === 'sofa')).toBe(false);
  });
  it('ソファが置けないときに、テレビとローテーブルだけを残さない', () => {
    // 3,640 × 3,640（8 帖）の居間: テレビからソファまでの距離が取れない
    const small = house(floor(1, [room('l', 'リビング', 'living', rect(0, 0, 3640, 3640)), room('k', 'ＬＤＫ', 'ldk', rect(3640, 0, 9100, 3640))], [...box('l', 0, 0, 3640, 3640), ...box('k', 3640, 0, 9100, 3640)]));
    const its = itemsOf(small).filter((i) => i.roomId === 'l');
    if (!its.some((i) => i.kind === 'sofa')) expect(its.some((i) => i.kind === 'tv' || i.kind === 'coffeeTable')).toBe(false);
  });
});

describe('自動の家具を階段の範囲に置かない', () => {
  // 寝室 3,640 角。北の壁沿いに階段（3,640 × 1,000）
  const f = () => {
    const fl = floor(1, [room('r', '寝室', 'bedroom', rect(0, 0, 3640, 3640))], box('r', 0, 0, 3640, 3640));
    fl.stairs = [{ id: 'S1', minX: 0, minY: 0, maxX: 3640, maxY: 1000, kind: 'straight', entry: 'w', goesUp: true }];
    return fl;
  };
  const at = (id: string): Map<number, FurnitureItem[]> => new Map([[1, [{ id, kind: 'cabinet', x: 1820, y: 80, rot: 0, roomId: 'r' }]]]);
  it('自動で置いた家具が階段に掛かれば、重なりに数える', () => {
    const r = furnitureFaults([f()], at('fi1'), furnitureFootprint);
    expect(r.some((x) => x.kind === 'overlap' && x.other === 'stairs:S1')).toBe(true);
  });
  it('図面の階段下の収納は、図面どおり（数えない）', () => {
    expect(furnitureFaults([f()], at('pj1_1'), furnitureFootprint).filter((x) => x.kind === 'overlap')).toEqual([]);
  });
  it('部屋に置く家具は階段を避ける', () => {
    expect(itemsOf(house(f())).some((i) => i.kind === 'bed')).toBe(true);
    expect(faultsOf(house(f()))).toEqual([]);
  });
});

describe('居間だけの部屋（セカンドリビング・多目的室）に食卓を並べない', () => {
  // 1 階に LDK、2 階に 4,550 × 3,640（10 帖）の多目的室（type living）
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 8190, 4550))], box('l', 0, 0, 8190, 4550)),
      floor(2, [room('t', '多目的室', 'living', rect(0, 0, 4550, 3640))], box('t', 0, 0, 4550, 3640)),
    );
  const upstairs = (its: FurnitureItem[]) => its.filter((i) => i.roomId === 't');
  it('食卓は置かず、テレビとその正面のソファ', () => {
    const its = upstairs(itemsOf(m()));
    expect(its.some((i) => i.kind === 'dining' || i.kind === 'kitchen')).toBe(false);
    expect(its.some((i) => i.kind === 'sofa')).toBe(true);
    expect(its.some((i) => i.kind === 'tv')).toBe(true);
    expect(faultsOf(m())).toEqual([]);
  });
  it('決まりを切ると、食卓と椅子が出る（以前の形）', () => {
    g.__NO_SECOND_LIVING = true;
    expect(upstairs(itemsOf(m())).some((i) => i.kind === 'dining')).toBe(true);
  });
});

describe('寝室', () => {
  // 子ども室 3,640 × 2,730。南の壁の西寄りに戸
  const kids = () =>
    house(
      floor(1, [room('c', '子供室', 'kids', rect(0, 0, 3640, 2730))], box('c', 0, 0, 3640, 2730), [
        { id: 'd', wallId: 'cs', kind: 'door', t0: 2700, t1: 3500, sill: 0, height: 2000, swingSide: 1, hingeAtStart: true } as Opening,
      ]),
    );
  it('1 人用のベッドは、戸から遠い隅に寄せる（壁の真ん中に置かない）', () => {
    const bed = itemsOf(kids()).find((i) => i.kind === 'bed')!;
    expect(bed).toBeTruthy();
    // 戸は西寄り（x = 140〜940）。ベッドの外形の東の端が、東の壁から 20cm 以内
    const xs = itemCorners(bed, furnitureDims).map((p) => p.x);
    const ys = itemCorners(bed, furnitureDims).map((p) => p.y);
    const gaps = [Math.min(...xs), 3640 - Math.max(...xs), Math.min(...ys), 2730 - Math.max(...ys)].filter((v) => v < 200);
    expect(gaps.length).toBeGreaterThanOrEqual(2);
    expect(faultsOf(kids())).toEqual([]);
  });
  it('決まりを切ると、壁の真ん中（以前の形）', () => {
    g.__NO_BED_CORNER = true;
    const bed = itemsOf(kids()).find((i) => i.kind === 'bed')!;
    const xs = itemCorners(bed, furnitureDims).map((p) => p.x);
    const ys = itemCorners(bed, furnitureDims).map((p) => p.y);
    const gaps = [Math.min(...xs), 3640 - Math.max(...xs), Math.min(...ys), 2730 - Math.max(...ys)].filter((v) => v < 200);
    expect(gaps.length).toBe(1);
  });
  // 主寝室 4,550 × 3,640
  const main = () => house(floor(1, [room('b', '主寝室', 'bedroom', rect(0, 0, 4550, 3640))], box('b', 0, 0, 4550, 3640)));
  it('主寝室はベッドと枕元の台だけ（収納の箱を足さない）', () => {
    const kinds = itemsOf(main()).map((i) => i.kind);
    expect(kinds).toContain('bed');
    expect(kinds).not.toContain('cabinet');
  });
  it('決まりを切ると、向かいの壁にチェスト（以前の形）', () => {
    g.__NO_BED_NO_CHEST = true;
    expect(itemsOf(main()).map((i) => i.kind)).toContain('cabinet');
  });
});

describe('自動のキッチンで、隣の部屋からの戸をふさがない', () => {
  // LDK 7,280 × 4,550。キッチンの付く西の壁の北寄りに引戸
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 7280, 4550))], box('l', 0, 0, 7280, 4550), [
        { id: 'd', wallId: 'lw', kind: 'sliding', t0: 3400, t1: 4300, sill: 0, height: 2000 } as Opening,
      ]),
    );
  it('キッチンは戸に掛からない区間に収める', () => {
    expect(itemsOf(m()).some((i) => i.kind === 'kitchen')).toBe(true);
    expect(faultsOf(m()).filter((x) => x.itemKind === 'kitchen')).toEqual([]);
  });
  it('決まりを切ると、キッチンが戸の前に来る（以前の形）', () => {
    g.__NO_KITCHEN_DOOR = true;
    expect(faultsOf(m()).some((x) => x.itemKind === 'kitchen' && x.kind === 'door')).toBe(true);
  });
});

describe('図面の食卓が収まらない LDK で、置き直した食卓を図面のソファに押し付けない', () => {
  // LDK 6,370 × 5,460。図面のキッチン（Ⅱ型）が東の壁、図面の食卓がキッチンに食い込む（落ちる）、図面のソファが西寄りで東向き
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 6370, 5460))], box('l', 0, 0, 6370, 5460), [], [
        { id: 'pk', kind: 'kitchen', x: 6264, y: 3378, rot: 90, roomId: 'l', len: 3.23, kitchenType: 'two', fridge: 'none', d: 2.1 },
        { id: 'pd', kind: 'dining', x: 6370, y: 2061, rot: 90, roomId: 'l', w: 1.4 },
        { id: 'ps', kind: 'sofa', x: 1964, y: 3384, rot: 270, roomId: 'l', w: 1.91 },
      ]),
    );
  // 食卓の椅子の側（天板から 450 + 300）が、ソファの外形に掛かるか
  const crowd = (its: FurnitureItem[]) => {
    const d = its.find((i) => i.kind === 'dining');
    const sf = its.find((i) => i.kind === 'sofa')!;
    if (!d) return false;
    const pad = { ...d, w: (furnitureDims(d).w ?? 1.8) + 0 };
    const a = itemCorners(pad, (it) => ({ ...furnitureDims(it), d: furnitureDims(it).d + 0.6, v0: furnitureDims(it).v0 - 0.3 }));
    return overlapArea(a, itemCorners(sf, furnitureDims)) / 1e6 > 0.02;
  };
  it('ソファのすぐ脇（椅子を引けない所）に食卓を置かない', () => {
    expect(crowd(itemsOf(m()))).toBe(false);
  });
  it('決まりを切ると、ソファの背と壁の間に食卓が入る（以前の形）', () => {
    g.__NO_DINING_SOFA_GAP = true;
    expect(crowd(itemsOf(m()))).toBe(true);
  });
});

describe('図面の壁掛けテレビは、部屋の外形の外（階段の横の壁など）にあっても落とさない', () => {
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 7280, 4550))], box('l', 0, 0, 7280, 4550), [], [{ id: 'pt', kind: 'tv', x: 3000, y: -900, rot: 0, roomId: 'l', w: 1.8 }]),
    );
  it('図面の位置のまま置く', () => {
    const t = itemsOf(m()).find((i) => i.id === 'pt');
    expect(t && [t.x, t.y]).toEqual([3000, -900]);
  });
});

describe('浴室の鏡と浴槽', () => {
  // 1,820 × 1,820。西の壁の真ん中に戸。浴槽は戸の向かい（東）の壁へ、鏡は戸の上に掛けない
  const m = () =>
    house(
      floor(1, [room('b', 'ＵＢ', 'bath', rect(0, 0, 1820, 1820))], box('b', 0, 0, 1820, 1820), [
        { id: 'd', wallId: 'bw', kind: 'door', t0: 585, t1: 1235, sill: 0, height: 2000, swingSide: -1, hingeAtStart: true, leaf: 'fold' } as Opening,
      ]),
    );
  it('浴槽は戸の前をふさがず、鏡は戸のある壁に付けない', () => {
    expect(faultsOf(m()).filter((x) => x.itemKind === 'bath')).toEqual([]);
    const mr = itemsOf(m()).find((i) => i.kind === 'mirror');
    expect(mr).toBeTruthy();
    expect(mr!.x).toBeGreaterThan(300);
  });
  it('決まりを切ると、浴槽が戸の前か、鏡が戸の壁（以前の形）', () => {
    g.__NO_BATH_DOOR = true;
    const bad = faultsOf(m()).some((x) => x.itemKind === 'bath' && x.kind === 'door');
    const mr = itemsOf(m()).find((i) => i.kind === 'mirror');
    expect(bad || (mr != null && mr.x < 300)).toBe(true);
  });
});

describe('幅 1.5 間の居間（多目的室）', () => {
  // 1 階に LDK、2 階に 2,730 × 4,095（7 帖）の多目的室
  const m = () =>
    house(
      floor(1, [room('l', 'ＬＤＫ', 'ldk', rect(0, 0, 8190, 4550))], box('l', 0, 0, 8190, 4550)),
      floor(2, [room('t', '多目的室', 'living', rect(0, 0, 2730, 4095))], box('t', 0, 0, 2730, 4095)),
    );
  const up = (its: FurnitureItem[]) => its.filter((i) => i.roomId === 't');
  it('空室にせず、長い壁にテレビ、向かいの壁にソファ', () => {
    const its = up(itemsOf(m()));
    expect(its.some((i) => i.kind === 'sofa')).toBe(true);
    expect(its.some((i) => i.kind === 'tv')).toBe(true);
    expect(faultsOf(m())).toEqual([]);
  });
  it('決まりを切ると、何も置かれない（以前の形）', () => {
    g.__NO_LIVING_NARROW = true;
    expect(up(itemsOf(m())).some((i) => i.kind === 'sofa')).toBe(false);
  });
});
