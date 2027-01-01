import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { FINISH_CATEGORIES, stylesFor } from '../src/coordinate/catalog';
import { CANDIDATES } from '../src/styles/heroCandidates';
import { applyLayouts, HEROES, layNote, layTarget, type HeroDef } from '../src/styles/heroList';
import { ALBEDO, heroMaterial, realAlbedo } from '../src/styles/heroMaterials';
import { DEFAULT_DESIGN, EXTERIOR_STYLES, INTERIOR_STYLES } from '../src/styles/presets';

const g = globalThis as { __FOCUS?: Record<string, boolean> };
const products = new Set(FINISH_CATEGORIES.flatMap((c) => c.products.map((p) => p.id)));
const tex = () => ({ map: new THREE.Texture(), normalMap: new THREE.Texture(), roughnessMap: new THREE.Texture(), mean: [0.3, 0.2, 0.1] as [number, number, number], meanRough: 0.5 });

describe('実寸で作る 12 点の素材', () => {
  beforeEach(() => void (g.__FOCUS = { heroMats: true }));
  afterEach(() => void delete g.__FOCUS);

  it('候補は 20 点、作り直したものは 12 点で、どれも今の一覧の品番にひも付く', () => {
    expect(CANDIDATES).toHaveLength(20);
    expect(CANDIDATES.filter((c) => c.hero)).toHaveLength(12);
    for (const c of CANDIDATES) expect(products.has(c.product), c.product).toBe(true);
    for (const d of Object.values(HEROES) as HeroDef[]) for (const p of d.products) expect(products.has(p), p).toBe(true);
    for (const c of CANDIDATES) if (c.hero) expect(HEROES[c.hero].products).toContain(c.product);
  });

  it('切のときは、どのテイストの素材にも印が付かない（着手前と同じ）', () => {
    g.__FOCUS = { heroMats: false };
    for (const i of INTERIOR_STYLES) expect(JSON.stringify(stylesFor({ ...DEFAULT_DESIGN, interiorId: i.id, layouts: { floor: { turn: true } } }))).not.toMatch(/"hero"|"lay"/);
  });

  it('品番を選ぶと、その品番の質感になる。12 点に無い品番は、今の質感のまま', () => {
    const f = (id: string) => stylesFor({ ...DEFAULT_DESIGN, finishes: { floor: id } }).int.floor.hero;
    expect(f('floor.iemon.clear')).toBe('oak158');
    expect(f('floor.denver')).toBe('denver600');
    expect(f('floor.prairie.nara')).toBeUndefined();
    const k = stylesFor({ ...DEFAULT_DESIGN, finishes: { kitchen: 'kitchen.custom.oak', cupboard: 'cup.counter.shelf' } }).int.furniture;
    expect([k.cabinet.hero, k.counter.hero]).toEqual(['oakVeneer', 'inoxVib']);
  });

  it('木の質感は木に、石の質感は石にだけ付く（全テイスト）', () => {
    for (const i of INTERIOR_STYLES)
      for (const e of EXTERIOR_STYLES.slice(0, 4)) {
        const s = stylesFor({ ...DEFAULT_DESIGN, interiorId: i.id, exteriorId: e.id });
        for (const m of [s.int.floor, s.int.wetFloor, s.int.entranceFloor, s.int.wall, s.int.door, s.int.furniture.wood, s.ext.wall]) {
          const k = m.hero && HEROES[m.hero].kind;
          if (k === 'plank') expect(m.pattern).toBe('woodFloor');
          if (k === 'veneer') expect(m.pattern).toBe('wood');
          if (k === 'tile') expect(['tileFloor', 'solido']).toContain(m.pattern);
        }
      }
  });

  it('白い壁は真っ白にしない・黒は真っ黒にしない', () => {
    const w = realAlbedo('#ffffff');
    expect(Math.max(w.r, w.g, w.b)).toBeCloseTo(ALBEDO[1], 5);
    const b = realAlbedo('#000000');
    expect(Math.max(b.r, b.g, b.b)).toBeGreaterThan(0);
    const m = realAlbedo('#808080');
    expect(m.r).toBeCloseTo(new THREE.Color('#808080').r, 5);
  });

  it('板の長さは、写真の継ぎ目をまたがない長さに収まる（乱尺・半分ずらし・1/3 ずらし）', () => {
    for (const id of ['oak158', 'oak150', 'mocha158'] as const)
      for (const stagger of [undefined, 'half', 'third'] as const) {
        const u = heroMaterial(id, { pattern: 'woodFloor', color: '#cdb089', size: 0.158 }, tex(), { stagger }).userData.heroSpec as { size: number[]; photoMm: number };
        const longest = stagger ? u.size[1] : u.size[1] * 0.64;
        expect(longest).toBeLessThanOrEqual(u.photoMm - 24);
      }
  });

  it('割付は板・タイルにだけ付き、仕様決定書の文になる', () => {
    const s = stylesFor({ ...DEFAULT_DESIGN, finishes: { floor: 'floor.iemon.clear' }, layouts: { floor: { turn: true, ox: 30 } } });
    expect(s.int.floor.lay).toEqual({ turn: true, ox: 30 });
    expect(layTarget(s, 'floor')?.def.kind).toBe('plank');
    applyLayouts(s, { wall: { turn: true } });
    expect(s.int.wall.lay).toBeUndefined();
    expect(layNote({ turn: true, stagger: 'third', ox: 30 })).toBe('張る向き: 図面の横、継ぎ目: 1/3ずらし、割付の起点: 横30・縦0mm');
  });

  it('材料の写し（clone）にも質感が付いて行く', () => {
    const m = heroMaterial('denver600', { pattern: 'tileFloor', color: '#8c8a85' }, tex());
    const c = m.clone();
    expect(c.customProgramCacheKey()).toBe(m.customProgramCacheKey());
    expect(c.onBeforeCompile).not.toBe(THREE.Material.prototype.onBeforeCompile);
  });
});
