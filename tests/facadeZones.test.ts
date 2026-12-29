import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { attachFacadeMarks, heightsFromElevation, kindOfText, latticeRuns, placeFacade, readFacadeMarks } from '../src/parser/elevationFinish';
import type { ElevationView } from '../src/parser/elevationWindows';
import type { PageVectors, RawSegment } from '../src/parser/pdfExtract';
import type { ExteriorStyle } from '../src/styles/presets';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { buildFacadeLattices, exteriorForFacade, facadeZoneSpec, paintFacade, zoneKey } from '../src/scene/facadeZones3d';
import { facadeUnknowns } from '../src/core/facadeUnknown';
import type { BuildingModel, FacadeZone, Floor, Wall } from '../src/core/types';

const G = globalThis as { __NO_FACADE_ZONES?: boolean };
afterEach(() => {
  delete G.__NO_FACADE_ZONES;
});

/** 1pt = 10mm の立面図のページ。u・z（mm）で線を引く */
const MM = 10;
const GL = 1000;
const seg = (u0: number, z0: number, u1: number, z1: number): RawSegment => ({ a: { x: 100 + u0 / MM, y: GL - z0 / MM }, b: { x: 100 + u1 / MM, y: GL - z1 / MM }, width: 0.1, dashed: false, source: 'stroke', color: '#000' });
const rect = (u0: number, z0: number, u1: number, z1: number) => [seg(u0, z0, u1, z0), seg(u0, z1, u1, z1), seg(u0, z0, u0, z1), seg(u1, z0, u1, z1)];
/** 45° の斜線を敷く */
const hatch = (u0: number, z0: number, u1: number, z1: number, pitch = 100) => {
  const out: RawSegment[] = [];
  for (let c = u0 - z1; c < u1 - z0; c += pitch) {
    // u - z = c
    const a = Math.max(u0, z0 + c);
    const b = Math.min(u1, z1 + c);
    if (b - a > 20) out.push(seg(a, a - c, b, b - c));
  }
  return out;
};
const page = (segments: RawSegment[], texts: PageVectors['texts'] = []): PageVectors => ({ pageIndex: 0, width: 2000, height: 1200, segments, curves: [], fills: [], texts }) as unknown as PageVectors;
const view = (facing: ElevationView['facing'] = 'S', width = 8000): ElevationView => ({ facing, pageIndex: 0, mmPerPt: MM, width, windows: [], scaleFromLabels: true, glY: GL, bx0: 100, bx1: 100 + width / MM, levelLines: [{ u0: 0, z0: 6200, u1: width, z1: 6200 }] });

const wall = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<Wall> = {}): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 150, exterior: true, ...extra }) as Wall;
const floor = (level: number, elevation: number): Floor =>
  ({
    level,
    elevation,
    height: 2800,
    ceilingHeight: 2400,
    // 外面で 8000 × 6000
    walls: [wall(`s${level}`, 75, 5925, 7925, 5925), wall(`n${level}`, 75, 75, 7925, 75), wall(`w${level}`, 75, 75, 75, 5925), wall(`e${level}`, 7925, 75, 7925, 5925)],
    openings: [],
    rooms: [],
    outline: [[{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }]],
  }) as unknown as Floor;
const floors = () => [floor(1, 600), floor(2, 3400)];
const place = (v: ElevationView) => [{ v, axis: 0, off: 0, byWindows: true }] as never;

