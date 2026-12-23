// 外観のカットの選び方（外観カットの質）
//  - 光だけ違う同じ構図を並べない。庭が写らない家で「庭側」と書かない。玄関が見える寄りだけを出す
//  - 木が建物のまん中を隠す立ち位置を避ける。朝は、朝日の当たる面が見える向きだけ
//  - 朝の空は晴れた朝（灰色の靄にしない）、夜の月は実物に近い大きさ
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { blankOf, compassOf, eaveCorners, exteriorFacts, EXT_APART, PLAIN_MAX, roofFaces, sightOf, type ExteriorFacts } from '../src/scene/exteriorPick';
import { wallBlank } from '../src/scene/wallBlank';
import { keyedRay, shotRayParts } from '../src/scene/shotRay';
import { aerialSun, exteriorShots, roofGlare, type FacadeWindow, type Shot } from '../src/scene/shots';
import { duskGlow, moonGlow, skyPhoto } from '../src/scene/hdri';
import type { SiteInfo } from '../src/scene/landscape';
import type { BuildingMeta } from '../src/scene/building';
import type { BuildingModel } from '../src/core/types';

const V = (x: number, z: number, y = 0) => new THREE.Vector3(x, y, z);
const flags = globalThis as unknown as Record<string, boolean | undefined>;
afterEach(() => {
  for (const k of ['__NO_EXT_PICK', '__NO_MORNING_SKY', '__NO_SMALL_MOON', '__NO_EXT_FACE', '__NO_EXT_UPRIGHT', '__NO_ROOF_GLARE']) delete flags[k];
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

/** 3D の光線を持つ家: 箱と、付けたい出っ張り */
const solid = (boxes: [number, number, number, number, number, number][]) => {
  const g = new THREE.Group();
  for (const [x0, y0, z0, x1, y1, z1] of boxes) g.add(new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)));
  g.updateMatrixWorld(true);
  return keyedRay(shotRayParts(g, 'b')).ray;
};
const HOUSE: [number, number, number, number, number, number] = [0, 0, 0, 10, 6.5, 8];

