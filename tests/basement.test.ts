// 地下階（半地下・掘り込みのガレージの階）: 見出しの読み方・階の番号と高さ・地面との取り合いの決まり。
// 以前は「地下1階平面図」が「1階平面図」と読まれて本当の 1 階と取り合い、ガレージの階が 1 階と 2 階の間に積まれていた
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { isGarageFloorTitle, parseBasementTitle, parseFloorTitle, withBasementPrefix } from '../src/parser/labels';
import { assignFloorTitles, type MmText, type PageMm, type PlanData } from '../src/parser/assemble';
import { basementOpenings, basementShape, basementTerrain, basementWords, clearBasement, floorName, floorShort, groundFloorOf, hasBasement, markBasement, settleBasement } from '../src/core/basement';
import { removeFloor, renumberFloors } from '../src/core/floors';
import { evalTerrain } from '../src/core/siteTerrain';
import { unknownsOf } from '../src/core/readiness';
import { buildSoilCut } from '../src/scene/basementCut';
import { basementSite } from '../src/scene/basementGround';
import { MeshBuilder } from '../src/scene/meshBuilder';
import type { BuildingMeta } from '../src/scene/building';
import type { BuildingModel, Floor, Opening, Vec2, Wall } from '../src/core/types';

const g = globalThis as { __NO_BASEMENT_TITLE?: boolean };
afterEach(() => {
  delete g.__NO_BASEMENT_TITLE;
});

const P = (x: number, y: number): Vec2 => ({ x, y });

/** 四角い階（外壁 4 枚）。openings は [壁の番号 0=上 1=右 2=下 3=左, 種類, 始点から mm, 幅 mm] */
function floor(level: number, elevation: number, w: number, d: number, ops: [number, Opening['kind'], number, number][] = [], height = 2900): Floor {
  const c = [P(0, 0), P(w, 0), P(w, d), P(0, d)];
  const walls = c.map((a, i) => ({ id: `F${level}-W${i}`, a, b: c[(i + 1) % 4], thickness: 160, exterior: true })) as unknown as Wall[];
  const openings = ops.map(([wi, kind, t0, width], i) => ({ id: `F${level}-O${i}`, wallId: walls[wi].id, kind, t0, t1: t0 + width, sill: kind === 'window' ? 900 : 0, height: 2000 })) as unknown as Opening[];
  return { level, elevation, height, ceilingHeight: 2400, walls, openings, rooms: [{ id: `F${level}-R1`, name: level < 1 ? 'ガレージ' : 'LDK', type: level < 1 ? 'garage' : 'ldk', polygon: c, area: (w * d) / 1e6, labelPos: P(w / 2, d / 2) }], stairs: [], outline: [c] } as unknown as Floor;
}

const model = (floors: Floor[]): BuildingModel =>
  ({ name: 't', floors, northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 1, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } }) as unknown as BuildingModel;

