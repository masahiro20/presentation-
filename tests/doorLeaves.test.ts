// 戸の記号の形から板の形を読む（くの字 = 折れ戸、向かい合う円弧 = 両開き・親子）と、その形を 3D・平面図へ渡す決まり
// 図面の形は合成: 壁は y = 0 の横の壁（厚さ 120）。+n（下向き = y が増える向き）が部屋の側
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyDoorLeaves, detectChevrons, hasCrossTick, quarterArcs, readLeaf } from '../src/parser/doorLeaves';
import { doorReach, foldPanelsOf, FOLD_ANGLE, leafOf, leafPanels, leafSymbol } from '../src/core/doorLeaf';
import { flipHinge, openingLabel, openingSummary, applyOpeningKind, setDoorLeaf } from '../src/core/openings';
import { leafDoorParts } from '../src/scene/doorLeaves3d';
import type { Arc, Seg } from '../src/parser/walls';
import type { Opening, Vec2, Wall } from '../src/core/types';

const seg = (ax: number, ay: number, bx: number, by: number, extra: Partial<Seg> = {}): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.4, dashed: false, source: 'stroke', ...extra });
/** 中心 c・半径 r の 1/4 円（角度 a0 → a0 + 90°。度）をベジェ 1 本で */
const quarter = (cx: number, cy: number, r: number, a0deg: number): Arc => {
  const k = 0.5523;
  const a0 = (a0deg * Math.PI) / 180;
  const a1 = a0 + Math.PI / 2;
  const p = (a: number): Vec2 => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  const t = (a: number): Vec2 => ({ x: -Math.sin(a), y: Math.cos(a) });
  const p0 = p(a0);
  const p3 = p(a1);
  return { p0, p1: { x: p0.x + t(a0).x * r * k, y: p0.y + t(a0).y * r * k }, p2: { x: p3.x - t(a1).x * r * k, y: p3.y - t(a1).y * r * k }, p3 };
};
const wall = (len = 4000): Wall => ({ id: 'W1', a: { x: 0, y: 0 }, b: { x: len, y: 0 }, thickness: 120, exterior: false });
const op = (kind: Opening['kind'], t0: number, t1: number, extra: Partial<Opening> = {}): Opening => ({ id: 'W1-O1', wallId: 'W1', kind, t0, t1, sill: 0, height: 2000, confidence: 0.75, ...extra });
/** 足が (x0, 0) と (x0 + 2·p·cos75°, 0)、頂点が壁から side の側へ離れた「くの字」（板の幅 p） */
const chevron = (x0: number, p: number, side: 1 | -1 = 1): Seg[] => {
  const c = Math.cos(FOLD_ANGLE) * p;
  const s = Math.sin(FOLD_ANGLE) * p * side;
  return [seg(x0, 0, x0 + c, s), seg(x0 + c, s, x0 + 2 * c, 0)];
};

describe('くの字（折れ戸の記号）を拾う', () => {
  it('同じ長さの線 2 本が頂点を共有していれば、くの字', () => {
    const cv = detectChevrons(chevron(1000, 360));
    expect(cv).toHaveLength(1);
    expect(Math.round(cv[0].leg)).toBe(360);
    expect(Math.round(cv[0].apex.y)).toBe(Math.round(Math.sin(FOLD_ANGLE) * 360));
  });
  it('矢印の先（頂点から軸の線が出る）・長さの違う線は、くの字にしない', () => {
    const arrow = [...chevron(1000, 200), seg(1000 + Math.cos(FOLD_ANGLE) * 200, Math.sin(FOLD_ANGLE) * 200, 1000 + Math.cos(FOLD_ANGLE) * 200, -1200)];
    expect(detectChevrons(arrow)).toHaveLength(0);
    expect(detectChevrons([seg(0, 0, 100, 350), seg(100, 350, 150, 100), seg(2000, 0, 2100, 600), seg(2100, 600, 2130, 420)])).toHaveLength(0);
  });
  it('開けた形を破線で描いた折れ戸も拾う（dashedFolds.ts）。切り替えを入れると、破線は見ない', () => {
    const dashed = chevron(1000, 360).map((s) => ({ ...s, dashed: true }));
    expect(detectChevrons(dashed)).toHaveLength(1);
    const g = globalThis as { __NO_DASHED_FOLD?: boolean };
    g.__NO_DASHED_FOLD = true;
    expect(detectChevrons([...dashed])).toHaveLength(0);
    delete g.__NO_DASHED_FOLD;
  });
});

