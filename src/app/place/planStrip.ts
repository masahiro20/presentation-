/** 計画の建物の向き・位置を数字で入れる帯（つまみと組で使う。日照だけの画面と本体の日照で同じ） */
import { h } from '../dom';
import './place.css';

export interface PlanStripOptions {
  /** 今の向き（図面の上の方位、度）と位置（東・北 m） */
  get: () => { deg: number; e: number; n: number; aligned: string | null };
  rotate: (delta: number) => void;
  setDeg: (deg: number) => void;
  setPos: (e: number, n: number) => void;
  extra?: (HTMLElement | null)[];
}

export class PlanStrip {
  readonly el: HTMLElement;
  private readonly deg: HTMLInputElement;
  private readonly e: HTMLInputElement;
  private readonly n: HTMLInputElement;
  private readonly note = h('span', { class: 'pstrip-note' });

  constructor(private readonly o: PlanStripOptions) {
    const num = (cls: string, step: number, label: string, set: (v: number) => void) => {
      const i = h('input', { type: 'number', inputmode: 'decimal', class: `pstrip-in ${cls}`, step, 'aria-label': label }) as HTMLInputElement;
      i.addEventListener('change', () => {
        const v = Number(i.value.normalize('NFKC'));
        if (i.value.trim() !== '' && Number.isFinite(v)) set(v);
        this.sync(true);
      });
      i.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === 'Escape') {
          if (ev.key === 'Escape') this.sync(true);
          ev.preventDefault();
          i.blur();
        }
        if (!(ev.ctrlKey || ev.metaKey)) ev.stopPropagation();
      });
      return i;
    };
    const btn = (t: string, title: string, d: number) => h('button', { type: 'button', class: 'pbar-btn', title, onclick: () => o.rotate(d) }, t);
    this.deg = num('pstrip-deg', 0.5, '向き（度）', (v) => o.setDeg(v));
    this.e = num('pstrip-e', 0.1, '東へ（m）', (v) => o.setPos(v, o.get().n));
    this.n = num('pstrip-n', 0.1, '北へ（m）', (v) => o.setPos(o.get().e, v));
    this.el = h(
      'div',
      { class: 'pstrip' },
      h('span', { class: 'pstrip-g' }, h('span', { class: 'pstrip-k' }, '向き'), btn('−1°', '反時計回りに 1°', -1), h('span', { class: 'pcard-box' }, this.deg, h('i', null, '°')), btn('+1°', '時計回りに 1°', 1), btn('90°', '時計回りに 90°（R）', 90)),
      h('span', { class: 'pstrip-g pstrip-pos' }, h('span', { class: 'pstrip-k' }, '東へ'), h('span', { class: 'pcard-box' }, this.e, h('i', null, 'm')), h('span', { class: 'pstrip-k' }, '北へ'), h('span', { class: 'pcard-box' }, this.n, h('i', null, 'm'))),
      ...(o.extra ?? []),
      this.note,
    );
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.sync();
  }

  sync(force = false): void {
    const g = this.o.get();
    const put = (i: HTMLInputElement, v: number, d: number) => {
      if (i === document.activeElement && !force) return;
      const s = String(Math.round(v * 10 ** d) / 10 ** d);
      if (i.value !== s) i.value = s;
    };
    put(this.deg, ((g.deg % 360) + 360) % 360, 1);
    put(this.e, g.e, 2);
    put(this.n, g.n, 2);
    const t = g.aligned ? `${g.aligned}にそろっています` : '';
    if (this.note.textContent !== t) this.note.textContent = t;
  }
}
