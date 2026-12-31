/**
 * 守りの基準: 着手前と、読み取りの結果・立体の形・見積の数字が一致するかを確かめる（docs/specs/focus-3d/phase0.md）。
 *
 *   npx tsx scripts/audit/keepSame.ts <out.json> <図面.pdf> [...]        … 1 件ごとの指紋を書き出す
 *   npx tsx scripts/audit/keepSame.ts --compare <前.json> <後.json>     … 違う所を並べる（違えば終了コード 1）
 *
 * スイッチを入れて確かめるとき: FOCUS=fastRead（コンマ区切り・all）を付けて実行する（src/core/focusSwitches.ts）。
 *
 * 基準は印 before-focus-3d の版で書き出す。スイッチをすべて切った版の指紋が、これと 1 件残らず同じなら合格。
 * 指紋だけを書き、図面の中身・名前は書かない（名前は図面のファイル名。お客様の名前の付いたファイルを渡さない）。書き出した物もリポジトリに入れない。
 */
import '../../api/_lib/pdfjs-polyfill.mjs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseFloorPlanPdf } from '../../src/parser/index';
import { buildBuilding } from '../../src/scene/building';
import { buildFurniture } from '../../src/scene/furniture';
import { buildRoofs } from '../../src/scene/roof';
import { repairElevation } from '../../src/scene/elevationRepair';
import type { MeshBuilder } from '../../src/scene/meshBuilder';
import { computeEstimate, newChoice } from '../../src/estimate/calc';
import { takeoff } from '../../src/estimate/areas';
import { DEFAULT_DESIGN, exteriorById } from '../../src/styles/presets';

const focus = (process.env.FOCUS ?? '').split(',').filter(Boolean);
(globalThis as { __FOCUS?: Record<string, boolean> }).__FOCUS = Object.fromEntries((focus[0] === 'all' ? ['fastRead', 'readInWorker', 'lightPhotos', 'reuseParts', 'focusMode'] : focus).map((k) => [k, true]));

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
/** 測った時間だけは、同じ図面でも毎回変わるので比べない */
const stable = (v: unknown): string => JSON.stringify(v, (k, x) => (k === 'timingsMs' ? undefined : x));

type Print = { read: string; floors: Record<string, string>; shape: Record<string, string>; tris: number; estimate: Record<string, number> } | { failed: string };

function shapeOf(name: string, mb: MeshBuilder, out: Record<string, string>) {
  let tris = 0;
  for (const k of mb.keys()) {
    const b = mb.take(k) as unknown as Record<string, unknown>;
    const nums = Object.entries(b).filter(([, v]) => Array.isArray(v) || ArrayBuffer.isView(v)) as [string, ArrayLike<number>][];
    out[`${name}:${k}`] = sha(nums.map(([n, a]) => n + Array.from(a, (x) => (typeof x === 'number' ? Math.round(x * 1e5) : x)).join()).join('|'));
    const pos = nums.find(([n]) => /^pos/.test(n));
    tris += pos ? pos[1].length / 9 : 0;
  }
  return tris;
}

async function print(file: string): Promise<Print> {
  const dir = path.join(process.cwd(), 'node_modules', 'pdfjs-dist');
  const url = (d: string) => path.join(dir, d) + '/';
  const m = await parseFloorPlanPdf(new Uint8Array(readFileSync(file)), pdfjs as never, { cMapUrl: url('cmaps'), standardFontDataUrl: url('standard_fonts'), wasmUrl: url('wasm') });
  const read = sha(stable(m));
  const floors = Object.fromEntries(m.floors.map((f) => [`${f.level}階`, sha(stable(f))]));
  if (!m.floors.length) return { failed: '階なし' };
  const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
  const areas = takeoff(m, { grade: 'P', eavesMm: ext.roof.eaves, pitch: ext.roof.pitch, roofType: ext.roof.type, solido: ext.accent ? ext.accentRule : 'none' });
  const est = computeEstimate(areas, newChoice('P', areas));
  const estimate = { total: Math.round(est.total), ...Object.fromEntries(est.categories.map((c) => [c.def.name, Math.round(c.amount)])) };
  // 画面で立ち上げるときと同じ順: 見積を出してから、立面の自動の直しを掛けた形で立てる
  repairElevation(m, { design: DEFAULT_DESIGN });
  const shape: Record<string, string> = {};
  let tris = shapeOf('家具', buildFurniture(m).mb, shape);
  tris += shapeOf('建物', buildBuilding(m, { exterior: ext }).mb, shape);
  tris += shapeOf('屋根', buildRoofs(m, ext).mb, shape);
  return { read, floors, shape, tris: Math.round(tris), estimate };
}

function compare(a: Record<string, Print>, b: Record<string, Print>) {
  let bad = 0;
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[id], b[id]];
    const diff: string[] = [];
    if (!x || !y) diff.push('片方にしか無い');
    else if ('failed' in x || 'failed' in y) {
      if (JSON.stringify(x) !== JSON.stringify(y)) diff.push('読めた・読めないが変わった');
    } else {
      if (x.read !== y.read) diff.push(`読み取り（${Object.keys({ ...x.floors, ...y.floors }).filter((k) => x.floors[k] !== y.floors[k]).join('・') || '階の外の値'}）`);
      const s = Object.keys({ ...x.shape, ...y.shape }).filter((k) => x.shape[k] !== y.shape[k]);
      if (s.length) diff.push(`立体（${s.slice(0, 8).join('・')}${s.length > 8 ? ` ほか ${s.length - 8}` : ''}）`);
      const e = Object.keys({ ...x.estimate, ...y.estimate }).filter((k) => x.estimate[k] !== y.estimate[k]);
      if (e.length) diff.push(`見積（${e.join('・')}）`);
    }
    if (diff.length) {
      bad++;
      console.log(`違う ${id}: ${diff.join('／')}`);
    }
  }
  console.log(`比べた図面 ${Object.keys(b).length} 件・違う ${bad} 件`);
  process.exit(bad ? 1 : 0);
}

const args = process.argv.slice(2);
if (args[0] === '--compare') compare(JSON.parse(readFileSync(args[1], 'utf8')), JSON.parse(readFileSync(args[2], 'utf8')));
else {
  const log = console.log;
  const out: Record<string, Print> = {};
  for (const f of args.slice(1)) {
    const id = path.basename(f, '.pdf');
    console.log = () => {};
    try {
      out[id] = await print(f);
    } catch (e) {
      out[id] = { failed: (e as Error).message.slice(0, 200) };
    }
    console.log = log;
  }
  writeFileSync(args[0], JSON.stringify(out, null, 1));
  const ok = Object.values(out).filter((p) => !('failed' in p)).length;
  log(`指紋 ${Object.keys(out).length} 件（立体まで ${ok} 件）`);
}
