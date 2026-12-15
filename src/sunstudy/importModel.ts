/**
 * 3D データの読み込み（3DS を主、OBJ / STL / GLB / FBX も可）・単位の推定・正規化・配置
 *
 * 正規化: 単位 → m に拡大縮小、上方向を Y に（Z-up は rotateX(-π/2): (x,y,z)→(x,z,-y)）、
 *         水平の中心を原点に、底面を y=0 に。鏡像なら x を反転。
 * 配置:   pivot.position = (offsetE, baseY, -offsetN)、pivot.rotation.y = -headingDeg(rad)
 *         （headingDeg: モデル平面の上 (変換後 -Z) が向く方位、真北から時計回り）
 *
 * 読み込みの方針（どんなデータでも落ちない・固まらない・網羅する）:
 *  - テクスチャは読まない。参照先の画像が無いことがほとんどで、404 やネットワーク待ちの原因になる。
 *    ローダーには専用の LoadingManager を渡し、すべての URL を 1×1 の白 PNG（data URL）に差し替える。
 *    3DS はさらに TDSLoader.readMap を差し替えて、テクスチャのチャンクを読み飛ばす（Node でも動く）。
 *  - 読み込んだ Object3D は、各メッシュのワールド行列を頂点に焼き込み（bake）、
 *    非インデックス・フラット法線・位置のみの BufferGeometry にそろえる（raw グループ、変換は単位行列）。
 *    こうすることで、マテリアルグループの不備（3DS で面がどのグループにも属さない → 描かれない）や
 *    特異な行列、不正なインデックス、NaN 頂点があっても「面はすべて描かれ、解析（BVH）にも乗る」。
 *  - 1 つのオブジェクトの中でマテリアルが分かれているとき（壁とガラスが 1 つのメッシュ）は、マテリアルごとに別のメッシュに分ける
 *    （名前は同じオブジェクト名）。3DS は面ごとのマテリアル（MSH_MAT_GROUP の面の番号）をそのまま使う
 *    （TDSLoader は面の番号が連続している前提でまとめるので、飛び飛びの番号だと壁とガラスが入れ替わる）。
 *  - 元のマテリアルは色・不透明度・名前だけ userData に残し（origColor / origOpacity / materialName）、表示時に
 *    MeshStandardMaterial（白モデル／元の色）に差し替える。
 *  - ガラス（glass.ts の見分け。透けている・名前）は日が通る: 影を落とさず、日当たりの計算の光線も通す（noShadow）。
 *    枠・方立・壁は止める。3DS の名前（Shift_JIS）は読み直してから見分ける。手での指定は placement.glassOverrides。
 */
import * as THREE from 'three';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { convexHull } from '../sun/align';
import { localToEN, plateOutline, sectionOutline } from './alignment';
import type { EN, ImportedModel, LengthUnit, ModelFormat, ModelObjectInfo, ModelPlacement, UpAxis } from './types';
import { UNIT_METERS } from './types';
import { skirtMesh } from '../sun/foundationSkirt';
import { decodeModelName, glassPartKey, isGlassPart, setGlass } from './glass';

export const ACCEPT_EXT = ['3ds', 'obj', 'stl', 'glb', 'gltf', 'fbx'];

/** 1×1 の白 PNG。テクスチャの参照先をすべてここに向ける（何も取得しない） */
const WHITE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

/** 建物以外（地面・敷地・ダミー・カメラ・ライト）と見なすオブジェクト名（名前の先頭で判定。skylight・Ground floor・Site_wall・Landing などは建物） */
const NON_BUILDING_RE = /^(ground|site|lot|parcel|land|terrain|plane|dummy|camera|light)(?![a-z])|^(地盤|敷地|地面)/i;
/** 名前に含まれていれば建物の部位とみなし、NON_BUILDING_RE に当たっても除外しない */
const BUILDING_PART_RE = /floor|wall|roof|window|door|slab|stair|balcony|壁|床|屋根|窓|扉|階段/i;
/** 床の名前（形が「底の大きく薄い板」でも地面にしない） */
const FLOOR_NAME_RE = /floor|床|フロア/i;
/** 敷地（site / lot / parcel / land / 敷地）のオブジェクト名か。Site_wall・Landing・landscape_fence などは建物の部位なので敷地ではない */
export function isSiteObjectName(name: string): boolean {
  return /^(site|lot|parcel|land)(?![a-z])|^敷地/i.test(name) && !BUILDING_PART_RE.test(name);
}
/** 外形（壁の高さ帯）の既定の切り出し範囲: 底面から 0.3 m 〜 min(2.0 m, 高さの 60 %) */
export const WALL_SLICE = { yMin: 0.3, yMax: 2.0, heightRatio: 0.6 } as const;
/** 名前の無いオブジェクトのまとめ名 */
const UNNAMED = '(名前なし)';

/** 白モデルの色 */
const WHITE_COLOR = '#f2f0ea';
/** 白モデルのガラスの色（少し青みの灰色・半透明） */
const WHITE_GLASS_COLOR = '#dfe6ea';

/** 焼き込んだメッシュの userData */
export interface BakedMeshData {
  /** 元のマテリアルの色（複数なら最初の黒でない色。無ければ白） */
  origColor: THREE.Color;
  /** 元の不透明度（0..1） */
  origOpacity: number;
  /** ガラス（glass.ts の見分け: 透けている・名前）。日が通る（影を落とさない） */
  glass: boolean;
  /** 日当たりの計算の光線を通す印。glass と同じ */
  noShadow: boolean;
  /** 元のマテリアル名（3DS の Shift_JIS は読み直したもの）。ガラスの見分けと、手での指定の鍵に使う */
  materialName: string;
  /** 1 つのオブジェクトをマテリアルごとに分けた部品（ガラスの見分けにオブジェクト名を使わない） */
  splitPart?: boolean;
}

/** ファイル名から形式を判定（対応外は null）。.gltf は 'glb' として扱う */
export function detectFormat(name: string): ModelFormat | null {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === '3ds') return '3ds';
  if (ext === 'obj') return 'obj';
  if (ext === 'stl') return 'stl';
  if (ext === 'glb' || ext === 'gltf') return 'glb';
  if (ext === 'fbx') return 'fbx';
  return null;
}

/** 3DS の先頭識別子（M3DMAGIC 0x4D4D、リトルエンディアン）か */
export function is3dsBuffer(data: ArrayBuffer): boolean {
  if (data.byteLength < 6) return false;
  return new DataView(data).getUint16(0, true) === 0x4d4d;
}

