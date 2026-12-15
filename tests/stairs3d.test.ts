// 3D の階段: 上下の組がそろっていない読み取りでも立つ・床の開口が立てた形と合う・断面の切り口が白い蓋にならない・壁際の桁が壁に埋まらない
// （合成の 2 階建て。8m × 6m、西の外壁沿いに階段）
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildBuilding, stairVoidsFor } from '../src/scene/building';
import { verticalClip } from '../src/scene/meshBuilder';
import { sectionShots } from '../src/scene/shots';
import { stairFootprint } from '../src/core/stairs';
import { planStairs } from '../src/core/stairPlan';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Stair, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const wall = (id: string, a: Vec2, b: Vec2, exterior = true): Wall => ({ id, a, b, thickness: 150, exterior, ...(exterior ? { outsideSign: 1 as const } : {}) }) as Wall;
const style = exteriorById('hl-jolypat-grey');
const O = rect(0, 0, 8000, 6000);
const floor = (level: number, stairs: Stair[], extraWalls: Wall[] = []): Floor => ({
  level,
  elevation: 500 + (level - 1) * 2900,
  height: 2900,
  ceilingHeight: 2400,
  outline: [O],
  rooms: [{ id: `r${level}`, name: level === 1 ? 'LDK' : 'ホール', type: level === 1 ? 'ldk' : 'hall', polygon: O, labelPos: { x: 4000, y: 3000 }, area: 48 }],
  stairs,
  openings: [],
  walls: [wall(`n${level}`, O[0], O[1]), wall(`e${level}`, O[1], O[2]), wall(`s${level}`, O[2], O[3]), wall(`w${level}`, O[3], O[0]), ...extraWalls],
});
const model = (f1: Stair[], f2: Stair[], walls1: Wall[] = []): BuildingModel => ({
  name: 't',
  floors: [floor(1, f1, walls1), floor(2, f2)],
  northAngleDeg: 0,
  report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
});
const stair = (id: string, x0: number, y0: number, x1: number, y1: number, o: Partial<Stair> = {}): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'straight', entry: 's', goesUp: true, ...o }) as Stair;

/** 範囲（m）の中にある頂点を、素材ごとに数える */
function census(m: BuildingModel, box: { x: [number, number]; y: [number, number]; z: [number, number] }, opts: Record<string, unknown> = {}): Record<string, number> {
  const { mb } = buildBuilding(m, { exterior: style, ...opts });
  const g = mb.build(() => new THREE.MeshBasicMaterial());
  const n: Record<string, number> = {};
  for (const mesh of g.children as THREE.Mesh[]) {
    const pos = mesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (x < box.x[0] || x > box.x[1] || y < box.y[0] || y > box.y[1] || z < box.z[0] || z > box.z[1]) continue;
      n[mesh.name] = (n[mesh.name] ?? 0) + 1;
    }
  }
  return n;
}
const of = (n: Record<string, number>, prefix: string) =>
  Object.entries(n)
    .filter(([k]) => k === prefix || k.startsWith(prefix + '@'))
    .reduce((s, [, v]) => s + v, 0);

describe('上の階の図にしか無い階段', () => {
  // 2 階の図: 西の壁沿いの直階段（降り口は北）。1 階の図には階段が読めていない
  const m = () => model([], [stair('F2-S1', 75, 1000, 985, 4185, { goesUp: false, entry: 'n' })]);
  const zone = { x: [0.09, 1.2] as [number, number], y: [0.52, 3.5] as [number, number], z: [0.9, 4.3] as [number, number] };

  it('1 階から 2 階へ、踏板のある階段が立つ（以前は立たず、2 階の床に穴だけがあいていた）', () => {
    const n = census(m(), zone);
    expect(of(n, 'int.stairs')).toBeGreaterThan(100);
    expect(of(n, 'f.metal')).toBeGreaterThan(0);
  });

  it('2 階の床の開口は、立てた階段の形と同じ', () => {
    const mm = m();
    const p = planStairs(mm).stairs[0];
    expect(stairVoidsFor(mm, mm.floors[1])).toEqual(stairFootprint(p.stair));
    expect(stairVoidsFor(mm, mm.floors[0])).toEqual([]);
  });
});

