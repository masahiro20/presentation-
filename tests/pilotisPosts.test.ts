// ピロティ・張り出し（上の階が駐車スペースや玄関ポーチの上に載る家）の決まり。合成の図面で確かめる:
//  - ツールが足す柱は、受ける壁の無い「角」と、長すぎる間口の「壁の通りの延長」だけ。間口を等分した位置・車や戸や窓の前には立てない
//  - 上の階の外形の真下にある離れた壁は、上の階を受ける壁（塀にしない・上の階の床まで）。真下に無い離れた壁は塀
//  - 階の図の切り出しで捨てていた離れた壁（袖壁・控え壁・表札の壁）と柱の印を、上の階の真下にあれば立てる
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { FREE_SPAN_NOTE, legacyOverhangPosts, overhangNotes, overhangPostSize, planOverhangPosts, postBlocked } from '../src/core/posts';
import { carriesUpperFloor, coveredByOutlines, wallDistToOutline } from '../src/core/supportWalls';
import { adoptOuterWalls, adoptOuterWallsAll, collectStrayWalls, type StrayWall } from '../src/parser/outerWalls';
import { woodCheck } from '../src/parser/woodCheck';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const wallsOf = (loop: Vec2[], lv: number): Wall[] => loop.map((a, i) => ({ id: `F${lv}-W${i}`, a, b: loop[(i + 1) % loop.length], thickness: 160, exterior: true, outsideSign: 1 as const }));
const floor = (level: number, loop: Vec2[], extra: Wall[] = []): Floor => ({
  level,
  elevation: 500 + (level - 1) * 2900,
  height: 2900,
  ceilingHeight: 2400,
  walls: [...wallsOf(loop, level), ...extra],
  openings: [],
  rooms: [],
  stairs: [],
  outline: [loop],
});
const outer = (id: string, x0: number, y0: number, x1: number, y1: number): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: 160, exterior: true, outsideSign: 1 });

// 1 階は 5,005 × 5,915 の小さな箱。2・3 階は 6,370 × 10,465 で、北（図面の上）へ 4,550・東へ 1,365 張り出す（下が 2 台の駐車とポーチ）
const BODY = rect(0, 0, 5005, 5915);
const UPPER = rect(0, -4550, 6370, 5915);
// 西の壁が北へ延びる・東は表札の壁（北の端）とポーチの壁
const WEST = outer('F1-Wwest', 0, -4095, 0, 0);
const GATE = outer('F1-Wgate', 6370, -4095, 6370, -3185);
const PORCH = outer('F1-Wporch', 6370, 0, 6370, 5915);

const g = globalThis as { __NO_OUTER_WALLS?: boolean; __NO_CARRY_WALLS?: boolean };
afterEach(() => {
  delete g.__NO_OUTER_WALLS;
  delete g.__NO_CARRY_WALLS;
});

