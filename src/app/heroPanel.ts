/**
 * パースの「決めの1枚」の欄（スイッチ heroShot）。いま見ている構図を、同じ形・日時・素材のまま Blender で描き、現像して保存する。
 * 計算は、この PC の中の計算係（scripts/blender/light_server.py）に頼む。図面・お客様のお名前は渡さない。
 */
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { helperStatus, startHelper, stopHelper, waitHelper } from '../light/lightClient';
import { horizontalFov, SHOT_QUALITY, verticalFov, type ShotQuality } from '../light/shotJob';
import type { Viewer } from '../scene/viewer';
import type { Shot } from '../scene/shots';
import type { ShotFile, ShotGrade } from '../light/develop';
import { addFinished } from './finishImport';
import { h, toast } from './dom';
import { emit } from './state';

const ASPECTS: [string, string, number][] = [
  ['wide', '横長 16:9', 16 / 9],
  ['a4', 'A4 横', 297 / 210],
  ['square', '正方形', 1],
];
/** 内観の決まり: 目の高さ 1,450mm・横の画角 60 度（広げすぎると部屋が実際より広く見える） */
const EYE = 1.45;
const WIDE = 60;

const run = { busy: false, text: '', seconds: 0, token: 0, aspect: 'wide' };
let paint: (() => void) | null = null;

function cameraFacts(v: Viewer, aspect: number) {
  const p = v.camera.position;
  const room = v.cameraIndoors() ? v.state?.meta.rooms.filter((r) => r.floorY < p.y).sort((a, b) => b.floorY - a.floorY)[0] : undefined;
  return { room, eye: room ? Math.round((p.y - room.floorY) * 1000) : null, wide: Math.round(horizontalFov(v.camera.fov, aspect)) };
}

/** いまの構図を、内観の決まりに合わせる（立つ場所と見る向きは変えない） */
function tidyCamera(v: Viewer, aspect: number) {
  const { room } = cameraFacts(v, aspect);
  const view = v.currentView();
  const pos = view.pos.clone();
  if (room) pos.y = room.floorY + EYE;
  const d = view.target.clone().sub(view.pos);
  const flat = new THREE.Vector3(d.x, 0, d.z).normalize().multiplyScalar(3);
  v.flyTo({ pos, target: pos.clone().add(flat).setY(pos.y - 0.25), fov: verticalFov(WIDE, aspect), architectural: true }, 500);
}

async function make(v: Viewer, quality: ShotQuality, shots: () => Shot[]) {
  if (run.busy) return;
  const token = ++run.token;
  Object.assign(run, { busy: true, text: '準備しています', seconds: 0 });
  paint?.();
  try {
    if (!(await helperStatus())) {
      toast('光の計算係が動いていません。start-light.bat をダブルクリックしてから、もう一度押してください', 'info', 8000);
      return;
    }
    const aspect = ASPECTS.find((a) => a[0] === run.aspect)![2];
    const { exportShotJob } = await import('../light/shotJob');
    const { glb, job } = await exportShotJob(v, quality, aspect);
    const id = await startHelper('shot', glb, job);
    const buf = await waitHelper(
      id,
      (text, seconds) => {
        Object.assign(run, { text, seconds });
        paint?.();
      },
      () => token === run.token,
    );
    if (!buf || token !== run.token) return;
    const { readShot } = await import('../light/develop');
    await openDevelop(readShot(buf), job.sky, shots());
  } catch (e) {
    toast(`決めの1枚: ${(e as Error).message}`, 'error', 8000);
  } finally {
    if (token === run.token) {
      run.busy = false;
      paint?.();
    }
  }
}