/**
 * ファイルを読み込む。テクスチャは読まない（参照先が無いことが多い）。
 * 読み込み後に、面の無いオブジェクトを除き、法線が無ければ計算し、三角形数と bbox を数える。
 * 単位は guessUnit、上方向は guessUpAxis で推定（3DS の既定は Z-up）。
 */
export async function importModelFile(file: { name: string; data: ArrayBuffer }): Promise<ImportedModel> {
  const format = detectFormat(file.name);
  if (!format) throw new Error(`対応していない形式です（${ACCEPT_EXT.map((e) => '.' + e).join(' / ')}）: ${file.name}`);
  if (!(file.data instanceof ArrayBuffer) || file.data.byteLength === 0) throw new Error('ファイルが空です');
  if (format === '3ds' && !is3dsBuffer(file.data)) throw new Error('3DS 形式のファイルではないようです（先頭の識別子が 4D4D ではありません）');

  const notes: string[] = [];
  let root: THREE.Object3D;
  try {
    root = await parseModel(format, file.name, file.data, notes);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`${format.toUpperCase()} の読み込みに失敗しました: ${msg}`);
  }

  const { raw, dropped } = bakeObject(root, format);
  if (dropped > 0) notes.push(`不正な三角形（NaN・範囲外のインデックス）を ${dropped} 個除きました`);
  if (raw.children.length === 0) throw new Error('面（三角形）を持つオブジェクトが見つかりませんでした');

  // オブジェクト一覧と bbox。上方向の推定 → 地面の板などの自動除外 → 建物だけの bbox → 上方向を再確認
  const boxAll = boxOfMeshes(raw.children as THREE.Mesh[]);
  let up = guessUpAxis(format, boxAll);
  let objects = describeObjects(raw, up);
  let rawBox = boxOfObjects(raw, objects);
  const up2 = guessUpAxis(format, rawBox);
  if (up2 !== up) {
    up = up2;
    objects = describeObjects(raw, up);
    rawBox = boxOfObjects(raw, objects);
  }
  const triangles = objects.reduce((s, o) => s + o.triangles, 0);
  const hidden = objects.filter((o) => o.autoHidden);
  if (hidden.length) notes.push(`建物以外と判定して除外: ${hidden.map((o) => o.name).join(', ')}（オブジェクト一覧で戻せます）`);
  const glassCount = raw.children.filter((m) => (m.userData as BakedMeshData).glass).length;
  if (glassCount) notes.push(`ガラスと判定した部分（日が通る・影を落とさない）: ${glassCount} 個`);

  return {
    name: file.name,
    format,
    data: file.data,
    raw,
    rawBox,
    triangles,
    objects,
    guessedUnit: guessUnit(rawBox, up),
    guessedUp: up,
    notes,
  };
}

// ---------------------------------------------------------------------------
// 形式ごとの読み込み（テクスチャ無し）
// ---------------------------------------------------------------------------

/** すべての URL（または画像らしい URL）を白 PNG に向ける LoadingManager */
function quietManager(all: boolean): THREE.LoadingManager {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (all) return WHITE_PNG;
    // GLB/FBX: 画像だけ差し替える（.gltf の外部 .bin などはそのまま）
    if (/^blob:/.test(url) || /\.(png|jpe?g|webp|gif|bmp|tga|tiff?|dds|ktx2?|psd|exr|hdr)(\?.*)?$/i.test(url)) return WHITE_PNG;
    return url;
  });
  return manager;
}

async function parseModel(format: ModelFormat, name: string, data: ArrayBuffer, notes: string[]): Promise<THREE.Object3D> {
  switch (format) {
    case '3ds': {
      const prepared = prepare3ds(data, notes);
      const loader = new TDSLoader(quietManager(true));
      // テクスチャのチャンク（MAT_TEXMAP 等）は読まない。親チャンクの読み進めはチャンク長で行われるので、
      // 中身を読まなくても次のチャンクに正しく進む（Chunk.readChunk が position += next.size する）
      (loader as unknown as { readMap: () => null }).readMap = () => null;
      recordFaceGroups(loader);
      return loader.parse(prepared, '');
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const text = new TextDecoder('utf-8').decode(new Uint8Array(data));
      // .mtl は読まない（色は MTL が無ければ白）
      return new OBJLoader(quietManager(true)).parse(text);
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const geo = new STLLoader(quietManager(true)).parse(data);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
      mesh.name = name.replace(/\.[^.]+$/, '');
      return mesh;
    }
    case 'glb': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader(quietManager(false));
      if (!/^glTF/.test(new TextDecoder().decode(new Uint8Array(data, 0, Math.min(4, data.byteLength))))) {
        // .gltf（JSON）。外部ファイル（.bin）を参照していると読めない
        const json = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(data)));
        const ext = (json.buffers ?? []).some((b: { uri?: string }) => typeof b.uri === 'string' && !/^data:/.test(b.uri));
        if (ext) throw new Error('外部の .bin を参照する .gltf は読み込めません。.glb（1 ファイル）で保存してください');
      }
      const gltf = await loader.parseAsync(data, '');
      notes.push('GLB のテクスチャは使いません（色のみ）');
      return gltf.scene;
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      const root = new FBXLoader(quietManager(false)).parse(data, '');
      notes.push('FBX のテクスチャ・アニメーションは使いません');
      return root;
    }
  }
}

/** 面ごとのマテリアル（1 つのメッシュの中の、同じマテリアルの面の番号） */
export interface FaceGroup {
  material: THREE.Material | null;
  /** 面（三角形）の番号。連続していなくてよい */
  faces: number[];
}

interface TdsChunk {
  id: number;
  endOfChunk: boolean;
  readWord(): number;
  readChunk(): TdsChunk | null;
}

/**
 * TDSLoader の面の読み込みを差し替えて、面ごとのマテリアル（MSH_MAT_GROUP の面の番号）を mesh.userData.faceGroups に残す。
 * 元の実装は「面の番号はグループごとに連続している」前提で geometry.groups を作るので、壁とガラスの面が交互に並ぶデータでは
 * 壁の面がガラスのマテリアルに、ガラスの面が壁のマテリアルになる（ガラスが光を止め、壁が透ける）
 */
