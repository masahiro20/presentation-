// 内観の質・3 巡目（チケット 41）。どの決まりも、切ると（__NO_…）元の絵に戻って、ここのテストが落ちる:
//  鏡に部屋が映る（書き出す 1 枚だけ）、鏡の面が平ら、上の階の床に下の階の壁の天端が出ない、並んだベッドの枕、
//  下足入れは壁を背にする、図面に洗濯機のある家に洗濯機を足さない、空き部屋をカットにしない、小さな個室の縦位置の 1 枚、影の漏れ
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { beginPlanarMirror, mirroredCamera, mirrorPlanesInView, planarMirrorUniforms } from '../src/scene/planarMirror';
import { buildBuilding, underUpperRoom } from '../src/scene/building';
import { buildFurniture, setModelsAvailable, type Footprint } from '../src/scene/furniture';
import { entryTallBonus, interiorShots, PORTRAIT_ASPECT } from '../src/scene/shots';
import type { FrameStats } from '../src/scene/shotFrame';
import { keyedRay, shotRayParts } from '../src/scene/shotRay';
import { sunShadowBias } from '../src/scene/viewer';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';

setModelsAvailable(false);
const g = globalThis as Record<string, unknown>;
const FLAGS = ['MIRROR_ON_WINDOW', 'PLANAR_MIRROR', 'MIRROR_FLAT', 'WALL_UNDER_FLOOR', 'BED_PILLOW', 'SHOE_BACKED', 'WASHER_ONE_HOUSE', 'BARE_ROOM_SKIP', 'SMALL_ROOM_TALL', 'ENTRY_TALL_MID', 'INDOOR_SHADOW_BIAS'];
afterEach(() => {
  for (const k of FLAGS) delete g[`__NO_${k}`];
});
const off = (k: string) => {
  g[`__NO_${k}`] = true;
};

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({ id, name, type, polygon: rect(x0, y0, x1, y1), labelPos: P((x0 + x1) / 2, (y0 + y1) / 2), area: ((x1 - x0) * (y1 - y0)) / 1e6 }) as Room;
const wall = (id: string, a: Vec2, b: Vec2, exterior = true): Wall => ({ id, a, b, thickness: exterior ? 150 : 120, exterior, ...(exterior ? { outsideSign: 1 as const } : {}) });
const box = (p: string, x0: number, y0: number, x1: number, y1: number): Wall[] => {
  const o = rect(x0, y0, x1, y1);
  return ['n', 'e', 's', 'w'].map((k, i) => wall(p + k, o[i], o[(i + 1) % 4]));
};
const floor = (level: number, rooms: Room[], walls: Wall[], openings: Opening[] = [], planItems: FurnitureItem[] = [], outline: Vec2[][] = []): Floor =>
  ({ level, height: 2900, ceilingHeight: 2400, elevation: 500 + (level - 1) * 2900, outline, rooms, walls, openings, stairs: [], planItems }) as unknown as Floor;
const house = (...floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } }) as unknown as BuildingModel;
const itemsOf = (m: BuildingModel) => [...buildFurniture(m).items.values()].flat();
/** 材質キーの三角形の頂点（9 個ずつ） */
const trianglesOf = (m: BuildingModel, key: string): THREE.Vector3[][] => {
  const root = buildFurniture(m).mb.build(() => new THREE.MeshBasicMaterial());
  const out: THREE.Vector3[][] = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.matKey !== key) return;
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i += 3) out.push([0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pos, i + k)));
  });
  return out;
};

