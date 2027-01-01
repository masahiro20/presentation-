import type { RepairLeft, RepairStage } from './repair';
/**
 * 建物モデル（間取り解析の結果）
 *
 * 座標系: 平面図の見た目どおり x→右, y→下 (mm)。
 * 図面の上方向 (-y) が「図面上の北」。真北とのずれは BuildingModel.northAngleDeg で表す。
 */

export interface Vec2 {
  x: number;
  y: number;
}

export type RoomType =
  | 'ldk'
  | 'living'
  | 'dining'
  | 'kitchen'
  | 'japanese'
  | 'bedroom'
  | 'kids'
  | 'study'
  | 'bath'
  | 'washroom'
  | 'toilet'
  | 'entrance'
  | 'hall'
  | 'stairs'
  | 'closet'
  | 'storage'
  | 'balcony'
  | 'porch'
  | 'garage'
  // 外構（家の外の区画。延床面積に入らない）
  | 'carport'
  | 'parking'
  | 'deck'
  | 'terrace'
  | 'shed'
  | 'void'
  | 'other';

/** ガレージの建て方: ビルトイン（家の中）／後付け（家に接して別に建てる。GAW など）／離れ（家から離れて建つ） */
export type GarageKind = 'builtin' | 'attached' | 'detached';

/** shutter = ガレージのシャッター（壁いっぱいの開口。閉じたスラット付きのパネルで描く） */
export type OpeningKind = 'window' | 'door' | 'sliding' | 'entrance' | 'open' | 'shutter';

/**
 * 室内の戸（開き戸・引戸）の仕上げ。戸の種類（OpeningKind）とは別に、戸 1 枚ごとに選ぶ（core/doorFinish.ts）:
 * blend = クロスになじむ戸（壁と同じ色・枠を見せない・天井まで）／wood = 木の戸（造作と同じ木。木目は縦）／
 * glass = ガラスの戸（細い框に透明ガラス）／frosted = すりガラスの戸（細い框に乳白のガラス）
 */
export type DoorFinish = 'blend' | 'wood' | 'glass' | 'frosted';

/** 窓の種類（高さ・腰高の決定に使う） */
export type WindowStyle = 'hakidashi' | 'koshi' | 'small' | 'high' | 'slit' | 'none';

export interface Wall {
  id: string;
  a: Vec2;
  b: Vec2;
  thickness: number;
  exterior: boolean;
  /** 外部側の法線の向き (a→b に対して左=+1 / 右=-1)。外壁のみ意味を持つ */
  outsideSign?: 1 | -1;
  /** 端部が他の壁と接続しているか（3D生成時の端面省略に使う） */
  joinedA?: boolean;
  joinedB?: boolean;
  /** この壁だけの仕上げ: true = アクセント（外壁ならテイストのアクセント材、内壁ならアクセントクロス）、false = 通常に戻す。省略時はテイストの決まり */
  accent?: boolean;
  /** この外壁 1 枚だけの仕上げ（商品 id か #rrggbb）。core/wallPaints.ts */
  finish?: string;
  /**
   * 壁の天端の高さ（その階の床からの mm）の指定。袖壁（2,400 など）・腰壁（1,100）・パラペット（軒より高く立ち上げる）。
   * 無ければ自動（天井まで／外壁は軒まで／バルコニーの縁は手すり壁 1.1m）
   */
  topMm?: number;
  /** 下屋の屋根より高く立ち上がるパラペット（立面図から読んだ範囲と高さだけ。t0・t1 = a 点からの mm、topMm = その階の床からの天端）: parser/elevationParapet・scene/parapet3d */
  parapets?: { t0: number; t1: number; topMm: number }[];
  /**
   * バルコニーの外まわりの壁の描かれ方（図面から読んだとき）: rail = 細い線の手すり（手すり壁 1.1m）、
   * wall = 壁の太さの塗りで描かれた壁（同じバルコニーに細い線の手すりがある図面では、袖壁・目隠しの壁として天井まで立てる）。
   * 省略 = 分からない（両側が屋外のバルコニーの縁は、今までどおり手すり壁 1.1m）
   * 1 階の庭（坪庭・中庭）を囲う塀で、上の階の同じ位置にも壁が描かれているものにも wall を付ける（2 層分の目隠しの壁）
   */
  balconyEdge?: 'rail' | 'wall';
  /**
   * R 壁（円弧の壁）の弦: 円の中心と半径（mm）。同じ円の弦は 3D でなめらかな 1 枚の曲面としてつなぐ（core/arcWalls.ts）。
   * mid は円弧の中ほどの角度（rad。仕上げの模様を弦の継ぎ目で切らないための基準）。両端が円から外れた弦は、ふつうの壁として扱う
   */
  arc?: { cx: number; cy: number; r: number; mid?: number };
  /**
   * 図面での描き方（壁を色で塗る図面を読んだときだけ付く。parser/thinLines.ts）:
   * cut = 壁の色で塗られている（床から 1m で切られた壁 = 天井までの壁。吹抜の縁でも手すりに置き換えない）／
   * thin = 塗りの無い細い 2 本線（手すり・腰壁・見切りかもしれない）
   */
  drawn?: 'cut' | 'thin';
  /** 吹抜の縁の壁が、図面で腰壁として描かれている（塗りの無い、壁の太さの 2 本線。parser/voidEdges.ts）。人の指定が無ければ 3D は腰壁で立てる */
  guard?: 'half';
}

/** 部屋ごとの床仕上げの上書き（省略時は部屋の種類から: 水まわりはタイル、和室は畳、玄関・ガレージは土間） */
export type FloorFinish = 'wood' | 'tile' | 'tatami' | 'doma';
export const FLOOR_FINISH_LABEL: Record<FloorFinish, string> = { wood: 'フローリング', tile: 'タイル', tatami: '畳', doma: '土間（モルタル・タイル）' };

export interface Opening {
  id: string;
  wallId: string;
  kind: OpeningKind;
  /** 壁の a 点からの距離 (mm) */
  t0: number;
  t1: number;
  /** 床からの腰高 (mm) */
  sill: number;
  /** 開口高さ (mm) */
  height: number;
  windowStyle?: WindowStyle;
  /** 開き戸のヒンジが t0 側か */
  hingeAtStart?: boolean;
  /** 開き戸の開く側 (壁の法線 +1/-1) */
  swingSide?: 1 | -1;
  /** 解析の確信度 0..1 */
  confidence?: number;
  /**
   * 勝手口・ガレージの通用口（玄関ではない、外へ出る開き戸）。kind は 'door'。
   * 3D では庇・ポーチを付けず、外開きの勝手口ドア（上半分ガラス）と踏み段だけにする
   */
  service?: boolean;
  /** 玄関の標準の庇を 3D に付けない（立面図に庇が描かれていない、または読んだ庇を canopies に置いた） */
  noCanopy?: boolean;
  /**
   * 腰高・高さの出どころ: 立面図の窓の線から読んだ／設計の 3D データで測った／造作から決めた（カウンター席の前の窓は、カウンターの天端から立ち上がる横長の窓）／
   * note = 平面図の窓の札（天井付・床付・FL+ と 5 桁の呼称）から読んだ。
   * eave = 図面からは読めず、下がった軒の下に納まるよう決めた推定（core/wallTop）。
   * 図面どおり・造作どおり・軒なりの高さなので、仕様の「サッシ上端＝天井」でそろえ直さない
   */
  heightFrom?: 'elevation' | '3d' | 'joinery' | 'note' | 'eave';
  /**
   * 図面の窓の記号から読んだ開き方: awning = すべり出し（外に三角の記号。人は出入りしない）／fix = FIX（ガラスの線が端から端まで）／slide = 引違い。
   * 高さは平面図に無いが、設計の意図は記号に出る: すべり出しは高い位置の横長、居間・畳コーナーの FIX は床に近い高さからの大きな窓
   */
  sash?: 'awning' | 'fix' | 'slide';
  /**
   * 室内窓（部屋と部屋の間の壁のガラス: FIX・引違い。図面で通り口の印が無い窓の記号）。kind は 'window'。
   * 仕様の「サッシ上端＝天井」でそろえ直さず、カーテン・水切りも付けない。採光の窓にも数えない
   */
  interior?: boolean;
  /**
   * 室内の戸（kind が 'door'・'sliding'）の仕上げ。省略時はテイストの決まり
   * （壁と同じ色のフラット扉。LDK とホール・廊下・玄関の間だけ細い框のガラス戸）
   */
  finish?: DoorFinish;
  /**
   * 開き戸の板の形（kind が 'door'・'entrance' のときだけ意味を持つ。無ければ片開き）。図面の戸の記号から読む（parser/doorLeaves.ts）:
   * double = 両開き（向かい合う円弧 2 つ。観音開きの仏間・収納）／oyako = 親子（大小の円弧。大きい方が hingeAtStart の側）／
   * fold = 折れ戸（くの字の記号。クロゼット・浴室）。swingSide は板が出る側
   */
  leaf?: DoorLeaf;
  /** 折れ戸の板の枚数: [始点側に寄せて畳む枚数, 終点側に寄せて畳む枚数]（2 枚 1 組。[2,0] = 片側 2 枚、[2,2] = 両側へ 2 枚ずつ）。無ければ幅から決める */
  foldPanels?: [number, number];
  /** 親子ドアの子扉（小さい方）の幅 mm。無ければ開口幅の 1/3 */
  subLeaf?: number;
}

