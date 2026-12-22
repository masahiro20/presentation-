// 建物の配置（想定の家・計画の建物）の操作を、実際のポインターで試す自動テスト。外部通信は要らない。
// 使い方: node scripts/placement-test.mjs [baseUrl] [絵の書き出し先]
// 試すこと: 足す・動かす・回す（吸い付き）・大きさ・数字・複製・削除・Esc・取り消し・やり直し・指の操作（地図・3D・本体の日照）
import { chromium } from 'playwright-core';
import { globSync, mkdirSync } from 'node:fs';

const base = (process.argv[2] ?? 'http://localhost:5173').replace(/\/$/, '');
const out = process.argv[3] ?? 'test-output/placement';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? globSync('/opt/pw-browsers/chromium-*/chrome-linux*/chrome').sort().pop(), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const bad = [];
let n = 0;
const ok = (name, cond, info = '') => {
  n++;
  if (!cond) bad.push(name);
  console.log(`${cond ? 'ok  ' : 'NG  '}${name}${cond ? '' : ` ${typeof info === 'string' ? info : JSON.stringify(info)}`}`);
};
const near = (a, b, e = 0.02) => Math.abs(a - b) <= e;

function tools(page) {
  const wait = (ms) => page.waitForTimeout(ms);
  const center = async (sel) => {
    const l = page.locator(sel).filter({ visible: true });
    if (!(await l.count())) return null;
    const b = await l.first().boundingBox();
    return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  return {
    wait,
    center,
    shot: (name) => page.screenshot({ path: `${out}/${name}.png`, timeout: 180000 }).catch((e) => console.log(`絵が撮れない ${name} ${String(e).slice(0, 80)}`)),
    drag: async (a, dx, dy, { release = true, shift = false, mid } = {}) => {
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + (dx * i) / 8, a.y + (dy * i) / 8);
      await wait(250);
      if (mid) await mid();
      if (release) await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      await wait(500);
    },
    key: async (k) => {
      await page.keyboard.press(k);
      await wait(600);
    },
    say: () => page.locator('.pbar-say').filter({ visible: true }).first().innerText().catch(() => ''),
    toasts: () => page.locator('#toasts').innerText().catch(() => ''),
  };
}
async function open(opts, url) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.setDefaultTimeout(120000);
  page.on('pageerror', (e) => ok(`ページのエラー ${e.message}`, false));
  await page.goto(`${base}/${url}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
  return page;
}

/** 選んだ家 1 棟への一通りの操作（地図・3D・本体で同じ） */
async function houseOps(page, where, list, bodyPoint, camera) {
  const t = tools(page);
  const last = async () => (await list()).at(-1);
  const n0 = (await list()).length;
  // 動かす
  let a = await last();
  let at = await bodyPoint();
  const cam0 = await camera();
  await t.drag(at, 40, 24, { mid: () => t.shot(`${where}-move`) });
  let b = await last();
  ok(`${where}: つかんで動く`, Math.hypot(b.ce - a.ce, b.cn - a.cn) > 0.5 && b.rotDeg === a.rotDeg, { a, b });
  ok(`${where}: 家を動かしても視点は動かない`, (await camera()) === cam0);
  // 途中で Esc
  at = await bodyPoint();
  await t.drag(at, 50, 0, { release: false });
  ok(`${where}: 動かしている間は数字が出る`, await page.locator('.plo-read').filter({ visible: true }).count() > 0);
  await t.key('Escape');
  await page.mouse.up();
  await t.wait(300);
  ok(`${where}: 動かしている途中の Esc で元に戻る`, JSON.stringify(await last()) === JSON.stringify(b), await last());
  ok(`${where}: Esc の後も選んだまま`, !!(await t.center('.plo-knob')));
  // 回す
  const k = await t.center('.plo-knob');
  const cam1 = await camera();
  await t.drag(k, 90, 45, { mid: () => t.shot(`${where}-rotate`) });
  let c = await last();
  ok(`${where}: 丸で回る`, c.rotDeg !== b.rotDeg && near(c.ce, b.ce) && near(c.cn, b.cn), { b, c });
  ok(`${where}: 回しても視点は動かない`, (await camera()) === cam1);
  // Shift で自由に
  const k2 = await t.center('.plo-knob');
  await t.drag(k2, -23, 11, { shift: true });
  const c2 = await last();
  ok(`${where}: Shift を押しながらでも回る`, c2.rotDeg !== c.rotDeg, { c, c2 });
  // 大きさ
  const q = await t.center('.plo-corner');
  if (q) {
    const body = await bodyPoint();
    const L = Math.hypot(q.x - body.x, q.y - body.y) || 1;
    await t.drag(q, ((q.x - body.x) / L) * 30, ((q.y - body.y) / L) * 30, { mid: () => t.shot(`${where}-resize`) });
    const d = await last();
    ok(`${where}: 角で大きさが変わる`, (d.width !== c2.width || d.depth !== c2.depth) && d.rotDeg === c2.rotDeg, { c2, d });
    await t.key('Control+z');
    ok(`${where}: 大きさを取り消せる`, JSON.stringify(await last()) === JSON.stringify(c2));
  } else ok(`${where}: 角のつまみが見える`, false);
  // 数字
  const w = page.locator('.pcard-width').first();
  await w.fill('8.2');
  await w.press('Enter');
  await t.wait(500);
  ok(`${where}: 数字で幅を入れられる`, near((await last()).width, 8.2), await last());
  // 取り消しを続けて → やり直し
  for (let i = 0; i < 3; i++) await t.key('Control+z');
  ok(`${where}: 取り消しで回す前に戻る`, near((await last()).rotDeg, b.rotDeg, 1e-6), await last());
  await t.key('Control+Shift+z');
  ok(`${where}: やり直せる`, near((await last()).rotDeg, c.rotDeg, 1e-6), await last());
  // 矢印・R
  const e0 = await last();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await t.wait(500);
  ok(`${where}: 矢印で 0.1 m ずつ`, near((await last()).ce - e0.ce, 0.2), await last());
  // 複製・削除
  await page.getByRole('button', { name: '複製' }).filter({ visible: true }).first().click();
  await t.wait(600);
  ok(`${where}: 複製`, (await list()).length === n0 + 1);
  await t.shot(`${where}-dup`);
  await t.key('Delete');
  ok(`${where}: Delete で消える`, (await list()).length === n0);
  await t.key('Control+z');
  ok(`${where}: 消した家が戻る`, (await list()).length === n0 + 1);
  await t.key('Control+z');
  ok(`${where}: 複製も取り消せる`, (await list()).length === n0);
}

async function mapPart() {
  const page = await open({ viewport: { width: 1440, height: 900 } }, 'sun.html');
  const t = tools(page);
  await page.evaluate(() => document.querySelectorAll('details.fold').forEach((d) => (d.open = true)));
  await page.getByRole('button', { name: /デモを開く/ }).first().click();
  await page.waitForFunction(() => location.hash === '#model' && !document.querySelector('.modal-back'), null, { timeout: 180000 });
  await t.wait(2500);
  const list = () => page.evaluate(() => window.study.neighbors.filter((x) => x.planned).map((x) => ({ ...x.planned })));
  const place = () => page.evaluate(() => { const p = window.study.placement; return { h: p.headingDeg, e: p.offsetE, n: p.offsetN }; });

  // 計画の建物（3D）
  await t.shot('plan-start');
  const p0 = await place();
  const knob = await t.center('.plo-knob');
  ok('計画の建物: 開いたらつまみが出ている', !!knob);
  ok('計画の建物: 角のつまみは出ない', !(await t.center('.plo-corner')));
  await t.drag(knob, 80, 40, { mid: () => t.shot('plan-rotate') });
  const p1 = await place();
  ok('計画の建物: 丸で回る', p1.h !== p0.h && p1.e === p0.e, { p0, p1 });
  const mid = await page.evaluate(() => { const o = document.querySelector('.plo-outline').getBoundingClientRect(); return { x: o.left + o.width / 2, y: o.top + o.height / 2 }; });
  await t.drag(mid, 60, 0);
  const p2 = await place();
  ok('計画の建物: つかんで動く', Math.hypot(p2.e - p1.e, p2.n - p1.n) > 0.3 && p2.h === p1.h, { p1, p2 });
  await t.key('Control+z');
  ok('計画の建物: 動かしたのを取り消せる', JSON.stringify(await place()) === JSON.stringify(p1), await place());
  await t.key('Control+z');
  ok('計画の建物: 回したのを取り消せる', JSON.stringify(await place()) === JSON.stringify(p0), await place());
  await page.locator('.pstrip-deg').fill('30');
  await page.locator('.pstrip-deg').press('Enter');
  await t.wait(400);
  ok('計画の建物: 角度を数字で入れられる', near((await place()).h, 30), await place());
  await t.key('Control+z');
  await t.key('Escape');
  ok('計画の建物: Esc で選択が外れる', !(await t.center('.plo-knob')));
  await t.shot('plan-off');

  // 地図
  await page.locator('.steps .step').nth(0).evaluate((b) => b.click());
  await t.wait(2500);
  await t.shot('map-start');
  await page.locator('.pbar-btn[data-mode=add]').filter({ visible: true }).click();
  await page.mouse.move(640, 330);
  await page.mouse.move(645, 335);
  await t.wait(200);
  ok('地図: 置く前の見本が出る', !!(await page.locator('.plo-ghost').getAttribute('d')));
  await t.shot('map-ghost');
  const m0 = (await list()).length;
  await page.mouse.click(645, 335);
  await t.wait(500);
  ok('地図: 置いたらそのまま選ばれる', (await list()).length === m0 + 1 && !!(await t.center('.plo-knob')));
  await t.shot('map-placed');
  const outline = () => page.evaluate(() => { const o = [...document.querySelectorAll('.plo-outline')].find((x) => x.getBoundingClientRect().width > 5).getBoundingClientRect(); return { x: o.left + o.width / 2, y: o.top + o.height / 2 }; });
  const pin = () => page.evaluate(() => JSON.stringify([window.study.lat, window.study.lon]));
  await houseOps(page, '地図', list, outline, pin);
  await t.key('Escape');
  ok('地図: Esc で選択が外れる', !(await t.center('.plo-knob')));
  await page.locator('.pbar-btn[data-mode=add]').filter({ visible: true }).click();
  await t.key('Escape');
  ok('地図: 足すモードを Esc で抜ける', !/置く所/.test(await t.say()));

  // 日照の 3D
  await page.locator('.steps .step').nth(2).evaluate((b) => b.click());
  await t.wait(5000);
  await t.shot('sim-start');
  await page.locator('.pbar-btn[data-mode=add]').filter({ visible: true }).click();
  const cv = await page.evaluate(() => { const r = [...document.querySelectorAll('canvas')].find((c) => c.offsetWidth > 400).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  let s = { x: cv.x + cv.w * 0.32, y: cv.y + cv.h * 0.62 };
  await page.mouse.move(s.x - 4, s.y);
  await page.mouse.move(s.x, s.y);
  await t.wait(300);
  ok('3D: 置く前の見本が出る', !!(await page.locator('.plo-ghost').first().getAttribute('d')));
  await t.shot('sim-ghost');
  const s0 = (await list()).length;
  await page.mouse.click(s.x, s.y);
  await t.wait(1200);
  ok('3D: 置いたらそのまま選ばれる', (await list()).length === s0 + 1 && !!(await t.center('.plo-knob')), await t.toasts());
  await t.shot('sim-placed');
  await houseOps(page, '3D', list, outline, async () => 'x');
  await t.key('Escape');
  await t.shot('sim-off');
  await page.context().close();
}

async function mainPart() {
  const page = await open({ viewport: { width: 1200, height: 760 } }, '?sample=sample_house_A3.pdf#sun');
  const t = tools(page);
  await t.wait(6000);
  await t.shot('main-start');
  const hidden = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.pbar')].find((x) => x.offsetWidth).getBoundingClientRect();
    return [...document.querySelectorAll('.stage button')].filter((b) => !b.closest('.pbar') && b.offsetWidth).filter((b) => { const q = b.getBoundingClientRect(); return q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top; }).map((b) => b.textContent);
  });
  ok('本体: 帯がほかのボタンを隠さない', !hidden.length, hidden);
  ok('本体: 視点のボタンと日時の札が重ならない', !(await overlaps(page)).length, await overlaps(page));
  const dbg = (f, ...a) => page.evaluate(([f2, a2]) => window.__sunDebug.planned[f2](...a2), [f, a]);
  const list = () => dbg('list');
  const cv = await page.evaluate(() => { const r = [...document.querySelectorAll('canvas')].find((c) => c.offsetWidth > 400).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.locator('.pbar-btn[data-mode=add]').click();
  await t.wait(400);
  const at = { x: cv.x + cv.w * 0.7, y: cv.y + cv.h * 0.66 };
  await page.mouse.move(at.x - 4, at.y);
  await page.mouse.move(at.x, at.y);
  await t.wait(300);
  ok('本体: 置く前の見本が出る', !!(await page.locator('.plo-ghost').first().getAttribute('d')));
  await t.shot('main-ghost');
  await page.mouse.click(at.x, at.y);
  await t.wait(1500);
  ok('本体: 置いたらそのまま選ばれる', (await list()).length === 1 && !!(await t.center('.plo-knob')), await t.toasts());
  await t.shot('main-placed');
  const outline = () => page.evaluate(() => { const o = [...document.querySelectorAll('.plo-outline')].find((x) => x.getBoundingClientRect().width > 5).getBoundingClientRect(); return { x: o.left + o.width / 2, y: o.top + o.height / 2 }; });
  await houseOps(page, '本体', list, outline, async () => 'x');

  // 計画の建物
  await page.locator('.pbar-btn[data-mode=plan]').click();
  await t.wait(800);
  await t.shot('main-plan');
  const site = () => dbg('site');
  const s0 = await site();
  const h0 = (await list())[0];
  await t.drag(await t.center('.plo-knob'), 70, 40, { mid: () => t.shot('main-plan-rotate') });
  await t.wait(2500);
  const s1 = await site();
  ok('本体の計画の建物: 丸で回る', s1.north !== s0.north && s1.offsetE === s0.offsetE, { s0, s1 });
  ok('本体の計画の建物: 回しても想定の家は写真の上に残る', near((await list())[0].ce, h0.ce, 1e-6));
  await t.shot('main-plan-rotated');
  await t.drag(await outline(), 60, 10, { mid: () => t.shot('main-plan-move') });
  await t.wait(1500);
  const s2 = await site();
  ok('本体の計画の建物: つかんで動く', Math.hypot(s2.offsetE - s1.offsetE, s2.offsetN - s1.offsetN) > 0.3 && s2.north === s1.north, { s1, s2 });
  const h2 = (await list())[0];
  ok('本体の計画の建物: 動かしても想定の家は写真の上に残る', near(h2.ce + s2.offsetE, h0.ce + s0.offsetE) && near(h2.cn + s2.offsetN, h0.cn + s0.offsetN), { h0, h2 });
  await t.shot('main-plan-moved');
  await t.key('Control+z');
  await t.key('Control+z');
  await t.wait(2500);
  const s3 = await site();
  ok('本体の計画の建物: 2 回の取り消しで元どおり', near(s3.north, s0.north, 1e-6) && near(s3.offsetE, s0.offsetE, 1e-6), { s0, s3 });
  ok('本体: 想定の家も元の所', near((await list())[0].ce, h0.ce, 1e-6));
  await t.key('Escape');
  ok('本体: Esc で計画の建物のモードを抜ける', !(await dbg('plan')));
  await t.shot('main-off');
  await page.context().close();
}

/** 指（タブレットの縦・スマホ） */
async function touchPart(name, viewport) {
  const page = await open({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 1 }, 'sun.html');
  const t = tools(page);
  await page.evaluate(() => document.querySelectorAll('details.fold').forEach((d) => (d.open = true)));
  await page.getByRole('button', { name: /デモを開く/ }).first().click();
  await page.waitForFunction(() => location.hash === '#model' && !document.querySelector('.modal-back'), null, { timeout: 180000 });
  await t.wait(2500);
  await t.shot(`${name}-plan`);
  await page.evaluate(() => (document.querySelector('.steps').scrollLeft = 0));
  const st = await page.evaluate(() => [...document.querySelectorAll('.steps .step')].map((b) => { const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { w: Math.round(r.width), h: Math.round(r.height), hit: !!e && (e === b || b.contains(e)) && r.left >= 0 && r.right <= innerWidth }; }));
  ok(`${name}: 建設地・建物・日照の切り替えが全部見えて押せる`, st.length === 3 && st.every((x) => x.hit && x.w >= 60 && x.h >= 36), st);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id })) });
  const h = () => page.evaluate(() => { const p = window.study.placement; return JSON.stringify([p.headingDeg, p.offsetE, p.offsetN]); });
  const k = await t.center('.plo-knob');
  const size = await page.locator('.plo-knob').filter({ visible: true }).first().boundingBox();
  ok(`${name}: つまみが 44px 以上`, !!size && size.width >= 44 && size.height >= 44, size);
  const a = await h();
  if (k) {
    await touch('touchStart', [k]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: k.x + i * 8, y: k.y + i * 5 }]);
    // 2 本目の指で取り消し
    await touch('touchMove', [{ x: k.x + 50, y: k.y + 30 }]);
    await touch('touchStart', [{ x: k.x + 50, y: k.y + 30 }, { x: 60, y: k.y + 120 }]);
    await touch('touchEnd', []);
    await t.wait(400);
    ok(`${name}: 2 本目の指で取り消し`, (await h()) === a, await h());
    await touch('touchStart', [k]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: k.x + i * 8, y: k.y + i * 5 }]);
    await touch('touchEnd', []);
    await t.wait(400);
    ok(`${name}: 指で回る`, (await h()) !== a, await h());
  }
  await page.locator('.steps .step').nth(0).evaluate((b) => b.click());
  await t.wait(2500);
  await page.locator('.pbar-btn[data-mode=add]').filter({ visible: true }).tap();
  await t.wait(300);
  const m = await page.evaluate(() => { const r = [...document.querySelectorAll('.plo')].find((x) => x.offsetWidth > 100).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.4 }; });
  await page.touchscreen.tap(m.x, m.y);
  await t.wait(600);
  ok(`${name}: 指で置ける`, (await page.evaluate(() => window.study.neighbors.filter((x) => x.planned).length)) > 0 && !!(await t.center('.plo-knob')));
  await t.shot(`${name}-map`);
  await page.context().close();
}

/** 本体の日照を指で（タブレットの縦・スマホ） */
async function mainTouchPart(name, viewport) {
  const page = await open({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 1 }, '?sample=sample_house_A3.pdf#sun');
  const t = tools(page);
  await t.wait(6000);
  await page.waitForFunction(() => window.__sunDebug?.planned && [...document.querySelectorAll('.pbar')].some((x) => x.offsetWidth), null, { timeout: 120000 });
  await t.shot(`${name}-start`);
  ok(`${name}: 上の札とボタンが重ならない`, !(await overlaps(page)).length, await overlaps(page));
  const dbg = (f, ...a) => page.evaluate(([f2, a2]) => window.__sunDebug.planned[f2](...a2), [f, a]);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id })) });
  const dragT = async (a, dx, dy) => {
    await touch('touchStart', [a]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: a.x + (dx * i) / 8, y: a.y + (dy * i) / 8 }]);
    await t.wait(300);
    await touch('touchEnd', []);
    await t.wait(1200);
  };
  const outline = () => page.evaluate(() => { const o = [...document.querySelectorAll('.plo-outline')].find((x) => x.getBoundingClientRect().width > 5)?.getBoundingClientRect(); return o && { x: o.left + o.width / 2, y: o.top + o.height / 2 }; });
  const scroll0 = await page.evaluate(() => [scrollX, scrollY]);
  // 空いている所（帯・札・操作の列・時刻の帯に当たらない地面）を探して置く
  await page.locator('.pbar-btn[data-mode=add]').filter({ visible: true }).tap();
  await t.wait(400);
  const at = await page.evaluate(() => {
    const cv = [...document.querySelectorAll('canvas')].find((c) => c.offsetWidth > 300);
    const r = cv.getBoundingClientRect();
    for (const fy of [0.6, 0.55, 0.65, 0.5, 0.7]) for (const fx of [0.25, 0.2, 0.35, 0.65]) {
      const x = r.left + r.width * fx, y = r.top + r.height * fy;
      const e = document.elementFromPoint(x, y);
      if (e === cv || e?.closest('.plo')) return { x, y };
    }
    return null;
  });
  ok(`${name}: 地面を押せる所が画面に残っている`, !!at);
  if (at) await page.touchscreen.tap(at.x, at.y);
  await t.wait(1500);
  const list = () => dbg('list');
  ok(`${name}: 指で家を置ける`, (await list()).length === 1 && !!(await t.center('.plo-knob')), await t.toasts());
  await t.shot(`${name}-placed`);
  const size = await page.locator('.plo-knob').filter({ visible: true }).first().boundingBox().catch(() => null);
  ok(`${name}: つまみが 44px 以上`, !!size && size.width >= 44 && size.height >= 44, size);
  // つまみ・家の輪郭の上に、別のボタンが乗っていない
  const onTop = async (sel) => page.evaluate((q) => { const e = [...document.querySelectorAll(q)].find((x) => x.getBoundingClientRect().width > 5); if (!e) return 'なし'; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit && (hit === e || e.contains(hit) || hit.closest('.plo')) ? '' : hit?.className?.toString().slice(0, 40) || '外'; }, sel);
  ok(`${name}: つまみが隠れていない`, !(await onTop('.plo-knob')), await onTop('.plo-knob'));
  const a = (await list())[0];
  const k = await t.center('.plo-knob');
  if (a && k) {
    await dragT(k, 40, 26);
    const b = (await list())[0];
    ok(`${name}: 家を指で回せる`, JSON.stringify(b) !== JSON.stringify(a) && near(b.ce, a.ce, 0.05), { a, b });
    await dragT(await outline(), 30, 10);
    const c = (await list())[0];
    ok(`${name}: 家を指で動かせる`, Math.hypot(c.ce - b.ce, c.cn - b.cn) > 0.2, { b, c });
    // 2 本目の指で取り消し（つまんだまま拡大しようとしたとき）
    const o = await outline();
    await touch('touchStart', [o]);
    for (let i = 1; i <= 4; i++) await touch('touchMove', [{ x: o.x + i * 6, y: o.y }]);
    await touch('touchStart', [{ x: o.x + 24, y: o.y }, { x: o.x + 90, y: o.y + 60 }]);
    await touch('touchEnd', []);
    await t.wait(700);
    ok(`${name}: 2 本目の指で取り消し`, near((await list())[0].ce, c.ce, 0.02), { c, d: (await list())[0] });
    await page.locator('.pbar-undo').filter({ visible: true }).tap();
    await t.wait(700);
    ok(`${name}: 取り消しボタンを指で押せる`, near((await list())[0].ce, b.ce, 0.02), { b, d: (await list())[0] });
    await t.shot(`${name}-moved`);
  }
  // 計画の建物
  await page.locator('.pbar-btn[data-mode=plan]').filter({ visible: true }).tap();
  await t.wait(1200);
  await t.shot(`${name}-plan`);
  const s0 = await dbg('site');
  ok(`${name}: 計画の建物のつまみが隠れていない`, !(await onTop('.plo-knob')), await onTop('.plo-knob'));
  const pk = await t.center('.plo-knob');
  if (pk) {
    await dragT(pk, 40, 24);
    const s1 = await dbg('site');
    ok(`${name}: 計画の建物を指で回せる`, s1.north !== s0.north, { s0, s1 });
    await dragT(await outline(), 34, 8);
    const s2 = await dbg('site');
    ok(`${name}: 計画の建物を指で動かせる`, Math.hypot(s2.offsetE - s1.offsetE, s2.offsetN - s1.offsetN) > 0.2, { s1, s2 });
    await t.shot(`${name}-plan-moved`);
  }
  ok(`${name}: 指で動かしても画面が流れない`, JSON.stringify(await page.evaluate(() => [scrollX, scrollY])) === JSON.stringify(scroll0));
  await page.context().close();
}

/** 日照の画面の上の段（視点のボタン・日時の札・建物の帯・操作の列・時刻の帯）で、重なっている組 */
const overlaps = (page) => page.evaluate(() => {
  const els = [['視点', '.sun-top-l .view-tools'], ['日時の札', '.sun-badge'], ['帯', '.pbar'], ['操作の列', '.nav-tools'], ['時刻', '.overlay-bar']].flatMap(([n, q]) => [...document.querySelectorAll(q)].filter((e) => e.offsetWidth && getComputedStyle(e).visibility !== 'hidden').map((e) => [n, e.getBoundingClientRect()]));
  const out = [];
  for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
    const [a, b] = [els[i][1], els[j][1]];
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) out.push(`${els[i][0]}×${els[j][0]}`);
  }
  return out;
});

const only = process.env.ONLY?.split(',');
for (const [id, f] of [['sun', mapPart], ['main', mainPart], ['tablet', () => touchPart('tablet', { width: 820, height: 1180 })], ['phone', () => touchPart('phone', { width: 390, height: 844 })], ['maintablet', () => mainTouchPart('main-tablet', { width: 820, height: 1180 })], ['mainphone', () => mainTouchPart('main-phone', { width: 390, height: 844 })]]) {
  if (only && !only.includes(id)) continue;
  try {
    await f();
  } catch (e) {
    ok(`${id}: 最後まで動いた`, false, String(e).slice(0, 400));
  }
}
await browser.close();
console.log(`${n - bad.length}/${n} ok${bad.length ? `\nNG: ${bad.join(' / ')}` : ''}`);
process.exit(bad.length ? 1 : 0);
