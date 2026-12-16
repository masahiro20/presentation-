import { FEATURES } from '../features';
import { floorName } from '../../core/basement';
import * as THREE from 'three';
import { h, clear, toast, progressModal, section, field, fold, modal, download, svgToDataUrl, svgToPng, type ProgressHandle } from '../dom';
import { state, emit, type ProjectState } from '../state';
import { sightlineCheck, type NeighborWorld } from '../../core/sightlines';
import type { Step, StepCtx } from '../app';
import { SunContext, isAbortError, keysInRect, ringArea, ringCentroid, supersededError, type LoadNeighborsResult, type NeighborSourceChoice, type PlannedBuilding, HIDE_MODES, HIDE_MODE_NAME, HIDE_MODE_SHORT, HIDE_REASONS, HIDE_REASON_LABEL, hideReasonText, type HideMode, type HideReason, type HideRecord } from '../../sun/context';
import { geocode, siteLatLon, PRECISION_LABEL, parseDegrees, parseLatLonFields, formatDeg, formatDms, DEFAULT_SITE, coordAddress, isCoordAddress, type NeighborBuilding } from '../../sun/geo';
import { siteLevelsPanel } from '../siteLevelsPanel';
import { placeFloating } from '../floatPanel';
import { choosePhoto, pickColorsFromPhoto } from '../photoColorPicker';
import { photoMatchPanel } from '../photoMatch';
import { estimateSiteLevelsFromDem, estimateSiteTerrainFromDem, terrainFromGrid } from '../siteLevelsDem';
import { terrainRelief, terrainSummary } from '../../core/siteTerrain';
import { commitTerrain, terrainCtx } from '../siteTerrainPanel';
import { hasLevels, levelsSummary } from '../../core/siteLevels';
import { sunPosition, sunDirectionWorld, localDate, sunriseSunset, formatHM, keyDates } from '../../sun/solar';
import { analyzeRooms, buildOccluder, disposeOccluder, groundSunHours, heatmapMesh, shadowDiagram, sunSamplesForDay, SHADOW_REGULATION_PRESETS, SHADOW_REGION_HOURS, shadowRegulationPreset, type ShadowDiagramOptions, type ShadowDiagramSummary, type SunDay } from '../../sun/analysis';
import { horizonFromGrid } from '../../sunstudy/terrain';
import { sunHighlights, sunTimelineSvg, type SeasonResult } from '../../sun/report';
import { clearGroup } from '../../scene/viewer';
import { normDeg180 } from '../../sun/align';
import { externalController, externalSampleY } from '../externalBuilding';
import { createExternalPanel, twoPointBlock, isClick, type ExternalPanel } from './sunExternal';
import { createSunInside, type SunInside } from './sunInside';
import { pointInPolygon } from '../../core/geometry';
import { NEIGHBOR_SOURCE_LABEL, appendSvgFootnote, collectDisclosure, disclosureLines, heightKindOf, neighborTitle, neighborWhere, plateauYearLod, type SunDisclosure } from '../sunDisclosure';
import { ACCURACY_LABEL, accuracyOf, basisSummary } from '../../sun/keyNeighbors';
import { createRoofEditor } from '../roofEditor';
import { DEFAULT_PLANNED_PRESET, PITCH_MAX_SUN, PLANNED_DEFAULT_LABEL, PLANNED_LABEL_MAX, PLANNED_PRESETS, ROOF_LABEL, ROOF_TYPES, houseFromPreset, houseInLot, isPlannedPresetId, isRoofType, pitchSun, plannedAxes, plannedPreset, ridgeFromPitch, type PlannedHouse, type PlannedPresetId, type RoofType } from '../../sun/plannedHouse';
import type { EN } from '../../sun/align';
import type { PlanSide } from '../../core/types';
import { GoogleEarthLayer, type EarthFrame, type EarthStatus } from '../../sun/googleEarth';
import { eraseDrawActive, ringAreaEN, startEraseDraw } from '../../sun/earthEraseDraw';
import { loadPlateauIndex, muniCodesAround } from '../../sun/plateau';
import { createPointCloudBlock } from './sunPointCloud';
import { getGoogleKey, googleKeyPanel, onGoogleKeyChange } from '../googleKey';
import { recordProgram } from '../../video/recorder';
import { sunTimelapseProgram, streetProgram, type CameraProgram } from '../../video/paths';
import { showBaseVideoDone, streetVideoPrompt } from '../roomTour';
import { dirName as terrainDirName, hasRelief, sunBehindHorizon, terrainMetaText, terrainStatusText } from '../../sun/terrainContext';

export { NEIGHBOR_SOURCE_LABEL, neighborTitle, neighborWhere };

interface SunUI {
  year: number;
  month: number;
  day: number;
  hour: number;
  playing: boolean;
  speed: number;
}

const ui: SunUI = { year: new Date().getFullYear(), month: 12, day: 22, hour: 10, playing: false, speed: 1 };
let raf = 0;
let heat: THREE.Mesh | null = null;
/** 日影図の描き方の選択（ステップを出入りしても覚える） */
const diagramChoice = { regulationId: '', halfHour: false };
/** 想定の家の選択（置く形・敷地の隣に並べる辺。ステップを出入りしても覚える。sides が null なら既定 = 道路ではない辺） */
const plannedChoice: { preset: PlannedPresetId; sides: PlanSide[] | null } = { preset: DEFAULT_PLANNED_PRESET, sides: null };

/** Google 実写 3D（日照ステップを離れるときに止める） */
let cleanupEarth: (() => void) | null = null;
let cleanupKey: (() => void) | null = null;

/** 最後に使った日照ステップの周辺環境（プレゼン資料の注記用。日照ステップを開いていなければ null） */
let activeSc: SunContext | null = null;
let activeViewer: { setRealTown(on: boolean): void } | null = null;
export function activeSunContext(): SunContext | null {
  return activeSc;
}

function getCtx(ctx: StepCtx): SunContext {
  const v = ctx.app.viewer;
  let sc = v.userData.sunCtx as SunContext | undefined;
  if (!sc) {
    sc = new SunContext(v, state.site);
    v.userData.sunCtx = sc;
  }
  sc.state.site = state.site;
  activeSc = sc;
  return sc;
}

function sunDay(): SunDay {
  const { lat, lon } = siteLatLon(state.site);
  return { year: ui.year, month: ui.month, day: ui.day, lat, lon, northAngleDeg: state.model!.northAngleDeg };
}

let cleanupPlace: (() => void) | null = null;
/** 周辺建物のクリック（案内・選んで隠す）の後始末 */
let cleanupNeighborUI: (() => void) | null = null;
let extPanel: ExternalPanel | null = null;
/** 屋根を外して室内の日なたを見る・日だまりへ（sunInside.ts） */
let sunInside: SunInside | null = null;

// ---------------------------------------------------------------- 周辺建物を選んで隠す／戻す（文言・表示の純粋な部分）

export const HIDE_MODE_LABEL = '建物を選んで隠す';
export const HIDE_MODE_ARMED = '建物をクリックして選んでください（Shift+ドラッグで範囲選択。もう一度押すと終了・Esc でも終了）';
export const HIDE_MODE_GUIDE = '建物をクリックすると選択（もう一度で解除）、Shift を押しながらドラッグすると範囲で選べます。隠し方（計算から除外／表示だけ隠す）と理由を選んで、画面上の「隠す」を押してください。薄く見えているのは隠した建物（青は表示だけ隠した建物）で、選んで「戻す」で戻せます';
export const NO_NEIGHBORS_MSG = '周辺の建物がありません。先に「🏘 周辺建物（PLATEAU）」で読み込んでください';

// ---------------------------------------------------------------- 建設地を変えた後の読み直し（DOM 無しの手順。テストで固定する）

/** reloadSurroundings に渡すもの（日照ステップの実体。テストでは記録するだけの偽物を渡す） */
export interface SurroundingsDeps {
  /** 航空写真を読み込み済みか */
  aerialLoaded: () => boolean;
  /** 自動取得した周辺建物（手動の隣家・想定の家以外）があるか */
  hasAutoNeighbors: () => boolean;
  /** 最後に選んだ取得元（SunContext.lastSource） */
  lastSource: () => NeighborSourceChoice;
  /** 太陽軌道・影の向きなど、通信なしで作り直せるもの */
  rebuild: () => void;
  loadAerial: () => Promise<void>;
  loadNeighbors: (src: NeighborSourceChoice) => Promise<void>;
  /** 地形（標高）を出す設定か（SunContext.state.showTerrain。無ければ出さない = 古い呼び出し） */
  terrainOn?: () => boolean;
  /** 地形（標高の格子・遠方の地平線）を取る。失敗は中で案内して平らな地面で続ける */
  loadTerrain?: () => Promise<void>;
}

/**
 * 建設地を変えた後に周りを読み直す手順。
 *  - 'adjust'（微調整・敷地をクリック・2 点合わせ）: 航空写真は読み込み済みなら取り直し、自動取得の周辺建物があれば最後の取得元で取り直す
 *  - 'newSite'（住所検索の結果・座標の指定）: 航空写真は（まだ無ければ読み込んで）取り直し、周辺建物は有無にかかわらず最後の取得元で取り直す
 * 地形（標高）を出す設定なら、どちらも先に地形を取る（周辺建物の足元・遠くまで取るかの判断に使う。ピンが動けば格子も動く）。
 * どちらも周辺建物の取得は 1 回だけ（'newSite' で 'adjust' の取り直しと重ねて 2 回走らせない: 進捗モーダル・トーストが 2 回出て待ち時間が 2 倍になる）
 */
export async function reloadSurroundings(deps: SurroundingsDeps, mode: 'adjust' | 'newSite'): Promise<void> {
  deps.rebuild();
  if (deps.terrainOn?.() && deps.loadTerrain) await deps.loadTerrain();
  if (mode === 'newSite' || deps.aerialLoaded()) await deps.loadAerial();
  // 最後に選んだ取得元で取り直す（PLATEAU は anchor 基準のキャッシュがあるので、微調整の 2 m 刻みでは通信・復号なし）
  if (mode === 'newSite' || deps.hasAutoNeighbors()) await deps.loadNeighbors(deps.lastSource());
}

// ---------------------------------------------------------------- 周辺建物の取得（PLATEAU → 国土地理院 → OSM）の文言

/** 周辺建物の取得元のボタン名 */
export const NEIGHBOR_SOURCE_BUTTON: Readonly<Record<NeighborSourceChoice, string>> = { plateau: '周辺建物（PLATEAU）', gsi: '周辺建物（国土地理院）', osm: '周辺建物（OSM）' };
/** 周辺環境の説明（高さ・形状の根拠。地盤の高低差は「敷地と道路の高低差」の設定で辺ごとに） */
export const NEIGHBORS_HINT =
  '周辺建物は PLATEAU（国土交通省 3D都市モデル）がある地域では実測の高さ・形状（LOD1 は箱形、LOD2 は屋根形状）、無い地域は国土地理院データの建物の種類から推定（普通建物 約7m）しています。地盤の高低差は「敷地と道路の高低差」で入れた辺ごとの高さに足元を置きます（入れなければ平ら）。実際の高さが分かる場合は、建物をクリックして直すか手動で追加してください（直した高さ・隠した建物は、周辺建物を取り直しても残ります）。';

/**
 * 取得後の案内: 「周辺の建物を 38 棟取得しました（PLATEAU 2025年度・世田谷区・屋根形状あり 2 棟）」
 * ／未整備「…国土地理院の建物（高さは推定）を使いました」。kept = 隠したままの建物の数。
 * 屋根形状ありの棟数は一覧に残った建物の内訳（plateau.shapes）で数え、出典行・注記と揃える（取得全棟の lodCounts ではない）
 */
export function neighborsLoadedToast(r: LoadNeighborsResult, kept = 0): string {
  const keptText = kept ? `（隠した ${kept} 棟は隠したままです）` : '';
  const p = r.plateau;
  if (p && p.status === 'covered' && r.used.includes('plateau')) {
    const ds = p.datasets.length ? `${[...new Set(p.datasets.map((d) => `${d.year}年度`))].join('／')}・${[...new Set(p.datasets.map((d) => d.ward ?? d.city))].join('／')}` : '';
    const roof = p.shapes.roof;
    const fill = r.used.includes('gsi') ? '・国土地理院で補完' : '';
    return `周辺の建物を ${r.count} 棟取得しました（PLATEAU${ds ? ` ${ds}` : ''}・屋根形状あり ${roof} 棟${fill}）${keptText}`;
  }
  const by = r.used[0] === 'osm' ? 'OpenStreetMap の建物' : '国土地理院の建物（高さは推定）';
  if (p) return `${p.status === 'none' ? 'この地域は PLATEAU 未整備のため' : 'PLATEAU のデータを取得できなかったため（通信エラー）'}${by}を使いました（${r.count} 棟）${keptText}`;
  return `周辺の建物を ${r.count} 棟取得しました${r.used.length ? `（${by}）` : ''}${keptText}`;
}

/**
 * 建物の案内の出典の行: PLATEAU は「出典: PLATEAU（国土交通省）（2025年度・LOD2）実測の最高高さ 7.6 m」、
 * 国土地理院は「…（高さは建物の種類からの推定）」、OSM・手動は出典だけ
 */
export function neighborSourceLine(b: Pick<NeighborBuilding, 'source' | 'heightKind' | 'plateau'>): string {
  const base = `出典: ${NEIGHBOR_SOURCE_LABEL[b.source]}`;
  const a = b.plateau;
  if (a) {
    const measured = typeof a.measuredHeight === 'number' && Number.isFinite(a.measuredHeight) ? ` 実測の最高高さ ${a.measuredHeight.toFixed(1)} m` : '';
    return `${base}（${plateauYearLod(a)}）${measured}`.trimEnd();
  }
  return heightKindOf(b) === 'estimated' ? `${base}（高さは建物の種類からの推定）` : base;
}
/** 隠し方の説明（選択肢のツールチップ・一覧の見出し） */
export const HIDE_MODE_HINT: Readonly<Record<HideMode, string>> = {
  exclude: '画面に出さず、影も落とさず、部屋の日当たり・日照時間マップにも入れません（解体予定の既存建物・もう無い建物など）',
  view: '画面には出しませんが、影は落とし、部屋の日当たり・日照時間マップにも入れます（プレゼンで視点を遮る建物など）',
};
/** 理由の選択肢の名前（その他は自由記述の欄が出る） */
export function hideReasonOption(r: HideReason): string {
  return r === 'other' ? 'その他（自由記述）' : HIDE_REASON_LABEL[r];
}

/** 隠した後の案内（隠し方ごと） */
export function hiddenToastText(n: number, mode: HideMode = 'exclude'): string {
  return mode === 'view'
    ? `${n} 棟を表示だけ隠しました（影・解析には残しています。「隠した建物」から戻せます）`
    : `${n} 棟を隠しました（影・解析からも外しています。「隠した建物」から戻せます）`;
}
/** 隠し方を変えた後の案内 */
export function modeChangedToastText(n: number, mode: HideMode): string {
  return mode === 'view' ? `${n} 棟を「表示だけ隠す」にしました（影・解析に戻しています）` : `${n} 棟を「計算から除外」にしました（影・解析から外しています）`;
}
export function restoredToastText(n: number, viewOnly = false): string {
  return viewOnly ? `${n} 棟を戻しました（3D に表示します。影・解析には元から含めています）` : `${n} 棟を戻しました（影・解析にも戻しています）`;
}
/** 「隠した建物」の一覧の見出し */
export function hiddenListTitle(n: number): string {
  return `隠した建物（${n} 棟）`;
}
/** 選択中の数（隠す対象 = 見えている建物、戻す対象 = 隠した建物） */
export function selectionText(visible: number, hidden: number): string {
  const n = visible + hidden;
  return hidden ? `選択 ${n} 棟（うち隠した建物 ${hidden} 棟）` : `選択 ${n} 棟`;
}
/** 「隠した建物」の一覧の隠し方ごとの見出し */
export function hiddenGroupTitle(mode: HideMode, n: number): string {
  return `${HIDE_MODE_SHORT[mode]}（${n} 棟）`;
}

/** 日影図の規制値の選択（'' = なし: 参考の 2〜5 時間） */
export const REGULATION_NONE_LABEL = 'なし（参考の 2〜5 時間）';
export const HALF_HOUR_LABEL = '時刻日影線を 30 分ごと';
/**
 * 日影図の描き方（規制値のプリセット・30 分ごとの時刻日影線）。北海道のプリセットは真太陽時 9〜15 時、ほかは 8〜16 時
 */
export function diagramOptions(regulationId: string, halfHour: boolean): ShadowDiagramOptions {
  const pre = regulationId ? shadowRegulationPreset(regulationId) : undefined;
  const o: ShadowDiagramOptions = { timeLineIntervalMin: halfHour ? 30 : 60 };
  if (pre) {
    o.regulation = pre;
    o.hours = [...pre.hours] as [number, number];
  } else o.hours = [...SHADOW_REGION_HOURS.general] as [number, number];
  return o;
}
/** 日影図の下に出す等時間日影線の集計（規制の線は「5〜10m の規制」「10m 超の規制」と添える） */
export function diagramSummaryText(summary: ShadowDiagramSummary[]): string {
  return summary
    .map((s) => `${s.hour}時間日影${s.role === 'limitNear' ? '（5〜10m の規制）' : s.role === 'limitFar' ? '（10m 超の規制）' : ''}: 敷地境界から最大 約${s.maxDist.toFixed(1)}m`)
    .join('／');
}

// ---------------------------------------------------------------- 想定の家（未建築の隣家）（文言・向き・敷地の隣の区画の純粋な部分）
// 分譲地などで隣の家がまだ建っていないときに「建った想定」で置く仮の建物。形・区画の計算は src/sun/plannedHouse.ts、
// 3D・影・解析への出し入れは SunContext（addPlanned など）。ここは日照ステップの操作と文言

export const PLANNED_BLOCK_TITLE = '想定の家（未建築の隣家）';
export const PLANNED_MODE_LABEL = '＋ 想定の家を置く';
export const PLANNED_MODE_ARMED = '航空写真の上で、想定の家を置く所をクリックしてください（続けて置けます。もう一度押すと終了・Esc でも終了）';
export const PLANNED_MODE_GUIDE = 'クリックした所に、選んだ形の想定の家を計画の建物と平行に置きます（続けて置けます）。置いた家をクリックすると大きさ・向き・高さ・屋根を直せます（選んだ家はドラッグで移動、R / Shift+R で 90° 回転、Delete で削除）';
export const PLANNED_INCLUDE_LABEL = '想定の建物を含める（影・解析）';
export const PLANNED_SIDES_BUTTON = '敷地の隣に想定の家';
export const PLANNED_EDITOR_HINT = '選んだ家はドラッグで移動・R / Shift+R で 90° 回転・Delete で削除・Esc で閉じる';
export const PLANNED_ENABLED_ON_MSG = '「想定の建物を含める」をオンにしました（置いた家は影・解析に入ります）';
export const PLANNED_NO_SIDES_MSG = '想定の家を置く側（北側・南側など）を選んでください';
/** 敷地の隣に並べた区画の破線の色（航空写真の上で見える明るい青） */
export const PLANNED_LOT_COLOR = '#8cc8ff';
/** クリックで置ける建物の中心からの距離 (m)（航空写真の範囲 220 m の外・空をクリックしたときは置かない） */
export const PLANNED_MAX_DIST = 400;
/** 一覧の見出し */
export function plannedListTitle(n: number): string {
  return `置いた想定の家（${n} 棟）`;
}

/** 図面の辺（ワールドの XZ。図面の上 = −Z） */
export const PLAN_SIDES: readonly PlanSide[] = ['top', 'right', 'bottom', 'left'];
const SIDE_VEC: Readonly<Record<PlanSide, { x: number; z: number }>> = { top: { x: 0, z: -1 }, right: { x: 1, z: 0 }, bottom: { x: 0, z: 1 }, left: { x: -1, z: 0 } };
const OPPOSITE_SIDE: Readonly<Record<PlanSide, PlanSide>> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
/** 区画の 4 隅（図面の左上・右上・右下・左下）の辺の番号: 0 = 上、1 = 右、2 = 下、3 = 左 */
const SIDE_EDGE: Readonly<Record<PlanSide, number>> = { top: 0, right: 1, bottom: 2, left: 3 };
const DIR8_NAMES = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
/** 幅員が分からない道路の幅 (m)。外構の道路と同じ */
export const DEFAULT_ROAD_WIDTH = 6;

/** ワールド XZ の向き (dx, dz) の方位（真北から時計回り, 度, [0, 360)）。SunContext.fromWorld と同じ北の取り方 */
export function worldBearingDeg(dx: number, dz: number, northAngleDeg: number): number {
  const a = (northAngleDeg * Math.PI) / 180;
  const e = dx * Math.cos(a) + dz * Math.sin(a);
  const n = dx * Math.sin(a) - dz * Math.cos(a);
  const deg = (Math.atan2(e, n) * 180) / Math.PI;
  return ((Math.round(deg * 1e6) / 1e6) % 360 + 360) % 360;
}

/** 図面の辺 → 8 方位の名前（北・南東など） */
export function planSideCompass(side: PlanSide, northAngleDeg: number): string {
  const v = SIDE_VEC[side];
  return DIR8_NAMES[Math.round(worldBearingDeg(v.x, v.z, northAngleDeg) / 45) % 8];
}

/**
 * 計画の建物と平行に置く向き（PlannedHouse.rotDeg）: 建物（PDF の外形の箱）の長手の方位に棟（width の軸）を合わせる。[0, 180)
 */
export function plannedRotForPlan(sizeX: number, sizeZ: number, northAngleDeg: number): number {
  const b = sizeX >= sizeZ ? worldBearingDeg(1, 0, northAngleDeg) : worldBearingDeg(0, 1, northAngleDeg);
  const r = b % 180;
  return r >= 180 - 1e-9 ? 0 : r;
}

/** 敷地の接道（区画の向きを決める） */
export interface LotRoads {
  /** 主な接道の辺（外構の道路 = viewer.state.site.roadDir の側） */
  primary: PlanSide;
  /** 道路に面する辺と幅員 (m) */
  widths: Partial<Record<PlanSide, number>>;
}

/** 外向きの向き（viewer.state.site.roadDir。軸に丸めたもの）→ 図面の辺 */
export function sideOfDir(d: { x: number; z: number }): PlanSide {
  return Math.abs(d.x) > Math.abs(d.z) ? (d.x > 0 ? 'right' : 'left') : d.z < 0 ? 'top' : 'bottom';
}

/**
 * 図面の接道（state.model.site.roads。分からなければ空）と外構の道路の向き（roadDir）から、区画に使う道路。
 * 幅員は図面の値（3〜20 m に丸める）、無ければ 6 m。外構で道路を敷いた側（roadDir）はいつも道路に含める
 */
export function lotRoads(roads: readonly { side: PlanSide; widthMm?: number }[] | null | undefined, roadDir: { x: number; z: number }): LotRoads {
  const w = (mm?: number) => (typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? Math.max(3, Math.min(20, mm / 1000)) : DEFAULT_ROAD_WIDTH);
  const widths: Partial<Record<PlanSide, number>> = {};
  for (const r of roads ?? []) if (PLAN_SIDES.includes(r.side)) widths[r.side] = Math.max(widths[r.side] ?? 0, w(r.widthMm));
  const primary = sideOfDir(roadDir);
  if (widths[primary] == null) widths[primary] = w(roads?.[0]?.widthMm);
  return { primary, widths };
}

/** 道路から建物を向いたときの辺の呼び名: 道路／裏／右隣／左隣 */
export type LotRelation = '道路' | '裏' | '右隣' | '左隣';
export function lotSideRelation(side: PlanSide, roads: LotRoads): LotRelation {
  if (roads.widths[side] != null) return '道路';
  if (side === OPPOSITE_SIDE[roads.primary]) return '裏';
  // 道路に立って建物を向く向き f = −p。上から見て（x 右・z 下）f の右手は (−f.z, f.x) = (p.z, −p.x)
  const p = SIDE_VEC[roads.primary];
  const s = SIDE_VEC[side];
  return s.x * p.z - s.z * p.x > 0 ? '右隣' : '左隣';
}

/** 辺の選択肢の名前（例 '北側（裏）'・'南側（道路の向かい）'） */
export function lotSideLabel(side: PlanSide, roads: LotRoads, northAngleDeg: number): string {
  const rel = lotSideRelation(side, roads);
  return `${planSideCompass(side, northAngleDeg)}側（${rel === '道路' ? '道路の向かい' : rel}）`;
}

