// 街並みの見た目を、同じ場所・同じカメラ・同じ時刻で撮る（直す前と後を比べるため）。
// 使い方: `npx vite --port 8831` を起動してから
//   node scripts/town-shots.mjs fetch <data.json>            公開データを取って 1 つの JSON に保存（以後は通信しない）
//   node scripts/town-shots.mjs shoot <data.json> <outDir>   撮る（SHOTS=eye-noon,… で絞る・TOWN=off で想定の街並みを切る）
// 場所は PLACE=<鍵> で選ぶ（town-places.mjs。どれもお客様と関係のない公開の場所。無指定は第 1 段階の左京山駅の北東）
// PLACE を , で並べると、data.json と outDir を「場所ごとのフォルダ」として続けて行う（<data.json>/<鍵>.json・<outDir>/<鍵>/）
// NOROADS=1 で道の線、NOPHOTO=1 で航空写真を取れなかったときの見え方を撮る
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { PLACES } from './town-places.mjs';

const [mode, dataPath, outDir] = process.argv.slice(2);
const base = process.env.BASE ?? 'http://localhost:8831';
const placeKeys = (process.env.PLACE ?? 'sakyoyama').split(',');

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--ignore-certificate-errors'],
});
const page = await browser.newPage({ viewport: { width: Number(process.env.VW ?? 1280), height: 760 } });
let failed = 0;
page.on('pageerror', (e) => { failed++; console.log('[pageerror]', e.message); });
page.on('console', (m) => { if (/error|warn/.test(m.type()) && !/404|CERT|ERR_|GPU stall|GL Driver/.test(m.text())) console.log(`[${m.type()}]`, m.text().slice(0, 400)); });

const many = placeKeys.length > 1 || !dataPath.endsWith('.json');
const dataOf = (key) => (many ? `${dataPath}/${key}.json` : dataPath);
const outOf = (dir, key) => (many ? `${dir}/${key}` : dir);
let body = '';

if (mode === 'fetch') for (const key of placeKeys) {
  const PLACE = PLACES[key];
  const PIN = { lat: PLACE.lat, lon: PLACE.lon };
  await page.goto(`${base}/sun.html`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
  await page.locator('input.coord-latlon').fill(`${PIN.lat}, ${PIN.lon}`);
  await page.getByRole('button', { name: 'この座標にピンを置く' }).click();
  await page.waitForFunction(() => !!window.study?.frame, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: /この場所で周辺環境を読み込む/ }).click();
  await page.waitForFunction(() => window.study.env.loaded && !window.study.env.loading && !document.querySelector('.modal-back'), null, { timeout: 300000 });
  if (!(await page.getByRole('button', { name: /サンプル/ }).count())) await page.getByRole('button', { name: /建物/ }).first().click();
  await page.getByRole('button', { name: /サンプル/ }).first().click();
  await page.waitForFunction(() => window.study?.model, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  const json = await page.evaluate(async ({ PIN, P }) => {
    const st = window.study;
    st.name = '街並みの確認用';
    st.customer = '';
    st.frame.address = P.name;
    const mLat = 111132.9, mLon = 111319.5 * Math.cos((PIN.lat * Math.PI) / 180);
    st.sitePolygon = P.site.map(([e, n]) => ({ lat: PIN.lat + n / mLat, lon: PIN.lon + e / mLon }));
    st.placement.headingDeg = P.heading;
    st.placement.offsetE = P.offset[0];
    st.placement.offsetN = P.offset[1];
    const m = await import('/src/sunstudy/project.ts');
    return JSON.stringify(m.serializeProject());
  }, { PIN, P: PLACE });
  writeFileSync(dataOf(key), json);
  console.log('saved', key, (json.length / 1e6).toFixed(1), 'MB');
} else {
  await page.route('**/__town.json', (r) => r.fulfill({ contentType: 'application/json', body }));
  if (process.env.NOROADS) await page.route('**/optimal_bvmap-v1/**', (r) => r.abort());
  for (const key of placeKeys) await shoot(outDir, key, process.env.SHOTS);
  // LIVE=<ファイル>: 見ながら直すとき。ファイルに「出力先 カットの並び on|off 場所の並び」を書くと、読み込み直して撮り足す（LIVE_MIN 分まで。quit で終わる）
  const until = Date.now() + Number(process.env.LIVE_MIN ?? 12) * 60000;
  while (process.env.LIVE && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!existsSync(process.env.LIVE)) continue;
    const [dir, shots, off, keys] = readFileSync(process.env.LIVE, 'utf8').trim().split(/\s+/);
    rmSync(process.env.LIVE);
    if (dir === 'quit') break;
    for (const key of (keys ?? placeKeys.join(',')).split(',')) await shoot(dir, key, shots, off === 'off').catch((e) => console.log('[error]', e.message));
    writeFileSync(`${dir}/done`, '');
  }
}
await browser.close();
process.exit(failed ? 1 : 0);

