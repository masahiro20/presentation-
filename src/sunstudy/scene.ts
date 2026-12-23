/**
 * 日照シミュレーション用の 3D シーン（地形・周辺建物・読み込んだ建物・太陽・影）
 *
 * ワールド座標: X=東, Z=南(-Z=北), Y=上 [m]。原点 = ピン位置、Y=0 = ピン位置の地盤高。
 * 既存 src/scene/viewer.ts の描画基盤（renderer / controls / 太陽光と影 / 空の環境光 / 後処理 / 撮影 / 視点移動）を
 * 建物固有の部分を持たない形で実装する。グループが空（モデル・地形がまだ無い）でも単体で動く。
 *
 * 影について:
 *  - 影を落とすのは castShadow=true の Mesh だけ（three の既定は false）。sunpath / overlay / markers に入れるものは
 *    castShadow を立てないこと（Group の castShadow は効かないので、作る側が各 Mesh で保証する）。
 *  - 影の範囲は fitShadow(center, radius) で指定した中心 ± radius。建物を動かしたら呼び直す。
 *  - 影のカメラの near/far・位置は太陽方向で決まるので setSunDirection のたびに再計算する（遠くの高い建物も落とす）。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { makeSkyTexture } from '../scene/sky';
import { ORBIT_RULES, OrbitGuide, centerOn, fitView, scopeFor, type OrbitScope } from '../scene/orbitRules';
import { PivotMark } from '../scene/pivotMark';
import { skyIrradiance, splitAmbient, townLight, type RGB } from '../town/light';
import { fitShadowBox, type ShadowRegion } from './shadowFit';

export interface CameraView {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

/** 地形の取得半径 (m)。environment.ts の TERRAIN_RADIUS と同じ値（影のカメラの奥行きに使う） */
const TERRAIN_RADIUS_M = 180;
/** カメラを地面からこれ以上は離す (m) */
const CAMERA_GROUND_CLEARANCE = 1.2;

type RaycasterBVH = THREE.Raycaster & { firstHitOnly?: boolean };