/** 既定で選ぶ辺: 道路ではない辺（左右の隣・裏） */
export function defaultLotSides(roads: LotRoads): PlanSide[] {
  return PLAN_SIDES.filter((s) => roads.widths[s] == null);
}

/** 敷地の長方形（ワールド。y はワールドの z。viewer.state.site と同じ形） */
export interface SiteRectWorld {
  min: { x: number; y: number };
  max: { x: number; y: number };
}

/** 敷地の隣の区画 */
export interface SideLot {
  side: PlanSide;
  /** 道路の向かいの区画（道路の幅だけ離す） */
  acrossRoad: boolean;
  /** 区画の 4 隅（ワールド XZ）: 図面の左上・右上・右下・左下（辺 0 = 上・1 = 右・2 = 下・3 = 左） */
  corners: { x: number; z: number }[];
  /** その区画の道路側の辺（houseInLot の frontEdgeIndex） */
  frontEdge: number;
}

/**
 * 敷地（長方形）の隣に、同じ大きさの区画を選んだ辺の側に並べる（分譲地の区画の想定）。
 * 道路の辺は道路の幅だけ離した向かいの区画。区画の道路側の辺: 向かいの区画は敷地を向く辺、左右の隣は敷地と同じ道路の側、
 * 裏は背中合わせ（遠い側）
 */
export function siteSideLots(site: SiteRectWorld, sides: readonly PlanSide[], roads: LotRoads): SideLot[] {
  const w = site.max.x - site.min.x;
  const d = site.max.y - site.min.y;
  if (!(w > 0 && d > 0)) return [];
  const out: SideLot[] = [];
  for (const side of PLAN_SIDES) {
    if (!sides.includes(side)) continue;
    const road = roads.widths[side];
    const gap = road ?? 0;
    const v = SIDE_VEC[side];
    const dx = v.x * (w + gap);
    const dz = v.z * (d + gap);
    const x0 = site.min.x + dx;
    const x1 = site.max.x + dx;
    const z0 = site.min.y + dz;
    const z1 = site.max.y + dz;
    const front: PlanSide = road != null ? OPPOSITE_SIDE[side] : roads.primary === OPPOSITE_SIDE[side] ? side : roads.primary;
    out.push({
      side,
      acrossRoad: road != null,
      corners: [
        { x: x0, z: z0 },
        { x: x1, z: z0 },
        { x: x1, z: z1 },
        { x: x0, z: z1 },
      ],
      frontEdge: SIDE_EDGE[front],
    });
  }
  return out;
}

/** 敷地の隣の想定の家の名前（例 '北隣の想定の家'・'南向かいの想定の家'） */
export function sideLotLabel(lot: Pick<SideLot, 'side' | 'acrossRoad'>, northAngleDeg: number): string {
  return `${planSideCompass(lot.side, northAngleDeg)}${lot.acrossRoad ? '向かい' : '隣'}の${PLANNED_DEFAULT_LABEL}`;
}

const m1 = (v: number) => v.toFixed(1);
/** 一覧・案内の形の説明（例 '切妻・9.1×7.3 m・軒 6.0 m・最高 8.5 m'） */
export function plannedSummary(p: Pick<PlannedHouse, 'roof' | 'width' | 'depth' | 'eaveHeight' | 'ridgeHeight'>): string {
  const hgt = p.roof === 'flat' ? `高さ ${m1(p.ridgeHeight)} m` : `軒 ${m1(p.eaveHeight)} m・最高 ${m1(p.ridgeHeight)} m`;
  return `${ROOF_LABEL[p.roof]}・${m1(p.width)}×${m1(p.depth)} m・${hgt}`;
}

/** プリセットの選択肢の名前（例 '2 階建て（切妻） 9.1×7.3 m・高さ 8.5 m'） */
export function plannedPresetOption(id: PlannedPresetId): string {
  const p = plannedPreset(id);
  return `${p.label} ${p.width}×${p.depth} m・高さ ${p.ridgeHeight} m`;
}

/** プリセットに替える値（位置・向き・名前はそのまま） */
export function presetPatch(id: PlannedPresetId): Partial<PlannedHouse> {
  const p = plannedPreset(id);
  return { width: p.width, depth: p.depth, eaveHeight: p.eaveHeight, ridgeHeight: p.ridgeHeight, roof: p.roof, preset: p.id };
}

/** 陸屋根から勾配屋根にするときに軒から上げる棟の高さ (m) */
export const ROOF_RISE: Readonly<Record<RoofType, number>> = { gable: 2.5, hip: 2.0, shed: 2.0, flat: 0 };
/** 屋根の形を替える値: 棟 = 軒（陸屋根だった家）を勾配屋根にするときは棟を軒 + ROOF_RISE に上げる（そのままでは平らに見える） */
export function roofPatch(cur: Pick<PlannedHouse, 'eaveHeight' | 'ridgeHeight'>, roof: RoofType): Partial<PlannedHouse> {
  if (roof !== 'flat' && cur.ridgeHeight <= cur.eaveHeight + 0.05) return { roof, ridgeHeight: cur.eaveHeight + ROOF_RISE[roof] };
  return { roof };
}

/** 向きを d 度回す（R = +90 = 上から見て時計回り、Shift+R = −90）。[0, 360) */
export function rotatedDeg(rot: number, d: number): number {
  const r = (((rot + d) % 360) + 360) % 360;
  return r >= 360 - 1e-9 ? 0 : r;
}

/** 複製: 棟の向き（width の軸）に 幅 + gap だけずらした同じ家（分譲地の並び。id は付けない） */
export function duplicatePlanned(p: PlannedHouse, gap = 1): Partial<PlannedHouse> {
  const { u } = plannedAxes(p.rotDeg);
  const s = p.width + gap;
  const { id: _id, ...rest } = p;
  return { ...rest, ce: p.ce + u.e * s, cn: p.cn + u.n * s };
}

