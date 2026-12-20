// 室内の戸の仕上げ（クロスになじむ戸・木の戸・ガラスの戸・すりガラスの戸）を、戸 1 枚ごとに選ぶ。
//  - 仕上げは戸の種類（開き戸・引戸）と独立した属性（Opening.finish）。選んでいない戸は今までの決まりのまま
//  - まとめて変える（この部屋の戸・家じゅうの戸）: 浴室の戸は変えない。ガラスにするときは、トイレ・洗面・収納の戸も変えない
//  - 方眼の作り直し・同じ図面の読み直しで、選んだ仕上げが同じ位置の戸に残る
//  - 写真仕上げの説明文は、写っている戸の仕上げごとに色と素材を固定する
// 合成した 1 階だけの間取り（LDK ｜ ホール ｜ 寝室・トイレ・収納）で確かめる。
import { describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { DOOR_FINISH_KEYS, doorFrameSpec, doorWoodSpec, finishLeaf, finishPull, jambKeyFor, registerDoorFinishMaterials, slideLeafWidth } from '../src/scene/doorFinish';
import { MeshBuilder, V } from '../src/scene/meshBuilder';
import { DEFAULT_DESIGN, exteriorById, interiorById } from '../src/styles/presets';
import { BUILDER_SPECS, effectiveOpening } from '../src/styles/spec';
import { applyOpeningKind, setDoorLeaf } from '../src/core/openings';
import {
  DOOR_FINISHES,
  DOOR_FINISH_LABEL,
  applyDoorFinish,
  bulkKeepWhy,
  carryDoorFinish,
  carryDoorFinishes,
  countDoorsToApply,
  doorFinishNote,
  doorFinishSummary,
  doorLookOf,
  doorLooksOfRoom,
  doorSides,
  doorsInScope,
  ldkEntryPair,
  setDoorFinish,
  takesDoorFinish,
} from '../src/core/doorFinish';
import { interiorLock } from '../src/app/cutWords';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, name = id): Room => ({ id, name, type, polygon: rect(x0, y0, x1, y1), labelPos: P((x0 + x1) / 2, (y0 + y1) / 2), area: ((x1 - x0) * (y1 - y0)) / 1e6 });
const wall = (id: string, a: Vec2, b: Vec2, exterior = false): Wall => ({ id, a, b, thickness: exterior ? 150 : 120, exterior, ...(exterior ? { outsideSign: 1 as const } : {}) });
const op = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number, extra: Partial<Opening> = {}): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, hingeAtStart: true, swingSide: 1, ...extra });

/** LDK（左）｜ ホール（中）｜ 寝室・トイレ・収納（右）。戸: LDK⇔ホールの引戸、ホール⇔寝室の開き戸、ホール⇔トイレの開き戸、ホール⇔収納の引戸、寝室⇔浴室の開き戸 */
function floor(): Floor {
  const o = rect(0, 0, 9000, 7500);
  return {
    level: 1,
    elevation: 500,
    height: 2900,
    ceilingHeight: 2400,
    outline: [o],
    rooms: [
      room('ldk', 'ldk', 0, 0, 4500, 7500, 'LDK'),
      room('hall', 'hall', 4500, 0, 6000, 7500, 'ホール'),
      room('bed', 'bedroom', 6000, 0, 9000, 3000, '寝室'),
      room('wc', 'toilet', 6000, 3000, 9000, 4500, 'トイレ'),
      room('cl', 'closet', 6000, 4500, 9000, 6000, '収納'),
      room('ub', 'bath', 6000, 6000, 9000, 7500, 'ＵＢ'),
    ],
    stairs: [],
    walls: [
      wall('n', o[0], o[1], true),
      wall('e', o[1], o[2], true),
      wall('s', o[2], o[3], true),
      wall('w', o[3], o[0], true),
      wall('a', P(4500, 0), P(4500, 7500)),
      wall('b', P(6000, 0), P(6000, 7500)),
      wall('c', P(6000, 3000), P(9000, 3000)),
      wall('d', P(6000, 4500), P(9000, 4500)),
      wall('e2', P(6000, 6000), P(9000, 6000)),
    ],
    openings: [
      op('ldk-hall', 'a', 'sliding', 2000, 2830),
      op('hall-bed', 'b', 'door', 1000, 1780),
      op('hall-wc', 'b', 'door', 3400, 4100),
      op('hall-cl', 'b', 'sliding', 4800, 5600),
      op('hall-ub', 'b', 'door', 6400, 7100),
      op('entrance', 'n', 'entrance', 4900, 5800, { height: 2300 }),
      op('service', 'e', 'door', 800, 1500, { service: true }),
      op('win', 'w', 'window', 2000, 3690, { sill: 900, height: 1100 }),
      op('pass', 'a', 'open', 5000, 6000),
    ],
  };
}
const model = (f = floor()): BuildingModel => ({ name: 't', floors: [f], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } });
const byId = (f: Floor, id: string) => f.openings.find((o) => o.id === id)!;