/** 開き戸の板の形: 両開き／親子／折れ戸 */
export type DoorLeaf = 'double' | 'oyako' | 'fold';

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  /** 壁芯ベースの外形 (時計回り/反時計回りは問わない) */
  polygon: Vec2[];
  /** 面積 (㎡) */
  area: number;
  labelPos: Vec2;
  /** 図面に書かれていた帖数 */
  labeledTatami?: number;
  /** 階段の昇り方向などの補助情報 */
  stairDir?: 'up' | 'down';
  /** 室名が図面に無く、隣の部屋から推定した名前 */
  inferred?: boolean;
  /** ガレージの建て方（type が garage のとき。省略時は外形との位置から判定: 家の中ならビルトイン） */
  garageKind?: GarageKind;
  /** この部屋だけの天井高 (mm)。無ければ階の天井高（LDK と水まわりだけ 3,500 などの部分的な高天井） */
  ceilingHeight?: number;
  /** この部屋だけの床仕上げ（3D で床をクリックして変える）。無ければ部屋の種類から */
  floorFinish?: FloorFinish;
  /** 床の FL からの段差 (mm)。小上がり +300〜400、ダウンリビング −300〜400、中二階 +1,400 など。無ければ 0（玄関の土間は isDomaRoom で −180） */
  floorOffset?: number;
  /** 壁の無い所で、大きな部屋からこの範囲だけを切り出した区画（スキップフロア）。作り直しのたびに同じ範囲で切り直す */
  cut?: { minX: number; minY: number; maxX: number; maxY: number };
  /** 吹抜（type 'void'）の落下防止の種類。無ければテイスト（仕様）の既定 */
  voidGuard?: VoidGuard;
  /** 壁の無い吹抜の縁のうち、続きの腰壁にそろえて腰壁で立てる所（parser/voidEdges.ts）。人の指定が無いときだけ使う。
   *  polygon の i 番目の辺の、割合 t0〜t1（座標で持つと、階を動かしたときに置いていかれる） */
  lowEdges?: { i: number; t0: number; t1: number }[];
  /**
   * 中庭（上は空・屋根なし）として扱う屋外の区画（type 'balcony'）。方眼の用途「中庭（屋根なし・上は空）」で付く。
   * 室名に「庭」の無い区画でも中庭にできる（室名に「中庭・坪庭・光庭」とあれば、印が無くても中庭）
   */
  court?: boolean;
  /** 四方が壁で、図面に戸が描かれていない収納（戸に通り口の印を付ける描き方の家）。戸は推定で置かず「要確認」にする */
  doorNotDrawn?: boolean;
}

/** 吹抜の落下防止: 腰壁／腰壁＋ガラス／スチール手すり／アイアン手すり／ガラス手すり／天井までの壁 */
export type VoidGuard = 'half' | 'halfGlass' | 'steel' | 'iron' | 'glass' | 'wall';
export const VOID_GUARDS: readonly VoidGuard[] = ['half', 'halfGlass', 'steel', 'iron', 'glass', 'wall'];
// steel = 御社の施工事例の形（黒の細いフラットバーの支柱＋上の手すり＋横桟 1 本）。iron = 縦の細い丸棒を 100mm 間隔で並べた形（小さなお子さまのいるご家庭向け）
export const VOID_GUARD_LABEL: Record<VoidGuard, string> = { half: '腰壁', halfGlass: '腰壁＋ガラス', steel: '鉄骨手すり（細い黒のフレーム＋横桟）', iron: '鉄骨手すり（縦格子・細い丸棒）', glass: 'ガラス手すり', wall: '壁（天井まで）' };
/** 床の段差のプリセット（FL からの mm） */
export const FLOOR_OFFSET_PRESETS: { label: string; v: number }[] = [
  { label: '段差なし', v: 0 },
  { label: '小上がり +300', v: 300 },
  { label: '小上がり +400', v: 400 },
  { label: 'ダウンリビング −300', v: -300 },
  { label: 'ダウンリビング −400', v: -400 },
  { label: '中二階 +1,400', v: 1400 },
];
/** 室名から分かる床の段差（小上がり → +400、ダウンリビング・ダウンフロア → −400）。分からなければ undefined */
export function floorOffsetByName(name: string): number | undefined {
  const n = (name ?? '').normalize('NFKC');
  if (/小上がり|小上り|小上|段上がり/.test(n)) return 400;
  if (/ダウンリビング|ダウンフロア|ピットリビング|ダウンダイニング/.test(n)) return -400;
  return undefined;
}

export interface Stair {
  id: string;
  /** 軸平行矩形 */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** 'straight' = 直階段, 'u' = 折り返し階段（中央は腰壁）, 'uOpen' = コの字階段（中央が吹抜で、奥の踊り場で回る）, 'l' = かね折れ階段 */
  kind: 'straight' | 'u' | 'uOpen' | 'l';
  /** 折り返し・かね折れで曲がる向き（昇る人から見て）。省略時: 折り返しは左、かね折れは右 */
  turn?: 'left' | 'right';
  /** 昇り口のある辺（n = 図面の上側 = minY） */
  entry: 'n' | 's' | 'e' | 'w';
  /** 上階へ昇る階段か（上階側に記載された DN 階段は false） */
  goesUp: boolean;
  /** 図面に書かれた段数（「14段」など）。省略時は階高から推定 */
  steps?: number;
  /** かね折れ階段の 1 列の幅（mm）。図面で列の幅が読めたとき（半間 = 910 など）。省略時は 1,000 まで */
  flightWidth?: number;
  /** 図面の段の線の間隔（mm = 図面の踏面）。直階段の段数を、長さ ÷ この間隔で決める（段数の注記が無いとき） */
  treadPitch?: number;
  /** 角 1 つの段数（コの字階段の角）: 1 = 四角い踊り場（既定）、2 = 斜めの線 1 本で 2 段の回り段、3 = 3 段回り。図面の角の斜めの線から読む */
  cornerSteps?: 1 | 2 | 3;
  /**
   * 折り返し階段で、折り返した先の列が、階段の範囲の昇り口の縁を越えて手前へ伸びる長さ（mm）。
   * 上の階の図面の階段の範囲が、下の階より昇り口の側へ長いとき = 先の列が、下の階のホール・LDK の上を渡って上の階に着く階段
   * （事例02: 1 階の階段室は 1 間角、2 階の図では 910 長い。昇り口の数段 → 踊り場 → 折り返して、ホールの上を渡る）。
   * 階段室の範囲（minX…）は変えない。中央の腰壁は立てず、先の列の両脇に手すりが付く。上の階の床の穴は、伸びた分だけ広がる
   */
  overrun?: number;
  /** コの字階段の奥の列の長さ（mm。図面の段の線の並びの範囲）。列の幅（角の升の大きさ）=（階段の幅 − これ）÷ 2。無ければ列の幅 910 */
  midRun?: number;
  /**
   * 斜めに振れた直階段の傾き（度。図面で時計回りが正）。minX…maxY は、傾きを戻した四角（中心は同じ）。
   * 3D・図面は、四角の中心のまわりにこの角度だけ回して描く（core/stairs.ts の stairQuad・tiltPoint）。直階段だけが持つ
   */
  tilt?: number;
  /**
   * 昇り口の広い段（ひな壇）の段数: 最初の n 段を、階段室の幅いっぱいの台にする（コの字階段の最初の列）。
   * 図面では、最初の列の段の線が列の外（中央の吹抜・向かいの列の下）まで伸びた、入れ子の四角で描かれる。
   * いちばん上の台は奥の壁まで続き、その上に回り段・奥の列が載る（御社のご提案: 厚い板の 4 段のひな壇＋その先は壁からの片持ち）
   */
  wideSteps?: number;
  /**
   * ひな壇の形: full = どの台も階段室の幅いっぱい（既定）／corner = 1 段目は幅いっぱい、2 段目から上は手前と脇の 2 方向に下りる角のひな壇
   * （図面では、最初の列の壁の角から、大きさの違う四角が入れ子に描かれる）
   */
  wideShape?: 'full' | 'corner';
  /**
   * 図面から読んだ、吹抜側の手すりの作り（コの字階段の吹抜を囲む二重線 = 腰壁 など）。
   * こだわり指定の手すり（look.rail）があれば、そちらが優先
   */
  rail?: StairRail;
  /** こだわり指定（参考資料）から決めた、階段の手すり・段数。3D と図面の段数に反映する（core/focus.ts の applyFocus が入れる） */
  look?: StairLook;
  /**
   * 途中の高さの床（Floor.midLevels の id）から昇り始める／途中の床に着く階段。無ければ階の床から・上の階の床まで。
   * 上の階の図の「降りる階段」は、1 つ下の階の途中の床の id を持つ（core/midLevels.ts）
   */
  fromMid?: string;
  toMid?: string;
  /**
   * 図面の段の線から読んだ列の並び（昇る順）。あれば、段はこのとおりに並ぶ（段数 = 踏面と踊り場の数 ＋ 上がり切りの 1 段）。
   * 列ごとに長さ・幅が違う階段（昇り始めは階段室の幅いっぱい、踊り場から先は半分の幅など）だけが持つ
   */
  flights?: StairFlight[];
  /** 折り返しの中央の壁が、上の階の腰の高さまで立つ（上の階の図で、壁の太さの帯の先の列の側に、手すりが帯の端まで付いて描かれている。parser/stairMidWall.ts） */
  midWallUp?: boolean;
  /**
   * その階の図に段が描いてある範囲（切断線まで。parser/drawnStairs.ts）。範囲（minX…maxY = 階段の全長。3D・段数はこちら）の中の割合で、
   * s = 昇り口の辺からの奥行、t = 昇る人の左手の辺からの幅。全長が描いてある・分からないときは無い。mm の四角は core/stairs.ts の drawnRectOf
   */
  drawn?: { s0: number; s1: number; t0: number; t1: number };
}

