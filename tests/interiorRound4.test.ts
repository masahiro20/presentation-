// 内観の質・4 巡目（チケット 44）。どの決まりも、切ると（__NO_…）元の絵に戻って、ここのテストが落ちる:
//  後から届く椅子・素材を待ってから書き出す、届く前でも椅子をよけてカットを選ぶ、鏡と照明を窓の下に収める、
//  縦位置の玄関は戸を真横から見ない、外壁の外側の面も影を落とす（室内だけ）
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadGate } from '../src/scene/loadGate';
import { buildBuilding } from '../src/scene/building';
import { buildFurniture, setFurnitureLighting, setModelsAvailable } from '../src/scene/furniture';
import { chairPeeks, doorTooWide, interiorShots, stairOverDoor } from '../src/scene/shots';
import type { FrameBox, FrameStats } from '../src/scene/shotFrame';
import { keyedRay, shotRayParts } from '../src/scene/shotRay';
import { keepShadowDue, skinShadowSide } from '../src/scene/viewer';
import { exteriorById } from '../src/styles/presets';
import { BUILDER_SPECS } from '../src/styles/spec';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Vec2, Wall } from '../src/core/types';

setModelsAvailable(false);
const g = globalThis as Record<string, unknown>;
const FLAGS = ['LOAD_GATE', 'LATE_MODEL_SKIP', 'MIRROR_UNDER_WINDOW', 'ENTRY_DOOR_FACING', 'SKIN_CAST', 'PROBE_SHADOW', 'CHAIR_PEEK', 'ENTRY_DOOR_WIDE'];
afterEach(() => {
  for (const k of FLAGS) delete g[`__NO_${k}`];
  vi.useRealTimers();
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
const house = (rooms: Room[], walls: Wall[], openings: Opening[], planItems: FurnitureItem[], outline: Vec2[]): BuildingModel =>
  ({
    name: 't',
    floors: [{ level: 1, height: 2900, ceilingHeight: 2400, elevation: 500, outline: [outline], rooms, walls, openings, stairs: [], planItems } as unknown as Floor],
    northAngleDeg: 0,
    report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
  }) as unknown as BuildingModel;
const mat = () => new THREE.MeshBasicMaterial();
/** 材質キーの部品の、床からの高さの範囲（m） */
const heights = (m: BuildingModel, key: string): [number, number] => {
  const root = buildFurniture(m).mb.build(mat);
  const b = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.userData.matKey === key) b.expandByObject(o);
  });
  return [b.min.y - 0.5, b.max.y - 0.5];
};

describe('後から届く部品を待ってから書き出す', () => {
  it('届くまで待つ。待つ間に始まった次の読み込みも待つ', async () => {
    vi.useFakeTimers();
    const gate = new LoadGate(5000);
    expect(gate.open).toBe(true);
    const seen: string[] = [];
    gate.track(new Promise<void>((r) => setTimeout(r, 1000)).then(() => {
      seen.push('素材');
      gate.track(new Promise<void>((r) => setTimeout(r, 1000)).then(() => void seen.push('椅子')));
    }));
    expect(gate.open).toBe(false);
    const done = gate.settle();
    await vi.advanceTimersByTimeAsync(2500);
    expect(await done).toBe(true);
    expect(seen).toEqual(['素材', '椅子']);
    expect(gate.open).toBe(true);
  });

  it('待つ上限は、読み込みを始めてからではなく、実際に待った時間で数える（描画で画面がふさがっていた端末でも、届くまで待つ）', async () => {
    vi.useFakeTimers();
    const gate = new LoadGate(5000);
    let come = () => {};
    gate.track(new Promise<void>((r) => (come = r)));
    // 待ち始める前に、読み込みから 60 秒たっている
    await vi.advanceTimersByTimeAsync(60000);
    expect(gate.open).toBe(false);
    const done = gate.settle();
    // 待っている間にも 1 刻みが 30 秒かかる
    vi.setSystemTime(Date.now() + 30000);
    await vi.advanceTimersByTimeAsync(300);
    come();
    await vi.advanceTimersByTimeAsync(300);
    expect(await done).toBe(true);
  });

  it('読み込めないときは固まらない: 終わらなければ上限で戻り、次の 1 枚からは待たない。失敗はすぐ戻る', async () => {
    vi.useFakeTimers();
    const gate = new LoadGate(5000);
    gate.track(new Promise<void>(() => {}));
    let back = 0;
    const t0 = Date.now();
    const done = gate.settle().then((ok) => {
      back = Date.now() - t0;
      return ok;
    });
    await vi.advanceTimersByTimeAsync(20000);
    expect(await done).toBe(false);
    expect(back).toBeGreaterThanOrEqual(5000);
    expect(back).toBeLessThan(5600);
    expect(gate.open).toBe(true);
    const bad = new LoadGate(5000);
    void bad.track(Promise.reject(new Error('404'))).catch(() => {});
    expect(await bad.settle()).toBe(true);
  });

  it('切ると待たない', () => {
    const gate = new LoadGate(5000);
    gate.track(new Promise<void>(() => {}));
    expect(gate.open).toBe(false);
    off('LOAD_GATE');
    expect(gate.open).toBe(true);
  });
});

