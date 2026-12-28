// 立面図から、屋根の塊ごとの軒の高さ・軒の出と、玄関の庇を読んで 3D に当てる
// （parser/elevationEaves・parser/elevationCanopy・core/roofHeight・scene/roof）
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { alignOpposite, applyRoofHints, placeViews, roofHintsFromElevation } from '../src/parser/elevationRoof';
import { applyEntranceCanopies, readEntranceCanopies } from '../src/parser/elevationCanopy';
import { applyParapets, readParapets } from '../src/parser/elevationParapet';
import { fitHeadsUnderEaves, clipHead } from '../src/core/wallTop';
import { resolveSpec } from '../src/styles/spec';
import { levelLinesOf, type ElevationView, type RoofLine } from '../src/parser/elevationWindows';
import { buildRoofs } from '../src/scene/roof';
import { wallTopOf } from '../src/scene/building';
import { EXTERIOR_STYLES } from '../src/styles/presets';
import type { BuildingModel, Floor, Opening, RoofPatch, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
/** 四角い階（外壁の厚さ 160）。南の外壁に窓 1 つ・玄関 1 つ */
function rect(level: number, elevation: number, x0: number, y0: number, x1: number, y1: number, win = false, door = false): Floor {
  const w = (id: string, a: Vec2, b: Vec2): Wall => ({ id: `${level}${id}`, a, b, thickness: 160, exterior: true, outsideSign: -1 });
  const walls = [w('t', P(x0, y0), P(x1, y0)), w('r', P(x1, y0), P(x1, y1)), w('b', P(x1, y1), P(x0, y1)), w('l', P(x0, y1), P(x0, y0))];
  const openings: Opening[] = [
    ...(win ? [{ id: `${level}w`, wallId: `${level}b`, kind: 'window' as const, t0: x1 - 3690, t1: x1 - 2000, sill: 900, height: 1100 }] : []),
    ...(door ? [{ id: `${level}e`, wallId: `${level}b`, kind: 'entrance' as const, t0: x1 - 3000, t1: x1 - 2100, sill: 0, height: 2200 }] : []),
  ];
  return { level, elevation, height: 2900, ceilingHeight: 2400, walls, openings, rooms: [], stairs: [], outline: [[P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)]] };
}
function view(facing: 'S' | 'N' | 'E' | 'W', width: number, roofLines: RoofLine[], levelLines: RoofLine[] = [], win = false): ElevationView {
  return { facing, pageIndex: 0, mmPerPt: 35.28, width, scaleFromLabels: true, glY: 0, bx0: 0, bx1: 0, windows: win ? [{ u0: 2080, u1: 3770, z0: 1400, z1: 2500, panes: 1 }] : [], roofLines, levelLines };
}
const level = (u0: number, u1: number, z: number): RoofLine => ({ u0, z0: z, u1, z1: z });
/** 立面図の u（外形の左端 = 壁の外面）は壁の芯から 80 外。seg は壁の芯からの位置で書く */
const seg = (a: number, z0: number, b: number, z1: number): RoofLine => ({ u0: a + 80, z0, u1: b + 80, z1 });
const model = (floors: Floor[], roofPatches: RoofPatch[] = []): BuildingModel => ({ name: '', floors, roofPatches, northAngleDeg: 0, report: { mmPerPt: 35.28 } }) as unknown as BuildingModel;
/** 屋根の面（ext.roof）の頂点（mm） */
function roofPts(m: BuildingModel): { x: number; y: number; z: number }[] {
  const { mb } = buildRoofs(m, EXTERIOR_STYLES[0]);
  const mesh = mb.build(() => new THREE.MeshBasicMaterial()).children.find((c) => c.name === 'ext.roof') as THREE.Mesh;
  const p = mesh.geometry.attributes.position;
  return Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i) * 1000, y: p.getZ(i) * 1000, z: p.getY(i) * 1000 }));
}
const G = globalThis as Record<string, unknown>;
const KEYS = ['__NO_ELEV_ROOF_TOP', '__NO_ELEV_ROOF_EAVES', '__NO_ROOF_MASS_TOP', '__NO_ELEV_CANOPY', '__NO_ELEV_OPPOSITE', '__NO_LOWER_GABLE_ONE', '__NO_HEAD_FIT', '__NO_ELEV_PARAPET'];
afterEach(() => KEYS.forEach((k) => delete G[k]));