function recordFaceGroups(loader: TDSLoader): void {
  const l = loader as unknown as {
    materials: Record<string, THREE.Material>;
    readMaterialGroup(c: TdsChunk): { name: string; index: number[] };
    readFaceArray(chunk: TdsChunk, mesh: THREE.Mesh): void;
  };
  l.readFaceArray = function (chunk, mesh) {
    const faces = chunk.readWord();
    const index: number[] = [];
    for (let i = 0; i < faces; i++) {
      index.push(chunk.readWord(), chunk.readWord(), chunk.readWord());
      chunk.readWord(); // 辺の表示フラグ
    }
    mesh.geometry.setIndex(index);
    const groups: FaceGroup[] = [];
    while (!chunk.endOfChunk) {
      const sub = chunk.readChunk();
      if (!sub) break;
      if (sub.id !== C3DS.MSH_MAT_GROUP) continue;
      const g = this.readMaterialGroup(sub);
      groups.push({ material: this.materials[g.name] ?? null, faces: g.index });
    }
    mesh.userData.faceGroups = groups;
    // 表示・判定は焼き込み（bakeObject）が面ごとに行う。ここでは最初のマテリアルを持たせておくだけ
    const first = groups.find((g) => g.material)?.material;
    if (first) mesh.material = first;
  };
}

// ---------------------------------------------------------------------------
// 3DS の前処理（TDSLoader が固まる・形が壊れるデータへの備え）
// ---------------------------------------------------------------------------

const C3DS = {
  MAIN: 0x4d4d,
  MLIB: 0x3daa,
  CMAGIC: 0xc23d,
  MDATA: 0x3d3d,
  NAMED_OBJECT: 0x4000,
  N_TRI_OBJECT: 0x4100,
  FACE_ARRAY: 0x4120,
  MSH_MAT_GROUP: 0x4130,
  MESH_MATRIX: 0x4160,
  MAT_ENTRY: 0xafff,
  MAT_TEXMAP: 0xa200,
  MAT_SPECMAP: 0xa204,
  MAT_OPACMAP: 0xa210,
  MAT_BUMPMAP: 0xa230,
} as const;

/**
 * 3DS のチャンク構造を TDSLoader と同じ順路で歩き、
 *  - 長さ 0 のチャンク（TDSLoader の readChunk が無限ループになる）→ エラー
 *  - ファイル末尾を超えるチャンク → 読める範囲だけ（注意を残す）
 *  - 特異な MESH_MATRIX（全部 0 など。TDSLoader は逆行列を掛けるので頂点がすべて 0 になる）→ 単位行列に書き換える
 * 書き換えるため、複製したバッファを返す。
 */
export function prepare3ds(src: ArrayBuffer, notes: string[]): ArrayBuffer {
  const buf = src.slice(0);
  const dv = new DataView(buf);
  let singular = 0;
  let textures = 0;
  let truncated = false;

  const skipString = (pos: number, end: number): number => {
    while (pos < end && dv.getUint8(pos) !== 0) pos++;
    return Math.min(pos + 1, end);
  };

  const walk = (start: number, end: number, depth: number) => {
    let pos = start;
    while (pos + 6 <= end) {
      const id = dv.getUint16(pos, true);
      const size = dv.getUint32(pos + 2, true);
      if (size < 6) throw new Error('3DS ファイルの構造が壊れています（長さ 0 のチャンク）');
      let cend = pos + size;
      if (cend > end) {
        truncated = true;
        if (depth > 0) break;
        cend = end; // 先頭チャンクの長さがファイルより大きい（切れたファイル）: 読める範囲だけ
      }
      const body = pos + 6;
      switch (id) {
        case C3DS.MAIN:
        case C3DS.MLIB:
        case C3DS.CMAGIC:
        case C3DS.MDATA:
        case C3DS.N_TRI_OBJECT:
        case C3DS.MAT_ENTRY:
          walk(body, cend, depth + 1);
          break;
        case C3DS.NAMED_OBJECT:
          walk(skipString(body, cend), cend, depth + 1);
          break;
        case C3DS.FACE_ARRAY: {
          if (body + 2 <= cend) {
            const faces = dv.getUint16(body, true);
            walk(body + 2 + faces * 8, cend, depth + 1);
          }
          break;
        }
        case C3DS.MESH_MATRIX: {
          if (body + 48 <= cend) {
            const v: number[] = [];
            for (let i = 0; i < 12; i++) v.push(dv.getFloat32(body + i * 4, true));
            const det = v[0] * (v[4] * v[8] - v[5] * v[7]) - v[1] * (v[3] * v[8] - v[5] * v[6]) + v[2] * (v[3] * v[7] - v[4] * v[6]);
            const n0 = Math.hypot(v[0], v[1], v[2]);
            const n1 = Math.hypot(v[3], v[4], v[5]);
            const n2 = Math.hypot(v[6], v[7], v[8]);
            if (!Number.isFinite(det) || Math.abs(det) <= 1e-10 * Math.max(n0 * n1 * n2, 1e-30)) {
              const ident = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
              for (let i = 0; i < 12; i++) dv.setFloat32(body + i * 4, ident[i], true);
              singular++;
            }
          }
          break;
        }
        case C3DS.MAT_TEXMAP:
        case C3DS.MAT_SPECMAP:
        case C3DS.MAT_OPACMAP:
        case C3DS.MAT_BUMPMAP:
          textures++;
          break;
      }
      pos = cend;
    }
  };
  walk(0, buf.byteLength, 0);

  if (textures) notes.push(`3DS のテクスチャ（${textures} 枚）は読み込みません（色のみ）`);
  if (singular) notes.push(`特異な変換行列（MESH_MATRIX）を ${singular} 個補正しました`);
  if (truncated) notes.push('ファイル末尾が切れているため、読める範囲だけ読み込みました');
  return buf;
}

// ---------------------------------------------------------------------------
// 焼き込み（bake）: ワールド行列 → 頂点、非インデックス、フラット法線、位置のみ
// ---------------------------------------------------------------------------

