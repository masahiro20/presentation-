// 3D の動かし方の点検（docs/specs/presentation-quality/issues/21-camera-orbit.md）:
// お客様に渡す体験リンク（view.html）で、マウスと指の操作を実際に送り、「ありえない見え方」になっていないかを数える。
//   node scripts/audit/orbit.mjs <モデルのフォルダ（shoot.mjs の出力 〜.model.json）> <出力フォルダ> [ベース URL]
//   ONLY=a,b で図面を絞る。SEED・STEPS で、でたらめ操作の種と手数を変える。
// 調べること:
//   1. 外観: でたらめな操作（左ドラッグ・右ドラッグ・ホイール）を続けて送っても、
//      家が画面から消えない・地面の下へ行かない・ひっくり返らない・空を見上げすぎない・真上を越えない
//   2. 室内: ドラッグはその場の見回し（立ち位置が動かない・上下 45° まで）。寄っても・指 2 本を広げても、部屋の外へ出ない
//   3. 輪切り模型: 回しても模型が遠ざからない・いつも上からのぞき込む
// 絵（お客様の家）と記録は出力フォルダに置く。リポジトリに入れない。issues が 1 つでもあれば終了コード 1。
import { chromium } from 'playwright-core';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, globSync } from 'node:fs';
import path from 'node:path';

const [inDir, outDir, base = 'http://localhost:8765/'] = process.argv.slice(2);
if (!inDir || !outDir) throw new Error('usage: orbit.mjs <modelDir> <outDir> [baseUrl]');
mkdirSync(outDir, { recursive: true });
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const STEPS = Number(process.env.STEPS ?? 30);
const files = readdirSync(inDir).filter((f) => /\.model\.json$/.test(f) && (!only || only.has(f.replace(/\.model\.json$/, '')))).sort();
const chromePath = globSync('/opt/pw-browsers/chromium-*/chrome-linux*/chrome').sort().pop();
const browser = await chromium.launch({ executablePath: chromePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

/** カメラの状態と、家が画面にどのくらい写っているか */
const camState = (page) =>
  page.evaluate(() => {
    const v = window.__view.viewer;
    const c = v.camera;
    const b = v.state.meta.bbox;
    const dir = c.getWorldDirection(c.position.clone());
    // 家の箱の中の 27 点のうち、画面に写っている点の割合
    let seen = 0;
    for (let i = 0; i < 27; i++) {
      const p = c.position.clone().set(b.min.x + ((b.max.x - b.min.x) * (i % 3)) / 2, b.min.y + ((b.max.y - b.min.y) * (Math.floor(i / 3) % 3)) / 2, b.min.z + ((b.max.z - b.min.z) * Math.floor(i / 9)) / 2);
      if (p.clone().applyMatrix4(c.matrixWorldInverse).z > -0.05) continue;
      p.project(c);
      if (Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1) seen++;
    }
    const hc = b.min.clone().add(b.max).multiplyScalar(0.5);
    const r = (n) => Math.round(n * 100) / 100;
    return {
      pos: c.position.toArray().map(r),
      pitch: r((Math.asin(dir.y) * 180) / Math.PI),
      upY: r(c.up.clone().applyQuaternion(c.quaternion).y),
      seen: r(seen / 27),
      far: r(c.position.distanceTo(hc)),
      ground: r(v.state.site.groundAt?.(c.position.x, c.position.z) ?? 0),
      room: v.roomAtCamera?.()?.ri.room.name ?? null,
      inBox: b.containsPoint(c.position),
    };
  });
const settle = async (page, max = 15000) => {
  let prev = '';
  for (const t0 = Date.now(); Date.now() - t0 < max; ) {
    await page.waitForTimeout(350);
    const cur = await page.evaluate(() => JSON.stringify([window.__view.viewer.camera.position.toArray().map((n) => Math.round(n * 200)), window.__view.viewer.controls.target.toArray().map((n) => Math.round(n * 200))]));
    if (cur === prev) return;
    prev = cur;
  }
};
const shot = async (page, file) => {
  const url = await page.evaluate(() => {
    const v = window.__view.viewer;
    v.renderer.render(v.scene, v.camera);
    return v.renderer.domElement.toDataURL('image/jpeg', 0.8);
  });
  writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
};
const drag = async (page, a, z, button = 'left') => {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(a.x + ((z.x - a.x) * i) / 12, a.y + ((z.y - a.y) * i) / 12);
    await page.waitForTimeout(16);
  }
  await page.mouse.up({ button });
  await settle(page);
};
const wheel = async (page, at, dy, n) => {
  await page.mouse.move(at.x, at.y);
  for (let i = 0; i < n; i++) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(120);
  }
  await settle(page);
};
const goto = async (page, pick) => {
  const ok = await page.evaluate((k) => {
    const v = window.__view.viewer;
    v.setNavMode('orbit');
    const all = v.shots(16 / 9);
    const s = all.find((x) => x.id === k) ?? all.find((x) => x.kind === k);
    if (s) v.applyShot(s, false);
    return !!s;
  }, pick);
  await settle(page, 8000);
  return ok;
};

