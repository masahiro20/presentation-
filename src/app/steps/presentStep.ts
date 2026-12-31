import { FEATURES } from '../features';
import { floorName, floorShort } from '../../core/basement';
import { confirmBeforeExport } from '../exportCheck';
import * as THREE from 'three';
import { stylesFor, FINISH_CATEGORIES, selectedProduct } from '../../coordinate/catalog';
import { h, clear, toast, progressModal, section, download, setPrintPage } from '../dom';
import { zoomPane } from '../zoomPane';
import { woodCheck } from '../../parser/woodCheck';
import { parseWishes, checkWishes, type WishResult } from '../../core/wishes';
import { planSummary, diffPlans } from '../../core/planDiff';
import { dailyRoutes, overlayRoutes, routeColor } from '../../core/circulation';
import { readDesignIntents } from '../../core/designIntent';
import { designerNotes } from '../../core/planNotes';
import { overlaySightlines, sightColor } from '../../core/sightlines';
import { state, type GalleryItem } from '../state';
import { openMeetingMemo } from '../docs';
import type { Step, StepCtx } from '../app';
import type { Floor } from '../../core/types';
import { floorAreaSummary } from '../../core/floorArea';
import { displayBuildArea } from '../../estimate/areas';
import { exteriorById, interiorById } from '../../styles/presets';
import { currentShots } from './designStep';
import { captureDraft, hasFinished } from '../draftCapture';
import { renderElevation, type ElevationDir } from '../../drawings/elevation';
import { buildSheets } from './elevationStep';
import { estimateSummary, showsEstimate, showsVideo } from '../estimateDoor';
import { floorPlanSvg } from '../../drawings/plan';
import { analyzeRooms } from '../../sun/analysis';
import { externalController, externalSampleY, setExternalMounted } from '../externalBuilding';
import { sunHighlights, sunTimelineSvg, type SeasonResult } from '../../sun/report';
import { siteLatLon, documentAddress, siteAddressFromInput } from '../../sun/geo';
import { terrainSectionSvg } from '../../core/terrainSection';
import { terrainSummary } from '../../core/siteTerrain';
import { terrainCtx } from '../siteTerrainPanel';
import { keyDates, sunPosition, sunDirectionWorld, localDate } from '../../sun/solar';
import { activeSunContext } from './sunStep';
import { NO_NEIGHBORS_DISCLOSURE, collectDisclosure, disclosureLines, excludedTableRows, plannedLine, type SunDisclosure } from '../sunDisclosure';
import { SUMMARY_PAGES, applyOverviewMemo, buildOverviewRows, selectedPageIds } from '../../core/deckOverview';
import { doorFinishNote } from '../../core/doorFinish';

/** 日当たりを設計の 3D データ（3DS）で解析しているときに資料に添える注記 */
export const SUN_EXTERNAL_CAPTION = '日当たりは設計 3D データ（3DS）で解析';

/** 光と日当たりの注記（3DS で置き換えているときだけ）。資料の数字・写真がどの建物のものかを示す */
export function sunCaption(external: { replaces: boolean } | null | undefined): string | null {
  return external?.replaces ? SUN_EXTERNAL_CAPTION : null;
}

/**
 * 資料の日照のページに書く周辺建物の扱い: 結果を作った時点の写し（state.sun.disclosure）、無ければ今の扱い
 * （日照ステップを開いていなければ周辺建物なし）
 */
export function deckDisclosure(saved: SunDisclosure | undefined, now: SunDisclosure | null | undefined): SunDisclosure {
  return saved ?? now ?? NO_NEIGHBORS_DISCLOSURE;
}

/** 資料の表のページあたりの行数 */
export const EXCLUDED_ROWS_PER_SLIDE = 12;