describe('段が納まらない読み取りで、成り立つ形が決められないとき', () => {
  it('階段は立てず、上の階の床に穴もあけない（知らせは buildCheck に出る）', () => {
    const mm = model([stair('F1-S1', 75, 3185, 985, 4185)], []);
    expect(planStairs(mm).stairs).toEqual([]);
    expect(stairVoidsFor(mm, mm.floors[1])).toEqual([]);
    const n = census(mm, { x: [0.09, 1.2], y: [0.52, 3.5], z: [2.9, 4.3] });
    expect(of(n, 'int.stairs')).toBe(0);
  });
});

describe('断面・輪切りの切り口', () => {
  // 折り返し階段（1,820 × 2,730。南から昇り、北で折り返す）。昇り口の列は木の箱
  const m = () => model([stair('F1-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's' })], [stair('F2-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's', goesUp: false })]);
  const lane = () => {
    // 昇り口の列（最初の段）の幅の真ん中を、昇る向きに沿って切る
    const p = planStairs(m()).stairs[0];
    return p.stair;
  };
  /** 切断面（x = 一定）の上の、階段の中だけの頂点（壁・床の切り口は入れない: 床の上 5cm〜2 階の床の下 40cm、壁から離れた所） */
  const onPlane = (x: number, flags: Record<string, boolean> = {}) => {
    const g = globalThis as unknown as Record<string, boolean | undefined>;
    for (const k of Object.keys(flags)) g[k] = flags[k];
    try {
      return census(m(), { x: [x - 0.0005, x + 0.0005], y: [0.55, 3.0], z: [1.2, 3.5] }, { clip: verticalClip(1, 0, x) });
    } finally {
      for (const k of Object.keys(flags)) delete g[k];
    }
  };

  it('切り口は白い面（cut.face）でなく、踏板・木の箱の板の小口になる', () => {
    const s = lane();
    expect(s.kind).toBe('u');
    // 東の列（x 985〜1895）と西の列（x 75〜985）のそれぞれ真ん中
    for (const x of [0.53, 1.44]) {
      const now = onPlane(x);
      expect(of(now, 'cut.face')).toBe(0);
      expect(of(now, 'int.stairs') + of(now, 'int.stairsMass')).toBeGreaterThan(20);
    }
  });

  it('以前の作り（木の塊を白い蓋で閉じる）は、切り口に大きな白い面が出ていた', () => {
    const old = [0.53, 1.44].map((x) => onPlane(x, { __NO_STAIR_CAP_SELF: true, __NO_STAIR_BOX_SHELL: true }));
    expect(old.reduce((s, n) => s + of(n, 'cut.face'), 0)).toBeGreaterThan(0);
  });

  it('切らない絵（室内・外観）の木の箱は、今までどおり木の塊', () => {
    const a = census(m(), { x: [0.09, 1.9], y: [0.52, 3.5], z: [1.0, 3.8] });
    (globalThis as { __NO_STAIR_BOX_SHELL?: boolean }).__NO_STAIR_BOX_SHELL = true;
    try {
      const b = census(m(), { x: [0.09, 1.9], y: [0.52, 3.5], z: [1.0, 3.8] });
      expect(of(a, 'int.stairsMass')).toBe(of(b, 'int.stairsMass'));
      expect(of(a, 'int.stairs')).toBe(of(b, 'int.stairs'));
    } finally {
      delete (globalThis as { __NO_STAIR_BOX_SHELL?: boolean }).__NO_STAIR_BOX_SHELL;
    }
  });
});

