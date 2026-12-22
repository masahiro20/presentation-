import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { sectionShots } from '../src/scene/shots';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Room, Wall } from '../src/core/types';
import { buildSectionFigures, buildSectionRoofBand, SECTION_FIGURE_HEIGHT, SECTION_ROOF_T, sectionFigures, sectionPocheBands } from '../src/scene/building';
import { buildFurniture } from '../src/scene/furniture';
import { verticalClip } from '../src/scene/meshBuilder';
import { sectionBlankFace, sectionRooms, sectionShowpiece, sectionText, settleSection, showpieceSection, SHOWPIECE_WORTH } from '../src/scene/sectionCut';
import { sectionAlongWalls } from '../src/scene/shotRepair';

const X = 7280;
const Y = 5460;
const box = [
  { x: 0, y: 0 },
  { x: X, y: 0 },
  { x: X, y: Y },
  { x: 0, y: Y },
];
function walls(): Wall[] {
  return box.map((a, i) => ({ id: `W${i + 1}`, a, b: box[(i + 1) % 4], thickness: 160, exterior: true }) as Wall);
}
function floor(level: number, elevation: number, rooms: Room[]): Floor {
  return { level, elevation, height: 2900, ceilingHeight: 2400, walls: walls(), openings: [], rooms, stairs: [], outline: [box] } as unknown as Floor;
}
const room = (id: string, name: string, type: string, polygon = box): Room => ({ id, name, type, polygon, area: 1, labelPos: { x: 0, y: 0 } }) as unknown as Room;
/** 総 2 階の箱。void = 2 階の西の 1,820 を吹抜にする */
function house(o: { void?: boolean; garage?: boolean } = {}): BuildingModel {
  const west = [
    { x: 0, y: 0 },
    { x: 1820, y: 0 },
    { x: 1820, y: Y },
    { x: 0, y: Y },
  ];
  const east = [
    { x: 1820, y: 0 },
    { x: X, y: 0 },
    { x: X, y: Y },
    { x: 1820, y: Y },
  ];
  const f1 = floor(1, 500, o.garage ? [room('G', '車庫', 'garage', west), room('L', 'LDK', 'ldk', east)] : [room('L', 'LDK', 'ldk')]);
  const f2 = floor(2, 3400, o.void ? [room('V', '吹抜', 'void', west), room('B', '寝室', 'bedroom', east)] : [room('B', '寝室', 'bedroom')]);
  return { name: 't', floors: [f1, f2], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
}
/** 南北に走る切断面ではなく、東西に走る面（y = 2.73 m で切る。n = +z） */
const sec = { nx: 0, nz: 1, d: 2.73 };
const len = (bs: { t0: number; t1: number }[]) => +bs.reduce((s, b) => s + b.t1 - b.t0, 0).toFixed(3);

describe('断面パースの切り口（床・基礎）', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_POCHE?: boolean }).__NO_SECTION_POCHE;
  });

  it('1 階の床下は地面から床まで基礎で閉じ、2 階の床は下の階の天井から床まで白い切り口で閉じる', () => {
    const bs = sectionPocheBands(house(), sec);
    const fnd = bs.filter((b) => b.key === 'ext.foundation');
    expect(len(fnd)).toBeCloseTo(X / 1000, 2);
    expect(Math.min(...fnd.map((b) => b.y0))).toBeLessThanOrEqual(0);
    expect(Math.max(...fnd.map((b) => b.y1))).toBeCloseTo(0.5 - 0.24, 3);
    const slab2 = bs.filter((b) => b.key === 'cut.face' && b.y1 > 3 && b.y1 < 5);
    expect(len(slab2)).toBeCloseTo(X / 1000, 2);
    // 下の階の天井（0.5 + 2.4 = 2.9 m）から 2 階の床（3.4 m）まで
    expect(slab2[0].y0).toBeCloseTo(2.9, 3);
    expect(slab2[0].y1).toBeCloseTo(3.395, 3);
  });

  it('吹抜の所は 2 階の床を閉じない。車庫は土間の高さまで', () => {
    const bs = sectionPocheBands(house({ void: true, garage: true }), sec);
    const slab2 = bs.filter((b) => b.key === 'cut.face' && b.y1 > 3 && b.y1 < 5);
    expect(len(slab2)).toBeCloseTo((X - 1820) / 1000, 2);
    const g = bs.filter((b) => b.key === 'ext.foundation' && b.y1 < 0.1);
    expect(len(g)).toBeCloseTo(1.82, 2);
  });

  it('最上階の天井の高さに、天井の切り口を張る。上に階が載る所・吹抜の下には張らない', () => {
    const ceil = (m: BuildingModel) => sectionPocheBands(m, sec).filter((b) => b.key === 'cut.face' && Math.abs(b.y1 - b.y0 - 0.1) < 1e-6);
    const top = ceil(house());
    // 2 階（床 3.4 m）の天井 = 5.8 m。1 階は上に 2 階が載るので張らない
    expect(len(top)).toBeCloseTo(X / 1000, 2);
    expect(top.every((b) => Math.abs(b.y0 - 5.8) < 1e-6)).toBe(true);
    // 2 階の吹抜の上にも天井がある（3D と同じ）。吹抜の下の 1 階には張らない
    const v = ceil(house({ void: true }));
    expect(len(v)).toBeCloseTo(X / 1000, 2);
    expect(v.every((b) => b.y0 > 5)).toBe(true);
    // 部屋ごとの天井高に合わせる
    const hi = house();
    (hi.floors[1].rooms[0] as { ceilingHeight?: number }).ceilingHeight = 2700;
    expect(ceil(hi)[0].y0).toBeCloseTo(6.1, 3);
    // 平屋の部分（上に階が無い）にも張る
    const one = house();
    one.floors = [one.floors[0]];
    expect(ceil(one)[0].y0).toBeCloseTo(2.9, 3);
    (globalThis as { __NO_SECTION_CEILING?: boolean }).__NO_SECTION_CEILING = true;
    try {
      expect(ceil(house())).toEqual([]);
    } finally {
      delete (globalThis as { __NO_SECTION_CEILING?: boolean }).__NO_SECTION_CEILING;
    }
  });

  it('切ると、以前の見え方（床の切り口を閉じない）に戻る', () => {
    (globalThis as { __NO_SECTION_POCHE?: boolean }).__NO_SECTION_POCHE = true;
    expect(sectionPocheBands(house(), sec)).toEqual([]);
  });
});

