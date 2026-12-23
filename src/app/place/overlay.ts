/**
 * 選んだ建物のまわりのつまみ（回す・大きさ）と、動かしている間の数字。
 *
 * 3D や地図の絵の上に重ねる HTML のボタンとして作る。だから
 *  - つまみを押しても、下の 3D・地図は動かない（視点が回らない・地図がずれない）
 *  - 指で押せる大きさをいつも保てる（3D を引いても小さくならない）
 *  - 地図（平面）でも 3D でも、見た目と動きが同じ
 * 家の値は持たない。離したときに 1 回だけ onCommit で渡す（動かしている間は onPreview）。
 */
import { h } from '../dom';
import type { EN } from '../../sun/plannedHouse';
import { pointInPolygon } from '../../core/geometry';
import {
  DRAG_START_PX,
  alignedLabel,
  boxCorners,
  knobEN,
  moveBox,
  moveText,
  resizeBox,
  rotateBox,
  rotText,
  sizeText,
  type PlaceBox,
  type SnapTarget,
} from '../../sun/placeMath';
import './place.css';

export interface XY {
  x: number;
  y: number;
}

/** 重ねる相手（3D・地図）との行き来 */
export interface PlaceView {
  /** つまみを入れる入れ物（position: relative / absolute） */
  host: HTMLElement;
  /** 東・北 (m) と地面からの高さ → host の左上からの px。見えない所なら null */
  project(p: EN, up?: number): XY | null;
  /** 画面の点 → 地面の東・北 (m)。空などなら null */
  unproject(clientX: number, clientY: number): EN | null;
}

export type PlaceDragKind = 'move' | 'rotate' | 'resize';

export interface PlaceTarget {
  box: PlaceBox;
  /** 角のつまみで大きさを変えられるか（計画の建物は変えられない） */
  resizable: boolean;
  /** 吸い付く相手（回し始めるときに聞く） */
  targets: () => SnapTarget[];
  /** 画面に出す向き。既定は box.rotDeg（計画の建物は図面の上の方位で出す） */
  shownDeg?: (rotDeg: number) => number;
  /** 動かしている間（家のメッシュを付いてこさせる） */
  onPreview: (box: PlaceBox, kind: PlaceDragKind) => void;
  /** 離した。変わっていれば呼ぶ */
  onCommit: (box: PlaceBox, before: PlaceBox, kind: PlaceDragKind) => void;
  /** 取り消した（Esc・2 本目の指・変わらなかった）: 見た目を元に戻す */
  onCancel: () => void;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PlaceOverlayOptions {
  view: PlaceView;
  /** 動かし始めた・終えた（視点の操作を止める・案内を薄くする） */
  onDragging?: (kind: PlaceDragKind | null) => void;
  /** 家とつまみの画面の範囲が変わった（数字の欄を横に置く） */
  onLayout?: (r: Rect | null) => void;
}

interface Drag {
  kind: PlaceDragKind;
  corner: number;
  id: number;
  sx: number;
  sy: number;
  touch: boolean;
  from: EN;
  box0: PlaceBox;
  box: PlaceBox;
  label: string | null;
  active: boolean;
  targets: SnapTarget[];
  un: (x: number, y: number) => EN | null;
  onTap?: (e: PointerEvent) => void;
}

const SVG = 'http://www.w3.org/2000/svg';
const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, cls: string): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(SVG, tag);
  e.setAttribute('class', cls);
  return e;
};
const fmt = (p: XY) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
const sameBox = (a: PlaceBox, b: PlaceBox) => Math.abs(a.ce - b.ce) < 1e-6 && Math.abs(a.cn - b.cn) < 1e-6 && Math.abs(a.rotDeg - b.rotDeg) < 1e-6 && Math.abs(a.width - b.width) < 1e-6 && Math.abs(a.depth - b.depth) < 1e-6;
/** つまみと壁の間 (px) */
const KNOB_GAP_PX = 46;
/** 家が画面でこれより小さいときは角のつまみを出さない（重なって押し間違える） */
const CORNER_MIN_PX = 64;