describe('のっぺりした壁', () => {
  const view = { pos: V(5, 24, 1.5), target: V(5, 8, 3.2), fov: 40 };
  const hull = [0, 10].flatMap((x) => [0, 8].flatMap((z) => [0, 6.5].map((y) => V(x, z, y))));
  const quad = (x: number, y: number, w: number, h: number) => ({ corners: [V(x - w / 2, 8, y - h / 2), V(x + w / 2, 8, y - h / 2), V(x + w / 2, 8, y + h / 2), V(x - w / 2, 8, y + h / 2)] });
  it('窓も折れ目も無い 1 枚の壁は、ほぼ全部。窓・段差があると、残った四角だけ', () => {
    const wall = solid([HOUSE]);
    expect(wallBlank(wall, view, hull, []).blank).toBeGreaterThan(0.85);
    const windows = [quad(2.5, 1.6, 1.6, 1.2), quad(7.5, 1.6, 1.6, 1.2), quad(2.5, 4.8, 1.6, 1.2), quad(7.5, 4.8, 1.6, 1.2)];
    expect(wallBlank(wall, view, hull, windows).blank).toBeLessThan(0.4);
    // 手前へ 1.2 m 張り出した上の階・玄関の箱
    expect(wallBlank(solid([HOUSE, [0, 3, 8, 6, 6.5, 9.2], [7, 0, 8, 10, 3, 9.5]]), view, hull, []).blank).toBeLessThan(0.45);
  });
  it('斜めから見た平らな壁は、折れ目に数えない。家の角だけで切れる', () => {
    const v = { pos: V(21, 24, 1.5), target: V(5, 4, 3.2), fov: 40 };
    const b = wallBlank(solid([HOUSE]), v, hull, []).blank;
    expect(b).toBeGreaterThan(0.35);
    expect(b).toBeLessThan(0.75);
  });
  it('地面の下の壁（地下階）は、壁の広さに足さない', () => {
    const deep = solid([[0, -3, 0, 10, 6.5, 8]]);
    const low = [...hull, V(0, 8, -3), V(10, 8, -3)];
    const quads = [quad(5, 3.2, 9.8, 0.6)];
    expect(wallBlank(deep, view, low, quads).blank).toBeLessThan(wallBlank(deep, view, low, quads, 16 / 9, () => -9).blank - 0.1);
  });

  /** 南（道路）と東に表情があり、西は端に縦長の窓が 1 つだけの大きな壁、北は窓なし */
  const plainWins = [door, win(7, 8, 0, 1), win(7, 8, 0, 1, 1.6, 1.1, 0.9, 4.8), win(2.5, 8, 0, 1, 1.6, 1.1, 0.9, 4.8), win(10, 2, 1, 0, 1.6, 1.4), win(10, 6, 1, 0, 1.6, 1.4), win(10, 2, 1, 0, 1.6, 1.1, 0.9, 4.8), win(10, 6, 1, 0, 1.6, 1.1, 0.9, 4.8), win(0, 1, -1, 0, 1.8, 5, 0.7, 3.2)];
  const body = solid([HOUSE, [5, 2.8, 8, 10, 3, 9.2]]);
  const seenBy = (l: Shot[], f: ExteriorFacts) => l.filter((s) => s.kind === 'exterior' && !['ext-entry', 'ext-low'].includes(s.id)).map((s) => ({ id: s.id, b: blankOf(f, { pos: s.view.pos, target: s.view.target, fov: s.view.fov ?? 40 }) }));
  const pick = (north = 0) => {
    const m = { northAngleDeg: north, exteriorItems: [] } as unknown as BuildingModel;
    const f = exteriorFacts(m, meta(), roof as never, site(), plainWins, [], body);
    return { f, l: exteriorShots(meta(), site(), roof as never, 16 / 9, north, plainWins, f) };
  };
  it('のっぺりした壁の大写しを出さない（切ると、裏の壁を撮る）', () => {
    const on = pick();
    for (const x of seenBy(on.l, on.f)) expect(x.b, x.id).toBeLessThanOrEqual(PLAIN_MAX);
    flags.__NO_EXT_FACE = true;
    const off = pick();
    expect(Math.max(...seenBy(off.l, off.f).map((x) => x.b))).toBeGreaterThan(PLAIN_MAX);
  });
  it('のっぺりしていない役は、動かさない', () => {
    const on = pick();
    const keep = new Map(on.l.map((s) => [s.id, s.view.pos.toArray().map((v) => v.toFixed(3)).join()]));
    flags.__NO_EXT_FACE = true;
    const off = pick();
    const fine = seenBy(off.l, off.f).filter((x) => x.b <= PLAIN_MAX);
    expect(fine.length).toBeGreaterThan(2);
    for (const x of fine) expect(by(off.l, x.id)!.view.pos.toArray().map((v) => v.toFixed(3)).join(), x.id).toBe(keep.get(x.id));
  });
  it('玄関の写る正面は、壁が広くても、玄関の写らない正面に替えない', () => {
    // 南（道路）は玄関の戸だけの大きな壁。窓は東の面にだけ並ぶ
    const porch = win(7, 8, 0, 1, 0.9, 2.2, 0, 1.6, 'entrance');
    const east = [porch, win(10, 2, 1, 0, 1.6, 1.4), win(10, 6, 1, 0, 1.6, 1.4), win(10, 2, 1, 0, 1.6, 1.1, 0.9, 4.8), win(10, 6, 1, 0, 1.6, 1.1, 0.9, 4.8)];
    // 戸の東側に袖壁: 窓の見える東寄りの正面からは、戸が隠れる
    const wing = solid([HOUSE, [porch.center.x + 0.7, 0, 8, porch.center.x + 0.9, 3, 11]]);
    const f = exteriorFacts({ northAngleDeg: 0, exteriorItems: [] } as unknown as BuildingModel, meta(), roof as never, site(), east, [], wing);
    const s = by(exteriorShots(meta(), site(), roof as never, 16 / 9, 0, east, f), 'ext-front')!;
    const v = { pos: s.view.pos, target: s.view.target, fov: s.view.fov ?? 40 };
    expect(sightOf(f, v).entrance).toBeGreaterThan(0.5);
  });
  it('選び直しても、似た組は増えすぎない', () => {
    expect(same(pick().l)).toBeLessThanOrEqual(3);
  });
});

