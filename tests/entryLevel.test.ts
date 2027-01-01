import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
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
