import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { EXTERIOR_STYLES } from '../src/styles/presets';
import { parseSample } from './pdfNode';

/** 玄関の土間に面する外壁の足元（wallFeet）: 壁の下端と土間の間に、80mm のすき間を残さない */
const g = globalThis as { __FOCUS?: Record<string, boolean> };
afterEach(() => void delete g.__FOCUS);

describe('下がった床に面する外壁の足元', () => {
  it('入れると、1 階の床より下に壁の面が足される。切なら何も変わらない', async () => {
    const model = await parseSample('sample_house_A3.pdf');
    const low = (on: boolean) => {
      g.__FOCUS = { wallFeet: on };
      const { mb } = buildBuilding(model, { exterior: EXTERIOR_STYLES[0] });
      const fl = (model.floors[0].elevation ?? 0) / 1000;
      let n = 0;
      let min = Infinity;
      mb.build(() => new THREE.MeshBasicMaterial()).traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !/^int\.(wall|accent)/.test(String(m.userData.matKey))) return;
        const p = m.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i += 3) {
          const y = [0, 1, 2].map((k) => p.getY(i + k));
          // 壁の下端（床 −100）から下だけにある面
          if (Math.max(...y) < fl - 0.095 && Math.max(...y) - Math.min(...y) > 0.05) n++, (min = Math.min(min, ...y));
        }
      });
      return { n, min: +(min - fl).toFixed(3) };
    };
    const [off, on] = [low(false), low(true)];
    expect(on.n).toBeGreaterThan(off.n);
    // 土間（−180）まで届く
    expect(on.min).toBeLessThanOrEqual(-0.18);
    expect(on.min).toBeGreaterThan(-0.2);
  });
});
