import { readFileSync } from 'node:fs';
// 画面を固まらせないための決まり（docs/specs/presentation-quality/issues/53-freeze.md）
// 時間は機械の混み方で変わるので、回数と順番で確かめる
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildingModel, Floor, Room } from '../src/core/types';
import { rebuildFloorTracked, workSignature } from '../src/app/rebuildTracked';
import { RegionCut } from '../src/parser/regionCut';
import { buildFurniture, furnitureItems, setModelsAvailable } from '../src/scene/furniture';
import { FENCE_LIMIT, GlFence, type FenceGL } from '../src/scene/glFence';
import { MeshBuilder } from '../src/scene/meshBuilder';
import { inSlices } from '../src/scene/prepareViewer';
import { representatives, ShaderGate } from '../src/scene/shaderGate';
import { StillFrame } from '../src/scene/stillFrame';
import { REST, runNow, runSliced, type Steps } from '../src/core/steps';
import { shapeKeyOf } from '../src/drawings/elevation';
import { PausableRun } from '../src/scene/shots';
import { sunInScene } from '../src/scene/viewer';
import { makeMaterial, materialList } from '../src/styles/textures';

setModelsAvailable(false);
const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['SHADER_GATE', 'STILL_STEPS', 'ITEMS_ONLY', 'OPENED_MEMO']) delete G[`__NO_${k}`];
  vi.restoreAllMocks();
});

/** 頼んだ仕事が終わったかを、テストの側で決められる描画の側 */
const fakeGL = () => {
  const s = { finished: false, fences: 0 };
  const gl: FenceGL = {
    SYNC_GPU_COMMANDS_COMPLETE: 1,
    SYNC_STATUS: 2,
    SIGNALED: 3,
    fenceSync: () => (s.fences++, {} as WebGLSync),
    getSyncParameter: () => (s.finished ? 3 : 0),
    deleteSync: () => {},
    flush: () => {},
  };
  return { s, gl };
};

describe('描画の側が終えたかを、待たずに確かめる', () => {
  it('終わるまでは false。返事の来ない環境でも、上限を過ぎたら先へ進む', () => {
    const { s, gl } = fakeGL();
    const f = new GlFence(gl);
    expect(f.done()).toBe(true);
    f.set(0);
    expect(f.done(10)).toBe(false);
    s.finished = true;
    expect(f.done(20)).toBe(true);
    s.finished = false;
    f.set(0);
    expect(f.done(FENCE_LIMIT + 1)).toBe(true);
  });
});

describe('描く前の準備を、画面を止めずに進める', () => {
  const scene = () => {
    const sc = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const mats = [0, 1, 2, 3].map(() => new THREE.MeshStandardMaterial());
    for (let i = 0; i < 20; i++) sc.add(new THREE.Mesh(geo, mats[i % 4]));
    const hidden = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    hidden.visible = false;
    sc.add(hidden, new THREE.DirectionalLight());
    return sc;
  };
  const setup = () => {
    const { s, gl } = fakeGL();
    const props = new WeakMap<object, Record<string, unknown>>();
    const get = (o: object) => props.get(o) ?? (props.set(o, {}), props.get(o)!);
    /** lateAsk: 何か描いた後に、プログラムへ初めて尋ねた回数（前に描いた物の準備を待って画面が止まる） */
    const log = { compiled: 0, drawn: 0, lateAsk: 0 };
    let id = 0;
    const renderer = {
      getContext: () => gl,
      properties: { get },
      shadowMap: { needsUpdate: false },
      state: { useProgram: () => true },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      initTexture: () => {},
      compile: (bag: THREE.Object3D) =>
        bag.traverse((o) => {
          log.compiled++;
          get((o as THREE.Mesh).material as THREE.Material).currentProgram ??= { id: id++, isReady: () => true, getUniforms: () => void (log.drawn && log.lateAsk++), getAttributes: () => {} };
        }),
      render: (sc: THREE.Scene, cam: THREE.Camera) => sc.traverseVisible((o) => void ((o as THREE.Mesh).isMesh && o.layers.test(cam.layers) && log.drawn++)),
    } as unknown as THREE.WebGLRenderer;
    const target = {} as THREE.WebGLRenderTarget;
    return { s, log, target, gate: new ShaderGate(renderer, new Set(), () => target) };
  };

  it('見えている物のうち、材料の違う代表だけを調べる', () => {
    expect(representatives(scene(), new THREE.PerspectiveCamera())).toHaveLength(4);
  });

  it('描画の側が終えるまでは「まだ」と返し、終わったら 1 回ずつだけ描いて準備を済ませる', () => {
    const t = setup();
    const sc = scene();
    const cam = new THREE.PerspectiveCamera();
    t.gate.prepare(sc, cam, t.target);
    expect(t.gate.ready()).toBe(false);
    for (let i = 0; i < 5; i++) expect(t.gate.ready()).toBe(false);
    expect(t.log.drawn).toBe(0);
    t.s.finished = true;
    for (let i = 0; i < 20 && !t.gate.ready(); i++);
    expect(t.gate.ready()).toBe(true);
    expect(t.log).toEqual({ compiled: 4, drawn: 4, lateAsk: 0 });
    // 準備のための印（レイヤー）は残らない
    sc.traverse((o) => expect(o.layers.mask).toBe(1));
    // もう準備の済んだ場面は、描き直しても待たない
    t.s.finished = false;
    t.gate.prepare(sc, cam, t.target);
    expect(t.gate.ready()).toBe(true);
    expect(t.log.drawn).toBe(4);
  });
});

