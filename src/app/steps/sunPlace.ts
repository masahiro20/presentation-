/**
 * 本体の日照: 想定の家と計画の建物を、3D の上で選ぶ・動かす・回す・足す・取り消す。
 *
 * つまみ・数字の欄・帯は日照だけの画面と同じ部品（src/app/place）。ここは本体の 3D との橋渡しだけを持つ。
 * この 3D では計画の建物は図面のまま止まっていて、写真・方位のほうが動く。動かしている間は周辺と視点を一緒に動かして、
 * 画面では写真が止まって建物が動くように見せ、離したときに建設地のずらし量・真北の角度に確定する。
 */
import * as THREE from 'three';
import { h, toast } from '../dom';
import { PlaceBar, runHistory, typingIn, undoKey } from '../place/bar';
import { HousePlacer, SAY_SELECTED, type HouseStore, type PlaceShape } from '../place/housePlacer';
import { PlaceOverlay } from '../place/overlay';
import { PlanStrip } from '../place/planStrip';
import { MeshPreview, view3d } from '../place/view3d';
import { EditHistory } from '../../sun/editHistory';
import { DRAG_START_PX, alignedLabel, snapTargets, type PlaceBox, type SnapTarget } from '../../sun/placeMath';
import type { EN } from '../../sun/align';
import type { PlannedHouse } from '../../sun/plannedHouse';
import type { PlannedSnapshot, SunContext } from '../../sun/context';
import type { PlanSide } from '../../core/types';
import type { Viewer } from '../../scene/viewer';

export type LotStore = Map<string, { side: PlanSide; lot: EN[] }>;

export interface SunPlaceOptions {
  v: Viewer;
  sc: SunContext;
  stage: HTMLElement;
  bottomBar: HTMLElement;
  /** 左上の部品（視点・室内の日なた）。帯はいつもこの下に置く */
  topTools: HTMLElement[];
  /** 敷地の隣に並べた区画（家のキー → 区画） */
  lots: LotStore;
  /** 区画の破線（動かしている間、写真と一緒に見せる） */
  lotsGroup: THREE.Object3D;
  /** 真北の角度・建設地のずらし量（帯の数字） */
  plan: () => { northDeg: number; e: number; n: number };
  /** 建物を実際の敷地で東へ de・北へ dn 動かす */
  movePlan: (de: number, dn: number) => void;
  /** 建物を上から見て時計回りに deg 回す */
  turnPlan: (deg: number) => void;
  /** 計画の建物の幅の軸の方位 */
  planRotDeg: () => number;
  shape: () => PlaceShape;
  shapeSelect: HTMLElement;
  where: (key: string) => string;
  /** 想定の家が変わった（古い解析を捨てる） */
  afterEdit: () => void;
  /** 選んだ・モードが変わった（一覧・強調を合わせる） */
  onState: () => void;
  /** 足す・計画の建物のモードに入る直前（ほかの待ち受けをやめる・写真を出す） */
  onEnter: (mode: 'add' | 'plan') => void;
  hide: { active: () => boolean; set: (on: boolean) => void };
  /** ほかの待ち受け（敷地をクリック・2 点合わせ・囲んで消す・建物を隠す）の最中か */
  blocked: () => boolean;
}

/** 建物を置ける、建物の中心からの距離 (m) */
const MAX_DIST = 400;
const SAY_PLAN = '建物をつかんで動かす・丸で回す（写真に合わせます）';

export class SunPlace {
  readonly history = new EditHistory();
  readonly placer: HousePlacer;
  readonly bar: PlaceBar;
  private readonly planOverlay: PlaceOverlay;
  private readonly strip: PlanStrip;
  private readonly quit: HTMLElement;
  private planOn = false;
  private preview: MeshPreview | null = null;
  private down: { x: number; y: number; id: number; touch: boolean; key: string | null } | null = null;
  private gy = 0;
  private hoverAt = 0;
  private was = '';
  /** 計画の建物を動かし始めたときの視点（指の位置は、いつもこの視点で地面に直す） */
  private start: { cam: THREE.PerspectiveCamera; pos: THREE.Vector3; target: THREE.Vector3; box: PlaceBox; moving: { o: THREE.Object3D; p: THREE.Vector3; q: THREE.Quaternion }[] } | null = null;
  private readonly off: (() => void)[] = [];
  private readonly view: ReturnType<typeof view3d>;
  private readonly planView: ReturnType<typeof view3d>;

