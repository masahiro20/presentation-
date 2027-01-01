/**
 * 実写の PBR テクスチャ（Poly Haven・CC0。public/tex）
 *
 * 手続き的なテクスチャは均一で CG らしく見えやすい。塗り壁・床・地面などの主要な素材は実写のスキャン素材に置き換える。
 * テイストの色を保つため、写真の模様・凹凸・粗さはそのまま使い、平均の色だけをテイストの色に合わせる。
 * 読み込みは非同期（読み込むまでは手続き的なテクスチャで表示し、読み込み後に差し替える）。
 */
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { loadLightPhotos, type LightPhoto } from './lightPhotos';
import { heroPhotoIds } from './heroList';
import type { HeroTextures } from './heroMaterials';
import { LookCache } from './lookCache';
import { photoTone, toneOff, toneOn, type PhotoTone } from './photoTone';
import type { MatSpec, Pattern } from './textures';

interface PhotoDef {
  id: string;
  /** 写真1枚が覆う長さ (m) */
  tile: number;
  /** 写真の模様の強さ（1 = そのまま。汚れの目立つ素材は弱めて新築らしく） */
  detail?: number;
  /**
   * 木目の向き: 写真は木目が縦（v の向き）。部材の UV は「長さの向き = u」で作るので、ふつうは縦横を入れ替えて貼る。
   * 戸・板張りの壁のように、木目を縦に流す素材は MatSpec.grainV で入れ替えずに使う
   */
  grainAlongV?: boolean;
  /** 粗さのむらの強さ（1 = 写真のまま）。木の突板は、艶のむらが強いと斜めの光で濡れたような筋が出るので弱める */
  roughDetail?: number;
}

/** パターン → 実写素材 */
const PHOTO: Partial<Record<Pattern, PhotoDef>> = {
  // 塗り壁の粒子感・左官のムラは写真らしさの要（弱すぎると均一な CG に見える）
  // 外壁の塗り壁（ジョリパット）: 新築の面は、離れて見るとほぼ均一で、近づくと細かい粒が見える。
  // 0.5 では 1〜2 m の大きなしみが繰り返して、汚れた壁に見えていた（粒の凹凸・粗さは写真のまま）
  stucco: { id: 'white_plaster_02', tile: 2.4, detail: 0.2 },
  // 室内の塗り壁: 御社の提案パース（事例36・事例37・事例01）の壁は、色むらのほとんど無い細かい粒子の面。
  // 0.6 では古い塗装のしみのようなムラが出て、打ち放しコンクリートの壁のように見えていた
  plaster: { id: 'painted_plaster_wall', tile: 2.4, detail: 0.36 },
  concrete: { id: 'concrete_floor_02', tile: 4, detail: 0.7 },
  // 床のフローリング: 写真は幅 220 の板が 9 枚（2.0m で貼ると幅広で、板目の濃い筋が強く出る）。
  // 御社のご提案パース（事例02の Twinmotion）の床は、幅 150 前後・色むらの少ない淡いオーク。1.4m で貼って幅 155 に、模様は 6 割に弱める
  // 2026-12-22: 建った家の写真（ルームツアーの事例）の床は、幅広（190 前後）で、板 1 枚ごとの濃淡と木目が見える。1.7m で貼って幅 190 に、模様は 8 割に
  // （__NO_WARM_OAK で元の 1.4m・6 割）
  woodFloor: (globalThis as { __NO_WARM_OAK?: boolean }).__NO_WARM_OAK ? { id: 'wood_floor', tile: 1.4, detail: 0.6, roughDetail: 0.6 } : { id: 'wood_floor', tile: 1.7, detail: 0.8, roughDetail: 0.6 },
  woodSiding: { id: 'wood_planks', tile: 2.0 },
  tileFloor: { id: 'large_floor_tiles_02', tile: 2.4 },
  marble: { id: 'marble_01', tile: 2.4 },
  asphalt: { id: 'asphalt_02', tile: 5, detail: 0.65 },
  // 外構の地面: 芝と砂利は手続き的だと一様な模様で CG らしかった。実写（葉のある芝・砂利）に
  grass: { id: 'leafy_grass', tile: 2.0, detail: 0.85 },
  gravel: { id: 'gravel_concrete_03', tile: 2.0, detail: 0.8 },
  // 布もの（ソファ・クッション・ラグ・寝具）: ヘリンボーンのウール。平均色はテイストの色に合わせる
  fabric: { id: 'poly_wool_herringbone', tile: 0.5, detail: 0.9 },
  // 家具・造作・階段の踏板・戸の木: オークの突板（板目）。手続き的な木目は近くで見るとぼやけて、木に見えなかった
  // 模様は 7 割に（0.9 では、階段の木の箱・カウンターのような広い面で、板目の山形が強く出て合板のように見えていた。
  // 御社のご提案パースの木は、目の細かい静かな柾目寄り）
  wood: { id: 'oak_veneer_01', tile: 1.2, detail: 0.7, grainAlongV: true, roughDetail: 0.4 },
};