describe('立面図の仕上げの範囲', () => {
  it('斜線を敷いた範囲を、縁の線にそろえて 1 つの四角で読む', () => {
    const m = readFacadeMarks(page([...rect(2000, 3200, 5000, 6200), ...hatch(2000, 3200, 5000, 6200)]), view());
    expect(m.zones).toHaveLength(1);
    expect(m.zones[0]).toMatchObject({ pattern: 'hatch' });
    for (const [got, want] of [[m.zones[0].u0, 2000], [m.zones[0].u1, 5000], [m.zones[0].z0, 3200], [m.zones[0].z1, 6200]]) expect(Math.abs(got - want)).toBeLessThan(15);
  });

  it('窓と窓の間の細い帯も、高さの違う範囲として残す', () => {
    const m = readFacadeMarks(page([...rect(2000, 3200, 4000, 4000), ...hatch(2000, 3200, 4000, 4000), ...rect(2950, 800, 3100, 3200), ...hatch(2950, 800, 3100, 3200)]), view());
    expect(m.zones.some((z) => z.u1 - z.u0 < 200 && z.z0 < 900)).toBe(true);
    expect(m.zones.some((z) => z.z0 > 3100 && z.z1 > 3900)).toBe(true);
  });

  it('戸の開きの斜め線・破線の切れ端・1 本ずつの斜線は範囲にしない', () => {
    const swing = [seg(1000, 600, 1800, 1700), seg(1800, 1700, 1000, 2700)];
    const dashes = Array.from({ length: 30 }, (_, i) => seg(4000 + i * 60, 1000 + i * 60, 4030 + i * 60, 1030 + i * 60));
    expect(readFacadeMarks(page([...swing, ...dashes]), view()).zones).toEqual([]);
  });

  it('等しい間隔の水平な線は横張りの範囲。窓で切れていても続きとして読み、番号の引き出しを仕上表へつなぐ', () => {
    const lines: RawSegment[] = [];
    for (let z = 3400; z <= 6100; z += 300) {
      if (z > 4200 && z < 5200) lines.push(seg(0, z, 3000, z), seg(4600, z, 8000, z));
      else lines.push(seg(0, z, 8000, z));
    }
    const v = view();
    v.windows = [{ u0: 3000, u1: 4600, z0: 4250, z1: 5150 } as never];
    const p = page([...lines, seg(7000, 5000, 8600, 5000)], [{ str: '④', cx: 100 + 8800 / MM, cy: GL - 5000 / MM, size: 20, width: 20, angle: 0 }]);
    const m = readFacadeMarks(p, v);
    expect(m.zones).toHaveLength(1);
    expect(m.zones[0]).toMatchObject({ pattern: 'courses', mark: '④' });
    attachFacadeMarks([p], [v]);
    const f = placeFacade(floors(), place(v), [{ part: '外壁③', text: '塗り壁' }, { part: '外壁④', text: 'ガルバリウム鋼板 横葺き', color: 'ギングロ' }])!;
    expect(f.zones[0]).toMatchObject({ kind: 'metal', color: 'ギングロ', s0: 0, s1: 8000 });
  });

  it('れんが・タイルの目地（段の間を短い縦の線が渡る）は横張りと読まない', () => {
    const s: RawSegment[] = [];
    for (let i = 0; i < 20; i++) {
      s.push(seg(0, 600 + i * 100, 8000, 600 + i * 100));
      for (let u = i % 2 ? 0 : 150; u < 8000; u += 300) s.push(seg(u, 600 + i * 100, u, 700 + i * 100));
    }
    expect(readFacadeMarks(page(s), view()).zones).toEqual([]);
  });

  it('範囲の下の端に掛かる窓があっても、窓の所だけ欠けない', () => {
    const lines: RawSegment[] = [];
    for (let z = 3400; z <= 6100; z += 300) lines.push(...(z < 4200 ? [seg(0, z, 3000, z), seg(4600, z, 8000, z)] : [seg(0, z, 8000, z)]));
    const v = view();
    v.windows = [{ u0: 3000, u1: 4600, z0: 3300, z1: 4150 } as never];
    const m = readFacadeMarks(page(lines), v);
    expect(m.zones).toHaveLength(1);
    expect(m.zones[0].z0).toBeLessThan(3450);
  });

  it('壁に掛からない範囲（庭の塀・屋根）と、家じゅうを覆う模様は張り分けにしない', () => {
    const v = view();
    // 屋根より上
    const p = page([...rect(2000, 6400, 5000, 7600), ...hatch(2000, 6400, 5000, 7600)]);
    v.levelLines = [{ u0: 0, z0: 8000, u1: 8000, z1: 8000 }];
    attachFacadeMarks([p], [v]);
    expect(placeFacade(floors(), place(v))).toBeNull();
    const all = view();
    const q = page([...rect(0, 100, 8000, 6200), ...hatch(0, 100, 8000, 6200)]);
    attachFacadeMarks([q], [all]);
    expect(placeFacade(floors(), place(all))).toBeNull();
  });

  it('__NO_FACADE_ZONES で何も読まない', () => {
    G.__NO_FACADE_ZONES = true;
    const v = view();
    attachFacadeMarks([page([...rect(2000, 3200, 5000, 6200), ...hatch(2000, 3200, 5000, 6200)])], [v]);
    expect(placeFacade(floors(), place(v))).toBeNull();
  });

  it('仕上表の文字から素材の種類を決める', () => {
    expect(kindOfText('ガルバリウム鋼板 アポロルーフ貼り')).toBe('metal');
    expect(kindOfText('塗り壁材 調色')).toBe('plaster');
    expect(kindOfText('〇〇〇〇')).toBe('unknown');
  });
});

