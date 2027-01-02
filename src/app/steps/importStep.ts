import { applyBuildFixes, buildCheck, type BuildIssue } from '../../core/buildCheck';
import { clearBasement, floorCountLabel, storeysLabel, floorName, groundFloorOf, hasBasement, isBasementLevel, markBasement, settleBasement } from '../../core/basement';
import { h, clear, toast, progressModal, section, field, segmented, fold, download, modal } from '../dom';
import { FEATURES } from '../features';
import { focusChips, focusNotes, onFocusChange, openFocusDialog, pendingMemoIntents } from '../focusNotes';
import { zoomPane } from '../zoomPane';
import { readDesignIntents } from '../../core/designIntent';
import { state, emit } from '../state';
import { rememberOffice, forgetOfficeLogo } from '../office';
import type { Step, StepCtx } from '../app';
import { byFileName } from '../../parser/pageFrame';
import { parsePdfInBrowser, extractPdfText, readElevationPdfInBrowser, readElevationSheetInBrowser, renderPdfPageJpeg } from '../../parser/browser';
import { applyElevationWindows, floorShiftsFromElevation } from '../../parser/elevationWindows';
import { heightsFromElevation, placeFacade } from '../../parser/elevationFinish';
import { applyRoofHints, describeRoofHints, roofHintsFromElevation, placeViews } from '../../parser/elevationRoof';
import { resolveSpec } from '../../styles/spec';
import { fitHeadsUnderEaves } from '../../core/wallTop';
import { applyParapets, readParapets } from '../../parser/elevationParapet';
import { applyEntranceCanopies, readEntranceCanopies } from '../../parser/elevationCanopy';
import { finishesFromTable } from '../../coordinate/fromFinishTable';
import { translateFloor, translateRoofPatches, translateWallPaints } from '../../core/floorAlign';
import { buildDigest, getDesignRules, getReviewModel, REVIEW_MODELS, ruleFromFinding, runDesignReview, setDesignRules, setReviewModel, type ReviewResult } from '../aiDesigner';
import { getGeminiKey } from '../aiFinish';
import { parseDxf, type ModuleMode } from '../../parser';
import { applyElevationHeights, describeElevationHeights, type ElevationHeights } from '../../parser/elevationText';
import { decodeDxf } from '../../parser/dxf';
import { floorPlanSvg } from '../../drawings/plan';
import { openPlanEditor } from '../planEditor';
import { excludedFromFloorArea, type BuildingModel, type PlanSide } from '../../core/types';
import { areaMismatchLines, areaSourceLabel, floorAreaSummary, totalAreaLine, tsuboOf } from '../../core/floorArea';
import { removeFloor } from '../../core/floors';
import { clearSiteLines, siteAroundBuilding, siteSize } from '../../parser/site';
import { openProjectFile, isProjectFile, saveProjectFile } from '../project';
import { woodCheck, type WoodIssue } from '../../parser/woodCheck';
import { readingScore } from '../../parser/readingScore';
import { groupNotes, readingTodo } from '../../core/readingTodo';
import { todoPanel } from '../readingTodoPanel';
import { absorbAuto, DOUBT_PREFIX, keepAsRead, snapshotRead } from '../../core/asRead';
import { doubtKeysOf, readingDoubts, todoKeysOf } from '../../core/readingDoubt';
import { readingRecordFold } from '../readingRecordFold';
import { assessReadiness, applyHlHeightReference, HL_HEIGHT_REFERENCE } from '../../core/readiness';
import { applyStairCandidate, diagnoseStair } from '../../core/stairDiagnosis';
import { REPAIR_STAGE_LABEL } from '../../core/repair';
import { repairLeftOf, repairLine, repairsOf, undoRepair } from '../../core/repairLog';
import { elevationRepairsOf, undoElevationRepair } from '../../scene/elevationRepair';
import { stairRow } from '../../core/stairCheck';

/** 直前に当てた階段の修正案の取り消し（モデルごと） */
const lastStairUndo = new WeakMap<BuildingModel, () => void>();
import { isSpecialRoomName } from '../../parser/labels';
import { ENTRANCE_VIA_LABEL, entranceDoorOf } from '../../core/entrance';
import { parseWishes, checkWishes, WISH_STATUS_LABEL, type WishResult } from '../../core/wishes';
import { planSummary, diffPlans, type PlanCost, type PlanSummary } from '../../core/planDiff';
import { estimateCosts, estimateSummary, showsDeck, showsEstimate } from '../estimateDoor';
import { receiveCustomerInbox, inboxSummary } from '../customerInbox';
import { openSiteStudy, siteStudyCheck, rowsEl } from '../siteStudyDialog';
import { loadSymbolDict, saveSymbolDict, learnSymbol, signatureOf, countDict, exportDict, importDict, type SymbolSignature } from '../../parser/symbolDict';
import { SYMBOL_DICT_SEED } from '../../parser/symbolDictSeed';
import { ACCEPT_EXT } from '../../sunstudy/importModel';
import { createExternal, installExternal, loadExternal, setExternalMounted } from '../externalBuilding';
import { applyHeightsFromExternal } from '../externalHeights';
import { siteLevelsPanel } from '../siteLevelsPanel';
import { levelsSummary } from '../../core/siteLevels';
import { carryDoorFinishes } from '../../core/doorFinish';

/** 図面の種類（読み取りのパターン）: 迷ったら「自動」。種類を選ぶと縮尺・モジュール・画像解析・傾き補正の初期値が決まる */
export type DrawingKind = 'auto' | 'scan' | 'detail' | 'architrend' | 'meter';
export const DRAWING_KINDS: { id: DrawingKind; label: string; hint: string; preset: { scale?: number; module?: ModuleMode; rasterImages?: boolean; straighten?: boolean } }[] = [
  { id: 'auto', label: '自動（CAD の PDF）', hint: '縮尺・モジュールを図面から判定します', preset: {} },
  { id: 'scan', label: '色付き・手描き・スキャンの図面', hint: '画像として壁・部屋を読み、傾きを水平に戻します。精度は下がるので修正画面で直してください', preset: { rasterImages: true, straighten: true } },
  { id: 'detail', label: '1/50〜1/60 の詳細図', hint: '縮尺 1/50 で読みます（違えば縮尺の欄で直す）。寸法線・設備の記号が多い図面', preset: { scale: 50, module: 'shaku' } },
  { id: 'architrend', label: 'ARCHITREND ZERO の図面', hint: '尺モジュール（910）の格子にそろえます。3DS を一緒に置くと高さも合います', preset: { module: 'shaku' } },
  { id: 'meter', label: '他社・メーターモジュールの図面', hint: 'メーターモジュール（1000）の格子にそろえます', preset: { module: 'meter' } },
];

/** 読み込む図面のファイル（階ごとに分かれた何枚かの PDF も、1 つの PDF と同じに読む） */
interface PlanFile {
  name: string;
  data: Uint8Array;
}

async function loadPdf(ctx: StepCtx, files: PlanFile[], name: string, scaleDenominator?: number, kind: 'pdf' | 'dxf' = 'pdf', moduleMode: ModuleMode = 'auto', drawing: DrawingKind = 'auto') {
  const pm = progressModal('平面図を解析しています', false);
  try {
    // 修正画面で教えた家具記号（部屋種別×大きさ→種類）を読み取りに使う
    (globalThis as { __symbolDict?: SymbolSignature[] }).__symbolDict = loadSymbolDict();
    const model =
      kind === 'dxf'
        ? parseDxf(decodeDxf(files[0].data), { name, module: moduleMode })
        : await parsePdfInBrowser(files, {
            name,
            scaleDenominator,
            module: moduleMode,
            rasterImages: DRAWING_KINDS.find((k) => k.id === drawing)?.preset.rasterImages,
            straighten: DRAWING_KINDS.find((k) => k.id === drawing)?.preset.straighten,
            onProgress: (msg, r) => pm.set(r, msg),
          });
    const rooms = model.floors.reduce((s, f) => s + f.rooms.length, 0);
    if (!model.floors.length || rooms === 0) {
      // 立面図だけの PDF（平面図と別ファイル）を置いたとき: 間取りが読めていれば高さとして取り込む
      if (kind === 'pdf' && state.model) {
        const elev = await readElevationPdfInBrowser(files[0].data.slice()).catch(() => null);
        if (elev) {
          const applied = applyElevationToModel(elev);
          toast(`${name} は立面図として読み、高さを反映しました（${applied}）`, 'ok', 9000);
          ctx.app.go('import');
          return;
        }
      }
      const why = model.report.sheetNotes?.find((n) => n.id === 'unread') ?? { title: '平面図の部屋が読めません', detail: 'CAD から出した平面図の PDF を読み込んでください' };
      toast(`${why.title}。${why.detail}`, 'error', 8000);
      return;
    }
    // 別の図面を読むとき（「別の PDF を読み込む」のあと、または開いているプロジェクトに違う名前の PDF）: 前のプランの要約を残して「前回からの変更」を出す。
    // 同じ図面の再解析（縮尺・モジュールの指定）は差分を作らない
    const prevSummary = pendingRevision ?? (state.model && state.pdfName && state.pdfName !== name ? summarizeCurrent() : null);
    pendingRevision = null;
    if (prevSummary) {
      (state.revisions ??= []).push(prevSummary);
      if (state.revisions.length > 10) state.revisions.splice(0, state.revisions.length - 10);
    }
    const freshPdf = !state.model || state.pdfName !== name;
    // 同じ図面の読み直し（縮尺・モジュールの指定を変えた再解析）: 選んであった戸の仕上げを、同じ位置の戸へ引き継ぐ
    if (!freshPdf && state.model) carryDoorFinishes(state.model, model);
    state.model = model;
    // 読み込んだ直後の控え（どこを人が直したかを、あとから数えるため。core/asRead.ts）
    keepAsRead(model);
    // 立面図の屋根勾配が読めたら、外観の屋根に使う（形は外観テイストのまま）
    if (model.heights?.roofPitch != null) state.design = { ...state.design, roofPitch: model.heights.roofPitch };
    // 立面図の外部仕上表: 屋根・外壁・サッシ・玄関ドアをコーディネートの初期値に（同じ図面の再解析では、手で選び直したものを消さない）
    if (freshPdf && model.report.finishTable?.length) applyFinishTable(model.report.finishTable);
    state.pdfName = name;
    lastPdf = { files, name, kind, moduleMode, drawing };
    emit('model');
    toast(`${floorCountLabel(model)}分・${rooms}室を認識しました`, 'ok');
    ctx.app.go('import');
  } catch (e) {
    console.error(e);
    toast(`PDF の読み込みに失敗しました: ${(e as Error).message}`, 'error', 6000);
  } finally {
    pm.close();
  }
}

let lastPdf: { files: PlanFile[]; name: string; kind: 'pdf' | 'dxf'; moduleMode?: ModuleMode; drawing?: DrawingKind } | null = null;

/** 「別の PDF を読み込む」で消す前のプランの要約（次に読んだ図面との差分に使う） */
let pendingRevision: PlanSummary | null = null;
function summarizeCurrent(): PlanSummary | null {
  if (!state.model) return null;
  let grand: number | undefined;
  let costs: PlanCost[] | undefined;
  try {
    grand = estimateSummary()?.grand;
    // 工事種別ごとの金額も残す（見積の「前回プランとの増減表」に使う）
    costs = estimateCosts() ?? undefined;
  } catch {
    grand = undefined;
  }
  return planSummary(state.model, state.pdfName ?? '前回', grand, costs);
}

const planFile = async (f: File): Promise<PlanFile> => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
/** 何枚かの PDF を一度に読むときの図面の名前（いちばん前の名前の順の 1 枚＋枚数） */
const planName = (files: { name: string }[]): string => {
  const first = [...files].sort(byFileName)[0].name.replace(/\.pdf$/i, '');
  return files.length > 1 ? `${first} ほか ${files.length - 1} 枚` : first;
};
/** 読み込んだ図面に、足りない階などの PDF を足して読み直す（読み込み結果の画面を開いている間だけ） */
let addPlanPdf: (() => void) | null = null;

/** 設計の 3D データ（ARCHITREND の 3DS など） */
const is3dFile = (f: File) => ACCEPT_EXT.includes((f.name.split('.').pop() ?? '').toLowerCase());

/**
 * 図面と一緒に置いた 3D データで、床・窓の腰高と高さ・屋根を最初から 3D のとおりにする。
 * 間取りの外形に自動で合わせてから測る（合わなければ何も変えず、日照の画面で手で合わせる案内を出す）
 */
async function heightsFrom3dFile(ctx: StepCtx, f: File): Promise<boolean> {
  if (!state.model) return false;
  const pm = progressModal('3D データから高さを測っています', false);
  try {
    pm.set(0.15, f.name);
    const m = await loadExternal(f);
    pm.set(0.6, '間取りの外形に合わせています…');
    await new Promise((r) => setTimeout(r, 0));
    ctx.app.ensureScene();
    const v = ctx.app.viewer;
    const ctrl = installExternal(v, createExternal(m));
    if (!ctrl) return false;
    const r: unknown = ctrl.autoFitToPlan(v);
    setExternalMounted(v, false);
    if (r === false || ctrl.ext.fit?.unitSuspect) {
      const why = ctrl.fitError ?? (ctrl.ext.fit?.unitSuspect ? '大きさが合わず、単位の違いの疑いがあります' : '');
      toast(`${f.name} を間取りの外形に自動で合わせられませんでした${why ? `（${why}）` : ''}。日照の画面で位置を合わせてから「3D データの高さを間取りに反映」を押してください`, 'info', 10000);
      return false;
    }
    ctrl.ext.manual = false;
    pm.set(0.85, '床・窓・屋根の高さを測っています…');
    const before = snapshotRead(state.model);
    const ch = applyHeightsFromExternal(v, ctrl);
    if (ch) absorbAuto(state.model, before);
    ctx.app.ensureScene();
    ctrl.sync(v);
    setExternalMounted(v, false);
    if (ch) toast([`${f.name} から高さを反映しました`, ...ch.notes].join('\n'), 'ok', 9000);
    return !!ch;
  } catch (e) {
    toast(`3D データを読めませんでした: ${(e as Error).message}`, 'error', 8000);
    return false;
  } finally {
    pm.close();
  }
}

/** 立面図から読めた高さを、開いている間取りに当てる（床・階高・天井・屋根勾配） */
function applyElevationToModel(elev: ElevationHeights): string {
  const model = state.model!;
  const summary = applyElevationHeights(model.floors, elev);
  settleBasement(model);
  model.heights = { source: 'elevation', ...elev };
  if (elev.roofPitch != null) state.design = { ...state.design, roofPitch: elev.roofPitch };
  emit('model');
  return summary;
}

/** 外部仕上表をコーディネートの選択と品番メモに当てる。反映した部位の名前を返す */
function applyFinishTable(rows: { part: string; text: string; color?: string }[]): string[] {
  const ft = finishesFromTable(rows);
  if (!ft.applied.length) return [];
  state.design = {
    ...state.design,
    finishes: { ...(state.design.finishes ?? {}), ...ft.finishes },
    finishNotes: { ...(state.design.finishNotes ?? {}), ...ft.notes },
    ...(ft.wallColor ? { wallColorOverride: ft.wallColor } : {}),
  };
  return ft.applied;
}

/**
 * 別ファイルの立面図 PDF から、高さの寸法・4 面の窓（窓の高さ・上下階のずれ）・外部仕上表を読んで間取りに当てる（平面図と立面図が別々に保存されているとき）。
 * 読めるのは CAD から出力した立面図（「1階FL」「2,800（階高）」「最高高さ」の文字・窓の線があるもの）
 */
