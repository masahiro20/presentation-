/**
 * 屋根の自動生成
 *  - 最上階の外形を極大矩形で被覆し、矩形ごとに屋根をかける（L字では屋根同士が交差して谷ができる）
 *  - 下階のうち上階が載らない部分には下屋（片流れ）をかける
 *  - 切妻 / 寄棟 / 片流れ / 陸屋根（パラペット）
 */
import * as THREE from 'three';
import type { BuildingModel, RoofHigh, RoofKind, RoofPatch, Vec2 } from '../core/types';
import { bboxOf, insideLoops } from '../core/geometry';
import { maximalRectCoverMask, offsetPolygon, type Rect } from '../core/rects';
import { cellIndex, distToLoops, floorGrid, gridOfLoops, manualLoopsOf, maskComponents, patchFor, patchLoop, roofLoops, upperWedges, type RoofGrid } from '../core/roofGrid';
import { courtsAbove, openCourtyards } from '../core/courtyard';
import { isOpenSkyBalcony } from '../core/balcony';
import { groupLoops, shedFootprint, sleeveParts, strayVertices } from '../core/roofFootprint';
import { MeshBuilder, type ClipPlane, V } from './meshBuilder';
import { MM, alignUpperWalls, wallTopOf } from './building';
import { buildParapets, parapetEdges, slopeUnderParapet } from './parapet3d';
import { massEaveMm, raiseOf } from '../core/roofHeight';
import { boxesOf, boxesTouch } from '../core/roofBoxes';
import type { ExteriorStyle, RoofType } from '../styles/presets';

type V3 = THREE.Vector3;

/** 屋根の塊（上の階が載らない範囲のつながった所）。3D の「屋根」の道具で選ぶ単位 */
export interface RoofMass {
  level: number;
  isTop: boolean;
  /** 重ならない四角形（図面座標 mm） */
  rects: Rect[];
  bbox: Rect;
  /** 塊の中の点（いちばん大きい四角形の中心。手直しの目印に使う） */
  center: Vec2;
  /** この塊の手直し（あれば） */
  patch?: RoofPatch;
  /** 実際の掛け方（手直し、無ければ全体の設定） */
  kind: RoofKind;
  /** 片流れの高い側（実際） */
  high: RoofHigh;
  /** 下屋が上の階に接している辺 */
  attached: RoofHigh[];
  /** 手で足した屋根（RoofPatch.loop／rect） */
  manual?: boolean;
  /** 手で描いた「屋根なし」の範囲 */
  omit?: boolean;
  /** 1 枚の屋根を線で分けた箱（core/roofBoxes） */
  box?: boolean;
}

// 屋根の塊の分け方（格子・塊・手直しの当て方）は core/roofGrid（立面図から屋根の形を読む処理と共通）
export { patchLoop };

/** 下屋の塊が上の階に接している辺（接する格子の辺が 1 つでもあれば） */
function touchingSides(comp: { cells: Set<number> }, nx: number, nz: number, maskUpper: Uint8Array): RoofHigh[] {
  const hit = new Set<RoofHigh>();
  for (const c of comp.cells) {
    const i = c % nx;
    const j = (c - i) / nx;
    if (j > 0 && maskUpper[(j - 1) * nx + i]) hit.add('n');
    if (j + 1 < nz && maskUpper[(j + 1) * nx + i]) hit.add('s');
    if (i > 0 && maskUpper[j * nx + i - 1]) hit.add('w');
    if (i + 1 < nx && maskUpper[j * nx + i + 1]) hit.add('e');
  }
  return [...hit];
}

/** 四角形（格子座標 mm）の辺のうち、そのすぐ外が上の階の範囲（軒・けらばを出さず、上の階の壁に取り付く辺） */
function rectAttached(r: Rect, xs: number[], zs: number[], nx: number, nz: number, maskUpper: Uint8Array): Set<RoofHigh> {
  const out = new Set<RoofHigh>();
  const i0 = cellIndex(xs, r.minX + 1);
  const i1 = cellIndex(xs, r.maxX - 1);
  const j0 = cellIndex(zs, r.minY + 1);
  const j1 = cellIndex(zs, r.maxY - 1);
  if (i0 < 0 || i1 < 0 || j0 < 0 || j1 < 0) return out;
  const up = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && maskUpper[j * nx + i] === 1;
  for (let i = i0; i <= i1; i++) {
    if (up(i, j0 - 1)) out.add('n');
    if (up(i, j1 + 1)) out.add('s');
  }
  for (let j = j0; j <= j1; j++) {
    if (up(i0 - 1, j)) out.add('w');
    if (up(i1 + 1, j)) out.add('e');
  }
  return out;
}

interface RoofCtx {
  mb: MeshBuilder;
  T: number; // 屋根厚
  /** 屋根の際に見せる笠木の見付け (m)。あれば、小口の上のこの幅だけ鼻隠しの色、下は外壁の色（ExteriorStyle.roof.fasciaBand） */
  fasciaBand?: number;
  eaves: number;
  verge: number;
  /** 辺ごとの軒の出 (m)。屋根を片側だけ伸ばすとき。無い辺は eaves（軒側）／verge（けらば側） */
  eavesBy?: Partial<Record<RoofHigh, number>>;
  slope: number;
  wallT: number;
  gableKey: string;
  /** この妻壁（面の中点 x,z・外向き法線）の下の外壁がアクセント仕上げか。無ければ gableKey */
  gableKeyAt?: (x: number, z: number, nx: number, nz: number) => string;
  gutter: boolean;
  /** 外周上の辺か判定（mm 座標系の外形） */
  onBoundary: (x0: number, z0: number, x1: number, z1: number) => boolean;
  /**
   * 辺（m）のうち外周に乗っている区間（辺の始点からの割合 0..1）。
   * 極大矩形の辺は一部だけ外周に乗ることがあり、辺の全長に妻壁・パラペットを立てると屋根の上に壁が出ていた
   */
  boundaryParts: (x0: number, z0: number, x1: number, z1: number) => [number, number][];
  /**
   * 斜めの外壁（隅切り・振れた壁）で屋根面を切り落とす半平面（m）。nx·x + nz·z >= d の側を残す。
   * 屋根は外形を四角形で覆って架けるので、斜めの壁の外に屋根の角がはみ出す（その下に壁が無く、外から屋根裏が見える）
   */
  clips?: { nx: number; nz: number; d: number }[];
  /** 今の四角形の壁の上端（m）。斜めの壁の上の立ち上がりに使う */
  wallTopY?: number;
  /**
   * 外に面する辺の出の下限（m）。軒の出の小さい外観（8mm）で外壁の芯から測ると、屋根の縁が壁の面より内側で止まり、
   * 日なたの壁の天端が白い線になって見える（切妻・寄棟・四角ごとの片流れ）。globalThis.__NO_ROOF_MIN_OUT = true で元の動き
   */
  minOut?: number;
  /** 外壁の天端（m）。塊の軒の高さが天端と違うとき、壁の立ち上がりはここから始める（省略 = 軒の高さ） */
  riseFrom?: number;
  /** eavesBy を、塊のいちばん外の辺（この座標の範囲。mm）だけに当てる（立面図で見えるのはいちばん外の軒先。奥まった辺は全体の出のまま） */
  eavesEdge?: Rect;
  /** パラペットの立つ外壁: 屋根の縁を壁の中で止める（scene/parapet3d） */
  parapets?: ReturnType<typeof parapetEdges>;
  /** 四角ごとの壁の立ち上がりを作らない（外形の壁の線に沿って別に立てるとき） */
  noRise?: boolean;
}

export interface RoofInfo {
  /** 屋根の最高高さ (m) */
  maxY: number;
  /** 立面図用: 軒高 */
  eaveY: number;
}

/** 屋根を掛ける外形（建物と同じく、上の階の外壁の面を下の階にそろえた形）。__NO_ROOF_OUTLINE で元の外形 */
function roofOutlineModel(model: BuildingModel): BuildingModel {
  return (globalThis as { __NO_ROOF_OUTLINE?: boolean }).__NO_ROOF_OUTLINE ? model : alignUpperWalls(model);
}

