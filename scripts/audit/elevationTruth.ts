/**
 * 立面の立ち上げの物差し（2 本）。
 *
 *   npx tsx scripts/audit/elevationTruth.ts truth <truth.json> <out.json> [名前,名前…] [plan|elev|both]
 *   npx tsx scripts/audit/elevationTruth.ts round <out.json> <図面.pdf> [...]
 *
 * truth: 設計士の立面図を目で見て書いた正解と比べる。平面図だけから起こした立面（plan）と、立面図も読ませた立面（elev）の両方。
 *   正解（お客様の図面なので作業用の場所に置く。リポジトリに入れない）:
 *   [{ name, plan: [pdf], elev: [pdf], elevHasPlan?, heights: { floor1, stories: [階高], max }, roof: { kind, pitch, high?, ridge? },
 *      views: [{ face: 'S'|'N'|'E'|'W'（平面図の下・上・右・左）, width, windows: [{ level, u0, u1, sill, head, door?, sillHidden?, optional? }] }] }]
 *   u は外から見た左端から、sill・head はその階の床から（mm）。
 * round: 平面から読んだ外まわりの開口が、3D に同じ位置・同じ幅で欠けず余分なく出ているか。直し（elevationRepair）が形を変えた数も。
 */
import '../../api/_lib/pdfjs-polyfill.mjs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseFloorPlanPdfs } from '../../src/parser/index';
import { AXES, facadeExtent, openingNormal } from '../../src/parser/elevationWindows';
import { buildProbe, repairElevation, type ElevationProbe } from '../../src/scene/elevationRepair';
import { effectiveOpening } from '../../src/styles/spec';
import { roofMasses } from '../../src/scene/roof';
import { EXTERIOR_STYLES } from '../../src/styles/presets';
import type { BuildingModel, Floor, Opening } from '../../src/core/types';

type Face = 'S' | 'N' | 'E' | 'W';
const FACES: Face[] = ['S', 'N', 'E', 'W'];
interface TruthWin { level: number; u0: number; u1: number; sill: number; head: number; door?: boolean; sillHidden?: boolean; optional?: boolean }
interface TruthHouse {
  name: string; plan: string[]; elev: string[]; elevHasPlan?: boolean;
  heights: { floor1: number; stories: number[]; max: number };
  roof: { kind: string; pitch: number; high?: string; ridge?: string };
  views: { face: Face; width: number; windows: TruthWin[] }[];
}
interface GotWin { id: string; level: number; u0: number; u1: number; sill: number; head: number; kind: string; from: string; in3d: boolean; u3d?: [number, number] }

const disposeProbe = (p: ElevationProbe) => {
  for (const o of p.targets) (o as unknown as { geometry?: { dispose(): void } }).geometry?.dispose();
};
const dir = path.join(process.cwd(), 'node_modules', 'pdfjs-dist');
// 元の動きに戻す切り替え（OFF=SASH_TAGS,BALCONY_FACE …）。直す前後を同じ物差しで測る
for (const k of (process.env.OFF ?? '').split(',').filter(Boolean)) (globalThis as Record<string, unknown>)[`__NO_${k}`] = true;
const log = console.log;
console.log = () => {};
console.warn = () => {};
const read = (files: string[]): Promise<BuildingModel> =>
  parseFloorPlanPdfs(files.map((f) => ({ name: path.basename(f), data: new Uint8Array(readFileSync(f)) })), pdfjs as never, {
    cMapUrl: path.join(dir, 'cmaps') + '/', standardFontDataUrl: path.join(dir, 'standard_fonts') + '/', wasmUrl: path.join(dir, 'wasm') + '/',
  } as never);