// 総二階 9100 × 7280。1 階床 GL+500、2 階床 GL+3,400、壁の天端 GL+6,150（2,750）
const box = () => [rect(1, 500, 0, 0, 9100, 7280, true), rect(2, 3400, 0, 0, 9100, 7280)];
/** 南面: 左右へ流れる切妻（3 寸）。軒の出 600、外壁の芯での屋根の面の高さ surf */
const gable = (surf: number) => view('S', 9260, [seg(-600, surf - 180, 4550, surf + 1365), seg(4550, surf + 1365, 9700, surf - 180)], [], true);

describe('屋根の塊ごとの軒の高さと出（立面図）', () => {
  it('屋根の線が外壁の芯を通る高さと、線の端の出を読む', () => {
    const [h] = roofHintsFromElevation(box(), [gable(6260)], 0);
    expect(h).toMatchObject({ kind: 'gable', ridge: 'z', pitch: 3, topMm: 6260 - 200 - 3400 });
    expect(h.out).toEqual({ e: 600, w: 600 });
  });
  it('けらばの出は、流れの正面の面の、軒先・棟の高さの水平な線から', () => {
    const e = view('E', 7440, [], [level(80 - 300, 7280 + 80 + 350, 6260 - 180), level(-900, 9000, 5000)]);
    const [h] = roofHintsFromElevation(box(), [gable(6260), e], 0);
    expect(h.out).toEqual({ e: 600, w: 600, s: 300, n: 350 });
  });
  it('階の高さが推定のときは、軒の高さは読まない（出は読む）', () => {
    const [h] = roofHintsFromElevation(box(), [gable(6260)], 0, false);
    expect(h.topMm).toBeUndefined();
    expect(h.out).toEqual({ e: 600, w: 600 });
  });
  it('切り替えで元の動き（高さも出も無し）', () => {
    G.__NO_ELEV_ROOF_TOP = G.__NO_ELEV_ROOF_EAVES = true;
    const [h] = roofHintsFromElevation(box(), [gable(6260)], 0);
    expect(h.topMm).toBeUndefined();
    expect(h.out).toBeUndefined();
  });
  it('3D の屋根の面が、図面の線の高さ・出になる（切妻）', () => {
    const m = model(box());
    applyRoofHints(m, roofHintsFromElevation(m.floors, [gable(6260)], 0));
    const pts = roofPts(m);
    expect(Math.min(...pts.map((p) => p.x))).toBeCloseTo(-600, -1);
    expect(Math.min(...pts.map((p) => p.z))).toBeCloseTo(6080, -1);
    expect(Math.max(...pts.map((p) => p.z))).toBeCloseTo(7625, -1);
    G.__NO_ROOF_MASS_TOP = true;
    expect(Math.max(...roofPts(m).map((p) => p.z))).toBeCloseTo(6150 + 200 + 1365, -1);
  });
  it('屋根が標準の壁の天端より低い家は、壁の天端も下げる（壁が屋根を突き抜けない）', () => {
    const m = model(box());
    applyRoofHints(m, roofHintsFromElevation(m.floors, [gable(5950)], 0));
    expect(wallTopOf(m, m.floors[1])).toBe(5750);
    expect(Math.max(...roofPts(m).map((p) => p.z))).toBeCloseTo(5950 + 1365, -1);
    // 読めていない塊・天端より上の屋根では下げない
    const plain = model(box());
    expect(wallTopOf(plain, plain.floors[1])).toBe(6150);
  });
  it('下屋の、上の階に接する側では、線が先まで続いていても軒の出にしない', () => {
    // 1 階 9100 × 7280 のうち右 6370 に 2 階。左の下屋 2730 が東（2 階の側）へ上がる片流れで、奥の線が 2 階の壁の先まで見えている
    const floors = [rect(1, 500, 0, 0, 9100, 7280, true), rect(2, 3400, 2730, 0, 9100, 7280)];
    const s = view('S', 9260, [seg(-400, 3430, 3530, 3626.5)], [], true);
    const h = roofHintsFromElevation(floors, [s], 0).find((q) => q.level === 1)!;
    expect(h).toMatchObject({ kind: 'shed', high: 'e', pitch: 0.5, topMm: 3450 - 200 - 500, out: { w: 400 } });
    expect(h.out!.e).toBeUndefined();
  });
  it('上の階を挟んで 2 か所に分かれた側では、線がどちらの端か決められないので出を決めない', () => {
    // 1 階の南北と西に下屋（コの字）。東の端は南と北の 2 か所
    const floors = [rect(1, 500, 0, 0, 9100, 7280, true), rect(2, 3400, 1820, 910, 9100, 6370)];
    const s = view('S', 9260, [seg(-300, 3435, 10000, 3950)], [], true);
    const h = roofHintsFromElevation(floors, [s], 0).find((q) => q.level === 1)!;
    expect(h).toMatchObject({ kind: 'shed', high: 'e', out: { w: 300 } });
    expect(h.out!.e).toBeUndefined();
  });
  it('2 階の向こうに隠れた端は読まない（見えている線の端は手前の別の屋根のもの）', () => {
    // 下屋は西と南の L 字。東の端は南にだけあり、北から見ると 2 階の向こう
    const floors = [rect(1, 500, 0, 0, 9100, 7280, true), rect(2, 3400, 1820, 0, 9100, 6370)];
    const n = view('N', 9260, [seg(-900, 3985, 9100 + 130, 3478)]);
    const s = view('S', 9260, [], [], true);
    const h = roofHintsFromElevation(floors, [n, s], 0).find((q) => q.level === 1)!;
    expect(h).toMatchObject({ kind: 'shed', high: 'e', out: { w: 130 } });
    expect(h.out!.e).toBeUndefined();
  });
  it('寄棟は 4 辺とも同じ出にする', () => {
    const s = view('S', 9260, [seg(-600, 6080, 3040, 7172), seg(6060, 7172, 9700, 6080)], [], true);
    const e = view('E', 7440, [seg(-7880, 6080, -3640, 7352), seg(-3640, 7352, 600, 6080)].map((l) => ({ ...l, u0: l.u0 + 7280, u1: l.u1 + 7280 })));
    const m = model(box());
    applyRoofHints(m, roofHintsFromElevation(m.floors, [s, e], 0));
    expect(m.roofPatches![0]).toMatchObject({ kind: 'hip', eaves: 600 });
    expect(m.roofPatches![0].eavesBy).toBeUndefined();
  });
});

