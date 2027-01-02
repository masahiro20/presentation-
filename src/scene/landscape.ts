/**
 * 外構・敷地の自動生成
 * 玄関の向きを「道路側」とし、駐車スペース・アプローチ・植栽・フェンスを配置する。
 */
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { bush, grassTuft, leafSpray, SPRAY } from './plants3d';
import { MeshBuilder, V } from './meshBuilder';
import type { BuildingMeta } from './building';
import type { ExteriorStyle } from '../styles/presets';
import { mulberry32 } from '../styles/noise';
import type { BuildingModel, ExteriorItem, ExteriorKind, PlanSide, RoadInfo, SiteData, SiteLevels } from '../core/types';
import { buildExteriorObject, exteriorFootprint } from './exteriorItems';
import { PLAN_SIDES, levelAtSide, sideOfOutward, stepCount } from '../core/siteLevels';
import { subtractIntervals } from '../core/geometry';
import { readingOn } from '../parser/readingSwitches';
import { partsKey } from './keepParts';
import { buildTown, type Town } from './town';
import { buildTerrainLandscape, type Rect } from './terrainLandscape';
import { parkingAtRoadOf } from '../core/siteTerrain';
import { basementSite } from './basementGround';
import { nearestOnPolygon, plantSpaceOf } from './plantSpace';
import { APPROACH_W, DRIVE_GAP_MAX, PORCH_REACH, STALL_L, STALL_W, beforeCarGate, groundOpenings, inPoly, routeApproach, routeRects, zoneOverlap } from './exteriorWorks';
import { buildPlanCar } from './planCar3d';
import { stepExits, stepTopAt, type StepSolid } from './exteriorSteps3d';
import type { StepFoot } from '../core/stepGround';

/** 駐車場の土間コンクリートの目地（materials.ts） */
export const DRIVEWAY_JOINT_KEY = 'l.drivewayJoint';

export interface SiteInfo {
  /** 敷地の範囲（ワールド） */
  min: THREE.Vector2;
  max: THREE.Vector2;
  /** 道路側の向き（外向き単位ベクトル） */
  roadDir: THREE.Vector3;
  /** 道路の中心線上の点 */
  roadCenter: THREE.Vector3;
  parking: { center: THREE.Vector3; along: THREE.Vector3 } | null;
  /** 目の高さより上まで立つ塀（敷地の際の塀・庭を囲む塀）。外観のカットは、塀の向こうから撮らない */
  fences?: SiteFence[];
  /** 庭木（平面の位置と樹冠の半径）。外観のカットは、すぐ手前に木が来る位置を避ける */
  trees?: { x: number; z: number; r: number }[];
  /** 図面の位置に置いた車（中心と前後の向き。高さ約 1.5m）。外観のカットが、車のすぐ後ろから撮らないための手がかり */
  cars?: { x: number; z: number; dirX: number; dirZ: number }[];
  /** 傾斜地の地面の高さ（GL = 0）。平らな敷地では無い */
  groundAt?: (x: number, z: number) => number;
}

/** 塀の 1 区間（平面の両端と、天端の高さ） */
export interface SiteFence {
  a: THREE.Vector3;
  b: THREE.Vector3;
  top: number;
}

/** 庭を囲む白い塀の高さ (m) */
const GARDEN_WALL_H = 1.9;

const SIDE_WORLD: Record<PlanSide, THREE.Vector3> = { top: V(0, 0, -1), bottom: V(0, 0, 1), left: V(-1, 0, 0), right: V(1, 0, 0) };

/** 主な接道（複数あれば玄関に近い向き → 駐車場の奥行が取れる側 → 広い道路） */
export function primaryRoad(site: SiteData | undefined, entranceOutward?: THREE.Vector3, bbox?: THREE.Box3): RoadInfo | null {
  if (!site?.roads.length) return null;
  // 建物から敷地境界までの奥行（m）。駐車場（約5.5m）が取れない側は避ける
  const depth = (r: RoadInfo): number | null => {
    const bd = site.bounds?.[r.side];
    if (bd == null || !bbox) return null;
    const v = bd / 1000;
    return r.side === 'top' ? bbox.min.z - v : r.side === 'bottom' ? v - bbox.max.z : r.side === 'left' ? bbox.min.x - v : v - bbox.max.x;
  };
  const score = (r: RoadInfo) => {
    const d = depth(r);
    const room = d == null ? 0 : d >= 5.5 ? 8 : d >= 3 ? 2 : -8;
    return (entranceOutward ? SIDE_WORLD[r.side].dot(entranceOutward) * 6 : 0) + room + (r.widthMm ?? 4000) / 1000 + (r.source === 'manual' ? 100 : 0);
  };
  return site.roads.slice().sort((a, b) => score(b) - score(a))[0];
}

/** 平面図用の外構（ワールド座標 m） */
export interface LandscapePlan {
  /** 木: x・z = 根もと、r = 枝張りの半径。sym = 平面図に描く樹冠の円（壁ぎわの木だけ。壁にかぶらないよう、中心を寄せて小さくしたもの） */
  trees: { x: number; z: number; r: number; sym?: { x: number; z: number; r: number } }[];
  shrubs: { x: number; z: number; r: number }[];
  paving: { key: string; pts: THREE.Vector3[] }[];
  /** 駐車場の車（中心・車の前後方向） */
  cars: { x: number; z: number; dirX: number; dirZ: number }[];
  /** 手で置いた物（車・木・低木以外）: 中心・向き・外形 */
  items: { kind: ExteriorKind; x: number; z: number; rot: number; w: number; d: number }[];
}

/**
 * 植栽 1 つ分の形（木なら幹・枝・葉と、足もとの景石・下草）。断面・輪切りで、切った手前の植栽だけを隠すのに使う。
 * x・z = 根もと、r = 枝張りの半径、top = いちばん高い所
 */
export interface PlantPart {
  kind: 'tree' | 'shrub';
  x: number;
  z: number;
  r: number;
  top: number;
  mb: MeshBuilder;
}

/** 高さのある外構の添景（塀・生垣・手で置いた物）1 つ分。box = 平面の範囲と高さ */
export interface SiteProp {
  box: THREE.Box3;
  mb: MeshBuilder;
}

/** 外構の形を、切断表示で出し入れできる単位に分けたもの。base ＋ props = mb、plants の合計 = trees */
export interface LandscapeParts {
  /** 地面・道路・舗装・デッキ・芝・低いブロック */
  base: MeshBuilder;
  props: SiteProp[];
  plants: PlantPart[];
}

/** 図面に描かれた木の丸のうち、低木として植える半径の上限 (m)。図面の低木は半径 0.2〜0.4、中木・高木は 0.5 以上で描く */
export const SHRUB_SYMBOL_R = 0.45;
/** 株立ちの幹を、壁の面から離す最小の距離 (m) */
export const TRUNK_CLEAR = 0.6;
/** 上の階・バルコニーの張り出しの下で、先端からこれより奥には何も植えない (m) */
export const UNDER_DEEP = 1.0;
/** 壁の前に植える株立ちの、壁芯からの距離 (m)。御社の決まり: 壁から 1m 以内 */
export const WALL_TREE_OFFSET = 0.85;

/** 図面に描かれた独立した塀の高さ (m)。御社の目隠し壁は 1.5〜1.8m・笠木なし */
const DRAWN_FENCE_H = 1.6;
/** 図面に桟が描かれた縦格子の、高さが立面図から読めないときの高さ (m)。御社の「木の縦格子」の塀と同じくらい */
export const DRAWN_LATTICE_H = 1.8;

/** 図面の記号から読んだ外構（ワールド座標 m）と、手で置いた物 */
export interface PlanExterior {
  cars: { x: number; z: number; dirX: number; dirZ: number }[];
  trees: { x: number; z: number; r: number }[];
  items?: ExteriorItem[];
  /** 図面から読んだ、離れて立つ塀・門柱（m） */
  fences?: { a: { x: number; z: number }; b: { x: number; z: number }; t: number; kind: 'fence' | 'post' }[];
  /** 平面図に桟が描かれた縦格子（m） */
  lattices?: { a: { x: number; z: number }; b: { x: number; z: number }; n: number; slat: number; depth: number; top?: number }[];
}

/** 建物モデルから、外構に渡す「図面の記号の車・植栽」と「手で置いた物」をまとめる（3D と平面図で同じ） */
export function planExteriorOf(model: BuildingModel): PlanExterior | undefined {
  const ex0 = model.floors.find((f) => f.exterior)?.exterior;
  const items = model.exteriorItems ?? [];
  if (!ex0 && !items.length) return undefined;
  return {
    cars: (ex0?.cars ?? []).map((c) => ({ x: c.x / 1000, z: c.y / 1000, dirX: Math.cos((c.rot * Math.PI) / 180), dirZ: Math.sin((c.rot * Math.PI) / 180) })),
    trees: (ex0?.trees ?? []).map((t) => ({ x: t.x / 1000, z: t.y / 1000, r: t.r / 1000 })),
    items,
    ...(ex0?.fences?.length ? { fences: ex0.fences.map((w) => ({ a: { x: w.a.x / 1000, z: w.a.y / 1000 }, b: { x: w.b.x / 1000, z: w.b.y / 1000 }, t: w.thickness / 1000, kind: w.kind })) } : {}),
    ...(ex0?.lattices?.length ? { lattices: ex0.lattices.map((w) => ({ a: { x: w.a.x / 1000, z: w.a.y / 1000 }, b: { x: w.b.x / 1000, z: w.b.y / 1000 }, n: w.count, slat: w.slat / 1000, depth: w.depth / 1000, ...(w.top ?? w.wall ? { top: (w.top ?? w.wall!) / 1000 } : {}) })) } : {}),
  };
}

/**
 * 外構を作る。levels（敷地の高低差）があれば、道路・縁石・隣家をその高さに、境界に擁壁（または法面）、
 * 玄関アプローチに階段（またはスロープ）、駐車場を道路の高さに下げる。擁壁・階段は walls（影を落とす）に入れる。
 * opts.town = false で想定の街並みを作らない（平面図に外構だけ要るとき）。opts.light は軽い表示（街並みを減らす）
 */
