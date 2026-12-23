/**
 * 外観の自己点検（3D を作るたびに、読み取りの崩れを数で出す）。
 * 目で見て気づく「外壁が抜けて室内が見える」「屋根に穴」を光線で調べる。アプリ（3D を作った直後の通知）と
 * 一括点検（scripts/audit）の両方で使う。
 */
import * as THREE from 'three';
import type { Viewer } from './viewer';
import { isCourtyardRoom } from '../core/courtyard';
import { isExteriorWorks, isSeparateGarage, OUTDOOR_TYPES, type BuildingModel } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { modelForBuild } from './building';
import { lowWallIds } from '../core/wallCorners';

export interface EnvelopeAudit {
  wallSamples: number;
  roofSamples: number;
  /** 外壁の抜け（連続した区間ごと。len は m、at は図面座標 mm） */
  walls: { level: number; len: number; at: number[]; hit: string; room: string }[];
  /** 屋根の穴（当たった面ごとの点数。cells は穴の格子点すべて: 図面座標 mm。自動の直しで覆う範囲を決めるのに使う） */
  roofs: { level: number; n: number; at: number[]; hit: string; cells?: number[][] }[];
}

/**
 * 点検用: 出来上がった 3D の外皮を光線で調べる（目で見て気づく崩れを数で出す）。
 * - 外壁: 各階の外形の辺に沿って 0.4m ごと、外から壁の中ほど（床 +1.2m）へ水平に光線を当て、最初に当たるのが外装（ext.*）か。
 *   室内の面（int.*）・家具に当たる／何にも当たらない所は「外壁が抜けている」。
 * - 屋根: 上の階が載らない範囲を 0.5m 格子で上から下へ光線を当て、最初に当たるのが屋根・外装か。床や天井に当たる所は「屋根の穴」。
 * 返す span は連続した抜けを 1 か所にまとめたもの（長さ m・階・中の部屋）
 */
export function auditEnvelope(viewer: Viewer): EnvelopeAudit {
  const v = viewer as unknown as { state: { model: BuildingModel } | null; groups: Record<string, THREE.Group> };
  if (!v.state) return { wallSamples: 0, roofSamples: 0, walls: [], roofs: [] };
  return auditEnvelopeOf(v.state.model, envelopeTargets([v.groups.building, v.groups.roof]));
}

/** 光線を当てる相手（建物と屋根の、見えている面） */
export function envelopeTargets(groups: THREE.Object3D[]): THREE.Object3D[] {
  const targets: THREE.Object3D[] = [];
  for (const g of groups) {
    g.updateWorldMatrix(true, true);
    g.traverse((o) => (o as THREE.Mesh).isMesh && o.visible && targets.push(o));
  }
  return targets;
}

/**
 * 面の三角形を 1 m の升目（平面）に分けて持ち、光線を当てる。
 * three の Raycaster は 1 本ごとに建物の全部の三角形を調べるので、点検の光線（数百本）で 0.3 秒ほど止まっていた。
 * 当たり方は Raycaster と同じ: 見えている面だけ・材料の表裏の設定どおり・近い順。
 */
export class TriGrid {
  private meshes: { key: string; pos: ArrayLike<number>; side: THREE.Side }[] = [];
  private cells = new Map<number, number[]>();
  private ray = new THREE.Ray();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private c = new THREE.Vector3();
  private p = new THREE.Vector3();
  private stamp: Int32Array[] = [];
  private tick = 0;
  /** 表に入れた三角形の数（0 なら、当てる相手が無い） */
  size = 0;

