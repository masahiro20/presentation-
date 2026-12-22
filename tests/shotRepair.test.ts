import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { BuildingModel, Floor, Opening, Room, Wall } from '../src/core/types';
import { isRepairDeclined, repairLeftOf, repairsOf, undoRepair } from '../src/core/repairLog';
import { buildProbe } from '../src/scene/elevationRepair';
import { TriGrid } from '../src/scene/selfCheck';
import type { Shot } from '../src/scene/shots';
import {
  applyShotPatches,
  inspectShot,
  inspectShotImage,
  planShotRepairs,
  recordShotRepairs,
  sectionAlongWalls,
  shotRepairId,
  shotRepairMessage,
  SHOT_LIMITS,
  type ShotProbe,
} from '../src/scene/shotRepair';

const X = 7280;
const Y = 5460;
/** 納戸（910 角。壁しか写らない小部屋）の一辺 */
const C = 910;
/**
 * 四角い平屋（外壁 4 枚・南の掃き出し窓・LDK）。closet = 北西の角に 910 角の納戸を仕切る。
 * mid = 家の真ん中（x = 3640）に、南北に走る間仕切りを 1 枚入れる（断面の切り口の点検用）
 */
function house(o: { closet?: boolean; mid?: boolean } = {}): BuildingModel {
  const c = [
    { x: 0, y: 0 },
    { x: X, y: 0 },
    { x: X, y: Y },
    { x: 0, y: Y },
  ];
  const walls: Wall[] = c.map((a, i) => {
    const b = c[(i + 1) % 4];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
    const out = n.x * ((a.x + b.x) / 2 - X / 2) + n.y * ((a.y + b.y) / 2 - Y / 2) > 0 ? 1 : -1;
    return { id: `W${i + 1}`, a, b, thickness: 160, exterior: true, outsideSign: out } as Wall;
  });
  const openings: Opening[] = [{ id: 'O1', wallId: 'W3', kind: 'window', t0: 2000, t1: 4600, sill: 0, height: 2000 } as Opening];
  const rooms: Room[] = [{ id: 'R1', name: 'LDK', type: 'ldk', polygon: c, area: (X * Y) / 1e6, labelPos: { x: X / 2, y: Y / 2 } } as Room];
  if (o.closet) {
    walls.push({ id: 'W5', a: { x: C, y: 0 }, b: { x: C, y: C }, thickness: 120, exterior: false } as Wall, { id: 'W6', a: { x: 0, y: C }, b: { x: C, y: C }, thickness: 120, exterior: false } as Wall);
    const cp = [
      { x: 0, y: 0 },
      { x: C, y: 0 },
      { x: C, y: C },
      { x: 0, y: C },
    ];
    rooms.push({ id: 'R2', name: '納戸', type: 'storage', polygon: cp, area: (C * C) / 1e6, labelPos: { x: C / 2, y: C / 2 } } as Room);
  }
  if (o.mid) walls.push({ id: 'W7', a: { x: X / 2, y: 0 }, b: { x: X / 2, y: 3000 }, thickness: 120, exterior: false } as Wall);
  const f = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls, openings, rooms, stairs: [], outline: [c] } as unknown as Floor;
  return { name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
}

function probeOf(model: BuildingModel, things?: THREE.Object3D[]): ShotProbe {
  const p = buildProbe(model);
  return { model, meta: p.meta, occupancy: new Map(), solid: new TriGrid(p.targets), things: things ? new TriGrid(things) : null, site: null, plants: null };
}

const M = 0.001;
/** 床から 1.35 m の目の高さで、(x, y) mm に立ち、(tx, ty) mm を見る内観のカット */
function shot(id: string, roomId: string, floorY: number, x: number, y: number, tx: number, ty: number): Shot {
  return { id, kind: 'interior', title: `内観パース（${id}）`, caption: '', roomId, level: 1, sunDir: null, view: { pos: new THREE.Vector3(x * M, floorY + 1.35, y * M), target: new THREE.Vector3(tx * M, floorY + 1.1, ty * M), fov: 60 } };
}
/** 成り立つカット: 北東の隅に立って、南西（掃き出し窓のほう）を対角に見る */
const good = (id: string, floorY: number) => shot(id, 'R1', floorY, X - 900, 900, 1500, Y - 800);
const floorYOf = (p: ShotProbe) => p.meta.rooms[0].floorY;