export class StudyScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  /** shiftY は動画書き出し（recorder）との互換のため。常に 0 */
  readonly camera: THREE.PerspectiveCamera & { shiftY?: number };
  readonly controls: OrbitControls;
  readonly composer: EffectComposer;
  readonly sun = new THREE.DirectionalLight('#fff3e0', 3);
  readonly hemi = new THREE.HemisphereLight('#dbe8ff', '#6b6a5e', 0.35);
  readonly root = new THREE.Group();
  /**
   * 描画グループ:
   *  terrain   地形（航空写真を貼った面）。影を受ける・落とす
   *  neighbors 周辺建物（userData.neighborId を持つ Mesh）。表示だけ隠した建物は影だけのメッシュ（userData.shadowOnly。色も深度も書かず影だけ落とす）
   *  building  読み込んだ建物（PlacedModel.pivot）
   *  site      敷地の輪郭・ピン
   *  sunpath   太陽の通り道・方位リング・太陽マーカー（影を落とさない）
   *  overlay   解析結果（日照時間マップ・面の色分け）
   *  markers   測定点
   *  align     位置合わせ中の目印（①②の円盤と対応線。environment.ts は触らない。影を落とさない・解析から除く）
   *  select    周辺建物を選んで隠すときの表示（選択の強調・隠した建物の半透明表示）。影を落とさない・解析から除く・撮影には写さない
   */
  readonly groups = {
    terrain: new THREE.Group(),
    neighbors: new THREE.Group(),
    building: new THREE.Group(),
    /** 想定の街並み（見た目だけ。解析は読まない） */
    town: new THREE.Group(),
    site: new THREE.Group(),
    sunpath: new THREE.Group(),
    overlay: new THREE.Group(),
    markers: new THREE.Group(),
    align: new THREE.Group(),
    select: new THREE.Group(),
  };
  sunDir = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
  navMode: 'orbit' | 'pan' = 'orbit';
  userData: Record<string, unknown> = {};
  /** 描画後に呼ばれる（E2E・撮影用） */
  onAfterRender?: () => void;
  /** 毎コマ呼ぶ（実写 3D のタイル選び）。true を返したら描き直す */
  readonly frameHooks = new Set<() => boolean>();
  contextLost = false;

  /** 影の範囲（fitShadow で設定） */
  readonly shadowCenter = new THREE.Vector3(0, 0, 0);
  shadowRadius = 45;

  private _dirty = true;
  /** 場面（形・光・材料）が変わった: 影も描き直す。カメラだけの移動では影は描き直さない（重い） */
  private get dirty() {
    return this._dirty;
  }
  private set dirty(v: boolean) {
    this._dirty = v;
    if (v && this.renderer) this.renderer.shadowMap.needsUpdate = true;
  }
  /** 最後にカメラが動いた時刻（操作中は軽い描画にする） */
  private lastMove = 0;
  private hqPending = false;
  private renderMode: 'fast' | 'hq' = 'hq';
  private fastPR = 1;
  /** カメラが動いたので地面との干渉を見直す */
  private clampPending = true;
  private raf = 0;
  private paused = false;
  private skyTex: THREE.DataTexture | null = null;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private anim: { from: CameraView; to: CameraView; t0: number; dur: number } | null = null;
  private passes: { render: RenderPass; output: OutputPass; smaa: SMAAPass };
  private ro: ResizeObserver;
  private groundRay: RaycasterBVH = new THREE.Raycaster();
  private onWindowPointerUp: () => void;
  private onContextLost: () => void;
  private onContextRestored: () => void;

  constructor(readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // 影はカメラを動かしただけでは変わらないので、場面が変わったときだけ描き直す（dirty セッター）
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.9;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    // GPU がリセットされた後は、GPU 上にしか無い空の環境マップを作り直す
    this.onContextRestored = () => {
      this.contextLost = false;
      this.updateEnvironment();
      this.dirty = true;
    };
    this.onContextLost = () => {
      this.contextLost = true;
    };
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    const cam = new THREE.PerspectiveCamera(45, 1, 0.5, 4000) as THREE.PerspectiveCamera & { shiftY?: number };
    cam.shiftY = 0;
    this.camera = cam;
    // 初期視点: 南東上空から原点（ピン位置）を見る
    this.camera.position.set(32, 26, 46);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 2, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.rotateSpeed = 0.85;
    this.controls.panSpeed = 1.1;
    this.controls.zoomSpeed = 1.2;
    // どこを軸に回るか・上下の限界・家を画面に残す範囲は、本体の 3D と同じ決まり（scene/orbitRules.ts。操作している間だけ効く）
    this.guide = new OrbitGuide(this.camera, this.controls, {
      scope: () => this.orbitScope,
      // 決まりの側が足す余裕（0.25m）と合わせて、今までどおり地面から 1.2m より下へは行かせない
      groundY: (x, z) => this.groundYAt(x, z) + CAMERA_GROUND_CLEARANCE - ORBIT_RULES.groundClearance,
      busy: () => !!this.anim,
      // 影を上から見る画面: 地面すれすれまでは下げない（周辺の建物の壁で画面が埋まる）
      maxPolar: () => ORBIT_RULES.maxPolarSun,
    }).install();
    this.pivotMark = new PivotMark(container);
    // ホイールはカーソルの位置に向かってズーム（見たい所へ寄っていける）
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 1500;
    this.controls.addEventListener('change', () => this.camMoved());
    this.controls.addEventListener('start', () => {
      this.anim = null;
      this.orbitScope = this.measureScope();
      this.guide.gestureStart();
    });
    this.controls.addEventListener('end', () => this.guide.gestureEnd());
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => {
      if (this.navMode === 'pan') el.style.cursor = 'grabbing';
      // 回す軸は、押した所にある物（建物・周辺の建物・地面）。何も無い所を押したら建物のまん中
      const rotates = (this.navMode === 'orbit' && e.button === 0) || (this.navMode === 'pan' && e.button === 2);
      if (rotates && this.controls.enabled) this.beginOrbit(e);
    });
    // ダブルクリック: その点を画面のまん中（次に回すときの軸）にする
    el.addEventListener('dblclick', (e) => this.centerAt(e));
    this.onWindowPointerUp = () => {
      if (this.navMode === 'pan') el.style.cursor = 'grab';
    };
    window.addEventListener('pointerup', this.onWindowPointerUp);
    this.controls.update();

    this.scene.add(this.root);
    for (const g of Object.values(this.groups)) this.root.add(g);
    this.groups.terrain.name = 'terrain';
    this.groups.neighbors.name = 'neighbors';
    this.groups.building.name = 'building';
    this.groups.town.name = 'town';
    this.groups.site.name = 'site';
    this.groups.sunpath.name = 'sunpath';
    this.groups.overlay.name = 'overlay';
    this.groups.markers.name = 'markers';
    this.groups.align.name = 'align';
    this.groups.select.name = 'select';

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.radius = 2.5;
    this.sun.shadow.normalBias = 0.08;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.composer = new EffectComposer(this.renderer);
    this.passes = { render: new RenderPass(this.scene, this.camera), output: new OutputPass(), smaa: new SMAAPass() };
    this.composer.addPass(this.passes.render);
    this.composer.addPass(this.passes.output);
    this.composer.addPass(this.passes.smaa);

    // 太陽・影・空（env も作る）
    this.setSunDirection(this.sunDir, true);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.loop();
  }

  private camMoved() {
    this._dirty = true;
    this.lastMove = performance.now();
    this.clampPending = true;
  }

  /** 左ドラッグの操作: 回転（orbit）か、画面を掴んで移動（pan） */
  setNavMode(mode: 'orbit' | 'pan'): void {
    this.navMode = mode;
    const M = THREE.MOUSE;
    const T = THREE.TOUCH;
    if (mode === 'pan') {
      this.controls.mouseButtons = { LEFT: M.PAN, MIDDLE: M.DOLLY, RIGHT: M.ROTATE };
      this.controls.touches = { ONE: T.PAN, TWO: T.DOLLY_ROTATE };
    } else {
      this.controls.mouseButtons = { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN };
      this.controls.touches = { ONE: T.ROTATE, TWO: T.DOLLY_PAN };
    }
    this.renderer.domElement.style.cursor = mode === 'pan' ? 'grab' : '';
  }

  /** ボタンでのズーム（k < 1 で近づく） */
  zoomBy(k: number): void {
    this.anim = null;
    const t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    const d = off.length();
    // 近づきすぎたら注視点ごと前へ進む
    if (k < 1 && d * k < this.controls.minDistance * 1.2) {
      const step = off.clone().normalize().multiplyScalar(-Math.max(0.4, d * (1 - k)));
      this.camera.position.add(step);
      t.add(step);
    } else {
      const nd = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, d * k));
      this.camera.position.copy(t).addScaledVector(off.normalize(), nd);
    }
    this.controls.update();
    this.camMoved();
  }

  /** GPU のリセットからの復帰を待つ */
  async waitForContext(timeoutMs = 15000): Promise<boolean> {
    const t0 = performance.now();
    while (this.contextLost && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 100));
    return !this.contextLost;
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    // 画面サイズでは影は変わらない（影は描き直さない）
    this._dirty = true;
  }

  /** 場面が変わった（影も描き直す） */
  invalidate(): void {
    this.dirty = true;
  }

  pause(p: boolean): void {
    this.paused = p;
    if (!p) this.dirty = true;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.paused || this.contextLost) return;
    const now = performance.now();
    if (this.anim) {
      const t = Math.min(1, (now - this.anim.t0) / this.anim.dur);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.applyView(lerpView(this.anim.from, this.anim.to, k));
      if (t >= 1) this.anim = null;
      this.camMoved();
    }
    const moved = this.controls.update();
    if (moved) this.camMoved();
    if (this.guide.takeRescue()) this.viewAll();
    this.pivotMark.update(this.guide.rotating ? this.guide.pivot : null, this.camera);
    if (this.clampPending) {
      this.clampPending = false;
      this.clampCameraAboveGround();
      this.guide.sync();
    }
    for (const fn of this.frameHooks) {
      try {
        if (fn()) this.dirty = true;
      } catch (e) {
        console.warn(e);
      }
    }
    // 操作中（直近 0.2 秒以内にカメラが動いた）は後処理なし・低めの解像度で軽く描き、止まったら高品質で1枚描く
    const moving = now - this.lastMove < 200;
    if (moving) {
      if (!this._dirty) return;
      this._dirty = false;
      if (this.renderMode !== 'fast') {
        this.renderMode = 'fast';
        this.applyPixelRatio(this.fastPR);
        this._dirty = false;
      }
      const t0 = performance.now();
      this.renderer.render(this.scene, this.camera);
      this.onAfterRender?.();
      // 描画が重ければ解像度をさらに下げ、軽ければ戻す
      const ms = performance.now() - t0;
      if (ms > 28 && this.fastPR > 0.5) {
        this.fastPR = Math.max(0.5, this.fastPR * 0.85);
        this.applyPixelRatio(this.fastPR);
        this._dirty = false;
      } else if (ms < 10 && this.fastPR < this.fullPR()) this.fastPR = Math.min(this.fullPR(), this.fastPR * 1.1);
      this.hqPending = true;
      return;
    }
    if (!this._dirty && !this.hqPending) return;
    this._dirty = false;
    this.hqPending = false;
    if (this.renderMode !== 'hq') {
      this.renderMode = 'hq';
      this.applyPixelRatio(this.fullPR());
      this._dirty = false;
    }
    this.renderFrame();
  };

  private fullPR() {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  private applyPixelRatio(pr: number) {
    if (Math.abs(this.renderer.getPixelRatio() - pr) < 0.01) return;
    this.renderer.setPixelRatio(pr);
    this.resize();
  }

  /**
   * カメラを地面より下へ行かせない。カメラの真上から真下へ地形にレイを飛ばし（地形メッシュには terrain モジュールが
   * three-mesh-bvh の boundsTree / 高速 raycast を付けている前提。無くても動く）、地面 + 1.2m を下回っていたら
   * カメラと注視点を同じだけ持ち上げる。地形が無いときは y=0 の平地とみなす。
   */
  private clampCameraAboveGround() {
    const cam = this.camera;
    const groundY = this.groundYAt(cam.position.x, cam.position.z, null);
    if (groundY == null) return;
    const minY = groundY + CAMERA_GROUND_CLEARANCE;
    if (cam.position.y >= minY) return;
    const dy = minY - cam.position.y;
    cam.position.y += dy;
    this.controls.target.y += dy;
    this._dirty = true;
    this.lastMove = performance.now();
  }

  /** その位置の地面の高さ（地形があれば地形、無ければ 0）。地形の外は miss（既定 0） */
  private groundYAt(x: number, z: number): number;
  private groundYAt(x: number, z: number, miss: null): number | null;
  private groundYAt(x: number, z: number, miss: number | null = 0): number | null {
    if (!this.groups.terrain.children.length) return 0;
    const rc = this.groundRay;
    rc.firstHitOnly = true;
    // カメラが地面の下に潜っていても当たるように、十分高い所から真下へ
    rc.set(new THREE.Vector3(x, 4000, z), new THREE.Vector3(0, -1, 0));
    rc.near = 0;
    rc.far = Infinity;
    const hits = rc.intersectObjects(this.groups.terrain.children, true);
    // 一番高い面（最初のヒット）が地面
    return hits.length ? hits[0].point.y : miss;
  }

  /** 動かし方の決まり（軸・上下の限界・建物を画面に残す） */
  readonly guide: OrbitGuide;
  private pivotMark: PivotMark;
  /** 決まりの物差し（操作を始めるたびに測り直す。建物がまだ無ければ null = 決まりは効かせない） */
  private orbitScope: OrbitScope | null = null;
  private measureScope(): OrbitScope | null {
    const box = new THREE.Box3().setFromObject(this.groups.building);
    if (box.isEmpty()) box.setFromObject(this.groups.site);
    if (box.isEmpty()) return null;
    // 周辺の街並みまで見る画面: 周辺の建物・地面も軸にでき、広く引ける
    const scope = scopeFor(box, null, true);
    // 影を上から見る画面: 建物を見上げるほど低い所へは回り込まない（手前の建物の壁で画面が埋まる）
    scope.minElev = ORBIT_RULES.minElevSun;
    return scope;
  }

  /** 画面上の点の下にある物の位置（建物・周辺の建物・地形。無ければ高さ 0 の地面）。空なら null */
  private pointAt(e: { clientX: number; clientY: number }): THREE.Vector3 | null {
    const ndc = this.ndcFromEvent(e);
    const hit = this.pick(ndc, [this.groups.building, this.groups.neighbors, this.groups.terrain]);
    if (hit) return hit.point.clone();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  }

  /** 回し始め: 押した所から軸を決める。視線の先の点は軸と同じ奥行きに置く（回す・ずらす速さの基準。視線は変えない） */
  private beginOrbit(e: { clientX: number; clientY: number }) {
    // 建物が画面に無く、押した所にも何も無い（迷子）ときは軸を決めない。そのまま動かし始めたら、全体が見える所へ戻す（毎コマの takeRescue）
    this.guide.beginRotate(this.pointAt(e));
    const p = this.guide.pivot;
    if (!p) return;
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const dist = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, p.clone().sub(this.camera.position).dot(dir)));
    this.controls.target.copy(this.camera.position).addScaledVector(dir, dist);
    this.guide.sync();
    this.controls.update();
  }

  /** 全体を見る: 建物の全体が入る所まで、今見ている側のまま引く（迷ったときにひと押しで戻れる）。建物がまだ無ければ最初の視点 */
  viewAll(): void {
    const sc = this.measureScope();
    if (!sc) {
      this.flyTo({ pos: new THREE.Vector3(32, 26, 46), target: new THREE.Vector3(0, 2, 0), fov: 45 });
      return;
    }
    const inside = sc.house.containsPoint(this.camera.position);
    const v = fitView(sc.house, 45, Math.max(0.2, this.camera.aspect), inside ? null : this.camera.position, new THREE.Vector3(0.55, 0, 0.83), 32);
    // 建物だけでなく、まわりの様子（影の落ちる範囲）も入るように少し引く
    v.pos.sub(v.target).multiplyScalar(1.6).add(v.target);
    this.flyTo({ pos: v.pos, target: v.target, fov: 45 });
  }

  /** ダブルクリックした点を、画面のまん中（次に回すときの軸）にする */
  private centerAt(e: { clientX: number; clientY: number }) {
    if (!this.controls.enabled) return;
    const hit = this.pointAt(e);
    const sc = this.measureScope();
    if (!hit || (sc && sc.focus.distanceToPoint(hit) > sc.pivotReach)) return;
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const v = centerOn(this.camera.position, dir, hit, this.groundYAt(hit.x, hit.z) + CAMERA_GROUND_CLEARANCE);
    this.flyTo({ pos: v.pos, target: v.target, fov: this.camera.fov }, 450);
  }

  /** 1 フレーム描く（後処理込み） */
  renderFrame(): void {
    this.composer.render();
    this.onAfterRender?.();
  }

  /**
   * 太陽の方向（単位ベクトル、ワールド）。envUpdate=true なら空の環境光も作り直す（重いので操作中は false）。
   * 高度が低いほど色を暖色に、地平線下では太陽光を消す。
   */
  setSunDirection(dir: THREE.Vector3, envUpdate = true): void {
    this.sunDir.copy(dir).normalize();
    const elev = Math.asin(Math.max(-1, Math.min(1, this.sunDir.y)));
    const k = Math.max(0, Math.min(1, elev / 0.12));
    const warm = 1 - Math.min(1, Math.max(0, elev / 0.6));
    if (this.town) {
      const L = townLight(elev);
      this.sun.color.setRGB(...L.sunColor);
      this.sun.intensity = L.sun;
      this.sun.visible = L.sun > 0.001;
    } else {
      this.sun.color.setRGB(1, 0.93 - 0.25 * warm, 0.84 - 0.45 * warm);
      this.sun.intensity = 5.5 * k;
      this.sun.visible = k > 0.001;
      this.hemi.intensity = 0.08 + 0.12 * Math.min(1, Math.max(0, elev * 3));
      this.hemi.color.set('#dbe8ff');
      this.hemi.groundColor.set('#6b6a5e');
    }
    this.applyShadowFit();
    if (envUpdate) this.updateEnvironment();
    else if (this.town) this.applyTownAmbient();
    this.invalidate();
  }

  /** 想定の街並みを出しているときの、影の範囲（null = 街並み無し。光も今までどおり）。計算には関わらない */
  private town: ShadowRegion | null = null;
  /** 今の空の絵が水平な面に当てる光（強さ 1 のとき） */
  private skyE: RGB = [1, 1, 1];
  setTownMode(t: ShadowRegion | null): void {
    if (!t && !this.town) return;
    this.town = t;
    this.scene.fog = t ? new THREE.Fog('#c9d3dc', 140, 1700) : null;
    // 影の縁: 街並みでは建物の影の形をはっきり読ませる
    this.sun.shadow.radius = t ? 1.5 : 2.5;
    this.setSunDirection(this.sunDir, true);
  }

  /** 影の範囲を合わせる（中心と半径 m。建物中心 ± 45m 程度）。建物を動かしたら呼び直す */
  fitShadow(center: THREE.Vector3, radius: number): void {
    this.shadowCenter.copy(center);
    this.shadowRadius = Math.max(1, radius);
    this.applyShadowFit();
    this.invalidate();
  }

  /**
   * 影のカメラ（平行投影）を現在の太陽方向に合わせる。
   * 横方向の箱は中心 ± radius。光源は中心から太陽方向へ D = 2·radius + 180（地形の取得半径）離した所に置き、
   * near=1、far=D + 2·radius + 300 とすることで、太陽側の遠くて高い周辺建物（地形半径の端まで）も影を落とせる。
   * bias は深度 [0,1] 単位なので、far-near で割ってワールドで約 2cm に保つ。
   */
  private applyShadowFit() {
    if (this.town) {
      // 街並みを出しているときは、街の全体（遠くの家の影まで）。光から見た形に合わせるので、広げても縁は粗くならない
      const b = fitShadowBox(this.sunDir, this.town);
      const { left, right, top, bottom, near, far } = b;
      Object.assign(this.sun.shadow.camera, { left, right, top, bottom, near, far });
      this.sun.shadow.camera.updateProjectionMatrix();
      this.sun.position.set(...b.position);
      this.sun.target.position.set(...b.target);
      this.sun.target.updateMatrixWorld();
      this.sun.shadow.bias = -0.02 / (far - near);
      return;
    }
    const r = this.shadowRadius;
    const D = r * 2 + TERRAIN_RADIUS_M;
    const cam = this.sun.shadow.camera;
    cam.left = -r;
    cam.right = r;
    cam.top = r;
    cam.bottom = -r;
    cam.near = 1;
    cam.far = D + r * 2 + 300;
    cam.updateProjectionMatrix();
    this.sun.position.copy(this.shadowCenter).addScaledVector(this.sunDir, D);
    this.sun.target.position.copy(this.shadowCenter);
    this.sun.target.updateMatrixWorld();
    this.sun.shadow.bias = -0.02 / (cam.far - cam.near);
  }

  /** 空の環境光・背景を作り直す */
  updateEnvironment(): void {
    if (this.contextLost) return;
    this.skyTex?.dispose();
    // 街並みを出しているときは、日の低さに合わせて朝・夕の空にする
    const lowSun = this.town && this.sunDir.y < 0.46;
    this.skyTex = makeSkyTexture({ sunDir: this.sunDir, mode: lowSun ? (this.sunDir.x > 0 ? 'morning' : 'evening') : 'day', sunDisk: false, width: 512 });
    this.envRT?.dispose();
    this.envRT = this.pmrem.fromEquirectangular(this.skyTex);
    this.scene.environment = this.envRT.texture;
    this.scene.background = this.skyTex;
    if (this.town) {
      const im = this.skyTex.image;
      this.skyE = skyIrradiance(im.data as Float32Array, im.width as number, im.height as number);
      this.applyTownAmbient();
    } else {
      this.scene.environmentIntensity = 0.6;
      this.scene.backgroundIntensity = 1;
      this.renderer.toneMappingExposure = 0.9;
    }
    if (this.scene.fog) {
      // 霞の色は、地平線のすぐ上の空の平均（太陽の高さで変わる）
      const d = this.skyTex.image.data as Float32Array;
      const w = this.skyTex.image.width as number;
      const row = Math.round((this.skyTex.image.height as number) * 0.515);
      const c = [0, 0, 0];
      for (let i = 0; i < w; i++) for (let j = 0; j < 3; j++) c[j] += (d[(row * w + i) * 4 + j] / w) * this.scene.backgroundIntensity;
      this.scene.fog.color.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
    }
    this.dirty = true;
  }

  /** 街並みの間接光・露出: 影と日なたの差が決めた比になるように、空の絵と半球の光に分ける（src/town/light.ts） */
  private applyTownAmbient() {
    const L = townLight(Math.asin(Math.max(-1, Math.min(1, this.sunDir.y))));
    const { env, hemi } = splitAmbient(L.ambient, this.skyE);
    this.scene.environmentIntensity = env;
    // 半球の光の強さは 1 に固定し、色に強さを持たせる
    this.hemi.intensity = 1;
    this.hemi.color.setRGB(...hemi);
    this.hemi.groundColor.setRGB(...L.bounce);
    this.renderer.toneMappingExposure = L.exposure;
    // 背景の空は、露出を上げても飛ばない明るさに
    this.scene.backgroundIntensity = 0.78 / L.exposure;
  }

  /** ポインタイベント → NDC */
  ndcFromEvent(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, r.width);
    const h = Math.max(1, r.height);
    return new THREE.Vector2(((e.clientX - r.left) / w) * 2 - 1, -((e.clientY - r.top) / h) * 2 + 1);
  }

  /** 画面上の点から指定グループへレイキャスト（最前面の可視メッシュ）。無ければ null */
  pick(ndc: THREE.Vector2, roots: THREE.Object3D[]): THREE.Intersection | null {
    const rc: RaycasterBVH = new THREE.Raycaster();
    rc.firstHitOnly = true;
    rc.setFromCamera(ndc, this.camera);
    const hits = rc.intersectObjects(roots, true);
    for (const hit of hits) if (isVisibleDeep(hit.object)) return hit;
    return null;
  }

  currentView(): CameraView {
    return { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov };
  }

  applyView(v: CameraView): void {
    this.camera.fov = v.fov;
    this.camera.shiftY = 0;
    this.camera.position.copy(v.pos);
    this.controls.target.copy(v.target);
    this.camera.lookAt(v.target);
    this.camera.updateProjectionMatrix();
    this.camMoved();
  }

  flyTo(v: CameraView, dur = 900): void {
    if (dur <= 0) {
      this.anim = null;
      this.applyView(v);
      return;
    }
    this.anim = { from: this.currentView(), to: { pos: v.pos.clone(), target: v.target.clone(), fov: v.fov }, t0: performance.now(), dur };
    this.guide.release();
    this.camMoved();
  }

  /** 指定解像度で書き出し（高品質）。選択の強調・隠した建物の半透明表示（groups.select）は写さない */
  async capture(width: number, height: number, mime = 'image/jpeg', q = 0.92): Promise<string> {
    const selVisible = this.groups.select.visible;
    this.groups.select.visible = false;
    try {
      return this.captureFrame(width, height, mime, q);
    } finally {
      this.groups.select.visible = selVisible;
      this.invalidate();
    }
  }

  private captureFrame(width: number, height: number, mime: string, q: number): string {
    const prevPR = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // 影も最新にしてから描く
    this.renderer.shadowMap.needsUpdate = true;
    this.renderFrame();
    const url = this.renderer.domElement.toDataURL(mime, q);
    this.renderer.setPixelRatio(prevPR);
    this.resize();
    return url;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.controls.dispose();
    this.passes.render.dispose();
    this.passes.output.dispose();
    this.passes.smaa.dispose();
    this.composer.dispose();
    this.envRT?.dispose();
    this.envRT = null;
    this.skyTex?.dispose();
    this.skyTex = null;
    this.pmrem.dispose();
    this.scene.environment = null;
    this.scene.background = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function lerpView(a: CameraView, b: CameraView, t: number): CameraView {
  return {
    pos: a.pos.clone().lerp(b.pos, t),
    target: a.target.clone().lerp(b.target, t),
    fov: a.fov + (b.fov - a.fov) * t,
  };
}

/** 祖先まで含めて visible か */
function isVisibleDeep(o: THREE.Object3D | null): boolean {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

const TEXTURE_SLOTS = ['map', 'alphaMap', 'bumpMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'displacementMap', 'lightMap', 'specularMap'] as const;

/**
 * ジオメトリ・マテリアル・マテリアルのテクスチャ（map / bumpMap / alphaMap など。envMap は共有なので除く）をすべて解放する。
 * Mesh のほか Line / Points / Sprite も対象。
 * `userData.sharedMaterial === true` のオブジェクトはマテリアル（とそのテクスチャ）を解放しない（他で使い続けるもの）。
 */
export function disposeDeep(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    const m = o as THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    m.geometry?.dispose();
    if (!m.material || o.userData.sharedMaterial === true) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      const rec = mat as unknown as Record<string, unknown>;
      for (const slot of TEXTURE_SLOTS) {
        const t = rec[slot] as THREE.Texture | null | undefined;
        if (t && (t as THREE.Texture).isTexture) t.dispose();
      }
      mat.dispose();
    }
  });
}

/**
 * グループの子をすべて取り除き、ジオメトリとマテリアル（テクスチャ含む）を解放する。
 * 解放したくないマテリアルを持つオブジェクトには `userData.sharedMaterial = true` を付けておく。
 */
export function clearGroup(g: THREE.Object3D) {
  for (const c of [...g.children]) {
    g.remove(c);
    disposeDeep(c);
  }
}