const TEXTURE_KEYS = ['map', 'alphaMap', 'bumpMap', 'specularMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'lightMap', 'displacementMap', 'envMap'] as const;

/**
 * マテリアル（配列も可）から色・不透明度・ガラス判定を取り出し、テクスチャを捨てる。
 * 3DS のマテリアル名（Shift_JIS が 1 バイト = 1 文字で読まれている）は読み直す。ガラスの見分けは glass.ts（マテリアル優先）
 */
function materialInfo(material: THREE.Material | THREE.Material[], meshName: string, format: ModelFormat | null, splitPart = false): BakedMeshData {
  const mats = (Array.isArray(material) ? material : [material]).filter((m): m is THREE.Material => !!m);
  let color: THREE.Color | null = null;
  let opacity = 1;
  for (const m of mats) {
    const c = (m as THREE.MeshStandardMaterial).color;
    if (!color && c && c.isColor && c.r + c.g + c.b > 0.02) {
      color = c.clone();
      // 3DS / OBJ(MTL) の 8bit 色は sRGB。ローダーはそのまま作業色空間（リニア）に入れるので変換する
      if (format === '3ds' || format === 'obj') color.convertSRGBToLinear();
    }
    if (typeof m.opacity === 'number' && (m.transparent || m.opacity < 1)) opacity = Math.min(opacity, m.opacity);
    const tr = (m as THREE.MeshPhysicalMaterial).transmission;
    if (typeof tr === 'number' && tr > 0.5) opacity = Math.min(opacity, 0.3);
    for (const k of TEXTURE_KEYS) {
      const t = (m as unknown as Record<string, THREE.Texture | null>)[k];
      if (t && (t as THREE.Texture).isTexture) {
        t.dispose();
        (m as unknown as Record<string, THREE.Texture | null>)[k] = null;
      }
    }
  }
  opacity = Math.max(0, Math.min(1, opacity));
  const names = mats.map((m) => (format === '3ds' ? decodeModelName(m.name) : m.name)).filter(Boolean);
  // ガラスは日が通る（2026-12 の見直し）。以前は「窓から入った光が建物の外に抜けて地面を照らすことはない」として
  // ガラスにも影を落とさせていたが、窓から日が入らない・独立壁の窓の向こうに日が落ちない絵と計算になっていた。
  // マテリアルごとに分けた部品は、マテリアルだけで決める（「窓」というオブジェクトの中の枠まで日が通らないように）
  const glass = isGlassPart(splitPart ? '' : meshName, names, opacity);
  const info: BakedMeshData = {
    origColor: color ?? new THREE.Color(1, 1, 1),
    origOpacity: opacity,
    glass,
    noShadow: glass,
    materialName: names.join(', '),
  };
  if (splitPart) info.splitPart = true;
  return info;
}

/**
 * メッシュの三角形をワールド座標に変換して、位置だけの非インデックス配列にする。
 * 不正なインデックス・非有限の座標を含む三角形は除く。flip なら頂点 1,2 を入れ替えて面の向きを反転する。
 * tris: 焼き込む三角形の番号（省略時はすべて。マテリアルごとに分けるときに使う）
 * 戻り値: [位置配列, 除いた三角形数]
 */
function bakeTriangles(geo: THREE.BufferGeometry, M: THREE.Matrix4, flip: boolean, tris?: ArrayLike<number>): [Float32Array, number] {
  const pos = geo.getAttribute('position');
  if (!pos || pos.itemSize < 3 || pos.count < 3) return [new Float32Array(0), 0];
  const idx = geo.index;
  const n = pos.count;
  const triAll = idx ? Math.floor(idx.count / 3) : Math.floor(n / 3);
  const triCount = tris ? tris.length : triAll;
  const out = new Float32Array(triCount * 9);
  const v = new THREE.Vector3();
  let w = 0;
  let bad = 0;
  for (let k = 0; k < triCount; k++) {
    const t = tris ? tris[k] : k;
    if (!(t >= 0 && t < triAll)) {
      bad++;
      continue;
    }
    let a: number, b: number, c: number;
    if (idx) {
      a = idx.getX(t * 3);
      b = idx.getX(t * 3 + 1);
      c = idx.getX(t * 3 + 2);
    } else {
      a = t * 3;
      b = a + 1;
      c = a + 2;
    }
    if (flip) {
      const tmp = b;
      b = c;
      c = tmp;
    }
    if (!(a >= 0 && a < n && b >= 0 && b < n && c >= 0 && c < n)) {
      bad++;
      continue;
    }
    const base = w;
    let ok = true;
    for (const i of [a, b, c]) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
        ok = false;
        break;
      }
      v.applyMatrix4(M);
      out[w++] = v.x;
      out[w++] = v.y;
      out[w++] = v.z;
    }
    if (!ok) {
      w = base;
      bad++;
    }
  }
  return [w === out.length ? out : out.slice(0, w), bad];
}

/**
 * 1 つのメッシュを、マテリアルごとの部品（三角形の番号の集まり）に分ける。
 *  - 3DS: 読み込み時に残した面ごとのマテリアル（userData.faceGroups）。どのグループにも入らない面は「マテリアルなし」の部品
 *  - それ以外: マテリアルが配列で geometry.groups があれば、そのグループごと
 *  - 分かれていなければ null（メッシュ全体を 1 つの部品として焼き込む）
 */
function splitByMaterial(mesh: THREE.Mesh): { material: THREE.Material | THREE.Material[]; tris: number[] }[] | null {
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position');
  const triAll = pos ? (geo.index ? Math.floor(geo.index.count / 3) : Math.floor(pos.count / 3)) : 0;
  const fg = mesh.userData.faceGroups as FaceGroup[] | undefined;
  const byMat = new Map<THREE.Material | null, number[]>();
  const push = (m: THREE.Material | null, t: number) => {
    const l = byMat.get(m);
    if (l) l.push(t);
    else byMat.set(m, [t]);
  };
  if (Array.isArray(fg) && fg.length) {
    const seen = new Uint8Array(triAll);
    for (const g of fg)
      for (const t of g.faces)
        if (t >= 0 && t < triAll && !seen[t]) {
          seen[t] = 1;
          push(g.material, t);
        }
    for (let t = 0; t < triAll; t++) if (!seen[t]) push(null, t);
  } else if (Array.isArray(mesh.material) && geo.groups.length) {
    const mats = mesh.material;
    const seen = new Uint8Array(triAll);
    for (const g of geo.groups) {
      const m = mats[g.materialIndex ?? 0] ?? null;
      const t0 = Math.floor(g.start / 3);
      const t1 = Math.min(triAll, Math.floor((g.start + (Number.isFinite(g.count) ? g.count : triAll * 3)) / 3));
      for (let t = t0; t < t1; t++)
        if (!seen[t]) {
          seen[t] = 1;
          push(m, t);
        }
    }
    for (let t = 0; t < triAll; t++) if (!seen[t]) push(null, t);
  } else return null;
  if (byMat.size <= 1) {
    // 1 つのマテリアルだけ: 分けない（そのマテリアルで全体を焼き込む）
    const only = [...byMat.keys()][0];
    return only ? [{ material: only, tris: [...byMat.values()][0] }] : null;
  }
  return [...byMat.entries()].map(([m, tris]) => ({ material: m ?? [], tris }));
}

/**
 * 読み込んだ Object3D の全メッシュを焼き込み、平らな raw グループ（各メッシュは単位変換）にする。
 * メッシュ名（オブジェクト名）と元の色・不透明度・ガラス判定を userData（BakedMeshData）に残す。
 * 1 つのメッシュの中でマテリアルが分かれていれば、マテリアルごとに別のメッシュにする（名前は同じ。壁とガラスを分ける）。
 * 線・点・面の無いジオメトリは除く。ワールド行列の行列式が 0 なら単位行列扱い、負なら面の向きを直す。
 * 元のジオメトリ・マテリアルは破棄する（root は使えなくなる）。
 */