  constructor(targets: THREE.Object3D[], only?: (key: string) => boolean) {
    const v = new THREE.Vector3();
    const ident = new THREE.Matrix4();
    for (const o of targets) {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible) continue;
      // 当たり判定を外してある面（間接照明の光の帯）は数えない
      if (m.raycast !== THREE.Mesh.prototype.raycast) continue;
      const mat = m.material as THREE.Material | THREE.Material[];
      const mm = Array.isArray(mat) ? mat[0] : mat;
      const key = mm?.name || m.name || '?';
      if (only && !only(key)) continue;
      let geo = m.geometry;
      if (!geo?.getAttribute('position')) continue;
      if (geo.index) geo = geo.toNonIndexed();
      const src = geo.getAttribute('position').array as ArrayLike<number>;
      let pos: ArrayLike<number> = src;
      if (!m.matrixWorld.equals(ident)) {
        const out = new Float32Array(src.length);
        for (let i = 0; i + 2 < src.length; i += 3) {
          v.set(src[i], src[i + 1], src[i + 2]).applyMatrix4(m.matrixWorld);
          out[i] = v.x;
          out[i + 1] = v.y;
          out[i + 2] = v.z;
        }
        pos = out;
      }
      const mi = this.meshes.push({ key, pos, side: mm?.side ?? THREE.FrontSide }) - 1;
      const n = Math.floor(pos.length / 9);
      this.stamp.push(new Int32Array(n));
      this.size += n;
      for (let t = 0; t < n; t++) {
        const i = t * 9;
        const x0 = Math.floor(Math.min(pos[i], pos[i + 3], pos[i + 6]));
        const x1 = Math.floor(Math.max(pos[i], pos[i + 3], pos[i + 6]));
        const z0 = Math.floor(Math.min(pos[i + 2], pos[i + 5], pos[i + 8]));
        const z1 = Math.floor(Math.max(pos[i + 2], pos[i + 5], pos[i + 8]));
        if (!Number.isFinite(x0 + x1 + z0 + z1) || x1 - x0 > 400 || z1 - z0 > 400) continue;
        for (let x = x0; x <= x1; x++)
          for (let z = z0; z <= z1; z++) {
            const k = (x + 20000) * 40000 + (z + 20000);
            const cell = this.cells.get(k);
            if (cell) cell.push(mi, t);
            else this.cells.set(k, [mi, t]);
          }
      }
    }
  }

  /** o から d（長さ 1）へ far まで。当たった所を近い順に返す */
  cast(o: THREE.Vector3, d: THREE.Vector3, far: number): { distance: number; key: string; y: number }[] {
    this.ray.set(o, d);
    const tick = ++this.tick;
    const x0 = Math.floor(Math.min(o.x, o.x + d.x * far));
    const x1 = Math.floor(Math.max(o.x, o.x + d.x * far));
    const z0 = Math.floor(Math.min(o.z, o.z + d.z * far));
    const z1 = Math.floor(Math.max(o.z, o.z + d.z * far));
    const out: { distance: number; key: string; y: number }[] = [];
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        const cell = this.cells.get((x + 20000) * 40000 + (z + 20000));
        if (!cell) continue;
        for (let q = 0; q < cell.length; q += 2) {
          const mi = cell[q];
          const t = cell[q + 1];
          if (this.stamp[mi][t] === tick) continue;
          this.stamp[mi][t] = tick;
          const m = this.meshes[mi];
          const pos = m.pos;
          const i = t * 9;
          this.a.set(pos[i], pos[i + 1], pos[i + 2]);
          this.b.set(pos[i + 3], pos[i + 4], pos[i + 5]);
          this.c.set(pos[i + 6], pos[i + 7], pos[i + 8]);
          const hit = m.side === THREE.BackSide ? this.ray.intersectTriangle(this.c, this.b, this.a, true, this.p) : this.ray.intersectTriangle(this.a, this.b, this.c, m.side === THREE.FrontSide, this.p);
          if (!hit) continue;
          const dist = this.p.distanceTo(o);
          if (dist <= far) out.push({ distance: dist, key: m.key, y: this.p.y });
        }
      }
    return out.sort((p, q) => p.distance - q.distance);
  }
}

