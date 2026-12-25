/**
 * 見積・資金計画: 読み込んだ間取りから数量を拾い、社内の積算（価格表）で見積を出し、資金計画書まで一気に作る。
 * 画面の左（ステージ）に御見積書・内訳書・資金計画書の清書、右（パネル）に数量・仕様の選択・資金計画の入力。
 */
import { FEATURES } from '../features';
import { h, clear, section, fold, field, segmented, toast, download, setPrintPage } from '../dom';
import { zoomPane } from '../zoomPane';
import { state, emit } from '../state';
import type { Step, StepCtx } from '../app';
import { exteriorById } from '../../styles/presets';
import { takeoff, applyOverrides, AREA_OPTIONS, areaFieldsFor, type Areas, type TakeoffOptions } from '../../estimate/areas';
import { basisSheets, basisSheetFor, type BasisSheetId } from '../../drawings/basis';
import { sheetInfo } from '../sheetInfo';
import { CATEGORIES, lineById, type Grade } from '../../estimate/catalog';
import { floorCountLabel, hasBasement } from '../../core/basement';
import { estimateNotes, suggestOptions } from '../../estimate/suggest';
import { computeEstimate, newChoice, defaultGroups, groupOptions, priceFromCost, yen, TAX_RATE, type EstimateChoice, type EstimateResult, type LineResult } from '../../estimate/calc';
import { annexRows, computeFunding, newFunding, STANDARD_SPEC, type FundingInput, type FundRow } from '../../estimate/funding';
import { estimateGroupsFor, FINISH_CATEGORIES, selectedProduct } from '../../coordinate/catalog';
import { documentAddress } from '../../sun/geo';
import { contractPrecheck, precheckSummary } from '../../estimate/precheck';
import { loanPlan, loanTable } from '../../estimate/loanSim';
import { costDiff, type PlanCost } from '../../core/planDiff';

export interface EstimateState {
  choice: EstimateChoice;
  areasOverride: Partial<Areas>;
  funding: FundingInput | null;
  /** 契約前チェックで「対象外（お客様手配・不要）」にした項目 */
  precheckNa?: Record<string, boolean>;
  /** 月々の支払い試算（スタッフ用）の入力 */
  loanSim?: { downMan: number; ratePct: number; years: number; bonusMan: number; incomeMan: number };
  /** 内訳書に 0 円の行も出す（編集用） */
  showAll?: boolean;
  /** お客様向け: 数量・単位・単価の列を出さない（既定 true） */
  customerView?: boolean;
  /** お客様向けでも数量・単価を見せる行 */
  showQty?: Record<string, boolean>;
}

const GROUP_LABEL: Record<string, string> = {
  found: '基礎',
  precut: '構造材（プレカット）',
  carp: '大工手間',
  insulLabor: '断熱材 手間',
  roofing: '屋根下地（ルーフィング）',
  gutter: '軒樋',
  down1: '竪樋 1階',
  down2: '竪樋 2階',
  flash: '土台水切り',
  sash: 'サッシ',
  entDoor: '玄関ドア',
  extwall: '外壁',
  soffit: '軒天',
  floorIns: '床・基礎断熱',
  roofIns: '屋根断熱',
  wallIns: '壁断熱',
  floor: '床材',
  door: '建具',
  stair: '階段',
  vanity: '造作洗面',
  cloth: 'クロス',
  bath: 'ユニットバス',
  kitchen: 'キッチン',
  vent: '換気',
  ac: '空調',
  water: '給湯器',
  pv: '太陽光',
};

function ensure(): EstimateState {
  // 図面から読んだキッチンの形（アイランド・壁付け）を見積のキッチンの既定にする
  if (!state.estimate) state.estimate = { choice: newChoice('P', state.model ? baseAreas('P') : undefined), areasOverride: {}, funding: null };
  return state.estimate;
}

/** 提案資料の「資金計画（概算）」ページ用のまとめ。見積の画面を開いていなくても、今の間取り・仕様から出す */
export function estimateSummary(): { grade: Grade; constArea: number; tsubo: number; body: number; sub2: number; tax: number; contract: number; sub4: number; sub5: number; sub6: number; grand: number; tsuboPrice: number; notes: string[] } | null {
  if (!state.model) return null;
  const es = ensure();
  const c = compute(es);
  const t = computeFunding(c.funding);
  const tsubo = c.areas.constArea / 3.30579;
  return { grade: es.choice.grade, constArea: c.areas.constArea, tsubo, body: t.body, sub2: t.sub2, tax: t.tax, contract: t.contract, sub4: t.sub4, sub5: t.sub5, sub6: t.sub6, grand: t.grand, tsuboPrice: tsubo > 0 ? t.contract / tsubo : 0, notes: estimateNotes(state.model, c.areas) };
}

/**
 * プラン変更の増減表（E10）: 前回のプラン（読み直す前）の工事種別ごとの金額と、今の見積を並べる。
 * 前回の金額が残っていない（増減表を入れる前に読み直した・初めてのプラン）ときは出さない
 */
function planChangeFold(c: Computed): HTMLElement[] {
  const prev = state.revisions?.[state.revisions.length - 1];
  if (!prev?.costs?.length) return [];
  const cur: PlanCost[] = c.est.categories.map((k) => ({ id: k.def.id, name: k.def.name, amount: Math.round(k.amount) }));
  const d = costDiff(prev.costs, cur);
  const total = d.curTotal - d.prevTotal;
  // 側パネルは狭いので万円（小数 1 桁 = 千円の位まで）で並べる。円のままだと工事名が 3〜4 行に折れる
  const man = (v: number) => (v / 10000).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const sign = (v: number) => (v > 0 ? `＋${man(v)}` : v < 0 ? `△${man(-v)}` : '±0');
  const body = h(
    'div',
    null,
    h('p', { class: 'hint', style: 'margin:0 0 6px' }, `前回のプラン（${prev.name.replace(/\.pdf$/i, '')}）の見積と、今のプランの見積の工事ごとの差（税抜・万円。端数調整の前）。仕様・オプションの選び方も今のものです。`),
    d.rows.length
      ? h(
          'table',
          { class: 'est-diff' },
          h('thead', null, h('tr', null, h('th', null, '工事（万円）'), h('th', null, '前回'), h('th', null, '今回'), h('th', null, '増減'))),
          h(
            'tbody',
            null,
            ...d.rows.map((r) => h('tr', null, h('td', null, r.name), h('td', { class: 'num' }, man(r.prev)), h('td', { class: 'num' }, man(r.cur)), h('td', { class: `num ${r.delta > 0 ? 'up' : 'down'}` }, sign(r.delta)))),
            h('tr', { class: 'sum' }, h('td', null, '合計'), h('td', { class: 'num' }, man(d.prevTotal)), h('td', { class: 'num' }, man(d.curTotal)), h('td', { class: `num ${total > 0 ? 'up' : total < 0 ? 'down' : ''}` }, sign(total))),
          ),
        )
      : h('p', { class: 'hint' }, '工事ごとの金額に変わりはありません。'),
  );
  return [fold('前回プランとの増減表', { open: d.rows.length > 0, meta: d.rows.length ? `${sign(total)} 万円` : '変更なし' }, body)];
}

/** 工事種別ごとの金額（税抜・円）。プランを読み直すときに前回の分として残し、増減表に使う */
export function estimateCosts(): PlanCost[] | null {
  if (!state.model) return null;
  const c = compute(ensure());
  return c.est.categories.map((k) => ({ id: k.def.id, name: k.def.name, amount: Math.round(k.amount) }));
}

/** コーディネートで選んだ商品を見積の行（group の選択）に反映する */
export function syncEstimateWithFinishes() {
  const es = ensure();
  Object.assign(es.choice.groups, estimateGroupsFor(state.design));
  emit('estimate');
}

/**
 * コーディネートの差額: 部位の商品ごとに、今の選択から差し替えたときの見積の差（税込・円）。
 * 見積の行に対応しない商品（色違いだけ・標準の範囲）は null。図面の数量（外壁面積・床面積）で掛けるので、この家の金額になる
 */
export function finishDeltas(catId: string): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  const cat = FINISH_CATEGORIES.find((c) => c.id === catId);
  if (!state.model || !cat) return out;
  const es = ensure();
  const areas = applyOverrides(baseAreas(es.choice.grade), es.areasOverride);
  const groups = { ...es.choice.groups, ...estimateGroupsFor(state.design) };
  const now = computeEstimate(areas, { ...es.choice, groups }).rawSubtotal;
  for (const p of cat.products) {
    if (!p.estimate) {
      out[p.id] = null;
      continue;
    }
    const after = computeEstimate(areas, { ...es.choice, groups: { ...groups, [p.estimate.group]: p.estimate.line } }).rawSubtotal;
    out[p.id] = Math.round((after - now) * (1 + TAX_RATE));
  }
  return out;
}