/** 平屋の箱に、南北に走る間仕切り（x = 3,640）を 1 枚。西 = LDK、東 = 寝室 */
function split(): BuildingModel {
  const m = house();
  const f = m.floors[0];
  f.walls.push({ id: 'M', a: { x: 3640, y: 0 }, b: { x: 3640, y: Y }, thickness: 120, exterior: false } as Wall);
  f.rooms = [
    room('L', 'LDK', 'ldk', [{ x: 0, y: 0 }, { x: 3640, y: 0 }, { x: 3640, y: Y }, { x: 0, y: Y }]),
    room('B', '寝室', 'bedroom', [{ x: 3640, y: 0 }, { x: X, y: 0 }, { x: X, y: Y }, { x: 3640, y: Y }]),
  ];
  m.floors = [f];
  return m;
}
const ns = { nx: 1, nz: 0 };

describe('断面パースの切る位置', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_SETTLE?: boolean }).__NO_SECTION_SETTLE;
    delete (globalThis as { __NO_SECTION_TEXT?: boolean }).__NO_SECTION_TEXT;
  });

  it('間仕切りの芯の上で切る位置は、壁に掛からない所へずらす（すぐ奥に壁の面が立たない側）', () => {
    const m = split();
    expect(sectionAlongWalls(m, { ...ns, d: 3.64 })).toBeGreaterThan(0);
    const d = settleSection(m, ns, 3.64, 2.5, 4.8);
    expect(d).not.toBe(3.64);
    expect(sectionAlongWalls(m, { ...ns, d })).toBe(0);
    expect(sectionBlankFace(m, { ...ns, d })).toBe(0);
  });

  it('壁から離れた良い位置は動かさない', () => {
    expect(settleSection(split(), ns, 2.0, 1, 3)).toBe(2.0);
  });

  it('すぐ奥（0.35m 以内）に平行な壁が立つ位置は、奥行きの見える所へずらす', () => {
    const m = split();
    // n = +x がカメラ側。d = 3.75 で切ると、残る側（西）のすぐ奥 0.05m に間仕切りの面が立つ
    expect(sectionBlankFace(m, { ...ns, d: 3.75 })).toBeGreaterThan(0);
    const d = settleSection(m, ns, 3.75, 2.5, 4.8);
    expect(sectionBlankFace(m, { ...ns, d })).toBe(0);
    expect(sectionAlongWalls(m, { ...ns, d })).toBe(0);
  });

  it('切ると、以前の位置のまま', () => {
    (globalThis as { __NO_SECTION_SETTLE?: boolean }).__NO_SECTION_SETTLE = true;
    expect(settleSection(split(), ns, 3.64, 2.5, 4.8)).toBe(3.64);
  });
});

