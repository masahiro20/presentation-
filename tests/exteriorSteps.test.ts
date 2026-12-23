// 図面に描かれた外の土間・段・スロープ・塀・門柱（2026-12-22）:
//  - 戸の前の閉じた囲い = 土間、その外の細長い囲い = 段。段の数で高さを等分する
//  - 寸法線・タイルの目地・文字で切れた線にだまされない
//  - 3D には図面の形のまま立て、標準のポーチの箱は作らない。アプローチは段を下りた所から
//  - 壁と同じ塗りで家から離れて立つものは塀、塗りの無い独立の細長い四角は門柱
// 図面はどれも合成（お客様の図面の座標は入れない）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { readExteriorSteps, findTilePatches } from '../src/parser/exteriorSteps';
import { readExteriorFences } from '../src/parser/exteriorFences';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { buildBuilding } from '../src/scene/building';
import { buildFurniture } from '../src/scene/furniture';
import { buildLandscape, planExteriorOf } from '../src/scene/landscape';
import { buildStepSolids, stepSolidsOf } from '../src/scene/exteriorSteps3d';
import { unknownsOf } from '../src/core/readiness';
import { exteriorById } from '../src/styles/presets';
import type { Seg } from '../src/parser/walls';
import type { BuildingModel, Floor, Opening, Room, SiteData, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const S = (x0: number, y0: number, x1: number, y1: number, fill?: string): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.2, dashed: false, source: fill ? 'fill' : 'stroke', ...(fill ? { color: fill } : {}) });
const box = (x0: number, y0: number, x1: number, y1: number): Seg[] => [S(x0, y0, x1, y0), S(x1, y0, x1, y1), S(x1, y1, x0, y1), S(x0, y1, x0, y0)];
const flags = globalThis as { __NO_EXT_STEPS?: boolean; __NO_EXT_FENCES?: boolean; __NO_EXT_STEPS_UNKNOWN?: boolean; __NO_ROOF_CANOPY?: boolean; __NO_FLAT_STEP_SIDES?: boolean };
afterEach(() => {
  delete flags.__NO_EXT_STEPS;
  delete flags.__NO_EXT_FENCES;
  delete flags.__NO_EXT_STEPS_UNKNOWN;
  delete flags.__NO_ROOF_CANOPY;
  delete flags.__NO_FLAT_STEP_SIDES;
});
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const SITE: SiteData = { roads: [{ side: 'top', source: 'manual', widthMm: 4000 }], bounds: { top: -7000, bottom: 11000, left: -3000, right: 11500 } };
const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
const ENT: Opening = { id: 'e1', wallId: 'w0', kind: 'entrance', t0: 3000, t1: 3900, sill: 0, height: 2300 };
const floor = (): Floor => {
  const walls: Wall[] = O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: O, labelPos: P(4000, 3000), area: 48 }];
  return { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings: [ENT], walls };
};
/** 玄関（上の壁）の前の台 x 2500〜4500・奥行 1500 と、その先の段 2 つ（踏面 300） */
const PORCH = [S(2500, -75, 2500, -2100), S(4500, -75, 4500, -2100), S(2500, -1500, 4500, -1500), S(2500, -1800, 4500, -1800), S(2500, -2100, 4500, -2100)];
const bb = (p: Vec2[]) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) });
const read = (segs: Seg[], texts: Parameters<typeof readExteriorSteps>[2] = []) => readExteriorSteps(floor(), segs, texts).steps;
const style = exteriorById('hl-jolypat-grey');
const model = (segs: Seg[]): BuildingModel => {
  const f = floor();
  const steps = readExteriorSteps(f, segs, []).steps;
  f.exterior = { cars: [], trees: [], ...(steps.length ? { steps } : {}) };
  return { name: 't', floors: [f], northAngleDeg: 0, site: SITE, report };
};

