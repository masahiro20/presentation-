// 内観のカットの選び方（どのカットにも主役がある）:
//  - 候補の立ち位置・向きを「画面に何が写るか」で採点する（窓の外・家具・階段・吹抜の割合、何も無い壁の割合、カメラのすぐ横の壁、目の高さをふさぐ物）
//  - 何も無い壁が大半・壁に張り付き・主役なしの候補は採らない。良い候補が無い部屋はカットを出さない
//  - 手前の低い家具（天板・ソファの背・食卓）は減点しない。目の高さ（0.9m 以上）をふさぐ物だけ減点する
//  - キャプションは写っている物に合わせる（窓が写らなければ光の話をしない。帖数はモデルの部屋の広さ）
//  - 真横からなめるように見る窓・目の高さをふさぐ階段の側板・すぐ手前の閉じたガラス戸ごしは、見せ場に数えない
//  - 個室は、主役の家具（ベッド・机）の全体が画面に入る向きだけ
// 以前は、何も無い壁と床だけのカット・ベッドの真上からのカット・戸の並ぶ裏の廊下のカットが、お客様に出るカット一覧に混じっていた
//
// 速さ（カットの一覧を作る手間）: 候補の 9 割は出せない向きなので、そこに光線を使わない。
// 時間は機械の混み具合でぶれるので、光線の本数・数えた構図の数の上限で固定する（下の「カットの一覧を作る手間」）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { frameStats, frameStatsUnless, rateFrame, frameSubjects, furnClass, withBoxes, shotCost, resetShotCost, sureFailLimits, thinWindowShare, isBlankWallKey, topCutShare, type FrameBox, type FrameGoal, type FrameScene, type FrameStats, type RayFn } from '../src/scene/shotFrame';
import { boxInFrame, interiorShots, furnitureOutsideRoom, heroScore, foregroundPenalty, bedroomSecondOk, closeUpPenalty, entryTallBonus, weakEntryTall, kitchenViewBonus, roomInView, sunForInterior, tableGlare, ensembleBonus, pickLivingPair, tatamiOf, SECOND_MID_MIN, type LivingCand, type ShotPickProbe } from '../src/scene/shots';
import { keyedRay, shotRayParts } from '../src/scene/shotRay';
import { buildBuilding } from '../src/scene/building';
import { buildRoofs } from '../src/scene/roof';
import { exteriorById } from '../src/styles/presets';
import { buildFurniture, type Footprint } from '../src/scene/furniture';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

// ---- 画面の内訳（frameStats）と採点（rateFrame） ----

/** 6m × 4m・天井高 2.4m の部屋の壁までの距離（床と天井は持たない光線 = 高さで見分ける側の道） */
const roomRay: RayFn = (o, d, far) => {
  let t = far;
  if (d.x > 1e-9) t = Math.min(t, (6 - o.x) / d.x);
  if (d.x < -1e-9) t = Math.min(t, (0 - o.x) / d.x);
  if (d.z > 1e-9) t = Math.min(t, (4 - o.z) / d.z);
  if (d.z < -1e-9) t = Math.min(t, (0 - o.z) / d.z);
  return Math.max(0, t);
};
/** 南の壁（z = 4）に幅 3m の掃き出し窓 */
const scene = (boxes: FrameScene['boxes'] = []): FrameScene => ({
  ray: roomRay,
  floorY: 0,
  ceilY: 2.4,
  boxes,
  wins: [{ ax: 1.5, az: 4, bx: 4.5, bz: 4, y0: 0, y1: 2.0 }],
  stairs: [],
  floorHoles: [],
  ceilHoles: [],
});
const eye = (x: number, z: number) => new THREE.Vector3(x, 1.2, z);
const S = new THREE.Vector3(0, 0, 1);
const N = new THREE.Vector3(0, 0, -1);
const stats = (sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3) => frameStats(sc, pos, dir, -0.03, 56, 16 / 9, 15, 9);

describe('画面の内訳を数える', () => {
  it('窓の方を見ると窓の外が写り、床と天井は壁に数えない', () => {
    const st = stats(scene(), eye(3, 0.8), S);
    expect(st.win).toBeGreaterThan(0.12);
    expect(st.floor).toBeGreaterThan(0.1);
    expect(st.ceil).toBeGreaterThan(0.1);
    expect(st.win + st.wall + st.floor + st.ceil).toBeCloseTo(1, 5);
    expect(frameSubjects(st)).toContain('窓の外');
  });

  it('窓の無い壁を 0.9m の近さから見る: 何も無い壁が大半で、出せないカットになる', () => {
    const st = stats(scene(), eye(3, 0.9), N);
    expect(st.win).toBe(0);
    expect(st.wall).toBeGreaterThan(0.55);
    expect(st.nearWall).toBeGreaterThan(0.2);
    const r = rateFrame(st, 'room');
    expect(r.ok).toBe(false);
    expect(frameSubjects(st)).toEqual([]);
  });

  it('材質の付いた光線（3D から作った光線）: 床・天井・寝具・壁を、当たった物の材質で分ける', () => {
    // 床と天井まで持つ光線。部屋の真ん中の床（z 1.5〜2.6）に寝具が載っている
    const keyed: RayFn = Object.assign((o: THREE.Vector3, d: THREE.Vector3, far: number) => keyed.hit!(o, d, far).dist, {
      hit: (o: THREE.Vector3, d: THREE.Vector3, far: number) => {
        let dist = roomRay(o, d, far);
        let key = 'b:int.wall';
        if (d.y < -1e-9) {
          const tb = (0.5 - o.y) / d.y;
          const z = o.z + d.z * tb;
          const x = o.x + d.x * tb;
          if (tb < dist && z > 1.5 && z < 2.6 && x > 2 && x < 4) {
            dist = tb;
            key = 'f:f.bedding';
          }
          const tf = (0 - o.y) / d.y;
          if (tf < dist) {
            dist = tf;
            key = 'b:int.floor';
          }
        }
        if (d.y > 1e-9) {
          const tc = (2.4 - o.y) / d.y;
          if (tc < dist) {
            dist = tc;
            key = 'b:int.ceiling';
          }
        }
        return { dist, key };
      },
    });
    const st = frameStats({ ...scene(), ray: keyed, wins: [] }, eye(3, 0.5), S, -0.03, 56, 16 / 9, 15, 9);
    expect(st.bed).toBeGreaterThan(0.03);
    expect(st.floor).toBeGreaterThan(0.05);
    expect(st.ceil).toBeGreaterThan(0.1);
    expect(st.wall).toBeLessThan(0.7);
    expect(st.bed + st.floor + st.ceil + st.wall).toBeCloseTo(1, 5);
  });

  it('窓のある壁に沿って立ち、窓を真横からなめるように見る: 窓の外ではなく壁に数える', () => {
    // 東の壁（x = 6）に幅 2m の窓。壁から 0.4m の所に立って、壁に沿って南を見る
    const sc: FrameScene = { ...scene(), wins: [{ ax: 6, az: 1.6, bx: 6, bz: 3.6, y0: 0.3, y1: 2.0 }] };
    const along = stats(sc, eye(5.6, 0.3), S);
    expect(along.graze).toBeGreaterThan(0.02);
    expect(along.win).toBeLessThan(0.02);
    // 同じ窓を、部屋の反対側から正面に見れば窓の外
    const facing = stats(sc, eye(1.5, 2.6), new THREE.Vector3(1, 0, 0));
    expect(facing.graze).toBe(0);
    expect(facing.win).toBeGreaterThan(0.05);
  });

  it('階段のすぐ横に立つ: 目の高さをふさぐ階段の側板は、壁に張り付いたのと同じに数える（足元の段は数えない）', () => {
    // 東の壁の位置に階段（幅 1m）。0.8m 手前に立って南を見ると、画面の左が階段の側面で埋まる
    const sc: FrameScene = { ...scene(), wins: [], stairs: [{ minX: 5.5, maxX: 6.5, minZ: -0.5, maxZ: 4.5 }] };
    const beside = stats(sc, eye(5.2, 0.6), S);
    expect(beside.stairs).toBeGreaterThan(0.1);
    expect(beside.nearWall).toBeGreaterThan(0.05);
    // 3m 離れて階段を正面に見れば、階段は見せ場のまま
    const away = stats(sc, eye(2.6, 2), new THREE.Vector3(1, 0, 0));
    expect(away.stairs).toBeGreaterThan(0.1);
    expect(away.nearWall).toBe(0);
  });

  it('すぐ手前の閉じたガラス戸ごしの絵は出さない。戸の向こうへ進めば出せる', () => {
    // 光線が通り抜ける戸 = ガラスの戸（板の戸なら光線が止まる）。z = 1.5 に幅 2m の戸
    const sofa = { minX: 2.0, maxX: 4.0, minZ: 2.6, maxZ: 3.4, y0: 0, y1: 0.7, cls: 'seat' as const };
    const sc: FrameScene = { ...scene([sofa]), leaves: [{ ax: 2, az: 1.5, bx: 4, bz: 1.5, y0: 0, y1: 2.0 }] };
    const through = stats(sc, eye(3, 0.5), S);
    expect(through.glass).toBeGreaterThan(0.3);
    expect(rateFrame(through, 'ldk').ok).toBe(false);
    expect(rateFrame(through, 'ldk').why).toBe('ガラス戸ごし');
    const past = stats(sc, eye(3, 1.7), S);
    expect(past.glass).toBe(0);
  });

  it('目の前に茂る葉（光線に当たらない薄い板の集まり）は、茂る範囲を箱にして足すと「目の高さをふさぐ物」になり、出せない', () => {
    // 床・天井・壁と、奥のソファ（z 2.6〜3.4）を持つ、材質の付いた光線
    const keyed: RayFn = Object.assign((o: THREE.Vector3, d: THREE.Vector3, far: number) => keyed.hit!(o, d, far).dist, {
      hit: (o: THREE.Vector3, d: THREE.Vector3, far: number) => {
        let dist = roomRay(o, d, far);
        let key = 'b:int.wall';
        // 南の壁の掃き出し窓（幅 3m・高さ 2m）はガラス = 光線が外へ抜ける
        const wx = o.x + d.x * dist;
        const wy = o.y + d.y * dist;
        if (Math.abs(o.z + d.z * dist - 4) < 1e-6 && wx > 1.5 && wx < 4.5 && wy < 2.0) {
          dist = far;
          key = '';
        }
        if (d.y < -1e-9) {
          const ts = (0.7 - o.y) / d.y;
          const x = o.x + d.x * ts;
          const z = o.z + d.z * ts;
          if (ts < dist && x > 2 && x < 4 && z > 2.6 && z < 3.4) {
            dist = ts;
            key = 'f:f.fabric';
          }
          const tf = (0 - o.y) / d.y;
          if (tf < dist) {
            dist = tf;
            key = 'b:int.floor';
          }
        }
        if (d.y > 1e-9) {
          const tc = (2.4 - o.y) / d.y;
          if (tc < dist) {
            dist = tc;
            key = 'b:int.ceiling';
          }
        }
        return { dist, key };
      },
    });
    const open = frameStats({ ...scene(), ray: keyed }, eye(3, 0.5), S, -0.03, 56, 16 / 9, 15, 9);
    expect(open.block).toBe(0);
    expect(rateFrame(open, 'room').why).toBe('');
    expect(rateFrame(open, 'room').ok).toBe(true);
    // カメラの 0.6m 先に、床から 0.6〜2.0m の高さで葉が茂る
    const leaves = [{ minX: 2.2, maxX: 3.8, minZ: 1.1, maxZ: 1.7, y0: 0.6, y1: 2.0, cls: 'green' as const }];
    const behind = frameStats({ ...scene(), ray: withBoxes(keyed, leaves, 'f:l.leafSpray') }, eye(3, 0.5), S, -0.03, 56, 16 / 9, 15, 9);
    expect(behind.green).toBeGreaterThan(0.2);
    expect(behind.block).toBeGreaterThan(0.07);
    expect(rateFrame(behind, 'room').why).toBe('目の高さをふさぐ物');
    // 外構の木（中庭の木）の枝葉: 部屋の外・1.6m より先に見えていれば、窓の外の緑。部屋の中まで出ている枝・すぐ前の枝は、ふさぐ物のまま
    const room = [new THREE.Vector2(0, 0), new THREE.Vector2(6, 0), new THREE.Vector2(6, 2.5), new THREE.Vector2(0, 2.5)];
    const court = [{ minX: 2.2, maxX: 3.8, minZ: 3.0, maxZ: 3.8, y0: 0.4, y1: 2.4, cls: 'green' as const }];
    const far = frameStats({ ...scene(), wins: [], room, ray: withBoxes(keyed, court, 'o:l.leaf') }, eye(3, 0.5), S, -0.03, 56, 16 / 9, 15, 9);
    expect(far.win).toBeGreaterThan(0.05);
    expect(far.block).toBe(0);
    const inRoom = frameStats({ ...scene(), wins: [], room, ray: withBoxes(keyed, leaves, 'o:l.leaf') }, eye(3, 0.5), S, -0.03, 56, 16 / 9, 15, 9);
    expect(inRoom.win).toBe(0);
    expect(inRoom.block).toBeGreaterThan(0.07);
  });

  it('材質キーから家具の種類を決める', () => {
    expect(furnClass('f.bedding')).toBe('bed');
    expect(furnClass('f.fabric')).toBe('seat');
    expect(furnClass('f.counter')).toBe('fit');
    expect(furnClass('f.wood')).toBe('wood');
    expect(furnClass('f.screen')).toBe('tv');
  });
});