describe('上の階を取り巻く下屋の切妻', () => {
  it('棟は塊全体で 1 本（四角ごとに山を作らない）', () => {
    const floors = [rect(1, 500, 0, 0, 9100, 7280), rect(2, 3400, 2000, 1000, 9100, 5000)];
    const m = model(floors, [{ id: 'E1-1', level: 1, at: P(1000, 3000), kind: 'gable', ridge: 'x', pitch: 0.5, topMm: 2900, source: 'elevation' }]);
    const top = (p: { y: number }) => 3600 + (3640 - Math.abs(p.y - 3640)) * 0.05;
    const low = () => roofPts(m).filter((p) => p.z < 4500);
    expect(low().length).toBeGreaterThan(8);
    for (const p of low()) expect(Math.abs(p.z - top(p))).toBeLessThan(12);
    G.__NO_LOWER_GABLE_ONE = true;
    expect(low().some((p) => Math.abs(p.z - top(p)) > 30)).toBe(true);
  });
});

describe('向かい合う面の位置', () => {
  it('幅が同じで、片方だけ大きくずれた面は、そろっている面の裏返しに直す', () => {
    const s = { v: { width: 9260 }, axis: 0, off: 0 };
    const n = { v: { width: 9260 }, axis: 1, off: 900 };
    alignOpposite([{ p: s, lo: -80 }, { p: n, lo: -9180 }]);
    expect(n.off).toBe(0);
    expect(s.off).toBe(0);
    const n2 = { v: { width: 8000 }, axis: 1, off: 900 };
    alignOpposite([{ p: s, lo: -80 }, { p: n2, lo: -9180 }]);
    expect(n2.off).toBe(900);
  });
});