/** その面の開口（3D に立てる高さで）。u は外から見た左端から */
function facadeOf(m: BuildingModel, fi: number): { width: number; wins: GotWin[] } {
  const probe = buildProbe(m);
  const { r } = AXES[fi];
  const [lo, hi] = facadeExtent(m.floors, r);
  const wins: GotWin[] = [];
  for (const f of m.floors)
    for (const w of f.walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      const at = (t: number) => (w.a.x + ((w.b.x - w.a.x) * t) / L) * r.x + (w.a.y + ((w.b.y - w.a.y) * t) / L) * r.y - lo;
      for (const o of f.openings) {
        if (o.wallId !== w.id || o.interior) continue;
        const on = openingNormal(f, w, o);
        if (!on || on.n.x * AXES[fi].n.x + on.n.y * AXES[fi].n.y < 0.95) continue;
        const e = effectiveOpening(o, f.ceilingHeight, probe.spec);
        const s = probe.meta.sashes.filter((x) => x.level === f.level && x.openingId === o.id).flatMap((x) => x.corners.map((c) => c.x * 1000 * r.x + c.z * 1000 * r.y - lo));
        wins.push({ id: o.id, level: f.level, u0: Math.min(at(o.t0), at(o.t1)), u1: Math.max(at(o.t0), at(o.t1)), sill: e.sill, head: e.sill + e.height, kind: o.kind, from: o.heightFrom ?? 'guess', in3d: o.kind !== 'window' || s.length > 0, u3d: s.length ? [Math.min(...s), Math.max(...s)] : undefined });
      }
    }
  disposeProbe(probe);
  return { width: hi - lo, wins };
}
const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const round = (v: number | null) => (v == null ? null : Math.round(v));

/** 正解の窓に 1 つずつ当てる。同じ階で横の重なりが大きく、上下も近いもの（段窓は 2 つに分かれていて初めて両方当たる） */
function matchFace(truth: TruthWin[], got: GotWin[], dw: number) {
  let best: { off: number; pairs: [TruthWin, GotWin][]; score: number } = { off: 0, pairs: [], score: -1 };
  for (let off = -1000 + Math.min(0, -dw); off <= 1000 + Math.max(0, -dw); off += 20) {
    const cand: { t: TruthWin; g: GotWin; q: number }[] = [];
    for (const t of truth)
      for (const g of got) {
        if (t.level !== g.level) continue;
        const inter = Math.min(t.u1, g.u1 + off) - Math.max(t.u0, g.u0 + off);
        const q = inter / (Math.max(t.u1, g.u1 + off) - Math.min(t.u0, g.u0 + off));
        if (q > 0.35) cand.push({ t, g, q: q + 0.2 * Math.max(0, 1 - Math.abs((t.head + t.sill) / 2 - (g.head + g.sill) / 2) / 1500) });
      }
    cand.sort((a, b) => b.q - a.q);
    const ut = new Set<TruthWin>();
    const ug = new Set<GotWin>();
    const pairs: [TruthWin, GotWin][] = [];
    let score = -Math.abs(off) * 1e-4;
    for (const c of cand) {
      if (ut.has(c.t) || ug.has(c.g)) continue;
      ut.add(c.t);
      ug.add(c.g);
      pairs.push([c.t, c.g]);
      score += c.q;
    }
    if (score > best.score) best = { off, pairs, score };
  }
  return best;
}

