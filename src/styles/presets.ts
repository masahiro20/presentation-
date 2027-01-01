/**
 * テイスト（仕上げイメージ）プリセット
 * お客様が「こういうイメージ」を選ぶだけで外観・内観の仕上げが決まる。
 */
import type { MatSpec } from './textures';

export type RoofType = 'gable' | 'hip' | 'shed' | 'flat';

export interface ExteriorStyle {
  id: string;
  name: string;
  catch: string;
  description: string;
  /** カード表示用の配色 [外壁, アクセント, 屋根, サッシ] */
  swatch: string[];
  roof: {
    type: RoofType;
    /** 勾配 (寸) = 10 に対する立ち上がり */
    pitch: number;
    /** 軒の出 (mm) */
    eaves: number;
    /** けらばの出 (mm) */
    verge: number;
    material: MatSpec;
    fascia: string;
    /**
     * 屋根の際に見せる笠木の見付け (mm)。指定すると、屋根の小口（厚み 160）のうち上のこの幅だけを鼻隠しの色にし、
     * 下は外壁の色にする（御社の建った家: 屋根の際は細い金物の笠木 1 本。太い黒い帯は無い）。無ければ小口の全部が鼻隠しの色
     */
    fasciaBand?: number;
    soffit: MatSpec;
    gutter: boolean;
  };
  wall: MatSpec;
  /** 2階・玄関まわりなどのアクセント外壁 */
  accent?: MatSpec;
  accentRule: 'upper' | 'entrance' | 'lower' | 'none';
  foundation: MatSpec;
  frame: { color: string; metalness: number };
  entranceDoor: MatSpec;
  /** 外構 */
  landscape: {
    ground: MatSpec;
    approach: MatSpec;
    driveway: MatSpec;
    fence: 'wood' | 'block' | 'hedge' | 'none';
    trees: 'natural' | 'japanese' | 'modern';
  };
}

export interface InteriorStyle {
  id: string;
  name: string;
  catch: string;
  description: string;
  swatch: string[];
  floor: MatSpec;
  wetFloor: MatSpec;
  entranceFloor: MatSpec;
  wall: MatSpec;
  accentWall?: MatSpec;
  ceiling: MatSpec;
  /** LDK（リビング・ダイニング・キッチン）だけの天井。無ければ ceiling と同じ。板張りは主室だけに使う（家じゅうの天井を板張りにはしない） */
  ceilingMain?: MatSpec;
  /**
   * 個室（寝室・子ども部屋）だけの壁と天井。無ければ wall・ceiling と同じ。
   * 御社の建った家: LDK がグレーの家でも、寝室の壁は白 8/12（事例ライブラリ）。コーディネートで内壁・天井を選んだら、家じゅうその色（catalog.ts）
   */
  privateWall?: MatSpec;
  privateCeiling?: MatSpec;
  door: MatSpec;
  trim: string;
  furniture: {
    wood: MatSpec;
    fabric: MatSpec;
    fabric2: MatSpec;
    metal: string;
    counter: MatSpec;
    cabinet: MatSpec;
    rug: MatSpec;
  };
  /** 照明の色温度 (K) */
  lightKelvin: number;
  /**
   * 家具・照明の語彙（ホームランディックの施工事例から）。省略時は id が hl- で始まるテイストは HL の語彙、それ以外は従来。
   * - pendant: 'ph5' = 白い多層シェード（PH 5 風）1〜2 灯／'dome' = 黒い大きなドーム 1 灯／'globes' = 乳白ガラスの小さな球 2〜3 灯
   *   'paper' = 和紙（布）の大きな球 1 灯／'none' = 描かない（暗い内装の最初の提案パースは、食卓の上に器具を下げずダウンライトだけ）
   * - cupboard: 'counter' = 背面は腰の高さのカウンター＋壁の棚板（既定）／'mix' = 吊戸＋背の高い収納のミックスタイプ
   * - stair: 鉄骨階段の桁。'side' = 両側のまっすぐな鋼板（既定。御社の施工事例）／'zigzag' = 段の形に折れた細い鋼板＋木の蹴込み板（ご提案パースの形）
   * - chair: 'y' = Y チェア風（曲げ木の笠木＋Y の背＋ペーパーコードの座）／'light' = 軽い木椅子
   * - table: 'round' = 4 人なら丸テーブル／'plank' = 一枚板
   */
  vocab?: { pendant?: 'ph5' | 'dome' | 'globes' | 'paper' | 'none'; chair?: 'y' | 'light'; table?: 'round' | 'plank'; cupboard?: 'counter' | 'mix'; stair?: 'side' | 'zigzag'; woodTrim?: boolean };
  /**
   * 陰影のテイスト: 昼の室内を暗く沈ませ、窓からの光の明暗を主役にする（御社スタッフの Twinmotion: 事例01の内観は、
   * 濃いグレージュの壁と天井が暗く沈み、窓の外と日差しの当たる床だけが明るい）。
   * 付けないテイストは、壁の明るさに合わせて露出を上げ、部屋全体を均一に明るく見せる
   */
  lowKey?: boolean;
}

const ext = (s: ExteriorStyle) => s;

/**
 * 御社の建った家（ルームツアーの事例 18 邸）に寄せた外観の部材の決まり。点検のときは globalThis のフラグで元に戻せる:
 *  - 玄関戸は木（木がどこかに入る 14/18 邸。玄関戸が木 8 邸）。__NO_WOOD_ENTRANCE で元の濃いグレーの塗り
 *  - 基礎は外壁より 1 段明るいグレーのコンクリートの帯（9/18 邸）、屋根の際は細い笠木。__NO_BASE_BAND で元の色・太い鼻隠し
 */
const lookFlags = globalThis as { __NO_WOOD_ENTRANCE?: boolean; __NO_BASE_BAND?: boolean };
/** 玄関戸: 赤みのある濃いオークの縦木目（室内のオークより 1 段濃い。黒・グレーの箱にも同じ木） */
const WOOD_DOOR: MatSpec = { pattern: 'wood', color: '#8a6238', color2: '#74502c', roughness: 0.5 };
const hlDoor = (old: MatSpec): MatSpec => (lookFlags.__NO_WOOD_ENTRANCE ? old : WOOD_DOOR);
/** 基礎: 明るいグレーのコンクリート（金ごて。型枠の割りは出さない） */
const hlFoundation = (old: MatSpec): MatSpec => (lookFlags.__NO_BASE_BAND ? old : { pattern: 'plaster', color: '#a9aaa8', color2: '#a3a4a2', roughness: 0.9, normalStrength: 0.18 });
/** 笠木の見付け (mm) */
const hlFasciaBand = (): number | undefined => (lookFlags.__NO_BASE_BAND ? undefined : 50);
/**
 * 箱の屋根の際の出 (mm): 外壁とほぼ同じ面（8）。以前は軒 100・けらば 60 の出で、外壁の上に細い影の線が点々と落ちていた
 * （御社の箱の家は軒を出さない。STYLE 1 章）
 */
const hlEdge = (old: number): number => (lookFlags.__NO_BASE_BAND ? old : 8);

/** ホームランディックの標準的な外観: 塗り壁の箱、低い片流れ（ほぼ陸屋根に見える）、薄い黒の鼻隠し、アクセントは SOLIDO */
function plasterBox(o: {
  id: string;
  name: string;
  catch: string;
  description: string;
  wall: string;
  wall2?: string;
  coarse?: number;
  accent?: string | null;
  frame?: string;
  /** 塀: 事例写真はブロック＋木の縦ルーバーが多い（既定の外観だけ 'wood'） */
  fence?: 'wood' | 'block' | 'hedge' | 'none';
}): ExteriorStyle {
  // 外壁は一色が標準（アクセントはコーディネートで選んだときだけ玄関まわりに）
  const accent = o.accent === undefined ? null : o.accent;
  return {
    id: o.id,
    name: o.name,
    catch: o.catch,
    description: o.description,
    swatch: [o.wall, accent ?? o.wall2 ?? o.wall, '#2a2b2d', o.frame ?? '#1f1f1f'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: hlEdge(100),
      verge: hlEdge(60),
      material: { pattern: 'standingSeam', color: '#2a2b2d', roughness: 0.5, metalness: 0.4 },
      fascia: '#2a2b2d',
      fasciaBand: hlFasciaBand(),
      soffit: { pattern: 'paint', color: o.wall, roughness: 0.95 },
      gutter: false,
    },
    wall: { pattern: 'stucco', color: o.wall, color2: o.wall2 ?? o.wall, roughness: 0.97, normalStrength: o.coarse ?? 0.3 },
    accent: accent ? { pattern: 'solido', color: accent, roughness: 0.92, normalStrength: 0.6 } : undefined,
    accentRule: accent ? 'entrance' : 'none',
    // 基礎はモルタル刷毛引き（型枠の目地・セパ穴は出さない）
    foundation: hlFoundation({ pattern: 'plaster', color: '#8f8d88', roughness: 0.92, normalStrength: 0.25 }),
    frame: { color: o.frame ?? '#1f1f1f', metalness: 0.4 },
    entranceDoor: hlDoor({ pattern: 'paint', color: '#3a3a3a', roughness: 0.55 }),
    landscape: {
      ground: { pattern: 'gravel', color: '#b0aca3', color2: '#9a968d' },
      approach: { pattern: 'stone', color: '#8f8c86', color2: '#7d7a74', roughness: 0.85, size: 0.8, size2: 0.5 },
      driveway: { pattern: 'concrete', color: '#aeaba5', roughness: 0.9 },
      fence: o.fence ?? 'none',
      trees: 'modern',
    },
  };
}

