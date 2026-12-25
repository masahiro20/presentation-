// 街並みの見た目を、同じ場所・同じカメラ・同じ時刻で撮る（直す前と後を比べるため）。
// 使い方: `npx vite --port 8831` を起動してから
//   node scripts/town-shots.mjs fetch <data.json>            公開データを取って 1 つの JSON に保存（以後は通信しない）
//   node scripts/town-shots.mjs shoot <data.json> <outDir>   撮る（SHOTS=eye-noon,… で絞る・TOWN=off で想定の街並みを切る）
//   node scripts/town-shots.mjs probe <data.json> <outDir>   影の点検: 日なたと影の画面の明るさ・計算した影と画面の影の一致（TIMES=noon,… で絞る）
// 場所は PLACE=<鍵> で選ぶ（town-places.mjs。どれもお客様と関係のない公開の場所。無指定は第 1 段階の左京山駅の北東）
// PLACE を , で並べると、data.json と outDir を「場所ごとのフォルダ」として続けて行う（<data.json>/<鍵>.json・<outDir>/<鍵>/）
// NOROADS=1 で道の線、NOPHOTO=1 で航空写真を取れなかったときの見え方を撮る
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { PLACES } from './town-places.mjs';

const [mode, dataPath, outDir] = process.argv.slice(2);
const base = process.env.BASE ?? 'http://localhost:8831';
const placeKeys = (process.env.PLACE ?? 'sakyoyama').split(',');
/** 春分の昼・冬至の朝・春分の夕・冬至の昼・夏至の昼・冬至の日の入り前 */
const TIMES = { noon: [3, 20, 12], morning: [12, 22, 8.5], evening: [3, 20, 16.75], winter: [12, 22, 12], summer: [6, 21, 12], dusk: [12, 22, 16.2] };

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
  for (const key of placeKeys) {
    if (mode === 'probe') await probe(outDir, key);
    if (mode !== 'probe' || process.env.SHOTS) await shoot(outDir, key, process.env.SHOTS);
  }
  // LIVE=<ファイル>: 見ながら直すとき。ファイルに「出力先 カットの並び on|off 場所の並び」を書くと、読み込み直して撮り足す（LIVE_MIN 分まで。quit で終わる）
  const until = Date.now() + Number(process.env.LIVE_MIN ?? 12) * 60000;
  while (process.env.LIVE && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!existsSync(process.env.LIVE)) continue;
    const [dir, shots, off, keys] = readFileSync(process.env.LIVE, 'utf8').trim().split(/\s+/);
    rmSync(process.env.LIVE);
    if (dir === 'quit') break;
    for (const key of (keys ?? placeKeys.join(',')).split(',')) await (/^probe/.test(shots) ? probe(dir, key, shots === 'probe-bare') : shoot(dir, key, shots, off === 'off')).catch((e) => console.log('[error]', e.message));
    writeFileSync(`${dir}/done`, '');
  }
}
await browser.close();
process.exit(failed ? 1 : 0);

async function open(key) {
  body = readFileSync(dataOf(key), 'utf8');
  if (process.env.NOPHOTO) { const j = JSON.parse(body); j.env.aerial = null; body = JSON.stringify(j); }
  await page.goto("about:blank");
  await page.goto(`${base}/sun.html?project=${encodeURIComponent(base + '/__town.json')}#sim`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
  await page.waitForFunction(() => window.shell.currentId === 'sim' && window.__studyScene, null, { timeout: 60000 }).catch(async () => { await page.evaluate(() => window.shell.go('sim')); });
  await page.waitForTimeout(1500);
  // 見た目の確認が済むまで、想定の街並みは初めは出ていない（TOWN_READY）。撮るときは入れる
  if (process.env.TOWN !== 'off') await page.evaluate(async () => (await import('/src/sunstudy/townLook.ts')).setTownShown(window.__studyScene, true));
  // 想定の街並みは周辺が出てから後で足す: 出来上がりを待つ
  await page.waitForFunction(() => !window.__studyScene.userData.townPending, null, { timeout: 120000 });
}

async function shoot(dir, key, shots, off = process.env.TOWN === 'off') {
  const PLACE = PLACES[key];
  const outDir = outOf(dir, key);
  mkdirSync(outDir, { recursive: true });
  await open(key);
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
      if (s.groups.town) (await import('/src/sunstudy/townLook.ts')).setTownShown(s, !off);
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
    }, { v: views[v], t: TIMES[t], W, H, off });
    writeFileSync(`${outDir}/${name}.jpg`, Buffer.from(r.url.split(',')[1], 'base64'));
    console.log(key, name, JSON.stringify(r.n), r.town ? JSON.stringify(r.town) : '');
  }
}