describe('壁に沿う側のささら桁', () => {
  // 西の外壁（芯 x = 0・厚 150 → 室内の面 x = 75）に、範囲の端を壁の芯に合わせた直階段（x 0〜910）
  const m = () => model([stair('F1-S1', 0, 1000, 910, 4185)], [stair('F2-S1', 0, 1000, 910, 4185, { goesUp: false, entry: 'n' })]);
  const metalX = (flags: Record<string, boolean> = {}) => {
    const g = globalThis as unknown as Record<string, boolean | undefined>;
    for (const k of Object.keys(flags)) g[k] = flags[k];
    try {
      const { mb } = buildBuilding(m(), { exterior: style });
      const grp = mb.build(() => new THREE.MeshBasicMaterial());
      const xs: number[] = [];
      for (const mesh of grp.children as THREE.Mesh[]) {
        if (mesh.name !== 'f.metal') continue;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) if (pos.getZ(i) > 1.0 && pos.getZ(i) < 4.2 && pos.getY(i) > 0.5 && pos.getY(i) < 3.4 && pos.getX(i) < 0.3) xs.push(pos.getX(i));
      }
      return xs;
    } finally {
      for (const k of Object.keys(flags)) delete g[k];
    }
  };

  it('桁は壁の面の室内側に出る（壁の中に埋まらない）', () => {
    const xs = metalX();
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0.075);
    expect(Math.min(...xs)).toBeLessThan(0.1);
  });

  it('以前は、踏板の小口の位置（壁の芯）に置いていて、壁の中に埋まっていた', () => {
    const xs = metalX({ __NO_STAIR_STRINGER_INSET: true });
    expect(Math.min(...xs)).toBeLessThan(0.075);
  });
});

describe('断面パース（階段まわり）の切る位置', () => {
  const meta = (m: BuildingModel) => buildBuilding(m, { exterior: style }).meta;
  const road = new THREE.Vector3(0, 0, 1);

  it('折り返し階段は、真ん中の腰壁でなく、手前の列の真ん中で切る', () => {
    const m = model([stair('F1-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's' })], [stair('F2-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's', goesUp: false })]);
    const s = sectionShots(m, meta(m), road).find((q) => q.id === 'section-1')!;
    const sec = s.section!;
    // 切断面は x = 一定。階段の中心（x = 985）から、列の幅の半分（455）だけずれる
    expect(Math.abs(sec.nz)).toBeLessThan(1e-6);
    const x = sec.d / sec.nx;
    expect(Math.abs(Math.abs(x - 0.985) - 0.455)).toBeLessThan(0.002);
  });

  it('列の真ん中に平行な壁があるときは、列の中でずらして、壁の中を切らない', () => {
    const mk = (walls: Wall[]) => model([stair('F1-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's' })], [stair('F2-S1', 75, 1000, 1895, 3730, { kind: 'u', entry: 's', goesUp: false })], walls);
    const xOf = (m: BuildingModel) => {
      const sec = sectionShots(m, meta(m), road).find((q) => q.id === 'section-1')!.section!;
      return sec.d / sec.nx;
    };
    // 壁の無いときの切る位置（列の真ん中）に、階段の先（y 4000〜6000）の間仕切りを通す
    const x0 = xOf(mk([]));
    const onPlane = wall('p1', { x: x0 * 1000, y: 4000 }, { x: x0 * 1000, y: 6000 }, false);
    const x1 = xOf(mk([onPlane]));
    // 壁の面（厚 150 の半分 75）の外へ出る。列の中（中心から 150 以上・外側の壁から 150 以上）にとどまる
    expect(Math.abs(x1 - x0)).toBeGreaterThanOrEqual(0.099);
    expect(Math.abs(x1 - x0)).toBeLessThanOrEqual(0.31);
    expect(Math.abs(x1 - 0.985)).toBeGreaterThan(0.15);
    const g = globalThis as { __NO_SECTION_WALL_NUDGE?: boolean };
    g.__NO_SECTION_WALL_NUDGE = true;
    try {
      expect(xOf(mk([onPlane]))).toBeCloseTo(x0, 3);
    } finally {
      delete g.__NO_SECTION_WALL_NUDGE;
    }
  });

  it('1 階の図に階段が無くても、上の階の図から立てた階段を通る', () => {
    const m = model([], [stair('F2-S1', 75, 1000, 985, 4185, { goesUp: false, entry: 'n' })]);
    const sec = sectionShots(m, meta(m), road).find((q) => q.id === 'section-1')!.section!;
    expect(Math.abs(sec.nz)).toBeLessThan(1e-6);
    expect(sec.d / sec.nx).toBeCloseTo(0.53, 2);
  });
});
