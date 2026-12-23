// 点検用: お客様に出す外観のカットの構図を数字にする（外観どうしの似すぎ・のっぺりした壁の大写し・建物の画面占有・玄関の見え・題と写っている物の一致・空と月）。
//   node scripts/audit/extShots.mjs <model.json のフォルダ> <出力フォルダ> [ベース URL]
//   ONLY=<id,…> で邸を絞る。NOIMG=1 で絵を撮らず数字だけ。FLAGS=__NO_X,… で点検用の切り替えを入れる。
// model.json は shoot.mjs が書き出したもの（<id>.model.json）。お客様の図面・出力はリポジトリに入れない。
//
// 数字は、出来上がった 3D を「何が写っているか」の色で塗り分けて描いた絵（480×270）から数える。カットの選び方（src/scene/shots.ts）の
// 計算は使わない（選び方の思い違いも拾えるように、別の方法で確かめる）。
import { chromium } from 'playwright-core';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, globSync } from 'node:fs';
import path from 'node:path';

const [dir, out, base = 'http://localhost:8765/'] = process.argv.slice(2);
if (!dir || !out) throw new Error('usage: extShots.mjs <modelDir> <outDir> [baseUrl]');
mkdirSync(out, { recursive: true });
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const flags = (process.env.FLAGS ?? '').split(',').filter(Boolean);
const W = Number(process.env.W ?? 960);
const H = Math.round((W * 9) / 16);