  constructor(private readonly o: SunPlaceOptions) {
    const { v, sc, stage } = o;
    const canvas = v.renderer.domElement;
    const base = { host: stage, canvas, toWorld: (e: number, n: number, y: number) => sc.toWorld(e, n, y), fromWorld: (p: THREE.Vector3) => sc.fromWorld(p) };
    this.view = view3d({ ...base, camera: () => v.camera, groundY: () => this.gy });
    this.planView = view3d({ ...base, camera: () => this.start?.cam ?? v.camera, groundY: () => 0 });
    this.placer = new HousePlacer({
      view: this.view,
      store: this.store,
      history: this.history,
      targets: (near) => this.targets(near, true),
      preview: (key, before, box) => {
        if (box) (this.preview ??= new MeshPreview(before, this.meshesOf(key), (e, n) => sc.toWorld(e, n))).apply(box);
        else {
          this.preview?.restore();
          this.preview = null;
        }
        v.invalidate();
      },
      busy: (on) => {
        if (on) v.controls.enabled = false;
        else setTimeout(this.free, 0);
      },
      where: o.where,
      bottomBar: o.bottomBar,
      right: 64,
      onState: () => this.sync(),
    });
    this.planOverlay = new PlaceOverlay({
      view: this.planView,
      onDragging: (k) => {
        // 動かしている間の数字は建物の上に出る。帯の数字（動かす前の値）は薄くして読み間違えないように
        this.strip.el.classList.toggle('dim', !!k);
        if (k) v.controls.enabled = false;
        else setTimeout(this.free, 0);
      },
    });
    this.strip = new PlanStrip({
      get: () => {
        const p = o.plan();
        return { deg: -p.northDeg, e: p.e, n: p.n, aligned: alignedLabel(o.planRotDeg(), this.targets({ e: 0, n: 0 }, false)) };
      },
      rotate: (d) => this.turn(d),
      setDeg: (d) => this.turn(d + o.plan().northDeg),
      setPos: (e, n) => this.move(e - o.plan().e, n - o.plan().n),
    });
    this.quit = h('span', { style: 'display:inline-flex;gap:10px;align-items:center;flex-wrap:wrap' }, o.shapeSelect, h('button', { type: 'button', class: 'pbar-quit', onclick: () => this.placer.arm(null) }, 'やめる'));
    this.bar = new PlaceBar({
      modes: [
        { id: 'select', label: '選ぶ・動かす', title: '想定の家をクリックで選んで、つまみで動かします' },
        { id: 'add', label: '＋ 家を足す', title: '想定の家（未建築の隣家）を置きます' },
        { id: 'plan', label: '計画の建物', title: '計画の建物の位置・向きを写真に合わせます' },
        { id: 'hide', label: '建物を隠す', title: '取り壊す家・データの誤りを選んで隠します' },
      ],
      onMode: (m) => {
        if (o.hide.active()) o.hide.set(false);
        if (m === 'hide') o.hide.set(true);
        else if (m === 'add') this.arm(true);
        else {
          this.arm(false);
          this.setPlan(m === 'plan');
        }
        this.sync();
      },
      undo: () => this.step('undo'),
      redo: () => this.step('redo'),
      canUndo: () => (this.history.undoLabel ? { label: this.history.undoLabel } : null),
      canRedo: () => (this.history.redoLabel ? { label: this.history.redoLabel } : null),
    });
    this.bar.el.classList.add('sunpl-bar');
    stage.append(this.placer.overlay.el, this.planOverlay.el, this.bar.el);
    this.off.push(this.history.onChange(() => this.bar.refresh()));
    const under = () => {
      const y0 = stage.getBoundingClientRect().top;
      const y = Math.max(14, ...o.topTools.filter((t) => t.offsetHeight).map((t) => t.getBoundingClientRect().bottom - y0 + 8));
      this.bar.el.style.top = `${Math.round(y)}px`;
    };
    const ro = new ResizeObserver(under);
    for (const t of [stage, ...o.topTools]) ro.observe(t);
    this.off.push(() => ro.disconnect());
    under();
    const follow = () => {
      this.placer.overlay.update();
      this.planOverlay.update();
      return false;
    };
    v.frameHooks.add(follow);
    this.off.push(() => v.frameHooks.delete(follow));
    const listen = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void) => {
      canvas.addEventListener(t, f);
      this.off.push(() => canvas.removeEventListener(t, f));
    };
    listen('pointermove', (e) => this.hover(e));
    listen('pointerleave', () => this.placer.armed && this.placer.ghostAt(null));
    listen('pointercancel', (e) => {
      if (this.down?.id === e.pointerId) this.down = null;
    });
    // 3D の歩く操作（矢印キー）・3D の道具の取り消し（Ctrl+Z）より先に受ける
    const key = (e: KeyboardEvent) => {
      if (!this.key(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', key, true);
    this.off.push(() => window.removeEventListener('keydown', key, true));
    this.sync();
  }

  /** 想定の家の値の置き場（SunContext）。控えには区画も含む */
  private readonly store: HouseStore = {
    list: () => this.o.sc.plannedList().map((b) => ({ id: this.o.sc.keyOf(b), house: b.planned })),
    add: (p) => {
      const k = this.o.sc.addPlanned(p);
      this.o.afterEdit();
      return k;
    },
    update: (k, patch) => {
      const ok = this.o.sc.updatePlanned(k, patch);
      if (ok) this.o.afterEdit();
      return ok;
    },
    remove: (k) => {
      if (!this.o.sc.removePlanned(k)) return false;
      this.o.lots.delete(k);
      this.o.afterEdit();
      return true;
    },
    snapshot: () => ({ houses: this.o.sc.plannedSnapshot(), lots: structuredClone([...this.o.lots]) }),
    restore: (s) => {
      const { houses, lots } = s as { houses: PlannedSnapshot[]; lots: [string, { side: PlanSide; lot: EN[] }][] };
      this.o.lots.clear();
      for (const [k, l] of structuredClone(lots)) this.o.lots.set(k, l);
      this.o.sc.restorePlanned(houses);
      this.o.afterEdit();
    },
  };

  get selected(): string | null {
    return this.placer.selected;
  }
  get planActive(): boolean {
    return this.planOn;
  }

  private readonly free = () => {
    if (!this.placer.overlay.holding && !this.planOverlay.holding) this.o.v.controls.enabled = true;
  };

  /** 吸い付く相手。計画の建物を回すときは、自分は相手にしない */
  private targets(near: EN, building: boolean): SnapTarget[] {
    return snapTargets({ roads: this.o.sc.roadLines(), near, building: building ? this.o.planRotDeg() : null });
  }
  private meshesOf(key: string): THREE.Object3D[] {
    const sc = this.o.sc;
    return [...sc.neighborGroup.children, ...sc.ghostGroup.children].filter((m) => m.userData.neighborKey === key || m.userData.skirtOf === key);
  }

  // ---- モード ----
  /** 家を足すモード */
  arm(on: boolean): void {
    if (!on) {
      if (this.placer.armed) this.placer.arm(null);
      return;
    }
    this.setPlan(false);
    this.o.onEnter('add');
    this.placer.arm(this.o.shape());
  }
  setPlan(on: boolean): void {
    if (on === this.planOn) return;
    if (on) {
      this.placer.arm(null);
      this.placer.select(null);
      this.o.onEnter('plan');
    }
    this.planOn = on;
    this.showPlan();
    this.sync();
  }
  select(key: string | null): void {
    if (key) this.setPlan(false);
    this.placer.select(key);
  }
  /** 動かしかけ・選択・モードをすべてやめる */
  stop(): void {
    this.down = null;
    this.planOverlay.cancel();
    this.setPlan(false);
    this.arm(false);
    this.placer.select(null);
    this.free();
  }

  // ---- 計画の建物 ----
  private planBox(): PlaceBox {
    const s = this.o.v.state!.meta.bbox.getSize(new THREE.Vector3());
    // 建物は座標の原点。幅の軸 = 図面の横
    return { ce: 0, cn: 0, rotDeg: this.o.planRotDeg(), width: s.x, depth: s.z };
  }
  private showPlan(): void {
    if (!this.planOn) {
      this.planOverlay.show(null);
      return;
    }
    this.planOverlay.show({
      box: this.planBox(),
      resizable: false,
      targets: () => this.targets({ e: 0, n: 0 }, false),
      shownDeg: (r) => r - 90,
      onPreview: (b) => this.previewPlan(b),
      onCancel: () => this.endPreview(false),
      onCommit: (b, from, kind) => {
        this.endPreview(true);
        if (kind === 'rotate') this.turn(b.rotDeg - from.rotDeg);
        else this.move(b.ce - from.ce, b.cn - from.cn);
      },
    });
  }
  private grabPlan(): void {
    if (this.start) return;
    const { v } = this.o;
    v.camera.updateMatrixWorld(true);
    this.start = { cam: v.camera.clone(), pos: v.camera.position.clone(), target: v.controls.target.clone(), box: this.planBox(), moving: this.surroundings().map((o) => ({ o, p: o.position.clone(), q: o.quaternion.clone() })) };
  }
  /** 建物が b へ動いたように見せる: 周辺と視点を、逆の動きで一緒に動かす */
  private previewPlan(b: PlaceBox): void {
    this.grabPlan();
    const { v, sc } = this.o;
    const st = this.start!;
    const c = sc.toWorld(0, 0);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ((b.rotDeg - st.box.rotDeg) * Math.PI) / 180);
    const p1 = sc.toWorld(b.ce, b.cn);
    const map = (p: THREE.Vector3) => p.sub(p1).applyQuaternion(q).add(c);
    for (const s of st.moving) {
      s.o.quaternion.copy(q).multiply(s.q);
      s.o.position.copy(map(s.p.clone()));
    }
    v.camera.position.copy(map(st.pos.clone()));
    v.controls.target.copy(map(st.target.clone()));
    v.camera.lookAt(v.controls.target);
    v.invalidate();
  }
  private surroundings(): THREE.Object3D[] {
    const { v, sc, lotsGroup } = this.o;
    const earth = v.userData.googleEarth as { active?: boolean; group?: THREE.Object3D } | undefined;
    return [sc.group, lotsGroup, ...(sc.terrainGroup.parent === sc.group ? [] : [sc.terrainGroup]), ...(earth?.active && earth.group ? [earth.group] : [])];
  }
  /** 周辺を元に戻す。keep なら視点は動かした所に残す（写真が画面で止まって見えたまま確定する） */
  private endPreview(keep: boolean): void {
    const st = this.start;
    if (!st) return;
    const { v } = this.o;
    for (const s of st.moving) {
      s.o.quaternion.copy(s.q);
      s.o.position.copy(s.p);
    }
    if (!keep) {
      v.camera.position.copy(st.pos);
      v.controls.target.copy(st.target);
      v.camera.lookAt(st.target);
    }
    this.start = null;
    v.invalidate();
  }
  move(de: number, dn: number): void {
    if (Math.hypot(de, dn) < 0.005) return;
    const at = () => ({ e: this.o.plan().e, n: this.o.plan().n });
    this.planDo('計画の建物を動かす', 'plan-move', at, (p) => this.o.movePlan(p.e - at().e, p.n - at().n), { e: at().e + de, n: at().n + dn });
  }
  private turn(deg: number): void {
    const d = ((((deg + 180) % 360) + 360) % 360) - 180;
    if (Math.abs(d) < 0.01) return;
    const at = () => this.o.plan().northDeg;
    this.planDo('計画の建物を回す', 'plan-turn', at, (north) => this.o.turnPlan(at() - north), at() - d);
  }
  /** 行き先の値で記録する（続けて押した分を 1 回で戻せる） */
  private planDo<T>(label: string, merge: string, at: () => T, go: (to: T) => void, to: T): void {
    const before = at();
    go(to);
    const after = at();
    this.history.push({ label, merge, undo: () => go(before), redo: () => go(after) });
    this.refresh();
  }

  // ---- 取り消し・キー ----
  private step(dir: 'undo' | 'redo'): void {
    this.planOverlay.cancel();
    this.placer.overlay.cancel();
    runHistory(this.history, dir);
    this.free();
    this.refresh();
  }
  private key(e: KeyboardEvent): boolean {
    if (typingIn(e.target)) return false;
    const u = undoKey(e);
    if (u) {
      // こちらに記録が無ければ、3D の道具の取り消しに任せる
      if (!(u === 'undo' ? this.history.canUndo : this.history.canRedo)) return false;
      this.step(u);
      return true;
    }
    if (this.o.blocked()) return false;
    if (this.planOn) return this.planKey(e);
    const r = this.placer.key(e, { history: false });
    if (r) this.free();
    return r;
  }
  private planKey(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (!this.planOverlay.cancel()) this.setPlan(false);
      this.free();
      return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const s = e.shiftKey ? 1 : 0.1;
    const arrow: Record<string, [number, number]> = { ArrowUp: [0, s], ArrowDown: [0, -s], ArrowLeft: [-s, 0], ArrowRight: [s, 0] };
    const a = arrow[e.key];
    const r = e.key === 'r' || e.key === 'R';
    if (!a && !r) return false;
    if (this.planOverlay.holding) return true;
    if (a) this.move(a[0], a[1]);
    else this.turn(e.shiftKey ? -90 : 90);
    return true;
  }

  // ---- 3D の当たり ----
  private ndc(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.o.v.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }
  private planParts(): THREE.Object3D[] {
    const g = this.o.v.groups;
    return [g.building, g.roof, g.external];
  }
  private hit(e: { clientX: number; clientY: number }, objs: THREE.Object3D[]): THREE.Vector3 | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(this.ndc(e), this.o.v.camera);
    const shown = (x: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = x; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    return rc.intersectObjects(objs, true).find((x) => (x.object as THREE.Mesh).isMesh && !x.object.userData.shadowOnly && shown(x.object))?.point ?? null;
  }
  private pickHouse(e: { clientX: number; clientY: number }): string | null {
    const p = this.o.sc.pickNeighbor(this.ndc(e), this.planParts());
    return p && !p.hidden && this.o.sc.findByKey(p.key)?.planned ? p.key : null;
  }
  /** 置ける所（航空写真・地形。無ければ地面）。計画の建物の上・遠すぎる所は null */
  private placePoint(e: { clientX: number; clientY: number }): EN | null {
    if (this.hit(e, this.planParts())) return null;
    const p = this.o.sc.pickAerial(this.ndc(e));
    this.gy = p ? p.y : 0;
    const en = p ? this.o.sc.fromWorld(p) : this.view.unproject(e.clientX, e.clientY);
    return en && Math.hypot(en.e, en.n) <= MAX_DIST ? en : null;
  }

  private hover(e: PointerEvent): void {
    if (e.buttons || e.pointerType === 'touch' || this.o.blocked() || this.placer.overlay.holding || this.planOverlay.holding) return;
    const now = performance.now();
    if (now - this.hoverAt < 50) return;
    this.hoverAt = now;
    if (this.placer.armed) {
      this.placer.ghostAt(this.placePoint(e));
      return;
    }
    let want = '';
    if (this.planOn) want = this.hit(e, this.planParts()) || this.planOverlay.over(e) ? 'move' : '';
    else {
      const k = this.pickHouse(e) ?? (this.placer.overlay.over(e) ? this.placer.selected : null);
      if (k) want = k === this.placer.selected ? 'move' : 'pointer';
    }
    const cur = this.o.v.renderer.domElement.style;
    if (cur.cursor !== want) cur.cursor = want;
  }

  /** canvas の pointerdown（capture）。つかんだ・置くモード・計画の建物のモードなら true */
  onPointerDown(e: PointerEvent): boolean {
    if (this.o.blocked()) return false;
    if (this.down && e.pointerId !== this.down.id) {
      this.down = null;
      return false;
    }
    if (e.button !== 0) return false;
    const grab = (ov: PlaceOverlay, view: ReturnType<typeof view3d>, y: number): boolean => {
      if (!ov.startMove(e, (cx, cy) => view.at(cx, cy, y))) return false;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.o.v.controls.enabled = false;
      const end = () => {
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        setTimeout(() => {
          if (!ov.holding) this.endPreview(false);
          this.free();
        }, 0);
      };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      return true;
    };
    if (this.planOn) {
      const p = this.hit(e, this.planParts());
      if (p || this.planOverlay.over(e)) {
        this.grabPlan();
        grab(this.planOverlay, this.planView, p?.y ?? 0);
      }
      return true;
    }
    const key = this.pickHouse(e) ?? (this.placer.overlay.over(e) ? this.placer.selected : null);
    if (key && !this.placer.armed && key === this.placer.selected) {
      const y = this.hit(e, this.meshesOf(key))?.y ?? this.gy;
      if (grab(this.placer.overlay, this.view, y)) return true;
    }
    if (!key && !this.placer.armed) return false;
    this.down = { x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType !== 'mouse', key };
    return true;
  }
  /** 扱ったら true（ほかの建物の案内を出さない） */
  onPointerUp(e: PointerEvent): boolean {
    if (this.planOn) return true;
    const d = this.down;
    if (!d || d.id !== e.pointerId) return false;
    this.down = null;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > (d.touch ? DRAG_START_PX.touch : DRAG_START_PX.mouse)) return true;
    if (!this.placer.armed) this.select(d.key);
    else {
      const p = this.placePoint(e);
      if (p) this.placer.placeAt(p);
      else toast('ここには置けません。建物のまわりの地面を押してください', 'info');
    }
    return true;
  }

