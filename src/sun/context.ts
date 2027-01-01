/**
 * 日照検討用の周辺環境（航空写真・周辺建物・太陽軌道・方位）。
 * 周辺建物は PLATEAU（国土交通省 3D都市モデル。実測の高さ・実形状）を既定に、無い地域は国土地理院（高さは建物の種類から推定）→ OpenStreetMap
 */
import { HEIGHT_ESTIMATE_NOTE } from './heightEstimate';
import { sampleRoofColor, type PixelGrid } from './roofColor';
import { facadeMaterial, setFacadeBase, ROOF_COLORS, WALL_COLORS, type ShareContext, type ShareNeighbor, type ShareStreet } from './shareContext';
import { SunDiagram } from './sunDiagram';
import { buildStreets, fetchGsiRoads, fetchOsmStreets, parseOsmStreets, type StreetData } from './streets';
import * as THREE from 'three';
import type { Viewer } from '../scene/viewer';
import { clearGroup } from '../scene/viewer';
import { fetchAerial, fetchGsiBuildings, fetchOsmBuildings, metersPerDegree, siteLatLon, toLocal, type NeighborBuilding, type SiteLocation } from './geo';
import { sunPosition, sunDirectionWorld, localDate, keyDates, sunriseSunset } from './solar';
import { ALIGN_COLORS, type EN } from './align';
import { PLANNED_COLORS, PLANNED_DEFAULT_LABEL, buildPlannedHouseGeometry, clampHouse, plannedFootprint, syncPlannedHouse, type PlannedHouse } from './plannedHouse';
import { fillGapsWith } from './footprint';
import { estimatedCastersAt, rankShadowCasters } from './keyNeighbors';
import { PointCloudLayer } from './pointcloud/layer';
import { fitBuildings, type CloudFitResult } from './pointcloud/fit';
import type { SiteCloud } from './pointcloud/place';
import { buildPlateauGeometry, fetchPlateauBuildings, normalizeSpec, specMesh, specTop, type RoofSpec, type PlateauBuilding, type PlateauDatasetInfo, type PlateauFetchResult, type PlateauProgress } from './plateau';
import { estimateBoxRoof } from '../sunstudy/boxRoof';
import { hasLevels, levelAtSide, roadSideOf, sideOfOutward } from '../core/siteLevels';
import { skirtMesh } from './foundationSkirt';
import { scaleRoofSpec } from './plateau/roofSpec';
import { buildTerrainMesh, fetchHeightGrid, fetchHorizonProfile, minHeightInRing, sampleHeight, type HorizonProfile } from '../sunstudy/terrain';
import type { HeightGrid } from '../sunstudy/types';
import {
  FAR_NEIGHBOR_RADIUS_M,
  TERRAIN_AERIAL_RADIUS_M,
  TERRAIN_RADIUS_M,
  cropGrid,
  distanceOutsideConvex,
  farNeighborRelevant,
  farNeighborsNote,
  flattenGrid,
  glElevOfRing,
  grownRing,
  terrainDisclosureLine,
  hasRelief,
  terrainStatsOf,
  wantsFarNeighbors,
  type TerrainStats,
} from './terrainContext';

/** 想定の家（planned 付きの周辺建物） */
export type PlannedBuilding = NeighborBuilding & { planned: PlannedHouse };

// ---------------------------------------------------------------- 周辺建物を隠す・高さを直す（純粋な計算。DOM・THREE を使わない）

export interface LatLon {
  lat: number;
  lon: number;
}

// ---------------------------------------------------------------- 周辺建物の取得（PLATEAU → 国土地理院 → OpenStreetMap）

/** 周辺建物の取得元の選択（既定は PLATEAU。未整備・通信エラーなら国土地理院 → OpenStreetMap に落ちる） */
export type NeighborSourceChoice = 'plateau' | 'gsi' | 'osm';

/** 周辺建物を取る半径 (m)。航空写真（220 m）の中に収まる範囲 */
export const NEIGHBOR_RADIUS_M = 110;

/** SunContext.loadNeighbors の結果 */
/** 点群の当てはめの結果（日照ステップの表示用） */
export interface PointCloudSummary {
  points: number;
  /** 屋根を実測にした棟数と、その屋根の形の内訳 */
  fitted: number;
  kinds: Partial<Record<RoofSpec['kind'], number>>;
  /** そのままにした棟: PLATEAU LOD2 の実形状・利用者が直した建物 */
  lod2: number;
  user: number;
  /** 点が少ない（点群の端・欠け）・低い（解体済み・空き地の可能性） */
  few: number;
  low: number;
  /** 点群の範囲の外の棟 */
  outOfRange: number;
  trees: number;
}

export interface LoadNeighborsResult {
  /** 取り込んだ棟数（敷地に重なる建物を除いた後。手動の隣家・想定の家は含まない） */
  count: number;
  /** 実際に使った出典（PLATEAU に無い建物を国土地理院で補ったときは ['plateau', 'gsi']） */
  used: NeighborSourceChoice[];
  /** 利用者向けの注記（未整備・通信エラー・一部タイルの失敗・データ量の上限・補完の棟数） */
  notes: string[];
  /**
   * PLATEAU を試した結果（'plateau' で取得したときだけ。datasets・lodCounts は covered のときだけ入る）。
   * lodCounts は取得した全棟（敷地に重なる建物を除く前）、shapes は一覧に残った建物（count に数えた棟）の内訳。
   * 利用者向けの文（トースト）は出典行・注記と揃うように shapes で数える
   */
  plateau?: { datasets: PlateauDatasetInfo[]; lodCounts: Record<string, number>; status: PlateauFetchResult['status']; shapes: PlateauShapeCounts };
}

/** PLATEAU の建物の内訳（箱形 = LOD1、屋根形状あり = LOD2 以上。属性の無い旧データは unknown） */
export interface PlateauShapeCounts {
  /** うち推定の屋根（roofEstimate.ts）をかぶせた建物の数（box の内数） */
  est: number;
  box: number;
  roof: number;
  unknown: number;
}

/** PLATEAU が未整備の地域の注記（§4 のフォールバック表） */
export const NOTE_PLATEAU_MISSING = `この地域は PLATEAU（3D都市モデル）が未整備のため、周辺建物の高さは国土地理院の建物種類と足元の面積から推定しています（${HEIGHT_ESTIMATE_NOTE}・無壁舎 2.8m）。実際の高さが分かる建物は、建物をクリックして修正してください。`;
/** PLATEAU を取得できなかった（逆ジオコーダ・索引・tileset・全タイル・復号の失敗）ときの注記 */
export const NOTE_PLATEAU_ERROR = 'PLATEAU のデータを取得できなかったため（通信エラー）、周辺建物の高さは国土地理院の建物種類から推定しています。「🏘 周辺建物（PLATEAU）」でやり直せます。';

/**
 * PLATEAU で取れたときの国土地理院の補完と、未整備・通信エラーの退路（国土地理院 → OSM）を待つ上限 (ms)。
 * 補完は任意なので期限切れは []（PLATEAU だけで続ける）。退路では期限切れを失敗と同じに扱い次の取得元へ
 */
export const NEIGHBOR_FILL_TIMEOUT_MS = 10_000;

/** 中止（AbortError。進捗モーダルの「中止」・新しい取得による置き換え）か */
export function isAbortError(e: unknown): boolean {
  return (e instanceof DOMException || e instanceof Error) && e.name === 'AbortError';
}

/** 新しい取得（連打・建設地の変更）で置き換えられた古い取得が投げる中止 */
export function supersededError(): DOMException {
  return new DOMException('新しい取得で置き換えました', 'AbortError');
}

/**
 * p を待つ。signal の中止は signal.reason を投げ、ms を過ぎたら onTimeout() の値で抜ける（onTimeout が投げればその失敗）。
 * どちらで抜けても p 自体は止めない（下層の fetch は signal で止まる）
 */
export function waitWithLimit<T>(p: Promise<T>, ms: number, signal: AbortSignal | undefined, onTimeout: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject((signal?.reason as Error | undefined) ?? new Error('中止しました')));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(
      () =>
        finish(() => {
          try {
            resolve(onTimeout());
          } catch (e) {
            reject(e);
          }
        }),
      ms,
    );
    p.then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e)),
    );
  });
}

/** 小数 1 桁に丸める（NeighborBuilding.height の約束。PlateauBuilding.height は丸めていない） */
const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * PLATEAU の建物（anchor 基準）→ プレゼン側の周辺建物（ピン基準）。id `plateau:${gmlId}`・source 'plateau'・heightKind 'measured'・
 * height = round1(zmax − zmin)。ring/holes は toLocal(anchor, pin) の分だけ平行移動した新しい配列（PlateauBuilding は取得側のキャッシュと共有のため書き換えない）。
 * mesh は anchor 基準のまま持ち、buildNeighbors で同じ量を足して置く。label = 用途（無ければ名称）
 */
export function plateauToNeighborBuilding(b: PlateauBuilding, pin: LatLon): NeighborBuilding {
  const off = toLocal(b.attrs.anchor.lat, b.attrs.anchor.lon, pin.lat, pin.lon);
  const shift = (ring: EN[]) => ring.map((p) => ({ e: p.e + off.e, n: p.n + off.n }));
  const nb: NeighborBuilding = {
    ring: shift(b.ring),
    height: Math.max(0.1, round1(b.height)),
    source: 'plateau',
    heightKind: 'measured',
    id: `plateau:${b.gmlId}`,
    mesh: b.mesh,
    plateau: { ...b.attrs, anchor: { ...b.attrs.anchor } },
  };
  if (b.holes.length) nb.holes = b.holes.map(shift);
  const label = b.attrs.usage || b.attrs.name;
  if (label) nb.label = label;
  return nb;
}

/** 取得の進捗の文: '周辺建物（PLATEAU）: 建物タイル 3/6（8.1 MB）'（統合の段の「周辺建物を統合しています…」などはそのまま） */
export function plateauProgressText(p: Pick<PlateauProgress, 'message'>): string {
  return p.message.startsWith('周辺建物') ? p.message : `周辺建物（PLATEAU）: ${p.message}`;
}

/** PLATEAU で取れたときの注記（一部タイルの失敗・データ量の上限・隣接する未整備の市区・市区町村コードの改編の救済・国土地理院で補った棟数） */
export function plateauCoveredNotes(r: Extract<PlateauFetchResult, { status: 'covered' }>, fill: number): string[] {
  const notes: string[] = [];
  if (fill > 0) notes.push(`国土地理院の地図から ${fill} 棟を補いました（高さは建物の種類から推定）。`);
  if (r.failedTiles > 0) notes.push(`PLATEAU の建物タイル ${r.tiles.length + r.failedTiles} 枚のうち ${r.failedTiles} 枚を取得できなかったため、建物が欠けている可能性があります。`);
  if (r.truncated) notes.push('遠方の建物の一部は取得していません（データ量の上限）。');
  // 索引に無い市区は名前が分からない（索引に項目が無い）ので市区町村コードで示す
  if (r.missingMuniCds.length) notes.push(`隣接する市区（市区町村コード ${r.missingMuniCds.join('・')}）は PLATEAU が未整備のため、その範囲は国土地理院の推定で補いました。`);
  if (r.regionAdded?.length) notes.push(plateauRegionAddedNote(r.datasets, r.regionAdded));
  return notes;
}

/**
 * 市区町村コードの改編（浜松市 2024 年の区再編など）で逆ジオコーダのコードが索引に無く、索引の区域（region）で市区を補ったときの注記。
 * 「市区町村コードの改編のため、位置の重なる PLATEAU（愛知県名古屋市守山区・2022年度・LOD1）で補いました。」
 * データセット名は使ったデータセット（datasets）から引き、無ければ（tileset が取れずに落ちた）市区町村コードで示す
 */
export function plateauRegionAddedNote(datasets: readonly PlateauDatasetInfo[], regionAdded: readonly string[]): string {
  const names = regionAdded.map((cd) => datasets.find((d) => d.muniCd === cd)?.label ?? `市区町村コード ${cd}`);
  return `市区町村コードの改編のため、位置の重なる PLATEAU（${names.join('／')}）で補いました。`;
}

/** PLATEAU の建物のうち屋根形状（LOD2 以上）の棟数（lodCounts のキーは String(lod)）。取得全棟の数なので利用者向けの文には使わない（shapes を使う） */
export function roofShapeCount(lodCounts: Record<string, number>): number {
  let n = 0;
  for (const [lod, count] of Object.entries(lodCounts)) if (Number(lod) >= 2) n += count;
  return n;
}

/**
 * 一覧に残った PLATEAU の建物の内訳（箱形 / 屋根形状あり / 属性の無い旧データ）。
 * 判定は src/app/sunDisclosure.ts の isPlateauBox と同じ規則（建物の _lod、無ければデータセットの LOD が 2 以上なら屋根形状あり）。
 * sunDisclosure.ts の plateauShapeCounts（出典行の内訳）はこの関数の別名なので、トーストと出典行・注記は同じ数になる
 */
export function countPlateauShapes(list: Pick<NeighborBuilding, 'source' | 'plateau'>[]): PlateauShapeCounts {
  const c: PlateauShapeCounts = { est: 0, box: 0, roof: 0, unknown: 0 };
  for (const b of list) {
    if (b.source !== 'plateau') continue;
    const a = b.plateau;
    if (!a) c.unknown++;
    else if ((a.lod ?? a.datasetLod) >= 2) c.roof++;
    else {
      c.box++;
      if (a.roofEstimate && !a.roofEstimate.user) c.est++;
    }
  }
  return c;
}

/** 選んだ建物の色（2 点合わせの航空写真側の印 ALIGN_COLORS.target と同じオレンジ） */
export const NEIGHBOR_SELECT_COLOR = ALIGN_COLORS.target;
/** 隠した建物を薄く表示するときの不透明度 */
export const GHOST_OPACITY = 0.25;
/** 表示だけ隠した建物の薄い表示の色（計算から除外した建物は灰色） */
export const GHOST_VIEW_COLOR = '#7fb2e5';

/** リングの面積 (m²)。閉じた点（最後 = 最初）が重なっていても同じ値。座標が大きくても（地点によらない座標）桁落ちしないよう最初の点から測る */
export function ringArea(ring: EN[]): number {
  if (ring.length < 3) return 0;
  const o = ring[0];
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j].e - o.e) * (ring[i].n - o.n) - (ring[i].e - o.e) * (ring[j].n - o.n);
  return Math.abs(a) / 2;
}

/** リングの重心（面積で重み付け。点の並び・閉じた点の重なりによらない）。面積が 0 なら頂点の平均。最初の点から測って桁落ちを防ぐ */
export function ringCentroid(ring: EN[]): EN {
  if (!ring.length) return { e: 0, n: 0 };
  const o = ring[0];
  let a = 0;
  let ce = 0;
  let cn = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const je = ring[j].e - o.e;
    const jn = ring[j].n - o.n;
    const ie = ring[i].e - o.e;
    const in_ = ring[i].n - o.n;
    const k = je * in_ - ie * jn;
    a += k;
    ce += (je + ie) * k;
    cn += (jn + in_) * k;
  }
  if (Math.abs(a) < 1e-9) {
    const n = ring.length;
    return ring.reduce((s, p) => ({ e: s.e + (p.e - o.e) / n, n: s.n + (p.n - o.n) / n }), { e: o.e, n: o.n });
  }
  return { e: o.e + ce / (3 * a), n: o.n + cn / (3 * a) };
}

/** 点がリングの内側か（偶奇判定） */
export function pointInRing(p: EN, ring: EN[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.n > p.n !== b.n > p.n && p.e < ((b.e - a.e) * (p.n - a.n)) / (b.n - a.n) + a.e) inside = !inside;
  }
  return inside;
}

/**
 * 地点 origin（緯度・経度）から測った東・北 (m) を、どの地点から測っても同じ値になる東・北 (m) に直す
 * （緯度・経度 × 1° の長さ。基準の緯度は整数度）。建設地のピンを動かして取り直しても同じ建物が同じキーになるように使う
 */