/** 数字の欄の値（全角の数字・空白も読む）。読めなければ null */
export function parseFieldNumber(text: string): number | null {
  const t = text.normalize('NFKC').trim();
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** 建設地の位置・向きを変えたときに、待ち受け中の 2 点合わせを中止する案内（指した角の座標はワールドなので古くなる） */
const TWO_POINT_ABORT_SITE = '位置・向きを変えたので 2 点合わせを中止しました';
/** 撮影済みの季節比較画像も捨てたときの案内 */
export const IMAGES_CLEARED_MSG = '位置・向き・建物・周辺が変わったので、撮影済みの季節の日当たり比較画像も消しました（プレゼン資料に使うなら撮り直してください）';

/**
 * 建物に依存する解析結果（部屋の日当たり・日影図・撮影済みの季節比較画像）を捨てた state.sun。
 * 画像はその時点の建物・影・航空写真の写りなので、位置・向き・3DS・周辺建物が変わると数字と写真が別の建物になる。
 * hadImages: 画像を消した（案内を出す）
 */
export function clearedSunResults(sun: ProjectState['sun']): { sun: ProjectState['sun']; hadImages: boolean } {
  return { sun: { ...sun, seasons: [], highlights: [], diagramSvg: undefined, images: [], disclosure: undefined }, hadImages: sun.images.length > 0 };
}

/** 注記の行を DOM の段落にする（日照の結果の下に添える） */
function disclosureBox(d: SunDisclosure, target: 'rooms' | 'heatmap'): HTMLElement {
  return h('div', { class: 'sun-disclosure', 'data-target': target }, ...disclosureLines(d, target).map((t) => h('div', null, t)));
}

/** 隠し方・理由の選択（「建物を選んで隠す」のバーと建物の案内で共通。最後に選んだものを覚える） */
const hideChoice: { mode: HideMode; reason: HideReason; note: string } = { mode: 'exclude', reason: 'other', note: '' };
let hideChoiceSeq = 0;
function hideChoiceRecord(): HideRecord {
  return { mode: hideChoice.mode, reason: hideChoice.reason, note: hideChoice.reason === 'other' ? hideChoice.note.trim() : undefined };
}
/**
 * 隠し方（ラジオ）と理由（選択・その他は自由記述）の欄。選んだ値は hideChoice に書く（バーと案内で共有）。
 * sync: 欄を hideChoice に合わせ直す（案内で選び直した後にバーを出すとき）
 */
function hideChoiceUI(): { el: HTMLElement; sync: () => void } {
  const name = `sunnb-mode-${++hideChoiceSeq}`;
  const radios: HTMLInputElement[] = [];
  const modes = h(
    'div',
    { class: 'sunnb-modes', role: 'radiogroup', 'aria-label': '隠し方' },
    ...HIDE_MODES.map((m) => {
      const r = h('input', { type: 'radio', name, value: m, checked: hideChoice.mode === m }) as HTMLInputElement;
      r.addEventListener('change', () => {
        if (r.checked) hideChoice.mode = m;
      });
      radios.push(r);
      return h('label', { class: `sunnb-radio ${m}`, title: HIDE_MODE_HINT[m] }, r, HIDE_MODE_NAME[m]);
    }),
  );
  const reasonSel = h('select', { class: 'sunnb-reason', title: '隠す理由（日影図・資料の注記に入ります）' }, ...HIDE_REASONS.map((r) => h('option', { value: r, selected: hideChoice.reason === r }, hideReasonOption(r)))) as HTMLSelectElement;
  const noteIn = h('input', { type: 'text', class: 'sunnb-note', placeholder: '理由を入力（例: 車庫の屋根）', value: hideChoice.note, maxlength: 200 }) as HTMLInputElement;
  const syncNote = () => (noteIn.style.display = reasonSel.value === 'other' ? '' : 'none');
  reasonSel.addEventListener('change', () => {
    hideChoice.reason = reasonSel.value as HideReason;
    syncNote();
  });
  noteIn.addEventListener('input', () => (hideChoice.note = noteIn.value));
  // 理由の欄で Esc・Enter を押しても 3D の操作（Esc でモード終了）に渡さない
  noteIn.addEventListener('keydown', (e) => e.stopPropagation());
  const sync = () => {
    for (const r of radios) r.checked = r.value === hideChoice.mode;
    reasonSel.value = hideChoice.reason;
    noteIn.value = hideChoice.note;
    syncNote();
  };
  sync();
  return { el: h('div', { class: 'sunnb-choice' }, modes, h('div', { class: 'sunnb-reason-row' }, h('span', null, '理由'), reasonSel, noteIn)), sync };
}

/** 座標で指定した建設地の住所文字列と、その判定（sun/geo に置き、資料・見積の「敷地所在地」の扱いと共通にしている） */
export { coordAddress, isCoordAddress };
/** 「コピー」で書き出す "緯度, 経度"（10 進 5 桁。住所欄にそのまま貼り付けても読める形） */
export function coordClipText(lat: number, lon: number): string {
  return `${formatDeg(lat)}, ${formatDeg(lon)}`;
}
/** 読み取れなかったときの案内 */
export const COORD_PARSE_ERROR = '緯度・経度を読み取れませんでした。10 進（35.21058）か度分秒（35°12′38.1″）で、日本国内の座標を入力してください';
export const COORD_SWAPPED_MSG = '緯度と経度が逆だったので入れ替えました';

/**
 * 緯度・経度の 2 つの欄を読む（経度が空なら緯度欄の 1 行 "緯度, 経度"／Google マップの URL も受ける）。
 * swapped: 欄の生の値と比べて、緯度と経度を取り違えていたので入れ替えた
 */
export function readCoordInput(latText: string, lonText: string): { lat: number; lon: number; swapped: boolean } | null {
  const r = parseLatLonFields(latText, lonText);
  if (!r) return null;
  // 入れ替えの検出: 緯度欄の生の値（1 行入力ならカンマの前半）が、結果の経度のほうに一致していれば逆だった
  let a = latText;
  if (!lonText.normalize('NFKC').trim()) {
    const m = latText.split(/[,，]/);
    if (m.length === 2) a = m[0];
  }
  const rawLat = parseDegrees(a);
  const swapped = rawLat != null && Math.abs(rawLat - r.lat) > 1e-9 && Math.abs(rawLat - r.lon) < 1e-9;
  return { lat: r.lat, lon: r.lon, swapped };
}

export const sunStep: Step = {
  id: 'sun',
  label: '日照シミュレーション',
  short: '日照',
  needsModel: true,
  uses3d: true,
  unmount() {
    cancelAnimationFrame(raf);
    ui.playing = false;
    cleanupKey?.();
    cleanupKey = null;
    document.querySelectorAll('.sun-side').forEach((e) => e.classList.remove('sun-side'));
    cleanupPlace?.();
    cleanupPlace = null;
    cleanupNeighborUI?.();
    cleanupNeighborUI = null;
    // 3DS の表示・PDF の建物の非表示は日照ステップの間だけ（他のステップは PDF の建物のまま）
    extPanel?.dispose();
    extPanel = null;
    sunInside?.dispose();
    sunInside = null;
    cleanupEarth?.();
    cleanupEarth = null;
    if (activeSc) activeSc.onTerrainChange = null;
    activeViewer?.setRealTown(false);
  },
  async mount(ctx) {
    const v = ctx.app.viewer;
    if (state.design.timeOfDay !== 'day') {
      state.design = { ...state.design, timeOfDay: 'day' };
      v.setDesign(state.design);
    }
    v.setCutaway(null);
    // パース用の想像の隣家（景観）は日照には使わない。実在の周辺建物だけで影を見る
    v.setTownVisible(false);
    v.groups.context.visible = true;
    // 実在の街は色付き・薄いかすみで見せる（建物が航空写真に溶けない・遠くまで見える）
    v.setRealTown(true);
    activeViewer = v;
    const sc = getCtx(ctx);
    // 隣家からの視線（周辺建物を取得したときに計算し、資料のページにも載せる）
    const sightBox = h('div', { class: 'check-rows sight' });
    const sightMeta = h('span');
    function refreshSightlines() {
      const model = state.model;
      if (!model) return;
      // 日影の計算に入る建物と同じ扱い（表示だけ隠した建物は入れる・想定の家は有効なときだけ）
      const nbs: NeighborWorld[] = sc.state.neighbors
        .filter((n) => sc.isActive(n) && (!n.hidden || sc.hideModeOf(n) === 'view'))
        .map((n) => ({ ring: n.ring.map((q) => { const w = sc.toWorld(q.e, q.n); return { x: w.x, z: w.z }; }), height: sc.heightOf(n), label: n.planned ? '想定の家' : n.label }));
      const issues = nbs.length ? sightlineCheck(model, nbs) : [];
      state.sun.sightlines = issues;
      clear(sightBox);
      sightMeta.textContent = nbs.length ? (issues.length ? `${issues.filter((i) => i.risk !== 'low').length} 窓` : '気になる窓なし') : '';
      if (!nbs.length) {
        sightBox.appendChild(h('p', { class: 'hint', style: 'margin:6px 12px' }, '「周辺建物を取得」すると、窓ごとに隣家の壁までの距離と高さを見て、覗かれやすい窓を挙げます。'));
        return;
      }
      if (!issues.length) sightBox.appendChild(h('p', { class: 'hint', style: 'margin:6px 12px' }, '10m 以内に正面から向き合う隣家の壁がある窓はありません。'));
      for (const i of issues.slice(0, 12))
        sightBox.appendChild(
          h(
            'div',
            { class: `check-row long ${i.risk === 'high' ? 'ng' : i.risk === 'mid' ? 'info' : 'ok'}` },
            h('span', { class: 'ic' }, i.risk === 'high' ? '●' : i.risk === 'mid' ? '◐' : '○'),
            h('span', { class: 'lb' }, `${floorName(i.level)} ${i.facing}`),
            h('span', { class: 'dt' }, h('b', null, `${i.roomName}の${i.kind === 'sliding' ? '掃き出し窓' : '窓'}`), ` 隣家の壁まで ${i.dist} m（高さ ${i.neighborHeight} m${i.fromAbove ? '・上から見下ろされる' : ''}）`, h('br'), h('span', { style: 'color:#666' }, i.advice)),
          ),
        );
    }
    sc.year = ui.year;
    sc.buildSunPath();
    sc.buildNeighbors();
    // 保存した案件を開いたとき（周辺建物はある・街路はまだ）は裏で街路を取る（loadStreets は下で定義。開いた次のコマで）
    const streetsOnOpen = sc.state.neighbors.some((b) => !b.planned) && !sc.hasStreets();

    // ---- 表示の更新 ----
    const badge = h('div', { class: 'sun-badge', style: 'pointer-events:auto' });
    const timeEl = h('div', { class: 'time' });
    const subEl = h('div', { class: 'sub' });
    const slider = h('input', { type: 'range', min: 4, max: 20, step: 1 / 60, value: ui.hour }) as HTMLInputElement;
    let lastEnv = 0;
    const apply = (envNow = false) => {
      const ge = v.userData.googleEarth as GoogleEarthLayer | undefined;
      if (ge?.active) {
        const o = sc.toWorld(0, 0);
        const { lat, lon } = siteLatLon(state.site);
        ge.setFrame({ lat, lon, origin: o, east: sc.toWorld(1, 0).sub(o).normalize(), north: sc.toWorld(0, 1).sub(o).normalize() });
        // 隠した建物（敷地内の既存建物を含む）は実写からも消す（足元を押しつぶす）
        ge.setErase(sc.earthEraseList());
        // 消した所に航空写真をかぶせる（読み込んであれば）
        ge.setCover(v.userData.earthEraseCover === false ? null : sc.earthCover());
      }
      const d = sunDay();
      const sp = sunPosition(localDate(ui.year, ui.month, ui.day, ui.hour), d.lat, d.lon);
      const dir = sunDirectionWorld(sp.azimuth, sp.elevation, d.northAngleDeg);
      const now = performance.now();
      const env = envNow || now - lastEnv > 400;
      if (env) lastEnv = now;
      // 遠くの山並み（地形 ±10 km の地平線）の陰: 太陽は出ているが敷地には届かない → 直射を消して空の光だけにする（印は本当の位置に出す）
      const behindHill = sc.terrainActive && sunBehindHorizon(sc.terrain?.horizon, sp.azimuth, sp.elevation);
      v.setSunDirection(behindHill ? dir.clone().setY(-0.02).normalize() : dir, env);
      sc.updateSunMarker(dir);
      sunInside?.sync();
      const rs = sunriseSunset(ui.year, ui.month, ui.day, d.lat, d.lon);
      timeEl.textContent = formatHM(ui.hour);
      subEl.textContent = `${ui.month}月${ui.day}日`;
      const dirName = (az: number) => ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(az / 45) % 8];
      clear(badge);
      badge.append(
        h('div', null, h('b', null, `${ui.month}月${ui.day}日 ${formatHM(ui.hour)}`)),
        h('div', null, sp.elevation > 0 ? `太陽高度 ${sp.elevation.toFixed(1)}°／方位 ${dirName(sp.azimuth)}（${sp.azimuth.toFixed(0)}°）${behindHill ? '　山の陰（遠くの地形に遮られています）' : ''}` : '日没後・日の出前'),
        h('div', { style: 'color:#8b9098' }, `日の出 ${formatHM(rs.sunrise)}／南中 ${formatHM(rs.noon)}／日の入 ${formatHM(rs.sunset)}`),
        h('div', { style: 'color:#8b9098' }, `昼の長さ ${formatHM(rs.sunset - rs.sunrise).replace(':', '時間')}分`),
      );
      slider.value = String(ui.hour);
    };

    // ---- ステージ: 時刻バー ----
    const playBtn = h('button', { class: 'play', title: '再生' }, '▶');
    const chips = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' });
    const renderChips = () => {
      clear(chips);
      const today = new Date();
      const opts = [...keyDates(ui.year).map((k) => ({ label: k.label, m: k.month, d: k.day })), { label: '今日', m: today.getMonth() + 1, d: today.getDate() }];
      for (const o of opts)
        chips.appendChild(
          h(
            'button',
            {
              class: `chip ${ui.month === o.m && ui.day === o.d ? 'on' : ''}`,
              onclick: () => {
                ui.month = o.m;
                ui.day = o.d;
                renderChips();
                apply(true);
              },
            },
            o.label,
          ),
        );
      chips.appendChild(
        h('input', {
          type: 'date',
          value: `${ui.year}-${String(ui.month).padStart(2, '0')}-${String(ui.day).padStart(2, '0')}`,
          style: 'background:transparent;color:#fff;border:1px solid #50555d;border-radius:999px;padding:3px 10px',
          onchange: (e: Event) => {
            const [y, m, d] = (e.target as HTMLInputElement).value.split('-').map(Number);
            if (!y) return;
            ui.year = y;
            ui.month = m;
            ui.day = d;
            renderChips();
            apply(true);
          },
        }),
      );
    };
    renderChips();
    slider.addEventListener('input', () => {
      ui.hour = +slider.value;
      apply();
    });
    slider.addEventListener('change', () => apply(true));
    const speedSel = h('select', { style: 'background:#2a2d31;color:#fff;border:1px solid #50555d;border-radius:6px;padding:3px' }, h('option', { value: 0.5 }, '0.5x'), h('option', { value: 1, selected: true }, '1x'), h('option', { value: 2 }, '2x'), h('option', { value: 4 }, '4x')) as HTMLSelectElement;
    speedSel.addEventListener('change', () => (ui.speed = +speedSel.value));
    let lastT = 0;
    const tick = (t: number) => {
      if (!ui.playing) return;
      const dt = lastT ? (t - lastT) / 1000 : 0;
      lastT = t;
      ui.hour += dt * 0.9 * ui.speed; // 1秒で約54分
      const d = sunDay();
      const rs = sunriseSunset(ui.year, ui.month, ui.day, d.lat, d.lon);
      if (ui.hour > rs.sunset + 0.3) ui.hour = rs.sunrise - 0.3;
      apply();
      raf = requestAnimationFrame(tick);
    };
    playBtn.addEventListener('click', () => {
      ui.playing = !ui.playing;
      playBtn.textContent = ui.playing ? '❚❚' : '▶';
      lastT = 0;
      if (ui.playing) raf = requestAnimationFrame(tick);
      else apply(true);
    });
    // ---- 日影のタイムラプス動画（日の出〜日の入を 1 本に。今の視点のまま、時計を焼き込む） ----
    // 見る人（お客様）: 「冬至の 1 日、影がどう動くか」が 12 秒で分かる。体験リンクの「動画」と資料に入る
    const recordTimelapse = async (seasons = false) => {
      if (!v.state) return;
      const d = sunDay();
      const rs = sunriseSunset(ui.year, ui.month, ui.day, d.lat, d.lon);
      // 4 季節並べは同じ時計で比べる（6:00〜18:00）。単日は日の出〜日の入
      const from = seasons ? 6 : Math.max(4, rs.sunrise + 0.25);
      const to = seasons ? 18 : Math.min(20, rs.sunset - 0.25);
      const month0 = ui.month;
      const day0 = ui.day;
      const wasPlaying = ui.playing;
      ui.playing = false;
      playBtn.textContent = '▶';
      const hour0 = ui.hour;
      const pm = progressModal(seasons ? '4 季節の日影の動画を書き出しています' : `${ui.month}月${ui.day}日の日影の動画を書き出しています`, true);
      const wasPath = sc.state.showSunPath;
      // 太陽の軌道と時刻の札は動画では消す（影だけを見せる）
      sc.state.showSunPath = false;
      sc.buildSunPath();
      sc.updateSunMarker(new THREE.Vector3(0, 1, 0));
      const view = { pos: v.camera.position.clone(), target: v.controls.target.clone() };
      const wasMode = v.viewMode;
      v.setViewMode('finish');
      try {
        // 検証用（E2E）: __timelapseFast を立てると短く・粗く書き出す
        const fast = !!(globalThis as { __timelapseFast?: boolean }).__timelapseFast;
        const duration = fast ? 2 : seasons ? 16 : 12;
        const base = sunTimelapseProgram(v.state.meta, from, to, duration, view);
        // 画角は今の画面と同じに（動画と画面で見え方が変わらないように）
        const fov = v.camera.fov;
        const program = { ...base, sample: (t: number) => ({ ...base.sample(t), fov }) };
        const title = seasons ? `${state.customer ? `${state.customer} ` : ''}4 季節の日影（冬至・春分・夏至・秋分）` : `${state.customer ? `${state.customer} ` : ''}${ui.month}月${ui.day}日の日影`;
        // 4 季節: 1 コマごとに 4 回描いて 2×2 に並べる（左上 冬至・右上 春分・左下 夏至・右下 秋分）
        const tiles = keyDates(ui.year).filter((k) => /冬至|春分|夏至|秋分/.test(k.label));
        const order = ['冬至', '春分', '夏至', '秋分'];
        tiles.sort((a, b) => order.findIndex((o) => a.label.includes(o)) - order.findIndex((o) => b.label.includes(o)));
        const W = seasons ? 1920 : 1280;
        const H = seasons ? 1080 : 720;
        let tileSized = false;
        const renderSeasons = (t: number, ctx: CanvasRenderingContext2D, draw: () => HTMLCanvasElement) => {
          const s = program.sample(t);
          if (!tileSized) {
            // 各コマは 4 分の 1 の大きさで描く（1 コマに 4 回描くので、全体の大きさで描くと 4 倍重い）
            v.renderer.setSize(W / 2, H / 2, false);
            v.composer.setSize(W / 2, H / 2);
            v.camera.aspect = W / H;
            tileSized = true;
          }
          v.camera.fov = fov;
          v.camera.position.copy(s.pos);
          v.camera.lookAt(s.target);
          v.camera.updateProjectionMatrix();
          const tw = W / 2;
          const th = H / 2;
          const clock = s.caption ?? '';
          tiles.slice(0, 4).forEach((k, i) => {
            ui.month = k.month;
            ui.day = k.day;
            ui.hour = s.hour ?? from;
            apply(true);
            const img = draw();
            const x = (i % 2) * tw;
            const y = Math.floor(i / 2) * th;
            ctx.drawImage(img, x, y, tw, th);
            // 季節の札
            const fs = Math.round(th * 0.06);
            ctx.font = `600 ${fs}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
            const label = `${k.label}（${k.month}/${k.day}）`;
            const lw = ctx.measureText(label).width;
            ctx.fillStyle = 'rgba(0,0,0,0.45)';
            ctx.beginPath();
            ctx.roundRect(x + fs * 0.6, y + fs * 0.6, lw + fs, fs * 1.6, fs * 0.3);
            ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, x + fs * 1.1, y + fs * 0.6 + fs * 0.8);
          });
          // 仕切り線と時計（中央）
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.fillRect(tw - 1, 0, 2, H);
          ctx.fillRect(0, th - 1, W, 2);
          const cs = Math.round(H * 0.05);
          ctx.font = `600 ${cs}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
          const cw = ctx.measureText(clock).width;
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.beginPath();
          // 時計は下端の中央（各コマの札は左上にあるので、かぶらない）
          ctx.roundRect(W / 2 - cw / 2 - cs * 0.6, H - cs * 2.3, cw + cs * 1.2, cs * 1.8, cs * 0.4);
          ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.textBaseline = 'middle';
          ctx.fillText(clock, W / 2 - cw / 2, H - cs * 1.4);
        };
        const r = await recordProgram(v, program, {
          width: W,
          height: H,
          fps: fast ? 5 : 30,
          title,
          captions: true,
          signal: pm.signal,
          renderFrame: seasons ? renderSeasons : undefined,
          beforeFrame: (_t, s) => {
            if (s.hour != null) {
              ui.hour = s.hour;
              apply(true);
            }
          },
          onProgress: (ratio, prev) => pm.set(ratio, `${Math.round(ratio * 100)}%（${formatHM(from + (to - from) * ratio)}）`, prev),
        });
        const url = URL.createObjectURL(r.blob);
        state.videos.push({ title, url, ext: r.ext });
        download(url, `${title}.${r.ext}`);
        toast('日影の動画を書き出しました。体験リンクの「動画」と資料に入ります', 'ok', 6000);
      } catch (e) {
        if (!isAbortError(e)) toast(`動画を書き出せませんでした: ${(e as Error).message}`, 'error', 7000);
      } finally {
        pm.close();
        sc.state.showSunPath = wasPath;
        sc.buildSunPath();
        v.setViewMode(wasMode);
        v.camera.position.copy(view.pos);
        v.controls.target.copy(view.target);
        v.resize();
        ui.month = month0;
        ui.day = day0;
        ui.hour = hour0;
        renderChips();
        apply(true);
        if (wasPlaying) playBtn.click();
      }
    };
    // ---- 街並みの下絵の動画（周辺建物・航空写真ごと、道路を歩いて → ドローンで街を見下ろす） ----
    // 外部の動画 AI（Kling・Seedance などの video-to-video）に渡す素材。灰色の隣家はそのまま「実在する建物」として実写化される
    const recordStreet = async () => {
      if (!v.state) return;
      const wasPlaying = ui.playing;
      ui.playing = false;
      playBtn.textContent = '▶';
      const fast = !!(globalThis as { __streetFast?: boolean }).__streetFast;
      const W = 1920;
      const H = 1080;
      const fps = fast ? 5 : 24;
      const base = streetProgram(v.state.meta, v.state.site, fast ? 2 : 16);
      const program: CameraProgram = base;
      const pm = progressModal(`街並みの下絵の動画を書き出しています（${Math.round(program.duration)} 秒・${W}×${H}・${fps}fps）`, true);
      const wasPath = sc.state.showSunPath;
      sc.state.showSunPath = false;
      sc.buildSunPath();
      sc.updateSunMarker(new THREE.Vector3(0, 1, 0));
      const view = { pos: v.camera.position.clone(), target: v.controls.target.clone() };
      const wasMode = v.viewMode;
      const wasLabels = v.roomLabelsShown();
      v.setRoomLabels(false);
      v.setViewMode('finish');
      try {
        const r = await recordProgram(v, program, {
          width: W,
          height: H,
          fps,
          captions: false,
          signal: pm.signal,
          onProgress: (ratio, prev) => pm.set(ratio, `${Math.round(ratio * 100)}%`, prev),
        });
        const name = `${state.customer ? `${state.customer}_` : ''}街並み下絵.${r.ext}`;
        download(URL.createObjectURL(r.blob), name);
        const info = sc.baseVideoInfo();
        showBaseVideoDone(
          '街並みの下絵の動画を保存しました',
          name,
          `動画 AI の video-to-video（Kling・Seedance・Runway など。外部の有料サービス）に、この動画と下の説明文を渡すと、周りの建物${info.neighbors ? `（${info.neighbors} 棟）` : ''}と家の位置関係はそのままに、実写風の街並みの映像になります。仕上がった動画は 3D パースの「仕上げ（外部）③」で資料と体験リンクに入ります。`,
          streetVideoPrompt(info),
        );
      } catch (e) {
        if (!isAbortError(e)) toast(`動画を書き出せませんでした: ${(e as Error).message}`, 'error', 7000);
      } finally {
        pm.close();
        sc.state.showSunPath = wasPath;
        sc.buildSunPath();
        v.setRoomLabels(wasLabels);
        v.setViewMode(wasMode);
        v.camera.position.copy(view.pos);
        v.controls.target.copy(view.target);
        v.resize();
        apply(true);
        if (wasPlaying) playBtn.click();
      }
    };
    const movieMenu = () =>
      modal(
        '動画を書き出す',
        h(
          'div',
          null,
          h('p', { class: 'hint', style: 'margin-top:0' }, '日影の動画は今の視点のまま影の動きを動画にします。体験リンクの「動画」と資料に入り、ファイルにも保存します。'),
          h('p', null, h('b', null, 'この日だけ'), `（${ui.month}月${ui.day}日の日の出〜日の入、12 秒・1280×720）`),
          h('p', null, h('b', null, '4 季節を並べる'), '（冬至・春分・夏至・秋分を 2×2 に、同じ時計 6:00〜18:00 で 16 秒・1920×1080。書き出しに 4 倍の時間がかかります）'),
          h('p', null, h('b', null, '街並みの下絵'), '（道路を歩いて家に近づき、ドローンで街ごと見下ろす 16 秒・1920×1080。周辺の建物と航空写真ごと書き出し、動画 AI の video-to-video で実写風にする素材。説明文も出ます）'),
        ),
        [
          { label: 'この日だけ', primary: true, onClick: () => void recordTimelapse(false) },
          { label: '4 季節を並べる', onClick: () => void recordTimelapse(true) },
          { label: '街並みの下絵', onClick: () => void recordStreet() },
          { label: 'やめる' },
        ],
      );
    const movieBtn = h('button', { class: 'chip', title: '動画を書き出す（日影: この日だけ／4 季節、街並みの下絵: 動画 AI 用）', onclick: movieMenu }, '🎬 動画');
    const bar = h(
      'div',
      { class: 'overlay-bar', style: 'pointer-events:auto' },
      playBtn,
      h('div', null, timeEl, subEl),
      slider,
      speedSel,
      movieBtn,
      h('div', { style: 'flex-basis:100%;height:0' }),
      chips,
    );
    // 視点
    const c = v.state!.meta.bbox.getCenter(new THREE.Vector3());
    const size = v.state!.meta.bbox.getSize(new THREE.Vector3());
    const R = Math.max(size.x, size.z);
    sunInside?.dispose();
    sunInside = createSunInside(v);
    const views = h(
      'div',
      { class: 'view-tools', style: 'pointer-events:auto' },
      h('button', { class: 'btn', onclick: () => v.flyTo({ pos: c.clone().add(new THREE.Vector3(R * 1.6, R * 1.7, R * 2.1)), target: c.clone().setY(1), fov: 45 }) }, '鳥瞰'),
      h('button', { class: 'btn', onclick: () => v.flyTo({ pos: c.clone().add(new THREE.Vector3(0.01, R * 4.2, 0.02)), target: c.clone(), fov: 40 }) }, '真上から'),
      h('button', { class: 'btn', onclick: () => v.flyTo({ pos: c.clone().add(new THREE.Vector3(R * 3.5, R * 2.2, R * 4.5)), target: c.clone(), fov: 45 }) }, '広域'),
      ...v.shots().filter((s) => s.kind === 'interior').slice(0, 5).map((s) => h('button', { class: 'btn', onclick: () => v.flyTo(s.view) }, s.title.replace(/内観パース|[（）]/g, ''))),
    );
    const attribution = h('div', { class: 'attribution' });
    ctx.stage.append(views, sunInside.el, badge, bar, attribution);
    if (!v.userData.sunViewed) {
      v.userData.sunViewed = true;
      v.applyView({ pos: c.clone().add(new THREE.Vector3(26, 30, 38)), target: c.clone().setY(2), fov: 45 });
    }
    apply(true);

    // ---- サイドパネル ----
    const side = ctx.side;
    side.append(h('h2', null, '日照シミュレーション'));

    // 敷地
    // Google の API キー（住所の番地検索・Google 実写 3D）は「Google の API キー」の欄で 1 か所に入れる
    const googleKeyInput = { get value() { return getGoogleKey(); } };
    const addr = h('input', { type: 'text', placeholder: '例: 愛知県小牧市小牧4-213（番地まで。Google マップの URL や緯度,経度でも可）', value: state.site.address.includes('（仮）') || isCoordAddress(state.site.address) ? '' : state.site.address }) as HTMLInputElement;
    const results = h('div');
    const locEl = h('div', { class: 'hint' });
    // 座標で指定（緯度・経度）: 欄は入力中でなければ今のピンの位置（基準点 + ずらし量）を 10 進で表示し、下に度分秒とコピー
    // Google マップで地点を右クリック → 座標をクリックすると「35.21058, 136.93831」がコピーされる。それを 1 欄にそのまま貼る
    const coordIn = h('input', { type: 'text', placeholder: '35.21058, 136.93831（Google マップの座標をそのまま貼り付け）', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;
    const dmsEl = h('span', { class: 'hint', style: 'margin-top:0' });
    const showCoords = (force = false) => {
      const { lat, lon } = siteLatLon(state.site);
      const focused = document.activeElement;
      if (force || focused !== coordIn) coordIn.value = coordClipText(lat, lon);
      dmsEl.textContent = `度分秒: ${formatDms(lat, 'lat')} ${formatDms(lon, 'lon')}`;
    };
    const showLoc = () => {
      const { lat, lon } = siteLatLon(state.site);
      locEl.textContent = isCoordAddress(state.site.address) ? `建設地: 緯度 ${lat.toFixed(5)}／経度 ${lon.toFixed(5)}` : `建設地: ${state.site.address}（${lat.toFixed(5)}, ${lon.toFixed(5)}）`;
      showCoords();
    };
    showLoc();
    const surroundingsDeps: SurroundingsDeps = {
      aerialLoaded: () => sc.state.aerialLoaded,
      hasAutoNeighbors: () => sc.state.neighbors.some((n) => n.source !== 'manual'),
      lastSource: () => sc.lastSource,
      rebuild: () => {
        sc.state.site = state.site;
        sc.buildSunPath();
        apply(true);
      },
      loadAerial: () => loadAerial(),
      loadNeighbors: (src) => loadNeighbors(src),
      terrainOn: () => sc.state.showTerrain,
      loadTerrain: () => loadTerrain(),
    };
    /** 微調整・敷地をクリック・2 点合わせの後の読み直し（周辺建物は自動取得の建物があるときだけ取り直す） */
    const reloadContext = () => reloadSurroundings(surroundingsDeps, 'adjust');
    // 建物に依存する解析結果（部屋の日当たり・日影図・日照時間マップ・撮影済みの季節比較画像）を捨てる。
    // 位置・方位・3DS・周辺建物が変わった後に古い結果（プレゼン資料にも使われる state.sun）が残らないようにする。実体は解析セクションの後で入れる
    let invalidateResults: () => void = () => {};
    // 「建物を選んで隠す」を終える・建物の案内を閉じる（実体は周辺環境のセクションで入れる。敷地をクリック・2 点合わせと同時に効かせない）
    let stopNeighborUI: () => void = () => {};
    // 建設地を新しい地点にする（住所検索の結果・座標の直接指定で共通）: 待ち受け中の 2 点合わせを中止し、前の地点の解析結果を捨て、
    // 航空写真・周辺建物を読み込んで、建物と周りが見渡せる広域の視点へ
    const setSite = async (lat: number, lon: number, address: string) => {
      extPanel?.cancelTwoPoint(TWO_POINT_ABORT_SITE);
      state.site = { lat, lon, address, offsetE: 0, offsetN: 0 };
      clear(results);
      showLoc();
      invalidateResults();
      // 航空写真と周辺建物を 1 回ずつ読み直す（reloadContext と重ねて周辺建物の取得を 2 回走らせない）
      await reloadSurroundings(surroundingsDeps, 'newSite');
      v.flyTo({ pos: c.clone().add(new THREE.Vector3(R * 3.5, R * 2.2, R * 4.5)), target: c.clone(), fov: 45 });
    };
    const search = async () => {
      if (!addr.value.trim()) return;
      clear(results);
      results.appendChild(h('p', { class: 'hint' }, '検索中…（番地の照合に数秒かかることがあります）'));
      try {
        const rs = await geocode(addr.value.trim(), { googleKey: googleKeyInput.value.trim() || undefined });
        clear(results);
        if (!rs.length) {
          results.appendChild(h('p', { class: 'hint' }, '見つかりませんでした'));
          return;
        }
        for (const r of rs.slice(0, 6))
          results.appendChild(
            h(
              'button',
              {
                class: 'btn sm block',
                style: 'justify-content:flex-start;margin:3px 0',
                onclick: async () => {
                  if (r.precision === 'town' || r.precision === 'chome')
                    toast('番地までは特定できませんでした。「航空写真の上で敷地をクリック」で建物の位置を合わせてください', 'info', 8000);
                  await setSite(r.lat, r.lon, r.title);
                },
              },
              h('span', null, r.title, ' ', h('span', { class: 'hint', style: 'margin-left:6px' }, PRECISION_LABEL[r.precision])),
            ),
          );
      } catch (e) {
        clear(results);
        toast((e as Error).message, 'error');
      }
    };
    addr.addEventListener('keydown', (e) => e.key === 'Enter' && search());
    // 座標で指定: 2 つの欄（または緯度欄だけに "緯度, 経度" の 1 行／Google マップの URL）を読んで、その地点を建設地にする
    const applyCoords = async () => {
      const r = readCoordInput(coordIn.value, '');
      if (!r) {
        toast(COORD_PARSE_ERROR, 'error', 8000);
        return;
      }
      if (r.swapped) toast(COORD_SWAPPED_MSG, 'info');
      await setSite(r.lat, r.lon, coordAddress(r.lat, r.lon));
      showCoords(true);
    };
    const onCoordKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      void applyCoords();
    };
    coordIn.addEventListener('keydown', onCoordKey);
    // 貼り付けたらそのまま建設地にする（読めない文字列ならエラーを出して欄はそのまま）
    coordIn.addEventListener('paste', () => setTimeout(() => readCoordInput(coordIn.value, '') && void applyCoords(), 0));
    const copyCoords = async () => {
      const { lat, lon } = siteLatLon(state.site);
      const text = coordClipText(lat, lon);
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(text);
        toast('座標をコピーしました', 'ok');
      } catch {
        toast(`コピーできませんでした。座標: ${text}`, 'info', 8000);
      }
    };
    const coordBlock = h(
      'div',
      { style: 'margin:10px 0 4px' },
      field('または 緯度, 経度（Google マップの座標を貼り付け）', coordIn),
      h('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px' }, h('button', { class: 'btn sm', onclick: applyCoords }, 'この座標にする'), dmsEl, h('button', { class: 'btn sm ghost', onclick: copyCoords, title: '今の建設地の座標を「緯度, 経度」の形でコピーします' }, 'コピー')),
      h(
        'details',
        { class: 'hint-fold' },
        h('summary', null, '座標の取り方'),
        h('p', { class: 'hint' }, 'Google マップで建設地を右クリックし、いちばん上の数字（35.21058, 136.93831 のような座標）をクリックするとコピーされます。それを上の欄に貼り付けるだけで建設地になります。Google マップの URL や度分秒（35°12′38.1″）でも読めます。'),
      ),
    );
    const nudge = (de: number, dn: number) => {
      extPanel?.cancelTwoPoint(TWO_POINT_ABORT_SITE);
      state.site = { ...state.site, offsetE: state.site.offsetE + de, offsetN: state.site.offsetN + dn };
      showLoc();
      invalidateResults();
      reloadContext();
    };
    /** 微調整の 1 歩（m）と角度（°）。以前は 2 m・2° 固定で、敷地に合わせ込むには粗すぎた */
    let nudgeStep = 0.5;
    let rotStep = 1;
    // ---- 建物をドラッグで動かす（航空写真の上で、建物をつかんで置き直す） ----
    // 動かすのは site の offset（＝写真・方位のほう）。ドラッグ中は周辺（写真・隣家・道路）のグループをずらして見せ、離したときに確定して取り直す
    let dragging = false;
    let dragStart: { world: THREE.Vector3; en: { e: number; n: number } } | null = null;
    const groundHit = (e: PointerEvent): THREE.Vector3 | null => {
      const r = canvasEl.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const hit = sc.pickAerial(ndc);
      if (hit) return hit;
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndc, v.camera);
      const p = new THREE.Vector3();
      return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null;
    };
    const onDragDown = (e: PointerEvent) => {
      if (!dragging || e.button !== 0) return;
      const hit = groundHit(e);
      if (!hit) return;
      // 建物の近く（外形から 3 m 以内）をつかんだときだけ
      const bb = v.state!.meta.bbox;
      if (hit.x < bb.min.x - 3 || hit.x > bb.max.x + 3 || hit.z < bb.min.z - 3 || hit.z > bb.max.z + 3) return;
      dragStart = { world: hit.clone(), en: sc.fromWorld(hit) };
      v.controls.enabled = false;
      canvasEl.setPointerCapture(e.pointerId);
      e.stopPropagation();
    };
    const onDragMove = (e: PointerEvent) => {
      if (!dragging || !dragStart) return;
      const hit = groundHit(e);
      if (!hit) return;
      // 建物を hit まで動かす ＝ 周辺のほうを逆に動かして見せる
      sc.group.position.set(dragStart.world.x - hit.x, 0, dragStart.world.z - hit.z);
      v.invalidate();
    };
    const onDragUp = (e: PointerEvent) => {
      if (!dragging || !dragStart) return;
      const hit = groundHit(e) ?? dragStart.world;
      const en = sc.fromWorld(hit);
      const d = { e: en.e - dragStart.en.e, n: en.n - dragStart.en.n };
      dragStart = null;
      sc.group.position.set(0, 0, 0);
      v.controls.enabled = true;
      try {
        canvasEl.releasePointerCapture(e.pointerId);
      } catch {
        /* 取得していなければ無視 */
      }
      if (Math.hypot(d.e, d.n) < 0.05) {
        v.invalidate();
        return;
      }
      nudge(d.e, d.n);
      toast(`建物を ${Math.abs(d.n).toFixed(1)} m ${d.n >= 0 ? '北' : '南'}・${Math.abs(d.e).toFixed(1)} m ${d.e >= 0 ? '東' : '西'} へ動かしました`, 'ok');
    };
    const dragBtn = h('button', { class: 'btn sm block', style: 'margin-top:6px', title: '航空写真の上で建物をつかんでドラッグすると、その場所に置き直します（視点の回転は止まります。もう一度押すと終了）' }, '建物をドラッグで動かす') as HTMLButtonElement;
    const setDragging = (on: boolean) => {
      dragging = on;
      dragBtn.classList.toggle('dark', on);
      dragBtn.textContent = on ? '建物をつかんでドラッグ（もう一度押すと終了）' : '建物をドラッグで動かす';
      canvasEl.style.cursor = on ? 'grab' : '';
      if (!on) {
        dragStart = null;
        sc.group.position.set(0, 0, 0);
        v.controls.enabled = true;
      }
    };
    dragBtn.addEventListener('click', () => setDragging(!dragging));
    const rotate = (d: number) => {
      extPanel?.cancelTwoPoint(TWO_POINT_ABORT_SITE);
      state.model!.northAngleDeg = normDeg180(state.model!.northAngleDeg + d);
      emit('model');
      ctx.app.ensureScene();
      // PDF の建物を作り直したので、3DS（external）を再同期（影の範囲・隠す設定）
      extPanel?.afterModelRebuilt();
      sc.buildSunPath();
      sc.buildNeighbors();
      sc.rebuildStreets();
      if (sc.state.aerialLoaded) loadAerial();
      invalidateResults();
      apply(true);
    };
    // 航空写真をクリックして、建物を実際の敷地の位置に置く（住所検索は町・丁目の代表点になることが多いため）
    let placing = false;
    const placeBtn = h('button', { class: 'btn sm block', style: 'margin-top:8px' }, '航空写真の上で敷地をクリックして位置を合わせる') as HTMLButtonElement;
    const canvasEl = v.renderer.domElement;
    const setPlacing = (on: boolean) => {
      placing = on;
      placeBtn.classList.toggle('dark', on);
      placeBtn.textContent = on ? '航空写真の上で、建てる敷地をクリックしてください（もう一度押すと中止・Esc でも中止）' : '航空写真の上で敷地をクリックして位置を合わせる';
      canvasEl.style.cursor = on ? 'crosshair' : '';
    };
    // 2 点合わせと同じく、押した所から動かさずに離したときだけ置く（ドラッグで視点を動かしても置かない）。イベントは止めずに OrbitControls にも渡す
    let placeDown: { x: number; y: number } | null = null;
    const onPlaceDown = (e: PointerEvent) => {
      if (!placing || e.button !== 0) return;
      placeDown = { x: e.clientX, y: e.clientY };
    };
    const onPlaceUp = async (e: PointerEvent) => {
      if (!placing || e.button !== 0 || !placeDown) return;
      const down = placeDown;
      placeDown = null;
      if (!isClick(down, { x: e.clientX, y: e.clientY })) return;
      const r = canvasEl.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const hit = sc.pickAerial(ndc);
      if (!hit) {
        toast('航空写真の上をクリックしてください');
        return;
      }
      // stopPropagation はしない: pointerup を止めると OrbitControls（document で pointerup を待つ）がドラッグ状態のまま残り、
      // ボタンを離した後のマウス移動だけで視点が回ってしまう。クリックの判定は isClick で済んでいる
      const d = sc.fromWorld(hit);
      setPlacing(false);
      extPanel?.cancelTwoPoint(TWO_POINT_ABORT_SITE);
      state.site = { ...state.site, offsetE: state.site.offsetE + d.e, offsetN: state.site.offsetN + d.n };
      showLoc();
      invalidateResults();
      await reloadContext();
      v.flyTo({ pos: c.clone().add(new THREE.Vector3(0.01, R * 4.2, 0.02)), target: c.clone(), fov: 40 });
      toast('建物の位置を合わせました（細かいずれは「建物をドラッグで動かす」か下の微調整で）', 'ok');
    };
    // ---- 回転のつまみ（建物のまわりのオレンジの輪。つまみか輪をドラッグして回す。Shift で 15° ずつ） ----
    // 以前は ↺ ↻ のボタン 1 回ごとに 1° 回すだけで、合わせ込むのに何十回も押す必要があった。
    // このツールでは建物は図面のまま動かず、航空写真・方位のほうが回る。ドラッグ中は周辺（sc.group）と視点を一緒に回して、
    // 画面の上では写真が止まって建物が回るように見せ、離したときに方位（northAngleDeg）に確定する
    const gizmo = new THREE.Group();
    gizmo.name = 'rotate-gizmo';
    gizmo.visible = false;
    const gzMat = new THREE.MeshBasicMaterial({ color: '#e5531f', transparent: true, opacity: 0.55, depthTest: false });
    const gzKnobMat = new THREE.MeshBasicMaterial({ color: '#e5531f', depthTest: false });
    const gzR = Math.hypot(size.x, size.z) / 2 + 1.5;
    const gzRing = new THREE.Mesh(new THREE.TorusGeometry(gzR, Math.max(0.12, gzR * 0.012), 8, 120).rotateX(Math.PI / 2), gzMat);
    const gzKnob = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.5, gzR * 0.07), 20, 14), gzKnobMat);
    for (const m of [gzRing, gzKnob]) m.renderOrder = 20;
    gizmo.add(gzRing, gzKnob);
    gizmo.position.set(c.x, v.state!.meta.bbox.min.y + 0.15, c.z);
    // つまみは画面の上での「建物の北」。向き 0 で図面の上（-z）
    gzKnob.position.set(0, 0, -gzR);
    v.scene.add(gizmo);
    const gzPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -gizmo.position.y);
    let gzDrag: { id: number; cam: THREE.Camera; a0: number; deg: number; pos0: THREE.Vector3; tgt0: THREE.Vector3 } | null = null;
    const gzNdc = (e: PointerEvent) => {
      const r = canvasEl.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const gzAngle = (e: PointerEvent, cam: THREE.Camera): number | null => {
      const rc = new THREE.Raycaster();
      rc.setFromCamera(gzNdc(e), cam);
      const p = rc.ray.intersectPlane(gzPlane, new THREE.Vector3());
      return p ? Math.atan2(p.z - gizmo.position.z, p.x - gizmo.position.x) : null;
    };
    const gzHit = (e: PointerEvent) => {
      if (!gizmo.visible) return false;
      const rc = new THREE.Raycaster();
      rc.setFromCamera(gzNdc(e), v.camera);
      if (rc.intersectObject(gzKnob, false).length) return true;
      const p = rc.ray.intersectPlane(gzPlane, new THREE.Vector3());
      if (!p) return false;
      const d = Math.hypot(p.x - gizmo.position.x, p.z - gizmo.position.z);
      return Math.abs(d - gzR) < Math.max(0.5, gzR * 0.07);
    };
    /** 周辺と視点を、建物の中心のまわりに rad（上から見て反時計回りが +）回して見せる */
    const gzPreview = (deg: number) => {
      if (!gzDrag) return;
      const rad = (deg * Math.PI) / 180;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rad);
      const cc = new THREE.Vector3(c.x, 0, c.z);
      sc.group.quaternion.copy(q);
      sc.group.position.copy(cc.clone().sub(cc.clone().applyQuaternion(q)));
      v.camera.position.copy(gzDrag.pos0.clone().sub(cc).applyQuaternion(q).add(cc));
      v.controls.target.copy(gzDrag.tgt0.clone().sub(cc).applyQuaternion(q).add(cc));
      v.camera.lookAt(v.controls.target);
      // つまみ・輪は建物と一緒に止めておく（視点が回るので、画面では建物と一緒に回って見える）
      v.invalidate();
    };
    const gzDown = (e: PointerEvent) => {
      if (e.button !== 0 || placing || !gzHit(e)) return;
      const a0 = gzAngle(e, v.camera);
      if (a0 == null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      v.controls.enabled = false;
      gzDrag = { id: e.pointerId, cam: v.camera.clone(), a0, deg: 0, pos0: v.camera.position.clone(), tgt0: v.controls.target.clone() };
      canvasEl.style.cursor = 'grabbing';
      try {
        canvasEl.setPointerCapture(e.pointerId);
      } catch {
        /* 古い環境 */
      }
    };
    const gzMove = (e: PointerEvent) => {
      if (!gzDrag) {
        if (gizmo.visible && !placing && !dragStart) canvasEl.style.cursor = gzHit(e) ? 'grab' : dragging ? 'grab' : '';
        return;
      }
      if (e.pointerId !== gzDrag.id) return;
      const a = gzAngle(e, gzDrag.cam);
      if (a == null) return;
      // ドラッグの始めの視点で角度を測る（視点も回すので、今の視点で測ると回り続けてしまう）。atan2(z, x) が増える = 上から見て時計回り
      let d = ((a - gzDrag.a0) * 180) / Math.PI;
      d = ((((d + 180) % 360) + 360) % 360) - 180;
      d = e.shiftKey ? Math.round(d / 15) * 15 : Math.round(d * 2) / 2;
      gzDrag.deg = d;
      // 建物を時計回りに d ＝ 写真・方位を反時計回りに d
      gzPreview(d);
      e.stopImmediatePropagation();
    };
    const gzUp = (e: PointerEvent) => {
      if (!gzDrag || e.pointerId !== gzDrag.id) return;
      const d = gzDrag.deg;
      gzDrag = null;
      try {
        canvasEl.releasePointerCapture(e.pointerId);
      } catch {
        /* 既に解放 */
      }
      sc.group.quaternion.identity();
      sc.group.position.set(0, 0, 0);
      v.controls.enabled = true;
      v.controls.update();
      canvasEl.style.cursor = dragging ? 'grab' : '';
      e.stopImmediatePropagation();
      if (Math.abs(d) < 0.25) {
        v.invalidate();
        return;
      }
      // 建物を時計回りに d ＝ 写真・方位を反時計回りに d（rotate の + は写真を時計回り）
      rotate(-d);
      toast(`建物を写真に対して ${Math.abs(d).toFixed(1)}° ${d > 0 ? '時計回り' : '反時計回り'}に回しました（Shift を押しながらで 15° ずつ）`, 'ok');
    };
    const setGizmo = (on: boolean) => {
      gizmo.visible = on;
      v.invalidate();
    };
    cleanupPlace?.();
    canvasEl.addEventListener('pointerdown', gzDown, true);
    canvasEl.addEventListener('pointermove', gzMove, true);
    canvasEl.addEventListener('pointerup', gzUp, true);
    canvasEl.addEventListener('pointerdown', onPlaceDown, true);
    canvasEl.addEventListener('pointerup', onPlaceUp, true);
    canvasEl.addEventListener('pointerdown', onDragDown, true);
    canvasEl.addEventListener('pointermove', onDragMove, true);
    canvasEl.addEventListener('pointerup', onDragUp, true);
    cleanupPlace = () => {
      canvasEl.removeEventListener('pointerdown', onPlaceDown, true);
      canvasEl.removeEventListener('pointerup', onPlaceUp, true);
      canvasEl.removeEventListener('pointerdown', onDragDown, true);
      canvasEl.removeEventListener('pointermove', onDragMove, true);
      canvasEl.removeEventListener('pointerup', onDragUp, true);
      canvasEl.removeEventListener('pointerdown', gzDown, true);
      canvasEl.removeEventListener('pointermove', gzMove, true);
      canvasEl.removeEventListener('pointerup', gzUp, true);
      gizmo.removeFromParent();
      gzRing.geometry.dispose();
      gzKnob.geometry.dispose();
      setDragging(false);
      canvasEl.style.cursor = '';
    };
    const ensureAerial = async () => {
      if (!sc.state.aerialLoaded) await loadAerial();
      return sc.state.aerialLoaded;
    };
    placeBtn.addEventListener('click', async () => {
      if (!(await ensureAerial())) return;
      // 2 点合わせ・建物を選んで隠すと同時に有効にしない（1 クリックが両方に効いてしまう）
      extPanel?.cancelTwoPoint();
      stopNeighborUI();
      setPlacing(!placing);
      if (placing) v.flyTo({ pos: c.clone().add(new THREE.Vector3(0.01, 160, 0.02)), target: c.clone(), fov: 45 });
    });
    // 設計の 3D データ（3DS）で正確な建物にするパネルと 2 点合わせ。
    // setCutaway / setDesign / ensureScene の後に作る（PDF の建物を隠す設定がそれらで戻されないように）
    extPanel?.dispose();
    extPanel = createExternalPanel({
      ctx,
      sc,
      center: c,
      R,
      reloadContext,
      applySun: () => apply(true),
      invalidateResults: () => invalidateResults(),
      showLoc,
      cancelPlacing: () => {
        setPlacing(false);
        stopNeighborUI();
      },
      ensureAerial,
    });
    const keyFold = fold('Google の API キー', { open: false, meta: getGoogleKey() ? '設定済み' : '未設定（任意）', cls: 'sun-key' }, googleKeyPanel());
    cleanupKey?.();
    cleanupKey = onGoogleKeyChange((k) => keyFold.setMeta(k ? '設定済み' : '未設定（任意）'));
    /** 「キーを入れる」から: 欄を開いてそこへ移る */
    const openKeyFold = () => {
      keyFold.open = true;
      (keyFold.querySelector('.gkey') as (HTMLElement & { focusInput?: () => void }) | null)?.focusInput?.();
    };
    side.append(
      fold(
        '建設地',
        { open: true, cls: 'sun-main' },
        h('div', { style: 'display:flex;gap:6px' }, addr, h('button', { class: 'btn dark', onclick: search }, '検索')),
        h('p', { class: 'hint' }, '番地まで出ないときは ', h('button', { class: 'lnk', onclick: openKeyFold }, 'Google の API キー'), ' を入れると正確になります。'),
        results,
        coordBlock,
        locEl,
        h(
          'details',
          {
            class: 'sub-fold',
            ontoggle: (e: Event) => {
              // 開いている間は、建物をつかんで動かせて、オレンジの輪で回せる（ボタンを押してから、の手間をなくす）
              const open = (e.currentTarget as HTMLDetailsElement).open;
              setDragging(open);
              setGizmo(open);
            },
          },
          h('summary', null, '位置・向きを合わせる（建物をつかんで動かす・オレンジの輪で回す）'),
          h('p', { class: 'hint', style: 'margin:4px 0 6px' }, 'この欄を開いている間は、3D の建物をつかんでドラッグで動かせます。建物のまわりのオレンジの輪（つまみ）をドラッグすると回せます（Shift を押しながらで 15° ずつ）。'),
          placeBtn,
          dragBtn,
          ...twoPointBlock(extPanel),
          h('div', { class: 'field-label', style: 'margin-top:10px' }, '微調整（航空写真と方位のほうを動かします）'),
          h(
            'div',
            { class: 'btn-row', style: 'align-items:center' },
            h('span', { class: 'hint keep', style: 'margin:0' }, '1 歩'),
            h(
              'div',
              { class: 'segmented' },
              ...[0.1, 0.5, 2].map((st) => h('button', { class: st === nudgeStep ? 'on' : '', onclick: (e: Event) => { nudgeStep = st; for (const b of (e.currentTarget as HTMLElement).parentElement!.children) b.classList.toggle('on', b === e.currentTarget); } }, `${st} m`)),
            ),
            h(
              'div',
              { class: 'segmented' },
              ...[0.5, 1, 2].map((st) => h('button', { class: st === rotStep ? 'on' : '', onclick: (e: Event) => { rotStep = st; for (const b of (e.currentTarget as HTMLElement).parentElement!.children) b.classList.toggle('on', b === e.currentTarget); } }, `${st}°`)),
            ),
          ),
          h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn sm', title: '建物を実際の敷地で北へ動かします（画面では航空写真が南へずれます）', onclick: () => nudge(0, nudgeStep) }, '北へ'),
            h('button', { class: 'btn sm', title: '建物を実際の敷地で南へ動かします（画面では航空写真が北へずれます）', onclick: () => nudge(0, -nudgeStep) }, '南へ'),
            h('button', { class: 'btn sm', title: '建物を実際の敷地で東へ動かします（画面では航空写真が西へずれます）', onclick: () => nudge(nudgeStep, 0) }, '東へ'),
            h('button', { class: 'btn sm', title: '建物を実際の敷地で西へ動かします（画面では航空写真が東へずれます）', onclick: () => nudge(-nudgeStep, 0) }, '西へ'),
            // 向き: 回るのは航空写真・方位（太陽の通り道・周辺建物）。建物は図面のまま動かないので、写真に対しては建物が逆向きに回って見える
            h('button', { class: 'btn sm', title: '航空写真と方位（太陽の通り道・周辺建物）を上から見て反時計回りに回します。建物は図面のまま動かないので、写真に対して建物は時計回りに回って見えます', onclick: () => rotate(-rotStep) }, '↺'),
            h('button', { class: 'btn sm', title: '航空写真と方位（太陽の通り道・周辺建物）を上から見て時計回りに回します。建物は図面のまま動かないので、写真に対して建物は反時計回りに回って見えます', onclick: () => rotate(rotStep) }, '↻'),
          ),
        ),
      ),
      keyFold,
    );

    // 周辺環境
    /**
     * 地形（国土地理院の標高タイル ±160 m と遠方 ±10 km の地平線）。右パネルの地形の行に進み具合を出し、失敗したら案内して平らな地面で続ける。
     * 前の取得が進行中なら中止して置き換える（建設地の変更・微調整の連打）
     */
    let terrainCurrent: AbortController | null = null;
    const terrainNote = h('div', { class: 'sun-src-notes terrain-note' });
    const renderTerrainNote = (progress?: string) => {
      clear(terrainNote);
      if (progress) {
        terrainNote.appendChild(h('div', { class: 'hint' }, progress));
        return;
      }
      const t = sc.terrain;
      if (!t) {
        if (sc.state.showTerrain) terrainNote.appendChild(h('div', { class: 'hint' }, '地形（標高）はまだ読み込んでいません。建設地を決めて「周辺建物を取得」すると国土地理院の標高データを読み込みます。'));
        return;
      }
      terrainNote.appendChild(h('div', { class: 'src' }, terrainStatusText(t.stats) + (sc.state.showTerrain ? '' : '（今は切っています: 平らな地面として計算）')));
      if (hasRelief(t.stats) && sc.state.showTerrain) {
        // 高台を見る: 家を手前に、いちばん高い所（maxAz の方向）を奥に見る視点へ。戻るは「鳥瞰」などの構図で
        const s = t.stats;
        const toward = s.maxAz;
        terrainNote.appendChild(
          h(
            'div',
            { class: 'btn-row', style: 'margin:4px 0' },
            h(
              'button',
              { class: 'btn sm', title: '家を手前に、高台を奥に見る視点に飛びます（丘の上の建物と影の向きが分かります）', onclick: () => {
                const a = (toward * Math.PI) / 180;
                const dist = Math.max(60, Math.min(160, s.maxDist * 0.45));
                const back = sc.toWorld(-Math.sin(a) * dist, -Math.cos(a) * dist, Math.max(30, s.relMax * 0.9 + 25));
                const tgt = sc.toWorld(Math.sin(a) * s.maxDist * 0.45, Math.cos(a) * s.maxDist * 0.45, Math.max(2, s.relMax * 0.35));
                v.flyTo({ pos: back, target: tgt, fov: 50 });
              } },
              `${terrainDirName(toward)}の高台を見る`,
            ),
            h('button', { class: 'btn sm', title: '高台の上から敷地を見下ろす視点（高台の建物から家がどう見えるか）', onclick: () => {
              const a = (toward * Math.PI) / 180;
              const d = Math.max(80, s.maxDist * 0.8);
              v.flyTo({ pos: sc.toWorld(Math.sin(a) * d, Math.cos(a) * d, s.relMax + 25), target: sc.toWorld(0, 0, 3), fov: 45 });
            } }, '高台から敷地を見る'),
          ),
        );
      }
      if (t.horizon && sc.state.showTerrain) {
        const peak = Math.max(...Array.from(t.horizon.elevDeg));
        if (peak >= 2) terrainNote.appendChild(h('div', null, `遠くの山並み（±${t.horizon.radiusKm} km）も見ています: 地平線の仰角は最大 ${peak.toFixed(1)}°。太陽がその下にある時刻は「山の陰」として日当たりから除きます。`));
      }
      if (hasRelief(t.stats) && sc.state.showTerrain) terrainNote.appendChild(h('div', null, '周辺建物は地形の足元の高さに置き、高台の建物は足元の分だけ高い建物として影を数えます。敷地のすぐまわり（30 m）は「敷地と道路の高低差」の設定が優先です。'));
    };
    const loadTerrain = async () => {
      terrainCurrent?.abort(supersededError());
      const ac = new AbortController();
      terrainCurrent = ac;
      renderTerrainNote('地形（標高）を取得しています…');
      try {
        const r = await sc.loadTerrain({ signal: ac.signal, onProgress: (m) => renderTerrainNote(m) });
        // 敷地の中に目立つ高低差があれば、現況の地形として自動で入れる（平らな台にしない）
        autoExistingTerrain();
        invalidateResults();
        apply(true);
        // 地形の読み込み結果は右の「周辺環境」の欄に出る（お知らせは出さない: 建設地を決めるたびに長い文が重なっていた）
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return;
        console.warn('地形の取得に失敗', e);
        toast(`地形（標高）を取得できませんでした: ${(e as Error).message}。平らな地面として続けます`, 'info', 8000);
      } finally {
        if (terrainCurrent === ac) terrainCurrent = null;
        renderTerrainNote();
      }
    };
    /** 「敷地と道路の高低差」の折りたたみ（地形を自動で入れたら作り直す） */
    const levelsHolder: { el: HTMLElement | null; make: (() => HTMLElement) | null } = { el: null, make: null };
    /**
     * 地形（国土地理院の標高）を読み込んだあと、敷地の中にも 50 cm 以上の高低差があれば、それを「現況の地形」として敷地に入れる。
     * 今までは敷地のまわりを設計 GL で平らにならしていたので、坂の住宅地でも敷地だけが平らな台になり、まわりとの境に土が見えなかった。
     * 担当者が地形・高低差を手で入れている／「平ら」を選んだ敷地には入れない
     */
    const autoExistingTerrain = () => {
      autoTerrainImpl();
      // 右の「敷地と道路の高低差」を作り直す（傾斜・段ありの表示に）
      const el = levelsHolder.el;
      if (el?.parentNode && levelsHolder.make && state.model?.siteLevels?.terrain) {
        const n = levelsHolder.make();
        el.replaceWith(n);
        levelsHolder.el = n;
      }
    };
    const autoTerrainImpl = () => {
      const model = state.model;
      const grid = sc.terrain?.grid;
      if (!model || !grid || !sc.state.showTerrain) return;
      const lv = model.siteLevels;
      if (lv?.terrain?.points.length || lv?.terrainDismissed) return;
      if (lv && hasLevels(lv) && lv.source !== 'dem') return;
      const c = terrainCtx(model);
      if (!c) return;
      const t = terrainFromGrid(model, grid, (x, y) => sc.fromWorld(new THREE.Vector3(x / 1000, 0, y / 1000)));
      if (!t || terrainRelief(t, c.ext) < 500) return;
      model.siteLevels = { ...(lv ?? {}), terrain: t, source: 'dem', note: '国土地理院の標高（5 m 程度の格子）から自動で入れた現況の地形です。擁壁の段・細かな起伏は入っていないので、測量・現地で直してください' };
      commitTerrain(model, c);
      emit('model');
      v.rebuildLandscape(model);
      sc.reflattenTerrain();
      sc.buildNeighbors();
      const lines = terrainSummary(t, c.ext, c.roadSide);
      toast(`敷地の現況の高低差を地形から入れました（${lines[0].replace('敷地の高さ: ', '')}）。「敷地と道路の高低差」で直せます`, 'ok', 9000);
    };
    /** 地形を出す設定で、まだ読み込んでいなければ読み込む（周辺建物を取る前に: 足元の高さ・遠くまで取るかの判断に使う） */
    const ensureTerrain = async () => {
      if (sc.state.showTerrain && !sc.state.terrainLoaded && state.site.address !== DEFAULT_SITE.address) await loadTerrain();
    };
    sc.onTerrainChange = () => renderTerrainNote();
    const loadAerial = async () => {
      try {
        attribution.textContent = await sc.loadAerial('photo');
      } catch {
        toast(
          /localhost|127\.0\.0\.1/.test(location.hostname)
            ? '航空写真を取得できませんでした（インターネット接続を確認してください）'
            : '航空写真を取得できませんでした。公開プレビュー版では外部の地図サーバーへの接続が制限されることがあります。お手元のパソコンで start.bat から起動してお試しください',
          'error',
          8000,
        );
      }
      v.invalidate();
    };
    /** 取得の注記（未整備・通信エラー・一部タイルの失敗・補完）。周辺環境のセクションに出す */
    const nbNotes = h('div', { class: 'sun-src-notes' });
    const renderNbNotes = () => {
      clear(nbNotes);
      const r = sc.lastLoad;
      if (!r || !sc.state.neighbors.some((n) => n.source !== 'manual')) return;
      const src = collectDisclosure(sc).sources?.[0];
      if (src) nbNotes.appendChild(h('div', { class: 'src' }, src));
      for (const t of r.notes) nbNotes.appendChild(h('div', null, t));
    };
    /** 進行中の周辺建物の取得（微調整の連打・建設地の変更で次が始まったら中止して置き換える。同時に 2 本走らせない） */
    let nbCurrent: { ac: AbortController; pm: ProgressHandle } | null = null;
    /**
     * 道路・緑地・街路樹（OpenStreetMap）。周辺建物を取った後に裏で取る（待たせない・失敗しても建物と航空写真はそのまま）。
     * 参考: D5 Render の「街の取り込み」も同じ OSM の道路・緑を使って街を作る
     */
    let streetsFailedOnce = false;
    const loadStreets = async () => {
      try {
        const c = await sc.loadStreets();
        apply(true);
        // 道路・緑地が読めたことは画面に出るので、お知らせは出さない
      } catch (e) {
        if (isAbortError(e)) return;
        console.warn('街路の取得に失敗', e);
        if (!streetsFailedOnce) toast('道路・緑地・街路樹は取得できませんでした。建物と航空写真だけで続けます', 'info', 6000);
        streetsFailedOnce = true;
      }
    };
    if (streetsOnOpen) setTimeout(() => void loadStreets(), 0);
    /**
     * 周辺建物を取り直す。PLATEAU（既定）は数 MB の建物タイルを読むので、進捗（枚数・MB）と中止を出す。
     * 未整備・通信エラーで国土地理院に落ちたときは、その旨を案内する。
     * 前の取得が進行中なら中止して置き換える（古いピンで始めた取得が後から終わって一覧を上書きしないように。置き換えの中止は案内を出さない）
     */
    const loadNeighbors = async (src: NeighborSourceChoice) => {
      // 地形を出す設定なら先に地形（高台の建物を遠くまで取るか・足元の高さに使う）
      await ensureTerrain();
      if (nbCurrent) {
        nbCurrent.pm.close();
        nbCurrent.ac.abort(supersededError());
      }
      const ac = new AbortController();
      const pm = progressModal('周辺の建物を取得しています', src === 'plateau');
      // 進捗モーダルの「中止」も同じ signal に束ねる
      pm.signal.addEventListener('abort', () => ac.abort(pm.signal.reason), { once: true });
      const me = { ac, pm };
      nbCurrent = me;
      try {
        const r = await sc.loadNeighbors(src, { signal: ac.signal, onProgress: (msg, ratio) => pm.set(ratio, msg) });
        // 周辺建物は影を落とす（部屋の日当たり・日影図・日照時間マップに入る）ので、前の結果は捨てる
        invalidateResults();
        const kept = sc.hiddenList().length;
        const fell = !!r.plateau && r.plateau.status !== 'covered';
        toast(neighborsLoadedToast(r, kept), fell ? 'info' : 'ok', fell ? 8000 : undefined);
        renderKeyList();
        refreshSightlines();
        void loadStreets();
        // 一部タイルの失敗・データ量の上限・補完などの注記（落ちた理由はトーストで案内済み）
        const extra = r.notes.filter((t) => !/^この地域は PLATEAU|^PLATEAU のデータを取得できなかった/.test(t));
        if (extra.length) toast(extra.join(' '), 'info', 8000);
      } catch (e) {
        if (pm.signal.aborted) toast('周辺建物の取得を中止しました', 'info');
        else if (!ac.signal.aborted && !isAbortError(e)) toast(`周辺建物の取得に失敗しました: ${(e as Error).message}`, 'error');
        // 新しい取得で置き換えた中止（ac.abort(supersededError()) / SunContext の世代番号）は何も出さない
      } finally {
        pm.close();
        if (nbCurrent === me) nbCurrent = null;
        renderNbNotes();
      }
    };
    const dirSel = h('select', null, ['北', '北東', '東', '南東', '南', '南西', '西', '北西'].map((d, i) => h('option', { value: i * 45, selected: d === '南' }, d))) as HTMLSelectElement;
    const distIn = h('input', { type: 'number', value: 9, min: 2, max: 60 }) as HTMLInputElement;
    const hIn = h('input', { type: 'number', value: 7, min: 2, max: 60 }) as HTMLInputElement;
    const toggleInputs: Partial<Record<'showAerial' | 'showNeighbors' | 'showStreets' | 'showSunPath' | 'showTerrain', HTMLInputElement>> = {};
    // 想定の家の区画の破線の表示を合わせる（実体は想定の家のブロックで入れる）
    let syncPlannedVisual: () => void = () => {};
    const toggles = h(
      'div',
      null,
      ...(['showAerial', 'showNeighbors', 'showTerrain', 'showStreets', 'showSunPath'] as const).map((k) =>
        h(
          'label',
          { class: 'check', ...(k === 'showTerrain' ? { title: '国土地理院の標高データ（1〜10 m メッシュ。地域で最も細かいもの）で敷地のまわり 160 m の起伏を 3D に出し、丘・高台の影と遠くの山並み（±10 km）を部屋の日当たり・日照時間マップに入れます。切ると平らな地面として計算します' } : {}) },
          (toggleInputs[k] = h('input', {
            type: 'checkbox',
            checked: sc.state[k],
            onchange: (e: Event) => {
              sc.state[k] = (e.target as HTMLInputElement).checked;
              sc.applyVisibility();
              // 想定の家の区画の破線は周辺の建物と一緒に出し入れする
              syncPlannedVisual();
              if (k === 'showTerrain') {
                // 地形は影・解析にも入るので前の結果は捨てる。まだ読んでいなければ読む。周辺建物の足元・街路の高さも変わる
                invalidateResults();
                if (sc.state.showTerrain && !sc.state.terrainLoaded) void ensureTerrain();
                else {
                  sc.buildNeighbors();
                  sc.rebuildStreets();
                }
                // 地形に貼る写真は地形の端（±170 m）に合わせて取り直す
                if (sc.state.showTerrain && sc.state.aerialLoaded) void loadAerial();
                renderTerrainNote();
              }
              apply(true);
            },
          }) as HTMLInputElement),
          { showAerial: '航空写真', showNeighbors: '周辺の建物', showTerrain: '地形（国土地理院の標高）', showStreets: '道路・緑地・街路樹（OpenStreetMap）', showSunPath: '方位の輪といまの太陽の位置' }[k],
        ),
      ),
    );

    // ---- Google 実写 3D（Google Earth と同じ写真測量の街並み） ----
    cleanupEarth?.();
    const earth: GoogleEarthLayer = (v.userData.googleEarth as GoogleEarthLayer | undefined) ?? new GoogleEarthLayer();
    v.userData.googleEarth = earth;
    if (!earth.group.parent) v.groups.context.add(earth.group);
    if (!earth.coverGroup.parent) v.groups.context.add(earth.coverGroup);
    const earthFrame = (): EarthFrame => {
      const o = sc.toWorld(0, 0);
      const { lat, lon } = siteLatLon(state.site);
      return { lat, lon, origin: o, east: sc.toWorld(1, 0).sub(o).normalize(), north: sc.toWorld(0, 1).sub(o).normalize() };
    };
    /** 押しつぶす範囲: 図面の敷地境界（読めていれば）、無ければ建物の外形を 2 m 広げた範囲（東・北 m） */
    const earthSitePoly = (): { e: number; n: number }[] => {
      const st = v.state!;
      const poly = st.model.site?.polygon;
      if (poly && poly.length >= 3) return poly.map((p) => sc.fromWorld(new THREE.Vector3(p.x / 1000, 0, p.y / 1000)));
      const b = st.meta.bbox;
      const m = 2;
      return [
        [b.min.x - m, b.min.z - m],
        [b.max.x + m, b.min.z - m],
        [b.max.x + m, b.max.z + m],
        [b.min.x - m, b.max.z + m],
      ].map(([x, z]) => sc.fromWorld(new THREE.Vector3(x, 0, z)));
    };
    const earthStatusEl = h('p', { class: 'hint earth-status', style: 'margin:4px 0 0' });
    // ---- 写真の建物を囲んで消す（周辺建物のデータに無い建物: 新しい家・物置・カーポートなど） ----
    let stopDraw: (() => void) | null = null;
    const drawBtn = h('button', { class: 'btn sm', style: 'margin-top:6px' }, '✏️ 写真の建物を囲んで消す') as HTMLButtonElement;
    const drawHint = h('p', { class: 'hint', style: 'margin:4px 0 0;display:none' }, '消したい建物の角を順にクリック（真上から見ると足元どおりに囲めます）。最初の角をクリック・ダブルクリック・Enter で消します。Backspace で 1 つ戻す、Esc でやめる');
    const eraseList = h('div');
    const renderEraseList = () => {
      clear(eraseList);
      if (!sc.earthDrawn.length) return;
      eraseList.append(
        h('p', { class: 'hint', style: 'margin:6px 0 2px' }, `囲んで消した範囲 ${sc.earthDrawn.length} か所`),
        ...sc.earthDrawn.map((r, i) =>
          h(
            'div',
            { class: 'earth-erase-row' },
            h('span', null, `範囲 ${i + 1}（約 ${Math.round(ringAreaEN(r))} ㎡）`),
            h('button', { class: 'lnk', onclick: () => { sc.earthDrawn.splice(i, 1); earth.setErase(sc.earthEraseList()); renderEraseList(); } }, '戻す'),
          ),
        ),
        sc.earthDrawn.length > 1 ? h('button', { class: 'lnk', onclick: () => { sc.earthDrawn = []; earth.setErase(sc.earthEraseList()); renderEraseList(); } }, 'すべて戻す') : '',
      );
    };
    const setDrawing = (on: boolean) => {
      drawBtn.classList.toggle('primary', on);
      drawBtn.textContent = on ? '囲むのをやめる（Esc）' : '✏️ 写真の建物を囲んで消す';
      drawHint.style.display = on ? '' : 'none';
    };
    drawBtn.addEventListener('click', () => {
      if (stopDraw) {
        stopDraw();
        return;
      }
      setDrawing(true);
      stopDraw = startEraseDraw({
        canvas: v.renderer.domElement,
        camera: () => v.camera,
        overlay: v.groups.context,
        targets: () => (earth.active ? [earth.group] : []),
        toEN: (p) => sc.fromWorld(p),
        toWorld: (e, n, y) => sc.toWorld(e, n, y),
        invalidate: () => v.invalidate(),
        onDone: (ring) => {
          sc.earthDrawn.push(ring);
          earth.setErase(sc.earthEraseList());
          renderEraseList();
          toast(`囲んだ範囲を写真から消しました（約 ${Math.round(ringAreaEN(ring))} ㎡）。一覧の「戻す」で元に戻せます`, 'ok', 5000);
        },
        onEnd: () => {
          stopDraw = null;
          setDrawing(false);
        },
      });
    });
    renderEraseList();
    const coverChk = h('input', {
      type: 'checkbox',
      checked: v.userData.earthEraseCover !== false,
      onchange: (e: Event) => {
        v.userData.earthEraseCover = (e.target as HTMLInputElement).checked;
        if (v.userData.earthEraseCover && !sc.state.aerialLoaded) void loadAerial().then(() => apply(true));
        else apply(true);
      },
    }) as HTMLInputElement;
    const eraseBox = h(
      'div',
      { style: 'display:none' },
      drawBtn,
      drawHint,
      eraseList,
      h('label', { class: 'check', style: 'font-size:12px;margin-top:4px', title: '押しつぶした所は、屋根や壁の写真が地面に引き伸ばされて残ります。真上から撮った航空写真を重ねて整えます（Google 実写 3D のとき）' }, coverChk, '消した所に航空写真をかぶせる'),
    );
    const earthAttr = h('div', { class: 'earth-attr', style: 'display:none' });
    ctx.stage.append(earthAttr);
    const showEarthStatus = (s: EarthStatus) => {
      earthStatusEl.textContent =
        s.kind === 'idle'
          ? ''
          : s.kind === 'checking'
            ? earth.source === 'plateau' ? 'PLATEAU の 3D を探しています…' : 'キーを確認しています…'
            : s.kind === 'loading'
              ? `${earth.source === 'plateau' ? 'PLATEAU' : 'Google'} の 3D を読み込み中…（敷地の周りから順に細かくなります）`
              : s.kind === 'ready'
                ? '表示中: 敷地の中の既存の建物と、隠した周辺建物は写真から消しています（写真の建物をクリック →「隠す」）。周りの建物は太陽の位置どおりに影を落とします'
                : s.kind === 'error'
                  ? s.message
                  : '';
      earthStatusEl.style.color = s.kind === 'error' ? '#b3402a' : '';
      eraseBox.style.display = s.kind === 'ready' || s.kind === 'loading' ? '' : 'none';
      if (s.kind !== 'ready' && s.kind !== 'loading') stopDraw?.();
      if (s.kind === 'error' && /キー|API/.test(s.message)) {
        earthStatusEl.append(' ', h('button', { class: 'lnk', onclick: openKeyFold }, 'API キーの欄を開く'));
        // キーがまだ無いときは、そのまま欄を開いて入れてもらう
        if (!getGoogleKey()) openKeyFold();
      }
    };
    earth.onStatus = (s) => {
      showEarthStatus(s);
      if (s.kind === 'error') {
        earthSel.value = 'off';
        v.userData.googleEarthOn = false;
      }
    };
    earth.onChange = () => {
      const t = earth.attributions();
      earthAttr.style.display = earth.active ? '' : 'none';
      earthAttr.textContent = earth.active ? (earth.source === 'plateau' ? t : `Google${t ? ` ・ ${t}` : ''}`) : '';
      v.invalidate();
    };
    const earthHook = () => (earth.active ? earth.update(v.camera, v.renderer) : false);
    v.frameHooks.add(earthHook);
    /** 実写 3D を出している間は、航空写真の板と周辺建物の箱を隠す（実写と重なってちらつく・影が二重になる） */
    let savedVis: { aerial: boolean; neighbors: boolean } | null = null;
    /** 敷地の周りの市区の PLATEAU テクスチャ付き LOD2（3D Tiles）の URL。無ければ理由を投げる */
    const plateauTexUrls = async (): Promise<string[]> => {
      const { lat, lon } = siteLatLon(state.site);
      // 半径 1.2km の四隅の市区まで（区の境の近くでも、隣の区の城・駅・アリーナなどが入るように）
      const [idx, codes] = await Promise.all([loadPlateauIndex(), muniCodesAround(lat, lon, 1200)]);
      const urls: string[] = [];
      for (const cd of codes) {
        const set = idx.areas[cd]?.sets.find((x) => x.lod >= 2 && x.tex);
        if (set) urls.push(/^https?:/.test(set.url) ? set.url : idx.urlPrefix + set.url);
      }
      if (!urls.length) throw new Error('この地域の PLATEAU には写真の質感つきの 3D（LOD2 テクスチャ付き）がまだありません（箱形の LOD1 だけの市区）。城・アリーナなどの形まで出すには「Google 実写 3D」をお使いください');
      return urls;
    };
    const setEarth = async (mode: 'off' | 'plateau' | 'google' | boolean) => {
      const m = mode === true ? 'google' : mode === false ? 'off' : mode;
      const on = m !== 'off';
      v.userData.googleEarthOn = on ? m : false;
      if (on) {
        const key = googleKeyInput.value.trim();
        let urls: string[] | undefined;
        // 検証用: window.__earthTilesetUrl があれば Google の代わりにその 3D Tiles を敷く
        const testUrl = (globalThis as { __earthTilesetUrl?: string }).__earthTilesetUrl;
        if (m === 'plateau' || testUrl) {
          try {
            urls = testUrl ? [testUrl] : await plateauTexUrls();
          } catch (e) {
            earth.stop();
            showEarthStatus({ kind: 'error', message: (e as Error).message });
            earthSel.value = 'off';
            v.userData.googleEarthOn = false;
            return;
          }
        }
        savedVis ??= { aerial: sc.state.showAerial, neighbors: sc.state.showNeighbors };
        sc.state.showAerial = false;
        sc.state.showNeighbors = false;
        sc.applyVisibility();
        for (const k of ['showAerial', 'showNeighbors'] as const) if (toggleInputs[k]) toggleInputs[k]!.checked = false;
        // PLATEAU: 周辺建物（PLATEAU）の足元の楕円体高の中央値（敷地から 150m 以内）を地面にする
        const bases = sc.state.neighbors
          .filter((b) => b.plateau?.baseEllipH != null && Math.hypot(...(() => { const c = b.ring.reduce((a, p) => ({ e: a.e + p.e / b.ring.length, n: a.n + p.n / b.ring.length }), { e: 0, n: 0 }); return [c.e, c.n] as const; })()) < 150)
          .map((b) => b.plateau!.baseEllipH!)
          .sort((a, b) => a - b);
        const groundEllipH = urls && bases.length ? bases[Math.floor(bases.length / 2)] : undefined;
        earth.setErase(sc.earthEraseList());
        // 消した所にかぶせる航空写真（Google 実写のとき）。まだ読み込んでいなければ読み込む（表示は隠したまま。届いたら apply でかぶせる）
        if (!urls && v.userData.earthEraseCover !== false && !sc.state.aerialLoaded) void loadAerial().then(() => apply(true));
        await earth.start(key, earthFrame(), earthSitePoly(), { urls, source: urls ? 'plateau' : 'google', groundEllipH });
        if (earth.status.kind === 'error') {
          // 片付け（stop で表示が消える）のあとに、直し方の分かる理由を出し直す
          const err = earth.status;
          await setEarth(false);
          showEarthStatus(err);
          return;
        }
      } else {
        earth.stop();
        if (savedVis) {
          sc.state.showAerial = savedVis.aerial;
          sc.state.showNeighbors = savedVis.neighbors;
          for (const k of ['showAerial', 'showNeighbors'] as const) if (toggleInputs[k]) toggleInputs[k]!.checked = sc.state[k];
          sc.applyVisibility();
          savedVis = null;
        }
        earth.onChange?.();
      }
      apply(true);
    };
    const earthMode = (v.userData.googleEarthOn === true ? 'google' : v.userData.googleEarthOn || 'off') as 'off' | 'plateau' | 'google';
    const earthSel = h(
      'select',
      { class: 'earth-mode', onchange: () => void (async () => { if (earth.active) await setEarth(false); await setEarth(earthSel.value as 'off' | 'plateau' | 'google'); })() },
      h('option', { value: 'off', selected: earthMode === 'off' }, '標準（周辺建物の形・航空写真）'),
      h('option', { value: 'google', selected: earthMode === 'google' }, 'Google 実写 3D（Google Earth の街並み・要 API キー）'),
    ) as HTMLSelectElement;
    const earthShadow = h('input', { type: 'checkbox', checked: earth.castShadow, onchange: (e: Event) => { earth.setShadow((e.target as HTMLInputElement).checked); v.invalidate(); } }) as HTMLInputElement;
    const earthBlock = h(
      'div',
      { style: 'margin-top:8px' },
      field('周辺の見た目', earthSel),
      h('label', { class: 'check', style: 'font-size:12px' }, earthShadow, '実写の建物・樹木の影を落とす'),
      earthStatusEl,
      eraseBox,
      h('details', { class: 'hint-fold' }, h('summary', null, '周辺の見た目について'), h('p', { class: 'hint' }, '「Google 実写 3D」は Google Earth と同じ写真測量の街並みで、城・タワー・アリーナなどのランドマークや樹木・地形まで再現します。「Google の API キー」の欄にキーが必要です（利用規約により保存・書き出しはできません）。見た目の再現用で、日照時間・日影の数値は、これまでどおり周辺建物（PLATEAU・国土地理院）の形で計算します。'), h('p', { class: 'hint' }, '写真の建物を消すしくみ: 写真は建物と地面がひと続きの面なので、建物を 1 棟だけ抜き出すことはできません。消す建物の足元の範囲を地面の高さまで押しつぶして消し、その上に真上からの航空写真をかぶせて整えます（「消した所に航空写真をかぶせる」で切り替え）。敷地の中の既存の建物は自動で、周辺の建物は「隠す」と同時に消え、「戻す」で元に戻ります。データに無い建物は「写真の建物を囲んで消す」で消せます。')),
    );
    if (v.userData.googleEarthOn && !earth.active) void setEarth(earthMode);
    else if (earth.active) earth.setFrame(earthFrame());
    cleanupEarth = () => {
      stopDraw?.();
      v.frameHooks.delete(earthHook);
      earth.stop();
      earthAttr.remove();
    };

    // ---- 周辺建物を選んで隠す／戻す・クリックで高さを直す ----
    // 隠した建物は実体を作らない（3D に出ない・影を落とさない・部屋の日当たり・日照時間マップに入らない）。
    // 記録はキー（出典 + 重心 + 面積）と外形で残し、周辺建物を取り直しても同じ建物に当て直す（src/sun/context.ts）
    cleanupNeighborUI?.();
    const hideBtn = h('button', { class: 'btn sm block', style: 'margin-top:8px' }, HIDE_MODE_LABEL) as HTMLButtonElement;
    const hiddenBox = h('div');
    const selInfo = h('b');
    const barHide = h('button', { class: 'btn sm primary' }, '隠す') as HTMLButtonElement;
    const barRestore = h('button', { class: 'btn sm' }, '戻す') as HTMLButtonElement;
    const barClear = h('button', { class: 'btn sm ghost' }, '選択を解除') as HTMLButtonElement;
    const barExit = h('button', { class: 'btn sm ghost' }, '終了') as HTMLButtonElement;
    const barChoice = hideChoiceUI();
    const hideBar = h(
      'div',
      { class: 'sunnb-bar', style: 'display:none' },
      h('div', { class: 'sunnb-bar-row' }, selInfo, barHide, barRestore, barClear, barExit),
      // 隠し方・理由は 1 行に（バーが 3D の建物を覆う高さを増やさないように。操作の説明はバーのツールチップと案内のトーストに）
      barChoice.el,
    );
    hideBar.title = 'クリックで選択・Shift+ドラッグで範囲選択・薄い建物は隠した建物（灰色 = 計算から除外、青 = 表示だけ隠す。選んで「戻す」）・Esc で終了';
    const selRect = h('div', { class: 'sunnb-rect', style: 'display:none' });
    ctx.stage.append(hideBar, selRect);
    let hideMode = false;
    const selected = new Set<string>();
    let pop: HTMLElement | null = null;
    let popKey: string | null = null;
    let hiddenOpen = false;
    // 想定の家: 編集の案内を開いている家（選択）と、一覧で指している家のキー。どちらもオレンジで表示する
    let plKey: string | null = null;
    let plHover: string | null = null;
    // 想定の家の操作（置くモード・編集の案内・ドラッグ）を終える／一覧と案内を今の値に合わせる（実体は想定の家のブロックで入れる）
    let stopPlannedUI: () => void = () => {};
    let refreshPlanned: () => void = () => {};
    // 要確認の建物の一覧を今の値に合わせる（実体は要確認のブロックで入れる）
    let renderKeyList: () => void = () => {};
    let closePlannedEditor: () => void = () => {};
    const syncHighlight = () => sc.setHighlight([...selected, ...[popKey, plKey, plHover].filter((k): k is string => !!k)]);
    const afterEdit = () => {
      invalidateResults();
      apply(true);
      renderKeyList();
      refreshSightlines();
    };
    const hideKeys = (keys: string[]) => {
      const rec = hideChoiceRecord();
      const n = sc.setHidden(keys, true, rec);
      if (!n) return;
      afterEdit();
      toast(hiddenToastText(n, rec.mode), 'ok', 6000);
    };
    const changeMode = (keys: string[], mode: HideMode) => {
      const n = sc.setHideMode(keys, mode);
      if (!n) return;
      afterEdit();
      toast(modeChangedToastText(n, mode), 'ok');
    };
    const restoreKeys = (keys: string[]) => {
      const viewOnly = keys.length > 0 && keys.every((k) => sc.hideRecord(k)?.mode === 'view');
      const n = sc.setHidden(keys, false);
      if (!n) return;
      afterEdit();
      toast(restoredToastText(n, viewOnly), 'ok');
    };
    const restoreAllHidden = () => {
      const n = sc.restoreAll();
      if (!n) return;
      afterEdit();
      toast(restoredToastText(n), 'ok');
    };
    const renderBar = () => {
      hideBar.style.display = hideMode ? '' : 'none';
      let vis = 0;
      let hid = 0;
      for (const k of selected) {
        const b = sc.findByKey(k);
        if (!b) continue;
        if (b.hidden) hid++;
        else vis++;
      }
      selInfo.textContent = selectionText(vis, hid);
      barHide.disabled = vis === 0;
      barRestore.disabled = hid === 0;
      barClear.disabled = selected.size === 0;
    };
    const renderHiddenList = () => {
      // 作り直す行の上にマウスがあっても mouseleave は来ないので、薄い表示の指し示しはここで外す
      sc.setPreview(null);
      clear(hiddenBox);
      const list = sc.hiddenList();
      if (!list.length) return;
      const row = (b: (typeof list)[number]) => {
        const k = sc.keyOf(b);
        const rec = sc.hideRecord(k);
        const mode = rec?.mode ?? 'exclude';
        const other: HideMode = mode === 'view' ? 'exclude' : 'view';
        return h(
          'div',
          { class: `sunnb-hidden-row ${mode}`, 'data-mode': mode, onmouseenter: () => sc.setPreview(k), onmouseleave: () => sc.setPreview(null) },
          h(
            'div',
            { class: 'sunnb-hidden-name' },
            h('b', null, neighborTitle(b)),
            h('span', { class: 'hint' }, `${neighborWhere(b)}・高さ 約 ${sc.heightOf(b).toFixed(1)} m・${NEIGHBOR_SOURCE_LABEL[b.source]}`),
            h('span', { class: 'hint sunnb-hidden-reason' }, `理由: ${rec ? hideReasonText(rec) : HIDE_REASON_LABEL.other}`),
          ),
          h(
            'div',
            { class: 'sunnb-hidden-acts' },
            h('button', { class: 'btn sm', title: mode === 'view' ? 'この建物を 3D に戻します' : 'この建物を戻します（影・解析にも戻ります）', onclick: () => restoreKeys([k]) }, '戻す'),
            h(
              'button',
              { class: 'btn sm ghost', title: HIDE_MODE_HINT[other], onclick: () => changeMode([k], other) },
              other === 'view' ? '表示だけにする' : '除外にする',
            ),
          ),
        );
      };
      const groups = (['exclude', 'view'] as const)
        .map((m) => ({ m, items: list.filter((b) => (sc.hideRecord(sc.keyOf(b))?.mode ?? 'exclude') === m) }))
        .filter((g) => g.items.length)
        .map((g) =>
          h(
            'div',
            { class: `sunnb-hidden-group ${g.m}`, 'data-mode': g.m },
            h('div', { class: 'sunnb-hidden-head' }, h('b', null, hiddenGroupTitle(g.m, g.items.length)), h('span', { class: 'hint' }, g.m === 'view' ? '影・解析には含めています' : '影・解析から外しています')),
            ...g.items.map(row),
          ),
        );
      const det = h(
        'details',
        { class: 'sunnb-hidden', open: hiddenOpen },
        h('summary', null, hiddenListTitle(list.length)),
        h('div', { class: 'sunnb-hidden-list' }, ...groups),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: restoreAllHidden }, 'すべて戻す')),
        h('span', { class: 'hint' }, '行に重ねると、その建物を 3D に薄く表示します。計算から除外した建物は理由ごとの棟数、表示だけ隠した建物は棟数を、日影図・解析結果・プレゼン資料に注記します'),
      ) as HTMLDetailsElement;
      det.addEventListener('toggle', () => (hiddenOpen = det.open));
      hiddenBox.appendChild(det);
    };
    const closePop = () => {
      if (!pop) return;
      pop.remove();
      pop = null;
      popKey = null;
      syncHighlight();
    };
    /** 建物の案内（出典・高さを直す・隠す）。クリックした所の近くに出す */
    const openPop = (key: string, cx: number, cy: number) => {
      closePop();
      closePlannedEditor();
      const b = sc.findByKey(key);
      if (!b) return;
      popKey = key;
      syncHighlight();
      const cur = sc.heightOf(b);
      const overridden = sc.edits.heights.has(key);
      // 屋根・階高の編集欄（PLATEAU の建物は mesh・高さを、箱形の建物は推定の屋根を入力値で作り直す）
      const roofEd = createRoofEditor(
        { ...b, roofSpec: sc.estimatedRoofOf(b) ?? b.roofSpec, height: sc.heightOf(b) },
        !!sc.roofOf(b),
        (spec) => {
          closePop();
          if (sc.setRoof(key, spec)) {
            afterEdit();
            toast('屋根を入力値にしました（影・解析にも使います）', 'ok');
          }
        },
        () => {
          closePop();
          if (sc.setRoof(key, null)) {
            afterEdit();
            toast('屋根を自動の推定に戻しました', 'ok');
          }
        },
      );
      const hIn = h('input', { type: 'number', min: 1, max: 300, step: 0.1, value: cur.toFixed(1) }) as HTMLInputElement;
      const applyH = () => {
        const val = Math.round(+hIn.value * 10) / 10;
        if (!(val >= 1 && val <= 300)) {
          toast('高さは 1〜300 m の数字で入力してください', 'error');
          return;
        }
        closePop();
        if (Math.abs(val - cur) < 1e-9) return;
        sc.setHeight(key, Math.abs(val - b.height) < 1e-9 ? null : val);
        afterEdit();
        toast(`高さを ${val.toFixed(1)} m にしました（影・解析にも使います。周辺建物を取り直しても残ります）`, 'ok');
      };
      hIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          applyH();
        }
      });
      pop = h(
        'div',
        { class: 'pop sunnb-pop' },
        h('div', { class: 'sunnb-pop-head' }, h('h5', null, neighborTitle(b)), h('button', { class: 'icon-btn', title: '閉じる', onclick: closePop }, '×')),
        h('div', { class: 'hint' }, neighborSourceLine(b)),
        h('div', { class: 'hint' }, `${neighborWhere(b)}・建築面積 約 ${Math.round(ringArea(b.ring))} m²${b.plateau?.storeys ? `・${b.plateau.storeys} 階` : ''}${b.plateau?.address ? `・${b.plateau.address}` : ''}`),
        h('div', { class: 'hint' }, h('span', { class: `acc-tag acc-${accuracyOf(sc.effective(b))}` }, ACCURACY_LABEL[accuracyOf(sc.effective(b))])),
        h('div', { class: 'row' }, h('span', null, '高さ (m)'), hIn, h('button', { class: 'btn sm dark', onclick: applyH }, '適用')),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn sm',
              title: '現地で測った高さとして確定します（資料・日影図の脚注に「実測で確定した建物 N 棟」と出ます）',
              onclick: () => {
                const val = Math.round(+hIn.value * 10) / 10;
                if (!(val >= 1 && val <= 300)) {
                  toast('高さは 1〜300 m の数字で入力してください', 'error');
                  return;
                }
                closePop();
                if (Math.abs(val - cur) > 1e-9) sc.setHeight(key, Math.abs(val - b.height) < 1e-9 ? null : val);
                sc.setConfirmed(key, true);
                afterEdit();
                toast(`高さ ${val.toFixed(1)} m を実測で確定しました`, 'ok');
              },
            },
            '実測で確定',
          ),
          sc.isConfirmed(b)
            ? h('button', { class: 'btn sm ghost', onclick: () => { closePop(); sc.setConfirmed(key, false); afterEdit(); } }, '確定を外す')
            : null,
        ),
        roofEd ? roofEd.el : null,
        // 現況写真から外壁・屋根の色を取る（のっぺりした推定の色ではなく、実際の家の色に）
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn sm',
              title: '現地で撮ったこの建物の写真を開き、外壁（と屋根）をタップすると、その色で描きます（影・解析は変わりません）',
              onclick: async () => {
                const file = await choosePhoto();
                if (!file) return;
                await pickColorsFromPhoto(file, neighborTitle(b), (c) => {
                  closePop();
                  sc.setColors(key, c);
                  afterEdit();
                  toast('現況写真の色にしました', 'ok');
                });
              },
            },
            '📷 現況写真から色を取る',
          ),
          sc.colorsOf(key)
            ? h('span', { style: 'display:inline-flex;gap:4px;align-items:center' }, ...(['wall', 'roof'] as const).filter((k) => sc.colorsOf(key)?.[k]).map((k) => h('span', { title: k === 'wall' ? '外壁' : '屋根', style: `display:inline-block;width:16px;height:14px;border-radius:3px;border:1px solid #ccc;background:${sc.colorsOf(key)![k]}` })), h('button', { class: 'btn sm ghost', onclick: () => { closePop(); sc.setColors(key, null); afterEdit(); } }, '色を外す'))
            : null,
        ),
        overridden
          ? h(
              'div',
              { class: 'row' },
              h('span', { class: 'hint' }, `元のデータ ${b.height.toFixed(1)} m`),
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  onclick: () => {
                    closePop();
                    sc.setHeight(key, null);
                    afterEdit();
                    toast(`高さを元のデータ（${b.height.toFixed(1)} m）に戻しました`, 'ok');
                  },
                },
                '元に戻す',
              ),
            )
          : null,
        hideChoiceUI().el,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn sm',
              title: '選んだ隠し方で隠します（計算から除外: 影・解析からも外す／表示だけ隠す: 影・解析には残す）',
              onclick: () => {
                closePop();
                hideKeys([key]);
              },
            },
            'この建物を隠す',
          ),
        ),
      );
      // 画面の中・下の時刻のバーより上に収め、見出しをつかんで動かせるように（以前は下に出て、適用などのボタンがバーの裏に隠れていた）
      placeFloating(pop, ctx.stage, cx, cy, { bottomBar: bar });
      hIn.focus();
      hIn.select();
    };
    const setHideMode = (on: boolean) => {
      if (on === hideMode) return;
      if (on) {
        if (!sc.state.neighbors.length) {
          toast(NO_NEIGHBORS_MSG, 'info', 8000);
          return;
        }
        // 敷地をクリック・2 点合わせ・想定の家を置くと同時に有効にしない（1 クリックが両方に効いてしまう）
        setPlacing(false);
        extPanel?.cancelTwoPoint();
        closePop();
        stopPlannedUI();
        if (!sc.state.showNeighbors) {
          sc.state.showNeighbors = true;
          if (toggleInputs.showNeighbors) toggleInputs.showNeighbors.checked = true;
          sc.applyVisibility();
        }
        hideMode = true;
        selected.clear();
        // 建物の案内で選び直した隠し方・理由をバーにも出す
        barChoice.sync();
        sc.setGhosts(true);
        syncHighlight();
        hideBtn.classList.add('dark');
        hideBtn.textContent = HIDE_MODE_ARMED;
        canvasEl.style.cursor = 'crosshair';
        toast(HIDE_MODE_GUIDE, 'info', 8000);
      } else {
        hideMode = false;
        cancelRect();
        selected.clear();
        sc.setGhosts(false);
        syncHighlight();
        hideBtn.classList.remove('dark');
        hideBtn.textContent = HIDE_MODE_LABEL;
        canvasEl.style.cursor = '';
      }
      renderBar();
    };
    stopNeighborUI = () => {
      setHideMode(false);
      closePop();
      stopPlannedUI();
    };
    hideBtn.addEventListener('click', () => setHideMode(!hideMode));
    const toggleSel = (key: string) => {
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      syncHighlight();
      renderBar();
    };
    barHide.addEventListener('click', () => {
      const keys = [...selected].filter((k) => sc.findByKey(k) && !sc.findByKey(k)!.hidden);
      selected.clear();
      syncHighlight();
      hideKeys(keys);
      renderBar();
    });
    barRestore.addEventListener('click', () => {
      const keys = [...selected].filter((k) => !!sc.findByKey(k)?.hidden);
      selected.clear();
      syncHighlight();
      restoreKeys(keys);
      renderBar();
    });
    barClear.addEventListener('click', () => {
      selected.clear();
      syncHighlight();
      renderBar();
    });
    barExit.addEventListener('click', () => setHideMode(false));
    // 周辺建物を作り直したとき（取り直し・位置の調整・隠す／戻す）: 無くなった建物の選択・案内を外し、一覧を作り直す
    sc.onNeighborsChange = () => {
      for (const k of [...selected]) if (!sc.findByKey(k)) selected.delete(k);
      if (popKey && !sc.findByKey(popKey)) closePop();
      // 周辺建物が無くなった（すべて消す）ら選ぶものが無いので終える
      if (hideMode && !sc.state.neighbors.length) setHideMode(false);
      renderBar();
      renderHiddenList();
      refreshPlanned();
    };
    // 3D のクリック: 押した所から動かさずに離したときだけ（ドラッグは視点の操作）。「建物を選んで隠す」の間は Shift+ドラッグで範囲選択
    let nbDown: { x: number; y: number; busy: boolean } | null = null;
    let rect: { x0: number; y0: number; x1: number; y1: number; pointerId: number; controls: boolean } | null = null;
    /** 敷地をクリック・2 点合わせの待ち受け中（そのクリックは建物の選択・案内に使わない） */
    const otherModeArmed = () => placing || !!extPanel?.twoPointArmed() || eraseDrawActive();
    const ndcAt = (x: number, y: number) => {
      const r = canvasEl.getBoundingClientRect();
      return new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    };
    const pickAt = (x: number, y: number) => sc.pickNeighbor(ndcAt(x, y), [v.groups.building, v.groups.roof, v.groups.external]);

    // ---- 想定の家（未建築の隣家）: 置くモード・敷地の隣に並べる・一覧・クリックで開く編集の案内・ドラッグで移動・R で回転・Delete で削除 ----
    // 家の値は SunContext（addPlanned / updatePlanned / removePlanned。座標は建物の中心からの東・北）に持つ。変えるたびに解析結果を捨て（afterEdit）、
    // 周辺建物を作り直した通知（onNeighborsChange → refreshPlanned）で一覧・案内・区画の破線を合わせる
    /** 計画の建物と平行に置く向き（PDF の建物の長手に棟を合わせる。真北の角度を変えた後も合う） */
    const planRot = () => {
      const b = v.state!.meta.bbox;
      return plannedRotForPlan(b.max.x - b.min.x, b.max.z - b.min.z, state.model!.northAngleDeg);
    };
    const plannedByKey = (k: string): PlannedBuilding | undefined => sc.plannedList().find((b) => sc.keyOf(b) === k);
    const currentPresetId = (): PlannedPresetId => (isPlannedPresetId(plPresetSel.value) ? plPresetSel.value : DEFAULT_PLANNED_PRESET);
    // 敷地の隣に並べた区画（家のキー → 区画）。ステップを出入りしても残るよう viewer に持つ（家を消すと区画も消える）
    const lotStore: Map<string, { side: PlanSide; lot: EN[] }> = (v.userData.plannedLots as Map<string, { side: PlanSide; lot: EN[] }> | undefined) ?? new Map();
    v.userData.plannedLots = lotStore;
    const lotsG = new THREE.Group();
    lotsG.name = 'planned-lots';
    v.groups.overlay.add(lotsG);
    const lotMat = new THREE.LineDashedMaterial({ color: PLANNED_LOT_COLOR, dashSize: 1.0, gapSize: 0.6, toneMapped: false });
    syncPlannedVisual = () => {
      lotsG.visible = sc.plannedEnabled && sc.state.showNeighbors;
      v.invalidate();
    };
    /** 区画の破線を作り直す（消えた家の区画は捨てる）。地面より少し上に、影を落とさない線で */
    const drawLots = () => {
      for (const o of lotsG.children) (o as THREE.Line).geometry.dispose();
      lotsG.clear();
      const present = new Set(sc.plannedList().map((b) => sc.keyOf(b)));
      for (const k of [...lotStore.keys()]) if (!present.has(k)) lotStore.delete(k);
      for (const [k, { lot }] of lotStore) {
        if (lot.length < 3) continue;
        const pts = lot.map((p) => sc.toWorld(p.e, p.n, 0.08));
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...pts, pts[0]]), lotMat);
        line.computeLineDistances();
        line.castShadow = false;
        line.userData.noShadow = true;
        line.userData.plannedLot = k;
        line.renderOrder = 4;
        lotsG.add(line);
      }
      syncPlannedVisual();
    };
    const plPresetSel = h(
      'select',
      { class: 'sunpl-preset', title: '置く家の形（寸法は一般的な建売・分譲住宅の目安。置いた後で家をクリックすると直せます）' },
      ...PLANNED_PRESETS.map((p) => h('option', { value: p.id, selected: p.id === plannedChoice.preset }, plannedPresetOption(p.id))),
    ) as HTMLSelectElement;
    plPresetSel.addEventListener('change', () => {
      if (isPlannedPresetId(plPresetSel.value)) plannedChoice.preset = plPresetSel.value;
    });
    const plBtn = h('button', { class: 'btn sm block sunpl-arm', style: 'margin-top:2px' }, PLANNED_MODE_LABEL) as HTMLButtonElement;
    const plIncl = h('input', { type: 'checkbox', class: 'sunpl-include', checked: sc.plannedEnabled }) as HTMLInputElement;
    const plList = h('div', { class: 'sunpl-list' });
    let plArmed = false;
    let plPop: HTMLElement | null = null;
    let plFill: (() => void) | null = null;
    /** 想定の家を置く・並べるときは「想定の建物を含める」をオンにする（置いた家が見えないと分からない） */
    const ensurePlannedOn = () => {
      if (sc.plannedEnabled) return;
      sc.setPlannedEnabled(true);
      plIncl.checked = true;
      afterEdit();
      toast(PLANNED_ENABLED_ON_MSG, 'info', 8000);
    };
    const ensureNeighborsShown = () => {
      if (sc.state.showNeighbors) return;
      sc.state.showNeighbors = true;
      if (toggleInputs.showNeighbors) toggleInputs.showNeighbors.checked = true;
      sc.applyVisibility();
      syncPlannedVisual();
    };
    const setPlannedArmed = (on: boolean) => {
      if (on === plArmed) return;
      if (on) {
        // 敷地をクリック・2 点合わせ・建物を選んで隠すと同時に有効にしない（1 クリックが両方に効いてしまう）
        setPlacing(false);
        extPanel?.cancelTwoPoint();
        setHideMode(false);
        closePop();
        closePlannedEditor();
        ensurePlannedOn();
        ensureNeighborsShown();
      }
      plArmed = on;
      plBtn.classList.toggle('dark', on);
      plBtn.textContent = on ? PLANNED_MODE_ARMED : PLANNED_MODE_LABEL;
      canvasEl.style.cursor = on ? 'crosshair' : '';
      if (on) toast(PLANNED_MODE_GUIDE, 'info', 8000);
    };
    plBtn.addEventListener('click', async () => {
      if (plArmed) {
        setPlannedArmed(false);
        return;
      }
      // 航空写真の上で置く（読めなくても地面には置ける）
      if (!sc.state.aerialLoaded) await ensureAerial();
      setPlannedArmed(true);
    });
    /** 画面の点の、水平な面（既定は地面 y = 0）の上の点 */
    const groundPoint = (x: number, y: number, plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)): THREE.Vector3 | null => {
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndcAt(x, y), v.camera);
      return rc.ray.intersectPlane(plane, new THREE.Vector3());
    };
    /** クリックした所（航空写真、無ければ地面）に、選んだ形の家を計画の建物と平行に置く */
    const placePlannedAt = (x: number, y: number) => {
      const hit = sc.pickAerial(ndcAt(x, y)) ?? groundPoint(x, y);
      const en = hit ? sc.fromWorld(hit) : null;
      if (!en || Math.hypot(en.e, en.n) > PLANNED_MAX_DIST) {
        toast('建物のまわりの地面（航空写真）の上をクリックしてください');
        return;
      }
      const id = currentPresetId();
      sc.addPlanned(houseFromPreset(id, en.e, en.n, planRot()));
      afterEdit();
      toast(`想定の家「${plannedPreset(id).label}」を置きました（続けて置けます。置いた家をクリックすると直せます）`, 'ok');
    };
    const editPlanned = (key: string, patch: Partial<Omit<PlannedHouse, 'id'>>, msg?: string): boolean => {
      if (!sc.updatePlanned(key, patch)) {
        plFill?.();
        return false;
      }
      afterEdit();
      if (msg) toast(msg, 'ok');
      return true;
    };
    const removePlannedKey = (key: string) => {
      const name = plannedByKey(key)?.label ?? PLANNED_DEFAULT_LABEL;
      if (key === plKey) closePlannedEditor();
      if (!sc.removePlanned(key)) return;
      lotStore.delete(key);
      drawLots();
      afterEdit();
      toast(`「${name}」を削除しました`, 'ok');
    };
    const rotatePlanned = (key: string, d: number) => {
      const p = plannedByKey(key)?.planned;
      if (p) editPlanned(key, { rotDeg: rotatedDeg(p.rotDeg, d) });
    };
    const clearAllPlanned = () => {
      endDrag(false);
      closePlannedEditor();
      const n = sc.clearPlanned();
      if (!n) return;
      lotStore.clear();
      drawLots();
      afterEdit();
      toast(`想定の家を ${n} 棟消しました`, 'ok');
    };
    /** 家の中ほどの画面の位置（画面の外・カメラの後ろなら null） */
    const screenOfPlanned = (b: PlannedBuilding): { x: number; y: number } | null => {
      const p = b.planned;
      const w = sc.toWorld(p.ce, p.cn, p.ridgeHeight / 2).project(v.camera);
      if (w.z < -1 || w.z > 1 || Math.abs(w.x) > 1 || Math.abs(w.y) > 1) return null;
      const r = canvasEl.getBoundingClientRect();
      return { x: r.left + ((w.x + 1) / 2) * r.width, y: r.top + ((1 - w.y) / 2) * r.height };
    };
    const markPlannedRows = () => plList.querySelectorAll<HTMLElement>('.sunpl-row').forEach((r) => r.classList.toggle('on', r.dataset.key === plKey));
    closePlannedEditor = () => {
      if (!plPop && !plKey) return;
      plPop?.remove();
      plPop = null;
      plFill = null;
      plKey = null;
      if (canvasEl.style.cursor === 'move') canvasEl.style.cursor = '';
      syncHighlight();
      markPlannedRows();
    };
    /**
     * 想定の家の編集の案内（名前・形・幅・奥行・向き・屋根・軒高・最高高さ・勾配（寸）・回転・複製・削除）。at の近く（無ければ家の上）に出す。
     * 欄は変更（change）で確定し、値は clampHouse で整えて欄に戻す
     */
    const openPlannedEditor = (key: string, at?: { x: number; y: number }) => {
      closePop();
      closePlannedEditor();
      const b = plannedByKey(key);
      if (!b) return;
      plKey = key;
      syncHighlight();
      markPlannedRows();
      const s = ctx.stage.getBoundingClientRect();
      const pos = at ?? screenOfPlanned(b) ?? { x: s.left + 16, y: s.top + 64 };
      const left = Math.max(8, Math.min(s.width - 316, pos.x - s.left + 14));
      const top = Math.max(8, Math.min(s.height - 470, pos.y - s.top + 14));
      const title = h('h5');
      const where = h('div', { class: 'hint' });
      const nameIn = h('input', { type: 'text', class: 'sunpl-name', maxlength: PLANNED_LABEL_MAX, placeholder: PLANNED_DEFAULT_LABEL }) as HTMLInputElement;
      const presetSel = h('select', { class: 'sunpl-ed-preset' }, h('option', { value: '' }, '—（手入力）'), ...PLANNED_PRESETS.map((p) => h('option', { value: p.id }, p.label))) as HTMLSelectElement;
      const num = (cls: string, min: number, max: number, step: number) => h('input', { type: 'number', class: cls, min, max, step }) as HTMLInputElement;
      const wIn = num('sunpl-w', 1, 300, 0.1);
      const dIn = num('sunpl-d', 1, 300, 0.1);
      const rotIn = num('sunpl-rot', 0, 359, 1);
      const eaveIn = num('sunpl-eave', 1, 300, 0.1);
      const ridgeIn = num('sunpl-ridge', 1, 300, 0.1);
      const pitchIn = num('sunpl-pitch', 0, PITCH_MAX_SUN, 0.5);
      pitchIn.title = '屋根の勾配（寸 = 水平 10 に対する立ち上がり。4 寸 ≈ 21.8°）。入れると最高高さを計算します（切妻・寄棟は奥行の半分、片流れは奥行＋軒の出が水平距離）';
      const roofSel = h('select', { class: 'sunpl-roof' }, ...ROOF_TYPES.map((r) => h('option', { value: r }, ROOF_LABEL[r]))) as HTMLSelectElement;
      const fill = () => {
        const cur = plannedByKey(key);
        if (!cur) return;
        const p = cur.planned;
        title.textContent = cur.label ?? PLANNED_DEFAULT_LABEL;
        where.textContent = `${neighborWhere(cur)}・未建築（仮の形状）${sc.plannedEnabled ? '' : '・今は影・解析に含めていません'}`;
        nameIn.value = p.label ?? '';
        presetSel.value = p.preset ?? '';
        wIn.value = m1(p.width);
        dIn.value = m1(p.depth);
        rotIn.value = String(Math.round(p.rotDeg * 10) / 10);
        roofSel.value = p.roof;
        eaveIn.value = m1(p.eaveHeight);
        ridgeIn.value = m1(p.ridgeHeight);
        pitchIn.value = String(pitchSun(p));
        // 陸屋根は最高高さ = 軒高（軒高の欄で変える）。勾配も無い
        ridgeIn.disabled = p.roof === 'flat';
        pitchIn.disabled = p.roof === 'flat';
      };
      const commitNum = (inp: HTMLInputElement, name: 'width' | 'depth' | 'rotDeg' | 'eaveHeight' | 'ridgeHeight') =>
        inp.addEventListener('change', () => {
          const val = parseFieldNumber(inp.value);
          const cur = plannedByKey(key)?.planned;
          if (!cur) return;
          if (val == null) {
            toast('数字で入力してください', 'error');
            fill();
            return;
          }
          const patch: Partial<PlannedHouse> = { [name]: val };
          // 最高高さを軒より低くしたら、軒も同じ比で下げる（棟 = 軒の勾配屋根は平らに見える）
          if (name === 'ridgeHeight' && val < cur.eaveHeight && cur.ridgeHeight > 0) patch.eaveHeight = (cur.eaveHeight * val) / cur.ridgeHeight;
          editPlanned(key, patch);
        });
      commitNum(wIn, 'width');
      commitNum(dIn, 'depth');
      commitNum(rotIn, 'rotDeg');
      commitNum(eaveIn, 'eaveHeight');
      commitNum(ridgeIn, 'ridgeHeight');
      // 勾配（寸）→ 最高高さ（軒高はそのまま）
      pitchIn.addEventListener('change', () => {
        const val = parseFieldNumber(pitchIn.value);
        const cur = plannedByKey(key)?.planned;
        if (!cur) return;
        const ridge = val == null ? null : ridgeFromPitch(cur, val);
        if (ridge == null) {
          toast('勾配は 0 以上の数（寸）で入力してください', 'error');
          fill();
          return;
        }
        editPlanned(key, { ridgeHeight: ridge });
      });
      nameIn.addEventListener('change', () => editPlanned(key, { label: nameIn.value }));
      presetSel.addEventListener('change', () => {
        if (!isPlannedPresetId(presetSel.value)) {
          fill();
          return;
        }
        editPlanned(key, presetPatch(presetSel.value), `「${plannedPreset(presetSel.value).label}」の形にしました`);
      });
      roofSel.addEventListener('change', () => {
        const cur = plannedByKey(key)?.planned;
        if (cur && isRoofType(roofSel.value)) editPlanned(key, roofPatch(cur, roofSel.value));
      });
      // Enter で確定（欄から外れるので change が来る）。Esc は入力中の値を捨てて閉じる（閉じるのは onNbKey）。
      // 欄の中の R・Delete は家に効かせない（onPlannedKey が欄を除く）
      for (const inp of [nameIn, wIn, dIn, rotIn, eaveIn, ridgeIn, pitchIn])
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            inp.blur();
          } else if (ev.key === 'Escape') fill();
        });
      plPop = h(
        'div',
        { class: 'pop sunnb-pop sunpl-pop', style: `left:${left}px;top:${top}px`, 'data-key': key },
        h('div', { class: 'sunnb-pop-head' }, title, h('button', { class: 'icon-btn', title: '閉じる（Esc）', onclick: () => closePlannedEditor() }, '×')),
        where,
        field('名前', nameIn),
        field('形（プリセット）', presetSel),
        h('div', { class: 'sunpl-grid' }, field('幅（棟の向き）m', wIn), field('奥行 m', dIn), field('向き（棟の方位 °）', rotIn), field('屋根', roofSel), field('軒高 m', eaveIn), field('最高高さ m', ridgeIn), field('勾配 寸', pitchIn)),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn sm', title: '上から見て時計回りに 90° 回します（R。Shift+R で反時計回り）', onclick: () => rotatePlanned(key, 90) }, '↻ 90°'),
          h(
            'button',
            {
              class: 'btn sm',
              title: '同じ家を棟の向きに隣へ並べて置きます（分譲地の並び）',
              onclick: () => {
                const p = plannedByKey(key)?.planned;
                if (!p) return;
                const r = plPop?.getBoundingClientRect();
                const k2 = sc.addPlanned(duplicatePlanned(p));
                afterEdit();
                toast('想定の家を複製しました（棟の向きに隣へ並べています）', 'ok');
                openPlannedEditor(k2, r ? { x: r.left - 14, y: r.top - 14 } : undefined);
              },
            },
            '複製',
          ),
          h('button', { class: 'btn sm ghost', title: 'この家を消します（Delete）', onclick: () => removePlannedKey(key) }, '削除'),
        ),
        h('div', { class: 'hint' }, PLANNED_EDITOR_HINT),
      );
      plFill = fill;
      fill();
      ctx.stage.appendChild(plPop);
      placeFloating(plPop, ctx.stage, pos.x, pos.y, { bottomBar: bar });
    };

    // ---- 選んだ想定の家のドラッグ（地面の上で動かす。押した所から 3 px 動かしたら移動、それまではクリック）
    let drag: { key: string; pointerId: number; x: number; y: number; plane: THREE.Plane; start: THREE.Vector3; delta: THREE.Vector3; moved: boolean; controls: boolean } | null = null;
    const plannedMeshes = (key: string) => [...sc.neighborGroup.children, ...sc.ghostGroup.children].filter((o) => o.userData.neighborKey === key);
    /** つかんだ所の高さ（屋根をつかめば屋根の高さの面で動かすので、カーソルの下の点が付いてくる） */
    const grabHeight = (key: string, x: number, y: number): number => {
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndcAt(x, y), v.camera);
      const hit = rc.intersectObjects(plannedMeshes(key).filter((o) => !o.userData.shadowOnly), false)[0];
      return hit ? hit.point.y : 0;
    };
    const startDrag = (e: PointerEvent): boolean => {
      if (!plKey || plArmed || hideMode || otherModeArmed() || e.shiftKey) return false;
      const hit = pickAt(e.clientX, e.clientY);
      if (!hit || hit.hidden || hit.key !== plKey) return false;
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -grabHeight(plKey, e.clientX, e.clientY));
      const start = groundPoint(e.clientX, e.clientY, plane);
      if (!start) return false;
      drag = { key: plKey, pointerId: e.pointerId, x: e.clientX, y: e.clientY, plane, start, delta: new THREE.Vector3(), moved: false, controls: v.controls.enabled };
      // 視点を動かさない（OrbitControls はこの後の pointerdown で enabled を見る）
      v.controls.enabled = false;
      try {
        canvasEl.setPointerCapture(e.pointerId);
      } catch {
        // 合成イベントなど
      }
      return true;
    };
    const moveDrag = (e: PointerEvent): boolean => {
      if (!drag || e.pointerId !== drag.pointerId) return false;
      if (!drag.moved && isClick(drag, { x: e.clientX, y: e.clientY })) return true;
      const p = groundPoint(e.clientX, e.clientY, drag.plane);
      if (!p) return true;
      drag.moved = true;
      drag.delta.copy(p).sub(drag.start).setY(0);
      // 動かしている間はメッシュだけずらす（離したときに一度だけ作り直す）
      for (const o of plannedMeshes(drag.key)) o.position.copy(drag.delta);
      canvasEl.style.cursor = 'move';
      v.invalidate();
      return true;
    };
    /** ドラッグを終える（commit: 動かしたなら家の位置を確定）。戻り値: ドラッグ中だったか・動かしたか */
    function endDrag(commit: boolean): { moved: boolean } | null {
      const dg = drag;
      if (!dg) return null;
      drag = null;
      try {
        canvasEl.releasePointerCapture(dg.pointerId);
      } catch {
        // 既に外れている
      }
      v.controls.enabled = dg.controls;
      for (const o of plannedMeshes(dg.key)) o.position.set(0, 0, 0);
      v.invalidate();
      if (dg.moved && commit) {
        const a = sc.fromWorld(dg.start);
        const b = sc.fromWorld(dg.start.clone().add(dg.delta));
        const p = plannedByKey(dg.key)?.planned;
        if (p) editPlanned(dg.key, { ce: p.ce + b.e - a.e, cn: p.cn + b.n - a.n });
      }
      return { moved: dg.moved };
    }
    /** 選んだ家の上ではカーソルを「移動」に（他のモードの間は触らない） */
    let hoverT = 0;
    const plannedHover = (e: PointerEvent) => {
      if (!plKey || plArmed || hideMode || otherModeArmed() || drag || e.buttons) return;
      const now = performance.now();
      if (now - hoverT < 60) return;
      hoverT = now;
      const cur = canvasEl.style.cursor;
      if (cur !== '' && cur !== 'move') return;
      const hit = pickAt(e.clientX, e.clientY);
      canvasEl.style.cursor = hit && hit.key === plKey ? 'move' : '';
    };
    // R / Shift+R で 90° 回転・Delete で削除（選んだ想定の家。欄に入力中は効かせない）。3DS の R（sunExternal）より先に受けて止める
    const onPlannedKey = (e: KeyboardEvent) => {
      if (!plKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        e.stopPropagation();
        if (!drag) rotatePlanned(plKey, e.shiftKey ? -90 : 90);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        endDrag(false);
        removePlannedKey(plKey);
      }
    };
    window.addEventListener('keydown', onPlannedKey, true);

    // ---- 敷地の隣に並べる（PDF の敷地の長方形と同じ大きさの区画を、選んだ辺の側に。道路の辺は道路の向かい）
    const sideChecks: Partial<Record<PlanSide, HTMLInputElement>> = {};
    const sideBox = h('div', { class: 'sunpl-sides' });
    let sidesSig = '';
    const currentRoads = () => lotRoads(state.model?.site?.roads, v.state!.site.roadDir);
    /** 辺の選択肢（方位の名前は真北の角度・接道で変わるので、変わったときだけ作り直す） */
    const renderLotSides = (force = false) => {
      const roads = currentRoads();
      const na = state.model!.northAngleDeg;
      const sig = JSON.stringify([roads, Math.round(na * 100)]);
      if (!force && sig === sidesSig) return;
      sidesSig = sig;
      clear(sideBox);
      const chosen = plannedChoice.sides ?? defaultLotSides(roads);
      for (const s of PLAN_SIDES) {
        const cb = h('input', { type: 'checkbox', checked: chosen.includes(s), 'data-side': s }) as HTMLInputElement;
        cb.addEventListener('change', () => (plannedChoice.sides = PLAN_SIDES.filter((x) => sideChecks[x]?.checked)));
        sideChecks[s] = cb;
        const road = roads.widths[s];
        sideBox.appendChild(
          h(
            'label',
            { class: `check sunpl-side${road != null ? ' road' : ''}`, title: road != null ? `道路（幅 約 ${road.toFixed(1)} m）の向かいの区画に置きます` : '敷地と同じ大きさの区画を隣に並べて置きます' },
            cb,
            lotSideLabel(s, roads, na),
          ),
        );
      }
    };
    const sidesBtn = h('button', { class: 'btn sm block sunpl-sides-btn' }, PLANNED_SIDES_BUTTON) as HTMLButtonElement;
    sidesBtn.addEventListener('click', () => {
      const sides = PLAN_SIDES.filter((s) => sideChecks[s]?.checked);
      if (!sides.length) {
        toast(PLANNED_NO_SIDES_MSG, 'info', 8000);
        return;
      }
      endDrag(false);
      setPlannedArmed(false);
      closePlannedEditor();
      ensurePlannedOn();
      ensureNeighborsShown();
      const roads = currentRoads();
      const na = state.model!.northAngleDeg;
      const id = currentPresetId();
      const placed: string[] = [];
      const failed: string[] = [];
      let replaced = 0;
      for (const L of siteSideLots(v.state!.site, sides, roads)) {
        // 同じ側に前に並べた家は置き直す（2 回押しても重ならない）
        for (const [k, rec] of [...lotStore]) {
          if (rec.side !== L.side) continue;
          if (sc.removePlanned(k)) replaced++;
          lotStore.delete(k);
        }
        const lot = L.corners.map((c) => {
          const p = sc.fromWorld(new THREE.Vector3(c.x, 0, c.z));
          return { e: p.e, n: p.n };
        });
        const label = sideLotLabel(L, na);
        const house = houseInLot(lot, { preset: id, frontEdgeIndex: L.frontEdge, label });
        if (!house) {
          failed.push(planSideCompass(L.side, na));
          continue;
        }
        lotStore.set(sc.addPlanned(house), { side: L.side, lot });
        placed.push(label);
      }
      drawLots();
      if (placed.length || replaced) afterEdit();
      if (placed.length)
        toast(
          `${replaced ? '置き直しました' : '敷地の隣に想定の家を置きました'}（${placed.join('・')}。区画は青の破線。家をクリックすると大きさ・向き・高さを直せます）${failed.length ? `。${failed.join('・')}側は区画が小さく置けませんでした` : ''}`,
          'ok',
          8000,
        );
      else toast(`区画が小さく、想定の家を置けませんでした（${failed.join('・')}側）`, 'error', 8000);
    });

    // ---- 一覧（編集・削除）と「想定の建物を含める」
    plIncl.addEventListener('change', () => {
      const on = plIncl.checked;
      if (!on) {
        endDrag(false);
        setPlannedArmed(false);
        closePlannedEditor();
      }
      if (!sc.setPlannedEnabled(on)) return;
      afterEdit();
      toast(on ? '想定の家を影・解析に含めました' : '想定の家を影・解析から外しました（一覧には残しています。チェックで戻せます）', 'ok');
    });
    const renderPlannedList = () => {
      // 作り直す行の上にマウスがあっても mouseleave は来ないので、指し示しはここで外す
      if (plHover) {
        plHover = null;
        syncHighlight();
      }
      clear(plList);
      plIncl.checked = sc.plannedEnabled;
      const list = sc.plannedList();
      if (!list.length) {
        plList.appendChild(h('p', { class: 'hint sunpl-empty' }, 'まだ置いていません。'));
        return;
      }
      const on = sc.plannedEnabled;
      plList.append(
        h('div', { class: 'sunpl-list-head' }, h('b', null, plannedListTitle(list.length)), on ? null : h('span', { class: 'hint' }, '今は影・解析に含めていません'), h('button', { class: 'btn sm ghost', onclick: clearAllPlanned }, 'すべて消す')),
        ...list.map((b) => {
          const k = sc.keyOf(b);
          return h(
            'div',
            {
              class: `sunpl-row${k === plKey ? ' on' : ''}${on ? '' : ' off'}`,
              'data-key': k,
              onmouseenter: () => {
                plHover = k;
                syncHighlight();
              },
              onmouseleave: () => {
                if (plHover !== k) return;
                plHover = null;
                syncHighlight();
              },
            },
            h(
              'div',
              { class: 'sunpl-row-name' },
              h('b', null, b.label ?? PLANNED_DEFAULT_LABEL),
              h('span', { class: 'hint' }, plannedSummary(b.planned)),
              h('span', { class: 'hint' }, `${neighborWhere(b)}${lotStore.has(k) ? '・区画あり' : ''}${b.hidden ? '・隠しています' : ''}`),
            ),
            h(
              'div',
              { class: 'sunpl-row-acts' },
              h('button', { class: 'btn sm', title: '大きさ・向き・高さ・屋根を直します', onclick: () => openPlannedEditor(k) }, '編集'),
              h('button', { class: 'btn sm ghost', onclick: () => removePlannedKey(k) }, '削除'),
            ),
          );
        }),
      );
    };
    stopPlannedUI = () => {
      endDrag(false);
      setPlannedArmed(false);
      closePlannedEditor();
    };
    refreshPlanned = () => {
      if (plKey && !plannedByKey(plKey)) closePlannedEditor();
      renderPlannedList();
      plFill?.();
      drawLots();
      renderLotSides();
    };
    // ---- 要確認の建物（冬至の日影で敷地にかかる近隣を影の長い順に。現地で高さを測って確定する） ----
    const keyList = h('div', { class: 'sunkey-list' });
    renderKeyList = () => {
      clear(keyList);
      if (!sc.state.neighbors.length) {
        keyList.appendChild(h('p', { class: 'hint' }, '周辺建物を読み込むと、敷地に影を落とす建物を影の長い順に出します'));
        return;
      }
      const rows = sc.keyNeighbors().slice(0, 12);
      if (!rows.length) {
        keyList.appendChild(h('p', { class: 'hint' }, '冬至の 8〜16 時に敷地へ影を落とす建物はありません'));
        return;
      }
      const open = rows.filter((r) => !sc.isConfirmed(r.b)).length;
      keyList.appendChild(h('div', { class: 'hint' }, `影を落とす建物 ${rows.length} 棟（未確定 ${open}）`));
      // 高さの出どころの内訳（推定が残っていれば、現地で確かめる建物が分かる）
      keyList.appendChild(h('div', { class: 'hint basis-line' }, `${basisSummary(rows.map((r) => sc.effective(r.b)))}。推定の建物は、クリックして階数・高さを現地で確かめると確かな影になります`));
      for (const r of rows) {
        const eff = sc.effective(r.b);
        const key = sc.keyOf(r.b);
        keyList.appendChild(
          h(
            'button',
            {
              class: `sunkey-row${sc.isConfirmed(r.b) ? ' done' : ''}`,
              title: 'クリックで高さ・屋根を直す・確定する',
              onclick: () => {
                const sr = ctx.stage.getBoundingClientRect();
                openPop(key, sr.left + sr.width / 2, sr.top + 80);
              },
            },
            h('b', null, neighborTitle(r.b)),
            h('span', { class: `acc-tag acc-${accuracyOf(eff)}` }, ACCURACY_LABEL[accuracyOf(eff)]),
            h('span', { class: 'meta' }, `${neighborWhere(r.b)}・高さ ${sc.heightOf(r.b).toFixed(1)} m・冬至の日影 ${r.hours} 時間`),
          ),
        );
      }
    };
    const keyBlock = h(
      'div',
      { class: 'sunkey-block' },
      h('div', { class: 'field-label', style: 'margin-top:8px' }, '要確認の建物（冬至の日影の長い順）'),
      h('p', { class: 'hint', style: 'margin:0 0 2px' }, '上の建物ほど影への効きが大きい建物です。現地で高さを測れたら、クリックして「実測で確定」を押してください（資料・日影図の脚注に明記されます）。'),
      keyList,
    );
    renderKeyList();
    const plannedBlock = h(
      'div',
      { class: 'sunpl-block' },
      h('div', { class: 'sunpl-title' }, PLANNED_BLOCK_TITLE),
      h('p', { class: 'hint', style: 'margin:0 0 2px' }, '分譲地などで、まだ建っていない隣の家を「建った想定」で置けます（未建築・仮の形状）。置いた家は影・部屋の日当たり・日照時間マップに入り、結果とプレゼン資料に「想定」と注記します'),
      field('置く家の形', plPresetSel),
      plBtn,
      h('div', { class: 'field-label', style: 'margin-top:10px' }, '敷地の隣に並べる（分譲地の区画を想定）'),
      sideBox,
      sidesBtn,
      h('span', { class: 'hint' }, '図面の敷地と同じ大きさの区画を選んだ側に並べ、それぞれに上の形の家を置きます（隣地側 1 m・道路側 2 m 離し、建ぺい率 50% 以内。余裕があれば北に寄せます）。道路の側は道路の幅だけ離した向かいの区画です。区画は青の破線で表示します'),
      h('label', { class: 'check sunpl-include-row' }, plIncl, PLANNED_INCLUDE_LABEL),
      plList,
    );
    renderLotSides(true);
    const drawRect = () => {
      if (!rect) {
        selRect.style.display = 'none';
        return;
      }
      const s = ctx.stage.getBoundingClientRect();
      selRect.style.display = 'block';
      selRect.style.left = `${Math.min(rect.x0, rect.x1) - s.left}px`;
      selRect.style.top = `${Math.min(rect.y0, rect.y1) - s.top}px`;
      selRect.style.width = `${Math.abs(rect.x1 - rect.x0)}px`;
      selRect.style.height = `${Math.abs(rect.y1 - rect.y0)}px`;
    };
    function cancelRect() {
      if (!rect) return;
      // 範囲選択を途中でやめた（Esc・モードの終了）後の pointerup をクリックとして扱わない
      nbDown = null;
      try {
        canvasEl.releasePointerCapture(rect.pointerId);
      } catch {
        // 既に外れている
      }
      v.controls.enabled = rect.controls;
      rect = null;
      drawRect();
    }
    const selectInRect = (r: { x0: number; y0: number; x1: number; y1: number }) => {
      const cr = canvasEl.getBoundingClientRect();
      const pts = sc.selectableCentroids().map((c) => {
        const p = c.world.clone().project(v.camera);
        // カメラの後ろ（z > 1）は投影が裏返るので除く
        if (p.z < -1 || p.z > 1) return { key: c.key, x: NaN, y: NaN };
        return { key: c.key, x: cr.left + ((p.x + 1) / 2) * cr.width, y: cr.top + ((1 - p.y) / 2) * cr.height };
      });
      const keys = keysInRect(pts, { x: r.x0, y: r.y0 }, { x: r.x1, y: r.y1 });
      for (const k of keys) selected.add(k);
      syncHighlight();
      renderBar();
      if (!keys.length) toast('範囲の中に建物がありません（建物の中心が入るように囲んでください）');
    };
    const onNbDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (eraseDrawActive()) {
        nbDown = null;
        return;
      }
      nbDown = { x: e.clientX, y: e.clientY, busy: otherModeArmed() };
      // 選んだ想定の家の上で押したら、動かしたときにドラッグで移動（視点は動かさない）
      if (startDrag(e)) return;
      if (hideMode && e.shiftKey) {
        // Shift+ドラッグは範囲選択（視点の移動にしない: OrbitControls はこの後の pointerdown で enabled を見る）
        rect = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, pointerId: e.pointerId, controls: v.controls.enabled };
        v.controls.enabled = false;
        try {
          canvasEl.setPointerCapture(e.pointerId);
        } catch {
          // 合成イベントなど
        }
        drawRect();
      }
    };
    const onNbMove = (e: PointerEvent) => {
      if (moveDrag(e)) return;
      if (!rect || e.pointerId !== rect.pointerId) {
        plannedHover(e);
        return;
      }
      rect.x1 = e.clientX;
      rect.y1 = e.clientY;
      drawRect();
    };
    const onNbUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      // 想定の家のドラッグ: 動かしたら位置を確定して終わり。動かさなければふつうのクリック（同じ家の案内を開き直す）
      if (drag && e.pointerId === drag.pointerId && endDrag(true)?.moved) {
        nbDown = null;
        return;
      }
      const d = nbDown;
      nbDown = null;
      const up = { x: e.clientX, y: e.clientY };
      if (rect) {
        const r = { ...rect, x1: up.x, y1: up.y };
        cancelRect();
        if (d && !isClick(d, up)) {
          selectInRect(r);
          return;
        }
      }
      // 想定の家を置くモード: クリックした所に置く（ドラッグは視点の操作）
      if (plArmed) {
        if (d && !d.busy && isClick(d, up)) placePlannedAt(up.x, up.y);
        return;
      }
      if (!d || d.busy || otherModeArmed() || !isClick(d, up)) return;
      const hit = pickAt(up.x, up.y);
      if (hideMode) {
        if (hit) toggleSel(hit.key);
        return;
      }
      if (hit && !hit.hidden) {
        // 想定の家は編集の案内（形・大きさ・向き・高さ）、ほかの建物は出典・高さ・隠す の案内
        if (sc.findByKey(hit.key)?.planned) openPlannedEditor(hit.key, up);
        else openPop(hit.key, up.x, up.y);
      } else {
        closePop();
        closePlannedEditor();
      }
    };
    const onNbCancel = () => {
      cancelRect();
      endDrag(false);
    };
    const onNbKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      closePop();
      setHideMode(false);
      stopPlannedUI();
    };
    canvasEl.addEventListener('pointerdown', onNbDown, true);
    canvasEl.addEventListener('pointermove', onNbMove, true);
    canvasEl.addEventListener('pointerup', onNbUp, true);
    canvasEl.addEventListener('pointercancel', onNbCancel, true);
    window.addEventListener('keydown', onNbKey);
    cleanupNeighborUI = () => {
      canvasEl.removeEventListener('pointerdown', onNbDown, true);
      canvasEl.removeEventListener('pointermove', onNbMove, true);
      canvasEl.removeEventListener('pointerup', onNbUp, true);
      canvasEl.removeEventListener('pointercancel', onNbCancel, true);
      window.removeEventListener('keydown', onNbKey);
      window.removeEventListener('keydown', onPlannedKey, true);
      cancelRect();
      stopPlannedUI();
      for (const o of lotsG.children) (o as THREE.Line).geometry.dispose();
      lotsG.clear();
      lotsG.removeFromParent();
      lotMat.dispose();
      closePop();
      hideMode = false;
      selected.clear();
      sc.onNeighborsChange = null;
      sc.setGhosts(false);
      sc.setPreview(null);
      sc.setHighlight([]);
      hideBar.remove();
      selRect.remove();
      canvasEl.style.cursor = '';
    };
    // 検証用（E2E）
    const dbg = (window as unknown as { __sunDebug?: Record<string, unknown> }).__sunDebug;
    if (dbg)
      dbg.neighbors = {
        /** 最後に選んだ取得元（建設地の変更・微調整で取り直すときの取得元） */
        lastSource: () => sc.lastSource,
        lastLoad: () => sc.lastLoad,
        lodCounts: () => sc.lastLoad?.plateau?.lodCounts ?? {},
        datasets: () => sc.lastLoad?.plateau?.datasets ?? [],
        /** 出典ごとの棟数と、実形状（mesh）を持つ建物の数 */
        counts: () => {
          const out: Record<string, number> = { mesh: 0 };
          for (const b of sc.state.neighbors) {
            out[b.source] = (out[b.source] ?? 0) + 1;
            if (b.mesh) out.mesh++;
          }
          return out;
        },
        load: (src: NeighborSourceChoice) => loadNeighbors(src),
        /** 点検用: Overpass の要素から街路（緑地・樹木）を作る */
        streetsFromOsm: (elements: unknown[]) => { sc.setStreetsFromOsm(elements); apply(true); },
        streetCounts: () => sc.streetCounts,
        addManual: (dirDeg: number, dist: number, height: number) => { sc.addManualNeighbor(dirDeg, dist, 8, 8, height); invalidateResults(); apply(true); refreshSightlines(); },
        sightlines: () => state.sun.sightlines ?? [],
        /** 建物ごとの足元の高さ（地形・高低差の設定）と敷地からの距離 */
        bases: () => sc.state.neighbors.filter((b) => !b.planned).map((b) => { const c = ringCentroid(b.ring); return { id: b.id, dist: Math.round(Math.hypot(c.e, c.n)), base: sc.groundLevelOf(b), height: sc.heightOf(b), label: b.label }; }),
      };
    if (dbg)
      dbg.terrain = {
        info: () => (sc.terrain ? { ...sc.terrain.stats, horizon: !!sc.terrain.horizon, horizonMax: sc.terrain.horizon ? Math.max(...Array.from(sc.terrain.horizon.elevDeg)) : 0, active: sc.terrainActive, radius: sc.neighborRadius() } : null),
        load: () => loadTerrain(),
        line: () => sc.terrainLine(),
        note: () => terrainNote.textContent,
        /** 3D の地形メッシュ（頂点数・表示・ワールドの箱） */
        mesh: () => {
          const m = sc.terrainGroup.children[0] as THREE.Mesh | undefined;
          if (!m) return null;
          const box = new THREE.Box3().setFromObject(m);
          return { vertices: m.geometry.getAttribute('position').count, visible: m.visible, min: box.min.toArray().map((x) => Math.round(x * 10) / 10), max: box.max.toArray().map((x) => Math.round(x * 10) / 10), photo: !!(m.material as THREE.MeshStandardMaterial).map };
        },
        /** ワールド XZ の地形の高さ */
        yAt: (x: number, z: number) => sc.terrainYWorld(x, z),
        /** 方位ごとの仰角（度）: 近くの地形（±160 m の格子）と遠方の地平線（±10 km） */
        profile: (step = 15) => {
          const t = sc.terrain;
          if (!t) return null;
          const near = horizonFromGrid(t.grid, t.stats.groundElev, 15);
          const out: Record<string, [number, number]> = {};
          for (let a = 0; a < 360; a += step) out[a] = [Math.round(near.elevDeg[a] * 10) / 10, t.horizon ? Math.round(t.horizon.elevDeg[a] * 10) / 10 : 0];
          return out;
        },
        /** 表示中の日の太陽の時刻表のうち、山の陰（遠方の地平線）で除かれた時刻 */
        blockedHours: () => {
          const d = sunDay();
          const all = sunSamplesForDay(d, { stepMin: 30, minElev: 0.5, centered: false });
          const kept = new Set(sunSamplesForDay(d, { stepMin: 30, minElev: 0.5, centered: false, horizon: sc.terrainActive ? (sc.terrain?.horizon ?? null) : null }).map((s) => s.h));
          return all.filter((s) => !kept.has(s.h)).map((s) => `${s.h}h ${s.elev.toFixed(1)}°/${s.az.toFixed(0)}°`);
        },
        /** 解析の遮蔽物に入る三角形の種別ごとの数（terrain が入っているか） */
        occluder: () => {
          const occ = buildOccluder(v, { context: true, trees: true });
          const out: Record<string, number> = {};
          for (const r of occ.ranges) out[r.kind] = (out[r.kind] ?? 0) + (r.end - r.start);
          disposeOccluder(occ);
          return out;
        },
      };
    if (dbg)
      dbg.neighborHide = {
        armed: () => hideMode,
        selected: () => [...selected],
        popKey: () => popKey,
        pick: (cx: number, cy: number) => pickAt(cx, cy),
      };
    if (dbg)
      dbg.planned = {
        armed: () => plArmed,
        editKey: () => plKey,
        dragging: () => !!drag,
        lots: () => [...lotStore.entries()].map(([key, r]) => ({ key, side: r.side, lot: r.lot })),
        /** 家の中ほどの画面の位置（クリック・ドラッグの検証用） */
        screen: (key: string) => {
          const b = plannedByKey(key);
          return b ? screenOfPlanned(b) : null;
        },
      };
    renderBar();
    renderHiddenList();
    renderNbNotes();
    renderTerrainNote();
    // 保存した案件を開いた・ステップに戻ったとき: 周辺建物はあるのに地形がまだなら裏で読む（街路と同じ）
    if (sc.state.neighbors.some((b) => !b.planned) && !sc.state.terrainLoaded && sc.state.showTerrain && state.site.address !== DEFAULT_SITE.address) setTimeout(() => void ensureTerrain(), 0);
    // 想定の家の一覧・区画の破線（ステップを出入りしても SunContext と viewer に残っている）
    refreshPlanned();
    /** 敷地と道路・隣地の高低差: 入力（図面読込の「接道・敷地」と同じ）と、建設地が決まっていれば国土地理院の標高からの推定 */
    const levelsFold = () => {
      const m = state.model!;
      const afterLevels = () => {
        emit('model');
        v.rebuildLandscape(state.model!);
        // 地理院の地形のならしを、入れた地形（傾斜地）に合わせ直す
        sc.reflattenTerrain();
        sc.buildNeighbors();
        invalidateResults();
        apply(true);
      };
      const siteKnown = state.site.address !== DEFAULT_SITE.address;
      return fold(
        '敷地と道路の高低差',
        { open: hasLevels(m.siteLevels), cls: 'sun-main', meta: levelsSummary(m.siteLevels, m.northAngleDeg).length ? 'あり' : '' },
        h('p', { class: 'hint', style: 'margin:0 0 4px' }, '道路や隣地と敷地の地面の高さが違うとき。パースは擁壁・玄関の階段・道路の高さの駐車場に、日照は周辺建物の足元の高さ（高い隣地の家は影が長い）に反映します。'),
        siteLevelsPanel(m, {
          onChange: afterLevels,
          lat: siteLatLon(state.site).lat,
          estimateTerrain: siteKnown
            ? async () => {
                const model = state.model!;
                const t = await estimateSiteTerrainFromDem(model, (p) => sc.fromWorld(p), siteLatLon(state.site));
                const c = terrainCtx(model);
                if (!t || !c) {
                  toast('標高データから傾斜の下地を作れませんでした（建物の外形が読めていません）', 'error', 6000);
                  return false;
                }
                const lv = (model.siteLevels ??= {});
                lv.terrain = t;
                lv.source = 'dem';
                lv.note = '国土地理院の標高（5 m 程度の格子）から作った下地。擁壁の段・細かな起伏は入っていないので、測量・現地で直してください';
                commitTerrain(model, c);
                afterLevels();
                toast(`標高から傾斜の下地を作りました（高さの点 ${t.points.length} 個・建物の地盤 ${(t.glMm / 1000).toFixed(2)} m）`, 'ok', 8000);
                return true;
              }
            : undefined,
          estimateHint: siteKnown ? undefined : '住所を決める（上の建設地）と、国土地理院の標高データから高低差を推定できます。',
          estimate: siteKnown
            ? async () => {
                const model = state.model!;
                const lv = await estimateSiteLevelsFromDem(model, (p) => sc.fromWorld(p), siteLatLon(state.site));
                if (!lv) {
                  toast('標高データから高低差を決められませんでした（建物の外形が読めていません）', 'error', 6000);
                  return false;
                }
                const next: typeof model.siteLevels = { ...(model.siteLevels ?? {}), source: 'dem', note: lv.note };
                if (lv.roadMm) next.roadMm = lv.roadMm;
                else delete next.roadMm;
                if (lv.neighborMm) next.neighborMm = lv.neighborMm;
                else delete next.neighborMm;
                model.siteLevels = next;
                afterLevels();
                const lines = levelsSummary(model.siteLevels, model.northAngleDeg);
                toast(lines.length ? `標高から推定しました: ${lines.join('、')}` : '標高データでは、敷地のまわりに目立つ高低差はありません（誤差の範囲）', 'ok', 8000);
                return true;
              }
            : undefined,
        }),
      );
    };
    side.append(
      fold(
        '周辺環境',
        { open: true, cls: 'sun-main' },
        h(
          'div',
          { class: 'btn-row' },
          // PLATEAU（実測の高さ・形状）を既定に。国土地理院・OSM は手動で選ぶ退路
          h('button', { class: 'btn sm primary', title: '国土交通省 PLATEAU 3D都市モデルの実測の高さ・形状。無い地域は国土地理院の建物（高さは推定）に自動で切り替えます', onclick: () => loadNeighbors('plateau') }, '周辺建物を取得'),
          h('button', { class: 'btn sm', onclick: loadAerial }, '航空写真'),
        ),
        nbNotes,
        toggles,
        terrainNote,
        FEATURES.googleEarth && earthBlock,
        h(
          'details',
          { class: 'sub-fold' },
          h('summary', null, '取得元を変える（国土地理院・OSM・推定の屋根）'),
          h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn sm', title: '国土交通省 PLATEAU 3D都市モデル（実測の高さ・形状）', onclick: () => loadNeighbors('plateau') }, NEIGHBOR_SOURCE_BUTTON.plateau),
            h('button', { class: 'btn sm', title: '国土地理院の地図の建物（高さは建物の種類からの推定）', onclick: () => loadNeighbors('gsi') }, NEIGHBOR_SOURCE_BUTTON.gsi),
            h('button', { class: 'btn sm', title: 'OpenStreetMap の建物（高さ・階数のタグがあれば使う）', onclick: () => loadNeighbors('osm') }, NEIGHBOR_SOURCE_BUTTON.osm),
          ),
          h(
            'label',
            { class: 'check', title: 'PLATEAU の箱形（LOD1）の低層住宅に、実測の最高高さを棟とする寄棟の屋根を推定してかぶせます（実際の屋根の形ではありません）。切り替えると周辺建物を取り直します' },
            h('input', {
              type: 'checkbox',
              checked: sc.roofEstimate,
              onchange: (e: Event) => {
                sc.roofEstimate = (e.target as HTMLInputElement).checked;
                if (sc.state.neighbors.some((n) => n.source !== 'manual')) void loadNeighbors(sc.lastSource);
              },
            }),
            ' 箱形の住宅に推定の屋根をかぶせる',
          ),
          h('p', { class: 'hint' }, NEIGHBORS_HINT),
        ),
        FEATURES.pointCloud &&
        h(
          'details',
          { class: 'sub-fold' },
          h('summary', null, '点群で実測する（航空レーザ・iPhone LiDAR）'),
          createPointCloudBlock(sc, () => {
            invalidateResults();
            apply(true);
          }),
        ),
      ),
      fold(
        '周辺建物を直す・隠す・想定の家',
        { open: false, cls: 'sun-main' },
        hideBtn,
        h('details', { class: 'hint-fold' }, h('summary', null, '隠し方の違い'), h('p', { class: 'hint' }, '「計算から除外」は解体予定の既存建物・もう無い建物・データの誤りなどに（画面に出さず、影も落とさず、日当たりの解析にも入りません）。「表示だけ隠す」はプレゼンで視点を遮る建物などに（画面には出しませんが、影・解析には残します）。理由と棟数は日影図・解析結果・プレゼン資料に注記されます。いつでも戻せます。ふだんは建物をクリックすると、高さを直したり 1 棟だけ隠したりできます')),
        hiddenBox,
        keyBlock,
        plannedBlock,
        h('div', { class: 'field-label', style: 'margin-top:12px' }, '隣家を手動で追加'),
        h('div', { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px' }, field('方向', dirSel), field('距離 m', distIn), field('高さ m', hIn)),
        h(
          'div',
          { class: 'btn-row' },
          h('button', { class: 'btn sm', onclick: () => { sc.addManualNeighbor(+dirSel.value, +distIn.value, 8, 8, +hIn.value); invalidateResults(); apply(true); refreshSightlines(); } }, '＋ 隣家を追加'),
          h('button', { class: 'btn sm ghost', onclick: () => { sc.clearNeighbors(); invalidateResults(); apply(true); } }, '周辺建物をすべて消す'),
        ),
      ),
      (levelsHolder.make = levelsFold, levelsHolder.el = levelsFold()),
      // 現況写真の撮った位置・向きを 3D に置き、同じ画角の 3D に重ねる・並べる
      fold('現況写真と 3D を並べる', { open: false, cls: 'sun-main' }, photoMatchPanel({ v, sc, stage: ctx.stage, bottomBar: bar, pin: () => siteLatLon(state.site), ndcAt })),
    );
    // 3DS のパネルは解析の後に畳んで置く（使う人だけ開く）
    extPanel.section.querySelector('h4')?.remove();
    extPanel.section.classList.remove('panel-section');
    const extFold = fold('設計の 3D データ（3DS）で正確な建物にする', { open: false, cls: 'sun-main' }, extPanel.section);

    // 解析
    const out = h('div');
    /** 今の周辺建物の扱い（計算から除外・表示だけ隠した建物）。結果を作るときに state.sun.disclosure に写す */
    const disclosureNow = () => collectDisclosure(sc);
    const renderResults = () => {
      clear(out);
      for (const hl of state.sun.highlights) out.appendChild(h('div', { class: `highlight ${hl.tone}` }, h('b', null, hl.title), hl.body));
      if (state.sun.seasons.length) {
        const sel = h('select', null, state.sun.seasons.map((s, i) => h('option', { value: i }, `${s.label}（${s.dateLabel}）`))) as HTMLSelectElement;
        const chart = h('div', { html: sunTimelineSvg(state.sun.seasons[0]) });
        sel.addEventListener('change', () => (chart.innerHTML = sunTimelineSvg(state.sun.seasons[+sel.value])));
        // 解析した時点の周辺建物の扱い（除外・表示だけ隠した建物）を必ず添える
        out.append(field('部屋ごとの日当たり（オレンジが濃いほど床の広い範囲に日が当たる）', sel), chart, disclosureBox(state.sun.disclosure ?? disclosureNow(), 'rooms'));
      }
    };
    const runRooms = async () => {
      // 選択のオレンジ・薄い表示はそのまま解析に影響しないが、案内は閉じる
      closePop();
      const pm = progressModal('部屋ごとの日当たりを解析しています');
      // 3DS で置き換え中: 測定点は 3DS 自身の床の上から（PDF の床高と違う 3DS でも床下から測らない）
      const sy = externalSampleY(v);
      try {
        const seasons: SeasonResult[] = [];
        const dates = keyDates(ui.year).filter((d) => d.id !== 'autumn');
        for (let i = 0; i < dates.length; i++) {
          const d = dates[i];
          const day = { ...sunDay(), month: d.month, day: d.day };
          const rooms = await analyzeRooms(v, day, { onProgress: (r) => pm.set((i + r) / dates.length, `${d.label}の解析中…`), sampleY: sy?.fn });
          if (pm.signal.aborted) break;
          seasons.push({ id: d.id as SeasonResult['id'], label: d.label, dateLabel: `${d.month}月${d.day}日`, rooms });
        }
        const order = ['winter', 'spring', 'summer'];
        seasons.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        state.sun.seasons = seasons;
        state.sun.highlights = sunHighlights(seasons);
        state.sun.disclosure = disclosureNow();
        renderResults();
        toast('日当たりの解析が完了しました', 'ok');
        if (sy && seasons.length && seasons.every((s) => s.rooms.every((r) => r.hours <= 0)))
          toast('室内に日が入っていません。取り込んだ 3D データが、窓に不透明な面が張ってある形か、室内や窓の穴が無い外形だけの形のときに起こります。窓に面が張ってあるなら「設計の 3D データ」の「窓ガラス（日が通る所）」で、ガラスになっていない窓だけをクリックしてください（一覧で「ガラス」になっている窓はそのまま）。外形だけのデータなら「3DS で影を計算する」を外すと、PDF の建物の窓で解析します', 'info', 14000);
      } catch (e) {
        console.error(e);
        toast('解析に失敗しました', 'error');
      } finally {
        sy?.dispose();
        pm.close();
      }
    };
    const runHeat = async () => {
      if (heat) {
        v.groups.overlay.remove(heat);
        heat = null;
        v.invalidate();
        heatLegend.style.display = 'none';
        clear(heatNote);
        return;
      }
      const pm = progressModal(`${ui.month}月${ui.day}日の日照時間マップを計算しています`);
      try {
        const d = sunDay();
        const rs = sunriseSunset(ui.year, ui.month, ui.day, d.lat, d.lon);
        // 3DS で置き換え中は、その外形（壁）の中を抜き、3DS の中心で格子を切る
        const ext = externalController();
        const useExt = !!ext && ext.ext.replaces;
        const extBox = useExt ? ext!.worldBox() : null;
        const extPoly = useExt ? ext!.outlineWorld().map((p) => ({ x: p.x, y: p.y })) : null;
        const center = extBox ? extBox.getCenter(new THREE.Vector3()) : undefined;
        const g = await groundSunHours(v, d, { onProgress: (r) => pm.set(r), center: center ? { x: center.x, z: center.z } : undefined });
        const max = Math.max(1, rs.sunset - rs.sunrise);
        const b = v.state!.meta.bbox;
        const mask = extPoly && extPoly.length >= 3 ? (x: number, z: number) => !pointInPolygon({ x, y: z }, extPoly) : (x: number, z: number) => !(x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z);
        // 地形があれば色の面を地面に沿わせる（丘の斜面に埋まらない）
        heat = heatmapMesh(g, max, 0.08, mask, sc.terrainActive ? (x, z) => sc.terrainYWorld(x, z) : undefined);
        v.groups.overlay.add(heat);
        heatLegend.style.display = 'flex';
        heatMax.textContent = `${max.toFixed(1)}時間`;
        // 計算した時点の周辺建物の扱い（除外・表示だけ隠した建物）
        clear(heatNote);
        heatNote.appendChild(disclosureBox(disclosureNow(), 'heatmap'));
        v.invalidate();
        toast('日照時間マップを作成しました', 'ok');
      } catch (e) {
        if ((e as Error).name !== 'AbortError') toast(`日照時間マップの作成に失敗しました: ${(e as Error).message}`, 'error');
      } finally {
        pm.close();
      }
    };
    const heatMax = h('span');
    const heatLegend = h('div', { class: 'legend', style: 'display:none;margin:6px 0' }, h('span', null, '0時間'), h('div', { class: 'grad' }), heatMax);
    const heatNote = h('div');
    const runDiagram = async (height: number) => {
      const pm = progressModal(`日影図（測定面 GL+${height}m）を作成しています`);
      try {
        const d = sunDay();
        // 3DS で置き換え中は、その外形（壁）と中心・高さで図を作る
        const ext = externalController();
        const over = ext && ext.ext.replaces ? (() => {
          const poly = ext.outlineWorld();
          const box = ext.worldBox();
          const cc = box.getCenter(new THREE.Vector3());
          const pts = poly.map((p) => ({ x: p.x, y: p.y }));
          return { outlines: [poly], insideBuilding: (x: number, z: number) => pointInPolygon({ x, y: z }, pts), center: new THREE.Vector2(cc.x, cc.z), buildingTop: box.max.y };
        })() : {};
        const opts = diagramOptions(diagramChoice.regulationId, diagramChoice.halfHour);
        const res = await shadowDiagram(v, { lat: d.lat, lon: d.lon, northAngleDeg: d.northAngleDeg, year: ui.year }, height, (r) => pm.set(r), { ...over, ...opts });
        // 周辺建物の扱い（この版の日影図は計画建物だけ。除外・表示だけ隠した建物は部屋の日当たり・日照時間マップでの扱い）を図に印字する
        const disc = disclosureNow();
        const svg = appendSvgFootnote(res.svg, disclosureLines(disc, 'diagram'));
        state.sun.diagramSvg = svg;
        if (!state.sun.disclosure) state.sun.disclosure = disc;
        pm.close();
        const body = h('div', null, h('div', { html: svg }), h('p', { class: 'hint' }, diagramSummaryText(res.summary)));
        modal('日影図', body, [
          { label: 'SVG で保存', onClick: () => download(svgToDataUrl(svg), `${state.name}_日影図.svg`) },
          { label: 'PNG で保存', onClick: async () => download(await svgToPng(svg, 2400), `${state.name}_日影図.png`) },
          { label: '閉じる', primary: true },
        ], true);
      } catch (e) {
        pm.close();
        toast(`日影図の作成に失敗しました: ${(e as Error).message}`, 'error');
      }
    };
    /** 日影図の規制値（プリセット）と 30 分ごとの時刻日影線 */
    const diagramControls = () => {
      const regSel = h(
        'select',
        { class: 'sun-reg', title: '日影規制の規制時間（建築基準法 別表第 4）。選ぶと 5〜10m・10m 超の規制時間の等時間日影線を太く描きます（適否の判定はしません）。北海道は真太陽時 9〜15 時' },
        h('option', { value: '', selected: !diagramChoice.regulationId }, REGULATION_NONE_LABEL),
        h('optgroup', { label: '一般（真太陽時 8〜16 時）' }, ...SHADOW_REGULATION_PRESETS.filter((p) => p.region === 'general').map((p) => h('option', { value: p.id, selected: diagramChoice.regulationId === p.id }, p.title))),
        h('optgroup', { label: '北海道（真太陽時 9〜15 時）' }, ...SHADOW_REGULATION_PRESETS.filter((p) => p.region === 'hokkaido').map((p) => h('option', { value: p.id, selected: diagramChoice.regulationId === p.id }, p.title))),
      ) as HTMLSelectElement;
      regSel.addEventListener('change', () => (diagramChoice.regulationId = regSel.value));
      const half = h('input', { type: 'checkbox', class: 'sun-halfhour', checked: diagramChoice.halfHour }) as HTMLInputElement;
      half.addEventListener('change', () => (diagramChoice.halfHour = half.checked));
      return h(
        'div',
        { class: 'sun-diagram-opts' },
        h('label', { class: 'field', style: 'margin:6px 0 2px' }, h('span', { class: 'field-label' }, '日影図の規制値'), regSel),
        h('label', { class: 'check' }, half, HALF_HOUR_LABEL),
      );
    };
    const captureSeasons = async () => {
      // 選択のオレンジ・隠した建物の薄い表示を写さない
      stopNeighborUI();
      sc.setPreview(null);
      const pm = progressModal('季節ごとの日当たりを撮影しています');
      const prev = { ...ui };
      try {
        const shots: { label: string; m: number; d: number; hour: number }[] = [
          { label: '冬至 10:00', m: 12, d: 22, hour: 10 },
          { label: '冬至 12:00', m: 12, d: 22, hour: 12 },
          { label: '冬至 14:00', m: 12, d: 22, hour: 14 },
          { label: '夏至 12:00', m: 6, d: 21, hour: 12 },
        ];
        state.sun.images = [];
        for (let i = 0; i < shots.length; i++) {
          const s = shots[i];
          ui.month = s.m;
          ui.day = s.d;
          ui.hour = s.hour;
          apply(true);
          pm.set(i / shots.length, s.label);
          const url = await v.capture(1600, 900);
          state.sun.images.push({ label: s.label, url });
        }
        if (!state.sun.disclosure) state.sun.disclosure = disclosureNow();
        toast('日当たりの比較画像を保存しました（プレゼン資料に入ります）', 'ok');
      } finally {
        Object.assign(ui, prev);
        apply(true);
        renderChips();
        pm.close();
      }
    };
    refreshSightlines();
    const sightFold = fold('隣家からの視線', { open: false, cls: 'sun-main' }, h('p', { class: 'hint', style: 'margin:0 0 4px' }, '窓ごとに、正面にある隣家の壁までの距離と高さから「覗かれやすい窓」を挙げます（隣家の窓の位置までは分かりません）。資料の「窓と隣家の視線」のページに入ります。'), sightBox);
    const sightSum = sightFold.querySelector('summary');
    if (sightSum) sightSum.appendChild(sightMeta);
    side.append(sightFold);
    side.append(
      fold(
        '日当たりの解析',
        { open: true, cls: 'sun-main' },
        h('button', { class: 'btn primary block', onclick: runRooms }, '部屋ごとの日当たりを解析（冬至・春分・夏至）'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: runHeat }, '日照時間マップ（表示中の日付）'), h('button', { class: 'btn sm', onclick: () => runDiagram(1.5) }, '日影図（GL+1.5m）'), h('button', { class: 'btn sm', onclick: () => runDiagram(4) }, '日影図（GL+4m）')),
        diagramControls(),
        heatLegend,
        heatNote,
        h('button', { class: 'btn sm block', onclick: captureSeasons }, '季節の日当たり比較を撮影（プレゼン用）'),
        out,
      ),
      extFold,
    );
    side.classList.add('sun-side');
    renderResults();
    invalidateResults = () => {
      const { sun, hadImages } = clearedSunResults(state.sun);
      state.sun = sun;
      if (hadImages) toast(IMAGES_CLEARED_MSG, 'info', 7000);
      if (heat) {
        v.groups.overlay.remove(heat);
        heat = null;
        heatLegend.style.display = 'none';
        clear(heatNote);
        v.invalidate();
      }
      renderResults();
    };
    // 影の網羅
    void clearGroup;
  },
};
