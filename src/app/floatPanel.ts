/**
 * 3D の上に出す小さな案内（周辺建物を押したときの編集の枠など）の置き方。
 *  - 押した所の近くに出すが、枠の実際の大きさを測って、画面（stage）の中・下の時刻のバーより上に必ず収める
 *  - 入りきらない高さは枠の中でスクロール（ボタンが画面の外・バーの裏に隠れない）
 *  - 見出し（handle）をつかんで動かせる（3D の見たい所に重なったとき）
 */

export interface FloatOptions {
  /** 枠と重ねたくない、画面の下の帯（時刻のバーなど）。この上端より上に収める */
  bottomBar?: HTMLElement | null;
  /** つかんで動かす所（見出し）。省略 = 枠の最初の子 */
  handle?: HTMLElement | null;
}

const MARGIN = 8;

/** stage の中での、下の帯より上の使える高さ（px） */
function usableBottom(stage: HTMLElement, bar?: HTMLElement | null): number {
  const s = stage.getBoundingClientRect();
  let bottom = s.height - MARGIN;
  if (bar && bar.isConnected && bar.offsetParent) {
    const b = bar.getBoundingClientRect();
    // 下の半分にある帯だけ（上のツールバーは避けない）
    if (b.height > 0 && b.top - s.top > s.height / 2) bottom = Math.min(bottom, b.top - s.top - MARGIN);
  }
  return Math.max(120, bottom);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(Math.max(lo, hi), v));
}

/**
 * 枠を stage に入れて、押した所（画面の座標 cx, cy）の近くの、はみ出さない位置に置く。動かせるようにする。
 * 枠は position: absolute の要素（stage の子）
 */
export function placeFloating(el: HTMLElement, stage: HTMLElement, cx: number, cy: number, opts: FloatOptions = {}): void {
  if (!el.parentNode) stage.appendChild(el);
  el.style.zIndex = '30';
  el.style.overflowY = 'auto';
  el.style.overscrollBehavior = 'contain';
  const s = stage.getBoundingClientRect();
  const bottom = usableBottom(stage, opts.bottomBar);
  el.style.maxHeight = `${bottom - MARGIN}px`;
  const pw = el.offsetWidth;
  const ph = el.offsetHeight;
  const x = cx - s.left;
  const y = cy - s.top;
  // 押した所の右に置く。右に入らなければ左に
  let left = x + 14;
  if (left + pw > s.width - MARGIN) left = x - pw - 14;
  left = clamp(left, MARGIN, s.width - pw - MARGIN);
  const top = clamp(y - 24, MARGIN, bottom - ph);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  makeDraggable(el, stage, opts);
}

/** 見出しをつかんで動かせるようにする（stage の中に収める） */
export function makeDraggable(el: HTMLElement, stage: HTMLElement, opts: FloatOptions = {}): void {
  const handle = opts.handle ?? (el.firstElementChild as HTMLElement | null);
  if (!handle || handle.dataset.drag === '1') return;
  handle.dataset.drag = '1';
  handle.style.cursor = 'move';
  handle.style.touchAction = 'none';
  handle.title = handle.title || 'ドラッグで動かせます';
  handle.addEventListener('pointerdown', (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('button, input, select, a, label')) return;
    e.preventDefault();
    e.stopPropagation();
    const s = stage.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const bottom = usableBottom(stage, opts.bottomBar);
    const move = (ev: PointerEvent) => {
      ev.preventDefault();
      const left = clamp(ev.clientX - s.left - dx, MARGIN, s.width - el.offsetWidth - MARGIN);
      const top = clamp(ev.clientY - s.top - dy, MARGIN, bottom - Math.min(el.offsetHeight, 80));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
}