describe('戸の仕上げ: どの戸に付けられるか・選んでいない戸の決まり', () => {
  it('室内の開き戸・引戸だけ（玄関ドア・勝手口・窓・戸なしの開口は対象外）', () => {
    const f = floor();
    expect(f.openings.filter((o) => takesDoorFinish(f, o)).map((o) => o.id)).toEqual(['ldk-hall', 'hall-bed', 'hall-wc', 'hall-cl', 'hall-ub']);
  });

  it('戸の両側の部屋が分かる', () => {
    const f = floor();
    const s = doorSides(f, byId(f, 'ldk-hall'));
    expect([s.plus?.id, s.minus?.id].sort()).toEqual(['hall', 'ldk']);
  });

  it('選んでいない戸: LDK とホールの間だけガラスの戸、ほかは板の戸。木の見切りのテイストは LDK の入口も板の戸', () => {
    const f = floor();
    expect(doorLookOf(f, byId(f, 'ldk-hall'))).toBe('glass');
    expect(doorLookOf(f, byId(f, 'hall-bed'))).toBe('flat');
    expect(doorLookOf(f, byId(f, 'ldk-hall'), { woodTrim: true })).toBe('flat');
    expect(ldkEntryPair('ldk', 'hall')).toBe(true);
    expect(ldkEntryPair('entrance', 'living')).toBe(true);
    expect(ldkEntryPair('ldk', 'bedroom')).toBe(false);
    expect(ldkEntryPair('hall', 'bedroom')).toBe(false);
    expect(ldkEntryPair(undefined, 'ldk')).toBe(false);
  });

  it('選んだ仕上げが、決まりより優先（木の見切りのテイストでも、選べばガラスの戸）', () => {
    const f = floor();
    setDoorFinish(byId(f, 'ldk-hall'), 'wood');
    expect(doorLookOf(f, byId(f, 'ldk-hall'))).toBe('wood');
    setDoorFinish(byId(f, 'hall-bed'), 'glass');
    expect(doorLookOf(f, byId(f, 'hall-bed'), { woodTrim: true })).toBe('glass');
    setDoorFinish(byId(f, 'ldk-hall'), null);
    expect(byId(f, 'ldk-hall').finish).toBeUndefined();
    expect(doorLookOf(f, byId(f, 'ldk-hall'))).toBe('glass');
  });

  it('言葉は、お客様にも通じる言い方', () => {
    expect(DOOR_FINISHES.map((k) => DOOR_FINISH_LABEL[k])).toEqual(['クロスになじむ戸', '木の戸', 'ガラスの戸', 'すりガラスの戸']);
  });
});

