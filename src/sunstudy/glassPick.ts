/**
 * 「この部分はガラス／壁」を 3D の上でクリックして指定する区画（日照だけのツールと、プレゼンツールの 3DS 取り込みで共用）。
 *
 * 読み込んだ 3D データのガラスは、マテリアルの透け具合と名前で自動で見分ける（glass.ts）。
 * CAD によってはガラスが不透明なマテリアルで書き出されていて見分けられないので、手で指定する道を用意する。
 * 指定は placement.glassOverrides（部品の鍵 → 'glass' | 'solid'）に入る。日照だけのツールではプロジェクトと一緒に保存される。
 * プレゼンツールでは、取り込んだ 3D データそのものが保存の対象外なので、指定も残らない（開き直したら取り込みからやり直す）。
 *
 * 指定は部品（材質ごと）の単位。壁と窓がひとつの部品になっているデータでは窓だけを選べないので、
 * 建物の大きな部分を占める部品をガラスにするときは、まとめてガラスになることを確かめてから入れる（bigPartShare）。
 *
 * この区画は画面の部品だけを持つ。3D の当たり判定・保存・解析結果の破棄は host に任せる（画面ごとに作りが違うため）。
 */
import * as THREE from 'three';
import { h, clear, toast } from '../app/dom';
import { glassPartKey, glassPartLabel, type GlassOverride } from './glass';

/** クリックとみなす動きの上限（px）。これより動いたら視点の操作 */
const CLICK_MAX_PX = 4;

export interface GlassPickHost {
  /** 3D の画面（クリックを受ける要素） */
  canvas: HTMLElement;
  /** クリックした所の建物の部品（メッシュ）。建物の外なら null */
  pickPart(ev: PointerEvent): THREE.Object3D | null;
  /** 表示中の建物の部品（メッシュ） */
  parts(): THREE.Object3D[];
  /** 今の手での指定 */
  overrides(): Record<string, GlassOverride> | undefined;
  /** 指定を変える（mode = null で自動の見分けに戻す）。見た目・保存・解析結果の破棄まで行う */
  setOverride(key: string, mode: GlassOverride | null): void;
}

export interface GlassPickUi {
  /** 区画の中身（見出しは呼ぶ側で付ける） */
  el: HTMLElement;
  /** クリックで指定している最中か（この間、呼ぶ側は建物のドラッグなどを止める） */
  armed(): boolean;
  /** 指定をやめる */
  disarm(): void;
  /** 表示を更新する（建物を読み込み直したとき・指定が変わったとき） */
  refresh(): void;
  /** 後片付け（画面を離れるとき） */
  dispose(): void;
}

/** これ以上の割合を占める部品をガラスにするときは確かめる（窓 1 か所のガラスは、建物の面の 1〜2% ほど） */
export const BIG_PART_SHARE = 0.08;

function meshArea(o: THREE.Object3D): number {
  const m = o as THREE.Mesh;
  const pos = m.isMesh ? m.geometry?.getAttribute('position') : null;
  if (!pos) return 0;
  const idx = m.geometry.index;
  const n = idx ? idx.count : pos.count;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let sum = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(m.matrixWorld);
    b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(m.matrixWorld);
    c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(m.matrixWorld);
    sum += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return sum;
}

/** part が建物全体（parts）の面の広さに占める割合（0〜1）。同じ鍵の部品（同じ名前・材質）はまとめて数える */
export function bigPartShare(part: THREE.Object3D, parts: THREE.Object3D[]): number {
  const key = glassPartKey(part);
  let all = 0;
  let mine = 0;
  for (const p of parts) {
    const a = meshArea(p);
    all += a;
    if (p === part || glassPartKey(p) === key) mine += a;
  }
  return all > 0 ? mine / all : 0;
}

/** クリックした部品を、今がガラスなら壁に、壁ならガラスにするときの指定（自動の見分けと同じになるなら指定を外す） */
export function toggledOverride(part: THREE.Object3D): GlassOverride | null {
  const want = !part.userData.glass;
  const auto = !!part.userData.autoGlass;
  if (want === auto) return null;
  return want ? 'glass' : 'solid';
}

