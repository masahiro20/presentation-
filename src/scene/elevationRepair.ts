/**
 * 立面を起こしたとき（3D を作った直後）の「見つける → 直す → 作り直して確かめる → 悪くならないときだけ採る → 記録する」。
 * docs/specs/auto-repair/spec.md の「2. 立面を起こしたとき」。
 *
 * - 見つける（inspectElevation）: できた 3D の面に光線を当てて数える（外壁の抜け・屋根の穴・壁に埋もれた窓と戸・宙に浮いた窓・
 *   段の無い階段・外壁の外へ出た家具・上の階の床を突き抜けた木）＋間取りの数字の食い違い（階の高さ・天井の高さ）。
 * - 直す: 間取りのデータ（BuildingModel）を書き換える（方眼で見て取り消せる）。直しは 1 つずつ「元へ戻す手順」を持つ。
 * - 確かめる: 直したモデルで建物と屋根だけを作り直し（画面は要らない）、同じ点検をもう一度回す。
 *   その問題が消えて、ほかの数字がどれも悪くなっていないときだけ採る。採らない直しは跡を残さず戻して、要確認に出す。
 * - 繰り返しは REPAIR_MAX_ROUNDS まで。取り消した直しは、同じモデルの中では直し直さない。
 *
 * アプリ・体験リンク・撮影ページ（MCP の render_views・一括点検）のどれも、ここの repairElevation を通す。
 */
import * as THREE from 'three';
import type { BuildingModel, Floor, Opening, RoofPatch, Room, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { REPAIR_MAX_ROUNDS, type RepairLeft, type RepairRecord } from '../core/repair';
import { pointInPolygon, insideLoops } from '../core/geometry';
import { skipDecks, skipOpenings } from '../core/skipFloor';
import { isBasementLevel } from '../core/basement';
import { isCourtyardRoom } from '../core/courtyard';
import { compareReadings } from '../parser/readingGate';
import { buildBuilding, type BuildingMeta } from './building';
import { buildRoofs } from './roof';
import { auditEnvelopeOf, envelopeTargets, TriGrid, type EnvelopeAudit } from './selfCheck';
import { DEFAULT_DESIGN, type DesignOptions } from '../styles/presets';
import { exteriorFor, stairBuildOf, stairStringerOf, woodTrimOf } from '../coordinate/catalog';
import { effectiveOpening, resolveSpec, type BuilderSpec } from '../styles/spec';
import type { Viewer } from './viewer';

const MM = 0.001;
const IDENTITY = new THREE.Matrix4();

/** 取り消しの手順（直し 1 つぶん。ほかの直しを巻き込まないように、変えた所だけを戻す） */
export type ElevationUndoOp =
  | { op: 'removeWall'; level: number; id: string }
  | { op: 'wallProps'; level: number; id: string; exterior: boolean; outsideSign?: 1 | -1 }
  | { op: 'removeRoofPatch'; id: string }
  | { op: 'restoreRoofPatch'; patch: RoofPatch; index: number }
  | { op: 'floorHeights'; floors: { level: number; elevation: number; height: number; ceilingHeight: number; rooms: { id: string; ceilingHeight?: number }[] }[] }
  | { op: 'restoreOpening'; level: number; opening: Opening; index: number };

/** 設計士に場所が分かる言い方（建具の両側の部屋の名前。内部の番号は出さない） */
function whereOf(f: Floor, o: Opening): string {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return '';
  const len = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const ux = (w.b.x - w.a.x) / len;
  const uy = (w.b.y - w.a.y) / len;
  const t = (o.t0 + o.t1) / 2;
  const names: string[] = [];
  for (const s of [1, -1]) {
    const p = { x: w.a.x + ux * t - uy * 300 * s, y: w.a.y + uy * t + ux * 300 * s };
    const r = f.rooms.find((x) => pointInPolygon(p, x.polygon));
    if (r?.name && !names.includes(r.name)) names.push(r.name);
  }
  return names.length ? `（${names.join('・')}）` : '';
}

/** 立面のタイミングで自動で直した所（共通の記録 RepairRecord に、問題の鍵と取り消しの手順を足したもの） */
export interface ElevationRepair extends RepairRecord {
  stage: 'elevation';
  /** 問題の鍵（取り消した直しを、同じモデルの中で直し直さないために覚える） */
  key: string;
  undo: ElevationUndoOp[];
}

declare module '../core/types' {
  interface ParseReport {
    /** 立面を起こしたときに自動で直した所（取り消せる。取り消したものも undone: true で残る） */
    elevationRepairs?: ElevationRepair[];
    /** 立面を起こしたときに見つけたが、自動では直さなかった所（最後に点検したときのもの） */
    elevationLeft?: RepairLeft[];
  }
}

export type ElevationIssueKind =
  | 'wall-gap'
  | 'wall-exterior'
  | 'wall-open'
  | 'roof-hole'
  | 'level-gap'
  | 'ceiling-clash'
  | 'opening-orphan'
  | 'opening-lost'
  | 'opening-floating'
  | 'stair-missing'
  | 'furniture-outside'
  | 'tree-through-floor';

/** 知らせに出す名前（社内向け） */
export const ELEVATION_KIND_LABEL: Record<ElevationIssueKind | 'rebuild', string> = {
  'wall-gap': '外壁の抜け',
  'wall-exterior': '外壁になっていない外まわりの壁',
  'wall-open': '外壁の抜け',
  'roof-hole': '屋根の穴',
  'level-gap': '階の高さの食い違い',
  'ceiling-clash': '上の階に食い込んだ天井',
  'opening-orphan': '壁の無い窓・戸',
  'opening-lost': '壁に埋もれた窓・戸',
  'opening-floating': '宙に浮いた窓・戸',
  'stair-missing': '段の無い階段',
  'furniture-outside': '外壁の外へ出た家具',
  'tree-through-floor': '上の階を突き抜けた木',
  rebuild: '3D の作り直し',
};

export interface ElevationIssue {
  kind: ElevationIssueKind;
  level: number;
  key: string;
  targetId?: string;
  /** 設計士に見せる一文 */
  label: string;
  /** 自動で直さない理由（fix が無いとき） */
  reason?: string;
  /** 直し方（根拠が十分なときだけ）。モデルを書き換えて、記録の中身を返す */
  fix?: (model: BuildingModel) => { label: string; evidence: string[]; before: string; after: string; undo: ElevationUndoOp[] } | null;
}

export interface ElevationInspection {
  issues: ElevationIssue[];
  /** 比べる数字（どれも小さいほど良い） */
  metrics: Record<string, number>;
  envelope: EnvelopeAudit;
}

/** 点検の相手: 間取りと、それから作った 3D（建物と屋根の面。あれば家具と外構も） */
export interface ElevationProbe {
  model: BuildingModel;
  meta: BuildingMeta;
  /** 3D を作ったときの仕様（窓・戸の高さのそろえ方が決まる） */
  spec: BuilderSpec;
  targets: THREE.Object3D[];
  furniture?: THREE.Object3D[];
  landscape?: THREE.Object3D[];
}

export interface ElevationRepairResult {
  /** 今回、新しく直した所（model.report.elevationRepairs にも足してある） */
  repairs: ElevationRepair[];
  /** 直さなかった・直せなかった所（要確認） */
  left: RepairLeft[];
  /** モデルを書き換えたか（true なら 3D を作り直す） */
  changed: boolean;
  /** 間取りは正しいのに、見ていた 3D に窓・戸・階段が無かった（3D を作り直せば出る） */
  rebuild: boolean;
  rounds: number;
  /** 点検と直しにかかった時間（ms）。inspectMs は最初の点検だけ */
  ms: number;
  inspectMs: number;
  before: Record<string, number>;
  after: Record<string, number>;
}

// ---------------------------------------------------------------------------
// 3D を作る（確かめ直し用: 建物と屋根だけ。画面・材料は要らない）
// ---------------------------------------------------------------------------

const probeMats = new Map<string, THREE.Material>();
const probeMat = (key: string): THREE.Material => {
  let m = probeMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial();
    m.name = key;
    probeMats.set(key, m);
  }
  return m;
};

