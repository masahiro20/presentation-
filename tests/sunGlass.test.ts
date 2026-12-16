// 日照: ガラスを日が通って室内・中庭に落ちる（2026-12。本番を見たうえでの指摘から）
//
// 起きていたこと:
//  - 読み込んだ 3DS（設計 CAD の書き出し）の窓が、日を止めていた。原因は 3 つ:
//      1) ガラスが「サッシのオブジェクトの中の一部の面」として入っている（面ごとにマテリアルが違う）のに、
//         オブジェクト単位で 1 つの材質・1 つの「ガラスかどうか」にまとめていた（枠が混ざるとガラスでなくなる）
//      2) 手がかりが透明度しか無い（名前は PM36 のような連番）。日本語の名前は Shift_JIS が文字化けして読めなかった
//      3) 日照だけのツールは、ガラスと見分けても「ガラスも影を落とす」決まりだった
//  - 庭に立てた独立壁（両側とも外）に窓を置くと、壁が 1.8 m で切れて窓だけが壁の上に飛び出していた
//
// 決まり（ここで固定する）:
//  - ガラスは日が通る（表示の影を落とさない・日当たりの計算の光線も通す）。枠・壁は止める
//  - ガラスの面が無く、壁に穴があいているだけの 3DS も日が通る
//  - 自動で見分けられないガラスは、手で「この部分はガラス」と指定でき、指定はプロジェクトに残る
//  - 日影図だけは、建物を窓もふさがった塊として扱う（窓から窓へ抜ける光で影の中に日なたの点を作らない）
//  - PDF から起こした家の独立壁の窓は、窓の上まで壁が立ち上がり、ガラス入り／素通しのどちらも日が通る
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { importModelFile, PlacedModel } from '../src/sunstudy/importModel';
import type { BakedMeshData } from '../src/sunstudy/importModel';
import { DEFAULT_PLACEMENT, type ImportedModel, type ModelPlacement } from '../src/sunstudy/types';
import { GLASS_OPACITY_MAX, decodeModelName, glassPartKey, glassPartLabel, isGlassPart, sanitizeGlassOverrides, withGlassOverride } from '../src/sunstudy/glass';
import { toggledOverride } from '../src/sunstudy/glassPick';
import { buildStudyOccluder, isShadedStudy } from '../src/sunstudy/analysis';
import type { StudyScene } from '../src/sunstudy/scene';
import { buildOccluderFrom, isShadedFrom } from '../src/sun/analysis';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import { FENCE_TOP_M, fenceTopM, gardenOpeningGlazed, isGardenWall, setGardenOpeningGlazed } from '../src/core/gardenWall';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';
import { GLASS_HOUSE, SJIS, glassHouseTds, type GlassVariant } from './helpers/tds';

const latin1 = (bytes: readonly number[]) => String.fromCharCode(...bytes);

// ---------------------------------------------------------------------------
// ガラスの見分け
// ---------------------------------------------------------------------------

describe('3DS の名前の読み直し（decodeModelName）', () => {
  it('1 バイト = 1 文字で読まれた Shift_JIS を日本語に戻す（全角・半角カナ）', () => {
    expect(decodeModelName(latin1(SJIS.ガラス))).toBe('ガラス');
    expect(decodeModelName(latin1(SJIS.透明ガラス))).toBe('透明ガラス');
    expect(decodeModelName(latin1(SJIS.半角ガラス))).toBe('ｶﾞﾗｽ');
    expect(decodeModelName(latin1(SJIS.床))).toBe('床');
    expect(decodeModelName(latin1(SJIS.サッシ))).toBe('サッシ');
  });

  it('ASCII の名前・すでに正しい日本語・空文字はそのまま。UTF-8 のバイト列は UTF-8 として読む', () => {
    expect(decodeModelName('PM36')).toBe('PM36');
    expect(decodeModelName('007cn')).toBe('007cn');
    expect(decodeModelName('ガラス')).toBe('ガラス');
    expect(decodeModelName('')).toBe('');
    const utf8 = String.fromCharCode(...new TextEncoder().encode('窓ガラス'));
    expect(decodeModelName(utf8)).toBe('窓ガラス');
  });
});