async function truthMode(file: string, out: string, only: string[], modes: string[]) {
  const houses: TruthHouse[] = JSON.parse(readFileSync(file, 'utf8'));
  const all: Record<string, unknown>[] = [];
  const total: Record<string, Record<string, number>> = {};
  for (const h of houses) {
    if (only.length && !only.includes(h.name)) continue;
    for (const mode of modes) {
      const m = await read(mode === 'plan' ? h.plan : h.elevHasPlan ? h.elev : [...h.plan, ...h.elev]);
      const changed = repairElevation(m).repairs?.length ?? 0;
      const c = (total[mode] ??= { 正解の窓: 0, 見つけた: 0, 位置幅100: 0, 上端100: 0, 下端100: 0, 下端の数: 0, 高さとも合う: 0, 欠け: 0, 余分: 0, 階高100: 0, 階高の数: 0, 最高300: 0, 屋根の形: 0, 屋根の向き: 0, 勾配: 0, 件: 0 });
      const lines: string[] = [];
      const headErr: number[] = [];
      const sillErr: number[] = [];
      for (const v of h.views) {
        const { width, wins } = facadeOf(m, FACES.indexOf(v.face));
        const b = matchFace(v.windows, wins, width - v.width);
        const hit = new Set(b.pairs.map((p) => p[0]));
        const used = new Set(b.pairs.map((p) => p[1]));
        for (const [t, g] of b.pairs) {
          const du = Math.max(Math.abs(g.u0 + b.off - t.u0), Math.abs(g.u1 + b.off - t.u1));
          const dh = g.head - t.head;
          const ds = g.sill - t.sill;
          if (t.optional) continue;
          c.見つけた++;
          if (du <= 100) c.位置幅100++;
          const okH = Math.abs(dh) <= 100;
          const okS = Math.abs(ds) <= 100;
          if (!t.door) {
            headErr.push(Math.abs(dh));
            if (okH) c.上端100++;
            if (!t.sillHidden) {
              sillErr.push(Math.abs(ds));
              c.下端の数++;
              if (okS) c.下端100++;
            }
          }
          if (t.door || (okH && (okS || t.sillHidden))) c.高さとも合う++;
          lines.push(`${v.face}${t.level}F ${Math.round(t.u0)}-${Math.round(t.u1)} 正 ${t.sill}〜${t.head} / 今 ${Math.round(g.sill)}〜${Math.round(g.head)} 横ずれ ${Math.round(du)} ${g.kind}${g.from !== 'guess' ? '(' + g.from + ')' : ''}${t.door ? ' 戸' : ''}${!g.in3d ? ' 3Dに無い' : ''}${!t.door && !(okH && (okS || t.sillHidden)) ? ' ×高さ' : ''}`);
        }
        for (const t of v.windows) if (!t.optional) c.正解の窓++;
        for (const t of v.windows) if (!hit.has(t) && !t.optional) (c.欠け++, lines.push(`${v.face}${t.level}F ${t.u0}-${t.u1} 正 ${t.sill}〜${t.head} ×欠け`));
        for (const g of wins) if (!used.has(g)) (c.余分++, lines.push(`${v.face}${g.level}F ${Math.round(g.u0 + b.off)}-${Math.round(g.u1 + b.off)} 今 ${Math.round(g.sill)}〜${Math.round(g.head)} ×余分 ${g.kind}`));
        lines.push(`  [${v.face}] 幅 正 ${v.width} 今 ${Math.round(width)} ずらし ${b.off}`);
      }
      const probe = buildProbe(m);
      const maxY = Math.max(...probe.targets.map((o) => { const g = (o as never as { geometry: { computeBoundingBox(): void; boundingBox: { max: { y: number } } } }).geometry; g.computeBoundingBox(); return g.boundingBox.max.y; })) * 1000;
      disposeProbe(probe);
      const st = m.floors.filter((f) => f.level >= 1);
      h.heights.stories.forEach((s, i) => { c.階高の数++; if (st[i] && Math.abs(st[i].height - s) <= 100) c.階高100++; });
      const mass = roofMasses(m, EXTERIOR_STYLES[0]).filter((x) => x.isTop && !x.omit).sort((a, b) => (b.bbox.maxX - b.bbox.minX) * (b.bbox.maxY - b.bbox.minY) - (a.bbox.maxX - a.bbox.minX) * (a.bbox.maxY - a.bbox.minY))[0];
      const pitch = mass?.patch?.pitch ?? m.heights?.roofPitch ?? EXTERIOR_STYLES[0].roof.pitch;
      c.件++;
      if (Math.abs(maxY - h.heights.max) <= 300) c.最高300++;
      if (mass?.kind === h.roof.kind) c.屋根の形++;
      const hi = ({ N: 'N', S: 'S', E: 'E', W: 'W' } as Record<string, string>)[h.roof.high ?? ''];
      if (mass && (h.roof.high ? mass.kind === 'shed' && String(mass.high).toUpperCase() === hi : mass.kind === h.roof.kind)) c.屋根の向き++;
      if (pitch != null && Math.abs(Number(pitch) - h.roof.pitch) < 0.3) c.勾配++;
      const row = { 名前: h.name, mode, 直し: changed, 階高: st.map((f) => `${f.height}(正 ${h.heights.stories[f.level - 1]})`), CH: st.map((f) => f.ceilingHeight), 最高: `${Math.round(maxY)}(正 ${h.heights.max})`, 屋根: `${mass?.kind} ${mass?.high} ${pitch}(正 ${h.roof.kind} ${h.roof.high ?? h.roof.ridge ?? ''} ${h.roof.pitch})`, 上端の中央値: round(med(headErr)), 下端の中央値: round(med(sillErr)), lines };
      all.push(row);
      log(`■ ${h.name} [${mode}] 階高 ${row.階高.join('・')} CH ${row.CH.join('・')} 最高 ${row.最高} 屋根 ${row.屋根} 3D直し ${changed}`);
      for (const l of lines) log('   ' + l);
    }
  }
  for (const [k, v] of Object.entries(total)) log(`合計 [${k}] ${Object.entries(v).map(([a, b]) => `${a} ${b}`).join('・')}`);
  writeFileSync(out, JSON.stringify({ total, houses: all }, null, 1));
}

