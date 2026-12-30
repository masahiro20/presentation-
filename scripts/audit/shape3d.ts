/**
 * 3D の立ち上げの物差し: 平面図の PDF だけから起こした 3D を、同じプランの設計ソフトの 3D データ（ARCHITREND の 3DS）と比べる。
 *
 *   npx tsx scripts/audit/shape3d.ts <フォルダ> <出力フォルダ> [名前,名前…]
 *
 * フォルダに「名前.pdf（階ごとに分かれていれば 名前_1.pdf・名前_2.pdf）」と「名前.3ds」を置く（お客様の図面なのでリポジトリに入れない）。
 * READ=a,b で読み方・立ち上げのスイッチを入れて比べる。
 * 測るもの（どれも 3DS が正解）:
 *   床の高さ・階高・最高高さ／部屋ごとの床と天井の高さ／窓の下端・上端・幅／上から見た形（屋根・パラペット・庇・中庭）／四方から見た形
 * 出力: 名前.json（数字）・名前.bin（両方の三角形。並べて見る絵に使う）
 */
import '../../api/_lib/pdfjs-polyfill.mjs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as THREE from 'three';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseFloorPlanPdfs } from '../../src/parser/index';
import { importModelFile } from '../../src/sunstudy/importModel';
import { glassPanels, type GlassPanel } from '../../src/parser/heightsFrom3d';
import { buildBuilding } from '../../src/scene/building';
import { buildRoofs } from '../../src/scene/roof';
import { repairElevation } from '../../src/scene/elevationRepair';
import { DEFAULT_DESIGN, exteriorById } from '../../src/styles/presets';
import { resolveSpec } from '../../src/styles/spec';
import { pointInPolygon } from '../../src/core/geometry';
import { OUTDOOR_TYPES, type BuildingModel } from '../../src/core/types';

export interface Soup { pos: Float32Array; glass: boolean; key: string }
export interface Shape { all: Soup[] }
const MM = 0.001;
// 「名前」= 入、「-名前」= 切
const sw = (e?: string) => Object.fromEntries((e ?? '').split(',').filter(Boolean).map((k) => (k.startsWith('-') ? [k.slice(1), false] : [k, true])));
(globalThis as Record<string, unknown>).__READ = sw(process.env.READ);
const g = globalThis as Record<string, unknown>;
// three の 3DS 読み込みが画像の読み先に触るだけなので、形だけのものを置く
g.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {} }), createElement: () => ({ getContext: () => null, style: {} }) };

/** 設計の 3D データ → 三角形（m、Y が上、平面図と同じ向き: x = 右、z = 下） */
export async function truthSoup(file: string): Promise<Soup[]> {
  const b = readFileSync(file);
  const m = await importModelFile({ name: path.basename(file), data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer });
  const out: Soup[] = [];
  m.raw.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  m.raw.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.visible === false) return;
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const p = geo.attributes.position;
    const pos = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
      pos[i * 3] = v.x * MM;
      pos[i * 3 + 1] = v.z * MM;
      pos[i * 3 + 2] = -v.y * MM;
    }
    const d = mesh.userData as { glass?: boolean; materialName?: string; baked?: { glass?: boolean; materialName?: string } };
    out.push({ pos, glass: !!(d.baked?.glass ?? d.glass), key: `${mesh.name}|${d.baked?.materialName ?? d.materialName ?? ''}` });
  });
  return out;
}

/** 間取り → 3D の三角形（建物・屋根・閉じた戸） */
export function ourSoup(model: BuildingModel): Soup[] {
  const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
  const spec = resolveSpec(DEFAULT_DESIGN.specId, DEFAULT_DESIGN.specPatch);
  const out: Soup[] = [];
  const take = (root: THREE.Object3D) => {
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
      const p = geo.attributes.position;
      const pos = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray(pos, i * 3);
      const key = String(mesh.userData.matKey ?? mesh.name);
      out.push({ pos, glass: /glass/.test(key) && !/rail|guard/.test(key), key });
    });
  };
  const mat = (k: string) => Object.assign(new THREE.MeshBasicMaterial(), { name: k });
  const { mb, meta } = buildBuilding(model, { exterior: ext, spec });
  take(mb.build(mat, { name: 'building' }));
  for (const d of meta.doors) {
    const grp = new THREE.Group();
    grp.add(d.mb.build(mat, { name: 'door' }));
    grp.position.copy(d.origin);
    grp.rotation.set(0, d.yaw0, 0);
    take(grp);
  }
  take(buildRoofs(model, ext).mb.build(mat, { name: 'roof' }));
  return out;
}

