/**
 * 想定の街並み（日照の画面の「見た目」）の型。
 *
 * 大事な決まり:
 *  - ここで作る物は見た目だけ。日照時間・日影図・影の解析の形（scene.groups の terrain / neighbors / building）には入れない
 *  - 部品には必ず出どころ（Provenance）を付ける。推測した物を実測と取り違えないため
 *  - 決まった種（建物の鍵・位置）から作る。開くたびに変わらない
 */

/** ピンからの東・北 (m) */
export interface EN {
  e: number;
  n: number;
}

/** 部品の出どころ: 実測（PLATEAU・国土地理院の線）／写真から（航空写真の色・明るさ）／推測（日本の街の決まりから） */
export type Provenance = 'measured' | 'photo' | 'assumed';

/** 航空写真の画素と範囲 */
export interface Photo {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  west: number;
  east: number;
  south: number;
  north: number;
}

export type TownRoofKind = 'hip' | 'gable' | 'shed' | 'flat';

/** 街並みの入力になる建物 1 棟 */
export interface TownBuilding {
  id: string;
  ring: EN[];
  /** 足元の高さ（ワールド y） */
  baseY: number;
  /** 壁をここまで下ろす（ワールド y。坂で隙間が見えないように） */
  bottomY: number;
  /** 影の計算に使っている形の高さ（足元からの m） */
  height: number;
  /** 軒・棟（足元からの m）。分かっている（推定・手入力を含む）とき */
  eave?: number;
  ridge?: number;
  /** 利用者が屋根を直した・屋根の形が実データ: 写真からの見立てで上書きしない */
  roofLocked?: TownRoofKind;
  /** 屋根の形が実データ（LOD2 以上）: 形はそのまま使い、模様だけ付ける。ワールドの三角形 */
  solid?: { roof: Float32Array; wall: Float32Array };
  storeys?: number;
  usage?: string;
  /** 国土地理院の種別（普通建物・堅ろう建物・高層建物・無壁舎） */
  label?: string;
  /** 利用者が現況写真から入れた色 */
  wallColor?: string;
  roofColor?: string;
  /** 描かない（利用者が置いた隣家など、元の見た目のまま残す物）。塀や電柱がぶつからないよう場所だけ見る */
  skip?: boolean;
  /** 遠くの建物: 細かい部品を付けない */
  far?: boolean;
}

/** 道路の中心線（国土地理院 RdCL） */
export interface TownRoad {
  pts: EN[];
  /** 幅員区分の代表値 (m)。道路縁の線があれば、そちらで測り直す */
  width: number;
  /** 歩行者だけの道（徒歩道・石段・庭園の道）: 白線・電柱を付けない */
  foot?: boolean;
}

/** 地図の記号・注記から分かる、その場所の使われ方（実測。名前は持たない） */
export type SpotKind = 'paddy' | 'field' | 'orchard' | 'wild' | 'school' | 'temple' | 'public';
export interface MapSpot {
  p: EN;
  kind: SpotKind;
}

export interface TownInput {
  /** 作る範囲 (m) */
  radius: number;
  buildings: TownBuilding[];
  roads: TownRoad[];
  /** 道路縁（国土地理院 RdEdg） */
  edges: EN[][];
  /** 水面（国土地理院 WA） */
  water?: EN[][];
  /** 地図記号（田・畑・学校・寺社など） */
  spots?: MapSpot[];
  photo: Photo | null;
  /** 敷地の輪郭 */
  site: EN[] | null;
  /** 計画の家の足跡 */
  house: EN[] | null;
  groundY: (e: number, n: number) => number;
  /** スマホなど: 部品を減らす */
  light?: boolean;
}

/** 長方形（中心・長手の向き・長さ） */
export interface Rect {
  c: EN;
  /** 長手の単位ベクトル */
  u: EN;
  /** 長手・短手の長さ (m) */
  long: number;
  short: number;
}