/** ページの中で: 1 カットを塗り分けて描き、画素を数える */
const measure = (id) => {
  const v = window.__viewer;
  const THREE = window.THREE;
  const w = 480;
  const h = 270;
  const s = v.shots(16 / 9).find((x) => x.id === id);
  v.applyShot(s);
  const st = v.state;
  const entId = st.meta.entrance?.openingId;
  // 掃き出し窓（床からの大きな窓）: 障子の 4 隅を画面に写し、その中のガラスの画素を数える
  const big = new Map();
  for (const f of st.model.floors)
    for (const o of f.openings) if ((o.kind === 'window' || o.kind === 'sliding') && o.sill <= 300 && o.height >= 1800 && o.t1 - o.t0 >= 1500) big.set(o.id, f.level);
  const ID = { sky: 0, wall: 1, roof: 2, glass: 3, entrance: 4, shutter: 5, plant: 6, green: 7, deck: 8, fence: 9, town: 10, ground: 11, road: 12, other: 13 };
  const under = (o, g) => {
    for (let q = o; q; q = q.parent) if (q === g) return true;
    return false;
  };
  const named = (o, re) => {
    for (let q = o; q; q = q.parent) if (re.test(q.name)) return true;
    return false;
  };
  const cls = (m) => {
    const k = String(m.userData.matKey ?? '');
    if (named(m, /^town/)) return /^l\.(ground|road|curb|far)/.test(k) || named(m, /^town(Flat|Roads)/) ? ID.road : ID.town;
    if (entId && named(m, new RegExp(`^door:${entId}$`))) return ID.entrance;
    if (k.startsWith('ext.glass')) return ID.glass;
    if (k === 'ext.shutter') return ID.shutter;
    if (under(m, v.groups.roof) || /^ext\.(roof|fascia)/.test(k)) return ID.roof;
    if (k === 'ext.terrace') return ID.deck;
    if (under(m, v.groups.building)) return ID.wall;
    if (/^l\.(leaf|trunk)/.test(k)) return ID.plant;
    if (/^l\.(lawn|hedge)/.test(k)) return ID.green;
    if (k === 'l.deck') return ID.deck;
    if (/^l\.(fence|gardenWall)/.test(k)) return ID.fence;
    if (/^l\.(road|curb)/.test(k)) return ID.road;
    if (k.startsWith('l.')) return ID.ground;
    return ID.other;
  };
  const r = v.renderer;
  const sc = v.scene;
  const cam = v.camera;
  const saved = { bg: sc.background, fog: sc.fog, tm: r.toneMapping, pr: r.getPixelRatio(), aspect: cam.aspect, auto: r.shadowMap.autoUpdate };
  const mats = Object.values(ID).map((i) => new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(i / 20, 0, 0, THREE.LinearSRGBColorSpace), fog: false, toneMapped: false, side: THREE.DoubleSide }));
  const swapped = [];
  const hidden = [];
  const own = [];
  const hide = (o) => {
    if (o.visible) {
      hidden.push(o);
      o.visible = false;
    }
  };
  sc.traverse((o) => {
    if (o.isSprite || o.isLineSegments || o.isLine || o.isPoints || o.userData.sky || o.name === 'skydome' || o.userData.noShadow || String(o.userData.matKey ?? '').startsWith('f.coveGlow')) return hide(o);
    if (!o.isMesh) return;
    const c = cls(o);
    swapped.push([o, o.material]);
    o.material = mats[c];
    if (!under(o, v.groups.building) && !under(o, v.groups.roof)) own.push(o);
  });
  sc.background = null;
  sc.fog = null;
  r.toneMapping = THREE.NoToneMapping;
  r.shadowMap.autoUpdate = false;
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  const clear = r.getClearColor(new THREE.Color());
  const clearA = r.getClearAlpha();
  r.setClearColor(0x000000, 0);
  const draw = () => {
    const px = new Float32Array(w * h * 4);
    r.setRenderTarget(rt);
    r.clear();
    r.render(sc, cam);
    r.readRenderTargetPixels(rt, 0, 0, w, h, px);
    r.setRenderTarget(null);
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = Math.round(px[i * 4] * 20);
    return m;
  };
  const full = draw();
  // 建物だけ（手前の木・塀・隣家が無いとき）
  const off = own.filter((o) => o.visible);
  for (const o of off) o.visible = false;
  const bare = draw();
  for (const o of off) o.visible = true;
  // 玄関戸だけ
  let ent = null;
  if (entId) {
    const other = swapped.map(([o]) => o).filter((o) => o.visible && !named(o, new RegExp(`^door:${entId}$`)));
    for (const o of other) o.visible = false;
    ent = draw();
    for (const o of other) o.visible = true;
  }
  // のっぺりした壁: 同じ向きの壁の画素だけでできた、いちばん大きな四角（建物の画素に対する %）。向きは 3D の面の法線を塗って読む
  const nm = new THREE.MeshNormalMaterial({ flatShading: true, side: THREE.DoubleSide, fog: false, toneMapped: false });
  for (const [o] of swapped) o.material = nm;
  const npx = new Float32Array(w * h * 4);
  r.setRenderTarget(rt);
  r.clear();
  r.render(sc, cam);
  r.readRenderTargetPixels(rt, 0, 0, w, h, npx);
  r.setRenderTarget(null);
  nm.dispose();
  const plainWall = () => {
    const S = 6;
    const W2 = w / S;
    const H2 = h / S;
    const same = (i, j) => Math.abs(npx[i * 4] - npx[j * 4]) + Math.abs(npx[i * 4 + 1] - npx[j * 4 + 1]) + Math.abs(npx[i * 4 + 2] - npx[j * 4 + 2]) < 0.06;
    const cell = [];
    for (let y = 0; y < H2; y++)
      for (let x = 0; x < W2; x++) {
        const c = (y * S + 3) * w + x * S + 3;
        let ok = full[c] === ID.wall;
        for (let b = 0; b < S && ok; b++) for (let a = 0; a < S && ok; a++) {
          const k = (y * S + b) * w + x * S + a;
          ok = full[k] === ID.wall && same(k, c);
        }
        cell.push(ok ? c : -1);
      }
    let best = 0;
    for (let y0 = 0; y0 < H2; y0++)
      for (let x0 = 0; x0 < W2; x0++) {
        const c = cell[y0 * W2 + x0];
        if (c < 0) continue;
        let lim = W2;
        for (let y = y0; y < H2; y++) {
          let x = x0;
          while (x < lim && cell[y * W2 + x] >= 0 && same(cell[y * W2 + x], c)) x++;
          lim = x;
          if (lim === x0) break;
          best = Math.max(best, (lim - x0) * (y - y0 + 1));
        }
      }
    return best * S * S;
  };
  const flatPx = plainWall();
  const n = w * h;
  const cnt = (m, f) => m.reduce((a, c) => a + (f(c) ? 1 : 0), 0);
  const isB = (c) => (c >= ID.wall && c <= ID.shutter) || c === ID.other;
  let x0 = w, x1 = -1, y0 = h, y1 = -1, bArea = 0, cover = 0, midAll = 0, midPlant = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!isB(bare[i])) continue;
      bArea++;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (!isB(full[i])) cover++;
    }
  const mx0 = x0 + (x1 - x0) / 3;
  const mx1 = x0 + ((x1 - x0) * 2) / 3;
  for (let y = 0; y < h; y++)
    for (let x = Math.round(mx0); x < mx1; x++) {
      const i = y * w + x;
      if (!isB(bare[i])) continue;
      midAll++;
      if (full[i] === ID.plant || full[i] === ID.green) midPlant++;
    }
  // 掃き出し窓の見え
  let bigPx = 0;
  const q = new THREE.Vector3();
  for (const sa of st.meta.sashes) {
    if (!big.has(sa.openingId)) continue;
    if (sa.outN.dot(new THREE.Vector3().subVectors(cam.position, sa.corners[0])) <= 0) continue;
    const p = sa.corners.map((c) => {
      q.copy(c).project(cam);
      return [((q.x + 1) / 2) * w, ((q.y + 1) / 2) * h, q.z];
    });
    if (p.some((a) => a[2] > 1 || a[2] < -1)) continue;
    const xs = p.map((a) => a[0]);
    const ys = p.map((a) => a[1]);
    const inside = (x, y) => {
      let c = false;
      for (let i = 0, j = 3; i < 4; j = i++) if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
      return c;
    };
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(h, Math.max(...ys)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(w, Math.max(...xs)); x++) if (inside(x + 0.5, y + 0.5) && full[y * w + x] === ID.glass) bigPx++;
  }
  const entAll = ent ? cnt(ent, (c) => c === ID.entrance) : 0;
  const entSee = cnt(full, (c) => c === ID.entrance);
  let ey0 = h, ey1 = -1;
  if (ent) for (let i = 0; i < n; i++) if (full[i] === ID.entrance) (ey0 = Math.min(ey0, (i / w) | 0)), (ey1 = Math.max(ey1, (i / w) | 0));
  for (const [o, m] of swapped) o.material = m;
  for (const o of hidden) o.visible = true;
  for (const m of mats) m.dispose();
  rt.dispose();
  sc.background = saved.bg;
  sc.fog = saved.fog;
  r.toneMapping = saved.tm;
  r.shadowMap.autoUpdate = saved.auto;
  r.setClearColor(clear, clearA);
  cam.aspect = saved.aspect;
  v.resize();
  v.invalidate();
  const c = st.meta.bbox.getCenter(new THREE.Vector3());
  const p = s.view.pos;
  const pct = (k) => +((k / n) * 100).toFixed(2);
  // 建物の輪郭（似すぎの判定に使う。48×27 の升目）
  const mask = [];
  for (let gy = 0; gy < 27; gy++)
    for (let gx = 0; gx < 48; gx++) {
      let k = 0;
      for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) if (isB(bare[(gy * 10 + y) * w + gx * 10 + x])) k++;
      mask.push(k >= 50 ? 1 : 0);
    }
  const real = s.sunDir ? s.sunDir.toArray().map((x) => +x.toFixed(3)) : null;
  return {
    id, title: s.title, caption: s.caption, tod: s.timeOfDay,
    az: Math.round((Math.atan2(p.x - c.x, p.z - c.z) * 180) / Math.PI),
    eye: +p.y.toFixed(2), dist: +Math.hypot(p.x - c.x, p.z - c.z).toFixed(1), fov: Math.round(s.view.fov), sun: real,
    // 建物: 画面の幅・高さに占める割合 (%)、切れている縁、手前の物に隠れる割合 (%)、まん中 1/3 を木が隠す割合 (%)
    width: x1 < 0 ? 0 : Math.round(((x1 - x0 + 1) / w) * 100), height: y1 < 0 ? 0 : Math.round(((y1 - y0 + 1) / h) * 100), area: pct(bArea),
    cut: [x0 <= 0 && '左', x1 >= w - 1 && '右', y1 >= h - 1 && '上', y0 <= 0 && '下'].filter(Boolean).join(''),
    plain: bArea ? Math.round((flatPx / bArea) * 100) : 0,
    covered: bArea ? Math.round((cover / bArea) * 100) : 0, midPlant: midAll ? Math.round((midPlant / midAll) * 100) : 0,
    // 玄関戸: 見えている画素（画面の %）、戸だけを描いたときに対する割合 (%)、画面の高さに対する戸の高さ (%)
    entrance: pct(entSee), entranceSeen: entAll ? Math.round((entSee / entAll) * 100) : 0, entranceH: ey1 >= ey0 ? Math.round(((ey1 - ey0 + 1) / h) * 100) : 0,
    glass: pct(cnt(full, (k) => k === ID.glass)), bigWindow: pct(bigPx), garden: pct(cnt(full, (k) => k === ID.plant || k === ID.green || k === ID.deck)),
    green: pct(cnt(full, (k) => k === ID.green)), deck: pct(cnt(full, (k) => k === ID.deck)), plant: pct(cnt(full, (k) => k === ID.plant)),
    shutter: pct(cnt(full, (k) => k === ID.shutter)), roof: pct(cnt(full, (k) => k === ID.roof)), town: pct(cnt(full, (k) => k === ID.town)), sky: pct(cnt(full, (k) => k === ID.sky)),
    mask, full: Array.from(full),
  };
};

