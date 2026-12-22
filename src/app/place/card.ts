/**
 * 選んだ想定の家の欄（数字・屋根・複製・削除）。つまみ（overlay.ts）と組で使い、家の横に出す。
 * 日照だけの画面の地図・3D と、本体の日照で同じ欄を使う（以前は 3 か所に別々の欄があり、項目も言葉も違っていた）
 */
import { h } from '../dom';
import {
  PITCH_MAX_SUN,
  PLANNED_DEFAULT_LABEL,
  PLANNED_LABEL_MAX,
  PLANNED_MAX_SIZE,
  PLANNED_MIN_HEIGHT,
  PLANNED_MIN_SIZE,
  PLANNED_PRESETS,
  ROOF_LABEL,
  ROOF_TYPES,
  pitchSun,
  type PlannedHouse,
} from '../../sun/plannedHouse';
import { fmtM, plannedFieldPatch, presetOf, type PlannedField } from '../../sun/plannedFields';
import type { Rect } from './overlay';
import './place.css';

export interface HouseCardOptions {
  host: HTMLElement;
  /** 今の家（消えていれば null） */
  get: () => PlannedHouse | null;
  /** 1 行の説明（建物からの方向・距離など） */
  where: () => string;
  /** 向きがそろっている相手 */
  aligned: () => string | null;
  patch: (p: Partial<PlannedHouse>) => boolean;
  rotate: (deg: number) => void;
  duplicate: () => void;
  remove: () => void;
  close: () => void;
  /** 下の時刻のバーなど、欄を重ねない部品 */
  bottomBar?: HTMLElement | null;
  /** 右側に空けておく幅 (px。地図のズームのボタンなど) */
  right?: number;
}

/** 屋根・高さの詳しい欄を開いているか（家を選び直しても覚えておく） */
let moreOpen = false;

export class HouseCard {
  readonly el: HTMLElement;
  private readonly fields: { key: PlannedField; el: HTMLInputElement | HTMLSelectElement; get: (p: PlannedHouse) => string }[] = [];
  private readonly where = h('div', { class: 'pcard-where' });
  private side: 'right' | 'left' | null = null;
  private last = '';