function disposeProbe(p: ElevationProbe | null) {
  if (!p || !(p as { own?: boolean }).own) return;
  for (const o of p.targets) (o as THREE.Mesh).geometry?.dispose();
}

/** 間取りから建物と屋根を作る（Viewer.setModel と同じ作り方・同じ設定） */
export function buildProbe(model: BuildingModel, design: DesignOptions = DEFAULT_DESIGN): ElevationProbe {
  const e = exteriorFor(design);
  const ev = design.eaves;
  const ext = ev == null ? e : { ...e, roof: { ...e.roof, eaves: ev, verge: Math.min(e.roof.verge, ev) } };
  const spec = resolveSpec(design.specId, design.specPatch);
  const { mb, meta } = buildBuilding(model, { exterior: ext, spec, stairBuild: stairBuildOf(design), stairStringer: stairStringerOf(design), woodTrim: woodTrimOf(design) });
  const root = new THREE.Group();
  root.add(mb.build(probeMat, { name: 'building' }));
  for (const info of meta.doors) {
    // 戸は、ふだんの表示と同じ開き具合で置く（Viewer.poseDoor と同じ）
    const g = new THREE.Group();
    g.add(info.mb.build(probeMat, { name: 'door' }));
    g.position.copy(info.origin);
    g.rotation.set(0, info.yaw0, 0);
    const frac = info.staticOpen;
    if (info.kind === 'swing') g.rotation.y = info.yaw0 + info.openAngle * frac;
    else if (info.kind === 'roll') g.scale.y = Math.max(0.04, 1 - frac * 0.96);
    else g.position.addScaledVector(info.slideDir, info.slideDist * frac);
    root.add(g);
  }
  root.add(buildRoofs(model, ext, design.roofOverride, design.roofPitch).mb.build(probeMat, { name: 'roof' }));
  const probe: ElevationProbe = { model, meta, spec, targets: envelopeTargets([root]) };
  (probe as { own?: boolean }).own = true;
  return probe;
}

/** 今の画面の 3D を点検の相手にする（作り直さないので速い。家具と外構も見られる） */
export function probeFromViewer(viewer: Viewer): ElevationProbe | null {
  const v = viewer as unknown as { state: { model: BuildingModel; meta: BuildingMeta } | null; groups: Record<string, THREE.Group>; design: DesignOptions };
  if (!v.state) return null;
  return {
    model: v.state.model,
    meta: v.state.meta,
    spec: resolveSpec(v.design.specId, v.design.specPatch),
    targets: envelopeTargets([v.groups.building, v.groups.roof]),
    furniture: envelopeTargets([v.groups.furniture]),
    landscape: envelopeTargets([v.groups.landscape]),
  };
}

// ---------------------------------------------------------------------------
// 見つける
// ---------------------------------------------------------------------------

const nameOf = (o: THREE.Object3D): string => (o.userData.matKey as string | undefined) ?? o.name ?? '';
/** 壁の面（仕上げ）か。枠・ガラス・戸・巾木などは壁ではない */
const WALL_FACE = /^(ext\.(wall|accent|wallTop|concrete|foundation)|int\.(wall|accent|bathWall))/;

const r10 = (v: number) => Math.round(v / 10) * 10;
const lenOf = (w: { a: Vec2; b: Vec2 }) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
const floorName = (level: number) => (isBasementLevel(level) ? `地下${1 - level}階` : `${level}階`);

/** 外形の辺のうち、壁が載っていない区間（mm）。walls は辺と同じ線の上にある壁 */
interface EdgeCover {
  loop: number;
  i: number;
  a: Vec2;
  b: Vec2;
  L: number;
  /** 壁の無い区間 */
  gaps: [number, number][];
  /** 辺に載っている壁と、その区間 */
  walls: { w: Wall; t0: number; t1: number }[];
}

function edgeCovers(f: Floor): EdgeCover[] {
  const out: EdgeCover[] = [];
  f.outline.forEach((loop, li) => {
    if (loop.length < 3) return;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 500) continue;
      const ux = (b.x - a.x) / L;
      const uy = (b.y - a.y) / L;
      const walls: EdgeCover['walls'] = [];
      for (const w of f.walls) {
        const tol = Math.max(160, w.thickness);
        const da = Math.abs((w.a.x - a.x) * uy - (w.a.y - a.y) * ux);
        const db = Math.abs((w.b.x - a.x) * uy - (w.b.y - a.y) * ux);
        if (da > tol || db > tol) continue;
        const ta = (w.a.x - a.x) * ux + (w.a.y - a.y) * uy;
        const tb = (w.b.x - a.x) * ux + (w.b.y - a.y) * uy;
        const t0 = Math.max(0, Math.min(ta, tb));
        const t1 = Math.min(L, Math.max(ta, tb));
        if (t1 - t0 < 50) continue;
        walls.push({ w, t0, t1 });
      }
      const iv = walls.map((x) => [x.t0, x.t1] as [number, number]).sort((p, q) => p[0] - q[0]);
      const gaps: [number, number][] = [];
      let at = 0;
      for (const [s, e] of iv) {
        // 壁の継ぎ目の小さなすき間（壁厚ほど）は抜けではない
        if (s - at > 300) gaps.push([at, s]);
        at = Math.max(at, e);
      }
      if (L - at > 300) gaps.push([at, L]);
      out.push({ loop: li, i, a, b, L, gaps, walls });
    }
  });
  return out;
}

const roomAt = (f: Floor, p: Vec2) => f.rooms.find((r) => pointInPolygon(p, r.polygon));
/** 屋内の部屋か（吹抜は屋内。中庭・バルコニー・ポーチ・車庫・外構は、外に開いているのが正しいことがある） */
const isIndoor = (r: Room | undefined | null): boolean => !!r && !OUTDOOR_TYPES.includes(r.type) && !isCourtyardRoom(r);

/** 階の外まわりの壁の厚み（中央値。無ければ 150） */
function exteriorThickness(f: Floor): number {
  const t = f.walls
    .filter((w) => w.exterior)
    .map((w) => w.thickness)
    .sort((a, b) => a - b);
  return t.length ? t[Math.floor(t.length / 2)] : 150;
}

/** 外形の辺の外向き（a→b に対して左 = +1） */
function outsideSignOf(f: Floor, a: Vec2, b: Vec2): 1 | -1 {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / L;
  const ny = (b.x - a.x) / L;
  const mid = { x: (a.x + b.x) / 2 + nx * 200, y: (a.y + b.y) / 2 + ny * 200 };
  return insideLoops(mid, f.outline.filter((l) => l.length >= 3)) ? -1 : 1;
}

/** 屋根の穴の格子点（700 mm 間隔）を、隣り合うものどうしでまとめる */
function clusterCells(cells: number[][]): number[][][] {
  const left = cells.slice();
  const out: number[][][] = [];
  while (left.length) {
    const c = [left.pop()!];
    for (let k = 0; k < c.length; k++)
      for (let j = left.length - 1; j >= 0; j--)
        if (Math.abs(left[j][0] - c[k][0]) <= 710 && Math.abs(left[j][1] - c[k][1]) <= 710) c.push(left.splice(j, 1)[0]);
    out.push(c);
  }
  return out;
}

/**
 * 格子点（700 mm 間隔）のまとまりを、点のまわり half mm の四角の集まりとして、その外まわりの輪（多角形）にする。
 * 穴の形どおりに屋根を足すため（外接の四角だと、L 字の穴で建物の外まで屋根が出る）
 */