/** 説明文・題に書いてある物が写っているか（書いてあるのに写っていなければ、その言葉を返す） */
function wordCheck(m) {
  const t = `${m.title} ${m.caption}`;
  const bad = [];
  if (/大きな窓|掃き出し/.test(t) && m.bigWindow < 0.4) bad.push('大きな窓');
  if (/庭/.test(t) && !(m.garden >= 2 && m.bigWindow + m.deck + m.green >= 0.3)) bad.push('庭');
  if (/玄関/.test(t) && m.entranceSeen < 40) bad.push('玄関');
  if (/デッキ|テラス/.test(t) && m.deck < 0.2) bad.push('デッキ');
  if (/木々|株立ち|植栽|緑/.test(t) && m.plant + m.green < 0.6) bad.push('木');
  if (/ガレージ|シャッター/.test(t) && m.shutter < 0.5) bad.push('ガレージ');
  if (/窓からこぼれる灯り|窓の灯り|窓に灯り/.test(t) && m.glass < 0.6) bad.push('窓の灯り');
  if (/影/.test(t) && m.tod === 'morning' && m.light && m.light.contrast < 1.12) bad.push('影');
  return bad;
}

/** 2 枚が似すぎか: 建物のまわりの角度の差 20° 以内で、建物の輪郭の重なり（IoU）が 0.75 以上 */
function likeness(a, b) {
  let d = Math.abs(a.az - b.az) % 360;
  if (d > 180) d = 360 - d;
  let i = 0;
  let u = 0;
  for (let k = 0; k < a.mask.length; k++) {
    i += a.mask[k] & b.mask[k];
    u += a.mask[k] | b.mask[k];
  }
  const iou = u ? i / u : 0;
  return { d, iou: +iou.toFixed(2), alike: d <= 20 && iou >= 0.75 };
}

