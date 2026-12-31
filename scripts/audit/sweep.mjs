// 動作エラーの自動チェック（バグ総点検）: 図面を 1 件読み込み、
//  1. 各ステップの側パネルのボタン・折りたたみ・セレクトを順に触る
//  2. 図面読込の方眼の道具（選択〜屋根）をひとつずつ使う（クリック・描く・Esc・Delete。屋根は点を打って足し、選び、消す）
//  3. 3D の「窓・戸」の道具の各モード（窓・戸／天井高／シャッター／屋根）でパネルを触り、3D をクリックする
// を行い、ページのエラー（pageerror・console.error）と、押せなかったボタンを拾う。押さなかったボタンは理由ごとに数えて出す（log.json の skipped に名前）。
// node scripts/audit/sweep.mjs <pdf> <outDir> [base]   （dist を http.server 8765 で配っておく）
// 機械のメモリ不足でブラウザが途中で落とされたときは、落ちた段から先だけを回し直せる:
//   SWEEP_ONLY='資料|往復' node scripts/audit/sweep.mjs <pdf> <outDir>
//   （段の名前 = import・方眼・3D道具・各ステップの名前・往復 に当てる正規表現。当たらない段は触らずに通り過ぎる）
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync, globSync } from 'node:fs';
const [pdf, out, base = 'http://localhost:8765/'] = process.argv.slice(2);
// 環境変数 FOCUS=all（または fastRead,focusMode など）で、軽くする切り替えを入れて点検する（src/core/focusSwitches.ts）
const focus = process.env.FOCUS ? `?focus=${process.env.FOCUS}` : '';
if (!pdf || !out) {
  console.error('usage: node scripts/audit/sweep.mjs <pdf> <outDir> [base]');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const ONLY = process.env.SWEEP_ONLY ? new RegExp(process.env.SWEEP_ONLY) : null;
const wanted = (part) => !ONLY || ONLY.test(part);
const chromePath = globSync('/opt/pw-browsers/chromium-*/chrome-linux*/chrome').sort().pop();
const browser = await chromium.launch({ executablePath: chromePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const log = [];
let cur = 'start';
page.on('pageerror', (e) => log.push({ step: cur, kind: 'pageerror', msg: e.message.slice(0, 300) }));
page.on('console', (m) => {
  if (m.type() !== 'error' || /404|favicon|ERR_|net::|CERT/.test(m.text())) return;
  // 外部サービス（地図・周辺建物・標高）の混雑（429）・一時停止（502〜504）は、こちらの画面の不具合ではない。別枠で数えて知らせる
  // （同じ日に点検を何度も回すと、日照の周辺データの取得で 429 が返ることがある）
  const external = /Failed to load resource: the server responded with a status of (429|502|503|504)/.test(m.text());
  log.push({ step: cur, kind: external ? 'external' : 'console', msg: m.text().slice(0, 300) });
});
page.on('dialog', (d) => d.dismiss().catch(() => {}));
// 新しいタブ（印刷用）は閉じる
ctx.on('page', (p) => p.waitForLoadState('domcontentloaded').then(() => p.close()).catch(() => {}));
await page.goto(base + focus + '#import');
await page.waitForTimeout(2500);
await page.locator('input[accept*="pdf"]').first().setInputFiles({ name: 'sweep.pdf', mimeType: 'application/pdf', buffer: readFileSync(pdf) });
await page.getByRole('button', { name: /3D パースを作成する/ }).waitFor({ timeout: 180000 });
await page.waitForTimeout(1500);
// 触らないボタン（破壊的・時間がかかる・外部）
const SKIP = /3D パース|提案一式|別の PDF|再解析|保存|評価用|読み込む|取得|検索|動画|体験リンク|お客様に渡す|仕上げ（外部）|ZIP|PDF|印刷|ダウンロード|書き出|削除|やめる|消す|リセット|開く|3DS|点群|Google|API|ファイル|写真|ログ|送る|(?<!プロンプト集（いつでも)コピー|照合をやめる|比較をやめる|(?<!標準に)戻す/;
/** ページごと落ちたか（メモリ不足など）。続けても全部失敗するので、そこで止めて 1 件の crash として出す */
const crashed = (e) => /Target crashed|Target page, context or browser has been closed/.test(String(e?.message ?? e));
/**
 * 進行モーダル（資料の自動作成・日照の解析など）は中止せず、終わるまで待つ（最長 900 秒）。
 * 以前は 220ms 後に「中止」を押していたが、重い描画の間はクリックが届かず作成が続き、
 * 「ステップを往復」で 1 番目のボタンが 90 秒押せない原因になっていた。待てば本番の一気通貫の動作も点検できる
 */
const settleProgress = async (label) => {
  const prog = page.locator('.modal.progress');
  if (!(await prog.count().catch(() => 0))) return;
  const t0 = Date.now();
  const done = await prog.first().waitFor({ state: 'detached', timeout: 900000 }).then(() => true).catch((e) => {
    if (crashed(e)) throw e;
    return false;
  });
  const sec = Math.round((Date.now() - t0) / 1000);
  log.push({ step: cur, kind: done ? 'progress' : 'check', msg: done ? `${label}: ${sec} 秒で完了` : `${label}: 900 秒たっても終わらない（中止して続ける）` });
};
const closeModals = async () => {
  const modal = page.locator('.modal-back').last();
  if (await modal.count()) {
    const close = modal.locator('button', { hasText: /^(閉じる|やめる|中止|×)$/ }).last();
    if (await close.count()) await close.click({ timeout: 2000 }).catch(() => {});
    else await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelectorAll('.modal-back').forEach((m) => m.remove()));
  }
};
/**
 * 画面の応答が落ち着くまで待つ（返事が 2 回続けて 300ms 未満。最長 60 秒）。GPU の無い点検の機械では 3D の 1 コマに 1〜2 秒掛かり、
 * 描いている間に押すと時間切れになる。隠れている・消えたボタンは、落ち着いてから押しても押せないので、見落とさない。
 * 待った長さは覚えておき、長く固まるボタンが分かるように最後に出す
 */
const waitCalm = async () => {
  const t0 = Date.now();
  for (let calm = 0; calm < 2 && Date.now() - t0 < 60000; ) {
    const t = Date.now();
    await page.evaluate(() => 1);
    calm = Date.now() - t < 300 ? calm + 1 : 0;
    await page.waitForTimeout(80);
  }
  return Date.now() - t0;
};
const slow = [];
/** 範囲の中のボタンを順に押し、セレクトを切り替えて戻す */
const sweepIn = async (name, scope, { maxButtons = 120, skip = SKIP } = {}) => {
  cur = name;
  await page.evaluate(() => { for (const d of document.querySelectorAll('aside details, .side details, .pe-panel details, .furn-tool details')) d.open = true; });
  await page.waitForTimeout(200);
  const btns = scope.locator('button');
  const n = await btns.count();
  let clicked = 0;
  // 押さなかった理由ごとの名前
  const left = { 隠れている: [], 今は押せない: [], 名前が無い: [], 飛ばす決まり: [] };
  for (let i = 0; i < Math.min(n, maxButtons); i++) {
    const b = btns.nth(i);
    let label = '';
    try {
      const visible = await b.isVisible();
      label = (visible ? await b.innerText() : ((await b.textContent().catch(() => '')) ?? '')).trim().replace(/\s+/g, ' ').slice(0, 30);
      if (!visible) { left.隠れている.push(label); continue; }
      if (!(await b.isEnabled())) { left.今は押せない.push(label); continue; }
      if (!label) { left.名前が無い.push((await b.getAttribute('title')) ?? (await b.getAttribute('class')) ?? ''); continue; }
      if (skip.test(label) || skip.test((await b.getAttribute('title')) ?? '')) { left.飛ばす決まり.push(label); continue; }
      const before = log.length;
      await waitCalm();
      await b.click({ timeout: 5000, noWaitAfter: true });
      clicked++;
      await page.waitForTimeout(220);
      // 押すと動き続ける物（経路の再生）は、動き出したのを見てから止める（止めないと、最後まで画面が動き続けて次が押せない）
      const stop = page.locator('aside button', { hasText: '■ 止める' });
      if (await stop.count()) {
        await page.waitForTimeout(3000);
        await stop.first().click({ timeout: 30000 });
        if (await stop.count()) log.push({ step: name, kind: 'check', msg: `${label}: 「止める」を押しても止まらない` });
      }
      slow.push({ step: name, label, ms: await waitCalm() });
      await settleProgress(label);
      await closeModals();
      if (log.length > before) log.push({ step: name, kind: 'after-click', msg: label });
    } catch (e) {
      if (crashed(e)) throw new Error(`${label || 'ボタン'} の所でページが落ちた: ${String(e.message).split('\n')[0]}`);
      // 押せたが、始まった重い描画で返事が 5 秒に間に合わなかっただけのとき（資料の自動作成など）は、進行モーダルが出ている。
      // 押せなかったと数えて先へ進むと、後のボタンが全部モーダルに隠れて「資料」の段が 1 つも点検できていなかった
      await page.waitForTimeout(300).catch(() => {});
      if (await page.locator('.modal.progress').count().catch(() => 0)) {
        clicked++;
        await settleProgress(label);
        await closeModals();
        continue;
      }
      // 押せなかった（ほかの要素に隠れている・途中で作り直された）: エラーとは分けて数える
      log.push({ step: name, kind: /Timeout/.test(String(e.message)) ? 'unclickable' : 'click-failed', msg: `${label}: ${String(e.message).split('\n')[0].slice(0, 120)}${(String(e.message).match(/<[^\n]*intercepts pointer events|element is not (?:stable|visible|enabled)|scrolling into view/) ?? [''])[0].slice(0, 160).replace(/^(?=.)/, ' / ')}` });
    }
  }
  const sels = scope.locator('select');
  const sn = await sels.count();
  for (let i = 0; i < Math.min(sn, 40); i++) {
    const s = sels.nth(i);
    try {
      if (!(await s.isVisible())) continue;
      const opts = await s.locator('option').evaluateAll((os) => os.map((o) => o.value));
      const v0 = await s.inputValue();
      const other = opts.find((v) => v !== v0);
      if (other == null) continue;
      await s.selectOption(other, { timeout: 6000 });
      await page.waitForTimeout(250);
      if (await s.isVisible().catch(() => false)) await s.selectOption(v0, { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
    } catch (e) {
      log.push({ step: name, kind: 'select-failed', msg: String(e.message).split('\n')[0].slice(0, 120) });
    }
  }
  log.push({ step: name, kind: 'summary', msg: `buttons ${n}, clicked ${clicked}, selects ${sn}（${Object.entries(left).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}`).join('・') || (n ? '全部押した' : 'ボタンが無い')}）`, skipped: left });
  await page.evaluate(() => document.querySelectorAll('.modal-back').forEach((m) => m.remove()));
};
const shot = (file) => page.screenshot({ path: `${out}/${file}`, timeout: 60000 }).catch((e) => log.push({ step: cur, kind: 'screenshot-failed', msg: String(e.message).split('\n')[0].slice(0, 120) }));
const sweepSide = async (name) => {
  // 側パネルがタブに分かれている画面（パース）は、タブをひとつずつ開いて、その中を点検する。
  // 以前はタブのボタンも順に押していたので、最後のタブだけが開いたままになり、ほかのタブの中は「隠れている」として飛ばしていた
  const tabs = page.locator('aside .side-tabs .side-tab');
  const names = await tabs.allInnerTexts();
  for (const t of names) {
    cur = `${name}:${t}`;
    try {
      await waitCalm();
      await tabs.filter({ hasText: t }).first().click({ timeout: 10000 });
    } catch (e) {
      log.push({ step: cur, kind: 'check', msg: `タブを開けなかった: ${String(e.message).split('\n')[0].slice(0, 120)}` });
      continue;
    }
    const pane = page.locator('aside .tab-pane:visible');
    if (!(await pane.locator('button, input, select').count())) log.push({ step: cur, kind: 'check', msg: 'タブの中が空' });
    await sweepIn(cur, pane);
    await shot(`${name}_${t}.png`);
  }
  if (!names.length) await sweepIn(name, page.locator('aside, .side').first());
  await shot(`${name}.png`);
};

/** 方眼の修正画面: 図面座標 mm → 画面座標 */
const svgPoint = (x, y) =>
  page.evaluate(([x, y]) => {
    const svg = document.querySelector('.pe-svg');
    const pt = svg.createSVGPoint();
    pt.x = x;
    pt.y = y;
    const q = pt.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, [x, y]);
/**
 * 建物の外（庭）に取った 3m 角の四角の 4 点（図面座標 mm）。全部の階の外形の外で、方眼の画面に見えている所
 * （1 階の右だけを見ていたら、2・3 階が 1 階より大きい家（事例03）では点が画面の外に出て、屋根の道具の確認が空振りしていた）
 */
const yardSquare = () =>
  page.evaluate(() => {
    const m = window.__state.model;
    const pts = m.floors.flatMap((f) => (f.outline.flat().length ? f.outline.flat() : f.walls.flatMap((w) => [w.a, w.b])));
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const sq = (x0, y0, S) => [
      { x: x0, y: y0 },
      { x: x0 + S, y: y0 },
      { x: x0 + S, y: y0 + S },
      { x: x0, y: y0 + S },
    ];
    const cands = [];
    // 家が方眼いっぱいに写る図面（庭の余白が 1.5m 角に足りない）では、小さい四角・家に近い四角も試す
    // （余白が無いと、画面の外の四角に落ちて「点を打った屋根が足されなかった」が毎回出ていた）
    for (const S of [1500, 1000])
      for (const g of [600, 400, 250]) cands.push(sq(maxX + g, cy - S / 2, S), sq(minX - g - S, cy - S / 2, S), sq(cx - S / 2, maxY + g, S), sq(cx - S / 2, minY - g - S, S), sq(maxX + g, maxY + g, S), sq(minX - g - S, maxY + g, S));
    const svg = document.querySelector('.pe-svg');
    if (!svg) return cands[0];
    const r = svg.getBoundingClientRect();
    const ctm = svg.getScreenCTM();
    // 方眼の上に重なるパネル・説明の帯に隠れる所は使わない
    const covers = [...document.querySelectorAll('.pe-panel, .pe-tip')].filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect());
    const onScreen = (p) => {
      const pt = svg.createSVGPoint();
      pt.x = p.x;
      pt.y = p.y;
      const q = pt.matrixTransform(ctm);
      if (!(q.x > r.left + 10 && q.x < r.right - 10 && q.y > r.top + 10 && q.y < r.bottom - 10)) return false;
      return !covers.some((c) => q.x > c.left - 6 && q.x < c.right + 6 && q.y > c.top - 6 && q.y < c.bottom + 6);
    };
    return cands.find((c) => c.every(onScreen)) ?? cands[0];
  });
/**
 * 3D で見えている庭の、対角の 2 点（図面座標 mm と地面の高さ m）。画面を格子状に指して地面（芝・土間・道路）に当たった点から、
 * 縦横とも 1.5 m 以上離れた 2 点を選ぶ。2 点で張る四角は建物（外形の 600 mm 外まで）に掛からない。
 * 道路側の低い視点では建物の裏の庭が隠れていて、クリックが建物の床に当たり「小さすぎます」になっていた（第 36〜40 巡の点検で毎回出ていた 1 件）。
 * 建物のまわりに決め打ちの四角を置く方法は、カメラ・パネルの位置しだいで全部隠れることがあった（第 41 巡）。
 * 角を「高さ 5 cm の点」として画面に写して確かめる方法は、低い視点だと 5 cm の差で数十 cm ずれて全部落ちた（第 42 巡: 事例01 1st）
 * → 実際に指して当たった地面の点（高さ付き）だけを使う。
 */
const yardSquare3d = () =>
  page.evaluate(() => {
    const v = window.__viewer;
    const m = window.__state.model;
    if (!v || !m) return null;
    const pts = m.floors.flatMap((f) => (f.outline.flat().length ? f.outline.flat() : f.walls.flatMap((w) => [w.a, w.b])));
    const M = 600;
    const box = { minX: Math.min(...pts.map((p) => p.x)) - M, maxX: Math.max(...pts.map((p) => p.x)) + M, minY: Math.min(...pts.map((p) => p.y)) - M, maxY: Math.max(...pts.map((p) => p.y)) + M };
    const nearHouse = (p) => p.x > box.minX && p.x < box.maxX && p.y > box.minY && p.y < box.maxY;
    const r = v.renderer.domElement.getBoundingClientRect();
    // 画面の点 → 地面の点（パネル・帯に隠れている所、地面より上の物に当たる所は null）
    const groundAt = (sx, sy) => {
      if (!(sx > r.left + 12 && sx < r.right - 12 && sy > r.top + 12 && sy < r.bottom - 12)) return null;
      if (document.elementFromPoint(sx, sy) !== v.renderer.domElement) return null;
      const hit = v.pickHit({ x: ((sx - r.left) / r.width) * 2 - 1, y: -((sy - r.top) / r.height) * 2 + 1 });
      // 芝・土間・道路は外構（landscape）の面。木・フェンスなど地面より上の物に当たったら地面ではない
      if (!hit || !['ground', 'building', 'landscape'].includes(hit.group) || hit.point.y > 0.6) return null;
      return { x: Math.round(hit.point.x * 1000), y: Math.round(hit.point.z * 1000), h: hit.point.y };
    };
    const hits = [];
    for (let fy = 0.3; fy < 0.95; fy += 0.04)
      for (let fx = 0.35; fx < 0.92; fx += 0.04) {
        const g = groundAt(r.left + r.width * fx, r.top + r.height * fy);
        if (g && !nearHouse(g)) hits.push(g);
      }
    // 2 点で張る四角が建物に掛からない（四角の 4 つの角と中心が外形の外。建物をまたぐ大きな四角は使わない）
    const S = 1500;
    for (const a of hits)
      for (const c of hits) {
        const dx = Math.abs(c.x - a.x);
        const dy = Math.abs(c.y - a.y);
        if (dx < S || dy < S || dx > 4000 || dy > 4000) continue;
        const corners = [a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }, { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }];
        if (corners.some(nearHouse)) continue;
        return [a, { x: c.x, y: a.y, h: a.h }, c, { x: a.x, y: c.y, h: c.h }];
      }
    return null;
  });
/** 建物の中の点（1 階のいちばん大きい部屋の文字の位置） */
const insidePoint = () =>
  page.evaluate(() => {
    const f = window.__state.model.floors[0];
    const r = f.rooms.slice().sort((a, b) => b.area - a.area)[0];
    return r ? { x: r.labelPos.x, y: r.labelPos.y } : { x: 0, y: 0 };
  });

/** 2. 方眼の道具を順に使う */
const sweepPlanEditor = async () => {
  cur = '方眼';
  // 側パネルの総当たりで「図面で見る」に切り替わっていることがあるので、方眼に戻す
  const editMode = page.locator('.imp-mode button', { hasText: '方眼で直す' });
  if (await editMode.count()) await editMode.click({ timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(400);
  if (!(await page.locator('.pe-svg').isVisible().catch(() => false))) {
    log.push({ step: cur, kind: 'check', msg: '方眼の修正画面が出ていない' });
    return;
  }
  const tools = page.locator('.pe-tools button');
  const n = await tools.count();
  const svg = page.locator('.pe-svg');
  const inside = await insidePoint();
  const sq = await yardSquare();
  for (let i = 0; i < n; i++) {
    const label = (await tools.nth(i).innerText()).trim();
    cur = `方眼:${label}`;
    const before = log.length;
    try {
      await tools.nth(i).click({ timeout: 3000 });
      await page.waitForTimeout(250);
      const a = await svgPoint(inside.x, inside.y);
      const b = await svgPoint(sq[0].x, sq[0].y);
      // 中を動いてクリック、庭をクリック、少しドラッグ、Esc
      await page.mouse.move(a.x, a.y);
      await page.mouse.move(a.x + 20, a.y + 10);
      await page.mouse.click(a.x, a.y);
      await page.waitForTimeout(200);
      await page.mouse.move(b.x, b.y);
      await page.mouse.down();
      await page.mouse.move(b.x + 40, b.y + 30, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(200);
      if (label === '柱') {
        // 柱を置く → 選ぶのをやめる → もう一度クリックして選ぶ → Delete。置く前の下絵がクリックを横取りすると選べない
        const posts = () => page.evaluate(() => window.__state.model.floors.reduce((k, f) => k + (f.posts?.length ?? 0), 0));
        const n0 = await posts();
        const q = await svgPoint(sq[2].x, sq[2].y);
        await page.mouse.move(q.x, q.y);
        await page.mouse.click(q.x, q.y);
        await page.waitForTimeout(200);
        if ((await posts()) !== n0 + 1) log.push({ step: cur, kind: 'check', msg: '柱を置けなかった' });
        await page.keyboard.press('Escape');
        await page.mouse.move(q.x + 60, q.y + 40);
        await page.mouse.move(q.x, q.y);
        await page.mouse.click(q.x, q.y);
        await page.waitForTimeout(200);
        await page.keyboard.press('Delete');
        await page.waitForTimeout(200);
        const n1 = await posts();
        if (n1 !== n0) log.push({ step: cur, kind: 'check', msg: `柱を選んで Delete しても消えなかった（${n0} → ${n1}）` });
      }
      if (label === '途中の床') {
        // 建物の中の部屋を選ぶ → 高さの候補を押す → 途中の床が 1 つ増える → Delete で元に戻る
        const hand = () => page.evaluate(() => window.__state.model.floors.reduce((k, f) => k + (f.midLevels ?? []).filter((m) => m.hand).length, 0));
        const n0 = await hand();
        await page.mouse.click(a.x, a.y);
        await page.waitForTimeout(300);
        const preset = page.locator('.pe-panel .segmented button').first();
        if (await preset.count()) {
          await preset.click({ timeout: 3000 });
          await page.waitForTimeout(600);
          if ((await hand()) !== n0 + 1) log.push({ step: cur, kind: 'check', msg: '高さを押しても途中の床ができない' });
          await sweepIn(`${cur}:パネル`, page.locator('.pe-panel'), { skip: /消す|やめる|戻す|削除/ });
          await page.mouse.move(a.x, a.y);
          await page.keyboard.press('Delete');
          await page.waitForTimeout(600);
          if ((await hand()) !== n0) log.push({ step: cur, kind: 'check', msg: '途中の床を Delete しても消えない' });
        }
      }
      if (label === '屋根') {
        // 点を打って四角の屋根を足す → 選ぶ → パネルを触る → Delete で消す → 屋根なしの範囲も描いて消す
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
        // 図面から読んだ屋根（loop を持つ手直し）が元からある家がある: 数ではなく id で、足したものだけを見る
        const loops = () => page.evaluate(() => (window.__state.model.roofPatches ?? []).filter((p) => p.loop).map((p) => p.id));
        const had = await loops();
        // 屋根の道具では右にパネルが出る。最初に決めた四角がその下に隠れる家があるので、パネルを避けて取り直す
        const sq = await yardSquare();
        for (const p of sq) {
          const c = await svgPoint(p.x, p.y);
          await page.mouse.move(c.x, c.y);
          await page.mouse.click(c.x, c.y);
          await page.waitForTimeout(120);
        }
        await page.keyboard.press('Enter');
        await page.waitForTimeout(400);
        const added = (await loops()).filter((id) => !had.includes(id));
        if (added.length !== 1) log.push({ step: cur, kind: 'check', msg: '点を打った屋根が足されなかった' });
        const mid = await svgPoint((sq[0].x + sq[2].x) / 2, (sq[0].y + sq[2].y) / 2);
        await page.mouse.click(mid.x, mid.y);
        await page.waitForTimeout(300);
        const selected = await page.locator('.pe-panel').innerText().catch(() => '');
        if (!/足した屋根/.test(selected)) log.push({ step: cur, kind: 'check', msg: `足した屋根を選べなかった: ${selected.replace(/\s+/g, ' ').slice(0, 80)}` });
        await sweepIn(`${cur}:パネル`, page.locator('.pe-panel'), { skip: /消す|やめる|戻す|描く|足す/ });
        // 角をドラッグ
        // 選ぶと右のパネルが縦に伸びて、図の右寄りの角を隠すことがある。隠れた角の上でドラッグすると、
        // パネルの「選ぶのをやめる」を押してしまうので、いちばん上に出ている角だけをつまむ
        const hnd = page.locator('.pe-roof-handle');
        if (await hnd.count()) {
          const at = await hnd.evaluateAll((els) => {
            for (const e of els) {
              const b = e.getBoundingClientRect();
              const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
              if (document.elementFromPoint(c.x, c.y) === e) return c;
            }
            return null;
          });
          if (at) {
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
            await page.mouse.move(at.x - 30, at.y + 25, { steps: 5 });
            await page.mouse.up();
            await page.waitForTimeout(300);
          } else log.push({ step: cur, kind: 'note', msg: '角のつまみがパネルに隠れていて、ドラッグの確認を省いた' });
        } else log.push({ step: cur, kind: 'check', msg: '角のつまみが出ていない' });
        await shot('方眼_屋根.png');
        // 屋根なしの範囲にして戻す
        const omitBtn = page.locator('.pe-panel button', { hasText: '屋根なしの範囲にする' });
        if (await omitBtn.count()) {
          await omitBtn.click({ timeout: 2000 });
          await page.waitForTimeout(300);
          const back = page.locator('.pe-panel button', { hasText: 'この範囲に屋根を掛ける' });
          if (await back.count()) await back.click({ timeout: 2000 });
          await page.waitForTimeout(300);
        }
        await page.keyboard.press('Delete');
        await page.waitForTimeout(300);
        const now = await loops();
        const left = now.filter((id) => added.includes(id)).length;
        if (left) log.push({ step: cur, kind: 'check', msg: `Delete で消えなかった（残り ${left}）` });
        const lost = had.filter((id) => !now.includes(id)).length;
        if (lost) log.push({ step: cur, kind: 'check', msg: `Delete で、元からあった屋根まで消えた（${lost}）` });
        // Ctrl+Z で戻し、もう一度 Ctrl+Z で足す前へ
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(250);
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(250);
        // 自動の塊（この階の屋根）をクリックして掛け方を切妻に → おまかせに戻す
        // 角のつまみのドラッグなどで見える範囲がずれ、塊が画面の外に出ることがあるので、先に「全体」で戻す
        await page.locator('button', { hasText: /^全体$/ }).first().click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300);
        const massPt = await page.evaluate(() => {
          const lv = document.querySelector('.pe-tabs .dark')?.textContent?.replace(/[^0-9]/g, '') ?? '1';
          const g = document.querySelector(`.pe-roof[data-level="${lv}"]`) ?? document.querySelector('.pe-roof');
          return g ? { x: +g.dataset.cx, y: +g.dataset.cy } : null;
        });
        const inA = await svgPoint(massPt?.x ?? inside.x, massPt?.y ?? inside.y);
        const onRoof = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('svg'), [inA.x, inA.y]);
        if (!onRoof) log.push({ step: cur, kind: 'note', msg: '屋根の塊の真ん中が画面の外かパネルの下にある' });
        await page.mouse.click(inA.x, inA.y);
        await page.waitForTimeout(300);
        const gable = page.locator('.pe-panel .segmented button', { hasText: /^切妻$/ }).first();
        if (await gable.count()) {
          await gable.click({ timeout: 2000 });
          await page.waitForTimeout(400);
          const auto = page.locator('.pe-panel .segmented button', { hasText: /^おまかせ$/ }).first();
          if (await auto.count()) await auto.click({ timeout: 2000 });
          await page.waitForTimeout(300);
        } else log.push({ step: cur, kind: 'check', msg: '建物の中をクリックしても屋根の塊を選べなかった' });
      } else {
        await sweepIn(`${cur}:パネル`, page.locator('.pe-panel'), { skip: /消す|やめる|戻す|削除/ });
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(150);
      await page.keyboard.press('Escape');
    } catch (e) {
      log.push({ step: cur, kind: 'tool-failed', msg: String(e.message).split('\n')[0].slice(0, 160) });
    }
    if (log.length > before) log.push({ step: cur, kind: 'after-tool', msg: label });
    await closeModals();
  }
  // 選択の道具に戻す
  await tools.first().click({ timeout: 3000 }).catch(() => {});
  await shot('方眼.png');
};

/** 3. 3D の「窓・戸」の道具（各モード） */
const sweep3dTool = async () => {
  cur = '3D道具';
  const nav = page.locator('.nav-btn', { hasText: '窓・戸' });
  if (!(await nav.count())) {
    log.push({ step: cur, kind: 'check', msg: '窓・戸の道具のボタンが無い' });
    return;
  }
  // 3D の最初の描画が重い間はクリックが通らないことがあるので、構図が出て落ち着くまで待つ
  await page.waitForFunction(() => !!window.__viewer && document.querySelectorAll('.shot-card').length > 0, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  // 大きな家では、構図が出たあとも素材・小さな絵の用意で画面が十数秒固まる。応答が 3 回続けて 300ms 未満になるまで待ってから押す（最長 90 秒）
  const settle0 = Date.now();
  let worst = 0;
  for (let calm = 0; calm < 3 && Date.now() - settle0 < 90000; ) {
    const t = Date.now();
    await page.evaluate(() => 1);
    const ms = Date.now() - t;
    worst = Math.max(worst, ms);
    calm = ms < 300 ? calm + 1 : 0;
    await page.waitForTimeout(300);
  }
  const waited = `押す前に ${Math.round((Date.now() - settle0) / 1000)} 秒待ち、応答は最長 ${(worst / 1000).toFixed(1)} 秒`;
  try {
    await nav.click({ timeout: 20000 });
    console.log(`[${cur}] ${waited}`);
  } catch (e) {
    // 固まっているだけか、別の要素が重なっているかを分ける
    const top = await nav.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return el.contains(t) ? 'ボタン自身' : t ? `${t.tagName}.${t.className}` : '無し';
    }).catch(() => '不明');
    log.push({ step: cur, kind: 'check', msg: `窓・戸の道具を開けなかった（最前面 = ${top}、${waited}）: ${String(e.message).split('\n')[0].slice(0, 100)}` });
    return;
  }
  await page.waitForTimeout(500);
  // 道具を開いた直後は 3D の描き直しで画面が数秒ずつ固まる（GPU の無い点検の環境で 6〜10 秒。事例14・事例36）。
  // 固まっている間に押すと 10 秒で時間切れになるので、画面の応答が 2 回続けて 300ms 未満になるまで待つ（最長 60 秒）
  await waitCalm();
  const tool = page.locator('.furn-tool.edit3d');
  // モードのボタン列（見出しのすぐ下: 窓・戸／天井高／シャッター／屋根）
  const modes = tool.locator('.furn-head + div > button');
  const mn = await modes.count();
  if (!mn) log.push({ step: cur, kind: 'check', msg: '窓・戸の道具のモードのボタンが見つからない' });
  /** 3D 上の点（図面座標 mm, 高さ m）→ 画面座標 */
  const screenOf = (x, y, h) =>
    page.evaluate(([x, y, h]) => {
      const v = window.__viewer;
      const r = v.renderer.domElement.getBoundingClientRect();
      const V3 = v.camera.position.constructor;
      const q = new V3(x / 1000, h, y / 1000).project(v.camera);
      return { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height };
    }, [x, y, h]);
  const inside = await insidePoint();
  const sq = await yardSquare();
  for (let i = 0; i < mn; i++) {
    const label = (await modes.nth(i).innerText()).trim();
    cur = `3D道具:${label}`;
    const before = log.length;
    try {
      await modes.nth(i).click({ timeout: 10000 });
      await page.waitForTimeout(300);
      // 3D をクリック（建物の中の床・庭・屋根の高さ）
      for (const [pt, hgt] of [[inside, 0.6], [sq[0], 0.1], [inside, 3.2]]) {
        const c = await screenOf(pt.x, pt.y, hgt);
        await page.mouse.click(c.x, c.y);
        await page.waitForTimeout(400);
      }
      await sweepIn(`${cur}:パネル`, tool, { skip: /消す|やめる|戻す|削除|足す|閉じる/ });
      if (label === '外壁の色') {
        // 外壁を押す → 階ぜんぶに塗る → 壁 1 枚に塗る → すべて元に戻す（core/wallPaints）
        await modes.nth(i).click({ timeout: 10000 });
        const outBtn = page.locator('button', { hasText: /^外観$/ }).first();
        if (await outBtn.count()) await outBtn.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(3000);
        await waitCalm();
        const painted = () => page.evaluate(() => [window.__state.model.wallPaints?.length ?? 0, window.__state.model.floors.flatMap((f) => f.walls).filter((w) => w.finish).length]);
        // パネルの総当たりで塗った分を戻してから始める
        const clearBtn = tool.locator('button', { hasText: '塗り分けをすべて元に戻す' });
        if (await clearBtn.count()) await clearBtn.click({ timeout: 10000 });
        await waitCalm();
        const spots = await page.evaluate(() => {
          const v = window.__viewer;
          const r = v.renderer.domElement.getBoundingClientRect();
          const V3 = v.camera.position.constructor;
          const out = [];
          for (const f of window.__state.model.floors)
            for (const w of f.walls.filter((x) => x.exterior))
              for (const h of [0.3, 1.2, 2.6]) {
                const c = { x: (w.a.x + w.b.x) / 2000, z: (w.a.y + w.b.y) / 2000 };
                const q = new V3(c.x, f.elevation / 1000 + h, c.z).project(v.camera);
                if (Math.abs(q.x) > 0.95 || Math.abs(q.y) > 0.95 || q.z > 1) continue;
                const hit = v.pickHit({ x: q.x, y: q.y });
                if (!hit || !/^ext\.(wall|accent)/.test(hit.matKey) || Math.hypot(hit.point.x - c.x, hit.point.z - c.z) > 0.3) continue;
                const p = { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height };
                if (document.elementFromPoint(p.x, p.y) === v.renderer.domElement) out.push(p);
              }
          return out;
        });
        const sw = tool.locator('.paint-grid button');
        if (!spots.length) console.log(`[${cur}] 正面から押せる外壁が無く、塗る確認は省いた`);
        else {
          await page.mouse.click(spots[0].x, spots[0].y);
          await page.waitForTimeout(700);
          if (!(await sw.count())) log.push({ step: cur, kind: 'check', msg: '外壁を押しても色の見本が出ない' });
          else {
            await tool.locator('.segmented button', { hasText: '階ぜんぶ' }).click({ timeout: 10000 });
            await sw.first().click({ timeout: 10000 });
            await waitCalm();
            const [a] = await painted();
            await tool.locator('.segmented button', { hasText: 'この壁' }).click({ timeout: 10000 });
            await sw.nth(3).click({ timeout: 10000 });
            await waitCalm();
            const [, b] = await painted();
            await clearBtn.click({ timeout: 10000 });
            await waitCalm();
            const rest = await painted();
            if (a !== 1 || b !== 1 || rest[0] || rest[1]) log.push({ step: cur, kind: 'check', msg: `外壁の塗り分けが効かない（階 ${a}・壁 ${b}・戻した後 ${rest.join('/')}）` });
            else console.log(`[${cur}] 階・壁の塗り分けと、元に戻すを確認`);
          }
        }
      }
      if (label === '屋根') {
        // 塊を選ぶ → 線で分ける → 箱を高くする → ひとつに戻す（core/roofBoxes）。屋根の点から順に当てて、分けられる塊を探す
        const patches = () => page.evaluate(() => (window.__state.model.roofPatches ?? []).map((p) => ({ box: !!p.box, raise: p.raiseMm ?? 0 })));
        const splitBtn = tool.locator('button', { hasText: 'この屋根を分ける' });
        // パネルの総当たりでほかの道具（階段など）に移っているので、屋根の道具へ戻し、見下ろしてから屋根の上を順にクリックする
        await modes.nth(i).click({ timeout: 10000 });
        const birdBtn = page.locator('button', { hasText: /^鳥瞰$/ }).first();
        if (await birdBtn.count()) await birdBtn.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(3000);
        await waitCalm();
        const spots = await page.evaluate(() => {
          const v = window.__viewer;
          const out = [];
          for (const f of [...window.__state.model.floors].reverse())
            for (const r of f.rooms.slice().sort((x, y) => y.area - x.area).slice(0, 5)) out.push({ x: r.labelPos.x, y: r.labelPos.y, h: Math.min(v.roofTopY() - 0.2, (f.elevation + f.height) / 1000) });
          return out;
        });
        for (const q of spots) {
          const c = await screenOf(q.x, q.y, q.h);
          await page.mouse.click(c.x, c.y);
          await page.waitForTimeout(700);
          if (await splitBtn.count()) break;
        }
        const giveUp = tool.locator('button', { hasText: '分けるのをやめる' });
        if (await giveUp.count()) await giveUp.click({ timeout: 8000 });
        if (await splitBtn.count()) {
          const n0 = (await patches()).filter((p) => p.box).length;
          await splitBtn.click({ timeout: 8000 });
          await page.waitForTimeout(300);
          await tool.locator('button', { hasText: 'ここで分ける' }).click({ timeout: 8000 });
          await page.waitForTimeout(1200);
          const n1 = (await patches()).filter((p) => p.box).length;
          if (n1 <= n0) log.push({ step: cur, kind: 'check', msg: `屋根を分けても箱が増えない（${n0} → ${n1}）` });
          await tool.locator('.segmented button', { hasText: '＋450' }).click({ timeout: 8000 });
          await page.waitForTimeout(1200);
          if (!(await patches()).some((p) => p.box && p.raise === 450)) log.push({ step: cur, kind: 'check', msg: '分けた箱の高さが変わらない' });
          await tool.locator('button', { hasText: 'ひとつに戻す' }).click({ timeout: 8000 });
          await page.waitForTimeout(1200);
          if ((await patches()).some((p) => p.box && p.raise === 450)) log.push({ step: cur, kind: 'check', msg: '分けた屋根がひとつに戻らない' });
        } else log.push({ step: cur, kind: 'note', msg: '分けられる屋根の塊を選べず、屋根を分ける確認を省いた' });
        // 屋根を足す（床を 2 回クリック）→ 消す。壁を足す → やめる
        const add = tool.locator('button', { hasText: '屋根を足す' }).first();
        // 見えている庭を探す。今の視点で見えなければ鳥瞰に切り替えて探し直す
        let ysq = await yardSquare3d();
        if (!ysq) {
          const bird = page.locator('button', { hasText: /^鳥瞰$/ }).first();
          if (await bird.count()) {
            await bird.click({ timeout: 5000 }).catch(() => {});
            // 視点の切り替えが終わるまで待つ（描画の遅い環境では 1.5 秒で終わらず、低い視点のまま探していた）
            let prev = '';
            for (let k = 0; k < 20; k++) {
              await page.waitForTimeout(500);
              const cur2 = await page.evaluate(() => {
                const c = window.__viewer?.camera;
                return c ? [c.position.x, c.position.y, c.position.z].map((n) => n.toFixed(2)).join(',') : '';
              });
              if (cur2 && cur2 === prev) break;
              prev = cur2;
            }
            ysq = await yardSquare3d();
          }
        }
        if (!ysq) log.push({ step: cur, kind: 'note', msg: '3D で見えている庭が見つからず、屋根を足す確認を省いた' });
        if (ysq && (await add.count())) {
          await add.click({ timeout: 8000 });
          await page.waitForTimeout(200);
          const a = await screenOf(ysq[0].x, ysq[0].y, ysq[0].h ?? 0.05);
          const b = await screenOf(ysq[2].x, ysq[2].y, ysq[2].h ?? 0.05);
          await page.mouse.click(a.x, a.y);
          await page.waitForTimeout(400);
          await page.mouse.click(b.x, b.y);
          await page.waitForTimeout(1500);
          const del = tool.locator('button', { hasText: 'この屋根を消す' });
          if (await del.count()) await del.click({ timeout: 8000 });
          else log.push({ step: cur, kind: 'check', msg: '床を 2 回クリックしても屋根が足されなかった' });
          await page.waitForTimeout(800);
        }
        const wall = tool.locator('button', { hasText: '壁を足す' }).first();
        if (await wall.count()) {
          await wall.click({ timeout: 8000 });
          await page.waitForTimeout(300);
          const stop = tool.locator('button', { hasText: /壁を足すのをやめる|やめる/ }).first();
          if (await stop.count()) await stop.click({ timeout: 8000 });
          await page.waitForTimeout(300);
        }
      }
      await shot(`3D道具_${label}.png`);
    } catch (e) {
      log.push({ step: cur, kind: 'tool-failed', msg: String(e.message).split('\n')[0].slice(0, 160) });
    }
    if (log.length > before) log.push({ step: cur, kind: 'after-tool', msg: label });
    await closeModals();
  }
  await nav.click({ timeout: 5000 }).catch(() => {});
};

const main = async () => {
  if (wanted('import')) await sweepSide('import');
  if (wanted('方眼')) await sweepPlanEditor();
  await page.getByRole('button', { name: /3D パースを作成する/ }).click({ noWaitAfter: true, timeout: 30000 });
  await page.waitForSelector('.shot-card', { timeout: 180000, state: 'attached' });
  await page.waitForTimeout(2500);
  if (wanted('3D道具')) await sweep3dTool();
  const steps = await page.locator('button.step').allInnerTexts();
  for (let i = 1; i < steps.length; i++) {
    const name = steps[i].replace(/\s+/g, '').replace(/^\d/, '');
    if (!wanted(name)) continue;
    await page.locator('button.step').nth(i).click({ noWaitAfter: true, timeout: 30000 });
    await page.waitForTimeout(i === 3 ? 9000 : 6000);
    await sweepSide(name);
  }
  if (!wanted('往復')) return;
  // ステップを往復して壊れないか
  // ステップの数は変わることがある（コーデを外すと 6 つ）。無い番号は最後のステップに読み替える
  for (const i of [0, 1, 0, 4, 1, 6, 2].map((n) => Math.min(n, steps.length - 1))) {
    cur = `nav-${i}`;
    await settleProgress('往復の前の進行モーダル');
    await closeModals();
    await page.locator('button.step').nth(i).click({ noWaitAfter: true, timeout: 90000 });
    await page.waitForTimeout(3000);
  }
};
try {
  await main();
} catch (e) {
  log.push({ step: cur, kind: 'crash', msg: String(e.message).split('\n')[0].slice(0, 200) });
}
writeFileSync(`${out}/log.json`, JSON.stringify(log, null, 1));
const bad = log.filter((l) => !['summary', 'after-click', 'after-tool', 'unclickable', 'progress', 'external'].includes(l.kind));
const external = log.filter((l) => l.kind === 'external');
for (const l of log.filter((l) => l.kind === 'progress')) console.log(`[${l.step}] progress: ${l.msg}`);
const unclickable = log.filter((l) => l.kind === 'unclickable');
console.log('summary', log.filter((l) => l.kind === 'summary').map((l) => `${l.step}: ${l.msg}`).join(' | '));
slow.sort((a, b) => b.ms - a.ms);
console.log('slow', slow.slice(0, 6).map((x) => `[${x.step}] ${x.label} ${(x.ms / 1000).toFixed(1)} 秒`).join(' / '), '(押してから画面の応答が戻るまで。長い順)');
for (const l of log.filter((l) => l.skipped)) if (l.skipped.飛ばす決まり.length) console.log(`  skipped [${l.step}] ${[...new Set(l.skipped.飛ばす決まり)].join('、')}`);
console.log('issues', bad.length, '(pageerror / console.error / check / crash)');
for (const l of bad.slice(0, 80)) console.log(`[${l.step}] ${l.kind}: ${l.msg}`);
if (external.length) console.log('external', external.length, `(外部サービスの混雑・一時停止。画面の不具合ではない): ${[...new Set(external.map((l) => `[${l.step}] ${l.msg.replace(/^.*status of /, '').replace(/\s*\(\)$/, '')}`))].join(' ')}`);
console.log('unclickable', unclickable.length, '(押せなかったボタン。ほかの要素に隠れている・途中で作り直された。エラーではないが多ければ見直す)');
for (const l of unclickable.slice(0, 40)) console.log(`  [${l.step}] ${l.msg.replace(/\s+/g, ' ').slice(0, 90)}`);
await browser.close();