async function heightsFromElevationPdf(f: File): Promise<boolean> {
  if (!state.model) return false;
  const model = state.model;
  const pm = progressModal('立面図を読んでいます', false);
  try {
    const data = new Uint8Array(await f.arrayBuffer());
    const sheet = await readElevationSheetInBrowser(data, model.report.mmPerPt);
    const done: string[] = [];
    const before = snapshotRead(model);
    if (sheet.heights) done.push(`高さ（${applyElevationToModel(sheet.heights)}）`);
    if (sheet.views.length) {
      // 上下階の重ね位置のずれは、手で直した間取りを勝手に動かさず、確かめてから直す
      const grid = model.module ? model.module.size / 2 : undefined;
      const shifts = floorShiftsFromElevation(model.floors, sheet.views, model.northAngleDeg, grid);
      const r = applyElevationWindows(model.floors, sheet.views, model.northAngleDeg);
      if (r.matched) {
        model.report.elevationWindows = { views: sheet.views.length, facades: r.facades, matched: r.matched, changed: r.changed, added: r.added, total: r.total };
        done.push(`窓の高さ ${r.matched} か所${r.added ? `・読めなかった窓 ${r.added} か所を追加` : ''}`);
      }
      // 屋根の線から、塊ごとの掛け方（手で直した塊・手で描いた屋根はそのまま）
      const hints = roofHintsFromElevation(model.floors, sheet.views, model.northAngleDeg, !!(sheet.heights ?? model.heights)?.storyHeights?.length);
      const nRoof = hints.length ? applyRoofHints(model, hints) : 0;
      if (nRoof) {
        model.report.elevationRoof = { masses: nRoof, summary: describeRoofHints(hints, model.northAngleDeg) };
        done.push(`屋根の形 ${nRoof} か所`);
      }
      // 屋根を読んで軒が下がったら、推定の高さの窓を軒の下に納める
      if (nRoof) fitHeadsUnderEaves(model, resolveSpec(state.design.specId, state.design.specPatch));
      if (applyEntranceCanopies(model, readEntranceCanopies(model.floors, placeViews(model.floors, sheet.views, model.northAngleDeg), !!(sheet.heights ?? model.heights)?.storyHeights?.length)).length) done.push('玄関の庇');
      if (applyParapets(model.floors, readParapets(model.floors, placeViews(model.floors, sheet.views, model.northAngleDeg), model.roofPatches, !!(sheet.heights ?? model.heights)?.storyHeights?.length)).length) done.push('下屋のパラペット');
      // 仕上げの張り分け・縦格子
      const facade = placeFacade(model.floors, placeViews(model.floors, sheet.views, model.northAngleDeg), sheet.finishTable);
      heightsFromElevation(model.floors, facade);
      if (facade && (facade.zones.length || facade.lattices.length)) {
        model.facade = facade;
        if (facade.zones.length) done.push('外壁の張り分け');
        if (facade.lattices.length) done.push('縦格子');
      }
      if (shifts.length) setTimeout(() => askFloorShift(shifts), 300);
    }
    // 立面図から足した窓・高さは、人の直しに数えない
    absorbAuto(model, before);
    if (sheet.finishTable.length) {
      model.report.finishTable = sheet.finishTable;
      const applied = applyFinishTable(sheet.finishTable);
      if (applied.length) done.push(`外部仕上表（${applied.join('・')}）`);
    }
    if (!done.length) {
      toast(`${f.name} に立面図の寸法・窓が見つかりませんでした。CAD から出力したベクター PDF の立面図をお試しください`, 'error', 9000);
      return false;
    }
    model.heights = model.heights ?? (sheet.heights ? { source: 'elevation', ...sheet.heights } : undefined);
    emit('model');
    toast(`${f.name} の立面図から反映しました: ${done.join('／')}`, 'ok', 10000);
    return true;
  } catch (e) {
    toast(`立面図を読めませんでした: ${(e as Error).message}`, 'error', 8000);
    return false;
  } finally {
    pm.close();
  }
}

/** 立面図で見つかった上下階の重ね位置のずれを、確かめてから直す */
function askFloorShift(shifts: { level: number; dx: number; dy: number; evidence: string[] }[]) {
  const model = state.model;
  if (!model) return;
  const desc = (dx: number, dy: number) => [dy ? `${dy < 0 ? '上（北）' : '下（南）'}へ ${Math.abs(dy)}mm` : '', dx ? `${dx > 0 ? '右（東）' : '左（西）'}へ ${Math.abs(dx)}mm` : ''].filter(Boolean).join('・');
  modal(
    '上下階の重ね位置を直しますか',
    h(
      'div',
      null,
      h('p', null, '立面図の窓の並びと比べると、平面図の重ね位置がずれているようです。'),
      h('ul', null, ...shifts.map((s) => h('li', null, `${floorName(s.level)}を ${desc(s.dx, s.dy)}（根拠: ${s.evidence.join('・')}）`))),
      h('p', { class: 'hint keep' }, '上の階も一緒に動きます。あとから方眼の「上下階」でも直せます。'),
    ),
    [
      { label: 'そのまま' },
      {
        label: '直す',
        primary: true,
        onClick: () => {
          let carry = { x: 0, y: 0 };
          for (const f of [...model.floors].sort((a, b) => a.level - b.level)) {
            const sh = shifts.find((x) => x.level === f.level);
            const d = sh ? { x: sh.dx, y: sh.dy } : carry;
            if (d.x || d.y) {
              translateFloor(f, d);
              translateRoofPatches(model.roofPatches, f.level, d);
              translateWallPaints(model.wallPaints, f.level, d);
            }
            carry = d;
          }
          model.report.floorShifts = shifts.map(({ level, dx, dy }) => ({ level, dx, dy }));
          emit('model');
          toast('上下階の重ね位置を直しました', 'ok');
        },
      },
    ],
  );
}

/** 高さの出どころの表示（補助データの欄） */
export function heightsSourceLabel(model: BuildingModel): string {
  const hs = model.heights;
  if (hs) {
    const d = describeElevationHeights({ storyHeights: hs.storyHeights ?? [], floor1: hs.floor1, maxHeight: hs.maxHeight, maxEave: hs.maxEave, roofPitch: hs.roofPitch, basementHeight: hs.basementHeight }, hs.source === 'elevation' && model.floors.some((f) => isBasementLevel(f.level) && f.height === hs.basementHeight));
    return `${hs.source === 'elevation' ? '立面図の寸法' : '設計の 3D データ'}${d ? `（${d}）` : ''}`;
  }
  const f1 = groundFloorOf(model);
  return `標準値の推定（1 階床 GL+${f1?.elevation ?? 500}・階高 ${f1?.height ?? 2900}）。立面図か 3D データがあれば正確になります`;
}

/** モジュールの表示名 */
export function moduleLabel(model: BuildingModel): string {
  const m = model.module;
  if (!m) return '図面の寸法のまま（モジュール格子に乗っていない）';
  return `${m.size === 910 ? '尺モジュール 910（半間 455 格子）' : 'メーターモジュール 1000（500 格子）'}・壁芯の ${Math.round(m.fit * 100)}% が格子に整合${m.source === 'manual' ? '・手動指定' : ''}`;
}

/** 表紙の背景（御社の施工事例・ラインナップの写真。ゆっくり寄りながら切り替わる） */
const BG_PHOTOS = ['./brand/lineup-02.jpg', './brand/works-tower.jpg', './brand/int-ldk.jpg', './brand/works-garage.jpg', './brand/lineup-01.jpg', './brand/int-lounge.jpg', './brand/lineup-03.jpg', './brand/works-white.jpg'];
/** 御社サイトの背景動画（読めれば写真の上に重ねる。読めないときは写真の切り替えのまま） */
const BG_VIDEO = 'https://www.homelandick.com/wp-content/themes/Template/data/video/pc/bg-vid.mp4';

/** Works: 御社の家（homelandick.com の施工事例） */
const WORKS: { src: string; title: string; wide?: boolean }[] = [
  { src: './brand/works-garage.jpg', title: 'ガレージのある平屋', wide: true },
  { src: './brand/int-ldk.jpg', title: '吹抜けの LDK・鉄骨階段' },
  { src: './brand/int-washitsu.jpg', title: '畳の間・格子' },
  { src: './brand/works-black.jpg', title: 'ガルバリウムの箱' },
  { src: './brand/works-white.jpg', title: '塗り壁と植栽' },
  { src: './brand/int-lounge.jpg', title: '中庭に開くラウンジ', wide: true },
];

/** Proposal: このツールが図面から作るもの（サンプル邸から自動で出したもの。クリックでサンプルを読み込む） */
const PROPOSAL: { src: string; title: string; wide?: boolean; plan?: boolean }[] = [
  { src: './showcase/int-ldk.jpg', title: '内観パース — テイストを選ぶだけで家具・照明まで', wide: true },
  { src: './showcase/ext-front.jpg', title: '外観パース' },
  { src: './showcase/aerial.jpg', title: '俯瞰の模型・日照' },
  { src: './showcase/sheet-elev.jpg', title: '立面図 4 面＋外部仕上表', plan: true },
  { src: './showcase/int-bed.jpg', title: '個室のパース' },
];

const FLOW: [string, string][] = [
  ['図面を読む', '平面図の PDF・DXF を置くだけ。壁・建具・室名・階段・方位を読み、木造として立ち上げます。'],
  ['パース・ルームツアー', '外観・内観を御社のテイストで組み、Nano Banana Pro で写真に、動画 AI でルームツアーに仕上げて取り込みます。'],
  ['図面', '平面図・立面図・断面図を御社の書き方で A3 に。'],
  ['日照', '建設地の航空写真と周辺建物で、季節・時刻ごとの日当たりと日影図。'],
  ['見積・資金計画', '間取りから積算し、見積書と資金計画書まで。'],
  FEATURES.shareLink ? ['お客様に渡す', '提案資料と、スマホで歩ける体験リンク。'] : ['資料', '提案資料（PDF・HTML）にまとめます。'],
];

function dropScreen(ctx: StepCtx) {
  const input = h('input', { type: 'file', multiple: true, accept: ['application/pdf', '.pdf', '.dxf', '.json', ...ACCEPT_EXT.map((e) => '.' + e)].join(','), style: 'display:none' }) as HTMLInputElement;
  // 平面図（PDF・DXF）と 3D データ（3DS など）は一緒に置ける: 図面を読んでから、3D で高さを合わせる
  const readFiles = async (files: File[]) => {
    const plan = files.find((f) => !is3dFile(f));
    const ext = files.find(is3dFile);
    if (!plan) {
      if (ext) toast('3D データ（3DS など）は、平面図の PDF と一緒に置いてください（図面の間取りに合わせて高さを測ります）', 'info', 8000);
      return;
    }
    const before = state.model;
    // 階ごとに分かれた PDF は、選んだ全部を 1 つの図面として読む。プロジェクトと DXF は 1 つずつ
    const others = files.filter((f) => !is3dFile(f));
    const single = others.find((f) => isProjectFile(f) || /\.dxf$/i.test(f.name));
    if (!single && others.length > 1) await loadPdf(ctx, await Promise.all(others.map(planFile)), planName(others));
    else {
      await readFile(single ?? plan);
      if (others.length > 1) toast(`${(single ?? plan).name} だけを開きました。プロジェクト・DXF は、ほかの図面と一緒には読めません`, 'info', 8000);
    }
    if (ext && state.model && state.model !== before && (await heightsFrom3dFile(ctx, ext))) void ctx.app.go('import');
  };
  const readFile = async (f: File) => {
    if (isProjectFile(f)) {
      try {
        await openProjectFile(f);
      } catch (e) {
        toast((e as Error).message, 'error', 6000);
      }
      return;
    }
    return loadPdf(ctx, [await planFile(f)], f.name.replace(/\.(pdf|dxf)$/i, ''), undefined, /\.dxf$/i.test(f.name) ? 'dxf' : 'pdf');
  };
  input.addEventListener('change', () => {
    const fs = [...(input.files ?? [])];
    input.value = '';
    if (fs.length) void readFiles(fs);
  });
  const sample = async (file: string) => {
    const buf = new Uint8Array(await (await fetch(`./samples/${file}`)).arrayBuffer());
    loadPdf(ctx, [{ name: file, data: buf }], 'サンプル邸');
  };
  const pick = () => input.click();

  // 背景: 写真を 7 秒ごとにゆっくり寄りながら切り替え、御社の背景動画が読めればその上に重ねる
  const bg = h('div', { class: 'lp-bg' }, ...BG_PHOTOS.map((src, i) => h('img', { src, alt: '', class: i === 0 ? 'on' : '', loading: i < 2 ? 'eager' : 'lazy' })));
  const imgs = [...bg.querySelectorAll('img')];
  let cur = 0;
  const timer = window.setInterval(() => {
    if (!bg.isConnected) return window.clearInterval(timer);
    imgs[cur].classList.remove('on');
    cur = (cur + 1) % imgs.length;
    // アニメーションを最初からかけ直す
    void imgs[cur].offsetWidth;
    imgs[cur].classList.add('on');
  }, 7000);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const vid = h('video', { muted: true, autoplay: true, loop: true, playsinline: true, preload: 'auto', src: BG_VIDEO }) as HTMLVideoElement;
    vid.muted = true;
    vid.addEventListener('playing', () => vid.classList.add('on'), { once: true });
    vid.addEventListener('error', () => vid.remove(), { once: true });
    bg.appendChild(vid);
  }

  const company = (state.company || 'ホームランディック一級建築士事務所').replace(/[　 ]+/g, ' ');
  const left = h(
    'div',
    { class: 'lp-left' },
    h('div', { class: 'lp-brand' }, 'HOME LANDICK'),
    h('p', { class: 'lp-catch' }, '強く、賢く、そして美しく。'),
    h('div', { class: 'lp-tool' }, 'Home Landick Studio'),
  );

  // こだわりの参考資料（階段・キッチンなど）は、図面を読む前に登録しておける（読み込んだら階段の 3D に反映する。パースの画面からも開ける）
  const focusLabel = () => (focusNotes().length ? `こだわりの参考資料（${focusNotes().length} 件）` : 'こだわりの参考資料を添える');
  const focusLink: HTMLButtonElement = h('button', { class: 'lnk', title: '「この仕様・この写真のような階段で提案したい」を、参考画像と一緒に登録します。3D とパースの仕上げに反映します', onclick: () => openFocusDialog({ onClose: () => { focusLink.textContent = focusLabel(); } }) }, focusLabel());
  const drop = h(
    'div',
    { class: 'lp-drop', role: 'button', tabindex: '0', onclick: pick, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } } },
    h('b', null, '平面図の PDF をここに置く'),
    h('span', null, '置くだけで 3D が立ち上がります。階ごとに分かれた PDF は、まとめて置けます。立面図も一緒に置くと、高さ・屋根・窓まで図面どおりに'),
    h('span', { class: 'lp-btn solid' }, 'ファイルを選ぶ'),
    input,
  );
  // 2026-11-22: トップは「平面図を置く → 何ができるか」だけに絞った（施工事例・作れるもの・間取り・流れの説明は外した）
  const col = h(
    'div',
    { class: 'lp-col' },
    h(
      'div',
      { class: 'lp-hero short' },
      h('img', { src: './brand/works-tower.jpg', alt: '' }),
      h('div', { class: 'lp-hero-tx' }, h('h1', null, '平面図を置くだけで、', h('br'), '家が立ち上がる。'), h('p', null, showsDeck() ? '3D パース・図面・日照・' + (showsEstimate() ? '見積・' : '') + '資料まで、この画面ひとつで。' : 'パースも日当たりも、この画面ひとつで。')),
    ),
    h(
      'section',
      { class: 'lp-sec in' },
      drop,
      h(
        'div',
        { class: 'lp-subacts' },
        h('button', { class: 'lp-btn', onclick: pick, title: '保存したプロジェクト（.madori.json）や DXF も開けます' }, '保存した案件を開く'),
        h('button', { class: 'lp-btn', onclick: () => sample('sample_house_A3.pdf') }, 'サンプルで試す'),
      ),
      // 日照シミュレーションだけ（平面図が無くても: 住所と、3D データか建物の箱で日当たり・日影を検討する）。2026-12-03 に戻した
      h(
        'div',
        { class: 'lp-subacts' },
        h('a', { class: 'lp-btn', href: showsDeck() ? './sun.html' : './sun.html?from=perse', title: '平面図が無くても、住所と 3D データ（または建物の箱）で日当たり・日影図を作れます' }, '日照シミュレーションだけ作る'),
      ),
    ),
    h(
      'footer',
      { class: 'lp-foot' },
      h('button', { class: 'lnk', onclick: () => openSiteStudy() }, state.siteStudy ? '敷地から先に検討（控えあり）' : '図面がまだ無い: 敷地から先に検討'),
      h('button', { class: 'lnk', onclick: () => document.body.classList.toggle('cover-settings') }, '事務所の設定'),
      // 隠した画面を使うとき。別の画面で開くので、ここでの作業は消えない（保存したファイルは、どちらでも開ける）
      !showsDeck() && h('a', { class: 'lnk', href: './index.html', target: '_blank', rel: 'noopener', title: '保存した案件は、どちらのツールでも開けます' }, '図面・資料・見積は元のツールで'),
      h('div', { class: 'copy' }, `© ${company}`),
    ),
  );
  const scroll = h('div', { class: 'lp-scroll' }, left, col);
  const root = h('div', { class: 'landing' }, bg, scroll);

  // 欄の小見出しごとに、見えたらふわっと出す
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add('in')), { root: scroll, threshold: 0.12 });
  col.querySelectorAll('.lp-sec').forEach((el) => io.observe(el));
  // ドロップは画面全体で受ける
  const over = (e: DragEvent) => {
    e.preventDefault();
    root.classList.add('hover');
  };
  root.addEventListener('dragover', over);
  root.addEventListener('dragleave', (e) => {
    if (!root.contains(e.relatedTarget as Node)) root.classList.remove('hover');
  });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    root.classList.remove('hover');
    const fs = [...(e.dataTransfer?.files ?? [])];
    if (fs.length) void readFiles(fs);
  });
  return root;
}