describe('戸の仕上げ: まとめて変える', () => {
  it('この部屋の戸: その部屋に面した戸だけ', () => {
    const f = floor();
    expect(doorsInScope([f], { kind: 'room', level: 1, roomId: 'ldk' }).map((d) => d.o.id)).toEqual(['ldk-hall']);
    expect(doorsInScope([f], { kind: 'room', level: 1, roomId: 'hall' }).map((d) => d.o.id)).toEqual(['ldk-hall', 'hall-bed', 'hall-wc', 'hall-cl', 'hall-ub']);
    expect(doorsInScope([f], { kind: 'room', level: 2, roomId: 'hall' })).toEqual([]);
  });

  it('家じゅうを木の戸に: 浴室（ユニットバス）の戸だけはそのまま', () => {
    const f = floor();
    expect(countDoorsToApply([f], { kind: 'house' }, 'wood')).toBe(4);
    const r = applyDoorFinish([f], { kind: 'house' }, 'wood');
    expect(r).toMatchObject({ changed: 4, kept: 1, why: { unit: 1, outside: 0, private: 0 } });
    expect(f.openings.filter((o) => o.finish === 'wood').map((o) => o.id)).toEqual(['ldk-hall', 'hall-bed', 'hall-wc', 'hall-cl']);
    expect(byId(f, 'hall-ub').finish).toBeUndefined();
    // 玄関ドア・勝手口・窓には付かない
    for (const id of ['entrance', 'service', 'win', 'pass']) expect(byId(f, id).finish).toBeUndefined();
    expect(doorFinishSummary([f])).toBe('木の戸 4 枚');
    expect(doorFinishNote([f])).toBe('戸ごとの指定: 木の戸 4 枚');
  });

  it('家じゅうをガラスの戸に: トイレ・収納・浴室の戸は変えない（中が見えるため）。1 枚ずつなら選べる', () => {
    const f = floor();
    expect(countDoorsToApply([f], { kind: 'house' }, 'glass')).toBe(2);
    const r = applyDoorFinish([f], { kind: 'house' }, 'glass');
    expect(r).toMatchObject({ changed: 2, kept: 3, why: { unit: 1, private: 2 } });
    expect(f.openings.filter((o) => o.finish === 'glass').map((o) => o.id)).toEqual(['ldk-hall', 'hall-bed']);
    setDoorFinish(byId(f, 'hall-cl'), 'frosted');
    expect(doorLookOf(f, byId(f, 'hall-cl'))).toBe('frosted');
    expect(doorFinishSummary([f])).toBe('ガラスの戸 2 枚・すりガラスの戸 1 枚');
  });

  it('おまかせに戻す（まとめて）', () => {
    const f = floor();
    applyDoorFinish([f], { kind: 'house' }, 'wood');
    const r = applyDoorFinish([f], { kind: 'room', level: 1, roomId: 'hall' }, null);
    expect(r.changed).toBe(4);
    expect(f.openings.some((o) => o.finish)).toBe(false);
    expect(doorFinishNote([f])).toBe('');
    expect(doorFinishNote(undefined)).toBe('');
  });
});

describe('戸の仕上げ: 種類を変える・作り直す・読み直す', () => {
  it('開き戸 ⇄ 引戸では残り、戸でなくなったら外れる', () => {
    const o = op('x', 'b', 'door', 1000, 1780, { finish: 'wood' });
    applyOpeningKind(o, 'sliding', 2400);
    expect(o.finish).toBe('wood');
    applyOpeningKind(o, 'open', 2400);
    expect(o.finish).toBeUndefined();
    const o2 = op('y', 'b', 'sliding', 1000, 1780, { finish: 'glass' });
    applyOpeningKind(o2, 'window', 2400);
    expect(o2.finish).toBeUndefined();
  });

  it('作り直した階（開口の ID が振り直される）へ、同じ位置の戸に引き継ぐ', () => {
    const prev = floor();
    setDoorFinish(byId(prev, 'ldk-hall'), 'wood');
    setDoorFinish(byId(prev, 'hall-bed'), 'glass');
    setDoorFinish(byId(prev, 'hall-cl'), 'frosted');
    const next = floor();
    // ID を振り直し、壁の向きを逆にして（a と b を入れ替え）、少し（40mm）ずれた位置に作り直された体
    next.openings.forEach((o, i) => (o.id = `N${i}`));
    const wb = next.walls.find((w) => w.id === 'b')!;
    [wb.a, wb.b] = [wb.b, wb.a];
    for (const o of next.openings.filter((x) => x.wallId === 'b')) [o.t0, o.t1] = [7500 - o.t1 + 40, 7500 - o.t0 + 40];
    // 収納の引戸は、作り直しで戸なしの開口になった体 → 引き継がない
    const cl = next.openings.find((o) => o.wallId === 'b' && o.kind === 'sliding')!;
    cl.kind = 'open';
    expect(carryDoorFinish(prev, next)).toBe(2);
    expect(next.openings.find((o) => o.wallId === 'a' && o.kind === 'sliding')!.finish).toBe('wood');
    const bed = next.openings.find((o) => o.wallId === 'b' && Math.abs((o.t0 + o.t1) / 2 - (7500 - 1390 + 40)) < 1)!;
    expect(bed.finish).toBe('glass');
    expect(cl.finish).toBeUndefined();
    expect(next.openings.filter((o) => o.finish).length).toBe(2);
  });

  it('同じ図面の読み直し: 階ごとに引き継ぐ。離れた位置の戸（別の間取り）には付けない', () => {
    const prev = model();
    setDoorFinish(byId(prev.floors[0], 'hall-wc'), 'blend');
    const next = model();
    expect(carryDoorFinishes(prev, next)).toBe(1);
    expect(byId(next.floors[0], 'hall-wc').finish).toBe('blend');
    const moved = model();
    for (const o of moved.floors[0].openings) {
      o.t0 += 600;
      o.t1 += 600;
    }
    expect(carryDoorFinishes(prev, moved)).toBe(0);
    // 階が違えば引き継がない
    const upper = model();
    upper.floors[0].level = 2;
    expect(carryDoorFinishes(prev, upper)).toBe(0);
  });
});