describe('玄関の庇（立面図）', () => {
  // 玄関は南の壁の x = 2100..3000
  const floors = () => {
    const f = [rect(1, 500, 0, 0, 9100, 7280, true, true), rect(2, 3400, 0, 0, 9100, 7280)];
    return f;
  };
  const frame = level(2100 + 60, 3000 + 100, 500 + 2230);
  type Extra = { slant?: RoofLine[]; sideSlant?: RoofLine[]; ups?: number[]; scale?: boolean; heights?: boolean; noSide?: boolean };
  const read = (front: RoofLine[], side: RoofLine[], o: Extra = {}) => {
    const m = model(floors());
    // 戸の縦枠は上枠の両端（ups で差し替え）
    const ups = (o.ups ?? [frame.u0, frame.u1]).map((u) => ({ u, z0: 320, z1: frame.z0 }));
    const s = { ...view('S', 9260, [], [frame, ...front], true), slantLines: o.slant ?? [], uprights: ups, scaleFromLabels: o.scale ?? true };
    const w = { ...view('W', 7440, [], [level(0, 7440, 6200), ...side], !o.noSide), slantLines: o.sideSlant ?? [], windows: [{ u0: 1000, u1: 2500, z0: 1400, z1: 2500, panes: 1 }] };
    m.floors[0].openings.push({ id: 'lw', wallId: '1l', kind: 'window', t0: 7280 - 2420, t1: 7280 - 920, sill: 900, height: 1100 });
    const views = o.noSide ? [s] : [s, w];
    const reads = readEntranceCanopies(m.floors, placeViews(m.floors, views, 0), o.heights ?? true);
    const notes = applyEntranceCanopies(m, reads);
    return { m, reads, notes, door: m.floors[0].openings.find((o) => o.kind === 'entrance')! };
  };
  it('正面と横に同じ高さの線があれば、その高さ・幅・出の庇を置く', () => {
    const { m, door } = read([level(1580, 3580, 2850), level(1580, 3580, 3050)], [level(7440, 8360, 2850), level(7440, 8360, 3050)]);
    expect(door.noCanopy).toBe(true);
    expect(m.canopies).toHaveLength(1);
    // 出: 壁の外面から 920、幅 2000、先端の下端が床から 2350
    expect(m.canopies![0]).toMatchObject({ wallId: '1b', depth: 920, bottomMm: 2350 + 46, thickness: 200, t0: 9100 - 3500, t1: 9100 - 1500 });
  });
  it('2 階の張り出しの下の戸では読まない（張り出しの下端の線を庇と取り違えない）', () => {
    const m = model([rect(1, 500, 0, 0, 9100, 7280, true, true), rect(2, 3400, 0, 0, 9100, 8190)]);
    const views = [view('S', 9260, [], [frame, level(0, 9260, 2850)], true), view('W', 8350, [], [level(7440, 8360, 2850)])];
    expect(readEntranceCanopies(m.floors, placeViews(m.floors, views, 0))).toEqual([]);
  });
  it('戸の枠だけで庇の線が無ければ、標準の庇を付けない', () => {
    const { m, door, notes } = read([], []);
    expect(door.noCanopy).toBe(true);
    expect(m.canopies).toBeUndefined();
    expect(notes).toHaveLength(1);
  });
  it('庇が無いと言い切れないときは、標準の庇のまま', () => {
    const kept = (o: Extra, front: RoofLine[] = [], side: RoofLine[] = []) => expect(read(front, side, o).door.noCanopy).toBeUndefined();
    kept({ heights: false }); // 階の高さが推定
    kept({ scale: false }); // 面の縮尺が推定
    kept({ ups: [] }); // 戸の縦枠が無い（戸を立面図の上で見つけていない）
    kept({ ups: [frame.u0 + 700, frame.u1 + 700] }); // 戸の位置が合わない
    kept({ noSide: true }); // 横から確かめられない
    kept({ slant: [{ u0: 1500, z0: 2900, u1: 3600, z1: 2960 }] }); // 少し傾いた庇の線
    kept({ sideSlant: [{ u0: 7440, z0: 2960, u1: 8360, z1: 2900 }] });
    kept({}, [], [level(7440, 8360, 2850)]); // 横の面だけに庇の線
  });
  it('正面だけに線がある・横張りの目地が並ぶ面では決めない', () => {
    expect(read([level(1580, 3580, 2850)], []).door.noCanopy).toBeUndefined();
    const siding = [2700, 2915, 3130, 3345].map((z) => level(1000, 5000, z));
    expect(read(siding, [level(7440, 8360, 2915)]).door.noCanopy).toBeUndefined();
    G.__NO_ELEV_CANOPY = true;
    expect(read([], []).door.noCanopy).toBeUndefined();
  });
});

