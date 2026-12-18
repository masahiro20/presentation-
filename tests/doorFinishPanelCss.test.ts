/**
 * 戸の仕上げを選ぶパネル（方眼の修正画面・3D の「窓・戸」）のボタンが、箱からはみ出さないための決まり。
 * 2 列の格子が 1fr（= minmax(auto, 1fr)。中身の最小幅より縮まない）だと、ボタンの文字（折り返さない）の幅で列が広がり、
 * 幅 280 の方眼のパネルでは箱の右から 11px ほどはみ出していた。列は 0 まで縮めてよいことにし、
 * 文字は少し小さく・狭い所では 2 行に折り返す。実際の幅での確かめは画面（playwright）で行う。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const css = readFileSync(path.join(__dirname, '../src/app/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** セレクタに一致する規則の中身を全部（後ろの規則ほど後ろ） */
const rulesOf = (sel: string) => {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m; (m = re.exec(css)); ) if (m[1].split(',').some((s) => s.trim() === sel)) out.push(m[2]);
  return out.join(';');
};

describe('戸の仕上げのボタンの並び', () => {
  it('2 列の格子は、中身の最小幅より狭くても縮められる（どの列も minmax(0, …)）', () => {
    const r = rulesOf('.segmented.door-finish');
    const cols = (/grid-template-columns:\s*([^;]+)/.exec(r)?.[1] ?? '').trim();
    const tracks = cols.match(/minmax\(0,\s*[^)]+\)/g) ?? [];
    expect(tracks.length).toBe(2);
    expect(cols.replace(/minmax\([^)]*\)/g, '').trim()).toBe('');
  });
  it('ボタンは縮められ、狭いときは文字を折り返す（はみ出さない）', () => {
    const r = rulesOf('.segmented.door-finish button');
    expect(r).toMatch(/min-width:\s*0/);
    expect(r).toMatch(/white-space:\s*normal/);
  });
});
