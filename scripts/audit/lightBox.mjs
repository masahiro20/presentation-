/**
 * 白い箱の部屋で、焼いた光を貼った画面の絵と、Blender（Cycles）の絵の明るさの差を測る。合格は、面ごとの平均で 5% 以内。
 *   node scripts/audit/lightBox.mjs <開発用の画面 http://localhost:5173/> <bpy の入った python> [出力フォルダ]
 */
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, , base, python, out = join(tmpdir(), 'light-box')] = process.argv;
mkdirSync(out, { recursive: true });
const w = 160;
const h = 100;
const cam = { pos: [3.4, 1.5, 4.6], target: [1.4, 0.95, 0.6], fov: 62, w, h };
writeFileSync(join(out, 'cam.json'), JSON.stringify(cam));
const b = process.env.CDP ? await chromium.connectOverCDP(process.env.CDP) : await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await b.newContext()).newPage();
page.on('pageerror', (e) => console.log('ERR', e.message));
await page.goto(new URL('materials.html?focus=bakedLight', base).href);
page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load') && console.log('画面のエラー', m.text().slice(0, 400)));
let bad = 0;
for (const night of [false, true]) {
  const name = join(out, night ? 'night' : 'day');
  const r = await page.evaluate(async (n) => {
    const m = await import('/src/light/boxCheck.ts');
    const { glb, job } = await m.boxJob(n);
    return { glb: [...new Uint8Array(glb)], job };
  }, night);
  // 画面の側だけを直して確かめ直すとき（REUSE=1）は、前に焼いたものを使う
  const reuse = process.env.REUSE && existsSync(`${name}.light_ref.json`);
  if (!reuse) writeFileSync(`${name}.glb`, Buffer.from(r.glb));
  writeFileSync(`${name}.json`, JSON.stringify(r.job));
  if (!reuse) execFileSync(python, ['scripts/blender/bake_light.py', `${name}.glb`, `${name}.json`, `${name}.light`, '160'], { env: { ...process.env, REF_CAM: join(out, 'cam.json') }, stdio: 'ignore' });
  const ref = JSON.parse(readFileSync(`${name}.light_ref.json`, 'utf8'));
  const got = await page.evaluate(async ([file, n, W, H, c]) => (await import('/src/light/boxCheck.ts')).boxRender(new Uint8Array(file).buffer, n, W, H, c), [[...readFileSync(`${name}.light`)], night, w, h, cam]);
  writeFileSync(`${name}_got.json`, JSON.stringify(got));
  // 面ごと: 画素の視線を箱に当てて、どの面かを決める
  const f = [0, 1, 2].map((i) => cam.target[i] - cam.pos[i]);
  const len = Math.hypot(...f);
  const F = f.map((x) => x / len);
  const R = [-F[2], 0, F[0]].map((x) => x / Math.hypot(F[0], F[2]));
  const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  const t = Math.tan((cam.fov * Math.PI) / 360);
  const box = [4, 2.5, 5];
  const sum = {};
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = ((x + 0.5) / w - 0.5) * 2 * t * (w / h);
      const sy = (0.5 - (y + 0.5) / h) * 2 * t;
      const d = F.map((v, i) => v + R[i] * sx + U[i] * sy);
      const hit = [0, 1, 2].map((i) => ((d[i] > 0 ? box[i] : 0) - cam.pos[i]) / d[i]);
      const k = hit.indexOf(Math.min(...hit));
      const p = d.map((v, i) => cam.pos[i] + v * hit[k]);
      // 台に当たる視線は「台」。光の点で照らす物の誤差として、分けて出す
      let face = [d[0] > 0 ? '赤い壁' : '左の壁', d[1] > 0 ? '天井' : '床', '奥の壁'][k];
      for (let s = 0; s < 1; s += 0.01) {
        const q = d.map((v, i) => cam.pos[i] + v * hit[k] * s);
        if (q[0] > 1 && q[0] < 1.8 && q[2] > 1 && q[2] < 1.8 && q[1] < 0.4) face = '台（光の点）';
      }
      // 面の角・日だまりの縁は、画素の位置のずれが混ざるので外す
      if (face !== '台（光の点）' && p.some((v, i) => i !== k && (v < 0.06 || v > box[i] - 0.06))) continue;
      const i = (y * w + x) * 3;
      const s = (sum[face] ??= { a: [0, 0, 0], b: [0, 0, 0], n: 0 });
      for (let c = 0; c < 3; c++) {
        s.a[c] += ref[i + c];
        s.b[c] += got[i + c];
      }
      s.n++;
    }
  console.log(night ? '夜（照明 1 灯）' : '昼（太陽と空）');
  for (const [k, s] of Object.entries(sum)) {
    const e = s.a.map((v, c) => (s.b[c] / v - 1) * 100);
    const ng = k !== '台（光の点）' && e.some((v) => Math.abs(v) > 5);
    if (ng) bad++;
    console.log(`  ${k.padEnd(8, '　')} Blender ${(s.a[1] / s.n).toFixed(4)}  画面 ${(s.b[1] / s.n).toFixed(4)}  差 赤 ${e[0].toFixed(1)}% 緑 ${e[1].toFixed(1)}% 青 ${e[2].toFixed(1)}%${ng ? '  ← 5% を超えた' : ''}`);
  }
}
console.log(bad ? `不合格 ${bad} 面` : '合格（面ごとの平均の差 5% 以内）');
process.exit(bad ? 1 : 0);
