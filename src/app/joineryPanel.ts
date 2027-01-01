/**
 * 3D の「家具」の道具の中の、造作の欄（寸法を mm で入れる・納まり・ぶつかりの知らせ・型の保存と呼び出し）。
 * 形の計算は core/joinery.ts。ここは画面と、型の保存（この端末の中。ファイルに書き出して、ほかの端末で読める）だけ。
 */
import { joineryClash, joineryDefault, joineryLabel, normalizeJoinery, facingWalls, sideWalls, slideJoinery, JOINERY_KINDS } from '../core/joinery';
import type { BuiltinVariant, Floor, FurnitureItem, JoineryFinish, JoineryFront, JoineryKind, JoinerySpec } from '../core/types';
import { h, toast } from './dom';

/** 前からある造作の形（保存したデータを古い版で開いたときに出る形） */
const VARIANT: Record<JoineryKind, BuiltinVariant> = { counter: 'counter', shelf: 'openShelf', storage: 'tallStorage', tvboard: 'floatTv', niche: 'openShelf', kitchenWall: 'counter' };
/** 造作の寸法を家具に入れる（前からある幅・奥行の欄もそろえる） */
export function putJoinery(x: FurnitureItem, raw: JoinerySpec) {
  const s = normalizeJoinery(raw);
  Object.assign(x, { kind: 'builtin', variant: VARIANT[s.kind], joinery: s, w: s.w / 1000, d: s.d / 1000 });
  delete x.mount;
}

// ---- 型（設計士ごと） ----
export interface JoineryType { id: string; name: string; by: string; spec: JoinerySpec }
const KEY = 'madori.joinery.types.v1';
const isType = (x: unknown): x is JoineryType => {
  const o = x as JoineryType;
  return !!o && typeof o.name === 'string' && !!o.spec && JOINERY_KINDS.some(([k]) => k === o.spec.kind);
};
export function loadTypes(): JoineryType[] {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(a) ? a.filter(isType) : [];
  } catch {
    return [];
  }
}
function saveTypes(a: JoineryType[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
    return true;
  } catch {
    toast('型を保存できませんでした（この端末の保存の空きが足りません）', 'error');
    return false;
  }
}
/** 型を呼び出した造作: 寸法は、この家で確かめるまで「推定」 */
export const fromType = (t: JoineryType): JoinerySpec => normalizeJoinery({ ...joineryDefault(t.spec.kind), ...structuredClone(t.spec), from: 'person', known: [] });

// ---- 欄 ----
type NumKey = 'w' | 'd' | 'h' | 'base' | 't' | 'tiers' | 'shelfD' | 'skirt' | 'skirtIn' | 'topFill' | 'gap' | 'fillL' | 'fillR' | 'topT' | 'overF' | 'overS' | 'tv';
const NUM: Record<NumKey, string> = { w: '幅', d: '奥行', h: '高さ', base: '取付高さ', t: '板厚', tiers: '棚の段数', shelfD: '棚板の奥行', skirt: '台輪の高さ', skirtIn: '台輪の引っ込み', topFill: '幕板の高さ', gap: '扉の隙間', fillL: '左の壁との見切り', fillR: '右の壁との見切り', topT: '天板の厚み', overF: '天板の出（前）', overS: '天板の出（左右）', tv: 'テレビ（型。0 = なし）' };
/** 主な寸法（推定のままだと、画面に印を出す） */
const MAIN: Record<JoineryKind, NumKey[]> = {
  counter: ['w', 'd', 'topT'],
  shelf: ['w', 'd', 'h', 'base', 't', 'tiers'],
  storage: ['w', 'd', 'h', 'base', 'tiers', 'skirt'],
  tvboard: ['w', 'd', 'h', 'base', 'skirt', 'tv'],
  niche: ['w', 'd', 'h', 'base'],
  kitchenWall: ['w', 'd', 'h', 'topT'],
};
const FINE: Record<JoineryKind, NumKey[]> = {
  counter: ['t', 'overF', 'overS'],
  shelf: ['shelfD'],
  storage: ['t', 'gap', 'topFill', 'skirtIn', 'fillL', 'fillR', 'topT', 'overF', 'overS', 'shelfD'],
  tvboard: ['t', 'gap', 'skirtIn', 'topT', 'overF', 'overS', 'tiers', 'topFill', 'fillL', 'fillR'],
  niche: ['t', 'tiers'],
  kitchenWall: ['overF', 'overS'],
};
const FRONTS: [JoineryFront, string][] = [['door', '扉'], ['drawer', '引出し'], ['open', '開け放し']];
const FINISHES: [JoineryFinish, string][] = [['wood', '木'], ['paint', '塗装・建具の色'], ['cabinet', 'キッチンの扉の色'], ['stone', '天板（石・人工大理石）'], ['metal', '鉄（黒）']];
const LEGS: [JoinerySpec['legs'], string][] = [['none', 'なし（壁で受ける）'], ['bracket', '鉄の持ち送り'], ['panel', '側板で床まで'], ['waterfall', '天板と同じ厚みで床まで']];
/** 推定のままの主な寸法の数（天端の高さは h・base のどちらかを確かめていればよい） */
export const guessCount = (s: JoinerySpec) => [...MAIN[s.kind], ...(s.kind === 'counter' ? (['h'] as NumKey[]) : [])].filter((k) => !s.known.includes(k)).length;