describe('断面パースの説明文', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_TEXT?: boolean }).__NO_SECTION_TEXT;
  });

  it('実際に切った部屋の名前で組む（LDK を通らない断面に LDK と書かない）', () => {
    const m = split();
    const east = sectionText(m, { ...ns, d: 5.5 }, 'section-2', [])!;
    expect(east.caption).toContain('寝室');
    expect(east.caption).not.toContain('LDK');
    const west = sectionText(m, { ...ns, d: 1.5 }, 'section-2', [])!;
    expect(west.caption).toContain('LDK');
    expect(west.title).toBe('断面パース（直交方向）');
  });

  it('階段を通るときだけ「階段まわり」と書く', () => {
    const m = house();
    const st = { minX: 5000, maxX: 7000, minY: 0, maxY: 1820 };
    const on = sectionText(m, { ...ns, d: 6.0 }, 'section-1', [st])!;
    expect(on.title).toBe('断面パース（階段まわり）');
    expect(on.caption).toMatch(/^階段と、/);
    const off = sectionText(m, { ...ns, d: 2.0 }, 'section-1', [st])!;
    expect(off.title).toBe('断面パース');
    expect(off.caption).not.toContain('階段');
    expect(off.caption).toContain('1階のLDK');
  });

  it('切ると、決まり文のまま（null）', () => {
    (globalThis as { __NO_SECTION_TEXT?: boolean }).__NO_SECTION_TEXT = true;
    expect(sectionText(split(), { ...ns, d: 1.5 }, 'section-2', [])).toBeNull();
  });
});

describe('立てていない階段', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_SKIP_UNBUILT?: boolean }).__NO_SECTION_SKIP_UNBUILT;
  });
  it('行き先の階が無く立てていない階段では「階段まわり」の断面を出さない', () => {
    const m = split();
    m.floors[0].stairs = [{ id: 'S', minX: 4000, maxX: 4910, minY: 0, maxY: 2730, kind: 'straight', entry: 's', goesUp: true } as never];
    const meta = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).meta;
    const road = new THREE.Vector3(0, 0, 1);
    expect(sectionShots(m, meta, road)[0].title).toBe('断面パース');
    (globalThis as { __NO_SECTION_SKIP_UNBUILT?: boolean }).__NO_SECTION_SKIP_UNBUILT = true;
    expect(sectionShots(m, meta, road)[0].title).toBe('断面パース（階段まわり）');
  });
});

