/**
 * Google の実写 3D（Photorealistic 3D Tiles。Google Earth と同じ写真測量の街並み）を、日照シミュレーションの周辺環境として敷く。
 *
 * - 取得: Map Tiles API（https://tile.googleapis.com/v1/3dtiles/root.json?key=…）。キーは日照ステップの「Google Maps API キー」欄
 *   （Google Cloud で Map Tiles API を有効にしたキー）。読み込みは 3d-tiles-renderer（タイルの選択・セッション・Draco の復号）。
 * - 座標: タイルは地球中心の座標（ECEF）。敷地のピン（緯度・経度）での東・北・上の座標系に直し、日照ステップの東・北 → ワールド
 *   （SunContext.toWorld と同じ: 建物の中心が原点、東・北は真北の角度で回す）へ置く。地面の高さは敷地の周りの路面を下向きに探って 0 に合わせる。
 * - 敷地: 計画する家と重なる既存の建物・樹木は、敷地の範囲を地面の高さに押しつぶして消す（TileFlatteningPlugin）。
 *   周辺建物を隠したとき・敷地の既存の建物も、足元の輪郭の範囲を同じように押しつぶして 1 棟ずつ消す（setErase）。
 * - 影: 実写の建物・樹木は影を落とす（太陽の位置どおり）。実写の面は写真の明暗を持つので、影は受けない（二重に暗くならないように）。
 * - 表示の決まり: Google のロゴと、表示中のタイルの著作権表記を画面に出す（GoogleCloudAuthPlugin の getAttributions）。
 *   タイルを保存・書き出し・解析用の形状に変換することは利用規約で認められていないので、ここでは表示と影だけに使う。
 */
import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { GoogleCloudAuthPlugin, GLTFExtensionsPlugin, TileFlatteningPlugin, TileCompressionPlugin, UnloadTilesPlugin } from '3d-tiles-renderer/plugins';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

export const GOOGLE_3D_ROOT = 'https://tile.googleapis.com/v1/3dtiles/root.json';

/** 敷地の東・北 → ワールドの置き方（SunContext.toWorld と同じ） */
export interface EarthFrame {
  lat: number;
  lon: number;
  /** 敷地のピン（東・北 = 0）のワールド座標（地面 y=0） */
  origin: THREE.Vector3;
  /** ワールドでの東・北の向き（単位ベクトル、水平） */
  east: THREE.Vector3;
  north: THREE.Vector3;
}

export type EarthStatus = { kind: 'idle' } | { kind: 'checking' } | { kind: 'loading'; tiles: number } | { kind: 'ready'; tiles: number } | { kind: 'error'; message: string };

/**
 * キーで root.json を 1 回取って、使えるかを確かめる（Map Tiles API が無効・請求先が無い・キーの制限 などの理由をそのまま返す）
 */
export async function checkGoogle3dKey(key: string, fetchFn: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!key.trim()) return { ok: false, message: 'Google の API キーが入っていません（「建設地」の下の「Google の API キー」の欄に入れてください）' };
  try {
    const res = await fetchFn(`${GOOGLE_3D_ROOT}?key=${encodeURIComponent(key.trim())}`);
    if (res.ok) return { ok: true };
    let detail = '';
    try {
      const js = (await res.json()) as { error?: { message?: string; status?: string } };
      detail = js.error?.message ?? js.error?.status ?? '';
    } catch {
      detail = '';
    }
    return { ok: false, message: googleErrorText(res.status, detail) };
  } catch (e) {
    return { ok: false, message: `Google のサーバーに接続できませんでした（${(e as Error).message}）` };
  }
}

/** Google の応答を、直し方の分かる日本語に */
export function googleErrorText(status: number, detail: string): string {
  if (/not been used|is disabled|SERVICE_DISABLED|API_KEY_SERVICE_BLOCKED|not authorized to use this API/i.test(detail))
    return `このキーでは Map Tiles API が使えません。Google Cloud コンソールで「Map Tiles API」を有効にし、キーの「API の制限」に Map Tiles API を入れてください（${detail}）`;
  if (/billing/i.test(detail)) return `Google Cloud の請求先アカウントが設定されていません（Map Tiles API は請求先の登録が必要です）。${detail}`;
  if (/referer|referrer|RefererNotAllowed/i.test(detail)) return `キーの「ウェブサイトの制限」にこのサイトの URL が入っていません（${detail}）`;
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(detail)) return `API キーが正しくありません（${detail}）`;
  if (status === 429) return `利用の上限に達しました（しばらく待つか、Google Cloud の割り当てを確認してください）。${detail}`;
  return `Google 実写 3D を読み込めませんでした（${status}${detail ? `: ${detail}` : ''}）`;
}