export function bakeObject(root: THREE.Object3D, format: ModelFormat | null = null): { raw: THREE.Group; dropped: number } {
  root.updateMatrixWorld(true);
  const raw = new THREE.Group();
  raw.name = 'raw';
  let dropped = 0;
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry) meshes.push(m);
  });
  const used = new Set<THREE.Material>();
  for (const mesh of meshes) {
    let M = mesh.matrixWorld;
    let det = M.determinant();
    if (!Number.isFinite(det) || det === 0) {
      M = new THREE.Matrix4();
      det = 1;
    }
    const rawName = mesh.name || mesh.parent?.name || '';
    // 3DS の名前（Shift_JIS が 1 バイト = 1 文字で読まれている）を読み直す
    const name = format === '3ds' ? decodeModelName(rawName) : rawName;
    const parts = splitByMaterial(mesh) ?? [{ material: mesh.material, tris: undefined as number[] | undefined }];
    for (const part of parts) {
      const [positions, bad] = bakeTriangles(mesh.geometry, M, det < 0, part.tris);
      dropped += bad;
      const info = materialInfo(part.material, name, format, parts.length > 1);
      for (const mt of Array.isArray(part.material) ? part.material : [part.material]) if (mt) used.add(mt);
      if (positions.length < 9) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.computeVertexNormals(); // 非インデックスなのでフラット法線
      geo.computeBoundingBox();
      const baked = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: WHITE_COLOR }));
      baked.name = name || UNNAMED;
      baked.userData = info;
      raw.add(baked);
    }
    // 元のジオメトリ・マテリアルは不要（ローダーの出力は捨てる）
    mesh.geometry.dispose();
    for (const mt of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (mt) used.add(mt);
  }
  for (const mt of used) mt.dispose();
  raw.updateMatrixWorld(true);
  return { raw, dropped };
}

function boxOfMeshes(meshes: THREE.Mesh[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const m of meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox!);
  }
  return box;
}

/** 名前ごとにまとめたオブジェクト一覧。地面の板など建物以外を自動判定する */
export function describeObjects(raw: THREE.Object3D, up: UpAxis): ModelObjectInfo[] {
  const acc = new Map<string, { box: THREE.Box3; triangles: number }>();
  for (const o of raw.children) {
    const m = o as THREE.Mesh;
    if (!m.isMesh) continue;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    const tri = Math.floor(m.geometry.getAttribute('position').count / 3);
    const e = acc.get(m.name);
    if (e) {
      e.box.union(m.geometry.boundingBox!);
      e.triangles += tri;
    } else acc.set(m.name, { box: m.geometry.boundingBox!.clone(), triangles: tri });
  }
  const [h0, h1, upIdx] = up === 'z' ? [0, 1, 2] : [0, 2, 1];
  // モデル全体の底と高さ（薄い板が「底に敷かれた地面」か「屋根・床スラブ」かを見分ける）
  const all = new THREE.Box3();
  for (const e of acc.values()) all.union(e.box);
  const allMin = all.isEmpty() ? 0 : all.min.toArray()[upIdx];
  const allH = all.isEmpty() ? 0 : all.getSize(new THREE.Vector3()).toArray()[upIdx];
  const entries = [...acc.entries()].map(([name, e]) => {
    const s = e.box.getSize(new THREE.Vector3()).toArray() as [number, number, number];
    const footprint = s[h0] * s[h1];
    const extent = Math.max(s[h0], s[h1]);
    const height = s[upIdx];
    return { name, e, s, footprint, extent, height };
  });
  // 足跡の中央値（下側）。これの 4 倍より大きく、かつ薄い板なら地面・敷地と見なす
  const sorted = entries.map((x) => x.footprint).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
  return entries.map(({ name, e, s, footprint, extent, height }) => {
    let reason: string | undefined;
    const bottom = e.box.min.toArray()[upIdx];
    const atBottom = bottom <= allMin + 0.05 * allH;
    if (NON_BUILDING_RE.test(name) && !BUILDING_PART_RE.test(name)) reason = '名前から地面・敷地・ダミーなどと判定';
    // 「床」「floor」と名の付く板は建物の床（地面にしない。隠すと、窓から入った日の落ちる床が無くなる）
    else if (footprint > 4 * median && height < 0.02 * extent && atBottom && !FLOOR_NAME_RE.test(name)) reason = '底に敷かれた大きく薄い板（地面・敷地）と判定';
    const info: ModelObjectInfo = { name, triangles: e.triangles, size: s, autoHidden: !!reason };
    if (reason) info.reason = reason;
    return info;
  });
}