const eachTri = (ss: Soup[], fn: (p: Float32Array, i: number, s: Soup) => void) => {
  for (const s of ss) for (let i = 0; i + 8 < s.pos.length; i += 9) fn(s.pos, i, s);
};

/** 立っている面の面積の並び（x・z それぞれ 1 cm 刻み）。床から 0.3〜2.3 m */
function profile(ss: Soup[], y0: number): [Map<number, number>, Map<number, number>] {
  const X = new Map<number, number>();
  const Z = new Map<number, number>();
  eachTri(ss, (p, i, s) => {
    if (s.glass) return;
    const cy = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
    if (cy < y0 + 0.3 || cy > y0 + 2.3) return;
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 0.02) return;
    if (Math.abs(nx) / l > 0.999) { const k = Math.round(p[i] * 100); X.set(k, (X.get(k) ?? 0) + l / 2); }
    if (Math.abs(nz) / l > 0.999) { const k = Math.round(p[i + 2] * 100); Z.set(k, (Z.get(k) ?? 0) + l / 2); }
  });
  return [X, Z];
}

function bestShift(a: Map<number, number>, b: Map<number, number>): { d: number; s: number } {
  const votes = new Map<number, number>();
  for (const [ka, wa] of a) for (const [kb, wb] of b) votes.set(ka - kb, (votes.get(ka - kb) ?? 0) + Math.min(wa, wb, 12));
  let best = { d: 0, s: -1 };
  for (const [d] of votes) {
    let s = 0;
    for (let e = -4; e <= 4; e++) s += (votes.get(d + e) ?? 0) * (1 - Math.abs(e) / 6);
    if (s > best.s) best = { d, s };
  }
  return best;
}

/** 上から見た柱ごとの面の高さ（マスの中心を通る鉛直線が当たる y。上向き正） */
interface Cols { x0: number; z0: number; nx: number; nz: number; c: number; hits: { y: number; up: boolean; glass: boolean }[][] }
function columns(ss: Soup[], box: { x0: number; z0: number; x1: number; z1: number }, c: number): Cols {
  const nx = Math.ceil((box.x1 - box.x0) / c), nz = Math.ceil((box.z1 - box.z0) / c);
  const hits: Cols['hits'] = Array.from({ length: nx * nz }, () => []);
  eachTri(ss, (p, i, s) => {
    const ax = p[i], az = p[i + 2], bx = p[i + 3], bz = p[i + 5], cx = p[i + 6], cz = p[i + 8];
    const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(det) < 1e-9) return;
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - box.x0) / c - 0.5)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - box.x0) / c - 0.5));
    const j0 = Math.max(0, Math.ceil((Math.min(az, bz, cz) - box.z0) / c - 0.5)), j1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - box.z0) / c - 0.5));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const x = box.x0 + (k + 0.5) * c, z = box.z0 + (j + 0.5) * c;
      const u = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / det;
      const v = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      hits[j * nx + k].push({ y: p[i + 1] + u * (p[i + 4] - p[i + 1]) + v * (p[i + 7] - p[i + 1]), up: det < 0, glass: s.glass });
    }
  });
  for (const h of hits) h.sort((a, b) => a.y - b.y);
  return { ...box, nx, nz, c, hits };
}