/** コーディネート側で決まっている group（見積の画面ではそちらで変える） */
function finishDrivenGroups(): Set<string> {
  return new Set(Object.keys(estimateGroupsFor(state.design)));
}

/** 拾いの条件（テイストの屋根・軒の出・アクセント外壁） */
function takeoffOpts(grade: Grade): TakeoffOptions {
  const ext = exteriorById(state.design.exteriorId);
  return {
    grade,
    eavesMm: state.design.eaves ?? ext.roof.eaves,
    pitch: state.design.roofPitch ?? ext.roof.pitch,
    roofType: state.design.roofOverride ?? ext.roof.type,
    solido: ext.accent ? ext.accentRule : 'none',
  };
}

function baseAreas(grade: Grade): Areas {
  return takeoff(state.model!, takeoffOpts(grade));
}

interface Computed {
  base: Areas;
  areas: Areas;
  est: EstimateResult;
  funding: FundingInput;
}

function compute(es: EstimateState): Computed {
  Object.assign(es.choice.groups, estimateGroupsFor(state.design));
  const base = baseAreas(es.choice.grade);
  const areas = applyOverrides(base, es.areasOverride);
  const est = computeEstimate(areas, es.choice);
  if (!es.funding) {
    es.funding = newFunding({
      series: es.choice.grade,
      address: documentAddress(state.site.address) ?? '',
      constArea: areas.constArea,
      floors: state.model!.floors.length,
      ...(hasBasement(state.model!) ? { floorsLabel: floorCountLabel(state.model!) } : {}),
      body: est.subtotal,
      fireZone: areas.fireZone,
      septic: areas.septic,
      waterHeater: /ecocute/.test(es.choice.groups.water ?? 'ecocute') ? 'エコキュート' : 'ガス給湯',
      pv: !/pvNone/.test(es.choice.groups.pv ?? ''),
      longLife: true,
      insul: es.choice.grade === 'P' ? 'セルロースファイバー' : '高性能グラスウール',
      annex: annexRows(state.model),
    });
  }
  es.funding.body = est.subtotal;
  es.funding.series = es.choice.grade;
  return { base, areas, est, funding: es.funding };
}

const fmt = (v: number) => (v === 0 ? '' : yen(v));
const num = (v: number, d = 2) => (Number.isInteger(v) ? String(v) : v.toFixed(d).replace(/\.?0+$/, ''));

/** 御見積書（表紙＋工事別の金額） */
function quoteSheet(c: Computed): HTMLElement {
  const { est, areas } = c;
  const date = new Date();
  const co = companyInfo();
  const rows = est.categories.map((cat) => h('tr', null, h('td', { class: 'no' }, `${cat.def.no}.`), h('td', null, `${cat.def.name}`), h('td', { class: 'amt' }, fmt(cat.amount))));
  return h(
    'div',
    { class: 'est-sheet quote' },
    h('div', { class: 'est-title' }, '御　見　積　書'),
    h(
      'div',
      { class: 'est-head' },
      h('div', { class: 'est-to' }, h('div', { class: 'name' }, `${state.customer || '〇〇様'} 邸　新築工事`), h('div', { class: 'sub' }, '下記の通り御見積り申し上げます。')),
      h('div', { class: 'est-from' }, h('div', null, `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`), state.logo ? h('img', { class: 'logo', src: state.logo }) : null, h('div', { class: 'co' }, co.name), co.rep ? h('div', null, co.rep) : null, co.address ? h('div', { class: 'addr' }, co.address) : null, co.tel ? h('div', null, `TEL ${co.tel}`) : null, co.designer ? h('div', { class: 'staff' }, `担当　${co.designer}`) : null),
    ),
    h(
      'table',
      { class: 'est-summary-head' },
      h('tr', null, h('th', null, '工事名'), h('td', null, `${state.customer || '〇〇様'} 邸　新築工事（${est.categories.length ? areas.grade : ''}シリーズ）`)),
      h('tr', null, h('th', null, '施工場所'), h('td', null, documentAddress(state.site.address) ?? '')),
      h('tr', null, h('th', null, '金額（税込）'), h('td', { class: 'big' }, `¥${yen(est.total)}`)),
      // 坪単価は基準の面積で数字が変わるので、面積ごとに並べて出す（左が資金計画書の「施工面積 × 坪単価」と同じ数字）。
      // 行は増やさない（御見積書は A4 1 枚に収める組みで、1 行足すと 2 枚目にあふれる）
      h(
        'tr',
        null,
        h('th', null, '面積・坪単価'),
        h(
          'td',
          { class: 'per-cell' },
          h('span', { class: 'per-item' }, '施工面積 ', h('b', null, `${num(areas.constTsubo)} 坪`), h('span', { class: 'per' }, `坪単価 ¥${yen(Math.round(est.perTsuboConst))}`)),
          h('span', { class: 'per-item' }, '延床面積 ', h('b', null, `${num(areas.totalTsubo)} 坪`), h('span', { class: 'per' }, `坪単価 ¥${yen(Math.round(est.perTsubo))}`)),
          h('span', { class: 'per-note' }, '※税抜'),
        ),
      ),
    ),
    h(
      'table',
      { class: 'est-table summary' },
      h('thead', null, h('tr', null, h('th', { class: 'no' }, ''), h('th', null, '工事名'), h('th', { class: 'amt' }, '金額（円）'))),
      h('tbody', null, ...rows),
      h('tfoot', null, est.adjust ? h('tr', { class: 'adj' }, h('td', null, ''), h('td', null, '端数調整'), h('td', { class: 'amt' }, `△${yen(-est.adjust)}`)) : null, h('tr', { class: 'sum' }, h('td', null, ''), h('td', null, '小計（税抜）'), h('td', { class: 'amt' }, yen(est.subtotal))), h('tr', null, h('td', null, ''), h('td', null, '消費税（10%）'), h('td', { class: 'amt' }, yen(est.tax))), h('tr', { class: 'total' }, h('td', null, ''), h('td', null, '合計（税込）'), h('td', { class: 'amt' }, yen(est.total)))),
    ),
    h('div', { class: 'est-note' }, '※ 本見積は概算です。仕様の決定・地盤調査・敷地条件により金額が変わります。有効期限は提出日より 1 ヵ月です。', ...estimateNotes(state.model!, areas).flatMap((t) => [h('br', null), `※ ${t}`])),
  );
}