/** autoHidden でないオブジェクトの bbox（すべて autoHidden なら全体） */
function boxOfObjects(raw: THREE.Object3D, objects: ModelObjectInfo[]): THREE.Box3 {
  const hidden = new Set(objects.filter((o) => o.autoHidden).map((o) => o.name));
  const meshes = raw.children.filter((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh[];
  const kept = meshes.filter((m) => !hidden.has(m.name));
  return boxOfMeshes(kept.length ? kept : meshes);
}

// ---------------------------------------------------------------------------
// 単位・上方向の推定
// ---------------------------------------------------------------------------

/**
 * 寸法から単位を推定: 水平の長辺 L（元の単位）が
 *   L > 1500 → 'mm'、150 < L ≤ 1500 → 'cm'、L ≤ 150 → 'm'
 * （住宅の長辺 5〜30 m を想定。インチ・フィートは自動では選ばない）
 */
export function guessUnit(rawBox: THREE.Box3, upAxis: UpAxis): LengthUnit {
  if (rawBox.isEmpty()) return 'mm';
  const s = rawBox.getSize(new THREE.Vector3());
  const L = upAxis === 'z' ? Math.max(s.x, s.y) : Math.max(s.x, s.z);
  if (L > 1500) return 'mm';
  if (L > 150) return 'cm';
  return 'm';
}

/**
 * 上方向の推定: 形式の既定（3DS/OBJ/STL は 'z'、GLB/FBX は 'y'）を使う。
 * ただし bbox が強く矛盾するとき（既定の上軸の長さが 3 軸で最大で、もう一方の候補軸が最小、かつ比が 1.5 倍超）は、
 * 「建物は高さより幅が大きいことが多い」として最も薄い候補軸を上にする。
 * （住宅を想定した簡単な規則。塔のような建物では UI で切り替える）
 */
export function guessUpAxis(format: ModelFormat, rawBox: THREE.Box3): UpAxis {
  const def: UpAxis = format === 'glb' || format === 'fbx' ? 'y' : 'z';
  // 3DS は形式として Z-up（3ds Max）。狭小住宅など「高さ > 幅」でも寸法から向きを変えない
  if (format === '3ds' || rawBox.isEmpty()) return def;
  const s = rawBox.getSize(new THREE.Vector3());
  const other: UpAxis = def === 'z' ? 'y' : 'z';
  const sDef = def === 'z' ? s.z : s.y;
  const sOther = other === 'z' ? s.z : s.y;
  // 既定の上方向の長さが他の 2 軸より極端に大きい（塔のように細長い）ときだけ、横倒しと見なして切り替える
  if (sOther > 0 && sDef > 3 * sOther && sDef > 1.5 * s.x) return other;
  return def;
}

/** 1 モデル単位の長さ (m) */
export function unitScale(p: Pick<ModelPlacement, 'unit' | 'customScale'>): number {
  if (p.unit === 'custom') return Number.isFinite(p.customScale) && p.customScale > 0 ? p.customScale : 1;
  return UNIT_METERS[p.unit] ?? 1;
}

// ---------------------------------------------------------------------------
// 表示用マテリアル
// ---------------------------------------------------------------------------

/** 焼き込んだメッシュの userData から表示用マテリアルを作る */
function makeMaterial(ud: Partial<BakedMeshData>, mode: 'white' | 'original'): THREE.MeshStandardMaterial {
  const glass = !!ud.glass;
  const original = mode === 'original' && ud.origColor instanceof THREE.Color;
  const color = original ? ud.origColor!.clone() : new THREE.Color(glass ? WHITE_GLASS_COLOR : WHITE_COLOR);
  const m = new THREE.MeshStandardMaterial({ color, roughness: glass ? 0.25 : 0.9, metalness: 0, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide });
  m.name = `${mode}${glass ? '-glass' : ''}`;
  if (glass) {
    m.transparent = true;
    m.opacity = original ? 0.35 : 0.45;
    m.depthWrite = false;
  } else if (original && typeof ud.origOpacity === 'number' && ud.origOpacity < 1) {
    m.transparent = true;
    m.opacity = Math.max(0.1, ud.origOpacity);
  }
  return m;
}

/** 白モデル／元の色の切替（全メッシュの material を差し替える。古い material は破棄） */
export function applyAppearance(root: THREE.Object3D, mode: 'white' | 'original'): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const old = m.material;
    m.material = makeMaterial(m.userData as Partial<BakedMeshData>, mode);
    for (const mt of Array.isArray(old) ? old : [old]) mt?.dispose();
    // ガラスは日が通る（影を落とさない・解析の光線も通す）。枠・壁は影を落とす
    setGlass(m, !!m.userData.glass);
  });
}

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

/**
 * 正規化の行列（単位 → m、鏡像なら x 反転、Z-up → Y-up）: raw の座標 → 水平中心を合わせる前の pivot ローカル。
 * PlacedModel.rebuild() の inner と同じ値（外形・敷地オブジェクトの計算で同じ変換を使うために共有する）
 */
export function innerMatrix(p: Pick<ModelPlacement, 'unit' | 'customScale' | 'upAxis' | 'mirror'>): THREE.Matrix4 {
  const s = unitScale(p);
  return new THREE.Matrix4().compose(new THREE.Vector3(), new THREE.Quaternion().setFromEuler(new THREE.Euler(p.upAxis === 'z' ? -Math.PI / 2 : 0, 0, 0)), new THREE.Vector3(p.mirror ? -s : s, s, s));
}

/**
 * 中心合わせの平行移動: 読み込み時に建物と判定したオブジェクト全体（model.rawBox）を inner で変換した箱の
 * 水平中心を 0、底面を y = 0 に。rawBox が空なら fallback（表示中のオブジェクトの箱）で
 */
export function normalizeOffset(model: ImportedModel, inner: THREE.Matrix4, fallback?: THREE.Box3): THREE.Vector3 {
  const ref = model.rawBox.isEmpty() ? (fallback ?? new THREE.Box3(new THREE.Vector3(), new THREE.Vector3())) : model.rawBox.clone().applyMatrix4(inner);
  const c = ref.getCenter(new THREE.Vector3());
  return new THREE.Vector3(-c.x, -ref.min.y, -c.z);
}

/** 配置済みの建物。pivot をシーンの building グループに入れる */
export class PlacedModel {
  /**
   * 地形の高さ（ワールド x・z → y）。日照の周辺環境（environment.ts）が地形を読み込むと入れる。
   * 坂の土地で、建物の底より地面が低い所に土台（基礎・擁壁）を下ろすのに使う
   */
  static groundAt: ((x: number, z: number) => number) | null = null;
  private static live = new Set<PlacedModel>();
  /** 地形が変わったとき、置いてある建物の土台を作り直す */
  static refreshSkirts(): void {
    for (const p of PlacedModel.live) p.updateSkirt();
  }
  readonly pivot = new THREE.Group();
  /** 建物の足元の土台（pivot の子。applyTransform のたびに作り直す） */
  private skirt: THREE.Mesh | null = null;
  /** 正規化したモデル（pivot の子） */
  object: THREE.Group | null = null;
  /** 正規化後の大きさ (m): x=幅(東西・回転前), y=高さ, z=奥行(南北・回転前) */
  size = new THREE.Vector3();
  /** 正規化後の bbox（pivot のローカル: 水平中心 0、底面 y=0） */
  localBox = new THREE.Box3();

  /** 外形のキャッシュ（rebuild ごと）。キーは高さ帯、sig は配置のうち形に関わる部分 */
  private outlineCache = new Map<string, EN[]>();
  private outlineSig = '';
  private visiblePos: Float32Array | null = null;
  private siteCache: EN[] | null | undefined;
  /** siteCache が凸包への退避で埋まったか（siteOutlineLocal が決める。siteOutlineIsHull 用） */
  private siteIsHull = false;

  constructor(
    public model: ImportedModel,
    public placement: ModelPlacement,
  ) {
    this.pivot.name = 'building';
    PlacedModel.live.add(this);
    this.rebuild();
    this.applyTransform();
  }

  /** 土台を今の位置・高さ・地形で作り直す（地面が底より低い所だけ。平らなら作らない） */
  updateSkirt(): void {
    if (this.skirt) {
      this.skirt.removeFromParent();
      this.skirt.geometry.dispose();
      this.skirt = null;
    }
    const g = PlacedModel.groundAt;
    if (!g || this.localBox.isEmpty()) return;
    this.pivot.updateMatrixWorld(true);
    const ring = this.footprintWorld().map((v) => ({ x: v.x, z: v.y }));
    const bottom = new THREE.Vector3(0, this.localBox.min.y, 0).applyMatrix4(this.pivot.matrixWorld).y;
    const sk = skirtMesh(ring, bottom, g);
    if (!sk) return;
    sk.geometry.applyMatrix4(this.pivot.matrixWorld.clone().invert());
    this.skirt = sk;
    this.pivot.add(sk);
  }

