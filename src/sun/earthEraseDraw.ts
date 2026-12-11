/**
 * 実写 3D（Google・PLATEAU 写真付き）の建物を「囲んで消す」道具。日照だけ（sun.html）と本体の日照で共通。
 *
 * 周辺建物のデータ（PLATEAU・国土地理院・OSM）に無い建物（建ったばかりの家・物置・カーポートなど）は、クリックで選べないので、
 * 写真の上で角を順にクリックして囲み、その範囲を押しつぶして消す（GoogleEarthLayer.setErase）。
 *
 *  - クリック（押して 4 px 以内で離す）で角を足す。ドラッグは視点の操作のまま
 *  - 最初の角の近く（14 px）をクリック・ダブルクリック・Enter で閉じる（角 3 つ以上）。Backspace で 1 つ戻す、Esc でやめる
 *  - 角の位置は、写真の面（屋根・地面）に当たった点の東・北（真上から見ると足元どおりに囲める）
 *  - 描いている線は画面の一番手前に描く（depthTest なし）。影を落とさない・解析に入らない入れ物（overlay）に置く
 */
import * as THREE from 'three';

export interface EN {
  e: number;
  n: number;
}

export interface EraseDrawOptions {
  canvas: HTMLElement;
  camera: () => THREE.Camera;
  /** 線を置く入れ物（影・解析・撮影に入らないもの） */
  overlay: THREE.Object3D;
  /** 当てる面（実写のタイル）。当たらなければ y = 0 の面 */
  targets: () => THREE.Object3D[];
  toEN: (p: THREE.Vector3) => EN;
  toWorld: (e: number, n: number, y: number) => THREE.Vector3;
  invalidate: () => void;
  /** 囲み終わった（角 3 つ以上） */
  onDone: (ring: EN[]) => void;
  /** 終わった（囲み終えた・やめた）。道具の表示を戻す */
  onEnd: () => void;
}

const CLICK_PX = 4;
let active = 0;
/** 囲んでいる最中か（建物の案内・選択のクリックはこの間は動かない） */
export const eraseDrawActive = (): boolean => active > 0;
const CLOSE_PX = 14;
const COLOR = 0xe8590c;

/** 囲む道具を始める。戻り値で途中でやめる（onEnd も呼ぶ） */
export function startEraseDraw(o: EraseDrawOptions): () => void {
  const pts: { en: EN; y: number }[] = [];
  let hover: { en: EN; y: number } | null = null;
  let down: { x: number; y: number } | null = null;
  let ended = false;
  const mat = new THREE.LineBasicMaterial({ color: COLOR, depthTest: false, transparent: true });
  const dotMat = new THREE.MeshBasicMaterial({ color: COLOR, depthTest: false, transparent: true });
  const group = new THREE.Group();
  group.name = 'earth-erase-draw';
  group.renderOrder = 999;
  o.overlay.add(group);
  active++;
  const prevCursor = o.canvas.style.cursor;
  o.canvas.style.cursor = 'crosshair';

  const ndcOf = (cx: number, cy: number) => {
    const r = o.canvas.getBoundingClientRect();
    return new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  };
  const pick = (cx: number, cy: number): { en: EN; y: number } | null => {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndcOf(cx, cy), o.camera());
    const hit = rc.intersectObjects(o.targets(), true)[0];
    const p = hit?.point ?? rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    return p ? { en: o.toEN(p), y: p.y } : null;
  };
  const screenOf = (q: { en: EN; y: number }) => {
    const v = o.toWorld(q.en.e, q.en.n, q.y).project(o.camera());
    const r = o.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  };
  const redraw = () => {
    for (const c of [...group.children]) {
      group.remove(c);
      (c as THREE.Mesh).geometry?.dispose();
    }
    const seq = hover ? [...pts, hover] : pts;
    if (seq.length >= 2) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...seq, ...(seq.length >= 3 ? [seq[0]] : [])].map((q) => o.toWorld(q.en.e, q.en.n, q.y + 0.3))), mat);
      line.renderOrder = 999;
      group.add(line);
    }
    for (const q of pts) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), dotMat);
      dot.position.copy(o.toWorld(q.en.e, q.en.n, q.y + 0.3));
      dot.renderOrder = 999;
      group.add(dot);
    }
    o.invalidate();
  };
  const finish = (ok: boolean) => {
    if (ended) return;
    ended = true;
    active = Math.max(0, active - 1);
    o.canvas.removeEventListener('pointerdown', onDown, true);
    o.canvas.removeEventListener('pointermove', onMove, true);
    o.canvas.removeEventListener('pointerup', onUp, true);
    o.canvas.removeEventListener('dblclick', onDbl, true);
    window.removeEventListener('keydown', onKey, true);
    o.canvas.style.cursor = prevCursor;
    for (const c of [...group.children]) (c as THREE.Mesh).geometry?.dispose();
    o.overlay.remove(group);
    mat.dispose();
    dotMat.dispose();
    o.invalidate();
    if (ok && pts.length >= 3) o.onDone(pts.map((q) => q.en));
    o.onEnd();
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY };
  };
  const onMove = (e: PointerEvent) => {
    if (down || !pts.length) return;
    hover = pick(e.clientX, e.clientY);
    redraw();
  };
  const onUp = (e: PointerEvent) => {
    const d = down;
    down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_PX) return;
    // ほかの道具（建物の案内・選択）は eraseDrawActive() を見てこのクリックを無視する
    // （pointerup を止めると視点の操作が押したままになるので止めない）
    if (pts.length >= 3) {
      const s = screenOf(pts[0]);
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < CLOSE_PX) {
        finish(true);
        return;
      }
    }
    const q = pick(e.clientX, e.clientY);
    if (!q) return;
    pts.push(q);
    hover = null;
    redraw();
  };
  const onDbl = (e: MouseEvent) => {
    e.preventDefault();
    // ダブルクリックの 2 回目のクリックで同じ所に角が増えているので外す
    if (pts.length >= 2) {
      const a = pts[pts.length - 1].en;
      const b = pts[pts.length - 2].en;
      if (Math.hypot(a.e - b.e, a.n - b.n) < 0.3) pts.pop();
    }
    if (pts.length >= 3) finish(true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopImmediatePropagation();
      finish(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Backspace' && pts.length) {
      e.preventDefault();
      pts.pop();
      redraw();
    }
  };
  o.canvas.addEventListener('pointerdown', onDown, true);
  o.canvas.addEventListener('pointermove', onMove, true);
  o.canvas.addEventListener('pointerup', onUp, true);
  o.canvas.addEventListener('dblclick', onDbl, true);
  window.addEventListener('keydown', onKey, true);
  return () => finish(false);
}

/** 多角形の面積（m²） */
export function ringAreaEN(r: EN[]): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p.e * q.n - q.e * p.n;
  }
  return Math.abs(a) / 2;
}
