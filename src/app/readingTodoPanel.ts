/** 「直す所・見る所」の一覧（読み込みの確認カード）。1 件ずつ、何が合わないか・どこか・押すと何が起きるかを出す */
import { h } from './dom';
import type { BuildingModel } from '../core/types';
import type { ReadingTodoResult, Todo } from '../core/readingTodo';
import type { WoodIssue } from '../parser/woodCheck';
import { applyBuildFixes } from '../core/buildCheck';
import { floorName } from '../core/basement';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

export interface TodoHandlers {
  /** 方眼で開いて、その場所を大きく出す */
  focus(level: number | undefined, rects: Rect[] | undefined): void;
  /** 図面（清書した平面図）の上で赤く囲む */
  showMarks(issue: WoodIssue): void;
  /** 間取りを直したあと */
  onFix(): void;
  /** 「図面どおり」の記録 */
  confirm(keys: string[], on: boolean): void;
  /** 1 件の下に足すもの（階段の修正案・階を消すなど） */
  extra?(t: Todo): HTMLElement | null;
  /** 自動で直さなかった理由 */
  left?(t: Todo): string;
}

const SHOWN = 5;

function todoItem(model: BuildingModel, t: Todo, no: number, on: TodoHandlers): HTMLElement {
  const fix = t.score?.issue?.fix ?? (t.height?.fix ? { label: t.height.fix.label, apply: t.height.fix.apply } : t.build?.fix ? { label: t.build.fix.label, apply: (m: BuildingModel) => void applyBuildFixes(m, [t.build!]) } : null);
  const marks: WoodIssue | null = t.score?.issue?.marks?.length
    ? t.score.issue
    : t.rects?.length && t.level != null
      ? { id: `todo-${no}`, level: t.level, severity: 'warn', title: t.title, detail: t.detail, marks: [{ level: t.level, rects: t.rects, label: t.sev === 'fix' ? '直す所' : '見る所' }] }
      : null;
  const place = t.level != null ? `${floorName(t.level)}を方眼で開く` : '方眼で開く';
  const why = t.build?.reason && t.build.title === t.title ? `${t.build.reason} ` : '';
  const left = on.left?.(t) ?? '';
  return h(
    'div',
    { class: `fix-item ${t.sev === 'fix' ? 'must' : 'look'}` },
    h('span', { class: 'fix-no' }, `${no}`),
    h(
      'div',
      { class: 'fix-body' },
      h('div', { class: 'fix-title' }, h('span', { class: `fix-kind ${t.sev === 'fix' ? 'must' : 'look'}` }, t.sev === 'fix' ? '直す' : '見る'), t.title),
      h('div', { class: 'fix-detail' }, `${why}${t.detail}${left}`),
      t.also.length ? h('details', { class: 'fix-also' }, h('summary', null, `同じ所の指摘 ${t.also.length} 件`), ...t.also.map((x) => h('div', null, x))) : null,
      on.extra?.(t) ?? null,
      h(
        'div',
        { class: 'check-actions' },
        fix ? h('button', { class: 'btn sm', onclick: () => { fix.apply(model); on.onFix(); } }, fix.label) : null,
        ...(t.height?.choices ?? []).map((c) => h('button', { class: 'btn sm', onclick: () => { c.apply(model); on.onFix(); } }, c.label)),
        t.height?.note.house ? null : h('button', { class: `btn sm${fix || t.height?.choices ? ' ghost' : ''}`, title: t.rects?.length ? 'その場所を大きく出します' : undefined, onclick: () => on.focus(t.level, t.rects) }, t.rects?.length ? '方眼でこの場所を開く' : place),
        marks ? h('button', { class: 'btn sm ghost', onclick: () => on.showMarks(marks) }, '図面で見る') : null,
        t.okKeys?.length ? h('button', { class: 'btn sm ghost', title: '図面と見比べて合っていれば押します。一覧から消えます（下の「確認した所」から戻せます）', onclick: () => on.confirm(t.okKeys!, true) }, t.height ? '確認した' : '図面どおり') : null,
      ),
    ),
  );
}

export function todoPanel(model: BuildingModel, r: ReadingTodoResult, on: TodoHandlers): HTMLElement | null {
  if (!r.todos.length && !r.settled.length) return null;
  const items = r.todos.map((t, i) => todoItem(model, t, i + 1, on));
  // 直す所は必ず全部見せる。見る所は合わせて 5 件まで、残りは畳む
  const n = Math.max(SHOWN, r.todos.filter((t) => t.sev === 'fix').length);
  const rest = items.slice(n);
  return h(
    'div',
    { class: 'fix-list' },
    items.length ? h('div', { class: 'field-label' }, `直す所・見る所（重い順・${items.length} 件）`) : null,
    ...items.slice(0, n),
    rest.length ? h('details', { class: 'fix-more' }, h('summary', null, `ほか ${rest.length} 件`), ...rest) : null,
    r.settled.length
      ? h(
          'details',
          { class: 'fix-more' },
          h('summary', null, `確認した所 ${r.settled.length} 件`),
          ...r.settled.map((s) => h('div', { class: 'fix-done' }, h('span', null, `✓ ${s.title}`), h('button', { class: 'btn sm ghost', onclick: () => on.confirm(s.keys, false) }, '一覧に戻す'))),
        )
      : null,
  );
}