export function cellsOutline(cells: number[][], half: number): Vec2[] | null {
  if (!cells.length) return null;
  const step = half * 2;
  const x0 = Math.min(...cells.map((c) => c[0]));
  const y0 = Math.min(...cells.map((c) => c[1]));
  const key = (i: number, j: number) => `${i}|${j}`;
  const set = new Set(cells.map((c) => key(Math.round((c[0] - x0) / step), Math.round((c[1] - y0) / step))));
  // 升目の辺のうち、隣が無い辺（外まわり）を、升目を左に見る向きで集める
  const next = new Map<string, [number, number][]>();
  const add = (ax: number, ay: number, bx: number, by: number) => {
    const k = key(ax, ay);
    const l = next.get(k);
    if (l) l.push([bx, by]);
    else next.set(k, [[bx, by]]);
  };
  for (const k of set) {
    const [i, j] = k.split('|').map(Number);
    if (!set.has(key(i, j - 1))) add(i, j, i + 1, j);
    if (!set.has(key(i + 1, j))) add(i + 1, j, i + 1, j + 1);
    if (!set.has(key(i, j + 1))) add(i + 1, j + 1, i, j + 1);
    if (!set.has(key(i - 1, j))) add(i, j + 1, i, j);
  }
  let best: [number, number][] = [];
  let bestArea = 0;
  while (next.size) {
    const start = next.keys().next().value as string;
    const [sx, sy] = start.split('|').map(Number);
    const loop: [number, number][] = [[sx, sy]];
    let cur: [number, number] = [sx, sy];
    for (let guard = 0; guard < 100000; guard++) {
      const k = key(cur[0], cur[1]);
      const l = next.get(k);
      if (!l?.length) break;
      const n = l.pop()!;
      if (!l.length) next.delete(k);
      if (n[0] === sx && n[1] === sy) break;
      loop.push(n);
      cur = n;
    }
    let area = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(area) > bestArea) {
      bestArea = Math.abs(area);
      best = loop;
    }
  }
  if (best.length < 4) return null;
  // 一直線に並ぶ点を外す
  const pts = best.filter((p, i) => {
    const a = best[(i + best.length - 1) % best.length];
    const b = best[(i + 1) % best.length];
    return (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]) !== 0;
  });
  return pts.map((p) => ({ x: x0 - half + p[0] * step, y: y0 - half + p[1] * step }));
}

function wallFrame(w: Wall) {
  const L = lenOf(w) || 1;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  return { L, ux, uy, nx: -uy, ny: ux };
}

/**
 * できた 3D を点検する。数字（metrics）はどれも小さいほど良く、直しの前後で比べる。
 * issues は 1 か所ずつ。fix があるものは根拠が十分で自動で直せるもの、無いものは要確認（reason つき）
 */
