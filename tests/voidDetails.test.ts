// 吹抜まわりの物の突き抜け・途切れ（チケット 49）。どの決まりも globalThis.__NO_<名前> で切ると崩れが戻ることを確かめる
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { buildFurniture } from '../src/scene/furniture';
import { checkVoids, type VoidIssue } from '../src/scene/voidCheck';
import { arcGuardMates, cleanGuards, isGuardNub, uncoveredSpans } from '../src/core/guardRuns';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, FurnitureItem, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
const wall = (id: string, a: Vec2, b: Vec2, extra: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 130, exterior: false, ...extra }) as Wall;
const outer = (lv: number): Wall[] => O.map((p, i) => wall(`o${lv}-${i}`, p, O[(i + 1) % 4], { thickness: 160, exterior: true, outsideSign: 1 }));
const room = (id: string, type: Room['type'], polygon: Vec2[], extra: Partial<Room> = {}): Room => ({
  id, name: type, type, polygon, area: 20, ...extra,
  labelPos: P(polygon.reduce((s, p) => s + p.x, 0) / polygon.length, polygon.reduce((s, p) => s + p.y, 0) / polygon.length),
});
const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];

const model = (rooms2: Room[], walls2: Wall[], items: Partial<FurnitureItem>[] = [], stairs: Floor['stairs'] = []): BuildingModel => {
  const base = { height: 2900, ceilingHeight: 2400, outline: [O], openings: [] };
  const planItems = items.map((it, i) => ({ id: `i${i}`, rot: 0, roomId: 'r1', ...it })) as FurnitureItem[];
  const f1 = { ...base, level: 1, elevation: 500, rooms: [room('r1', 'ldk', O)], walls: outer(1), stairs, planItems } as Floor;
  const f2 = { ...base, level: 2, elevation: 3400, rooms: rooms2, walls: [...outer(2), ...walls2], stairs: [] } as Floor;
  return { name: 't', floors: [f1, f2], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } };
};
const mat = () => new THREE.MeshBasicMaterial();
const building = (m: BuildingModel) => buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(mat);
const issues = (m: BuildingModel, kind: VoidIssue['kind']) => checkVoids(m, building(m), buildFurniture(m).mb.build(mat)).filter((x) => x.kind === kind);

const flags: string[] = [];
const cut = (name: string) => {
  flags.push(`__NO_${name}`);
  (globalThis as Record<string, unknown>)[`__NO_${name}`] = true;
};
afterEach(() => {
  for (const f of flags.splice(0)) delete (globalThis as Record<string, unknown>)[f];
});

/** 角を斜めに落とした吹抜（床を帯に切るので、部品の辺の一部だけが吹抜に接する） */
const VOID = [P(5000, 2000), P(8000, 2000), P(8000, 6000), P(4000, 6000), P(4000, 3000)];
const HALL = [P(0, 0), P(8000, 0), P(8000, 2000), P(5000, 2000), P(4000, 3000), P(4000, 6000), P(0, 6000)];
const VOID_ROOMS = [room('h', 'hall', HALL), room('v', 'void', VOID)];

describe('床の小口と天井の懐', () => {
  it('部品の辺の一部だけが吹抜に接する縁にも、幕板を張る', () => {
    const m = model(VOID_ROOMS, []);
    expect(issues(m, 'plenum')).toEqual([]);
    cut('FASCIA_SPANS');
    expect(issues(m, 'plenum').reduce((s, x) => s + x.n, 0)).toBeGreaterThan(900);
  });
  it('両側とも吹抜の壁は、下の階の天井の高さまで下ろす', () => {
    const m = model([room('h', 'hall', rect(0, 0, 3000, 6000)), room('v1', 'void', rect(3000, 0, 5500, 6000)), room('v2', 'void', rect(5500, 0, 8000, 6000))], [wall('mid', P(5500, 0), P(5500, 6000), { drawn: 'cut' })]);
    expect(issues(m, 'plenum')).toEqual([]);
    cut('VOID_WALL_DROP');
    expect(issues(m, 'plenum').length).toBeGreaterThan(0);
  });
});

