/**
 * 素材の欄（スイッチ heroMats）: 実寸で作った 12 点を部位ごとに選び、板・タイルは割付（張る向き・継ぎ目・起点）を決める。
 * 選んだ品番はコーディネートと同じ所（design.finishes）に入るので、見積・仕上げ表にもそのまま載る。パースの「テイスト」と、コーディネートの両方で使う。
 */
import { FINISH_CATEGORIES, stylesFor } from '../coordinate/catalog';
import { focusOn } from '../core/focusSwitches';
import { HEROES, layTarget, type HeroDef, type HeroLay } from '../styles/heroList';
import type { DesignOptions } from '../styles/presets';
import { h } from './dom';

const HERO_PRODUCTS = new Set((Object.values(HEROES) as HeroDef[]).flatMap((d) => d.products));
/** 選べる部位（12 点のある部位だけ） */
const PARTS: [string, string][] = [
  ['floor', '床'],
  ['entFloor', '玄関の床'],
  ['wetFloor', '水まわりの床'],
  ['wall', '壁'],
  ['accentWall', '壁の一面'],
  ['door', '戸'],
  ['kitchen', 'キッチン'],
  ['extWall', '外壁'],
  ['accent', '外壁の一部'],
];

/** 割付の欄。実寸で作る素材の板・タイルを貼っている部位でなければ null */
export function layFields(get: () => DesignOptions, catId: string, change: (patch: Partial<DesignOptions>) => void): HTMLElement | null {
  const design = get();
  const t = focusOn('heroMats') ? layTarget(stylesFor(design), catId) : null;
  if (!t) return null;
  const set = (patch: Partial<HeroLay>) => {
    // 描き直しを待たずに続けて変えても、前の変更を消さないよう、いつも今の値に足す
    const lay = { ...(get().layouts?.[catId] ?? {}), ...patch };
    for (const k of Object.keys(lay) as (keyof HeroLay)[]) if (!lay[k]) delete lay[k];
    const all = { ...(get().layouts ?? {}) };
    if (Object.keys(lay).length) all[catId] = lay;
    else delete all[catId];
    change({ layouts: all });
  };
  const wood = t.def.kind === 'plank';
  const num = (label: string, value: number, on: (v: number) => void) =>
    h('label', { class: 'lay-f' }, h('span', null, label), h('input', { type: 'number', step: '1', inputmode: 'numeric', value: String(value), onchange: (e: Event) => on(Math.round(Number((e.target as HTMLInputElement).value) || 0)) }));
  const part = PARTS.find(([id]) => id === catId)?.[1] ?? '';
  return h(
    'details',
    { class: 'lay' },
    h('summary', null, `${part}の割付（${wood ? '張る向き・継ぎ目・起点' : '目地の起点・ずらし'}）`),
    h(
      'div',
      { class: 'lay-g' },
      pick('張る向き', t.lay.turn ? 'x' : 'y', wood ? [['y', '図面の縦'], ['x', '図面の横']] : [['y', 'そのまま'], ['x', '90度まわす']], (v) => set({ turn: v === 'x' })),
      pick('継ぎ目', t.lay.stagger ?? '', wood ? [['', '乱尺'], ['half', '半分ずらし'], ['third', '1/3ずらし']] : [['', 'そろえる'], ['half', '半分ずらし']], (v) => set({ stagger: (v || undefined) as HeroLay['stagger'] })),
      num('起点 横 (mm)', t.lay.ox ?? 0, (ox) => set({ ox })),
      num('起点 縦 (mm)', t.lay.oy ?? 0, (oy) => set({ oy })),
    ),
    t.def.guess ? h('p', { class: 'hint' }, `要確認: ${t.def.guess}`) : null,
  );
}

function pick(label: string, value: string, options: [string, string][], on: (v: string) => void): HTMLElement {
  return h('label', { class: 'lay-f' }, h('span', null, label), h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value) }, ...options.map(([v, name]) => h('option', { value: v, ...(v === value ? { selected: true } : {}) }, name))));
}

/** パースの「テイスト」に出す素材の欄。スイッチが切なら null */
export function materialPicker(get: () => DesignOptions, change: (patch: Partial<DesignOptions>) => void): HTMLElement | null {
  if (!focusOn('heroMats')) return null;
  const design = get();
  return h(
    'div',
    { class: 'mats' },
    ...PARTS.map(([id, label]) => {
      const all = FINISH_CATEGORIES.find((c) => c.id === id)!.products;
      const now = design.finishes?.[id] ?? '';
      const list = all.filter((p) => HERO_PRODUCTS.has(p.id) || p.id === now);
      const name = (p: (typeof all)[number]) => [p.name, p.color].filter((x) => x && x !== '—').join(' ');
      return h(
        'div',
        { class: 'mat' },
        pick(label, now, [['', 'テイストのまま'], ...list.map((p): [string, string] => [p.id, name(p)])], (v) => {
          const f = { ...(get().finishes ?? {}) };
          if (v) f[id] = v;
          else delete f[id];
          change({ finishes: f });
        }),
        layFields(get, id, change),
      );
    }),
  );
}