describe('戸の仕上げ: 高さと枠', () => {
  it('クロスになじむ戸は、枠付きの仕様でも天井まで。ほかの仕上げは仕様のまま', () => {
    const casing = BUILDER_SPECS.find((s) => !s.doors.fullHeight)!;
    expect(casing).toBeTruthy();
    const base = { kind: 'sliding', sill: 0, height: 2000 };
    expect(effectiveOpening(base, 2400, casing)).toEqual({ sill: 0, height: 2000 });
    expect(effectiveOpening({ ...base, finish: 'wood' }, 2400, casing)).toEqual({ sill: 0, height: 2000 });
    expect(effectiveOpening({ ...base, finish: 'blend' }, 2400, casing)).toEqual({ sill: 0, height: 2400 });
    expect(effectiveOpening({ ...base, kind: 'door', finish: 'blend' }, 2400, casing)).toEqual({ sill: 0, height: 2400 });
    // 窓にはこの決まりを当てない
    expect(effectiveOpening({ kind: 'window', sill: 900, height: 1100, finish: 'blend' }, 2400, casing)).toEqual({ sill: 900, height: 1100 });
  });
});

describe('戸の仕上げ: 車庫へ出る戸・枠付きの仕様のクロスになじむ戸', () => {
  /** 寝室を車庫に替えた階（ホール⇔車庫の開き戸ができる） */
  const withGarage = () => {
    const f = floor();
    const r = f.rooms.find((x) => x.id === 'bed')!;
    r.type = 'garage';
    r.name = '車庫';
    return f;
  };

  it('まとめて変えるとき、車庫へ出る戸は変えない（1 枚ずつなら選べる）', () => {
    const f = withGarage();
    const g = byId(f, 'hall-bed');
    expect(takesDoorFinish(f, g)).toBe(true);
    expect(bulkKeepWhy(f, g, 'wood')).toBe('outside');
    expect(countDoorsToApply([f], { kind: 'house' }, 'wood')).toBe(3);
    const r = applyDoorFinish([f], { kind: 'house' }, 'glass');
    expect(r).toMatchObject({ changed: 1, kept: 4, why: { unit: 1, outside: 1, private: 2 } });
    expect(g.finish).toBeUndefined();
    setDoorFinish(g, 'wood');
    expect(g.finish).toBe('wood');
  });

  it('開口の小口: クロスになじむ戸だけ壁と同じ仕上げ。ほかの戸・窓・外壁は、その壁の決まりのまま', () => {
    expect(jambKeyFor({ kind: 'sliding', finish: 'blend' }, false, 'int.trim')).toBe('int.wall');
    expect(jambKeyFor({ kind: 'door', finish: 'blend' }, false, 'int.trim')).toBe('int.wall');
    expect(jambKeyFor({ kind: 'door', finish: 'wood' }, false, 'int.trim')).toBe('int.trim');
    expect(jambKeyFor({ kind: 'door' }, false, 'int.trim')).toBe('int.trim');
    expect(jambKeyFor({ kind: 'door', finish: 'blend' }, true, 'int.trim')).toBe('int.trim');
    expect(jambKeyFor(undefined, false, 'int.trim')).toBe('int.trim');
  });

  it('枠付きの仕様でも、クロスになじむ戸の開口まわりに枠の色の面を出さない（戸の無い壁と同じ量になる）', () => {
    const casing = BUILDER_SPECS.find((s) => s.doors.frame === 'casing')!;
    expect(casing).toBeTruthy();
    const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
    const trimVerts = (f: Floor) => {
      const g = buildBuilding(model(f), { exterior: ext, spec: casing }).mb.build(() => null as never);
      const c = g.children.find((x) => x.name === 'int.trim') as unknown as { geometry: { getAttribute(n: string): { count: number } } } | undefined;
      return c ? c.geometry.getAttribute('position').count : 0;
    };
    const isDoor = (f: Floor, o: Opening) => takesDoorFinish(f, o);
    const plain = floor();
    const none = floor();
    none.openings = none.openings.filter((o) => !isDoor(none, o));
    const blend = floor();
    for (const o of blend.openings) if (isDoor(blend, o)) setDoorFinish(o, 'blend');
    // 枠付きの仕様の既定の戸は、三方枠と小口が枠の色
    expect(trimVerts(plain)).toBeGreaterThan(trimVerts(none));
    expect(trimVerts(blend)).toBe(trimVerts(none));
    // 1 枚だけクロスになじむ戸にしても、ほかの戸の枠は残る
    const one = floor();
    setDoorFinish(byId(one, 'hall-bed'), 'blend');
    expect(trimVerts(one)).toBeLessThan(trimVerts(plain));
    expect(trimVerts(one)).toBeGreaterThan(trimVerts(none));
  });

  it('引戸の板: 板の戸（クロスになじむ・木）は開口より大きくして壁に重ねる。選んでいない戸・ガラスの戸は今までどおり', () => {
    expect(slideLeafWidth(undefined, 0.8)).toBeCloseTo(0.79, 6);
    expect(slideLeafWidth('glass', 0.8)).toBeCloseTo(0.79, 6);
    expect(slideLeafWidth('frosted', 0.8)).toBeCloseTo(0.79, 6);
    expect(slideLeafWidth('blend', 0.8)).toBeGreaterThan(0.8);
    expect(slideLeafWidth('wood', 0.8)).toBeGreaterThan(0.8);
  });
});