/**
 * 影の点検。真上から同じ場面を 3 回撮る（ふつう・影なし = すべて日なた・太陽なし = すべて影）。
 * 1. 日なたと影の画面の明るさ（0..255）と比
 * 2. 地面の点ごとに、解析と同じ計算（isShadedStudy）と、画面の影が合うか
 */
async function probe(dir, key, bareArg = !!process.env.BARE) {
  const outDir = outOf(dir, key);
  mkdirSync(outDir, { recursive: true });
  await open(key);
  const out = {};
  // BARE=1: 想定の部品（軒・塀・車など）を隠し、実測の形の影だけで合わせる
  const bare = bareArg;
  for (const t of (process.env.TIMES || 'noon,morning,evening,winter,summer').split(',')) {
    const r = await page.evaluate(async ({ t, W, H, bare }) => {
      const s = window.__studyScene;
      const sun = await import('/src/sun/solar.ts');
      const env = await import('/src/sunstudy/environment.ts');
      const an = await import('/src/sunstudy/analysis.ts');
      const look = await import('/src/sunstudy/townLook.ts');
      const V = s.camera.position.constructor;
      s.pause(true);
      s.groups.sunpath.visible = s.groups.site.visible = false;
      const parts = s.groups.town.getObjectByName('assumed-town');
      if (parts) parts.visible = !bare;
      const f = window.study.frame;
      const sp = sun.sunPosition(sun.localDate(2026, t[0], t[1], t[2]), f.lat, f.lon);
      s.setSunDirection(sun.sunDirectionWorld(sp.azimuth, sp.elevation, 0), true);
      const cam = { pos: new V(0, 260, 0.01), target: new V(0, 0, 0), fov: 40 };
      const shot = async () => {
        s.applyView(cam);
        const im = new Image();
        im.src = await s.capture(W, H, 'image/png');
        await im.decode();
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(im, 0, 0);
        return { d: g.getImageData(0, 0, W, H).data, url: c.toDataURL('image/jpeg', 0.9) };
      };
      const A = await shot();
      s.sun.castShadow = false; s.scene.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
      const B = await shot();
      s.sun.visible = false;
      const C = await shot();
      s.sun.castShadow = true; s.sun.visible = true; s.scene.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
      s.applyView(cam);
      s.camera.aspect = W / H; s.camera.updateProjectionMatrix(); s.camera.updateMatrixWorld(true);
      const occ = an.buildStudyOccluder(s, { building: true, neighbors: true, terrain: true });
      const rings = [...window.study.neighbors.map((n) => n.ring)];
      const dist = (p, a, b) => { const x = b.e - a.e, y = b.n - a.n, l = x * x + y * y || 1; const k = Math.max(0, Math.min(1, ((p.e - a.e) * x + (p.n - a.n) * y) / l)); return Math.hypot(p.e - a.e - x * k, p.n - a.n - y * k); };
      const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i].n > p.n !== r[j].n > p.n && p.e < ((r[j].e - r[i].e) * (p.n - r[i].n)) / (r[j].n - r[i].n) + r[i].e) c = !c; return c; };
      const near = (p, d) => rings.some((r) => Math.abs(r[0].e - p.e) < 80 && Math.abs(r[0].n - p.n) < 80 && (inside(p, r) || r.some((a, i) => dist(p, a, r[(i + 1) % r.length]) < d)));
      const frame = await import('/src/sunstudy/types.ts');
      const site = window.study.sitePolygon.map((q) => frame.frameToLocal(f, q));
      const lum = (d, k) => 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
      const n = { points: 0, calcShade: 0, lost: 0, extra: 0, site: 0, siteLost: 0, siteExtra: 0, edge: 0, back: 0, backLit: 0 };
      const miss = []; // 敷地の中で合わない点 [東, 北, 画面, 日なた, 影]
      const lit = [], shd = [], rgbL = [0, 0, 0], rgbS = [0, 0, 0];
      const v = new V();
      const house = new Set();
      s.groups.building.traverse((o) => o.isMesh && house.add(o));
      // 解析と同じく、地形の面の上の点で比べる（格子の補間の高さだと、坂では面の下に潜って影になる）
      const ground = look.drawnGround(s.groups.terrain.children.find((o) => o.userData.terrain), env.groundY);
      for (let e = -105; e <= 105; e += 1.1) for (let q = -78; q <= 78; q += 1.1) {
        const p = { e, n: q };
        if (near(p, 1.3)) continue;
        const y = ground(e, q);
        const P = new V(e, y + 0.03, -q);
        // 建物に隠れて、カメラから見えない地面は除く
        if (an.isShadedStudy(occ, P, s.camera.position.clone().sub(P).normalize()) || an.isShadedStudy(occ, P, new V(0, 1, 0))) continue;
        const calc = an.isShadedStudy(occ, P, s.sunDir);
        // 影の縁（25 cm 以内）は、計算と画面のどちらでもよい
        const edge = [[0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]].some(([a, b]) => an.isShadedStudy(occ, new V(e + a, y + 0.03, -q + b), s.sunDir) !== calc);
        v.copy(P).project(s.camera);
        const px = Math.floor((v.x * 0.5 + 0.5) * W), py = Math.floor((0.5 - v.y * 0.5) * H);
        if (px < 1 || py < 1 || px >= W - 1 || py >= H - 1) continue;
        const k = (py * W + px) * 4;
        const a = lum(A.d, k), b = lum(B.d, k), c = lum(C.d, k);
        lit.push(b); shd.push(c);
        for (let i = 0; i < 3; i++) { rgbL[i] += B.d[k + i]; rgbS[i] += C.d[k + i]; }
        if (edge) { n.edge++; continue; }
        // 太陽に背を向けた斜面: 影が無くても直射が当たらず、日なたと影が同じ明るさなので、画面からは決められない（計算は影で正しい）
        if (Math.abs(b - c) < 12) { n.back++; if (!calc) n.backLit++; continue; }
        const scr = Math.abs(a - c) < Math.abs(a - b);
        const on = site.length > 2 && inside(p, site);
        n.points++; if (calc) n.calcShade++;
        if (calc && !scr) n.lost++;
        if (!calc && scr) n.extra++;
        if (on && calc !== scr) miss.push([+e.toFixed(1), +q.toFixed(1), Math.round(a), Math.round(b), Math.round(c)]);
        if (on) { n.site++; if (calc && !scr) n.siteLost++; if (!calc && scr) n.siteExtra++; }
      }
      const med = (x) => [...x].sort((a, b) => a - b)[x.length >> 1];
      const m = lit.length;
      return { elev: +sp.elevation.toFixed(1), lit: Math.round(med(lit)), shade: Math.round(med(shd)), ratio: +(med(shd) / med(lit)).toFixed(2), litRGB: rgbL.map((x) => Math.round(x / m)), shadeRGB: rgbS.map((x) => Math.round(x / m)), ...n, miss, url: A.url };
    }, { t: TIMES[t], W: 1600, H: 1200, bare });
    writeFileSync(`${outDir}/probe${bare ? '-bare' : ''}-${t}.jpg`, Buffer.from(r.url.split(',')[1], 'base64'));
    delete r.url;
    out[t] = r;
    console.log(key, bare ? 'probe-bare' : 'probe', t, JSON.stringify(r));
  }
  writeFileSync(`${outDir}/probe${bare ? '-bare' : ''}.json`, JSON.stringify(out, null, 1));
}