describe('洗面の鏡に部屋が映る', () => {
  /** z = 0 の壁に、+z を向いた 2m × 1m の鏡 */
  const mirrorRoot = (z = 0, ry = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 1), new THREE.MeshBasicMaterial());
    m.userData.matKey = 'f.mirror';
    m.position.set(0, 1.5, z);
    m.rotation.y = ry;
    return new THREE.Group().add(m);
  };
  const cam = (x: number, z: number, tx = 0, tz = 0) => {
    const c = new THREE.PerspectiveCamera(60, 0.75, 0.05, 100);
    c.position.set(x, 1.4, z);
    c.lookAt(tx, 1.4, tz);
    c.updateMatrixWorld();
    c.updateProjectionMatrix();
    return c;
  };
  const seen = () => false;

  it('カメラの側を向いた、画面に入る鏡の面を見つける。裏・画面の外・壁の向こうの鏡は見ない', () => {
    const top = mirrorPlanesInView(mirrorRoot(), cam(0.5, 2), seen);
    expect(top.length).toBe(1);
    expect(top[0].plane.normal.z).toBeCloseTo(1, 5);
    expect(mirrorPlanesInView(mirrorRoot(0, Math.PI), cam(0.5, 2), seen)).toEqual([]);
    expect(mirrorPlanesInView(mirrorRoot(), cam(0.5, 2, 0.5, 5), seen)).toEqual([]);
    expect(mirrorPlanesInView(mirrorRoot(), cam(0.5, 2), () => true)).toEqual([]);
  });

  it('同じ平面の鏡（2 連の丸い鏡）は 1 面にまとめ、大きく写る面を先にする', () => {
    const root = new THREE.Group().add(mirrorRoot(), mirrorRoot(-3));
    root.children[0].position.x = -0.6;
    const twin = mirrorRoot();
    twin.position.x = 0.6;
    root.add(twin);
    const top = mirrorPlanesInView(root, cam(0, 2.5), seen);
    expect(top.length).toBe(2);
    expect(top[0].plane.constant).toBeCloseTo(0, 5);
  });

  it('鏡の面の点に貼る絵の座標は、そこに映る物を折り返したカメラで見た位置と同じ（あおり補正のずらしも）', () => {
    const c = cam(0.7, 2, 0.2);
    c.projectionMatrix.elements[9] = 0.3; // レンズの縦ずらし
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const out = new THREE.PerspectiveCamera();
    const M = new THREE.Matrix4();
    mirroredCamera(c, plane, out, M);
    const thing = new THREE.Vector3(-0.6, 1.9, 3); // 部屋の中の物
    const image = new THREE.Vector3(-0.6, 1.9, -3); // 鏡の中の像
    const t = 2 / (2 + 3);
    const onMirror = c.position.clone().lerp(image, t);
    expect(onMirror.z).toBeCloseTo(0, 6);
    const uv = new THREE.Vector4(onMirror.x, onMirror.y, onMirror.z, 1).applyMatrix4(M);
    const q = thing.clone().project(out);
    expect(uv.x / uv.w).toBeCloseTo(q.x / 2 + 0.5, 5);
    expect(uv.y / uv.w).toBeCloseTo(q.y / 2 + 0.5, 5);
    // 鏡の裏（隣の部屋）の物は、手前の切り口で落ちる。部屋の中の物は残る
    expect(new THREE.Vector3(0, 1.5, -0.5).project(out).z).toBeLessThan(-1);
    expect(q.z).toBeGreaterThan(-1);
    expect(q.z).toBeLessThan(1);
  });

  it('鏡が写るときだけ 1 回描く。写らない・切ったときは描かない（重さを増やさない）', () => {
    let n = 0;
    const renderer = { getRenderTarget: () => null, setRenderTarget: () => {}, clear: () => {}, render: () => n++ } as unknown as THREE.WebGLRenderer;
    const run = (c: THREE.PerspectiveCamera) => beginPlanarMirror(renderer, new THREE.Scene(), c, mirrorRoot(), seen, { w: 900, h: 1200 });
    expect(run(cam(0.5, 2))).not.toBeNull();
    expect(n).toBe(1);
    expect(planarMirrorUniforms.planarMirrorOn.value).toBe(1);
    expect(run(cam(0.5, 2, 0.5, 5))).toBeNull();
    off('PLANAR_MIRROR');
    expect(run(cam(0.5, 2))).toBeNull();
    expect(n).toBe(1);
    planarMirrorUniforms.planarMirrorOn.value = 0;
  });

  it('丸い鏡の面は 1 枚の平面（浅い円すいだと、映る絵がくさび形に割れる）', () => {
    const wash = () => house(floor(1, [room('w', '洗面', 'washroom', 0, 0, 2730, 1820)], box('w', 0, 0, 2730, 1820), [], [{ id: 'p1', kind: 'washstand', x: 1365, y: 80, rot: 0, w: 0.9, roomId: 'w' } as FurnitureItem]));
    // 手前を向いた面（法線が +z）の、奥行きのばらつき
    const spread = () => {
      const zs = trianglesOf(wash(), 'f.mirror')
        .filter(([a, b, c]) => b.clone().sub(a).cross(c.clone().sub(a)).normalize().z ** 2 > 0.8)
        .flat()
        .map((v) => v.z);
      expect(zs.length).toBeGreaterThan(0);
      return Math.max(...zs) - Math.min(...zs);
    };
    expect(spread()).toBeLessThan(1e-4);
    off('MIRROR_FLAT');
    expect(spread()).toBeGreaterThan(0.003);
  });
});