/** 外観テイスト画面の主な選択肢（ホームランディックで実際に使う構成） */
export const MAIN_EXTERIOR_IDS = ['hl-jolypat-grey', 'hl-jolypat-greige', 'hl-jolypat-beige', 'hl-soton-grey', 'hl-sto-lightgrey', 'hl-galva-black'];
export const MAIN_INTERIOR_IDS = ['hl-standard', 'hl-slate-cedar', 'hl-grey-oak', 'hl-dark-stone', 'hl-greige-hotel', 'hl-pale-beige', 'hl-light-gray', 'hl-greige-walnut'];
const int = (s: InteriorStyle) => s;
/** 既定の内装の木を、建った家の写真のオーク（暖かい茶）に寄せるか。__NO_WARM_OAK で元の淡い色 */
/**
 * 食卓の上のペンダント（御社のテイストの既定）: 白い多層の笠（PH 型）。御社の建った家は、食卓・カウンターの上にペンダント 17/18 邸
 * （事例ライブラリ。PH 型 4・白の大きい 1 灯 4・小さい 3 灯 3 ほか）。黒いドームは画面の真ん中で景色を隠すので、既定は白く軽い形。
 * 2026-12-22 局長の判断で実物に寄せた（以前は、ご提案パースに合わせて「ペンダントなし」）。__NO_DAY_LAMPS で元の「なし」
 */
const hlPendant = (): 'ph5' | 'none' => ((globalThis as { __NO_DAY_LAMPS?: boolean }).__NO_DAY_LAMPS ? 'none' : 'ph5');
/** 個室の壁と天井を生成りの白にする（__NO_WHITE_BEDROOM で切る） */
const WHITE_BEDROOM = !(globalThis as { __NO_WHITE_BEDROOM?: boolean }).__NO_WHITE_BEDROOM;
const WARM_OAK = !(globalThis as { __NO_WARM_OAK?: boolean }).__NO_WARM_OAK;

