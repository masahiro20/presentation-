/** 配置の帯: 今していること（動かす・足す・隠す）と、取り消し・やり直し。3D・地図の上にいつも同じ形で出す */
import { clear, h, toast } from '../dom';
import type { EditHistory } from '../../sun/editHistory';
import './place.css';

export interface PlaceMode {
  id: string;
  label: string;
  title?: string;
  /** 使えないときの理由（押すと出す）。使えるなら null */
  blocked?: () => string | null;
}

export interface PlaceBarOptions {
  modes: PlaceMode[];
  /** モードのボタンを押した（今のモードをもう一度押したら null = やめる） */
  onMode: (id: string | null) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => { label: string } | null;
  canRedo: () => { label: string } | null;
}

export class PlaceBar {
  readonly el: HTMLElement;
  private readonly btns = new Map<string, HTMLButtonElement>();
  private readonly say = h('div', { class: 'pbar-say', role: 'status' });
  private readonly extra = h('div', { class: 'pbar-extra' });
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private mode: string | null = null;

  constructor(private readonly o: PlaceBarOptions) {
    for (const m of o.modes)
      this.btns.set(
        m.id,
        h(
          'button',
          {
            type: 'button',
            class: 'pbar-btn',
            'data-mode': m.id,
            title: m.title,
            'aria-pressed': 'false',
            onclick: () => {
              const why = m.blocked?.() ?? null;
              if (why && this.mode !== m.id) toast(why, 'info');
              else o.onMode(this.mode === m.id ? null : m.id);
            },
          },
          m.label,
        ) as HTMLButtonElement,
      );
    const icon = (flip: boolean) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"${flip ? ' style="transform:scaleX(-1)"' : ''}><path d="M4 9h10a5.5 5.5 0 0 1 0 11H8M8 4.5 3.5 9 8 13.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
    this.undoBtn = h('button', { type: 'button', class: 'pbar-btn icon pbar-undo', 'aria-label': '取り消す', html: icon(false), onclick: () => o.undo() }) as HTMLButtonElement;
    this.redoBtn = h('button', { type: 'button', class: 'pbar-btn icon pbar-redo', 'aria-label': 'やり直す', html: icon(true), onclick: () => o.redo() }) as HTMLButtonElement;
    this.el = h('div', { class: 'pbar' }, h('div', { class: 'pbar-row' }, ...this.btns.values(), h('span', { class: 'pbar-gap' }), this.undoBtn, this.redoBtn), h('div', { class: 'pbar-now' }, this.say, this.extra));
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.refresh();
    this.set(null, null);
  }

  /** 今のモードと、次に何をすればよいかの 1 文。extra はそのモードの部品（置く家の形など） */
  set(mode: string | null, say: string | null, extra: HTMLElement | null = null): void {
    this.mode = mode;
    for (const [id, b] of this.btns) {
      b.classList.toggle('on', id === mode);
      b.setAttribute('aria-pressed', String(id === mode));
    }
    if (this.say.textContent !== (say ?? '')) this.say.textContent = say ?? '';
    if (this.extra.firstChild !== extra) {
      clear(this.extra);
      if (extra) this.extra.appendChild(extra);
    }
    (this.say.parentElement as HTMLElement).style.display = say || extra ? '' : 'none';
  }

  /** 取り消し・やり直しが使えるか、モードが使えるか */
  refresh(): void {
    const u = this.o.canUndo();
    const r = this.o.canRedo();
    this.undoBtn.disabled = !u;
    this.redoBtn.disabled = !r;
    this.undoBtn.title = u ? `取り消す: ${u.label}（Ctrl+Z）` : '取り消す（Ctrl+Z）';
    this.redoBtn.title = r ? `やり直す: ${r.label}（Ctrl+Shift+Z）` : 'やり直す（Ctrl+Shift+Z）';
    for (const m of this.o.modes) this.btns.get(m.id)?.classList.toggle('off', !!m.blocked?.());
  }
}

/** 文字の入力中か（キーの操作を効かせない） */
export function typingIn(t: EventTarget | null): boolean {
  const e = t as HTMLElement | null;
  if (!e || !e.tagName) return false;
  if (e.isContentEditable || /^(TEXTAREA|SELECT)$/.test(e.tagName)) return true;
  return e.tagName === 'INPUT' && !/^(checkbox|radio|button|range)$/.test((e as HTMLInputElement).type);
}

/** 取り消し・やり直しのキー。扱う組み合わせなら 'undo' / 'redo' */
export function undoKey(e: KeyboardEvent): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  return k === 'y' && !e.shiftKey ? 'redo' : null;
}

/** 記録を 1 つ戻す・進めて、何が戻ったかを出す */
export function runHistory(hist: EditHistory, dir: 'undo' | 'redo'): boolean {
  const l = hist[dir]();
  if (l) toast(`${dir === 'undo' ? '取り消しました' : 'やり直しました'}: ${l}`, 'ok');
  return !!l;
}