async function shoot(dir, key, shots, off = process.env.TOWN === 'off') {
  const PLACE = PLACES[key];
  const outDir = outOf(dir, key);
  mkdirSync(outDir, { recursive: true });
  body = readFileSync(dataOf(key), 'utf8');
  if (process.env.NOPHOTO) { const j = JSON.parse(body); j.env.aerial = null; body = JSON.stringify(j); }
  await page.goto("about:blank");
  await page.goto(`${base}/sun.html?project=${encodeURIComponent(base + '/__town.json')}#sim`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
  await page.waitForFunction(() => window.shell.currentId === 'sim' && window.__studyScene, null, { timeout: 60000 }).catch(async () => { await page.evaluate(() => window.shell.go('sim')); });
  await page.waitForTimeout(1500);
  // 想定の街並みは周辺が出てから後で足す: 出来上がりを待つ
  await page.waitForFunction(() => !window.__studyScene.userData.townPending, null, { timeout: 120000 });
  if (process.env.UI) await page.screenshot({ path: `${outDir}/ui.png` });
  const views = {
    // 人の目の高さ: 前の道の、少し離れた所から敷地の方を見る
    eye: { pos: [PLACE.eye.from[0], 1.6, -PLACE.eye.from[1]], target: [PLACE.eye.to[0], 3.0, -PLACE.eye.to[1]], fov: PLACE.eye.fov },
    // 人の目の高さ: 道の先を見通す
    street: { pos: [PLACE.street.from[0], 1.6, -PLACE.street.from[1]], target: [PLACE.street.to[0], 2.4, -PLACE.street.to[1]], fov: PLACE.street.fov },
    // 人の目の高さ: 家の前を近くから
    yard: { pos: [PLACE.yard.from[0], 1.6, -PLACE.yard.from[1]], target: [PLACE.yard.to[0], 2.2, -PLACE.yard.to[1]], fov: PLACE.yard.fov },
    oblique: { pos: [38, 26, 44], target: [2, 1, -2], fov: 45 },
    bird: { pos: [70, 95, 120], target: [0, 0, -8], fov: 42 },
    top: { pos: [0, 190, 0.01], target: [0, 0, 0], fov: 40 },
  };
  const times = { noon: [3, 20, 12], morning: [12, 22, 8.5], evening: [3, 20, 16.75] };
  const want = (shots || 'eye-noon,eye-morning,eye-evening,street-noon,oblique-noon,oblique-morning,oblique-evening,bird-noon,bird-morning,bird-evening,top-noon').split(',');
  const W = Number(process.env.W ?? 1600), H = Number(process.env.H ?? 900);
  for (const name of want) {
    const [v, t] = name.split('-');
    const r = await page.evaluate(async ({ v, t, W, H, off }) => {
      const s = window.__studyScene;
      const sun = await import('/src/sun/solar.ts');
      const V = s.camera.position.constructor;
      s.pause(true);
      s.groups.sunpath.visible = false;
      // 切った状態 = 街並みを足す前と同じ画面
      if (off && s.groups.town) (await import('/src/sunstudy/townLook.ts')).setTownShown(s, false);
      const f = window.study.frame;
      const sp = sun.sunPosition(sun.localDate(2026, t[0], t[1], t[2]), f.lat, f.lon);
      s.setSunDirection(sun.sunDirectionWorld(sp.azimuth, sp.elevation, 0), true);
      const env = await import('/src/sunstudy/environment.ts');
      const gy = v.pos[1] < 5 ? env.groundYWorld(v.pos[0], v.pos[2]) : 0;
      s.applyView({ pos: new V(v.pos[0], v.pos[1] + gy, v.pos[2]), target: new V(v.target[0], v.target[1] + gy, v.target[2]), fov: v.fov });
      const info = s.renderer.info;
      info.autoReset = false; info.reset();
      const url = await s.capture(W, H);
      const n = { calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures, elev: +sp.elevation.toFixed(1) };
      info.autoReset = true;
      return { url, n, town: s.userData.townStats };
    }, { v: views[v], t: times[t], W, H, off });
    writeFileSync(`${outDir}/${name}.jpg`, Buffer.from(r.url.split(',')[1], 'base64'));
    console.log(key, name, JSON.stringify(r.n), r.town ? JSON.stringify(r.town) : '');
  }
}