/** 横から見た最初の面までの奥行き（面 = 外から見る向き）。NaN = 何も無い */
type FaceId = 'S' | 'N' | 'E' | 'W';
function facade(ss: Soup[], face: FaceId, box: { x0: number; z0: number; x1: number; z1: number }, y0: number, y1: number, c: number) {
  const ns = face === 'S' || face === 'N';
  const [u0, u1] = ns ? [box.x0, box.x1] : [box.z0, box.z1];
  const nu = Math.ceil((u1 - u0) / c), ny = Math.ceil((y1 - y0) / c);
  const dep = new Float32Array(nu * ny).fill(NaN);
  const gl = new Uint8Array(nu * ny);
  // 奥行き: 外の箱の面から内へ
  const D = (x: number, z: number) => (face === 'S' ? box.z1 - z : face === 'N' ? z - box.z0 : face === 'E' ? box.x1 - x : x - box.x0);
  eachTri(ss, (p, i, s) => {
    const U = (k: number) => (ns ? p[i + k] : p[i + k + 2]);
    const au = U(0), ay = p[i + 1], bu = U(3), by = p[i + 4], cu = U(6), cy = p[i + 7];
    const da = D(p[i], p[i + 2]), db = D(p[i + 3], p[i + 5]), dc = D(p[i + 6], p[i + 8]);
    if (Math.min(da, db, dc) < 0) return;
    const det = (bu - au) * (cy - ay) - (cu - au) * (by - ay);
    if (Math.abs(det) < 1e-9) return;
    const i0 = Math.max(0, Math.ceil((Math.min(au, bu, cu) - u0) / c - 0.5)), i1 = Math.min(nu - 1, Math.floor((Math.max(au, bu, cu) - u0) / c - 0.5));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / c - 0.5)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / c - 0.5));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const u = u0 + (k + 0.5) * c, y = y0 + (j + 0.5) * c;
      const a = ((u - au) * (cy - ay) - (cu - au) * (y - ay)) / det;
      const b = ((bu - au) * (y - ay) - (u - au) * (by - ay)) / det;
      if (a < 0 || b < 0 || a + b > 1) continue;
      const d = da + a * (db - da) + b * (dc - da);
      const q = j * nu + k;
      if (!(d >= dep[q])) { dep[q] = d; gl[q] = s.glass ? 1 : 0; }
    }
  });
  return { nu, ny, dep, gl };
}

const mode = (v: number[], pick: 'most' | 'highest' = 'most', bin = 0.02): { y: number; n: number } | null => {
  if (!v.length) return null;
  const m = new Map<number, number>();
  for (const x of v) { const k = Math.round(x / bin); m.set(k, (m.get(k) ?? 0) + 1); }
  const all = [...m].map(([k, n]) => ({ y: k * bin, n: n + ((m.get(k - 1) ?? 0) + (m.get(k + 1) ?? 0)) * 0.5 }));
  const top = Math.max(...all.map((a) => a.n));
  // 床の板は上の面と裏の面が同じ広さで重なる。床を測るときは、同じくらい広い面のうち上のもの
  return pick === 'most' ? all.find((a) => a.n === top)! : all.filter((a) => a.n >= top * 0.9).sort((a, b) => b.y - a.y)[0];
};
const mm = (v: number | null | undefined) => (v == null ? null : Math.round(v * 1000));

const dir = path.join(process.cwd(), 'node_modules', 'pdfjs-dist');
const read = (files: string[]) => parseFloorPlanPdfs(files.map((f) => ({ name: path.basename(f), data: new Uint8Array(readFileSync(f)) })), pdfjs as never, {
  cMapUrl: path.join(dir, 'cmaps') + '/', standardFontDataUrl: path.join(dir, 'standard_fonts') + '/', wasmUrl: path.join(dir, 'wasm') + '/',
} as never);

