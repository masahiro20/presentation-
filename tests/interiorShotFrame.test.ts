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
import { describe, expect, it } from 'vitest';
import { frameStats, frameStatsUnless, rateFrame, frameSubjects, furnClass, withBoxes, shotCost, resetShotCost, type FrameBox, type FrameGoal, type FrameScene, type RayFn } from '../src/scene/shotFrame';
import { boxInFrame, interiorShots } from '../src/scene/shots';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import type { Footprint } from '../src/scene/furniture';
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
function house(o: { bedroomWindow?: boolean } = {}): BuildingModel {
  const O = rect(0, 0, 10000, 6000);
  const openings: Opening[] = [
    { id: 'w1', wallId: 's', kind: 'window', t0: 5500, t1: 8500, sill: 0, height: 2000 },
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
    const s = shotsOf(house({ bedroomWindow: false })).find((x) => x.id === 'int-bed');
    if (s) {
      expect(s.frame!.win).toBe(0);
      expect(s.caption).not.toMatch(/光|窓/);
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
