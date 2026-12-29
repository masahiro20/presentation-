/**
 * 平面図（方眼）の上の「確かめたい所」の印（core/readingDoubt.ts）。社内の読み込みの画面だけで使う。
 *
 *  - 階ごとに重い順で 5 つまで。残りは右下に件数で出し、押せば全部出す
 *  - 印を押すと、その場所を枠で囲み、理由と「直す」「合っている」を出す
 *  - 印は「?」の字の付いた札（色だけに頼らない）。方眼の拡大・移動に付いていき、選択の道具で何も選んでいないときだけ出す
 */
import type { Doubt } from '../core/readingDoubt';
import { clear, h } from './dom';

/** 1 つの階に初めから出す印の数 */
export const DOUBT_TOP = 5;

export interface DoubtMarksHost {
  svg: SVGSVGElement;
  /** 今の間取りの怪しい所（全部の階・重い順） */
  doubts: () => Doubt[];
  level: () => number;
  /** 印を出してよいか（選択の道具で、何も選んでいないとき） */
  active: () => boolean;
  /** 場所を枠で囲む（null で消す） */
  frame: (d: Doubt | null) => void;
  /** 直す道具を開く */
  fix: (d: Doubt) => void;
  /** 「合っている」。戻り値は、取り消すときに呼ぶ */
  confirm: (d: Doubt) => () => void;
}

export interface DoubtMarks {
  /** 図面の上に重ねる入れ物 */
  el: HTMLElement;
  /** 印を作り直す（間取り・階・道具が変わったとき） */
  refresh(): void;
  /** 位置だけ合わせ直す（拡大・移動） */
  place(): void;
  /** 開いている理由を閉じる */
  close(): void;
  /** その階の印の数 */
  count(level: number): number;
}

/** 直すボタンの言葉 */
export function fixWord(d: Doubt): string {
  switch (d.rule) {
    case 'guess-name':
    case 'no-name':
      return '名前を直す';
    case 'tatami':
    case 'thin-room':
    case 'bare-wall':
    case 'bare-border':
      return '壁を直す';
    case 'odd-fixture':
      return '部屋を見る';
    case 'door-in-room':
      return '壁を描く';
    case 'stair':
      return '階段を直す';
    case 'guess-opening':
    case 'double-opening':
    case 'outside-window':
    case 'huge-window':
    case 'weak-window':
    case 'window-no-tag':
      return /窓$/.test(d.name) ? '窓を直す' : '戸を直す';
    default:
      return '戸を直す';
  }
}