export function compare(model: BuildingModel, truth0: Soup[], ours: Soup[]) {
  const fl = [...model.floors].sort((a, b) => a.level - b.level);
  const main = fl.find((f) => f.level === 1) ?? fl[0];
  // ---- 位置合わせ（向きは 4 通り。壁の面の並びがいちばん重なる所）----
  const po = profile(ours, main.elevation * MM);
  let fit = { rot: 0, dx: 0, dz: 0, s: -1 };
  for (let rot = 0; rot < 4; rot++) {
    const r = truth0.map((s) => ({ ...s, pos: rotate(s.pos, rot) }));
    const pt = profile(r, 0.5);
    const a = bestShift(po[0], pt[0]), b = bestShift(po[1], pt[1]);
    if (a.s + b.s > fit.s) fit = { rot, dx: a.d / 100, dz: b.d / 100, s: a.s + b.s };
  }
  const truth = truth0.map((s) => ({ ...s, pos: shift(rotate(s.pos, fit.rot), fit.dx, fit.dz) }));
  // ---- 比べる範囲: 建物の外形 + 0.9 m ----
  const pts = fl.flatMap((f) => f.outline.flat());
  const box = { x0: Math.min(...pts.map((p) => p.x)) * MM - 0.9, x1: Math.max(...pts.map((p) => p.x)) * MM + 0.9, z0: Math.min(...pts.map((p) => p.y)) * MM - 0.9, z1: Math.max(...pts.map((p) => p.y)) * MM + 0.9 };
  const C = 0.1;
  const ct = columns(truth, box, C), co = columns(ours, box, C);
  const cellsOf = (poly: { x: number; y: number }[]) => {
    const out: number[] = [];
    for (let j = 0; j < ct.nz; j++) for (let k = 0; k < ct.nx; k++) if (pointInPolygon({ x: (box.x0 + (k + 0.5) * C) / MM, y: (box.z0 + (j + 0.5) * C) / MM }, poly)) out.push(j * ct.nx + k);
    return out;
  };
  const near = (v: number, a: number, b: number) => v >= a && v <= b;
  // ---- 床の高さ ----
  // 正解の床は設計の 3D だけから決める（ツールの床の高さを探す範囲に使うと、入・切で正解のほうが動く）。
  // 1 階 = GL+0.15〜1.2、その上は下の床から 2.5〜3.8 上で、いちばん広い面
  const tf = new Map<number, { y: number; n: number; of: number }>();
  let below: number | null = null;
  for (const f of fl.filter((x) => x.level >= 1)) {
    const cells = f.rooms.filter((r) => r.type !== 'void' && r.type !== 'garage' && r.type !== 'balcony' && r.type !== 'porch').flatMap((r) => cellsOf(r.polygon));
    const [lo, hi]: [number, number] = f.level === 1 ? [0.15, 1.2] : below == null ? [2.8, 4.6] : [below + 2.5, below + 3.8];
    const t = mode(cells.flatMap((q) => ct.hits[q].filter((h) => near(h.y, lo, hi)).map((h) => h.y)), 'highest');
    below = t?.y ?? null;
    if (t) tf.set(f.level, { ...t, of: cells.length });
  }
  const floors = fl.map((f) => {
    const t = tf.get(f.level);
    return { level: f.level, ours: f.elevation, truth: mm(t?.y), share: t ? +(t.n / Math.max(1, t.of)).toFixed(2) : 0 };
  });
  const FL = new Map(floors.map((f) => [f.level, (f.truth ?? f.ours) * MM]));
  // ---- 部屋ごとの床と天井 ----
  const rooms = fl.flatMap((f) => f.rooms.filter((r) => r.type !== 'void' && r.area > 0.7).map((r) => {
    const cells = cellsOf(r.polygon);
    const one = (cc: Cols, e: number) => {
      const fy = mode(cells.flatMap((q) => cc.hits[q].filter((h) => near(h.y, e - 0.62, e + 0.45)).map((h) => h.y)), 'highest');
      const ups = cells.flatMap((q) => cc.hits[q].filter((h) => near(h.y, e + 1.9, e + 6.5)).slice(0, 1).map((h) => h.y));
      const cy = mode(ups);
      return { floor: fy && fy.n > cells.length * 0.3 ? fy.y - e : null, ceil: cy && cy.n > cells.length * 0.3 ? cy.y - e : null };
    };
    const t = one(ct, FL.get(f.level)!), o = one(co, f.elevation * MM);
    return { level: f.level, name: r.name, type: r.type, area: +r.area.toFixed(1), floor: [mm(o.floor), mm(t.floor)], ceil: [mm(o.ceil), mm(t.ceil)] };
  }));
  // ---- 窓（ガラス）----
  const join = (ss: Soup[]) => { const gs = ss.filter((s) => s.glass); const out = new Float32Array(gs.reduce((n, s) => n + s.pos.length, 0)); let i = 0; for (const s of gs) { out.set(s.pos, i); i += s.pos.length; } return out; };
  const inBox = (p: GlassPanel) => near(p.cx, box.x0, box.x1) && near(p.cz, box.z0, box.z1) && p.yMax - p.yMin > 0.2 && p.width >= 0.3;
  const gt = glassPanels(join(truth)).filter(inBox), go = glassPanels(join(ours)).filter(inBox);
  const lvOf = (y: number) => [...FL].filter(([, e]) => e <= y + 0.35).sort((a, b) => b[1] - a[1])[0]?.[0] ?? fl[0].level;
  // 車のガラス（床から 1.0m より下で終わる）と、室内の戸の細いガラス（幅 30cm 未満）は窓に数えない
  const isCar = (t: GlassPanel) => t.yMax - FL.get(lvOf(t.yMin))! < 1.0;
  const roomAt = (lv: number, x: number, z: number) => fl.find((f) => f.level === lv)?.rooms.find((r) => pointInPolygon({ x: x / MM, y: z / MM }, r.polygon));
  // 両側とも室内の部屋にあるガラス（浴室の中・室内の建具）は、外まわりの窓と分けて数える
  const isInner = (t: GlassPanel, lv: number) => {
    const d = [-0.35, 0.35].map((k) => roomAt(lv, t.cx + (t.alongX ? 0 : k), t.cz + (t.alongX ? k : 0)));
    return d.every((r) => r && !OUTDOOR_TYPES.includes(r.type) && r.type !== 'void');
  };
  // 続き窓は 1 枚にまとまっていたり分かれていたりするので、同じ壁の面で幅が重なるものを 1 組にして比べる
  const [A, B] = [gt.filter((x) => !isCar(x)), go];
  const span = (p: GlassPanel): [number, number] => { const c = p.alongX ? p.cx : p.cz; return [c - p.width / 2, c + p.width / 2]; };
  const pair = (t: GlassPanel, o: GlassPanel) => {
    if (Math.abs((o.yMin + o.yMax) / 2 - (t.yMin + t.yMax) / 2) > 2) return false;
    if (Math.hypot(o.cx - t.cx, o.cz - t.cz) < 0.6 && o.alongX === t.alongX) return true;
    // 斜めの壁のガラスどうしは、上から見た範囲の中に相手の中心が入っていれば同じ所
    const [dt, dn] = [t.depth ?? 0, o.depth ?? 0];
    if (dt > t.width * 0.3 && dn > o.width * 0.3) {
      const [big, small] = o.width >= t.width ? [o, t] : [t, o];
      const [hx, hz] = big.alongX ? [big.width, big.depth!] : [big.depth!, big.width];
      return Math.abs(big.cx - small.cx) <= hx / 2 && Math.abs(big.cz - small.cz) <= hz / 2;
    }
    if (o.alongX !== t.alongX || Math.abs(t.alongX ? o.cz - t.cz : o.cx - t.cx) > 0.35) return false;
    const [p, q] = [span(t), span(o)];
    return Math.min(p[1], q[1]) - Math.max(p[0], q[0]) >= 0.5 * Math.min(t.width, o.width);
  };
  const wins: { level: number; at: [number, number]; ours: number[] | null; truth: number[] | null; inner: boolean; inDoor: boolean }[] = [];
  const seen = new Set<GlassPanel>();
  const lvOurs = (o: GlassPanel) => ([...fl].reverse().find((x) => x.elevation * MM <= o.yMin + 0.35) ?? fl[0]).level;
  const len = (ps: GlassPanel[]) => { let end = -Infinity, sum = 0; for (const [lo, hi] of ps.map(span).sort((x, y) => x[0] - y[0])) { sum += Math.max(0, hi - Math.max(lo, end)); end = Math.max(end, hi); } return sum; };
  for (const start of [...A, ...B]) {
    if (seen.has(start)) continue;
    const [ts, os]: [GlassPanel[], GlassPanel[]] = [[], []];
    const todo = [start];
    seen.add(start);
    while (todo.length) {
      const p = todo.pop()!;
      const mine = A.includes(p);
      (mine ? ts : os).push(p);
      for (const q of mine ? B : A) if (!seen.has(q) && (mine ? pair(p, q) : pair(q, p))) { seen.add(q); todo.push(q); }
    }
    const lv = ts.length ? lvOf(Math.min(...ts.map((t) => t.yMin))) : lvOurs(os[0]);
    const row = (ps: GlassPanel[], e: number) => (ps.length ? [mm(Math.min(...ps.map((p) => p.yMin)) - e)!, mm(Math.max(...ps.map((p) => p.yMax)) - e)!, mm(len(ps))!] : null);
    // 相手の無いガラスのうち、図面で戸と読んだ所のもの（戸に付く細いガラス）は、余分な窓と分けて数える
    const inDoor = !ts.length && os.every((p) => fl.find((f) => f.level === lv)?.openings.some((o) => {
      const w = fl.find((f) => f.level === lv)!.walls.find((x) => x.id === o.wallId);
      if (!w || o.kind === 'window') return false;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1, t = (o.t0 + o.t1) / 2 / L;
      return Math.hypot((w.a.x + (w.b.x - w.a.x) * t) * MM - p.cx, (w.a.y + (w.b.y - w.a.y) * t) * MM - p.cz) < 0.5;
    }));
    wins.push({ inDoor, level: lv, at: [+start.cx.toFixed(2), +start.cz.toFixed(2)], truth: row(ts, FL.get(lv)!), ours: row(os, (fl.find((f) => f.level === lv)?.elevation ?? 0) * MM), inner: isInner(start, lv) });
  }
  // ---- 上から見た形: いちばん上の面 ----
  const foot = new Uint8Array(ct.nx * ct.nz);
  const topOf = (cc: Cols, q: number) => { const h = cc.hits[q]; return h.length ? h[h.length - 1].y : -9; };
  const top = { n: 0, ok: 0, high: 0, low: 0, extra: 0, missing: 0 };
  const map: number[][] = [];
  for (let q = 0; q < foot.length; q++) {
    const a = topOf(co, q), b = topOf(ct, q);
    const A = a > 1.8, B = b > 1.8;
    if (!A && !B) continue;
    top.n++;
    if (A && !B) top.extra++;
    else if (B && !A) top.missing++;
    else if (Math.abs(a - b) <= 0.15) top.ok++;
    else if (a > b) top.high++;
    else top.low++;
    map.push([q, mm(a)!, mm(b)!]);
  }
  const maxOf = (cc: Cols) => { const v = cc.hits.map((h) => (h.length ? h[h.length - 1].y : -9)).filter((y) => y > 2).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length * 0.998)] : 0; };
  // ---- 四方から見た形 ----
  const yTop = Math.max(maxOf(ct), maxOf(co)) + 0.2;
  const faces = Object.fromEntries((['S', 'N', 'E', 'W'] as FaceId[]).map((id) => {
    const a = facade(ours, id, box, 0.55, yTop, 0.05), b = facade(truth, id, box, 0.55, yTop, 0.05);
    let n = 0, ok = 0, gi = 0, gu = 0;
    for (let q = 0; q < a.dep.length; q++) {
      const x = a.dep[q], y = b.dep[q];
      if (Number.isNaN(x) && Number.isNaN(y)) continue;
      n++;
      if (Math.abs(x - y) <= 0.15) ok++;
      if (a.gl[q] || b.gl[q]) { gu++; if (a.gl[q] && b.gl[q]) gi++; }
    }
    return [id, { n, ok, share: +(ok / n).toFixed(3), glass: gu ? +(gi / gu).toFixed(3) : null }];
  }));
  return { fit, truth, box, cols: { nx: ct.nx, nz: ct.nz, map }, floors, max: [mm(maxOf(co)), mm(maxOf(ct))], rooms, wins, top, faces };
}
const rotate = (p: Float32Array, r: number) => {
  if (!r) return p;
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) { let x = p[i], z = p[i + 2]; for (let k = 0; k < r; k++) [x, z] = [-z, x]; o[i] = x; o[i + 1] = p[i + 1]; o[i + 2] = z; }
  return o;
};
const shift = (p: Float32Array, dx: number, dz: number) => { const o = p.slice(); for (let i = 0; i < o.length; i += 3) { o[i] += dx; o[i + 2] += dz; } return o; };