describe('構図の採点', () => {
  // 窓の手前にソファ（高さ 0.7m）
  const sofa = { minX: 2.0, maxX: 4.0, minZ: 2.6, maxZ: 3.4, y0: 0, y1: 0.7, cls: 'seat' as const };

  it('窓とソファが写る LDK のカットは出せる。主役はソファと窓の外', () => {
    const st = stats(scene([sofa]), eye(3, 0.6), S);
    const r = rateFrame(st, 'ldk');
    expect(r.ok, r.why).toBe(true);
    expect(st.seat).toBeGreaterThan(0.03);
    expect(frameSubjects(st)).toEqual(expect.arrayContaining(['窓の外', 'ソファ・椅子']));
  });

  it('手前の低い家具（食卓の天板）は減点の対象にしない。同じ場所の背の高い棚（目の高さをふさぐ）は出せない', () => {
    const pos = eye(3, 0.5);
    const table = { minX: 2.2, maxX: 3.8, minZ: 1.3, maxZ: 2.2, y0: 0, y1: 0.72, cls: 'wood' as const };
    const shelf = { ...table, y1: 1.9 };
    const low = stats(scene([table, sofa]), pos, S);
    const high = stats(scene([shelf, sofa]), pos, S);
    expect(low.block).toBe(0);
    expect(low.fore).toBeGreaterThan(0.03);
    expect(rateFrame(low, 'ldk').ok).toBe(true);
    expect(high.block).toBeGreaterThan(0.07);
    expect(rateFrame(high, 'ldk').ok).toBe(false);
    expect(rateFrame(high, 'ldk').why).toBe('目の高さをふさぐ物');
  });

  it('同じ家具でも、すぐ手前で画面の下の縁に切れるより、少し離れて全体が見える方が点が高い（寝室）', () => {
    const bed = { minX: 2.0, maxX: 4.0, minZ: 2.4, maxZ: 3.8, y0: 0, y1: 0.5, cls: 'bed' as const };
    const far = stats(scene([bed]), eye(3, 0.5), S);
    const near = stats(scene([bed]), eye(3, 2.0), S);
    expect(near.cut).toBeGreaterThan(far.cut);
    expect(rateFrame(far, 'bedroom').score).toBeGreaterThan(rateFrame(near, 'bedroom').score);
  });

  it('家具の全体が画面に入っている割合: 少し離れて見ると全部、真上・すぐ手前から見ると半分以下', () => {
    const bed = { minX: 2.0, maxX: 4.0, minZ: 2.4, maxZ: 3.8, y0: 0, y1: 0.5, cls: 'bed' as const };
    const tilt = -0.03;
    expect(boxInFrame(bed, 0, eye(3, 0.4), S, tilt, 66, 16 / 9)).toBe(1);
    // ベッドの足元から 0.3m: 手前の隅は画面の下・左右の外
    expect(boxInFrame(bed, 0, eye(3, 2.1), S, tilt, 66, 16 / 9)).toBeLessThanOrEqual(0.5);
    // 背を向ければ 0
    expect(boxInFrame(bed, 0, eye(3, 2.0), N, tilt, 66, 16 / 9)).toBe(0);
  });

  it('寝室でベッドが写らない向き・書斎で机が写らない向きは出さない', () => {
    const st = stats(scene(), eye(3, 0.8), S);
    expect(rateFrame(st, 'bedroom').ok).toBe(false);
    expect(rateFrame(st, 'study').ok).toBe(false);
    // 家具の決まらない部屋（窓だけ）は、窓が主役なら出せる
    expect(rateFrame(st, 'room').ok).toBe(true);
  });
});

// ---- カットの選び方（interiorShots） ----

const P = (x: number, y: number): Vec2 => ({ x, y });
const wall = (id: string, a: Vec2, b: Vec2, exterior = true): Wall => ({ id, a, b, thickness: exterior ? 150 : 120, exterior, ...(exterior ? { outsideSign: 1 as const } : {}) });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, extra: Partial<Room> = {}): Room => ({
  id,
  name,
  type,
  polygon: rect(x0, y0, x1, y1),
  labelPos: P((x0 + x1) / 2, (y0 + y1) / 2),
  area: ((x1 - x0) * (y1 - y0)) / 1e6,
  ...extra,
});

/**
 * 10m × 6m の平屋。
 *  西 6m が LDK（南の壁に幅 3m の掃き出し窓）、東の北側 4m × 3.5m が寝室（東の壁に腰窓）、
 *  東の南側 4m × 2.5m が窓も家具も無い納戸（LDK から戸で入る）
 */
function house(o: { bedroomWindow?: boolean; ldkWindow?: boolean } = {}): BuildingModel {
  const O = rect(0, 0, 10000, 6000);
  const openings: Opening[] = [
    ...(o.ldkWindow === false ? [] : [{ id: 'w1', wallId: 's', kind: 'window' as const, t0: 5500, t1: 8500, sill: 0, height: 2000 }]),
    ...(o.bedroomWindow === false ? [] : [{ id: 'w2', wallId: 'e', kind: 'window' as const, t0: 1000, t1: 2600, sill: 900, height: 1100 }]),
    { id: 'd1', wallId: 'm', kind: 'door', t0: 1200, t1: 2000, sill: 0, height: 2000 },
    { id: 'd2', wallId: 'm', kind: 'door', t0: 4200, t1: 5000, sill: 0, height: 2000 },
  ];
  const f1: Floor = {
    level: 1,
    elevation: 500,
    height: 2900,
    ceilingHeight: 2400,
    outline: [O],
    rooms: [
      room('ldk', 'LDK', 'ldk', 0, 0, 6000, 6000),
      // 図面の帖数（4.5 帖）は、モデルの部屋の広さ（14㎡ = 8.6 帖）と合わない: 2 室が 1 室に読めた、という想定
      room('bed', '寝室', 'bedroom', 6000, 0, 10000, 3500, { labeledTatami: 4.5 }),
      room('nando', '納戸', 'other', 6000, 3500, 10000, 6000),
    ],
    stairs: [],
    openings,
    walls: [wall('n', O[0], O[1]), wall('e', O[1], O[2]), wall('s', O[2], O[3]), wall('w', O[3], O[0]), wall('m', P(6000, 0), P(6000, 6000), false), wall('k', P(6000, 3500), P(10000, 3500), false)],
  };
  return { name: 't', floors: [f1], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } };
}

/** 立っている部屋の箱の壁までの距離 */
const houseRay: RayFn = (o, d, far) => {
  const b = o.x < 6 ? { x0: 0, x1: 6, z0: 0, z1: 6 } : o.z < 3.5 ? { x0: 6, x1: 10, z0: 0, z1: 3.5 } : { x0: 6, x1: 10, z0: 3.5, z1: 6 };
  let t = far;
  if (d.x > 1e-9) t = Math.min(t, (b.x1 - o.x) / d.x);
  if (d.x < -1e-9) t = Math.min(t, (b.x0 - o.x) / d.x);
  if (d.z > 1e-9) t = Math.min(t, (b.z1 - o.z) / d.z);
  if (d.z < -1e-9) t = Math.min(t, (b.z0 - o.z) / d.z);
  return Math.max(0, t);
};

/** LDK: 北寄りに対面キッチンの天板、真ん中に食卓、南の窓の前にソファ。寝室: 北の壁にベッド */
const furniture = (): Map<string, Footprint[]> =>
  new Map<string, Footprint[]>([
    [
      'ldk',
      [
        { minX: 1.4, maxX: 3.9, minZ: 1.3, maxZ: 2.2, maxY: 0.87, baseY: 0.5, key: 'f.counter' },
        { minX: 1.8, maxX: 3.6, minZ: 3.1, maxZ: 4.0, maxY: 0.72, baseY: 0.5, key: 'f.wood' },
        { minX: 1.6, maxX: 3.7, minZ: 4.9, maxZ: 5.7, maxY: 0.68, baseY: 0.5, key: 'f.fabric' },
      ],
    ],
    ['bed', [{ minX: 7.2, maxX: 8.8, minZ: 0.2, maxZ: 2.2, maxY: 0.5, baseY: 0.5, key: 'f.bedding' }]],
  ]);

const shotsOf = (m: BuildingModel, occ = furniture()) => {
  const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
  return interiorShots(m, meta, occ, 16 / 9, houseRay);
};
const dirOf = (s: { view: { pos: THREE.Vector3; target: THREE.Vector3 } }) => s.view.target.clone().sub(s.view.pos).setY(0).normalize();

describe('内観のカットの選び方', () => {
  const shots = shotsOf(house());

  it('どのカットにも主役があり、何も無い壁が大半・壁に張り付きのカットは無い', () => {
    expect(shots.length).toBeGreaterThanOrEqual(3);
    for (const s of shots) {
      expect(s.frame, s.id).toBeDefined();
      expect(s.subjects!.length, s.id).toBeGreaterThan(0);
      expect(s.frame!.wall, s.id).toBeLessThanOrEqual(0.68);
      expect(s.frame!.nearWall, s.id).toBeLessThanOrEqual(0.2);
      expect(s.frame!.block, s.id).toBeLessThanOrEqual(0.1);
    }
  });

  it('窓も家具も無い納戸のカットは出さない', () => {
    expect(shots.some((s) => s.roomId === 'nando')).toBe(false);
  });

  it('LDK は向きの違う 2 枚（60° 以上）と、キッチンから（天板越し）', () => {
    const a = shots.find((s) => s.id === 'int-ldk');
    const b = shots.find((s) => s.id === 'int-ldk-b');
    const k = shots.find((s) => s.id === 'int-kitchen-ldk');
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(k).toBeDefined();
    const ang = (THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, dirOf(a!).dot(dirOf(b!)))))));
    expect(ang).toBeGreaterThanOrEqual(60);
    // キッチンからのカットとも、ほぼ同じ絵にならない
    for (const s of [a!, b!]) expect(THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, dirOf(s).dot(dirOf(k!)))))), s.id).toBeGreaterThanOrEqual(50);
    // LDK のカメラは低め（床から 1.1〜1.3m）
    expect(a!.view.pos.y - 0.5).toBeGreaterThanOrEqual(1.1);
    expect(a!.view.pos.y - 0.5).toBeLessThanOrEqual(1.3);
    // 家具の上・際には立たない
    for (const s of [a!, b!]) {
      for (const o of furniture().get('ldk')!) {
        const inside = s.view.pos.x > o.minX - 0.25 && s.view.pos.x < o.maxX + 0.25 && s.view.pos.z > o.minZ - 0.25 && s.view.pos.z < o.maxZ + 0.25;
        expect(inside, `${s.id} ${o.key}`).toBe(false);
      }
    }
  });

  it('寝室: ベッドの上には立たず、ベッドが写る。帖数は図面の帖数が合わなければモデルの広さで言う', () => {
    const s = shots.find((x) => x.id === 'int-bed');
    expect(s).toBeDefined();
    const { pos } = s!.view;
    expect(pos.x > 7.2 - 0.25 && pos.x < 8.8 + 0.25 && pos.z > 0.2 - 0.25 && pos.z < 2.2 + 0.25).toBe(false);
    expect(s!.frame!.bed).toBeGreaterThanOrEqual(0.04);
    // ベッドの全体が画面に入っている
    const bed = { minX: 7.2, maxX: 8.8, minZ: 0.2, maxZ: 2.2, y0: 0.5, y1: 1.0, cls: 'bed' as const };
    const tilt = (s!.view.target.y - pos.y) / Math.hypot(s!.view.target.x - pos.x, s!.view.target.z - pos.z);
    expect(boxInFrame(bed, 0.5, pos, dirOf(s!), tilt, s!.view.fov!, 16 / 9)).toBeGreaterThanOrEqual(0.75);
    expect(s!.caption).toContain('8.6帖');
    expect(s!.caption).not.toContain('4.5帖');
  });

  it('窓の写らないカットのキャプションには、光・窓の話を書かない', () => {
    // 窓の無い LDK: カットは出る（家具が主役）が、光・窓の話はしない
    const dark = shotsOf(house({ ldkWindow: false })).filter((x) => /^int-ldk/.test(x.id));
    expect(dark.length).toBeGreaterThanOrEqual(1);
    for (const s of dark) {
      expect(s.frame!.win, s.id).toBe(0);
      expect(s.title + s.caption, s.id).not.toMatch(/光|窓/);
    }
    // 窓の写るカットには書いてよい
    const l = shots.find((x) => x.id === 'int-ldk' || x.id === 'int-ldk-b');
    const withWin = shots.filter((x) => x.frame!.win >= 0.12 && /^int-ldk/.test(x.id));
    for (const w of withWin) expect(w.caption).toMatch(/光|窓/);
    expect(l).toBeDefined();
  });

  it('家具を置かない設定でも、窓のある LDK のカットは出る（窓が主役）', () => {
    const list = shotsOf(house(), new Map());
    expect(list.some((s) => s.id === 'int-ldk')).toBe(true);
    expect(list.some((s) => s.roomId === 'nando')).toBe(false);
  });
});