describe('折り返し階段の中壁', () => {
  it('上の階の中壁を、下の階の天井の高さまで下ろして 1 枚につなぐ（浮かせない）', () => {
    const st = { id: 'F1-S1', minX: 3000, minY: 0, maxX: 4820, maxY: 2730, kind: 'u', turn: 'left', entry: 's', goesUp: true } as Floor['stairs'][number];
    const m = model([room('h', 'hall', O)], [wall('core', P(3910, 910), P(3910, 2730), { drawn: 'cut' })], [], [st]);
    // 中壁の面に、上下の階の間（天井 2.9m〜床 3.4m）の高さの点があるか
    const filled = () => {
      const g = building(m);
      g.updateMatrixWorld(true);
      return new THREE.Raycaster(new THREE.Vector3(3.4, 3.15, 1.8), new THREE.Vector3(1, 0, 0), 0, 0.6).intersectObject(g, true).length > 0;
    };
    expect(filled()).toBe(true);
    cut('STAIR_CORE_DROP');
    expect(filled()).toBe(false);
  });
});

describe('吹抜の手すり', () => {
  it('縁の途中から始まる手すりの壁の、残りの区間にも手すりを付ける', () => {
    const m = model([room('h', 'hall', rect(0, 0, 4000, 6000)), room('v', 'void', rect(4000, 0, 8000, 6000))], [wall('g', P(4000, 1000), P(4000, 6000), { drawn: 'thin' })]);
    expect(issues(m, 'rail')).toEqual([]);
    expect(issues(m, 'float').filter((x) => x.what.startsWith('f.metal'))).toEqual([]);
    cut('GUARD_RUNS');
    expect(issues(m, 'rail').reduce((s, x) => s + x.n, 0)).toBeGreaterThan(700);
  });
  it('手すりが天井までの壁に斜めに突き当たる所に、天井までの丸柱を立てない', () => {
    const edge = [P(4000, 0), P(5000, 6000)];
    const m = model([room('h', 'hall', [P(0, 0), ...edge, P(0, 6000)]), room('v', 'void', [edge[0], P(8000, 0), P(8000, 6000), edge[1]])], [wall('g', edge[0], edge[1], { drawn: 'thin' })]);
    // 突き当たり（壁の芯の交点）を真上から見て、天井の下に丸柱の天端があるか
    const post = () => {
      const g = building(m);
      const pts: THREE.Vector3[] = [];
      for (const mesh of g.children as THREE.Mesh[]) {
        if (!/^(int|ext)\.wall/.test(mesh.name)) continue;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pos as THREE.BufferAttribute, i));
      }
      // 外壁の面（z = ±0.08）に乗らない、交点のまわり 10cm の頂点
      return pts.filter((p) => p.y > 5 && Math.hypot(p.x - 4, p.z) < 0.1 && Math.abs(Math.abs(p.z) - 0.08) > 0.003).length;
    };
    expect(post()).toBe(0);
    cut('GUARD_RUNS');
    cut('SLANT_CORNERS'); // 斜めの突き当たりの丸柱そのものも、今は立てない（core/slantCorners.ts）
    expect(post()).toBeGreaterThan(0);
  });
  it('手すりの線に乗った切れ端・長い手すりに重なる短い弦を落とし、端のつながる弦は残す', () => {
    const line = { a: P(0, 0), b: P(3000, 0) };
    const nub = { a: P(1400, -70), b: P(1500, 70) };
    const dup = { a: P(2850, 10), b: P(2990, 5) };
    const next = { a: P(3000, 0), b: P(3130, 70) };
    const last = { a: P(3130, 70), b: P(3220, 180) };
    const all = [line, nub, dup, next, last];
    expect(isGuardNub(nub, all)).toBe(true);
    expect(isGuardNub(next, all)).toBe(false);
    expect(cleanGuards(all)).toEqual([line, next, last]);
  });
  it('曲がった手すりの続きの弦は、吹抜の部屋に接していなくても手すりにする（天井までの壁・背の高い壁はしない）', () => {
    const arc = { cx: 0, cy: 0, r: 1000 };
    const at = (d: number) => P(1000 * Math.cos((d * Math.PI) / 180), 1000 * Math.sin((d * Math.PI) / 180));
    const chord = (id: string, d: number, extra: Partial<Wall>) => wall(id, at(d), at(d + 15), { arc, ...extra } as Partial<Wall>);
    const ws = [chord('g', 0, { topMm: 1100 }), chord('m', 15, { topMm: 1100 }), chord('m2', 30, { topMm: 1100 }), chord('cut', 45, { topMm: 1100, drawn: 'cut' }), chord('full', -15, {})];
    expect(arcGuardMates(ws, (w) => w.id === 'g').map((w) => w.id)).toEqual(['m', 'm2']);
  });
  it('壁の沿っていない区間: 平行で近い壁だけを数え、短い残りは捨てる', () => {
    const s = { a: P(0, 0), b: P(4000, 0) };
    expect(uncoveredSpans(s, [{ a: P(1000, 20), b: P(3900, 20) }, { a: P(500, -500), b: P(500, 500) }, { a: P(0, 400), b: P(1000, 400) }], 150, 300)).toEqual([[0, 0.25]]);
  });
});