/** 絵の数字: 空の色（平均・彩度・ばらつき）・白く飛んだ空の画素・建物の外壁の明るい側と暗い側の比 */
const lightOf = async ([url, full]) => {
  const im = new Image();
  im.src = url;
  await im.decode();
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 270;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(im, 0, 0, 480, 270);
  const d = g.getImageData(0, 0, 480, 270).data;
  const sky = [];
  const wall = [];
  const ground = [];
  for (let y = 0; y < 270; y++)
    for (let x = 0; x < 480; x++) {
      const k = full[(269 - y) * 480 + x];
      const i = (y * 480 + x) * 4;
      if (k === 0) sky.push([d[i], d[i + 1], d[i + 2]]);
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      if (k === 1) wall.push(l);
      if (k === 11 || k === 12) ground.push(l);
    }
  const mean = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const q = (a, t) => a.slice().sort((x, y) => x - y)[Math.floor((a.length - 1) * t)] ?? 0;
  const rgb = [0, 1, 2].map((j) => Math.round(mean(sky.map((s) => s[j]))));
  const lum = sky.map((s) => 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]);
  const ml = mean(lum);
  return {
    sky: rgb, skySat: +mean(sky.map((s) => (Math.max(...s) - Math.min(...s)) / Math.max(1, Math.max(...s)))).toFixed(2), skySpread: Math.round(Math.sqrt(mean(lum.map((l) => (l - ml) ** 2)))),
    skyWhite: +((lum.filter((l) => l > 235).length / Math.max(1, lum.length)) * 100).toFixed(1),
    wall: Math.round(mean(wall)), contrast: +(q(wall, 0.85) / Math.max(1, q(wall, 0.15))).toFixed(2), ground: Math.round(mean(ground)), groundContrast: +(q(ground, 0.85) / Math.max(1, q(ground, 0.15))).toFixed(2),
  };
};