describe('水平な線を拾う', () => {
  it('同じ高さで切れた線はつなぎ、低い線・破線・短い線は拾わない', () => {
    const s = (u0: number, u1: number, z: number, dashed = false) => ({ a: P(100 + u0 / 10, 900 - z / 10), b: P(100 + u1 / 10, 900 - z / 10), width: 0.3, dashed, source: 'stroke' as const, color: '#000' });
    const r = levelLinesOf([s(0, 1000, 3000), s(1030, 2000, 3000), s(0, 5000, 1000), s(0, 5000, 4000, true), s(0, 200, 5000)], 900, 100, 1026, 10);
    expect(r).toEqual([{ u0: 0, z0: 3000, u1: 2000, z1: 3000 }]);
  });
});

describe('下がった軒の下に窓を納める', () => {
  // 2 階の南の壁の天端は床から 2,350（屋根の線が GL+5,950 で外壁の芯を通る）
  const low = (read: boolean) => {
    const m = model(box());
    applyRoofHints(m, roofHintsFromElevation(m.floors, [gable(5950)], 0));
    const f = m.floors[1];
    f.openings.push({ id: 's', wallId: '2b', kind: 'window', windowStyle: 'small', t0: 1000, t1: 1600, sill: 1500, height: 700 });
    f.openings.push({ id: 'k', wallId: '2t', kind: 'window', windowStyle: 'koshi', t0: 1000, t1: 2600, sill: 900, height: 1300 });
    if (read) f.openings.push({ id: 'r', wallId: '2b', kind: 'window', t0: 4000, t1: 5600, sill: 930, height: 970, heightFrom: 'elevation' });
    const n = fitHeadsUnderEaves(m, resolveSpec(undefined, undefined));
    return { m, n, f, get: (id: string) => f.openings.find((o) => o.id === id)! };
  };
  it('同じ面の読めた窓の上端にそろえる（小窓は高さを保って下げる）', () => {
    const { get, n } = low(true);
    expect(n).toBe(2);
    expect(get('s')).toMatchObject({ sill: 1200, height: 700, heightFrom: 'eave' });
  });
  it('読めた窓が無い面は、軒の下に納める', () => {
    const { get, m, f } = low(false);
    const top = wallTopOf(m, f) - f.elevation;
    for (const id of ['s', 'k']) {
      const o = get(id);
      expect(o.sill + o.height).toBeLessThan(top);
      expect(o.sill + o.height).toBeGreaterThan(top - 200);
    }
    expect(get('k').sill).toBe(900);
  });
  it('軒が下がっていない家・切り替えでは動かさない', () => {
    const m = model(box());
    m.floors[1].openings.push({ id: 's', wallId: '2b', kind: 'window', windowStyle: 'small', t0: 1000, t1: 1600, sill: 1500, height: 700 });
    expect(fitHeadsUnderEaves(m, resolveSpec(undefined, undefined))).toBe(0);
    G.__NO_HEAD_FIT = true;
    expect(low(true).get('s')).toMatchObject({ sill: 1500, height: 700 });
  });
  it('3D では、残った外壁の窓も天端の下で止める', () => {
    const o = { id: 'x', wallId: 'w', kind: 'window' as const, windowStyle: 'small' as const, t0: 0, t1: 600, sill: 1700, height: 700 };
    expect(clipHead(o, 2332, { exterior: true })).toMatchObject({ sill: 1572, height: 700 });
    expect(clipHead(o, 2332, { exterior: false })).toBe(o);
  });
});

