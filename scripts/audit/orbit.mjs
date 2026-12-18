// 3D の動かし方の点検（docs/specs/presentation-quality/issues/21-camera-orbit.md）:
// お客様に渡す体験リンク（view.html）で、マウスと指の操作を実際に送り、「ありえない見え方」になっていないかを数える。
//   node scripts/audit/orbit.mjs <モデルのフォルダ（shoot.mjs の出力 〜.model.json）> <出力フォルダ> [ベース URL]
//   ONLY=a,b で図面を絞る。SEED・STEPS で、でたらめ操作の種と手数を変える。PARTS=5 のように、調べる段（下の 1〜5）を絞れる。
// 調べること:
//   1. 外観: でたらめな操作（左ドラッグ・右ドラッグ・ホイール）を続けて送っても、
//      家が画面から消えない・地面の下へ行かない・ひっくり返らない・空を見上げすぎない・真上を越えない
//   2. 室内: ドラッグはその場の見回し（立ち位置が動かない・上下 45° まで）。寄っても・指 2 本を広げても、部屋の外へ出ない
//   3. 輪切り模型: 回しても模型が遠ざからない・いつも上からのぞき込む
//   4. 日照の決まり（周辺の街並みまで見る画面。体験リンクの viewer.wideOrbit を true にして確かめる）:
//      「寄る→回す」「寄る→ずらす」「回す→寄る→ずらす」とでたらめな操作のどの順でも、建物のまん中が画面の中央 60% にある
//      （または、建物へ寄って見ている = 画面の中央 50% の 4 割以上が建物）。建物が端に細く残るだけの絵にならない
//   5. 壁ぎわ・バルコニー・庭木（4 回目の直し）:
//      外観で目の高さのまま家の 4 面へまっすぐ寄っても、1 枚の壁が画面の 80% を超えない（壁の塗りだけの絵にならない）。
//      そこ（壁ぎわ）で回しても、前触れなく全体の眺めへ飛ばない・壁だけの向きへ回らない。屋根の下のバルコニー・ポーチで見回しても、
//      手すり壁・壁だけ・空だけの向きへ悪くなっていかない。輪切り模型で庭木へ寄っても、画面のまん中あたりが木だけにならない
// 絵（お客様の家）と記録は出力フォルダに置く。リポジトリに入れない。issues が 1 つでもあれば終了コード 1。
import { chromium } from 'playwright-core';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, globSync } from 'node:fs';
import path from 'node:path';

const [inDir, outDir, base = 'http://localhost:8765/'] = process.argv.slice(2);
if (!inDir || !outDir) throw new Error('usage: orbit.mjs <modelDir> <outDir> [baseUrl]');
mkdirSync(outDir, { recursive: true });
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const STEPS = Number(process.env.STEPS ?? 30);
const parts = process.env.PARTS ? new Set(process.env.PARTS.split(',')) : null;
const part = (n) => !parts || parts.has(String(n));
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

/**
 * 画面に写っているもの（9×9 の視線）: いちばん多い 1 枚の面（face）・空（sky。想定の街並みの家は空に数えない）。家の形は体験リンクの当たり判定で、
 * 向きが 12° 以内・面から 0.4m 以内を同じ 1 枚に数える（外壁の継ぎ目・水切りの段差は同じ壁）
 */
const viewMix = (page) =>
  page.evaluate(() => {
    const T = globalThis.__THREE;
    const v = window.__view.viewer;
    const c = v.camera;
    c.updateMatrixWorld(true);
    const occ = v.occluder();
    const rc = new T.Raycaster();
    const hits = [];
    let sky = 0;
    for (let i = 0; i < 81; i++) {
      rc.setFromCamera(new T.Vector2((((i % 9) + 0.5) / 9) * 2 - 1, ((Math.floor(i / 9) + 0.5) / 9) * 2 - 1), c);
      const h = occ?.bvh.raycastFirst(rc.ray, T.DoubleSide);
      if (!h?.face) {
        // 想定の街並みの家（見えている区画）に当たる視線は、空に数えない
        if (rc.ray.direction.y >= 0 && !rc.intersectObjects((v.town ?? []).filter((t) => t.g.visible).map((t) => t.g), true).length) sky++;
        continue;
      }
      hits.push({ n: h.face.normal.clone(), p: h.point.clone() });
    }
    const cos = Math.cos((12 * Math.PI) / 180);
    const most = Math.max(0, ...hits.map((a) => hits.filter((b) => a.n.dot(b.n) >= cos && Math.abs(a.n.dot(b.p) - a.n.dot(a.p)) <= 0.4).length));
    const r = (x) => Math.round((x / 81) * 100) / 100;
    return { face: r(most), sky: r(sky), inside: !!v.standingInside(), rescues: v.__rescues ?? 0, pos: c.position.toArray().map((x) => Math.round(x * 100) / 100) };
  });