describe('張り出しの足元にツールが足す柱', () => {
  it('両側の壁で受けるピロティには柱を足さない（間口を等分した位置に立てない）。長い間口は要確認に出す', () => {
    const lo = floor(1, BODY, [WEST, GATE, PORCH]);
    const up = floor(2, UPPER);
    const top = floor(3, UPPER);
    const plan = planOverhangPosts(lo, up, { moduleSize: 910, floors: [lo, up, top] });
    expect(plan.posts).toEqual([]);
    expect(plan.skipped).toEqual([]);
    // 壁から壁まで約 6.4 m を柱なしで渡す（壁が辺の手前で止まるぶん、少し長めに出る）
    expect(plan.maxFreeSpan).toBeGreaterThan(6200);
    expect(plan.maxFreeSpan).toBeLessThan(6600);
    expect(plan.maxFreeSpan).toBeGreaterThan(FREE_SPAN_NOTE);
    const notes = overhangNotes(lo, up, plan);
    expect(notes.length).toBe(1);
    expect(notes[0]).toMatch(/柱なしで渡しています/);
    // 以前の決まりは、間口 6,370 を 3 等分した位置に 2 本立てていた（車 2 台が入らない）
    const old = legacyOverhangPosts(lo, up);
    expect(old.some((p) => p.y === -4550 && p.x > 1000 && p.x < 5400)).toBe(true);
  });

  it('受ける壁が無い角には柱を立てる。2 層ぶんを受ける深いピロティは 180 角（120 の細い柱にしない）', () => {
    const lo = floor(1, BODY, [PORCH]);
    const up = floor(2, UPPER);
    const top = floor(3, UPPER);
    const plan = planOverhangPosts(lo, up, { moduleSize: 910, floors: [lo, up, top] });
    expect(plan.posts.map((p) => [p.x, p.y]).sort((a, b) => a[0] - b[0])).toEqual([[0, -4550], [6370, -4550]]);
    expect(plan.posts.every((p) => p.size === 180 && p.kind === 'free' && p.auto === true && !p.round)).toBe(true);
    expect(overhangNotes(lo, up, plan)[0]).toMatch(/ツールが1階の柱（180 角）を足しました/);
    // 1 層だけ・浅い張り出しなら 120 角、深ければ 150 角
    expect(overhangPostSize(1, 1820)).toBe(120);
    expect(overhangPostSize(1, 4550)).toBe(150);
    expect(overhangPostSize(2, 1820)).toBe(150);
  });

  it('半間ちょうどの張り出しは柱なし（メーターモジュールの 1,000 も）。袖壁の先の半間の持ち出しも柱なし', () => {
    const lo = floor(1, rect(0, 0, 8000, 6000));
    // メーターモジュール: 南へ 1,000
    expect(planOverhangPosts(lo, floor(2, rect(0, 0, 8000, 7000)), { moduleSize: 1000 }).posts).toEqual([]);
    // 尺モジュールとして読むと 1,000 は半間（910）を超えるので、角に立つ
    expect(planOverhangPosts(lo, floor(2, rect(0, 0, 8000, 7000)), { moduleSize: 910 }).posts.length).toBe(2);
    // 東の袖壁（上の階の東の辺の真下）が 1 階の南端で止まり、上の階はその先へ 910 出る
    const lo2 = floor(1, rect(0, 0, 4550, 5460), [outer('F1-Wsode', 6370, -5005, 6370, 5460), outer('F1-Whikae', 0, -4550, 0, -3640)]);
    const up2 = floor(2, rect(0, -5005, 6370, 6370));
    const plan = planOverhangPosts(lo2, up2, { moduleSize: 910 });
    expect(plan.posts).toEqual([]);
  });

  it('上の階の真下に無い離れた壁（塀）は、受ける壁に数えない', () => {
    // 張り出しの東の辺の 330 外を通る敷地の塀（上の階の外周の線の真下ではない）
    const fence = outer('F1-Wfence', 6700, -4550, 6700, 9000);
    const lo = floor(1, BODY, [WEST, fence]);
    const up = floor(2, UPPER);
    expect(carriesUpperFloor(fence, up.outline)).toBe(false);
    const plan = planOverhangPosts(lo, up, { moduleSize: 910 });
    // 東の辺の両端の角と、10 m を超える東の辺の途中（1 階の北の壁の通りの延長）
    expect(plan.posts.map((p) => [p.x, p.y]).sort((a, b) => a[1] - b[1])).toEqual([[6370, -4550], [6370, 0], [6370, 5915]]);
    // 同じ壁が上の階の東の辺の真下（6,370）にあれば受ける壁: 柱は要らない
    const lo2 = floor(1, BODY, [WEST, outer('F1-Wsode', 6370, -4550, 6370, 9000)]);
    expect(planOverhangPosts(lo2, up, { moduleSize: 910 }).posts).toEqual([]);
  });

  it('図面の車・玄関や戸・窓の前には立てない（立てなかった所は要確認に出す）', () => {
    const lo = floor(1, BODY, [PORCH]);
    // 北西の角の真上に車（南北向き）
    lo.exterior = { cars: [{ x: 600, y: -3000, rot: 90 }], trees: [] };
    const up = floor(2, UPPER);
    const plan = planOverhangPosts(lo, up, { moduleSize: 910 });
    expect(plan.posts.map((p) => [p.x, p.y])).toEqual([[6370, -4550]]);
    expect(plan.skipped.length).toBe(1);
    expect(plan.skipped[0].why).toBe('図面の車の位置');
    expect(overhangNotes(lo, up, plan).some((n) => /柱を足していません/.test(n))).toBe(true);
    // 北の壁（y = 0）の玄関戸の正面 1.5m・窓の正面 1m は不可、窓の正面 2m は可
    const lo2 = floor(1, BODY);
    lo2.openings = [
      { id: 'e', wallId: 'F1-W0', kind: 'entrance', t0: 1000, t1: 1900, sill: 0, height: 2200 },
      { id: 'w', wallId: 'F1-W0', kind: 'window', t0: 3000, t1: 4600, sill: 900, height: 1100 },
    ];
    expect(postBlocked(lo2, P(1450, -1500))).toBe('玄関の前');
    expect(postBlocked(lo2, P(3800, -1000))).toBe('窓の前');
    expect(postBlocked(lo2, P(3800, -2000))).toBeNull();
    expect(postBlocked(lo2, P(2400, -1000))).toBeNull();
  });

  it('4 間を超える間口だけ、下の階の壁の通りの延長に 1 本足す', () => {
    // 1 階 10,920 × 5,460。間仕切りが x = 5,460 を通る。2 階は北へ 2,730 張り出す
    const body = rect(0, 0, 10920, 5460);
    const part: Wall = { id: 'F1-Wp', a: P(5460, 0), b: P(5460, 5460), thickness: 130, exterior: false };
    const lo = floor(1, body, [part]);
    const up = floor(2, rect(0, -2730, 10920, 5460));
    const plan = planOverhangPosts(lo, up, { moduleSize: 910 });
    expect(plan.posts.map((p) => [p.x, p.y]).sort((a, b) => a[0] - b[0])).toEqual([[0, -2730], [5460, -2730], [10920, -2730]]);
    // 壁の通りが無ければ足さず、間口の長さを要確認に出す
    const plan2 = planOverhangPosts(floor(1, body), up, { moduleSize: 910 });
    expect(plan2.posts.length).toBe(2);
    expect(plan2.maxFreeSpan).toBeGreaterThan(9000);
  });

  it('図面に柱の印がある張り出しは、設計士の受け方に従って足さない。階の重ね位置が疑わしいときも足さない', () => {
    const lo = floor(1, rect(0, 1820, 9100, 7280));
    lo.posts = [{ id: 'drawn', x: 500, y: 300, size: 105, kind: 'free' }];
    const up = floor(2, rect(0, 0, 5460, 7280));
    expect(planOverhangPosts(lo, up, { moduleSize: 910, trustDrawn: true }).posts).toEqual([]);
    // チェックで数えるとき（trustDrawn なし）は、柱から半間を超えて離れた角が残る
    expect(planOverhangPosts(lo, up, { moduleSize: 910 }).posts.map((p) => [p.x, p.y])).toEqual([[5460, 0]]);
    // 上の階が 1 階から何か所もはみ出す（12 角の星形）: 読み違いの疑い
    const star: Vec2[] = [];
    for (let i = 0; i < 12; i++) star.push(P(4000 + Math.cos((i * Math.PI) / 6) * (i % 2 ? 3000 : 9000), 4000 + Math.sin((i * Math.PI) / 6) * (i % 2 ? 3000 : 9000)));
    const lo3 = floor(1, rect(2000, 2000, 6000, 6000));
    const plan3 = planOverhangPosts(lo3, floor(2, star), { moduleSize: 910 });
    expect(plan3.doubtful).toBe(true);
    expect(plan3.posts).toEqual([]);
  });

  it('木造チェック: 受ける壁の無い角は警告、壁で受けていれば長い間口のお知らせだけ', () => {
    const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
    const bare = { name: 't', northAngleDeg: 0, floors: [floor(1, BODY, [PORCH]), floor(2, UPPER)], report } as BuildingModel;
    const a = woodCheck(bare).filter((i) => /^overhang-(post|span)-/.test(i.id));
    expect(a.map((i) => [i.id, i.severity])).toEqual([['overhang-post-2', 'warn']]);
    const held = { name: 't', northAngleDeg: 0, floors: [floor(1, BODY, [WEST, GATE, PORCH]), floor(2, UPPER)], report } as BuildingModel;
    const b = woodCheck(held).filter((i) => /^overhang-(post|span)-/.test(i.id));
    expect(b.map((i) => [i.id, i.severity])).toEqual([['overhang-span-2', 'info']]);
  });
});