describe('外の土間と段の読み取り', () => {
  it('戸の前の台と、その先の段を、図面の寸法で読み、段の数で高さを等分する', () => {
    const st = read(PORCH);
    const slab = st.filter((s) => s.kind === 'slab');
    const tr = st.filter((s) => s.kind === 'tread').sort((a, b) => a.depth! - b.depth!);
    expect(slab).toHaveLength(1);
    expect(tr).toHaveLength(2);
    const b = bb(slab[0].polygon);
    expect(b.x0).toBeCloseTo(2500, -2);
    expect(b.x1).toBeCloseTo(4500, -2);
    expect(b.y0).toBeCloseTo(-1500, -2);
    expect(slab[0].top).toBeCloseTo(1, 2);
    expect(tr[0].top).toBeCloseTo(2 / 3, 1);
    expect(tr[1].top).toBeCloseTo(1 / 3, 1);
  });
  it('__NO_EXT_STEPS で切ると読まない', () => {
    flags.__NO_EXT_STEPS = true;
    expect(read(PORCH)).toHaveLength(0);
  });
  it('閉じていない線（片側が開いた囲い）は土間にしない', () => {
    expect(read([S(2500, -75, 2500, -1500), S(2500, -1500, 4500, -1500)])).toHaveLength(0);
  });
  it('段の描かれていない台は「段なし」の印を付ける（3D では標準の踏み段・要確認に出す）', () => {
    const st = read([S(2500, -75, 2500, -1500), S(4500, -75, 4500, -1500), S(2500, -1500, 4500, -1500)]);
    expect(st).toHaveLength(1);
    expect(st[0].stepless).toBe(true);
  });
  it('文字で切れた段の線から、外へ漏れない', () => {
    // 「ポーチ」の文字の幅だけ台の先の線が切れている
    const cut = [...PORCH.filter((s) => !(s.a.y === -1500 && s.b.y === -1500)), S(2500, -1500, 3220, -1500), S(3780, -1500, 4500, -1500)];
    const st = read(cut, [{ str: 'ポーチ', x: 3500, y: -1500, size: 220, angle: 0 }]);
    expect(st.filter((s) => s.kind === 'tread')).toHaveLength(2);
    expect(bb(st.find((s) => s.kind === 'slab')!.polygon).y0).toBeCloseTo(-1500, -2);
  });
  it('「スロープ」の文字がある囲いは、戸の側が高い斜めの面', () => {
    const st = read([S(2500, -75, 2500, -4500), S(4500, -75, 4500, -4500), S(2500, -1500, 4500, -1500), S(2500, -4500, 4500, -4500)], [{ str: 'スロープ', x: 3500, y: -3000, size: 200, angle: 0 }]);
    const r = st.find((s) => s.kind === 'ramp');
    expect(r).toBeDefined();
    expect(r!.dir!.y).toBeLessThan(-0.9);
    expect(r!.low).toBeLessThan(0.05);
  });
  it('タイルの目地（同じ間隔の格子）は段と数えない', () => {
    const grid = [...box(2500, -1500, 4500, 0), ...[1, 2, 3, 4, 5].map((i) => S(2500 + i * 300, -1500, 2500 + i * 300, 0)), ...[1, 2, 3, 4].map((i) => S(2500, -i * 300, 4500, -i * 300))];
    expect(findTilePatches(grid).patches.length).toBeGreaterThan(0);
    expect(read(grid).filter((s) => s.kind === 'tread')).toHaveLength(0);
  });
});

describe('外の土間と段の 3D', () => {
  const land = (m: BuildingModel) => {
    const { meta } = buildBuilding(m, { exterior: style });
    return { meta, ...buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false }) };
  };
  it('台は戸の下端のすぐ下、段は等分の高さで立つ', () => {
    const y = stepSolidsOf(model(PORCH)).map((s) => Math.round(s.y * 100) / 100).sort((a, b) => b - a);
    expect(y).toEqual([0.47, 0.31, 0.16]);
  });
  it('段の無い台には、1 段 21cm 以下の踏み段を足す', () => {
    const st = stepSolidsOf(model([S(2500, -75, 2500, -1500), S(4500, -75, 4500, -1500), S(2500, -1500, 4500, -1500)]));
    const y = st.map((s) => s.y).sort((a, b) => b - a);
    expect(y.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < y.length; i++) expect(y[i] - (y[i + 1] ?? 0)).toBeLessThanOrEqual(0.211);
  });
  it('長さの無い壁が残っている家でも、段の側面が抜けない', () => {
    const sides = (nil: boolean) => {
      const m = model(PORCH);
      if (nil) m.floors[0].walls.push({ id: 'nil', a: P(8000, 6000), b: P(8000, 6000), thickness: 150, exterior: true, outsideSign: 1 });
      const mb = new MeshBuilder();
      buildStepSolids(mb, stepSolidsOf(m), m);
      return (mb as unknown as { buckets: Map<string, { pos: number[] }> }).buckets.get('l.porch')!.pos.length;
    };
    const whole = sides(false);
    expect(sides(true)).toBe(whole);
    flags.__NO_FLAT_STEP_SIDES = true;
    expect(sides(true)).toBeLessThan(whole);
  });
  it('アプローチは段を下りた先から道路まで続き、段の上を通らない', () => {
    const l = land(model(PORCH));
    const ap = l.plan.paving.filter((p) => p.key === 'l.approach').map((p) => ({ z0: Math.min(...p.pts.map((q) => q.z)), z1: Math.max(...p.pts.map((q) => q.z)) }));
    expect(ap.length).toBeGreaterThan(0);
    expect(Math.max(...ap.map((a) => a.z1))).toBeLessThan(-2.0);
    expect(Math.min(...ap.map((a) => a.z0))).toBeCloseTo(-7, 1);
  });
  it('平面図の舗装にも、読んだ土間・段が入る。__NO_EXT_STEPS では入らない', () => {
    expect(land(model(PORCH)).plan.paving.filter((p) => p.key === 'l.porch')).toHaveLength(3);
    flags.__NO_EXT_STEPS = true;
    expect(land(model(PORCH)).plan.paving.filter((p) => p.key === 'l.porch')).toHaveLength(0);
  });
});