interface Loaded {
  diff: ImageData;
  nor: HTMLImageElement | ImageBitmap;
  rough: ImageData;
  mean: [number, number, number];
  meanRough: number;
  /** 縦横を入れ替えた版（木目を u の向きに流すとき。使うときに 1 度だけ作る） */
  swapped?: { diff: ImageData; nor: HTMLCanvasElement; rough: ImageData };
  /** 色に関わらない絵（法線・粗さ）。同じ素材なら、テイストの色が違っても同じ 1 枚を使う（色ごとに GPU へ送り直さない） */
  relief?: Map<string, { normalMap: THREE.Texture; roughnessMap: THREE.Texture }>;
  /** 色合わせ前の写真を、そのまま絵にしたもの（rawPhoto） */
  raw?: HeroTextures;
}

/** 画像の縦横を入れ替える（対角線で折り返す）。法線マップは、向きも入れ替わるので R と G を入れ替える */
function transpose(src: ImageData, normal = false): ImageData {
  const w = src.width;
  const h = src.height;
  const out = new ImageData(h, w);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const o = (x * h + y) * 4;
      out.data[o] = src.data[normal ? i + 1 : i];
      out.data[o + 1] = src.data[normal ? i : i + 1];
      out.data[o + 2] = src.data[i + 2];
      out.data[o + 3] = 255;
    }
  return out;
}

function swappedOf(L: Loaded): NonNullable<Loaded['swapped']> {
  if (L.swapped) return L.swapped;
  const img = L.nor as HTMLImageElement;
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || img.width;
  c.height = img.naturalHeight || img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const n = transpose(ctx.getImageData(0, 0, c.width, c.height), true);
  const nc = document.createElement('canvas');
  nc.width = n.width;
  nc.height = n.height;
  nc.getContext('2d')!.putImageData(n, 0, 0);
  L.swapped = { diff: transpose(L.diff), nor: nc, rough: transpose(L.rough) };
  return L.swapped;
}

const loaded = new Map<string, Loaded>();
let preload: Promise<void> | null = null;
let settled = false;

function texBase(): string {
  return typeof document !== 'undefined' ? new URL('tex/', document.baseURI).toString() : '';
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  return img;
}

function imageData(img: HTMLImageElement): ImageData {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

const toLin = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};
/** toLin の 256 とおりの答え（画素ごとに累乗を計算しない） */
const LIN8 = Float64Array.from({ length: 256 }, (_, v) => toLin(v));
const toSrgb8 = (v: number) => {
  const x = Math.max(0, Math.min(1, v));
  return Math.round((x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055) * 255);
};

/**
 * 写真の 1 色の成分（0〜255）を、テイストの色に合わせた値へ置き換える表。
 * 平均との差を detail 倍に（模様・汚れの強さ）してから、テイストの色の平均に合わせる（線形空間で k 倍）。
 * 結果は元の値だけで決まるので、256 とおりを先に計算しておく。以前は 1 枚 100 万画素 × 3 色の全部で累乗を 2 回ずつ計算していて、
 * 実写の素材が届いたとき（パースを開いた直後）に画面が十数秒固まっていた
 */