afterEach(() => {
  delete (globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX;
});

describe('パースに立ち上げるときの自動修正（カットの点検と直し）', () => {
  it('成り立っているカットは、何も変えない・何も残さない', () => {
    const m = house();
    const p = probeOf(m);
    const shots = [good('int-a', floorYOf(p)), shot('int-b', 'R1', floorYOf(p), 900, 900, X - 1500, Y - 800)];
    for (const s of shots) expect(inspectShot(s, p).issues).toEqual([]);
    const plan = planShotRepairs(shots, p);
    expect(plan.patches).toEqual([]);
    expect(plan.left).toEqual([]);
    expect(plan.inspected).toBe(2);
    // 当てても同じ物（同じ参照）が返る
    expect(applyShotPatches(shots, plan.patches)).toBe(shots);
    expect(recordShotRepairs(m, plan)).toEqual([]);
    expect(m.report.autoFixes).toBeUndefined();
    expect(shotRepairMessage([], plan.left)).toBeNull();
  });

  it('壁の中に置かれたカメラは、部屋の中の空いた所へ動く（向きはそのまま）', () => {
    const m = house();
    const p = probeOf(m);
    const fy = floorYOf(p);
    // 西の外壁の芯の上（x = 0）に立ち、東を見る
    const bad = shot('int-wall', 'R1', fy, 0, Y / 2, X - 1000, Y / 2);
    const before = inspectShot(bad, p);
    expect(before.issues).toContain('camera-in-wall');
    const plan = planShotRepairs([bad], p);
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0].fix).toBe('shot-camera');
    const [fixed] = applyShotPatches([bad], plan.patches);
    expect(fixed.id).toBe('int-wall');
    // 壁から 0.3 m 以上離れた部屋の中。向き（視線のベクトル）は変わらない
    expect(fixed.view.pos.x).toBeGreaterThanOrEqual(0.3);
    expect(fixed.view.pos.x).toBeLessThan(1.2);
    expect(fixed.view.target.clone().sub(fixed.view.pos).distanceTo(bad.view.target.clone().sub(bad.view.pos))).toBeLessThan(1e-3);
    expect(inspectShot(fixed, p).issues).toEqual([]);
    // 記録が残る（カットごとに 1 件。モデルの形は変えない）
    const shape = JSON.stringify(m.floors);
    const fresh = recordShotRepairs(m, plan);
    expect(fresh).toHaveLength(1);
    expect(JSON.stringify(m.floors)).toBe(shape);
    const recs = repairsOf(m);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ id: shotRepairId('int-wall'), stage: 'perspective', kind: 'shot-camera' });
    expect(recs[0].label).toContain('カメラが壁の中');
    expect(shotRepairMessage(fresh, plan.left)?.text).toContain('自動で直しました');
    // 3D を作り直して同じ直しをもう一度決めても、記録は増えない
    expect(recordShotRepairs(m, planShotRepairs([bad], p))).toEqual([]);
    expect(repairsOf(m)).toHaveLength(1);
  });

  it('部屋の外（建物の外）に置かれたカメラも、部屋の中へ戻る', () => {
    const m = house();
    const p = probeOf(m);
    const bad = shot('int-out', 'R1', floorYOf(p), -1500, Y / 2, X / 2, Y / 2);
    expect(inspectShot(bad, p).issues).toContain('camera-outside-room');
    const plan = planShotRepairs([bad], p);
    const [fixed] = applyShotPatches([bad], plan.patches);
    expect(fixed.view.pos.x).toBeGreaterThanOrEqual(0.3);
    expect(inspectShot(fixed, p).issues).toEqual([]);
  });

  it('壁しか写らないカットは、向きを変える（位置はそのまま）', () => {
    const m = house();
    const p = probeOf(m);
    const fy = floorYOf(p);
    // 東の壁から 0.45 m の所で、その壁を正面に見る
    const bad = shot('int-flat', 'R1', fy, X - 450, 1500, X + 2000, 1500);
    const before = inspectShot(bad, p);
    expect(before.issues.some((k) => k === 'view-blocked' || k === 'view-one-surface' || k === 'view-no-space')).toBe(true);
    const plan = planShotRepairs([bad], p);
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0].fix).toBe('shot-turn');
    const [fixed] = applyShotPatches([bad], plan.patches);
    expect(fixed.view.pos.distanceTo(bad.view.pos)).toBeLessThan(1e-3);
    const after = inspectShot(fixed, p);
    expect(after.issues).toEqual([]);
    expect(after.score).toBeGreaterThan(before.score);
  });

  it('目の前を家具がふさぐカットは、ふさがれない所へ直す', () => {
    const m = house();
    // カメラの 0.3 m 先に、背の高い箱（1.2 × 0.4 × 高さ 2 m）
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.4, 0.4), new THREE.MeshBasicMaterial({ name: 'f.wood' }));
    const p0 = probeOf(m);
    const fy = floorYOf(p0);
    const s = good('int-blocked', fy);
    const dir = s.view.target.clone().sub(s.view.pos).setY(0).normalize();
    box.position.copy(s.view.pos).addScaledVector(dir, 0.5).setY(fy + 1.2);
    box.lookAt(box.position.clone().add(dir));
    box.updateMatrixWorld(true);
    const p = probeOf(m, [box]);
    const before = inspectShot(s, p);
    expect(before.issues).toContain('view-blocked');
    const plan = planShotRepairs([s], p);
    expect(plan.patches).toHaveLength(1);
    const [fixed] = applyShotPatches([s], plan.patches);
    expect(inspectShot(fixed, p).issues).toEqual([]);
  });

  it('直らないカットは外す。外すと内観が足りなくなるときは外さず、要確認に残す', () => {
    const m = house({ closet: true });
    const p = probeOf(m);
    const fy = floorYOf(p);
    // 910 角の納戸の中: どこに立ってどこを向いても壁しか写らない
    const closet = shot('int-closet', 'R2', fy, C / 2, C / 2, C / 2, 0);
    expect(inspectShot(closet, p).issues.length).toBeGreaterThan(0);
    const a = good('int-a', fy);
    const b = shot('int-b', 'R1', fy, 2500, 900, X - 1500, Y - 800);
    expect(inspectShot(a, p).issues).toEqual([]);
    expect(inspectShot(b, p).issues).toEqual([]);
    // 内観が 3 枚あれば外す（残りの 2 枚は変わらない）
    const plan = planShotRepairs([a, b, closet], p);
    expect(plan.patches.map((x) => `${x.shotId}:${x.fix}`)).toEqual(['int-closet:shot-drop']);
    const kept = applyShotPatches([a, b, closet], plan.patches);
    expect(kept).toEqual([a, b]);
    expect(recordShotRepairs(m, plan)[0].kind).toBe('shot-drop');
    // 同じ構図のままなら、次は探し直さずに同じく外す。構図が変わっていたら、探し直す（この納戸は、やはり外れる）
    const again = planShotRepairs([a, b, closet], p, 16 / 9, () => false, plan.patches);
    expect(again.patches.map((x) => `${x.shotId}:${x.fix}`)).toEqual(['int-closet:shot-drop']);
    expect(again.patches[0].from).toEqual(plan.patches[0].from);
    const turned = shot('int-closet', 'R2', fy, C / 2, C / 2, C, C / 2);
    expect(planShotRepairs([a, b, turned], p, 16 / 9, () => false, plan.patches).patches.map((x) => x.fix)).toEqual(['shot-drop']);
    // 内観が 2 枚しか無ければ外さない（資料のページが欠けないように）。要確認に理由つきで残る
    const m2 = house({ closet: true });
    const p2 = probeOf(m2);
    const plan2 = planShotRepairs([a, closet], p2);
    expect(plan2.patches).toEqual([]);
    expect(plan2.left).toHaveLength(1);
    expect(plan2.left[0].stage).toBe('perspective');
    recordShotRepairs(m2, plan2);
    expect(repairLeftOf(m2)).toHaveLength(1);
    expect(applyShotPatches([a, closet], plan2.patches)).toHaveLength(2);
    // 先頭の 1 枚（主室のカット）は、何枚あっても外さない
    expect(planShotRepairs([closet, a, b], p).patches).toEqual([]);
  });

  it('設計士が取り消した直しは、直し直さない（もとの構図のまま。要確認に出る）', () => {
    const m = house();
    const p = probeOf(m);
    const bad = shot('int-wall', 'R1', floorYOf(p), 0, Y / 2, X - 1000, Y / 2);
    const declined = (id: string) => isRepairDeclined(m, id);
    recordShotRepairs(m, planShotRepairs([bad], p, 16 / 9, declined));
    expect(undoRepair(m, shotRepairId('int-wall'))).toBe(true);
    const plan = planShotRepairs([bad], p, 16 / 9, declined);
    expect(plan.patches).toEqual([]);
    expect(plan.left).toHaveLength(1);
    expect(plan.left[0].reason).toContain('取り消した');
    expect(applyShotPatches([bad], plan.patches)[0]).toBe(bad);
    expect(recordShotRepairs(m, plan)).toEqual([]);
    // 取り消した記録は残り、新しい記録は増えない
    expect(m.report.autoFixes).toHaveLength(1);
    expect(m.report.autoFixes![0].undone).toBe(true);
  });

  it('前に決めた直しが今も点検を通るなら、探し直さずに同じ直しを使う', () => {
    const m = house();
    const p = probeOf(m);
    const bad = shot('int-flat', 'R1', floorYOf(p), X - 450, 1500, X + 2000, 1500);
    const first = planShotRepairs([bad], p);
    const again = planShotRepairs([bad], p, 16 / 9, () => false, first.patches);
    expect(again.patches[0].view).toEqual(first.patches[0].view);
  });

  it('止めてあるとき（__NO_AUTOFIX）は何もしない', () => {
    const m = house();
    const p = probeOf(m);
    (globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX = true;
    const plan = planShotRepairs([shot('int-wall', 'R1', floorYOf(p), 0, Y / 2, X - 1000, Y / 2)], p);
    expect(plan.patches).toEqual([]);
    expect(plan.inspected).toBe(0);
  });

  it('断面: 壁に沿って切れる切断面は、壁の脇へずらす（壁に掛からない断面は変えない）', () => {
    const m = house({ mid: true });
    const p = probeOf(m);
    const c = p.meta.bbox.getCenter(new THREE.Vector3());
    const sec = (id: string, d: number): Shot => ({ id, kind: 'section', title: '断面パース', caption: '', sunDir: null, section: { nx: 1, nz: 0, d }, view: { pos: new THREE.Vector3(d + 12, 4, c.z), target: new THREE.Vector3(d, 1.5, c.z), fov: 34 } });
    // x = 3.64 m の間仕切り（長さ 3 m）の芯を通る
    const bad = sec('section-1', (X / 2) * M);
    expect(sectionAlongWalls(m, bad.section!)).toBeCloseTo(3, 1);
    expect(inspectShot(bad, p).issues).toEqual(['section-along-wall']);
    const ok = sec('section-2', 2.0);
    expect(inspectShot(ok, p).issues).toEqual([]);
    const plan = planShotRepairs([bad, ok], p);
    expect(plan.patches.map((x) => `${x.shotId}:${x.fix}`)).toEqual(['section-1:shot-section']);
    const [fixed, same] = applyShotPatches([bad, ok], plan.patches);
    expect(same).toBe(ok);
    expect(sectionAlongWalls(m, fixed.section!)).toBe(0);
    // ずらす量は小さく（1 m 未満）、カメラも同じだけ動く
    const shift = fixed.section!.d - bad.section!.d;
    expect(Math.abs(shift)).toBeGreaterThan(0.06);
    expect(Math.abs(shift)).toBeLessThan(1);
    expect(fixed.view.pos.x - bad.view.pos.x).toBeCloseTo(shift, 5);
    expect(SHOT_LIMITS.sectionAlong).toBeLessThan(3);
  });

  it('外観: カメラのすぐ前に高い塀があるカットは、回り込んで建物が見える所から撮る', () => {
    const m = house();
    const base = probeOf(m);
    // 南（+z）の道から建物を見る。カメラのすぐ前（0.6 m）に、幅 2 m・高さ 5 m の塀
    const pos = new THREE.Vector3((X / 2) * M, 1.5, (Y + 9000) * M);
    const target = new THREE.Vector3((X / 2) * M, 1.5, (Y / 2) * M);
    const fence = new THREE.Mesh(new THREE.BoxGeometry(2, 5, 0.12), new THREE.MeshBasicMaterial({ name: 'l.fence' }));
    fence.position.set(pos.x, 2.5, pos.z - 0.6);
    fence.updateMatrixWorld(true);
    const p: ShotProbe = { ...base, site: new TriGrid([fence]) };
    const ext: Shot = { id: 'ext-front', kind: 'exterior', title: '外観パース', caption: '', sunDir: null, view: { pos, target, fov: 40 } };
    expect(inspectShot(ext, base).issues).toEqual([]);
    expect(inspectShot(ext, p).issues).toEqual(['exterior-blocked']);
    const plan = planShotRepairs([ext], p);
    expect(plan.patches).toHaveLength(1);
    const [fixed] = applyShotPatches([ext], plan.patches);
    expect(inspectShot(fixed, p).issues).toEqual([]);
    // 見る先・距離は変わらず、回り込むだけ
    expect(fixed.view.target.distanceTo(target)).toBeLessThan(1e-6);
    expect(fixed.view.pos.distanceTo(target)).toBeCloseTo(pos.distanceTo(target), 3);
    expect(fixed.view.pos.distanceTo(pos)).toBeGreaterThan(0.5);
  });

  it('撮ったあとの絵: 真っ暗・真っ白・ほぼ単色を見分け、ふつうの絵と夜景は通す', () => {
    const img = (fn: (i: number) => number) => {
      const a = new Uint8ClampedArray(64 * 36 * 4);
      for (let i = 0; i < 64 * 36; i++) {
        const v = fn(i);
        a[i * 4] = a[i * 4 + 1] = a[i * 4 + 2] = v;
        a[i * 4 + 3] = 255;
      }
      return a;
    };
    expect(inspectShotImage(img(() => 2), 1).issue).toBe('dark');
    expect(inspectShotImage(img(() => 254), 1).issue).toBe('white');
    expect(inspectShotImage(img(() => 128), 1).issue).toBe('flat');
    expect(inspectShotImage(img((i) => 40 + (i % 64) * 3), 1).issue).toBeNull();
    // 夜景: ほとんど暗いが、窓の明かり（全体の 3%）がある
    expect(inspectShotImage(img((i) => (i % 33 === 0 ? 220 : 12)), 1).issue).toBeNull();
  });
});