describe('上の階を受ける壁か、塀か', () => {
  it('上の階の外形の真下（外周の線の上・内側）にある長さの割合で決める', () => {
    expect(coveredByOutlines(P(6370, -4550), P(6370, 5915), [UPPER])).toBe(1);
    // 外周の線から 250 以内は真下、600 外は真下ではない
    expect(coveredByOutlines(P(6570, 0), P(6570, 5000), [UPPER])).toBe(1);
    expect(coveredByOutlines(P(6970, 0), P(6970, 5000), [UPPER])).toBe(0);
    // 上の階の南端（5,915）から 910 外へ延びる袖壁: 8 割が真下 → 受ける壁
    expect(carriesUpperFloor({ a: P(6370, 2730), b: P(6370, 6825) }, [UPPER])).toBe(true);
    // 張り出しの下を少し通るだけの塀は塀のまま
    expect(carriesUpperFloor({ a: P(6370, 4000), b: P(6370, 14000) }, [UPPER])).toBe(false);
    expect(wallDistToOutline({ a: P(6370, 0), b: P(6370, 5915) }, [BODY])).toBe(1365);
    expect(wallDistToOutline({ a: P(2000, 1000), b: P(2000, 9000) }, [BODY])).toBe(0);
  });

  it('3D: 受ける壁は上の階の床まで、塀は 1.8m（塀に窓があるときの立ち上げは core/gardenWall.ts の決まり）', () => {
    const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
    const fence = outer('F1-Wfence', 9000, 0, 9000, 5915);
    const lo = floor(1, BODY, [PORCH, fence]);
    const rooms: Room[] = [{ id: 'r1', name: 'LDK', type: 'ldk', polygon: BODY, labelPos: P(2500, 3000), area: 29.6 }];
    lo.rooms = rooms;
    const openings: Opening[] = [
      { id: 'o1', wallId: 'F1-Wporch', kind: 'window', t0: 1000, t1: 3730, sill: 1300, height: 700 },
    ];
    lo.openings = openings;
    const up = floor(2, UPPER);
    up.rooms = [{ id: 'r2', name: '洋室', type: 'bedroom', polygon: UPPER, labelPos: P(3000, 0), area: 66.6 }];
    const model: BuildingModel = { name: 't', floors: [lo, up], northAngleDeg: 0, report };
    let group = buildBuilding(model, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
    // 壁の通り（x）ごとに、その近く（±0.1m）・1 階の範囲（z 0.3〜5.6）にある頂点の高さを集める
    const ys = (x: number, key?: RegExp, z0 = 0.3, z1 = 5.6) => {
      const out: number[] = [];
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || (key && !key.test(String(m.userData.matKey)))) return;
        const pos = m.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - x) < 0.1 && pos.getZ(i) > z0 && pos.getZ(i) < z1) out.push(pos.getY(i));
      });
      return out;
    };
    // ポーチの壁（1 階の本体から 1,365 離れているが、上の階の東の辺の真下）: 地面から 2 階の床（3.4m）まで
    const porchWall = ys(6.37, /^ext\.wall/);
    expect(Math.max(...porchWall)).toBeGreaterThan(3.35);
    expect(Math.min(...porchWall)).toBeLessThan(0.01);
    // 塀（上の階の真下に無い、家から離れた壁）: 天端 1.8m（窓の無い壁は両端だけに頂点があるので、範囲を端まで広げて見る）
    const fenceAll = ys(9.0, undefined, -0.01, 5.92);
    expect(fenceAll.length).toBeGreaterThan(0);
    expect(Math.max(...fenceAll)).toBeLessThanOrEqual(1.81);
    // 受ける壁の窓は壁の中に納まる（窓の上にも壁が続く）
    expect(porchWall.filter((y) => y > 2.5 + 0.01).length).toBeGreaterThan(0);
    // 元の動き（切り替え）: ポーチの壁も塀の高さ 1.8m で止まり、上の階が宙に浮く
    g.__NO_CARRY_WALLS = true;
    lo.openings = [];
    group = buildBuilding(model, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
    expect(Math.max(...ys(6.37, /^ext\.wall/))).toBeLessThanOrEqual(1.81);
  });
});