export class PlaceOverlay {
  readonly el: HTMLElement;
  private readonly svg = svgEl('svg', 'plo-svg');
  private readonly ring = svgEl('polyline', 'plo-ring');
  private readonly guide = svgEl('polyline', 'plo-guide');
  private readonly stem = svgEl('polyline', 'plo-stem');
  private readonly outline = svgEl('polygon', 'plo-outline');
  private readonly ghostLines = svgEl('path', 'plo-ghost');
  private readonly knob: HTMLButtonElement;
  private readonly corners: HTMLButtonElement[];
  private readonly read = h('div', { class: 'plo-read', role: 'status' });
  private readonly ghostTag = h('div', { class: 'plo-read plo-ghost-tag' });
  private target: PlaceTarget | null = null;
  private ghost: { box: PlaceBox; height: number; text: string } | null = null;
  private drag: Drag | null = null;
  /** 回すつまみを出す側（1 = 向き 90° のとき北）。見やすい方へ、つかんでいない間だけ替える */
  private side: 1 | -1 = 1;
  private sig = '';
  private rect: Rect | null = null;
  private quad: XY[] | null = null;

  constructor(private readonly o: PlaceOverlayOptions) {
    this.svg.append(this.ring, this.guide, this.outline, this.stem, this.ghostLines);
    this.knob = h('button', { class: 'plo-knob', type: 'button', tabindex: '-1', title: 'つかんで回す（敷地の辺・道路・真北に合います。Shift で自由に）', 'aria-label': '回す' }) as HTMLButtonElement;
    this.knob.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.3-5.2M19 3.5v4.2h-4.2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/></svg>';
    this.corners = [0, 1, 2, 3].map((i) => h('button', { class: 'plo-corner', type: 'button', tabindex: '-1', 'data-corner': i, title: 'つかんで大きさを変える（向かいの角は止まったまま）', 'aria-label': '大きさを変える' }) as HTMLButtonElement);
    this.el = h('div', { class: 'plo' }, this.svg, ...this.corners, this.knob, this.read, this.ghostTag);
    this.knob.addEventListener('pointerdown', (e) => this.grab(e, 'rotate', -1));
    this.corners.forEach((c, i) => c.addEventListener('pointerdown', (e) => this.grab(e, 'resize', i)));
    for (const b of [this.knob, ...this.corners]) {
      // つまみの上のホイール・右クリックで、下の 3D の拡大やページの拡大に化けない
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      b.addEventListener('click', (e) => e.stopPropagation());
    }
    o.view.host.appendChild(this.el);
    this.hideAll();
  }

  /** つまみを出す相手（null で消す）。つかんでいる途中なら取り消す */
  show(t: PlaceTarget | null): void {
    if (this.drag) this.cancel();
    this.target = t;
    this.sig = '';
    this.update();
  }

  /** 値が変わった（数字の入力・取り消し）: つまみの位置を合わせる。つかんでいる間は無視 */
  setBox(b: PlaceBox): void {
    if (!this.target || this.drag) return;
    this.target.box = { ce: b.ce, cn: b.cn, rotDeg: b.rotDeg, width: b.width, depth: b.depth };
    this.update();
  }

  /** 置く前の見本（null で消す） */
  setGhost(g: { box: PlaceBox; height: number; text: string } | null): void {
    this.ghost = g;
    this.sig = '';
    this.update();
  }

  get dragging(): PlaceDragKind | null {
    return this.drag?.active ? this.drag.kind : null;
  }
  /** つかんでいるか（まだ動かしていなくても） */
  get holding(): boolean {
    return !!this.drag;
  }