  // ---- 表示 ----
  private sync(): void {
    // 組み立ての途中（HousePlacer の初めの知らせ）では何もしない
    if (!this.bar) return;
    const { o } = this;
    if (o.hide.active()) this.bar.set('hide', null);
    else if (this.placer.armed) this.bar.set('add', '置く所を押してください', this.quit);
    else if (this.planOn) this.bar.set('plan', SAY_PLAN, this.strip.el);
    else this.bar.set('select', this.placer.selected ? SAY_SELECTED : null);
    this.bar.refresh();
    const cv = o.v.renderer.domElement;
    if (this.placer.armed) cv.style.cursor = 'crosshair';
    else if (cv.style.cursor === 'crosshair' && !o.blocked()) cv.style.cursor = '';
    const now = `${this.placer.selected ?? ''}|${!!this.placer.armed}|${this.planOn}|${o.hide.active()}`;
    if (now === this.was) return;
    this.was = now;
    const b = this.placer.selected ? o.sc.findByKey(this.placer.selected) : null;
    if (b) this.gy = o.sc.groundLevelOf(b);
    o.onState();
  }
  syncBar(): void {
    this.sync();
  }
  /** 周辺建物・計画の建物を作り直した後 */
  refresh(): void {
    // 作り直された（動かしていたメッシュは捨てられた）ので、動かしかけの絵は使わない
    this.preview = null;
    if (this.placer.selected && !this.o.sc.plannedEnabled) this.placer.select(null);
    this.placer.refresh();
    if (this.planOn && !this.planOverlay.holding) this.planOverlay.setBox(this.planBox());
    this.strip.sync();
  }
  /** 選んだ家（検証用） */
  house(): PlannedHouse | null {
    return this.placer.house();
  }

  dispose(): void {
    this.planOverlay.cancel();
    this.endPreview(false);
    for (const f of this.off.splice(0)) f();
    this.placer.dispose();
    this.planOverlay.dispose();
    this.bar.el.remove();
    this.o.v.controls.enabled = true;
    this.o.v.renderer.domElement.style.cursor = '';
  }
}
