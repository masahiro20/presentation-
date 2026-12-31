// 屋根を箱に分けて、箱ごとに高さを変える（core/roofBoxes・scene/roof・見積の外壁面積）
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { boxesOf, cutChoices, cutRects, isEmptyPatch, mergeBoxes, raisedWallArea, resetPatch, splitMass } from '../src/core/roofBoxes';
import { translateRoofPatches } from '../src/core/floorAlign';
import { basisTotalsMatch } from '../src/estimate/basis';
import { takeoff } from '../src/estimate/areas';
import { buildRoofs, pickedRoofMass, roofMasses, roofPickOf } from '../src/scene/roof';
import { wallTopOf } from '../src/scene/building';
import type { MeshBuilder } from '../src/scene/meshBuilder';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, RoofKind, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const floor = (level: number, elevation: number, outline: Vec2[][]): Floor => ({ level, elevation, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline });
/** 2 階は L 字（8m × 5m ＋ 5m × 4m）、1 階は東に 4m の下屋 */
const L2: Vec2[] = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 5000, y: 5000 }, { x: 5000, y: 9000 }, { x: 0, y: 9000 }];
const model = (): BuildingModel => ({
  name: 't',
  floors: [floor(1, 500, [rect(0, 0, 12000, 9000)]), floor(2, 3400, [L2])],
  northAngleDeg: 0,
  report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
});
const style = exteriorById('hl-jolypat-grey');
const top = (m: BuildingModel) => roofMasses(m, style).find((x) => x.level === 2)!;
const cut = { axis: 'z' as const, at: 5000 };
/** 真上から見た屋根の面の高さ（m）。無ければ null */
const heights = (mb: MeshBuilder, x: number, y: number): number[] => {
  const g = mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  g.updateMatrixWorld(true);
  const rc = new THREE.Raycaster(new THREE.Vector3(x / 1000, 50, y / 1000), new THREE.Vector3(0, -1, 0));
  return rc.intersectObjects(g.children.filter((c) => c.name === 'ext.roof')).map((h) => h.point.y);
};
const roofAt = (m: BuildingModel, x: number, y: number, kind?: RoofKind) => heights(buildRoofs(m, style, kind).mb, x, y);

describe('屋根を箱に分ける', () => {
  it('分ける線の候補は外壁の角が先頭。細すぎる箱になる線は出さない', () => {
    const m = model();
    const ms = top(m);
    const c = cutChoices(m.floors, m.floors[1], ms.rects);
    expect(c[0].why).toBe('corner');
    expect(c.map((x) => `${x.axis}${x.at}`)).toEqual(expect.arrayContaining(['z5000', 'x5000']));
    expect(cutRects(ms.rects, { axis: 'z', at: 300 })).toBeNull();
    expect(cutRects(ms.rects, { axis: 'z', at: 20000 })).toBeNull();
  });
  it('分けると箱ごとに選べ、ひとつに戻すと元の手直しに戻る', () => {
    const m = model();
    m.roofPatches = [{ id: 'A', level: 2, at: { x: 2000, y: 2000 }, pitch: 2 }];
    const before = JSON.stringify(m.roofPatches);
    const made = splitMass(m, top(m), cut, 's');
    expect(made).toHaveLength(2);
    expect(made.every((p) => p.pitch === 2 && p.box)).toBe(true);
    const ms = roofMasses(m, style).filter((x) => x.level === 2);
    expect(ms).toHaveLength(2);
    for (const x of ms) expect(pickedRoofMass(roofMasses(m, style), roofPickOf(x))?.patch?.id).toBe(x.patch!.id);
    // 分けた箱をさらに分けて、まとめて戻す
    splitMass(m, ms.find((x) => x.patch!.id === made[0].id)!, { axis: 'x', at: 4000 }, 'u');
    expect(boxesOf(m.roofPatches, 2)).toHaveLength(3);
    mergeBoxes(m, boxesOf(m.roofPatches, 2)[0]);
    expect(JSON.stringify(m.roofPatches)).toBe(before);
  });
  it.each(['shed', 'flat', 'gable', 'hip'] as RoofKind[])('%s: 高くした箱だけが上がり、どこにも屋根の抜けが無い', (kind) => {
    const m = model();
    const base = roofAt(m, 2000, 7000, kind)[0];
    splitMass(m, roofMasses(m, style, kind).find((x) => x.level === 2)!, cut, 's');
    const low0 = roofAt(m, 2000, 7000, kind)[0];
    const hi0 = roofAt(m, 2000, 2000, kind)[0];
    m.roofPatches!.find((p) => p.id === 'B2-s-0')!.raiseMm = 600;
    expect(roofAt(m, 2000, 2000, kind)[0]).toBeCloseTo(hi0 + 0.6, 2);
    expect(roofAt(m, 2000, 7000, kind)[0]).toBeCloseTo(low0, 2);
    expect(base).toBeGreaterThan(6);
    for (let x = 250; x < 8000; x += 500) for (let y = 250; y < 9000; y += 500) if (y < 5000 || x < 5000) expect(roofAt(m, x, y, kind).length, `${x},${y}`).toBeGreaterThan(0);
  });
  it('線で分けただけでは壁の天端は変わらない', () => {
    const m = model();
    const w = wallTopOf(m, m.floors[1]);
    splitMass(m, top(m), cut, 's');
    m.roofPatches![0].raiseMm = 900;
    expect(wallTopOf(m, m.floors[1])).toBe(w);
  });
  it('階高を変えても、持ち上げた高さは付いてくる。階を動かすと箱も動く', () => {
    const m = model();
    splitMass(m, top(m), cut, 's');
    m.roofPatches![0].raiseMm = 500;
    const a = roofAt(m, 2000, 2000)[0];
    m.floors[1].elevation += 300;
    expect(roofAt(m, 2000, 2000)[0]).toBeCloseTo(a + 0.3, 2);
    translateRoofPatches(m.roofPatches, 2, { x: 1000, y: 0 });
    expect(Math.min(...m.roofPatches![0].loop!.map((p) => p.x))).toBe(1000);
  });
});

