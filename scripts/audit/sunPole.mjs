/**
 * 日照の検算: 高さ 10m の柱の影を、画面の影（影の画像から描いた絵）で測り、太陽高度から計算した長さ・向きと比べる。合格は長さの差 2% 以内。
 *   node scripts/audit/sunPole.mjs <開発用の画面 http://localhost:5173/> [図面 PDF]
 * 家のかわりに、日照の画面と同じ画面・同じ影の設定の中へ、柱と平らな地面だけを置いて真上から写す
 */
import { chromium } from 'playwright-core';

const [, , base, pdf = 'public/samples/sample_house_A3.pdf'] = process.argv;
const b = process.env.CDP ? await chromium.connectOverCDP(process.env.CDP) : await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await b.newContext({ viewport: { width: 900, height: 700 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('ERR', e.message));
await page.goto(new URL(`?focus=${process.env.FOCUS ?? 'all'}`, base).href);
await page.waitForTimeout(800);
await page.locator('input[accept*=pdf]').first().setInputFiles(pdf);
await page.waitForFunction(() => globalThis.__state?.model?.floors?.length, null, { timeout: 60000 });
page.evaluate(() => app.go('sun')).catch(() => {});
await page.waitForFunction(() => globalThis.__viewer?.userData?.sunCtx && document.querySelector('.sun-badge'), null, { timeout: 90000 });
await page.waitForTimeout(1500);
const rows = await page.evaluate(async () => {
  const THREE = globalThis.__THREE ?? (await import('/node_modules/.vite/deps/three.js'));
  const S = await import('/src/sun/solar.ts');
  const v = globalThis.__viewer;
  const c = v.sun.target.position.clone().setY(0);
  v.root.visible = false;
  const g = new THREE.Group();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0xffffff }));
  plane.receiveShadow = true;
  const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 10, 0.3).translate(0, 5, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }));
  pole.castShadow = true;
  g.add(plane, pole);
  g.position.copy(c);
  v.scene.add(g);
  const out = [];
  const N = 1024;
  const rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType });
  const gl = v.renderer;
  const lat = 35.1667;
  const lon = 136.9167;
  // 冬至の朝・昼、春分の午後（名古屋）。柱の影がいちばん長い・短い・斜めの 3 つ
  for (const [name, m, d, h] of [['冬至 9:00', 12, 22, 9], ['冬至 12:00', 12, 22, 12], ['春分 15:00', 3, 20, 15], ['夏至 9:00', 6, 21, 9]]) {
    const s = S.sunPosition(S.localDate(2026, m, d, h), lat, lon);
    const dir = S.sunDirectionWorld(s.azimuth, s.elevation, 0);
    const want = 10 / Math.tan((s.elevation * Math.PI) / 180);
    v.setSunCoverage?.({ radius: Math.max(20, want + 4), y0: -1, y1: 11, top: 11 });
    v.setSunDirection(dir, false);
    if (!v.sunCoverage) v.fitShadowTo(c.clone().setY(5), want + 6, false);
    const half = want + 3;
    const cam = new THREE.OrthographicCamera(-half, half, half, -half, 1, 200);
    cam.position.set(c.x, 60, c.z);
    cam.up.set(0, 0, -1);
    cam.lookAt(c.x, 0, c.z);
    // 柱そのものは真上から見ると 0.3m の四角。影だけを数えるため、写すときは柱を見えなくする（影は落とす）
    pole.material.colorWrite = false;
    pole.material.depthWrite = false;
    v.sun.visible = true;
    gl.shadowMap.needsUpdate = true;
    const auto = gl.shadowMap.autoUpdate;
    gl.shadowMap.autoUpdate = true;
    gl.setRenderTarget(rt);
    gl.clear();
    gl.render(v.scene, cam);
    const buf = new Float32Array(N * N * 4);
    gl.readRenderTargetPixels(rt, 0, 0, N, N, buf);
    gl.setRenderTarget(null);
    gl.shadowMap.autoUpdate = auto;
    // 影の向きに沿って、柱の中心から明るさの半分になる所まで
    const hx = -dir.x / Math.hypot(dir.x, dir.z);
    const hz = -dir.z / Math.hypot(dir.x, dir.z);
    const at = (x, z) => buf[4 * (Math.min(N - 1, Math.max(0, Math.round(((-z + half) / (2 * half)) * N - 0.5))) * N + Math.min(N - 1, Math.max(0, Math.round(((x + half) / (2 * half)) * N - 0.5))))];
    const lit = at(-hx * 2.5, -hz * 2.5);
    const dark = at(hx * want * 0.5, hz * want * 0.5);
    let len = 0;
    for (let t = want * 0.5; t < half; t += 0.005) {
      if (at(hx * t, hz * t) > (lit + dark) / 2) break;
      len = t;
    }
    // 向き: 影の先のほう（8 割の所）で、左右に振って暗い所の真ん中を探す
    let sw = 0;
    let sa = 0;
    for (let a = -6; a <= 6; a += 0.05) {
      const r = (a * Math.PI) / 180;
      const x = hx * Math.cos(r) - hz * Math.sin(r);
      const z = hx * Math.sin(r) + hz * Math.cos(r);
      const w = Math.max(0, lit - at(x * want * 0.8, z * want * 0.8));
      sw += w;
      sa += w * a;
    }
    // 四角い柱の影の先は、柱の幅の半分（影の向きに測った分）だけ先へ出る
    const edge = 0.15 * (Math.abs(hx) + Math.abs(hz)) * 0 + 0.15 / Math.max(Math.abs(hx), Math.abs(hz));
    out.push({ name, elevation: +s.elevation.toFixed(2), azimuth: +s.azimuth.toFixed(2), want: +want.toFixed(3), got: +(len - edge).toFixed(3), lengthDiff: +(((len - edge) / want - 1) * 100).toFixed(2), angleDiff: +(sa / sw).toFixed(2), contrast: +(lit / Math.max(1e-6, dark)).toFixed(1) });
  }
  return out;
});
console.table(rows);
await ctx.close();
const ok = rows.every((r) => Math.abs(r.lengthDiff) <= 2 && Math.abs(r.angleDiff) <= 0.5);
console.log(ok ? '合格（長さの差 2% 以内・向きの差 0.5 度以内）' : '不合格');
process.exit(ok ? 0 : 1);