describe('開口に付いた記号から板の形を読む', () => {
  it('片側のくの字 1 つ = その側へ畳む 2 枚の折れ戸（引戸と読まれていた開口を折れ戸にする）', () => {
    const o = op('sliding', 1000, 1730);
    const n = applyDoorLeaves({ walls: [wall()], openings: [o], segs: chevron(1020, 345), arcs: [] });
    expect(n).toBe(1);
    expect(o.kind).toBe('door');
    expect(o.leaf).toBe('fold');
    expect(o.foldPanels).toEqual([2, 0]);
    expect(o.hingeAtStart).toBe(true);
    expect(o.swingSide).toBe(1);
  });
  it('終点側のくの字は終点側へ畳む。頂点が反対の面なら板も反対の面へ出る', () => {
    const o = op('sliding', 1000, 1800);
    applyDoorLeaves({ walls: [wall()], openings: [o], segs: chevron(1800 - 2 * Math.cos(FOLD_ANGLE) * 380 - 20, 380, -1), arcs: [] });
    expect(o.foldPanels).toEqual([0, 2]);
    expect(o.hingeAtStart).toBe(false);
    expect(o.swingSide).toBe(-1);
  });
  it('両端に 1 つずつ = 両側へ 2 枚ずつ。片側に 2 つ並べば 4 枚', () => {
    const p = 380;
    const c2 = 2 * Math.cos(FOLD_ANGLE) * p;
    const pair = op('sliding', 1000, 2550);
    applyDoorLeaves({ walls: [wall()], openings: [pair], segs: [...chevron(1010, p), ...chevron(2540 - c2, p)], arcs: [] });
    expect(pair.foldPanels).toEqual([2, 2]);
    const six = op('open', 500, 3000);
    applyDoorLeaves({ walls: [wall()], openings: [six], segs: [...chevron(510, 410), ...chevron(510 + 2 * Math.cos(FOLD_ANGLE) * 410, 410), ...chevron(2990 - 2 * Math.cos(FOLD_ANGLE) * 410, 410)], arcs: [] });
    expect(six.kind).toBe('door');
    expect(six.foldPanels).toEqual([4, 2]);
  });
  it('板の幅の合計が開口の幅に合わないくの字（別の物の線）・開口から外れたくの字は使わない', () => {
    const o = op('sliding', 1000, 2600);
    applyDoorLeaves({ walls: [wall()], openings: [o], segs: chevron(1020, 300), arcs: [] });
    expect(o.kind).toBe('sliding');
    const far = op('sliding', 1000, 1730);
    applyDoorLeaves({ walls: [wall()], openings: [far], segs: chevron(2200, 345), arcs: [] });
    expect(far.kind).toBe('sliding');
  });
  it('円弧で読めた片開き・外壁の窓・屋外に面した開口は、くの字があっても変えない。切り替えで元の読み方に戻せる', () => {
    const door = op('door', 1000, 1730, { hingeAtStart: false, swingSide: -1, confidence: 0.95 });
    const win = op('window', 1000, 1730);
    const gate = op('open', 1000, 1730);
    applyDoorLeaves({ walls: [wall()], openings: [door], segs: chevron(1020, 345), arcs: [] });
    applyDoorLeaves({ walls: [{ ...wall(), exterior: true }], openings: [win], segs: chevron(1020, 345), arcs: [] });
    applyDoorLeaves({ walls: [wall()], openings: [gate], segs: chevron(1020, 345), arcs: [], outdoorAt: (p) => p.y < 0 });
    expect([door.kind, door.leaf, door.hingeAtStart, door.swingSide]).toEqual(['door', undefined, false, -1]);
    expect(win.kind).toBe('window');
    expect(gate.kind).toBe('open');
    const o = op('sliding', 1000, 1730);
    (globalThis as { __NO_DOOR_LEAVES?: boolean }).__NO_DOOR_LEAVES = true;
    try {
      expect(applyDoorLeaves({ walls: [wall()], openings: [o], segs: chevron(1020, 345), arcs: [] })).toBe(0);
    } finally {
      delete (globalThis as { __NO_DOOR_LEAVES?: boolean }).__NO_DOOR_LEAVES;
    }
    expect(o.kind).toBe('sliding');
  });
  it('開口の両端を吊元にした、向かい合う同じ大きさの円弧 = 両開き（板 1 枚が 400 未満でも読む）', () => {
    // 吊元 (1040, 0) と (1760, 0)、半径 360。+y の側へ開く
    const arcs = [quarter(1040, 0, 360, 0), quarter(1760, 0, 360, 90)];
    expect(quarterArcs(arcs)).toHaveLength(2);
    const o = op('sliding', 1000, 1800);
    applyDoorLeaves({ walls: [wall()], openings: [o], segs: [], arcs });
    expect([o.kind, o.leaf, o.swingSide]).toEqual(['door', 'double', 1]);
    // 幅を足して板 1 枚の開き戸になっていた戸も両開きに（吊元・開く向きはそのまま）
    const merged = op('door', 1000, 1800, { hingeAtStart: true, swingSide: 1, confidence: 0.95 });
    applyDoorLeaves({ walls: [wall()], openings: [merged], segs: [], arcs });
    expect([merged.kind, merged.leaf, merged.hingeAtStart]).toEqual(['door', 'double', true]);
  });
  it('大小の円弧 = 親子（大きい方が吊元の側、子扉の幅を持つ）', () => {
    const arcs = [quarter(1000, 0, 800, 0), quarter(2200, 0, 400, 90)];
    const o = op('entrance', 1000, 2200, { hingeAtStart: true, swingSide: 1 });
    applyDoorLeaves({ walls: [wall()], openings: [o], segs: [], arcs });
    expect([o.kind, o.leaf, o.hingeAtStart]).toEqual(['entrance', 'oyako', true]);
    expect(o.subLeaf).toBe(400);
  });
  it('親の板だけが開口として読めていた親子ドアは、子扉の円弧まで開口を広げる（隣の開口に掛かるなら広げない）', () => {
    const arcs = [quarter(1000, 0, 800, 0), quarter(2200, 0, 400, 90)];
    const r = readLeaf(wall(), 1000, 1800, [], quarterArcs(arcs));
    expect(r?.leaf).toBe('oyako');
    expect(r?.extend).toEqual({ t0: 1000, t1: 2200 });
    const o = op('entrance', 1000, 1800, { hingeAtStart: true, swingSide: 1 });
    applyDoorLeaves({ walls: [wall()], openings: [o], segs: [], arcs });
    expect([o.t0, o.t1, o.leaf, o.subLeaf]).toEqual([1000, 2200, 'oyako', 400]);
    const o2 = op('entrance', 1000, 1800, { hingeAtStart: true, swingSide: 1 });
    const next = op('window', 2100, 2900, { id: 'W1-O2' });
    applyDoorLeaves({ walls: [wall()], openings: [o2, next], segs: [], arcs });
    expect([o2.t0, o2.t1, o2.leaf]).toEqual([1000, 1800, undefined]);
  });
  it('円弧 1 つ（片開き）・向きの合わない円弧は、両開きにしない', () => {
    const one = op('door', 1000, 1800, { hingeAtStart: true, swingSide: 1 });
    applyDoorLeaves({ walls: [wall()], openings: [one], segs: [], arcs: [quarter(1000, 0, 800, 0)] });
    expect(one.leaf).toBeUndefined();
    // 片方は +y、片方は −y へ開く 2 枚（別々の戸）
    const two = op('sliding', 1000, 1800);
    applyDoorLeaves({ walls: [wall()], openings: [two], segs: [], arcs: [quarter(1040, 0, 360, 0), quarter(1760, 0, 360, 180)] });
    expect(two.kind).toBe('sliding');
  });
});