/** 階段の列 1 つ。位置は範囲（minX…maxY）の中の割合: s = 昇り口の辺からの奥行、t = 昇る人の左手の辺からの幅。s0 → s1 が昇る向き */
export interface StairFlight {
  /** 踏面の数（踊り場は 1） */
  n: number;
  s0: number;
  s1: number;
  t0: number;
  t1: number;
  landing?: boolean;
  /** 曲がった先の列（奥の辺に沿って進む列）: t0 → t1 が昇る向き（s0 < s1 は列の幅） */
  across?: boolean;
  /**
   * 回り段・段差で分かれた踊り場（図の斜めの線・踊り場の中央の線のとおり）: 段ごとの多角形（昇る順。[s, t] の割合）。
   * 最初の 2 点がその段に上がる縁、最後の 2 点が次の段へ上がる縁。s0…t1 は曲がり角の範囲、n = 多角形の数
   */
  polys?: [number, number][][];
}

/**
 * 階段のつくり: 鉄骨（両側の黒い鋼板のささら桁に踏板。御社の施工事例の形）／木のスケルトン（両側の側板）／箱階段（蹴込みあり）／片持ち（踏板だけ）。
 * 家に 1 つ: コーディネートの「階段」の品目で決まる（coordinate/catalog の stairBuildOf）。3D・説明文・仕様書・見積が同じ選択を見る
 */
export type StairBuild = 'steel' | 'woodSkeleton' | 'box' | 'cantilever';
/** 階段の手すり: アイアン（細いフラットバーの支柱＋上の手すり＋横桟 1 本）／ガラス／腰壁／木／なし */
export type StairRail = 'bar' | 'glass' | 'wall' | 'wood' | 'none';
/**
 * 鉄骨階段の桁: 両側のささら桁（まっすぐな鋼板。御社の施工事例の形）／中央の力桁 1 本／
 * 稲妻ささら（段の形に折れた細い鋼板＋木の蹴込み板。御社のご提案パースの形）。指定が無ければテイストの決まり
 */
export type StairStringer = 'side' | 'center' | 'zigzag';
/** 踏板の色: 床に合わせる（既定）／オーク／ウォールナット／白／黒／モルタル（左官調） */
export type StairTread = 'floor' | 'oak' | 'walnut' | 'white' | 'black' | 'mortar';
/** 鉄の骨組み・手すりの色: 黒（既定）／白 */
export type StairFrame = 'black' | 'white';
/** 階段ごとの指定（こだわりの参考資料から）。つくりは家に 1 つなのでここには入れない */
export interface StairLook {
  rail?: StairRail;
  /** 指定の段数（図面の読み取り・階高からの推定より優先） */
  steps?: number;
  /** 鉄骨階段の桁（省略 = テイストの決まり: 白い内装は稲妻ささら、ほかは両側のささら桁） */
  stringer?: StairStringer;
  /** 踏板の色（省略 = 床に合わせる） */
  tread?: StairTread;
  /** 鉄の骨組み・手すりの色（省略 = 黒） */
  frame?: StairFrame;
}

/** 天井の凹み（mm。図面座標の四角）。天井の面から depth だけ上がる */
export interface CeilingRecess {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  depth: number;
  /** 図面に間接照明と書いてある */
  light?: boolean;
  /** 図面の文字 */
  text?: string;
}

/** 壁のくぼみ（ニッチ）。a–b = 部屋に開いた面の線、dir = 奥の向き（長さ 1）、depth = 奥行 (mm)。sill は床からの下端 */
export interface Niche {
  id: string;
  a: Vec2;
  b: Vec2;
  dir: Vec2;
  depth: number;
  sill: number;
  height: number;
  /** 下端・高さが図面に無く、標準の高さで仮に置いた */
  guess?: boolean;
  /** 図面の文字 */
  text?: string;
}

/** コンセント・スイッチの位置。x・y = 壁の面 (mm)、h = 床から器具の中心まで (mm)、rot = 壁に沿う向き（家具と同じ） */
export interface Outlet {
  id: string;
  x: number;
  y: number;
  rot: number;
  h: number;
  kind?: 'outlet' | 'switch';
}

export interface Floor {
  level: number; // 1 = 1階
  /** 地盤面(GL)からの床高さ (mm) */
  elevation: number;
  /** 階高 (mm) */
  height: number;
  /** 天井高 (mm) */
  ceilingHeight: number;
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
  stairs: Stair[];
  /** 建物外形（外壁芯） */
  outline: Vec2[][];
  /** 図面の記号から読み取った家具・設備（図面どおりの位置・向き。自動配置より優先） */
  planItems?: FurnitureItem[];
  /** 家具の判定に使った図面の長方形（修正画面で直した答えを記号辞書に覚えるため） */
  symbolCandidates?: { id: number; cx: number; cy: number; w: number; h: number; inner: number; arcs?: number; roomId: string; kind?: FurnitureKind }[];
  /** 図面の記号から読み取った外構（車・植栽。図面座標 mm） */
  exterior?: { cars: { x: number; y: number; rot: number }[]; trees: { x: number; y: number; r: number }[]; steps?: ExteriorStep[]; fences?: ExteriorFence[]; lattices?: ExteriorLattice[] };
  /** 図面に書かれた設計士のメモ（吹き出しの説明文） */
  notes?: { text: string; x: number; y: number; roomId?: string }[];
  /** 図面の高さの書き込み（CH・FL±・階高・段差など。parser/heightNotes.ts）。3D に入れたものと、図面だけでは決まらず確かめてもらうもの */
  heightNotes?: HeightNote[];
  /** 図面に破線と文字で描かれた天井の凹み（カーテンBOX・折上げ天井。parser/ceilingMarks.ts） */
  ceilingRecesses?: CeilingRecess[];
  /** 図面に注記と線で描かれたニッチ（parser/nicheMarks.ts） */
  niches?: Niche[];
  /** コンセント・スイッチ（人が置いたもの。造作とのぶつかりの点検に使う） */
  outlets?: Outlet[];
  /**
   * 柱（修正画面で置いた柱）。その階の床から上の階の床（最上階は軒）まで立つ。
   * 2 階の張り出し（オーバーハング）の足元の柱は 1 階に置く。通し柱は 1 階に置き、2 階の上まで通る
   */
  posts?: Post[];
  /**
   * 方眼の作り直しで、設計を変えていないのに床面積の数え方が動いた分 (㎡)。
   * 方眼は 1 か所触るたびに壁から部屋を作り直し、その結果は読み取りのときと少し違う（部屋名を直しただけで 1〜2㎡、階によっては 5㎡ 以上）。
   * この分を引き戻して、延床・見積が「形を変えた分」だけで動くようにする（core/floorArea.ts の floorAreaSummary）。
   * self = この階の床面積の数え方が動いた分／upper = この階を作り直したことで、すぐ上の階の数え方（階段室の吹抜）が動いた分／garage = この階の車庫の面積が動いた分
   */
  areaDrift?: { self: number; upper?: number; garage?: number };
  /**
   * 途中の高さの床（この階の床と上の階の床の間にある床。中間のホール・スキップフロア）。階は増やさない（面積・上下階の対応は変わらない）。
   * core/midLevels.ts
   */
  midLevels?: MidLevel[];
}

