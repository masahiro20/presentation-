/** 揺さぶりテストの控え（shakeRun.ts の出力）を比べ直してまとめる: npx tsx scripts/audit/shakeCompare.ts <フォルダ> */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { compareSketch, countSketch, SHAKES, SHAKE_WORD } from './shake';

const dir = process.argv[2];
const all = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
console.log(`図面 ${all.length} 件、項目 ${all.reduce((n, r) => n + countSketch(r.base), 0)}`);
for (const k of SHAKES) {
  const each = all.map((r) => compareSketch(r.base, r[k].sketch));
  const by: Record<string, number> = {};
  const what: Record<string, number> = {};
  for (const c of each.flat()) {
    by[c.stage] = (by[c.stage] ?? 0) + 1;
    what[`${c.what}${c.how === 'lost' ? '消・変' : '増'}`] = (what[`${c.what}${c.how === 'lost' ? '消・変' : '増'}`] ?? 0) + 1;
  }
  console.log(SHAKE_WORD[k], '計', each.flat().length, '図面ごと', each.map((c) => c.length).join(','), JSON.stringify(by), JSON.stringify(what), '縮尺の比', all.map((r) => (r[k].sketch.mmPerPt / r.base.mmPerPt).toFixed(3)).join(' '));
}