// ---- カットの一覧を作る手間（速さ） ----

describe('カットの一覧を作る手間（光線の本数・数えた構図の数）', () => {
  /** 決まった順に出る乱数（毎回同じ場面で確かめる） */
  const rng = (seed: number) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

  it('合成の家: 光線の本数・数えた構図の数が上限を超えない（出せない向きに光線を使わない）', () => {
    const m = house();
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    let rays = 0;
    const counted: RayFn = (o, d, far) => {
      rays++;
      return houseRay(o, d, far);
    };
    resetShotCost();
    const list = interiorShots(m, meta, furniture(), 16 / 9, counted);
    expect(list.map((s) => s.id)).toEqual(['int-ldk', 'int-ldk-b', 'int-kitchen-ldk', 'int-bed']);
    // 上限は、いまの本数（光線 39,547 本・構図 706・候補 2,496・呼び出し 39,972 回）に 15% ほどの余裕を足したもの。
    // 足切りを入れる前は、同じ家で光線の関数を 132,944 回呼んでいた（候補を全部、粗い格子で数え切っていた）
    // 部屋 3 つ（LDK・寝室・納戸）を 1 度ずつ採点する
    expect(shotCost.rooms).toBe(3);
    // 立ち位置 × 向きの候補は、部屋の広さと刻みで決まる（増やすときは、この上限と一緒に見直す）
    expect(shotCost.cands).toBeLessThanOrEqual(2600);
    // 候補の半分以上は、光線を飛ばす前（家具の箱の位置）か、目の高さの一周の光線だけで落とす
    expect(shotCost.screened).toBeGreaterThanOrEqual(shotCost.cands * 0.5);
    // 画面の内訳を数える構図の数と、その光線の本数
    expect(shotCost.frames).toBeLessThanOrEqual(810);
    expect(shotCost.rays).toBeLessThanOrEqual(45500);
    // 実際に光線の関数を呼んだ回数（キッチンからのカット・家具の見切れの確かめを含む、全部）
    expect(rays).toBeLessThanOrEqual(46000);
  });

  it('途中で見切るのは「出せない」と決まった構図だけ。見切らなかった構図の内訳は、全部数えたときと同じ', () => {
    const rnd = rng(20240607);
    // 低いソファ（手前の家具）と、背の高い棚（目の高さをふさぐ物）のある部屋
    const sc = scene([
      { minX: 1.6, maxX: 3.7, minZ: 2.6, maxZ: 3.4, y0: 0, y1: 0.68, cls: 'seat' },
      { minX: 0.1, maxX: 0.5, minZ: 0.4, maxZ: 2.2, y0: 0, y1: 2.0, cls: 'wood' },
    ]);
    const goals: FrameGoal[] = ['ldk', 'bedroom', 'study', 'entry', 'room'];
    let gave = 0;
    let kept = 0;
    let saved = 0;
    for (let i = 0; i < 800; i++) {
      const pos = new THREE.Vector3(0.15 + rnd() * 5.7, 1.1 + rnd() * 0.3, 0.15 + rnd() * 3.7);
      const a = rnd() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const goal = goals[i % goals.length];
      const [nx, ny] = i % 2 ? [15, 9] : [9, 5];
      const full = frameStats(sc, pos, dir, -0.03, 56, 16 / 9, nx, ny);
      // 列を飛ばす順を変えても（見通しの短い列から先に数える）、結果は同じ
      const nearAt = i % 3 === 0 ? (sx: number) => Math.sin(sx * 7 + i) : undefined;
      resetShotCost();
      const st = frameStatsUnless(goal, sc, pos, dir, -0.03, 56, 16 / 9, nx, ny, nearAt);
      if (st) {
        kept++;
        expect(st).toEqual(full);
      } else {
        gave++;
        saved += nx * ny - shotCost.rays;
        expect(rateFrame(full, goal).ok, `${goal} ${pos.x.toFixed(2)},${pos.z.toFixed(2)} ${Math.round((a * 180) / Math.PI)}°`).toBe(false);
      }
    }
    // どちらの道も十分に通っている。見切った構図では、光線を 3 割以上飛ばさずに済んでいる
    expect(gave).toBeGreaterThan(100);
    expect(kept).toBeGreaterThan(100);
    expect(saved / gave).toBeGreaterThan(0.3 * 90);
  });

  it('壁に張り付いた構図は、数本で見切る', () => {
    resetShotCost();
    // 北の壁（z = 0）から 0.25m の所で、壁の方を向く
    expect(frameStatsUnless('ldk', scene(), eye(3, 0.25), N, -0.03, 56, 16 / 9, 15, 9)).toBeNull();
    expect(shotCost.gaveUp).toBe(1);
    expect(shotCost.rays).toBeLessThan(135 / 2);
  });

  it('箱の障害物を足した光線: 立ち位置ごとに近い順に並べて調べても、全部の箱を調べたときと同じ距離・同じ物に当たる', () => {
    const rnd = rng(7);
    const boxes: FrameBox[] = [];
    for (let i = 0; i < 40; i++) {
      const x = rnd() * 12 - 3;
      const z = rnd() * 10 - 3;
      const y = rnd() * 1.5;
      boxes.push({ minX: x, maxX: x + 0.2 + rnd() * 1.5, minZ: z, maxZ: z + 0.2 + rnd() * 1.5, y0: y, y1: y + 0.2 + rnd() * 1.5, cls: 'green' });
    }
    const base: RayFn = (o, d, far) => roomRay(o, d, far);
    base.hit = (o, d, far) => ({ dist: roomRay(o, d, far), key: 'b:int.wall' });
    const fn = withBoxes(base, boxes, 'f:l.leafSpray');
    /** 全部の箱を順に調べる、素直な作り */
    const slab = (o: THREE.Vector3, d: THREE.Vector3, b: FrameBox) => {
      let t0 = 0;
      let t1 = Infinity;
      for (const [p, v, lo, hi] of [[o.x, d.x, b.minX, b.maxX], [o.y, d.y, b.y0, b.y1], [o.z, d.z, b.minZ, b.maxZ]]) {
        if (Math.abs(v) < 1e-9) {
          if (p < lo || p > hi) return Infinity;
          continue;
        }
        t0 = Math.max(t0, Math.min((lo - p) / v, (hi - p) / v));
        t1 = Math.min(t1, Math.max((lo - p) / v, (hi - p) / v));
      }
      return t0 <= t1 ? t0 : Infinity;
    };
    for (let i = 0; i < 400; i++) {
      // 同じ立ち位置から 4 本ずつ（並べ直しは立ち位置が変わったときだけ）
      const o = new THREE.Vector3(0.1 + rnd() * 5.8, 0.3 + rnd() * 1.6, 0.1 + rnd() * 3.8);
      for (let k = 0; k < 4; k++) {
        const d = new THREE.Vector3(rnd() * 2 - 1, rnd() * 0.8 - 0.4, rnd() * 2 - 1).normalize();
        const wall = roomRay(o, d, 40);
        const box = Math.min(...boxes.map((b) => slab(o, d, b)));
        expect(fn(o, d, 40)).toBe(Math.min(wall, box));
        expect(fn.hit!(o, d, 40)).toEqual(box < wall ? { dist: box, key: 'f:l.leafSpray' } : { dist: wall, key: 'b:int.wall' });
      }
    }
  });
});

// ---- 決まりを 1 つずつ（合成の内訳 1 つ = 決まり 1 つ。ほかの数字は「出せる絵」のまま、1 か所だけ動かして、落ちる理由を確かめる） ----

const ZERO: FrameStats = { win: 0, wall: 0, graze: 0, nearWall: 0, sideWall: 0, floor: 0, ceil: 0, furn: 0, fit: 0, seat: 0, bed: 0, wood: 0, tv: 0, green: 0, stairs: 0, stairsNear: 0, open: 0, door: 0, beyond: 0, glass: 0, accent: 0, fore: 0, furnDist: 0, furnW: 0, cut: 0, foreAll: 0, block: 0, sanitary: 0, mid: 0, crop: 0, depth: 0, left: 0, right: 0 };
/** 出せる絵: 窓の外 15%・ソファと食卓・壁 3 割・奥行き 4m */
const good = (o: Partial<FrameStats> = {}): FrameStats => ({ ...ZERO, win: 0.15, wall: 0.3, floor: 0.2, ceil: 0.15, furn: 0.2, furnW: 0.2, seat: 0.1, wood: 0.1, furnDist: 2.5, mid: 0.5, crop: 0.05, depth: 4, left: 3, right: 3, ...o });
/** 寝室の出せる絵: ベッド・窓 */
const goodBed = (o: Partial<FrameStats> = {}): FrameStats => good({ seat: 0, wood: 0.02, bed: 0.18, ...o });
/** 玄関〜ホール・吹抜のホールの出せる絵: 階段と吹抜・窓 */
const goodHall = (o: Partial<FrameStats> = {}): FrameStats => ({ ...ZERO, win: 0.08, wall: 0.4, floor: 0.2, ceil: 0.1, stairs: 0.1, open: 0.12, mid: 0.4, depth: 4, left: 3, right: 3, ...o });

