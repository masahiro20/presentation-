/**
 * ステップ 3「日照シミュレーション」
 *  ステージ: 時刻バー（再生・日付チップ）、太陽バッジ、視点ボタン、前提チップ、出典、隣家の編集ポップアップ、
 *          建物を選んで隠すときの操作バー（neighborHide.ts）
 *  サイド: 建設地と建物／表示／周辺建物の修正（選んで隠す（計算から除外／表示だけ隠す・理由）・隠した建物の一覧・要確認の隣家・手動追加・
 *          想定の家（未建築の隣家。plannedEdit.ts: 地面をクリックで置く・ドラッグで移動・クリックで編集欄・R で回転・Delete で削除））／
 *          日当たりの解析（地面・面の日照時間マップ、測定点、日影図（規制値のプリセット・時刻日影線の 30 分間隔・周辺建物の扱いの脚注）、
 *          季節比較の撮影、タイムラプス動画、レポート・プロジェクト保存）
 *
 * ワールド: X=東, Z=南(-Z=北), Y=上。原点 = ピン、Y=0 = ピン位置の地盤高。太陽方向は sunDirectionWorld(az, elev, 0)。時刻は JST。
 * 建物の 3D データが無くても（土地だけでも）使える。
 */
import { placeFloating } from '../../app/floatPanel';
import { choosePhoto, pickColorsFromPhoto } from '../../app/photoColorPicker';
import * as THREE from 'three';
import { clear, download, field, h, modal, progressModal, section, segmented, svgToDataUrl, svgToPng, toast, fold } from '../../app/dom';
import { formatHM, keyDates, localDate, sunDirectionWorld, sunPosition, sunriseSunset, trueSolarToLocal } from '../../sun/solar';
import type { CameraProgram } from '../../video/paths';
import { recordProgram } from '../../video/recorder';
import { SHADOW_REGULATION_PRESETS, shadowRegulationPreset } from '../../sun/shadowRegulation';
import { facadeSunHours, groundHeatmapMesh, groundSunHoursStudy, measureMarker, measurePointHours, shadowDiagramStudy, studyDates } from '../analysis';
import { buildingCenter, buildingExclusionEN, buildingExtent, buildingFootprintEN, currentPlaced, ensurePlaced } from '../building';
import { analysisNeighborsForScene, groundYWorld, loadEnvironment, rebuildEnvironment, refreshEarthErase, siteExcludedCount, sitePolygonEN, sitePolygonWorld } from '../environment';
import { makeManualNeighbor } from '../neighbors';
import { downloadProject } from '../project';
import { diagramHours, presetForRegion } from '../diagramOptions';
import { TOWN_NOTE, setTownShown, syncTown } from '../townLook';
import { SOURCE_SHORT, bearingEN, disclosureLines, measuredHeightPreset, neighborDisclosure, neighborWhere, plateauAttribution, plateauSourceLabels, ringDistance, ringMean } from '../disclosure';
import { plateauInfoLines } from '../plateauNeighbors';
import { assumptionItems, downloadReport, fmtSigned, neighborCounts, openReport } from '../report';
import { clearGroup } from '../scene';
import type { CameraView } from '../scene';
import type { StudyStep } from '../shell';
import { createRoofEditor } from '../../app/roofEditor';
import { ACCURACY_LABEL, accuracyOf, rankShadowCasters } from '../keyNeighbors';
import { analysisNeighbors, emit, excludedNeighbors, getHideDefaults, on, setHideDefaults, setNeighborConfirmed, setNeighborRoof, setNeighborColors, setNeighborsHidden, study, TOWN_READY, uid, viewOnlyNeighbors, visibleNeighbors } from '../state';
import { SunPath } from '../sunpath';
import { earthMode, earthStatus, earthTargets, onEarthStatus, pinGroundEllipH, setEarthMode, setEarthSite, type EarthMode } from '../earth';
import { eraseDrawActive, ringAreaEN, startEraseDraw } from '../../sun/earthEraseDraw';
import type { EarthStatus } from '../../sun/googleEarth';
import { DEM_LABEL, horizonElevation } from '../terrain';
import { NEIGHBOR_SOURCE_LABEL, bearingName, enToWorld, frameFromLocal, frameToLocal, worldToEN } from '../types';
import type { Neighbor, NeighborSource } from '../types';
import { createNeighborHide, hideOptionsControl, hideToastText } from './neighborHide';
import { createPlannedEdit } from './plannedEdit';

// ---------------------------------------------------------------------------
// モジュールの状態（ステップを出入りしても残す）
// ---------------------------------------------------------------------------

/** 周辺環境の版。'env' などのたびに増え、mount 時に builtVersion と違えば作り直す */
let envVersion = 0;
let builtVersion = -1;
for (const ev of ['env', 'neighbors', 'site', 'placement', 'model', 'frame']) on(ev, () => envVersion++);
// 建物の配置・敷地・場所・周辺建物（隠す／戻す・高さ・追加・削除。建設地の地図で隠したときも）が変わったら、古い解析結果の表示は捨てる
// （env は読み込み中の途中経過でも発火するので画面側の処理で捨てる）
for (const ev of ['site', 'placement', 'model', 'frame', 'neighbors']) on(ev, () => dropOverlays());

let raf = 0;
/** 地面の日照時間マップ・面の日照時間（overlay グループに入れたまま残す） */
let heat: THREE.Mesh | null = null;
let facade: THREE.Mesh | null = null;
let firstMount = true;
let cleanup: (() => void) | null = null;
/** 太陽の通り道を作ったときの条件 */
let pathKey = '';
/** 日影図の規制値のプリセット（SHADOW_REGULATION_PRESETS の id。'' = なし（参考の 2〜5 時間））と時刻日影線の間隔。ステップを出入りしても残す */
let diagramRegId = '';
let diagramHalfHour = false;

type ViewKind = 'bird' | 'top' | 'south' | 'east' | 'west' | 'orbit' | 'wide';
type EN = { e: number; n: number };
type HorizonLike = { elevDeg: Float32Array; source: string; radiusKm: number };

const DIR8 = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
const SRC_SHORT = SOURCE_SHORT;
const PRESETS: [string, number][] = [
  ['平屋 4m', 4],
  ['2階 7m', 7],
  ['3階 9.5m', 9.5],
  ['4階 12.5m', 12.5],
];

// ---------------------------------------------------------------------------
// 小さな幾何・補助
// ---------------------------------------------------------------------------

/** 視点（c: 建物中心、R: 軌道半径、bh: 建物の高さ） */
function viewOf(kind: ViewKind, c: THREE.Vector3, R: number, bh: number): CameraView {
  const s = R / 22;
  const mid = c.clone().setY(c.y + Math.max(1, bh / 2));
  switch (kind) {
    case 'bird':
      return { pos: c.clone().add(new THREE.Vector3(R * 1.6, R * 1.7, R * 2.1)), target: c.clone().setY(c.y + 1), fov: 45 };
    case 'top':
      return { pos: c.clone().add(new THREE.Vector3(0.01, R * 4.2, 0.02)), target: c.clone(), fov: 40 };
    case 'south':
      return { pos: c.clone().add(new THREE.Vector3(0, R * 0.8 + bh * 0.3, R * 2.6)), target: mid, fov: 45 };
    case 'east':
      return { pos: c.clone().add(new THREE.Vector3(R * 2.6, R * 0.8 + bh * 0.3, 0)), target: mid, fov: 45 };
    case 'west':
      return { pos: c.clone().add(new THREE.Vector3(-R * 2.6, R * 0.8 + bh * 0.3, 0)), target: mid, fov: 45 };
    case 'orbit':
      return { pos: c.clone().add(new THREE.Vector3(26 * s, 30 * s, 38 * s)), target: c.clone().setY(c.y + 2), fov: 45 };
    case 'wide':
    default:
      return { pos: c.clone().add(new THREE.Vector3(R * 3.5, R * 2.2, R * 4.5)), target: c.clone(), fov: 45 };
  }
}

/** 点 (x, z) が多角形（Vector2: x→x, y→z）の内側か */
function pointInPoly(x: number, z: number, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 山・丘（地平線の仰角）を考慮した日の出・日の入（2 分刻みで走査） */
function horizonSunTimes(lat: number, lon: number, y: number, m: number, d: number, hz: HorizonLike): { rise: number; set: number } | null {
  let rise: number | null = null;
  let set: number | null = null;
  for (let hh = 3; hh <= 21; hh += 2 / 60) {
    const sp = sunPosition(localDate(y, m, d, hh), lat, lon);
    if (sp.elevation > horizonElevation(hz, sp.azimuth)) {
      if (rise == null) rise = hh;
      set = hh;
    }
  }
  return rise != null && set != null ? { rise, set } : null;
}

/** 建物の足跡の外周に沿って約 1m ごとに地形の高さを採り、平均する（平均地盤面。GL=0 からの m） */
function avgGroundAlongFootprint(fallback: THREE.Vector3): number {
  const fp = currentPlaced()?.footprintWorld();
  if (!fp || fp.length < 3) return groundYWorld(fallback.x, fallback.z);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i];
    const b = fp[(i + 1) % fp.length];
    const steps = Math.max(1, Math.ceil(a.distanceTo(b)));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      sum += groundYWorld(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      cnt++;
    }
  }
  return cnt ? sum / cnt : 0;
}

function neighborIdOf(o: THREE.Object3D | null | undefined): string | null {
  for (let p: THREE.Object3D | null = o ?? null; p; p = p.parent) {
    const id = p.userData?.neighborId;
    if (typeof id === 'string') return id;
  }
  return null;
}

function isDescendant(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true;
  return false;
}

function kindTag(kind: Neighbor['heightKind']): HTMLElement {
  const m: Record<Neighbor['heightKind'], [string, string]> = { measured: ['measured', '実測の高さ'], estimated: ['estimated', '高さは推定'], manual: ['manual', '手入力'] };
  return h('span', { class: `src-tag ${m[kind][0]}` }, m[kind][1]);
}

function sourceKind(src: NeighborSource, list: Neighbor[]): Neighbor['heightKind'] {
  if (src === 'manual') return 'manual';
  const own = list.filter((n) => n.source === src);
  if (!own.length) return src === 'plateau' ? 'measured' : 'estimated';
  return own.some((n) => n.heightKind === 'estimated') ? 'estimated' : 'measured';
}

function disposeMesh(m: THREE.Mesh) {
  m.geometry?.dispose();
  for (const mt of Array.isArray(m.material) ? m.material : [m.material]) {
    const map = (mt as THREE.MeshBasicMaterial | undefined)?.map;
    map?.dispose();
    mt?.dispose();
  }
}

/** 結果を捨てた後に画面を更新する（mount 中だけ設定される） */
let onResultsDropped: (() => void) | null = null;

/**
 * 解析結果（日照時間マップ・面の日照時間・日影図・測定点の結果・季節比較の画像）を捨てる。
 * 周辺環境や建物の配置が変わると古い結果は意味を持たない。
 * プロジェクトの読込は、測定点を最後に入れてから 'points' を発火するので、復元した結果はここで消えない（project.ts）。
 * 周辺環境の再取得（loadEnvironment の 'frame'）では地形が変わるので捨てる
 */