describe('引違い戸の真ん中を横切る線（丸の付かない通り口の印）', () => {
  const a = { x: 0, y: 0 };
  const u = { x: 1, y: 0 };
  it('壁に直角で、壁芯をはさんで両側へ同じだけ出る短い線が、開口の真ん中にある', () => {
    expect(hasCrossTick([seg(1825, -200, 1825, 205)], a, u, 1000, 2650)).toBe(true);
  });
  it('開口の端の線・壁の中だけの線（方立て）・片側だけに出る線・長い線は、印ではない', () => {
    expect(hasCrossTick([seg(1100, -200, 1100, 205)], a, u, 1000, 2650)).toBe(false);
    expect(hasCrossTick([seg(1825, -60, 1825, 60)], a, u, 1000, 2650)).toBe(false);
    expect(hasCrossTick([seg(1825, -40, 1825, 600)], a, u, 1000, 2650)).toBe(false);
    expect(hasCrossTick([seg(1825, -900, 1825, 900)], a, u, 1000, 2650)).toBe(false);
  });
});

describe('板 1 枚ずつの位置（3D・平面図が同じ形を使う）', () => {
  it('折れ戸 2 枚: 閉じると開口いっぱい、畳むと吊元の側に「くの字」', () => {
    const o = op('door', 0, 800, { leaf: 'fold', foldPanels: [2, 0], hingeAtStart: true });
    const ps = leafPanels(o);
    expect(ps).toHaveLength(2);
    expect([ps[0].c0.t, ps[0].c1.t, ps[1].c0.t, ps[1].c1.t]).toEqual([0, 400, 400, 800]);
    // 畳んだ姿: 1 枚目の先と 2 枚目の元が同じ点（壁から離れた頂点）、2 枚目の先は壁の線の上
    expect(ps[0].o1).toEqual(ps[1].o0);
    expect(ps[0].o1.n).toBeCloseTo(400 * Math.sin(FOLD_ANGLE), 3);
    expect(ps[1].o1.n).toBe(0);
    expect(ps[1].o1.t).toBeCloseTo(800 * Math.cos(FOLD_ANGLE), 3);
    expect(doorReach(o)).toBe(400);
  });
  it('枚数の指定が無ければ、幅 1.2m 以上は両側へ 2 枚ずつ、狭ければ吊元の側へ 2 枚', () => {
    expect(foldPanelsOf(op('door', 0, 1550, { leaf: 'fold' }))).toEqual([2, 2]);
    expect(foldPanelsOf(op('door', 0, 730, { leaf: 'fold', hingeAtStart: false }))).toEqual([0, 2]);
  });
  it('両開き・親子: 板 2 枚が両端を吊元にして同じ側へ開く。親子は大きい方が吊元の側', () => {
    const d = leafPanels(op('door', 0, 800, { leaf: 'double' }));
    expect(d.map((p) => [p.c0.t, p.c1.t])).toEqual([
      [0, 400],
      [800, 400],
    ]);
    expect(d[0].o1.n).toBeCloseTo(400, 3);
    expect(d[1].o1.n).toBeCloseTo(400, 3);
    const y = leafPanels(op('entrance', 0, 1200, { leaf: 'oyako', subLeaf: 400, hingeAtStart: false }));
    expect(y.map((p) => Math.abs(p.c1.t - p.c0.t))).toEqual([400, 800]);
    expect(y.map((p) => p.handle)).toEqual([false, true]);
    expect(doorReach(op('entrance', 0, 1200, { leaf: 'oyako', subLeaf: 400 }))).toBe(800);
    // 平面図の記号: 両開きは板の線 2 本と 1/4 円 2 つ、折れ戸は板の線だけ
    expect(leafSymbol(op('door', 0, 800, { leaf: 'double' })).arcs).toHaveLength(2);
    expect(leafSymbol(op('door', 0, 800, { leaf: 'fold' })).arcs).toHaveLength(0);
  });
  it('板の形は開き戸・玄関ドアだけのもの。引戸に変えれば外れ、吊元を入れ替えれば畳む側も入れ替わる', () => {
    const o = op('door', 0, 800, { leaf: 'fold', foldPanels: [2, 0], hingeAtStart: true, swingSide: 1 });
    expect(openingLabel(o)).toBe('折れ戸');
    expect(openingSummary(o)).toMatch(/折れ戸 W800.*始点側へ畳む（2 枚）/);
    flipHinge(o);
    expect(o.foldPanels).toEqual([0, 2]);
    expect(leafOf({ kind: 'sliding', leaf: 'fold' })).toBeNull();
    applyOpeningKind(o, 'sliding', 2400);
    expect(o.leaf).toBeUndefined();
    expect(o.foldPanels).toBeUndefined();
    const e = op('entrance', 0, 1200, { leaf: 'oyako', subLeaf: 400 });
    expect(openingSummary(e)).toMatch(/玄関ドア（親子）.*子扉 400/);
    setDoorLeaf(e, null);
    expect(e.subLeaf).toBeUndefined();
  });
});