describe('出せない絵の決まりを 1 つずつ（rateFrame の理由）', () => {
  const why = (st: FrameStats, goal: FrameGoal) => rateFrame(st, goal).why;

  it('もとの絵は、どの部屋の決まりでも出せる', () => {
    expect(why(good(), 'ldk')).toBe('');
    expect(why(good(), 'room')).toBe('');
    expect(why(good(), 'study')).toBe('');
    expect(why(goodBed(), 'bedroom')).toBe('');
    expect(why(goodHall(), 'entry')).toBe('');
    expect(why(goodHall(), 'atrium')).toBe('');
  });

  it('主役なし: 窓の外・家具・階段・吹抜を合わせて画面の 1 割に満たない', () => {
    expect(why(good({ win: 0.04, furn: 0.05, furnW: 0.05, seat: 0.05, wood: 0 }), 'room')).toBe('主役なし');
    // 1 割あれば出せる
    expect(why(good({ win: 0.05, furn: 0.06, furnW: 0.06, seat: 0.06, wood: 0 }), 'room')).toBe('');
    // 玄関戸だけ・アクセントの壁だけでは主役にならない
    expect(why({ ...ZERO, wall: 0.3, door: 0.2, accent: 0.2, depth: 4 }, 'room')).toBe('主役なし');
  });

  it('何も無い壁が大半: 壁が 55% を超える。主役がしっかり写っていれば 68% まで', () => {
    // 主役が 15%（窓の外だけ）なら 55% まで
    const thin = { furn: 0, furnW: 0, seat: 0, wood: 0 };
    expect(why(good({ ...thin, wall: 0.56 }), 'room')).toBe('何も無い壁が大半');
    expect(why(good({ ...thin, wall: 0.55 }), 'room')).toBe('');
    // 主役が 35% あれば 68% まで
    expect(why(good({ wall: 0.66 }), 'room')).toBe('');
    expect(why(good({ wall: 0.69 }), 'room')).toBe('何も無い壁が大半');
  });

  it('壁に張り付き: カメラのすぐ横・すぐ前の壁が画面の 2 割を超える', () => {
    expect(why(good({ nearWall: 0.21 }), 'ldk')).toBe('壁に張り付き');
    expect(why(good({ nearWall: 0.2 }), 'ldk')).toBe('');
  });

  it('画面の片側が壁・目の高さをふさぐ物・窓の外だけ・手前の家具が画面を埋める・見通しが無い・ガラス戸ごし', () => {
    // 片側の 1/3 の半分より多くが近い壁で、何も無い壁が全体の 4 割を超える（壁のへりで片側が埋まり、主役が細いすき間に押し込まれる）
    expect(why(good({ sideWall: 0.51, wall: 0.41 }), 'ldk')).toBe('画面の片側が壁');
    expect(why(good({ sideWall: 0.9, wall: 0.45 }), 'ldk')).toBe('画面の片側が壁');
    expect(why(good({ sideWall: 0.5, wall: 0.45 }), 'ldk')).toBe('');
    expect(why(good({ sideWall: 0.9, wall: 0.4 }), 'ldk')).toBe('');
    expect(why(good({ block: 0.08 }), 'ldk')).toBe('目の高さをふさぐ物');
    expect(why(good({ block: 0.07 }), 'ldk')).toBe('');
    expect(why(good({ win: 0.59, wall: 0.1 }), 'ldk')).toBe('窓の外だけ');
    expect(why(good({ win: 0.58, wall: 0.1 }), 'ldk')).toBe('');
    expect(why(good({ foreAll: 0.37 }), 'ldk')).toBe('手前の家具が画面を埋める');
    expect(why(good({ foreAll: 0.36 }), 'ldk')).toBe('');
    expect(why(good({ depth: 1.6 }), 'ldk')).toBe('見通しが無い');
    expect(why(good({ glass: 0.31 }), 'ldk')).toBe('ガラス戸ごし');
    expect(why(good({ glass: 0.3 }), 'ldk')).toBe('');
  });

  it('階段が近すぎる: すぐ目の前（2.4m 以内）の階段が、玄関〜ホールで画面の 1 割・ほかの部屋で 2 割を超える絵は出さない。離れた階段は見せ場', () => {
    expect(why(goodHall({ stairs: 0.2, stairsNear: 0.11 }), 'entry')).toBe('階段が近すぎる');
    expect(why(goodHall({ stairs: 0.2, stairsNear: 0.1 }), 'entry')).toBe('');
    expect(why(goodHall({ stairs: 0.2, stairsNear: 0 }), 'entry')).toBe('');
    expect(why(good({ stairs: 0.25, stairsNear: 0.21 }), 'ldk')).toBe('階段が近すぎる');
    expect(why(good({ stairs: 0.25, stairsNear: 0.2 }), 'ldk')).toBe('');
    // 同じだけ写っていても、近い分が少ないほど点が高い
    expect(rateFrame(goodHall({ stairs: 0.2, stairsNear: 0 }), 'entry').score).toBeGreaterThan(rateFrame(goodHall({ stairs: 0.2, stairsNear: 0.09 }), 'entry').score);
  });

  it('個室は、画面の真ん中に主役がある絵の方が点が高い', () => {
    for (const goal of ['bedroom', 'study', 'room'] as FrameGoal[]) {
      const base = goal === 'bedroom' ? goodBed : good;
      expect(rateFrame(base({ mid: 0.4 }), goal).score, goal).toBeGreaterThan(rateFrame(base({ mid: 0.04 }), goal).score);
    }
  });

  it('便器・浴槽が写る: 光線 1 本でも当たれば、どの部屋のカットにも出さない', () => {
    for (const goal of ['ldk', 'bedroom', 'study', 'entry', 'atrium', 'room'] as FrameGoal[]) {
      const base = goal === 'bedroom' ? goodBed() : goal === 'entry' || goal === 'atrium' ? goodHall() : good();
      expect(why({ ...base, sanitary: 1 / 135 }, goal), goal).toBe('便器・浴槽が写る');
    }
  });

  it('部屋ごとに無いと困る物: 寝室のベッド・書斎の机・LDK の家具', () => {
    expect(why(goodBed({ bed: 0.03, furn: 0.05, furnW: 0.05 }), 'bedroom')).toBe('ベッドが写らない');
    expect(why(good({ wood: 0.02 }), 'study')).toBe('机が写らない');
    expect(why(good({ furn: 0.02, furnW: 0.02, seat: 0.02, wood: 0 }), 'ldk')).toBe('家具が写らない');
  });

  it('寝室: 掛け布団が画面の下を埋める絵（下の縁で横幅の 6 割超が切れる・下の縁から続く家具が 2 割超）は出さない', () => {
    expect(why(goodBed({ cut: 0.67 }), 'bedroom')).toBe('ベッドが下の縁で切れる');
    expect(why(goodBed({ cut: 0.6 }), 'bedroom')).toBe('');
    expect(why(goodBed({ crop: 0.21 }), 'bedroom')).toBe('ベッドが下の縁で切れる');
    expect(why(goodBed({ crop: 0.2 }), 'bedroom')).toBe('');
    // LDK は、手前に低い家具が入るのが御社の構図なので、同じ数字でも出せる
    expect(why(good({ cut: 0.87, crop: 0.21 }), 'ldk')).toBe('');
    // 下の縁から続く家具が少ないほど点が高い
    expect(rateFrame(goodBed({ crop: 0.08 }), 'bedroom').score).toBeGreaterThan(rateFrame(goodBed({ crop: 0.18 }), 'bedroom').score);
  });

  it('寝室: 窓が写らず、壁が半分を超える絵は出さない（窓が写っていれば出せる）', () => {
    expect(why(goodBed({ win: 0.01, wall: 0.51 }), 'bedroom')).toBe('窓が無く壁が大半');
    expect(why(goodBed({ win: 0.01, wall: 0.5 }), 'bedroom')).toBe('');
    expect(why(goodBed({ win: 0.02, wall: 0.51 }), 'bedroom')).toBe('');
    // ほかの個室には、この決まりは掛けない
    expect(why(good({ win: 0.01, wall: 0.51 }), 'room')).toBe('');
  });

  it('玄関〜ホール: 見せる物が無い・壁が 45% 超・すぐ横の壁が 12% 超・見通し 2.2m 未満', () => {
    expect(why(goodHall({ stairs: 0.02, open: 0.02, win: 0.07 }), 'entry')).toBe('見せる物が無い');
    // 窓だけでも、奥行きのある見通しがあれば出せる
    expect(why(goodHall({ stairs: 0, open: 0, win: 0.12 }), 'entry')).toBe('');
    expect(why(goodHall({ wall: 0.46 }), 'entry')).toBe('何も無い壁が大半');
    expect(why(goodHall({ wall: 0.45 }), 'entry')).toBe('');
    expect(why(goodHall({ nearWall: 0.13 }), 'entry')).toBe('壁に張り付き');
    expect(why(goodHall({ nearWall: 0.12 }), 'entry')).toBe('');
    expect(why(goodHall({ depth: 2.1 }), 'entry')).toBe('見通しが無い');
  });

  it('吹抜を見下ろすホール: 吹抜が画面の 1 割に満たない・壁が 55% 超・すぐ横の壁が 12% 超の絵は出さない', () => {
    expect(why(goodHall({ open: 0.09 }), 'atrium')).toBe('吹抜が写らない');
    expect(why(goodHall({ open: 0.1 }), 'atrium')).toBe('');
    expect(why(goodHall({ wall: 0.56 }), 'atrium')).toBe('何も無い壁が大半');
    expect(why(goodHall({ wall: 0.55 }), 'atrium')).toBe('');
    expect(why(goodHall({ nearWall: 0.13 }), 'atrium')).toBe('壁に張り付き');
    // 吹抜が大きく写るほど点が高い
    expect(rateFrame(goodHall({ open: 0.25 }), 'atrium').score).toBeGreaterThan(rateFrame(goodHall({ open: 0.12 }), 'atrium').score);
  });

  it('途中で見切る上限（sureFailLimits）を少しでも超えた絵は、必ず rateFrame でも落ちる', () => {
    for (const goal of ['ldk', 'bedroom', 'study', 'entry', 'atrium', 'room'] as FrameGoal[]) {
      const base = goal === 'bedroom' ? goodBed() : goal === 'entry' || goal === 'atrium' ? goodHall() : good();
      const lim = sureFailLimits(goal);
      for (const k of ['sanitary', 'nearWall', 'block', 'win', 'foreAll', 'glass', 'wall'] as const) {
        const over = { ...base, [k]: lim[k] + 0.005 };
        expect(rateFrame(over, goal).ok, `${goal} ${k}`).toBe(false);
      }
    }
  });

  it('主役の言葉は部屋に合わせる: 寝室の布はベッド、寝室・個室の白い造作は収納、木の物は机・棚', () => {
    const st = good({ fit: 0.06, seat: 0.1, wood: 0.05, bed: 0.02, green: 0.01 });
    expect(frameSubjects(st, 'living')).toEqual(['窓の外', 'ソファ・椅子', 'キッチン・造作', '食卓・机・棚']);
    expect(frameSubjects(st, 'bedroom')).toEqual(['窓の外', 'ベッド', '造作・収納', '机・棚']);
    expect(frameSubjects(st, 'other')).toEqual(['窓の外', 'ソファ・椅子', '造作・収納', '机・棚']);
  });
});

describe('合成の部屋で、出せない 3 つの絵（主役なし・何も無い壁が大半・壁に張り付き）を数える', () => {
  // 窓の無い部屋（6m × 4m）。奥の壁の前に低い棚（幅 1.6m）
  const blank = (boxes: FrameScene['boxes'] = []): FrameScene => ({ ...scene(boxes), wins: [] });
  const shelf = { minX: 2.2, maxX: 3.8, minZ: 0.1, maxZ: 0.5, y0: 0, y1: 0.8, cls: 'wood' as const };

  it('主役なし: 部屋の奥から、何も無い壁を遠くに見る（壁に張り付いてはいない）', () => {
    const st = stats(blank(), eye(3, 3.6), N);
    expect(st.nearWall).toBe(0);
    expect(st.win + st.furn + st.stairs + st.open).toBe(0);
    expect(rateFrame(st, 'room').why).toBe('主役なし');
  });

  it('何も無い壁が大半: 主役（棚）は写っているが、壁が画面の 55% を超える', () => {
    // 壁から 2m: 壁に張り付いてはいないが、壁が画面の縦の大半を占める
    const st = stats(blank([shelf]), eye(3, 2.0), N);
    const r = rateFrame(st, 'room');
    expect(st.nearWall).toBeLessThanOrEqual(0.2);
    expect(r.content).toBeGreaterThanOrEqual(0.1);
    expect(st.wall).toBeGreaterThan(0.55);
    expect(r.why).toBe('何も無い壁が大半');
  });

  it('壁に張り付き: 窓とソファは写るが、カメラのすぐ横が壁', () => {
    const sofa = { minX: 2.0, maxX: 4.0, minZ: 2.6, maxZ: 3.4, y0: 0, y1: 0.7, cls: 'seat' as const };
    // 西の壁から 0.25m の所に立ち、ほぼ壁に沿って南を見る（画面の左が、すぐ横の壁で埋まる）
    const dir = new THREE.Vector3(Math.cos((80 * Math.PI) / 180), 0, Math.sin((80 * Math.PI) / 180));
    const st = stats(scene([sofa]), eye(0.25, 0.6), dir);
    const r = rateFrame(st, 'ldk');
    expect(r.content).toBeGreaterThanOrEqual(0.1);
    expect(st.wall).toBeLessThanOrEqual(0.55);
    expect(st.nearWall).toBeGreaterThan(0.2);
    expect(r.why).toBe('壁に張り付き');
    // 同じ向きでも、壁から離れれば出せる
    const away = stats(scene([sofa]), eye(3, 0.6), S);
    expect(rateFrame(away, 'ldk').why).toBe('');
  });
});

describe('階段の大写し', () => {
  it('階段のすぐ前（1m）から階段の方を見ると stairsNear が 1 割を超え、玄関〜ホールのカットに出せない。3m 引けば出せる', () => {
    // 部屋の東寄りに、西から東へ昇る階段（幅 1.8m・長さ 1.2m で天井まで）。光線は、段の並ぶ斜めの面で止まる
    const rect = { minX: 4.0, maxX: 5.2, minZ: 1.1, maxZ: 2.9 };
    const ray: RayFn = (o, d, far) => {
      let t = roomRay(o, d, far);
      const den = d.y - 2 * d.x;
      if (Math.abs(den) > 1e-9) {
        const ts = (2 * (o.x - rect.minX) - o.y) / den;
        const x = o.x + d.x * ts;
        const z = o.z + d.z * ts;
        if (ts > 0 && ts < t && x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ) t = ts;
      }
      return t;
    };
    const sc: FrameScene = { ...scene(), ray, wins: [], stairs: [rect] };
    const E = new THREE.Vector3(1, 0, 0);
    const near = stats(sc, eye(3.0, 2.0), E);
    expect(near.stairsNear).toBeGreaterThan(0.1);
    expect(rateFrame(near, 'entry').why).toBe('階段が近すぎる');
    const far = stats(sc, eye(0.8, 2.0), E);
    expect(far.stairs).toBeGreaterThan(0.03);
    expect(far.stairsNear).toBe(0);
    expect(rateFrame(far, 'entry').why).not.toBe('階段が近すぎる');
  });
});