describe('カット選びは、椅子が届く前でも後でも同じ', () => {
  const at = new THREE.Vector3(2, 0.5, 0);
  /** 椅子が届いた（loaded）／届いていない家具の光線で、椅子までの距離 */
  const toChair = (loaded: boolean) => {
    const furn = new THREE.Group();
    const far = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3, 3), mat());
    far.position.set(5, 1, 0);
    furn.add(far);
    if (loaded) {
      const pivot = new THREE.Group();
      pivot.userData.model = 'modern_arm_chair_01';
      pivot.position.copy(at);
      pivot.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.6, 0.6), mat()));
      furn.add(pivot);
    }
    furn.updateMatrixWorld(true);
    const k = keyedRay(shotRayParts(furn, 'f'));
    const d = k.ray(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(1, 0, 0), 10);
    k.dispose();
    return d;
  };

  it('椅子が届いても、カットを選ぶ光線は変わらない', () => {
    expect(toChair(false)).toBeCloseTo(4.95, 2);
    expect(toChair(true)).toBeCloseTo(4.95, 2);
    off('LATE_MODEL_SKIP');
    expect(toChair(true)).toBeCloseTo(1.7, 2);
  });
});

describe('洗面の鏡と照明の帯は、背の窓の下に収める', () => {
  const O = rect(0, 0, 2730, 1820);
  const wash = (win: Partial<Opening> | null, washStyle: 'custom' | 'unit' = 'custom') =>
    house([room('w', '洗面', 'washroom', 0, 0, 2730, 1820)], box('w', 0, 0, 2730, 1820), win ? [{ id: 'o', wallId: 'wn', kind: 'window', t0: 500, t1: 2000, sill: 1500, height: 700, windowStyle: 'high', ...win } as Opening] : [], [{ id: 'p1', kind: 'washstand', x: 1365, y: 80, rot: 0, w: 1.8, washStyle, roomId: 'w' } as FurnitureItem], O);
  afterEach(() => setFurnitureLighting({ indirect: true }));

  it('高窓（3D では上端が天井 2.4m にそろい、下端 1.7m）の下に、鏡も照明も収まる', () => {
    const [y0, y1] = heights(wash({}), 'f.mirror');
    expect(y0).toBeCloseTo(1.05, 2);
    expect(y1).toBeCloseTo(1.64, 2);
    expect(heights(wash({}), 'f.white')[1]).toBeLessThan(1.7);
    expect(heights(wash({}, 'unit'), 'f.mirror')[1]).toBeCloseTo(1.64, 2);
    off('MIRROR_UNDER_WINDOW');
    expect(heights(wash({}), 'f.mirror')[1]).toBeCloseTo(1.85, 2);
  });

  it('窓を天井にそろえない仕様では、図面の腰高で見る', () => {
    setFurnitureLighting({ indirect: true, spec: { ...BUILDER_SPECS[0], windows: { ...BUILDER_SPECS[0].windows, headAtCeiling: false } } });
    expect(heights(wash({ sill: 1600 }), 'f.mirror')[1]).toBeCloseTo(1.54, 2);
  });

  it('窓が無い・鏡より上の窓・横に外れた窓では、今までの高さのまま', () => {
    for (const w of [null, { height: 400 }, { t0: 0, t1: 300 }]) expect(heights(wash(w), 'f.mirror')[1]).toBeCloseTo(1.85, 2);
  });
});

describe('室内では外壁の外側の面も影を落とす', () => {
  it('室内だけ両面。屋外は three.js の既定のまま', () => {
    expect(skinShadowSide(false)).toBe(THREE.DoubleSide);
    expect(skinShadowSide(true)).toBeNull();
    off('SKIN_CAST');
    expect(skinShadowSide(false)).toBeNull();
  });
});

describe('家具を隠して描いた影の地図を、絵に残さない', () => {
  it('頼まれていた描き直しだけを、描いたあとに頼み直す', () => {
    const after = (due: boolean) => {
      const map = { needsUpdate: due };
      const restore = keepShadowDue(map);
      map.needsUpdate = false; // 描くと three.js が下ろす
      restore();
      return map.needsUpdate;
    };
    expect(after(true)).toBe(true);
    expect(after(false)).toBe(false);
    off('PROBE_SHADOW');
    expect(after(true)).toBe(false);
  });
});