describe('上の階の床に、下の階の外壁の天端が出ない', () => {
  // 1 階は 6m × 5m、2 階は南へ 1m 張り出す。1 階の南の外壁（y = 5000）が、2 階の寝室の真下を通る
  const m = () => house(floor(1, [room('a', 'LDK', 'ldk', 0, 0, 6000, 5000)], box('a', 0, 0, 6000, 5000), [], [], [rect(0, 0, 6000, 5000)]), floor(2, [room('b', '寝室', 'bedroom', 0, 0, 6000, 6000)], box('b', 0, 0, 6000, 6000), [], [], [rect(0, 0, 6000, 6000)]));
  const topOf = () => {
    const x = m();
    const root = buildBuilding(x, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
    let top = -Infinity;
    // 2 階の部屋の中（縁から 0.3m より内側）で、床の高さ（3.4m）の近くにある上向きの面
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !/^ext\.(wall|accent)/.test(String(mesh.userData.matKey))) return;
      const pos = mesh.geometry.getAttribute('position');
      const nor = mesh.geometry.getAttribute('normal');
      for (let i = 0; i < pos.count; i++) if (nor.getY(i) > 0.9 && pos.getX(i) > 0.3 && pos.getX(i) < 5.7 && pos.getZ(i) > 4.5 && pos.getZ(i) < 5.5 && pos.getY(i) < 3.5) top = Math.max(top, pos.getY(i));
    });
    return top;
  };
  it('張り出した部屋の下を通る壁だけを下げる。外周のそろった壁は今までどおり', () => {
    const x = m();
    const f = x.floors[0];
    expect(underUpperRoom(x, f, f.walls.find((w) => w.id === 'as')!)).toBe(true);
    expect(underUpperRoom(x, f, f.walls.find((w) => w.id === 'an')!)).toBe(false);
    expect(topOf()).toBeLessThan(3.4 - 0.004);
    off('WALL_UNDER_FLOOR');
    expect(underUpperRoom(x, f, f.walls.find((w) => w.id === 'as')!)).toBe(false);
  });
});

describe('ベッドの枕', () => {
  const bedroom = (xs: number[]) => house(floor(1, [room('b', '寝室', 'bedroom', 0, 0, 5000, 4000)], box('b', 0, 0, 5000, 4000), [], xs.map((x, i) => ({ id: `p${i}`, kind: 'bed', x, y: 80, rot: 0, w: 1.37, roomId: 'b' }) as FurnitureItem)));
  /** 枕の数: マットレスの上に立った白い布のかたまり（横の位置で分ける） */
  const pillows = (m: BuildingModel) => {
    const spans = trianglesOf(m, 'f.bedding')
      .filter((t) => t.every((v) => v.y > 0.5 + 0.62))
      .map((t) => [Math.min(...t.map((v) => v.x)), Math.max(...t.map((v) => v.x))])
      .sort((a, b) => a[0] - b[0]);
    let n = 0;
    let end = -Infinity;
    for (const [a, b] of spans) {
      if (a > end + 0.01) n++;
      end = Math.max(end, b);
    }
    return n;
  };
  it('広いベッド 1 台は枕 2 つ。くっつけて並べた 2 台は 1 台に 1 つずつ（4 つ並べない）', () => {
    expect(pillows(bedroom([2500]))).toBe(2);
    expect(pillows(bedroom([1500, 2915]))).toBe(2);
    off('BED_PILLOW');
    expect(pillows(bedroom([1500, 2915]))).toBe(4);
  });
  it('離して置いた 2 台は、それぞれ 2 つのまま', () => {
    expect(pillows(bedroom([1000, 3900]))).toBe(4);
  });
});