const snap = (fs: Floor[]) => fs.map((f) => ({ o: f.openings.map((o: Opening) => [o.id, o.wallId, Math.round(o.t0), Math.round(o.t1), Math.round(o.sill), Math.round(o.height)].join()), w: f.walls.length }));
async function roundMode(out: string, files: string[]) {
  const rows: Record<string, unknown>[] = [];
  const sum: Record<string, number> = { 開口: 0, '3D に無い': 0, 'ずれ 60': 0, 重なり: 0, 壁の外: 0, 直しで形が変わった: 0, 宙に浮く: 0 };
  for (const file of files) {
    try {
      const m = await read([file]);
      if (!m.floors.length) continue;
      const before = snap(m.floors);
      const rep = repairElevation(m);
      const after = snap(m.floors);
      const moved = before.reduce((s, f, i) => s + f.o.filter((x) => !after[i]?.o.includes(x)).length + (f.w - (after[i]?.w ?? 0)), 0);
      const bad: string[] = [];
      let n = 0;
      FACES.forEach((face, fi) => {
        const { wins } = facadeOf(m, fi);
        for (const g of wins) {
          n++;
          if (!g.in3d) (sum['3D に無い']++, bad.push(`${face}${g.level}F ${g.id} 3D に無い`));
          else if (g.u3d && Math.max(Math.abs(g.u3d[0] - g.u0), Math.abs(g.u3d[1] - g.u1)) > 90) (sum['ずれ 60']++, bad.push(`${face}${g.level}F ${g.id} ずれ ${Math.round(g.u3d[0] - g.u0)}・${Math.round(g.u3d[1] - g.u1)}`));
          for (const q of wins) if (q.id > g.id && q.level === g.level && m.floors.find((f) => f.level === g.level)!.openings.find((o) => o.id === g.id)!.wallId === m.floors.find((f) => f.level === g.level)!.openings.find((o) => o.id === q.id)!.wallId && Math.min(q.u1, g.u1) - Math.max(q.u0, g.u0) > 60 && Math.min(q.head, g.head) - Math.max(q.sill, g.sill) > 20) (sum.重なり++, bad.push(`${face}${g.level}F ${g.id}×${q.id} 重なり`));
        }
      });
      sum.開口 += n;
      sum.直しで形が変わった += moved;
      sum.宙に浮く += rep.after?.openingFloating ?? 0;
      rows.push({ file: path.basename(file), 開口: n, moved, bad, repairs: rep.repairs.map((r) => r.label) });
      log(`${path.basename(file)}: 開口 ${n}・直しで変わった ${moved}${bad.length ? '｜' + bad.join('／') : ''}${rep.repairs.length ? '｜直し: ' + rep.repairs.map((r) => r.label).join('／') : ''}`);
    } catch (e) {
      log(`${path.basename(file)}: 失敗 ${(e as Error).message}`);
    }
  }
  log('合計', JSON.stringify(sum));
  writeFileSync(out, JSON.stringify({ sum, rows }, null, 1));
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'truth' && args.length >= 2) await truthMode(args[0], args[1], (args[2] ?? '').split(',').filter((x) => x && x !== 'all'), !args[3] || args[3] === 'both' ? ['plan', 'elev'] : [args[3]]);
else if (mode === 'round' && args.length >= 2) await roundMode(args[0], args.slice(1));
else log('usage: elevationTruth.ts truth <truth.json> <out.json> [名前,…|all] [plan|elev|both]  /  round <out.json> <pdf>...');
