/**
 * 日照シミュレーションの 3D: 想定の家（未建築の隣家）を置く・直す。
 *
 * 分譲地などで隣の家がまだ建っていないときに、建った想定の家（屋根付きの仮の形。src/sun/plannedHouse.ts）を置き、
 * 影・日照時間マップ・測定点・日影図に入れる（レポート・日影図の注記に「想定で置いた建物 N 棟（未建築・仮の形状）」と出る）。
 *
 * 操作（選ぶ・つまみ・数字の欄・足す・複製・取り消し・キー）は src/app/place/housePlacer.ts。ここは 3D との橋渡しと、
 * ステージの帯（選ぶ・動かす／家を足す／建物を隠す／取り消し）・サイドパネルの一覧だけを持つ。
 * 変更は state の関数を通す（'neighbors' を 1 回発火 → simStep が古い解析結果を捨て、周辺建物を作り直してから refresh() を呼ぶ）。
 * 選択の強調は scene.groups.select に入れる（影を落とさない・解析に入らない・撮影に写さない）。
 */
import * as THREE from 'three';
import { clear, h, toast } from '../../app/dom';
import { PlaceBar } from '../../app/place/bar';
import { HousePlacer, SAY_SELECTED } from '../../app/place/housePlacer';
import { MeshPreview, view3d } from '../../app/place/view3d';
import { ALIGN_COLORS } from '../../sun/align';
import { DRAG_START_PX } from '../../sun/placeMath';
import { plannedHeightText, plannedSizeText } from '../../sun/plannedFields';
import { PLANNED_DEFAULT_LABEL, ROOF_LABEL } from '../../sun/plannedHouse';
import { buildingExclusionEN, buildingFootprintEN } from '../building';
import { neighborWhere } from '../disclosure';
import { sitePolygonEN } from '../environment';
import { overlapWarning, plannedStore, shapeSelect, studyShape, studySnapTargets } from '../plannedPlace';
import type { StudyScene } from '../scene';
import { clearGroup } from '../scene';
import { clearPlannedHouses, placeHistory, plannedHouses, setPlannedEnabled, study, type PlannedNeighbor } from '../state';
import { worldToEN } from '../types';
import type { EN } from '../types';

/** 選択の強調色（建物を選んで隠すの選択と同じ橙） */
const SEL_COLOR = ALIGN_COLORS.target;

export const PLANNED_SECTION_TITLE = '想定の家（未建築の隣家）';
export const PLANNED_ARM_LABEL = '＋ 想定の家を足す';
export const PLANNED_INCLUDE_LABEL = '想定の建物を含める（影・解析）';

export interface PlannedEditOptions {
  scene: StudyScene;
  /** 3D の上に重ねるステージ（つまみ・数字の欄を入れる） */
  stage: HTMLElement;
  /** 下の時刻のバー（数字の欄を重ねない） */
  bottomBar?: HTMLElement | null;
  /** 建物の中心（ワールド）: 一覧の方向・距離の基準 */
  center: () => THREE.Vector3;
  /** 置くモードに入る直前（測定点の配置を止める、隣家のポップアップを閉じる、周辺建物の表示を入れる） */
  onArm: () => void;
  /** 想定の家を選んだとき（隣家のポップアップを閉じる） */
  onSelect: () => void;
  /** 建物を選んで隠すモード（帯のボタンから出入りする） */
  hide: { active: () => boolean; set: (on: boolean) => void };
  /** ほかのモード（建物を選んで隠す・測定点を置く）の最中か。最中は 3D の想定の家を選ばない・動かさない */
  blocked: () => boolean;
}