describe('図面に無い物・浮いた物を置かない', () => {
  it('下足入れは、背に壁のある辺だけ（ホールとの境のまん中に浮かせない）', () => {
    // 玄関 1.8 × 1.8m。西（ホールの側）は壁が無い。東は玄関戸、北と南は床までの窓でふさがる
    const door = (id: string, wallId: string, kind: Opening['kind'] = 'door'): Opening => ({ id, wallId, kind, t0: 400, t1: 1300, sill: 0, height: 2000 }) as Opening;
    const m = () =>
      house(
        floor(
          1,
          [room('g', '玄関', 'entrance', 2000, 0, 3800, 1800), room('h', 'ホール', 'hall', 0, 0, 2000, 1800)],
          [wall('n', P(2000, 0), P(3800, 0)), wall('e', P(3800, 0), P(3800, 1800)), wall('s', P(3800, 1800), P(2000, 1800))],
          [door('d1', 'n', 'window'), door('d2', 'e', 'entrance'), door('d3', 's', 'window')],
        ),
      );
    expect(itemsOf(m()).filter((i) => i.kind === 'shoeCabinet')).toEqual([]);
    off('SHOE_BACKED');
    expect(itemsOf(m()).filter((i) => i.kind === 'shoeCabinet').length).toBe(1);
  });

  it('どこかの階の図面に洗濯機があれば、ほかの階の洗面に洗濯機を足さない', () => {
    const wash = (level: number, items: FurnitureItem[]) => floor(level, [room(`w${level}`, '洗面脱衣室', 'washroom', 0, 0, 2730, 2730)], box(`w${level}`, 0, 0, 2730, 2730), [], items);
    const drawn = { id: 'p1', kind: 'washer', x: 1300, y: 80, rot: 0, roomId: 'w1' } as FurnitureItem;
    const washers = (m: BuildingModel) => itemsOf(m).filter((i) => i.kind === 'washer').map((i) => i.roomId);
    expect(washers(house(wash(1, [drawn]), wash(2, [])))).toEqual(['w1']);
    // どの階にも描いていなければ、1 邸に 1 台だけ足す
    expect(washers(house(wash(1, []), wash(2, [])))).toEqual(['w1']);
    off('WASHER_ONE_HOUSE');
    expect(washers(house(wash(1, [drawn]), wash(2, [])))).toEqual(['w1', 'w2']);
  });
});