/** auditEnvelope の中身（画面が無くても、作った 3D の面の集まりがあれば調べられる。自動の直しの確かめ直しにも使う） */
export function auditEnvelopeOf(model: BuildingModel, targets: THREE.Object3D[] | TriGrid): EnvelopeAudit {
  const grid = targets instanceof TriGrid ? targets : new TriGrid(targets);
  const keyOf = (hit: { key: string } | undefined) => hit?.key ?? '';
  const cast = (o: THREE.Vector3, d: THREE.Vector3, far: number) => grid.cast(o, d, far)[0];
  const MMv = 0.001;
  const inLoop = (p: { x: number; y: number }, l: { x: number; y: number }[]) => {
    let c = false;
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i].y > p.y !== l[j].y > p.y && p.x < ((l[j].x - l[i].x) * (p.y - l[i].y)) / (l[j].y - l[i].y) + l[i].x) c = !c;
    return c;
  };
  const inOutline = (p: { x: number; y: number }, loops: { x: number; y: number }[][]) => loops.filter((l) => l.length >= 3 && inLoop(p, l)).length % 2 === 1;
  const roomAt = (f: BuildingModel['floors'][number], p: { x: number; y: number }) => f.rooms.find((r) => inLoop(p, r.polygon));
  // 車庫・カーポート・ポーチ・バルコニー（手すりは床 +1.2m より低い）は外に開いているのが正しい
  const OPEN = new Set(['garage', 'carport', 'parking', 'porch', 'deck', 'terrace', 'balcony']);
  const walls: { level: number; len: number; at: number[]; hit: string; room: string }[] = [];
  const roofs: EnvelopeAudit['roofs'] = [];
  let wallSamples = 0;
  let roofSamples = 0;
  for (const f of model.floors) {
    const y = (f.elevation + 1200) * MMv;
    for (const loop of f.outline) {
      if (loop.length < 3) continue;
      let run: { len: number; at: number[]; hit: string; room: string } | null = null;
      const flush = () => {
        if (run && run.len >= 0.6) walls.push({ level: f.level, ...run, len: Math.round(run.len * 10) / 10 });
        run = null;
      };
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        if (L < 500) continue;
        const ux = (b.x - a.x) / L;
        const uy = (b.y - a.y) / L;
        // 外向き: 辺の中点から少し外へ出た点が外形の外なら +n
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        let nx = uy;
        let ny = -ux;
        if (inOutline({ x: mid.x + nx * 200, y: mid.y + ny * 200 }, f.outline)) [nx, ny] = [-nx, -ny];
        for (let t = 250; t < L - 250; t += 400) {
          const p = { x: a.x + ux * t, y: a.y + uy * t };
          wallSamples++;
          // 1.5m 外から当てる。幅 1.5m に満たない外壁のくぼみ（ポーチ・植栽の置き場）では、向かいの部屋の中から当てることになり、
          // 室内の面を「外壁の抜け」と数えていた。向かいの外壁までの真ん中から当てる。切り替え: globalThis.__NO_NARROW_COURT_RAY
          let back = 1500;
          if (!(globalThis as { __NO_NARROW_COURT_RAY?: boolean }).__NO_NARROW_COURT_RAY)
            for (let d = 300; d <= 1600; d += 50)
              if (inOutline({ x: p.x + nx * d, y: p.y + ny * d }, f.outline)) {
                back = d / 2;
                break;
              }
          const o = new THREE.Vector3((p.x + nx * back) * MMv, y, (p.y + ny * back) * MMv);
          const hit = cast(o, new THREE.Vector3(-nx, 0, -ny), 0.7 + back * MMv);
          const k = keyOf(hit);
          const ok = k.startsWith('ext.') || k.startsWith('mat.ext') || /glass|frame|door|shutter|sash|canopy|balcony|terrace/i.test(k);
          if (ok) {
            flush();
            continue;
          }
          const rm = roomAt(f, { x: p.x - nx * 400, y: p.y - ny * 400 });
          if (rm && OPEN.has(rm.type)) {
            flush();
            continue;
          }
          if (!run) run = { len: 0, at: [Math.round(p.x), Math.round(p.y)], hit: k || '(なし)', room: rm?.name ?? '' };
          run.len += 0.4;
        }
        flush();
      }
    }
    // 屋根: この階の範囲のうち上の階が載らない所
    const higher = model.floors.filter((x) => x.level > f.level);
    const pts = f.outline.flat();
    if (!pts.length) continue;
    const x0 = Math.min(...pts.map((p) => p.x));
    const x1 = Math.max(...pts.map((p) => p.x));
    const y0 = Math.min(...pts.map((p) => p.y));
    const y1 = Math.max(...pts.map((p) => p.y));
    const bad = new Map<string, { n: number; at: number[]; cells: number[][] }>();
    for (let x = x0 + 350; x < x1; x += 700)
      for (let yy = y0 + 350; yy < y1; yy += 700) {
        const p = { x, y: yy };
        if (!inOutline(p, f.outline) || higher.some((h) => inOutline(p, h.outline))) continue;
        roofSamples++;
        const hit = cast(new THREE.Vector3(x * MMv, 40, yy * MMv), new THREE.Vector3(0, -1, 0), 60);
        const k = keyOf(hit);
        if (k.startsWith('ext.') || /terrace|balcony|deck/i.test(k)) continue;
        const g = bad.get(k || '(なし)') ?? { n: 0, at: [x, yy], cells: [] };
        g.n++;
        g.cells.push([x, yy]);
        bad.set(k || '(なし)', g);
      }
    for (const [hit, g] of bad) roofs.push({ level: f.level, n: g.n, at: g.at, hit, cells: g.cells });
  }
  return { wallSamples, roofSamples, walls, roofs };
}