describe('地下の階の見出し', () => {
  it('「地下1階平面図」「B1F」「地階」「半地下」は地下 1 階（番号 0）。「地下2階」「B2F」は −1', () => {
    for (const s of ['地下1階平面図', '地下１階 平面図', '地 下 1 階', '地下一階平面図', 'B1F平面図', 'B1F PLAN', 'Ｂ１階平面図', 'B1FL', '地階平面図', '半地下平面図', '地下階 平面図']) expect(parseFloorTitle(s), s).toBe(0);
    for (const s of ['地下2階平面図', 'B2F平面図']) expect(parseFloorTitle(s), s).toBe(-1);
  });

  it('地上の階の見出しは今までどおり。面積計算の領域の記号「B1」や、室名の「地下収納」は階の見出しではない', () => {
    expect(parseFloorTitle('1階平面図')).toBe(1);
    expect(parseFloorTitle('2 階 平 面 図')).toBe(2);
    expect(parseBasementTitle('1階平面図')).toBeNull();
    expect(parseBasementTitle('B1')).toBeNull();
    expect(parseBasementTitle('B1 矩形 12.885×3.788')).toBeNull();
    expect(parseBasementTitle('地下収納')).toBeNull();
    expect(parseBasementTitle('LDK')).toBeNull();
  });

  it('「ガレージ階」「車庫階」は、地下とは書いていない見出しとして見分ける', () => {
    expect(isGarageFloorTitle('ガレージ階平面図')).toBe(true);
    expect(isGarageFloorTitle('車庫階 平面図')).toBe(true);
    expect(isGarageFloorTitle('地下1階平面図')).toBe(false);
    expect(isGarageFloorTitle('ガレージ')).toBe(false);
  });

  it('「地下」と「1 階」が別の文字に分かれていても、同じ行のすぐ左に「地下」があれば地下 1 階', () => {
    const t = { str: '1 階', x: 5000, y: 20000, size: 400, angle: 0 };
    const pre = { str: '地 下', x: 4000, y: 20000, size: 400, angle: 0 };
    const far = { str: '地下', x: 4000, y: 12000, size: 400, angle: 0 };
    expect(withBasementPrefix(1, t, [pre, t])).toBe(0);
    expect(withBasementPrefix(1, t, [far, t])).toBe(1);
    expect(withBasementPrefix(2, t, [t])).toBe(2);
  });

  it('戻せる: __NO_BASEMENT_TITLE で、以前の読み方（地下の字を見ない）になる', () => {
    g.__NO_BASEMENT_TITLE = true;
    expect(parseFloorTitle('地下1階平面図')).toBe(1);
    const t = { str: '1 階', x: 5000, y: 20000, size: 400, angle: 0 };
    expect(withBasementPrefix(1, t, [{ str: '地下', x: 4000, y: 20000, size: 400, angle: 0 }, t])).toBe(1);
  });

  it('図の下の見出し「地 下 1 階／平 面 図／S:1/100」が、その図に地下 1 階として付く', () => {
    const title = (name: string, x: number, y: number): MmText[] => [
      { str: name, x, y, size: 398, angle: 0 },
      { str: '平 面 図', x: x + 1900, y, size: 398, angle: 0 },
      { str: 'S : 1 / 1 0 0', x: x + 3900, y, size: 398, angle: 0 },
    ];
    const plan = (minX: number): PlanData => ({ pageIndex: 0, bbox: { minX, minY: 4000, maxX: minX + 9100, maxY: 11280 }, floorHint: null, walls: [], texts: [], segs: [], arcs: [], siteTexts: [], siteSegs: [], wallPolys: [], sashPolys: [], roomFills: [] });
    const pb = plan(2000);
    const p1 = plan(14000);
    const p2 = plan(26000);
    const pg: PageMm = { pageIndex: 0, segs: [], arcs: [], texts: [...title('地 下 1 階', 4500, 12300), ...title('1 階', 17000, 12300), ...title('2 階', 29000, 12300)], fills: [], masks: [], colorFills: [] };
    assignFloorTitles([pb, p1, p2], [pg]);
    expect([pb.floorHint, p1.floorHint, p2.floorHint]).toEqual([0, 1, 2]);
  });
});