describe('建物から離れて描かれた壁（袖壁・控え壁・表札の壁）と柱の印', () => {
  const stray = (x0: number, y0: number, x1: number, y1: number, d = 106): StrayWall => ({ a: P(x0, y0), b: P(x1, y1), d });

  it('切り出しで図に入らなかった壁片を、近くの図に預ける（遠い物・ほかの図の物は預けない）', () => {
    const w = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1), d: 106 });
    const in1 = w(0, 0, 5000, 0);
    const in2 = w(20000, 0, 25000, 0);
    const near = w(6400, -5000, 6400, 5000);
    const far = w(-9000, 0, -9000, 3000);
    const other = w(21000, 2000, 21000, 3000);
    const plans = [
      { bbox: { minX: 0, minY: 0, maxX: 5000, maxY: 6000 }, walls: [in1] },
      { bbox: { minX: 20000, minY: 0, maxX: 26000, maxY: 6000 }, walls: [in2] },
    ];
    const got = collectStrayWalls([in1, in2, near, far, other], plans);
    expect(got.get(plans[0])?.length).toBe(1);
    expect(got.get(plans[0])?.[0].a).toEqual(P(6400, -5000));
    expect(got.get(plans[1])?.length).toBe(1);
    g.__NO_OUTER_WALLS = true;
    expect(collectStrayWalls([in1, near], plans).size).toBe(0);
  });

  it('上の階の真下にある離れた壁は立てる。本体の中の線・上の階の外の塀・すでにある壁は採らない', () => {
    const lo = floor(1, rect(0, 0, 4550, 5460));
    const upper = [rect(0, -5005, 6370, 6370)];
    const strays = [
      stray(6420, -5900, 6420, 5500), // 東の袖壁（上の階の東の辺の真下。北へ 900 はみ出す）
      stray(158, -4456, 158, -3442, 104), // 西の控え壁（太い塗りが 2 枚の壁片に読める）
      stray(53, -4506, 53, -3349),
      stray(2000, 1000, 2000, 4000), // 本体の中の太い線（家具）
      stray(9000, -5000, 9000, 6000), // 上の階の外の塀
      stray(4550, 500, 4550, 5000), // すでにある外壁と同じ所
      stray(6369, 1966, 6475, 1966), // 袖壁の中の柱の印（壁に重なるので柱にしない）
    ];
    const r = adoptOuterWalls(lo, upper, strays);
    expect(r.walls.length).toBe(2);
    const sode = r.walls.find((w) => w.a.x > 6000)!;
    expect(Math.abs(sode.b.y - sode.a.y)).toBeGreaterThan(11000);
    expect(sode.exterior).toBe(true);
    const hikae = r.walls.find((w) => w.a.x < 500)!;
    expect(Math.abs(hikae.b.y - hikae.a.y)).toBeGreaterThan(1000);
    expect(r.posts).toEqual([]);
    // 立てた壁で受けられるので、柱は足さない
    lo.walls.push(...r.walls.map((w) => ({ ...w, a: P(Math.round(w.a.x / 455) * 455, w.a.y), b: P(Math.round(w.b.x / 455) * 455, w.b.y) })));
    expect(planOverhangPosts(lo, floor(2, upper[0]), { moduleSize: 910 }).posts).toEqual([]);
    g.__NO_OUTER_WALLS = true;
    expect(adoptOuterWalls(floor(1, rect(0, 0, 4550, 5460)), upper, strays).walls).toEqual([]);
  });

  it('立てた壁に端が触れる壁（表札の壁の折れ）も立てる。上の階の下の四角い印は柱', () => {
    const lo = floor(1, rect(0, 0, 5460, 6370));
    const upper = [rect(0, -4550, 6370, 6370)];
    const strays = [
      stray(6420, -4400, 6420, -3180), // 表札の壁（縦）
      stray(6420, -4350, 7300, -4350), // 折れて外へ出る壁（上の階の真下は 2 割だけ）
      stray(3000, -3052, 3000, -2946), // 駐車スペースの中の柱の印（106 角）
      stray(8000, -3052, 8000, -2946), // 上の階の外の印
    ];
    const r = adoptOuterWalls(lo, upper, strays);
    expect(r.walls.length).toBe(2);
    expect(r.posts.map((p) => [p.x, p.y, p.size, p.auto])).toEqual([[3000, -2999, 105, undefined]]);
    const floors = [lo, floor(2, upper[0])];
    const warnings: string[] = [];
    adoptOuterWallsAll(floors, (f) => (f === lo ? strays : undefined), warnings);
    expect(lo.walls.filter((w) => /outer/.test(w.id)).length).toBe(2);
    expect(lo.posts?.length).toBe(1);
    expect(warnings.some((w) => /上の階を受ける壁/.test(w))).toBe(true);
    expect(warnings.some((w) => /柱の印 1 か所/.test(w))).toBe(true);
    // 最上階（上に階が無い）は何もしない
    expect(floors[1].walls.some((w) => /outer/.test(w.id))).toBe(false);
  });

  it('地下の階（1 階の下に埋まる階）には、離れた壁・柱の印を立てない', () => {
    const b = floor(0, rect(0, 0, 5460, 6370));
    const upper = rect(0, -4550, 6370, 6370);
    const strays = [stray(6420, -4400, 6420, -3180), stray(3000, -3052, 3000, -2946)];
    const warnings: string[] = [];
    adoptOuterWallsAll([b, floor(1, upper)], (f) => (f === b ? strays : undefined), warnings);
    expect(b.walls.some((w) => /outer/.test(w.id))).toBe(false);
    expect(b.posts ?? []).toEqual([]);
    expect(warnings).toEqual([]);
  });
});