export function buildRoofs(model: BuildingModel, style: ExteriorStyle, typeOverride?: RoofType, pitchOverride?: number, clip: ClipPlane | null = null): { mb: MeshBuilder; info: RoofInfo } {
  // 建物（scene/building）は、上の階の外壁の面を下の階の外壁の面にそろえてから立ち上げる（最大 180mm 動く）。
  // 屋根も同じ外形で掛ける。元の外形のままだと、動いた壁の上で屋根の端と壁の立ち上がりが壁の面からずれ、壁の天端が棚のように見えていた。
  // 中庭の真上には屋根を掛けない（外形から中庭の柱を切り取る。core/courtyard.ts）。中庭の覚えは階の形ごとに持つので、そろえたあとにかける
  model = openCourtyards(roofOutlineModel(model));
  seq = 0;
  const mb = new MeshBuilder();
  // 輪切り（模型）: 切断面より上の屋根は作らない（下屋など低い屋根は残る）
  mb.clip = clip;
  const type = typeOverride ?? style.roof.type;
  const info: RoofInfo = { maxY: 0, eaveY: 0 };
  const floors = model.floors;
  if (!floors.length) return { mb, info };
  const extT = Math.max(120, ...floors.flatMap((f) => f.walls.filter((w) => w.exterior).map((w) => w.thickness))) * MM;
  // 玄関まわりのアクセント帯（建物側と同じ判定）: 妻壁・壁の立ち上がりも下の外壁と同じ仕上げにする（三角だけ色が変わらないように）
  const entranceLines: { a: THREE.Vector2; b: THREE.Vector2 }[] = [];
  if (style.accent && style.accentRule === 'entrance')
    for (const f of floors)
      for (const o of f.openings)
        if (o.kind === 'entrance') {
          const w = f.walls.find((x) => x.id === o.wallId);
          if (w) entranceLines.push({ a: new THREE.Vector2(w.a.x, w.a.y), b: new THREE.Vector2(w.b.x, w.b.y) });
        }
  const gableKeyAt = (x: number, z: number, nx: number, nz: number): string => {
    if (!style.accent || style.accentRule !== 'entrance') return 'ext.wall';
    // 面の中点（mm）が玄関の壁の線上（120mm 以内）にあればアクセント
    const px = x / MM;
    const pz = z / MM;
    for (const l of entranceLines) {
      const d = new THREE.Vector2().subVectors(l.b, l.a);
      const L = d.length() || 1;
      const t = ((px - l.a.x) * d.x + (pz - l.a.y) * d.y) / (L * L);
      const dist = Math.abs((px - l.a.x) * d.y - (pz - l.a.y) * d.x) / L;
      // 壁の線に平行で近い（法線が線と直交）
      const par = Math.abs(nx * d.x + nz * d.y) / L;
      if (dist < 160 && par < 0.3 && t > -0.05 && t < 1.05) return 'ext.accent';
    }
    return 'ext.wall';
  };

  // 真北方向（平面座標）: 片流れの向きに使う
  const na = (model.northAngleDeg * Math.PI) / 180;
  const north = { x: Math.sin(na), y: -Math.cos(na) };

  /** 自動で掛けた片流れの面（図面の軒先の線に掛ける屋根が、隣の屋根の続きかを見る） */
  const planes: { level: number; H: number; high: RoofHigh; slope: number; S: number; hiC: number; cells: Rect[] }[] = [];
  /**
   * 図面の軒先の線から読んだ屋根が、同じ向き・同じ勾配の隣の屋根と 6cm 未満しか違わないときは、隣の面の続きにする。
   * 別々の高さで掛けると、ひと続きのはずの屋根の途中に 2cm ほどの段ができ、細い点線に見えていた
   */
  const continued = (level: number, H: number, high: RoofHigh, slope: number, own: { S: number; hiC: number }, cells: Rect[]) => {
    if ((globalThis as { __NO_ROOF_CONTINUE?: boolean }).__NO_ROOF_CONTINUE) return undefined;
    const sgn = high === 'n' || high === 'w' ? 1 : -1;
    return planes.find(
      (q) =>
        q.level === level &&
        q.high === high &&
        Math.abs(q.H - H) < 1e-3 &&
        Math.abs(q.slope - slope) < 1e-4 &&
        Math.abs((q.S + q.hiC * sgn - own.S - own.hiC * sgn) * slope) < 0.06 &&
        // 辺で接している（角だけの接しは続きにしない）
        cells.some((a) => q.cells.some((b) => Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > -30 && Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > -30 && Math.max(Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX), Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)) > 300)),
    );
  };

  /** 1 つの範囲（階の外形、または手で描いた範囲）の格子に、塊ごとに屋根を掛ける */
  const drawComps = (
    g: RoofGrid,
    f: BuildingModel['floors'][number],
    wallH: number,
    isTop: boolean,
    patchOf: (comp: { cells: Set<number> }) => RoofPatch | undefined,
    defaultKind: RoofKind,
    /** 図面に描かれた屋根の範囲（軒先の線そのもの）に掛けるとき: 壁の立ち上がりは階の外形に沿って立て、軒は足さない */
    drawn?: { risePolys: Vec2[][] },
    /** 線で分けた箱（core/roofBoxes）: 外壁の線・上の階だけのマスク（隣の箱も maskUpper に入っているので、壁の立ち上がりはこちらで見る） */
    box?: { risePolys: Vec2[][]; upper: Vec2[][]; maskUpper: Uint8Array; over: boolean },
  ) => {
    const { polys, xs, zs, nx, nz, mask, maskUpper } = g;
    if (!polys.length || nx <= 0 || nz <= 0) return;
    const comps = maskComponents(xs, zs, mask);
    if (!comps.length) return;
    /** 箱の縁のうち、上の階の外壁に接する所（そこには妻壁・パラペットを立てない） */
    const hiddenSide = (x: number, y: number) => !!box && insideLoops({ x, y }, box.upper);
    const upperAccent = style.accent && style.accentRule === 'upper' && f.level >= 2;
    const ctx: RoofCtx = {
      mb,
      T: 0.16,
      fasciaBand: style.roof.fasciaBand ? style.roof.fasciaBand * MM : undefined,
      eaves: style.roof.eaves * MM,
      verge: style.roof.verge * MM,
      slope: (pitchOverride ?? style.roof.pitch) / 10,
      wallT: extT,
      minOut: drawn || (globalThis as { __NO_ROOF_MIN_OUT?: boolean }).__NO_ROOF_MIN_OUT ? 0 : extT / 2 + 0.015,
      gableKey: upperAccent ? 'ext.accent' : 'ext.wall',
      gableKeyAt: upperAccent ? undefined : gableKeyAt,
      gutter: style.roof.gutter,
      onBoundary: (x0, z0, x1, z1) => {
        // 辺に沿って数点、両側を調べ、どこかで片側が外（この階の範囲外）なら外周
        // （中点だけだと、辺の一部が隣の四角形に接する L 字形の外周で妻壁が抜け、屋根の裏が見えていた）
        const dx = (x1 - x0) / MM;
        const dz = (z1 - z0) / MM;
        const L = Math.hypot(dx, dz) || 1;
        const nxp = -dz / L;
        const nzp = dx / L;
        for (const f of [0.5, 0.15, 0.85, 0.35, 0.65]) {
          const mx = (x0 + (x1 - x0) * f) / MM;
          const mz = (z0 + (z1 - z0) * f) / MM;
          const inA = insideLoops({ x: mx + nxp * 60, y: mz + nzp * 60 }, polys);
          const inB = insideLoops({ x: mx - nxp * 60, y: mz - nzp * 60 }, polys);
          if (inA !== inB && !hiddenSide(mx + nxp * 60 * (inA ? -1 : 1), mz + nzp * 60 * (inA ? -1 : 1))) return true;
        }
        return false;
      },
      boundaryParts: (x0, z0, x1, z1) => {
        const dx = x1 - x0;
        const dz = z1 - z0;
        const L = Math.hypot(dx, dz) || 1;
        const nxp = -dz / L;
        const nzp = dx / L;
        // 外形の頂点の座標（圧縮格子）で辺を分け、区間ごとに外周か調べる
        const alongX = Math.abs(dx) >= Math.abs(dz);
        const lines = (alongX ? xs : zs).map((v) => v * MM);
        const a0 = alongX ? x0 : z0;
        const a1 = alongX ? x1 : z1;
        const lo = Math.min(a0, a1);
        const hi = Math.max(a0, a1);
        const cuts = [0, ...lines.filter((v) => v > lo + 0.01 && v < hi - 0.01).map((v) => Math.abs(v - a0) / L), 1].sort((p, q) => p - q);
        const flags: boolean[] = [];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const f = (cuts[i] + cuts[i + 1]) / 2;
          const mx = x0 + dx * f;
          const mz = z0 + dz * f;
          const inA = insideLoops({ x: mx / MM + nxp * 60, y: mz / MM + nzp * 60 }, polys);
          const inB = insideLoops({ x: mx / MM - nxp * 60, y: mz / MM - nzp * 60 }, polys);
          flags.push(inA !== inB && !hiddenSide(mx / MM + nxp * 60 * (inA ? -1 : 1), mz / MM + nzp * 60 * (inA ? -1 : 1)));
        }
        // 壁厚ほどの短い端の区間（角の延長）は、隣が外周ならつなげる
        for (let i = 0; i < flags.length; i++) {
          const len = (cuts[i + 1] - cuts[i]) * L;
          if (!flags[i] && len <= extT * 1.1 && ((i > 0 && flags[i - 1]) || (i + 1 < flags.length && flags[i + 1]))) flags[i] = true;
        }
        const parts: [number, number][] = [];
        for (let i = 0; i < flags.length; i++) {
          if (!flags[i]) continue;
          const last = parts[parts.length - 1];
          if (last && Math.abs(last[1] - cuts[i]) < 1e-9) last[1] = cuts[i + 1];
          else parts.push([cuts[i], cuts[i + 1]]);
        }
        return parts;
      },
    };
    // 斜めの外形の辺: 四角形の中を通るものだけ、その辺から軒の出だけ外の線で屋根を切る
    const diag: { a: { x: number; y: number }; b: { x: number; y: number }; nx: number; ny: number }[] = [];
    for (const l of polys)
      for (let i = 0; i < l.length; i++) {
        const a = l[i];
        const b = l[(i + 1) % l.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const L = Math.hypot(dx, dy);
        if (L < 300 || Math.abs(dx) < 30 || Math.abs(dy) < 30) continue;
        let nx = -dy / L;
        let ny = dx / L;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        if (!insideLoops({ x: mx + nx * 80, y: my + ny * 80 }, polys)) [nx, ny] = [-nx, -ny];
        diag.push({ a, b, nx, ny });
      }
    const clipsFor = (r: Rect) => {
      const out: { nx: number; nz: number; d: number }[] = [];
      for (const e of diag) {
        if (Math.max(e.a.x, e.b.x) < r.minX - 50 || Math.min(e.a.x, e.b.x) > r.maxX + 50 || Math.max(e.a.y, e.b.y) < r.minY - 50 || Math.min(e.a.y, e.b.y) > r.maxY + 50) continue;
        // 切り落とす側（四角形の中で斜めの線より外）が全部建物の外のときだけ切る。
        // 外形がギザギザの図面では短い斜めの辺がいくつもあり、線を延ばした半平面で切ると建物の上の屋根まで欠ける
        let cut = 0;
        let bad = false;
        for (let a = 0; a <= 8 && !bad; a++)
          for (let b = 0; b <= 8; b++) {
            const p = { x: r.minX + ((r.maxX - r.minX) * a) / 8, y: r.minY + ((r.maxY - r.minY) * b) / 8 };
            if ((p.x - e.a.x) * e.nx + (p.y - e.a.y) * e.ny >= -60) continue;
            cut++;
            if (insideLoops(p, polys)) {
              bad = true;
              break;
            }
          }
        if (!cut || bad) continue;
        const off = (style.roof.eaves + extT / MM / 2) * MM;
        out.push({ nx: e.nx, nz: e.ny, d: (e.a.x * e.nx + e.a.y * e.ny) * MM - off });
      }
      return out;
    };
    // 塊（上の階が載らない範囲のつながった所）ごとに掛ける。塊ごとの手直し（model.roofPatches）があればそれを優先。
    // 最上階は全体の掛け方、下屋は緩い片流れ（全体が陸屋根なら下屋も陸屋根）
    // 屋根を掛けない所（手で描いた範囲・中庭・空に開いたバルコニー）: 斜めの壁の際の三角でもふさがない
    const k0 = floors.indexOf(f);
    const noRoof = [...manualLoopsOf(model.roofPatches, f.level), ...courtsAbove(f), ...f.rooms.filter((r) => isOpenSkyBalcony(floors, k0, r)).map((r) => r.polygon)];
    const wedgeUsed = new Set<number>();
    for (const comp of comps) {
      const patch = patchOf(comp);
      const kind: RoofKind = patch?.kind ?? defaultKind;
      const cmask = new Uint8Array(nx * nz);
      for (const c of comp.cells) cmask[c] = 1;
      const eavesMm = patch?.eaves ?? style.roof.eaves;
      const eavesBy = patch?.eavesBy ? Object.fromEntries(Object.entries(patch.eavesBy).filter(([, v]) => v != null).map(([k, v]) => [k, v! * MM])) : undefined;
      // 塊の軒の高さ（立面図から読んだ高さ。無ければ壁の天端）
      const H = f.elevation * MM + massEaveMm(patch, wallH / MM - f.elevation, (patch?.pitch ?? 0) / 10) * MM;
      const cctx: RoofCtx = {
        ...ctx,
        riseFrom: Math.abs(H - wallH) > 1e-6 ? wallH : undefined,
        eavesEdge: patch?.source === 'elevation' ? comp.bbox : undefined,
        parapets: isTop || drawn ? undefined : parapetEdges(f, floors.filter((x) => x.level > f.level).flatMap((h) => roofLoops(h))),
        eaves: eavesMm * MM,
        verge: (patch?.eaves != null ? Math.min(style.roof.verge, patch.eaves) : style.roof.verge) * MM,
        eavesBy: eavesBy && Object.keys(eavesBy).length ? eavesBy : undefined,
        slope: (patch?.pitch ?? pitchOverride ?? style.roof.pitch) / 10,
        gableKey: isTop ? ctx.gableKey : 'ext.wall',
        gableKeyAt: isTop ? ctx.gableKeyAt : undefined,
      };
      if (kind === 'flat') {
        // 陸屋根は四角形ごとではなく塊全体に 1 枚（四角形ごとに架けると重なった所で屋上が二重になり、屋根の上に壁が出ていた）
        const para = (patch?.parapet ?? 550) * MM;
        cctx.clips = [];
        cctx.wallTopY = H;
        // 画面で高くした陸屋根は、壁の天端から屋上までの壁も立てる
        flatRoofMask(cctx, xs, zs, cmask, box?.maskUpper ?? maskUpper, H, para, raiseOf(patch) ? Math.max(0, H - wallH) : 0);
        info.maxY = Math.max(info.maxY, H + para);
        info.eaveY = Math.max(info.eaveY, H + para);
        continue;
      }
      if (kind === 'shed') {
        // 片流れ: 塊ごとに 1 枚の屋根面を、重ならない四角形に分けて張る（極大矩形は重なり合うので二重に描かれてちらついていた）
        const G = { minX: comp.bbox.minX * MM, maxX: comp.bbox.maxX * MM, minZ: comp.bbox.minY * MM, maxZ: comp.bbox.maxY * MM };
        // 下屋は上階に接する辺を高い側に（接する辺が無ければ御社の定番の向き）。最上階は南流し（北が高い）か東流し（西が高い）
        const touch = isTop ? null : touchingSide(comp, nx, nz, maskUpper);
        const high = patch?.high ?? touch ?? preferredHigh(G, north);
        const alongZ = high === 'n' || high === 's';
        const span = alongZ ? G.maxZ - G.minZ : G.maxX - G.minX;
        // 下屋は 0.5〜1 寸の緩い片流れ。最上階は高い側の壁の立ち上がりが 2.4m を超えない勾配まで（手直しで勾配を決めたときはそのまま）
        const slope = patch?.pitch != null ? patch.pitch / 10 : isTop ? Math.min(cctx.slope, 2.4 / Math.max(0.5, span)) : Math.min(cctx.slope, 0.1, slopeUnderParapet(f, high, H + 0.04 + cctx.T, span));
        const sub: RoofCtx = { ...cctx, slope };
        const own = { S: span, hiC: high === 'n' ? G.minZ : high === 's' ? G.maxZ : high === 'w' ? G.minX : G.maxX };
        // 塊ごとに軒先の外形を 1 つ作り、上面・下面・鼻隠しをその外形から作る（入隅・斜めの角・小さな段でも鼻隠しが切れない）
        if (!(globalThis as { __NO_ROOF_OUTLINE?: boolean }).__NO_ROOF_OUTLINE) {
          sub.wallTopY = H;
          if (!drawn) planes.push({ ...own, level: f.level, H, high, slope, cells: comp.rects });
          const y = shedRoofComp(sub, g, cmask, H, high, G, {
            plane: drawn ? continued(f.level, H, high, slope, own, comp.rects) : undefined,
            risePolys: drawn?.risePolys ?? box?.risePolys ?? polys,
            riseUpper: box?.maskUpper,
            upper: box?.upper,
            cover: box?.over,
            // 箱に分けた屋根: 隣の箱の外壁を袖壁と取り違えないよう、階の外形より外へ伸びる分だけを、付け根がこの箱にあるときに渡す
            sleeves: box
              ? sleeveParts(box.risePolys, f.walls.filter((w) => w.exterior && !w.arc && !w.parapets?.length)).filter((q) => distToLoops(q.root, polys) < 300 || insideLoops(q.root, polys)).map((q) => ({ a: q.root, b: Math.hypot(q.a.x - q.root.x, q.a.y - q.root.y) > Math.hypot(q.b.x - q.root.x, q.b.y - q.root.y) ? q.a : q.b }))
              : f.walls.filter((w) => w.exterior && !w.arc && !w.parapets?.length).map((w) => ({ a: w.a, b: w.b })),
            exact: !!drawn,
            building: floors.flatMap((x) => x.outline),
            wedges: drawn
              ? []
              : upperWedges(g, cmask, floors.filter((x) => x.level > f.level).map((h) => roofLoops(h)), (p) => noRoof.some((l) => insideLoops(p, [l])), wedgeUsed),
          });
          // 軒先の外形が作れなかった塊（斜めの辺の切り落としが効かず、軒先が外形から大きく外れる）は、元の作り方（四角ごと）で架ける
          if (y != null) {
            info.maxY = Math.max(info.maxY, y);
            if (isTop) info.eaveY = Math.max(info.eaveY, H);
            continue;
          }
        }
        // 壁の立ち上がりは、斜めに建つ家では四角ごとではなく外形の壁の線に沿って立てる。四角の辺（図面の縦横）に沿って立てると、
        // 斜めの壁の面から箱の角が何か所も出入りして、軒下に短い縦の黒い筋と明るい四角が並ぶ。globalThis.__NO_TILT_RISE = true で元の動き
        const tilted = !(globalThis as { __NO_TILT_RISE?: boolean }).__NO_TILT_RISE && diag.length > 0;
        sub.noRise = tilted;
        for (const r of comp.rects) {
          // 斜めの辺の際に足した升目のうち、軒の出より外に離れて残る切れ端（宙に浮いた小さな板になる）は張らない
          if (!(globalThis as { __NO_ROOF_FAR_CELL?: boolean }).__NO_ROOF_FAR_CELL) {
            const at = [0, 0.25, 0.5, 0.75, 1];
            const d = Math.min(...at.flatMap((u) => at.map((v) => distToLoops({ x: r.minX + (r.maxX - r.minX) * u, y: r.minY + (r.maxY - r.minY) * v }, polys))));
            if (d > Math.max(sub.eaves, sub.verge) / MM + extT / MM / 2 + 50) continue;
          }
          const R = { minX: r.minX * MM, maxX: r.maxX * MM, minZ: r.minY * MM, maxZ: r.maxY * MM };
          sub.clips = clipsFor(r);
          sub.wallTopY = H;
          const y = shedRoofPlane(sub, R, H, high, G);
          info.maxY = Math.max(info.maxY, y);
        }
        if (tilted) {
          const hiC = high === 'n' ? G.minZ : high === 's' ? G.maxZ : high === 'w' ? G.minX : G.maxX;
          const sgn = high === 'n' || high === 'w' ? 1 : -1;
          // 屋根の下面（shedRoofPlane と同じ面）の少し上まで。屋根の厚みの中で止まる
          const under = (x: number, z: number) => H + 0.04 + (span - ((alongZ ? z : x) - hiC) * sgn) * slope + 0.02;
          outlineRises(sub, g, cmask, drawn?.risePolys ?? polys, riser(sub, sub.riseFrom ?? H, under));
        }
        roofUnderlay(mb, g, cmask, high, { ...own, base: H + 0.04 + sub.T, slope });
        if (isTop) info.eaveY = Math.max(info.eaveY, H);
        continue;
      }
      // 立面図から切妻と読んだ下屋が上の階を取り巻いているとき: 棟は塊全体で 1 本。棟の両側を、棟の側が高い片流れ 2 枚として架ける
      // （四角ごとに架けると、四角の数だけ棟ができて、下屋の上に山がいくつも並ぶ）。globalThis.__NO_LOWER_GABLE_ONE = true で元の動き
      if (kind === 'gable' && !isTop && patch?.source === 'elevation' && patch.ridge && comp.rects.length > 1 && !(globalThis as { __NO_LOWER_GABLE_ONE?: boolean }).__NO_LOWER_GABLE_ONE) {
        const alongX = patch.ridge === 'x';
        const mid = alongX ? (comp.bbox.minY + comp.bbox.maxY) / 2 : (comp.bbox.minX + comp.bbox.maxX) / 2;
        const sg = splitGrid(g, cmask, alongX ? 'z' : 'x', mid);
        const G = { minX: comp.bbox.minX * MM, maxX: comp.bbox.maxX * MM, minZ: comp.bbox.minY * MM, maxZ: comp.bbox.maxY * MM };
        const halves: { high: RoofHigh; G: Region }[] = alongX
          ? [{ high: 's', G: { ...G, maxZ: mid * MM } }, { high: 'n', G: { ...G, minZ: mid * MM } }]
          : [{ high: 'e', G: { ...G, maxX: mid * MM } }, { high: 'w', G: { ...G, minX: mid * MM } }];
        const ys = halves.map((h) => {
          const half = sg.cmask.map((v, c) => {
            if (!v) return 0;
            const at = alongX ? sg.g.zs[Math.floor(c / sg.g.nx)] : sg.g.xs[c % sg.g.nx];
            return at >= mid - 1 === (h.high === 'n' || h.high === 'w') ? 1 : 0;
          });
          if (!half.some((v) => v)) return H;
          // 棟の側には出を付けない（反対の面の上に縁が出る）
          return shedRoofComp({ ...cctx, wallTopY: H }, sg.g, half, H, h.high, h.G, {
            risePolys: polys,
            sleeves: f.walls.filter((w) => w.exterior && !w.arc && !w.parapets?.length).map((w) => ({ a: w.a, b: w.b })),
            exact: false,
            building: floors.flatMap((x) => x.outline),
            wedges: [],
          });
        });
        if (ys.every((y) => y != null)) {
          info.maxY = Math.max(info.maxY, ...(ys as number[]));
          continue;
        }
      }
      // 切妻・寄棟: 塊を覆う極大矩形ごとに架ける（L 字では屋根どうしが交差して谷ができる）。下屋では上の階に接する辺に軒・けらばを出さない
      for (const r of maximalRectCoverMask(xs, zs, cmask)) {
        const R = { minX: r.minX * MM, maxX: r.maxX * MM, minZ: r.minY * MM, maxZ: r.maxY * MM };
        cctx.clips = clipsFor(r);
        cctx.wallTopY = H;
        const attached = isTop && !box ? new Set<RoofHigh>() : rectAttached(r, xs, zs, nx, nz, maskUpper);
        const y = kind === 'gable' ? gableRoof(cctx, R, H, patch?.ridge, attached) : hipRoof(cctx, R, H, patch?.ridge);
        if (cctx.riseFrom != null) eaveBoxes(cctx, R, H, kind === 'hip' ? null : (patch?.ridge ?? (R.maxX - R.minX >= R.maxZ - R.minZ ? 'x' : 'z')));
        info.maxY = Math.max(info.maxY, y);
        info.eaveY = Math.max(info.eaveY, H);
      }
    }
  };

  // 階ごと: 外形（上の階が載らない所）に塊ごとに掛ける。手で描いた範囲（足した屋根・屋根なし）は自動の屋根から除く
  for (let k = floors.length - 1; k >= 0; k--) {
    const f = floors[k];
    const g = floorGrid(floors, k, manualLoopsOf(model.roofPatches, f.level));
    const isTop = k === floors.length - 1;
    const defaultKind: RoofKind = type === 'flat' ? 'flat' : isTop ? type : 'shed';
    drawComps(g, f, wallTopOf(model, f) * MM, isTop, (comp) => patchFor(model.roofPatches, f.level, comp, g.xs, g.zs, g.nx), defaultKind);
    if (!isTop) info.maxY = Math.max(info.maxY, buildParapets(mb, f, wallTopOf(model, f) * MM, extT));
  }
  // 手で描いた屋根（RoofPatch.loop／rect）: 外形とは別に、その範囲に掛ける（屋根の抜け・ポーチ・カーポート・物置など）。
  // 範囲の縁はすべて外周（妻壁・パラペットが立つ）。既定は下屋と同じ緩い片流れ（全体が陸屋根なら陸屋根）。「屋根なし」は掛けない
  for (const p of model.roofPatches ?? []) {
    const loop = patchLoop(p);
    if (!loop || p.omit) continue;
    if (p.box) {
      const k = floors.findIndex((x) => x.level === p.level);
      if (k < 0) continue;
      const isTop = k === floors.length - 1;
      const defaultKind: RoofKind = type === 'flat' ? 'flat' : isTop ? type : 'shed';
      const b = boxGrid(model, k, p, { kind: defaultKind, slope: (pitchOverride ?? style.roof.pitch) / 10, isTop });
      drawComps(b.g, floors[k], wallTopOf(model, floors[k]) * MM, isTop, () => p, defaultKind, undefined, b);
      continue;
    }
    const f = floors.find((x) => x.level === p.level) ?? floors[0];
    const H = p.topMm != null ? (f.elevation + p.topMm) * MM : wallTopOf(model, f) * MM;
    // 上の階の平面図に描かれた屋根の線から読んだ範囲（source = 'plan'）: 軒先の線そのものなので軒を足さず、
    // 上の階の中へは掛けず、壁の立ち上がりは階の外形に沿って立てる。柱は図面に無いので立てない
    if (p.source === 'plan' && !(globalThis as { __NO_ROOF_OUTLINE?: boolean }).__NO_ROOF_OUTLINE) {
      const k = floors.indexOf(f);
      const higher = floors.slice(k + 1).map((h) => roofLoops(h));
      drawComps(gridOfLoops([loop], higher), f, H, false, () => p, p.kind ?? (type === 'flat' ? 'flat' : 'shed'), { risePolys: roofLoops(f) });
      continue;
    }
    // 建物の外形の外に出た角には柱を立てる（ポーチ・カーポートの屋根が浮かないように。外形の中の角は壁の上）
    const polys = roofLoops(f);
    const cx = loop.reduce((s, q) => s + q.x, 0) / loop.length;
    const cy = loop.reduce((s, q) => s + q.y, 0) / loop.length;
    for (const c of loop) {
      const d = Math.hypot(cx - c.x, cy - c.y) || 1;
      const inward = { x: c.x + ((cx - c.x) / d) * 150, y: c.y + ((cy - c.y) / d) * 150 };
      if (polys.length && insideLoops(inward, polys)) continue;
      const px = inward.x * MM;
      const pz = inward.y * MM;
      mb.aabb('ext.frame', V(px - 0.05, f.elevation * MM - 0.1, pz - 0.05), V(px + 0.05, H + 0.02, pz + 0.05));
    }
    drawComps(gridOfLoops([loop], []), f, H, false, () => p, p.kind ?? (type === 'flat' ? 'flat' : 'shed'));
  }
  return { mb, info };
}

