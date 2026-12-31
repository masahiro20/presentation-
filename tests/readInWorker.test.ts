import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readingGlobals } from '../src/parser/readInWorker';

describe('読み取りを裏で動かすとき', () => {
  /** 渡し漏れた切り替えがあると、画面で切ったのに裏では入のまま読む */
  it('読み取りのコードが見る切り替えを、全部渡す', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const names = new Set(files('src/parser').flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\b__[A-Za-z][A-Za-z0-9_]*\b/g)].map((m) => m[0])));
    // 途中の様子を書き出すだけの印（読み取りの答えは変えない）
    const watch = /trace|dbg|log$|warps|ocrLines|stairBoxes|symRaw|dashChains|postPre|wallBands|debug$/i;
    // __FOCUS は別に渡す。__APP_VERSION__ などは組み立てのときに値へ置き換わる。「__NO_」だけの物は、名前をつなげて読む所
    const need = [...names].filter((n) => n !== '__FOCUS' && n !== '__NO_' && !n.endsWith('__') && !watch.test(n));
    expect(need.length).toBeGreaterThan(5);
    const given = readingGlobals(Object.fromEntries(need.map((n) => [n, true])));
    expect(need.filter((n) => !(n in given))).toEqual([]);
  });
});