/** 敷地を押しつぶすときの余白 (m)。境界の塀・植栽の取り残しを減らす */
const SITE_MARGIN = 0.6;
/** 1 棟ずつ消すときの余白 (m)。輪郭は壁の線なので、軒・庇の出の分だけ広げる（Google）。PLATEAU は屋根も輪郭の中なので小さく */
const ERASE_MARGIN = 0.8;
const ERASE_MARGIN_PLATEAU = 0.25;

/** 消す建物: 足元の輪郭（東・北 m）と、足元の地面の高さ（ワールド y。無ければ 0） */
export interface EarthErase {
  ring: { e: number; n: number }[];
  y?: number;
}

/**
 * 消した所にかぶせる航空写真（国土地理院の写真など）。west〜north は写真の範囲（東・北 m）。tex は呼び出し側の持ち物（ここでは捨てない）。
 * 実写の面を押しつぶすと、屋根・壁の写真が地面に引き伸ばされて残る。真上から撮った航空写真を上に重ねて、見た目を整える
 */
export interface EarthCover {
  tex: THREE.Texture;
  west: number;
  east: number;
  south: number;
  north: number;
}

/** 輪郭を重心から外へ d (m) 広げる */
function growRing(poly: { e: number; n: number }[], d: number): { e: number; n: number }[] {
  const cx = poly.reduce((s, p) => s + p.e, 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p.n, 0) / poly.length;
  return poly.map((p) => {
    const dx = p.e - cx;
    const dy = p.n - cy;
    const l = Math.hypot(dx, dy) || 1;
    return { e: p.e + (dx / l) * d, n: p.n + (dy / l) * d };
  });
}
/**
 * 消した範囲にかぶせる航空写真の面（ワールド座標の平らな多角形。高さ y）。UV は写真の範囲（西→東 = 0→1、南→北 = 0→1）。
 * 写真の範囲から出る輪郭には作らない（端の色が引き伸ばされる）
 */