describe('戸の仕上げ: 3D の形と素材', () => {
  const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
  const doorOf = (m: BuildingModel, id: string, woodTrim = false) => buildBuilding(m, { exterior: ext, woodTrim }).meta.doors.find((d) => d.id === id)!;
  const K = DOOR_FINISH_KEYS;

  it('選んでいない戸は今までの作り: 板の戸は int.door、LDK の入口は ext.frame ＋ ext.glass（新しい素材の鍵は使わない）', () => {
    const m = model();
    const bed = doorOf(m, 'hall-bed').mb;
    expect(bed.has('int.door')).toBe(true);
    const ldk = doorOf(m, 'ldk-hall').mb;
    expect(ldk.has('ext.frame') && ldk.has('ext.glass')).toBe(true);
    expect(ldk.has('int.door')).toBe(false);
    for (const d of buildBuilding(m, { exterior: ext }).meta.doors) for (const k of [K.blend, K.wood, K.frame]) expect(d.mb.has(k), `${d.id} ${k}`).toBe(false);
    // 木の見切りのテイストは、LDK の入口も板の戸
    expect(doorOf(m, 'ldk-hall', true).mb.has('int.door')).toBe(true);
  });

  it('開き戸も引戸も、選んだ仕上げの素材で作る', () => {
    for (const id of ['hall-bed', 'ldk-hall']) {
      const m = model();
      const o = byId(m.floors[0], id);
      setDoorFinish(o, 'blend');
      expect(doorOf(m, id).mb.has(K.blend), id).toBe(true);
      expect(doorOf(m, id).mb.has('int.door'), id).toBe(false);
      expect(doorOf(m, id).mb.has('ext.glass'), id).toBe(false);
      setDoorFinish(o, 'wood');
      expect(doorOf(m, id).mb.has(K.wood), id).toBe(true);
      setDoorFinish(o, 'glass');
      expect(doorOf(m, id).mb.has(K.frame) && doorOf(m, id).mb.has(K.glass), id).toBe(true);
      expect(doorOf(m, id).mb.has(K.frosted), id).toBe(false);
      setDoorFinish(o, 'frosted');
      expect(doorOf(m, id).mb.has(K.frame) && doorOf(m, id).mb.has(K.frosted), id).toBe(true);
      // 木の見切りのテイストでも、選べばガラスの戸
      expect(doorOf(m, id, true).mb.has(K.frosted), id).toBe(true);
    }
  });

  it('仕上げを変えても、戸の位置・開き方は変わらない（種類と独立）。幅は、板の引戸だけ壁に重ねるぶん（30mm）大きい', () => {
    const m0 = model();
    const pose = (m: BuildingModel) =>
      buildBuilding(m, { exterior: ext }).meta.doors.map((d) => [d.id, d.kind, d.origin.toArray().map((v) => +v.toFixed(4)), +d.yaw0.toFixed(4), +d.openAngle.toFixed(4), +d.slideDist.toFixed(4), d.slideDir.toArray().map((v) => +v.toFixed(4)), d.cutOpen, +(d.width - (d.kind === 'slide' && (byId(m.floors[0], d.id).finish === 'wood' || byId(m.floors[0], d.id).finish === 'blend') ? 0.04 : 0)).toFixed(4)]);
    const before = pose(m0);
    const m1 = model();
    applyDoorFinish(m1.floors, { kind: 'house' }, 'wood');
    setDoorFinish(byId(m1.floors[0], 'ldk-hall'), 'glass');
    expect(pose(m1)).toEqual(before);
  });

  it('ガラスの戸: 幅の広い戸は中桟で割る（1 枚のガラスは幅 900 まで）', () => {
    const count = (len: number) => {
      const mb = new MeshBuilder();
      finishLeaf(mb, 'glass', V(0, 0, 0), len, 2.3, 0.036);
      const g = mb.build(() => null as never);
      const frame = g.children.find((c) => c.name === K.frame) as unknown as { geometry: { getAttribute(n: string): { count: number } } };
      return frame.geometry.getAttribute('position').count;
    };
    const one = count(0.8);
    // 0.8m は框 4 本だけ。1.6m は中桟 1 本、2.4m は中桟 2 本ぶん増える
    expect(count(1.6)).toBeGreaterThan(one);
    expect(count(2.4)).toBeGreaterThan(count(1.6));
    expect(count(0.9)).toBe(one);
  });

  it('引手: 引戸は両面に細い掘り込み。開き戸は、板の戸なら仕様のレバー、ガラスの戸は框の縦のバー', () => {
    const p = { x: 0.4, inward: -1 as const, y: 0.5, th: 0.036 };
    for (const k of DOOR_FINISHES) {
      const mb = new MeshBuilder();
      expect(finishPull(mb, k, 'slide', p), k).toBe(true);
      // 板の戸は暗い掘り込み。ガラスの戸は、框と見分けられる色の金物（框と同じ暗い色だと、引手が無いように見える）
      expect(mb.has(k === 'glass' || k === 'frosted' ? K.pull : 'f.handle'), k).toBe(true);
    }
    expect(finishPull(new MeshBuilder(), 'blend', 'swing', p)).toBe(false);
    expect(finishPull(new MeshBuilder(), 'wood', 'swing', p)).toBe(false);
    const g = new MeshBuilder();
    expect(finishPull(g, 'glass', 'swing', p)).toBe(true);
    expect(g.has(K.pull)).toBe(true);
    expect(g.has('f.handle')).toBe(false);
    // 仕上げを選んでいなければ、ここでは作らない（今までの引手のまま）
    expect(finishPull(new MeshBuilder(), undefined, 'slide', p)).toBe(false);
  });

  it('木の戸は造作と同じ木。家全体の戸に木の商品を選んであれば、その木', () => {
    const int = interiorById(DEFAULT_DESIGN.interiorId);
    expect(doorWoodSpec(int).color).toBe(int.furniture.wood.color);
    expect(doorWoodSpec(int).pattern).toBe('wood');
    expect(doorWoodSpec({ ...int, door: { pattern: 'wood', color: '#c3a06f', color2: '#ae8b5d' } }, 'preset').color).toBe('#c3a06f');
    // 家全体の戸が塗りの色（木でない）なら、木の戸は造作の木
    expect(doorWoodSpec({ ...int, door: { pattern: 'paint', color: '#2a2a2a' } }, 'preset').color).toBe(int.furniture.wood.color);
    expect(doorWoodSpec(int, 'wood').color).toBe('#b89572');
  });

  it('ガラスの戸の框: サッシと同じ色の細い金物。木の見切りのテイストは造作の木（黒い線を室内に立てない）', () => {
    const int = interiorById(DEFAULT_DESIGN.interiorId);
    expect(doorFrameSpec(ext, int).color).toBe(ext.frame.color);
    const oak = interiorById('hl-standard');
    expect(oak.vocab?.woodTrim).toBe(true);
    expect(doorFrameSpec(ext, oak).pattern).toBe('wood');
    expect(doorFrameSpec(ext, oak).color).toBe(oak.furniture.wood.color);
  });
});