describe('ガラスの見分け（isGlassPart）', () => {
  it('透けたマテリアルはガラス: 透明度 30 % 以上（不透明度 0.7 以下）。名前が連番でもよい', () => {
    expect(GLASS_OPACITY_MAX).toBe(0.7);
    expect(isGlassPart('007cn', ['PM36'], 0.2)).toBe(true); // 透明度 80 %
    expect(isGlassPart('0041f', ['PM81'], 0.11)).toBe(true); // 透明度 89 %
    expect(isGlassPart('x', ['mat07'], 0.5)).toBe(true); // 透明度 50 % ちょうど（以前は 0.5 未満だけで、壁になっていた）
    expect(isGlassPart('x', ['mat07'], 0.7)).toBe(true);
    // 少しだけ透けた（透明度 20 %・5 %）仕上げ材は壁
    expect(isGlassPart('x', ['PM67'], 0.8)).toBe(false);
    expect(isGlassPart('x', ['PM9'], 0.95)).toBe(false);
  });

  it('マテリアル名がガラス（glass・glazing・ガラス・ｶﾞﾗｽ・硝子・窓）なら、不透明でもガラス', () => {
    for (const n of ['Glass', 'glazing_low_e', 'ガラス', '透明ガラス', 'ｶﾞﾗｽ', '型板硝子', '窓']) expect(isGlassPart('part_1', [n], 1), n).toBe(true);
    expect(isGlassPart('part_1', ['外壁'], 1)).toBe(false);
    expect(isGlassPart('part_1', ['サッシ'], 1)).toBe(false);
  });

  it('マテリアルの情報があるときは、オブジェクト名より優先する（「窓付き外壁」は壁）。無いときだけオブジェクト名', () => {
    expect(isGlassPart('窓付き外壁', ['外壁'], 1)).toBe(false);
    expect(isGlassPart('Wall_with_windows', ['Concrete'], 1)).toBe(false);
    expect(isGlassPart('window_1', [], 1)).toBe(true);
    expect(isGlassPart('wall_s', [], 1)).toBe(false);
    // 枠とガラスが混ざった 1 部品（分けられなかったとき）は壁
    expect(isGlassPart('x', ['Alu', 'Glass'], 1)).toBe(false);
  });
});

