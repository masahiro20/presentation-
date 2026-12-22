import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { sectionShots } from '../src/scene/shots';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Room, Wall } from '../src/core/types';
import { sectionPocheBands } from '../src/scene/building';
import { sectionBlankFace, sectionText, settleSection } from '../src/scene/sectionCut';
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
    const slab2 = bs.filter((b) => b.key === 'cut.face' && b.y1 > 3);
    expect(len(slab2)).toBeCloseTo(X / 1000, 2);
    // 下の階の天井（0.5 + 2.4 = 2.9 m）から 2 階の床（3.4 m）まで
    expect(slab2[0].y0).toBeCloseTo(2.9, 3);
    expect(slab2[0].y1).toBeCloseTo(3.395, 3);
  });

  it('吹抜の所は 2 階の床を閉じない。車庫は土間の高さまで', () => {
    const bs = sectionPocheBands(house({ void: true, garage: true }), sec);
    const slab2 = bs.filter((b) => b.key === 'cut.face' && b.y1 > 3);
    expect(len(slab2)).toBeCloseTo((X - 1820) / 1000, 2);
    const g = bs.filter((b) => b.key === 'ext.foundation' && b.y1 < 0.1);
    expect(len(g)).toBeCloseTo(1.82, 2);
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