describe('戸の仕上げ: 素材', () => {
  it('すりガラスの戸は戸のための半透明の素材（窓の型ガラスの、ほぼ不透明な素材を使わない）。ガラスとして扱われる鍵', () => {
    const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
    const int = interiorById(DEFAULT_DESIGN.interiorId);
    for (const night of [false, true]) {
      const got = new Map<string, { opacity: number; transparent: boolean; userData: Record<string, unknown> }>();
      registerDoorFinishMaterials(
        (k, m) => got.set(k, m as never),
        () => ({ opacity: 1, transparent: false, userData: {} }) as never,
        ext,
        int,
        undefined,
        night,
      );
      expect([...got.keys()].sort()).toEqual([DOOR_FINISH_KEYS.frosted, DOOR_FINISH_KEYS.blend, DOOR_FINISH_KEYS.frame, DOOR_FINISH_KEYS.wood, DOOR_FINISH_KEYS.pull].sort());
      const fr = got.get(DOOR_FINISH_KEYS.frosted)!;
      // 'ext.glass…' の鍵 = 影を落とさない・書き出しで透ける素材。窓の型ガラス（'ext.glassFrosted'）とは別の鍵
      expect(DOOR_FINISH_KEYS.frosted.startsWith('ext.glass')).toBe(true);
      expect(DOOR_FINISH_KEYS.frosted).not.toBe('ext.glassFrosted');
      expect(fr.transparent).toBe(true);
      expect(fr.opacity).toBeGreaterThan(0.2);
      expect(fr.opacity).toBeLessThan(0.7);
      expect(fr.userData.isGlass).toBe(true);
    }
  });
});