/**
 * 屋根の塊の一覧（3D の「屋根」の道具用）。buildRoofs と同じ分け方で、塊ごとの実際の掛け方・向きと手直しを返す
 */
export function roofMasses(model: BuildingModel, style: ExteriorStyle, typeOverride?: RoofType): RoofMass[] {
  model = openCourtyards(roofOutlineModel(model));
  const type = typeOverride ?? style.roof.type;
  const floors = model.floors;
  const na = (model.northAngleDeg * Math.PI) / 180;
  const north = { x: Math.sin(na), y: -Math.cos(na) };
  const out: RoofMass[] = [];
  const massesOf = (g: RoofGrid, level: number, isTop: boolean, patchOf: (comp: { cells: Set<number> }) => RoofPatch | undefined, defaultKind: RoofKind, manual?: RoofPatch) => {
    const { polys, xs, zs, nx, nz, mask, maskUpper } = g;
    if (!polys.length || nx <= 0 || nz <= 0) return;
    for (const comp of maskComponents(xs, zs, mask)) {
      const patch = patchOf(comp);
      const kind = patch?.kind ?? defaultKind;
      const G = { minX: comp.bbox.minX * MM, maxX: comp.bbox.maxX * MM, minZ: comp.bbox.minY * MM, maxZ: comp.bbox.maxY * MM };
      const touch = isTop || manual ? null : touchingSide(comp, nx, nz, maskUpper);
      const high = patch?.high ?? touch ?? preferredHigh(G, north);
      const big = comp.rects.slice().sort((a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY))[0];
      // 塊の目印の点: 手で描いた範囲はその at（L 字などで at が範囲の外に出ていれば、いちばん大きい四角形の中心）
      const atIn = manual && comp.rects.some((r) => manual.at.x >= r.minX && manual.at.x <= r.maxX && manual.at.y >= r.minY && manual.at.y <= r.maxY);
      const center = atIn ? { x: manual!.at.x, y: manual!.at.y } : { x: (big.minX + big.maxX) / 2, y: (big.minY + big.maxY) / 2 };
      out.push({ level, isTop, rects: comp.rects, bbox: comp.bbox, center, patch, kind, high, attached: (isTop && !patch?.box) || manual ? [] : touchingSides(comp, nx, nz, maskUpper), ...(patch?.box ? { box: true } : {}), ...(manual ? { manual: true, ...(manual.omit ? { omit: true } : {}) } : {}) });
    }
  };
  for (let k = floors.length - 1; k >= 0; k--) {
    const f = floors[k];
    const g = floorGrid(floors, k, manualLoopsOf(model.roofPatches, f.level));
    const isTop = k === floors.length - 1;
    massesOf(g, f.level, isTop, (comp) => patchFor(model.roofPatches, f.level, comp, g.xs, g.zs, g.nx), type === 'flat' ? 'flat' : isTop ? type : 'shed');
  }
  // 手で描いた屋根・屋根なしの範囲
  for (const p of model.roofPatches ?? []) {
    const loop = patchLoop(p);
    if (!loop) continue;
    if (p.box) {
      const k = floors.findIndex((x) => x.level === p.level);
      if (k < 0) continue;
      const isTop = k === floors.length - 1;
      const defaultKind: RoofKind = type === 'flat' ? 'flat' : isTop ? type : 'shed';
      massesOf(boxGrid(model, k, p, { kind: defaultKind, slope: style.roof.pitch / 10, isTop }).g, p.level, isTop, () => p, defaultKind);
      continue;
    }
    massesOf(gridOfLoops([loop], []), p.level, false, () => p, p.kind ?? (type === 'flat' ? 'flat' : 'shed'), p);
  }
  return out;
}

/** 隣の箱の上へ軒を出してよい、屋根どうしのすき間（m） */
const BOX_CLEAR = 0.2;
/**
 * 線で分けた箱（core/roofBoxes）の格子。隣の箱の屋根が、自分の軒の下を通るほど低くなければ、隣を「上の階」と同じに扱って
 * その辺には軒を出さない（隣の壁に突き刺さらない・同じ高さの屋根が重なってちらつかない）
 */
function boxGrid(model: BuildingModel, k: number, p: RoofPatch, d: { kind: RoofKind; slope: number; isTop: boolean }): { g: RoofGrid; risePolys: Vec2[][]; upper: Vec2[][]; maskUpper: Uint8Array; over: boolean } {
  const { floors } = model;
  const f = floors[k];
  const loop = patchLoop(p)!;
  const higher = floors.slice(k + 1).map((h) => roofLoops(h));
  const outline = roofLoops(f);
  const wallTop = wallTopOf(model, f) - f.elevation;
  const eave = (q: RoofPatch) => massEaveMm(q, wallTop, (q.pitch ?? 0) / 10) * MM;
  /** 箱の屋根のいちばん高い所（壁の芯で。床から m） */
  const peak = (q: RoofPatch) => {
    const kind = q.kind ?? d.kind;
    if (kind === 'flat') return eave(q) + (q.parapet ?? 550) * MM;
    const b = bboxOf(patchLoop(q)!);
    const [w, h] = [(b.maxX - b.minX) * MM, (b.maxY - b.minY) * MM];
    const alongZ = q.high === 'n' || q.high === 's';
    const run = kind === 'shed' ? (q.high ? (alongZ ? h : w) : Math.max(w, h)) : (q.ridge ? (q.ridge === 'x' ? h : w) : Math.min(w, h)) / 2;
    const slope = q.pitch != null ? q.pitch / 10 : kind !== 'shed' ? d.slope : d.isTop ? Math.min(d.slope, 2.4 / Math.max(0.5, run)) : Math.min(d.slope, 0.1);
    return eave(q) + 0.2 + run * slope;
  };
  const beside = boxesOf(model.roofPatches, p.level).filter((q) => q.id !== p.id && boxesTouch(p, q));
  const blocking = beside.filter((q) => eave(p) < peak(q) + BOX_CLEAR).map((q) => patchLoop(q)!);
  // 手で描いた屋根・屋根なし・中庭・空に開いたバルコニーは、箱からも除く
  const others = (model.roofPatches ?? []).filter((q) => q.level === p.level && !q.box).map(patchLoop).filter((l): l is Vec2[] => !!l);
  const open = f.rooms.filter((r) => isOpenSkyBalcony(floors, k, r)).map((r) => r.polygon);
  const exclude = [...others, ...courtsAbove(f)];
  const g = gridOfLoops([loop], [...higher, ...blocking.map((l) => [l])], exclude, open);
  const maskUpper = new Uint8Array(g.maskUpper.length);
  for (let j = 0; j < g.nz; j++)
    for (let i = 0; i < g.nx; i++) {
      const c = { x: (g.xs[i] + g.xs[i + 1]) / 2, y: (g.zs[j] + g.zs[j + 1]) / 2 };
      const n = j * g.nx + i;
      if (g.maskUpper[n] && higher.some((h) => insideLoops(c, h))) maskUpper[n] = 1;
      // 分けたあとに外壁を直して外形の外へ出た所には掛けない
      if (g.mask[n] && !insideLoops(c, outline)) g.mask[n] = 0;
    }
  return { g, risePolys: outline, upper: higher.flat(), maskUpper, over: beside.some((q) => eave(p) > eave(q) + 0.005) };
}

