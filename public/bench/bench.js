/**
 * 段階0の測定（docs/specs/focus-3d/phase0.md）。アプリのコードには手を加えず、同じ公開先の index.html を枠の中で動かして外から測る。
 * ?focus=all（軽くした版を測る）・?n=回数（既定 5）・?only=start,import,scene,walk,swap,mem（一部だけ）・?w=幅&h=高さ（点検用）
 */
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const N = Number(q.get('n') ?? 5);
/** 測る版（src/core/focusSwitches.ts の ?focus= と同じ。空 = 着手前と同じ動き） */
let FOCUS = q.get('focus') ?? '';
const ONLY = (q.get('only') ?? 'start,import,scene,walk,swap,mem').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const phone = matchMedia('(pointer: coarse)').matches;
const S = await (await fetch('./scenes.json')).json();
const [W, H] = q.get('w') ? [Number(q.get('w')), Number(q.get('h'))] : S.size[phone ? 'phone' : 'pc'];
const R = { when: null, device: {}, start: [], import: [], scene: {}, walk: [], swap: { floor: [], exterior: [], style: [] }, mem: null, notes: [] };
globalThis.__bench = R;
globalThis.__pics = {};

let done = 0;
const total = N * 2 + 6;
const say = (t) => { $('now').textContent = t; $('bar').firstElementChild.style.width = `${Math.min(100, (done / total) * 100)}%`; };
const until = async (f, ms = 180000, step = 4) => { const t0 = performance.now(); while (!f()) { if (performance.now() - t0 > ms) throw new Error('時間切れ: ' + String(f).slice(0, 90)); await sleep(step); } };