describe('便器・浴槽は、どのカットにも写さない', () => {
  // 窓の手前にソファ。部屋の南東の隅に便器（戸の無いトイレが LDK に続いている、という想定）
  const sofa = { minX: 1.0, maxX: 3.0, minZ: 2.6, maxZ: 3.4, y0: 0, y1: 0.7, cls: 'seat' as const };
  const toilet = { minX: 5.0, maxX: 5.4, minZ: 3.0, maxZ: 3.7, y0: 0, y1: 0.45, cls: 'fit' as const };

  it('箱で見分ける道: 便器の箱に光線が届けば sanitary が付き、出せない。便器でなければ、同じ箱は造作として写ってよい', () => {
    const seen = stats(scene([sofa, { ...toilet, sanitary: true }]), eye(3, 0.6), S);
    expect(seen.sanitary).toBeGreaterThan(0);
    expect(seen.fit).toBe(0);
    expect(rateFrame(seen, 'ldk').why).toBe('便器・浴槽が写る');
    const plain = stats(scene([sofa, toilet]), eye(3, 0.6), S);
    expect(plain.sanitary).toBe(0);
    expect(rateFrame(plain, 'ldk').why).toBe('');
  });

  it('格子の光線の間に落ちる小さな写り込みも見つける（箱を狙った光線が届く）', () => {
    // 5m 先の、幅 0.2m・高さ 0.1m の小さな箱（格子の光線には 1 本も当たらない大きさ）
    const tiny = { minX: 4.3, maxX: 4.5, minZ: 3.7, maxZ: 3.9, y0: 0, y1: 0.1, cls: 'fit' as const, sanitary: true };
    const far = new THREE.Vector3(0.5, 0, 1).normalize();
    const st = stats(scene([sofa, tiny]), eye(1.9, 0.3), far);
    expect(st.sanitary).toBeGreaterThan(0);
    // 背の高い家具（ソファではなく棚）のかげに隠れていれば、写っていない
    const hide = { minX: 3.6, maxX: 4.9, minZ: 2.8, maxZ: 3.2, y0: 0, y1: 2.0, cls: 'wood' as const };
    expect(stats(scene([hide, tiny]), eye(1.9, 0.3), far).sanitary).toBe(0);
  });

  it('背を向ければ写らない', () => {
    expect(stats(scene([sofa, { ...toilet, sanitary: true }]), eye(3, 3.0), N).sanitary).toBe(0);
  });

  it('途中で見切る数え方でも落とす（便器が写る構図は null）', () => {
    expect(frameStatsUnless('ldk', scene([sofa, { ...toilet, sanitary: true }]), eye(3, 0.6), S, -0.03, 56, 16 / 9, 15, 9)).toBeNull();
    expect(frameStatsUnless('ldk', scene([sofa, toilet]), eye(3, 0.6), S, -0.03, 56, 16 / 9, 15, 9)).not.toBeNull();
  });
});

describe('画面の下を埋める手前の家具（crop）・真ん中の主役（mid）・細い高窓', () => {
  it('2 台並んだベッドの足元のすぐ後ろから撮ると、掛け布団が画面の下を埋めて出せない。ベッド 1 台を引いて撮れば、下の縁に掛からない', () => {
    const twin = { minX: 1.2, maxX: 4.8, minZ: 2.0, maxZ: 3.8, y0: 0, y1: 0.5, cls: 'bed' as const };
    const single = { minX: 2.0, maxX: 4.0, minZ: 2.4, maxZ: 3.8, y0: 0, y1: 0.5, cls: 'bed' as const };
    const near = frameStats(scene([twin]), new THREE.Vector3(3, 1.35, 0.8), S, -0.03, 66, 16 / 9, 15, 9);
    const far = frameStats(scene([single]), new THREE.Vector3(3, 1.35, 0.3), S, -0.03, 66, 16 / 9, 15, 9);
    expect(near.crop).toBeGreaterThan(0.15);
    expect(near.cut).toBeGreaterThan(0.6);
    expect(rateFrame(near, 'bedroom').why).toBe('ベッドが下の縁で切れる');
    expect(far.crop).toBeLessThan(0.1);
    expect(far.cut).toBe(0);
    expect(rateFrame(far, 'bedroom').why).toBe('');
  });

  it('真ん中 1/3 に主役（ソファ）があれば mid が高く、家具が端に寄って真ん中が壁なら低い', () => {
    const noWin = (boxes: FrameScene['boxes']): FrameScene => ({ ...scene(boxes), wins: [] });
    const centre = { minX: 2.2, maxX: 3.8, minZ: 2.8, maxZ: 3.6, y0: 0, y1: 0.8, cls: 'seat' as const };
    const side = { minX: 0.1, maxX: 0.9, minZ: 2.8, maxZ: 3.6, y0: 0, y1: 0.8, cls: 'seat' as const };
    const mid = stats(noWin([centre]), eye(3, 0.4), S);
    const off = stats(noWin([side]), eye(3, 0.4), S);
    expect(mid.mid).toBeGreaterThanOrEqual(SECOND_MID_MIN);
    expect(off.seat).toBeGreaterThan(0);
    expect(off.mid).toBeLessThan(SECOND_MID_MIN);
  });

  it('格子の行の間に落ちる細い高窓も、窓の形から数える（大きな窓は格子に任せて 0）', () => {
    // 3.6m 先の壁の、床から 1.9〜2.2m にある幅 3m・高さ 0.3m の高窓
    const high: FrameScene = { ...scene(), wins: [{ ax: 1.5, az: 4, bx: 4.5, bz: 4, y0: 1.9, y1: 2.2 }] };
    const pos = eye(3, 0.4);
    const share = thinWindowShare(high, pos, S, -0.03, 56, 16 / 9, 9);
    expect(share).toBeGreaterThan(0.02);
    expect(share).toBeLessThan(0.12);
    // 掃き出し窓（高さ 2m）は、格子で数えるので足さない
    expect(thinWindowShare(scene(), pos, S, -0.03, 56, 16 / 9, 9)).toBe(0);
    // 背を向ければ 0
    expect(thinWindowShare(high, eye(3, 3.0), N, -0.03, 56, 16 / 9, 9)).toBe(0);
  });
});

describe('LDK の 1 枚目・2 枚目の選び方（pickLivingPair）', () => {
  const deg = (a: number) => new THREE.Vector3(Math.cos((a * Math.PI) / 180), 0, Math.sin((a * Math.PI) / 180));
  const cand = (yaw: number, score: number, st: Partial<FrameStats> = {}, x = 3, z = 3): LivingCand & { name: string } => ({ name: `${yaw}/${score}`, pos: new THREE.Vector3(x, 1.2, z), dir: deg(yaw), st: good(st), score });
  const yawOf = (c: LivingCand | null) => (c ? Math.round((Math.atan2(c.dir.z, c.dir.x) * 180) / Math.PI) : null);

  it('1 枚目: 点が少し高くても、手前の家具で画面の下が埋まる絵（crop・cut が大きい）は選ばない', () => {
    const cropped = cand(0, 10.2, { crop: 0.23, cut: 0.87 });
    const clean = cand(90, 9.8, { crop: 0.1, cut: 0.4 });
    expect(heroScore(clean)).toBeGreaterThan(heroScore(cropped));
    expect(pickLivingPair([cropped, clean], []).a).toBe(clean);
  });

  it('1 枚目・2 枚目: 手前の家具（背面収納・天板・食卓）が画面をふさぐ大写しより、一歩引いて主な家具が切れずに入る絵を選ぶ', () => {
    // 家具のすぐ脇に立った大写し: 家具が大きく写るので点は高いが、下の縁から続く手前の家具が画面の 14% を占める
    const closeUp = cand(0, 11.1, { fit: 0.23, wood: 0.07, seat: 0, furnW: 0.27, furnDist: 2.7, crop: 0.14, cut: 0.2, mid: 0.44 });
    // 一歩引いた絵: キッチン・食卓・ソファが 3 つとも入り、どれも縁で切れない（家具は小さく写るので点は低い）
    const wide = cand(90, 9.0, { fit: 0.06, wood: 0.1, seat: 0.06, furnW: 0.15, furnDist: 4.4, crop: 0.02, cut: 0, mid: 0.3 });
    expect(heroScore(wide)).toBeGreaterThan(heroScore(closeUp));
    expect(pickLivingPair([closeUp, wide], []).a).toBe(wide);
    // 2 枚目も同じ: 1 枚目と向きの違う候補のうち、手前が食卓で埋まる絵（crop 15%・下の縁の半分が家具）より、切れない絵
    const first = cand(0, 12, { crop: 0.03 });
    const tableBack = cand(180, 10.6, { wood: 0.17, seat: 0.05, crop: 0.15, cut: 0.53, furnDist: 2.6 });
    const clear = cand(120, 9.6, { wood: 0.12, seat: 0.06, fit: 0.05, crop: 0.04, cut: 0.1, furnDist: 3.6 });
    expect(pickLivingPair([first, tableBack, clear], []).b).toBe(clear);
    // 手前に低い家具が少し入るだけ（6% まで）なら引かない: 御社の構図
    expect(foregroundPenalty(good({ crop: 0.06, cut: 0.3 }))).toBe(0);
    expect(foregroundPenalty(good({ crop: 0.14 }))).toBeGreaterThan(1.5);
    // 壁掛けテレビのすぐ脇に立った絵（テレビが画面の 2 割）は、ソファが少し切れる絵より下
    expect(foregroundPenalty(good({ crop: 0.07, cut: 0.33, tv: 0.2 }))).toBeGreaterThan(foregroundPenalty(good({ crop: 0.14, cut: 0.53, tv: 0.09 })));
    expect(foregroundPenalty(good({ crop: 0.03, tv: 0.1 }))).toBe(0);
    // 3 つのうちどれかが欠けると「そろって写る」分は付かない
    expect(ensembleBonus(good({ fit: 0.06, wood: 0.1, seat: 0.06, furnDist: 2 }))).toBeCloseTo(1.2, 5);
    // 2 つ（キッチンと食卓）なら半分、1 つだけなら付かない
    expect(ensembleBonus(good({ fit: 0.06, wood: 0.1, seat: 0, furnDist: 2 }))).toBeCloseTo(0.6, 5);
    expect(ensembleBonus(good({ fit: 0, wood: 0.1, seat: 0, furnDist: 2 }))).toBe(0);
    // キッチン側の狭い区画: 食卓と窓だけの絵より、手前が空いていてキッチンと食卓が写る絵
    const tableOnly = cand(45, 4.21, { fit: 0, wood: 0.17, seat: 0, win: 0.13, crop: 0.11, cut: 0.4, mid: 0.44, furnDist: 1.7 });
    const withKitchen = cand(-22, 3.6, { fit: 0.12, wood: 0.12, seat: 0, win: 0.13, crop: 0.07, cut: 0.2, mid: 0.44, furnDist: 2.3 });
    expect(heroScore(withKitchen)).toBeGreaterThan(heroScore(tableOnly));
  });

  it('__NO_LDK_FOREGROUND_CLEAR で切ると、以前の選び方（点の高い大写しを選ぶ）に戻る', () => {
    const g = globalThis as { __NO_LDK_FOREGROUND_CLEAR?: boolean };
    const closeUp = cand(0, 11.1, { fit: 0.23, wood: 0.07, seat: 0, furnW: 0.27, furnDist: 2.7, crop: 0.14, cut: 0.2, mid: 0.44 });
    const wide = cand(90, 9.0, { fit: 0.06, wood: 0.1, seat: 0.06, furnW: 0.15, furnDist: 4.4, crop: 0.02, cut: 0, mid: 0.3 });
    const first = cand(0, 12, { crop: 0.03 });
    const tableBack = cand(180, 10.6, { wood: 0.17, seat: 0.05, crop: 0.15, cut: 0.53, furnDist: 2.6 });
    const clear = cand(120, 9.6, { wood: 0.12, seat: 0.06, fit: 0.05, crop: 0.04, cut: 0.1, furnDist: 3.6 });
    g.__NO_LDK_FOREGROUND_CLEAR = true;
    try {
      expect(pickLivingPair([closeUp, wide], []).a).toBe(closeUp);
      expect(pickLivingPair([first, tableBack, clear], []).b).toBe(tableBack);
    } finally {
      delete g.__NO_LDK_FOREGROUND_CLEAR;
    }
  });

  it('1 枚目: 窓の外とソファ・食卓がそろって写る絵を、キッチンと食卓だけの絵より優先する。真ん中に主役がある方が良い', () => {
    const kitchen = cand(0, 11.0, { win: 0.13, seat: 0, wood: 0.13, fit: 0.18, mid: 0.3 });
    const garden = cand(90, 10.4, { win: 0.29, seat: 0.05, wood: 0.16, mid: 0.7 });
    expect(pickLivingPair([kitchen, garden], []).a).toBe(garden);
    // 窓もソファも同じなら、点の高い方
    expect(pickLivingPair([cand(0, 11.0), cand(90, 10.4)], []).a!.score).toBe(11.0);
  });

  it('1 枚目: 先に決めたカット（キッチンから）と向きが 50° 未満の候補は選ばない。ほかに無ければ選ぶ', () => {
    const kitchenShot = { pos: new THREE.Vector3(2, 1.35, 2), dir: deg(0) };
    const same = cand(40, 12);
    const other = cand(60, 9);
    expect(pickLivingPair([same, other], [kitchenShot]).a).toBe(other);
    expect(pickLivingPair([same], [kitchenShot]).a).toBe(same);
    // 6m より離れた立ち位置なら、向きが近くても別の絵
    const farAway = cand(40, 12, {}, 9.5, 2);
    expect(pickLivingPair([farAway, other], [kitchenShot]).a).toBe(farAway);
  });

  it('2 枚目: 1 枚目と向きが 60° 以上違う候補だけ（59° は選ばない）', () => {
    const a = cand(0, 12);
    expect(yawOf(pickLivingPair([a, cand(59, 11)], []).b)).toBeNull();
    expect(yawOf(pickLivingPair([a, cand(59, 11), cand(61, 8)], []).b)).toBe(61);
    // キッチンからのカットとも 60° 以上
    const kitchenShot = { pos: new THREE.Vector3(2, 1.35, 2), dir: deg(180) };
    expect(yawOf(pickLivingPair([cand(0, 12), cand(125, 11), cand(90, 8)], [kitchenShot]).b)).toBe(90);
  });

  it('2 枚目: 画面の真ん中が何も無い壁の絵（mid が下限未満）は選ばない。ほかに無ければ 2 枚目は出さない', () => {
    const a = cand(0, 12);
    const blankMid = cand(120, 11, { mid: 0.04 });
    const fine = cand(100, 8, { mid: 0.3 });
    expect(pickLivingPair([a, blankMid, fine], []).b).toBe(fine);
    expect(pickLivingPair([a, blankMid], []).b).toBeNull();
  });

  it('2 枚目: 1 枚目にキッチンが写っていなければ、キッチンの写る向きを優先する。正対がまだ無ければ正対を優先する', () => {
    const a = cand(0, 12, { fit: 0 });
    const kitchen = cand(120, 9, { fit: 0.12 });
    const plain = cand(100, 10, { fit: 0 });
    expect(pickLivingPair([a, kitchen, plain], []).b).toBe(kitchen);
    const frontal = { ...cand(90, 9.5), frontal: true };
    expect(pickLivingPair([{ ...cand(0, 12), frontal: false }, frontal, cand(100, 10)], []).b).toBe(frontal);
  });

  it('候補が無ければ、どちらも出さない', () => {
    expect(pickLivingPair([], [])).toEqual({ a: null, b: null });
  });
});