/** 選んでいる屋根: 階と目印の点。手で描いた屋根・図面から読んだ屋根は、その手直しの id も持つ */
export interface RoofPick {
  level: number;
  at: Vec2;
  id?: string;
}
/** 塊 → 選んでいる屋根の控え */
export const roofPickOf = (ms: RoofMass): RoofPick => ({ level: ms.level, at: { ...ms.center }, ...((ms.manual || ms.box) && ms.patch ? { id: ms.patch.id } : {}) });
/**
 * 選んでいる屋根の塊。描いた屋根は id で引く: 点だけで引くと、図面から読んだ屋根に重ねて足した屋根が下の屋根に化けたり、
 * 角を動かして目印の点が格子の升目から外れると「選んでいない」扱いになって Delete が効かない。
 * globalThis.__NO_ROOF_PICK_ID = true で元の動き（点だけで引く）
 */
export function pickedRoofMass(masses: RoofMass[], sel: RoofPick | null): RoofMass | null {
  if (!sel) return null;
  const on = masses.filter((x) => x.level === sel.level);
  if (sel.id && !(globalThis as { __NO_ROOF_PICK_ID?: boolean }).__NO_ROOF_PICK_ID) {
    const own = on.filter((x) => (x.manual || x.box) && x.patch?.id === sel.id);
    if (own.length) return roofMassAt(own, sel.at, 0) ?? own[0];
  }
  return roofMassAt(on, sel.at, 0);
}

/** 点（図面座標 mm）の下にある屋根の塊。軒の出のぶん外側（marginMm）まで当たりにする。上の階の屋根を優先 */
export function roofMassAt(masses: RoofMass[], p: Vec2, marginMm = 700): RoofMass | null {
  const inRect = (r: Rect, m: number) => p.x >= r.minX - m && p.x <= r.maxX + m && p.y >= r.minY - m && p.y <= r.maxY + m;
  // 上の階を優先。同じ階では足した屋根（自動の塊の上に重ねて足したもの）を優先
  // 足した屋根どうしが重なるときは、あとから足したほう（方眼でも上に描いてある）
  const late = !(globalThis as { __NO_ROOF_PICK_ID?: boolean }).__NO_ROOF_PICK_ID;
  const sorted = masses.slice().sort((a, b) => b.level - a.level || (b.manual ? 1 : 0) - (a.manual ? 1 : 0) || (late && a.manual && b.manual ? masses.indexOf(b) - masses.indexOf(a) : 0));
  for (const m of [0, marginMm]) for (const ms of sorted) if (ms.rects.some((r) => inRect(r, m))) return ms;
  return null;
}


/** 下屋の範囲が上階に接する辺（接する格子の辺の長さがいちばん長い向き）。接していなければ null */
function touchingSide(comp: { cells: Set<number> }, nx: number, nz: number, maskUpper: Uint8Array): 'n' | 's' | 'e' | 'w' | null {
  const len: Record<'n' | 's' | 'e' | 'w', number> = { n: 0, s: 0, e: 0, w: 0 };
  for (const c of comp.cells) {
    const i = c % nx;
    const j = (c - i) / nx;
    if (j > 0 && maskUpper[(j - 1) * nx + i]) len.n++;
    if (j + 1 < nz && maskUpper[(j + 1) * nx + i]) len.s++;
    if (i > 0 && maskUpper[j * nx + i - 1]) len.w++;
    if (i + 1 < nx && maskUpper[j * nx + i + 1]) len.e++;
  }
  const best = (Object.keys(len) as ('n' | 's' | 'e' | 'w')[]).sort((a, b) => len[b] - len[a])[0];
  return len[best] > 0 ? best : null;
}

/**
 * 片流れの高い側（御社の定番: 南流し = 北が高い。南北に長い建物は東流し = 西が高い）。
 * north は平面座標の真北の向き。辺の外向き（n: (0,-1) s: (0,1) e: (1,0) w: (-1,0)）と真北・真西の内積で決める
 */
function preferredHigh(G: { minX: number; maxX: number; minZ: number; maxZ: number }, north: { x: number; y: number }): 'n' | 's' | 'e' | 'w' {
  const west = { x: north.y, y: -north.x };
  const sides: { s: 'n' | 's' | 'e' | 'w'; n: { x: number; y: number } }[] = [
    { s: 'n', n: { x: 0, y: -1 } },
    { s: 's', n: { x: 0, y: 1 } },
    { s: 'e', n: { x: 1, y: 0 } },
    { s: 'w', n: { x: -1, y: 0 } },
  ];
  const pick = (dir: { x: number; y: number }) => sides.slice().sort((a, b) => b.n.x * dir.x + b.n.y * dir.y - (a.n.x * dir.x + a.n.y * dir.y))[0].s;
  const toNorth = pick(north);
  // 真北方向の長さと、それと直交する方向の長さ。南北に 15% 以上長ければ東流し
  const w = G.maxX - G.minX;
  const d = G.maxZ - G.minZ;
  const nsSpan = Math.abs(north.x) * w + Math.abs(north.y) * d;
  const ewSpan = Math.abs(west.x) * w + Math.abs(west.y) * d;
  return nsSpan > ewSpan * 1.15 ? pick(west) : toNorth;
}

/** 屋根面（上面・下面・外周の鼻隠し） */
/** 屋根面（凸多角形）を半平面で切る。辺ごとに元の辺の番号（切り口は -1）を返す */
function clipRoof(top: V3[], clips: { nx: number; nz: number; d: number }[]): { pts: V3[]; src: number[] } {
  let pts = top.map((p) => p.clone());
  let src = top.map((_, i) => i);
  // 屋根面の高さは元の平面から求め直す
  const n = new THREE.Vector3().subVectors(top[1], top[0]).cross(new THREE.Vector3().subVectors(top[2], top[0]));
  const yAt = (x: number, z: number) => (Math.abs(n.y) < 1e-9 ? top[0].y : top[0].y - (n.x * (x - top[0].x) + n.z * (z - top[0].z)) / n.y);
  for (const c of clips) {
    const f = (p: V3) => c.nx * p.x + c.nz * p.z - c.d;
    if (pts.every((p) => f(p) >= -1e-6)) continue;
    const outP: V3[] = [];
    const outS: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const fa = f(a);
      const fb = f(b);
      if (fa >= 0) {
        outP.push(a);
        outS.push(fb >= 0 ? src[i] : src[i]);
      }
      if ((fa >= 0) !== (fb >= 0)) {
        const t = fa / (fa - fb);
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        outP.push(new THREE.Vector3(x, yAt(x, z), z));
        // 入る点から先は元の辺、出る点から先は切り口
        outS.push(fa >= 0 ? -1 : src[i]);
      }
    }
    pts = outP;
    src = outS;
    if (pts.length < 3) break;
  }
  return { pts, src };
}

function roofPlane(ctx: RoofCtx, topIn: V3[], eaveEdgesIn: number[], downhill: V3) {
  const { mb, T } = ctx;
  let top = topIn;
  let eaveEdges = eaveEdgesIn;
  if (ctx.clips?.length) {
    const c = clipRoof(topIn, ctx.clips);
    if (c.pts.length < 3) return;
    if (c.pts.length !== topIn.length || c.src.some((s, i) => s !== i)) {
      top = c.pts;
      eaveEdges = c.src.map((s, i) => (s === -1 || eaveEdgesIn.includes(s) ? i : -1)).filter((i) => i >= 0);
    }
  }
  // 斜めの壁で切った辺の下: 壁の上端から屋根の下面まで壁を立ち上げる（隙間から屋根裏・天井が見えないように）
  if (top !== topIn && ctx.wallTopY != null && ctx.clips && !ctx.noRise) {
    const pn = new THREE.Vector3().subVectors(top[1], top[0]).cross(new THREE.Vector3().subVectors(top[2], top[0]));
    const yAt = (x: number, z: number) => (Math.abs(pn.y) < 1e-9 ? top[0].y : top[0].y - (pn.x * (x - top[0].x) + pn.z * (z - top[0].z)) / pn.y);
    const off = ctx.eaves + ctx.wallT / 2;
    for (let i = 0; i < top.length; i++) {
      const a = top[i];
      const b = top[(i + 1) % top.length];
      const c = ctx.clips.find((q) => Math.abs(q.nx * a.x + q.nz * a.z - q.d) < 1e-3 && Math.abs(q.nx * b.x + q.nz * b.z - q.d) < 1e-3);
      if (!c || a.distanceTo(b) < 0.05) continue;
      // 壁芯の線（切り口から軒の出＋壁厚の半分だけ内側）
      const ax = a.x + c.nx * off;
      const az = a.z + c.nz * off;
      const bx = b.x + c.nx * off;
      const bz = b.z + c.nz * off;
      const H = ctx.riseFrom ?? ctx.wallTopY;
      const ya = yAt(ax, az) - ctx.T + 0.01;
      const yb = yAt(bx, bz) - ctx.T + 0.01;
      if (Math.max(ya, yb) - H < 0.02) continue;
      prism(mb, ctx.gableKey, [V(ax, H - 0.01, az), V(bx, H - 0.01, bz), V(bx, Math.max(H, yb), bz), V(ax, Math.max(H, ya), az)], V(-c.nx, 0, -c.nz), ctx.wallT - inset(), true);
    }
  }
  const n = new THREE.Vector3().subVectors(top[1], top[0]).cross(new THREE.Vector3().subVectors(top[2], top[0])).normalize();
  const normal = n.y < 0 ? n.negate() : n;
  const pts = n.y < 0 ? top.slice().reverse() : top;
  const uAxis = new THREE.Vector3().crossVectors(downhill, new THREE.Vector3(0, 1, 0)).normalize();
  const vAxis = downhill.clone().normalize();
  mb.polygon('ext.roof', pts, normal, uAxis, vAxis);
  const bottom = top.map((p) => p.clone().setY(p.y - T));
  // 下面の縁は小口より 3mm 内へ引く（shedRoofComp と同じ。同じ位置だと、垂らした小口の途中に下面の色が点線で出る）
  const soffit = bottom.map((p) => p.clone());
  if (ctx.fasciaBand && !(globalThis as { __NO_SOFFIT_INSET?: boolean }).__NO_SOFFIT_INSET) {
    const c = top.reduce((q, p) => q.add(p), new THREE.Vector3()).multiplyScalar(1 / top.length);
    for (const i of eaveEdges) {
      const j = (i + 1) % top.length;
      const e = new THREE.Vector3(-(top[j].z - top[i].z), 0, top[j].x - top[i].x).normalize().multiplyScalar(0.003);
      if (e.x * (c.x - top[i].x) + e.z * (c.z - top[i].z) < 0) e.negate();
      soffit[i].add(e);
      soffit[j].add(e);
    }
  }
  mb.polygon('ext.soffit', soffit.reverse(), normal.clone().negate(), uAxis, vAxis);
  // 外周の小口
  for (const i of eaveEdges) {
    const a = top[i];
    const b = top[(i + 1) % top.length];
    const a2 = bottom[i];
    const b2 = bottom[(i + 1) % top.length];
    // 外向きに表
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const cen = top.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / top.length);
    const out = mid.clone().sub(cen).setY(0);
    const qn = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(a2, a));
    // 軒を出さない屋根では、壁との 15mm のすき間を下から見上げても暗い点線にならないよう、壁に 5cm ほどかぶせる
    const flush = !!ctx.minOut && Math.max(ctx.eaves, ctx.verge) <= ctx.minOut;
    fasciaQuad(ctx, a, b, a2, b2, qn.dot(out) >= 0, out, flush ? 0.09 : 0.04);
  }
}

/** 屋根の小口の下の部分（笠木の下）の鍵: 外壁の色（materials.ts）。鍵が無い材料表では 'ext.fascia' に落ちる */
export const FASCIA_LOW_KEY = 'ext.fascia:low';

/**
 * 屋根の小口（a-b が上の辺、a2-b2 が下の辺）。笠木の見付けが決まっていれば、上の細い帯だけ鼻隠しの色にし、下は外壁の色にする
 * （御社の建った家: 屋根の際は見付け 30〜60 の細い笠木。厚み 160 の小口を全部黒くすると、太い黒い帯に見えていた）
 */
function fasciaQuad(ctx: RoofCtx, a: V3, b: V3, a2: V3, b2: V3, front: boolean, out: V3, dropM = 0.04) {
  const q = (key: string, p0: V3, p1: V3, p2: V3, p3: V3) => (front ? ctx.mb.quad(key, p0, p1, p2, p3) : ctx.mb.quad(key, p1, p0, p3, p2));
  const band = ctx.fasciaBand ?? 0;
  const k = band > 0 ? band / Math.max(band, a.distanceTo(a2)) : 1;
  if (k >= 0.999) {
    q('ext.fascia', a, b, b2, a2);
    return;
  }
  const am = a.clone().lerp(a2, k);
  const bm = b.clone().lerp(b2, k);
  q('ext.fascia', a, b, bm, am);
  // 笠木の下は外壁の色（屋根の際の出はプリセットで 8mm ほどにしてあり、外壁とほぼ同じ面に見える）
  // 下の辺は屋根の下面より 40 下まで垂らす（外壁の天端との継ぎ目を覆う。継ぎ目には影の粗さの暗い点々が出る）
  const drop = new THREE.Vector3(0, -dropM, 0);
  q(FASCIA_LOW_KEY, am, bm, b2.clone().add(drop), a2.clone().add(drop));
  void out;
}