/** 1 軒の点数（合っている数 / 比べた数） */
export function tally(r: ReturnType<typeof compare>) {
  const T: Record<string, [number, number]> = {};
  const add = (k: string, ok: boolean) => { const t = (T[k] ??= [0, 0]); t[1]++; if (ok) t[0]++; };
  const ok = (a: number | null, b: number | null, e: number) => a != null && b != null && Math.abs(a - b) <= e;
  for (const f of r.floors) if (f.truth != null && f.share > 0.25) add('床の高さ', ok(f.ours, f.truth, 30));
  add('最高高さ', ok(r.max[0], r.max[1], 150));
  for (const x of r.rooms) {
    if (x.floor[1] != null) add('部屋の床', ok(x.floor[0], x.floor[1], 40));
    if (x.ceil[1] != null) add('部屋の天井', ok(x.ceil[0], x.ceil[1], 60));
  }
  for (const w of r.wins) {
    if (w.inner) { if (w.truth) add('室内のガラス', !!w.ours); continue; }
    if (!w.truth) { add(w.inDoor ? '戸のガラス（設計の3Dに無い）' : '余分な窓', false); continue; }
    add('窓がある', !!w.ours);
    if (!w.ours) continue;
    add('窓の下端', ok(w.ours[0], w.truth[0], 100));
    add('窓の上端', ok(w.ours[1], w.truth[1], 100));
    add('窓の幅', ok(w.ours[2], w.truth[2], 150));
  }
  T['上から見た形%'] = [r.top.ok, r.top.n];
  T['横から見た形%'] = [Object.values(r.faces).reduce((s, f) => s + f.ok, 0), Object.values(r.faces).reduce((s, f) => s + f.n, 0)];
  return T;
}

