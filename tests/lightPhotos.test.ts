import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import means from '../src/styles/photoMeans.json';
import { applyPhotoTone, photoTone } from '../src/styles/photoTone';
import { photoToneTable } from '../src/styles/photoTextures';

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

describe('描くときの色合わせ（lightPhotos）', () => {
  it('写真を塗り直していたときと同じ色になる（8 ビットの丸めの範囲）', () => {
    for (const [mean, target, detail] of [
      [[0.36, 0.21, 0.1], [0.5, 0.3, 0.15], 0.7],
      [[0.27, 0.25, 0.2], [0.85, 0.84, 0.8], 0.4],
      [[0.1, 0.1, 0.09], [0.02, 0.02, 0.02], 1],
    ] as [number[], number[], number][]) {
      const t = photoTone(mean as [number, number, number], target as [number, number, number], detail, 0.5, 1);
      for (let ch = 0; ch < 3; ch++) {
        const table = photoToneTable(mean[ch], target[ch] / mean[ch], detail);
        for (let v = 0; v < 256; v++) {
          const now = Math.min(1, Math.max(0, lin(v / 255) * t.gain[ch] + t.bias[ch]));
          const was = lin(table[v] / 255);
          expect(Math.abs(now - was)).toBeLessThan(0.006);
        }
      }
    }
  });

  it('材料の写し（切り口・階段の裏など）にも、色合わせが付いて行く', () => {
    const m = applyPhotoTone(new THREE.MeshStandardMaterial(), photoTone([0.3, 0.3, 0.3], [0.6, 0.6, 0.6], 1, 0.5, 1));
    const c = m.clone();
    const shader = { uniforms: {} as Record<string, unknown>, fragmentShader: '#include <map_pars_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>' };
    c.onBeforeCompile(shader as never, null as never);
    expect(shader.fragmentShader).toContain('phTone( texture2D( map, vMapUv ) )');
    expect(Object.keys(shader.uniforms)).toEqual(['phGain', 'phBias', 'phRough']);
    expect(c.customProgramCacheKey()).toBe(m.customProgramCacheKey());
  });

  it('使う素材には、縮めた写真 3 枚・見本板用の写真・平均の色がそろっている', () => {
    const ids = [...readFileSync('src/styles/photoTextures.ts', 'utf8').matchAll(/\bid: '([a-z0-9_]+)'/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(8);
    for (const id of new Set(ids)) {
      for (const f of ['diff.ktx2', 'nor.ktx2', 'rough.ktx2', 'chip.webp', 'diff.jpg']) expect(existsSync(`public/tex/${id}/${f}`), `${id}/${f}`).toBe(true);
      expect(means).toHaveProperty(id);
    }
  });
});