describe('手での指定（glassOverrides）', () => {
  it('足す・外す・保存データの整え', () => {
    const a = withGlassOverride(undefined, 'part_0｜mat07', 'glass');
    expect(a).toEqual({ 'part_0｜mat07': 'glass' });
    const b = withGlassOverride(a, 'wall_s', 'solid');
    expect(b).toEqual({ 'part_0｜mat07': 'glass', wall_s: 'solid' });
    expect(a).toEqual({ 'part_0｜mat07': 'glass' }); // 元は変えない
    expect(withGlassOverride(b, 'wall_s', null)).toEqual({ 'part_0｜mat07': 'glass' });
    expect(withGlassOverride(a, 'part_0｜mat07', null)).toBeUndefined();
    expect(sanitizeGlassOverrides({ a: 'glass', b: 'solid', c: 'maybe', d: 1 })).toEqual({ a: 'glass', b: 'solid' });
    expect(sanitizeGlassOverrides(null)).toBeUndefined();
    expect(sanitizeGlassOverrides(['glass'])).toBeUndefined();
    expect(sanitizeGlassOverrides({})).toBeUndefined();
    expect(glassPartLabel('part_0｜mat07')).toBe('part_0（mat07）');
    expect(glassPartLabel('wall_s')).toBe('wall_s');
  });

  it('クリックで切り替える: 壁 → ガラス、もう一度で元に戻る（自動の見分けと同じになるなら指定を外す）', () => {
    const part = new THREE.Mesh();
    part.userData = { glass: false, autoGlass: false };
    expect(toggledOverride(part)).toBe('glass');
    part.userData = { glass: true, autoGlass: false };
    expect(toggledOverride(part)).toBeNull();
    part.userData = { glass: true, autoGlass: true };
    expect(toggledOverride(part)).toBe('solid');
    part.userData = { glass: false, autoGlass: true };
    expect(toggledOverride(part)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 合成の 3DS（壁に窓のあいた箱・庭に立つ独立壁に窓）
// ---------------------------------------------------------------------------

const placed: PlacedModel[] = [];
afterEach(() => {
  for (const p of placed.splice(0)) p.dispose();
});

async function load(variant: GlassVariant): Promise<ImportedModel> {
  return importModelFile({ name: `house_${variant}.3ds`, data: glassHouseTds(variant) });
}

function place(model: ImportedModel, over: Partial<ModelPlacement> = {}): PlacedModel {
  const p = new PlacedModel(model, { ...DEFAULT_PLACEMENT, unit: 'mm', upAxis: 'z', hiddenObjects: model.objects.filter((o) => o.autoHidden).map((o) => o.name), ...over });
  p.applyTransform();
  p.pivot.updateMatrixWorld(true);
  placed.push(p);
  return p;
}

/** 日照だけのツールの解析と同じ遮蔽物（建物だけ）。opaqueGlass = 日影図の「建物は塊」 */
function occluderOf(p: PlacedModel, opaqueGlass = false) {
  const building = new THREE.Group();
  building.add(p.pivot);
  building.updateMatrixWorld(true);
  const scene = { groups: { building, neighbors: new THREE.Group(), terrain: new THREE.Group() } } as unknown as StudyScene;
  return buildStudyOccluder(scene, { building: true, neighbors: false, terrain: false, opaqueGlass });
}

/**
 * 合成の家の座標（mm・x = 東、y = 北、z = 上）を、置いた後のワールド座標（m・x = 東、y = 上、z = 南）に直す関数。
 * 屋根（いちばん高く、平面でいちばん広い）の箱から決める: 屋根は x ±4300、y は −3300〜+3300、上面 z = 2900
 */
function mapper(p: PlacedModel): (x: number, y: number, z: number) => THREE.Vector3 {
  let roof: THREE.Box3 | null = null;
  p.pivot.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const b = new THREE.Box3().setFromObject(m);
    if (!roof || b.max.y > roof.max.y + 1e-6 || (Math.abs(b.max.y - roof.max.y) < 1e-6 && b.max.x - b.min.x > roof.max.x - roof.min.x)) roof = b;
  });
  const r = roof! as THREE.Box3;
  const cx = (r.min.x + r.max.x) / 2;
  const cz = (r.min.z + r.max.z) / 2;
  const top = r.max.y;
  return (x, y, z) => new THREE.Vector3(cx + x / 1000, top - (GLASS_HOUSE.h + 200 - z) / 1000, cz - y / 1000);
}

/** 南から高度 30° の日（南 = +z） */
const SUN = new THREE.Vector3(0, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)).normalize();
const H = GLASS_HOUSE;
/** 室内の点（南の壁の内側の面から 1 m 北・床から 0.3 m）。日の光線は壁の所で高さ約 0.9 m を通る */
const inRoom = (x: number): [number, number, number] => [x, -H.d / 2 + H.t + 1000, 300];
/** 庭の点（独立壁の 2 m 北・地面から 50 mm）。日の光線は壁の所で高さ約 1.2 m を通る */
const inGarden = (x: number): [number, number, number] => [x, H.fence.y + 2000, 50];
const X_WINDOW = (H.south.x0 + H.south.x1) / 2; // 掃き出し窓の中ほど
const X_FRAME = H.south.x0 + 25; // 窓の縦枠の中
const X_WALL = 0; // 2 つの窓の間の壁

describe('読み込んだ 3DS: ガラスの見分けと部品の分け方', () => {
  it('Shift_JIS のマテリアル名「ガラス」: 名前を読み直してガラスと見分け、床は地面にしない', async () => {
    const m = await load('sjis-name');
    const names = m.raw.children.map((o) => o.name);
    expect(names).toEqual(expect.arrayContaining(['床', '屋根', '塀']));
    const glass = (m.raw.children as THREE.Mesh[]).filter((o) => (o.userData as BakedMeshData).glass);
    expect(glass).toHaveLength(4); // 南 2・北 1・塀 1
    for (const g of glass) {
      expect((g.userData as BakedMeshData).materialName).toBe('ガラス');
      expect((g.userData as BakedMeshData).noShadow).toBe(true);
    }
    // 「床」は底の大きく薄い板でも建物の床（隠すと、窓から入った日の落ちる床が無くなる）
    expect(m.objects.find((o) => o.name === '床')!.autoHidden).toBe(false);
    expect(m.notes.some((n) => /ガラスと判定した部分（日が通る・影を落とさない）: 4 個/.test(n))).toBe(true);
  });

  it('透明度だけが手がかり（名前は mat07・透明度 50 %）でもガラス', async () => {
    const m = await load('transparency');
    const glass = (m.raw.children as THREE.Mesh[]).filter((o) => (o.userData as BakedMeshData).glass);
    expect(glass).toHaveLength(4);
    for (const g of glass) expect((g.userData as BakedMeshData).origOpacity).toBeCloseTo(0.5, 6);
  });

  it('壁・枠・ガラスが 1 つのオブジェクト（面の番号は飛び飛び）: マテリアルごとの部品に分け、ガラスの面だけをガラスにする', async () => {
    const m = await load('multi-material');
    const south = (m.raw.children as THREE.Mesh[]).filter((o) => o.name === 'wall_s');
    expect(south.map((o) => (o.userData as BakedMeshData).materialName).sort()).toEqual(['サッシ', '外壁', 'ｶﾞﾗｽ'].sort());
    const tris = (o: THREE.Mesh) => o.geometry.getAttribute('position').count / 3;
    const byMat = (name: string) => south.find((o) => (o.userData as BakedMeshData).materialName === name)!;
    // 南の壁: ガラスは窓 2 枚 = 箱 2 つ = 24 面、枠は 2 窓 × 4 本 = 96 面
    expect(tris(byMat('ｶﾞﾗｽ'))).toBe(24);
    expect(tris(byMat('サッシ'))).toBe(96);
    expect((byMat('ｶﾞﾗｽ').userData as BakedMeshData).glass).toBe(true);
    expect((byMat('サッシ').userData as BakedMeshData).glass).toBe(false);
    expect((byMat('外壁').userData as BakedMeshData).glass).toBe(false);
    // ガラスの部品の面は、どれも厚さ 10 mm のガラスの箱の中にある（面の割り当てが正しい。three の読み込みは、
    // マテリアルの面の番号が連続している前提で、飛び飛びだと別の面をガラスにしてしまう）
    const box = byMat('ｶﾞﾗｽ').geometry.boundingBox!;
    expect(box.max.y - box.min.y).toBeCloseTo(10, 3);
    expect(box.min.z).toBeCloseTo(H.south.z0 + 50, 3);
    expect(box.max.z).toBeCloseTo(H.south.z1 - 50, 3);
  });

  it('CAD の書き出しによくある形（名前は連番・透明度 80 %・ガラスはサッシのオブジェクトの一部の面）でもガラスを拾う', async () => {
    const m = await load('cad-serial');
    const glass = (m.raw.children as THREE.Mesh[]).filter((o) => (o.userData as BakedMeshData).glass);
    expect(glass).toHaveLength(4);
    for (const g of glass) {
      expect((g.userData as BakedMeshData).materialName).toBe('PM36');
      expect((g.userData as BakedMeshData).splitPart).toBe(true);
      expect(g.geometry.getAttribute('position').count / 3).toBe(12);
      // 同じオブジェクトの枠は壁
      const frame = (m.raw.children as THREE.Mesh[]).find((o) => o.name === g.name && o !== g)!;
      expect((frame.userData as BakedMeshData).materialName).toBe('PM34');
      expect((frame.userData as BakedMeshData).glass).toBe(false);
    }
  });

  it('手がかりの無いガラス（不透明・名前は mat07）は自動では拾えない → 手で指定する', async () => {
    const m = await load('opaque-unknown');
    expect((m.raw.children as THREE.Mesh[]).some((o) => (o.userData as BakedMeshData).glass)).toBe(false);
    expect(m.notes.some((n) => /ガラスと判定した部分/.test(n))).toBe(false);
  });
});

describe('読み込んだ 3DS: 日がガラスを通り、枠・壁で止まる（日照だけのツールの解析）', () => {
  const variants: GlassVariant[] = ['sjis-name', 'transparency', 'multi-material', 'cad-serial', 'holes'];
  for (const v of variants) {
    it(`${v}: 窓の内側の床は日なた、壁の内側・枠の陰は日陰。独立壁の窓の向こうの地面も日なた`, async () => {
      const p = place(await load(v));
      const at = mapper(p);
      const occ = occluderOf(p);
      const shaded = (q: [number, number, number]) => isShadedStudy(occ, at(...q), SUN);
      expect(shaded(inRoom(X_WINDOW)), '窓の内側').toBe(false);
      expect(shaded(inRoom(X_WALL)), '壁の内側').toBe(true);
      expect(shaded(inRoom(X_FRAME)), '縦枠の陰').toBe(true);
      expect(shaded(inGarden(0)), '独立壁の窓の向こう').toBe(false);
      expect(shaded(inGarden(-1500)), '独立壁の壁の陰').toBe(true);
      // 表示の影も同じ: ガラスは影を落とさず（受ける）、ほかは落とす
      p.pivot.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !p.object || !m.parent || m.parent.name !== 'inner') return;
        expect(m.castShadow, m.name).toBe(!m.userData.glass);
        if (m.userData.glass) expect(m.receiveShadow).toBe(true);
      });
    });
  }

  it('日影図（建物は塊）: ガラスも日を止める。穴だけの窓は通る', async () => {
    const p = place(await load('cad-serial'));
    const at = mapper(p);
    const solid = occluderOf(p, true);
    expect(isShadedStudy(solid, at(...inRoom(X_WINDOW)), SUN)).toBe(true);
    expect(isShadedStudy(solid, at(...inGarden(0)), SUN)).toBe(true);
    const holes = place(await load('holes'));
    expect(isShadedStudy(occluderOf(holes, true), mapper(holes)(...inRoom(X_WINDOW)), SUN)).toBe(false);
  });

  it('手がかりの無いガラス: そのままでは日が止まる → 窓をクリックして「ガラス」にすると通る。指定は作り直しても残る', async () => {
    const model = await load('opaque-unknown');
    const p = place(model);
    const at = mapper(p);
    const origin = at(...inRoom(X_WINDOW));
    expect(isShadedStudy(occluderOf(p), origin, SUN)).toBe(true);
    // 室内から日の方向に見て最初に当たる部品 = 窓のガラス
    const hit = new THREE.Raycaster(origin, SUN).intersectObject(p.object!, true)[0];
    expect(hit).toBeDefined();
    const key = glassPartKey(hit.object);
    expect(key).toMatch(/^part_\d｜mat07$/);
    expect(toggledOverride(hit.object)).toBe('glass');
    p.placement.glassOverrides = withGlassOverride(p.placement.glassOverrides, key, 'glass');
    p.refreshGlass();
    expect(p.glassCount()).toBe(1);
    expect(hit.object.userData.glass).toBe(true);
    expect((hit.object as THREE.Mesh).castShadow).toBe(false);
    expect(isShadedStudy(occluderOf(p), origin, SUN)).toBe(false);
    // ほかの窓（指定していない）は止まったまま
    expect(isShadedStudy(occluderOf(p), at(...inGarden(0)), SUN)).toBe(true);
    // 形を作り直しても（表示モデルの切り替え・単位の変更など）指定は残る
    p.placement.appearance = 'original';
    p.rebuild();
    p.applyTransform();
    p.pivot.updateMatrixWorld(true);
    expect(p.glassCount()).toBe(1);
    expect(isShadedStudy(occluderOf(p), mapper(p)(...inRoom(X_WINDOW)), SUN)).toBe(false);
    // 「壁として扱う」: 自動でガラスと見分けた部品を壁に戻せる
    const auto = place(await load('transparency'));
    const o2 = mapper(auto)(...inRoom(X_WINDOW));
    const h2 = new THREE.Raycaster(o2, SUN).intersectObject(auto.object!, true)[0];
    expect(toggledOverride(h2.object)).toBe('solid');
    auto.placement.glassOverrides = withGlassOverride(undefined, glassPartKey(h2.object), 'solid');
    auto.refreshGlass();
    expect(isShadedStudy(occluderOf(auto), o2, SUN)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// PDF から起こした家: 庭に立つ独立壁の窓
// ---------------------------------------------------------------------------

const P = (x: number, y: number): Vec2 => ({ x, y });
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };

/**
 * 8 m × 6 m の平屋（全体が LDK）と、南（図面の下）の庭に立つ壁（家から 3 m。東西 4 m）。
 * 壁の中ほど 2 m に窓（腰高 900・高さ 1500）
 */
function gardenModel(opening: Partial<Opening> | null): BuildingModel {
  const O = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
  const walls: Wall[] = O.map((a, i) => ({ id: `w${i}`, a, b: O[(i + 1) % O.length], thickness: 150, exterior: true, outsideSign: 1 as const }));
  walls.push({ id: 'g1', a: P(2000, 9000), b: P(6000, 9000), thickness: 150, exterior: false });
  const openings: Opening[] = [{ id: 'e1', wallId: 'w0', kind: 'entrance', t0: 1000, t1: 1900, sill: 0, height: 2300 }];
  if (opening) openings.push({ id: 'gw', wallId: 'g1', kind: 'window', t0: 1000, t1: 3000, sill: 900, height: 1500, interior: true, sash: 'fix', ...opening });
  const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: O, labelPos: P(4000, 3000), area: 48 }];
  const f1: Floor = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings, walls };
  return { name: 't', floors: [f1], northAngleDeg: 0, report };
}