/** 足りない素材をすべて自動で作る（一気通貫） */
export async function autoGenerate(ctx: StepCtx) {
  const app = ctx.app;
  app.ensureScene(true);
  const v = app.viewer;
  const pm = progressModal('プレゼン資料の素材を自動作成しています');
  const prevView = v.currentView();
  const prevDesign = { ...state.design };
  try {
    // パース: 外部で仕上げた写真がまだ無いカットだけ、3D の下絵を入れる（仕上げた写真を取り込むと入れ替わる）
    // パース背景の想像の家並みは資料には写さない（白い箱が主役を食うので、遠景の木立だけにする）
    v.setTownVisible(false);
    const all = currentShots(ctx);
    // 内観は暮らしの中心（LDK）→ 迎える場所（玄関・ホール・階段）→ 水まわり → 個室の順に。何もない個室の角は資料に向かない
    const roomRank = (t: string) => (/LDK|ＬＤＫ|リビング|ダイニング|キッチン/.test(t) ? 0 : /玄関|ホール|階段|吹抜/.test(t) ? 1 : /洗面|浴室|脱衣/.test(t) ? 2 : 3);
    const interiors = all.filter((s) => s.kind === 'interior').sort((a, b) => roomRank(a.title) - roomRank(b.title));
    // 外観の 2 枚目: 庭側。庭が写らない家では庭側のカットが無いので、別の向きの外観
    const second = ['ext-garden', 'ext-side', 'ext-front2'].find((id) => all.some((s) => s.id === id)) ?? '';
    const pick = [
      ...all.filter((s) => ['ext-front', second, 'ext-evening', 'aerial'].includes(s.id)),
      ...interiors.filter((s) => !s.portrait).filter((s, i) => i < 2 || roomRank(s.title) < 3).slice(0, 4),
      // 縦位置の洗面・トイレ（2 枚まで。資料では 1 ページに並べる）
      ...interiors.filter((s) => s.portrait).slice(0, 2),
      // 3D 間取り図（階ごと）: 間取りのページの次に載せる
      ...all.filter((s) => s.plan),
    ].filter((s) => !hasFinished(s.id) && !state.gallery.some((g) => g.shotId === s.id));
    for (let i = 0; i < pick.length; i++) {
      if (pm.signal.aborted) return;
      pm.set((i / pick.length) * 0.7, `下絵: ${pick[i].title}`);
      try {
        await captureDraft(ctx, pick[i]);
      } catch (e) {
        console.warn('下絵を描けませんでした', pick[i].title, e);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    if (prevDesign.timeOfDay !== state.design.timeOfDay) {
      state.design = prevDesign;
      v.setDesign(state.design);
    }
    // 最後に撮った下絵が 3D 間取り図だと、輪切り（屋根と上の階を外した表示）のままになる。
    // このあとの日当たり比較の写真（資料に入る）が輪切りの姿で写らないように、通常の表示に戻す
    v.setCut(null);
    // 図面
    pm.set(0.72, '立面図・平面図を作成中');
    await new Promise((r) => setTimeout(r, 20));
    if (!state.elevations.length) {
      state.elevations = (['south', 'east', 'north', 'west'] as ElevationDir[]).map((d) => {
        const r = renderElevation(v, d, { color: true });
        return { dir: d, title: r.title, svg: r.svg };
      });
    }
    // A3 の図面シート（平面図・立面図＋外部仕上表・建具表）。資料の「図面」のページに載せる
    if (!state.sheets.length) {
      try {
        buildSheets(ctx.app);
      } catch (e) {
        console.error(e);
      }
    }
    state.plans = state.model!.floors.map((f) => ({ level: f.level, svg: floorPlanSvg(state.model!, f) }));
    // 日照
    // 設計の 3DS があるときは、解析と撮影の間だけ日照ステップと同じ表示にする（3DS を見せ、置き換えなら PDF の建物・屋根・家具を隠す）。
    // 解析（buildOccluder）は 3DS で影を計算するので、写真も同じ建物でないと数字と写真が別の建物になる
    const extCtrl = externalController();
    if (extCtrl) {
      setExternalMounted(v, true);
      // PDF の建物が作り直されていたら、ラッパー位置・影の範囲・隠す設定を今の状態に合わせる
      if (extCtrl.dirty) extCtrl.sync(v);
    }
    try {
      if (!state.sun.seasons.length) {
        const { lat, lon } = siteLatLon(state.site);
        const seasons: SeasonResult[] = [];
        const dates = keyDates(new Date().getFullYear()).filter((d) => d.id !== 'autumn');
        // 設計の 3DS で置き換えているときは、3DS 自身の床の上から測る（日照ステップと同じ）
        const sy = externalSampleY(v);
        try {
          for (let i = 0; i < dates.length; i++) {
            if (pm.signal.aborted) return;
            const d = dates[i];
            const rooms = await analyzeRooms(v, { year: d.year, month: d.month, day: d.day, lat, lon, northAngleDeg: state.model!.northAngleDeg }, { onProgress: (r) => pm.set(0.75 + ((i + r) / dates.length) * 0.12, `日当たりを解析中（${d.label}）`), sampleY: sy?.fn });
            seasons.push({ id: d.id as SeasonResult['id'], label: d.label, dateLabel: `${d.month}月${d.day}日`, rooms });
          }
        } finally {
          sy?.dispose();
        }
        const order = ['winter', 'spring', 'summer'];
        seasons.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        state.sun.seasons = seasons;
        state.sun.highlights = sunHighlights(seasons);
        // 解析した時点の周辺建物の扱い（計算から除外・表示だけ隠した建物）を資料の注記に使う
        state.sun.disclosure = collectDisclosure(activeSunContext());
      }
      if (!state.sun.images.length) {
        const { lat, lon } = siteLatLon(state.site);
        const y = new Date().getFullYear();
        const ldkShot = currentShots(ctx).find((s) => s.kind === 'interior');
        const b = v.state!.meta.bbox;
        const c = b.getCenter(new THREE.Vector3());
        const R = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
        const aerial = { pos: c.clone().set(c.x + R * 1.5, R * 1.6, c.z + R * 2), target: c.clone().setY(1), fov: 45 };
        const list = [
          { label: '冬至 10:00（外観）', m: 12, d: 22, hh: 10, view: aerial },
          { label: '冬至 14:00（外観）', m: 12, d: 22, hh: 14, view: aerial },
          ...(ldkShot ? [{ label: '冬至 12:00（室内）', m: 12, d: 22, hh: 12, view: ldkShot.view }, { label: '夏至 12:00（室内）', m: 6, d: 21, hh: 12, view: ldkShot.view }] : []),
        ];
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          pm.set(0.87 + (i / list.length) * 0.12, `日当たり比較を撮影中（${s.label}）`);
          const sp = sunPosition(localDate(y, s.m, s.d, s.hh), lat, lon);
          v.setSunDirection(sunDirectionWorld(sp.azimuth, sp.elevation, state.model!.northAngleDeg));
          v.applyView(s.view);
          state.sun.images.push({ label: s.label, url: await v.capture(1600, 900) });
        }
      }
    } finally {
      // 他のステップでは PDF の建物のまま（3DS の表示は日照ステップの間だけ）
      if (extCtrl) setExternalMounted(v, false);
    }
    toast('プレゼン資料の素材がそろいました', 'ok');
  } finally {
    v.applyView(prevView);
    pm.close();
  }
}

/** 収納の量: 収納・WIC・パントリー・土間収納の合計帖数と、衣装ケース（74×40×23cm・3 段積み）に換算した目安 */
function storageLine(f: Floor): HTMLElement | null {
  const st = f.rooms.filter((r) => r.type === 'closet' || r.type === 'storage' || /収納|WIC|ＷＩＣ|クローク|パントリー|物入/i.test(r.name));
  if (!st.length) return null;
  const area = st.reduce((s0, r) => s0 + r.area, 0);
  const cases = Math.max(1, Math.floor((area / (0.74 * 0.4)) * 0.6)) * 3;
  return h('p', { class: 'storage-line' }, `収納 ${st.length} か所・合計 ${(area / 1.62).toFixed(1)} 帖（衣装ケース 約 ${cases} 個分）`);
}

function slide(cls: string, ...children: (Node | null | false | undefined)[]) {
  return h('div', { class: `slide ${cls}` }, ...(children.filter(Boolean) as Node[]));
}

/** 3D 間取り図の素材（その階の、仕上げた写真 ＞ 下絵） */
function pickPlan3d(level: number): GalleryItem | undefined {
  const list = state.gallery.filter((g) => g.shotId?.replace(/-ai$/, '') === `plan3d-${level}`);
  return list.find((g) => g.shotId?.endsWith('-ai')) ?? list.find((g) => g.quality === 'photoreal') ?? list[0];
}

function pick(kind: GalleryItem['kind']) {
  const list = state.gallery.filter((g) => g.kind === kind);
  // 同じ構図は 1 枚に: 写真仕上げ（AI・外部ツールで仕上げて取り込んだもの）＞ 写真品質 ＞ 下書き
  const baseId = (g: GalleryItem) => g.shotId?.replace(/-ai$/, '');
  const rank = (g: GalleryItem) => (g.shotId?.endsWith('-ai') ? 2 : g.quality === 'photoreal' ? 1 : 0);
  const best = new Map<string, GalleryItem>();
  const loose: GalleryItem[] = [];
  for (const g of list) {
    const id = baseId(g);
    if (!id) {
      loose.push(g);
      continue;
    }
    const cur = best.get(id);
    if (!cur || rank(g) > rank(cur)) best.set(id, g);
  }
  const chosen = [...best.values(), ...loose];
  // 写真品質（仕上げ含む）を先に、下書きは後ろ
  return [...chosen.filter((g) => g.quality === 'photoreal'), ...chosen.filter((g) => g.quality !== 'photoreal')];
}

const photo = (g: GalleryItem | undefined) => (g ? h('img', { class: 'photo', src: g.url, alt: g.title }) : null);

/** 見出し（ホームランディックの提案書の書式: 小さな英字の見出し・和文・短い線。番号は付けない） */
function head(_no: number, en: string, ja: string) {
  return h('div', { class: 'hl-head' }, h('div', { class: 'en' }, en.toUpperCase()), h('h2', null, ja), h('div', { class: 'hl-rule' }));
}

/**
 * 建築概要の値が長いとき（長い住所など）に、勝手に折り返さず 1 行に収める。
 * 欄の幅は約 24.5（many のときは 23.5）cqw。全角 1 字 = 文字の大きさ × 1.06（字間込み）、半角は 0.55 字ぶん。
 *  1. まず括弧の内側の空き（全角の空白）を詰める（文字の大きさはそのまま）
 *  2. それでも入らなければ、文字を 8 割まで小さく・字間を詰める
 *  3. それでも入らない長さだけ 2 行にする（2 行目は括弧の内側にそろえる）
 */
export function ovFit(v: string, many = false): { style: string; text: string } | null {
  const width = (t: string) => [...t].reduce((a, c) => a + (c.charCodeAt(0) < 0x2000 ? 0.55 : 1), 0);
  const base = many ? 1.1 : 1.25;
  const room = many ? 23.5 : 24.5;
  if (width(`［　${v}　］`) * base * 1.06 <= room) return null;
  const text = `［ ${v} ］`;
  const len = width(text);
  const keep = 'overflow:visible;text-overflow:clip;align-self:center';
  if (len * base * 1.06 <= room) return { text, style: `white-space:nowrap;${keep}` };
  const min = base * 0.8;
  const size = Math.min(base, room / (len * 1.02));
  if (size >= min) return { text, style: `font-size:${size.toFixed(3)}cqw;letter-spacing:0.02em;white-space:nowrap;${keep}` };
  return { text, style: `font-size:${min.toFixed(3)}cqw;letter-spacing:0.02em;line-height:1.5;white-space:normal;padding-left:1.4em;text-indent:-1.4em;${keep}` };
}

function ovDd(v: string, many: boolean): HTMLElement {
  const f = ovFit(v, many);
  return h('dd', f ? { style: f.style } : null, f ? f.text : `［　${v}　］`);
}

/**
 * 建築概要の自動の行（読み取った間取りから: 敷地所在地・建築面積・延床面積（階ごと）・構造・規模・主要用途）。
 * 右のメモの上書きはこの上に当てる。敷地所在地は住所を入れる欄なので、座標で決めた地点や（仮）は「—」にする
 */
export function overviewAutoRows(): [string, string][] {
  const model = state.model;
  if (!model) return [];
  // 面積は図面の面積表の値（読めていれば）。延床 = 各階の合計（core/floorArea.ts）。
  // 建築面積は、面積表の値か、各階の外形を真上から重ねた面積（図面の面積表・見積の拾いと同じ数え方。estimate/areas.ts の displayBuildArea）。
  // 面積表が無いときは形から数える（中庭の真上の、空に開いた区画は入れない。見積・清書の平面図と同じ）
  const build = displayBuildArea(model);
  const fa = floorAreaSummary(model);
  return buildOverviewRows({
    address: documentAddress(state.site.address),
    buildArea: build.area,
    buildAreaFromTable: build.fromTable,
    floorAreas: fa.floors.map((r) => r.area),
    floorLevels: fa.floors.map((r) => r.level),
    total: fa.total,
    totalTsubo: fa.totalTsubo,
    totalFromTable: fa.source === 'table' || !!fa.totalFromTable,
    garageIncluded: fa.garageIncluded,
  });
}

/** 外観・内観のテイストと間取りから、提案の言葉を組み立てる */
function conceptCopy(extName: string, intName: string, hasCourt: boolean, hasVoid: boolean, floors: number) {
  const lead = hasVoid ? '光が降りそそぐ吹抜けと、\n余白を楽しむ住まい。' : hasCourt ? '中庭の光と緑を、\n暮らしの中心に。' : floors >= 2 ? '端正なかたちに、\nやわらかな光を纏う家。' : '水平にひろがる、\n穏やかでのびやかな平屋。';
  const body = `外観は「${extName}」。素材の表情と深い陰影で、街並みに静かな品格を添えます。室内は「${intName}」を基調に、線を減らした納まりで、ホテルのように落ち着いた空間に仕上げました。`;
  return { lead, body };
}

/** 資料の日照のページの注記（周辺建物の扱い: 影に入れた棟数・出典（PLATEAU・国土地理院）・除外・表示だけ隠した建物・想定の家） */
function sunNote(d: SunDisclosure, target: 'deck' | 'diagram') {
  return h('div', { class: 'sun-note', 'data-target': target }, ...disclosureLines(d, target).map((t) => h('div', null, t)));
}

/**
 * プレゼン資料のページ（出すページの選択を当て、ページ番号を付けたもの）。
 * opts.disclosure: 今の周辺建物の扱い（state.sun.disclosure が無いときに使う）
 */
export function buildDeck(opts: { disclosure?: SunDisclosure | null } = {}): HTMLElement[] {
  return finishDeck(buildDeckAll(opts));
}

/** 出すページの選択（state.deck）を当てて、ページ番号と事務所名を付ける */
export function finishDeck(all: HTMLElement[]): HTMLElement[] {
  const ids = all.map((s) => s.dataset.page ?? '');
  const keep = selectedPageIds(state.deck, ids);
  const slides = keep ? all.filter((s) => keep.has(s.dataset.page ?? '')) : all;
  const brand = state.company || '';
  slides.forEach((s) => {
    s.querySelectorAll(':scope > .pageno, :scope > .brandline').forEach((x) => x.remove());
  });
  slides.forEach((s, i) => {
    const dark = s.classList.contains('cover') || s.classList.contains('full');
    if (!s.classList.contains('cover') && !s.classList.contains('hl-cover')) s.appendChild(h('div', { class: `pageno ${dark ? 'light' : ''}` }, `${String(i + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`));
    if (!s.classList.contains('cover') && !s.classList.contains('hl-cover') && brand && !s.classList.contains('full')) s.appendChild(h('div', { class: 'brandline' }, brand));
  });
  return slides;
}

/** 出すページの選び方の表示名 */
export function deckModeLabel(): string {
  const m = state.deck?.pages ?? 'all';
  return m === 'summary' ? '概要版（表紙・理念・アプローチ・建築概要・締め）' : m === 'custom' ? '選んだページ' : 'すべてのページ';
}

/**
 * プレゼン資料のすべてのページ（選択・番号付けの前）。各ページに data-page（id）と data-title（一覧用の名前）を付ける
 */
export function buildDeckAll(opts: { disclosure?: SunDisclosure | null } = {}): HTMLElement[] {
  const model = state.model!;
  const { ext, int } = stylesFor(state.design);
  const extAll = pick('exterior');
  const exts = extAll.filter((g) => !/夕景|夜景/.test(g.title)).concat(extAll.filter((g) => /夕景|夜景/.test(g.title)));
  // 縦位置の内観（洗面・トイレ）は、全面のページ・見出しのページの画には使わず、縦のまま 2 枚並べる 1 ページに
  const intsAll = pick('interior');
  const ints = intsAll.filter((g) => !g.portrait);
  const tallInts = intsAll.filter((g) => g.portrait);
  const aerial = pick('aerial')[0];
  // 輪切りの模型・断面パースは資料に載せない（作りかけに見える。間取りは平面図のページで伝える）
  const hero = exts[0] ?? aerial ?? ints[0];
  const slides: HTMLElement[] = [];
  const add = (id: string, title: string, el: HTMLElement) => {
    el.dataset.page = id;
    el.dataset.title = title;
    slides.push(el);
  };
  const today = new Date();
  const dateStr = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
  const rooms = model.floors.flatMap((f) => f.rooms);
  const tatami = (r: { labeledTatami?: number; area: number }) => (r.labeledTatami ?? r.area / 1.62).toFixed(1);
  const hasVoid = rooms.some((r) => r.type === 'void');
  const hasCourt = rooms.some((r) => /中庭/.test(r.name));
  const copy = conceptCopy(ext.name, int.name, hasCourt, hasVoid, model.floors.length);
  const lines = (t: string) => t.split('\n').flatMap((x, i) => (i ? [h('br'), x] : [x]));

  // 章立て（素材のあるものだけ）
  const chapters: { en: string; ja: string }[] = [{ en: 'Concept', ja: 'コンセプト' }];
  if (exts.length || aerial) chapters.push({ en: 'Exterior', ja: '外観' });
  if (ints.length) chapters.push({ en: 'Interior', ja: '内観' });
  if (state.plans.length) chapters.push({ en: 'Floor Plan', ja: '間取り' });
  if (state.wishes?.trim()) chapters.push({ en: 'Wishes', ja: 'ご要望との照合' });
  if (state.elevations.length) chapters.push({ en: 'Drawings', ja: '図面' });
  const funding = state.deckFunding && showsEstimate();
  if (funding) chapters.push({ en: 'Budget', ja: '資金計画' });
  // 傾斜地の断面（道路 → 奥。擁壁・地盤・建物・冬至の日差し）
  const tctx = model.siteLevels?.terrain?.points.length ? terrainCtx(model) : null;
  const terrainSec = tctx ? terrainSectionSvg(model, tctx.ext, tctx.roadSide, { lat: siteLatLon(state.site).lat, roadWidthMm: model.site?.roads.find((r) => r.side === tctx.roadSide)?.widthMm, width: 560, height: 420 }) : null;
  if (state.sun.seasons.length || state.sun.images.length || terrainSec) chapters.push({ en: 'Sunlight', ja: '光と日当たり' });
  const no = (en: string) => chapters.findIndex((c) => c.en === en) + 1;

  const office = state.company || 'ホームランディック一級建築士事務所';
  const kind = state.gallery.length ? 'PRESENTATION' : 'FIRST PLAN';
  // 表紙（白地・中央に小さく。社内の提案書と同じ書式）
  add(
    'cover',
    '表紙',
    slide(
      'hl hl-cover',
      h(
        'div',
        { class: 'c' },
        h('div', { class: 'office' }, office),
        h('div', { class: 'title' }, `[ ${state.customer.replace(/様$/, '')}様邸　${kind} ]`),
        state.logo ? h('img', { class: 'logo', src: state.logo, alt: '' }) : h('div', { class: 'mark' }, h('div', null, 'HOME LANDICK'), h('div', null, 'Architectural design office')),
        h('div', { class: 'date' }, dateStr),
      ),
    ),
  );
  // 理念・アプローチ
  add(
    'philosophy',
    '理念',
    slide('hl hl-text', head(0, 'Philosophy', '理念'), h('div', { class: 'body' }, h('p', null, '私たちは『ご家族の暮らしをデザインする』を信条に、'), h('p', null, '本当に住みたい家　性能とデザインを両立した住まいを提供します。'))),
  );
  add(
    'approach',
    '私たちのアプローチ',
    slide(
      'hl hl-text',
      head(0, 'Our Approach', '私たちのアプローチ'),
      h('div', { class: 'body' }, h('p', null, '1.　性能の高い住まい（断熱・気密・耐震）'), h('p', null, '2.　意匠デザインで「器」ではなく「体験」を設計'), h('p', null, 'ご家族と共に、唯一無二の空間を共創します。')),
    ),
  );
  // 建築概要（読み取った間取りから。右のメモで項目ごとに上書き・追加できる）
  const ov = applyOverviewMemo(overviewAutoRows(), state.deck?.overview, state.deck?.overviewExtra);
  add(
    'overview',
    '建築概要',
    slide(
      'hl hl-overview',
      h('div', null, head(0, 'Project Overview', '建築概要'), h('dl', { class: `ov ${ov.length > 9 ? 'many' : ov.length <= 6 ? 'few' : ''}` }, ...ov.flatMap(([k, v]) => [h('dt', null, k), ovDd(v, ov.length > 9)]))),
      h('div', { class: 'ph' }, photo(exts[0] ?? hero)),
    ),
  );
  // 仕上げ・設備（コーディネート: メーカー・品番）
  add(
    'finish',
    '仕上げ・設備',
    slide(
      'hl hl-finish',
      h(
        'div',
        null,
        head(0, 'Finish & Equipment', '仕上げ・設備'),
        h(
          'div',
          { class: 'finish-grid' },
          ...FINISH_CATEGORIES.map((cat) => {
            const p = selectedProduct(cat, state.design);
            const memo = state.design.finishNotes?.[cat.id];
            // コーディネートの段取り: 決定済みは「決定」、候補を絞った部位は「ご検討中（候補 n 案）」
            const it = state.coord.items[cat.id];
            const st = it?.status === 'decided' ? '決定' : (it?.candidates?.length ?? 0) >= 2 ? `ご検討中（候補 ${it!.candidates!.length} 案）` : '';
            return h('div', { class: 'finish-row' }, h('div', { class: 'sw' }, ...p.swatch.map((c) => h('span', { style: `background:${c}` }))), h('div', { class: 'k' }, cat.label), h('div', { class: 'v' }, h('div', { class: 'nm' }, `${p.maker}　${p.name}`), h('div', { class: 'cd' }, [memo ?? p.code.replace(/\s*※品番は品番メモに/, ''), p.color, cat.id === 'door' ? doorFinishNote(state.model?.floors) : ''].filter(Boolean).join('　'), st ? h('span', { class: `st ${it?.status === 'decided' ? 'ok' : ''}` }, st) : null)));
          }),
        ),
      ),
    ),
  );
  void copy;
  void lines;
  void chapters;
  // パース: 1 枚ずつ全面に、画だけで見せる（「道路側」「下絵」などの社内向けの文字は載せない）
  const full = (g: GalleryItem) => slide('hl full', photo(g));
  [...exts, ...(aerial ? [aerial] : [])].forEach((g, i) => add(`photo-ext-${i}`, `外観パース: ${g.title}`, full(g)));
  ints.forEach((g, i) => add(`photo-int-${i}`, `内観パース: ${g.title}`, full(g)));
  // 縦位置の内観: 1 ページに 2 枚まで、縦のまま並べる（御社の建った家の写真も、洗面・トイレは縦位置）
  for (let i = 0; i < tallInts.length; i += 2) {
    const pair = tallInts.slice(i, i + 2);
    add(`photo-int-tall-${i / 2}`, `内観パース: ${pair.map((g) => g.title.replace(/内観パース|[（）]/g, '')).join('・')}`, slide('hl tall', h('div', { class: 'tall-pair' }, ...pair.map((g) => h('img', { src: g.url, alt: g.title })))));
  }
  // 間取り: 1 階ずつ 1 枚に、図面を大きく。左に階の部屋と広さ
  if (state.plans.length) {
    const n = no('Floor Plan');
    // 階の広さ: 図面の面積表の値（読めていれば）。形から数えた値のときだけ「約」を付ける
    const areaSum = floorAreaSummary(model);
    model.floors.forEach((f, fi) => {
      const list = f.rooms.filter((r) => r.area > 2 && !['void', 'stairs'].includes(r.type)).sort((a, b) => b.area - a.area);
      const fr = areaSum.floors.find((r) => r.level === f.level);
      const areaText = fr ? (fr.source === 'count' ? `約 ${fr.area.toFixed(1)}㎡` : `${fr.area.toFixed(2)}㎡`) : '';
      add(
        `plan-${f.level}`,
        `${floorName(f.level)} 間取り`,
        slide(
          'drawing plan-one',
          h(
            'div',
            { style: 'min-height:0;overflow:hidden' },
            head(n, 'Floor Plan', `${floorName(f.level)} 間取り`),
            fi === 0 ? h('p', null, `家族の動線と、光の入り方を丁寧に読み解いた ${model.floors.length > 1 ? `${model.floors.length}層` : 'ワンフロア'}の構成です。`) : null,
            h('div', { class: 'floor-area serif' }, `${floorShort(f.level)}　${areaText}`),
            h('table', { class: 'schedule' }, h('tbody', null, ...list.slice(0, 12).map((r) => h('tr', null, h('td', null, r.name.normalize('NFKC')), h('td', { class: 'a' }, `${tatami(r)}帖`))))),
            storageLine(f),
            designerNotes(f).length ? h('div', { class: 'plan-notes' }, h('div', { class: 'label' }, '設計士のメモ'), ...designerNotes(f).slice(0, 6).map((n) => h('p', null, n.text))) : null,
          ),
          h('div', { class: 'sheet one' }, h('div', { class: 'svgbox', html: floorPlanSvg(model, f, { showLandscape: false, showRoad: false }) })),
        ),
      );
      // 3D 間取り図（周りを消して真上に近い角度から見た立体の間取り）。下絵・仕上げのどちらかがあれば、平面図の次に 1 枚
      const p3 = pickPlan3d(f.level);
      if (p3) add(`plan3d-${f.level}`, `${floorName(f.level)} 3D間取り図`, slide('hl full', photo(p3)));
    });
  }
  // 暮らしの動線: 朝・帰宅・洗濯・買い物の経路を平面図の矢印と歩数で（要望の「近さ」と結び付ける）
  {
    const routes = dailyRoutes(model);
    if (routes.length) {
      chapters.push({ en: 'Daily Flow', ja: '暮らしの動線' });
      // 矢印がいちばん多く乗る階の図を使う（たいてい 1 階）
      const counts = new Map<number, number>();
      for (const r of routes) for (const l of r.legs) counts.set(l.level, (counts.get(l.level) ?? 0) + l.points.length);
      const level = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const f = model.floors.find((x) => x.level === level) ?? model.floors[0];
      const svg = overlayRoutes(floorPlanSvg(model, f, { showLandscape: false, showRoad: false, showFurniture: true }), f.level, routes);
      const adj = state.wishes?.trim() ? checkWishes(model, parseWishes(state.wishes).filter((w) => w.kind === 'adjacent' || w.kind === 'corridor'), {}) : [];
      add(
        'routes',
        '暮らしの動線',
        slide(
          'drawing plan-one routes-slide',
          h(
            'div',
            { style: 'min-height:0;overflow:hidden' },
            head(no('Daily Flow'), 'Daily Flow', '暮らしの動線'),
            h('p', null, `毎日の動きを${floorName(f.level)}の図面の上に描きました。歩数は 1 歩 65cm で数えています。`),
            h(
              'ul',
              { class: 'route-list' },
              ...routes.map((r) =>
                h(
                  'li',
                  null,
                  h('span', { class: 'dot', style: `background:${routeColor(r.id)}` }),
                  h('div', null, h('b', null, r.title), h('span', { class: 'num' }, `約 ${r.meters} m・${r.steps} 歩${r.legs.some((l) => l.level !== f.level) ? `（${[...new Set(r.legs.filter((l) => l.level !== f.level).map((l) => l.level))].map(floorName).join('・')}の分は図に入っていません）` : ''}`), h('span', { class: 'via' }, r.via.join(' → '))),
                ),
              ),
            ),
            adj.length ? h('p', { class: 'route-wish' }, ...adj.slice(0, 2).map((a) => h('span', null, `${a.status === 'ok' ? '✓' : a.status === 'check' ? '△' : '－'} ご要望「${a.wish.label}」: ${a.evidence}`))) : null,
            // この間取りの考え方（設計意図）: お客様の言葉で 4 つまで
            ...(() => {
              const its = readDesignIntents(model).filter((i) => i.kind === 'plus').slice(0, 4);
              return its.length ? [h('ul', { class: 'intent-list' }, ...its.map((i) => h('li', null, h('b', null, i.title), h('span', null, i.customer))))] : [];
            })(),
          ),
          h('div', { class: 'sheet one' }, h('div', { class: 'svgbox', html: svg })),
        ),
      );
    }
  }
  // 窓と隣家の視線: 周辺建物を取得してあるときだけ（覗かれやすい窓を図面の上に番号で示し、対策を添える）
  const sight = (state.sun.sightlines ?? []).filter((i) => i.risk !== 'low').slice(0, 6);
  if (sight.length) {
    chapters.push({ en: 'Privacy', ja: '窓と隣家の視線' });
    const counts = new Map<number, number>();
    for (const i of sight) counts.set(i.level, (counts.get(i.level) ?? 0) + 1);
    const level = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    const f = model.floors.find((x) => x.level === level) ?? model.floors[0];
    const svg = overlaySightlines(floorPlanSvg(model, f, { showLandscape: false, showRoad: false, showFurniture: true }), f.level, sight);
    const others = [...new Set(sight.filter((i) => i.level !== f.level).map((i) => i.level))];
    add(
      'privacy',
      '窓と隣家の視線',
      slide(
        'drawing plan-one sight-slide',
        h(
          'div',
          { style: 'min-height:0;overflow:hidden' },
          head(no('Privacy'), 'Privacy', '窓と隣家の視線'),
          h('p', null, `周りの建物の形と高さから、隣の家の壁が正面に近い窓を${floorName(f.level)}の図面に番号で示しました。カーテンを開けて過ごせるよう、窓の種類や目隠しをご相談します。${others.length ? `（${others.join('・')}階の窓は図に入っていません）` : ''}`),
          h(
            'ol',
            { class: 'sight-list' },
            ...sight.map((i) =>
              h(
                'li',
                null,
                h('span', { class: 'num', style: `background:${sightColor(i.risk)}` }, ''),
                h('div', null, h('b', null, `${floorName(i.level)} ${i.roomName}の${i.kind === 'sliding' ? '掃き出し窓' : '窓'}（${i.facing}）`), h('span', { class: 'dist' }, `隣の家まで ${i.dist} m${i.fromAbove ? '・上の階から見える' : ''}`), h('span', { class: 'adv' }, i.advice)),
              ),
            ),
          ),
        ),
        h('div', { class: 'sheet one' }, h('div', { class: 'svgbox', html: svg })),
      ),
    );
  }
  // 前回からの変更: 図面を読み直したときだけ（部屋・帖数・窓・延床・概算）
  const prev = state.revisions?.[state.revisions.length - 1];
  if (prev && FEATURES.meetingDocs) {
    const changes = diffPlans(prev, planSummary(model, state.pdfName ?? '今回', estimateSummary()?.grand));
    if (changes.length) {
      chapters.push({ en: 'Changes', ja: '前回からの変更' });
      add(
        'changes',
        '前回からの変更',
        slide(
          'hl hl-overview hl-wishes',
          h(
            'div',
            null,
            head(no('Changes'), 'What Changed', '前回からの変更'),
            h('p', null, `前回（${prev.name.replace(/\.pdf$/i, '')}）からの変更点です。`),
            h('table', { class: 'wish-table' }, h('tbody', null, ...changes.slice(0, 10).map((c) => h('tr', { class: c.delta != null && c.delta < 0 ? 'w-check' : 'w-ok' }, h('td', { class: 'm' }, c.kind === 'cost' ? '￥' : c.delta == null ? '・' : c.delta > 0 ? '＋' : '－'), h('td', null, c.text))))),
            changes.length > 10 ? h('p', { class: 'wish-notes' }, `ほか ${changes.length - 10} 件`) : null,
          ),
          h('div', { class: 'ph' }, photo(exts[0] ?? hero)),
        ),
      );
    }
  }
  // ご要望との照合: 言ったことが図面に入っているかを一目で（叶っている → 要確認 → 打合せ の順）
  if (state.wishes?.trim()) {
    const ws = parseWishes(state.wishes);
    const narrow = woodCheck(model).filter((i) => i.id.startsWith('narrow-')).map((i) => i.title);
    const rs = checkWishes(model, ws, { narrowIssues: narrow });
    const order: Record<WishResult['status'], number> = { ok: 0, check: 1, ng: 2, na: 3 };
    rs.sort((a, b) => order[a.status] - order[b.status]);
    const judged = rs.filter((r) => r.status !== 'na');
    // 入っていない・要確認は打合せの肝なので必ず載せ、残りを「叶っています」で埋める（表示は叶っている → 要確認 → 入っていない）
    const must = judged.filter((r) => r.status !== 'ok').slice(0, 5);
    const shown = [...must, ...judged.filter((r) => r.status === 'ok')].slice(0, 8).sort((a, b) => order[a.status] - order[b.status]);
    const rest = judged.length - shown.length;
    const notes = rs.filter((r) => r.status === 'na').slice(0, 5);
    if (shown.length || notes.length) {
      const mark = (st: WishResult['status']) => (st === 'ok' ? '✓' : st === 'check' ? '△' : st === 'ng' ? '－' : '…');
      add(
        'wishes',
        'ご要望との照合',
        slide(
          'hl hl-overview hl-wishes',
          h(
            'div',
            null,
            head(no('Wishes'), 'Your Requests', 'ご要望との照合'),
            h('p', null, 'お聞きしたご要望が、この間取りにどう入っているかをまとめました。△・－ の項目は次回の打合せでご相談します。'),
            h('table', { class: 'wish-table' }, h('tbody', null, ...shown.map((r) => h('tr', { class: `w-${r.status}` }, h('td', { class: 'm' }, mark(r.status)), h('td', null, h('b', null, r.wish.label), h('span', { class: 'ev' }, r.evidence)))))),
            rest > 0 || notes.length ? h('p', { class: 'wish-notes' }, [rest > 0 ? `ほか ${rest} 件` : '', notes.length ? `打合せで確認: ${notes.map((r) => r.wish.label).join('／')}` : ''].filter(Boolean).join('　')) : null,
          ),
          h('div', { class: 'ph' }, photo(ints[0] ?? exts[0] ?? hero)),
        ),
      );
    }
  }
  // 立面図: 間取りのページと同じく、図面枠・表題欄の付いたシートではなく 4 面の絵だけを抜き出して大きく
  if (state.elevations.length) {
    const n = no('Drawings');
    const order = ['south', 'east', 'north', 'west'];
    const els = [...state.elevations].sort((a, b) => order.indexOf(a.dir) - order.indexOf(b.dir));
    add('elevations', '立面図', slide('drawing elev-grid', h('div', { style: 'min-height:0;overflow:hidden' }, head(n, 'Elevation', '立面図'), h('p', null, '東西南北の 4 面です。屋根のかたち・窓の並び・高さの関係をご覧ください。')), h('div', { class: 'elev4' }, ...els.map((e) => h('div', { class: 'svgbox', html: e.svg })))));
  }
  // 敷地の高低差（断面）: 坂・擁壁と建物の高さの関係、冬至の正午の日差しが 1 階の窓まで届くか
  if (terrainSec && tctx) {
    const t = model.siteLevels!.terrain!;
    const lines = terrainSummary(t, tctx.ext, tctx.roadSide).filter((l) => !l.startsWith('段:'));
    add(
      'terrain',
      '敷地の高低差（断面）',
      slide(
        'sun',
        h(
          'div',
          { style: 'min-height:0;overflow:hidden' },
          head(no('Sunlight'), 'Site Section', '敷地の高低差'),
          h('p', null, '道路から奥へ、建物の中心を通る断面です。坂・擁壁と建物の高さの関係、冬至の正午の日差しの角度を示しています（高さは前面道路の路面を ±0）。'),
          ...lines.map((l) => h('p', { style: 'font-size:1.15cqw;color:var(--ink-2);margin:.3cqw 0' }, l)),
        ),
        h('div', { class: 'svgfit', html: terrainSec }),
      ),
    );
  }
  // 光と日当たり
  if (state.sun.seasons.length || state.sun.images.length) {
    const winter = state.sun.seasons.find((x) => x.id === 'winter') ?? state.sun.seasons[0];
    // 周辺建物の扱い（計算から除外した建物の理由ごとの棟数・表示だけ隠した建物の棟数）を日照のページすべてに添える
    const disc = deckDisclosure(state.sun.disclosure, opts.disclosure);
    add(
      'sun',
      '光と日当たり',
      slide(
        'sun',
        h(
          'div',
          { style: 'min-height:0;overflow:hidden' },
          head(no('Sunlight'), 'Sunlight', '光と日当たり'),
          ...state.sun.highlights.slice(0, 3).map((hl) => h('div', { class: 'hl' }, h('b', { class: 'serif' }, hl.title), h('span', null, hl.body))),
          sunCaption(state.external) ? h('p', { style: 'font-size:1.05cqw;color:var(--ink-3);margin-top:1.2cqw' }, sunCaption(state.external)) : null,
          sunNote(disc, 'deck'),
        ),
        state.sun.images.length
          ? h('div', { class: 'sungrid' }, ...state.sun.images.slice(0, 4).map((im) => h('div', { class: 'cell' }, h('img', { class: 'photo', src: im.url }), h('div', { class: 'lbl' }, im.label))))
          : winter
            ? h('div', { class: 'svgfit', html: sunTimelineSvg(winter) })
            : null,
      ),
    );
    if (state.sun.diagramSvg) add('shadow', '日影図（冬至）', slide('sun', h('div', null, head(no('Sunlight'), 'Shadow Study', '日影図（冬至）'), h('p', null, '冬至の日に、建物がまわりへ落とす影の範囲を時刻ごとに示しています。'), sunNote(disc, 'diagram')), h('div', { class: 'svgfit', html: state.sun.diagramSvg })));
    // 計算から除外した周辺建物の表（出典・高さ・理由・方向と距離）
    const rows = excludedTableRows(disc);
    for (let i = 0; i < rows.length; i += EXCLUDED_ROWS_PER_SLIDE) {
      const part = rows.slice(i, i + EXCLUDED_ROWS_PER_SLIDE);
      add(
        `excluded-${i / EXCLUDED_ROWS_PER_SLIDE + 1}`,
        `計算から除外した周辺建物${rows.length > EXCLUDED_ROWS_PER_SLIDE ? `（${i / EXCLUDED_ROWS_PER_SLIDE + 1}）` : ''}`,
        slide(
          'sun sun-excluded',
          h(
            'div',
            { style: 'min-height:0;overflow:hidden' },
            head(no('Sunlight'), 'Excluded Buildings', '計算から除外した周辺建物'),
            h('p', null, '日当たりの解析から外した周辺建物の一覧です。出典・高さ・外した理由と、計画建物から見た方向・距離を示します。'),
            sunNote(disc, 'deck'),
          ),
          h(
            'div',
            { class: 'tblbox' },
            h(
              'table',
              { class: 'excluded' },
              h('thead', null, h('tr', null, ...['No.', '出典', '高さ', '理由', '方向・距離'].map((t) => h('th', null, t)))),
              h('tbody', null, ...part.map((r) => h('tr', null, h('td', { class: 'n' }, String(r.no)), h('td', null, r.source), h('td', { class: 'a' }, r.height), h('td', null, r.reason), h('td', null, r.where)))),
            ),
            i + EXCLUDED_ROWS_PER_SLIDE < rows.length ? h('p', { class: 'cont' }, `（${rows.length} 棟のうち ${i + 1}〜${i + part.length}。次のページへ続く）`) : null,
          ),
        ),
      );
    }
  }
  // 「上質を支える納まり」のページは載せない（お客様には仕上げ・パースで伝わる）
  // 動画
  if (state.videos.length && showsVideo()) {
    add('video', '動画', slide('full', h('video', { src: state.videos[0].url, controls: true, muted: true, loop: true, poster: hero?.url }), h('div', { class: 'capbox' }, h('div', { class: 'latin' }, 'Movie'), h('h3', { class: 'serif' }, state.videos[0].title))));
  }
  // 締め（社内の提案書と同じ: 言葉・事務所・担当・連絡先）
  const contact: [string, string | undefined][] = [
    ['設計担当', state.designer],
    ['TEL', state.tel],
    ['Email', state.email],
    ['URL', state.url],
  ];
  // 資金計画（概算）: 本体工事〜総合計。数字は見積の画面の資金計画書と同じ
  if (funding) {
    const sm = estimateSummary();
    if (sm) {
      const yenJ = (v: number) => `¥${Math.round(v).toLocaleString('ja-JP')}`;
      const rows: [string, string][] = [
        ['① 本体工事（税抜）', yenJ(sm.body)],
        ['② 付帯工事（税抜）', yenJ(sm.sub2)],
        ['消費税', yenJ(sm.tax)],
        ['建物工事 合計（税込）', yenJ(sm.contract)],
        ['④ 土地関連費用', yenJ(sm.sub4)],
        ['⑤ 諸費用', yenJ(sm.sub5)],
        ['⑥ ローン諸費用', yenJ(sm.sub6)],
        ['総合計', yenJ(sm.grand)],
      ];
      add(
        'budget',
        '資金計画（概算）',
        slide(
          'hl hl-overview hl-budget',
          h(
            'div',
            null,
            head(no('Budget'), 'Budget Plan', '資金計画（概算）'),
            h('dl', { class: 'ov' }, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', { class: /合計/.test(k) ? 'total' : '' }, v)])),
            h('p', { class: 'budget-note' }, `${sm.grade} シリーズ・施工面積 ${sm.tsubo.toFixed(1)} 坪（${sm.constArea.toFixed(2)} ㎡）・坪単価 ${yenJ(sm.tsuboPrice)}（建物工事 税込）。概算です。詳細は御見積書・資金計画書をご覧ください。${sm.notes.map((t) => ` ※ ${t}`).join('')}`),
          ),
          h('div', { class: 'ph' }, photo(exts[1] ?? exts[0] ?? hero)),
        ),
      );
    }
  }
  add(
    'close',
    '締め（事務所・担当・連絡先）',
    slide(
      'hl hl-cover hl-close',
      h(
        'div',
        { class: 'c' },
        h('div', { class: 'mark' }, h('div', null, 'HOME LANDICK'), h('div', null, 'Architectural design office')),
        h('div', { class: 'motto' }, '「美しく、安心で快適な暮らしを」'),
        h('div', { class: 'office' }, office),
        h('div', { class: 'contact' }, ...contact.filter(([, v]) => v).map(([k, v]) => h('div', null, h('span', null, k), `：［　${v}　］`))),
      ),
    ),
  );
  return slides;
}

function present(slides: HTMLElement[]) {
  let i = 0;
  const box = h('div', { class: 'present-full' });
  const show = () => {
    clear(box);
    box.appendChild(slides[i].cloneNode(true));
  };
  const close = () => {
    box.remove();
    nav.remove();
    document.removeEventListener('keydown', key);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') i = Math.min(slides.length - 1, i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') i = Math.max(0, i - 1);
    else if (e.key === 'Escape') return close();
    else return;
    show();
  };
  const nav = h(
    'div',
    { class: 'present-nav' },
    h('button', { class: 'btn sm', onclick: () => { i = Math.max(0, i - 1); show(); } }, '◀'),
    h('button', { class: 'btn sm', onclick: () => { i = Math.min(slides.length - 1, i + 1); show(); } }, '▶'),
    h('button', { class: 'btn sm', onclick: close }, '終了'),
  );
  box.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).tagName === 'VIDEO') return;
    i = Math.min(slides.length - 1, i + 1);
    show();
  });
  document.addEventListener('keydown', key);
  document.body.append(box, nav);
  box.requestFullscreen?.().catch(() => {});
  show();
}