it('影の種類は、three.js が描く途中で読み替えない物にする（読み替わると、先に組み立てたプログラムが全部やり直しになる）', () => {
  for (const f of ['viewer', 'studio']) {
    const src = readFileSync(new URL(`../src/scene/${f}.ts`, import.meta.url), 'utf8');
    expect(src).toMatch(/shadowMap\.type = THREE\.PCFShadowMap;/);
    expect(src).not.toMatch(/THREE\.PCFSoftShadowMap/);
  }
});

it('夕景と夜景で、太陽の灯りを場面に置く・置かないが変わらない（灯りの数が変わると、プログラムを全部組み立て直す）', () => {
  expect(sunInScene('night', 0)).toBe(sunInScene('evening', 0.4));
  // 日の出前・日没後の太陽は、今までどおり置かない
  expect(sunInScene('morning', 0)).toBe(false);
});

describe('止まった絵を、段ごとに分けて描く', () => {
  const setup = () => {
    const { s, gl } = fakeGL();
    const log: string[] = [];
    const renderer = { getContext: () => gl, getRenderTarget: () => null, setRenderTarget: () => {} } as unknown as THREE.WebGLRenderer;
    const rt = (n: string) => ({ n, width: 8, height: 8 });
    const pass = (n: string, needsSwap: boolean, enabled = true) => ({ enabled, needsSwap, renderToScreen: true, render: (_: unknown, w: { n?: string }, r: { n?: string }) => void log.push(`${n}:${r.n}>${w.n ?? '控え'}`) });
    const composer = {
      passes: [pass('描画', false), pass('陰影', true), pass('休み', true, false), pass('仕上げ', true)],
      readBuffer: rt('A'),
      writeBuffer: rt('B'),
      swapBuffers() {
        [this.readBuffer, this.writeBuffer] = [this.writeBuffer, this.readBuffer];
      },
    };
    const still = new StillFrame(renderer, composer as never);
    (still as unknown as { present: () => void }).present = () => void log.push('写す');
    return { s, log, still };
  };
  const all = ['描画:A>B', '陰影:A>B', '仕上げ:B>控え', '写す'];

  it('1 段ごとに返し、描画の側が終えるまで次の段を頼まない', () => {
    const t = setup();
    t.still.begin();
    expect(t.still.step()).toBe(false);
    expect(t.still.step()).toBe(false);
    expect(t.log).toEqual(all.slice(0, 1));
    t.s.finished = true;
    let n = 0;
    while (!t.still.step()) n++;
    expect(n).toBe(2);
    expect(t.log).toEqual(all);
    expect(t.still.active).toBe(false);
  });

  it('途中でやめたら、画面には写さない', () => {
    const t = setup();
    t.s.finished = true;
    t.still.begin();
    t.still.step();
    t.still.cancel();
    expect(t.still.step()).toBe(false);
    expect(t.log).toEqual(all.slice(0, 1));
  });
});

