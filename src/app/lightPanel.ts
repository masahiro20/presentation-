/**
 * パースの「光」の欄（スイッチ bakedLight）。光の日時を選び、Blender で計算した光を貼る。
 * 計算は、この PC の中の計算係（start-light.bat）に頼む。計算係がいないときは、依頼をファイルで書き出し、結果のファイルを読み込む。
 */
import { focusOn } from '../core/focusSwitches';
import { helperStatus, keepLight, keptLight, startHelper, stopHelper, waitHelper } from '../light/lightClient';
import { DEFAULT_SITE } from '../sun/geo';
import { DEFAULT_LIGHT_AT, planLight } from '../light/lightJob';
import type { Viewer } from '../scene/viewer';
import type { DesignOptions } from '../styles/presets';
import { h, toast } from './dom';
import { state } from './state';

const SEASONS: [string, string, number, number][] = [
  ['winter', '冬至', 12, 22],
  ['spring', '春分・秋分', 3, 20],
  ['summer', '夏至', 6, 21],
];
const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16];

/** 欄の中の状態は、画面を描き直しても続ける（計算中にほかの操作をしても止まらない） */
const run = { busy: false, text: '', seconds: 0, auto: true, timer: 0, helper: null as boolean | null, token: 0 };
let paint: (() => void) | null = null;

/** 同じ形・同じ日時で前に計算した光があれば貼る */
async function fromKept(v: Viewer): Promise<boolean> {
  const key = planLight(v).job.fingerprint;
  if (v.light.pack?.fingerprint === key) return true;
  const file = await keptLight(key);
  if (!file || planLight(v).job.fingerprint !== key) return false;
  const { readLight } = await import('../light/bakedLight');
  v.light.set(readLight(file));
  return true;
}

async function bake(v: Viewer) {
  if (run.busy) return;
  const token = ++run.token;
  run.busy = true;
  run.text = '準備しています';
  run.seconds = 0;
  paint?.();
  try {
    if (await fromKept(v)) return;
    if (!(await helperStatus())) {
      run.helper = false;
      toast('光の計算係が動いていません。start-light.bat をダブルクリックしてから、もう一度押してください', 'info', 8000);
      return;
    }
    run.helper = true;
    const { exportLightJob } = await import('../light/lightJob');
    const { glb, job } = await exportLightJob(v);
    const id = await startHelper('light', glb, job);
    const file = await waitHelper(
      id,
      (text, seconds) => {
        run.text = text;
        run.seconds = seconds;
        paint?.();
      },
      () => token === run.token,
    );
    if (!file || token !== run.token) return;
    await keepLight(job.fingerprint, file);
    const { readLight } = await import('../light/bakedLight');
    v.light.set(readLight(file));
    toast(v.light.on ? '光の計算が終わりました' : '計算の間に形が変わりました。もう一度計算します', 'info', 4000);
  } catch (e) {
    toast(`光の計算: ${(e as Error).message}`, 'error', 8000);
  } finally {
    if (token === run.token) {
      run.busy = false;
      paint?.();
      watch(v);
    }
  }
}

/** 形・日時が変わったら、控えを探し、無ければ（計算係がいれば）裏で計算し直す。続けて変えている間は待つ */
function watch(v: Viewer) {
  window.clearTimeout(run.timer);
  if (v.light.on || v.light.sunOnly || !v.state) return;
  run.timer = window.setTimeout(async () => {
    if (v.light.on || v.light.sunOnly || run.busy) return;
    if (await fromKept(v)) return paint?.();
    if (run.auto && v.light.pack && run.helper !== false) void bake(v);
  }, 2500);
}

async function files(v: Viewer) {
  const { exportLightJob } = await import('../light/lightJob');
  const { downloadBlob } = await import('../scene/exportGlb');
  const { glb, job } = await exportLightJob(v);
  downloadBlob(glb, 'light.glb', 'model/gltf-binary');
  downloadBlob(JSON.stringify(job), 'light.json', 'application/json');
}

async function load(v: Viewer, file: File) {
  try {
    const { readLight } = await import('../light/bakedLight');
    const buf = await file.arrayBuffer();
    const pack = readLight(buf);
    v.light.set(pack);
    if (v.light.on) await keepLight(pack.fingerprint, buf);
    else toast('この光は、いまの形・日時と合いません。計算し直してください', 'info', 7000);
  } catch (e) {
    toast((e as Error).message, 'error', 7000);
  }
}

