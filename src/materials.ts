/**
 * 素材の確認用の部屋（materials.html）: 候補 20 点を、同じ光・同じカメラで見る。作り直した質感と、今の質感を切り替えて比べ、12 点を選ぶ。
 * 本体と同じ材料（makeMaterial）・同じ環境の光・同じトーンマッピングを使う。
 */
const store = globalThis as { __FOCUS?: Record<string, boolean>; __materials?: unknown };
store.__FOCUS = { ...store.__FOCUS, heroMats: true, lightPhotos: true };
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FINISH_CATEGORIES, type Product } from './coordinate/catalog';
import { makeNeutralEnvTexture } from './scene/sky';
import { CANDIDATES, type Candidate } from './styles/heroCandidates';
import { HEROES } from './styles/heroList';
import { exteriorById, interiorById, EXTERIOR_STYLES, INTERIOR_STYLES, type ExteriorStyle, type InteriorStyle } from './styles/presets';
import { preloadPhotoTextures } from './styles/photoTextures';
import { makeMaterial, type MatSpec } from './styles/textures';
import './styles/materialsPage.css';

const PICK = 'madori.heroPick.v1';
const root = document.getElementById('materials')!;
const products = new Map<string, Product>(FINISH_CATEGORIES.flatMap((c) => c.products).map((p) => [p.id, p]));

/** 商品の素材（今の質感）。作り直した質感は hero を足す */
function specOf(c: Candidate, hero: boolean): MatSpec {
  const s = structuredClone({ ext: exteriorById(EXTERIOR_STYLES[0].id), int: interiorById(INTERIOR_STYLES[0].id) }) as { ext: ExteriorStyle; int: InteriorStyle };
  products.get(c.product)?.apply?.(s);
  const id = c.product;
  const m = id.startsWith('floor.') ? s.int.floor : id.startsWith('wall.') ? s.int.wall : id.startsWith('aw.') ? s.int.accentWall! : id.startsWith('ext.') ? s.ext.wall : id.startsWith('acc.') ? s.ext.accent! : id.startsWith('door.') ? s.int.door : s.int.furniture.counter;
  return { ...m, ...(hero && c.hero ? { hero: c.hero } : {}), ...(c.on === 'door' ? { grainV: true } : {}) };
}

let picked: string[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(PICK) ?? '');
    if (Array.isArray(v)) return v.filter((x) => products.has(x));
  } catch {
    /* まだ選んでいない */
  }
  return CANDIDATES.filter((c) => c.hero).map((c) => c.product);
})();
let now = CANDIDATES[0];
let remade = true;
let near = true;

root.innerHTML = `
  <main><canvas></canvas><div class="cap"></div><div class="sw" role="group"></div></main>
  <aside><h1>素材の確認</h1><p class="lead">同じ光・同じ位置で見比べて、12 点を選びます。</p><ol></ol><div class="foot"><b></b><button type="button" class="copy">選んだ12点をコピー</button></div></aside>`;
const canvas = root.querySelector('canvas')!;
const main = root.querySelector('main')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#dfe6ec');
const camera = new THREE.PerspectiveCamera(40, 1, 0.02, 40);
const controls = new OrbitControls(camera, canvas);
controls.minDistance = 0.25;
controls.maxDistance = 7;
controls.addEventListener('change', () => draw());
const sun = new THREE.DirectionalLight('#fff3e2', 3.2);
sun.position.set(3.4, 3.2, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.1, far: 14 });
sun.shadow.normalBias = 0.01;
scene.add(sun, sun.target);