export const importStep: Step = {
  id: 'import',
  label: '図面読込',
  needsModel: false,
  uses3d: false,
  unmount() {
    document.body.classList.remove('cover', 'cover-settings');
    resultCleanup?.();
  },
  mount(ctx) {
    ctx.stage.style.pointerEvents = 'auto';
    document.body.classList.toggle('cover', !state.model);
    if (!state.model) {
      ctx.stage.appendChild(dropScreen(ctx));
      ctx.side.append(
        h('h2', null, '事務所と設定'),
        h('p', { class: 'lead' }, '表題欄・ヘッダー・資料に入る事務所の情報と、読み取りの辞書・MCP の設定です。CAD（ARCHITREND・Walk in home・JW-CAD など）から出力したベクター形式の PDF に対応しています。'),
        section(
          'お客様情報',
          field('プロジェクト名', h('input', { type: 'text', value: state.name, oninput: (e: Event) => (state.name = (e.target as HTMLInputElement).value) })),
          field('お客様名', h('input', { type: 'text', value: state.customer, oninput: (e: Event) => (state.customer = (e.target as HTMLInputElement).value) })),
          field('事務所ロゴ（図面の表題欄・ヘッダー・シネマに入ります）', logoInput()),
          field('事務所名（表題欄のロゴの横。全角スペースで 2 行）', h('input', { type: 'text', value: state.company, placeholder: 'ホームランディック　一級建築士事務所', oninput: (e: Event) => { state.company = (e.target as HTMLInputElement).value; rememberOffice(); } })),
          field('資格・氏名（表題欄の右。「一級建築士第〇〇号　氏名」）', h('input', { type: 'text', value: state.license ?? '', placeholder: '一級建築士第42260号　伊岐見 優', oninput: (e: Event) => { state.license = (e.target as HTMLInputElement).value; rememberOffice(); } })),
          field('設計者（表題欄）', h('input', { type: 'text', value: state.designer ?? '', oninput: (e: Event) => { state.designer = (e.target as HTMLInputElement).value; rememberOffice(); } })),
          h('p', { class: 'hint' }, '事務所名・ロゴ・資格・設計者はこのブラウザに覚え、次のプロジェクトでも表題欄に自動で入ります。'),
        ),
        dictCard(),
        mcpCard(),
        fold(
          '読み取りのコツ',
          {},
          h(
            'ul',
            { style: 'font-size:13px;line-height:1.9;color:#5b6068;padding-left:18px;margin:0' },
            h('li', null, '「S=1/100」などの縮尺表記、または寸法線と寸法値があると縮尺を自動判定します'),
            h('li', null, '室名（LDK・洋室・和室・浴室など）と帖数の文字から部屋の用途を判定します'),
            h('li', null, '方位記号（N）から真北の向きを読み取ります'),
            h('li', null, '「前面道路」「幅員4.0m」などの文字と敷地境界線から、道路に面する側と敷地の広さを読み取ります'),
            h('li', null, '「S=1/100」のまま縮小印刷された図面も、帖数表記から実際の縮尺に補正します'),
            h('li', null, 'スキャン画像の PDF も線と文字を起こして読みますが、読み取り精度は下がります（室名・窓・戸・設備・階段は見比べてください）'),
          ),
        ),
      );
      return;
    }
    renderResult(ctx);
    ctx.side.append(dictCard(), mcpCard());
  },
};

/** 敷地の検討との照合: 図面を描く前に控えた条件（敷地・建蔽率・容積率・希望の坪数）と、読み取った間取りを比べる */
function siteStudyFold(model: BuildingModel): HTMLElement | null {
  const c = siteStudyCheck(model);
  if (!c) return null;
  const s = state.siteStudy!;
  const el = fold(
    '敷地の検討との照合',
    { open: c.verdict !== 'ok', meta: c.verdict === 'ok' ? '入っています' : c.verdict === 'check' ? '要確認' : '超えています' },
    h('p', { class: 'hint', style: 'margin:0 0 4px' }, `図面を描く前に控えた条件（間口 ${s.frontage} × 奥行 ${s.depth} m・${s.bcr}／${s.far}%・ご希望 ${s.floors === 1 ? '平屋' : `${s.floors} 階建て`} ${s.wantTsubo} 坪）と比べました。`),
    rowsEl(c.rows),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn xs ghost', onclick: () => openSiteStudy(() => { const nx = siteStudyFold(model); if (nx) el.replaceWith(nx); }) }, '条件を見直す'), h('button', { class: 'btn xs ghost', onclick: () => { state.siteStudy = undefined; el.remove(); } }, '照合をやめる')),
  );
  return el;
}

/** 前回からの変更: 図面を読み直したとき、前のプランとの差分を 1 枚に（資料・議事録にも同じものが入る） */
function revisionFold(model: BuildingModel): HTMLElement | null {
  const prev = state.revisions?.[state.revisions.length - 1];
  if (!prev) return null;
  let grand: number | undefined;
  try {
    grand = estimateSummary()?.grand;
  } catch {
    grand = undefined;
  }
  const changes = diffPlans(prev, planSummary(model, state.pdfName ?? '今回', grand));
  const body = h('div', { class: 'check-rows diff' });
  if (!changes.length) body.appendChild(h('p', { class: 'hint', style: 'margin:6px 12px' }, '部屋・帖数・窓・階段・延床に変わりはありません。'));
  for (const c of changes) body.appendChild(h('div', { class: `check-row long ${c.delta != null && c.delta < 0 ? 'info' : 'ok'}` }, h('span', { class: 'ic' }, c.kind === 'cost' ? '￥' : c.delta == null ? '・' : c.delta > 0 ? '＋' : '－'), h('span', { class: 'lb' }, c.kind === 'cost' ? '概算' : c.kind === 'area' ? '延床' : c.level != null ? floorName(c.level) : '階'), h('span', { class: 'dt' }, c.text.replace(/^(地下)?\d階\s?/, ''))));
  const el = fold(`前回からの変更（${prev.name.replace(/\.pdf$/i, '')} → 今回）`, { open: changes.length > 0, meta: changes.length ? `${changes.length} 件` : '変更なし' }, h('p', { class: 'hint', style: 'margin:0 0 4px' }, '読み直す前のプランと比べた変更です。資料の「前回からの変更」のページと議事録に同じ内容が入ります。'), body, h('div', { class: 'btn-row' }, h('button', { class: 'btn xs ghost', onclick: () => { state.revisions = []; el.remove(); } }, '比較をやめる')));
  return el;
}

/** ご要望との照合: 要望の文章を貼ると、部屋・広さ・引き戸・近さ・向きなどを間取りと突き合わせる（結果は資料の「ご要望との照合」のページにも載る） */
/** 間取りの読み解き（設計意図・動線の意味）。読み取った部屋のつながりから、パントリー・洗濯・水まわり・帰宅・回遊・階段の意味を出す */
function intentFold(model: BuildingModel): HTMLElement | null {
  const items = readDesignIntents(model);
  if (!items.length) return null;
  const list = h(
    'div',
    { class: 'check-rows intents' },
    ...items.map((i) =>
      h(
        'div',
        { class: `check-row long ${i.kind === 'check' ? 'info' : 'ok'}` },
        h('span', { class: 'ic' }, i.kind === 'check' ? '⚠' : '✓'),
        h('span', { class: 'dt' }, h('b', null, i.title), h('br'), h('span', null, i.customer), h('br'), h('span', { style: 'color:#777' }, i.reason)),
      ),
    ),
  );
  const el = fold('間取りの読み解き（動線・設計の意図）', { meta: `${items.length} 件`, cls: 'intent-fold' }, h('p', { class: 'hint' }, '部屋のつながり（戸・開口・隣接）から読み取った「この間取りの考え方」です。資料の「暮らしの動線」のページにも載ります。違っていれば読み取り（壁・戸）が違っているので、方眼で直してください。'), list);
  return el;
}

function wishesFold(model: BuildingModel): HTMLElement {
  const list = h('div', { class: 'check-rows wishes' });
  const run = () => {
    clear(list);
    const text = state.wishes ?? '';
    if (!text.trim()) {
      list.appendChild(h('p', { class: 'hint', style: 'margin:6px 12px' }, 'ヒアリングシート・要望書の文章をそのまま貼ってください（1 行 1 要望でなくても構いません）。'));
      return;
    }
    const wishes = parseWishes(text);
    const narrow = woodCheck(model).filter((i) => i.id.startsWith('narrow-')).map((i) => i.title);
    const rs = checkWishes(model, wishes, { narrowIssues: narrow });
    const order: Record<WishResult['status'], number> = { ng: 0, check: 1, ok: 2, na: 3 };
    rs.sort((a, b) => order[a.status] - order[b.status]);
    for (const r of rs) {
      const cls = r.status === 'ng' ? 'ng' : r.status === 'check' ? 'info' : r.status === 'ok' ? 'ok' : 'na';
      list.appendChild(
        h(
          'div',
          { class: `check-row long ${cls}` },
          h('span', { class: 'ic' }, r.status === 'ng' ? '✖' : r.status === 'check' ? '⚠' : r.status === 'ok' ? '✓' : '…'),
          h('span', { class: 'lb' }, WISH_STATUS_LABEL[r.status]),
          h('span', { class: 'dt' }, h('b', null, r.wish.label), h('br'), r.evidence),
        ),
      );
    }
    const n = rs.filter((r) => r.status !== 'na').length;
    meta.textContent = n ? `${rs.filter((r) => r.status === 'ok').length}/${n} 叶っています` : '';
  };
  const meta = h('span');
  let timer = 0;
  const ta = h('textarea', {
    class: 'wishes-text',
    rows: 6,
    placeholder: '例）部屋数は、居間、食堂、和室、寝室、個人部屋 2 つ\n居間 6〜8 畳\n寝室とトイレは近くに／ドアは引き戸／台所は東側で朝日が入るように\n今のソファ 220×95 とダブルベッドを持ち込む',
    oninput: (e: Event) => {
      state.wishes = (e.target as HTMLTextAreaElement).value;
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 400);
    },
  }) as HTMLTextAreaElement;
  ta.value = state.wishes ?? '';
  // 体験リンクでお客様が書いたご要望を受け取る（体験リンクを作ってあるときだけ出す）
  const recv = state.coord.shareUrl
    ? h(
        'button',
        {
          class: 'btn sm',
          style: 'margin:0 0 6px',
          onclick: async (e: Event) => {
            const b = e.currentTarget as HTMLButtonElement;
            b.disabled = true;
            const r = await receiveCustomerInbox();
            b.disabled = false;
            ta.value = state.wishes ?? '';
            run();
            toast(inboxSummary(r), r ? 'ok' : 'info', 6000);
          },
        },
        '体験リンクからお客様のご要望を受け取る',
      )
    : null;
  // メモ・PDF のファイルから読み込む（文字の入った PDF・テキスト。スキャン・手書きの画像は文字を取り出せない）
  const fileIn = h('input', { type: 'file', accept: '.txt,.md,.csv,.pdf,text/plain,application/pdf', multiple: true, style: 'display:none' }) as HTMLInputElement;
  fileIn.addEventListener('change', async () => {
    const files = [...(fileIn.files ?? [])];
    fileIn.value = '';
    let added = 0;
    const empty: string[] = [];
    for (const f of files) {
      let text = '';
      try {
        text = /\.pdf$/i.test(f.name) ? await extractPdfText(new Uint8Array(await f.arrayBuffer())) : await f.text();
      } catch (e) {
        toast(`${f.name}: 読めませんでした（${(e as Error).message}）`, 'error', 6000);
        continue;
      }
      if (text.replace(/\s/g, '').length < 4) {
        empty.push(f.name);
        continue;
      }
      const block = `【${f.name}】\n${text.trim()}`;
      if ((state.wishes ?? '').includes(block)) continue;
      state.wishes = `${(state.wishes ?? '').trim()}${state.wishes?.trim() ? '\n\n' : ''}${block}`;
      added++;
    }
    ta.value = state.wishes ?? '';
    run();
    if (added) toast(`${added} 件のファイルの文章を入れました`, 'ok');
    if (empty.length) toast(`${empty.join('・')}: 文字が入っていない PDF（スキャン・手書き）のようです。文章を手で貼ってください`, 'info', 8000);
  });
  const fromFile = h('button', { class: 'btn sm', style: 'margin:0 6px 6px 0', onclick: () => fileIn.click() }, 'メモ・PDF から読み込む');
  const box = h('div', null, h('p', { class: 'hint', style: 'margin:0 0 6px' }, 'お客様の要望の文章を貼ると、部屋の有無・広さ・引き戸・部屋どうしの近さ・向き・階数・駐車台数を間取りと突き合わせます。結果は資料の「ご要望との照合」のページに入ります。'), h('div', null, fromFile, recv, fileIn), ta, list);
  const el = fold('ご要望との照合', { open: !!state.wishes, meta: '' }, box);
  const metaSlot = el.querySelector('summary .meta, summary span:last-child');
  if (metaSlot) metaSlot.appendChild(meta);
  run();
  return el;
}

/**
 * 読み取りの辞書（御社の図面の家具・設備の記号）: 修正画面で直した答えを覚え、過去の図面からまとめて学習し、
 * JSON で持ち運べる。初期辞書は御社の過去プランから同梱
 */