// ---- カットを出さないとき（良い構図が無い部屋は、無理に出さない） ----

describe('寝室のカットを出さないとき', () => {
  afterEach(() => {
    delete (globalThis as { __NO_BEDROOM_SECOND_TRY?: boolean }).__NO_BEDROOM_SECOND_TRY;
  });

  it('寝室のカットが 1 枚も無い家は、壁の広さの決まりだけ少し緩めて、ベッドの全体が写る 1 枚を出す（主寝室の無いご提案にしない）', () => {
    const s = shotsOf(house({ bedroomWindow: false })).find((x) => x.id === 'int-bed');
    expect(s).toBeDefined();
    expect(s!.frame!.wall).toBeLessThanOrEqual(0.56);
    expect(s!.frame!.bed).toBeGreaterThanOrEqual(0.07);
    // 窓が写っていないので、光の話はしない
    expect(s!.caption).not.toMatch(/窓|光/);
  });

  it('主寝室のほかの個室も、窓とベッドの全体が写れば 1 枚足す（同じ名前なら「もう一室」）。切ると主寝室だけ', () => {
    const g = globalThis as { __NO_SECOND_BEDROOM?: boolean };
    const m = house();
    // 家を南へ 1m 広げ、納戸だった部屋（4m × 3.5m）を、東に窓のある寝室に。家具の並びは北の寝室と同じ
    const f = m.floors[0];
    const down = (p: Vec2) => (p.y === 6000 ? P(p.x, 7000) : p);
    f.outline = f.outline.map((o) => o.map(down));
    for (const w of f.walls) [w.a, w.b] = [down(w.a), down(w.b)];
    for (const r of f.rooms) r.polygon = r.polygon.map(down);
    const r = f.rooms.find((x) => x.id === 'nando')!;
    r.type = 'bedroom';
    r.name = '寝室';
    r.area = 14;
    f.openings.push({ id: 'w9', wallId: 'e', kind: 'window', t0: 4500, t1: 6100, sill: 900, height: 1100 } as Opening);
    const occ = furniture();
    occ.set('nando', [{ minX: 7.2, maxX: 8.8, minZ: 3.7, maxZ: 5.7, maxY: 0.5, baseY: 0.5, key: 'f.bedding' }]);
    const ray: RayFn = (o, d, far) => {
      const b = o.x < 6 ? [0, 6, 0, 7] : o.z < 3.5 ? [6, 10, 0, 3.5] : [6, 10, 3.5, 7];
      const tx = Math.abs(d.x) < 1e-9 ? far : ((d.x > 0 ? b[1] : b[0]) - o.x) / d.x;
      const tz = Math.abs(d.z) < 1e-9 ? far : ((d.z > 0 ? b[3] : b[2]) - o.z) / d.z;
      return Math.max(0, Math.min(far, tx, tz));
    };
    const beds = () => interiorShots(m, buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).meta, occ, 16 / 9, ray).filter((s) => s.id === 'int-bed' || s.id === 'int-nando');
    const on = beds();
    expect(on.length).toBe(2);
    expect(on.filter((s) => s.title.includes('もう一室'))).toHaveLength(1);
    g.__NO_SECOND_BEDROOM = true;
    const cut = beds();
    delete g.__NO_SECOND_BEDROOM;
    expect(cut.length).toBe(1);
  });

  it('緩めても、壁ばかり・ベッドが切れる・すぐ横が壁の絵は出さない', () => {
    const st = { ...stats(scene(), eye(3, 0.8), S), bed: 0.1, wall: 0.55, win: 0, nearWall: 0, block: 0, glass: 0, cut: 0.2, crop: 0.05, stairsNear: 0, sanitary: 0, depth: 3 };
    expect(bedroomSecondOk(st, 0.9)).toBe(true);
    expect(bedroomSecondOk({ ...st, wall: 0.6 }, 0.9)).toBe(false);
    expect(bedroomSecondOk({ ...st, wall: 0.6, win: 0.03 }, 0.9)).toBe(true);
    expect(bedroomSecondOk({ ...st, wall: 0.7, win: 0.03 }, 0.9)).toBe(false);
    expect(bedroomSecondOk(st, 0.6)).toBe(false);
    expect(bedroomSecondOk({ ...st, nearWall: 0.2 }, 0.9)).toBe(false);
  });

  it('緩める決まりを切ると、窓の無い寝室で、どの向きも壁が半分を超えるなら、カットを出さない', () => {
    (globalThis as { __NO_BEDROOM_SECOND_TRY?: boolean }).__NO_BEDROOM_SECOND_TRY = true;
    const m = house({ bedroomWindow: false });
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    const probe: ShotPickProbe = { keep: 48, rooms: {} };
    const list = interiorShots(m, meta, furniture(), 16 / 9, houseRay, probe);
    expect(list.some((s) => s.id === 'int-bed')).toBe(false);
    const rec = probe.rooms['bed 寝室'];
    // ベッドの全体が入る向きは数えたが、どれも出せない。理由は「窓が無く壁が大半」か、ベッドが下の縁で切れる
    expect(rec.top.length).toBeGreaterThan(0);
    expect(rec.top.every((c) => !c.ok)).toBe(true);
    expect(rec.top.some((c) => c.why === '窓が無く壁が大半')).toBe(true);
    // 同じ寝室でも、窓があればカットは出る（窓が写る）
    const withWin = shotsOf(house()).find((s) => s.id === 'int-bed');
    expect(withWin).toBeDefined();
    expect(withWin!.frame!.win).toBeGreaterThanOrEqual(0.02);
  });

  it('ベッドの全体が画面に入る立ち位置が無い寝室（部屋の幅いっぱいにベッドが 2 台。立てるのは足元だけ）は、カットを出さない', () => {
    const occ = furniture();
    // 4m × 3.5m の寝室の幅いっぱい（壁から 0.2m ずつ）に、奥行き 2.6m のベッド。立てるのは足元の 0.4m の帯だけ
    const twin: Footprint = { minX: 6.2, maxX: 9.8, minZ: 0.2, maxZ: 2.8, maxY: 0.5, baseY: 0.5, key: 'f.bedding' };
    occ.set('bed', [twin]);
    const m = house();
    const { meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    const probe: ShotPickProbe = { keep: 20, rooms: {} };
    const list = interiorShots(m, meta, occ, 16 / 9, houseRay, probe);
    expect(list.some((s) => s.id === 'int-bed')).toBe(false);
    // 立てる所はあるが、ほとんどの向きは「ベッドの 8 隅の 75% 以上が画面に入る」を満たさず、光線を飛ばす前に落ちる。
    // 数えた向き（隅から斜めに見て 6 隅が入る向き）は、どれも 75% 以上で、どれも出せない（ベッドが下の縁で切れる・壁に張り付き など）
    const rec = probe.rooms['bed 寝室'];
    expect(rec.pts).toBeGreaterThan(0);
    expect(rec.top.length).toBeLessThanOrEqual(4);
    for (const c of rec.top) {
      expect(c.st.whole).toBeGreaterThanOrEqual(0.75);
      expect(c.ok).toBe(false);
    }
    // 足元の帯から奥へ正対すると、手前の 2 隅が画面の外（8 隅のうち半分）
    const box: FrameBox = { minX: 6.2, maxX: 9.8, minZ: 0.2, maxZ: 2.8, y0: 0.5, y1: 1.0, cls: 'bed' };
    for (const x of [6.3, 8, 9.7]) expect(boxInFrame(box, 0.5, new THREE.Vector3(x, 0.5 + 1.35, 3.2), new THREE.Vector3(0, 0, -1), -0.04, 66, 16 / 9), `${x}`).toBeLessThanOrEqual(0.5);
    // LDK のカットは、寝室が出なくても出る
    expect(list.some((s) => s.id === 'int-ldk')).toBe(true);
  });
});

// ---- 帖数の言い方 ----

describe('帖数の言い方（tatamiOf）', () => {
  /** 6m × 6m の LDK を、北のリビング側（3.6m）と南のキッチン側（2.4m）の 2 つの区画に読んだ家。図面の帖数は、リビング側にだけ書いてある */
  const split = (label: number | undefined, wallBetween = false): BuildingModel => {
    const m = house();
    const f = m.floors[0];
    f.rooms = [room('lv', 'LDK（リビング側）', 'living', 0, 0, 6000, 3600, label ? { labeledTatami: label } : {}), room('kt', 'LDK（キッチン側）', 'ldk', 0, 3600, 6000, 6000), f.rooms[1], f.rooms[2]];
    if (wallBetween) f.rooms[1] = { ...f.rooms[1], type: 'storage' };
    return m;
  };
  const roomsOf = (m: BuildingModel) => buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') }).meta.rooms;
  const of = (m: BuildingModel, id: string) => {
    const rooms = roomsOf(m);
    return tatamiOf(rooms.find((r) => r.room.id === id)!, rooms);
  };

  it('1 つの LDK が 2 つの区画に読めて、足すと図面の帖数に合うとき: どちらの区画のカットも、図面の帖数で言う', () => {
    // リビング側 21.6㎡ = 13.3 帖、キッチン側 14.4㎡ = 8.9 帖。足して 22.2 帖 ≒ 図面の 22.0 帖
    const m = split(22.0);
    expect(of(m, 'lv')).toBe('22.0');
    expect(of(m, 'kt')).toBe('22.0');
  });

  it('足しても図面の帖数に合わないとき・隣が LDK の区画でないときは、モデルの広さで言う', () => {
    expect(of(split(30.0), 'lv')).toBe('13.3');
    expect(of(split(30.0), 'kt')).toBe('8.9');
    expect(of(split(22.0, true), 'lv')).toBe('13.3');
  });

  it('図面の帖数が、その区画だけの広さに合っていれば、そのまま図面の帖数', () => {
    expect(of(split(13.0), 'lv')).toBe('13.0');
    // 帖数の書いていない区画は、モデルの広さ
    expect(of(split(13.0), 'kt')).toBe('8.9');
    expect(of(split(undefined), 'lv')).toBe('13.3');
  });
});

// ---- 家具が部屋の外に置かれた部屋 ----