export interface JoineryPanelOpts {
  item: FurnitureItem;
  floor: Floor;
  /** 同じ階のほかの家具（ぶつかりの点検） */
  others: FurnitureItem[];
  edit: (fn: (x: FurnitureItem) => void) => void;
  /** 型の一覧が変わった */
  refresh: () => void;
}

/** 選んだ造作の欄 */
export function joineryFields(o: JoineryPanelOpts): HTMLElement {
  const s = normalizeJoinery(o.item.joinery!);
  const put = (fn: (q: JoinerySpec) => void, ...keys: string[]) =>
    o.edit((x) => {
      const q = structuredClone(normalizeJoinery(x.joinery!));
      fn(q);
      q.known = [...new Set([...q.known, ...keys])];
      putJoinery(x, q);
    });
  const mark = (k: string) => (s.known.includes(k) ? null : h('span', { class: 'jn-guess', title: '図面の記入・確かめた数字ではありません' }, '推定'));
  const numIn = (k: string, label: string, value: number, set: (v: number) => void, showMark = true) =>
    h('label', { class: 'jn-num' }, h('span', null, label, showMark ? mark(k) : null), h('input', {
      type: 'number', step: 0.5, inputmode: 'decimal', 'data-k': k, value: +value.toFixed(1),
      onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') (e.target as HTMLElement).blur(); },
      onfocus: (e: Event) => (e.target as HTMLInputElement).select(),
      onchange: (e: Event) => { const v = +(e.target as HTMLInputElement).value; if (Number.isFinite(v)) set(v); },
    }));
  const num = (k: NumKey, showMark = true) => numIn(k, NUM[k], (s[k] as number | undefined) ?? (k === 'shelfD' ? s.d : 0), (v) => put((q) => { (q as unknown as Record<string, number>)[k] = v; if (k === 'tiers') delete q.shelfAt; }, k), showMark);
  const sel = <T extends string>(label: string, opts: [T, string][], cur: T, set: (q: JoinerySpec, v: T) => void) =>
    h('label', { class: 'jn-num' }, h('span', null, label), h('select', { onchange: (e: Event) => put((q) => set(q, (e.target as HTMLSelectElement).value as T)) }, opts.map(([v, l]) => h('option', { value: v, selected: v === cur }, l))));
  /** 「4」か「600, 900, 600」 */
  const list = (k: string, label: string, value: string, hint: string, set: (q: JoinerySpec, v: number[]) => void) =>
    h('label', { class: 'jn-num wide' }, h('span', null, label), h('input', {
      type: 'text', 'data-k': k, value, placeholder: hint,
      onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.normalize('NFKC').split(/[,、\s]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n > 0); put((q) => set(q, v), k); },
    }));

  const box = h('div', { class: 'jn' });
  const g = guessCount(s);
  box.append(
    h('div', { class: 'jn-from' },
      h('span', null, s.from === 'plan' ? '図面から読んだ造作' : s.from === 'guess' ? '推定で置いた造作' : '人が置いた造作'),
      g ? h('button', { class: 'btn sm', title: '今の数字を、確かめた寸法として扱います', onclick: () => put(() => {}, ...Object.keys(NUM)) }, `推定 ${g} か所を確定`) : h('span', { class: 'jn-ok' }, '寸法は確かめ済み'),
    ),
  );
  const clash = joineryClash(o.floor, o.item, o.others);
  if (clash.length) box.append(h('ul', { class: 'jn-clash', role: 'status' }, clash.map((c) => h('li', null, `ぶつかり: ${c.text}`))));

  const grid = h('div', { class: 'jn-grid' });
  for (const k of MAIN[s.kind]) grid.append(num(k));
  if (s.kind === 'counter') {
    // カウンターは「天端の高さ」で決める
    const top = s.base + s.h;
    grid.append(numIn('h', '天端の高さ', top, (v) => put((q) => { if (q.base > 0) q.base = v - q.h; else q.h = v; }, 'h', 'base')));
    grid.append(sel('支え', LEGS, s.legs, (q, v) => (q.legs = v)));
  }
  const side = sideWalls(o.floor, o.item, s.d);
  const gapIn = (k: string, label: string, gap: number, sg: 1 | -1) => numIn(k, label, gap, (v) => o.edit((x) => Object.assign(x, slideJoinery(x, sg * (v - gap)))), false);
  if (side.left != null) grid.append(gapIn('gl', '左の壁まで', -s.w / 2 - side.left, 1));
  if (side.right != null) grid.append(gapIn('gr', '右の壁まで', side.right - s.w / 2, -1));
  if (s.kind !== 'niche') {
    const face = facingWalls(o.floor, o.item, s.w);
    const go = (k: string, label: string, gap: number, sg: 1 | -1) => numIn(k, label, gap, (v) => o.edit((x) => Object.assign(x, slideJoinery(x, 0, sg * (v - gap)))), false);
    if (face.back != null) grid.append(go('gb', '後ろの壁まで', -face.back, 1));
    if (face.front != null) grid.append(go('gf', '前の空き（通路）', face.front - s.d, -1));
  }
  box.append(grid);
  if (side.left != null && side.right != null && Math.abs(side.right - side.left - s.w) > 0.4)
    box.append(h('button', { class: 'btn sm block', onclick: () => o.edit((x) => { Object.assign(x, slideJoinery(x, (side.left! + side.right!) / 2)); putJoinery(x, { ...x.joinery!, w: side.right! - side.left!, known: [...x.joinery!.known, 'w'] }); }) }, `壁から壁まで（${Math.round(side.right - side.left).toLocaleString()}mm）にする`));

  if (s.kind === 'shelf' || s.kind === 'storage' || s.kind === 'tvboard') {
    box.append(
      list('cols', '縦の割り（数、または左からの幅）', typeof s.cols === 'number' ? String(s.cols) : s.cols.join(', '), '4 または 600, 900, 600', (q, v) => (q.cols = v.length > 1 ? v : Math.max(1, Math.round(v[0] ?? 1)))),
      list('shelfAt', '棚板の上端の高さ（下端から。空なら等間隔）', (s.shelfAt ?? []).join(', '), '430, 830, 1230', (q, v) => { if (v.length) q.shelfAt = v; else delete q.shelfAt; }),
    );
  }
  if (s.kind === 'storage' || s.kind === 'tvboard') {
    const rows = h('div', { class: 'jn-rows' }, h('div', { class: 'jn-label' }, '扉の段（下から。0 = 残り全部）'));
    s.rows.forEach((r, i) => rows.append(h('div', { class: 'jn-row' },
      h('input', { type: 'number', step: 0.5, 'data-k': `row${i}`, 'aria-label': `${i + 1} 段目の高さ`, value: r.h, onfocus: (e: Event) => (e.target as HTMLInputElement).select(), onchange: (e: Event) => put((q) => (q.rows[i].h = Math.max(0, +(e.target as HTMLInputElement).value || 0))) }),
      h('select', { 'aria-label': `${i + 1} 段目の作り`, onchange: (e: Event) => put((q) => (q.rows[i].front = (e.target as HTMLSelectElement).value as JoineryFront)) }, FRONTS.map(([v, l]) => h('option', { value: v, selected: v === r.front }, l))),
      h('button', { class: 'btn sm', 'aria-label': `${i + 1} 段目を消す`, onclick: () => put((q) => q.rows.splice(i, 1)) }, '消す'))));
    rows.append(h('button', { class: 'btn sm', onclick: () => put((q) => { if (q.rows.length && !q.rows[q.rows.length - 1].h) q.rows[q.rows.length - 1].h = Math.round((q.h - q.skirt - q.topFill) / 2); q.rows.push({ h: 0, front: 'door' }); }) }, '段を足す'));
    box.append(rows, h('div', { class: 'jn-grid' }, sel('扉の開き', [['1', '片開き'], ['2', '両開き']], String(s.leaf) as '1' | '2', (q, v) => (q.leaf = +v as 1 | 2)), sel('取っ手', [['none', 'なし'], ['bar', '棒']], s.pull, (q, v) => (q.pull = v))));
  }
  const open = o.item.id === openFine;
  const fine = h('details', { class: 'jn-fine', open, ontoggle: (e: Event) => { openFine = (e.target as HTMLDetailsElement).open ? o.item.id : null; } }, h('summary', null, '納まり・仕上げ'));
  const fg = h('div', { class: 'jn-grid' });
  for (const k of FINE[s.kind]) fg.append(num(k, false));
  if (s.kind === 'shelf') fg.append(sel('側板', [['none', 'なし（浮き棚）'], ['panel', 'あり']], s.legs === 'panel' ? 'panel' : 'none', (q, v) => (q.legs = v as JoinerySpec['legs'])));
  if (s.kind !== 'counter' && s.kind !== 'niche' && s.kind !== 'kitchenWall') fg.append(sel('背板', [['1', 'あり'], ['0', 'なし']], s.back ? '1' : '0', (q, v) => (q.back = v === '1')));
  if (s.kind !== 'counter' || s.legs === 'panel') fg.append(sel(s.kind === 'niche' ? '枠' : '本体', FINISHES, s.body, (q, v) => (q.body = v)));
  if (s.kind === 'storage' || s.kind === 'tvboard') fg.append(sel('扉・幕板', FINISHES, s.face, (q, v) => (q.face = v)));
  if (s.topT) fg.append(sel('天板', FINISHES, s.top, (q, v) => (q.top = v)));
  fine.append(fg);
  box.append(fine);

  const name = h('input', { type: 'text', placeholder: '型の名前', 'aria-label': '型の名前' });
  const by = h('input', { type: 'text', placeholder: '設計士', 'aria-label': '設計士', value: lastBy });
  box.append(h('div', { class: 'jn-save' }, by, name, h('button', { class: 'btn sm dark', onclick: () => {
    const nm = name.value.trim();
    if (!nm) { toast('型の名前を入れてください', 'info'); name.focus(); return; }
    lastBy = by.value.trim();
    const all = loadTypes();
    const same = all.findIndex((t) => t.name === nm && t.by === lastBy);
    const t: JoineryType = { id: same >= 0 ? all[same].id : `t${Date.now().toString(36)}`, name: nm, by: lastBy, spec: s };
    if (same >= 0) all[same] = t;
    else all.push(t);
    if (!saveTypes(all)) return;
    toast(same >= 0 ? `型「${nm}」を上書きしました` : `型「${nm}」を保存しました`, 'ok');
    o.refresh();
  } }, '型に保存')));
  return box;
}
let openFine: string | null = null;
let lastBy = '';