export function inspectElevation(probe: ElevationProbe): ElevationInspection {
  const { model, targets } = probe;
  const issues: ElevationIssue[] = [];
  const floors = model.floors.slice().sort((a, b) => a.level - b.level);
  const skips = skipDecks(model);
  const env = auditEnvelopeOf(model, new TriGrid(targets));
  // 壁の面だけ（窓・戸の点検用。枠・ガラス・戸・巾木は壁ではない）
  const grid = new TriGrid(targets, (k) => WALL_FACE.test(k));

  // ---- 1. 外壁の抜け ----
  for (const f of floors) {
    const runs = env.walls.filter((x) => x.level === f.level);
    if (!runs.length) continue;
    const covers = edgeCovers(f);
    const used = new Set<string>();
    for (const run of runs) {
      const p = { x: run.at[0], y: run.at[1] };
      // 抜けの始点が載っている外形の辺
      const ec = covers.find((c) => {
        const ux = (c.b.x - c.a.x) / c.L;
        const uy = (c.b.y - c.a.y) / c.L;
        const t = (p.x - c.a.x) * ux + (p.y - c.a.y) * uy;
        return Math.abs((p.x - c.a.x) * uy - (p.y - c.a.y) * ux) < 5 && t > -5 && t < c.L + 5;
      });
      const where = `${floorName(f.level)}${run.room ? `・${run.room}` : ''}`;
      const base = { level: f.level, label: `${where}の外壁が ${run.len.toFixed(1)} m 抜けています` };
      if (!ec) {
        issues.push({ kind: 'wall-open', key: `wall-open|${f.level}|${run.at.join(',')}`, ...base, reason: '外形の線と合わない所です' });
        continue;
      }
      const ux = (ec.b.x - ec.a.x) / ec.L;
      const uy = (ec.b.y - ec.a.y) / ec.L;
      const t0 = (p.x - ec.a.x) * ux + (p.y - ec.a.y) * uy;
      const t1 = t0 + run.len * 1000;
      const gap = ec.gaps.find(([g0, g1]) => g0 < t1 + 250 && g1 > t0 - 250);
      const sign = outsideSignOf(f, ec.a, ec.b);
      const inN = { x: uy * sign, y: -ux * sign }; // 室内向き
      if (gap) {
        const key = `wall-gap|${f.level}|${ec.loop}|${ec.i}|${r10(gap[0])}|${r10(gap[1])}`;
        if (used.has(key)) continue;
        used.add(key);
        // 抜けのうち、内側が屋内の部屋の区間だけ壁を足す（車庫・ポーチ・バルコニー・部屋の読めていない所は、外に開いているのが正しいことがある）
        const runsIn: { t0: number; t1: number; room: string }[] = [];
        let other = '';
        for (let t = gap[0] + 50; t < gap[1]; t += 100) {
          const r = roomAt(f, { x: ec.a.x + ux * t + inN.x * 400, y: ec.a.y + uy * t + inN.y * 400 });
          const indoor = isIndoor(r);
          if (!indoor) {
            other = r ? r.name : other;
            continue;
          }
          const last = runsIn[runsIn.length - 1];
          if (last && t - last.t1 <= 100) last.t1 = Math.min(gap[1], t + 50);
          else runsIn.push({ t0: Math.max(gap[0], t - 50), t1: Math.min(gap[1], t + 50), room: r!.name });
        }
        const segs = runsIn.filter((r) => r.t1 - r.t0 >= 400).map((r) => ({ ...r, a: { x: Math.round(ec.a.x + ux * r.t0), y: Math.round(ec.a.y + uy * r.t0) }, b: { x: Math.round(ec.a.x + ux * r.t1), y: Math.round(ec.a.y + uy * r.t1) } }));
        const glen = Math.round(gap[1] - gap[0]);
        const total = Math.round(segs.reduce((q, r) => q + (r.t1 - r.t0), 0));
        const issue: ElevationIssue = { kind: 'wall-gap', key, ...base, label: `${where}の外形の線に、壁の無い所が ${(glen / 1000).toFixed(1)} m あります（外から室内が見えます）` };
        if (!segs.length) issue.reason = other ? `内側が「${other}」で、外に開いた区画かもしれません` : '抜けの内側に部屋が読めていません（ピロティ・通り抜けかもしれません）';
        else
          issue.fix = (m) => {
            const ff = m.floors.find((x) => x.level === f.level);
            if (!ff) return null;
            const th = exteriorThickness(ff);
            const undo: ElevationUndoOp[] = [];
            for (const sg of segs) {
              const id = uniqueId(ff.walls, `rep-w${f.level}`);
              ff.walls.push({ id, a: sg.a, b: sg.b, thickness: th, exterior: true, outsideSign: outsideSignOf(ff, sg.a, sg.b), joinedA: true, joinedB: true });
              undo.push({ op: 'removeWall', level: f.level, id });
            }
            const names = [...new Set(segs.map((r) => r.room))].join('・');
            return {
              label: `${where}の外形の線に沿って、外壁を ${(total / 1000).toFixed(1)} m 足しました`,
              evidence: ['外形（外壁の芯）の線の上に壁が無い', run.hit === '(なし)' ? '外から光線を当てると、何にも当たらず家を突き抜ける' : `外から光線を当てると室内の面（${run.hit}）に届く`, `内側は屋内の部屋「${names}」`],
              before: `壁なし（${(glen / 1000).toFixed(1)} m）`,
              after: `外壁 厚み ${th} mm・長さ ${total} mm${segs.length > 1 ? `（${segs.length} 枚）` : ''}`,
              undo,
            };
          };
        issues.push(issue);
        continue;
      }
      // 壁は載っているのに外から室内が見える: 外まわりの壁が内壁のまま（外装が張られない）か、壁が低い・開口が大きい
      const on = ec.walls.filter((x) => x.t0 < t1 + 250 && x.t1 > t0 - 250);
      const inner = on.filter((x) => !x.w.exterior && x.w.topMm == null);
      if (inner.length) {
        for (const x of inner) {
          const key = `wall-exterior|${f.level}|${x.w.id}`;
          if (used.has(key)) continue;
          used.add(key);
          issues.push({
            kind: 'wall-exterior',
            key,
            targetId: x.w.id,
            ...base,
            label: `${where}の外形の線の上の壁が、外壁になっていません（外装が張られず、室内の壁が外から見えます）`,
            fix: (m) => {
              const ff = m.floors.find((q) => q.level === f.level);
              const w = ff?.walls.find((q) => q.id === x.w.id);
              if (!ff || !w || w.exterior) return null;
              const undo: ElevationUndoOp[] = [{ op: 'wallProps', level: f.level, id: w.id, exterior: w.exterior, outsideSign: w.outsideSign }];
              w.exterior = true;
              w.outsideSign = outsideSignOf(ff, w.a, w.b);
              return {
                label: `${where}の外形の線の上の壁を、外壁にしました`,
                evidence: ['壁が外形（外壁の芯）の線の上にある', `外から光線を当てると室内の面（${run.hit}）に当たる`],
                before: '内壁',
                after: '外壁',
                undo,
              };
            },
          });
        }
        continue;
      }
      const key = `wall-open|${f.level}|${ec.loop}|${ec.i}|${r10(t0)}`;
      if (used.has(key)) continue;
      used.add(key);
      issues.push({ kind: 'wall-open', key, ...base, reason: '外形の線の上に壁はあります。壁の高さが低い（腰壁・手すり壁）か、ガラスの無い大きな開口です' });
    }
  }

  // ---- 2. 屋根の穴 ----
  for (const f of floors) {
    const holes = env.roofs.filter((x) => x.level === f.level);
    if (!holes.length) continue;
    const hitOf = new Map<string, string>();
    for (const h of holes) for (const c of h.cells ?? [h.at]) hitOf.set(`${c[0]}|${c[1]}`, h.hit);
    const all = holes.flatMap((h) => h.cells ?? [h.at]);
    for (const cells of clusterCells(all)) {
      const xs = cells.map((c) => c[0]);
      const ys = cells.map((c) => c[1]);
      const box = { minX: Math.min(...xs) - 350, minY: Math.min(...ys) - 350, maxX: Math.max(...xs) + 350, maxY: Math.max(...ys) + 350 };
      const at = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
      const key = `roof-hole|${f.level}|${box.minX}|${box.minY}|${box.maxX}|${box.maxY}`;
      const hits = [...new Set(cells.map((c) => hitOf.get(`${c[0]}|${c[1]}`) ?? ''))];
      const room = roomAt(f, { x: cells[0][0], y: cells[0][1] });
      const where = `${floorName(f.level)}${room ? `・${room.name}` : ''}`;
      const area = (cells.length * 0.49).toFixed(1);
      const issue: ElevationIssue = { kind: 'roof-hole', key, level: f.level, label: `${where}の上に屋根がありません（約 ${area} ㎡。真上から室内が見えます）` };
      const omits = (model.roofPatches ?? []).filter((p) => p.omit && p.level === f.level && patchHas(p, cells));
      const evidence = ['上の階が載らない範囲で、真上から光線を当てると屋根ではなく室内の面に当たる', `当たった面: ${hits.join('・')}（${cells.length} 点）`];
      // 設計士が「屋根を掛けない」と指定した範囲は、図面どおり（直さない）
      if (omits.some((p) => p.source !== 'elevation')) issue.reason = '「屋根を掛けない」と指定された範囲です';
      else if (cells.every((c) => {
        const r = roomAt(f, { x: c[0], y: c[1] });
        return !!r && !isIndoor(r);
      }))
        issue.reason = `「${room?.name ?? ''}」で、空に開いた区画かもしれません`;
      else if (omits.length)
        // 立面図の読み取りが「屋根なし」にした範囲の下に、屋内の部屋がある: 読み違いなので屋根を戻す
        issue.fix = (m) => {
          const undo: ElevationUndoOp[] = [];
          const list = m.roofPatches ?? [];
          for (const p of omits) {
            const i = list.findIndex((x) => x.id === p.id);
            if (i >= 0) undo.push({ op: 'restoreRoofPatch', patch: JSON.parse(JSON.stringify(list[i])) as RoofPatch, index: i });
          }
          if (!undo.length) return null;
          m.roofPatches = list.filter((x) => !omits.some((p) => p.id === x.id));
          if (!m.roofPatches.length) delete m.roofPatches;
          return { label: `${where}の「屋根なし」（立面図の読み取り）を外して、屋根を掛けました（約 ${area} ㎡）`, evidence: [...evidence, '「屋根なし」は立面図の読み取りが入れたもので、その下に屋内の部屋がある'], before: '屋根なし', after: '屋根あり（おまかせの掛け方）', undo };
        };
      else
        issue.fix = (m) => {
          const loop = cellsOutline(cells, 350);
          if (!loop) return null;
          const id = uniqueId(m.roofPatches ?? [], `rep-roof${f.level}`);
          m.roofPatches = [...(m.roofPatches ?? []), { id, level: f.level, at, loop }];
          return { label: `${where}の屋根の穴（約 ${area} ㎡）を、屋根で覆いました`, evidence, before: '屋根なし', after: `屋根を足した範囲 約 ${area} ㎡（${Math.round(box.maxX - box.minX)}×${Math.round(box.maxY - box.minY)} mm の中）`, undo: [{ op: 'removeRoofPatch', id }] };
        };
      issues.push(issue);
    }
  }

  // ---- 3. 階と階のすき間・食い込み（床の高さは、下の階の床＋階高で積むのがこのツールの決まり） ----
  const above = floors.filter((f) => !isBasementLevel(f.level));
  const gaps: string[] = [];
  for (let i = 0; i + 1 < above.length; i++) {
    const d = above[i + 1].elevation - (above[i].elevation + above[i].height);
    if (Math.abs(d) > 10) gaps.push(`${floorName(above[i].level)}の床 ${Math.round(above[i].elevation)}＋階高 ${Math.round(above[i].height)} と ${floorName(above[i + 1].level)}の床 ${Math.round(above[i + 1].elevation)}（${d > 0 ? 'すき間' : '食い込み'} ${Math.abs(Math.round(d))} mm）`);
  }
  if (gaps.length) {
    const plausible = (h: number) => h >= 2100 && h <= 4500;
    const issue: ElevationIssue = { kind: 'level-gap', key: 'level-gap', level: above[0].level, label: `階の高さが合っていません: ${gaps.join('／')}` };
    // 階高そのものがありえない値なら、どちらが正しいか決められない
    if (!above.slice(0, -1).every((f) => plausible(f.height))) issue.reason = '階高がふつうの範囲（2,100〜4,500 mm）に無く、どちらを合わせるか決められません';
    else
      issue.fix = (m) => {
        const fl = m.floors.filter((f) => !isBasementLevel(f.level)).sort((a, b) => a.level - b.level);
        const undo: ElevationUndoOp[] = [snapshotHeights(m)];
        const before = fl.map((f) => `${floorName(f.level)} ${Math.round(f.elevation)}`).join('・');
        const sh = m.heights?.storyHeights;
        for (let i = 0; i + 1 < fl.length; i++) {
          const diff = fl[i + 1].elevation - fl[i].elevation;
          // 立面図・3D データの階高と床の差が合っているときは、床の高さのほうが図面どおり（階高を合わせる）
          if (sh?.[i] != null && Math.abs(sh[i] - diff) <= 10 && plausible(diff)) fl[i].height = diff;
          else fl[i + 1].elevation = fl[i].elevation + fl[i].height;
        }
        return {
          label: '階の高さの食い違いを、下の階の床＋階高で積み直しました',
          evidence: ['床の高さは「下の階の床＋階高」で積む（読み込み・階の追加と同じ決まり）', ...gaps],
          before: `床の高さ ${before}`,
          after: `床の高さ ${fl.map((f) => `${floorName(f.level)} ${Math.round(f.elevation)}`).join('・')}`,
          undo,
        };
      };
    issues.push(issue);
  } else {
    // ---- 3b. 天井が上の階の床に食い込む（階の高さが合っているときだけ見る） ----
    for (const f of above) {
      const over = [f.ceilingHeight, ...f.rooms.map((r) => r.ceilingHeight ?? 0)].filter((c) => c > f.height - 100);
      if (!over.length) continue;
      const isTop = f === above[above.length - 1];
      if (isTop) continue; // 最上階の上は屋根（勾配天井・高い天井は図面どおりのことがある）
      issues.push({
        kind: 'ceiling-clash',
        key: `ceiling-clash|${f.level}`,
        level: f.level,
        label: `${floorName(f.level)}の天井（${Math.round(Math.max(...over))} mm）が、上の階の床（階高 ${Math.round(f.height)} mm）に食い込んでいます`,
        fix: (m) => {
          const ff = m.floors.find((x) => x.level === f.level);
          if (!ff) return null;
          const undo: ElevationUndoOp[] = [snapshotHeights(m)];
          const cap = ff.height - 200;
          const was = Math.max(ff.ceilingHeight, ...ff.rooms.map((r) => r.ceilingHeight ?? 0));
          if (ff.ceilingHeight > cap) ff.ceilingHeight = cap;
          for (const r of ff.rooms) if (r.ceilingHeight != null && r.ceilingHeight > cap) r.ceilingHeight = cap;
          return {
            label: `${floorName(f.level)}の天井を、上の階の床の下（階高 − 200 mm）に収めました`,
            evidence: [`天井 ${Math.round(was)} mm が階高 ${Math.round(ff.height)} mm を越えている`, '天井は階高 − 200 mm まで（仕様の天井高の上書きと同じ決まり）'],
            before: `天井 ${Math.round(was)} mm`,
            after: `天井 ${Math.round(cap)} mm`,
            undo,
          };
        },
      });
    }
  }

  // ---- 4. 窓・戸（壁が無い・壁に埋もれた・宙に浮いた） ----
  // 3D は、上の階の壁を下の階に合わせる・短い壁を吸収するなどの下ごしらえをしてから作るので、位置は間取りのままで当てる
  const wallAt = (f: Floor, w: Wall, t: number, y: number): boolean => {
    const fr = wallFrame(w);
    const half = w.thickness / 2;
    const px = w.a.x + fr.ux * t;
    const py = w.a.y + fr.uy * t;
    for (const sg of [1, -1]) {
      const o = new THREE.Vector3((px + fr.nx * sg * (half + 500)) * MM, y, (py + fr.ny * sg * (half + 500)) * MM);
      const hits = grid.cast(o, new THREE.Vector3(-fr.nx * sg, 0, -fr.ny * sg), (w.thickness + 1000) * MM);
      if (hits.some((h) => h.distance > 0.5 - 0.06 && h.distance < 0.5 + w.thickness * MM + 0.06)) return true;
    }
    return false;
  };
  /** 壁の天端（床からの mm）を、真上からの光線で測る */
  const wallTopAt = (f: Floor, w: Wall, t: number): number | null => {
    const fr = wallFrame(w);
    const o = new THREE.Vector3((w.a.x + fr.ux * t) * MM, (f.elevation + f.height + 3000) * MM, (w.a.y + fr.uy * t) * MM);
    const ys = grid
      .cast(o, new THREE.Vector3(0, -1, 0), (f.height + 3000) * MM + 0.05)
      .map((h) => h.y)
      .filter((y) => y < (f.elevation + f.height) * MM + 0.05 && y > f.elevation * MM + 0.05);
    return ys.length ? Math.round(Math.max(...ys) / MM - f.elevation) : null;
  };
  for (const f of floors) {
    for (const o0 of skipOpenings(skips, f)) {
      // 3D は、仕様（サッシの上端 = 天井・天井までの戸）で高さをそろえてから作る。点検も同じ高さで見る
      const o = { ...o0, ...effectiveOpening(o0, f.ceilingHeight, probe.spec) };
      const w = f.walls.find((x) => x.id === o.wallId);
      const kindName = o.kind === 'window' ? '窓' : '戸';
      if (!w) {
        issues.push({ kind: 'opening-orphan', key: `opening-orphan|${f.level}|${o.id}`, level: f.level, targetId: o.id, label: `${floorName(f.level)}の${kindName}${whereOf(f, o)}が載る壁がありません（3D に出ません）`, reason: '載っていた壁が無く、位置が分かりません' });
        continue;
      }
      const fr = wallFrame(w);
      const width = o.t1 - o.t0;
      if (width < 200 || o.height < 200) continue;
      const tm = (o.t0 + o.t1) / 2;
      if (tm < 0 || tm > fr.L) {
        issues.push({ kind: 'opening-orphan', key: `opening-orphan|${f.level}|${o.id}`, level: f.level, targetId: o.id, label: `${floorName(f.level)}の${kindName}${whereOf(f, o)}が壁の端より外にあります`, reason: '壁の長さに収まらない位置です（図面読込の方眼で確かめてください）' });
        continue;
      }
      const yMid = (f.elevation + o.sill + o.height / 2) * MM;
      // 壁に埋もれた: 開口の幅の 1/4・1/2・3/4 のどこでも、開口の真ん中の高さに壁の面がある
      const buried = [0.25, 0.5, 0.75].every((k) => wallAt(f, w, o.t0 + width * k, yMid));
      if (buried) {
        issues.push({ kind: 'opening-lost', key: `opening-lost|${f.level}|${o.id}`, level: f.level, targetId: o.id, label: `${floorName(f.level)}の${kindName}${whereOf(f, o)}が 3D で壁に埋もれています`, reason: '間取りには窓・戸があります。3D を作り直しても出ないときは、方眼で壁と開口の重なりを確かめてください' });
        continue;
      }
      // 宙に浮いた: 開口の上のほうの高さで、両脇に壁が無い（壁は開口の下のほうにしか無い）。
      // ガラスも枠も無い通り口（open）は、浮いて見える物が無いので見ない。並んだ窓は、ひとまとまりの両脇で見る
      if (o.kind === 'open') continue;
      let g0 = o.t0;
      let g1 = o.t1;
      for (let grown = true; grown; ) {
        grown = false;
        for (const q of f.openings) {
          if (q.wallId !== o.wallId || q.id === o.id) continue;
          if (q.t0 < g0 && q.t1 > g0 - 400) ((g0 = q.t0), (grown = true));
          if (q.t1 > g1 && q.t0 < g1 + 400) ((g1 = q.t1), (grown = true));
        }
      }
      const jambs = [g0 - 150, g1 + 150].filter((t) => t > 60 && t < fr.L - 60);
      if (!jambs.length) continue;
      const yHigh = (f.elevation + o.sill + o.height * 0.85) * MM;
      if (jambs.some((t) => wallAt(f, w, t, yHigh))) continue;
      const tops = jambs.map((t) => wallTopAt(f, w, t)).filter((v): v is number => v != null);
      if (!tops.length) continue;
      const top = Math.max(...tops);
      if (top >= o.sill + o.height - 60 || top < 200) continue;
      const key = `opening-floating|${f.level}|${o.id}`;
      const over = Math.round(o.sill + o.height - top);
      issues.push({
        kind: 'opening-floating',
        key,
        level: f.level,
        targetId: o.id,
        label: `${floorName(f.level)}の${kindName}${whereOf(f, o)}が、壁の天端（${top} mm）より ${over} mm 上へ出ています`,
        fix: (m) => {
          const ff = m.floors.find((x) => x.level === f.level);
          const idx = ff ? ff.openings.findIndex((x) => x.id === o.id) : -1;
          if (!ff || idx < 0) return null;
          const op = ff.openings[idx];
          const undo: ElevationUndoOp[] = [{ op: 'restoreOpening', level: f.level, opening: JSON.parse(JSON.stringify(op)) as Opening, index: idx }];
          const evidence = [`壁の天端は床から ${top} mm（3D で測った高さ）`, `${kindName}の上端は床から ${Math.round(op.sill + op.height)} mm`];
          const before = `腰高 ${Math.round(op.sill)}・高さ ${Math.round(op.height)} mm`;
          const room = top - op.sill - 50;
          // 高さを収められるのは、3D が間取りの高さのまま作る窓だけ（仕様で上端を天井にそろえる窓は、高さを変えても 3D が変わらない）
          const keeps = effectiveOpening(op, ff.ceilingHeight, probe.spec).height === op.height;
          if (op.kind === 'window' && room >= 300 && keeps) {
            op.height = room;
            return { label: `${floorName(f.level)}の窓${whereOf(f, o)}を、壁の高さに収めました`, evidence, before, after: `腰高 ${Math.round(op.sill)}・高さ ${Math.round(op.height)} mm`, undo };
          }
          // 両側とも屋外（バルコニーの外まわりの手すり壁・塀）なら、窓の読み違い（屋外どうしの境の低い壁に窓は付かない）。
          // 片側が室内なら、壁が低いのか窓が違うのか決められないので直さない
          const wl = ff.walls.find((x) => x.id === op.wallId);
          if (!wl) return null;
          const wf = wallFrame(wl);
          const tm2 = (op.t0 + op.t1) / 2;
          const indoor = [1, -1].some((sg) => {
            const r = roomAt(ff, { x: wl.a.x + wf.ux * tm2 + wf.nx * sg * (wl.thickness / 2 + 300), y: wl.a.y + wf.uy * tm2 + wf.ny * sg * (wl.thickness / 2 + 300) });
            return isIndoor(r);
          });
          if (indoor) return null;
          ff.openings.splice(idx, 1);
          return { label: `${floorName(f.level)}の${kindName}${whereOf(f, o)}を外しました（屋外どうしの境の低い壁で、壁の高さに入りません）`, evidence: [...evidence, '壁の両側とも屋外（バルコニーの手すり壁・塀）', '壁の天端までに 300 mm の開口が入らない'], before, after: 'なし', undo };
        },
      });
    }
  }

  // ---- 5. 階段（上がる階段の範囲に、段の形があるか） ----
  // いちばん上の階の「上がる階段」（ロフト・屋上への階段）は行き先の階が無く、3D では立てないので見ない
  const stairFloors = floors.filter((f) => f !== floors[floors.length - 1] && f.stairs.some((s) => s.goesUp));
  if (stairFloors.length) {
    const pos: Float32Array[] = [];
    const mats: THREE.Matrix4[] = [];
    for (const o of targets) {
      if (/^(f\.downlight|f\.cove|ext\.roof|ext\.glass)/.test(nameOf(o))) continue;
      const g = (o as THREE.Mesh).geometry;
      const p = g?.getAttribute('position');
      if (!p) continue;
      pos.push(p.array as Float32Array);
      mats.push(o.matrixWorld);
    }
    const v = new THREE.Vector3();
    for (const f of stairFloors)
      for (const s of f.stairs) {
        if (!s.goesUp) continue;
        const cx = ((s.minX + s.maxX) / 2) * MM;
        const cz = ((s.minY + s.maxY) / 2) * MM;
        const hw = Math.max(0.2, ((s.maxX - s.minX) / 2) * MM - 0.05);
        const hd = Math.max(0.2, ((s.maxY - s.minY) / 2) * MM - 0.05);
        const y0 = f.elevation * MM + 0.15;
        const y1 = (f.elevation + f.height) * MM - 0.05;
        let n = 0;
        for (let k = 0; k < pos.length && n < 60; k++) {
          const a = pos[k];
          const ident = mats[k].equals(IDENTITY);
          for (let i = 0; i + 8 < a.length && n < 60; i += 9) {
            v.set((a[i] + a[i + 3] + a[i + 6]) / 3, (a[i + 1] + a[i + 4] + a[i + 7]) / 3, (a[i + 2] + a[i + 5] + a[i + 8]) / 3);
            if (!ident) v.applyMatrix4(mats[k]);
            if (Math.abs(v.x - cx) < hw && Math.abs(v.z - cz) < hd && v.y > y0 && v.y < y1) n++;
          }
        }
        if (n < 20) issues.push({ kind: 'stair-missing', key: `stair-missing|${f.level}|${s.id}`, level: f.level, targetId: s.id, label: `${floorName(f.level)}の階段の範囲に、段の形がほとんどありません`, reason: '間取りには階段があります。3D を作り直しても出ないときは、方眼で階段の形を確かめてください' });
      }
  }

  // ---- 6. 外壁の外へ出た家具（画面の 3D があるときだけ） ----
  if (probe.furniture?.length) {
    const found = new Map<string, { level: number; n: number; at: Vec2 }>();
    const v = new THREE.Vector3();
    for (const o of probe.furniture) {
      const key = nameOf(o);
      // 光の帯・影・ラグなど薄い面、屋外に置く物は数えない
      if (/^(f\.coveGlow|f\.downlight|f\.shadow|f\.rug|l\.|x\.)/.test(key) || !key.startsWith('f.')) continue;
      const p = (o as THREE.Mesh).geometry?.getAttribute('position');
      if (!p) continue;
      const a = p.array as Float32Array;
      for (let i = 0; i + 2 < a.length; i += 9) {
        v.set(a[i], a[i + 1], a[i + 2]).applyMatrix4(o.matrixWorld);
        const f = floorAtY(floors, v.y / MM);
        if (!f) continue;
        const q = { x: v.x / MM, y: v.z / MM };
        const loops = f.outline.filter((l) => l.length >= 3);
        if (!loops.length || insideLoops(q, loops) || f.rooms.some((r) => pointInPolygon(q, r.polygon))) continue;
        const d = distToLoops(q, loops);
        // 壁の厚みの中（外壁の芯から 250 mm まで）は外ではない。遠く離れた物（庭の家具）も別
        if (d < 250 || d > 2500) continue;
        const cell = `${f.level}|${Math.round(q.x / 1500)}|${Math.round(q.y / 1500)}`;
        const g = found.get(cell) ?? { level: f.level, n: 0, at: { x: Math.round(q.x), y: Math.round(q.y) } };
        g.n++;
        found.set(cell, g);
      }
    }
    for (const [cell, g] of found) {
      if (g.n < 6) continue;
      issues.push({ kind: 'furniture-outside', key: `furniture-outside|${cell}`, level: g.level, label: `${floorName(g.level)}の家具が、外壁の外へ出ています（図面の ${g.at.x}, ${g.at.y} のあたり）`, reason: '家具の置き場所は自動では動かしません（3D の「家具」の道具で動かせます）' });
    }
  }

  // ---- 7. 上の階の床を突き抜けた木（画面の 3D があるときだけ） ----
  if (probe.landscape?.length && floors.length > 1) {
    const found = new Map<string, { level: number; n: number; at: Vec2 }>();
    const v = new THREE.Vector3();
    const ups = floors.filter((f) => f.level >= 2 && f.outline.some((l) => l.length >= 3));
    for (const o of probe.landscape) {
      if (!/^l\.(leaf|trunk)/.test(nameOf(o))) continue;
      const p = (o as THREE.Mesh).geometry?.getAttribute('position');
      if (!p) continue;
      const a = p.array as Float32Array;
      for (let i = 0; i + 2 < a.length; i += 9) {
        v.set(a[i], a[i + 1], a[i + 2]).applyMatrix4(o.matrixWorld);
        const q = { x: v.x / MM, y: v.z / MM };
        for (const f of ups) {
          // 床の上 300 mm から天井まで（室内に入り込んだ葉・幹）
          if (v.y / MM < f.elevation + 300 || v.y / MM > f.elevation + f.height - 100) continue;
          const loops = f.outline.filter((l) => l.length >= 3);
          if (!insideLoops(q, loops) || distToLoops(q, loops) < 300) continue;
          const room = f.rooms.find((r) => pointInPolygon(q, r.polygon));
          if (!room || room.type === 'void' || OUTDOOR_TYPES.includes(room.type)) continue;
          const cell = `${f.level}|${Math.round(q.x / 2000)}|${Math.round(q.y / 2000)}`;
          const g = found.get(cell) ?? { level: f.level, n: 0, at: { x: Math.round(q.x), y: Math.round(q.y) } };
          g.n++;
          found.set(cell, g);
        }
      }
    }
    for (const [cell, g] of found) {
      if (g.n < 12) continue;
      issues.push({ kind: 'tree-through-floor', key: `tree-through-floor|${cell}`, level: g.level, label: `庭の木が、${floorName(g.level)}の室内へ突き抜けています（図面の ${g.at.x}, ${g.at.y} のあたり）`, reason: '植栽の位置は自動では動かしません（3D の「外構」の道具で動かせます）' });
    }
  }

  const count = (k: ElevationIssueKind) => issues.filter((i) => i.kind === k).length;
  const metrics: Record<string, number> = {
    wallHoles: env.walls.length,
    wallHoleM: Math.round(env.walls.reduce((s, x) => s + x.len, 0) * 10) / 10,
    roofHoles: env.roofs.reduce((s, x) => s + x.n, 0),
    levelGaps: gaps.length,
    ceilingClash: count('ceiling-clash'),
    openingOrphan: count('opening-orphan'),
    openingLost: count('opening-lost'),
    openingFloating: count('opening-floating'),
    stairMissing: count('stair-missing'),
  };
  return { issues, metrics, envelope: env };
}