describe('家具・照明', () => {
  it('吹抜の脇の室内の木は、上の階の床を突き抜けない（高さは変えない）', () => {
    const m = model([room('h', 'hall', rect(0, 0, 4000, 6000)), room('v', 'void', rect(4000, 0, 8000, 6000), { voidGuard: 'wall' })], [], [{ kind: 'plant', x: 4230, y: 3000, h: 3.8 }]);
    expect(issues(m, 'pierce')).toEqual([]);
    const top = (x: BuildingModel) => new THREE.Box3().setFromObject(buildFurniture(x).mb.build(mat).children.find((c) => c.name === 'l.leafSpray')!).max.y;
    expect(top(m)).toBeGreaterThan(3.8);
    cut('TREE_FIT');
    expect(issues(m, 'pierce').some((x) => x.what.startsWith('l.'))).toBe(true);
  });
  it('真上に床がある所の木は、天井の下に収まる高さにする', () => {
    const m = model([room('h', 'hall', O)], [], [{ kind: 'plant', x: 4000, y: 3000, h: 3.2 }]);
    expect(issues(m, 'pierce')).toEqual([]);
    cut('TREE_FIT');
    expect(issues(m, 'pierce').length).toBeGreaterThan(0);
  });
  it('吹抜の下の食卓のペンダントは、吹抜の上の天井から吊る', () => {
    const m = model([room('h', 'hall', rect(0, 0, 4000, 6000)), room('v', 'void', rect(4000, 0, 8000, 6000))], [], [{ kind: 'dining', x: 6000, y: 3000, w: 1.8 }]);
    const lamps = () => issues(m, 'float').filter((x) => /lamp|shade/i.test(x.what));
    expect(lamps()).toEqual([]);
    cut('VOID_PENDANT');
    expect(lamps().length).toBeGreaterThan(0);
  });
  it('階段ぎわの造作の棚は、手前が段に少し掛かるなら段の手前で止める', () => {
    const st = { id: 's', minX: 3400, minY: 1000, maxX: 4310, maxY: 4600, kind: 'straight', turn: 'right', entry: 's', goesUp: true, treadPitch: 227 } as unknown as Floor['stairs'][number];
    // 背を x=3000 に付け、+x へ奥行 460（段に 60mm 掛かる）
    const m = model([room('h', 'hall', O)], [], [{ kind: 'builtin', variant: 'shelves', x: 3000, y: 2800, rot: 270, w: 1.6, d: 0.46 }], [st]);
    const reach = () => {
      let x = 0;
      for (const c of buildFurniture(m).mb.build(mat).children) {
        if (!c.name.startsWith('f.wood')) continue;
        const pos = (c as THREE.Mesh).geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) if (pos.getX(i) < 3.5 && pos.getZ(i) > 1.9 && pos.getZ(i) < 3.7) x = Math.max(x, pos.getX(i));
      }
      return x;
    };
    expect(reach()).toBeGreaterThan(3.3);
    expect(reach()).toBeLessThan(3.4);
    cut('SHELF_STAIR_FIT');
    expect(reach()).toBeCloseTo(3.46, 2);
  });
});