export interface PartitionAudit {
  /** 調べた点の数 */
  samples: number;
  /** 間取りに壁があるのに 3D に壁が無い所（壁ごと・連続した区間ごと。len は m、at は図面座標 mm） */
  missing: { level: number; wallId: string; exterior: boolean; len: number; at: number[] }[];
}

/**
 * 点検用: 間取りの壁（外壁も内壁も）が 3D に立っているかを光線で調べる。
 * auditEnvelope は外形の線の上しか見ないので、内壁（部屋の仕切り）が無くて隣の部屋が丸見え、
 * 外形の線から外れた外壁が無い、を拾えない。
 * 各壁の芯に沿って 0.4m ごと（両端 0.3m と窓・戸の所は除く）、壁の片側 0.3m から反対側へ水平に光線を当て、
 * 壁の厚み + 0.6m の間に何も当たらない所を「壁が無い」とする。高さは床 +1.2m（腰壁・手すり壁は天端の少し下）。
 */
export function auditPartitions(viewer: Viewer): PartitionAudit {
  const v = viewer as unknown as { state: { model: BuildingModel } | null; groups: Record<string, THREE.Group> };
  if (!v.state) return { samples: 0, missing: [] };
  // 切断表示中は、切った建物（groups.cut）を見る
  const groups = v.groups.cut?.visible && v.groups.cut.children.length ? [v.groups.cut] : [v.groups.building];
  return auditPartitionsOf(v.state.model, envelopeTargets(groups));
}

const inPoly = (p: { x: number; y: number }, l: { x: number; y: number }[]) => {
  let c = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i].y > p.y !== l[j].y > p.y && p.x < ((l[j].x - l[i].x) * (p.y - l[i].y)) / (l[j].y - l[i].y) + l[i].x) c = !c;
  return c;
};
const roomOf = (f: BuildingModel['floors'][number], p: { x: number; y: number }) => f.rooms.find((r) => r.polygon.length >= 3 && inPoly(p, r.polygon));
/** 壁ではなく手すり・手すり壁・開いた縁になるのが正しい側（吹抜・屋外の区画。中庭は壁が立つので除かない） */
const railEdge = (r: BuildingModel['floors'][number]['rooms'][number] | undefined) => !!r && (r.type === 'void' || (OUTDOOR_TYPES.includes(r.type) && !isCourtyardRoom(r)));