describe('断面パースの見せ場（主室・吹抜を通る位置へ移す）', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_SHOWPIECE?: boolean }).__NO_SECTION_SHOWPIECE;
  });

  it('主室を通らない断面は、主室を長く通る位置へ移す', () => {
    const m = split();
    // d = 5.5 は東の寝室だけを切る
    expect(sectionShowpiece(m, { ...ns, d: 5.5 })).toBe(0);
    const d = showpieceSection(m, ns, 5.5, 0.9, X / 1000 - 0.9);
    expect(d).toBeLessThan(3.64);
    expect(sectionShowpiece(m, { ...ns, d })).toBeGreaterThanOrEqual(SHOWPIECE_WORTH);
    expect(sectionAlongWalls(m, { ...ns, d })).toBe(0);
    expect(sectionBlankFace(m, { ...ns, d })).toBe(0);
  });

  it('もう主室を通っている断面は動かさない', () => {
    expect(showpieceSection(split(), ns, 1.5, 0.9, X / 1000 - 0.9)).toBe(1.5);
  });

  it('主室の無い家は動かさない', () => {
    const m = split();
    m.floors[0].rooms.forEach((r) => ((r as { type: string }).type = 'bedroom'));
    expect(showpieceSection(m, ns, 5.5, 0.9, X / 1000 - 0.9)).toBe(5.5);
  });

  it('吹抜は半分の重みで数える。小さな「リビング」扱いの部屋だけでは見せ場にしない', () => {
    const v = house({ void: true });
    // x = 1.0 は 1 階の LDK（奥行き 5.46）と 2 階の吹抜（5.46 の半分）
    expect(sectionShowpiece(v, { ...ns, d: 1.0 })).toBeCloseTo(Y / 1000 + Y / 2000, 1);
    const m = split();
    (m.floors[0].rooms[0] as { area: number }).area = 30;
    (m.floors[0].rooms[1] as { type: string; area: number }).type = 'living';
    (m.floors[0].rooms[1] as { area: number }).area = 10;
    expect(sectionShowpiece(m, { ...ns, d: 5.5 })).toBe(0);
  });

  it('カットでは、直交方向の断面が主室を通る。切ると以前の位置（建物の真ん中）', () => {
    // 北半分 = LDK、南半分 = 寝室（東西に走る間仕切り y = 2,730 の北 910 に寄せた LDK は真ん中の断面に掛からない）
    const m = house();
    const f = m.floors[0];
    m.floors = [f];
    const yw = 1820;
    f.walls.push({ id: 'M', a: { x: 0, y: yw }, b: { x: X, y: yw }, thickness: 120, exterior: false } as Wall);
    f.rooms = [
      room('L', 'LDK', 'ldk', [{ x: 0, y: 0 }, { x: X, y: 0 }, { x: X, y: yw }, { x: 0, y: yw }]),
      room('B', '寝室', 'bedroom', [{ x: 0, y: yw }, { x: X, y: yw }, { x: X, y: Y }, { x: 0, y: Y }]),
    ];
    const meta = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).meta;
    // 道路 = 東。1 枚目（階段なし）は東西に見る面、2 枚目は南北に並ぶ部屋を横に切る面（y = 一定）
    const road = new THREE.Vector3(1, 0, 0);
    const s2 = sectionShots(m, meta, road)[1];
    expect(Math.abs(s2.section!.nz)).toBeCloseTo(1, 3);
    expect(sectionShowpiece(m, s2.section!)).toBeGreaterThanOrEqual(SHOWPIECE_WORTH);
    expect(s2.caption).toContain('LDK');
    (globalThis as { __NO_SECTION_SHOWPIECE?: boolean }).__NO_SECTION_SHOWPIECE = true;
    const old = sectionShots(m, meta, road)[1];
    expect(sectionShowpiece(m, old.section!)).toBe(0);
    expect(old.caption).not.toContain('LDK');
  });
});