/** 内訳書（工事ごとの行） */
function detailSheets(c: Computed, es: EstimateState, rerender: () => void): HTMLElement[] {
  const { est } = c;
  const sheets: HTMLElement[] = [];
  let cur: HTMLElement | null = null;
  let rowsOnPage = 0;
  // お客様向け: 数量・単位・単価の列を出さない（編集中は全部出す）。行ごとに「見せる」にした行だけ数量を書く
  const customer = es.customerView !== false && !es.showAll;
  const anyQty = customer && est.categories.some((cat) => cat.lines.some((l) => es.showQty?.[l.id]));
  const showCols = !customer || anyQty;
  // 編集中は原価の列（原価を直すと売価 = 原価 ÷ 粗利係数 で単価が決まる）
  const edit = !!es.showAll;
  const cols = (showCols ? 7 : 4) + (edit ? 1 : 0);
  const newPage = () => {
    cur = h('div', { class: 'est-sheet detail' }, h('div', { class: 'est-title small' }, '内　訳　書'));
    sheets.push(cur);
    rowsOnPage = 0;
  };
  newPage();
  for (const cat of est.categories) {
    const lines = cat.lines.filter((l) => es.showAll || l.amount !== 0 || (l.selected && l.qty > 0));
    if (!lines.length && !es.showAll) continue;
    if (rowsOnPage + lines.length + 3 > 38) newPage();
    const tbody = h('tbody', null);
    for (const l of lines) {
      const qtyCell = es.showAll
        ? h('input', {
            type: 'number',
            class: 'qty-in',
            step: 'any',
            value: num(l.qty, 3),
            onchange: (e: Event) => {
              const v = Number((e.target as HTMLInputElement).value);
              const x = l.extra ? es.choice.extras.find((x) => x.id === l.id) : undefined;
              if (x) x.qty = v;
              else if (l.extra) es.choice.qty[l.id] = v;
              else if (Math.abs(v - l.qtyAuto) < 1e-9 && l.selected) delete es.choice.qty[l.id];
              else es.choice.qty[l.id] = v;
              if (v > 0 && !l.selected && l.def && !l.def.group) es.choice.off = es.choice.off.filter((id) => id !== l.id);
              rerender();
            },
          })
        : num(l.qty, 2);
      const qtyShown = !customer || !!es.showQty?.[l.id];
      const qtyToggle = es.showAll
        ? h('button', { class: `linkbtn qv ${es.showQty?.[l.id] ? 'on' : ''}`, title: 'お客様向けの内訳書でもこの行の数量・単価を見せる', onclick: () => { es.showQty = { ...(es.showQty ?? {}), [l.id]: !es.showQty?.[l.id] }; rerender(); } }, es.showQty?.[l.id] ? '数量 表示' : '数量 非表示')
        : null;
      const sel = es.showAll && l.def && !l.def.group
        ? h('input', {
            type: 'checkbox',
            checked: l.selected,
            onchange: (e: Event) => {
              const on = (e.target as HTMLInputElement).checked;
              es.choice.off = on ? es.choice.off.filter((id) => id !== l.id) : [...es.choice.off, l.id];
              if (on && !(es.choice.qty[l.id] > 0) && l.qtyAuto === 0) es.choice.qty[l.id] = 1;
              rerender();
            },
          })
        : null;
      tbody.appendChild(
        h(
          'tr',
          { class: l.selected && l.qty > 0 ? '' : 'off' },
          h('td', { class: 'sel' }, sel),
          h('td', { class: 'spec' }, l.spec),
          h('td', { class: 'desc' }, extraDesc(l, es, rerender) ?? l.desc, l.qtyNote && es.showAll ? h('span', { class: 'qn' }, `（${l.qtyNote}）`) : null, qtyToggle),
          showCols ? h('td', { class: 'qty' }, qtyShown ? qtyCell : '') : null,
          showCols ? h('td', { class: 'unit' }, qtyShown ? l.unit : '') : null,
          edit ? h('td', { class: 'cost' }, costCell(l, es, rerender)) : null,
          showCols ? h('td', { class: 'amt' }, qtyShown ? yen(l.unitPrice) : '') : null,
          h('td', { class: 'amt' }, fmt(l.amount)),
        ),
      );
    }
    if (es.showAll) {
      tbody.appendChild(
        h(
          'tr',
          { class: 'add' },
          h('td', { colspan: cols }, addRowForm(cat.def.id, es, rerender)),
        ),
      );
    }
    cur!.appendChild(
      h(
        'table',
        { class: 'est-table detail' },
        h('thead', null, h('tr', { class: 'cat' }, h('th', { colspan: cols }, `${cat.def.no}. ${cat.def.name}`)), h('tr', null, h('th', { class: 'sel' }, ''), h('th', null, '仕様'), h('th', null, '内容'), showCols ? h('th', { class: 'qty' }, '数量') : null, showCols ? h('th', null, '単位') : null, edit ? h('th', { class: 'cost' }, '原価 ÷ 係数') : null, showCols ? h('th', { class: 'amt' }, '単価') : null, h('th', { class: 'amt' }, '金額'))),
        tbody,
        h('tfoot', null, h('tr', null, h('td', { colspan: cols - 1 }, '小計'), h('td', { class: 'amt' }, yen(cat.amount)))),
      ),
    );
    rowsOnPage += lines.length + 3;
  }
  if (rowsOnPage + 5 > 38) newPage();
  cur!.appendChild(
    h(
      'table',
      { class: 'est-table detail grand' },
      h('tbody', null, h('tr', null, h('td', null, '工事費 合計'), h('td', { class: 'amt' }, yen(est.rawSubtotal))), est.adjust ? h('tr', null, h('td', null, '端数調整'), h('td', { class: 'amt' }, `△${yen(-est.adjust)}`)) : null, h('tr', null, h('td', null, '小計（税抜）'), h('td', { class: 'amt' }, yen(est.subtotal))), h('tr', null, h('td', null, '消費税（10%）'), h('td', { class: 'amt' }, yen(est.tax))), h('tr', { class: 'total' }, h('td', null, '合計（税込）'), h('td', { class: 'amt' }, yen(est.total)))),
    ),
  );
  return sheets;
}

/** 1mm の px（画面の 96dpi） */
const MM_PX = 96 / 25.4;
/** 資金計画書の幅合わせ（見積の画面を出している間だけ） */
let widthWatch: ResizeObserver | null = null;

/**
 * 内訳書を A4 縦のページに区切り直す: 実際の高さを測って、工事（表）の切れ目で改ページする。
 * 1 つの工事が 1 ページに収まらないときだけ、その表を行の途中で分ける（ブラウザの印刷に任せる）
 */
function paginateDetail(view: HTMLElement) {
  const sheets = [...view.querySelectorAll<HTMLElement>('.est-sheet.detail')];
  if (!sheets.length) return;
  const blocks = sheets.flatMap((s) => [...s.children].filter((c) => !c.classList.contains('est-title'))) as HTMLElement[];
  const title = sheets[0].querySelector('.est-title')!.cloneNode(true) as HTMLElement;
  for (const s of sheets) s.remove();
  // 用紙の上端から、最後の表の下端までが 297mm − 下の余白 14mm に収まるか（用紙は min-height で 297mm あるので中身の下端で測る）
  const limit = 297 * MM_PX - 14 * MM_PX - 4;
  let page: HTMLElement | null = null;
  const newPage = (first: boolean) => {
    page = h('div', { class: 'est-sheet detail' }, first ? title : h('div', { class: 'est-title small cont' }, '内　訳　書（つづき）'));
    view.appendChild(page);
  };
  newPage(true);
  for (const b of blocks) {
    page!.appendChild(b);
    const used = b.getBoundingClientRect().bottom - page!.getBoundingClientRect().top;
    if (used > limit && page!.children.length > 2) {
      b.remove();
      newPage(false);
      page!.appendChild(b);
    }
  }
}

/**
 * 資金計画書（A3 横）のプレビューを、入れ物の幅に合わせる。
 * 決まった倍率（0.78）のままだと、側パネルを開いた画面・ノート PC で紙の右側（資金計画書の見方・備考・押印欄）が切れていた。
 * 縦のスクロールバーが出たり消えたりで幅が行き来しないよう、スクロールバーの分はいつも引いておく。
 */
function fitFundingWidth(view: HTMLElement) {
  const sheet = view.querySelector<HTMLElement>('.est-sheet.funding');
  if (!sheet) return;
  const cs = getComputedStyle(view);
  const avail = view.getBoundingClientRect().width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 18;
  if (!(avail > 120)) return;
  const k = Math.max(0.2, Math.min(0.9, avail / (420 * MM_PX)));
  sheet.style.setProperty('--screen-fit', k.toFixed(4));
}

/** 資金計画書を A3 横 1 枚に収める（中身が高いときは全体を縮める） */
function fitFunding(view: HTMLElement) {
  const sheet = view.querySelector<HTMLElement>('.est-sheet.funding');
  if (!sheet) return;
  sheet.style.setProperty('--fit', '1');
  sheet.classList.add('measuring');
  const hgt = sheet.scrollHeight;
  sheet.classList.remove('measuring');
  const k = Math.min(1, (297 * MM_PX - 2) / Math.max(1, hgt));
  sheet.style.setProperty('--fit', k.toFixed(3));
}

/** 原価の入力（編集中）: 価格表の行は原価の上書き、追加の行・選択肢は原価と粗利係数 */
function costCell(l: LineResult, es: EstimateState, rerender: () => void): HTMLElement {
  const extra = es.choice.extras.find((x) => x.id === l.id);
  const custom = es.choice.customLines?.find((x) => x.id === l.id);
  const target = extra ?? custom;
  const changed = !target && es.choice.costOverride?.[l.id] != null;
  const cost = h('input', {
    type: 'number',
    class: `cost-in ${changed ? 'changed' : ''}`,
    step: 'any',
    value: Math.round(l.unitCost),
    title: changed ? `価格表の原価 ¥${yen(l.def?.cost ?? 0)} を上書き中（空にすると戻ります）` : '原価単価（税抜）。売価の単価 = 原価 ÷ 係数',
    onchange: (e: Event) => {
      const raw = (e.target as HTMLInputElement).value.trim();
      const v = Number(raw);
      if (target) {
        target.cost = v || 0;
        if (extra && extra.margin == null) extra.margin = 0.7;
      } else {
        const co = { ...(es.choice.costOverride ?? {}) };
        if (raw === '' || (l.def && Math.abs(v - l.def.cost) < 1e-9)) delete co[l.id];
        else co[l.id] = v;
        es.choice.costOverride = co;
      }
      rerender();
    },
  });
  const m = target ? (extra ? (extra.margin ?? 0.7) : custom!.margin) : (l.def?.margin ?? 0.7);
  const margin = target
    ? h('input', { type: 'number', class: 'margin-in', step: 0.01, min: 0.3, max: 1, value: m, title: '粗利係数（原価 ÷ 係数 = 売価）。0.7 = 粗利 30%、設備は 0.8', onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value) || 0.7; if (extra) extra.margin = v; else custom!.margin = v; rerender(); } })
    : h('span', { class: 'margin' }, `÷${m}`);
  return h('span', { class: 'cost-box' }, cost, margin, changed ? h('button', { class: 'linkbtn', title: '価格表の原価に戻す', onclick: () => { const co = { ...(es.choice.costOverride ?? {}) }; delete co[l.id]; es.choice.costOverride = co; rerender(); } }, '↺') : null);
}