  constructor(private readonly o: HouseCardOptions) {
    const num = (key: PlannedField, label: string, unit: string, get: (p: PlannedHouse) => number, a: { min: number; max: number; step: number; title?: string }) => {
      const el = h('input', { type: 'number', inputmode: 'decimal', min: a.min, max: a.max, step: a.step, title: a.title, class: `pcard-in pcard-${key}` }) as HTMLInputElement;
      this.bind(key, el, (p) => fmtM(get(p)));
      return h('label', { class: 'pcard-num' }, h('span', null, label), h('span', { class: 'pcard-box' }, el, h('i', null, unit)));
    };
    const name = h('input', { type: 'text', class: 'pcard-name', maxlength: PLANNED_LABEL_MAX, placeholder: PLANNED_DEFAULT_LABEL, title: '名前（押すと直せます）', 'aria-label': '名前' }) as HTMLInputElement;
    this.bind('label', name, (p) => p.label ?? '');
    const preset = h('select', { class: 'pcard-preset', 'aria-label': '形' }, h('option', { value: '' }, '大きさを変えた形'), ...PLANNED_PRESETS.map((p) => h('option', { value: p.id }, p.label))) as HTMLSelectElement;
    this.bind('preset', preset, presetOf);
    const roof = h('select', { class: 'pcard-roof', 'aria-label': '屋根' }, ...ROOF_TYPES.map((r) => h('option', { value: r }, ROOF_LABEL[r]))) as HTMLSelectElement;
    this.bind('roof', roof, (p) => p.roof);
    const btn = (cls: string, text: string, title: string, fn: () => void) => h('button', { type: 'button', class: `pcard-btn ${cls}`, title, onclick: fn }, text);
    this.el = h(
      'div',
      { class: 'pcard', role: 'group', 'aria-label': '選んだ想定の家' },
      h('div', { class: 'pcard-head' }, name, h('button', { type: 'button', class: 'pcard-x', title: '選ぶのをやめる（Esc）', 'aria-label': '閉じる', onclick: () => o.close() }, '×')),
      this.where,
      h(
        'div',
        { class: 'pcard-main' },
        num('width', '幅', 'm', (p) => p.width, { min: PLANNED_MIN_SIZE, max: PLANNED_MAX_SIZE, step: 0.1, title: '棟（長手）の向きの長さ' }),
        num('depth', '奥行', 'm', (p) => p.depth, { min: PLANNED_MIN_SIZE, max: PLANNED_MAX_SIZE, step: 0.1 }),
        num('rotDeg', '向き', '°', (p) => p.rotDeg, { min: -360, max: 360, step: 1, title: '棟（長手）の方位。真北から時計回り（0 = 南北、90 = 東西）' }),
        num('ridgeHeight', '高さ', 'm', (p) => p.ridgeHeight, { min: PLANNED_MIN_HEIGHT, max: PLANNED_MAX_SIZE, step: 0.1, title: 'いちばん高い所' }),
      ),
      h(
        'div',
        { class: 'pcard-acts' },
        btn('pcard-rot', '90° 回す', '時計回りに 90° 回します（R。Shift+R で反対回り）', () => o.rotate(90)),
        btn('pcard-dup', '複製', '同じ家を隣に並べます（Ctrl+D）', () => o.duplicate()),
        btn('pcard-del', '削除', 'この家を消します（Delete）。取り消しで戻せます', () => o.remove()),
      ),
      h(
        'details',
        { class: 'pcard-more', open: moreOpen, ontoggle: (e: Event) => (moreOpen = (e.currentTarget as HTMLDetailsElement).open) },
        h('summary', null, '形・屋根'),
        h(
          'div',
          { class: 'pcard-main' },
          h('label', { class: 'pcard-num wide' }, h('span', null, '形'), preset),
          h('label', { class: 'pcard-num' }, h('span', null, '屋根'), roof),
          num('eaveHeight', '軒の高さ', 'm', (p) => p.eaveHeight, { min: PLANNED_MIN_HEIGHT, max: PLANNED_MAX_SIZE, step: 0.1, title: '壁の線での屋根の高さ（片流れは低い側）' }),
          num('pitch', '勾配', '寸', (p) => pitchSun(p), { min: 0, max: PITCH_MAX_SUN, step: 0.5, title: '入れると、いちばん高い所を計算します' }),
        ),
      ),
    );
    // 欄の中のキーは、下の地図・3D の操作（矢印で動く・R で回る・Delete で消える）に渡さない。Esc は選ぶのをやめる
    this.el.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      const typing = /^(INPUT|SELECT)$/.test(t.tagName);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.o.close();
      } else if (typing && !(e.ctrlKey || e.metaKey)) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          t.blur();
        }
      }
    });
    for (const ev of ['pointerdown', 'wheel', 'dblclick'] as const) this.el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    o.host.appendChild(this.el);
    this.sync();
  }

  private bind(key: PlannedField, el: HTMLInputElement | HTMLSelectElement, get: (p: PlannedHouse) => string): void {
    this.fields.push({ key, el, get });
    el.addEventListener('change', () => {
      const p = this.o.get();
      if (!p) return;
      const patch = plannedFieldPatch(p, key, el.value.normalize('NFKC'));
      if (patch && Object.keys(patch).length) this.o.patch(patch);
      // 整えた値（丸め・下限）か、読めなかったときは今の値に戻す
      this.sync(el);
    });
  }

  /** 今の値を欄に（入力中の欄は触らない。force の欄は書く） */
  sync(force?: HTMLElement): void {
    const p = this.o.get();
    if (!p) return;
    for (const f of this.fields) {
      if (f.el === document.activeElement && f.el !== force && f.el instanceof HTMLInputElement) continue;
      const v = f.get(p);
      if (f.el.value !== v) f.el.value = v;
      // 陸屋根は軒 = いちばん高い所。勾配も無い
      if (f.key === 'eaveHeight' || f.key === 'pitch') (f.el as HTMLInputElement).disabled = p.roof === 'flat';
    }
    const al = this.o.aligned();
    const w = [this.o.where(), al ? `${al}にそろっています` : ''].filter(Boolean).join('・');
    if (this.where.textContent !== w) this.where.textContent = w;
  }

  /** 動かしている間は薄くして、下の家が見えるように */
  setDragging(on: boolean): void {
    this.el.classList.toggle('dim', on);
  }

  /** 家（とつまみ）の横に置く。狭い画面では下に付ける（CSS） */
  place(r: Rect | null): void {
    const host = this.o.host;
    const W = host.clientWidth;
    const H = host.clientHeight;
    const narrow = W < 620;
    this.el.classList.toggle('dock', narrow);
    let bottom = H - 8;
    const bar = this.o.bottomBar;
    if (bar && bar.offsetHeight) bottom = Math.min(bottom, bar.getBoundingClientRect().top - host.getBoundingClientRect().top - 8);
    if (narrow) {
      // スマホ: 3D・地図の下に説明の欄が続く画面では、画面のいちばん下に出す（家とつまみを隠さない）。続かなければ時刻のバーの上
      const hr = host.getBoundingClientRect();
      const below = window.innerHeight - hr.bottom;
      const y = `${Math.round(below > this.el.offsetHeight * 0.6 ? 8 : Math.max(8, window.innerHeight - hr.top - bottom))}px`;
      if (this.last !== y) {
        this.el.style.transform = '';
        this.el.style.bottom = this.last = y;
      }
      return;
    }
    const w = this.el.offsetWidth || 264;
    const hh = this.el.offsetHeight || 230;
    const rightEdge = W - (this.o.right ?? 8);
    let x: number;
    if (r) {
      const fits = { right: r.x1 + 14 + w <= rightEdge, left: r.x0 - 14 - w >= 8 };
      // 前に出した側に入るなら、そのまま（視点を回している間に左右へ飛ばない）
      const side = this.side && fits[this.side] ? this.side : fits.right ? 'right' : fits.left ? 'left' : null;
      this.side = side;
      x = side === 'left' ? r.x0 - 14 - w : side === 'right' ? r.x1 + 14 : rightEdge - w;
    } else x = rightEdge - w;
    x = Math.max(8, Math.min(rightEdge - w, x));
    // 上の帯（今のモード・取り消し）に重ねない。下に入りきらないときだけ重ねる
    let top = 8;
    for (const b of host.querySelectorAll<HTMLElement>('.pbar')) {
      if (!b.offsetWidth || b.closest('.pstrip-stage')) continue;
      const br = b.getBoundingClientRect();
      const s = host.getBoundingClientRect();
      if (x < br.right - s.left + 8 && x + w > br.left - s.left - 8) top = Math.max(top, br.bottom - s.top + 8);
    }
    if (top > bottom - hh) top = 8;
    const y = Math.max(top, Math.min(bottom - hh, r ? (r.y0 + r.y1) / 2 - hh / 2 : 80));
    const t = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    if (this.last === t) return;
    this.last = t;
    this.el.style.bottom = '';
    this.el.style.transform = t;
  }

  dispose(): void {
    this.el.remove();
  }
}