/** 現像の画面: 左に絵、右に調整と保存 */
export async function openDevelop(file: ShotFile, sky: string, shots: Shot[]) {
  const back = h('div', { class: 'dev-back', role: 'dialog', 'aria-label': '決めの1枚' });
  const close = () => {
    dev?.dispose();
    back.remove();
    window.removeEventListener('keydown', esc);
  };
  const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
  window.addEventListener('keydown', esc);
  const head = h('div', { class: 'dev-head' }, h('h3', null, '決めの1枚'), h('button', { class: 'btn', onclick: close }, '閉じる'));
  const a = file.align;
  if (file.refused) {
    back.append(
      head,
      h(
        'div',
        { class: 'dev-no' },
        h('p', null, `${file.refused}。絵は出していません。`),
        h('p', null, `ずれた所 ${a.lumps} か所（2画素を超えた点 ${a.over2} ／ 輪郭の点 ${a.edges}）`),
        h('ul', null, ...(file.spots ?? []).slice(0, 6).map((s) => h('li', null, `左から ${Math.round((s.x / file.width) * 100)}%、上から ${Math.round((s.y / file.height) * 100)}% の所`))),
        h('p', { class: 'hint' }, '構図を少し変えて、もう一度描いてください。続くときは、この画面の内容を開発の担当に伝えてください'),
      ),
    );
    document.body.append(back);
    return;
  }
  const { Developer, NEUTRAL } = await import('../light/develop');
  const plate = await new THREE.TextureLoader().loadAsync(`data:image/jpeg;base64,${sky}`);
  plate.colorSpace = THREE.SRGBColorSpace;
  const dev: InstanceType<typeof Developer> = new Developer(file, plate);
  const g: ShotGrade = { ...NEUTRAL };
  const draw = () => dev.draw(g);
  const slide = (label: string, k: keyof ShotGrade, min: number, max: number, words: [string, string]) => {
    const out = h('output', null, '標準');
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: '0.1', value: '0' }) as HTMLInputElement;
    const show = () => {
      const x = g[k];
      out.textContent = Math.abs(x) < 0.05 ? '標準' : `${x > 0 ? words[1] : words[0]} ${Math.abs(x).toFixed(1)}`;
    };
    input.oninput = () => {
      g[k] = Number(input.value);
      show();
      draw();
    };
    resets.push(() => {
      input.value = '0';
      g[k] = 0;
      show();
    });
    return h('label', { class: 'light-ev' }, h('span', null, label), out, input);
  };
  const resets: (() => void)[] = [];
  const r = file.record;
  const target = h('select', null, h('option', { value: '' }, 'カットに結び付けない'), ...shots.map((s) => h('option', { value: s.id }, s.title))) as HTMLSelectElement;
  const bytes = () => dev.png(g);
  const save = async () => {
    const { downloadBlob } = await import('../scene/exportGlb');
    const t = new Date(r.madeAt);
    const two = (n: number) => String(n).padStart(2, '0');
    downloadBlob((await bytes()) as Uint8Array<ArrayBuffer>, `決めの1枚_${r.quality}_${t.getFullYear()}${two(t.getMonth() + 1)}${two(t.getDate())}-${two(t.getHours())}${two(t.getMinutes())}.png`, 'image/png');
  };
  const use = () => {
    draw();
    const shot = shots.find((s) => s.id === target.value) ?? null;
    addFinished(dev.renderer.domElement.toDataURL('image/jpeg', 0.93), shot, '決めの1枚.png');
    emit('gallery');
    toast('ご提案書に使う写真に入れました', 'ok', 4000);
  };
  const cam = r.camera;
  back.append(
    head,
    h(
      'div',
      { class: 'dev-body' },
      h('div', { class: 'dev-pic' }, dev.renderer.domElement),
      h(
        'div',
        { class: 'dev-side' },
        slide('全体の明るさ', 'exposure', -1.5, 1.5, ['暗く', '明るく']),
        slide('太陽', 'sun', -3, 1.5, ['弱く', '強く']),
        slide('空', 'sky', -2, 1.5, ['弱く', '強く']),
        ...(file.layers.has('in.lamp') ? [slide('室内の照明', 'lamp', -3, 5, ['弱く', '強く'])] : []),
        ...(file.interior ? [slide('窓の外', 'outside', -2, 2, ['暗く', '明るく'])] : []),
        slide('色', 'warm', -1, 1, ['涼しく', '暖かく']),
        h('button', { class: 'btn sm', onclick: () => { resets.forEach((f) => f()); draw(); } }, '標準に戻す'),
        h('div', { class: 'dev-use' }, h('label', { class: 'lay-f' }, h('span', null, '使うカット'), target), h('button', { class: 'btn primary', onclick: use }, 'ご提案書に使う'), h('button', { class: 'btn', onclick: () => void save() }, '画像を保存')),
        h(
          'details',
          { class: 'light-more' },
          h('summary', null, 'この絵の記録'),
          h('p', { class: 'hint' }, `モデルの版 ${r.model}　${new Date(r.madeAt).toLocaleString('ja-JP')}　${r.quality}`),
          h('p', { class: 'hint' }, `${r.light.season}（太陽の高さ ${r.light.sunAltitude}度）　目の高さ ${cam.eyeHeight ?? '—'}　横の画角 ${cam.horizontalFov}度`),
          h('p', { class: 'hint' }, `歩く画面との輪郭のずれ: 2画素を超えた所 ${a.lumps} か所`),
          ...r.estimated.map((t) => h('p', { class: 'hint' }, `推定: ${t}`)),
          h('p', { class: 'hint' }, `計算 ${Math.round(file.info.seconds)}秒（${file.info.device}）`),
        ),
      ),
    ),
  );
  document.body.append(back);
  draw();
}

