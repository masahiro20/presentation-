import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding, drawnStepsOf } from '../src/scene/building';
import { EXTERIOR_STYLES } from '../src/styles/presets';
import { parseSample } from './pdfNode';

/** 玄関ドアのまわり（entryLevel）: ドアの上にすき間が空かず、下に基礎の立ち上がりが残らない */
const g = globalThis as { __FOCUS?: Record<string, boolean> };
afterEach(() => void delete g.__FOCUS);

describe('玄関ドアの高さ', () => {
  it('壁の穴と基礎を、ドアと同じ土間の高さに合わせる', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const f = model.floors[0];
    const o = f.openings.find((x) => x.kind === 'entrance')!;
    const w = f.walls.find((x) => x.id === o.wallId)!;
    const s = (o.t0 + o.t1) / 2000;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const c = new THREE.Vector3(w.a.x / 1000 + ((w.b.x - w.a.x) / L) * s, 0, w.a.y / 1000 + ((w.b.y - w.a.y) / L) * s);
    const fl = f.elevation / 1000;
    const heights = (on: boolean) => {
      g.__FOCUS = { wallFeet: true, entryLevel: on };
      const { mb, meta } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
      const root = mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      root.updateMatrixWorld(true);
      // 戸の真ん中を、外から中へ 5mm 刻みに水平に見る（ドアの板そのものは別の部品なので、ここには入らない）
      const n = meta.entrance!.outward;
      const ray = new THREE.Raycaster(new THREE.Vector3(), n.clone().negate(), 0, 0.5);
      const hit: number[] = [];
      for (let y = 0; y < fl + 2.6; y += 0.005) {
        ray.ray.origin.copy(c).addScaledVector(n, 0.25).setY(y);
        if (ray.intersectObject(root, true).some((h) => !/porch|step/.test(String(h.object.userData.matKey)))) hit.push(y - fl);
      }
      const low = hit.filter((y) => y < 0.5);
      const door = meta.doors.find((d) => d.id === o.id)!;
      const box = new THREE.Box3().setFromObject(door.mb.build(() => new THREE.MeshBasicMaterial()));
      return { foot: Math.max(...low), lintel: Math.min(...hit.filter((y) => y > 0.5)), sill: box.min.y - fl, head: box.max.y - fl };
    };
    const [off, on] = [heights(false), heights(true)];
    // 直す前: ドアの下端（−180）より上まで、立ち上がりが隠していた
    expect(off.sill).toBeCloseTo(-0.18, 2);
    expect(off.foot).toBeGreaterThan(-0.12);
    // 直した後: 下枠の 2cm だけ。上は、ドアの枠（5cm）のすぐ上から壁
    expect(on.foot).toBeLessThan(-0.155);
    expect(on.lintel - on.head).toBeLessThan(0.06);
  });
});

describe('玄関ドアの足元', () => {
  it('両脇の壁の厚みが、土間まで室内の仕上げで閉じる（黒いすき間や基礎の切り口を見せない）', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const f = model.floors[0];
    const o = f.openings.find((x) => x.kind === 'entrance')!;
    const w = f.walls.find((x) => x.id === o.wallId)!;
    g.__FOCUS = { wallFeet: true, entryLevel: true };
    const { mb, meta } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
    const root = mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
    root.updateMatrixWorld(true);
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const d = new THREE.Vector3((w.b.x - w.a.x) / L, 0, (w.b.y - w.a.y) / L);
    const at = new THREE.Vector3(w.a.x / 1000, 0, w.a.y / 1000).addScaledVector(d, (o.t0 + o.t1) / 2000).addScaledVector(meta.entrance!.outward, -0.03);
    for (const side of [1, -1])
      for (const y of [-0.15, -0.12, -0.06]) {
        const hit = new THREE.Raycaster(at.clone().setY(f.elevation / 1000 + y), d.clone().multiplyScalar(side), 0, 1).intersectObject(root, true)[0];
        expect([side, y, String(hit?.object.userData.matKey)]).toEqual([side, y, expect.stringMatching(/^int\./)]);
      }
  });
});