describe('見上げ', () => {
  it('縦の線がまっすぐな撮り方で、建物が画面に収まる（切ると、上を向いたカメラ）', () => {
    const s = by(shots(), 'ext-low')!;
    expect(s.view.architectural).toBe(true);
    expect(s.view.pos.y).toBeLessThan(0.7);
    const { pos, target } = s.view;
    const fwd = target.clone().sub(pos).setY(0).normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const t = Math.tan(((s.view.fov ?? 40) * Math.PI) / 360);
    const shift = (target.y - pos.y) / Math.hypot(target.x - pos.x, target.z - pos.z);
    // レンズの上下のシフトは、画面の高さの 9 割まで（viewer の applyView の上限）
    expect(Math.abs(shift / t)).toBeLessThan(0.9);
    for (const c of square) for (const y of [0, 6.5]) {
      const p = new THREE.Vector3(c.x, y, c.y).sub(pos);
      const z = p.dot(fwd);
      expect(Math.abs(p.dot(right) / z)).toBeLessThan(t * (16 / 9));
      expect(Math.abs(p.y / z - shift)).toBeLessThan(t);
    }
    flags.__NO_EXT_UPRIGHT = true;
    expect(by(shots(), 'ext-low')!.view.architectural).toBe(false);
  });
});

describe('鳥瞰の説明文', () => {
  it('木の下に隠れた小さな芝だけなら、庭と書かない（切ると、庭と書く）', () => {
    const trees = [2, 4.5, 7].flatMap((z) => [11.5, 13.5].map((x) => ({ x, z, r: 2.2 })));
    const cap = (o: Partial<SiteInfo>) => by(shots({ greens: lawn, site: site(o) }), 'aerial')!.caption;
    expect(cap({})).toMatch(/庭/);
    expect(cap({ trees } as Partial<SiteInfo>)).not.toMatch(/庭/);
    flags.__NO_EXT_FACE = true;
    expect(cap({ trees } as Partial<SiteInfo>)).toMatch(/庭/);
  });
});

describe('上空から見た屋根の色', () => {
  const target = V(5, 4, 4);
  // ほぼ平らな屋根（0.5 寸）
  const flat = [{ n: V(0, 0.05, 1).normalize(), area: 80 }];
  it('日の照り返しがまっすぐ返る太陽は使わない（切ると、そのまま）', () => {
    const pos = target.clone().add(V(0, 12, 15));
    // カメラの向かい側・同じ高さの太陽 = 屋根が鏡のように照り返す
    const facing = V(0, -12, 15).normalize();
    expect(roofGlare(facing, pos, target, flat)).toBe(1);
    const sun = aerialSun(pos, target, flat, facing);
    expect(roofGlare(sun, pos, target, flat)).toBe(0);
    expect(sun.y).toBeGreaterThan(0.6);
    flags.__NO_ROOF_GLARE = true;
    expect(aerialSun(pos, target, flat, facing)).toBe(facing);
  });
  it('照り返さない太陽は動かさない。急な勾配の屋根では、面の向きで判る', () => {
    const pos = target.clone().add(V(0, 12, 12));
    const usual = aerialSun(pos, target);
    expect(aerialSun(pos, target, flat)).toEqual(usual);
    const steep = [{ n: pos.clone().sub(target).normalize().add(usual).normalize(), area: 60 }];
    expect(roofGlare(usual, pos, target, steep)).toBe(1);
    expect(roofGlare(aerialSun(pos, target, steep), pos, target, steep)).toBe(0);
  });
  it('屋根の 3D から、上を向いた面だけを向きごとに集める', () => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(10, 0.2, 8));
    m.userData.matKey = 'ext.roof';
    const f = roofFaces(m);
    expect(f.length).toBe(1);
    expect(f[0].area).toBeCloseTo(80, 3);
    expect(f[0].n.y).toBeCloseTo(1, 5);
  });
});