describe('戸の仕上げ: 写真仕上げの説明文（戸ごとの仕上げと食い違わない）', () => {
  const int = interiorById(DEFAULT_DESIGN.interiorId);

  it('板の戸だけなら、今までの文のまま', () => {
    const a = interiorLock({ int, tod: 'day', ldk: false });
    const b = interiorLock({ int, tod: 'day', ldk: false, doorLooks: ['flat'] });
    expect(b).toEqual(a);
    expect(a.ja).toContain('室内の戸 ');
    expect(a.ja).not.toContain('ガラスの戸');
  });

  it('木の戸・ガラスの戸が写る部屋: 板の戸の色で塗りつぶさせない', () => {
    const p = interiorLock({ int, tod: 'day', ldk: true, doorLooks: ['flat', 'wood', 'glass'], doorWood: doorWoodSpec(int), doorFrame: { pattern: 'paint', color: '#1e1e1e' } });
    expect(p.ja).toContain('室内の板の戸 ');
    expect(p.ja).toContain(`木の戸（木目は縦） ${int.furniture.wood.color}`);
    expect(p.ja).toMatch(/ガラスの戸は、#1e1e1e（[^）]+）の細い枠に透明なガラスのまま/);
    expect(p.en).toContain('wooden doors (vertical grain)');
    expect(p.en).toContain('glazed door keeps its thin #1e1e1e');
    expect(p.ja).not.toContain('すりガラス');
  });

  it('その部屋の戸がガラスの戸だけなら、板の戸の色は書かない。すりガラスは透明にさせない', () => {
    const p = interiorLock({ int, tod: 'day', ldk: true, doorLooks: ['frosted'] });
    expect(p.ja).not.toContain('室内の戸 ');
    expect(p.ja).not.toContain('板の戸 #');
    expect(p.ja).toContain('すりガラスの戸は、黒の細い枠に乳白のすりガラスのまま');
    expect(p.en).toContain('do not make the glass clear');
  });

  it('部屋に面した戸の写り方を集める（選んだ仕上げ＋決まりのガラス戸）', () => {
    const f = floor();
    expect(doorLooksOfRoom(f, 'ldk')).toEqual(['glass']);
    expect(doorLooksOfRoom(f, 'ldk', { woodTrim: true })).toEqual(['flat']);
    setDoorFinish(byId(f, 'hall-bed'), 'wood');
    expect(doorLooksOfRoom(f, 'hall').sort()).toEqual(['flat', 'glass', 'wood']);
    expect(doorLooksOfRoom(f, 'bed')).toEqual(['wood']);
  });
});

describe('戸の仕上げ: 板が 2 枚以上の戸（両開き・親子・折れ戸）でも効く', () => {
  const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
  const K = DOOR_FINISH_KEYS;
  const partsOf = (m: BuildingModel, id: string) => buildBuilding(m, { exterior: ext }).meta.doors.filter((d) => d.id === id);

  for (const leaf of ['double', 'oyako', 'fold'] as const) {
    it(`${leaf}: 選んだ仕上げの素材で、板 1 枚ずつ作る。ガラスの戸は框の縦のバー（レバーを付けない）`, () => {
      const m = model();
      const o = byId(m.floors[0], 'hall-bed');
      o.leaf = leaf;
      // 選んでいない: 今までの板の戸
      expect(partsOf(m, 'hall-bed').length).toBeGreaterThanOrEqual(2);
      for (const d of partsOf(m, 'hall-bed')) expect(d.mb.has('int.door')).toBe(true);
      for (const k of DOOR_FINISHES) {
        setDoorFinish(o, k);
        const parts = partsOf(m, 'hall-bed');
        expect(parts.length, k).toBeGreaterThanOrEqual(2);
        for (const d of parts) {
          expect(d.mb.has('int.door'), `${leaf} ${k}`).toBe(false);
          expect(d.mb.has(k === 'blend' ? K.blend : k === 'wood' ? K.wood : K.frame), `${leaf} ${k}`).toBe(true);
        }
        const glassy = k === 'glass' || k === 'frosted';
        // 取っ手の付く板（両開きの 2 枚・親子の親・折れ戸の戸先）: ガラスの戸はバー、板の戸はこれまでの取っ手
        const withPull = parts.filter((d) => d.mb.has(K.pull) || d.mb.has('f.handle'));
        expect(withPull.length, `${leaf} ${k}`).toBeGreaterThan(0);
        for (const d of withPull) {
          expect(d.mb.has(K.pull), `${leaf} ${k}`).toBe(glassy);
          if (glassy) expect(d.mb.has('f.handle'), `${leaf} ${k}`).toBe(false);
        }
      }
    });
  }

  it('板の形を変えても、選んだ仕上げは残る（板の形と仕上げは別の属性）', () => {
    const m = model();
    const o = byId(m.floors[0], 'hall-bed');
    setDoorFinish(o, 'wood');
    setDoorLeaf(o, 'fold');
    expect(o.finish).toBe('wood');
    setDoorLeaf(o, null);
    expect(o.finish).toBe('wood');
    // 引戸にしても仕上げは残り、板の形は外れる
    setDoorLeaf(o, 'double');
    applyOpeningKind(o, 'sliding', 2400);
    expect(o.finish).toBe('wood');
    expect(o.leaf).toBeUndefined();
  });
});