function dictCard(): HTMLElement {
  const body = h('div');
  const el = fold('読み取りの辞書（御社の図面の記号）', { open: false, meta: '', cls: 'dict-fold' }, body);
  const render = () => {
    clear(body);
    const dict = loadSymbolDict();
    const c = countDict(dict);
    el.setMeta(`学習 ${c.user + c.bulk} 件・初期 ${c.seed} 件`);
    const bulkInput = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, style: 'display:none' }) as HTMLInputElement;
    const jsonInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' }) as HTMLInputElement;
    bulkInput.addEventListener('change', async () => {
      const files = Array.from(bulkInput.files ?? []);
      if (!files.length) return;
      const pm = progressModal('過去の図面から記号を学習しています', false);
      let learned = 0;
      let plans = 0;
      try {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          pm.set(i / files.length, `${i + 1}/${files.length} ${f.name}`);
          try {
            const data = new Uint8Array(await f.arrayBuffer());
            (globalThis as { __symbolDict?: SymbolSignature[] }).__symbolDict = dict;
            const model = await parsePdfInBrowser(data, { name: f.name });
            if (!model.floors.length) continue;
            plans++;
            for (const fl of model.floors) {
              for (const cand of fl.symbolCandidates ?? []) {
                if (!cand.kind) continue;
                const room = fl.rooms.find((r) => r.id === cand.roomId);
                if (!room) continue;
                learnSymbol(dict, signatureOf(room.type, cand.w, cand.h, cand.inner), cand.kind, 'bulk');
                learned++;
              }
            }
          } catch (e) {
            console.warn('bulk learn failed', f.name, e);
          }
        }
        saveSymbolDict(dict);
        (globalThis as { __symbolDict?: SymbolSignature[] }).__symbolDict = dict;
        toast(`${plans} 図面から ${learned} 件の記号を覚えました（規則で決まらない候補に使います）`, 'ok', 6000);
      } finally {
        pm.close();
        render();
      }
    });
    jsonInput.addEventListener('change', async () => {
      const f = jsonInput.files?.[0];
      if (!f) return;
      try {
        const n = importDict(dict, await f.text());
        saveSymbolDict(dict);
        (globalThis as { __symbolDict?: SymbolSignature[] }).__symbolDict = dict;
        toast(`辞書を ${n} 件取り込みました`, 'ok');
      } catch (e) {
        toast(`取り込めませんでした: ${(e as Error).message}`, 'error');
      }
      render();
    });
    body.append(
      h('p', { class: 'hint', style: 'margin:0 0 8px' }, '図面の長方形（部屋の種類×大きさ×中の線）が何の家具・設備だったかを覚える辞書です。修正画面で家具を直すと自動で覚え、次の図面から同じ形を同じ家具として読みます。'),
      h(
        'ul',
        { class: 'dict-counts' },
        h('li', null, h('b', null, `${c.user} 件`), ' 修正画面で覚えた答え（規則より優先）'),
        h('li', null, h('b', null, `${c.bulk} 件`), ' 過去の図面から一括学習（規則で決まらない候補に使う）'),
        h('li', null, h('b', null, `${c.seed} 件`), ` 同梱の初期辞書（御社の過去プラン ${SEED_PLANS} 図面から）`),
      ),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:8px' },
        h('button', { class: 'btn sm', onclick: () => bulkInput.click() }, '過去の図面から一括学習（PDF を複数選択）'),
        h(
          'button',
          {
            class: 'btn sm',
            onclick: () => {
              const blob = new Blob([exportDict(dict)], { type: 'application/json' });
              const u = URL.createObjectURL(blob);
              download(u, 'madori-symbol-dict.json');
              setTimeout(() => URL.revokeObjectURL(u), 10000);
            },
          },
          '書き出し（JSON）',
        ),
        h('button', { class: 'btn sm', onclick: () => jsonInput.click() }, '取り込み（JSON）'),
        h(
          'button',
          {
            class: 'btn sm ghost',
            disabled: c.user + c.bulk === 0,
            onclick: () =>
              modal('学習した辞書を消しますか', h('p', null, `修正画面で覚えた ${c.user} 件と一括学習の ${c.bulk} 件を消します（同梱の初期辞書は残ります）。`), [
                {
                  label: '消す',
                  primary: true,
                  onClick: () => {
                    saveSymbolDict([]);
                    (globalThis as { __symbolDict?: SymbolSignature[] }).__symbolDict = loadSymbolDict();
                    toast('学習した辞書を消しました', 'ok');
                    render();
                  },
                },
                { label: 'やめる' },
              ]),
          },
          '学習を消す',
        ),
      ),
      bulkInput,
      jsonInput,
    );
  };
  render();
  return el;
}

/** 初期辞書の元になった図面の数（symbolDictSeed.ts のコメントと同じ） */
const SEED_PLANS = 23;
void SYMBOL_DICT_SEED;

/** この画面の URL から本番の MCP エンドポイントを出す（ローカル・file: のときは本番 URL） */
function mcpEndpoint(): string {
  const origin = typeof location !== 'undefined' && /^https?:/.test(location.protocol) && !/localhost|127\.0\.0\.1/.test(location.hostname) ? location.origin : 'https://madori-presentation.vercel.app';
  return `${origin}/api/mcp`;
}

/** Claude Code・Codex などの AI エージェントから、このツールを MCP で使うための接続カード */
function mcpCard(): HTMLElement {
  const url = mcpEndpoint();
  const cmd = (label: string, text: string) =>
    h(
      'div',
      { class: 'mcp-cmd' },
      h('span', { class: 'mcp-cmd-label' }, label),
      h('code', null, text),
      h(
        'button',
        {
          class: 'btn sm',
          onclick: () => {
            navigator.clipboard?.writeText(text).then(
              () => toast('コピーしました', 'ok', 1500),
              () => toast('コピーできませんでした。選択して Ctrl+C で写してください', 'error'),
            );
          },
        },
        'コピー',
      ),
    );
  const exportModel = () => {
    const model = state.model;
    if (!model) return;
    const blob = new Blob([JSON.stringify(model)], { type: 'application/json' });
    const u = URL.createObjectURL(blob);
    download(u, `${(state.name || model.name || 'madori').replace(/[\\/:*?"<>|]+/g, '_')}.model.json`);
    setTimeout(() => URL.revokeObjectURL(u), 10000);
  };
  return fold(
    'Claude Code・Codex との連携（MCP）',
    { open: false, meta: '接続コマンド', cls: 'mcp-fold' },
    h('p', { class: 'hint', style: 'margin:0 0 8px' }, 'このツールの図面読み取り・木造チェック・清書平面図（SVG）・DXF・概算見積・仕上げカタログを、Claude Code や Codex などの AI エージェントから MCP ツールとして呼べます。追加の設定は不要です。'),
    h('div', { class: 'mcp-group' }, h('b', null, 'この URL に接続する（どこからでも）')),
    cmd('Claude Code', `claude mcp add --transport http madori ${url}`),
    cmd('Codex CLI', `codex mcp add madori --url ${url}`),
    cmd('config.toml', `[mcp_servers.madori]\nurl = "${url}"`),
    h('div', { class: 'mcp-group' }, h('b', null, 'リポジトリのフォルダで動かす（Node.js だけで動く）')),
    cmd('Claude Code', 'claude mcp add madori -- node scripts/mcp-server.mjs'),
    cmd('Codex CLI', 'codex mcp add madori -- node scripts/mcp-server.mjs'),
    h('p', { class: 'hint', style: 'margin:8px 0 0' }, 'ツール: parse_floor_plan（PDF/DXF → 間取り）・wood_check・floor_plan_svg・export_dxf・estimate・catalog・get_model。リポジトリで動かす版には render_views（3D パースを画像で返す。Chrome が必要）もあります。URL 接続では PDF は base64 か pdf_url で渡します（4.5 MB まで）。'),
    state.model
      ? h(
          'div',
          { class: 'btn-row', style: 'margin-top:8px' },
          h('button', { class: 'btn sm', onclick: exportModel }, '読み取った間取りを JSON で書き出す'),
          h('span', { class: 'hint', style: 'align-self:center' }, 'MCP の model として渡せます'),
        )
      : null,
  );
}

const PLAN_SIDE_LABEL: Record<PlanSide, string> = { top: '図面の上', right: '図面の右', bottom: '図面の下', left: '図面の左' };

/** 図面の辺 → 方位（北・南東など） */
function sideCompass(side: PlanSide, northDeg: number): string {
  const v = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] }[side];
  const a = (northDeg * Math.PI) / 180;
  const n = [Math.sin(a), -Math.cos(a)];
  const e = [Math.cos(a), Math.sin(a)];
  const deg = ((Math.atan2(v[0] * e[0] + v[1] * e[1], v[0] * n[0] + v[1] * n[1]) * 180) / Math.PI + 360) % 360;
  return ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(deg / 45) % 8];
}

/** 接道（道路に面する側）と敷地の確認・修正 */
function roadSection(model: NonNullable<typeof state.model>, redraw: () => void): HTMLElement {
  const box = h('div');
  const render = () => {
    clear(box);
    const site = model.site;
    const roads = site?.roads ?? [];
    const sides: PlanSide[] = ['top', 'right', 'bottom', 'left'];
    const detected = roads.filter((r) => r.source !== 'manual');
    const summary = roads.length
      ? roads.map((r) => `${sideCompass(r.side, model.northAngleDeg)}側（${PLAN_SIDE_LABEL[r.side]}）${r.widthMm ? `・幅員${(r.widthMm / 1000).toFixed(1)}m` : ''}`).join('／')
      : '図面に道路の表記が見つかりませんでした。玄関の向きを道路側として扱っています';
    const inferred = detected.filter((r) => r.source === 'inferred');
    const src = inferred.length && inferred.length === detected.length
      ? `道路の文字は無く、${inferred.map((r) => r.label).filter(Boolean).join('・')}から推定`
      : detected.length ? `図面の「${detected.map((r) => r.label).filter(Boolean).join('」「')}」から読み取り` : roads.length ? '手動で設定' : '';
    const nb = site ? Object.keys(site.bounds).length : 0;
    // 敷地の大きさ（建物の外形との比）と、作り直し・使わない
    const sz = siteSize(site);
    const bpts = model.floors.flatMap((f) => f.outline.flat());
    const bw = bpts.length ? Math.max(...bpts.map((p) => p.x)) - Math.min(...bpts.map((p) => p.x)) : 0;
    const bh = bpts.length ? Math.max(...bpts.map((p) => p.y)) - Math.min(...bpts.map((p) => p.y)) : 0;
    const ratio = sz && bw && bh ? Math.max(sz.w / bw, sz.h / bh) : 0;
    const marginRoad = h('input', { type: 'number', step: 0.5, min: 0.5, max: 20, value: 6, style: 'width:64px' }) as HTMLInputElement;
    const marginOther = h('input', { type: 'number', step: 0.5, min: 0.3, max: 20, value: 1.5, style: 'width:64px' }) as HTMLInputElement;
    const apply = (msg: string) => {
      emit('model');
      redraw();
      render();
      toast(msg, 'ok', 3000);
    };
    const siteBox = h(
      'div',
      { style: 'margin-top:6px' },
      sz
        ? h('div', { style: 'font-size:13px;line-height:1.8' }, h('b', null, '敷地：'), `${(sz.w / 1000).toFixed(1)} × ${(sz.h / 1000).toFixed(1)} m（約 ${sz.areaM2.toFixed(1)} ㎡・${(sz.areaM2 / 3.30579).toFixed(1)} 坪）`, bw ? `／建物の外形 ${(bw / 1000).toFixed(1)} × ${(bh / 1000).toFixed(1)} m` : '', ratio >= 3 ? h('span', { style: 'color:#b4621e' }, `　建物の ${ratio.toFixed(1)} 倍と広めです。図面と違えば作り直してください`) : null)
        : h('div', { class: 'hint', style: 'margin:0' }, site?.warning ?? '敷地の形は読めていません（標準の余白: 道路側 6m・ほか 1.6〜2.2m で作っています）'),
      h(
        'div',
        { class: 'btn-row', style: 'align-items:center;gap:6px;flex-wrap:wrap' },
        h('span', { class: 'hint', style: 'margin:0' }, '道路側'),
        marginRoad,
        h('span', { class: 'hint', style: 'margin:0' }, 'm・ほかの辺'),
        marginOther,
        h('span', { class: 'hint', style: 'margin:0' }, 'm'),
        h(
          'button',
          {
            class: 'btn sm',
            title: '建物の外形（全階）の周りに、道路側とほかの辺の余白で長方形の敷地を作り直します',
            onclick: () => {
              const r = parseFloat(marginRoad.value);
              const o = parseFloat(marginOther.value);
              if (!siteAroundBuilding(model, (Number.isFinite(r) ? r : 6) * 1000, (Number.isFinite(o) ? o : 1.5) * 1000)) {
                toast('建物の外形が無いので作れません');
                return;
              }
              apply('建物の周りに敷地を作り直しました');
            },
          },
          '建物の周りに作り直す',
        ),
        sz
          ? h(
              'button',
              {
                class: 'btn sm ghost',
                title: '図面から読んだ敷地境界線を使わず、標準の余白にします（道路の向き・幅員は残します）',
                onclick: () => {
                  if (!model.site) return;
                  clearSiteLines(model.site);
                  apply('図面の敷地線を使わないようにしました（標準の余白）');
                },
              },
              '図面の敷地線を使わない',
            )
          : null,
      ),
      h('p', { class: 'hint' }, '敷地の角は「図面で見る → 方眼」の 1 階で、緑の丸をドラッグして直せます（Shift で隣の角とそろえる）。'),
    );
    const parts: (HTMLElement | null)[] = [
      h('div', { style: 'font-size:13px;line-height:1.8' }, h('b', null, '道路：'), summary),
      src ? h('div', { class: 'hint', style: 'margin:0' }, src) : null,
      h('div', { class: 'field-label', style: 'margin-top:8px' }, '道路に面している側（角地は複数選択）'),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:0' },
        sides.map((sd) => {
          const on = roads.some((r) => r.side === sd);
          return h(
            'button',
            {
              class: `btn sm ${on ? 'dark' : ''}`,
              onclick: () => {
                const s0 = (model.site ??= { roads: [], bounds: {} });
                if (on) s0.roads = s0.roads.filter((r) => r.side !== sd);
                else s0.roads.push({ side: sd, source: 'manual', widthMm: s0.roads[0]?.widthMm });
                emit('model');
                redraw();
                render();
              },
            },
            `${sideCompass(sd, model.northAngleDeg)}（${PLAN_SIDE_LABEL[sd].replace('図面の', '')}）`,
          );
        }),
      ),
      roads.length
        ? field(
            '道路幅員 (m)',
            h('input', {
              type: 'number',
              step: 0.5,
              min: 2,
              max: 30,
              value: roads[0].widthMm ? roads[0].widthMm / 1000 : '',
              placeholder: '例: 4.0',
              onchange: (e: Event) => {
                const v = parseFloat((e.target as HTMLInputElement).value);
                for (const r of roads) r.widthMm = Number.isFinite(v) ? v * 1000 : undefined;
                emit('model');
                redraw();
                render();
              },
            }),
          )
        : null,
      h(
        'div',
        { style: 'font-size:12.5px;color:#5b6068;line-height:1.8' },
        `敷地境界線：${nb ? `${nb}辺を図面から読み取り` : site?.warning ? '図面の敷地線は使っていません' : '図面から読み取れなかったため標準の余白で作成'}${site?.areaM2 ? `／敷地面積 ${site.areaM2.toFixed(2)}㎡（${(site.areaM2 / 3.30579).toFixed(1)}坪）` : ''}`,
      ),
      siteBox,
      h('p', { class: 'hint' }, '道路側に駐車スペース・アプローチを配置し、「道路側から見た外観パース」を作成します。'),
      // 敷地と道路・隣地の高低差（パースの擁壁・階段、日照の隣家の足元に効く）
      siteLevelsPanel(model, {
        onChange: () => {
          emit('model');
          redraw();
        },
        estimateHint: '建設地（日照のステップで住所を決める）が分かると、国土地理院の標高から高低差を推定できます（日照のステップの「敷地と道路の高低差」）。',
      }),
    ];
    box.append(...parts.filter((x): x is HTMLElement => !!x));
  };
  render();
  const roads = model.site?.roads ?? [];
  const lvLines = levelsSummary(model.siteLevels, model.northAngleDeg);
  return fold('接道・敷地', { meta: [roads.length ? `道路 ${roads.length} 面` : '', lvLines.length ? `高低差あり` : ''].filter(Boolean).join('・') }, box);
}

/** 図面読込の結果画面で開いている方眼の修正（ステップを離れるときに外す） */
let resultCleanup: (() => void) | null = null;