export function absoluteEN(p: EN, origin: LatLon): EN {
  const o = metersPerDegree(origin.lat);
  const lat = origin.lat + p.n / o.mLat;
  const lon = origin.lon + p.e / o.mLon;
  const ref = metersPerDegree(Math.round(origin.lat));
  return { e: lon * ref.mLon, n: lat * ref.mLat };
}

const half = (v: number) => (Math.round(v * 2) / 2).toFixed(1);

/**
 * 周辺建物の「同じ建物か」を表すキー。
 *  - PLATEAU: `plateau:${gml_id}`（ピン移動・取り直しで不変。年度更新で変わり得るので、その時は外形で当て直す）
 *  - 国土地理院・OSM: 出典 + 重心（0.5 m 単位）+ 面積（1 m² 単位）。origin（外形を測った地点 = 取得したときのピン）を渡すと
 *    重心を地点によらない座標（absoluteEN）で測るので、ピンを動かして取り直しても同じ建物は同じキーになる
 *  - 手動の隣家: 番号（id）。同じ大きさ・場所に 2 棟足しても別の建物になる（id が無ければ形のキー）
 */
export function neighborKey(b: Pick<NeighborBuilding, 'ring' | 'source' | 'id' | 'plateau'>, origin?: LatLon | null): string {
  if (b.plateau?.gmlId) return `plateau:${b.plateau.gmlId}`;
  if (b.source === 'manual' && b.id) return `manual:${b.id}`;
  const c = ringCentroid(b.ring);
  const p = origin ? absoluteEN(c, origin) : c;
  return `${b.source}:${half(p.e)}:${half(p.n)}:${Math.round(ringArea(b.ring))}`;
}

/**
 * 2 つの外形が同じ建物か（キーが丸めの境目でずれたとき・国土地理院と OSM で外形が少し違うときの照合）:
 * 面積の比が 0.6〜1/0.6 で、互いの重心が相手の内側にある
 */
export function sameFootprint(a: EN[], b: EN[]): boolean {
  const aa = ringArea(a);
  const ab = ringArea(b);
  if (!(aa > 0 && ab > 0)) return false;
  const r = aa / ab;
  if (r < 0.6 || r > 1 / 0.6) return false;
  return pointInRing(ringCentroid(a), b) && pointInRing(ringCentroid(b), a);
}

/**
 * 隠し方:
 *  - 'view' = 表示だけ隠す（3D には描かないが、影は落とし、部屋の日当たり・日照時間マップにも入れる。プレゼンで視点を遮る建物など）
 *  - 'exclude' = 計算から除外（描かない・影を落とさない・解析に入れない。解体予定の既存建物など）
 */
export type HideMode = 'view' | 'exclude';
/** 隠した理由: 解体予定／敷地内の既存建物／データの誤り／その他（自由記述は note） */
export type HideReason = 'demolish' | 'onSite' | 'dataError' | 'other';

/** 隠し方・理由の記録 */
export interface HideRecord {
  mode: HideMode;
  reason: HideReason;
  /** 理由の自由記述（その他のとき。ほかの理由でも補足として残す） */
  note?: string;
}

export const HIDE_MODES: readonly HideMode[] = ['exclude', 'view'];
export const HIDE_REASONS: readonly HideReason[] = ['demolish', 'onSite', 'dataError', 'other'];
/** 隠し方の名前（選択肢・一覧の見出し） */
export const HIDE_MODE_NAME: Readonly<Record<HideMode, string>> = { view: '表示だけ隠す（影・解析には残す）', exclude: '計算から除外' };
/** 隠し方の短い名前（一覧のボタン・資料の表） */
export const HIDE_MODE_SHORT: Readonly<Record<HideMode, string>> = { view: '表示だけ隠す', exclude: '計算から除外' };
/** 理由の名前 */
export const HIDE_REASON_LABEL: Readonly<Record<HideReason, string>> = { demolish: '解体予定', onSite: '敷地内の既存建物', dataError: 'データの誤り', other: 'その他' };
/** 記録の無い（古い）隠す記録の扱い: 計算から除外・その他（以前の「隠す」は影・解析からも外していた） */
export const LEGACY_HIDE_RECORD: Readonly<HideRecord> = { mode: 'exclude', reason: 'other' };

/**
 * 隠す記録を読む（保存データ・古い記録・欠けた値）。mode・reason が無い／知らない値なら 計算から除外・その他。
 * note は前後の空白を落とし、空なら付けない（200 文字まで）
 */
export function normalizeHideRecord(raw: unknown): HideRecord {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mode = HIDE_MODES.includes(r.mode as HideMode) ? (r.mode as HideMode) : LEGACY_HIDE_RECORD.mode;
  const reason = HIDE_REASONS.includes(r.reason as HideReason) ? (r.reason as HideReason) : LEGACY_HIDE_RECORD.reason;
  const note = typeof r.note === 'string' ? r.note.trim().slice(0, 200) : '';
  return note ? { mode, reason, note } : { mode, reason };
}

/** 理由の表示（その他は自由記述を括弧で。例 'その他（車庫の屋根）'） */
export function hideReasonText(r: Pick<HideRecord, 'reason' | 'note'>): string {
  const base = HIDE_REASON_LABEL[r.reason];
  return r.note ? `${base}（${r.note}）` : base;
}

/**
 * 隠す・高さの記録（キー → 状態）。外形は地点によらない座標（absoluteEN）で、手動の隣家には無い。
 * hidden は隠した建物のキー（どちらの隠し方でも）、hideInfo はその隠し方・理由。
 * hideInfo に無いキー（古い記録）は 計算から除外・その他（LEGACY_HIDE_RECORD）として扱う
 */
export interface NeighborEdits {
  hidden: Set<string>;
  hideInfo: Map<string, HideRecord>;
  heights: Map<string, number>;
  footprints: Map<string, EN[]>;
  /** 利用者が直した屋根（形・軒高・棟高・向き・階数・階高）。PLATEAU の建物の mesh・高さをこの仕様で作り直す */
  roofs: Map<string, RoofSpec>;
  /** 高さを現地で測って確定した建物 */
  confirmed: Set<string>;
  /** 利用者が「戻す」で戻した建物。新築の家に重なっていても、取り直しのたびに自動で隠し直さない */
  keepVisible: Set<string>;
  /** 現況写真から取った外壁・屋根の色（#rrggbb） */
  colors?: Map<string, { wall?: string; roof?: string }>;
}

export function emptyEdits(): NeighborEdits {
  return { hidden: new Set(), hideInfo: new Map(), heights: new Map(), footprints: new Map(), roofs: new Map(), confirmed: new Set(), keepVisible: new Set(), colors: new Map() };
}

/** 自動で隠した建物の理由の補足（一覧に「敷地内の既存建物（新築の家に重なるため自動）」と出る） */
export const AUTO_HIDE_NOTE = '新築の家に重なるため自動';

/**
 * 新築の家に重なる建物（建て替え前の既存建物など）を「敷地内の既存建物」として計算から除外し、「隠した建物」の一覧に入れる。
 * 一覧ごと消していた頃は、北側の隣家に家の外形が少し食い込むだけで隣家が消え、戻す手段が無かった。
 * 隠した建物なので「戻す」で戻せ、「表示だけにする」で重なっていても 3D に出せる。
 * 利用者が一度戻した建物（edits.keepVisible）と、すでに記録のある建物はそのまま。戻り値: 今回新たに隠した棟数
 */
export function autoHideOverlapping(list: NeighborBuilding[], overlaps: (b: NeighborBuilding) => boolean, edits: NeighborEdits, keyOf: (b: NeighborBuilding) => string, footprintOf: (b: NeighborBuilding) => EN[] | null): number {
  let n = 0;
  for (const b of list) {
    if (b.source === 'manual' || b.planned || !overlaps(b)) continue;
    const k = keyOf(b);
    if (edits.keepVisible.has(k) || edits.hidden.has(k)) continue;
    b.hidden = true;
    edits.hidden.add(k);
    edits.hideInfo.set(k, { mode: 'exclude', reason: 'onSite', note: AUTO_HIDE_NOTE });
    const fp = footprintOf(b);
    if (fp) edits.footprints.set(k, fp);
    n++;
  }
  return n;
}

/** 取得後の注記: 新築の家に重なる建物を自動で除外した */
export const autoHideNote = (n: number) =>
  `新築の家に重なる建物 ${n} 棟を「敷地内の既存建物」として計算から除外しました（建て替え前の家など）。隣の家なら「隠した建物」から戻すか、「表示だけにする」で重なったまま 3D に出せます。`;

/** 自動で隠した建物か（理由の補足で見分ける） */
export function isAutoHidden(edits: NeighborEdits, key: string): boolean {
  return edits.hidden.has(key) && edits.hideInfo.get(key)?.note === AUTO_HIDE_NOTE;
}

/** キーの隠す記録（隠していなければ null。隠し方・理由の無い古い記録は 計算から除外・その他） */
export function hideRecordOf(edits: NeighborEdits, key: string): HideRecord | null {
  if (!edits.hidden.has(key)) return null;
  return normalizeHideRecord(edits.hideInfo?.get(key));
}

/** 記録の付いたキー（隠した・高さを直した） */
function editedKeys(edits: NeighborEdits): Set<string> {
  return new Set([...edits.hidden, ...edits.heights.keys(), ...edits.roofs.keys(), ...edits.confirmed, ...(edits.colors?.keys() ?? [])]);
}

/**
 * 取り直した一覧に、隠す・高さの記録を当て直す（list の hidden を付け直し、記録のキーを今の建物のキーに付け替える）。
 *  1) キーが同じ記録 2) 無ければ、どの建物にもキーで当たらなかった記録のうち外形が同じ（sameFootprint）もの。
 * keyOf: 建物のキー、footprintOf: 照合に使う外形（手動の隣家は null = キーだけで照合）。
 * 戻り値: 隠した建物の数（今の一覧の中で）
 */
export function reapplyEdits(list: NeighborBuilding[], keyOf: (b: NeighborBuilding) => string, footprintOf: (b: NeighborBuilding) => EN[] | null, edits: NeighborEdits): number {
  const keys = list.map(keyOf);
  const recs = editedKeys(edits);
  const exact = new Set(keys.filter((k) => recs.has(k)));
  const free = [...recs].filter((k) => !exact.has(k) && (edits.footprints.get(k)?.length ?? 0) >= 3);
  // 記録 → 当たった今のキー（外形で当たったものだけ。付け替える）
  const moves = new Map<string, Set<string>>();
  if (free.length)
    list.forEach((b, i) => {
      if (recs.has(keys[i])) return;
      const fp = footprintOf(b);
      if (!fp || fp.length < 3) return;
      const r = free.find((k) => sameFootprint(fp, edits.footprints.get(k)!));
      if (!r) return;
      if (!moves.has(r)) moves.set(r, new Set());
      moves.get(r)!.add(keys[i]);
      // 照合に使った外形は今の建物の外形に更新する
      edits.footprints.set(keys[i], fp);
    });
  for (const [from, tos] of moves) {
    for (const to of tos) {
      if (edits.hidden.has(from)) {
        edits.hidden.add(to);
        // 隠し方・理由も一緒に付け替える（古い記録で無ければ付けない = 計算から除外・その他のまま）
        const info = edits.hideInfo.get(from);
        if (info) edits.hideInfo.set(to, { ...info });
      }
      const hgt = edits.heights.get(from);
      if (hgt != null && !edits.heights.has(to)) edits.heights.set(to, hgt);
      const roof = edits.roofs.get(from);
      if (roof && !edits.roofs.has(to)) edits.roofs.set(to, roof);
      if (edits.confirmed.has(from)) edits.confirmed.add(to);
      const col = edits.colors?.get(from);
      if (col && !edits.colors!.has(to)) edits.colors!.set(to, { ...col });
    }
    edits.hidden.delete(from);
    edits.hideInfo.delete(from);
    edits.heights.delete(from);
    edits.roofs.delete(from);
    edits.confirmed.delete(from);
    edits.colors?.delete(from);
    edits.footprints.delete(from);
  }
  let n = 0;
  list.forEach((b, i) => {
    b.hidden = edits.hidden.has(keys[i]);
    if (b.hidden) n++;
  });
  return n;
}

/** 範囲選択: 画面上の点（建物の中心を投影した px）のうち、2 隅 a・b の長方形（どちら向きのドラッグでも）に入るもののキー */
export function keysInRect(pts: { key: string; x: number; y: number }[], a: { x: number; y: number }, b: { x: number; y: number }): string[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  const out = new Set<string>();
  for (const p of pts) if (Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) out.add(p.key);
  return [...out];
}

/** 外形の当たり判定: 点 p（東・北 m）を含む外形のうち、いちばん小さいもののキー（無ければ null） */
export function pickRingAt(items: { key: string; ring: EN[] }[], p: EN): string | null {
  let best: string | null = null;
  let ba = Infinity;
  for (const it of items) {
    if (it.ring.length < 3 || !pointInRing(p, it.ring)) continue;
    const a = ringArea(it.ring);
    if (a < ba) {
      ba = a;
      best = it.key;
    }
  }
  return best;
}

