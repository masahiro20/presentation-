// 外観のカットの選び方（外観カットの質）
//  - 光だけ違う同じ構図を並べない。庭が写らない家で「庭側」と書かない。玄関が見える寄りだけを出す
//  - 木が建物のまん中を隠す立ち位置を避ける。朝は、朝日の当たる面が見える向きだけ
//  - 朝の空は晴れた朝（灰色の靄にしない）、夜の月は実物に近い大きさ
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { compassOf, eaveCorners, exteriorFacts, EXT_APART, sightOf, type ExteriorFacts } from '../src/scene/exteriorPick';
import { exteriorShots, type FacadeWindow, type Shot } from '../src/scene/shots';
import { duskGlow, moonGlow, skyPhoto } from '../src/scene/hdri';
import type { SiteInfo } from '../src/scene/landscape';
import type { BuildingMeta } from '../src/scene/building';
import type { BuildingModel } from '../src/core/types';

const V = (x: number, z: number, y = 0) => new THREE.Vector3(x, y, z);
const flags = globalThis as unknown as Record<string, boolean | undefined>;
afterEach(() => {
  for (const k of ['__NO_EXT_PICK', '__NO_MORNING_SKY', '__NO_SMALL_MOON']) delete flags[k];
});

/** 10 × 8 m・総二階の家。道路は +z（南）、玄関は道路の面。敷地 20 × 20 m */
const square = [
  [0, 0],
  [10, 0],
  [10, 8],
  [0, 8],
].map(([x, z]) => new THREE.Vector2(x, z));
const meta = (): BuildingMeta => ({
  bbox: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 6.5, 8)),
  rooms: [],
  entrance: { pos: V(3, 8, 0.5), outward: V(0, 1), width: 0.9, level: 1, openingId: 'e' },
  wallTop: [2.9],
  doorLeaves: [],
  doors: [],
  outlines: [
    { level: 1, y: 0.5, polys: [square] },
    { level: 2, y: 3.4, polys: [square] },
  ],
  topY: 6.5,
  sashes: [],
  downlights: [],
});
const roof = { maxY: 6.5, eaveY: 6 };
const site = (o: Partial<SiteInfo> = {}): SiteInfo => ({ min: new THREE.Vector2(-5, -8), max: new THREE.Vector2(15, 12), roadDir: V(0, 1), roadCenter: V(5, 15), parking: null, fences: [], ...o });
const win = (x: number, z: number, nx: number, nz: number, w = 1.6, h = 1.1, sill = 0.9, y = 1.9, kind: 'window' | 'entrance' = 'window'): FacadeWindow => ({ center: V(x, z, y), normal: V(nx, nz), area: w * h, kind, width: w, height: h, sill }) as FacadeWindow;
const door = win(3, 8, 0, 1, 0.9, 2.2, 0, 1.6, 'entrance');
/** 4 面に窓のある家（東の面には床からの大きな窓） */
const wins = [door, win(7, 8, 0, 1), win(7, 8, 0, 1, 1.6, 1.1, 0.9, 4.8), win(10, 4, 1, 0, 2.6, 2.2, 0, 1.6), win(10, 4, 1, 0, 1.6, 1.1, 0.9, 4.8), win(0, 4, -1, 0), win(0, 4, -1, 0, 1.6, 1.1, 0.9, 4.8), win(5, 0, 0, -1)];
const lawn = [0, 1, 2, 3].flatMap((i) => [0, 1, 2, 3].map((j) => ({ p: V(11 + i, 1.5 + j * 1.6, 0.05), area: 1.6 })));
const model = { northAngleDeg: 0, exteriorItems: [] } as unknown as BuildingModel;
const facts = (o: { wins?: FacadeWindow[]; greens?: ExteriorFacts['greens']; site?: SiteInfo } = {}) => exteriorFacts(model, meta(), roof as never, o.site ?? site(), o.wins ?? wins, o.greens ?? []);
const shots = (o: NonNullable<Parameters<typeof facts>[0]> = {}): Shot[] => exteriorShots(meta(), o.site ?? site(), roof as never, 16 / 9, 0, o.wins ?? wins, facts(o));
const dirOf = (s: Shot) => s.view.pos.clone().sub(V(5, 4)).setY(0).normalize();
const deg = (a: THREE.Vector3, b: THREE.Vector3) => (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;
const by = (l: Shot[], id: string) => l.find((s) => s.id === id);
/** 同じ向き（15° 以内）から撮った組の数 */
const same = (l: Shot[]) => {
  const e = l.filter((s) => s.kind === 'exterior' && s.id !== 'ext-entry').map(dirOf);
  let n = 0;
  e.forEach((a, i) => e.slice(i + 1).forEach((b) => (n += deg(a, b) < 15 ? 1 : 0)));
  return n;
};

describe('外観の立ち位置', () => {
  it('光だけ違う同じ構図を並べない（切ると、前の並びに戻る）', () => {
    expect(EXT_APART).toBeGreaterThanOrEqual(20);
    expect(same(shots({ greens: lawn }))).toBeLessThanOrEqual(2);
    // 昼の全体カットどうしは、必ず離れている
    const day = shots({ greens: lawn }).filter((s) => ['ext-front', 'ext-front2', 'ext-garden', 'ext-low'].includes(s.id));
    day.forEach((a, i) => day.slice(i + 1).forEach((b) => expect(deg(dirOf(a), dirOf(b))).toBeGreaterThan(15)));
    flags.__NO_EXT_PICK = true;
    expect(same(shots({ greens: lawn }))).toBeGreaterThan(4);
  });
  it('建物が画面の主役の大きさ（幅か高さ）で、切れない', () => {
    for (const s of shots({ greens: lawn }).filter((x) => x.kind === 'exterior' && x.id !== 'ext-entry' && x.id !== 'ext-low')) {
      const v = s.view;
      const fwd = v.target.clone().sub(v.pos).setY(0).normalize();
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const t = Math.tan((((v.fov ?? 40) / 2) * Math.PI) / 180);
      const k = square.flatMap((p) => [0, 6.5].map((y) => new THREE.Vector3(p.x, y, p.y).sub(v.pos)));
      const u = k.map((p) => p.dot(right) / p.dot(fwd) / (t * (16 / 9)));
      const h = k.map((p) => p.y / p.dot(fwd) / t);
      const w = (Math.max(...u) - Math.min(...u)) / 2;
      expect(Math.max(w, (Math.max(...h) - Math.min(...h)) / 2), s.id).toBeGreaterThan(0.55);
      expect(Math.max(...u.map(Math.abs)), s.id).toBeLessThan(1);
    }
  });
});

describe('深い軒', () => {
  it('壁から 2 m 出た軒の先まで、画面に入れる', () => {
    const roofMesh = new THREE.Mesh(new THREE.BoxGeometry(14, 0.2, 12).translate(5, 6.6, 4));
    const f = exteriorFacts(model, meta(), roof as never, site(), wins, lawn, undefined, [], eaveCorners(roofMesh));
    for (const s of exteriorShots(meta(), site(), roof as never, 16 / 9, 0, wins, f).filter((x) => x.view.architectural && x.id !== 'ext-entry')) {
      const v = s.view;
      const fwd = v.target.clone().sub(v.pos).setY(0).normalize();
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const t = Math.tan((((v.fov ?? 40) / 2) * Math.PI) / 180) * (16 / 9);
      for (const [x, z] of [[-2, -2], [12, -2], [-2, 10], [12, 10]]) {
        const p = V(x, z).sub(v.pos);
        expect(Math.abs(p.dot(right) / p.dot(fwd)) / t, s.id).toBeLessThan(1);
      }
    }
  });
});

describe('題と、写っている物', () => {
  it('庭と大きな窓が写る家だけ「庭側」を出し、その向きから撮る', () => {
    const g = by(shots({ greens: lawn }), 'ext-garden')!;
    expect(dirOf(g).x).toBeGreaterThan(0.5);
    const see = sightOf(facts({ greens: lawn }), { pos: g.view.pos, target: g.view.target, fov: g.view.fov ?? 40 });
    expect(see.green).toBeGreaterThan(0.004);
    expect(see.bigWindow).toBeGreaterThan(0.006);
  });
  it('庭が無い家は「庭側」と書かず、方角の名前で出す（切ると庭側と書く）', () => {
    const l = shots();
    expect(by(l, 'ext-garden')).toBeUndefined();
    expect(l.filter((s) => /庭/.test(s.title + s.caption))).toEqual([]);
    const side = by(l, 'ext-side')!;
    expect(side.title).toBe(`外観パース（${compassOf(dirOf(side), 0)}側）`);
    flags.__NO_EXT_PICK = true;
    expect(by(shots(), 'ext-garden')).toBeDefined();
  });
  it('塀の向こうの庭・大きな窓は、写っている物に数えない', () => {
    const wall = [{ a: V(14.6, -8), b: V(14.6, 12), top: 3.2 }];
    const f = facts({ greens: lawn, site: site({ fences: wall }) });
    const view = { pos: V(24, 4, 1.5), target: V(10, 4, 1.5), fov: 40 };
    expect(sightOf(f, view).green).toBe(0);
    expect(sightOf(facts({ greens: lawn }), view).green).toBeGreaterThan(0);
  });
});

describe('玄関の寄り', () => {
  it('玄関の戸が見える所から寄る', () => {
    const e = by(shots(), 'ext-entry')!;
    expect(e.view.pos.distanceTo(V(3, 8, 1.6))).toBeLessThan(9);
    expect(sightOf(facts(), { pos: e.view.pos, target: e.view.target, fov: e.view.fov ?? 40 }).entrance).toBeGreaterThanOrEqual(0.6);
  });
  it('どこからも戸が見えない玄関（塀の内側）では出さない', () => {
    expect(by(shots({ site: site({ fences: [{ a: V(0, 9.5), b: V(10, 9.5), top: 3 }] }) }), 'ext-entry')).toBeUndefined();
  });
});

describe('手前の木', () => {
  it('木が建物のまん中を隠す向きを避ける（切ると、木に隠れたまま）', () => {
    const base = by(shots(), 'ext-front')!;
    // 前の立ち位置と家の間（家の 4 m 手前）に木を立てる
    const d = dirOf(base);
    const p = V(5, 4).addScaledVector(d, 9);
    const s = site({ trees: [{ x: p.x, z: p.z, r: 1.6 }] } as Partial<SiteInfo>);
    const f = facts({ site: s });
    const mid = (x: Shot) => sightOf(f, { pos: x.view.pos, target: x.view.target, fov: x.view.fov ?? 40 }).mid;
    expect(mid(base)).toBeGreaterThan(0.15);
    expect(mid(by(shots({ site: s }), 'ext-front')!)).toBeLessThan(mid(base) * 0.7);
  });
});

describe('想定の街並みの木', () => {
  it('隣の区画の木が目の前に来る向きを避ける。カメラの入る区画は描かれないので、数えない', () => {
    const base = by(shots(), 'ext-front')!;
    const p = base.view.pos.clone().add(base.view.target.clone().sub(base.view.pos).setY(0).normalize().multiplyScalar(4));
    const box = (g: number) => new THREE.Box3(new THREE.Vector3(p.x - g, 0, p.z - g), new THREE.Vector3(p.x + g, 8, p.z + g));
    const mid = (g: number) => sightOf(exteriorFacts(model, meta(), roof as never, site(), wins, [], undefined, [{ box: box(g), solid: null, trees: [{ x: p.x, z: p.z, r: 1.4, lo: 1, hi: 4 }] }]), { pos: base.view.pos, target: base.view.target, fov: 40 }).mid;
    expect(mid(1.5)).toBeGreaterThan(0.3);
    expect(mid(6)).toBeLessThan(0.05);
  });
});

describe('朝と夜の光', () => {
  it('朝は、見えている面に朝日（東〜南東・低い）が当たる', () => {
    const m = by(shots(), 'ext-morning')!;
    const sun = m.sunDir!;
    expect(compassOf(sun.clone().setY(0).normalize(), 0)).toMatch(/東/);
    expect((Math.asin(sun.y) * 180) / Math.PI).toBeGreaterThan(18);
    expect((Math.asin(sun.y) * 180) / Math.PI).toBeLessThan(32);
    expect(dirOf(m).dot(sun)).toBeGreaterThan(0.2);
  });
  it('朝の空は、晴れた空の写真（切ると、灰色の靄の写真）', () => {
    expect(skyPhoto('morning')).toBe('day');
    expect(skyPhoto('night')).toBe('night');
    flags.__NO_MORNING_SKY = true;
    expect(skyPhoto('morning')).toBe('morning');
  });
  it('夜の月は、直径 1° ほど。まわりは淡い暈だけ', () => {
    expect(moonGlow(300, 0.2)).toBeGreaterThan(20);
    // もとの写真では、中心から 7° まで空の 10 倍より明るい
    for (const d of [1, 3, 7]) expect(moonGlow(300, d)).toBeLessThan(3);
    expect(moonGlow(300, 7)).toBeLessThan(moonGlow(300, 2));
    expect(moonGlow(1.4, 60)).toBe(1.4);
  });
  it('窓がごく小さい家の夜は、玄関の灯りが見える向きから撮る（窓の少ない大きな壁を撮らない）', () => {
    // 窓は、玄関の反対側（北）に小さなすべり出しが 2 つだけ
    const few = [door, win(3, 0, 0, -1, 0.7, 0.4, 1.5, 4.8), win(6, 0, 0, -1, 0.7, 0.4, 1.5, 4.8)];
    const n = by(shots({ wins: few }), 'ext-night')!;
    expect(sightOf(facts({ wins: few }), { pos: n.view.pos, target: n.view.target, fov: n.view.fov ?? 40 }).entrance).toBeGreaterThanOrEqual(0.6);
  });
  it('夕景の空は、太陽のまわりを真っ白に飛ばさない', () => {
    expect(duskGlow(1.2)).toBe(1.2);
    expect(duskGlow(28)).toBeLessThan(4);
    expect(duskGlow(10)).toBeGreaterThan(duskGlow(4));
  });
});