describe('最初の 3D の下ごしらえ', () => {
  it('決めた時間を超えるたびに画面へ返す。途中で別の画面へ移ったら、続きをやめる', async () => {
    let clock = 0;
    let pauses = 0;
    let done = 0;
    let alive = true;
    const jobs = Array.from({ length: 10 }, () => () => {
      done++;
      clock += 20;
    });
    const pause = async () => void pauses++;
    expect(await inSlices(jobs, () => alive, pause, 30, () => clock)).toBe(true);
    expect([done, pauses]).toEqual([10, 4]);
    done = 0;
    const leave = async () => void (alive = false);
    expect(await inSlices(jobs, () => alive, leave, 30, () => clock)).toBe(false);
    expect(done).toBe(2);
  });

  it('材料の一覧を取り出すだけでは、絵を作らない', () => {
    const spec = { pattern: 'concrete', color: '#888888' } as const;
    let got: THREE.MeshStandardMaterial | null = null;
    const list = materialList(() => void (got = makeMaterial(spec, { side: THREE.DoubleSide })));
    expect(list).toEqual([[spec, { side: THREE.DoubleSide }]]);
    expect(got!.map).toBeNull();
  });
});

const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
/** 居間と寝室の 2 室の階（作り物） */
const floor = (): Floor => {
  const w = (id: string, ax: number, ay: number, bx: number, by: number, exterior = true) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior, outsideSign: exterior ? 1 : undefined });
  const r = (id: string, name: string, type: Room['type'], x0: number, x1: number) => ({ id, name, type, polygon: rect(x0, 0, x1, 4550), labelPos: { x: (x0 + x1) / 2, y: 2275 }, area: ((x1 - x0) * 4550) / 1e6 });
  return {
    level: 1, name: '1F', height: 2900, ceilingHeight: 2500, elevation: 500, outline: rect(0, 0, 9100, 4550), stairs: [], openings: [], planItems: [],
    walls: [w('n', 0, 0, 9100, 0), w('e', 9100, 0, 9100, 4550), w('s', 9100, 4550, 0, 4550), w('w', 0, 4550, 0, 0), w('m', 5460, 0, 5460, 4550, false)],
    rooms: [r('a', 'リビング', 'living', 0, 5460), r('b', '寝室', 'bedroom', 5460, 9100)],
  } as unknown as Floor;
};

describe('方眼で 1 か所直したときの、同じ計算の繰り返しを無くす', () => {
  it('家具の置き場所だけが要るときは、形を作らない。置き場所は同じ', () => {
    const m = { floors: [floor()], northAngleDeg: 0 } as never;
    const box = vi.spyOn(MeshBuilder.prototype, 'box');
    const full = JSON.stringify([...buildFurniture(m).items]);
    expect(full).toContain('bed');
    expect(box.mock.calls.length).toBeGreaterThan(0);
    box.mockClear();
    expect(JSON.stringify([...furnitureItems(m)])).toBe(full);
    expect(box).toHaveBeenCalledTimes(0);
  });

  it('形を変えた最初の作り直しで量る「くせ」は、開いたときの階につき 1 回だけ計算する', () => {
    const base = floor();
    const labels = base.rooms.map((r) => ({ name: r.name, x: r.labelPos.x, y: r.labelPos.y }));
    const opened = { floor: base, labels };
    const run = () => {
      const f = structuredClone(base);
      f.walls[4].a.x = f.walls[4].b.x = 4550;
      RegionCut.floods = 0;
      const parse = vi.spyOn(JSON, 'parse');
      const out = rebuildFloorTracked({ work: { floor: f, labels, removed: [], original: base.rooms }, floors: [f], northAngleDeg: 0, prevSig: workSignature(base, labels), opened });
      const copies = parse.mock.calls.length;
      parse.mockRestore();
      return { text: JSON.stringify(out), copies };
    };
    const first = run();
    const second = run();
    expect(second.text).toBe(first.text);
    expect(first.copies).toBeGreaterThan(0);
    expect(second.copies).toBe(0);
  });
});