export function textSprite(text: string, opts: { size?: number; color?: string; bg?: string; scale?: number } = {}): THREE.Sprite {
  const size = opts.size ?? 48;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = `bold ${size}px 'Noto Sans JP', 'Hiragino Sans', sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + size * 0.8;
  c.width = w;
  c.height = Math.ceil(size * 1.5);
  ctx.font = `bold ${size}px 'Noto Sans JP', 'Hiragino Sans', sans-serif`;
  if (opts.bg) {
    ctx.fillStyle = opts.bg;
    const r = c.height / 2;
    ctx.beginPath();
    ctx.roundRect(0, 0, c.width, c.height, r);
    ctx.fill();
  }
  ctx.fillStyle = opts.color ?? '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + size * 0.05);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // 画面上で一定の大きさ（距離で拡大縮小しない）
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false, sizeAttenuation: false });
  const sp = new THREE.Sprite(mat);
  const s = (opts.scale ?? 1) * 0.032;
  sp.scale.set((c.width / c.height) * s, s, 1);
  sp.renderOrder = 10;
  return sp;
}

export interface ContextState {
  site: SiteLocation;
  neighbors: NeighborBuilding[];
  showAerial: boolean;
  showNeighbors: boolean;
  showSunPath: boolean;
  /** 道路・緑地・街路樹（OpenStreetMap） */
  showStreets: boolean;
  /** 地形（国土地理院 標高タイル）: 3D に起伏を出し、影・解析の遮蔽物にも入れる。切ると平らな地面として計算 */
  showTerrain: boolean;
  aerialLoaded: boolean;
  terrainLoaded: boolean;
}

/** 読み込んだ地形（loadTerrain の結果。SunContext.terrain） */
export interface TerrainData {
  /** 標高の格子（ピンからの東・北 m。標高 T.P.） */
  grid: HeightGrid;
  /** 敷地のまわりを設計 GL に平らにならした格子（3D・足元・解析はこちら） */
  flat: HeightGrid;
  stats: TerrainStats;
  /** 遠方（±10 km）の山並みによる地平線（方位ごとの仰角）。取れなければ null */
  horizon: HorizonProfile | null;
  /** 格子を取った地点（ピン）と、平らにした範囲（東・北） */
  origin: LatLon;
  flatRing: EN[];
}

/** SunContext.loadTerrain の結果 */
export interface LoadTerrainResult {
  stats: TerrainStats;
  horizon: boolean;
}

/** 想定の家 1 棟の控え（取り消し用） */
export interface PlannedSnapshot {
  house: PlannedHouse;
  hide: HideRecord | null;
}

export class SunContext {
  readonly group = new THREE.Group();
  private aerial = new THREE.Group();
  private neighborsG = new THREE.Group();
  /**
   * 隠した建物の薄い表示（影を落とさない・解析に入らない: userData.neighbor を付けず noShadow）。
   * 表示だけ隠した建物の影は、別に neighborsG に影だけのメッシュ（userData.shadowOnly）を作る
   */
  private ghostsG = new THREE.Group();
  private pathG = new THREE.Group();
  private sunMarker = new THREE.Group();
  /** 太陽の通り道の図（弧・時刻・方位の輪・いまの太陽） */
  private diagram = new SunDiagram(this.pathG, this.sunMarker);
  private aerialInfo: { west: number; east: number; south: number; north: number; tex: THREE.Texture; px?: PixelGrid | null } | null = null;
  state: ContextState;
  year = new Date().getFullYear();
  /** 隠す・高さの記録（取り直し・建設地の微調整の後も同じ建物に当て直す。「周辺建物をすべて消す」で消える） */
  readonly edits: NeighborEdits = emptyEdits();
  /** state.neighbors の外形を測った地点（取得したときのピン）。キーを地点によらない座標で作る */
  private neighborsOrigin: LatLon | null = null;
  private keyCache = new WeakMap<NeighborBuilding, string>();
  private seq = 0;
  /** loadNeighbors の世代番号（同時に 2 本走ったとき、後に始めた方だけが一覧を書く。古い方は AbortError で抜ける） */
  private loadSeq = 0;
  /** 隠した建物をすべて薄く表示する（「建物を選んで隠す」の間。薄い建物をクリックして戻せる） */
  private ghostsOn = false;
  /** 隠した建物のうち、これだけは薄く表示する（「隠した建物」の一覧で指している行） */
  private previewKey: string | null = null;
  private highlightKeys = new Set<string>();
  private mats: {
    ghost: THREE.Material;
    ghostView: THREE.Material;
    ghostSel: THREE.Material;
    sel: THREE.Material;
    shadowOnly: THREE.Material;
    edge: THREE.LineBasicMaterial;
    edgeSel: THREE.LineBasicMaterial;
  } | null = null;
  /** buildNeighbors の後に呼ぶ（日照ステップの一覧・選択の表示を合わせる。ステップを離れるときは null に戻す） */
  onNeighborsChange: (() => void) | null = null;
  /** 想定の家を 3D・影・解析に含めるか（setPlannedEnabled） */
  private plannedOn = true;
  /** 最後に選んだ取得元（建設地の変更・微調整で取り直すときに使う。PLATEAU が未整備で国土地理院に落ちても 'plateau' のまま） */
  lastSource: NeighborSourceChoice = 'plateau';
  /** 推定の屋根（LOD1 の低層住宅に寄棟をかぶせる）。次に周辺建物を取り直すときから効く */
  roofEstimate = true;
  /** 最後の取得の結果（注記・出典の表示用。まだ取っていなければ null） */
  lastLoad: LoadNeighborsResult | null = null;
  /** 点群（航空レーザ・スキャン）の点と、点群から見つけた木 */
  readonly cloudLayer = new PointCloudLayer();
  /** 当てはめに使った点群と結果（origin = 点群の東・北の原点） */
  cloudData: { cloud: SiteCloud; result: CloudFitResult; origin: LatLon; summary: PointCloudSummary } | null = null;
  showCloudPoints = true;
  showCloudTrees = true;

  constructor(
    readonly viewer: Viewer,
    site: SiteLocation,
  ) {
    this.state = { site, neighbors: [], showAerial: true, showNeighbors: true, showSunPath: true, showStreets: true, showTerrain: true, aerialLoaded: false, terrainLoaded: false };
    this.ghostsG.name = 'neighbor-ghosts';
    this.streetsG.name = 'streets';
    this.terrainG.name = 'terrain';
    this.group.add(this.aerial, this.neighborsG, this.ghostsG, this.streetsG, this.pathG, this.sunMarker, this.cloudLayer.group);
    viewer.groups.context.add(this.group);
    // 地形は viewer.groups.terrain（解析の遮蔽物の種別 'terrain'）。無い viewer（テストの偽物）では周辺環境のグループに入れる
    ((viewer.groups as Partial<Record<'terrain', THREE.Group>>).terrain ?? this.group).add(this.terrainG);
  }

  // ---------------------------------------------------------------- 地形（国土地理院 標高タイル）
  private terrainG = new THREE.Group();
  /** 読み込んだ地形（まだ無ければ null） */
  terrain: TerrainData | null = null;
  private terrainSeq = 0;
  /** 地形メッシュを置いたときの向き・中心（変わったら平らにする範囲・メッシュを作り直す） */
  private terrainPlaced: { north: number; cx: number; cz: number } | null = null;
  private terrainMats: { photo: THREE.MeshStandardMaterial | null; plain: THREE.MeshStandardMaterial } | null = null;
  /** 地形の読み込み・地平線の取得が終わった後に呼ぶ（右パネルの表示を合わせる。ステップを離れるときは null に戻す） */
  onTerrainChange: (() => void) | null = null;

  /** 地形のメッシュのグループ（メッシュは userData.terrain、BVH 付き） */
  get terrainGroup(): THREE.Group {
    return this.terrainG;
  }

  /** 地形を影・解析に入れているか（読み込み済みで表示している） */
  get terrainActive(): boolean {
    return !!this.terrain && this.state.showTerrain;
  }

  /**
   * 傾斜地（敷地の中の地形）の地面の高さ（東・北 → GL からの m）。外構が groundAt を持つときだけ（平らな敷地は undefined）
   */
  siteHeightEN(): ((e: number, n: number) => number) | undefined {
    const st = this.viewer.state;
    let ga = st?.site?.groundAt;
    // 道路・隣地の高さだけを入れた敷地（敷地の中は平ら）: 敷地の四角の外は、その辺の路面・隣地の地盤の高さ
    if (!ga && st && hasLevels(st.model.siteLevels)) {
      const lv = st.model.siteLevels;
      const { min, max } = st.site;
      const road = roadSideOf(st.model) ?? sideOfOutward(st.site.roadDir.x, st.site.roadDir.z);
      ga = (x: number, z: number) => {
        const dx = Math.max(min.x - x, 0, x - max.x);
        const dz = Math.max(min.y - z, 0, z - max.y);
        if (dx === 0 && dz === 0) return 0;
        const side = dx >= dz ? (x < min.x ? 'left' : 'right') : z < min.y ? 'top' : 'bottom';
        return levelAtSide(lv, side, side === road);
      };
    }
    if (!ga) return undefined;
    return (e, n) => {
      const w = this.toWorld(e, n);
      return ga(w.x, w.z);
    };
  }

  /** 地理院の地形のならしを、今の敷地（形・地形）に合わせ直す（敷地の高低差を変えたとき） */
  reflattenTerrain() {
    const t = this.terrain;
    if (!t) return;
    const flatRing = this.flatRing();
    const siteH = this.siteHeightEN();
    const groundElev = glElevOfRing(t.grid, flatRing, siteH);
    t.flat = flattenGrid(t.grid, flatRing, groundElev, undefined, siteH);
    t.stats = terrainStatsOf(t.grid, groundElev, TERRAIN_RADIUS_M);
    t.flatRing = flatRing;
    this.rebuildTerrain();
  }

  /** 平らにならす範囲（敷地。無ければ建物の外形）を 1.5 m 広げた輪郭（東・北） */
  flatRing(): EN[] {
    const ring = this.targetRing();
    return ring ? grownRing(ring, 1.5) : [];
  }

  /**
   * 地形（標高の格子 ±TERRAIN_RADIUS_M）と遠方の地平線（±10 km）を取る。敷地のまわりは設計 GL（y = 0）に平らにならし、
   * 周辺建物の足元・街路の高さ・影の範囲を作り直す。中止（opts.signal）は例外、後から始まった取得があれば AbortError（supersededError）
   */
  async loadTerrain(opts: { signal?: AbortSignal; onProgress?: (msg: string) => void } = {}): Promise<LoadTerrainResult> {
    const seq = ++this.terrainSeq;
    const { lat, lon } = siteLatLon(this.state.site);
    const raw = await fetchHeightGrid(lat, lon, TERRAIN_RADIUS_M, { signal: opts.signal, onProgress: opts.onProgress });
    if (seq !== this.terrainSeq) throw supersededError();
    // タイル単位の格子を航空写真の範囲（±TERRAIN_AERIAL_RADIUS_M）に切り、端に裾を付ける（端が宙に浮いて見えない）
    const grid = cropGrid(raw, TERRAIN_AERIAL_RADIUS_M, 25);
    const flatRing = this.flatRing();
    const siteH = this.siteHeightEN();
    const groundElev = glElevOfRing(grid, flatRing, siteH);
    const flat = flattenGrid(grid, flatRing, groundElev, undefined, siteH);
    const stats = terrainStatsOf(grid, groundElev, TERRAIN_RADIUS_M);
    this.terrain = { grid, flat, stats, horizon: null, origin: { lat, lon }, flatRing };
    this.state.terrainLoaded = true;
    this.terrainPlaced = null;
    this.rebuildTerrain();
    this.buildNeighbors();
    this.rebuildStreets();
    this.onTerrainChange?.();
    // 遠方の山並み（冬の低い太陽を遮る）。失敗しても平らな地平線（null）で続ける
    opts.onProgress?.('遠方の地形（±10 km）を調べています…');
    const hz = await fetchHorizonProfile(lat, lon, groundElev, { signal: opts.signal, radiusKm: 10 });
    if (seq !== this.terrainSeq) throw supersededError();
    if (this.terrain) this.terrain.horizon = hz.source === 'none' ? null : hz;
    this.publishTerrainHooks();
    this.onTerrainChange?.();
    return { stats, horizon: !!this.terrain?.horizon };
  }

  /** 地形を捨てる（平らな地面に戻す） */
  clearTerrain() {
    this.terrainSeq++;
    this.terrain = null;
    this.state.terrainLoaded = false;
    clearGroup(this.terrainG);
    this.publishTerrainHooks();
    this.buildNeighbors();
    this.rebuildStreets();
    this.onTerrainChange?.();
  }

  /**
   * 解析（analysis.ts）が viewer から読む地形の情報: 遠方の地平線（sunSamplesForDay が太陽を除く）と地面の高さ（日照時間マップの測定点）。
   * 地形を切っている・無いときは外す（平らな地面として計算）
   */
  private publishTerrainHooks() {
    const ud = this.viewer.userData as { sunHorizon?: HorizonProfile | null; terrainYWorld?: ((x: number, z: number) => number) | null };
    const on = this.terrainActive;
    ud.sunHorizon = on ? (this.terrain?.horizon ?? null) : null;
    ud.terrainYWorld = on ? (x: number, z: number) => this.terrainYWorld(x, z) : null;
    // 影の範囲: 地形（丘の影）が届くよう太陽を遠くに置く。平らな地面なら既定（80 m）に戻す
    const v = this.viewer as Viewer & { setShadowReach?: (reach: number) => void };
    v.setShadowReach?.(on && this.terrain && wantsFarNeighbors(this.terrain.stats) ? TERRAIN_RADIUS_M + 60 : 80);
  }

  /** 地形の高さ（ワールド y。設計 GL = 0）。地形が無い・切っているときは 0 */
  terrainY(e: number, n: number): number {
    const t = this.terrain;
    if (!t || !this.state.showTerrain) return 0;
    const h = sampleHeight(t.flat, e, n);
    return h === h ? h - t.stats.groundElev : 0;
  }

  /** ワールド XZ での地形の高さ */
  terrainYWorld(x: number, z: number): number {
    if (!this.terrain || !this.state.showTerrain) return 0;
    const en = this.fromWorld(new THREE.Vector3(x, 0, z));
    return this.terrainY(en.e, en.n);
  }

  /** 周辺建物を取る半径 (m): 高台がある地形では遠く（FAR_NEIGHBOR_RADIUS_M）まで取り、高台の建物だけ残す */
  neighborRadius(): number {
    return this.terrainActive && wantsFarNeighbors(this.terrain!.stats) ? FAR_NEIGHBOR_RADIUS_M : NEIGHBOR_RADIUS_M;
  }

  /** 資料・解析結果の注記の行（地形を読み込んでいなければ null） */
  terrainLine(): string | null {
    return terrainDisclosureLine(this.terrain?.stats ?? null, this.terrainActive);
  }

  /**
   * 地形のメッシュを作り直す（平らにならした格子 → 三角形の網。航空写真があれば貼る）。
   * メッシュは東・北の局所座標（x = 東, y = 高さ, z = −北）で作り、向き（真北）・中心をメッシュの変換で合わせる（BVH はそのまま使える）
   */
  rebuildTerrain() {
    clearGroup(this.terrainG);
    this.terrainMats = null;
    const t = this.terrain;
    const st = this.viewer.state;
    if (!t || !st) return;
    const mesh = buildTerrainMesh(t.flat, t.stats.groundElev, { maxVertices: 160_000 });
    const ai = this.aerialInfo;
    const plain = new THREE.MeshStandardMaterial({ color: '#9a9d82', roughness: 0.95, metalness: 0 });
    let photo: THREE.MeshStandardMaterial | null = null;
    if (ai) {
      // 航空写真の範囲（ピン基準の東・北）を UV に。写真の外は縁の色で伸びる
      const pos = mesh.geometry.getAttribute('position');
      const uv = new Float32Array(pos.count * 2);
      const aw = ai.east - ai.west || 1;
      const ah = ai.north - ai.south || 1;
      for (let i = 0; i < pos.count; i++) {
        const u = (pos.getX(i) - ai.west) / aw;
        const v = (-pos.getZ(i) - ai.south) / ah;
        uv[i * 2] = u < 0 ? 0 : u > 1 ? 1 : u;
        uv[i * 2 + 1] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      // 写真は撮影時の光を含むので少し暗い倍率で受ける（平らな航空写真と同じ）
      photo = new THREE.MeshStandardMaterial({ map: ai.tex, color: new THREE.Color().setScalar(0.74), roughness: 0.95, metalness: 0 });
    }
    (mesh.material as THREE.Material).dispose();
    this.terrainMats = { photo, plain };
    mesh.material = plain;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    this.terrainG.add(mesh);
    this.terrainPlaced = null;
    this.placeTerrain();
    this.applyVisibility();
  }

  /**
   * 地形のメッシュを今の向き（真北）・中心に置く。向き・中心が変わっていたら、平らにならす範囲（敷地は建物の座標）が
   * 変わるので格子とメッシュを作り直す（buildNeighbors から毎回呼ばれるが、変わっていなければ変換を合わせるだけ）
   */
  private placeTerrain() {
    const t = this.terrain;
    const st = this.viewer.state;
    const mesh = this.terrainG.children[0] as THREE.Mesh | undefined;
    if (!t || !st) return;
    const c = st.meta.bbox.getCenter(new THREE.Vector3());
    const north = st.model.northAngleDeg;
    const p = this.terrainPlaced;
    if (mesh && p && (Math.abs(p.north - north) > 0.01 || Math.abs(p.cx - c.x) > 0.01 || Math.abs(p.cz - c.z) > 0.01)) {
      // 平らにする範囲を今の敷地に合わせ直す
      this.reflattenTerrain();
      return;
    }
    if (!mesh) {
      this.rebuildTerrain();
      return;
    }
    const a0 = (north * Math.PI) / 180;
    const northV = new THREE.Vector3(Math.sin(a0), 0, -Math.cos(a0));
    const eastV = new THREE.Vector3(Math.cos(a0), 0, Math.sin(a0));
    const m = new THREE.Matrix4().makeBasis(eastV, new THREE.Vector3(0, 1, 0), northV.clone().negate()).setPosition(this.toWorld(0, 0, 0));
    mesh.matrix.identity();
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    mesh.applyMatrix4(m);
    mesh.updateMatrixWorld(true);
    this.terrainPlaced = { north, cx: c.x, cz: c.z };
  }

  // ---------------------------------------------------------------- 街路・緑地・樹木（OpenStreetMap）
  private streetsG = new THREE.Group();
  private streetsData: StreetData | null = null;
  private streetsSeq = 0;
  /** 街路の読み込み済みの内訳（説明文・案内用） */
  streetCounts: { roads: number; greens: number; trees: number } | null = null;

  /** 道路の中心線（東・北 m）。建物の向きを道路にそろえるときに使う */
  roadLines(): EN[][] {
    return this.streetsData?.roads.map((r) => r.pts) ?? [];
  }

  hasStreets(): boolean {
    return !!this.streetsData;
  }

  /**
   * OpenStreetMap から道路・緑地・樹木を取って描く（建物は別）。周辺建物を取った後に呼ぶ。
   * 敷地の中（自分の外構がある）と建物の中には木を植えない。航空写真の上に少し浮かせて描く
   */
  async loadStreets(opts: { signal?: AbortSignal } = {}): Promise<{ roads: number; greens: number; trees: number; sources: string[] }> {
    const seq = ++this.streetsSeq;
    const { lat, lon } = siteLatLon(this.state.site);
    const R = NEIGHBOR_RADIUS_M + 30;
    // 道路は国土地理院（実測の幅員。全国）を主に、緑地・樹木は OpenStreetMap（届く環境なら）。両方同時に取る
    const [gsi, osm] = await Promise.allSettled([fetchGsiRoads(lat, lon, R, opts), fetchOsmStreets(lat, lon, R, opts)]);
    if (seq !== this.streetsSeq) throw supersededError();
    if (opts.signal?.aborted) throw (opts.signal.reason as Error | undefined) ?? new Error('中止しました');
    const sources: string[] = [];
    const data: StreetData = { roads: [], greens: [], trees: [] };
    if (gsi.status === 'fulfilled' && gsi.value.length) {
      data.roads = gsi.value;
      sources.push('国土地理院');
    }
    if (osm.status === 'fulfilled') {
      if (!data.roads.length) data.roads = osm.value.roads;
      data.greens = osm.value.greens;
      data.trees = osm.value.trees;
      sources.push('OpenStreetMap');
    }
    if (!sources.length) throw (gsi.status === 'rejected' ? gsi.reason : (osm as PromiseRejectedResult).reason) as Error;
    this.streetsData = data;
    this.rebuildStreets();
    return { ...this.streetCounts!, sources };
  }

  /** 点検・テスト用: Overpass の要素（JSON）から街路を作る */
  setStreetsFromOsm(elements: unknown[]) {
    const { lat, lon } = siteLatLon(this.state.site);
    const R = NEIGHBOR_RADIUS_M + 30;
    const parsed = parseOsmStreets(elements as Parameters<typeof parseOsmStreets>[0], lat, lon, R);
    const cur = this.streetsData;
    this.streetsData = { roads: parsed.roads.length ? parsed.roads : (cur?.roads ?? []), greens: parsed.greens, trees: parsed.trees };
    this.rebuildStreets();
  }

  rebuildStreets() {
    clearGroup(this.streetsG);
    const data = this.streetsData;
    if (!data) {
      this.streetCounts = null;
      return;
    }
    const st = this.viewer.state!;
    const site = st.site;
    const bb = st.meta.bbox;
    const rings = this.state.neighbors.filter((b) => this.isActive(b) && !b.hidden).map((b) => b.ring);
    const exclude = (p: THREE.Vector3) => {
      if (p.x > site.min.x - 1 && p.x < site.max.x + 1 && p.z > site.min.y - 1 && p.z < site.max.y + 1) return true;
      if (p.x > bb.min.x - 1 && p.x < bb.max.x + 1 && p.z > bb.min.z - 1 && p.z < bb.max.z + 1) return true;
      const en = this.fromWorld(p);
      return rings.some((r) => pointInRing(en, r));
    };
    // 地形があれば路面・木の足元を地形の高さに（丘の上の道路が地面の中に埋まらないように）
    const built = buildStreets(data, { toWorld: (e, n, y) => this.toWorld(e, n, (y ?? 0) + this.terrainY(e, n)), exclude, radius: NEIGHBOR_RADIUS_M + 30, skipGreenFill: this.terrainActive && hasRelief(this.terrain!.stats) });
    const resolve = (k: string) => this.viewer.registry.get(k);
    const ground = built.mb.build(resolve, { name: 'streets-ground', castShadow: true, receiveShadow: true });
    // 路面・緑地は影を落とさない（木の幹・縁石だけ）
    for (const m of ground.children) if (/^l\.(road|roadLine|far|block)$/.test((m as THREE.Mesh).userData.matKey as string)) (m as THREE.Mesh).castShadow = false;
    const leaves = built.leaves.build(resolve, { name: 'streets-leaves', castShadow: true, receiveShadow: false });
    for (const g of [ground, leaves]) g.traverse((o) => { o.userData.street = true; });
    this.streetsG.add(ground, leaves);
    this.streetCounts = built.counts;
    this.applyVisibility();
  }

  /** 体験リンク用: 街路のメッシュを色付きの三角形の集まりとして書き出す（葉は低い球に置き換え） */
  exportStreets(): ShareStreet[] {
    const out: ShareStreet[] = [];
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const colorOf: Record<string, string> = { 'l.road': '#4a4b4d', 'l.roadLine': '#e8e6e0', 'l.curb': '#b8b6b0', 'l.block': '#bdbab3', 'l.far': '#6f7d55', 'l.trunk': '#5a4636', 'l.leafSpray': '#5f8a3c' };
    this.streetsG.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const key = m.userData.matKey as string;
      const pos = m.geometry.getAttribute('position');
      if (!pos) return;
      const arr: number[] = new Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        arr[i * 3] = r2(pos.getX(i));
        arr[i * 3 + 1] = r2(pos.getY(i));
        arr[i * 3 + 2] = r2(pos.getZ(i));
      }
      out.push({ key, color: colorOf[key] ?? '#999999', pos: arr, leaf: key === 'l.leafSpray' || undefined });
    });
    return out;
  }

  /**
   * 周辺建物（実体）のグループ。メッシュは userData.neighbor（解析の遮蔽物）と userData.neighborKey を持つ。
   * 表示だけ隠した建物は影だけのメッシュ（userData.shadowOnly。色も奥行きも書かず、影と解析にだけ入る）
   */
  get neighborGroup(): THREE.Group {
    return this.neighborsG;
  }
  /** 隠した建物の薄い表示のグループ。メッシュは userData.ghost と userData.neighborKey を持つ（neighbor は無い） */
  get ghostGroup(): THREE.Group {
    return this.ghostsG;
  }
  /** 隠したキーの集合（どちらの隠し方でも。今の一覧に無い建物の記録も含む） */
  get hiddenKeys(): Set<string> {
    return this.edits.hidden;
  }

  /** キーの隠し方・理由（隠していなければ null。古い記録は 計算から除外・その他） */
  hideRecord(key: string): HideRecord | null {
    return hideRecordOf(this.edits, key);
  }

  /** 建物の隠し方（隠していなければ null） */
  hideModeOf(b: NeighborBuilding): HideMode | null {
    return b.hidden ? (this.hideRecord(this.keyOf(b))?.mode ?? LEGACY_HIDE_RECORD.mode) : null;
  }

  /** 建物のキー（neighborKey。国土地理院・OSM は取得した地点から地点によらない座標で測る） */
  keyOf(b: NeighborBuilding): string {
    let k = this.keyCache.get(b);
    if (k == null) {
      k = neighborKey(b, b.source === 'manual' ? null : (this.neighborsOrigin ?? siteLatLon(this.state.site)));
      this.keyCache.set(b, k);
    }
    return k;
  }

  /** 照合用の外形（地点によらない座標）。手動の隣家は建物に付いて動くので null（キー = 番号だけで照合） */
  private footprintOf(b: NeighborBuilding): EN[] | null {
    if (b.source === 'manual') return null;
    const o = this.neighborsOrigin ?? siteLatLon(this.state.site);
    return b.ring.map((p) => absoluteEN(p, o));
  }

  /** キーの建物（今の一覧の中。重複があれば最初の 1 棟） */
  findByKey(key: string): NeighborBuilding | undefined {
    return this.state.neighbors.find((b) => this.keyOf(b) === key);
  }

  /** 影・解析に使う高さ（直した高さがあればそれ） */
  heightOf(b: NeighborBuilding): number {
    const key = this.keyOf(b);
    const roof = this.edits.roofs.get(key);
    if (roof && !b.planned) return specTop(roof);
    const h = this.edits.heights.get(key);
    if (h != null) return h;
    const est = this.estimatedRoofOf(b);
    return est ? specTop(est) : b.height;
  }

  /** 箱形の建物（国土地理院・OSM）の推定の屋根（「推定の屋根」が ON のときだけ。利用者が屋根・高さを直した建物は無し） */
  estimatedRoofOf(b: NeighborBuilding): RoofSpec | null {
    if (!this.roofEstimate || !b.roofSpec || b.planned || b.plateau) return null;
    const key = this.keyOf(b);
    if (this.edits.roofs.has(key)) return null;
    // 高さを手で直した建物も、推定の屋根の形はそのまま高さに合わせて伸縮する（以前は屋根が消えて平らな箱になっていた）
    const h = this.edits.heights.get(key);
    if (h != null) return b.roofSpec.ridge > 0.1 ? scaleRoofSpec(b.roofSpec, h) : null;
    return b.roofSpec;
  }

  /** 利用者の編集（直した高さ・屋根・確定）を重ねた建物（開示・出典の数え方用。元のオブジェクトは変えない） */
  effective(b: NeighborBuilding): NeighborBuilding & { confirmed?: boolean } {
    const key = this.keyOf(b);
    const roof = this.edits.roofs.get(key);
    const out: NeighborBuilding & { confirmed?: boolean } = { ...b };
    if (this.edits.heights.has(key) || (roof && !b.planned)) out.heightKind = roof?.lidar && !roof.user ? 'measured' : 'manual';
    if (roof && b.plateau && b.mesh) out.plateau = { ...b.plateau, roofEstimate: roof };
    if (this.edits.confirmed.has(key)) out.confirmed = true;
    return out;
  }

  /** 利用者が直した屋根・点群で実測した屋根 */
  roofOf(b: NeighborBuilding): RoofSpec | null {
    return b.planned ? null : (this.edits.roofs.get(this.keyOf(b)) ?? null);
  }

  /** 屋根を利用者の仕様にする（null で自動の推定に戻す）。直した高さの記録は外す。取り直しの後も同じ建物に当て直す */
  setRoof(key: string, spec: RoofSpec | null): boolean {
    const b = this.findByKey(key);
    if (!b || b.planned || b.ring.length < 3) return false;
    if (spec) {
      this.edits.roofs.set(key, normalizeSpec({ ...spec, user: true, lidar: undefined }));
      this.edits.heights.delete(key);
      const fp = this.footprintOf(b);
      if (fp) this.edits.footprints.set(key, fp);
    } else {
      this.edits.roofs.delete(key);
      if (!this.edits.hidden.has(key) && !this.edits.heights.has(key) && !this.edits.confirmed.has(key)) this.edits.footprints.delete(key);
    }
    this.buildNeighbors();
    return true;
  }

  /** 高さを現地で測って確定した印（影・解析は変わらないので作り直さない） */
  setConfirmed(key: string, on: boolean): boolean {
    const b = this.findByKey(key);
    if (!b) return false;
    if (on) {
      this.edits.confirmed.add(key);
      const fp = this.footprintOf(b);
      if (fp) this.edits.footprints.set(key, fp);
    } else {
      this.edits.confirmed.delete(key);
      if (!this.edits.hidden.has(key) && !this.edits.heights.has(key) && !this.edits.roofs.has(key)) this.edits.footprints.delete(key);
    }
    return true;
  }

  isConfirmed(b: NeighborBuilding): boolean {
    return this.edits.confirmed.has(this.keyOf(b));
  }

  /** 敷地（無ければ建物）の輪郭（東・北。ring と同じ座標）。要確認の建物の影の判定に使う */
  targetRing(): EN[] | null {
    const st = this.viewer.state;
    if (!st) return null;
    const r = st.site ?? null;
    const bb = st.meta.bbox;
    const [x0, x1, z0, z1] = r ? [r.min.x, r.max.x, r.min.y, r.max.y] : [bb.min.x, bb.max.x, bb.min.z, bb.max.z];
    return ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const).map(([x, z]) => this.fromWorld(new THREE.Vector3(x, 0, z)));
  }

  /** 要確認の建物: 冬至の 8〜16 時に敷地へ影を落とす建物（影の長い順）。確定済みは後ろ */
  /** 下絵の動画の説明文用: 画面に出ている隣の建物の数と、航空写真が地面にあるか */
  baseVideoInfo(): { neighbors: number; aerial: boolean; streets: boolean } {
    const neighbors = this.state.neighbors.filter((b) => this.isActive(b) && !b.planned && !b.hidden).length;
    return { neighbors, aerial: this.aerial.visible && this.aerial.children.length > 0, streets: this.state.showStreets && !!this.streetCounts && this.streetCounts.roads + this.streetCounts.trees > 0 };
  }

  /** 影を落とすかを調べる建物（画面に出ているもの） */
  private casterCandidates() {
    // 高台の建物は足元の高さの分だけ高い建物として影の時間を数える（丘の上の学校など）
    return this.state.neighbors
      .filter((b) => this.isActive(b) && !b.planned && (!b.hidden || this.hideModeOf(b) === 'view'))
      .map((b) => ({ ring: b.ring, height: this.heightOf(b) + Math.max(0, this.groundLevelOf(b)), source: b.source as string, heightKind: b.heightKind, plateau: b.plateau, mesh: b.mesh, confirmed: this.isConfirmed(b), b }));
  }

  /** この太陽の向きで敷地へ影を落としている建物の数と、うち高さが推定の数 */
  castersAt(azimuth: number, elevation: number): { casters: number; estimated: number } {
    // 手で直した高さは「推定」ではない
    const list = this.casterCandidates().map((c) => (this.edits.heights.has(this.keyOf(c.b)) ? { ...c, heightKind: 'manual' as const } : c));
    return estimatedCastersAt(list, this.targetRing(), azimuth, elevation);
  }

  keyNeighbors(): { b: NeighborBuilding; hours: number }[] {
    const target = this.targetRing();
    const { lat, lon } = siteLatLon(this.state.site);
    const cands = this.casterCandidates();
    const ranked = rankShadowCasters(cands, target, lat, lon, new Date().getFullYear());
    return ranked.map((r) => ({ b: r.n.b, hours: r.hours })).sort((x, y) => Number(this.isConfirmed(x.b)) - Number(this.isConfirmed(y.b)) || y.hours - x.hours);
  }

  /**
   * 実写 3D（Google・PLATEAU 写真付き）で消す建物: 隠した自動取得の建物（敷地内の既存建物として自動で隠したものを含む）の足元の輪郭と、
   * 足元の地面の高さ（地形を表示していなくても、取得してあれば地形の高さ。実写の地面は地形に沿っているので）
   */
  /** 実写 3D で囲んで消した範囲（東・北 m。周辺建物のデータに無い建物を消す）。この画面を開いている間だけ覚える */
  earthDrawn: { e: number; n: number }[][] = [];

  earthEraseList(): { ring: { e: number; n: number }[]; y: number }[] {
    const t = this.terrain;
    const ground = (ring: { e: number; n: number }[]) => {
      if (!t) return 0;
      let lo = Infinity;
      for (const p of ring) {
        const h = sampleHeight(t.flat, p.e, p.n);
        if (h === h && h < lo) lo = h;
      }
      return Number.isFinite(lo) ? lo - t.stats.groundElev : 0;
    };
    return [
      ...this.hiddenList()
        .filter((b) => b.source !== 'manual' && !b.planned && b.ring.length >= 3)
        .map((b) => ({ ring: b.ring, y: ground(b.ring) })),
      ...this.earthDrawn.filter((r) => r.length >= 3).map((r) => ({ ring: r, y: ground(r) })),
    ];
  }

  /** 実写 3D で消した所にかぶせる航空写真（読み込んであれば。東・北 m の範囲とテクスチャ） */
  earthCover(): { tex: THREE.Texture; west: number; east: number; south: number; north: number } | null {
    const ai = this.aerialInfo;
    return ai && this.state.aerialLoaded ? { tex: ai.tex, west: ai.west, east: ai.east, south: ai.south, north: ai.north } : null;
  }

  /** 隠した建物（今の一覧の中）。mode を渡すとその隠し方の建物だけ */
  hiddenList(mode?: HideMode): NeighborBuilding[] {
    return this.state.neighbors.filter((b) => b.hidden && this.isActive(b) && (!mode || this.hideModeOf(b) === mode));
  }

  /** 3D・影・解析に入れてよいか（想定の家は plannedEnabled のときだけ。それ以外はいつも true） */
  isActive(b: NeighborBuilding): boolean {
    return !b.planned || this.plannedOn;
  }

  // ---------------------------------------------------------------- 想定の家（未建築の隣家）

  /** 想定の家を 3D・影・解析に含めるか（既定 true） */
  get plannedEnabled(): boolean {
    return this.plannedOn;
  }

  /**
   * 想定の家を含めるか切り替える。false の間は計算から除外した建物と同じく何も作らない（実体・影だけのメッシュ・薄い表示のどれも。
   * 隠す記録には触らない。hiddenList・選択・クリックの対象からも外れる）。変わったら作り直して true
   */
  setPlannedEnabled(on: boolean): boolean {
    if (this.plannedOn === on) return false;
    this.plannedOn = on;
    this.buildNeighbors();
    return true;
  }

  /** キーか id で想定の家を探す */
  private findPlanned(ref: string): PlannedBuilding | undefined {
    return this.state.neighbors.find((b): b is PlannedBuilding => !!b.planned && (b.id === ref || this.keyOf(b) === ref));
  }

  /** 今の形（ring・直した高さ heightOf に合わせた中心・高さ） */
  private currentPlanned(b: PlannedBuilding): PlannedHouse {
    return syncPlannedHouse(b.planned, b.ring, this.heightOf(b));
  }

  /** 想定の家の一覧（含めない設定でも全部。planned は ring・直した高さに合わせ直してから返す） */
  plannedList(): PlannedBuilding[] {
    const out: PlannedBuilding[] = [];
    for (const b of this.state.neighbors) {
      if (!b.planned) continue;
      const pb = b as PlannedBuilding;
      const cur = this.currentPlanned(pb);
      if (cur !== pb.planned) pb.planned = cur;
      out.push(pb);
    }
    return out;
  }

  /** 想定の家 → 周辺建物の値（ring = 足元、height = 最高高さ、label = 名前か「想定の家」） */
  private applyPlanned(b: NeighborBuilding, p: PlannedHouse) {
    b.planned = p;
    b.ring = plannedFootprint(p);
    b.height = p.ridgeHeight;
    b.label = p.label ?? PLANNED_DEFAULT_LABEL;
    b.source = 'manual';
    // キーは id から作るので変わらないが、念のためキャッシュを捨てる
    this.keyCache.delete(b);
  }

  /**
   * 想定の家を足す（値は clampHouse で整える。id は 'planned-<連番>'）。戻り値: 建物のキー（'manual:planned-<連番>'。
   * setHidden・setHighlight・updatePlanned・removePlanned に使う）
   */
  addPlanned(h: Partial<PlannedHouse>): string {
    const taken = new Set(this.state.neighbors.map((b) => b.id));
    let id = `planned-${++this.seq}`;
    while (taken.has(id)) id = `planned-${++this.seq}`;
    const b: NeighborBuilding = { ring: [], height: 0, source: 'manual', id };
    this.applyPlanned(b, clampHouse({ ...h, id }));
    this.state.neighbors.push(b);
    this.buildNeighbors();
    return this.keyOf(b);
  }

  /**
   * 想定の家を変える（ref = キーか id。patch に無い値は今のまま）。高さを変えたら「高さを直す」の記録（edits.heights）は外す。
   * 変わったら作り直して true
   */
  updatePlanned(ref: string, patch: Partial<Omit<PlannedHouse, 'id'>>): boolean {
    const b = this.findPlanned(ref);
    if (!b) return false;
    const key = this.keyOf(b);
    const cur = this.currentPlanned(b);
    const next = clampHouse({ ...cur, ...patch, id: cur.id });
    if (JSON.stringify(next) === JSON.stringify(b.planned) && !this.edits.heights.has(key)) return false;
    this.applyPlanned(b, next);
    this.edits.heights.delete(key);
    if (!this.edits.hidden.has(key)) this.edits.footprints.delete(key);
    this.buildNeighbors();
    return true;
  }

  /** 想定の家を消す（ref = キーか id。隠す・高さの記録も消す）。消したら作り直して true */
  removePlanned(ref: string): boolean {
    const b = this.findPlanned(ref);
    if (!b) return false;
    const key = this.keyOf(b);
    this.state.neighbors = this.state.neighbors.filter((x) => x !== b);
    this.forgetKey(key);
    this.buildNeighbors();
    return true;
  }

  /** 想定の家をすべて消す。戻り値: 消した棟数 */
  clearPlanned(): number {
    const gone = this.state.neighbors.filter((b) => b.planned);
    if (!gone.length) return 0;
    for (const b of gone) this.forgetKey(this.keyOf(b));
    this.state.neighbors = this.state.neighbors.filter((b) => !b.planned);
    this.buildNeighbors();
    return gone.length;
  }

  /** 想定の家の控え（取り消し用。隠している記録も含む） */
  plannedSnapshot(): PlannedSnapshot[] {
    return this.plannedList().map((b) => ({ house: structuredClone(b.planned), hide: b.hidden ? structuredClone(this.hideRecord(this.keyOf(b)) ?? LEGACY_HIDE_RECORD) : null }));
  }

  /** 控えのとおりに戻す（番号 = キーも同じ。ほかの建物には触らない） */
  restorePlanned(list: readonly PlannedSnapshot[]): void {
    for (const b of this.state.neighbors) if (b.planned) this.forgetKey(this.keyOf(b), false);
    const back = list.map(({ house, hide }) => {
      const b: NeighborBuilding = { ring: [], height: 0, source: 'manual', id: house.id };
      this.applyPlanned(b, structuredClone(house));
      if (hide) {
        const k = this.keyOf(b);
        b.hidden = true;
        this.edits.hidden.add(k);
        this.edits.hideInfo.set(k, structuredClone(hide));
      }
      return b;
    });
    this.state.neighbors = [...this.state.neighbors.filter((b) => !b.planned), ...back];
    const keys = new Set(back.map((b) => this.keyOf(b)));
    for (const k of [...this.highlightKeys]) if (k.startsWith('manual:planned-') && !keys.has(k)) this.highlightKeys.delete(k);
    this.buildNeighbors();
  }

  /**
   * 建物を実際の敷地で東へ de・北へ dn 動かした（site は動かした後の建設地）。読み込んである周辺（写真・地形・隣家・道路・想定の家）を
   * 通信なしでその分ずらす。建物は図面のまま動かないので、周辺の座標（建物の中心からの東・北）が −de, −dn になる
   */
  moveBuilding(de: number, dn: number, site: SiteLocation): void {
    // 建物のキーは取得した地点から測るので、ずらす前に決めておく（直した高さ・隠した記録が外れない）
    for (const b of this.state.neighbors) this.keyOf(b);
    // 進行中の取得は前の位置のもの: 結果を捨てる
    this.loadSeq++;
    this.terrainSeq++;
    this.streetsSeq++;
    this.state.site = site;
    const mv = (p: EN): EN => ({ e: p.e - de, n: p.n - dn });
    for (const b of this.state.neighbors) {
      if (b.planned) {
        const p = this.currentPlanned(b as PlannedBuilding);
        b.planned = { ...p, ce: p.ce - de, cn: p.cn - dn };
      }
      b.ring = b.ring.map(mv);
      if (b.holes) b.holes = b.holes.map((r) => r.map(mv));
    }
    const at = siteLatLon(site);
    if (this.neighborsOrigin) this.neighborsOrigin = at;
    const box = <T extends { west: number; east: number; south: number; north: number }>(g: T): T => ({ ...g, west: g.west - de, east: g.east - de, south: g.south - dn, north: g.north - dn });
    if (this.aerialInfo) {
      this.aerialInfo = box(this.aerialInfo);
      this.placeAerial();
    }
    if (this.terrain) {
      this.terrain = { ...this.terrain, grid: box(this.terrain.grid), origin: at };
      this.reflattenTerrain();
    }
    if (this.streetsData) {
      const d = this.streetsData;
      this.streetsData = { roads: d.roads.map((r) => ({ ...r, pts: r.pts.map(mv) })), greens: d.greens.map((g) => ({ ...g, ring: g.ring.map(mv) })), trees: d.trees.map((t) => ({ ...t, ...mv(t) })) };
    }
    this.buildNeighbors();
    this.rebuildStreets();
  }

  /** キーの記録（隠す・高さ・外形・選択）を消す */
  private forgetKey(key: string, unselect = true) {
    this.edits.hidden.delete(key);
    this.edits.hideInfo.delete(key);
    this.edits.heights.delete(key);
    this.edits.roofs.delete(key);
    this.edits.confirmed.delete(key);
    this.edits.footprints.delete(key);
    this.edits.keepVisible.delete(key);
    if (!unselect) return;
    this.highlightKeys.delete(key);
    if (this.previewKey === key) this.previewKey = null;
  }

  /**
   * 建物を隠す／戻す。戻り値: 状態が変わった建物の数（隠し方を変えた建物も数える）。
   * 隠すときは隠し方・理由（rec。省略時は 計算から除外・その他）を一緒に記録する。
   * 隠す記録は外形と一緒に残し、取り直し（loadNeighbors）の後も同じ建物に当て直す
   */
  setHidden(keys: Iterable<string>, hidden: boolean, rec: Partial<HideRecord> = {}): number {
    const ks = new Set(keys);
    const info = normalizeHideRecord(rec);
    let n = 0;
    for (const b of this.state.neighbors) {
      const k = this.keyOf(b);
      if (!ks.has(k)) continue;
      if (hidden) {
        if (!b.hidden || this.hideRecord(k)?.mode !== info.mode) n++;
        b.hidden = true;
        this.edits.hidden.add(k);
        this.edits.hideInfo.set(k, { ...info });
        this.edits.keepVisible.delete(k);
        const fp = this.footprintOf(b);
        if (fp) this.edits.footprints.set(k, fp);
      } else {
        if (b.hidden) n++;
        b.hidden = false;
      }
    }
    if (!hidden)
      for (const k of ks) {
        // 戻した建物は、取り直しても自動で隠し直さない（新築の家に重なる隣家を戻したとき）
        if (this.edits.hidden.has(k)) this.edits.keepVisible.add(k);
        this.edits.hidden.delete(k);
        this.edits.hideInfo.delete(k);
        if (!this.edits.heights.has(k)) this.edits.footprints.delete(k);
      }
    this.buildNeighbors();
    return n;
  }

  /** 隠した建物の隠し方を変える（理由はそのまま）。戻り値: 変えた建物の数 */
  setHideMode(keys: Iterable<string>, mode: HideMode): number {
    let n = 0;
    for (const k of new Set(keys)) {
      const r = this.hideRecord(k);
      if (!r || r.mode === mode) continue;
      this.edits.hideInfo.set(k, { ...r, mode });
      n += this.state.neighbors.filter((b) => b.hidden && this.keyOf(b) === k).length;
    }
    if (n) this.buildNeighbors();
    return n;
  }

  /** 隠した建物をすべて戻す（今の一覧に無い建物の記録も消す）。戻り値: 戻した建物の数（今の一覧の中） */
  restoreAll(): number {
    const n = this.hiddenList().length;
    for (const k of this.edits.hidden) {
      if (!this.edits.heights.has(k)) this.edits.footprints.delete(k);
      this.edits.keepVisible.add(k);
    }
    this.edits.hidden.clear();
    this.edits.hideInfo.clear();
    for (const b of this.state.neighbors) b.hidden = false;
    this.buildNeighbors();
    return n;
  }

  /** 建物の高さを直す（null で元のデータの高さに戻す）。取り直しの後も同じ建物に当て直す */
  /** 現況写真から取った外壁・屋根の色を付ける（null で外す）。外形を覚えておき、取り直しても同じ建物に当て直す */
  setColors(key: string, colors: { wall?: string; roof?: string } | null) {
    const b = this.findByKey(key);
    const m = (this.edits.colors ??= new Map());
    if (!colors || (!colors.wall && !colors.roof)) m.delete(key);
    else {
      m.set(key, { ...colors });
      const fp = b ? this.footprintOf(b) : null;
      if (fp) this.edits.footprints.set(key, fp);
    }
    this.buildNeighbors();
  }

  /** 現況写真から取った色（無ければ null） */
  colorsOf(key: string): { wall?: string; roof?: string } | null {
    return this.edits.colors?.get(key) ?? null;
  }

  setHeight(key: string, height: number | null) {
    const b = this.findByKey(key);
    if (height == null) {
      this.edits.heights.delete(key);
      if (!this.edits.hidden.has(key)) this.edits.footprints.delete(key);
    } else {
      this.edits.roofs.delete(key);
      this.edits.heights.set(key, height);
      const fp = b ? this.footprintOf(b) : null;
      if (fp) this.edits.footprints.set(key, fp);
    }
    this.buildNeighbors();
  }

  /** 隠した建物をすべて薄く表示するか（「建物を選んで隠す」の間だけ） */
  setGhosts(on: boolean) {
    this.ghostsOn = on;
    this.applyGhosts();
  }

  /** 隠した建物のうち key だけを薄く（選択色で）表示する（null で消す） */
  setPreview(key: string | null) {
    if (this.previewKey === key) return;
    this.previewKey = key;
    this.applyGhosts();
  }

  /** 選んだ建物をオレンジで表示する（実体・薄い表示の両方。作り直さずにマテリアルだけ替える） */
  setHighlight(keys: Iterable<string>) {
    this.highlightKeys = new Set(keys);
    this.applyGhosts();
  }

  /** 航空写真の出典（loadAerial で入る。体験リンクに添える） */
  private aerialAttribution = '';

  /** 体験リンクへ渡す屋根の色（航空写真から拾った色。決まった色のばらつきのときは渡さない） */
  private shareRoofColor(mesh: THREE.Mesh): string | undefined {
    if (mesh.userData.planned) return undefined;
    const base = mesh.userData.baseMaterial as THREE.Material[] | undefined;
    const m = base?.[0] as THREE.MeshStandardMaterial | undefined;
    return m?.userData.photoRoof ? `#${m.color.getHexString()}` : undefined;
  }

  /**
   * 体験リンクに持っていく周辺環境: 今見えている周辺建物（隠した建物は除く。想定の家は含む）の三角形と、航空写真。
   * 周辺建物も航空写真も無ければ null
   */
  exportShareContext(): ShareContext | null {
    const neighbors: ShareNeighbor[] = [];
    const r2 = (v: number) => Math.round(v * 100) / 100;
    for (const o of this.neighborsG.children) {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.shadowOnly || mesh.userData.ghost || mesh.userData.foundationSkirt || !mesh.visible) continue;
      const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
      const pos = geo.getAttribute('position');
      if (!pos || pos.count > 6000) continue; // 極端に細かい形は省く（データ量）
      const arr: number[] = new Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        arr[i * 3] = r2(pos.getX(i));
        arr[i * 3 + 1] = r2(pos.getY(i));
        arr[i * 3 + 2] = r2(pos.getZ(i));
      }
      neighbors.push({ pos: arr, groups: geo.groups.map((g) => ({ start: g.start, count: g.count === Infinity ? pos.count - g.start : g.count, materialIndex: g.materialIndex ?? 1 })), planned: !!mesh.userData.planned || undefined, manual: this.findByKey(mesh.userData.neighborKey as string)?.source === 'manual' || undefined, label: mesh.name || undefined , roof: this.shareRoofColor(mesh) });
    }
    let aerial: ShareContext['aerial'];
    const am = this.aerial.children[0] as THREE.Mesh | undefined;
    const ai = this.aerialInfo;
    // 地形を出しているときは、平らな 2 枚の三角形ではなく粗い地形の網（約 50×50）に写真を貼って持っていく（お客様の画面でも丘が見える）
    const tm = this.terrainG.children[0] as THREE.Mesh | undefined;
    const terrainGeo = tm && tm.visible && this.terrain ? this.shareTerrainGeometry(tm) : null;
    if (am && ai && this.state.showAerial) {
      const img = ai.tex.image as HTMLCanvasElement | HTMLImageElement | undefined;
      let dataUrl = '';
      try {
        if (img) {
          const c = document.createElement('canvas');
          const w = Math.min(1024, (img as HTMLCanvasElement).width || 1024);
          c.width = w;
          c.height = Math.round((w * ((img as HTMLCanvasElement).height || w)) / ((img as HTMLCanvasElement).width || w));
          c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
          dataUrl = c.toDataURL('image/jpeg', 0.82);
        }
      } catch {
        dataUrl = '';
      }
      if (dataUrl) {
        const src = terrainGeo ?? am.geometry;
        aerial = { pos: [...(src.getAttribute('position').array as Float32Array)].map(r2), uv: [...(src.getAttribute('uv').array as Float32Array)].map((v) => Math.round(v * 1e4) / 1e4), image: dataUrl, attribution: this.aerialAttribution || undefined };
      }
    }
    terrainGeo?.dispose();
    if (!neighbors.length && !aerial) return null;
    const streets = this.state.showStreets && this.streetsData ? this.exportStreets() : undefined;
    return { neighbors, aerial, ...(streets?.length ? { streets } : {}) };
  }

  /** 体験リンク用の粗い地形（非インデックスの三角形・ワールド座標・航空写真の UV）。表示中の地形メッシュと同じ向き・位置 */
  private shareTerrainGeometry(shown: THREE.Mesh): THREE.BufferGeometry | null {
    const t = this.terrain;
    const ai = this.aerialInfo;
    if (!t || !ai) return null;
    const coarse = buildTerrainMesh(t.flat, t.stats.groundElev, { maxVertices: 2500 });
    const pos = coarse.geometry.getAttribute('position');
    const uv = new Float32Array(pos.count * 2);
    const aw = ai.east - ai.west || 1;
    const ah = ai.north - ai.south || 1;
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = Math.min(1, Math.max(0, (pos.getX(i) - ai.west) / aw));
      uv[i * 2 + 1] = Math.min(1, Math.max(0, (-pos.getZ(i) - ai.south) / ah));
    }
    coarse.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const geo = coarse.geometry.toNonIndexed();
    geo.applyMatrix4(shown.matrix);
    coarse.geometry.dispose();
    (coarse.material as THREE.Material).dispose();
    return geo;
  }

  private materials() {
    if (!this.mats) {
      const ghost = new THREE.MeshStandardMaterial({ color: '#b9c0c8', roughness: 0.9, transparent: true, opacity: GHOST_OPACITY, depthWrite: false });
      // 表示だけ隠した建物（影・解析には残る）は青みの薄い表示で、計算から除外した建物（灰色）と見分ける
      const ghostView = new THREE.MeshStandardMaterial({ color: GHOST_VIEW_COLOR, roughness: 0.9, transparent: true, opacity: GHOST_OPACITY, depthWrite: false });
      const ghostSel = new THREE.MeshStandardMaterial({ color: NEIGHBOR_SELECT_COLOR, roughness: 0.9, transparent: true, opacity: 0.45, depthWrite: false });
      const sel = new THREE.MeshStandardMaterial({ color: NEIGHBOR_SELECT_COLOR, emissive: NEIGHBOR_SELECT_COLOR, emissiveIntensity: 0.25, roughness: 0.85 });
      // 影だけのメッシュ: 色も奥行きも書かない（画面には何も描かれない）。three.js は castShadow の可視メッシュを
      // マテリアルの colorWrite によらず影の地図に描くので、実時間の影は落ちる
      const shadowOnly = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      // 薄い面だけでは航空写真の上で見分けにくいので、輪郭の線を添える（線は影・解析に入らない）
      const edge = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8, toneMapped: false });
      const edgeSel = new THREE.LineBasicMaterial({ color: NEIGHBOR_SELECT_COLOR, toneMapped: false });
      this.mats = { ghost, ghostView, ghostSel, sel, shadowOnly, edge, edgeSel };
    }
    return this.mats;
  }

  /** 薄い表示の見え方・選択色を今の設定に合わせる */
  private applyGhosts() {
    const m = this.materials();
    for (const o of this.neighborsG.children) {
      const mesh = o as THREE.Mesh;
      const base = mesh.userData.baseMaterial as THREE.Material[] | undefined;
      if (!base) continue;
      mesh.material = this.highlightKeys.has(mesh.userData.neighborKey as string) ? [m.sel, m.sel] : base;
    }
    for (const o of this.ghostsG.children) {
      const mesh = o as THREE.Mesh;
      const k = mesh.userData.neighborKey as string;
      const pv = k === this.previewKey;
      const on = this.highlightKeys.has(k) || pv;
      mesh.visible = this.ghostsOn || pv;
      mesh.material = on ? m.ghostSel : mesh.userData.hideMode === 'view' ? m.ghostView : m.ghost;
      for (const c of mesh.children) if ((c as THREE.LineSegments).isLineSegments) (c as THREE.LineSegments).material = on ? m.edgeSel : m.edge;
    }
    this.ghostsG.visible = this.state.showNeighbors;
    this.viewer.invalidate();
  }

  /**
   * 範囲選択の対象: 見えている建物（隠した建物は薄く表示している間だけ）の中心（外形の重心・高さの半分）のワールド座標
   */
  selectableCentroids(): { key: string; hidden: boolean; world: THREE.Vector3 }[] {
    if (!this.state.showNeighbors) return [];
    const out: { key: string; hidden: boolean; world: THREE.Vector3 }[] = [];
    for (const b of this.state.neighbors) {
      if (!this.isActive(b)) continue;
      const key = this.keyOf(b);
      if (b.hidden && !this.ghostsOn) continue;
      const c = ringCentroid(b.ring);
      out.push({ key, hidden: !!b.hidden, world: this.toWorld(c.e, c.n, this.heightOf(b) / 2) });
    }
    return out;
  }

  /**
   * 画面の点（NDC）にある周辺建物。手前の建物（PDF の建物・屋根・3DS など blockers）に当たればそれを優先して null。
   * 隠した建物は薄く表示している間だけ拾う。メッシュに当たらなければ、地面（y = 0）の点を含む外形で拾う
   */
  pickNeighbor(ndc: THREE.Vector2, blockers: THREE.Object3D[] = []): { key: string; hidden: boolean } | null {
    // 実写 3D を出している間は周辺建物の箱を隠しているので、実写の面に当たった点を含む建物の外形で拾う（写真の建物をクリックして隠せるように）
    const earth = this.viewer.userData.googleEarth as { active?: boolean; group?: THREE.Object3D } | undefined;
    const earthOn = !this.state.showNeighbors && !!earth?.active && !!earth.group;
    if (!this.state.showNeighbors && !earthOn) return null;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.viewer.camera);
    const shown = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    if (earthOn) {
      const eh = rc.intersectObject(earth!.group!, true)[0];
      const bh = blockers.length ? rc.intersectObjects(blockers, true).find((x) => (x.object as THREE.Mesh).isMesh && shown(x.object)) : undefined;
      if (bh && (!eh || bh.distance < eh.distance)) return null;
      const p = eh?.point ?? rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      if (!p) return null;
      // 隠した建物も拾う（実写からは消えているので、消えた所をクリックして戻せるように）
      const items = this.state.neighbors.filter((b) => this.isActive(b) && !b.planned).map((b) => ({ key: this.keyOf(b), ring: b.ring, hidden: !!b.hidden }));
      const key = pickRingAt(items, this.fromWorld(p));
      return key ? { key, hidden: !!items.find((x) => x.key === key)?.hidden } : null;
    }
    const hits = rc.intersectObjects([this.neighborsG, this.ghostsG, ...blockers], true);
    // 影だけのメッシュ（表示だけ隠した建物）は画面に見えないので拾わない（薄い表示のほうで拾う）
    const hit = hits.find((x) => (x.object as THREE.Mesh).isMesh && !x.object.userData.shadowOnly && shown(x.object));
    if (hit) {
      const key = hit.object.userData.neighborKey as string | undefined;
      return key ? { key, hidden: !!hit.object.userData.ghost } : null;
    }
    const g = rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!g) return null;
    const items = this.state.neighbors.filter((b) => this.isActive(b) && (!b.hidden || this.ghostsOn || this.keyOf(b) === this.previewKey)).map((b) => ({ key: this.keyOf(b), ring: b.ring }));
    const key = pickRingAt(items, this.fromWorld(g));
    return key ? { key, hidden: !!this.findByKey(key)?.hidden } : null;
  }

  /** 東・北 (m) → ワールド */
  toWorld(e: number, n: number, y = 0): THREE.Vector3 {
    const st = this.viewer.state!;
    const c = st.meta.bbox.getCenter(new THREE.Vector3());
    const a = (st.model.northAngleDeg * Math.PI) / 180;
    const north = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a));
    const east = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    return new THREE.Vector3(c.x, y, c.z).addScaledVector(east, e).addScaledVector(north, n);
  }

  /** ワールド座標 → 建物中心からの東・北 (m) */
  fromWorld(p: THREE.Vector3): { e: number; n: number } {
    const st = this.viewer.state!;
    const c = st.meta.bbox.getCenter(new THREE.Vector3());
    const a = (st.model.northAngleDeg * Math.PI) / 180;
    const dx = p.x - c.x;
    const dz = p.z - c.z;
    return { e: dx * Math.cos(a) + dz * Math.sin(a), n: dx * Math.sin(a) - dz * Math.cos(a) };
  }

  /**
   * 周辺建物の足元の高さ (m): 敷地の高低差の設定（model.siteLevels）の、その建物がある辺（建物の中心から見た向き）の
   * 路面（道路側）または隣地の地盤。設定が無ければ 0
   */
  groundLevelOf(b: Pick<NeighborBuilding, 'ring'>): number {
    const st = this.viewer.state;
    if (!st || b.ring.length < 3) return 0;
    const lv = st.model.siteLevels;
    const c = ringCentroid(b.ring);
    let fromLevels: number | null = null;
    const ga = st.site?.groundAt;
    if (ga) {
      // 傾斜地: 建物の足跡でいちばん低い地面（坂の上の家は高く、下の家は低い）
      let lo = Infinity;
      for (const p of [...b.ring, c]) {
        const w = this.toWorld(p.e, p.n);
        lo = Math.min(lo, ga(w.x, w.z));
      }
      if (Number.isFinite(lo)) fromLevels = Math.round(lo * 100) / 100;
    } else if (hasLevels(lv)) {
      const w = this.toWorld(c.e, c.n);
      const bc = st.meta.bbox.getCenter(new THREE.Vector3());
      const side = sideOfOutward(w.x - bc.x, w.z - bc.z);
      const road = roadSideOf(st.model) ?? (st.meta.entrance ? sideOfOutward(st.meta.entrance.outward.x, st.meta.entrance.outward.z) : null);
      fromLevels = levelAtSide(lv, side, side === road);
    }
    const t = this.terrainActive ? this.terrain! : null;
    if (!t) return fromLevels ?? 0;
    // 地形を出しているときは、見えている地面（標高。敷地のまわりは敷地の地形に合わせてならしたもの）の足元の最低点に置く。
    // 以前は敷地のすぐまわり（30 m）だけ高低差の設定を優先していたため、見えている地面と足元がずれて、建物が浮いたり埋まったりしていた
    // （地面の高さの設定は、ならしの側で地形に入っている）
    if (fromLevels != null && !ga && distanceOutsideConvex(c, t.flatRing) < 3) return fromLevels;
    const h = minHeightInRing(t.flat, b.ring);
    return Number.isFinite(h) ? Math.round((h - t.stats.groundElev) * 100) / 100 : (fromLevels ?? 0);
  }

  /** 画面上の点が航空写真のどこか（航空写真が無ければ null） */
  pickAerial(ndc: THREE.Vector2): THREE.Vector3 | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.viewer.camera);
    // 地形を出しているときは写真を地形の面に貼っているので、地形の面で拾う（平らな写真は隠れている）
    const targets = this.terrainG.visible && this.terrainG.children.some((o) => o.visible) ? [...this.aerial.children, ...this.terrainG.children] : this.aerial.children;
    const hit = rc.intersectObjects(targets, true).find((x) => x.object.visible);
    return hit ? hit.point : null;
  }

  get center() {
    return this.viewer.state!.meta.bbox.getCenter(new THREE.Vector3()).setY(0);
  }

  /** 読み込んだ航空写真を、今の向き・位置で地面に置く（取り直さない） */
  placeAerial() {
    const ai = this.aerialInfo;
    if (!ai) return;
    clearGroup(this.aerial);
    const geo = new THREE.BufferGeometry();
    const nw = this.toWorld(ai.west, ai.north, -0.03);
    const ne = this.toWorld(ai.east, ai.north, -0.03);
    const se = this.toWorld(ai.east, ai.south, -0.03);
    const sw = this.toWorld(ai.west, ai.south, -0.03);
    geo.setAttribute('position', new THREE.Float32BufferAttribute([...sw.toArray(), ...se.toArray(), ...ne.toArray(), ...sw.toArray(), ...ne.toArray(), ...nw.toArray()], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
    geo.computeVertexNormals();
    // 法線を上向きに
    const n = geo.getAttribute('normal');
    for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
    // 写真は撮影時の光を含むので、こちらの太陽で照らすと白く飛ぶ。少し暗い倍率で受ける（外観の光の配分に合わせた値）
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: ai.tex, color: new THREE.Color().setScalar(0.74), roughness: 0.95, side: THREE.DoubleSide }));
    mesh.receiveShadow = true;
    mesh.name = 'aerial';
    this.aerial.add(mesh);
  }

  async loadAerial(kind: 'photo' | 'map' = 'photo'): Promise<string> {
    const { lat, lon } = siteLatLon(this.state.site);
    // 地形を出すときは地形の端（±TERRAIN_RADIUS_M）まで写真を貼るので広く取る
    const radius = this.state.showTerrain ? TERRAIN_AERIAL_RADIUS_M : 220;
    const img = await fetchAerial(lat, lon, radius, kind === 'photo' ? 18 : 17, kind);
    // 待っている間に建物を動かした: 古い位置の写真は使わず、今の位置で取り直す
    const now = siteLatLon(this.state.site);
    if (Math.abs(now.lat - lat) > 1e-9 || Math.abs(now.lon - lon) > 1e-9) return this.loadAerial(kind);
    const tex = new THREE.CanvasTexture(img.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    this.state.aerialLoaded = true;
    this.aerialInfo = { west: img.west, east: img.east, south: img.south, north: img.north, tex };
    this.placeAerial();
    this.aerialAttribution = img.attribution ?? '';
    // 地形の面にも貼り直す
    if (this.terrain) this.rebuildTerrain();
    this.buildNeighbors();
    this.applyVisibility();
    return this.aerialAttribution;
  }

  /**
   * 周辺建物を取り直す（半径 NEIGHBOR_RADIUS_M）。
   *  - 'plateau'（既定）: PLATEAU（国土交通省 3D都市モデル）の実測の高さ・形状。国土地理院は並列に取り、PLATEAU に無い建物
   *    （新しい建物・LOD0 のみ）だけを補う（fillGapsWith。失敗しても無視）。未整備（none）・通信エラー（error）なら従来の 国土地理院 → OSM に落ち、notes に理由を書く
   *  - 'gsi' / 'osm': 従来どおり（取れなければもう一方）
   * 敷地・計画建物に重なる建物は除外し、PLATEAU は id `plateau:${gml_id}`、国土地理院・OSM は連番の id。手動の隣家・想定の家は残し、
   * 隠した建物・直した高さは同じ建物（キー、無ければ外形）に当て直す。中止（opts.signal）は signal.reason を投げる。
   * 同時に 2 本走ったとき（微調整の連打など）は後に始めた方だけが一覧を書き、古い方は AbortError（supersededError）で抜ける。
   * 国土地理院の補完・退路の待ちは opts.fillTimeoutMs（既定 NEIGHBOR_FILL_TIMEOUT_MS）で打ち切る（補完は任意なので期限切れは []）
   */
  async loadNeighbors(
    source: NeighborSourceChoice = 'plateau',
    opts: { signal?: AbortSignal; onProgress?: (msg: string, ratio: number) => void; fillTimeoutMs?: number } = {},
  ): Promise<LoadNeighborsResult> {
    const seq = ++this.loadSeq;
    /** 後から始まった取得があれば、この取得の結果は捨てる */
    const throwIfSuperseded = () => {
      if (seq !== this.loadSeq) throw supersededError();
    };
    const throwIfAborted = () => {
      if (opts.signal?.aborted) throw (opts.signal.reason as Error | undefined) ?? new Error('中止しました');
    };
    const limitMs = opts.fillTimeoutMs ?? NEIGHBOR_FILL_TIMEOUT_MS;
    this.lastSource = source;
    const { lat, lon } = siteLatLon(this.state.site);
    // 高台のある地形では遠くまで取り、通常の半径の外は高台の建物（敷地から見上げる角度が大きい）だけ残す
    const R = this.neighborRadius();
    const notes: string[] = [];
    const used: NeighborSourceChoice[] = [];
    let list: NeighborBuilding[] = [];
    let plateau: LoadNeighborsResult['plateau'];
    /** PLATEAU で取れた結果（注記は敷地に重なる建物を除いた後の棟数で書くので、ここに控えて最後に足す） */
    let coveredResult: Extract<PlateauFetchResult, { status: 'covered' }> | null = null;
    // 国土地理院は PLATEAU と並列に始める（補完と、未整備・通信エラーのときの退路）。失敗は後で（使うときに）扱う。中止は下層の fetch まで通す
    let gsiPending: Promise<NeighborBuilding[]> | null = null;
    if (source === 'plateau') {
      gsiPending = fetchGsiBuildings(lat, lon, R, { signal: opts.signal });
      gsiPending.catch(() => undefined);
      opts.onProgress?.('周辺建物（PLATEAU）: 市区町村を調べています', 0);
      let r: PlateauFetchResult;
      try {
        r = await fetchPlateauBuildings(lat, lon, R, { signal: opts.signal, roofEstimate: this.roofEstimate, onProgress: (p) => opts.onProgress?.(plateauProgressText(p), p.ratio) });
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        // 取得側は中止以外を status に畳む約束だが、万一の例外も通信エラー扱いにして国土地理院に落ちる
        r = { status: 'error', stage: 'tiles', message: (e as Error).message };
      }
      throwIfSuperseded();
      // shapes は敷地に重なる建物を除いた後（fresh）で数えるので、ここでは空にしておき最後に入れる
      plateau = { datasets: r.status === 'covered' ? r.datasets : [], lodCounts: r.status === 'covered' ? r.lodCounts : {}, status: r.status, shapes: countPlateauShapes([]) };
      if (r.status === 'covered' && r.buildings.length) {
        const fromPlateau = r.buildings.map((b) => plateauToNeighborBuilding(b, { lat, lon }));
        let gsi: NeighborBuilding[] = [];
        try {
          // 補完は任意: 国土地理院が応答しなくても上限で打ち切って PLATEAU だけで続ける。中止はここでも効く
          gsi = await waitWithLimit(gsiPending, limitMs, opts.signal, () => []);
        } catch (e) {
          if (opts.signal?.aborted) throw e;
          // 補完は任意（国土地理院が落ちていても PLATEAU だけで続ける）
        }
        gsiPending = null;
        list = [...fromPlateau, ...fillGapsWith(fromPlateau, gsi)];
        used.push('plateau');
        coveredResult = r;
      } else {
        notes.push(r.status === 'none' ? NOTE_PLATEAU_MISSING : NOTE_PLATEAU_ERROR);
        if (r.status === 'error') console.warn(`PLATEAU の取得に失敗（${r.stage}）: ${r.message}`);
      }
    }
    if (!list.length) {
      throwIfAborted();
      // 国土地理院で取れなければ OpenStreetMap で取り直す（逆も同様）。PLATEAU と並列に始めた国土地理院の結果があればそれを使う
      const fetchFrom = (src: 'gsi' | 'osm') => (src === 'gsi' ? (gsiPending ?? fetchGsiBuildings(lat, lon, R, { signal: opts.signal })) : fetchOsmBuildings(lat, lon, R, { signal: opts.signal }));
      let err: Error | null = null;
      for (const src of source === 'osm' ? (['osm', 'gsi'] as const) : (['gsi', 'osm'] as const)) {
        const name = src === 'gsi' ? '国土地理院' : 'OpenStreetMap';
        opts.onProgress?.(`周辺建物（${name}）を取得しています…`, src === 'gsi' ? 0.5 : 0.75);
        try {
          // 退路も同じ上限で待つ（応答が無ければ失敗と同じに扱い、次の取得元へ）
          const got = await waitWithLimit(fetchFrom(src), limitMs, opts.signal, () => {
            throw new Error(`${name}の応答がありません（時間切れ）`);
          });
          if (got.length) {
            list = got;
            used.push(src);
            break;
          }
        } catch (e) {
          if (opts.signal?.aborted) throw e;
          err = e as Error;
        }
      }
      if (!list.length && err) throw err;
    }
    // ここから先は待たない。後から始まった取得があれば、その方が今のピンの結果を書くのでこの結果は捨てる
    throwIfSuperseded();
    throwIfAborted();
    if (R > NEIGHBOR_RADIUS_M) {
      // 通常の半径の外: 高台にあって敷地から屋根を見上げる角度が大きい建物（丘の上の学校など）だけ残す。平地の遠い家は落とす
      const t = this.terrain!;
      const far = (b: NeighborBuilding) => {
        const c = ringCentroid(b.ring);
        const dist = Math.hypot(c.e, c.n);
        if (dist <= NEIGHBOR_RADIUS_M) return 'near';
        const base = minHeightInRing(t.flat, b.ring) - t.stats.groundElev;
        return farNeighborRelevant(dist, base, b.height, NEIGHBOR_RADIUS_M) ? 'far' : 'drop';
      };
      const tagged = list.map((b) => [b, far(b)] as const);
      list = tagged.filter(([, k]) => k !== 'drop').map(([b]) => b);
      const farN = tagged.filter(([, k]) => k === 'far').length;
      if (farN) notes.push(farNeighborsNote(farN, NEIGHBOR_RADIUS_M, R));
    }
    // 新築の建物に重なる建物（建て替え前の既存建物など）は「敷地内の既存建物」として計算から除外して一覧に残す（戻せる）。
    // 以前は敷地の矩形に少しでも掛かる建物を一覧ごと消していたが、敷地が広め（道路側 6m・不明な辺は 20m まで）に取られると
    // 隣の家まで消えて、周辺を取り込んでも建物が立たない所ができていた。敷地に掛かるだけの建物は残す
    const st = this.viewer.state!;
    const bb = st.meta.bbox;
    const overlapsHouse = (b: NeighborBuilding) => {
      const ws = b.ring.map((p) => this.toWorld(p.e, p.n));
      const x0 = Math.min(...ws.map((w) => w.x));
      const x1 = Math.max(...ws.map((w) => w.x));
      const z0 = Math.min(...ws.map((w) => w.z));
      const z1 = Math.max(...ws.map((w) => w.z));
      return x1 > bb.min.x - 0.8 && x0 < bb.max.x + 0.8 && z1 > bb.min.z - 0.8 && z0 < bb.max.z + 0.8;
    };
    const manual = this.state.neighbors.filter((b) => b.source === 'manual');
    // 重なる建物も一覧に残す（下で「敷地内の既存建物」として計算から除外し、隠した建物に入れる。戻せる）
    const fresh = list;
    // PLATEAU は gml_id（ピン移動・取り直しで不変）、国土地理院・OSM は連番
    for (const b of fresh) b.id = b.plateau?.gmlId ? `plateau:${b.plateau.gmlId}` : `${b.source}-${++this.seq}`;
    // 国土地理院・OSM の箱形の建物に推定の屋根（住宅らしい足元は寄棟、集合住宅は陸屋根）。「推定の屋根」を切ると描くときに箱に戻る
    for (const b of fresh) {
      if (b.plateau || b.mesh || b.ring.length < 3) continue;
      const spec = estimateBoxRoof(b.ring, b.height, { heightKind: b.heightKind === 'measured' || (b.source === 'osm' && b.height !== 6.8) ? 'measured' : 'estimated', levels: b.levels, roofShape: b.roofShape, buildingType: b.buildingType, label: b.label });
      if (spec) b.roofSpec = spec;
    }
    const boxRoofs = fresh.filter((b) => b.roofSpec && !b.plateau).length;
    if (boxRoofs && this.roofEstimate) notes.push(`国土地理院・OpenStreetMap の箱形の建物 ${boxRoofs} 棟に、足元の形と高さから推定した屋根（住宅は寄棟・集合住宅は陸屋根）をかぶせています。実際の屋根の形ではありません。建物クリックで形・高さを直せます。`);
    // 外形は取得したときのピンから測っている（キー・照合はここから地点によらない座標に直す）
    this.neighborsOrigin = { lat, lon };
    this.state.neighbors = [...manual, ...fresh];
    // 隠した建物・直した高さを、取り直した一覧の同じ建物に当て直す（国土地理院で隠した建物は外形の照合で PLATEAU の同じ建物に引き継がれる）
    reapplyEdits(this.state.neighbors, (b) => this.keyOf(b), (b) => this.footprintOf(b), this.edits);
    // 新築の家に重なる建物は「敷地内の既存建物」として計算から除外（隠した建物の一覧から戻せる・表示だけにできる）
    const autoN = autoHideOverlapping(fresh, overlapsHouse, this.edits, (b) => this.keyOf(b), (b) => this.footprintOf(b));
    const autoHidden = fresh.filter((b) => isAutoHidden(this.edits, this.keyOf(b)));
    const kept = fresh.filter((b) => !autoHidden.includes(b));
    if (coveredResult) {
      // 国土地理院で補った棟数（敷地に重なる建物を除いた後）
      const fill = kept.filter((b) => b.source === 'gsi').length;
      if (fill) used.push('gsi');
      notes.push(...plateauCoveredNotes(coveredResult, fill));
    }
    if (autoN) notes.push(autoHideNote(autoN));
    const result: LoadNeighborsResult = { count: kept.length, used, notes };
    // 内訳（箱形 / 屋根形状あり）は一覧に残った建物で数える（取得全棟の lodCounts とは敷地に重なる建物の分だけずれる）
    if (plateau) result.plateau = { ...plateau, shapes: countPlateauShapes(kept) };
    this.lastLoad = result;
    this.buildNeighbors();
    return result;
  }

  /** 手動で隣家を追加（方向・距離・大きさ） */
  addManualNeighbor(dirDeg: number, distance: number, width = 8, depth = 8, height = 7) {
    const a = (dirDeg * Math.PI) / 180;
    const ce = Math.sin(a) * distance;
    const cn = Math.cos(a) * distance;
    const hw = width / 2;
    const hd = depth / 2;
    this.state.neighbors.push({
      ring: [
        { e: ce - hw, n: cn - hd },
        { e: ce + hw, n: cn - hd },
        { e: ce + hw, n: cn + hd },
        { e: ce - hw, n: cn + hd },
      ],
      height,
      source: 'manual',
      label: '隣家',
      id: `manual-${++this.seq}`,
    });
    this.buildNeighbors();
  }

  /**
   * 周辺建物をすべて消す（隠す・高さの記録も消す）。想定の家（planned）は既定では残す（その記録も残す）。
   * opts.includePlanned = true なら想定の家も消す
   */
  clearNeighbors(opts: { includePlanned?: boolean } = {}) {
    const keep = opts.includePlanned ? [] : this.state.neighbors.filter((b) => b.planned);
    const keepKeys = new Set(keep.map((b) => this.keyOf(b)));
    this.state.neighbors = keep;
    for (const k of [...this.edits.hidden]) if (!keepKeys.has(k)) this.edits.hidden.delete(k);
    for (const k of [...this.edits.hideInfo.keys()]) if (!keepKeys.has(k)) this.edits.hideInfo.delete(k);
    for (const k of [...this.edits.heights.keys()]) if (!keepKeys.has(k)) this.edits.heights.delete(k);
    for (const k of [...this.edits.footprints.keys()]) if (!keepKeys.has(k)) this.edits.footprints.delete(k);
    for (const k of [...this.edits.keepVisible]) if (!keepKeys.has(k)) this.edits.keepVisible.delete(k);
    for (const k of [...this.highlightKeys]) if (!keepKeys.has(k)) this.highlightKeys.delete(k);
    if (this.previewKey && !keepKeys.has(this.previewKey)) this.previewKey = null;
    this.buildNeighbors();
  }

  /**
   * 周辺建物のメッシュを作り直す。隠した建物（b.hidden）は見える実体を作らない。
   *  - 計算から除外: 影・部屋の日当たり・日照時間マップの遮蔽物にも入らない（メッシュを作らない）
   *  - 表示だけ隠す: 影だけのメッシュ（neighborsG・userData.neighbor・userData.shadowOnly・castShadow・colorWrite/depthWrite なし・
   *    receiveShadow なし）を作る。画面には描かれないが、実時間の影を落とし、buildOccluder（userData.neighbor）にも入る
   * どちらも薄い表示（ghostsG）を作り、「建物を選んで隠す」の間だけ見せる: 不透明度 GHOST_OPACITY・depthWrite なし・
   * castShadow なし・userData.noShadow（bakeWorldTriangles が除く）・userData.neighbor なし（buildOccluder の対象外）
   */
  buildNeighbors() {
    // 想定の家（planned）: 押し出しではなく屋根付きの形（buildPlannedHouseGeometry、軒の出も影に入る）。壁 #cfdcec・屋根 #6f8fb3（不透明・航空写真なし）、
    // userData.planned = true。隠し方・薄い表示は他の建物と同じ。plannedEnabled が false の間は何も作らない
    clearGroup(this.neighborsG);
    // 薄い表示の輪郭の線（メッシュの子）は clearGroup が捨てないので、ここで捨てる
    this.ghostsG.traverse((o) => {
      if ((o as THREE.LineSegments).isLineSegments) (o as THREE.LineSegments).geometry.dispose();
    });
    clearGroup(this.ghostsG);
    const mats = this.materials();
    // 外壁は建物ごとに少し色を変え、階ごとの窓の帯を描く（街並みらしさ。影・解析には影響しない）
    const wallMats = WALL_COLORS.map((c) => facadeMaterial(c));
    let wallSeq = 0;
    // 航空写真があれば屋上に貼る（Google Earth のような見え方）
    const ai = this.aerialInfo;
    // 航空写真が無いときの屋根は、建物ごとに色をばらつかせる（どの屋根も同じグレーだと模型に見える）
    const roofMats = ROOF_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }));
    // 航空写真があれば、建物ごとに屋根の色を写真から拾う（写真をそのまま貼ると、斜めから近くで見たときに粗くぼける）
    if (ai && ai.px === undefined) {
      try {
        const cv = ai.tex.image as HTMLCanvasElement;
        const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height);
        ai.px = { data: d.data, width: d.width, height: d.height };
      } catch {
        ai.px = null; // 画素を読めない環境では、決まった色のばらつきにする
      }
    }
    const photoRoofs = new Map<string, THREE.MeshStandardMaterial>();
    const photoWalls = new Map<string, THREE.MeshStandardMaterial>();
    const photoRoofCols = new Map<string, THREE.MeshStandardMaterial>();
    const roofMatOf = (b: NeighborBuilding, seq: number): THREE.MeshStandardMaterial => {
      const hex = ai?.px ? sampleRoofColor(ai.px, ai, b.ring) : null;
      if (!hex) return roofMats[(seq * 7 + 3) % roofMats.length];
      let m = photoRoofs.get(hex);
      if (!m) {
        m = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.8 });
        m.userData.photoRoof = true;
        photoRoofs.set(hex, m);
      }
      return m;
    };
    const st = this.viewer.state!;
    const c0 = st.meta.bbox.getCenter(new THREE.Vector3());
    const a0 = (st.model.northAngleDeg * Math.PI) / 180;
    const northV = new THREE.Vector3(Math.sin(a0), 0, -Math.cos(a0));
    const eastV = new THREE.Vector3(Math.cos(a0), 0, Math.sin(a0));
    // PLATEAU の実形状（anchor 基準の局所座標 x=東, y=上, z=−北）→ ワールド: 列 (east, 上, −north)、平行移動 = anchor の地点（地面 y=0）
    const upV = new THREE.Vector3(0, 1, 0);
    const southV = northV.clone().negate();
    // ring（と PLATEAU の anchor）を測った地点（取得したときのピン。まだ取っていなければ今のピン）
    const origin = this.neighborsOrigin ?? siteLatLon(this.state.site);
    const manualMat = new THREE.MeshStandardMaterial({ color: '#d9c7a8', roughness: 0.9 });
    let plannedMats: THREE.Material[] | null = null;
    // 坂の土地: 建物の底より地面が低い所に土台（基礎・擁壁）を下ろす（建物だけが宙に浮いて見えないように）
    const groundFn = this.terrainActive ? (x: number, z: number) => this.terrainYWorld(x, z) : (st.site?.groundAt ?? null);
    const addSkirt = (b: NeighborBuilding, baseY: number, key: string) => {
      if (!groundFn || b.ring.length < 3) return;
      const ring = b.ring.map((p) => this.toWorld(p.e, p.n));
      const sk = skirtMesh(ring.map((p) => ({ x: p.x, z: p.z })), baseY, groundFn);
      if (!sk) return;
      sk.userData.skirtOf = key;
      this.neighborsG.add(sk);
    };
    for (const b of this.state.neighbors) {
      if (!this.isActive(b)) continue;
      const key = this.keyOf(b);
      const planned = b.planned ? this.currentPlanned(b as PlannedBuilding) : null;
      // 足元の高さ: 敷地の高低差の設定（その建物がある辺の路面・隣地の地盤）。無ければ y=0（計画建物と同じ平面）
      const baseY = this.groundLevelOf(b);
      // PLATEAU の実形状（mesh）: 押し出さずにそのまま置く
      // 屋根の仕様（手入力・点群の実測）がある建物は、国土地理院・OSM の建物でも仕様どおりに作る
      const shapedPa = !!b.mesh && !!b.plateau;
      const boxSpec = !planned && !shapedPa ? (this.edits.roofs.get(key) ?? this.estimatedRoofOf(b)) : null;
      const specOnly = boxSpec ? specMesh(b.ring, boxSpec) : null;
      const shaped = !planned && (shapedPa || !!specOnly);
      let geo: THREE.BufferGeometry;
      if (planned) geo = buildPlannedHouseGeometry(planned, { toWorld: (e, n, y) => this.toWorld(e, n, y), baseY });
      else if (shaped) {
        const pa = b.plateau && b.mesh ? b.plateau : null;
        const a = pa ? toLocal(pa.anchor.lat, pa.anchor.lon, origin.lat, origin.lon) : { e: 0, n: 0 };
        // 直した高さは足元を固定して縦に伸縮（形状の高さ zmax − zmin に対する比）
        // 利用者が直した屋根: anchor 基準の輪郭から仕様どおりに作り直す（高さは仕様の最高点なので伸縮しない）
        const roofSpec = this.edits.roofs.get(key);
        const specM = specOnly ?? (roofSpec ? specMesh(b.ring.map((p) => ({ e: p.e - a.e, n: p.n - a.n })), roofSpec) : null);
        const span = specM || !pa ? 0 : pa.zmax - pa.zmin;
        const heightScale = span > 0.01 ? this.heightOf(b) / span : 1;
        // 航空写真があれば屋根に平面投影の UV（勾配屋根にも貼れる）。写真の範囲は ring と同じピン基準の東・北
        const roofUV = ai ? { west: ai.west, east: ai.east, south: ai.south, north: ai.north, toEN: (x: number, z: number) => ({ e: a.e + x, n: a.n - z }) } : null;
        geo = buildPlateauGeometry(specM ?? b.mesh!, { heightScale, roofUV });
        geo.applyMatrix4(new THREE.Matrix4().makeBasis(eastV, upV, southV).setPosition(this.toWorld(a.e, a.n, baseY)));
      } else {
        const pts = b.ring.map((p) => this.toWorld(p.e, p.n));
        // ワールド XZ で Shape を作り、上方向へ押し出す（中庭などの穴があれば抜く）
        const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.z)));
        for (const hole of b.holes ?? []) {
          if (hole.length < 3) continue;
          shape.holes.push(new THREE.Path(hole.map((p) => this.toWorld(p.e, p.n)).map((p) => new THREE.Vector2(p.x, -p.z))));
        }
        geo = new THREE.ExtrudeGeometry(shape, { depth: this.heightOf(b), bevelEnabled: false });
        geo.rotateX(-Math.PI / 2);
        if (baseY) geo.translate(0, baseY, 0);
      }
      setFacadeBase(geo, baseY);
      if (b.hidden) {
        const mode = this.hideModeOf(b) ?? LEGACY_HIDE_RECORD.mode;
        if (mode === 'view') {
          const shadow = new THREE.Mesh(geo.clone(), mats.shadowOnly);
          shadow.castShadow = true;
          shadow.receiveShadow = false;
          shadow.userData.neighbor = true;
          shadow.userData.shadowOnly = true;
          shadow.userData.neighborKey = key;
          shadow.userData.neighborId = b.id;
          this.neighborsG.add(shadow);
        }
        const ghost = new THREE.Mesh(geo, mode === 'view' ? mats.ghostView : mats.ghost);
        ghost.castShadow = false;
        ghost.receiveShadow = false;
        ghost.renderOrder = 5;
        ghost.userData.noShadow = true;
        ghost.userData.ghost = true;
        ghost.userData.hideMode = mode;
        ghost.userData.neighborKey = key;
        ghost.userData.neighborId = b.id;
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), mats.edge);
        edges.castShadow = false;
        edges.userData.noShadow = true;
        edges.renderOrder = 6;
        ghost.add(edges);
        this.ghostsG.add(ghost);
        continue;
      }
      if (planned) {
        // グループ 0 = 屋根、1 = 壁
        plannedMats ??= [new THREE.MeshStandardMaterial({ color: PLANNED_COLORS.roof, roughness: 0.75 }), new THREE.MeshStandardMaterial({ color: PLANNED_COLORS.wall, roughness: 0.85 })];
        const mesh = new THREE.Mesh(geo, plannedMats);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = b.label ?? PLANNED_DEFAULT_LABEL;
        mesh.userData.neighbor = true;
        mesh.userData.neighborKey = key;
        mesh.userData.neighborId = b.id;
        mesh.userData.planned = true;
        mesh.userData.baseMaterial = plannedMats;
        mesh.userData.matKey = undefined;
        this.neighborsG.add(mesh);
        addSkirt(b, baseY, key);
        continue;
      }
      if (ai && !shaped) {
        // 押し出した建物: 屋根面（上向き）の UV を航空写真の座標に（PLATEAU の実形状は buildPlateauGeometry で付けている）
        const pos = geo.getAttribute('position');
        const nor = geo.getAttribute('normal');
        const uv = geo.getAttribute('uv');
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
          if (nor.getY(i) < 0.9) continue;
          v.fromBufferAttribute(pos, i).sub(c0);
          const e = v.dot(eastV);
          const n = v.dot(northV);
          uv.setXY(i, (e - ai.west) / (ai.east - ai.west), (n - ai.south) / (ai.north - ai.south));
        }
        uv.needsUpdate = true;
      }
      // グループ: 0 = 屋根（ExtrudeGeometry は上下面、PLATEAU の実形状は上向きの面）, 1 = 壁（側面）
      // 現況写真から取った色があれば、その色の外壁（窓の模様つき）・屋根に
      const col = this.edits.colors?.get(key);
      const wallM = col?.wall ? (photoWalls.get(col.wall) ?? photoWalls.set(col.wall, facadeMaterial(col.wall)).get(col.wall)!) : null;
      const roofM = col?.roof ? (photoRoofCols.get(col.roof) ?? photoRoofCols.set(col.roof, new THREE.MeshStandardMaterial({ color: col.roof, roughness: 0.8 })).get(col.roof)!) : null;
      const base = [roofM ?? roofMatOf(b, wallSeq), wallM ?? (b.source === 'manual' ? manualMat : wallMats[wallSeq++ % wallMats.length])];
      const mesh = new THREE.Mesh(geo, base);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.neighbor = true;
      mesh.userData.neighborKey = key;
      mesh.userData.neighborId = b.id;
      mesh.userData.baseMaterial = base;
      mesh.userData.matKey = undefined;
      this.neighborsG.add(mesh);
      addSkirt(b, baseY, key);
    }
    // 選択色・薄い表示の見え方を当て直す（今の一覧に無いキーの選択は消す）
    const present = new Set(this.state.neighbors.map((b) => this.keyOf(b)));
    for (const k of [...this.highlightKeys]) if (!present.has(k)) this.highlightKeys.delete(k);
    if (this.previewKey && !present.has(this.previewKey)) this.previewKey = null;
    this.placeCloud();
    // 地形を今の向き・中心に（向きが変わっていれば作り直す）
    this.placeTerrain();
    this.applyGhosts();
    this.applyVisibility();
    this.viewer.invalidate();
    this.onNeighborsChange?.();
  }

  /** 点群の東・北の原点（周辺建物の ring と同じ: 取得したときのピン。まだ取っていなければ今のピン） */
  cloudOrigin(): LatLon {
    return this.neighborsOrigin ?? siteLatLon(this.state.site);
  }

  /**
   * 点群で周辺建物の高さ・屋根を実測にする。cloud は cloudOrigin() を原点にした東・北。
   * - 当てはめる: 今の一覧の建物（想定の家・利用者が直した高さ／屋根・PLATEAU LOD2 の実形状は除く）
   * - 結果は屋根の仕様（RoofSpec, lidar）として記録（取り直しても同じ建物に当て直す。手で直せば手入力が勝つ）
   * - 点群の木は影を落とし、解析にも入る
   */
  applyPointCloud(cloud: SiteCloud, origin: LatLon = this.cloudOrigin()): PointCloudSummary {
    for (const [k, r] of [...this.edits.roofs]) if (r.lidar && !r.user) this.edits.roofs.delete(k);
    const summary: PointCloudSummary = { points: cloud.count, fitted: 0, kinds: {}, lod2: 0, user: 0, few: 0, low: 0, trees: 0, outOfRange: 0 };
    const all = this.state.neighbors.filter((b) => !b.planned && b.ring.length >= 3);
    const d = toLocal(origin.lat, origin.lon, this.cloudOrigin().lat, this.cloudOrigin().lon);
    // 点群の東・北に合わせた ring（原点が違えばずらす）
    const ringOf = (b: NeighborBuilding) => b.ring.map((p) => ({ e: p.e - d.e, n: p.n - d.n }));
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (let i = 0; i < cloud.count; i++) {
      minE = Math.min(minE, cloud.e[i]);
      maxE = Math.max(maxE, cloud.e[i]);
      minN = Math.min(minN, cloud.n[i]);
      maxN = Math.max(maxN, cloud.n[i]);
    }
    const targets: { key: string; ring: { e: number; n: number }[]; height: number }[] = [];
    for (const b of all) {
      const key = this.keyOf(b);
      const ring = ringOf(b);
      const c = ringCentroid(ring);
      if (c.e < minE || c.e > maxE || c.n < minN || c.n > maxN) {
        summary.outOfRange++;
        continue;
      }
      if (this.edits.heights.has(key) || this.edits.roofs.get(key)?.user) {
        summary.user++;
        continue;
      }
      if (b.plateau && b.mesh && (b.plateau.lod ?? b.plateau.datasetLod) >= 2 && !b.plateau.roofEstimate) {
        summary.lod2++;
        continue;
      }
      targets.push({ key, ring, height: b.height });
    }
    const mask = all.map((b) => ({ key: this.keyOf(b), ring: ringOf(b), height: b.height }));
    // 計画地（建て替える敷地。1m 広げる）: 中の木は数えず、点も出さない
    const site = this.targetRing();
    const exclude = site ? grownRing(site.map((p) => ({ e: p.e - d.e, n: p.n - d.n })), 1) : null;
    const result = fitBuildings(cloud, targets, mask, exclude);
    for (const [key, f] of result.fits) {
      this.edits.roofs.set(key, normalizeSpec(f.spec));
      const b = this.findByKey(key);
      const fp = b ? this.footprintOf(b) : null;
      if (fp) this.edits.footprints.set(key, fp);
      summary.fitted++;
      summary.kinds[f.spec.kind] = (summary.kinds[f.spec.kind] ?? 0) + 1;
    }
    for (const s of result.skipped.values()) {
      if (s.skip === 'low') summary.low++;
      else summary.few++;
    }
    summary.trees = result.trees.length;
    this.cloudLayer.setPoints(cloud, result.ground, exclude);
    this.cloudLayer.setTrees(result.trees);
    this.cloudData = { cloud, result, origin, summary };
    this.buildNeighbors();
    return summary;
  }

  /** 点群の実測をやめる（屋根の実測・点・木を消す。手で直した屋根は残す） */
  clearPointCloud() {
    for (const [k, r] of [...this.edits.roofs]) if (r.lidar && !r.user) this.edits.roofs.delete(k);
    this.cloudLayer.clear();
    this.cloudData = null;
    this.buildNeighbors();
  }

  /** 点群の置き方を今のピン・真北に合わせる */
  private placeCloud() {
    if (!this.cloudData) return;
    const o = this.cloudOrigin();
    const d = toLocal(this.cloudData.origin.lat, this.cloudData.origin.lon, o.lat, o.lon);
    this.cloudLayer.setFrame((e, n, y) => this.toWorld(e + d.e, n + d.n, y));
    this.cloudLayer.setVisible(this.showCloudPoints, this.showCloudTrees && this.state.showNeighbors);
  }

  applyVisibility() {
    // 地形: メッシュ自身の visible で出し入れする（解析の遮蔽物 buildOccluder はメッシュ自身の visible を見るので、切れば計算からも外れる）
    const terrainOn = this.state.showTerrain && this.state.terrainLoaded && this.terrainG.children.length > 0;
    for (const o of this.terrainG.children) {
      o.visible = terrainOn;
      const m = o as THREE.Mesh;
      if (m.isMesh && this.terrainMats) m.material = this.state.showAerial && this.terrainMats.photo ? this.terrainMats.photo : this.terrainMats.plain;
    }
    // 地形を出しているときは航空写真を地形の面に貼るので、平らな写真は隠す
    this.aerial.visible = this.state.showAerial && this.state.aerialLoaded && !terrainOn;
    this.neighborsG.visible = this.state.showNeighbors;
    this.ghostsG.visible = this.state.showNeighbors;
    this.streetsG.visible = this.state.showStreets;
    this.pathG.visible = this.state.showSunPath;
    // 航空写真・地形の表示中は生成した道路・遠景の地面を隠す
    const groundShown = this.aerial.visible || terrainOn;
    this.viewer.groups.landscape.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && (m.userData.matKey === 'l.far' || m.userData.matKey === 'l.road' || m.userData.matKey === 'l.curb')) m.visible = !groundShown;
    });
    // 実際の周辺（建物・航空写真・地形・道路）をまだ取っていない間は、想定の区画の地面と道だけを下敷きに出す
    // （家・塀・木は出さない = 影は実在の建物だけ。viewer.setTownGround）。取れたら実際の周辺に置き換わる
    const real = groundShown || this.state.neighbors.some((b) => !b.planned) || this.hasStreets();
    (this.viewer as Partial<Viewer>).setTownGround?.(!real);
    this.publishTerrainHooks();
    this.viewer.invalidate();
  }

  /** 太陽軌道（冬至・春秋分・夏至）と方位。図の作りは sunDiagram.ts */
  buildSunPath(radius = 22) {
    const st = this.viewer.state!;
    const { lat, lon } = siteLatLon(this.state.site);
    this.diagram.build({ lat, lon, year: this.year, center: this.center, radius, northAngleDeg: st.model.northAngleDeg });
    this.applyVisibility();
  }

  /** 現在の太陽位置マーカー（部品は作り直さず、位置だけ動かす） */
  updateSunMarker(dir: THREE.Vector3, radius = 22) {
    this.diagram.setSun(dir.y > 0 ? dir : null, this.center, radius);
    if (!this.state.showSunPath) this.sunMarker.visible = false;
    this.viewer.invalidate();
  }
}