const indoorRoom = (r: BuildingModel['floors'][number]['rooms'][number] | undefined) => !!r && r.type !== 'void' && !OUTDOOR_TYPES.includes(r.type);

/** auditPartitions の中身（作った 3D の面の集まりがあれば調べられる） */
export function auditPartitionsOf(model: BuildingModel, targets: THREE.Object3D[] | TriGrid, opts: { maxLevel?: number } = {}): PartitionAudit {
  const grid = targets instanceof TriGrid ? targets : new TriGrid(targets);
  const MMv = 0.001;
  const missing: PartitionAudit['missing'] = [];
  let samples = 0;
  const o = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (const f of model.floors) {
    if (opts.maxLevel != null && f.level > opts.maxLevel) continue;
    for (const w of f.walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 700) continue;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const nx = -uy;
      const ny = ux;
      const ops = f.openings.filter((q) => q.wallId === w.id);
      const hMm = w.topMm != null ? Math.min(1200, Math.max(150, w.topMm - 250)) : 1200;
      const y = (f.elevation + hMm) * MMv;
      const half = w.thickness / 2 + 300;
      let run: { len: number; at: number[] } | null = null;
      const flush = () => {
        if (run && run.len >= 0.8) missing.push({ level: f.level, wallId: w.id, exterior: w.exterior, len: Math.round(run.len * 10) / 10, at: run.at });
        run = null;
      };
      for (let t = 300; t <= L - 300; t += 400) {
        const px = w.a.x + ux * t;
        const py = w.a.y + uy * t;
        // 窓・戸の所と、手すり・手すり壁になるのが正しい所（吹抜・バルコニー・ポーチ・車庫の縁）、
        // どちら側にも室内の部屋が無い壁（庭・中庭の塀。高さは塀の決まりで低い）は数えない
        const sideA = roomOf(f, { x: px + nx * (w.thickness / 2 + 200), y: py + ny * (w.thickness / 2 + 200) });
        const sideB = roomOf(f, { x: px - nx * (w.thickness / 2 + 200), y: py - ny * (w.thickness / 2 + 200) });
        if (ops.some((q) => t > q.t0 - 150 && t < q.t1 + 150) || railEdge(sideA) || railEdge(sideB) || (!indoorRoom(sideA) && !indoorRoom(sideB))) {
          flush();
          continue;
        }
        samples++;
        o.set((px + nx * half) * MMv, y, (py + ny * half) * MMv);
        d.set(-nx, 0, -ny);
        const hit = grid.cast(o, d, (half * 2) * MMv)[0];
        if (hit) {
          flush();
          continue;
        }
        if (!run) run = { len: 0, at: [Math.round(px), Math.round(py)] };
        run.len += 0.4;
      }
      flush();
    }
  }
  return { samples, missing };
}

export interface CornerAudit {
  /** 調べた角・継ぎ目の数と、飛ばした光線の数 */
  points: number;
  rays: number;
  /** 光線が素通りした角・継ぎ目（at は図面座標 mm、n は素通りした光線の数） */
  leaks: { level: number; at: number[]; n: number }[];
}

/**
 * 点検用: 出来上がった 3D の外壁の角・継ぎ目に、向こうが見えるすき間が無いかを光線で調べる。
 * 外形の頂点と、外形の上にある外壁の端（ほかの壁につながっている端）を的にして、まわり 16 方向・高さ 2 段から水平に光線を当てる。
 * 角・継ぎ目が閉じていれば、どの向きからも的の手前で壁の面（表）に当たる。小口の無い箱の中をのぞく・壁の間を抜ける光線は
 * 何にも当たらずに素通りする（面の裏は当たりに数えない）。平面の検査（core/cornerGaps.ts）を、実際に立てた 3D で裏取りする
 */