describe('吹抜の下の部屋のカット', () => {
  const g = globalThis as { __NO_ATRIUM_SPACE?: boolean };
  afterEach(() => {
    delete g.__NO_ATRIUM_SPACE;
  });
  it('天井の代わりに上の階まで続く壁が写る分も、「空間の形が読める」に数える。切ると「床も天井も写らない」で外れる', () => {
    const m = house();
    const base = probeOf(m);
    const fy = floorYOf(base);
    // 部屋の四方に、床から 6m の高さまで続く壁だけ（床・天井の面は無い）
    const w = (x: number, z: number, sx: number, sz: number) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(sx, 6, sz));
      o.position.set(x, fy + 3, z);
      o.userData.matKey = 'int.wall';
      o.name = 'int.wall';
      return o;
    };
    const W = X * M;
    const D = Y * M;
    const p: ShotProbe = { ...base, solid: new TriGrid([w(0, D / 2, 0.1, D), w(W, D / 2, 0.1, D), w(W / 2, 0, W, 0.1), w(W / 2, D, W, 0.1)]) };
    const s = shot('int-tall', 'R1', fy, X - 1200, 1200, 1500, Y - 800);
    expect(inspectShot(s, p).issues).not.toContain('view-no-space');
    g.__NO_ATRIUM_SPACE = true;
    expect(inspectShot(s, p).issues).toContain('view-no-space');
  });
});