  /** 単位・上方向・鏡像・表示が変わったとき: raw から作り直す（元のマテリアル色は保持） */
  rebuild(): void {
    this.clearObject();
    this.invalidateOutlines();
    const p = this.placement;
    const hidden = new Set(p.hiddenObjects ?? []);
    const object = new THREE.Group();
    object.name = 'model';
    const inner = new THREE.Group();
    inner.name = 'inner';
    for (const o of this.model.raw.children) {
      const src = o as THREE.Mesh;
      if (!src.isMesh || hidden.has(src.name)) continue;
      // ジオメトリは共有（model のもの）。マテリアルは applyAppearance で作る
      const m = new THREE.Mesh(src.geometry, src.material);
      m.name = src.name;
      m.userData = { ...src.userData };
      // ガラスの手での指定（この部分はガラス／壁）が最優先。無ければ読み込み時の見分け
      m.userData.autoGlass = !!src.userData.glass;
      const ov = p.glassOverrides?.[glassPartKey(m)];
      m.userData.glass = ov ? ov === 'glass' : !!src.userData.glass;
      inner.add(m);
    }
    applyAppearance(inner, p.appearance);
    const s = unitScale(p);
    // 鏡像は x を反転（DoubleSide なので面の向きは問題にならない）
    inner.scale.set(p.mirror ? -s : s, s, s);
    // Z-up → Y-up: (x,y,z) → (x,z,-y)。innerMatrix(p) と同じ変換
    inner.rotation.set(p.upAxis === 'z' ? -Math.PI / 2 : 0, 0, 0);
    object.add(inner);
    object.updateMatrixWorld(true);
    // 表示中のオブジェクトの bbox（寸法・足跡用）
    const box = new THREE.Box3().setFromObject(inner, true);
    if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0));
    // 中心合わせは「読み込み時に建物と判定したオブジェクト全体（model.rawBox）」で行う。
    // オブジェクトの表示/非表示を切り替えても建物の位置が動かないようにするため（足跡を航空写真に合わせた後にずれない）
    object.position.copy(normalizeOffset(this.model, inner.matrixWorld, box));
    object.updateMatrixWorld(true);
    this.localBox.copy(box).translate(object.position);
    this.localBox.getSize(this.size);
    this.object = object;
    this.pivot.add(object);
  }

  /**
   * ガラスの手での指定（placement.glassOverrides）が変わったとき: 表示中のメッシュのガラスの扱い（日が通るか・影）と
   * 見た目（半透明）を付け直す。形・位置は変わらない
   */
  refreshGlass(): void {
    if (!this.object) return;
    const ov = this.placement.glassOverrides;
    this.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mode = ov?.[glassPartKey(m)];
      m.userData.glass = mode ? mode === 'glass' : !!m.userData.autoGlass;
    });
    applyAppearance(this.object, this.placement.appearance);
  }

  /** 表示中の部品（メッシュ）のうち、ガラスとして扱っているものの数 */
  glassCount(): number {
    let n = 0;
    this.object?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.userData.glass) n++;
    });
    return n;
  }

  /** 向き・位置・高さだけが変わったとき */
  applyTransform(): void {
    const p = this.placement;
    this.pivot.position.set(p.offsetE, p.baseY, -p.offsetN);
    this.pivot.rotation.set(0, (-p.headingDeg * Math.PI) / 180, 0);
    this.pivot.updateMatrixWorld(true);
    this.updateSkirt();
  }

  /** 寸法 (m): w=東西（回転前）, d=南北（回転前）, h=高さ */
  dimensions(): { w: number; d: number; h: number } {
    return { w: this.size.x, d: this.size.z, h: this.size.y };
  }

  /** 足跡（ワールド XZ の四隅。回転・位置を適用済み）。南西→南東→北東→北西（上から見て反時計回り） */
  footprintWorld(): THREE.Vector2[] {
    this.pivot.updateMatrixWorld(true);
    const b = this.localBox;
    const corners = [
      [b.min.x, b.max.z],
      [b.max.x, b.max.z],
      [b.max.x, b.min.z],
      [b.min.x, b.min.z],
    ];
    return corners.map(([x, z]) => {
      const v = new THREE.Vector3(x, 0, z).applyMatrix4(this.pivot.matrixWorld);
      return new THREE.Vector2(v.x, v.z);
    });
  }

  /** 足跡（ピンからの東・北 m） */
  footprintEN(): { e: number; n: number }[] {
    return this.footprintWorld().map((v) => ({ e: v.x, n: -v.y }));
  }

  // ---- 外形（凸包） ----

  /** raw の頂点 → pivot ローカル（m・Y-up・水平中心 0・底面 y = 0）の行列。rebuild() が決めた中心合わせ込み */
  localMatrix(): THREE.Matrix4 {
    const o = this.object?.position ?? new THREE.Vector3();
    return new THREE.Matrix4().makeTranslation(o.x, o.y, o.z).multiply(innerMatrix(this.placement));
  }

  /** 配置のうち形に関わる部分（キャッシュの鍵） */
  private shapeSig(): string {
    const p = this.placement;
    return [p.unit, p.customScale, p.upAxis, p.mirror ? 1 : 0, ...(p.hiddenObjects ?? [])].join('\u0000');
  }

  private invalidateOutlines(): void {
    this.outlineCache.clear();
    this.visiblePos = null;
    this.siteCache = undefined;
    this.siteIsHull = false;
    this.outlineSig = this.shapeSig();
  }

  private ensureOutlineCache(): void {
    if (this.outlineSig !== this.shapeSig()) this.invalidateOutlines();
  }

  /** 名前が pred に合う raw メッシュの頂点をすべて pivot ローカルに変換して連結した配列（三角形ごとに 9 個） */
  private localPositions(pred: (m: THREE.Mesh) => boolean): Float32Array {
    const M = this.localMatrix();
    const meshes = this.model.raw.children.filter((o) => (o as THREE.Mesh).isMesh && pred(o as THREE.Mesh)) as THREE.Mesh[];
    let total = 0;
    for (const m of meshes) total += (m.geometry.getAttribute('position')?.count ?? 0) * 3;
    const out = new Float32Array(total);
    const v = new THREE.Vector3();
    let w = 0;
    for (const m of meshes) {
      const pos = m.geometry.getAttribute('position');
      if (!pos) continue;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(M);
        out[w++] = v.x;
        out[w++] = v.y;
        out[w++] = v.z;
      }
    }
    return out;
  }

  /**
   * 表示中のオブジェクトの外形（凸包、pivot ローカル EN: a = x, b = −z）。
   * 既定は壁の高さ帯 y ∈ [0.3 m, min(2.0 m, 高さの 60 %)] の水平断面（軒先を含まない壁の外形）。
   * {yMin: 0, yMax: Infinity} なら全高さ（軒先を含む、航空写真で見える外形）。帯に 3 点未満なら全頂点の凸包
   */
  outlineLocal(opts: { yMin?: number; yMax?: number } = {}): EN[] {
    this.ensureOutlineCache();
    const yMin = opts.yMin ?? WALL_SLICE.yMin;
    const yMax = Math.max(yMin, opts.yMax ?? Math.min(WALL_SLICE.yMax, WALL_SLICE.heightRatio * this.size.y));
    const key = `${yMin}|${yMax}`;
    const hit = this.outlineCache.get(key);
    if (hit) return hit;
    if (!this.visiblePos) {
      const hidden = new Set(this.placement.hiddenObjects ?? []);
      this.visiblePos = this.localPositions((m) => !hidden.has(m.name));
    }
    const out = sectionOutline(this.visiblePos, { yMin, yMax });
    this.outlineCache.set(key, out);
    return out;
  }

  /** 外形（ワールド EN: ピンからの東・北 m。方位・位置を適用済み） */
  outlineEN(opts: { yMin?: number; yMax?: number } = {}): EN[] {
    return this.outlineLocal(opts).map((q) => localToEN(this.placement, q));
  }

  /**
   * 3DS の敷地オブジェクト（site / lot / parcel / land / 敷地。非表示にしてあるもの）の外形（pivot ローカル EN）。
   * 板の天面の外周を境界辺から取るので旗竿地・L 字などの凹みも残る（plateOutline）。外周が取れない形（傾いた地面・
   * 接する 2 枚の板など）は凸包。表示している敷地は建物の一部として扱うので対象にしない。無ければ null
   */
  siteOutlineLocal(): EN[] | null {
    this.ensureOutlineCache();
    if (this.siteCache !== undefined) return this.siteCache;
    const hidden = new Set(this.placement.hiddenObjects ?? []);
    const pos = this.localPositions((m) => isSiteObjectName(m.name) && hidden.has(m.name));
    let outline: EN[] = [];
    let isHull = false;
    if (pos.length >= 9) {
      outline = plateOutline(pos) ?? [];
      if (outline.length < 3) {
        const pts: EN[] = [];
        for (let i = 0; i + 2 < pos.length; i += 3) pts.push({ e: pos[i], n: -pos[i + 2] });
        outline = convexHull(pts);
        isHull = true;
      }
    }
    this.siteCache = outline.length >= 3 ? outline : null;
    this.siteIsHull = isHull;
    return this.siteCache;
  }

  /**
   * 敷地オブジェクトの外形が凸包でしか取れなかった（凹みのある敷地では残差が大きめに出る）か。敷地オブジェクトが無ければ false。
   * siteOutlineLocal と同じキャッシュ（rebuild ごと）なので、表示の更新のたびに呼んでも頂点を読み直さない
   */
  siteOutlineIsHull(): boolean {
    return this.siteOutlineLocal() != null && this.siteIsHull;
  }

  /** ワールド bbox（配置後） */
  worldBox(): THREE.Box3 {
    this.pivot.updateMatrixWorld(true);
    // 建物だけ（足元の土台は含めない: 建物の中心・底面の高さ・影の範囲がずれないように）
    const box = new THREE.Box3().setFromObject(this.object ?? this.pivot, true);
    if (box.isEmpty()) box.setFromCenterAndSize(this.pivot.getWorldPosition(new THREE.Vector3()), new THREE.Vector3());
    return box;
  }

  private clearObject() {
    if (!this.object) return;
    this.pivot.remove(this.object);
    // 作ったマテリアルだけ破棄（ジオメトリは model.raw のもの）
    this.object.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      for (const mt of Array.isArray(m.material) ? m.material : [m.material]) mt?.dispose();
    });
    this.object = null;
  }

  dispose(): void {
    PlacedModel.live.delete(this);
    this.clearObject();
    this.pivot.removeFromParent();
  }
}