describe('立面図の縦格子', () => {
  const slats = (n: number, u = 200) => Array.from({ length: n }, (_, i) => rect(u + i * 70, 2700, u + i * 70 + 30, 7400)).flat();

  it('閉じた細い四角が等しい間隔で並ぶ所だけを読む', () => {
    const l = (s: RawSegment[]) => s.map((q) => ({ u0: Math.min(q.a.x, q.b.x) * MM - 1000, u1: Math.max(q.a.x, q.b.x) * MM - 1000, z0: (GL - q.a.y) * MM, z1: (GL - q.b.y) * MM }));
    const r = latticeRuns(l(slats(16)));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ count: 16, slat: 30, z0: 2700, z1: 7400 });
    // 上下の閉じない縦線（縦張りの目地）
    expect(latticeRuns(l(Array.from({ length: 20 }, (_, i) => seg(i * 100, 600, i * 100, 6000))))).toEqual([]);
  });

  it('平面図で読んだ格子と同じ所にあれば、高さだけを渡して二重に立てない', () => {
    const fs = floors();
    fs[0].exterior = { lattices: [{ a: { x: 215, y: 6200 }, b: { x: 1265, y: 6200 }, count: 16, slat: 30, depth: 60 }] } as never;
    const v = view();
    v.levelLines = [{ u0: 0, z0: 8000, u1: 8000, z1: 8000 }];
    attachFacadeMarks([page(slats(16))], [v]);
    const f = placeFacade(fs, place(v))!;
    expect(f.lattices).toHaveLength(1);
    expect(heightsFromElevation(fs, f)).toBe(1);
    expect((fs[0].exterior as { lattices: { top?: number }[] }).lattices[0].top).toBe(7400);
    expect(f.lattices).toEqual([]);
  });
});

