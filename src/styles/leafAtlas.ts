/**
 * 葉の絵（スイッチ realPlants）。1 区画に葉 1 枚の表（中央の脈・側脈・縁の濃さ・色むら）を描く。
 * 横 4 種 × 縦 4 段（上の段 = 日の当たる若い葉、下の段 = 茂みの奥の濃い葉）。輪郭は形（plants3d.ts）が持つので、切り抜きは無い。
 */
import * as THREE from 'three';
import { mulberry32 } from './noise';

export const LEAF_ATLAS = { cols: 4, rows: 4 };
const cache = new Map<string, THREE.Texture>();

export function leafAtlasTexture(light: string, dark: string, seed = 5): THREE.Texture {
  const key = [light, dark, seed].join();
  const hit = cache.get(key);
  if (hit) return hit;
  const [W, H] = [256, 128];
  const c = document.createElement('canvas');
  c.width = W * LEAF_ATLAS.cols;
  c.height = H * LEAF_ATLAS.rows;
  const g = c.getContext('2d')!;
  const rnd = mulberry32(seed);
  const A = new THREE.Color(light);
  const B = new THREE.Color(dark);
  const css = (k: THREE.Color, m = 1, a = 1) => {
    const s = k.clone().multiplyScalar(m).convertLinearToSRGB();
    return `rgba(${[s.r, s.g, s.b].map((v) => Math.round(Math.min(1, v) * 255)).join(',')},${a})`;
  };
  for (let r = 0; r < LEAF_ATLAS.rows; r++)
    for (let q = 0; q < LEAF_ATLAS.cols; q++) {
      const base = A.clone().lerp(B, r / (LEAF_ATLAS.rows - 1));
      // 葉ごとの色の違い（黄み・青み）
      base.offsetHSL((rnd() - 0.5) * 0.025, (rnd() - 0.5) * 0.08, 0);
      g.save();
      g.translate(q * W, r * H);
      g.beginPath();
      g.rect(0, 0, W, H);
      g.clip();
      const grad = g.createLinearGradient(0, 0, W, 0);
      grad.addColorStop(0, css(base, 1.12));
      grad.addColorStop(0.55, css(base));
      grad.addColorStop(1, css(base, 0.86));
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
      // 色むら
      for (let i = 0; i < 60; i++) {
        g.fillStyle = css(base, 0.75 + rnd() * 0.55, 0.16);
        g.beginPath();
        g.ellipse(rnd() * W, rnd() * H, 6 + rnd() * 22, 3 + rnd() * 8, rnd() * 3, 0, Math.PI * 2);
        g.fill();
      }
      // 側脈
      g.lineWidth = 1.6;
      for (let i = 1; i < 9; i++)
        for (const s of [-1, 1]) {
          const x = (i / 9.5) * W;
          g.strokeStyle = css(base, 1.35, 0.5);
          g.beginPath();
          g.moveTo(x, H / 2);
          g.quadraticCurveTo(x + 18, H / 2 + s * 30, x + 46, H / 2 + s * 62);
          g.stroke();
        }
      // 中央の脈
      g.strokeStyle = css(base, 1.75, 0.85);
      g.lineWidth = 3.4;
      g.beginPath();
      g.moveTo(0, H / 2);
      g.lineTo(W, H / 2);
      g.stroke();
      g.restore();
    }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  cache.set(key, t);
  return t;
}