/** 追加の行の内容（編集中は書き換え・削除できる） */
function extraDesc(l: LineResult, es: EstimateState, rerender: () => void): HTMLElement | null {
  if (!es.showAll) return null;
  const x = es.choice.extras.find((e) => e.id === l.id);
  if (!x) return null;
  return h(
    'span',
    { class: 'extra-desc' },
    h('input', { type: 'text', value: x.desc, onchange: (e: Event) => { x.desc = (e.target as HTMLInputElement).value; rerender(); } }),
    h('button', { class: 'linkbtn', title: 'この行を消す', onclick: () => { es.choice.extras = es.choice.extras.filter((e) => e.id !== x.id); rerender(); } }, '削除'),
  );
}

/** 工事に行を足す（造作・オプション）: 内容・数量・単位・原価・係数 → 売価は原価 ÷ 係数 */
function addRowForm(catId: string, es: EstimateState, rerender: () => void): HTMLElement {
  const spec = h('input', { type: 'text', placeholder: '仕様（例: 造作家具）', class: 'f-spec' }) as HTMLInputElement;
  const desc = h('input', { type: 'text', placeholder: '内容（例: テレビボード W2400 オーク突板）', class: 'f-desc' }) as HTMLInputElement;
  const qty = h('input', { type: 'number', value: 1, step: 'any', class: 'f-qty' }) as HTMLInputElement;
  const unit = h('select', { class: 'f-unit' }, ...['式', '箇所', '㎡', 'm', '枚', '組', '台', '坪'].map((u) => h('option', { value: u }, u))) as HTMLSelectElement;
  const cost = h('input', { type: 'number', placeholder: '原価', step: 'any', class: 'f-cost' }) as HTMLInputElement;
  const margin = h('input', { type: 'number', value: 0.7, step: 0.01, min: 0.3, max: 1, class: 'f-margin', title: '粗利係数' }) as HTMLInputElement;
  const price = h('span', { class: 'f-price' });
  const upd = () => (price.textContent = cost.value ? `→ 単価 ¥${yen(priceFromCost(Number(cost.value), Number(margin.value)))}` : '');
  cost.addEventListener('input', upd);
  margin.addEventListener('input', upd);
  return h(
    'div',
    { class: 'add-row-form' },
    spec,
    desc,
    qty,
    unit,
    cost,
    h('span', null, '÷'),
    margin,
    price,
    h('button', {
      class: 'btn sm',
      onclick: () => {
        if (!desc.value.trim() || !cost.value) {
          toast('内容と原価を入れてください', 'info');
          return;
        }
        const c = Number(cost.value);
        const mg = Number(margin.value) || 0.7;
        es.choice.extras.push({ id: `x${Date.now().toString(36)}`, cat: catId, spec: spec.value.trim() || '追加', desc: desc.value.trim(), unit: unit.value, price: priceFromCost(c, mg), cost: c, margin: mg, qty: Number(qty.value) || 1 });
        rerender();
      },
    }, '＋ 行を追加'),
  );
}

/**
 * 追加・増減を 1 か所で: 工事の種類 → 項目（その工事の価格表の行、または自由入力）→ コメント → 金額（税抜。マイナスで減額）。
 * 追加した行は内訳書のその工事の欄に「追加」として載り、御見積書の合計に入る。一覧と削除も同じ場所で（各工事の表まで行かなくてよい）
 */
function quickAddForm(es: EstimateState, rerender: () => void): HTMLElement {
  const catSel = h('select', null, ...CATEGORIES.map((c) => h('option', { value: c.id }, `${c.no}. ${c.name}`))) as HTMLSelectElement;
  const lineSel = h('select') as HTMLSelectElement;
  const desc = h('input', { type: 'text', placeholder: 'コメント（例: 造作カウンター 2.4m を追加）' }) as HTMLInputElement;
  const amount = h('input', { type: 'number', step: 1000, placeholder: '金額（税抜・円。減額はマイナス）' }) as HTMLInputElement;
  const fillLines = () => {
    clear(lineSel);
    const cat = CATEGORIES.find((c) => c.id === catSel.value);
    lineSel.appendChild(h('option', { value: '' }, '自由入力（コメントの内容で 1 行）'));
    for (const l of (cat?.lines ?? []).filter((x) => !x.when || (state.model && x.when(baseAreas(es.choice.grade))))) lineSel.appendChild(h('option', { value: l.id }, `${l.spec}｜${l.desc}`.slice(0, 64)));
  };
  fillLines();
  catSel.onchange = fillLines;
  lineSel.onchange = () => {
    const l = lineById(lineSel.value);
    if (l && !desc.value.trim()) desc.value = `${l.desc} の増減`;
  };
  const add = () => {
    const amt = Math.round(Number(amount.value));
    if (!desc.value.trim() || !amt) {
      toast('コメントと金額（税抜）を入れてください', 'info');
      return;
    }
    const l = lineById(lineSel.value);
    es.choice.extras.push({ id: `x${Date.now().toString(36)}`, cat: catSel.value, spec: l ? l.spec : amt < 0 ? '減額' : '追加', desc: desc.value.trim(), unit: '式', price: amt, cost: Math.round(amt * 0.7), qty: 1 });
    desc.value = '';
    amount.value = '';
    toast(`${amt < 0 ? '減額' : '追加'} ¥${yen(Math.abs(amt))} を入れました`, 'ok');
    rerender();
  };
  amount.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  const list = h('div', { class: 'qa-list' });
  for (const x of es.choice.extras) {
    const cat = CATEGORIES.find((c) => c.id === x.cat);
    const total = (x.margin ? priceFromCost(x.cost, x.margin) : x.price) * x.qty;
    list.appendChild(
      h(
        'div',
        { class: `qa-row ${total < 0 ? 'neg' : ''}` },
        h('span', { class: 'qa-cat' }, cat?.name ?? x.cat),
        h('span', { class: 'qa-desc' }, `${x.spec && x.spec !== '追加' && x.spec !== '減額' ? `${x.spec}　` : ''}${x.desc}${x.qty !== 1 ? `（${x.qty}${x.unit}）` : ''}`),
        h('span', { class: 'qa-amt' }, `${total < 0 ? '△' : ''}¥${yen(Math.abs(total))}`),
        h('button', { class: 'linkbtn', title: 'この行を消す', onclick: () => { es.choice.extras = es.choice.extras.filter((e) => e.id !== x.id); rerender(); } }, '削除'),
      ),
    );
  }
  const sum = es.choice.extras.reduce((t, x) => t + (x.margin ? priceFromCost(x.cost, x.margin) : x.price) * x.qty, 0);
  return h(
    'div',
    { class: 'quick-add' },
    h('div', { class: 'qa-grid' }, field('工事の種類', catSel), field('項目', lineSel)),
    field('コメント（内容）', desc),
    h('div', { class: 'qa-grid' }, field('金額（税抜・1 式）', amount), h('div', { class: 'btn-row', style: 'align-items:flex-end' }, h('button', { class: 'btn sm dark', onclick: add }, '＋ 追加する'))),
    h('p', { class: 'hint' }, '内訳書のその工事の欄に「追加」として載り、御見積書の合計に入ります。減額はマイナスの金額で。原価は売価の 7 割として粗利を計算します（内訳書の編集で直せます）。'),
    list.children.length ? list : h('p', { class: 'hint' }, 'まだ追加・増減はありません'),
    list.children.length ? h('div', { class: 'qa-sum' }, `合計 ${sum < 0 ? '△' : ''}¥${yen(Math.abs(sum))}（税抜）`) : null,
  );
}