export function createGlassPick(host: GlassPickHost): GlassPickUi {
  let on = false;
  let down: { x: number; y: number } | null = null;
  // 2 つのツールで CSS が違うので、この区画の見た目は style で持つ
  const status = h('div', { style: 'background:#f7f5f1;border:1px solid rgba(0,0,0,.08);border-radius:8px;padding:8px 10px;font-size:12.5px;line-height:1.6;margin:6px 0' });
  const btn = h('button', { class: 'btn sm' }) as HTMLButtonElement;
  const list = h('div', { style: 'display:flex;flex-direction:column;gap:4px;max-height:240px;overflow:auto' });
  const el = h(
    'div',
    { class: 'glass-pick' },
    h('p', { class: 'hint', style: 'margin:0 0 6px' }, '窓のガラスは日が通ります（影を落とさず、日当たりの計算でも光を通します）。枠・壁は日を止めます。'),
    status,
    h('div', { class: 'btn-row' }, btn),
    h('p', { class: 'hint', style: 'margin:6px 0' }, '指定は部品ごとです。壁と窓がひとつの部品になっているデータでは、窓だけを選べません（建物の大きな部分をガラスにしようとすると、確かめの表示が出ます）。'),
    list,
  );

  const refresh = () => {
    const parts = host.parts();
    const n = parts.filter((p) => p.userData.glass).length;
    status.textContent = n
      ? `ガラスとして扱っている所: ${n} か所`
      : 'このデータには、ガラスと分かる部分が見つかりませんでした。窓に面が張ってあると日が止まります。下のボタンで、窓をクリックしてガラスにできます（穴があいているだけの窓は、そのまま日が通ります）。';
    btn.textContent = on ? '指定を終わる' : 'ガラスにする所をクリックで指定';
    btn.classList.toggle('primary', on);
    clear(list);
    const ov = host.overrides() ?? {};
    for (const [key, mode] of Object.entries(ov)) {
      list.appendChild(
        h(
          'div',
          { style: 'display:grid;grid-template-columns:1fr auto;gap:2px 8px;align-items:center;font-size:12.5px;padding:6px 8px;border-radius:6px;background:#f7f5f1' },
          h('span', { style: 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title: glassPartLabel(key) }, glassPartLabel(key)),
          h('button', { class: 'btn sm', onclick: () => apply(key, null), title: '手での指定を外して、自動の見分けに戻します' }, '自動に戻す'),
          h('span', { style: 'grid-column:1 / -1;font-size:11.5px;opacity:.7' }, mode === 'glass' ? '手でガラスに指定（日が通る）' : '手で壁に指定（日を止める）'),
        ),
      );
    }
  };

  const apply = (key: string, mode: GlassOverride | null) => {
    host.setOverride(key, mode);
    refresh();
  };

  const onDown = (ev: PointerEvent) => {
    if (on && ev.button === 0) down = { x: ev.clientX, y: ev.clientY };
  };
  const onUp = (ev: PointerEvent) => {
    if (!on || !down || ev.button !== 0) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved > CLICK_MAX_PX) return; // 視点の操作
    const part = host.pickPart(ev);
    if (!part) {
      toast('建物の窓（ガラスにしたい面）をクリックしてください');
      return;
    }
    const key = glassPartKey(part);
    const mode = toggledOverride(part);
    const toGlass = !part.userData.glass;
    if (toGlass) {
      const share = bigPartShare(part, host.parts());
      if (share >= BIG_PART_SHARE && !window.confirm(`この部品「${glassPartLabel(key)}」は、建物の面のおよそ ${Math.round(share * 100)}% を占めています。\n窓だけでなく、つながっている壁・屋根もまとめてガラス（日が通る）になります。\n\nこのままガラスにしますか？`)) return;
    }
    apply(key, mode);
    toast(toGlass ? `「${glassPartLabel(key)}」をガラスにしました（日が通ります）` : `「${glassPartLabel(key)}」を壁に戻しました（日を止めます）`, 'ok');
  };
  const setArmed = (v: boolean) => {
    if (on === v) return;
    on = v;
    down = null;
    host.canvas.style.cursor = v ? 'crosshair' : '';
    if (v) toast('ガラスにしたい窓をクリックしてください。もう一度クリックすると壁に戻ります', 'info', 6000);
    refresh();
  };
  btn.addEventListener('click', () => setArmed(!on));
  host.canvas.addEventListener('pointerdown', onDown);
  host.canvas.addEventListener('pointerup', onUp);
  refresh();

  return {
    el,
    armed: () => on,
    disarm: () => setArmed(false),
    refresh,
    dispose: () => {
      setArmed(false);
      host.canvas.removeEventListener('pointerdown', onDown);
      host.canvas.removeEventListener('pointerup', onUp);
    },
  };
}