describe('家具が部屋の外に置かれた部屋（置き方が崩れている）は、カットに足さない', () => {
  /** 3m × 3m の部屋。南（z = 3）の壁に掃き出し窓がある想定 */
  const poly = [new THREE.Vector2(0, 0), new THREE.Vector2(0, 3), new THREE.Vector2(3, 3), new THREE.Vector2(3, 0)];
  const table = (z0: number): Footprint => ({ minX: 1.0, maxX: 2.8, minZ: z0, maxZ: z0 + 0.9, maxY: 0.72, baseY: 0, key: 'f.wood' });

  it('食卓が掃き出し窓の外（部屋の多角形の外）にある → 置き方が崩れている', () => {
    expect(furnitureOutsideRoom(poly, [table(3.1)])).toBe(true);
    // 部屋の中にあれば崩れていない。壁の際（真ん中が部屋の中）も崩れていない
    expect(furnitureOutsideRoom(poly, [table(1.0)])).toBe(false);
    expect(furnitureOutsideRoom(poly, [table(2.4)])).toBe(false);
  });

  it('小さな物（脚・椅子の座）・照明・カーテン・ラグ・植物は見ない', () => {
    expect(furnitureOutsideRoom(poly, [{ minX: 1.2, maxX: 1.24, minZ: 3.2, maxZ: 3.9, maxY: 0.68, baseY: 0, key: 'f.wood' }])).toBe(false);
    expect(furnitureOutsideRoom(poly, [{ minX: 1.2, maxX: 1.66, minZ: 4.0, maxZ: 4.4, maxY: 0.43, baseY: 0, key: 'f.cord' }])).toBe(false);
    expect(furnitureOutsideRoom(poly, [{ minX: 0.0, maxX: 3.0, minZ: 3.4, maxZ: 3.9, maxY: 2.2, baseY: 0, key: 'f.curtain' }])).toBe(false);
    expect(furnitureOutsideRoom(poly, [{ minX: 1.0, maxX: 2.0, minZ: 3.4, maxZ: 4.4, maxY: 1.6, baseY: 0, key: 'f.leaf' }])).toBe(false);
  });

  it('寝室のベッドが部屋の外にある家では、その寝室のカットを出さない', () => {
    const occ = furniture();
    occ.set('bed', [{ minX: 10.4, maxX: 12.0, minZ: 0.2, maxZ: 2.2, maxY: 0.5, baseY: 0.5, key: 'f.bedding' }]);
    expect(shotsOf(house(), occ).some((s) => s.roomId === 'bed')).toBe(false);
  });
});

// ---- 1 つの LDK が 2 つの区画に読めた家 ----

describe('1 つの LDK が 2 つの区画に読めた家: 区画ごとに 1 枚（広い方の 2 枚目は出さない）', () => {
  /** 6m × 6m の LDK を、北（キッチンと食卓のある 3.6m）と南（ソファのある 2.4m）の 2 つの区画に読んだ家 */
  const split = (): BuildingModel => {
    const m = house();
    const f = m.floors[0];
    f.rooms = [room('lv', 'LDK（ダイニング側）', 'ldk', 0, 0, 6000, 3600), room('kt', 'LDK（リビング側）', 'living', 0, 3600, 6000, 6000), f.rooms[1], f.rooms[2]];
    return m;
  };
  /** full = 南の区画を、小上がりの台（高さ 0.4m）が埋めている（立てる所が無い → その区画のカットは出せない） */
  const occ = (full: boolean) => {
    const f = furniture();
    const all = f.get('ldk')!;
    f.delete('ldk');
    f.set('lv', all.slice(0, 2));
    f.set('kt', full ? [{ minX: 0.05, maxX: 5.95, minZ: 3.65, maxZ: 5.95, maxY: 0.4, baseY: 0.5, key: 'f.wood' }] : all.slice(2));
    return f;
  };

  it('どちらの区画にも出せる絵があれば、区画ごとに 1 枚ずつ。広い方の 2 枚目（-b）は出さない', () => {
    const ids = shotsOf(split(), occ(false)).map((s) => s.id);
    expect(ids).toContain('int-lv');
    expect(ids).toContain('int-kt');
    expect(ids).not.toContain('int-lv-b');
  });

  it('もう一方の区画に出せる絵が無いとき（立てる所が無い）は、広い方の 2 枚目を出す', () => {
    const ids = shotsOf(split(), occ(true)).map((s) => s.id);
    expect(ids).toContain('int-lv');
    expect(ids).not.toContain('int-kt');
    expect(ids).toContain('int-lv-b');
  });
});

// ---- 本番と同じ道: 3D の部品（building.ts・roof.ts・furniture.ts が作る形と材質キー）から光線を作って確かめる ----

/** 合成の家を 3D の部品にして、画面（viewer.ts）と同じ作り方の光線を返す */
function realHouse(m: BuildingModel) {
  const ext = exteriorById('hl-jolypat-grey');
  const mat = () => new THREE.MeshBasicMaterial();
  const built = buildBuilding(m, { exterior: ext });
  const furn = buildFurniture(m);
  const roots = [built.mb.build(mat), buildRoofs(m, ext).mb.build(mat), furn.mb.build(mat)];
  for (const r of roots) r.updateMatrixWorld(true);
  const keyed = keyedRay([...shotRayParts(roots[0], 'b'), ...shotRayParts(roots[1], 'b'), ...shotRayParts(roots[2], 'f')]);
  return { meta: built.meta, occupancy: furn.occupancy, ray: keyed.ray, dispose: keyed.dispose };
}

/** LDK の隣に、戸の無いトイレ（幅 1.8m）。LDK との間の壁に幅 2m の開口 */
function houseWithToilet(): BuildingModel {
  const m = house();
  const f = m.floors[0];
  f.rooms = [f.rooms[0], f.rooms[1], room('wc', 'トイレ', 'toilet', 6000, 3500, 7800, 6000), room('nando', '納戸', 'other', 7800, 3500, 10000, 6000)];
  f.walls.push(wall('k2', P(7800, 3500), P(7800, 6000), false));
  f.openings = f.openings.map((o) => (o.id === 'd2' ? { ...o, kind: 'open' as const, t0: 3700, t1: 5700 } : o));
  return m;
}