describe('手前の椅子が、肘掛けだけ縁にのぞく絵を見分ける', () => {
  const chair: FrameBox = { minX: -0.4, maxX: 0.4, minZ: -0.4, maxZ: 0.4, y0: 0, y1: 0.8, cls: 'other', chair: true };
  /** 椅子から d m 離れ、椅子の方から deg° それた向き */
  const peeks = (d: number, deg: number, b: FrameBox = chair) => {
    const a = (deg * Math.PI) / 180;
    return chairPeeks([b], 0, new THREE.Vector3(-d, 1.2, 0), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), -0.03, 56, 16 / 9);
  };

  it('すぐ横でのぞくと当てはまる。離れて全体が写る・画面の外なら当てはまらない', () => {
    expect(peeks(1.2, 35)).toBe(true);
    expect(peeks(4, 0)).toBe(false);
    expect(peeks(1.2, 150)).toBe(false);
    expect(peeks(1.2, 35, { ...chair, chair: undefined })).toBe(false);
    off('CHAIR_PEEK');
    expect(peeks(1.2, 35)).toBe(false);
  });
});

describe('縦位置の玄関は、戸を真横から見ない', () => {
  // 玄関 1.82 × 1.4m の右の壁に戸。ホールは手前（南）へ細長く続き、奥から見ると戸は真横になる
  const O = rect(0, 0, 1820, 5000);
  const m = () =>
    house(
      [room('e', 'エントランス', 'entrance', 0, 0, 1820, 1400), room('h', 'ホール', 'hall', 0, 1400, 1820, 5000)],
      box('w', 0, 0, 1820, 5000),
      [{ id: 'd', wallId: 'we', kind: 'entrance', t0: 250, t1: 1150, sill: 0, height: 2200 } as Opening],
      [],
      O,
    );
  const shot = () => {
    const model = m();
    const { mb, meta } = buildBuilding(model, { exterior: exteriorById('hl-jolypat-grey') });
    const root = mb.build(mat);
    root.updateMatrixWorld(true);
    const k = keyedRay(shotRayParts(root, 'b'));
    const s = interiorShots(model, meta, new Map(), 16 / 9, k.ray).find((x) => x.id === 'int-entry-tall')!;
    k.dispose();
    const e = meta.entrance!;
    const v = s.view.pos.clone().sub(e.pos).setY(0).normalize();
    return { deg: (Math.acos(v.dot(e.outward.clone().negate())) * 180) / Math.PI, floor: s.frame!.floor };
  };

  it('戸の正面から 55° までの所に立ち、土間も写る', () => {
    const s = shot();
    expect(s.deg).toBeLessThanOrEqual(55.5);
    expect(s.floor).toBeGreaterThanOrEqual(0.08);
    off('ENTRY_DOOR_FACING');
    expect(shot().deg).toBeGreaterThan(57);
  });
});

describe('玄関ホールの絵を、戸の大写しでふさがない', () => {
  const st = (o: Partial<FrameStats>) => ({ stairs: 0, open: 0, door: 0, mid: 0.25, sanitary: 0, nearWall: 0, block: 0, wall: 0.45, floor: 0.2, depth: 3.5, cut: 0, ...o }) as FrameStats;

  it('戸が 1/3 をふさぎ、階段も写っている絵だけが対象', () => {
    const wide = st({ door: 0.4, stairs: 0.07 });
    expect(doorTooWide(wide)).toBe(true);
    expect(doorTooWide(st({ door: 0.3, stairs: 0.07 }))).toBe(false);
    expect(doorTooWide(st({ door: 0.4 }))).toBe(false);
    off('ENTRY_DOOR_WIDE');
    expect(doorTooWide(wide)).toBe(false);
  });

  it('階段が今より大きく写り、戸が 1 割以下・壁ばかりでないときだけ替える', () => {
    const old = st({ door: 0.4, stairs: 0.08 });
    expect(stairOverDoor(old, st({ stairs: 0.12 }))).not.toBeNull();
    expect(stairOverDoor(old, st({ stairs: 0.06 }))).toBeNull();
    expect(stairOverDoor(old, st({ stairs: 0.12, door: 0.15 }))).toBeNull();
    expect(stairOverDoor(old, st({ stairs: 0.12, wall: 0.8 }))).toBeNull();
    // 下の縁で家具が切れない方を選ぶ
    expect(stairOverDoor(old, st({ stairs: 0.12 }))!).toBeGreaterThan(stairOverDoor(old, st({ stairs: 0.12, cut: 0.3 }))!);
  });
});