/** スイッチが切なら null */
export function heroPanel(v: Viewer, shots: () => Shot[]): HTMLElement | null {
  if (!focusOn('heroShot')) return null;
  const box = h('div', { class: 'light' });
  const draw = () => {
    const aspect = ASPECTS.find((a) => a[0] === run.aspect)![2];
    const c = cameraFacts(v, aspect);
    const off = c.eye != null && (c.eye < 1390 || c.eye > 1510 || c.wide > 66);
    box.replaceChildren(
      h('p', { class: 'hint' }, 'いま見ている構図を、写真に近い光で描きます。形・素材・日時は歩く画面と同じです'),
      h('label', { class: 'lay-f' }, h('span', null, '絵の形'), h('select', { onchange: (e: Event) => { run.aspect = (e.target as HTMLSelectElement).value; draw(); } }, ...ASPECTS.map(([k, n]) => h('option', { value: k, ...(k === run.aspect ? { selected: true } : {}) }, n)))),
      ...(c.eye != null ? [h('p', { class: 'light-state' }, `目の高さ ${c.eye.toLocaleString()}mm　横の画角 ${c.wide}度${c.wide > 75 ? '　広すぎて、部屋が実際より広く見えます' : ''}`)] : []),
      ...(off ? [h('button', { class: 'btn sm', onclick: () => { tidyCamera(v, aspect); setTimeout(draw, 900); } }, '目の高さと画角を整える')] : []),
      ...(run.busy ? [h('p', { class: 'light-state busy' }, `計算中　${Math.round(run.seconds)}秒　${run.text}`)] : []),
      h(
        'div',
        { class: 'light-do' },
        ...(run.busy
          ? [h('button', { class: 'btn', onclick: () => { run.token++; run.busy = false; void stopHelper(); draw(); } }, 'やめる')]
          : (['draft', 'final'] as const).map((q) => h('button', { class: `btn ${q === 'draft' ? 'primary' : ''}`, onclick: () => void make(v, q, shots) }, q === 'draft' ? '下見を描く' : `${SHOT_QUALITY[q].label}で描く`))),
      ),
    );
  };
  paint = () => box.isConnected && draw();
  draw();
  box.addEventListener('pointerenter', () => !run.busy && draw());
  return box;
}