/** スイッチが切なら null */
export function lightPanel(v: Viewer, get: () => DesignOptions, change: (patch: Partial<DesignOptions>) => void): HTMLElement | null {
  if (!focusOn('bakedLight')) return null;
  const box = h('div', { class: 'light' });
  const draw = () => {
    const d = get();
    const at = d.lightAt ?? DEFAULT_LIGHT_AT;
    const season = SEASONS.find((s) => s[2] === at.month)?.[0] ?? 'winter';
    const pick = (label: string, value: string, options: [string, string][], on: (x: string) => void) =>
      h('label', { class: 'lay-f' }, h('span', null, label), h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value) }, ...options.map(([k, n]) => h('option', { value: k, ...(k === value ? { selected: true } : {}) }, n))));
    const set = (p: Partial<typeof at>) => {
      change({ lightAt: { ...at, ...p } });
      // 形は変わらないので、日時だけを照らし合わせ直す
      v.light.refresh();
      watch(v);
      draw();
    };
    const s = v.light.state;
    const night = d.timeOfDay === 'night';
    const line = run.busy ? `計算中　${Math.round(run.seconds)}秒　${run.text}。数分かかります。ほかの操作は続けられます` : s === 'on' ? '計算した光で表示しています' : s === 'stale' ? '形か日時が変わったので、軽い光で表示しています' : '軽い光で表示しています（まだ計算していません）';
    const recolored = v.light.recolored().length > 0;
    box.replaceChildren(
      h('p', { class: `light-state ${run.busy ? 'busy' : s}` }, line),
      ...(night
        ? []
        : [
            h(
              'div',
              { class: 'lay-g' },
              pick('季節', season, SEASONS.map(([k, n]) => [k, n]), (k) => {
                const q = SEASONS.find((x) => x[0] === k)!;
                set({ month: q[2], day: q[3] });
              }),
              d.timeOfDay === 'evening' ? h('p', { class: 'hint' }, '夕景は、日の入り前の低い太陽で計算します') : pick('時刻', String(at.hour), HOURS.map((x) => [String(x), `${x}時`]), (x) => set({ hour: Number(x) })),
            ),
          ]),
      ...(state.site.address === DEFAULT_SITE.address ? [h('p', { class: 'hint' }, '敷地がまだ入っていないので、仮の場所（東京）の太陽で計算します')] : []),
      ...(recolored ? [h('p', { class: 'hint' }, '床か壁の色が大きく変わりました。壁や天井に映る色は、計算し直すと合います')] : []),
      h(
        'div',
        { class: 'light-do' },
        run.busy
          ? h('button', { class: 'btn', onclick: () => { run.token++; run.busy = false; void stopHelper(); draw(); } }, 'やめる')
          : h('button', { class: 'btn primary', disabled: s === 'on' && !recolored, onclick: () => { if (recolored) v.light.set(null); void (recolored ? rebake(v) : bake(v)); } }, s === 'on' && !recolored ? '計算済み' : '光を計算する'),
      ),
      ...(s === 'on' ? [brightness(v, get, change)] : []),
      h(
        'details',
        { class: 'light-more' },
        h('summary', null, '計算係が使えないとき'),
        h('p', { class: 'hint' }, '依頼のファイルを書き出し、Blender のある PC で計算して、できた .light を読み込みます（scripts/blender/bake_light.py）'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => void files(v) }, '依頼を書き出す'), h('label', { class: 'btn sm' }, '光を読み込む', h('input', { type: 'file', accept: '.light', hidden: true, onchange: (e: Event) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void load(v, f).then(draw); } }))),
      ),
    );
  };
  paint = draw;
  v.light.onChange = () => {
    if (box.isConnected) draw();
    watch(v);
  };
  draw();
  watch(v);
  return box;
}

/** 色を大きく替えたあとの計算し直し（形の照合値は同じなので、控えは使わない） */
async function rebake(v: Viewer) {
  const key = planLight(v).job.fingerprint;
  await keepLight(key, new ArrayBuffer(0));
  await bake(v);
}

/** いまいる部屋の明るさ。部屋ごとに覚える */
function brightness(v: Viewer, get: () => DesignOptions, change: (patch: Partial<DesignOptions>) => void): HTMLElement {
  const key = () => `${v.light.room}:${v.light.pack!.conditions.tod}`;
  const now = () => get().roomExposure?.[key()] ?? 0;
  const text = (x: number) => (x === 0 ? '標準' : x > 0 ? `明るく +${x}` : `暗く −${-x}`);
  const out = h('output', null, text(now()));
  const set = (x: number) => {
    const all = { ...(get().roomExposure ?? {}) };
    if (x) all[key()] = x;
    else delete all[key()];
    change({ roomExposure: all });
    v.refreshLightBalance();
  };
  return h('label', { class: 'light-ev' }, h('span', null, 'いまいる部屋の明るさ'), out, h('input', { type: 'range', min: '-2', max: '2', step: '0.25', value: String(now()), oninput: (e: Event) => { const x = Number((e.target as HTMLInputElement).value); out.textContent = text(x); v.design.roomExposure = { ...(v.design.roomExposure ?? {}), [key()]: x }; v.refreshLightBalance(); }, onchange: (e: Event) => set(Number((e.target as HTMLInputElement).value)) }));
}