function dropOverlays() {
  for (const m of [heat, facade]) {
    if (!m) continue;
    m.parent?.remove(m);
    disposeMesh(m);
  }
  heat = null;
  facade = null;
  delete study.results.heatmapUrl;
  delete study.results.heatmapLabel;
  delete study.results.facadeUrl;
  delete study.results.facadeLabel;
  delete study.results.diagramSvg;
  delete study.results.diagramSummary;
  delete study.results.diagramRef;
  delete study.results.diagramInfo;
  study.results.images = [];
  for (const p of study.points) delete p.results;
  onResultsDropped?.();
}

/** 直近のタイムラプス動画の URL（次の書き出し・画面を離れるときに解放） */
let tlUrl: string | null = null;
function dropTlUrl() {
  if (tlUrl) URL.revokeObjectURL(tlUrl);
  tlUrl = null;
}

const num = (value: number, min = 0, max = 500, step = 0.5) => h('input', { type: 'number', value, min, max, step }) as HTMLInputElement;

const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';

// ---------------------------------------------------------------------------
// ステップ
// ---------------------------------------------------------------------------

export const simStep: StudyStep = {
  id: 'sim',
  label: '日照シミュレーション',
  enabled: () => !!study.frame,
  disabledHint: '先に「場所」で建設地を指定してください',
  uses3d: true,
  unmount() {
    cancelAnimationFrame(raf);
    raf = 0;
    study.ui.playing = false;
    cleanup?.();
    cleanup = null;
    dropTlUrl();
  },
  async mount(ctx) {
    const { scene, stage, side, shell } = ctx;
    const f = study.frame;
    if (!f) return;
    const ui = study.ui;
    ui.playing = false;
    const canvas = scene.renderer.domElement;
    const disposers: (() => void)[] = [];
    cleanup?.();
    cleanup = () => {
      for (const d of disposers.splice(0)) {
        try {
          d();
        } catch (e) {
          console.warn(e);
        }
      }
    };

    // ---- シーンの準備 ----
    ensurePlaced(scene);
    const landOnly = !study.model;
    // 別のステップで overlay が空にされていたら、残していた参照を捨てる
    if (heat && heat.parent !== scene.groups.overlay) heat = null;
    if (facade && facade.parent !== scene.groups.overlay) facade = null;
    const existingPath = scene.userData.sunPath as SunPath | undefined;
    const sunPath: SunPath = existingPath ?? new SunPath(scene.groups.sunpath);
    scene.userData.sunPath = sunPath;
    // 視点・太陽の通り道・影の範囲の基準（建物の配置が変わったら 'placement' で取り直す）
    let center = buildingCenter();
    let R = Math.max(22, buildingExtent() * 1.6);
    let bh = currentPlaced()?.dimensions().h ?? 0;

    /** 想定の街並みを出している間の短い断り（図の左下の出典の行に添える。下で設定） */
    let renderTownNote: () => void = () => {};
    const applyShow = () => {
      scene.groups.neighbors.visible = study.show.neighbors;
      scene.groups.site.visible = study.show.site;
      scene.groups.markers.visible = study.show.points;
      sunPath.setVisible(study.show.sunPath);
      syncTown(scene);
      renderTownNote();
      scene.invalidate();
    };
    /** 周辺建物を作り直した後に呼ぶ（選んで隠すモードの半透明の表示・選択・隠した建物の一覧。下で設定） */
    let afterEnvRebuild: (() => void) | null = null;
    const rebuildEnv = () => {
      rebuildEnvironment(scene, buildingExclusionEN());
      builtVersion = envVersion;
      applyShow();
      afterEnvRebuild?.();
    };
    if (!scene.groups.terrain.children.length || builtVersion !== envVersion) rebuildEnv();
    else applyShow();

    const buildPath = () => {
      const key = [f.lat.toFixed(6), f.lon.toFixed(6), ui.year, center.x.toFixed(2), center.y.toFixed(2), center.z.toFixed(2), R.toFixed(2)].join('|');
      if (key === pathKey) return;
      pathKey = key;
      sunPath.build(f.lat, f.lon, ui.year, center, R);
      sunPath.setVisible(study.show.sunPath);
    };
    buildPath();
    scene.fitShadow(center, Math.max(45, buildingExtent() * 1.5));

    if (firstMount) {
      firstMount = false;
      const w = keyDates(ui.year)[0];
      ui.month = w.month;
      ui.day = w.day;
      ui.hour = 12;
      scene.applyView(viewOf('bird', center, R, bh));
    }

    // ---- 日の出・日の入のキャッシュ ----
    const rsCache = new Map<string, { sunrise: number; sunset: number; noon: number }>();
    const rsNow = () => {
      const k = `${ui.year}-${ui.month}-${ui.day}`;
      let v = rsCache.get(k);
      if (!v) {
        v = sunriseSunset(ui.year, ui.month, ui.day, f.lat, f.lon);
        rsCache.set(k, v);
      }
      return v;
    };
    const hzCache = new Map<string, { rise: number; set: number } | null>();
    const hzNow = () => {
      const hz = study.horizon;
      if (!hz) return null;
      const k = `${ui.year}-${ui.month}-${ui.day}`;
      if (!hzCache.has(k)) hzCache.set(k, horizonSunTimes(f.lat, f.lon, ui.year, ui.month, ui.day, hz));
      return hzCache.get(k) ?? null;
    };
    const dayNow = () => ({ year: ui.year, month: ui.month, day: ui.day, lat: f.lat, lon: f.lon });

    // ---- 太陽バッジと時刻の反映 ----
    const badge = h('div', { class: 'sun-badge', style: 'pointer-events:auto' });
    const timeEl = h('div', { class: 'time' });
    const subEl = h('div', { class: 'sub' });
    const slider = h('input', { type: 'range', min: 4, max: 20, step: 1 / 60, value: ui.hour }) as HTMLInputElement;
    let lastEnv = 0;
    const apply = (envNow = false) => {
      const sp = sunPosition(localDate(ui.year, ui.month, ui.day, ui.hour), f.lat, f.lon);
      const dir = sunDirectionWorld(sp.azimuth, sp.elevation, 0);
      const now = performance.now();
      const env = envNow || now - lastEnv > 400;
      if (env) lastEnv = now;
      scene.setSunDirection(dir, env);
      sunPath.updateMarker(dir, center, R);
      const rs = rsNow();
      timeEl.textContent = formatHM(ui.hour);
      subEl.textContent = `${ui.year}年${ui.month}月${ui.day}日`;
      const mins = Math.round((rs.sunset - rs.sunrise) * 60);
      clear(badge);
      badge.append(
        h('div', null, h('b', null, `${ui.month}月${ui.day}日 ${formatHM(ui.hour)}`)),
        h('div', null, sp.elevation > 0 ? `太陽高度 ${sp.elevation.toFixed(1)}°／方位 ${bearingName(sp.azimuth)}（${sp.azimuth.toFixed(0)}°）` : '日没後・日の出前'),
        h('div', { class: 'dim' }, `日の出 ${formatHM(rs.sunrise)}／南中 ${formatHM(rs.noon)}／日の入 ${formatHM(rs.sunset)}`),
        h('div', { class: 'dim' }, `昼の長さ ${Math.floor(mins / 60)}時間${mins % 60}分`),
      );
      const hz = hzNow();
      if (hz) badge.append(h('div', { class: 'dim' }, `山・丘を考慮した日の出／日の入 ${formatHM(hz.rise)}／${formatHM(hz.set)}`));
      badge.append(h('div', { class: 'dim small' }, '時刻は日本標準時（JST）'));
      if (slider.value !== String(ui.hour)) slider.value = String(ui.hour);
      emit('time');
    };

    // ---- ステージ: 時刻バー ----
    const playBtn = h('button', { class: 'play', title: '再生／一時停止' }, '▶');
    let lastT = 0;
    const tick = (t: number) => {
      if (!ui.playing) return;
      const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0;
      lastT = t;
      ui.hour += dt * ui.speed; // 1 秒 ≈ 1 時間 × 速さ
      const rs = rsNow();
      if (ui.hour > rs.sunset + 0.3) ui.hour = rs.sunrise - 0.3;
      apply();
      raf = requestAnimationFrame(tick);
    };
    const setPlaying = (p: boolean) => {
      ui.playing = p;
      playBtn.textContent = p ? '❚❚' : '▶';
      lastT = 0;
      cancelAnimationFrame(raf);
      if (p) raf = requestAnimationFrame(tick);
      else apply(true);
    };
    playBtn.addEventListener('click', () => setPlaying(!ui.playing));

    const dateChips = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center' });
    const renderDateChips = () => {
      clear(dateChips);
      const today = new Date();
      const opts = [...keyDates(ui.year).map((k) => ({ label: k.label, m: k.month, d: k.day })), { label: '今日', m: today.getMonth() + 1, d: today.getDate() }];
      for (const o of opts)
        dateChips.appendChild(
          h(
            'button',
            {
              class: `chip ${ui.month === o.m && ui.day === o.d ? 'on' : ''}`,
              onclick: () => {
                ui.month = o.m;
                ui.day = o.d;
                renderDateChips();
                apply(true);
              },
            },
            o.label,
          ),
        );
      dateChips.appendChild(
        h('input', {
          type: 'date',
          value: `${ui.year}-${String(ui.month).padStart(2, '0')}-${String(ui.day).padStart(2, '0')}`,
          style: 'background:transparent;color:#fff;border:1px solid #50555d;border-radius:999px;padding:3px 10px',
          onchange: (e: Event) => {
            const [y, m, d] = (e.target as HTMLInputElement).value.split('-').map(Number);
            if (!y || !m || !d) return;
            ui.year = y;
            ui.month = m;
            ui.day = d;
            buildPath();
            renderDateChips();
            renderPoints();
            apply(true);
          },
        }),
      );
    };
    slider.addEventListener('input', () => {
      ui.hour = +slider.value;
      apply();
    });
    slider.addEventListener('change', () => apply(true));
    const speedText = (s: number) => (s < 1 ? `1秒 ≈ ${Math.round(s * 60)}分` : `1秒 ≈ ${s}時間`);
    const speedLabel = h('div', { class: 'sub' }, speedText(ui.speed));
    const speedSel = h(
      'select',
      { title: '再生の速さ' },
      [0.5, 1, 2, 4].map((v) => h('option', { value: v, selected: v === ui.speed }, `${v}倍`)),
    ) as HTMLSelectElement;
    if (![0.5, 1, 2, 4].includes(ui.speed)) {
      ui.speed = 1;
      speedSel.value = '1';
    }
    speedSel.addEventListener('change', () => {
      ui.speed = +speedSel.value;
      speedLabel.textContent = speedText(ui.speed);
    });
    const bar = h(
      'div',
      { class: 'overlay-bar', style: 'pointer-events:auto' },
      playBtn,
      h('div', null, timeEl, subEl),
      slider,
      h('div', { class: 'speed' }, speedSel, speedLabel),
      h('div', { style: 'flex-basis:100%;height:0' }),
      dateChips,
    );

    // ---- ステージ: 視点・お客様モード ----
    const fly = (k: ViewKind) => scene.flyTo(viewOf(k, center, R, bh));
    const presentBtn = h('button', { class: 'btn', title: 'サイドパネルを隠して 3D を大きく表示します（F キーで切替、Esc で終了）' }, 'お客様モード');
    const isPresenting = () => document.body.classList.contains('presenting');
    const setPresenting = (onOff: boolean) => {
      document.body.classList.toggle('presenting', onOff);
      presentBtn.classList.toggle('on', onOff);
      presentBtn.textContent = onOff ? 'お客様モードを終了（Esc）' : 'お客様モード';
      requestAnimationFrame(() => scene.resize());
    };
    presentBtn.addEventListener('click', () => setPresenting(!isPresenting()));
    const viewDefs: [ViewKind, string][] = [
      ['bird', '鳥瞰'],
      ['top', '真上から'],
      ['south', '南から'],
      ['east', '東から'],
      ['west', '西から'],
      ['wide', '広域'],
    ];
    const views = h('div', { class: 'view-tools' }, ...viewDefs.map(([k, l]) => h('button', { class: 'btn', onclick: () => fly(k) }, l)), presentBtn);

    // ---- ステージ: 前提チップ・出典・案内 ----
    const chipsLine = h('div', { class: 'chips' });
    let neighborSection: HTMLElement | null = null;
    const renderChipsLine = () => {
      clear(chipsLine);
      for (const it of assumptionItems()) {
        const toModel = it.key === 'unit' || it.key === 'dims' || it.key === 'heading' || it.key === 'gl';
        const act = toModel && study.model ? () => void shell.go('model') : it.key === 'neighbors' ? () => { if (neighborSection) (neighborSection as HTMLDetailsElement).open = true; neighborSection?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } : null;
        const cls = `chip light ${it.warn ? 'caution' : ''}`;
        chipsLine.appendChild(
          act ? h('button', { class: cls, title: it.key === 'neighbors' ? '周辺建物の修正へ' : '「建物」のステップで調整します', onclick: act }, it.text) : h('span', { class: cls }, it.text),
        );
      }
    };
    const attribution = h('div', { class: 'attribution' });
    const renderAttribution = () => {
      const parts: string[] = [];
      if (study.env.attribution) parts.push(study.env.attribution);
      parts.push(`地形: ${DEM_LABEL[study.grid?.source ?? 'flat'] ?? study.grid?.source ?? ''}`);
      // 「周辺建物: PLATEAU（国土交通省 3D都市モデル）東京都世田谷区・2025年度・LOD2」（データセットは study.env.plateau から）
      if (study.neighborSources.includes('plateau')) parts.push(plateauAttribution());
      if (study.show.town && study.show.neighbors && earthMode(scene) === 'off') parts.push('窓・塀・植栽などは想定（影の計算に入れず）');
      attribution.textContent = parts.join(' ／ ');
    };
    renderTownNote = renderAttribution;
    const note = h('div', { class: 'stage-note', style: 'display:none' });
    const setNote = (t: string | null) => {
      const txt = t ?? (landOnly ? '建物なしで土地の日当たりを見ています' : null);
      note.style.display = txt ? '' : 'none';
      note.textContent = txt ?? '';
    };
    const envWarnStage = h('div');
    const renderEnvWarn = () => {
      clear(envWarnStage);
      clear(envWarnSide);
      if (study.env.loaded) return;
      const make = () =>
        h(
          'div',
          { class: 'warn float' },
          '周辺環境（地形・航空写真・周辺建物）がまだ読み込まれていません。平らな地面で表示しています。',
          h('div', { class: 'btn-row', style: 'margin:6px 0 0' }, h('button', { class: 'btn sm dark', onclick: () => void loadEnv() }, '周辺環境を読み込む')),
        );
      envWarnStage.appendChild(make());
      envWarnSide.appendChild(make());
    };
    const stageLeft = h('div', { class: 'stage-left' }, views, chipsLine, envWarnStage);
    stage.append(stageLeft, badge, bar, note, attribution);

    // ---- 周辺環境の読み込み ----
    const loadEnv = async () => {
      if (study.env.loading) return;
      const pm = progressModal('周辺環境を取得しています（地形・航空写真・周辺建物）');
      try {
        const rep = await loadEnvironment({ signal: pm.signal, onProgress: (m, r) => pm.set(r, m) });
        if (rep.errors.length) toast(rep.errors.join('\n'), 'error', 8000);
        else toast('周辺環境を読み込みました', 'ok');
      } catch (e) {
        if (!isAbort(e)) toast(`周辺環境を取得できませんでした: ${(e as Error).message}`, 'error', 6000);
      } finally {
        pm.close();
      }
    };

    // ---- サイド: 見出し ----
    side.append(
      h('h2', null, '日照シミュレーション'),
      h('p', { class: 'lead' }, '日付と時刻を動かして影を確認し、必要な解析・日影図・撮影を下から実行します。'),
    );
    const envWarnSide = h('div');
    side.appendChild(envWarnSide);

    // ---- サイド 1: 建設地と建物 ----
    const siteBox = h('div');
    const renderSite = () => {
      clear(siteBox);
      const placed = currentPlaced();
      const p = study.placement;
      const rows: [string, string][] = [
        ['住所', f.address],
        ['緯度・経度', `${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}`],
        ['地盤高', f.groundElev != null ? `T.P. ${f.groundElev.toFixed(1)} m（${DEM_LABEL[study.grid?.source ?? 'flat'] ?? ''}）` : '未取得（平地として表示）'],
      ];
      if (placed) {
        const d = placed.dimensions();
        rows.push(['建物', `${d.w.toFixed(1)}×${d.d.toFixed(1)}×${d.h.toFixed(1)} m／方位 北から${(((p.headingDeg % 360) + 360) % 360).toFixed(0)}°／GL ${fmtSigned(p.baseY)} m`]);
      } else rows.push(['建物', '建物なし（土地だけの日当たりを見ています）']);
      siteBox.appendChild(h('div', { class: 'env-status' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', null, v)])));
      // 出典・高さの根拠は影・解析に入る建物（表示だけ隠した建物も含む）で
      const list = analysisNeighbors();
      const srcs: NeighborSource[] = [...study.neighborSources];
      if (list.some((n) => n.source === 'manual') && !srcs.includes('manual')) srcs.push('manual');
      if (srcs.length) {
        siteBox.appendChild(h('div', { class: 'field-label' }, '周辺建物の出典'));
        // PLATEAU は使ったデータセット（市区・年度・LOD）ごとに 1 行
        for (const s of srcs) for (const t of s === 'plateau' ? plateauSourceLabels() : [NEIGHBOR_SOURCE_LABEL[s]]) siteBox.appendChild(h('div', { style: 'font-size:12.5px;margin:2px 0' }, t, kindTag(sourceKind(s, list))));
      }
      for (const n of study.neighborNotes) siteBox.appendChild(h('div', { class: 'info-box' }, n));
      if (study.horizon) siteBox.appendChild(h('div', { class: 'info-box' }, `周囲の山・丘による日照の遮りを考慮しています（半径約 ${study.horizon.radiusKm} km の地形）。`));
      siteBox.appendChild(
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => void shell.go('place') }, '場所を変える'), h('button', { class: 'btn sm', onclick: () => void shell.go('model') }, '建物を調整する')),
      );
    };
    const siteFold = fold('建設地と建物', { meta: f.address }, siteBox);
    side.appendChild(siteFold);

    // ---- 周辺の見た目: Google 実写 3D（Google Earth の街並み）／PLATEAU の写真付き 3D ----
    /** 押しつぶす範囲: 敷地の輪郭、無ければ計画の家の外形を 2 m 広げた範囲 */
    const earthSitePoly = (): { e: number; n: number }[] | null => {
      const site = sitePolygonEN();
      if (site) return site;
      const fp = buildingFootprintEN();
      if (!fp || fp.length < 3) return null;
      const cx = fp.reduce((a, p) => a + p.e, 0) / fp.length;
      const cn = fp.reduce((a, p) => a + p.n, 0) / fp.length;
      return fp.map((p) => {
        const d = Math.hypot(p.e - cx, p.n - cn) || 1;
        return { e: p.e + ((p.e - cx) / d) * 2, n: p.n + ((p.n - cn) / d) * 2 };
      });
    };
    const storedKey = () => {
      try {
        return (localStorage.getItem('googleMapsKey') ?? '').trim();
      } catch {
        return '';
      }
    };
    const earthBlock = () => {
      const status = h('p', { class: 'hint', style: 'margin:4px 0 0' });
      // ---- 写真の建物を囲んで消す（周辺建物のデータに無い建物: 新しい家・物置・カーポートなど） ----
      let stopDraw: (() => void) | null = null;
      const drawBtn = h('button', { class: 'btn sm', style: 'margin-top:6px' }, '✏️ 写真の建物を囲んで消す') as HTMLButtonElement;
      const drawHint = h('p', { class: 'hint', style: 'margin:4px 0 0;display:none' }, '消したい建物の角を順にクリック（真上から見ると足元どおりに囲めます）。最初の角をクリック・ダブルクリック・Enter で消します。Backspace で 1 つ戻す、Esc でやめる');
      const eraseList = h('div');
      const renderEraseList = () => {
        clear(eraseList);
        const fr = study.frame;
        if (!fr || !study.earthErase.length) return;
        const rows = study.earthErase.map((r, i) =>
          h(
            'div',
            { class: 'earth-erase-row' },
            h('span', null, `範囲 ${i + 1}（約 ${Math.round(ringAreaEN(r.map((p) => frameToLocal(fr, p))))} ㎡）`),
            h(
              'button',
              {
                class: 'lnk',
                onclick: () => {
                  study.earthErase.splice(i, 1);
                  refreshEarthErase(scene);
                  renderEraseList();
                },
              },
              '戻す',
            ),
          ),
        );
        eraseList.append(
          h('p', { class: 'hint', style: 'margin:6px 0 2px' }, `囲んで消した範囲 ${study.earthErase.length} か所`),
          ...rows,
          study.earthErase.length > 1
            ? h(
                'button',
                {
                  class: 'lnk',
                  onclick: () => {
                    study.earthErase = [];
                    refreshEarthErase(scene);
                    renderEraseList();
                  },
                },
                'すべて戻す',
              )
            : '',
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
        const fr = study.frame;
        if (!fr) return;
        setDrawing(true);
        stopDraw = startEraseDraw({
          canvas: scene.renderer.domElement,
          camera: () => scene.camera,
          overlay: scene.groups.select,
          targets: () => earthTargets(scene),
          toEN: (p) => worldToEN(p),
          toWorld: (e, n, y) => enToWorld(e, n, y),
          invalidate: () => scene.invalidate(),
          onDone: (ring) => {
            study.earthErase.push(ring.map((p) => frameFromLocal(fr, p.e, p.n)));
            refreshEarthErase(scene);
            renderEraseList();
            toast(`囲んだ範囲を写真から消しました（約 ${Math.round(ringAreaEN(ring))} ㎡）。一覧の「戻す」で元に戻せます`, 'ok', 5000);
          },
          onEnd: () => {
            stopDraw = null;
            setDrawing(false);
          },
        });
      });
      disposers.push(() => stopDraw?.());
      renderEraseList();
      const coverChk = h('input', {
        type: 'checkbox',
        checked: study.show.eraseCover,
        onchange: (e: Event) => {
          study.show.eraseCover = (e.target as HTMLInputElement).checked;
          refreshEarthErase(scene);
          scene.invalidate();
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
      const keyIn = h('input', { type: 'password', placeholder: 'Google Maps API キー（Map Tiles API を有効にしたもの）', autocomplete: 'off', value: storedKey(), style: 'width:100%' }) as HTMLInputElement;
      const keyRow = h('div', { class: 'field', style: 'margin:4px 0 0;display:none' }, keyIn);
      const sel = h(
        'select',
        null,
        h('option', { value: 'off' }, '標準（周辺建物の形・航空写真）'),
        h('option', { value: 'google' }, 'Google 実写 3D（Google Earth の街並み・要 API キー）'),
        h('option', { value: 'plateau' }, 'PLATEAU 写真付き 3D（無料・一部の市区）'),
      ) as HTMLSelectElement;
      sel.value = earthMode(scene);
      const show = (st: EarthStatus) => {
        status.style.color = st.kind === 'error' ? '#b3402a' : '';
        status.textContent =
          st.kind === 'checking'
            ? '確認しています…'
            : st.kind === 'loading'
              ? '実写 3D を読み込み中…（敷地の周りから順に細かくなります）'
              : st.kind === 'ready'
                ? '表示中。計画の家の影は写真の地面・お隣に重ねて描きます。敷地の既存の建物と、隠した周辺建物は写真からも消します（建物をクリック →「隠す」）。日照時間・日影図の数値は、これまでどおり周辺建物の形で計算します'
                : st.kind === 'error'
                  ? st.message
                  : '';
        if (st.kind === 'error') sel.value = earthMode(scene);
        eraseBox.style.display = st.kind === 'ready' || st.kind === 'loading' ? '' : 'none';
        if (st.kind !== 'ready' && st.kind !== 'loading') stopDraw?.();
        keyRow.style.display = sel.value === 'google' || (st.kind === 'error' && /キー|API/.test(st.message)) ? '' : 'none';
      };
      const run = async () => {
        const mode = sel.value as EarthMode;
        if (mode === 'google') {
          keyRow.style.display = '';
          if (!keyIn.value.trim()) {
            show({ kind: 'error', message: 'Google の API キーを入れてください（Google Cloud で「Map Tiles API」を有効にしたキー。このパソコンのブラウザにだけ保存します）' });
            keyIn.focus();
            return;
          }
          try {
            localStorage.setItem('googleMapsKey', keyIn.value.trim());
          } catch {
            /* 保存できない環境 */
          }
        }
        // 実写を出す間は、航空写真の板は要らない（実写の地面と重なる）。周辺建物の箱は影を受ける面として残す
        const ground = pinGroundEllipH(f.groundElev, study.neighbors.map((n) => n.plateau));
        await setEarthMode(scene, mode, { lat: f.lat, lon: f.lon, key: keyIn.value.trim(), sitePoly: earthSitePoly(), ground });
        show(earthStatus(scene));
      };
      sel.addEventListener('change', () => void run());
      keyIn.addEventListener('change', () => {
        if (sel.value === 'google') void run();
      });
      disposers.push(onEarthStatus(scene, show));
      show(earthStatus(scene));
      return h(
        'div',
        { style: 'margin-top:10px' },
        field('周辺の見た目', sel),
        keyRow,
        status,
        eraseBox,
        h('details', { class: 'hint-fold' }, h('summary', { class: 'hint', style: 'cursor:pointer' }, '周辺の見た目について'), h('p', { class: 'hint' }, '「Google 実写 3D」は Google Earth と同じ写真測量の街並みで、家・樹木・塀・地形まで写真のとおりに出ます。Google Cloud で「Map Tiles API」を有効にした API キーが要ります（無料枠を超えると課金）。「PLATEAU 写真付き 3D」は国の 3D 都市モデルで、キーは要りませんが、写真付きの建物があるのは一部の市区です。どちらも見た目の再現用で、利用規約により保存・書き出しはできません。日照時間・日影図の数値は、周辺建物（PLATEAU・国土地理院）の形で計算します。'), h('p', { class: 'hint' }, '写真の建物を消すしくみ: 写真は建物と地面がひと続きの面なので、建物を 1 棟だけ抜き出すことはできません。消す建物の足元の範囲を地面の高さまで押しつぶして消します（Google は屋根の写真が地面に引き伸ばされて残るので、その上に真上からの航空写真をかぶせて整えます。PLATEAU は地面の下に沈めます）。敷地の中の既存の建物は自動で、周辺の建物は「隠す」と同時に消え、「戻す」で元に戻ります。データに無い建物は「写真の建物を囲んで消す」で消せます。')),
      );
    };

    // ---- サイド 2: 表示 ----
    type ShowKey = keyof typeof study.show;
    const showCheck = (key: ShowKey, label: string, extra?: () => void) =>
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: study.show[key],
          onchange: (e: Event) => {
            study.show[key] = (e.target as HTMLInputElement).checked;
            extra?.();
            applyShow();
          },
        }),
        label,
      );
    const neighborsCheck = showCheck('neighbors', '周辺建物');
    side.appendChild(
      section(
        '表示',
        showCheck('aerial', '航空写真（地面に貼る）', () => rebuildEnv()),
        neighborsCheck,
        ...(TOWN_READY
          ? [
              h(
                'label',
                { class: 'check', title: TOWN_NOTE },
                h('input', {
                  type: 'checkbox',
                  'data-role': 'town',
                  checked: study.show.town,
                  onchange: (e: Event) => {
                    setTownShown(scene, (e.target as HTMLInputElement).checked);
                    applyShow();
                  },
                }),
                '想定の街並み（見た目だけ）',
              ),
              h(
                'label',
                { class: 'check', style: 'margin-left:22px', title: '電線が計画の家の前を横切って見づらいときに外します（想定の物。影の計算には関わりません）' },
                h('input', {
                  type: 'checkbox',
                  'data-role': 'town-wires',
                  checked: study.show.wires,
                  onchange: (e: Event) => {
                    study.show.wires = (e.target as HTMLInputElement).checked;
                    syncTown(scene);
                  },
                }),
                '電柱・電線',
              ),
              h('p', { class: 'hint', style: 'margin:0 0 6px 22px' }, '窓・塀・電柱・植栽などを想定で足します。影の計算には入れていません。'),
            ]
          : []),
        showCheck('sunPath', '方位の輪といまの太陽の位置'),
        showCheck('site', '敷地の輪郭'),
        showCheck('points', '測定点'),
        h(
          'label',
          { class: 'check', title: 'PLATEAU の箱形（LOD1）の低層住宅に、最高高さから推定した屋根をかぶせます（実際の屋根の形ではありません。影・解析にも入ります）。切り替えると周辺建物を取り直します' },
          h('input', {
            type: 'checkbox',
            checked: study.roofEstimate,
            onchange: (e: Event) => {
              study.roofEstimate = (e.target as HTMLInputElement).checked;
              void loadEnv();
            },
          }),
          ' 推定の屋根をつける',
        ),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', title: '地形・航空写真・周辺建物を国土地理院・PLATEAU から再取得します。手動で追加した隣家・高さの修正・隠した建物は残ります', onclick: () => void loadEnv() }, '🔄 周辺建物を取り直す')),
        earthBlock(),
      ),
    );

    // ---- サイド 3: 周辺建物の修正 ----
    /** 高さの修正（手動の隣家は本体を、自動取得の建物は上書きを書き換える） */
    const setHeight = (id: string, height: number) => {
      const n = study.neighbors.find((x) => x.id === id);
      if (!n || !(height > 0)) return;
      if (n.source === 'manual') {
        n.height = height;
        n.heightKind = 'manual';
      } else {
        // 手で直した屋根があっても、高さを入れたら高さを優先する（屋根の仕様の高さのままで、入れた高さが無視されていた）
        const { roof: _roof, ...cur } = study.neighborOverrides[id] ?? {};
        void _roof;
        study.neighborOverrides[id] = { ...cur, height: Math.round(height * 10) / 10 };
      }
      emit('neighbors');
    };
    /** 隠す（直近に選んだ隠し方・理由で。「隠した建物」から戻せる） */
    const hideIds = (ids: string[], info = getHideDefaults()) => {
      setHideDefaults(info);
      const k = setNeighborsHidden(ids, true, info);
      if (k) toast(hideToastText(k, info.mode), 'ok');
    };
    /** 手動で追加した隣家を消す（戻せない） */
    const deleteManual = (id: string) => {
      study.neighbors = study.neighbors.filter((x) => x.id !== id);
      delete study.neighborOverrides[id];
      emit('neighbors');
      toast('手動で追加した隣家を削除しました', 'ok');
    };
    const nameOf = (n: Neighbor) => n.label ?? `${SRC_SHORT[n.source]}の建物`;
    /** 建物（足跡、無ければピン）からの距離と、建物の中心から見た方向 */
    const whereOf = (n: Neighbor) => neighborWhere(n, buildingFootprintEN(), worldToEN(center)).text;

    let pop: HTMLElement | null = null;
    const closePop = () => {
      pop?.remove();
      pop = null;
    };
    const openPop = (n: Neighbor, e: PointerEvent) => {
      closePop();
      const eff = visibleNeighbors().find((x) => x.id === n.id) ?? n;
      const hIn = num(eff.height, 1, 300, 0.1);
      // 隠し方・理由（「非表示にする」で使う。選んだものは次に隠すときの既定）
      const popOpts = hideOptionsControl({ remember: true, compact: true });
      // PLATEAU の建物: 出典（年度・LOD・箱形／屋根形状）、実測の最高高さ／モデルの高さ、所在、PLATEAU 地盤 T.P.／地形 T.P.、建物 ID の行（plateauInfoLines）。
      // 属性の無い PLATEAU の建物（旧形式の保存データ）は従来どおり出典の 1 行
      const info = plateauInfoLines(eff);
      // 実形状（mesh）は高さを変えると足元を固定して縦に伸縮する。「最高高さに合わせる」は実測の最高高さ（bldg:measuredHeight）が 0.5 m 以上違うときだけ
      const stretch = !!eff.mesh && !!eff.plateau;
      // 屋根・階高の編集欄（PLATEAU の建物は mesh・高さ・属性を、箱形の建物は屋根の仕様・高さを入力値で作り直す）
      const roofEd = createRoofEditor(
        eff,
        !!study.neighborOverrides[n.id]?.roof,
        (spec) => {
          closePop();
          if (setNeighborRoof(n.id, spec)) toast('屋根を入力値にしました（影・解析を作り直します）', 'ok');
        },
        () => {
          closePop();
          if (setNeighborRoof(n.id, null)) toast('屋根を自動の推定に戻しました', 'ok');
        },
      );
      const mh = measuredHeightPreset(eff);
      const presets: [string, number][] = mh ? [[mh.label, mh.value], ...PRESETS] : PRESETS;
      pop = h(
        'div',
        { class: `pop${info.length ? ' plateau-pop' : ''}` },
        h('h5', null, eff.label ?? '周辺建物', kindTag(eff.heightKind)),
        h('div', { class: 'hint' }, whereOf(eff)),
        info.length
          ? h('div', { class: 'src-lines' }, ...info.map((t) => h('div', null, t)))
          : h('div', { class: 'hint' }, `出典: ${SRC_SHORT[eff.source]}${eff.heightKind === 'estimated' ? '（高さは建物の種類からの推定です）' : ''}`),
        h('div', { class: 'row' }, stretch ? '高さ（形状を縦に伸縮）' : '高さ', hIn, 'm'),
        h('div', { class: 'row', style: 'flex-wrap:wrap' }, ...presets.map(([l, v]) => h('button', { class: `btn sm${mh && l === mh.label ? ' measured-preset' : ''}`, title: mh && l === mh.label ? 'PLATEAU の実測の最高高さ（bldg:measuredHeight）。LOD1 の形状の天端は点群の中央値で、最高高さより低めです' : undefined, onclick: () => (hIn.value = String(v)) }, l))),
        roofEd ? roofEd.el : null,
        // 現況写真から外壁・屋根の色を取る（実際の家の色に）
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
                await pickColorsFromPhoto(file, eff.label ?? '周辺建物', (c) => {
                  closePop();
                  setNeighborColors(n.id, c);
                  toast('現況写真の色にしました', 'ok');
                });
              },
            },
            '📷 現況写真から色を取る',
          ),
          eff.wallColor || eff.roofColor ? h('button', { class: 'btn sm ghost', onclick: () => { closePop(); setNeighborColors(n.id, null); } }, '色を外す') : null,
        ),
        popOpts.el,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn sm dark',
              onclick: () => {
                setHeight(n.id, +hIn.value);
                closePop();
              },
            },
            '適用',
          ),
          h(
            'button',
            {
              class: 'btn sm',
              title: '上で選んだ隠し方（計算から除外 = 影・解析からも外す／表示だけ隠す = 影・解析には残す）と理由で隠します（「隠した建物」から戻せます）',
              onclick: () => {
                const info = popOpts.get();
                closePop();
                hideIds([n.id], info);
              },
            },
            '非表示にする',
          ),
          n.source === 'manual'
            ? h(
                'button',
                {
                  class: 'btn sm',
                  title: '手動で追加した隣家を消します（戻せません）',
                  onclick: () => {
                    closePop();
                    deleteManual(n.id);
                  },
                },
                '削除',
              )
            : null,
          h('button', { class: 'btn sm ghost', onclick: closePop }, '閉じる'),
        ),
      );
      // 画面の中・下の時刻のバーより上に収め、見出しをつかんで動かせるように（以前は下に出て、適用などのボタンがバーの裏に隠れていた）
      placeFloating(pop, stage, e.clientX, e.clientY, { bottomBar: bar });
      hIn.focus();
      hIn.select();
    };
    disposers.push(closePop);

    const nbSummary = h('div', { class: 'info-box' });
    const nbList = h('div');
    const neighborRow = (n: Neighbor, dist: number, br: number, hours?: number) => {
      const done = !!n.confirmed;
      // 表示だけ隠した建物も影・解析には入るので高さを確かめる（「非表示」は出さない。隠し方は「隠した建物」で直す）
      const viewOnly = !!n.hidden && n.hideMode === 'view';
      const hIn = num(n.height, 1, 300, 0.1);
      const applyH = (v: number) => {
        if (!(v > 0)) return;
        setHeight(n.id, v);
      };
      return h(
        'div',
        { class: `nb-row ${done ? 'done' : ''}` },
        h(
          'div',
          null,
          h('b', null, nameOf(n)),
          kindTag(n.heightKind),
          h('span', { class: `acc-tag acc-${accuracyOf(n)}` }, ACCURACY_LABEL[accuracyOf(n)]),
          h('span', { class: 'meta' }, `約 ${Math.round(dist)} m・${bearingName(br)}側・高さ 約 ${n.height.toFixed(1)} m${hours != null ? `・冬至の日影 ${hours} 時間` : ''}${viewOnly ? '・表示だけ隠した建物（影・解析には含む）' : ''}`),
        ),
        h('div', { class: 'btn-row', style: 'margin:4px 0' }, ...PRESETS.map(([l, v]) => h('button', { class: 'btn sm', onclick: () => applyH(v) }, l))),
        h(
          'div',
          { class: 'btn-row', style: 'margin:4px 0;align-items:center' },
          hIn,
          h('span', { class: 'meta' }, 'm'),
          h('button', { class: 'btn sm', onclick: () => applyH(+hIn.value) }, '適用'),
          h(
            'button',
            {
              class: 'btn sm dark',
              title: '現地で測った高さとして確定します（日影図の脚注・レポートに「実測で確定した建物 N 棟」と出ます）',
              onclick: () => {
                if (!(+hIn.value > 0)) return;
                setNeighborConfirmed(n.id, true);
                applyH(+hIn.value);
              },
            },
            '実測で確定',
          ),
          viewOnly ? null : h('button', { class: 'btn sm ghost', title: '直近に選んだ隠し方・理由で隠します（「隠した建物」から戻せ、隠し方・理由も直せます）', onclick: () => hideIds([n.id]) }, '非表示'),
          h(
            'label',
            { class: 'check', style: 'margin:0 0 0 auto' },
            h('input', {
              type: 'checkbox',
              checked: done,
              onchange: (e: Event) => {
                setNeighborConfirmed(n.id, (e.target as HTMLInputElement).checked);
                renderNeighborList();
              },
            }),
            '確認済（高さを確かめた）',
          ),
        ),
      );
    };
    const renderNeighborList = () => {
      const list = visibleNeighbors();
      const c = neighborCounts(list);
      const excl = excludedNeighbors().length;
      const viewOnly = viewOnlyNeighbors().length;
      const onSite = siteExcludedCount(buildingExclusionEN());
      nbSummary.textContent = `周辺建物 ${c.total}棟（実測の高さ ${c.measured}・推定 ${c.estimated}・手入力 ${c.manual}）${excl ? `・計算から除外 ${excl}棟` : ''}${viewOnly ? `・表示だけ隠した建物 ${viewOnly}棟（影・解析には含む）` : ''}${onSite ? `。敷地・建物に重なる ${onSite}棟は自動で外しています` : ''}`;
      clear(nbList);
      const fp = buildingFootprintEN();
      const ref: EN[] = fp && fp.length >= 3 ? fp : [{ e: 0, n: 0 }];
      const cEN = worldToEN(center);
      // 影・解析に入る建物（表示だけ隠した建物も含む）のうち、冬至の 8〜16 時に敷地（無ければ建物）へ影を落とす建物を、影の時間の長い順に。
      // 現地で高さを測って確定する対象の絞り込み（確定済みは後ろ）
      const f = study.frame;
      const target = sitePolygonEN() ?? fp;
      const ranked = f ? rankShadowCasters(analysisNeighborsForScene(buildingExclusionEN()), target, f.lat, f.lon, new Date().getFullYear()) : [];
      const cands = ranked
        .map((x) => ({ n: x.n, hours: x.hours, dist: ringDistance(x.n.ring, ref), br: bearingEN(cEN, ringMean(x.n.ring)) }))
        .sort((a, b) => (a.n.confirmed ? 1 : 0) - (b.n.confirmed ? 1 : 0) || b.hours - a.hours);
      const open = cands.filter((x) => !x.n.confirmed).length;
      nbList.appendChild(h('div', { class: 'field-label', style: 'margin-top:8px' }, `要確認の建物（冬至に敷地へ影を落とす順）: ${cands.length}棟${cands.length ? `（未確定 ${open}）` : ''}`));
      nbList.appendChild(h('p', { class: 'hint' }, '現地で高さを測れたら「実測で確定」。確定した棟は日影図の脚注・レポートに明記されます。'));
      if (!cands.length) nbList.appendChild(h('p', { class: 'hint' }, target ? '該当なし' : '敷地の輪郭か建物を置くと、影を落とす建物を抽出します'));
      for (const x of cands) nbList.appendChild(neighborRow(x.n, x.dist, x.br, x.hours));
    };

    const dirSel = h('select', null, DIR8.map((d, i) => h('option', { value: i * 45, selected: d === '南' }, d))) as HTMLSelectElement;
    const distIn = num(10, 1, 300, 0.5);
    const widIn = num(8, 1, 200, 0.5);
    const depIn = num(8, 1, 200, 0.5);
    const hgtIn = num(7, 1, 300, 0.1);
    const addManual = () => {
      const dirDeg = +dirSel.value;
      const n = makeManualNeighbor(dirDeg, +distIn.value, +widIn.value, +depIn.value, +hgtIn.value);
      // 建物の中心からの方向・距離にする（ピンと建物がずれていても分かりやすい）
      const c = worldToEN(center);
      n.ring = n.ring.map((p) => ({ e: p.e + c.e, n: p.n + c.n }));
      if (!n.label) n.label = `隣家（${DIR8[Math.round(dirDeg / 45) % 8]}・約${Math.round(+distIn.value)}m）`;
      study.neighbors.push(n);
      emit('neighbors');
      toast('隣家を追加しました（クリックすると高さを直せます）', 'ok');
    };
    const clearManual = () => {
      const k = study.neighbors.filter((n) => n.source === 'manual').length;
      if (!k) {
        toast('手動で追加した隣家はありません');
        return;
      }
      study.neighbors = study.neighbors.filter((n) => n.source !== 'manual');
      emit('neighbors');
      toast(`手動で追加した隣家 ${k} 棟を消しました`, 'ok');
    };
    // 建物を選んで隠す／戻す（取り壊す既存の家・もう無い建物・形の違う建物・比較のために外したい建物）
    const hide = createNeighborHide({
      scene,
      stage,
      barHost: stageLeft,
      exclusion: () => buildingExclusionEN(),
      nameOf,
      whereOf,
      onModeChange: (onOff) => {
        closePop();
        queueMicrotask(() => planned.syncBar());
        if (!onOff) return;
        if (placing) setPlacing(false);
        planned.stop();
        // 周辺建物の表示を切っていたら入れる（見えない建物は選べない）
        if (!study.show.neighbors) {
          study.show.neighbors = true;
          const cb = neighborsCheck.querySelector('input');
          if (cb) cb.checked = true;
          applyShow();
        }
      },
    });
    // 想定の家（未建築の隣家）: 置く・選んで直す・ドラッグで動かす（建物を選んで隠す・測定点の配置とは排他）
    const planned = createPlannedEdit({
      scene,
      stage,
      bottomBar: bar,
      center: () => center,
      hide: { active: () => hide.active(), set: (v) => hide.setActive(v) },
      blocked: () => hide.active() || placing,
      onSelect: closePop,
      onArm: () => {
        closePop();
        if (hide.active()) hide.setActive(false);
        if (placing) setPlacing(false);
        // 周辺建物の表示を切っていたら入れる（置いた家が見えない）
        if (!study.show.neighbors) {
          study.show.neighbors = true;
          const cb = neighborsCheck.querySelector('input');
          if (cb) cb.checked = true;
          applyShow();
        }
      },
    });
    stageLeft.insertBefore(planned.bar, chipsLine);
    afterEnvRebuild = () => {
      hide.refresh();
      planned.refresh();
    };
    disposers.push(() => {
      afterEnvRebuild = null;
      hide.dispose();
      planned.dispose();
    });
    neighborSection = fold(
      '周辺建物の修正',
      { meta: '高さ・隠す・隣家の追加' },
      h('p', { class: 'hint' }, '建物をクリックすると高さを直せます（推定値は薄い茶色）。取り壊す家・データの誤りは「建物を選んで隠す」で除外できます。'),
      nbSummary,
      h('div', { class: 'btn-row' }, hide.button),
      hide.hiddenList,
      nbList,
      h('div', { class: 'field-label', style: 'margin-top:12px' }, '隣家を手動で追加（建物の中心からの方向・距離）'),
      h('div', { class: 'manual-grid' }, field('方向', dirSel), field('距離 m', distIn), field('幅 m', widIn), field('奥行 m', depIn), field('高さ m', hgtIn)),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: addManual }, '＋ 隣家を追加'), h('button', { class: 'btn sm ghost', onclick: clearManual }, '手動で追加した隣家をすべて消す')),
      planned.el,
    );
    side.appendChild(neighborSection);

    // ---- 3D のクリック（隣家の選択・測定点の配置）。ドラッグ（回転・移動）と区別する ----
    let placing = false;
    let down: { x: number; y: number; t: number } | null = null;
    const pickNeighbor = (e: PointerEvent) => {
      closePop();
      // 何も無い所・ほかの建物のクリックで想定の家の選択・編集欄を閉じる
      planned.select(null);
      const hit = scene.pick(scene.ndcFromEvent(e), [scene.groups.neighbors]);
      const id = neighborIdOf(hit?.object);
      if (!id) return;
      const n = study.neighbors.find((x) => x.id === id);
      if (!n) return;
      openPop(n, e);
    };
    const onDown = (e: PointerEvent) => {
      // 実写の建物を囲んで消している間は、そちらでクリックを扱う
      if (eraseDrawActive()) {
        down = null;
        return;
      }
      // 建物を選んで隠すモード中はそちらで扱う（Shift＋ドラッグの範囲選択は回転に渡さない）
      if (hide.onPointerDown(e)) {
        down = null;
        return;
      }
      // 想定の家を掴んだ（ドラッグで移動・クリックで編集欄）・置くモード中のクリックは plannedEdit で扱う
      if (planned.onPointerDown(e)) {
        down = null;
        return;
      }
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const onUp = (e: PointerEvent) => {
      if (eraseDrawActive()) {
        down = null;
        return;
      }
      if (hide.onPointerUp(e)) {
        down = null;
        return;
      }
      if (planned.onPointerUp(e)) {
        down = null;
        return;
      }
      if (e.button !== 0 || !down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const dt = performance.now() - down.t;
      down = null;
      if (moved > 6 || dt > 700) return;
      if (placing) placePoint(e);
      else pickNeighbor(e);
    };
    canvas.addEventListener('pointerdown', onDown, true);
    canvas.addEventListener('pointerup', onUp, true);
    disposers.push(() => {
      canvas.removeEventListener('pointerdown', onDown, true);
      canvas.removeEventListener('pointerup', onUp, true);
    });

    // ---- サイド 4: 日当たりの解析 ----
    // 地面の日照時間マップ
    const heatBtn = h('button', { class: 'btn sm' }) as HTMLButtonElement;
    const heatMax = h('span');
    const heatLegend = h('div', { class: 'legend', style: 'display:none;margin:6px 0' }, h('span', null, '0時間'), h('div', { class: 'grad' }), heatMax);
    const syncHeatUI = () => {
      heatBtn.textContent = heat ? '🌡 地面の日照時間マップを消す' : '🌡 地面の日照時間マップ（表示中の日付）';
      heatBtn.classList.toggle('dark', !!heat);
      heatLegend.style.display = heat ? 'flex' : 'none';
      if (heat) heatMax.textContent = `${Number(heat.userData.maxHours ?? 0).toFixed(1)}時間`;
    };
    const removeHeat = () => {
      if (!heat) return;
      scene.groups.overlay.remove(heat);
      disposeMesh(heat);
      heat = null;
      scene.invalidate();
    };
    const runHeat = async () => {
      if (heat) {
        removeHeat();
        syncHeatUI();
        return;
      }
      const pm = progressModal(`${ui.month}月${ui.day}日の地面の日照時間マップを計算しています`);
      try {
        const half = Math.max(22, buildingExtent() * 1.2 + 8);
        const g = await groundSunHoursStudy(scene, dayNow(), {
          center: center.clone(),
          half,
          groundY: groundYWorld,
          onProgress: (r) => pm.set(r),
          signal: pm.signal,
          ...({ horizon: study.horizon ?? undefined } as object),
        });
        if (pm.signal.aborted) return;
        const rs = rsNow();
        const max = Math.max(1, rs.sunset - rs.sunrise);
        const fp = currentPlaced()?.footprintWorld() ?? null;
        const mesh = groundHeatmapMesh(g, max, groundYWorld, fp && fp.length >= 3 ? (x, z) => !pointInPoly(x, z, fp) : undefined);
        mesh.userData.maxHours = max;
        mesh.userData.heatmap = true;
        heat = mesh;
        scene.groups.overlay.add(mesh);
        scene.invalidate();
        syncHeatUI();
        // レポート用に真上から撮影して、視点は戻す
        const prev = scene.currentView();
        scene.applyView(viewOf('top', center, R, bh));
        study.results.heatmapUrl = await scene.capture(1600, 900);
        scene.applyView(prev);
        study.results.heatmapLabel = `${ui.month}月${ui.day}日（この日の昼の長さ ${max.toFixed(1)}時間）`;
        toast('日照時間マップを作成しました', 'ok');
      } catch (e) {
        if (!isAbort(e)) {
          console.error(e);
          toast(`日照時間マップの作成に失敗しました: ${(e as Error).message}`, 'error');
        }
      } finally {
        pm.close();
      }
    };
    heatBtn.addEventListener('click', () => void runHeat());

    // 建物の面の日照時間
    const facadeBtn = h('button', { class: 'btn sm', disabled: landOnly, title: landOnly ? '建物の 3D データを読み込むと使えます' : '' }) as HTMLButtonElement;
    const facadeMax = h('span');
    const facadeLegend = h('div', { class: 'legend facade', style: 'display:none;margin:6px 0' }, h('span', null, '0時間'), h('div', { class: 'grad' }), facadeMax);
    const syncFacadeUI = () => {
      facadeBtn.textContent = facade ? '🏠 建物の面の日照時間を消す' : '🏠 建物の面の日照時間（表示中の日付）';
      facadeBtn.classList.toggle('dark', !!facade);
      facadeLegend.style.display = facade ? 'flex' : 'none';
      if (facade) facadeMax.textContent = `${Number(facade.userData.maxHours ?? 0).toFixed(1)}時間`;
    };
    const removeFacade = () => {
      if (!facade) return;
      scene.groups.overlay.remove(facade);
      disposeMesh(facade);
      facade = null;
      scene.invalidate();
    };
    const runFacade = async () => {
      if (facade) {
        removeFacade();
        syncFacadeUI();
        return;
      }
      if (!study.model) {
        toast('建物の 3D データを読み込むと使えます');
        return;
      }
      const pm = progressModal(`${ui.month}月${ui.day}日の建物の面の日照時間を計算しています`);
      try {
        const mesh = await facadeSunHours(scene, dayNow(), { onProgress: (r) => pm.set(r), signal: pm.signal, ...({ horizon: study.horizon ?? undefined } as object) });
        if (pm.signal.aborted) return;
        if (mesh.userData.maxHours == null) {
          const rs = rsNow();
          mesh.userData.maxHours = Math.max(1, rs.sunset - rs.sunrise);
        }
        facade = mesh;
        scene.groups.overlay.add(mesh);
        scene.invalidate();
        syncFacadeUI();
        study.results.facadeUrl = await scene.capture(1600, 900);
        study.results.facadeLabel = `${ui.month}月${ui.day}日（この日の昼の長さ ${Number(facade?.userData.maxHours ?? 0).toFixed(1)}時間）`;
        toast('建物の面の日照時間を表示しました', 'ok');
      } catch (e) {
        if (!isAbort(e)) {
          console.error(e);
          toast(`面の日照時間の計算に失敗しました: ${(e as Error).message}`, 'error');
        }
      } finally {
        pm.close();
      }
    };
    facadeBtn.addEventListener('click', () => void runFacade());

    // 測定点
    const rebuildMarkers = () => {
      clearGroup(scene.groups.markers);
      try {
        study.points.forEach((p, i) => scene.groups.markers.add(measureMarker(p, i)));
      } catch (e) {
        console.warn('測定点のマーカーを作れませんでした', e);
      }
      scene.groups.markers.visible = study.show.points;
      scene.invalidate();
    };
    const placeBtn = h('button', { class: 'btn sm' }, '＋ クリックで測定点を置く') as HTMLButtonElement;
    const setPlacing = (p: boolean) => {
      if (p && hide.active()) hide.setActive(false);
      if (p) planned.stop();
      placing = p;
      placeBtn.classList.toggle('dark', p);
      placeBtn.textContent = p ? '測定点を置くのをやめる（Esc）' : '＋ クリックで測定点を置く';
      canvas.style.cursor = p ? 'crosshair' : scene.navMode === 'pan' ? 'grab' : '';
      setNote(p ? '建物の面や地面をクリックすると測定点を置きます（Esc で終了）' : null);
    };
    placeBtn.addEventListener('click', () => setPlacing(!placing));
    disposers.push(() => {
      if (placing) setPlacing(false);
    });

    const placePoint = (e: PointerEvent) => {
      const hit = scene.pick(scene.ndcFromEvent(e), [scene.groups.building, scene.groups.terrain]);
      if (!hit) {
        toast('建物の面か地面をクリックしてください');
        return;
      }
      const onTerrain = isDescendant(hit.object, scene.groups.terrain);
      let normal = new THREE.Vector3(0, 1, 0);
      if (!onTerrain && hit.face) normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      // 外向き（カメラ側）に揃える
      const toCam = scene.camera.position.clone().sub(hit.point);
      if (normal.dot(toCam) < 0) normal.negate();
      const n = study.points.length + 1;
      study.points.push({ id: uid('pt'), label: `測定点${n}`, pos: [hit.point.x, hit.point.y, hit.point.z], normal: [normal.x, normal.y, normal.z] });
      emit('points');
      toast(`測定点${n} を置きました（${onTerrain ? '地面' : '建物の面'}）`, 'ok');
    };
    const ptBox = h('div');
    const renderPoints = () => {
      clear(ptBox);
      if (!study.points.length) {
        ptBox.appendChild(h('p', { class: 'hint' }, 'まだ測定点がありません。窓の中心などに置くと、季節ごとに日が当たる時間と時間帯が分かります。'));
        return;
      }
      const dates = keyDates(ui.year);
      const cell = (p: (typeof study.points)[number], d: (typeof dates)[number]) => {
        const r = p.results?.find((x) => x.dateId === d.id) ?? p.results?.find((x) => x.month === d.month && x.day === d.day);
        if (!r) return h('td', { style: 'color:var(--ink3)' }, '—');
        return h(
          'td',
          null,
          h('div', null, h('b', null, `${r.hours.toFixed(1)}時間`)),
          h('div', { class: 'spans' }, r.spans.length ? r.spans.map(([a, b]) => `${formatHM(a)}〜${formatHM(b)}`).join('、') : '日は当たりません'),
        );
      };
      ptBox.appendChild(
        h(
          'table',
          { class: 'pt-table' },
          h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, '名前'), ...dates.map((d) => h('th', null, d.label)), h('th', null, ''))),
          h(
            'tbody',
            null,
            ...study.points.map((p, i) =>
              h(
                'tr',
                null,
                h('td', null, String(i + 1)),
                h(
                  'td',
                  null,
                  h('input', {
                    type: 'text',
                    value: p.label,
                    title: '名前を変える',
                    onchange: (e: Event) => {
                      p.label = (e.target as HTMLInputElement).value.trim() || `測定点${i + 1}`;
                      emit('points');
                    },
                  }),
                ),
                ...dates.map((d) => cell(p, d)),
                h(
                  'td',
                  null,
                  h(
                    'button',
                    {
                      class: 'del',
                      title: '削除',
                      onclick: () => {
                        study.points.splice(i, 1);
                        emit('points');
                      },
                    },
                    '×',
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    };
    const runPoints = async () => {
      if (!study.points.length) {
        toast('先に測定点を置いてください');
        return;
      }
      const pm = progressModal('測定点の日照時間を解析しています（冬至・春分・夏至・秋分）');
      try {
        const dates = studyDates(ui.year);
        const pts = [...study.points];
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          pm.set(i / pts.length, `${p.label} を解析中…`);
          const res = await measurePointHours(scene, p, dates, { lat: f.lat, lon: f.lon }, { signal: pm.signal, ...({ horizon: study.horizon ?? undefined } as object) });
          if (pm.signal.aborted) break;
          p.results = res;
        }
        emit('points');
        if (!pm.signal.aborted) toast('測定点の解析が完了しました', 'ok');
      } catch (e) {
        if (!isAbort(e)) {
          console.error(e);
          toast(`測定点の解析に失敗しました: ${(e as Error).message}`, 'error');
        }
      } finally {
        pm.close();
      }
    };

    // 日影図
    let includeNb = false;
    // 北海道（真太陽時 9〜15 時）。規制値のプリセットが北海道なら北海道
    let hokkaido = shadowRegulationPreset(diagramRegId)?.region === 'hokkaido';
    const regPreset = () => shadowRegulationPreset(diagramRegId) ?? null;
    const glInfo = h('div', { class: 'hint' });
    const solarEl = h('div', { class: 'hint' });
    const solarNote = () => {
      const [a, b] = diagramHours(regPreset(), hokkaido);
      const w = keyDates(ui.year)[0];
      const la = trueSolarToLocal(ui.year, w.month, w.day, a, f.lon);
      const lb = trueSolarToLocal(ui.year, w.month, w.day, b, f.lon);
      return `冬至日 真太陽時 ${a}:00〜${b}:00（この場所では JST ${formatHM(la)}〜${formatHM(lb)}）`;
    };
    const renderDiagramInfo = () => {
      const avg = avgGroundAlongFootprint(center);
      glInfo.textContent = `平均地盤面 GL${fmtSigned(avg)} m（測定面 = 平均地盤面 + 1.5／4／6.5 m）`;
      solarEl.textContent = solarNote();
    };
    // 規制値のプリセット（別表第 4。北海道は真太陽時 9〜15 時に切り替える）と「北海道」のチェック
    const regSel = h(
      'select',
      { class: 'diagram-reg-select', title: '選んだ規制時間の等時間日影線を太く描きます（規制への適否は判定しません）' },
      h('option', { value: '' }, 'なし（参考の 2〜5 時間）'),
      ...SHADOW_REGULATION_PRESETS.map((pr) => h('option', { value: pr.id }, pr.title)),
    ) as HTMLSelectElement;
    regSel.value = diagramRegId;
    const hokkaidoCb = h('input', { type: 'checkbox', checked: hokkaido }) as HTMLInputElement;
    regSel.addEventListener('change', () => {
      diagramRegId = regSel.value;
      const pr = regPreset();
      if (pr) {
        hokkaido = pr.region === 'hokkaido';
        hokkaidoCb.checked = hokkaido;
      }
      renderDiagramInfo();
    });
    hokkaidoCb.addEventListener('change', () => {
      hokkaido = hokkaidoCb.checked;
      // 規制値を選んでいれば同じ号の別の地域へ（一般（二） ⇄ 北海道（二））
      if (diagramRegId) {
        diagramRegId = presetForRegion(diagramRegId, hokkaido);
        regSel.value = diagramRegId;
      }
      renderDiagramInfo();
    });
    const runDiagram = async (height: number, label: string) => {
      if (!study.model) {
        toast('日影図には建物の 3D データが必要です');
        return;
      }
      const pm = progressModal(`日影図（測定面 平均地盤面+${height}m）を作成しています`);
      let res: Awaited<ReturnType<typeof shadowDiagramStudy>> | null = null;
      const plane = Math.round((avgGroundAlongFootprint(center) + height) * 100) / 100;
      const preset = regPreset();
      const halfHour = diagramHalfHour;
      // 周辺建物の扱い（計算から除外・表示だけ隠した建物）を図の下に書く
      const footnote = disclosureLines({ neighborsInCalc: includeNb, disclosure: neighborDisclosure(buildingExclusionEN()) });
      try {
        res = await shadowDiagramStudy(scene, {
          lat: f.lat,
          lon: f.lon,
          year: ui.year,
          planeHeight: plane,
          planeLabel: String(height),
          includeNeighbors: includeNb,
          // 日影図は水平な測定面に落ちる影を見る図なので地形は遮蔽物に含めない（斜面で測定面が地中に入り全面日陰になるのを防ぐ）
          includeTerrain: false,
          center: center.clone(),
          sitePolygon: sitePolygonWorld(),
          onProgress: (r) => pm.set(r),
          signal: pm.signal,
          hours: diagramHours(preset, hokkaido),
          regulation: preset,
          timeLineIntervalMin: halfHour ? 30 : 60,
          footnote,
        });
        if (pm.signal.aborted) res = null;
      } catch (e) {
        if (!isAbort(e)) {
          console.error(e);
          toast(`日影図の作成に失敗しました: ${(e as Error).message}`, 'error');
        }
      } finally {
        pm.close();
      }
      if (!res) return;
      const out = res;
      study.results.diagramSvg = out.svg;
      study.results.diagramSummary = out.summary;
      study.results.diagramInfo = { plane: label, regulation: preset ? preset.title : null, halfHour, includeNeighbors: includeNb };
      const hasSite = !!sitePolygonWorld();
      study.results.diagramRef = hasSite ? 'site' : 'outline';
      const refLabel = hasSite ? '敷地境界から最大' : '建物の輪郭から最大';
      const roleLabel = (r?: 'limitNear' | 'limitFar') => (r === 'limitNear' ? '（5〜10m の規制）' : r === 'limitFar' ? '（10m 超の規制）' : '');
      const body = h(
        'div',
        null,
        h('div', { html: out.svg }),
        h('p', { class: 'hint' }, out.summary.length ? out.summary.map((s) => `${s.hour}時間日影${roleLabel(s.role)}: ${refLabel} 約${s.maxDist.toFixed(1)} m`).join('／') : ''),
        h('details', { class: 'diagram-cond' }, h('summary', { class: 'hint', style: 'cursor:pointer' }, '計算条件・脚注（図にも印字されます）'),
        h(
          'p',
          { class: 'hint' },
          `${label}／測定面 平均地盤面+${height} m（GL${fmtSigned(plane)} m）／${solarNote()}／${includeNb ? '周辺建物を含む' : '自建物のみ'}／規制値 ${preset ? preset.title : 'なし（参考の 2〜5 時間）'}／時刻日影線 ${halfHour ? '30 分ごと' : '毎正時'}`,
        ),
        h('div', { class: 'info-box' }, ...footnote.map((t) => h('div', null, t))),
        ),
        h('div', { class: 'warn' }, preset ? '検討用であり申請図ではありません。規制時間の線を描くだけで、規制への適否は判定していません。' : '検討用であり申請図ではありません。'),
      );
      modal(
        '日影図',
        body,
        [
          { label: 'SVG で保存', onClick: () => download(svgToDataUrl(out.svg), `${study.name}_日影図_GL+${height}m.svg`) },
          { label: 'PNG で保存', onClick: () => void svgToPng(out.svg, 2400).then((u) => download(u, `${study.name}_日影図_GL+${height}m.png`)) },
          { label: '閉じる', primary: true },
        ],
        true,
      );
    };
    const siteHint = sitePolygonWorld() ? null : h('p', { class: 'hint' }, '敷地の輪郭が未指定のため、5m/10m ラインは表示されません（建設地のステップで描けます）。');

    // 季節の比較を撮影
    const imgBox = h('div');
    const renderImages = () => {
      clear(imgBox);
      const imgs = study.results.images;
      if (!imgs.length) return;
      imgBox.append(
        h(
          'div',
          { class: 'img-grid' },
          ...imgs.map((im) =>
            h(
              'figure',
              null,
              h('img', { src: im.url, alt: im.label }),
              h('figcaption', { style: 'display:flex;justify-content:space-between;align-items:center;gap:4px' }, h('span', null, im.label), h('button', { class: 'btn sm', onclick: () => download(im.url, `${study.name}_${im.label.replace(/[:\s]/g, '')}.jpg`) }, '保存')),
            ),
          ),
        ),
        h(
          'button',
          {
            class: 'btn sm block',
            onclick: () => {
              imgs.forEach((im, i) => setTimeout(() => download(im.url, `${study.name}_${String(i + 1).padStart(2, '0')}_${im.label.replace(/[:\s]/g, '')}.jpg`), i * 250));
            },
          },
          'すべて保存',
        ),
      );
    };
    const captureSeasons = async () => {
      const pm = progressModal('季節ごとの日当たりを撮影しています', false);
      const prev = { month: ui.month, day: ui.day, hour: ui.hour };
      if (ui.playing) setPlaying(false);
      try {
        const kd = keyDates(ui.year);
        const w = kd.find((k) => k.id === 'winter') ?? kd[0];
        const s = kd.find((k) => k.id === 'spring') ?? kd[1];
        const u = kd.find((k) => k.id === 'summer') ?? kd[2];
        const shots = [
          { label: `${w.label} 9:00`, m: w.month, d: w.day, hour: 9 },
          { label: `${w.label} 12:00`, m: w.month, d: w.day, hour: 12 },
          { label: `${w.label} 15:00`, m: w.month, d: w.day, hour: 15 },
          { label: `${s.label} 12:00`, m: s.month, d: s.day, hour: 12 },
          { label: `${u.label} 9:00`, m: u.month, d: u.day, hour: 9 },
          { label: `${u.label} 12:00`, m: u.month, d: u.day, hour: 12 },
          { label: `${u.label} 15:00`, m: u.month, d: u.day, hour: 15 },
        ];
        const out: { label: string; url: string }[] = [];
        for (let i = 0; i < shots.length; i++) {
          const sh = shots[i];
          ui.month = sh.m;
          ui.day = sh.d;
          ui.hour = sh.hour;
          apply(true);
          pm.set(i / shots.length, sh.label);
          out.push({ label: sh.label, url: await scene.capture(1600, 900) });
        }
        study.results.images = out;
        renderImages();
        toast('季節の比較画像を撮影しました（レポートに入ります）', 'ok');
      } catch (e) {
        console.error(e);
        toast(`撮影に失敗しました: ${(e as Error).message}`, 'error');
      } finally {
        Object.assign(ui, prev);
        renderDateChips();
        apply(true);
        pm.close();
      }
    };

    // タイムラプス動画
    let tlSeason: 'winter' | 'summer' = 'winter';
    let tlRes: '1080' | '720' = '1080';
    const recordTimelapse = async () => {
      const kd = keyDates(ui.year);
      const d = kd.find((k) => k.id === tlSeason) ?? kd[0];
      const rs = sunriseSunset(ui.year, d.month, d.day, f.lat, f.lon);
      const from = rs.sunrise + 0.2;
      const to = rs.sunset - 0.2;
      const dur = 12;
      const view = scene.currentView();
      const program: CameraProgram = {
        duration: dur,
        captions: [],
        sample: (t) => {
          const k = Math.max(0, Math.min(1, t / dur));
          const hour = from + (to - from) * k;
          return { pos: view.pos, target: view.target, fov: view.fov, fade: 0, hour, caption: `${d.label} ${formatHM(hour)}（JST）` };
        },
      };
      const label = `日照タイムラプス（${d.label}）`;
      const [w, hh] = tlRes === '1080' ? [1920, 1080] : [1280, 720];
      if (ui.playing) setPlaying(false);
      // 選択の強調・隠した建物の半透明表示・想定の家の選択を動画に写さない
      if (hide.active()) hide.setActive(false);
      planned.stop();
      const pm = progressModal(`${label}を書き出しています（約${dur}秒の動画）`);
      let lastSlot = -1;
      let result: Awaited<ReturnType<typeof recordProgram>> | null = null;
      try {
        result = await recordProgram(scene, program, {
          width: w,
          height: hh,
          fps: 30,
          signal: pm.signal,
          title: `${study.name}　${label}`,
          onProgress: (r, p) => pm.set(r, `${Math.round(r * 100)}%`, p),
          beforeFrame: (_t, s) => {
            if (s.hour == null) return;
            const sp = sunPosition(localDate(ui.year, d.month, d.day, s.hour), f.lat, f.lon);
            const dir = sunDirectionWorld(sp.azimuth, sp.elevation, 0);
            // 空の環境光はシミュレーション時刻 15 分ごとに作り直す
            const slot = Math.floor(s.hour * 4);
            const env = slot !== lastSlot;
            lastSlot = slot;
            scene.setSunDirection(dir, env);
            sunPath.updateMarker(dir, center, R);
          },
        });
      } catch (e) {
        if (!isAbort(e)) {
          console.error(e);
          toast(`動画の書き出しに失敗しました: ${(e as Error).message}`, 'error');
        }
      } finally {
        pm.close();
        scene.applyView(view);
        apply(true);
      }
      if (!result) return;
      const out = result;
      dropTlUrl();
      const url = (tlUrl = URL.createObjectURL(out.blob));
      modal(
        label,
        h('video', { src: url, controls: true, autoplay: true, style: 'width:100%' }),
        [
          { label: `${out.ext.toUpperCase()} をダウンロード`, primary: true, onClick: () => download(url, `${study.name}_${label}.${out.ext}`) },
          { label: '閉じる' },
        ],
        true,
      );
    };

    const analysis = fold(
      '日当たりの解析',
      { open: true, meta: '地面・壁の日照時間' },
      heatBtn,
      heatLegend,
      h('div', { style: 'height:6px' }),
      facadeBtn,
      facadeLegend,
      h('p', { class: 'hint' }, '直射日光の合計時間（青=短い → 赤=長い）')
    );
    const pointsFold = fold(
      '測定点（窓の中心など）',
      { meta: '季節ごとの日照時間' },
      h('div', { class: 'btn-row' }, placeBtn, h('button', { class: 'btn sm primary', onclick: () => void runPoints() }, '☀ 測定点を解析（冬至・春分・夏至・秋分）')),
      ptBox,
    );
    const diagramFold = fold(
      '日影図（冬至日）',
      { meta: '規制値・測定面の高さ' },
      h('label', { class: 'field diagram-reg' }, h('span', { class: 'field-label' }, '規制値（太線で強調）'), regSel),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn sm', disabled: landOnly, onclick: () => void runDiagram(1.5, 'GL+1.5m') }, 'GL+1.5m（低層住居専用地域など）'),
        h('button', { class: 'btn sm', disabled: landOnly, onclick: () => void runDiagram(4, 'GL+4m') }, 'GL+4m（中高層住居・近隣商業など）'),
        h('button', { class: 'btn sm', disabled: landOnly, onclick: () => void runDiagram(6.5, 'GL+6.5m') }, 'GL+6.5m（条例による地域）'),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: includeNb,
          onchange: (e: Event) => (includeNb = (e.target as HTMLInputElement).checked),
        }),
        '周辺建物を含める（法規の日影図は自建物のみ）',
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          checked: diagramHalfHour,
          onchange: (e: Event) => (diagramHalfHour = (e.target as HTMLInputElement).checked),
        }),
        '時刻日影線を 30 分ごと',
      ),
      h('label', { class: 'check' }, hokkaidoCb, '北海道（真太陽時 9〜15時）'),
      glInfo,
      solarEl,
      siteHint,
      landOnly ? h('p', { class: 'hint' }, '日影図には建物の 3D データが必要です。') : null,
    );
    const captureFold = fold(
      '撮影・動画',
      { meta: '季節比較・タイムラプス' },
      h('button', { class: 'btn sm block', onclick: () => void captureSeasons() }, '📷 季節の日当たり比較を撮影（今の視点で）'),
      imgBox,
      h('div', { class: 'field-label', style: 'margin-top:10px' }, '🎬 タイムラプス動画（MP4）'),
      segmented<'winter' | 'summer'>(
        [
          { value: 'winter', label: '冬至' },
          { value: 'summer', label: '夏至' },
        ],
        tlSeason,
        (v) => (tlSeason = v),
      ),
      h('div', { style: 'height:6px' }),
      segmented<'1080' | '720'>(
        [
          { value: '1080', label: 'フルHD 1080p' },
          { value: '720', label: 'HD 720p（速い）' },
        ],
        tlRes,
        (v) => (tlRes = v),
      ),
      h('button', { class: 'btn sm block', style: 'margin-top:8px', onclick: () => void recordTimelapse() }, '🎬 タイムラプスを書き出す（約12秒・日の出〜日の入）'),
      h('p', { class: 'hint' }, '今の視点のまま書き出します（数分かかります）。'),
    );
    side.append(analysis, pointsFold, diagramFold, captureFold);

    // ---- サイド 5: レポート・保存 ----
    side.appendChild(
      section(
        'レポート・保存',
        h(
          'div',
          { class: 'btn-row' },
          h('button', { class: 'btn primary', onclick: () => openReport() }, '🖨 レポート（印刷・PDF）'),
          h('button', { class: 'btn', onclick: () => downloadReport() }, '保存（HTML）'),
          h(
            'button',
            {
              class: 'btn',
              onclick: () => {
                try {
                  downloadProject();
                } catch (e) {
                  toast(`プロジェクトを保存できませんでした: ${(e as Error).message}`, 'error');
                }
              },
            },
            '💾 プロジェクトを保存',
          ),
        ),
        h('p', { class: 'hint' }, '作成済みの解析がレポートに入ります。検討用であり申請図ではありません。'),
      ),
    );

    // ---- キー操作（F: お客様モード、Esc: 終了） ----
    const typing = (e: KeyboardEvent) => /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? '');
    const onKey = (e: KeyboardEvent) => {
      // Esc はお客様モード・測定点・隠すモードが先（1 回で 1 つずつ抜ける）
      const other = e.key === 'Escape' && (isPresenting() || placing || hide.active());
      // 想定の家: Ctrl+Z / Ctrl+Shift+Z で取り消し・やり直し、R で 90° 回転・Delete で削除・矢印キーで移動・Ctrl+D で複製・Esc でやめる
      if (!other && !isPresenting() && planned.onKey(e)) {
        e.preventDefault();
        return;
      }
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setPresenting(!isPresenting());
      } else if (e.key === 'Escape') {
        if (isPresenting()) setPresenting(false);
        else if (placing) setPlacing(false);
        else if (hide.active()) hide.setActive(false);
        closePop();
      }
    };
    window.addEventListener('keydown', onKey);
    disposers.push(
      () => window.removeEventListener('keydown', onKey),
      () => {
        if (isPresenting()) setPresenting(false);
      },
    );

    // ---- 状態の変化に追従 ----
    onResultsDropped = () => {
      renderPoints();
      renderImages();
      syncHeatUI();
      syncFacadeUI();
    };
    disposers.push(() => {
      onResultsDropped = null;
    });
    disposers.push(
      on('neighbors', () => {
        // 古い解析結果はモジュールの 'neighbors' の処理（dropOverlays）で捨てている
        rebuildEnv();
        renderNeighborList();
        renderSite();
        renderChipsLine();
        renderDiagramInfo();
      }),
      on('placement', () => {
        // 建物の配置が変わった（別のステップからの通知・ピンの移動）: 視点の基準・太陽の通り道・影の範囲・周辺建物の除外を取り直す
        ensurePlaced(scene);
        center = buildingCenter();
        R = Math.max(22, buildingExtent() * 1.6);
        bh = currentPlaced()?.dimensions().h ?? 0;
        rebuildEnv();
        setEarthSite(scene, earthSitePoly());
        buildPath();
        scene.fitShadow(center, Math.max(45, buildingExtent() * 1.5));
        renderSite();
        renderChipsLine();
        renderNeighborList();
        renderDiagramInfo();
        apply(true);
      }),
      on('points', () => {
        rebuildMarkers();
        renderPoints();
      }),
      on('env', () => {
        if (study.env.loading) return;
        hzCache.clear();
        dropOverlays();
        rebuildEnv();
        renderSite();
        renderChipsLine();
        renderAttribution();
        renderEnvWarn();
        renderNeighborList();
        renderDiagramInfo();
        apply(true);
      }),
    );

    // ---- 初期描画 ----
    renderDateChips();
    renderChipsLine();
    renderAttribution();
    renderEnvWarn();
    renderSite();
    renderNeighborList();
    rebuildMarkers();
    renderPoints();
    renderDiagramInfo();
    renderImages();
    syncHeatUI();
    syncFacadeUI();
    setNote(null);
    apply(true);
  },
};