export function buildLandscape(meta: BuildingMeta, style: ExteriorStyle, siteData?: SiteData, planExt?: PlanExterior, levels?: SiteLevels, opts: { light?: boolean; town?: boolean; eavesMm?: number; /** 前に作った街並みの townKey。同じなら街並みを作らない（townSame。reuseParts） */ keptTown?: string } = {}): { mb: MeshBuilder; walls: MeshBuilder; site: SiteInfo; trees: MeshBuilder; plan: LandscapePlan; town: Town; townKey?: string; townSame?: boolean; terrain: boolean; parts: LandscapeParts } {
  // mb = 地面・道路・舗装など（切断表示でもそのまま出す物）。高さのある添景は props、植栽は plants に分けて作り、最後に束ねて返す
  const mb = new MeshBuilder();
  const walls = new MeshBuilder();
  const props: SiteProp[] = [];
  const plants: PlantPart[] = [];
  /** 高さのある添景 1 つ分の入れ物（a〜b の線に沿う物。厚みは pad） */
  const propAt = (a: THREE.Vector3, c: THREE.Vector3, y0: number, y1: number, pad = 0.15): MeshBuilder => {
    const pm = new MeshBuilder();
    props.push({ box: new THREE.Box3(V(Math.min(a.x, c.x) - pad, y0, Math.min(a.z, c.z) - pad), V(Math.max(a.x, c.x) + pad, y1, Math.max(a.z, c.z) + pad)), mb: pm });
    return pm;
  };
  const plan: LandscapePlan = { trees: [], shrubs: [], paving: [], cars: [], items: [] };
  const fences: SiteFence[] = [];
  const b = meta.bbox;
  const ent = meta.entrance;
  // 道路方向: 図面から読み取った接道 → 無ければ玄関の外向き（軸に丸める）
  const pr = primaryRoad(siteData, ent?.outward, b);
  let road = pr ? SIDE_WORLD[pr.side].clone() : ent ? ent.outward.clone() : V(0, 0, 1);
  if (Math.abs(road.x) > Math.abs(road.z)) road = V(Math.sign(road.x), 0, 0);
  else road = V(0, 0, Math.sign(road.z) || 1);
  // 地下階のある建物: 道路の向き（図面に接道が無ければ車の出入口の向き）と、傾斜地の雛形の地形（basementGround.ts）
  const bsm = basementSite(meta, levels, !!pr);
  if (bsm?.road) road = bsm.road;
  if (bsm) levels = bsm.levels;
  // 敷地の中の地形（傾斜・段）があれば、まず平らな外構として配置を決め、最後に地面・道路・擁壁を地形で作り直して載せる
  const terrain = levels?.terrain?.points.length ? levels.terrain : null;
  const levelsIn = levels;
  if (terrain) levels = { retaining: levels!.retaining, approach: levels!.approach };
  /** GL にならす庭（デッキ・芝。地形のあるとき宅盤に含める） */
  const glRects: Rect[] = [];
  const rectOfPts = (pts: THREE.Vector3[]): Rect => ({ x0: Math.min(...pts.map((q) => q.x)), z0: Math.min(...pts.map((q) => q.z)), x1: Math.max(...pts.map((q) => q.x)), z1: Math.max(...pts.map((q) => q.z)) });
  // 敷地の高低差（設計 GL = 0）。道路側の辺は路面、ほかの辺は隣地の地盤の高さ (m)
  const roadSide = sideOfOutward(road.x, road.z);
  const roadY = levelAtSide(levels, roadSide, true);
  const nbY = (s: PlanSide) => levelAtSide(levels, s, s === roadSide);
  const retain = levels?.retaining ?? 'rc';
  const wallKey = retain === 'stone' ? 'l.stone' : 'l.retain';
  const lowest = Math.min(0, roadY, ...PLAN_SIDES.map(nbY));
  const side = 1.6;
  const back = 2.2;
  const min = new THREE.Vector2(b.min.x - side, b.min.z - side);
  const max = new THREE.Vector2(b.max.x + side, b.max.z + side);
  // 図面の敷地境界線（分かった辺のみ。建物からの距離は 0.3〜20m に制限）
  const bd = siteData?.bounds ?? {};
  const clampOut = (edge: number, pos: number | undefined, sign: number, def: number) => {
    if (pos == null) return edge + sign * def;
    const d = (pos / 1000 - edge) * sign;
    return edge + sign * Math.max(0.3, Math.min(20, d));
  };
  const front = 6.0; // 道路側の余白（駐車場）の既定
  min.x = clampOut(b.min.x, bd.left, -1, road.x < 0 ? front : road.x > 0 ? back : side);
  max.x = clampOut(b.max.x, bd.right, 1, road.x > 0 ? front : road.x < 0 ? back : side);
  min.y = clampOut(b.min.z, bd.top, -1, road.z < 0 ? front : road.z > 0 ? back : side);
  max.y = clampOut(b.max.z, bd.bottom, 1, road.z > 0 ? front : road.z < 0 ? back : side);

  // 敷地（芝・砂利など）: 少し高くして周囲の地面と区別。道路の高さに下げた駐車場は穴にする（駐車場を決めた後に作る）
  const gy = 0.0;
  // 図面から敷地の形が読めた場合はその形（斜めの境界もそのまま）
  const poly = siteData?.polygon?.map((q) => V(q.x / 1000, gy, q.y / 1000));
  const groundHoles: THREE.Vector3[][] = [];
  // 周辺の地面（広く）: いちばん低い地盤に合わせ、道路・隣地が高い辺にはその高さの地面を重ねる
  // 遠くはかすみに溶けるまで地面を続ける（地面の端が地平線に見えないように）
  const R = 420;
  const cx = (min.x + max.x) / 2;
  const cz = (min.y + max.y) / 2;
  const flat = (key: string, x0: number, x1: number, z0: number, z1: number, y: number) => mb.quad(key, V(x0, y, z0), V(x0, y, z1), V(x1, y, z1), V(x1, y, z0), V(1, 0, 0), V(0, 0, 1));
  flat('l.far', cx - R, cx + R, cz - R, cz + R, lowest - 0.02);
  PLAN_SIDES.forEach((s, i) => {
    const y = nbY(s);
    if (y <= lowest + 0.001) return;
    const yy = y - 0.015 + i * 0.002;
    if (s === 'right') flat('l.far', max.x, cx + R, cz - R, cz + R, yy);
    else if (s === 'left') flat('l.far', cx - R, min.x, cz - R, cz + R, yy);
    else if (s === 'bottom') flat('l.far', cx - R, cx + R, max.y, cz + R, yy);
    else flat('l.far', cx - R, cx + R, cz - R, min.y, yy);
  });

  // 道路（図面の幅員。不明なら 6m）。路面は roadY（敷地の高低差）
  const clampW = (mm: number | undefined, def: number) => (mm ? Math.max(3, Math.min(20, mm / 1000)) : def);
  const roadW = clampW(pr?.widthMm, 6);
  /** 道路を敷く長さ（敷地の中心から片側）。かすみに溶ける所まで */
  const RL = 150;
  /** 縁石の幅。道路の帯は敷地の際（min・max）から敷き、縁石はその上の端に載る */
  const CURB = 0.2;
  // 主の道路: 敷地の道路側の辺の外に、まっすぐ長く敷く（想定の街並みも、この線に合わせて並べる）
  let roadCenter: THREE.Vector3;
  if (road.x !== 0) {
    const x0 = road.x > 0 ? max.x : min.x - CURB - roadW;
    flat('l.road', x0, x0 + CURB + roadW, cz - RL, cz + RL, roadY + 0.005);
    roadCenter = V(x0 + (road.x > 0 ? CURB : 0) + roadW / 2, roadY, cz);
  } else {
    const z0 = road.z > 0 ? max.y : min.y - CURB - roadW;
    flat('l.road', cx - RL, cx + RL, z0, z0 + CURB + roadW, roadY + 0.005);
    roadCenter = V(cx, roadY, z0 + (road.z > 0 ? CURB : 0) + roadW / 2);
  }
  // 道路に面する辺（角地は 2 面以上）: 図面の「道路境界線」の辺ごとに、縁石と、辺から敷地の際までの舗装を作る。
  // 辺の外へ道路を伸ばすことはしない（伸ばすと、斜めの辺・隅切りの先が隣の区画に食い込む）
  const roadEdges = (siteData?.edges ?? []).filter((e) => e.kind === 'road');
  /** 道路に面する辺（主の道路のほかは、道路境界線の辺がある面と、手で指定した面） */
  const roadSides = new Set<PlanSide>([roadSide]);
  for (const r of siteData?.roads ?? []) if (r.source === 'manual') roadSides.add(r.side);
  const curbedSides = new Set<PlanSide>();
  {
    const sc = V((b.min.x + b.max.x) / 2, 0, (b.min.z + b.max.z) / 2);
    for (const e of roadEdges) {
      const A = V(e.a.x / 1000, 0, e.a.y / 1000);
      const B = V(e.b.x / 1000, 0, e.b.y / 1000);
      const len = A.distanceTo(B);
      if (len < 0.05) continue;
      const dir = B.clone().sub(A).normalize();
      let out = V(-dir.z, 0, dir.x);
      const mid = A.clone().add(B).multiplyScalar(0.5);
      if (out.dot(mid.clone().sub(sc)) < 0) out = out.negate();
      // 隅切り（短い斜めの辺）は、どの面の道路でもない。路面は、接する道路の高さ
      const cut = Math.min(Math.abs(out.x), Math.abs(out.z)) > 0.35 && len < 4.5;
      const sideE = sideOfOutward(out.x, out.z);
      if (!cut) {
        roadSides.add(sideE);
        curbedSides.add(sideE);
      }
      const y = cut || sideE === roadSide ? roadY : nbY(sideE);
      // 辺から外へ、敷地の際（min・max の四角）までを舗装で埋める: 斜めの境界・隅切り・境界が四角より内側にある所
      const sweep = clipPolygonRect([A, B, B.clone().addScaledVector(out, 60), A.clone().addScaledVector(out, 60)], min.x, max.x, min.y, max.y);
      // （幅が数 cm の細い帯は作らない: 縁石の下に隠れる幅で、遠目には破線にちらつく）
      if (sweep.length >= 3 && polygonArea(sweep) > Math.max(0.05, len * 0.06)) mb.polygon('l.road', sweep.map((q) => q.setY(y + 0.005)), V(0, 1, 0), V(1, 0, 0), V(0, 0, 1));
      // 縁石は、敷地の際より内側にある部分だけ（外に出た部分は道路の帯の中）
      const seg = clipSegmentRect(A, B, min.x - 0.01, max.x + 0.01, min.y - 0.01, max.y + 0.01);
      if (seg && seg[0].distanceTo(seg[1]) > 0.3) mb.box('l.curb', seg[0].clone().add(seg[1]).multiplyScalar(0.5).addScaledVector(out, 0.1).setY(y), dir, seg[0].distanceTo(seg[1]) + 0.2, 0.12, 0.2);
    }
  }
  // 道路境界線の辺が無い面の縁石: 敷地の際に沿って、まっすぐ
  for (const s of roadSides) {
    if (curbedSides.has(s)) continue;
    const y = s === roadSide ? roadY : nbY(s);
    if (s === 'right' || s === 'left') mb.aabb('l.curb', V(s === 'right' ? max.x : min.x - CURB, y, min.y - CURB), V(s === 'right' ? max.x + CURB : min.x, y + 0.12, max.y + CURB));
    else mb.aabb('l.curb', V(min.x - CURB, y, s === 'bottom' ? max.y : min.y - CURB), V(max.x + CURB, y + 0.12, s === 'bottom' ? max.y + CURB : min.y));
  }

  // 駐車スペース（道路側の余白。玄関アプローチの横）
  const along = road.x !== 0 ? V(0, 0, 1) : V(1, 0, 0);
  const frontEdge = road.x > 0 ? b.max.x : road.x < 0 ? b.min.x : road.z > 0 ? b.max.z : b.min.z;
  const siteEdge = road.x > 0 ? max.x : road.x < 0 ? min.x : road.z > 0 ? max.y : min.y;
  const entAlong = ent ? ent.pos.dot(along) : (road.x !== 0 ? cz : cx);
  const alongMin = road.x !== 0 ? min.y : min.x;
  const alongMax = road.x !== 0 ? max.y : max.x;
  // 玄関から遠い側に駐車場
  let parkW = 5.4;
  const room1 = entAlong - alongMin;
  const room2 = alongMax - entAlong;
  let parkSign = room1 > room2 ? -1 : 1;
  let parkCenterAlong = parkSign < 0 ? Math.max(alongMin + parkW / 2 + 0.3, entAlong - 1.4 - parkW / 2) : Math.min(alongMax - parkW / 2 - 0.3, entAlong + 1.4 + parkW / 2);
  const depthA = Math.min(frontEdge, siteEdge) + 0.3;
  const depthB = Math.max(frontEdge, siteEdge);
  /** 標準の駐車場の奥行の範囲（建物側の端は、窓の前・図面の区画に合わせて動く） */
  let pd0 = depthA - 0.3;
  let pd1 = depthB;
  const toWorld = (a: number, d: number, y: number) => (road.x !== 0 ? V(d, y, a) : V(a, y, d));
  const sw = globalThis as { __NO_OPENING_CLEAR?: boolean; __NO_PLAN_STALLS?: boolean; __PLAN_CARS?: boolean; __NO_APPROACH_ROUTE?: boolean; __NO_SITE_CLIP?: boolean; __NO_STALL_FIT?: boolean; __NO_STALL_DRIVE?: boolean; __NO_PARK_CLEAR_STEPS?: boolean };
  /** 地面から出入りする開口（玄関・勝手口・掃き出し窓）の前の帯。標準の駐車場・デッキは、ここをふさがない */
  const zones = sw.__NO_OPENING_CLEAR ? [] : groundOpenings(meta);
  /** 四角が、掃き出し窓・勝手口の前（奥行 depth）に掛かる長さの合計 */
  const zoneHit = (x0: number, x1: number, z0: number, z1: number, depth: number, kinds: string[] = ['window', 'door']) => zones.reduce((s0, zn) => s0 + (kinds.includes(zn.kind) ? zoneOverlap(zn, x0, x1, z0, z1, depth) : 0), 0);
  if (zones.length) {
    // 標準の駐車場（図面に車が無いとき）は、掃き出し窓・勝手口の前を避けて、道路側の空いている所へ寄せる。
    // 候補: 玄関アプローチに掛からない位置を 0.3m ごと。窓の前に掛かる長さが最小で、今の位置にいちばん近い所
    const hitAt = (c: number) => {
      const p0 = toWorld(c - parkW / 2, pd0, 0);
      const p1 = toWorld(c + parkW / 2, pd1, 0);
      const [x0, x1, z0, z1] = [Math.min(p0.x, p1.x), Math.max(p0.x, p1.x), Math.min(p0.z, p1.z), Math.max(p0.z, p1.z)];
      // 図面の土間・段の上にも停めない。高低差のある家では、段を下りた所の踊り場もよける（踊り場の横がすぐ駐車場の掘り込みになる）
      const landings = terrain && !sw.__NO_PARK_CLEAR_STEPS ? (meta.stepPlan?.feet ?? []).map((q) => mmRect(q.landing)).map((r) => ({ x0: r.x0 - 0.1, x1: r.x1 + 0.1, z0: r.z0 - 0.1, z1: r.z1 + 0.1 })) : [];
      const onSteps = [...(meta.steps ?? []).map((s) => rectOfPts(s.poly.map((q) => V(q.x, 0, q.z)))), ...landings].reduce((t, r) => {
        const ox = Math.min(x1, r.x1) - Math.max(x0, r.x0);
        const oz = Math.min(z1, r.z1) - Math.max(z0, r.z0);
        return t + (ox > 0.05 && oz > 0.05 ? Math.min(ox, oz) + 0.5 : 0);
      }, 0);
      return zoneHit(x0, x1, z0, z1, 2.0) + onSteps;
    };
    const start = parkCenterAlong;
    /** 今の幅・奥行で、いちばん掛からない位置 */
    const search = () => {
      let best = { c: start, hit: hitAt(start) };
      if (best.hit > 0.3)
        for (let c = alongMin + parkW / 2 + 0.3; c <= alongMax - parkW / 2 - 0.3 + 1e-6; c += 0.3) {
          if (ent && Math.abs(c - entAlong) < parkW / 2 + 1.4) continue;
          const h = hitAt(c);
          if (h < best.hit - 0.2 || (h <= best.hit && best.c !== start && Math.abs(c - start) < Math.abs(best.c - start))) best = { c, hit: h };
        }
      return best;
    };
    let best = search();
    if (best.hit > 0.3 && !sw.__NO_STALL_FIT) {
      // 横に寄せても窓の前に残る（窓が道路側いっぱいの家）: まず建物から 2m 離して道路側へ寄せる（奥行 5m が取れるとき）、
      // だめなら 1 台分の幅にして、いちばん掛からない所へ
      const keep = { best, pd0, pd1, parkW };
      if (depthB - depthA + 0.3 >= 2.05 + 5.0) {
        if (road.x + road.z > 0) pd0 += 2.05;
        else pd1 -= 2.05;
        const b2 = search();
        if (b2.hit < best.hit - 0.5) best = b2;
        else ({ pd0, pd1 } = keep);
      }
      if (best.hit > 0.3) {
        parkW = STALL_W;
        const b1 = search();
        if (b1.hit < best.hit - 0.5) best = b1;
        else parkW = keep.parkW;
      }
    }
    if (best.c !== start || parkW !== 5.4) {
      parkCenterAlong = best.c;
      if (ent) parkSign = parkCenterAlong < entAlong ? -1 : 1;
    }
  }
  const rect = (key: string, a0: number, a1: number, d0: number, d1: number, y: number) => {
    const p = [toWorld(a0, d0, y), toWorld(a1, d0, y), toWorld(a1, d1, y), toWorld(a0, d1, y)];
    plan.paving.push({ key, pts: p });
    const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
    if (n.y < 0) mb.quad(key, p[0], p[3], p[2], p[1], V(1, 0, 0), V(0, 0, 1));
    else mb.quad(key, p[0], p[1], p[2], p[3], V(1, 0, 0), V(0, 0, 1));
  };
  /**
   * 駐車場の土間コンクリートの目地（幅 40 の細い筋）: 幅の真ん中に 1 本と、奥行 2.5m ほどごとに横の筋。
   * 御社の建った家の駐車場は、白っぽい土間コンを目地・砂利の筋で割る 12/18（事例ライブラリ）。形は薄い面を数枚だけ（平面図の舗装には数えない）
   */
  const joints = (a0: number, a1: number, d0: number, d1: number, y: number) => {
    if ((globalThis as { __NO_GROUND_PAINT?: boolean }).__NO_GROUND_PAINT) return;
    const strip = (p: THREE.Vector3[]) => {
      const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
      if (n.y < 0) mb.quad(DRIVEWAY_JOINT_KEY, p[0], p[3], p[2], p[1], V(1, 0, 0), V(0, 0, 1));
      else mb.quad(DRIVEWAY_JOINT_KEY, p[0], p[1], p[2], p[3], V(1, 0, 0), V(0, 0, 1));
    };
    const w = 0.02;
    const am = (a0 + a1) / 2;
    if (a1 - a0 > 3.6) strip([toWorld(am - w, d0, y), toWorld(am + w, d0, y), toWorld(am + w, d1, y), toWorld(am - w, d1, y)]);
    const nd = Math.min(4, Math.round((d1 - d0) / 2.5));
    for (let i = 1; i < nd; i++) {
      const dm = d0 + ((d1 - d0) * i) / nd;
      strip([toWorld(a0, dm - w, y), toWorld(a1, dm - w, y), toWorld(a1, dm + w, y), toWorld(a0, dm + w, y)]);
    }
  };
  // 道路との段差: 境界線（siteEdge）と建物の面（frontEdge）。境界 → 建物 の向きは −sgn
  const sgn = road.x + road.z;
  const dBoundary = siteEdge;
  const dBuilding = frontEdge;
  const span = (d0: number, d1: number): [number, number] => [Math.min(d0, d1), Math.max(d0, d1)];
  const hasDiff = Math.abs(roadY) > 0.03;
  const parkLow = hasDiff && roadY < 0 && !!levels?.parkingAtRoad;
  /** 図面の車の位置を駐車場にする（標準の駐車場を作らない）。高低差・傾斜のある敷地は、今までどおり標準の駐車場も作る（擁壁・地形の決まりがそれに合わせてある） */
  const planStalls = !sw.__NO_PLAN_STALLS && !!planExt?.cars.length && !hasDiff && !terrain;
  const sgn0 = road.x + road.z;
  /**
   * 高低差・地形のある敷地（地下のある家を含む）: 擁壁の口・車の入る平らな所は「標準の駐車場」の四角で作る。
   * 図面に車が描かれていれば、その四角を図面の区画に合わせる（道路の向きに並んだ、道路まで届く区画のまとまり）
   */
  const stallGroup: NonNullable<PlanExterior['cars']> = [];
  if (!planStalls && !sw.__NO_STALL_DRIVE && !sw.__NO_PLAN_STALLS && (hasDiff || terrain) && planExt?.cars.length) {
    const fit = planExt.cars
      .filter((c) => Math.abs(c.dirX * road.x + c.dirZ * road.z) > 0.7)
      .map((c) => ({ c, t: c.x * along.x + c.z * along.z, reach: c.x * road.x + c.z * road.z + STALL_L / 2 }))
      .filter((o) => Math.abs(siteEdge * sgn - o.reach) <= DRIVE_GAP_MAX && !(meta.outlines.find((l) => l.level === 1)?.polys ?? []).some((pl) => inPoly(o.c.x, o.c.z, pl.map((q) => ({ x: q.x, z: q.y })))))
      .sort((p, q) => p.t - q.t);
    let run: typeof fit = [];
    let bestRun: typeof fit = [];
    for (const o of fit) {
      if (run.length && o.t - run[run.length - 1].t > STALL_W + 0.9) run = [];
      run = [...run, o];
      if (run.length > bestRun.length) bestRun = run;
    }
    if (bestRun.length) {
      parkW = bestRun[bestRun.length - 1].t - bestRun[0].t + STALL_W;
      parkCenterAlong = (bestRun[bestRun.length - 1].t + bestRun[0].t) / 2;
      if (ent) parkSign = parkCenterAlong < entAlong ? -1 : 1;
      const back = (Math.min(...bestRun.map((o) => o.reach)) - STALL_L) * sgn;
      if (sgn > 0) pd0 = Math.max(pd0, back);
      else pd1 = Math.min(pd1, back);
      stallGroup.push(...bestRun.map((o) => o.c));
    }
  }
  /** 建物の最下階の外形（x・z） */
  const groundPolys = (meta.outlines.find((o) => o.level === Math.min(1, ...meta.outlines.map((t) => t.level)))?.polys ?? []).filter((pl) => pl.length >= 3).map((pl) => pl.map((t) => ({ x: t.x, z: t.y })));
  /** 図面から読んで立てた土間・段・スロープ（building.ts）。舗装として数え、植栽・デッキ・アプローチはこれをよける */
  const steps = meta.steps ?? [];
  for (const s of steps) plan.paving.push({ key: 'l.porch', pts: s.poly.map((q) => V(q.x, 0.012, q.z)) });
  const parkA: [number, number] = [parkCenterAlong - parkW / 2, parkCenterAlong + parkW / 2];
  /** 四隅（along・depth）の軸平行の直方体を walls に */
  const wallBox = (key: string, a0: number, a1: number, dd0: number, dd1: number, y0: number, y1: number) => {
    const p0 = toWorld(a0, dd0, 0);
    const p1 = toWorld(a1, dd1, 0);
    walls.aabb(key, V(Math.min(p0.x, p1.x), y0, Math.min(p0.z, p1.z)), V(Math.max(p0.x, p1.x), y1, Math.max(p0.z, p1.z)));
  };
  /** 図面の区画の先から道路までを斜めの土間にする長さ（0 = しない）。勾配 1/6 まで */
  const rampLen = (() => {
    if (!stallGroup.length || !hasDiff || terrain || parkLow) return 0;
    const gap = Math.min(...stallGroup.map((c) => siteEdge * sgn - (c.x * road.x + c.z * road.z) - STALL_L / 2));
    return gap > 0.3 && Math.abs(roadY) / gap <= 1 / 6 ? gap : 0;
  })();
  if (parkLow) {
    // 駐車場を道路の高さに: 建物の 1 m 手前までを路面の高さにし、3 方を擁壁で留める（車は道路からそのまま入る）
    const dIn = stallGroup.length ? (sgn > 0 ? Math.max(pd0, dBuilding + 1.0) : Math.min(pd1, dBuilding - 1.0)) : dBuilding + sgn * 1.0;
    const [d0, d1] = span(dIn, dBoundary);
    rect('l.driveway', parkA[0], parkA[1], d0, d1, roadY + 0.012);
    joints(parkA[0], parkA[1], d0, d1, roadY + 0.016);
    const [h0, h1] = span(dIn, dBoundary - sgn * 0.02);
    groundHoles.push([toWorld(parkA[0], h0, gy), toWorld(parkA[1], h0, gy), toWorld(parkA[1], h1, gy), toWorld(parkA[0], h1, gy)]);
    wallBox(wallKey, parkA[0] - 0.15, parkA[0], dIn, dBoundary, roadY - 0.02, 0.05);
    wallBox(wallKey, parkA[1], parkA[1] + 0.15, dIn, dBoundary, roadY - 0.02, 0.05);
    wallBox(wallKey, parkA[0] - 0.15, parkA[1] + 0.15, dIn, dIn - sgn * 0.15, roadY - 0.02, 0.05);
  } else if (!planStalls) {
    if (rampLen > 0) {
      // 図面の区画と道路の段差が小さい: 区画は GL のまま、道路の際までの間を斜めの土間でつなぐ（擁壁はここを空ける）
      const front = dBoundary - sgn * rampLen;
      const [d0, d1] = span(sgn > 0 ? pd0 : pd1, front);
      rect('l.driveway', parkA[0], parkA[1], d0, d1, 0.012);
      joints(parkA[0], parkA[1], d0, d1, 0.016);
      const p = [toWorld(parkA[0], front, 0.012), toWorld(parkA[1], front, 0.012), toWorld(parkA[1], dBoundary, roadY + 0.012), toWorld(parkA[0], dBoundary, roadY + 0.012)];
      plan.paving.push({ key: 'l.driveway', pts: p });
      const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
      if (n.y < 0) mb.quad('l.driveway', p[0], p[3], p[2], p[1], V(1, 0, 0), V(0, 0, 1));
      else mb.quad('l.driveway', p[0], p[1], p[2], p[3], V(1, 0, 0), V(0, 0, 1));
      const yLo = Math.min(roadY, 0) - 0.02;
      const yHi = Math.max(roadY, 0) + 0.05;
      for (const [w0, w1] of [[parkA[0] - 0.15, parkA[0]], [parkA[1], parkA[1] + 0.15]]) wallBox(wallKey, w0, w1, front, dBoundary, yLo, yHi);
      if (roadY < 0) groundHoles.push([toWorld(parkA[0], front, gy), toWorld(parkA[1], front, gy), toWorld(parkA[1], dBoundary - sgn * 0.02, gy), toWorld(parkA[0], dBoundary - sgn * 0.02, gy)]);
    } else {
      rect('l.driveway', parkA[0], parkA[1], pd0, pd1, 0.012);
      joints(parkA[0], parkA[1], pd0, pd1, 0.016);
    }
  }
  const parking = { center: toWorld(parkCenterAlong, (pd0 + pd1) / 2, parkLow ? roadY : 0), along };
  /** 図面の位置に置いた車（外観のカットの手がかり） */
  const siteCars: NonNullable<SiteInfo['cars']> = [];
  // 図面に車が描かれていれば、その位置・向きに駐車場（舗装）を取り、車の量塊を置く。
  // 図面の車は、設計士が決めた駐車の位置: 標準の駐車場（道路側の余白に 2 台分）は作らない（planStalls）。
  // 区画は 1 台ずつ目地で割り、道路の際まで DRIVE_GAP_MAX 以内なら乗り入れの土間を足す
  if (planExt?.cars.length) {
    /** 面を上向きに張る */
    const up4 = (key: string, p: THREE.Vector3[]) => {
      const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
      if (n.y < 0) mb.quad(key, p[0], p[3], p[2], p[1], V(1, 0, 0), V(0, 0, 1));
      else mb.quad(key, p[0], p[1], p[2], p[3], V(1, 0, 0), V(0, 0, 1));
    };
    for (const c of planExt.cars) {
      plan.cars.push(c);
      const a = V(c.dirX, 0, c.dirZ).normalize();
      const s = V(-a.z, 0, a.x);
      const at = (u: number, v: number, y: number) => V(c.x, y, c.z).addScaledVector(a, u).addScaledVector(s, v);
      const hl = STALL_L / 2;
      const hw = STALL_W / 2;
      const p = [at(-hl, -hw, 0.012), at(hl, -hw, 0.012), at(hl, hw, 0.012), at(-hl, hw, 0.012)];
      if (!stallGroup.includes(c)) {
        plan.paving.push({ key: 'l.driveway', pts: p });
        up4('l.driveway', p);
      }
      if (planStalls || (terrain && !sw.__NO_STALL_DRIVE && !stallGroup.includes(c))) {
        // 区画の線（長い辺の両側に目地）: 並んだ区画が 1 枚の土間に見えず、何台分かが鳥瞰で読める
        if (!(globalThis as { __NO_GROUND_PAINT?: boolean }).__NO_GROUND_PAINT) for (const v of [-hw, hw]) up4(DRIVEWAY_JOINT_KEY, [at(-hl, v - 0.02, 0.016), at(hl, v - 0.02, 0.016), at(hl, v + 0.02, 0.016), at(-hl, v + 0.02, 0.016)]);
        // 道路の際までの乗り入れ: 車の前後が道路の向きなら区画を道路へ延ばし、横向きなら区画の横を道路まで埋める
        const cu = c.x * road.x + c.z * road.z;
        const edge = siteEdge * sgn0;
        const alongRoad = Math.abs(a.x * road.x + a.z * road.z) > 0.7;
        const reach = cu + (alongRoad ? hl : hw);
        const gap = edge - reach;
        if (gap > 0.05 && gap <= DRIVE_GAP_MAX) {
          const w2 = alongRoad ? hw : hl;
          const side = V(-road.z, 0, road.x);
          const cs = c.x * side.x + c.z * side.z;
          const q = (d: number, t: number) => V(road.x * d + side.x * t, 0.012, road.z * d + side.z * t);
          const ap = [q(reach, cs - w2), q(edge, cs - w2), q(edge, cs + w2), q(reach, cs + w2)];
          // 敷地の外・建物の中（車庫の外の部屋）へ出る乗り入れは作らない
          const mid = q(reach + gap / 2, cs);
          const okSite = sw.__NO_SITE_CLIP || !poly || poly.length < 3 || gap <= 1.2 || inPoly(mid.x, mid.z, poly);
          // 車庫を出たあとで、もう一度建物に入る向き（建物の向こうの道路）へは延ばさない
          let wasOut = false;
          let crosses = false;
          for (let d = reach; d <= edge + 1e-6; d += 0.25) {
            const t = q(d, cs);
            const inside = groundPolys.some((pl) => inPoly(t.x, t.z, pl));
            if (!inside) wasOut = true;
            else if (wasOut) crosses = true;
          }
          // ほかの車の区画の上に重なる乗り入れ（縦に並んだ区画の奥の 1 台）は作らない
          const onStall = planExt.cars.some((o) => {
            if (o === c) return false;
            const oa = V(o.dirX, 0, o.dirZ).normalize();
            const dx = mid.x - o.x;
            const dz = mid.z - o.z;
            return Math.abs(dx * oa.x + dz * oa.z) < hl && Math.abs(-dx * oa.z + dz * oa.x) < hw;
          });
          if (okSite && !crosses && !onStall) {
            plan.paving.push({ key: 'l.driveway', pts: ap });
            // 地形のある敷地では、あとで地面の高さに載せる（頂点ごと）ので、1m ほどごとに割っておく
            const cuts = terrain ? Math.max(1, Math.ceil(gap)) : 1;
            for (let i = 0; i < cuts; i++) {
              const [e0, e1] = [reach + (gap * i) / cuts, reach + (gap * (i + 1)) / cuts];
              up4('l.driveway', [q(e0, cs - w2), q(e1, cs - w2), q(e1, cs + w2), q(e0, cs + w2)]);
            }
            // 乗り入れの目地: 区画との境と、両脇（区画の目地の続き）
            if (!(globalThis as { __NO_GROUND_PAINT?: boolean }).__NO_GROUND_PAINT) {
              const j = (d0: number, d1: number, t0: number, t1: number) => up4(DRIVEWAY_JOINT_KEY, [q(d0, t0), q(d1, t0), q(d1, t1), q(d0, t1)].map((t) => t.setY(0.016)));
              j(reach - 0.02, reach + 0.02, cs - w2, cs + w2);
              for (const t of [cs - w2, cs + w2]) j(reach, edge, t - 0.02, t + 0.02);
            }
          }
        }
      }
      // 車（planCar3d.ts）は、既定では置かない（globalThis.__PLAN_CARS = true で置く）。玄関の前に 2〜4 台並ぶと、戸と段が車に隠れて、
      // お客様の絵として良くならなかった（前後の絵を並べて確かめた）。駐車の位置は、区画と目地・乗り入れの土間で伝える。
      // 高低差のある敷地・地形を作る邸では、旗を立てても置かない（地面の高さが場所ごとに違い、浮く・埋まる）
      if (sw.__PLAN_CARS && !hasDiff && !terrain) {
        buildPlanCar(propAt(at(-2.3, 0, 0), at(2.3, 0, 0), 0, 1.5, 0.95), V(c.x, 0.012, c.z), a.x * road.x + a.z * road.z < -0.3 ? a.clone().negate() : a);
        siteCars.push({ x: c.x, z: c.z, dirX: a.x, dirZ: a.z });
      }
    }
  } else if (pd1 - pd0 > 4.5 + 0.3) {
    // 駐車場の車（奥行が足りるときだけ。道路に向けて前進駐車）
    const nCar = parkW >= 5.0 ? 2 : 1;
    for (let i = 0; i < nCar; i++) {
      const a = parkCenterAlong + (nCar === 2 ? (i - 0.5) * 2.6 : 0);
      const c = toWorld(a, (pd0 + pd1) / 2, 0);
      plan.cars.push({ x: c.x, z: c.z, dirX: road.x, dirZ: road.z });
    }
  }

  // アプローチ（玄関ポーチから道路まで）。道路と段差があれば境界に階段（またはスロープ）を付け、平らな部分はその内側
  const approachOpen: [number, number][] = [];
  if (ent) {
    const w0 = entAlong - 0.65;
    const w1 = entAlong + 0.65;
    // 平らな敷地: ポーチの先から道路の際まで、建物を横切らない道筋でつなぐ（玄関が道路の反対・横・奥にあっても届く）。
    // 以前は、道路側の余白に玄関と同じ並びの帯を 1 本敷くだけで、玄関が奥・横向きの家では帯が途中で終わっていた
    let routed = false;
    if (!hasDiff && !terrain && !sw.__NO_APPROACH_ROUTE) {
      const blocked = groundPolys;
      const en = V(ent.outward.x, 0, ent.outward.z).normalize();
      // 玄関の外がポーチの区画（図面に描かれたポーチ・スロープ）なら、その中を通って外へ出る。無ければ、標準のポーチと段の先から
      const inPorch = (q: THREE.Vector3) => meta.rooms.some((ri) => ri.floor.level === ent.level && ri.room.type === 'porch' && ri.poly.length >= 3 && inPoly(q.x, q.z, ri.poly.map((t) => ({ x: t.x, z: t.y }))));
      const st = V(ent.pos.x, 0, ent.pos.z).addScaledVector(en, inPorch(V(ent.pos.x, 0, ent.pos.z).addScaledVector(en, 0.6)) ? 0.75 : PORCH_REACH);
      // 入隅・ポーチの奥の玄関: 始点が建物の中なら、外へ出る所まで進める（4m まで）
      for (let k = 0; k < 16 && blocked.some((pl) => inPoly(st.x, st.z, pl)); k++) st.addScaledVector(en, 0.25);
      // 図面の土間・段・スロープが玄関の前にあるときは、下りきった所から（出口が複数あれば、道路までがいちばん短い所）
      const front = V(ent.pos.x, 0, ent.pos.z).addScaledVector(en, 0.6);
      const exits = stepTopAt(steps, front.x, front.z) > 0 ? stepExits(steps, { inHouse: (q) => blocked.some((pl) => inPoly(q.x, q.z, pl)) }) : [];
      const stalls = plan.paving.filter((pv) => pv.key === 'l.driveway').map((pv) => rectOfPts(pv.pts));
      const route = (start: { x: number; z: number }, startDir: { x: number; z: number }) => routeApproach({
        start,
        startDir,
        min: { x: min.x, z: min.y },
        max: { x: max.x, z: max.y },
        road: { x: road.x, z: road.z },
        site: sw.__NO_SITE_CLIP ? null : poly?.map((q) => ({ x: q.x, z: q.z })),
        tightStart: exits.length > 0,
        blocked,
        ...(exits.length ? { steps: steps.map((s) => s.poly) } : {}),
        slow: stalls,
      });
      // 道の長さ（曲がり角は 0.6m 分。車の区画の中は 6 倍に数える）
      const lenOf = (q: { x: number; z: number }[]) =>
        q.reduce((t, p, i) => {
          if (!i) return t;
          const o = q[i - 1];
          const L = Math.hypot(p.x - o.x, p.z - o.z);
          const n = Math.max(1, Math.ceil(L / 0.25));
          let on = 0;
          for (let k = 0; k < n; k++) {
            const [x, z] = [o.x + ((p.x - o.x) * (k + 0.5)) / n, o.z + ((p.z - o.z) * (k + 0.5)) / n];
            if (stalls.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1)) on++;
          }
          return t + L * (1 + (5 * on) / n) + 0.6;
        }, 0);
      const tried = exits.map((e) => ({ e, pts: route({ x: e.p.x + e.n.x * 0.7, z: e.p.z + e.n.z * 0.7 }, e.n) })).filter((t) => t.pts && t.pts.length >= 2).sort((s, t) => lenOf(s.pts!) - lenOf(t.pts!))[0];
      const pts = exits.length ? tried?.pts ?? null : route({ x: st.x, z: st.z }, { x: en.x, z: en.z });
      if (exits.length && !tried) routed = true; // 段の先から道路への道が取れない: 段を横切る帯は敷かない
      if (pts && tried) pts[0] = { x: tried.e.p.x, z: tried.e.p.z };
      if (pts && pts.length >= 2) {
        // ポーチの段の下から（始点を 0.35m 手前へ）
        if (tried) {
          // 段の際から
        } else if (pts.length > 2 || Math.abs(pts[1].x - pts[0].x) * Math.abs(en.x) + Math.abs(pts[1].z - pts[0].z) * Math.abs(en.z) > 0.5) pts[0] = { x: pts[0].x - en.x * 0.35, z: pts[0].z - en.z * 0.35 };
        for (const r of routeRects(pts, APPROACH_W)) {
          const q = [V(r.x0, 0.018, r.z0), V(r.x0, 0.018, r.z1), V(r.x1, 0.018, r.z1), V(r.x1, 0.018, r.z0)];
          plan.paving.push({ key: 'l.approach', pts: q });
          mb.quad('l.approach', q[0], q[1], q[2], q[3], V(1, 0, 0), V(0, 0, 1));
        }
        routed = true;
      }
    }
    if (routed) {
      // 道筋で敷いた
    } else if (!hasDiff) rect('l.approach', w0, w1, depthA + 1.2, depthB, 0.018);
    else {
      const sc = stepCount(roadY * 1000);
      const ramp = levels?.approach === 'ramp';
      const avail = Math.max(0.6, Math.abs(dBuilding - dBoundary) - 1.5);
      // スロープは 1/8 勾配（高さの 8 倍の長さ）。奥行が足りなければ急にする
      const run = Math.min(avail, ramp ? Math.max(1.0, Math.abs(roadY) * 8) : sc.runMm / 1000);
      const dTop = dBoundary - sgn * run;
      const [f0, f1] = span(dBuilding, dTop);
      if (f1 - f0 > 0.2) rect('l.approach', w0, w1, f0, f1, 0.018);
      approachOpen.push([w0 - 0.02, w1 + 0.02]);
      const yLow = Math.min(roadY, 0) - 0.02;
      if (ramp) {
        const a = toWorld(w0, dBoundary, roadY + 0.02);
        const bq = toWorld(w1, dBoundary, roadY + 0.02);
        const c = toWorld(w1, dTop, 0.02);
        const d = toWorld(w0, dTop, 0.02);
        const n = new THREE.Vector3().subVectors(bq, a).cross(new THREE.Vector3().subVectors(c, a));
        if (n.y < 0) walls.quad('l.approach', a, d, c, bq);
        else walls.quad('l.approach', a, bq, c, d);
        // 両脇の低い壁（斜面の側面を隠す）
        wallBox(wallKey, w0 - 0.12, w0, dTop, dBoundary, yLow, Math.max(roadY, 0) + 0.05);
        wallBox(wallKey, w1, w1 + 0.12, dTop, dBoundary, yLow, Math.max(roadY, 0) + 0.05);
      } else {
        // 階段: 蹴上 180 以下。道路側から 1 段ずつ（敷地が高ければ上る、低ければ下る）
        const tread = sc.treadMm / 1000;
        const riser = sc.riserMm / 1000;
        for (let i = 0; i < sc.n; i++) {
          const top = roadY < 0 ? roadY + riser * (i + 1) : roadY - riser * (i + 1);
          const [s0, s1] = span(dBoundary - sgn * i * tread, dBoundary - sgn * (i + 1) * tread);
          wallBox('l.approach', w0, w1, s0, s1, yLow, top);
        }
      }
    }
  }
  // 道路側の境界: 段差があれば擁壁（アプローチ・道路の高さの駐車場の口は空ける）。法面なら芝の斜面
  if (hasDiff) {
    const openings: [number, number][] = [...approachOpen];
    if (parkLow || rampLen > 0) openings.push([parkA[0] - 0.15, parkA[1] + 0.15]);
    const segs = subtractIntervals([alongMin, alongMax], openings);
    const yLo = Math.min(roadY, 0);
    const yHi = Math.max(roadY, 0);
    for (const [s0, s1] of segs) {
      if (s1 - s0 < 0.05) continue;
      if (retain === 'slope') {
        // 法面 1:1.5（高さの 1.5 倍の奥行）。路面の高さから GL へ芝の斜面
        const L = Math.abs(roadY) * 1.5;
        const a = toWorld(s0, dBoundary, roadY + 0.01);
        const bq = toWorld(s1, dBoundary, roadY + 0.01);
        const c = toWorld(s1, dBoundary - sgn * L, 0.01);
        const d = toWorld(s0, dBoundary - sgn * L, 0.01);
        const n = new THREE.Vector3().subVectors(bq, a).cross(new THREE.Vector3().subVectors(c, a));
        if (n.y < 0) mb.quad('l.ground', a, d, c, bq, V(1, 0, 0), V(0, 0, 1));
        else mb.quad('l.ground', a, bq, c, d, V(1, 0, 0), V(0, 0, 1));
      } else wallBox(wallKey, s0, s1, dBoundary, dBoundary - sgn * 0.15, yLo - 0.02, yHi + 0.05);
    }
  }
  // 敷地の地面（道路の高さに下げた駐車場は穴）
  if (!terrain) mb.polygon('l.ground', poly && poly.length >= 3 ? poly : [V(min.x, gy, min.y), V(min.x, gy, max.y), V(max.x, gy, max.y), V(max.x, gy, min.y)], V(0, 1, 0), V(1, 0, 0), V(0, 0, 1), groundHoles);

  // 植栽は、位置だけ先に決めておき、塀・舗装が全部決まってから形を作る（枝・葉・景石が、後から立つ塀にも当たらないように）
  type TreeJob = { p: THREE.Vector3; h: number; kind: 'natural' | 'japanese' | 'modern'; clip?: THREE.Vector2[]; mark: LandscapePlan['trees'][number] };
  const treeJobs: TreeJob[] = [];
  const shrubJobs: { p: THREE.Vector3; s: number; clip?: THREE.Vector2[] }[] = [];
  /** 低木（葉カードの小さな塊）。exact = 図面・手で決めた位置（空き地の判定をしない） */
  function shrub(p: THREE.Vector3, s: number, exact = false, clip?: THREE.Vector2[]) {
    if ((!exact && !spotOk(p, s * 0.5)) || (!clip && beforeCarGate(meta.carGates, p, s * 0.5))) return;
    plan.shrubs.push({ x: p.x, z: p.z, r: s * 0.75 });
    shrubJobs.push({ p: p.clone().setY(0), s, clip });
  }
  /** 植栽を置ける位置か: 敷地の内側（形が分かれば）、建物・駐車場・アプローチに重ならない */
  function spotOk(p: THREE.Vector3, r: number): boolean {
    if (p.x - r < min.x || p.x + r > max.x || p.z - r < min.y || p.z + r > max.y) return false;
    if (poly && poly.length >= 3) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const c = poly[j];
        if (a.z > p.z !== c.z > p.z && p.x < ((c.x - a.x) * (p.z - a.z)) / (c.z - a.z) + a.x) inside = !inside;
      }
      if (!inside) return false;
    }
    if (p.x > b.min.x - r - 0.3 && p.x < b.max.x + r + 0.3 && p.z > b.min.z - r - 0.3 && p.z < b.max.z + r + 0.3) return false;
    for (const pv of plan.paving) {
      const xs = pv.pts.map((q) => q.x);
      const zs = pv.pts.map((q) => q.z);
      if (p.x > Math.min(...xs) - r && p.x < Math.max(...xs) + r && p.z > Math.min(...zs) - r && p.z < Math.max(...zs) + r) return false;
    }
    return true;
  }
  /**
   * ホームランディックの塀: グレーに塗ったブロックの基壇（高さ 0.5）の上に、木の縦ルーバー（幅 60・厚 30・隙間 30、高さ 1.2）。
   * 施工写真の「ブロック＋木の縦格子」。笠木と中段の胴縁で締める
   */
  function woodFence(a: THREE.Vector3, c: THREE.Vector3, baseY: number) {
    const dir = c.clone().sub(a);
    const L = dir.length();
    if (L < 0.3) return;
    dir.normalize();
    fences.push({ a: a.clone(), b: c.clone(), top: baseY + 1.74 });
    const mid = a.clone().add(c).multiplyScalar(0.5);
    const pm = propAt(a, c, baseY, baseY + 1.74);
    pm.box('l.block', mid.clone().setY(baseY), dir, L, 0.5, 0.15);
    const pitch = 0.09;
    const n = Math.max(1, Math.floor((L - 0.03) / pitch));
    const off = (L - n * pitch) / 2;
    for (let i = 0; i < n; i++) {
      const p = a.clone().addScaledVector(dir, off + (i + 0.5) * pitch).setY(baseY + 0.5);
      pm.box('l.fenceWood', p, dir, 0.06, 1.2, 0.03);
    }
    // 笠木（上）と胴縁（裏側、中段）
    pm.box('l.fenceWood', mid.clone().setY(baseY + 1.7), dir, L, 0.04, 0.09);
    pm.box('l.fenceWood', mid.clone().setY(baseY + 1.06), dir, L, 0.045, 0.03);
  }
  /** 庭の目隠しの白い塗り壁の塀（高さ 1.9m・厚さ 150）。天端に薄い笠木 */
  function gardenWall(a: THREE.Vector3, c: THREE.Vector3) {
    const dir = c.clone().sub(a);
    const L = dir.length();
    if (L < 0.3) return;
    dir.normalize();
    const mid = a.clone().add(c).multiplyScalar(0.5);
    const pm = propAt(a, c, 0, GARDEN_WALL_H + 0.03);
    pm.box('l.gardenWall', mid.clone().setY(0), dir, L + 0.15, GARDEN_WALL_H, 0.15);
    pm.box('l.gardenWallCap', mid.clone().setY(GARDEN_WALL_H), dir, L + 0.19, 0.03, 0.19);
    fences.push({ a: a.clone(), b: c.clone(), top: GARDEN_WALL_H + 0.03 });
  }
  // 図面に描かれた、離れて立つ塀・門柱（parser/exteriorFences.ts）。高さは平面図に無いので標準: 塀は外壁と同じ仕上げの 1.6m（笠木なし）、門柱は黒い板 1.4m
  for (const w of planExt?.fences ?? []) {
    if (terrain) break;
    const a = V(w.a.x, 0, w.a.z);
    const c = V(w.b.x, 0, w.b.z);
    const h = w.kind === 'post' ? 1.4 : DRAWN_FENCE_H;
    propAt(a, c, 0, h).box('ext.wall', a.clone().add(c).multiplyScalar(0.5), c.clone().sub(a).normalize(), a.distanceTo(c), h, w.t);
    fences.push({ a, b: c, top: h });
  }
  // 平面図に桟が並んで描かれた縦格子（parser/exteriorLattice.ts）。桟の位置・幅・ピッチは図面のとおり、上下を細い横材でつなぐ
  for (const w of planExt?.lattices ?? []) {
    if (terrain) break;
    const a = V(w.a.x, 0, w.a.z);
    const c = V(w.b.x, 0, w.b.z);
    const h = w.top ?? DRAWN_LATTICE_H;
    const dir = c.clone().sub(a).normalize();
    const pm = propAt(a, c, 0, h);
    for (let i = 0; i < w.n; i++) pm.box('l.fenceWood', a.clone().lerp(c, i / (w.n - 1)).setY(0.06), dir, w.slat, h - 0.1, w.depth);
    const mid = a.clone().add(c).multiplyScalar(0.5);
    for (const y of [0.02, h - 0.04]) pm.box('l.fenceWood', mid.clone().setY(y), dir, a.distanceTo(c) + w.slat, 0.04, w.depth);
    fences.push({ a, b: c, top: h });
  }
  // フェンス・生垣（道路側以外の3辺）
  const rnd = mulberry32(42);
  const fenceType = style.landscape.fence;
  const neighborEdges = (siteData?.edges ?? []).filter((e) => e.kind === 'neighbor');
  const edges: [THREE.Vector3, THREE.Vector3][] = neighborEdges.length
    ? neighborEdges.map((e) => [V(e.a.x / 1000, 0, e.a.y / 1000), V(e.b.x / 1000, 0, e.b.y / 1000)])
    : [
        [V(min.x, 0, min.y), V(max.x, 0, min.y)],
        [V(max.x, 0, min.y), V(max.x, 0, max.y)],
        [V(max.x, 0, max.y), V(min.x, 0, max.y)],
        [V(min.x, 0, max.y), V(min.x, 0, min.y)],
      ];
  for (const [a, c] of edges) {
    const mid = a.clone().add(c).multiplyScalar(0.5);
    const out = mid.clone().sub(V(cx, 0, cz));
    const isRoadSide = out.normalize().dot(road) > 0.9;
    if (isRoadSide) continue;
    // 隣地との段差: 隣地が低ければ自分の擁壁（上にフェンス）、高ければ隣地側の擁壁（その上に隣地のフェンス）
    const nbLevel = nbY(sideOfOutward(out.x, out.z));
    let baseY = 0;
    if (Math.abs(nbLevel) > 0.05 && retain !== 'slope') {
      const dirE = c.clone().sub(a);
      const LE = dirE.length();
      if (LE > 0.3) {
        dirE.normalize();
        const off = nbLevel < 0 ? -0.08 : 0.1;
        walls.box(wallKey, mid.clone().addScaledVector(out, off).setY(Math.min(nbLevel, 0) - 0.02), dirE, LE + 0.16, Math.abs(nbLevel) + 0.07, 0.15);
        if (nbLevel > 0) baseY = nbLevel;
      }
    }
    // 側面のフェンスは建物の正面より奥だけ（道路側は開放的に）
    const isSide = Math.abs(out.dot(road)) < 0.1;
    if (isSide) {
      // 道路方向への射影が「建物正面 - 0.5m」を超える部分を切り詰める
      const sgn = road.x + road.z;
      const sFront = frontEdge * sgn - 0.5;
      for (const p of [a, c]) {
        const sp = p.dot(road);
        if (sp > sFront) p.addScaledVector(road, sFront - sp);
      }
      mid.copy(a).add(c).multiplyScalar(0.5);
    }
    const dir = c.clone().sub(a);
    const L = dir.length();
    if (L < 0.3) continue;
    dir.normalize();
    if (fenceType === 'block' || fenceType === 'wood') {
      if (fenceType === 'wood') woodFence(a, c, baseY);
      else mb.box('l.block', mid.clone().setY(baseY), dir, L, 0.4, 0.12);
    } else if (fenceType === 'hedge') {
      // 生垣: 辺ごとに 1 つの添景（断面では、切った手前の辺ごと隠す）
      const n = Math.max(1, Math.floor(L / 0.9));
      const pm = propAt(a, c, baseY, baseY + 1.1, 0.6);
      for (let i = 0; i < n; i++) {
        const p = a.clone().addScaledVector(dir, (i + 0.5) * (L / n));
        if (!spotOk(p, 0.3)) continue;
        plan.shrubs.push({ x: p.x, z: p.z, r: 0.45 });
        for (let k = 0; k < 7; k++) {
          const off = V((rnd() - 0.5) * 0.84, 0.6 * (0.35 + rnd() * 0.5), (rnd() - 0.5) * 0.84);
          pm.card('l.leafCardDark', p.clone().setY(0).add(off), 0.6 * (1.0 + rnd() * 0.5), new THREE.Euler(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI));
        }
      }
    }
  }

  // 植栽: シンボルツリー（アプローチ脇）と庭木
  /** 点が多角形（x, y = ワールドの x, z）の内側で、縁から m 以上離れているか */
  const insideInset = (q: THREE.Vector3, poly: THREE.Vector2[], m: number) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const c = poly[j];
      if (a.y > q.z !== c.y > q.z && q.x < ((c.x - a.x) * (q.z - a.y)) / (c.y - a.y) + a.x) inside = !inside;
    }
    if (!inside) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const c = poly[(i + 1) % poly.length];
      const dx = c.x - a.x;
      const dz = c.y - a.y;
      const L2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.z - a.y) * dz) / L2));
      if (Math.hypot(q.x - a.x - dx * u, q.z - a.y - dz * u) < m) return false;
    }
    return true;
  };
  const isCourtRoom = (ri: (typeof meta.rooms)[number]) => ri.room.type === 'void' || (ri.room.type === 'balcony' && /中庭|坪庭|パティオ|ライトコート/.test(ri.room.name));
  /** 1 階の部屋のうち、点を含むもの */
  const roomAt = (q: THREE.Vector3) => meta.rooms.find((ri) => ri.floor.level === 1 && ri.poly.length >= 3 && insideInset(q, ri.poly, 0));
  // ---- 植栽が入れる空間（建物・軒・上の階・塀に当たらない所）----
  const eaveM = Math.max(0, opts.eavesMm ?? style.roof.eaves) / 1000;
  const space = plantSpaceOf(meta, eaveM, fences);
  const fitOn = !(globalThis as { __NO_PLANT_FIT?: boolean }).__NO_PLANT_FIT;
  /** 敷地の内側か（形が分かれば、その形の中） */
  const inSite = (q: THREE.Vector3, r = 0): boolean => {
    if (q.x - r < min.x || q.x + r > max.x || q.z - r < min.y || q.z + r > max.y) return false;
    if (poly && poly.length >= 3) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const c = poly[j];
        if (a.z > q.z !== c.z > q.z && q.x < ((c.x - a.x) * (q.z - a.z)) / (c.z - a.z) + a.x) inside = !inside;
      }
      if (!inside) return false;
    }
    return true;
  };
  /** 舗装（駐車場・アプローチ・デッキ）の上か（r だけ広げて見る） */
  const onPaving = (q: THREE.Vector3, r = 0): boolean =>
    plan.paving.some((pv) => {
      const xs = pv.pts.map((t) => t.x);
      const zs = pv.pts.map((t) => t.z);
      return q.x > Math.min(...xs) - r && q.x < Math.max(...xs) + r && q.z > Math.min(...zs) - r && q.z < Math.max(...zs) + r;
    });
  /**
   * 上の階・バルコニーの下の奥か（張り出しの先端から UNDER_DEEP より内側）。雨も日も当たらないので、木も低木も植えない。
   * 図面でここに丸が描かれていても、植栽ではないことが多い（車庫の車の印など）
   */
  const deepUnder = (q: THREE.Vector3): boolean => fitOn && space.ceilingAt(q.x, q.z, -UNDER_DEEP) < Infinity;
  /**
   * 木を 1 本植える（位置と高さをここで決め、形は最後に作る）。
   * exact = 図面・庭のしつらえで決めた位置。clip = 中庭の多角形（中庭の木は、枝・葉を中庭の内側に収める）。
   * 建築の決まり:
   *  - 幹は壁の面から TRUNK_CLEAR 以上離す（足りなければ、壁から離れる向きへ寄せる。hold = 手で置いた木は動かさない）
   *  - 真上に上の階・バルコニー・軒・庇がある所（雨も日も当たらない）には高い木を立てない。低木にする
   *  - 枝・葉は、壁・窓・軒・屋根・塀に当たらない向きへ伸ばす（growTree）
   */
  const addTree = (p0: THREE.Vector3, h: number, kind: 'natural' | 'japanese' | 'modern', exact = false, clip?: THREE.Vector2[], hold = false): boolean => {
    // 敷地の内側で、建物から離れた位置に（だめなら敷地の中心へ寄せて探す。見つからなければ植えない）
    const r0 = h * 0.22;
    const siteC = V((min.x + max.x) / 2, 0, (min.y + max.y) / 2);
    let p: THREE.Vector3 | null = exact ? p0.clone().setY(0) : null;
    for (let k = 0; k <= 6 && !p; k++) {
      const q = p0.clone().lerp(siteC, k * 0.12);
      if (spotOk(q, r0)) p = q;
    }
    if (!p) return false;
    if (!clip && !hold && !(globalThis as { __NO_PLANT_FIT?: boolean }).__NO_PLANT_FIT) {
      // 幹を壁から離す（胸の高さで見る）
      const chest = (q: THREE.Vector3) => space.clearance(V(q.x, 1.2, q.z));
      let c = chest(p);
      for (let k = 0; k < 3 && c < TRUNK_CLEAR; k++) {
        const aw = space.away(V(p.x, 1.2, p.z));
        if (aw.lengthSq() === 0) break;
        const q = p.clone().addScaledVector(aw, TRUNK_CLEAR - c + 0.03);
        if (!inSite(q, 0.1)) break;
        p = q;
        c = chest(p);
      }
      // 建物の中・すき間が狭すぎる所（幹も入らない）には植えない
      if (c < 0.25) return false;
      // 真上に軒・庇・バルコニー・上の階がある所: 木がその下に収まらなければ、まず外へ出す（1.2m まで）。
      // 出せないとき、軒先の下なら収まる高さの木に、上の階の下の奥（雨も日も当たらない）なら低木にする
      const ceil = space.ceilingAt(p.x, p.z, 0.25);
      if (ceil <= 0.5) return false;
      if (ceil < h + 0.3) {
        const aw = space.away(V(p.x, ceil + 0.3, p.z));
        let moved = false;
        if (aw.lengthSq() > 0)
          for (const d of [0.3, 0.6, 0.9, 1.2]) {
            const q = p.clone().addScaledVector(aw, d);
            if (space.ceilingAt(q.x, q.z, 0.25) < h + 0.3 || !inSite(q, 0.1) || onPaving(q, 0.1) || chest(q) < TRUNK_CLEAR) continue;
            p = q;
            moved = true;
            break;
          }
        if (!moved) {
          if (ceil - 0.3 >= 2.0 && space.ceilingAt(p.x, p.z, -0.6) === Infinity) h = ceil - 0.3;
          else {
            // 張り出しの先（先端から 1m まで）は低木に。それより奥（車庫・ピロティの中）には何も植えない
            if (!deepUnder(p)) shrub(p, Math.min(0.5, Math.max(0.3, h * 0.12)), true);
            return false;
          }
        }
      }
    }
    // 車の口の前には植えない（手で置いた木・中庭の木はそのまま）
    if (!hold && !clip && beforeCarGate(meta.carGates, p, 0.5)) return false;
    const mark = { x: p.x, z: p.z, r: h * (kind === 'modern' ? 0.26 : 0.3) };
    plan.trees.push(mark);
    treeJobs.push({ p, h, kind, clip, mark });
    return true;
  };
  const kind = style.landscape.trees;
  // 図面に描かれた植栽はその位置に（大きさは記号の半径から）。
  // 図面の描き方の決まり: 小さい丸（半径 0.45m 未満）は低木、大きい丸が中木・高木。小さい丸まで高木にすると、
  // 壁ぎわの低木が高さ 2m を超える木になって、枝葉が壁を突き抜けていた
  const drawnAll = planExt?.trees ?? [];
  const smallAsShrub = !(globalThis as { __NO_PLANT_FIT?: boolean }).__NO_PLANT_FIT;
  /** 図面の木のうち、木として植えるもの（低木を除く） */
  const drawn: typeof drawnAll = [];
  for (const t of drawnAll) {
    const p = V(t.x, 0, t.z);
    const ri = roomAt(p);
    let h = Math.min(5.5, Math.max(2.2, t.r * 4.5));
    if (ri && !isCourtRoom(ri)) continue; // 室内に描かれた植物（観葉植物）は家具の側で置く
    if (smallAsShrub && t.r < SHRUB_SYMBOL_R) {
      if (ri || (space.clearance(V(p.x, 0.3, p.z)) > 0.05 && !deepUnder(p))) shrub(p, Math.min(0.5, Math.max(0.28, t.r / 0.75)), true, ri?.poly);
      continue;
    }
    drawn.push(t);
    if (ri) {
      // 中庭: 高さは中庭の広さに合わせる（狭い中庭に 5m の木は入らない）
      let area = 0;
      for (let i = 0, j = ri.poly.length - 1; i < ri.poly.length; j = i++) area += ri.poly[j].x * ri.poly[i].y - ri.poly[i].x * ri.poly[j].y;
      h = Math.min(h, Math.max(2.4, Math.sqrt(Math.abs(area) / 2) * 1.0));
    }
    addTree(p, h, kind, true, ri?.poly);
  }
  /** 図面の木のうち、木として植わった本数（上の階の下に描かれて低木にしたものは数えない） */
  const drawnTrees = plan.trees.length;
  // 中庭（空に開いた void の区画）にはシンボルツリーと低木を置く（中庭のある平屋の定番。敷地が狭くても植栽が入る）
  for (const ri of meta.rooms) {
    const isCourt = isCourtRoom(ri);
    if (!isCourt || ri.floor.level !== 1 || ri.poly.length < 3) continue;
    let area = 0;
    for (let i = 0, j = ri.poly.length - 1; i < ri.poly.length; j = i++) area += ri.poly[j].x * ri.poly[i].y - ri.poly[i].x * ri.poly[j].y;
    area = Math.abs(area) / 2;
    if (area < 3.5) continue;
    const c = V(ri.center.x, 0, ri.center.z);
    if (drawn.some((t) => Math.hypot(t.x - c.x, t.z - c.z) < 2.5)) continue;
    // 木は中心から少し外し（通路や掃き出し窓の正面を空ける）、高さは中庭の広さに合わせる
    const span = Math.sqrt(area);
    const off = Math.min(0.9, span * 0.18);
    // 高さは軒より少し上まで（高すぎると屋根の上に幹だけが突き出る）
    addTree(c.clone().add(V(off * 0.7, 0, -off * 0.7)), Math.min(3.8, Math.max(2.6, span * 1.0)), kind, true, ri.poly);
    shrub(c.clone().add(V(-off, 0, off * 0.8)), 0.3);
    if (area >= 8) shrub(c.clone().add(V(off * 1.3, 0, off * 1.1)), 0.25);
  }
  /** 元の振る舞いに戻すスイッチ: 株立ちを壁の前に寄せず、敷地の角・裏の境界・空いている所に植える */
  const oldPlacing = !!(globalThis as { __NO_TASTE_TREES?: boolean }).__NO_TASTE_TREES;
  // 庭のしつらえ（1 階の居間の、床に近い大きな窓の前）: ウッドデッキ → 芝と株立ち → 目隠しの塀。
  // 窓の外がただの砂利だと、室内に合わせた露出では日の当たる砂利が真っ白に飛び、雪の庭のように見えていた。
  // 御社のご提案は、大きな窓の外に、株立ちの木と塀を見せる（道路側には大きな窓を向けない）
  if (!(globalThis as { __NO_GARDEN_COURT?: boolean }).__NO_GARDEN_COURT) {
    const LIVING = new Set(['ldk', 'living', 'dining', 'japanese']);
    const groups = new Map<string, (typeof meta.sashes)[number][]>();
    for (const sh of meta.sashes) {
      if (sh.level !== 1) continue;
      const g0 = groups.get(sh.openingId);
      if (g0) g0.push(sh);
      else groups.set(sh.openingId, [sh]);
    }
    const lv1 = meta.outlines.find((o) => o.level === 1);
    const mainRooms = meta.rooms.filter((ri) => ri.floor.level === 1 && LIVING.has(ri.room.type));
    const fy = mainRooms.length ? Math.min(...mainRooms.map((ri) => ri.floorY)) : (lv1?.y ?? 0.5);
    /** 候補の窓: 外向き（軸に平行）・壁の面の位置・壁に沿った範囲 */
    type GW = { n: THREE.Vector3; d: number; u0: number; u1: number };
    const wins: GW[] = [];
    for (const g0 of groups.values()) {
      const n = g0[0].outN.clone().setY(0);
      if (n.lengthSq() < 0.5) continue;
      n.normalize();
      // 縦・横の壁の窓だけ（斜めの壁の前には作らない）
      if (Math.abs(n.x) < 0.98 && Math.abs(n.z) < 0.98) continue;
      n.set(Math.abs(n.x) > 0.5 ? Math.sign(n.x) : 0, 0, Math.abs(n.z) > 0.5 ? Math.sign(n.z) : 0);
      const uAx = V(-n.z, 0, n.x);
      const pts = g0.flatMap((sh) => sh.corners);
      const us = pts.map((q) => q.dot(uAx));
      const u0 = Math.min(...us);
      const u1 = Math.max(...us);
      const y0 = Math.min(...pts.map((q) => q.y));
      if (u1 - u0 < 1.5 || y0 - fy > 0.6) continue;
      // 道路に面した窓の前には作らない（外観の正面を塞ぐ）
      if (n.dot(road) > 0.5) continue;
      const d = pts[0].dot(n);
      const mid = uAx.clone().multiplyScalar((u0 + u1) / 2).addScaledVector(n, d);
      // 居間の窓か（窓の 0.6m 内側の部屋）
      const ri = roomAt(mid.clone().addScaledVector(n, -0.6));
      if (!ri || !LIVING.has(ri.room.type)) continue;
      // 窓の外 1.5m が建物の中（中庭・入隅の向かいの壁）なら作らない
      const outP = mid.clone().addScaledVector(n, 1.5);
      if (lv1?.polys.some((pl) => insideInset(outP, pl, 0))) continue;
      wins.push({ n, d, u0, u1 });
    }
    // 同じ面（向きが同じ・面の位置の差 0.4m 以内）の窓をまとめ、幅の合計がいちばん大きい面を庭にする
    let bestG: { n: THREE.Vector3; d: number; u0: number; u1: number; w: number } | null = null;
    for (const w0 of wins) {
      const same = wins.filter((o) => o.n.dot(w0.n) > 0.9 && Math.abs(o.d - w0.d) < 0.4);
      const tot = same.reduce((a0, o) => a0 + (o.u1 - o.u0), 0);
      if (!bestG || tot > bestG.w) bestG = { n: w0.n, d: Math.max(...same.map((o) => o.d)), u0: Math.min(...same.map((o) => o.u0)), u1: Math.max(...same.map((o) => o.u1)), w: tot };
    }
    if (bestG) {
      const { n, d } = bestG;
      const uAx = V(-n.z, 0, n.x);
      // 敷地の際までの奥行（壁の面から）
      const edge = n.x > 0 ? max.x : n.x < 0 ? -min.x : n.z > 0 ? max.y : -min.y;
      const room = edge - d;
      const at = (u: number, v: number, y: number) => uAx.clone().multiplyScalar(u).addScaledVector(n, d + v).setY(y);
      const u0 = bestG.u0 - 0.35;
      const u1 = bestG.u1 + 0.35;
      const deckD0 = Math.min(1.8, room - 0.5);
      const rect = (v0: number, v1: number, a0: number, a1: number, y: number) => [at(a0, v0, y), at(a1, v0, y), at(a1, v1, y), at(a0, v1, y)];
      const free = (pts: THREE.Vector3[], skipSteps = false) => {
        // 駐車場・アプローチ（舗装）と重ならない
        const xs = pts.map((q) => q.x);
        const zs = pts.map((q) => q.z);
        return !plan.paving.some((pv) => {
          if (skipSteps && pv.key === 'l.porch') return false;
          const px = pv.pts.map((q) => q.x);
          const pz = pv.pts.map((q) => q.z);
          return Math.min(...xs) < Math.max(...px) && Math.max(...xs) > Math.min(...px) && Math.min(...zs) < Math.max(...pz) && Math.max(...zs) > Math.min(...pz);
        });
      };
      // 庭のしつらえは、玄関の前（ポーチとアプローチの出る所）をふさがず、敷地の形の外へ出ない。庭への戸の前のデッキはそのまま（戸からデッキへ出る）
      const clearOf = (pts: THREE.Vector3[]) => {
        const r = rectOfPts(pts);
        if (zoneHit(r.x0, r.x1, r.z0, r.z1, PORCH_REACH, ['entrance']) > 0.1) return false;
        return sw.__NO_SITE_CLIP || !poly || poly.length < 3 || pts.every((q) => inPoly(q.x * 0.97 + ((r.x0 + r.x1) / 2) * 0.03, q.z * 0.97 + ((r.z0 + r.z1) / 2) * 0.03, poly));
      };
      // 図面の土間のテラスが窓の前にある: デッキは敷かず、土間の先から芝・株立ち・塀を始める
      const terrace = steps.filter((s) => s.kind === 'slab' && [0.25, 0.5, 0.75].some((t) => { const q = at(bestG!.u0 + (bestG!.u1 - bestG!.u0) * t, 0.5, 0); return inPoly(q.x, q.z, s.poly); }));
      const terraceD = terrace.length ? Math.max(...steps.filter((s) => s.poly.some((q) => { const t = uAx.x * q.x + uAx.z * q.z; return t > bestG!.u0 && t < bestG!.u1; }) || terrace.includes(s)).flatMap((s) => s.poly.map((q) => n.x * q.x + n.z * q.z - d))) : 0;
      if ((terrace.length ? terraceD > 0.5 : deckD0 >= 1.2) && free(rect(0.02, deckD0, u0, u1, 0), !!terrace.length) && clearOf(rect(0.02, deckD0, u0, u1, 0))) {
        // 図面で、窓のすぐ前に植栽が描かれている庭には、デッキを敷かない（図面は植え込み。デッキを敷くと、木がデッキから生える）。
        // デッキの場所は芝の植え込みにする。その先の芝・目隠しの塀を作るかどうかは、デッキがあるときと同じに決める
        // （デッキの奥行きを 0 として決め直すと、狭い庭に芝と塀が新しく出来て、庭側の外観のカメラまで動いていた）。
        // globalThis.__NO_PLANT_BED で、元の振る舞い（図面の木があってもデッキを敷く）に戻す
        const dr = rectOfPts(rect(0.02, deckD0, u0, u1, 0));
        const planted = !(globalThis as { __NO_PLANT_BED?: boolean }).__NO_PLANT_BED && drawnAll.some((t) => t.x > dr.x0 - 0.3 && t.x < dr.x1 + 0.3 && t.z > dr.z0 - 0.3 && t.z < dr.z1 + 0.3 && !roomAt(V(t.x, 0, t.z)));
        const deckD = terrace.length ? terraceD : deckD0;
        if (terrace.length) {
          // 土間は building.ts で立ててある
        } else if (!planted) {
          // ウッドデッキ: 室内の床から 30 下がり。幕板で地面まで塞ぐ
          const top = fy - 0.03;
          mb.box('l.deck', at((u0 + u1) / 2, 0.02 + deckD / 2, 0), uAx, u1 - u0, top, deckD - 0.02);
          plan.paving.push({ key: 'l.deck', pts: rect(0.02, deckD, u0, u1, 0) });
        } else mb.polygon('l.lawn', rect(0.02, deckD, u0, u1, 0.02), V(0, 1, 0), V(1, 0, 0), V(0, 0, 1));
        glRects.push(rectOfPts(rect(0.02, deckD, u0, u1, 0)));
        // 芝と株立ち: デッキの先に奥行 3.2m。敷地の際まで 5.5m 以内なら際（0.4m 手前）まで芝にする（塀の手前に半端な砂利の帯を残さない）
        const lawnRest = room - deckD - 0.4;
        const lawnD = lawnRest <= 5.5 ? lawnRest : 3.2;
        if (lawnD >= 1.2) {
          const l0 = u0 - 0.8;
          const l1 = u1 + 0.8;
          const lawn = rect(deckD, deckD + lawnD, l0, l1, 0.02);
          if (free(lawn) && clearOf(rect(deckD, deckD + lawnD, u0, u1, 0.02))) {
            // 敷地の外・建物の中へはみ出さない幅に
            const inSite = lawn.every((q) => q.x >= min.x - 0.01 && q.x <= max.x + 0.01 && q.z >= min.y - 0.01 && q.z <= max.y + 0.01) && clearOf(lawn);
            const pl = inSite ? lawn : rect(deckD, deckD + lawnD, u0, u1, 0.02);
            mb.polygon('l.lawn', pl, V(0, 1, 0), V(1, 0, 0), V(0, 0, 1));
            glRects.push(rectOfPts(pl));
            // 株立ち（窓の幅の 1/4 と 3/4 の所。2 本目は幅 4m 以上のとき）。足もとの景石と下草は、木ごとに付く。
            // 図面に木が描かれている庭（3m 以内に図面の木）には足さない
            const span = u1 - u0;
            const nearDrawn = (q: THREE.Vector3) => drawn.some((t) => Math.hypot(t.x - q.x, t.z - q.z) < 3);
            const t1 = at(u0 + span * 0.24, deckD + Math.min(1.3, lawnD * 0.5), 0);
            if (!nearDrawn(t1)) addTree(t1, 3.8, kind, true);
            const t2 = at(u0 + span * 0.8, deckD + Math.min(2.2, lawnD * 0.75), 0);
            if (span >= 4 && !nearDrawn(t2)) addTree(t2, 3.2, kind, true);
            // 元の振る舞い（__NO_TASTE_TREES）: 芝の上に低木を 3 つ、ぽつんと置いていた
            if (oldPlacing) for (const [fu, fv, sz] of [[0.42, 0.5, 0.32], [0.6, 0.85, 0.4], [0.08, 0.7, 0.3]] as const) shrub(at(u0 + span * fu, deckD + lawnD * fv, 0), sz);
          }
          // 庭の目隠しの塀（白い塗り壁。窓の幅 + 両側 1.6m の 1 枚の壁）。立てる場所は、庭の形で変える:
          //  - 平らな面の前の開けた庭で、芝の先に 2.5m 以上残る広い敷地: 芝の先（窓から約 5m）。
          //    御社のご提案（事例02）は、居間の窓の外が白い塀: 隣家が丸見えにならず、木が白い面に映える
          //  - 建物の棟に挟まれた庭（中庭・入隅）: 庭の途中には立てない。敷地の際（12m 以内のとき）だけ。
          //    事例01の中庭は、スタッフの外観パースでは 7〜8m 引いて撮っても塀が無い（棟そのものが庭を囲っている）。
          //    途中に立てると庭が狭くなり、外観（庭側）のカットも塀の手前の狭い所からしか撮れない
          //  - 芝の先の残りが少ない敷地: 敷地の際（塀の裏に半端な空きを残さない）
          // 敷地の際に木の塀・生垣（外観テイストの指定）があるときは、際には重ねない
          const flanked = [-1, 1].some((sd) => [1, 2, 3].some((du) => [1, 2, 3].some((v) => !!lv1?.polys.some((pl) => insideInset(at(sd < 0 ? u0 - du : u1 + du, v, 0), pl, 0)))));
          const near = deckD + lawnD + 0.25;
          const atNear = !flanked && room - near >= 2.5;
          const far = atNear ? near : room - 0.2;
          if (atNear || (fenceType !== 'wood' && fenceType !== 'hedge' && room <= 12)) {
            // 両端は敷地の中に収める
            const clampSite = (q: THREE.Vector3) => q.set(Math.min(max.x - 0.1, Math.max(min.x + 0.1, q.x)), q.y, Math.min(max.y - 0.1, Math.max(min.y + 0.1, q.z)));
            const f0 = clampSite(at(u0 - 1.6, far, 0));
            const f1 = clampSite(at(u1 + 1.6, far, 0));
            // 1 枚の壁として立てる（両端を建物の側へ折り返すと、外から見て白い箱が庭に置いてあるように見える）
            // 窓と塀の位置の間に、図面に描かれた壁（中庭の向こうの棟の壁・庭の囲いの壁）が立っているときは、その壁が目隠しなので塀を足さない
            // （壁の向こう＝屋根だけの自転車置き場の外の縁に、白い塀が 1 枚ぽつんと立っていた）。元の動きに戻す切り替え: globalThis.__NO_GARDEN_WALL_SCREENED
            const eye = at((u0 + u1) / 2, 0.4, 0);
            // 塀のすぐ向こう（1m 以内）に囲いの壁が立っているときも足さない（二重の塀になる）
            const tgt = at((u0 + u1) / 2, far + (readingOn('courtStatement') ? 1 : -0.3), 0);
            const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
            const f1Walls = meta.rooms.find((ri) => ri.floor.level === 1)?.floor.walls ?? [];
            const screened =
              !(globalThis as { __NO_GARDEN_WALL_SCREENED?: boolean }).__NO_GARDEN_WALL_SCREENED &&
              f1Walls.some((w) => {
                const ax = w.a.x / 1000;
                const az = w.a.y / 1000;
                const bx = w.b.x / 1000;
                const bz = w.b.y / 1000;
                if (Math.hypot(bx - ax, bz - az) < 1.5) return false;
                const d1 = cross(eye.x, eye.z, tgt.x, tgt.z, ax, az);
                const d2 = cross(eye.x, eye.z, tgt.x, tgt.z, bx, bz);
                const d3 = cross(ax, az, bx, bz, eye.x, eye.z);
                const d4 = cross(ax, az, bx, bz, tgt.x, tgt.z);
                return d1 * d2 < 0 && d3 * d4 < 0;
              });
            if (!screened && f0.distanceTo(f1) >= 2 && free([f0, f1, f1.clone().addScaledVector(n, 0.2), f0.clone().addScaledVector(n, 0.2)])) gardenWall(f0, f1);
          }
        }
      }
    }
  }
  // ---- 御社の決まりの場所に株立ちを足す ----
  // 株立ち 1〜3 本を、玄関脇・窓の無い大きな壁の前・箱と箱のすき間（入隅）に、壁から 1m 以内で。
  // 敷地の角や庭の真ん中に 1 本だけ立てると、外観のカットで木が玄関と建物の中央を隠す（木は壁の前に寄せる）。
  // 図面に木が 2 本以上描かれている邸には足さない（図面どおり）
  if (oldPlacing) {
    // 元の振る舞い（比べるために残す）: 駐車場と反対側の敷地の角にシンボルツリー、裏の境界に 2 本と低木 5 つ、
    // 足りなければ敷地の空いている所に 3 本まで。外観のカットで木が玄関・建物の中央に掛かり、足もとは砂利のままだった
    if (ent && drawn.length < 2) {
      const cornerAlong = parkSign > 0 ? alongMin + 1.3 : alongMax - 1.3;
      addTree(toWorld(Math.abs(cornerAlong - entAlong) > 1.8 ? cornerAlong : entAlong - 2.2 * parkSign, depthB - 1.1, 0), 4.2, kind);
      shrub(toWorld(entAlong + 1.0 * -parkSign, depthB - 0.5, 0), 0.35);
      shrub(toWorld(entAlong + 2.2 * -parkSign, depthB - 0.6, 0), 0.4);
    }
    const bpos = V(cx, 0, cz).addScaledVector(road, -((road.x !== 0 ? max.x - min.x : max.y - min.y) / 2 - 0.9));
    if (drawn.length < 2) {
      addTree(bpos.clone().addScaledVector(along, (alongMax - alongMin) * 0.35), 3.6, kind);
      addTree(bpos.clone().addScaledVector(along, -(alongMax - alongMin) * 0.38), 3.0, kind);
    }
    for (let i = 0; i < 5; i++) shrub(bpos.clone().addScaledVector(along, (rnd() - 0.5) * (alongMax - alongMin) * 0.8), 0.3 + rnd() * 0.2);
    for (let guard = 0; plan.trees.length < 3 && guard < 3; guard++) {
      let best: { p: THREE.Vector3; score: number } | null = null;
      for (let x = min.x + 1; x <= max.x - 1; x += 0.5)
        for (let z = min.y + 1; z <= max.y - 1; z += 0.5) {
          const q = V(x, 0, z);
          if (!spotOk(q, 1.0)) continue;
          const dB = Math.max(b.min.x - x, x - b.max.x, b.min.z - z, z - b.max.z, 0);
          const dT = Math.min(99, ...plan.trees.map((t) => Math.hypot(t.x - x, t.z - z)));
          const front = (x - (b.min.x + b.max.x) / 2) * road.x + (z - (b.min.z + b.max.z) / 2) * road.z > (road.x !== 0 ? (b.max.x - b.min.x) / 2 : (b.max.z - b.min.z) / 2);
          const score = -Math.abs(dB - 2.2) + Math.min(dT, 6) * 0.8 - (front ? 4 : 0);
          if (!best || score > best.score) best = { p: q, score };
        }
      if (!best || !addTree(best.p, 3.4 + rnd() * 0.8, kind)) break;
      shrub(best.p.clone().add(V(0.9, 0, 0.5)), 0.35);
    }
  } else if (drawnTrees < 2) {
    const lowest = Math.min(...meta.outlines.map((o) => o.level));
    const ground = meta.outlines.find((o) => o.level === lowest)?.polys.filter((pl) => pl.length >= 3) ?? [];
    // 軒の出が大きいときは、軒先の外に植える
    const offset = Math.max(WALL_TREE_OFFSET, 0.11 + eaveM + 0.1 + 0.3);
    const bc = V((b.min.x + b.max.x) / 2, 0, (b.min.z + b.max.z) / 2);
    type Cand = { p: THREE.Vector3; score: number; face: number; hMax: number; front: boolean };
    const cands: Cand[] = [];
    let faceId = 0;
    for (const pl of ground) {
      // 外向きの法線の向き（多角形の回り方）
      let area2 = 0;
      for (let i = 0, j = pl.length - 1; i < pl.length; j = i++) area2 += pl[j].x * pl[i].y - pl[i].x * pl[j].y;
      const sgnA = area2 > 0 ? 1 : -1;
      for (let i = 0; i < pl.length; i++) {
        faceId++;
        const A = pl[i];
        const B = pl[(i + 1) % pl.length];
        const len = A.distanceTo(B);
        if (len < 1.8) continue;
        const u = V((B.x - A.x) / len, 0, (B.y - A.y) / len);
        const n = V(u.z * sgnA, 0, -u.x * sgnA);
        const at = (t: number, d: number) => V(A.x + u.x * t + n.x * d, 0, A.y + u.z * t + n.z * d);
        const tOf = (q: THREE.Vector3) => (q.x - A.x) * u.x + (q.z - A.y) * u.z;
        const dOf = (q: THREE.Vector3) => (q.x - A.x) * n.x + (q.z - A.y) * n.z;
        // 窓・戸・玄関のある範囲（この面の上にあるもの）。1 階は植えない範囲、上の階の窓は減点
        const blocked: [number, number][] = [];
        const upper: [number, number][] = [];
        for (const sh of meta.sashes) {
          const ts = sh.corners.map(tOf);
          if (Math.abs(dOf(sh.corners[0])) > 0.4 || Math.abs(sh.outN.x * n.x + sh.outN.z * n.z) < 0.7) continue;
          // 1 階の窓は、端から 1.2m 空ける（枝張りが窓に掛からない: 幹は範囲の端から 0.6m 内側に立てる）
          (sh.level === lowest ? blocked : upper).push([Math.min(...ts) - (sh.level === lowest ? 0.6 : 0.3), Math.max(...ts) + (sh.level === lowest ? 0.6 : 0.3)]);
        }
        for (const d of meta.doors) {
          if (d.level !== lowest || Math.abs(dOf(d.origin)) > 0.4) continue;
          blocked.push([tOf(d.origin) - d.width - 0.3, tOf(d.origin) + d.width + 0.3]);
        }
        let entT: number | null = null;
        if (ent && Math.abs(dOf(ent.pos)) < 0.5 && ent.outward.x * n.x + ent.outward.z * n.z > 0.7) {
          entT = tOf(ent.pos);
          // 戸の端から 1.8m は空ける（斜めから見ても、枝葉が戸に掛からない）
          blocked.push([entT - ent.width / 2 - 1.8, entT + ent.width / 2 + 1.8]);
        }
        const roadFace = n.dot(road) > 0.7;
        for (const [s0, s1] of subtractIntervals([0, len], blocked)) {
          if (s1 - s0 < 1.2) continue;
          for (let t = s0 + 0.6; t <= s1 - 0.6 + 1e-6; t += 0.3) {
            const q = at(t, offset);
            if (!inSite(q, 0.3) || onPaving(q, 0.35)) continue;
            // 真上に上の階・バルコニー・軒があるなら、その下に木が収まる高さ（3.4m 以上）があること
            const ceil = space.ceilingAt(q.x, q.z, 0.25);
            if (space.clearance(V(q.x, 1.2, q.z)) < TRUNK_CLEAR - 0.02 || ceil < 3.7) continue;
            // 玄関の戸の前（戸から道路までの帯）には植えない
            if (ent) {
              const e = q.clone().sub(V(ent.pos.x, 0, ent.pos.z));
              const out = e.dot(V(ent.outward.x, 0, ent.outward.z));
              const lat = Math.abs(e.dot(V(-ent.outward.z, 0, ent.outward.x)));
              if (out > -0.2 && lat < ent.width / 2 + 0.9) continue;
            }
            // 壁の大きさ（窓の無い範囲の長さ）。大きい壁ほど木が映える
            let score = Math.min(s1 - s0, 6) * 0.3;
            if (roadFace) score += 3;
            // 玄関脇（戸の端から 4m 以内）
            if (entT != null && Math.abs(t - entT) < ent!.width / 2 + 4) score += 3;
            else if (ent && q.distanceTo(V(ent.pos.x, 0, ent.pos.z)) < 4) score += 1.5;
            // 入隅（箱と箱のすき間）: この面の端が入隅で、そこから 1.6m 以内
            const concave = (k: number) => {
              const P0 = pl[(k - 1 + pl.length) % pl.length];
              const P1 = pl[k];
              const P2 = pl[(k + 1) % pl.length];
              return ((P1.x - P0.x) * (P2.y - P1.y) - (P1.y - P0.y) * (P2.x - P1.x)) * sgnA < -1e-6;
            };
            if ((t < 1.6 && concave(i)) || (len - t < 1.6 && concave((i + 1) % pl.length))) score += 1.5;
            // 上の階の窓の前は避ける
            if (upper.some(([w0, w1]) => t > w0 - 0.4 && t < w1 + 0.4)) score -= 2;
            // 建物の端へ寄せる（正面の中央を隠さない）
            const e = q.clone().sub(bc);
            const lat = Math.abs(e.x * -n.z + e.z * n.x);
            const half = Math.abs(n.x) > Math.abs(n.z) ? (b.max.z - b.min.z) / 2 : (b.max.x - b.min.x) / 2;
            score += 1.5 * Math.min(1, lat / Math.max(1, half));
            cands.push({ p: q, score, face: faceId, hMax: ceil - 0.3, front: roadFace || (!!ent && q.distanceTo(V(ent.pos.x, 0, ent.pos.z)) < 5) });
          }
        }
      }
    }
    const usedFaces = new Set<number>();
    /** いちばん点の高い候補を 1 本植える。すでに植えた木から 3.5m 以上離す。同じ面に 2 本目は減点（1 本ずつ別の面に） */
    const plantBest = (pool: Cand[], h: number): boolean => {
      let best: Cand | null = null;
      for (const c of pool) {
        if (plan.trees.some((t) => Math.hypot(t.x - c.p.x, t.z - c.p.z) < 3.5)) continue;
        const sc = c.score - (usedFaces.has(c.face) ? 2.5 : 0);
        if (!best || sc > best.score - (usedFaces.has(best.face) ? 2.5 : 0)) best = c;
      }
      if (!best) return false;
      cands.splice(cands.indexOf(best), 1);
      if (addTree(best.p, Math.min(h, best.hMax), kind, true)) usedFaces.add(best.face);
      return true;
    };
    // まず玄関脇・道路側の壁の前に 1 本（玄関と株立ちが 1 枚に入る）。玄関から 5m 以内に木がすでにあれば足さない
    const nearEnt = ent ? plan.trees.some((t) => Math.hypot(t.x - ent.pos.x, t.z - ent.pos.z) < 5) : plan.trees.length > 0;
    if (!nearEnt && plan.trees.length < 4) plantBest(cands.filter((c) => c.front), 4.2);
    // 全部で 3 本まで。1 本目（いちばん見せたい場所）を高く、2 本目からは少し低く
    while (plan.trees.length < 3 && plantBest(cands, plan.trees.length === 0 ? 4.2 : 3.4 + ((plan.trees.length * 37) % 5) * 0.1));
  }

  // 手で置いた外構の物: 木・低木は植栽と同じ作りで（位置はそのまま）、ほかは物の 3D。車は平面図にも
  for (const it of planExt?.items ?? []) {
    const p = V(it.x / 1000, 0, it.y / 1000);
    // 中庭の中に置いたものは、中庭の木・低木として（枝・葉を中庭の内側に収める）
    const court = roomAt(p);
    const clip = fitOn && court && isCourtRoom(court) ? court.poly : undefined;
    if (it.kind === 'tree') {
      addTree(p, Math.min(7, Math.max(1.8, it.h ?? 3.6)), kind, true, clip, true);
      continue;
    }
    if (it.kind === 'shrub') {
      shrub(p, 0.6, true, clip);
      continue;
    }
    const fp = exteriorFootprint(it);
    const hw = Math.hypot(fp.w, fp.d) / 2;
    buildExteriorObject(propAt(p, p, 0, 3, hw), it);
    if (it.kind === 'car') plan.cars.push({ x: p.x, z: p.z, dirX: Math.cos((it.rot * Math.PI) / 180), dirZ: Math.sin((it.rot * Math.PI) / 180) });
    else plan.items.push({ kind: it.kind, x: p.x, z: p.z, rot: it.rot, w: fp.w, d: fp.d });
  }

  // ---- 植栽の形を作る（塀・舗装が全部決まってから）----
  const fit = !(globalThis as { __NO_PLANT_FIT?: boolean }).__NO_PLANT_FIT;
  /** 葉を 1 枚ずつ形で作る（plants3d.ts）。軽い表示では、これまでどおり札 */
  const real = focusOn('realPlants') && !opts.light;
  /** 植栽ごとの乱数（位置で決める。ほかの木を足し引きしても、この木の形は変わらない） */
  const rndAt = (q: THREE.Vector3) => mulberry32((Math.round(q.x * 100) * 73856093) ^ (Math.round(q.z * 100) * 19349663) ^ 0x5bd1e995);
  /**
   * 葉のカードを 1 枚置く。建物・塀に当たるなら、離れる向きへ寄せる。それでも当たるなら置かない。
   * カードは向きがばらばらの正方形なので、中心から対角線の半分（一辺 × 0.71）まで届く
   */
  const leafCard = (out: MeshBuilder, key: string, q: THREE.Vector3, size: number, rot: THREE.Euler, clip?: THREE.Vector2[], out3?: THREE.Vector3): boolean => {
    if (clip) {
      if (!insideInset(q, clip, 0.15 + size * 0.45)) return false;
    } else if (fit) {
      const need = size * 0.71 + 0.04;
      const c = space.clearance(q);
      if (c < need) {
        q = q.clone().addScaledVector(space.away(q), need - c + 0.02);
        if (space.clearance(q) < need) return false;
      }
    }
    if (real) {
      // 札 1 枚の代わりに、同じ範囲に収まる葉のまとまり（根もとの株から外へ向く）
      const r = mulberry32((Math.round(q.x * 1000) * 73856093) ^ (Math.round(q.y * 1000) * 83492791) ^ (Math.round(q.z * 1000) * 19349663));
      const dir = out3 ?? V(Math.sin(rot.y), 0.7, Math.cos(rot.y));
      if (key === 'l.leafSpray') leafSpray(out, 'l.leafTree', q, size, dir, r, SPRAY.airy, 0.4 + r() * 1.3);
      else leafSpray(out, 'l.leafTree', q, size, dir, r, SPRAY.dense, 0.8 + r() * 1.4);
    } else out.card(key, q, size, rot);
    return true;
  };
  /** 低木・下草・景石を置ける足もとか（建物・塀に当たらない、敷地の中、舗装の上でない） */
  const footOk = (q: THREE.Vector3, r: number, clip?: THREE.Vector2[], pit?: Pit): boolean => {
    if (clip) return insideInset(q, clip, r + 0.1);
    if (space.clearance(V(q.x, 0.15, q.z)) < r + 0.03 || !inSite(q, r)) return false;
    // 植え枡のある木は、枡の中（舗装を切り欠いた所）だけ
    return pit ? pit.has(q, r + 0.04) : !onPaving(q, r);
  };
  /** 植え枡: 舗装（駐車場・アプローチ）の上に立つ木の足もと。舗装を四角く切り欠いて、土と下草にする */
  type Pit = { pts: THREE.Vector3[]; has: (q: THREE.Vector3, r: number) => boolean };
  /**
   * 木の足もとが地盤の高さの舗装（駐車場・アプローチ。デッキは除く）なら、植え枡の形を返す。
   * 幹のまわり 1.6m 角まで。壁・ポーチ・塀・敷地の際に当たらない、いちばん広い四角（辺は敷地の縦横に平行）
   */
  const pitOf = (p: THREE.Vector3): Pit | null => {
    if ((globalThis as { __NO_PLANT_PIT?: boolean }).__NO_PLANT_PIT || !fit) return null;
    const paved = plan.paving.some((pv) => pv.key !== 'l.deck' && insideInset(p, pv.pts.map((q) => new THREE.Vector2(q.x, q.z)), 0));
    if (!paved) return null;
    const bad = (x: number, z: number) => {
      const q = V(x, 0.15, z);
      return space.clearance(q) < 0.015 || !inSite(q, 0.02);
    };
    // 0.2m の格子で空きを調べ、幹を含むいちばん広い四角を取る
    const N = 4;
    const STEP = 0.2;
    const free: boolean[][] = [];
    for (let i = -N; i <= N; i++) {
      const row: boolean[] = [];
      for (let j = -N; j <= N; j++) row.push(!bad(p.x + i * STEP, p.z + j * STEP));
      free.push(row);
    }
    let best: { i0: number; i1: number; j0: number; j1: number; area: number } | null = null;
    for (let i0 = -N; i0 <= -1; i0++)
      for (let i1 = 1; i1 <= N; i1++)
        for (let j0 = -N; j0 <= -1; j0++)
          for (let j1 = 1; j1 <= N; j1++) {
            const area = (i1 - i0) * (j1 - j0);
            if (best && area <= best.area) continue;
            let ok = true;
            for (let i = i0; i <= i1 && ok; i++) for (let j = j0; j <= j1 && ok; j++) ok = free[i + N][j + N];
            if (ok) best = { i0, i1, j0, j1, area };
          }
    // 幅・奥行きとも 0.8m 以上取れなければ、枡にしない（半端な切り欠きは作らない）
    if (!best || best.i1 - best.i0 < 4 || best.j1 - best.j0 < 4) return null;
    let x0 = p.x + best.i0 * STEP;
    let x1 = p.x + best.i1 * STEP;
    let z0 = p.z + best.j0 * STEP;
    let z1 = p.z + best.j1 * STEP;
    // 格子の半端（壁の面までの残り）を、当たらない所まで広げる
    for (const e of [0.15, 0.1, 0.05]) {
      if (x0 > p.x - N * STEP && !bad(x0 - e, z0) && !bad(x0 - e, z1) && !bad(x0 - e, p.z)) x0 -= e;
      if (x1 < p.x + N * STEP && !bad(x1 + e, z0) && !bad(x1 + e, z1) && !bad(x1 + e, p.z)) x1 += e;
      if (z0 > p.z - N * STEP && !bad(x0, z0 - e) && !bad(x1, z0 - e) && !bad(p.x, z0 - e)) z0 -= e;
      if (z1 < p.z + N * STEP && !bad(x0, z1 + e) && !bad(x1, z1 + e) && !bad(p.x, z1 + e)) z1 += e;
    }
    return {
      pts: [V(x0, 0.03, z0), V(x1, 0.03, z0), V(x1, 0.03, z1), V(x0, 0.03, z1)],
      has: (q, r) => q.x >= x0 + r && q.x <= x1 - r && q.z >= z0 + r && q.z <= z1 - r,
    };
  };
  /** 景石 1 個: 角のある低い石。下 1/4 を地面に埋める。a・c = 差し渡し、h = 地面からの高さ */
  const rock = (out: MeshBuilder, c: THREE.Vector3, a: number, d: number, h: number, yaw: number, seed: number) => {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      // 同じ頂点には同じゆらぎ（面がつながったまま、でこぼこになる）
      const k = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed) * 43758.5453;
      const j = 0.82 + (k - Math.floor(k)) * 0.36;
      pos.setXYZ(i, x * j, Math.max(-0.33, y * j), z * j);
    }
    geo.computeVertexNormals();
    const m = new THREE.Matrix4().compose(c.clone().setY(c.y), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(a / 2, h, d / 2));
    out.addGeometry('l.rock', geo, m);
    geo.dispose();
  };
  /** 下草のかたまり（高さ 0.2〜0.4m の低い葉） */
  const undergrowth = (out: MeshBuilder, p: THREE.Vector3, s: number, rnd: () => number, clip?: THREE.Vector2[]) => {
    if (real) {
      for (let i = 0; i < 3; i++) {
        const q = p.clone().add(V((rnd() - 0.5) * s * 0.9, 0, (rnd() - 0.5) * s * 0.9));
        const need = s * 0.95;
        if (clip ? insideInset(q, clip, need) : space.clearance(V(q.x, 0.15, q.z)) > need) grassTuft(out, 'l.leafGrass', q.setY(0), s * (0.8 + rnd() * 0.3), rnd);
      }
      return;
    }
    for (let i = 0; i < 6; i++) {
      const off = V((rnd() - 0.5) * s * 1.5, s * (0.3 + rnd() * 0.45), (rnd() - 0.5) * s * 1.5);
      leafCard(out, 'l.leafCardDark', p.clone().setY(0).add(off), s * (0.95 + rnd() * 0.45), new THREE.Euler((rnd() - 0.5) * 1.2, rnd() * Math.PI, (rnd() - 0.5) * 1.2), clip);
    }
  };
  /**
   * 木の足もと（御社の決まり: 株立ちの足もとに、必ず景石 3〜5 個と下草。木だけを地面から生やさない）。
   * 景石は大 1・中 1〜2・小 1〜2 を、根もとから 0.35〜0.95m に。下草は石の間に 3〜4 かたまり
   */
  const foot = (out: MeshBuilder, p: THREE.Vector3, rnd: () => number, clip?: THREE.Vector2[]): number => {
    const pit = clip ? null : pitOf(p);
    if (pit) out.polygon('l.lawn', pit.pts, V(0, 1, 0), V(1, 0, 0), V(0, 0, 1));
    const a0 = rnd() * Math.PI * 2;
    const nRock = 3 + Math.floor(rnd() * 3);
    let placed = 0;
    for (let i = 0; i < nRock; i++) {
      // 差し渡し: 1 個目が大きい（0.55〜0.7）、あとは 0.3〜0.5。植え枡の中は、枡に納まるよう少し小さく
      const w = (i === 0 ? 0.55 + rnd() * 0.15 : 0.3 + rnd() * 0.2) * (pit ? 0.8 : 1);
      const d = w * (0.65 + rnd() * 0.25);
      const h = Math.min(0.4, Math.max(0.2, w * (0.5 + rnd() * 0.2)));
      for (let k = 0; k < 5; k++) {
        const az = a0 + ((i + k * 0.37) / nRock) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
        const dist = ((i === 0 ? 0.45 : 0.5) + rnd() * 0.45) * (pit ? 0.7 - k * 0.06 : 1);
        const q = V(p.x + Math.cos(az) * dist, 0, p.z + Math.sin(az) * dist);
        if (!footOk(q, w / 2, clip, pit ?? undefined)) continue;
        rock(out, q, w, d, h, rnd() * Math.PI, Math.round(q.x * 31 + q.z * 17));
        placed++;
        break;
      }
    }
    const nGrass = 3 + Math.floor(rnd() * 2);
    for (let i = 0; i < nGrass; i++) {
      for (let k = 0; k < 4; k++) {
        const az = a0 + 0.6 + ((i + k * 0.41) / nGrass) * Math.PI * 2 + (rnd() - 0.5) * 0.6;
        const dist = 0.3 + rnd() * 0.6;
        const q = V(p.x + Math.cos(az) * dist, 0, p.z + Math.sin(az) * dist);
        const s = 0.22 + rnd() * 0.1;
        if (!footOk(q, s * 0.6, clip, pit ?? undefined)) continue;
        undergrowth(out, q, s, rnd, clip);
        break;
      }
    }
    return placed;
  };
  /** 低木 1 つ: 葉カードの小さな塊 */
  const growShrub = (p: THREE.Vector3, s: number, clip?: THREE.Vector2[]): PlantPart => {
    const out = new MeshBuilder();
    const rnd = rndAt(p);
    // 茂みが壁・塀に当たらない大きさに（当たるなら小さくする）
    const fitS = Math.min(s * 1.5, (clip ? 1e3 : Math.max(0, space.clearance(V(p.x, 0.3, p.z)) - 0.03)) * 1.7);
    if (real && !clip && fitS > 0.2) {
      bush(out, 'l.leafLow', p.clone().setY(0), fitS, rnd);
      return { kind: 'shrub', x: p.x, z: p.z, r: s * 0.95, top: s * 1.6, mb: out };
    }
    for (let i = 0; i < 7; i++) {
      const off = V((rnd() - 0.5) * s * 1.4, s * (0.35 + rnd() * 0.5), (rnd() - 0.5) * s * 1.4);
      leafCard(out, 'l.leafCardDark', p.clone().setY(0).add(off), s * (1.0 + rnd() * 0.5), new THREE.Euler(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI), clip);
    }
    return { kind: 'shrub', x: p.x, z: p.z, r: s * 0.95, top: s * 1.6, mb: out };
  };
  /**
   * 木 1 本: 株立ち（アオダモ・ヤマボウシ風）。幹 → 枝 → 小枝の分岐構造に、枝先だけ葉を付けて軽やかな樹冠にする。
   * 枝は、先が建物・軒・塀に当たるなら、離れる向きへ曲げて短くする（壁ぎわの木が、壁と反対の側へ枝を張るのと同じ）。
   * 曲げても入らない枝は出さない。中庭の木（clip）は、中庭の内側に入る枝・葉だけを出す
   */
  const growTree = ({ p, h, kind, clip }: TreeJob): PlantPart => {
    const out = new MeshBuilder();
    const rnd = rndAt(p);
    const airy = kind !== 'japanese';
    const leafKey = airy ? 'l.leafSpray' : 'l.leafCardDark';
    const up = V(0, 1, 0);
    let top = 0;
    let spread = 0.3;
    const turn = (d: THREE.Vector3, minA: number, maxA: number) => {
      // d を、ランダムな直交軸まわりに minA〜maxA 回し、少し上向きに寄せる
      const ax = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.95 ? up : V(1, 0, 0)).normalize();
      ax.applyAxisAngle(d, rnd() * Math.PI * 2);
      const o = d.clone().applyAxisAngle(ax, minA + rnd() * (maxA - minA));
      return o.lerp(up, 0.15).normalize();
    };
    const leaves = (a: THREE.Vector3, b: THREE.Vector3, sz: number) => {
      // 枝先の葉カード。株立ち（modern・natural）は 2 枚: 枝ぶりが透けて見える軽い樹冠
      // （御社スタッフの外観パースの木は、葉の少ない細い株立ち。葉が多いと緑の塊になって、幹と枝が隠れる）
      const n = airy ? 2 : 4;
      for (let i = 0; i < n; i++) {
        const q = a.clone().lerp(b, 0.35 + 0.65 * rnd()).add(V((rnd() - 0.5) * 0.12, (rnd() - 0.5) * 0.08, (rnd() - 0.5) * 0.12));
        const size = sz * (0.75 + rnd() * 0.5);
        const rot = new THREE.Euler((rnd() - 0.5) * 1.6, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.6);
        if (leafCard(out, leafKey, q, size, rot, clip, b.clone().sub(a))) {
          top = Math.max(top, q.y + size * 0.5);
          spread = Math.max(spread, Math.hypot(q.x - p.x, q.z - p.z) + size * 0.5);
        }
      }
    };
    const leafSize = Math.max(0.34, h * (airy ? 0.1 : 0.125));
    /** 枝（太さ r）が a → e に入るか */
    const branchOk = (a: THREE.Vector3, e: THREE.Vector3, r: number) => {
      if (clip) return insideInset(e, clip, 0.15);
      if (!fit) return true;
      return space.clearance(e) >= r + 0.1 && space.clearance(a.clone().lerp(e, 0.5)) >= r + 0.06;
    };
    const grow = (a: THREE.Vector3, dir0: THREE.Vector3, len0: number, r: number, level: number) => {
      let dir = dir0;
      let len = len0;
      let b: THREE.Vector3 | null = null;
      for (let k = 0; k < 4; k++) {
        const e = a.clone().addScaledVector(dir, len);
        if (branchOk(a, e, r)) {
          b = e;
          break;
        }
        // 中庭は、入らない枝を出さない（これまでどおり）
        if (clip) break;
        const aw = space.away(e);
        // 離れる向きへ曲げる（真上がふさがっている所では向きが決まらないので、短くするだけ）
        if (aw.lengthSq() > 0) dir = dir.clone().addScaledVector(aw, 0.45 + 0.35 * k).normalize();
        len *= aw.lengthSq() > 0 ? 0.88 : 0.7;
      }
      if (!b) return;
      out.tube('l.trunk', a, b, r, r * 0.72);
      top = Math.max(top, b.y);
      spread = Math.max(spread, Math.hypot(b.x - p.x, b.z - p.z));
      if (level >= 3) {
        leaves(a, b, leafSize);
        return;
      }
      // 株立ちは、枝数を絞って（幹から 2 本・その先も 2 本・小枝は 1 本）長く伸ばす: 枝の間に空が透ける
      const nChild = airy ? (level <= 1 ? 2 : 1) : level === 0 ? 3 : 2;
      for (let i = 0; i < nChild; i++) {
        const t = (airy ? 0.42 : 0.5) + ((airy ? 0.5 : 0.45) * (i + rnd() * 0.6)) / nChild;
        grow(a.clone().lerp(b, t), turn(dir, airy ? 0.38 : 0.45, airy ? 0.75 : 0.85), len * ((airy ? 0.58 : 0.5) + rnd() * 0.15), r * 0.55, level + 1);
      }
      // 先端の延長
      grow(b, turn(dir, 0.05, 0.25), len * ((airy ? 0.6 : 0.55) + rnd() * 0.1), r * 0.7, level + 1);
      if (level >= 2) leaves(a, b, leafSize * 0.9);
    };
    const stems = kind === 'modern' ? 4 : kind === 'natural' ? 3 : 1;
    for (let i = 0; i < stems; i++) {
      const az = (i / stems) * Math.PI * 2 + rnd() * 0.8;
      const lean = stems > 1 ? 0.14 + rnd() * 0.16 : 0.04;
      const d0 = V(Math.cos(az) * lean, 1, Math.sin(az) * lean).normalize();
      const base = p.clone().setY(0).add(V(Math.cos(az) * 0.06, 0, Math.sin(az) * 0.06));
      const r0 = (stems > 1 ? 0.032 : 0.08) * (h / 4);
      grow(base, d0, h * (0.42 + rnd() * 0.08), r0, 0);
    }
    if (!(globalThis as { __NO_PLANT_FOOT?: boolean }).__NO_PLANT_FOOT) foot(out, p, rnd, clip);
    return { kind: 'tree', x: p.x, z: p.z, r: Math.max(spread, 1.0), top: Math.max(top, 1), mb: out };
  };
  /**
   * 平面図の木の記号（樹冠の円）。壁・塀にかぶらない大きさと位置にする。
   * 壁ぎわの木は、3D でも枝を壁と反対の側へ張る。記号も、中心を壁から離れる向きへ寄せ（幹が記号の中に残る所まで）、
   * それでも壁に届くなら半径を小さくする。輪郭はゆらぐ（最大 11%）ので、その分も見る
   */
  const symbolOf = (t: { x: number; z: number; r: number }, clip?: THREE.Vector2[]): { x: number; z: number; r: number } | undefined => {
    const K = 1.12;
    const GAP = 0.04;
    if (clip) {
      // 中庭の木: 中庭の壁の面まで
      const n = nearestOnPolygon(t.x, t.z, clip);
      const d = (n.inside ? n.d : 0) - 0.11;
      return d >= t.r * K + GAP ? undefined : { x: t.x, z: t.z, r: Math.max(0.25, (d - GAP) / K) };
    }
    const c = V(t.x, 1.2, t.z);
    let d = space.clearance(c);
    if (d >= t.r * K + GAP) return undefined;
    let moved = 0;
    for (let k = 0; k < 4; k++) {
      const step = Math.min(t.r * K + GAP - d, t.r * 0.5 - moved);
      if (step < 0.01) break;
      const aw = space.away(c);
      if (aw.lengthSq() === 0) break;
      c.addScaledVector(aw, step);
      moved += step;
      d = space.clearance(c);
    }
    return { x: c.x, z: c.z, r: Math.min(t.r, Math.max(0.25, (d - GAP) / K)) };
  };
  for (const job of treeJobs) {
    const part = growTree(job);
    // 形が何も出来なかった木（手で、部屋の中に置いた木など）は、3D にも平面図にも出さない
    if (fitOn && part.mb.isEmpty()) {
      const i = plan.trees.indexOf(job.mark);
      if (i >= 0) plan.trees.splice(i, 1);
      continue;
    }
    plants.push(part);
  }
  for (const job of shrubJobs) plants.push(growShrub(job.p, job.s, job.clip));
  // 図面の土間（テラス）の上に描かれた植栽は、土間の高さから生やす
  for (const pl of steps.length ? plants : []) {
    const y = stepTopAt(steps, pl.x, pl.z);
    if (y <= 0.02) continue;
    pl.mb.shiftY(y);
    pl.top += y;
  }
  // 外観のカメラ・夜の照明が見る木（根もとと枝張り）は今までどおり。平面図の記号だけ、壁にかぶらない形を足す
  const siteTrees = plan.trees.map((t) => ({ x: t.x, z: t.z, r: t.r }));
  if (fitOn)
    for (const job of treeJobs) {
      const sym = symbolOf(job.mark, job.clip);
      if (sym) job.mark.sym = sym;
    }

  // 傾斜地: 平らに配置した外構を地形に載せ、地面・道路・擁壁を作り直す
  let tl: ReturnType<typeof buildTerrainLandscape> | null = null;
  if (terrain && levelsIn) {
    for (const k of ['l.ground', 'l.far', 'l.road', 'l.curb', 'l.approach']) mb.drop(k);
    const ext = poly && poly.length >= 3
      ? { minX: Math.min(...poly.map((q) => q.x)) * 1000, minY: Math.min(...poly.map((q) => q.z)) * 1000, maxX: Math.max(...poly.map((q) => q.x)) * 1000, maxY: Math.max(...poly.map((q) => q.z)) * 1000 }
      : { minX: min.x * 1000, minY: min.y * 1000, maxX: max.x * 1000, maxY: max.y * 1000 };
    const roadWidths: Partial<Record<PlanSide, number>> = {};
    for (const sd of roadSides) roadWidths[sd] = sd === roadSide ? roadW : clampW(siteData?.roads.find((r) => r.side === sd)?.widthMm, roadW);
    const approachRect = ent ? rectOfPts([toWorld(entAlong - 0.65, frontEdge, 0), toWorld(entAlong + 0.65, siteEdge, 0)]) : null;
    const parkingRect = rectOfPts([toWorld(parkA[0], pd0, 0), toWorld(parkA[1], pd1, 0)]);
    // 図面から立てた段があれば、アプローチは段の足元から（足元の高さのまま道路の側へ、道路との差は際の階段で）
    const sp = meta.stepPlan;
    const feet = (sp?.feet ?? []).filter((q) => q.for === 'door');
    const fromSteps = feet.length ? stepApproach(feet, road, toWorld, siteEdge, steps, groundPolys, parkingRect) : null;
    const terrainMb = new MeshBuilder();
    tl = buildTerrainLandscape(
      {
        terrain,
        retain: levelsIn.retaining ?? 'rc',
        approachKind: levelsIn.approach ?? 'steps',
        parkingAtRoad: parkingAtRoadOf(levelsIn, ext, roadSide),
        ext,
        min,
        max,
        poly: poly && poly.length >= 3 ? poly : null,
        bbox: b,
        roadSide,
        roadSides,
        roadWidths,
        approach: fromSteps ? fromSteps.rect : approachRect,
        parking: parkingRect,
        glRects,
        ...(sp ? { steps: { digs: sp.digs.map((q) => ({ r: mmRect(q.r), y: q.y / 1000 })), landings: sp.feet.map((q) => ({ r: mmRect(q.landing), y: q.y / 1000 })), under: (x: number, z: number) => steps.some((s) => inPoly(x, z, s.poly)), rects: steps.map((s) => rectOfPts(s.poly.map((q) => V(q.x, 0, q.z)))) }, approachY: fromSteps?.y ?? 0 } : {}),
        basement: bsm?.zones(min, max),
      },
      terrainMb,
      walls,
    );
    const H = tl.height;
    mb.offsetY(H);
    for (const pr of props) {
      pr.mb.offsetY(H);
      const c = pr.box.getCenter(new THREE.Vector3());
      pr.box.translate(V(0, H(c.x, c.z), 0));
    }
    for (const pl of plants) {
      // 土間の上の植栽は、土間の高さに置いてある
      if (sp && stepTopAt(steps, pl.x, pl.z) > 0.02) continue;
      pl.mb.offsetY(H);
      pl.top += H(pl.x, pl.z);
    }
    mb.merge(terrainMb);
    for (const f of fences) {
      const dy = H((f.a.x + f.b.x) / 2, (f.a.z + f.b.z) / 2);
      f.a.y += dy;
      f.b.y += dy;
      f.top += dy;
    }
    parking.center.y = tl.parkingY;
    roadCenter.y = tl.roadY;
  }

  // 想定の街並み（両隣・裏・道路の向かいに、住宅地らしい区画を並べる。town.ts）
  const sgnR = road.x + road.z;
  const sideA0: PlanSide = road.x !== 0 ? 'top' : 'left';
  const sideA1: PlanSide = road.x !== 0 ? 'bottom' : 'right';
  const sideBack: PlanSide = road.x > 0 ? 'left' : road.x < 0 ? 'right' : road.z > 0 ? 'top' : 'bottom';
  /** 主の道路のほかに道路が接する面（角地・二方道路）の、その道路の幅。接していなければ undefined */
  const sideRoadW = (sd: PlanSide) => (sd !== roadSide && roadSides.has(sd) ? clampW(siteData?.roads.find((r) => r.side === sd)?.widthMm, roadW) : undefined);
  const frame = {
    a0: alongMin,
    a1: alongMax,
    depth: road.x !== 0 ? max.x - min.x : max.y - min.y,
    roadW,
    roadY,
    curb: 0.2,
    levelLeft: nbY(sideA0),
    levelRight: nbY(sideA1),
    levelBack: nbY(sideBack),
    roadLeft: sideRoadW(sideA0),
    roadRight: sideRoadW(sideA1),
    roadBack: sideRoadW(sideBack),
    light: opts.light,
  };
  // 傾斜地の街並みは、敷地の外の地面に載せる高さでも変わるので、使い回さない
  const townKey = tl ? undefined : partsKey([frame, road, siteEdge]);
  const townSame = !!townKey && townKey === opts.keptTown;
  const town: Town = opts.town === false || townSame ? { lots: [], roads: new MeshBuilder() } : buildTown({ ...frame, toWorld: (a, q, y) => toWorld(a, siteEdge - sgnR * q, y) });
  // 傾斜地: 街並みを外の地面に載せる（区画の地面・道は頂点ごと、家は区画の中心の高さに）
  if (tl) {
    const outer = tl.outer;
    for (const lot of town.lots) {
      lot.flat.offsetY(outer);
      // 家・塀は区画のいちばん低い角の高さに（宙に浮かせない。坂の上の側は少し埋まる）
      const bx = lot.box;
      const dy = Math.min(outer(bx.min.x, bx.min.z), outer(bx.max.x, bx.min.z), outer(bx.min.x, bx.max.z), outer(bx.max.x, bx.max.z));
      lot.mb.shiftY(dy);
      lot.box.translate(V(0, dy, 0));
      lot.solid?.translate(V(0, dy, 0));
      for (const t of lot.trees) {
        t.lo += dy;
        t.hi += dy;
      }
    }
    town.roads.offsetY(outer);
  }

  // これまでどおりの束（mb = 外構の全部、trees = 植栽の全部）と、切断表示で出し入れする単位（parts）の両方を返す。
  // 束は、求められたときに作る（3D の画面は parts だけを使う）
  let all: MeshBuilder | undefined;
  let trees: MeshBuilder | undefined;
  const joined = (list: MeshBuilder[]) => {
    const out = new MeshBuilder();
    for (const m of list) out.merge(m);
    return out;
  };
  return {
    get mb() {
      return (all ??= joined([mb, ...props.map((p) => p.mb)]));
    },
    parts: { base: mb, props, plants },
    walls,
    get trees() {
      return (trees ??= joined(plants.map((p) => p.mb)));
    },
    town,
    townKey,
    townSame,
    terrain: !!tl,
    site: { min, max, roadDir: road, roadCenter, parking, fences, trees: siteTrees, ...(siteCars.length ? { cars: siteCars } : {}), ...(tl ? { groundAt: tl.height } : {}) },
    plan,
  };
}