/** PDF の家の解析と同じ決まりの遮蔽物: 窓ガラス（ext.glass*）は入れない */
function pdfOccluder(m: BuildingModel) {
  const g = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
  g.updateMatrixWorld(true);
  const occ = buildOccluderFrom([g], (mesh) => !String(mesh.userData.matKey ?? '').startsWith('ext.glass'));
  return { g, occ };
}

describe('庭に立つ独立壁の窓（PDF から起こした家）', () => {
  // 家と壁の間の地面（壁の 2 m 北）から、南へ 45° で見上げる光線。壁の所で高さ 2.05 m を通る（窓は床 0.5 + 0.9 〜 2.9 m）
  const DIR = new THREE.Vector3(0, 1, 1).normalize();
  const from = (xMm: number) => new THREE.Vector3(xMm / 1000, 0.05, 7);

  afterEach(() => {
    delete (globalThis as { __NO_FENCE_WINDOW_TOP?: boolean }).__NO_FENCE_WINDOW_TOP;
  });

  it('決まり: 家の外に立つ壁の見分け・天端・ガラス入り／素通し', () => {
    const f = gardenModel(null).floors[0];
    const garden = f.walls.find((w) => w.id === 'g1')!;
    expect(isGardenWall(f, garden)).toBe(true);
    expect(isGardenWall(f, f.walls[0])).toBe(false); // 外壁
    expect(isGardenWall(f, { a: P(4000, 0), b: P(4000, 6000), thickness: 100, exterior: false })).toBe(false); // 室内の間仕切り
    expect(isGardenWall(f, { a: P(4000, 3000), b: P(4000, 9000), thickness: 100, exterior: false })).toBe(false); // 家の中から外へ延びる壁
    // 天端: 窓が無ければ 1.8 m。窓があれば上端 ＋ 0.3 m。戸・門（床からの開口）は数えない
    expect(fenceTopM(0.5, [])).toBe(FENCE_TOP_M);
    expect(fenceTopM(0.5, [{ kind: 'window', sill: 900, height: 1500 }])).toBeCloseTo(3.2, 6);
    expect(fenceTopM(0.5, [{ kind: 'open', sill: 900, height: 1500 }])).toBeCloseTo(3.2, 6);
    expect(fenceTopM(0.5, [{ kind: 'window', sill: 300, height: 600 }])).toBe(FENCE_TOP_M); // 低い小窓は 1.8 m のまま
    expect(fenceTopM(0.5, [{ kind: 'door', sill: 0, height: 2000 }])).toBe(FENCE_TOP_M);
    expect(fenceTopM(0.5, [{ kind: 'open', sill: 0, height: 2000 }])).toBe(FENCE_TOP_M);
    // 階の天端まであと少し（0.6 m 未満）なら階の天端まで（上の階の下に細いすき間を残さない）。遠ければ窓の上 0.3 m のまま
    expect(fenceTopM(0.5, [{ kind: 'window', sill: 1700, height: 700 }], 3.4)).toBeCloseTo(3.4, 6);
    expect(fenceTopM(0.5, [{ kind: 'window', sill: 900, height: 1100 }], 3.4)).toBeCloseTo(2.8, 6);
    expect(fenceTopM(0.5, [{ kind: 'window', sill: 1700, height: 1500 }], 3.4)).toBeCloseTo(3.4, 6); // 階の天端より上へは出さない
    expect(fenceTopM(0.5, [], 3.4)).toBe(FENCE_TOP_M);
    // ガラス入り ⇔ 素通し（位置・腰高・高さはそのまま）
    const op: Opening = { id: 'x', wallId: 'g1', kind: 'window', t0: 1000, t1: 3000, sill: 900, height: 1500, windowStyle: 'koshi' };
    setGardenOpeningGlazed(op, false);
    expect(op).toMatchObject({ kind: 'open', t0: 1000, t1: 3000, sill: 900, height: 1500 });
    expect(op.interior).toBeUndefined();
    expect(gardenOpeningGlazed(op)).toBe(false);
    setGardenOpeningGlazed(op, true);
    expect(op).toMatchObject({ kind: 'window', interior: true, sash: 'fix', sill: 900, height: 1500 });
    expect(gardenOpeningGlazed(op)).toBe(true);
  });

  it('窓の無い独立壁は 1.8 m のまま（高さ 2.05 m の光線は上を越える。1 m の高さは止める）', () => {
    const { occ } = pdfOccluder(gardenModel(null));
    expect(isShadedFrom(occ, from(4000), DIR)).toBe(false);
    expect(isShadedFrom(occ, new THREE.Vector3(4, 0.05, 8), DIR)).toBe(true); // 壁の 1 m 手前から 45° → 高さ 1.05 m
  });

  it('ガラス入りの窓: 壁は窓の上まで立ち上がり、窓の所だけ日が通る（壁の所は止まる）。ガラスと枠がある', () => {
    const { g, occ } = pdfOccluder(gardenModel({}));
    // 幅 2 m の FIX はガラス 2 枚（中ほどに方立て）。ガラスの中ほど（x = 3.5 m）は通り、方立て（x = 4 m）は止める
    expect(isShadedFrom(occ, from(3500), DIR), 'ガラスの中ほど').toBe(false);
    expect(isShadedFrom(occ, from(4500), DIR), 'ガラスの中ほど').toBe(false);
    expect(isShadedFrom(occ, from(4000), DIR), '方立て').toBe(true);
    expect(isShadedFrom(occ, from(2500), DIR), '窓の横の壁').toBe(true);
    expect(isShadedFrom(occ, from(5600), DIR), '窓の横の壁').toBe(true);
    // 窓の上の壁（上端 2.9 m 〜 天端 3.2 m）: 壁の 2.95 m 手前から 45° → 高さ 3.0 m
    expect(isShadedFrom(occ, new THREE.Vector3(4, 0.05, 9 - 2.95), DIR), '窓の上の壁').toBe(true);
    // ガラスの面が壁の位置（z = 9 m 付近）にある
    let glassAtWall = 0;
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !String(m.userData.matKey ?? '').startsWith('ext.glass')) return;
      const pos = m.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i) - 9) < 0.1 && pos.getX(i) > 2.9 && pos.getX(i) < 5.1) glassAtWall++;
    });
    expect(glassAtWall).toBeGreaterThan(0);
  });

  it('素通しの窓: 同じく日が通り、壁の位置にガラスの面は無い', () => {
    const op: Opening = { id: 'gw', wallId: 'g1', kind: 'window', t0: 1000, t1: 3000, sill: 900, height: 1500 };
    setGardenOpeningGlazed(op, false);
    const { g, occ } = pdfOccluder({ ...gardenModel(null), floors: gardenModel(null).floors.map((f) => ({ ...f, openings: [...f.openings, op] })) });
    expect(isShadedFrom(occ, from(4000), DIR)).toBe(false);
    expect(isShadedFrom(occ, from(3500), DIR)).toBe(false);
    expect(isShadedFrom(occ, from(2500), DIR)).toBe(true);
    let glassAtWall = 0;
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !String(m.userData.matKey ?? '').startsWith('ext.glass')) return;
      const pos = m.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i) - 9) < 0.1 && pos.getX(i) > 2.9 && pos.getX(i) < 5.1) glassAtWall++;
    });
    expect(glassAtWall).toBe(0);
  });

  it('切り替え __NO_FENCE_WINDOW_TOP: 以前の 1.8 m 固定（窓の横の高さ 2.05 m は壁が無く、光が抜ける）', () => {
    (globalThis as { __NO_FENCE_WINDOW_TOP?: boolean }).__NO_FENCE_WINDOW_TOP = true;
    const { occ } = pdfOccluder(gardenModel({}));
    expect(isShadedFrom(occ, from(2500), DIR)).toBe(false);
  });
});