/** 鉛直面内の多角形を厚み t で押し出す（妻壁など） */
function prism(mb: MeshBuilder, key: string, pts: V3[], normal: V3, t: number, skipBottom = false) {
  const off = normal.clone().multiplyScalar(t / 2);
  const front = pts.map((p) => p.clone().add(off));
  const back = pts.map((p) => p.clone().sub(off));
  // 外壁と同じ向きのテクスチャ座標（外壁の面と柄・色がそろうように）
  mb.polygon(key, front, normal);
  mb.polygon(key, back.slice().reverse(), normal.clone().negate());
  const cen = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
  for (let i = 0; i < pts.length; i++) {
    const a = front[i];
    const b = front[(i + 1) % pts.length];
    const c = back[(i + 1) % pts.length];
    const d = back[i];
    const out = new THREE.Vector3().addVectors(pts[i], pts[(i + 1) % pts.length]).multiplyScalar(0.5).sub(cen);
    // 外壁の天端に乗る下の面は作らない（継ぎ目に点線のように透けるため）
    if (skipBottom && Math.abs(pts[i].y - pts[(i + 1) % pts.length].y) < 1e-4 && out.y < 0) continue;
    const qn = new THREE.Vector3().subVectors(d, a).cross(new THREE.Vector3().subVectors(c, a));
    if (qn.dot(out) >= 0) mb.quad(key, a, d, c, b);
    else mb.quad(key, a, b, c, d);
  }
}

type Region = { minX: number; maxX: number; minZ: number; maxZ: number };
/**
 * 妻壁（片流れ・切妻の三角形・台形）。外側の面を下の外壁の面にぴったりそろえ、薄くする分は内側に逃がす
 * （外壁の面から引っ込むと、継ぎ目の線と、そこだけ色の違う三角形が見えるため）
 */
function gablePrism(ctx: RoofCtx, R: Region, ptsIn: V3[], normal: V3) {
  const pts = ctx.riseFrom == null ? ptsIn : aboveWallTop(ptsIn, ctx.riseFrom - 0.01);
  if (pts.length < 3) return;
  const t = ctx.wallT - inset();
  const cen = pts.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
  const out = Math.sign(cen.x * normal.x + cen.z * normal.z - (((R.minX + R.maxX) / 2) * normal.x + ((R.minZ + R.maxZ) / 2) * normal.z)) || 1;
  const sh = normal.clone().multiplyScalar((out * (ctx.wallT - t)) / 2);
  const key = ctx.gableKeyAt ? ctx.gableKeyAt(cen.x, cen.z, normal.x * out, normal.z * out) : ctx.gableKey;
  // 辺の一部だけが外周のときは、その区間だけに壁を立てる（全長に立てると屋根の上に壁が出る）
  const d = V(-normal.z, 0, normal.x).normalize();
  const sOf = (p: V3) => p.x * d.x + p.z * d.z;
  const ss = pts.map(sOf);
  const sMin = Math.min(...ss);
  const sMax = Math.max(...ss);
  const base = pts[0];
  const A = base.clone().addScaledVector(d, sMin - sOf(base));
  const B = base.clone().addScaledVector(d, sMax - sOf(base));
  const parts = ctx.boundaryParts(A.x, A.z, B.x, B.z);
  const whole = parts.length === 1 && parts[0][0] < 1e-6 && parts[0][1] > 1 - 1e-6;
  if (whole || !parts.length) {
    if (whole) prism(ctx.mb, key, pts.map((p) => p.clone().add(sh)), normal, t, true);
    return;
  }
  for (const [f0, f1] of parts) {
    const sub = clipVertical(pts, d, sMin + (sMax - sMin) * f0, sMin + (sMax - sMin) * f1);
    if (sub.length >= 3) prism(ctx.mb, key, sub.map((p) => p.clone().add(sh)), normal, t, true);
  }
}

/** 妻壁の下の辺を、外壁の天端 y0 に合わせる（下にはみ出す分は切り、足りない分は下へ延ばす） */
function aboveWallTop(pts: V3[], y0: number): V3[] {
  const bottom = Math.min(...pts.map((p) => p.y));
  if (bottom >= y0) {
    // 軒が天端より高い: 下の 2 点をまっすぐ下ろす
    const lo = pts.filter((p) => p.y - bottom < 1e-6);
    if (lo.length < 2) return pts;
    const out: V3[] = [];
    pts.forEach((p, i) => {
      const isLo = p.y - bottom < 1e-6;
      const prevLo = pts[(i + pts.length - 1) % pts.length].y - bottom < 1e-6;
      if (!isLo) return void out.push(p.clone());
      if (prevLo) out.push(p.clone().setY(y0), p.clone());
      else out.push(p.clone(), p.clone().setY(y0));
    });
    return out;
  }
  const out: V3[] = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (a.y >= y0) out.push(a.clone());
    if (a.y >= y0 !== b.y >= y0) out.push(a.clone().lerp(b, (y0 - a.y) / (b.y - a.y)));
  });
  return out;
}

/** 鉛直面の多角形を、面内の水平方向 d に沿う区間 [s0, s1] で切る（Sutherland–Hodgman） */
function clipVertical(pts: V3[], d: V3, s0: number, s1: number): V3[] {
  const sOf = (p: V3) => p.x * d.x + p.z * d.z;
  const clip = (input: V3[], keep: (s: number) => boolean, at: number) => {
    const out: V3[] = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i];
      const b = input[(i + 1) % input.length];
      const ka = keep(sOf(a));
      const kb = keep(sOf(b));
      if (ka) out.push(a.clone());
      if (ka !== kb) {
        const t = (at - sOf(a)) / (sOf(b) - sOf(a) || 1e-9);
        out.push(a.clone().lerp(b, t));
      }
    }
    return out;
  };
  const a = clip(pts, (s) => s >= s0 - 1e-6, s0);
  return a.length ? clip(a, (s) => s <= s1 + 1e-6, s1) : [];
}
/**
 * 壁の立ち上がり（箱）。同じく外側の面を外壁の面にそろえ、外壁と同じ向きのテクスチャ座標で張る。
 * 下の面は作らない（外壁の天端と重なる見えない面が、継ぎ目に点線のように透けて見えるため）
 */
function gableBox(ctx: RoofCtx, R: Region, cIn: V3, dir: V3, len: number, hIn: number) {
  // 軒の高さが外壁の天端と違う塊: 箱は天端から
  const c = ctx.riseFrom == null ? cIn : cIn.clone().setY(ctx.riseFrom - 0.01);
  const h = hIn + cIn.y - c.y;
  if (h < 0.012) return;
  const u0 = dir.clone().setY(0).normalize();
  const A0 = c.clone().addScaledVector(u0, -len / 2);
  const B0 = c.clone().addScaledVector(u0, len / 2);
  const parts = ctx.boundaryParts(A0.x, A0.z, B0.x, B0.z);
  if (!parts.length) return;
  const whole = parts.length === 1 && parts[0][0] < 1e-6 && parts[0][1] > 1 - 1e-6;
  if (!whole) {
    // 外周の区間ごとに箱を分ける
    for (const [f0, f1] of parts) {
      const cc = A0.clone().lerp(B0, (f0 + f1) / 2);
      gableBoxWhole(ctx, R, cc, dir, (f1 - f0) * len, h);
    }
    return;
  }
  gableBoxWhole(ctx, R, c, dir, len, h);
}

function gableBoxWhole(ctx: RoofCtx, R: Region, c: V3, dir: V3, len: number, h: number) {
  const t = ctx.wallT - boxT();
  const u = dir.clone().setY(0).normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const n = new THREE.Vector3().crossVectors(u, up).normalize();
  const out = Math.sign((c.x - (R.minX + R.maxX) / 2) * n.x + (c.z - (R.minZ + R.maxZ) / 2) * n.z) || 1;
  const b = c.clone().addScaledVector(n, (out * (ctx.wallT - t)) / 2);
  const P = (s: number, y: number, d: number) => b.clone().addScaledVector(u, s).addScaledVector(up, y).addScaledVector(n, d);
  const hl = len / 2;
  const hd = t / 2;
  const k = ctx.gableKeyAt ? ctx.gableKeyAt(c.x, c.z, n.x * out, n.z * out) : ctx.gableKey;
  const mb = ctx.mb;
  mb.quad(k, P(-hl, 0, hd), P(hl, 0, hd), P(hl, h, hd), P(-hl, h, hd)); // +n
  mb.quad(k, P(hl, 0, -hd), P(-hl, 0, -hd), P(-hl, h, -hd), P(hl, h, -hd)); // -n
  mb.quad(k, P(-hl, h, -hd), P(-hl, h, hd), P(hl, h, hd), P(hl, h, -hd)); // 上
  mb.quad(k, P(-hl, 0, -hd), P(-hl, 0, hd), P(-hl, h, hd), P(-hl, h, -hd)); // 始端
  mb.quad(k, P(hl, 0, hd), P(hl, 0, -hd), P(hl, h, -hd), P(hl, h, hd)); // 終端
}

function gutter(ctx: RoofCtx, a: V3, b: V3, outward: V3) {
  if (!ctx.gutter) return;
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  dir.normalize();
  const c = a.clone().add(b).multiplyScalar(0.5).addScaledVector(outward, 0.06);
  const gy = a.y - ctx.T - 0.02;
  ctx.mb.box('ext.gutter', c.setY(gy), dir, len, 0.09, 0.11);
  // 竪樋（φ60）: 軒樋の端から呼び樋で壁ぎわへ落とし、GL+0.25 まで。2m 未満の短い軒樋には付けない（写真の立面で必ず見える部材）
  if (len < 2) return;
  const ends = len >= 9 ? [a.clone().addScaledVector(dir, 0.35), b.clone().addScaledVector(dir, -0.35)] : [b.clone().addScaledVector(dir, -0.35)];
  for (const p of ends) {
    const wall = p.clone().addScaledVector(outward, -(ctx.eaves - 0.06));
    const elbowY = gy - 0.12;
    // 呼び樋（軒樋の底から壁ぎわへ）
    const mid = p.clone().addScaledVector(outward, 0.06).add(wall).multiplyScalar(0.5).setY(elbowY);
    ctx.mb.box('ext.gutter', mid, outward, Math.max(0.08, ctx.eaves), 0.06, 0.06);
    // 竪樋
    ctx.mb.cylinder('ext.gutter', wall.clone().setY(0.25), 0.03, elbowY - 0.25, 12, false);
    // 支持金物（2.0m ごとの帯）
    for (let y = 1.0; y < elbowY - 0.3; y += 2.0) ctx.mb.cylinder('ext.frame', wall.clone().setY(y), 0.037, 0.03, 12, false);
  }
}

/**
 * 切妻。ridge = 棟の向き（x: 横に棟 = 南北に流れる、z: 縦に棟）。省略時は長い辺に沿う。
 * attached = 上の階の壁に取り付く辺（下屋）。その辺には軒・けらばを出さず、壁の面で止める
 */
function gableRoof(ctx: RoofCtx, R: { minX: number; maxX: number; minZ: number; maxZ: number }, H: number, ridge?: 'x' | 'z', attached?: Set<RoofHigh>): number {
  const { slope, eaves: e, verge: g, T } = ctx;
  const alongX = ridge ? ridge === 'x' : R.maxX - R.minX >= R.maxZ - R.minZ;
  const base = H + 0.04 + T;
  // 辺ごとの出（屋根を片側だけ伸ばす）。上の階に取り付く辺は壁の面で止める
  const o = (s: RoofHigh, v: number) => (attached?.has(s) ? -ctx.wallT / 2 : Math.max(ctx.eavesBy?.[s] ?? v, ctx.minOut ?? 0));
  if (alongX) {
    const eN = o('n', e);
    const eS = o('s', e);
    const zc = (R.minZ + R.maxZ) / 2;
    const hs = (R.maxZ - R.minZ) / 2;
    const yR = base + hs * slope;
    const yN = base - eN * slope;
    const yS = base - eS * slope;
    const x0 = R.minX - o('w', g);
    const x1 = R.maxX + o('e', g);
    // 北側（-Z）
    roofPlane(ctx, [V(x0, yN, R.minZ - eN), V(x1, yN, R.minZ - eN), V(x1, yR, zc), V(x0, yR, zc)], [0, 1, 3], V(0, -slope, -1));
    roofPlane(ctx, [V(x1, yS, R.maxZ + eS), V(x0, yS, R.maxZ + eS), V(x0, yR, zc), V(x1, yR, zc)], [0, 1, 3], V(0, -slope, 1));
    ctx.mb.box('ext.fascia', V((x0 + x1) / 2, yR - 0.02, zc), V(1, 0, 0), x1 - x0, 0.07, 0.2);
    if (!attached?.has('n')) gutter(ctx, V(x0, yN, R.minZ - eN), V(x1, yN, R.minZ - eN), V(0, 0, -1));
    if (!attached?.has('s')) gutter(ctx, V(x0, yS, R.maxZ + eS), V(x1, yS, R.maxZ + eS), V(0, 0, 1));
    // 妻壁
    for (const x of [R.minX, R.maxX]) {
      if (!ctx.onBoundary(x, R.minZ, x, R.maxZ)) continue;
      gablePrism(ctx, R, [V(x, H - 0.01, R.minZ - ctx.wallT / 2), V(x, H - 0.01, R.maxZ + ctx.wallT / 2), V(x, yR - T + 0.01, zc)], V(1, 0, 0));
    }
    return yR;
  } else {
    const eW = o('w', e);
    const eE = o('e', e);
    const xc = (R.minX + R.maxX) / 2;
    const hs = (R.maxX - R.minX) / 2;
    const yR = base + hs * slope;
    const yW = base - eW * slope;
    const yE2 = base - eE * slope;
    const z0 = R.minZ - o('n', g);
    const z1 = R.maxZ + o('s', g);
    roofPlane(ctx, [V(R.minX - eW, yW, z1), V(R.minX - eW, yW, z0), V(xc, yR, z0), V(xc, yR, z1)], [0, 1, 3], V(-1, -slope, 0));
    roofPlane(ctx, [V(R.maxX + eE, yE2, z0), V(R.maxX + eE, yE2, z1), V(xc, yR, z1), V(xc, yR, z0)], [0, 1, 3], V(1, -slope, 0));
    ctx.mb.box('ext.fascia', V(xc, yR - 0.02, (z0 + z1) / 2), V(0, 0, 1), z1 - z0, 0.07, 0.2);
    if (!attached?.has('w')) gutter(ctx, V(R.minX - eW, yW, z0), V(R.minX - eW, yW, z1), V(-1, 0, 0));
    if (!attached?.has('e')) gutter(ctx, V(R.maxX + eE, yE2, z0), V(R.maxX + eE, yE2, z1), V(1, 0, 0));
    for (const z of [R.minZ, R.maxZ]) {
      if (!ctx.onBoundary(R.minX, z, R.maxX, z)) continue;
      gablePrism(ctx, R, [V(R.minX - ctx.wallT / 2, H - 0.01, z), V(xc, yR - T + 0.01, z), V(R.maxX + ctx.wallT / 2, H - 0.01, z)], V(0, 0, 1));
    }
    return yR;
  }
}