/** 途中の高さの床 */
export interface MidLevel {
  id: string;
  /** 図面の室名（「ホール」など） */
  name?: string;
  polygon: Vec2[];
  /** この階の床からの高さ (mm) */
  offsetMm: number;
  /** 図の段数から決めた高さ: この床までの蹴上の数／階から階までの蹴上の数。あるときは、階高 × 割合が高さ（offsetMm は読んだときの値） */
  risers?: { below: number; total: number };
  /** この床に向いて開く戸のうち、戸の先の床の高さが図から決まらないもの（上の階の開口の id） */
  askDoors?: string[];
  /** 人が方眼で入れたスキップフロア（core/skipFloor.ts）。部屋（または部屋から切り出した範囲）の床がこの高さにある。形・名前は部屋に合わせる */
  hand?: true;
  /** hand: 部屋がどちらの階の図にあるか（lo = この階、up = 上の階） */
  in?: 'lo' | 'up';
  /** hand: 部屋の中の 1 点（部屋の id は作り直しで変わるので、位置で結ぶ） */
  at?: Vec2;
  /** hand: 部屋の floorOffset に入れた値。部屋の側で変えられたら、そちらに合わせる */
  applied?: number;
  /** hand: 床の下（部屋がこの階の図にあるとき）。open = 床を薄い板にして下をあける。無ければふさぐ */
  under?: 'open';
  /** hand: 縁の落下防止。無ければ鉄骨手すり */
  guard?: 'half' | 'none';
  /** hand: 上り下りの段。無ければ自動で置く（段なしは空の配列） */
  steps?: MidStep[];
}

/** スキップフロアの縁に付ける段。高さは両側の床から、段数は蹴上から決める（core/skipFloor.ts） */
export interface MidStep {
  /** 段の真ん中（床の縁の上の点） */
  x: number;
  y: number;
  /** true = この床から高い側へ昇る、false = この床へ低い側から昇る */
  up: boolean;
  /** 幅 (mm) */
  width?: number;
}

/**
 * 図面の線から読んだ、外の土間（ポーチ・テラス）・段・スロープ（parser/exteriorSteps.ts。図面座標 mm）。
 * top・low は「1 階の戸の下端を 1・地面を 0」とした高さの割合（平面図に高さは無いので、段の数で等分した目安）。low はスロープの低い側
 */
export interface ExteriorStep {
  kind: 'slab' | 'tread' | 'ramp';
  polygon: Vec2[];
  top: number;
  low: number;
  /** スロープが下る向き */
  dir?: Vec2;
  /** 上の土間から数えて何段目か・その並びの踏面の数（段だけ） */
  depth?: number;
  of?: number;
  /** 何の前の土間か */
  for: 'door' | 'window';
  /** 図面に段が描かれていない（3D では標準の踏み段を足し、「要確認」に出す） */
  stepless?: boolean;
  /** タイルの目地が描かれている */
  tile?: boolean;
}

/** 図面に描かれた、建物から離れて立つ塀・門柱（parser/exteriorFences.ts。図面座標 mm） */
export interface ExteriorFence {
  a: Vec2;
  b: Vec2;
  thickness: number;
  kind: 'fence' | 'post';
}

/** 平面図に桟の断面が並んで描かれた、外の縦格子・ルーバー（parser/exteriorLattice.ts。図面座標 mm） */
export interface ExteriorLattice {
  /** 最初と最後の桟の中心 */
  a: Vec2;
  b: Vec2;
  /** 桟の本数 */
  count: number;
  /** 桟の幅（並びの向き）と奥行 */
  slat: number;
  depth: number;
  /** 天端の高さ（地面から mm）。立面図に同じ範囲の格子があるときだけ。無ければ 3D の標準の高さ（要確認） */
  top?: number;
  /** 外壁の並びにあって、その範囲の壁に代わる格子: 壁の天端の高さ（地面から mm）。top が無ければこの高さまで立てる */
  wall?: number;
}

/**
 * 立面図で、外壁の仕上げが違う範囲（parser/elevationFinish.ts）。
 * n = 面の外向き・r = その面を外から見たときの右手の向き（図面座標）。s は点·r、z は地面から（mm）
 */
export interface FacadeZone {
  n: Vec2;
  r: Vec2;
  s0: number;
  s1: number;
  z0: number;
  z1: number;
  /** hatch = 斜線・点々を敷いた範囲／courses = 横張り・横葺きの線を敷いた範囲 */
  pattern: 'hatch' | 'courses';
  /** 素材の種類。図面から決まらないものは unknown（3D は控えめな差・要確認） */
  kind: 'unknown' | 'metal' | 'plaster' | 'wood' | 'tile' | 'solido' | 'siding';
  /** 引き出しの番号と、外部仕上表の欄の文字・色の名前 */
  mark?: string;
  text?: string;
  color?: string;
  /** 壁に掛かる面積 (㎡) */
  area: number;
}
/** 立面図にだけ描かれた縦格子。face = 立つ面の位置（点·n。mm） */
export interface FacadeLattice {
  n: Vec2;
  r: Vec2;
  s0: number;
  s1: number;
  z0: number;
  z1: number;
  count: number;
  slat: number;
  face?: number;
}
export interface FacadeReading {
  zones: FacadeZone[];
  lattices: FacadeLattice[];
}

/** 図面の高さの書き込み 1 つ */
export interface HeightNote {
  /** ceiling = 部屋の天井高／lowCeiling = 天井が低い（高さか範囲が決まらない）／level = 床の高さ／step = 段差の印（UP・DN）／skip = スキップフロア／story = 階高／floor1 = 1 階の床／footing = 基礎を上げる／riser = 蹴上をそろえる／mid = 途中の高さの床があるようだが、段のつながりが読めない／storyFit = 階高が図面に無く、書いてある天井高が納まる高さに上げた／slopeCeiling = 勾配天井（高い側・低い側の高さが決まらず平らなまま）／niche = 高さの書いていないニッチ／nicheFilled = くぼみを作れず壁のままにしたニッチ */
  kind: 'ceiling' | 'lowCeiling' | 'level' | 'step' | 'skip' | 'story' | 'storyFit' | 'floor1' | 'footing' | 'riser' | 'mid' | 'slopeCeiling' | 'niche' | 'nicheFilled';
  /** applied = 図面の書き込みどおりに 3D へ入れた／ask = 形は変えず、確かめてもらう */
  state: 'applied' | 'ask';
  /** 図面の文字 */
  text: string;
  /** 文字の位置（図面座標 mm。house のときは家のどこか） */
  x: number;
  y: number;
  /** 高さ (mm)。書いてあるとき */
  value?: number;
  /** 読んだときの値（1 階の床・階高）。人が直したら要確認を消すため */
  was?: number;
  /** 関係する部屋（名前と、部屋の中の点。作り直しで id が変わるので点で引く） */
  rooms?: { x: number; y: number; name: string }[];
  /** 家ぜんたいの書き込み（場所は無い） */
  house?: boolean;
}

/** 柱の種類: 管柱（その階だけ）・通し柱（1 階から 2 階の上まで）・独立柱（壁から離れて立つ柱。張り出しの足元・ポーチ・吹抜など） */
export type PostKind = 'kuda' | 'toshi' | 'free';

export interface Post {
  id: string;
  /** 柱の芯（図面座標 mm） */
  x: number;
  y: number;
  /** 柱の太さ（角柱の一辺・丸柱の径 mm。105 / 120 / 150 など） */
  size: number;
  kind: PostKind;
  /** 丸柱 */
  round?: boolean;
  /** 自動の提案（2 階の張り出しの角など）で置いた柱 */
  auto?: boolean;
}