export function photoToneTable(mean: number, k: number, detail: number): Uint8ClampedArray {
  const t = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) t[v] = toSrgb8((mean + (LIN8[v] - mean) * detail) * k);
  return t;
}

/** 縮めた形式の写真（lightPhotos が入で、読めたとき） */
let light: Map<string, LightPhoto> | null = null;
const photoIds = () => [...new Set([...Object.values(PHOTO).map((d) => d!.id), ...(focusOn('heroMats') ? heroPhotoIds() : [])])];

/** 実写テクスチャを読み込む（一度だけ）。読み込めなかった素材は手続き的なまま */
export function preloadPhotoTextures(): Promise<void> {
  if (preload) return preload;
  if (typeof document === 'undefined') return (preload = Promise.resolve());
  const heavy = () => loadPlainPhotos();
  preload = (
    focusOn('lightPhotos')
      ? loadLightPhotos(texBase(), photoIds(), loadImage).then(
          (m) => void (light = m),
          (e) => {
            console.warn('縮めた写真を使えないので、元の写真を読みます', e);
            return heavy();
          },
        )
      : heavy()
  ).then(() => void (settled = true));
  return preload;
}

let plain: Promise<void> | null = null;
/** 元の写真（JPEG）を読む */
function loadPlainPhotos(): Promise<void> {
  if (plain) return plain;
  const base = texBase();
  const ids = photoIds();
  plain = Promise.all(
    ids.map(async (id) => {
      try {
        const [d, n, r] = await Promise.all(['diff', 'nor', 'rough'].map((k) => loadImage(`${base}${id}/${k}.jpg`)));
        const diff = imageData(d);
        const rough = imageData(r);
        // 平均色（線形）と平均粗さ
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let rr = 0;
        const N = diff.width * diff.height;
        for (let i = 0; i < N; i++) {
          sr += LIN8[diff.data[i * 4]];
          sg += LIN8[diff.data[i * 4 + 1]];
          sb += LIN8[diff.data[i * 4 + 2]];
          rr += rough.data[i * 4 + 1] / 255;
        }
        loaded.set(id, { diff, nor: n, rough, mean: [sr / N, sg / N, sb / N], meanRough: rr / N });
      } catch (e) {
        console.warn('実写テクスチャを読み込めませんでした', id, e);
      }
    }),
  ).then(() => undefined);
  return plain;
}

/** 読み込みが終わったか（読めなかった素材があっても、これ以上は変わらない） */
export function photoTexturesSettled(): boolean {
  return settled;
}

export function photoTexturesLoaded(): boolean {
  return loaded.size > 0 || !!light;
}

export interface PhotoSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  tile: number;
  /** 粗さの倍率（テイストの粗さに平均を合わせる） */
  roughnessScale: number;
  /** 描くときに掛ける色合わせ（lightPhotos。無ければ、絵がもう色合わせ済み） */
  tone?: PhotoTone;
  /** 木目を u の向きに流す（縦横を入れ替えて貼る。tone のあるときだけ。無いときは絵が入れ替え済み） */
  swap?: boolean;
}

const setCache = new LookCache<PhotoSet>();
/** 見た目を 1 つ作り終えた（textures.ts の nextLook から） */
export function nextPhotoLook(keep: number): void {
  setCache.nextLook(keep);
}

function wrap(t: THREE.Texture, srgb: boolean): THREE.Texture {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 16;
  t.needsUpdate = true;
  return t;
}