/** 切妻・寄棟の軒側の壁の立ち上がり: 外壁の天端から屋根の下面の少し上まで（軒の高さが天端より高い塊。ridge = null は 4 辺とも） */
function eaveBoxes(ctx: RoofCtx, R: Region, H: number, ridge: 'x' | 'z' | null) {
  const h = 0.06;
  const c = (x: number, z: number) => V(x, H - 0.01, z);
  const cx = (R.minX + R.maxX) / 2;
  const cz = (R.minZ + R.maxZ) / 2;
  if (ridge !== 'z') for (const z of [R.minZ, R.maxZ]) if (ctx.onBoundary(R.minX, z, R.maxX, z)) gableBox(ctx, R, c(cx, z), V(1, 0, 0), R.maxX - R.minX + ctx.wallT - boxLen(), h);
  if (ridge !== 'x') for (const x of [R.minX, R.maxX]) if (ctx.onBoundary(x, R.minZ, x, R.maxZ)) gableBox(ctx, R, c(x, cz), V(0, 0, 1), R.maxZ - R.minZ + ctx.wallT - boxLen(), h);
}

/** 寄棟。ridge = 棟の向き（省略時は長い辺に沿う）。軒は 4 辺とも同じ出（隅で面が合うため） */
function hipRoof(ctx: RoofCtx, R: { minX: number; maxX: number; minZ: number; maxZ: number }, H: number, ridge?: 'x' | 'z'): number {
  const { slope, T } = ctx;
  const e = Math.max(ctx.eaves, ctx.minOut ?? 0);
  const X0 = R.minX - e;
  const X1 = R.maxX + e;
  const Z0 = R.minZ - e;
  const Z1 = R.maxZ + e;
  const base = H + 0.04 + T;
  const yE = base - e * slope;
  const alongX = ridge ? ridge === 'x' : X1 - X0 >= Z1 - Z0;
  if (alongX) {
    const hsE = (Z1 - Z0) / 2;
    const zc = (Z0 + Z1) / 2;
    const yR = yE + hsE * slope;
    const ra = V(X0 + hsE, yR, zc);
    const rb = V(X1 - hsE, yR, zc);
    roofPlane(ctx, [V(X0, yE, Z0), V(X1, yE, Z0), rb, ra], [0], V(0, -slope, -1));
    roofPlane(ctx, [V(X1, yE, Z1), V(X0, yE, Z1), ra, rb], [0], V(0, -slope, 1));
    roofPlane(ctx, [V(X0, yE, Z1), V(X0, yE, Z0), ra], [0], V(-1, -slope, 0));
    roofPlane(ctx, [V(X1, yE, Z0), V(X1, yE, Z1), rb], [0], V(1, -slope, 0));
    if (rb.x - ra.x > 0.01) ctx.mb.box('ext.fascia', V((ra.x + rb.x) / 2, yR - 0.02, zc), V(1, 0, 0), rb.x - ra.x, 0.07, 0.2);
    gutter(ctx, V(X0, yE, Z0), V(X1, yE, Z0), V(0, 0, -1));
    gutter(ctx, V(X0, yE, Z1), V(X1, yE, Z1), V(0, 0, 1));
    gutter(ctx, V(X0, yE, Z0), V(X0, yE, Z1), V(-1, 0, 0));
    gutter(ctx, V(X1, yE, Z0), V(X1, yE, Z1), V(1, 0, 0));
    return yR;
  } else {
    const hsE = (X1 - X0) / 2;
    const xc = (X0 + X1) / 2;
    const yR = yE + hsE * slope;
    const ra = V(xc, yR, Z0 + hsE);
    const rb = V(xc, yR, Z1 - hsE);
    roofPlane(ctx, [V(X0, yE, Z1), V(X0, yE, Z0), ra, rb], [0], V(-1, -slope, 0));
    roofPlane(ctx, [V(X1, yE, Z0), V(X1, yE, Z1), rb, ra], [0], V(1, -slope, 0));
    roofPlane(ctx, [V(X0, yE, Z0), V(X1, yE, Z0), ra], [0], V(0, -slope, -1));
    roofPlane(ctx, [V(X1, yE, Z1), V(X0, yE, Z1), rb], [0], V(0, -slope, 1));
    if (rb.z - ra.z > 0.01) ctx.mb.box('ext.fascia', V(xc, yR - 0.02, (ra.z + rb.z) / 2), V(0, 0, 1), rb.z - ra.z, 0.07, 0.2);
    gutter(ctx, V(X0, yE, Z0), V(X1, yE, Z0), V(0, 0, -1));
    gutter(ctx, V(X0, yE, Z1), V(X1, yE, Z1), V(0, 0, 1));
    gutter(ctx, V(X0, yE, Z0), V(X0, yE, Z1), V(-1, 0, 0));
    gutter(ctx, V(X1, yE, Z0), V(X1, yE, Z1), V(1, 0, 0));
    return yR;
  }
}

/**
 * 片流れ。high = 高い側の辺。attached = 上階の壁に取り付く下屋（高い側に軒を出さない）
 */
function shedRoof(ctx: RoofCtx, R: { minX: number; maxX: number; minZ: number; maxZ: number }, H: number, high: 'n' | 's' | 'e' | 'w', attached: boolean): number {
  const { slope, eaves: e, verge: g, T } = ctx;
  const base = H + 0.04 + T;
  const eh = attached ? -ctx.wallT / 2 : e; // 高い側の出
  const alongZ = high === 'n' || high === 's';
  const span = alongZ ? R.maxZ - R.minZ : R.maxX - R.minX;
  const yLow = base - e * slope;
  const yHigh = base + (span + eh) * slope;
  let top: V3[];
  let downhill: V3;
  let lowEdge: [V3, V3];
  let lowOut: V3;
  if (high === 'n') {
    top = [V(R.minX - g, yHigh, R.minZ - eh), V(R.minX - g, yLow, R.maxZ + e), V(R.maxX + g, yLow, R.maxZ + e), V(R.maxX + g, yHigh, R.minZ - eh)];
    downhill = V(0, -slope, 1);
    lowEdge = [top[1], top[2]];
    lowOut = V(0, 0, 1);
  } else if (high === 's') {
    top = [V(R.maxX + g, yHigh, R.maxZ + eh), V(R.maxX + g, yLow, R.minZ - e), V(R.minX - g, yLow, R.minZ - e), V(R.minX - g, yHigh, R.maxZ + eh)];
    downhill = V(0, -slope, -1);
    lowEdge = [top[1], top[2]];
    lowOut = V(0, 0, -1);
  } else if (high === 'w') {
    top = [V(R.minX - eh, yHigh, R.maxZ + g), V(R.maxX + e, yLow, R.maxZ + g), V(R.maxX + e, yLow, R.minZ - g), V(R.minX - eh, yHigh, R.minZ - g)];
    downhill = V(1, -slope, 0);
    lowEdge = [top[1], top[2]];
    lowOut = V(1, 0, 0);
  } else {
    top = [V(R.maxX + eh, yHigh, R.minZ - g), V(R.minX - e, yLow, R.minZ - g), V(R.minX - e, yLow, R.maxZ + g), V(R.maxX + eh, yHigh, R.maxZ + g)];
    downhill = V(-1, -slope, 0);
    lowEdge = [top[1], top[2]];
    lowOut = V(-1, 0, 0);
  }
  roofPlane(ctx, top, attached ? [0, 1, 2] : [0, 1, 2, 3], downhill);
  gutter(ctx, lowEdge[0], lowEdge[1], lowOut);
  const t = ctx.wallT;
  const yAt = (d: number) => H + 0.04 + d * slope; // 高い側からの距離 d での下端高さ（壁芯）
  // 側面（台形）と高い側の壁の立ち上がり
  if (alongZ) {
    const zHigh = high === 'n' ? R.minZ : R.maxZ;
    const zLow = high === 'n' ? R.maxZ : R.minZ;
    for (const x of [R.minX, R.maxX]) {
      if (!ctx.onBoundary(x, R.minZ, x, R.maxZ)) continue;
      const pts = [V(x, H - 0.01, zLow), V(x, H - 0.01, zHigh), V(x, yAt(span) - 0.005, zHigh), V(x, H + 0.03, zLow)];
      gablePrism(ctx, R, high === 'n' ? pts.reverse() : pts, V(1, 0, 0));
    }
    if (!attached && ctx.onBoundary(R.minX, zHigh, R.maxX, zHigh)) {
      const c = V((R.minX + R.maxX) / 2, H - 0.01, zHigh);
      gableBox(ctx, R, c, V(1, 0, 0), R.maxX - R.minX + t - boxLen(), yAt(span) - H);
    }
  } else {
    const xHigh = high === 'w' ? R.minX : R.maxX;
    const xLow = high === 'w' ? R.maxX : R.minX;
    for (const z of [R.minZ, R.maxZ]) {
      if (!ctx.onBoundary(R.minX, z, R.maxX, z)) continue;
      const pts = [V(xLow, H - 0.01, z), V(xHigh, H - 0.01, z), V(xHigh, yAt(span) - 0.005, z), V(xLow, H + 0.03, z)];
      gablePrism(ctx, R, pts, V(0, 0, 1));
    }
    if (!attached && ctx.onBoundary(xHigh, R.minZ, xHigh, R.maxZ)) {
      const c = V(xHigh, H - 0.01, (R.minZ + R.maxZ) / 2);
      gableBox(ctx, R, c, V(0, 0, 1), R.maxZ - R.minZ + t - boxLen(), yAt(span) - H);
    }
  }
  return yHigh;
}

/**
 * 片流れ屋根を、建物全体で共通の1枚の屋根面の一部として架ける。
 * 隣の四角形と接する辺は軒・けらばを出さず（同じ面で連続する）、外周の辺だけに軒・鼻隠し・壁の立ち上がりを付ける。
 */
function shedRoofPlane(
  ctx: RoofCtx,
  R: { minX: number; maxX: number; minZ: number; maxZ: number },
  H: number,
  high: 'n' | 's' | 'e' | 'w',
  G: { minX: number; maxX: number; minZ: number; maxZ: number },
): number {
  const { slope, eaves: e, verge: g, T } = ctx;
  const base = H + 0.04 + T;
  const alongZ = high === 'n' || high === 's';
  const S = alongZ ? G.maxZ - G.minZ : G.maxX - G.minX;
  // 局所座標: s = 高い側の壁芯（全体）からの距離、w = 直交方向
  const hiC = high === 'n' ? G.minZ : high === 's' ? G.maxZ : high === 'w' ? G.minX : G.maxX;
  const sgn = high === 'n' || high === 'w' ? 1 : -1;
  const toS = (c: number) => (c - hiC) * sgn;
  const sA = toS(alongZ ? (sgn > 0 ? R.minZ : R.maxZ) : sgn > 0 ? R.minX : R.maxX);
  const sB = toS(alongZ ? (sgn > 0 ? R.maxZ : R.minZ) : sgn > 0 ? R.maxX : R.minX);
  const w0 = alongZ ? R.minX : R.minZ;
  const w1 = alongZ ? R.maxX : R.maxZ;
  const W = (sv: number, wv: number, y: number) => {
    const c = hiC + sv * sgn;
    return alongZ ? V(wv, y, c) : V(c, y, wv);
  };
  const yTop = (sv: number) => base + (S - sv) * slope;
  const under = (sv: number) => H + 0.04 + (S - sv) * slope;
  // 辺が外周か（壁芯の線で判定）
  const edge = (sa: number, wa: number, sb: number, wb: number) => {
    const a = W(sa, wa, 0);
    const b = W(sb, wb, 0);
    return ctx.onBoundary(a.x, a.z, b.x, b.z);
  };
  const bW0 = edge(sA, w0, sB, w0);
  const bLow = edge(sB, w0, sB, w1);
  const bW1 = edge(sA, w1, sB, w1);
  const bHi = edge(sA, w0, sA, w1);
  // 辺ごとの出（屋根を片側だけ伸ばす）: 高い側・低い側は軒、横は けらば
  const lowSide: RoofHigh = high === 'n' ? 's' : high === 's' ? 'n' : high === 'w' ? 'e' : 'w';
  const w0Side: RoofHigh = alongZ ? 'w' : 'n';
  const w1Side: RoofHigh = alongZ ? 'e' : 's';
  const oHi = bHi ? Math.max(ctx.eavesBy?.[high] ?? e, ctx.minOut ?? 0) : 0;
  const oLow = bLow ? Math.max(ctx.eavesBy?.[lowSide] ?? e, ctx.minOut ?? 0) : 0;
  const oW0 = bW0 ? Math.max(ctx.eavesBy?.[w0Side] ?? g, ctx.minOut ?? 0) : 0;
  const oW1 = bW1 ? Math.max(ctx.eavesBy?.[w1Side] ?? g, ctx.minOut ?? 0) : 0;
  const s0 = sA - oHi;
  const s1 = sB + oLow;
  const top = [W(s0, w0 - oW0, yTop(s0)), W(s1, w0 - oW0, yTop(s1)), W(s1, w1 + oW1, yTop(s1)), W(s0, w1 + oW1, yTop(s0))];
  const dh = W(1, 0, 0).sub(W(0, 0, 0));
  const fasciaEdges = [bW0 ? 0 : -1, bLow ? 1 : -1, bW1 ? 2 : -1, bHi ? 3 : -1].filter((i) => i >= 0);
  roofPlane(ctx, top, fasciaEdges, V(dh.x, -slope, dh.z));
  if (bLow) gutter(ctx, top[1], top[2], dh.clone().normalize());
  if (ctx.noRise) return yTop(s0);
  const t = ctx.wallT;
  const wn = alongZ ? V(1, 0, 0) : V(0, 0, 1);
  // 側面（台形）
  for (const [wv, b] of [
    [w0, bW0],
    [w1, bW1],
  ] as const) {
    if (!b) continue;
    gablePrism(ctx, R, [W(sA, wv, H - 0.01), W(sB, wv, H - 0.01), W(sB, wv, under(sB) - 0.005), W(sA, wv, under(sA) - 0.005)], wn);
  }
  // 高い側・低い側の壁の立ち上がり
  for (const [sv, b] of [
    [sA, bHi],
    [sB, bLow],
  ] as const) {
    const h = under(sv) - H;
    if (!b || h < 0.06) continue;
    const c = W(sv, (w0 + w1) / 2, H - 0.01);
    gableBox(ctx, R, c, alongZ ? V(1, 0, 0) : V(0, 0, 1), w1 - w0 + t - boxLen(), h + 0.005);
  }
  return yTop(s0);
}