if (process.argv[1]?.endsWith('shape3d.ts')) {
  const [inDir, outDir, only] = process.argv.slice(2);
  mkdirSync(outDir, { recursive: true });
  const log = console.log;
  console.log = () => {};
  console.warn = () => {};
  const names = readdirSync(inDir).filter((f) => f.endsWith('.3ds')).map((f) => f.slice(0, -4)).filter((n) => !only || only.split(',').includes(n)).sort();
  const sum: Record<string, [number, number]> = {};
  const gap = { floor: [] as number[], max: [] as number[], sill: [] as number[], head: [] as number[] };
  for (const n of names) {
    const pdfs = readdirSync(inDir).filter((f) => f === `${n}.pdf` || new RegExp(`^${n}_\\d\\.pdf$`).test(f)).sort().map((f) => path.join(inDir, f));
    const model = await read(pdfs);
    if (!model.floors.length) { log(n, '読み取り失敗'); continue; }
    repairElevation(model, { design: DEFAULT_DESIGN });
    const ours = ourSoup(model);
    const r = compare(model, await truthSoup(path.join(inDir, `${n}.3ds`)), ours);
    const t = tally(r);
    for (const [k, [a, b]] of Object.entries(t)) { const s = (sum[k] ??= [0, 0]); s[0] += a; s[1] += b; }
    const { truth, ...rest } = r;
    writeFileSync(path.join(outDir, `${n}.json`), JSON.stringify({ tally: t, ...rest }));
    writeFileSync(path.join(outDir, `${n}.model.json`), JSON.stringify(model));
    const pack = (ss: Soup[]) => ss.map((s) => ({ k: s.key, g: s.glass, p: Buffer.from(s.pos.buffer, s.pos.byteOffset, s.pos.byteLength).toString('base64') }));
    writeFileSync(path.join(outDir, `${n}.soup.json`), JSON.stringify({ box: r.box, ours: pack(ours), truth: pack(truth) }));
    for (const w of r.wins) if (w.truth && w.ours) { gap.sill.push(Math.abs(w.ours[0] - w.truth[0])); gap.head.push(Math.abs(w.ours[1] - w.truth[1])); }
    for (const f of r.floors) if (f.truth != null && f.share > 0.25) gap.floor.push(Math.abs(f.ours - f.truth));
    gap.max.push(Math.abs(r.max[0]! - r.max[1]!));
    log(n, Object.entries(t).map(([k, [a, b]]) => (k.endsWith('%') ? `${k.slice(0, -1)} ${Math.round((a / b) * 100)}%` : `${k} ${a}/${b}`)).join('  '));
  }
  log('合計', Object.entries(sum).map(([k, [a, b]]) => (k.endsWith('%') ? `${k.slice(0, -1)} ${Math.round((a / b) * 100)}%` : `${k} ${a}/${b}`)).join('  '));
  const avg = (a: number[]) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : '-');
  log(`差の平均(mm) 床 ${avg(gap.floor)} 最高 ${avg(gap.max)} 窓の下端 ${avg(gap.sill)} 上端 ${avg(gap.head)}`);
}