/** 面（UV はメートル。本体の meshBuilder と同じ決まり） */
function plane(w: number, h: number, at: [number, number, number], rot: [number, number, number], key: string): THREE.Mesh {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w, uv.getY(i) * h);
  const m = new THREE.Mesh(g);
  m.position.set(...at);
  m.rotation.set(...rot);
  m.userData.key = key;
  m.receiveShadow = m.castShadow = true;
  scene.add(m);
  return m;
}
/** 箱（面ごとに、長い辺へ木目。両端は木口） */
function board(w: number, h: number, d: number, at: [number, number, number], key: string): THREE.Mesh {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv');
  const size = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const [a, b] = size[f];
    for (let i = f * 4; i < f * 4 + 4; i++) {
      const [x, y] = [uv.getX(i) * a, uv.getY(i) * b];
      if (a >= b) uv.setXY(i, x + at[0], y + at[1]);
      else uv.setXY(i, y + at[1], x + at[0]);
    }
  }
  const m = new THREE.Mesh(g);
  m.position.set(...at);
  m.userData.key = key;
  m.receiveShadow = m.castShadow = true;
  scene.add(m);
  return m;
}
const W = 3.64;
const H = 2.4;
plane(W, W, [0, 0, 0], [-Math.PI / 2, 0, 0], 'floor');
plane(W, H, [0, H / 2, -W / 2], [0, 0, 0], 'wall');
plane(W, H, [-W / 2, H / 2, 0], [0, Math.PI / 2, 0], 'side');
// 造作: 天板 1820×600×30 と、下の扉 3 枚（4mm の隙間）
board(1.82, 0.03, 0.6, [-0.1, 0.865, -W / 2 + 0.3], 'top');
for (let i = 0; i < 3; i++) board(0.6, 0.78, 0.02, [-0.1 + (i - 1) * 0.604, 0.46, -W / 2 + 0.57], 'door');
board(1.8, 0.78, 0.54, [-0.1, 0.46, -W / 2 + 0.28], 'body');

const neutral: Record<string, MatSpec> = {
  floor: { pattern: 'paint', color: '#b9b6b0', roughness: 0.7 },
  wall: { pattern: 'paint', color: '#e3e1dc', roughness: 0.9 },
  side: { pattern: 'paint', color: '#e3e1dc', roughness: 0.9 },
  top: { pattern: 'paint', color: '#e9e7e2', roughness: 0.5 },
  door: { pattern: 'paint', color: '#e9e7e2', roughness: 0.55 },
  body: { pattern: 'paint', color: '#4a4845', roughness: 0.8 },
};
const TARGET: Record<Candidate['on'], string[]> = { floor: ['floor'], wall: ['wall', 'side'], outer: ['wall', 'side'], door: ['door', 'top'], top: ['top'] };
const CAMERA: Record<Candidate['on'], { near: number[]; far: number[] }> = {
  floor: { near: [0.75, 0.75, 1.1, 0.25, 0, 0.35], far: [2.0, 1.45, 3.9, -0.25, 0.55, -0.8] },
  wall: { near: [1.1, 1.5, -0.95, 0.55, 1.45, -1.82], far: [2.0, 1.45, 3.9, -0.25, 1.1, -0.8] },
  outer: { near: [1.1, 1.5, -0.95, 0.55, 1.45, -1.82], far: [2.0, 1.45, 3.9, -0.25, 1.1, -0.8] },
  door: { near: [1.25, 1.2, -0.6, 0.62, 0.78, -1.3], far: [1.5, 1.45, 1.7, -0.1, 0.65, -1.4] },
  top: { near: [1.15, 1.3, -0.7, 0.35, 0.86, -1.5], far: [1.5, 1.45, 1.7, -0.1, 0.65, -1.4] },
};

