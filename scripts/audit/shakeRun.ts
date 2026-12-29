/** 揺さぶりテストを手元の図面で回す: npx tsx scripts/audit/shakeRun.ts <出力.json> <図面.pdf>（スイッチは READ=wallEvidence,… ） */
import '../../api/_lib/pdfjs-polyfill.mjs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseFloorPlanPdf } from '../../src/parser/index';
import { compareSketch, countSketch, readShaken, SHAKES } from './shake';

const [out, file] = process.argv.slice(2);
const dir = path.join(process.cwd(), 'node_modules', 'pdfjs-dist');
if (process.env.READ) (globalThis as any).__READ = Object.fromEntries(process.env.READ.split(',').map((k) => [k, true]));
const parse = (lib: any) => parseFloorPlanPdf(new Uint8Array(readFileSync(file)), lib, { cMapUrl: path.join(dir, 'cmaps') + '/', standardFontDataUrl: path.join(dir, 'standard_fonts') + '/', wasmUrl: path.join(dir, 'wasm') + '/' } as never);
const base = await readShaken(parse, pdfjs, null);
const res: Record<string, unknown> = { n: countSketch(base), mm: base.mmPerPt, base };
for (const k of SHAKES) {
  const s = await readShaken(parse, pdfjs, k);
  res[k] = { mm: s.mmPerPt, changes: compareSketch(base, s), sketch: s };
}
writeFileSync(out, JSON.stringify(res));