describe('地下の階の番号と高さ', () => {
  it('呼び名: 0 → 地下1階・B1F、−1 → 地下2階。お知らせの「0階」も直す（「10階」「2.0階」は触らない）', () => {
    expect([floorName(2), floorName(1), floorName(0), floorName(-1)]).toEqual(['2階', '1階', '地下1階', '地下2階']);
    expect([floorShort(1), floorShort(0)]).toEqual(['1F', 'B1F']);
    expect(basementWords('0階 ガレージ: シャッターを置きました。0 階と1階、10階、2.0階')).toBe('地下1階 ガレージ: シャッターを置きました。地下1階と1階、10階、2.0階');
  });

  it('下から積み直した直後でも、1 階の床の高さはそのまま、地下の床は階高ぶん下になる', () => {
    // 読み取りの直後: いちばん下（地下）から 500・3,400・6,300 と積まれている
    const m = model([floor(0, 500, 9100, 7280), floor(1, 3400, 9100, 7280), floor(2, 6300, 9100, 5460)]);
    expect(settleBasement(m)).toBe(true);
    expect(m.floors.map((f) => [f.level, f.elevation])).toEqual([[0, -2400], [1, 500], [2, 3400]]);
    // 2 回呼んでも変わらない
    settleBasement(m);
    expect(m.floors.map((f) => f.elevation)).toEqual([-2400, 500, 3400]);
    // 1 階の床の高さを指定して決め直す
    settleBasement(m, 618);
    expect(m.floors.map((f) => f.elevation)).toEqual([-2282, 618, 3518]);
    expect(groundFloorOf(m)!.level).toBe(1);
  });

  it('地下の無い建物は何も変えない', () => {
    const m = model([floor(1, 500, 9100, 7280), floor(2, 3400, 9100, 5460)]);
    const before = JSON.stringify(m);
    expect(settleBasement(m)).toBe(false);
    expect(hasBasement(m)).toBe(false);
    expect(basementShape(m)).toBeNull();
    expect(JSON.stringify(m)).toBe(before);
    expect(unknownsOf(m).some((u) => u.key === 'basement')).toBe(false);
  });

  it('「この階は地下」: 1〜3 階と読まれた図面のいちばん下を地下にすると、地下 1 階＋ 2 階建てになる。戻すと元の番号と高さ', () => {
    const m = model([floor(1, 500, 9100, 7280), floor(2, 3400, 9100, 7280), floor(3, 6300, 9100, 5460)]);
    m.roofPatches = [{ id: 'r', level: 3 }] as unknown as BuildingModel['roofPatches'];
    m.report.areaTable = { 1: 50, 2: 60, 3: 40, total: 150 } as unknown as BuildingModel['report']['areaTable'];
    expect(markBasement(m, 1)).toBe(true);
    expect(m.floors.map((f) => [f.level, f.elevation])).toEqual([[0, -2400], [1, 500], [2, 3400]]);
    expect(m.roofPatches![0].level).toBe(2);
    expect(m.report.areaTable).toEqual({ 0: 50, 1: 60, 2: 40, total: 150 });
    // いちばん上の階・すでに地下の階は、地下にできない
    expect(markBasement(m, 2)).toBe(false);
    expect(markBasement(m, 0)).toBe(false);
    expect(clearBasement(m)).toBe(true);
    expect(m.floors.map((f) => [f.level, f.elevation])).toEqual([[1, 500], [2, 3400], [3, 6300]]);
    expect(m.roofPatches![0].level).toBe(3);
    expect(clearBasement(m)).toBe(false);
  });

  it('階を消す: 地下を消しても地上の階の番号と 1 階の床の高さは変わらない。地上の階を消しても地下は地下のまま', () => {
    const a = model([floor(0, -2400, 9100, 7280), floor(1, 500, 9100, 7280), floor(2, 3400, 9100, 5460)]);
    expect(removeFloor(a, 0)).toBe(true);
    expect(a.floors.map((f) => [f.level, f.elevation])).toEqual([[1, 500], [2, 3400]]);
    const b = model([floor(0, -2400, 9100, 7280), floor(1, 500, 9100, 7280), floor(2, 3400, 9100, 5460), floor(3, 6300, 9100, 5460)]);
    expect(removeFloor(b, 2)).toBe(true);
    expect(b.floors.map((f) => [f.level, f.elevation])).toEqual([[0, -2400], [1, 500], [2, 3400]]);
    // 番号の詰め直しでも、地下は地下のまま
    const c = model([floor(0, -2400, 9100, 7280), floor(1, 500, 9100, 7280), floor(3, 3400, 9100, 5460)]);
    expect(renumberFloors(c)).toBe(true);
    expect(c.floors.map((f) => f.level).sort()).toEqual([0, 1, 2]);
  });

  it('確認の一覧に「地下の階高・まわりの地盤」が出る（平面図には書かれていないので、確かめてもらう）', () => {
    const m = model([floor(0, -2400, 9100, 7280), floor(1, 500, 9100, 7280)]);
    const u = unknownsOf(m).find((x) => x.key === 'basement');
    expect(u?.impact).toBe('high');
    expect(u?.value).toContain('-2,400');
  });
});