describe('本番と同じ光線（3D の部品の材質キー）で数える・選ぶ', () => {
  const dirAt = (yaw: number) => new THREE.Vector3(Math.cos((yaw * Math.PI) / 180), 0, Math.sin((yaw * Math.PI) / 180));
  const manual = (ray: RayFn, extra: Partial<FrameScene> = {}): FrameScene => ({ ray, floorY: 0.5, ceilY: 2.9, boxes: [], wins: [], stairs: [], floorHoles: [], ceilHoles: [], ...extra });

  it('床・天井・壁・家具を、building.ts と furniture.ts が付けた材質キーで分ける', () => {
    const h = realHouse(house());
    const pos = new THREE.Vector3(3, 0.5 + 1.2, 4.6);
    const down = h.ray.hit!(pos, new THREE.Vector3(0, -1, 0), 12);
    const up = h.ray.hit!(pos, new THREE.Vector3(0, 1, 0), 12);
    expect(down.key).toMatch(/^b:int\.floor/);
    expect(down.dist).toBeCloseTo(1.2, 2);
    expect(up.key).toMatch(/^b:int\.ceiling/);
    expect(up.dist).toBeCloseTo(1.2, 2);
    // 床・天井は「何も無い壁」ではない。西の壁は「何も無い壁」
    expect(isBlankWallKey(down.key)).toBe(false);
    expect(isBlankWallKey(up.key)).toBe(false);
    const west = h.ray.hit!(new THREE.Vector3(1, 1.7, 5.5), new THREE.Vector3(-1, 0, 0), 12);
    expect(west.dist).toBeLessThan(1.1);
    expect(isBlankWallKey(west.key)).toBe(true);
    // 画面の内訳: 床・天井・壁・家具に分かれ、合わせて 1。南の窓（開口）へ向けば、窓の外が写る
    const lvWin = [{ ax: 5.5, az: 6, bx: 8.5, bz: 6, y0: 0.5, y1: 2.5 }];
    const st = frameStats(manual(h.ray), new THREE.Vector3(3, 1.7, 1.0), dirAt(90), -0.03, 56, 16 / 9, 15, 9);
    expect(st.floor).toBeGreaterThan(0.03);
    expect(st.ceil).toBeGreaterThan(0.1);
    expect(st.furn).toBeGreaterThan(0.05);
    expect(st.win + st.wall + st.graze * 0 + st.floor + st.ceil + st.furn + st.stairs + st.open + st.door + st.accent + st.beyond + st.sanitary).toBeCloseTo(1, 5);
    // 寝室の東の腰窓（幅 1.6m・床から 0.9〜2.0m）を、窓の形から数える
    const bedWin = [{ ax: 10, az: 1.0, bx: 10, bz: 2.6, y0: 0.5 + 0.9, y1: 0.5 + 2.0 }];
    const toWin = frameStats(manual(h.ray, { wins: bedWin }), new THREE.Vector3(6.4, 1.85, 3.0), dirAt(-25), -0.03, 66, 16 / 9, 15, 9);
    expect(toWin.win).toBeGreaterThan(0.02);
    expect(lvWin.length).toBe(1);
    h.dispose();
  });

  it('階段は、building.ts が付けた材質キー（踏板・側板）で階段に数える', () => {
    const m = house();
    // LDK の北西の隅に、東から昇る直階段（幅 0.91m・長さ 2.73m）。2 階は 1 室のホール
    m.floors[0].stairs = [{ id: 'st', minX: 300, minY: 300, maxX: 3030, maxY: 1210, kind: 'straight', entry: 'e', goesUp: true, steps: 13 }];
    m.floors.push({ ...m.floors[0], level: 2, elevation: 3400, rooms: [room('h2', 'ホール', 'hall', 0, 0, 10000, 6000)], openings: [], walls: m.floors[0].walls.slice(0, 4), stairs: [{ id: 'st2', minX: 300, minY: 300, maxX: 3030, maxY: 1210, kind: 'straight', entry: 'e', goesUp: false, steps: 13 }] });
    const h = realHouse(m);
    // 踏板は真上から見下ろすと「階段」の材質
    expect(h.ray.hit!(new THREE.Vector3(1.5, 3.0, 0.75), new THREE.Vector3(0, -1, 0), 12).key).toBe('b:int.stairs');
    // 昇り口の前に立って、階段を見上げる向き
    const st = frameStats(manual(h.ray), new THREE.Vector3(4.4, 1.7, 0.75), dirAt(180), -0.03, 56, 16 / 9, 15, 9);
    expect(st.stairs).toBeGreaterThan(0.05);
    expect(frameSubjects(st)).toContain('階段');
    h.dispose();
  });

  it('カットの一覧: どのカットにも主役があり、床・天井を壁に数えない。寝室の主役はベッド（キッチン・食卓・ソファとは呼ばない）', () => {
    const m = house();
    const h = realHouse(m);
    const list = interiorShots(m, h.meta, h.occupancy, 16 / 9, h.ray);
    const ids = list.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['int-ldk', 'int-bed']));
    expect(ids).not.toContain('int-nando');
    for (const s of list) {
      const f = s.frame!;
      expect(s.subjects!.length, s.id).toBeGreaterThan(0);
      expect(f.floor, s.id).toBeGreaterThan(0.02);
      expect(f.ceil, s.id).toBeGreaterThan(0.02);
      expect(f.wall, s.id).toBeLessThanOrEqual(0.68);
      expect(f.nearWall, s.id).toBeLessThanOrEqual(0.2);
      expect(f.block, s.id).toBeLessThanOrEqual(0.1);
      expect(f.sanitary, s.id).toBe(0);
    }
    const bed = list.find((s) => s.id === 'int-bed')!;
    expect(bed.subjects).toContain('ベッド');
    for (const w of ['キッチン・造作', '食卓・机・棚', 'ソファ・椅子']) expect(bed.subjects, w).not.toContain(w);
    expect(bed.frame!.cut).toBeLessThanOrEqual(0.6);
    expect(bed.frame!.crop).toBeLessThanOrEqual(0.2);
    // LDK の 2 枚目があれば、1 枚目と 60° 以上違い、画面の真ん中に主役がある
    const a = list.find((s) => s.id === 'int-ldk')!;
    const b = list.find((s) => s.id === 'int-ldk-b');
    if (b) {
      expect(THREE.MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, dirOf(a).dot(dirOf(b))))))).toBeGreaterThanOrEqual(59.9);
      expect(b.frame!.mid).toBeGreaterThanOrEqual(SECOND_MID_MIN);
    }
    h.dispose();
  });

  it('LDK の隣の戸の無いトイレ: 便器の見える向きは「出せない」。選ばれたカットには、細かい格子で数え直しても便器が写らない', () => {
    const m = houseWithToilet();
    const h = realHouse(m);
    const wc = h.meta.rooms.find((r) => r.room.id === 'wc')!;
    expect((h.occupancy.get('wc') ?? []).length).toBeGreaterThan(0);
    const sc = manual(h.ray, { sanitaryRooms: [wc.poly] });
    // LDK の中から東（トイレの方）を見ると、開口ごしに便器が見える向きがある
    let seen = 0;
    for (let x = 1; x <= 5.5; x += 0.5) {
      for (let z = 3; z <= 5.8; z += 0.4) {
        for (const yaw of [-40, -20, 0, 20, 40]) {
          const st = frameStats(sc, new THREE.Vector3(x, 1.7, z), dirAt(yaw), -0.03, 56, 16 / 9, 15, 9);
          if (st.sanitary === 0) continue;
          seen++;
          expect(rateFrame(st, 'ldk').why).toBe('便器・浴槽が写る');
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(5);
    // トイレを見せる縦位置のカット（2026-12-22 から。便器を写すのはこの 1 枚だけ）は、ここでは別にする
    const all = interiorShots(m, h.meta, h.occupancy, 16 / 9, h.ray);
    expect(all.filter((s) => s.roomId === 'wc').every((s) => s.portrait && s.id === 'int-toilet-wc')).toBe(true);
    const list = all.filter((s) => !s.portrait);
    expect(list.some((s) => s.id === 'int-ldk')).toBe(true);
    expect(list.some((s) => s.roomId === 'wc')).toBe(false);
    for (const s of list) {
      expect(s.frame!.sanitary, s.id).toBe(0);
      // 選ぶときの格子（15×9）の 9 倍の細かさで数え直す
      const { pos, target } = s.view;
      const tilt = (target.y - pos.y) / Math.hypot(target.x - pos.x, target.z - pos.z);
      const fine = frameStats(sc, pos, dirOf(s), tilt, s.view.fov!, 16 / 9, 45, 27);
      expect(fine.sanitary, s.id).toBe(0);
    }
    h.dispose();
  });
});

// ---- 手前の大写し・上の縁で切れる照明・続きの部屋が写る玄関 ----

describe('LDK の手前の大写しと、上の縁で切れる照明', () => {
  const g = globalThis as { __NO_LDK_CLOSEUP?: boolean; __NO_ENTRY_BEYOND?: boolean; __NO_KITCHEN_PICK?: boolean; __NO_ENTRY_TALL_PICK?: boolean };
  afterEach(() => {
    delete g.__NO_LDK_CLOSEUP;
    delete g.__NO_ENTRY_BEYOND;
    delete g.__NO_KITCHEN_PICK;
    delete g.__NO_ENTRY_TALL_PICK;
  });
  /** 6m × 4m の部屋の床・天井・壁と、箱（key 付き）に当たる光線 */
  const keyed = (boxes: { b: THREE.Box3; key: string }[]): RayFn => {
    const hit = (o: THREE.Vector3, d: THREE.Vector3, far: number) => {
      const ray = new THREE.Ray(o.clone(), d.clone());
      let best = { dist: far, key: '' };
      const p = new THREE.Vector3();
      for (const x of boxes) {
        const q = ray.intersectBox(x.b, p);
        if (q && q.distanceTo(o) < best.dist) best = { dist: q.distanceTo(o), key: x.key };
      }
      const wallAt = roomRay(o, d, far);
      const fl = d.y < 0 ? -o.y / d.y : Infinity;
      const cl = d.y > 0 ? (2.4 - o.y) / d.y : Infinity;
      for (const [t, key] of [[wallAt, 'int.wall'], [fl, 'int.floor'], [cl, 'int.ceiling']] as const) if (t < best.dist) best = { dist: t, key };
      return best;
    };
    const f = ((o, d, far) => hit(o, d, far).dist) as RayFn;
    f.hit = hit as RayFn['hit'];
    return f;
  };
  const withRay = (ray: RayFn): FrameScene => ({ ...scene(), ray });
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, key: string) => ({ b: new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)), key });

  it('手前の天板の面・冷蔵庫を数える。離れた物は大写しに数えない', () => {
    const near = stats(withRay(keyed([box(1.8, 0.68, 1.6, 4.2, 0.72, 2.8, 'f:f.wood')])), eye(3, 0.3), S);
    expect(near.slab!).toBeGreaterThan(0.08);
    expect(stats(withRay(keyed([])), eye(3, 0.3), S).slab).toBe(0);
    const fr = [box(3.2, 0, 1.6, 3.9, 1.82, 2.3, 'f:f.fridge')];
    expect(stats(withRay(keyed(fr)), eye(3, 0.3), S).fridge!).toBeGreaterThan(0.03);
    expect(stats(withRay(keyed([box(3.2, 0, 3.95, 3.9, 1.82, 4, 'f:f.fridge')])), eye(3, 0.3), S).fridge).toBe(0);
  });

  it('大写しの分だけ点を引く。切ると引かない', () => {
    const st = stats(scene(), eye(3, 0.8), S);
    expect(closeUpPenalty({ ...st, slab: 0.08, fridge: 0.03, topCrop: 0 })).toBe(0);
    const big = { ...st, slab: 0.2, fridge: 0.12, topCrop: 0.2 };
    expect(closeUpPenalty(big)).toBeGreaterThan(8);
    expect(foregroundPenalty(big) - foregroundPenalty(st)).toBeCloseTo(closeUpPenalty(big), 6);
    g.__NO_LDK_CLOSEUP = true;
    expect(closeUpPenalty(big)).toBe(0);
  });

  it('先のカットと違う向きが大写ししか無いときは、向きが近くても手前の空いた絵を選ぶ。切ると大写しを選ぶ', () => {
    const c = (yaw: number, score: number, st: Partial<FrameStats>): LivingCand => {
      const a = (yaw * Math.PI) / 180;
      return { pos: new THREE.Vector3(3, 1.2, 3), dir: new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), st: { ...stats(scene(), eye(3, 0.8), S), cut: 0, crop: 0, tv: 0, ...st }, score };
    };
    const kitchen = { pos: new THREE.Vector3(3, 1.4, 3), dir: new THREE.Vector3(1, 0, 0) };
    const close = c(120, 10, { slab: 0.3 });
    const open = c(30, 9.5, { slab: 0 });
    expect(pickLivingPair([close, open], [kitchen]).a).toBe(open);
    g.__NO_LDK_CLOSEUP = true;
    expect(pickLivingPair([close, open], [kitchen]).a).toBe(close);
  });

  it('上の縁で切れる笠の幅を数える（コードだけ・全部が画面に入る笠は数えない）', () => {
    const share = (b: { b: THREE.Box3; key: string }[]) => topCutShare(withRay(keyed(b)), eye(3, 0.3), S, 0, 56, 16 / 9);
    expect(share([box(2.7, 1.6, 1.5, 3.3, 2.1, 2.1, 'f:f.shade')])).toBeGreaterThan(0.1);
    expect(share([box(2.7, 1.3, 1.5, 3.3, 1.6, 2.1, 'f:f.shade'), box(2.99, 1.6, 1.79, 3.01, 2.4, 1.81, 'f:f.metal')])).toBe(0);
  });

  it('キッチンからのカット: 食卓とソファがそろう向きを足し、フードが上の縁に掛かる向きと壁ばかりの向きを引く', () => {
    const st = { ...stats(scene(), eye(3, 0.8), S), wood: 0, seat: 0, topCrop: 0, wall: 0.3 };
    expect(kitchenViewBonus({ ...st, wood: 0.06, seat: 0.06 })).toBeGreaterThan(kitchenViewBonus({ ...st, wood: 0.12 }));
    expect(kitchenViewBonus({ ...st, topCrop: 0.3 })).toBeLessThan(kitchenViewBonus(st));
    expect(kitchenViewBonus({ ...st, wall: 0.6 })).toBeLessThan(kitchenViewBonus(st));
    g.__NO_KITCHEN_PICK = true;
    expect(kitchenViewBonus({ ...st, topCrop: 0.3, wall: 0.6 })).toBe(0);
  });

  it('縦位置の玄関: 目の高さをふさぐ物・ガラス戸ごし・隣の部屋の家具を引き、戸と土間を足す', () => {
    const st = { ...stats(scene(), eye(3, 0.8), S), block: 0, foreAll: 0, glass: 0, nearWall: 0, wood: 0, seat: 0, wall: 0.4, door: 0.1, floor: 0.2 };
    for (const bad of [{ block: 0.3 }, { glass: 0.3 }, { wood: 0.1, seat: 0.1 }, { foreAll: 0.3 }, { door: 0 }, { floor: 0 }]) expect(entryTallBonus({ ...st, ...bad }), JSON.stringify(bad)).toBeLessThan(entryTallBonus(st));
    g.__NO_ENTRY_TALL_PICK = true;
    expect(entryTallBonus(st)).toBe(0);
  });

  it('縦位置の玄関が壁ばかりなら、ほかに玄関の絵がある家では出さない。無い家では出す。切ると出す', () => {
    const entry = [{ title: '内観パース（玄関）' }];
    expect(weakEntryTall({ wall: 0.55 }, entry)).toBe(true);
    expect(weakEntryTall({ wall: 0.45 }, entry)).toBe(false);
    expect(weakEntryTall({ wall: 0.55 }, [{ title: '内観パース（ＬＤＫ）' }])).toBe(false);
    g.__NO_ENTRY_TALL_PICK = true;
    expect(weakEntryTall({ wall: 0.55 }, entry)).toBe(false);
  });

  it('玄関に立っても写っているのが続きの LDK なら、その部屋を返す（題を合わせる）。切ると返さない', () => {
    // 玄関（x 0〜2m）と LDK（x 2〜6m）が続いている
    const rm = (id: string, type: string, x0: number, x1: number) => ({ room: { id, type, area: (x1 - x0) * 4 }, floor: { level: 1 }, floorY: 0, poly: [new THREE.Vector2(x0, 0), new THREE.Vector2(x1, 0), new THREE.Vector2(x1, 4), new THREE.Vector2(x0, 4)] });
    const ent = rm('e', 'entrance', 0, 2);
    const ldk = rm('l', 'ldk', 2, 6);
    const ctx = { meta: { rooms: [ent, ldk] }, ray: roomRay } as never;
    const at = (x: number) => ({ pos: new THREE.Vector3(0.5, 1.2, 2), dir: new THREE.Vector3(x, 0, 0) });
    expect(roomInView(ctx, ent as never, at(1))).toBe(ldk);
    expect(roomInView(ctx, ent as never, at(-1))).toBeNull();
    g.__NO_ENTRY_BEYOND = true;
    expect(roomInView(ctx, ent as never, at(1))).toBeNull();
  });
});

describe('内観の日差し: 食卓の天板を白く飛ばさない', () => {
  const g = globalThis as { __NO_TABLE_GLARE?: boolean };
  afterEach(() => {
    delete g.__NO_TABLE_GLARE;
  });
  // 南（+z）に幅 1.7m の掃き出し窓。その手前に食卓。カメラは北から南を見る（窓の日が、天板でカメラへ照り返す）
  const win = { center: new THREE.Vector3(3, 1.1, 6), width: 1.7, weight: 3.7, inward: new THREE.Vector3(0, 0, -1), sill: 0 };
  const table: Footprint = { minX: 2, maxX: 4, minZ: 3.8, maxZ: 4.8, maxY: 0.72, baseY: 0.68, key: 'f.wood' };
  const pos = new THREE.Vector3(3, 1.2, 2);
  const view = new THREE.Vector3(0, 0, 1);
  const el = (38 * Math.PI) / 180;
  const sun = (deg: number) => new THREE.Vector3(Math.sin((deg * Math.PI) / 180) * Math.cos(el), Math.sin(el), Math.cos((deg * Math.PI) / 180) * Math.cos(el));

  it('真正面の日は照り返す。横からの日・カメラの後ろの食卓・窓の日が届かない食卓は照り返さない', () => {
    expect(tableGlare(sun(0), pos, view, table, [win])).toBe(true);
    expect(tableGlare(sun(75), pos, view, table, [win])).toBe(false);
    expect(tableGlare(sun(0), pos, view.clone().negate(), table, [win])).toBe(false);
    expect(tableGlare(sun(0), pos, view, { ...table, minX: 5, maxX: 6 }, [win])).toBe(false);
  });

  it('食卓が照り返さない日の向きを選ぶ。切ると照り返す向きに戻る', () => {
    // カメラが、斜め前の窓のほうを向く部屋。日も斜めに入るので、選んだ日の向きと視線がそろう
    const from = new THREE.Vector3(0, 1.2, 0);
    const w = { ...win, center: new THREE.Vector3(2.4, 1.1, 3.2) };
    const to = w.center.clone();
    const v = to.clone().sub(from).setY(0).normalize();
    const t: Footprint = { ...table, minX: 0.6, maxX: 2.4, minZ: 1, maxZ: 2 };
    const at = (tables: Footprint[]) => sunForInterior(from, to, [w], 0, tables)!;
    const free = at([]);
    expect(tableGlare(free, from, v, t, [w])).toBe(true);
    expect(tableGlare(at([t]), from, v, t, [w])).toBe(false);
    g.__NO_TABLE_GLARE = true;
    expect(at([t]).distanceTo(free)).toBeLessThan(1e-9);
  });
});