function dress(): void {
  const spec = specOf(now, remade);
  const on = TARGET[now.on];
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const key = m.userData.key as string;
    let s: MatSpec = on.includes(key) ? spec : neutral[key];
    if (key === 'top' && now.on === 'door') s = { ...spec, grainV: undefined };
    // 扉の縦の木目: 板の UV は長い辺を u にしているので、そのままで縦に通る
    if (key === 'door' && now.on === 'door') s = { ...spec, grainV: undefined };
    const face = makeMaterial(s);
    m.material = key === 'top' && s.hero === 'oakVeneer' ? [0, 1, 2, 3, 4, 5].map((f) => (f < 2 ? makeMaterial({ pattern: 'wood', color: s.color, roughness: 0.7, hero: 'oakEnd' }) : face)) : face;
  });
}
function aim(): void {
  const [x, y, z, a, b, c] = CAMERA[now.on][near ? 'near' : 'far'];
  camera.position.set(x, y, z);
  controls.target.set(a, b, c);
  controls.update();
}
let queued = false;
function draw(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    renderer.render(scene, camera);
  });
}
function resize(): void {
  const r = main.getBoundingClientRect();
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix();
  draw();
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function list(): void {
  const ol = root.querySelector('ol')!;
  ol.innerHTML = CANDIDATES.map((c) => {
    const p = products.get(c.product)!;
    return `<li class="${c === now ? 'on' : ''}"><button type="button" class="see" data-p="${c.product}"><i style="background:${p.swatch[0]}"></i><span><b>${esc(p.name)}</b><small>${esc([p.maker === '—' ? '' : p.maker, p.code, p.color].filter(Boolean).join(' '))}</small></span></button><label><input type="checkbox" data-p="${c.product}" ${picked.includes(c.product) ? 'checked' : ''}/><span>選ぶ</span></label></li>`;
  }).join('');
  root.querySelector('.foot b')!.textContent = `${picked.length} / 12 点`;
  const p = products.get(now.product)!;
  const d = now.hero && HEROES[now.hero];
  root.querySelector('.cap')!.innerHTML = `<b>${esc([p.name, p.color].filter((x) => x && x !== '—').join(' '))}</b><span>${esc(now.why)}</span>${d?.guess && remade ? `<small>要確認: ${esc(d.guess)}</small>` : ''}`;
  root.querySelector('.sw')!.innerHTML = `<div>${now.hero ? `<button type="button" data-v="now" class="${remade ? '' : 'on'}">今の質感</button><button type="button" data-v="new" class="${remade ? 'on' : ''}">作り直した質感</button>` : '<em>今の質感だけ（選ばれたら作り直します）</em>'}</div><div><button type="button" data-v="near" class="${near ? 'on' : ''}">近く</button><button type="button" data-v="far" class="${near ? '' : 'on'}">引き</button></div>`;
}
function show(c: Candidate, opts: { remade?: boolean; near?: boolean } = {}): void {
  now = c;
  remade = opts.remade ?? remade;
  near = opts.near ?? near;
  dress();
  aim();
  list();
  draw();
}
root.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (b.classList.contains('see')) show(CANDIDATES.find((c) => c.product === b.dataset.p)!);
  const v = b.dataset.v;
  if (v === 'now' || v === 'new') show(now, { remade: v === 'new' });
  if (v === 'near' || v === 'far') show(now, { near: v === 'near' });
  if (b.classList.contains('copy')) {
    const text = picked.map((id, i) => `${i + 1}. ${[products.get(id)!.maker, products.get(id)!.name, products.get(id)!.code, products.get(id)!.color].filter((x) => x && x !== '—').join(' ')}`).join('\n');
    navigator.clipboard.writeText(text).then(
      () => (b.textContent = 'コピーしました'),
      () => (b.textContent = 'コピーできませんでした'),
    );
    setTimeout(() => (b.textContent = '選んだ12点をコピー'), 1800);
  }
});
root.addEventListener('change', (e) => {
  const i = e.target as HTMLInputElement;
  if (i.type !== 'checkbox') return;
  picked = i.checked ? [...picked, i.dataset.p!] : picked.filter((p) => p !== i.dataset.p);
  localStorage.setItem(PICK, JSON.stringify(picked));
  root.querySelector('.foot b')!.textContent = `${picked.length} / 12 点`;
});

addEventListener('resize', resize);
void preloadPhotoTextures().then(() => {
  // 環境の光は、本体の室内と同じ（空の青を持ち込まない、暖かい無彩色）
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromEquirectangular(makeNeutralEnvTexture('day')).texture;
  scene.environmentIntensity = 0.75;
  pm.dispose();
  resize();
  show(now);
  store.__materials = { show, CANDIDATES, renderer, scene, camera };
});