describe('下屋のパラペット（立面図）', () => {
  // 1 階 9100 × 7280 の右 2730 が下屋（2 階は左 6370）。東の外壁が GL+4,000 まで立ち上がる
  const up = (u: number, z0: number, z1: number) => ({ u, z0, z1 });
  const read = (o: { sideUp?: boolean; section?: boolean; cut?: boolean; z?: number; heights?: boolean } = {}) => {
    const z = o.z ?? 4000;
    const m = model([rect(1, 500, 0, 0, 9100, 7280, true), rect(2, 3400, 0, 0, 6370, 7280)]);
    m.floors[0].openings.push({ id: 'ew', wallId: '1r', kind: 'window', t0: 1000, t1: 2500, sill: 900, height: 1100 });
    const e = { ...view('E', 7440, [], [level(-20, 7460, z), level(-20, 7460, z - 70)]), windows: [{ u0: 7440 - 80 - 2500, u1: 7440 - 80 - 1000, z0: 1400, z1: 2500, panes: 1 }], uprights: [up(0, 0, z - 70), up(7440, 0, z - 70), ...(o.cut ? [up(160, 3400, z - 70)] : [])] };
    const s = { ...view('S', 9260, [], [level(0, 6530, 6200)], true), uprights: o.sideUp === false ? [] : [up(9260, 0, z - 70), ...(o.section === false ? [] : [up(9100, 3400, z - 70)])] };
    const reads = readParapets(m.floors, placeViews(m.floors, [s, e], 0), m.roofPatches, o.heights ?? true);
    return { m, reads };
  };
  it('正面の笠木の線と、横の面の同じ高さの角がそろえば、その壁だけ立てる', () => {
    const { m, reads } = read();
    expect(reads.map((r) => [r.wall.id, r.t0, r.t1, r.topMm])).toEqual([['1r', 0, 7280, 3500]]);
    expect(applyParapets(m.floors, reads)).toHaveLength(1);
    expect(m.floors[0].walls.filter((w) => w.parapets).map((w) => w.id)).toEqual(['1r']);
    const plain = Math.max(...roofPts({ ...m, floors: m.floors.map((f) => ({ ...f, walls: f.walls.map((w) => ({ ...w, parapets: undefined })) })) }).filter((p) => p.z < 4500).map((p) => p.x));
    // 屋根の縁は壁の中（外面 9180 より内側）で止まる
    expect(plain).toBeGreaterThan(9180);
    expect(Math.max(...roofPts(m).filter((p) => p.z < 4500).map((p) => p.x))).toBeLessThan(9180);
    const { mb } = buildRoofs(m, EXTERIOR_STYLES[0]);
    const wall = mb.build(() => new THREE.MeshBasicMaterial()).children.find((c) => c.name === 'ext.wall') as THREE.Mesh;
    const pos = wall.geometry.attributes.position;
    const ys = Array.from({ length: pos.count }, (_, k) => [pos.getX(k), pos.getY(k)]).filter(([x]) => x > 9).map(([, y]) => y * 1000);
    expect(Math.max(...ys)).toBeCloseTo(3960, -1);
  });
  it('勾配の読めていない下屋は、高い側のパラペットより上に屋根がのぞかない', () => {
    const { m, reads } = read();
    m.roofPatches = [{ id: 'P', level: 1, at: P(8000, 3000), kind: 'shed', high: 'e' }];
    const lowTop = () => Math.max(...roofPts(m).filter((p) => p.z < 5000).map((p) => p.z));
    reads.forEach((r) => (r.topMm = 3200));
    const plain = lowTop();
    applyParapets(m.floors, reads);
    expect(plain).toBeGreaterThan(3720);
    expect(lowTop()).toBeLessThan(3700);
  });
  it('横の面に角が無い・横の壁の切り口が見えている・屋根と変わらない高さ・階高が推定なら立てない', () => {
    expect(read({ sideUp: false }).reads).toEqual([]);
    expect(read({ cut: true }).reads).toEqual([]);
    // 壁の厚みの切り口が見えず、角の先の壁も立ち上がっていない
    expect(read({ section: false }).reads).toEqual([]);
    expect(read({ z: 3650 }).reads).toEqual([]);
    expect(read({ heights: false }).reads).toEqual([]);
    G.__NO_ELEV_PARAPET = true;
    expect(read().reads).toEqual([]);
  });
});