export const EXTERIOR_STYLES: ExteriorStyle[] = [
  // ---- ホームランディックの標準構成（塗り壁が主、アクセントは SOLIDO、ガルバ） ----
  plasterBox({
    id: 'hl-jolypat-grey',
    name: 'ジョリパット グレー',
    catch: '中間グレーの塗り壁の箱',
    description: 'ジョリパットの中間グレーの塗り壁を一色で回したホームランディックの定番。低い片流れで屋根を見せず、薄い黒の鼻隠しで箱を引き締めます。アクセント（SOLIDO・木板）はコーディネートで玄関まわりに足せます。',
    wall: '#8f8e8a',
    wall2: '#86857f',
    // 敷地の際の塀は既定では立てない（御社スタッフの外観パースは、隣地との境に塀を描かない。居間の窓の前の庭だけ白い塀で囲う）
  }),
  plasterBox({
    id: 'hl-jolypat-greige',
    name: 'ジョリパット グレージュ',
    catch: 'やわらかなグレージュの塗り壁',
    description: 'グレージュのジョリパットを一色で。陰影がやわらかく、植栽が映える外観です。',
    wall: '#a99f93',
    wall2: '#a1978b',
  }),
  plasterBox({
    id: 'hl-jolypat-beige',
    name: 'ジョリパット ベージュ',
    catch: '明るいベージュの塗り壁',
    description: '明るいベージュの塗り壁を一色で回した穏やかな外観。',
    wall: '#c4b8a6',
    wall2: '#bcb09e',
  }),
  plasterBox({
    id: 'hl-soton-grey',
    name: 'そとん壁 グレー',
    catch: '粗い掻き落としの陰影',
    description: 'シラスの「そとん壁」の掻き落とし仕上げ。粗い肌理が光で陰影をつくり、塗り壁だけで表情が出ます。アクセントなしの潔い箱。',
    wall: '#8a8781',
    wall2: '#7f7c76',
    coarse: 0.8,
    accent: null,
  }),
  plasterBox({
    id: 'hl-sto-lightgrey',
    name: 'Sto 塗り壁 ライトグレー',
    catch: '明るいグレーの塗り壁',
    description: 'Sto の明るいグレーの塗り壁を一色で。軽やかでシャープな外観です。',
    wall: '#b3b2ae',
    wall2: '#abaaa6',
  }),
  ext({
    id: 'hl-galva-black',
    name: 'ガルバ ブラック × 塗り壁',
    catch: '黒のガルバの量塊と、グレーの塗り壁',
    description: '黒の縦張りガルバリウムを主に、1 階の一部をグレーの塗り壁で切り替えた構成。ガルバの陰影と塗り壁の柔らかさの対比です。',
    swatch: ['#2e2f31', '#8f8e8a', '#2a2b2d', '#1c1c1c'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: hlEdge(100),
      verge: hlEdge(60),
      material: { pattern: 'standingSeam', color: '#262729', roughness: 0.5, metalness: 0.45 },
      fascia: '#232426',
      fasciaBand: hlFasciaBand(),
      soffit: { pattern: 'paint', color: '#2e2f31', roughness: 0.9 },
      gutter: false,
    },
    wall: { pattern: 'galvalume', color: '#2e2f31', color2: '#28292b', roughness: 0.6, metalness: 0.45 },
    accent: { pattern: 'stucco', color: '#8f8e8a', color2: '#86857f', roughness: 0.97, normalStrength: 0.35 },
    accentRule: 'lower',
    foundation: hlFoundation({ pattern: 'concrete', color: '#8a8883', roughness: 0.9 }),
    frame: { color: '#1a1a1a', metalness: 0.4 },
    entranceDoor: hlDoor({ pattern: 'paint', color: '#2a2a2a', roughness: 0.5 }),
    landscape: {
      ground: { pattern: 'gravel', color: '#a9a69e', color2: '#93908a' },
      approach: { pattern: 'concrete', color: '#aaa7a1', roughness: 0.85 },
      driveway: { pattern: 'concrete', color: '#b0ada7', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  // ---- ホームランディック事例から（実際の施工写真の素材感に合わせる） ----
  ext({
    id: 'hl-grey-box',
    name: 'グレーの箱 × 縦スリット',
    catch: '中間グレーの吹付け、黒い薄い庇',
    description: '中間グレーの吹付け塗装の箱に、縦長のスリットと細い黒の庇。砂利に飛び石、細い樹形の木を 2 本だけ。窓は目立たせず、陰影と素材の肌理で見せる外観です。',
    swatch: ['#8f8e8a', '#a9aaa8', '#26272a', '#1f1f1f'],
    roof: {
      type: 'flat',
      pitch: 0.3,
      eaves: 60,
      verge: 40,
      material: { pattern: 'standingSeam', color: '#2a2b2d', roughness: 0.5, metalness: 0.4 },
      fascia: '#262729',
      fasciaBand: hlFasciaBand(),
      soffit: { pattern: 'paint', color: '#8f8e8a', roughness: 0.95 },
      gutter: false,
    },
    wall: { pattern: 'stucco', color: '#8f8e8a', color2: '#85847f', roughness: 0.97, normalStrength: 0.45 },
    accent: { pattern: 'solido', color: '#5d5c59', roughness: 0.92, normalStrength: 0.6 },
    accentRule: 'entrance',
    foundation: hlFoundation({ pattern: 'concrete', color: '#9b9993', roughness: 0.9 }),
    frame: { color: '#202020', metalness: 0.4 },
    entranceDoor: hlDoor({ pattern: 'paint', color: '#3a3a3a', roughness: 0.55 }),
    landscape: {
      ground: { pattern: 'gravel', color: '#b0aca3', color2: '#9a968d' },
      approach: { pattern: 'stone', color: '#8f8c86', color2: '#7d7a74', roughness: 0.85, size: 0.8, size2: 0.5 },
      driveway: { pattern: 'concrete', color: '#aeaba5', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  ext({
    id: 'hl-dark-tile',
    name: '黒ガルバ × 炭色タイル基壇',
    catch: '漆黒の量塊、石の足元、コンクリートの塀',
    description: '深い黒の縦張りガルバリウムの量塊を、炭色のタイルの基壇で受けた外観。道路側にはライトグレーのコンクリートの塀。シャープな黒と素材の違いで品を出します。',
    swatch: ['#303133', '#4a4b4d', '#2a2b2d', '#1c1c1c'],
    roof: {
      type: 'flat',
      pitch: 0.3,
      eaves: 80,
      verge: 50,
      material: { pattern: 'standingSeam', color: '#262729', roughness: 0.5, metalness: 0.45 },
      fascia: '#232426',
      fasciaBand: hlFasciaBand(),
      soffit: { pattern: 'paint', color: '#2e2f31', roughness: 0.9 },
      gutter: false,
    },
    wall: { pattern: 'galvalume', color: '#303133', color2: '#28292b', roughness: 0.6, metalness: 0.45 },
    accent: { pattern: 'stone', color: '#4a4b4d', color2: '#3d3e40', roughness: 0.8, size: 0.6, size2: 0.3 },
    accentRule: 'lower',
    foundation: hlFoundation({ pattern: 'concrete', color: '#8a8883', roughness: 0.9 }),
    frame: { color: '#1a1a1a', metalness: 0.4 },
    entranceDoor: hlDoor({ pattern: 'paint', color: '#2a2a2a', roughness: 0.5 }),
    landscape: {
      ground: { pattern: 'gravel', color: '#a9a69e', color2: '#93908a' },
      approach: { pattern: 'concrete', color: '#aaa7a1', roughness: 0.85 },
      driveway: { pattern: 'concrete', color: '#b0ada7', roughness: 0.9 },
      fence: 'block',
      trees: 'modern',
    },
  }),
  // ---- アトリエ（設計事務所向けの素材構成） ----
  ext({
    id: 'lux-sumi-yakisugi',
    name: '墨色左官 × 焼杉',
    catch: '黒い佇まい、木の艶',
    description: '墨を含んだ左官の壁に、炭化した焼杉板を合わせた深い色の外観。陰影だけで形を見せ、軒裏の木と細い黒サッシが静かな艶を添えます。',
    swatch: ['#3a3836', '#221f1c', '#2b2b2b', '#1a1a1a'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: 450,
      verge: 300,
      material: { pattern: 'standingSeam', color: '#26272a', roughness: 0.5, metalness: 0.45 },
      fascia: '#232426',
      soffit: { pattern: 'woodSiding', color: '#7a5f45', color2: '#6b5239', roughness: 0.75 },
      gutter: false,
    },
    wall: { pattern: 'plaster', color: '#3b3936', color2: '#343230', roughness: 0.92, normalStrength: 0.45 },
    accent: { pattern: 'woodSiding', color: '#211e1b', color2: '#171514', roughness: 0.55, size: 0.15 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#6e6c69', roughness: 0.9 },
    frame: { color: '#1a1a1a', metalness: 0.4 },
    entranceDoor: { pattern: 'wood', color: '#5a4332', color2: '#4a3628', roughness: 0.5 },
    landscape: {
      ground: { pattern: 'gravel', color: '#8e8b85', color2: '#75726c' },
      approach: { pattern: 'stone', color: '#7f7c76', color2: '#6c6964', roughness: 0.8, size: 0.9, size2: 0.45 },
      driveway: { pattern: 'concrete', color: '#a8a5a0', roughness: 0.9 },
      fence: 'none',
      trees: 'japanese',
    },
  }),
  ext({
    id: 'lux-shikkui-oya',
    name: '漆喰 × 大谷石',
    catch: '白と石の静けさ',
    description: '艶を消した漆喰の白い量塊に、大谷石の柔らかな基壇と塀。素材の肌理だけで品をつくる、ギャラリーのような外観です。',
    swatch: ['#efece5', '#cfc6b3', '#2b2b2b', '#2a2a2a'],
    roof: {
      type: 'flat',
      pitch: 0.3,
      eaves: 100,
      verge: 100,
      material: { pattern: 'standingSeam', color: '#2b2c2e', roughness: 0.5, metalness: 0.4 },
      fascia: '#2b2c2e',
      soffit: { pattern: 'plaster', color: '#e9e5dc', roughness: 0.95 },
      gutter: false,
    },
    wall: { pattern: 'plaster', color: '#efece5', color2: '#e6e2d9', roughness: 0.97, normalStrength: 0.3 },
    accent: { pattern: 'stone', color: '#cfc6b3', color2: '#bdb3a0', roughness: 0.9, size: 0.9, size2: 0.3 },
    accentRule: 'lower',
    foundation: { pattern: 'stone', color: '#c4bba8', color2: '#b2a896', roughness: 0.9, size: 0.9, size2: 0.3 },
    frame: { color: '#2a2a2a', metalness: 0.35 },
    entranceDoor: { pattern: 'wood', color: '#8a6a4c', color2: '#765a40', roughness: 0.5 },
    landscape: {
      ground: { pattern: 'gravel', color: '#c9c4ba', color2: '#b3ada2' },
      approach: { pattern: 'stone', color: '#cbc3b1', color2: '#b7ae9c', roughness: 0.85, size: 0.9, size2: 0.45 },
      driveway: { pattern: 'concrete', color: '#c4c0ba', roughness: 0.9 },
      fence: 'none',
      trees: 'japanese',
    },
  }),
  ext({
    id: 'lux-black-galva-cedar',
    name: '黒ガルバ × 杉',
    catch: '鋭い黒と、やわらかな木',
    description: '深い黒のガルバリウム小波に、節の少ない杉板の壁を差し込んだ構成。軒を深く出し、木の壁が夕景に浮かび上がります。',
    swatch: ['#2a2b2d', '#b08a5e', '#2a2b2d', '#1f1f1f'],
    roof: {
      type: 'shed',
      pitch: 1.0,
      eaves: 900,
      verge: 450,
      material: { pattern: 'standingSeam', color: '#26272a', roughness: 0.45, metalness: 0.5 },
      fascia: '#26272a',
      soffit: { pattern: 'woodSiding', color: '#b08a5e', color2: '#9a7750', roughness: 0.7 },
      gutter: false,
    },
    wall: { pattern: 'galvalume', color: '#2a2b2d', color2: '#232426', roughness: 0.55, metalness: 0.5 },
    accent: { pattern: 'woodSiding', color: '#b08a5e', color2: '#9a7750', roughness: 0.7, size: 0.14 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#8f8d89', roughness: 0.9 },
    frame: { color: '#1f1f1f', metalness: 0.4 },
    entranceDoor: { pattern: 'wood', color: '#9a7750', color2: '#86663f', roughness: 0.5 },
    landscape: {
      ground: { pattern: 'gravel', color: '#9d9a93', color2: '#85827b' },
      approach: { pattern: 'concrete', color: '#b4b1ab', roughness: 0.9 },
      driveway: { pattern: 'concrete', color: '#b9b6b0', roughness: 0.9 },
      fence: 'none',
      trees: 'japanese',
    },
  }),
  // ---- 線の少ない空間（標準・塗り壁） ----
  ext({
    id: 'hl-white-plaster',
    name: '塗り壁ホワイト',
    catch: '白の塗り壁 × 軒の無い箱',
    description: 'やわらかなコテむらの白い塗り壁に、細い黒のサッシ。軒をほとんど出さず薄い鼻隠しだけで屋根を見せない箱の佇まい。玄関まわりの木の縦格子が温もりを添えます。',
    swatch: ['#f1efea', '#1f1f1f', '#a07b56', '#2b2b2b'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: 120,
      verge: 80,
      material: { pattern: 'standingSeam', color: '#2b2c2e', roughness: 0.5, metalness: 0.45 },
      fascia: '#2b2c2e',
      soffit: { pattern: 'paint', color: '#e8e4dc', roughness: 0.95 },
      gutter: false,
    },
    wall: { pattern: 'stucco', color: '#e8e4dc', roughness: 0.95, normalStrength: 0.35 },
    accent: { pattern: 'woodSiding', color: '#8e6a49', color2: '#7a5a3d', roughness: 0.7 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#a7a49f', roughness: 0.9 },
    frame: { color: '#1f1f1f', metalness: 0.35 },
    entranceDoor: { pattern: 'wood', color: '#7d5b3e', color2: '#664a31', roughness: 0.55 },
    landscape: {
      ground: { pattern: 'gravel', color: '#a9a69f', color2: '#8c8982' },
      approach: { pattern: 'tileFloor', color: '#9b968f', roughness: 0.7, size: 0.6, size2: 0.6 },
      driveway: { pattern: 'concrete', color: '#bdbab4', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  ext({
    id: 'hl-greige-cube',
    name: '塗り壁グレージュ',
    catch: 'グレージュのキューブ',
    description: 'あたたかみのあるグレージュの塗り壁で包んだ、軒の無いキューブ型。屋根は 0.5 寸の片流れで、正面からは水平なラインだけが見えます。余計な線を出さない、静かで洗練された外観です。',
    swatch: ['#d8d1c6', '#2a2a2a', '#b7ad9f', '#1f1f1f'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: 0,
      verge: 0,
      material: { pattern: 'standingSeam', color: '#2b2c2e', roughness: 0.5, metalness: 0.45 },
      fascia: '#2b2c2e',
      soffit: { pattern: 'woodSiding', color: '#a8825c', color2: '#94704c', roughness: 0.7 },
      gutter: false,
    },
    wall: { pattern: 'stucco', color: '#d6cfc3', roughness: 0.95, normalStrength: 0.35 },
    accent: { pattern: 'stucco', color: '#b6ad9f', roughness: 0.95, normalStrength: 0.35 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#a19e99', roughness: 0.9 },
    frame: { color: '#1f1f1f', metalness: 0.35 },
    entranceDoor: { pattern: 'woodSiding', color: '#6f5440', color2: '#5e4735', roughness: 0.5 },
    landscape: {
      ground: { pattern: 'gravel', color: '#bfb9ae', color2: '#9d978b' },
      approach: { pattern: 'tileFloor', color: '#8d8983', roughness: 0.7, size: 0.6, size2: 0.6 },
      driveway: { pattern: 'concrete', color: '#b8b5ae', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  ext({
    id: 'hl-gray-plaster',
    name: '塗り壁ライトグレー',
    catch: 'ウォームグレー × 木の縦格子',
    description: 'あたたかみのあるグレーの塗り壁に、玄関まわりの木の縦格子をあわせた都会的なデザイン。軒を出さない 0.5 寸の片流れで、道路側は窓を絞った静かな面構えに。',
    swatch: ['#c9c5bd', '#8e6a49', '#2c2d2f', '#1f1f1f'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: 120,
      verge: 80,
      material: { pattern: 'standingSeam', color: '#2c2d2f', roughness: 0.5, metalness: 0.45 },
      fascia: '#2c2d2f',
      soffit: { pattern: 'woodSiding', color: '#a07b56', color2: '#8c6947', roughness: 0.7 },
      gutter: false,
    },
    wall: { pattern: 'stucco', color: '#c9c5bd', roughness: 0.95, normalStrength: 0.35 },
    accent: { pattern: 'woodSiding', color: '#94704f', color2: '#7f5e41', roughness: 0.7 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#a19e99', roughness: 0.9 },
    frame: { color: '#1f1f1f', metalness: 0.35 },
    entranceDoor: { pattern: 'wood', color: '#7a5a3e', color2: '#65492f', roughness: 0.55 },
    landscape: {
      ground: { pattern: 'gravel', color: '#a3a09a', color2: '#86837d' },
      approach: { pattern: 'tileFloor', color: '#8f8b85', roughness: 0.7, size: 0.6, size2: 0.6 },
      driveway: { pattern: 'concrete', color: '#bab7b1', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  ext({
    id: 'hl-charcoal-plaster',
    name: 'ガルバ縦張りチャコール',
    catch: 'チャコールの箱 × タイルの基壇',
    description: 'チャコールのガルバリウム縦張りの箱を、濃いグレーのタイルの基壇に載せた重厚でシックな外観。軒を出さず、窓は縦長のスリットに絞ります。夜景では窓の灯りが美しく浮かび上がります。',
    swatch: ['#33353a', '#3d3f43', '#2a2a2a', '#1a1a1a'],
    roof: {
      type: 'shed',
      pitch: 0.5,
      eaves: 0,
      verge: 0,
      material: { pattern: 'standingSeam', color: '#2a2a2b', roughness: 0.5, metalness: 0.45 },
      fascia: '#3f3d3b',
      soffit: { pattern: 'woodSiding', color: '#9a7654', color2: '#86633f', roughness: 0.7 },
      gutter: false,
    },
    wall: { pattern: 'galvalume', color: '#33353a', roughness: 0.55, metalness: 0.3 },
    accent: { pattern: 'stone', color: '#3d3f43', color2: '#2e3034', roughness: 0.8 },
    accentRule: 'lower',
    foundation: { pattern: 'concrete', color: '#96938e', roughness: 0.9 },
    frame: { color: '#1a1a1a', metalness: 0.35 },
    entranceDoor: { pattern: 'wood', color: '#8a6644', color2: '#735333', roughness: 0.55 },
    landscape: {
      ground: { pattern: 'gravel', color: '#aaa59b', color2: '#8a847a' },
      approach: { pattern: 'tileFloor', color: '#6f6b66', roughness: 0.7, size: 0.6, size2: 0.6 },
      driveway: { pattern: 'concrete', color: '#b2afa9', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  // ---- その他のテイスト ----
  ext({
    id: 'simple-modern',
    name: 'シンプルモダン',
    catch: '白×黒のキューブ',
    description: '白い塗り壁にブラックのガルバリウムを効かせた、軒ゼロのシャープな箱型デザイン。',
    swatch: ['#f2f1ee', '#2b2c2e', '#2b2c2e', '#1d1d1f'],
    roof: {
      type: 'shed',
      pitch: 2.5,
      eaves: 150,
      verge: 100,
      material: { pattern: 'standingSeam', color: '#2f3033', roughness: 0.45, metalness: 0.5 },
      fascia: '#2b2c2e',
      soffit: { pattern: 'paint', color: '#2b2c2e', roughness: 0.8 },
      gutter: false,
    },
    wall: { pattern: 'plaster', color: '#f1f0ec', roughness: 0.9 },
    accent: { pattern: 'galvalume', color: '#2e2f32', roughness: 0.4, metalness: 0.55 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#9c9a96', roughness: 0.9 },
    frame: { color: '#1c1c1e', metalness: 0.4 },
    entranceDoor: { pattern: 'wood', color: '#6e4b31', color2: '#4d3220', roughness: 0.55 },
    landscape: {
      ground: { pattern: 'grass', color: '#5d7e3a', color2: '#7c9a4b' },
      approach: { pattern: 'tileFloor', color: '#8d8a85', roughness: 0.7, tile: 2.4 },
      driveway: { pattern: 'concrete', color: '#b3b0aa', roughness: 0.9 },
      fence: 'block',
      trees: 'modern',
    },
  }),
  ext({
    id: 'natural',
    name: 'ナチュラル',
    catch: '木のぬくもりと切妻屋根',
    description: 'やさしいベージュの外壁に天然木調のアクセント。深めの軒が表情をつくる、飽きのこない定番スタイル。',
    swatch: ['#e9e1d3', '#a8764a', '#4a4d52', '#f3f1ec'],
    roof: {
      type: 'gable',
      pitch: 4,
      eaves: 600,
      verge: 450,
      material: { pattern: 'slate', color: '#4a4d52', color2: '#3b3e42', roughness: 0.75 },
      fascia: '#f3f1ec',
      soffit: { pattern: 'woodSiding', color: '#c89a6c', color2: '#b5855a', roughness: 0.7, tile: 1.26 },
      gutter: true,
    },
    wall: { pattern: 'siding', color: '#e8dfd0', color2: '#ddd2c0', roughness: 0.85 },
    accent: { pattern: 'woodSiding', color: '#b07c4f', color2: '#8f6039', roughness: 0.7 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#a19e98', roughness: 0.9 },
    frame: { color: '#efeeea', metalness: 0.2 },
    entranceDoor: { pattern: 'wood', color: '#9b6b43', color2: '#7a5132', roughness: 0.6 },
    landscape: {
      ground: { pattern: 'grass', color: '#628538', color2: '#83a452' },
      approach: { pattern: 'paving', color: '#b9a88f', color2: '#a39278', roughness: 0.8 },
      driveway: { pattern: 'concrete', color: '#b8b5ae', roughness: 0.9 },
      fence: 'wood',
      trees: 'natural',
    },
  }),
  ext({
    id: 'wa-modern',
    name: '和モダン',
    catch: '深い軒と格子の陰影',
    description: '墨色の外壁に木格子、いぶし瓦の寄棟屋根。深い軒が落とす陰影で、凛とした佇まいに。',
    swatch: ['#3a3836', '#9c7652', '#55585c', '#3d3a36'],
    roof: {
      type: 'hip',
      pitch: 4.5,
      eaves: 900,
      verge: 900,
      material: { pattern: 'roofTile', color: '#5d6166', color2: '#4d5156', roughness: 0.55, metalness: 0.15 },
      fascia: '#2d2b29',
      soffit: { pattern: 'woodSiding', color: '#a77c52', color2: '#94693f', roughness: 0.7 },
      gutter: true,
    },
    wall: { pattern: 'plaster', color: '#3b3937', roughness: 0.92 },
    accent: { pattern: 'woodSiding', color: '#9a7249', color2: '#7d5835', roughness: 0.75 },
    accentRule: 'lower',
    foundation: { pattern: 'concrete', color: '#8f8c87', roughness: 0.9 },
    frame: { color: '#3a352f', metalness: 0.3 },
    entranceDoor: { pattern: 'woodSiding', color: '#6b4c30', color2: '#5a3e25', roughness: 0.6 },
    landscape: {
      ground: { pattern: 'gravel', color: '#b8b3a8', color2: '#8f8a80' },
      approach: { pattern: 'stone', color: '#8e8a82', color2: '#77736c', roughness: 0.8 },
      driveway: { pattern: 'concrete', color: '#aeaba5', roughness: 0.9 },
      fence: 'hedge',
      trees: 'japanese',
    },
  }),
  ext({
    id: 'nordic',
    name: '北欧',
    catch: '白い板張りと急勾配の屋根',
    description: '白い横張りの板壁に、黒い急勾配の切妻屋根。北欧の街並みのような可愛らしさとぬくもり。',
    swatch: ['#f4f2ed', '#2f3134', '#2f3134', '#f4f2ed'],
    roof: {
      type: 'gable',
      pitch: 7,
      eaves: 350,
      verge: 300,
      material: { pattern: 'standingSeam', color: '#2e3033', roughness: 0.5, metalness: 0.45 },
      fascia: '#f4f2ed',
      soffit: { pattern: 'paint', color: '#f4f2ed' },
      gutter: true,
    },
    wall: { pattern: 'lapSiding', color: '#f3f1ec', roughness: 0.8 },
    accent: undefined,
    accentRule: 'none',
    foundation: { pattern: 'concrete', color: '#a3a09a', roughness: 0.9 },
    frame: { color: '#1f2023', metalness: 0.3 },
    entranceDoor: { pattern: 'paint', color: '#35506b', roughness: 0.5 },
    landscape: {
      ground: { pattern: 'grass', color: '#5f8a3d', color2: '#86ab57' },
      approach: { pattern: 'paving', color: '#a09c95', color2: '#8c8881' },
      driveway: { pattern: 'gravel', color: '#c5c0b6', color2: '#a8a298' },
      fence: 'wood',
      trees: 'natural',
    },
  }),
  ext({
    id: 'south-euro',
    name: '南欧',
    catch: '陽だまりの塗り壁とオレンジ瓦',
    description: 'アイボリーの塗り壁とテラコッタの瓦。明るく開放的な、リゾートのような外観。',
    swatch: ['#efe4cf', '#c46b3e', '#c46b3e', '#f2eee6'],
    roof: {
      type: 'hip',
      pitch: 4,
      eaves: 450,
      verge: 450,
      material: { pattern: 'roofTile', color: '#c56a3d', color2: '#a9542d', roughness: 0.7 },
      fascia: '#efe4cf',
      soffit: { pattern: 'paint', color: '#f2ebdd' },
      gutter: true,
    },
    wall: { pattern: 'plaster', color: '#eee2cb', roughness: 0.95 },
    accent: { pattern: 'stone', color: '#c8b797', color2: '#b09f80', roughness: 0.85 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#a8a39a', roughness: 0.9 },
    frame: { color: '#f2eee6', metalness: 0.2 },
    entranceDoor: { pattern: 'wood', color: '#7d4d2c', color2: '#653c20', roughness: 0.6 },
    landscape: {
      ground: { pattern: 'grass', color: '#6a8c3c', color2: '#8fae55' },
      approach: { pattern: 'brick', color: '#b86b45', color2: '#9c5634', roughness: 0.85 },
      driveway: { pattern: 'concrete', color: '#bdb8ae', roughness: 0.9 },
      fence: 'block',
      trees: 'natural',
    },
  }),
  ext({
    id: 'industrial',
    name: 'ガルバ×ウッド',
    catch: '無骨でクールな片流れ',
    description: 'ブラックのガルバリウム角波に杉板のアクセント。片流れ屋根で、太陽光パネルとも好相性。',
    swatch: ['#2d2f31', '#b98a5a', '#2d2f31', '#1f2022'],
    roof: {
      type: 'shed',
      pitch: 2.5,
      eaves: 300,
      verge: 200,
      material: { pattern: 'standingSeam', color: '#2c2e30', roughness: 0.45, metalness: 0.55 },
      fascia: '#2c2e30',
      soffit: { pattern: 'woodSiding', color: '#b98a5a', color2: '#a0744a', roughness: 0.7 },
      gutter: false,
    },
    wall: { pattern: 'galvalume', color: '#2e3032', roughness: 0.4, metalness: 0.55 },
    accent: { pattern: 'woodSiding', color: '#b98a5a', color2: '#9b6e43', roughness: 0.75 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#96938e', roughness: 0.9 },
    frame: { color: '#1f2022', metalness: 0.4 },
    entranceDoor: { pattern: 'woodSiding', color: '#b0814f', color2: '#946538', roughness: 0.6 },
    landscape: {
      ground: { pattern: 'gravel', color: '#9e9a93', color2: '#7f7b74' },
      approach: { pattern: 'concrete', color: '#a9a6a0', roughness: 0.85 },
      driveway: { pattern: 'concrete', color: '#b1aea8', roughness: 0.9 },
      fence: 'none',
      trees: 'modern',
    },
  }),
  ext({
    id: 'hotel-like',
    name: 'ラグジュアリー',
    catch: 'タイルと石張りの重厚感',
    description: '白系タイルに石張りのアクセント、陸屋根のフラットな水平ライン。ホテルのような上質感。',
    swatch: ['#ece9e3', '#6f6a63', '#d9d6d0', '#3a3a3c'],
    roof: {
      type: 'flat',
      pitch: 0,
      eaves: 0,
      verge: 0,
      material: { pattern: 'concrete', color: '#9d9a95', roughness: 0.9 },
      fascia: '#e6e3dd',
      soffit: { pattern: 'paint', color: '#f1efeb' },
      gutter: false,
    },
    wall: { pattern: 'brick', color: '#ebe7e0', color2: '#ddd8cf', roughness: 0.6, tile: 1.0 },
    accent: { pattern: 'stone', color: '#77716a', color2: '#5e5953', roughness: 0.7 },
    accentRule: 'entrance',
    foundation: { pattern: 'concrete', color: '#9f9c97', roughness: 0.9 },
    frame: { color: '#3a3a3c', metalness: 0.5 },
    entranceDoor: { pattern: 'woodSiding', color: '#4b3627', color2: '#3b2a1e', roughness: 0.45 },
    landscape: {
      ground: { pattern: 'grass', color: '#557a36', color2: '#779a4a' },
      approach: { pattern: 'tileFloor', color: '#6d6861', roughness: 0.6 },
      driveway: { pattern: 'tileFloor', color: '#a19c94', roughness: 0.7 },
      fence: 'block',
      trees: 'modern',
    },
  }),
];

export const INTERIOR_STYLES: InteriorStyle[] = [
  // ---- ホームランディック事例から（実際の施工写真の素材感に合わせる） ----
  int({
    id: 'hl-grey-oak',
    vocab: { pendant: hlPendant(), chair: 'y', table: 'plank' },
    name: 'グレーの塗り壁 × オーク',
    catch: '中間グレーの壁と天井、幅広のオークの床',
    description: '中間グレーの塗り壁と、同じ色でつなげた平らな天井。幅広のオークの床に、黒の細い建具と手すり、小さなダウンライトと線状の間接光で陰影をつくる、落ち着いた LDK。',
    swatch: ['#9c9a95', WARM_OAK ? '#ad8a5e' : '#b4956e', '#6f6e6b', '#2b2b2b'],
    // 床は幅広のオーク。天井は壁と同じ色・同じ仕上げ（御社の施工事例 11 件のうち、天井に木が出るのは 3 件だけで、家じゅう板張りの家は無い。docs/HOMELANDICK_STYLE.md）
    // 2026-12-22: 建った家の写真（ルームツアーの事例 18 邸のうちオークの床 15 邸）に合わせて、暖かい茶へ 1 段寄せ、板ごとの濃淡の幅を広げた
    // （以前の #b4956e は絵の中で白っぽく黄色く写り、板の色むらが見えなかった）。__NO_WARM_OAK で元の色
    floor: WARM_OAK ? { pattern: 'woodFloor', color: '#ad8a5e', color2: '#916f4a', roughness: 0.5, size: 0.19 } : { pattern: 'woodFloor', color: '#b4956e', color2: '#a2855f', roughness: 0.5, size: 0.19 },
    wetFloor: { pattern: 'tileFloor', color: '#8d8b87', roughness: 0.4, size: 0.6, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#7d7b78', roughness: 0.55, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#9c9a95', color2: '#929089', roughness: 0.95, normalStrength: 0.2 },
    accentWall: { pattern: 'concrete', color: '#7f7d79', color2: '#74726e', roughness: 0.85 },
    ceiling: { pattern: 'plaster', color: '#9c9a95', color2: '#95938e', roughness: 0.96, normalStrength: 0.12 },
    ...(WHITE_BEDROOM
      ? {
          privateWall: { pattern: 'plaster', color: '#e8e2d6', color2: '#e2dccf', roughness: 0.95, normalStrength: 0.18 } as MatSpec,
          // 壁と同じ素材（同じ指定にして、テクスチャを 1 組で済ませる）
          privateCeiling: { pattern: 'plaster', color: '#e8e2d6', color2: '#e2dccf', roughness: 0.95, normalStrength: 0.18 } as MatSpec,
        }
      : {}),
    door: { pattern: 'paint', color: '#4a4947', roughness: 0.55 },
    trim: '#2b2b2b',
    furniture: {
      wood: WARM_OAK ? { pattern: 'wood', color: '#b08a5a', color2: '#9a7548', roughness: 0.5 } : { pattern: 'wood', color: '#b4956e', color2: '#a2855f', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#8f8f84', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#6f6e66', roughness: 0.95 },
      metal: '#242424',
      counter: { pattern: 'concrete', color: '#6f6e6b', roughness: 0.55 },
      cabinet: { pattern: 'paint', color: '#5a5957', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#4a4845', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  // ホームランディックの標準仕様: オークのフローリング、白の塗り壁、平らな白い天井（木は張らない）、黒の細いサッシ、黒皮鉄の階段。玄関と水まわりはグレーの大判タイル
  int({
    id: 'hl-standard',
    // 食卓の上に和紙の球を 1 灯（御社のご提案: 事例02・事例37。白い内装の明るい LDK）
    // 窓は木の額縁・腰壁は木の笠木（サッシの黒い枠を室内に見せない）
    vocab: { pendant: 'paper', chair: 'y', table: 'round', stair: 'zigzag', woodTrim: true },
    name: 'オークの床 × 白壁 × 白天井（標準）',
    catch: '明るいオークのフローリング、白い塗り壁、黒のサッシ',
    description: 'オークのフローリングに、白の塗り壁と平らな白い天井。黒の細いサッシと黒皮鉄の階段、天井際の間接光で陰影をつくる、ホームランディックの標準的な内観。',
    swatch: ['#e8e2d6', '#c9a97c', '#e8e2d6', '#1f1f1f'],
    floor: { pattern: 'woodFloor', color: '#c9a97c', color2: '#b8976c', roughness: 0.55, size: 0.15 },
    wetFloor: { pattern: 'tileFloor', color: '#8e8c88', roughness: 0.45, size: 0.6, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#6f6d69', roughness: 0.55, size: 0.6, size2: 1.2, tile: 2.4 },
    // 壁と天井は同じクリームがかった白の塗り（御社の提案パース: 事例37の内観。真っ白にすると室内の光で白飛びして、面の明暗が消える）
    wall: { pattern: 'plaster', color: '#e8e2d6', color2: '#dfd8cb', roughness: 0.95, normalStrength: 0.2 },
    accentWall: { pattern: 'plaster', color: '#b9b5ad', color2: '#aeaaa2', roughness: 0.95, normalStrength: 0.25 },
    ceiling: { pattern: 'plaster', color: '#e8e2d6', color2: '#dfd8cb', roughness: 0.96, normalStrength: 0.12 },
    door: { pattern: 'paint', color: '#e8e2d6', roughness: 0.6 },
    trim: '#1f1f1f',
    furniture: {
      wood: { pattern: 'wood', color: '#c3a06f', color2: '#ae8b5d', roughness: 0.5 },
      // ソファは暖かいベージュ（御社の提案パース: 事例37の内観は、白い壁・オークの床に、木の枠とキャメル〜ベージュの布のソファ）
      fabric: { pattern: 'fabric', color: '#b9a58d', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8c7f70', roughness: 0.95 },
      // 鉄（階段の桁・手すり・家具の脚）は黒ではなく暖かいグレー（御社のご提案: 事例02・事例37。白い内装では、黒い鉄は重く見える）
      metal: '#a3a09a',
      counter: { pattern: 'marble', color: '#d9d7d2', color2: '#cdcbc5', roughness: 0.3, size: 3.2, size2: 3.2 },
      cabinet: { pattern: 'paint', color: '#e6e4df', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#6a675f', roughness: 1 },
    },
    lightKelvin: 3000,
  }),
  // 黒の大判スレートタイル床、白の塗り壁と平らな白い天井、黒サッシ（天井は板張りにしない。木は家具・造作で入れる）
  int({
    id: 'hl-slate-cedar',
    vocab: { pendant: hlPendant(), chair: 'y', table: 'plank' },
    name: '黒スレート床 × 白壁',
    catch: '大判の黒いタイル床、白い塗り壁と天井、木の造作',
    description: '600×1200 の黒いスレート調タイルの床に、白の塗り壁と平らな白い天井。黒の細いサッシと木の造作、中庭の緑を引き立てる、ホームランディックらしい陰影のある空間。',
    swatch: ['#e8e6e1', '#3c3e41', '#c8a678', '#1f1f1f'],
    floor: { pattern: 'tileFloor', color: '#3c3e41', roughness: 0.5, size: 0.6, size2: 1.2, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#45474a', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#3a3c3f', roughness: 0.55, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#e8e6e1', color2: '#e1dfd9', roughness: 0.95, normalStrength: 0.18 },
    accentWall: { pattern: 'stone', color: '#7d7b77', color2: '#6b6966', roughness: 0.8, size: 0.4, size2: 0.25 },
    ceiling: { pattern: 'plaster', color: '#eceae5', color2: '#e6e4de', roughness: 0.96, normalStrength: 0.1 },
    door: { pattern: 'paint', color: '#e8e6e1', roughness: 0.6 },
    trim: '#1f1f1f',
    furniture: {
      wood: { pattern: 'wood', color: '#c3a06f', color2: '#ae8b5d', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#3a3a3a', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8a877f', roughness: 0.95 },
      metal: '#1c1c1c',
      counter: { pattern: 'stone', color: '#d9d7d2', color2: '#cfccc6', roughness: 0.35, size: 3.2 },
      cabinet: { pattern: 'wood', color: '#c3a06f', color2: '#ae8b5d', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#5a5853', roughness: 1 },
    },
    lightKelvin: 3000,
  }),
  int({
    id: 'hl-dark-stone',
    vocab: { pendant: 'none', chair: 'y', table: 'plank' },
    lowKey: true,
    name: 'グレーの塗り壁 × 大判タイル（陰影）',
    catch: '深いグレーの壁と天井、大判のグレーのタイルの床',
    description: '深いグレーの壁と天井に、大判の石目調タイルの床。細い黒サッシの大開口と、床・天井の間接光だけで見せる、陰影の強い上質な空間。',
    swatch: ['#5d5c5a', '#4b4b4d', '#3a3a3c', '#b08a5c'],
    floor: { pattern: 'tileFloor', color: '#4b4b4d', roughness: 0.35, size: 0.6, size2: 1.2, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#4f4f51', roughness: 0.4, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'stone', color: '#444446', color2: '#3a3a3c', roughness: 0.6, size: 0.6, size2: 0.6 },
    wall: { pattern: 'plaster', color: '#5d5c5a', color2: '#555452', roughness: 0.95, normalStrength: 0.25 },
    accentWall: { pattern: 'stone', color: '#4d4d4f', color2: '#424244', roughness: 0.7, size: 0.6, size2: 0.3 },
    // 天井は壁と同じ色・同じ塗り（御社の提案パース: 事例36・事例01の内観は、壁と天井がひと続きの濃いグレー。以前は天井だけ一段暗い塗装だった）
    ceiling: { pattern: 'plaster', color: '#5d5c5a', color2: '#575654', roughness: 0.96, normalStrength: 0.12 },
    door: { pattern: 'paint', color: '#323234', roughness: 0.5 },
    trim: '#1f1f20',
    furniture: {
      wood: { pattern: 'wood', color: '#6d5a48', color2: '#5b4a3a', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#8f8c84', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#5d5b57', roughness: 0.95 },
      metal: '#1f1f1f',
      counter: { pattern: 'stone', color: '#3d3d3f', color2: '#333335', roughness: 0.4, size: 3.2 },
      cabinet: { pattern: 'paint', color: '#48484a', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#2f2f31', roughness: 1 },
    },
    lightKelvin: 2600,
  }),
  // ---- アトリエ（設計事務所向けの素材構成） ----
  int({
    id: 'lux-mortex-oak',
    name: 'モールテックス × オーク',
    catch: '左官のグレーに、幅広オーク',
    description: '薄塗りの左官（モールテックス）のグレーの壁と、幅広のオーク無垢床。天井まで届く建具と間接光で、線を消した静かな空間。',
    swatch: ['#b8b3ab', '#c9ab80', '#f0eee9', '#2b2b2b'],
    floor: { pattern: 'woodFloor', color: '#c9ab80', color2: '#b8976c', roughness: 0.55, size: 0.19 },
    wetFloor: { pattern: 'tileFloor', color: '#b9b4ac', roughness: 0.4, size: 0.6, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'concrete', color: '#a9a49c', roughness: 0.8 },
    wall: { pattern: 'plaster', color: '#b8b3ab', color2: '#aea9a1', roughness: 0.9, normalStrength: 0.25 },
    accentWall: { pattern: 'concrete', color: '#9f9a92', color2: '#918c84', roughness: 0.85 },
    ceiling: { pattern: 'paint', color: '#f0eee9' },
    door: { pattern: 'paint', color: '#b3aea6', roughness: 0.55 },
    trim: '#b3aea6',
    furniture: {
      wood: { pattern: 'wood', color: '#8a6b4c', color2: '#765a3e', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#cfc8bd', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8d8378', roughness: 0.95 },
      metal: '#2b2b2b',
      counter: { pattern: 'concrete', color: '#aaa59d', roughness: 0.6 },
      cabinet: { pattern: 'wood', color: '#8a6b4c', color2: '#765a3e', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#d8d1c5', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  int({
    id: 'lux-shikkui-walnut',
    name: '漆喰 × ウォールナット',
    catch: '白い壁に、深い木目',
    description: '艶のない漆喰の白と、深い色のウォールナット床。黒い細枠の建具と真鍮の金物が、ホテルのスイートのような落ち着きをつくります。',
    swatch: ['#f1ede6', '#5e4634', '#f6f4f0', '#2a2a2a'],
    floor: { pattern: 'woodFloor', color: '#5e4634', color2: '#4e3a2b', roughness: 0.45, size: 0.15 },
    wetFloor: { pattern: 'tileFloor', color: '#cfc8bd', roughness: 0.35, size: 0.6, size2: 1.2, tile: 2.4 },
    entranceFloor: { pattern: 'stone', color: '#9c948a', color2: '#8a8278', roughness: 0.7, size: 0.6, size2: 0.6 },
    wall: { pattern: 'plaster', color: '#f1ede6', color2: '#ebe6de', roughness: 0.97, normalStrength: 0.2 },
    accentWall: { pattern: 'wood', color: '#6a4f3b', color2: '#5a4231', roughness: 0.5 },
    ceiling: { pattern: 'paint', color: '#f6f4f0' },
    door: { pattern: 'wood', color: '#5e4634', color2: '#4e3a2b', roughness: 0.5 },
    trim: '#2a2a2a',
    furniture: {
      wood: { pattern: 'wood', color: '#5e4634', color2: '#4e3a2b', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#d9d2c6', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#7c6f62', roughness: 0.95 },
      metal: '#9a7a52',
      counter: { pattern: 'marble', color: '#efece6', color2: '#d8d2c8', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'wood', color: '#5e4634', color2: '#4e3a2b', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#cfc4b4', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  int({
    id: 'lux-washi-hinoki',
    name: '和紙 × 檜',
    catch: '光を柔らげる白、淡い木',
    description: '和紙のような柔らかい白の壁と、檜の淡い床。障子越しのような光と、低く抑えた家具で、静けさのある和のモダン。',
    swatch: ['#efe9dc', '#e2cfa6', '#f4f1ea', '#3a3a3a'],
    floor: { pattern: 'woodFloor', color: '#e2cfa6', color2: '#d4bf95', roughness: 0.6, size: 0.12 },
    wetFloor: { pattern: 'tileFloor', color: '#d9d2c5', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'stone', color: '#8f8a82', color2: '#7f7a72', roughness: 0.8, size: 0.6, size2: 0.6 },
    wall: { pattern: 'plaster', color: '#efe9dc', color2: '#e9e2d4', roughness: 0.98, normalStrength: 0.15 },
    accentWall: { pattern: 'woodSiding', color: '#c9b088', color2: '#b89f78', roughness: 0.7, size: 0.06 },
    ceiling: { pattern: 'plaster', color: '#f1ece1', color2: '#ebe5d9', roughness: 0.97, normalStrength: 0.1 },
    door: { pattern: 'wood', color: '#cdb589', color2: '#bea77c', roughness: 0.55 },
    trim: '#3a3a3a',
    furniture: {
      wood: { pattern: 'wood', color: '#a98a62', color2: '#967852', roughness: 0.55 },
      fabric: { pattern: 'fabric', color: '#e3dccf', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8a8070', roughness: 0.95 },
      metal: '#3a3a3a',
      counter: { pattern: 'wood', color: '#b89a6e', color2: '#a6885e', roughness: 0.5 },
      cabinet: { pattern: 'wood', color: '#b89a6e', color2: '#a6885e', roughness: 0.5 },
      rug: { pattern: 'tatami', color: '#d6cfa8', roughness: 1 },
    },
    lightKelvin: 2600,
  }),
  // ---- 線の少ない空間（標準・淡色・ホテルライク） ----
  int({
    id: 'hl-greige-hotel',
    vocab: { pendant: hlPendant(), chair: 'y', table: 'round' },
    name: 'ホテルライク・グレージュ',
    catch: '淡いグレージュ × 大判タイル',
    description: '淡いグレージュの壁と大判タイルの床、天井まで届くフルハイトドアで線を減らした、ホテルのように静かで上質な空間。石目のアクセントウォールと間接照明が陰影を添えます。',
    swatch: ['#ece8e2', '#cfc8bd', '#bdb6ab', '#6d5a48'],
    floor: { pattern: 'tileFloor', color: '#d3ccc1', roughness: 0.28, size: 0.6, size2: 1.2, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#cfc8bd', roughness: 0.4, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#a39c92', roughness: 0.45, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#ece8e2', roughness: 0.95, normalStrength: 0.08 },
    accentWall: { pattern: 'marble', color: '#c9c2b7', color2: '#b3aa9e', roughness: 0.45, size: 0.6, size2: 1.2 },
    ceiling: { pattern: 'paint', color: '#f6f5f2' },
    door: { pattern: 'paint', color: '#dcd6cc', roughness: 0.55 },
    trim: '#e3ded6',
    furniture: {
      wood: { pattern: 'wood', color: '#6d5a48', color2: '#5b4a3a', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#cbc3b6', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#a09688', roughness: 0.95 },
      metal: '#2b2b2b',
      counter: { pattern: 'marble', color: '#efedea', color2: '#d6d1ca', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'paint', color: '#d2cbc0', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#dbd3c6', roughness: 1 },
    },
    lightKelvin: 2800,
  }),
  int({
    id: 'hl-pale-beige',
    name: 'ペールベージュ',
    catch: '淡いベージュ × 幅広オーク',
    description: '淡いベージュでまとめた、やわらかく明るい空間。幅広のオーク床と、壁と同化するフルハイトドアで、広がりと統一感を感じられます。',
    swatch: ['#efe9e0', '#d6c2a6', '#e4d9c8', '#a88d6f'],
    floor: { pattern: 'woodFloor', color: '#d4c0a3', color2: '#cbb697', roughness: 0.5, size: 0.19, size2: 1.8 },
    wetFloor: { pattern: 'tileFloor', color: '#ddd5c8', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#b3a998', roughness: 0.5, size: 0.6, size2: 0.6 },
    wall: { pattern: 'plaster', color: '#efe9e0', roughness: 0.95, normalStrength: 0.08 },
    accentWall: { pattern: 'plaster', color: '#e2d6c5', roughness: 0.95, normalStrength: 0.1 },
    ceiling: { pattern: 'paint', color: '#f7f5f1' },
    door: { pattern: 'paint', color: '#e9e2d6', roughness: 0.55 },
    trim: '#ebe4d8',
    furniture: {
      wood: { pattern: 'wood', color: '#b89a78', color2: '#a3855f', roughness: 0.55 },
      fabric: { pattern: 'fabric', color: '#e3d9ca', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#c4b39c', roughness: 0.95 },
      metal: '#3a3530',
      counter: { pattern: 'marble', color: '#f1eee9', color2: '#ddd6cc', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'wood', color: '#cdb596', color2: '#bfa684', roughness: 0.55 },
      rug: { pattern: 'fabric', color: '#e8dfd1', roughness: 1 },
    },
    lightKelvin: 2800,
  }),
  int({
    id: 'hl-light-gray',
    name: 'ライトグレー',
    catch: 'ライトグレー × ホワイトオーク',
    description: '明るいグレーの壁と床に、ホワイトオークと黒の細いラインを効かせたミニマルな空間。凛とした透明感のある仕上がりです。',
    swatch: ['#e7e7e5', '#c9c9c6', '#dccbb1', '#2b2b2b'],
    floor: { pattern: 'tileFloor', color: '#c9c9c6', roughness: 0.3, size: 0.6, size2: 1.2, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#c4c4c1', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#8f8f8c', roughness: 0.5, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#e8e8e6', roughness: 0.95, normalStrength: 0.08 },
    accentWall: { pattern: 'plaster', color: '#bdbdba', roughness: 0.95, normalStrength: 0.1 },
    ceiling: { pattern: 'paint', color: '#f5f5f4' },
    door: { pattern: 'paint', color: '#dededb', roughness: 0.55 },
    trim: '#e2e2df',
    furniture: {
      wood: { pattern: 'wood', color: '#d7c3a4', color2: '#c7b08f', roughness: 0.55 },
      fabric: { pattern: 'fabric', color: '#bfbfbc', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8f8f8c', roughness: 0.95 },
      metal: '#1f1f1f',
      counter: { pattern: 'marble', color: '#eeeeec', color2: '#cfcfcc', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'paint', color: '#d9d9d6', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#d4d4d1', roughness: 1 },
    },
    lightKelvin: 3200,
  }),
  int({
    id: 'hl-greige-walnut',
    name: 'グレージュ×ウォールナット',
    catch: '落ち着いたグレージュ × 深い木目',
    description: 'グレージュの壁にウォールナットの木目を合わせた、落ち着きのある大人の空間。天井際の間接照明が壁をやわらかく照らします。',
    swatch: ['#e6e0d7', '#b6a894', '#5c4636', '#2b2b2b'],
    floor: { pattern: 'woodFloor', color: '#b8a894', color2: '#ad9c86', roughness: 0.45, size: 0.19, size2: 1.8 },
    wetFloor: { pattern: 'tileFloor', color: '#c8c0b4', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#8e877d', roughness: 0.5, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#e6e0d7', roughness: 0.95, normalStrength: 0.08 },
    accentWall: { pattern: 'woodSiding', color: '#5c4636', color2: '#4d3a2d', roughness: 0.55 },
    ceiling: { pattern: 'paint', color: '#f4f2ee' },
    door: { pattern: 'paint', color: '#d6cec2', roughness: 0.55 },
    trim: '#ddd6cb',
    furniture: {
      wood: { pattern: 'wood', color: '#5c4636', color2: '#4a382b', roughness: 0.45 },
      fabric: { pattern: 'fabric', color: '#c7bdaf', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8c8175', roughness: 0.95 },
      metal: '#2b2b2b',
      counter: { pattern: 'marble', color: '#ebe8e3', color2: '#cfc8be', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'wood', color: '#5c4636', color2: '#4a382b', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#cfc5b6', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  int({
    id: 'hl-dark-mortar',
    // 食卓は四角い天板・ペンダントなし（事例01: キッチンにつながる暗い色の四角いテーブル。照明器具を見せない）
    vocab: { pendant: 'none', table: 'plank' },
    lowKey: true,
    name: 'モルタル・陰影',
    catch: '深いトープのモルタル × 大判タイル',
    description: '壁と天井を深いトープのモルタル調で包み、窓から差し込む光と影を主役にした、ギャラリーのように静かな空間。黒のキッチンと大判の石目タイルで引き締めます。',
    swatch: ['#8b8279', '#7a726a', '#9b958d', '#1d1d1f'],
    floor: { pattern: 'tileFloor', color: '#a29b92', roughness: 0.32, size: 0.6, size2: 1.2, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#8e8880', roughness: 0.45, size: 0.3, size2: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'tileFloor', color: '#77716a', roughness: 0.5, size: 0.6, size2: 1.2, tile: 2.4 },
    wall: { pattern: 'plaster', color: '#8b8279', roughness: 0.95, normalStrength: 0.18 },
    accentWall: { pattern: 'plaster', color: '#6c645c', roughness: 0.95, normalStrength: 0.22 },
    ceiling: { pattern: 'plaster', color: '#7f776f', roughness: 0.95, normalStrength: 0.1 },
    door: { pattern: 'paint', color: '#7e766e', roughness: 0.6 },
    trim: '#6f6861',
    furniture: {
      wood: { pattern: 'wood', color: '#4a3b30', color2: '#3b2f26', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#b9b0a4', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#2a2a2c', roughness: 0.95 },
      metal: '#1b1b1c',
      counter: { pattern: 'marble', color: '#2b2b2d', color2: '#3a3a3c', roughness: 0.3, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'paint', color: '#1f1f21', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#8d857b', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  // ---- その他のテイスト ----
  int({
    id: 'natural-oak',
    name: 'ナチュラル',
    catch: 'オーク×白の明るい空間',
    description: '明るいオークの床と白い壁。やわらかな北欧家具で、光があふれる居心地のよい空間。',
    swatch: ['#c9a47a', '#f6f4f0', '#e7ddcc', '#8c9a7a'],
    floor: { pattern: 'woodFloor', color: '#c9a377', color2: '#b8905f', roughness: 0.55 },
    wetFloor: { pattern: 'tileFloor', color: '#d9d5cd', roughness: 0.6, tile: 1.8 },
    entranceFloor: { pattern: 'tileFloor', color: '#8f8a82', roughness: 0.7 },
    wall: { pattern: 'plaster', color: '#f6f4ef', roughness: 0.95, normalStrength: 0.12 },
    ceiling: { pattern: 'paint', color: '#fbfaf7' },
    door: { pattern: 'wood', color: '#caa57c', color2: '#b8905f', roughness: 0.6 },
    trim: '#e9e3d8',
    furniture: {
      wood: { pattern: 'wood', color: '#c29a6c', color2: '#a67c4f', roughness: 0.6 },
      fabric: { pattern: 'fabric', color: '#d9d2c4', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#8f9c80', roughness: 0.95 },
      metal: '#2b2b2b',
      counter: { pattern: 'paint', color: '#f4f3f0', roughness: 0.35 },
      cabinet: { pattern: 'wood', color: '#d4b48e', color2: '#c29f76', roughness: 0.6 },
      rug: { pattern: 'fabric', color: '#e6dfd1', roughness: 1 },
    },
    lightKelvin: 3000,
  }),
  int({
    id: 'modern-gray',
    name: 'モダン',
    catch: 'グレー×ブラックの洗練',
    description: '大判タイル調の床にグレーのアクセントクロス、ブラックのアイアン。都会的で落ち着いた空間。',
    swatch: ['#9a9893', '#ebeae7', '#4a4b4e', '#1f1f21'],
    floor: { pattern: 'tileFloor', color: '#a7a49e', roughness: 0.35, tile: 2.4 },
    wetFloor: { pattern: 'tileFloor', color: '#8d8a85', roughness: 0.5, tile: 1.8 },
    entranceFloor: { pattern: 'tileFloor', color: '#5e5b57', roughness: 0.5 },
    wall: { pattern: 'plaster', color: '#eceae6', roughness: 0.95, normalStrength: 0.12 },
    accentWall: { pattern: 'plaster', color: '#5b5c5f', roughness: 0.95, normalStrength: 0.4 },
    ceiling: { pattern: 'paint', color: '#f6f6f4' },
    door: { pattern: 'paint', color: '#e8e7e3', roughness: 0.5 },
    trim: '#3a3a3c',
    furniture: {
      wood: { pattern: 'wood', color: '#5a4636', color2: '#44352a', roughness: 0.5 },
      fabric: { pattern: 'fabric', color: '#77787a', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#3f4042', roughness: 0.95 },
      metal: '#1d1d1f',
      counter: { pattern: 'marble', color: '#eeede9', color2: '#9a9893', roughness: 0.25, size: 3.2, tile: 3.2 },
      cabinet: { pattern: 'paint', color: '#3b3b3d', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#8b8a86', roughness: 1 },
    },
    lightKelvin: 3500,
  }),
  int({
    id: 'nordic-white',
    name: '北欧',
    catch: 'ホワイトオーク×くすみカラー',
    description: '白っぽいホワイトオークの床に、くすみブルーのアクセント壁。シンプルで温かみのある北欧インテリア。',
    swatch: ['#dcc7a6', '#f5f3ee', '#8fa3b1', '#e3b7a0'],
    floor: { pattern: 'woodFloor', color: '#dcc4a0', color2: '#cfb48c', roughness: 0.6 },
    wetFloor: { pattern: 'tileFloor', color: '#e2dfd8', roughness: 0.6, tile: 1.8 },
    entranceFloor: { pattern: 'tileFloor', color: '#a7a29a', roughness: 0.7 },
    wall: { pattern: 'plaster', color: '#f5f3ee', roughness: 0.95, normalStrength: 0.12 },
    accentWall: { pattern: 'plaster', color: '#8ea2b0', roughness: 0.95, normalStrength: 0.3 },
    ceiling: { pattern: 'paint', color: '#fbfaf8' },
    door: { pattern: 'paint', color: '#f3f1ec', roughness: 0.5 },
    trim: '#efebe4',
    furniture: {
      wood: { pattern: 'wood', color: '#d2b38a', color2: '#bf9d72', roughness: 0.6 },
      fabric: { pattern: 'fabric', color: '#c9ccc8', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#dcae95', roughness: 0.95 },
      metal: '#2d2d2d',
      counter: { pattern: 'paint', color: '#f6f5f2', roughness: 0.35 },
      cabinet: { pattern: 'paint', color: '#eef0ee', roughness: 0.5 },
      rug: { pattern: 'fabric', color: '#efe9df', roughness: 1 },
    },
    lightKelvin: 2900,
  }),
  int({
    id: 'vintage-cafe',
    name: 'カフェ・ヴィンテージ',
    catch: 'ウォールナット×レンガ',
    description: '深い色の無垢床とレンガのアクセント壁、レザーのソファ。カフェのような味わい深い空間。',
    swatch: ['#6e4b33', '#b56e4b', '#efe8dc', '#3b2d22'],
    floor: { pattern: 'herringbone', color: '#7a5337', color2: '#5f3f28', roughness: 0.55 },
    wetFloor: { pattern: 'tileFloor', color: '#cfc8bb', roughness: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'brick', color: '#8c5a3e', color2: '#6f432c', roughness: 0.85 },
    wall: { pattern: 'plaster', color: '#efe8dc', roughness: 0.95, normalStrength: 0.5 },
    accentWall: { pattern: 'brick', color: '#b06a48', color2: '#8e4f33', roughness: 0.9 },
    ceiling: { pattern: 'paint', color: '#f4efe6' },
    door: { pattern: 'wood', color: '#6d4a31', color2: '#583b26', roughness: 0.55 },
    trim: '#4a3526',
    furniture: {
      wood: { pattern: 'wood', color: '#5e3f29', color2: '#4a311f', roughness: 0.5 },
      fabric: { pattern: 'leather', color: '#7a4a2c', roughness: 0.55 },
      fabric2: { pattern: 'fabric', color: '#5d6b58', roughness: 0.95 },
      metal: '#1c1a18',
      counter: { pattern: 'wood', color: '#7b5537', color2: '#5e3f28', roughness: 0.45 },
      cabinet: { pattern: 'paint', color: '#3e4a44', roughness: 0.55 },
      rug: { pattern: 'fabric', color: '#8e5b3f', roughness: 1 },
    },
    lightKelvin: 2700,
  }),
  int({
    id: 'hotel-like',
    name: 'ホテルライク',
    catch: '大理石×間接照明',
    description: '大理石調の床とダークトーンのアクセントに間接照明。ホテルのスイートのような上質な空間。',
    swatch: ['#e9e6e1', '#4a3f38', '#c7b299', '#1f1d1c'],
    floor: { pattern: 'marble', color: '#ebe8e3', color2: '#a8a198', roughness: 0.2 },
    wetFloor: { pattern: 'marble', color: '#e3dfd9', color2: '#9e978e', roughness: 0.3, tile: 1.8 },
    entranceFloor: { pattern: 'marble', color: '#4a4744', color2: '#8a8580', roughness: 0.3 },
    wall: { pattern: 'plaster', color: '#eeebe6', roughness: 0.95, normalStrength: 0.12 },
    accentWall: { pattern: 'woodSiding', color: '#4a3a2e', color2: '#3d2f25', roughness: 0.6 },
    ceiling: { pattern: 'paint', color: '#f5f3f0' },
    door: { pattern: 'wood', color: '#4c3a2d', color2: '#3b2c22', roughness: 0.45 },
    trim: '#2b2826',
    furniture: {
      wood: { pattern: 'wood', color: '#4a3a2e', color2: '#3a2c22', roughness: 0.4 },
      fabric: { pattern: 'fabric', color: '#c9bcab', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#403b38', roughness: 0.95 },
      metal: '#b39062',
      counter: { pattern: 'marble', color: '#2f2d2c', color2: '#8a8580', roughness: 0.2 },
      cabinet: { pattern: 'wood', color: '#4a3a2e', color2: '#3a2c22', roughness: 0.45 },
      rug: { pattern: 'fabric', color: '#b9ad9c', roughness: 1 },
    },
    lightKelvin: 2800,
  }),
  int({
    id: 'wa-modern',
    name: '和モダン',
    catch: '畳と木と障子の光',
    description: 'ナラの床と和紙のような塗り壁、落ち着いた木の家具。和のしつらえを現代的に。',
    swatch: ['#b58f63', '#ece5d6', '#c7c19a', '#3d3226'],
    floor: { pattern: 'woodFloor', color: '#b58d62', color2: '#9f774d', roughness: 0.6 },
    wetFloor: { pattern: 'tileFloor', color: '#a9a49a', roughness: 0.6, tile: 1.2 },
    entranceFloor: { pattern: 'stone', color: '#6d6a64', color2: '#5a5752', roughness: 0.8 },
    wall: { pattern: 'plaster', color: '#ece4d4', roughness: 0.95, normalStrength: 0.6 },
    accentWall: { pattern: 'plaster', color: '#9b8a6e', roughness: 0.95, normalStrength: 0.6 },
    ceiling: { pattern: 'plaster', color: '#eee7d8', color2: '#e8e0d0', roughness: 0.96, normalStrength: 0.2 },
    door: { pattern: 'wood', color: '#b08a60', color2: '#98734b', roughness: 0.6 },
    trim: '#8a6a47',
    furniture: {
      wood: { pattern: 'wood', color: '#8a6440', color2: '#6f4f31', roughness: 0.55 },
      fabric: { pattern: 'fabric', color: '#b9ae93', roughness: 0.95 },
      fabric2: { pattern: 'fabric', color: '#6f7358', roughness: 0.95 },
      metal: '#2a2724',
      counter: { pattern: 'wood', color: '#9c7650', color2: '#83603d', roughness: 0.5 },
      cabinet: { pattern: 'wood', color: '#a58158', color2: '#8c6a44', roughness: 0.55 },
      rug: { pattern: 'fabric', color: '#cfc4a8', roughness: 1 },
    },
    lightKelvin: 2800,
  }),
];

// 縁なしの淡い色の畳（和紙畳の白茶〜乳白。御社のご提案の小上がり・畳コーナー）
export const TATAMI: MatSpec = { pattern: 'tatami', color: '#d8d0bb', color2: '#bdb49d', roughness: 0.88 };

export type TimeOfDay = 'morning' | 'day' | 'evening' | 'night';

export interface DesignOptions {
  /** 標準仕様（建具・窓・照明の納まり） */
  specId: string;
  /** 仕様の細かな調整 */
  specPatch?: import('./spec').SpecPatch;
  exteriorId: string;
  interiorId: string;
  roofOverride?: RoofType;
  /** 屋根勾配の上書き（寸。10 に対する立ち上がり） */
  roofPitch?: number;
  wallColorOverride?: string;
  timeOfDay: TimeOfDay;
  furniture: boolean;
  /** 軒の出の上書き (mm)。0 で軒なし */
  eaves?: number;
  /** 白模型（スタディ模型）表示: 仕上げを白いクレイにする */
  clay?: boolean;
  /** 想定の街並み（隣家）の見せ方: 省略 = 淡い量塊（主役の家だけに色と素材）、'color' = 色付きの家並み */
  townLook?: 'color';
  /** コーディネート: 部位ごとに選んだ商品（部位 id → 商品 id）。テイストの既定に重ねる */
  finishes?: Record<string, string>;
  /** コーディネート: 部位ごとの品番・メモ（カタログに無い正確な品番を書く。資料・図面の仕上げ表に出る） */
  finishNotes?: Record<string, string>;
  /** 床・壁の割付（張る向き・継ぎ目のずらし・起点）。部位 id → 割付。12 点の素材（heroList.ts）にだけ効く */
  layouts?: Record<string, import('./heroList').HeroLay>;
  /** 焼く光の日時（月・日・時。日本標準時）。無ければ冬至の 12 時 */
  lightAt?: { month: number; day: number; hour: number };
  /** 焼いた光の部屋の明るさ（露出）の手直し。「部屋 id:時間帯」→ 段（1 = 2 倍）。無い部屋は、焼いた光から決めた値 */
  roomExposure?: Record<string, number>;
}

export const DEFAULT_DESIGN: DesignOptions = {
  specId: 'minimal-lines',
  exteriorId: 'hl-jolypat-grey',
  // 施工事例の内装は、グレーの塗り壁 × オーク（天井は壁と同じ色の平らな天井）が最多（docs/HOMELANDICK_STYLE.md）
  interiorId: 'hl-grey-oak',
  timeOfDay: 'day',
  furniture: true,
};

export function exteriorById(id: string) {
  return EXTERIOR_STYLES.find((s) => s.id === id) ?? EXTERIOR_STYLES[0];
}
export function interiorById(id: string) {
  return INTERIOR_STYLES.find((s) => s.id === id) ?? INTERIOR_STYLES[0];
}

/**
 * 昼・朝の LDK の天井に、ダウンライトの器具（小さな丸）を見せるか。
 * 2026-12-22 局長の判断で実物に寄せた: 御社の建った家は、昼の写真でもダウンライトが写る（事例ライブラリ 15/18）。
 * 陰影のテイスト（lowKey）は、天井を 1 枚の暗い面のまま見せるので出さない。点検用の切り替え __NO_DAY_LAMPS で、どのテイストも出さない
 */
export function dayLampsShown(int: Pick<InteriorStyle, 'lowKey'>): boolean {
  return !(globalThis as { __NO_DAY_LAMPS?: boolean }).__NO_DAY_LAMPS && !int.lowKey;
}