let frame = null;
/** 前の枠を片付ける（3D の描画の入れ物も手放す。スマホは数に限りがある） */
function drop() {
  if (!frame) return;
  try { frame.contentWindow.__viewer?.renderer.forceContextLoss(); } catch { /* 片付けだけなので続ける */ }
  frame.remove();
  frame = null;
}
/** アプリを枠の中で開く。__viewer が置かれた瞬間に、測りたい処理へ時計を付ける */
async function open(tag) {
  drop();
  frame = document.createElement('iframe');
  // 画面の幅は PC と同じ作りになる幅にし、3D の描く大きさだけを端末ごとの決めた値にする
  frame.width = String(Math.max(1280, W));
  frame.height = '800';
  $('stage').append(frame);
  const t0 = performance.now();
  frame.src = `../index.html?bench=${tag}${FOCUS ? `&focus=${FOCUS}` : ''}`;
  await until(() => { try { return frame.contentWindow.location.search.includes(`bench=${tag}`) && frame.contentDocument.readyState !== 'loading'; } catch { return false; } });
  const w = frame.contentWindow;
  w.__log = [];
  w.__long = [];
  try { new w.PerformanceObserver((l) => { for (const e of l.getEntries()) w.__long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch { w.__long = null; }
  let viewer;
  Object.defineProperty(w, '__viewer', { configurable: true, get: () => viewer, set(v) { viewer = v; clock(w, v); } });
  await until(() => w.__ready === true && w.document.querySelector('input[accept*="pdf"]'));
  await new Promise((r) => w.requestAnimationFrame(() => r()));
  return { w, ms: performance.now() - t0 };
}
/** 絵を描く側の手間（GPU へ画像を送る・描くためのプログラムを用意する）にも時計を付ける */
const GL = {
  sendImages: ['texSubImage2D', 'texImage2D', 'texStorage2D', 'generateMipmap'],
  shaders: ['compileShader', 'linkProgram', 'useProgram', 'getProgramParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getActiveUniform', 'getUniformLocation', 'getActiveAttrib', 'getAttribLocation'],
};
function clockGl(w) {
  const wrap = (proto, k, name) => {
    const f = proto[k];
    proto[k] = function (...a) {
      const t = w.performance.now();
      const out = f.apply(this, a);
      w.__log.push([name, t, w.performance.now() - t]);
      return out;
    };
  };
  for (const name in GL) for (const k of GL[name]) wrap(w.WebGL2RenderingContext.prototype, k, name);
}
function clock(w, v) {
  clockGl(w);
  for (const k of ['setModel', 'updateEnvironment', 'prepareShots', 'rebuildEdges', 'addLandscape', 'fitShadow', 'updateInteriorLights']) {
    const f = v[k];
    if (typeof f !== 'function') continue;
    v[k] = function (...a) {
      const t = w.performance.now();
      const out = f.apply(this, a);
      const end = () => w.__log.push([k, t, w.performance.now() - t]);
      if (out && typeof out.then === 'function') out.then(end, end); else end();
      return out;
    };
  }
}
const net = (w) => {
  const e = [...w.performance.getEntriesByType('navigation'), ...w.performance.getEntriesByType('resource')];
  return { files: e.length, sentMB: r1(e.reduce((s, x) => s + (x.transferSize || 0), 0) / 1e5) / 10, bodyMB: r1(e.reduce((s, x) => s + (x.encodedBodySize || 0), 0) / 1e5) / 10 };
};
const longOf = (w, a, b) => (w.__long ? r1(w.__long.filter(([s]) => s >= a && s < b).reduce((x, [, d]) => Math.max(x, d), 0)) : null);
const calm = (v) => !v._dirty && !v.hqPending && !v.still?.active && !v.contextLost;

let pdf = null;
let pdfOwn = false;
async function readPdf() {
  if (pdf) return;
  const f = $('pdf').files[0];
  pdfOwn = !!f;
  pdf = f ? await f.arrayBuffer() : await (await fetch('../' + S.plan)).arrayBuffer();
}
/** 図面を入れて、パースの画面に最初の仕上がった絵が出るまで */
async function importOnce(w) {
  await readPdf();
  const dt = new w.DataTransfer();
  dt.items.add(new w.File([pdf.slice(0)], 'plan.pdf', { type: 'application/pdf' }));
  const inp = w.document.querySelector('input[accept*="pdf"]');
  const t0 = w.performance.now();
  inp.files = dt.files;
  inp.dispatchEvent(new w.Event('change'));
  await until(() => w.__state.model?.floors?.length);
  const t1 = w.performance.now();
  const going = w.app.go('design');
  await until(() => w.__viewer?.state);
  const t2 = w.performance.now();
  await going;
  const v = w.__viewer;
  await until(() => calm(v));
  const t3 = w.performance.now();
  await v.loads.settle();
  await until(() => calm(v));
  const t4 = w.performance.now();
  const tm = w.__state.model.report?.timingsMs ?? {};
  const sum = {};
  for (const [k, , d] of w.__log) sum[k] = r1((sum[k] ?? 0) + d);
  const tex = w.performance.getEntriesByType('resource').filter((e) => /\/tex\//.test(e.name));
  const photosIn = tex.length ? r1(Math.max(...tex.map((e) => e.responseEnd)) - t1) : null;
  return { photosIn, read: r1(t1 - t0), build: r1(t2 - t1), firstPicture: r1(t3 - t2), total: r1(t3 - t0), late: r1(t4 - t3), longestFreezeRead: longOf(w, t0, t1), longestFreezeBuild: longOf(w, t1, t3), readParts: { load: r1(tm.load), analyze: r1(tm.analyze), repair: r1(tm.repair) }, parts: sum, net: net(w) };
}

/** 3D の描く大きさを決めた値にする */
function fix(w) {
  const v = w.__viewer;
  w.document.querySelectorAll('.toast').forEach((t) => t.remove());
  Object.assign(v.container.style, { position: 'fixed', left: '0', top: '0', right: 'auto', bottom: 'auto', width: `${W}px`, height: `${H}px`, zIndex: '99999' });
  v.resize();
  return v;
}
const vec = (w, a) => new w.__THREE.Vector3(...a);
function setScene(w, s) {
  const v = w.__viewer;
  v.setNavMode('orbit');
  v.setDesign({ ...S.design });
  let view = { pos: vec(w, s.pos), target: vec(w, s.target), fov: s.fov, architectural: s.architectural };
  if (pdfOwn) {
    const shots = v.shots(16 / 9);
    const hit = s.shot === 'ldk' ? shots.find((x) => /LDK/i.test(x.title)) : s.shot === 'entry' ? shots.find((x) => /玄関/.test(x.title) && x.kind === 'interior') : shots.find((x) => x.id === s.shot);
    if (!hit) return false;
    view = hit.view;
  }
  v.setCut(null);
  v.setSunDirection(vec(w, s.sunDir));
  v.applyView(view);
  return true;
}
const flush = (v) => { const gl = v.renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); };
/** 使っているテクスチャと、描くための控えの大きさ（見立て。圧縮なし・縮小版込みで数える） */
function texMB(w) {
  const v = w.__viewer;
  const seen = new Set();
  let photo = 0;
  let photoN = 0;
  let targets = 0;
  // 縮めたまま GPU に置く画像（KTX2）は、実際の中身の大きさで数える
  const size = (t, mip) => { if (t?.isCompressedTexture) return t.mipmaps.reduce((n, x) => n + x.data.byteLength, 0); const i = t?.image; const n = (i?.width ?? 0) * (i?.height ?? 0) * (t?.type === w.__THREE.HalfFloatType ? 8 : t?.type === w.__THREE.FloatType ? 16 : 4); return mip && t.generateMipmaps ? n * 1.333 : n; };
  const add = (t) => { if (!t?.isTexture || seen.has(t.source ?? t)) return; seen.add(t.source ?? t); photo += size(t, true); photoN++; };
  v.scene.traverse((o) => { for (const m of [].concat(o.material ?? [])) for (const k in m) if (m[k]?.isTexture) add(m[k]); });
  const rt = new Set();
  const walk = (o, d) => { if (!o || typeof o !== 'object' || d > 3 || rt.has(o)) return; if (o.isWebGLRenderTarget) { rt.add(o); targets += o.width * o.height * (o.texture?.type === w.__THREE.HalfFloatType ? 8 : 4) * (1 + (o.samples || 0)) + (o.depthBuffer ? o.width * o.height * 4 * (1 + (o.samples || 0)) : 0); return; } if (Array.isArray(o)) { for (const x of o) walk(x, d + 1); return; } if (Object.getPrototypeOf(o) === Object.prototype || /Pass|Composer|Shadow/.test(o.constructor?.name ?? '') || o === v.composer || d === 0) for (const k of Object.keys(o)) if (k !== 'scene' && k !== 'camera') walk(o[k], d + 1); };
  walk({ c: { ...v.composer }, s: v.sun.shadow.map, p: v.probeRT, e: v.envRT, i: v.envIndoorRT }, 0);
  return { imagesMB: r1(photo / 1048576), images: photoN, targetsMB: r1(targets / 1048576) };
}
async function sceneOnce(w, s) {
  const v = w.__viewer;
  if (!setScene(w, s)) { R.scene[s.id] = { skipped: 'この図面には場面が無い' }; return; }
  await sleep(300);
  await until(() => calm(v));
  const auto = v.renderer.toneMappingExposure;
  const out = { exposureAuto: Math.round(auto * 1000) / 1000 };
  const info = v.renderer.info;
  const count = (f) => { const a = info.autoReset; info.autoReset = false; info.reset(); f(); flush(v); const c = { calls: info.render.calls, triangles: info.render.triangles }; info.autoReset = a; return c; };
  const time = (f) => { const a = []; for (let i = 0; i < Math.max(5, N); i++) { const t = w.performance.now(); f(); flush(v); a.push(w.performance.now() - t); } return r1(median(a)); };
  const still = () => { v.prepareFrame(); v.composer.render(); };
  const plain = () => v.renderer.render(v.scene, v.camera);
  still(); flush(v);
  out.still = { ...count(still), ms: time(still) };
  out.pixelRatio = v.renderer.getPixelRatio();
  plain(); flush(v);
  out.moving = { ...count(plain), ms: time(plain) };
  // 影を作り直すコマ（太陽・建物・戸が動いたとき）
  const sh = () => { v.renderer.shadowMap.needsUpdate = true; plain(); };
  out.withShadow = { ...count(sh), ms: time(sh) };
  // 比べる絵: 露出は場面ごとに決めた値で固定する（決まる前は自動の値）
  if (s.exposure != null && !pdfOwn) {
    Object.defineProperty(v.renderer, 'toneMappingExposure', { configurable: true, enumerable: true, get: () => s.exposure, set() {} });
    still();
    delete v.renderer.toneMappingExposure;
    v.renderer.toneMappingExposure = auto;
  } else still();
  globalThis.__pics[s.id] = v.renderer.domElement.toDataURL('image/png');
  v._dirty = true;
  R.scene[s.id] = out;
}
/** 目線で歩く（W を押したまま、ゆっくり左へ向きを変え続ける）。1 コマの間隔を数える */
async function walkOnce(w) {
  const v = w.__viewer;
  setScene(w, S.scenes[0]);
  if (!pdfOwn) v.applyView({ pos: vec(w, S.walk.from), target: vec(w, S.walk.target), fov: 60, architectural: false });
  v.setNavMode('walk');
  await sleep(800);
  await until(() => calm(v), 30000).catch(() => {});
  const gaps = [];
  let drawn = 0;
  const after = v.onAfterRender;
  v.onAfterRender = () => { drawn++; after?.(); };
  let last = null;
  let on = true;
  const tick = (t) => { if (last != null) gaps.push(t - last); last = t; if (on) w.requestAnimationFrame(tick); };
  v.keys.add('w');
  v.keys.add('arrowleft');
  w.requestAnimationFrame(tick);
  await sleep(S.walk.seconds * 1000);
  on = false;
  v.keys.clear();
  v.onAfterRender = after;
  v.setNavMode('orbit');
  const use = gaps.slice(5);
  return { frames: use.length, drawn, median: r1(median(use)), p95: r1(pct(use, 0.95)), worst: r1(Math.max(...use)) };
}
/** 仕上げを替えて、替わった絵が画面に出るまで */
async function swapOnce(w, patch) {
  const v = w.__viewer;
  setScene(w, S.scenes[patch.finishes?.floor ? 0 : 2]);
  await sleep(300);
  await until(() => calm(v));
  const t0 = w.performance.now();
  const after = v.onAfterRender;
  let t1 = null;
  v.onAfterRender = () => { if (t1 == null) { flush(v); t1 = w.performance.now(); } after?.(); };
  v.setDesign({ ...S.design, ...patch });
  const set = w.performance.now() - t0;
  await until(() => t1 != null);
  v.onAfterRender = after;
  return { set: r1(set), shown: r1(t1 - t0) };
}
async function memOnce(w) {
  const v = w.__viewer;
  setScene(w, S.scenes[2]);
  await until(() => calm(v));
  const m = () => ({ geometries: v.renderer.info.memory.geometries, textures: v.renderer.info.memory.textures, programs: v.renderer.info.programs?.length ?? null, heapMB: w.performance.memory ? r1(w.performance.memory.usedJSHeapSize / 1048576) : null });
  const line = [];
  const ms = [];
  for (let i = 0; i < 20; i++) {
    say(`20回作り直して、メモリの増え方を見ています（${i + 1}/20）`);
    const t = w.performance.now();
    v.setModel(v.state.model);
    ms.push(w.performance.now() - t);
    await sleep(150);
    await until(() => calm(v));
    if ([0, 4, 9, 14, 19].includes(i)) line.push(m());
  }
  return { rebuildMs: r1(median(ms)), after: line };
}

function device(w) {
  const gl = w.__viewer.renderer.getContext();
  const d = gl.getExtension('WEBGL_debug_renderer_info');
  const v = w.__viewer;
  R.device = { name: $('name').value.trim(), ua: navigator.userAgent, gpu: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), cores: navigator.hardwareConcurrency ?? null, memoryGB: navigator.deviceMemory ?? null, dpr: devicePixelRatio, screen: `${screen.width}x${screen.height}`, canvas: `${W}x${H}`, phone, softwareGL: v.softwareGL, lowPower: v.lowPower, viewMode: v.viewMode, quality: v.quality };
}
const nice = (v, u) => (v == null ? '測れません' : `${v} ${u}`);
function show() {
  const m = (a, f) => r1(median(a.map(f)));
  const sec = (v) => (v == null ? null : Math.round(v / 10) / 100);
  const rows = [['測った版', R.focus ? '軽くした版' : '今のツール', '']];
  if (R.start.length) rows.push(['最初に操作できるまで', nice(sec(R.start[0].ms), '秒'), R.start.length > 1 ? `1回目。端末に前の分が残っている2回目からは ${sec(m(R.start.slice(1), (x) => x.ms))} 秒` : '']);
  if (R.import.length) rows.push(['図面を入れて立体が出るまで', nice(sec(m(R.import, (x) => x.total)), '秒'), `読み取り ${sec(m(R.import, (x) => x.readParts.load + x.readParts.analyze))}・点検と直し ${sec(m(R.import, (x) => x.readParts.repair))}・立体化 ${sec(m(R.import, (x) => x.build))}・最初の絵 ${sec(m(R.import, (x) => x.firstPicture))}（うち、描くためのプログラム ${sec(m(R.import, (x) => x.parts.shaders ?? 0))}・画像を送る ${sec(m(R.import, (x) => x.parts.sendImages ?? 0))}）`]);
  if (R.swap.floor.length) rows.push(['床の素材を替えて出るまで', nice(sec(m(R.swap.floor, (x) => x.shown)), '秒'), '']);
  if (R.swap.exterior.length) rows.push(['外壁の素材を替えて出るまで', nice(sec(m(R.swap.exterior, (x) => x.shown)), '秒'), '']);
  if (R.swap.style.length) rows.push(['外観のテイストを替えて出るまで', nice(sec(m(R.swap.style, (x) => x.shown)), '秒'), '家全体を作り直す替え方']);
  if (R.walk.length) { const g = m(R.walk, (x) => x.median); rows.push(['歩いているときの1コマ', nice(g, 'ミリ秒'), `1秒に約 ${Math.round(1000 / g)} コマ。遅い側5% ${m(R.walk, (x) => x.p95)} ミリ秒`]); }
  for (const s of S.scenes) { const x = R.scene[s.id]; if (x?.still) rows.push([`${s.title}の重さ`, `${x.moving.calls} 回`, `描く命令の数（止まった絵は ${x.still.calls} 回）。三角形 ${x.moving.triangles.toLocaleString()}。1枚 ${x.moving.ms} ミリ秒、止まった絵 ${x.still.ms} ミリ秒`]); }
  if (R.tex) rows.push(['画像の使用メモリ（見立て）', nice(R.tex.imagesMB, 'MB'), `ほかに、描くための控え ${R.tex.targetsMB} MB`]);
  if (R.import[0]) rows.push(['通信の量（1回目）', nice(R.import[0].net.sentMB, 'MB'), `中身の大きさ ${R.import[0].net.bodyMB} MB`]);
  if (R.mem) rows.push(['20回作り直した後の部品の数', `${R.mem.after[0].geometries} → ${R.mem.after.at(-1).geometries}`, `画像 ${R.mem.after[0].textures} → ${R.mem.after.at(-1).textures}`]);
  $('rows').replaceChildren(...rows.map((r) => { const tr = document.createElement('tr'); for (const c of r) { const td = document.createElement('td'); td.textContent = c; tr.append(td); } return tr; }));
  $('pics').replaceChildren(...S.scenes.filter((s) => globalThis.__pics[s.id]).map((s) => { const d = document.createElement('div'); const i = new Image(); i.src = globalThis.__pics[s.id]; i.alt = s.title; const p = document.createElement('p'); p.textContent = s.title; d.append(i, p); return d; }));
  $('json').value = JSON.stringify(R);
  $('out').hidden = false;
  $('copy').hidden = false;
}

async function run(focus) {
  FOCUS = focus;
  R.version = focus ? `軽くした版（${focus}）` : '今のツール';
  R.focus = focus;
  $('go').disabled = $('light').disabled = true;
  done = 0;
  for (const k of ['start', 'import', 'walk']) R[k] = [];
  R.swap = { floor: [], exterior: [], style: [] };
  R.scene = {};
  R.notes = [];
  pdf = null;
  R.when = new Date().toISOString();
  R.base = S.base;
  const hidden = () => { if (document.hidden) R.notes.push('途中で画面が隠れた'); };
  document.addEventListener('visibilitychange', hidden);
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* 無くても測れる */ }
  try {
    if (ONLY.includes('start')) for (let i = 0; i < N; i++) {
      say(`開く速さを測っています（${i + 1}/${N}）`);
      const { w, ms } = await open('s' + i);
      R.start.push({ ms: r1(ms), longestFreeze: longOf(w, 0, 1e9), net: net(w) });
      done++;
    }
    let w = null;
    for (let i = 0; i < (ONLY.includes('import') ? N : 1); i++) {
      say(`図面を読んで立体にしています（${i + 1}/${N}）`);
      w = (await open('i' + i)).w;
      R.import.push(await importOnce(w));
      done++;
    }
    const v = fix(w);
    device(w);
    await sleep(500);
    if (ONLY.includes('scene')) for (const s of S.scenes) { say(`${s.title}の重さを測っています`); await sceneOnce(w, s); done++; }
    R.tex = texMB(w);
    if (ONLY.includes('walk')) for (let i = 0; i < N; i++) { say(`歩く速さを測っています（${i + 1}/${N}）`); R.walk.push(await walkOnce(w)); }
    done++;
    if (ONLY.includes('swap')) for (let i = 0; i < N; i++) {
      say(`素材を替えています（${i + 1}/${N}）`);
      R.swap.floor.push(await swapOnce(w, { finishes: { floor: i % 2 ? 'floor.iemon.mocha' : 'floor.iemon.smoke' } }));
      R.swap.style.push(await swapOnce(w, { exteriorId: i % 2 ? 'hl-jolypat-beige' : 'hl-sto-lightgrey' }));
      R.swap.exterior.push(await swapOnce(w, { finishes: { extWall: i % 2 ? 'ext.jp.dark' : 'ext.sto.white' } }));
    }
    done++;
    if (ONLY.includes('mem')) R.mem = await memOnce(w);
    done = total;
    void v;
    say('終わりました。「結果をコピー」を押して、チャットに貼り付けてください。');
  } catch (e) {
    R.error = String(e?.message ?? e);
    say('途中で止まりました。ここまでの結果をコピーして送ってください。');
    console.error(e);
  }
  document.removeEventListener('visibilitychange', hidden);
  lock?.release?.();
  drop();
  show();
  globalThis.__benchDone = true;
  $('go').disabled = $('light').disabled = false;
}
$('go').addEventListener('click', () => run(q.get('focus') ?? ''));
$('light').addEventListener('click', () => run('all'));
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('json').value); } catch { $('json').select(); document.execCommand('copy'); }
  $('copy').textContent = 'コピーしました';
  setTimeout(() => ($('copy').textContent = '結果をコピー'), 2000);
});