describe('地下と地面の取り合い', () => {
  // 地下: 9,100 × 7,280。下（南）の壁にシャッター 3,640、右（東）の壁に腰窓。1 階は同じ幅で奥行 10,920（奥の 3,640 は地下が無い）
  const build = () => model([floor(0, -2400, 9100, 7280, [[2, 'shutter', 1000, 3640], [1, 'window', 4000, 900]]), Object.assign(floor(1, 500, 9100, 10920), {}), floor(2, 3400, 9100, 7280)]);

  it('外に開く所: シャッターは車の出入口、窓はドライエリア。車の出入口の向きが「低い側」', () => {
    const m = build();
    // 1 階を奥（上）へ 3,640 ずらす: 地下は 1 階の手前側の下にある
    for (const w of m.floors[1].walls) { w.a = P(w.a.x, w.a.y - 3640); w.b = P(w.b.x, w.b.y - 3640); }
    m.floors[1].outline = [m.floors[1].outline[0].map((p) => P(p.x, p.y - 3640))];
    const open = basementOpenings(m.floors[0]);
    expect(open.map((o) => o.kind).sort()).toEqual(['car', 'window']);
    const car = open.find((o) => o.kind === 'car')!;
    expect([Math.round(car.out.x), Math.round(car.out.y)]).toEqual([0, 1]);
    const s = basementShape(m)!;
    expect(s.lowSide).toBe('bottom');
    expect(s.floorMm).toBe(-2400);
    // 地面を張らない範囲は、外壁の外面まで（壁芯から厚みの半分）
    expect(s.rects.length).toBe(1);
    expect([s.rects[0].minX, s.rects[0].minY, s.rects[0].maxX, s.rects[0].maxY]).toEqual([-80, -80, 9180, 7360]);
    // 1 階だけが載る所（地下の無い奥の 3,640）
    const area = s.upperOnly.reduce((a, r) => a + (r.maxX - r.minX) * (r.maxY - r.minY), 0);
    expect(area).toBe(9100 * 3640);
  });

  it('雛形の地形: 低い側の前は地下の床の高さ、奥へ 1:2.5 で上がって、建物の奥は設計 GL', () => {
    const s = basementShape(build())!;
    const t = basementTerrain(s);
    const ev = evalTerrain(t, { minX: -6000, minY: -6000, maxX: 15000, maxY: 14000 });
    // 設計 GL からの高さ (mm)
    const h = (x: number, y: number) => ev.natural(x, y) - ev.glMm;
    // 低い側（下）の面から先は、地下の床より 40 下（水が入らない勾配ぶん）
    expect(h(4550, 7360 + 3000)).toBeCloseTo(-2440, 0);
    expect(h(4550, 7360)).toBeCloseTo(-2440, 0);
    // 奥へ上がる: 2,440 上がるのに 6,100
    expect(h(4550, 7360 - 3050)).toBeCloseTo(-1220, 0);
    expect(h(4550, 7360 - 6100)).toBeCloseTo(0, 0);
    expect(h(4550, -3000)).toBeCloseTo(0, 0);
    // 横方向には一様
    expect(h(-5000, 7360 - 3050)).toBeCloseTo(-1220, 0);
  });

  it('外に開く所が読めていないとき: 接道が分かっていれば、いちばん近い道路の側が低い側。接道も無ければ平ら', () => {
    const m = model([floor(0, -2400, 9100, 7280), floor(1, 500, 9100, 7280)]);
    expect(basementShape(m)!.lowSide).toBeNull();
    const flat = evalTerrain(basementTerrain(basementShape(m)!), { minX: -6000, minY: -6000, maxX: 15000, maxY: 14000 });
    expect(flat.natural(4000, 12000) - flat.glMm).toBeCloseTo(0, 0);
    m.site = { roads: [{ side: 'top' }, { side: 'left' }], bounds: { top: -6000, left: -2000 } } as unknown as BuildingModel['site'];
    expect(basementShape(m)!.lowSide).toBe('left');
  });

  it('外構の区画: 地下の中は地面を張らない。車の出入口の前は敷地の縁まで地下の床の高さ、窓の前はドライエリア', () => {
    const m = build();
    const shape = basementShape(m)!;
    const meta = { basement: shape, entrance: null } as unknown as BuildingMeta;
    const site = basementSite(meta, undefined, false)!;
    // 接道が無い図面: 車の出入口の向きを道路の向きにする。地形は雛形
    expect([site.road!.x, site.road!.z]).toEqual([0, 1]);
    expect(site.levels.terrain!.points.length).toBeGreaterThan(0);
    const z = site.zones(new THREE.Vector2(-6, -6), new THREE.Vector2(15, 14));
    expect(z.hole(4.5, 3.6)).toBe(true);
    expect(z.hole(4.5, 7.5)).toBe(false);
    const car = z.cuts.find((c) => c.pave)!;
    expect(car.y).toBeCloseTo(-2.44, 3);
    expect(car.r.z1).toBeGreaterThanOrEqual(14);
    // 下の壁は右から左へ向かうので、始点から 1,000 のシャッターは x = 4,460〜8,100（両脇に 250 の余裕）
    expect(car.r.x0).toBeCloseTo(4.46 - 0.25, 3);
    expect(car.r.x1).toBeCloseTo(8.1 + 0.25, 3);
    const dry = z.cuts.find((c) => !c.pave)!;
    expect(dry.r.x1 - dry.r.x0).toBeCloseTo(1.2, 1);
    expect(dry.y).toBeCloseTo(-2.4 + 0.6, 3);
    // 敷地の高低差が入力されているときは、その地形のまま（雛形を入れない）
    const given = { terrain: { points: [{ id: 'a', x: 0, y: 0, mm: -1000 }], steps: [] } } as unknown as NonNullable<BuildingModel['siteLevels']>;
    expect(basementSite(meta, given, true)!.levels).toBe(given);
    expect(basementSite(meta, given, true)!.road).toBeNull();
    // 地下が無ければ何もしない
    expect(basementSite({ basement: null } as unknown as BuildingMeta, undefined, false)).toBeNull();
  });

  it('切り口の土: 輪切りは切る高さより高い地面にだけ、断面は地面の線から下に張る。地下の部屋の中には張らない', () => {
    const shape = basementShape(build())!;
    // 手前（z が大きい側）が低い坂: z = 7.36 から奥へ 1:2.5 で上がる
    const groundAt = (_x: number, z: number) => Math.max(-2.44, Math.min(0, -(z - 1.26) / 2.5));
    const site = { min: new THREE.Vector2(-3, -3), max: new THREE.Vector2(12, 12), groundAt };
    const tris = (mb: MeshBuilder, key: string) => {
      const grp = mb.build(() => new THREE.MeshBasicMaterial());
      const mesh = grp.children.find((c) => c.name === key) as THREE.Mesh | undefined;
      const pos = mesh ? (mesh.geometry.getAttribute('position').array as Float32Array) : new Float32Array();
      const out: THREE.Vector3[] = [];
      for (let i = 0; i < pos.length; i += 3) out.push(new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2]));
      return out;
    };
    // 輪切り（地下の床 + 1.35 m = −1.05）
    const a = new MeshBuilder();
    buildSoilCut(a, { y: -1.05 }, shape, site);
    const pa = tris(a, 'cut.soil');
    expect(pa.length).toBeGreaterThan(0);
    for (const p of pa) {
      expect(p.y).toBeCloseTo(-1.052, 3);
      // 地面が切る高さより高い所だけ（z <= 1.26 + 1.05×2.5）
      expect(p.z).toBeLessThanOrEqual(3.885 + 1e-6);
    }
    // 地下の部屋の中（外壁の外面より内側）に面の重心が無い
    for (let i = 0; i < pa.length; i += 3) {
      const c = pa[i].clone().add(pa[i + 1]).add(pa[i + 2]).multiplyScalar(1 / 3);
      expect(c.x > -0.08 + 1e-6 && c.x < 9.18 - 1e-6 && c.z > -0.08 + 1e-6 && c.z < 7.36 - 1e-6).toBe(false);
    }
    // 断面（x = 4.5 で切る。+x の側を取り除く）
    const b = new MeshBuilder();
    buildSoilCut(b, { nx: 1, nz: 0, d: 4.5 }, shape, site);
    const pb = tris(b, 'cut.soil');
    expect(pb.length).toBeGreaterThan(0);
    for (const p of pb) {
      expect(p.x).toBeCloseTo(4.496, 3);
      // 地下の部屋の下は床版の下まで、外は地面の線まで
      const inside = p.z > -0.08 + 2e-3 && p.z < 7.36 - 2e-3;
      expect(p.y).toBeLessThanOrEqual((inside ? -2.4 - 0.3 : groundAt(0, p.z)) + 1e-3);
    }
    // 地下の床のすぐ下は、コンクリートの床版の帯
    expect(tris(b, 'ext.basement').length).toBeGreaterThan(0);
    // 地面の高さが分からない（平らな敷地）ときは何も張らない
    const c = new MeshBuilder();
    buildSoilCut(c, { y: -1.05 }, shape, { min: site.min, max: site.max });
    expect(c.isEmpty()).toBe(true);
  });
});