export interface PlannedEdit {
  /** サイドパネルの「想定の家（未建築の隣家）」の欄 */
  el: HTMLElement;
  /** ステージの帯（選ぶ・動かす／家を足す／建物を隠す・取り消し） */
  bar: HTMLElement;
  armed(): boolean;
  /** 置くモード・選択・ドラッグをやめる（ほかのモードに入るとき） */
  stop(): void;
  selectedId(): string | null;
  select(id: string | null): void;
  /** canvas の pointerdown（capture）。想定の家を掴んだ・置くモード中なら true（隣家のポップアップ・測定点の配置を出さない） */
  onPointerDown(e: PointerEvent): boolean;
  onPointerUp(e: PointerEvent): boolean;
  /** キー（Ctrl+Z などを含む）。扱ったら true */
  onKey(e: KeyboardEvent): boolean;
  /** 帯の表示を今のモードに合わせる（建物を隠すモードの出入り） */
  syncBar(): void;
  /** 周辺建物を作り直した後: 一覧・強調・つまみ・欄を今の状態に合わせる */
  refresh(): void;
  dispose(): void;
}

export function createPlannedEdit(opts: PlannedEditOptions): PlannedEdit {
  const { scene, stage } = opts;
  const canvas = scene.renderer.domElement;
  /** 押した所（離したときに動いていなければクリック） */
  let down: { x: number; y: number; id: number; touch: boolean; house: string | null } | null = null;
  // 選択の強調（選んでいる間だけ scene.groups.select に入れる。ほかのモードの「select が空」の前提を崩さない）
  const hl = new THREE.Group();
  hl.name = 'planned-highlight';
  const edgeMat = new THREE.LineBasicMaterial({ color: SEL_COLOR, toneMapped: false, depthTest: false, transparent: true, opacity: 0.95 });
  let preview: MeshPreview | null = null;
  /** つまみ・置く前の見本を出す高さ */
  let gy = 0;

  const nameOf = (n: PlannedNeighbor) => n.planned.label ?? PLANNED_DEFAULT_LABEL;
  const find = (id: string) => plannedHouses().find((n) => n.id === id) ?? null;
  const whereOf = (n: PlannedNeighbor) => neighborWhere(n, buildingFootprintEN(), worldToEN(opts.center())).text;

  /** 想定の家のメッシュ（表示だけ隠した建物の影だけのメッシュは除く） */
  const meshesOf = (id: string): THREE.Mesh[] => {
    const out: THREE.Mesh[] = [];
    scene.groups.neighbors.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.userData?.planned && !m.userData.shadowOnly && m.userData.neighborId === id) out.push(m);
    });
    return out;
  };
  const paintSel = () => {
    clearGroup(hl);
    const sel = placer.selected;
    const ms = sel ? meshesOf(sel) : [];
    for (const m of ms) {
      m.updateMatrixWorld(true);
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 20), edgeMat);
      l.applyMatrix4(m.matrixWorld);
      l.renderOrder = 6;
      l.raycast = () => {};
      l.userData = { plannedHighlight: true, neighborId: sel, noShadow: true, overlay: true, sharedMaterial: true };
      hl.add(l);
    }
    if (ms.length) {
      const bb = new THREE.Box3();
      for (const m of ms) bb.expandByObject(m);
      gy = bb.min.y;
    }
    if (hl.children.length) {
      if (hl.parent !== scene.groups.select) scene.groups.select.add(hl);
    } else hl.parent?.remove(hl);
    scene.invalidate();
  };

  const view = view3d({
    host: stage,
    canvas,
    camera: () => scene.camera,
    groundY: () => gy,
    toWorld: (e, n, y) => new THREE.Vector3(e, y, -n),
    fromWorld: worldToEN,
  });
  const baseCursor = () => (placer.armed ? 'crosshair' : scene.navMode === 'pan' ? 'grab' : '');
  let was: string | null = null;
  const placer: HousePlacer = new HousePlacer({
    view,
    store: plannedStore,
    history: placeHistory,
    targets: studySnapTargets,
    preview: (id, before, box) => {
      if (box) (preview ??= new MeshPreview(before, [...meshesOf(id), ...hl.children], (e, n) => ({ x: e, z: -n }))).apply(box);
      else {
        preview?.restore();
        preview = null;
      }
      scene.invalidate();
    },
    busy: (on) => {
      if (on) scene.controls.enabled = false;
    },
    where: (id) => {
      const n = find(id);
      return n ? whereOf(n) : '';
    },
    warn: (p) => overlapWarning(p, buildingExclusionEN(), sitePolygonEN()),
    bottomBar: opts.bottomBar,
    onState: () => {
      if (placer.selected !== was) {
        was = placer.selected;
        if (was) opts.onSelect();
        paintSel();
        renderList();
      }
      syncBar();
    },
  });
  /** 掴み終わったら視点の操作を戻す（つまみは DOM なので視点は動かない。家をつかんだときだけ止める） */
  const freeControls = () => {
    if (!placer.overlay.holding) scene.controls.enabled = true;
  };

  // ---- 帯 ----
  const quit = h('button', { type: 'button', class: 'pbar-quit', onclick: () => placer.arm(null) }, 'やめる');
  const shapeSel = shapeSelect(() => {
    if (placer.armed) placer.arm(studyShape());
  });
  const addExtra = h('span', { style: 'display:inline-flex;gap:10px;align-items:center;flex-wrap:wrap' }, shapeSel, quit);
  const bar = new PlaceBar({
    modes: [
      { id: 'select', label: '選ぶ・動かす', title: '想定の家をクリックで選んで、つまみで動かします' },
      { id: 'add', label: '＋ 家を足す', title: '想定の家（未建築の隣家）を地面に置きます' },
      { id: 'hide', label: '建物を隠す', title: '取り壊す家・データの誤りを選んで隠します' },
    ],
    onMode: (m) => {
      if (m === 'hide') opts.hide.set(true);
      else {
        if (opts.hide.active()) opts.hide.set(false);
        setArm(m === 'add');
      }
      syncBar();
    },
    undo: () => void placer.undo(),
    redo: () => void placer.redo(),
    canUndo: () => (placeHistory.undoLabel ? { label: placeHistory.undoLabel } : null),
    canRedo: () => (placeHistory.redoLabel ? { label: placeHistory.redoLabel } : null),
  });
  const syncBar = () => {
    const armed = !!placer.armed;
    if (opts.hide.active()) bar.set('hide', null);
    else if (armed) bar.set('add', '置く所を押してください', addExtra);
    else bar.set('select', placer.selected ? SAY_SELECTED : null);
    bar.refresh();
    armBtn.classList.toggle('dark', armed);
    armBtn.textContent = armed ? '足すのをやめる（Esc）' : PLANNED_ARM_LABEL;
    if (!placer.overlay.holding) canvas.style.cursor = baseCursor();
  };
  const setArm = (on: boolean) => {
    if (!on) {
      if (placer.armed) placer.arm(null);
      return;
    }
    opts.onArm();
    // 含めない設定のままだと置いても見えないので、含める
    if (!study.plannedEnabled) {
      setPlannedEnabled(true);
      toast('「想定の建物を含める」を入れました（置いた家を影・解析に含めます）', 'info');
    }
    placer.arm(studyShape());
  };

  // ---- 3D の当たり ----
  const pickHouse = (e: { clientX: number; clientY: number }): { id: string; y: number } | null => {
    const hit = scene.pick(scene.ndcFromEvent(e), [scene.groups.neighbors, scene.groups.building, scene.groups.terrain]);
    const ud = hit?.object.userData;
    if (!hit || !ud?.planned || ud.shadowOnly || typeof ud.neighborId !== 'string') return null;
    return { id: ud.neighborId, y: hit.point.y };
  };
  /** 置ける所（既存の建物の屋根ならその真下の地面。計画の建物の上は置けない） */
  const placePoint = (e: { clientX: number; clientY: number }): EN | null => {
    const ndc = scene.ndcFromEvent(e);
    const hit = scene.pick(ndc, [scene.groups.neighbors, scene.groups.building, scene.groups.terrain]);
    if (!hit) return null;
    for (let p: THREE.Object3D | null = hit.object; p; p = p.parent) if (p === scene.groups.building) return null;
    if (!hit.object.userData?.neighborId) gy = hit.point.y;
    return worldToEN(hit.point);
  };
  // 置くモード: 置く前の見本をカーソルに付ける。それ以外: 選んだ家の上は「動かせる」、ほかの家の上は「選べる」カーソル
  let hoverAt = 0;
  const onHover = (e: PointerEvent) => {
    if (e.buttons || e.pointerType === 'touch' || opts.blocked() || placer.overlay.holding) return;
    const now = performance.now();
    if (now - hoverAt < 40) return;
    hoverAt = now;
    if (placer.armed) {
      placer.ghostAt(placePoint(e));
      return;
    }
    const id = pickHouse(e)?.id ?? (placer.overlay.over(e) ? placer.selected : null);
    const want = id ? (id === placer.selected ? 'move' : 'pointer') : baseCursor();
    if (canvas.style.cursor !== want) canvas.style.cursor = want;
  };
  const onLeave = () => placer.armed && placer.ghostAt(null);
  canvas.addEventListener('pointermove', onHover);
  canvas.addEventListener('pointerleave', onLeave);
  // 視点が動いたら、つまみ・欄の位置を合わせる（同じなら何もしない）
  const follow = () => {
    placer.overlay.update();
    return false;
  };
  scene.frameHooks.add(follow);

  const onPointerDown = (e: PointerEvent): boolean => {
    if (opts.blocked()) return false;
    if (down && e.pointerId !== down.id) {
      // 2 本目の指: 押した所の操作はやめて、視点の操作に任せる
      down = null;
      return false;
    }
    if (e.button !== 0) return false;
    const hit = pickHouse(e);
    const y = hit ? (hit.id === placer.selected ? hit.y : null) : placer.overlay.over(e) ? gy : null;
    if (y !== null && !placer.armed && placer.selected) {
      // 選んだ家: つかんで動かす。つかんだ高さの面で動かすので、つかんだ所がカーソルに付いてくる
      if (placer.overlay.startMove(e, (px, py) => view.at(px, py, y))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        scene.controls.enabled = false;
        const end = () => {
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
          setTimeout(freeControls, 0);
        };
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        return true;
      }
    }
    if (hit || placer.armed) {
      // クリックなら選ぶ・置く。ドラッグなら視点が動く（まだ選んでいない家は動かない）
      down = { x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType !== 'mouse', house: hit?.id ?? null };
      return true;
    }
    return false;
  };
  const onPointerUp = (e: PointerEvent): boolean => {
    if (!down || e.pointerId !== down.id) return false;
    const d = down;
    down = null;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > (d.touch ? DRAG_START_PX.touch : DRAG_START_PX.mouse)) return true;
    if (placer.armed) {
      const p = placePoint(e);
      if (p) placer.placeAt(p);
      else toast('ここには置けません。地面（航空写真）の上を押してください', 'info');
    } else placer.select(d.house);
    return true;
  };
  const onCancel = (e: PointerEvent) => {
    if (down?.id === e.pointerId) down = null;
  };
  canvas.addEventListener('pointercancel', onCancel);

  // ---- サイドパネル: 一覧・含める ----
  const armBtn = h('button', { class: 'btn sm planned-arm', onclick: () => setArm(!placer.armed) }, PLANNED_ARM_LABEL) as HTMLButtonElement;
  const listEl = h('div', { class: 'planned-list' });
  const includeCb = h('input', { type: 'checkbox', checked: study.plannedEnabled }) as HTMLInputElement;
  includeCb.addEventListener('change', () => {
    const on = includeCb.checked;
    // 含めないと 3D に描かないので、選択は外す（一覧の描き直しで checked が戻らないように値は先に読む）
    if (!on) placer.select(null);
    setPlannedEnabled(on);
    includeCb.checked = study.plannedEnabled;
  });
  const offNote = h('p', { class: 'hint planned-off' }, '今は想定の家を 3D に描かず、影・日照の解析・日影図にも入れていません（一覧には残ります。レポート・日影図の注記には「今は含めていません」と書きます）。');
  const renderList = () => {
    clear(listEl);
    includeCb.checked = study.plannedEnabled;
    offNote.style.display = study.plannedEnabled ? 'none' : '';
    const list = plannedHouses();
    listEl.appendChild(h('div', { class: 'field-label', style: 'margin-top:8px' }, `置いた想定の家: ${list.length} 棟`));
    for (const n of list) {
      const p = n.planned;
      listEl.appendChild(
        h(
          'div',
          { class: `nb-row planned-row${n.id === placer.selected ? ' sel' : ''}${study.plannedEnabled ? '' : ' off'}`, 'data-id': n.id },
          h('div', null, h('b', null, nameOf(n)), h('span', { class: 'src-tag planned' }, '想定'), n.hidden ? h('span', { class: 'meta' }, n.hideMode === 'view' ? '（表示だけ隠しています）' : '（計算から除外しています）') : null),
          h('div', { class: 'meta planned-meta' }, `${plannedSizeText(p)}・${plannedHeightText(p)}・${ROOF_LABEL[p.roof]}・${whereOf(n)}`),
          h(
            'div',
            { class: 'btn-row', style: 'margin:4px 0 0' },
            h('button', { class: 'btn sm', title: '3D で選んで、つまみと数字の欄を出します', onclick: () => placer.select(n.id) }, '選ぶ'),
            h('button', { class: 'btn sm ghost', onclick: () => placer.remove(n.id) }, '削除'),
          ),
        ),
      );
    }
    if (list.length >= 2)
      listEl.appendChild(
        h(
          'div',
          { class: 'btn-row', style: 'margin:4px 0 0' },
          h(
            'button',
            {
              class: 'btn sm ghost',
              onclick: () => {
                placer.select(null);
                const k = placer.edit('想定の家をすべて消す', clearPlannedHouses);
                if (k) toast(`想定の家 ${k} 棟をすべて消しました（取り消しで戻せます）`, 'ok');
              },
            },
            '想定の家をすべて消す',
          ),
        ),
      );
  };

  const el = h(
    'div',
    { class: 'planned-section' },
    h('div', { class: 'field-label', style: 'margin-top:12px' }, PLANNED_SECTION_TITLE),
    h('p', { class: 'hint' }, '隣の家がまだ建っていないときに、建った想定の家を置きます。影・日照時間マップ・日影図に入り、レポートの注記に「想定で置いた建物 N 棟（未建築・仮の形状）」と書きます。'),
    h('div', { class: 'btn-row' }, armBtn),
    listEl,
    h('label', { class: 'check' }, includeCb, PLANNED_INCLUDE_LABEL),
    offNote,
  );

  const refresh = () => {
    // 作り直された（掴んでいたメッシュは捨てられた）ので、動かしかけの絵は使わない
    preview = null;
    if (placer.selected && (!study.plannedEnabled || !meshesOf(placer.selected).length)) placer.select(null);
    paintSel();
    placer.refresh();
    renderList();
    syncBar();
  };
  const offHistory = placeHistory.onChange(() => bar.refresh());

  renderList();
  syncBar();
  return {
    el,
    bar: bar.el,
    armed: () => !!placer.armed,
    stop() {
      down = null;
      placer.overlay.cancel();
      if (placer.armed) placer.arm(null);
      placer.select(null);
      freeControls();
    },
    selectedId: () => placer.selected,
    select: (id) => placer.select(id),
    onPointerDown,
    onPointerUp,
    onKey: (e) => {
      const r = placer.key(e);
      freeControls();
      return r;
    },
    syncBar,
    refresh,
    dispose() {
      offHistory();
      scene.frameHooks.delete(follow);
      placer.dispose();
      freeControls();
      clearGroup(hl);
      hl.parent?.remove(hl);
      canvas.removeEventListener('pointermove', onHover);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointercancel', onCancel);
      edgeMat.dispose();
      canvas.style.cursor = '';
      scene.invalidate();
    },
  };
}