export function createDoubtMarks(host: DoubtMarksHost): DoubtMarks {
  const layer = h('div', { class: 'pe-doubts' });
  const pins = h('div', { class: 'pe-doubt-pins' });
  const bar = h('div', { class: 'pe-doubt-bar' });
  const card = h('div', { class: 'pe-doubt-card', role: 'dialog', 'aria-label': '確かめたい所', hidden: true });
  layer.append(pins, bar, card);
  let shown = true;
  let all = false;
  let open: Doubt | null = null;
  let undo: (() => void) | null = null;
  let level = NaN;
  let list: Doubt[] = [];
  let placed: { d: Doubt; el: HTMLElement }[] = [];

  /** 図面の座標 → 入れ物の中の px */
  const toPx = (x: number, y: number) => {
    const m = host.svg.getScreenCTM();
    const box = layer.getBoundingClientRect();
    if (!m) return { x: -999, y: -999 };
    return { x: m.a * x + m.c * y + m.e - box.left, y: m.b * x + m.d * y + m.f - box.top };
  };
  const place = () => {
    if (!layer.clientWidth) return;
    for (const { d, el } of placed) {
      const p = toPx(d.at.x, d.at.y);
      // 部屋は名前の上、窓・戸・階段は右上に置く（名前や戸をつかむ邪魔をしない）
      const q = d.target.type === 'room' ? { x: p.x, y: p.y - 28 } : { x: p.x + 18, y: p.y - 18 };
      el.style.transform = `translate(${Math.round(q.x)}px, ${Math.round(q.y)}px)`;
      el.hidden = q.x < 0 || q.y < 0 || q.x > layer.clientWidth || q.y > layer.clientHeight;
    }
    if (open && !card.hidden) {
      // 印の右下に出す。はみ出すときは左・上へ（スマホ幅では CSS で下に固定）
      const p = toPx(open.at.x, open.at.y);
      const [w, hh] = [card.offsetWidth, card.offsetHeight];
      const x = p.x + 40 + w > layer.clientWidth - 12 ? p.x - 40 - w : p.x + 40;
      card.style.left = `${Math.round(Math.max(12, Math.min(layer.clientWidth - w - 12, x)))}px`;
      card.style.top = `${Math.round(Math.max(12, Math.min(layer.clientHeight - hh - 12, p.y - 24)))}px`;
    }
  };
  const close = () => {
    if (!open) return;
    open = null;
    card.hidden = true;
    host.frame(null);
    for (const x of placed) x.el.classList.remove('on');
  };
  const show = (d: Doubt) => {
    open = d;
    undo = null;
    clear(card);
    card.append(
      h('div', { class: 'pe-doubt-head' }, h('b', null, d.name), h('button', { class: 'pe-doubt-x', 'aria-label': '閉じる', onclick: close }, '×')),
      h('p', null, d.reason),
      h(
        'div',
        { class: 'pe-doubt-act' },
        h('button', { class: 'btn sm', onclick: () => { close(); host.fix(d); } }, fixWord(d)),
        h('button', {
          class: 'btn sm',
          onclick: () => {
            close();
            undo = host.confirm(d);
            refresh();
          },
        }, '合っている'),
      ),
    );
    card.hidden = false;
    host.frame(d);
    for (const x of placed) x.el.classList.toggle('on', x.d.key === d.key);
    renderBar();
    place();
  };
  const renderBar = () => {
    clear(bar);
    const rest = list.length - DOUBT_TOP;
    if (list.length)
      bar.append(
        h('button', { class: 'pe-doubt-chip', 'aria-pressed': String(shown), title: shown ? '印を隠す' : '印を出す', onclick: () => { shown = !shown; close(); refresh(); } }, h('span', { class: 'pe-doubt-q', 'aria-hidden': 'true' }, '?'), shown ? `確かめたい所 ${all ? list.length : Math.min(list.length, DOUBT_TOP)}` : `確かめたい所 ${list.length}（印を隠しています）`),
      );
    if (shown && rest > 0) bar.append(h('button', { class: 'pe-doubt-chip', onclick: () => { all = !all; close(); refresh(); } }, all ? `${DOUBT_TOP} 件だけ出す` : `ほか ${rest} 件`));
    if (undo) bar.append(h('button', { class: 'pe-doubt-chip', onclick: () => { undo?.(); undo = null; refresh(); } }, '消した印を戻す'));
  };
  function refresh() {
    const lv = host.level();
    if (lv !== level) {
      level = lv;
      all = false;
      undo = null;
      close();
    }
    layer.hidden = !host.active();
    if (layer.hidden) {
      close();
      return;
    }
    list = host.doubts().filter((d) => d.level === lv);
    if (open && !list.some((d) => d.key === open!.key)) close();
    const now = shown ? list.slice(0, all ? undefined : DOUBT_TOP) : [];
    // 開いている間に描き直されても、押している途中の印を作り直さない（同じ並びなら位置だけ直す）
    if (now.length !== placed.length || now.some((d, i) => d.key !== placed[i].d.key)) {
      clear(pins);
      placed = now.map((d) => {
        const el = h('button', { class: `pe-doubt-pin${open?.key === d.key ? ' on' : ''}`, title: `${d.name}: ${d.reason}`, 'aria-label': `確かめたい所 ${d.name}。${d.reason}`, onclick: () => (open?.key === d.key ? close() : show(d)) }, h('span', null, '?'));
        // 印の上でホイールを回しても、図面が拡大縮小するように渡す
        el.addEventListener('wheel', (e) => { e.preventDefault(); host.svg.dispatchEvent(new WheelEvent('wheel', e)); }, { passive: false });
        pins.appendChild(el);
        return { d, el };
      });
    } else placed.forEach((x, i) => (x.d = now[i]));
    renderBar();
    place();
  }
  return { el: layer, refresh, place, close, count: (lv) => host.doubts().filter((d) => d.level === lv).length };
}