/** 造作を置く欄（6 種と、保存した型） */
export function joineryPalette(active: (k: JoineryKind | string) => boolean, pick: (k: string, spec: JoinerySpec) => void, outlet: () => void, outletOn: boolean, refresh: () => void): HTMLElement {
  const types = loadTypes();
  const box = h('div', { class: 'jn jn-palette' }, h('div', { class: 'jn-label' }, '造作を置く（寸法は mm で直せます）'));
  box.append(h('div', { class: 'jn-kinds' }, JOINERY_KINDS.map(([k, l]) => h('button', { class: active(k) ? 'on' : '', 'aria-pressed': String(active(k)), onclick: () => pick(k, joineryDefault(k)) }, l))));
  if (types.length) {
    const bys = [...new Set(types.map((t) => t.by))];
    for (const b of bys) {
      box.append(h('div', { class: 'jn-label' }, b ? `${b} の型` : '保存した型'));
      box.append(h('div', { class: 'jn-types' }, types.filter((t) => t.by === b).map((t) => h('div', null,
        h('button', { class: active(t.id) ? 'on' : '', onclick: () => pick(t.id, fromType(t)) }, h('b', null, t.name), h('span', null, `${joineryLabel(t.spec.kind)} ${t.spec.w.toLocaleString()} × ${t.spec.d.toLocaleString()} × ${t.spec.h.toLocaleString()}`)),
        h('button', { class: 'del', 'aria-label': `型「${t.name}」を消す`, onclick: () => { if (confirm(`型「${t.name}」を消しますか？`)) { saveTypes(loadTypes().filter((x) => x.id !== t.id)); refresh(); } } }, '×')))));
    }
  }
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const a = JSON.parse(await f.text());
      const got = (Array.isArray(a) ? a : a?.types ?? []).filter(isType) as JoineryType[];
      if (!got.length) throw new Error('none');
      const all = loadTypes();
      for (const t of got) {
        const clean = { id: `t${Date.now().toString(36)}${all.length}`, name: t.name.slice(0, 60), by: String(t.by ?? '').slice(0, 40), spec: normalizeJoinery(t.spec) };
        const i = all.findIndex((x) => x.name === clean.name && x.by === clean.by);
        if (i >= 0) all[i] = { ...clean, id: all[i].id };
        else all.push(clean);
      }
      if (saveTypes(all)) toast(`型を ${got.length} 件読み込みました`, 'ok');
      refresh();
    } catch {
      toast('型のファイルとして読めませんでした', 'error');
    }
  } });
  box.append(h('div', { class: 'jn-io' },
    h('button', { class: `btn sm ${outletOn ? 'dark' : ''}`, onclick: outlet }, 'コンセントの位置を入れる'),
    types.length ? h('button', { class: 'btn sm', onclick: () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify({ types }, null, 1)], { type: 'application/json' }));
      h('a', { href: url, download: '造作の型.json' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } }, '型を書き出す') : null,
    h('button', { class: 'btn sm', onclick: () => file.click() }, '型を読み込む'), file));
  return box;
}

/** 描き直しても、次に打つ欄を失わない（Tab で続けて入れられるように）。描き直す前の欄を覚え、描いた後に戻す */
export function keepFocus(panel: HTMLElement, draw: () => void) {
  const a = document.activeElement as HTMLElement | null;
  const k = a && panel.contains(a) ? a.dataset.k : undefined;
  const top = panel.scrollTop;
  draw();
  panel.scrollTop = top;
  if (k) panel.querySelector<HTMLElement>(`[data-k="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
}