/** 資金計画書 */
function fundingSheet(c: Computed): HTMLElement {
  const f = c.funding;
  const t = computeFunding(f);
  const row = (r: FundRow) => h('tr', null, h('td', { class: 'lbl' }, r.label, r.note ? h('span', { class: 'note' }, r.note) : null), h('td', { class: 'amt' }, r.star && !r.amount ? '★' : fmt(r.amount)), h('td', { class: 'yen' }, '円'));
  const block = (title: string, rows: HTMLElement[], foot: HTMLElement[] = []) => h('table', { class: 'fp-block' }, h('thead', null, h('tr', null, h('th', { colspan: 3 }, title))), h('tbody', null, ...rows), foot.length ? h('tfoot', null, ...foot) : null);
  const tot = (label: string, v: number, cls = '') => h('tr', { class: `tot ${cls}` }, h('td', { class: 'lbl' }, label), h('td', { class: 'amt' }, yen(v)), h('td', { class: 'yen' }, '円'));
  const specCols = [0, 1, 2].map((col) => h('ul', { class: 'spec-col' }, ...STANDARD_SPEC.filter((s) => s.col === col).map((s) => h('li', { class: s.on.includes(f.series) ? 'on' : '' }, h('span', { class: 'dot' }, s.on.includes(f.series) ? '●' : ''), s.label))));
  return h(
    'div',
    { class: 'est-sheet funding' },
    h(
      'div',
      { class: 'fp-head' },
      h('div', { class: 'fp-title' }, `${state.customer || '〇〇様'} 邸　資金計画書`),
      h('div', { class: 'fp-series' }, `${f.series}シリーズ`),
      h('div', { class: 'fp-site' }, h('span', null, '建築場所'), f.address || ''),
      h('div', { class: 'fp-meta' }, h('span', null, f.stage || ''), h('span', null, f.dateLabel), h('span', null, f.version)),
      h('div', { class: 'fp-issuer' }, state.logo ? h('img', { src: state.logo }) : null, h('div', null, h('b', null, companyInfo().name), companyInfo().tel ? `　TEL ${companyInfo().tel}` : '', companyInfo().designer ? `　担当 ${companyInfo().designer}` : '')),
    ),
    h(
      'div',
      { class: 'fp-grid' },
      h(
        'div',
        { class: 'fp-col' },
        block('①建物本体工事', [h('tr', null, h('td', { class: 'lbl' }, `仕様 ${f.series}シリーズ　施工面積 ${num(c.areas.constTsubo)} 坪 × 坪単価 ${yen(Math.round(t.body / Math.max(0.01, c.areas.constTsubo)))} 円`), h('td', { class: 'amt' }, yen(t.body)), h('td', { class: 'yen' }, '円'))]),
        block('②付帯工事費用', f.attached.filter((r) => r.label).map(row), [tot('小計②', t.sub2), tot('建物工事費用（税抜）①＋②', t.buildingExTax), tot('消費税', t.tax), tot('請負工事費（税込）', t.contract, 'strong')]),
        block('③追加変更工事 項目', f.changes.filter((r) => r.label).map(row), [tot('小計③', t.sub3), tot('消費税', t.changesTax), tot('追加変更工事費（税込）', t.changesInc), tot('建築請負工事費（税込）①＋②＋③', t.buildingContract, 'strong')]),
      ),
      h(
        'div',
        { class: 'fp-col' },
        block('④土地費用', f.land.map(row), [tot('小計④', t.sub4)]),
        block('⑤その他工事費', f.other.filter((r) => r.label).map(row), [tot('小計⑤', t.sub5)]),
        block('⑥ローン諸経費', f.loanFees.map(row), [tot('小計⑥', t.sub6)]),
        h('table', { class: 'fp-block grand' }, h('tbody', null, tot('総合計（税込）①＋②＋③＋④＋⑤＋⑥', t.grand, 'grand'))),
      ),
      h(
        'div',
        { class: 'fp-col notes' },
        h('div', { class: 'fp-flags' }, h('span', null, `準防火地域：${f.site.fireZone ? '該当' : '非該当'}`), h('span', null, `建物構造：${f.structure}`), h('span', null, `排水：${f.site.sewer}`), h('span', null, `階数：${f.site.floors}`), h('span', null, `給湯：${f.site.waterHeater}`), h('span', null, `長期優良：${f.site.longLife}`), h('span', null, `太陽光：${f.site.pv}`), h('span', null, `断熱材：${f.site.insul}`)),
        h('div', { class: 'fp-notes-title' }, '資金計画書の見方'),
        h(
          'ul',
          { class: 'fp-notes' },
          h('li', null, 'これは計画書になります。建築にかかる金額費用の目安としてお使いください。'),
          h('li', null, 'ウッドデッキ外構工事等は本体工事に含まれていません。⑤の項目に入ります。'),
          h('li', null, '地盤改良工事費は間取りが確定後、地盤調査をした後に金額が確定となります。かからない場合もあれば 100 万以上かかる場合もあります。'),
          h('li', null, '工事が進んでから深基礎・残土処理・盛土費等が別途かかる可能性があります。金額は事後報告になる場合もありますので何卒ご理解いただけたら幸いです。'),
          h('li', null, '①の建物本体価格以外の金額は全て概算となります。予算取りに関しては仕様決定後、見積もり・清算させていただきます。'),
          h('li', null, '追加変更工事とその他の諸経費はお客様のご要望や土地の条件等によって差が生じやすい項目です。予算どりが足りないと感じた場合担当者にご相談下さい。'),
          h('li', null, '市納金（上下水道宅内引き込み費用）は各市町村の指定業者によって異なります。上記費用は弊社手配の場合最終金にてご精算となります。'),
          h('li', null, '本見積金額は提出時より 1 カ月の有効期限となります。商品・諸費用については仕様の変更や市場の状況により価格の改定が予告なく行われることがございます。'),
        ),
        h('div', { class: 'fp-notes-title' }, '⑤その他工事費のご説明'),
        h('ul', { class: 'fp-notes' }, h('li', null, '現場管理費 … 仮囲い・仮設光熱費・仮設トイレ等'), h('li', null, '設計監理料 … 耐震・採光計算・確認申請費・設計図書作成・検査立会・製本代等')),
        h('div', { class: 'fp-notes-title' }, '⑥ローン諸経費のご説明'),
        h('ul', { class: 'fp-notes' }, h('li', null, '★住宅ローンの金利・融資条件・お借入れ可能額はお借り入れ先や審査によって変動します。あくまで目安としてご利用下さい。'), h('li', null, '★固定資産税・登記費用などは概算額です。購入される土地によって異なります。'), h('li', null, '★火災保険料は概算となります。保険会社・申込時期・融資申込金融機関により異なります。')),
      ),
    ),
    h(
      'div',
      { class: 'fp-bottom' },
      h('div', { class: 'fp-spec' }, h('div', { class: 'fp-notes-title' }, '標準仕様　※●は標準仕様です。'), h('div', { class: 'spec-cols' }, h('div', null, h('div', { class: 'spec-h' }, '構造関連'), specCols[0]), h('div', null, h('div', { class: 'spec-h' }, '性能・設備・アフター関連'), specCols[1]), h('div', null, h('div', { class: 'spec-h' }, 'デザイン関連'), specCols[2]))),
      h(
        'div',
        { class: 'fp-loans' },
        h('div', { class: 'fp-notes-title' }, '備考'),
        h('table', { class: 'fp-remarks' }, h('tbody', null, h('tr', null, h('th', null, '作成日'), h('td', null, f.dateLabel)), h('tr', null, h('th', null, '版'), h('td', null, f.version)), h('tr', null, h('th', null, '区分'), h('td', null, f.stage || '')), h('tr', null, h('th', null, '担当'), h('td', null, companyInfo().designer || '')))),
        h('div', { class: 'fp-sign' }, h('span', null, '担当　　印'), h('span', null, '上長　　印'), h('span', null, '代表　　印')),
      ),
    ),
  );
}

/** 発行者（会社情報）。未入力の項目はブラウザに覚えた前回の値を使う */
function companyInfo(): { name: string; rep: string; address: string; tel: string; designer: string } {
  let saved: Record<string, string> = {};
  try {
    saved = JSON.parse(localStorage.getItem('companyInfo') ?? '{}');
  } catch {
    saved = {};
  }
  return {
    name: state.company || saved.name || '株式会社ホームランディック',
    rep: state.companyRep ?? saved.rep ?? '代表取締役　伊岐見 恭子',
    address: state.companyAddress ?? saved.address ?? '',
    tel: state.tel ?? saved.tel ?? '',
    designer: state.designer ?? saved.designer ?? '',
  };
}

function companyForm(rerender: () => void): HTMLElement {
  const co = companyInfo();
  const remember = () => {
    try {
      localStorage.setItem('companyInfo', JSON.stringify({ name: state.company, rep: state.companyRep, address: state.companyAddress, tel: state.tel, designer: state.designer }));
    } catch {
      // 保存できない環境
    }
  };
  const inp = (label: string, value: string, set: (v: string) => void, placeholder = '') =>
    field(label, h('input', { type: 'text', value, placeholder, onchange: (e: Event) => { set((e.target as HTMLInputElement).value); remember(); rerender(); } }));
  return h(
    'div',
    null,
    inp('会社名', co.name, (v) => (state.company = v)),
    inp('代表者', co.rep, (v) => (state.companyRep = v), '代表取締役　〇〇 〇〇'),
    inp('住所', co.address, (v) => (state.companyAddress = v), '愛知県小牧市…'),
    inp('電話', co.tel, (v) => (state.tel = v), '0568-00-0000'),
    inp('担当者', co.designer, (v) => (state.designer = v), '設計担当　〇〇'),
    h('p', { class: 'hint' }, '御見積書・資金計画書の発行者欄に入ります。入力した内容はこのブラウザに記憶され、次のプロジェクトでも使われます。'),
  );
}