export const POST_KIND_LABEL: Record<PostKind, string> = { kuda: '管柱', toshi: '通し柱', free: '独立柱' };

/**
 * 自動で直した所の取り消しに使う、変更前の階の中身（その直しが変えた物だけ）。
 *  - stairs: その階の階段すべて（以前の保存データの形。あれば丸ごと戻す）
 *  - items: 変えた物ごとの変更前（before が null = 直しで足した物なので、取り消すと消す）
 *  - props: 階高・床の高さ・天井高など、配列でない値の変更前
 */
export interface FloorUndo {
  level: number;
  stairs?: Stair[];
  items?: { list: string; id: string; index: number; before: unknown | null }[];
  props?: Record<string, unknown>;
}

/**
 * 自動で直した内容（core/repair.ts の RepairRecord に、取り消しのための変更前の形を足したもの。いつでも取り消せる）。
 * 平面図の読み込み・立面・パースの 3 つのタイミングの直しを、この形で report.autoFixes に並べる（core/repairLog.ts）
 */
export interface AutoFix {
  id: string;
  /** 直しの種類（'stair'・'opening-outside-wall' など） */
  kind: string;
  /** どのタイミングの直しか。無ければ図面の読み込み（以前の保存データ） */
  stage?: RepairStage;
  level?: number;
  targetId?: string;
  label: string;
  evidence: string[];
  /** 変更前・変更後の要点（画面に出す） */
  before: string;
  after: string;
  /** 金額・面積が変わる直しの、前と後 */
  effect?: string;
  /** 変更前の各階の中身（取り消しに使う。モデルを変えない直し = パースのカメラなどは空） */
  undo: FloorUndo[];
  /** 階の外（屋根の継ぎ足しなど、モデル直下の値）の変更前。absent = その値が無かった */
  undoModel?: { key: string; value?: unknown; absent?: boolean }[];
  undone?: boolean;
}

/**
 * 上下階の重ね位置の検算の結果（parser/floorAlignEvidence.ts。その階を、すぐ下の階に重ねた位置について）。
 * ok = 今の位置が根拠のいちばん多い位置、moved = 根拠の多い位置へ直した、uncertain = 決めきれない（要確認）
 */
export interface FloorAlignCheck {
  level: number;
  status: 'ok' | 'moved' | 'uncertain';
  /** 直した量（mm。図面の右・下が +。moved のとき: 壁の重なりだけで選んだ位置から） */
  dx: number;
  dy: number;
  /** 採った位置に合う根拠（sheet・area・stairs・arrive・labels・gridline・roof・void・walls・overhang） */
  evidence: string[];
  /** 確かめたときの位置: すぐ下の階の外形の左上から見た、その階の外形の左上（mm）。あとで人が階を動かしたら、この結果は古い */
  rel?: Vec2;
  /** 決めきれないときの、ほかの候補（今の位置からずらす量と、その位置に合う根拠） */
  rivals?: { dx: number; dy: number; evidence: string[] }[];
}

/** ページと階の拾いで決めきれなかったこと・見つからなかった階（parser/floorSheets.ts）。読み込みの「直す所・見る所」に出す */
export interface ReadingNote {
  id: string;
  sev: 'fix' | 'check';
  level?: number;
  /** その階が無いという知らせ（階が足されたら出さない） */
  missing?: boolean;
  title: string;
  detail: string;
}

export interface ParseReport {
  /** 階とページの拾いの知らせ */
  sheetNotes?: ReadingNote[];
  pages: number;
  scaleDenominator: number | null;
  mmPerPt: number;
  /** 縦と横で縮尺の違う図面で、縦を横に合わせて伸び縮みさせた倍率（いちばん下の階のページ。等しければ無し） */
  yStretch?: number;
  scaleSource: 'dimension' | 'text' | 'area' | 'module' | 'default' | 'manual' | 'elevation';
  wallThicknesses: number[];
  warnings: string[];
  timingsMs: Record<string, number>;
  /** 図面に 1 つの文字として書かれた「・」入りの室名（「WIC・ランドリー」など）。一続きに読めた部屋の指摘から除く */
  drawnNames?: string[];
  /** 図から読めず補って置いた戸・窓（id → 読んだ時の種類・位置）。設計士が直したら（変わったら）「見る所」から外す */
  guessed?: Record<string, string>;
  /** 方位記号が読み取れたか（false = 図面の上を北とみなした） */
  northDetected?: boolean;
  /** 図面の面積表（階 → ㎡。build = 建築面積、total = 延床面積）。読み取りの点数で階の広さ・上下階の重なりの検算に使う */
  /** 図面の面積表（階ごとの床面積・延床・建築面積・施工床面積）。書かれていた値だけ */
  areaTable?: Record<number, number> & { build?: number; total?: number; const?: number };
  /**
   * 読み込んだときに形から数えた各階の床面積（階 → ㎡。車庫・吹抜・屋外を除く）。
   * 面積表の値を表示・見積に使うとき、読み込んだあと方眼で形を変えた分を足すための基準（core/floorArea.ts）。
   * この値が無い前の版のプロジェクトは、方眼でその階を初めて作り直すときに、開いたときの値を入れる
   */
  areaCountAtRead?: Record<number, number>;
  /** PDF の各ページの中身（kind: plan・elevation・section・site・area など。parser/pageMap の PageKind）と、読み取りに使ったこと */
  pageMap?: { page: number; kind: string; title: string; used?: string }[];
  /** 立面図のページの外部仕上表（欄の名前・中の文言・色）。読み込み時にコーディネートの初期値にする */
  finishTable?: { part: string; text: string; color?: string }[];
  /** 上下階の重ね位置を根拠の数で確かめた結果（2 階以上の階ごと） */
  floorAlign?: FloorAlignCheck[];
  /** 立面図で直した上下階の重ね位置（mm。図面の右・下が +） */
  floorShifts?: { level: number; dx: number; dy: number }[];
  /** 立面図の窓の線から窓の高さを当てた結果（当てた面・確かめた窓・腰高と高さを直した窓・足した窓・面の外壁の窓） */
  elevationWindows?: { views: number; facades: string[]; matched: number; changed: number; added: number; total: number; unmatched?: number };
  /** 立面図の各面の外形の幅（mm）。平面図の外形と大きさが合うかの照合に使う（読み違いの発見） */
  elevationSizes?: { facing: 'N' | 'S' | 'E' | 'W'; width: number }[];
  /** 立面図の屋根の線から読めた掛け方（屋根の塊の数と、人に見せる要約） */
  elevationRoof?: { masses: number; summary: string };
  /** 階高・床の高さを何で決めたか（立面図・3DS で読んだときは model.heights）。hl-reference = 御社の実例の中央値に合わせた */
  heightBasis?: 'hl-reference';
  /** 実施図の壁の読み方: thick-only = 薄い線の対を壁にしない読み方を採った／all = 今までの読み方のまま。reasons は比べた結果 */
  detailWalls?: { adopted: 'thick-only' | 'all'; reasons: string[] };
  /** 読み取り後に根拠が十分で自動で直した内容（A）。取り消せる */
  autoFixes?: AutoFix[];
  /** 自動では直さなかった・直せなかった所（理由つき。要確認に出す。core/repairLog.ts） */
  repairLeft?: RepairLeft[];
  /**
   * 開口を白抜きで描く図面（壁の塗りの上に白い長方形を重ねて窓・戸を描く）から読み、白抜きがすべて開口として読めた階。
   * その階では、窓の無い部屋は読み落としではなく「図面に窓が描かれていない」
   */
  openingsByMask?: number[];
  /** 読み込んだ直後の控え（部屋・戸窓・階段・水まわりの場所と種類だけ）。人が直した所を数えるのに使う。お客様に渡すデータには入れない（core/asRead.ts） */
  asRead?: import('./asRead').AsRead;
}

/** 図面上の辺（図面の上 = top） */
export type PlanSide = 'top' | 'right' | 'bottom' | 'left';

export interface RoadInfo {
  side: PlanSide;
  /** 道路幅員 (mm) */
  widthMm?: number;
  /** 読み取った文字 */
  label?: string;
  /** どこから決めたか（inferred = 隣地境界線の無い側・駐車場のある側から推定） */
  source: 'text' | 'compass' | 'manual' | 'inferred';
}

export interface SiteEdge {
  a: Vec2;
  b: Vec2;
  kind: 'road' | 'neighbor';
}