const mmRect = (r: { minX: number; minY: number; maxX: number; maxY: number }): Rect => ({ x0: r.minX / 1000, z0: r.minY / 1000, x1: r.maxX / 1000, z1: r.maxY / 1000 });

/**
 * 傾斜地の、図面の段の足元から道路の際までの通路（幅 1.3m の帯）と、その高さ。段が両側にあれば短い方。
 * 足元がもう道路の際なら rect = null。建物・ほかの段を横切る帯しか取れないときも敷かない
 */
function stepApproach(feet: StepFoot[], road: THREE.Vector3, toWorld: (a: number, d: number, y: number) => THREE.Vector3, siteEdge: number, steps: StepSolid[], house: { x: number; z: number }[][], parking: Rect): { rect: Rect | null; y: number } {
  if (feet.some((f) => f.atRoad)) return { rect: null, y: 0 };
  const sg = road.x + road.z;
  const alongX = road.x === 0;
  const c = feet.flatMap((f) => {
    const l = mmRect(f.landing);
    const [a0, a1, d0, d1] = alongX ? [l.x0, l.x1, l.z0, l.z1] : [l.z0, l.z1, l.x0, l.x1];
    const start = sg > 0 ? d1 : d0;
    const len = (siteEdge - start) * sg;
    const half = Math.min(0.65, (a1 - a0) / 2);
    const m = (a0 + a1) / 2;
    if (len < 0.05) return [];
    const p = [toWorld(m - half, start, 0), toWorld(m + half, siteEdge, 0)];
    const rect: Rect = { x0: Math.min(p[0].x, p[1].x), x1: Math.max(p[0].x, p[1].x), z0: Math.min(p[0].z, p[1].z), z1: Math.max(p[0].z, p[1].z) };
    let hit = 0;
    for (let i = 0; i <= 12; i++)
      for (const s of [-0.9, 0, 0.9]) {
        const q = toWorld(m + half * s, start + sg * (0.05 + ((len - 0.1) * i) / 12), 0);
        if (house.some((pl) => inPoly(q.x, q.z, pl)) || steps.some((t) => inPoly(q.x, q.z, t.poly))) return [];
        if (q.x > parking.x0 && q.x < parking.x1 && q.z > parking.z0 && q.z < parking.z1) hit++;
      }
    return [{ rect, y: f.y / 1000, score: len + hit * 0.5 }];
  });
  const best = c.sort((p, q) => p.score - q.score)[0];
  return best ?? { rect: null, y: 0 };
}