describe('張り分けを 3D の外壁に付ける', () => {
  const zone = (o: Partial<FacadeZone> = {}): FacadeZone => ({ n: { x: 0, y: 1 }, r: { x: 1, y: 0 }, s0: 2000, s1: 5000, z0: 3000, z1: 13000, pattern: 'hatch', kind: 'unknown', area: 9, ...o });
  const model = (zones: FacadeZone[], fs = floors()) => ({ floors: fs, facade: { zones, lattices: [] } }) as unknown as BuildingModel;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  /** 南の壁（z = 6）と、奥の壁（z = 2） */
  const walls = () => {
    const mb = new MeshBuilder();
    mb.quad('ext.wall', V(0, 0, 6), V(8, 0, 6), V(8, 6, 6), V(0, 6, 6));
    mb.quad('ext.wall', V(0, 0, 2), V(8, 0, 2), V(8, 6, 2), V(0, 6, 2));
    return mb;
  };
  const areaOf = (mb: MeshBuilder, key: string) => {
    const g = mb.build(() => new THREE.MeshBasicMaterial());
    let s = 0;
    for (const m of g.children as THREE.Mesh[]) {
      if (m.userData.matKey !== key) continue;
      const p = m.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i += 3) s += new THREE.Triangle(...([0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3])).getArea();
    }
    return s;
  };

  it('いちばん外の壁の、範囲の中だけが別の材料になる（面積は変わらない）', () => {
    const mb = walls();
    const m = model([zone()]);
    expect(paintFacade(mb, m)).toBeCloseTo(9, 3);
    expect(areaOf(mb, zoneKey(zone()))).toBeCloseTo(9, 3);
    expect(areaOf(mb, 'ext.wall')).toBeCloseTo(96 - 9, 3);
  });

  it('横張りの範囲の下に短く残る壁は下の端まで続け、手前の下の階の壁の天端に掛かっただけの所は塗らない', () => {
    const mb = new MeshBuilder();
    // 2 階の壁（奥・下の端 2.6m）と、手前の 1 階の壁（天端 3.3m）
    mb.quad('ext.wall', V(0, 2.6, 5), V(8, 2.6, 5), V(8, 6, 5), V(0, 6, 5));
    mb.quad('ext.wall', V(0, 0, 6), V(8, 0, 6), V(8, 3.3, 6), V(0, 3.3, 6));
    const z = zone({ s0: 0, s1: 8000, z0: 3000, pattern: 'courses', kind: 'metal' });
    expect(paintFacade(mb, model([z]))).toBeCloseTo(8 * 3.4, 3);
    expect(areaOf(mb, 'ext.wall')).toBeCloseTo(8 * 3.3, 3);
  });

  it('張り出しの下で奥の壁の上端だけに掛かった細い帯は塗らない', () => {
    const mb = new MeshBuilder();
    // 張り出した 2 階の壁（手前・下の端 3.6m）と、その下の奥の 1 階の壁
    mb.quad('ext.wall', V(0, 3.6, 6), V(8, 3.6, 6), V(8, 6, 6), V(0, 6, 6));
    mb.quad('ext.wall', V(0, 0, 5), V(8, 0, 5), V(8, 3.8, 5), V(0, 3.8, 5));
    const z = zone({ s0: 0, s1: 8000, z0: 3000, pattern: 'courses', kind: 'metal' });
    expect(paintFacade(mb, model([z]))).toBeCloseTo(8 * 2.4, 3);
  });

  it('人が「通常」と決めた壁は、図面の範囲でも替えない', () => {
    const mb = walls();
    const fs = floors();
    for (const f of fs) f.walls[0].accent = false;
    expect(paintFacade(mb, model([zone()], fs))).toBe(0);
    expect(areaOf(mb, 'ext.wall')).toBeCloseTo(96, 3);
  });

  it('切り替え・範囲の無いモデルでは、形に触らない', () => {
    const mb = walls();
    G.__NO_FACADE_ZONES = true;
    expect(paintFacade(mb, model([zone()]))).toBe(0);
    delete G.__NO_FACADE_ZONES;
    expect(paintFacade(mb, { floors: floors() } as unknown as BuildingModel)).toBe(0);
    const ext = { accentRule: 'entrance' } as unknown as ExteriorStyle;
    expect(exteriorForFacade(ext, { floors: [] } as unknown as BuildingModel)).toBe(ext);
    expect(exteriorForFacade(ext, model([zone()])).accentRule).toBe('none');
  });

  it('材料: 画面で選んだ商品 → 図面の素材 → 外壁から少し離した色', () => {
    const wall = { pattern: 'plaster' as const, color: '#e8e6e1' };
    const accent = { pattern: 'wood' as const, color: '#a5845f' };
    const unknown = zoneKey(zone());
    const metal = zoneKey(zone({ pattern: 'courses', kind: 'metal', color: 'ギングロ' }));
    expect(facadeZoneSpec(metal, { wall, accent }, wall, 'acc.wood')).toBe(accent);
    expect(facadeZoneSpec(metal, { wall }, wall, 'acc.none')).toBe(wall);
    expect(facadeZoneSpec(metal, { wall }, wall)).toMatchObject({ pattern: 'lapSiding', color: '#34383d' });
    const u = new THREE.Color(facadeZoneSpec(unknown, { wall }, wall).color);
    const w = new THREE.Color(wall.color);
    expect(u.getHex()).not.toBe(w.getHex());
    // 青み寄り・暗すぎない
    expect(u.b).toBeGreaterThan(u.r);
    expect(u.getHSL({ h: 0, s: 0, l: 0 }).l).toBeGreaterThan(0.5);
  });

  it('縦格子は立つ面が分かるときだけ、本数どおりに立てる', () => {
    const l = { n: { x: 0, y: 1 }, r: { x: 1, y: 0 }, s0: 200, s1: 1280, z0: 2700, z1: 7400, count: 16, slat: 30 };
    const m = { floors: floors(), facade: { zones: [], lattices: [l] } } as unknown as BuildingModel;
    const mb = new MeshBuilder();
    buildFacadeLattices(mb, m);
    expect(mb.isEmpty()).toBe(true);
    m.facade!.lattices[0].face = 6000;
    buildFacadeLattices(mb, m);
    const box = new THREE.Box3().setFromObject(mb.build(() => new THREE.MeshBasicMaterial()));
    expect(box.min.z).toBeGreaterThan(6);
    expect(box.max.y).toBeCloseTo(7.4, 3);
    expect(box.max.x).toBeCloseTo(1.28, 3);
  });

  it('要確認に出る（素材の無い範囲は低い確からしさ・見積は 1 種類のまま）', () => {
    const [u] = facadeUnknowns(model([zone()]));
    expect(u).toMatchObject({ key: 'facadeZones', confidence: 0.4 });
    expect(u.basis).toContain('見積の外壁は 1 種類のまま');
    expect(facadeUnknowns({ floors: [] } as unknown as BuildingModel)).toEqual([]);
  });
});
