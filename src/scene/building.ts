/**
 * 建物モデル → 3D ジオメトリ
 * 単位: m。平面 (x, y[下向き]) → ワールド (X = x, Z = y)、Y が上。
 */
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { besideSteps, stairHoles, stairMouths, withoutHoles } from './stairMouths';
import { stairOverHole } from './stairOverHole';
import { postInWall, postSpan } from '../core/posts';
import { ATTACHED_WALL_REACH, carriesUpperFloor } from '../core/supportWalls';
import { DOMA_DROP_MM, isDomaRoom, isHabitable, isExteriorWorks, isSeparateGarage, roomFloorOffsetMm, type BuildingModel, type Floor, type Opening, type Room, type Stair, type StairBuild, type StairLook, type StairRail, type StairStringer, type Vec2, type VoidGuard, type Wall } from '../core/types';
import { buildCeilingRecess, recessAt, recessesIn } from './ceilingRecess3d';
import { buildNiche } from './niche3d';
import { nichesOn } from '../core/niche';
import { basementShape, groundFloorOf, isBasementLevel, type BasementShape } from '../core/basement';
import { pointInPolygon, insideLoops, isHoleLoop, bboxOf, mergeIntervals, subtractIntervals } from '../core/geometry';
import { isOpenSkyBalcony } from '../core/balcony';
import { canopySpan } from '../core/canopy';
import { clipHead, wallTopOf } from '../core/wallTop';
import { courtMarked, openCourtyards, splitWallAtCourt } from '../core/courtyard';
import { fenceTopM, groundOutdoorWall, raiseTopForWindows } from '../core/gardenWall';
import { isRectilinear, polygonToRects, rectsMinus, offsetPolygon, type Rect } from '../core/rects';
import { MeshBuilder, SCALLOP, topClip, type ClipPlane, V } from './meshBuilder';
import { leafDoorParts } from './doorLeaves3d';
import { leafOf, subLeafOf } from '../core/doorLeaf';
import { stairLayout, effectiveStepCount, stairFootprint, stairQuad, tiltPoint } from '../core/stairs';
import { buildMidFloors } from './midFloors3d';
import { midHoles } from '../core/midGeometry';
import { deckOfRoom, skipDecks, skipHoles, skipSteps, type SkipDeck } from '../core/skipFloor';
import { buildSkipExtras, splitAtSkip, type SkipWallMod } from './skipFloor3d';
import { MID_FLOOR_THICK, midBox, midLevelsOf } from '../core/midLevels';
import { planStairs, stairOverRooms, wallsUnderStair, type PlannedStair, type StairPlan } from '../core/stairPlan';
import { isArcChord, sameArc, withSmoothArcWalls } from '../core/arcWalls';
import { arcGuardMates, cleanGuards, isGuardNub, uncoveredSpans } from '../core/guardRuns';
import { polygonMinusPolygons } from '../core/polyMinus';
import { absorbStubWalls } from '../core/stubWalls';
import { closeWallCorners, sealWallEnds, startShift } from '../core/wallCorners';
import { closeSlantCorners, miterKite, slantCorners, slantCornersOff as slantOff, slantJointClosed, type SlantCorner } from '../core/slantCorners';
import type { ExteriorStyle } from '../styles/presets';
import { BUILDER_SPECS, effectiveOpening, type BuilderSpec } from '../styles/spec';
import { slopedStepPlan, type StepPlan } from '../core/stepGround';
import { ldkEntryPair } from '../core/doorFinish';
import { DOOR_FINISH_KEYS, finishLeaf, finishPull, jambKeyFor, slideLeafWidth, slidePanels } from './doorFinish';
import { buildStepSolids, stepSolidsOf, stepsCover, stepTopAt, type StepSolid } from './exteriorSteps3d';

export const MM = 0.001;

export interface BuildOptions {
  exterior: ExteriorStyle;
  /** 標準仕様（建具・窓・照明の納まり） */
  spec?: BuilderSpec;
  /** 階段のつくり（コーディネートの「階段」の品目から。coordinate/catalog の stairBuildOf）。省略時は鉄骨 */
  stairBuild?: StairBuild;
  /** 鉄骨階段の桁の、テイストの決まり（階段ごとの指定が無いとき。coordinate/catalog の stairStringerOf）。省略時は両側のささら桁 */
  stairStringer?: StairStringer;
  /**
   * 木の見切り（テイストの決まり。coordinate/catalog の woodTrimOf）: 窓の室内側に木の額縁、室内窓は木の枠、腰壁の天端に木の笠木。
   * 白い塗り壁 × オークのご提案（事例02）は、サッシを見せずに木の額縁で外を切り取り、腰壁には木の笠木が載る
   */
  woodTrim?: boolean;
  /** 最上階の外壁の高さ（床から、mm） */
  topWallHeight?: number;
  /** 輪切り（模型）: 指定階を床から height (m) の高さで水平に切り、上の階・天井・屋根は作らない */
  cut?: { level: number; height?: number };
  /** 断面: 任意の切断面（鉛直の面など）。cut より優先 */
  clip?: ClipPlane;
  /**
   * アクセントの壁の手掛かり（mm）: テレビを置く位置。LDK・居間のアクセントは 1 室 1 面で、テレビの壁を先に選ぶ
   * （furniture の accentHintsOf）。省略時は、いちばん長い開口の無い室内壁
   */
  accentHints?: { level: number; x: number; y: number }[];
}

/** 庇の下の面（軒天）の材料の鍵。内装の木と同じ色の板（materials.ts） */
export const CANOPY_SOFFIT_KEY = 'ext.canopy:soffit';
/** ポーチの天井の材料の鍵。内装の木と同じ色の板（materials.ts） */
export const PORCH_SOFFIT_KEY = 'ext.soffit:porch';

/** 輪切りの切断高さの既定（床から、m）。腰窓の下端より少し上で、キッチンや家具の形が残る高さ */
export const CUT_HEIGHT = 1.35;
/** 建具など別部品の MeshBuilder にも同じ切断面を掛ける */
let partClip: ClipPlane | null = null;
/** 木の見切り（BuildOptions.woodTrim）。buildBuilding の始めに決める */
let woodTrim = false;
/** 部品の局所座標（原点 origin・Y 軸まわり yaw）に切断面を変換する */
function localClip(origin: THREE.Vector3, yaw: number): ClipPlane | null {
  if (!partClip) return null;
  const n = partClip.n.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
  return { n, d: partClip.d - partClip.n.dot(origin), capKey: partClip.capKey };
}

export interface RoomInfo {
  room: Room;
  floor: Floor;
  /** ワールド座標の多角形 (x,z) */
  poly: THREE.Vector2[];
  center: THREE.Vector3;
  floorY: number;
}

export interface BuildingMeta {
  bbox: THREE.Box3;
  rooms: RoomInfo[];
  entrance?: { pos: THREE.Vector3; outward: THREE.Vector3; width: number; level: number; openingId: string };
  wallTop: number[];
  /** 1 階の車の口（シャッター・前面が開いた車庫の間口）。前に木を植えない */
  carGates?: { a: THREE.Vector3; b: THREE.Vector3 }[];
  /** 地下階の形と、外に開く所（地面との取り合いに使う。地下が無ければ null。core/basement.ts） */
  basement?: BasementShape | null;
  /** 開いた扉の位置（カメラの干渉判定用） */
  doorLeaves: { a: THREE.Vector3; b: THREE.Vector3 }[];
  /** 開閉できる扉（独立した部品として表示側で動かす） */
  doors: DoorInfo[];
  /** 各階の外形（ワールド） */
  outlines: { level: number; y: number; polys: THREE.Vector2[][] }[];
  topY: number;
  /** 窓の障子 1 枚ごと（立面図の建具記号用）: ガラス面の 4 隅（ワールド）と、開く窓なら記号の三角（丁番側の中点が頂点） */
  sashes: SashInfo[];
  /** 天井のダウンライトのまとまり（3 灯一列・1 灯）の中心。夕景・夜の下向きの光を、見えている器具の位置に置く */
  downlights: { pos: THREE.Vector3; roomId: string; lamps: number }[];
  /** 図面から読んで立てた外の土間・段・スロープ（exteriorSteps3d.ts）。外構・植栽・アプローチはこれをよける／ここから始める */
  steps?: StepSolid[];
  /** 高低差・地下のある家の段の足元（core/stepGround.ts）。外構は、足元の平らな所と道路までの通路をここから作る */
  stepPlan?: StepPlan | null;
}

export interface SashInfo {
  level: number;
  openingId: string;
  /** 'fix' = はめ殺し、'side' = 縦すべり出し、'top' = 横すべり出し */
  kind: 'fix' | 'side' | 'top';
  /** ガラス面の外向き法線 */
  outN: THREE.Vector3;
  corners: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** 開く窓の記号: 丁番側の辺の中点（頂点）と、反対側の辺の両端 */
  tri?: { apex: THREE.Vector3; a: THREE.Vector3; b: THREE.Vector3 };
}

/**
 * 扉 1 枚。扉の板は局所座標（原点 = ヒンジ／引戸の閉位置、+X = 閉じた状態で板が伸びる向き）で作り、
 * 表示側で Group に入れて回転（開き戸）または平行移動（引戸）させる。
 */
export interface DoorInfo {
  /** 開口の ID */
  id: string;
  /** swing: 開き戸（回転）、slide: 引戸（平行移動）、roll: 巻き取りシャッター（上端を原点に縦に縮む） */
  kind: 'swing' | 'slide' | 'roll';
  level: number;
  /** Group の位置（床の高さ 0。板の高さは局所座標に含む） */
  origin: THREE.Vector3;
  /** 閉じた状態の Group の Y 回転 */
  yaw0: number;
  /** 開き戸: 全開時の回転（符号付き、ラジアン）。引戸: 0 */
  openAngle: number;
  /** 引戸: 全開時の移動方向と距離 */
  slideDir: THREE.Vector3;
  slideDist: number;
  /**
   * 通常表示（3D・パース）での開き具合 0〜1。室内の戸は閉じて見せる（御社の提案パースは、壁と同色のハイドアを閉じた状態で描く。
   * 以前は開き戸を 80° 開けていて、廊下やホールのパースに開いた戸の板が何枚も立って見えていた）。クリック・ルームツアーで開く
   */
  staticOpen: number;
  /** 輪切り模型（上から見る）で見せる開き具合 0〜1（間取りのつながりが分かるように少し開ける） */
  cutOpen: number;
  mb: MeshBuilder;
  /**
   * 閉じた板が原点から +X へ伸びる幅（閉じた戸が視線をふさぐ範囲）。
   * 板が何枚もある戸（両開き・親子・折れ戸。同じ id の部品が並ぶ）のうち、折れ戸は吊元のある板に片側の幅をまとめ、ほかの板は 0
   */
  width: number;
}

const up = new THREE.Vector3(0, 1, 0);

/** 家の外の区画（バルコニー・ポーチ・中庭・外構・後付け／離れのガレージ）。面する壁は外壁の仕上げ */
function outdoorRoom(r: Room | null): boolean {
  return !!r && (r.type === 'balcony' || r.type === 'porch' || isExteriorWorks(r.type) || isSeparateGarage(r));
}

/** 家と別に建つ小さな建物（後付け・離れのガレージ・物置）の高さ（地面から、m）。GAW ガレージは H3000 */
export const GARAGE_HEIGHT = 3.0;
export const SHED_HEIGHT = 2.2;
/** 壁（両端と中点）から階の外形までの最短距離 (mm)。外形の中に入っていれば 0 */
function distToOutlineMm(f: Floor, w: Wall): number {
  const loops = f.outline.filter((l) => l.length >= 3);
  if (!loops.length) return 0;
  let d = Infinity;
  for (const p of [w.a, w.b, { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 }]) {
    if (loops.some((l) => pointInPolygon(p, l))) return 0;
    for (const l of loops)
      for (let i = 0; i < l.length; i++) {
        const a = l[i];
        const b = l[(i + 1) % l.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        d = Math.min(d, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
      }
  }
  return d;
}

function annexHeight(r: Room | null): number | null {
  if (!r) return null;
  if (isSeparateGarage(r)) return GARAGE_HEIGHT;
  if (r.type === 'shed') return SHED_HEIGHT;
  return null;
}

export { wallTopOf };

function roomAt(f: Floor, x: number, y: number): Room | null {
  for (const r of f.rooms) if (pointInPolygon({ x, y }, r.polygon)) return r;
  return null;
}

/** その階の屋根のうち、図面に線で描かれていて、玄関の前まで掛かるもの（この下には、標準の庇を重ねない） */
function drawnRoofsOf(model: BuildingModel, f: Floor): { x: number; y: number }[][] {
  if ((globalThis as { __NO_ROOF_CANOPY?: boolean }).__NO_ROOF_CANOPY) return [];
  return (model.roofPatches ?? []).filter((p) => p.level === f.level && p.source === 'plan' && (p.loop?.length ?? 0) >= 3).map((p) => p.loop!);
}
/** この階より上の階の外形（玄関の庇が要るかの判定: 上階・下屋の下なら庇は要らない） */
function upperOutlinesOf(model: BuildingModel, f: Floor): { x: number; y: number }[][] {
  return model.floors.filter((x) => x.level > f.level).flatMap((x) => x.outline.filter((l) => l.length >= 3 && !isHoleLoop(l, x.outline)));
}

/** 玄関の土間の下がり（m）: 上がり框の段差 */
export const DOMA_DROP = DOMA_DROP_MM * MM;

/**
 * 床の段差の縁（上がり框・小上がりの框・ダウンリビングの段）: この部屋の縁のうち、床の高さが違う部屋と接する辺に、
 * 低い側へ 120 の木の蹴込み（高さ = 段差）と、高い側の床を 30mm 持ち出す天端（框）を付ける。壁の中に隠れる所はそのまま埋め、戸・開口の所で段として見える。
 * 玄関の土間（−180）とホールの境は従来の上がり框と同じ
 */
function buildStepEdges(mb: MeshBuilder, f: Floor, room: Room, fl: number) {
  const here = roomFloorOffsetMm(room);
  const P = room.polygon;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 300) continue;
    const ux = (b.x - a.x) / L;
    const uy = (b.y - a.y) / L;
    const nx = -uy;
    const ny = ux;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // この部屋の側（内側）と、向こう側の部屋
    const inSide = pointInPolygon({ x: m.x + nx * 200, y: m.y + ny * 200 }, P) ? 1 : -1;
    const other = roomAt(f, m.x - nx * inSide * 250, m.y - ny * inSide * 250);
    if (!other || other === room || outdoorRoom(other) || other.type === 'void' || isBuiltinGarage(other)) continue;
    const there = roomFloorOffsetMm(other);
    const diff = here - there;
    if (Math.abs(diff) < 20) continue;
    // 両方に段差があるときは高い側の部屋から描く（同じ縁を二重に描かない）
    if (there !== 0 && here < there) continue;
    const lowSide = diff > 0 ? -inSide : inSide;
    const yLow = fl + Math.min(here, there) * MM;
    const hgt = Math.abs(diff) * MM;
    const dir = V(ux, 0, uy);
    // 壁が立っている区間の框は壁の中に隠れるので描かない。戸・開口の区間（出入口）と、壁の無い縁（開けた小上がり）だけ
    for (const [t0, t1] of openRuns(f, a, ux, uy, L)) {
      const len = t1 - t0;
      if (len < 150) continue;
      const mx = a.x + ux * (t0 + t1) / 2;
      const my = a.y + uy * (t0 + t1) / 2;
      const c = V((mx + nx * lowSide * 60) * MM, yLow, (my + ny * lowSide * 60) * MM);
      mb.box('f.wood', c, dir, len * MM, hgt, 0.12);
      const top = V((mx + nx * lowSide * 75) * MM, yLow + hgt - 0.03, (my + ny * lowSide * 75) * MM);
      mb.box('f.wood', top, dir, len * MM, 0.03, 0.15);
    }
  }
}

/**
 * 部屋の縁（a から向き (ux, uy) に長さ L）のうち、壁に隠れない区間 [t0, t1]（mm）。
 * 縁に重なる壁の区間を引き、その壁の戸・引戸・開口・玄関戸の区間は戻す（出入口には框が見える）
 */
export function openRuns(f: Floor, a: Vec2, ux: number, uy: number, L: number): [number, number][] {
  const subtract = (spans: [number, number][], s0: number, s1: number): [number, number][] => {
    const out: [number, number][] = [];
    for (const [p0, p1] of spans) {
      if (s1 <= p0 || s0 >= p1) out.push([p0, p1]);
      else {
        if (s0 > p0) out.push([p0, s0]);
        if (s1 < p1) out.push([s1, p1]);
      }
    }
    return out;
  };
  const along = (p: Vec2) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const off = (p: Vec2) => Math.abs(-(p.x - a.x) * uy + (p.y - a.y) * ux);
  let open: [number, number][] = [[0, L]];
  for (const w of f.walls) {
    if (off(w.a) > 120 || off(w.b) > 120) continue;
    const wa = along(w.a);
    const wb = along(w.b);
    const t0 = Math.max(0, Math.min(wa, wb));
    const t1 = Math.min(L, Math.max(wa, wb));
    if (t1 - t0 < 50) continue;
    let covered: [number, number][] = [[t0, t1]];
    const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    for (const o of f.openings) {
      if (o.wallId !== w.id || o.kind === 'window' || o.kind === 'shutter') continue;
      const p0 = wa + ((wb - wa) * o.t0) / wl;
      const p1 = wa + ((wb - wa) * o.t1) / wl;
      covered = subtract(covered, Math.min(p0, p1), Math.max(p0, p1));
    }
    for (const [c0, c1] of covered) open = subtract(open, c0, c1);
  }
  return open;
}

/** ビルトインガレージの土間の高さ（GL+40。家の床 FL ではない） */
export const GARAGE_FLOOR_Y = 0.04;
/** 地下階の外壁の仕上げ（コンクリート打放し。外壁より一段暗いグレーの基壇） */
const BASEMENT_WALL_KEY = 'ext.basement';
/** 家の中に組み込まれたガレージ（床は土間、車の口には段差を作らない） */
export function isBuiltinGarage(r: Room | null | undefined): boolean {
  return !!r && r.type === 'garage' && !isSeparateGarage(r);
}

/** 1 階の車の口（シャッターと、前面が開いた車庫の間口。m の線分）。基礎・水切りをここで切り、前に木を植えない */
function shutterGaps(f: Floor): { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3 }[] {
  const out: { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  for (const o of f.openings) {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w || (o.kind !== 'shutter' && !isOpenGarageFront(f, w, o))) continue;
    const A = V(w.a.x * MM, 0, w.a.y * MM);
    const B = V(w.b.x * MM, 0, w.b.y * MM);
    const dir = new THREE.Vector3().subVectors(B, A).normalize();
    out.push({ a: A.clone().addScaledVector(dir, o.t0 * MM), b: A.clone().addScaledVector(dir, o.t1 * MM), dir });
  }
  return out;
}

/** 線分 A→B（m）のうち、車の口に沿わない区間（0〜1）。床の小口が、開いた間口を横切る桟に見えないように抜く */
function outsideGates(A: THREE.Vector3, B: THREE.Vector3, gates: ReturnType<typeof shutterGaps>): [number, number][] {
  const L = A.distanceTo(B);
  if (L < 0.01) return [[0, 1]];
  const dir = B.clone().sub(A).divideScalar(L);
  let runs: [number, number][] = [[0, 1]];
  for (const g of gates) {
    if (Math.abs(g.dir.dot(dir)) < 0.95 || g.a.clone().sub(A).cross(dir).length() > 0.3) continue;
    const t = [g.a, g.b].map((q) => q.clone().sub(A).dot(dir) / L).sort((p, q) => p - q);
    runs = runs.flatMap(([p, q]): [number, number][] => [[p, Math.min(q, t[0])], [Math.max(p, t[1]), q]]).filter(([p, q]) => q - p > 1e-4);
  }
  return runs;
}

/** 斜め・曲線の辺のある吹抜か（床・天井を、帯の近似ではなく形どおりに抜く） */
const isCurvedVoid = (r: Room) => r.type === 'void' && r.polygon.length >= 3 && !isRectilinear(r.polygon, 2);

/**
 * 形どおりに抜く穴: 斜め・曲線の辺のある吹抜の形そのもの（polys）と、それ以外の穴（階段・四角い吹抜。rects）。
 * 丸い角の吹抜を 40mm の帯で近似して抜くと、下から見上げた天井の切り口と床の小口が、のこぎりの歯のようにギザギザに見える（事例36）
 */
interface ExactVoids {
  rects: Rect[];
  polys: Vec2[][];
  /** 縁に幕板を張る穴（吹抜・階段）の長方形。rects に中庭・土間など「幕板を張らない穴」を足したときに、元の分を入れる */
  faceRects?: Rect[];
}
/** この階の床に穴をあける、斜めに振れた階段（下の階から昇ってくるもの） */
function tiltedStairsUnder(model: BuildingModel, f: Floor): Stair[] {
  const below = model.floors[model.floors.indexOf(f) - 1];
  return below ? stairPlanOf(model).stairs.filter((p) => p.level === below.level && p.stair.tilt).map((p) => p.stair) : [];
}
function exactVoidsFor(model: BuildingModel, f: Floor): ExactVoids | undefined {
  const polys = [...f.rooms.filter(isCurvedVoid).map((r) => r.polygon), ...tiltedStairsUnder(model, f).map((s) => stairQuad(s))];
  return polys.length ? { rects: stairVoidsFor(model, f, true), polys } : undefined;
}

/** 多角形の範囲に、斜め・曲線の吹抜が掛かるなら、形どおりに引いた残り（台形の集まり）。掛からなければ null（長方形で分ける今までの道） */
function exactPieces(polyMm: Vec2[], exact: ExactVoids | undefined): Vec2[][] | null {
  if (!exact) return null;
  const bb = bboxOf(polyMm);
  const hit = exact.polys.some((h) => {
    const hb = bboxOf(h);
    return Math.min(bb.maxX, hb.maxX) - Math.max(bb.minX, hb.minX) > 1 && Math.min(bb.maxY, hb.maxY) - Math.max(bb.minY, hb.minY) > 1;
  });
  if (!hit) return null;
  const toPoly = (r: Rect): Vec2[] => [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }];
  return polygonMinusPolygons(polyMm, [...exact.polys, ...exact.rects.map(toPoly)]);
}

/**
 * 立てた階段の列を横切る、階段の下の部屋の間仕切りを止める高さ（その階の床から mm。core/stairPlan の wallsUnderStair）。
 * buildBuilding の初めに、その回のモデルの壁で作り直す（`__NO_STAIR_SOFFIT` で空）
 */
let underStairWallTop = new Map<Wall, number>();
function underStairWallTops(model: BuildingModel): Map<Wall, number> {
  const out = new Map<Wall, number>();
  if ((globalThis as { __NO_STAIR_SOFFIT?: boolean }).__NO_STAIR_SOFFIT) return out;
  for (const p of stairPlanOf(model).stairs) {
    const i = model.floors.findIndex((f) => f.level === p.level);
    const lo = model.floors[i];
    const up = model.floors[i + 1];
    if (!lo || !up) continue;
    // 戸・窓のある壁は止めない（開口の上が欠ける）
    for (const [w, top] of wallsUnderStair(p, lo, up.elevation - lo.elevation)) if (!lo.openings.some((o) => o.wallId === w.id)) out.set(w, Math.min(top, out.get(w) ?? Infinity));
  }
  return out;
}

/**
 * 3D で立てる階段の計画（core/stairPlan.ts）。毎回モデルから求める: モデルは方眼の編集でその場で書き換わるので、覚えておくと古い形で立つ
 * （階段は 1 棟に数本で、求めるのは軽い）
 */
export function stairPlanOf(model: BuildingModel): StairPlan {
  return planStairs(model);
}

/** 上下階の階段（上階の床に穴をあける）。skipCurved = 斜め・曲線の吹抜を入れない（形どおりに抜く側で扱う） */
export function stairVoidsFor(model: BuildingModel, f: Floor, skipCurved = false): Rect[] {
  const idx = model.floors.indexOf(f);
  const below = model.floors[idx - 1];
  const out: Rect[] = [];
  // 開口は、下の階から実際に立てる階段の形（stairFootprint）だけ。かね折れ階段は L 字の範囲（矩形いっぱいに穴をあけると、角の所の床まで抜ける）。
  // 以前は「下の階の昇る階段」と「相手の無い上の階の降りる階段」の範囲を別々に抜いていたので、上下で読みの違う家は、
  // 階段の無い所まで床が抜けたり、立てていない階段の穴だけがあいたりしていた
  if (below) for (const p of stairPlanOf(model).stairs) if (p.level === below.level && !p.stair.tilt) out.push(...stairFootprint(p.stair));
  if (!skipCurved) for (const s of tiltedStairsUnder(model, f)) out.push(...voidRects(stairQuad(s)));
  // 下の階の途中の高さの床の上（core/midLevels.ts）
  out.push(...midHoles(model, f));
  // 吹抜: 形どおりに抜く（L 字・角の丸い吹抜を外接の四角で抜くと、吹抜の脇の廊下の床と、その下の天井まで欠ける。事例36 2 階）
  for (const r of f.rooms) if (r.type === 'void' && !(skipCurved && isCurvedVoid(r))) out.push(...voidRects(r.polygon));
  return out;
}

/**
 * 吹抜の形を、床・天井の穴に使う長方形の集まりにする。
 *  - 長方形・L 字など軸に平行な形: そのまま分ける（形どおり）
 *  - 斜めの辺・丸い角のある形: 横の帯に分ける。両脇が鉛直な範囲は 1 枚、斜め・曲線の範囲は 40mm ごとの帯で近似する
 */
export function voidRects(poly: Vec2[]): Rect[] {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const bbox: Rect = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  if (poly.length < 3) return [];
  if (isRectilinear(poly, 2)) {
    const rects = polygonToRects([poly], 3);
    return rects.length ? rects : [bbox];
  }
  // 帯の境: 頂点の高さと、斜めの辺が通る範囲の 40mm 刻み
  const STEP = 40;
  const cuts = new Set<number>([bbox.minY, bbox.maxY]);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    cuts.add(a.y);
    if (Math.abs(a.x - b.x) < 2 || Math.abs(a.y - b.y) < 2) continue;
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    for (let y = lo + STEP; y < hi - 1; y += STEP) cuts.add(Math.round(y));
  }
  const levels = [...cuts].sort((p, q) => p - q).filter((y, i, arr) => i === 0 || y - arr[i - 1] > 1);
  const out: Rect[] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const y0 = levels[k];
    const y1 = levels[k + 1];
    const ym = (y0 + y1) / 2;
    // 帯の中ほどの高さで多角形を横切る区間
    const cross: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (a.y > ym !== b.y > ym) cross.push(a.x + ((b.x - a.x) * (ym - a.y)) / (b.y - a.y));
    }
    cross.sort((p, q) => p - q);
    for (let c = 0; c + 1 < cross.length; c += 2) {
      const x0 = Math.round(cross[c]);
      const x1 = Math.round(cross[c + 1]);
      if (x1 - x0 < 20) continue;
      // 同じ幅で上の帯から続くなら 1 枚にまとめる
      const prev = out.find((r) => Math.abs(r.maxY - y0) < 1 && Math.abs(r.minX - x0) < 2 && Math.abs(r.maxX - x1) < 2);
      if (prev) prev.maxY = y1;
      else out.push({ minX: x0, maxX: x1, minY: y0, maxY: y1 });
    }
  }
  return out.length ? out : [bbox];
}

/**
 * 上下階の外壁の面を揃える（図面の読み取りで芯が数 cm ずれると、外壁に段差の帯ができるため）。
 * 上階の外壁が、下階の外壁とほぼ同じ線（面のずれ 18cm 以内・平行・重なりあり）にあれば、外面を下階に合わせて平行移動する。
 * その線上にある他の壁の端点も一緒に動かし、開口の位置は壁の始点の移動分だけ補正する。
 */
/**
 * 間仕切り壁の端が外壁の中まで食い込み、外壁の外の面のすぐ裏まで来ていると、外から見て細い縦の点線が透ける。
 * 外壁に突き当たる間仕切り壁の端は、外壁の芯（壁の中央）で止める
 */
export function trimInteriorEnds(model: BuildingModel): BuildingModel {
  const floors = model.floors.map((f) => {
    const ext = f.walls.filter((w) => w.exterior);
    const walls = f.walls.map((w) => {
      if (w.exterior) return w;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) return w;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      let { a, b } = w;
      for (const v of ext) {
        const vl = Math.hypot(v.b.x - v.a.x, v.b.y - v.a.y);
        if (vl < 1) continue;
        const vx = (v.b.x - v.a.x) / vl;
        const vy = (v.b.y - v.a.y) / vl;
        // ほぼ直交するものだけ
        if (Math.abs(ux * vx + uy * vy) > 0.2) continue;
        const nx = -vy;
        const ny = vx;
        for (const end of ['a', 'b'] as const) {
          const e = end === 'a' ? a : b;
          const along = (e.x - v.a.x) * vx + (e.y - v.a.y) * vy;
          if (along < -v.thickness || along > vl + v.thickness) continue;
          const off = (e.x - v.a.x) * nx + (e.y - v.a.y) * ny; // 外壁の芯からの距離（符号付き）
          // 外の面から少し（30mm まで）飛び出した端も戻す（数 mm 出ただけで、外の面に間仕切りの小口が帯になって出ていた）
          if (Math.abs(off) > v.thickness / 2 + 30 || Math.abs(off) < 1) continue;
          // 壁の向きに沿って、外壁の芯まで戻す
          const dirDot = ux * nx + uy * ny;
          if (Math.abs(dirDot) < 0.5) continue;
          const back = off / dirDot;
          const p = { x: e.x - ux * back, y: e.y - uy * back };
          if (end === 'a') {
            a = p;
          } else b = p;
        }
      }
      if (a === w.a && b === w.b) return w;
      return { ...w, a, b };
    });
    // 開口の位置は始点からの距離なので、始点が動いた壁はずらす
    const openings = f.openings.map((o) => {
      const w0 = f.walls.find((x) => x.id === o.wallId);
      const w1 = walls.find((x) => x.id === o.wallId);
      if (!w0 || !w1 || w0 === w1 || (w0.a.x === w1.a.x && w0.a.y === w1.a.y)) return o;
      const L = Math.hypot(w0.b.x - w0.a.x, w0.b.y - w0.a.y) || 1;
      const d = ((w1.a.x - w0.a.x) * (w0.b.x - w0.a.x) + (w1.a.y - w0.a.y) * (w0.b.y - w0.a.y)) / L;
      return { ...o, t0: o.t0 - d, t1: o.t1 - d };
    });
    return { ...f, walls, openings };
  });
  return { ...model, floors };
}

export function alignUpperWalls(model: BuildingModel): BuildingModel {
  const floors = model.floors.map((f) => ({ ...f, walls: f.walls.map((w) => ({ ...w, a: { ...w.a }, b: { ...w.b } })), openings: f.openings.map((o) => ({ ...o })), outline: f.outline.map((l) => l.map((p) => ({ ...p }))) }));
  for (let i = 1; i < floors.length; i++) {
    const up = floors[i];
    const low = floors[i - 1].walls.filter((w) => w.exterior);
    for (const w of up.walls) {
      if (!w.exterior || w.outsideSign == null) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 300) continue;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const nx = -uy * w.outsideSign;
      const ny = ux * w.outsideSign;
      const face = (w.a.x + w.b.x) / 2 * nx + (w.a.y + w.b.y) / 2 * ny + w.thickness / 2;
      let best: number | null = null;
      let bestOv = 0;
      // すでに面がそろっている下階の外壁との重なり（下階の壁に段があり、上階の壁がその片方とそろっているとき）
      let flushOv = 0;
      for (const q of low) {
        const ql = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
        if (ql < 300 || q.outsideSign == null) continue;
        const qx = (q.b.x - q.a.x) / ql;
        const qy = (q.b.y - q.a.y) / ql;
        if (Math.abs(qx * uy - qy * ux) > 0.02) continue;
        const qnx = -qy * q.outsideSign;
        const qny = qx * q.outsideSign;
        if (qnx * nx + qny * ny < 0.9) continue;
        // 重なり
        const t = (p: { x: number; y: number }) => p.x * ux + p.y * uy;
        const ov = Math.min(Math.max(t(w.a), t(w.b)), Math.max(t(q.a), t(q.b))) - Math.max(Math.min(t(w.a), t(w.b)), Math.min(t(q.a), t(q.b)));
        if (ov < 300) continue;
        const qface = (q.a.x + q.b.x) / 2 * nx + (q.a.y + q.b.y) / 2 * ny + q.thickness / 2;
        const d = qface - face;
        if (Math.abs(d) < 3) flushOv = Math.max(flushOv, ov);
        if (Math.abs(d) < 3 || Math.abs(d) > 180) continue;
        if (best == null || Math.abs(d) < Math.abs(best)) {
          best = d;
          bestOv = ov;
        }
      }
      if (best == null) continue;
      // 下階の外壁に段があって、上階の壁がその長い方とすでにそろっているなら動かさない
      // （短い方へ寄せると、そろっていた側が 10cm ほどはね出し、取り付く斜めの壁との間にすき間が開いていた）
      if (flushOv >= bestOv) continue;
      const dx = nx * best;
      const dy = ny * best;
      // 旧い線の上にある端点（この壁と、ここに取り付く壁）を同じだけ動かす。
      // 旧い線は動かす前の始点で覚えておく（この壁を先に動かすと、あとの壁の端が「旧い線の上」に見えなくなり、付いて来ない）
      const a0 = { x: w.a.x, y: w.a.y };
      const onLine = (p: { x: number; y: number }) => {
        const rx = p.x - a0.x;
        const ry = p.y - a0.y;
        const along = rx * ux + ry * uy;
        const off = Math.abs(rx * -uy + ry * ux);
        return off < w.thickness / 2 + 30 && along > -w.thickness && along < L + w.thickness;
      };
      // 外形線（床スラブ・屋根の元）のうち、外壁の外面の線上にある点も動かす
      const onFace = (p: { x: number; y: number }) => {
        const rx = p.x - w.a.x;
        const ry = p.y - w.a.y;
        const along = rx * ux + ry * uy;
        const off = rx * nx + ry * ny;
        return Math.abs(off - w.thickness / 2) < 40 || Math.abs(off) < 40 ? along > -w.thickness - 50 && along < L + w.thickness + 50 : false;
      };
      for (const loop of up.outline) for (const p of loop) if (onFace(p)) {
        p.x += dx;
        p.y += dy;
      }
      for (const o of up.walls) {
        const moveA = o === w || onLine(o.a);
        const moveB = o === w || onLine(o.b);
        if (!moveA && !moveB) continue;
        if (moveA && o !== w) {
          const ol = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y) || 1;
          const shiftT = (dx * (o.b.x - o.a.x) + dy * (o.b.y - o.a.y)) / ol;
          for (const op of up.openings) if (op.wallId === o.id) {
            op.t0 -= shiftT;
            op.t1 -= shiftT;
          }
        }
        if (moveA) {
          o.a.x += dx;
          o.a.y += dy;
        }
        if (moveB) {
          o.b.x += dx;
          o.b.y += dy;
        }
      }
    }
  }
  return { ...model, floors };
}

/** 部屋ごとの天井高 (mm)。無ければ階の天井高 */
export const roomCeilingMm = (f: Floor, r: Room): number => r.ceilingHeight ?? f.ceilingHeight;
/** 3D に立てている家の、階のすぐ上の階（builtCeilingMm が見る） */
const upperFloorOf = new WeakMap<Floor, Floor | null>();
/**
 * 3D に張れる天井の高さ (mm): 図面の天井高が階高より高い部屋（吹抜・高天井）は、上に部屋が載る所では階の天井高、
 * 屋根の下では軒の高さまで。そのまま立てると、間仕切りが上の階の部屋の中や屋根の上に出る。
 * globalThis.__NO_CEILING_CAP = true で元の動き
 */
function builtCeilingMm(f: Floor, r: Room, p: Vec2): number {
  const c = roomCeilingMm(f, r);
  if (c <= f.height - 100 || !upperFloorOf.has(f) || (globalThis as { __NO_CEILING_CAP?: boolean }).__NO_CEILING_CAP) return c;
  const up = upperFloorOf.get(f);
  const over = up?.rooms.find((q) => pointInPolygon(p, q.polygon));
  if (over?.type === 'void') return Math.min(c, f.height + up!.ceilingHeight);
  return over ? Math.min(f.ceilingHeight, c) : Math.min(c, f.height);
}
/** 内壁の高さ (mm): 壁の両側の部屋の天井高の高い方（部屋が無ければ階の天井高） */
export function wallCeilingMm(f: Floor, w: Wall): number {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const nx = -(w.b.y - w.a.y) / L;
  const ny = (w.b.x - w.a.x) / L;
  // 個別の天井高がある部屋に接していなければ、階の天井高のまま
  if (!f.rooms.some((r) => r.ceilingHeight)) return f.ceilingHeight;
  const old = !!(globalThis as { __NO_WALL_HIGH_SIDE?: boolean }).__NO_WALL_HIGH_SIDE;
  // 長い壁はいくつもの部屋に接するので、半間ごとに見る。天井高を決めていない側は階の天井高として数える
  // （数えないと、隣の部屋の天井だけ下げたときに壁まで低くなり、高い側の部屋で天井との間にすき間があく）
  const n = old ? 1 : Math.max(1, Math.ceil(L / 455));
  let best = 0;
  for (let i = 0; i < n; i++) {
    const k = (i + 0.5) / n;
    const mx = w.a.x + (w.b.x - w.a.x) * k;
    const my = w.a.y + (w.b.y - w.a.y) * k;
    for (const sg of [1, -1]) {
      const p = { x: mx + nx * sg * (w.thickness / 2 + 100), y: my + ny * sg * (w.thickness / 2 + 100) };
      const r = f.rooms.find((q) => pointInPolygon(p, q.polygon));
      if (r && (r.ceilingHeight || !old)) best = Math.max(best, builtCeilingMm(f, r, p));
    }
  }
  return best || f.ceilingHeight;
}

/**
 * 3D に立てる形のモデル（buildBuilding が最初に通す直し。accentRoomIdsOf・外壁の角の点検 auditCorners も同じ形で数える）:
 * 壁の中の柱を外す・上階の外壁の面を下階にそろえる・間仕切りの端を外壁の芯で止める・角と継ぎ目を閉じ直す・中庭を空に開く。
 * 外形の角のすき間の検査（core/cornerGaps.ts）も、読み取ったままではなくこの形で数える
 */
export function modelForBuild(model: BuildingModel): BuildingModel {
  // R 壁: 重なり合う短い壁の集まりを、円の上の弦に並べ直す（読み込みでも並べ直すが、前に保存した図面のために 3D でも）
  // 壁の中の柱（短い壁として読んだ □ の記号）は外す。建具の無い開口の端に掛かる柱は、壁を柱の先まで延ばして面を揃える
  const arcFloors = model.floors.map((f) => absorbStubWalls(withSmoothArcWalls(f)));
  if (arcFloors.some((f, i) => f !== model.floors[i])) model = { ...model, floors: arcFloors };
  // 中庭は空に開く: 中庭の真上の「部屋ではない区画」を外し、外形から切り取る（床・天井・屋根がまとめて無くなる。core/courtyard.ts）。
  // 中庭の覚え（courtInfo）は階の形ごとに持つので、角の閉じ直しで階を作り直したあと、最後にかける
  return openCourtyards(closeCorners(trimInteriorEnds(alignUpperWalls(model))));
}

/** 角・継ぎ目の閉じ直し（前に保存した図面・上で面をそろえて動かした壁のために 3D でも）と、小口を張るかどうかの決め直し */
function closeCorners(model: BuildingModel): BuildingModel {
  if ((globalThis as { __NO_CORNER_CLOSE?: boolean }).__NO_CORNER_CLOSE) return model;
  const closed = model.floors.map((f) => sealWallEnds(closeSlantCorners(closeWallCorners(f))));
  if (!closed.some((f, i) => f !== model.floors[i])) return model;
  // 手で足した庇の位置も壁の a 点からの距離なので、a 側を延ばした壁のぶん送る（開口は closeWallCorners が送る）
  const before = model.floors;
  const canopies = model.canopies?.map((c) => {
    const i = before.findIndex((f) => f.level === c.level);
    const d = i < 0 ? 0 : startShift(before[i].walls.find((w) => w.id === c.wallId), closed[i].walls.find((w) => w.id === c.wallId));
    return Math.abs(d) > 0.01 ? { ...c, t0: c.t0 + d, t1: c.t1 + d } : c;
  });
  return { ...model, floors: closed, ...(canopies ? { canopies } : {}) };
}

/**
 * 図面の柱の印（壁の厚みほどの短い線分）が外壁の外に少し出ている壁。3D では省く（外観に細い柱が飛び出して見える）
 */
function outlineStub(f: Floor, w: Wall): boolean {
  // R 壁の弦は短くても壁の一部（ここで落とすと、外壁の R の所に穴が開く）
  if (isArcChord(w)) return false;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L > Math.max(160, w.thickness * 1.6) || !f.outline.length) return false;
  const m = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
  if (f.outline.some((l) => pointInPolygon(m, l))) return false;
  let d = Infinity;
  for (const l of f.outline)
    for (let i = 0; i < l.length; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      const u = Math.max(0, Math.min(1, ((m.x - a.x) * dx + (m.y - a.y) * dy) / L2));
      d = Math.min(d, Math.hypot(m.x - a.x - dx * u, m.y - a.y - dy * u));
    }
  return d < 200;
}

export function buildBuilding(model: BuildingModel, opts: BuildOptions): { mb: MeshBuilder; meta: BuildingMeta } {
  // 図面に描かれた外の土間・段・スロープ（あれば、標準のポーチ・踏み段は作らない）
  const drawnSteps = drawnStepsOf(model);
  const input = model;
  model = modelForBuild(model);
  underStairWallTop = underStairWallTops(model);
  model.floors.forEach((f, i) => upperFloorOf.set(f, model.floors[i + 1] ?? null));
  const mb = new MeshBuilder();
  const meta: BuildingMeta = { bbox: new THREE.Box3(), rooms: [], wallTop: [], outlines: [], topY: 0, doorLeaves: [], doors: [], sashes: [], downlights: [] };
  const ext = opts.exterior;
  const spec = opts.spec ?? BUILDER_SPECS[0];
  const cutF = opts.cut ? model.floors.find((f) => f.level === opts.cut!.level) : undefined;
  mb.clip = opts.clip ?? (cutF ? topClip(cutF.elevation * MM + (opts.cut!.height ?? CUT_HEIGHT)) : null);
  partClip = mb.clip;
  woodTrim = !!opts.woodTrim;
  const entranceWalls = new Set<string>();
  // 玄関のある壁と、その上階の同じ位置の壁（縦のアクセント帯）
  const entranceRanges: { a: THREE.Vector2; b: THREE.Vector2 }[] = [];
  for (const f of model.floors)
    for (const o of f.openings)
      if (o.kind === 'entrance') {
        const w = f.walls.find((w) => w.id === o.wallId);
        if (w) {
          entranceWalls.add(w.id);
          entranceRanges.push({ a: new THREE.Vector2(w.a.x, w.a.y), b: new THREE.Vector2(w.b.x, w.b.y) });
        }
      }

  meta.steps = drawnSteps;
  meta.stepPlan = drawnSteps.length ? slopedStepPlan(input) : null;
  buildStepSolids(mb, meta.steps, model);

  const decks = skipDecks(model);
  skipWalls = new Map();
  for (const f of model.floors) {
    // 輪切りでは切った階より上は作らない
    if (cutF && f.level > cutF.level) continue;
    const isTop = model.floors.indexOf(f) === model.floors.length - 1;
    const fl = f.elevation * MM;
    // 地下の外壁（コンクリート）は、1 階の外壁の下端（基礎の天端）で止める（1 階の外壁と同じ面で重ならない）
    const top = wallTopOf(model, f, opts) * MM - (isBasementLevel(f.level) ? 0.1 : 0);
    meta.wallTop.push(top);
    meta.outlines.push({ level: f.level, y: fl, polys: f.outline.map((l) => l.map((p) => new THREE.Vector2(p.x * MM, p.y * MM))) });
    for (const r of f.rooms) {
      const poly = r.polygon.map((p) => new THREE.Vector2(p.x * MM, p.y * MM));
      meta.rooms.push({ room: r, floor: f, poly, center: V(r.labelPos.x * MM, fl, r.labelPos.y * MM), floorY: fl });
      // スキップフロアは、その床の高さに立つ（カメラ・歩く・日当たり）
      if (deckOfRoom(decks, r, f)) {
        const ri = meta.rooms[meta.rooms.length - 1];
        ri.floorY = fl + r.floorOffset! * MM;
        ri.center.y = ri.floorY;
      }
    }

    // ---- 壁 ----
    const stub = (w: Wall) => outlineStub(f, w) || guardNubs.has(w.id);
    const pieces: { w: Wall; ops: Opening[]; shift?: Map<Opening, number> }[] = [];
    const cutFrom = new Map<Wall, Wall[]>();
    // 吹抜の縁の手すりは、壁ごと・辺ごとの区間を集めて、つながるものを 1 本にまとめてから作る
    beginGuards(f, spec);
    for (const w0 of f.walls) {
      if (stub(w0)) continue;
      // 仕様に合わせて開口の高さを調整（フルハイトドア・サッシ上端＝天井）
      const ops0 = f.openings
        .filter((o) => o.wallId === w0.id)
        .map((o) => clipHead({ ...o, ...effectiveOpening(o, f.ceilingHeight, spec) }, top * 1000 - f.elevation, w0))
        .sort((a, b) => a.t0 - b.t0);
      const first = pieces.length;
      pieces.push(
        ...splitAtVoid(f, w0, ops0)
          .flatMap((p) => splitAtBalcony(f, p.w, p.ops))
          .flatMap((p) => splitAtAccentRoom(f, p.w, p.ops))
          // 中庭（空に開いた範囲）に面する区間は外壁として立てる
          .flatMap((p) => splitWallAtCourt(f, p.w, p.ops))
          // スキップフロアの角で切り、壁の足元・頭と開口の高さを床に合わせる
          .flatMap((p) => {
            if (!decks.length) return [p];
            return splitAtSkip(model, decks, f, p.w, p.ops, (w) => wallCeilingMm(f, w)).map((q) => {
              if (q.mod) skipWalls.set(q.w, q.mod);
              return q;
            });
          }),
      );
      cutFrom.set(w0, pieces.slice(first).map((p) => p.w));
    }
    /** 壁 w の、点 p に近い側の端の区間（吹抜・バルコニー・中庭の所で切って立てた、最後の 1 切れ）の高さと仕上げ */
    const shellNear = (w: Wall, p: { x: number; y: number }) => {
      const gap = (q: Wall) => Math.min(Math.hypot(q.a.x - p.x, q.a.y - p.y), Math.hypot(q.b.x - p.x, q.b.y - p.y));
      const cut = cutFrom.get(w);
      return cut?.length ? wallShells.get(cut.reduce((m, q) => (gap(q) < gap(m) ? q : m))) : undefined;
    };
    const accentSides = accentFacesOf(f, pieces, (opts.accentHints ?? []).filter((h) => h.level === f.level), spec);
    for (const { w, ops, shift } of pieces) {
      // 壁ごとの指定（3D でクリックして決めた仕上げ）が最優先。無ければテイストの決まり（上階だけ・下階だけ・玄関の柱型）
      const accentHere =
        w.accent ??
        (!!ext.accent &&
          ((ext.accentRule === 'upper' && f.level >= 2) ||
            (ext.accentRule === 'lower' && f.level === 1) ||
            (ext.accentRule === 'entrance' && w.exterior && isEntranceColumn(w, entranceRanges))));
      const ground = groundRunsOverBasement(model, f, w);
      if (ground) groundRuns.set(w, ground);
      if (!(globalThis as { __NO_CARRY_WALLS?: boolean }).__NO_CARRY_WALLS && carriesUpperFloor(w, upperOutlinesOf(model, f))) carryingWalls.add(w);
      // 図面のニッチ（壁のくぼみ）。scene/niche3d.ts
      const niches = f.niches?.length ? nichesOn(f, w, ops) : [];
      const cuts = shift?.size ? ops.map((o) => (shift.has(o) ? { ...o, sill: o.sill + shift.get(o)! } : o)) : ops;
      buildWall(mb, f, w, niches.length ? [...cuts, ...niches.map((c) => c.op)].sort((a, b) => a.t0 - b.t0) : cuts, fl, top - (underUpperRoom(model, f, w) ? UNDER_FLOOR : 0), isBasementLevel(f.level) ? BASEMENT_WALL_KEY : accentHere ? 'ext.accent' : 'ext.wall', isTop, spec, accentSides.get(w));
      for (const c of niches) buildNiche(mb, w, c, fl, wallShells.get(w)!);
      for (const o of ops) buildOpening(mb, shift?.has(o) ? { ...f, ceilingHeight: f.ceilingHeight - shift.get(o)! } : f, w, o, fl + (shift?.get(o) ?? 0) * MM, meta, spec, upperOutlinesOf(model, f), drawnRoofsOf(model, f));
      if (w.topMm == null && !isRail(voidGuardOfWall(f, w, spec))) buildVoidWallDrop(mb, model, f, w, fl);
      if (!isBasementLevel(f.level)) buildOverhangSkirt(mb, model, f, w, fl, accentHere ? 'ext.accent' : 'ext.wall');
    }
    // 吹抜の縁（壁の無い所）の落下防止
    buildVoidGuardsOnOpenEdges(mb, f, fl, spec, f.level < 2 ? [] : stairVoidsFor(model, f), [...midHoles(model, f), ...(decks.length ? skipMouths(model, decks, f) : []), ...stairMouths(stairPlanOf(model), f.level)], stairHoles(stairPlanOf(model), f.level));
    flushGuards(mb);
    // 手で足した庇
    buildCanopies(mb, model, f, fl);
    // 斜めの壁の継ぎ目（外側の角のくさび状の隙間）を丸柱で埋める
    // 手すりに替わった壁は壁が無いので、継ぎ目に数えない（以前は、手すりが天井までの壁に突き当たる所に、天井までの丸柱が 1 本立っていた）
    const jointWalls = f.walls.filter((w) => !stub(w) && (noGuardRuns() || (!guardMates.has(w.id) && jointTop(f, w, fl, spec) !== null)));
    // 直角でない角は、つながる 2 本の壁の外の面をとがった留めまで延ばして閉じる（core/slantCorners.ts）。丸柱は、R 壁の端・鋭すぎる角だけに残る
    const slants = slantCorners(jointWalls);
    for (const c of slants) {
      const s1 = shellNear(c.e1.w, c.p);
      const s2 = shellNear(c.e2.w, c.p);
      if (!s1 || !s2) continue;
      buildMiterCorner(mb, c, 0, SEAM_LAP * 1000, Math.max(s1.bottom, s2.bottom), Math.min(s1.top, s2.top), (w, side) => (w === c.e1.w ? s1 : s2)[side === 1 ? 'kPlus' : 'kMinus'], (s1.top < s2.top ? s1 : s2).topKey);
    }
    for (const j of diagonalJoints(jointWalls)) {
      if (slantJointClosed(slants, jointWalls, j.p, j.t / 2 - 2)) continue;
      const w = j.w;
      const outdoorAt = (x: number, y: number) => {
        const r = roomAt(f, x, y);
        return !r || outdoorRoom(r);
      };
      const bothOutdoor = w.exterior && [1, -1].every((sg) => outdoorAt(j.p.x + ((w.b.y - w.a.y) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)) * -sg * (w.thickness + 80), j.p.y + ((w.b.x - w.a.x) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)) * sg * (w.thickness + 80)));
      // 地面に立つ階の、両側とも屋外の壁（庭・中庭に足した壁）は、外壁の印が無くても地面まで下ろす（core/gardenWall.ts）
  const groundOut = groundOutdoorWall(f, w);
  const bottom = groundOut ? -0.05 : w.exterior && f.level === 1 ? (bothOutdoor ? -0.05 : fl - 0.1) : fl;
      // 丸柱の高さは、つながる 2 本の壁に合わせる。以前はいつも天井までだったので、吹抜の曲がった手すり（壁は手すりに
      // 置き換わって無い）や曲がった腰壁の継ぎ目に、天井までの柱の列が残っていた（事例36 2 階の吹抜まわり）
      const tw = jointTop(f, w, fl, spec);
      const tv = jointTop(f, j.v, fl, spec);
      if (tw === null && tv === null) continue; // 両方とも手すり（壁が無い）: 柱を立てない
      const lowTop = typeof tw === 'number' && typeof tv === 'number' ? Math.min(tw, tv) : typeof tw === 'number' && tv === null ? tw : typeof tv === 'number' && tw === null ? tv : null;
      // 外壁でも、バルコニーの手すり壁の角は手すり壁の高さまで（以前は階いっぱいの柱が 1 本立っていた）
      const shellTop = slantOff() ? top : Math.min(top, shellNear(w, j.p)?.top ?? top, shellNear(j.v, j.p)?.top ?? top);
      const wallTop = lowTop ?? (w.exterior ? shellTop : fl + f.ceilingHeight * MM);
      const key = w.exterior ? (ext.accent && ((ext.accentRule === 'upper' && f.level >= 2) || (ext.accentRule === 'lower' && f.level === 1)) ? 'ext.accent' : 'ext.wall') : 'int.wall';
      mb.cylinder(key, V(j.p.x * MM, bottom, j.p.y * MM), (j.t * MM) / 2 - 0.002, wallTop - bottom, 24, false);
    }

    // ---- 床 ----
    const voids = stairVoidsFor(model, f);
    const exactV = exactVoidsFor(model, f);
    // ビルトインガレージは土間（GL+40）。家の床（FL）の高さにすると車の乗り入れ口に基礎の立ち上がり分の段差ができる
    const garageRects = f.level === 1 ? polygonToRects(f.rooms.filter(isBuiltinGarage).map((r) => r.polygon)) : [];
    for (const r of f.rooms) {
      if (r.type === 'void') continue;
      // 外構・後付け／離れのガレージは地面の高さ（家の床の高さではない）
      if (f.level === 1 && (outdoorRoom(r) && r.type !== 'balcony' && r.type !== 'porch')) {
        buildAnnexFloor(mb, f, r, fl);
        continue;
      }
      if (f.level === 1 && isBuiltinGarage(r)) {
        emitFlat(mb, 'ext.concrete', r.polygon, voids, GARAGE_FLOOR_Y, true);
        continue;
      }
      // 図面の線から立てた土間・スロープが覆うポーチには、床の高さの平らな床を重ねない
      if (r.type === 'porch' && f.level === 1 && meta.steps!.length && stepsCover(meta.steps!, r.polygon) > 0.6) continue;
      const key = floorKeyFor(r);
      const offMm = roomFloorOffsetMm(r);
      const deck = deckOfRoom(decks, r, f);
      if (deck) {
        // スキップフロア: 下の階の図の部屋は床までふさいだ台（下をあける指定なら板）、上の階の図の部屋は下の階の部屋の上に渡した板
        const y = fl + offMm * MM;
        const slab = deck.m.in === 'up' || deck.m.under === 'open';
        const low = slab ? y - MID_FLOOR_THICK * MM : fl - 0.24;
        emitFlat(mb, key, r.polygon, voids, y, true, exactV);
        emitSlab(mb, 'int.slab', r.polygon, voids, low, y - 0.005, 'int.wall', undefined, exactV);
        if (slab) emitFlat(mb, 'int.ceiling', r.polygon, voids, low - 0.002, false, exactV);
        if (slab && deck.m.in === 'lo') {
          emitFlat(mb, 'int.floor', r.polygon, voids, fl, true, exactV);
          emitSlab(mb, 'int.slab', r.polygon, voids, fl - 0.24, fl - 0.005, 'int.wall', undefined, exactV);
        }
        continue;
      }
      if (offMm !== 0) {
        // 床の段差（玄関の土間 −180・小上がり +400・ダウンリビング −400 など）: その高さに床を張り、縁に蹴込みと框
        const y = fl + offMm * MM;
        emitFlat(mb, key, r.polygon, voids, y, true, exactV);
        emitSlab(mb, 'int.slab', r.polygon, voids, fl - 0.24, y - 0.005, offMm > 0 ? 'int.wall' : 'ext.wall', undefined, exactV);
        buildStepEdges(mb, f, r, fl);
        continue;
      }
      emitFlat(mb, key, r.polygon, voids, fl, true, exactV);
    }
    // 構造スラブ（断面表示・光漏れ防止）
    // 中庭などの穴の部分・ガレージの土間にはスラブを張らない。玄関の土間は上で下げて張った
    const holes = f.outline.filter((l) => isHoleLoop(l, f.outline));
    const domaRects = polygonToRects(f.rooms.filter((r) => r.type !== 'void' && roomFloorOffsetMm(r) !== 0).map((r) => r.polygon));
    const holeRects = [...(holes.length ? polygonToRects(holes) : []), ...garageRects, ...domaRects];
    const lower = model.floors[model.floors.indexOf(f) - 1];
    // 下の階の外形に斜めの辺があるときは、長方形に直さず形どおりに引く（直すと、斜めの壁の外に三角に出た所の軒天が欠けて床の裏の板が見える）
    const lowerSquare = lower && !(globalThis as { __NO_SLANT_SOFFIT?: boolean }).__NO_SLANT_SOFFIT ? lower.outline.filter((l) => !isHoleLoop(l, lower.outline) && isRectilinear(l, 2)) : [];
    const lowerSlant = lower && !(globalThis as { __NO_SLANT_SOFFIT?: boolean }).__NO_SLANT_SOFFIT ? lower.outline.filter((l) => l.length >= 3 && !isHoleLoop(l, lower.outline) && !isRectilinear(l, 2)) : [];
    const lowerRects = lower ? polygonToRects(lower.outline.filter((l) => !isHoleLoop(l, lower.outline))) : [];
    for (const poly of f.outline) {
      if (holes.includes(poly)) continue;
      // 外周の小口は外から見える（2階の跳ね出しの下など）ので外壁の仕上げ。吹抜・階段の穴の縁には、下の階の天井からこの階の床まで幕板を張る
      const fasciaY0 = lower ? Math.min(fl - 0.24, lower.elevation * MM + lower.ceilingHeight * MM) : fl - 0.24;
      emitSlab(mb, 'int.slab', poly, [...voids, ...holeRects], fl - 0.24, fl - 0.005, 'ext.wall', lower ? { rects: decks.length ? [...voids, ...skipRects(decks, f)] : voids, y0: fasciaY0, y1: fl } : undefined, exactV && { rects: [...exactV.rects, ...holeRects], polys: exactV.polys, faceRects: exactV.rects }, f.level === 1 ? [...shutterGaps(f), ...entryGaps(f)] : []);
      // 下階からはみ出した部分（オーバーハング・ピロティの天井）は軒天の仕上げで見せる
      if (lower) emitFlat(mb, 'ext.soffit', poly, [...voids, ...holeRects, ...lowerRects], fl - 0.25, false, exactV || lowerSlant.length ? { rects: [...(exactV ? exactV.rects : voids), ...holeRects, ...(lowerSlant.length ? polygonToRects(lowerSquare) : lowerRects)], polys: [...(exactV?.polys ?? []), ...lowerSlant] } : undefined);
    }
    // ---- 天井 ----
    const upper = model.floors[model.floors.indexOf(f) + 1];
    const ceilVoids = upper ? stairVoidsFor(model, upper) : [];
    let ceilExact = upper ? exactVoidsFor(model, upper) : undefined;
    if (upper && decks.length) {
      const holes = skipRects(decks, upper);
      ceilVoids.push(...holes);
      if (ceilExact && holes.length) ceilExact = { ...ceilExact, rects: [...ceilExact.rects, ...holes] };
    }
    for (const r of f.rooms) {
      if (f.level === 1 && (isSeparateGarage(r) || isExteriorWorks(r.type))) {
        // 家と別に建つガレージ・物置の屋根、カーポートの屋根（デッキ・テラス・駐車場は空に開く）
        buildAnnexRoof(mb, f, r);
        continue;
      }
      if (r.type === 'void') {
        // 吹抜の上（この階の天井の高さ）にも天井を張る。以前は張っておらず、1 階から見上げると屋根の裏（黒い板金）が見えていた。
        // 1 階の中庭（空に開いた区画）には張らない
        if (f.level >= 2) emitFlat(mb, 'int.ceiling', r.polygon, ceilVoids, fl + f.ceilingHeight * MM, false, ceilExact);
        continue;
      }
      if (r.type === 'balcony' || r.type === 'porch') {
        // 屋根・上階の下に入るバルコニー・ポーチの天井は軒天（木目など）。中庭は空に開く
        if (courtMarked(r)) continue;
        // 空に開いたバルコニー（ルーフバルコニー・上の階を欠いて作ったバルコニー）は、上の階が載る所にだけ軒天を張る
        if (isOpenSkyBalcony(model.floors, model.floors.indexOf(f), r)) {
          const above = polygonToRects(model.floors.slice(model.floors.indexOf(f) + 1).flatMap((h) => h.outline.filter((l) => !isHoleLoop(l, h.outline))));
          const bb = bboxOf(r.polygon);
          const covered = above.some((a) => Math.min(a.maxX, bb.maxX) - Math.max(a.minX, bb.minX) > 50 && Math.min(a.maxY, bb.maxY) - Math.max(a.minY, bb.minY) > 50);
          if (covered) emitFlat(mb, 'ext.soffit', r.polygon, rectsMinus([{ minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY }], above), top - 0.25, false);
          continue;
        }
        // ポーチの天井は木の板（御社の外観: 外の木は「天井」に使う。軒天・庇・ポーチの裏。STYLE 8 章）
        emitFlat(mb, r.type === 'porch' ? PORCH_SOFFIT_KEY : 'ext.soffit', r.polygon, [], top - (upper ? 0.25 : 0.02), false);
        continue;
      }
      // LDK の天井は別の素材にできる（コーディネートの「天井」で板張りを選ぶと LDK だけに張る）
      const ceilKey = MAIN_CEILING_ROOMS.has(r.type) ? 'int.ceilingMain' : PRIVATE_ROOMS.has(r.type) ? PRIVATE_CEILING_KEY : 'int.ceiling';
      const ceilMm = roomCeilingMm(f, r);
      if (upper && ceilMm > f.height - 100 && !(globalThis as { __NO_CEILING_CAP?: boolean }).__NO_CEILING_CAP) {
        // 階高より高い天井（吹抜の LDK など）: 上の階の部屋が載る所はこの階の天井高、吹抜の上だけを図面の高さに
        const over = polygonToRects(upper.rooms.filter((q) => q.type !== 'void').map((q) => q.polygon));
        const bb = bboxOf(r.polygon);
        emitFlat(mb, ceilKey, r.polygon, [...ceilVoids, ...rectsMinus([bb], over)], fl + f.ceilingHeight * MM, false);
        emitFlat(mb, ceilKey, r.polygon, over, fl + Math.min(ceilMm, f.height + upper.ceilingHeight) * MM, false);
        continue;
      }
      const flatY = fl + (upper ? ceilMm : Math.min(ceilMm, Math.max(f.height - 20, f.ceilingHeight))) * MM;
      // 図面に描かれた天井の凹み（カーテンBOX・折上げ天井）。scene/ceilingRecess3d.ts
      const dents = recessesIn(f, r, ceilVoids);
      emitFlat(mb, ceilKey, r.polygon, [...ceilVoids, ...dents], flatY, false, ceilExact && dents.length ? { ...ceilExact, rects: [...ceilExact.rects, ...dents] } : ceilExact);
      for (const c of dents) buildCeilingRecess(mb, ceilKey, c, flatY, fl + (f.height - 60) * MM - flatY, f.ceilingRecesses!);
    }
    // ---- 天井の設備（ダウンライト・間接照明） ----
    buildCeilingDetails(mb, f, fl, spec, ceilVoids, meta.downlights);
    // ---- 階段 ----
    // モデルの階段は、上下の組がそろっていなくても、ある情報から 1 本の階段として立てる（core/stairPlan。上の階にしか無い降りる階段・
    // 行き先の階の無い「昇る階段」も）。踏面の取れない読み取りは、成り立つ形に直した形で立つ
    for (const planned of upper ? stairPlanOf(model).stairs.filter((p) => p.level === f.level) : []) {
      const s = planned.stair;
      // 途中の高さの床に着く・途中の床から出る階段は、その高さから・その高さまで（まわりの壁は、途中の床から上は上の階の壁）
      const sp = planned.span;
      const build = (at: Floor) => buildStairs(mb, s, sp ? fl + sp.from * MM : fl, sp ? fl + sp.to * MM : upper!.elevation * MM, sp?.from ? upper! : at, opts.stairBuild, { glow: spec.indirectLighting, stringer: opts.stairStringer, overHole: !sp?.from && stairOverHole(stairPlanOf(model), s, f.level, planned.steps) });
      if (s.tilt) {
        // 斜めに振れた階段: まわりの壁・部屋を、傾きを戻した位置に置いた階で組み、できた形を傾きの分だけ回す
        mb.turned((s.tilt * Math.PI) / 180, ((s.minX + s.maxX) / 2) * MM, ((s.minY + s.maxY) / 2) * MM, () => build(untilted(f, s)));
        continue;
      }
      build(f);
      buildStairSoffits(mb, planned, f, fl, upper!.elevation * MM);
      // 階段の下の床の下敷き（コの字の 3 方回り）: 階段の範囲に、まわりの部屋の床材を 1 枚（床の面より 3mm 下）。
      // 吹抜を囲む腰壁の二重線を壁の升目として読んだ図面は、階段の下の区画とまわりの部屋の間に床の無い帯が残り、黒い筋に見えていた（事例36）。
      // 下の階から同じ位置に階段が上がってくる（床に穴がある）階には敷かない
      const holeBelow = stairPlanOf(model).stairs.some((p) => p.level === f.level - 1 && Math.min(p.stair.maxX, s.maxX) - Math.max(p.stair.minX, s.minX) > 100 && Math.min(p.stair.maxY, s.maxY) - Math.max(p.stair.minY, s.minY) > 100);
      if (s.kind === 'uOpen' && s.midRun != null && !holeBelow) {
        const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
        const host = f.rooms.filter((r) => r.type !== 'stairs' && !isDomaRoom(r) && pointInPolygon(c, r.polygon))[0] ?? f.rooms.find((r) => MAIN_CEILING_ROOMS.has(r.type));
        mb.aabb(host ? floorKeyFor(host) : 'int.floor', V(s.minX * MM + 0.03, fl - 0.02, s.minY * MM + 0.03), V(s.maxX * MM - 0.03, fl - 0.003, s.maxY * MM - 0.03));
      }
    }
    if (decks.length)
      buildSkipExtras(mb, model, decks, f, (kind, pts, y) => {
        if (kind === 'steel') return buildGuardPath(mb, 'steel', pts, y);
        const d = pts[1].clone().sub(pts[0]);
        mb.box('int.wall', pts[0].clone().lerp(pts[1], 0.5), d.clone().normalize(), d.length(), 1.1, 0.12);
      });
    if (midLevelsOf(f).length) {
      const hall = upper?.rooms.find((q) => q.type === 'hall');
      buildMidFloors(mb, model, f, { floorKey: hall ? floorKeyFor(hall) : 'int.floor', guard: (pts, y) => buildGuardPath(mb, 'steel', pts, y) });
    }
  }

  // 断面: 床の厚みと 1 階の床下（基礎）の切り口を閉じる（床が薄い板 1 枚に見え、家が浮いて見えないように）
  if (mb.clip && Math.abs(mb.clip.n.y) < 0.5) emitSectionPoche(mb, model, mb.clip);

  // ---- 基礎 ----
  // 地下階のある建物も、基礎は 1 階のもの（地下の外壁がそのまま基礎になる所では、地下の壁の中に隠れる）
  const f1 = groundFloorOf(model);
  meta.basement = basementShape(model);
  if (f1) {
    // シャッターの口（車の乗り入れ口）には基礎の立ち上がりを出さない: 土間から道路へ段差なしで続く
    const gaps = shutterGaps(f1);
    meta.carGates = gaps.map(({ a, b }) => ({ a, b }));
    // 土間の高さに下げた玄関ドアの下: 基礎の帯と水切りはそこで切り、ドアの下端までの基礎と下枠だけにする
    for (const g of entryGaps(f1)) {
      gaps.push(g);
      const top = (f1.elevation + g.drop) * MM;
      const mid = g.a.clone().lerp(g.b, 0.5);
      mb.box('ext.foundation', mid.clone().setY(-0.06), g.dir, g.a.distanceTo(g.b), top - 0.005 + 0.06, g.t - 0.024);
      mb.box('ext.frame', mid.clone().setY(top - 0.005), g.dir, g.a.distanceTo(g.b), 0.02, g.t - 0.024);
    }
    /** 線分 A→B（m）を、シャッターの口に重なる部分を除いた区間に分ける */
    const splitByGaps = (A: THREE.Vector3, B: THREE.Vector3): [number, number][] => {
      const L = A.distanceTo(B);
      if (L < 0.01) return [];
      const dir = new THREE.Vector3().subVectors(B, A).normalize();
      const cut: [number, number][] = [];
      for (const g of gaps) {
        // 平行で近い（30cm 以内）口だけ
        if (Math.abs(g.dir.dot(dir)) < 0.95) continue;
        const d0 = Math.abs(new THREE.Vector3().subVectors(g.a, A).cross(dir).length());
        if (d0 > 0.3) continue;
        const s0 = new THREE.Vector3().subVectors(g.a, A).dot(dir);
        const s1 = new THREE.Vector3().subVectors(g.b, A).dot(dir);
        const lo = Math.max(0, Math.min(s0, s1));
        const hi = Math.min(L, Math.max(s0, s1));
        if (hi > lo) cut.push([lo, hi]);
      }
      cut.sort((p, q) => p[0] - q[0]);
      const out: [number, number][] = [];
      let cur = 0;
      for (const [lo, hi] of cut) {
        if (lo > cur + 0.01) out.push([cur, lo]);
        cur = Math.max(cur, hi);
      }
      if (cur < L - 0.01) out.push([cur, L]);
      return out;
    };
    // 地下の壁の上に乗る所には、基礎の帯を作らない（地下のコンクリートの壁が、同じ高さまで立っている。重ねるとまだらな帯になる）
    const under = basementUnder(model, f1);
    /** splitByGaps のうち、地下に乗らない区間。axis = 壁の芯の側へ寄せる向きと量（m） */
    const splitBase = (A: THREE.Vector3, B: THREE.Vector3, axis?: { x: number; z: number }): [number, number][] => {
      const runs = splitByGaps(A, B);
      if (!under) return runs;
      const mm = (p: THREE.Vector3) => ({ x: (p.x + (axis?.x ?? 0)) / MM, y: (p.z + (axis?.z ?? 0)) / MM });
      const off = runsOffBasement(mm(A), mm(B), under);
      const L = A.distanceTo(B);
      return runs.flatMap(([a, b]) => off.map(([c, d]): [number, number] => [Math.max(a, c * MM), Math.min(b, d * MM > L - 1e-6 ? L : d * MM)]).filter(([c, d]) => d - c > 0.021));
    };
    // 外形の外に立つ外壁（中庭・ポーチの囲い、外形の切り欠きに沿う壁）にも基礎を付ける。外形に沿った基礎より
    // わずかに細くし、同じ面が重ならないようにする（外形の基礎がある所では中に隠れる）
    for (const w of f1.walls) {
      if (!w.exterior) continue;
      const A = V(w.a.x * MM, 0, w.a.y * MM);
      const B = V(w.b.x * MM, 0, w.b.y * MM);
      const L = A.distanceTo(B);
      if (L < 0.05) continue;
      const dir = new THREE.Vector3().subVectors(B, A).normalize();
      // R 壁の弦: 壁と同じく、円の向きの法線でなめらかにつなぐ（弦ごとの箱だと、基礎が縦の筋の入ったじゃばらに見える）
      const runs = splitBase(A, B);
      if (isArcChord(w) && runs.length === 1 && runs[0][0] === 0 && runs[0][1] === L) {
        buildArcChord(mb, w, A, B, w.thickness * MM - 0.03, -0.06, f1.elevation * MM - 0.1, 'ext.foundation', 'ext.foundation', 'ext.foundation', w.joinedA ? null : 'ext.foundation', w.joinedB ? null : 'ext.foundation');
        continue;
      }
      // 壁の軸線は接合先の壁の外面まで延ばしてあるので、帯は壁と同じ長さで角が閉じる。細くした分（片側 15mm）だけ
      // 端も引っ込め、接合先の帯の面と揃える（斜めの接合は下の丸柱で埋める）
      for (const [s0, s1] of runs) {
        const a0 = s0 === 0 ? 0.015 : s0;
        const a1 = s1 === L ? L - 0.015 : s1;
        if (a1 - a0 < 0.02) continue;
        const c = A.clone().addScaledVector(dir, (a0 + a1) / 2).setY(-0.06);
        mb.box('ext.foundation', c, dir, a1 - a0, f1.elevation * MM - 0.1 + 0.06, w.thickness * MM - 0.03);
      }
    }
    const extWalls1 = f1.walls.filter((w) => w.exterior);
    const slants1 = slantCorners(extWalls1);
    for (const c of slants1) {
      if (under && overBasement(c.p, under.outline, under.half)) continue;
      // 基礎は壁より 15mm ずつ細く、箱の端も 15mm 手前で止まっているので、その分だけ壁の側へ重ねる
      buildMiterCorner(mb, c, 15, 16.5, -0.06, f1.elevation * MM - 0.1, () => 'ext.foundation', 'ext.foundation');
    }
    for (const j of diagonalJoints(f1.walls, true)) {
      if (under && overBasement(j.p, under.outline, under.half)) continue;
      if (slantJointClosed(slants1, extWalls1, j.p, j.t / 2 - 2)) continue;
      mb.cylinder('ext.foundation', V(j.p.x * MM, -0.06, j.p.y * MM), (j.t * MM - 0.03) / 2 - 0.001, f1.elevation * MM - 0.1 + 0.06, 24, false);
    }
    const extT = Math.max(150, ...f1.walls.filter((w) => w.exterior).map((w) => w.thickness)) * MM;
    for (const poly of f1.outline) {
      const off = offsetPolygon(poly.map((p) => ({ x: p.x * MM, y: p.y * MM })), extT / 2 - 0.012);
      for (let i = 0; i < off.length; i++) {
        const a = off[i];
        const b = off[(i + 1) % off.length];
        // 外向きに表を向ける（offsetPolygon と同じ向き判定）
        const n = new THREE.Vector3(b.y - a.y, 0, -(b.x - a.x));
        const center = new THREE.Vector3((a.x + b.x) / 2, 0, (a.y + b.y) / 2);
        const inside = pointInPolygon({ x: center.x + n.x * 0.01, y: center.z + n.z * 0.01 }, off);
        const A = V(a.x, 0, a.y);
        const B = V(b.x, 0, b.y);
        const dir = new THREE.Vector3().subVectors(B, A).normalize();
        // n は外向きか内向き（inside のとき内向き）。壁の芯の側へ、帯の出ぶん戻して見る
        const back = ((inside ? 1 : -1) * (extT / 2 - 0.012)) / (n.length() || 1);
        for (const [s0, s1] of splitBase(A, B, { x: n.x * back, z: n.z * back })) {
          const p0 = A.clone().addScaledVector(dir, s0);
          const p1 = A.clone().addScaledVector(dir, s1);
          const pa = p0.clone().setY(-0.05);
          const pb = p1.clone().setY(-0.05);
          const ta = p0.clone().setY(f1.elevation * MM - 0.1);
          const tb = p1.clone().setY(f1.elevation * MM - 0.1);
          if (inside) mb.quad('ext.foundation', pa, pb, tb, ta);
          else mb.quad('ext.foundation', pb, pa, ta, tb);
        }
      }
      // 水切り（基礎天端の帯）: 黒い細い線 1 本（見付け 20。御社の建った家は、明るい基礎の帯の上に細い水切り。以前は 35 で、足もとに太い黒い線が走っていた）
      const dripH = (globalThis as { __NO_BASE_BAND?: boolean }).__NO_BASE_BAND ? 0.03 : 0.015;
      const w2 = offsetPolygon(poly.map((p) => ({ x: p.x * MM, y: p.y * MM })), extT / 2 + 0.01);
      const y = f1.elevation * MM - 0.1;
      for (let i = 0; i < w2.length; i++) {
        const a = w2[i];
        const b = w2[(i + 1) % w2.length];
        const n = new THREE.Vector3(b.y - a.y, 0, -(b.x - a.x));
        const center = new THREE.Vector3((a.x + b.x) / 2, 0, (a.y + b.y) / 2);
        const inside = pointInPolygon({ x: center.x + n.x * 0.01, y: center.z + n.z * 0.01 }, w2);
        const A = V(a.x, 0, a.y);
        const B = V(b.x, 0, b.y);
        const dir = new THREE.Vector3().subVectors(B, A).normalize();
        for (const [s0, s1] of splitByGaps(A, B)) {
          const p0 = A.clone().addScaledVector(dir, s0);
          const p1 = A.clone().addScaledVector(dir, s1);
          const pa = p0.clone().setY(y - dripH);
          const pb = p1.clone().setY(y - dripH);
          const ta = p0.clone().setY(y + 0.005);
          const tb = p1.clone().setY(y + 0.005);
          if (inside) mb.quad('ext.drip', pa, pb, tb, ta);
          else mb.quad('ext.drip', pb, pa, ta, tb);
        }
      }
    }
  }

  // 柱（修正画面で置いた柱のうち、壁から離れて立つもの。壁の中の柱は壁に隠れる）
  for (const f of model.floors) {
    if (cutF && f.level > cutF.level) continue;
    const outer = f.outline.filter((l) => l.length >= 3);
    for (const p of f.posts ?? []) {
      if (postInWall(p, f.walls)) continue;
      const { y0, y1 } = postSpan(model, f, p);
      // 外（外形の外 = 張り出しの足元・ポーチ）の柱は外壁の仕上げ、室内の柱は内壁の仕上げ
      const outside = !outer.some((l) => pointInPolygon(p, l));
      const key = outside ? 'ext.wall' : 'int.wall';
      // 1 階の外の柱は地面（GL）の独立基礎の上から立つ（室内の柱は床の上から）
      const plinth = f.level === 1 && outside ? 0.15 : 0;
      const yb = f.level === 1 && outside ? plinth : y0 * MM;
      const hgt = y1 * MM - yb;
      if (plinth) mb.box('ext.foundation', V(p.x * MM, -0.05, p.y * MM), V(1, 0, 0), p.size * MM + 0.12, plinth + 0.05, p.size * MM + 0.12);
      const base = V(p.x * MM, yb, p.y * MM);
      if (p.round) mb.cylinder(key, base, (p.size * MM) / 2, hgt, 20, true);
      else mb.box(key, base, V(1, 0, 0), p.size * MM, hgt, p.size * MM);
    }
  }

  // bbox
  for (const f of model.floors)
    for (const w of f.walls) {
      meta.bbox.expandByPoint(V(w.a.x * MM, 0, w.a.y * MM));
      meta.bbox.expandByPoint(V(w.b.x * MM, 0, w.b.y * MM));
    }
  meta.topY = Math.max(...meta.wallTop);
  meta.bbox.max.y = meta.topY;
  return { mb, meta };
}

function isEntranceColumn(w: Wall, ranges: { a: THREE.Vector2; b: THREE.Vector2 }[]): boolean {
  for (const r of ranges) {
    const d1 = distToLine(w.a, r.a, r.b);
    const d2 = distToLine(w.b, r.a, r.b);
    if (d1 > 120 || d2 > 120) continue;
    // 範囲が重なる
    const dir = new THREE.Vector2().subVectors(r.b, r.a).normalize();
    const t = (p: { x: number; y: number }) => (p.x - r.a.x) * dir.x + (p.y - r.a.y) * dir.y;
    const L = r.a.distanceTo(r.b);
    const w0 = Math.min(t(w.a), t(w.b));
    const w1 = Math.max(t(w.a), t(w.b));
    if (Math.min(w1, L) - Math.max(w0, 0) > 300) return true;
  }
  return false;
}

function distToLine(p: { x: number; y: number }, a: THREE.Vector2, b: THREE.Vector2) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1;
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / L;
}

/** 外構・後付け／離れのガレージの床（地面の高さ。デッキは家の床の少し下、テラスは 1 段上がり） */
function buildAnnexFloor(mb: MeshBuilder, f: Floor, r: Room, fl: number) {
  if (r.type === 'deck') {
    const y = Math.max(0.2, fl - 0.05);
    emitSlab(mb, 'ext.balcony', r.polygon, [], 0.02, y, 'ext.balcony');
    emitFlat(mb, 'ext.balcony', r.polygon, [], y, true);
    return;
  }
  if (r.type === 'terrace') {
    const y = Math.min(0.15, fl - 0.05);
    emitSlab(mb, 'ext.terrace', r.polygon, [], 0.0, y, 'ext.foundation');
    emitFlat(mb, 'ext.terrace', r.polygon, [], y, true);
    return;
  }
  emitFlat(mb, 'ext.concrete', r.polygon, [], 0.03, true);
  void f;
}

/** 部屋の外形の辺のうち、壁の無い区間（ガレージの出入口）。戻り値は mm の線分 */
function openEdges(f: Floor, r: Room, minLen = 1800): { a: { x: number; y: number }; b: { x: number; y: number } }[] {
  const out: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  const P = r.polygon;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < minLen) continue;
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const cov: [number, number][] = [];
    for (const w of f.walls) {
      const tol = w.thickness / 2 + 150;
      const off = (q: { x: number; y: number }) => Math.abs((q.x - a.x) * -u.y + (q.y - a.y) * u.x);
      if (off(w.a) > tol || off(w.b) > tol) continue;
      const ta = (w.a.x - a.x) * u.x + (w.a.y - a.y) * u.y;
      const tb = (w.b.x - a.x) * u.x + (w.b.y - a.y) * u.y;
      const s0 = Math.max(0, Math.min(ta, tb));
      const s1 = Math.min(L, Math.max(ta, tb));
      if (s1 > s0) cov.push([s0, s1]);
    }
    cov.sort((p, q) => p[0] - q[0]);
    let cur = 0;
    const gaps: [number, number][] = [];
    for (const [s0, s1] of cov) {
      if (s0 > cur) gaps.push([cur, s0]);
      cur = Math.max(cur, s1);
    }
    if (cur < L) gaps.push([cur, L]);
    for (const [s0, s1] of gaps) if (s1 - s0 >= minLen) out.push({ a: { x: a.x + u.x * s0, y: a.y + u.y * s0 }, b: { x: a.x + u.x * s1, y: a.y + u.y * s1 } });
  }
  return out;
}

/** 後付け／離れのガレージ・物置の陸屋根とシャッター、カーポートの柱と屋根 */
function buildAnnexRoof(mb: MeshBuilder, f: Floor, r: Room) {
  const poly = r.polygon.map((p) => ({ x: p.x * MM, y: p.y * MM }));
  if (isSeparateGarage(r) || r.type === 'shed') {
    const H = r.type === 'shed' ? SHED_HEIGHT : GARAGE_HEIGHT;
    // 屋根は壁の外面まで（壁芯の外形を壁厚の半分だけ広げる）
    const t = Math.max(0.1, ...f.walls.map((w) => w.thickness * MM)) / 2;
    const roof = offsetPolygon(poly, t).map((p) => ({ x: p.x / MM, y: p.y / MM }));
    emitSlab(mb, 'ext.soffit', roof, [], H - 0.12, H + 0.05, 'ext.wall');
    emitFlat(mb, 'ext.roof', roof, [], H + 0.05, true);
    // 出入口（壁の無い辺）にシャッターと、その上の垂れ壁
    for (const e of openEdges(f, r)) {
      const A = V(e.a.x * MM, 0, e.a.y * MM);
      const B = V(e.b.x * MM, 0, e.b.y * MM);
      const L = A.distanceTo(B);
      const dir = new THREE.Vector3().subVectors(B, A).normalize();
      const mid = A.clone().addScaledVector(dir, L / 2);
      const head = Math.min(H - 0.45, 2.5);
      mb.box('ext.shutter', mid.clone().setY(0.02), dir, L, head - 0.02, 0.05);
      // シャッターボックス（まぐさ）
      mb.box('ext.wall', mid.clone().setY(head), dir, L, H - 0.12 - head, t * 2);
      // 板の継ぎ目（横の目地）: 0.5m ごとの細い溝
      for (let y = 0.5; y < head - 0.1; y += 0.5) mb.box('ext.frame', mid.clone().setY(y), dir, L - 0.04, 0.008, 0.056);
    }
    return;
  }
  if (r.type === 'carport') {
    // 柱（四隅。長い辺は 3 本）と薄い屋根
    const xs = poly.map((p) => p.x);
    const zs = poly.map((p) => p.y);
    const x0 = Math.min(...xs) + 0.15;
    const x1 = Math.max(...xs) - 0.15;
    const z0 = Math.min(...zs) + 0.15;
    const z1 = Math.max(...zs) - 0.15;
    const H = 2.5;
    const longX = x1 - x0 >= z1 - z0;
    const n = Math.max(x1 - x0, z1 - z0) > 6.5 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const s = i / (n - 1);
      for (const side of [0, 1]) {
        const p = longX ? V(x0 + (x1 - x0) * s, 0, side ? z1 : z0) : V(side ? x1 : x0, 0, z0 + (z1 - z0) * s);
        mb.box('ext.canopy', p, V(1, 0, 0), 0.08, H, 0.08);
      }
    }
    const roof = offsetPolygon(poly, 0.15).map((p) => ({ x: p.x / MM, y: p.y / MM }));
    emitSlab(mb, 'ext.canopy', roof, [], H, H + 0.12, 'ext.canopy');
    emitFlat(mb, 'ext.canopy', roof, [], H + 0.12, true);
  }
}

export function floorKeyFor(r: Room): string {
  if (r.floorFinish) return { wood: 'int.floor', tile: 'int.wetFloor', tatami: 'int.tatami', doma: 'int.entranceFloor' }[r.floorFinish];
  switch (r.type) {
    case 'bath':
    case 'washroom':
    case 'toilet':
      return 'int.wetFloor';
    case 'entrance':
    case 'porch':
    case 'garage':
      return 'int.entranceFloor';
    case 'japanese':
      return 'int.tatami';
    case 'balcony':
      return 'ext.balcony';
    default:
      return 'int.floor';
  }
}

/** 水平な面（床・天井）。直交多角形なら穴（階段・吹抜）を矩形で抜く */
/** 上の階の床にあく、スキップフロア（下の階の部屋の上に渡した床）の範囲 */
const skipRects = (decks: SkipDeck[], f: Floor): Rect[] => skipHoles(decks, f).flatMap((d) => polygonToRects([d.room.polygon]));

/** 吹抜の縁の手すりを付けない範囲（上の階 f）: スキップフロアの部屋（縁の手すりは、その床の高さに別に立てる）と、段の上がり口 */
function skipMouths(model: BuildingModel, decks: SkipDeck[], f: Floor): Rect[] {
  return decks.filter((d) => d.up?.level === f.level).flatMap((d) => [
    ...(d.m.in === 'up' ? polygonToRects([d.room.polygon]) : []),
    ...skipSteps(model, decks, d).filter((s) => s.step.up).map((s) => ({ minX: Math.min(s.step.x, s.step.x + s.dir.x * 400) - (s.dir.y ? s.width / 2 : 0), maxX: Math.max(s.step.x, s.step.x + s.dir.x * 400) + (s.dir.y ? s.width / 2 : 0), minY: Math.min(s.step.y, s.step.y + s.dir.y * 400) - (s.dir.x ? s.width / 2 : 0), maxY: Math.max(s.step.y, s.step.y + s.dir.y * 400) + (s.dir.x ? s.width / 2 : 0) })),
  ]);
}

function emitFlat(mb: MeshBuilder, key: string, polyMm: { x: number; y: number }[], voidsMm: Rect[], y: number, faceUp: boolean, exact?: ExactVoids) {
  const n = faceUp ? up : up.clone().negate();
  const uA = V(1, 0, 0);
  const vA = V(0, 0, 1);
  const pieces = exactPieces(polyMm, exact);
  if (pieces) {
    // 斜め・曲線の吹抜が掛かる面: 形どおりに抜く（縁が折れ線のとおりにつながる）
    for (const piece of pieces) mb.polygon(key, piece.map((p) => V(p.x * MM, y, p.y * MM)), n, uA, vA);
    return;
  }
  if (isRectilinear(polyMm, 2)) {
    let rects = polygonToRects([polyMm], 3);
    rects = rectsMinus(rects, voidsMm);
    for (const r of rects) {
      const a = V(r.minX * MM, y, r.minY * MM);
      const b = V(r.maxX * MM, y, r.minY * MM);
      const c = V(r.maxX * MM, y, r.maxY * MM);
      const d = V(r.minX * MM, y, r.maxY * MM);
      if (faceUp) mb.quad(key, a, d, c, b, uA, vA);
      else mb.quad(key, a, b, c, d, uA, vA);
    }
  } else {
    // 斜めの辺・曲線のある部屋も、階段・吹抜の穴を抜く（以前は矩形の部屋だけ抜いていたので、
    // 2cm 斜めに読めた階段の部屋で 2 階の床が階段の穴を塞いでいた）
    for (const piece of polygonMinusRects(polyMm, voidsMm)) {
      const pts = piece.map((p) => V(p.x * MM, y, p.y * MM));
      mb.polygon(key, pts, n, uA, vA);
    }
  }
}

type P2 = { x: number; y: number };
/** 多角形を半平面で切る（Sutherland–Hodgman）。axis の値が v 以下（keepLess）／以上の側を残す */
function clipHalf(poly: P2[], axis: 'x' | 'y', v: number, keepLess: boolean): P2[] {
  const out: P2[] = [];
  const inside = (p: P2) => (keepLess ? p[axis] <= v : p[axis] >= v);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ia = inside(a);
    const ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const t = (v - a[axis]) / (b[axis] - a[axis]);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

function polyArea(p: P2[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** 多角形から矩形（mm）を引く。矩形の外側を 4 つの凸な領域（左・右・下・上の帯）に分けて、それぞれで切り出す */
export function polygonMinusRects(poly: P2[], rects: Rect[]): P2[][] {
  let pieces: P2[][] = [poly];
  for (const r of rects) {
    const next: P2[][] = [];
    for (const pc of pieces) {
      const xs = pc.map((p) => p.x);
      const ys = pc.map((p) => p.y);
      if (Math.max(...xs) <= r.minX || Math.min(...xs) >= r.maxX || Math.max(...ys) <= r.minY || Math.min(...ys) >= r.maxY) {
        next.push(pc);
        continue;
      }
      const regions: [('x' | 'y'), number, boolean][][] = [
        [['x', r.minX, true]],
        [['x', r.maxX, false]],
        [['x', r.minX, false], ['x', r.maxX, true], ['y', r.minY, true]],
        [['x', r.minX, false], ['x', r.maxX, true], ['y', r.maxY, false]],
      ];
      for (const reg of regions) {
        let c = pc;
        for (const [ax, v, less] of reg) {
          c = clipHalf(c, ax, v, less);
          if (c.length < 3) break;
        }
        if (c.length >= 3 && polyArea(c) > 100) next.push(c);
      }
    }
    pieces = next;
  }
  return pieces;
}

/** 辺 a→b を、穴の角が乗る所（3mm 以内）で区切る。0〜1 の割合を小さい順に */
function holeCuts(a: Vec2, b: Vec2, corners: Vec2[]): number[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / L;
  const uy = (b.y - a.y) / L;
  const out = [0, 1];
  for (const c of corners) {
    const t = (c.x - a.x) * ux + (c.y - a.y) * uy;
    if (t < 5 || t > L - 5 || Math.abs((c.x - a.x) * uy - (c.y - a.y) * ux) > 3) continue;
    if (!out.some((o) => Math.abs(o - t / L) * L < 1)) out.push(t / L);
  }
  return out.sort((p, q) => p - q);
}

/**
 * 吹抜と階段・吹抜と吹抜の境に立つ上の階の壁の下: 両側とも床が無いので、床の小口も幕板も付かず、下の階の壁の天端（天井の高さ）と
 * 上の階の壁の下端（床の高さ）の間が、天井の懐の高さ（約 0.5m）だけ横長に開いて、向こうの階段が見えていた。壁をそこまで下ろす。
 * globalThis.__NO_VOID_WALL_DROP = true で元の動き
 */
function buildVoidWallDrop(mb: MeshBuilder, model: BuildingModel, f: Floor, w: Wall, fl: number) {
  const lower = model.floors[model.floors.indexOf(f) - 1];
  if (!lower || w.exterior || (globalThis as { __NO_VOID_WALL_DROP?: boolean }).__NO_VOID_WALL_DROP) return;
  const y0 = (lower.elevation + lower.ceilingHeight) * MM;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (fl - y0 < 0.02 || L < 100) return;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const holes = stairVoidsFor(model, f);
  const inHole = (x: number, y: number) => holes.some((r) => x > r.minX && x < r.maxX && y > r.minY && y < r.maxY);
  const inVoid = (x: number, y: number) => roomAt(f, x, y)?.type === 'void';
  // 下から昇ってくる折り返し階段の中壁（往復の 2 列の間の、列に沿った壁）: 下の階の中壁と 1 枚の壁なので、床の厚みぶん下ろしてつなぐ
  // （下ろさないと、階段の上に壁が浮いて見える）。切り替え: globalThis.__NO_STAIR_CORE_DROP
  const core =
    !(globalThis as { __NO_STAIR_CORE_DROP?: boolean }).__NO_STAIR_CORE_DROP &&
    lower.stairs.some((s) => {
      if (s.kind !== 'u' || !s.goesUp || s.tilt) return false;
      const ew = s.entry === 'e' || s.entry === 'w';
      if (Math.abs(ew ? ux : uy) < 0.99) return false;
      const [lo, hi] = ew ? [s.minY, s.maxY] : [s.minX, s.maxX];
      const c = ew ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2;
      return Math.abs(c - (lo + hi) / 2) < (hi - lo) * 0.15;
    });
  const off = w.thickness / 2 + 30;
  // 両側とも穴で、少なくとも片側が吹抜（階段の途中を横切る壁を下ろすと、階段をふさぐ）
  const on = (s: number) => {
    const x = w.a.x + ux * s;
    const y = w.a.y + uy * s;
    const [px, py, qx, qy] = [x - uy * off, y + ux * off, x + uy * off, y - ux * off];
    return inHole(px, py) && inHole(qx, qy) && (core || inVoid(px, py) || inVoid(qx, qy));
  };
  const n = Math.max(1, Math.ceil(L / 50));
  for (let k = 0, from = -1; k <= n; k++) {
    const hit = k < n && on((L * (k + 0.5)) / n);
    if (hit && from < 0) from = k;
    if (hit || from < 0) continue;
    // 端は、床の縁の幕板・直交する壁の中まで届かせる
    const s0 = Math.max(0, (L * from) / n - 50);
    const s1 = Math.min(L, (L * k) / n + 50);
    from = -1;
    if (s1 - s0 < 150) continue;
    const m = (s0 + s1) / 2;
    mb.box(['int.wall', 'int.wall', null, 'int.wall', 'int.wall', 'int.wall'], V((w.a.x + ux * m) * MM, y0, (w.a.y + uy * m) * MM), V(ux, 0, uy), (s1 - s0) * MM, fl - y0, w.thickness * MM);
  }
}

/**
 * @param fascia 吹抜・階段の穴の縁に張る小口（幕板）: rects = 穴（この縁にだけ張る）、y0 = 下端（下の階の天井の高さ）、y1 = 上端（この階の床の高さ）。
 *   張らないと、下の階から穴の縁を見上げたときに、床の厚みと天井懐のすき間から上の階の部屋の中（家具の裏）が見える
 */
function emitSlab(mb: MeshBuilder, key: string, polyMm: { x: number; y: number }[], voidsMm: Rect[], y0: number, y1: number, edgeKey = key, fascia?: { rects: Rect[]; y0: number; y1: number }, exact?: ExactVoids, gates: ReturnType<typeof shutterGaps> = []) {
  emitFlat(mb, key, polyMm, voidsMm, y0, false, exact);
  if (fascia?.rects.length) {
    const exactPcs = exactPieces(polyMm, exact);
    // 穴の中か: 形どおりに抜いた面では、吹抜の形そのもので確かめる（帯の近似は縁から 2cm ほどずれる）
    const inRects = (rs: Rect[], x: number, y: number) => rs.some((r) => x > r.minX && x < r.maxX && y > r.minY && y < r.maxY);
    const inHole = (x: number, y: number) => (exactPcs ? exact!.polys.some((h) => pointInPolygon({ x, y }, h)) || inRects(exact!.faceRects ?? exact!.rects, x, y) : inRects(fascia.rects, x, y));
    const toPoly = (r: Rect): P2[] => [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }];
    const holeCorners = [...(exactPcs ? exact!.polys.flat() : []), ...(exactPcs ? (exact!.faceRects ?? exact!.rects) : fascia.rects).flatMap(toPoly)];
    const pieces: P2[][] = exactPcs ?? (isRectilinear(polyMm, 2) ? rectsMinus(polygonToRects([polyMm], 3), voidsMm).map(toPoly) : polygonMinusRects(polyMm, voidsMm));
    for (const pc of pieces) {
      for (let i = 0; i < pc.length; i++) {
        const a = pc[i];
        const b = pc[(i + 1) % pc.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 5) continue;
        const nx = (b.y - a.y) / len;
        const ny = -(b.x - a.x) / len;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        // 部品の外向きを求め、その先が穴（吹抜・階段）のときだけ張る（部品どうしの継ぎ目・外周には張らない）
        const insidePiece = pointInPolygon({ x: mx + nx * 10, y: my + ny * 10 }, pc);
        // 1 枚の部品の辺の一部だけが穴に接することがある（吹抜の丸い角で帯に切った所・2 つの穴が並ぶ所）。
        // 以前は辺の真ん中 1 点だけを見ていたので、辺ごと張られず、床の厚みと天井の懐が開いて見えた
        const ox = insidePiece ? -nx : nx;
        const oy = insidePiece ? -ny : ny;
        const whole = (globalThis as { __NO_FASCIA_SPANS?: boolean }).__NO_FASCIA_SPANS;
        const cuts = whole ? [0, 1] : holeCuts(a, b, holeCorners);
        for (let k = 0, from = -1; k < cuts.length; k++) {
          const tm = k + 1 < cuts.length ? (cuts[k] + cuts[k + 1]) / 2 : 0;
          const on = k + 1 < cuts.length && inHole(a.x + (b.x - a.x) * tm + ox * 10, a.y + (b.y - a.y) * tm + oy * 10);
          if (on && from < 0) from = cuts[k];
          if (on || from < 0) continue;
          const at = (t: number, y: number) => V((a.x + (b.x - a.x) * t) * MM, y, (a.y + (b.y - a.y) * t) * MM);
          const pa = at(from, fascia.y0);
          const pb = at(cuts[k], fascia.y0);
          const ta = at(from, fascia.y1);
          const tb = at(cuts[k], fascia.y1);
          if (insidePiece) mb.quad('int.wall', pa, pb, tb, ta);
          else mb.quad('int.wall', pb, pa, ta, tb);
          from = -1;
        }
      }
    }
  }
  const pts = polyMm.map((p) => ({ x: p.x * MM, y: p.y * MM }));
  // 外周の辺のすぐ内側が穴（吹抜・階段）か: 吹抜がこの階の外周に接している所（吹抜の向こうは下の階だけの部分）
  const holeInside = (xMm: number, yMm: number): boolean => {
    if (!fascia?.rects.length) return false;
    const inRects = (rs: Rect[]) => rs.some((r) => xMm > r.minX && xMm < r.maxX && yMm > r.minY && yMm < r.maxY);
    return inRects(fascia.rects) || !!exact?.polys.some((h) => pointInPolygon({ x: xMm, y: yMm }, h));
  };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const nrm = new THREE.Vector3(b.y - a.y, 0, -(b.x - a.x)).normalize();
    const mid = { x: (a.x + b.x) / 2 + nrm.x * 0.01, y: (a.y + b.y) / 2 + nrm.z * 0.01 };
    const inside = pointInPolygon(mid, pts);
    for (const [s0, s1] of outsideGates(V(a.x, 0, a.y), V(b.x, 0, b.y), gates)) {
      const at = (t: number, y: number) => V(a.x + (b.x - a.x) * t, y, a.y + (b.y - a.y) * t);
      if (inside) mb.quad(edgeKey, at(s0, y0), at(s1, y0), at(s1, y1), at(s0, y1));
      else mb.quad(edgeKey, at(s1, y0), at(s0, y0), at(s0, y1), at(s1, y1));
    }
    // 吹抜がこの階の外周に接している辺: 下の階の天井からこの階の床まで（天井の懐）を、吹抜の側から塗り壁でふさぐ。
    // 以前は床の小口（外壁の仕上げ・厚み 24cm）しか無く、その下の 26cm から屋根裏が見え、小口は外壁の色の帯に見えていた
    // （事例02: 吹抜の東の縁は 2 階の外壁で、その下の 1 階は壁の無い小上がり）
    if (fascia) {
      const sgn = inside ? 1 : -1;
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 0.2) continue;
      // 辺を 0.45m ごとに見て、内側が穴の区間だけ張る
      const n = Math.max(1, Math.round(L / 0.45));
      let run: number | null = null;
      for (let k = 0; k <= n; k++) {
        const t0 = k / n;
        const on = k < n && holeInside(((a.x + (b.x - a.x) * (t0 + 0.5 / n)) + nrm.x * sgn * 0.15) / MM, ((a.y + (b.y - a.y) * (t0 + 0.5 / n)) + nrm.z * sgn * 0.15) / MM);
        if (on && run == null) run = t0;
        if (!on && run != null) {
          const off = 0.004 * sgn;
          const qa = V(a.x + (b.x - a.x) * run + nrm.x * off, fascia.y0, a.y + (b.y - a.y) * run + nrm.z * off);
          const qb = V(a.x + (b.x - a.x) * t0 + nrm.x * off, fascia.y0, a.y + (b.y - a.y) * t0 + nrm.z * off);
          const ra = qa.clone().setY(fascia.y1);
          const rb = qb.clone().setY(fascia.y1);
          // 吹抜の側を向く面（外周の小口とは逆向き）。裏からも見えるように両面
          if (inside) {
            mb.quad('int.wall', qb, qa, ra, rb);
            mb.quad('int.wall', qa, qb, rb, ra);
          } else {
            mb.quad('int.wall', qa, qb, rb, ra);
            mb.quad('int.wall', qb, qa, ra, rb);
          }
          run = null;
        }
      }
    }
  }
}


/** 吹抜に面する壁（片側が吹抜、反対側がホール・LDK など開いた部屋）なら、その縁の落下防止の種類。そうでなければ null */
export function voidGuardOfWall(f: Floor, w: Wall, spec: BuilderSpec): VoidGuard | null {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  // 図面で壁の色に塗られた壁（drawn: 'cut'）は天井までの壁。吹抜の縁でも手すりに置き換えない
  if (f.level < 2 || w.exterior || L < 1 || w.drawn === 'cut') return null;
  const nx = -(w.b.y - w.a.y) / L;
  const ny = (w.b.x - w.a.x) / L;
  const side = (sign: 1 | -1) => roomAt(f, (w.a.x + w.b.x) / 2 + nx * sign * (w.thickness / 2 + 80), (w.a.y + w.b.y) / 2 + ny * sign * (w.thickness / 2 + 80));
  const rPlus = side(1);
  const rMinus = side(-1);
  const voidPlus = rPlus?.type === 'void';
  const voidMinus = rMinus?.type === 'void';
  if (voidPlus === voidMinus || outdoorRoom(rPlus) || outdoorRoom(rMinus)) return null;
  const other = voidPlus ? rMinus : rPlus;
  if (!other || !['hall', 'ldk', 'living', 'dining', 'kitchen', 'stairs', 'entrance', 'other'].includes(other.type)) return null;
  return wallGuardKind(w, voidPlus ? rPlus : rMinus, spec);
}

/**
 * 継ぎ目の丸柱の天端（m）を決めるための、壁 1 本の高さ:
 * null = 手すり（鉄・アイアン・ガラス）に置き換わって壁が無い／数値 = 腰壁・手すり壁の天端／undefined = 天井まで（今までどおり）
 */
function jointTop(f: Floor, w: Wall, fl: number, spec: BuilderSpec): number | null | undefined {
  if (w.exterior) return undefined;
  const guard = voidGuardOfWall(f, w, spec);
  if (guard === 'steel' || guard === 'iron' || guard === 'glass') return null;
  if (w.topMm != null) return fl + Math.max(300, w.topMm) * MM;
  if (underStairWallTop.has(w)) return fl + underStairWallTop.get(w)! * MM;
  if (guard === 'half') return fl + 1.1;
  if (guard === 'halfGlass') return fl + 0.9;
  return undefined;
}

/**
 * 斜めの壁（直交しない壁同士）の継ぎ目。角が直角でないと、矩形の壁同士では外側の角にくさび状の隙間が残るので、
 * 壁の軸線の交点に壁厚の丸柱を立てて埋める。戻り値は交点と、その継ぎ目の最大壁厚（mm）。
 */
function diagonalJoints(walls: Wall[], onlyExterior = false): { p: { x: number; y: number }; t: number; w: Wall; v: Wall }[] {
  const out: { p: { x: number; y: number }; t: number; w: Wall; v: Wall }[] = [];
  const angOf = (w: Wall) => Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x);
  const distToSeg = (p: { x: number; y: number }, w: Wall) => {
    const dx = w.b.x - w.a.x;
    const dy = w.b.y - w.a.y;
    const L2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((p.x - w.a.x) * dx + (p.y - w.a.y) * dy) / L2));
    return Math.hypot(p.x - w.a.x - dx * u, p.y - w.a.y - dy * u);
  };
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (onlyExterior && !w.exterior) continue;
    for (let j = 0; j < walls.length; j++) {
      if (i === j) continue;
      const v = walls[j];
      if (onlyExterior && !v.exterior) continue;
      // 直交・平行は矩形同士で納まる
      let d = Math.abs(angOf(w) - angOf(v)) % (Math.PI / 2);
      d = Math.min(d, Math.PI / 2 - d);
      if (d < (3 * Math.PI) / 180) continue;
      // R 壁の弦どうしは、面を突き合わせて作るので隙間が無い。円弧の端が直線の壁へなだらかに続く所（12° 未満）も、柱を立てると縦の帯に見える
      if (sameArc(w, v)) continue;
      if (isArcChord(w) || isArcChord(v)) {
        let raw = Math.abs(angOf(w) - angOf(v)) % Math.PI;
        raw = Math.min(raw, Math.PI - raw);
        if (raw < (12 * Math.PI) / 180) continue;
      }
      for (const e of [w.a, w.b]) {
        if (distToSeg(e, v) > w.thickness + v.thickness) continue;
        // 軸線の交点
        const r = { x: w.b.x - w.a.x, y: w.b.y - w.a.y };
        const q = { x: v.b.x - v.a.x, y: v.b.y - v.a.y };
        const den = r.x * q.y - r.y * q.x;
        let p = e;
        if (Math.abs(den) > 1e-6) {
          const tt = ((v.a.x - w.a.x) * q.y - (v.a.y - w.a.y) * q.x) / den;
          const ip = { x: w.a.x + r.x * tt, y: w.a.y + r.y * tt };
          if (Math.hypot(ip.x - e.x, ip.y - e.y) < w.thickness + v.thickness) p = ip;
        }
        const t = Math.max(w.thickness, v.thickness);
        if (out.some((o) => Math.hypot(o.p.x - p.x, o.p.y - p.y) < t)) continue;
        out.push({ p, t, w, v });
      }
    }
  }
  return out;
}

/** 手すり型の落下防止の種類（腰壁・壁は壁として作る） */
type RailKind = 'steel' | 'iron' | 'glass';

/**
 * 吹抜・階段の降り口の手すりを、折れ線 pts（床 fl）に沿って作る。
 *  - steel: 御社の施工事例の形 = 黒の細いフラットバーのフレーム。支柱 FB-12×38 @ ≤1.2m、上の手すり FB-12×44（H1100）、中ほどに横桟 FB-9×25 を 1 本。
 *    縦桟を細かく並べた手すりは御社の事例には無い（縦格子にしたいときは iron）
 *  - iron: 縦格子。20mm 角の支柱 @ ≤1.2m、上に平鋼 40×12、φ12 の細い丸棒 @100（すき間 110 以下。小さなお子さまのいるご家庭向け）
 *  - glass: 30mm 角の支柱 @ ≤1.5m、t12 のガラス全面、上の縁に細い平鋼
 * 支柱は両端・角（向きが 30° 以上変わる頂点）と、その間を等分した位置にだけ立てる
 * （曲がった縁を短い線分で読んだ図面でも、線分ごとに支柱が並ばない）
 */
function buildGuardPath(mb: MeshBuilder, kind: RailKind, pts: THREE.Vector3[], fl: number, key = 'f.metal') {
  // 同じ点の重なり・一直線上の途中の点を除く
  const P: THREE.Vector3[] = [];
  for (const p0 of pts) {
    const p = p0.clone().setY(fl);
    if (P.length && P[P.length - 1].distanceTo(p) < 0.01) continue;
    if (P.length >= 2) {
      const d0 = P[P.length - 1].clone().sub(P[P.length - 2]).normalize();
      const d1 = p.clone().sub(P[P.length - 1]).normalize();
      if (d0.dot(d1) > 0.9994) P.pop(); // 2° 未満
    }
    P.push(p);
  }
  if (P.length < 2) return;
  const segL: number[] = [];
  const segD: THREE.Vector3[] = [];
  let total = 0;
  for (let k = 0; k + 1 < P.length; k++) {
    const d = P[k + 1].clone().sub(P[k]);
    const l = d.length();
    segL.push(l);
    segD.push(d.normalize());
    total += l;
  }
  if (total < 0.15) return;
  const H = 1.1;
  /** 折れ線上の距離 s の点と、その区間の向き */
  const at = (s: number): { p: THREE.Vector3; d: THREE.Vector3 } => {
    let acc = 0;
    for (let k = 0; k < segL.length; k++) {
      if (s <= acc + segL[k] || k === segL.length - 1) return { p: P[k].clone().addScaledVector(segD[k], Math.max(0, Math.min(segL[k], s - acc))), d: segD[k] };
      acc += segL[k];
    }
    return { p: P[0].clone(), d: segD[0] };
  };
  // 支柱の位置（折れ線上の距離）: 両端（30mm 内側）・角・その間を pitch 以下に等分
  const pitch = kind === 'glass' ? 1.5 : 1.2;
  const end = Math.min(0.03, total / 4);
  const stops: number[] = [end];
  let acc = 0;
  for (let k = 1; k < P.length - 1; k++) {
    acc += segL[k - 1];
    if (segD[k - 1].dot(segD[k]) < 0.866 && acc > stops[stops.length - 1] + 0.15 && acc < total - end - 0.15) stops.push(acc);
  }
  stops.push(total - end);
  const posts: number[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const n = Math.max(1, Math.ceil((stops[i + 1] - stops[i] - 0.001) / pitch));
    for (let j = 0; j < n; j++) posts.push(stops[i] + ((stops[i + 1] - stops[i]) * j) / n);
  }
  posts.push(stops[stops.length - 1]);
  const postT = kind === 'steel' ? 0.012 : kind === 'iron' ? 0.02 : 0.03;
  const postW = kind === 'steel' ? 0.038 : postT;
  for (const sPos of posts) {
    const { p, d } = at(sPos);
    mb.box(key, p, d, postT, H - 0.012, postW);
  }
  // 線分ごとの横材。途中の頂点では、角が欠けないように幅の半分だけ延ばす
  for (let k = 0; k < segL.length; k++) {
    const ext0 = k > 0 ? 1 : 0;
    const ext1 = k < segL.length - 1 ? 1 : 0;
    /** 長さ方向に、途中の頂点の側だけ e ずつ延ばした横材 */
    const along = (matKey: string, y: number, h: number, w: number, e: number, trim = 0) => {
      const L = segL[k] + (ext0 + ext1) * e - trim;
      if (L < 0.02) return;
      const mid = P[k].clone().addScaledVector(segD[k], segL[k] / 2 + ((ext1 - ext0) * e) / 2);
      mb.box(matKey, mid.setY(y), segD[k], L, h, w);
    };
    if (kind === 'steel') {
      along(key, fl + H - 0.012, 0.012, 0.044, 0.022); // 上の手すり（フラットバーを平らに）
      along(key, fl + 0.55, 0.009, 0.025, 0.012); // 横桟 1 本
    } else if (kind === 'iron') {
      along(key, fl + H - 0.012, 0.012, 0.04, 0.02);
    } else {
      along('ext.glass', fl + 0.05, H - 0.09, 0.012, 0, 0.02);
      along(key, fl + H - 0.012, 0.012, 0.04, 0.02);
    }
  }
  // 縦格子の丸棒
  if (kind === 'iron') for (let sPos = 0.1; sPos < total - 0.05; sPos += 0.1) mb.cylinder(key, at(sPos).p.setY(fl + 0.02), 0.006, H - 0.05, 8, false);
}

/** 吹抜の縁の手すりの区間。階ごとに集めて、端がつながる区間を 1 本の手すりにまとめてから作る */
interface GuardSeg {
  kind: RailKind;
  a: THREE.Vector3;
  b: THREE.Vector3;
  fl: number;
}
let guardSegs: GuardSeg[] | null = null;

/** 曲がった手すりの続きの弦と、手すりの線の上に残った切れ端（core/guardRuns.ts）。その階の壁を作る直前に入れる */
let guardMates = new Set<string>();
let guardNubs = new Set<string>();
const noGuardRuns = () => !!(globalThis as { __NO_GUARD_RUNS?: boolean }).__NO_GUARD_RUNS;
const isRail = (g: VoidGuard | null) => g === 'steel' || g === 'iron' || g === 'glass';

/**
 * これ以降の buildVoidGuard を集め始める（flushGuards でまとめて作る）。
 * globalThis.__NO_GUARD_RUNS = true で元の動き（切れ端・重なり・途切れをそのまま立てる）
 */
function beginGuards(f: Floor, spec: BuilderSpec) {
  guardSegs = [];
  guardMates = new Set();
  guardNubs = new Set();
  if (noGuardRuns() || f.level < 2) return;
  guardMates = new Set(arcGuardMates(f.walls, (w) => isRail(voidGuardOfWall(f, w, spec))).map((w) => w.id));
  const rails = f.walls.filter((w) => guardMates.has(w.id) || isRail(voidGuardOfWall(f, w, spec)));
  if (!rails.length) return;
  for (const w of f.walls) {
    if (w.exterior || w.drawn === 'cut' || !(w.topMm != null && w.topMm <= 1200)) continue;
    if (isGuardNub(w, rails)) guardNubs.add(w.id);
  }
}

/** 集めた区間を、端がつながるものどうし 1 本の折れ線にまとめて作る（角・曲がった縁・途中で分かれた壁で、支柱が重ならないように） */
function flushGuards(mb: MeshBuilder) {
  const mm2 = (p: THREE.Vector3) => ({ x: p.x / MM, y: p.z / MM });
  const segs = noGuardRuns() ? (guardSegs ?? []) : cleanGuards((guardSegs ?? []).map((g) => ({ a: mm2(g.a), b: mm2(g.b), g }))).map((x) => x.g);
  guardSegs = null;
  // 辺ごとに室内側へ 60mm 寄せた区間どうしは、直角の角で端が 85mm 離れる
  const near = (p: THREE.Vector3, q: THREE.Vector3) => Math.hypot(p.x - q.x, p.z - q.z) < 0.1;
  /** 2 直線（p0→p1 と q0→q1）の交点（平面）。ほぼ平行なら null */
  const cross = (p0: THREE.Vector3, p1: THREE.Vector3, q0: THREE.Vector3, q1: THREE.Vector3): THREE.Vector3 | null => {
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const ex = q1.x - q0.x;
    const ez = q1.z - q0.z;
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-6 * Math.hypot(dx, dz) * Math.hypot(ex, ez) + 1e-9) return null;
    const t = ((q0.x - p0.x) * ez - (q0.z - p0.z) * ex) / den;
    return new THREE.Vector3(p0.x + dx * t, p0.y, p0.z + dz * t);
  };
  const used = segs.map(() => false);
  /** 点 p に端が付く区間（self 以外。同じ種類・同じ階） */
  const touchingAll = (p: THREE.Vector3, self: number) => segs.map((_, j) => j).filter((j) => j !== self && segs[j].kind === segs[self].kind && Math.abs(segs[j].fl - segs[self].fl) < 0.01 && (near(segs[j].a, p) || near(segs[j].b, p)));
  // 短い弦の並びの端では、隣の弦だけでなくその次の弦の端も 100mm 以内に入る。いちばん近い 1 本がはっきり近ければ、それだけにつなぐ
  const gapTo = (p: THREE.Vector3, j: number) => Math.min(Math.hypot(segs[j].a.x - p.x, segs[j].a.z - p.z), Math.hypot(segs[j].b.x - p.x, segs[j].b.z - p.z));
  const touching = (p: THREE.Vector3, self: number) => {
    const t = touchingAll(p, self);
    if (t.length < 2 || noGuardRuns()) return t;
    t.sort((u, v) => gapTo(p, u) - gapTo(p, v));
    return gapTo(p, t[1]) - gapTo(p, t[0]) > 0.01 ? t.slice(0, 1) : t;
  };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const pts = [segs[i].a.clone(), segs[i].b.clone()];
    // 両方向へ延ばす。3 本以上が集まる点（T 字）では止める
    for (const head of [false, true]) {
      let cur = i;
      for (;;) {
        const tip = head ? pts[0] : pts[pts.length - 1];
        const t = touching(tip, cur);
        if (t.length !== 1 || used[t[0]]) break;
        const j = t[0];
        used[j] = true;
        const [q0, q1] = near(segs[j].a, tip) && (noGuardRuns() || segs[j].a.distanceTo(tip) <= segs[j].b.distanceTo(tip)) ? [segs[j].a, segs[j].b] : [segs[j].b, segs[j].a];
        // 角: 2 本の線の交点に合わせる（端どうしが少し離れていても、手すりが辺と平行のまま角で出会う）
        const prev = head ? pts[1] : pts[pts.length - 2];
        const x = cross(prev, tip, q0, q1);
        if (x && Math.hypot(x.x - tip.x, x.z - tip.z) < 0.2) tip.copy(x);
        else if (!x && Math.hypot(q0.x - tip.x, q0.z - tip.z) > 0.01) {
          // 平行で少しずれている: 段を付けてつなぐ
          if (head) pts.unshift(q0.clone());
          else pts.push(q0.clone());
        }
        if (head) pts.unshift(q1.clone());
        else pts.push(q1.clone());
        cur = j;
      }
    }
    buildGuardPath(mb, segs[i].kind, pts, segs[i].fl);
  }
}

/** 手すり型の落下防止（鉄骨の細いフレーム・縦格子の丸棒・ガラス）を A→B（床 fl）に作る。集めている間は flushGuards でまとめて作る */
function buildVoidGuard(mb: MeshBuilder, kind: RailKind, A: THREE.Vector3, B: THREE.Vector3, fl: number) {
  if (guardSegs) {
    guardSegs.push({ kind, a: A.clone(), b: B.clone(), fl });
    return;
  }
  buildGuardPath(mb, kind, [A, B], fl);
}

/** 腰壁の上のガラス（H300）と細い黒の笠木 */
function voidGlassOnTop(mb: MeshBuilder, A: THREE.Vector3, B: THREE.Vector3, y: number) {
  const L = A.distanceTo(B);
  if (L < 0.1) return;
  const dir = new THREE.Vector3().subVectors(B, A).normalize();
  const mid = A.clone().addScaledVector(dir, L / 2);
  mb.box('ext.glass', mid.clone().setY(y), dir, L - 0.02, 0.3, 0.012);
  mb.box('ext.frame', mid.clone().setY(y + 0.3), dir, L, 0.03, 0.04);
}

/** 吹抜の落下防止の種類: 部屋ごとの指定（3D・方眼）が最優先。無ければテイスト（仕様）の既定（rail = スチール手すり） */
export function guardKindOf(r: Room | null | undefined, spec: BuilderSpec): VoidGuard {
  if (r?.voidGuard) return r.voidGuard;
  return spec.voidGuard === 'rail' ? 'steel' : spec.voidGuard;
}

/** 吹抜に面する壁 1 本の落下防止: 吹抜ごと・「納まり」の指定 → 図面の描き方（腰壁の 2 本線・高さの書き込み）→ テイストの既定 */
function wallGuardKind(w: Wall, r: Room | null | undefined, spec: BuilderSpec): VoidGuard {
  const drawn = w.guard === 'half' || w.topMm != null;
  if (drawn && !r?.voidGuard && !spec.voidGuardPicked && !(globalThis as { __NO_VOID_EDGE_WALLS?: boolean }).__NO_VOID_EDGE_WALLS) return 'half';
  return guardKindOf(r, spec);
}

/** ひと続きの縁を腰壁でそろえる（parser/voidEdges.ts の切り替えと同じ） */
const edgeEven = () => !(globalThis as { __NO_VOID_EDGE_EVEN?: boolean }).__NO_VOID_EDGE_EVEN;

/**
 * 壁の無い吹抜の縁（図面で手すりの細い線だけ、または何も描かれていない縁）にも仕様の落下防止を付ける。
 * 吹抜の多角形の辺ごとに、壁が沿っていなければ、外側（部屋側）に向けて手すり／腰壁／ガラス／壁を作る
 */
function buildVoidGuardsOnOpenEdges(mb: MeshBuilder, f: Floor, fl: number, spec: BuilderSpec, openings: Rect[], mids: Rect[] = [], holes: Rect[] = []) {
  if (f.level < 2) return;
  const distToSeg = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
    return Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
  };
  for (const r of f.rooms) {
    if (r.type !== 'void') continue;
    const poly = r.polygon;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      // 曲がった縁を短い線分で読んだ図面もある（事例36 2 階: 200mm 前後の線分が続く）。短い辺も、つながる手すりの一部として拾う
      if (len < 80) continue;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const ang = Math.atan2(q.y - p.y, q.x - p.x);
      // 曲がった手すりの脇に残る短い辺（角の切り欠き）は、壁から作る手すりが通っている
      if (!noGuardRuns() && len < 300 && f.walls.some((w) => (guardMates.has(w.id) || (edgeEven() ? voidGuardOfWall(f, w, spec) != null : isRail(voidGuardOfWall(f, w, spec)))) && distToSeg(mid, w.a, w.b) < 150)) continue;
      // 壁が沿っていれば buildWall 側で処理済み
      const hasWall = f.walls.some((w) => {
        let d = Math.abs(Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x) - ang) % Math.PI;
        d = Math.min(d, Math.PI - d);
        return d < (8 * Math.PI) / 180 && distToSeg(mid, w.a, w.b) < 150;
      });
      // 外向き（吹抜の外）を求め、その側が部屋なら落下防止が要る
      let nx = -(q.y - p.y) / len;
      let ny = (q.x - p.x) / len;
      if (pointInPolygon({ x: mid.x + nx * 150, y: mid.y + ny * 150 }, poly)) {
        nx = -nx;
        ny = -ny;
      }
      // 辺の途中までしか壁（手すり）が無い所は、残りの区間に付ける（以前は辺の真ん中だけを見ていて、壁が途中から始まる縁が
      // 0.8m 開いたままだった）。途中で開いた区間が階段の降り口なら付けない
      const spans: [number, number][] = noGuardRuns() || len < 600 ? (hasWall ? [] : [[0, 1]]) : hasWall ? uncoveredSpans({ a: p, b: q }, f.walls, 150, 300) : [[0, 1]];
      for (const [s0, s1] of withoutHoles(p, q, { x: nx * 200, y: ny * 200 }, spans, holes)) {
      const at = (t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      const c = at((s0 + s1) / 2);
      const other = roomAt(f, c.x + nx * 200, c.y + ny * 200);
      if (!other || other.type === 'void' || outdoorRoom(other)) continue;
      // 縁の外が、途中の高さの床から昇ってくる階段（この階の床は無い）
      if (mids.some((h) => c.x + nx * 200 > h.minX && c.x + nx * 200 < h.maxX && c.y + ny * 200 > h.minY && c.y + ny * 200 < h.maxY)) continue;
      if (hasWall && (other.type === 'stairs' || openings.some((h) => c.x + nx * 200 > h.minX && c.x + nx * 200 < h.maxX && c.y + ny * 200 > h.minY && c.y + ny * 200 < h.maxY))) continue;
      const A = V(at(s0).x * MM, 0, at(s0).y * MM);
      const B = V(at(s1).x * MM, 0, at(s1).y * MM);
      const dir = new THREE.Vector3().subVectors(B, A).normalize();
      const L = A.distanceTo(B);
      const midV = A.clone().addScaledVector(dir, L / 2);
      // 縁から部屋側へ少し（6cm）寄せて、床の小口に重ねない
      // （途中から始まる手すりの壁の続きなら、その壁と同じ線に）
      const inset = new THREE.Vector3(nx, 0, ny).multiplyScalar(hasWall ? 0 : 0.06);
      // 図の腰壁の続きの縁（parser/voidEdges.ts）は、人の指定が無ければ腰壁でそろえる
      const low = !r.voidGuard && !spec.voidGuardPicked && edgeEven() && !!r.lowEdges?.some((e) => e.i === i && (s0 + s1) / 2 > e.t0 && (s0 + s1) / 2 < e.t1);
      const kind = low ? 'half' : guardKindOf(r, spec);
      // 腰壁の天端も壁と同じ仕上げ（塗り回し）。以前は白い板の色で、グレーの壁の家では天端だけ白く浮いていた
      const wallKeys = ['int.wall', 'int.wall', 'int.wall', 'int.wall', 'int.wall', 'int.wall'];
      if (kind === 'half') {
        mb.box(wallKeys, midV.clone().add(inset).setY(fl), dir, L, 1.1, 0.12);
        // 木の見切りのテイスト: 腰壁の天端に木の笠木
        if (woodTrim) mb.box('int.woodTrim', midV.clone().add(inset).setY(fl + 1.1), dir, L + 0.02, 0.024, 0.14);
      } else if (kind === 'halfGlass') {
        mb.box(wallKeys, midV.clone().add(inset).setY(fl), dir, L, 0.9, 0.12);
        voidGlassOnTop(mb, A.clone().add(inset), B.clone().add(inset), fl + 0.9);
      } else if (kind === 'wall') mb.box(wallKeys, midV.clone().add(inset).setY(fl), dir, L, f.ceilingHeight * MM, 0.12);
      else buildVoidGuard(mb, kind, A.clone().add(inset), B.clone().add(inset), fl);
      }
    }
  }
}

/** 壁を開口部で分割して生成 */
/**
 * 1 本の壁のうち「吹抜とホール・LDK の境」になっている区間を切り出す（その区間は手すり・腰壁になる）。
 * 事例37の 2 階: 吹抜の下辺からホールと中庭の境まで 1 本の外壁として読めていたため、吹抜の縁まで外壁（天井までの壁）になっていた
 */
export function splitAtVoid(f: Floor, w: Wall, ops: Opening[]): { w: Wall; ops: Opening[] }[] {
  const whole = [{ w, ops }];
  if (f.level < 2 || !f.rooms.some((r) => r.type === 'void')) return whole;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 600) return whole;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const nx = -uy;
  const ny = ux;
  const off = w.thickness / 2 + 80;
  const openTypes = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'stairs', 'entrance', 'other'];
  const hit = (s: number) => {
    const p = { x: w.a.x + ux * s, y: w.a.y + uy * s };
    const rp = roomAt(f, p.x + nx * off, p.y + ny * off);
    const rm = roomAt(f, p.x - nx * off, p.y - ny * off);
    const vp = rp?.type === 'void';
    const vm = rm?.type === 'void';
    if (vp === vm) return false;
    const other = vp ? rm : rp;
    return !!other && openTypes.includes(other.type);
  };
  const step = 50;
  let t0 = -1;
  let t1 = -1;
  for (let s2 = step / 2; s2 < L; s2 += step) {
    if (hit(s2)) {
      if (t0 < 0) t0 = s2 - step / 2;
      t1 = s2 + step / 2;
    } else if (t0 >= 0) break;
  }
  if (t0 < 0 || t1 - t0 < 300) return whole;
  t0 = Math.max(0, t0);
  t1 = Math.min(L, t1);
  // 吹抜の縁の区間は室内の壁として扱う（外壁の扱いを外す）。前後の区間は元の壁のまま
  const sub = (a: number, b: number, inner: boolean): { w: Wall; ops: Opening[] } => ({
    w: {
      ...w,
      a: { x: w.a.x + ux * a, y: w.a.y + uy * a },
      b: { x: w.a.x + ux * b, y: w.a.y + uy * b },
      exterior: inner ? false : w.exterior,
      joinedA: a > 0 ? true : w.joinedA,
      joinedB: b < L ? true : w.joinedB,
    },
    // 開口は、中心のある区間に入れる（区間の端をまたぐ分は端で止める）。
    // 以前は区間にすっぽり入る開口だけ残していたので、吹抜の縁に少しはみ出した「建具なしの開口」が消えて、
    // ホールから階段の降り口が天井までの壁でふさがっていた（事例02 2 階: 開口 962mm、吹抜の縁は 910mm から）
    ops: ops
      .filter((o) => (o.t0 + o.t1) / 2 >= a && (o.t0 + o.t1) / 2 < b)
      .map((o) => ({ ...o, t0: Math.max(0, o.t0 - a), t1: Math.min(b - a, o.t1 - a) }))
      .filter((o) => o.t1 - o.t0 >= 300),
  });
  const out: { w: Wall; ops: Opening[] }[] = [];
  if (t0 > 50) out.push(sub(0, t0, false));
  out.push(sub(t0, t1, true));
  if (t1 < L - 50) out.push(sub(t1, L, false));
  return out;
}

/**
 * 1 本の壁のうち「バルコニーの縁（両側とも屋外 → 手すり壁 1.1m）」の区間と、室内に面する区間（天井までの外壁）が混ざっているときに分ける。
 * 事例06の 3 階: 南の外壁がバルコニー（西）とパントリー（東）にまたがって 1 本で読めていて、壁の中点がバルコニー側だったため
 * 全長が手すり壁になり、パントリーの外壁が無かった（外周の抜け 1.6m）。窓・戸の途中では切らない
 */
export function splitAtBalcony(f: Floor, w: Wall, ops: Opening[]): { w: Wall; ops: Opening[] }[] {
  const whole = [{ w, ops }];
  if (!f.rooms.some((r) => r.type === 'balcony')) return whole;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 600) return whole;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const nx = -uy;
  const ny = ux;
  const off = w.thickness / 2 + 80;
  const parapetAt = (s: number) => {
    const p = { x: w.a.x + ux * s, y: w.a.y + uy * s };
    const rp = roomAt(f, p.x + nx * off, p.y + ny * off);
    const rm = roomAt(f, p.x - nx * off, p.y - ny * off);
    const openPlus = (w.exterior && w.outsideSign === 1) || !rp || outdoorRoom(rp);
    const openMinus = (w.exterior && w.outsideSign === -1) || !rm || outdoorRoom(rm);
    return openPlus && openMinus && (rp?.type === 'balcony' || rm?.type === 'balcony') && w.balconyEdge !== 'wall';
  };
  const step = 50;
  const runs: { a: number; b: number; par: boolean }[] = [];
  for (let s = step / 2; s < L; s += step) {
    const par = parapetAt(s);
    const a = s - step / 2;
    const b = Math.min(L, s + step / 2);
    const last = runs[runs.length - 1];
    if (last && last.par === par) last.b = b;
    else runs.push({ a, b, par });
  }
  // 150mm 未満の区間は隣に吸収（壁厚の分だけ判定がずれる所）
  const merged: { a: number; b: number; par: boolean }[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && (r.b - r.a < 150 || last.b - last.a < 150)) {
      if (last.b - last.a < 150 && r.b - r.a >= 150) last.par = r.par;
      last.b = r.b;
    } else if (last && last.par === r.par) last.b = r.b;
    else merged.push({ ...r });
  }
  if (merged.length < 2) return whole;
  // 窓・戸の途中で切らない（境を開口の端へ寄せる）
  for (let i = 1; i < merged.length; i++) {
    const s = merged[i].a;
    const o = ops.find((x) => x.t0 < s - 1 && x.t1 > s + 1);
    if (o) {
      const to = s - o.t0 < o.t1 - s ? o.t0 : o.t1;
      merged[i - 1].b = to;
      merged[i].a = to;
    }
  }
  const sub = (a: number, b: number): { w: Wall; ops: Opening[] } => ({
    w: { ...w, a: { x: w.a.x + ux * a, y: w.a.y + uy * a }, b: { x: w.a.x + ux * b, y: w.a.y + uy * b }, joinedA: a > 0 ? true : w.joinedA, joinedB: b < L ? true : w.joinedB },
    ops: ops.filter((o) => o.t0 >= a - 1 && o.t1 <= b + 1).map((o) => ({ ...o, t0: o.t0 - a, t1: o.t1 - a })),
  });
  return merged.filter((r) => r.b - r.a > 20).map((r) => sub(r.a, r.b));
}

/**
 * 1 本の間仕切り壁が LDK・居間と隣の部屋にまたがっているとき、LDK・居間に面する区間（開口なし・2.2m 超）を切り出す。
 * アクセントの面を部屋の入隅で止めるため。切らないと、隣の収納の中まで同じ石・タイルが続くか、
 * 「部屋に面していない所がある」として候補から外れて、その部屋のアクセントが 0 面になる（提案図の 1 階: LDK と収納の間仕切りが 1 本で読めていた）
 */
export function splitAtAccentRoom(f: Floor, w: Wall, ops: Opening[]): { w: Wall; ops: Opening[] }[] {
  const whole = [{ w, ops }];
  if (w.exterior || w.arc || isArcChord(w) || w.accent !== undefined || (w.topMm != null && w.topMm < 1800)) return whole;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < ACCENT_MIN_MM + 300) return whole;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const off = w.thickness / 2 + 80;
  const step = 50;
  const cuts = new Set<number>();
  for (const sign of [1, -1]) {
    const runs: { a: number; b: number; r: Room | null }[] = [];
    for (let s = step / 2; s < L; s += step) {
      const r = roomAt(f, w.a.x + ux * s - uy * sign * off, w.a.y + uy * s + ux * sign * off);
      const last = runs[runs.length - 1];
      if (last && last.r === r) last.b = Math.min(L, s + step / 2);
      else runs.push({ a: s - step / 2, b: Math.min(L, s + step / 2), r });
    }
    for (const run of runs) {
      if (!run.r || (run.r.type !== 'ldk' && run.r.type !== 'living')) continue;
      if (run.b - run.a <= ACCENT_MIN_MM) continue;
      // 全長がその部屋に面している壁は、切らなくてよい
      if (run.a < 100 && run.b > L - 100) continue;
      // 区間に開口がかかる壁は、どのみちアクセントの候補にならない（開口の途中でも切らない）
      if (ops.some((o) => o.t1 > run.a + 1 && o.t0 < run.b - 1)) continue;
      if (run.a >= 100) cuts.add(run.a);
      if (run.b <= L - 100) cuts.add(run.b);
    }
  }
  if (!cuts.size) return whole;
  const ts = [0, ...[...cuts].sort((p, q) => p - q), L];
  const out: { w: Wall; ops: Opening[] }[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const a = ts[i];
    const b = ts[i + 1];
    if (b - a < 20) continue;
    out.push({
      w: { ...w, a: { x: w.a.x + ux * a, y: w.a.y + uy * a }, b: { x: w.a.x + ux * b, y: w.a.y + uy * b }, joinedA: a > 0 ? true : w.joinedA, joinedB: b < L ? true : w.joinedB },
      // 開口は、中心のある区間に入れる
      ops: ops.filter((o) => (o.t0 + o.t1) / 2 >= a && (o.t0 + o.t1) / 2 < b).map((o) => ({ ...o, t0: Math.max(0, o.t0 - a), t1: Math.min(b - a, o.t1 - a) })),
    });
  }
  return out;
}

/**
 * 手で足した庇（model.canopies）: 壁の外面に取り付く薄い板。先端がわずかに下がる（既定 0.5 寸）。
 * 黒い薄い板（鼻隠しと同じ色）に、壁との取り付きの水切り
 */
function buildCanopies(mb: MeshBuilder, model: BuildingModel, f: Floor, fl: number) {
  for (const c of model.canopies ?? []) {
    if (c.level !== f.level) continue;
    const w = f.walls.find((x) => x.id === c.wallId);
    if (!w) continue;
    const A = V(w.a.x * MM, 0, w.a.y * MM);
    const B = V(w.b.x * MM, 0, w.b.y * MM);
    const L = A.distanceTo(B);
    if (L < 0.05) continue;
    const dir = B.clone().sub(A).normalize();
    const nW = V(-dir.z, 0, dir.x);
    const t = w.thickness * MM;
    const [t0, t1] = canopySpan(c, L / MM).map((v) => v * MM);
    if (t1 - t0 < 0.2) continue;
    const mid = A.clone().addScaledVector(dir, (t0 + t1) / 2);
    // 外向き: 壁の外向きの印、無ければ外形の内外（外形が無ければ部屋の無い側）
    let sg = w.outsideSign ?? 0;
    if (!sg) {
      const inside = (s: number) => {
        const q = mid.clone().addScaledVector(nW, s * (t / 2 + 0.35));
        return f.outline.length ? f.outline.some((l) => pointInPolygon({ x: q.x / MM, y: q.z / MM }, l)) : !!roomAt(f, q.x / MM, q.z / MM);
      };
      sg = inside(1) && !inside(-1) ? -1 : 1;
    }
    const out = nW.clone().multiplyScalar(sg);
    const depth = Math.max(0.3, c.depth * MM);
    const thick = (c.thickness ?? 120) * MM;
    const slope = (c.pitch ?? 0.5) / 10;
    const yWall = fl + c.bottomMm * MM;
    const yTip = yWall - depth * slope;
    const half = dir.clone().multiplyScalar((t1 - t0) / 2);
    const back = mid.clone().addScaledVector(out, t / 2 - 0.02);
    const front = back.clone().addScaledVector(out, depth);
    const b0 = back.clone().sub(half).setY(yWall);
    const b1 = back.clone().add(half).setY(yWall);
    const f0 = front.clone().sub(half).setY(yTip);
    const f1 = front.clone().add(half).setY(yTip);
    const up = V(0, thick, 0);
    const key = 'ext.canopy';
    const tilt = V(out.x * slope, 1, out.z * slope).normalize();
    mb.polygon(CANOPY_SOFFIT_KEY, [b0, b1, f1, f0], tilt.clone().negate(), dir, out); // 下面（軒天）: 木の板
    mb.polygon(key, [b0.clone().add(up), b1.clone().add(up), f1.clone().add(up), f0.clone().add(up)], tilt); // 上面
    mb.polygon(key, [f0, f1, f1.clone().add(up), f0.clone().add(up)], out); // 先端
    mb.polygon(key, [b0, f0, f0.clone().add(up), b0.clone().add(up)], dir.clone().negate()); // 脇
    mb.polygon(key, [b1, f1, f1.clone().add(up), b1.clone().add(up)], dir); // 脇
    // 壁との取り付き（水切り）
    mb.box('ext.frame', mid.clone().addScaledVector(out, t / 2 + 0.01).setY(yWall + thick), dir, t1 - t0 + 0.04, 0.03, 0.06);
  }
}

/** ガレージ（土間）の通用口か: 勝手口（service）で、戸のどちらかの側がビルトインガレージ。戸はガレージの土間から立ち上げる */
function isGarageServiceDoor(f: Floor, w: Wall, o: Opening): boolean {
  return o.kind === 'door' && !!o.service && w.exterior && f.level === 1 && besideGarage(f, w, o);
}

/**
 * 玄関ドアを土間の高さに下げる量（mm、0 以下。スイッチ entryLevel）。ドアの下端・壁の穴・基礎の切り欠きの 3 か所で同じ値を使う
 * （前は、ドアだけが下がり、壁の穴と基礎は床の高さのままで、ドアの上にすき間、下に基礎の立ち上がりが見えていた）。
 * 壁の outsideSign は逆のことがあるので、外形の内外で確かめてから、室内側の部屋の床の下がりを見る
 */
function entryDropMm(f: Floor, w: Wall, o: Opening): number {
  if (f.level !== 1 || !w.exterior || isGarageServiceDoor(f, w, o) || (o.kind !== 'entrance' && o.kind !== 'door') || o.sill > 50 || !focusOn('entryLevel')) return 0;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const n = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
  const m = { x: w.a.x + ((w.b.x - w.a.x) * (o.t0 + o.t1)) / 2 / L, y: w.a.y + ((w.b.y - w.a.y) * (o.t0 + o.t1)) / 2 / L };
  const at = (sg: number, d: number) => ({ x: m.x + n.x * sg * (w.thickness / 2 + d), y: m.y + n.y * sg * (w.thickness / 2 + d) });
  const within = (sg: number) => f.outline.some((l) => pointInPolygon(at(sg, 350), l));
  const out = within(1) !== within(-1) ? (within(1) ? -1 : 1) : (w.outsideSign ?? 1);
  const q = at(out, 300);
  const beyond = roomAt(f, q.x, q.y);
  if (o.kind === 'door' && beyond && !(outdoorRoom(beyond) && beyond.type !== 'balcony')) return 0;
  const i = at(-out, 300);
  return Math.min(0, roomFloorOffsetMm(roomAt(f, i.x, i.y)));
}

/** 点から多角形の縁までの距離（mm）。中なら 0 */
function distToPolygon(p: { x: number; y: number }, poly: { x: number; y: number }[]): number {
  if (pointInPolygon(p, poly)) return 0;
  return Math.min(
    ...poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length];
      const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2));
      return Math.hypot(a.x + (b.x - a.x) * t - p.x, a.y + (b.y - a.y) * t - p.y);
    }),
  );
}

/**
 * 図面の線から立てる外の土間・段。土間の高さに下げた玄関ドア（entryLevel）の前は、ポーチもドアの下端から 30mm 下にそろえる
 * （前は床から 30mm 下のままで、ドアの足元が 15cm 埋まっていた）。つながった土間と段は、ひとまとまりで下げる
 */
export function drawnStepsOf(model: BuildingModel): ReturnType<typeof stepSolidsOf> {
  const f = groundFloorOf(model);
  const low = f ? entryGaps(f) : [];
  const steps = (f?.exterior?.steps ?? []).filter((s) => s.for === 'door' && s.polygon.length >= 3);
  if (!low.length || !steps.length) return stepSolidsOf(model);
  const drop = new Map<unknown, number>();
  for (const g of low) {
    const mid = { x: (g.a.x + g.b.x) / 2 / MM, y: (g.a.z + g.b.z) / 2 / MM };
    const queue = steps.filter((s) => distToPolygon(mid, s.polygon) < g.t / MM / 2 + 250);
    for (let s = queue.pop(); s; s = queue.pop()) {
      if (drop.has(s.polygon)) continue;
      drop.set(s.polygon, -g.drop * MM);
      const near = s;
      queue.push(...steps.filter((q) => !drop.has(q.polygon) && (q.polygon.some((p) => distToPolygon(p, near.polygon) < 60) || near.polygon.some((p) => distToPolygon(p, q.polygon) < 60))));
    }
  }
  return stepSolidsOf(model, (polygon) => drop.get(polygon) ?? 0);
}

/** 土間の高さに下げた玄関ドアの口（床の板の縁・基礎の帯を、ここで切る） */
function entryGaps(f: Floor): { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3; t: number; drop: number }[] {
  return f.openings.flatMap((o) => {
    const w = f.walls.find((x) => x.id === o.wallId);
    const drop = w ? entryDropMm(f, w, o) : 0;
    if (!w || drop >= 0) return [];
    const A = V(w.a.x * MM, 0, w.a.y * MM);
    const dir = new THREE.Vector3(w.b.x - w.a.x, 0, w.b.y - w.a.y).normalize();
    return [{ a: A.clone().addScaledVector(dir, o.t0 * MM), b: A.clone().addScaledVector(dir, o.t1 * MM), dir, t: w.thickness * MM, drop }];
  });
}

/** 前面が開いた車庫（シャッターの無いビルトインガレージ）の間口か。切り替え: globalThis.__NO_OPEN_GARAGE_GATE */
function isOpenGarageFront(f: Floor, w: Wall, o: Opening): boolean {
  if ((globalThis as { __NO_OPEN_GARAGE_GATE?: boolean }).__NO_OPEN_GARAGE_GATE) return false;
  return o.kind === 'open' && w.exterior && f.level === 1 && o.t1 - o.t0 >= 2200 && besideGarage(f, w, o);
}

/** 開口のどちらかの側が、家に組み込まれた車庫か */
function besideGarage(f: Floor, w: Wall, o: Opening): boolean {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const c = { x: w.a.x + ux * ((o.t0 + o.t1) / 2), y: w.a.y + uy * ((o.t0 + o.t1) / 2) };
  const off = w.thickness / 2 + 300;
  return [1, -1].some((sg) => isBuiltinGarage(roomAt(f, c.x - uy * sg * off, c.y + ux * sg * off)));
}

/** アクセントにする面の最小の幅（これより短い壁は、柱型や袖壁に見える） */
const ACCENT_MIN_MM = 2200;
/**
 * テレビを掛けた壁だけは、1 間（1.82m）の壁でも 1 面として選ぶ（テレビの幅より広く、テレビの背中の面として読める）。
 * テレビがその壁に付いているとき（壁の面から 400mm 以内）に限る
 */
const ACCENT_TV_MIN_MM = 1600;
const ACCENT_TV_NEAR_MM = 400;

/**
 * LDK・居間のアクセントの壁を、1 室につき 1 面だけ選ぶ（御社のご提案: アクセントは 1 室 1 面で、入隅から入隅・床から天井まで。
 * 以前は「開口の無い 2.2m 超の室内壁」を全部アクセントにしていて、濃い面が 2〜3 枚出て色の比率が崩れていた。STYLE 8 章）。
 *  - 面 = その部屋に面する、同じ直線の上でつながった壁の並び（入隅から入隅）。並びのどこかに窓・戸・腰壁があれば候補にしない
 *  - 手で指定した壁（w.accent = true）がその部屋にあれば、自動では足さない（false の壁は候補から外す）
 *  - 選ぶ順: テレビの壁（hints に近い面。外壁の室内側でも、開口が無ければよい） → いちばん長い間仕切り壁の面 → 窓の無い外壁の室内側の面
 *  - 隣の部屋まで 1 本で続く間仕切り壁は、先に splitAtAccentRoom で部屋の境で分けておく
 * 戻り値: 壁（分割後）→ アクセントにする側（法線の向き ±1）
 */
export function accentFacesOf(f: Floor, pieces: { w: Wall; ops: Opening[] }[], hints: { x: number; y: number }[] = [], spec: BuilderSpec = BUILDER_SPECS[0]): Map<Wall, Set<1 | -1>> {
  const out = new Map<Wall, Set<1 | -1>>();
  type Seg = { w: Wall; sign: 1 | -1; ok: boolean; a: Vec2; b: Vec2; L: number; dx: number; dy: number; nx: number; ny: number };
  const byRoom = new Map<Room, Seg[]>();
  const manual = new Set<Room>();
  for (const { w, ops } of pieces) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 1 || w.arc || isArcChord(w)) continue;
    const dx = (w.b.x - w.a.x) / L;
    const dy = (w.b.y - w.a.y) / L;
    for (const sign of [1, -1] as const) {
      if (w.exterior && w.outsideSign === sign) continue;
      const nx = -dy * sign;
      const ny = dx * sign;
      const at = (t: number) => roomAt(f, w.a.x + dx * L * t + nx * (w.thickness / 2 + 80), w.a.y + dy * L * t + ny * (w.thickness / 2 + 80));
      const r = at(0.5);
      if (!r || (r.type !== 'ldk' && r.type !== 'living')) continue;
      if (!w.exterior && w.accent === true) manual.add(r);
      // 壁の全長がその部屋に面していること（隣の部屋まで続く壁を、端まで塗らない）
      const whole = at(0.15) === r && at(0.85) === r;
      // 吹抜に面して手すりだけになる壁（buildWall が壁を立てない）は、面にならない
      const guardOnly = () => ['steel', 'iron', 'glass'].includes(voidGuardOf(f, w, spec, ...wallSideRooms(f, w)));
      const ok = whole && ops.length === 0 && !(w.topMm != null && w.topMm < 1800) && (w.exterior || w.accent === undefined) && !guardOnly();
      const seg: Seg = { w, sign, ok, a: w.a, b: w.b, L, dx, dy, nx, ny };
      const list = byRoom.get(r);
      if (list) list.push(seg);
      else byRoom.set(r, [seg]);
    }
  }
  for (const [r, segs] of byRoom) {
    if (manual.has(r)) continue;
    // 同じ直線の上でつながる壁をまとめる
    const group: number[] = segs.map((_, i) => i);
    const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++) {
        const p = segs[i];
        const q = segs[j];
        if (p.nx * q.nx + p.ny * q.ny < 0.999) continue;
        // 面の位置（法線の向きの距離）が同じ = 同じ面
        const off = (s: Seg) => (s.a.x + s.nx * (s.w.thickness / 2)) * s.nx + (s.a.y + s.ny * (s.w.thickness / 2)) * s.ny;
        if (Math.abs(off(p) - off(q)) > 40) continue;
        const touch = [p.a, p.b].some((u) => [q.a, q.b].some((v) => Math.hypot(u.x - v.x, u.y - v.y) < 200));
        if (touch) group[find(i)] = find(j);
      }
    const faces = new Map<number, Seg[]>();
    segs.forEach((sg, i) => {
      const g = find(i);
      const list = faces.get(g);
      if (list) list.push(sg);
      else faces.set(g, [sg]);
    });
    const allFaces = [...faces.values()].filter((fs) => fs.every((sg) => sg.ok)).map((fs) => ({ fs, len: fs.reduce((a, sg) => a + sg.L, 0), interior: fs.every((sg) => !sg.w.exterior) }));
    const cands = allFaces.filter((c) => c.len > ACCENT_MIN_MM);
    // テレビを掛けた壁だけは、もう少し短い面（1 間）も候補にする
    const short = allFaces.filter((c) => c.len > ACCENT_TV_MIN_MM && c.len <= ACCENT_MIN_MM);
    if (!cands.length && !short.length) continue;
    // テレビの壁: この部屋の中のテレビから 700mm 以内の面
    const distTo = (fs: Seg[], h: { x: number; y: number }) =>
      Math.min(
        ...fs.map((sg) => {
          const t = Math.max(0, Math.min(sg.L, (h.x - sg.a.x) * sg.dx + (h.y - sg.a.y) * sg.dy));
          return Math.hypot(h.x - sg.a.x - sg.dx * t, h.y - sg.a.y - sg.dy * t) - sg.w.thickness / 2;
        }),
      );
    const mine = hints.filter((h) => pointInPolygon(h, r.polygon));
    let pick: (typeof cands)[number] | undefined;
    for (const h of mine) {
      const near = [...cands.map((c) => ({ c, d: distTo(c.fs, h), lim: 700 })), ...short.map((c) => ({ c, d: distTo(c.fs, h), lim: ACCENT_TV_NEAR_MM }))].filter((x) => x.d < x.lim).sort((a, b) => a.d - b.d)[0];
      if (near) {
        pick = near.c;
        break;
      }
    }
    // テレビが無い（まだ置いていない）部屋は、いちばん長い開口の無い間仕切り壁。それも無ければ、窓の無い外壁の内側の面
    pick ??= cands.filter((c) => c.interior).sort((a, b) => b.len - a.len)[0] ?? cands.sort((a, b) => b.len - a.len)[0];
    if (!pick) continue;
    for (const sg of pick.fs) {
      const set = out.get(sg.w);
      if (set) set.add(sg.sign);
      else out.set(sg.w, new Set([sg.sign]));
    }
  }
  return out;
}

/**
 * アクセントの素材（int.accent）の面がある部屋の id。buildBuilding と同じ決め方（部屋の境で分けてから accentFacesOf。
 * 手で指定した壁は、その両側の部屋）。写真仕上げの説明文で、アクセントの面が無い部屋のカットに
 * 「アクセントの壁」の文を書かないために使う（面の無い部屋に書くと、仕上げで濃い壁が足される）
 */
export function accentRoomIdsOf(model: BuildingModel, hints: { level: number; x: number; y: number }[] = [], spec: BuilderSpec = BUILDER_SPECS[0]): Set<string> {
  const ids = new Set<string>();
  // 3D と同じ形（柱の印・R 壁・壁の端・中庭の直しを通したモデル）・同じ分け方で数える
  model = modelForBuild(model);
  for (const f of model.floors) {
    const pieces = f.walls
      .filter((w0) => !outlineStub(f, w0))
      .flatMap((w0) => {
        const ops0 = f.openings
          .filter((o) => o.wallId === w0.id)
          .map((o) => ({ ...o, ...effectiveOpening(o, f.ceilingHeight, spec) }))
          .sort((a, b) => a.t0 - b.t0);
        return splitAtVoid(f, w0, ops0)
          .flatMap((p) => splitAtBalcony(f, p.w, p.ops))
          .flatMap((p) => splitAtAccentRoom(f, p.w, p.ops))
          .flatMap((p) => splitWallAtCourt(f, p.w, p.ops));
      });
    const sides = accentFacesOf(f, pieces, hints.filter((h) => h.level === f.level), spec);
    for (const { w } of pieces) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) continue;
      const nx = -(w.b.y - w.a.y) / L;
      const ny = (w.b.x - w.a.x) / L;
      const manual = !w.exterior && w.accent === true;
      const auto = w.accent === undefined || w.exterior ? sides.get(w) : undefined;
      for (const sign of [1, -1] as const) {
        if (!manual && !auto?.has(sign)) continue;
        if (w.exterior && w.outsideSign === sign) continue;
        const r = roomAt(f, (w.a.x + w.b.x) / 2 + nx * sign * (w.thickness / 2 + 80), (w.a.y + w.b.y) / 2 + ny * sign * (w.thickness / 2 + 80));
        // 浴室の壁・屋外の側は、アクセントの素材にならない（buildWall の sideKey と同じ）
        if (!r || outdoorRoom(r) || r.type === 'bath') continue;
        ids.add(r.id);
      }
    }
  }
  return ids;
}

/**
 * 吹抜に面する上階の壁を、何として立てるか（仕様で 鉄骨手すり／腰壁／腰壁＋ガラス／壁。片側が吹抜、反対側が部屋のとき）。
 * 'steel'・'iron'・'glass' は壁を立てずに手すりだけ（buildWall）。アクセントの面にも選ばない（accentFacesOf）
 */
function voidGuardOf(f: Floor, w: Wall, spec: BuilderSpec, rPlus: Room | null | undefined, rMinus: Room | null | undefined): VoidGuard {
  if (guardMates.has(w.id)) return guardKindOf(rPlus?.type === 'void' ? rPlus : rMinus?.type === 'void' ? rMinus : null, spec);
  const facesOutdoor = outdoorRoom(rPlus ?? null) || outdoorRoom(rMinus ?? null);
  const voidPlus = rPlus?.type === 'void';
  const voidMinus = rMinus?.type === 'void';
  // 手すり・腰壁にするのは、吹抜とホール・廊下・LDK など開いた場所の境だけ。寝室・子供室・収納・水まわりとの境は
  // 図面どおり天井までの壁（以前は吹抜に面する壁をすべて手すりにしていて、洋室の壁が消えて手すりが続いていた）
  const other = voidPlus ? rMinus : rPlus;
  const openSide = !!other && ['hall', 'ldk', 'living', 'dining', 'kitchen', 'stairs', 'entrance', 'other'].includes(other.type);
  const voidEdge = f.level >= 2 && voidPlus !== voidMinus && !w.exterior && !facesOutdoor && openSide && w.drawn !== 'cut';
  return voidEdge ? wallGuardKind(w, voidPlus ? rPlus : rMinus, spec) : 'wall';
}

/** 壁の左右の部屋（壁の真ん中から、面の 80mm 外の点で見る。buildWall と同じ） */
function wallSideRooms(f: Floor, w: Wall): [Room | null | undefined, Room | null | undefined] {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const nx = -(w.b.y - w.a.y) / L;
  const ny = (w.b.x - w.a.x) / L;
  const at = (sign: 1 | -1) => roomAt(f, (w.a.x + w.b.x) / 2 + nx * sign * (w.thickness / 2 + 80), (w.a.y + w.b.y) / 2 + ny * sign * (w.thickness / 2 + 80));
  return [at(1), at(-1)];
}

/** 上の階の部屋の下に入る外壁の天端を、床の面より下げる量（m） */
const UNDER_FLOOR = 0.006;

/**
 * 上の階の部屋の真下を通る外壁か（上の階が張り出した家・引っ込んだ家）。外壁の天端は上の階の床と同じ高さなので、部屋の中を通る所では
 * 床材と面が重なり、寝室の床にグレーの帯（壁の天端）が見えていた。壁の芯が、上の階の部屋の縁から壁の半分 + 30mm より内側に入る所があれば true。
 * globalThis.__NO_WALL_UNDER_FLOOR = true で切る
 */
export function underUpperRoom(model: BuildingModel, f: Floor, w: Wall): boolean {
  if ((globalThis as { __NO_WALL_UNDER_FLOOR?: boolean }).__NO_WALL_UNDER_FLOOR) return false;
  const upper = model.floors[model.floors.indexOf(f) + 1];
  if (!upper) return false;
  const edge = w.thickness / 2 + 30;
  const inside = (x: number, y: number) =>
    upper.rooms.some((r) => {
      if (r.type === 'void' || r.polygon.length < 3 || !pointInPolygon({ x, y }, r.polygon)) return false;
      return r.polygon.every((a, i) => {
        const b = r.polygon[(i + 1) % r.polygon.length];
        const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / L2));
        return Math.hypot(x - a.x - t * (b.x - a.x), y - a.y - t * (b.y - a.y)) >= edge;
      });
    });
  const n = Math.max(2, Math.ceil(Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) / 300));
  for (let i = 0; i <= n; i++) if (inside(w.a.x + ((w.b.x - w.a.x) * i) / n, w.a.y + ((w.b.y - w.a.y) * i) / n)) return true;
  return false;
}

/**
 * 張り出し（下の階の壁が無い所）の外壁を、床の小口の下（軒天の 5mm 下）まで下ろす。床の小口は外壁の芯にあるので、下ろさないと
 * 外壁の下の面が 80mm の棚になって残り、張り出しの下の際に黒い点線が走る。globalThis.__NO_OVERHANG_SKIRT = true で元の動き
 */
function buildOverhangSkirt(mb: MeshBuilder, model: BuildingModel, f: Floor, w: Wall, fl: number, key: string) {
  const lower = model.floors[model.floors.indexOf(f) - 1];
  // 1 階の足元は基礎の帯が受ける（地下のある家で、帯の上に重ねない）
  if (!lower || f.level < 2 || !w.exterior || isArcChord(w) || (globalThis as { __NO_OVERHANG_SKIRT?: boolean }).__NO_OVERHANG_SKIRT) return;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 100) return;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const near = w.thickness;
  /** 壁の芯の点の下に、下の階（外形の中・外形の壁）が無いか */
  const open = (s: number) => {
    const p = { x: w.a.x + ux * s, y: w.a.y + uy * s };
    if (insideLoops(p, lower.outline)) return false;
    return !lower.outline.some((l) => l.some((a, i) => {
      const b = l[(i + 1) % l.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(a.x + dx * u - p.x, a.y + dy * u - p.y) < near;
    }));
  };
  const n = Math.max(1, Math.ceil(L / 50));
  let from: number | null = null;
  for (let k = 0; k <= n; k++) {
    const on = k < n && open((L * (k + 0.5)) / n);
    if (on && from == null) from = (L * k) / n;
    if (on || from == null) continue;
    // 下の階の壁に当たる側は、その壁の中まで延ばす
    const s0 = from < 1 ? 0 : Math.max(0, from - near);
    const s1 = k === n ? L : Math.min(L, (L * k) / n + near);
    from = null;
    if (s1 - s0 < 100) continue;
    const c = V((w.a.x + (ux * (s0 + s1)) / 2) * MM, fl - 0.255, (w.a.y + (uy * (s0 + s1)) / 2) * MM);
    mb.box([key, key, null, key, key, key], c, V(ux, 0, uy), (s1 - s0) * MM, 0.255, w.thickness * MM);
  }
}

/** 地下の壁・部屋の上（外形から 20mm まで）か。図面座標 mm。outline は地下の階の外形、half は地下の外壁の半分の厚み */
function overBasement(p: { x: number; y: number }, outline: Vec2[][], half: number): boolean {
  if (insideLoops(p, outline)) return true;
  return outline.some((l) => l.some((a, i) => {
    const b = l[(i + 1) % l.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(a.x + dx * u - p.x, a.y + dy * u - p.y) < half + 20;
  }));
}
/** 1 階のすぐ下の地下の外形と、地下の外壁の半分の厚み。地下が無ければ null。globalThis.__NO_BASE_OVER_BASEMENT = true で無いことにする（元の動き） */
function basementUnder(model: BuildingModel, f: Floor): { outline: Vec2[][]; half: number } | null {
  if (f.level !== 1 || (globalThis as { __NO_BASE_OVER_BASEMENT?: boolean }).__NO_BASE_OVER_BASEMENT) return null;
  const b = model.floors.find((x) => x.level === 0);
  const outline = b?.outline.filter((l) => l.length >= 3) ?? [];
  return b && outline.length ? { outline, half: Math.max(150, ...b.walls.filter((w) => w.exterior).map((w) => w.thickness)) / 2 } : null;
}
/** 線分の、地下の上に乗らない区間（始点からの長さ mm）。両端は地下の側へ 20mm 延ばす（継ぎ目を空けない） */
function runsOffBasement(a: Vec2, b: Vec2, under: { outline: Vec2[][]; half: number }): [number, number][] {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(L / 25));
  const out: [number, number][] = [];
  let from: number | null = null;
  for (let k = 0; k <= n; k++) {
    const t = (k + 0.5) / n;
    const off = k < n && !overBasement({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, under.outline, under.half);
    if (off && from == null) from = (L * k) / n;
    if (off || from == null) continue;
    out.push([from < 1 ? 0 : from - 20, k === n ? L : (L * k) / n + 20]);
    from = null;
  }
  return out;
}
/**
 * 地面まで下ろす壁（庭の壁・両側とも屋外の壁）の、地下に乗らない区間。地下に乗る所は、ほかの外壁と同じく地下の壁の天端で止める
 * （地面まで下ろすと、地下のコンクリートの壁と同じ平面で重なり、まだらな帯になる）。どこも乗らなければ undefined
 */
const groundRuns = new WeakMap<Wall, [number, number][]>();
function groundRunsOverBasement(model: BuildingModel, f: Floor, w: Wall): [number, number][] | undefined {
  const under = basementUnder(model, f);
  if (!under) return undefined;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const runs = runsOffBasement(w.a, w.b, under);
  return runs.length === 1 && runs[0][0] === 0 && runs[0][1] === L ? undefined : runs;
}

/** 上の階の外形の真下にあって上の階を受ける壁（塀にしない）。壁を作る直前に入れる。globalThis.__NO_CARRY_WALLS = true で元の動き（離れた壁はすべて塀） */
const carryingWalls = new WeakSet<Wall>();
/** 外壁の室内側の面を、隣の壁につながる端で短くする長さ（m） */
const INNER_END_TRIM = 0.02;
/** 壁の面の継ぎ目を重ねる長さ（m） */
const SEAM_LAP = 0.0015;

/** スキップフロアに接する壁の足元・頭（buildBuilding のたびに入れ直す） */
let skipWalls = new Map<Wall, SkipWallMod>();

/** 立てた壁の下端・天端（m）と、両面・天端の仕上げ。斜めの角のくさびを、つながる壁と同じ高さ・同じ仕上げで埋めるのに使う */
const wallShells = new WeakMap<Wall, { bottom: number; top: number; kPlus: string; kMinus: string; topKey: string }>();

/** 斜めの角のくさび（留めの先）を、四角柱で埋める。壁の箱に隠れる内側の面は張らない。inset・lap は miterKite と同じ（mm） */
function buildMiterCorner(mb: MeshBuilder, c: SlantCorner, inset: number, lap: number, y0: number, y1: number, keysOf: (w: Wall, side: 1 | -1) => string, topKey: string) {
  const k = miterKite(c, inset, lap);
  if (!k || y1 - y0 < 0.005) return;
  const pts = [k.p, k.f1, k.tip, k.f2];
  const low = pts.map((p) => V(p.x * MM, y0, p.y * MM));
  const high = pts.map((p) => V(p.x * MM, y1, p.y * MM));
  const up = V(0, 1, 0);
  const face = (w: Wall, s: 1 | -1, i: number, j: number) => {
    // 仕上げの模様が壁の面と続くよう、横の向きは壁の a→b に合わせる
    const u = V(w.b.x - w.a.x, 0, w.b.y - w.a.y).normalize();
    const n = low[j].clone().sub(low[i]).cross(up);
    const [p, q] = n.dot(low[i].clone().sub(low[0])) > 0 ? [i, j] : [j, i]; // 表は交点と反対の側
    mb.quad(keysOf(w, s), low[p], low[q], high[q], high[p], u, up);
  };
  face(c.e1.w, k.s1, 1, 2);
  face(c.e2.w, k.s2, 2, 3);
  mb.polygon(topKey, high, up);
  mb.polygon(topKey, low, V(0, -1, 0));
  mb.capConvex(topKey, [...low, ...high], [0, 1, 2, 3].flatMap((i): [number, number][] => [[i, (i + 1) % 4], [4 + i, 4 + ((i + 1) % 4)], [i, 4 + i]]));
}

function buildWall(mb: MeshBuilder, f: Floor, w: Wall, ops: Opening[], fl: number, top: number, extKey: string, isTop: boolean, spec: BuilderSpec, accentSides?: Set<1 | -1>) {
  const A = V(w.a.x * MM, 0, w.a.y * MM);
  const B = V(w.b.x * MM, 0, w.b.y * MM);
  const L = A.distanceTo(B);
  if (L < 0.02) return;
  const dir = new THREE.Vector3().subVectors(B, A).normalize();
  const t = w.thickness * MM;
  const nPlan = { x: -(w.b.y - w.a.y), y: w.b.x - w.a.x };
  const nl = Math.hypot(nPlan.x, nPlan.y) || 1;
  nPlan.x /= nl;
  nPlan.y /= nl;

  // 壁の両側の部屋
  const sideRoom = (sign: 1 | -1) => {
    const mid = { x: (w.a.x + w.b.x) / 2 + nPlan.x * sign * (w.thickness / 2 + 80), y: (w.a.y + w.b.y) / 2 + nPlan.y * sign * (w.thickness / 2 + 80) };
    return roomAt(f, mid.x, mid.y);
  };
  const isOutdoor = outdoorRoom;
  const rPlus = sideRoom(1);
  const rMinus = sideRoom(-1);
  // バルコニーの外周（両側とも屋外）は手すり壁（腰壁＋笠木）、バルコニーと室内の間は外壁
  const openPlus = (w.exterior && w.outsideSign === 1) || !rPlus || isOutdoor(rPlus);
  const openMinus = (w.exterior && w.outsideSign === -1) || !rMinus || isOutdoor(rMinus);
  // 図面で壁の太さの塗りで描かれた辺（balconyEdge = 'wall'。同じバルコニーに細い線の手すりがある）は、袖壁・目隠しの壁として天井まで
  const parapet = openPlus && openMinus && (rPlus?.type === 'balcony' || rMinus?.type === 'balcony') && w.balconyEdge !== 'wall';
  const facesOutdoor = isOutdoor(rPlus) || isOutdoor(rMinus);
  const guard = voidGuardOf(f, w, spec, rPlus, rMinus);
  if (guard === 'steel' || guard === 'iron' || guard === 'glass') {
    buildVoidGuard(mb, guard, A, B, fl + (skipWalls.get(w)?.floor ?? 0) * MM);
    return;
  }
  const skip = skipWalls.get(w);
  // 各面の素材
  const sideKey = (sign: 1 | -1): string => {
    if (w.exterior && w.outsideSign === sign) return extKey;
    // 室内側: 部屋の種類で変える
    const r = sign === 1 ? rPlus : rMinus;
    // 部屋が無い側（ピロティ・ポーチの下など屋外）は外壁の仕上げ
    if (isOutdoor(r) || !r) return extKey;
    if (r?.type === 'bath') return 'int.bathWall';
    // 壁ごとの指定（3D でクリック）が最優先。無ければ LDK・居間の 1 室に 1 面だけアクセントに（accentFacesOf が選んだ側）
    if (!w.exterior && w.accent !== undefined) return w.accent ? 'int.accent' : 'int.wall';
    // （腰壁・手すり壁はアクセントにしない: 低い壁だけ色が変わると、造作の箱のように見える）
    if (accentSides?.has(sign)) return 'int.accent';
    if (PRIVATE_ROOMS.has(r.type)) return PRIVATE_WALL_KEY;
    return 'int.wall';
  };
  const kPlus = sideKey(1);
  const kMinus = sideKey(-1);
  // 1階の外壁は基礎天端まで下げる。両側とも屋外の塀状の壁（中庭・ポーチの囲い）は外形の外で基礎が無いので地面まで
  const bothOutdoor = (!rPlus || isOutdoor(rPlus)) && (!rMinus || isOutdoor(rMinus));
  // ガレージ（土間）に面する間仕切りは土間まで下ろす（家の床の高さで止めると、土間との間に隙間が開く）
  const garageSide = f.level === 1 && !w.exterior && (isBuiltinGarage(rPlus) || isBuiltinGarage(rMinus));
  // 玄関の土間（FL − 180）やダウンリビングなど下がった床に面する間仕切りは、その床まで下ろす
  const lowest = w.exterior ? 0 : Math.min(0, roomFloorOffsetMm(rPlus), roomFloorOffsetMm(rMinus));
  // 地面に立つ階の、両側とも屋外の壁（庭・中庭に足した壁）は、外壁の印が無くても地面まで下ろす（core/gardenWall.ts）
  const groundOut = groundOutdoorWall(f, w);
  const toGround = groundOut || (w.exterior && f.level === 1 && bothOutdoor);
  const offBasement = toGround ? groundRuns.get(w) : undefined;
  const bottom = skip?.bottom != null ? fl + skip.bottom * MM : toGround && !offBasement ? -0.05 : w.exterior && f.level === 1 || offBasement ? fl - 0.1 : garageSide ? GARAGE_FLOOR_Y - 0.01 : lowest < 0 ? fl + lowest * MM - 0.01 : fl;
  // 後付け・離れのガレージ、物置の囲い（両側とも家の外）はその建物の高さまで
  const annexTop = bothOutdoor ? Math.max(annexHeight(rPlus) ?? 0, annexHeight(rMinus) ?? 0) : 0;
  // 敷地の塀（家から離れて立つ両側とも屋外の壁）は目隠し塀の高さ 1.8m（建物の高さまで立ち上げると敷地が箱で囲まれて見える）。
  // 家に取り付く・家のすぐそばの囲い（中庭の袖壁・ポーチの壁）は建物と同じ高さのまま
  // ただし、上の階の外形の真下にある壁は、上の階を受ける壁（ピロティの袖壁・控え壁・ポーチの壁）: 塀にせず上の階の床まで（core/supportWalls.ts）
  // 上の階にも同じ位置に壁が描かれた庭の囲い（balconyEdge = 'wall'）は、2 層分の目隠しの壁として階の高さまで
  const fence = f.elevation < 1500 && bothOutdoor && annexTop === 0 && w.balconyEdge !== 'wall' && distToOutlineMm(f, w) > ATTACHED_WALL_REACH && !carryingWalls.has(w);
  const wallTopAuto0 = parapet ? Math.min(top, fl + 1.1) : guard === 'half' ? fl + (skip?.floor ?? 0) * MM + 1.1 : guard === 'halfGlass' ? fl + (skip?.floor ?? 0) * MM + 0.9 : annexTop > 0 ? annexTop : fence ? fenceTopM(fl, ops, top) : w.exterior || facesOutdoor || (bothOutdoor && carryingWalls.has(w)) ? top : fl + wallCeilingMm(f, w) * MM;
  // 中庭・庭の壁の窓: 手すり壁（床 +1.1 m）・塀の扱いでも、窓の上までは壁にする（窓だけ低い壁の上に浮かせない）
  const wallTopAuto = groundOut && (parapet || fence) ? raiseTopForWindows(wallTopAuto0, fl, ops, top) : wallTopAuto0;
  // 天端の指定（3D の「窓・戸」の道具で壁をクリック）: 袖壁・腰壁・パラペットの立ち上げ。床から 300mm 以上
  // 立てた階段の列を横切る、階段の下の部屋の間仕切りは、段の下で止める（天井まで立てると、踏板を突き抜けて列をふさぐ）
  const wallTop = skip?.top != null ? fl + skip.top * MM : w.topMm != null ? fl + Math.max(300, w.topMm) * MM : underStairWallTop.has(w) ? Math.min(wallTopAuto, fl + underStairWallTop.get(w)! * MM) : wallTopAuto;
  // 室内の腰壁・袖壁の天端は壁と同じ仕上げ（塗り回し）。以前は白い板の色で、グレーの壁の家では天端だけ白く浮いていた
  const topKey = w.exterior || facesOutdoor ? 'ext.wallTop' : 'int.wall';
  wallShells.set(w, { bottom, top: wallTop, kPlus, kMinus, topKey });
  if (guard === 'halfGlass') voidGlassOnTop(mb, A, B, fl + (skip?.floor ?? 0) * MM + 0.9);
  // 開口の小口: 塗り回し（ステルス枠）なら壁と同じ仕上げで線を出さない
  const jambKey = w.exterior
    ? spec.windows.interiorReveal === 'plaster'
      ? 'int.wall'
      : 'int.trim'
    : spec.doors.frame === 'casing'
      ? 'int.trim'
      : 'int.wall';
  void isTop;

  // 開口の脇の小口は、開口の高さ（窓台〜まぐさ）だけに張る。壁の高さいっぱいに張ると、腰壁・垂れ壁との継ぎ目の奥に見えない小口が
  // 埋まり、外壁に縦の細い黒い筋になって出る。継ぎ目は面どうしを 1.5mm 重ねて閉じる（頂点の合わない継ぎ目から、暗い裏が点になって覗く）。
  // globalThis.__NO_WALL_SEAMS = true で元の動き
  const oldSeams = !!(globalThis as { __NO_WALL_SEAMS?: boolean }).__NO_WALL_SEAMS;
  // 外壁の室内側の面は、隣の壁につながる端で 20mm 短くする（隣の壁の厚みの中なので見えない）。壁の長さは隣の壁の外面まで延ばしてあるので、
  // 端の座標の丸めで、室内の仕上げの縁が隣の外壁の面から 1mm ほど出て、角に点になって見えていた。globalThis.__NO_INNER_END_TRIM = true で元の動き
  const innerSide: 1 | -1 | 0 = !w.exterior || oldSeams || (globalThis as { __NO_INNER_END_TRIM?: boolean }).__NO_INNER_END_TRIM ? 0 : kPlus !== extKey && kMinus === extKey ? 1 : kMinus !== extKey && kPlus === extKey ? -1 : 0;
  const seg = (s0: number, s1: number, y0: number, y1: number, startCap: string | null, endCap: string | null, infill = false) => {
    if (s1 - s0 < 0.005 || y1 - y0 < 0.005) return;
    const base = A.clone().addScaledVector(dir, (s0 + s1) / 2).setY(y0);
    // 腰壁・垂れ壁は両脇の壁へ、上の階の壁は下の階の壁へ重ねる
    const lap = oldSeams ? undefined : { start: infill && s0 > 0.005 ? SEAM_LAP : 0, end: infill && s1 < L - 0.005 ? SEAM_LAP : 0, bottom: y0 === bottom && f.elevation > 1500 ? SEAM_LAP : 0, top: 0, ...(innerSide && s1 - s0 > 0.06 ? { trim: { side: innerSide, start: w.joinedA && s0 < 0.005 ? INNER_END_TRIM : 0, end: w.joinedB && s1 > L - 0.005 ? INNER_END_TRIM : 0 } } : {}) };
    mb.box([kPlus, kMinus, topKey, spec.windows.interiorReveal === 'plaster' ? 'int.wall' : 'int.wallTop', startCap, endCap], base, dir, s1 - s0, y1 - y0, t, lap);
  };
  /** 開口の脇の小口 1 枚（s = 壁の始点からの位置、face = 小口の向く側。+1 = 終点の側） */
  const jamb = (key: string, s: number, y0: number, y1: number, face: 1 | -1) => {
    if (y1 - y0 < 0.005) return;
    const c = A.clone().addScaledVector(dir, s);
    const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar((t / 2) * face);
    const at = (sg: 1 | -1, y: number) => c.clone().addScaledVector(side, sg).setY(y);
    mb.quad(key, at(1, y0), at(-1, y0), at(-1, y1), at(1, y1), side.clone().normalize(), V(0, 1, 0));
  };

  // 地下から外れた所は、地面まで足す
  for (const [a, b] of offBasement ?? []) {
    if (b - a < 60 || fl - 0.1 <= 0) continue;
    mb.box([kPlus, kMinus, null, null, extKey, extKey], A.clone().addScaledVector(dir, ((a + b) / 2) * MM).setY(-0.05), dir, (b - a) * MM, fl - 0.1 + 0.05, t, { start: 0, end: 0, bottom: 0, top: SEAM_LAP });
  }

  // 玄関の土間など、下がった床に面する外壁の室内側: 壁は 1 階の床 −100 で止まるので、土間（−180）との間に 80mm のすき間が開き、
  // 基礎の天端が白い板のように見えていた。室内側の面だけを床まで下ろす（外側は基礎のまま）。戸の下は土間と同じ床材の立ち上がりにする
  if (w.exterior && f.level === 1 && !toGround && focusOn('wallFeet')) {
    for (const sg of [1, -1] as const) {
      const nrm = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(sg);
      const offAt = (s: number) => {
        const p = A.clone().addScaledVector(dir, s).addScaledVector(nrm, t / 2 + 0.08);
        const r = roomAt(f, p.x / MM, p.z / MM);
        return r && !isOutdoor(r) && !isBuiltinGarage(r) ? roomFloorOffsetMm(r) : 0;
      };
      const isDoor = (s: number) => ops.some((o) => o.sill < 50 && s > o.t0 * MM && s < o.t1 * MM);
      // 区切り: 50mm ごと（部屋の境を拾う）と、戸の両端（ちょうどの位置）
      const cuts = [...new Set([...Array.from({ length: Math.ceil(L / 0.05) }, (_, i) => i * 0.05), ...ops.flatMap((o) => [o.t0 * MM, o.t1 * MM]), L])].filter((s) => s >= 0 && s <= L + 1e-9).sort((a, b) => a - b);
      let from = 0;
      const at = (i: number): [number, boolean] => [offAt((cuts[i] + cuts[i + 1]) / 2), isDoor((cuts[i] + cuts[i + 1]) / 2)];
      let cur = at(0);
      for (let i = 1; i < cuts.length; i++) {
        const next = i < cuts.length - 1 ? at(i) : null;
        if (next && next[0] === cur[0] && next[1] === cur[1]) continue;
        const to = cuts[i];
        const y0 = fl + cur[0] * MM - 0.01;
        if (cur[0] < -100 && y0 < bottom - 0.005) {
          const q = (s: number, y: number) => A.clone().addScaledVector(dir, s).addScaledVector(nrm, t / 2).setY(y);
          const [c0, c1] = [q(from, y0), q(to, y0)];
          const [d0, d1] = [q(from, bottom), q(to, bottom)];
          const key = sg === 1 ? kPlus : kMinus;
          const low = cur[1] && ops.some((o) => (from + to) / 2 > o.t0 * MM && (from + to) / 2 < o.t1 * MM && entryDropMm(f, w, o) <= cur[0]);
          // 戸の下端が土間まで下りている所（entryLevel）には、立ち上がりを付けない
          // その代わり、戸の両脇の壁の厚み（見込み）を、土間まで下ろす。前は 1 階の床 −100 で止まり、ドア枠の足元に黒いすき間が見えていた
          if (low) {
            const back = nrm.clone().multiplyScalar(-(t - 0.09)); // ドア枠の裏まで
            for (const [c2, d2, s1] of [[c0, d0, 1], [c1, d1, -1]] as const) {
              // 基礎の切り口と同じ平面なので、1.5mm だけ戸の側へ出して隠す
              const [c, d] = [c2, d2].map((p) => p.clone().addScaledVector(dir, s1 * 0.0015));
              const [cb, db] = [c.clone().add(back), d.clone().add(back)];
              if (s1 * sg > 0) mb.quad(jambKey, c, cb, db, d, nrm.clone().negate(), V(0, 1, 0));
              else mb.quad(jambKey, cb, c, d, db, nrm, V(0, 1, 0));
            }
          }
          if (cur[1] && !low) mb.box('int.entranceFloor', A.clone().addScaledVector(dir, (from + to) / 2).addScaledVector(nrm, t / 4).setY(y0), dir, to - from, fl - y0 - 0.002, t / 2);
          else if (!cur[1] && sg === 1) mb.quad(key, c0, c1, d1, d0, dir, V(0, 1, 0));
          else if (!cur[1]) mb.quad(key, c1, c0, d0, d1, dir, V(0, 1, 0));
        }
        from = to;
        if (next) cur = next;
      }
    }
  }

  let cursor = 0;
  // 他の壁とつながらない端の小口: 外壁は外装で閉じる（開口の小口と同じ室内の仕上げにすると、外から白い縦の帯に見える）
  const endKey = w.exterior || facesOutdoor ? extKey : jambKey;
  const firstCap = w.joinedA ? null : endKey;
  // R 壁（円弧の弦）: 弦ごとの箱ではなく、円の向きの法線を持つ面でなめらかにつなぐ（窓・戸のある弦は箱のまま）
  if (ops.length === 0 && isArcChord(w) && wallTop - bottom > 0.005) {
    buildArcChord(mb, w, A, B, t, bottom, wallTop, kPlus, kMinus, topKey, firstCap, w.joinedB ? null : endKey);
    return;
  }
  // 上下 2 段の窓（同じ区間に、高さの重ならない窓が 2 つ）: 下の窓で壁を切り、上の窓の分は、その上の壁にもう 1 つ穴を開ける
  const upperOf = new Map<Opening, Opening[]>();
  ops = ops.filter((o) => {
    const low = ops.find((q) => q !== o && Math.abs(q.t0 - o.t0) < 1 && Math.abs(q.t1 - o.t1) < 1 && q.sill + q.height <= o.sill + 5);
    if (!low) return true;
    const base = ops.filter((q) => Math.abs(q.t0 - o.t0) < 1 && Math.abs(q.t1 - o.t1) < 1).sort((p, q) => p.sill - q.sill)[0];
    upperOf.set(base, [...(upperOf.get(base) ?? []), o].sort((p, q) => p.sill - q.sill));
    return false;
  });
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    const s0 = Math.max(0, o.t0 * MM);
    const s1 = Math.min(L, o.t1 * MM);
    // 小口は開口ごと（クロスになじむ戸の開口は、枠付きの仕様でも壁と同じ仕上げ）
    const jk = jambKeyFor(o, w.exterior, jambKey);
    if (oldSeams) seg(cursor, s0, bottom, wallTop, i === 0 ? firstCap : jambKeyFor(ops[i - 1], w.exterior, jambKey), jk);
    else seg(cursor, s0, bottom, wallTop, i === 0 ? firstCap : null, null);
    // シャッターは土間（GL+40）から立ち上がる（家の床の高さに合わせると、車の乗り入れ口に段差ができる）
    const base = (o.kind === 'shutter' && f.level === 1) || isGarageServiceDoor(f, w, o) || isOpenGarageFront(f, w, o) ? GARAGE_FLOOR_Y : fl + entryDropMm(f, w, o) * MM;
    const sill = base + o.sill * MM;
    let head = Math.min(wallTop, base + (o.sill + o.height) * MM);
    if (o.sill > 0) seg(s0, s1, bottom, sill, null, null, true);
    for (const up of upperOf.get(o) ?? []) {
      const y = Math.min(wallTop, base + up.sill * MM);
      if (y > head + 0.005) seg(s0, s1, head, y, null, null, true);
      head = Math.min(wallTop, base + (up.sill + up.height) * MM);
    }
    if (head < wallTop - 0.005) seg(s0, s1, head, wallTop, null, null, true);
    if (!oldSeams) {
      const y0 = o.sill > 0 ? Math.max(bottom, sill) : Math.min(bottom, base < fl && base > GARAGE_FLOOR_Y ? base : bottom);
      const y1 = head < wallTop - 0.005 ? head : wallTop;
      if (s0 - cursor >= 0.005) jamb(jk, s0, y0, y1, 1);
      if ((ops[i + 1] ? Math.max(0, ops[i + 1].t0 * MM) : L) - s1 >= 0.005) jamb(jk, s1, y0, y1, -1);
    }
    cursor = s1;
  }
  seg(cursor, L, bottom, wallTop, ops.length === 0 ? firstCap : oldSeams ? jambKeyFor(ops[ops.length - 1], w.exterior, jambKey) : null, w.joinedB ? null : endKey);
  // 木の見切りのテイスト: 室内の腰壁（天端が天井より 0.4m 以上低い壁）に木の笠木（厚 24・両側に 10 出す）。
  // 他の壁につながらない端は 10 出す
  if (woodTrim && !w.exterior && !facesOutdoor && !parapet && ops.length === 0 && wallTop - fl >= 0.3 && wallTop < fl + wallCeilingMm(f, w) * MM - 0.4 && L > 0.2) {
    const e0 = w.joinedA ? 0 : 0.01;
    const e1 = w.joinedB ? 0 : 0.01;
    mb.box('int.woodTrim', A.clone().addScaledVector(dir, (L + e1 - e0) / 2).setY(wallTop), dir, L + e0 + e1, 0.024, t + 0.02);
  }
}

/**
 * R 壁の弦 1 本。円の中心から見た外側・内側の面を、弦の両端で円の半径の向きの法線にして作る
 * （隣の弦と法線がそろうので、面の継ぎ目が見えない 1 枚の曲面になる）。面の端は半径の向きに切るので、隣の弦との間に隙間も重なりも無い。
 */
function buildArcChord(mb: MeshBuilder, w: Wall, A: THREE.Vector3, B: THREE.Vector3, t: number, y0: number, y1: number, kPlus: string, kMinus: string, topKey: string, capA: string | null, capB: string | null) {
  const arc = w.arc!;
  const C = V(arc.cx * MM, 0, arc.cy * MM);
  const r = arc.r * MM;
  const rho = (P: THREE.Vector3) => new THREE.Vector3(P.x - C.x, 0, P.z - C.z).normalize();
  const rA = rho(A);
  const rB = rho(B);
  const at = (rv: THREE.Vector3, rad: number, y: number) => new THREE.Vector3(C.x + rv.x * rad, y, C.z + rv.z * rad);
  // a→b の左（+1）の側が、円の外か内か
  const plusIsOuter = -(B.z - A.z) * (rA.x + rB.x) + (B.x - A.x) * (rA.z + rB.z) > 0;
  // 仕上げの模様が弦の継ぎ目で切れないよう、横方向は円弧の長さで送る
  const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
  const m0 = arc.mid ?? 0;
  const uA = r * wrap(Math.atan2(rA.z, rA.x) - m0);
  const uB = r * wrap(Math.atan2(rB.z, rB.x) - m0);
  const side = (key: string, rad: number, sign: 1 | -1) => {
    const pa0 = at(rA, rad, y0);
    const pb0 = at(rB, rad, y0);
    const pb1 = at(rB, rad, y1);
    const pa1 = at(rA, rad, y1);
    const nA = rA.clone().multiplyScalar(sign);
    const nB = rB.clone().multiplyScalar(sign);
    const geo = new THREE.Vector3().subVectors(pb0, pa0).cross(new THREE.Vector3().subVectors(pa1, pa0));
    if (geo.dot(nA) >= 0) mb.quadN(key, [pa0, pb0, pb1, pa1], [nA, nB, nB, nA], [[uA, y0], [uB, y0], [uB, y1], [uA, y1]]);
    else mb.quadN(key, [pb0, pa0, pa1, pb1], [nB, nA, nA, nB], [[uB, y0], [uA, y0], [uA, y1], [uB, y1]]);
  };
  const ro = r + t / 2;
  const ri = Math.max(0.02, r - t / 2);
  side(plusIsOuter ? kPlus : kMinus, ro, 1);
  side(plusIsOuter ? kMinus : kPlus, ri, -1);
  // 平らな面（天端・下端・小口）: 向きを確かめてから
  const flat = (key: string, p: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3], n: THREE.Vector3) => {
    const geo = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
    if (geo.dot(n) >= 0) mb.quad(key, p[0], p[1], p[2], p[3]);
    else mb.quad(key, p[3], p[2], p[1], p[0]);
  };
  flat(topKey, [at(rA, ri, y1), at(rA, ro, y1), at(rB, ro, y1), at(rB, ri, y1)], V(0, 1, 0));
  flat(topKey, [at(rA, ri, y0), at(rA, ro, y0), at(rB, ro, y0), at(rB, ri, y0)], V(0, -1, 0));
  const dir = new THREE.Vector3().subVectors(B, A).normalize();
  if (capA) flat(capA, [at(rA, ri, y0), at(rA, ro, y0), at(rA, ro, y1), at(rA, ri, y1)], dir.clone().negate());
  if (capB) flat(capB, [at(rB, ri, y0), at(rB, ro, y0), at(rB, ro, y1), at(rB, ri, y1)], dir);
}

function buildOpening(mb: MeshBuilder, f: Floor, w: Wall, o: Opening, fl: number, meta: BuildingMeta, spec: BuilderSpec, upperOutlines?: { x: number; y: number }[][], drawnRoofs: { x: number; y: number }[][] = []) {
  const A = V(w.a.x * MM, 0, w.a.y * MM);
  const B = V(w.b.x * MM, 0, w.b.y * MM);
  const dir = new THREE.Vector3().subVectors(B, A).normalize();
  const nW = new THREE.Vector3(-dir.z, 0, dir.x); // 平面の n と一致
  const t = w.thickness * MM;
  const s0 = o.t0 * MM;
  const s1 = o.t1 * MM;
  const width = s1 - s0;
  const mid = A.clone().addScaledVector(dir, (s0 + s1) / 2);
  let outSign = w.exterior ? (w.outsideSign ?? 1) : 1;
  // 1 階の外壁に置いた「開き戸」で、外側に部屋が無い（または外構・ポーチ）ものは玄関ドア扱い（外開き・庇付き）。
  // 室内の開き戸として作ると、玄関なのに内開きで庇の無い戸になっていた（事例01）
  // 勝手口・ガレージの通用口（service）は玄関にしない（庇・ポーチなしの外部の開き戸として作る）
  const serviceDoor = o.kind === 'door' && !!o.service && w.exterior;
  if (o.kind === 'door' && w.exterior && f.level === 1 && !serviceDoor) {
    const q = mid.clone().addScaledVector(nW, outSign * (t / 2 + 0.3));
    const outsideRoom = roomAt(f, q.x / MM, q.z / MM);
    if (!outsideRoom || (outdoorRoom(outsideRoom) && outsideRoom.type !== 'balcony')) o = { ...o, kind: 'entrance', height: Math.max(o.height, 2200) };
  }
  // 開口の基準の高さ: シャッターはガレージの土間、玄関ドアは玄関の土間（FL − 180）、ほかは家の床
  let base = o.kind === 'shutter' && f.level === 1 ? GARAGE_FLOOR_Y : fl;
  if (o.kind === 'entrance' || serviceDoor) {
    const qi = mid.clone().addScaledVector(nW, -outSign * (t / 2 + 0.3));
    const offIn = roomFloorOffsetMm(roomAt(f, qi.x / MM, qi.z / MM));
    // ガレージの通用口はガレージの土間から（家の床の高さに付けると、土間から 50cm 浮いた戸になる）
    if (isGarageServiceDoor(f, w, o)) base = GARAGE_FLOOR_Y;
    else if (offIn < 0) base = fl + offIn * MM;
    const drop = entryDropMm(f, w, o);
    if (drop < 0) base = fl + drop * MM;
  }
  const sill = base + o.sill * MM;
  const head = base + (o.sill + o.height) * MM;
  const H = head - sill;
  // 外壁の外向きは、外形の内外で確かめる（向きを取り違えるとサッシ・カーテンが外に出る）
  if (w.exterior && f.outline.length) {
    const probe = (sg: number) => {
      const q = mid.clone().addScaledVector(nW, sg * (t / 2 + 0.35));
      return f.outline.some((l) => pointInPolygon({ x: q.x / MM, y: q.z / MM }, l));
    };
    const plusIn = probe(1);
    const minusIn = probe(-1);
    if (plusIn !== minusIn) outSign = plusIn ? -1 : 1;
  }
  const outN = nW.clone().multiplyScalar(outSign);

  if (o.kind === 'window') {
    // 室内窓（部屋と部屋の間のガラス）: 壁の芯に FIX のガラスだけ。水切り・カーテンは付けない
    const interiorWin = !!o.interior && !w.exterior;
    // サッシ枠は外壁寄り（半外付け）
    const plane = interiorWin ? mid.clone() : mid.clone().addScaledVector(outN, t / 2 - 0.05);
    const fw = 0.03;
    // 木の見切りのテイスト: 室内窓は、壁の厚みいっぱいの木の枠（額縁）にガラスをはめる
    const woodInner = woodTrim && interiorWin;
    const fd = woodInner ? t + 0.012 : 0.07;
    const frame = woodInner ? 'int.woodTrim' : 'ext.frame';
    // 上下枠・縦枠
    mb.box(frame, plane.clone().setY(sill), dir, width, fw, fd);
    mb.box(frame, plane.clone().setY(head - fw), dir, width, fw, fd);
    mb.box(frame, plane.clone().addScaledVector(dir, -width / 2 + fw / 2).setY(sill), dir, fw, H, fd);
    mb.box(frame, plane.clone().addScaledVector(dir, width / 2 - fw / 2).setY(sill), dir, fw, H, fd);
    if (woodTrim && !interiorWin && !frosted0(o)) {
      // 外の窓の室内側に木の額縁: サッシの室内側の面から壁の面（6mm 出す）まで、見付け 36 の板で四方を回す。
      // 室内からはサッシの枠が額縁に隠れて、木の縁が外を切り取る。床からの窓は下枠を付けない（床がそのまま続く）
      const cw = 0.036;
      const in0 = t / 2 - 0.05 - 0.035; // サッシの室内側の面（壁の芯から外向き）
      const in1 = -t / 2 - 0.006; // 壁の室内側の面から 6mm
      const cd = in0 - in1;
      if (cd > 0.02) {
        const cp = mid.clone().addScaledVector(outN, (in0 + in1) / 2);
        mb.box('int.woodTrim', cp.clone().setY(head - cw), dir, width, cw, cd);
        if (o.sill * MM > 0.03) mb.box('int.woodTrim', cp.clone().setY(sill), dir, width, cw, cd);
        mb.box('int.woodTrim', cp.clone().addScaledVector(dir, -width / 2 + cw / 2).setY(sill), dir, cw, H, cd);
        mb.box('int.woodTrim', cp.clone().addScaledVector(dir, width / 2 - cw / 2).setY(sill), dir, cw, H, cd);
      }
    }
    // 曇りガラスは浴室・トイレの小窓だけ（天井付けの高窓は透明で空を見せる）
    const frosted = o.windowStyle === 'small';
    const glassKey = frosted ? 'ext.glassFrosted' : 'ext.glass';
    // ホームランディックの窓の語彙: 引違いは使わず、FIX と縦すべり出し・横すべり出しを細い方立てで組む。
    // ガラスは枠の面にそろえ（障子を前後にずらさない）、見付けの線を最小にする
    const innerW = width - fw * 2;
    const innerH = H - fw * 2;
    const y0 = sill + fw;
    const mull = 0.03;
    // 区画: 横長の小窓・高窓は横すべり出し 1 枚。それ以外は FIX（1 枚の幅 1.8m まで）＋ 端に縦すべり出し（幅 0.5m）を 1 枚
    const cells: { w: number; vent: 'none' | 'side' | 'top' }[] = [];
    const flat = H < 0.7 || o.windowStyle === 'high';
    // 図面の記号が FIX（はめ殺し。ガラスの線が端から端まで通る窓）: 開く障子を付けない。1 枚のガラス（幅 1.8m まで）で外を切り取る
    if (interiorWin || o.sash === 'fix') {
      const nFix = Math.max(1, Math.ceil(innerW / 1.8));
      for (let k = 0; k < nFix; k++) cells.push({ w: (innerW - mull * (nFix - 1)) / nFix, vent: 'none' });
    } else if (flat) cells.push({ w: innerW, vent: 'top' });
    else if (innerW <= 0.75) cells.push({ w: innerW, vent: 'side' });
    else {
      const ventW = Math.min(0.5, innerW * 0.35);
      const fixW = innerW - ventW - mull;
      const nFix = Math.max(1, Math.ceil(fixW / 1.8));
      const fw1 = (fixW - mull * (nFix - 1)) / nFix;
      for (let k = 0; k < nFix; k++) cells.push({ w: fw1, vent: 'none' });
      // 開く窓は戸袋側（壁の端に近い側）に
      if (o.hingeAtStart === false) cells.push({ w: ventW, vent: 'side' });
      else cells.unshift({ w: ventW, vent: 'side' });
    }
    let u = -innerW / 2;
    cells.forEach((cell, k) => {
      if (k > 0) {
        // 方立て
        mb.box(frame, plane.clone().addScaledVector(dir, u + mull / 2).setY(y0), dir, mull, innerH, fd * 0.8);
        u += mull;
      }
      const c = plane.clone().addScaledVector(dir, u + cell.w / 2);
      let gx0 = -cell.w / 2;
      let gx1 = cell.w / 2;
      let gy0 = y0;
      let gy1 = y0 + innerH;
      if (cell.vent !== 'none') {
        // 開く障子の框（細く、FIX のガラス面とほぼ同じ面に）
        const sw = 0.028;
        mb.box(frame, c.clone().setY(y0), dir, cell.w, sw, 0.03);
        mb.box(frame, c.clone().setY(y0 + innerH - sw), dir, cell.w, sw, 0.03);
        mb.box(frame, c.clone().addScaledVector(dir, -cell.w / 2 + sw / 2).setY(y0), dir, sw, innerH, 0.03);
        mb.box(frame, c.clone().addScaledVector(dir, cell.w / 2 - sw / 2).setY(y0), dir, sw, innerH, 0.03);
        gx0 += sw;
        gx1 -= sw;
        gy0 += sw;
        gy1 -= sw;
      }
      const g0 = c.clone().addScaledVector(dir, gx0).setY(gy0);
      const g1 = c.clone().addScaledVector(dir, gx1).setY(gy0);
      const g2 = g1.clone().setY(gy1);
      const g3 = g0.clone().setY(gy1);
      mb.quad(glassKey, g0, g1, g2, g3);
      mb.quad(glassKey, g1, g0, g3, g2);
      // 立面図の建具記号: 開く窓は丁番側の辺の中点を頂点にした三角（JIS。外開きは実線）
      {
        const sash: SashInfo = { level: f.level, openingId: o.id, kind: cell.vent === 'none' ? 'fix' : cell.vent, outN: outN.clone(), corners: [g0, g1, g2, g3] };
        if (cell.vent === 'top') sash.tri = { apex: g3.clone().lerp(g2, 0.5), a: g0.clone(), b: g1.clone() };
        else if (cell.vent === 'side') {
          // 丁番は壁の端に近い側（最初のセルなら a 側、最後なら b 側）
          const hingeAtA = k === 0;
          sash.tri = hingeAtA ? { apex: g0.clone().lerp(g3, 0.5), a: g1.clone(), b: g2.clone() } : { apex: g1.clone().lerp(g2, 0.5), a: g0.clone(), b: g3.clone() };
        }
        if (!interiorWin) meta.sashes.push(sash);
      }
      u += cell.w;
    });
    // 外部の水切り
    if (!interiorWin) mb.box(frame, mid.clone().addScaledVector(outN, t / 2 + 0.01).setY(sill - 0.02), dir, width + 0.04, 0.02, 0.05);
    // 室内の窓台
    if (!interiorWin && o.sill > 0 && spec.windows.sillBoard) mb.box('int.trim', mid.clone().addScaledVector(outN, -t / 2 + 0.01).setY(sill - 0.02), dir, width + 0.06, 0.02, 0.06);
    // カーテン（居室の掃き出し・腰窓）
    const inRoom = roomAt(f, (mid.x - outN.x * (t / 2 + 0.2)) / MM, (mid.z - outN.z * (t / 2 + 0.2)) / MM);
    // 高窓（下端が床から 1.2m より上・天井付けの横長窓）と小窓（高さ 0.8m 未満）にはカーテンを付けない。
    // 天井付けの細い窓に床までのカーテンが下がっていると、窓の無い所に布がある不自然な絵になる
    const curtainable = o.sill * MM <= 1.2 && o.height * MM >= 0.8;
    if (!interiorWin && spec.curtains !== 'none' && curtainable && inRoom && ['ldk', 'living', 'dining', 'bedroom', 'kids', 'study'].includes(inRoom.type) && width > 0.7) {
      const ceil = fl + f.ceilingHeight * MM;
      const inner = mid.clone().addScaledVector(outN, -t / 2 - 0.12);
      // 束ねたカーテンが窓の脇の壁の外（建物の角の先）に出る場合は、窓の内側に寄せる
      const fitsAt = (u: number) => {
        const q = inner.clone().addScaledVector(dir, u);
        return f.outline.some((l) => pointInPolygon({ x: q.x / MM, y: q.z / MM }, l)) && !!roomAt(f, q.x / MM, q.z / MM);
      };
      if (spec.curtains === 'pocket') {
        // 天井埋込のカーテンボックス: 天井から床まで落ちる薄手のドレープ（レールは見せない）
        const pocket = inner.clone().setY(ceil - 0.004);
        const pL = fitsAt(-(width / 2 + 0.36)) ? 0.35 : 0;
        const pR = fitsAt(width / 2 + 0.36) ? 0.35 : 0;
        // 図面にカーテンBOXが描いてある所は、描いてある凹みが溝になる（重ねて溝を描かない）
        if (!recessAt(f, inner.x / MM, inner.z / MM)) mb.box('int.shadowGap', pocket.clone().addScaledVector(dir, (pR - pL) / 2), dir, width + pL + pR, 0.004, 0.16);
        // 布は既定では描かない（御社の提案パースは、ガラス越しの中庭と空を見せる。溝だけが天井に残る）
        if (!spec.drapes) return;
        // 両脇にまとめたドレープ: 波打つ薄い布（正弦波の面）。硬い縦の束に見せない
        for (const side of [-1, 1]) {
          const bundle = 0.34;
          const outside = fitsAt(side * (width / 2 + 0.03 + bundle + 0.04));
          const u0 = outside ? side * (width / 2 + 0.03) : side * (width / 2 - 0.04 - bundle);
          const uStart = side > 0 || !outside ? Math.min(u0, u0 + side * bundle) : u0 - bundle;
          curtainWave(mb, inner.clone().addScaledVector(dir, Math.min(uStart, uStart + bundle)), dir, outN, bundle, fl + 0.015, ceil - 0.012);
        }
        return;
      }
      const cy = fl + Math.min(2.35, (o.sill + o.height) * MM + 0.1);
      // 両端にまとめたカーテン（布を描く設定のときだけ。レールは残す）
      for (const side of spec.drapes ? [-1, 1] : []) {
        const c = inner.clone().addScaledVector(dir, fitsAt(side * (width / 2 + 0.2)) ? side * (width / 2 + 0.05) : side * (width / 2 - 0.15));
        mb.box('f.curtain', c.setY(fl + (o.sill > 0 ? o.sill * MM - 0.1 : 0.01)), dir, 0.28, cy - (fl + (o.sill > 0 ? o.sill * MM - 0.1 : 0.01)), 0.1);
      }
      // レールも建物の外に出ない長さに
      const extL = fitsAt(-(width / 2 + 0.26)) ? 0.25 : 0;
      const extR = fitsAt(width / 2 + 0.26) ? 0.25 : 0;
      mb.box('f.metal', inner.clone().addScaledVector(dir, (extR - extL) / 2).setY(cy), dir, width + extL + extR, 0.025, 0.025);
    }
    return;
  }

  if (o.kind === 'shutter') {
    // ガレージの扉（閉）: 開口いっぱいの、平らな大きい板を横に重ねた扉（オーバースライダー。色はサッシと同じ）と、両脇の枠
    const plane = mid.clone().addScaledVector(outN, t / 2 - 0.06);
    // スラット付きのパネルは独立した部品（上端が原点）。クリックで巻き取り式に上のボックスへ巻き上がる
    const panelH = H - 0.08;
    const top = plane.clone().setY(sill + 0.02 + panelH);
    const yaw = Math.atan2(-dir.z, dir.x);
    const smb = new MeshBuilder();
    smb.clip = localClip(top, yaw);
    smb.box('ext.shutter', V(0, -panelH, 0), V(1, 0, 0), width - 0.1, panelH, 0.05);
    // 下端の座板（巻き上げても残る）
    smb.box('ext.frame', V(0, -panelH, 0), V(1, 0, 0), width - 0.1, 0.06, 0.06);
    meta.doors.push({
      id: o.id,
      kind: 'roll',
      level: f.level,
      origin: top,
      yaw0: yaw,
      openAngle: 0,
      slideDir: new THREE.Vector3(),
      slideDist: 0,
      staticOpen: 0,
      cutOpen: 0,
      mb: smb,
      width: width - 0.1,
    });
    mb.box('ext.frame', plane.clone().addScaledVector(dir, -width / 2 + 0.025).setY(sill), dir, 0.05, H, 0.1);
    mb.box('ext.frame', plane.clone().addScaledVector(dir, width / 2 - 0.025).setY(sill), dir, 0.05, H, 0.1);
    // 上枠は細く（巻き上げシャッターの箱は付けない: 平らな扉が外壁の面に納まる）
    mb.box('ext.frame', plane.clone().setY(head - 0.05), dir, width, 0.05, 0.1);
    return;
  }

  if (o.kind === 'entrance' || serviceDoor) {
    const plane = mid.clone().addScaledVector(outN, t / 2 - 0.06);
    const fw = 0.05;
    mb.box('ext.frame', plane.clone().setY(head - fw), dir, width, fw, 0.08);
    mb.box('ext.frame', plane.clone().addScaledVector(dir, -width / 2 + fw / 2).setY(sill), dir, fw, H, 0.08);
    mb.box('ext.frame', plane.clone().addScaledVector(dir, width / 2 - fw / 2).setY(sill), dir, fw, H, 0.08);
    // 扉（通常は閉。ウォークスルーで内側へ開く）: ヒンジを原点にした部品
    const dwAll = width - fw * 2;
    // 親子・両開きの玄関ドア: 吊元の反対の端に、子扉（もう 1 枚の板）を別の部品で付ける
    const subW = serviceDoor ? 0 : leafOf(o) === 'oyako' ? (subLeafOf(o) * MM * dwAll) / width : leafOf(o) === 'double' ? dwAll / 2 : 0;
    const dw = dwAll - subW;
    const hingeStart = o.hingeAtStart !== false;
    const closedDir = dir.clone().multiplyScalar(hingeStart ? 1 : -1);
    const hinge = plane.clone().addScaledVector(dir, hingeStart ? -dwAll / 2 : dwAll / 2).setY(0);
    const dmb = new MeshBuilder();
    dmb.clip = localClip(hinge, Math.atan2(-closedDir.z, closedDir.x));
    // 部品の中の +Z は、吊元から戸先への向きで決まる（吊元が壁の終点の側なら nW の逆）。前は、いつも nW と見ていたので、
    // 吊元が終点の側の玄関ドアは、取っ手と明かり取りが家の内側に付いていた
    const face = focusOn('doorFace');
    const zOut = face ? Math.sign(outN.dot(V(-closedDir.z, 0, closedDir.x))) : outN.dot(nW);
    if (serviceDoor) {
      // 勝手口ドア: サッシと同じ色の細い框に、足もとから上まで型ガラス（採光・採風のアルミの勝手口）。レバーハンドル。
      // 以前は板の戸に小窓 1 つで、室内から見ると黒い板が壁に立っていた（御社のご提案: 事例02のキッチンの勝手口は、明るいガラスの戸）
      const lh = H - fw;
      const st = Math.min(0.07, dw * 0.12);
      const rb = 0.12;
      dmb.box('ext.frame', V(st / 2, sill, 0), V(1, 0, 0), st, lh, 0.045);
      dmb.box('ext.frame', V(dw - st / 2, sill, 0), V(1, 0, 0), st, lh, 0.045);
      dmb.box('ext.frame', V(dw / 2, sill, 0), V(1, 0, 0), dw - st * 2, rb, 0.045);
      dmb.box('ext.frame', V(dw / 2, sill + lh - st, 0), V(1, 0, 0), dw - st * 2, st, 0.045);
      dmb.box('ext.glassFrosted', V(dw / 2, sill + rb, 0), V(1, 0, 0), dw - st * 2, lh - rb - st, 0.008);
      dmb.box('f.metal', V(dw - 0.1, sill + 1.0, zOut * 0.04), V(1, 0, 0), 0.12, 0.02, 0.02);
      dmb.box('f.metal', V(dw - 0.1, sill + 1.0, -zOut * 0.04), V(1, 0, 0), 0.12, 0.02, 0.02);
    } else {
      if (face) {
        // 明かり取りの所は板を抜いて、ガラスを 1 枚はめる。前は穴の無い板の上にガラスを貼っていて、外の光が入らず、後ろの木が透けた
        const x0 = 0.08;
        const x1 = 0.16;
        dmb.box('ext.door', V(x0 / 2, sill, 0), V(1, 0, 0), x0, H - fw, 0.045);
        dmb.box('ext.door', V((x1 + dw) / 2, sill, 0), V(1, 0, 0), dw - x1, H - fw, 0.045);
        dmb.box('ext.door', V(0.12, sill, 0), V(1, 0, 0), x1 - x0, 0.3, 0.045);
        dmb.box('ext.door', V(0.12, sill + H - 0.3, 0), V(1, 0, 0), x1 - x0, 0.3 - fw, 0.045);
        dmb.box('ext.glassFrosted', V(0.12, sill + 0.3, 0), V(1, 0, 0), x1 - x0, H - 0.6, 0.006);
      } else dmb.box('ext.door', V(dw / 2, sill, 0), V(1, 0, 0), dw, H - fw, 0.045);
      // 縦長の取っ手（戸先側・外側）と採光スリット（ヒンジ側）
      dmb.box('f.metal', V(dw - 0.12, sill + 0.75, zOut * 0.05), V(1, 0, 0), 0.02, 0.8, 0.02);
      if (face) dmb.box('f.metal', V(dw - 0.12, sill + 0.9, -zOut * 0.05), V(1, 0, 0), 0.02, 0.3, 0.02);
      else dmb.box('ext.glassFrosted', V(0.12, sill + 0.3, zOut * 0.024), V(1, 0, 0), 0.08, H - 0.6, 0.004);
    }
    // 玄関ドアは外開き（日本の玄関は靴を脱ぐ土間に扉が来ないように外へ開く。以前は内開きになっていた）
    const outward = outN.clone();
    meta.doors.push({
      id: o.id,
      kind: 'swing',
      level: f.level,
      origin: hinge,
      yaw0: Math.atan2(-closedDir.z, closedDir.x),
      openAngle: Math.atan2(closedDir.z * outward.x - closedDir.x * outward.z, closedDir.dot(outward)),
      slideDir: new THREE.Vector3(),
      slideDist: 0,
      staticOpen: 0,
      cutOpen: 0,
      mb: dmb,
      width: dw,
    });
    if (subW > 0.05) {
      // 子扉: 親と同じ面材の板（取っ手なし）。親と同じ id で、いっしょに開け閉めする
      const cDir = closedDir.clone().negate();
      const cHinge = plane.clone().addScaledVector(dir, hingeStart ? dwAll / 2 : -dwAll / 2).setY(0);
      const cmb = new MeshBuilder();
      cmb.clip = localClip(cHinge, Math.atan2(-cDir.z, cDir.x));
      cmb.box('ext.door', V(subW / 2, sill, 0), V(1, 0, 0), subW - 0.006, H - fw, 0.045);
      meta.doors.push({
        id: o.id,
        kind: 'swing',
        level: f.level,
        origin: cHinge,
        yaw0: Math.atan2(-cDir.z, cDir.x),
        openAngle: Math.atan2(cDir.z * outward.x - cDir.x * outward.z, cDir.dot(outward)),
        slideDir: new THREE.Vector3(),
        slideDist: 0,
        staticOpen: 0,
        cutOpen: 0,
        mb: cmb,
        width: subW,
      });
    }
    const outPt = mid.clone().addScaledVector(outN, t / 2 + 0.6);
    const outRoom = roomAt(f, outPt.x / MM, outPt.z / MM);
    // 図面から読んだ土間が戸の前にあれば、標準の土間・踏み段は作らない
    const drawnPorch = f.level === 1 && stepTopAt(meta.steps, outPt.x, outPt.z) > 0;
    if (serviceDoor) {
      // 勝手口は踏み段だけ（庇・ポーチは付けない）。戸の下端が地面から 15cm 以上あるとき
      if (!outRoom && !drawnPorch && base > 0.15) {
        const sc = mid.clone().addScaledVector(outN, t / 2 + 0.2);
        mb.box('l.porch', sc.clone().setY(0), dir, Math.max(0.6, width), Math.max(0.1, base - 0.18), 0.4);
      }
      return;
    }
    // ポーチと庇。外側がポーチの区画なら床は区画のものを使い、上階・下屋・ポーチの天井の下なら庇は付けない
    const porchW = Math.max(1.6, width + 0.8);
    const porchD = 1.3;
    if (!outRoom && !drawnPorch) {
      // ポーチは土間（玄関ドアの基準）より 30 下。その先に半分の高さの段
      const porchTop = Math.max(0.1, base - 0.03);
      const pc = mid.clone().addScaledVector(outN, t / 2 + porchD / 2);
      mb.box('l.porch', pc.clone().setY(0), dir, porchW, porchTop, porchD);
      const step = mid.clone().addScaledVector(outN, t / 2 + porchD + 0.2);
      mb.box('l.porch', step.clone().setY(0), dir, porchW, porchTop / 2, 0.4);
    }
    const covered = (upperOutlines ?? []).some((l) => pointInPolygon({ x: outPt.x / MM, y: outPt.z / MM }, l)) || outRoom?.type === 'porch' || drawnRoofs.some((l) => [0, 0.4].every((d) => pointInPolygon({ x: (outPt.x + outN.x * d) / MM, y: (outPt.z + outN.z * d) / MM }, l)));
    if (!covered && !o.noCanopy) {
      // 庇: 奥行 1.2m・厚さ 120 の薄い箱（下面は木の板の軒天。以前は黒）。玄関を出た瞬間に雨に濡れないように必ず付ける
      const canopyD = 1.2;
      const canopy = mid.clone().addScaledVector(outN, t / 2 + canopyD / 2 - 0.05);
      mb.box(['ext.canopy', 'ext.canopy', 'ext.canopy', CANOPY_SOFFIT_KEY, 'ext.canopy', 'ext.canopy'], canopy.setY(head + 0.2), dir, porchW + 0.3, 0.12, canopyD);
      // 庇の脇の壁の取り付き（水切り）
      mb.box('ext.frame', mid.clone().addScaledVector(outN, t / 2 + 0.02).setY(head + 0.32), dir, porchW + 0.3, 0.04, 0.06);
    }
    // 玄関は最下階のものを採用（上階の外部扉が玄関扱いにならないように）
    if (!meta.entrance || f.level < meta.entrance.level) meta.entrance = { pos: mid.clone().setY(fl), outward: outN.clone(), width, level: f.level, openingId: o.id };
    return;
  }

  // ---- 室内建具 ----
  const trim = 'int.trim';
  const cw = 0.03;
  const doorT = spec.doors.thickness * MM;
  const topGap = spec.doors.topGap * MM;
  if (spec.doors.frame === 'casing' && o.finish !== 'blend') {
    // 一般的な三方枠（クロスになじむ戸は枠を見せない）
    mb.box(trim, mid.clone().setY(head), dir, width + cw * 2, cw, t + 0.012);
    mb.box(trim, mid.clone().addScaledVector(dir, -width / 2 - cw / 2).setY(fl), dir, cw, H + cw, t + 0.012);
    mb.box(trim, mid.clone().addScaledVector(dir, width / 2 + cw / 2).setY(fl), dir, cw, H + cw, t + 0.012);
  } else if (spec.doors.frame === 'inset') {
    // インセット枠: 扉と同色の細い枠を壁厚内に
    const iw = 0.012;
    mb.box('int.door', mid.clone().addScaledVector(dir, -width / 2 + iw / 2).setY(fl), dir, iw, H, t * 0.6);
    mb.box('int.door', mid.clone().addScaledVector(dir, width / 2 - iw / 2).setY(fl), dir, iw, H, t * 0.6);
  }
  // ステルス枠は枠を見せない（小口は壁と同じ仕上げ）
  const handle = (mbx: MeshBuilder, base: THREE.Vector3, along: THREE.Vector3, nrm: THREE.Vector3) => {
    if (spec.doors.handle === 'slim-lever') {
      // 細身のレバーハンドル（両面）
      for (const sgn of [1, -1]) {
        const p = base.clone().addScaledVector(nrm, sgn * (doorT / 2 + 0.028));
        mbx.box('f.handle', p.clone().addScaledVector(along, 0.055), along, 0.13, 0.012, 0.012);
        mbx.box('f.handle', p.clone().addScaledVector(nrm, -sgn * 0.014).addScaledVector(along, 0), along, 0.012, 0.012, 0.028);
      }
    } else {
      mbx.box('f.metal', base.clone().addScaledVector(nrm, doorT / 2 + 0.02), along, 0.12, 0.02, 0.02);
      mbx.box('f.metal', base.clone().addScaledVector(nrm, -doorT / 2 - 0.02), along, 0.12, 0.02, 0.02);
    }
  };
  // LDK とホール・廊下・玄関の間の扉は、黒の細框のガラス戸（ホームランディックの定番）
  // 木の見切りのテイスト（白い塗り壁 × オーク）では、壁と同じ色のフラット扉のまま（黒い框を室内に見せない。
  // 御社のご提案: 事例02の LDK の引戸は、白い壁になじむ白い板の戸）
  const glassEntry = (() => {
    if (w.exterior || woodTrim) return false;
    const side = (sg: number) => roomAt(f, (mid.x + nW.x * sg * (t / 2 + 0.3)) / MM, (mid.z + nW.z * sg * (t / 2 + 0.3)) / MM);
    return ldkEntryPair(side(1)?.type, side(-1)?.type);
  })();
  /** 扉の板: 通常は壁になじむフラット扉、LDK の入口は框（30mm の黒）＋ガラス */
  const leaf = (m: MeshBuilder, center: THREE.Vector3, len: number, hgt: number, th: number) => {
    // 戸ごとに仕上げを選んである（クロスになじむ・木・ガラス・すりガラス）: 形と素材は doorFinish.ts
    if (o.finish) return finishLeaf(m, o.finish, center, len, hgt, th);
    if (!glassEntry) {
      m.box('int.door', center, V(1, 0, 0), len, hgt, th);
      return;
    }
    const fwid = 0.03;
    const fk = 'ext.frame';
    m.box(fk, center.clone().add(V(-len / 2 + fwid / 2, 0, 0)), V(1, 0, 0), fwid, hgt, th);
    m.box(fk, center.clone().add(V(len / 2 - fwid / 2, 0, 0)), V(1, 0, 0), fwid, hgt, th);
    m.box(fk, center.clone(), V(1, 0, 0), len - fwid * 2, fwid * 2, th);
    m.box(fk, center.clone().add(V(0, hgt - fwid, 0)), V(1, 0, 0), len - fwid * 2, fwid, th);
    m.box('ext.glass', center.clone().add(V(0, fwid * 2, 0)), V(1, 0, 0), len - fwid * 2, hgt - fwid * 3, 0.006);
  };
  if (o.kind === 'door' && leafOf(o)) {
    // 両開き・親子・折れ戸: 板 1 枚ずつの部品にする（scene/doorLeaves3d.ts）。以前はどれも幅いっぱいの板 1 枚か引戸だった
    const fold = leafOf(o) === 'fold';
    const mk = (sd: number) =>
      leafDoorParts({
        o,
        level: f.level,
        start: A.clone().addScaledVector(dir, s0 + 0.004).addScaledVector(nW, sd * (t / 2)),
        dir,
        out: nW.clone().multiplyScalar(sd),
        width: width - 0.008,
        swingDeg: 80,
        clip: localClip,
        inside: (q) => f.outline.some((l) => pointInPolygon({ x: q.x / MM, y: q.z / MM }, l)),
        draw: (m, pn, x0, z0, len, zOut) => {
          // 板と板の間に細いすき間（折れ目・召し合わせが線として見える）
          leaf(m, V(x0 + len / 2, fl + 0.008, z0), len - (fold ? 0.005 : 0.003), H - 0.008 - topGap, doorT);
          if (!pn.handle) return;
          // 折れ戸は、戸先の板に小さな縦のつまみ（板が出てくる側）。開き戸の板はふつうの取っ手
          // 戸ごとに選んだ仕上げがガラス・すりガラスなら、つまみ・取っ手もガラスの戸の金物（framed の框と見分けられる色。scene/doorFinish.ts）
          const glassy = o.finish === 'glass' || o.finish === 'frosted';
          if (fold) m.box(glassy ? DOOR_FINISH_KEYS.pull : 'f.handle', V(x0 + len - 0.05, fl + 0.9, z0 + zOut * (doorT / 2 + 0.006)), V(1, 0, 0), 0.014, 0.14, 0.012);
          else if (!finishPull(m, o.finish, 'swing', { x: x0 + len, inward: -1, y: fl, th: doorT, z: z0 })) handle(m, V(x0 + len - 0.075, fl + 1.0, z0), V(-1, 0, 0), V(0, 0, 1));
        },
      });
    // 外壁の戸は室内側へ。開いた板が建物の外に出るなら反対側へ、どちらも出るなら閉じたまま
    const sd0 = (w.exterior && w.outsideSign ? -w.outsideSign : (o.swingSide ?? 1)) as number;
    let built = mk(sd0);
    if (!built.fits && !w.exterior) {
      const alt = mk(-sd0);
      if (alt.fits) built = alt;
    }
    meta.doors.push(...built.parts);
    for (const l of built.leaves) meta.doorLeaves.push({ a: l.a.setY(fl), b: l.b.setY(fl) });
  } else if (o.kind === 'door') {
    const hingeS = o.hingeAtStart !== false ? s0 : s1;
    const towards = o.hingeAtStart !== false ? 1 : -1; // ヒンジから戸先方向
    // 外壁の扉は室内側へ開く（外へ扉の板が飛び出して見えないように）
    let side = (w.exterior && w.outsideSign ? -w.outsideSign : (o.swingSide ?? 1)) as number;
    // 開いた扉の先端が建物の外に出る場合は反対側へ。どちらも出る場合は閉じておく
    const lw0 = width - 0.008;
    const tipInside = (sd: number) => {
      const hg = A.clone().addScaledVector(dir, hingeS).addScaledVector(nW, sd * (t / 2));
      const ld = dir.clone().multiplyScalar(towards * Math.cos(1.396)).addScaledVector(nW, sd * Math.sin(1.396)).normalize();
      const tip = hg.addScaledVector(ld, lw0);
      return f.outline.some((l) => pointInPolygon({ x: tip.x / MM, y: tip.z / MM }, l));
    };
    let ang = (80 * Math.PI) / 180;
    if (!tipInside(side)) {
      if (!w.exterior && tipInside(-side)) side = -side;
      else ang = 0;
    }
    const hinge = A.clone().addScaledVector(dir, hingeS).addScaledVector(nW, side * (t / 2));
    const leafDir = dir.clone().multiplyScalar(towards * Math.cos(ang)).addScaledVector(nW, side * Math.sin(ang)).normalize();
    const lw = width - 0.008;
    meta.doorLeaves.push({ a: hinge.clone().setY(fl), b: hinge.clone().addScaledVector(leafDir, lw).setY(fl) });
    if (!w.exterior && focusOn('doorStops')) {
      // 戸当たり: 閉じた戸のすぐ裏に、左右と上の細い桟（12mm 角）。無いと、戸先の 8mm のすき間から向こうの部屋の光が線になって見える
      const c = mid.clone().addScaledVector(nW, side * (t / 2 - doorT / 2 - 0.008));
      const k = 0.012;
      for (const sg of [-1, 1]) mb.box('int.door', c.clone().addScaledVector(dir, (sg * (width - k)) / 2).setY(fl), dir, k, H, k);
      mb.box('int.door', c.clone().setY(head - k), dir, width - k * 2, k, k);
    }
    // 扉の板は独立した部品（ヒンジが原点、+X が閉じた板の向き）。通常表示は従来どおりの開き具合、ウォークスルーで開閉する
    const closedDir = dir.clone().multiplyScalar(towards);
    const fullOpen = dir.clone().multiplyScalar(towards * Math.cos(1.396)).addScaledVector(nW, side * Math.sin(1.396)).normalize();
    const dmb = new MeshBuilder();
    dmb.clip = localClip(hinge.clone().setY(0), Math.atan2(-closedDir.z, closedDir.x));
    leaf(dmb, V(lw / 2, fl + 0.008, 0), lw, H - 0.008 - topGap, doorT);
    if (!finishPull(dmb, o.finish, 'swing', { x: lw, inward: -1, y: fl, th: doorT })) handle(dmb, V(lw - 0.075, fl + 1.0, 0), V(-1, 0, 0), V(0, 0, 1));
    meta.doors.push({
      id: o.id,
      kind: 'swing',
      level: f.level,
      origin: hinge.clone().setY(0),
      yaw0: Math.atan2(-closedDir.z, closedDir.x),
      openAngle: Math.atan2(closedDir.z * fullOpen.x - closedDir.x * fullOpen.z, closedDir.dot(fullOpen)),
      slideDir: new THREE.Vector3(),
      slideDist: 0,
      staticOpen: 0,
      cutOpen: ang > 0 ? ang / 1.396 : 0,
      mb: dmb,
      width: lw,
    });
  } else if (o.kind === 'sliding') {
    // 引戸: 通常は 6 割開けておく（壁の端・別の開口・建物の外にはみ出さない側へ引き込む）。ウォークスルーで開閉する
    const Lw = A.distanceTo(B);
    const others = f.openings.filter((q) => q.wallId === w.id && q.id !== o.id);
    const lw = slideLeafWidth(o.finish, width);
    // 引き込める長さ（壁芯方向）: 壁の端か次の開口まで
    const avail = (sd: number) => {
      let lim = sd > 0 ? Lw - 0.05 - s1 : s0 - 0.05;
      for (const q of others) {
        const q0 = q.t0 * MM;
        const q1 = q.t1 * MM;
        if (sd > 0 && q0 > s1 - 0.02) lim = Math.min(lim, q0 - 0.02 - s1);
        if (sd < 0 && q1 < s0 + 0.02) lim = Math.min(lim, s0 - (q1 + 0.02));
      }
      return Math.max(0, lim);
    };
    const insideAt = (sd: number, fc: number, dist: number) => {
      const tt = sd > 0 ? s1 + dist : s0 - dist;
      const p = A.clone().addScaledVector(dir, tt).addScaledVector(nW, fc * (t / 2 + 0.06));
      return !f.outline.length || f.outline.some((l) => pointInPolygon({ x: p.x / MM, y: p.z / MM }, l));
    };
    let pick: { sd: number; fc: number; dist: number } | null = null;
    // 方眼で決めた「引き込む側（hingeAtStart = false なら始点側へ）」「戸の面（swingSide）」を優先し、引き込めないときだけ自動で選ぶ
    const wantSd = o.hingeAtStart == null ? null : o.hingeAtStart === false ? -1 : 1;
    const wantFc = o.swingSide ?? null;
    for (const sd of [1, -1])
      for (const fc of [1, -1]) {
        const dist = Math.min(width * 0.92, avail(sd));
        if (dist < 0.3 || !insideAt(sd, fc, dist * 0.5) || !insideAt(sd, fc, dist)) continue;
        const score = dist + (wantSd === sd ? 10 : 0) + (wantFc === fc ? 5 : 0);
        if (!pick || score > pick.dist + (wantSd === pick.sd ? 10 : 0) + (wantFc === pick.fc ? 5 : 0)) pick = { sd, fc, dist };
      }
    const fc = pick?.fc ?? 1;
    const face = mid.clone().addScaledVector(nW, fc * (t / 2 + 0.025));
    const slideDir = dir.clone().multiplyScalar(pick?.sd ?? 1);
    const slideDist = pick?.dist ?? 0;
    // 通常表示は閉じる。輪切り模型では 6 割開けて、行き来できる所が分かるようにする
    const cutOpen = pick && slideDist >= width * 0.4 ? 0.6 : 0;
    const dmb = new MeshBuilder();
    dmb.clip = localClip(face.clone().setY(0), Math.atan2(-dir.z, dir.x));
    // 幅の広い引戸（1.2m 以上）は、引き違いの戸 2〜4 枚に割って、1 枚おきに半歩ずらして立てる（1 枚の大きな板に見えない）。
    // 部品は 1 つのまま（開け閉めの動き・開く幅は変えない）
    const panels = slidePanels(o.finish, width);
    const pw = lw / panels;
    for (let k = 0; k < panels; k++) {
      const lap = panels > 1 ? 0.03 : 0;
      const cx = -lw / 2 + pw * (k + 0.5) + (k === 0 ? lap / 2 : k === panels - 1 ? -lap / 2 : 0);
      const cz = k % 2 ? fc * doorT : 0;
      leaf(dmb, V(cx, fl + 0.008, cz), pw + (panels > 1 ? (k === 0 || k === panels - 1 ? lap : lap * 2) : 0), H - 0.008 - topGap, doorT * 0.9);
      // 引手は、枠の側の端に（真ん中の板には付けない）。端の 1 枚は、下の引手（引き込む側と反対の端）が付く
      const side = k === 0 ? -1 : k === panels - 1 ? 1 : 0;
      if (panels > 1 && side === (pick?.sd ?? 1)) dmb.box('f.handle', V(side * (lw / 2 - 0.05), fl + 0.85, cz + fc * (doorT * 0.45 + 0.001)), V(1, 0, 0), 0.012, 0.35, 0.002);
    }
    // 引手（細い縦長の彫り込みを暗い線で表現。引き込む側と反対の端）
    if (!finishPull(dmb, o.finish, 'slide', { x: -(pick?.sd ?? 1) * (lw / 2), inward: (pick?.sd ?? 1) > 0 ? 1 : -1, y: fl, th: doorT * 0.9, z: panels > 1 && (pick?.sd ?? 1) < 0 && (panels - 1) % 2 ? fc * doorT : 0 }))
      dmb.box('f.handle', V(-(pick?.sd ?? 1) * (lw / 2 - 0.05), fl + 0.85, (panels > 1 && (pick?.sd ?? 1) < 0 && (panels - 1) % 2 ? fc * doorT : 0) + fc * (doorT * 0.45 + 0.001)), V(1, 0, 0), 0.012, 0.35, 0.002);
    meta.doors.push({
      id: o.id,
      kind: 'slide',
      level: f.level,
      origin: face.clone().setY(0),
      yaw0: Math.atan2(-dir.z, dir.x),
      openAngle: 0,
      slideDir,
      slideDist,
      staticOpen: 0,
      cutOpen,
      mb: dmb,
      width: lw,
    });
    // 開けたときに板が来る位置（家具・カメラが避ける範囲）
    const cs = face.clone().addScaledVector(slideDir, slideDist * cutOpen).setY(fl);
    meta.doorLeaves.push({ a: cs.clone().addScaledVector(dir, -lw / 2), b: cs.clone().addScaledVector(dir, lw / 2) });
    if (!spec.doors.fullHeight && o.finish !== 'blend') mb.box(trim, face.clone().setY(head + cw), dir, width * 2, 0.04, 0.03);
  }
}

/**
 * 波打つ薄い布（カーテン）: 壁に沿う方向 dir に長さ len、正弦波（振幅 3.5cm・周期 11cm）で前後にうねる面を、両面で作る
 */
function curtainWave(mb: MeshBuilder, start: THREE.Vector3, dir: THREE.Vector3, outN: THREE.Vector3, len: number, y0: number, y1: number) {
  const period = 0.11;
  const amp = 0.035;
  const n = Math.max(4, Math.round((len / period) * 6));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const u = (len * i) / n;
    const w = Math.sin((u / period) * Math.PI * 2) * amp;
    pts.push(start.clone().addScaledVector(dir, u).addScaledVector(outN, w));
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i].clone().setY(y0);
    const b = pts[i + 1].clone().setY(y0);
    const c = pts[i + 1].clone().setY(y1);
    const d = pts[i].clone().setY(y1);
    mb.quad('f.curtain', a, b, c, d, dir, V(0, 1, 0));
    mb.quad('f.curtain', b, a, d, c, dir, V(0, 1, 0));
  }
}

/**
 * 部屋の辺 p→q（mm）から、その辺に沿う壁の室内側の面までの距離 (m)。inward = 室内側の向き（単位ベクトル）。
 * 部屋の多角形は壁の芯に沿うことが多いが、面に沿うこともあるので、沿う壁を探して測る。見つからなければ 65mm
 */
function wallFaceOffsetM(f: Floor, p: Vec2, q: Vec2, inward: { x: number; y: number }): number {
  const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  const ang = Math.atan2(q.y - p.y, q.x - p.x);
  let best = 0.065;
  let bd = 140;
  for (const w of f.walls) {
    let da = Math.abs(Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x) - ang) % Math.PI;
    da = Math.min(da, Math.PI - da);
    if (da > 0.14) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const t = Math.max(0, Math.min(1, ((mid.x - w.a.x) * (w.b.x - w.a.x) + (mid.y - w.a.y) * (w.b.y - w.a.y)) / (L * L)));
    const cx = w.a.x + (w.b.x - w.a.x) * t;
    const cy = w.a.y + (w.b.y - w.a.y) * t;
    const dist = Math.hypot(cx - mid.x, cy - mid.y);
    if (dist >= bd) continue;
    bd = dist;
    // 壁の芯が辺より室内側にあれば +、外側にあれば −
    const s = (cx - mid.x) * inward.x + (cy - mid.y) * inward.y;
    best = Math.max(0.01, (s + w.thickness / 2) * MM);
  }
  return best;
}

/** 間接照明が壁を照らす光の、天井からの長さ (m) */
const WASH_H = 0.6;

/**
 * 部屋の辺 p→q（mm）のうち、天井まで立つ壁が沿っていて、戸・窓の無い区間（辺の p からの距離。m）。
 * 壁の無い所（隣の空間に開いている）・腰壁・開口の所は入らない
 */
function solidWallRuns(f: Floor, p: Vec2, q: Vec2): [number, number][] {
  const L = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  const ux = (q.x - p.x) / L;
  const uy = (q.y - p.y) / L;
  const off = (pt: Vec2) => Math.abs(-(pt.x - p.x) * uy + (pt.y - p.y) * ux);
  const out: [number, number][] = [];
  for (const w of f.walls) {
    const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (wl < 200) continue;
    if (Math.abs(((w.b.x - w.a.x) * uy - (w.b.y - w.a.y) * ux) / wl) > 0.14) continue;
    if (off(w.a) > 140 || off(w.b) > 140) continue;
    if (w.topMm != null && w.topMm < f.ceilingHeight - 100) continue;
    const ta = (w.a.x - p.x) * ux + (w.a.y - p.y) * uy;
    const tb = (w.b.x - p.x) * ux + (w.b.y - p.y) * uy;
    const run: [number, number] = [Math.max(0, Math.min(ta, tb)), Math.min(L, Math.max(ta, tb))];
    if (run[1] - run[0] < 300) continue;
    const sgn = tb >= ta ? 1 : -1;
    const holes = f.openings
      .filter((o) => o.wallId === w.id)
      .map((o): [number, number] => {
        const x0 = ta + sgn * o.t0;
        const x1 = ta + sgn * o.t1;
        return [Math.min(x0, x1) - 60, Math.max(x0, x1) + 60];
      });
    out.push(...subtractIntervals(run, mergeIntervals(holes)));
  }
  return mergeIntervals(out, 20).map(([a, b]): [number, number] => [a * MM, b * MM]);
}

/**
 * ダウンライトが近くの壁に落とす光（スカラップ）。器具 (x, z)（m）から 0.3〜1.15 m の、天井まで立つ壁の面に、
 * 光の形の絵（f.coveGlowScallop）を加算で重ねる。設計事務所の内観パースは、壁際のダウンライトの光のだまりで壁に表情を付ける。
 * 以前は器具が白い点として天井に並ぶだけで、壁も床も一様な明るさだった。窓・戸の所と、隣の部屋の壁には出さない
 */
function lampScallops(mb: MeshBuilder, f: Floor, r: Room, x: number, z: number, ceil: number, fl: number, key = 'f.coveGlowScallop') {
  for (const w of f.walls) {
    if (w.arc) continue;
    if (w.topMm != null && w.topMm < roomCeilingMm(f, r) - 100) continue;
    const ax = w.a.x * MM;
    const az = w.a.y * MM;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) * MM;
    if (L < 0.6) continue;
    const ux = ((w.b.x - w.a.x) * MM) / L;
    const uz = ((w.b.y - w.a.y) * MM) / L;
    const t = (x - ax) * ux + (z - az) * uz;
    const s = -(x - ax) * uz + (z - az) * ux;
    const a = Math.abs(s) - (w.thickness * MM) / 2;
    if (a < 0.3 || a > 1.15 || t < 0.15 || t > L - 0.15) continue;
    // 器具から壁へ向かう向き
    const sg = s >= 0 ? 1 : -1;
    const nx = uz * sg;
    const nz = -ux * sg;
    // この部屋の壁か: 壁の面のすぐ手前（5cm）が、器具のある部屋の中
    if (!pointInPolygon({ x: (x + nx * (a - 0.05)) / MM, y: (z + nz * (a - 0.05)) / MM }, r.polygon)) continue;
    // 窓・戸: 光の中心が掛かるなら出さない。横の広がりは、いちばん近い開口の手前まで
    let lo = Math.max(0, t - SCALLOP.u * a);
    let hi = Math.min(L, t + SCALLOP.u * a);
    let blocked = false;
    for (const o of f.openings) {
      if (o.wallId !== w.id) continue;
      const o0 = o.t0 * MM - 0.05;
      const o1 = o.t1 * MM + 0.05;
      if (t > o0 && t < o1) {
        blocked = true;
        break;
      }
      if (o1 <= t) lo = Math.max(lo, o1);
      else if (o0 >= t) hi = Math.min(hi, o0);
    }
    if (blocked || hi - lo < 0.3) continue;
    const full = SCALLOP.z * a;
    const h = Math.min(full, ceil - fl - 0.06);
    const span = 2 * SCALLOP.u * a;
    const c = V(ax + ux * ((lo + hi) / 2) - nx * ((w.thickness * MM) / 2 + 0.004), ceil - 0.012 - h / 2, az + uz * ((lo + hi) / 2) - nz * ((w.thickness * MM) / 2 + 0.004));
    mb.glowPlane(key, c, V(ux, 0, uz), V(0, 1, 0), hi - lo, h, [0.5 + (lo - t) / span, 1 - h / full, 0.5 + (hi - t) / span, 1]);
  }
}

/** 主室（LDK）: 天井を別の素材にできる部屋 */
/** 個室（壁と天井を LDK と別の色にできる。presets.ts の privateWall・privateCeiling） */
export const PRIVATE_ROOMS = new Set<Room['type']>(['bedroom', 'kids']);
export const PRIVATE_WALL_KEY = 'int.wall:private';
export const PRIVATE_CEILING_KEY = 'int.ceiling:private';
const MAIN_CEILING_ROOMS = new Set<Room['type']>(['ldk', 'living', 'dining', 'kitchen']);
/**
 * 主室（LDK）の天井の器具・壁に落ちる光の、材料の鍵の添え字。昼・朝は材料の側で見えなくする（materials.ts）。
 * 御社のご提案パースは、昼の LDK の天井に器具を描かない（9/10 邸。天井が 1 枚の面に見える）。描くのは夕景・夜と、廊下・水まわり・個室
 */
export const MAIN_LAMP_SUFFIX = ':main';

/** 天井のダウンライト・間接照明 */
function buildCeilingDetails(mb: MeshBuilder, f: Floor, fl: number, spec: BuilderSpec, ceilVoids: { minX: number; minY: number; maxX: number; maxY: number }[] = [], out: BuildingMeta['downlights'] = []) {
  // 上が吹抜・階段で天井の無い所（mm）。そこには器具を付けない（以前は LDK の吹抜の空中に、1 階の天井の高さでダウンライトが浮いていた）
  const openAbove = (xMm: number, yMm: number, margin = 100) => ceilVoids.some((v) => xMm > v.minX - margin && xMm < v.maxX + margin && yMm > v.minY - margin && yMm < v.maxY + margin);
  for (const r of f.rooms) {
    const ceil = fl + roomCeilingMm(f, r) * MM;
    if (['closet', 'storage', 'void', 'balcony', 'porch', 'stairs', 'garage'].includes(r.type) || outdoorRoom(r)) continue;
    const xs = r.polygon.map((p) => p.x * MM);
    const zs = r.polygon.map((p) => p.y * MM);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const z0 = Math.min(...zs);
    const z1 = Math.max(...zs);
    if (spec.lighting === 'downlight') {
      // 照明計画: 小さな（φ75）ダウンライトを 3 灯一列のまとまりにして点在させる（均等にばらまかない）。
      // 小さな部屋・水まわりは 1 灯
      // LDK の器具は別の鍵にして、昼・朝は見せない（夜・夕景の光の位置は同じ）
      const sfx = MAIN_CEILING_ROOMS.has(r.type) ? MAIN_LAMP_SUFFIX : '';
      const lamp = (x: number, z: number, rr: number): boolean => {
        if (!pointInPolygon({ x: x / MM, y: z / MM }, r.polygon)) return false;
        if (openAbove(x / MM, z / MM)) return false;
        mb.cylinder('f.downlightRing' + sfx, V(x, ceil - 0.004, z), rr + 0.008, 0.003, 20);
        mb.cylinder('f.downlight' + sfx, V(x, ceil - 0.006, z), rr, 0.003, 20);
        lampScallops(mb, f, r, x, z, ceil, fl, 'f.coveGlowScallop' + sfx);
        return true;
      };
      const W = x1 - x0;
      const Dp = z1 - z0;
      const small = ['bath', 'toilet', 'washroom', 'closet', 'storage', 'hall', 'entrance', 'corridor'].includes(r.type) || W * Dp < 7;
      if (small) {
        if (lamp((x0 + x1) / 2, (z0 + z1) / 2, 0.04)) out.push({ pos: V((x0 + x1) / 2, ceil, (z0 + z1) / 2), roomId: r.id, lamps: 1 });
      } else {
        const alongX = W >= Dp;
        const L = alongX ? W : Dp;
        const S = alongX ? Dp : W;
        const nL = Math.max(1, Math.round((L - 1.0) / 2.7));
        const nS = S >= 4.6 ? 2 : 1;
        for (let i = 0; i < nL; i++)
          for (let j = 0; j < nS; j++) {
            const cL = nL === 1 ? L / 2 : 0.9 + ((L - 1.8) * i) / (nL - 1);
            const cS = nS === 1 ? S / 2 : 0.9 + ((S - 1.8) * j) / (nS - 1);
            const sum = V(0, 0, 0);
            let lit = 0;
            for (const k of [-1, 0, 1]) {
              const a = cL + k * 0.3;
              const x = alongX ? x0 + a : x0 + cS;
              const z = alongX ? z0 + cS : z0 + a;
              if (!lamp(x, z, 0.0375)) continue;
              sum.add(V(x, ceil, z));
              lit++;
            }
            if (lit) out.push({ pos: sum.multiplyScalar(1 / lit), roomId: r.id, lamps: lit });
          }
      }
    } else if (!['bath', 'toilet'].includes(r.type) && !openAbove((x0 + x1) / 2 / MM, (z0 + z1) / 2 / MM)) {
      mb.cylinder('f.lampShade', V((x0 + x1) / 2, ceil - 0.08, (z0 + z1) / 2), 0.28, 0.08, 28);
    }
    // 間接照明: LDK・リビング・寝室の長い壁の天井際（窓のない壁）
    // 天井の凹みを描き分けてある図面では、図面に無い間接照明は足さない（描いてある所だけ）
    if (spec.indirectLighting && !f.ceilingRecesses?.length && ['ldk', 'living', 'bedroom'].includes(r.type)) {
      let best: { a: THREE.Vector3; b: THREE.Vector3; len: number; p: Vec2; q: Vec2 } | null = null;
      for (let i = 0; i < r.polygon.length; i++) {
        const p = r.polygon[i];
        const q = r.polygon[(i + 1) % r.polygon.length];
        const len = Math.hypot(q.x - p.x, q.y - p.y) * MM;
        if (len < 2.4) continue;
        const hasWin = f.openings.some((o) => {
          if (o.kind !== 'window') return false;
          const w = f.walls.find((w) => w.id === o.wallId);
          if (!w) return false;
          const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
          const tm = (o.t0 + o.t1) / 2 / L;
          const c = { x: w.a.x + (w.b.x - w.a.x) * tm, y: w.a.y + (w.b.y - w.a.y) * tm };
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const t = Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / (dx * dx + dy * dy)));
          return Math.hypot(p.x + dx * t - c.x, p.y + dy * t - c.y) < 300;
        });
        if (hasWin) continue;
        // 吹抜の下の壁（天井が無い）には付けない: 壁の内側 25cm の所が吹抜なら除く
        {
          const mx = (p.x + q.x) / 2;
          const my = (p.y + q.y) / 2;
          const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
          const nx = (-(q.y - p.y) / l) * 250;
          const ny = ((q.x - p.x) / l) * 250;
          const inside = pointInPolygon({ x: mx + nx, y: my + ny }, r.polygon) ? { x: mx + nx, y: my + ny } : { x: mx - nx, y: my - ny };
          if (openAbove(inside.x, inside.y, 0)) continue;
        }
        if (!best || len > best.len) best = { a: V(p.x * MM, 0, p.y * MM), b: V(q.x * MM, 0, q.y * MM), len, p, q };
      }
      if (best) {
        const d = best.b.clone().sub(best.a).normalize();
        const n = new THREE.Vector3(-d.z, 0, d.x);
        const mid = best.a.clone().add(best.b).multiplyScalar(0.5);
        // 室内側へ
        const inside = pointInPolygon({ x: (mid.x + n.x * 0.3) / MM, y: (mid.z + n.z * 0.3) / MM }, r.polygon) ? 1 : -1;
        const c = mid.clone().addScaledVector(n, inside * 0.16);
        // 天井のスリット（幅 140）。壁側の 90 が光る帯で、部屋側に細い影の縁が残る
        mb.box('int.shadowGap', c.clone().setY(ceil - 0.005), d, best.len - 0.3, 0.005, 0.14);
        mb.box('f.cove', c.clone().addScaledVector(n, -inside * 0.02).setY(ceil - 0.012), d, best.len - 0.36, 0.006, 0.09);
        // 壁を照らす光: 壁の面のすぐ手前に、天井際から下へ弱くなる光の面（加算）を重ねる。
        // 天井まで立つ壁のある区間にだけ（戸・窓・壁の無い所・腰壁の上には出さない: 光だけが宙に浮いて見える）
        const inward = { x: n.x * inside, y: n.z * inside };
        const face = wallFaceOffsetM(f, best.p, best.q, inward) + 0.004;
        for (const [t0, t1] of solidWallRuns(f, best.p, best.q)) {
          const lenRun = t1 - t0 - 0.06;
          if (lenRun < 0.3) continue;
          const at = best.a.clone().addScaledVector(d, (t0 + t1) / 2).addScaledVector(n, inside * face);
          mb.glowPlane('f.coveGlow', at.setY(ceil - 0.02 - WASH_H / 2), d, V(0, 1, 0), lenRun, WASH_H);
        }
      }
    }
  }
}

/** 平面の多角形 pts（y は無視）を、高さ y0〜y1 の柱（上面・下面・側面）にする */
function prism(mb: MeshBuilder, key: string, pts: THREE.Vector3[], y0: number, y1: number) {
  const up = V(0, 1, 0);
  const top = pts.map((q) => q.clone().setY(y1));
  const bot = pts.map((q) => q.clone().setY(y0));
  mb.polygon(key, top, up, V(1, 0, 0), V(0, 0, 1));
  mb.polygon(key, bot, V(0, -1, 0), V(1, 0, 0), V(0, 0, 1));
  const c = pts.reduce((a, q) => a.add(q), new THREE.Vector3()).multiplyScalar(1 / pts.length);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const n = V(b.z - a.z, 0, -(b.x - a.x));
    if (n.lengthSq() < 1e-10) continue;
    const midP = a.clone().add(b).multiplyScalar(0.5);
    const out = n.dot(midP.clone().sub(c).setY(0)) >= 0;
    const [p, q] = out ? [a, b] : [b, a];
    // 外向きの面: 外から見て反時計回りに
    const quad = [p.clone().setY(y0), q.clone().setY(y0), q.clone().setY(y1), p.clone().setY(y1)];
    const nn = new THREE.Vector3().subVectors(quad[1], quad[0]).cross(new THREE.Vector3().subVectors(quad[2], quad[0]));
    const want = out ? n : n.clone().negate();
    if (nn.dot(want) >= 0) mb.quad(key, quad[0], quad[1], quad[2], quad[3]);
    else mb.quad(key, quad[1], quad[0], quad[3], quad[2]);
  }
  // 切断面の掛かる絵（輪切り・断面）: 切り口を閉じる（回り段の踏板・その下の木の台。閉じないと、切った所から中の空洞が見える）
  if (mb.clip) {
    const n = pts.length;
    const edges: [number, number][] = [];
    for (let i = 0; i < n; i++) edges.push([i, (i + 1) % n], [n + i, n + ((i + 1) % n)], [i, n + i]);
    mb.capConvex(key, [...bot, ...top], edges);
  }
}

/** 向きのある直方体（中心と軸は行列 m、寸法 lx × ly × lz）の 8 つの角と 12 本の辺。切り口を閉じるのに使う */
function orientedBoxFrame(m: THREE.Matrix4, lx: number, ly: number, lz: number): { corners: THREE.Vector3[]; edges: [number, number][] } {
  const corners: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) corners.push(V(((i & 1 ? 1 : -1) * lx) / 2, ((i & 2 ? 1 : -1) * ly) / 2, ((i & 4 ? 1 : -1) * lz) / 2).applyMatrix4(m));
  const edges: [number, number][] = [];
  for (let i = 0; i < 8; i++) for (const b of [1, 2, 4]) if (!(i & b)) edges.push([i, i | b]);
  return { corners, edges };
}

/** 踏板の素材のキー（指定が無い・「床に合わせる」は int.stairs） */
const treadKeyOf = (look: StairLook | undefined): string => (look?.tread && look.tread !== 'floor' ? `int.stairs@${look.tread}` : 'int.stairs');
/** 鉄の骨組み・手すりの素材のキー（黒 = テイストの金物の色、白 = 白く塗った鉄） */
/** 斜めの階段の傾きを戻した向きで見た階（壁・部屋の位置だけ） */
function untilted(f: Floor, s: Stair): Floor {
  const q = (p: Vec2) => tiltPoint(s, p, true);
  // 斜めの壁は、戻すと縦横の壁になる（わずかなずれは、手すり・桁の「壁に沿う側」の判定が吸収する）
  const near = (w: Wall) => Math.abs(w.a.x - w.b.x) < 12 || Math.abs(w.a.y - w.b.y) < 12;
  const walls = f.walls.map((w) => {
    const v = { ...w, a: q(w.a), b: q(w.b) };
    if (!near(v)) return v;
    if (Math.abs(v.a.x - v.b.x) < 12) v.a.x = v.b.x = (v.a.x + v.b.x) / 2;
    else v.a.y = v.b.y = (v.a.y + v.b.y) / 2;
    return v;
  });
  return { ...f, walls, rooms: f.rooms.map((r) => ({ ...r, polygon: r.polygon.map(q) })) };
}

/** 浴室・トイレなどの小窓（曇りガラス）: 木の額縁を回さない（水まわりは樹脂の枠のまま） */
const frosted0 = (o: Opening): boolean => o.windowStyle === 'small';

const frameKeyOf = (look: StairLook | undefined): string => (look?.frame === 'white' ? 'f.steelWhite' : 'f.metal');

/**
 * 階段の下の下がり天井: 成り立つ形に直して立てた階段の高い段が、隣の部屋（階段の下のトイレ・収納の角）の上を渡る所。
 * 上の階の床と、その部屋の天井には階段の形の開口があくので、そのままだと、部屋の中から見上げて踏板・桁・上の階が見える。
 * その部屋の中だけ、階段の下（そこを渡るいちばん低い段の、1 段と 100 下 = 桁の下端より下）に天井の板を張り、部屋の天井までの立ち上がりを壁の仕上げでふさぐ
 * （階段の下の部屋は、天井を階段なりに下げて納めるのがふつう）。立ち上がりは、階段の外まわりの辺だけ（階段の続く側は、昇る人が通るのであけておく）。
 * 読み取りどおりに立てた階段には何も足さない（`__NO_STAIR_SOFFIT` で足さない）
 */
function buildStairSoffits(mb: MeshBuilder, p: PlannedStair, f: Floor, y0: number, y1: number) {
  if ((globalThis as { __NO_STAIR_SOFFIT?: boolean }).__NO_STAIR_SOFFIT) return;
  const covers = stairOverRooms(p, f, (y1 - y0) / MM);
  if (!covers.length) return;
  /** 桁は、踏板の線から 1 段ぶんほど下まで出る */
  const riser = (y1 - y0) / Math.max(1, p.steps);
  const foot = stairFootprint(p.stair);
  const inFoot = (x: number, y: number) => foot.some((r) => x > r.minX && x < r.maxX && y > r.minY && y < r.maxY);
  for (const c of covers) {
    const ceil = y0 + roomCeilingMm(f, c.room) * MM;
    // 人の頭より低くはしない（低い段が隣の部屋に入る形は、計画の側で採っていない）
    const y = Math.min(ceil, Math.max(y0 + 1.5, y0 + c.lowMm * MM - riser - 0.1));
    const r = c.rect;
    mb.aabb(MAIN_CEILING_ROOMS.has(c.room.type) ? 'int.ceilingMain' : 'int.ceiling', V(r.minX * MM, y - 0.012, r.minY * MM), V(r.maxX * MM, y, r.maxY * MM));
    if (ceil - y < 0.02) continue;
    const mx = (r.minX + r.maxX) / 2;
    const my = (r.minY + r.maxY) / 2;
    const T = 0.012;
    // 立ち上がり: 辺のすぐ外が階段の範囲でない辺（= 階段の外まわり）
    if (!inFoot(r.minX - 30, my)) mb.aabb('int.wall', V(r.minX * MM, y, r.minY * MM), V(r.minX * MM + T, ceil, r.maxY * MM));
    if (!inFoot(r.maxX + 30, my)) mb.aabb('int.wall', V(r.maxX * MM - T, y, r.minY * MM), V(r.maxX * MM, ceil, r.maxY * MM));
    if (!inFoot(mx, r.minY - 30)) mb.aabb('int.wall', V(r.minX * MM, y, r.minY * MM), V(r.maxX * MM, ceil, r.minY * MM + T));
    if (!inFoot(mx, r.maxY + 30)) mb.aabb('int.wall', V(r.minX * MM, y, r.maxY * MM - T), V(r.maxX * MM, ceil, r.maxY * MM));
  }
}

/**
 * 階段（直・折り返し・コの字・かね折れ）。
 * つくりはコーディネートの「階段」の品目（家に 1 つ）、手すり・桁・踏板の色・鉄の色は、こだわり指定（参考資料）で階段ごとに変えられる（Stair.look。core/focus.ts）。
 * 指定が無ければ御社の施工事例の形 = 両側の黒い鋼板のささら桁に木の踏板（蹴込みなし）＋細いフラットバーの手すり
 *  - steel: 厚さ 40 の踏板を、両側のささら桁（黒皮鉄の鋼板 t12 × 250）で支える。蹴込みなし。look.stringer = 'center' なら中央の力桁 1 本
 *  - woodSkeleton: 厚さ 40 の踏板を、両側の木の側板（36 × 260。黒の塗りつぶし = コーディネートの「木製スケルトン階段」）で支える。蹴込みなし
 *  - box: 箱階段。蹴込み板があり、段の両脇は床まで閉じる（下は収納・壁）
 *  - cantilever: 片持ち。厚さ 90 の踏板だけ（桁・側板は見せない）。手すりは上の 1 本だけ（横桟なし）。
 *    御社のご提案パースの片持ち階段は、厚い板（蹴上の半分ほど）が壁から浮いて並び、細い手すりが 1 本通る
 */
function buildStairs(mb: MeshBuilder, s: Stair, y0: number, y1: number, f?: Floor, build: StairBuild = 'steel', opts: { glow?: boolean; stringer?: StairStringer; overHole?: boolean } = {}) {
  const rise = y1 - y0;
  const n = effectiveStepCount(rise / MM, s);
  const rh = rise / n;
  const tread = treadKeyOf(s.look);
  // 木の塊（昇り口の木の箱・ひな壇の台）の側面と蹴込み: 踏板と同じ木で、木目は横に通す。
  // 踏板のキーのままだと、塊ごとに「長い辺の向き」へ木目が回り、背の高い塊は縦目・低い塊は横目の継ぎはぎに見えていた
  const mass = tread.replace(/^int\.stairs/, 'int.stairsMass');
  const frame = frameKeyOf(s.look);
  // 手すり: こだわり指定 → 図面から読んだ作り（吹抜を囲む腰壁など）→ アイアン
  const rail: StairRail = s.look?.rail ?? s.rail ?? 'bar';
  // 鉄骨階段の桁: こだわり指定 → テイストの決まり（白い内装は稲妻ささら）→ 両側のささら桁
  const stringer: StairStringer = build === 'steel' ? (s.look?.stringer ?? opts.stringer ?? 'side') : 'side';
  const centerStringer = build === 'steel' && stringer === 'center';
  const zigzag = build === 'steel' && stringer === 'zigzag';
  const thick = build === 'cantilever' ? Math.min(0.09, rh * 0.5) : build === 'box' ? 0.03 : 0.04;
  const lay = stairLayout(s, n);
  // 昇り口の短い列は木の箱（御社のご提案: 事例02。昇り口の 4 段と踊り場は、側面も蹴込みも木の塊。その先の列は、下の階の上を渡るので桁で軽く見せる）。
  // 鉄骨階段で、曲がる階段の最初の列が 2〜6 段のとき: その列と、続く踊り場・回り段を床まで木で詰める。
  // 昇り口の広い段（ひな壇）のある階段は、ひな壇がその役をするので変えない
  const boxed = new Set<object>();
  if (build === 'steel' && !opts.overHole && !centerStringer && !lay.plinths?.length && !(globalThis as { __NO_STAIR_BOX?: boolean }).__NO_STAIR_BOX) {
    const ps = lay.pieces;
    let k = 0;
    while (k < ps.length && ps[k].kind === 'tread' && ps[k].dir.x === ps[0].dir.x && ps[k].dir.y === ps[0].dir.y) k++;
    if (k >= 2 && k <= 6 && ps.slice(k).some((q) => q.kind === 'tread')) {
      for (let j = 0; j < k; j++) boxed.add(ps[j]);
      for (let j = k; j < ps.length && ps[j].kind !== 'tread'; j++) boxed.add(ps[j]);
    }
  }
  // 木の塊のうち、次の部品（次の段・踊り場）も木の塊のもの: 奥を次の塊の前面まで伸ばせる
  const boxedThenBox = new Set<object>();
  lay.pieces.forEach((q, j) => {
    if (boxed.has(q) && j + 1 < lay.pieces.length && boxed.has(lay.pieces[j + 1])) boxedThenBox.add(q);
  });
  const put = (p: { kind?: string; minX: number; minY: number; maxX: number; maxY: number; i: number; dir: { x: number; y: number }; poly?: { x: number; y: number }[] }, yTop: number) => {
    const min = V(p.minX * MM, yTop - thick, p.minY * MM);
    const max = V(p.maxX * MM, yTop, p.maxY * MM);
    if (max.x - min.x < 0.01 || max.z - min.z < 0.01) return;
    const inBox = boxed.has(p);
    if (p.poly && p.poly.length >= 3) {
      // 回り段（三角・台形の踏板）
      const pts = p.poly.map((q) => V(q.x * MM, 0, q.y * MM));
      prism(mb, tread, pts, yTop - thick, yTop);
      if (inBox) {
        if (yTop - thick - y0 > 0.01) prism(mb, mass, pts, y0, yTop - thick);
        return;
      }
      if (build === 'box') {
        // 蹴込み板: この段に上がる縁（多角形の最初の 2 点）に、1 段下の天端から踏板の下まで
        const lo = Math.max(y0, yTop - rh);
        const hi = yTop - thick;
        if (hi - lo > 0.01) {
          const a = pts[0];
          const b = pts[1];
          mb.quad('int.wall', a.clone().setY(lo), b.clone().setY(lo), b.clone().setY(hi), a.clone().setY(hi));
          mb.quad('int.wall', b.clone().setY(lo), a.clone().setY(lo), a.clone().setY(hi), b.clone().setY(hi));
        }
      }
      return;
    }
    // 踏板は角を落とす（糸面 R4）: 角に光の筋が入り、板の厚みが読める（真四角の箱は、作り物に見える）。
    // 切断面の掛かる絵（輪切り・断面）では真四角の板にして、切り口を板の小口で閉じる（角を落とした形は切り口が閉じず、中が抜けて見える）
    // 板で組んだ箱にするのは、鉛直に切る絵（断面）だけ。水平に切る絵（輪切り）は木の塊のまま、切り口を木で閉じる
    // （上から見下ろす絵で箱を空にすると、踊り場が「木の枠の穴」に見える）
    const shell = inBox && !!mb.clip && Math.abs(mb.clip.n.y) < 0.5 && !(globalThis as { __NO_STAIR_BOX_SHELL?: boolean }).__NO_STAIR_BOX_SHELL;
    if (mb.clip) {
      // 板で組む箱の踏板は、奥を次の段の蹴込み板の下まで伸ばす（蹴込み板は段鼻から 18 引っ込むので、伸ばさないと踏板の奥に 18 のすき間があく）
      const ext = shell && boxedThenBox.has(p) ? 0.018 + 0.024 : 0;
      const m0 = min.clone();
      const m1 = max.clone();
      if (Math.abs(p.dir.x) > 0.5) {
        if (p.dir.x > 0) m1.x += ext;
        else m0.x -= ext;
      } else if (p.dir.y > 0) m1.z += ext;
      else m0.z -= ext;
      mb.aabb(tread, m0, m1);
    } else mb.roundedBox(tread, V((min.x + max.x) / 2, yTop - thick, (min.z + max.z) / 2), V(1, 0, 0), max.x - min.x, thick, max.z - min.z, 0.004, 2);
    if (shell) {
      // 断面の絵では、木の箱を「板で組んだ箱」として作る: 蹴込み板・両脇の側板（厚 24）。中は空。
      // 木の塊のままだと、切り口が大きな 1 枚の面になり、断面パースでも輪切りでも「箱」にしか見えない（段・踏板・蹴込みが読めない）。
      // 板で組めば、切り口は踏板・蹴込み・側板の小口の線になり、段々の形がそのまま見える。切らない絵の見え方は木の塊と同じ
      const hi = yTop - thick;
      if (hi - y0 > 0.01) {
        const nose = 0.018;
        const ins = 0.01;
        const bt = 0.024;
        const back = boxedThenBox.has(p) ? nose : 0;
        const alongX = Math.abs(p.dir.x) > 0.5;
        const sgn = alongX ? Math.sign(p.dir.x) : Math.sign(p.dir.y);
        // 昇る向きの範囲 [a0, a1]（a0 = 手前。段鼻から 18 引っ込める）と、幅の範囲 [w0, w1]（踏板の小口から 10 引っ込める）
        const lo = alongX ? min.x : min.z;
        const hiA = alongX ? max.x : max.z;
        const a0 = sgn > 0 ? lo + nose : hiA - nose;
        const a1 = sgn > 0 ? hiA + back : lo - back;
        const w0 = (alongX ? min.z : min.x) + ins;
        const w1 = (alongX ? max.z : max.x) - ins;
        const panel = (aFrom: number, aTo: number, wFrom: number, wTo: number, yLo: number, yHi: number) => {
          if (yHi - yLo < 0.005 || Math.abs(aTo - aFrom) < 0.002 || Math.abs(wTo - wFrom) < 0.002) return;
          const x0 = alongX ? Math.min(aFrom, aTo) : Math.min(wFrom, wTo);
          const x1 = alongX ? Math.max(aFrom, aTo) : Math.max(wFrom, wTo);
          const z0 = alongX ? Math.min(wFrom, wTo) : Math.min(aFrom, aTo);
          const z1 = alongX ? Math.max(wFrom, wTo) : Math.max(aFrom, aTo);
          mb.aabb(mass, V(x0, yLo, z0), V(x1, yHi, z1));
        };
        // 蹴込み板: 段は 1 段下の踏板の天端から。踊り場は床から（折り返した先の列の下が、昇り口の側から見える）
        const riserLo = p.kind === 'landing' ? y0 : Math.max(y0, yTop - rh);
        panel(a0, a0 + sgn * bt, w0, w1, riserLo, hi);
        // 両脇の側板（床から踏板の下まで）
        panel(a0, a1, w0, w0 + bt, y0, hi);
        panel(a0, a1, w1 - bt, w1, y0, hi);
        // 踊り場の奥の板
        if (p.kind === 'landing') panel(a1 - sgn * bt, a1, w0, w1, y0, hi);
      }
      return;
    }
    if (inBox) {
      // 木の塊: 踏板の下を床まで木で詰める。踏板は、手前（段鼻）を 18、両脇を 10 出す
      const hi = yTop - thick;
      if (hi - y0 > 0.01) {
        const nose = 0.018;
        const ins = 0.01;
        const b0 = V(min.x, y0, min.z);
        const b1 = V(max.x, hi, max.z);
        // 奥は、次の段の塊の前面（段鼻から 18 引っ込んだ位置）まで伸ばす。伸ばさないと、塊と塊の間に 18 の縦の溝が残る
        const back = boxedThenBox.has(p) ? nose : 0;
        if (Math.abs(p.dir.x) > 0.5) {
          if (p.dir.x > 0) {
            b0.x += nose;
            b1.x += back;
          } else {
            b1.x -= nose;
            b0.x -= back;
          }
          b0.z += ins;
          b1.z -= ins;
        } else {
          if (p.dir.y > 0) {
            b0.z += nose;
            b1.z += back;
          } else {
            b1.z -= nose;
            b0.z -= back;
          }
          b0.x += ins;
          b1.x -= ins;
        }
        mb.aabb(mass, b0, b1);
      }
      return;
    }
    if (zigzag) {
      // 稲妻ささらの階段は蹴込み板あり（木・厚 18。段鼻から 20 引っ込める）: 前の段の天端から、この踏板の下まで
      const t = 0.018;
      const set = 0.02;
      const lo = Math.max(y0, yTop - rh);
      const hi = yTop - thick;
      if (hi - lo > 0.01) {
        if (Math.abs(p.dir.x) > 0.5) {
          const x = p.dir.x > 0 ? min.x + set : max.x - set - t;
          mb.aabb(tread, V(x, lo, min.z + 0.012), V(x + t, hi, max.z - 0.012));
        } else {
          const z = p.dir.y > 0 ? min.z + set : max.z - set - t;
          mb.aabb(tread, V(min.x + 0.012, lo, z), V(max.x - 0.012, hi, z + t));
        }
      }
    } else if (build === 'steel') {
      const longX = max.x - min.x >= max.z - min.z;
      const plateT = 0.012;
      const ph = Math.min(0.08, rh * 0.5);
      if (centerStringer) {
        // 力桁の上の受け板（踏板の中央の下に、幅 240 の鋼板 t9）
        const t = 0.009;
        if (longX) mb.aabb(frame, V((min.x + max.x) / 2 - 0.12, yTop - thick - t, min.z + 0.02), V((min.x + max.x) / 2 + 0.12, yTop - thick, max.z - 0.02));
        else mb.aabb(frame, V(min.x + 0.02, yTop - thick - t, (min.z + max.z) / 2 - 0.12), V(max.x - 0.02, yTop - thick, (min.z + max.z) / 2 + 0.12));
      } else {
        // 受け材（踏板の長手方向の両端＝ささら桁の内側に付く薄い板）。壁に沿う側は、桁と同じだけ壁の面の内へ寄せる（壁の中に埋めない）
        const pv = longX ? V(1, 0, 0) : V(0, 0, 1);
        const dv = longX ? V(0, 0, 1) : V(1, 0, 0);
        const cen = V((min.x + max.x) / 2, 0, (min.z + max.z) / 2);
        const depth = longX ? max.z - min.z : max.x - min.x;
        const halfW = (longX ? max.x - min.x : max.z - min.z) / 2;
        for (const sg of [1, -1]) {
          const ins = stairSideInset(f, lay.wall, cen, dv, pv, -depth / 2, depth / 2, halfW, sg);
          // 幅方向の位置（段の中心から）: 小口から 30（＋壁の面までの寄り）内へ、板厚 12
          const o = [sg * (halfW - 0.03 - ins - plateT), sg * (halfW - 0.03 - ins)].sort((u, v) => u - v);
          if (longX) mb.aabb(frame, V(cen.x + o[0], yTop - thick - ph, min.z + 0.02), V(cen.x + o[1], yTop - thick, max.z - 0.02));
          else mb.aabb(frame, V(min.x + 0.02, yTop - thick - ph, cen.z + o[0]), V(max.x - 0.02, yTop - thick, cen.z + o[1]));
        }
      }
    }
    if (build === 'box') {
      // 蹴込み板: 昇る人から見た手前の縁に、1 段下の踏板の天端からこの踏板の下まで
      const t = 0.018;
      const lo = Math.max(y0, yTop - rh);
      const hi = yTop - thick;
      if (hi - lo > 0.01) {
        if (Math.abs(p.dir.x) > 0.5) {
          const x = p.dir.x > 0 ? min.x : max.x - t;
          mb.aabb('int.wall', V(x, lo, min.z), V(x + t, hi, max.z));
        } else {
          const z = p.dir.y > 0 ? min.z : max.z - t;
          mb.aabb('int.wall', V(min.x, lo, z), V(max.x, hi, z + t));
        }
      }
      // 段の両脇を床まで閉じる（段々の側面。壁に沿う側は壁に隠れる）
      const sideT = 0.02;
      if (hi - y0 > 0.02) {
        if (Math.abs(p.dir.x) > 0.5) {
          for (const z of [min.z, max.z - sideT]) mb.aabb('int.wall', V(min.x, y0, z), V(max.x, hi, z + sideT));
        } else {
          for (const x of [min.x, max.x - sideT]) mb.aabb('int.wall', V(x, y0, min.z), V(x + sideT, hi, max.z));
        }
      }
    }
  };
  // 階段の部材（踏板・蹴込み・側板・台・桁・手すり）の切り口は、白い断面でなく、部材そのものの素材で閉じる（断面パース・輪切りで、段が段として読める）
  const noCapSelf = !!(globalThis as { __NO_STAIR_CAP_SELF?: boolean }).__NO_STAIR_CAP_SELF;
  mb.capSelf = !noCapSelf;
  // 昇り口の広い段（ひな壇）: 床からの台。厚い板（段鼻を 20 出す）と、その下の箱。台は入れ子に重なる（図面の描き方と同じ）。
  // 箱階段は蹴込みを壁の色に（ほかの段とそろえる）。それ以外は板と同じ木で、木の塊の台に見せる
  for (const pl of lay.plinths ?? []) {
    const yTop = y0 + rh * pl.i;
    const t = pl.top;
    const b = pl.base;
    if (t.maxX - t.minX < 50 || t.maxY - t.minY < 50) continue;
    mb.roundedBox(tread, V(((t.minX + t.maxX) / 2) * MM, yTop - thick, ((t.minY + t.maxY) / 2) * MM), V(1, 0, 0), (t.maxX - t.minX) * MM, thick, (t.maxY - t.minY) * MM, 0.004, 2);
    if (yTop - thick - y0 > 0.005 && b.maxX - b.minX > 5 && b.maxY - b.minY > 5) mb.aabb(build === 'box' ? 'int.wall' : mass, V(b.minX * MM, y0, b.minY * MM), V(b.maxX * MM, yTop - thick, b.maxY * MM));
  }
  for (const p of lay.pieces) if (!p.wide) put(p, y0 + rh * p.i);
  mb.capSelf = false;
  // 折り返し階段の中央の腰壁（切り口は、ほかの壁と同じ白い断面）
  if (lay.wall) mb.aabb('int.wall', V(lay.wall.minX * MM, y0, lay.wall.minY * MM), V(lay.wall.maxX * MM, lay.wallUp ? y1 + 1.1 : y0 + rise * 0.5 + 0.9, lay.wall.maxY * MM));
  mb.capSelf = !noCapSelf;
  stairRunDetails(mb, lay, rh, y0, f, build, rail, thick, centerStringer, frame, !!opts.glow, { zigzag, boxed });
  mb.capSelf = false;
  // コの字階段の中央の吹抜: 上階の床の縁（踊り場の反対側の辺）に手すり。段の脇の手すりは stairRunDetails が吹抜側に付ける
  if (lay.well && rail !== 'none') {
    const w = lay.well;
    const first = lay.pieces[0];
    const horiz = Math.abs(first.dir.x) > 0.5;
    // 昇り口側の辺（吹抜が上階の廊下に開く縁）
    const a = horiz ? V((first.dir.x > 0 ? w.minX : w.maxX) * MM, y1, w.minY * MM) : V(w.minX * MM, y1, (first.dir.y > 0 ? w.minY : w.maxY) * MM);
    const b = horiz ? V(a.x, y1, w.maxY * MM) : V(w.maxX * MM, y1, a.z);
    if (rail === 'glass') buildGuardPath(mb, 'glass', [a, b], y1, frame);
    else if (rail === 'wall') {
      const d = b.clone().sub(a);
      const L = d.length();
      d.normalize();
      mb.box('int.wall', a.clone().addScaledVector(d, L / 2).setY(y1), d, L, 1.0, 0.1);
    } else if (rail === 'wood') {
      const d = b.clone().sub(a);
      const L = d.length();
      d.normalize();
      const posts = Math.max(2, Math.round(L / 0.9) + 1);
      const tops: THREE.Vector3[] = [];
      for (let k = 0; k < posts; k++) {
        const p = a.clone().addScaledVector(d, (L * k) / (posts - 1));
        mb.box('f.wood', p.clone(), d, 0.04, 0.9, 0.04);
        tops.push(p.clone().setY(y1 + 0.9));
      }
      for (let k = 0; k + 1 < tops.length; k++) mb.tube('f.wood', tops[k], tops[k + 1], 0.022, 0.022, 10);
    } else buildGuardPath(mb, 'steel', [a, b], y1, frame);
  }
}

/**
 * 階段の列・段の脇（sg = 昇る人の右手 +1／左手 −1）に沿う壁（間仕切り・外壁・折り返しの中央の腰壁）の、段の側の面までの寄り（m。踏板の小口から内へ）。
 * 階段の範囲は壁の芯で読むので、踏板の小口は壁の中にある。桁・受け材を小口の位置に置くと壁の中に埋まり、
 * 室内からも断面からも「壁から板だけが生えた階段」に見えていた（桁が 1 本も見えない）。壁の面に沿わせて見せる。
 * c0 = 測る起点（列の最初の段・その段の中心）、d = 昇る向き、perp = 右手の向き、[s0, s1] = 起点から測った列・段の範囲、halfW = 幅の半分
 */
function stairSideInset(f: Floor | undefined, midWall: Rect | undefined, c0: THREE.Vector3, d: THREE.Vector3, perp: THREE.Vector3, s0: number, s1: number, halfW: number, sg: number): number {
  if ((globalThis as { __NO_STAIR_STRINGER_INSET?: boolean }).__NO_STAIR_STRINGER_INSET) return 0;
  let inset = 0;
  /** 壁の帯（幅方向の範囲 [p0, p1]・昇る向きの範囲 [t0, t1]） */
  const band = (p0: number, p1: number, t0: number, t1: number) => {
    if (Math.min(t1, s1) - Math.max(t0, s0) < (s1 - s0) * 0.5) return;
    const face = sg > 0 ? p0 : -p1;
    const far = sg > 0 ? p1 : -p0;
    // 段の側の面が、踏板の小口から内へ 0〜200 にあり、壁の芯は小口の近く（列の真ん中を横切る壁は相手にしない）
    const dd = halfW - face;
    if (dd > 0 && dd <= 0.2 && far > halfW - 0.08) inset = Math.max(inset, dd);
  };
  if (midWall) {
    const cs = [V(midWall.minX * MM, 0, midWall.minY * MM), V(midWall.maxX * MM, 0, midWall.maxY * MM)].map((q) => q.sub(c0));
    const ps = cs.map((q) => q.dot(perp));
    const ts = cs.map((q) => q.dot(d));
    band(Math.min(...ps), Math.max(...ps), Math.min(...ts), Math.max(...ts));
  }
  for (const w of f?.walls ?? []) {
    if (w.arc) continue;
    const qa = V(w.a.x * MM, 0, w.a.y * MM).sub(c0);
    const qb = V(w.b.x * MM, 0, w.b.y * MM).sub(c0);
    const pa = qa.dot(perp);
    const pb = qb.dot(perp);
    // 列に平行な壁だけ
    if (Math.abs(pa - pb) > 0.05) continue;
    const half = ((w.thickness ?? 130) * MM) / 2;
    band((pa + pb) / 2 - half, (pa + pb) / 2 + half, Math.min(qa.dot(d), qb.dot(d)), Math.max(qa.dot(d), qb.dot(d)));
  }
  return inset;
}

/**
 * 段の列（直線の区間）ごとの骨組みと手すり。
 * 骨組み: 鉄骨 = 両側のささら桁（黒皮鉄の鋼板）を勾配なりに（指定で中央の力桁 1 本）／木のスケルトン = 両側の側板／箱階段・片持ち = なし。
 * 手すりは壁の無い側にだけ: アイアン（細いフラットバーの支柱 @ 約 1m ＋ 上の手すり ＋ 横桟 1 本）・ガラス・腰壁・木。
 * 両脇とも壁の列（手すりが 1 本も付かない列）には、壁付けの手すりを 1 本（階段には手すりが要る。無いと作りかけに見える）。
 * glow = 間接照明あり: 壁に沿う列の壁に、勾配なりの細い光の線と、踏板へ落ちる光（階段の壁の間接照明。御社のご提案パースの形）
 */
function stairRunDetails(mb: MeshBuilder, lay: ReturnType<typeof stairLayout>, rh: number, y0: number, f: Floor | undefined, build: StairBuild, rail: StairRail, thick: number, centerStringer = false, metal = 'f.metal', glow = false, more: { zigzag?: boolean; boxed?: Set<object> } = {}) {
  type Piece = (typeof lay.pieces)[number];
  // 階段全体の範囲（先の列が長い折り返しで、上の列の内側が開いているかを見る）
  const all = lay.pieces.reduce((b, p) => ({ minX: Math.min(b.minX, p.minX), minY: Math.min(b.minY, p.minY), maxX: Math.max(b.maxX, p.maxX), maxY: Math.max(b.maxY, p.maxY) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
  const center = (p: Piece) => V(((p.minX + p.maxX) / 2) * MM, 0, ((p.minY + p.maxY) / 2) * MM);
  // 同じ向きに続く踏板を 1 つの区間に
  const runs: Piece[][] = [];
  for (const p of lay.pieces) {
    // 昇り口の広い段（ひな壇）は床からの台: 桁も手すりも付けない（列は、その先の段から始まる）
    if (p.kind !== 'tread' || p.wide) {
      runs.push([]);
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && last.length && last[0].dir.x === p.dir.x && last[0].dir.y === p.dir.y) last.push(p);
    else runs.push([p]);
  }
  const up = new THREE.Vector3(0, 1, 0);
  /** 列ごとの、吹抜側の手すりの両端（支柱の天端）。角でつなぐのに使う（列の最初の段 → 端） */
  const railEnds = new Map<Piece, { first: THREE.Vector3; last: THREE.Vector3; wood: boolean; key: string }>();
  const firstRun = runs.find((r) => r.length >= 1);
  for (const run of runs.filter((r) => r.length >= 2)) {
    const a = run[0];
    const b = run[run.length - 1];
    // 木の箱にした列（昇り口の短い列）: 桁は付けない。手すりは箱の上に立つ
    const boxRun = !!more.boxed?.has(a);
    const d = V(a.dir.x, 0, a.dir.y).normalize();
    const perp = V(-d.z, 0, d.x);
    const ca = center(a).setY(y0 + rh * a.i - thick);
    const cb = center(b).setY(y0 + rh * b.i - thick);
    const treadD = Math.abs(V(b.maxX - b.minX, 0, b.maxY - b.minY).dot(d)) * MM;
    const treadW = Math.abs(V(b.maxX - b.minX, 0, b.maxY - b.minY).dot(perp)) * MM;
    // 勾配なりの軸（x = 勾配の向き、y = それに直交、z = 階段の幅の向き）
    const x = cb.clone().sub(ca);
    const len = x.length() + treadD;
    x.normalize();
    const z = perp.clone();
    const y = new THREE.Vector3().crossVectors(z, x).normalize();
    const mid = ca.clone().add(cb).multiplyScalar(0.5);
    /** 勾配なりの板（厚み t・せい hgt）を、踏板の下 drop・幅方向 off の位置に */
    const sloped = (key: string, hgt: number, t: number, drop: number, off: number) => {
      const geo = new THREE.BoxGeometry(len, hgt, t);
      const m = new THREE.Matrix4().makeBasis(x, y, z);
      m.setPosition(mid.clone().addScaledVector(y, -drop).addScaledVector(z, off));
      mb.addGeometry(key, geo, m);
      geo.dispose();
      // 断面・輪切りで切られた桁は、切り口を桁の素材で閉じる（鋼板・側板の断面として見える）
      if (mb.clip) {
        const fr = orientedBoxFrame(m, len, hgt, t);
        mb.capConvex(key, fr.corners, fr.edges);
      }
    };
    /** 勾配なりで、両端が鉛直の板（手すりのガラス・腰壁）: 踏板の天端の線から lo〜hi の高さ、幅方向 off の位置に */
    const upright = (key: string, lo: number, hi: number, t: number, off: number) => {
      const geo = new THREE.BoxGeometry(len, hi - lo, t);
      const m = new THREE.Matrix4().makeBasis(x, up, z);
      m.setPosition(mid.clone().addScaledVector(up, thick + (lo + hi) / 2).addScaledVector(z, off));
      mb.addGeometry(key, geo, m);
      geo.dispose();
    };
    /** 列の脇（sg）に、天井まで立つ壁が沿っているか（列の長さの 6 割以上） */
    const wallAlong = (sg: number): boolean => {
      if (!f) return false;
      const e0 = center(a).addScaledVector(perp, (sg * treadW) / 2).addScaledVector(d, -treadD / 2);
      const e1 = center(b).addScaledVector(perp, (sg * treadW) / 2).addScaledVector(d, treadD / 2);
      const L = e0.distanceTo(e1);
      if (L < 0.3) return false;
      const cov = solidWallRuns(f, { x: e0.x / MM, y: e0.z / MM }, { x: e1.x / MM, y: e1.z / MM }).reduce((sum, [t0, t1]) => sum + (t1 - t0), 0);
      return cov >= L * 0.6;
    };
    const sides = [1, -1].map((sg) => {
      const wall = wallAlong(sg);
      let open = false;
      const midP = center(run[Math.floor(run.length / 2)]);
      const q = midP.clone().addScaledVector(perp, sg * (treadW / 2 + 0.3));
      if (lay.well && q.x / MM > lay.well.minX && q.x / MM < lay.well.maxX && q.z / MM > lay.well.minY && q.z / MM < lay.well.maxY) open = true;
      // 先の列が階段の範囲を越えて伸びる折り返し（中央の腰壁なし）: 先の列の内側（もう一方の列の側）は開いている。
      // 外側も、壁が沿っていなければ開いている（下の階のホール・LDK の上を渡る）
      else if (lay.innerOpen && run !== firstRun && (!wall || (q.x / MM > all.minX && q.x / MM < all.maxX && q.z / MM > all.minY && q.z / MM < all.maxY))) open = true;
      else if (f && !wall) {
        // 壁が沿っている側は、向こうが部屋でも開いていない（以前は、壁の向こうの部屋を見て、壁際に手すりの支柱を立てていた）
        const r = roomAt(f, q.x / MM, q.z / MM);
        open = !!r && (r.type !== 'stairs' || (!lay.wall && besideSteps({ x: q.x / MM, y: q.z / MM }, all, lay.pieces))) && r.type !== 'closet' && r.type !== 'storage';
      }
      return { sg, open, wall: wall && !open };
    });
    // 腰壁の付く側（開いた側）の桁・側板は、腰壁の中に隠れる。描くと、勾配に直角な桁の小口が、鉛直な腰壁の端から三角に飛び出す
    const behindGuardWall = (sg: number) => rail === 'wall' && !!sides.find((sd) => sd.sg === sg)?.open;
    // 壁に沿う側の桁は、壁の面に沿わせる（stairSideInset）
    const wallInset = (sg: number): number => stairSideInset(f, lay.wall, center(a), d, perp, -treadD / 2, center(a).distanceTo(center(b)) + treadD / 2, treadW / 2, sg);
    const insetOf = new Map<number, number>([1, -1].map((sg) => [sg, wallInset(sg)]));
    if (build === 'steel' && !boxRun) {
      // 力桁（中央 1 本）: 踏板の下 11cm を中心に、幅 100 × せい 180 の角形鋼管
      if (centerStringer) sloped(metal, 0.18, 0.1, 0.11, 0);
      else if (more.zigzag) {
        // 稲妻ささら（両側）: 鋼板 t9 を段の形に折った、せい 100 の細い帯。踏板の下の水平の帯と、段の手前の鉛直の帯を、段ごとにつなぐ。
        // 外の面を踏板の小口より 3mm 外へ（同じ面に重ねない）
        const BAND = 0.1;
        const T = 0.009;
        for (const sg of [1, -1]) {
          if (behindGuardWall(sg)) continue;
          const ins = insetOf.get(sg) ?? 0;
          const off = sg * (ins > 0 ? treadW / 2 - ins - T / 2 - 0.001 : treadW / 2 - T / 2 + 0.003);
          for (const p of run) {
            const pd = Math.abs(V(p.maxX - p.minX, 0, p.maxY - p.minY).dot(d)) * MM;
            const c = center(p).addScaledVector(perp, off);
            const yT = y0 + rh * p.i - thick;
            mb.box(metal, c.clone().setY(yT - BAND), d, pd, BAND, T);
            const lo = Math.max(y0, yT - rh - BAND);
            if (yT - BAND - lo > 0.005) mb.box(metal, c.clone().addScaledVector(d, -pd / 2 + BAND / 2).setY(lo), d, BAND, yT - BAND - lo, T);
          }
        }
      }
      // ささら桁（両側）: 鋼板 t12 × 250。踏板の小口を挟む。外の面を踏板の小口より 3mm 外へ（同じ面に重ねない）
      // 壁に沿う側は、壁の面に沿わせる（面から 1mm 離す。壁の中に埋めない）
      else
        for (const sg of [1, -1]) {
          if (behindGuardWall(sg)) continue;
          const ins = insetOf.get(sg) ?? 0;
          sloped(metal, 0.25, 0.012, 0, sg * (ins > 0 ? treadW / 2 - ins - 0.007 : treadW / 2 - 0.003));
        }
    }
    // 木の側板: 両側に 36 × 260（踏板の小口を受ける）。品目どおり黒の塗りつぶし塗装。外の面は踏板の小口より 3mm 外へ（壁に沿う側は、壁の面に沿わせる）
    if (build === 'woodSkeleton')
      for (const sg of [1, -1]) {
        if (behindGuardWall(sg)) continue;
        const ins = insetOf.get(sg) ?? 0;
        sloped('f.paintBlack', 0.26, 0.036, 0.09, sg * (ins > 0 ? treadW / 2 - ins - 0.019 : treadW / 2 - 0.015));
      }
    /** 段鼻の線（踏板の天端を結ぶ線）から h 上を通る、勾配なりの棒（せい hgt・幅 t）。列の両端は踏板半分ずつ延ばす */
    const railBar = (key: string, h: number, hgt: number, t: number, off: number) => {
      const geo = new THREE.BoxGeometry(len, hgt, t);
      const m = new THREE.Matrix4().makeBasis(x, y, z);
      m.setPosition(mid.clone().addScaledVector(up, thick + h).addScaledVector(z, off));
      mb.addGeometry(key, geo, m);
      geo.dispose();
    };
    // 壁付けの手すり: 手すりの付く開いた側が無い列に、壁の側へ 1 本（段鼻の線から 800。壁から 50 離す）
    // 上を、この階段の先の列が通る側には付けない（昇り始めの列が 2 列ぶんの幅の折り返しで、手すりが戻る列の踏板を突き抜ける）
    const underFlight = (sg: number) =>
      run.some((p) => {
        const e = center(p).addScaledVector(perp, sg * (treadW / 2 - 0.1));
        return lay.pieces.some((o) => o.i > b.i && o.kind === 'tread' && e.x / MM > o.minX && e.x / MM < o.maxX && e.z / MM > o.minY && e.z / MM < o.maxY);
      });
    const railSide = rail !== 'none' && !sides.some((sd) => sd.open) ? (sides.find((sd) => sd.wall && !underFlight(sd.sg)) ?? sides.find((sd) => sd.wall)) : undefined;
    if (railSide) {
      const wood = rail === 'wood' || rail === 'wall';
      const key = wood ? 'f.wood' : metal;
      // 壁の面から 50（階段の範囲は壁の芯で読むので、踏板の小口から測ると、手すりが壁の中に埋まる）
      const off = railSide.sg * (treadW / 2 - (insetOf.get(railSide.sg) ?? 0) - 0.05);
      // 木は 34 角の面取り棒、鉄はフラットバー 9×38 を立てて
      if (wood) railBar(key, 0.8, 0.034, 0.034, off);
      else railBar(key, 0.8, 0.038, 0.009, off);
      // 受け金物: 約 0.9 m ごとに、壁から持ち出す丸棒
      const nb = Math.max(2, Math.round(len / 0.9) + 1);
      for (let k = 0; k < nb; k++) {
        const t = -len / 2 + 0.12 + ((len - 0.24) * k) / (nb - 1);
        const at = mid.clone().addScaledVector(up, thick + 0.8 - 0.02).addScaledVector(x, t).addScaledVector(z, off);
        mb.tube(metal, at, at.clone().addScaledVector(z, railSide.sg * 0.05), 0.005, 0.005, 6);
      }
    }
    // 階段の壁の間接照明: 壁の側に、勾配なりの細い光の線と、その下の壁・踏板へ落ちる光
    if (glow) {
      const ws = railSide ?? sides.find((sd) => sd.wall);
      if (ws) {
        // 壁付けの手すりがあればその下（手すり一体の照明）、無ければ足元（段鼻の線から 280）の埋め込みの線
        const h = railSide ? 0.76 : 0.28;
        const gi = insetOf.get(ws.sg) ?? 0;
        const face = ws.sg * (treadW / 2 - gi - 0.006);
        railBar('f.cove', h, 0.012, 0.006, railSide ? ws.sg * (treadW / 2 - gi - 0.05) : face);
        const washH = railSide ? 0.62 : 0.26;
        mb.glowPlane('f.coveGlow', mid.clone().addScaledVector(up, thick + h - 0.01 - washH / 2).addScaledVector(z, face), x, up, len, washH);
      }
    }
    if (rail === 'none') continue;
    // 手すり: 壁の無い側（踏板の脇 30cm が階段以外の部屋、またはコの字階段の中央の吹抜）にだけ
    for (const { sg, open } of sides) {
      if (!open) continue;
      const off = sg * (treadW / 2 - 0.05);
      if (rail === 'glass') {
        // ガラスのパネル（t12・踏板の上 50〜950）と、上の縁の細い笠木
        upright('ext.glass', 0.05, 0.95, 0.012, off);
        upright(metal, 0.95, 0.975, 0.03, off);
        continue;
      }
      if (rail === 'wall') {
        // 腰壁（厚み 100・踏板の下 250 から上 900）と木の笠木
        // 外の面を踏板の小口より 5mm 外へ（同じ面に重なると、踏板の小口がちらついて見える）
        upright('int.wall', -0.25 - thick, 0.9, 0.1, sg * (treadW / 2 - 0.045));
        upright('f.wood', 0.9, 0.93, 0.12, sg * (treadW / 2 - 0.045));
        continue;
      }
      const wood = rail === 'wood';
      const key = wood ? 'f.wood' : metal;
      // 支柱の位置: 木は踏板 2 枚ごと。アイアンは約 1m（踏板 4 枚）ごとに等分（御社の事例は支柱が少なく、横桟 1 本で軽く見せる）
      const last = run.length - 1;
      const seg = wood ? Math.max(1, Math.round(last / 2)) : Math.max(1, Math.round(last / 4));
      const idx = [...new Set(Array.from({ length: seg + 1 }, (_, j) => Math.round((last * j) / seg)))];
      // 鉄骨のささら桁があるときは、支柱を桁の上に立てる（踏板の小口の位置）
      const postOff = !wood && build === 'steel' && !centerStringer && !boxRun ? sg * (treadW / 2 - 0.006) : off;
      const posts: THREE.Vector3[] = [];
      for (const k of idx) {
        const p = run[k];
        const base = center(p).setY(y0 + rh * p.i).addScaledVector(perp, postOff);
        // 支柱: アイアンはフラットバー 12×38（細い面を昇る向きに）、木は 40 角。踏板の上 900
        if (wood) mb.box(key, base.clone(), d, 0.04, 0.9, 0.04);
        else mb.box(key, base.clone(), d, 0.012, 0.9, 0.038);
        posts.push(base.clone().setY(base.y + 0.9));
      }
      if (posts.length) railEnds.set(run[0], { first: posts[0], last: posts[posts.length - 1], wood, key });
      if (wood) {
        // 木の手すり（支柱の天端を結ぶ）: φ44
        for (let k = 0; k + 1 < posts.length; k++) mb.tube(key, posts[k], posts[k + 1], 0.022, 0.022, 10);
      } else if (posts.length >= 2) {
        // 上の手すり（フラットバー 12×40 を勾配なりに）と、中ほどの横桟 1 本（9×25）: 両端の支柱の間を通す
        const p0 = posts[0];
        const p1 = posts[posts.length - 1];
        const bar = (drop: number, t: number, w: number) => {
          const a0 = p0.clone().setY(p0.y - drop);
          const a1 = p1.clone().setY(p1.y - drop);
          const ax = a1.clone().sub(a0);
          const L = ax.length();
          ax.normalize();
          const ay = new THREE.Vector3().crossVectors(z, ax).normalize();
          const geo = new THREE.BoxGeometry(L + 0.012, t, w);
          const m = new THREE.Matrix4().makeBasis(ax, ay, z);
          m.setPosition(a0.clone().add(a1).multiplyScalar(0.5));
          mb.addGeometry(key, geo, m);
          geo.dispose();
        };
        bar(0.006, 0.012, 0.04);
        // 片持ち階段は上の 1 本だけ（踏板が浮いて見える軽さを、横桟で消さない）
        if (build !== 'cantilever') bar(0.45, 0.009, 0.025);
      }
    }
  }
  // コの字階段（中央が吹抜）の角: 内側の角（回り段の軸）に支柱を立て、前後の列の手すりをつなぐ。
  // 鉄骨・木のスケルトンは、前後の列の内側の桁がこの柱に取り付く（床から立つ）。片持ち・箱階段は手すりの支柱だけ
  if (lay.well) {
    const w = lay.well;
    const wc = { x: (w.minX + w.maxX) / 2, y: (w.minY + w.maxY) / 2 };
    const ps = lay.pieces;
    for (let k = 0; k < ps.length; k++) {
      if (ps[k].kind === 'tread') continue;
      let e = k;
      while (e + 1 < ps.length && ps[e + 1].kind !== 'tread') e++;
      const prev = ps[k - 1];
      const next = ps[e + 1];
      const first = ps[k];
      k = e;
      if (!prev || !next) continue;
      // 軸: 回り段は多角形の最初の点、踊り場は吹抜にいちばん近い角
      const pv = first.poly?.[0] ?? [
        { x: first.minX, y: first.minY },
        { x: first.maxX, y: first.minY },
        { x: first.maxX, y: first.maxY },
        { x: first.minX, y: first.maxY },
      ].sort((p, q) => Math.hypot(p.x - wc.x, p.y - wc.y) - Math.hypot(q.x - wc.x, q.y - wc.y))[0];
      const runOf = (p: Piece) => runs.find((r) => r.includes(p));
      const rIn = runOf(prev);
      const rOut = runOf(next);
      const eIn = rIn ? railEnds.get(rIn[0]) : undefined;
      const eOut = rOut ? railEnds.get(rOut[0]) : undefined;
      const yLow = y0 + rh * prev.i;
      const yHigh = y0 + rh * next.i;
      const at = V(pv.x * MM, 0, pv.y * MM);
      const framed = build === 'steel' || build === 'woodSkeleton';
      if (rail === 'wall') {
        // 腰壁の角: 前後の列の腰壁を、角の太い柱（左官の壁の小口 120 角）でつなぐ。下の列の腰壁の裾から、上の列の腰壁の天端まで。
        // 鉄の柱を立てると、塗り壁の腰壁の角に黒い柱が 1 本だけ見えてしまう
        const lo = yLow - 0.25 - thick;
        const hi = yHigh + 0.9;
        mb.box('int.wall', at.clone().setY(lo), V(1, 0, 0), 0.12, hi - lo, 0.12);
        mb.box('f.wood', at.clone().setY(hi), V(1, 0, 0), 0.14, 0.03, 0.14);
        continue;
      }
      if (framed) {
        // 桁を受ける柱（鉄: 60 角、木: 90 角の黒）。床から、上の列の桁の取り付く高さまで
        const size = build === 'steel' ? 0.06 : 0.09;
        mb.box(build === 'steel' ? metal : 'f.paintBlack', at.clone().setY(y0), V(1, 0, 0), size, yHigh - y0, size);
      }
      if (rail === 'none' || rail === 'glass' || !eIn || !eOut) continue;
      const key = eIn.key;
      // 手すりの支柱（角）: 下の列の手すりの高さから、上の列の手すりの高さまで
      const top0 = yLow + rh * 0.5 + 0.9;
      const top1 = yHigh - rh * 0.5 + 0.9;
      const baseY = framed ? yHigh : y0 + rh * first.i;
      if (eIn.wood) mb.box(key, at.clone().setY(baseY), V(1, 0, 0), 0.04, top1 - baseY, 0.04);
      else mb.box(key, at.clone().setY(baseY), V(1, 0, 0), 0.02, top1 - baseY, 0.02);
      const link = (p: THREE.Vector3, q: THREE.Vector3, r: number) => mb.tube(key, p, q, r, r, 8);
      const r0 = eIn.wood ? 0.022 : 0.007;
      // 上の手すり・中ほどの横桟を、列の端の支柱から角の支柱へ
      for (const drop of eIn.wood ? [0] : build === 'cantilever' ? [0.006] : [0.006, 0.45]) {
        link(eIn.last.clone().setY(eIn.last.y - drop), at.clone().setY(top0 - drop), r0);
        link(at.clone().setY(top1 - drop), eOut.first.clone().setY(eOut.first.y - drop), r0);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 断面パースの切り口（床・基礎）
// ---------------------------------------------------------------------------

/** 断面の切り口の帯 1 本: 切断線に沿った区間（t0〜t1, m）と高さ（y0〜y1, m）。key = 素材 */
export interface PocheBand {
  t0: number;
  t1: number;
  y0: number;
  y1: number;
  key: 'cut.face' | 'ext.foundation';
}

/** 切断線（平面で x·nx + y·nz = d, m）の向き。t はこの向きに測る */
const sectionDir = (sec: { nx: number; nz: number }) => ({ x: -sec.nz, y: sec.nx });

/**
 * 鉛直に切る断面で、床の厚み（床懐）と 1 階の床下（基礎）の切り口を帯で求める。
 * 床の切り口は壁と同じ白い断面、1 階の床下は地面まで基礎の色で閉じる（以前は床が薄い板 1 枚で、その下が暗い空洞になり、
 * 家が地面から浮いて見えた）。吹抜・階段の穴、屋外の区画（バルコニー・ポーチ・外構）は閉じない。
 * 上に階の載らない所には、天井の高さに天井の切り口（厚み 100）を張る（__NO_SECTION_CEILING で張らない）。
 * globalThis.__NO_SECTION_POCHE で切る（以前の、床の切り口を閉じない見え方）
 */
export function sectionPocheBands(model: BuildingModel, sec: { nx: number; nz: number; d: number }, spans?: SectionFloorSpan[]): PocheBand[] {
  if ((globalThis as { __NO_SECTION_POCHE?: boolean }).__NO_SECTION_POCHE) return [];
  const l = Math.hypot(sec.nx, sec.nz) || 1;
  const n = { x: sec.nx / l, y: sec.nz / l };
  const u = sectionDir({ nx: n.x, nz: n.y });
  const d = sec.d;
  const ground = groundFloorOf(model);
  const out: PocheBand[] = [];
  const decks = skipDecks(model);
  const at = (t: number) => ({ x: (n.x * d + u.x * t) / MM, y: (n.y * d + u.y * t) / MM });
  /** 多角形（mm）の辺が切断線と交わる所の t */
  const cross = (poly: Vec2[], ts: number[]) => {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const fa = (a.x * n.x + a.y * n.y) * MM - d;
      const fb = (b.x * n.x + b.y * n.y) * MM - d;
      if ((fa < 0) === (fb < 0)) continue;
      const k = fa / (fa - fb);
      ts.push(((a.x + (b.x - a.x) * k) * u.x + (a.y + (b.y - a.y) * k) * u.y) * MM);
    }
  };
  const rectPoly = (r: Rect): Vec2[] => [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ];
  const inLoops = (loops: Vec2[][], p: Vec2) => loops.filter((lp) => lp.length >= 3 && pointInPolygon(p, lp)).length % 2 === 1;
  const inRects = (rs: Rect[], p: Vec2) => rs.some((r) => p.x > r.minX && p.x < r.maxX && p.y > r.minY && p.y < r.maxY);
  for (let i = 0; i < model.floors.length; i++) {
    const f = model.floors[i];
    const lower = model.floors[i - 1];
    const fl = f.elevation * MM;
    const voids = stairVoidsFor(model, f);
    const ts: number[] = [];
    for (const lp of f.outline) cross(lp, ts);
    if (!ts.length) continue;
    for (const lp of lower?.outline ?? []) cross(lp, ts);
    for (const r of voids) cross(rectPoly(r), ts);
    for (const r of f.rooms) cross(r.polygon, ts);
    for (const r of lower?.rooms ?? []) cross(r.polygon, ts);
    ts.sort((a, b) => a - b);
    const segs: PocheBand[] = [];
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 0.01) continue;
      const p = at((t0 + t1) / 2);
      if (!inLoops(f.outline, p) || inRects(voids, p)) continue;
      const room = roomAt(f, p.x, p.y);
      if (room && (room.type === 'void' || outdoorRoom(room))) continue;
      const garage = f === ground && isBuiltinGarage(room);
      const top = garage ? GARAGE_FLOOR_Y : fl - 0.005 + (room ? roomFloorOffsetMm(room) * MM : 0);
      spans?.push({ level: f.level, t0, t1, y: top, room });
      const lowRoom = lower && inLoops(lower.outline, p) ? roomAt(lower, p.x, p.y) : null;
      const covered = !!lower && inLoops(lower.outline, p) && !(lowRoom && outdoorRoom(lowRoom));
      const push = (y0: number, y1: number, key: PocheBand['key']) => {
        if (y1 - y0 < 0.01) return;
        const last = segs[segs.length - 1];
        if (last && last.key === key && Math.abs(last.t1 - t0) < 1e-6 && Math.abs(last.y0 - y0) < 1e-6 && Math.abs(last.y1 - y1) < 1e-6) last.t1 = t1;
        else segs.push({ t0, t1, y0, y1, key });
      };
      const deck = deckOfRoom(decks, room, f);
      // スキップフロアの板（下があいているもの）: 板の厚みだけ
      if (deck && (deck.m.in === 'up' || deck.m.under === 'open')) push(top - MID_FLOOR_THICK * MM, top, 'cut.face');
      if (deck?.m.in === 'up') continue;
      if (deck?.m.under === 'open') {
        push(-0.1, fl - 0.24, 'ext.foundation');
        push(fl - 0.24, fl - 0.005, 'cut.face');
        continue;
      }
      if (garage) push(-0.1, top, 'ext.foundation');
      else if (covered) {
        // 下の階の天井から、この階の床まで（床懐）
        const ceil = lower.elevation * MM + (lowRoom?.ceilingHeight ?? lower.ceilingHeight) * MM;
        push(Math.min(fl - 0.24, ceil), top, 'cut.face');
      } else if (f === ground) {
        push(-0.1, fl - 0.24, 'ext.foundation');
        push(fl - 0.24, top, 'cut.face');
      } else push(fl - 0.25, top, 'cut.face');
    }
    out.push(...segs);
  }
  // 上に階の載らない所（最上階・下屋・バルコニーの下）の天井の切り口: 天井の高さに、厚み 100 の白い帯。
  // 以前は天井の切り口が無く、間仕切りの上から屋根の裏まで素通しで、最上階だけ天井の高さが読めなかった。
  // 上に階が載る所は、上の階の床の帯（床懐）が天井まで閉じている。吹抜の下・階段の穴の下は開いたまま
  if (!(globalThis as { __NO_SECTION_CEILING?: boolean }).__NO_SECTION_CEILING)
    for (let i = 0; i < model.floors.length; i++) {
      const f = model.floors[i];
      const upper = model.floors[i + 1];
      const fl = f.elevation * MM;
      const ts: number[] = [];
      for (const lp of f.outline) cross(lp, ts);
      if (!ts.length) continue;
      for (const r of f.rooms) cross(r.polygon, ts);
      for (const lp of upper?.outline ?? []) cross(lp, ts);
      for (const r of upper?.rooms ?? []) cross(r.polygon, ts);
      ts.sort((a, b) => a - b);
      let last: PocheBand | null = null;
      for (let k = 0; k + 1 < ts.length; k++) {
        const t0 = ts[k];
        const t1 = ts[k + 1];
        if (t1 - t0 < 0.01) continue;
        const p = at((t0 + t1) / 2);
        if (!inLoops(f.outline, p)) continue;
        const room = roomAt(f, p.x, p.y);
        if (room && (outdoorRoom(room) || (room.type === 'void' && f.level < 2))) continue;
        if (upper && inLoops(upper.outline, p)) {
          const up = roomAt(upper, p.x, p.y);
          // 上が室内（床の帯が閉じる）・吹抜（開いている）なら張らない。上がバルコニーのときだけ張る
          if (!up || !outdoorRoom(up)) continue;
        }
        const y0 = fl + (room && room.type !== 'void' ? roomCeilingMm(f, room) : f.ceilingHeight) * MM;
        if (last && Math.abs(last.t1 - t0) < 1e-6 && Math.abs(last.y0 - y0) < 1e-6) last.t1 = t1;
        else out.push((last = { t0, t1, y0, y1: y0 + SECTION_CEILING_T, key: 'cut.face' }));
      }
    }
  return out;
}

/** 断面の天井の切り口の厚み（m） */
export const SECTION_CEILING_T = 0.1;

/** 断面で切った床の区間 1 つ（部屋ごと）: 切断線に沿った t0〜t1（m）、床の高さ y（m）、その部屋 */
export interface SectionFloorSpan {
  level: number;
  t0: number;
  t1: number;
  y: number;
  room: Room | null | undefined;
}

/** 人の影絵の身長（m） */
export const SECTION_FIGURE_HEIGHT = 1.65;

/** 人の影絵を立たせない範囲（家具の占有。ワールド座標 m）。level = その家具のある階 */
export interface FigureObstacle {
  level: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** 影絵で隠したくない見せ場（キッチン・テレビ）。奥 5m までを避ける */
  show?: boolean;
}

/** 影絵の置き場所を決めるとき、見せ場（キッチン・テレビ）を避ける奥行き（m） */
export const FIGURE_SHOW_FAR = 5.0;

/**
 * 断面に立たせる人の影絵の位置（階ごとに 1 人まで。t = 切断線に沿った位置, y = 足もとの床の高さ）。
 * 天井の高さ・階の高さを、人の大きさと比べて読めるようにする（家具だけでは高さの手がかりが弱い）。
 * 立たせるのは、切った床が続く部屋（主室を優先、次に居室、玄関・ホール）で、壁の切り口から 0.5m 以上離れ、
 * 階段の範囲にも、切断面の奥 2m まで（空いた所が無ければ 0.9m まで）の家具にも掛からない（どちらからも 0.3m 以上離れた）空いた所の真ん中。
 * 水まわり・収納・車庫・屋外には立たせない。空いた所が無い階には立たせない。
 * キッチン・テレビ（FigureObstacle.show）の前には立たせない: 画面で重なる奥 5m まで避け、空いた所が無い階には立たせない
 * （どの階にも立てなくなるときだけ、前の決まりで 1 人立たせる）。__NO_SECTION_FIGURE_SHOW で切る。
 * globalThis.__NO_SECTION_FIGURE で切る（人を立たせない）
 */
export function sectionFigures(model: BuildingModel, sec: { nx: number; nz: number; d: number }, obstacles: FigureObstacle[] = []): { level: number; t: number; y: number }[] {
  if ((globalThis as { __NO_SECTION_FIGURE?: boolean }).__NO_SECTION_FIGURE) return [];
  const spans: SectionFloorSpan[] = [];
  sectionPocheBands(model, sec, spans);
  const l = Math.hypot(sec.nx, sec.nz) || 1;
  const n = { x: sec.nx / l, y: sec.nz / l };
  const u = sectionDir({ nx: n.x, nz: n.y });
  const rank = (r: Room) => (['ldk', 'living', 'dining'].includes(r.type) ? 3 : isHabitable(r.type) && r.type !== 'kitchen' ? 2 : r.type === 'hall' || r.type === 'entrance' ? 1 : 0);
  /** 四角形（m）が切断面の near〜far（残る側が負）に掛かるとき、切断線の上の区間（余白つき）を返す */
  const shadow = (x0: number, z0: number, x1: number, z1: number, near: number, far: number, pad: number): [number, number] | null => {
    const cs = [
      [x0, z0],
      [x1, z0],
      [x0, z1],
      [x1, z1],
    ];
    const fs = cs.map(([x, z]) => x * n.x + z * n.y - sec.d);
    if (Math.min(...fs) > near || Math.max(...fs) < far) return null;
    const ts = cs.map(([x, z]) => x * u.x + z * u.y);
    return [Math.min(...ts) - pad, Math.max(...ts) + pad];
  };
  const out: { level: number; t: number; y: number }[] = [];
  const figDecks = skipDecks(model);
  const guardShow = !(globalThis as { __NO_SECTION_FIGURE_SHOW?: boolean }).__NO_SECTION_FIGURE_SHOW && obstacles.some((o) => o.show);
  const place = (guard: boolean) => { for (const f of model.floors) {
    // 階段の範囲（この階から上がる階段と、下の階から上がってくる階段の穴）
    const stairs: [number, number][] = [];
    for (const r of [...f.stairs, ...stairVoidsFor(model, f)]) {
      const b = shadow(r.minX * MM, r.minY * MM, r.maxX * MM, r.maxY * MM, 0.3, -0.3, 0.3);
      if (b) stairs.push(b);
    }
    // スキップフロアの段と、頭の当たる低い床の下
    for (const d of figDecks) {
      const low = d.m.in === 'up' && d.lo.level === f.level && d.h - MID_FLOOR_THICK < 1900 ? [midBox(d.room.polygon)] : [];
      for (const r of [...low, ...skipSteps(model, figDecks, d).map((q) => q.rect)]) {
        const b = shadow(r.minX * MM, r.minY * MM, r.maxX * MM, r.maxY * MM, 0.3, -0.3, 0.3);
        if (b) stairs.push(b);
      }
    }
    // 家具は、まず切断面から FIGURE_CLEAR_FAR までの物を避け（奥の家具も、画面では影絵に重なって見える）、
    // 空いた所が無ければ、すぐ奥（FIGURE_CLEAR_NEAR 以内）の物だけを避ける
    for (const depth of [FIGURE_CLEAR_FAR, FIGURE_CLEAR_NEAR]) {
      const blocked = [...stairs];
      for (const o of obstacles) {
        if (o.level !== f.level) continue;
        const b = shadow(o.minX, o.minZ, o.maxX, o.maxZ, 0.05, -(guard && o.show ? FIGURE_SHOW_FAR : depth), 0.3);
        if (b) blocked.push(b);
      }
      let best: { t: number; y: number; score: number } | null = null;
      for (const sp of spans) {
        if (sp.level !== f.level || !sp.room) continue;
        const k = rank(sp.room);
        if (!k) continue;
        let free: [number, number][] = [[sp.t0 + 0.5, sp.t1 - 0.5]];
        for (const [b0, b1] of blocked) free = free.flatMap(([a0, a1]) => (b1 <= a0 || b0 >= a1 ? [[a0, a1]] : ([[a0, Math.min(a1, b0)], [Math.max(a0, b1), a1]] as [number, number][])));
        for (const [a0, a1] of free) {
          if (a1 - a0 < 0.3) continue;
          const score = k * 100 + Math.min(a1 - a0, 3);
          if (!best || score > best.score + 1e-9) best = { t: +((a0 + a1) / 2).toFixed(3), y: sp.y, score };
        }
      }
      if (best) {
        out.push({ level: f.level, t: best.t, y: best.y });
        break;
      }
    }
  } };
  place(guardShow);
  if (guardShow && !out.length) place(false);
  return out;
}

/** 影絵を立てるとき、切断面からこの奥行き（m）までの家具を避ける。空いた所が無ければ NEAR まで */
export const FIGURE_CLEAR_FAR = 2.0;
export const FIGURE_CLEAR_NEAR = 0.9;

/** 人の影絵の輪郭（足もと中央が原点。s = 横, y = 高さ, m）。頭・胴・脚の 3 つの凸な形 */
function figureParts(h: number): [number, number][][] {
  const k = h / 1.65;
  const head: [number, number][] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    head.push([Math.cos(a) * 0.105 * k, (1.535 + Math.sin(a) * 0.115) * k]);
  }
  const torso: [number, number][] = [
    [-0.15, 0.8],
    [0.15, 0.8],
    [0.23, 1.3],
    [0.18, 1.4],
    [-0.18, 1.4],
    [-0.23, 1.3],
  ].map(([s, y]) => [s * k, y * k]);
  const legL: [number, number][] = [
    [-0.14, 0],
    [-0.03, 0],
    [-0.01, 0.82],
    [-0.15, 0.82],
  ].map(([s, y]) => [s * k, y * k]);
  const legR = legL.map(([s, y]) => [-s, y] as [number, number]).reverse();
  return [head, torso, legL, legR];
}

/** 断面の切り口の帯を、切断面のすぐ奥（壁・部材の切り口より 5mm 奥）にカメラ向きの面で張る */
function emitSectionPoche(mb: MeshBuilder, model: BuildingModel, clip: ClipPlane) {
  const bands = sectionPocheBands(model, { nx: clip.n.x, nz: clip.n.z, d: clip.d });
  if (!bands.length) return;
  const u = sectionDir({ nx: clip.n.x, nz: clip.n.z });
  const base = clip.n.clone().multiplyScalar(clip.d - 0.005);
  const P = (t: number, y: number) => new THREE.Vector3(base.x + u.x * t, y, base.z + u.y * t);
  for (const b of bands) mb.quad(b.key === 'cut.face' ? clip.capKey : b.key, P(b.t0, b.y0), P(b.t0, b.y1), P(b.t1, b.y1), P(b.t1, b.y0));
}

/** 断面の屋根の切り口の厚み（m）: 屋根材・野地板・垂木を合わせた、住宅の屋根のふつうの厚み */
export const SECTION_ROOF_T = 0.16;

/**
 * 屋根の切り口の帯: 切断面を通る屋根の上の面（上を向いた面）に沿って、厚み 160 の白い帯を張る。
 * 屋根の立体は薄い板なので、そのままでは切り口が細い黒い線になり、壁・床の白い切り口が屋根の所だけ途切れて見えた。
 * 出来上がった屋根の形を切断面で切って求めるので、切妻・片流れ・陸屋根・下屋のどれでも同じに働く。__NO_SECTION_ROOF_BAND で切る
 */
export function buildSectionRoofBand(roof: THREE.Object3D, clip: ClipPlane): MeshBuilder {
  const mb = new MeshBuilder();
  if (Math.abs(clip.n.y) >= 0.5 || (globalThis as { __NO_SECTION_ROOF_BAND?: boolean }).__NO_SECTION_ROOF_BAND) return mb;
  const u = sectionDir({ nx: clip.n.x, nz: clip.n.z });
  const at = clip.d - 0.03;
  const base = clip.n.clone().multiplyScalar(clip.d - 0.004);
  const P = (t: number, y: number) => new THREE.Vector3(base.x + u.x * t, y, base.z + u.y * t);
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const nrm = new THREE.Vector3();
  roof.updateWorldMatrix(true, true);
  roof.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !/^ext\.roof/.test((m.userData.matKey as string | undefined) ?? '')) return;
    const pos = m.geometry.getAttribute('position');
    const nor = m.geometry.getAttribute('normal');
    if (!pos || !nor) return;
    const idx = m.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const k = [0, 1, 2].map((j) => (idx ? idx.getX(i + j) : i + j));
      if (nrm.fromBufferAttribute(nor, k[0]).y < 0.3) continue;
      const f = k.map((q, j) => v[j].fromBufferAttribute(pos, q).applyMatrix4(m.matrixWorld).dot(clip.n) - at);
      const cut: [number, number][] = [];
      for (let j = 0; j < 3; j++) {
        const j2 = (j + 1) % 3;
        if (f[j] < 0 === f[j2] < 0) continue;
        const r = f[j] / (f[j] - f[j2]);
        const x = v[j].x + (v[j2].x - v[j].x) * r;
        const z = v[j].z + (v[j2].z - v[j].z) * r;
        cut.push([x * u.x + z * u.y, v[j].y + (v[j2].y - v[j].y) * r]);
      }
      if (cut.length !== 2 || Math.abs(cut[0][0] - cut[1][0]) < 0.004) continue;
      const [a, b] = cut[0][0] < cut[1][0] ? cut : [cut[1], cut[0]];
      mb.quad(clip.capKey, P(a[0], a[1] - SECTION_ROOF_T), P(a[0], a[1]), P(b[0], b[1]), P(b[0], b[1] - SECTION_ROOF_T));
    }
  });
  return mb;
}

/**
 * 断面に立たせる人の影絵の立体（平らな 1 枚。切断面の 20mm 奥に、カメラ向きに立てる）。
 * obstacles = 家具の占有（家具に重ならない所に立たせる）。水平に切る輪切りでは空
 */
export function buildSectionFigures(model: BuildingModel, clip: ClipPlane, obstacles: FigureObstacle[] = []): MeshBuilder {
  const mb = new MeshBuilder();
  if (Math.abs(clip.n.y) >= 0.5) return mb;
  const u = sectionDir({ nx: clip.n.x, nz: clip.n.z });
  const back = clip.n.clone().multiplyScalar(clip.d - 0.02);
  for (const fg of sectionFigures(model, { nx: clip.n.x, nz: clip.n.z, d: clip.d }, obstacles))
    for (const part of figureParts(SECTION_FIGURE_HEIGHT))
      mb.polygon(
        'cut.figure',
        part.map(([sx, y]) => new THREE.Vector3(back.x + u.x * (fg.t + sx), fg.y + y, back.z + u.y * (fg.t + sx))),
        clip.n,
      );
  return mb;
}