/** 道路・隣地との段差の処理 */
export type RetainingKind = 'rc' | 'stone' | 'slope';
export const RETAINING_LABEL: Record<RetainingKind, string> = { rc: 'RC 擁壁', stone: '石積み（間知ブロック）', slope: '法面（芝）' };
/** 玄関アプローチの段差の処理 */
export type ApproachKind = 'steps' | 'ramp';
export const APPROACH_LABEL: Record<ApproachKind, string> = { steps: '階段', ramp: 'スロープ' };
/**
 * 敷地の高低差（設計 GL ＝ 0 とした mm。＋ は敷地より高い、− は低い）。
 * パース（道路・隣家の地盤の高さ、擁壁、玄関の階段、道路レベルの駐車場）と日照（周辺建物の足元）に反映する
 */
export interface SiteLevels {
  /** 前面道路の路面（−800 = 道路が 80 cm 低い＝敷地が高い） */
  roadMm?: number;
  /** 隣地の地盤（図面の上・右・下・左の辺ごと。無い辺は敷地と同じ） */
  neighborMm?: Partial<Record<PlanSide, number>>;
  /** 段差の処理。省略 = RC 擁壁 */
  retaining?: RetainingKind;
  /** 玄関アプローチ。省略 = 階段 */
  approach?: ApproachKind;
  /** 駐車スペースを道路の高さに下げる（敷地が道路より高いとき。車は道路からそのまま入れる） */
  parkingAtRoad?: boolean;
  /**
   * 敷地の中の地形（傾斜・段）。あれば、敷地の地面を高さの点と段で作り、roadMm・neighborMm はここから作り直す（syncLevelsFromTerrain）。
   * 無ければ今まで通り、敷地は設計 GL で平ら
   */
  terrain?: SiteTerrain;
  /** 担当者が「平ら」を選んだ（地形を読み込んでも、現況の地形を自動で入れない） */
  terrainDismissed?: boolean;
  /** 出典: 手入力／国土地理院の標高タイルからの推定 */
  source?: 'manual' | 'dem';
  /** 出典のメモ（推定に使ったデータ・精度） */
  note?: string;
}

/** 地面の高さの点（図面座標 mm、高さは基準からの mm） */
export interface TerrainPoint {
  x: number;
  y: number;
  mm: number;
  /** 測量図の点の名前・「左上の角」など */
  label?: string;
}

/** 敷地の中の段（擁壁・石積み・法面）。a→b の線を両方に延ばした線で敷地を区切る */
export interface TerrainStep {
  a: Vec2;
  b: Vec2;
  /** 省略 = RC 擁壁 */
  kind?: RetainingKind;
}

/**
 * 敷地の中の地形。高さはすべて同じ基準（ふつうは前面道路の路面 = ±0）からの mm。
 * 3D・日照では設計 GL を y = 0 に置くので、地面の高さは「基準からの高さ − glMm」になる
 */
export interface SiteTerrain {
  /** 高さの点（敷地の角・測量図の点）。三角形でつなぎ、外は外周の辺の高さを延ばす */
  points: TerrainPoint[];
  /** 段（擁壁・法面） */
  steps?: TerrainStep[];
  /** 設計 GL（建物の地盤）の高さ */
  glMm: number;
  /** 道路の路面: 辺ごとに両端の高さ [左または上の端, 右または下の端]（側道の坂）。無い辺は基準と同じ（0） */
  roads?: Partial<Record<PlanSide, [number, number]>>;
  /** 隣地の地盤と、敷地の縁の地面との差（＋は隣地が高い）。無い辺は地続き */
  neighborStepMm?: Partial<Record<PlanSide, number>>;
  /** 建物のまわりを設計 GL で平らにする幅 (mm)。省略 = 1000 */
  padMm?: number;
  /** 道路の高さに下げた駐車場に屋根を掛ける（掘り込み車庫。屋根の上は敷地の高さ） */
  garageRoof?: boolean;
  /** 高さの基準の説明（省略 = 前面道路の路面） */
  datum?: string;
}

export interface SiteData {
  roads: RoadInfo[];
  /** 図面の「道路境界線」「隣地境界線」の文字が付いた線（斜めの境界も含む） */
  edges?: SiteEdge[];
  /** 敷地の形（境界線がつながって閉じた場合） */
  polygon?: Vec2[];
  /** 敷地境界線の位置（図面座標 mm。分かった辺のみ） */
  bounds: Partial<Record<PlanSide, number>>;
  /** 敷地面積（図面の表記） */
  areaM2?: number;
  /** 図面の敷地線を使わなかった理由（建物に比べて広すぎた等）。作り直す・直すと消える */
  warning?: string;
}

/** 家具・設備の種類 */
export type FurnitureKind =
  | 'kitchen'
  | 'dining'
  | 'sofa'
  | 'coffeeTable'
  | 'tv'
  | 'rug'
  | 'plant'
  | 'chair'
  | 'bed'
  | 'nightstand'
  | 'desk'
  | 'cabinet'
  | 'bookshelf'
  | 'lowTable'
  | 'bath'
  | 'mirror'
  | 'washstand'
  | 'washer'
  | 'toilet'
  | 'shoeCabinet'
  | 'fridge'
  | 'cupboard'
  /** ハンガーパイプ（WIC・ファミリークローゼットの壁沿い） */
  | 'hanger'
  /** 造作家具（本棚・カウンター・テレビボードなど。形は variant） */
  | 'builtin';

/** 造作家具の形 */
export type BuiltinVariant = 'wallShelf' | 'shelfDesk' | 'floatTv' | 'openShelf' | 'bench' | 'counter' | 'tallStorage' | 'lowShelf' | 'shelves';

/** 家具の木の色味（3D で選んだ物の「素材」。標準はテイストの色） */
export type WoodTone = 'natural' | 'light' | 'dark';
export const WOOD_TONES: [WoodTone, string][] = [
  ['natural', '標準（テイストの色）'],
  ['light', '明るい（ナラ・メープル）'],
  ['dark', '濃い（ウォールナット）'],
];
/** 張地の色（ソファ・椅子・ベッド）。[値, 名前, 布 1 の色, 布 2 の色] */
export type FabricColor = 'preset' | 'gray' | 'beige' | 'navy' | 'green' | 'terracotta' | 'white';
export const FABRIC_COLORS: [FabricColor, string, string, string][] = [
  ['preset', '標準（テイストの色）', '', ''],
  ['gray', 'グレー', '#8f949a', '#6c7076'],
  ['beige', 'ベージュ', '#d9cdb8', '#b9ad98'],
  ['navy', 'ネイビー', '#3f4b63', '#2e3749'],
  ['green', 'グリーン', '#6f7d66', '#55614e'],
  ['terracotta', 'テラコッタ', '#b3684a', '#94523a'],
  ['white', 'オフホワイト', '#ece9e2', '#cfcac0'],
];