export function auditCorners(viewer: Viewer): CornerAudit {
  const v = viewer as unknown as { state: { model: BuildingModel } | null; groups: Record<string, THREE.Group> };
  const out: CornerAudit = { points: 0, rays: 0, leaks: [] };
  if (!v.state) return out;
  const targets: THREE.Object3D[] = [];
  for (const k of ['building', 'roof']) v.groups[k].traverse((o) => (o as THREE.Mesh).isMesh && o.visible && targets.push(o));
  const rc = new THREE.Raycaster();
  const MMv = 0.001;
  const R = 900;
  for (const f of modelForBuild(v.state.model).floors) {
    const low = lowWallIds(f);
    const boxes = f.walls
      .map((w) => {
        const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
        return { w, L, ux: (w.b.x - w.a.x) / (L || 1), uy: (w.b.y - w.a.y) / (L || 1), h: w.thickness / 2 };
      })
      .filter((b) => b.L > 1);
    const inBox = (b: (typeof boxes)[number], p: { x: number; y: number }, tol: number) => {
      const t = (p.x - b.w.a.x) * b.ux + (p.y - b.w.a.y) * b.uy;
      const o = -(p.x - b.w.a.x) * b.uy + (p.y - b.w.a.y) * b.ux;
      return t >= -tol && t <= b.L + tol && Math.abs(o) <= b.h + tol;
    };
    const full = boxes.filter((b) => b.w.exterior && !low.has(b.w.id) && b.L >= Math.max(220, b.w.thickness * 1.6));
    const onOutline = (p: { x: number; y: number }) =>
      f.outline.some((l) =>
        l.some((a, i) => {
          const b = l[(i + 1) % l.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) < 30;
        }),
      );
    const pts: { x: number; y: number }[] = [];
    const push = (p: { x: number; y: number }) => {
      // 的は、床から軒までの外壁の箱の中にある点だけ（車庫・ポーチの開いた面、バルコニーの手すり壁の角は調べない）
      if (!full.some((b) => inBox(b, p, 1))) return;
      // バルコニー・ポーチに接する角は、壁をそこで手すり壁に切り替えるので調べない
      const outdoor = [1, -1].some((sx) => [1, -1].some((sy) => f.rooms.some((r) => (r.type === 'balcony' || r.type === 'porch' || isExteriorWorks(r.type) || isSeparateGarage(r)) && pointInPolygon({ x: p.x + sx * 250, y: p.y + sy * 250 }, r.polygon))));
      if (outdoor) return;
      if (!pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 20)) pts.push(p);
    };
    for (const l of f.outline) for (const p of l) push(p);
    for (const b of full) {
      if (b.w.joinedA && onOutline(b.w.a)) push(b.w.a);
      if (b.w.joinedB && onOutline(b.w.b)) push(b.w.b);
    }
    for (const T of pts) {
      out.points++;
      let n = 0;
      for (let k = 0; k < 16; k++) {
        const a = ((k + 0.5) * Math.PI) / 8;
        const O = { x: T.x + Math.cos(a) * R, y: T.y + Math.sin(a) * R };
        // 壁の中から出る光線は面の裏しか通らないので調べない
        if (boxes.some((b) => inBox(b, O, 40))) continue;
        for (const hgt of [400, 1900]) {
          out.rays++;
          rc.set(new THREE.Vector3(O.x * MMv, (f.elevation + hgt) * MMv, O.y * MMv), new THREE.Vector3(-Math.cos(a), 0, -Math.sin(a)));
          rc.far = (R + 350) * MMv;
          if (!rc.intersectObjects(targets, false).some((h) => (h.object as THREE.Mesh).visible)) n++;
        }
      }
      if (n) out.leaks.push({ level: f.level, at: [Math.round(T.x), Math.round(T.y)], n });
    }
  }
  return out;
}