describe('断面パースに立たせる人の影絵（大きさの手がかり）', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_FIGURE?: boolean }).__NO_SECTION_FIGURE;
    delete (globalThis as { __NO_SECTION_FIGURE_SHOW?: boolean }).__NO_SECTION_FIGURE_SHOW;
  });

  it('キッチン・テレビの前には立たせない（奥 5m まで）。空いた所が無い階には立たせず、ほかの階に立つ', () => {
    // 切断面（z = 2.73）の 2.2m 奥の壁ぎわに、x = 0.5〜4.5 のキッチン（画面では影絵のすぐ後ろに写る）
    const k = { level: 1, minX: 0.5, maxX: 4.5, minZ: 0.1, maxZ: 0.5, show: true };
    const lv1 = (o: (typeof k)[]) => sectionFigures(house(), sec, o).find((f) => f.level === 1);
    expect(-lv1([k])!.t).toBeGreaterThanOrEqual(4.5 + 0.3 - 1e-6);
    expect(sectionFigures(house(), sec, [{ ...k, minX: 0, maxX: X / 1000 }]).map((f) => f.level)).toEqual([2]);
    // どの階にも立てなくなるときは、大きさの手がかりを残す
    const one = house();
    one.floors = [one.floors[0]];
    expect(sectionFigures(one, sec, [{ ...k, minX: 0, maxX: X / 1000 }])).toHaveLength(1);
    (globalThis as { __NO_SECTION_FIGURE_SHOW?: boolean }).__NO_SECTION_FIGURE_SHOW = true;
    expect(lv1([k])!.t).toBe(sectionFigures(house(), sec)[0].t);
  });

  it('階ごとに 1 人、床の上・壁の切り口から 0.5m 以上離れた所に立つ', () => {
    const fs = sectionFigures(house(), sec);
    expect(fs.map((f) => f.level)).toEqual([1, 2]);
    // n = +z なので、切断線の向きは −x（t = −x）
    for (const f of fs) {
      expect(-f.t).toBeGreaterThanOrEqual(0.5);
      expect(-f.t).toBeLessThanOrEqual(X / 1000 - 0.5);
    }
    expect(fs[0].y).toBeCloseTo(0.495, 3);
    expect(fs[1].y).toBeCloseTo(3.395, 3);
    expect(SECTION_FIGURE_HEIGHT).toBeLessThan(2.4 - 0.5);
  });

  it('吹抜・階段の範囲・車庫には立たせない', () => {
    const m = house({ void: true, garage: true });
    m.floors[0].stairs = [{ id: 'S', minX: 2400, maxX: 3400, minY: 1800, maxY: 3600, kind: 'straight', entry: 's', goesUp: true } as never];
    const fs = sectionFigures(m, sec);
    for (const f of fs) expect(-f.t).toBeGreaterThan(1.82 + 0.5 - 1e-6);
    const f1 = fs.find((f) => f.level === 1)!;
    expect(-f1.t < 2.4 - 0.3 + 1e-6 || -f1.t > 3.4 + 0.3 - 1e-6).toBe(true);
  });

  it('水まわり・収納だけを切る階には立たせない', () => {
    const m = house();
    (m.floors[1].rooms[0] as { type: string }).type = 'storage';
    expect(sectionFigures(m, sec).map((f) => f.level)).toEqual([1]);
  });

  it('切断面のすぐ奥の家具に重ならない所に立つ。空いた所が無ければ立たせない', () => {
    const m = house();
    m.floors = [m.floors[0]];
    // 切断面（z = 2.73）のすぐ奥（z = 2.0〜2.6）に、x = 0.5〜4.5 の家具
    const sofa = { level: 1, minX: 0.5, maxX: 4.5, minZ: 2.0, maxZ: 2.6 };
    const [f] = sectionFigures(m, sec, [sofa]);
    expect(-f.t).toBeGreaterThanOrEqual(4.5 + 0.3 - 1e-6);
    // 切断面から 2m より奥の家具・別の階の家具は気にしない
    const free = sectionFigures(m, sec)[0].t;
    expect(sectionFigures(m, sec, [{ ...sofa, minZ: 0.1, maxZ: 0.6 }])[0].t).toBe(free);
    // 0.9〜2m の奥の家具も避ける（画面では影絵に重なって見える）。そこしか無ければ、その前に立つ
    expect(-sectionFigures(m, sec, [{ ...sofa, minZ: 1.0, maxZ: 1.6 }])[0].t).toBeGreaterThanOrEqual(4.5 + 0.3 - 1e-6);
    expect(sectionFigures(m, sec, [{ ...sofa, minX: 0, maxX: X / 1000, minZ: 1.0, maxZ: 1.6 }])[0].t).toBe(free);
    expect(sectionFigures(m, sec, [{ ...sofa, level: 2 }])[0].t).toBe(free);
    expect(sectionFigures(m, sec, [{ ...sofa, minX: 0, maxX: X / 1000 }])).toEqual([]);
  });

  it('影絵の立体は断面だけ。切ると作らない。輪切りには作らない', () => {
    const clip = verticalClip(sec.nx, sec.nz, sec.d);
    expect(buildSectionFigures(house(), clip).has('cut.figure')).toBe(true);
    expect(buildSectionFigures(house(), { n: new THREE.Vector3(0, 1, 0), d: 1.7, capKey: 'cut.face' }).isEmpty()).toBe(true);
    (globalThis as { __NO_SECTION_FIGURE?: boolean }).__NO_SECTION_FIGURE = true;
    expect(sectionFigures(house(), sec)).toEqual([]);
    expect(buildSectionFigures(house(), clip).isEmpty()).toBe(true);
  });
});