describe('部屋の開き戸の戸当たり', () => {
  it('閉じた戸の戸先のすき間が、向こうの部屋まで抜けない', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const f = model.floors[0];
    const doors = f.openings.filter((o) => o.kind === 'door' && !f.walls.find((w) => w.id === o.wallId)!.exterior);
    expect(doors.length).toBeGreaterThan(2);
    const through = (on: boolean) => {
      g.__FOCUS = { doorStops: on };
      const { mb } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
      const root = mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      root.updateMatrixWorld(true);
      return doors.filter((o) => {
        const w = f.walls.find((x) => x.id === o.wallId)!;
        const dir = new THREE.Vector3(w.b.x - w.a.x, 0, w.b.y - w.a.y).normalize();
        const n = new THREE.Vector3(-dir.z, 0, dir.x);
        // 戸先（吊元の反対の端）から 4mm の所を、壁に直角に見る
        const s = o.hingeAtStart !== false ? o.t1 - 4 : o.t0 + 4;
        const from = new THREE.Vector3(w.a.x / 1000, f.elevation / 1000 + 1, w.a.y / 1000).addScaledVector(dir, s / 1000).addScaledVector(n, 0.12);
        return !new THREE.Raycaster(from, n.clone().negate(), 0, 0.24).intersectObject(root, true).length;
      }).length;
    };
    expect(through(false)).toBeGreaterThan(2);
    expect(through(true)).toBe(0);
  });
});

describe('玄関ドアの表', () => {
  it('長い取っ手は、吊元がどちらの端でも外側に付く', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const o = model.floors[0].openings.find((x) => x.kind === 'entrance')!;
    const side = (atStart: boolean, on: boolean) => {
      g.__FOCUS = { doorFace: on };
      o.hingeAtStart = atStart;
      const { meta } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
      const d = meta.doors.find((x) => x.id === o.id)!;
      const root = d.mb.build(() => new THREE.MeshBasicMaterial());
      let long = 0;
      let z = 0;
      root.traverse((m) => {
        if (m.userData.matKey !== 'f.metal') return;
        const p = (m as THREE.Mesh).geometry.getAttribute('position');
        for (let i = 0; i < p.count; i++) {
          // 長い取っ手の端（短いものより上まである）
          if (p.getY(i) > long) [long, z] = [p.getY(i), p.getZ(i)];
        }
      });
      return Math.sign(new THREE.Vector3(0, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), d.yaw0).dot(meta.entrance!.outward));
    };
    expect(side(true, true)).toBe(1);
    expect(side(false, true)).toBe(1);
    // 直す前は、片方の吊元で内側に付いていた
    expect([side(true, false), side(false, false)].sort()).toEqual([-1, 1]);
  });
});

describe('玄関ドアの明かり取り', () => {
  it('板を抜いてガラスをはめる。ガラスの後ろに木の板が無い', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const o = model.floors[0].openings.find((x) => x.kind === 'entrance')!;
    const hits = (on: boolean) => {
      g.__FOCUS = { doorFace: on };
      const { meta } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
      const root = meta.doors.find((x) => x.id === o.id)!.mb.build(() => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      root.updateMatrixWorld(true);
      const y = meta.entrance!.pos.y + 1.1;
      return new THREE.Raycaster(new THREE.Vector3(0.12, y, 1), new THREE.Vector3(0, 0, -1)).intersectObject(root, true).map((h) => h.object.userData.matKey);
    };
    expect(new Set(hits(true))).toEqual(new Set(['ext.glassFrosted']));
    expect(hits(false)).toContain('ext.door');
  });
});

describe('玄関の前のポーチ', () => {
  it('図面の線から立てるポーチと段は、ひとまとまりで、下げたドアの下端から 30mm 下にそろう。離れた土間は動かない', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const f = model.floors[0];
    const o = f.openings.find((x) => x.kind === 'entrance')!;
    const w = f.walls.find((x) => x.id === o.wallId)!;
    const x0 = w.a.x + 80;
    const y = w.a.y + (o.t0 + o.t1) / 2;
    const box = (a: number, b: number, c: number, d: number) => [{ x: a, y: c }, { x: b, y: c }, { x: b, y: d }, { x: a, y: d }];
    f.exterior = {
      ...f.exterior,
      steps: [
        { kind: 'slab', polygon: box(x0, x0 + 1200, y - 800, y + 800), top: 1, low: 1, for: 'door' },
        { kind: 'tread', polygon: box(x0 + 1200, x0 + 1500, y - 800, y + 800), top: 0.5, low: 0.5, for: 'door', depth: 1, of: 1 },
        { kind: 'slab', polygon: box(x0, x0 + 900, y + 3000, y + 4000), top: 1, low: 1, for: 'door' },
      ],
    } as never;
    const fl = f.elevation / 1000;
    const tops = (on: boolean) => {
      g.__FOCUS = { entryLevel: on };
      return drawnStepsOf(model).map((s) => +s.y.toFixed(3));
    };
    const r = (v: number) => +v.toFixed(3);
    expect(tops(false)).toEqual([r(fl - 0.03), r((fl - 0.03) / 2), r(fl - 0.03)]);
    expect(tops(true)).toEqual([r(fl - 0.21), r((fl - 0.21) / 2), r(fl - 0.03)]);
  });
});