describe('長い仕事を、画面へ返しながら行う（図面の作り直し）', () => {
  function* work(log: string[], ready: () => boolean): Steps<string> {
    log.push('描く');
    yield ready;
    log.push('読む');
    yield REST;
    log.push('組む');
    return 'できた';
  }

  it('いちどに行っても、分けて行っても、同じ順で同じ結果になる', async () => {
    const [a, b]: string[][] = [[], []];
    let n = 0;
    let pauses = 0;
    expect(runNow(work(a, () => false))).toBe('できた');
    const pause = async () => void pauses++;
    expect(await runSliced(work(b, () => ++n > 3), () => true, pause, 1e9)).toBe('できた');
    expect(b).toEqual(a);
    // 描画の側が終えるまでは、画面へ返して待つ
    expect(pauses).toBe(3);
  });

  it('途中でやめたら、続きは行わない', async () => {
    const log: string[] = [];
    let alive = true;
    expect(await runSliced(work(log, () => false), () => alive, async () => void (alive = false))).toBeNull();
    expect(log).toEqual(['描く']);
  });

  it('線画の指紋: 形・置き場所・素材の種類・隠し方が変われば変わり、色だけなら変わらない', () => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    m.userData.matKey = 'ext.wall';
    const g = new THREE.Group().add(m);
    const key = () => shapeKeyOf([g], [1]);
    const k0 = key();
    m.material = new THREE.MeshStandardMaterial({ color: '#ff0000' });
    expect(key()).toBe(k0);
    m.position.x = 1;
    const k1 = key();
    m.position.x = 0;
    m.visible = false;
    const k2 = key();
    m.visible = true;
    m.userData.matKey = 'ext.roof';
    const k3 = key();
    expect(new Set([k0, k1, k2, k3, shapeKeyOf([g], [2])]).size).toBe(5);
  });
});

describe('カット選びを、途中で止めて続けられる', () => {
  it('1 つは必ず進め、時間を使い切っていたら次の前で止める。止めない設定では最後まで行う', () => {
    let clock = 0;
    const run = new PausableRun(40, () => clock);
    run.resume(true);
    run.check();
    clock = 30;
    run.check();
    clock = 50;
    expect(() => run.check()).toThrow();
    run.resume(true);
    expect(() => run.check()).not.toThrow();
    run.resume(false);
    clock = 1e6;
    run.check();
    expect(() => run.check()).not.toThrow();
  });

  it('何度止めて続けても、1 回で選んだときと同じカットになり、部屋の採点はやり直さない', async () => {
    const { interiorShots, SHOT_PAUSE } = await import('../src/scene/shots');
    const { buildBuilding } = await import('../src/scene/building');
    const { exteriorById } = await import('../src/styles/presets');
    const P = (x: number, y: number) => ({ x, y });
    const rm = (id: string, name: string, type: Room['type'], x0: number, x1: number): Room => ({ id, name, type, polygon: [P(x0, 0), P(x1, 0), P(x1, 4000), P(x0, 4000)], labelPos: P((x0 + x1) / 2, 2000), area: ((x1 - x0) * 4000) / 1e6 }) as Room;
    const wl = (id: string, a: { x: number; y: number }, b: { x: number; y: number }, exterior = true) => ({ id, a, b, thickness: exterior ? 150 : 120, exterior, ...(exterior ? { outsideSign: 1 as const } : {}) });
    const fl = {
      level: 1,
      height: 2900,
      ceilingHeight: 2400,
      elevation: 500,
      rooms: [rm('l', 'LDK', 'ldk', 0, 6000), rm('b', '寝室', 'bedroom', 6000, 10000), rm('k', '子供室', 'kids', 10000, 13000)],
      walls: [wl('n', P(0, 0), P(13000, 0)), wl('e', P(13000, 0), P(13000, 4000)), wl('s', P(13000, 4000), P(0, 4000)), wl('w', P(0, 4000), P(0, 0)), wl('p', P(6000, 0), P(6000, 4000), false), wl('q', P(10000, 0), P(10000, 4000), false)],
      openings: [{ id: 'o', wallId: 's', kind: 'window', t0: 8000, t1: 11000, sill: 0, height: 2000 }],
      furniture: [],
      stairs: [],
      planItems: [],
      outline: [[P(0, 0), P(13000, 0), P(13000, 4000), P(0, 4000)]],
    } as unknown as Floor;
    const model = { name: 't', floors: [fl], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } } as unknown as BuildingModel;
    const { mb, meta } = buildBuilding(model, { exterior: exteriorById('hl-jolypat-grey') });
    mb.build(() => new THREE.MeshBasicMaterial());
    const occ = buildFurniture(model).occupancy;
    const whole = interiorShots(model, meta, occ);
    // 時計が止まらず進む: 1 つ進めるたびに止まる
    let clock = 0;
    const run = new PausableRun(1, () => (clock += 10));
    let pauses = 0;
    for (;;) {
      run.resume(true);
      try {
        expect(JSON.stringify(interiorShots(model, meta, occ, undefined, undefined, undefined, run))).toBe(JSON.stringify(whole));
        break;
      } catch (e) {
        if (e !== SHOT_PAUSE) throw e;
        if (++pauses > 2000) throw new Error('進んでいない');
      }
    }
    expect(whole.length).toBeGreaterThan(2);
    expect(pauses).toBeGreaterThan(1);
  });
});