describe('3D の部品: 板ごとの回転の中心', () => {
  const build = (o: Opening) =>
    leafDoorParts({
      o,
      level: 1,
      start: new THREE.Vector3(2, 0, 3),
      dir: new THREE.Vector3(0, 0, 1),
      out: new THREE.Vector3(-1, 0, 0),
      width: (o.t1 - o.t0) / 1000,
      swingDeg: 80,
      clip: () => null,
      draw: () => {},
    });
  /** 部品を開いたとき、局所の点 (x, z) が来る世界の位置（viewer と同じ: 原点へ置いて Y 軸まわりに回す） */
  const posed = (d: ReturnType<typeof build>['parts'][number], x: number, z: number, frac: number) => new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), d.yaw0 + d.openAngle * frac).add(d.origin);
  it('折れ戸: どの板も、閉じると開口の線の上、開くと畳んだ「くの字」の位置に来る', () => {
    const o = op('door', 0, 1600, { leaf: 'fold', foldPanels: [2, 2] });
    const { parts, leaves, fits } = build(o);
    expect(parts).toHaveLength(4);
    expect(fits).toBe(true);
    expect(parts.every((p) => p.id === o.id && p.kind === 'swing' && p.cutOpen === 1)).toBe(true);
    const ps = leafPanels(o, 80, 1600);
    const world = (q: { t: number; n: number }) => new THREE.Vector3(2 - q.n / 1000, 0, 3 + q.t / 1000);
    parts.forEach((d, i) => {
      // 部品の中での板の位置は、閉じた姿から逆算する（原点 → 板の元）
      const c0 = world(ps[i].c0).sub(d.origin);
      const cd = new THREE.Vector3(Math.cos(d.yaw0), 0, -Math.sin(d.yaw0));
      const zAxis = new THREE.Vector3(Math.sin(d.yaw0), 0, Math.cos(d.yaw0));
      const x0 = c0.dot(cd);
      const z0 = c0.dot(zAxis);
      expect(posed(d, x0, z0, 0).distanceTo(world(ps[i].c0))).toBeLessThan(1e-6);
      expect(posed(d, x0 + 0.4, z0, 0).distanceTo(world(ps[i].c1))).toBeLessThan(1e-6);
      expect(posed(d, x0, z0, 1).distanceTo(world(ps[i].o0))).toBeLessThan(1e-6);
      expect(posed(d, x0 + 0.4, z0, 1).distanceTo(world(ps[i].o1))).toBeLessThan(1e-6);
    });
    // 閉じた戸が視線をふさぐ幅は、端の板に片側ぶんをまとめる
    expect(parts.map((p) => +p.width.toFixed(3))).toEqual([0.8, 0, 0.8, 0]);
    expect(leaves).toHaveLength(4);
  });
  it('両開き: 板 2 枚が両端の吊元を中心に、同じ側へ 80° 開く。開いた先が建物の外なら閉じたまま', () => {
    const o = op('door', 0, 800, { leaf: 'double' });
    const { parts } = build(o);
    expect(parts).toHaveLength(2);
    expect(parts[0].origin.distanceTo(new THREE.Vector3(2, 0, 3))).toBeLessThan(1e-9);
    expect(parts[1].origin.distanceTo(new THREE.Vector3(2, 0, 3.8))).toBeLessThan(1e-9);
    expect(Math.abs(parts[0].openAngle)).toBeCloseTo((80 * Math.PI) / 180, 6);
    expect(parts[0].openAngle).toBeCloseTo(-parts[1].openAngle, 6);
    // 1 枚目の戸先は −x（out の側）へ出る
    expect(posed(parts[0], 0.4, 0, 1).x).toBeLessThan(2 - 0.35);
    const closed = leafDoorParts({ o, level: 1, start: new THREE.Vector3(2, 0, 3), dir: new THREE.Vector3(0, 0, 1), out: new THREE.Vector3(-1, 0, 0), width: 0.8, swingDeg: 80, clip: () => null, draw: () => {}, inside: (p) => p.x > 1.9 });
    expect(closed.fits).toBe(false);
    expect(closed.parts.every((p) => p.cutOpen === 0)).toBe(true);
    expect(closed.leaves).toHaveLength(0);
  });
});