/**
 * 四角ごとに張る屋根の継ぎ目の下敷き。四角どうしの角が辺の途中に来る所は、描くと 1 画素ほどの明るい点が抜ける。
 * 屋根面の 5mm 下に、継ぎ目の向きを変えた（縦の列ごとの）同じ色の面を敷く。外形からはみ出す升目には敷かない
 */
function roofUnderlay(mb: MeshBuilder, g: RoofGrid, cmask: Uint8Array, high: RoofHigh, o: { S: number; hiC: number; base: number; slope: number }) {
  if ((globalThis as { __NO_ROOF_UNDERLAY?: boolean }).__NO_ROOF_UNDERLAY) return;
  const { xs, zs, nx, nz } = g;
  const alongZ = high === 'n' || high === 's';
  const sgn = high === 'n' || high === 'w' ? 1 : -1;
  const P = (x: number, z: number) => V(x * MM, o.base - 0.005 + (o.S - ((alongZ ? z : x) * MM - o.hiC) * sgn) * o.slope, z * MM);
  const dh = alongZ ? V(0, 0, sgn) : V(sgn, 0, 0);
  const downhill = V(dh.x, -o.slope, dh.z);
  const normal = V(dh.x * o.slope, 1, dh.z * o.slope).normalize();
  const uAxis = new THREE.Vector3().crossVectors(downhill, new THREE.Vector3(0, 1, 0)).normalize();
  const ok = (i: number, j: number) =>
    cmask[j * nx + i] === 1 && [xs[i] + 1, xs[i + 1] - 1].every((x) => [zs[j] + 1, zs[j + 1] - 1].every((z) => insideLoops({ x, y: z }, g.polys)));
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      if (!ok(i, j)) continue;
      let k = j;
      while (k + 1 < nz && ok(i, k + 1)) k++;
      mb.polygon('ext.roof', [P(xs[i], zs[j]), P(xs[i + 1], zs[j]), P(xs[i + 1], zs[k + 1]), P(xs[i], zs[k + 1])], normal, uAxis, downhill.clone().normalize());
      j = k;
    }
}

/** 格子を 1 本の線（x か z の座標）で割る（塊の升目も割った格子に移す） */
function splitGrid(g: RoofGrid, cmask: Uint8Array, axis: 'x' | 'z', c: number): { g: RoofGrid; cmask: Uint8Array } {
  const src = axis === 'x' ? g.xs : g.zs;
  if (src.some((v) => Math.abs(v - c) < 1) || c <= src[0] || c >= src[src.length - 1]) return { g, cmask };
  const k = cellIndex(src, c);
  const cut = [...src.slice(0, k + 1), c, ...src.slice(k + 1)];
  const nx = axis === 'x' ? g.nx + 1 : g.nx;
  const nz = axis === 'z' ? g.nz + 1 : g.nz;
  const old = (i: number, at: 'x' | 'z') => (at === axis && i > k ? i - 1 : i);
  const move = (m: Uint8Array) => Uint8Array.from({ length: nx * nz }, (_, q) => m[old(Math.floor(q / nx), 'z') * g.nx + old(q % nx, 'x')]);
  return { g: { ...g, xs: axis === 'x' ? cut : g.xs, zs: axis === 'z' ? cut : g.zs, nx, nz, mask: move(g.mask), maskUpper: move(g.maskUpper) }, cmask: move(cmask) };
}

/** これ未満の外形の段（mm）は、軒先をまっすぐ通す（壁はそのまま） */
const EAVE_JOG_MM = 300;

type Rise = (a: Vec2, b: Vec2, n: Vec2 | null, extA: number, extB: number) => void;

/** 壁の線 a→b（mm）に沿って、壁の天端 H から屋根の下面 under(x, z) まで壁を立ち上げる関数を作る（n = 外向き、extA・extB = 端の延ばし mm） */
function riser(ctx: RoofCtx, H: number, under: (x: number, z: number) => number): Rise {
  return (a, b, n, extA, extB) => {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 30) return;
    const ux = (b.x - a.x) / L;
    const uy = (b.y - a.y) / L;
    const ax = (a.x - ux * extA) * MM;
    const az = (a.y - uy * extA) * MM;
    const bx = (b.x + ux * extB) * MM;
    const bz = (b.y + uy * extB) * MM;
    const ya = under(ax, az);
    const yb = under(bx, bz);
    if (Math.max(ya, yb) - H < 0.012) return;
    const t = ctx.wallT - inset();
    const nrm = n ? V(n.x, 0, n.y) : V(-uy, 0, ux);
    const sh = n ? nrm.clone().multiplyScalar((ctx.wallT - t) / 2) : V(0, 0, 0);
    const pts = [V(ax, H - 0.01, az), V(bx, H - 0.01, bz), V(bx, Math.max(H, yb), bz), V(ax, Math.max(H, ya), az)].map((p) => p.add(sh));
    const key = ctx.gableKeyAt && n ? ctx.gableKeyAt((ax + bx) / 2, (az + bz) / 2, nrm.x, nrm.z) : ctx.gableKey;
    prism(ctx.mb, key, pts, nrm, t, true);
  };
}

/** 外形の壁の線（斜めの壁も）のうち、この塊の下にある区間に、壁を立ち上げる。出隅では隣の壁の面まで延ばす */
function outlineRises(ctx: RoofCtx, g: Pick<RoofGrid, 'xs' | 'zs' | 'nx' | 'maskUpper'>, cmask: Uint8Array, risePolys: Vec2[][], rise: Rise) {
  const { xs, zs, nx } = g;
  const compAt = (x: number, y: number) => {
    const i = cellIndex(xs, x);
    const j = cellIndex(zs, y);
    return i >= 0 && j >= 0 && cmask[j * nx + i] === 1;
  };
  const halfT = ctx.wallT / MM / 2;
  for (const l of risePolys) {
    const m = l.length;
    const es = l.map((a, i) => {
      const b = l[(i + 1) % m];
      const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / L;
      const uy = (b.y - a.y) / L;
      let ox = uy;
      let oy = -ux;
      if (insideLoops({ x: (a.x + b.x) / 2 + ox * 60, y: (a.y + b.y) / 2 + oy * 60 }, risePolys)) [ox, oy] = [-ox, -oy];
      return { a, b, L, ux, uy, ox, oy };
    });
    // 角の延ばし: 出隅（前の辺の外向きが、この辺の進む向きと逆）なら 壁厚の半分 × tan(曲がる角の半分)
    const ext = (p: (typeof es)[number], q: (typeof es)[number]) => {
      if (p.ox * q.ux + p.oy * q.uy >= -1e-6) return 0;
      const cos = Math.max(-1, Math.min(1, p.ux * q.ux + p.uy * q.uy));
      return Math.max(0, Math.min(halfT, halfT * Math.tan(Math.acos(cos) / 2)) - 3);
    };
    es.forEach((ed, i) => {
      if (ed.L < 20) return;
      const ts = [0, ed.L];
      if (Math.abs(ed.ux) > 1e-6) for (const x of xs) ts.push((x - ed.a.x) / ed.ux);
      if (Math.abs(ed.uy) > 1e-6) for (const z of zs) ts.push((z - ed.a.y) / ed.uy);
      const cuts = [...new Set(ts.filter((t) => t >= 0 && t <= ed.L).map((t) => Math.round(t * 10) / 10))].sort((p, q) => p - q);
      let run: [number, number] | null = null;
      const flush = () => {
        if (!run) return;
        const [ta, tb] = run;
        run = null;
        const prev = es[(i + m - 1) % m];
        const next = es[(i + 1) % m];
        rise(
          { x: ed.a.x + ed.ux * ta, y: ed.a.y + ed.uy * ta },
          { x: ed.a.x + ed.ux * tb, y: ed.a.y + ed.uy * tb },
          { x: ed.ox, y: ed.oy },
          ta < 0.5 ? ext(prev, ed) : 0,
          tb > ed.L - 0.5 ? ext(ed, next) : 0,
        );
      };
      // 斜めの壁では、縦横の升目の中心が外形の外に出て、屋根の升目から落ちる所がある。そこは隣の区間に合わせる
      // （落とすと、壁の立ち上がりが 10〜数十 cm ごとに途切れ、軒下に縦の黒い筋が並ぶ）
      const state = (tm: number): boolean | null => {
        const x = ed.a.x + ed.ux * tm - ed.ox * 60;
        const y = ed.a.y + ed.uy * tm - ed.oy * 60;
        if (compAt(x, y)) return true;
        const i0 = cellIndex(xs, x);
        const j0 = cellIndex(zs, y);
        if (i0 < 0 || j0 < 0 || g.maskUpper[j0 * nx + i0] || Math.min(Math.abs(ed.ux), Math.abs(ed.uy)) < 0.02) return false;
        return insideLoops({ x: (xs[i0] + xs[i0 + 1]) / 2, y: (zs[j0] + zs[j0 + 1]) / 2 }, risePolys) ? false : null;
      };
      const parts = cuts.slice(0, -1).map((c, k) => ({ c0: c, c1: cuts[k + 1] })).filter((q) => q.c1 - q.c0 >= 0.5).map((q) => ({ ...q, on: state((q.c0 + q.c1) / 2) }));
      parts.forEach((q, k) => {
        const near = (list: typeof parts) => list.find((r) => r.on != null)?.on;
        const on = q.on ?? !!(near(parts.slice(0, k).reverse()) || near(parts.slice(k + 1)));
        if (on) run = run ? [run[0], q.c1] : [q.c0, q.c1];
        else flush();
      });
      flush();
    });
  }
}

/**
 * 片流れ屋根を、塊ごとに 1 枚の屋根として架ける。
 * 軒先の外形（core/roofFootprint: 小さな段をならし、外に面する辺だけ軒を出し、斜めの壁は平行に切り落とす）を 1 つ作り、
 * 上面・下面はその外形の多角形、鼻隠しは外形の辺ごとに張る（角で切れない・面どうしの継ぎ目が無い）。
 * 壁の立ち上がり（壁の天端から屋根の下面まで）は、四角形の辺ではなく外形の壁の線に沿って立てる（斜めの壁・袖壁も同じ）
 */