function renderResult(ctx: StepCtx) {
  document.body.classList.remove('cover', 'cover-settings');
  const model = state.model!;
  const view = h('div', { class: 'plan-view' });
  // 図面は拡大縮小できる入れ物に入れる（Ctrl＋ホイール・ピンチ・右下の ＋ －）。バーはステージに置くので先に付けておく
  ctx.stage.appendChild(view);
  const zp = zoomPane(view);
  const sheets = zp.content;
  // 木造チェックの「図面で見る」で赤表示する項目（state.plans には入れない: 資料・図面出力には載せない）
  let shownIssue: WoodIssue | null = null;
  let plansStale = false;
  const drawPlans = () => {
    plansStale = false;
    clear(sheets);
    // 確認表示は設計図書らしく: 方眼紙の背景（通り芯の格子）に、御社の表記（黒塗りの壁・JIS の建具記号）
    state.plans = model.floors.map((f) => ({ level: f.level, svg: floorPlanSvg(model, f, { paper: 'grid' }) }));
    state.sheets = [];
    if (shownIssue) {
      sheets.appendChild(
        h(
          'div',
          { class: 'plan-marks-banner' },
          h('span', null, h('b', null, '赤表示: '), shownIssue.title),
          h(
            'button',
            {
              class: 'btn sm',
              onclick: () => {
                shownIssue = null;
                drawPlans();
              },
            },
            '表示を消す',
          ),
        ),
      );
    }
    for (const f of model.floors) {
      const mk = shownIssue?.marks?.filter((x) => x.level === f.level) ?? [];
      const svg = mk.length ? floorPlanSvg(model, f, { marks: mk, paper: 'grid' }) : state.plans.find((p) => p.level === f.level)!.svg;
      sheets.appendChild(h('div', { class: `sheet level-${f.level} ${mk.length ? 'marked' : ''}`, html: svg }));
    }
  };
  /** 図面で見ている間だけ描き直す（方眼で直している間は、離れるときにまとめて作る） */
  const redrawPlans = () => {
    if (mode === 'sheet') drawPlans();
    else plansStale = true;
  };

  // 表示: 方眼の上でそのまま直す（既定）／仕上がりの図面で見る
  let mode: 'edit' | 'sheet' = 'edit';
  /** 印の「合っている」で一緒に確認済みにした一覧のキー（「消した印を戻す」で戻す） */
  const markedTodos = new Map<string, string[]>();
  resultCleanup?.();
  const editor = openPlanEditor(ctx.stage, model, () => {}, state.pdfName ?? '', {
    embedded: true,
    onCommit: () => {
      plansStale = true;
      emit('model');
      refreshSummary();
    },
    // 平面図の印の「合っている」: 同じ所のことを言っている一覧の 1 件も、確認した所に移す
    onConfirm: (d, on) => {
      const c = { ...(model.confirmed ?? {}) };
      for (const k of on ? todoKeysOf(d, readingTodo(model).todos) : markedTodos.get(d.key) ?? []) {
        if (on) {
          c[k] = c[d.key];
          markedTodos.set(d.key, [...(markedTodos.get(d.key) ?? []), k]);
        } else delete c[k];
      }
      if (!on) markedTodos.delete(d.key);
      model.confirmed = c;
      refreshSummary();
    },
  });
  resultCleanup = () => {
    editor.destroy();
    if (plansStale && state.model === model) state.plans = model.floors.map((f) => ({ level: f.level, svg: floorPlanSvg(model, f) }));
    resultCleanup = null;
  };
  view.hidden = true;
  const modeSeg = h('div', { class: 'segmented imp-mode' });
  const setMode = (m: 'edit' | 'sheet') => {
    mode = m;
    editor.el.hidden = m !== 'edit';
    view.hidden = m !== 'sheet';
    if (m === 'sheet') drawPlans();
    clear(modeSeg);
    for (const [v, l] of [['edit', '方眼で直す'], ['sheet', '図面で見る']] as const) modeSeg.appendChild(h('button', { class: v === mode ? 'on' : '', onclick: () => setMode(v) }, l));
  };
  setMode('edit');
  const showMarks = (issue: WoodIssue | null) => {
    shownIssue = issue;
    setMode('sheet');
    const lv = issue?.marks?.[0]?.level;
    if (lv != null) view.querySelector(`.sheet.level-${lv}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const openEditor = () => setMode('edit');
  // 「方眼でこの場所を開く」: その階を出し、その場所を大きくして枠を光らせる。スマホ幅では方眼が上にあるので、見える所まで戻す
  const focusAt = (level: number | undefined, rects: MarkRect[] | undefined) => {
    setMode('edit');
    if (level != null) {
      if (rects?.length) editor.focusAt(level, rects);
      else editor.showLevel(level);
    }
    ctx.stage.scrollIntoView({ block: 'nearest' });
  };

  const rep = model.report;
  const scaleLabel = rep.scaleDenominator ? `1/${rep.scaleDenominator}` : `約1/${Math.round(rep.mmPerPt / 0.3528)}`;
  const srcLabel: Record<string, string> = { dimension: '寸法線から判定', text: '縮尺表記から判定', area: '帖数から推定', module: '壁の間隔から推定', default: '既定値', manual: '手動指定', elevation: '立面図の建物の幅から補正' };

  // 要点（直すたびに更新）: 階・部屋・窓とドア・延床と、読み取りチェック
  const summary = h('div', { class: 'imp-summary' });
  const checkHost = h('div');
  // 使った図面と、精度を上げる次の一手（立面図・3D データ・DXF の入れ口は下の「補助データ」で作るので、あとで中身を入れる）
  const guideHost = h('div');
  const recordFold = readingRecordFold(model);
  function refreshSummary() {
    recordFold.refresh();
    const rooms = model.floors.reduce((s, f) => s + f.rooms.length, 0);
    const openings = model.floors.reduce((s, f) => s + f.openings.length, 0);
    // 延床: 図面の面積表が読めていればその値、無ければ形から数えた値（吹抜・屋外は入れない。core/floorArea.ts）
    const area = floorAreaSummary(model);
    clear(summary);
    summary.append(
      h('b', null, `${floorCountLabel(model)}・${rooms}部屋・窓とドア ${openings}`),
      h('span', null, `${totalAreaLine(area)}／縮尺 ${scaleLabel}／${moduleLabel(model).replace(/（.*$/, '')}`),
    );
    clear(checkHost);
    checkHost.append(
      checkCard(
        model,
        openEditor,
        () => {
          northFold.open = true;
          northInput?.focus();
        },
        (msg = '読み取りを修正しました') => {
          emit('model');
          toast(msg, 'ok');
          ctx.app.go('import');
        },
        showMarks,
        (level) => {
          setMode('edit');
          editor.showLevel(level);
        },
        focusAt,
      ),
    );
  }

  const side = ctx.side;
  side.append(
    h('h2', null, '図面の解析結果'),
    summary,
    modeSeg,
    h('p', { class: 'hint imp-hint' }, '方眼の上でそのまま直せます（壁・窓・戸・部屋名・家具・階段・柱）。部屋名や用途は、名前をクリック。'),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn primary block', onclick: () => ctx.app.go('design') }, '3D パースを作成する →')),
    // パースと日照だけのツールでは、資料の画面が無いので出さない
    ...(!showsDeck() ? [] : [h(
      'div',
      { class: 'btn-row', style: 'margin-top:0' },
      h(
        'button',
        {
          class: 'btn block',
          title: '3D を立ち上げ、外観・内観のカット、図面シート、提案資料までを一気に作って資料の画面を開きます（高品質描画。写真品質は資料の画面で後から掛けられます）',
          onclick: () => {
            state.autoRun = 'draft';
            ctx.app.go('present');
          },
        },
        '提案一式をまとめて作る（パース・図面・資料）',
      ),
    )]),
    checkHost,
    guideHost,
  );
  if (rep.warnings.length)
    side.append(
      fold(
        '読み取りのメモ',
        { meta: `${groupNotes(rep.warnings).length} 件` },
        h('div', { style: 'font-size:12.5px;color:#5b6068;line-height:1.8' }, `縮尺 ${scaleLabel}（${srcLabel[rep.scaleSource]}）／壁厚 ${rep.wallThicknesses.slice(0, 4).join('・')}mm`),
        ...groupNotes(rep.warnings).map((g) =>
          h(
            'div',
            { class: `memo-line${g.ask ? ' ask' : ''}` },
            g.items.length > 1 ? h('details', null, h('summary', null, `${g.text}（ほか同じもの ${g.items.length - 1} 件）`), ...g.items.slice(1).map((t) => h('div', null, t))) : g.text,
            g.level != null ? h('button', { class: 'btn sm ghost', onclick: () => focusAt(g.level, undefined) }, `${floorName(g.level)}を方眼で開く`) : null,
          ),
        ),
      ),
    );

  // 方位
  const northVal = h('span', null, `${model.northAngleDeg}°`);
  let northInput: HTMLInputElement | null = null;
  const northFold = fold(
      '方位・高さ',
      { meta: `真北 ${model.northAngleDeg}°・1階床 GL+${groundFloorOf(model)?.elevation ?? 500}` },
      field(
        '真北の向き（図面の上から時計回り）',
        (northInput = h('input', {
          type: 'range',
          min: -180,
          max: 180,
          step: 1,
          value: model.northAngleDeg,
          oninput: (e: Event) => {
            model.northAngleDeg = +(e.target as HTMLInputElement).value;
            model.northSet = true;
            northVal.textContent = `${model.northAngleDeg}°`;
          },
          onchange: () => {
            emit('model');
            redrawPlans();
          },
        }) as HTMLInputElement),
      ),
      northVal,
      // 道路に面する辺（図面に書かれていない・違うときは手で指定。外観パース・外構・日照の道路側に使う）
      (() => {
        const cur = model.site?.roads.find((r) => r.source === 'manual')?.side ?? (model.site?.roads.length ? 'auto' : 'auto');
        const read = model.site?.roads.filter((r) => r.source !== 'manual') ?? [];
        const lbl = read.length ? `図面から: ${read.map((r) => PLAN_SIDE_LABEL[r.side].replace('図面の', '')).join('・')}` : '図面から読み取れませんでした（玄関の向きで仮に決めます）';
        return h(
          'div',
          { class: 'field', style: 'margin-top:10px' },
          h('span', { class: 'field-label' }, '道路に面する辺（手で指定）'),
          segmented<'auto' | 'top' | 'bottom' | 'left' | 'right'>(
            [
              { value: 'auto', label: '自動' },
              { value: 'top', label: '上' },
              { value: 'bottom', label: '下' },
              { value: 'left', label: '左' },
              { value: 'right', label: '右' },
            ],
            cur as 'auto' | 'top' | 'bottom' | 'left' | 'right',
            (val) => {
              if (!model.site) model.site = { roads: [], bounds: {} };
              model.site.roads = model.site.roads.filter((r) => r.source !== 'manual');
              if (val !== 'auto') model.site.roads.unshift({ side: val, source: 'manual', label: '手入力' });
              emit('model');
              redrawPlans();
            },
          ),
          h('span', { class: 'hint' }, lbl),
        );
      })(),
      h(
        'div',
        { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px' },
        field('1階床高 (mm)', numInput(groundFloorOf(model)?.elevation ?? 500, (v) => {
          let e = v;
          for (const f of model.floors) {
            if (isBasementLevel(f.level)) continue;
            f.elevation = e;
            e += f.height;
          }
          settleBasement(model, v);
          emit('model');
        })),
        field('階高 (mm)', numInput(groundFloorOf(model)?.height ?? 2900, (v) => {
          const e0 = groundFloorOf(model)?.elevation ?? 500;
          let e = e0;
          for (const f of model.floors) {
            if (isBasementLevel(f.level)) continue;
            f.height = v;
            f.elevation = e;
            e += v;
          }
          settleBasement(model, e0);
          emit('model');
        })),
        field('天井高 (mm)', numInput(groundFloorOf(model)?.ceilingHeight ?? 2400, (v) => {
          for (const f of model.floors) if (!isBasementLevel(f.level)) f.ceilingHeight = v;
          emit('model');
        })),
      ),
      // 地下階のある建物だけ: 地下の階高（1 階の床から、この高さだけ下が地下の床）。平面図には書かれていないので、断面図の値を入れてもらう
      hasBasement(model)
        ? h(
            'div',
            { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:8px' },
            field('地下の階高 (mm)', numInput(model.floors.find((f) => f.level === 0)?.height ?? 2900, (v) => {
              if (!(v >= 1800)) return;
              for (const f of model.floors) if (isBasementLevel(f.level)) f.height = v;
              settleBasement(model, groundFloorOf(model)?.elevation ?? 500);
              emit('model');
            })),
            field('地下の天井高 (mm)', numInput(model.floors.find((f) => f.level === 0)?.ceilingHeight ?? 2400, (v) => {
              for (const f of model.floors) if (isBasementLevel(f.level)) f.ceilingHeight = v;
              emit('model');
            })),
          )
        : null,
  );
  side.append(northFold);

  // 接道・敷地
  side.append(roadSection(model, redrawPlans));
  const diffBox = FEATURES.meetingDocs ? revisionFold(model) : null;
  if (diffBox) side.append(diffBox);
  const studyBox = siteStudyFold(model);
  if (studyBox) side.append(studyBox);
  side.append(wishesFold(model));
  const intentBox = intentFold(model);
  if (intentBox) side.append(intentBox);

  // 再読み込み
  const scaleSel = h(
    'select',
    null,
    h('option', { value: '' }, '自動判定'),
    [30, 50, 100, 150, 200].map((n) => h('option', { value: n, selected: rep.scaleDenominator === n && rep.scaleSource === 'manual' }, `1/${n}`)),
  ) as HTMLSelectElement;
  const curModule: ModuleMode = lastPdf?.moduleMode ?? 'auto';
  const moduleSel = h(
    'select',
    null,
    (
      [
        ['auto', '自動判定（尺／メーター）'],
        ['shaku', '尺モジュール 910'],
        ['meter', 'メーターモジュール 1000'],
        ['none', '図面の寸法のまま'],
      ] as [ModuleMode, string][]
    ).map(([v, l]) => h('option', { value: v, selected: v === curModule }, l)),
  ) as HTMLSelectElement;
  const ext3dIn = h('input', { type: 'file', accept: ACCEPT_EXT.map((e) => '.' + e).join(','), style: 'display:none' }) as HTMLInputElement;
  ext3dIn.addEventListener('change', async () => {
    const f = ext3dIn.files?.[0];
    ext3dIn.value = '';
    if (!f) return;
    // 方眼の修正を先に間取りへ入れてから測る
    resultCleanup?.();
    await heightsFrom3dFile(ctx, f);
    void ctx.app.go('import');
  });
  const kindHint = h('span', { class: 'hint' }, DRAWING_KINDS.find((k) => k.id === (lastPdf?.drawing ?? 'auto'))?.hint ?? '');
  const kindSel = h(
    'select',
    {
      onchange: (e: Event) => {
        const k = DRAWING_KINDS.find((x) => x.id === (e.target as HTMLSelectElement).value);
        if (!k) return;
        kindHint.textContent = k.hint;
        if (k.preset.scale) scaleSel.value = String(k.preset.scale);
        if (k.preset.module) moduleSel.value = k.preset.module;
      },
    },
    ...DRAWING_KINDS.map((k) => h('option', { value: k.id, selected: k.id === (lastPdf?.drawing ?? 'auto') }, k.label)),
  ) as HTMLSelectElement;
  // 補助データ: 立面図の PDF（別ファイル）・設計の 3D データ（3DS）。平面図だけでは分からない高さ・屋根を正確にする
  const elevIn = h('input', { type: 'file', class: 'elev-pdf-input', accept: 'application/pdf,.pdf', style: 'display:none' }) as HTMLInputElement;
  elevIn.addEventListener('change', async () => {
    const f = elevIn.files?.[0];
    elevIn.value = '';
    if (!f) return;
    resultCleanup?.();
    await heightsFromElevationPdf(f);
    void ctx.app.go('import');
  });
  // 足りない階の PDF を足して、今の図面と一緒に読み直す
  const addIn = h('input', { type: 'file', class: 'plan-add-input', multiple: true, accept: 'application/pdf,.pdf', style: 'display:none' }) as HTMLInputElement;
  addIn.addEventListener('change', async () => {
    const fs = [...(addIn.files ?? [])];
    addIn.value = '';
    if (!fs.length || lastPdf?.kind !== 'pdf') return;
    resultCleanup?.();
    const all = [...lastPdf.files.filter((x) => !fs.some((f) => f.name === x.name)), ...(await Promise.all(fs.map(planFile)))];
    await loadPdf(ctx, all, planName(all), undefined, 'pdf', lastPdf.moduleMode ?? 'auto', lastPdf.drawing ?? 'auto');
  });
  addPlanPdf = lastPdf?.kind === 'pdf' ? () => addIn.click() : null;
  // DXF（線のデータ）で読み直す
  const dxfIn = h('input', { type: 'file', accept: '.dxf', style: 'display:none' }) as HTMLInputElement;
  dxfIn.addEventListener('change', async () => {
    const f = dxfIn.files?.[0];
    dxfIn.value = '';
    if (!f) return;
    resultCleanup?.();
    await loadPdf(ctx, [await planFile(f)], f.name, undefined, 'dxf', lastPdf?.moduleMode ?? 'auto');
  });
  // こだわりの参考資料: 階段などに「この仕様・この写真のように」を添える（3D とパースの仕上げに反映）
  const focusBody = h('div');
  const focusFold = fold('こだわりの参考資料（仕様・画像）', { meta: focusNotes().length ? `${focusNotes().length} 件` : '' }, focusBody);
  const renderFocus = () => {
    clear(focusBody);
    focusFold.setMeta(focusNotes().length ? `${focusNotes().length} 件` : '');
    focusBody.append(
      focusChips((editId) => openFocusDialog({ editId, onClose: renderFocus })),
      h('div', { class: 'btn-row', style: 'margin-top:0' }, h('button', { class: 'btn sm', title: '階段・キッチン・外観などに、参考画像・ひとこと・仕様（階段のつくり・手すり・段数）を添えます', onclick: () => openFocusDialog({ onClose: renderFocus }) }, focusNotes().length ? '参考資料を足す・直す' : '参考資料を添える')),
      h('p', { class: 'hint' }, '階段のつくり・手すり・段数は 3D と図面に、どの部位もパースの仕上げ（カット集・AI 仕上げ）の説明文と同梱の参考画像に反映します。3D で階段を選んで添えることもできます。'),
    );
  };
  renderFocus();
  onFocusChange(focusBody, renderFocus);
  // 図面のメモ（設計士の書き込み）を読めたら、いちばん上で知らせる: こだわりに取り込むと 3D と仕上げの説明文に効く
  const memoCard = h('div');
  const renderMemoCard = () => {
    clear(memoCard);
    const pend = pendingMemoIntents();
    if (!pend.length) return;
    const act = pend.filter((it) => it.actionable).length;
    const short = (t: string) => `${t.slice(0, 16)}${t.length > 16 ? '…' : ''}`;
    memoCard.append(
      h(
        'div',
        { class: 'src-card memo-card' },
        h('div', null, h('b', null, `図面のメモ ${pend.length} 件を読みました`), h('span', { class: 'hint keep' }, `　設計士の書き込みです。${act ? `うち ${act} 件は 3D に反映できます。` : 'パースの仕上げの説明文に入れられます。'}`)),
        h('div', { class: 'memo-quotes' }, ...pend.slice(0, 3).map((it) => h('span', null, `「${short(it.text)}」`)), pend.length > 3 ? h('small', null, `ほか ${pend.length - 3} 件`) : null),
        h('div', { class: 'btn-row', style: 'margin-top:0' }, h('button', { class: 'btn sm', title: 'メモを 1 件ずつ確かめて、こだわりの参考資料に取り込みます（見送ることもできます）', onclick: () => openFocusDialog({ onClose: () => { renderMemoCard(); renderFocus(); } }) }, 'こだわりに取り込む')),
      ),
    );
  };
  renderMemoCard();
  onFocusChange(memoCard, renderMemoCard);
  guideHost.append(
    memoCard,
    sourcesCard(model, {
      addElevation: () => elevIn.click(),
      add3d: () => ext3dIn.click(),
      addDxf: () => dxfIn.click(),
      openCoord: () => ctx.app.go('coord'),
    }),
    dxfIn,
  );
  side.append(
    fold(
      '補助データ（読み取りの精度を上げる）',
      { open: !model.heights },
      h('p', { class: 'hint keep', style: 'margin:0 0 6px' }, h('b', null, '高さの出どころ: '), heightsSourceLabel(model)),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:0' },
        h('button', { class: 'btn sm', title: '平面図と別ファイルの立面図 PDF から、1 階床・階高・屋根勾配・窓の高さ・外部仕上表を読みます（上下階のずれを確かめ、平面図で読めなかった窓を足し、立面図に無い窓を知らせます）', onclick: () => elevIn.click() }, '立面図の PDF を足す'),
        elevIn,
        h('button', { class: 'btn sm', title: 'ARCHITREND の 3DS など。床・窓の腰高と高さ・窓の幅と位置・屋根を 3D のとおりに直し、上の階の重ね位置を窓の並びで確かめます（3D にガラスの無い窓も知らせます）', onclick: () => ext3dIn.click() }, '3D データ（3DS）で高さを合わせる'),
        ext3dIn,
      ),
      h('p', { class: 'hint' }, '平面図と立面図が 1 つの PDF なら、立面図の高さ（1 階床・階高・最高高さ・屋根勾配）・窓の高さ・屋根の形（片流れの向き・切妻・寄棟）・外部仕上表は最初から読んでいます。別ファイルのときはここで足してください。ARCHITREND ZERO なら 3DS の書き出しがいちばん正確で、窓の幅と位置・上の階の重ね位置・込み入った屋根の形まで 3D のとおりになります。平面図だけでは決められない所（床までの FIX か腰窓か・半間ずれても壁が重なる 2 階の位置）が、どちらかがあれば決まります。'),
    ),
    focusFold,
    fold(
      '読み込みのやり直し・保存',
      {},
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, '図面の種類（読み取りのパターン）'), kindSel, kindHint),
      field('縮尺を指定して再解析', scaleSel, '縮尺がずれている場合に指定してください'),
      field('木造モジュール', moduleSel, '壁芯を 455（尺）／500（メーター）の格子にそろえます。自動で判定できない図面は指定してください'),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn sm', disabled: !lastPdf, onclick: () => lastPdf && loadPdf(ctx, lastPdf.files, lastPdf.name, scaleSel.value ? +scaleSel.value : undefined, lastPdf.kind, moduleSel.value as ModuleMode, kindSel.value as DrawingKind) }, '再解析'),
        h('button', { class: 'btn sm', disabled: lastPdf?.kind !== 'pdf', title: '階ごとに分かれた PDF・立面図の PDF を足して、今の図面と一緒に読み直します（方眼で直した所は、読み直した図面に置き換わります）', onclick: () => addPlanPdf?.() }, '平面図の PDF を足す'),
        addIn,
        h('button', { class: 'btn sm', title: '図面の読み取り結果・修正・テイスト・建設地をファイルに保存（Ctrl+S）', onclick: () => void saveProjectFile() }, 'プロジェクトを保存'),
        h('button', { class: 'btn sm ghost', title: '読み取り精度の評価用に、自動の読み取り結果と、直した正解の間取りを1つのファイルに保存します', onclick: () => editor.saveTruth() }, '評価用に保存'),
      ),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:6px' },
        h('button', { class: 'btn sm ghost', title: '次に読む図面との「前回からの変更」が出ます', onclick: () => { pendingRevision = summarizeCurrent(); state.model = null; emit('model'); ctx.app.go('import'); } }, '別の PDF を読み込む'),
      ),
    ),
    recordFold,
  );
  refreshSummary();
}

/**
 * 使った図面と、精度を上げる次の一手。
 * 使う人（設計士・コーディネーター）が「どのページの何を使ったか」「何を足せばもっと正確になるか」を 1 か所で分かるように。
 * - PDF の中身: ページごとの図面の種類と、読み取りに使ったこと
 * - 図面から合わせたもの: 立面図の高さ・窓の高さ・上下階の重ね位置・縮尺、外部仕上表
 * - 次の一手: 立面図（無いとき）・3D データ（3DS）・DXF（読み取りの点数が低いとき）を、効き目とボタンで
 */
function sourcesCard(model: BuildingModel, act: { addElevation: () => void; add3d: () => void; addDxf: () => void; openCoord: () => void }): HTMLElement {
  const rep = model.report;
  const pages = rep.pageMap ?? [];
  const hasElevPage = pages.some((p) => p.kind === 'elevation');
  const ew = rep.elevationWindows;
  const done: (string | HTMLElement)[] = [];
  const hs = model.heights;
  if (hs?.source === 'elevation') done.push(`立面図の寸法: ${describeElevationHeights({ storyHeights: hs.storyHeights ?? [], floor1: hs.floor1, maxHeight: hs.maxHeight, maxEave: hs.maxEave, roofPitch: hs.roofPitch })}`);
  if (hs?.source === '3d') done.push('設計の 3D データ: 床・窓・屋根の高さ');
  if (ew?.matched) done.push(`立面図の窓: ${ew.matched} か所の腰高・高さ（${ew.facades.join('・')}）${ew.added ? `・読めなかった窓 ${ew.added} か所を追加` : ''}`);
  if (rep.elevationRoof?.masses && model.roofPatches?.some((p) => p.source === 'elevation')) done.push(`立面図の屋根: ${rep.elevationRoof.summary}`);
  for (const sh of rep.floorShifts ?? []) {
    const d = [sh.dy ? `${sh.dy < 0 ? '北' : '南'}へ ${Math.abs(sh.dy)}mm` : '', sh.dx ? `${sh.dx > 0 ? '東' : '西'}へ ${Math.abs(sh.dx)}mm` : ''].filter(Boolean).join('・');
    done.push(`立面図で直した: ${floorName(sh.level)}の重ね位置（${d}）`);
  }
  if (rep.scaleSource === 'elevation') done.push(`立面図で直した: 平面図の縮尺（1/${rep.scaleDenominator ?? Math.round(rep.mmPerPt / 0.3528)}）`);
  if (rep.finishTable?.length) {
    const ft = finishesFromTable(rep.finishTable);
    if (ft.applied.length) done.push(h('span', null, `外部仕上表: ${ft.applied.join('・')}を仕上げに反映 `, FEATURES.coordStep ? h('button', { class: 'btn sm ghost', onclick: act.openCoord }, 'コーデで見る') : null));
  }
  // 次の一手
  const next: HTMLElement[] = [];
  const item = (title: string, why: string, btn: string, fn: () => void) =>
    h('div', { class: 'src-next' }, h('div', null, h('b', null, title), h('span', { class: 'hint keep' }, why)), h('button', { class: 'btn sm', onclick: fn }, btn));
  if (!hasElevPage && hs?.source !== 'elevation' && hs?.source !== '3d')
    next.push(item('立面図を足す', '窓の高さ・床の高さ・屋根の形（片流れの向き・切妻・寄棟）と勾配が図面どおりになり、上下階の重ね位置のずれや縮尺の間違いも立面図で見つけて直します。外部仕上表があれば外観の仕上げも。', '立面図の PDF を足す', act.addElevation));
  if (hs?.source !== '3d') {
    // 屋根を手で直してある家（図面から読んだ掛け方は数えない）
    const complex = model.floors.length >= 3 || model.floors.some((f) => f.rooms.some((r) => r.floorOffset)) || (model.roofPatches ?? []).some((p) => !p.source);
    next.push(item('3D データ（ARCHITREND の 3DS）', `${complex ? 'この家は形が込み入っているので、' : ''}屋根の形・窓の高さまで設計どおりの外観になります（ZERO の 3D 画面から 3DS で書き出したファイル）。`, '3DS を入れる', act.add3d));
  }
  let score: number | null = null;
  try {
    score = Math.round(readingScore(model).score);
  } catch {
    score = null;
  }
  if (score != null && score < 80 && !/\.dxf$/i.test(state.pdfName ?? ''))
    next.push(item('DXF で読み直す', `読み取りの点数が ${score} 点です。ARCHITREND の図面を DXF で書き出して読み込むと、壁・窓・戸の位置が線のとおりに読めます。`, 'DXF を読み込む', act.addDxf));
  const pageLine = pages.length
    ? h(
        'div',
        { class: 'src-pages' },
        ...pages.map((p) =>
          h(
            'span',
            { class: `src-page ${p.used ? 'used' : ''}`, title: p.used ? `${p.page + 1} ページ目（${p.title}）から使ったもの: ${p.used}` : `${p.page + 1} ページ目（${p.title}）: 読み取りには使っていません` },
            h('span', { class: 'n' }, `${p.page + 1}`),
            h('small', null, p.title),
            // 平面図は名前で分かるので、使ったことは色だけ。立面図などは何を使ったかを短く
            p.used && p.kind !== 'plan' ? h('em', null, p.used.replace(/床・階高・屋根勾配/, '高さ').replace(/窓の高さ (\d+) か所/, '窓 $1').replace(/外部仕上表/, '仕上表')) : null,
          ),
        ),
      )
    : null;
  return h(
    'div',
    { class: 'card src-card' },
    h('div', { class: 'src-head' }, h('b', null, '使った図面と、精度を上げる次の一手'), pages.length ? h('span', { class: 'hint keep' }, `PDF ${pages.length} ページ`) : null),
    pageLine,
    done.length ? h('ul', { class: 'src-done' }, ...done.map((d) => h('li', null, d))) : h('p', { class: 'hint keep', style: 'margin:4px 0' }, '平面図だけから読みました（高さ・窓の高さは標準値の推定）。'),
    next.length ? h('div', { class: 'src-next-list' }, ...next) : null,
  );
}

function numInput(v: number, onChange: (v: number) => void) {
  return h('input', { type: 'number', value: v, step: 50, onchange: (e: Event) => onChange(+(e.target as HTMLInputElement).value) });
}

/**
 * 読み込み直後の確認カード: 階・玄関・方位・階段・部屋・窓ドアを一目で確認し、
 * 怪しい所は修正画面へ直接飛べるようにする
 */
type MarkRect = { minX: number; minY: number; maxX: number; maxY: number };

function checkCard(model: BuildingModel, openEditor: () => void, focusNorth: () => void, onFix: (msg?: string) => void, showMarks: (issue: WoodIssue | null) => void, openLevel: (level: number) => void, focusAt: (level: number | undefined, rects: MarkRect[] | undefined) => void): HTMLElement {
  type Row = { ok: boolean | null; label: string; detail: string; action?: { label: string; fn: () => void }; action2?: { label: string; fn: () => void }; extra?: HTMLElement };
  const rows: Row[] = [];
  const floors = model.floors;
  const multi = floors.length >= 2;
  // 階
  const thin = floors.filter((f) => f.rooms.filter((r) => r.type !== 'void').length < 3);
  // 読み取りで余分な階ができたとき（立面図・別案・部分図が階として読まれた）に、その場で消せる
  const askRemoveFloor = (level: number) => {
    const f = floors.find((x) => x.level === level);
    const n = f ? f.rooms.filter((r) => r.type !== 'void').length : 0;
    modal(
      `${floorName(level)}を消しますか`,
      h('div', null, h('p', null, `${floorName(level)}（${n} 室・壁 ${f?.walls.length ?? 0}）を間取りから消し、上の階の番号を詰めます。読み取りで余分にできた階（立面図・別案・部分図）を消すためのものです。`), h('p', { class: 'hint keep' }, '元に戻すには「読み込みのやり直し・保存」の「再解析」で読み直してください。')),
      [
        { label: 'やめる' },
        {
          label: `${floorName(level)}を消す`,
          primary: true,
          onClick: () => {
            if (!removeFloor(model, level)) return;
            toast(`${floorName(level)}を消しました（${storeysLabel(model, ' ')}）`, 'ok');
            onFix();
          },
        },
      ],
    );
  };
  // この階は地下（半地下・掘り込みのガレージ）: 見出しに「地下」「B1」が無い図面でも、ここで指定できる
  const lowLevel = Math.min(...floors.map((f) => f.level));
  const lowGround = Math.min(...floors.filter((f) => !isBasementLevel(f.level)).map((f) => f.level));
  const setBasement = (level: number, on: boolean) => {
    if (!(on ? markBasement(model, level) : clearBasement(model))) return;
    // 画面の作り直し（onFix）が出す「読み取りを修正しました」のあとに出す（何が起きたかの文が上書きされない）
    onFix();
    toast(on ? `いちばん下の階を地下にしました（${model.floors.filter((f) => !isBasementLevel(f.level)).length} 階建て＋地下）。地下の階高は「方位・高さ」で確かめてください` : '地下の指定をやめました', 'ok');
  };
  const floorChips =
    floors.length >= 2
      ? h(
          'div',
          { class: 'floor-chips' },
          ...floors
            .slice()
            .sort((a, b) => a.level - b.level)
            .map((f) =>
              h(
                'span',
                { class: 'floor-chip' },
                `${floorName(f.level)} ${f.rooms.filter((r) => r.type !== 'void').length}室`,
                // この階は地下: いちばん下の地上の階を「地下にする」／地下の階を「地上に戻す」（見出しから読めなかったとき・読み違えたときの手直し）
                f.level === lowLevel && isBasementLevel(f.level)
                  ? h('button', { class: 'chip-b', type: 'button', title: '地下の指定をやめて、この階を 1 階に戻す', onclick: () => setBasement(f.level, false) }, '地上に戻す')
                  : f.level === 1 && f.level === lowGround && !hasBasement(model)
                    ? h('button', { class: 'chip-b', type: 'button', title: 'この階は地下（半地下・掘り込みのガレージの階）。上の階が 1 階になり、まわりに地盤を作ります', onclick: () => setBasement(f.level, true) }, '地下にする')
                    : null,
                h('button', { class: 'chip-x', type: 'button', title: `${floorName(f.level)}を消す（読み取りで余分にできた階のとき）`, onclick: () => askRemoveFloor(f.level) }, '×'),
              ),
            ),
          h('span', { class: 'hint keep', style: 'font-size:12.5px' }, floors.length >= 3 ? '3 階建てでなければ、余分な階は × で消せます' : '余分な階は × で消せます'),
          hasBasement(model) ? h('span', { class: 'hint keep', style: 'font-size:12.5px' }, '地下の階高は「方位・高さ」で直せます') : null,
        )
      : undefined;
  rows.push({
    ok: floors.length > 0 && thin.length === 0,
    label: '階',
    detail: !floors.length ? '階が読み取れていません' : thin.length ? `${thin.map((f) => `${floorName(f.level)}`).join('・')}の部屋がほとんど読めていません（縮尺・壁線の太さを確認。余分な階なら消してください）` : floors.map((f) => `${floorName(f.level)} ${f.rooms.filter((r) => r.type !== 'void').length}室`).join('　'),
    action: thin.length ? { label: '方眼で確認', fn: () => openLevel(thin[0].level) } : undefined,
    action2: thin.length && floors.length >= 2 ? { label: `${floorName(thin[0].level)}を消す`, fn: () => askRemoveFloor(thin[0].level) } : undefined,
    extra: floorChips,
  });
  // 玄関
  const entHit = floors.map((f) => ({ f, e: entranceDoorOf(f) })).find((x) => x.e);
  const entRoom = floors.flatMap((f) => f.rooms).find((r) => r.type === 'entrance');
  const noGround = floors.length > 0 && !floors.some((f) => f.level === 1);
  rows.push({
    ok: entHit ? true : noGround ? null : false,
    label: '玄関',
    detail: entHit ? `${floorName(entHit.f.level)}に${ENTRANCE_VIA_LABEL[entHit.e!.via]}${entRoom ? `（${entRoom.name}）` : ''}` : noGround ? '1 階の図面が無いので玄関は確認できません' : entRoom ? `「${entRoom.name}」はありますが玄関ドアが読めていません` : '玄関が見つかりません',
    action: entHit || noGround ? undefined : { label: '方眼で玄関を置く', fn: openEditor },
  });
  // 方位
  const nd = model.report.northDetected;
  rows.push({
    ok: nd === false ? null : true,
    label: '方位',
    detail: nd === false ? '方位記号が無いため、図面の上を北としています' : `真北 ${model.northAngleDeg}°（${nd ? '方位記号から' : '設定値'}）`,
    action: nd === false ? { label: '真北を指定', fn: focusNorth } : undefined,
  });
  // 木造モジュール
  rows.push({
    ok: model.module ? (model.module.fit >= 0.9 ? true : null) : null,
    label: 'モジュール',
    detail: model.module ? `${model.module.size === 910 ? '尺 910' : 'メーター 1000'}（壁芯の ${Math.round(model.module.fit * 100)}% が格子に整合）` : '格子に乗っていないため図面の寸法のまま（読み込みのやり直しで指定できます）',
  });
  // 階段
  // 上下階をつなぐ 1 本の階段として成立しているか（core/stairCheck）。階段室に階段が無い・上下階で形や昇り口が違う・
  // 昇った先に降り口が無い・昇れない寸法・口が壁に向く、は ✓ にしない（1 階に 1 本あるだけで ✓ にすると、3D に階段の出ない家が「読めた」になる）。
  // 重大は「直してください」、成立しているが図から補って読んだ階段は「確認」
  const f1stairs = floors[0]?.stairs.filter((s) => s.goesUp).length ?? 0;
  const st = multi ? stairRow(model, model.report.warnings) : null;
  rows.push({
    ok: st ? st.ok : true,
    label: '階段',
    detail: st ? st.detail : '平屋（階段なし）',
    action: st?.needsFix ? { label: f1stairs ? '方眼で階段を直す' : '方眼で階段を描く', fn: openEditor } : undefined,
  });
  // 部屋名
  // 名前の無い細い区画（線の読み違いの隙間）は数えない
  const allRooms = floors.flatMap((f) => f.rooms.filter((r) => r.type !== 'void' && r.name.trim()));
  const unnamed = allRooms.filter((r) => (r.type === 'other' && !isSpecialRoomName(r.name)) || /^室$|^部屋$/.test(r.name.trim()));
  const inferred = allRooms.filter((r) => r.inferred && r.type !== 'other');
  const hasLdk = allRooms.some((r) => r.type === 'ldk' || r.type === 'living');
  rows.push({
    ok: unnamed.length === 0 && hasLdk,
    label: '部屋',
    detail: `${allRooms.length}室${hasLdk ? '' : '（LDK／リビングが見つかりません）'}${unnamed.length ? `、用途が分からない部屋 ${unnamed.length}（${unnamed.slice(0, 3).map((r) => r.name).join('・')}${unnamed.length > 3 ? '…' : ''}）` : ''}${inferred.length ? `、名前が読めず、隣の部屋・中の設備から推定 ${inferred.length}（${[...new Set(inferred.map((r) => r.name))].slice(0, 4).join('・')}）` : ''}`,
    action: unnamed.length || !hasLdk ? { label: '部屋名を直す', fn: openEditor } : undefined,
  });
  // 窓・ドア
  const noWin = floors.filter((f) => !f.openings.some((o) => o.kind === 'window' || o.kind === 'entrance'));
  const opCount = floors.map((f) => `${floorName(f.level)} 窓${f.openings.filter((o) => o.kind === 'window').length}・戸${f.openings.filter((o) => o.kind !== 'window').length}`);
  rows.push({
    ok: noWin.length === 0,
    label: '窓・ドア',
    detail: noWin.length ? `${noWin.map((f) => `${floorName(f.level)}`).join('・')}に窓が読めていません` : opCount.join('　'),
    action: noWin.length ? { label: '方眼で窓を置く', fn: openEditor } : undefined,
  });
  // 外形（階ごとの面積の目安）
  const areas = floors.map((f) => f.rooms.filter((r) => !excludedFromFloorArea(r.type)).reduce((a, r) => a + r.area, 0));
  // 表示する広さは延床の見出しと同じ出どころ（面積表の値／形から数えた値）。階別の合計 = 延床
  const fa = floorAreaSummary(model);
  // 上の階が 1 階よりずっと広い → 壁の読み落としの疑い。ただし図面の面積表もそうなっていて、形から数えた値と合っている階は設計どおり
  // （1 階が玄関と車庫だけの 3 階建てなど。面積表と合っているのに「読み落とし」と出していた）
  const byTable = (f: (typeof floors)[number]) => {
    const r = fa.floors.find((x) => x.level === f.level);
    return !!r && r.source !== 'count' && !r.mismatch;
  };
  // 比べる相手は 1 階（地下階のある建物では、いちばん下の階ではない）
  const base = hasBasement(model) ? Math.max(0, floors.findIndex((f) => f.level === 1)) : 0;
  const odd = areas.findIndex((a, i) => i > base && areas[base] > 0 && a > areas[base] * 1.35 && !(byTable(floors[i]) && byTable(floors[base])));
  const byLevel = fa.floors.map((r) => `${floorName(r.level)} ${fa.source === 'count' ? r.tsubo.toFixed(1) : r.tsubo.toFixed(2)}坪${r.garageIncluded && r.garage > 0.5 ? `（うち車庫 ${tsuboOf(r.garage).toFixed(1)}坪）` : ''}`).join('　');
  rows.push({
    ok: odd < 0,
    label: '広さ',
    detail: odd < 0 ? `${byLevel}${fa.source === 'count' ? '' : `（${areaSourceLabel(fa)}）`}` : `${floorName(floors[odd].level)}が1階より大きく読めています（壁の読み落としの可能性）`,
    action: odd < 0 ? undefined : { label: '方眼で確認', fn: openEditor },
  });
  // 面積表の値と、形から数えた値が 3% 以上違う階: 差と、床面積に数えていない所（車庫・吹抜・屋外）を出す。
  // 見積の床面積は、差が 3% 未満の階だけ面積表の値を使い、差の大きい階は形から数えた値のまま
  for (const mm of areaMismatchLines(fa)) {
    rows.push({
      ok: null,
      label: '面積',
      // 読み込んだあと変えた分を延床に足していない階（edit-ignored）は、文の中に理由まで書いてある
      detail: mm.kind === 'edit-ignored' ? `${mm.text}。見積のこの階の床面積も、面積表と 3% 未満で合えば面積表の値、合わなければ形から数えた値です` : `${mm.text}。部屋の種類（屋外・車庫・吹抜）と外周の壁を確認してください。見積のこの階の床面積は、形から数えた値で計算しています`,
      action: { label: '方眼で確認', fn: () => openLevel(mm.level) },
    });
  }

  // 木造（在来軸組）の常識: 壁の端・直下率・梁のスパン・耐力壁・出入口・階段・UB の寸法
  const issues = woodCheck(model);
  // 自動では直さなかった所（成り立たない所を自動で直す仕組み。理由つき）: 同じ指摘の行があれば、その行に理由を添える
  const allBuild = buildCheck(model);
  // 直す所・見る所（点数の失った点・建築の検証・高さの書き込みを、同じ物ごとに 1 件へまとめて重い順）
  const todo = readingTodo(model, { wood: issues, build: allBuild });
  const designRows: Row[] = [];
  const autoRows: Row[] = [];
  const liveIds = new Set([...issues.map((i) => i.id), ...allBuild.map((i) => i.id)]);
  const hasTarget = (l: { level?: number; targetId?: string }) => {
    if (!l.targetId || l.level == null) return true;
    const f = model.floors.find((x) => x.level === l.level);
    return !!f && [...f.openings, ...f.walls, ...f.stairs].some((x) => x.id === l.targetId);
  };
  // 手で直して消えた指摘の「直さなかった所」は出さない
  // 立面（3D を作った直後）の「直さなかった所」は、3D を作り直すたびに入れ替わるので、そのまま足す
  const elev = elevationRepairsOf(model);
  const lefts = [...repairLeftOf(model).filter((l) => (l.issueId ? liveIds.has(l.issueId) : hasTarget(l))), ...elev.left];
  const leftShown = new Set<string>();
  const leftNote = (id: string): string => {
    const l = lefts.find((x) => x.issueId === id);
    if (!l) return '';
    leftShown.add(id);
    return `（自動では直していません: ${l.reason}）`;
  };
  for (const it of todo.design) {
    const fix = it.fix;
    designRows.push({
      ok: null,
      // live- は「住まいの成立」（動線・戸の向き先・階段の昇り口・窓）
      label: it.id.startsWith('live-') ? '住まい' : '木造',
      detail: `${it.title} — ${it.detail}${leftNote(it.id)}`,
      action: fix
        ? {
            label: fix.label,
            fn: () => {
              fix.apply(model);
              onFix();
            },
          }
        : { label: '方眼で確認', fn: openEditor },
      action2: it.marks?.length ? { label: '図面で見る', fn: () => showMarks(it) } : undefined,
    });
  }

  // 建築として成り立つか（建具と壁の位置・戸の可動範囲・階段の寸法と上下階の接続・階の高さ・壁の重なり）。形は直さず、根拠つきで示す
  const SEV: Record<BuildIssue['severity'], string> = { critical: '重大', confirm: '要確認', note: '参考' };
  // 自動で直した所（図面の読み込み・立面・パースの 3 つのタイミングをまとめて）: どのタイミングか・変更前→変更後・金額と面積・根拠を見せ、1 件ずつ取り消せる
  for (const fx of repairsOf(model).filter((f) => !f.undone)) {
    const lv = fx.level;
    autoRows.push({
      ok: null,
      label: '自動で直した所',
      detail: repairLine(fx),
      action: {
        label: '取り消す',
        fn: () => {
          undoRepair(model, fx.id);
          onFix();
        },
      },
      action2: { label: '方眼で確認', fn: () => (lv != null ? openLevel(lv) : openEditor()) },
    });
  }
  for (const fx of elev.repairs.filter((f) => !f.undone)) {
    const lv = fx.level;
    autoRows.push({
      ok: null,
      label: '自動で直した所',
      detail: repairLine(fx),
      action: {
        label: '取り消す',
        fn: () => {
          undoElevationRepair(model, fx.id);
          onFix();
        },
      },
      action2: { label: '方眼で確認', fn: () => (lv != null ? openLevel(lv) : openEditor()) },
    });
  }
  // 階段の重大な指摘は原因を切り分けて、修正案（B: 候補から選ぶ／C: 図面で確認）を出す
  const foldRest = (els: HTMLElement[]): HTMLElement[] => (els.length > 1 ? [els[0], h('details', { class: 'fix-also' }, h('summary', null, `ほかの案 ${els.length - 1} つ`), ...els.slice(1))] : els);
  const stairFixes = (it: BuildIssue): HTMLElement | null => {
    const diag = it.target?.type === 'stair' && it.severity === 'critical' ? diagnoseStair(model, it.level, it.target.id) : null;
    if (!diag) return null;
    return h(
          'div',
          { class: 'diag' },
          h('div', { class: 'diag-head' }, diag.fixClass === 'C' ? `修正案なし（C: 図面での確認が必要）: ${diag.needs ?? ''}` : `修正案（${diag.fixClass === 'A' ? 'A: 根拠が十分' : 'B: 候補から選んでください'}）。考えられる原因: ${diag.causes.join('／')}`),
          ...foldRest(diag.candidates.map((c) =>
            h(
              'div',
              { class: 'diag-cand' },
              h('b', null, c.label),
              h('span', null, ` 踏面 ${c.before.tread} → ${c.after.tread} mm・蹴上 ${c.after.riser} mm・${c.after.w}×${c.after.d} mm`),
              h('div', { class: 'ready-how' }, c.evidence.join('／')),
              h(
                'button',
                {
                  class: 'btn sm',
                  onclick: () => {
                    const undo = applyStairCandidate(model, it.level, it.target.id, c);
                    lastStairUndo.set(model, undo);
                    onFix();
                  },
                },
                'この案で直す',
              ),
            ),
          )),
        );
  };
  // 自動では直さなかった所のうち、上の行に出ていないもの（理由つき。多いときは 5 件まで）
  // 直す所の一覧に理由を添えた物は除く
  for (const t of todo.todos) if (t.build ?? t.score?.issue) leftNote((t.build?.id ?? t.score?.issue?.id)!);
  const leftRest = lefts.filter((l) => !l.issueId || !leftShown.has(l.issueId));
  leftRest.slice(0, 5).forEach((l, i) => {
    const lv = l.level;
    autoRows.push({
      ok: null,
      label: '自動では直さなかった所',
      detail: `【${REPAIR_STAGE_LABEL[l.stage]}】${l.label} — 理由: ${l.reason}${i === 4 && leftRest.length > 5 ? `（ほか ${leftRest.length - 5} 件）` : ''}`,
      action: { label: '方眼で確認', fn: () => (lv != null ? openLevel(lv) : openEditor()) },
    });
  });
  // 直前に選んだ修正案を取り消す
  const undoLast = lastStairUndo.get(model);
  if (undoLast)
    autoRows.unshift({
      ok: null,
      label: '直前の修正',
      detail: '階段の修正案を当てました。違っていたら取り消せます',
      action: {
        label: '取り消す',
        fn: () => {
          undoLast();
          lastStairUndo.delete(model);
          onFix();
        },
      },
    });

  // 読み取りの点数（帖数・面積表・上下階・戸と窓・壁・階と部屋名）と「まず直す 3 つ」
  const rs = todo.score;
  // 点数（読み取りの出来）と「提案に使えるか」は別に出す: 重大な警告・外観に効く未確認の推定があれば、点数が高くても「使えます」と出さない
  const rd = assessReadiness(model, allBuild);
  const VERDICT_CLASS = { ready: 'good', check: 'fair', fix: 'poor' } as const;
  const scoreEl = h(
    'div',
    { class: `score-line ${VERDICT_CLASS[rd.verdict]}` },
    h('b', { class: 'score-num' }, `${rs.score}`, h('small', null, ' 点')),
    h('div', { class: 'score-bar' }, h('i', { style: `width:${rs.score}%` })),
  );
  const confirmNow = (key: string, on: boolean) => {
    model.confirmed = { ...(model.confirmed ?? {}) };
    if (on) model.confirmed[key] = new Date().toISOString();
    else delete model.confirmed[key];
    onFix(on ? '確認した記録を残しました' : '確認の記録を取り消しました');
  };
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const IMPACT = { high: '外観に大きく効く', mid: '効く', low: '小さい' } as const;
  const readyPanel = h(
    'div',
    { class: 'ready-panel' },
    h(
      'div',
      { class: `ready-row ${rd.integrity.critical.length ? 'ng' : ''}` },
      h('span', { class: 'ready-k' }, '建築の整合性'),
      h('span', { class: 'ready-v' }, rd.integrity.critical.length || rd.integrity.confirm.length ? `重大 ${rd.integrity.critical.length} 件・要確認 ${rd.integrity.confirm.length} 件（上の一覧に入れています）` : '重大・要確認なし'),
    ),
    h(
      'div',
      { class: 'ready-row' },
      h('span', { class: 'ready-k' }, '未確定の情報'),
      h(
        'div',
        { class: 'ready-v' },
        rd.pending.length
          ? h(
              'ul',
              { class: 'ready-list' },
              ...rd.pending.map((u) =>
                h(
                  'li',
                  null,
                  h('b', null, u.label),
                  h('div', null, u.value),
                  h('div', { class: 'ready-how' }, `${u.basis}（確からしさ ${pct(u.confidence)}・${IMPACT[u.impact]}: ${u.affects}）`),
                  h('button', { class: 'btn sm', title: `図面どおりにするには: ${u.howToFix}`, onclick: () => confirmNow(u.key, true) }, '確認した'),
                  u.key === 'heights' && model.report.heightBasis !== 'hl-reference'
                    ? h(
                        'button',
                        {
                          class: 'btn sm ghost',
                          title: `立面図から高さが読めた御社の実例 ${HL_HEIGHT_REFERENCE.cases} 件の中央値（1 階床 GL+${HL_HEIGHT_REFERENCE.floor1}・階高 ${HL_HEIGHT_REFERENCE.story[0]} / ${HL_HEIGHT_REFERENCE.story[1]}・1 階天井 ${HL_HEIGHT_REFERENCE.ceiling1}）に合わせます`,
                          onclick: () => {
                            applyHlHeightReference(model);
                            onFix();
                          },
                        },
                        '御社の実例の中央値にする',
                      )
                    : null,
                ),
              ),
            )
          : '推定のまま残っている項目はありません',
      ),
    ),
    h(
      'div',
      { class: 'ready-row' },
      h('span', { class: 'ready-k' }, '確認の状況'),
      h(
        'div',
        { class: 'ready-v' },
        rd.unknowns.length ? `確認済み ${rd.confirmed.length} / ${rd.unknowns.length}` : '確認の要る推定はありません',
        ...rd.confirmed.map((u) => h('span', { class: 'ready-done' }, `✓ ${u.label}`, h('button', { class: 'btn sm ghost', title: '確認済みを取り消す', onclick: () => confirmNow(u.key, false) }, '取り消す'))),
      ),
    ),
  );
  const parts = h('div', { class: 'score-parts' }, ...rs.parts.map((p) => h('span', { class: p.got >= p.max - 0.01 ? 'full' : p.got < p.max * 0.5 ? 'low' : '', title: p.note }, `${p.label} ${Math.round(p.got)}/${p.max}`)));
  const fixList = todoPanel(model, todo, {
    focus: focusAt,
    showMarks,
    onFix,
    confirm: (keys, on) => {
      model.confirmed = { ...(model.confirmed ?? {}) };
      const at = new Date().toISOString();
      // 平面図の印で同じ所のことを言っているものも、一緒に消す（取り消したら一緒に戻す: 記録した時刻が同じもの）
      const same = on ? todo.todos.filter((t) => t.okKeys?.some((k) => keys.includes(k))).flatMap((t) => doubtKeysOf(t, readingDoubts(model))) : [];
      for (const k of keys) {
        if (on) model.confirmed[k] = at;
        else {
          for (const d of Object.keys(model.confirmed)) if (d.startsWith(DOUBT_PREFIX) && model.confirmed[d] === model.confirmed[k]) delete model.confirmed[d];
          delete model.confirmed[k];
        }
      }
      for (const k of same) model.confirmed[k] = at;
      onFix(on ? '確認した所に移しました' : '一覧に戻しました');
    },
    left: (t) => leftNote(t.build?.id ?? t.score?.issue?.id ?? ''),
    extra: (t) => {
      if (t.build) return stairFixes(t.build);
      // 読み取りで余分にできた階（立面図・別案）のとき、その場で消せる
      const lv = t.level;
      if (t.note?.missing && addPlanPdf) return h('div', null, h('button', { class: 'btn sm', title: '今の図面と一緒に読み直します（方眼で直した所は、読み直した図面に置き換わります）', onclick: () => addPlanPdf?.() }, `${floorName(t.note.level!)}の PDF を足して読み直す`));
      return t.score?.topic === 'floor' && t.score.part === 'rooms' && lv != null && floors.length >= 2 ? h('div', null, h('button', { class: 'btn sm ghost', onclick: () => askRemoveFloor(lv) }, `${floorName(lv)}を消す（余分な階のとき）`)) : null;
    },
  });
  // 問題が無ければ 1 行に畳む（開くと項目ごとの結果）
  const head = h(
    'summary',
    { class: 'check-head' },
    h('b', null, `読み取り ${rs.score} 点　${rd.verdict === 'ready' ? '提案に使えます' : rd.verdict === 'fix' ? '直すか確認が必要です' : '提案前に確認'}`),
    h('span', null, rd.verdictLabel),
  );
  const rowsEl = (list: Row[]) => h(
    'div',
    { class: 'check-rows' },
    ...list.map((r) =>
      h(
        'div',
        { class: `check-row ${r.ok === false ? 'ng' : r.ok === null ? 'info' : 'ok'}${r.detail.length > 48 || r.action || r.action2 || r.extra ? ' long' : ''}` },
        h('span', { class: 'ic' }, r.ok === false ? '⚠' : r.ok === null ? 'ℹ' : '✓'),
        h('span', { class: 'lb' }, r.label),
        h('span', { class: 'dt' }, r.detail),
        r.extra ? h('div', { class: 'check-extra' }, r.extra) : null,
        r.action || r.action2
          ? h('div', { class: 'check-actions' }, r.action ? h('button', { class: 'btn sm', onclick: r.action.fn }, r.action.label) : null, r.action2 ? h('button', { class: 'btn sm ghost', onclick: r.action2.fn }, r.action2.label) : null)
          : null,
      ),
    ),
  );
  const bad = rows.slice(1).filter((r) => r.ok === false).length;
  const more = (title: string, list: Row[], meta: string) => (list.length ? h('details', { class: 'check-more' }, h('summary', null, title, h('span', null, meta)), rowsEl(list)) : null);
  return h(
    'details',
    { class: `check-card ${rd.verdict === 'fix' ? 'has-ng' : ''}`, open: rd.verdict !== 'ready' },
    head,
    h('div', { class: 'score-box' }, scoreEl, parts),
    fixList,
    readyPanel,
    // 階（余分な階を消す・地下にする）はいつも見えるように
    rowsEl(rows.slice(0, 1)),
    more('項目ごとの結果', rows.slice(1), bad ? `気になる所 ${bad}` : `${rows.length - 1} 項目`),
    more('自動で直した所・直さなかった所', autoRows, `${autoRows.length} 件`),
    more('設計で気をつける所', designRows, `${designRows.length} 件`),
    FEATURES.aiDesigner && aiDesignerSection(model, issues, openEditor),
  );
}

// ---- AI 設計士（Gemini）: 図面の画像と読み取りの要約を設計の目で見てもらう（docs/AI_DESIGNER.md） ----
let lastReview: { name: string; result: ReviewResult; at: number } | null = null;
let reviewBusy = false;

function aiDesignerSection(model: BuildingModel, issues: WoodIssue[], openEditor: () => void): HTMLElement {
  const wrap = h('div', { class: 'ai-designer' });
  const render = () => {
    clear(wrap);
    wrap.append(h('div', { class: 'field-label' }, 'AI 設計士（Gemini）', h('span', { class: 'hint' }, '　図面の画像と読み取り結果を設計の目で見て、読み取りの間違い・設計の違和感・お客様への要点を返します')));
    const key = getGeminiKey();
    // 説明文（.hint）は既定で隠れるので、使い方と状態は見える文字（.ai-note / .ai-status）で出す
    if (!key) {
      wrap.append(h('div', { class: 'ai-note' }, 'パースの「写真仕上げ」で Google AI Studio のキーを入れると使えます（同じキー。費用は 1 回 1〜10 円）'));
      return;
    }
    // 社内の設計ルール帳（先に作る: 指摘の「違う」で下書きを入れる）
    const rulesTa = h('textarea', { rows: 3, placeholder: '社内の設計ルール帳（1 行 1 ルール）。例: トイレの戸は引戸にする／浴室は 1 坪以上。AI の指摘に納得できないときは「違う（ルールに加える）」で下書きが入ります' }) as HTMLTextAreaElement;
    rulesTa.value = getDesignRules();
    const sel = h('select', { class: 'sm', onchange: () => setReviewModel(sel.value) }, ...REVIEW_MODELS.map((m) => h('option', { value: m.id, selected: m.id === getReviewModel() }, m.label))) as HTMLSelectElement;
    const status = h('span', { class: 'ai-status' }, lastReview?.name === model.name ? `前回 ${new Date(lastReview.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}` : '');
    const btn = h(
      'button',
      {
        class: 'btn sm',
        disabled: reviewBusy,
        onclick: async () => {
          if (reviewBusy) return;
          reviewBusy = true;
          btn.disabled = true;
          status.textContent = '図面を見ています…（10〜30 秒）';
          try {
            let image: string | undefined;
            if (lastPdf?.kind === 'pdf') {
              try {
                image = await renderPdfPageJpeg(lastPdf.files[0].data, 0, 1600);
              } catch {
                image = undefined;
              }
            }
            const result = await runDesignReview(key, sel.value, { image, digest: buildDigest(model, issues), customRules: getDesignRules(), pdfName: lastPdf?.name ?? model.name });
            lastReview = { name: model.name, result, at: Date.now() };
            reviewBusy = false;
            render();
          } catch (e) {
            reviewBusy = false;
            btn.disabled = false;
            status.textContent = `できませんでした: ${(e as Error).message}`;
          }
        },
      },
      lastReview?.name === model.name ? 'もう一度見てもらう' : 'AI 設計士に見てもらう',
    ) as HTMLButtonElement;
    wrap.append(h('div', { class: 'ai-row' }, btn, sel, status));
    const rv = lastReview?.name === model.name ? lastReview.result : null;
    if (rv) {
      const row = (cls: string, ic: string, lb: string, text: string, actions?: HTMLElement[]) =>
        h('div', { class: `check-row ${cls} long` }, h('span', { class: 'ic' }, ic), h('span', { class: 'lb' }, lb), h('span', { class: 'dt' }, text), actions?.length ? h('div', { class: 'check-actions' }, ...actions) : null);
      if (rv.raw) wrap.append(row('info', 'ℹ', 'AI設計士', rv.raw));
      if (!rv.findings.length && !rv.raw) wrap.append(row('ok', '✓', 'AI設計士', '読み取りと設計に気になる所はありませんでした'));
      for (const f of rv.findings) {
        const text = `${f.level ? `${floorName(f.level)} ` : ''}${f.room ? `${f.room}: ` : ''}${f.title}（${f.kind}） — ${f.detail}${f.fix ? `　→ ${f.fix}` : ''}`;
        const disagree = h(
          'button',
          {
            class: 'btn sm ghost',
            onclick: () => {
              rulesTa.value = (rulesTa.value.trim() ? rulesTa.value.replace(/\s*$/, '\n') : '') + ruleFromFinding(f);
              (wrap.querySelector('details.ai-rules') as HTMLDetailsElement | null)?.setAttribute('open', '');
              rulesTa.focus();
              rulesTa.setSelectionRange(rulesTa.value.length, rulesTa.value.length);
            },
          },
          '違う（ルールに加える）',
        );
        wrap.append(row(f.severity === 'warn' ? 'ng' : 'info', f.severity === 'warn' ? '⚠' : 'ℹ', 'AI設計士', text, [h('button', { class: 'btn sm', onclick: openEditor }, '方眼で確認'), disagree]));
      }
      if (rv.good.length) wrap.append(row('ok', '✓', 'AI設計士', `良い所: ${rv.good.join('／')}`));
      if (rv.summary) wrap.append(row('info', '💬', 'お客様へ', rv.summary));
      if (rv.usage) wrap.append(h('div', { class: 'hint' }, `モデル ${rv.model}・入力 ${rv.usage.promptTokens.toLocaleString()} トークン・出力 ${rv.usage.outputTokens.toLocaleString()} トークン`));
    }
    const save = h('button', { class: 'btn sm', onclick: () => { setDesignRules(rulesTa.value); toast('ルール帳を保存しました（次回から AI 設計士が守ります）', 'ok'); render(); } }, 'ルール帳を保存');
    const n = getDesignRules().split('\n').filter((s) => s.trim()).length;
    wrap.append(h('details', { class: 'ai-rules' }, h('summary', null, `社内の設計ルール帳（${n} 行）: 設計士・コーディネーターの経験則を書くと、AI 設計士はそれを前提に見ます`), rulesTa, save));
  };
  render();
  return wrap;
}


/** ロゴ画像の選択（縮小して保存。透過 PNG 推奨） */
function logoInput(): HTMLElement {
  const prev = h('img', { style: `max-height:40px;max-width:160px;display:${state.logo ? 'block' : 'none'};margin:6px 0;background:#888;padding:4px;border-radius:2px` }) as HTMLImageElement;
  if (state.logo) prev.src = state.logo;
  const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml,image/webp' }) as HTMLInputElement;
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0];
    if (!f) return;
    try {
      const url = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(new Error('読み込めませんでした'));
        r.readAsDataURL(f);
      });
      const img = new Image();
      img.src = url;
      await img.decode();
      const k = Math.min(1, 600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      state.logo = c.toDataURL('image/png');
      rememberOffice();
      prev.src = state.logo;
      prev.style.display = 'block';
      emit('project');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  });
  inp.style.display = 'none';
  const pick = h('button', { class: 'btn sm', onclick: () => inp.click() }, 'ロゴ画像を選ぶ');
  const clearBtn = h('button', { class: 'btn sm ghost', onclick: () => { state.logo = undefined; prev.style.display = 'none'; forgetOfficeLogo(); emit('project'); } }, 'ロゴを外す');
  return h('div', null, prev, h('div', { class: 'btn-row', style: 'margin:4px 0 0' }, pick, clearBtn), inp);
}