/** 画面のまん中あたり（中央 45%）の 7×7 の視線のうち、庭木（の葉・枝）に先に当たる割合 */
const treeShare = (page) =>
  page.evaluate(() => {
    const T = globalThis.__THREE;
    const v = window.__view.viewer;
    const c = v.camera;
    c.updateMatrixWorld(true);
    const g = v.groups.landscape.getObjectByName('trees');
    if (!g) return 0;
    const occ = v.occluder();
    const rc = new T.Raycaster();
    let n = 0;
    for (let i = 0; i < 49; i++) {
      rc.setFromCamera(new T.Vector2(((i % 7) / 3 - 1) * 0.45, (Math.floor(i / 7) / 3 - 1) * 0.45), c);
      const t = rc.intersectObject(g, true).find((x) => x.object.visible);
      const h = occ?.bvh.raycastFirst(rc.ray, T.FrontSide);
      if (t && (!h || t.distance < h.distance)) n++;
    }
    return Math.round((n / 49) * 100) / 100;
  });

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

    let seed = Number(process.env.SEED ?? 7);
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296), seed / 4294967296);
    // 1. 外観: でたらめな操作
    if (part(1)) {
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
    }

    // 2. 室内: その場の見回し・寄る・指 2 本を広げる
    if (part(2)) {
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
    }

    // 3. 輪切り模型: 回しても遠ざからない・上からのぞき込む
    if (part(3)) {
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
    }

    // 4. 日照の決まり: 操作の順で抜け道ができない
    if (part(4)) {
      await goto(page, 'ext-bird');
      await page.evaluate(() => {
        const v = window.__view.viewer;
        // 輪切り模型の点検のあと、外観の構図が見つからない図面でも、家の全体（切っていない家）で確かめる
        v.setCut(null);
        v.wideOrbit = true;
        v.viewAll();
      });
      await page.waitForTimeout(1200);
      await settle(page);
      const wideHome = await page.evaluate(() => ({ p: window.__view.viewer.camera.position.toArray(), t: window.__view.viewer.controls.target.toArray() }));
      /** 建物のまん中が画面のどこにあるか（cx, cy。画面の縁で ±1。カメラの後ろは null）と、画面の中央 50% のうち建物の箱が占める割合（mid） */
      const wideState = () =>
        page.evaluate(() => {
          const v = window.__view.viewer;
          const c = v.camera;
          c.updateMatrixWorld(true);
          const b = v.state.meta.bbox;
          const hc = b.min.clone().add(b.max).multiplyScalar(0.5);
          const behind = hc.clone().applyMatrix4(c.matrixWorldInverse).z > -0.05;
          const n = hc.clone().project(c);
          const t = Math.tan((c.fov * Math.PI) / 360);
          const d = c.position.clone();
          let mid = 0;
          for (let i = 0; i < 100; i++) {
            d.set((((i % 10) + 0.5) / 10 - 0.5) * t * c.aspect, ((Math.floor(i / 10) + 0.5) / 10 - 0.5) * t, -1).normalize().applyQuaternion(c.quaternion);
            let lo = 0;
            let hi = 1e9;
            for (const k of ['x', 'y', 'z']) {
              const t1 = (b.min[k] - c.position[k]) / d[k];
              const t2 = (b.max[k] - c.position[k]) / d[k];
              lo = Math.max(lo, Math.min(t1, t2));
              hi = Math.min(hi, Math.max(t1, t2));
            }
            if (hi >= lo) mid++;
          }
          const r = (x) => Math.round(x * 100) / 100;
          return { pos: c.position.toArray().map(r), cx: behind ? null : r(n.x), cy: behind ? null : r(n.y), mid: mid / 100, gap: r(b.distanceToPoint(c.position)), room: v.roomAtCamera?.()?.ri.room.name ?? null };
        });
      const L = (a, z) => ['回す', () => drag(page, P(...a), P(...z))];
      const Rt = (a, z) => ['ずらす', () => drag(page, P(...a), P(...z), 'right')];
      const In = (a, n) => ['寄る', () => wheel(page, P(...a), -100, n)];
      const Out = (a, n) => ['引く', () => wheel(page, P(...a), 100, n)];
      const seqs = {
        '寄る→回す': [In([0.75, 0.65], 6), L([0.4, 0.5], [0.7, 0.5]), L([0.5, 0.6], [0.5, 0.25]), L([0.6, 0.4], [0.2, 0.6])],
        '寄る→ずらす': [In([0.3, 0.4], 6), Rt([0.5, 0.5], [0.1, 0.9]), Rt([0.5, 0.5], [0.1, 0.9]), Rt([0.5, 0.5], [0.9, 0.2])],
        '回す→寄る→ずらす': [L([0.5, 0.6], [0.5, 0.05]), In([0.7, 0.3], 5), In([0.3, 0.7], 5), Rt([0.5, 0.5], [0.85, 0.85]), L([0.3, 0.5], [0.7, 0.3]), L([0.5, 0.3], [0.5, 0.8])],
        でたらめ: Array.from({ length: Math.min(18, STEPS) }, () => {
          const k = rnd();
          const a = [0.1 + rnd() * 0.8, 0.1 + rnd() * 0.8];
          const z = [0.05 + rnd() * 0.9, 0.05 + rnd() * 0.9];
          return k < 0.5 ? L(a, z) : k < 0.75 ? Rt(a, z) : k < 0.9 ? In(a, 5) : Out(a, 8);
        }),
      };
      for (const [name, acts] of Object.entries(seqs)) {
        await page.evaluate((h) => {
          const v = window.__view.viewer;
          v.setNavMode('orbit');
          v.camera.position.fromArray(h.p);
          v.controls.target.fromArray(h.t);
          v.camera.lookAt(v.controls.target);
          v.controls.update();
        }, wideHome);
        await settle(page, 4000);
        let n = 0;
        for (const [what, act] of acts) {
          n++;
          await act();
          const s = await wideState();
          // 壁を抜けて部屋に降りたあとは、室内の決まり（その場の見回し）
          const ok = !!s.room || (s.cx != null && Math.abs(s.cx) <= 0.6 && Math.abs(s.cy) <= 0.6);
          await note(`日照の決まり ${name} ${n}: ${what}`, ok ? [] : ['建物が画面のまん中あたりに無い'], s);
        }
        await shot(page, path.join(dir, `wide_${name.replace(/→/g, '-')}.jpg`));
      }
      await page.evaluate(() => (window.__view.viewer.wideOrbit = false));
    }

    // 5. 壁ぎわ・バルコニー・庭木
    if (part(5)) {
      await page.evaluate(() => {
        const v = window.__view.viewer;
        v.setCut(null);
        // 全体の眺めへ戻した回数（固まったときの戻し）を数える
        v.__rescues = 0;
        const o = v.viewAll.bind(v);
        v.viewAll = () => {
          v.__rescues++;
          o();
        };
      });
      const place = async (p, t) => {
        await page.evaluate(
          ([p, t]) => {
            const v = window.__view.viewer;
            v.setNavMode('orbit');
            v.camera.position.fromArray(p);
            v.controls.target.fromArray(t);
            v.camera.lookAt(v.controls.target);
            v.controls.update();
          },
          [p, t],
        );
        await settle(page, 4000);
      };
      const sides = await page.evaluate(() => {
        const v = window.__view.viewer;
        const b = v.state.meta.bbox;
        const cx = (b.min.x + b.max.x) / 2;
        const cz = (b.min.z + b.max.z) / 2;
        const g = (x, z) => v.state.site.groundAt?.(x, z) ?? 0;
        return [[b.max.x + 9, cz, b.max.x, cz], [b.min.x - 9, cz, b.min.x, cz], [cx, b.max.z + 9, cx, b.max.z], [cx, b.min.z - 9, cx, b.min.z]].map(([x, z, tx, tz]) => ({ p: [x, g(x, z) + 1.5, z], t: [tx, g(x, z) + 1.5, tz] }));
      });
      const bad = (m) => Math.max(m.face / 0.8, m.sky / 0.6);
      for (const [si, sd] of sides.entries()) {
        await place(sd.p, sd.t);
        // 目の高さのまま、壁へまっすぐ寄る（部屋へ抜けたら、抜ける手前 = 寄りきった所へ戻す）
        let last = null;
        const pose = () => page.evaluate(() => ({ p: window.__view.viewer.camera.position.toArray(), t: window.__view.viewer.controls.target.toArray() }));
        let before = await pose();
        // 置いた所ですでに壁が大きく写っている（大きな平らな妻壁など）ときは、それより悪くなったら数える
        const start = await viewMix(page);
        for (let i = 0; i < 18; i++) {
          await page.mouse.move(P(0.5, 0.5).x, P(0.5, 0.5).y);
          await page.mouse.wheel(0, -100);
          await page.waitForTimeout(150);
          await settle(page, 5000);
          const m = await viewMix(page);
          if (m.inside) {
            await place(before.p, before.t);
            break;
          }
          last = m;
          before = await pose();
          if (m.face > 0.8 && m.face > start.face + 0.02) {
            await note(`壁ぎわ ${si}: 目の高さで寄る ${i}`, ['壁だけの絵'], m);
            break;
          }
        }
        if (!last) continue;
        if (last.face <= 0.8) await note(`壁ぎわ ${si}: 寄りきった所`, [], last);
        await shot(page, path.join(dir, `wall_${si}.jpg`));
        // 部屋へ抜ける手前（寄りきった所）で回す
        for (const [k, [a, z]] of [[P(0.3, 0.5), P(0.8, 0.5)], [P(0.3, 0.5), P(0.8, 0.5)], [P(0.8, 0.5), P(0.2, 0.5)], [P(0.8, 0.5), P(0.2, 0.5)], [P(0.5, 0.3), P(0.5, 0.8)]].entries()) {
          const before = await viewMix(page);
          await drag(page, a, z);
          const after = await viewMix(page);
          const flags = [];
          if (after.rescues > before.rescues) flags.push('前触れなく全体へ戻った');
          if (!after.inside && after.face > 0.8 && after.face > before.face + 0.02) flags.push('回して壁だけの絵');
          await note(`壁ぎわ ${si}: 回す ${k}`, flags, after);
        }
        await shot(page, path.join(dir, `wall_${si}_turned.jpg`));
      }
      // 屋根の下のバルコニー・ポーチで見回す（まん中の目の高さから、横へ 8 回・上下へ）
      const porches = await page.evaluate(() =>
        window.__view.viewer.state.meta.rooms.filter((ri) => ['balcony', 'porch', 'deck', 'terrace'].includes(ri.room.type) && ri.room.area >= 2).map((ri) => ({ type: ri.room.type, p: [ri.center.x, ri.floorY + 1.5, ri.center.z] })),
      );
      for (const [bi, b] of porches.slice(0, 3).entries()) {
        await place(b.p, [b.p[0] + 1, b.p[1], b.p[2]]);
        if (!(await viewMix(page)).inside) continue; // 屋根の無いバルコニーは外の決まり
        for (let k = 0; k < 8; k++) {
          for (const [a, z, what] of [[P(0.2, 0.5), P(0.55, 0.5), '横へ'], [P(0.5, 0.2), P(0.5, 0.95), '上へ'], [P(0.5, 0.95), P(0.5, 0.05), '下へ'], [P(0.5, 0.3), P(0.5, 0.6), '戻す']]) {
            const before = await viewMix(page);
            await drag(page, a, z);
            const after = await viewMix(page);
            const flags = bad(after) >= 1.05 && bad(after) > bad(before) + 0.02 ? [after.sky / 0.6 > after.face / 0.8 ? '空だけの向きへ' : '手すり壁・壁だけの向きへ'] : [];
            await note(`${b.type} ${bi}: 見回す ${k} ${what}`, flags, after);
          }
        }
        await shot(page, path.join(dir, `porch_${bi}.jpg`));
      }
      // 輪切り模型で庭木へ寄る（木を指して 16 回）
      const trees = await page.evaluate(() => (window.__view.viewer.state.plan?.trees ?? []).slice(0, 2));
      for (const [ti, t] of trees.entries()) {
        if (!(await goto(page, 'cut-1'))) break;
        let worst = 0;
        for (let i = 0; i < 16; i++) {
          const at = await page.evaluate((t) => {
            const T = globalThis.__THREE;
            const v = window.__view.viewer;
            const g = v.state.site.groundAt?.(t.x, t.z) ?? 0;
            const p = new T.Vector3(t.x, g + t.r * 2.2, t.z).project(v.camera);
            const r = v.renderer.domElement.getBoundingClientRect();
            return p.z < 1 && Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95 ? { x: Math.round(r.left + ((p.x + 1) / 2) * r.width), y: Math.round(r.top + ((1 - p.y) / 2) * r.height) } : null;
          }, t);
          if (!at) break;
          await wheel(page, at, -100, 1);
          worst = Math.max(worst, await treeShare(page));
        }
        await note(`輪切り模型: 庭木 ${ti} へ寄る`, worst > 0.75 ? ['木が画面いっぱい'] : [], { tree: worst });
        await shot(page, path.join(dir, `cut_tree_${ti}.jpg`));
      }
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