function csvOf(c: Computed): string {
  const lines = ['工事,仕様,内容,数量,単位,単価,金額,原価単価'];
  for (const cat of c.est.categories) for (const l of cat.lines) if (l.amount !== 0) lines.push([cat.def.name, l.spec, l.desc, l.qty, l.unit, l.unitPrice, l.amount, l.unitCost].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','));
  lines.push(`"小計",,,,,,${c.est.subtotal}`, `"消費税",,,,,,${c.est.tax}`, `"合計",,,,,,${c.est.total}`);
  return '﻿' + lines.join('\n');
}

export const estimateStep: Step = {
  id: 'estimate',
  label: '見積・資金計画',
  short: '見積',
  needsModel: true,
  uses3d: false,
  unmount() {
    setPrintPage(null);
    widthWatch?.disconnect();
    widthWatch = null;
  },
  mount(ctx: StepCtx) {
    const es = ensure();
    const view = h('div', { class: 'est-view' });
    ctx.stage.appendChild(view);
    // 画面の幅・側パネルの開閉が変わったら、資金計画書を幅に合わせ直す
    widthWatch?.disconnect();
    widthWatch = new ResizeObserver(() => fitFundingWidth(view));
    widthWatch.observe(view);
    // 書類・根拠シートは拡大縮小できる入れ物に入れる（Ctrl＋ホイール・ピンチ・右下の ＋ －）
    const zp = zoomPane(view);
    const sheets = zp.content;
    type Which = 'quote' | 'detail' | 'funding' | 'basis';
    let which: Which = 'quote';
    let shownWhich: Which | null = null;
    const panel = h('div', null);
    /** 数量の根拠シートを開いて、その項目のシートまで送る */
    const goBasis = (id: BasisSheetId | null) => {
      which = 'basis';
      render();
      if (id) requestAnimationFrame(() => document.getElementById(`basis-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    };
    /** 選択肢を足すフォームを開いている group */
    let addingGroup: string | null = null;
    /**
     * 仕様の選択を変える。コーディネートの商品に連動している項目は、同じ見積の行になる商品にコーディネート側も合わせる
     * （合う商品が無ければコーディネートの連動を外して、見積の選択を優先）
     */
    const setGroup = (group: string, lineId: string) => {
      es.choice.groups[group] = lineId;
      const fin = { ...(state.design.finishes ?? {}) };
      let touched = false;
      for (const cat of FINISH_CATEGORIES) {
        const p = selectedProduct(cat, state.design);
        if (p.estimate?.group !== group || fin[cat.id] == null) continue;
        const match = cat.products.find((x) => x.estimate?.group === group && x.estimate.line === lineId);
        if (match) fin[cat.id] = match.id;
        else delete fin[cat.id];
        touched = true;
      }
      if (touched) {
        state.design = { ...state.design, finishes: fin };
        emit('design');
      }
    };
    const customOptionForm = (group: string, base: string, catId: string, margin0: number, unit0: string) => {
      const desc = h('input', { type: 'text', placeholder: '商品（例: YKK AP APW 430 トリプルガラス）' }) as HTMLInputElement;
      const cost = h('input', { type: 'number', placeholder: '原価（単位あたり）', step: 'any' }) as HTMLInputElement;
      const margin = h('input', { type: 'number', value: margin0, step: 0.01, min: 0.3, max: 1, title: '粗利係数' }) as HTMLInputElement;
      return h(
        'div',
        { class: 'custom-opt' },
        desc,
        h('div', { class: 'row2' }, cost, margin),
        h('p', { class: 'hint' }, `数量は今の選択と同じ（${unit0}）。売価の単価 = 原価 ÷ 係数`),
        h('button', {
          class: 'btn sm',
          onclick: () => {
            if (!desc.value.trim() || !cost.value) {
              toast('商品と原価を入れてください', 'info');
              return;
            }
            const id = `c${Date.now().toString(36)}`;
            const baseLine = CATEGORIES.flatMap((c) => c.lines).find((x) => x.id === base);
            es.choice.customLines = [...(es.choice.customLines ?? []), { id, group, cat: catId, base, spec: baseLine?.spec ?? '', desc: desc.value.trim(), unit: unit0, cost: Number(cost.value), margin: Number(margin.value) || margin0 }];
            setGroup(group, id);
            addingGroup = null;
            render();
          },
        }, 'この選択肢を追加して選ぶ'),
      );
    };
    const render = () => {
      const c = compute(es);
      clear(sheets);
      // 書類の種類を切り替えたときは全体（100%）に戻す（同じ書類の編集中は倍率を保つ）
      if (shownWhich !== which) {
        shownWhich = which;
        zp.reset();
      }
      setPrintPage(which === 'funding' || which === 'basis' ? 'A3 landscape' : 'A4 portrait');
      if (which === 'quote') sheets.appendChild(quoteSheet(c));
      else if (which === 'detail') {
        for (const s of detailSheets(c, es, render)) sheets.appendChild(s);
        paginateDetail(sheets);
      } else if (which === 'basis') {
        // 数量の根拠: 図面に色を塗って「なぜこの数量か」を示す A3 シート（床面積・外壁・屋根・内部）
        const notes = suggestOptions(state.model!, c.areas, es.choice).map((sg) => `${sg.label}：${sg.reason}`);
        const bs = basisSheets(state.model!, takeoffOpts(es.choice.grade), sheetInfo('数量の根拠'), { overrides: es.areasOverride, notes });
        sheets.appendChild(h('div', { class: 'basis-lead' }, h('b', null, '数量の根拠'), '　色を塗った範囲が、その数量として拾った所です。数字を見比べなくても、図面と色で「なぜこの数量か」を確かめられます。上書きした数量は表の右端に出ます。拡大は Ctrl＋ホイール・ピンチ・右下の ＋。'));
        for (const sh of bs) sheets.appendChild(h('div', { class: 'sheet wide basis', id: `basis-${sh.id}`, html: sh.svg }));
      } else {
        sheets.appendChild(fundingSheet(c));
        fitFunding(sheets);
        fitFundingWidth(view);
      }
      renderPanel(c);
      emit('estimate');
    };
    const renderPanel = (c: Computed) => {
      clear(panel);
      const { areas, base, est, funding } = c;
      // 面積・数量
      const areaBody = h('div', { class: 'area-grid' });
      let lastGroup = '';
      // 地下・途中の床の欄は、それがある家だけ
      for (const fdef of areaFieldsFor(base, es.areasOverride)) {
        if (fdef.group !== lastGroup) {
          lastGroup = fdef.group;
          areaBody.appendChild(h('div', { class: 'area-group' }, fdef.group));
        }
        const v = areas[fdef.key] as number;
        const auto = base[fdef.key] as number;
        const changed = es.areasOverride[fdef.key] != null && Math.abs(v - auto) > 1e-9;
        const input = h('input', {
          type: 'number',
          step: 'any',
          value: num(v, 2),
          class: changed ? 'changed' : '',
          onchange: (e: Event) => {
            const nv = Number((e.target as HTMLInputElement).value);
            if (Math.abs(nv - auto) < 1e-9) delete (es.areasOverride as Record<string, unknown>)[fdef.key];
            else (es.areasOverride as Record<string, unknown>)[fdef.key] = nv;
            render();
          },
        });
        const sheetId = basisSheetFor(fdef.key);
        const why = sheetId ? h('button', { class: 'linkbtn why', title: 'この数量の根拠を図面で見る', onclick: () => goBasis(sheetId) }, '根拠') : h('span', null);
        areaBody.appendChild(h('label', { class: 'area-row', title: [changed ? `図面からの値: ${num(auto)}` : '', fdef.how ?? ''].filter(Boolean).join('\n') }, h('span', { class: 'lbl' }, fdef.label, fdef.est && !changed ? h('span', { class: 'est-mark' }, '推定') : null), input, h('span', { class: 'unit' }, fdef.unit), changed ? h('button', { class: 'linkbtn', title: '図面からの値に戻す', onclick: () => { delete (es.areasOverride as Record<string, unknown>)[fdef.key]; render(); } }, '↺') : why));
      }
      // 数量の根拠（図面で確かめる）: 4 枚のシートへのボタン
      const basisNav = h(
        'div',
        { class: 'basis-nav' },
        ...([
          ['area', '床面積・施工面積', '各階の平面図に、入る所・入れない所・足す所を色分け'],
          ['wall', '外壁面積', '方位ごとの立面に、基礎・各階・パラペットの帯と ㎡'],
          ['roof', '屋根・軒天・断熱', '屋根の平面と軒の出の帯、張り出しの床下、ガレージの上'],
          ['interior', '床仕上げ・建具', 'フローリング・フロアタイル・畳・土間の色分けと建具の位置'],
          ...(base.rcArea != null ? [['basement', '地下（RC造）', '躯体・深基礎・山留め・掘削の寸法と式']] : []),
        ] as [BasisSheetId, string, string][]).map(([id, lbl, desc]) => h('button', { class: `btn sm ${which === 'basis' ? 'ghost' : ''}`, title: desc, onclick: () => goBasis(id) }, lbl)),
      );
      const optBody = h('div', { class: 'opt-grid' }, ...AREA_OPTIONS.map((o) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: !!areas[o.key], onchange: (e: Event) => { (es.areasOverride as Record<string, unknown>)[o.key] = (e.target as HTMLInputElement).checked; render(); } }), o.label)));
      // この間取りで検討するオプション（読み取った間取りから理由つきで提案。入れる／外すはここで）
      const sugBody = h('div', { class: 'sug-list' });
      for (const sg of suggestOptions(state.model!, areas, es.choice)) {
        const toggle = (on: boolean) => {
          if (sg.lineId) {
            if (on) es.choice.qty[sg.lineId] = sg.qty ?? 1;
            else delete es.choice.qty[sg.lineId];
          } else if (sg.flag) (es.areasOverride as Record<string, unknown>)[sg.flag] = on;
          render();
        };
        const canToggle = !!(sg.lineId || sg.flag);
        sugBody.appendChild(
          h(
            'div',
            { class: `sug-row ${sg.applied ? 'on' : ''}` },
            h('div', { class: 'sug-main' }, h('b', null, sg.label), h('div', { class: 'hint' }, sg.reason)),
            canToggle ? h('button', { class: `btn xs ${sg.applied ? 'ghost' : 'dark'}`, onclick: () => toggle(!sg.applied) }, sg.applied ? '外す' : '入れる') : h('span', { class: 'sug-auto' }, sg.separate ? '別途' : '自動'),
          ),
        );
      }
      if (!sugBody.children.length) sugBody.appendChild(h('div', { class: 'hint' }, 'この間取りで特に検討するオプションはありません'));
      // 仕様の選択（group）
      const groupBody = h('div', { class: 'group-list' });
      const seen = new Set<string>();
      for (const cat of CATEGORIES)
        for (const l of cat.lines) {
          if (!l.group || seen.has(l.group)) continue;
          seen.add(l.group);
          const group = l.group;
          const options = groupOptions(group, es.choice);
          const cur = es.choice.groups[group] ?? defaultGroups(es.choice.grade)[group];
          const driven = finishDrivenGroups().has(group);
          // コーディネートで選んだ商品に連動している項目も、ここで選び直せる（コーディネート側の選択も合わせて変える）
          // 選択肢は商品名だけ（狭い欄で価格まで入れると名前が切れる）。価格は右の札に
          const curOpt = options.find((o) => o.id === cur);
          const price = h('span', { class: 'spec-price' }, curOpt ? `¥${yen(curOpt.price)}/${curOpt.unit}` : '');
          const sel = h('select', { onchange: (e: Event) => { setGroup(group, (e.target as HTMLSelectElement).value); render(); } }, ...options.map((o) => h('option', { value: o.id, selected: o.id === cur, title: `¥${yen(o.price)}/${o.unit}` }, `${o.custom ? '［追加］' : ''}${o.desc}`)));
          const selRow = h('div', { class: 'spec-row' }, sel, price);
          const addOpt = h('button', { class: 'linkbtn', title: '新しいメーカー・商品を選択肢に足す（例: サッシに APW 430、エクセルシャノン）。原価を入れると売価は原価 ÷ 係数', onclick: () => { addingGroup = addingGroup === group ? null : group; render(); } }, '＋ 選択肢を追加');
          groupBody.appendChild(field(GROUP_LABEL[group] ?? group, h('div', null, selRow, h('div', { class: 'grp-tools' }, addOpt, driven ? h('span', { class: 'hint' }, 'コーディネートの商品と連動') : null), addingGroup === group ? customOptionForm(group, l.id, cat.id, l.margin ?? 0.7, l.unit) : null)));
        }
      // 資金計画
      const fundBody = h('div', { class: 'fund-form' });
      const rowsEditor = (title: string, rows: FundRow[]) => {
        const box = h('div', { class: 'fund-rows' }, h('div', { class: 'area-group' }, title));
        for (const r of rows) {
          const lbl = h('input', { type: 'text', class: 'lbl', value: r.label, placeholder: '項目', onchange: (e: Event) => { r.label = (e.target as HTMLInputElement).value; render(); } });
          const amt = h('input', { type: 'number', step: 1000, value: r.amount || '', placeholder: r.star ? '★' : '0', onchange: (e: Event) => { r.amount = Number((e.target as HTMLInputElement).value) || 0; render(); } });
          box.appendChild(h('div', { class: 'fund-row' }, lbl, amt, h('span', { class: 'unit' }, '円')));
        }
        return box;
      };
      fundBody.append(
        field('建築場所', h('input', { type: 'text', value: funding.address, onchange: (e: Event) => { funding.address = (e.target as HTMLInputElement).value; render(); } })),
        h('div', { class: 'row2' }, field('作成日', h('input', { type: 'text', value: funding.dateLabel, onchange: (e: Event) => { funding.dateLabel = (e.target as HTMLInputElement).value; render(); } })), field('版', h('input', { type: 'text', value: funding.version, onchange: (e: Event) => { funding.version = (e.target as HTMLInputElement).value; render(); } }))),
        field('①本体工事（税抜）', h('input', { type: 'number', value: funding.bodyOverride ?? funding.body, onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); funding.bodyOverride = Math.abs(v - funding.body) < 1 ? undefined : v; render(); } }), funding.bodyOverride != null ? `見積の小計 ¥${yen(funding.body)} を上書き中` : '見積の小計から自動'),
        rowsEditor('②付帯工事費用', funding.attached),
        rowsEditor('③追加変更工事', funding.changes),
        rowsEditor('④土地費用', funding.land),
        rowsEditor('⑤その他工事費', funding.other),
        rowsEditor('⑥ローン諸経費', funding.loanFees),
        field('備考（区分）', h('select', { onchange: (e: Event) => { funding.stage = (e.target as HTMLSelectElement).value; render(); } }, ...['初回提案', '再提案', '契約時', '変更後'].map((v) => h('option', { value: v, selected: v === (funding.stage ?? '初回提案') }, v)))),
        h('div', { class: 'row2' }, field('排水', h('select', { onchange: (e: Event) => { funding.site.sewer = (e.target as HTMLSelectElement).value; render(); } }, ...['下水', '浄化槽', '汲み取り'].map((v) => h('option', { value: v, selected: v === funding.site.sewer }, v)))), field('準防火地域', h('select', { onchange: (e: Event) => { funding.site.fireZone = (e.target as HTMLSelectElement).value === '1'; render(); } }, h('option', { value: '0', selected: !funding.site.fireZone }, '非該当'), h('option', { value: '1', selected: funding.site.fireZone }, '該当')))),
      );
      // 契約前チェック（社内用。台帳 S10）: 見積の選択中の行と資金計画から「抜け」を探す
      const pcLines = est.categories.flatMap((cat) => cat.lines.map((l) => ({ desc: l.desc, spec: l.spec, selected: l.selected, amount: l.amount })));
      const pcItems = contractPrecheck(pcLines, funding, es.precheckNa ?? {});
      const pcSum = precheckSummary(pcItems);
      const pcBody = h(
        'div',
        { class: 'precheck' },
        h('p', { class: 'hint', style: 'margin-top:0' }, '契約前に、見積と資金計画の「抜け」を社内で確かめる一覧です（資料・見積書には出ません）。お客様手配・不要の項目は「対象外」にすると件数から外れます。'),
        ...pcItems.map((it) =>
          h(
            'div',
            { class: `pc-row ${it.status}` },
            h('span', { class: 'pc-mark' }, it.status === 'ok' ? '✓' : it.status === 'warn' ? '⚠' : '－'),
            h('div', { class: 'pc-main' }, h('div', { class: 'pc-label' }, it.label, it.amount ? h('span', { class: 'pc-amt' }, `¥${yen(it.amount)}`) : null), h('div', { class: 'hint' }, it.note)),
            h(
              'button',
              {
                class: 'btn xs ghost',
                title: it.status === 'na' ? 'チェックの対象に戻す' : 'お客様手配・不要として件数から外す',
                onclick: () => {
                  const na = { ...(es.precheckNa ?? {}) };
                  if (na[it.id]) delete na[it.id];
                  else na[it.id] = true;
                  es.precheckNa = na;
                  render();
                },
              },
              it.status === 'na' ? '戻す' : '対象外',
            ),
          ),
        ),
      );
      // 月々の支払い試算（スタッフ用。台帳 S3）: 資金計画書の総合計から
      const grand = computeFunding(funding).grand;
      const sim = es.loanSim ?? (es.loanSim = { downMan: 0, ratePct: 1.0, years: 35, bonusMan: 0, incomeMan: 0 });
      const plan = loanPlan({ grand, ...sim });
      const simNum = (label: string, key: keyof typeof sim, step: number, min: number, max: number, hint?: string) =>
        field(label, h('input', { type: 'number', step, min, max, value: sim[key], onchange: (e: Event) => { sim[key] = Math.max(min, Math.min(max, Number((e.target as HTMLInputElement).value) || 0)); render(); } }), hint);
      const table = loanTable({ grand, ...sim });
      const ratioNote = plan.ratio == null ? '' : `・返済負担率 ${plan.ratio}%${plan.ratio > 35 ? '（35% 超: 審査の目安を超える）' : plan.ratio > 25 ? '（25% 超: 余裕を見たい）' : ''}`;
      const loanBody = h(
        'div',
        { class: 'loan-sim' },
        h('p', { class: 'hint', style: 'margin-top:0' }, `資金計画書の総合計 ¥${yen(grand)} から。元利均等・ボーナス払いは年 2 回。スタッフの目安用で、資料・体験リンクには出ません。`),
        h('div', { class: 'row2' }, simNum('頭金（万円）', 'downMan', 10, 0, 100000), simNum('金利（%）', 'ratePct', 0.05, 0, 10)),
        h('div', { class: 'row2' }, simNum('返済年数', 'years', 1, 1, 50), simNum('ボーナス払い（万円／回）', 'bonusMan', 1, 0, 1000)),
        simNum('年収（万円・任意）', 'incomeMan', 10, 0, 100000, '入れると返済負担率（年間返済 ÷ 年収）を出します'),
        h(
          'div',
          { class: 'loan-result' },
          h('div', { class: 'big' }, `月々 ¥${yen(plan.monthly)}`, plan.bonus ? h('span', { class: 'hint' }, `　＋ボーナス月 ¥${yen(plan.bonus)}`) : null),
          h('div', { class: 'hint' }, `借入 ¥${yen(plan.principal)}・年間 ¥${yen(plan.yearly)}・総返済 ¥${yen(plan.total)}（利息 ¥${yen(plan.interest)}）${ratioNote}`),
        ),
        h(
          'table',
          { class: 'loan-table' },
          h('thead', null, h('tr', null, h('th', null, '金利 ＼ 年数'), ...table[0].cells.map((c) => h('th', null, `${c.years} 年`)))),
          h('tbody', null, ...table.map((r) => h('tr', { class: Math.abs(r.rate - sim.ratePct) < 0.001 ? 'cur' : '' }, h('th', null, `${r.rate.toFixed(1)}%`), ...r.cells.map((c) => h('td', null, `¥${yen(c.monthly)}`))))),
        ),
        h(
          'div',
          { class: 'btn-row' },
          h(
            'button',
            {
              class: 'btn sm',
              title: '資金計画書の「変動金利：銀行ローンの場合」の行に、借入額・年数・金利を入れます',
              onclick: () => {
                const l = funding.loans[0];
                if (l) {
                  l.amountMan = Math.round(plan.principal / 10000);
                  l.years = sim.years;
                  l.rate = sim.ratePct;
                }
                toast('資金計画書のローン欄（変動金利の行）に入れました', 'ok');
                render();
              },
            },
            '資金計画書のローン欄に入れる',
          ),
        ),
      );
      panel.append(
        h('h2', null, '見積・資金計画'),
        section('シリーズ', segmented([{ value: 'P', label: 'Pシリーズ' }, { value: 'S', label: 'Sシリーズ' }], es.choice.grade, (g) => { es.choice = newChoice(g, baseAreas(g)); render(); })),
        section('表示', segmented([{ value: 'quote', label: '御見積書' }, { value: 'detail', label: '内訳書' }, { value: 'funding', label: '資金計画書' }, { value: 'basis', label: '数量の根拠' }], which, (w) => { which = w; render(); })),
        h('div', { class: 'est-total-card' }, h('div', { class: 'k' }, '見積合計（税込）'), h('div', { class: 'v' }, `¥${yen(est.total)}`), h('div', { class: 's' }, `税抜 ¥${yen(est.subtotal)}　粗利 ${est.subtotal ? Math.round((1 - est.cost / est.subtotal) * 100) : 0}%`), h('div', { class: 's per', title: '坪単価 = 税抜の金額 ÷ 面積。施工面積はポーチ・バルコニー・吹抜・車庫を含む面積、延床は床面積の合計' }, `坪単価　施工 ¥${yen(Math.round(est.perTsuboConst))}　／　延床 ¥${yen(Math.round(est.perTsubo))}`)),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: () => window.print() }, '印刷・PDF'), h('button', { class: 'btn', onclick: () => download('data:text/csv;charset=utf-8,' + encodeURIComponent(csvOf(c)), `${state.name}_見積.csv`) }, 'CSV'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!es.showAll, onchange: (e: Event) => { es.showAll = (e.target as HTMLInputElement).checked; if (es.showAll) which = 'detail'; render(); } }), '内訳を編集（全行表示）')),
        field('端数調整', segmented([{ value: '10000', label: '万円単位' }, { value: '1000', label: '千円単位' }, { value: '0', label: 'なし' }], String(es.choice.roundUnit ?? 10000), (v) => { es.choice.roundUnit = Number(v); render(); }), est.adjust ? `税抜 ¥${yen(est.rawSubtotal)} → △${yen(-est.adjust)} 切り捨て` : '切り捨てなし'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: es.customerView !== false, onchange: (e: Event) => { es.customerView = (e.target as HTMLInputElement).checked; render(); } }), 'お客様向け（内訳書の数量・単位・単価を隠す）'),
        fold('追加・増減（概算で入れる）', { open: true, meta: es.choice.extras.length ? `${es.choice.extras.length} 行` : '' }, quickAddForm(es, render)),
        ...planChangeFold(c),
        fold('会社情報・担当', { open: false, meta: companyInfo().designer || companyInfo().name }, companyForm(render)),
        fold('数量の根拠（図面で確かめる）', { open: which === 'basis' || Object.keys(es.areasOverride).length === 0, meta: base.rcArea != null ? '5 枚' : '4 枚' }, h('p', { class: 'hint', style: 'margin-top:0' }, '平面図・立面図に色を塗って、どこを拾ってその数量になったかを示します。数字の見比べではなく、図面で確かめるための社内用のシートです（印刷は A3 横）。'), basisNav),
        fold('面積・数量（図面から自動）', { open: false, meta: `延床 ${num(areas.totalTsubo)} 坪 ／ 施工 ${num(areas.constTsubo)} 坪` }, h('div', { class: 'btn-row', style: 'margin-bottom:6px' }, h('button', { class: 'btn sm', onclick: () => goBasis('area') }, '図面で根拠を見る'), h('span', { class: 'hint' }, '各行の「根拠」でその項目のシートへ')), areaBody, h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { es.areasOverride = {}; render(); } }, 'すべて図面の値に戻す'))),
        fold('この間取りで検討するオプション', { open: true, meta: `${sugBody.querySelectorAll('.sug-row').length} 件` }, sugBody),
        fold('仕様の選択', { open: true, meta: `${Object.keys(GROUP_LABEL).length} 項目` }, groupBody),
        fold('任意の項目', { open: false }, optBody),
        fold('資金計画書の入力', { open: which === 'funding', meta: `総合計 ¥${yen(computeFunding(funding).grand)}` }, fundBody),
        ...(FEATURES.meetingDocs
          ? [fold('契約前チェック（社内用）', { open: pcSum.warn > 0 && which === 'funding', meta: pcSum.text }, pcBody), fold('月々の支払い試算（スタッフ用）', { open: false, meta: `月々 ¥${yen(plan.monthly)}` }, loanBody)]
          : []),
      );
    };
    ctx.side.appendChild(panel);
    try {
      render();
    } catch (e) {
      console.error(e);
      toast('見積の計算に失敗しました', 'error');
    }
  },
};