/** 色に関わらない絵（法線・粗さ）。素材・木目の向き・粗さのむらの強さごとに 1 回だけ作る */
function reliefOf(L: Loaded, def: PhotoDef, swap: boolean): { normalMap: THREE.Texture; roughnessMap: THREE.Texture } {
  const key = `${swap ? 'u' : 'v'}|${def.roughDetail ?? 1}`;
  const hit = L.relief?.get(key);
  if (hit) return hit;
  const S = swap ? swappedOf(L) : null;
  const normalMap = wrap(S ? new THREE.CanvasTexture(S.nor) : new THREE.Texture(L.nor as HTMLImageElement), false);
  let rough = S ? S.rough : L.rough;
  if (def.roughDetail != null && def.roughDetail !== 1) {
    // 粗さのむらを弱める（平均はそのまま）
    const flat = new ImageData(rough.width, rough.height);
    const m = L.meanRough * 255;
    for (let i = 0; i < rough.data.length; i += 4) {
      const v = Math.max(0, Math.min(255, Math.round(m + (rough.data[i + 1] - m) * def.roughDetail)));
      flat.data[i] = flat.data[i + 1] = flat.data[i + 2] = v;
      flat.data[i + 3] = 255;
    }
    rough = flat;
  }
  const rc = document.createElement('canvas');
  rc.width = rough.width;
  rc.height = rough.height;
  rc.getContext('2d')!.putImageData(rough, 0, 0);
  const made = { normalMap, roughnessMap: wrap(new THREE.CanvasTexture(rc), false) };
  (L.relief ??= new Map()).set(key, made);
  return made;
}

const roughScale = (spec: MatSpec, mean: number) => Math.min(2.5, (spec.roughness ?? mean) / Math.max(0.05, mean));

/** 実写の素材（読み込み済みで、そのパターンに割り当てがある場合） */
export function photoSet(spec: MatSpec): PhotoSet | null {
  const def = PHOTO[spec.pattern];
  const L = def && light?.get(def.id);
  if (!def || !L) return plainPhotoSet(spec);
  const c = new THREE.Color(spec.color); // three の Color は線形
  return {
    map: L.diff,
    normalMap: L.nor,
    roughnessMap: L.rough,
    tile: def.tile,
    roughnessScale: roughScale(spec, L.meanRough),
    tone: photoTone(L.mean, [c.r, c.g, c.b], def.detail ?? 1, L.meanRough, def.roughDetail ?? 1),
    swap: !!def.grainAlongV && !spec.grainV,
  };
}

/** 色合わせ前の写真（12 点の素材 heroMaterials.ts が、部材の寸法から読む所を決めて使う）。まだ読めていなければ null */
export function rawPhoto(id: string): HeroTextures | null {
  const k = light?.get(id);
  if (k) return { map: k.diff, normalMap: k.nor, roughnessMap: k.rough, mean: k.mean, meanRough: k.meanRough };
  const L = loaded.get(id);
  if (!L) return null;
  if (!L.raw) {
    const canvas = (d: ImageData) => {
      const c = document.createElement('canvas');
      c.width = d.width;
      c.height = d.height;
      c.getContext('2d')!.putImageData(d, 0, 0);
      return new THREE.CanvasTexture(c);
    };
    L.raw = { map: wrap(canvas(L.diff), true), normalMap: wrap(new THREE.Texture(L.nor as HTMLImageElement), false), roughnessMap: wrap(canvas(L.rough), false), mean: L.mean, meanRough: L.meanRough };
  }
  return L.raw;
}

/** 見本板用の絵（色合わせ済み）。実写の割り当てが無い・まだ読めていなければ null。縮めた形式でないときも null（材料の絵をそのまま使える） */
export function photoChip(spec: MatSpec): HTMLCanvasElement | null {
  const def = PHOTO[spec.pattern];
  const L = def && light?.get(def.id);
  if (!def || !L) return null;
  const swap = !!def.grainAlongV && !spec.grainV;
  const src = imageData(L.chip);
  const d = swap ? transpose(src) : src;
  const t = new THREE.Color(spec.color);
  const tables = [t.r, t.g, t.b].map((v, ch) => photoToneTable(L.mean[ch], v / Math.max(1e-4, L.mean[ch]), def.detail ?? 1));
  for (let i = 0; i < d.data.length; i++) if (i % 4 < 3) d.data[i] = tables[i % 4][d.data[i]];
  const c = document.createElement('canvas');
  c.width = d.width;
  c.height = d.height;
  c.getContext('2d')!.putImageData(d, 0, 0);
  return c;
}