describe('地下の階と、点検・敷地の断面図・読み込みの画面の文', () => {
  const b = () => model([floor(0, -2400, 9100, 7280, [[2, 'shutter', 1000, 5000]]), floor(1, 500, 9100, 7280), floor(2, 3400, 9100, 7280)]);

  it('敷地の断面図: 基礎は GL から 1 階の床まで（地下の床を 1 階の床と読んで、高さが負の四角を描かない）', async () => {
    const { terrainSectionSvg } = await import('../src/core/terrainSection');
    const m = b();
    const ext = { minX: -3000, minY: -3000, maxX: 12100, maxY: 12000 };
    m.siteLevels = { terrain: { glMm: 0, points: [{ x: -3000, y: -3000, mm: 0 }, { x: 12100, y: -3000, mm: 0 }, { x: 12100, y: 12000, mm: 0 }, { x: -3000, y: 12000, mm: 0 }] } } as BuildingModel['siteLevels'];
    const svg = terrainSectionSvg(m, ext, 'bottom');
    expect(svg).toBeTruthy();
    const hs = [...svg!.matchAll(/height="(-?[\d.]+)"/g)].map((x) => +x[1]);
    expect(hs.length).toBeGreaterThan(3);
    expect(Math.min(...hs)).toBeGreaterThanOrEqual(0);
    expect(svg).toContain('地下1階');
  });

  it('点検の文の「0階」は「地下1階」。地下（コンクリートの躯体）は、木造の直下率・張り出しの柱・梁のスパンの対象にしない', async () => {
    const { woodCheck } = await import('../src/parser/woodCheck');
    const { buildCheck } = await import('../src/core/buildCheck');
    const { readingScore } = await import('../src/parser/readingScore');
    const m = b();
    // 1 階を地下より大きくする（地下が木造の下階なら、直下率・張り出しの警告が出る形）
    m.floors[1] = floor(1, 500, 12740, 9100);
    const wood = woodCheck(m);
    const texts = [...wood.flatMap((i) => [i.title, i.detail]), ...buildCheck(m).flatMap((i) => [i.title, i.reason, i.advice]), ...readingScore(m).fixes.flatMap((f) => [f.title, f.detail]), ...readingScore(m).parts.map((p) => p.note)];
    for (const t of texts) expect(t ?? '', t ?? '').not.toMatch(/(^|[^0-9.])0 ?階/);
    // 1 階が地下より広いのは普通の形（部分的な地下）。読み違いの疑いにしない
    expect(readingScore(m).fixes.some((f) => /より広く読めています/.test(f.title))).toBe(false);
    expect(wood.filter((i) => /^(support|overhang-post|span)-/.test(i.id) && (i.level === 0 || i.id.endsWith('-1') || i.id.includes('-0-')))).toEqual([]);
    // 地上の階どうしは今までどおり見る
    const up = model([floor(1, 500, 9100, 7280), floor(2, 3400, 12740, 9100)]);
    expect(woodCheck(up).some((i) => i.id.startsWith('overhang-post-'))).toBe(true);
  });

  it('ページの一覧の題: 地下の階は「地下1階」、地上だけなら今までどおり', async () => {
    const { classifyPage } = await import('../src/parser/pageMap');
    expect(classifyPage([], 0, [0, 1]).title).toBe('地下1階・1階 平面図');
    expect(classifyPage([], 0, [1, 2]).title).toBe('1・2階 平面図');
  });

  it('「この階は地下」と立面図の階高: 地下になる階のぶんを外し、戻すと元どおり。面積表の並びも往復で変わらない', () => {
    const m = model([floor(1, 500, 9100, 7280, [], 2700), floor(2, 3200, 9100, 7280, [], 2800), floor(3, 6000, 9100, 7280, [], 2600)]);
    m.heights = { source: 'elevation', floor1: 500, storyHeights: [2700, 2800] };
    m.report.areaTable = { total: 190, 1: 66, 2: 66, 3: 58, build: 70 } as BuildingModel['report']['areaTable'];
    const before = JSON.stringify(m.report);
    expect(markBasement(m, 1)).toBe(true);
    expect(m.heights?.storyHeights).toEqual([2800]);
    expect(m.report.areaTable?.[0]).toBe(66);
    expect(clearBasement(m)).toBe(true);
    expect(m.heights?.storyHeights).toEqual([2700, 2800]);
    expect(JSON.stringify(m.report)).toBe(before);
  });
});