describe('内観のカット', () => {
  const win = (id: string, wallId: string, t0: number, t1: number, sill = 800): Opening => ({ id, wallId, kind: 'window', t0, t1, sill, height: 2000 - sill }) as Opening;
  const shotsOf = (m: BuildingModel, occ: Map<string, Footprint[]>) => {
    const { mb, meta } = buildBuilding(m, { exterior: exteriorById('hl-jolypat-grey') });
    const mat = () => new THREE.MeshBasicMaterial();
    const furn = new THREE.Group();
    for (const o of [...occ.values()].flat()) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(o.maxX - o.minX, o.maxY, o.maxZ - o.minZ), mat());
      mesh.position.set((o.minX + o.maxX) / 2, 0.5 + o.maxY / 2, (o.minZ + o.maxZ) / 2);
      mesh.userData.matKey = o.key;
      furn.add(mesh);
    }
    const root = mb.build(mat);
    root.updateMatrixWorld(true);
    furn.updateMatrixWorld(true);
    const k = keyedRay([...shotRayParts(root, 'b'), ...shotRayParts(furn, 'f')]);
    try {
      return interiorShots(m, meta, occ, 16 / 9, k.ray);
    } finally {
      k.dispose();
    }
  };
  const fp = (minX: number, maxX: number, minZ: number, maxZ: number, maxY: number, key: string): Footprint => ({ minX, maxX, minZ, maxZ, maxY, baseY: 0.5, key }) as Footprint;

  it('家具の写らない空き部屋（音楽室・ジム）は、カットにしない。家具を描かない設定の家では今までどおり', () => {
    const O = rect(0, 0, 5000, 4000);
    const m = house(floor(1, [room('gym', 'ジム', 'other', 0, 0, 5000, 4000), room('x', '納戸', 'storage', 5000, 0, 7000, 4000)], [...box('g', 0, 0, 7000, 4000), wall('p', P(5000, 0), P(5000, 4000), false)], [win('w', 'gs', 2800, 6200, 0)], [], [O]));
    const store = new Map([['x', [fp(5.2, 5.8, 0.2, 1.5, 0.9, 'f.wood')]]]);
    expect(shotsOf(m, store).map((s) => s.id)).not.toContain('int-gym');
    expect(shotsOf(m, new Map()).map((s) => s.id)).toContain('int-gym');
    off('BARE_ROOM_SKIP');
    expect(shotsOf(m, store).map((s) => s.id)).toContain('int-gym');
  });

  it('横長では撮れない小さな個室を、縦位置で 1 枚。窓とベッドが写り、題は室名', () => {
    // 2.73 × 2.73m。北の壁ぎわにベッド（幅 0.95・長さ 1.95m）、その上に窓
    const m = house(floor(1, [room('k', '子供室', 'kids', 0, 0, 2730, 2730)], box('k', 0, 0, 2730, 2730), [win('w', 'kn', 700, 2300)], [], [rect(0, 0, 2730, 2730)]));
    const occ = new Map([['k', [fp(0.15, 2.1, 0.15, 1.05, 0.5, 'f.bedding')]]]);
    const s = shotsOf(m, occ).filter((x) => x.roomId === 'k');
    expect(s.length).toBe(1);
    expect(s[0].portrait).toBe(true);
    expect(s[0].title).toBe('内観パース（子供室）');
    expect(s[0].frame!.win).toBeGreaterThanOrEqual(0.045);
    expect(s[0].frame!.bed).toBeGreaterThanOrEqual(0.07);
    expect(PORTRAIT_ASPECT).toBe(0.75);
    off('SMALL_ROOM_TALL');
    expect(shotsOf(m, occ).filter((x) => x.roomId === 'k')).toEqual([]);
  });

  it('縦位置の玄関: 片側の 1/3 が壁で埋まる窮屈な向きを引く', () => {
    const st = { door: 0.1, floor: 0.15, block: 0, foreAll: 0, glass: 0, nearWall: 0, wood: 0, seat: 0, wall: 0.4 } as FrameStats;
    const open = entryTallBonus({ ...st, sideWall: 0.2 });
    const tight = entryTallBonus({ ...st, sideWall: 0.9 });
    expect(open - tight).toBeCloseTo(0.6, 5);
    off('ENTRY_TALL_MID');
    expect(entryTallBonus({ ...st, sideWall: 0.9 })).toBeCloseTo(entryTallBonus({ ...st, sideWall: 0.2 }), 5);
  });
});

describe('室内の影の漏れ', () => {
  it('室内では影のずらしを 1cm 未満（奥行き 200m）にして、入隅の白い筋を消す。屋外は今までどおり', () => {
    expect(Math.abs(sunShadowBias(false)) * 200).toBeLessThan(0.01);
    expect(sunShadowBias(true)).toBe(-0.0002);
    off('INDOOR_SHADOW_BIAS');
    expect(sunShadowBias(false)).toBe(-0.0002);
  });
});