describe('断面で切った家具の切り口', () => {
  afterEach(() => {
    delete (globalThis as { __NO_SECTION_FURN_CAP?: boolean }).__NO_SECTION_FURN_CAP;
  });
  it('断面では家具の素材で閉じる（白い切り口にしない）。輪切りは以前のまま', () => {
    const clip = verticalClip(sec.nx, sec.nz, sec.d);
    expect(buildFurniture(house(), { clip }).mb.capSelf).toBe(true);
    expect(buildFurniture(house(), { cut: { level: 1, y: 1.7 } }).mb.capSelf).toBe(false);
    (globalThis as { __NO_SECTION_FURN_CAP?: boolean }).__NO_SECTION_FURN_CAP = true;
    expect(buildFurniture(house(), { clip }).mb.capSelf).toBe(false);
  });
});

describe('断面パースの説明文（室名の整え）', () => {
  it('室名の末尾のかっこ書きを落として、同じ部屋を 2 回書かない', () => {
    const m = split();
    (m.floors[0].rooms[0] as { name: string }).name = 'LDK（リビング側）';
    const k = room('K', 'LDK（キッチン側）', 'ldk', [{ x: 0, y: 0 }, { x: 3640, y: 0 }, { x: 3640, y: 2000 }, { x: 0, y: 2000 }]);
    (m.floors[0].rooms[0] as { polygon: unknown }).polygon = [{ x: 0, y: 2000 }, { x: 3640, y: 2000 }, { x: 3640, y: Y }, { x: 0, y: Y }];
    m.floors[0].rooms.push(k);
    expect(sectionRooms(m, { ...ns, d: 1.5 })[0].names).toEqual(['LDK']);
  });

  it('居室を切っている階では、玄関・ホールを書かない。玄関・ホールだけの階は書く', () => {
    const m = split();
    (m.floors[0].rooms[1] as { type: string; name: string }).type = 'hall';
    (m.floors[0].rooms[1] as { name: string }).name = 'ホール';
    // 東西に切る（y = 2.73）: 西の LDK と東のホールの両方を通る
    expect(sectionRooms(m, sec)[0].names).toEqual(['LDK']);
    // 南北に切る（x = 5.5）: ホールだけ
    expect(sectionRooms(m, { ...ns, d: 5.5 })[0].names).toEqual(['ホール']);
    (globalThis as { __NO_SECTION_TEXT_SHORT?: boolean }).__NO_SECTION_TEXT_SHORT = true;
    try {
      expect(sectionRooms(m, sec)[0].names.sort()).toEqual(['LDK', 'ホール'].sort());
    } finally {
      delete (globalThis as { __NO_SECTION_TEXT_SHORT?: boolean }).__NO_SECTION_TEXT_SHORT;
    }
  });

  it('3 階建て以上は、階ごとに 2 室まで', () => {
    const m = house();
    const third = (lv: number, el: number) => {
      const f = floor(lv, el, []);
      f.rooms = [0, 1, 2].map((i) => room(`R${lv}${i}`, `部屋${i}`, 'bedroom', [{ x: 0, y: i * 1820 }, { x: X, y: i * 1820 }, { x: X, y: (i + 1) * 1820 }, { x: 0, y: (i + 1) * 1820 }]));
      return f;
    };
    m.floors = [third(1, 500), third(2, 3400), third(3, 6300)];
    expect(sectionRooms(m, { ...ns, d: 3 }).every((r) => r.names.length === 2)).toBe(true);
    m.floors = m.floors.slice(0, 2);
    expect(sectionRooms(m, { ...ns, d: 3 }).every((r) => r.names.length === 3)).toBe(true);
  });
});