  private grab(e: PointerEvent, kind: PlaceDragKind, corner: number): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    this.begin(e, kind, corner, (x, y) => this.o.view.unproject(x, y));
  }

  /**
   * 家そのものをつかんだ（3D・地図の側の当たり判定から呼ぶ）。un はつかんだ高さの面での東・北（屋根をつかめば屋根が付いてくる）。
   * 動かさずに離したら onTap。戻り値: つかめたか
   */
  startMove(e: PointerEvent, un?: (x: number, y: number) => EN | null, onTap?: (e: PointerEvent) => void): boolean {
    return this.begin(e, 'move', -1, un ?? ((x, y) => this.o.view.unproject(x, y)), onTap);
  }

  /** 選んだ建物の足元の枠の中か。手前の建物に隠れていても、見えている枠をつかめば動かせる */
  over(e: { clientX: number; clientY: number }): boolean {
    if (!this.target || !this.quad) return false;
    const r = this.o.view.host.getBoundingClientRect();
    return pointInPolygon({ x: e.clientX - r.left, y: e.clientY - r.top }, this.quad);
  }

  private begin(e: PointerEvent, kind: PlaceDragKind, corner: number, un: Drag['un'], onTap?: Drag['onTap']): boolean {
    if (this.drag) {
      this.cancel();
      return false;
    }
    if (!this.target) return false;
    const from = un(e.clientX, e.clientY);
    if (!from) return false;
    const box0 = { ...this.target.box };
    this.drag = { kind, corner, id: e.pointerId, sx: e.clientX, sy: e.clientY, touch: e.pointerType !== 'mouse', from, box0, box: box0, label: null, active: false, targets: kind === 'rotate' ? this.target.targets() : [], un, onTap };
    window.addEventListener('pointermove', this.onMove, true);
    window.addEventListener('pointerup', this.onUp, true);
    window.addEventListener('pointercancel', this.onStop, true);
    window.addEventListener('pointerdown', this.onSecond, true);
    window.addEventListener('blur', this.onBlur);
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* 合成イベントなど */
    }
    return true;
  }

  private onMove = (e: PointerEvent): void => {
    const d = this.drag;
    const t = this.target;
    if (!d || !t || e.pointerId !== d.id) return;
    e.stopImmediatePropagation();
    const p = d.un(e.clientX, e.clientY);
    if (!d.active) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= (d.touch ? DRAG_START_PX.touch : DRAG_START_PX.mouse)) return;
      // 指は動き出すまでの遊びが大きいので、そこから測り直す（動き出しで飛ばない）
      if (d.touch && p) d.from = p;
      d.active = true;
      this.o.onDragging?.(d.kind);
    }
    if (!p) return;
    if (d.kind === 'move') d.box = moveBox(d.box0, d.from, p);
    else if (d.kind === 'resize') d.box = resizeBox(d.box0, d.corner, d.from, p, { free: e.shiftKey });
    else {
      const r = rotateBox(d.box0, d.from, p, d.targets, e.shiftKey);
      d.box = { ...d.box0, rotDeg: r.deg };
      d.label = r.label;
    }
    t.onPreview(d.box, d.kind);
    this.update();
  };

  private onUp = (e: PointerEvent): void => {
    const d = this.drag;
    const t = this.target;
    if (!d || e.pointerId !== d.id) return;
    e.stopImmediatePropagation();
    this.release();
    if (!t) return;
    if (!d.active) {
      this.update();
      d.onTap?.(e);
      return;
    }
    if (sameBox(d.box, d.box0)) t.onCancel();
    else {
      t.box = d.box;
      t.onCommit(d.box, d.box0, d.kind);
    }
    this.sig = '';
    this.update();
  };

  private onStop = (e: PointerEvent): void => {
    if (this.drag && e.pointerId === this.drag.id) this.cancel();
  };
  private onSecond = (e: PointerEvent): void => {
    // 2 本目の指（広げる・縮める）: 家は動かさずに元へ戻す。その指は下の地図・3D に渡さない（空いた所を押した扱いで選択が外れない）
    if (!this.drag || e.pointerId === this.drag.id) return;
    e.stopImmediatePropagation();
    this.cancel();
  };
  private onBlur = (): void => {
    this.cancel();
  };

  /** つかんでいるのを取り消して元に戻す。つかんでいたら true */
  cancel(): boolean {
    const d = this.drag;
    if (!d) return false;
    this.release();
    if (d.active) this.target?.onCancel();
    this.sig = '';
    this.update();
    return true;
  }

  private release(): void {
    const was = this.drag?.active;
    this.drag = null;
    window.removeEventListener('pointermove', this.onMove, true);
    window.removeEventListener('pointerup', this.onUp, true);
    window.removeEventListener('pointercancel', this.onStop, true);
    window.removeEventListener('pointerdown', this.onSecond, true);
    window.removeEventListener('blur', this.onBlur);
    if (was) this.o.onDragging?.(null);
  }

  private hideAll(): void {
    this.quad = null;
    for (const e of [this.knob, ...this.corners, this.read]) e.style.display = 'none';
    for (const s of [this.ring, this.guide, this.stem, this.outline]) s.setAttribute('points', '');
  }

  /** 視点・地図が動くたびに呼ぶ（位置が同じなら何もしない） */
  update(): void {
    const v = this.o.view;
    const d = this.drag;
    const t = this.target;
    const box = d?.box ?? t?.box ?? null;
    const cs = box ? boxCorners(box).map((p) => v.project(p)) : [];
    const c = box ? v.project({ e: box.ce, n: box.cn }) : null;
    const g = this.ghost ? boxCorners(this.ghost.box).map((p) => [v.project(p), v.project(p, this.ghost!.height)]) : null;
    const sig = JSON.stringify([cs, c, g, d?.active, d?.label, box, this.ghost?.text, v.host.clientWidth, v.host.clientHeight]);
    if (sig === this.sig) return;
    this.sig = sig;
    this.drawGhost(g);
    if (!box || !t || !c || cs.some((q) => !q)) {
      this.hideAll();
      this.layout(null);
      return;
    }
    const q = (this.quad = cs as XY[]);
    this.outline.setAttribute('points', q.map(fmt).join(' '));
    // 回すつまみ: 画面で壁から KNOB_GAP_PX 離れるように、その向きの 1 m が何 px かを測って決める
    const knobAt = (side: 1 | -1): { p: XY; wall: XY; gap: number } | null => {
      const w = v.project(knobEN(box, 0, side));
      const w1 = v.project(knobEN(box, 1, side));
      if (!w || !w1) return null;
      const gap = Math.max(0.6, Math.min(25, KNOB_GAP_PX / Math.max(1, Math.hypot(w1.x - w.x, w1.y - w.y))));
      const p = v.project(knobEN(box, gap, side));
      return p ? { p, wall: w, gap } : null;
    };
    const W = v.host.clientWidth;
    const H = v.host.clientHeight;
    const inView = (p: XY) => p.x > 30 && p.y > 30 && p.x < W - 30 && p.y < H - 30;
    let k = knobAt(this.side);
    if (!d) {
      // 家の裏に隠れない側（画面の下の側 = 手前）。真上から見て同じくらいなら今の側のまま
      const other = knobAt(this.side === 1 ? -1 : 1);
      if (other && (!k || (inView(other.p) && (!inView(k.p) || other.p.y > k.p.y + 24)))) {
        this.side = this.side === 1 ? -1 : 1;
        k = other;
      }
    }
    if (k) {
      this.put(this.knob, k.p);
      this.stem.setAttribute('points', `${fmt(k.wall)} ${fmt(k.p)}`);
    } else {
      this.knob.style.display = 'none';
      this.stem.setAttribute('points', '');
    }
    const xs = q.map((p) => p.x);
    const ys = q.map((p) => p.y);
    const small = Math.min(Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y), Math.hypot(q[1].x - q[2].x, q[1].y - q[2].y)) < 24 || Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < CORNER_MIN_PX;
    this.corners.forEach((b, i) => {
      if (!t.resizable || (small && d?.kind !== 'resize')) b.style.display = 'none';
      else this.put(b, q[i]);
      b.classList.toggle('on', d?.kind === 'resize' && d.corner === i);
    });
    this.knob.classList.toggle('on', d?.kind === 'rotate');
    // 回している間だけ: まわりの輪と、そろった相手の向きの線
    const turning = d?.active && d.kind === 'rotate' && k;
    if (turning) {
      const r = box.depth / 2 + k!.gap;
      const pts: string[] = [];
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const s = v.project({ e: box.ce + Math.sin(a) * r, n: box.cn + Math.cos(a) * r });
        if (s) pts.push(fmt(s));
      }
      this.ring.setAttribute('points', pts.join(' '));
    } else this.ring.setAttribute('points', '');
    if (turning && d!.label) {
      const a = (box.rotDeg * Math.PI) / 180;
      const L = Math.max(box.width, box.depth) * 1.6;
      const p1 = v.project({ e: box.ce - Math.sin(a) * L, n: box.cn - Math.cos(a) * L });
      const p2 = v.project({ e: box.ce + Math.sin(a) * L, n: box.cn + Math.cos(a) * L });
      this.guide.setAttribute('points', p1 && p2 ? `${fmt(p1)} ${fmt(p2)}` : '');
    } else this.guide.setAttribute('points', '');
    const rect: Rect = { x0: Math.min(...xs, k?.p.x ?? Infinity) - 14, y0: Math.min(...ys, k?.p.y ?? Infinity) - 14, x1: Math.max(...xs, k?.p.x ?? -Infinity) + 14, y1: Math.max(...ys, k?.p.y ?? -Infinity) + 14 };
    if (d?.active) {
      const deg = t.shownDeg ? t.shownDeg(box.rotDeg) : box.rotDeg;
      this.read.textContent = d.kind === 'rotate' ? rotText(deg, d.label) : d.kind === 'resize' ? sizeText(box) : moveText(box.ce - d.box0.ce, box.cn - d.box0.cn);
      this.read.classList.toggle('snap', !!d.label);
      this.read.style.display = '';
      const rw = this.read.offsetWidth || 120;
      const x = Math.max(6, Math.min(W - rw - 6, (rect.x0 + rect.x1) / 2 - rw / 2));
      const y = rect.y0 - 40 > 6 ? rect.y0 - 40 : Math.min(H - 40, rect.y1 + 10);
      this.read.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    } else this.read.style.display = 'none';
    this.layout(rect);
  }

  private layout(r: Rect | null): void {
    this.rect = r;
    if (!this.drag?.active) this.o.onLayout?.(r);
  }
  get screenRect(): Rect | null {
    return this.rect;
  }

  private put(b: HTMLElement, p: XY): void {
    b.style.display = '';
    b.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
  }

  private drawGhost(g: (XY | null)[][] | null): void {
    if (!g || !this.ghost || g.some((c) => !c[0])) {
      this.ghostLines.setAttribute('d', '');
      this.ghostTag.style.display = 'none';
      return;
    }
    const base = g.map((c) => c[0] as XY);
    const top = g.map((c) => c[1]);
    let d = `M${base.map(fmt).join('L')}Z`;
    if (top.every((p, i) => p && Math.hypot(p.x - base[i].x, p.y - base[i].y) > 1)) {
      d += `M${(top as XY[]).map(fmt).join('L')}Z`;
      base.forEach((b, i) => (d += `M${fmt(b)}L${fmt(top[i] as XY)}`));
    }
    this.ghostLines.setAttribute('d', d);
    const ys = [...base, ...top].filter((p): p is XY => !!p);
    this.ghostTag.textContent = this.ghost.text;
    this.ghostTag.style.display = '';
    const w = this.ghostTag.offsetWidth || 120;
    const cx = base.reduce((s, p) => s + p.x, 0) / 4;
    this.ghostTag.style.transform = `translate(${Math.round(Math.max(6, Math.min(this.o.view.host.clientWidth - w - 6, cx - w / 2)))}px, ${Math.round(Math.max(6, Math.min(...ys.map((p) => p.y)) - 34))}px)`;
  }

  /** いまの向きがそろっている相手（欄に出す） */
  aligned(): string | null {
    return this.target ? alignedLabel(this.target.box.rotDeg, this.target.targets()) : null;
  }

  dispose(): void {
    this.cancel();
    this.target = null;
    this.el.remove();
  }
}