// ---------------------------------------------------------------------------
// サンプル
// ---------------------------------------------------------------------------

/** base64 テキスト → ArrayBuffer */
export function base64ToArrayBuffer(text: string): ArrayBuffer {
  const bin = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/**
 * 同梱のサンプル（public/samples）を読み込む。
 * バイナリを配信しない公開先では `url + '.txt'`（base64 の写し。vite.config.ts が build 時に作る）から読む。
 * どちらも取れない（オフライン・SPA の書き換えで HTML が返る・base64 が壊れている）ときは、ブラウザの英語の例外ではなく
 * 日本語の説明で失敗する（UI がそのままトーストに出す）
 */
export async function loadSampleModel(path: string): Promise<ImportedModel> {
  const base = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
  const url = new URL(path, base).toString();
  const name = decodeURIComponent(path.split(/[?#]/)[0].split('/').pop() || path);
  const format = detectFormat(name);
  const looksRight = (buf: ArrayBuffer) => buf.byteLength > 0 && (format !== '3ds' || is3dsBuffer(buf));
  let data: ArrayBuffer | null = null;
  try {
    const res = await fetch(url);
    const ct = res.headers.get('content-type') || '';
    if (res.ok && !/text\/html|text\/plain|application\/json/i.test(ct)) {
      const buf = await res.arrayBuffer();
      // 中身も確認（3DS は先頭 4D4D）。HTML のエラーページなどが返る公開先への備え
      if (looksRight(buf)) data = buf;
    }
  } catch {
    data = null;
  }
  if (!data) {
    let text: string;
    try {
      const res = await fetch(url + '.txt');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (/text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('HTML が返されました');
      text = await res.text();
    } catch (e) {
      const why = e instanceof Error && e.message ? e.message : String(e);
      throw new Error(`サンプルを取得できませんでした（ネットワークまたは配信設定: ${why}）: ${path}`);
    }
    try {
      data = base64ToArrayBuffer(text);
    } catch {
      throw new Error(`サンプルを取得できませんでした（配信されたデータが壊れています）: ${path}`);
    }
    if (!looksRight(data)) throw new Error(`サンプルを取得できませんでした（配信されたデータが ${format ?? '3D'} ファイルではありません）: ${path}`);
  }
  return importModelFile({ name, data });
}