describe('断面で切った屋根の切り口', () => {
  const g = globalThis as { __NO_SECTION_ROOF_BAND?: boolean };
  afterEach(() => {
    delete g.__NO_SECTION_ROOF_BAND;
  });
  /** 東西に下る片流れ（x = 0 で高さ 6.5、x = 7.28 で 5.5）と、離れた下屋（高さ 3）、下を向いた軒裏 */
  const roof = () => {
    const root = new THREE.Group();
    const add = (pts: number[], key: string) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo);
      m.userData.matKey = key;
      root.add(m);
    };
    const slab = (x0: number, y0: number, x1: number, y1: number, up = true) => {
      const a = [x0, y0, 0];
      const b = [x0, y0, 5.46];
      const c = [x1, y1, 5.46];
      const d = [x1, y1, 0];
      return up ? [...a, ...b, ...c, ...a, ...c, ...d] : [...a, ...c, ...b, ...a, ...d, ...c];
    };
    add(slab(0, 6.5, 7.28, 5.5), 'ext.roof');
    add(slab(0, 6.4, 7.28, 5.4, false), 'ext.roof');
    add(slab(8, 3, 9, 3), 'ext.roof');
    add(slab(0, 9, 7.28, 9), 'ext.wall');
    return root;
  };
  const verts = (mb: ReturnType<typeof buildSectionRoofBand>) => {
    const out: THREE.Vector3[] = [];
    for (const m of mb.build(() => new THREE.MeshBasicMaterial()).children as THREE.Mesh[]) {
      const p = m.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(p, i));
    }
    return out;
  };
  it('屋根の上の面に沿って、厚み 160 の切り口の帯を張る（離れた下屋とはつながない。壁・軒裏には張らない）', () => {
    const vs = verts(buildSectionRoofBand(roof(), verticalClip(sec.nx, sec.nz, sec.d)));
    expect(vs.length).toBeGreaterThan(0);
    for (const v of vs) {
      expect(v.z).toBeCloseTo(sec.d, 1);
      const top = v.x < 7.5 ? 6.5 - v.x / 7.28 : 3;
      const dy = top - v.y;
      expect(Math.min(Math.abs(dy), Math.abs(dy - SECTION_ROOF_T))).toBeLessThan(0.01);
    }
    expect(vs.some((v) => v.x < 0.01)).toBe(true);
    expect(vs.some((v) => v.x > 8.9)).toBe(true);
    expect(vs.some((v) => v.x > 7.3 && v.x < 7.99)).toBe(false);
  });
  it('輪切りには張らない。切ると張らない', () => {
    expect(buildSectionRoofBand(roof(), { n: new THREE.Vector3(0, 1, 0), d: 1.7, capKey: 'cut.face' }).isEmpty()).toBe(true);
    g.__NO_SECTION_ROOF_BAND = true;
    expect(buildSectionRoofBand(roof(), verticalClip(sec.nx, sec.nz, sec.d)).isEmpty()).toBe(true);
  });
});