const chromePath = globSync('/opt/pw-browsers/chromium-*/chrome-linux*/chrome').sort().pop();
const browser = await chromium.launch({ executablePath: chromePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const f of readdirSync(dir).filter((x) => x.endsWith('.model.json')).sort()) {
  const id = f.replace('.model.json', '');
  if (only && !only.has(id)) continue;
  const model = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  const p = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.addInitScript((fl) => fl.forEach((k) => (globalThis[k] = true)), flags);
  await p.route('**/__audit/model.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ model }) }));
  const t0 = Date.now();
  try {
    await p.goto(base + 'render.html?src=' + encodeURIComponent(base + '__audit/model.json'));
    await p.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 240000, polling: 200 });
    const loadMs = Date.now() - t0;
    // カット選びの時間: 初回（内観の見通しの計算を含む）と、2 回目以降（画面が何度も呼ぶ）
    const time = await p.evaluate(() => {
      const a = performance.now();
      window.__viewer.shots(16 / 9);
      const b = performance.now();
      for (let i = 0; i < 10; i++) window.__viewer.shots(16 / 9);
      const i = window.__viewer.renderer.info;
      return { firstMs: Math.round(b - a), againMs: +((performance.now() - b) / 10).toFixed(1), extMs: window.__viewer.shotCost?.extMs ?? null, textures: i.memory.textures, geometries: i.memory.geometries };
    });
    const ids = await p.evaluate(() => window.__viewer.shots(16 / 9).filter((s) => s.kind === 'exterior' || s.kind === 'aerial').map((s) => s.id));
    const rows = [];
    let shotMs = 0;
    for (const sid of ids) {
      const m = await p.evaluate(measure, sid);
      if (!process.env.NOIMG) {
        const t1 = Date.now();
        const url = await p.evaluate(([s, w, h]) => window.__renderShot(s, w, h, true), [sid, W, H]);
        shotMs += Date.now() - t1;
        writeFileSync(path.join(out, `${id}_${sid}.jpg`), Buffer.from(await p.evaluate(async (u) => {
          const im = new Image();
          im.src = u;
          await im.decode();
          const c = document.createElement('canvas');
          c.width = im.width;
          c.height = im.height;
          c.getContext('2d').drawImage(im, 0, 0);
          return c.toDataURL('image/jpeg', 0.9).split(',')[1];
        }, url), 'base64'));
        m.light = await p.evaluate(lightOf, [url, m.full]);
      }
      delete m.full;
      m.words = wordCheck(m);
      rows.push(m);
    }
    const ext = rows.filter((r) => r.id !== 'aerial');
    const pairs = [];
    for (let i = 0; i < ext.length; i++) for (let j = i + 1; j < ext.length; j++) {
      const l = likeness(ext[i], ext[j]);
      if (l.alike) pairs.push(`${ext[i].id}=${ext[j].id}(${l.d}°,${l.iou})`);
    }
    for (const r of rows) delete r.mask;
    // 玄関の寄りは建物の一部だけを撮るカットなので、占有の平均に入れない
    const whole = ext.filter((r) => r.id !== 'ext-entry');
    const sum = {
      id, shots: ext.length, alikePairs: pairs.length, pairs,
      widthAvg: Math.round(whole.reduce((s, r) => s + r.width, 0) / Math.max(1, whole.length)), widthMin: Math.min(...whole.map((r) => r.width)),
      cut: whole.filter((r) => r.cut).map((r) => `${r.id}:${r.cut}`), entranceBest: Math.max(0, ...ext.map((r) => (r.entranceSeen >= 60 ? r.entranceH : 0))), entranceShots: ext.filter((r) => r.entranceSeen >= 60).length,
      // のっぺりした壁が建物の 35% を超えるカット
      plain: whole.filter((r) => r.plain > 35).map((r) => `${r.id}:${r.plain}`), plainMax: Math.max(...whole.map((r) => r.plain)),
      midPlantMax: Math.max(...whole.map((r) => r.midPlant)), wrongWords: rows.filter((r) => r.words.length).map((r) => `${r.id}:${r.words.join('・')}`), loadMs, shotMs, ...time, errors,
    };
    writeFileSync(path.join(out, `${id}.ext.json`), JSON.stringify({ sum, rows }, null, 1));
    console.log(JSON.stringify(sum));
  } catch (e) {
    console.log(JSON.stringify({ id, error: e.message.slice(0, 300), errors }));
  }
  await p.close();
}
await browser.close();