export function coverGeometry(ring: { e: number; n: number }[], y: number, c: { west: number; east: number; south: number; north: number }, f: Pick<EarthFrame, 'origin' | 'east' | 'north'>): THREE.BufferGeometry | null {
  const w = c.east - c.west;
  const hgt = c.north - c.south;
  if (ring.length < 3 || !(w > 0) || !(hgt > 0)) return null;
  if (ring.some((p) => p.e < c.west || p.e > c.east || p.n < c.south || p.n > c.north)) return null;
  const geo = new THREE.ShapeGeometry(new THREE.Shape(ring.map((p) => new THREE.Vector2(p.e, p.n))));
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const e = pos.getX(i);
    const n = pos.getY(i);
    uv.setXY(i, (e - c.west) / w, (n - c.south) / hgt);
    const p = f.origin.clone().addScaledVector(f.east, e).addScaledVector(f.north, n).setY(y);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

/** 読み込む範囲の半径 (m)。これより遠いタイルは粗いまま（地平線まで細かく読むと重い） */
const DETAIL_RADIUS = 260;

/** 実写 3D の出どころ: Google（Photorealistic 3D Tiles・要キー）／PLATEAU（テクスチャ付き LOD2 の 3D Tiles・無料、建物だけで地形なし） */
export type EarthSource = 'google' | 'plateau';

export class GoogleEarthLayer {
  /** ワールドに置く入れ物（行列で ECEF → 敷地の東北上 → ワールドに変換） */
  readonly group = new THREE.Group();
  /** 消した所にかぶせる航空写真の入れ物（ワールド座標。group は ECEF の行列を持つので別に置く。呼び出し側がシーンに足す） */
  readonly coverGroup = new THREE.Group();
  /** 主のタイル（Google 1 つ、PLATEAU は敷地の市区。行列・押しつぶしの基準） */
  private tiles: TilesRenderer | null = null;
  /** PLATEAU で敷地の周りが隣の市区にかかるときの追加のタイル */
  private extra: TilesRenderer[] = [];
  source: EarthSource = 'google';
  private auth: GoogleCloudAuthPlugin | null = null;
  private flatten: TileFlatteningPlugin | null = null;
  private frame: EarthFrame | null = null;
  /** ECEF → ワールド（地面合わせ前） */
  private baseMatrix = new THREE.Matrix4();
  private groundY = 0;
  private groundFixed = false;
  /** 地面合わせの回数（最初は粗いタイルで測るので、細かいタイルが届いたら 3 回まで測り直す） */
  private groundFits = 0;
  private refitTick = 0;
  private draco: DRACOLoader | null = null;
  status: EarthStatus = { kind: 'idle' };
  onStatus: ((s: EarthStatus) => void) | null = null;
  /** 描き直しが要るとき（タイルが届いた・地面を合わせた） */
  onChange: (() => void) | null = null;
  /** 影を落とすか */
  castShadow = true;

  constructor() {
    this.group.name = 'google-earth';
    this.group.matrixAutoUpdate = false;
    this.coverGroup.name = 'google-earth-cover';
  }

  private setStatus(s: EarthStatus) {
    this.status = s;
    this.onStatus?.(s);
  }

  get active(): boolean {
    return !!this.tiles;
  }

  /**
   * 読み込みを始める。sitePoly = 敷地（または計画する家の外形を少し広げたもの）の東・北 (m)。その中の既存の建物は地面に押しつぶす
   */
  async start(key: string, frame: EarthFrame, sitePoly: { e: number; n: number }[] | null, opts: { url?: string; urls?: string[]; source?: EarthSource; groundEllipH?: number; groundGuess?: number } = {}) {
    this.stop();
    this.setStatus({ kind: 'checking' });
    // opts.urls: Google 以外の 3D Tiles（地球中心の座標のもの。PLATEAU のテクスチャ付き LOD2 など）を同じ経路で敷く
    const urls = opts.urls ?? (opts.url ? [opts.url] : []);
    this.source = opts.source ?? (urls.length ? 'plateau' : 'google');
    if (!urls.length) {
      const chk = await checkGoogle3dKey(key);
      if (!chk.ok) {
        this.setStatus({ kind: 'error', message: chk.message });
        return;
      }
    }
    this.frame = frame;
    this.draco = new DRACOLoader().setWorkerLimit(2);
    const tiles = this.makeTiles(urls[0] ?? GOOGLE_3D_ROOT, !urls.length ? key : null, true);
    this.extra = urls.slice(1).map((u) => this.makeTiles(u, null, false));
    this.tiles = tiles;
    this.group.add(tiles.group, ...this.extra.map((t) => t.group));
    // 地面の楕円体高が分かっていれば（PLATEAU の周辺建物の足元から）それで合わせ、測り直さない
    if (opts.groundEllipH != null && Number.isFinite(opts.groundEllipH)) {
      this.groundY = opts.groundEllipH;
      this.groundFixed = true;
    } else if (opts.groundGuess != null && Number.isFinite(opts.groundGuess)) {
      // 目安の高さ（標高 + 日本のジオイド高の目安）から始めて、タイルが届いたら測り直す。
      // 楕円体高 0 のまま始めると、カメラが街並みの下にいて、どのタイルも視野に入らず読み込みが始まらない
      this.groundY = opts.groundGuess;
    }
    this.computeBaseMatrix();
    this.applyMatrix();
    if (sitePoly && sitePoly.length >= 3) this.shapePoly = sitePoly;
    this.rebuildShapes();
    this.setStatus({ kind: 'loading', tiles: 0 });
  }

  /** 1 つのタイルセット。main = 主（押しつぶしの基準・読み込み完了の判定） */
  private makeTiles(url: string, googleKey: string | null, main: boolean): TilesRenderer {
    const tiles = new TilesRenderer(url);
    if (googleKey) {
      this.auth = new GoogleCloudAuthPlugin({ apiToken: googleKey.trim(), autoRefreshToken: true, useRecommendedSettings: true });
      tiles.registerPlugin(this.auth);
    }
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: this.draco! }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.registerPlugin(new UnloadTilesPlugin());
    // 敷地の既存建物の押しつぶしはすべてのタイルセットに（主のプラグインに形を足し、追加分は setSite で同じ形を足す）
    const fl = new TileFlatteningPlugin();
    tiles.registerPlugin(fl);
    if (main) this.flatten = fl;
    else this.extraFlatten.push(fl);
    // 住宅の日照には敷地の周り数百 m が見えれば十分。細かさは画面上の誤差 12px まで（推奨設定の 20 より細かく）
    tiles.errorTarget = 12;
    // 写真の質感つきのタイルは 1 つが重い（PLATEAU の写真は圧縮されていない）。既定の 0.4 GB では、区の全体を覆う粗いタイルで
    // いっぱいになり、敷地の周りの細かいタイルを断り続けて、粗い塊のまま止まっていた → 上限を広げ、兄弟のタイルは先読みしない
    tiles.lruCache.minBytesSize = 0.6 * 2 ** 30;
    tiles.lruCache.maxBytesSize = 1.0 * 2 ** 30;
    tiles.loadSiblings = false;
    tiles.addEventListener('load-model', ({ scene }: { scene: THREE.Object3D }) => {
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = this.castShadow;
        // Google の写真は照明を持たない面（写真の明暗のまま）なので影を受けない。PLATEAU は照明を受ける面なので、計画の家の影も受ける
        m.receiveShadow = this.source === 'plateau' && !(m.material as THREE.Material & { isMeshBasicMaterial?: boolean })?.isMeshBasicMaterial;
        m.userData.googleEarth = true;
        // 霧で遠くを溶かす（ビューアの霧に合わせる）。写真は照明を持つので明るさはそのまま（MeshBasicMaterial）
        const mat = m.material as THREE.Material & { fog?: boolean };
        if (mat) mat.fog = true;
      });
      this.onChange?.();
    });
    tiles.addEventListener('load-error', (e: { error?: Error; url?: string }) => {
      console.warn('Google 3D Tiles load error', e.error?.message, e.url);
    });
    if (main)
      tiles.addEventListener('tiles-load-end', () => {
        this.fitGround();
        this.setStatus({ kind: 'ready', tiles: tiles.visibleTiles.size });
        this.onChange?.();
      });
    return tiles;
  }

  private extraFlatten: TileFlatteningPlugin[] = [];

  private get allTiles(): TilesRenderer[] {
    return this.tiles ? [this.tiles, ...this.extra] : [];
  }

  /** 敷地の位置・向きが変わったとき（微調整・建設地の変更）に置き直す。地面の高さは測り直す */
  setFrame(frame: EarthFrame) {
    const f = this.frame;
    if (f && Math.abs(f.lat - frame.lat) < 1e-9 && Math.abs(f.lon - frame.lon) < 1e-9 && f.origin.distanceTo(frame.origin) < 1e-6 && f.east.distanceTo(frame.east) < 1e-9) return;
    this.frame = frame;
    if (!this.tiles) return;
    const latLonMoved = !f || Math.abs(f.lat - frame.lat) > 1e-7 || Math.abs(f.lon - frame.lon) > 1e-7;
    if (latLonMoved) {
      this.groundY = 0;
      this.groundFixed = false;
      this.groundFits = 0;
    }
    this.computeBaseMatrix();
    this.applyMatrix();
    if (latLonMoved) this.fitGround();
    this.rebuildShapes();
    this.onChange?.();
  }

  /** ECEF → 敷地の東北上（ピン、楕円体高 0）→ ワールド */
  private computeBaseMatrix() {
    const f = this.frame!;
    const tiles = this.tiles!;
    const enu = tiles.ellipsoid.getEastNorthUpFrame(THREE.MathUtils.degToRad(f.lat), THREE.MathUtils.degToRad(f.lon), 0, new THREE.Matrix4());
    const toEnu = enu.clone().invert();
    // 東北上 (x=東, y=北, z=上) → ワールド: 列 = east, north, up、平行移動 = ピンのワールド位置
    const w = new THREE.Matrix4().makeBasis(f.east, f.north, new THREE.Vector3(0, 1, 0)).setPosition(f.origin);
    this.baseMatrix.multiplyMatrices(w, toEnu);
  }

  private applyMatrix() {
    const m = new THREE.Matrix4().makeTranslation(0, -this.groundY, 0).multiply(this.baseMatrix);
    this.group.matrix.copy(m);
    this.group.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
  }

  /**
   * 地面の高さを合わせる: 敷地のピンの周り（半径 12〜45 m の輪の上 48 点）から下向きに探り、当たった高さの下から 15% を路面とする
   * （屋根・樹木に当たった点は高いので外れる）。合わせるのは最初の 1 回だけ（タイルが細かくなるたびに地面が動かないように）
   */
  private fitGround() {
    if (this.groundFixed || !this.tiles || !this.frame) return;
    this.groundFits++;
    const f = this.frame;
    const rc = new THREE.Raycaster();
    const hs: number[] = [];
    this.group.updateMatrixWorld(true);
    const groups = this.allTiles.map((t) => t.group);
    if (this.source === 'plateau') {
      // PLATEAU は建物だけ（地形も建物の底面も無い）: 敷地の周り 400m の建物のメッシュの一番低い所（＝建物の足元の高さ）を集め、
      // 下から 1/4 の高さを地面にする（タイルは数十棟ずつまとまっているので、まとまりの最低点 ≒ その辺りの地面）
      const box = new THREE.Box3();
      const c = new THREE.Vector3();
      for (const g of groups)
        g.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          box.setFromObject(m);
          if (box.isEmpty()) return;
          // 敷地から 300m 以内にかかるまとまり（タイルは数百 m 四方あるので中心ではなく範囲で見る）
          const dx = Math.max(box.min.x - f.origin.x, 0, f.origin.x - box.max.x);
          const dz = Math.max(box.min.z - f.origin.z, 0, f.origin.z - box.max.z);
          if (Math.hypot(dx, dz) < 300) hs.push(box.min.y);
        });
      if (hs.length < 1) {
        this.groundFits--;
        return;
      }
    } else {
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const r = 12 + (i % 4) * 11;
        const p = f.origin.clone().addScaledVector(f.east, Math.cos(a) * r).addScaledVector(f.north, Math.sin(a) * r);
        rc.set(p.setY(this.groundY + 2000), new THREE.Vector3(0, -1, 0));
        rc.far = 6000;
        const hit = rc.intersectObjects(groups, true)[0];
        if (hit) hs.push(hit.point.y);
      }
      if (hs.length < 12) return;
    }
    hs.sort((x, y) => x - y);
    const ground = this.source === 'plateau' ? hs[Math.floor(hs.length * 0.25)] : hs[Math.floor(hs.length * 0.15)];
    this.groundY += ground;
    this.groundFixed = this.groundFits >= 3 || Math.abs(ground) < 0.3;
    this.applyMatrix();
    this.rebuildShapes();
  }

  private shapePoly: { e: number; n: number }[] | null = null;
  /** 消す建物（周辺建物を隠したとき・敷地の既存の建物）。止めても覚えておき、次に読み込んだときにも押しつぶす */
  private erase: EarthErase[] = [];
  /** 押しつぶしの形（プラグインごと）。作り直すたびに全部外して付け直す */
  private shapes: { fl: TileFlatteningPlugin; mesh: THREE.Mesh }[] = [];
  private shapeGeos: THREE.BufferGeometry[] = [];
  private readonly shapeMat = new THREE.MeshBasicMaterial();

  /** 敷地の範囲（東・北 m）の既存の建物・樹木を地面の高さに押しつぶす */
  setSite(poly: { e: number; n: number }[]) {
    this.shapePoly = poly;
    this.rebuildShapes();
  }

  /**
   * 1 棟ずつ消す: 足元の輪郭（東・北 m）の範囲を押しつぶす。y = その建物の足元の地面の高さ（ワールド y。無ければ 0）。
   * Google の実写は建物と地面がひと続きの写真の面なので、建物だけを外すことはできず、足元の範囲を地面の高さにならす（屋根の写真が地面に残る）。
   * PLATEAU は建物だけ（地面なし）なので、地面の下に沈めて見えなくする
   */
  setErase(list: EarthErase[]) {
    const next = list.filter((r) => r.ring.length >= 3);
    const sig = (l: EarthErase[]) => l.map((r) => `${r.y ?? 0}:${r.ring.map((p) => `${p.e.toFixed(2)},${p.n.toFixed(2)}`).join(';')}`).join('|');
    if (sig(next) === sig(this.erase)) return;
    this.erase = next;
    this.rebuildShapes();
    this.onChange?.();
  }

  get eraseCount(): number {
    return this.erase.length;
  }

  private cover: EarthCover | null = null;
  private coverMat: THREE.MeshBasicMaterial | null = null;

  /**
   * 消した所（敷地の範囲・1 棟ずつ消した範囲）に航空写真をかぶせる。null で外す。
   * Google の実写だけ（PLATEAU は建物を地面の下に沈めるので、もともと地形の航空写真が見えている）
   */
  setCover(c: EarthCover | null) {
    const same = (a: EarthCover | null, b: EarthCover | null) => a === b || (!!a && !!b && a.tex === b.tex && a.west === b.west && a.east === b.east && a.south === b.south && a.north === b.north);
    if (same(c, this.cover)) return;
    this.cover = c;
    this.rebuildCover();
    this.onChange?.();
  }

  get coverCount(): number {
    return this.coverGroup.children.length;
  }

  private clearCover() {
    for (const o of this.coverGroup.children) (o as THREE.Mesh).geometry.dispose();
    this.coverGroup.clear();
  }

  private rebuildCover() {
    this.clearCover();
    const c = this.cover;
    const f = this.frame;
    if (!c || !f || !this.tiles || this.source !== 'google') return;
    if (!this.coverMat || this.coverMat.map !== c.tex) {
      this.coverMat?.dispose();
      // 写真のまま（照明なし。実写のタイルと同じ）。深さは書かない: 影だけ描く面（日照だけの画面）が、押しつぶした実写の面と同じように上へ重なる
      this.coverMat = new THREE.MeshBasicMaterial({ map: c.tex, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -6 });
    }
    for (const it of this.shapeItems()) {
      const geo = coverGeometry(it.ring, it.y + 0.06, c, f);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, this.coverMat);
      mesh.name = 'earth-cover';
      // 実写のタイル（不透明）のあとに描く（深さを書かないので、先に描くとタイルに上書きされる）
      mesh.renderOrder = 1;
      this.coverGroup.add(mesh);
    }
  }

  /** 押しつぶす範囲（敷地 + 1 棟ずつ消す範囲。余白つき）と、その地面の高さ */
  private shapeItems(): { ring: { e: number; n: number }[]; y: number }[] {
    const items: { ring: { e: number; n: number }[]; y: number }[] = [];
    if (this.shapePoly && this.shapePoly.length >= 3) items.push({ ring: growRing(this.shapePoly, SITE_MARGIN), y: 0 });
    for (const r of this.erase) items.push({ ring: growRing(r.ring, this.source === 'plateau' ? ERASE_MARGIN_PLATEAU : ERASE_MARGIN), y: r.y ?? 0 });
    return items;
  }

  private rebuildShapes() {
    for (const s of this.shapes) s.fl.deleteShape(s.mesh);
    this.shapes = [];
    for (const g of this.shapeGeos) g.dispose();
    this.shapeGeos = [];
    this.rebuildCover();
    if (!this.tiles || !this.flatten || !this.frame) return;
    const f = this.frame;
    // PLATEAU は地面が無いので、地面（地形の写真）の下に沈めて消す。Google は地面もひと続きなので地面の高さにならす
    const off = this.source === 'plateau' ? -4 : 0.02;
    const items = this.shapeItems();
    if (!items.length) return;
    // ワールドの多角形 → タイルの座標（ECEF）
    const inv = this.group.matrix.clone().invert();
    // 押しつぶす向き = 敷地での「下」（ECEF の単位ベクトル）。プラグインは頂点から direction の向きに形を探し、当たった（形より上にある）頂点を形の面に寄せる。
    // 以前は「上」を渡していたため、形より下の頂点だけが動き、敷地の既存の建物が消えていなかった
    const down = new THREE.Vector3(0, -1, 0).transformDirection(inv).normalize();
    const plugins = [this.flatten, ...this.extraFlatten];
    for (const it of items) {
      const geo = new THREE.ShapeGeometry(new THREE.Shape(it.ring.map((p) => new THREE.Vector2(p.e, p.n))));
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const w = f.origin.clone().addScaledVector(f.east, pos.getX(i)).addScaledVector(f.north, pos.getY(i)).setY(it.y + off);
        w.applyMatrix4(inv);
        pos.setXYZ(i, w.x, w.y, w.z);
      }
      pos.needsUpdate = true;
      geo.computeBoundingSphere();
      this.shapeGeos.push(geo);
      for (const fl of plugins) {
        const mesh = new THREE.Mesh(geo, this.shapeMat);
        // 型定義は古い署名（threshold: number）だが、実装は options オブジェクトを受ける
        (fl.addShape as unknown as (m: THREE.Mesh, d: THREE.Vector3, o: { threshold: number }) => void)(mesh, down, { threshold: Infinity });
        this.shapes.push({ fl, mesh });
      }
    }
  }

  /** 毎コマ: カメラに合わせてタイルを選び直す。読み込み中は描き直しを続ける（true を返す） */
  update(camera: THREE.Camera, renderer: THREE.WebGLRenderer): boolean {
    const tiles = this.tiles;
    if (!tiles) return false;
    if (!tiles.hasCamera(camera)) tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);
    // 遠くのタイルは粗く: カメラが敷地から離れるほど誤差の許容を広げる
    const f = this.frame;
    if (f) {
      const d = camera.position.distanceTo(f.origin);
      tiles.errorTarget = d > DETAIL_RADIUS ? 24 : 12;
    }
    tiles.update();
    for (const t of this.extra) {
      if (!t.hasCamera(camera)) t.setCamera(camera);
      t.setResolutionFromRenderer(camera, renderer);
      t.errorTarget = tiles.errorTarget;
      t.update();
    }
    // isLoading: ダウンロード・解析が残っている間 true（終わると tiles-load-end が出て false に戻る）
    const busy = (tiles as unknown as { isLoading: boolean }).isLoading;
    if (busy && this.status.kind === 'ready') this.setStatus({ kind: 'loading', tiles: tiles.visibleTiles.size });
    else if (!busy && this.status.kind === 'loading' && tiles.visibleTiles.size > 0) {
      this.fitGround();
      this.setStatus({ kind: 'ready', tiles: tiles.visibleTiles.size });
    } else if (!busy && !this.groundFixed && ++this.refitTick % 30 === 0) {
      // 細かいタイルが届いてから地面を測り直す（最初の粗いタイルでは敷地の近くに建物が無いことがある）
      const before = this.groundY;
      this.fitGround();
      if (this.groundY !== before) this.onChange?.();
    }
    return busy;
  }

  /** 画面に出す帰属（Google のロゴ・著作権）。表示中のタイルが無ければ空 */
  attributions(): string {
    if (!this.tiles) return '';
    if (this.source === 'plateau') return '出典: 国土交通省 PLATEAU（3D 都市モデル）';
    const list = this.tiles.getAttributions();
    return list
      .filter((a) => a.type === 'string')
      .map((a) => String(a.value))
      .filter(Boolean)
      .join(' ');
  }

  setShadow(on: boolean) {
    this.castShadow = on;
    for (const t of this.allTiles)
      t.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.castShadow = on;
      });
  }

  stop() {
    for (const t of this.allTiles) {
      this.group.remove(t.group);
      t.dispose();
    }
    this.extra = [];
    this.extraFlatten = [];
    this.shapes = [];
    for (const g of this.shapeGeos) g.dispose();
    this.shapeGeos = [];
    this.clearCover();
    this.draco?.dispose();
    this.draco = null;
    this.tiles = null;
    this.auth = null;
    this.flatten = null;
    this.groundY = 0;
    this.groundFixed = false;
    this.groundFits = 0;
    this.setStatus({ kind: 'idle' });
  }
}