/** 多角形（x・z）の面積 */
function polygonArea(pts: THREE.Vector3[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}

/** 多角形（x・z）を、軸に平行な四角 [x0, x1] × [z0, z1] で切り取る */
export function clipPolygonRect(pts: THREE.Vector3[], x0: number, x1: number, z0: number, z1: number): THREE.Vector3[] {
  let out = pts.map((p) => p.clone());
  const inside: ((p: THREE.Vector3) => number)[] = [(p) => p.x - x0, (p) => x1 - p.x, (p) => p.z - z0, (p) => z1 - p.z];
  for (const d of inside) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const a = src[i];
      const c = src[(i + 1) % src.length];
      const da = d(a);
      const dc = d(c);
      if (da >= 0) out.push(a);
      if (da >= 0 !== dc >= 0) out.push(a.clone().lerp(c, da / (da - dc)));
    }
    if (out.length < 3) return [];
  }
  return out;
}

/** 線分（x・z）を、軸に平行な四角で切り取る。四角の外なら null */
export function clipSegmentRect(a: THREE.Vector3, c: THREE.Vector3, x0: number, x1: number, z0: number, z1: number): [THREE.Vector3, THREE.Vector3] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = c.x - a.x;
  const dz = c.z - a.z;
  for (const [p, q] of [
    [-dx, a.x - x0],
    [dx, x1 - a.x],
    [-dz, a.z - z0],
    [dz, z1 - a.z],
  ]) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
  }
  if (t0 > t1) return null;
  return [a.clone().lerp(c, t0), a.clone().lerp(c, t1)];
}