function floorAtY(floors: Floor[], yMm: number): Floor | undefined {
  return floors.find((f) => yMm >= f.elevation - 50 && yMm < f.elevation + f.height - 50);
}

function distToLoops(p: Vec2, loops: Vec2[][]): number {
  let d = Infinity;
  for (const l of loops)
    for (let i = 0; i < l.length; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
      d = Math.min(d, Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u));
    }
  return d;
}

function patchHas(p: RoofPatch, cells: number[][]): boolean {
  const loop = p.loop ?? (p.rect ? [{ x: p.rect.minX, y: p.rect.minY }, { x: p.rect.maxX, y: p.rect.minY }, { x: p.rect.maxX, y: p.rect.maxY }, { x: p.rect.minX, y: p.rect.maxY }] : null);
  if (!loop) return cells.some((c) => Math.hypot(c[0] - p.at.x, c[1] - p.at.y) < 3000);
  return cells.some((c) => pointInPolygon({ x: c[0], y: c[1] }, loop));
}

function uniqueId(list: { id: string }[], prefix: string): string {
  const ids = new Set(list.map((x) => x.id));
  for (let n = 1; ; n++) if (!ids.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

function snapshotHeights(m: BuildingModel): ElevationUndoOp {
  return { op: 'floorHeights', floors: m.floors.map((f) => ({ level: f.level, elevation: f.elevation, height: f.height, ceilingHeight: f.ceilingHeight, rooms: f.rooms.filter((r) => r.ceilingHeight != null).map((r) => ({ id: r.id, ceilingHeight: r.ceilingHeight })) })) };
}

function applyUndo(model: BuildingModel, ops: ElevationUndoOp[]) {
  for (const u of ops.slice().reverse()) {
    if (u.op === 'removeRoofPatch') {
      if (model.roofPatches) {
        model.roofPatches = model.roofPatches.filter((p) => p.id !== u.id);
        if (!model.roofPatches.length) delete model.roofPatches;
      }
      continue;
    }
    if (u.op === 'restoreRoofPatch') {
      const list = (model.roofPatches ?? []).filter((p) => p.id !== u.patch.id);
      list.splice(Math.min(u.index, list.length), 0, JSON.parse(JSON.stringify(u.patch)) as RoofPatch);
      model.roofPatches = list;
      continue;
    }
    if (u.op === 'floorHeights') {
      for (const s of u.floors) {
        const f = model.floors.find((x) => x.level === s.level);
        if (!f) continue;
        f.elevation = s.elevation;
        f.height = s.height;
        f.ceilingHeight = s.ceilingHeight;
        for (const r of s.rooms) {
          const room = f.rooms.find((x) => x.id === r.id);
          if (room) room.ceilingHeight = r.ceilingHeight;
        }
      }
      continue;
    }
    const f = model.floors.find((x) => x.level === u.level);
    if (!f) continue;
    if (u.op === 'removeWall') f.walls = f.walls.filter((w) => w.id !== u.id);
    else if (u.op === 'wallProps') {
      const w = f.walls.find((x) => x.id === u.id);
      if (w) {
        w.exterior = u.exterior;
        if (u.outsideSign == null) delete w.outsideSign;
        else w.outsideSign = u.outsideSign;
      }
    } else if (u.op === 'restoreOpening') {
      const i = f.openings.findIndex((x) => x.id === u.opening.id);
      const copy = JSON.parse(JSON.stringify(u.opening)) as Opening;
      if (i >= 0) f.openings[i] = copy;
      else f.openings.splice(Math.min(u.index, f.openings.length), 0, copy);
    }
  }
}

// ---------------------------------------------------------------------------
// 直す → 確かめる → 採る／戻す
// ---------------------------------------------------------------------------

const worseThan = (a: Record<string, number>, b: Record<string, number>): string[] => Object.keys(a).filter((k) => (b[k] ?? 0) > a[k] + 1e-9);

/** 読み取りの点検（compareReadings）に使う、軽い写し（階の中身だけ深く写す） */
const snapshotModel = (m: BuildingModel): BuildingModel => ({ ...m, floors: JSON.parse(JSON.stringify(m.floors)) as Floor[], roofPatches: m.roofPatches ? (JSON.parse(JSON.stringify(m.roofPatches)) as RoofPatch[]) : undefined });

/**
 * 3D を作った直後に回す。model を書き換える（直したときだけ）。
 * - opts.probe: 今の画面の 3D（probeFromViewer）。渡すと最初の点検で 3D を作り直さない
 * - 直したものは model.report.elevationRepairs に足し、直さなかったものは model.report.elevationLeft に入れ替える
 */
export function repairElevation(model: BuildingModel, opts: { design?: DesignOptions; probe?: ElevationProbe | null } = {}): ElevationRepairResult {
  const t0 = performance.now();
  const design = opts.design ?? DEFAULT_DESIGN;
  const empty: ElevationRepairResult = { repairs: [], left: [], changed: false, rebuild: false, rounds: 0, ms: 0, inspectMs: 0, before: {}, after: {} };
  if (!model?.floors?.length) return empty;
  const report = (model.report ??= {} as BuildingModel['report']);
  const undone = new Set((report.elevationRepairs ?? []).filter((r) => r.undone).map((r) => r.key));
  let probe: ElevationProbe | null = opts.probe && opts.probe.model === model ? opts.probe : buildProbe(model, design);
  let cur = inspectElevation(probe);
  const inspectMs = performance.now() - t0;
  const before = cur.metrics;
  const repairs: ElevationRepair[] = [];
  const rejected = new Map<string, string>();
  let rebuild = false;
  let rounds = 0;

  // 画面の 3D に窓・戸・階段が無い: 間取りから作り直して確かめる（作り直せば出るなら、画面の 3D が古い）
  if (opts.probe && probe === opts.probe && cur.issues.some((i) => i.kind === 'opening-lost' || i.kind === 'stair-missing')) {
    const fresh = buildProbe(model, design);
    const again = inspectElevation(fresh);
    const lost = (x: ElevationInspection) => x.metrics.openingLost + x.metrics.stairMissing;
    if (lost(again) < lost(cur)) rebuild = true;
    // 家具・外構の点検は画面の 3D でしかできないので、その結果は持ち越す
    again.issues.push(...cur.issues.filter((i) => i.kind === 'furniture-outside' || i.kind === 'tree-through-floor'));
    probe = fresh;
    cur = again;
  }

  const carry = cur.issues.filter((i) => i.kind === 'furniture-outside' || i.kind === 'tree-through-floor');
  const reinspect = (): ElevationInspection => {
    disposeProbe(probe);
    probe = buildProbe(model, design);
    const x = inspectElevation(probe);
    x.issues.push(...carry);
    return x;
  };
  /** 直しを試す: 当てはめて作り直し、問題が消えて、どの数字も悪くなっていなければ採る。だめなら跡を残さず戻す */
  const attempt = (list: ElevationIssue[]): boolean => {
    const base = snapshotModel(model);
    const applied: { issue: ElevationIssue; rec: ElevationRepair }[] = [];
    for (const issue of list) {
      const r = issue.fix!(model);
      if (!r) continue;
      applied.push({ issue, rec: { id: `er-${Date.now().toString(36)}-${(report.elevationRepairs?.length ?? 0) + repairs.length + applied.length + 1}`, stage: 'elevation', kind: issue.kind, level: issue.level, targetId: issue.targetId, key: issue.key, ...r } });
    }
    if (!applied.length) {
      for (const issue of list) rejected.set(issue.key, issue.kind === 'opening-floating' ? '片側が室内の壁です。壁が低いのか、窓・戸が違うのか決められません' : '直し方を当てはめられませんでした');
      return false;
    }
    let next: ElevationInspection | null = null;
    let why = '';
    try {
      next = reinspect();
      const keys = new Set(next.issues.map((i) => i.key));
      const remain = applied.filter((a) => keys.has(a.issue.key));
      const worse = worseThan(cur.metrics, next.metrics);
      if (remain.length) why = '直しても、その問題が消えませんでした';
      else if (worse.length) why = `直すと、ほかの点検の数字が悪くなります（${worse.join('・')}）`;
      else {
        const cmp = compareReadings(base, model);
        if (cmp.worse) why = `直すと、読み取りの点検が悪くなります（${cmp.reasons.filter((s) => s.includes('悪化')).join('・')}）`;
      }
    } catch (e) {
      why = `直したモデルから 3D を作れませんでした（${(e as Error).message}）`;
    }
    if (!why && next) {
      cur = next;
      repairs.push(...applied.map((a) => a.rec));
      return true;
    }
    for (const a of applied.slice().reverse()) applyUndo(model, a.rec.undo);
    if (list.length === 1) rejected.set(list[0].key, why);
    return false;
  };

  for (; rounds < REPAIR_MAX_ROUNDS; rounds++) {
    const cands = cur.issues.filter((i) => i.fix && !undone.has(i.key) && !rejected.has(i.key));
    if (!cands.length) break;
    const n0 = repairs.length;
    // まとめて試し、だめなら 1 つずつ（1 つの悪い直しが、ほかの正しい直しを巻き添えにしないように）
    if (cands.length === 1) attempt(cands);
    else if (!attempt(cands))
      for (const c of cands) {
        const live = cur.issues.find((i) => i.key === c.key && i.fix);
        if (live) attempt([live]);
      }
    if (repairs.length === n0) break;
  }
  disposeProbe(probe);

  const left: RepairLeft[] = cur.issues
    .filter((i) => !undone.has(i.key))
    .map((i) => ({ stage: 'elevation' as const, kind: i.kind, level: i.level, targetId: i.targetId, label: i.label, reason: rejected.get(i.key) ?? i.reason ?? '直しを試す回数の上限に達しました' }));
  if (repairs.length) report.elevationRepairs = [...(report.elevationRepairs ?? []), ...repairs];
  if (left.length) report.elevationLeft = left;
  else delete report.elevationLeft;
  return { repairs, left, changed: repairs.length > 0, rebuild, rounds, ms: Math.round(performance.now() - t0), inspectMs: Math.round(inspectMs), before, after: cur.metrics };
}

/** 自動で直した所を取り消す（その直しで変えた所だけを戻す）。同じモデルの中では、取り消した直しは直し直さない */
export function undoElevationRepair(model: BuildingModel, id: string): boolean {
  const r = model.report?.elevationRepairs?.find((x) => x.id === id && !x.undone);
  if (!r) return false;
  applyUndo(model, r.undo);
  r.undone = true;
  return true;
}

/** model.report に載っている、立面のタイミングの記録（読み込み結果の「自動で直した所」「要確認」の並びへ足す） */
export function elevationRepairsOf(model: BuildingModel): { repairs: ElevationRepair[]; left: RepairLeft[] } {
  return { repairs: model.report?.elevationRepairs ?? [], left: model.report?.elevationLeft ?? [] };
}

/** 3D を作る入口（体験リンク・撮影ページ）用: 先に直してから、直ったモデルで 3D を作る。知らせは出さない */
export function setModelRepaired(viewer: Viewer, model: BuildingModel): ElevationRepairResult {
  let res: ElevationRepairResult;
  try {
    res = repairElevation(model, { design: viewer.design });
  } catch (e) {
    console.warn('立面の自動修正に失敗', e);
    res = { repairs: [], left: [], changed: false, rebuild: false, rounds: 0, ms: 0, inspectMs: 0, before: {}, after: {} };
  }
  viewer.setModel(model);
  return res;
}

/** 社内向けの知らせ（トースト）の文。知らせることが無ければ null */
export function elevationRepairMessage(res: ElevationRepairResult): { text: string; ms: number } | null {
  const tally = (kinds: string[]) => {
    const n = new Map<string, number>();
    for (const k of kinds) {
      const name = ELEVATION_KIND_LABEL[k as ElevationIssueKind] ?? k;
      n.set(name, (n.get(name) ?? 0) + 1);
    }
    return [...n].map(([name, c]) => `${name} ${c} か所`).join('・');
  };
  const parts: string[] = [];
  if (res.repairs.length) parts.push(`自動で直しました: ${tally(res.repairs.map((r) => r.kind))}（図面読込で確認できます）`);
  if (res.left.length) {
    const first = res.left[0];
    const walls = res.left.some((l) => l.kind === 'wall-gap' || l.kind === 'wall-open');
    parts.push(`外観の自己点検: ${tally(res.left.map((l) => l.kind))}。${first.label}（自動で直さない理由: ${first.reason}）${res.left.length > 1 ? ` ほか ${res.left.length - 1} か所` : ''}${walls ? '。「図面読込」の「間取りを手で修正する」で壁を描き足せます' : ''}`);
  }
  if (!parts.length) return null;
  return { text: parts.join('　'), ms: res.left.length ? 10000 : 7000 };
}