// ---- 方眼で直したあとの作り直し（rebuildFloor）でも、板の形を引き継ぐ ----
import { rebuildFloor } from '../src/parser/assemble';
import type { Floor } from '../src/core/types';

describe('作り直しで板の形（折れ戸・両開き・親子）が消えない', () => {
  const w = (id: string, ax: number, ay: number, bx: number, by: number, exterior: boolean): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior });
  // 2 間 × 3 間の家を真ん中の壁（V1）で 2 部屋に分ける。V1 に折れ戸と両開き、外壁に親子の玄関
  const base = (ops: Opening[], flipV1 = false): Floor => ({
    level: 1,
    elevation: 500,
    height: 2900,
    ceilingHeight: 2400,
    walls: [
      w('W1', 0, 0, 5460, 0, true),
      w('W2', 5460, 0, 5460, 3640, true),
      w('W3', 5460, 3640, 0, 3640, true),
      w('W4', 0, 3640, 0, 0, true),
      flipV1 ? w('V1', 2730, 3640, 2730, 0, false) : w('V1', 2730, 0, 2730, 3640, false),
    ],
    openings: ops,
    rooms: [],
    stairs: [],
    outline: [],
  });
  const labels = [
    { name: '洋室', x: 1365, y: 1820 },
    { name: 'ホール', x: 4095, y: 1820 },
  ];
  const ops = (): Opening[] => [
    { id: 'O1', wallId: 'V1', kind: 'door', t0: 300, t1: 1500, sill: 0, height: 2000, hingeAtStart: true, swingSide: 1, leaf: 'fold', foldPanels: [4, 2] },
    { id: 'O2', wallId: 'V1', kind: 'door', t0: 2000, t1: 3200, sill: 0, height: 2000, hingeAtStart: true, swingSide: 1, leaf: 'double' },
    { id: 'O3', wallId: 'W1', kind: 'entrance', t0: 3500, t1: 4700, sill: 0, height: 2300, hingeAtStart: false, swingSide: 1, leaf: 'oyako', subLeaf: 400 },
  ];
  /** 中心が点 (x, y) から 200 以内の開口 */
  const near = (f: Floor, x: number, y: number) =>
    f.openings.find((o) => {
      const q = f.walls.find((k) => k.id === o.wallId)!;
      const M = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) || 1;
      const m = (o.t0 + o.t1) / 2;
      return Math.hypot(q.a.x + ((q.b.x - q.a.x) * m) / M - x, q.a.y + ((q.b.y - q.a.y) * m) / M - y) < 200;
    });

  it('折れ戸の枚数・両開き・親子の子の板の幅が残る', () => {
    const nf = rebuildFloor(base(ops()), labels, 0);
    const fold = near(nf, 2730, 900)!;
    const dbl = near(nf, 2730, 2600)!;
    const oy = near(nf, 4100, 0)!;
    expect(fold.leaf).toBe('fold');
    expect(dbl.leaf).toBe('double');
    expect(oy.leaf).toBe('oyako');
    expect(oy.subLeaf).toBe(400);
    // 壁の向きが同じなら、折れ戸の寄せる側もそのまま
    const fw = nf.walls.find((x) => x.id === fold.wallId)!;
    const sameDir = fw.b.y - fw.a.y > 0;
    expect(fold.foldPanels).toEqual(sameDir ? [4, 2] : [2, 4]);
  });

  it('壁の向きが逆に作り直されたら、折れ戸の寄せる側（始点側・終点側）も入れ替える', () => {
    // 元の壁 V1 を下 → 上の向きにしておく（作り直すと上 → 下にそろう）
    const o = ops();
    o[0] = { ...o[0], t0: 3640 - 1500, t1: 3640 - 300, hingeAtStart: false, swingSide: -1 };
    const nf = rebuildFloor(base(o, true), labels, 0);
    const fold = near(nf, 2730, 900);
    expect(fold?.leaf).toBe('fold');
    const fw = nf.walls.find((x) => x.id === fold!.wallId)!;
    // 元の始点（下端 y=3640）側に 4 枚。新しい壁が上 → 下なら、終点側に 4 枚
    expect(fold!.foldPanels).toEqual(fw.b.y > fw.a.y ? [2, 4] : [4, 2]);
  });
});