const summary = [];
for (const f of files) {
  const id = f.replace(/\.model\.json$/, '');
  const dir = path.join(outDir, id);
  mkdirSync(dir, { recursive: true });
  const issues = [];
  const log = [];
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => issues.push('pageerror: ' + e.message.slice(0, 200)));
  try {
    const proj = { name: '点検', customer: '', company: '', model: JSON.parse(readFileSync(path.join(inDir, f), 'utf8')), design: {}, site: {} };
    await page.route('**/__proj/p.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(proj) }));
    await page.goto(base + 'view.html?p=' + encodeURIComponent(base + '__proj/p.json'), { waitUntil: 'commit', timeout: 180000 });
    await page.waitForFunction(() => !!window.__view?.viewer?.state && !document.querySelector('.vw-loading'), null, { timeout: 400000, polling: 1000 });
    await page.waitForTimeout(1500);
    const R = await page.evaluate(() => {
      const r = window.__view.viewer.renderer.domElement.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    const P = (fx, fy) => ({ x: Math.round(R.x + R.w * fx), y: Math.round(R.y + R.h * fy) });
    const note = async (label, flags, s) => {
      log.push({ label, flags, ...s });
      if (flags.length) {
        issues.push(`${label}: ${flags.join(',')}`);
        await shot(page, path.join(dir, `${String(log.length).padStart(3, '0')}_${flags.join('+')}.jpg`));
      }
    };

    // 1. 外観: でたらめな操作
    let seed = Number(process.env.SEED ?? 7);
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296), seed / 4294967296);
    await goto(page, 'ext-front');
    for (let i = 0; i < STEPS; i++) {
      const k = rnd();
      const a = P(0.08 + rnd() * 0.84, 0.08 + rnd() * 0.84);
      const z = P(0.05 + rnd() * 0.9, 0.05 + rnd() * 0.9);
      let label;
      if (k < 0.55) (label = `外観 ${i}: 左ドラッグ`), await drag(page, a, z);
      else if (k < 0.75) (label = `外観 ${i}: 右ドラッグ`), await drag(page, a, z, 'right');
      else if (k < 0.9) (label = `外観 ${i}: 寄る`), await wheel(page, a, -100, 2 + Math.floor(rnd() * 8));
      else (label = `外観 ${i}: 引く`), await wheel(page, a, 100, 2 + Math.floor(rnd() * 10));
      const s = await camState(page);
      const flags = [];
      if (s.seen === 0 && !s.inBox) flags.push('家が画面に無い');
      if (s.pos[1] < s.ground + 0.2) flags.push('地面の下');
      if (s.upY <= 0.05) flags.push('ひっくり返った');
      if (s.pitch > 35 && !s.room) flags.push('見上げすぎ');
      if (s.pitch < -86.5) flags.push('真上を越えた');
      await note(label, flags, s);
      if (i % 10 === 9) await shot(page, path.join(dir, `ext_${String(i).padStart(2, '0')}.jpg`));
    }

    // 2. 室内: その場の見回し・寄る・指 2 本を広げる
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i + 1, radiusX: 8, radiusY: 8, force: 1 })) });
    const interiors = await page.evaluate(() => window.__view.viewer.shots(16 / 9).filter((s) => s.kind === 'interior').map((s) => s.id));
    for (const sid of interiors.slice(0, 2)) {
      await goto(page, sid);
      const s0 = await camState(page);
      if (!s0.room) continue; // 構図が部屋の外（吹き抜けの上など）なら、室内の決まりの対象外
      for (const [a, z, what] of [[P(0.3, 0.5), P(0.75, 0.5), '横へ見回す'], [P(0.5, 0.7), P(0.5, 0.1), '上を見る'], [P(0.5, 0.2), P(0.5, 0.95), '下を見る'], [P(0.5, 0.2), P(0.5, 0.95), '下を見る']]) {
        await drag(page, a, z);
        const s = await camState(page);
        const flags = [];
        if (Math.hypot(s.pos[0] - s0.pos[0], s.pos[1] - s0.pos[1], s.pos[2] - s0.pos[2]) > 0.05) flags.push('立ち位置が動いた');
        if (Math.abs(s.pitch) > 46) flags.push('上下に向きすぎ');
        await note(`室内 ${sid}: ${what}`, flags, s);
      }
      await shot(page, path.join(dir, `int_${sid}_look.jpg`));
      await goto(page, sid);
      await wheel(page, P(0.5, 0.5), -100, 10);
      let s = await camState(page);
      await note(`室内 ${sid}: 寄る`, s.room ? [] : ['部屋の外へ出た'], s);
      await goto(page, sid);
      const lerp = (a, z, t) => ({ x: a.x + (z.x - a.x) * t, y: a.y + (z.y - a.y) * t });
      const [a1, z1, a2, z2] = [P(0.45, 0.5), P(0.15, 0.5), P(0.55, 0.5), P(0.85, 0.5)];
      await touch('touchStart', [a1]);
      await touch('touchStart', [a1, a2]);
      for (let i = 1; i <= 14; i++) {
        await touch('touchMove', [lerp(a1, z1, i / 14), lerp(a2, z2, i / 14)]);
        await page.waitForTimeout(16);
      }
      await touch('touchEnd', [z1]);
      await touch('touchEnd', []);
      await settle(page);
      s = await camState(page);
      await note(`室内 ${sid}: 指 2 本を広げる`, s.room ? [] : ['部屋の外へ出た'], s);
      await shot(page, path.join(dir, `int_${sid}_pinch.jpg`));
    }

    // 3. 輪切り模型: 回しても遠ざからない・上からのぞき込む
    if (await goto(page, 'cut-1')) {
      const s0 = await camState(page);
      for (const [a, z] of [[P(0.5, 0.6), P(0.5, 0.2)], [P(0.8, 0.8), P(0.5, 0.3)], [P(0.2, 0.5), P(0.8, 0.5)], [P(0.15, 0.85), P(0.6, 0.4)]]) {
        await drag(page, a, z);
        const s = await camState(page);
        const flags = [];
        if (s.far > s0.far * 1.1 + 0.5) flags.push('模型が遠ざかった');
        if (s.pitch > Math.max(-27, s0.pitch + 0.5)) flags.push('寝かせすぎ');
        await note('輪切り模型: 回す', flags, s);
      }
      await shot(page, path.join(dir, 'cut_after.jpg'));
    }
  } catch (e) {
    issues.push('点検が途中で止まった: ' + String(e).slice(0, 200));
  }
  await ctx.close();
  writeFileSync(path.join(dir, 'log.json'), JSON.stringify({ id, issues, log }, null, 1));
  summary.push({ id, issues });
  console.log(id, issues.length ? 'issues ' + issues.length : 'ok', issues.join(' / '));
}
await browser.close();
writeFileSync(path.join(outDir, 'orbit-summary.json'), JSON.stringify(summary, null, 1));
process.exit(summary.some((s) => s.issues.length) ? 1 : 0);