/** 置いた家具 1 つ（平面座標 mm。rot は壁に沿う向きの角度（度）: 0 = 東向きに並び手前が南） */
export interface FurnitureItem {
  id: string;
  kind: FurnitureKind;
  x: number;
  y: number;
  rot: number;
  /** 幅 (m)（ソファ・ベッド・ラグ・テレビ台など） */
  w?: number;
  /** 奥行 (m)（ラグ）。キッチンでは背面の壁からアイランド中心までの距離 */
  d?: number;
  /** 長さ (m)（キッチン・浴槽） */
  len?: number;
  roomId?: string;
  /** キッチンの型: 対面ペニンシュラ（既定）／アイランド／壁付け I 型／Ⅱ型（壁にコンロ、対面にシンク）／L 型（壁にシンク、袖にコンロ） */
  kitchenType?: 'peninsula' | 'island' | 'wall' | 'two' | 'l';
  /**
   * 図面どおりの台の長さ (m)（平面図から読めたキッチン）。入っていれば、製品の間口（2,290〜2,590）に丸めずこの長さで作る。
   * 壁付け I 型 = 壁沿いの台、Ⅱ型 = 対面のシンクの台。手で型・長さを変えたら消す
   */
  drawnLen?: number;
  /** Ⅱ型の壁側の列（コンロの台）の、図面の長さ (m)。入っていれば、壁側は W1,840 の箱でなくこの長さの 1 列で作る */
  backLen?: number;
  /** Ⅱ型の壁側の列の中心の、基準点（シンクの台の中心を壁に下ろした点）からの並び方向のずれ (m) */
  backOff?: number;
  /** Ⅱ型のコンロの中心の、基準点からの並び方向のずれ (m) */
  stoveOff?: number;
  /** 造作家具の形（kind が builtin のとき） */
  variant?: BuiltinVariant;
  /** 棚板の段数（可動棚・飾り棚。図面の「可動棚5段」）。省略時は形ごとの既定 */
  tiers?: number;
  /** ハンガーパイプの有無。枕棚（hanger）で false = 棚板だけ、可動棚（shelves）で true = 棚の下にパイプ（図面の「可動棚+HP」） */
  pipe?: boolean;
  /** カウンター（造作）に並べる椅子の数。図面で、椅子が壁に向かって 1 列に並んでいたときに入る（スタディカウンター・カウンター席） */
  seats?: number;
  /** 高さ (m)（造作家具。省略時は形ごとの既定・天井まで。枕棚では棚板の高さ = 図面の「枕棚H1800」）。植物（plant）では、2 以上で地植えの室内の木（株立ち）になる */
  h?: number;
  /** コンロの位置（部屋側からキッチンを見て左／右。既定: 右） */
  stoveSide?: 'left' | 'right';
  /** 冷蔵庫の位置（背面収納の端。既定: 右） */
  fridge?: 'left' | 'right' | 'none';
  /** レンジフード（既定: あり） */
  hood?: boolean;
  /** 形: I 型（既定）か L 型（ソファのカウチ、カップボードの袖） */
  shape?: 'i' | 'l';
  /** 食卓の天板の形（図面から）: true = 丸テーブル（円＋椅子）、false = 長方形。無ければテイストの決まり（4 人掛けは丸） */
  round?: boolean;
  /** テレビの置き方（図面から）: 'wall' = 壁掛け（台なし。壁に平行な細長い四角で描かれたもの）。省略 = 浮かせた薄いボード＋壁掛け */
  mount?: 'wall';
  /** L 型の袖が付く側（部屋側から見て。既定: 右） */
  legSide?: 'left' | 'right';
  /** L 型の袖の長さ (m)（ソファ: カウチの奥行 1.6、カップボード: 袖の長さ 1.8） */
  leg?: number;
  /** 洗面台の作り: ユニット（既定）か造作（カウンター＋ボウル＋オープン棚＋大きな鏡） */
  washStyle?: 'unit' | 'custom';
  /** 洗面台のボウルの中心の、台の中心からの並び方向のずれ (m)（図面のボウルの位置）。省略 = 幅で決める（1.5m 以上は 2 つ） */
  bowls?: number[];
  /** 木の色味（省略 = テイストの色） */
  woodTone?: WoodTone;
  /** 張地の色（省略 = テイストの色） */
  fabricColor?: FabricColor;
  /** 寸法で形が決まる造作（kind が builtin のとき。core/joinery.ts）。あれば variant より優先する */
  joinery?: JoinerySpec;
}

/** 寸法で形が決まる造作の種類: カウンター・棚・壁面収納・テレビボード・ニッチ・キッチンの腰壁 */
export type JoineryKind = 'counter' | 'shelf' | 'storage' | 'tvboard' | 'niche' | 'kitchenWall';
/** 扉の段ごとの作り */
export type JoineryFront = 'door' | 'drawer' | 'open';
/** 造作の仕上げ: 木（テイストの木）・塗装（建具の色）・キッチンの扉の色・天板（石・人工大理石）・鉄 */
export type JoineryFinish = 'wood' | 'paint' | 'cabinet' | 'stone' | 'metal';

/**
 * 造作の寸法と納まり。長さはすべて mm（0.5 刻みまで）。計算は core/joinery.ts の joineryParts が 1 か所で行う。
 * 下端 = base、上端 = base + h。幅 w は壁との見切り（fillL・fillR）まで含めた総幅、奥行 d は扉まで含めた総奥行
 */
export interface JoinerySpec {
  kind: JoineryKind;
  w: number;
  d: number;
  h: number;
  /** 取付高さ（床から下端まで） */
  base: number;
  /** 板厚 */
  t: number;
  /** 棚板の枚数（shelfAt があればそちら） */
  tiers: number;
  /** 棚板の上端の高さ（下端 base から）。図面に間隔の記入があるとき */
  shelfAt?: number[];
  /** 棚板の奥行（省略 = 中いっぱい） */
  shelfD?: number;
  /** 縦の割り: 1 つなら等分の数、並べたら左からの幅（合計が足りない・余る分は最後で合わせる） */
  cols: number | number[];
  /** 縦の割り 1 つに付く扉の枚数（両開きは 2） */
  leaf: 1 | 2;
  /** 扉の段（下から）。h の合計が足りない・余る分は最後の段で合わせる */
  rows: { h: number; front: JoineryFront }[];
  /** 台輪・巾木の高さ（0 = 無し）と、面からの引っ込み */
  skirt: number;
  skirtIn: number;
  /** 天井との間の幕板の高さ（0 = 無し） */
  topFill: number;
  /** 扉の隙間 */
  gap: number;
  /** 壁との見切り（左・右。部屋側から見て） */
  fillL: number;
  fillR: number;
  /** 天板の厚み（0 = 天板なし・本体の板のまま）と、出（前・左右） */
  topT: number;
  overF: number;
  overS: number;
  /** 支え: 側板（2 枚で床まで）・天板と同じ厚みで床まで（袖）・持ち送り・なし */
  legs: 'panel' | 'waterfall' | 'bracket' | 'none';
  /** 背板 */
  back: boolean;
  /** 仕上げ（本体・扉・天板） */
  body: JoineryFinish;
  face: JoineryFinish;
  top: JoineryFinish;
  /** 取っ手 */
  pull: 'none' | 'bar';
  /** テレビボードの上に壁掛けするテレビ（型。0・省略 = なし） */
  tv?: number;
  /** どこから来たか: 図面・人が置いた・推定 */
  from: 'plan' | 'person' | 'guess';
  /** 根拠のある項目（図面に記入があった、または人が入れた）。無い項目は画面で「推定」と出す */
  known: string[];
}

/** 木造のモジュール（壁芯を合わせる基準の格子） */
export interface ModuleInfo {
  /** 910 = 尺モジュール（半間 455 格子）, 1000 = メーターモジュール（500 格子） */
  size: 910 | 1000;
  /** 壁芯を合わせる格子の間隔 (mm) */
  grid: number;
  /** 格子の位相（図面座標 mm。x = phaseX + n·grid の線に壁芯が乗る） */
  phaseX: number;
  phaseY: number;
  /** 適合度 0..1（格子に乗っている壁の長さの割合） */
  fit: number;
  /** 壁芯・部屋・外形を格子へ寄せたか */
  snapped: boolean;
  source: 'auto' | 'manual';
}

/** 外構に置く物の種類 */
export type ExteriorKind = 'tree' | 'shrub' | 'car' | 'fence' | 'bbq' | 'bench' | 'bicycle' | 'shed' | 'post' | 'planter' | 'light';

/** 外構に手で置いた物 1 つ（平面座標 mm。rot は向き（度）: 0 = 東向き。フェンスは (x, y) から rot の向きへ len m） */
export interface ExteriorItem {
  id: string;
  kind: ExteriorKind;
  x: number;
  y: number;
  rot: number;
  /** 高さ (m)（木・フェンス・物置） */
  h?: number;
  /** 長さ (m)（フェンス）／幅 (m)（物置・ベンチ） */
  len?: number;
}

/** 屋根の掛け方 */
export type RoofKind = 'gable' | 'hip' | 'shed' | 'flat';
export const ROOF_KIND_LABEL: Record<RoofKind, string> = { gable: '切妻', hip: '寄棟', shed: '片流れ', flat: '陸屋根' };
/** 片流れの高い側（図面の上 n・下 s・右 e・左 w） */
export type RoofHigh = 'n' | 's' | 'e' | 'w';
/**
 * 屋根の塊（上の階が載らない範囲のつながった所）ごとの手直し。at はその塊の中の点（図面座標 mm）。
 * 省略した項目は全体の設定（パースの「細かく調整」とテイスト）のまま
 */