describe('分けずに高くする', () => {
  it('塊まるごと高くでき、戻すと手直しが消える', () => {
    const m = model();
    const a = roofAt(m, 2000, 2000)[0];
    const p = { id: 'A', level: 2, at: { x: 2000, y: 2000 }, raiseMm: 400 };
    m.roofPatches = [p];
    expect(roofAt(m, 2000, 2000)[0]).toBeCloseTo(a + 0.4, 2);
    expect(isEmptyPatch(p)).toBe(false);
    resetPatch(p);
    expect(isEmptyPatch(p)).toBe(true);
  });
});

describe('見積の外壁', () => {
  it('高くした分だけ増える。隣の箱との境は高さの差だけ数える', () => {
    const m = model();
    expect(raisedWallArea(m)).toBe(0);
    splitMass(m, top(m), cut, 's');
    const [a, b] = m.roofPatches!;
    a.raiseMm = 500; // 8m × 5m の箱: 周長 26m
    expect(raisedWallArea(m)).toBeCloseTo(13, 1);
    b.raiseMm = 500; // 両方同じなら L 字の外周 34m
    expect(raisedWallArea(m)).toBeCloseTo(17, 1);
  });
  it('拾いと根拠の図の合計が合う', () => {
    const opts = { roofType: 'shed', pitch: 1, eavesMm: 300 } as Parameters<typeof takeoff>[1];
    const m = model();
    const w0 = takeoff(m, opts).extWall;
    splitMass(m, top(m), cut, 's');
    expect(takeoff(m, opts).extWall).toBeCloseTo(w0, 2);
    m.roofPatches![0].raiseMm = 500;
    expect(takeoff(m, opts).extWall).toBeCloseTo(w0 + 13, 1);
    expect(basisTotalsMatch(m, opts)).toBe(true);
  });
});

describe('箱の境の納まり', () => {
  it('隣の箱の外壁を袖壁と取り違えて、低い箱の上に高い屋根や壁を伸ばさない', () => {
    const m = model();
    // 2 階の外周の壁（L 字の各辺）
    m.floors[1].walls = L2.map((a, i) => ({ id: `w${i}`, a, b: L2[(i + 1) % L2.length], thickness: 150, exterior: true, outsideSign: -1 as const }));
    splitMass(m, top(m), cut, 's');
    const low = roofAt(m, 60, 8000)[0];
    m.roofPatches![0].raiseMm = 600;
    // 低い箱の西の縁の真上（境から 1.5m と 3m 離れた所）
    for (const y of [6500, 8000]) expect(Math.max(...roofAt(m, 60, y))).toBeLessThan(low + 0.2);
    const mb = buildRoofs(m, style).mb.build(() => new THREE.MeshBasicMaterial());
    let hi = -Infinity;
    for (const c of mb.children) {
      const pos = (c as THREE.Mesh).geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) if (pos.getZ(i) > 5.5) hi = Math.max(hi, pos.getY(i));
    }
    expect(hi).toBeLessThan(low + 0.25);
  });
  it.each([150, 300, 450, 500, 600, 900])('%d mm 高くしても、箱の境の段差に室内が見える抜けが無い（どちらを高くしても）', (raise) => {
    for (const kind of ['shed', 'flat', 'gable', 'hip'] as RoofKind[]) for (const k of [0, 1]) {
      const m = model();
      splitMass(m, roofMasses(m, style, kind).find((x) => x.level === 2)!, cut, 's');
      m.roofPatches![k].raiseMm = raise;
      const g = buildRoofs(m, style).mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      g.updateMatrixWorld(true);
      const [from, dir] = k === 0 ? [5.6, -1] : [4.4, 1];
      let seen = 0;
      for (let x = 0.3; x < 4.9; x += 0.5) {
        const lowY = Math.max(...roofAt(m, x * 1000, from * 1000));
        const hiY = Math.max(...roofAt(m, x * 1000, (5 + dir * 0.3) * 1000)) - 0.25;
        for (let y = lowY + 0.03; y < hiY; y += 0.05) {
          const hit = new THREE.Raycaster(new THREE.Vector3(x, y, from), new THREE.Vector3(0, 0, dir)).intersectObjects(g.children)[0];
          expect(hit && Math.abs(hit.point.z - 5) < 0.2, `${kind} ${k} x${x} y${y.toFixed(2)} z${hit?.point.z.toFixed(2)}`).toBe(true);
          seen++;
        }
      }
      if (raise >= 600) expect(seen).toBeGreaterThan(20);
    }
  });
});
