/**
 * 「3D の絞り込みと質の向上」（docs/specs/focus-3d）の入・切。1 つの変更に 1 つのスイッチ。既定はすべて切で、切なら着手前（印 before-focus-3d）と同じ動き。
 *
 * 試すとき: URL に ?focus=all（全部入れる）・?focus=fastRead,focusMode（選んで入れる）・?focus=off（全部切る）。
 * 点検の道具からは globalThis.__FOCUS = { fastRead: true, … }。裏の働き手（Web Worker）へは focusState() を渡す。
 */
import { perseTool } from './toolMode';
export type FocusSwitch =
  /** 平面の読み取り: 関係しない線を、距離を測る前に外す（結果は同じ） */
  | 'fastRead'
  /** 平面の読み取りを裏の働き手で動かし、画面を止めない */
  | 'readInWorker'
  /** 素材の写真を軽い形式で読む */
  | 'lightPhotos'
  /** 家を作り直すとき、変わっていない部品を使い回す */
  | 'reuseParts'
  /** 見積・動画を画面から外す */
  | 'focusMode'
  /** 寸法で形が決まる造作（カウンター・棚・壁面収納・テレビボード・ニッチ・腰壁）を、3D の家具の道具で置く・直す */
  | 'joinery'
  /** よく使う 12 点の素材を、実寸の割付（板幅・目地・起点）で作る */
  | 'heroMats'
  /** 下がった床（玄関の土間など）に面する外壁の、室内側の足元のすき間を塞ぐ */
  | 'wallFeet'
  /** 玄関ドアのまわりを、ドアと同じ土間の高さに合わせる（ドアの下 18cm を基礎の帯が隠し、上に同じだけすき間が空いていた） */
  | 'entryLevel'
  /** 玄関ドアの取っ手と明かり取りを、吊元がどちらでも外側に付ける（室内の側には短い取っ手） */
  | 'doorFace'
  /** 部屋の開き戸に戸当たりを付ける（戸先のすき間から、向こうの部屋の光が線に見えるのを防ぐ） */
  | 'doorStops'
  /** 影の板・光の面を、隅の陰影の計算（GTAO）から外し、浮かせた家具の底に影の板を置かない */
  | 'cleanShade'
  /** 室内の光: Blender（Cycles）で先に計算した光を貼る。露出は部屋ごとに固定する */
  | 'bakedLight'
  /** 決めの 1 枚: 歩く画面と同じ形・カメラ・日時・素材を、Blender（Cycles）で描く */
  | 'heroShot'
  /** 近くの木・低木・下草の葉を、札の絵ではなく 1 枚ずつの形で作る */
  | 'realPlants'
  /** 想定の隣家を、白い塊ではなく、外壁・屋根・サッシ・樋のある控えめな色の家にする */
  | 'townDetail'
  /** 玄関の靴箱に、扉の割付と取っ手を付ける（切だと 1 つの箱） */
  | 'shoeDoors'
  /** 日照: 日の出入りを公表値に合わせる、季節と朝・昼・夕を 1 回で切り替える、影の範囲を建物と視点に合わせる、高さ・真北の推定を画面に出す */
  | 'sunView';

// パースと日照だけのツール（perse.html）は、初めから全部入り。元のツール（index.html）の既定は切のまま
const ALL: readonly FocusSwitch[] = ['fastRead', 'readInWorker', 'lightPhotos', 'reuseParts', 'focusMode', 'joinery', 'heroMats', 'wallFeet', 'entryLevel', 'doorFace', 'doorStops', 'cleanShade', 'bakedLight', 'heroShot', 'realPlants', 'townDetail', 'shoeDoors', 'sunView'];
const DEFAULT_ON: ReadonlySet<FocusSwitch> = new Set();

type State = Partial<Record<FocusSwitch, boolean>>;
const store = globalThis as { __FOCUS?: State; location?: { search?: string } };

function fromUrl(): State | undefined {
  const v = new URLSearchParams(store.location?.search ?? '').get('focus');
  if (v == null) return undefined;
  const on = new Set(v.split(','));
  return Object.fromEntries(ALL.map((k) => [k, v === 'all' || on.has(k)]));
}
store.__FOCUS ??= fromUrl();

export function focusOn(name: FocusSwitch): boolean {
  return store.__FOCUS?.[name] ?? (DEFAULT_ON.has(name) || perseTool());
}
/** いまの入・切を全部（裏の働き手へ渡す・記録する） */
export function focusState(): Record<FocusSwitch, boolean> {
  return Object.fromEntries(ALL.map((k) => [k, focusOn(k)])) as Record<FocusSwitch, boolean>;
}
