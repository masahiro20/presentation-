/** 読み違いの記録（core/readingRecord.ts）の一覧と保存。読み込みの確認のいちばん下に、閉じて置く */
import type { BuildingModel } from '../core/types';
import { buildRecord, CORRECTION_KINDS, type CorrectionChange } from '../core/readingRecord';
import { clear, fold, h, toast } from './dom';

const CHANGES: CorrectionChange[] = ['追加', '削除', '変更'];

export function readingRecordFold(model: BuildingModel): HTMLElement & { refresh(): void } {
  const body = h('div');
  const render = () => {
    clear(body);
    const rec = buildRecord(model);
    if (!rec) {
      body.append(h('p', { class: 'hint keep' }, '前の版で保存した間取りなので、直した所を数えられません。図面を読み直すと数え始めます。'));
      return;
    }
    const kinds = CORRECTION_KINDS.filter((k) => CHANGES.some((c) => rec.counts[k][c]));
    body.append(
      kinds.length
        ? h(
            'table',
            { class: 'rr-table' },
            h('thead', null, h('tr', null, h('th', null, ''), ...CHANGES.map((c) => h('th', { scope: 'col' }, c)))),
            h('tbody', null, ...kinds.map((k) => h('tr', null, h('th', { scope: 'row' }, k), ...CHANGES.map((c) => h('td', null, rec.counts[k][c] ? String(rec.counts[k][c]) : '－'))))),
          )
        : h('p', { class: 'hint keep' }, 'まだ直した所はありません。'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => save(model) }, '読み違いの記録を保存')),
      h('p', { class: 'hint keep' }, '読み取りの改良に使います。お客様名・物件名・図面は入りません。この端末に保存するだけです。'),
    );
  };
  const el = fold('読み違いの記録', {}, body) as unknown as HTMLDetailsElement;
  // 数えるのは開いているときだけ
  const refresh = () => {
    if (el.open) render();
  };
  el.addEventListener('toggle', refresh);
  return Object.assign(el, { refresh });
}

function save(model: BuildingModel) {
  const rec = buildRecord(model);
  if (!rec) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }));
  const a = h('a', { href: url, download: `読み違いの記録_${rec.date}.json` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('読み違いの記録を保存しました', 'ok');
}