export interface RoofPatch {
  id: string;
  level: number;
  at: Vec2;
  kind?: RoofKind;
  /** 片流れの高い側 */
  high?: RoofHigh;
  /** 切妻・寄棟の棟の向き（x = 図面の横に棟、z = 縦に棟）。省略 = 長い辺に沿う */
  ridge?: 'x' | 'z';
  /** 勾配（寸） */
  pitch?: number;
  /** 軒の出 (mm) */
  eaves?: number;
  /** 辺ごとの軒の出 (mm)。屋根を片側だけ伸ばす（北・東・南・西は図面の上・右・下・左）。無い辺は eaves */
  eavesBy?: Partial<Record<RoofHigh, number>>;
  /** 陸屋根のパラペットの高さ (mm)。省略 550 */
  parapet?: number;
  /**
   * 手で足した屋根: 外形から自動で分けた塊ではなく、この四角形（図面座標 mm）に掛ける（屋根の抜け・ポーチ・カーポート・物置など）。
   * at はその中心。kind を省くと緩い片流れ（全体が陸屋根なら陸屋根）
   */
  rect?: { minX: number; minY: number; maxX: number; maxY: number };
  /** 手で描いた屋根の範囲（多角形。図面座標 mm）。方眼の「屋根」の道具で点を打って描く。rect より優先 */
  loop?: Vec2[];
  /** 画面で屋根を持ち上げた高さ（mm。壁の上端、または topMm から。階高を変えても付いてくる）。壁は屋根まで伸びる */
  raiseMm?: number;
  /** true = 1 枚の屋根を線で分けた「箱」。loop の範囲のうち、階の外形に入り上の階が載らない所に掛ける（core/roofBoxes） */
  box?: boolean;
  /** true = この範囲には屋根を掛けない（自動の屋根から除く。余分な下屋を消すときに） */
  omit?: boolean;
  /** 屋根の軒の高さ（その階の床からの mm）。省略 = その階の壁の天端。立面図から読んだ塊では、屋根の線の高さから決める（core/roofHeight） */
  topMm?: number;
  /**
   * 図面から読んで入れた掛け方（手で直すと外れる。読み直すと入れ直す）。
   * elevation = 立面図の屋根の線、plan = 上の階の平面図に描かれた下の階の屋根の線（loop = 軒先の線そのもの）
   */
  source?: 'elevation' | 'plan';
}

/**
 * 庇（壁に取り付く薄い屋根。窓・勝手口・掃き出し窓の上や、玄関ポーチの延長）。
 * 壁の始点からの位置 t0〜t1 (mm) に、床からの高さ bottomMm で、壁の外側へ depth (mm) 出す
 */
export interface Canopy {
  id: string;
  level: number;
  wallId: string;
  t0: number;
  t1: number;
  /** 床から庇の下端までの高さ (mm) */
  bottomMm: number;
  /** 壁の外面からの出 (mm) */
  depth: number;
  /** 厚み (mm)。省略 120 */
  thickness?: number;
  /** 勾配（寸）。省略 0.5（先端がわずかに下がる） */
  pitch?: number;
  /** elevation = 立面図から読んだ庇（壁の端より外へも延びる。家の角を回り込むポーチの屋根） */
  source?: 'elevation';
}

/** 外壁の塗り分け: 階ぜんぶ（loop なし）か、箱（loop = 階の座標 mm の範囲）の仕上げ。core/wallPaints.ts */
export interface WallPaint {
  id: string;
  level: number;
  loop?: Vec2[];
  /** 商品 id（coordinate/catalog の ext.* / acc.*）か、色の指定 #rrggbb */
  finish: string;
}

export interface BuildingModel {
  name: string;
  floors: Floor[];
  /** 屋根の塊ごとの手直し（3D の「屋根」の道具で）。無い塊はおまかせ */
  roofPatches?: RoofPatch[];
  /** 外壁の塗り分け（3D の「外壁の色」の道具で）。無ければ家ぜんぶ同じ外壁 */
  wallPaints?: WallPaint[];
  /** 手で足した庇（3D の「窓・戸」の道具で） */
  canopies?: Canopy[];
  /** 立面図から読んだ、外壁の仕上げの違う範囲と縦格子（parser/elevationFinish.ts） */
  facade?: FacadeReading;
  /** 敷地の高低差（道路・隣地との差、擁壁・階段・道路レベルの駐車場）。無ければ平ら */
  siteLevels?: SiteLevels;
  /** 木造のモジュール（尺 910／メーター 1000）。読み取った壁芯を格子へ寄せた結果 */
  module?: ModuleInfo;
  /** 手で置き直した家具（階ごと）。無い階は自動配置 */
  furniture?: { level: number; items: FurnitureItem[] }[];
  /** 外構に手で置いた物（植栽・フェンス・車・BBQ など）。自動の外構に足して描く */
  exteriorItems?: ExteriorItem[];
  /** 真北の方向: 図面の上方向から時計回りの角度 (度) */
  northAngleDeg: number;
  /** 真北を人が合わせた（図面から読めなくても推定ではない） */
  northSet?: boolean;
  /** 接道・敷地（読み取れた場合） */
  site?: SiteData;
  /** 高さの出どころ（立面図の寸法・設計の 3D データ）。無ければ標準値の推定 */
  heights?: { source: 'elevation' | '3d'; floor1?: number; storyHeights?: number[]; maxHeight?: number; maxEave?: number; roofPitch?: number; /** 地下 1 階の階高（立面図の地盤の線から読めたとき） */ basementHeight?: number };
  /** 担当者が「確認した」推定の項目（core/readiness のキー → 確認した日時 ISO）。高さ・屋根など平面図に無い値 */
  confirmed?: Record<string, string>;
  report: ParseReport;
}

export const ROOM_TYPE_LABEL: Record<RoomType, string> = {
  ldk: 'LDK',
  living: 'リビング',
  dining: 'ダイニング',
  kitchen: 'キッチン',
  japanese: '和室',
  bedroom: '寝室',
  kids: '子ども室',
  study: '書斎',
  bath: '浴室',
  washroom: '洗面室',
  toilet: 'トイレ',
  entrance: '玄関',
  hall: 'ホール',
  stairs: '階段',
  closet: 'クローゼット',
  storage: '収納',
  balcony: 'バルコニー',
  porch: 'ポーチ',
  garage: 'ガレージ',
  carport: 'カーポート',
  parking: '駐車場',
  deck: 'ウッドデッキ',
  terrace: 'テラス',
  shed: '物置',
  void: '吹抜',
  other: '居室',
};

/** 家の外の区画（バルコニー・ポーチ・中庭・ガレージ・外構）。延床面積に入らない */
export const OUTDOOR_TYPES: readonly RoomType[] = ['balcony', 'porch', 'garage', 'carport', 'parking', 'deck', 'terrace', 'shed'];
/** 外構（敷地の上に作るもの。屋根・壁は家と別） */
export const EXTERIOR_WORKS: readonly RoomType[] = ['carport', 'parking', 'deck', 'terrace', 'shed'];

/** 延床面積に入らない区画か（吹抜・バルコニー・ポーチ・ガレージ・外構） */
export function excludedFromFloorArea(t: RoomType): boolean {
  return t === 'void' || OUTDOOR_TYPES.includes(t);
}

/** 外構の区画か（カーポート・駐車場・デッキ・テラス・物置） */
export function isExteriorWorks(t: RoomType): boolean {
  return EXTERIOR_WORKS.includes(t);
}

/** 家とは別に建つガレージ（後付け・離れ）か */
export function isSeparateGarage(r: { type: RoomType; garageKind?: GarageKind }): boolean {
  return r.type === 'garage' && (r.garageKind === 'attached' || r.garageKind === 'detached');
}

/** 玄関の土間は家の床（FL）より下がる（上がり框の段差）。mm */
export const DOMA_DROP_MM = 180;
/** 土間の部屋（玄関、土間収納、「土間」の名の付く区画）。床は FL − 180 で、家の床との境に上がり框が付く */
/** 部屋の床の FL からの段差 (mm): 指定があればそれ、無ければ玄関・土間収納の土間は −180、ほかは 0 */
export function roomFloorOffsetMm(r: { type: RoomType; name?: string; floorOffset?: number } | null | undefined): number {
  if (!r) return 0;
  if (r.floorOffset != null && r.floorOffset !== 0) return r.floorOffset;
  return isDomaRoom(r) ? -DOMA_DROP_MM : 0;
}

export function isDomaRoom(r: { type: RoomType; name?: string } | null | undefined): boolean {
  if (!r) return false;
  if (r.type === 'entrance') return true;
  return (r.type === 'storage' || r.type === 'other' || r.type === 'hall') && /土間|ＳＩＣ|SIC|シューズクローク|シューズクローゼット/.test(r.name ?? '');
}

/** 居室（人が長く過ごす部屋）か */
export function isHabitable(t: RoomType): boolean {
  return ['ldk', 'living', 'dining', 'kitchen', 'japanese', 'bedroom', 'kids', 'study'].includes(t);
}