async function exportHtml(slides: HTMLElement[]) {
  const css = [...document.styleSheets]
    .map((s) => {
      try {
        return [...s.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return '';
      }
    })
    .join('\n');
  const body = slides.map((s) => s.outerHTML).join('\n');
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${state.name}</title><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@300;400;500;700&family=Shippori+Mincho:wght@400;500;600&family=Cormorant+Garamond:wght@300;400;500&display=swap" rel="stylesheet"><style>${css}\nbody{overflow:auto;background:#1b1c1e;padding:24px 0}</style></head><body>${body}</body></html>`;
  const blob = new Blob([html], { type: 'text/html' });
  const mode = state.deck?.pages ?? 'all';
  download(URL.createObjectURL(blob), `${state.name}_${mode === 'summary' ? '概要版' : mode === 'custom' ? '抜粋' : 'プレゼン'}.html`);
}

export const presentStep: Step = {
  id: 'present',
  label: 'プレゼン資料',
  short: '資料',
  needsModel: true,
  uses3d: false,
  unmount() {
    setPrintPage(null);
  },
  mount(ctx) {
    // 用紙は画面と同じ 16:9（styles.css の @page slide と同じ値）。A4 横に引き伸ばさない
    setPrintPage('338.67mm 190.5mm');
    const deck = h('div', { class: 'deck view' });
    ctx.stage.appendChild(deck);
    // ページは拡大縮小できる入れ物に入れる（Ctrl＋ホイール・ピンチ・右下の ＋ －）。操作のボタンはステージの上に固定（拡大・スクロールで動かない）
    const zp = zoomPane(deck);
    ctx.stage.appendChild(
      h(
        'div',
        { class: 'deck-tools' },
        h('button', { class: 'btn primary', onclick: () => present(buildDeck(deckOpts())) }, '▶ プレゼンを開始（全画面）'),
        h('button', { class: 'btn', onclick: () => confirmBeforeExport(state.model, 'PDF の保存', () => window.print()) }, 'PDF で保存（印刷）'),
        h('button', { class: 'btn', onclick: () => confirmBeforeExport(state.model, 'お客様へ送る HTML の保存', () => exportHtml(buildDeck(deckOpts()))) }, 'HTML で保存（お客様へ送付用）'),
      ),
    );
    // 解析結果に写しが無いときは、今の周辺建物の扱いで注記する
    const deckOpts = () => ({ disclosure: collectDisclosure(activeSunContext()) });
    // 収録内容（自動作成の後にも数が更新されるよう、資料と一緒に描き直す）
    const contentsBox = section('収録内容');
    // 見出しだけ残して中身を一括で消す（1 つずつ消すと、フォーカス中の入力欄が外れて change が再入し、途中で子が入れ替わって例外になる）
    const keepTitle = (box: HTMLElement) => {
      const title = box.firstElementChild;
      if (title) box.replaceChildren(title);
      else box.replaceChildren();
    };
    const paintContents = () => {
      keepTitle(contentsBox);
      contentsBox.append(
        h(
          'ul',
          { style: 'font-size:13px;line-height:1.9;color:#5b6068;padding-left:18px;margin:0' },
          h('li', null, `パース ${state.gallery.length} 枚（仕上げ済み ${state.gallery.filter((g) => g.quality === 'photoreal').length} 枚）`),
          h('li', null, `立面図 ${state.elevations.length} 面・平面図 ${state.plans.length} 枚`),
          h('li', null, `日照解析 ${state.sun.seasons.length ? '済' : '未'}／日影図 ${state.sun.diagramSvg ? '済' : '未'}${sunCaption(state.external) ? '（設計 3D データで解析）' : ''}`),
          (() => {
            const d = deckDisclosure(state.sun.disclosure, collectDisclosure(activeSunContext()));
            return d.excluded.length || d.viewOnly.length ? h('li', null, `周辺建物: 計算から除外 ${d.excluded.length} 棟・表示だけ隠す ${d.viewOnly.length} 棟（資料の日照のページに注記）`) : null;
          })(),
          (() => {
            // 周辺建物の出典（PLATEAU・国土地理院の棟数。資料の日照のページに同じ行を注記）
            const src = deckDisclosure(state.sun.disclosure, collectDisclosure(activeSunContext())).sources?.[0];
            return src ? h('li', null, `${src}（資料の日照のページに注記）`) : null;
          })(),
          (() => {
            // 想定の家（未建築の仮の建物）を置いたときは、その棟数と扱いも（資料の日照のページに同じ行を注記）
            const pl = plannedLine(deckDisclosure(state.sun.disclosure, collectDisclosure(activeSunContext())));
            return pl ? h('li', null, `${pl}（資料の日照のページに注記）`) : null;
          })(),
          showsVideo() && h('li', null, `動画 ${state.videos.length} 本`),
        ),
        h('p', { class: 'hint' }, '外部で仕上げて取り込んだ写真がある場合は優先して使われます。印刷は A4 横に最適化されています。')
      );
    };
    // 出すページ: すべて／概要版（表紙・理念・アプローチ・建築概要・締め）／選んだページ。資料・全画面・印刷・HTML 保存のすべてに効く
    const modeLine = h('span', { class: 'deck-mode' });
    ctx.stage.querySelector('.deck-tools')?.appendChild(modeLine);
    const pagesBox = section('出すページ');
    const deck0 = () => (state.deck ??= {});
    const paintPages = (all: HTMLElement[], shown: HTMLElement[]) => {
      keepTitle(pagesBox);
      const mode = state.deck?.pages ?? 'all';
      const shownIds = new Set(shown.map((s) => s.dataset.page));
      const setMode = (m: 'all' | 'summary' | 'custom') => {
        deck0().pages = m;
        if (m === 'custom' && !(state.deck?.custom?.length)) deck0().custom = shown.map((s) => s.dataset.page!).filter(Boolean);
        render();
      };
      pagesBox.append(
        h(
          'div',
          { class: 'segmented', style: 'margin-top:4px' },
          h('button', { class: mode === 'all' ? 'on' : '', onclick: () => setMode('all') }, 'すべて'),
          h('button', { class: mode === 'summary' ? 'on' : '', title: '表紙・理念・私たちのアプローチ・建築概要・締めの 5 ページ（会社紹介と概要の提出・記録用）', onclick: () => setMode('summary') }, '概要版'),
          h('button', { class: mode === 'custom' ? 'on' : '', onclick: () => setMode('custom') }, '選ぶ'),
        ),
        h('p', { class: 'hint', style: 'margin:4px 0 0' }, mode === 'summary' ? '表紙・理念・私たちのアプローチ・建築概要・締めだけを出します（提出・記録用）。下の一覧で足し引きすると「選ぶ」になります。' : mode === 'custom' ? '✓ のページだけを出します。' : 'すべてのページを出します。✓ を外すと「選ぶ」になります。'),
        h(
          'div',
          { class: 'page-list' },
          ...all.map((s, i) => {
            const id = s.dataset.page ?? '';
            const on = shownIds.has(id);
            return h(
              'label',
              { class: on ? '' : 'off' },
              h('input', {
                type: 'checkbox',
                checked: on,
                onchange: (e: Event) => {
                  const want = (e.target as HTMLInputElement).checked;
                  const next = all.map((x) => x.dataset.page!).filter((pid) => (pid === id ? want : shownIds.has(pid)));
                  deck0().pages = 'custom';
                  deck0().custom = next;
                  render();
                },
              }),
              h('span', { class: 'no' }, String(i + 1).padStart(2, '0')),
              h('span', null, s.dataset.title ?? id),
            );
          }),
        ),
      );
    };
    // 建築概要: 項目ごとの上書き（空欄なら自動の値。× で行を消す）と、足す行
    const ovBox = section('建築概要（右のメモで直す）');
    const paintOverview = () => {
      keepTitle(ovBox);
      const auto = overviewAutoRows();
      const cur = state.deck?.overview ?? {};
      ovBox.append(
        h('p', { class: 'hint', style: 'margin:0 0 4px' }, '空欄なら読み取った値のまま。書けばその値に置き換わり、「×」でその行を消します。'),
        ...auto.map(([k, v]) =>
          h(
            'label',
            { class: 'field' },
            h('span', { class: 'field-label' }, k),
            h('input', {
              type: 'text',
              value: cur[k] ?? '',
              placeholder: v,
              onchange: (e: Event) => {
                const val = (e.target as HTMLInputElement).value;
                const ov = { ...(state.deck?.overview ?? {}) };
                if (val.trim()) ov[k] = val;
                else delete ov[k];
                deck0().overview = ov;
                render();
              },
            }),
          ),
        ),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, '足す行（1 行に 1 項目「項目：値」）'), h('textarea', { rows: 4, placeholder: '工期：2026年4月〜9月\n用途地域：第一種低層住居専用地域\n設計：ホームランディック一級建築士事務所', onchange: (e: Event) => { deck0().overviewExtra = (e.target as HTMLTextAreaElement).value; render(); } }, state.deck?.overviewExtra ?? '')),
        ...(Object.keys(cur).length || state.deck?.overviewExtra?.trim()
          ? [h('button', { class: 'btn sm ghost', onclick: () => { deck0().overview = {}; deck0().overviewExtra = ''; render(); } }, '建築概要を自動の値に戻す')]
          : []),
      );
    };
    const paint = () => {
      clear(zp.content);
      paintContents();
      const all = buildDeckAll(deckOpts());
      const shown = finishDeck(all);
      zp.content.append(...shown);
      modeLine.textContent = `${deckModeLabel()}・${shown.length} ページ`;
      paintPages(all, shown);
      paintOverview();
    };
    // 描き直しは次のコマにまとめる（入力欄の change の中から呼ばれ、描き直しで入力欄が外れてもう一度 change が来ても、重ねて描かない）
    let rafId = 0;
    const render = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        paint();
      });
    };
    paint();
    // 読み込み直後の「提案一式をまとめて作る」から来たときは、そのまま自動作成を始める
    if (state.autoRun) {
      const mode = state.autoRun;
      state.autoRun = undefined;
      setTimeout(async () => {
        void mode;
        await autoGenerate(ctx);
        render();
      }, 50);
    }
    ctx.side.append(
      h('h2', null, 'プレゼン資料'),
      h('button', { class: 'btn primary block', onclick: async () => { await autoGenerate(ctx); render(); } }, '足りない素材を自動作成して資料を完成'),
      h('p', { class: 'hint' }, 'パースは、外部（Nano Banana Pro）で仕上げて取り込んだ写真を使います。まだ仕上げていないカットには 3D の下絵（「下絵」の印付き）が入り、あとで取り込むと入れ替わります（パース →「仕上げ（外部）」）。'),
      ...(showsEstimate() ? [h('label', { class: 'check', style: 'display:flex;gap:8px;align-items:center;margin:10px 0 4px;font-size:12.5px' }, h('input', { type: 'checkbox', checked: !!state.deckFunding, onchange: (e: Event) => { state.deckFunding = (e.target as HTMLInputElement).checked; render(); } }), '資金計画（概算）のページを入れる')] : []),
      section(
        '表紙の情報',
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'プロジェクト名'), h('input', { type: 'text', value: state.name, onchange: (e: Event) => { state.name = (e.target as HTMLInputElement).value; render(); } })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'お客様名'), h('input', { type: 'text', value: state.customer, onchange: (e: Event) => { state.customer = (e.target as HTMLInputElement).value; render(); } })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, '事務所名'), h('input', { type: 'text', value: state.company, placeholder: 'ホームランディック一級建築士事務所', onchange: (e: Event) => { state.company = (e.target as HTMLInputElement).value; render(); } })),
        ...(
          [
            ['designer', '設計担当'],
            ['tel', 'TEL'],
            ['email', 'Email'],
            ['url', 'URL'],
          ] as const
        ).map(([k, label]) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('input', { type: 'text', value: state[k] ?? '', onchange: (e: Event) => { state[k] = (e.target as HTMLInputElement).value; render(); } }))),
        // 敷地所在地は住所を入れる欄。日照で座標から決めた地点（緯度／経度 付近）や既定の（仮）は資料・見積に出さず、空欄にして住所を書いてもらう
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, `敷地所在地（住所。建築概要${showsEstimate() ? '・見積' : ''}に記載）`), h('input', { type: 'text', value: documentAddress(state.site.address) ?? '', placeholder: '例: 岐阜県可児市坂戸1234-5', onchange: (e: Event) => { state.site = { ...state.site, address: siteAddressFromInput(state.site, (e.target as HTMLInputElement).value) }; render(); } })),
        h('p', { class: 'hint', style: 'margin:-4px 0 6px' }, '住所（番地まで）を入れてください。日照で座標から建設地を決めたときは空欄になります（座標は資料に出しません）。'),
      ),
      pagesBox,
      ovBox,
      contentsBox,
      ...(FEATURES.meetingDocs
        ? [
            section(
              '打合せの書類',
              h('p', { class: 'hint', style: 'margin-top:0' }, '前回からの変更・ご要望との照合の △✖・決まった仕上げ・概算を並べた議事録の下書きです。打合せ中に書き足して印刷できます（新しいタブに開きます）。'),
              h('button', { class: 'btn block', onclick: () => openMeetingMemo() }, '打合せメモ（議事録の下書き）を開く'),
            ),
          ]
        : []),
    );
  },
};