/**
 * 書き出し（AR・glTF・光の計算）の間だけ、材料の写真を、色合わせ済みの元の写真に置き換える。
 * 縮めた形式の写真と、描くときの色合わせは、外のソフトには渡せないため。lightPhotos が切なら何もしない
 */
export async function withPlainPhotos<T>(roots: THREE.Object3D[], run: () => Promise<T>): Promise<T> {
  const mats = new Set<THREE.MeshStandardMaterial>();
  for (const r of roots) r.traverse((o) => [(o as THREE.Mesh).material].flat().forEach((m) => (m?.userData?.photoTone || m?.userData?.hero) && mats.add(m as THREE.MeshStandardMaterial)));
  if (!mats.size) return run();
  await loadPlainPhotos();
  const undo: (() => void)[] = [];
  const made: THREE.Texture[] = [];
  try {
    for (const m of mats) {
      const { spec, repeat: kept } = m.userData.photoSpec as { spec: MatSpec; repeat?: number };
      const set = plainPhotoSet(spec);
      const { map, normalMap, roughnessMap, roughness } = m;
      const color = m.color.clone();
      undo.push(() => {
        Object.assign(m, { map, normalMap, roughnessMap, roughness });
        m.color.copy(color);
        toneOn(m);
      });
      if (!set) {
        // 写真の無い素材（ステンレスなど）は、色だけ
        if (m.userData.hero) {
          Object.assign(m, { map: null, normalMap: null, roughnessMap: null, roughness: spec.roughness ?? 0.6 });
          m.color.set(spec.color);
        }
        continue;
      }
      if (m.userData.hero) m.roughness = set.roughnessScale;
      const repeat = kept ?? 1 / set.tile;
      const use = (t: THREE.Texture) => {
        const c = t.clone();
        c.repeat.set(repeat, repeat);
        c.needsUpdate = true;
        made.push(c);
        return c;
      };
      m.map = use(set.map);
      m.normalMap = use(set.normalMap);
      m.roughnessMap = use(set.roughnessMap);
      toneOff(m);
    }
    return await run();
  } finally {
    undo.forEach((f) => f());
    made.forEach((t) => t.dispose());
  }
}

/** 元の写真を、画素ごとに色合わせした素材 */
function plainPhotoSet(spec: MatSpec): PhotoSet | null {
  const def = PHOTO[spec.pattern];
  if (!def) return null;
  const L = loaded.get(def.id);
  if (!L) return null;
  // 木目の向き（上の grainAlongV）
  const swap = !!def.grainAlongV && !spec.grainV;
  const key = `${def.id}|${spec.color}|${spec.roughness ?? ''}|${swap ? 'u' : 'v'}`;
  const hit = setCache.get(key);
  if (hit) return hit;
  const S = swap ? swappedOf(L) : null;
  // 写真の模様を残したまま、平均色をテイストの色に合わせる（線形空間で各チャンネルを倍率調整）
  const target = new THREE.Color(spec.color); // three の Color は線形
  const k = [target.r / Math.max(1e-4, L.mean[0]), target.g / Math.max(1e-4, L.mean[1]), target.b / Math.max(1e-4, L.mean[2])];
  const src = S ? S.diff : L.diff;
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d')!;
  const out = ctx.createImageData(src.width, src.height);
  const det = def.detail ?? 1;
  const [tr, tg, tb] = [0, 1, 2].map((ch) => photoToneTable(L.mean[ch], k[ch], det));
  const from = src.data;
  const to = out.data;
  for (let i = 0, n = src.width * src.height * 4; i < n; i += 4) {
    to[i] = tr[from[i]];
    to[i + 1] = tg[from[i + 1]];
    to[i + 2] = tb[from[i + 2]];
    to[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  const map = wrap(new THREE.CanvasTexture(c), true);
  const { normalMap, roughnessMap } = reliefOf(L, def, swap);
  const set: PhotoSet = { map, normalMap, roughnessMap, tile: def.tile, roughnessScale: roughScale(spec, L.meanRough) };
  setCache.set(key, set);
  return set;
}