describe('図面に描かれた屋根の下の玄関', () => {
  const canopy = (loop: Vec2[]) => {
    const m = model(PORCH);
    m.roofPatches = [{ id: 'P1', level: 1, at: P(4000, 3000), loop, kind: 'flat', source: 'plan' } as never];
    let n = 0;
    buildBuilding(m, { exterior: style }).mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => { if (o.userData.matKey === 'ext.canopy') n++; });
    return n;
  };
  const wide = [P(-500, -2200), P(8500, -2200), P(8500, 6500), P(-500, 6500)];
  it('屋根が玄関の前まで掛かっていれば、標準の庇を重ねない。軒の出だけなら庇を付ける', () => {
    expect(canopy(wide)).toBe(0);
    expect(canopy([P(-500, -500), P(8500, -500), P(8500, 6500), P(-500, 6500)])).toBe(1);
  });
  it('__NO_ROOF_CANOPY で切ると、屋根の下にも庇が付く', () => {
    flags.__NO_ROOF_CANOPY = true;
    expect(canopy(wide)).toBe(1);
  });
});

describe('狭い玄関の鉢', () => {
  const plants = () => {
    const m = model([]);
    const E = [P(3000, 0), P(4800, 0), P(4800, 1365), P(3000, 1365)];
    m.floors[0].rooms = [{ id: 'g1', name: '玄関', type: 'entrance', polygon: E, labelPos: P(3900, 700), area: 2.5 }];
    // 玄関のまわりの壁（下足入れは壁を背にする所にだけ置くので、壁の無い玄関には鉢も出ない）
    for (let i = 1; i < 4; i++) m.floors[0].walls.push({ id: `g${i}`, a: E[i], b: E[(i + 1) % 4], thickness: 120, exterior: false });
    return (buildFurniture(m).items.get(1) ?? []).filter((i) => i.kind === 'plant');
  };
  it('壁の外（玄関の戸の外）には立てない', () => {
    for (const p of plants()) expect(p.x > 3000 && p.x < 4800 && p.y > 0 && p.y < 1365).toBe(true);
  });
  it('__NO_ENTRANCE_POT_FIT で切ると、壁の外に出る', () => {
    (globalThis as { __NO_ENTRANCE_POT_FIT?: boolean }).__NO_ENTRANCE_POT_FIT = true;
    const out = plants().some((p) => p.x <= 3000 || p.x >= 4800 || p.y <= 0 || p.y >= 1365);
    delete (globalThis as { __NO_ENTRANCE_POT_FIT?: boolean }).__NO_ENTRANCE_POT_FIT;
    expect(out).toBe(true);
  });
});

describe('要確認', () => {
  const u = (m: BuildingModel) => unknownsOf(m).find((x) => x.key === 'exteriorSteps');
  it('高さは目安として、段の数と 1 段の高さを出す', () => {
    expect(u(model(PORCH))!.value).toContain('段 3 段（1 段 157mm）');
  });
  it('段の描かれていない土間・低すぎる段は、理由を添えて確からしさを下げる', () => {
    expect(u(model([S(2500, -75, 2500, -1500), S(4500, -75, 4500, -1500), S(2500, -1500, 4500, -1500)]))!.basis).toContain('描かれていない');
    const low = model(PORCH);
    low.floors[0].elevation = 200;
    expect(u(low)!.basis).toContain('低すぎる');
    expect(u(low)!.confidence).toBeLessThan(0.5);
  });
  it('読んだ外の段が無ければ出さない。__NO_EXT_STEPS_UNKNOWN で出さない', () => {
    expect(u(model([]))).toBeUndefined();
    flags.__NO_EXT_STEPS_UNKNOWN = true;
    expect(u(model(PORCH))).toBeUndefined();
  });
});

describe('塀・門柱', () => {
  const fill = (x0: number, y0: number, x1: number, y1: number): Seg[] => box(x0, y0, x1, y1);
  it('家から離れた、塗りの無い細長い四角は門柱', () => {
    const f = readExteriorFences(floor(), fill(3000, -3000, 4000, -2880));
    expect(f).toHaveLength(1);
    expect(f[0].kind).toBe('post');
    flags.__NO_EXT_FENCES = true;
    expect(readExteriorFences(floor(), fill(3000, -3000, 4000, -2880))).toHaveLength(0);
  });
  it('家にくっついた四角（室外機・袖など）は門柱にしない', () => {
    expect(readExteriorFences(floor(), fill(3000, -250, 4000, -130))).toHaveLength(0);
  });
  it('読んだ門柱は 3D に立つ', () => {
    const m = model(PORCH);
    m.floors[0].exterior!.fences = readExteriorFences(m.floors[0], fill(5500, -3000, 6500, -2880));
    const { meta } = buildBuilding(m, { exterior: style });
    const l = buildLandscape(meta, style, m.site, planExteriorOf(m), m.siteLevels, { town: false });
    const has = [...l.parts.props.map((q) => q.mb)].some((mb) => {
      let ok = false;
      mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.userData.matKey === 'ext.wall') ok = true;
      });
      return ok;
    });
    expect(has).toBe(true);
  });
});