function shedRoofComp(
  ctx: RoofCtx,
  g: Pick<RoofGrid, 'xs' | 'zs' | 'nx' | 'nz' | 'polys' | 'maskUpper'>,
  cmask: Uint8Array,
  H: number,
  high: RoofHigh,
  G: Region,
  o: { risePolys: Vec2[][]; sleeves: { a: Vec2; b: Vec2 }[]; exact: boolean; building: Vec2[][]; /** 壁の立ち上がりを見るときの上の階のマスク（箱に分けた屋根） */ riseUpper?: Uint8Array; /** 上の階の外形（箱に分けた屋根） */ upper?: Vec2[][]; /** 隣の箱より高い: 境でも、立ち上がる壁の面まで屋根をかぶせる */ cover?: boolean; wedges: Vec2[][]; /** 隣の屋根の面（同じ面の続きにする） */ plane?: { S: number; hiC: number; cells: Rect[] } },
): number | null {
  const { mb, slope, eaves: e, verge: gv, T } = ctx;
  const { xs, zs, nx } = g;
  // 隣の屋根の続きは、隣の軒（壁厚の半分ほど重なる）の線が面にのぞかないよう 4mm だけ上に
  const base = H + 0.04 + T + (o.plane ? 0.004 : 0);
  const alongZ = high === 'n' || high === 's';
  const S = o.plane?.S ?? (alongZ ? G.maxZ - G.minZ : G.maxX - G.minX);
  const hiC = o.plane?.hiC ?? (high === 'n' ? G.minZ : high === 's' ? G.maxZ : high === 'w' ? G.minX : G.maxX);
  const sgn = high === 'n' || high === 'w' ? 1 : -1;
  // 屋根面の高さ（m）: 高い側の壁芯からの距離で下がる
  const yTop = (x: number, z: number) => base + (S - ((alongZ ? z : x) - hiC) * sgn) * slope;
  const low: RoofHigh = high === 'n' ? 's' : high === 's' ? 'n' : high === 'w' ? 'e' : 'w';
  // 外に面する辺の出: 外壁の面より内側で屋根が終わらないよう、壁厚の半分＋15mm を下回らない（図面の軒先の線に掛けるときは線のまま）
  const minOut = o.exact ? 0 : ctx.wallT / 2 + 0.015;
  const baseOut = (side: RoofHigh) => Math.max(o.exact ? 0 : side === high || side === low ? e : gv, minOut) / MM;
  const outOf = (side: RoofHigh) => (ctx.eavesBy?.[side] != null ? Math.max(ctx.eavesBy[side]!, minOut) / MM : baseOut(side));
  const edge = ctx.eavesEdge;
  const edgeC = edge && { n: edge.minY, s: edge.maxY, w: edge.minX, e: edge.maxX };
  const outAt = (side: RoofHigh, c: number) => ctx.parapets?.find((q) => q.side === side && Math.abs(q.c - c) <= 100)?.out ?? (!edgeC || Math.abs(c - edgeC[side]) <= EAVE_JOG_MM ? outOf(side) : baseOut(side));
  const fp = shedFootprint({
    xs,
    zs,
    cmask,
    maskUpper: g.maskUpper,
    polys: g.polys,
    out: { n: outOf('n'), e: outOf('e'), s: outOf('s'), w: outOf('w') },
    ...(ctx.eavesEdge || ctx.parapets?.length ? { outAt } : {}),
    attach: o.cover ? (ctx.wallT / 2 + 0.005) / MM : 0,
    inner: minOut / MM,
    jog: o.exact ? 0 : EAVE_JOG_MM,
    diagOff: Math.max(o.exact ? 0 : e, minOut) / MM,
    sleeves: o.sleeves,
    sleeveHalf: ctx.wallT / MM / 2,
  });
  if (!fp.loops.length) return base;
  const P = (p: Vec2, dy = 0) => V(p.x * MM, yTop(p.x * MM, p.y * MM) + dy, p.y * MM);
  const dh = alongZ ? V(0, 0, sgn) : V(sgn, 0, 0);
  const downhill = V(dh.x, -slope, dh.z);
  const normal = V(dh.x * slope, 1, dh.z * slope).normalize();
  const uAxis = new THREE.Vector3().crossVectors(downhill, new THREE.Vector3(0, 1, 0)).normalize();
  const vAxis = downhill.clone().normalize();
  // 斜めの上の階の壁の際に残る三角（core/roofGrid の upperWedges）: 同じ屋根面の続き（四角ごとの作り方に戻すときも、面の式は同じなのでここで張る）
  for (const q of o.wedges) {
    mb.polygon('ext.roof', q.map((p) => P(p)), normal, uAxis, vAxis);
    mb.polygon('ext.soffit', q.map((p) => P(p, -T)), normal.clone().negate(), uAxis, vAxis);
  }
  // 軒先が建物（どの階の外形）からも「軒の出＋壁厚＋50cm」より外へ出る頂点があれば、この外形は使わない（呼ぶ側が四角ごとの作り方に戻す）。
  // 斜めの辺の切り落としが効かない形（ほぼ一直線に続く斜めの辺の入隅など）で、軒先が何十 cm ものこぎりの歯になるのを出さない。
  // 図面から読んだ屋根（exact）は図面の線のままなので見ない
  const maxOutMm = Math.max(outOf('n'), outOf('e'), outOf('s'), outOf('w'), Math.max(o.exact ? 0 : e, minOut) / MM);
  // 屋根が袖壁の上まで延びるのは狙いどおりの形なので、袖壁の線の近くは外れと数えない（袖壁が 1m ほど出る家で四角ごとの作り方に戻り、
  // 屋根の縁が外壁の面より内側で止まって、日なたの壁の天端が白い点線に見えていた）。globalThis.__NO_SLEEVE_STRAY = true で元の動き
  const known = (globalThis as { __NO_SLEEVE_STRAY?: boolean }).__NO_SLEEVE_STRAY ? o.building : [...o.building, ...fp.sleeves.map((q) => [q.a, q.b])];
  if (!o.exact && strayVertices(fp.loops, known, maxOutMm + ctx.wallT / MM + 500) > 0) return null;
  let maxY = base;
  // 小口の下の部分は屋根の下面より 40mm 垂らすので、下面の縁が小口と同じ位置だと、小口の面の途中に下面の色が点・点線になって出る。
  // 下面の縁を 3mm だけ内へ引く（すき間は垂らした小口に隠れる）。globalThis.__NO_SOFFIT_INSET = true で元の動き
  const inEdge = ctx.fasciaBand && !(globalThis as { __NO_SOFFIT_INSET?: boolean }).__NO_SOFFIT_INSET ? 3 : 0;
  for (const grp of groupLoops(fp.loops)) {
    mb.polygon('ext.roof', grp.outer.map((p) => P(p)), normal, uAxis, vAxis, grp.holes.map((h) => h.map((p) => P(p))));
    mb.polygon('ext.soffit', offsetPolygon(grp.outer, -inEdge).map((p) => P(p, -T)), normal.clone().negate(), uAxis, vAxis, grp.holes.map((h) => offsetPolygon(h, inEdge).map((p) => P(p, -T))));
  }
  // 鼻隠し: 外形の辺ごと（外周も穴も）
  for (const l of fp.loops)
    for (let i = 0; i < l.length; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 1) continue;
      let ox = (b.y - a.y) / L;
      let oy = -(b.x - a.x) / L;
      if (insideLoops({ x: (a.x + b.x) / 2 + ox * 5, y: (a.y + b.y) / 2 + oy * 5 }, fp.loops)) [ox, oy] = [-ox, -oy];
      // 隣の屋根の続きの所は、鼻隠しを張らない（4mm の縁が点線に見える）
      const beside = (t: number) => o.plane!.cells.some((r) => {
        const x = a.x + (b.x - a.x) * t + ox * 40;
        const y = a.y + (b.y - a.y) * t + oy * 40;
        return x > r.minX && x < r.maxX && y > r.minY && y < r.maxY;
      });
      if (o.plane && [0.05, 0.35, 0.65, 0.95].every(beside)) continue;
      const A = P(a);
      const B = P(b);
      const A2 = P(a, -T);
      const B2 = P(b, -T);
      maxY = Math.max(maxY, A.y, B.y);
      const out = V(ox, 0, oy);
      const qn = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(A2, A));
      fasciaQuad(ctx, A, B, A2, B2, qn.dot(out) >= 0, out);
      // 軒樋: 低い側に面する辺
      if (out.dot(dh) > 0.99 && L * MM >= 0.3) gutter(ctx, A, B, dh);
    }
  // 壁の立ち上がり（壁の天端から屋根の下面の少し上まで。屋根の厚みの中で止まるので、壁と屋根の間にすき間が出ない）
  const topAdd = o.exact ? -0.003 : 0.02;
  const under = (x: number, z: number) => yTop(x, z) - T + topAdd;
  const rise = riser(ctx, ctx.riseFrom ?? H, under);
  // 1) 外形の壁の線（斜めの壁も）: この塊の下にある区間だけ。出隅では隣の壁の面まで延ばす
  const upperMask = o.riseUpper ?? g.maskUpper;
  outlineRises(ctx, { ...g, maskUpper: upperMask }, cmask, o.risePolys, rise);
  if (!o.exact) {
    // 2) 建物の中の境（屋根なしのバルコニー・別に描いた屋根との境）: 升目の辺に沿って
    const nz = zs.length - 1;
    // 升目の外（隣の箱が格子に入っていないとき）は、縁のすぐ外の点で見る。ここを「外」と決めると、箱の境に壁が立たず室内が見える
    const mid = (v: number[], k: number) => (k < 0 ? v[0] - 60 : k >= v.length - 1 ? v[v.length - 1] + 60 : (v[k] + v[k + 1]) / 2);
    const other = (i: number, j: number) => {
      const inGrid = i >= 0 && j >= 0 && i < nx && j < nz;
      if (inGrid ? cmask[j * nx + i] || upperMask[j * nx + i] : !o.riseUpper) return false;
      const c = { x: mid(xs, i), y: mid(zs, j) };
      return insideLoops(c, o.risePolys) && (inGrid || !insideLoops(c, o.upper ?? []));
    };
    const segs = new Map<string, [number, number][]>();
    const put = (k: string, lo: number, hi: number) => {
      const list = segs.get(k) ?? [];
      const last = list[list.length - 1];
      if (last && Math.abs(last[1] - lo) < 0.5) last[1] = hi;
      else list.push([lo, hi]);
      segs.set(k, list);
    };
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        if (!cmask[j * nx + i]) continue;
        if (other(i, j - 1)) put(`h:${zs[j]}`, xs[i], xs[i + 1]);
        if (other(i, j + 1)) put(`h:${zs[j + 1]}`, xs[i], xs[i + 1]);
      }
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        if (!cmask[j * nx + i]) continue;
        if (other(i - 1, j)) put(`v:${xs[i]}`, zs[j], zs[j + 1]);
        if (other(i + 1, j)) put(`v:${xs[i + 1]}`, zs[j], zs[j + 1]);
      }
    for (const [k, list] of segs) {
      const c = Number(k.slice(2));
      for (const [lo, hi] of list) rise(k[0] === 'h' ? { x: lo, y: c } : { x: c, y: lo }, k[0] === 'h' ? { x: hi, y: c } : { x: c, y: hi }, null, 0, 0);
    }
    // 3) 外形の先へ伸びる外壁（袖壁）: 外側の面（塊の中心から遠い側）を、下の袖壁の面にそろえる
    for (const w of fp.sleeves) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const mx = (w.a.x + w.b.x) / 2;
      const my = (w.a.y + w.b.y) / 2;
      if (!insideLoops({ x: mx, y: my }, fp.loops)) continue;
      const sg = (mx - (G.minX + G.maxX) / 2 / MM) * -uy + (my - (G.minZ + G.maxZ) / 2 / MM) * ux >= 0 ? 1 : -1;
      // 付け根は、壁に沿って建物の側へ 150mm 延ばして、外形の壁の立ち上がりに重ねる。袖壁の区間は 50mm 刻みで拾うので、
      // 付け根で止めると、斜めの壁の角との間に数 cm のすき間が残り、軒下の外壁に短い縦の黒い筋になっていた。
      // globalThis.__NO_SLEEVE_ROOT = true で元の動き
      const reach = (globalThis as { __NO_SLEEVE_ROOT?: boolean }).__NO_SLEEVE_ROOT ? 0 : 150;
      const rootAtA = Math.hypot(w.root.x - w.a.x, w.root.y - w.a.y) < Math.hypot(w.root.x - w.b.x, w.root.y - w.b.y);
      rise(w.a, w.b, { x: -uy * sg, y: ux * sg }, rootAtA ? reach : 0, rootAtA ? 0 : reach);
    }
  }
  return maxY;
}

/**
 * 陸屋根（パラペット）: この階の範囲（上階の載らない所）に、重ならない四角形で屋上を張り、
 * 外形の外周に当たる格子の辺だけにパラペットを立てる（四角形ごとに架けていた頃の二重の屋上・屋根の上の壁を無くす）
 */
function flatRoofMask(ctx: RoofCtx, xs: number[], zs: number[], mask: Uint8Array, maskUpper: Uint8Array, H: number, para = 0.55, rise = 0) {
  const t = ctx.wallT;
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  const y = H + 0.12;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz ? 0 : mask[j * nx + i]);
  const upperAt = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz ? 0 : maskUpper[j * nx + i]);
  // 屋上スラブ: 行ごとの連続区間を四角形に（重ならない）。外周側だけ壁厚の半分だけ広げる
  for (let j = 0; j < nz; j++) {
    let i = 0;
    while (i < nx) {
      if (!at(i, j)) {
        i++;
        continue;
      }
      let k = i;
      while (k + 1 < nx && at(k + 1, j)) k++;
      const x0 = xs[i] * MM - (at(i - 1, j) || upperAt(i - 1, j) ? 0 : t / 2 - 0.001);
      const x1 = xs[k + 1] * MM + (at(k + 1, j) || upperAt(k + 1, j) ? 0 : t / 2 - 0.001);
      // 上下（z）方向は、この行の全セルで隣が同じでないので、行ごとにセル単位で外周側だけ広げる
      const z0 = zs[j] * MM;
      const z1 = zs[j + 1] * MM;
      ctx.mb.aabb('ext.roof', V(x0, H - 0.01, z0 - (anyOutsideRow(i, k, j - 1) ? t / 2 - 0.001 : 0)), V(x1, y, z1 + (anyOutsideRow(i, k, j + 1) ? t / 2 - 0.001 : 0)));
      i = k + 1;
    }
  }
  function anyOutsideRow(i0: number, i1: number, j: number) {
    for (let i = i0; i <= i1; i++) if (!at(i, j) && !upperAt(i, j)) return true;
    return false;
  }
  // パラペット: 外周（外に面する格子の辺）を向きごとにつなげて箱に
  // (ox, oz) = 外へ向く向き。立ち上がりの外の面を外壁の面にそろえる（向きを渡さないと東・北の面で内へ寄り、屋上の板の小口が黒い帯になって見えた）
  const edge = (x0: number, z0: number, x1: number, z1: number, ox: number, oz: number) => {
    const dir = V(x1 - x0, 0, z1 - z0);
    const L = dir.length();
    dir.normalize();
    const c = V((x0 + x1) / 2, H - 0.01 - rise, (z0 + z1) / 2);
    const R = { minX: Math.min(x0, x1) - ox, maxX: Math.max(x0, x1) - ox, minZ: Math.min(z0, z1) - oz, maxZ: Math.max(z0, z1) - oz };
    gableBoxWhole(ctx, R, c, dir, L + t - boxLen(), para + 0.01 + rise);
    ctx.mb.box('ext.fascia', c.clone().setY(H + para), dir, L + t + 0.02, 0.04, t + 0.03);
  };
  // 北辺・南辺（行ごとに x 方向へつなげる）
  for (let j = 0; j < nz; j++)
    for (const side of [-1, 1]) {
      let i = 0;
      while (i < nx) {
        const open = (ii: number) => at(ii, j) && !at(ii, j + side) && !upperAt(ii, j + side);
        if (!open(i)) {
          i++;
          continue;
        }
        let k = i;
        while (k + 1 < nx && open(k + 1)) k++;
        const z = (side < 0 ? zs[j] : zs[j + 1]) * MM;
        edge(xs[i] * MM, z, xs[k + 1] * MM, z, 0, side);
        i = k + 1;
      }
    }
  // 東辺・西辺（列ごとに z 方向へつなげる）
  for (let i = 0; i < nx; i++)
    for (const side of [-1, 1]) {
      let j = 0;
      while (j < nz) {
        const open = (jj: number) => at(i, jj) && !at(i + side, jj) && !upperAt(i + side, jj);
        if (!open(j)) {
          j++;
          continue;
        }
        let k = j;
        while (k + 1 < nz && open(k + 1)) k++;
        const x = (side < 0 ? xs[i] : xs[i + 1]) * MM;
        edge(x, zs[j] * MM, x, zs[k + 1] * MM, side, 0);
        j = k + 1;
      }
    }
}

/**
 * 妻壁・壁の立ち上がりは外壁よりわずかに薄くする。外壁や隣の立ち上がりと同じ平面に面が重なると、
 * 光の計算（パストレーシング）で互いに影を落として真っ黒になるため（見た目の差は数 mm で分からない）。
 * 屋根を区画に分けると同じ外壁線の上に複数の区画の壁ができるので、部材ごとに 0.5mm ずつ厚みを変えて
 * 重ならないようにする。立ち上がりの箱は妻壁よりさらに薄く、角では隣の箱の側面より内側で止める
 */
const INSET = 0.004;
let seq = 0;
const jitter = () => 0.0005 * (seq++ % 8);
const inset = () => INSET + jitter();
const boxT = () => INSET * 3 + jitter();
const boxLen = () => INSET * 5 + 0.0005 * (seq % 8);

export type { Rect };
