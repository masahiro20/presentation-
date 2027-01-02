/**
 * 解析結果（壁片・開口・文字）から建物モデルを組み立てる
 */
import { closeExteriorGaps } from './wallGaps';
import { moreFloorTitles, oneSheetPerFloor } from './floorSheets';
import { openShortRooms, type LabeledRoom, type ShortGap } from './areaFit';
import { splitRegionByAreas, type AreaAnchor } from './areaSplit';
import { crossesWall, jointsContinue, largestBeyond, paintBarrier, splitByBarrier, stepPieces } from './floorEdges';
import { titleBlockKind, PAGE_KIND_LABEL } from './pageMap';
import { ensureGarageShutters, fitShuttersToPosts, fitGarageShutterWalls, keepOneBasementGarageEntrance } from './garageShutter';
import { applyDoorLeaves, foldFronts, hasCrossTick, hasOutsetSlider, quarterArcs } from './doorLeaves';
import { moveDoorsOffStairs, ensureOpenings, relocateAutoShutters } from './ensureOpenings';
import { chooseEntrance } from './entranceChoice';
import { readFloorHeightNotes } from './heightNotes';
import { applyCeilingNotes, assignLdkRoles, reconcileBeforeFurniture, reconcileTatami } from './tatamiCheck';
import { extendWallsAlongFills } from './wallFillExtend';
import { cutWeakWallsThroughNames } from './nameCrossWalls';
import { cutWeakSpans, linelessSpans, PATTERN_CROSS_MIN, isTiledBox, patternCrossings, tileGridAcross } from './weakWallLines';
import { splitRegionByTatami, type WallEnd } from './tatamiSplit';
import { dropStairNamePart, dropStrayNameParts, fixRoomReadings, voidInsideStairs } from './roomReadingFixes';
import { findRoomPiece } from './roomPieces';
import { shaftBox } from './shaftBox';
import { cutPlanBridge } from './planBridge';
import { dashedSwings } from './dashedSwings';
import { addFramedPanes, findFramedPanes } from './framedPanes';
import { splitWallsByExposure } from './exposureSplit';
import { alignSkewOutline } from './skewOutline';
import { chainEnds, onChain, skewChains, skewSnapOff, snapSkewLine } from './skewSnap';
import { bandsAtMarks } from './markBands';
import { areDiagonalsOf, crossInWalls, innerCross, dashDiagonals } from './dashDiagonals';
import { loosePenalty, markCut, wallRunBeyond } from './splitChoice';
import { futurePartitions } from './futurePartition';
import { slideFronts } from './slideFronts';
import { hasTickLeaf } from './tickLeaves';
import { detectPassMarks, markedSpan, marksCrossing, soleMarkAt, type PassMark } from './passMarks';
import { restBeyondClosetFront } from './closetFront';
import { longestSpan, sillBandSpan } from './sillBand';
import { cellsOutsideRails, type Rail } from './voidRails';
import { absorbStairRing, carveStairRegion, openQuarterOf, splitRegionAtNeck, stairlessRooms, stairPartsInOtherRegions } from './stairRooms';
import { findBalconyRails } from './balconyRails';
import { doorlessInferredPorches, findBalconyGaps, looksLikeTreeCourt, markCourtWallsContinuingUp, refineBalconyEdges } from './outdoorZones';
import { matchStairs, overhangArea, stairIoU, wallFitRatio } from '../core/floorAlign';
import { readSashMark, type SashMark } from './windowMarks';
import { glazeBalconySlides } from './elevationWindows';
import { applySashTags } from './sashTags';
import { markWindowEvidence, settleWindowHeights } from './windowHeights';
import { isWoodFillColor, joineryRectOf, readJoineryFills, type JoineryFill } from './joineryFills';
import { readWallTvs } from './wallTv';
import { readCounterSymbols, readKitchenettes } from './counterSymbols';
import { readShelfMarks } from './shelfMarks';
import { notedTrees } from './treeSymbols';
import { readCeilingMarks } from './ceilingMarks';
import { readNicheMarks } from './nicheMarks';
import { ceilingsFromFloor, floorCeilingOf } from './ceilingLevels';
import { readPillowBeds } from './pillowBeds';
import { readXBoxes } from './xBoxes';
import { applySymbolLabels } from './symbolLabels';
import { applyThinSpans, classifyThinWalls, restoreTrimmedIntoVoid, trimmedSpansInOneRoom } from './thinLines';
import { defaultFloor1, defaultStorey, windowsByHouseStandard } from './houseStandard';
import { OUTDOOR_TYPES, excludedFromFloorArea, isExteriorWorks, type BuildingModel, type Floor, type FurnitureKind, type Opening, type PlanSide, type Room, type RoomType, type Stair, type Vec2, type Wall, type WindowStyle, type GarageKind, floorOffsetByName, type VoidGuard, type FloorFinish, type FloorAlignCheck } from '../core/types';
import { bboxGap, bboxOf, distPointSegment, pointInPolygon, polygonArea, polygonCentroid, type BBox } from '../core/geometry';
import { effectiveStepCount, isCornerL, mouthSpan, stairFootprint, stairLayout } from '../core/stairs';
import { moveCut, moveMidLevel } from '../core/midLevels';
import { cutRoom } from '../core/skipFloor';
import { stairMouthBlock } from '../core/stairCheck';
import { smoothArcWalls } from '../core/arcWalls';
import type { PageVectors } from './pdfExtract';
import { detectWalls, heavyWidthThreshold, polylineArcs, sketchDoorArcs, type Arc, type DetectedOpening, type Seg, type WallDetection } from './walls';
import { rasterizeSegments, dominantAngles, detectWallsRaster, detectWallsRasterAuto, type BinaryImage } from './rasterWalls';
import { Grid, WALL, OUTSIDE, FREE, dilateMask, erodeMask, traceMask } from './raster';
import { classifyRoomName, fixLongVowel, parseAreaLabel, parseFloorTitle, parseStairMark, normalizeText, parseSashCode, parseFlOffset, parseStepCount, isOpenMark, parseSashKind, withBasementPrefix, isGarageFloorTitle, isShaftName, isSpecialRoomName } from './labels';
import { floorName, groundFloorOf, settleBasement } from '../core/basement';
import { cornerSquares, detectStairs, isTwinFlight, isStairFlightFill, stairEntryFromArrow,
  stairSideOf, stairMarkDist, stairMarkReach, STAIR_MARK_RANGE, cornerFlight, splitWalledStairs, wrapShape, dropMouthSliders } from './stairs';
import { isBareGap, isShutterFront } from './bareGap';
import { hasSwingArc, swingByArc } from './swingArcs';
import { fitSashSpans } from './sashSpans';
import { chanSentence, coversRect, cornerInLdk, dropDescriptors, fallbackName, hasOwnArea, nameHead, splitNameArea } from './roomNames';
import { guessNamelessEntry } from './namelessEntry';
import { hallMouths, inMouth } from './hallMouths';
import { storageNook, walkThroughStores } from './storageNooks';
import { splitAtFrame, withoutChainLines } from './entranceFrame';
import { courtIsIndoor } from './courtCheck';
import { shareInside, voidRoomIndex } from './voidRoom';
import { leafOnlyGaps } from './leafGaps';
import { inferNamelessRoom, doorSwingFor, isCirculation, mustSeparate, ROOM_KNOWLEDGE } from './roomKnowledge';
import { traceScanOutline } from './scanOutline';
import { guessScanRooms, roomPaint, type ScanColor } from './scanColors';
import { splitEntranceFloor } from './entranceFloor';
import { detectSite, translateSite, nearestSide, SIDES, keepOwnSiteMarks } from './site';
import { joinShortLegStairs } from './shortLegStair';
import { cornerDiagonals, exitByUpperFloor, legEnds } from './cornerFlights';
import { dropItemClashes } from './itemClash';
import { hallJoinSpans, passLabels } from './hallJoin';
import { findPostGlass } from './postGlass';
import { openGarageFronts } from './openGarage';
import { detectSymbols, dashedOutlines, dashedCarSymbols, symbolsToItems, detectNotes } from './symbols';
import { findLoops, memoHintKind, readContextItems } from './context';
import { foldsOnWalls } from './foldOnWall';
import { readRingBasins } from './ringBasins';
import { readBasins, readDetailToilets, readWasherWords } from './basinSymbols';
import { readTiltedStairs } from './tiltedStairs';
import { freeSwingDoors, panelRunSliding } from './doorWidths';
import { domaBeforeStairs, joinSplitHalls, studyWithChairs } from './roomJoins';
import { RegionCut, regionCutOff } from './regionCut';
import { stairSideRails } from './stairBands';
import { readUKitchens } from './uKitchens';
import { readLineSofas } from './lineSofas';
import { readKitchenIslands } from './kitchenIslands';
import { cornerMouth, dropLeg, endCorner, joinLowerCorner, joinUpperCorner, noteLeg, straightenNarrow, wasNarrowed, withoutLeg, yieldLeg, type EndCorner } from './stairCorners';
import { finishByNumbers, mergeNumberedStairs, readNumberedStairs, stepNumberShift } from './stepNumbers';
import { bendByUpperMouth, joinStraightRuns } from './straightRun';
import { readFixtures } from './fixtureRead';
import { guessWetRoom } from './fixtureScore';
import { readWetSymbols } from './wetSymbols';
import { readChairDesks } from './chairDesks';
import { northCandidates, pickNorth } from './north';
import { withAreaLegendNames } from './areaLegend';
import { senseFurniture } from './furnitureSense';
import type { SymbolSignature } from './symbolDict';
import { absorbPostMarks, squareMarksOf, type SquareMark } from './postMarks';
import { chooseModule, moduleInfoOf, snapCoord, snapTolerance, endTolerance, snapStairs, translateModule, woodWallThickness, type ModuleFit, type ModuleMode } from './module';
import { adoptOuterWallsAll, collectStrayWalls, translateStrayWalls, type StrayWall } from './outerWalls';
import { describeAlignShift, judgeFloorAlign, type AlignSide } from './floorAlignEvidence';
import { alignEvidenceText, floorAlignRel } from '../core/floorAlign';
import { readPlanRoofs, type PlanRoof } from './planRoof';
import { foldAtLanding } from './landingStairs';
import { readDrawnStairs } from './drawnStairs';
import { readStairLines } from './stairLines';
import { readVoidEdges } from './voidEdges';
import { findStairCores } from './stairCore';
import { readMidFloors } from './midFloors';
import { readEaveRoofs, type EaveReading } from './eaveLines';
import { attachDrawnExterior } from './exteriorSteps';
import { checkedWalls, dropOpeningsOnStuds } from './wallEvidence';
import { applyFenceHeights, statesCourt } from './courtNotes';
import { readingOn } from './readingSwitches';
import { isThinDark, trimPocketBands } from './pocketBands';
import { casementWindows } from './casementWindows';
import { fitToFillGaps, type Paint } from './fillGaps';
import { regularLines } from './regularLines';
import { findWinders, growByWinders, stairsFromWinders } from './winderStairs';
import { markSpecNotes } from './specNotes';
import { solidBandTest } from './solidBands';
import { joinStackedMasks } from './stackedMasks';
import { bandSegs, strokeWallBands } from './strokeWalls';
import { extendOverPockets, fitClearWidth, leafRuns, partitionRuns, runsInOpens } from './leafRuns';
import { asJoined, joinCueless, recutByLevel } from './floorCues';
import { closeOpenRooms, growToWalls } from './openSideRoom';
import { weakSpots } from './weakSpots';
import { slantedDoors, thinPairs } from './thinPartition';
import { tagsBeforeArcs } from './openingTags';

export interface MmText {
  str: string;
  x: number;
  y: number;
  size: number;
  angle: number;
}

export interface PageMm {
  pageIndex: number;
  segs: Seg[];
  arcs: Arc[];
  texts: MmText[];
  /** 塗りの多角形（color は塗りの色。白抜き・黒の塗りも含む） */
  fills: { polygon: Vec2[]; color?: string }[];
  /** 白い塗り（壁の上に重ねて窓・ガラス部分を抜いている図面がある） */
  masks: Vec2[][];
  /** 色付きの塗り（壁・柱の塗りつぶしを含む） */
  colorFills: { poly: Vec2[]; color: string }[];
  /** スキャン図面の「太い線（壁）」の画像（mm 座標） */
  rasterMask?: BinaryImage;
  /** 手描き風の線をまっすぐに戻したページ（desketch.ts） */
  wavy?: boolean;
  /** スキャン図面を縮小した色の画像（mm 座標）。着色した図面の部屋の色を読む */
  scanColor?: ScanColor;
  /** 壁を骨組み（柱・間柱）から読んで塗りの帯に置き換えたページ（parser/framingWalls.ts） */
  framed?: number[];
  /** 骨組みの間に、閉まった引戸の板が描かれていた間口（芯の両端） */
  framedDoors?: { a: Vec2; b: Vec2 }[];
  /** 柱の列から外れて付くサッシを、芯の上へ寄せた間口（outsetSash.ts） */
  framedSashes?: { a: Vec2; b: Vec2; depth: number }[];
  /** 何枚かの PDF を一度に入れたときの、元のファイルの名前 */
  source?: string;
  /** 画像の図面から起こした線（parser/scanVector.ts） */
  traced?: boolean;
}

/** 帯に置き換えた太い線（strokeWalls.ts）を、塗った順に入れ直す */
function inPaintOrder(fills: { polygon: Vec2[]; color: string; at?: number }[], sort: boolean): { polygon: Vec2[]; color: string }[] {
  const out = sort ? fills.slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0)) : fills;
  return out.map(({ polygon, color }) => ({ polygon, color }));
}

export function pageToMm(p: PageVectors, k: number): PageMm {
  const sc = (q: Vec2) => ({ x: q.x * k, y: q.y * k });
  // 壁を 1 本の太い線で描く図面（strokeWalls.ts）
  const thick = readingOn('strokeWalls') ? strokeWallBands(p, k) : null;
  const segs: Seg[] = p.segments
    // 白い塗り（隠蔽用マスク）の輪郭は除外
    .filter((s, i) => !thick?.used.has(i) && !(s.source === 'fill' && /^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(s.color)))
    .map((s) => ({ a: sc(s.a), b: sc(s.b), width: s.width, dashed: s.dashed, source: s.source, ...(s.source === 'fill' ? { color: s.color.toLowerCase() } : {}) }));
  // 壁の帯のほかの塗り（床・目地・家具）の輪郭は壁面の候補にしない。タイルの目地のほうが長く、壁の厚みの見当を取られていた
  if (thick?.bands.length) segs.splice(0, segs.length, ...segs.filter((q) => q.source !== 'fill'), ...bandSegs(thick.bands));
  const arcOf = (c: (typeof p.curves)[number]): Arc => ({ p0: sc(c.p0), p1: sc(c.p1), p2: sc(c.p2), p3: sc(c.p3), width: c.width });
  const curves: Arc[] = p.curves.filter((c) => !c.dashed).map(arcOf);
  // 開き戸の弧を破線で描く図面（dashedSwings.ts）
  curves.push(...dashedSwings(curves, p.curves.filter((c) => c.dashed).map(arcOf), segs));
  const masks = p.fills.filter((f) => /^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(f.color) && f.polygon.length >= 4 && f.polygon.length <= 12).map((f) => f.polygon.map(sc));
  return {
    pageIndex: p.pageIndex,
    ...(p.source ? { source: p.source } : {}),
    segs,
    // 折れ線から円弧（開き戸の軌跡）を復元して足す。
    // 以前は「ベジェ曲線が 8 本未満の図面だけ」だったが、ARCHITREND の提案図は戸の円弧を折れ線で、植栽・車・家具の記号をベジェで描く。
    // 植栽や車のある図面（14 件中 7 件）では戸の記号が 1 つも読めず、開き戸が窓・開口になっていた（事例01 1st-2 の玄関ドア・事例03・事例16・事例04・事例07・事例06）
    arcs: [...curves, ...polylineArcs(segs.filter((s) => s.source !== 'fill')), ...sketchDoorArcs(segs.filter((s) => s.source !== 'fill'))],
    texts: ((ts: MmText[]) => (readingOn('roomNames') ? markSpecNotes(ts) : ts))(p.texts.map((t) => ({ str: fixLongVowel(t.str), x: t.cx * k, y: t.cy * k, size: t.size * k, angle: t.angle }))),
    fills: inPaintOrder([...p.fills.map((f) => ({ polygon: f.polygon.map(sc), color: f.color.toLowerCase(), at: f.at })), ...(thick?.bands ?? []).map((q) => ({ polygon: q.poly, color: q.color, at: q.at }))], !!thick?.bands.length),
    // 引込み戸の白抜きは L 字（6 点）・T 字（8 点）＋閉じる点なので 12 点まで
    masks: readingOn('stackedMasks') ? joinStackedMasks(masks) : masks,
    colorFills: [
      ...p.fills
        .filter((f) => f.polygon.length >= 3 && !/^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(f.color) && f.color.toLowerCase() !== '#000000')
        .map((f) => ({ poly: f.polygon.map(sc), color: f.color.toLowerCase() })),
      ...(thick?.bands ?? []).map((q) => ({ poly: q.poly, color: q.color })),
    ],
    rasterMask: p.raster ? { data: p.raster.mask, ...(p.raster.solid ? { solid: p.raster.solid } : {}), w: p.raster.w, h: p.raster.h, res: k / p.raster.scale, ox: 0, oy: 0 } : undefined,
    ...(p.fromScan ? { traced: true } : {}),
    ...(p.raster?.color ? { scanColor: { data: p.raster.color.data, w: p.raster.color.w, h: p.raster.color.h, res: (k / p.raster.scale) * p.raster.color.f, ox: 0, oy: 0 } } : {}),
  };
}

/**
 * 図面の傾き（図面全体が回転して配置されている PDF）を求める。
 * 長い線の角度を 90° で折り返して集計し、最も多い向きが水平・垂直からずれている分を返す（度、-45〜45）。
 */
export function dominantTilt(p: PageMm): number {
  const bins = new Float64Array(180); // 0.5° 刻み（0〜90°）
  let total = 0;
  for (const s of p.segs) {
    if (s.dashed) continue;
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    if (L < 300) continue;
    let a = (Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI;
    a = ((a % 90) + 90) % 90;
    bins[Math.min(179, Math.floor(a * 2))] += L;
    total += L;
  }
  if (!total) return 0;
  let best = 0;
  let bestW = -1;
  for (let i = 0; i < 180; i++) {
    const w = bins[(i + 179) % 180] + bins[i] + bins[(i + 1) % 180];
    if (w > bestW) {
      bestW = w;
      best = i;
    }
  }
  // 重心
  let sw = 0;
  let sa = 0;
  for (let k = -2; k <= 2; k++) {
    const j = (best + k + 180) % 180;
    let a = (j + 0.5) / 2;
    if (best + k < 0) a -= 90;
    if (best + k >= 180) a += 90;
    sw += bins[j];
    sa += bins[j] * a;
  }
  let t = sw ? sa / sw : 0;
  if (t > 45) t -= 90;
  // 図面の大半がその向きでなければ傾きとみなさない
  return bestW / total > 0.3 ? t : 0;
}

/** 図面を角度 deg（度）だけ回転（図面の傾きを戻す） */
export function rotatePageMm(p: PageMm, deg: number): PageMm {
  const xs = p.segs.flatMap((s) => [s.a.x, s.b.x]);
  const ys = p.segs.flatMap((s) => [s.a.y, s.b.y]);
  const cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
  const cy = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
  const th = (deg * Math.PI) / 180;
  const c = Math.cos(th);
  const sn = Math.sin(th);
  const R = (q: Vec2): Vec2 => ({ x: cx + (q.x - cx) * c - (q.y - cy) * sn, y: cy + (q.x - cx) * sn + (q.y - cy) * c });
  return {
    ...p,
    segs: p.segs.map((s) => ({ ...s, a: R(s.a), b: R(s.b) })),
    arcs: p.arcs.map((a) => ({ ...a, p0: R(a.p0), p1: R(a.p1), p2: R(a.p2), p3: R(a.p3) })),
    texts: p.texts.map((t) => ({ ...t, ...R({ x: t.x, y: t.y }), angle: t.angle + th })),
    fills: p.fills.map((f) => ({ ...f, polygon: f.polygon.map(R) })),
    masks: p.masks.map((m) => m.map(R)),
    colorFills: p.colorFills.map((f) => ({ ...f, poly: f.poly.map(R) })),
  };
}

/** 作業用の壁（軸・区間表現を保持） */
interface WWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  /** 軸上の区間（延長前） */
  t0: number;
  t1: number;
  o: number;
  g: number;
  openings: DetectedOpening[];
  joinedA: boolean;
  joinedB: boolean;
  /**
   * 弱い壁: 壁片は柱の塗り（壁厚の正方形）だけで、残りは帯の中の線だけを根拠にした「窓」（確信度 0.7）が 2m 超。
   * 窓と窓の間の柱と直交する壁の柱が一直線に並び、その間にベッドの縁が入ると生まれる（事例01 2 階の洋室 5.3 帖が 2 つに割れた）。
   * 室名の無い断片を作っているだけなら部屋に戻す（収納の前の引戸のように部屋を分けているなら残す）
   */
  weak?: boolean;
  /** 壁の天端（その階の床からの mm）。図面で壁の色ではない帯として描かれた腰壁・手すり壁は 1,100 */
  topMm?: number;
  /** 図面での描き方: cut = 壁の色で塗られている／thin = 塗りの無い細い 2 本線（parser/thinLines.ts） */
  drawn?: 'cut' | 'thin';
  /** バルコニーの外まわりの描かれ方: rail = 細い線の手すり／wall = 壁の太さの塗り（同じバルコニーに細い線の手すりがある）。parser/outdoorZones.ts */
  balconyEdge?: 'rail' | 'wall';
}

function makeWalls(det: WallDetection): WWall[] {
  const walls: WWall[] = [];
  // 軸ごとにまとめる（壁片と開口の両方が軸を占有する）
  interface AxisAcc {
    g: number;
    o: number;
    items: { t0: number; t1: number; d: number; op?: DetectedOpening }[];
  }
  const axes: AxisAcc[] = [];
  const findAxis = (g: number, o: number) => {
    let a = axes.find((x) => x.g === g && Math.abs(x.o - o) < 20);
    if (!a) {
      a = { g, o, items: [] };
      axes.push(a);
    }
    return a;
  };
  for (const p of det.pieces) findAxis(p.g, p.o).items.push({ t0: p.t0, t1: p.t1, d: p.d });
  for (const op of det.openings) findAxis(op.g, op.o).items.push({ t0: op.t0, t1: op.t1, d: op.d, op });
  for (const ax of axes) {
    const grp = det.groups[ax.g];
    ax.items.sort((a, b) => a.t0 - b.t0);
    const runs: { t0: number; t1: number; ops: DetectedOpening[]; dsum: number; lsum: number; maxPiece: number }[] = [];
    for (const it of ax.items) {
      const last = runs[runs.length - 1];
      const L = it.t1 - it.t0;
      if (last && it.t0 <= last.t1 + 30) {
        last.t1 = Math.max(last.t1, it.t1);
        if (it.op) last.ops.push(it.op);
        else {
          last.dsum += it.d * L;
          last.lsum += L;
          last.maxPiece = Math.max(last.maxPiece, L);
        }
      } else {
        runs.push({ t0: it.t0, t1: it.t1, ops: it.op ? [it.op] : [], dsum: it.op ? 0 : it.d * L, lsum: it.op ? 0 : L, maxPiece: it.op ? 0 : L });
      }
    }
    for (const r of runs) {
      const d = r.lsum > 0 ? r.dsum / r.lsum : r.ops[0]?.d || 120;
      const a = { x: grp.u.x * r.t0 + grp.n.x * ax.o, y: grp.u.y * r.t0 + grp.n.y * ax.o };
      const b = { x: grp.u.x * r.t1 + grp.n.x * ax.o, y: grp.u.y * r.t1 + grp.n.y * ax.o };
      const L = r.t1 - r.t0;
      const opLen = r.ops.reduce((s0, op) => s0 + (op.t1 - op.t0), 0);
      const weak = r.ops.length > 0 && L > 2000 && opLen >= L * 0.8 && r.maxPiece <= d * 1.3 && r.ops.every((op) => op.kind === 'window' && op.confidence <= 0.7);
      walls.push({ a, b, u: grp.u, n: grp.n, d, t0: r.t0, t1: r.t1, o: ax.o, g: ax.g, openings: r.ops, joinedA: false, joinedB: false, ...(weak ? { weak } : {}) });
    }
  }
  return walls;
}

/** 壁端を他の壁へ延長して接合する。wavy = 手描き風の図面（斜めの壁の端は、角の柱の手前で切れて読めるので、斜めに突き当たる分だけ遠くまで届かせる） */
function joinWalls(walls: WWall[], wavy = false) {
  const ext: { t0: number; t1: number }[] = walls.map((w) => ({ t0: w.t0, t1: w.t1 }));
  walls.forEach((w, i) => {
    for (const end of [0, 1] as const) {
      const tEnd = end === 0 ? w.t0 : w.t1;
      const dir = end === 0 ? -1 : 1;
      let best: { dt: number; corner: boolean; other: WWall } | null = null;
      for (const v of walls) {
        if (v === w || v.g === w.g) continue;
        // w の軸線と v の軸線の交点
        const den = w.u.x * v.n.x + w.u.y * v.n.y; // u_w · n_v
        if (Math.abs(den) < 0.2) continue;
        // 点 p(t) = u_w t + n_w o_w,  n_v · p = o_v
        const nwv = w.n.x * v.n.x + w.n.y * v.n.y;
        const t = (v.o - nwv * w.o) / den;
        const beyond = (t - tEnd) * dir; // 端から外向きの距離
        const reach = wavy && Math.abs(den) < 0.95 ? (v.d / 2 + w.d + 140) / Math.abs(den) : v.d / 2 + w.d + 60;
        if (beyond < -(v.d / 2 + 5) || beyond > reach) continue;
        // 交点が v の区間内にあるか
        const p = { x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o };
        const tv = p.x * v.u.x + p.y * v.u.y;
        const tol = w.d / 2 + 40;
        if (tv < v.t0 - tol || tv > v.t1 + tol) continue;
        const corner = tv < v.t0 + tol || tv > v.t1 - tol;
        const dt = t - tEnd;
        if (!best || Math.abs(dt) < Math.abs(best.dt)) best = { dt, corner, other: v };
      }
      if (best) {
        const add = best.corner ? best.other.d / 2 : 0;
        const newT = tEnd + best.dt + dir * add;
        if (end === 0) {
          ext[i].t0 = Math.min(w.t0, newT);
          w.joinedA = true;
        } else {
          ext[i].t1 = Math.max(w.t1, newT);
          w.joinedB = true;
        }
      }
    }
  });
  walls.forEach((w, i) => {
    w.t0 = ext[i].t0;
    w.t1 = ext[i].t1;
    w.a = { x: w.u.x * w.t0 + w.n.x * w.o, y: w.u.y * w.t0 + w.n.y * w.o };
    w.b = { x: w.u.x * w.t1 + w.n.x * w.o, y: w.u.y * w.t1 + w.n.y * w.o };
  });
}

function wallBBox(w: Pick<WWall, 'a' | 'b' | 'd'>): BBox {
  return {
    minX: Math.min(w.a.x, w.b.x) - w.d / 2,
    minY: Math.min(w.a.y, w.b.y) - w.d / 2,
    maxX: Math.max(w.a.x, w.b.x) + w.d / 2,
    maxY: Math.max(w.a.y, w.b.y) + w.d / 2,
  };
}

/**
 * 2 枚の壁が途中どうしで十字に交わるか。背中合わせの収納の袖壁は、間の壁を突き抜ける 1 本の壁に読まれ、
 * どの端も相手から遠いので、つながりの無い切れ端として捨てられていた。元に戻す切り替え: globalThis.__NO_CROSS_UNITE
 */
export function wallsCross(A: Pick<WWall, 'a' | 'b'>, B: Pick<WWall, 'a' | 'b'>): boolean {
  if ((globalThis as { __NO_CROSS_UNITE?: boolean }).__NO_CROSS_UNITE) return false;
  const side = (p: Vec2, w: Pick<WWall, 'a' | 'b'>) => (p.x - w.a.x) * (w.b.y - w.a.y) - (p.y - w.a.y) * (w.b.x - w.a.x);
  return side(A.a, B) * side(A.b, B) < 0 && side(B.a, A) * side(B.b, A) < 0;
}

/** 接続関係から壁群をクラスタリングし、図面（階）ごとに分ける */
function clusterPlans(walls: WWall[], ext?: BBox, mergeGap = 600, minPart = 2500, windowSegs?: Seg[], nearTol = 40): WWall[][] {
  const parent = walls.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const A = walls[i];
      const B = walls[j];
      if (bboxGap(wallBBox(A), wallBBox(B)) > nearTol) continue;
      const near =
        wallsCross(A, B) ||
        distPointSegment(A.a, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(A.b, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(B.a, A.a, A.b) <= A.d / 2 + nearTol ||
        distPointSegment(B.b, A.a, A.b) <= A.d / 2 + nearTol;
      if (near) unite(i, j);
    }
  }
  // 同じ直線上の壁の間に、窓（サッシ）の細い線が通っている場合はつながっている（全面ガラスの面）
  if (windowSegs) {
    for (let i = 0; i < walls.length; i++) {
      for (let j = 0; j < walls.length; j++) {
        const A = walls[i];
        const B = walls[j];
        if (i === j || find(i) === find(j)) continue;
        if (Math.abs(A.u.x * B.u.x + A.u.y * B.u.y) < 0.998) continue;
        // B の両端を A の軸座標で
        const tb0 = Math.min(B.a.x * A.u.x + B.a.y * A.u.y, B.b.x * A.u.x + B.b.y * A.u.y);
        const ob = ((B.a.x + B.b.x) / 2) * A.n.x + ((B.a.y + B.b.y) / 2) * A.n.y;
        const oa = ((A.a.x + A.b.x) / 2) * A.n.x + ((A.a.y + A.b.y) / 2) * A.n.y;
        const ta1 = Math.max(A.a.x * A.u.x + A.a.y * A.u.y, A.b.x * A.u.x + A.b.y * A.u.y);
        if (Math.abs(ob - oa) > 80) continue;
        const gap = tb0 - ta1;
        if (gap < 300 || gap > 5000) continue;
        const band = Math.max(A.d, B.d) / 2 + 40;
        let cov = 0;
        const iv: [number, number][] = [];
        for (const sg of windowSegs) {
          const oa0 = sg.a.x * A.n.x + sg.a.y * A.n.y - oa;
          const ob0 = sg.b.x * A.n.x + sg.b.y * A.n.y - oa;
          if (Math.abs(oa0) > band || Math.abs(ob0) > band) continue;
          const s0 = Math.max(ta1, Math.min(sg.a.x * A.u.x + sg.a.y * A.u.y, sg.b.x * A.u.x + sg.b.y * A.u.y));
          const s1 = Math.min(tb0, Math.max(sg.a.x * A.u.x + sg.a.y * A.u.y, sg.b.x * A.u.x + sg.b.y * A.u.y));
          if (s1 > s0) iv.push([s0, s1]);
        }
        iv.sort((p, q) => p[0] - q[0]);
        let cur: [number, number] | null = null;
        for (const v of iv) {
          if (cur && v[0] <= cur[1]) cur[1] = Math.max(cur[1], v[1]);
          else {
            if (cur) cov += cur[1] - cur[0];
            cur = [v[0], v[1]];
          }
        }
        if (cur) cov += cur[1] - cur[0];
        if (cov >= gap * 0.6) unite(i, j);
      }
    }
  }
  const comps = new Map<number, WWall[]>();
  walls.forEach((w, i) => {
    const r = find(i);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r)!.push(w);
  });
  const lenOf = (ws: WWall[]) => ws.reduce((s, w) => s + Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), 0);
  // 図面枠とつながってしまった図を切り離す: 実施図（平面詳細図）では、通り芯・寸法の線の対が「壁」として枠から建物まで伸び、
  // 建物ごと 1 つの塊になって下の「図面枠」の判定で捨てられていた（事例38 2 階: 枠 3 本＋橋渡し 2 本＋建物 26 本）。
  // ページ全体に広がる塊のうち、枠の線（紙の縁に沿う長い線）と、枠に触れている線（橋渡し。5 本まで）を外し、残りをつながりで分け直す。
  // 建物の外壁が紙の縁に来る図面（枠なし）では、外壁に触れる間仕切りが 6 本以上あるので、ここには入らない
  if (ext) {
    const W = ext.maxX - ext.minX;
    const H = ext.maxY - ext.minY;
    const m = Math.min(W, H) * 0.03;
    const touch = (A: WWall, B: WWall) =>
      bboxGap(wallBBox(A), wallBBox(B)) <= nearTol &&
      (distPointSegment(A.a, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(A.b, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(B.a, A.a, A.b) <= A.d / 2 + nearTol ||
        distPointSegment(B.b, A.a, A.b) <= A.d / 2 + nearTol);
    const isFrame = (w: WWall) => {
      const b = wallBBox(w);
      const horiz = b.maxX - b.minX >= b.maxY - b.minY;
      return horiz
        ? b.maxX - b.minX > W * 0.5 && (Math.abs(b.minY - ext.minY) < m || Math.abs(b.maxY - ext.maxY) < m)
        : b.maxY - b.minY > H * 0.5 && (Math.abs(b.minX - ext.minX) < m || Math.abs(b.maxX - ext.maxX) < m);
    };
    let nextKey = -1;
    for (const [key, c] of [...comps]) {
      if (c.length < 8) continue;
      const b = c.map(wallBBox).reduce((a, q) => ({ minX: Math.min(a.minX, q.minX), minY: Math.min(a.minY, q.minY), maxX: Math.max(a.maxX, q.maxX), maxY: Math.max(a.maxY, q.maxY) }));
      if (!(b.maxX - b.minX > W * 0.8 && b.maxY - b.minY > H * 0.8)) continue;
      const frame = new Set(c.filter(isFrame));
      if (frame.size < 2) continue;
      const bridges = new Set(c.filter((w) => !frame.has(w) && [...frame].some((f) => touch(w, f))));
      if (bridges.size > 5) continue;
      const rest = c.filter((w) => !frame.has(w) && !bridges.has(w));
      if (rest.length < 4) continue;
      comps.set(key, [...frame, ...bridges]);
      const par = rest.map((_, i) => i);
      const fnd = (i: number): number => (par[i] === i ? i : (par[i] = fnd(par[i])));
      for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) if (touch(rest[i], rest[j])) par[fnd(i)] = fnd(j);
      const sub = new Map<number, WWall[]>();
      rest.forEach((w, i) => (sub.get(fnd(i)) ?? sub.set(fnd(i), []).get(fnd(i))!).push(w));
      for (const g of sub.values()) comps.set(nextKey--, g);
    }
  }
  let groups = [...comps.values()].filter((c) => lenOf(c) >= minPart);
  // 図面枠（ページ全体を囲む二重線）は、他の図と bbox が重なってまとめられてしまうので先に除く
  if (ext) {
    const W = ext.maxX - ext.minX;
    const H = ext.maxY - ext.minY;
    groups = groups.filter((g) => {
      const b = g.map(wallBBox).reduce((a, c) => ({ minX: Math.min(a.minX, c.minX), minY: Math.min(a.minY, c.minY), maxX: Math.max(a.maxX, c.maxX), maxY: Math.max(a.maxY, c.maxY) }));
      return !(b.maxX - b.minX > W * 0.8 && b.maxY - b.minY > H * 0.8);
    });
  }
  // 近接する成分は同じ図面
  const bb = (ws: WWall[]) => ws.map(wallBBox).reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (bboxGap(bb(groups[i]), bb(groups[j])) < mergeGap) {
          groups[i] = groups[i].concat(groups[j]);
          groups.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  // 小さすぎる図（凡例・詳細図など）は除外
  groups = groups.filter((g) => lenOf(g) >= 8000);
  return groups;
}

/**
 * 壁を読み直した後の図が、前の図をすべて含むか。before / after = 図ごとの室名の数。
 * 階らしい図（室名の数が、いちばん多い図の半分以上）の数が減らず、室名も取りこぼさないこと。
 * 元の動きに戻す切り替え: globalThis.__NO_SOFT_REJOIN
 */
export function keepsPlans(before: number[], after: number[]): boolean {
  if ((globalThis as { __NO_SOFT_REJOIN?: boolean }).__NO_SOFT_REJOIN) return false;
  const count = (a: number[]) => a.filter((n) => n > 0 && n >= Math.max(...before) * 0.5).length;
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  return count(before) > 0 && count(after) >= count(before) && sum(after) >= sum(before);
}

/**
 * 1 枚の紙に 2 つの階が並び、敷地の線・寸法線・通り芯が「壁」になって 1 つの図につながったものを、階ごとに分ける。
 * 分ける所は、室名も、帯に平行な壁も無い 2m 以上の帯で、中に寸法の数字が並ぶ所（階と階の間の寸法の欄）。
 * 両側にそれぞれ室名が 3 つ以上・別の階の見出しがあるときだけ。元の動きに戻す切り替え: globalThis.__NO_SPLIT_STACKED
 */
export function splitStackedPlans(groups: WWall[][], texts: MmText[], ext: BBox): WWall[][] {
  if ((globalThis as { __NO_SPLIT_STACKED?: boolean }).__NO_SPLIT_STACKED) return groups;
  const names = texts.filter((t) => classifyRoomName(t.str) != null || parseAreaLabel(t.str) != null);
  const dims = texts.filter((t) => /^\d{1,2},\d{3}$|^\d{3,5}$/.test(normalizeText(t.str)));
  const titles = texts.flatMap((t) => {
    const m = /^([1-5])階(平面|$)/.exec(normalizeText(t.str).replace(/\s/g, ''));
    return m ? [{ x: t.x, y: t.y, n: Number(m[1]) }] : [];
  });
  const out: WWall[][] = [];
  const todo = [...groups];
  for (let guard = 0; todo.length && guard < 20; guard++) {
    const g = todo.pop()!;
    const b = bboxOf(g.flatMap((w) => [w.a, w.b]));
    let done = false;
    for (const ax of ['y', 'x'] as const) {
      const other = ax === 'y' ? 'x' : 'y';
      const lo = ax === 'y' ? b.minX : b.minY;
      const hi = ax === 'y' ? b.maxX : b.maxY;
      const inRange = (t: Vec2) => t[other] > lo && t[other] < hi;
      const within = (t: Vec2) => t.x > b.minX && t.x < b.maxX && t.y > b.minY && t.y < b.maxY;
      const nm = names.filter(within);
      if (nm.length < 6) break;
      // 帯に平行な壁（向きが軸に直角）の位置と、室名の位置
      const par = g.filter((w) => Math.abs(w.u[ax]) < 0.3).map((w) => (w.a[ax] + w.b[ax]) / 2);
      const at = [...par, ...nm.map((t) => t[ax])].sort((p, q) => p - q);
      let best: [number, number] | null = null;
      for (let i = 1; i < at.length; i++) {
        const [p, q] = [at[i - 1], at[i]];
        if (q - p < 2000 || (best && q - p <= best[1] - best[0])) continue;
        const side = (f: (v: number) => boolean) => nm.filter((t) => f(t[ax])).length >= 3 && par.filter(f).length >= 3;
        if (!side((v) => v <= p) || !side((v) => v >= q)) continue;
        if (dims.filter((t) => inRange(t) && t[ax] > p && t[ax] < q).length < 3) continue;
        const mid = (p + q) / 2;
        // 見出しは図の下（または上）にあるので、帯の向こう側の 1 枚ぶんの範囲で見る
        const near = titles.filter((t) => t[other] > lo - 1000 && t[other] < hi + 1000);
        const A = new Set(near.filter((t) => t[ax] < mid + (q - p) / 2).map((t) => t.n));
        const B = new Set(near.filter((t) => t[ax] > mid - (q - p) / 2).map((t) => t.n));
        if (new Set([...A, ...B]).size < 2) continue;
        best = [p, q];
      }
      if (!best) continue;
      const [p, q] = [best[0] + 100, best[1] - 100];
      const ws = [...g];
      for (const w of g) {
        const [s, e] = [w.a[ax], w.b[ax]];
        if (Math.max(s, e) <= p || Math.min(s, e) >= q || Math.abs(w.u[ax]) < 0.3) continue;
        const T = (v: number) => w.t0 + ((v - (w.u[ax] > 0 ? Math.min(s, e) : Math.max(s, e))) / w.u[ax]);
        const [ta, tb] = [T(p), T(q)];
        cutWallSpans(ws, w, [[Math.min(ta, tb), Math.max(ta, tb)]]);
      }
      const m = (p + q) / 2;
      for (const part of [ws.filter((w) => (w.a[ax] + w.b[ax]) / 2 < m), ws.filter((w) => (w.a[ax] + w.b[ax]) / 2 >= m)]) todo.push(...clusterPlans(part, ext));
      (globalThis as { __splitTrace?: string[] }).__splitTrace?.push(`${ax} ${Math.round(p)}〜${Math.round(q)}`);
      done = true;
      break;
    }
    if (!done) out.push(g);
  }
  return out;
}

/**
 * スキャン図面: どの壁にもつながらない短い壁（つながった塊の合計が 3m 未満）は、壁ではない太い線として捨てる。
 * 画像から太い線を壁として拾うので、図面の枠・面積表の罫線・太い文字・寸法の印・樹木の塊も「短い壁」になる。
 * 窓で途切れた壁は、同じ軸上の壁片と開口をつないだ 1 本の壁になっているので消えない。
 * （事例10: 図面の下の面積表・表題欄から 0.4〜1.1 帖の「部屋」が 4 つできていた）
 */
export function dropScanDebris<T extends Pick<WWall, 'a' | 'b' | 'd'>>(walls: T[], minTotal = 3000, nearTol = 60): T[] {
  const parent = walls.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < walls.length; i++)
    for (let j = i + 1; j < walls.length; j++) {
      const A = walls[i];
      const B = walls[j];
      if (bboxGap(wallBBox(A), wallBBox(B)) > nearTol) continue;
      if (
        distPointSegment(A.a, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(A.b, B.a, B.b) <= B.d / 2 + nearTol ||
        distPointSegment(B.a, A.a, A.b) <= A.d / 2 + nearTol ||
        distPointSegment(B.b, A.a, A.b) <= A.d / 2 + nearTol
      )
        parent[find(i)] = find(j);
    }
  const total = new Map<number, number>();
  walls.forEach((w, i) => total.set(find(i), (total.get(find(i)) ?? 0) + Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)));
  return walls.filter((_, i) => total.get(find(i))! >= minTotal);
}

export interface PlanData {
  pageIndex: number;
  /** 実施図（平面詳細図）を「薄い線の対を壁にしない」読み方で読んだ区画 */
  detail?: boolean;
  /** 柱・間柱の印から壁を読んだ図（framingWalls.ts） */
  framed?: boolean;
  bbox: BBox;
  floorHint: number | null;
  /** 平面図の見出し以外で階を決めたとき、その根拠（parser/floorSheets.ts） */
  floorBy?: 'title' | 'entrance' | 'file';
  /** 見出しが「ガレージ階」「車庫階」（地下とは書いていない）。1 階の見出しが別に無ければ、この図が 1 階 */
  garageFloorTitle?: boolean;
  walls: WWall[];
  texts: MmText[];
  segs: Seg[];
  /** 円弧（コンロの輪・丸テーブル・便器の形など、家具の文脈読みに使う） */
  arcs: Arc[];
  /** 敷地・道路の読み取り用（建物の周囲 30m の文字と線） */
  siteTexts: MmText[];
  siteSegs: Seg[];
  /** 壁の塗りつぶし（曲面・斜めの壁・柱も形のまま部屋の区切りに使う） */
  wallPolys: Vec2[][];
  /** 細長い白抜き（窓・ガラス戸の記号）: 部屋の区切りとして使う */
  sashPolys: Vec2[][];
  /** 壁の塗りの上の、幅 1.8m 以上の白抜き（斜めの壁のものも）。補ったシャッターの位置合わせに使う（garageShutter.ts） */
  wideMasks?: Vec2[][];
  /** 室名の入った色塗り（カラー平面図の部屋の塗り）: 輪郭を部屋の区切りに使う */
  roomFills: Vec2[][];
  /** 木の色で塗られた四角（造作の棚・カウンター。parser/joineryFills.ts） */
  joineryFills?: JoineryFill[];
  /** 濃い色の細い帯（引戸の戸袋。parser/pocketBands.ts） */
  thinDark?: Vec2[][];
  /** 塗りの全部（塗った順。parser/fillGaps.ts） */
  paint?: Paint[];
  /** 手描き風の図面（太線を画像にして壁を検出した）: 太線を内外判定の仕切りに使う */
  sketchLines?: Seg[];
  /** 画像から壁を検出した図面（手描き風・スキャン）: 線の揺れ・途切れを許容する */
  loose?: boolean;
  /** スキャン画像の図面 */
  scan?: boolean;
  /** 画像の図面から起こした線（parser/scanVector.ts） */
  traced?: boolean;
  /** スキャン図面を縮小した色の画像（着色した図面の部屋の色から用途を読む。parser/scanColors.ts） */
  scanColor?: ScanColor;
  /** 開口を白抜きで描く図面で、壁の上の白抜きがすべて開口として読めた（壁の塗りが続いていて白抜きの無い所に、窓・戸は無い） */
  maskDrawn?: boolean;
  /**
   * 壁の色ではない細長い帯の塗り（幅 60〜135mm・木の色など）: 小上がりの框・吹抜の手すりの笠木・カウンター。
   * 壁を色で塗る図面で、壁の色と違う色の帯は天井までの壁ではない
   */
  trimBands?: Vec2[][];
  /** trimBands のうち木の色の帯（框・式台の材）。parser/thinLines.ts で框として外してよい帯 */
  woodBands?: Vec2[][];
  /** 正方形の塗り（柱の印の候補。parser/postMarks.ts）: 短い壁が柱の印か、袖壁かを見分けるのに使う */
  postMarks?: SquareMark[];
  /** どの階の図にも入らなかった、この図の近くの壁片（上の階を受ける袖壁・控え壁の候補。parser/outerWalls.ts） */
  strayWalls?: StrayWall[];
  /** 壁の色の塗り（切られた壁 = 天井までの壁）だけの多角形。塗りの無い細い 2 本線（框・手すり）と見分ける（parser/thinLines.ts） */
  cutPolys?: Vec2[][];
}

/** 室内窓（ガラス）・建具なしの開口があり得る部屋（収納・水まわりの前の白抜きは、印が無くても戸のまま） */
const INTERIOR_WINDOW_SIDES: RoomType[] = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'bedroom', 'kids', 'study', 'japanese', 'entrance', 'stairs', 'other'];

function windowStyleFor(room: RoomType | null, widthMm: number, facingSouth: boolean): { style: WindowStyle; sill: number; height: number } {
  switch (room) {
    case 'ldk':
    case 'living':
    case 'dining':
    case 'japanese':
      if (widthMm >= 1500) return { style: 'hakidashi', sill: 0, height: 2200 };
      return { style: 'koshi', sill: 900, height: 1100 };
    case 'bath':
      return { style: 'small', sill: 1100, height: 900 };
    case 'toilet':
    case 'washroom':
    case 'closet':
    case 'storage':
      return { style: 'small', sill: 1400, height: 600 };
    case 'stairs':
    case 'hall':
      return { style: 'high', sill: 1500, height: 700 };
    case 'kitchen':
      return { style: 'small', sill: 1200, height: 700 };
    case 'bedroom':
    case 'kids':
    case 'study':
    default:
      // 居室の大きな窓は腰高にせず、天井付けの横長（FIX＋横すべり出し）に。細い窓は縦すべり出し（天井まで）
      if (widthMm >= 1400) return { style: 'high', sill: 1300, height: 700 };
      return { style: 'koshi', sill: 900, height: 1100 };
  }
  void facingSouth;
}

/** 「掃き出しは 1 か所だけ」の決まりで、掃き出しから高窓・腰窓に変えた窓（窓の記号を描き分けている図面では、家全体を見てから戻す: windowsBySashMarks） */
const vocabDemoted = new WeakSet<Opening>();

/**
 * ホームランディックの窓の語彙: 掃き出し窓は LDK（庭側）に 1 ヵ所だけ。残りの大きな窓は天井付けの横長 FIX、細い窓は縦すべり出しにする。
 * 図面にサッシ記号・FL 注記で寸法が書かれた窓はそのまま。
 */
function applyWindowVocabulary(openings: Opening[], info: Map<number, { room: RoomType | null; south: number; drawn: boolean; marked?: boolean }>) {
  const living = new Set<RoomType | null>(['ldk', 'living', 'dining', 'japanese']);
  const cands = openings
    .map((o, i) => ({ o, i, inf: info.get(i) }))
    .filter((x) => x.o.kind === 'window' && x.o.windowStyle === 'hakidashi' && x.inf && !x.inf.drawn && living.has(x.inf.room));
  // 通り口の印で「出入りする窓」が分かっている図面: 居間に印のある窓があれば、印の無い窓は掃き出しにしない
  const hasMarked = [...info.entries()].some(([i, inf]) => inf.marked && living.has(inf.room) && openings[i]?.kind === 'window');
  if (cands.length <= (hasMarked ? 0 : 1)) return;
  // 庭側（南）に面した幅の広い窓を掃き出しに残す
  cands.sort((a, b) => b.o.t1 - b.o.t0 + b.inf!.south * 1500 - (a.o.t1 - a.o.t0 + a.inf!.south * 1500));
  for (const x of cands.slice(hasMarked ? 0 : 1)) {
    const w = x.o.t1 - x.o.t0;
    vocabDemoted.add(x.o);
    if (w >= 1400) {
      x.o.windowStyle = 'high';
      x.o.sill = 1300;
      x.o.height = 700;
    } else {
      x.o.windowStyle = 'koshi';
      x.o.sill = 900;
      x.o.height = 1100;
    }
  }
}

const MAIN_PRIORITY: RoomType[] = ['ldk', 'living', 'dining', 'kitchen', 'japanese', 'bedroom', 'kids', 'study', 'entrance', 'washroom', 'bath', 'toilet', 'balcony', 'garage', 'hall', 'stairs', 'closet', 'storage', 'porch', 'void', 'other'];

/** 帖数が合う LDK の中に書いてあっても、部屋の名前として残すもの（別の部屋・別の床） */
const KEEP_IN_LDK: RoomType[] = ['void', 'stairs', 'entrance', 'hall', 'balcony', 'porch', 'japanese', 'bedroom', 'kids'];

/**
 * 1 つの区画に入った室名のうち、部屋の名前にするもの（代表が先頭）。
 *
 * 図面の帖数が区画の広さと合う（1 割まで）LDK なら、その帖数は代表の部屋の広さ。壁の無いコーナーの名前（キッチン・ヌック・パントリーなど）は、
 * 部屋の中の場所の名前なので、部屋の名前に足さない。元に戻す切り替え: globalThis.__NO_CORNER_NAME
 */
export function namesInRegion(main: { str: string; type: RoomType }, names: { str: string; type: RoomType }[], areaM2: number, tatami?: number): string[] {
  const whole = !!tatami && ['ldk', 'living', 'dining'].includes(main.type) && Math.abs(areaM2 / 1.62 - tatami) <= tatami * 0.1 && !(globalThis as { __NO_CORNER_NAME?: boolean }).__NO_CORNER_NAME;
  return [...new Set([main.str, ...names.filter((n) => !whole || (KEEP_IN_LDK.includes(n.type) && !cornerInLdk(n.str))).map((n) => n.str)])];
}

/**
 * 1つの領域の室名のうち代表となるもの（居室を優先、同格なら帖数が付いた名前・大きい文字）。
 * 領域の広さ（㎡）が分かるときは、その用途としてあり得ない広さの名前（22㎡のトイレなど）を後回しにする
 */
function mainName<T extends { type: RoomType; size: number; own?: boolean }>(names: T[], areaM2?: number): T | undefined {
  const fits = (t: RoomType) => areaM2 == null || areaM2 <= ROOM_KNOWLEDGE[t].tatami[1] * 1.62 * 3;
  return names.slice().sort((p, q) => Number(fits(q.type)) - Number(fits(p.type)) || MAIN_PRIORITY.indexOf(p.type) - MAIN_PRIORITY.indexOf(q.type) || Number(!!q.own) - Number(!!p.own) || q.size - p.size)[0];
}

/**
 * 文字を室名として使える形に整える。説明文（「上部寝室から使う」など）は null。
 * 「※」以降の注記・括弧の帖数は除く。
 */
export function cleanRoomName(raw: string): string | null {
  let s0 = raw.trim().replace(/[\uff61-\uff9f]+/g, (m) => m.normalize('NFKC')).replace(/[※＊*].*$/, '').replace((globalThis as { __NO_ROOM_NUMBER?: boolean }).__NO_ROOM_NUMBER ? /[（(][^）)]*[）)]?$/ : /[（(](?![0-9０-９A-Za-zＡ-Ｚ][）)]$)[^）)]*[）)]?$/, '').trim();
  // 室名の後ろの【…】は但し書き（申請上の用途・仕様）。前の語だけを室名として見る
  if (!(globalThis as { __NO_NAME_BRACKET?: boolean }).__NO_NAME_BRACKET) s0 = s0.replace(/(.{2,})[【〔［].*$/, '$1').trim();
  // 「タイルデッキ：外構工事」の、工事の区分の但し書き
  if (!(globalThis as { __NO_FITTING_NOTE?: boolean }).__NO_FITTING_NOTE) s0 = s0.replace(/(.{2,})[：:][^：:]*工事$/, '$1').trim();
  if (!s0) return null;
  s0 = splitNameArea(s0);
  const n = normalizeText(s0);
  if (isProductNote(raw, n) || isFittingNote(n) || nameHead(s0) === 'note') return null;
  // 説明文: 長い、または助詞・動詞の語尾を含む
  // （「階段下１ｍくらいの収納」のような引き出し線の注記が室名になり、洋室が 2 つに割れていた: 事例03）
  const sentence = /(から|まで|ため|する|して|できる|ように|ません|ます|です|だけ|の空|を|が見|に使|予定|検討|想定|可能|くらい|ぐらい|ほどの|程度|あたり|^ここ|^この|近くに|つなが|飾る|欲しい|ほしい|希望|として|活用|^上は|^下は)/.test(n) || chanSentence(n);
  // カタカナだけの収納の名は、13 字でも室名（ウォークスルークローゼット）。切り替え: globalThis.__NO_LONG_KANA_NAME
  const kana = n.length <= 16 && /^[ァ-ヶー・]+(クローゼット|クローク|ルーム|スペース|コーナー)$/.test(n) && !(globalThis as { __NO_LONG_KANA_NAME?: boolean }).__NO_LONG_KANA_NAME;
  // 中庭の説明文（「…空を眺める中庭」）は中庭。「中庭と繋がるように」「中庭向き」は、中庭を向いた別の部屋の説明。切り替え: globalThis.__NO_COURT_TAIL
  const court = (globalThis as { __NO_COURT_TAIL?: boolean }).__NO_COURT_TAIL ? /中庭|坪庭/ : /(中庭|坪庭)([（(].*)?$/;
  if ((n.length > 12 && !kana) || (sentence && n.length > 5)) return court.test(n) ? '中庭' : null;
  // 設備・家具・寸法・申請などの注記
  if (/【|】|申請|開口\d|\d(M|MM|ｍ)$|^PS$|^MB$|洗濯機|冷蔵庫|ベンチ|テーブル|カウンター|ドラム|上部|下部|鉄骨|造作|^OPEN$|吊戸|棚$|ガラス/.test(n)) return null;
  // 建具の仕様（引き違い・透明・型板…）と家具・器具の名前（背面収納・手洗い器・カップボード…）は室名ではない
  if (/引き?違い?|片開き|両開き|片引き?|引込み?|折れ?戸|親子|^透明|型板|型ガラス|網入|LOW-?E|複層|アルミ|樹脂|障子|ふすま|襖|^FIX|床付け?|天付け?|^TW$|^APW|サーモス|^YKK|^LIXIL|クロス|見切|サッシ|ｻｯｼ|換気|框/i.test(n)) return null;
  if (/背面収納|カップボード|食器棚|^手洗い?器?$|洗面台|洗面化粧台|エアコン|^TV|テレビ|ソファ|ベッド|デスク|^机$|椅子|タンス|本棚|物干|ハンガー|下駄箱|靴箱|可動棚|枕棚|パイプ|洗濯機|乾燥機|便器|浴槽|給湯器|分電盤|換気扇|レンジ|コンロ|シンク|IH$/i.test(n)) return null;
  // 配管・置く物の注記（「排水（立上げ）」「水槽」）は室名ではない。切り替え: globalThis.__NO_PIPE_NOTE
  if (!(globalThis as { __NO_PIPE_NOTE?: boolean }).__NO_PIPE_NOTE && /^(雨|汚|雑|給|排|上|下)?(排水|給水|給湯|汚水|雨水)(管|口|桝|マス|ﾏｽ|立ち?上[げり]?)?$|^水槽$/.test(n)) return null;
  // 平面詳細図・設備図の注記（張り方向・カーテンBOX・床下エアコン・玄関ドア・点検口・煙感知器…）。元の動きに戻す切り替え: globalThis.__NO_NOTE_WORDS
  if (!(globalThis as { __NO_NOTE_WORDS?: boolean }).__NO_NOTE_WORDS && /方向$|BOX|全体に?$|ドア$|FD付?$|^床下(?!収納)|点検口|[給排]気口?$|感知器|警報器|^煙$|^AC$|^HP|薄壁|[垂タ]れ?壁|ﾀﾚ壁|腰壁|アウトセット|引き?戸$|手摺り?$|手すり$|金物$|立水栓|室外機|化粧台/i.test(n)) return null;
  // 引き出し線の行き先（「中庭照明へ」）・設備の名前・住まいの略語に無い英字 2〜3 字（LAN・ET・HB…）は室名ではない
  if (!(globalThis as { __NO_NOTE_CODES?: boolean }).__NO_NOTE_CODES) {
    if (/へ$|照明|電盤$|シリーズ|床暖房|^タレ壁/.test(n)) return null;
    if (/^(DS|PS|EPS|MB)[-‐‑–—−]\d/.test(n) && isShaftName(n)) return null;
    if (/^[A-Z]{2,3}$/.test(n) && classifyRoomName(n) == null && (isShaftName(n) || !isSpecialRoomName(n))) return null;
  }
  return s0;
}

/**
 * 部屋ではない物・寸法の注記（「収納ラック」「洗濯パン」「小窓」「階段状の扉」「床下収納」「通路850確保」「有効1100mmの廊下」）。
 * 収納・洗濯・通路などの語を含むので室名として読まれ、ホールやウォークインが注記の所で 2 つに割れていた（チケット 67）。
 * 「有効1100」「通路850」は寸法の入った注記（「UB1616」「洋室101」は室名）。切り替え: globalThis.__NO_FITTING_NOTE
 */
export function isFittingNote(name: string): boolean {
  if ((globalThis as { __NO_FITTING_NOTE?: boolean }).__NO_FITTING_NOTE) return false;
  if (/(有効|通路|幅)\d{3,}/.test(name)) return true;
  return /(ラック|洗濯パン|防水パン|窓|扉|確保)$|^床下収納庫?$|[横縦]?(すべり|滑り|辷り)(出し)?$/.test(name);
}

/**
 * 引き出し線で書いた、仕上げ・建具・設備の品名（「トイレ用フロア（…/大建）」「システムキッチン（タカラ）」「壁面収納（Dinos）」「収納（W2,700/…）」）。
 * 室名の辞書の言葉を含むので部屋の名前として読まれ、トイレ・LDK が品名の所で 2 つに割れていた（実施図。チケット 62）。
 * 切り替え: globalThis.__NO_PRODUCT_NAME
 */
export function isProductNote(raw: string, name: string): boolean {
  if ((globalThis as { __NO_PRODUCT_NAME?: boolean }).__NO_PRODUCT_NAME) return false;
  if (/用(フロア|床材?|手摺)|^システム(キッチン|収納)|^壁面収納|^スリッパ収納|水栓(柱|金具)?$|^壁開口|^ニッチ|合板|カーペット|下地|モルタル|膳板|タオル(掛|リング|バー)|(ステンレス|外)流し$|シェード$|ブラケット$|コントロール$|センサー|ヒートポンプ|エコキュート|コンディショナー?$|シンボルツリー|屋根線|位置確認|図参照$|^(テラス|雨|網|格子|親子|すべり|辷り)戸$/.test(name)) return true;
  // 括弧の中が、品番・大きさ・メーカー（英字の名前、「/」で区切った物）
  const m = raw.normalize('NFKC').match(/[(]([^)]*)[)]?\s*$/);
  if (!m || /帖|畳|㎡|m2|CH|FL|坪/i.test(m[1])) return false;
  return /[WDHLt]\s?=?\s?\d{2}|^[A-Za-z]{4,}$|.\/[^\d]/.test(m[1]);
}

/** 室名らしい短い語（説明文・寸法・記号は除く） */
export function looksLikeRoomName(raw: string): boolean {
  const s = normalizeText(raw);
  if (s.length < 2 || s.length > 10) return false;
  if (/[。、，,：:！!？?「」『』]/.test(s)) return false;
  if (/^[\d.,+\-×XW*＊()（）]+$/.test(s)) return false;
  if (/\d{3,}/.test(s)) return false;
  // 数字＋単位だけの注記（角度「16度」＝建物の振れ・勾配「4寸」・「2階」「3段」・台数・長さ・面積）は室名ではない。
  // 斜めに振れた棟の角度の注記が室名になり、その区画（棟の間の庭）が部屋として床面積に入っていた（どちらかの切り替えで元の動き）
  const unitOff = globalThis as { __NO_UNIT_NOTE_NAME?: boolean; __NO_UNIT_LABELS?: boolean };
  if (!unitOff.__NO_UNIT_NOTE_NAME && !unitOff.__NO_UNIT_LABELS && /^[\d.]+(度|°|寸|寸勾配|%|段|階|帖|畳|坪|mm|MM|㎜|CM|m|M|㎡|M2|台|本|枚|個)$/.test(s)) return false;
  if (/^(UP|DN|FIX|FL|GL|CH|H=|W=|PS|MB|SK|冷|W\d)/.test(s)) return false;
  if (/境界|道路|隣地|通り芯|芯|^GL|天井|床補強|予定|参考|将来|スロープ|想定|程度|ライン|シャッター/.test(s)) return false;
  // 日本語を含む語、または英字のみの略称
  if (/^※/.test(raw.trim())) return false;
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(s) || /^[A-Z]{2,5}$/.test(s);
}

/**
 * 吹抜の範囲: 「吹抜」の文字を含み、対角線（×印）が引かれた長方形。
 * 吹抜は手すり・腰壁の細い線で描かれ壁として拾えないため、×印から範囲を求める。
 */
/** 吹抜の範囲。byText = ×印が無く、「吹抜」の文字のまわりの線・壁から決めた範囲 */
export type VoidRect = BBox & { byText?: boolean };
export function voidRectangles(plan: { traced?: boolean; segs: Seg[]; texts: MmText[]; walls?: { a: Vec2; b: Vec2 }[] }, level?: number): VoidRect[] {
  // 1 階の「上部吹抜」は、天井が無い（上が吹抜）というだけで、床はある部屋。×印の範囲を吹抜の区画にすると、
  // リビングが「吹抜」になったり、LDK が 2 つに割れたりしていた（チケット 67）。切り替え: globalThis.__NO_UPPER_VOID
  const above = level != null && level <= 1 && !(globalThis as { __NO_UPPER_VOID?: boolean }).__NO_UPPER_VOID;
  const voidTexts = plan.texts.filter((t) => /吹抜|吹き抜け|VOID/i.test(t.str) && !(above && /上部|上は|上階/.test(t.str)));
  // 画像の図面は、×印に重なった「吹抜」の字が読めないことが多い: 2 階以上の 3㎡ 以上の×印は、字が無くても吹抜とみる。切り替え: globalThis.__NO_SCAN_VOID
  const byShape = !!plan.traced && level != null && level >= 2 && !(globalThis as { __NO_SCAN_VOID?: boolean }).__NO_SCAN_VOID;
  if (!voidTexts.length && !byShape) return [];
  // 斜めの線（文字の部分などで途切れたものは、同じ直線上でつなぐ）
  const raw = plan.segs.filter((sg) => {
    const L = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
    if (L < 30) return false;
    const a = Math.abs(Math.atan2(sg.b.y - sg.a.y, sg.b.x - sg.a.x)) % (Math.PI / 2);
    return a > 0.25 && a < Math.PI / 2 - 0.25;
  });
  // 長い断片を基準線にして、その直線上（40mm 以内）の断片を 700mm までの隙間でつなぐ
  const used = new Uint8Array(raw.length);
  const order = raw.map((_, i) => i).sort((i, j) => Math.hypot(raw[j].b.x - raw[j].a.x, raw[j].b.y - raw[j].a.y) - Math.hypot(raw[i].b.x - raw[i].a.x, raw[i].b.y - raw[i].a.y));
  const diag: { a: Vec2; b: Vec2 }[] = [];
  for (const i of order) {
    if (used[i]) continue;
    const S = raw[i];
    const L = Math.hypot(S.b.x - S.a.x, S.b.y - S.a.y);
    if (L < 250) break;
    const u = { x: (S.b.x - S.a.x) / L, y: (S.b.y - S.a.y) / L };
    const off = (q: Vec2) => Math.abs((q.x - S.a.x) * -u.y + (q.y - S.a.y) * u.x);
    const tt = (q: Vec2) => (q.x - S.a.x) * u.x + (q.y - S.a.y) * u.y;
    const ivs: [number, number, number][] = [];
    raw.forEach((q, j) => {
      if (off(q.a) < 40 && off(q.b) < 40) ivs.push([Math.min(tt(q.a), tt(q.b)), Math.max(tt(q.a), tt(q.b)), j]);
    });
    ivs.sort((p, q) => p[0] - q[0]);
    let lo = 0;
    let hi = L;
    let grew = true;
    while (grew) {
      grew = false;
      for (const [a, b] of ivs) {
        if (b > hi && a <= hi + 700) (hi = b), (grew = true);
        if (a < lo && b >= lo - 700) (lo = a), (grew = true);
      }
    }
    for (const [a, b, j] of ivs) if (a >= lo - 1 && b <= hi + 1) used[j] = 1;
    if (hi - lo >= 1500) diag.push({ a: { x: S.a.x + u.x * lo, y: S.a.y + u.y * lo }, b: { x: S.a.x + u.x * hi, y: S.a.y + u.y * hi } });
  }
  // 短い破線だけの×印（dashDiagonals.ts）
  const solid = diag.length;
  diag.push(...dashDiagonals(raw.filter((_, j) => !used[j])));
  const out: VoidRect[] = [];
  // 階段の回り込みの内側だけの小さな×印（1 本は角から角、もう 1 本は階段の上まで延びた大きな×印の一部）。切り替え: globalThis.__NO_VOID_INNER
  if (!(globalThis as { __NO_VOID_INNER?: boolean }).__NO_VOID_INNER)
    for (const A of diag)
      for (const B of diag) {
        if (A === B) continue;
        const bb = innerCross(A, B);
        if (bb && voidTexts.some((t) => !/上部/.test(t.str) && t.x > bb.minX && t.x < bb.maxX && t.y > bb.minY && t.y < bb.maxY)) out.push(bb);
      }
  for (let i = 0; i < diag.length; i++) {
    for (let j = i + 1; j < diag.length; j++) {
      const A = diag[i];
      const B = diag[j];
      const pts = [A.a, A.b, B.a, B.b];
      // 線の端が欠けたり延びたりしていても、交点のまわりの 4 枚の壁の対角線に当たるなら、壁で囲まれた範囲
      const walled = byShape ? crossInWalls(A, B, plan.walls ?? []) : null;
      const bb = walled ?? bboxOf(pts);
      if (bb.maxX - bb.minX < 1200 || bb.maxY - bb.minY < 1200) continue;
      // 4点がそれぞれ長方形の角にある（＝2本の対角線）
      const tol = 200;
      const corners = [
        { x: bb.minX, y: bb.minY },
        { x: bb.maxX, y: bb.minY },
        { x: bb.maxX, y: bb.maxY },
        { x: bb.minX, y: bb.maxY },
      ];
      // 4つの角のうち3つ以上に対角線の端がある（片方の線が家具・階段で途切れていても可）
      if (!walled && !areDiagonalsOf(A, B, bb) && corners.filter((c) => pts.some((q) => Math.abs(q.x - c.x) < tol && Math.abs(q.y - c.y) < tol)).length < 3) continue;
      // 2本は交差している
      const cr = (p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2) => {
        const d = (p1.x - p0.x) * (q1.y - q0.y) - (p1.y - p0.y) * (q1.x - q0.x);
        if (Math.abs(d) < 1e-9) return false;
        const t = ((q0.x - p0.x) * (q1.y - q0.y) - (q0.y - p0.y) * (q1.x - q0.x)) / d;
        const v = ((q0.x - p0.x) * (p1.y - p0.y) - (q0.y - p0.y) * (p1.x - p0.x)) / d;
        return t > 0.05 && t < 0.95 && v > 0.05 && v < 0.95;
      };
      if (!cr(A.a, A.b, B.a, B.b)) continue;
      const inside = (t: Vec2) => t.x > bb.minX && t.x < bb.maxX && t.y > bb.minY && t.y < bb.maxY;
      if (!voidTexts.some((t) => inside(t) && !(j >= solid && /上部/.test(t.str))) && !(byShape && (bb.maxX - bb.minX) * (bb.maxY - bb.minY) >= 3e6 && !plan.texts.some((t) => inside(t) && /天井|点検|収納/.test(t.str)))) continue;
      if (out.some((o) => Math.abs(o.minX - bb.minX) < 200 && Math.abs(o.minY - bb.minY) < 200)) continue;
      out.push(bb);
    }
  }
  // × 印の無い吹抜（事例37の 2 階: 白い長方形に「吹抜」の文字だけで、ホールとの境は手すりの細い線）:
  // 文字の上下左右で最も近い細い線（手すり・腰壁）または壁を 4 辺とする長方形。4 辺とも 8 割以上が線で囲まれ、中にほかの室名が無いもの。
  // 1 階の「上部吹抜」（破線の範囲）は対象外（2 階以上の「吹抜」だけ）
  if (level == null || level >= 2) {
    type Ln = { o: number; t0: number; t1: number };
    const H: Ln[] = [];
    const V: Ln[] = [];
    const addLn = (a: Vec2, b: Vec2) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 300) return;
      if (Math.abs(b.y - a.y) < L * 0.02) H.push({ o: (a.y + b.y) / 2, t0: Math.min(a.x, b.x), t1: Math.max(a.x, b.x) });
      else if (Math.abs(b.x - a.x) < L * 0.02) V.push({ o: (a.x + b.x) / 2, t0: Math.min(a.y, b.y), t1: Math.max(a.y, b.y) });
    };
    for (const s of plan.segs) if (!s.dashed) addLn(s.a, s.b);
    for (const w of plan.walls ?? []) addLn(w.a, w.b);
    const covered = (lines: Ln[], o: number, t0: number, t1: number) => {
      const ivs = lines
        .filter((l) => Math.abs(l.o - o) <= 60 && l.t1 > t0 && l.t0 < t1)
        .map((l) => [Math.max(t0, l.t0), Math.min(t1, l.t1)] as [number, number])
        .sort((p, q) => p[0] - q[0]);
      let s = 0;
      let cur = -Infinity;
      for (const [a, b] of ivs) {
        const a2 = Math.max(a, cur);
        if (b > a2) {
          s += b - a2;
          cur = b;
        }
      }
      return s;
    };
    const isRoomLabel = (s: string) => /[぀-ヿ㐀-鿿]{2,}/.test(s) && !/吹抜|吹き抜け|手摺|手すり|腰壁|笠木|勾配|天井|ガラス|窓/.test(s);
    for (const t of voidTexts) {
      if (!/^(吹抜|吹き抜け|VOID)$/i.test(t.str.replace(/\s/g, ''))) continue;
      if (out.some((o) => t.x > o.minX && t.x < o.maxX && t.y > o.minY && t.y < o.maxY)) continue;
      const above = H.filter((l) => l.o < t.y - 150 && l.t0 <= t.x && l.t1 >= t.x).sort((p, q) => q.o - p.o)[0];
      const below = H.filter((l) => l.o > t.y + 150 && l.t0 <= t.x && l.t1 >= t.x).sort((p, q) => p.o - q.o)[0];
      const left = V.filter((l) => l.o < t.x - 150 && l.t0 <= t.y && l.t1 >= t.y).sort((p, q) => q.o - p.o)[0];
      const right = V.filter((l) => l.o > t.x + 150 && l.t0 <= t.y && l.t1 >= t.y).sort((p, q) => p.o - q.o)[0];
      if (!above || !below || !left || !right) continue;
      const bb: BBox = { minX: left.o, maxX: right.o, minY: above.o, maxY: below.o };
      const w = bb.maxX - bb.minX;
      const h = bb.maxY - bb.minY;
      if (w < 1200 || h < 1200 || w * h > 60e6) continue;
      if (covered(H, bb.minY, bb.minX, bb.maxX) < w * 0.8 || covered(H, bb.maxY, bb.minX, bb.maxX) < w * 0.8 || covered(V, bb.minX, bb.minY, bb.maxY) < h * 0.8 || covered(V, bb.maxX, bb.minY, bb.maxY) < h * 0.8) continue;
      if (plan.texts.some((q) => q !== t && q.x > bb.minX + 100 && q.x < bb.maxX - 100 && q.y > bb.minY + 100 && q.y < bb.maxY - 100 && isRoomLabel(q.str))) continue;
      out.push(Object.assign(bb, { byText: true }));
    }
  }
  return out;
}

/** 線分が通るセル（太さ1セル） */
function lineCells(grid: Grid, a: Vec2, b: Vec2): number[] {
  const [x0, y0] = grid.cellOf(a);
  const [x1, y1] = grid.cellOf(b);
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n);
    const y = Math.round(y0 + ((y1 - y0) * i) / n);
    if (x < 0 || y < 0 || x >= grid.w || y >= grid.h) continue;
    out.push(y * grid.w + x);
    // 斜めの抜けを防ぐため隣も塞ぐ
    if (x + 1 < grid.w) out.push(y * grid.w + x + 1);
  }
  return out;
}

/**
 * 室名が2つ以上入った区画を、壁から壁へ渡る線（収納の戸・間仕切り・出入口の線）で分ける。
 * 線で区切ると室名が別々になる場合だけ採用するので、カウンターなどで部屋を誤って割ることはない。
 */
function splitMergedRegions(grid: Grid, plan: PlanData, marks: readonly PassMark[] = [], doors: { a: Vec2; b: Vec2 }[] = []): boolean {
  const names = plan.texts
    .map((t) => ({ t, nm: cleanRoomName(t.str) }))
    .filter((o) => o.nm && classifyRoomName(o.nm) != null)
    .map((o) => ({ x: o.t.x, y: o.t.y, nm: o.nm!, type: classifyRoomName(o.nm!)!, tatami: undefined as number | undefined }));
  // 洗濯機の置き場の札「洗」は、ほかに水まわりの室名があれば室名ではない（ランドリーが札の所で 2 つに割れていた）。切り替え: __NO_PRODUCT_NAME
  if (!(globalThis as { __NO_PRODUCT_NAME?: boolean }).__NO_PRODUCT_NAME && names.some((n) => n.type === 'washroom' && n.nm !== '洗'))
    for (let i = names.length - 1; i >= 0; i--) if (names[i].nm === '洗') names.splice(i, 1);
  if (names.length < 2) return false;
  const partitions = futurePartitions(plan.segs);
  // 候補の線ごとの塗り広げ（regionCut.ts）。同じ配列を使い回す
  const cut = new RegionCut(grid.w, grid.h);
  // 室名のそばの帖数（「6帖」「40.1帖」）: 区切りの候補が複数あるとき、帖数に合う面積になる線を選ぶ
  for (const t of plan.texts) {
    const area = parseAreaLabel(t.str);
    const tatami = area?.tatami ?? (area?.m2 ? area.m2 / 1.62 : undefined);
    if (!tatami) continue;
    const near = names
      .map((n) => ({ n, d: Math.hypot(n.x - t.x, n.y - t.y) }))
      .filter((o) => o.d < 1500)
      .sort((a, b) => a.d - b.d)[0];
    if (near && near.n.tatami == null) near.n.tatami = tatami;
  }
  /**
   * 0.6㎡ 未満でも分ける側: 収納の名前だけが入った内法 0.15㎡ 以上の区画（半間の物入。部屋にする下限と同じ）。
   * 前は下限にかかって、物入のすぐ前の短い線を使えず、離れた所の線でホールを割っていた。切り替え: globalThis.__NO_SMALL_STORE_CUT
   */
  const smallStore = (area: number, side: () => typeof names): boolean => {
    if (area < 0.15 || (globalThis as { __NO_SMALL_STORE_CUT?: boolean }).__NO_SMALL_STORE_CUT) return false;
    const ns = side();
    return ns.length > 0 && ns.every((n) => n.type === 'storage' || n.type === 'closet');
  };
  let changed = false;
  for (let iter = 0; iter < 6; iter++) {
    const { labels, sizes } = grid.labelComponents();
    const byLabel = new Map<number, typeof names>();
    for (const n of names) {
      const [cx, cy] = grid.cellOf(n);
      if (cx < 0 || cy < 0 || cx >= grid.w || cy >= grid.h) continue;
      const l = labels[cy * grid.w + cx];
      if (!l) continue;
      if (!byLabel.has(l)) byLabel.set(l, []);
      byLabel.get(l)!.push(n);
    }
    let any = false;
    for (const [l, ns] of byLabel) {
      const distinct = ns.filter((n, i) => ns.findIndex((m) => m.nm === n.nm) === i);
      if (distinct.length < 2) continue;
      // 区画の範囲
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < labels.length; i++)
        if (labels[i] === l) {
          const x = i % grid.w;
          const y = (i / grid.w) | 0;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      const p0 = grid.centerOf(minX, minY);
      const p1 = grid.centerOf(maxX, maxY);
      const nearWall = (q: Vec2) => {
        const [x, y] = grid.cellOf(q);
        for (let dy = -4; dy <= 4; dy++)
          for (let dx = -4; dx <= 4; dx++) {
            const v = grid.get(x + dx, y + dy);
            if (v === WALL) return true;
          }
        return false;
      };
      const cands = plan.segs.filter((sg) => {
        const L = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
        if (L < 350 || L > 5000) return false;
        const m = { x: (sg.a.x + sg.b.x) / 2, y: (sg.a.y + sg.b.y) / 2 };
        if (m.x < p0.x || m.x > p1.x || m.y < p0.y || m.y > p1.y) return false;
        const [mx, my] = grid.cellOf(m);
        if (labels[my * grid.w + mx] !== l) return false;
        return nearWall(sg.a) && nearWall(sg.b);
      });
      // 区切りの候補: 図面の線（戸・間仕切り）と、壁の端からその壁の向きに延ばして 2m 以内で別の壁に当たる線
      // （戸の開口・壁の端にある出入口。収納の折れ戸や、壁の端と直角の壁の間の出入口がこれで閉じる）
      // pen = 部屋の境らしくない線（壁の続きでも框でもない）を後回しにする長さ（splitChoice.ts）
      const candCells: { cells: number[]; L: number; maxPiece: number; pen: number }[] = cands.map((sg) => ({
        cells: lineCells(grid, sg.a, sg.b),
        L: Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y),
        maxPiece: Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y),
        pen: 0,
      }));
      // 将来の間仕切り（壁の厚みの 2 本の破線。futurePartition.ts）: 個室どうしの間なら、2m より長くても区切りに使う
      const future = new Set<number[]>();
      for (const f of partitions) {
        const m = { x: (f.a.x + f.b.x) / 2, y: (f.a.y + f.b.y) / 2 };
        const [mx, my] = grid.cellOf(m);
        if (grid.get(mx, my) == null || labels[my * grid.w + mx] !== l) continue;
        const L = Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y);
        const u = { x: (f.b.x - f.a.x) / L, y: (f.b.y - f.a.y) / L };
        // 破線の端は壁の面の手前で切れるので、15cm まで壁のほうへ延ばす
        const reach = (q: Vec2, sgn: number): Vec2 | null => {
          for (let k = 0; k <= 150; k += grid.res) {
            const e = { x: q.x + u.x * sgn * k, y: q.y + u.y * sgn * k };
            const [x, y] = grid.cellOf(e);
            if (grid.get(x, y) === WALL) return e;
          }
          return null;
        };
        const a = reach(f.a, -1);
        const b = reach(f.b, 1);
        if (!a || !b) continue;
        const cells = lineCells(grid, a, b);
        future.add(cells);
        candCells.push({ cells, L, maxPiece: L, pen: 0 });
      }
      // 通り口の印が横切る所（戸の線が読めていなくても、人が通る建具がある = 部屋の境）
      const byMark = new Map<number[], { a: Vec2; b: Vec2 }>();
      for (const m of marks) {
        const c = markCut(m, (q) => { const [x, y] = grid.cellOf(q); return grid.get(x, y) === WALL; }, grid.res);
        if (!c) continue;
        const [mx, my] = grid.cellOf({ x: (m.a.x + m.b.x) / 2, y: (m.a.y + m.b.y) / 2 });
        if (grid.get(mx, my) == null || labels[my * grid.w + mx] !== l) continue;
        const cells = lineCells(grid, c.a, c.b);
        const L = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
        byMark.set(cells, c);
        candCells.push({ cells, L, maxPiece: L, pen: -L / 2 });
      }
      /** 壁の端から延ばした線（同じ行・列ごとに集め、壁をはさんで一直線に並ぶものはまとめて 1 本の仮想の間仕切りにする） */
      const extended: { cells: number[]; L: number; axis: 'h' | 'v'; line: number; from: number; to: number }[] = [];
      {
        const maxLen = Math.round(2730 / grid.res);
        const dirs = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        const seenKey = new Set<string>();
        const x0 = Math.max(0, minX - 1);
        const x1 = Math.min(grid.w - 1, maxX + 1);
        const y0 = Math.max(0, minY - 1);
        const y1 = Math.min(grid.h - 1, maxY + 1);
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const i = y * grid.w + x;
            if (grid.data[i] !== WALL) continue;
            for (const [dx, dy] of dirs) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= grid.w || ny >= grid.h) continue;
              if (labels[ny * grid.w + nx] !== l) continue;
              const px = x - dx;
              const py = y - dy;
              if (px < 0 || py < 0 || px >= grid.w || py >= grid.h) continue;
              if (grid.data[py * grid.w + px] !== WALL) continue;
              // 同じ壁の端（厚みぶんの並び）は 4 セルごとに 1 本
              const key = `${dx},${dy},${dx ? x : y},${Math.floor((dx ? y : x) / 4)}`;
              if (seenKey.has(key)) continue;
              seenKey.add(key);
              const cells: number[] = [];
              let cx = nx;
              let cy = ny;
              let hit = false;
              for (let k = 0; k < maxLen; k++) {
                const c = cy * grid.w + cx;
                if (grid.data[c] === WALL) {
                  hit = true;
                  break;
                }
                if (labels[c] !== l) break;
                cells.push(c);
                cx += dx;
                cy += dy;
                if (cx < 0 || cy < 0 || cx >= grid.w || cy >= grid.h) break;
              }
              if (hit && cells.length >= 2) {
                const pen = loosePenalty(wallRunBeyond((p, q) => grid.get(p, q) === WALL, [x, y], [cx, cy], [dx, dy], grid.res));
                candCells.push({ cells, L: cells.length * grid.res, maxPiece: cells.length * grid.res, pen });
                const axis = dx ? 'h' : 'v';
                const ts = cells.map((c) => (axis === 'h' ? c % grid.w : Math.floor(c / grid.w)));
                extended.push({ cells, L: cells.length * grid.res, axis, line: axis === 'h' ? ny : nx, from: Math.min(...ts), to: Math.max(...ts) });
              }
            }
          }
        // 同じ直線上で、間が壁だけの延長線どうしをつなぐ（LDK と洗面脱衣室・ホールが壁なしで続く間取りで、
        // 中庭や玄関の壁をはさんで一直線に並ぶ壁の端から「見えない間仕切り」を引く）
        const byLine = new Map<string, typeof extended>();
        for (const e of extended) {
          const k = `${e.axis}:${e.line}`;
          if (!byLine.has(k)) byLine.set(k, []);
          byLine.get(k)!.push(e);
        }
        for (const [k, list] of byLine) {
          if (list.length < 2) continue;
          const axis = k[0] as 'h' | 'v';
          list.sort((a, b) => a.from - b.from);
          let run: typeof extended = [list[0]];
          const flush = () => {
            if (run.length >= 2) {
              const cells = [...new Set(run.flatMap((r) => r.cells))];
              candCells.push({ cells, L: cells.length * grid.res, maxPiece: Math.max(...run.map((r) => r.L)), pen: 0 });
            }
          };
          for (let i = 1; i < list.length; i++) {
            const prev = run[run.length - 1];
            const cur = list[i];
            // 間のセルが全部壁なら同じ仮想線
            let wallOnly = cur.from > prev.to;
            for (let t = prev.to + 1; wallOnly && t < cur.from; t++) {
              const c = axis === 'h' ? list[0].line * grid.w + t : t * grid.w + list[0].line;
              if (grid.data[c] !== WALL) wallOnly = false;
            }
            if (wallOnly && cur.from - prev.to <= Math.round(6000 / grid.res)) run.push(cur);
            else {
              flush();
              run = [cur];
            }
          }
          flush();
        }
      }
      // 室名どうしを分ける線のうち、小さい側が 0.6㎡ 以上で最も短いもの。
      // 1 本の線で分けられないときだけ、壁をはさんで一直線に並ぶ延長線の組（仮想の間仕切り）を使い、
      // 帖数が書いてあれば両側の面積が帖数に合う組を選ぶ
      let best: { cells: number[]; score: number } | null = null;
      const total = sizes[l] ?? 0;
      const A = distinct[0];
      for (const B of distinct.slice(1)) {
        const [ax, ay] = grid.cellOf(A);
        const [bx, by] = grid.cellOf(B);
        cut.begin(labels, l, ay * grid.w + ax, by * grid.w + bx);
        // 収納・トイレ・個室が他の部屋と一続きになっているときは、1.5 間までの線も使う（普通の戸は 2m まで）
        const strict = mustSeparate(A.type, B.type);
        for (const pass of [0, 1] as const) {
        for (const cd of candCells) {
          const combo = cd.L > cd.maxPiece + 1;
          if (combo !== (pass === 1)) continue;
          if (combo) {
            if (cd.maxPiece > (strict ? 2730 : 2000) || cd.L > 6000) continue;
          } else if (cd.L > 2000 && !strict && !(future.has(cd.cells) && isPrivate(A.type) && isPrivate(B.type))) continue;
          const cells = cd.cells;
          // 帖数の照合は点を足すだけなので、線の長さだけでもう今の候補に負けている線は、塗り広げるまでもない
          // 壁の続きでない線の後回し（pen > 0）は、面積が書いてある帖数にぴったり合えば取り消すので、まだ足さない
          const base = combo ? Math.round(cd.L / 300) * 300 * 10 : cd.L + Math.min(0, cd.pen);
          if (best && base >= best.score && !regionCutOff()) continue;
          // A から塗り広げて B に届くなら、この線では分かれていない（線が室名の上に乗るときも使わない）
          const count = cut.sideOf(cells);
          if (count == null) continue;
          const area = (count * grid.res * grid.res) / 1e6;
          if (area < 0.6 && !smallStore(area, () => ns.filter((n) => { const [x, y] = grid.cellOf(n); return cut.inSide(y * grid.w + x); }))) continue;
          // 帖数との照合（延長線の組だけ）: A 側・B 側それぞれ、室名が 1 種類だけで帖数が分かるときは面積のずれを見る
          // （線の長さが同じ候補どうしの決め手。長さが違えば短い線が優先）
          let score = base;
          const sideA = ns.filter((n) => {
            const [x, y] = grid.cellOf(n);
            return cut.inSide(y * grid.w + x);
          });
          const sideB = ns.filter((n) => !sideA.includes(n));
          const otherArea = ((total - count - cells.length) * grid.res * grid.res) / 1e6;
          let fits = false;
          for (const [side, ar] of [[sideA, area], [sideB, otherArea]] as [typeof ns, number][]) {
            const kinds = [...new Set(side.map((n) => n.nm))];
            if (kinds.length !== 1) continue;
            const tat = side.find((n) => n.tatami != null)?.tatami;
            if (tat == null) continue;
            const err = Math.abs(ar - tat * 1.62) / (tat * 1.62);
            if (combo) score += Math.min(2999, err * 3000);
            else if (err < TATAMI_FIT) fits = true;
          }
          if (!combo && cd.pen > 0 && !fits) score += cd.pen;
          if (!best || score < best.score) best = { cells, score };
        }
        if (best) break;
        }
        if (best) break;
      }
      if (best) {
        const cs = best.cells;
        (globalThis as { __splitTrace?: string[] }).__splitTrace?.push(`${distinct.map((n) => n.nm).join('/')} : ${Math.round(best.score)} ${JSON.stringify([cs[0], cs[cs.length - 1]].map((c) => grid.centerOf(c % grid.w, (c / grid.w) | 0)).map((q) => [Math.round(q.x), Math.round(q.y)]))}`);
        const door = byMark.get(best.cells);
        if (door) doors.push(door);
        for (const i of best.cells) grid.data[i] = WALL;
        any = true;
        changed = true;
      }
    }
    if (!any) break;
  }
  return changed;
}

/** 壁の両端（腰壁・手すり壁は除く） */
function wallEndsOf(walls: WWall[]): WallEnd[] {
  const at = (w: WWall, t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  return walls.filter((w) => w.topMm == null).flatMap((w) => [{ p: at(w, w.t1), dir: w.u, d: w.d }, { p: at(w, w.t0), dir: { x: -w.u.x, y: -w.u.y }, d: w.d }]);
}

/** 広さ（帖数・㎡）の書かれた、屋内の部屋。広さの字は、いちばん近い室名のもの */
function labeledRooms(plan: PlanData): LabeledRoom[] {
  const names = plan.texts
    .map((t) => ({ t, nm: cleanRoomName(t.str) }))
    .filter((o) => o.nm && classifyRoomName(o.nm) != null)
    .map((o) => ({ x: o.t.x, y: o.t.y, nm: o.nm!, type: classifyRoomName(o.nm!)!, m2: 0, d: Infinity }));
  for (const t of plan.texts) {
    const ar = parseAreaLabel(t.str);
    const m2 = ar?.m2 ?? (ar?.tatami ? ar.tatami * 1.62 : undefined);
    if (!m2) continue;
    const near = names.map((n) => ({ n, d: Math.hypot(n.x - t.x, n.y - t.y) })).filter((o) => o.d < 1500).sort((p, q) => p.d - q.d)[0];
    if (near && near.d < near.n.d) (near.n.m2 = m2), (near.n.d = near.d);
  }
  return names.filter((n) => n.m2 >= 1.62 && !(['stairs', 'void', 'garage', 'entrance'] as RoomType[]).concat(OUTDOOR_TYPES).includes(n.type)).map((n) => ({ name: n.nm, p: { x: n.x, y: n.y }, m2: n.m2 }));
}

/** 帖数に足りない部屋の、通り口の印の無い開口（幅 2.4m 以上。キッチンの台の縁などの細い線だけ）を外す（areaFit.ts の openShortRooms） */
function openShortRoomGaps(grid: Grid, plan: PlanData, walls: WWall[], marks: readonly PassMark[], unmarked: ReadonlySet<DetectedOpening>, level: number, warnings: string[]): void {
  if ((globalThis as { __NO_SHORT_ROOM?: boolean }).__NO_SHORT_ROOM) return;
  const rooms = labeledRooms(plan);
  if (!rooms.length) return;
  const at = (w: WWall, t: number, o = 0): Vec2 => ({ x: w.u.x * t + w.n.x * (w.o + o), y: w.u.y * t + w.n.y * (w.o + o) });
  const gaps: (ShortGap & { wall: WWall; span: [number, number] })[] = [];
  for (const wall of walls)
    for (const op of wall.openings) {
      if ((op.kind !== 'open' && !unmarked.has(op)) || op.t1 - op.t0 < 2400) continue;
      // 開口の升（ほかの壁と、この壁の残りの部分は除く）
      const mask = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
      mask.fillThickSegment(at(wall, op.t0), at(wall, op.t1), wall.d, 2);
      for (const w of walls) if (w !== wall) mask.fillThickSegment(w.a, w.b, w.d, 0);
      for (const [lo, hi] of [[wall.t0, op.t0], [op.t1, wall.t1]]) if (hi - lo > 20) mask.fillThickSegment(at(wall, lo), at(wall, hi), wall.d, 0);
      const cells: number[] = [];
      for (let i = 0; i < mask.data.length; i++) if (mask.data[i] === 2 && grid.data[i] === WALL) cells.push(i);
      const m = (op.t0 + op.t1) / 2;
      const off = wall.d / 2 + 3 * grid.res;
      if (cells.length) gaps.push({ cells, sides: [at(wall, m, off), at(wall, m, -off)], wall, span: [op.t0, op.t1] });
    }
  const thick = walls.map((w) => w.d).sort((p, q) => p - q);
  const names = plan.texts.map((t) => ({ t, nm: cleanRoomName(t.str) })).filter((o) => o.nm && classifyRoomName(o.nm) != null);
  const broken = (labels: Int32Array): number => {
    const by = new Map<number, Set<string>>();
    for (const { t, nm } of names) {
      const l = labelNear(grid, labels, t);
      if (l) (by.get(l) ?? by.set(l, new Set()).get(l)!).add(nm!);
    }
    return [...by.values()].reduce((n, set) => n + set.size - 1, 0);
  };
  const stairsIn = (labels: Int32Array, l: number) => plan.texts.some((t) => (parseStairMark(t.str) || classifyRoomName(cleanRoomName(t.str) ?? '') === 'stairs') && labelNear(grid, labels, t) === l);
  const trace = (globalThis as { __roomTrace?: string[] }).__roomTrace;
  const open = openShortRooms(grid, rooms, gaps, thick[thick.length >> 1] ?? 120, (g) => splitMergedRegions(g, plan, marks), broken, stairsIn, trace);
  for (const k of open) {
    const gp = gaps[k];
    for (const c of gp.cells) grid.data[c] = FREE;
    // 同じ壁の 2 か所目は、切り分けた後の壁から探す
    const w = walls.includes(gp.wall) ? gp.wall : walls.find((q) => q.g === gp.wall.g && q.o === gp.wall.o && q.t0 <= gp.span[0] + 1 && q.t1 >= gp.span[1] - 1);
    if (w) cutWallSpans(walls, w, [gp.span]);
    trace?.push(`${level}F 帖数に合うように開口（${Math.round(gp.span[1] - gp.span[0])}mm）を外した`);
    warnings.push(`${level}階: 戸の描かれていない開口の先までで図面の帖数に合うので、1 つの部屋として読みました`);
  }
}

/**
 * 玄関とホールの境を、上がり框（平行な 2 本線の連なり）で決める。
 * 玄関とホールの間に読めている壁のうち、線が 1 本も描かれていない区間と、框の線が突き抜けている弱い開口（芯の延長・床の目地）は、框で分かれるなら取り除く
 */
function cutAtEntranceStep(grid: Grid, plan: PlanData, walls: WWall[], segs: Seg[], level: number): number[][] {
  const nameless: number[][] = [];
  const names = plan.texts
    .map((t) => ({ x: t.x, y: t.y, nm: cleanRoomName(t.str) }))
    .filter((o) => o.nm && classifyRoomName(o.nm) != null)
    .map((o) => ({ ...o, type: classifyRoomName(o.nm!)! }));
  const entrances = names.filter((n) => n.type === 'entrance' && !/ホール/.test(n.nm!));
  if (!entrances.length) return nameless;
  const { w, h, res } = grid;
  const idx = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1;
  };
  const trace = (globalThis as { __roomTrace?: string[] }).__roomTrace;
  const wallPoint = (wl: WWall, t: number): Vec2 => ({ x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o });
  const barrier = new Uint8Array(w * h);
  const pieces = stepPieces(segs);
  paintBarrier(grid, barrier, pieces);
  const m2 = (n: number) => (n * res * res) / 1e6;
  for (const e of entrances) {
    const { labels } = grid.labelComponents();
    const ei = idx(e);
    const l = ei >= 0 ? labels[ei] : 0;
    if (!l) continue;
    const at = (p: Vec2) => (idx(p) >= 0 ? labels[idx(p)] : 0);
    // 相手: ホール・廊下の名前のある区画か、名前の無い区画（「ホール」と書かない図面）
    const named = new Set(names.filter((n) => n.type !== 'hall').map((n) => at(n)));
    const isHall = (q: number) => q > 0 && !named.has(q);
    // 壁の根拠の無い区間（線が描かれていない・框が突き抜けている）で玄関と隣り合うホールを、いったん 1 つの床にして見る
    const opened: { wl: WWall; span: [number, number] }[] = [];
    const extra = new Set<number>();
    const joined = new Set([l]);
    // （玄関と同じ区画にもうホールの名前があれば、壁には触らない）
    const together = names.some((n) => n.type === 'hall' && at(n) === l);
    for (const wl of together ? [] : walls) {
      const off = wl.d / 2 + 2.5 * res;
      // 框の線が突き抜けている弱い「窓・開口」（床の目地・芯の線が根拠）も、壁ではない
      const crossed = wl.openings.filter((op) => op.confidence <= 0.7 && op.kind !== 'door' && pieces.some((p) => crossesWall(wl, op, p))).map((op) => [op.t0, op.t1] as [number, number]);
      for (const [g0, g1] of [...linelessSpans(wl, segs), ...crossed]) {
        const to = new Map<number, number[]>();
        for (let t = g0 + 50; t < g1; t += 100) {
          const p = wallPoint(wl, t);
          const la = at({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off });
          const lb = at({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off });
          const o = la === l ? lb : lb === l ? la : 0;
          if (o !== l && isHall(o)) to.set(o, [...(to.get(o) ?? []), t]);
        }
        const best = [...to.entries()].sort((p, q) => q[1].length - p[1].length)[0];
        if (!best || best[1].length * 100 < 500) continue;
        joined.add(best[0]);
        // 玄関とホールの間の部分だけ（同じ区間の先が、ほかの部屋の壁のことがある）
        const [t0, t1] = [Math.max(g0, best[1][0] - 150), Math.min(g1, best[1][best[1].length - 1] + 150)];
        opened.push({ wl, span: [t0, t1] });
        const tmp = new Grid(w, h, res, grid.ox, grid.oy);
        tmp.fillThickSegment(wallPoint(wl, t0), wallPoint(wl, t1), wl.d + 2 * res, WALL);
        for (let i = 0; i < tmp.data.length; i++) if (tmp.data[i] === WALL && grid.data[i] === WALL) extra.add(i);
      }
    }
    const inside = (i: number) => joined.has(labels[i]) || extra.has(i);
    const others = names.filter((n) => n.type !== 'entrance' && !OUTDOOR_TYPES.includes(n.type) && joined.has(at(n)));
    let seeds = others.filter((n) => n.type === 'hall').map(idx);
    let free: number[] | null = null;
    if (!seeds.length) {
      // ホールの名前が無い: 框で閉じた先の、いちばん広い床（1.2㎡ 以上）。ほかの室名が一続きの区画は触らない
      if (others.length) continue;
      free = largestBeyond(grid, inside, barrier, ei);
      if (!free || m2(free.length) < 1.2) continue;
      seeds = free;
    }
    const r = splitByBarrier(grid, inside, barrier, [ei], seeds);
    trace?.push(`${level}F 框: ${e.nm} 開いた区間 ${opened.length}・ホール ${seeds.length} → ${r ? `${m2(r.sideA.length).toFixed(2)}／${m2(r.sideB.length).toFixed(2)}㎡` : '分かれない'}`);
    if (!r || m2(r.sideA.length) < 0.8 || m2(r.sideB.length) < 0.8) continue;
    // 框の所がもう壁の位置で分かれている（框の 2 本線が壁に読めた）なら、そのまま
    if (opened.length) {
      let size = 0;
      let kept = 0;
      for (let i = 0; i < labels.length; i++) if (labels[i] === l) size++;
      for (const i of r.sideA) if (labels[i] === l) kept++;
      if (kept > size * 0.85 && r.sideA.length < size * 1.15) continue;
    }
    // 玄関の区画の中だけの話（ホールの室名が無い）なら、区画の番号を分ける所（splitEntranceFloor と同じ後始末）に渡す
    if (free && !opened.length) {
      // タイルの目地が線をまたいで続いていれば、先も土間（防火シャッター・建具の線）
      if (jointsContinue(grid, r.sideA, r.sideB, segs)) continue;
      nameless.push(r.sideB);
      continue;
    }
    for (const i of extra) grid.data[i] = FREE;
    for (const i of r.cut) grid.data[i] = WALL;
    for (const wl of new Set(opened.map((o) => o.wl))) cutWallSpans(walls, wl, opened.filter((o) => o.wl === wl).map((o) => o.span));
  }
  return nameless;
}

/** 区切った区画の面積が、書いてある帖数に「合う」とみなすずれ */
const TATAMI_FIT = 0.08;

/** 個室（寝室・子供室） */
const isPrivate = (t: RoomType) => t === 'bedroom' || t === 'kids';

/** 太線を画像にして壁を検出する（手描き風の図面用） */
function rasterWallDetection(page: PageMm): WallDetection | null {
  const segs = page.segs.filter((sg) => !sg.dashed && sg.source === 'stroke');
  if (segs.length < 200) return null;
  const hT = heavyWidthThreshold(segs);
  const heavy = hT == null ? segs : segs.filter((sg) => sg.width >= hT);
  if (heavy.length < 100) return null;
  const bb = bboxOf(heavy.flatMap((sg) => [sg.a, sg.b]));
  const res = 20;
  // 画像が大きくなりすぎる場合は粗くする
  const cells = ((bb.maxX - bb.minX) / res) * ((bb.maxY - bb.minY) / res);
  const r = cells > 6e6 ? res * Math.sqrt(cells / 6e6) : res;
  const img = rasterizeSegments(heavy, bb, r);
  const ang = dominantAngles(heavy);
  if (!ang.length) return null;
  return detectWallsRaster(img, ang, { closeRadius: Math.max(2, Math.round(80 / r)) });
}

/** 壁の芯の間隔を 910mm モジュール（半間 455mm）に合わせる縮尺の補正係数 */
export function moduleScaleFromWalls(walls: { a: Vec2; b: Vec2; thickness?: number }[]): { factor: number; confidence: number } {
  const ax = walls
    .map((w) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 300) return null;
      let th = Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x);
      if (th < 0) th += Math.PI;
      if (th >= Math.PI) th -= Math.PI;
      const n = { x: -Math.sin(th), y: Math.cos(th) };
      return { th, o: ((w.a.x + w.b.x) / 2) * n.x + ((w.a.y + w.b.y) / 2) * n.y, L };
    })
    .filter((x): x is { th: number; o: number; L: number } => !!x);
  const ds: { d: number; w: number }[] = [];
  for (let i = 0; i < ax.length; i++)
    for (let j = i + 1; j < ax.length; j++) {
      const dth = Math.abs(ax[i].th - ax[j].th);
      if (Math.min(dth, Math.PI - dth) > 0.03) continue;
      const d = Math.abs(ax[i].o - ax[j].o);
      if (d < 400 || d > 12000) continue;
      ds.push({ d, w: Math.min(ax[i].L, ax[j].L) });
    }
  if (ds.length < 10) return { factor: 1, confidence: 0 };
  const W = ds.reduce((s0, q) => s0 + q.w, 0);
  const fit = (f: number) => ds.reduce((s0, q) => s0 + q.w * Math.cos((2 * Math.PI * q.d * f) / 455), 0) / W;
  // 910mm の倍数は 1/100 と 1/50 で区別できないので、壁の厚み（実物は 100〜180mm 程度）で絞る
  const th = walls.map((w) => w.thickness ?? 0).filter((t) => t > 0).sort((a, b) => a - b);
  // 外壁の厚み（内壁や細い線に引っ張られないよう、厚い側の 75% 点）
  const medT = th.length ? th[Math.floor(th.length * 0.75)] : 0;
  const thickPenalty = (f: number) => (medT ? Math.abs(Math.log((medT * f) / 130)) : 0);
  let best = 1;
  let bs = -Infinity;
  let bfit = 0;
  for (const base of [0.5, 0.6, 2 / 3, Math.SQRT1_2, 0.75, 1, 4 / 3, Math.SQRT2, 1.5, 2]) {
    // 印刷の伸縮を考えて ±4% の範囲で合わせる
    for (let f = base * 0.96; f <= base * 1.04; f += base * 0.0025) {
      const v = fit(f);
      const sc0 = v - thickPenalty(f) * 1.2;
      if (sc0 > bs) {
        bs = sc0;
        best = f;
        bfit = v;
      }
    }
  }
  // 厚みだけで見ても今の縮尺が明らかにおかしい（外壁が 250mm 超・60mm 未満）ときは、模数の一致が弱くても補正する
  const thickBad = medT > 0 && thickPenalty(1) > 0.6 && thickPenalty(best) < 0.3;
  return { factor: best, confidence: thickBad ? Math.max(bfit, 0.3) : bfit };
}

/** 文字 t と同じ行で、読む向きに続く文字（近い順、最大 maxSizes 文字分の距離）。縦書き・回転した図面にも対応 */
function followingOnLine(t: MmText, texts: MmText[], maxSizes: number): MmText[] {
  const u = { x: Math.cos(t.angle), y: Math.sin(t.angle) };
  return texts
    .map((q) => {
      const dx = q.x - t.x;
      const dy = q.y - t.y;
      return { q, along: dx * u.x + dy * u.y, perp: Math.abs(-dx * u.y + dy * u.x) };
    })
    .filter((o) => o.q !== t && o.perp < t.size * 0.6 && o.along > 0 && o.along < t.size * maxSizes)
    .sort((a, b) => a.along - b.along)
    .map((o) => o.q);
}

/**
 * 地下の階の、室名「車庫」「ガレージ」の入った塗り（車庫の範囲）。地下の車庫は塗りだけで描かれ、車の出入口の辺に線が無いことがある。
 * 地上の階は今までどおり（空のまま）
 */
export function garageFillsOf(plan: Pick<PlanData, 'roomFills' | 'texts'>, level: number): Vec2[][] {
  if (level >= 1 || !plan.roomFills.length) return [];
  const labels = plan.texts.filter((t) => {
    const nm = cleanRoomName(t.str);
    return nm != null && classifyRoomName(nm) === 'garage';
  });
  return plan.roomFills.filter((poly) => {
    const a = Math.abs(polygonArea(poly)) / 1e6;
    return a >= 10 && a <= 150 && labels.some((t) => pointInPolygon({ x: t.x, y: t.y }, poly));
  });
}

/** 面積表（「1階 100.20」「2階 34.15」）を読む。階 → ㎡ */
export function readAreaTable(pages: PageMm[]): Record<number, number> & { build?: number; total?: number; const?: number } {
  const out: Record<number, number> & { build?: number; total?: number; const?: number } = {};
  for (const p of pages) {
    for (const t of p.texts) {
      const s = normalizeText(t.str).replace(/\s/g, '');
      const m = /^([1-9])階$/.exec(s);
      // 地下の階の行（「地下1階」「B1階」「B1F」「地階」）: 階の番号は 0 = 地下 1 階（core/basement.ts）。
      // 設計者の面積表は、地下の階も延床面積に足している（地下 1 階 ＋ 1 階 ＋ 2 階 = 延床面積）。この行を読まないと、
      // 表の足し算が合わず、ほかの階の値まで使えなくなる。「B1」だけ（面積計算の領域の記号）は階の名前ではないので読まない
      const mb = (globalThis as { __NO_BASEMENT_AREA_ROW?: boolean }).__NO_BASEMENT_AREA_ROW ? null : /^地下([1-3])階$|^B([1-3])(?:階|F|FL)$/i.exec(s) ?? (/^地階$/.test(s) ? ['', '1'] : null);
      // 建築面積・延床面積も拾う（上下階の重ね位置の検算に使う）
      // 施工床面積（ポーチ・吹抜などを足した、見積の坪数のもと）も拾う（事例02のセカンドプラン: 延床 117.58・施工床面積 128.58・建築面積 91.91）
      const key: number | 'build' | 'total' | 'const' | null = m ? +m[1] : mb ? 1 - Number(mb[1] ?? mb[2]) : /^建築面積$/.test(s) ? 'build' : /^延床面積$|^延べ床面積$/.test(s) ? 'total' : /^施工(床)?面積$/.test(s) ? 'const' : null;
      if (key == null) continue;
      const cands = followingOnLine(t, p.texts, 20)
        .map((q) => ({ q, v: /^(\d{1,3}\.\d{1,2})(㎡|m2|m²)?$/.exec(normalizeText(q.str).replace(/\s/g, '')) }))
        .filter((o) => o.v);
      if (cands.length && (out as Record<string, number | undefined>)[key] == null) (out as Record<string, number>)[key] = parseFloat(cands[0].v![1]);
    }
  }
  return out;
}

/**
 * 地下の階の外壁の「窓」のうち、サッシの線が 1 本も無いもの（= 柱と柱の間に引かれた壁の面の線。窓にしない）。
 * sash は、開口の内に収まる線の位置の数（walls.ts）。地上の階・間仕切り・戸・サッシの線のある窓は対象外
 */
export function isBlindBasementWindow(level: number, exterior: boolean, op: { kind: string; sash?: number }): boolean {
  if ((globalThis as { __NO_BASEMENT_BLIND_WALL?: boolean }).__NO_BASEMENT_BLIND_WALL) return false;
  return level < 1 && exterior && op.kind === 'window' && op.sash === 0;
}

/** 文字の位置の区画。文字の中心が区切り線の上に乗っている場合は、周囲（±3セル）で最も多い区画 */
function labelNear(grid: Grid, lb: Int32Array | number[], p: Vec2): number {
  const [cx, cy] = grid.cellOf(p);
  if (cx >= 0 && cy >= 0 && cx < grid.w && cy < grid.h && lb[cy * grid.w + cx]) return lb[cy * grid.w + cx];
  const cnt = new Map<number, number>();
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= grid.w || y >= grid.h) continue;
      const l = lb[y * grid.w + x];
      if (l) cnt.set(l, (cnt.get(l) ?? 0) + 1);
    }
  let best = 0;
  let bn = 0;
  for (const [l, n] of cnt) if (n > bn) [best, bn] = [l, n];
  return best;
}

/** 同じ直線上に並ぶ壁の間の隙間（最大 maxGap） */
function collinearGaps(walls: WWall[], maxGap: number, axisTol = 30): { a: Vec2; b: Vec2; d: number }[] {
  const out: { a: Vec2; b: Vec2; d: number }[] = [];
  const byAxis: WWall[][] = [];
  for (const w of walls) {
    const ax = byAxis.find((ws) => ws[0].g === w.g && Math.abs(ws[0].o - w.o) < axisTol);
    if (ax) ax.push(w);
    else byAxis.push([w]);
  }
  for (const ws of byAxis) {
    ws.sort((p, q) => p.t0 - q.t0);
    let end = ws[0].t1;
    let endO = ws[0].o;
    for (let k = 1; k < ws.length; k++) {
      const w = ws[k];
      const gap = w.t0 - end;
      if (gap > 30 && gap <= maxGap) {
        const P = (t: number, o: number) => ({ x: w.u.x * t + w.n.x * o, y: w.u.y * t + w.n.y * o });
        out.push({ a: P(end, endO), b: P(w.t0, w.o), d: w.d });
      }
      if (w.t1 > end) {
        end = w.t1;
        endO = w.o;
      }
    }
  }
  return out;
}

/**
 * オーバースライダー（ガレージのドア）のレールを壁から外す。
 * レールは車の出入口の両端・中央から車庫の中へ直角に伸びる細い二重線で、帯の中の平行線なので「全長が窓の壁」として読まれる。
 * そのままだと車庫の中を仕切り、出入口の前を塞ぐ壁にもなって、車庫が部屋として閉じない（事例01 1st-2: 車庫 27 帖が消えていた）。
 * 条件: 2.4m 以上の切れ目（出入口）に直交し、「窓」が出入口の線から 450mm 以内で始まって 1.5m 以上伸び、その先で壁が終わっている
 * （先に壁の実体が続くものは、窓のある本物の側壁）。戻り値は外したレールの数
 */
export function cutGarageRails(walls: WWall[], nearGarage: (a: Vec2, b: Vec2) => boolean): number {
  let cut = 0;
  const gaps = collinearGaps(walls, 7500).filter((c) => Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) >= 2400 && nearGarage(c.a, c.b));
  for (const c of gaps) {
    const L = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
    const ug = { x: (c.b.x - c.a.x) / L, y: (c.b.y - c.a.y) / L };
    for (const w of [...walls]) {
      if (Math.abs(w.u.x * ug.x + w.u.y * ug.y) > 0.05) continue;
      // 壁の軸線が出入口の線を横切る位置（両端の袖壁の位置を含む）
      const tg = (w.a.x - c.a.x) * ug.x + (w.a.y - c.a.y) * ug.y;
      if (tg < -250 || tg > L + 250) continue;
      const tLine = c.a.x * w.u.x + c.a.y * w.u.y;
      const ta = w.a.x * w.u.x + w.a.y * w.u.y;
      const tb = w.b.x * w.u.x + w.b.y * w.u.y;
      const T0 = Math.min(ta, tb);
      const T1 = Math.max(ta, tb);
      const rail = w.openings.find((op) => {
        if (op.kind !== 'window' || op.t1 - op.t0 < 1500) return false;
        // 壁のほとんど（7 割以上）がレール。窓のほかに壁の実体が長く続くものは、ふつうの壁（事例05の LDK の壁）
        if (op.t1 - op.t0 < (T1 - T0) * 0.7) return false;
        const lowNear = Math.abs(op.t0 - tLine) <= Math.abs(op.t1 - tLine);
        // 出入口の線から車庫の中へ一方向に伸びる: 付け根は線の手前 150mm〜奥 450mm（線をまたいで両側に伸びる窓・引戸は違う）
        const near = lowNear ? op.t0 : op.t1;
        const far = lowNear ? op.t1 : op.t0;
        const dNear = (near - tLine) * Math.sign(far - tLine);
        if (dNear < -150 || dNear > 450) return false;
        // レールの先（車庫の奥）で壁が終わっていること
        return lowNear ? Math.abs(T1 - op.t1) <= 300 : Math.abs(op.t0 - T0) <= 300;
      });
      if (!rail) continue;
      const lowNear = Math.abs(rail.t0 - tLine) <= Math.abs(rail.t1 - tLine);
      (globalThis as { __closerTrace?: string[] }).__closerTrace?.push(`rail wall (${Math.round(w.a.x)},${Math.round(w.a.y)})-(${Math.round(w.b.x)},${Math.round(w.b.y)}) win ${Math.round(rail.t0)}..${Math.round(rail.t1)} conf=${rail.confidence} gap (${Math.round(c.a.x)},${Math.round(c.a.y)})-(${Math.round(c.b.x)},${Math.round(c.b.y)})`);
      // 残す部分: 出入口の線の側（レールの付け根より外。袖壁の実体があれば残る）
      const keep: [number, number] = lowNear ? [T0, rail.t0] : [rail.t1, T1];
      cut++;
      if (keep[1] - keep[0] < 150) {
        walls.splice(walls.indexOf(w), 1);
        continue;
      }
      // 壁は写してから直す（元の図面の壁はそのまま）
      const nw: WWall = { ...w };
      const P = (t: number) => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
      const aLow = ta <= tb;
      if (lowNear) {
        // 上側（t の大きい側）を切る
        if (aLow) {
          nw.b = P(keep[1]);
          nw.joinedB = true;
        } else {
          nw.a = P(keep[1]);
          nw.joinedA = true;
        }
        nw.t1 = Math.min(w.t1, keep[1]);
      } else {
        if (aLow) {
          nw.a = P(keep[0]);
          nw.joinedA = true;
        } else {
          nw.b = P(keep[0]);
          nw.joinedB = true;
        }
        nw.t0 = Math.max(w.t0, keep[0]);
      }
      nw.openings = w.openings.filter((op) => op !== rail && op.t0 >= keep[0] - 1 && op.t1 <= keep[1] + 1);
      delete nw.weak;
      walls[walls.indexOf(w)] = nw;
    }
  }
  return cut;
}

/**
 * 壁の一部の区間（壁に沿った位置 t の範囲）を切り取り、残りを別々の壁にする。切り取った区間に掛かる開口は捨てる。
 * 柱 1 本ぶんにも満たない端（80 mm 未満）は残さない
 */
export function cutWallSpans(walls: WWall[], w: WWall, spans: [number, number][]): void {
  const idx = walls.indexOf(w);
  if (idx < 0 || !spans.length) return;
  const P = (t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  const sorted = spans.map(([a, b]) => [Math.max(w.t0, Math.min(a, b)), Math.min(w.t1, Math.max(a, b))] as [number, number]).sort((p, q) => p[0] - q[0]);
  const keep: [number, number][] = [];
  let cur = w.t0;
  for (const [a, b] of sorted) {
    if (a - cur >= 80) keep.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (w.t1 - cur >= 80) keep.push([cur, w.t1]);
  const aLow = w.a.x * w.u.x + w.a.y * w.u.y <= w.b.x * w.u.x + w.b.y * w.u.y;
  const parts: WWall[] = keep.map(([lo, hi]) => {
    const nw: WWall = { ...w, t0: lo, t1: hi, openings: w.openings.filter((op) => op.t0 >= lo - 1 && op.t1 <= hi + 1) };
    const cutLo = lo > w.t0 + 1;
    const cutHi = hi < w.t1 - 1;
    const pLo = cutLo ? P(lo) : aLow ? w.a : w.b;
    const pHi = cutHi ? P(hi) : aLow ? w.b : w.a;
    if (aLow) {
      nw.a = pLo;
      nw.b = pHi;
      if (cutLo) nw.joinedA = false;
      if (cutHi) nw.joinedB = false;
    } else {
      nw.b = pLo;
      nw.a = pHi;
      if (cutLo) nw.joinedB = false;
      if (cutHi) nw.joinedA = false;
    }
    delete nw.weak;
    return nw;
  });
  walls.splice(idx, 1, ...parts);
}

/**
 * 壁 w のうち spans（軸の上の区間）を、天端の低い壁（腰壁・手すり壁）として切り分ける。残りは今までどおりの壁。
 * 区間の外に残る端が 8cm 未満なら、その端も低い壁に入れる（切れ端を残さない）
 */
export function splitWallSpans(walls: WWall[], w: WWall, spans: [number, number][], topMm: number): void {
  const idx = walls.indexOf(w);
  if (idx < 0 || !spans.length) return;
  const P = (t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  const sorted = spans.map(([a, b]) => [Math.max(w.t0, Math.min(a, b)), Math.min(w.t1, Math.max(a, b))] as [number, number]).sort((p, q) => p[0] - q[0]);
  const pieces: { lo: number; hi: number; low: boolean }[] = [];
  let cur = w.t0;
  for (const [a0, b] of sorted) {
    if (b <= cur) continue;
    let a = Math.max(a0, cur);
    if (a - cur >= 80) pieces.push({ lo: cur, hi: a, low: false });
    else a = cur;
    const last = pieces[pieces.length - 1];
    if (last?.low && Math.abs(last.hi - a) < 1) last.hi = b;
    else pieces.push({ lo: a, hi: b, low: true });
    cur = b;
  }
  if (w.t1 - cur >= 80) pieces.push({ lo: cur, hi: w.t1, low: false });
  else if (pieces.length) pieces[pieces.length - 1].hi = w.t1;
  const aLow = w.a.x * w.u.x + w.a.y * w.u.y <= w.b.x * w.u.x + w.b.y * w.u.y;
  const parts: WWall[] = pieces.map(({ lo, hi, low }) => {
    const nw: WWall = { ...w, t0: lo, t1: hi, openings: w.openings.filter((op) => (op.t0 + op.t1) / 2 >= lo && (op.t0 + op.t1) / 2 < hi) };
    const cutLo = lo > w.t0 + 1;
    const cutHi = hi < w.t1 - 1;
    const pLo = cutLo ? P(lo) : aLow ? w.a : w.b;
    const pHi = cutHi ? P(hi) : aLow ? w.b : w.a;
    if (aLow) {
      nw.a = pLo;
      nw.b = pHi;
      if (cutLo) nw.joinedA = false;
      if (cutHi) nw.joinedB = false;
    } else {
      nw.b = pLo;
      nw.a = pHi;
      if (cutLo) nw.joinedB = false;
      if (cutHi) nw.joinedA = false;
    }
    if (low) {
      nw.topMm = topMm;
      delete nw.weak;
    }
    return nw;
  });
  walls.splice(idx, 1, ...parts);
}

/** 1つの図面（階）から部屋・外形などを作る */
export interface FloorHints {
  /** この点を含む区画は中庭（上階の床が無く、ガラス戸に囲まれた室名の無い区画） */
  courtyards?: Vec2[];
  /** 平屋と分かっている（面積表の 2 階が 0、または「平屋」の表記）。階段の文字が無ければ階段を探さない */
  singleStorey?: boolean;
  /** 家のどこかの階が、戸に通り口の印を付ける描き方（ensureOpenings.ts の EnsureOptions） */
  marksDoors?: boolean;
  /** この点を含む区画は家の外（手で外構・後付け／離れのガレージにした区画）。外形に入れない */
  outdoorAt?: Vec2[];
  /** この点を含む室名の無い区画は、下の階の庭（木の記号のある坪庭・中庭）の上。床の無い屋外として、部屋にも外形にも入れない */
  openAbove?: Vec2[];
  /** 戸・シャッター・玄関ドアの「常識の補い」をしない（方眼で直したものを作り直すとき。消した戸・シャッターが戻らないように） */
  noAutoOpenings?: boolean;
}

/** 木の記号から屋外の庭と読んだ区画（階ごと。上の階の同じ位置を「庭の上」と読むのに使う） */
const treeCourtsOf = new WeakMap<Floor, Room[]>();

/** 多角形の中の点（重心が外に出る L 字などは、重心を通る横線が多角形を横切る区間の中点） */
function interiorPoint(poly: Vec2[]): Vec2 {
  const c = polygonCentroid(poly);
  if (pointInPolygon(c, poly)) return c;
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a.y > c.y !== b.y > c.y) xs.push(a.x + ((c.y - a.y) / (b.y - a.y)) * (b.x - a.x));
  }
  xs.sort((p, q) => p - q);
  let best = c;
  let width = 0;
  for (let i = 0; i + 1 < xs.length; i += 2)
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      best = { x: (xs[i] + xs[i + 1]) / 2, y: c.y };
    }
  return best;
}

/** 2 つの部屋が壁を挟んで隣り合うか（壁芯の外形どうしが 300mm 以上重なる辺を持つ） */
function polysAdjacent(pa: Vec2[], pb: Vec2[], tol = 90, minOverlap = 300): boolean {
  for (let i = 0; i < pa.length; i++) {
    const a0 = pa[i];
    const a1 = pa[(i + 1) % pa.length];
    const L = Math.hypot(a1.x - a0.x, a1.y - a0.y);
    if (L < minOverlap) continue;
    const ux = (a1.x - a0.x) / L;
    const uy = (a1.y - a0.y) / L;
    for (let j = 0; j < pb.length; j++) {
      const b0 = pb[j];
      const b1 = pb[(j + 1) % pb.length];
      // 平行で、同じ直線上（法線方向の差が tol 以内）
      const d0 = Math.abs((b0.x - a0.x) * -uy + (b0.y - a0.y) * ux);
      const d1 = Math.abs((b1.x - a0.x) * -uy + (b1.y - a0.y) * ux);
      if (d0 > tol || d1 > tol) continue;
      const t0 = (b0.x - a0.x) * ux + (b0.y - a0.y) * uy;
      const t1 = (b1.x - a0.x) * ux + (b1.y - a0.y) * uy;
      const ov = Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
      if (ov >= minOverlap) return true;
    }
  }
  return false;
}

/** 同じ線（平面の線と周囲の線で重複したもの）を 1 本にする */
function uniqueSegs(segs: Seg[]): Seg[] {
  const seen = new Set<string>();
  const out: Seg[] = [];
  for (const s of segs) {
    const k = `${Math.round(s.a.x)},${Math.round(s.a.y)},${Math.round(s.b.x)},${Math.round(s.b.y)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

/**
 * 曲線の壁（R 壁）: 壁色の塗りのうち、細長い帯（両端の短辺 ≈ 壁厚、長辺は多くの短い辺で曲がる）を、
 * 中心線に沿った短い壁の連なりにする。直線の帯は線の検出で拾えているので、曲がっているもの（向きの変化の合計 12° 以上）だけ。
 * 事例36の階段ヌックの R 壁・2 階の吹抜の曲面壁のような、ARCHITREND の塗りの R 壁に対応する
 */
/**
 * 帯状の塗り（R 壁）を、両端の「蓋」で区切った 2 本の縁（片方は逆順にして同じ向き）に分ける。
 *  1. 鋭く曲がる頂点（50° 以上）を近いもの同士でまとめ、ちょうど 2 か所（両端の蓋）に分かれれば、その間の 2 本が縁
 *     （蓋の脇に小さな段差や、まっすぐな壁への継ぎ足しがあっても分けられる。事例37の玄関の R 壁）
 *  2. だめなら、いちばん長い 2 辺を蓋とみなす（蓋以外の辺がすべて短い、平坦化した曲線の帯。事例36）
 */
function bandChains(poly: Vec2[], E: number[]): [Vec2[], Vec2[]] | null {
  const n = poly.length;
  const turnAt = (i: number) => {
    const a = poly[(i - 1 + n) % n];
    const b = poly[i];
    const c = poly[(i + 1) % n];
    const t1 = Math.atan2(b.y - a.y, b.x - a.x);
    const t2 = Math.atan2(c.y - b.y, c.x - b.x);
    let d = Math.abs(t2 - t1);
    if (d > Math.PI) d = 2 * Math.PI - d;
    return d;
  };
  const split = (i1: number, i2: number): [Vec2[], Vec2[]] | null => {
    // i1 → i2（前向き）と i2 → i1（前向き）の 2 本。どちらも 3 点以上
    const A: Vec2[] = [];
    for (let k = i1; k !== i2; k = (k + 1) % n) A.push(poly[k]);
    A.push(poly[i2]);
    const B: Vec2[] = [];
    for (let k = i2; k !== i1; k = (k + 1) % n) B.push(poly[k]);
    B.push(poly[i1]);
    if (A.length < 3 || B.length < 3) return null;
    B.reverse();
    return [A, B];
  };
  // 1. 鋭い角のまとまり
  const sharp = poly.map((_, i) => turnAt(i) > (50 * Math.PI) / 180);
  if (sharp.some(Boolean)) {
    const start = sharp.findIndex((v) => !v);
    if (start >= 0) {
      const runs: number[][] = [];
      let cur: number[] | null = null;
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        // 鋭い角どうしが 250mm 以内に続けば同じ蓋
        if (sharp[i]) {
          if (cur && Math.hypot(poly[i].x - poly[cur[cur.length - 1]].x, poly[i].y - poly[cur[cur.length - 1]].y) < 250) cur.push(i);
          else {
            cur = [i];
            runs.push(cur);
          }
        } else if (cur && E[(i - 1 + n) % n] > 40) cur = null;
      }
      if (runs.length === 2) {
        const r = split(runs[0][runs[0].length - 1], runs[1][0]);
        const r2 = split(runs[1][runs[1].length - 1], runs[0][0]);
        if (r && r2) return [r[0], r2[0].slice().reverse()];
      }
    }
  }
  // 2. いちばん長い 2 辺が蓋
  const order = E.map((l, i) => ({ l, i })).sort((a, b) => b.l - a.l);
  const [c1, c2] = order;
  if (!c1 || !c2) return null;
  if (c1.l < 60 || c1.l > 320 || c2.l < 60 || c2.l > 320) return null;
  if (order[2] && order[2].l > 160) return null;
  const gap = Math.abs(c1.i - c2.i);
  if (gap < 3 || n - gap < 3) return null;
  const i1 = Math.min(c1.i, c2.i);
  const i2 = Math.max(c1.i, c2.i);
  return split((i1 + 1) % n, i2);
}

function curvedWallsFromFills(polys: Vec2[][], existing: WWall[]): WWall[] {
  const out: WWall[] = [];
  let idx = 0;
  const lenOf = (c: Vec2[]) => c.reduce((s, p, i) => (i ? s + Math.hypot(p.x - c[i - 1].x, p.y - c[i - 1].y) : 0), 0);
  const at = (c: Vec2[], L: number, t: number): Vec2 => {
    let d = t * L;
    for (let i = 1; i < c.length; i++) {
      const s = Math.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y);
      if (d <= s || i === c.length - 1) {
        const f = s ? Math.max(0, Math.min(1, d / s)) : 0;
        return { x: c[i - 1].x + (c[i].x - c[i - 1].x) * f, y: c[i - 1].y + (c[i].y - c[i - 1].y) * f };
      }
      d -= s;
    }
    return c[c.length - 1];
  };
  for (const poly of polys) {
    const n = poly.length;
    if (n < 12 || n > 400) continue;
    const E = poly.map((p, i) => {
      const q = poly[(i + 1) % n];
      return Math.hypot(q.x - p.x, q.y - p.y);
    });
    const chains = bandChains(poly, E);
    if (!chains) continue;
    const [chainA, chainB] = chains;
    const LA = lenOf(chainA);
    const LB = lenOf(chainB);
    if (LA < 300 || LB < 300 || LA / LB > 2.2 || LB / LA > 2.2) continue;
    const K = Math.max(3, Math.round(Math.max(LA, LB) / 120));
    const center: Vec2[] = [];
    let thick = 0;
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      const a = at(chainA, LA, t);
      const b = at(chainB, LB, t);
      center.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      thick += Math.hypot(a.x - b.x, a.y - b.y);
    }
    thick /= K + 1;
    if (thick < 60 || thick > 320) continue;
    let turn = 0;
    for (let k = 1; k + 1 < center.length; k++) {
      const a = Math.atan2(center[k].y - center[k - 1].y, center[k].x - center[k - 1].x);
      const b = Math.atan2(center[k + 1].y - center[k].y, center[k + 1].x - center[k].x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      turn += d;
    }
    if (turn < (12 * Math.PI) / 180) continue;
    // 既存の壁と重なるもの（中心線の半分以上が既存の壁の帯の中）は除く
    const covered = center.filter((p) => existing.some((w) => distPointSegment(p, w.a, w.b) < w.d / 2 + 30)).length;
    if (covered > center.length * 0.5) continue;
    const d = Math.round(thick);
    for (let k = 0; k + 1 < center.length; k++) {
      const a = center[k];
      const b = center[k + 1];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 10) continue;
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      // g は壁ごとに固有の負の値（同じ軸の仲間として扱われないように）
      out.push({ a, b, u, n: { x: -u.y, y: u.x }, d, t0: 0, t1: L, o: 0, g: -(1000 + idx), openings: [], joinedA: k > 0, joinedB: k + 2 < center.length });
      idx++;
    }
  }
  return out;
}

/**
 * R 壁の続きの真っすぐな区間: R の壁・手すり壁と同じ塗りの細長い四角で、端が R の端に接しているもの（もう片方は、別の R・壁の端か、袖壁の端のように開いていてもよい）。
 * 直線の壁の読み取り（detectWalls）は R を知らないので、両端が R にしかつながらない短い直線を「どこにもつながらない線」として落としていた
 * （2 階の S 字の手すり壁の真ん中 1.8m が無く、吹抜の縁に手すりの切れ目ができていた）。元に戻す切り替え: globalThis.__NO_CURVE_STRAIGHT
 */
export function straightPartsOfCurves(polys: Vec2[][], curved: WWall[], existing: WWall[]): WWall[] {
  if (!curved.length || (globalThis as { __NO_CURVE_STRAIGHT?: boolean }).__NO_CURVE_STRAIGHT) return [];
  const ends = [...curved.filter((w) => !w.joinedA).map((w) => w.a), ...curved.filter((w) => !w.joinedB).map((w) => w.b)];
  const out: WWall[] = [];
  let idx = 0;
  for (const raw of polys) {
    const poly = raw.filter((q, i) => Math.hypot(q.x - raw[(i + 1) % raw.length].x, q.y - raw[(i + 1) % raw.length].y) > 5);
    if (poly.length !== 4) continue;
    const e = poly.map((q, i) => Math.hypot(poly[(i + 1) % 4].x - q.x, poly[(i + 1) % 4].y - q.y));
    const i0 = e[0] >= e[1] ? 1 : 0; // 短い辺（端）の番号
    const d = (e[i0] + e[i0 + 2]) / 2;
    const L = (e[(i0 + 1) % 4] + e[(i0 + 3) % 4]) / 2;
    if (d < 60 || d > 180 || L < 300 || L < d * 2.5 || Math.abs(e[i0] - e[i0 + 2]) > 20) continue;
    const mid = (i: number) => ({ x: (poly[i].x + poly[(i + 1) % 4].x) / 2, y: (poly[i].y + poly[(i + 1) % 4].y) / 2 });
    const a = mid(i0);
    const b = mid(i0 + 2);
    const curveAt = (p: Vec2) => ends.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= d / 2 + 60);
    if (!curveAt(a) && !curveAt(b)) continue;
    const at = (f: number) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    const fs = [0.1, 0.3, 0.5, 0.7, 0.9];
    if (fs.filter((f) => existing.some((w) => distPointSegment(at(f), w.a, w.b) < w.d / 2 + 30)).length >= 3) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    out.push({ a, b, u, n: { x: -u.y, y: u.x }, d: Math.round(d), t0: 0, t1: len, o: 0, g: -(5000 + idx), openings: [], joinedA: curveAt(a), joinedB: curveAt(b) });
    idx++;
  }
  return out;
}

export function buildFloor(plan: PlanData, level: number, northAngleDeg: number, warnings: string[], expectedArea?: number, hints?: FloorHints): Floor {
  const curved = curvedWallsFromFills(plan.wallPolys, plan.walls);
  curved.push(...straightPartsOfCurves(plan.wallPolys, curved, plan.walls));
  // 図面の壁の配列は写して使う（車庫のレール外し・弱い壁の除去で図面のデータを書き換えないように。同じ図面から階を組み立て直すことがある）
  const walls = [...plan.walls, ...curved];
  // 室名の文字を横切る弱い壁（柱の印・枠・階段の縁が一直線に並んだだけ）は、その部屋の範囲を切り取る（nameCrossWalls.ts）
  cutWeakWallsThroughNames(walls, plan.texts, plan.segs);
  // 廊下に開いた扉の線 1 本だけの「引戸」（廊下が戸の所で 2 つに割れていた。leafGaps.ts）
  if (!plan.scan && !plan.loose) {
    const spans = new Map<WWall, [number, number][]>();
    for (const g of leafOnlyGaps(walls, quarterArcs(plan.arcs), plan.segs)) spans.set(g.wall, [...(spans.get(g.wall) ?? []), g.span]);
    for (const [w, sp] of spans) cutWallSpans(walls, w, sp);
    if (spans.size) (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 開いた扉の線だけの引戸を外した: ${[...spans.values()].flat().length} か所`);
  }
  if (curved.length) (globalThis as { __curvedTrace?: number[] }).__curvedTrace = [...((globalThis as { __curvedTrace?: number[] }).__curvedTrace ?? []), curved.length];
  // 通り口の印（ARCHITREND の提案図: 人が通る建具に付く、両端に丸の付いた短い線。passMarks.ts）
  const passMarks = plan.scan || plan.loose || (globalThis as { __NO_PASS_MARKS?: boolean }).__NO_PASS_MARKS ? [] : detectPassMarks(plan.segs, plan.arcs);
  /** 印を使う図面か（4 個以上あれば、印の有無を建具の判断に使う） */
  // 戸の少ない階は印が 2〜3 個のことがある。同じ図面のほかの階で印が使われていれば、2 個から使う。切り替え: globalThis.__NO_MARKS_BY_SET
  const usesMarks = passMarks.length >= 4 || (!!hints?.marksDoors && passMarks.length >= 2 && !(globalThis as { __NO_MARKS_BY_SET?: boolean }).__NO_MARKS_BY_SET);
  // 枠の線だけで描いた幅の広い引戸・引込戸（塗りの壁の図面で、壁ごと消えていた）。切り替え: globalThis.__NO_MARK_BAND
  if (usesMarks)
    bandsAtMarks(passMarks, plan.segs, (p) => walls.some((w) => distPointSegment(p, w.a, w.b) <= w.d / 2 + 15)).forEach((q, i) => {
      const L = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
      // 向きは左→右・上→下にそろえる（ほかの壁と同じ）
      const [a, b] = q.b.x - q.a.x + (q.b.y - q.a.y) >= 0 ? [q.a, q.b] : [q.b, q.a];
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const d = Math.round(q.d);
      const g = -(7000 + i);
      walls.push({ a, b, u, n, d, t0, t1: t0 + L, o, g, openings: [{ g, o, d, t0: t0 + 30, t1: t0 + L - 30, kind: 'window', confidence: 0.8 }], joinedA: true, joinedB: true });
      (globalThis as { __markTrace?: string[] }).__markTrace?.push(`L${level} 枠の線の引戸 ${Math.round(L)}`);
    });
  // 枠つきのガラスだけで描いた間仕切り・窓（ガラス張りの部屋。壁の塗りが無いので、壁も窓も読めていなかった。framedPanes.ts）
  if (!plan.scan && !plan.loose) {
    const added = addFramedPanes(walls, findFramedPanes(plan.segs));
    if (added.length) (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 枠つきのガラス: ${added.map((q) => `${Math.round(q.a.x)},${Math.round(q.a.y)}-${Math.round(q.b.x)},${Math.round(q.b.y)}${q.newWall ? '（壁ごと）' : ''}`).join(' / ')}`);
  }
  // 折り返し階段の中壁（stairCore.ts）。ガラスの決まりより先に、普通の壁として読む
  if (!plan.scan && !plan.loose)
    findStairCores(plan.segs, plan.cutPolys ?? [], walls).forEach(({ a, b, d }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      walls.push({ a, b, u, n, d, t0, t1: t0 + L, o: a.x * n.x + a.y * n.y, g: -(9400 + i), openings: [], joinedA: true, joinedB: true });
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 折り返しの中壁 ${Math.round(a.x)},${Math.round(a.y)}-${Math.round(b.x)},${Math.round(b.y)}`);
    });
  // 独立した柱の間のガラス壁（中庭まわり。postGlass.ts）
  if (!plan.scan && !plan.loose)
    findPostGlass(plan.segs, plan.wallPolys, walls).forEach((r, i) => {
      const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
      const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t = r.a.x * u.x + r.a.y * u.y;
      const o = r.a.x * n.x + r.a.y * n.y;
      const g = -(9200 + i);
      const [t0, t1] = [t - r.e0, t + L + r.e1];
      walls.push({ a: { x: u.x * t0 + n.x * o, y: u.y * t0 + n.y * o }, b: { x: u.x * t1 + n.x * o, y: u.y * t1 + n.y * o }, u, n, d: r.d, t0, t1, o, g, openings: [{ g, o, d: r.d, t0: t + 20, t1: t + L - 20, kind: 'window', confidence: 0.75 }], joinedA: true, joinedB: true });
      (globalThis as { __glassTrace?: string[] }).__glassTrace?.push(`L${level} 柱の間のガラス ${Math.round(r.a.x)},${Math.round(r.a.y)}-${Math.round(r.b.x)},${Math.round(r.b.y)}`);
    });
  // 前面が開いた車庫の間口（openGarage.ts）
  if (!plan.scan && !plan.loose)
    openGarageFronts(plan.texts.filter((t) => { const nm = cleanRoomName(t.str); return nm != null && classifyRoomName(nm) === 'garage'; }), plan.segs, walls).forEach(({ a, b, d }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const g = -(9300 + i);
      walls.push({ a, b, u, n, d, t0, t1: t0 + L, o, g, openings: [{ g, o, d, t0: t0 + d / 2, t1: t0 + L - d / 2, kind: 'open', confidence: 0.6 }], joinedA: true, joinedB: true });
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 前面が開いた車庫の間口 ${Math.round(L)}`);
    });
  // 収納の前いっぱいの折れ戸（壁の切れ目が無く、戸も間仕切りも読めていなかった。doorLeaves.ts）
  if (!plan.scan && !plan.loose)
    foldFronts(plan.segs, walls).forEach(({ a, b }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const g = -(9000 + i);
      walls.push({ a, b, u, n, d: 100, t0, t1: t0 + L, o, g, openings: [{ g, o, d: 100, t0: t0 + 30, t1: t0 + L - 30, kind: 'window', confidence: 0.8 }], joinedA: true, joinedB: true });
      (globalThis as { __foldTrace?: string[] }).__foldTrace?.push(`L${level} 折れ戸の間口 ${Math.round(L)}`);
    });
  // 部屋の境いっぱいの引戸（両端が直交する壁に突き当たる引違い・連動の襖。slideFronts.ts）
  if (!plan.scan && !plan.loose)
    slideFronts(plan.segs, walls).forEach(({ a, b }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const g = -(9500 + i);
      walls.push({ a, b, u, n, d: 100, t0, t1: t0 + L, o, g, openings: [{ g, o, d: 100, t0: t0 + 60, t1: t0 + L - 60, kind: 'window', confidence: 0.8 }], joinedA: true, joinedB: true });
      (globalThis as { __slideTrace?: string[] }).__slideTrace?.push(`L${level} 引戸だけの境 ${Math.round(L)}`);
    });
  // 細い 2 本線の間仕切りと、斜めの壁に付いた戸（thinPartition.ts）
  if (readingOn('thinPartition') && !plan.scan && !plan.loose) {
    const put = (a0: Vec2, b0: Vec2, d: number, g: number, op?: { t0: number; t1: number; kind: DetectedOpening['kind'] }) => {
      const L = Math.hypot(b0.x - a0.x, b0.y - a0.y);
      const u = { x: (b0.x - a0.x) / L, y: (b0.y - a0.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a0.x * u.x + a0.y * u.y;
      const o = a0.x * n.x + a0.y * n.y;
      walls.push({ a: a0, b: b0, u, n, d, t0, t1: t0 + L, o, g, openings: op ? [{ g, o, d, t0: t0 + op.t0, t1: t0 + op.t1, kind: op.kind, confidence: 0.85 }] : [], joinedA: true, joinedB: true });
    };
    slantedDoors(passMarks, plan.segs, walls, plan.arcs).forEach((q, i) => {
      put(q.a, q.b, q.d, -(9800 + i), { t0: q.t0, t1: q.t1, kind: 'door' });
      warnings.push(`${level}階: 斜めの壁に付いた戸（幅 ${Math.round(q.t1 - q.t0).toLocaleString()}mm）を読みました（要確認）`);
    });
    thinPairs(plan.segs, walls, plan.texts).forEach((q, i) => {
      put(q.a, q.b, q.d, -(9700 + i));
      warnings.push(`${level}階: 細い 2 本線の間仕切り（長さ ${Math.round(Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y)).toLocaleString()}mm）${q.kind ? `を「${q.kind}」として読みました` : 'は、腰壁か手すりか図面から決まりません（要確認）'}`);
    });
  }
  // 壁が無く、引戸の板だけで仕切っている所（leafRuns.ts）
  if (readingOn('slidingPartition') && !plan.scan && !plan.loose) {
    const n = extendOverPockets(leafRuns(plan.segs, passMarks), walls, plan.segs);
    if (n) warnings.push(`${level}階: 引戸の壁 ${n} か所を、戸袋の先の壁まで延ばしました（要確認）`);
    partitionRuns(leafRuns(plan.segs, passMarks), walls, plan.segs).forEach(({ a, b, t0: d0, t1: d1 }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const g = -(9600 + i);
      walls.push({ a, b, u, n, d: 100, t0, t1: t0 + L, o, g, openings: [{ g, o, d: 100, t0: t0 + Math.max(30, d0), t1: t0 + Math.min(L - 30, d1), kind: 'window', confidence: 0.85 }], joinedA: true, joinedB: true });
      warnings.push(`${level}階: 壁が無く、引戸だけで仕切っている所（幅 ${Math.round(L).toLocaleString()}mm）を部屋の境として読みました（要確認）`);
    });
  }
  /** 通り口の印がその区間を横切っているか */
  const opMarksAt = (a: Vec2, b: Vec2, t0: number, t1: number) => marksCrossing(passMarks, a, b, t0, t1) > 0;
  const wallPoint = (w: WWall, t: number): Vec2 => ({ x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o });
  const opMarked = (w: WWall, op: { t0: number; t1: number }) => marksCrossing(passMarks, wallPoint(w, op.t0), wallPoint(w, op.t1), 0, op.t1 - op.t0) > 0;
  /**
   * 印の無い「弱い開口」: 壁の切れ目に細い線が通っているだけ（確信度 0.7 以下）で、印が横切らないもの。
   * 室内なら建具ではなく、棚・ハンガーパイプ・浴槽の縁・上がり框・手すりの線（外壁なら、通れない窓）
   */
  const unmarkedOps: { w: WWall; op: DetectedOpening }[] = [];
  if (usesMarks) for (const w of walls) for (const op of w.openings) if (op.kind === 'window' && op.confidence <= 0.7 && !opMarked(w, op)) unmarkedOps.push({ w, op });
  const unmarkedSet = new Set(unmarkedOps.map((x) => x.op));
  (globalThis as { __markTrace?: string[] }).__markTrace?.push(`L${level} marks=${passMarks.length} unmarked=${unmarkedOps.map((x) => Math.round(x.op.t1 - x.op.t0)).join('/')}`);
  const res = 20;
  const grid = Grid.around(plan.bbox.minX, plan.bbox.minY, plan.bbox.maxX, plan.bbox.maxY, res, 1200);
  // 家具・車の記号（実線のまとまり・破線の輪郭）。車庫の出入口を塞ぐ判定にも使うので先に読む
  const segsU = plan.scan || plan.loose ? [] : uniqueSegs([...plan.segs, ...plan.siteSegs]);
  const dashed = segsU.length ? dashedOutlines(segsU) : [];
  const solidSymbols = segsU.length ? detectSymbols(segsU) : [];
  const symbols = [...solidSymbols.filter((s) => s.kind !== 'round'), ...dashedCarSymbols(dashed, solidSymbols)];
  /** なめらかな丸（直径 760 以上）。階段の吹抜に掛かるか、「ツリー」の注記が指していれば木 */
  const rounds = solidSymbols.filter((s) => s.kind === 'round').map((s) => ({ ...s, kind: 'plant' as const }));
  if ((globalThis as any).__DBG_PLANS) {
    ((globalThis as any).__DBG_SYMBOLS ??= []).push({ level, symbols });
    ((globalThis as any).__DBG_SEGSU ??= []).push({ level, segs: segsU });
    ((globalThis as any).__DBG_WOPS ??= []).push({ level, marks: passMarks, walls: walls.map((w) => ({ a: w.a, b: w.b, d: w.d, weak: !!w.weak, ops: w.openings.map((op) => ({ a: wallPoint(w, op.t0), b: wallPoint(w, op.t1), kind: op.kind, conf: op.confidence, unmarked: unmarkedSet.has(op), marked: opMarked(w, op) })) })) });
  }
  // オーバースライダー（ガレージのドア）のレールを壁から外す（車庫の室名か車の記号が近くにある出入口だけ）
  if (!plan.scan && !plan.loose) {
    const marks: Vec2[] = [
      ...plan.texts.filter((t) => {
        const nm = cleanRoomName(t.str);
        return nm != null && classifyRoomName(nm) === 'garage';
      }),
      ...symbols.filter((sy) => sy.kind === 'car'),
    ].map((t) => ({ x: t.x, y: t.y }));
    if (marks.length) {
      const n = cutGarageRails(walls, (a, b) => marks.some((t) => distPointSegment(t, a, b) <= 4500));
      if (n) (globalThis as { __closerTrace?: string[] }).__closerTrace?.push(`rails ${n}`);
    }
  }
  // 手すりが細い線だけで描かれたバルコニー（2 階以上）: 室名が屋外にあるとき、細い線と壁で囲まれた範囲の縁に手すり壁を補う。
  // 壁として足しておけば、あとは壁で囲まれたバルコニーと同じ流れで部屋・外壁・3D の手すりになる（balconyRails.ts）
  if (level >= 2 && segsU.length && !(globalThis as { __NO_BALCONY_RAILS?: boolean }).__NO_BALCONY_RAILS) {
    const near = (p: Vec2, m: number) => p.x > plan.bbox.minX - m && p.x < plan.bbox.maxX + m && p.y > plan.bbox.minY - m && p.y < plan.bbox.maxY + m;
    const seen = new Set<string>();
    const balLabels: Vec2[] = [];
    for (const t of [...plan.texts, ...plan.siteTexts]) {
      if (!near(t, 2000)) continue;
      const nm = cleanRoomName(t.str);
      const ty = nm ? classifyRoomName(nm) : null;
      if (!nm || !(ty === 'balcony' || ty === 'deck' || ty === 'terrace') || /庭|COURT/i.test(nm)) continue;
      const key = `${Math.round(t.x)},${Math.round(t.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      balLabels.push({ x: t.x, y: t.y });
    }
    if (balLabels.length) {
      const found = findBalconyRails({
        bbox: plan.bbox,
        labels: balLabels,
        walls,
        wallPolys: [...plan.wallPolys, ...plan.sashPolys],
        closers: collinearGaps(walls, 4600),
        lines: segsU.filter((sg) => sg.source === 'stroke' && !sg.dashed && near(sg.a, 2600) && near(sg.b, 2600)),
        dashed: segsU.filter((sg) => sg.source === 'stroke' && sg.dashed && near(sg.a, 2600) && near(sg.b, 2600)),
      });
      let k = 0;
      for (const f of found)
        for (const r of f.rails) {
          const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
          const u = { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L };
          const n = { x: -u.y, y: u.x };
          // g は壁ごとに固有の負の値（同じ軸の仲間として扱われないように）
          walls.push({ a: r.a, b: r.b, u, n, d: r.d, t0: r.a.x * u.x + r.a.y * u.y, t1: r.b.x * u.x + r.b.y * u.y, o: r.a.x * n.x + r.a.y * n.y, g: -(3000 + k++), openings: [], joinedA: true, joinedB: true });
        }
      (globalThis as { __railTrace?: string[] }).__railTrace?.push(...found.map((f) => `L${level} バルコニー ${f.area.toFixed(2)}㎡ 手すり ${f.rails.map((r) => `${Math.round(r.a.x)},${Math.round(r.a.y)}-${Math.round(r.b.x)},${Math.round(r.b.y)} d${r.d}`).join(' / ')}`));
    }
  }
  // 部屋の区切り: 壁・壁の塗り・窓の白抜き・吹抜（×印の四角）の輪郭
  const voidRects = voidRectangles(plan, level);
  const drawBarriers = () => {
    for (const w of walls) grid.fillThickSegment(w.a, w.b, w.d, WALL);
    for (const poly of plan.wallPolys) grid.fillPolygon(poly, WALL);
    for (const poly of plan.sashPolys) grid.fillPolygon(poly, WALL);
    for (const r of voidRects) {
      const c = [
        { x: r.minX, y: r.minY },
        { x: r.maxX, y: r.minY },
        { x: r.maxX, y: r.maxY },
        { x: r.minX, y: r.maxY },
      ];
      for (let i = 0; i < 4; i++) grid.fillThickSegment(c[i], c[(i + 1) % 4], 40, WALL);
    }
  };
  drawBarriers();
  // 部屋の区切り: 同じ直線上の壁と壁の間の 2m 以下の切れ目（戸・出入口）も区切る。
  // 収納の折れ戸・引戸が細い線だけで描かれていても、部屋と収納が分かれる
  for (const c of collinearGaps(walls, 2000)) grid.fillThickSegment(c.a, c.b, Math.min(c.d, 60), WALL);
  // 内外の判定では、同じ直線上の壁と壁の間（窓・出入口。記号が読めなかったものも含む）を塞いでおく。
  // 角の窓や、記号の描き方が違う窓から部屋が「外」に漏れるのを防ぐ
  const GAP = 3;
  // 手描き風の図面は線が揺れているので、同じ直線とみなす幅を広げ、全面ガラスの長い開口も塞ぐ
  const closers = plan.loose ? collinearGaps(walls, 6500, 90) : collinearGaps(walls, 4600);
  for (const c of closers) grid.fillThickSegment(c.a, c.b, c.d, GAP);
  // 4.6m を超える切れ目でも、その線上に細線（シャッター・全面ガラス・カーポートの縁）が引いてあれば塞ぐ。
  // 車庫の出入口（〜6.5m）は薄い壁として区画も分ける（車庫が外に漏れて消えないように）
  if (!plan.loose && !(globalThis as { __noLongClosers?: boolean }).__noLongClosers) {
    const thin = plan.segs.filter((sg) => sg.source === 'stroke' && !sg.dashed);
    /** 線分 a-b の上（±60mm）にある細線が、その長さの何割を覆うか */
    const thinCoverage = (a: Vec2, b: Vec2, tol = 250): number => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L <= 0) return 0;
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const nrm = { x: -u.y, y: u.x };
      const iv: [number, number][] = [];
      for (const sg of thin) {
        // シャッターの一点鎖線は壁の線から少し内側に描かれるので、±25cm まで見る（短い線の断片は数えない）
        if (Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) < 200) continue;
        const oa = (sg.a.x - a.x) * nrm.x + (sg.a.y - a.y) * nrm.y;
        const ob = (sg.b.x - a.x) * nrm.x + (sg.b.y - a.y) * nrm.y;
        if (Math.abs(oa) > tol || Math.abs(ob) > tol || Math.abs(oa - ob) > 60) continue;
        const ta = (sg.a.x - a.x) * u.x + (sg.a.y - a.y) * u.y;
        const tb = (sg.b.x - a.x) * u.x + (sg.b.y - a.y) * u.y;
        const s0 = Math.max(0, Math.min(ta, tb));
        const s1 = Math.min(L, Math.max(ta, tb));
        if (s1 > s0) iv.push([s0, s1]);
      }
      iv.sort((p, q) => p[0] - q[0]);
      let covered = 0;
      let cur: [number, number] | null = null;
      for (const v of iv) {
        if (cur && v[0] <= cur[1]) cur[1] = Math.max(cur[1], v[1]);
        else {
          if (cur) covered += cur[1] - cur[0];
          cur = [v[0], v[1]];
        }
      }
      if (cur) covered += cur[1] - cur[0];
      return covered / L;
    };
    const closeWithLine = (a: Vec2, b: Vec2, d: number) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      grid.fillThickSegment(a, b, L <= 6500 ? 60 : d, L <= 6500 ? WALL : GAP);
    };
    // 車庫・カーポートの出入口だけが対象（バルコニーや中庭の開口を塞がないように、車庫の室名が近くにある線だけ）
    const garageLabels = plan.texts.filter((t) => {
      const nm = cleanRoomName(t.str);
      return nm != null && classifyRoomName(nm) === 'garage';
    });
    // 車庫の室名、または車の記号が線の近く（4.5m 以内）にあること
    const carMarks = symbols.filter((sy) => sy.kind === 'car').map((sy) => ({ x: sy.x, y: sy.y }));
    const nearGarage = (a: Vec2, b: Vec2) => [...garageLabels, ...carMarks].some((t) => distPointSegment({ x: t.x, y: t.y }, a, b) <= 4500);
    /** 線の片側 2.5m 以内に壁が 1 つも無い（出入口は外に向いて開いている。玄関の上がり框の線などは両側に壁がある） */
    const opensOutside = (a: Vec2, b: Vec2): boolean => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const nrm = { x: -u.y, y: u.x };
      for (const sg of [1, -1]) {
        let blocked = false;
        for (const w of walls) {
          for (const q of [w.a, w.b, { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 }]) {
            const t = (q.x - a.x) * u.x + (q.y - a.y) * u.y;
            const o = ((q.x - a.x) * nrm.x + (q.y - a.y) * nrm.y) * sg;
            // 出入口の両端にある壁（側壁がそのまま外へ伸びた袖壁）は「前を塞ぐ壁」ではない
            if (t > 300 && t < L - 300 && o > 150 && o < 2500) blocked = true;
          }
          if (blocked) break;
        }
        if (!blocked) return true;
      }
      return false;
    };
    for (const c of collinearGaps(walls, 6500)) {
      const L = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
      if (L <= 4600 || !nearGarage(c.a, c.b) || !opensOutside(c.a, c.b)) continue;
      if (thinCoverage(c.a, c.b) < 0.6) continue;
      (globalThis as { __closerTrace?: string[] }).__closerTrace?.push(`collinear ${Math.round(c.a.x)},${Math.round(c.a.y)}-${Math.round(c.b.x)},${Math.round(c.b.y)} L=${Math.round(L)}`);
      closeWithLine(c.a, c.b, c.d);
    }
    // 平行な 2 枚の壁の端が向かい合っていて（車庫の両側の壁など）、端と端を結ぶ線上に細線が引いてあれば塞ぐ
    const ends: { p: Vec2; w: WWall }[] = [];
    for (const w of walls) {
      if (!w.joinedA) ends.push({ p: w.a, w });
      if (!w.joinedB) ends.push({ p: w.b, w });
    }
    for (let i = 0; i < ends.length; i++)
      for (let j = i + 1; j < ends.length; j++) {
        const e = ends[i];
        const f = ends[j];
        if (e.w === f.w) continue;
        const dx = f.p.x - e.p.x;
        const dy = f.p.y - e.p.y;
        const L = Math.hypot(dx, dy);
        const parallel = Math.abs(e.w.u.x * f.w.u.x + e.w.u.y * f.w.u.y) >= 0.98;
        if (parallel) {
          // 車庫の出入口 1 ヵ所ぶん（2.4〜6.5m。短い線は玄関の上がり框などを拾う。長い線は敷地の線を拾って外を部屋にしてしまう）
          if (L < 2400 || L > 6500) continue;
          // 結ぶ線は壁と直交（壁の向きに沿う成分が小さい）
          if (Math.abs(dx * e.w.u.x + dy * e.w.u.y) > 60) continue;
        } else {
          // 袖壁の端から、直交する側壁の端まで（2 台用シャッター・後付けガレージの間口は 7.5m まで）。
          // 結ぶ線は片方の壁の延長上（袖壁をそのまま伸ばした線）にあること
          if (L < 2400 || L > 7500) continue;
          // 伸ばすのは壁の端から外へ。壁の本体の上を戻っていく線は「延長」ではない
          // （事例01 1st-2: 袖壁の外の端から車庫の中へ 5m 戻る線が引かれ、車庫の南の帯が別の区画になっていた）
          const outward = (w: WWall, end: Vec2, other: Vec2) => {
            const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
            return (other.x - end.x) * (end.x - mid.x) + (other.y - end.y) * (end.y - mid.y) > 0;
          };
          const along = (w: WWall, end: Vec2, other: Vec2) => Math.abs(dx * w.u.x + dy * w.u.y) >= L - 60 && outward(w, end, other);
          if (!along(e.w, e.p, f.p) && !along(f.w, f.p, e.p)) continue;
        }
        if (!nearGarage(e.p, f.p) || !opensOutside(e.p, f.p) || thinCoverage(e.p, f.p) < 0.6) continue;
        (globalThis as { __closerTrace?: string[] }).__closerTrace?.push(`ends ${Math.round(e.p.x)},${Math.round(e.p.y)}-${Math.round(f.p.x)},${Math.round(f.p.y)} L=${Math.round(L)}`);
        closeWithLine(e.p, f.p, Math.max(e.w.d, f.w.d));
      }
  }
  // 画像から読んだ図面: 他の壁につながっていない壁の端どうしが近い（70cm 以内）場合は、内外の判定用に仮につなぐ
  if (plan.loose) {
    const ends: { p: Vec2; w: WWall }[] = [];
    for (const w of walls) {
      if (!w.joinedA) ends.push({ p: w.a, w });
      if (!w.joinedB) ends.push({ p: w.b, w });
    }
    for (const e of ends) {
      let best: { p: Vec2; d: number } | null = null;
      for (const f of ends) {
        if (f.w === e.w) continue;
        const d = Math.hypot(f.p.x - e.p.x, f.p.y - e.p.y);
        if (d <= 700 && (!best || d < best.d)) best = { p: f.p, d };
      }
      if (best) grid.fillThickSegment(e.p, best.p, Math.max(60, e.w.d), GAP);
    }
  }
  // 手描き風の図面: 窓・ガラス戸の線（太線）も内外の判定だけに使う
  if (plan.sketchLines) for (const sg of plan.sketchLines) grid.fillThickSegment(sg.a, sg.b, 40, GAP);
  // 地下の車庫が塗りだけで描かれている（出入口の辺に壁の線が無い）: 室名「車庫」の入った塗りの輪郭で、内外の判定だけ塞ぐ
  for (const poly of garageFillsOf(plan, level)) for (let i = 0; i < poly.length; i++) grid.fillThickSegment(poly[i], poly[(i + 1) % poly.length], 60, GAP);
  drawBarriers();
  // 同じ直線上の壁の間のわずかな切れ目（戸の枠・柱 1 本ぶん）は、壁の続き。上の「内外の判定用」の塗りで通れるままになり、
  // 戸の脇の 5cm のすき間から寝室・子供室・ホールが 1 つの部屋につながっていた。切り替え: globalThis.__NO_JAMB_GAP
  const JAMB_GAP = 250;
  if (!(globalThis as { __NO_JAMB_GAP?: boolean }).__NO_JAMB_GAP) for (const c of collinearGaps(walls, JAMB_GAP)) grid.fillThickSegment(c.a, c.b, Math.min(c.d, 60), WALL);
  grid.floodOutside();
  /** 内外判定のために塞いだ切れ目（ポーチなど、屋外に開いた区画の判定に使う） */
  const gapMask = new Uint8Array(grid.data.length);
  for (let i = 0; i < grid.data.length; i++)
    if (grid.data[i] === GAP) {
      grid.data[i] = FREE;
      gapMask[i] = 1;
    }
  // 室名の入った色塗り（カラー平面図）の輪郭: 内外の判定の後、建物の内側でだけ部屋の区切りにする
  const fillCells: number[] = [];
  // 弱い壁（柱と柱の間の「窓」だけの壁）も同じ扱い: 室名の無い断片を作っているだけなら、下で隣の部屋に戻す
  // 印（通り口の印）が横切る壁は本物の建具なので、弱い壁として外さない
  const weakWalls = walls.filter((w) => w.weak && !(usesMarks && w.openings.some((op) => opMarked(w, op))));
  const weakCells = new Set<number>();
  if (weakWalls.length) {
    const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
    for (const w of weakWalls) tmp.fillThickSegment(w.a, w.b, w.d, WALL);
    for (let i = 0; i < tmp.data.length; i++)
      if (tmp.data[i] === WALL && grid.data[i] === WALL) {
        fillCells.push(i);
        weakCells.add(i);
      }
  }
  /** 弱い壁（壁ごと）の升。印の無い弱い開口の升は unmarkedCellOp（両方に入る升もある） */
  const weakWallCells = new Set(weakCells);
  // 印の無い弱い開口の区間も「戻せる区切り」に入れる（升 → どの開口か）
  const unmarkedCellOp = new Map<number, number>();
  /** 床の目地（タイルの升目）が何本も横切っている「印の無い弱い開口」（unmarkedOps の添字）: 壁でも建具でもなく、ひと続きの床 */
  const patternOps = new Set<number>();
  unmarkedOps.slice(0, 250).forEach((uo, k) => {
    if (patternCrossings(uo.w, uo.op.t0, uo.op.t1, plan.segs) >= PATTERN_CROSS_MIN || tileGridAcross(uo.w, uo.op.t0, uo.op.t1, plan.segs)) patternOps.add(k);
  });
  if (unmarkedOps.length) {
    const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
    unmarkedOps.slice(0, 250).forEach((uo, k) => tmp.fillThickSegment(wallPoint(uo.w, uo.op.t0), wallPoint(uo.w, uo.op.t1), uo.w.d, k + 2));
    for (let i = 0; i < tmp.data.length; i++)
      if (tmp.data[i] >= 2 && grid.data[i] === WALL) {
        if (!weakCells.has(i)) fillCells.push(i);
        weakCells.add(i);
        unmarkedCellOp.set(i, tmp.data[i] - 2);
      }
  }
  if (plan.roomFills.length && !(globalThis as { __NO_ROOM_FILLS?: boolean }).__NO_ROOM_FILLS) {
    const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
    for (const poly of plan.roomFills) for (let i = 0; i < poly.length; i++) tmp.fillThickSegment(poly[i], poly[(i + 1) % poly.length], 30, WALL);
    for (let i = 0; i < tmp.data.length; i++)
      if (tmp.data[i] === WALL && grid.data[i] === FREE) {
        grid.data[i] = WALL;
        fillCells.push(i);
      }
  }
  if ((globalThis as any).__DBG_STAGE === 1) (globalThis as any).__DBG_GRID?.(grid, plan, level, grid.labelComponents().labels);
  /** 玄関の区画の中の、框の先の床（ホールの室名が無い）の升 */
  let stepFloors: number[][] = [];
  // 玄関の土間と床の境は、描かれた上がり框の線で決める（floorEdges.ts）。切り替え: globalThis.__NO_STEP_EDGE
  if (!plan.scan && !plan.loose && !(globalThis as { __NO_STEP_EDGE?: boolean }).__NO_STEP_EDGE) stepFloors = cutAtEntranceStep(grid, plan, walls, segsU, level);
  // 帖数よりずっと小さく読まれた部屋: 戸の無い「開口だけの壁」で隣に取られた床を戻す（areaFit.ts）。切り替え: globalThis.__NO_SHORT_ROOM
  if (!plan.scan && !plan.loose) openShortRoomGaps(grid, plan, walls, usesMarks ? passMarks : [], unmarkedSet, level, warnings);
  // 1つの区画に別々の部屋の室名が入っている場合は、戸・間仕切りの線で分け直す
  {
    const doors: { a: Vec2; b: Vec2 }[] = [];
    // 通り抜けの収納は、先に両側の口でふさぐ（storageNooks.ts）
    if (!plan.scan && !plan.loose) {
      const stores = walkThroughStores(grid, grid.labelComponents().labels, plan.texts.flatMap((t) => { const nm = cleanRoomName(t.str); const ty = nm ? classifyRoomName(nm) : null; return ty ? [{ x: t.x, y: t.y, type: ty }] : []; }), wallEndsOf(walls));
      for (const nook of stores) {
        for (const c of nook.block) grid.data[c] = WALL;
        (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 通り抜けの収納を両側の口で分けた（口 ${nook.mouths.join('・')}mm・${((nook.cells.length * res * res) / 1e6).toFixed(1)}㎡）`);
      }
    }
    splitMergedRegions(grid, plan, usesMarks ? passMarks : [], doors);
    // 印で分けた所には戸を付ける（印は人が通る建具に付く）
    doors.forEach(({ a, b }, i) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = a.x * u.x + a.y * u.y;
      const o = a.x * n.x + a.y * n.y;
      const g = -(9500 + i);
      walls.push({ a, b, u, n, d: 100, t0, t1: t0 + L, o, g, openings: [{ g, o, d: 100, t0: t0 + 30, t1: t0 + L - 30, kind: 'window', confidence: 0.8 }], joinedA: true, joinedB: true });
      (globalThis as { __markTrace?: string[] }).__markTrace?.push(`L${level} 印で分けた戸 ${Math.round(L)}`);
    });
  }
  if ((globalThis as any).__DBG_STAGE === 2) (globalThis as any).__DBG_GRID?.(grid, plan, level, grid.labelComponents().labels);
  // 色塗りの線で割れて名前の無い断片になった所は、その線を外して隣の部屋に戻す
  // 室名の書かれていない図面（電灯図・設備図）では、名前の無いことは断片の証拠にならないので、区画をそのまま残す（__NO_KEEP_UNNAMED で元の動き）
  const roomNameCount = plan.texts.filter((t) => { const nm = cleanRoomName(t.str); const ty = nm ? classifyRoomName(nm) : null; return ty != null && ty !== 'stairs'; }).length;
  const keepUnnamed = !!plan.framed && roomNameCount < 3 && !(globalThis as { __NO_KEEP_UNNAMED?: boolean }).__NO_KEEP_UNNAMED;
  if (fillCells.length && !keepUnnamed) {
    const named = plan.texts.filter((t) => {
      const nm = cleanRoomName(t.str);
      return (nm && (classifyRoomName(nm) != null || looksLikeRoomName(nm))) || parseAreaLabel(t.str) != null || parseStairMark(t.str) != null;
    });
    // 隣り合う塗りの境目にできる細い隙間（0.3㎡未満）は区切りの一部として埋める
    {
      const { labels: lb, sizes: sz } = grid.labelComponents();
      const sliverCells = (0.3 * 1e6) / (grid.res * grid.res);
      const touchesFill = new Set<number>();
      for (const i of fillCells) {
        // 印の無い弱い開口のそばの細い断片は、埋めずに下で隣の部屋へ戻す
        if (unmarkedCellOp.has(i)) continue;
        const x = i % grid.w;
        for (const j of [x > 0 ? i - 1 : -1, x < grid.w - 1 ? i + 1 : -1, i - grid.w, i + grid.w]) if (j >= 0 && j < lb.length && lb[j]) touchesFill.add(lb[j]);
      }
      for (let i = 0; i < lb.length; i++) if (lb[i] && sz[lb[i]] < sliverCells && touchesFill.has(lb[i])) grid.data[i] = WALL;
    }
    for (let iter = 0; iter < 3; iter++) {
      const { labels: lb, sizes: szIter } = grid.labelComponents();
      const hasName = new Set<number>();
      for (const t of named) {
        const l = labelNear(grid, lb, t);
        if (l) hasName.add(l);
      }
      // 弱い壁を挟んで戻してよい断片: 文字が 1 つも無く 2㎡ 以上（通路・玄関収納のような小さな室は、室名が壁に掛かって拾えなくても戻さない）
      const hasAnyText = new Set<number>();
      for (const t of plan.texts) {
        const l = labelNear(grid, lb, t);
        if (l) hasAnyText.add(l);
      }
      const weakMergeOk = (u: number) => !hasAnyText.has(u) && (szIter[u] ?? 0) >= (2 * 1e6) / (grid.res * grid.res);
      // 印の無い弱い開口（細い線だけの「引戸」）を挟んで、名前の無い断片 u を隣 v に戻してよいか:
      //  (a) u が奥行 800 mm 以下の細い帯（ハンガーパイプ・棚・壁付けの造作の線と壁の間）
      //  (b) v に帖数が書いてあり、いまは足りず、u を足すと帖数に近づく（オープンクローゼット・パントリーの棚の線）
      //  (c) v が浴室で、ユニットバスとして小さすぎる（浴槽の縁の線で 2 つに割れている）
      // どれでもなければ戻さない（木の描かれた坪庭のような、印の無い窓に囲まれた区画を部屋に混ぜない）
      let unmarkedMergeOk: (u: number, v: number) => boolean = () => false;
      // 名前の無い断片 u を隣 v に戻すと、v が図面の帖数を 6% 以上超えて今より遠ざかるなら戻さない（v は u 抜きで帖数どおり）。
      // 色塗りの境目で分かれた名前の無い通路が、帖数を見ずに隣の FC（2帖）に戻されて 4.6 帖になっていた（事例07 1 階）
      let overTatami: (u: number, v: number) => boolean = () => false;
      {
        const cellM2 = (grid.res * grid.res) / 1e6;
        const tats = new Map<number, number[]>();
        for (const t of named) {
          const ar = parseAreaLabel(t.str);
          const tat = ar?.tatami ?? (ar?.m2 ? ar.m2 / 1.62 : undefined);
          if (!tat) continue;
          const l = labelNear(grid, lb, t);
          if (l) (tats.get(l) ?? tats.set(l, []).get(l)!).push(tat);
        }
        overTatami = (u, v) => {
          const ts = tats.get(v) ?? [];
          if (ts.length !== 1) return false;
          // 升の面積は壁の厚みぶん小さい（壁芯の面積の 0.93 倍ほど）
          const T = ts[0] * 1.62 * 0.93;
          const au = (szIter[u] ?? 0) * cellM2;
          const av = (szIter[v] ?? 0) * cellM2;
          return av + au > T * 1.06 && Math.abs(av + au - T) > Math.abs(av - T);
        };
      }
      if (unmarkedCellOp.size) {
        const cellM2 = (grid.res * grid.res) / 1e6;
        const box = new Map<number, [number, number, number, number]>();
        for (let i = 0; i < lb.length; i++) {
          const l = lb[i];
          if (!l) continue;
          const x = i % grid.w;
          const y = (i / grid.w) | 0;
          const b = box.get(l);
          if (!b) box.set(l, [x, y, x, y]);
          else {
            if (x < b[0]) b[0] = x;
            if (y < b[1]) b[1] = y;
            if (x > b[2]) b[2] = x;
            if (y > b[3]) b[3] = y;
          }
        }
        const typesIn = new Map<number, Set<RoomType>>();
        const tatamiIn = new Map<number, number[]>();
        for (const t of named) {
          const l = labelNear(grid, lb, t);
          if (!l) continue;
          const nm = cleanRoomName(t.str);
          const ty = nm ? classifyRoomName(nm) : null;
          if (ty) (typesIn.get(l) ?? typesIn.set(l, new Set()).get(l)!).add(ty);
          const ar = parseAreaLabel(t.str);
          const tat = ar?.tatami ?? (ar?.m2 ? ar.m2 / 1.62 : undefined);
          if (tat) (tatamiIn.get(l) ?? tatamiIn.set(l, []).get(l)!).push(tat);
        }
        unmarkedMergeOk = (u, v) => {
          const b = box.get(u);
          if (!b) return false;
          const depth = Math.min(b[2] - b[0] + 1, b[3] - b[1] + 1) * grid.res;
          const au = (szIter[u] ?? 0) * cellM2;
          const av = (szIter[v] ?? 0) * cellM2;
          const tats = tatamiIn.get(v) ?? [];
          // 升の面積は壁の厚みぶん小さい（壁芯の面積の 0.93 倍ほど）
          const T = tats.length === 1 ? tats[0] * 1.62 * 0.93 : null;
          // v の帖数が、u を足すと合わなくなる（6% 超の超過で、今より遠ざかる）なら別の区画（戸の付いた収納など）
          if (T != null && av + au > T * 1.06 && Math.abs(av + au - T) > Math.abs(av - T)) return false;
          if (depth <= 800) return true;
          if (T != null && av < T * 0.97 && av + au <= T * 1.1 && Math.abs(av + au - T) < Math.abs(av - T)) return true;
          const ty = typesIn.get(v);
          if (ty?.has('bath') && ty.size === 1 && av < 1.9 && av + au <= 3.4) return true;
          return false;
        };
      }
      // 塗りの線の両側の区画（線の太さ分だけ離れて見る）
      const sides = (i: number): number[] => {
        const x = i % grid.w;
        const out = new Set<number>();
        // 壁の帯（弱い壁・印の無い開口）は壁厚ぶん（〜120 mm = 6 升）先まで見る。色塗りの線は細いので 3 升
        const reach = weakCells.has(i) ? 6 : 3;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          for (let k = 1; k <= reach; k++) {
            const xx = x + dx * k;
            const j = i + dx * k + dy * k * grid.w;
            if (xx < 0 || xx >= grid.w || j < 0 || j >= lb.length) break;
            if (lb[j]) {
              out.add(lb[j]);
              break;
            }
            if (grid.data[j] !== WALL) break;
          }
        }
        return [...out];
      };
      // 中庭・バルコニー・吹抜など屋外扱いの区画: 弱い壁（中庭のガラス壁のこともある）を挟んでは戻さない
      const outdoorLabels = new Set<number>();
      for (const t of named) {
        const nm = cleanRoomName(t.str);
        const ty = nm ? classifyRoomName(nm) : null;
        if (ty && (OUTDOOR_TYPES.includes(ty) || ty === 'void')) {
          const l = labelNear(grid, lb, t);
          if (l) outdoorLabels.add(l);
        }
      }
      // 名前の無い断片ごとに、塗りの線を挟んで接する長さが最も長い隣の区画を選ぶ
      const contact = new Map<number, Map<number, number>>();
      const cellSides = new Map<number, number[]>();
      for (const i of fillCells) {
        if (grid.data[i] !== WALL) continue;
        const sd = sides(i);
        if (sd.length !== 2) continue;
        if (weakCells.has(i) && (outdoorLabels.has(sd[0]) || outdoorLabels.has(sd[1]))) continue;
        cellSides.set(i, sd);
        for (const [u, v] of [sd, [sd[1], sd[0]]]) {
          if (hasName.has(u)) continue;
          if (weakCells.has(i) && !(unmarkedCellOp.has(i) && (unmarkedMergeOk(u, v) || patternOps.has(unmarkedCellOp.get(i)!))) && !(weakWallCells.has(i) && weakMergeOk(u))) continue;
          if (!weakCells.has(i) && overTatami(u, v)) continue;
          const m = contact.get(u) ?? new Map<number, number>();
          m.set(v, (m.get(v) ?? 0) + 1);
          contact.set(u, m);
        }
      }
      const mergeTo = new Map<number, number>();
      // 車庫の塗りに接する大きな名前の無い断片（アプローチ・庭）は車庫に戻さない
      const garageLabels = new Set<number>();
      for (const t of named) {
        const nm = cleanRoomName(t.str);
        if (nm && classifyRoomName(nm) === 'garage') {
          const l = labelNear(grid, lb, t);
          if (l) garageLabels.add(l);
        }
      }
      const { sizes: szNow } = grid.labelComponents();
      const bigCells = (12 * 1e6) / (grid.res * grid.res);
      for (const [u, m] of contact) {
        const order = [...m.entries()].sort((a, b) => b[1] - a[1]);
        const pick = order.find(([v]) => !(garageLabels.has(v) && (szNow[u] ?? 0) >= bigCells));
        if (pick) mergeTo.set(u, pick[0]);
      }
      let changedAny = false;
      for (const [i, sd] of cellSides) {
        const [u, v] = sd;
        if (mergeTo.get(u) === v || mergeTo.get(v) === u) {
          grid.data[i] = FREE;
          changedAny = true;
        }
      }
      if (!changedAny) break;
    }
  }
  // 部屋に戻した弱い壁（真ん中の升が通れるようになったもの）は、壁・建具ごと無かったことにする
  for (const w of weakWalls) {
    const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
    const [cx, cy] = grid.cellOf(mid);
    if (grid.get(cx, cy) !== FREE) continue;
    const k = walls.indexOf(w);
    if (k >= 0) walls.splice(k, 1);
    warnings.push(`${level}階: 柱と柱の間の線を引戸と読んでいた壁（${Math.round(Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)).toLocaleString()}mm）を外しました（家具の縁）`);
  }
  // 部屋に戻した「印の無い弱い開口」: その区間を壁から切り取る（残りの壁・建具はそのまま）
  if (unmarkedOps.length) {
    const cuts = new Map<WWall, DetectedOpening[]>();
    for (const { w, op } of unmarkedOps) {
      if (!walls.includes(w)) continue;
      // 区間に沿って見て、半分以上が通れるようになっていたら戻したとみなす（真ん中は直交する壁が横切っていることがある）
      let free = 0;
      const N = 11;
      for (let k = 0; k < N; k++) {
        const [cx, cy] = grid.cellOf(wallPoint(w, op.t0 + ((op.t1 - op.t0) * (k + 0.5)) / N));
        if (grid.get(cx, cy) === FREE) free++;
      }
      if (free < N / 2) continue;
      (cuts.get(w) ?? cuts.set(w, []).get(w)!).push(op);
    }
    for (const [w, ops] of cuts) {
      cutWallSpans(walls, w, ops.map((op) => [op.t0, op.t1] as [number, number]));
      for (const op of ops) warnings.push(`${level}階: 細い線だけの「引戸」（${Math.round(op.t1 - op.t0).toLocaleString()}mm）は通り口の印が無いので、棚・パイプなどの線として外しました`);
    }
  }
  // 線の通る範囲に縮めた「印の無い窓」のせいで、ホールなどの床が吹抜の区画に流れ込んだら、縮める前の隙間いっぱいに戻す（parser/thinLines.ts）
  if (!(globalThis as { __NO_GAP_TRIM?: boolean }).__NO_GAP_TRIM && walls.some((w) => w.openings.some((op) => op.trimmed && op.cutBack))) {
    const { labels: lb0 } = grid.labelComponents();
    const voidLabels = new Set<number>();
    for (const t of plan.texts) {
      const nm = cleanRoomName(t.str);
      if (!nm || classifyRoomName(nm) !== 'void') continue;
      const l = labelNear(grid, lb0, t);
      if (l) voidLabels.add(l);
    }
    if (voidLabels.size) {
      const at = (p: Vec2): number => {
        const [x, y] = grid.cellOf(p);
        return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? lb0[y * grid.w + x] : 0;
      };
      for (const { wall, span } of restoreTrimmedIntoVoid(walls, at, voidLabels, res)) {
        const ta = wall.a.x * wall.u.x + wall.a.y * wall.u.y;
        const tb = wall.b.x * wall.u.x + wall.b.y * wall.u.y;
        if (span[0] < ta) wall.a = wallPoint(wall, span[0]);
        if (span[1] > tb) wall.b = wallPoint(wall, span[1]);
        grid.fillThickSegment(wallPoint(wall, span[0]), wallPoint(wall, span[1]), wall.d, WALL);
      }
    }
  }
  const { labels, sizes } = grid.labelComponents();
  /** 玄関の区画から分けた「框の先の床」（ホール）の区画 */
  const hallBeyondStep = new Set<number>();
  if (!plan.scan && !plan.loose && !(globalThis as { __NO_DOMA_SPLIT?: boolean }).__NO_DOMA_SPLIT) {
    const names = plan.texts.map((t) => ({ t, nm: cleanRoomName(t.str) })).map(({ t, nm }) => ({ x: t.x, y: t.y, type: nm ? classifyRoomName(nm) : null }));
    const cellAt = (p: Vec2): number => {
      const [x, y] = grid.cellOf(p);
      return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? y * grid.w + x : -1;
    };
    const entranceLabels = new Set<number>();
    for (const n of names) {
      if (n.type !== 'entrance') continue;
      const i = cellAt(n);
      if (i >= 0 && labels[i]) entranceLabels.add(labels[i]);
    }
    const strokes = segsU.filter((sg) => sg.source === 'stroke' && !sg.dashed && Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) >= 40);
    // 通り芯の一点鎖線と吹抜の × を除いた線（床を細かく区切って、目地・框を見分けられなくする）
    const wider = (p: number[] | null, q: number[] | null) => (p && q ? (q.length > p.length ? q : p) : (p ?? q));
    let cleaned: typeof strokes | null = null;
    const clean = () => (cleaned ??= withoutChainLines(segsU.filter((sg) => sg.source === 'stroke' && !sg.dashed)).filter((sg) => Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) >= 40));
    for (const l of entranceLabels) {
      const byStep = stepFloors.map((cells) => cells.filter((i) => labels[i] === l)).find((cells) => (cells.length * res * res) / 1e6 >= 0.8);
      const inRegion = names.filter((n) => { const i = cellAt(n); return n.type != null && i >= 0 && labels[i] === l; });
      const found =
        byStep ??
        (inRegion.every((n) => n.type === 'entrance' || n.type === 'hall' || n.type === 'stairs') && inRegion.filter((n) => n.type === 'entrance').length === 1
          ? splitAtFrame(grid, labels, l, clean(), inRegion.find((n) => n.type === 'entrance')!, inRegion.filter((n) => n.type === 'hall'))?.cells
          : null) ??
        wider(splitEntranceFloor(grid, labels, l, strokes, names), splitEntranceFloor(grid, labels, l, clean(), names));
      if (!found) continue;
      const nl = sizes.length;
      sizes.push(found.length);
      sizes[l] -= found.length;
      for (const i of found) labels[i] = nl;
      hallBeyondStep.add(nl);
      // 土間と、分けた床の間に読めている「壁」は框の線（細い 2 本線が、となりの壁の続きとして壁になったもの）。
      // 残すと 3D で玄関の中に壁が立つ（事例07: 土間収納の壁の続きとして、框の上に 1.8m の壁）
      const at = (p: Vec2): number => {
        const i = cellAt(p);
        return i >= 0 ? labels[i] : 0;
      };
      for (const wl of [...walls]) {
        const spans: [number, number][] = [];
        let run: [number, number] | null = null;
        const off = wl.d / 2 + 2.5 * res;
        for (let t = wl.t0 + 50; t <= wl.t1 - 50 + 1e-6; t += 100) {
          const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
          const la = at({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off });
          const lb = at({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off });
          if ((la === l && lb === nl) || (la === nl && lb === l)) run = run ? [run[0], t + 50] : [t - 50, t + 50];
          else if (run) {
            spans.push(run);
            run = null;
          }
        }
        if (run) spans.push(run);
        const long = spans.filter(([a, b]) => b - a >= 300);
        if (long.length) cutWallSpans(walls, wl, long);
      }
      // 分けた床が、弱い壁の「線の無い区間」（階段の縁の線が階段の所で終わった先。図面には何も描かれていない）をはさんで
      // ホールに接していれば、同じホールにして、その区間を壁から切り取る（1 つのホールが「ホール」2 室に分かれていた。weakWallLines.ts）
      {
        const hallLabels = new Set<number>();
        for (const n of names) {
          if (n.type !== 'hall') continue;
          const i = cellAt(n);
          if (i >= 0 && labels[i] && labels[i] !== nl) hallLabels.add(labels[i]);
        }
        for (const wl of [...walls]) {
          if (!wl.weak || !hallLabels.size) continue;
          const off = wl.d / 2 + 2.5 * res;
          const hit: { span: [number, number]; to: number }[] = [];
          for (const [g0, g1] of linelessSpans(wl, strokes)) {
            const cnt = new Map<number, number>();
            let n = 0;
            for (let t = g0 + 50; t <= g1 - 50 + 1e-6; t += 100) {
              const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
              const la = at({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off });
              const lb = at({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off });
              n++;
              const other = la === nl ? lb : lb === nl ? la : 0;
              if (other && hallLabels.has(other)) cnt.set(other, (cnt.get(other) ?? 0) + 1);
            }
            const best = [...cnt.entries()].sort((p, q) => q[1] - p[1])[0];
            if (best && best[1] >= n * 0.7) hit.push({ span: [g0, g1], to: best[0] });
          }
          if (!hit.length) continue;
          const to = hit[0].to;
          const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
          for (const h of hit) if (h.to === to) tmp.fillThickSegment(wallPoint(wl, h.span[0] + wl.d / 2), wallPoint(wl, h.span[1] - wl.d / 2), wl.d, WALL);
          let moved = 0;
          for (let i = 0; i < tmp.data.length; i++) {
            if (tmp.data[i] === WALL && !labels[i]) {
              grid.data[i] = FREE;
              labels[i] = to;
              moved++;
            } else if (labels[i] === nl) {
              labels[i] = to;
              moved++;
            }
          }
          sizes[to] += moved;
          sizes[nl] = 0;
          hallBeyondStep.delete(nl);
          cutWeakSpans(walls, wl, hit.filter((h) => h.to === to).map((h) => h.span));
          (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 框の先の床を、線の無い弱い壁（${hit.map((h) => Math.round(h.span[1] - h.span[0])).join('・')}mm）の向こうのホールと同じ区画にした`);
          break;
        }
      }
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 玄関の区画: 框の先の床（線の無い範囲 ${((found.length * res * res) / 1e6).toFixed(2)}㎡）をホールに分けた`);
    }
  }
  // 吹抜の区画は手すり壁（壁の色ではない帯）の内側だけ。手すり壁の切れ目からまわりのホールへあふれた分を、別の床に分ける（voidRails.ts）
  if (level >= 2 && plan.trimBands?.length && !plan.scan && !plan.loose) {
    const labelAtPt = (p: Vec2): number => {
      const [x, y] = grid.cellOf(p);
      return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
    };
    const onBand = (p: Vec2) => plan.trimBands!.some((poly) => pointInPolygon(p, poly));
    for (const t of plan.texts) {
      const nm = cleanRoomName(t.str);
      if (!nm || classifyRoomName(nm) !== 'void') continue;
      const l = labelAtPt(t);
      if (!l) continue;
      const rails: Rail[] = [];
      const railWalls: WWall[] = [];
      for (const wl of walls) {
        if (wl.t1 - wl.t0 < 600 || wl.openings.length) continue;
        let on = 0;
        let both = 0;
        let n = 0;
        const off = wl.d / 2 + 2.5 * res;
        for (let q = wl.t0 + 50; q <= wl.t1 - 50 + 1e-6; q += 100) {
          const p = wallPoint(wl, q);
          n++;
          if (onBand(p)) on++;
          if (labelAtPt({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off }) === l && labelAtPt({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off }) === l) both++;
        }
        if (on < n * 0.8 || both < n * 0.6) continue;
        rails.push({ a: wl.a, b: wl.b, d: wl.d });
        railWalls.push(wl);
      }
      const parts = cellsOutsideRails(grid, labels, l, t, rails);
      if (!parts.length) continue;
      for (const part of parts) {
        const nl = sizes.length;
        sizes.push(part.length);
        sizes[l] -= part.length;
        for (const i of part) labels[i] = nl;
        hallBeyondStep.add(nl);
        // 吹抜・分けた床と、となりの名前の無い床の間の「弱い壁」（階段の縁の線を壁の続きと読んだもの）は、手すり・通路の所なので壁にしない。
        // 分けた床の側の区間は、となりの床とつなぐ
        for (const wl of [...walls]) {
          if (!wl.weak) continue;
          const off = wl.d / 2 + 2.5 * res;
          const join = new Map<number, number[]>();
          const drop: number[] = [];
          for (let q = wl.t0 + 50; q <= wl.t1 - 50 + 1e-6; q += 100) {
            const p = wallPoint(wl, q);
            const la = labelAtPt({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off });
            const lb = labelAtPt({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off });
            const other = la === nl ? lb : lb === nl ? la : 0;
            if (other && other !== nl && other !== l) join.set(other, [...(join.get(other) ?? []), q]);
            else if (la === l || lb === l) drop.push(q);
          }
          const best = [...join.entries()].sort((a, b) => b[1].length - a[1].length)[0];
          const named = (lab: number) => plan.texts.some((q) => { const nq = cleanRoomName(q.str); const ty = nq ? classifyRoomName(nq) : null; return ty != null && ty !== 'hall' && ty !== 'stairs' && labelAtPt(q) === lab; });
          if (!best || best[1].length < 4 || named(best[0])) continue;
          const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
          tmp.fillThickSegment(wallPoint(wl, Math.min(...best[1])), wallPoint(wl, Math.max(...best[1])), wl.d, WALL);
          let moved = 0;
          for (let i = 0; i < labels.length; i++) {
            if (labels[i] === nl || (tmp.data[i] === WALL && !labels[i] && grid.data[i] === WALL)) {
              if (!labels[i]) grid.data[i] = FREE;
              labels[i] = best[0];
              moved++;
            }
          }
          sizes[best[0]] += moved;
          sizes[nl] = 0;
          hallBeyondStep.delete(nl);
          const lo = Math.min(...best[1], ...drop) - 50;
          const hi = Math.max(...best[1], ...drop) + 50;
          cutWeakSpans(walls, wl, [[lo, hi]]);
          break;
        }
        (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 吹抜の手すり壁の外の床 ${((part.length * res * res) / 1e6).toFixed(2)}㎡ を吹抜から分けた`);
      }
      warnings.push(`${level}階: 吹抜は、手すり壁（帯で描かれた低い壁）の内側だけにしました（手すり壁の外はホールの床。違えば方眼で部屋の範囲を直せます）`);
    }
  }
  // ひと続きのホールを、壁の端どうしを結んだだけの区切りで 2 つに分けない。
  // 「ホール」と書いた床の先の、室名が無い（または UP・DN の印だけの）床との間に、壁の線も戸の記号も描かれていない所はひと続き。
  // （UP・DN の文字が室名と同じに扱われ、階段の前の床が「階段 4.4㎡」や 2 つ目の「ホール」になり、間に下がり壁ができていた）
  // 切り替え: globalThis.__NO_HALL_SPAN_JOIN（roomJoins.ts の __NO_HALL_JOIN とは別の決まり）
  if (!plan.scan && !plan.loose && !(globalThis as { __NO_HALL_SPAN_JOIN?: boolean }).__NO_HALL_SPAN_JOIN) {
    const labAt = (p: Vec2): number => {
      const [x, y] = grid.cellOf(p);
      return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
    };
    const typesOf = new Map<number, Set<RoomType>>();
    for (const t of plan.texts) {
      const nm = cleanRoomName(t.str);
      const ty = nm ? classifyRoomName(nm) : null;
      const other = !ty && (parseAreaLabel(t.str) != null || (nm != null && !parseStairMark(t.str) && looksLikeRoomName(nm)));
      const l = ty || other ? labelNear(grid, labels, t) : 0;
      if (l) (typesOf.get(l) ?? typesOf.set(l, new Set()).get(l)!).add(ty ?? 'other');
    }
    const onlyHall = (l: number) => { const q = typesOf.get(l); return !!q && q.size === 1 && q.has('hall'); };
    const nameless = (l: number) => !typesOf.has(l) && !hallBeyondStep.has(l);
    const spans = hallJoinSpans(walls, labAt, onlyHall, nameless, plan.segs, res);
    // 戸が 2 つ以上開く、室名の無い通り道（hallJoin.ts の passLabels）。ホールに用途の分からない書き込みがあってもよい
    const pass = passLabels(walls, labAt, nameless, res);
    const hallish = (l: number) => { const q = typesOf.get(l); return !!q && q.has('hall') && [...q].every((t) => t === 'hall' || t === 'other'); };
    if (pass.size) spans.push(...hallJoinSpans(walls, labAt, hallish, (l) => pass.has(l) && !spans.some((sp) => sp.from === l), plan.segs, res, true));
    // 袖壁で少しくびれているだけの 1 部屋（ウォークインの真ん中の袖壁など）: 建具の線の無い切れ目の先の、室名の無い床を足すと、
    // 図面に書いた広さ（帖・㎡）に合うなら、ひと続き。切り替え: globalThis.__NO_AREA_SPAN_JOIN
    if (!(globalThis as { __NO_AREA_SPAN_JOIN?: boolean }).__NO_AREA_SPAN_JOIN) {
      const want = new Map<number, number[]>();
      for (const t of plan.texts) {
        const ar = parseAreaLabel(t.str);
        const m2 = ar?.m2 ?? (ar?.tatami ? ar.tatami * 1.62 : 0);
        const l = m2 ? labelNear(grid, labels, t) : 0;
        if (l) (want.get(l) ?? want.set(l, []).get(l)!).push(m2);
      }
      // 室名の字と広さの字が、袖壁の線をはさんだ別々の区画に入っている（同じ書き込みの上下の行）: 広さは室名の区画のもの
      const nameAt = plan.texts.filter((t) => { const nm = cleanRoomName(t.str); return parseAreaLabel(t.str) == null && nm != null && classifyRoomName(nm) != null; }).map((t) => ({ t, l: labelNear(grid, labels, t) }));
      const moved = new Set<number>();
      for (const t of plan.texts) {
        const l = parseAreaLabel(t.str) ? labelNear(grid, labels, t) : 0;
        if (!l || nameAt.some((q) => q.l === l) || want.get(l)?.length !== 1) continue;
        const own = nameAt.filter((q) => q.l && Math.abs(q.t.x - t.x) < 60 && t.y - q.t.y > 0 && t.y - q.t.y < 400);
        if (own.length !== 1 || want.has(own[0].l)) continue;
        want.set(own[0].l, want.get(l)!);
        want.delete(l);
        moved.add(l);
      }
      const m2Of = (l: number) => ((sizes[l] ?? 0) * res * res) / 1e6 / 0.93; // 升の面積は壁の厚みぶん小さい
      const short = (l: number) => want.get(l)?.length === 1 && m2Of(l) < want.get(l)![0] * 0.85 && !onlyHall(l);
      const named = new Set(plan.texts.filter((t) => { const nm = cleanRoomName(t.str); return parseAreaLabel(t.str) != null || (nm != null && (classifyRoomName(nm) != null || looksLikeRoomName(nm))); }).map((t) => labelNear(grid, labels, t)));
      for (const l of moved) named.delete(l);
      for (const sp of hallJoinSpans(walls, labAt, short, (l) => !named.has(l), plan.segs, res))
        if (Math.abs(m2Of(sp.from) + m2Of(sp.to) + ((sp.t1 - sp.t0) * sp.wall.d) / 1e6 - want.get(sp.to)![0]) < want.get(sp.to)![0] * 0.1) {
          spans.push(sp);
          (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 図面の広さに合うよう続きの床をつないだ ${want.get(sp.to)![0].toFixed(1)}㎡`);
        }
    }
    const to = new Map<number, number>();
    for (const sp of spans) {
      if (to.has(sp.from) && to.get(sp.from) !== sp.to) continue;
      to.set(sp.from, sp.to);
      const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
      tmp.fillThickSegment(wallPoint(sp.wall, sp.t0), wallPoint(sp.wall, sp.t1), sp.wall.d, WALL);
      for (let i = 0; i < labels.length; i++)
        if (tmp.data[i] === WALL && grid.data[i] === WALL && !labels[i]) {
          grid.data[i] = FREE;
          labels[i] = sp.to;
          sizes[sp.to]++;
        }
    }
    if (to.size) {
      for (let i = 0; i < labels.length; i++) {
        const v = to.get(labels[i]);
        if (v) labels[i] = v;
      }
      for (const [u, v] of to) {
        sizes[v] += sizes[u];
        sizes[u] = 0;
      }
      for (const w of new Set(spans.map((sp) => sp.wall))) cutWallSpans(walls, w, spans.filter((sp) => sp.wall === w && to.get(sp.from) === sp.to).map((sp) => [sp.t0, sp.t1] as [number, number]));
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F ホールの続きの床を ${to.size} か所つないだ`);
    }
  }
  // 線で囲んだ PS・DS は、まわりの部屋から分ける（shaftBox.ts）。切り替え: globalThis.__NO_SHAFT
  if (!plan.scan && !plan.loose)
    for (const t of plan.texts) {
      if (!isShaftName(t.str)) continue;
      const l = labelNear(grid, labels, t);
      if (!l) continue;
      const wallAt = (q: Vec2): boolean => { const [x, y] = grid.cellOf(q); return grid.get(x, y) === WALL; };
      const b = shaftBox(t, segsU, wallAt);
      if (!b) continue;
      const cells: number[] = [];
      for (let i = 0; i < labels.length; i++) {
        if (labels[i] !== l) continue;
        const c = grid.centerOf(i % grid.w, (i / grid.w) | 0);
        if (c.x > b.minX && c.x < b.maxX && c.y > b.minY && c.y < b.maxY) cells.push(i);
      }
      // 区画の大半が囲みの中なら、区画そのものが縦穴（名前は下の文字の割り当てで付く）
      if (cells.length * res * res < 0.08e6 || cells.length > sizes[l] * 0.6) continue;
      const nl = sizes.length;
      sizes.push(cells.length);
      sizes[l] -= cells.length;
      for (const i of cells) labels[i] = nl;
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F ${t.str} を分けた ${((cells.length * res * res) / 1e6).toFixed(2)}㎡`);
    }
  (globalThis as any).__DBG_GRID?.(grid, plan, level, labels);

  // ---- 文字の割り当て ----
  interface RoomAcc {
    id: number;
    names: { str: string; type: RoomType; size: number; x: number; y: number; own?: boolean }[];
    /** 辞書に無いが室名らしい文字（「美容院区画」「バックヤード」など） */
    others: { str: string; size: number; x: number; y: number }[];
    areas: { tatami: number; x: number; y: number }[];
    tatami?: number;
    stair?: 'up' | 'down';
    /** 縦穴（PS・DS）の字。ほかに室名が無い区画だけの名前になる */
    shaft?: { str: string; size: number; x: number; y: number };
    textPos?: Vec2;
    /** 「下部物入」。ほかに名前が無い小さな区画だけの名前になる */
    low?: { str: string; type: RoomType; size: number; x: number; y: number; maxM2: number };
  }
  const acc = new Map<number, RoomAcc>();
  const labelAt = (p: Vec2): number => {
    const near = labelNear(grid, labels, p);
    if (near) return near;
    const [cx, cy] = grid.cellOf(p);
    for (let r = 0; r <= 8; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= grid.w || y >= grid.h) continue;
          const l = labels[y * grid.w + x];
          if (l) return l;
        }
      }
    }
    return 0;
  };
  /** 文字を区画に割り当てる（only を渡すと、その区画に入る文字だけをやり直す: 階段を別の区画に分けた後） */
  const collectTexts = (only?: Set<number>) => {
    if (only) for (const l of only) acc.delete(l);
    for (const t of plan.texts) {
      const l = labelAt({ x: t.x, y: t.y });
      if (!l || (only && !only.has(l))) continue;
      if (!acc.has(l)) acc.set(l, { id: l, names: [], others: [], areas: [] });
      const a = acc.get(l)!;
      const area = parseAreaLabel(t.str);
      const tatami = area?.tatami ?? (area?.m2 ? area.m2 / 1.62 : undefined);
      if (tatami) a.areas.push({ tatami, x: t.x, y: t.y });
      // 矢印だけ（↑↓）は階段の印とは限らない: バルコニーの水勾配の矢印で、室名の無いバルコニーが「階段」になっていた（事例04 3 階）。
      // UP・DN の文字だけを区画の名前の根拠にする（本物の階段は、段の線から読んだ範囲で後から「階段」になる）
      const st = /^[↑↓]$/.test(t.str.trim()) ? null : parseStairMark(t.str);
      if (st) a.stair = st;
      if (isShaftName(t.str)) a.shaft = { str: t.str.normalize('NFKC').trim(), size: t.size, x: t.x, y: t.y };
      const nm = cleanRoomName(t.str);
      const type = nm ? classifyRoomName(nm) : null;
      if (type) a.names.push({ str: nm!, type, size: t.size, x: t.x, y: t.y });
      else if (nm && !area && !st && looksLikeRoomName(nm)) a.others.push({ str: nm, size: t.size, x: t.x, y: t.y });
      const low = fallbackName(t.str);
      if (low) a.low = { ...low, size: t.size, x: t.x, y: t.y };
    }
    for (const a of acc.values()) if (a.low && !a.names.length && !a.others.length && !a.stair && !a.areas.length && (sizes[a.id] * res * res) / 1e6 <= a.low.maxM2) a.names.push(a.low);
    // 収納の名前しか無い区画に「キッチンパネル貼り」があれば、収納とつながったキッチン（名前が書いてないだけ）
    for (const a of acc.values()) if (a.low?.type === 'kitchen' && a.names.length && a.names.every((n) => n.type === 'storage' || n.type === 'closet') && (sizes[a.id] * res * res) / 1e6 <= 16) a.names.push(a.low);
    for (const a of acc.values()) if (a.shaft && !a.names.length && !a.others.length && !a.stair && !a.areas.length) a.others.push(a.shaft);
    // 室名は無いが、「※中庭の照明…」のような中庭のことを書いた注記が中にある区画は、中庭（屋根の無い庭が「室」になっていた）。切り替え: globalThis.__NO_COURT_NOTE
    if (!(globalThis as { __NO_COURT_NOTE?: boolean }).__NO_COURT_NOTE)
      for (const t of plan.texts) {
        const n = normalizeText(t.str);
        if (!/^[※＊*].*(中庭|坪庭)/.test(n) || /へ$/.test(n)) continue;
        const l = labelAt({ x: t.x, y: t.y });
        const a = l && (!only || only.has(l)) ? acc.get(l) : undefined;
        if (a && !a.names.length && !a.others.length) a.names.push({ str: '中庭', type: 'balcony', size: t.size, x: t.x, y: t.y });
      }
    // 「約30帖の中庭です」のように、ここが中庭だと言い切る書き込みがあり、ほかの名前が無いか「庇・軒」だけの区画は、中庭。
    // 庇は屋根の部分の名前で、区画の名前ではない（中庭の一角に「庇」と書いた図面で、中庭の全体に屋根が掛かっていた）
    if (readingOn('courtStatement'))
      for (const t of plan.texts) {
        if (!statesCourt(t.str)) continue;
        const l = labelAt({ x: t.x, y: t.y });
        const a = l && (!only || only.has(l)) ? acc.get(l) : undefined;
        if (!a || a.stair || a.others.length || a.names.some((n) => !/^(庇|軒|軒下)$/.test(n.str))) continue;
        a.names = [{ str: '中庭', type: 'balcony', size: t.size, x: t.x, y: t.y }];
      }
    // 帖数は、室名に最も近い表記を採用（1つの領域に複数の部屋が入った場合）
    for (const a of acc.values()) {
      // 部屋の中の物・仕上げの説明でしかない名前を外す（roomNames.ts）
      for (const n of a.names) n.own = hasOwnArea(n, a.areas);
      a.names = dropDescriptors(a.names);
      if (a.names.length > 1 && a.names.some((n) => n.str !== '洗') && !(globalThis as { __NO_PRODUCT_NAME?: boolean }).__NO_PRODUCT_NAME) a.names = a.names.filter((n) => n.str !== '洗');
      if (!a.areas.length || (only && !only.has(a.id))) continue;
      const ref = mainName(a.names) ?? a.others[0];
      const near = ref ? a.areas.slice().sort((p, q) => Math.hypot(p.x - ref.x, p.y - ref.y) - Math.hypot(q.x - ref.x, q.y - ref.y))[0] : a.areas[0];
      a.tatami = near.tatami;
    }
  };
  collectTexts();

  // ---- 部屋ポリゴン ----
  /** 中庭など、壁に囲まれていても屋外の領域（外形・屋根から除く） */
  const courtLabels = new Set<number>();
  const labelOfRoom = new Map<number, number>();
  /** 木の記号から屋外の庭と読んだ区画（rooms の添字） */
  const treeCourtRooms = new Set<number>();
  const thick = walls.map((w) => w.d).sort((a, b) => a - b);
  const medianD = thick.length ? thick[Math.floor(thick.length / 2)] : 120;
  const k = Math.max(1, Math.round(medianD / 2 / res));
  const rooms: Room[] = [];
  /** 室名が無く、仮の名前（収納・室）にした区画 */
  const autoNamed = new Set<number>();
  const minCells = (0.4 * 1e6) / (res * res);
  /**
   * 部屋にしない小さな区画。内法 0.4㎡ 未満は壁のすき間・線の重なりが多いので捨てるが、
   * 収納の名前（物入・収納・CL・SC）の入った区画は内法 0.15㎡ から部屋にする
   * （半間の物入 910×455 は内法 0.26㎡ ほど。捨てると 3D で床に穴があき、戸の向こうが抜ける。事例03 1 階）
   */
  const minStorageCells = (0.15 * 1e6) / (res * res);
  const tooSmall = (l: number): boolean => {
    if (sizes[l] >= minCells) return false;
    const a = acc.get(l);
    if (a?.shaft && a.others[0] === a.shaft && sizes[l] * res * res >= 0.08e6) return false;
    if (sizes[l] < minStorageCells) return true;
    return !a?.names.some((n) => n.type === 'storage' || n.type === 'closet');
  };
  /**
   * 区画（ラベル l）の輪郭: 升を壁の芯まで広げてなぞる。
   * extra = 区画に含める升（階段の中の中壁・手すりの線）、blocked = 広げない升（分けた階段の範囲）
   */
  const traceLabel = (l: number, extra?: Uint8Array | null, blocked?: Uint8Array | null): { poly: Vec2[]; area: number; mask: Uint8Array } | null => {
    const mask = new Uint8Array(grid.w * grid.h);
    for (let i = 0; i < mask.length; i++) if (labels[i] === l || (extra && extra[i])) mask[i] = 1;
    const dil = dilateMask(mask, grid.w, grid.h, k, (i) => grid.data[i] === WALL && !(blocked && blocked[i]));
    const loops = traceMask(dil, grid);
    if (!loops.length) return null;
    return { poly: loops[0], area: Math.abs(polygonArea(loops[0])) / 1e6, mask };
  };
  // 図面の帖数よりずっと広く読んだ区画は、帖数に合う「壁の続きの線」で分ける（袖壁の間が口のパントリー・廊下の突き当たりの FC。tatamiSplit.ts）
  if (!plan.scan && !plan.loose) {
    const ends = wallEndsOf(walls);
    // 戸の無い収納が、隣のホール・LDK とひと続きになっている所を、袖壁の間の口で分ける（storageNooks.ts）
    for (let l = 1, n = 0; l < sizes.length && n < 12; l++) {
      const a = acc.get(l);
      if (!a || courtLabels.has(l)) continue;
      const store = (t: RoomType) => t === 'closet' || t === 'storage';
      const rest = a.names.filter((q) => !store(q.type));
      // 階段室は、あとで階段の範囲を別の区画に分ける
      if (!rest.length || rest.some((q) => q.type === 'stairs')) continue;
      for (const q of a.names.filter((p) => store(p.type))) {
        const nook = storageNook(grid, labels, l, q, [...rest, ...a.areas], ends);
        if (!nook) continue;
        const nl = sizes.length;
        sizes.push(nook.cells.length);
        sizes[l] -= nook.cells.length;
        for (const i of nook.cells) labels[i] = nl;
        collectTexts(new Set([l, nl]));
        (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 戸の無い収納を分けた: ${q.str}（口 ${nook.mouths.join('・')}mm・${((nook.cells.length * res * res) / 1e6).toFixed(1)}㎡）← ${rest.map((p) => p.str).join('・')}`);
        n++;
        l--;
        break;
      }
    }
    const nLabels = sizes.length;
    for (let l = 1; l < nLabels; l++) {
      const a = acc.get(l);
      // 階段の印（UP・DN）のある区画は、あとで階段の範囲を別の区画に分ける（広いのは階段の分。ここでは切らない）
      if (!a?.tatami || a.stair || tooSmall(l) || hallBeyondStep.has(l)) continue;
      const ref = mainName(a.names) ?? a.others[0];
      if (!ref) continue;
      const rtype = 'type' in ref ? (ref as { type: RoomType }).type : null;
      if (rtype && (['stairs', 'void', 'garage', 'entrance'] as RoomType[]).concat(OUTDOOR_TYPES).includes(rtype)) continue;
      const traced = traceLabel(l);
      if (!traced) continue;
      const near = a.areas.slice().sort((p, q) => Math.hypot(p.x - ref.x, p.y - ref.y) - Math.hypot(q.x - ref.x, q.y - ref.y))[0];
      const anchors = [{ x: ref.x, y: ref.y }, { x: near.x, y: near.y }];
      let sp = splitRegionByTatami(grid, labels, l, a.tatami, traced.area, anchors, ends);
      // 合う切り方が無いとき: 隣の名前の無い区画が「細い線 1 本だけの壁」（壁の端から端まで、印の無い弱い開口。棚・造作の枠の線）で
      // 分かれているなら、その区画も同じ部屋とみて、合わせて帖数に合う切り方を探す（パントリーの中の造作の枠が別の区画になっていた）
      let soft: { wl: WWall; op: DetectedOpening; nb: number; area: number } | null = null;
      if (!sp) {
        for (const { w: wl, op } of unmarkedOps) {
          if (!walls.includes(wl) || wl.openings.length !== 1 || wl.t1 - wl.t0 - (op.t1 - op.t0) > 2 * wl.d + 60) continue;
          const off = wl.d / 2 + 2.5 * res;
          const cnt = new Map<number, number>();
          let n = 0;
          for (let t = op.t0 + 50; t <= op.t1 - 50 + 1e-6; t += 100) {
            const p = wallPoint(wl, t);
            const la = labelNear(grid, labels, { x: p.x + wl.n.x * off, y: p.y + wl.n.y * off });
            const lb = labelNear(grid, labels, { x: p.x - wl.n.x * off, y: p.y - wl.n.y * off });
            n++;
            const other = la === l ? lb : lb === l ? la : 0;
            if (other && other !== l) cnt.set(other, (cnt.get(other) ?? 0) + 1);
          }
          const top = [...cnt.entries()].sort((p, q) => q[1] - p[1])[0];
          if (!top || top[1] < n * 0.7) continue;
          const nb = top[0];
          const na = acc.get(nb);
          if (na?.names.length || na?.others.length || na?.areas.length || na?.stair || hallBeyondStep.has(nb) || courtLabels.has(nb)) continue;
          const nt = traceLabel(nb);
          if (!nt || nt.area >= a.tatami * 1.62 * 0.5) continue;
          const sp2 = splitRegionByTatami(grid, labels, l, a.tatami - nt.area / 1.62, traced.area, anchors, ends);
          if (!sp2) continue;
          sp = sp2;
          soft = { wl, op, nb, area: nt.area };
          break;
        }
      }
      if (!sp) continue;
      if (soft) {
        const tmp = new Grid(grid.w, grid.h, grid.res, grid.ox, grid.oy);
        tmp.fillThickSegment(wallPoint(soft.wl, soft.op.t0), wallPoint(soft.wl, soft.op.t1), soft.wl.d, WALL);
        let moved = 0;
        for (let i = 0; i < tmp.data.length; i++) {
          if ((tmp.data[i] === WALL && !labels[i]) || labels[i] === soft.nb) {
            if (!labels[i]) grid.data[i] = FREE;
            labels[i] = l;
            moved++;
          }
        }
        sizes[l] += moved;
        sizes[soft.nb] = 0;
        walls.splice(walls.indexOf(soft.wl), 1);
      }
      const touched = new Set<number>([l]);
      for (const part of sp.parts) {
        const nl = sizes.length;
        sizes.push(part.length);
        sizes[l] -= part.length;
        for (const i of part) labels[i] = nl;
        touched.add(nl);
      }
      collectTexts(touched);
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 帖数で分けた: ${ref.str}（図面 ${a.tatami} 帖・読み取り ${(traced.area / 1.62).toFixed(1)} 帖）を、壁の続きの線 ${Math.round(sp.cutLen)}mm で ${(sp.keptM2 / 1.62).toFixed(1)} 帖＋残り ${sp.parts.length} 区画に${soft ? `（細い線 1 本だけの壁の向こうの名前の無い区画 ${(soft.area / 1.62).toFixed(1)} 帖は同じ部屋に）` : ''}`);
    }
    // まだつながっている部屋: 描かれた線か壁の続きのうち、書かれた広さに合う線で分ける（areaSplit.ts）
    const cut0 = segsU.filter((sg) => sg.source === 'stroke');
    let flights: ReturnType<typeof detectStairs> | null = null;
    for (let l = 1, n = 0; l < sizes.length && n < 12; l++) {
      const a = acc.get(l);
      if (!a?.areas.length || tooSmall(l) || hallBeyondStep.has(l)) continue;
      const named = [...a.names, ...a.others];
      const anchors: AreaAnchor[] = [];
      for (const ar of a.areas) {
        const near = named.map((q) => ({ q, d: Math.hypot(q.x - ar.x, q.y - ar.y) })).sort((p, q) => p.d - q.d)[0];
        if (!near || near.d > 1500 || ar.tatami < 1 || anchors.some((q) => q.name === near.q.str)) continue;
        const ty = 'type' in near.q ? (near.q as { type: RoomType }).type : null;
        if (ty && (['stairs', 'void', 'garage', 'entrance'] as RoomType[]).concat(OUTDOOR_TYPES).includes(ty)) continue;
        const ldk = ty && (['ldk', 'living', 'dining', 'kitchen'] as RoomType[]).includes(ty);
        const own = (nm: string) => { const t = classifyRoomName(nm); return t === 'stairs' || (!!ldk && !!t && (['ldk', 'living', 'dining', 'kitchen'] as RoomType[]).includes(t)); };
        anchors.push({ name: near.q.str, own, pts: [{ x: near.q.x, y: near.q.y }, { x: ar.x, y: ar.y }], m2: ar.tatami * 1.62, alt: plan.texts.filter((t) => t.x === ar.x && t.y === ar.y).map((t) => /帖|畳/.test(t.str) ? Number(/([\d.]+)\s*(?:㎡|m2|m²)/i.exec(t.str)?.[1]) : NaN).find((v) => v > 0) });
      }
      if (!anchors.length) continue;
      const traced = traceLabel(l);
      if (!traced) continue;
      // 階段の印（UP・DN・階段）のそばの段だけを階段とみる
      flights ??= detectStairs(plan.segs.filter((sg) => labelAt({ x: (sg.a.x + sg.b.x) / 2, y: (sg.a.y + sg.b.y) / 2 }) > 0), plan.bbox, !!plan.traced).filter((f) => plan.texts.some((t) => (parseStairMark(t.str) || /階段/.test(t.str)) && t.x > f.minX - 500 && t.x < f.maxX + 500 && t.y > f.minY - 500 && t.y < f.maxY + 500));
      const stairMark = plan.texts.some((t) => /階段/.test(t.str) && labelNear(grid, labels, t) === l);
      const sp = splitRegionByAreas(grid, labels, l, traced.area, anchors, a.names.map((q) => ({ name: q.str, p: { x: q.x, y: q.y } })), ends, cut0, flights, stairMark);
      if (!sp) continue;
      const touched = new Set<number>([l]);
      for (const part of sp.parts) {
        const nl = sizes.length;
        sizes.push(part.length);
        sizes[l] -= part.length;
        for (const i of part) labels[i] = nl;
        touched.add(nl);
      }
      collectTexts(touched);
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 広さの線で分けた: ${sp.anchor.name}（図面 ${(sp.anchor.m2 / 1.62).toFixed(1)} 帖・区画 ${(traced.area / 1.62).toFixed(1)} 帖）→ ${(sp.keptM2 / 1.62).toFixed(1)} 帖: ${sp.why}`);
      // 残りの区画も、同じ見方でもう一度
      l--;
      n++;
    }
  }
  for (let l = 1; l < sizes.length; l++) {
    if (tooSmall(l)) continue;
    const traced = traceLabel(l);
    if (!traced) continue;
    const { poly, area, mask } = traced;
    const a = acc.get(l);
    let name = '';
    let type: RoomType = 'other';
    let labelPos: Vec2 | null = null;
    // 室名の無い区画が屋外の庭か: 木の記号だけがあり、戸が面していない（outdoorZones.ts）。上の階では、下の階の庭の上（hints.openAbove）も
    const unnamed = !a?.names.length && !a?.others.length && !a?.stair && !hallBeyondStep.has(l);
    const treeCourt =
      unnamed &&
      !plan.scan &&
      !plan.loose &&
      !(globalThis as { __NO_TREE_COURT?: boolean }).__NO_TREE_COURT &&
      (looksLikeTreeCourt(poly, area, symbols, walls) || (level >= 2 && !!hints?.openAbove?.some((pt) => pointInPolygon(pt, poly))));
    if (treeCourt && level >= 2) {
      // 庭の上は床が無い: 部屋にせず、外形からも外す（面した窓は外壁の窓になる）
      courtLabels.add(l);
      (globalThis as { __zoneTrace?: string[] }).__zoneTrace?.push(`L${level} 庭の上（床なし） ${area.toFixed(2)}㎡`);
      continue;
    }
    if (!a?.names.length && a?.others.length) {
      // 辞書に無い室名（店舗区画など）はそのまま名前にする
      const main = a.others.slice().sort((p, q) => q.size - p.size)[0];
      name = [...new Set(a.others.map((n) => n.str))].slice(0, 2).join('・');
      type = 'other';
      labelPos = { x: main.x, y: main.y };
    } else if (a?.names.length) {
      // 複数の室名が1つの領域に入った場合（LDK＋パントリーなど）は主な部屋を代表にする
      let main = mainName(a.names, area)!;
      // 吹抜の区画に居室・ホールの名前は入らない。吹抜と居室の名前が一緒に入ったのは内壁が読めずにまとまった区画なので、
      // 吹抜にしない（事例11の 2 階: 内壁が読めず 2 階全体が「吹抜・子供室①・ホール②・トイレ②・子供室②」になり、3D で 2 階の床が抜けていた）
      if (main.type === 'void') {
        const rooms2 = a.names.filter((n) => !['void', 'stairs', 'balcony', 'porch'].includes(n.type));
        if (rooms2.length) main = mainName(rooms2)!;
      }
      // 「外部物置」と「庇」が同じ区画に入った軒下のテラス: 物置が 15㎡ を超えることは無いので屋外（庇・ポーチ）を代表にする
      if ((main.type === 'storage' || main.type === 'closet') && area > 15) {
        const outdoor = a.names.find((n) => n.type === 'porch' || n.type === 'balcony');
        if (outdoor) main = outdoor;
      }
      const uniq = namesInRegion(main, a.names, area, a.tatami);
      name = uniq.join('・');
      type = main.type;
      labelPos = { x: main.x, y: main.y };
      if (type === 'balcony' && /庭|COURT/i.test(main.str)) courtLabels.add(l);
      // 2 階以上のデッキ・テラスはバルコニー
      if (level >= 2 && (type === 'deck' || type === 'terrace' || type === 'carport' || type === 'parking')) type = 'balcony';
      // 1 階の外構（カーポート・駐車場・デッキ・テラス・外部物置）は家の外形に入れない
      if (level <= 1 && isExteriorWorks(type)) courtLabels.add(l);
    } else if (hallBeyondStep.has(l)) {
      // 玄関の区画から分けた、上がり框の先の床（室名なし。階段の前の「UP」の文字が入っていても階段ではない）
      name = 'ホール';
      type = 'hall';
    } else if (a?.stair) {
      name = '階段';
      type = 'stairs';
    } else if (treeCourt) {
      name = '中庭';
      type = 'balcony';
      courtLabels.add(l);
      treeCourtRooms.add(rooms.length);
      warnings.push(`${level}階: 木の記号がある室名の無い区画（${area.toFixed(1)}㎡）を、屋外の庭（坪庭・中庭）として読みました。室内のときは、方眼で部屋の用途を直してください`);
      (globalThis as { __zoneTrace?: string[] }).__zoneTrace?.push(`L${level} 木のある庭 ${area.toFixed(2)}㎡`);
    } else if (area < 2.0) {
      name = '収納';
      type = 'storage';
      autoNamed.add(rooms.length);
    } else {
      name = '室';
      type = 'other';
      autoNamed.add(rooms.length);
    }
    if (!labelPos) {
      // 領域の中心付近のセル
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let i = 0; i < mask.length; i++)
        if (mask[i]) {
          sx += i % grid.w;
          sy += (i / grid.w) | 0;
          n++;
        }
      labelPos = grid.centerOf(sx / n, sy / n);
      // コの字・L 字の区画の重心は、囲んでいる相手の区画（吹抜など）の中に落ちる: 区画の中のいちばん近い升へ（部屋と区画の対応がずれる）
      if (n && !(globalThis as { __NO_LABEL_INSIDE?: boolean }).__NO_LABEL_INSIDE) {
        const [gx, gy] = grid.cellOf(labelPos);
        if (labels[gy * grid.w + gx] && labels[gy * grid.w + gx] !== l) {
          let best = -1;
          let bd = Infinity;
          for (let i = 0; i < labels.length; i++) {
            if (labels[i] !== l) continue;
            const d = ((i % grid.w) - gx) ** 2 + (((i / grid.w) | 0) - gy) ** 2;
            if (d < bd) [best, bd] = [i, d];
          }
          if (best >= 0) labelPos = grid.centerOf(best % grid.w, (best / grid.w) | 0);
        }
      }
    }
    labelOfRoom.set(rooms.length, l);
    rooms.push({
      id: `F${level}-R${rooms.length + 1}`,
      name,
      type,
      polygon: poly,
      area,
      labelPos,
      labeledTatami: a?.tatami,
      stairDir: hallBeyondStep.has(l) ? undefined : a?.stair,
      ...((hallBeyondStep.has(l) && !a?.names.length && !a?.others.length) || treeCourtRooms.has(rooms.length) ? { inferred: true } : {}),
    });
  }

  // 中庭に（ガラス戸などを挟んで）接する、文字の無い小さな区画は中庭の一部
  if (courtLabels.size) {
    rooms.forEach((rm, idx) => {
      if (rm.name !== '室' || rm.area > 20) return;
      const l = labelOfRoom.get(idx);
      if (l == null) return;
      const R = 10;
      let touches = false;
      for (let i = 0; i < labels.length && !touches; i++) {
        if (labels[i] !== l) continue;
        const x = i % grid.w;
        const y = (i / grid.w) | 0;
        for (const [dx, dy] of [[R, 0], [-R, 0], [0, R], [0, -R]]) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= grid.w || yy >= grid.h) continue;
          if (courtLabels.has(labels[yy * grid.w + xx])) {
            touches = true;
            break;
          }
        }
      }
      const tatamiOf = (i: number) => { const lb = labelOfRoom.get(i); return lb == null ? undefined : acc.get(lb)?.tatami; };
      if (touches && !courtIsIndoor(rooms, rm, expectedArea, tatamiOf)) {
        rm.name = '中庭';
        rm.type = 'balcony';
        courtLabels.add(l);
      }
    });
  }

  // ×印の吹抜とほぼ同じ範囲の区画は吹抜（「吹抜」の文字が隣の区画に入っていても）
  {
    // ×印に当たる区画を先に全部決める（2 つ目の×印が、1 つ目の吹抜を「文字だけが入った隣の区画」として外していた）
    const marked = new Map<Room, { vr: BBox; own: boolean }>();
    for (const vr of voidRects) {
      const ra = ((vr.maxX - vr.minX) * (vr.maxY - vr.minY)) / 1e6;
      const fits = (rm: Room) => {
        if (marked.has(rm)) return false;
        const c = rm.polygon.reduce((a0, q) => ({ x: a0.x + q.x / rm.polygon.length, y: a0.y + q.y / rm.polygon.length }), { x: 0, y: 0 });
        return c.x > vr.minX && c.x < vr.maxX && c.y > vr.minY && c.y < vr.maxY && rm.area > ra * 0.6 && rm.area < ra * 1.4 && coversRect(rm.polygon, vr);
      };
      // 吹抜を囲むホールの頂点の平均も範囲に入ることがある: 升の重なりで選ぶ（voidRoom.ts）
      const cands = rooms.flatMap((rm, index) => (fits(rm) ? [{ index, label: labelOfRoom.get(index) ?? -1 }] : []));
      const r = cands.length ? rooms[voidRoomIndex(cands, shareInside(grid, labels, vr))] : undefined;
      // own = 「吹抜」の文字がこの区画の中にある（文字が隣へはみ出していない）
      if (r) marked.set(r, { vr, own: /吹抜|吹き抜け/.test(r.name) });
    }
    for (const [r, { vr, own }] of marked) {
      // 図面に書いてあるとおりの名前（「吹抜け」「吹き抜け」）を残す
      r.name = (own && r.name.split('・').find((n) => /^(吹抜け?|吹き抜け)$/.test(n))) || '吹抜';
      r.type = 'void';
      // 文字が自分の中にあるなら、ほかの「吹抜」は別の吹抜（階段の上の小さな吹抜など。事例02 2 階: 床面積に数えていた）。
      // 文字が無いときだけ、×印に接する隣の区画に入った「吹抜」の文字を外す
      if (own) continue;
      for (const o of rooms) {
        if (o === r || marked.has(o) || !/吹抜|吹き抜け/.test(o.name)) continue;
        const ob = bboxOf(o.polygon);
        if (ob.minX > vr.maxX + 400 || ob.maxX < vr.minX - 400 || ob.minY > vr.maxY + 400 || ob.maxY < vr.minY - 400) continue;
        const rest = o.name.split('・').filter((n) => !/吹抜|吹き抜け/.test(n));
        if (rest.length) o.name = rest.join('・');
        if (o.type === 'void') o.type = rest.length ? classifyRoomName(rest[0]) ?? 'other' : 'other';
      }
    }
  }

  /** 区画 l の辺のうち、内外の判定のために塞いだ線（壁の描かれていない所）で閉じている辺の割合（いちばん大きい辺） */
  const openSideFrac = (l: number): number => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] !== l) continue;
      const x = i % grid.w;
      const y = (i / grid.w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x1 < x0) return 0;
    const near = (x: number, y: number, dx: number, dy: number): boolean => {
      for (let k = -6; k <= 6; k++) {
        const xx = x + dx * k;
        const yy = y + dy * k;
        if (xx >= 0 && yy >= 0 && xx < grid.w && yy < grid.h && gapMask[yy * grid.w + xx]) return true;
      }
      return false;
    };
    let best = 0;
    for (const x of [x0, x1]) {
      let n = 0;
      for (let y = y0; y <= y1; y++) if (near(x, y, 1, 0)) n++;
      best = Math.max(best, n / (y1 - y0 + 1));
    }
    for (const y of [y0, y1]) {
      let n = 0;
      for (let x = x0; x <= x1; x++) if (near(x, y, 0, 1)) n++;
      best = Math.max(best, n / (x1 - x0 + 1));
    }
    return best;
  };
  /** 区画 l に向いた開口が、窓だけか（1 つ以上あり、開き戸・通り抜けが無い） */
  const onlyWindows = (l: number): boolean => {
    let n = 0;
    for (const w of walls)
      for (const op of w.openings) {
        const m = wallPoint(w, (op.t0 + op.t1) / 2);
        const off = w.d / 2 + 60;
        const faces = [1, -1].some((sd) => {
          const [cx, cy] = grid.cellOf({ x: m.x + w.n.x * off * sd, y: m.y + w.n.y * off * sd });
          return labels[cy * grid.w + cx] === l;
        });
        if (!faces) continue;
        if (op.kind !== 'window') return false;
        n++;
      }
    return n > 0;
  };
  /** 図面の線で囲まれていても、この階の部屋ではない区画（部屋の一覧と外形から外す） */
  const notFloorRooms = new Set<Room>();
  // 面積表との照合: 図面の面積表（「1階 100.20」）より明らかに大きい場合は、室名の無い区画のうち
  // 外すと面積表に合うもの（ガラス戸に囲まれた中庭、壁に囲まれたポーチ）を屋外とする
  if (expectedArea && expectedArea > 5) {
    const extD0 = walls.length ? Math.max(...walls.map((w) => w.d)) : 150;
    const bm = new Uint8Array(grid.w * grid.h);
    for (let i = 0; i < bm.length; i++) bm[i] = grid.data[i] !== OUTSIDE && !courtLabels.has(labels[i]) ? 1 : 0;
    const er = erodeMask(bm, grid.w, grid.h, Math.max(1, Math.round(extD0 / 2 / res)));
    let cells = 0;
    for (let i = 0; i < er.length; i++) cells += er[i];
    const excluded = rooms.filter((r) => (excludedFromFloorArea(r.type) && r.type !== 'balcony' && r.type !== 'porch') || (r.type === 'balcony' && !/庭/.test(r.name))).reduce((s0, r) => s0 + r.area, 0);
    const A = (cells * res * res) / 1e6 - excluded;
    const err0 = (A - expectedArea) / expectedArea;
    if ((globalThis as { __alignDebug?: boolean }).__alignDebug) console.log(`[area] level ${level} A=${A.toFixed(2)} expected=${expectedArea} err0=${(err0 * 100).toFixed(1)}% unnamed=${JSON.stringify(rooms.filter((r) => r.name === '室').map((r) => +r.area.toFixed(2)))}`);
    // 外壁の凹み（植栽・設備の置き場）: 外側の辺に壁が描かれていない室名の無い小さな区画で、外すと面積表に近づき（±1% 以内）、
    // 戸が 1 つも無くて窓だけが向いているものは家の外。
    // 開いた辺に外壁を足して「階段下収納 1.2㎡」にし、そこに面した外の窓を室内の引戸と読んでいた。
    // 0.8% 以上多く、外すと差が 6 割以下になるときだけ（どちらとも取れるときは今までどおり）。切り替え: globalThis.__NO_RECESS
    if (err0 > 0.008 && level >= 1 && !plan.scan && !plan.loose && !(globalThis as { __NO_RECESS?: boolean }).__NO_RECESS) {
      const cand = [...autoNamed]
        .map((idx) => ({ idx, r: rooms[idx], l: labelOfRoom.get(idx) }))
        .filter(({ r, l }) => l != null && (r.name === '室' || r.name === '収納') && r.area >= 0.5 && r.area <= 8)
        .map((c) => ({ ...c, err: Math.abs(A - c.r.area - expectedArea) / expectedArea }))
        .filter((c) => c.err <= 0.01 && c.err < err0 * 0.6 && openSideFrac(c.l!) >= 0.8 && onlyWindows(c.l!));
      if (cand.length === 1) {
        const c = cand[0];
        courtLabels.add(c.l!);
        autoNamed.delete(c.idx);
        notFloorRooms.add(c.r);
        warnings.push(`${level}階: 外側に壁の描かれていない区画（${c.r.area.toFixed(1)}㎡）を、外壁の凹み（家の外）として読みました。外すと面積表の ${expectedArea}㎡ に合います`);
      }
    }
    // 2.5% 以上多ければ探す（事例01: 斜めの外壁の外側の庭の隅 3.4 ㎡ を室内と読んで 1 階が 3.8% 多かった）
    if (err0 > 0.025) {
      const cand = rooms.map((r, idx) => ({ r, idx })).filter(({ r }) => r.name === '室' && r.area >= 1.5).slice(0, 12);
      let best: { set: number[]; err: number } | null = null;
      const n = cand.length;
      for (let mask = 1; mask < 1 << n; mask++) {
        const set: number[] = [];
        for (let b = 0; b < n; b++) if (mask & (1 << b)) set.push(b);
        if (set.length > 3) continue;
        const sub = set.reduce((s0, b) => s0 + cand[b].r.area, 0);
        const err = Math.abs(A - sub - expectedArea) / expectedArea;
        if (!best || err < best.err) best = { set, err };
      }
      if (best && best.err < 0.025 && best.err < err0 * 0.75) {
        for (const b of best.set) {
          const { r, idx } = cand[b];
          const l = labelOfRoom.get(idx);
          if (l == null) continue;
          // 車庫に接する大きな区画は、床面積に入らない玄関前のアプローチ（下の名前付けと同じ見方）。上には屋根がある。中庭にして屋根を外さない
          if (level <= 1 && r.area >= 10 && readingOn('courtStatement') && rooms.some((o) => o.type === 'garage' && polysAdjacent(r.polygon, o.polygon))) continue;
          // 内外判定で塞いだ切れ目に接する → 屋外に開いたポーチ、接しない → 中庭
          let open = false;
          for (let i = 0; i < labels.length && !open; i++) {
            if (labels[i] !== l) continue;
            const x = i % grid.w;
            for (let d = 1; d <= 4 && !open; d++)
              for (const j of [x >= d ? i - d : -1, x + d < grid.w ? i + d : -1, i - d * grid.w, i + d * grid.w])
                if (j >= 0 && j < gapMask.length && gapMask[j]) {
                  open = true;
                  break;
                }
          }
          if (level <= 1) {
            r.name = open ? 'ポーチ' : '中庭';
            r.type = open ? 'porch' : 'balcony';
            // 面積表から外した区画の推定名（車が置いてあれば後でガレージに直す）
            r.inferred = true;
            courtLabels.add(l);
          } else if (open) {
            // 2階以上: 屋外に開いた区画はバルコニー・屋根
            r.name = 'バルコニー';
            r.type = 'balcony';
            courtLabels.add(l);
          } else {
            // 2階以上: 壁に囲まれた区画は吹抜
            r.name = '吹抜';
            r.type = 'void';
          }
        }
      }
    }
  }

  // 上下階の比較で分かった中庭（室名が無く、上階に床が無く、ガラス戸に囲まれた区画）
  for (const pt of hints?.courtyards ?? []) {
    const idx = rooms.findIndex((r) => r.name === '室' && pointInPolygon(pt, r.polygon));
    if (idx < 0) continue;
    const l = labelOfRoom.get(idx);
    if (l == null) continue;
    rooms[idx].name = '中庭';
    rooms[idx].type = 'balcony';
    courtLabels.add(l);
  }

  for (const pt of hints?.outdoorAt ?? []) {
    const idx = rooms.findIndex((r) => pointInPolygon(pt, r.polygon));
    const l = idx >= 0 ? labelOfRoom.get(idx) : undefined;
    if (l != null) courtLabels.add(l);
  }

  // 地下の図に重ねて描かれた上の階の外形: 室名も文字も無く、戸・窓が 1 つも無い広い区画は、地下の部屋ではない
  // （地下の図に 1 階の外形の枠を重ねて描く図面がある。地下は車庫と階段だけなのに、枠の中が「室」になり、地下が 1 階の大きさまで広がっていた）。
  // 屋外と同じに扱って外形から外し、部屋の一覧からも外す（下の notFloorRooms）。囲んでいた壁は、地下の部屋に接していなければ外す
  if (level < 1 && !(globalThis as { __NO_BASEMENT_OVERLAY?: boolean }).__NO_BASEMENT_OVERLAY && rooms.some((_, j) => !autoNamed.has(j))) {
    for (const idx of [...autoNamed]) {
      const rm = rooms[idx];
      const l = labelOfRoom.get(idx);
      if (rm.name !== '室' || rm.area < 10 || l == null || courtLabels.has(l)) continue;
      const touches = walls.some((w) =>
        w.openings.some((op) => {
          const c = wallPoint(w, (op.t0 + op.t1) / 2);
          const off = w.d / 2 + res * 3;
          return [1, -1].some((sg) => {
            const [x, y] = grid.cellOf({ x: c.x + w.n.x * off * sg, y: c.y + w.n.y * off * sg });
            return x >= 0 && y >= 0 && x < grid.w && y < grid.h && labels[y * grid.w + x] === l;
          });
        }),
      );
      if (touches) continue;
      courtLabels.add(l);
      autoNamed.delete(idx);
      notFloorRooms.add(rm);
    }
  }

  // 「玄関ホール」は床のある通路（hall）として読むが、玄関（土間）の室名が無い図面ではそれを玄関にする
  if (level === 1 && !rooms.some((r) => r.type === 'entrance')) {
    const gh = rooms.find((r) => r.type === 'hall' && /玄関/.test(r.name));
    if (gh) gh.type = 'entrance';
  }

  // トイレ・浴室としてあり得ない広さ（7㎡を超えるトイレなど）の区画は、壁の読めなかった小部屋の名前が廊下に入ったもの → ホール
  for (const rm of rooms) {
    if ((rm.type === 'toilet' || rm.type === 'bath') && rm.area > ROOM_KNOWLEDGE[rm.type].tatami[1] * 1.62 * 3) {
      rm.name = 'ホール';
      rm.type = 'hall';
      rm.inferred = true;
    }
  }

  // 2 階以上で、室名が無く、一辺がまるごと屋外に開いている区画はバルコニー。
  // 手すりが細い線だけで描かれたバルコニーは壁で囲まれず、内外の判定用に塞いだ線（袖壁の端どうしを結ぶ線）で区切られる。
  // 部屋の外壁の読み落とし（窓 1 つ分の切れ目）と区別するため、開いた線が 1.5m 以上で、その辺の 6 割以上を占めるものだけ
  // （事例04 3 階: 室名が区画の外に書かれたバルコニーが、隣の洋室から推定して「WIC」になっていた）
  // 1 階は、玄関まわりの読み落としと紛れるので、もう 1 つ条件を付ける: 幅 1.2m 以上のガラス戸・窓が、別々の 2 枚以上の壁からこの区画に向いている
  // （コの字の家の庭。面積表も上の階も無い図面では、開いた辺に外壁を足して「ホール 14.9㎡」にしていた）。切り替え: globalThis.__NO_OPEN_COURT
  const glassWalls = (l: number): number =>
    walls.filter((w) =>
      w.openings.some((op) => {
        if (op.kind !== 'window' || op.t1 - op.t0 < 1200) return false;
        const m = wallPoint(w, (op.t0 + op.t1) / 2);
        const off = w.d / 2 + 60;
        return [1, -1].some((sd) => {
          const [cx, cy] = grid.cellOf({ x: m.x + w.n.x * off * sd, y: m.y + w.n.y * off * sd });
          return labels[cy * grid.w + cx] === l;
        });
      }),
    ).length;
  /** 区画 l から、戸（開き戸・引戸）を通って直に行ける部屋の種類 */
  const doorsFrom = (l: number): RoomType[] => {
    const typeAt = new Map<number, RoomType>();
    for (const [i, lab] of labelOfRoom) typeAt.set(lab, rooms[i].type);
    const out: RoomType[] = [];
    for (const w of walls)
      for (const op of w.openings) {
        if (op.kind === 'open' || op.confidence < 0.6 || op.t1 - op.t0 < 500) continue;
        const m = wallPoint(w, (op.t0 + op.t1) / 2);
        const off = w.d / 2 + 60;
        const [a, b] = [1, -1].map((sd) => {
          const [cx, cy] = grid.cellOf({ x: m.x + w.n.x * off * sd, y: m.y + w.n.y * off * sd });
          return labels[cy * grid.w + cx];
        });
        const other = a === l ? b : b === l ? a : 0;
        const ty = other ? typeAt.get(other) : undefined;
        if (ty) out.push(ty);
      }
    return out;
  };
  const openCourt = level === 1 && !plan.scan && !plan.loose && !(globalThis as { __NO_OPEN_COURT?: boolean }).__NO_OPEN_COURT;
  if (level >= 2 || openCourt) {
    for (const idx of autoNamed) {
      const rm = rooms[idx];
      if (level === 1 && (rm.area < 4 || rm.name !== '室')) continue;
      if (rm.name !== '室' && rm.name !== '収納') continue;
      const l = labelOfRoom.get(idx);
      if (l == null || courtLabels.has(l)) continue;
      let gx0 = Infinity;
      let gy0 = Infinity;
      let gx1 = -Infinity;
      let gy1 = -Infinity;
      let rx0 = Infinity;
      let ry0 = Infinity;
      let rx1 = -Infinity;
      let ry1 = -Infinity;
      let gapCells = 0;
      for (let i = 0; i < labels.length; i++) {
        if (labels[i] !== l) continue;
        const x = i % grid.w;
        const y = (i / grid.w) | 0;
        if (x < rx0) rx0 = x;
        if (x > rx1) rx1 = x;
        if (y < ry0) ry0 = y;
        if (y > ry1) ry1 = y;
        if (!gapMask[i]) continue;
        gapCells++;
        if (x < gx0) gx0 = x;
        if (x > gx1) gx1 = x;
        if (y < gy0) gy0 = y;
        if (y > gy1) gy1 = y;
      }
      if (!gapCells) continue;
      const gw = (gx1 - gx0 + 1) * res;
      const gh = (gy1 - gy0 + 1) * res;
      const horiz = gw >= gh;
      const gapLen = horiz ? gw : gh;
      const sideLen = (horiz ? rx1 - rx0 + 1 : ry1 - ry0 + 1) * res;
      // 開いた線は区画の端（辺）にあること
      const atEdge = horiz ? gy0 - ry0 <= 6 || ry1 - gy1 <= 6 : gx0 - rx0 <= 6 || rx1 - gx1 <= 6;
      if (gapLen < 1500 || gapLen < sideLen * 0.6 || !atEdge) continue;
      if (level === 1 && glassWalls(l) < 2) continue;
      // 部屋の戸が 3 枚以上開く所は、廊下・ホール（窓の読めない外壁が開いて見えている）。切り替え: globalThis.__NO_HALL_DOORS
      if (level >= 2 && doorsFrom(l).length >= 3 && !(globalThis as { __NO_HALL_DOORS?: boolean }).__NO_HALL_DOORS) continue;
      rm.name = level === 1 ? '中庭' : 'バルコニー';
      rm.type = 'balcony';
      rm.inferred = true;
      courtLabels.add(l);
    }
  }

  // 室名の読めないスキャン図面: 部屋の塗りの色（木の色 = フローリング・緑 = 畳・灰 = 土間）と広さから、仮の用途を置く。
  // 名前が 1 つも無いままだと、LDK の庭側の窓が腰窓になり、家具も置かれず、外観も内観も家に見えない（事例10）
  if (plan.scan && rooms.length && rooms.every((rm, i) => autoNamed.has(i) || rm.inferred || rm.type === 'hall') && !(globalThis as { __NO_SCAN_GUESS?: boolean }).__NO_SCAN_GUESS) {
    const cand = [...autoNamed].filter((i) => rooms[i].name === '室');
    const guess = guessScanRooms(cand.map((i) => ({ area: rooms[i].area, polygon: rooms[i].polygon, ...(plan.scanColor ? { paint: roomPaint(plan.scanColor, rooms[i].polygon) } : {}) })));
    const made: string[] = [];
    cand.forEach((i, k) => {
      const gq = guess[k];
      if (plan.scanColor) {
        const pt = roomPaint(plan.scanColor, rooms[i].polygon);
        (globalThis as { __scanPaintTrace?: string[] }).__scanPaintTrace?.push(`${rooms[i].id} ${(rooms[i].area / 1.62).toFixed(1)}帖 n=${pt.n} 木${pt.wood.toFixed(2)} 緑${pt.green.toFixed(2)} 灰${pt.gray.toFixed(2)} 白${pt.white.toFixed(2)} 青${pt.blue.toFixed(2)} → ${gq ? gq.name : '-'}`);
      }
      if (!gq) return;
      rooms[i].name = gq.name;
      rooms[i].type = gq.type;
      rooms[i].inferred = true;
      autoNamed.delete(i);
      made.push(gq.name);
    });
    if (made.length) {
      const count = new Map<string, number>();
      const order = ['LDK', '洋室', '和室', '玄関', '土間'];
      for (const nm of made.sort((p, q) => order.indexOf(p) - order.indexOf(q))) count.set(nm, (count.get(nm) ?? 0) + 1);
      warnings.push(`${level}階: 室名が読めないので、${plan.scanColor ? '部屋の塗りの色と広さ' : '広さ'}から用途を仮に置きました（${[...count.entries()].map(([nm, c]) => (c > 1 ? `${nm} ${c}` : nm)).join('・')}）。違う部屋は下の一覧で直してください`);
    }
  }

  // 画像の図面で文字の読めなかった小部屋は、先に中の設備の形で決める（便器・浴槽の線に名前が重なっていると読めない）
  if (plan.traced && !(globalThis as { __NO_SCAN_WET_GUESS?: boolean }).__NO_SCAN_WET_GUESS)
    for (const idx of [...autoNamed]) {
      const rm = rooms[idx];
      const wet = rm.name === '室' || rm.name === '収納' ? guessWetRoom(rm, plan.segs, plan.arcs) : null;
      if (!wet) continue;
      [rm.name, rm.type, rm.inferred] = [wet === 'bath' ? '浴室' : 'トイレ', wet, true];
      autoNamed.delete(idx);
    }
  // 同じく、その階に LDK・居間・台所の名前が 1 つも無ければ、名前の無いいちばん広い区画（16㎡ 以上）を LDK とする
  if (plan.traced && !(globalThis as { __NO_SCAN_WET_GUESS?: boolean }).__NO_SCAN_WET_GUESS && !rooms.some((r) => ['ldk', 'living', 'dining', 'kitchen'].includes(r.type))) {
    const big = [...autoNamed].filter((i) => rooms[i].name === '室' && rooms[i].area >= 16).sort((a, b) => rooms[b].area - rooms[a].area)[0];
    if (big != null) {
      [rooms[big].name, rooms[big].type, rooms[big].inferred] = ['LDK', 'ldk', true];
      autoNamed.delete(big);
    }
  }
  // 玄関まわりの名前の無い区画（玄関の土間・ポーチ）を、戸のつながりで決める（namelessEntry.ts）
  if (level === 1 && !plan.scan && !plan.loose) {
    const at = (p: Vec2) => {
      const [x, y] = grid.cellOf(p);
      const lab = x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
      return lab && !courtLabels.has(lab) ? lab : 0;
    };
    const doors = walls.flatMap((w) =>
      w.openings.map((op) => {
        const m = wallPoint(w, (op.t0 + op.t1) / 2);
        const off = w.d / 2 + 100;
        return { kind: op.kind as string, width: op.t1 - op.t0, sides: [1, -1].map((sd) => at({ x: m.x + w.n.x * off * sd, y: m.y + w.n.y * off * sd })) as [number, number] };
      }),
    );
    const list = rooms.map((r, i) => ({ r, i, label: labelOfRoom.get(i) ?? -1 }));
    const guesses = guessNamelessEntry(
      list.map(({ r, i, label }) => ({ label, name: r.name, type: r.type, area: r.area, nameless: autoNamed.has(i) && (r.name === '室' || r.name === '収納'), neighbors: list.filter((o) => o.i !== i && polysAdjacent(r.polygon, o.r.polygon)).map((o) => o.label) })),
      doors,
    );
    for (const g of guesses) {
      const { r, i } = list.find((o) => o.label === g.label)!;
      if (g.as === 'porch') {
        // 面積表があって、外すと面積が合わなくなるなら部屋のまま
        const total = rooms.reduce((s, o, j) => s + (courtLabels.has(labelOfRoom.get(j) ?? -1) ? 0 : o.area), 0);
        if (expectedArea && Math.abs(total - r.area - expectedArea) > Math.abs(total - expectedArea) + expectedArea * 0.01) continue;
        courtLabels.add(g.label);
      }
      r.name = g.as === 'porch' ? 'ポーチ' : '玄関';
      r.type = g.as;
      r.inferred = true;
      autoNamed.delete(i);
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 玄関まわりの名前の無い区画（${r.area.toFixed(1)}㎡）→ ${r.name}`);
    }
  }
  // 室名の無い区画の名前を、隣の部屋から推定する（玄関の隣 → シューズクローク、キッチンの隣 → パントリー、寝室の隣 → WIC …）
  for (const idx of autoNamed) {
    const rm = rooms[idx];
    // 内外の判定でバルコニー・中庭・ポーチになった区画はそのまま
    if (rm.name !== '室' && rm.name !== '収納') continue;
    const neighbors = rooms.filter((o, j) => j !== idx && !autoNamed.has(j) && polysAdjacent(rm.polygon, o.polygon)).map((o) => o.type);
    const bb = bboxOf(rm.polygon);
    const bw = bb.maxX - bb.minX;
    const bh = bb.maxY - bb.minY;
    // 車庫に接する大きな区画（室名が無い）は駐車場からのアプローチ・自転車置き場
    if (rm.name === '室' && rm.area >= 10 && neighbors.includes('garage')) {
      rm.name = 'アプローチ';
      rm.type = 'porch';
      rm.inferred = true;
      continue;
    }
    // 玄関に接し、トイレと、居室・台所・洗面のどれかへ戸で直に行ける区画は、収納ではなく玄関ホール
    // （玄関の隣というだけで「シューズクローク」になり、そこを通ってトイレや LDK へ行く家になっていた）。切り替え: globalThis.__NO_HALL_BY_DOORS
    const ownLabel = labelOfRoom.get(idx);
    if (neighbors.includes('entrance') && ownLabel != null && !plan.scan && !plan.loose && !(globalThis as { __NO_HALL_BY_DOORS?: boolean }).__NO_HALL_BY_DOORS) {
      const to = doorsFrom(ownLabel);
      if (to.includes('toilet') && to.some((t) => ['ldk', 'living', 'dining', 'kitchen', 'bedroom', 'kids', 'japanese', 'washroom', 'study'].includes(t))) {
        rm.name = 'ホール';
        rm.type = 'hall';
        rm.inferred = true;
        continue;
      }
    }
    const guess = inferNamelessRoom(neighbors, rm.area, { level, width: Math.min(bw, bh), length: Math.max(bw, bh) });
    // スキャン図面で用途を仮に置いた部屋の隣: 2 帖以上の区画は「室」のままにする（色を塗っていない水まわり・脱衣室が、
    // 洋室の隣というだけで WIC になる。細い通路と 2 帖未満の収納だけ名前を付ける）
    if (guess && plan.scan && guess.type !== 'hall' && guess.name !== '' && rm.area / 1.62 >= 2) continue;
    if (guess) {
      rm.name = guess.name;
      rm.type = guess.type;
      rm.inferred = true;
    } else if (rm.name === '収納') rm.inferred = true;
  }

  // ---- 細い線の読み分け（壁の色で塗られていない 2 本線 = 上がり框・見切り・階段の手すり壁・腰壁。parser/thinLines.ts）----
  const cellLabel = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
  };
  // 線の通る範囲に縮めた「印の無い窓」が、同じ区画の中に残ったもの（階段の中央の線など）は、壁から切り取る
  if (!(globalThis as { __NO_GAP_TRIM?: boolean }).__NO_GAP_TRIM) {
    for (const { wall, span } of trimmedSpansInOneRoom(walls, cellLabel, res)) cutWallSpans(walls, wall, [span]);
  }
  if (plan.cutPolys?.length && !plan.scan && !plan.loose && !(globalThis as { __NO_THIN_LINES?: boolean }).__NO_THIN_LINES) {
    const byLabel = new Map<number, Room>();
    for (const r of rooms) byLabel.set(cellLabel(r.labelPos) || labelAt(r.labelPos), r);
    const thin = classifyThinWalls({ walls, cutPolys: plan.cutPolys, trimBands: plan.trimBands, woodBands: plan.woodBands, roomAt: (p) => byLabel.get(cellLabel(p)) ?? null, texts: plan.texts, strokes: segsU.filter((sg) => sg.source === 'stroke' && !sg.dashed), res });
    for (const w of thin.cut) w.drawn = 'cut';
    // 「細い線」の印は、天端 -1 の低い壁として切り分けてから付け替える（切り分けの関数を共用するため）
    const THIN = -1;
    const ops = { cut: (w: WWall, sp: [number, number][]) => cutWallSpans(walls, w, sp), lower: (w: WWall, sp: [number, number][], top: number) => splitWallSpans(walls, w, sp, top), mark: (w: WWall, sp: [number, number][]) => splitWallSpans(walls, w, sp, THIN) };
    warnings.push(...applyThinSpans(thin.spans, level, ops, (globalThis as { __roomTrace?: string[] }).__roomTrace));
    for (const w of walls) {
      if (w.topMm == null) continue;
      w.drawn = 'thin';
      if (w.topMm === THIN) delete w.topMm;
    }
  }

  // ---- 小上がりの框（畳の部屋を囲む、壁の色ではない細い帯）----
  // 事例02 1 階の畳コーナー: LDK との間は木の色の幅 105mm の帯（框）で、ホールとの間は FIX のガラス。
  // 帯の縁の 2 本線が「壁」に読めて、3D で LDK との間が天井までの壁になっていた。
  // 壁の色ではない帯は天井までの壁ではない。畳の部屋が、その帯で開いた部屋（LDK・ホール）と仕切られていて、ほかに戸が無ければ、
  // 帯をまたいで上がる小上がり（戸のある部屋なら、帯は腰壁かもしれないので触らない）
  if (plan.trimBands?.length && !plan.scan && !plan.loose && !(globalThis as { __NO_KOAGARI?: boolean }).__NO_KOAGARI) {
    const bands = plan.trimBands;
    const onBand = (p: Vec2) => bands.some((poly) => pointInPolygon(p, poly));
    const labelOf = (p: Vec2): number => {
      const [x, y] = grid.cellOf(p);
      return x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
    };
    const roomOfLabel = new Map<number, Room>();
    for (const r of rooms) {
      const l = labelOf(r.labelPos) || labelAt(r.labelPos);
      if (l) roomOfLabel.set(l, r);
    }
    // 確かめ用の記録: 帯の上に乗っている壁（60cm 以上）と、その両側の部屋
    const bandTrace = (globalThis as { __roomTrace?: string[] }).__roomTrace;
    if (bandTrace)
      for (const wl of walls) {
        const off = wl.d / 2 + 2.5 * res;
        let n = 0;
        const pairs = new Set<string>();
        for (let t = wl.t0 + 50; t <= wl.t1 - 50 + 1e-6; t += 100) {
          const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
          if (!onBand(p)) continue;
          n++;
          const nm = (q: Vec2) => roomOfLabel.get(labelOf(q))?.name ?? '-';
          pairs.add(`${nm({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off })}｜${nm({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off })}`);
        }
        if (n >= 6) bandTrace.push(`${level}F 帯の上の壁 ${n * 100}mm（壁の長さ ${Math.round(wl.t1 - wl.t0)}・厚さ ${Math.round(wl.d)}）両側: ${[...pairs].join(' / ')}`);
      }
    const OPEN_SIDE: RoomType[] = ['ldk', 'living', 'dining', 'kitchen', 'hall'];
    for (const [lr, r] of roomOfLabel) {
      if (r.type !== 'japanese') continue;
      const cuts: { wl: WWall; spans: [number, number][] }[] = [];
      let bandLen = 0;
      let hasDoor = false;
      for (const wl of walls) {
        const off = wl.d / 2 + 2.5 * res;
        const sides = (t: number): [number, number] => {
          const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
          return [labelOf({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off }), labelOf({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off })];
        };
        // この部屋に面した戸・引戸・建具なしの開口（窓は通れない）
        for (const op of wl.openings) {
          if (op.kind === 'window') continue;
          const [la, lb] = sides((op.t0 + op.t1) / 2);
          if (la === lr || lb === lr) hasDoor = true;
        }
        // 帯の上に乗っていて、この部屋と開いた部屋の間にある区間
        const spans: [number, number][] = [];
        let run: [number, number] | null = null;
        for (let t = wl.t0 + 50; t <= wl.t1 - 50 + 1e-6; t += 100) {
          const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
          const [la, lb] = sides(t);
          const other = la === lr ? lb : lb === lr ? la : 0;
          const o = other && other !== lr ? roomOfLabel.get(other) : undefined;
          if (o && OPEN_SIDE.includes(o.type) && onBand(p)) run = run ? [run[0], t + 50] : [t - 50, t + 50];
          else if (run) {
            spans.push(run);
            run = null;
          }
        }
        if (run) spans.push(run);
        const long = spans.filter(([a, b]) => b - a >= 300);
        if (long.length) {
          cuts.push({ wl, spans: long });
          bandLen += long.reduce((sum, [a, b]) => sum + (b - a), 0);
        }
      }
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F ${r.name}: 框の帯の候補 ${bands.length} 本・帯の上の壁 ${Math.round(bandLen)}mm・戸 ${hasDoor ? 'あり' : 'なし'}`);
      if (hasDoor || bandLen < 1200) continue;
      for (const c of cuts) cutWallSpans(walls, c.wl, c.spans);
      if (r.floorOffset == null) r.floorOffset = 400;
      warnings.push(`${level}階: ${r.name}は、木の色の帯（框）で囲まれていて戸が無いので、小上がり（床 +${r.floorOffset}mm・壁なし）として読みました。段差が無い・腰壁のときは、方眼の修正画面で部屋の「床の段差」と壁を直してください`);
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F ${r.name}: 框の帯の上の壁 ${Math.round(bandLen)}mm を外し、小上がり +${r.floorOffset}`);
    }

    // ---- 腰壁・手すり壁（壁の色ではない帯の上に読めた壁）----
    // 平面図は床から 1m ほどの高さで切った図で、切られた壁は壁の色（濃い灰）で塗る。それより低い腰壁・手すり壁は
    // 切られないので、木の色（笠木）や薄い灰の帯で描く。帯の縁の 2 本線が「壁」に読めると、3D で天井までの壁になる
    // （事例02 1 階: 造作デスクの背の腰壁が天井まで立ち、スタディコーナーが LDK から閉じた。2 階: 階段の手すり壁）。
    // 吹抜に面する縁は、仕様の「吹抜の手すり」（鉄の手すり・腰壁・壁）で 3D が作るので触らない。
    if (!(globalThis as { __NO_LOW_BAND_WALL?: boolean }).__NO_LOW_BAND_WALL) {
      const OUT: RoomType[] = ['void', ...OUTDOOR_TYPES];
      const lows: { wl: WWall; spans: [number, number][]; pair: string }[] = [];
      for (const wl of walls) {
        const off = wl.d / 2 + 2.5 * res;
        const spans: [number, number][] = [];
        let run: [number, number] | null = null;
        let pair = '';
        for (let t = wl.t0 + 50; t <= wl.t1 - 50 + 1e-6; t += 100) {
          const p = { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o };
          const ra = roomOfLabel.get(labelOf({ x: p.x + wl.n.x * off, y: p.y + wl.n.y * off }));
          const rb = roomOfLabel.get(labelOf({ x: p.x - wl.n.x * off, y: p.y - wl.n.y * off }));
          const ok = onBand(p) && !!ra && !!rb && !OUT.includes(ra.type) && !OUT.includes(rb.type) && !wl.openings.some((op) => t >= op.t0 - 60 && t <= op.t1 + 60);
          if (ok) {
            run = run ? [run[0], t + 50] : [t - 50, t + 50];
            if (!pair) pair = ra === rb ? `${ra.name}の中` : `${ra.name}と${rb.name}の間`;
          } else if (run) {
            spans.push(run);
            run = null;
          }
        }
        if (run) spans.push(run);
        const long = spans.filter(([a, b]) => b - a >= 600);
        if (long.length) lows.push({ wl, spans: long, pair });
      }
      for (const c of lows) splitWallSpans(walls, c.wl, c.spans, 1100);
      // 帯の上にすっぽり乗った短い壁（60cm 未満）も低い壁: 曲がった手すり壁を刻んだ切れ端・帯の継ぎ目の線。
      // 事例36 2 階: 吹抜の曲がった手すり壁が、天井までの柱の列になっていた（切れ端は短くて、両側の部屋を確かめられない）
      let shortLen = 0;
      let shortN = 0;
      for (const wl of walls) {
        const L = wl.t1 - wl.t0;
        if (wl.topMm != null || wl.openings.length || L >= 600 || L < 30) continue;
        const ts: number[] = [];
        if (L < 120) ts.push((wl.t0 + wl.t1) / 2);
        else for (let t = wl.t0 + 30; t <= wl.t1 - 30 + 1e-6; t += Math.min(100, (L - 60) / Math.max(1, Math.ceil((L - 60) / 100)))) ts.push(t);
        // 曲面の壁を刻んだ切れ端（g が -1000 以下）は、軸ではなく端点 a からの距離で位置が決まる
        const at = (t: number): Vec2 => (wl.g <= -1000 ? { x: wl.a.x + wl.u.x * t, y: wl.a.y + wl.u.y * t } : { x: wl.u.x * t + wl.n.x * wl.o, y: wl.u.y * t + wl.n.y * wl.o });
        if (!ts.every((t) => onBand(at(t)))) continue;
        // 壁の形がすっぽり帯の中にあること: 両端と、中央から厚みの方向へ少し寄せた点も帯の上。
        // 本物の壁の角に帯の先端が重なっているだけの所は違う（事例06 3 階: パントリーの壁の角に、斜めのカウンターの帯の先が掛かる）
        const mid = at((wl.t0 + wl.t1) / 2);
        const q = wl.d * 0.3;
        const inside = [at(wl.t0 + 8), at(wl.t1 - 8), { x: mid.x + wl.n.x * q, y: mid.y + wl.n.y * q }, { x: mid.x - wl.n.x * q, y: mid.y - wl.n.y * q }];
        if (!inside.every(onBand)) continue;
        wl.topMm = 1100;
        delete wl.weak;
        shortLen += L;
        shortN++;
      }
      if (lows.length || shortLen >= 600) {
        const total = lows.reduce((sum, c) => sum + c.spans.reduce((q, [a, b]) => q + (b - a), 0), 0);
        const where = [...new Set(lows.map((c) => c.pair))];
        if (shortLen >= 600) where.push('曲がった手すり壁など');
        warnings.push(
          `${level}階: 壁と違う色の帯で描かれた壁 ${lows.reduce((n, c) => n + c.spans.length, 0) + (shortLen >= 600 ? 1 : 0)} か所（${where.slice(0, 2).join('・')}${where.length > 2 ? ' ほか' : ''}）を、腰壁・手すり壁（高さ 1,100mm）として読みました。天井までの壁のときは、3D の「窓・戸」の道具で壁をクリックして高さを直してください`,
        );
        (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 腰壁: ${lows.map((c) => `${c.pair} ${c.spans.map(([a, b]) => Math.round(b - a)).join('+')}mm（${Math.round(c.wl.a.x)},${Math.round(c.wl.a.y)}–${Math.round(c.wl.b.x)},${Math.round(c.wl.b.y)}）`).join(' / ')} 計 ${Math.round(total)}mm・短い壁 ${shortN} 本 ${Math.round(shortLen)}mm`);
      }
    }
  }

  // ---- 外形 ----
  const building = new Uint8Array(grid.w * grid.h);
  for (let i = 0; i < building.length; i++) building[i] = grid.data[i] !== OUTSIDE && !courtLabels.has(labels[i]) ? 1 : 0;
  const extD = walls.length ? Math.max(...walls.map((w) => w.d)) : 150;
  const eroded = erodeMask(building, grid.w, grid.h, Math.max(1, Math.round(extD / 2 / res)));
  const outline = traceMask(eroded, grid, res * 1.5).filter((l) => Math.abs(polygonArea(l)) > 2e6);

  // ---- 外壁判定 ----
  const recessMemo = new Map<number, boolean>();
  const recessBit = (l: number): boolean => {
    if (!l || plan.scan || plan.loose || (globalThis as { __NO_RECESS?: boolean }).__NO_RECESS) return false;
    let v = recessMemo.get(l);
    if (v == null) {
      v = tooSmall(l) && openSideFrac(l) >= 0.8;
      recessMemo.set(l, v);
    }
    return v;
  };
  const sideState = (p: Vec2) => {
    const [x, y] = grid.cellOf(p);
    // 部屋にならない小さな断片で、外側の辺に壁が描かれていないものは外壁の凹み（植栽の置き場など）。そこに面した窓は外の窓。
    // 室内として扱い、手洗いの前の窓が「引戸」になっていた。切り替え: globalThis.__NO_RECESS
    if (x >= 0 && y >= 0 && x < grid.w && y < grid.h && recessBit(labels[y * grid.w + x])) return OUTSIDE;
    // 中庭・ポーチ（屋外の区画）は外として扱う → 面した壁は外壁、ガラス戸は窓になる
    if (x >= 0 && y >= 0 && x < grid.w && y < grid.h && courtLabels.has(labels[y * grid.w + x])) return OUTSIDE;
    return grid.get(x, y);
  };
  const outWalls: Wall[] = [];
  const openings: Opening[] = [];
  // 窓ごとの補助情報（部屋・南向き度・図面に寸法が書かれていたか）: 窓の語彙の後処理に使う
  const winInfo = new Map<number, { room: RoomType | null; south: number; drawn: boolean; marked?: boolean }>();
  const roomAt = (p: Vec2): Room | null => {
    const [x, y] = grid.cellOf(p);
    const l = x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
    if (!l) return null;
    // ラベル番号 → 部屋（sizes の順番で作ったので対応表を持つ）
    return roomByLabel.get(l) ?? null;
  };
  const roomByLabel = new Map<number, Room>();
  {
    let ri = 0;
    for (let l = 1; l < sizes.length; l++) {
      if (tooSmall(l)) continue;
      // traceMask が空だった場合のズレを避けるため中心点で照合
      const r = rooms[ri];
      if (!r) break;
      roomByLabel.set(l, r);
      ri++;
    }
  }
  // 確実な対応付け: 各部屋の labelPos から
  roomByLabel.clear();
  for (const r of rooms) {
    if (notFloorRooms.has(r)) continue; // 家の外と分かった区画。面した窓は外の窓
    const [x, y] = grid.cellOf(r.labelPos);
    let l = labels[y * grid.w + x];
    if (!l) l = labelAt(r.labelPos);
    if (l) roomByLabel.set(l, r);
  }

  const southVec = (() => {
    // 真南の方向（図面座標）
    const a = (northAngleDeg * Math.PI) / 180;
    // 真北 = 図面の上 (0,-1) を時計回りに a 回転
    const nx = Math.sin(a);
    const ny = -Math.cos(a);
    return { x: -nx, y: -ny };
  })();

  // バルコニーの外まわり: 細い線の手すりを外壁と窓に読んだ所を手すりに戻し、塗りの壁と分ける（outdoorZones.ts）
  /** バルコニーと室内の境に補った外壁（窓は出入りのための掃き出し） */
  const gapWalls = new Set<WWall>();
  if (level >= 2 && !plan.scan && !plan.loose && !(globalThis as { __NO_BALCONY_EDGES?: boolean }).__NO_BALCONY_EDGES) {
    // バルコニーと室内の境に壁も窓も描かれていない所（床の色の塗り分けだけの図面）: 外壁を補い、出入口が 1 つも無ければ掃き出し窓も補う
    findBalconyGaps(rooms, walls, roomAt).forEach((gp, k) => {
      const L = Math.hypot(gp.b.x - gp.a.x, gp.b.y - gp.a.y);
      const u = { x: (gp.b.x - gp.a.x) / L, y: (gp.b.y - gp.a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t0 = gp.a.x * u.x + gp.a.y * u.y;
      const g = -(4000 + k);
      const o = gp.a.x * n.x + gp.a.y * n.y;
      const gw: WWall = { a: gp.a, b: gp.b, u, n, d: extD, t0, t1: t0 + L, o, g, openings: gp.window ? [{ g, o, d: extD, t0: t0 + gp.window[0], t1: t0 + gp.window[1], kind: 'window', confidence: 0.5 }] : [], joinedA: true, joinedB: true };
      walls.push(gw);
      gapWalls.add(gw);
      warnings.push(
        `${level}階: ${gp.balcony}と${gp.room}の間に、壁も窓も描かれていません（長さ ${(Math.round(L / 10) / 100).toFixed(1)}m）。外壁${gp.window ? `と掃き出し窓（幅 ${Math.round(gp.window[1] - gp.window[0]).toLocaleString()}mm）` : ''}を補いました。窓の位置と幅を確認してください`,
      );
      (globalThis as { __zoneTrace?: string[] }).__zoneTrace?.push(`L${level} 境の壁: ${gp.balcony}|${gp.room} ${Math.round(gp.a.x)},${Math.round(gp.a.y)}-${Math.round(gp.b.x)},${Math.round(gp.b.y)} 窓 ${gp.window ? gp.window.map(Math.round).join('-') : 'なし'}`);
    });
    const edge = refineBalconyEdges(walls, {
      roomAt,
      isOutside: (p) => sideState(p) === OUTSIDE,
      fillSegs: plan.segs.filter((sg) => sg.source === 'fill'),
      isRailWall: (w) => w.g <= -3000 && w.g > -4000,
      res,
    });
    for (const st of edge.byRoom.values()) {
      if (st.windows) warnings.push(`${level}階: ${st.name}の手すり（細い線）の所に読めていた窓 ${st.windows} か所を、手すりの壁（高さ 1,100mm）に直しました`);
      if (st.wallMm >= 400) warnings.push(`${level}階: ${st.name}の外まわりのうち、壁の太さで描かれた辺（${(Math.round(st.wallMm / 10) / 100).toFixed(1)}m）は天井までの壁にしました（手すりは細い線の辺だけ）。腰の高さの壁のときは、3D の「窓・戸」の道具で壁をクリックして高さを直してください`);
    }
    (globalThis as { __zoneTrace?: string[] }).__zoneTrace?.push(`L${level} 縁: 手すり ${Math.round(edge.railMm)}mm 壁 ${Math.round(edge.wallMm)}mm 窓 -${edge.windowsDropped}`);
  }
  // 窓の記号（すべり出しの三角・FIX・引違い）を読む線: 建物のまわりの線も見る（三角は外壁の外に描かれる）
  const markSegs = plan.scan || plan.loose ? [] : [...plan.segs, ...plan.siteSegs];
  /**
   * 内壁の上の開口のうち、室内どうしの境と、外（ポーチの切り欠き・入隅）に面した境にまたがり、中ほどが室内どうしの境にあるもの
   * （戸を除く）は、外に面した区間を外して、室内どうしの区間だけを開口にする。
   * 玄関とホールの間の通り口（上がり框の線）と、その先のポーチと LDK の間の壁を 1 本の壁・1 つの開口として読むと、
   * 開口の中ほどが室内なので室内の建具（引戸・建具なしの開口）になり、外に面した区間まで壁が無くなっていた
   * （3D で LDK の外壁に穴が開き、外から室内が丸見え）。外に面した区間は壁のまま残す
   */
  const trimOutsideOfInnerOpenings = (w: (typeof walls)[number]): (typeof w.openings)[number][] => {
    if ((globalThis as { __NO_TRIM_STRADDLE?: boolean }).__NO_TRIM_STRADDLE) return w.openings;
    const off = w.d / 2 + res * 3;
    const STEP = 50;
    return w.openings.flatMap((op) => {
      if (op.kind === 'door' || op.t1 - op.t0 < 600) return [op];
      const outAt = (t: number) => {
        const p = { x: w.a.x + w.u.x * (t - w.t0), y: w.a.y + w.u.y * (t - w.t0) };
        return sideState({ x: p.x + w.n.x * off, y: p.y + w.n.y * off }) === OUTSIDE || sideState({ x: p.x - w.n.x * off, y: p.y - w.n.y * off }) === OUTSIDE;
      };
      const runs: [number, number][] = [];
      let outLen = 0;
      for (let t = op.t0 + STEP / 2; t < op.t1; t += STEP) {
        if (outAt(t)) {
          outLen += STEP;
          continue;
        }
        const last = runs[runs.length - 1];
        if (last && t - STEP / 2 - last[1] < 1) last[1] = Math.min(op.t1, t + STEP / 2);
        else runs.push([Math.max(op.t0, t - STEP / 2), Math.min(op.t1, t + STEP / 2)]);
      }
      // 外に面した所がほとんど無い（端の数 cm）なら、そのまま。中ほどが外に面している開口は、下で外壁の窓として扱うので、そのまま
      if (outLen < 400 || !runs.length || outAt((op.t0 + op.t1) / 2)) return [op];
      return runs
        .filter(([a, b]) => b - a >= 250)
        .map(([a, b]) => {
          const part = { ...op, t0: a, t1: b };
          // 印の無い開口の見分け（unmarkedSet は開口の物そのもので覚えている）を引き継ぐ
          if (unmarkedSet.has(op)) unmarkedSet.add(part);
          return part;
        });
    });
  };
  // 長い壁の一部だけが屋外に面するとき、屋外に面する所と面しない所で壁を分ける（exposureSplit.ts）
  splitWallsByExposure(
    walls,
    (p) => {
      if (sideState(p) === OUTSIDE) return 'out';
      const [x, y] = grid.cellOf(p);
      const l = x >= 0 && y >= 0 && x < grid.w && y < grid.h ? labels[y * grid.w + x] : 0;
      return l && roomByLabel.has(l) ? 'room' : 'other';
    },
    (w) => w.d / 2 + res * 3,
    (w) => gapWalls.has(w) || notFloorRooms.size > 0,
  );
  walls.forEach((w, wi) => {
    const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    // 壁に沿って数点サンプリングし、どちらかが外部か
    let outPlus = 0;
    let outMinus = 0;
    const off = w.d / 2 + res * 3;
    for (let s = 0.1; s <= 0.9; s += 0.2) {
      const p = { x: w.a.x + (w.b.x - w.a.x) * s, y: w.a.y + (w.b.y - w.a.y) * s };
      if (sideState({ x: p.x + w.n.x * off, y: p.y + w.n.y * off }) === OUTSIDE) outPlus++;
      if (sideState({ x: p.x - w.n.x * off, y: p.y - w.n.y * off }) === OUTSIDE) outMinus++;
    }
    // 片側の大半が屋外なら外壁。長い壁の一部だけ両側が屋外（ピロティ・ポーチ・バルコニーの囲い）でも外壁として扱う
    // （以前は「片側が全て屋内」を条件にしていたため、玄関ポーチの下まで伸びた外壁が内壁扱いになり、
    //  外観で壁の仕上げが変わる・基礎との間に隙間が出る、といった見た目の崩れが起きていた）
    // 地下の図に重ねて描かれた上の階の外形を外したとき: 両側とも外（地下の部屋に接していない）の壁は、その枠の線なので外す
    if (notFloorRooms.size && outPlus >= 5 && outMinus >= 5) return;
    const exterior = Math.max(outPlus, outMinus) >= 3;
    // Wall の a→b 方向に対する n の向き: perp(u) = (-u.y, u.x) = n
    const outsideSign: 1 | -1 | undefined = exterior ? (outPlus >= outMinus ? 1 : -1) : undefined;
    const id = `F${level}-W${wi + 1}`;
    outWalls.push({
      id,
      a: w.a,
      b: w.b,
      thickness: Math.round(w.d),
      exterior,
      outsideSign,
      joinedA: w.joinedA,
      joinedB: w.joinedB,
      ...(w.topMm != null && !exterior ? { topMm: w.topMm } : {}),
      ...(w.drawn && !exterior && !(w.drawn === 'cut' && w.topMm != null) ? { drawn: w.drawn } : {}),
      ...(w.balconyEdge ? { balconyEdge: w.balconyEdge } : {}),
    });
    void mid;
    void L;
    for (const op of exterior ? w.openings : trimOutsideOfInnerOpenings(w)) {
      let t0 = Math.max(0, op.t0 - w.t0);
      let t1 = Math.min(L, op.t1 - w.t0);
      if (t1 - t0 < 200) continue;
      // 印を使う図面で、印の無い広い開口が框・敷居の帯（木の色）の上にある: 建具なしの開口。帯の外の区間は壁のまま（sillBand.ts）。
      // 元に戻す切り替え: globalThis.__NO_SILL_BAND
      const band = !exterior && op.kind === 'window' && usesMarks && plan.woodBands?.length && !opMarked(w, op) && !(globalThis as { __NO_SILL_BAND?: boolean }).__NO_SILL_BAND ? sillBandSpan(w, t0, t1, plan.woodBands) : null;
      if (band) {
        // 個室・水まわりに面した区間は、帯があっても壁（寝室の壁に穴は開けない）
        const closed: RoomType[] = ['bedroom', 'kids', 'study', 'japanese', 'toilet', 'bath', 'washroom'];
        const free = (t: number) =>
          [1, -1].every((sg) => {
            const r = roomAt({ x: w.a.x + w.u.x * t + w.n.x * sg * (w.d / 2 + 60), y: w.a.y + w.u.y * t + w.n.y * sg * (w.d / 2 + 60) });
            return !r || !closed.includes(r.type);
          });
        [t0, t1] = longestSpan(band[0], band[1], free);
        if (t1 - t0 < 600) continue;
      }
      // 地下の階の外壁: サッシの線（壁の両面より内側を通り、開口の内に収まる線）が 1 本も無い「窓」は、柱と柱の間に引かれた壁の面の線。
      // 土に面した壁に窓は開けない（地下の車庫の上端・奥の壁に、図面に無い窓ができていた）。サッシの線のある窓（ドライエリアの窓）は今までどおり
      if (isBlindBasementWindow(level, exterior, op)) {
        const note = `${level}階: 柱と柱の間の、サッシの線の無い区間は、窓ではなく壁として読みました（地下の外壁。窓があるときは方眼の「窓」で足せます）`;
        if (!warnings.includes(note)) warnings.push(note);
        continue;
      }
      const center = { x: w.a.x + w.u.x * ((t0 + t1) / 2), y: w.a.y + w.u.y * ((t0 + t1) / 2) };
      // 開口のそばに書かれた注記（サッシ記号・FL+・開口・FIX など）。壁に沿って開口幅+余裕、壁と直交方向に 900mm 以内
      const notes = plan.texts
        .map((t) => {
          const dx = t.x - center.x;
          const dy = t.y - center.y;
          const along = Math.abs(dx * w.u.x + dy * w.u.y);
          const across = Math.abs(dx * w.n.x + dy * w.n.y);
          return { t, along, across };
        })
        .filter((q) => q.along <= (t1 - t0) / 2 + 350 && q.across <= 900)
        .sort((a, b) => a.across + a.along * 0.3 - (b.across + b.along * 0.3));
      const noteSash = notes.map((q) => ({ q, v: parseSashCode(q.t.str) })).find((q) => q.v)?.v ?? null;
      const noteFl = notes.map((q) => parseFlOffset(q.t.str)).find((v) => v != null) ?? null;
      const noteOpen = notes.some((q) => isOpenMark(q.t.str));
      const noteKind = notes.map((q) => parseSashKind(q.t.str)).find((v) => v != null) ?? null;
      // 開口ごとの内外: 壁全体は内壁扱いでも、この窓の片側だけが屋外（入隅・坪庭）なら外壁の窓として扱う
      let opOut: 1 | -1 | undefined = exterior ? outsideSign : undefined;
      // スキャン図面の開口は、窓か戸か分からないまま（'open'）来る。長い壁の一部だけが外に面している所（渡り廊下の中庭側など）の
      // 開口が「建具なしの開口」になり、外壁に穴が開いていた（事例10の渡り廊下の窓）→ 窓と同じく、開口ごとに内外を見る
      if (!exterior && (op.kind === 'window' || (plan.scan && op.kind === 'open'))) {
        const offS = w.d / 2 + res * 3;
        const sp = sideState({ x: center.x + w.n.x * offS, y: center.y + w.n.y * offS });
        const sm = sideState({ x: center.x - w.n.x * offS, y: center.y - w.n.y * offS });
        if (sp === OUTSIDE && sm !== OUTSIDE) opOut = 1;
        else if (sm === OUTSIDE && sp !== OUTSIDE) opOut = -1;
      }
      let inSign = opOut != null ? -opOut : 1;
      let inRoom = roomAt({ x: center.x + w.n.x * inSign * (w.d / 2 + 60), y: center.y + w.n.y * inSign * (w.d / 2 + 60) });
      let otherRoom = roomAt({ x: center.x - w.n.x * inSign * (w.d / 2 + 60), y: center.y - w.n.y * inSign * (w.d / 2 + 60) });
      // サッシの記号が、室内と屋外の区画（中庭・バルコニー・ポーチ・デッキ）の間にある → ガラスの建具（窓）。車庫との間は家の中の戸のまま
      if (opOut == null && op.kind === 'window' && inRoom && otherRoom && inRoom.type !== 'garage' && otherRoom.type !== 'garage') {
        const oi = OUTDOOR_TYPES.includes(inRoom.type);
        const oo = OUTDOOR_TYPES.includes(otherRoom.type);
        if (oi !== oo) {
          if (oi) {
            inSign = -inSign;
            [inRoom, otherRoom] = [otherRoom, inRoom];
          }
          opOut = -inSign as 1 | -1;
        }
      }
      // 開口の真ん中に直交する壁・手すりが突き当たっていると、真ん中の先には部屋が無い。1/4・3/4 の所でも見る
      if (opOut == null && (!inRoom || !otherRoom) && unmarkedSet.has(op) && !(globalThis as { __NO_UNMARKED_SIDE_PROBE?: boolean }).__NO_UNMARKED_SIDE_PROBE) {
        for (const f of [0.25, 0.75, 0.1, 0.9]) {
          const q = { x: w.a.x + w.u.x * (t0 + (t1 - t0) * f), y: w.a.y + w.u.y * (t0 + (t1 - t0) * f) };
          const ra = roomAt({ x: q.x + w.n.x * inSign * (w.d / 2 + 60), y: q.y + w.n.y * inSign * (w.d / 2 + 60) });
          const rb = roomAt({ x: q.x - w.n.x * inSign * (w.d / 2 + 60), y: q.y - w.n.y * inSign * (w.d / 2 + 60) });
          inRoom ??= ra;
          otherRoom ??= rb;
        }
      }
      const opExterior = opOut != null;
      const width = t1 - t0;
      let kind: Opening['kind'];
      let sill = 0;
      let height = 2000;
      let windowStyle: WindowStyle | undefined;
      let sash: SashMark | undefined;
      let interiorWindow = false;
      let cutOpen: [number, number] | null = null;
      // 外壁扱いの壁でも、両側が室内（中庭に面する壁の、ホール側の区間など）なら室内の建具として扱う
      const outdoorType = (t: RoomType | undefined) => !t || OUTDOOR_TYPES.includes(t);
      const bothInside = !!inRoom && !!otherRoom && !outdoorType(inRoom.type) && !outdoorType(otherRoom.type);
      // ビルトインガレージと玄関・ホールの間の戸は家の中の戸（玄関ドアにすると外開き＋庇・ポーチが付いてしまう）
      const garageSide = inRoom?.type === 'garage' || otherRoom?.type === 'garage';
      const garageInner = garageSide && !!inRoom && !!otherRoom && (inRoom.type === 'garage' ? !outdoorType(otherRoom.type) : !outdoorType(inRoom.type));
      if (opExterior && !bothInside && !garageInner) {
        if (garageSide && isShutterFront(width, notes.map((q) => q.t.str))) {
          kind = 'shutter';
          height = 2300;
        } else if (level === 1 && (op.kind === 'door' || (inRoom?.type === 'entrance' && op.kind !== 'window'))) {
          kind = 'entrance';
          height = 2200;
        } else if (op.kind === 'door') {
          // 2 階以上の外壁の扉（バルコニーへの出入り）
          kind = 'door';
          height = 2000;
        } else if (op.kind === 'open' && !plan.scan && !plan.loose && (!inRoom || OUTDOOR_TYPES.includes(inRoom.type)) && !(globalThis as { __NO_OPEN_GAP_CHECK?: boolean }).__NO_OPEN_GAP_CHECK) {
          // 窓の記号（ガラスの線・枠の線・白抜き）の無い壁の切れ目で、室内側に部屋も無い = 家の外に立つ壁（袖壁・塀・ピロティの控え壁）の切れ目や、
          // ポーチ・車庫の囲いの通り口。窓にしない（建具なしの開口）。門柱の壁と袖壁の間 2.7m に「高窓つきの壁」ができていた
          kind = 'open';
          height = 2000;
        } else {
          kind = 'window';
          const outN = { x: w.n.x * (opOut ?? 1), y: w.n.y * (opOut ?? 1) };
          const southDot = outN.x * southVec.x + outN.y * southVec.y;
          const facingSouth = southDot > 0.7;
          const ws = windowStyleFor(inRoom?.type ?? null, width, facingSouth);
          sill = ws.sill;
          height = ws.height;
          windowStyle = ws.style;
          sash = readSashMark(markSegs, w.a, w.u, w.n, t0, t1, w.d)?.mark;
          winInfo.set(openings.length, { room: inRoom?.type ?? null, south: Math.max(0, southDot), drawn: !!(noteSash && Math.abs(noteSash.width - width) <= Math.max(300, width * 0.35)) || (noteFl != null && noteFl < 1600) });
          // 図面に書かれたサッシ記号（例 16511 = W1650×H1170）があれば、その寸法を優先する
          if (noteSash && Math.abs(noteSash.width - width) <= Math.max(300, width * 0.35)) {
            height = noteSash.height;
            if (noteFl != null && noteFl < 1600) sill = noteFl;
            else if (height >= 1800) sill = 0;
            else sill = Math.max(0, 2000 - height);
            windowStyle = height >= 1800 ? 'hakidashi' : height <= 600 ? (sill >= 1300 ? 'high' : 'small') : 'koshi';
          } else if (noteFl != null && noteFl < 1600) {
            // FL+900 などの腰高の注記だけがある場合
            sill = noteFl;
            height = Math.min(height, 2000 - sill);
            windowStyle = sill === 0 ? 'hakidashi' : sill >= 1300 ? 'high' : 'koshi';
          }
          // 通り口の印が横切る窓 = 人が出入りする窓（掃き出し・テラスドア・勝手口）。床までの高さにする
          if (usesMarks && opMarked(w, op)) {
            windowStyle = 'hakidashi';
            sill = 0;
            if (height < 1800) height = 2000;
            // 通り口の印があるなら、開かないガラス（FIX）ではない。ガラスの線が 1 本なのは、壁の中へ引き込む片引きだから
            // （バルコニーへ出る片引き戸が FIX 窓になり、バルコニーへ出られない家になっていた）。切り替え: globalThis.__NO_MARKED_NOT_FIX
            if (sash === 'fix' && !(globalThis as { __NO_MARKED_NOT_FIX?: boolean }).__NO_MARKED_NOT_FIX) sash = 'slide';
            const inf = winInfo.get(openings.length);
            if (inf) {
              inf.drawn = true;
              inf.marked = true;
            }
          }
          void noteKind;
        }
      } else {
        if (op.kind === 'door') kind = 'door';
        else if (op.kind === 'window') kind = 'sliding';
        else kind = 'open';
        // 印を使う図面で、印が無く細い線だけが根拠の「引戸」は建具ではない（上がり框・手すり・通り抜けの境・棚の前の線・
        // タイルの目地）。区切りは残して建具なしの開口にする。室名の無い区画（造作の棚・土間の奥）との間でも同じ:
        // 事例05 1 階の土間収納の中に 1.7m、パントリーの冷蔵庫置場の前に 1.3m、事例09のペット室の棚の前に 2.2m の「引戸」ができていた
        if (kind === 'sliding' && (unmarkedSet.has(op) || band || (usesMarks && isBareGap(op) && !opMarked(w, op))) && inRoom && otherRoom) kind = 'open';
        // 実施図（平面詳細図）: 壁の途切れの中には床の見切り・敷居・額縁・下地の線が何本も通るので、
        // 帯の中の平行線だけが根拠（確信度 0.7 以下）で幅 1.1m 以上の途切れは引戸にしない（建具なしの開口にする。室内の引戸は 1 枚 650〜910 が大半）。
        // 事例15の実施図 1 階で幅 1m を超える「引戸」が 24 か所できていた
        if (kind === 'sliding' && plan.detail && op.kind === 'window' && op.confidence <= 0.7 && width >= 1100 && !(globalThis as { __NO_DETAIL_SLIDE?: boolean }).__NO_DETAIL_SLIDE) kind = 'open';
        // 画像の図面も同じ: 途切れた壁の面の線・棚や床の見切りの線・タイルの目地から、幅 1〜4m の「引戸」ができる（練習の図面で、合う物 6 に対して違う物 70 あまり）。
        // 通り口の印も、真ん中を横切る線も無ければ、戸とは決めず建具なしの開口のままにする
        if (kind === 'sliding' && plan.traced && op.kind === 'window' && op.confidence <= 0.7 && width >= 1000 && noteKind == null && !opMarked(w, op) && !hasCrossTick(plan.segs, w.a, w.u, t0, t1) && !(globalThis as { __NO_SCAN_SLIDE?: boolean }).__NO_SCAN_SLIDE) kind = 'open';
        // 室内窓・建具なしの開口（印を使い、開口を白抜きで描く図面）: 通り口の印が無い白抜きの開口は、人が通る建具ではない。
        //  - 中に建具の線が 1〜2 本（FIX の芯の線・引違いの 2 本）→ 室内窓（ガラス）
        //  - 中に線が無い（白抜きだけ）→ 建具なしの開口（玄関と LDK の間の式台の所など）
        //  - 線が 3 本以上（格子の入った造作の建具）や、収納・水まわりの前（折れ戸: 印が段の塗りに隠れることがある）は戸のまま
        //  - 塗りの壁に開けた開口だけ（塗りの無い白い壁の横の額縁の線などは対象外）
        // 事例05 1 階の LDK と猫部屋の間のガラス 1.7m・戸の両脇の FIX、2 階のホールと仕事部屋の間の引違いの窓が「引戸」になっていた
        if (kind === 'sliding' && !noteOpen && noteKind == null && usesMarks && plan.maskDrawn && op.confidence > 0.7 && op.inner != null && op.filledEnd && !opMarked(w, op) && !hasCrossTick(plan.segs, w.a, w.u, t0, t1) && inRoom && otherRoom && !(globalThis as { __NO_INTERIOR_WINDOWS?: boolean }).__NO_INTERIOR_WINDOWS) {
          const glazable = (t: RoomType) => INTERIOR_WINDOW_SIDES.includes(t);
          if (glazable(inRoom.type) && glazable(otherRoom.type)) {
            if (op.inner === 0) kind = 'open';
            else if (op.inner <= 2) interiorWindow = true;
          }
        }
        // 枠つきのガラスの記号（framedPanes.ts）で足した開口は、通り口の印が無ければガラス（室内窓）。両側の部屋の種類は問わない
        if (kind === 'sliding' && op.framed && !opMarked(w, op)) interiorWindow = true;
        // 「開口」の注記 = 建具なしの開口部。「引違」「FIX」の注記があれば引戸／固定として扱う
        if (noteOpen) kind = 'open';
        else if (noteKind === 'sliding' && kind !== 'door') kind = 'sliding';
        if (usesMarks && !noteOpen && (kind === 'sliding' || kind === 'open') && !interiorWindow && (inRoom || otherRoom)) {
          const m = soleMarkAt(passMarks, w.a, w.b, t0, t1);
          // 印の横切る切れ目は、線が読めなくても建具（通り抜けには印を描かない）。切り替え: globalThis.__NO_MARKED_IS_DOOR
          if (m != null && kind === 'open' && width <= 2800 && !(globalThis as { __NO_MARKED_IS_DOOR?: boolean }).__NO_MARKED_IS_DOOR) kind = 'sliding';
          if (m != null && kind === 'sliding') {
            const cut = markedSpan(t0, t1, m);
            if (cut) {
              // 残りが戸 1 枚ぶんより広ければ、戸袋ではなく建具の無い切れ目
              if (cut.rest[1] - cut.rest[0] > (cut.span[1] - cut.span[0]) * 1.35) cutOpen = cut.rest;
              [t0, t1] = cut.span;
            }
          }
        }
        if (kind === 'open' && !noteOpen && (hasOutsetSlider(plan.segs, w.a, w.u, t0, t1, w.d / 2) || (!plan.scan && !plan.loose && hasTickLeaf(plan.segs, w.a, w.u, t0, t1, w.d / 2)))) kind = 'sliding';
        height = 2000;
        if (noteSash && Math.abs(noteSash.width - width) <= Math.max(300, width * 0.35)) height = noteSash.height >= 1800 ? noteSash.height : 2000;
        void otherRoom;
        if (interiorWindow) {
          // 高さは平面図からは分からないので、腰高 900・上端 2,000 の室内窓にしておく（修正画面で直せる）
          kind = 'window';
          sill = 900;
          height = 1100;
          windowStyle = 'koshi';
        }
        // 幅 500 mm 未満の「引戸」は人が通れない（引込み戸の戸袋の端などの線）→ 建具にしない
        if (kind === 'sliding' && width < 500) continue;
      }
      openings.push({
        id: `${id}-O${openings.length + 1}`,
        wallId: id,
        kind,
        t0,
        t1,
        sill,
        height,
        windowStyle,
        ...(sash ? { sash } : {}),
        ...(interiorWindow ? { interior: true } : {}),
        // 引戸は「引き込む側」を hingeAtStart に持つ（false = 始点側へ、true = 終点側へ）。図面の戸袋が読めたらその側
        hingeAtStart: kind === 'sliding' && op.pocketSide != null ? op.pocketSide > 0 : op.hingeAtStart,
        // 開く向きが読めない戸は、両側の部屋の種類から（個室・浴室はその部屋の中へ、トイレ・収納は外へ、通路からは部屋の中へ）
        swingSide:
          op.swingSign ??
          (kind === 'door'
            ? (() => {
                const side = doorSwingFor(inRoom?.type ?? null, otherRoom?.type ?? null);
                return side === 'a' ? (inSign as 1 | -1) : side === 'b' ? (-inSign as 1 | -1) : undefined;
              })()
            : undefined),
        confidence: op.confidence,
      });
      if (cutOpen) openings.push({ id: `${id}-O${openings.length + 1}`, wallId: id, kind: 'open', t0: cutOpen[0], t1: cutOpen[1], sill: 0, height: 2000, confidence: 0.5 });
    }
  });

  // 印が壁を横切っているのに開口が読めていない所 = 読み落とした建具（壁の脇に描かれたアウトセット引戸・斜めの壁のテラスドアなど）。
  // 印の位置に建具を足す。幅は、壁に沿って印の位置を通る細い線（戸・サッシの線）の長さ。無ければ標準の幅
  if (usesMarks) {
    const thin = plan.segs.filter((sg) => sg.source === 'stroke' && !sg.dashed);
    walls.forEach((w, wi) => {
      const ow = outWalls[wi];
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 700) return;
      for (const k of passMarks) {
        // 印の長さは 340mm ほどのこともある（350mm 未満を捨てていて、壁の脇の引戸が出ず、部屋に入口が無かった）。切り替え: globalThis.__NO_SHORT_MARK
        if (k.len < ((globalThis as { __NO_SHORT_MARK?: boolean }).__NO_SHORT_MARK ? 350 : 300)) continue;
        if (marksCrossing([k], w.a, w.b, 0, L, 0) === 0) continue;
        const t = ((k.a.x + k.b.x) / 2 - w.a.x) * w.u.x + ((k.a.y + k.b.y) / 2 - w.a.y) * w.u.y;
        if (t < 150 || t > L - 150) continue;
        const mine = openings.filter((o) => o.wallId === ow.id);
        // すでに開口がある（少し離れていても同じ建具の印）
        if (mine.some((o) => t > o.t0 - 250 && t < o.t1 + 250)) continue;
        // 壁に沿って印の位置を通る細い線（壁芯から 160 mm 以内、長さ 500〜2,800 mm）
        let lo = Infinity;
        let hi = -Infinity;
        for (const sg of thin) {
          const len = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
          if (len < 500 || len > 2800) continue;
          const oa = (sg.a.x - w.a.x) * w.n.x + (sg.a.y - w.a.y) * w.n.y;
          const ob = (sg.b.x - w.a.x) * w.n.x + (sg.b.y - w.a.y) * w.n.y;
          if (Math.abs(oa) > 160 || Math.abs(ob) > 160 || Math.abs(oa - ob) > 20) continue;
          const ta = (sg.a.x - w.a.x) * w.u.x + (sg.a.y - w.a.y) * w.u.y;
          const tb = (sg.b.x - w.a.x) * w.u.x + (sg.b.y - w.a.y) * w.u.y;
          const s0 = Math.min(ta, tb);
          const s1 = Math.max(ta, tb);
          if (t < s0 + 60 || t > s1 - 60) continue;
          lo = Math.min(lo, s0);
          hi = Math.max(hi, s1);
        }
        const off = w.d / 2 + res * 3;
        const c0 = { x: w.a.x + w.u.x * t, y: w.a.y + w.u.y * t };
        const sp = sideState({ x: c0.x + w.n.x * off, y: c0.y + w.n.y * off });
        const sm = sideState({ x: c0.x - w.n.x * off, y: c0.y - w.n.y * off });
        const out: 1 | -1 | undefined = sp === OUTSIDE && sm !== OUTSIDE ? 1 : sm === OUTSIDE && sp !== OUTSIDE ? -1 : undefined;
        if (sp === OUTSIDE && sm === OUTSIDE) continue;
        // 印は建具の真ん中を横切る。線が片側へ長く伸びていれば（アウトセット引戸のレール・戸袋）、短い側に合わせて左右対称に取る
        const std = out != null ? 1650 : 780;
        const half = Math.min(t - lo, hi - t);
        if (half >= 275 && half <= 1400) {
          lo = t - half;
          hi = t + half;
        } else {
          lo = t - std / 2;
          hi = t + std / 2;
        }
        // 壁の中・隣の開口の手前に収める
        let t0 = Math.max(60, lo);
        let t1 = Math.min(L - 60, hi);
        for (const o of mine) {
          if (o.t1 <= t) t0 = Math.max(t0, o.t1 + 100);
          if (o.t0 >= t) t1 = Math.min(t1, o.t0 - 100);
        }
        if (t1 - t0 < 550 || t < t0 || t > t1) continue;
        const inSign = out != null ? -out : 1;
        const inRoom = roomAt({ x: c0.x + w.n.x * inSign * (w.d / 2 + 60), y: c0.y + w.n.y * inSign * (w.d / 2 + 60) });
        if (out != null) {
          const outN = { x: w.n.x * out, y: w.n.y * out };
          winInfo.set(openings.length, { room: inRoom?.type ?? null, south: Math.max(0, outN.x * southVec.x + outN.y * southVec.y), drawn: true, marked: true });
          openings.push({ id: `${ow.id}-O${openings.length + 1}`, wallId: ow.id, kind: 'window', t0, t1, sill: 0, height: 2000, windowStyle: 'hakidashi', confidence: 0.6 });
          warnings.push(`${level}階: 通り口の印がある外壁に、出入りできる窓（幅 ${Math.round(t1 - t0).toLocaleString()}mm）を置きました（図面の線では窓が読めなかった所。方眼で確かめてください）`);
        } else {
          openings.push({ id: `${ow.id}-O${openings.length + 1}`, wallId: ow.id, kind: 'sliding', t0, t1, sill: 0, height: 2000, confidence: 0.6 });
          warnings.push(`${level}階: 通り口の印がある壁に、引戸（幅 ${Math.round(t1 - t0).toLocaleString()}mm）を置きました（壁の脇に描かれた戸。方眼で確かめてください）`);
        }
      }
    });
  }

  // 戸の記号の形（くの字 = 折れ戸、向かい合う円弧 = 両開き・親子）から板の形を読む（parser/doorLeaves.ts）
  // 壁の切れ目として読めていない折れ戸は、先に間口を足しておく（parser/foldOnWall.ts）
  if (!plan.scan && !plan.loose && foldsOnWalls(outWalls, openings, plan.segs)) (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 壁の前の折れ戸に間口を足した`);
  applyDoorLeaves({ walls: outWalls, openings, segs: plan.segs, arcs: plan.arcs, outdoorAt: (p) => OUTDOOR_TYPES.includes(roomAt(p)?.type ?? 'other') });
  // 開き戸の円弧がある窓・引戸・開口は開き戸（parser/swingArcs.ts）、窓の幅はサッシの線の束まで（parser/sashSpans.ts）
  swingByArc(outWalls, openings, plan.arcs);
  if (!plan.scan && !plan.loose) fitSashSpans(outWalls, openings, plan.segs);
  // 自由戸・幅の広い引戸（parser/doorWidths.ts）
  if (!plan.scan && !plan.loose) {
    freeSwingDoors(outWalls, openings, plan.arcs);
    panelRunSliding(outWalls, openings, plan.segs);
  }
  if (readingOn('wallEvidence') && !plan.scan && !plan.loose) {
    const n = dropOpeningsOnStuds(outWalls, openings, plan.segs);
    if (n) warnings.push(`${level}階: 柱・間柱の印が中にある ${n} か所は、窓・戸ではなく壁にしました`);
  }
  if (readingOn('slidingPartition') && !plan.scan && !plan.loose && runsInOpens(outWalls, openings, leafRuns(plan.segs, passMarks))) warnings.push(`${level}階: 開口と読んでいた境に、引戸の板が描かれている所を引戸にしました（要確認）`);
  if (plan.paint && !plan.scan && !plan.loose) {
    const was = [...openings];
    const { fitted, dropped } = fitToFillGaps(outWalls, openings, plan.paint);
    // winInfo は openings の並びの番号で引くので、外した分を詰める
    if (dropped) {
      const info = [...winInfo].map(([i, inf]) => [openings.indexOf(was[i]), inf] as const).filter(([i]) => i >= 0);
      winInfo.clear();
      for (const [i, inf] of info) winInfo.set(i, inf);
    }
    // 幅が正しくなったので、戸の記号（くの字・円弧）をもう一度当てる
    if (fitted || dropped) {
      applyDoorLeaves({ walls: outWalls, openings, segs: plan.segs, arcs: plan.arcs, outdoorAt: (p) => OUTDOOR_TYPES.includes(roomAt(p)?.type ?? 'other') });
      swingByArc(outWalls, openings, plan.arcs);
    }
    if (fitted || dropped) warnings.push(`${level}階: 壁の塗りの切れ目に合わせて、建具 ${fitted} か所の幅を直し、切れ目の無い ${dropped} か所を外しました`);
  }
  if (readingOn('pocketBands') && !plan.scan && !plan.loose) {
    const n = trimPocketBands(outWalls, openings, plan.thinDark ?? []);
    if (n) warnings.push(`${level}階: 引戸 ${n} か所の幅を、戸袋（半分の厚みの壁）を除いた通れる幅にしました`);
  }
  if (readingOn('slidingClearWidth') && !plan.scan && !plan.loose) {
    const n = fitClearWidth(outWalls, openings, plan.segs, passMarks);
    if (n) warnings.push(`${level}階: 引戸 ${n} か所の幅を、戸袋を除いた通れる幅にしました`);
  }
  glazeBalconySlides({ level, rooms } as Floor, outWalls, openings);
  if (readingOn('casementWindows') && !plan.scan && !plan.loose) {
    const n = casementWindows(outWalls, openings, rooms, hasSwingArc(outWalls, plan.arcs));
    if (n) warnings.push(`${level}階: 外へ開く細い窓 ${n} か所を、戸ではなく窓として読みました`);
  }
  if (readingOn('openingTagFirst') && !plan.scan && !plan.loose) warnings.push(...tagsBeforeArcs({ walls: outWalls, openings, rooms }, [...plan.texts, ...plan.siteTexts]).map((n) => `${level}階: ${n}`));
  // 窓の札（天井付・床付・FL+ と 5 桁の呼称）で、設計士が決めた窓の高さを入れる（parser/sashTags.ts）
  const sashTags = applySashTags({ level, walls: outWalls, openings, rooms }, [...plan.texts, ...plan.siteTexts], undefined, hasSwingArc(outWalls, plan.arcs));
  warnings.push(...sashTags.notes);
  for (const [i, inf] of winInfo) if (openings[i]?.heightFrom === 'note') inf.drawn = true;
  applyWindowVocabulary(openings, winInfo);
  // 図面に高さの根拠（サッシ記号・FL の注記・通り口の印）がある窓は、あとの決め直し（windowHeights.ts）で変えない
  for (const [i, inf] of winInfo) if (inf.drawn && openings[i]) markWindowEvidence(openings[i]);
  // バルコニーとの境に補った窓は、出入りのための掃き出し（部屋の種類から決めた腰窓・高窓にしない）
  if (gapWalls.size)
    walls.forEach((w, wi) => {
      if (!gapWalls.has(w)) return;
      for (const o of openings) if (o.wallId === outWalls[wi].id && o.kind === 'window' && !o.heightFrom) Object.assign(o, { sill: 0, height: 2000, windowStyle: 'hakidashi' as WindowStyle });
    });
  // 玄関ドアは 1 つ: 残りの外壁の開き戸は勝手口（ガレージの通用口を含む）、塀・袖壁の戸は開口にする
  if (level === 1) chooseEntrance({ walls: outWalls, openings, rooms, outline });

  // ---- 階段 ----
  const stairs: Stair[] = [];
  // 木の色で塗った階段の列（段の線が等間隔に並ぶ四角の塗り）。列の最初・最後の段の線は塗りの縁と重なり、塗りが部屋の区切り
  // （「階段」の塗り）になっていると壁の升目に入る。列と分かった塗りの中の線は、升目に入っていても段の線として読む
  // （木の色で塗った回り階段: 5 本の段の線のうち 3 本しか残らず、階段が読めなかった）。元の動きに戻す切り替え: globalThis.__NO_STAIR_FILL_TREADS
  const flightFills = (globalThis as { __NO_STAIR_FILL_TREADS?: boolean }).__NO_STAIR_FILL_TREADS
    ? []
    : (plan.joineryFills ?? []).map((f) => ({ f, orient: isStairFlightFill(f, plan.segs) })).filter((q): q is { f: JoineryFill; orient: 'h' | 'v' } => q.orient != null);
  const inFlightFill = (s: Seg): boolean => {
    if (s.dashed || s.source !== 'stroke' || !flightFills.length) return false;
    const horiz = Math.abs(s.a.y - s.b.y) < 5;
    const vert = Math.abs(s.a.x - s.b.x) < 5;
    if (!horiz && !vert) return false;
    const mx = (s.a.x + s.b.x) / 2;
    const my = (s.a.y + s.b.y) / 2;
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    return flightFills.some(({ f, orient }) => {
      // 段の線（列の幅いっぱいまでの、段の向きの線）だけ。列に沿う線（ささら・手すり・歩行線）は足さない
      if ((orient === 'h') !== horiz) return false;
      if (mx < f.minX - 20 || mx > f.maxX + 20 || my < f.minY - 20 || my > f.maxY + 20) return false;
      return L <= (orient === 'h' ? f.maxX - f.minX : f.maxY - f.minY) + 30;
    });
  };
  const nonWallSegs = plan.segs.filter((s) => {
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    const [x, y] = grid.cellOf(m);
    return grid.get(x, y) === FREE || inFlightFill(s);
  });
  const stairMarks = plan.texts.filter((t) => parseStairMark(t.str) != null || /階段/.test(t.str));
  // 長い線（1.6m 超）は、部屋の区切りの升になっていても、段の線の抜けを埋めるときだけは見る（段の線が隣の列の線とつながったもの）
  const crossing = plan.segs.filter((s) => {
    if (s.dashed || s.source !== 'stroke' || Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) <= 1600) return false;
    const [x, y] = grid.cellOf({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
    return grid.get(x, y) !== FREE;
  });
  const stairCands = splitWalledStairs(detectStairs(nonWallSegs, plan.bbox, !!plan.traced, crossing), nonWallSegs, (p) => {
    const [x, y] = grid.cellOf(p);
    return grid.get(x, y) === WALL;
  }, !!plan.traced).filter((c) => {
    // 床のタイルの升目は階段ではない（weakWallLines.ts）
    if (plan.scan || plan.loose || !isTiledBox(c, plan.segs)) return true;
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F skip(tiles) ${Math.round(c.minX)},${Math.round(c.minY)}-${Math.round(c.maxX)},${Math.round(c.maxY)}`);
    return false;
  });
  {
    const tr = (globalThis as { __stairTrace?: string[] }).__stairTrace;
    if (tr) for (const t of stairMarks) tr.push(`${level}F mark "${t.str}" ${Math.round(t.x)},${Math.round(t.y)}`);
    if (tr) for (const c of stairCands) tr.push(`${level}F detect ${Math.round(c.minX)},${Math.round(c.minY)}-${Math.round(c.maxX)},${Math.round(c.maxY)} n=${c.treadCount} ${c.treadOrient} flights=${c.flights} walk=${c.walk ?? '-'}`);
  }
  // 1 つの文字が「階段」と認めるのは、いちばん近い候補 1 つだけ。本物の階段のそばの床の目地（フローリング・デッキ・タイル）が、
  // 隣の階段の UP の文字で階段になっていた（事例37 1 階: LDK のフローリングの線）
  const supported = new Set<(typeof stairCands)[number]>();
  for (const t of stairMarks) {
    const near = stairCands
      .map((c) => ({ c, d: stairMarkDist(c, t), reach: stairMarkReach(c, t) }))
      .filter((q) => q.reach <= STAIR_MARK_RANGE)
      .sort((a, b) => a.d - b.d || b.c.treadCount - a.c.treadCount)[0];
    if (near) supported.add(near.c);
  }
  // 画像の図面は UP・DN の一部しか読めない。読めた印のそばに階段が 1 つも無ければ、その印は段差などの物とみて、印の無い図面と同じに扱う
  const markless = !stairMarks.length || (!!plan.traced && !supported.size && !(globalThis as { __NO_SCAN_FARMARK?: boolean }).__NO_SCAN_FARMARK);
  for (const c of stairCands) {
    const why = (globalThis as { __stairTrace?: string[] }).__stairTrace;
    // 「UP・DN・階段」の文字が近くに無いもの（タイル目地・デッキ材など）は階段にしない
    // ただし、中壁をはさんで同じ長さ・同じ間隔の段が 4 本以上ずつ 2 列並ぶもの（折り返しの往復）は、文字が無くても階段（床の目地は途中で切れない）
    if (!markless && !supported.has(c) && !isTwinFlight(c)) {
      why?.push(`${level}F skip(no mark) ${Math.round(c.minX)},${Math.round(c.minY)}`);
      continue;
    }
    // 平屋で階段の文字も無い図面の等間隔線は、玄関・土間収納のタイル目地
    if (hints?.singleStorey && !stairMarks.length) continue;
    {
      const cc = { x: (c.minX + c.maxX) / 2, y: (c.minY + c.maxY) / 2 };
      const rr = roomAt(cc);
      if (rr && OUTDOOR_TYPES.includes(rr.type)) continue;
      // 建物の外（寸法線・図面の余白の等間隔線）は階段にしない
      if (!rr && !outline.some((l) => pointInPolygon(cc, l))) continue;
    }
    // 周囲の壁面まで広げる。
    // 辺の 1/4・3/4 の 2 点から外へ進み、両方が同じくらいの距離で壁に当たるときだけ、そこまで広げる。
    // （以前は辺の中央 1 点で「壁に当たるまで最大 400mm」広げていた。折り返し階段は中央が中壁なので奥へ広がらず、
    //   昇り口の側は壁が無いのでホールへ 400mm はみ出し、階段全体が昇り口側へ半間ほどずれて置かれていた）
    const r = { ...c };
    type Sd = 'n' | 's' | 'e' | 'w';
    const wallAhead = (side: Sd, max: number): number | null => {
      const ds: number[] = [];
      for (const fr of [0.25, 0.75]) {
        let d: number | null = null;
        for (let k = 1; k * res <= max; k++) {
          const p =
            side === 'n'
              ? { x: r.minX + (r.maxX - r.minX) * fr, y: r.minY - k * res }
              : side === 's'
                ? { x: r.minX + (r.maxX - r.minX) * fr, y: r.maxY + k * res }
                : side === 'w'
                  ? { x: r.minX - k * res, y: r.minY + (r.maxY - r.minY) * fr }
                  : { x: r.maxX + k * res, y: r.minY + (r.maxY - r.minY) * fr };
          if (sideState(p) !== FREE) {
            d = (k - 1) * res;
            break;
          }
        }
        if (d == null) return null;
        ds.push(d);
      }
      return Math.abs(ds[0] - ds[1]) <= 160 ? Math.min(ds[0], ds[1]) : null;
    };
    const growBy = (side: Sd, d: number) => {
      if (side === 'n') r.minY -= d;
      else if (side === 's') r.maxY += d;
      else if (side === 'w') r.minX -= d;
      else r.maxX += d;
    };
    // 段の線が隣の造作の中まで引かれていて、列の幅を詰めた辺（detectStairs の trimOverlongRuns）は、造作の前面が階段の縁。壁まで広げない
    // 元の動き（詰めた辺も壁まで広げる）に戻す切り替え: globalThis.__NO_TRIMMED_SIDE_KEEP
    const trimmedSides = new Set((globalThis as { __NO_TRIMMED_SIDE_KEEP?: boolean }).__NO_TRIMMED_SIDE_KEEP ? [] : (c.runs ?? []).map((q) => q.trimmed).filter(Boolean));
    for (const sd of ['e', 'w', 's', 'n'] as const) {
      if (trimmedSides.has(sd)) continue;
      const d = wallAhead(sd, 400);
      // 段の幅（800 以上）が段の線で読めている列の脇の、200 を超えるすき間は、階段と壁の間の床（途中の床へ上がる鉄骨階段など）。
      // 壁まで広げると幅が 2 列ぶんに近づき、折り返しと読んでいた。元に戻す切り替え: globalThis.__NO_SIDE_GAP_KEEP
      if (d != null && d > 200 && c.flights === 1 && !c.mixed && (c.treadLen ?? 0) >= 800 && (c.treadOrient === 'h') === (sd === 'e' || sd === 'w') && !(globalThis as { __NO_SIDE_GAP_KEEP?: boolean }).__NO_SIDE_GAP_KEEP) continue;
      if (d != null && d > 0) growBy(sd, d);
    }
    // 回り段の升（コの字の 3 方回りで、脇の列が 2 段ほどしか無い形）: 1 列だけの候補（奥の列）の両端の先に、壁まで 550〜1,250 の升があり、
    // どちらかの升に斜めの線（回り段の線）があれば、両端の升まで階段。升の先へ続く脇の列（段の線 1〜3 本）のぶん、昇り口の側へも広げる。
    // 脇の列は線が少なくて列にならず、奥の列だけが直階段と読まれていた（事例36: 2 間 × 0.75 間に、左 2 段 → 回り段 → 奥 8 段 → 回り段 → 右 2 段）
    const alongX = c.treadOrient === 'v';
    const sLo: Sd = alongX ? 'w' : 'n';
    const sHi: Sd = alongX ? 'e' : 's';
    // 列の端のすぐ外の細い線（3 升目まで）は通り抜けて、その先の壁までの距離を測る。
    // 列の最初と最後の段の線が、階段の外形の線として壁の升目に入っていることがある（列はその 1 本内側から始まる）
    const gapBeyond = (side: Sd, max: number): { d: number; thin: boolean } | null => {
      const out: { d: number; thin: boolean }[] = [];
      for (const fr of [0.25, 0.75]) {
        const at = (k: number): Vec2 =>
          side === 'n'
            ? { x: r.minX + (r.maxX - r.minX) * fr, y: r.minY - k * res }
            : side === 's'
              ? { x: r.minX + (r.maxX - r.minX) * fr, y: r.maxY + k * res }
              : side === 'w'
                ? { x: r.minX - k * res, y: r.minY + (r.maxY - r.minY) * fr }
                : { x: r.maxX + k * res, y: r.minY + (r.maxY - r.minY) * fr };
        let k = 1;
        while (k <= 3 && sideState(at(k)) !== FREE) k++;
        const thin = k > 1;
        if (sideState(at(k)) !== FREE) {
          out.push({ d: 0, thin: false });
          continue;
        }
        let d: number | null = null;
        for (; k * res <= max; k++) {
          if (sideState(at(k)) !== FREE) {
            d = (k - 1) * res;
            break;
          }
        }
        if (d == null) return null;
        out.push({ d, thin });
      }
      return Math.abs(out[0].d - out[1].d) <= 160 ? { d: Math.min(out[0].d, out[1].d), thin: out[0].thin && out[1].thin } : null;
    };
    // 端だけ曲がる階段: 列の片方の端の升（踊り場か回り段）から、横へ出入りする（parser/stairCorners.ts）
    let endC: EndCorner | null = null;
    const laneOfR = () => (alongX ? r.maxY - r.minY : r.maxX - r.minX);
    let endLane = 0;
    let endWidth = 0;
    const beforeEnd = { minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY };
    if (c.flights === 1 && !c.mixed && c.treadCount >= 4) {
      endC = endCorner({
        r,
        alongX,
        gapLo: gapBeyond(sLo, 1250)?.d ?? null,
        gapHi: gapBeyond(sHi, 1250)?.d ?? null,
        segs: nonWallSegs,
        marks: plan.texts.filter((t) => parseStairMark(t.str) != null),
        wallAt: (p) => sideState(p) !== FREE && sideState(p) !== OUTSIDE,
        numbers: plan.texts.flatMap((t) => { const v = t.str.normalize('NFKC').trim(); return /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 20 ? [{ x: t.x, y: t.y, n: +v }] : []; }),
      });
      if (endC) {
        growBy(endC.end, endC.depth);
        endWidth = laneOfR();
        // 升の外側の縁に沿う細い線（手すり・側板の見付け）で測りが止まったときは、その先の壁まで（段の幅を超えない範囲）
        if (!(globalThis as { __NO_CORNER_LEG?: boolean }).__NO_CORNER_LEG) {
          const more = gapBeyond(endC.end, 250);
          if (more?.thin && more.d > 0 && endC.depth + more.d <= endWidth + 60) growBy(endC.end, more.d);
        }
        if (endC.leg) growBy(endC.out, endC.leg);
        endLane = laneOfR();
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 端の角の升: ${endC.end} +${Math.round(endC.depth)} 横の口=${endC.out} 角=${endC.steps} 段（${endC.by}）${endC.leg ? ` 先の脚 +${Math.round(endC.leg)}` : ''}`);
      }
    }
    if (!endC && c.flights === 1 && !c.mixed && c.treadCount >= 5 && !(globalThis as { __NO_WRAP_STAIR?: boolean }).__NO_WRAP_STAIR) {
      const gLo = gapBeyond(sLo, 1250);
      const gHi = gapBeyond(sHi, 1250);
      if (gLo && gHi && gLo.d >= 550 && gHi.d >= 550) {
        const sq = cornerSquares(r, alongX, gLo.d, gHi.d, nonWallSegs);
        // 升の中（列の幅の中）に UP／DN の文字があり、その升に斜めの線が無いなら、そこは回り段の升ではなく、昇り口・降り口の前の床。
        // 列の端からまっすぐ出入りする階段（折り返しの片方の列だけが読めた図）で、反対の端の回り段の斜めの線を見て
        // 「両端に升のあるコの字」と読み、昇り口の前のホールまで階段にしていた（提案図: 回り段で折り返す階段の 1 階）
        const markInSq = (lo: boolean): boolean => {
          if ((globalThis as { __NO_WRAP_MARK_GUARD?: boolean }).__NO_WRAP_MARK_GUARD) return false;
          const a0 = lo ? (alongX ? r.minX : r.minY) - gLo.d : alongX ? r.maxX : r.maxY;
          const a1 = lo ? (alongX ? r.minX : r.minY) : (alongX ? r.maxX : r.maxY) + gHi.d;
          const c0 = alongX ? r.minY : r.minX;
          const c1 = alongX ? r.maxY : r.maxX;
          return plan.texts.some((t) => {
            if (parseStairMark(t.str) == null) return false;
            const a = alongX ? t.x : t.y;
            const cc = alongX ? t.y : t.x;
            return a > a0 - 50 && a < a1 + 50 && cc > c0 - 100 && cc < c1 + 100;
          });
        };
        const entryFloor = (markInSq(true) && !sq.diagLo) || (markInSq(false) && !sq.diagHi);
        if (entryFloor) (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 回り段の升にしない（升の中に UP／DN の文字・斜めの線なし）`);
        if (sq.diag && !entryFloor) {
          // 列の端の細い線が、段の間隔ちょうどの位置なら、列の最初・最後の段の線（列を 1 本ぶん延ばす）
          const run = c.runs?.[0];
          if (run && c.pitch) {
            const p0 = alongX ? run.minX : run.minY;
            const p1 = alongX ? run.maxX : run.maxY;
            const e0 = alongX ? r.minX : r.minY;
            const e1 = alongX ? r.maxX : r.maxY;
            if (gLo.thin && Math.abs(p0 - e0 - c.pitch) <= 45) {
              if (alongX) run.minX = p0 - c.pitch;
              else run.minY = p0 - c.pitch;
              run.n++;
            }
            if (gHi.thin && Math.abs(e1 - p1 - c.pitch) <= 45) {
              if (alongX) run.maxX = p1 + c.pitch;
              else run.maxY = p1 + c.pitch;
              run.n++;
            }
          }
          growBy(sLo, gLo.d);
          growBy(sHi, gHi.d);
          if (sq.side && sq.sideLen > 0) growBy(sq.side, sq.sideLen);
          (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F grow 回り段の升: ${sLo} +${Math.round(gLo.d)} ${sHi} +${Math.round(gHi.d)}${sq.side ? ` 脇の列 ${sq.side} +${Math.round(sq.sideLen)}` : ''} → r ${Math.round(r.minX)},${Math.round(r.minY)}-${Math.round(r.maxX)},${Math.round(r.maxY)}`);
        }
      }
    }
    // 切断線の先の列: コの字に回る階段の 3 列目は、切断線より上なので段の線が 1〜2 本しか描かれず候補に入らない。
    // 範囲の横に、段の線（その辺に直交する線）が 2 本以上、1.2m 以内の壁まで続いていれば、そこまでが階段
    // （事例01 1st 1 階: 2,730×1,820 の階段が 1,820 角と読まれ、右の 910 が LDK の床になっていた）
    // 段の線の太さ（候補の範囲の中の、段の長さの実線の中央値）。帯の線がこれよりはっきり細ければ、段の線ではなく床の目地
    // （階段の隣のホール・洗面の床の目地が階段の幅を横切っていて、ホールまで階段に入れていた。提案図: 1 間角の回り階段の 2 階が 1.5 間に）
    const treadWeight = ((): number => {
      if ((globalThis as { __NO_BAND_LINE_WEIGHT?: boolean }).__NO_BAND_LINE_WEIGHT) return 0;
      const ws: number[] = [];
      for (const sg of nonWallSegs) {
        if (sg.dashed || sg.source !== 'stroke' || !(sg.width > 0)) continue;
        const L = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
        if (L < 450 || L > 1600) continue;
        if (Math.min(sg.a.x, sg.b.x) < c.minX - 30 || Math.max(sg.a.x, sg.b.x) > c.maxX + 30 || Math.min(sg.a.y, sg.b.y) < c.minY - 30 || Math.max(sg.a.y, sg.b.y) > c.maxY + 30) continue;
        const along = Math.abs(sg.a.y - sg.b.y) < 10 ? 'h' : Math.abs(sg.a.x - sg.b.x) < 10 ? 'v' : null;
        if (along !== c.treadOrient && !c.mixed) continue;
        ws.push(sg.width);
      }
      ws.sort((a, b) => a - b);
      return ws.length >= 3 ? ws[Math.floor(ws.length / 2)] : 0;
    })();
    /** 段の先（side の側）、壁までの帯（奥行 d）が踊り場か: 両脇が壁・列に沿う線が 2〜8 本・部屋の名前なし */
    const deepLandingAhead = (side: Sd, d: number): boolean => {
      const horiz = side === 'e' || side === 'w';
      const s0 = side === 'e' ? r.maxX : side === 'w' ? r.minX - d : side === 's' ? r.maxY : r.minY - d;
      const s1 = s0 + d;
      const lo = horiz ? r.minY : r.minX;
      const hi = horiz ? r.maxY : r.maxX;
      // 両脇の壁: 帯に沿って 5 点、脇へ 350 までに壁の升目があること（4 点以上）
      for (const sign of [-1, 1]) {
        let hit = 0;
        for (let i = 0; i < 5; i++) {
          const a = s0 + ((s1 - s0) * (i + 0.5)) / 5;
          const edge = sign < 0 ? lo : hi;
          let found = false;
          for (let k = 0; k * res <= 350 && !found; k++) {
            const q = horiz ? { x: a, y: edge + sign * k * res } : { x: edge + sign * k * res, y: a };
            if (sideState(q) !== FREE) found = true;
          }
          if (found) hit++;
        }
        if (hit < 4) return false;
      }
      // 列に沿う線（帯の奥行の 8 割以上を通る実線。段の線と同じ太さ）が、階段の幅の中に 2〜8 本
      // 壁のすぐ内側を通る線は、壁の升目に入っていて nonWallSegs に残らない。段の線と同じ太さの線なら、そこからも拾う（壁の面の線は太い）
      const pos = new Set<number>();
      const free = new Set(nonWallSegs);
      for (const sg of plan.segs) {
        if (sg.dashed || sg.source !== 'stroke') continue;
        const sameWeight = treadWeight > 0 && sg.width >= treadWeight * 0.8 && sg.width <= treadWeight * 1.2;
        if (treadWeight > 0 ? !sameWeight : !free.has(sg)) continue;
        const a0 = horiz ? Math.min(sg.a.x, sg.b.x) : Math.min(sg.a.y, sg.b.y);
        const a1 = horiz ? Math.max(sg.a.x, sg.b.x) : Math.max(sg.a.y, sg.b.y);
        const p0 = horiz ? sg.a.y : sg.a.x;
        const p1 = horiz ? sg.b.y : sg.b.x;
        if (Math.abs(p0 - p1) > 10 || p0 < lo - 20 || p0 > hi + 20) continue;
        if (Math.min(a1, s1) - Math.max(a0, s0) < d * 0.8) continue;
        // 帯の手前・先（壁の向こう）まで長く続く線は、階段の線ではない（方眼・床の目地）
        if (a0 < s0 - 2600 || a1 > s1 + 300) continue;
        pos.add(Math.round(p0 / 40));
      }
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 踊り場の候補(${side}) 奥行 ${Math.round(d)} 列に沿う線 ${pos.size} 本`);
      if (pos.size < 2 || pos.size > 8) return false;
      const bx0 = horiz ? s0 : lo;
      const bx1 = horiz ? s1 : hi;
      const by0 = horiz ? lo : s0;
      const by1 = horiz ? hi : s1;
      return !plan.texts.some((t) => t.x > bx0 && t.x < bx1 && t.y > by0 && t.y < by1 && parseStairMark(t.str) == null && !/階段/.test(t.str) && cleanRoomName(t.str) != null && (classifyRoomName(cleanRoomName(t.str)!) != null || parseAreaLabel(t.str) != null));
    };
    for (const sd of ['e', 'w', 's', 'n'] as const) {
      const d = wallAhead(sd, 1200);
      if (d == null || d < 500) continue;
      const horiz = sd === 'e' || sd === 'w';
      // 帯（いまの辺から壁まで）
      const s0 = sd === 'e' ? r.maxX : sd === 'w' ? r.minX - d : sd === 's' ? r.maxY : r.minY - d;
      const s1 = s0 + d;
      const lo = horiz ? r.minY : r.minX;
      const hi = horiz ? r.maxY : r.maxX;
      const pos = new Set<number>();
      for (const sg of nonWallSegs) {
        if (sg.dashed) continue;
        const a0 = horiz ? Math.min(sg.a.x, sg.b.x) : Math.min(sg.a.y, sg.b.y);
        const a1 = horiz ? Math.max(sg.a.x, sg.b.x) : Math.max(sg.a.y, sg.b.y);
        const p0 = horiz ? sg.a.y : sg.a.x;
        const p1 = horiz ? sg.b.y : sg.b.x;
        if (Math.abs(p0 - p1) > 10 || a1 - a0 < 450) continue;
        if (p0 < lo + 100 || p0 > hi - 100) continue;
        if (Math.min(a1, s1) - Math.max(a0, s0) < d * 0.8) continue;
        if (treadWeight > 0 && sg.source === 'stroke' && sg.width > 0 && sg.width < treadWeight * 0.8) continue;
        pos.add(Math.round(p0 / 150));
      }
      if (pos.size < 2) continue;
      // 帯にほかの部屋の名前が無いこと
      const bx0 = horiz ? s0 : lo;
      const bx1 = horiz ? s1 : hi;
      const by0 = horiz ? lo : s0;
      const by1 = horiz ? hi : s1;
      if (plan.texts.some((t) => t.x > bx0 && t.x < bx1 && t.y > by0 && t.y < by1 && parseStairMark(t.str) == null && !/階段/.test(t.str) && cleanRoomName(t.str) != null && (classifyRoomName(cleanRoomName(t.str)!) != null || parseAreaLabel(t.str) != null))) continue;
      growBy(sd, d);
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F grow(${sd}) +${Math.round(d)} 切断線の先の列`);
    }
    // 木の色で塗った階段: 段・回り段・踊り場を、列ごと・升ごとの四角の塗りで描く図がある。候補に重なる塗りから、
    // 手すり壁の幅（130 以内）で接していく同じ仲間の四角（どちらかの辺が段の幅と同じ・もう一方が 600 以上）をたどり、その外接の四角までを階段にする
    // （回り段の升は段の線が等間隔でなく、列の最初・最後の段の線は塗りの縁に重なるので、線だけでは範囲が 1 段〜半間ぶん短く読める）。
    // 奥行 600 未満の塗り（階段の脇の本棚・カウンター）や、段の幅と合わない塗りは仲間にしない。
    // 元の動き（線と壁だけで範囲を決める）に戻す切り替え: globalThis.__NO_STAIR_FILL_RANGE
    let fillTwoCols = false;
    let fillRanged = false;
    // UP・DN の文字がそばに無い候補（「階段」の室名だけ。最上階の着く側の切れ端など）は、塗りのどこまでがこの階段かの手がかりが無いので合わせない
    const fillMarked = plan.texts.some((t) => parseStairMark(t.str) != null && stairMarkReach(r, t) <= STAIR_MARK_RANGE);
    if (fillMarked && plan.joineryFills?.length && (c.treadLen ?? 0) >= 600 && !(globalThis as { __NO_STAIR_FILL_RANGE?: boolean }).__NO_STAIR_FILL_RANGE) {
      const tw = c.treadLen ?? 0;
      const fits = (f: JoineryFill) => {
        const fw = f.maxX - f.minX;
        const fh = f.maxY - f.minY;
        return (Math.abs(fw - tw) <= 90 && fh >= 600) || (Math.abs(fh - tw) <= 90 && fw >= 600);
      };
      // 隣の別の階段（3 階建ての 2 階: 壁 1 枚をはさんで昇る階段と降りる階段が並ぶ）の塗りは仲間にしない
      const others = stairCands.filter((o) => o !== c && (markless || supported.has(o)));
      const ovRect = (a: { minX: number; minY: number; maxX: number; maxY: number }, b: { minX: number; minY: number; maxX: number; maxY: number }) =>
        Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
      const foreign: JoineryFill[] = [];
      const pool = plan.joineryFills.filter(fits).filter((f) => {
        const fa = (f.maxX - f.minX) * (f.maxY - f.minY);
        const mine = ovRect(c, f);
        const theirs = others.some((o) => ovRect(o, f) > Math.max(mine, fa * 0.2));
        if (theirs) foreign.push(f);
        return !theirs;
      });
      const gapOf = (a: { minX: number; minY: number; maxX: number; maxY: number }, b: JoineryFill) => Math.max(0, b.minX - a.maxX, a.minX - b.maxX, b.minY - a.maxY, a.minY - b.maxY);
      const ovArea = (a: { minX: number; minY: number; maxX: number; maxY: number }, b: JoineryFill) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
      const group = pool.filter((f) => ovArea(c, f) >= (f.maxX - f.minX) * (f.maxY - f.minY) * 0.3);
      if (group.length) {
        for (let grew = true; grew; ) {
          grew = false;
          for (const f of pool) {
            if (group.includes(f) || !group.some((g) => gapOf(g, f) <= 130)) continue;
            // 1 つの階段は 2 列まで: 段の幅の向きに 2 列ぶんを超える塗りは、壁 1 枚をはさんだ隣の階段
            if (!c.mixed) {
              const h = c.treadOrient === 'h';
              const lo = Math.min(h ? f.minX : f.minY, ...group.map((g) => (h ? g.minX : g.minY)));
              const hi = Math.max(h ? f.maxX : f.maxY, ...group.map((g) => (h ? g.maxX : g.maxY)));
              if (hi - lo > tw * 2 + 250) continue;
            }
            group.push(f);
            grew = true;
          }
        }
        const fb = { minX: Math.min(...group.map((f) => f.minX)), minY: Math.min(...group.map((f) => f.minY)), maxX: Math.max(...group.map((f) => f.maxX)), maxY: Math.max(...group.map((f) => f.maxY)) };
        // ほかの候補の塗りと同じ列に続いているとき（1 本の列が段の線の切れ目で 2 つの候補に分かれて読めた）は、塗りをどちらの物とも決められないので合わせない
        const sameColumn = foreign.some((f) => group.some((g) => gapOf(g, f) <= 130 && (c.treadOrient === 'h' ? Math.min(g.maxX, f.maxX) - Math.max(g.minX, f.minX) : Math.min(g.maxY, f.maxY) - Math.max(g.minY, f.minY)) >= tw * 0.6));
        // 塗りの集まりが階段の大きさ（どちらの辺も 2 間以内）で、候補がその中にほぼ納まっているときだけ
        if (sameColumn) (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 木の色の塗り: ほかの候補と同じ列なので合わせない`);
        else if (fb.maxX - fb.minX <= 3700 && fb.maxY - fb.minY <= 3700 && c.minX >= fb.minX - 150 && c.maxX <= fb.maxX + 150 && c.minY >= fb.minY - 150 && c.maxY <= fb.maxY + 150) {
          const before = `${Math.round(r.minX)},${Math.round(r.minY)}-${Math.round(r.maxX)},${Math.round(r.maxY)}`;
          // 広げるだけ（線・壁から読めた範囲を、塗りで狭めない）
          // 200mm 未満の差は、塗りが壁の芯まで入っているだけ（階段は壁の面まで）なので動かさない
          if (r.minX - fb.minX >= 200) r.minX = fb.minX;
          if (r.minY - fb.minY >= 200) r.minY = fb.minY;
          if (fb.maxX - r.maxX >= 200) r.maxX = fb.maxX;
          if (fb.maxY - r.maxY >= 200) r.maxY = fb.maxY;
          // 伸ばした辺が壁の中（塗りが壁の芯まで入っている）なら、壁の面まで戻す（160mm まで）
          const inWall = (x0: number, y0: number, x1: number, y1: number) => {
            let wl = 0;
            const N = 9;
            for (let i = 1; i < N; i++) if (sideState({ x: x0 + ((x1 - x0) * i) / N, y: y0 + ((y1 - y0) * i) / N }) !== FREE) wl++;
            return wl >= (N - 1) * 0.6;
          };
          for (let k = 0; k < 8 && r.minX === fb.minX + k * res && inWall(r.minX + res / 2, r.minY + 100, r.minX + res / 2, r.maxY - 100); k++) r.minX += res;
          for (let k = 0; k < 8 && r.maxX === fb.maxX - k * res && inWall(r.maxX - res / 2, r.minY + 100, r.maxX - res / 2, r.maxY - 100); k++) r.maxX -= res;
          for (let k = 0; k < 8 && r.minY === fb.minY + k * res && inWall(r.minX + 100, r.minY + res / 2, r.maxX - 100, r.minY + res / 2); k++) r.minY += res;
          for (let k = 0; k < 8 && r.maxY === fb.maxY - k * res && inWall(r.minX + 100, r.maxY - res / 2, r.maxX - 100, r.maxY - res / 2); k++) r.maxY -= res;
          // 段の線は 1 列ぶんしか読めていなくても、塗りが段の幅の 1.7 倍以上に並んでいれば 2 列（折り返し）
          const acrossNow = c.treadOrient === 'h' ? r.maxX - r.minX : r.maxY - r.minY;
          if (c.flights === 1 && !c.mixed && acrossNow >= tw * 1.7) fillTwoCols = true;
          // 塗りが 2 列ぶん（折り返した先まで）あるときは、塗りの縁が階段の縁。1 列だけの塗りは、その先の踊り場・回り段を今までどおり壁まで探す
          fillRanged = group.length >= 2 && (!!c.mixed || acrossNow >= tw * 1.7);
          (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 木の色の塗り ${group.length} 枚の範囲に合わせた: ${before} → ${Math.round(r.minX)},${Math.round(r.minY)}-${Math.round(r.maxX)},${Math.round(r.maxY)}`);
        }
      }
    }
    // 回り階段の回る部分（段の線が等間隔でない）は候補に入らない。階段・吹抜（下階の階段の上）と読めた小さな区画に
    // 候補が 4 割以上重なっていれば、その区画いっぱいまでを階段にする（事例08 2 階: 上 910mm の回り段が欠けていた）
    for (const rm of rooms) {
      if (rm.type !== 'stairs' && !(rm.type === 'void' && level > 1)) continue;
      if (rm.area > 5.5) continue;
      const bx = bboxOf(rm.polygon);
      const ix = Math.min(r.maxX, bx.maxX) - Math.max(r.minX, bx.minX);
      const iy = Math.min(r.maxY, bx.maxY) - Math.max(r.minY, bx.minY);
      if (ix <= 0 || iy <= 0 || (ix * iy) / Math.max(1, (bx.maxX - bx.minX) * (bx.maxY - bx.minY)) < 0.4) continue;
      const half = 60;
      // 折り返し階段の UP・DN の文字は、昇り口・降り口の手前（階段の外）に書かれる。文字のある帯は階段の前の踊り場・ホールなので、
      // そちらへは広げない（事例02 2 階: 降り口の前の踊り場 910 mm が階段の区画に入り、階段が 3,640 に伸びて降り口が外壁側になっていた）。
      // 文字が階段の真正面（階段の幅の中）にあり、その帯の中を通る線（回り段の線）が無いときだけ。
      // 直階段も同じ: 上がり切った先の踊り場（その階の床）は階段ではない。含めて読むと、上下階の範囲合わせで下の階の階段まで
      // 踊り場の奥行ぶん伸び、突き当たりの壁の向こうへ出る（事例04 4 階の塔屋: 屋上へ出る戸の前の踊り場 0.9m を含めていて、
      // 2〜3 階の階段が突き当たりの壁を越えて棚・クローゼットの中まで、1 階は車庫の中まで伸びていた）
      const markIn = (x0: number, y0: number, x1: number, y1: number) => {
        if (c.flights < 2 && (globalThis as { __NO_STRAIGHT_LANDING?: boolean }).__NO_STRAIGHT_LANDING) return false;
        if (!plan.texts.some((t) => parseStairMark(t.str) != null && t.x > x0 && t.x < x1 && t.y > y0 && t.y < y1)) return false;
        // 帯の中を通る線（中点が帯の縁から 120mm 以上内側）。帯の縁の線（最後の段の線・壁の面・隣の吹抜の縁）は数えない
        const inS = (q: Vec2) => q.x > x0 - 50 && q.x < x1 + 50 && q.y > y0 - 50 && q.y < y1 + 50;
        let lines = 0;
        for (const sg of plan.segs) {
          if (sg.dashed || sg.source !== 'stroke' || !inS(sg.a) || !inS(sg.b)) continue;
          if (Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) < 300) continue;
          const mx = (sg.a.x + sg.b.x) / 2;
          const my = (sg.a.y + sg.b.y) / 2;
          if (mx > x0 + 120 && mx < x1 - 120 && my > y0 + 120 && my < y1 - 120) lines++;
        }
        return lines < 2;
      };
      const { minX: sx0, minY: sy0, maxX: sx1, maxY: sy1 } = r;
      if (bx.minX + half < r.minX && !markIn(bx.minX, sy0, sx0, sy1)) r.minX = bx.minX + half;
      if (bx.minY + half < r.minY && !markIn(sx0, bx.minY, sx1, sy0)) r.minY = bx.minY + half;
      if (bx.maxX - half > r.maxX && !markIn(sx1, sy0, bx.maxX, sy1)) r.maxX = bx.maxX - half;
      if (bx.maxY - half > r.maxY && !markIn(sx0, sy1, sx1, bx.maxY)) r.maxY = bx.maxY - half;
    }
    // 昇り口 = 壁の少ない辺
    const sideWallRatio = (side: 'n' | 's' | 'e' | 'w') => {
      let wall = 0;
      let n = 0;
      const N = 12;
      for (let i = 1; i < N; i++) {
        const f = i / N;
        let p: Vec2;
        if (side === 'n') p = { x: r.minX + (r.maxX - r.minX) * f, y: r.minY - res * 4 };
        else if (side === 's') p = { x: r.minX + (r.maxX - r.minX) * f, y: r.maxY + res * 4 };
        else if (side === 'w') p = { x: r.minX - res * 4, y: r.minY + (r.maxY - r.minY) * f };
        else p = { x: r.maxX + res * 4, y: r.minY + (r.maxY - r.minY) * f };
        n++;
        if (sideState(p) !== FREE) wall++;
      }
      return wall / n;
    };
    const sides = (['n', 's', 'e', 'w'] as const).map((s) => ({ s, r: sideWallRatio(s) })).sort((a, b) => a.r - b.r);
    const w = r.maxX - r.minX;
    const h = r.maxY - r.minY;
    // 1 列の段の線が階段の幅いっぱいに通っていれば、正方形に近くても直階段（幅の広い数段の階段）
    // （幅 1.6m 以上で奥行も 1.5m を超えるものは、2 列の段の線がそろって 1 本につながった折り返し階段）
    const across = c.treadOrient === 'h' ? w : h;
    const runLen = c.treadOrient === 'h' ? c.maxY - c.minY : c.maxX - c.minX;
    // 左右の列にそれぞれ歩行線があれば、段の線が中央でつながって見えても折り返し階段（サンプル図面）
    const fullWidth = c.flights === 1 && !c.mixed && c.walk !== 'columns' && (c.treadLen ?? 0) >= across * 0.8 && !((c.treadLen ?? 0) >= 1600 && runLen > 1500);
    // 左右の列にそれぞれ歩行線（矢印）がある＝昇る列と降りる列が並ぶ折り返し階段。範囲が短く読めて縦横比が 1.5 を超えても折り返し
    // （サンプル住宅: 段の線の範囲だけが範囲になり 1,820×1,047 → 直階段と読んで踏面 81mm の重大警告になっていた）
    const kind: Stair['kind'] = !fullWidth && (c.flights >= 2 || fillTwoCols || c.walk === 'columns' || Math.max(w, h) / Math.min(w, h) < 1.5) ? 'u' : 'straight';
    // 階段のそばの UP／DN の文字（矢印の始点の横。昇り口の 1 段手前に置かれるので矩形から 900mm まで見る）
    const nearMark = (dir: 'up' | 'down') =>
      plan.texts
        .filter((t) => parseStairMark(t.str) === dir)
        .map((t) => ({ t, d: stairMarkDist(r, t) }))
        // かね折れ階段の文字は角の斜め先に来る（事例36: 横 508・縦 770）ので、縦・横の離れで見る
        .filter((q) => stairMarkReach(r, q.t) <= STAIR_MARK_RANGE)
        .sort((a, b) => a.d - b.d)[0]?.t ?? null;
    const upMark = nearMark('up');
    const dnMark = nearMark('down');
    const hasDn = !!dnMark;
    // UP と DN の両方がある階段（3 階建ての 2 階・上階の図に下階の UP が写っている）は「昇る階段」として読み、
    // 最上階だけ後で降り口に直す（finishTopFloorStairs）。以前は DN の文字が 300mm 以内に無いと最上階でも UP になっていた。
    // 昇りと降りが隣り合う別々の階段（3 階建ての 2 階）は、隣の階段の文字も 900mm 以内に入るので、近いほうの文字で決める
    const goesUp = upMark && dnMark ? stairMarkDist(r, upMark) <= stairMarkDist(r, dnMark) + 100 : !!upMark || !hasDn;
    const upSide = upMark ? stairSideOf(r, upMark) : null;
    const dnSide = dnMark ? stairSideOf(r, dnMark) : null;
    // 文字が無ければ矢印（軸と矢じり）から
    const arrowTail = !upMark && !dnMark ? stairEntryFromArrow(r, nonWallSegs, []) : null;
    // 昇り口: UP の文字の側（降りる階段は DN の文字の側）。読めなければ矢印、それも無ければ壁の少ない辺
    const arrowSide = goesUp ? (upSide ?? arrowTail) : (dnSide ?? arrowTail);
    // 段の向きがそろっている階段は、昇り口は段の並ぶ向きの両端のどちらか（段が横線なら上か下）。
    // UP の文字は昇り口の横（階段の脇）に置かれることもあり、いちばん近い辺が側面になることがある
    const onAxis = (sd: Sd | null): boolean => !sd || !!c.mixed || (c.treadOrient === 'h' ? sd === 'n' || sd === 's' : sd === 'e' || sd === 'w');
    const toAxis = (sd: Sd | null, mark: Vec2 | null): Sd | null => {
      if (!sd || onAxis(sd) || !mark) return sd;
      if (c.treadOrient === 'h') return mark.y < (r.minY + r.maxY) / 2 ? 'n' : 's';
      return mark.x < (r.minX + r.maxX) / 2 ? 'w' : 'e';
    };
    // 矢印が無いときは、壁が少なく、かつホール・LDK など人の通る部屋に面した辺（階段は通路から上がる）
    const sideRoom = (side: 'n' | 's' | 'e' | 'w') => {
      const cx = (r.minX + r.maxX) / 2;
      const cy = (r.minY + r.maxY) / 2;
      const p = side === 'n' ? { x: cx, y: r.minY - 500 } : side === 's' ? { x: cx, y: r.maxY + 500 } : side === 'w' ? { x: r.minX - 500, y: cy } : { x: r.maxX + 500, y: cy };
      return roomAt(p);
    };
    const bySense = (['n', 's', 'e', 'w'] as const)
      .map((sd) => ({ s: sd, score: sideWallRatio(sd) - (isCirculation(sideRoom(sd)?.type) ? 0.35 : 0) }))
      .sort((a, b) => a.score - b.score);
    const mark = goesUp ? upMark : dnMark;
    const markSide = toAxis(arrowSide, mark);
    const senseAxis = bySense.filter((q) => onAxis(q.s));
    // その辺の壁に戸・開口があるか（階段の入口の戸。内外の判定用の升目では戸も壁として塗ってあるので、壁の割合だけでは入口が「壁」に見える）
    const sideHasDoor = (sd: Sd): boolean =>
      openings.some((o) => {
        if (o.kind === 'window') return false;
        const ow = outWalls.find((x) => x.id === o.wallId);
        if (!ow) return false;
        const oL = Math.hypot(ow.b.x - ow.a.x, ow.b.y - ow.a.y) || 1;
        const oc = { x: ow.a.x + ((ow.b.x - ow.a.x) / oL) * ((o.t0 + o.t1) / 2), y: ow.a.y + ((ow.b.y - ow.a.y) / oL) * ((o.t0 + o.t1) / 2) };
        const horiz = sd === 'n' || sd === 's';
        const line = sd === 'n' ? r.minY : sd === 's' ? r.maxY : sd === 'w' ? r.minX : r.maxX;
        const along = horiz ? oc.x : oc.y;
        return Math.abs((horiz ? oc.y : oc.x) - line) <= 350 && along > (horiz ? r.minX : r.minY) - 100 && along < (horiz ? r.maxX : r.maxY) + 100;
      });
    let entry: Stair['entry'] = markSide && (sideWallRatio(markSide) < 0.9 || sideHasDoor(markSide)) ? markSide : (senseAxis[0] ?? bySense[0]).s;
    let kindOut: Stair['kind'] = kind;
    let turn: Stair['turn'] | undefined;
    void sides;
    // かね折れ階段: UP の文字が段の並びの「横」にあって端に寄り、その端の側（段の並ぶ向き）が壁。
    // 最初の 2〜3 段が直角に付き、角で曲がって長い列を昇る（事例36 1 階: 西の端から北へ上がり、東へ曲がる）
    const rawSide = goesUp ? upSide : dnSide;
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F cand ${Math.round(c.minX)},${Math.round(c.minY)}-${Math.round(c.maxX)},${Math.round(c.maxY)} r ${Math.round(r.minX)},${Math.round(r.minY)}-${Math.round(r.maxX)},${Math.round(r.maxY)} orient=${c.treadOrient} flights=${c.flights} mixed=${!!c.mixed} up=${upMark ? `${Math.round(upMark.x)},${Math.round(upMark.y)}` : '-'} dn=${dnMark ? `${Math.round(dnMark.x)},${Math.round(dnMark.y)}` : '-'} goesUp=${goesUp} rawSide=${rawSide} markSide=${markSide} wall(raw)=${rawSide ? sideWallRatio(rawSide).toFixed(2) : '-'} entry=${entry}`);
    // （文字が範囲の内側にあるとき＝範囲を階段室いっぱいに広げたときは、一番近い辺が側面になるだけなので見ない: 事例08 2 階・事例04 4 階）
    // このあと隣の列まで範囲が広がった（隣にも段の線がある）なら、端の升は折り返しの回り段の、手前の半分。列だけの読みに戻して、上の階の図の折り返しに合わせる
    if (endC && laneOfR() - endLane > 300) {
      endC = null;
      Object.assign(r, beforeEnd);
    }
    if (endC) {
      const cm = cornerMouth(endC, markSide ?? entry);
      kindOut = 'l';
      entry = cm.entry;
      turn = cm.turn;
    } else if (mark && rawSide && !c.mixed && !onAxis(rawSide) && stairMarkDist(r, mark) > 50) {
      const horiz = c.treadOrient === 'v';
      const lo = horiz ? r.minX : r.minY;
      const hi = horiz ? r.maxX : r.maxY;
      const pos = horiz ? mark.x : mark.y;
      const nearLo = pos - lo <= (hi - lo) * 0.35;
      const nearHi = hi - pos <= (hi - lo) * 0.35;
      const endSide: Sd = horiz ? (nearLo ? 'w' : 'e') : nearLo ? 'n' : 's';
      // その端の先（最初の数段の幅ぶん。1.2m まで）に壁があること。あれば、そこまでが階段
      const dEnd = hi - lo >= 1800 && (nearLo || nearHi) ? wallAhead(endSide, 1200) : null;
      if (dEnd != null) {
        growBy(endSide, dEnd);
        const farDir = horiz ? { x: nearLo ? 1 : -1, y: 0 } : { x: 0, y: nearLo ? 1 : -1 };
        // 昇る人から見た右向き（core/stairs.ts の stairFrame と同じ）
        const right = rawSide === 'n' ? { x: -1, y: 0 } : rawSide === 's' ? { x: 1, y: 0 } : rawSide === 'w' ? { x: 0, y: 1 } : { x: 0, y: -1 };
        kindOut = 'l';
        entry = rawSide;
        turn = farDir.x * right.x + farDir.y * right.y > 0 ? 'right' : 'left';
        // 最初の数段のぶん、文字の側へ範囲を伸ばす
        growBy(rawSide, Math.max(0, Math.min(800, stairMarkDist(r, mark) - 100)));
      }
    }
    // 階段の「奥」（踊り場・回り段。段の線が等間隔でないので候補に入らない）: 昇り口の反対側で、
    // 300〜1,200mm 先に壁があればそこまでを階段にする（事例08 1 階: 奥の 857mm が欠けていた）
    // 木の色の塗りで範囲が決まった階段は、塗りの縁が階段の縁（その先の壁までは別の部屋・階段下の収納）
    if (kindOut === 'u' && !c.mixed && onAxis(entry) && !fillRanged) {
      const far: Sd = entry === 'n' ? 's' : entry === 's' ? 'n' : entry === 'e' ? 'w' : 'e';
      const d = wallAhead(far, 1200);
      if (d != null && d >= 300) growBy(far, d);
      // 奥行のある踊り場: 2 列の段の先、壁まで 1.2〜2.3m の区画が、両脇も壁で、階段の外形の線（列に沿う線。ささら・手すりの線が
      // 段の先から奥の壁まで回り込む）が 2 本以上通っていれば、そこまでが階段（踊り場）。部屋の名前がある区画は踊り場にしない。
      // 以前は段の線の並ぶ所だけが階段になり、踊り場のぶん短い範囲に全部の段を詰めていた
      // （提案図: 6 段 × 2 列＋1 間角の踊り場の階段が 1,365 × 1,820 と読め、踏面 117mm の重大警告になっていた）
      else if (d == null && c.flights >= 2 && !(globalThis as { __NO_DEEP_LANDING?: boolean }).__NO_DEEP_LANDING) {
        const dd = wallAhead(far, 2300);
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 奥の壁まで ${dd == null ? '-' : Math.round(dd)}`);
        if (dd != null && dd >= 1150 && deepLandingAhead(far, dd)) {
          growBy(far, dd);
          (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F grow(${far}) +${Math.round(dd)} 奥行のある踊り場`);
        }
      }
    }
    // コの字階段（3 方回り）: 奥の辺に沿う列の両端に、角の升（踊り場か回り段）が 1 つずつ残る形。
    // 以前は「折り返し（幅を 2 等分した 2 列＋中央の腰壁）」と読み、1.5 間幅の階段が幅 1,365 の段 2 列（踏面 150 台）になっていた。
    // 図面は、幅 910 の列が 左 → 角 → 奥 → 角 → 右 と 3 方の壁沿いに回る（事例01）。
    // 奥行が列の幅しか無い形（壁沿いの長い列の両端の角で、直角に出入りする: 事例37）は、UP／DN の文字が奥の辺の反対側にあるときだけ
    let midRun: number | undefined;
    let cornerSteps: Stair['cornerSteps'] = endC?.steps;
    let wideSteps: number | undefined;
    let wideShape: Stair['wideShape'];
    let guardRail: Stair['rail'];
    if (!endC && !(globalThis as { __NO_WRAP_STAIR?: boolean }).__NO_WRAP_STAIR) {
      const ws = wrapShape(c.runs ?? [], r, nonWallSegs);
      const opp: Record<Sd, Sd> = { n: 's', s: 'n', e: 'w', w: 'e' };
      const markNow = goesUp ? upMark : dnMark;
      const markSideRaw = goesUp ? upSide : dnSide;
      let back: Sd | null = ws ? ws.back : null;
      if (ws?.flat) {
        // 奥の辺は図形からは決まらない（列が範囲の奥行いっぱい）: 文字のある側が出入り口、その反対が奥
        const alongX = ws.back === 'n' || ws.back === 's';
        const perp = markSideRaw != null && (alongX ? markSideRaw === 'n' || markSideRaw === 's' : markSideRaw === 'e' || markSideRaw === 'w');
        back = perp && markNow && stairMarkDist(r, markNow) > 50 ? opp[markSideRaw!] : null;
      }
      if (ws && back) {
        const alongX = back === 'n' || back === 's';
        // 最初の列・角のある端: 脇の列が見えていれば、昇る階段（下の階の図）はそこが最初、降りる階段（上の階の図）はそこが最後。
        // 見えなければ文字に近い端（昇る階段は最初、降りる階段は最後）
        let loFirst = true;
        if (ws.sideEnd) loFirst = goesUp ? ws.sideEnd === 'lo' : ws.sideEnd !== 'lo';
        else if (markNow) {
          const nearLo = (alongX ? markNow.x : markNow.y) < (alongX ? (r.minX + r.maxX) / 2 : (r.minY + r.maxY) / 2);
          loFirst = goesUp ? nearLo : !nearLo;
        }
        kindOut = 'uOpen';
        entry = opp[back];
        // 昇る人から見て右に回る = 最初の列は左（core/stairs.ts の stairFrame: 昇り口が南・西なら座標の小さい側が左）
        turn = loFirst === (entry === 's' || entry === 'w') ? 'right' : 'left';
        midRun = Math.round(ws.mid);
        if (ws.cornerSteps > 1) cornerSteps = ws.cornerSteps;
        // 昇り口の広い段（ひな壇）は、昇る階段の図（下の階）にだけ描かれる。上の階の同じ階段へは finishWrapStairs が写す
        // 吹抜を囲む腰壁: 奥の列の吹抜側に、列に沿う細い壁の帯（厚み 60〜180。二重線で描かれた腰壁）が、列の長さの 7 割以上続く。
        // 二重線は壁の升目に入っていて線としては残っていないことが多いので、升目でも見る。細い手すり（アイアン・ガラス）は帯にならない
        if (!ws.flat) {
          const alongRun = back === 'n' || back === 's';
          const P = (c.runs ?? []).filter((q) => q.n >= 4 && (alongRun ? q.orient === 'v' : q.orient === 'h')).sort((p, q) => q.n - p.n)[0];
          let band = ws.guardWall;
          if (P && !band) {
            const big = (alongRun ? P.maxY - P.minY : P.maxX - P.minX) > 1100 && !!P.core;
            const lo = big ? P.core![0] : alongRun ? P.minY : P.minX;
            const hi = big ? P.core![1] : alongRun ? P.maxY : P.maxX;
            const sign = back === 'n' || back === 'w' ? 1 : -1;
            const edge = sign > 0 ? hi : lo;
            const a0 = alongRun ? P.minX : P.minY;
            const a1 = alongRun ? P.maxX : P.maxY;
            let hits = 0;
            const N = 12;
            for (let i = 0; i < N; i++) {
              const a = a0 + ((a1 - a0) * (i + 0.5)) / N;
              let start = -1;
              let thick = 0;
              for (let d = 0; d <= 460; d += res) {
                const q = alongRun ? { x: a, y: edge + sign * d } : { x: edge + sign * d, y: a };
                const wall = sideState(q) !== FREE;
                if (wall && start < 0) start = d;
                if (start >= 0) {
                  if (!wall) break;
                  thick += res;
                }
              }
              if (start >= 0 && start <= 280 && thick >= 60 && thick <= 180) hits++;
            }
            band = hits >= N * 0.7;
          }
          if (band) guardRail = 'wall';
        }
        const wd = ws.wide[loFirst ? 'lo' : 'hi'];
        if (goesUp && wd.n >= 2) {
          wideSteps = wd.n;
          if (wd.shape === 'corner') wideShape = 'corner';
        }
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F コの字（3 方回り）: 奥=${back} 奥の列=${midRun} 列の幅≒${ws.fw} 脇の列=${ws.sideEnd ?? '-'} 角=${ws.cornerSteps} 段 昇り口=${entry} 回り=${turn}${ws.flat ? '（脇の列なし）' : ''}${wideSteps ? ` 広い段=${wideSteps}${wideShape === 'corner' ? '（角から 2 方向）' : ''}` : ''}${guardRail ? ' 吹抜側=腰壁' : ''}`);
      }
    }
    // かね折れ（直角に向き合う 2 列だけ）: 文字のある列の端から入り、角の升でもう 1 列のほうへ曲がる
    let unsureMouth = !upMark && !dnMark && !arrowTail && !endC;
    let flightWidth: number | undefined = endC ? Math.round(endWidth) : undefined;
    if (kindOut !== 'l' && kindOut !== 'uOpen') {
      const cfMark = goesUp ? upMark : dnMark;
      const cf = cornerFlight(c.runs ?? [], cfMark, (a, b) => (arrowTail === a || arrowTail === b ? arrowTail : (bySense.find((q) => q.s === a || q.s === b)?.s ?? a)));
      if (cf) {
        if (!cfMark) {
          // 文字の無い図: 列の先の 1 段と、角の升の回り段を線から読む（parser/cornerFlights.ts）
          const grow = legEnds([cf.V, cf.H], cf.ends, nonWallSegs);
          cf.ends.forEach((sd, k) => {
            const edge = k === 0 ? (sd === 's' ? cf.V.maxY - r.maxY : r.minY - cf.V.minY) : sd === 'e' ? cf.H.maxX - r.maxX : r.minX - cf.H.minX;
            if (grow[k] + edge > 0) growBy(sd, grow[k] + edge);
          });
          const steps = cornerDiagonals(cf.V, cf.H, nonWallSegs);
          if (steps > 1) cornerSteps = steps;
          unsureMouth = arrowTail !== cf.entry;
        }
        kindOut = 'l';
        entry = cf.entry;
        turn = cf.turn;
        flightWidth = cf.flightWidth;
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F かね折れの 2 列: 昇り口=${entry} 回り=${turn} 列の幅=${flightWidth}`);
      }
    }
    // 折り返し階段の最初の列（昇り始める列）: UP の文字は昇り始める列の前、DN の文字は昇り切る列（降り始める列）の前に書かれる。
    // 文字が昇り口の辺にあり、幅のどちらかの列にはっきり寄っていれば、その列から回る向きを決める。
    // 以前は読まずに「左に折り返す」と決めていて、昇り始めの 1 段目が壁の前・手すりの裏になる階段があった
    if (kindOut === 'u' && turn == null && onAxis(entry) && !(globalThis as { __NO_UTURN_MARK_LANE?: boolean }).__NO_UTURN_MARK_LANE) {
      const first = uTurnFirstLane(r, entry, goesUp, upMark, dnMark);
      if (first != null) {
        turn = uTurnOf(r, entry, first);
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 折り返しの最初の列: 文字の位置から ${turn === 'left' ? '左' : '右'}へ折り返す`);
      }
    }
    // 「14段」などの段数注記（階段の近く）
    const stepNote = plan.texts
      .map((t) => ({ n: parseStepCount(t.str), d: Math.hypot(Math.max(0, r.minX - t.x, t.x - r.maxX), Math.max(0, r.minY - t.y, t.y - r.maxY)) }))
      .filter((q) => q.n != null && q.d <= 1200)
      .sort((a, b) => a.d - b.d)[0];
    const stair: Stair = {
      id: `F${level}-S${stairs.length + 1}`,
      minX: r.minX,
      minY: r.minY,
      maxX: r.maxX,
      maxY: r.maxY,
      kind: kindOut,
      ...(turn ? { turn } : {}),
      entry,
      goesUp,
      ...(stepNote ? { steps: stepNote.n! } : {}),
      ...(c.pitch ? { treadPitch: Math.round(c.pitch * 10) / 10 } : {}),
      ...(flightWidth ? { flightWidth } : {}),
      ...(midRun ? { midRun } : {}),
      ...(cornerSteps ? { cornerSteps } : {}),
      ...(wideSteps ? { wideSteps } : {}),
      ...(wideShape ? { wideShape } : {}),
      ...(guardRail ? { rail: guardRail } : {}),
    };
    stairMarkSides.set(stair, { up: upSide, down: dnSide, arrowTail, downPos: dnMark ? { x: dnMark.x, y: dnMark.y } : null });
    stairEvidence.set(stair, { treads: c.treadCount, flights: c.flights, mixed: !!c.mixed });
    noteLeg(stair, endC);
    if (unsureMouth) unsureMouths.add(stair);
    stairs.push(stair);
  }
  dedupeStairs(stairs, level);
  // 段の番号（1・2・3…）のある図面: 線で読めない・短く読めた階段を、番号の並びから読む（stepNumbers.ts）
  {
    const markAt = (k: 'up' | 'down') => plan.texts.filter((t) => parseStairMark(t.str) === k).map((t) => ({ x: t.x, y: t.y }));
    const numbered = mergeNumberedStairs(stairs, readNumberedStairs(plan.texts, plan.segs, (p) => sideState(p) === WALL), level, { up: markAt('up'), down: markAt('down') }, (p) => outline.some((l) => pointInPolygon(p, l)));
    for (const st of numbered) {
      stairMarkSides.set(st, { up: st.goesUp ? st.entry : null, down: st.goesUp ? null : st.entry, arrowTail: null, downPos: null });
      stairEvidence.set(st, { treads: 6, flights: st.kind === 'straight' ? 1 : 2, mixed: st.kind === 'l' });
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 段の番号から: ${st.kind} ${Math.round(st.minX)},${Math.round(st.minY)}-${Math.round(st.maxX)},${Math.round(st.maxY)} 昇り口=${st.entry}`);
    }
  }
  // 回り段の線（内側の角から開く 2 本の斜めの線）から、落ちた角の升・切断線の手前だけの階段を読む（winderStairs.ts）
  if (readingOn('winderStairs') && !plan.scan && !plan.loose) {
    const tr = (globalThis as { __stairTrace?: string[] }).__stairTrace;
    const winders = findWinders(plan.segs, (p) => sideState(p) === WALL);
    for (const w of winders) tr?.push(`${level}F 回り段 角 ${Math.round(w.p.x)},${Math.round(w.p.y)} 升 ${Math.round(w.cell.minX)},${Math.round(w.cell.minY)}-${Math.round(w.cell.maxX)},${Math.round(w.cell.maxY)} 列 縦 ${Math.round(w.lanes.y.len)}（${w.lanes.y.n}） 横 ${Math.round(w.lanes.x.len)}（${w.lanes.x.n}）`);
    for (const s of growByWinders(stairs, winders)) tr?.push(`${level}F 回り段の升を足した: ${s.kind} 昇り口=${s.entry} 回り=${s.turn} ${Math.round(s.minX)},${Math.round(s.minY)}-${Math.round(s.maxX)},${Math.round(s.maxY)}`);
    const at = (k: 'up' | 'down') => plan.texts.filter((t) => parseStairMark(t.str) === k);
    for (const s of stairsFromWinders(stairs, winders, level, { up: at('up'), down: at('down') })) {
      stairs.push(s);
      stairMarkSides.set(s, { up: s.goesUp ? s.entry : null, down: s.goesUp ? null : s.entry, arrowTail: null, downPos: null });
      stairEvidence.set(s, { treads: 5, flights: 2, mixed: true });
      tr?.push(`${level}F 回り段から階段: 昇り口=${s.entry} 回り=${s.turn} ${Math.round(s.minX)},${Math.round(s.minY)}-${Math.round(s.maxX)},${Math.round(s.maxY)}`);
      warnings.push(`${level}階: 回り段の線から階段を読みました（図面に見えている段だけなので、範囲を確かめてください）`);
    }
  }
  // 階段の中の壁（折り返しの中壁・手すり壁）にある「引戸・開口」は建具ではない。
  // 手すり壁は細い二重線で描かれ、全長が引戸として読まれて階段と吹抜を戸でつないでいた（事例08 2 階の S2625）
  for (let i = openings.length - 1; i >= 0; i--) {
    const o = openings[i];
    // 開き戸（円弧の記号がある）は根拠が強いので残す
    if (o.kind !== 'sliding' && o.kind !== 'open') continue;
    const w = outWalls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const c = { x: w.a.x + ux * ((o.t0 + o.t1) / 2), y: w.a.y + uy * ((o.t0 + o.t1) / 2) };
    const off = w.thickness / 2 + 250;
    const inStairRect = (p: Vec2) => stairs.some((st) => p.x > st.minX && p.x < st.maxX && p.y > st.minY && p.y < st.maxY);
    if (inStairRect({ x: c.x - uy * off, y: c.y + ux * off }) && inStairRect({ x: c.x + uy * off, y: c.y - ux * off })) openings.splice(i, 1);
  }
  dropMouthSliders(outWalls, openings, stairs, opMarksAt);
  // 階段の部屋ラベルを補正（階段が大部分を占める部屋）
  for (const st of stairs) {
    const c = { x: (st.minX + st.maxX) / 2, y: (st.minY + st.maxY) / 2 };
    const r = roomAt(c);
    if (r && r.type === 'other') {
      r.type = 'stairs';
      r.name = '階段';
    }
  }

  // 室名の無い区画（「室」のまま残ったもの）で、戸・引戸・開口で 3 つ以上の部屋とつながるものは通路（ホール）。
  // 洗面の通路のように室名の書かれていない廊下は、隣の部屋の種類だけでは決められない（事例07 1 階: トイレ・FC・脱衣室・物入の戸が集まる所）
  {
    const linked = new Map<Room, Set<Room>>();
    for (const o of openings) {
      if (o.kind === 'window' || o.kind === 'shutter') continue;
      const w = outWalls.find((x) => x.id === o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const c = { x: w.a.x + ux * ((o.t0 + o.t1) / 2), y: w.a.y + uy * ((o.t0 + o.t1) / 2) };
      const off = w.thickness / 2 + 150;
      const ra = roomAt({ x: c.x - uy * off, y: c.y + ux * off });
      const rb = roomAt({ x: c.x + uy * off, y: c.y - ux * off });
      if (!ra || !rb || ra === rb) continue;
      (linked.get(ra) ?? linked.set(ra, new Set()).get(ra)!).add(rb);
      (linked.get(rb) ?? linked.set(rb, new Set()).get(rb)!).add(ra);
    }
    for (const idx of autoNamed) {
      const rm = rooms[idx];
      if (rm.name !== '室' || rm.inferred || rm.area > 16) continue;
      const others = [...(linked.get(rm) ?? [])];
      if (others.length < 3) continue;
      rm.name = 'ホール';
      rm.type = 'hall';
      rm.inferred = true;
    }
  }

  // ---- LDK・ホール・パントリーと一続きに読めた階段を、「階段」という別の区画に分ける ----
  // リビング階段・ホールから上がる階段は昇り口に壁も戸も無く、壁で囲まれた範囲としては隣の部屋と一続きになる。
  // そのままだと「ＬＤＫ・階段 26.6 帖（図面は 22.8 帖）」のように帖数が合わず、床の拾いにも階段の分が入る
  // 階段の範囲は上の階の図と突き合わせて初めて決まることがある（1 階の図は切断線の先が描かれない: 事例36）ので、
  // ここでは分けずに、上下階で階段の範囲をそろえた後（splitStairRooms）に実行する
  const splitStairs = (stairsNow: Stair[]) => {
    if (plan.scan || plan.loose || (globalThis as { __NO_STAIR_ROOMS?: boolean }).__NO_STAIR_ROOMS) return;
    const trace = (globalThis as { __stairTrace?: string[] }).__stairTrace;
    const uniqStr = (xs: string[]) => [...new Set(xs)];
    /** 区画の中の点（名前を置く位置）: 升の重心にいちばん近い升 */
    const insidePoint = (l: number): Vec2 | null => {
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let i = 0; i < labels.length; i++)
        if (labels[i] === l) {
          sx += i % grid.w;
          sy += (i / grid.w) | 0;
          n++;
        }
      if (!n) return null;
      const gx = sx / n;
      const gy = sy / n;
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < labels.length; i++)
        if (labels[i] === l) {
          const d = (i % grid.w - gx) ** 2 + (((i / grid.w) | 0) - gy) ** 2;
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      return grid.centerOf(best % grid.w, (best / grid.w) | 0);
    };
    /** 分けた階段の範囲の升（残りの部屋の輪郭を、ここへは広げない） */
    const carvedBox = new Uint8Array(grid.w * grid.h);
    /**
     * 階段の範囲の中の壁の升（折り返しの中壁・手すり・段の線を壁と読んだもの）は階段の一部。
     * ほかの部屋・屋外との間の壁（8 升 = 160mm 以内に own 以外の区画がある）は入れない。範囲の升を carvedBox にも記す
     */
    const stairInnerOf = (st: Stair, own: Set<number>, keepOut: ReturnType<typeof openQuarterOf> = null): Uint8Array => {
      const stairInner = new Uint8Array(grid.w * grid.h);
      const [x0, y0] = grid.cellOf({ x: st.minX + res / 2, y: st.minY + res / 2 });
      const [x1, y1] = grid.cellOf({ x: st.maxX - res / 2, y: st.maxY - res / 2 });
      for (let y = Math.max(0, y0); y <= Math.min(grid.h - 1, y1); y++)
        for (let x = Math.max(0, x0); x <= Math.min(grid.w - 1, x1); x++) {
          const i = y * grid.w + x;
          if (keepOut) {
            const c = grid.centerOf(x, y);
            if (c.x > keepOut.minX && c.x < keepOut.maxX && c.y > keepOut.minY && c.y < keepOut.maxY) continue;
          }
          carvedBox[i] = 1;
          if (grid.data[i] !== WALL) continue;
          let foreign = false;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            for (let q = 1; q <= 8; q++) {
              const xx = x + dx * q;
              const yy = y + dy * q;
              if (xx < 0 || yy < 0 || xx >= grid.w || yy >= grid.h) break;
              const j = yy * grid.w + xx;
              if (grid.data[j] === WALL) continue;
              if (grid.data[j] === OUTSIDE || (labels[j] && !own.has(labels[j]))) foreign = true;
              break;
            }
            if (foreign) break;
          }
          if (!foreign) stairInner[i] = 1;
        }
      return stairInner;
    };
    /** 昇る階段の口の前（または口のすぐ内側）に書かれた UP の文字の、口の辺に沿った位置。無ければ null */
    const mouthMarkPos = (st: Stair): number | null => {
      const horiz = st.entry === 'n' || st.entry === 's';
      const lo = horiz ? st.minX : st.minY;
      const hi = horiz ? st.maxX : st.maxY;
      let best: { d: number; s: number } | null = null;
      for (const t of plan.texts) {
        // 昇る階段の口の文字は UP（隣に降りてくる階段があると DN も近くにある）
        if (parseStairMark(t.str) !== 'up') continue;
        // 口の辺からの距離（外側が正）
        const out = st.entry === 'n' ? st.minY - t.y : st.entry === 's' ? t.y - st.maxY : st.entry === 'w' ? st.minX - t.x : t.x - st.maxX;
        const s = horiz ? t.x : t.y;
        if (out < -700 || out > 1500 || s < lo - 200 || s > hi + 200) continue;
        if (!best || Math.abs(out) < best.d) best = { d: Math.abs(out), s };
      }
      return best ? best.s : null;
    };
    /**
     * 昇り始めの段が、階段以外の区画に入っているのを直す（1 階など、上へ昇る階段の折り返し・直階段）。
     *  (A) 玄関・ホール・LDK の一部になっている: 昇り始めの段は開いていて壁が無いので、段の間の中壁で区画が切れると、
     *      昇り口の側は玄関・ホールの区画になる（事例02 1 階: 玄関 3.1 帖の半分が段。事例07・事例03 1 階: ホールの一部）
     *  (B) 階段下の物入の名前が、階段の範囲いっぱいの区画に付いている（事例08 1 階: 「階段」の区画が無い）:
     *      UP の文字のある側の半分が昇り始めの段、物入の名前のある側の半分が階段下の物入
     *  (C) 室名の無い区画を、隣の部屋から「CL」「収納」と推定している（事例04 1 階: 寝室の隣なので CL）:
     *      昇り口のある区画は収納ではなく、昇り始めの段とその前の踏み込み
     * 根拠は口の前の UP の文字（その部分の正面にあること）。文字の無い階段は触らない
     */
    const openFlightTypes: RoomType[] = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'entrance'];
    /** 昇り口が開いている相手: 玄関・ホール・LDK と、名前の無い区画 */
    const isOpenFlight = (r: Room | undefined): boolean => !!r && (openFlightTypes.includes(r.type) || (r.type === 'other' && r.name === '室'));
    const absorbFirstFlight = (st: Stair) => {
      const mark = mouthMarkPos(st);
      if (mark == null) return;
      const horiz = st.entry === 'n' || st.entry === 's';
      const mid = horiz ? (st.minX + st.maxX) / 2 : (st.minY + st.maxY) / 2;
      const [bx0, by0] = grid.cellOf({ x: st.minX + res / 2, y: st.minY + res / 2 });
      const [bx1, by1] = grid.cellOf({ x: st.maxX - res / 2, y: st.maxY - res / 2 });
      const boxCells = Math.max(1, (bx1 - bx0 + 1) * (by1 - by0 + 1));
      // 階段の範囲の中の「階段」の区画（3 % 以上入っているもの）
      const own = new Set<number>();
      {
        const cnt = new Map<number, number>();
        for (let y = Math.max(0, by0); y <= Math.min(grid.h - 1, by1); y++)
          for (let x = Math.max(0, bx0); x <= Math.min(grid.w - 1, bx1); x++) {
            const fl = labels[y * grid.w + x];
            if (fl) cnt.set(fl, (cnt.get(fl) ?? 0) + 1);
          }
        for (const [fl, n] of cnt) if (n >= boxCells * 0.03 && roomByLabel.get(fl)?.type === 'stairs') own.add(fl);
      }
      const hadStairs = own.size > 0;
      const touched = new Set<number>();
      let made: number | null = null;
      const taken: string[] = [];
      for (const part of stairPartsInOtherRegions(grid, labels, own, st, st.entry)) {
        const fr = roomByLabel.get(part.label);
        if (!fr || courtLabels.has(part.label)) continue;
        // 框の線が段の途中を横切ると、昇り始めはホール、その先の段は玄関の区画になる。「階段」の字のある側も階段（框で分けた後始末。切り替えは同じ）
        const stairNamed =
          isOpenFlight(fr) &&
          !(globalThis as { __NO_STEP_EDGE?: boolean }).__NO_STEP_EDGE &&
          !!acc.get(part.label)?.names.some((n) => n.str === '階段' && n.x > st.minX && n.x < st.maxX && n.y > st.minY && n.y < st.maxY);
        if (part.cells.length < boxCells * 0.15 || (part.mouthLen < 500 && !stairNamed)) continue;
        // (C) 名前の無い区画（隣の部屋から「CL」「収納」「物入」「通路」と推定したもの）に昇り口がある: 収納の中から階段は昇れないので、
        //     その区画は昇り始めの段と、その前の踏み込み。区画ごと「階段」にする
        if (fr.inferred && !hadStairs && (fr.type === 'closet' || fr.type === 'storage' || (fr.type === 'hall' && fr.name === '通路'))) {
          const p0 = horiz ? part.bbox.minX : part.bbox.minY;
          const p1 = horiz ? part.bbox.maxX : part.bbox.maxY;
          const regionCells = sizes[part.label] ?? 0;
          // 折り返し階段は、文字がこの部分の正面にあること（直階段は口が 1 つなので、口の脇に書かれた文字でもよい）。
          // 区画の 3 割以上が段で、階段の範囲の 2 倍までの広さ（広い納戸・WIC・長い通路は触らない）
          const inFront = st.kind === 'straight' || (mark >= p0 - 150 && mark <= p1 + 150);
          if (inFront && part.cells.length >= regionCells * 0.3 && regionCells <= boxCells * 2) {
            trace?.push(`${level}F 階段の区画: 名前の無い区画（${fr.name} と推定）に昇り口があるので「階段」にした`);
            fr.name = '階段';
            fr.type = 'stairs';
            fr.stairDir = 'up';
            own.add(part.label);
            continue;
          }
        }
        let take: number[] | null = null;
        if (isOpenFlight(fr)) {
          // 階段の範囲のほとんどが 1 つの開いた区画に入っているもの（リビング階段など）は、下の「区画から切り出す」処理に任せる
          if (part.cells.length > boxCells * 0.7) continue;
          // (A) 文字がこの部分の正面にあること
          const p0 = horiz ? part.bbox.minX : part.bbox.minY;
          const p1 = horiz ? part.bbox.maxX : part.bbox.maxY;
          if (!stairNamed && (mark < p0 - 150 || mark > p1 + 150)) continue;
          take = part.cells;
        } else if ((fr.type === 'storage' || fr.type === 'closet') && st.kind === 'u' && !hadStairs) {
          // (B) 文字が片方の半分の正面にあり、物入の名前は反対の半分にあること
          if (Math.abs(mark - mid) < 150) continue;
          const side = mark > mid ? 1 : -1;
          const lp = horiz ? fr.labelPos.x : fr.labelPos.y;
          if ((lp - mid) * side > 0) continue;
          take = part.cells.filter((i) => {
            const c = grid.centerOf(i % grid.w, (i / grid.w) | 0);
            return ((horiz ? c.x : c.y) - mid) * side > 0;
          });
          if (take.length < boxCells * 0.15 || take.length > part.cells.length * 0.8) continue;
        }
        if (!take || !take.length) continue;
        // 相手の区画の名前の位置は取らない。相手の残りが狭すぎるなら分けない（玄関・ホールは 1.5 ㎡、物入は 0.6 ㎡）
        const [lx, ly] = grid.cellOf(fr.labelPos);
        const labelCell = ly * grid.w + lx;
        if (take.includes(labelCell) && !stairNamed) continue;
        const restM2 = (((sizes[part.label] ?? 0) - take.length) * res * res) / 1e6;
        if (restM2 < (isOpenFlight(fr) ? 1.5 : 0.6)) continue;
        let target = [...own][0];
        if (target == null) {
          target = sizes.length;
          sizes.push(0);
          made = target;
          own.add(target);
        }
        for (const i of take) labels[i] = target;
        sizes[target] += take.length;
        sizes[part.label] -= take.length;
        touched.add(part.label);
        taken.push(`${fr.name} ${((take.length * res * res) / 1e6).toFixed(1)}㎡`);
      }
      if (!touched.size) return;
      // 階段の範囲（段の線の外周）と壁の間に残った細い帯（240mm まで）も、取った相手の区画から階段へ。
      // 残すと、相手の輪郭が壁沿いの細い帯で階段の外側を回り込む
      {
        const ring = { minX: st.minX - 240, minY: st.minY - 240, maxX: st.maxX + 240, maxY: st.maxY + 240 };
        for (const sl of own) absorbStairRing(grid, labels, sizes, sl, ring, (fl) => touched.has(fl));
      }
      // 輪郭を引き直す。階段の中の壁（中壁・手すり）は、階段と、取った相手の区画の間のものだけ階段に含める
      const stairInner = stairInnerOf(st, new Set<number>([...own, ...[...touched].filter((fl) => isOpenFlight(roomByLabel.get(fl)))]));
      for (const sl of own) {
        const tS = traceLabel(sl, stairInner);
        if (!tS) continue;
        const sr0 = roomByLabel.get(sl);
        if (sr0) {
          sr0.polygon = tS.poly;
          sr0.area = tS.area;
        } else if (sl === made) {
          const sr: Room = { id: `F${level}-R${rooms.length + 1}`, name: '階段', type: 'stairs', polygon: tS.poly, area: tS.area, labelPos: insidePoint(sl) ?? { x: (st.minX + st.maxX) / 2, y: (st.minY + st.maxY) / 2 }, stairDir: 'up' };
          labelOfRoom.set(rooms.length, sl);
          roomByLabel.set(sl, sr);
          rooms.push(sr);
        }
      }
      for (const fl of touched) {
        const fr = roomByLabel.get(fl);
        // 範囲の外に残る相手（玄関・ホール）は、階段の範囲へ輪郭を広げない。範囲の中に残る物入は普通に引く
        const tF = fr ? traceLabel(fl, null, isOpenFlight(fr) ? carvedBox : null) : null;
        if (!fr || !tF) continue;
        fr.polygon = tF.poly;
        fr.area = tF.area;
        if (labelAt(fr.labelPos) !== fl) fr.labelPos = insidePoint(fl) ?? fr.labelPos;
      }
      trace?.push(`${level}F 階段の区画: 昇り始めの段を階段に含めた（${taken.join('・')}）`);
    };
    const noFlight = !!(globalThis as { __NO_STAIR_FLIGHT?: boolean }).__NO_STAIR_FLIGHT;
    // 物入の前の面（向かい合う柱）より手前の、部屋の戸が並ぶ床は、廊下（closetFront.ts）。切り替え: globalThis.__NO_CLOSET_FRONT
    if (plan.postMarks?.length) {
      const sides: Vec2[] = [];
      for (const o of openings) {
        if ((o.kind !== 'door' && o.kind !== 'sliding') || (o.confidence ?? 1) < 0.7) continue;
        const w = outWalls.find((x) => x.id === o.wallId);
        if (!w) continue;
        const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
        const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
        const c = { x: w.a.x + u.x * ((o.t0 + o.t1) / 2), y: w.a.y + u.y * ((o.t0 + o.t1) / 2) };
        const off = w.thickness / 2 + 150;
        sides.push({ x: c.x - u.y * off, y: c.y + u.x * off }, { x: c.x + u.y * off, y: c.y - u.x * off });
      }
      for (const [l, rm] of [...roomByLabel.entries()]) {
        if ((rm.type !== 'storage' && rm.type !== 'closet') || rm.inferred || rm.labeledTatami || rm.area < 2.6) continue;
        const nm = acc.get(l)?.names;
        if (nm?.length !== 1) continue;
        const rest = restBeyondClosetFront(grid, labels, l, nm[0], plan.postMarks, sides);
        if (!rest) continue;
        const nl = sizes.length;
        for (const i of rest) labels[i] = nl;
        sizes.push(rest.length);
        sizes[l] -= rest.length;
        const tN = traceLabel(nl);
        const t0 = traceLabel(l);
        if (!tN || !t0) {
          for (const i of rest) labels[i] = l;
          sizes[l] += rest.length;
          sizes[nl] = 0;
          continue;
        }
        trace?.push(`${level}F 物入の前の面: ${rm.name}（${(rm.area / 1.62).toFixed(1)} 帖）→ ${rm.name}（${(t0.area / 1.62).toFixed(1)} 帖）＋ホール（${(tN.area / 1.62).toFixed(1)} 帖）`);
        warnings.push(`${level}階 ${rm.name}: 向かい合う柱の位置を前の面として、手前の床（${(tN.area / 1.62).toFixed(1)} 帖）をホールに分けました。物入の戸は図面に描かれていません（要確認。違えば方眼で直せます）`);
        rm.polygon = t0.poly;
        rm.area = t0.area;
        const hall: Room = { id: `F${level}-R${rooms.length + 1}`, name: 'ホール', type: 'hall', polygon: tN.poly, area: tN.area, labelPos: insidePoint(nl) ?? tN.poly[0], inferred: true };
        labelOfRoom.set(rooms.length, nl);
        roomByLabel.set(nl, hall);
        rooms.push(hall);
      }
    }
    // 先に、線の無い所で分かれているホールをつなぐ（階段の前の床が別の区画のままだと、階段を分けたあとに残る床が狭く見える）
    mergeInferredHalls(new Uint8Array(grid.w * grid.h));
    // 昇り口の前の床: 昇り口の辺から先 1.5m まで・階段の幅の内の、同じ区画の床（㎡）。奥行 75cm ぶん、幅の 9 割以上が床のときだけ数える。
    // 階段室の幅いっぱいの踊り場は、段ではなくホール（玄関から上がって階段の前に立つ床が「階段」に入っていた）。切り替え: globalThis.__NO_STAIR_LANDING
    const entryLandingM2 = (st: Stair, l: number): number => {
      if ((globalThis as { __NO_STAIR_LANDING?: boolean }).__NO_STAIR_LANDING || st.kind === 'l') return 0;
      const horiz = st.entry === 'n' || st.entry === 's';
      const sgn = st.entry === 's' || st.entry === 'e' ? 1 : -1;
      const edge = { n: st.minY, s: st.maxY, w: st.minX, e: st.maxX }[st.entry];
      const [p0, p1] = horiz ? [st.minX, st.maxX] : [st.minY, st.maxY];
      let cells = 0;
      let deep = 0;
      for (let d = 40; d <= 1500; d += res) {
        let n = 0;
        let all = 0;
        for (let p = p0 + 100; p < p1 - 100; p += res) {
          all++;
          const [cx, cy] = grid.cellOf(horiz ? { x: p, y: edge + sgn * d } : { x: edge + sgn * d, y: p });
          if (cx >= 0 && cy >= 0 && cx < grid.w && cy < grid.h && labels[cy * grid.w + cx] === l) n++;
        }
        if (all && n / all >= 0.9) deep = d;
        else if (d - deep > 100) break;
        cells += n;
      }
      return deep >= 750 ? (cells * res * res) / 1e6 : 0;
    };
    for (const st of stairsNow) {
      const boxM2 = ((st.maxX - st.minX) * (st.maxY - st.minY)) / 1e6;
      if (boxM2 < 1.2 || boxM2 > 10) continue;
      if (!noFlight && st.goesUp && (st.kind === 'u' || st.kind === 'straight')) absorbFirstFlight(st);
      // 階段の範囲にいちばん多く入っている区画（中心は折り返しの中壁の上のことがある）
      const count = new Map<number, number>();
      const inRect = new Map<number, number>();
      {
        const [x0, y0] = grid.cellOf({ x: st.minX, y: st.minY });
        const [x1, y1] = grid.cellOf({ x: st.maxX, y: st.maxY });
        // かね折れ階段は、外接四角の残りの 1/4（吹抜・ホール）を数えない（段のある 2 列だけ）
        const legs = st.kind === 'l' && !(globalThis as { __NO_L_STAIR_LEGS?: boolean }).__NO_L_STAIR_LEGS ? stairFootprint(st) : null;
        for (let y = Math.max(0, y0); y <= Math.min(grid.h - 1, y1); y += 2)
          for (let x = Math.max(0, x0); x <= Math.min(grid.w - 1, x1); x += 2) {
            const l = labels[y * grid.w + x];
            if (l) inRect.set(l, (inRect.get(l) ?? 0) + 1);
            if (l && legs) {
              const c = grid.centerOf(x, y);
              if (!legs.some((q) => c.x >= q.minX && c.x <= q.maxX && c.y >= q.minY && c.y <= q.maxY)) continue;
            }
            if (l) count.set(l, (count.get(l) ?? 0) + 1);
          }
      }
      const l = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!l) continue;
      const rm = roomByLabel.get(l);
      // 文字が 1 つも無い区画も見る（DN の文字だけが階段の外に書かれた図では、階段とホールの一続きの区画に文字が無い）
      const a0 = acc.get(l) ?? (rm?.type === 'stairs' && !(globalThis as { __NO_STAIR_HALL_NAMED?: boolean }).__NO_STAIR_HALL_NAMED ? { names: [], others: [] } : undefined);
      if (!rm || !a0) continue;
      // 2 階以上の「吹抜」の名前の区画が、階段の範囲とほぼ同じ広さ（階段室の「吹抜」の文字が、階段の区画に入っている）なら「階段」。
      // 吹抜のままだと、階段を上がった先が床の無い区画になる（事例08 2 階: 「2 階へ階段でつながっていません」。面積表は階段を床面積に入れている）。
      // ×印のある吹抜（本物の吹抜）と、階段より広い吹抜（階段が吹抜の縁に沿って上がる）はそのまま
      if (rm.type === 'void' && level > 1 && !noFlight && !courtLabels.has(l)) {
        // 脚の短いかね折れは外接四角で比べる（曲がった残りの 1/4 が 75cm より細ければ、吹抜の床の穴ではなく階段の脇のすき間）
        const rest = st.kind === 'l' && !(globalThis as { __NO_LOWER_CORNER?: boolean }).__NO_LOWER_CORNER ? openQuarterOf(st, stairFootprint(st), 0) : null;
        const slim = !!rest && Math.min(rest.maxX - rest.minX, rest.maxY - rest.minY) < 750;
        const inBoxCells = ((slim ? inRect : count).get(l) ?? 0) * 4;
        const rb = bboxOf(rm.polygon);
        const crossed = voidRects.some((vr) => !vr.byText && Math.min(vr.maxX, rb.maxX) - Math.max(vr.minX, rb.minX) > (rb.maxX - rb.minX) * 0.5 && Math.min(vr.maxY, rb.maxY) - Math.max(vr.minY, rb.minY) > (rb.maxY - rb.minY) * 0.5);
        if (!crossed && inBoxCells >= (sizes[l] ?? 0) * 0.7 && inBoxCells >= ((st.maxX - st.minX) * (st.maxY - st.minY) * 0.5) / (res * res)) {
          rm.type = 'stairs';
          rm.name = '階段';
          rm.stairDir = st.goesUp ? 'up' : 'down';
          trace?.push(`${level}F 階段の区画: 「吹抜」の名前の区画が階段の範囲と同じなので「階段」にした`);
        }
      }
      if (OUTDOOR_TYPES.includes(rm.type) || rm.type === 'void' || courtLabels.has(l)) continue;
      // かね折れ階段の外接四角の残りの 1/4 に部屋の名前（ホールなど）が書いてあれば、そこは階段ではなく、その部屋の床。
      // 元の動き（外接四角をまるごと階段にする）に戻す切り替え: globalThis.__NO_L_STAIR_QUARTER
      const quarter = st.kind === 'l' && !(globalThis as { __NO_L_STAIR_QUARTER?: boolean }).__NO_L_STAIR_QUARTER ? openQuarterOf(st, stairFootprint(st)) : null;
      const inQuarter = (p: Vec2) => !!quarter && p.x > quarter.minX && p.x < quarter.maxX && p.y > quarter.minY && p.y < quarter.maxY;
      const keepOut = quarter && a0.names.some((n) => n.type !== 'stairs' && n.type !== 'void' && inQuarter(n)) ? quarter : null;
      const inBox = (p: Vec2) => p.x > st.minX - 30 && p.x < st.maxX + 30 && p.y > st.minY - 30 && p.y < st.maxY + 30 && !(keepOut && inQuarter(p));
      // 階段の範囲の外に、階段以外の室名があること（階段だけの区画・名前の無い区画は分けない）
      const outNames = a0.names.filter((n) => n.type !== 'stairs' && !inBox(n));
      const outOthers = a0.names.length ? [] : a0.others.filter((o) => !inBox(o));
      // UP・DN の文字だけで「階段」になった区画が、階段の範囲よりずっと広い（2 帖以上）: 階段の前のホールと一続きで、室名は書かれていない。
      // 階段だけを分け、残りをホールにする（事例04 3 階: 階段 1.1 帖＋ホール 3 帖が「階段 4.5 帖」になる）。
      // 「階段」「階段ヌック」と書いてある区画は、設計者がまとめてそう呼んでいるので分けない
      // 「階段」の文字が階段の範囲の中に書かれていれば、それは段の名前。昇り口・降り口の前の床（段の範囲の外に 2.6 ㎡以上 = 幅 80cm で 3m 余り）は
      // 階段ではなくホール。段のすぐ脇に書かれた「階段」も、外に 4.5 ㎡以上（通路として十分な広さ）残るなら同じ（「階段 5.1 帖」にホールが入り、3D でホールの床と戸の前が階段の区画になっていた）。切り替え: globalThis.__NO_STAIR_HALL_NAMED
      const namedInBox =
        rm.type === 'stairs' && a0.names.length > 0 && a0.names.every((n) => n.str === '階段' && (inBox(n) || rm.area - boxM2 >= 4.5)) && !(globalThis as { __NO_STAIR_HALL_NAMED?: boolean }).__NO_STAIR_HALL_NAMED;
      const hallToo =
        rm.type === 'stairs' &&
        !outNames.length &&
        !outOthers.length &&
        (namedInBox || !a0.names.some((n) => /階段/.test(n.str))) &&
        (rm.area - boxM2 >= (namedInBox ? 2.6 : 3.3) || (namedInBox && entryLandingM2(st, l) >= 1.2)) &&
        !(globalThis as { __NO_STAIR_HALL_SPLIT?: boolean }).__NO_STAIR_HALL_SPLIT;
      // 「ホール」の名前が階段の範囲の中に書かれた区画: 下の階の図では、折り返した先の列の下（床として使う所）に室名を書くことがある。
      // 名前が範囲の中でも、範囲の外に 1.5 ㎡以上の床が残るなら、階段を分けて残りをホールにする（残りの中の点を、名前の位置の代わりにする）。
      // 以前は分けずに「ホール 5.6 帖」の中に階段が入ったままで、ホールの帖数・床の拾いに階段の分が入っていた
      // 残す床の下限: 昇り口の前の踊り場ほど（幅 80cm × 1.5m）。以前は 1.5 ㎡（切り替え __NO_STAIR_HALL_NAMED）
      const minRest = (globalThis as { __NO_STAIR_HALL_NAMED?: boolean }).__NO_STAIR_HALL_NAMED ? 1.5 : 1.2;
      let restPoint: Vec2 | null = null;
      if (!outNames.length && !outOthers.length && !hallToo && rm.type === 'hall' && a0.names.some((n) => n.type === 'hall' && inBox(n)) && !(globalThis as { __NO_STAIR_HALL_NAME_INSIDE?: boolean }).__NO_STAIR_HALL_NAME_INSIDE) {
        let sx = 0;
        let sy = 0;
        let n = 0;
        const outside: number[] = [];
        for (let i = 0; i < labels.length; i++) {
          if (labels[i] !== l) continue;
          const c = grid.centerOf(i % grid.w, (i / grid.w) | 0);
          if (inBox(c)) continue;
          outside.push(i);
          sx += c.x;
          sy += c.y;
          n++;
        }
        if ((n * res * res) / 1e6 >= minRest) {
          let best = -1;
          let bd = Infinity;
          for (const i of outside) {
            const c = grid.centerOf(i % grid.w, (i / grid.w) | 0);
            const d = (c.x - sx / n) ** 2 + (c.y - sy / n) ** 2;
            if (d < bd) {
              bd = d;
              best = i;
            }
          }
          if (best >= 0) restPoint = grid.centerOf(best % grid.w, (best / grid.w) | 0);
        }
      }
      if (!outNames.length && !outOthers.length && !hallToo && !restPoint) {
        // すでに別の区画として読めている階段: 階段と壁の間の細いすき間がホールとつながっていると、ホールの輪郭が階段を
        // 輪のように囲んで面積が二重になる。すき間を階段に含めて、両方の輪郭を引き直す（事例06 2 階）
        if (rm.type === 'stairs') {
          // すき間を取る相手: 部屋になっていない細い断片か、階段の前の通路・居室（収納・水まわりの小さな部屋からは取らない）
          const openTypes: RoomType[] = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'entrance', 'stairs', 'bedroom', 'kids', 'study', 'japanese', 'other'];
          const touched = absorbStairRing(grid, labels, sizes, l, st, (fl) => {
            const fr = roomByLabel.get(fl);
            return !fr || (openTypes.includes(fr.type) && !courtLabels.has(fl));
          });
          if (touched.length) {
            const tS = traceLabel(l, stairInnerOf(st, new Set<number>([l, ...touched])));
            if (tS) {
              rm.polygon = tS.poly;
              rm.area = tS.area;
            }
            for (const fl of touched) {
              const fr = roomByLabel.get(fl);
              // 相手の輪郭は普通に引き直す（すき間が無くなったので、階段を囲まない）
              const tF = fr ? traceLabel(fl) : null;
              if (fr && tF) {
                fr.polygon = tF.poly;
                fr.area = tF.area;
              }
            }
            trace?.push(`${level}F 階段の区画: 階段と壁の間のすき間を階段に含めた（${touched.map((fl) => roomByLabel.get(fl)?.name ?? fl).join('・')} から）`);
          }
        }
        continue;
      }
      // 後の処理（中庭・ホールへの読み替えなど）で名前が変わっていない区画だけ、名前を付け直す
      const before = new Set(a0.names.length ? a0.names.map((n) => n.str) : a0.others.map((o) => o.str));
      const parts = rm.name.split('・');
      const untouched = parts.every((q) => before.has(q));
      const mainOut = mainName(outNames) ?? outOthers.slice().sort((p, q) => q.size - p.size)[0];
      const mainPoint = !inBox(rm.labelPos) ? rm.labelPos : mainOut ? { x: mainOut.x, y: mainOut.y } : restPoint;
      // かね折れ階段で、外接四角の半分がこの区画に無いとき（残りの 1/4 と片方の列は吹抜・別の区画）は、この区画に入っている列だけを切り出す
      let carveBox: { minX: number; minY: number; maxX: number; maxY: number } = st;
      if (st.kind === 'l' && !(globalThis as { __NO_L_STAIR_LEGS?: boolean }).__NO_L_STAIR_LEGS) {
        const share = (q: { minX: number; minY: number; maxX: number; maxY: number }) => {
          const [qx0, qy0] = grid.cellOf({ x: q.minX + res / 2, y: q.minY + res / 2 });
          const [qx1, qy1] = grid.cellOf({ x: q.maxX - res / 2, y: q.maxY - res / 2 });
          let n = 0;
          let all = 0;
          for (let y = Math.max(0, qy0); y <= Math.min(grid.h - 1, qy1); y++)
            for (let x = Math.max(0, qx0); x <= Math.min(grid.w - 1, qx1); x++) {
              all++;
              if (labels[y * grid.w + x] === l) n++;
            }
          return all ? n / all : 0;
        };
        if (!keepOut && share(st) < 0.5) {
          const leg = stairFootprint(st)
            .map((q) => ({ q, sh: share(q), a: (q.maxX - q.minX) * (q.maxY - q.minY) }))
            .filter((o) => o.sh >= 0.6 && o.a >= 1e6)
            .sort((a, b) => b.a * b.sh - a.a * a.sh)[0];
          if (leg) carveBox = leg.q;
        }
      }
      // 昇り口の前の床が、ほかの名前の床から階段で隔てられているとき、階段に含めずホールとして残す
      const landing: Vec2[] = [];
      if (outNames.length && entryLandingM2(st, l) >= 1.2) {
        const [mx, my] = [(st.minX + st.maxX) / 2, (st.minY + st.maxY) / 2];
        landing.push({ n: { x: mx, y: st.minY - 400 }, s: { x: mx, y: st.maxY + 400 }, w: { x: st.minX - 400, y: my }, e: { x: st.maxX + 400, y: my } }[st.entry]);
      }
      const carved = carveStairRegion(grid, labels, sizes, l, carveBox, { namedPoints: [...outNames, ...outOthers, ...landing, ...(restPoint ? [restPoint] : [])], mainPoint, keepOut, ...(restPoint ? { minRestM2: minRest } : {}) });
      trace?.push(`${level}F 階段の区画: ${rm.name}（${(rm.area / 1.62).toFixed(1)} 帖） 範囲 ${Math.round(st.minX)},${Math.round(st.minY)}-${Math.round(st.maxX)},${Math.round(st.maxY)} 外の名前 ${[...outNames, ...outOthers].map((n) => `${n.str}@${Math.round(n.x)},${Math.round(n.y)}`).join(' ')} 全部の名前 ${a0.names.map((n) => `${n.str}:${n.type}@${Math.round(n.x)},${Math.round(n.y)}`).join(' ')} → ${carved ? '分ける' : '分けない'}`);
      if (!carved) continue;
      const affected = new Set<number>([l, carved.stairLabel, ...carved.extraLabels]);
      // 階段が部屋の真ん中の島になる（残りが階段を輪のように囲む）ときは分けない: 部屋の輪郭は外周 1 本なので、
      // 残りの輪郭が階段ごと囲み、面積が二重になる
      {
        const probe = traceLabel(l, null, null);
        const legC = keepOut ? stairFootprint(st)[0] : st;
        if (!probe || pointInPolygon({ x: (legC.minX + legC.maxX) / 2, y: (legC.minY + legC.maxY) / 2 }, probe.poly)) {
          for (let i = 0; i < labels.length; i++) if (labels[i] !== l && affected.has(labels[i])) labels[i] = l;
          for (const q of affected) if (q !== l) sizes[l] += sizes[q] ?? 0;
          sizes.length = carved.stairLabel;
          trace?.push(`${level}F 階段の区画: 残りが階段を囲むので分けない`);
          continue;
        }
      }
      collectTexts(affected);
      const stairInner = stairInnerOf(st, affected, keepOut);
      // 階段の区画（名前に「階段」が入るもの＝「階段ヌック」なども階段の名前。階段下収納は別）
      const aS = acc.get(carved.stairLabel);
      const isStairName = (n: { str: string; type: RoomType }) => n.type === 'stairs' || (/階段/.test(n.str) && !/収納|物入|クローゼット|倉庫|トイレ/.test(n.str));
      const stairNames = (aS?.names ?? []).filter(isStairName);
      // 階段の範囲に入っていた、階段以外の名前（階段下収納など）は、残りの部屋の名前に付けておく
      const strayNames = (aS?.names ?? []).filter((n) => !isStairName(n)).map((n) => n.str);
      const tS = traceLabel(carved.stairLabel, stairInner);
      if (tS) {
        const lp = stairNames[0] ? { x: stairNames[0].x, y: stairNames[0].y } : insidePoint(carved.stairLabel) ?? { x: (st.minX + st.maxX) / 2, y: (st.minY + st.maxY) / 2 };
        const sr: Room = {
          id: `F${level}-R${rooms.length + 1}`,
          name: stairNames.length ? uniqStr(stairNames.map((n) => n.str)).join('・') : '階段',
          type: 'stairs',
          polygon: tS.poly,
          area: tS.area,
          labelPos: lp,
          // 「階段ヌック（3帖）」のように、階段そのものに帖数が書いてあるときだけ
          labeledTatami: stairNames.length && !strayNames.length ? aS?.tatami : undefined,
          stairDir: aS?.stair ?? (st.goesUp ? 'up' : 'down'),
        };
        labelOfRoom.set(rooms.length, carved.stairLabel);
        roomByLabel.set(carved.stairLabel, sr);
        rooms.push(sr);
      }
      // 残りの主な区画（元の部屋）
      const t0 = traceLabel(l, null, carvedBox);
      if (t0) {
        rm.polygon = t0.poly;
        rm.area = t0.area;
      }
      const a1 = acc.get(l);
      if (untouched && a1 && (a1.names.length || a1.others.length)) {
        const real = a1.names.filter((n) => !isStairName(n));
        if (real.length) {
          const main = mainName(real, rm.area)!;
          rm.name = uniqStr([...namesInRegion(main, real, rm.area, a1.tatami), ...strayNames]).join('・');
          rm.type = level >= 2 && (main.type === 'deck' || main.type === 'terrace' || main.type === 'carport' || main.type === 'parking') ? 'balcony' : main.type;
          rm.labelPos = { x: main.x, y: main.y };
        } else if (!a1.names.length && a1.others.length) {
          const main = a1.others.slice().sort((p, q) => q.size - p.size)[0];
          rm.name = uniqStr(a1.others.map((n) => n.str)).slice(0, 2).join('・');
          rm.type = 'other';
          rm.labelPos = { x: main.x, y: main.y };
        }
        // 「階段」の文字が段のすぐ脇（残りの床の中）に書かれていた: 残りは階段の前のホール
        if (hallToo && rm.type === 'stairs') {
          rm.name = 'ホール';
          rm.type = 'hall';
          rm.inferred = true;
        }
        rm.labeledTatami = a1.tatami;
        delete rm.stairDir;
      } else {
        const stripped = parts.filter((q) => classifyRoomName(q) !== 'stairs');
        if (stripped.length && stripped.length < parts.length) rm.name = stripped.join('・');
        if (rm.type === 'stairs' && stripped.length) rm.type = classifyRoomName(stripped[0]) ?? 'other';
        // 階段があるので「階段」と名付けていた区画: 階段を抜いた残りは、階段の前のホール
        if (!stripped.length) {
          rm.name = 'ホール';
          rm.type = 'hall';
          rm.inferred = true;
        }
        delete rm.stairDir;
      }
      // 名前の位置が自分の区画に無ければ、区画の中へ（部屋と区画の対応を保つ）
      if (labelAt(rm.labelPos) !== l) {
        const p = insidePoint(l);
        if (p) rm.labelPos = p;
      }
      roomByLabel.set(l, rm);
      // 階段の向こう側に離れた区画（名前のあるもの・広いもの）
      for (const el of carved.extraLabels) {
        if ((sizes[el] ?? 0) < minCells) continue;
        const tE = traceLabel(el, null, carvedBox);
        if (!tE) continue;
        const aE = acc.get(el);
        const real = (aE?.names ?? []).filter((n) => n.type !== 'stairs');
        let er: Room;
        if (real.length) {
          const main = mainName(real, tE.area)!;
          er = { id: '', name: uniqStr([main.str, ...real.map((n) => n.str)]).join('・'), type: main.type, polygon: tE.poly, area: tE.area, labelPos: { x: main.x, y: main.y }, labeledTatami: aE?.tatami };
        } else if (aE?.others.length) {
          const main = aE.others.slice().sort((p, q) => q.size - p.size)[0];
          er = { id: '', name: uniqStr(aE.others.map((n) => n.str)).slice(0, 2).join('・'), type: 'other', polygon: tE.poly, area: tE.area, labelPos: { x: main.x, y: main.y }, labeledTatami: aE.tatami };
        } else {
          // 名前の無い広い残り: 階段の先の通路
          er = { id: '', name: 'ホール', type: 'hall', polygon: tE.poly, area: tE.area, labelPos: insidePoint(el) ?? tE.poly[0], inferred: true };
        }
        if (labelAt(er.labelPos) !== el) er.labelPos = insidePoint(el) ?? er.labelPos;
        er.id = `F${level}-R${rooms.length + 1}`;
        labelOfRoom.set(rooms.length, el);
        roomByLabel.set(el, er);
        rooms.push(er);
      }
      trace?.push(`${level}F 階段の区画を分けた: ${parts.join('・')} → ${rm.name}（${(rm.area / 1.62).toFixed(1)} 帖）＋階段（${tS ? (tS.area / 1.62).toFixed(1) : '-'} 帖）${carved.extraLabels.length ? ` ＋別の区画 ${carved.extraLabels.length}` : ''}${carved.joinedCells ? ` 階段に含めた残り ${((carved.joinedCells * res * res) / 1e6).toFixed(1)}㎡` : ''}`);
    }
    // 昇り口・降り口の前の床は通路。その床が収納の名前の区画に入っていて、区画が戸口より狭い口（くびれ）でつながっているだけなら、
    // 口の前の側を「ホール」に分ける（収納と通路の間の壁・戸が読めず、ひと続きになった区画）。
    // 元の動き（分けない）に戻す切り替え: globalThis.__NO_STAIR_FRONT_HALL
    if (!(globalThis as { __NO_STAIR_FRONT_HALL?: boolean }).__NO_STAIR_FRONT_HALL) {
      for (const st of stairsNow) {
        const horiz = st.entry === 'n' || st.entry === 's';
        const W = horiz ? st.maxX - st.minX : st.maxY - st.minY;
        const out = st.entry === 'n' || st.entry === 'w' ? -300 : 300;
        // 口の辺の 30cm 外を 10cm ごとに見て、いちばん多い区画
        const count = new Map<number, Vec2[]>();
        for (let d = 100; d <= W - 100 + 1e-6; d += 100) {
          const p = horiz ? { x: st.minX + d, y: (st.entry === 'n' ? st.minY : st.maxY) + out } : { x: (st.entry === 'w' ? st.minX : st.maxX) + out, y: st.minY + d };
          const l = labelAt(p);
          if (l > 0) count.set(l, [...(count.get(l) ?? []), p]);
        }
        const top = [...count.entries()].sort((a, b) => b[1].length - a[1].length)[0];
        if (!top || top[1].length < 5) continue;
        const [l, pts] = top;
        const rm = roomByLabel.get(l);
        if (!rm || (rm.type !== 'storage' && rm.type !== 'closet')) continue;
        const names = [...(acc.get(l)?.names ?? []), ...(acc.get(l)?.others ?? [])].map((n) => ({ x: n.x, y: n.y })).filter((p) => labelAt(p) === l);
        const front = pts[Math.floor(pts.length / 2)];
        const nl = splitRegionAtNeck(grid, labels, sizes, l, front, names.length ? names : [rm.labelPos]);
        if (nl == null) continue;
        const tN = traceLabel(nl, null, carvedBox);
        const t0 = traceLabel(l, null, carvedBox);
        if (!tN || !t0) {
          // 輪郭が取れなければ元に戻す
          for (let i = 0; i < labels.length; i++) if (labels[i] === nl) labels[i] = l;
          sizes[l] += sizes[nl];
          sizes[nl] = 0;
          continue;
        }
        const before = rm.area;
        rm.polygon = t0.poly;
        rm.area = t0.area;
        if (labelAt(rm.labelPos) !== l) rm.labelPos = insidePoint(l) ?? rm.labelPos;
        const hall: Room = { id: `F${level}-R${rooms.length + 1}`, name: 'ホール', type: 'hall', polygon: tN.poly, area: tN.area, labelPos: insidePoint(nl) ?? tN.poly[0], inferred: true };
        labelOfRoom.set(rooms.length, nl);
        roomByLabel.set(nl, hall);
        rooms.push(hall);
        trace?.push(`${level}F 階段の口の前の床を分けた: ${rm.name}（${(before / 1.62).toFixed(1)} 帖）→ ${rm.name}（${(rm.area / 1.62).toFixed(1)} 帖）＋ホール（${(hall.area / 1.62).toFixed(1)} 帖）`);
      }
    }
    mergeInferredHalls(carvedBox);
  };
  /** 区画 gone を keep に足して 1 室にする（between = 2 つの区画の間の升）。輪郭が取れない・ほかの部屋を囲む輪になるときは、何もせず false */
  const absorbRoom = (keep: Room, keepL: number, gone: Room, goneL: number, between: number[], keepOff: Uint8Array | null): boolean => {
    const cells: number[] = [];
    for (let i = 0; i < labels.length; i++) if (labels[i] === goneL) (cells.push(i), (labels[i] = keepL));
    for (const i of between) labels[i] = keepL;
    const t = traceLabel(keepL, null, keepOff);
    if (!t || rooms.some((r) => r !== keep && r !== gone && pointInPolygon(r.labelPos, t.poly))) {
      for (const i of cells) labels[i] = goneL;
      for (const i of between) labels[i] = 0;
      return false;
    }
    keep.polygon = t.poly;
    keep.area = t.area;
    sizes[keepL] += cells.length + between.length;
    sizes[goneL] = 0;
    roomByLabel.delete(goneL);
    // 番号（並び順で覚えているもの）がずれるので、一覧から外したら引き直す
    const at = rooms.indexOf(gone);
    rooms.splice(at, 1);
    const moved = [...labelOfRoom.entries()].filter(([idx]) => idx !== at).map(([idx, l]) => [idx > at ? idx - 1 : idx, l] as const);
    labelOfRoom.clear();
    for (const [idx, l] of moved) labelOfRoom.set(idx, l);
    for (const set of [treeCourtRooms, autoNamed]) {
      const idxs = [...set].filter((i) => i !== at).map((i) => (i > at ? i - 1 : i));
      set.clear();
      for (const i of idxs) set.add(i);
    }
    return true;
  };
  /** 1 つの部屋が 2 つの区画に分かれて読まれた所を 1 室に戻す（roomPieces.ts）。間の壁・戸はそのまま */
  const joinRoomPieces = (renamed: Set<string>) => {
    if (plan.scan || plan.loose) return;
    for (let guard = 0; guard < 10; guard++) {
      const pc = findRoomPiece(rooms, outWalls, openings, renamed);
      if (!pc) return;
      const labelOf = (r: Room) => [...roomByLabel.entries()].find(([, q]) => q === r)?.[0];
      const kl = labelOf(pc.keep);
      const gl = labelOf(pc.gone);
      if (!kl || !gl) return;
      const between = new Set<number>();
      for (let i = 0; i < labels.length; i++) {
        if (labels[i] !== gl) continue;
        for (const step of [1, -1, grid.w, -grid.w]) {
          const run: number[] = [];
          for (let q = 1; q <= 12; q++) {
            const j = i + step * q;
            if (j < 0 || j >= labels.length || (Math.abs(step) === 1 && ((j / grid.w) | 0) !== ((i / grid.w) | 0))) break;
            if (labels[j] === kl) for (const m of run) between.add(m);
            if (labels[j]) break;
            run.push(j);
          }
        }
      }
      const was = `${pc.keep.name}（${(pc.keep.area / 1.62).toFixed(1)} 帖）＋${pc.gone.name}（${(pc.gone.area / 1.62).toFixed(1)} 帖）`;
      if (!absorbRoom(pc.keep, kl, pc.gone, gl, [...between], null)) return;
      (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 1 室に戻した（${pc.why}）: ${was}`);
      warnings.push(pc.why === 'tatami' ? `${level}階 ${pc.keep.name}: 戸・開口で仕切られた区画を合わせると図面の ${pc.keep.labeledTatami} 帖に合うので、1 つの部屋として読みました（仕切りの戸・壁はそのまま）` : `${level}階 ${pc.keep.name}: 戸の無い小さなくぼみ（${pc.gone.area.toFixed(1)}㎡）を、同じ部屋として読みました`);
    }
  };
  /**
   * 名前の書かれていない通路・ホール（推定）が、となりのホールと、壁も戸も段も無しに 600mm 以上つながっていれば、ひと続きの同じホール。
   * 帖数で部屋を分けた残り・階段を分けた残りが、線の無い所で別の「通路 1.0 帖?」「ホール?」になっていた。
   * 線の無い所で 2 つに分かれた「階段」（コの字の階段の、段の列ごとの区画）も同じようにつなぐ。
   * 元の動き（分けたまま）に戻す切り替え: globalThis.__NO_HALL_MERGE
   */
  const mergeInferredHalls = (keepOff: Uint8Array) => {
    if ((globalThis as { __NO_HALL_MERGE?: boolean }).__NO_HALL_MERGE) return;
    for (let guard = 0; guard < 10; guard++) {
      const halls = [...roomByLabel.entries()].filter(([l, r]) => (r.type === 'hall' || (r.type === 'stairs' && r.name === '階段')) && rooms.includes(r) && !courtLabels.has(l));
      if (halls.length < 2) return;
      const byL = new Map(halls);
      // となり合う升。区画を閉じるために引いた「見えない間仕切り」は、はさんでいてもよい（モデルの壁がある所は除く）
      // 壁の線の上でも、廊下幅の「戸の無い開口」の中は床が続いている（階段の脇の壁の線が、廊下の口をまたいで延びて読まれる。hallMouths.ts）
      const mouths = hallMouths(openings, outWalls);
      const onWall = (i: number) => {
        const c = grid.centerOf(i % grid.w, (i / grid.w) | 0);
        return !inMouth(mouths, c) && outWalls.some((w) => distPointSegment(c, w.a, w.b) <= w.thickness / 2 + 10);
      };
      const touch = new Map<string, { n: number; between: number[] }>();
      for (let y = 0; y < grid.h; y++)
        for (let x = 0; x < grid.w; x++) {
          const i = y * grid.w + x;
          const a = labels[i];
          if (!a || !byL.has(a)) continue;
          for (const [step, room4] of [[1, grid.w - 1 - x], [grid.w, grid.h - 1 - y]] as const) {
            const between: number[] = [];
            for (let q = 1; q <= Math.min(8, room4); q++) {
              const j = i + step * q;
              const b = labels[j];
              if (!b) {
                between.push(j);
                continue;
              }
              if (b !== a && byL.has(b) && !between.some(onWall)) {
                const k = a < b ? `${a},${b}` : `${b},${a}`;
                const t = touch.get(k) ?? { n: 0, between: [] };
                t.n++;
                t.between.push(...between);
                touch.set(k, t);
              }
              break;
            }
          }
        }
      let done = false;
      for (const [k, { n, between }] of [...touch.entries()].sort((p, q) => q[1].n - p[1].n)) {
        const [la, lb] = k.split(',').map(Number);
        const ra = byL.get(la)!;
        const rb = byL.get(lb)!;
        if (n * res < 600 || ra.type !== rb.type || (ra.type === 'hall' && !ra.inferred && !rb.inferred)) continue;
        // 残すのは、名前の書いてあるほう（どちらも推定なら広いほう）
        const [keepL, goneL] = !ra.inferred || (rb.inferred && ra.area >= rb.area) ? [la, lb] : [lb, la];
        const keep = byL.get(keepL)!;
        const gone = byL.get(goneL)!;
        const before = `${keep.name}（${(keep.area / 1.62).toFixed(1)} 帖）＋${gone.name}（${(gone.area / 1.62).toFixed(1)} 帖）`;
        if (!absorbRoom(keep, keepL, gone, goneL, between, keepOff)) continue;
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F ひと続きの床をつないだ: ${before}`);
        done = true;
        break;
      }
      if (!done) return;
    }
  };

  if (!rooms.length) warnings.push(`${level}階: 部屋を検出できませんでした`);
  // 設計士のメモ（室名より小さい文字の説明文）
  const labelSizes = rooms.map((r) => plan.texts.find((t) => Math.abs(t.x - r.labelPos.x) < 50 && Math.abs(t.y - r.labelPos.y) < 50)?.size ?? 0).filter((s) => s > 0).sort((a, b) => a - b);
  const labelSize = labelSizes.length ? labelSizes[Math.floor(labelSizes.length / 2)] : 280;
  const nearTexts = plan.siteTexts.filter((t) => t.x > plan.bbox.minX - 3000 && t.x < plan.bbox.maxX + 3000 && t.y > plan.bbox.minY - 3000 && t.y < plan.bbox.maxY + 3000 && !plan.texts.some((u) => u.x === t.x && u.y === t.y));
  const notes = plan.scan ? [] : detectNotes([...plan.texts, ...nearTexts], labelSize, rooms);
  // 家具・設備・車・植栽の記号（スキャン図面には無い）。階段の範囲の線（段・手すり）は家具の記号ではない
  // （コの字階段の段の線が「ソファ＋丸テーブル」として読まれ、本物の L 型ソファが「LDK にソファは 1 つ」で落ちていた）
  const inStair = (p: Vec2) => stairs.some((st) => p.x > st.minX - 100 && p.x < st.maxX + 100 && p.y > st.minY - 100 && p.y < st.maxY + 100);
  // 大きな植物の記号（直径 760 以上）は、コの字階段の範囲の中でも残す（吹抜・階段ヌックのシンボルツリー。treesInStairWells が吹抜の中へ寄せる）
  const treeInWell = (s: (typeof symbols)[number]) => s.kind === 'plant' && Math.max(s.w, s.h) >= 760 && stairs.some((st) => st.kind === 'uOpen' && s.x > st.minX - 100 && s.x < st.maxX + 100 && s.y > st.minY - 100 && s.y < st.maxY + 100);
  const noted = notedTrees(rounds, [...plan.texts, ...plan.siteTexts], segsU);
  const roundTrees = rounds.filter((s) => treeInWell(s) || noted.includes(s));
  const symbolsOut = [...symbols.filter((s) => s.kind === 'car' || !inStair({ x: s.x, y: s.y }) || treeInWell(s)), ...roundTrees];
  // 帖数との照合（開口付きの壁で分かれた LDK に、隣の小部屋の名前が付いたのを戻す）は、家具の記号を読む前に。
  // 後で直すと、キッチン側の区画が「pantry（物入）」のまま記号を読むことになり、キッチン・食卓が読めなかった（3 階建ての LDK）。
  // `__NO_EARLY_TATAMI` で以前の動き（家具を読んだ後）
  const earlyTatami = reconcileBeforeFurniture(rooms, outWalls, openings, level);
  joinRoomPieces(new Set((earlyTatami?.renamed ?? []).map((q) => q.roomId)));
  const sym = plan.scan || plan.loose ? { items: [], exterior: { cars: [], trees: [] }, tableDining: [] as string[] } : symbolsToItems(symbolsOut, rooms, outWalls, outline, level, (globalThis as { __symTrace?: string[] }).__symTrace);
  // 文脈読み（部屋の種類・大きさ・壁からの位置・隣の物との関係）。同じ部屋で同じ種類を読めたら、形の決め打ちの結果より優先する
  const g = globalThis as { __symbolDict?: SymbolSignature[]; __ctxTrace?: string[]; __dashTrace?: string[] };
  const dashRects = dashed
    .filter((o) => {
      const L = Math.max(o.maxX - o.minX, o.maxY - o.minY);
      const S = Math.min(o.maxX - o.minX, o.maxY - o.minY);
      return L >= 400 && L <= 3600 && S >= 280 && S <= 2400;
    })
    .map((o) => ({ minX: o.minX, minY: o.minY, maxX: o.maxX, maxY: o.maxY, inner: 0, innerRects: 0, arcs: 0, width: 0, dashed: true }));
  if (g.__dashTrace) for (const o of dashed) g.__dashTrace.push(`${level}F 破線の輪郭 ${Math.round(o.maxX - o.minX)}x${Math.round(o.maxY - o.minY)} n=${o.n} @${Math.round((o.minX + o.maxX) / 2)},${Math.round((o.minY + o.maxY) / 2)}`);
  // 図面のメモから分かる家具の手がかり（「TV 周り作りこむ」→ そのそばの壁沿いの台はテレビ台）
  const memoHints = notes.flatMap((n) => {
    const kind = memoHintKind(n.text);
    return kind ? [{ x: n.x, y: n.y, kind }] : [];
  });
  const ctx = plan.scan || plan.loose ? null : readContextItems(uniqueSegs(plan.segs), plan.arcs, rooms, outWalls, level, g.__symbolDict, sym.items, dashRects, memoHints);
  if (ctx) {
    ctx.items = ctx.items.filter((it) => !inStair({ x: it.x, y: it.y }));
    ctx.candidates = ctx.candidates.filter((cd) => !inStair({ x: cd.cx, y: cd.cy }));
  }
  if (ctx && g.__ctxTrace) g.__ctxTrace.push(...ctx.trace.map((t) => `${level}F ${t}`));
  // 同じ部屋で同じ種類を文脈読みが読めたら、形の決め打ちの方は外す（食卓はキッチンと兼ねて読むことがあるので、キッチンを読んだ部屋の食卓も）
  // 椅子に囲まれた天板の形から読んだ食卓（symbols.ts の table）がある部屋は、文脈読みの食卓（長方形の大きさだけで決めたもの）より形を信じる
  const tableRooms = new Set(sym.items.filter((it) => sym.tableDining.includes(it.id)).map((it) => it.roomId));
  if (ctx && tableRooms.size) ctx.items = ctx.items.filter((it) => !(it.kind === 'dining' && tableRooms.has(it.roomId)));
  const taken = new Set((ctx?.items ?? []).flatMap((it) => (it.kind === 'kitchen' ? [`${it.roomId}:kitchen`, `${it.roomId}:dining`] : [`${it.roomId}:${it.kind}`])));
  // 文脈読みが丸テーブル・食卓と読んだ円を、形の決め打ちが「植物」とも読んでいたら、植物の方は外す
  // （事例07の LDK: ソファの前の丸いローテーブルの上に、幅 1.3 m の木が立っていた）
  const tables = (ctx?.items ?? []).filter((it) => it.kind === 'coffeeTable' || it.kind === 'dining' || it.kind === 'lowTable');
  const onTable = (it: { kind: FurnitureKind; x: number; y: number; roomId?: string }) => it.kind === 'plant' && tables.some((tb) => tb.roomId === it.roomId && Math.hypot(tb.x - it.x, tb.y - it.y) <= 650);
  const merged0 = [...(ctx?.items ?? []), ...sym.items.filter((it) => (sym.tableDining.includes(it.id) || !(it.roomId && taken.has(`${it.roomId}:${it.kind}`))) && !onTable(it))];
  // 常識で整理（LDK に食卓 2 つ、玄関に便器…は読み違い）
  const sensed = senseFurniture(merged0, rooms);
  if (sensed.removed.length && g.__ctxTrace) g.__ctxTrace.push(...sensed.removed.map((t) => `${level}F 整理: ${t}`));
  let mergedItems = sensed.items;
  void (null as FurnitureKind | null);
  // 木の色で塗られた四角 = 造作のカウンター・可動棚（図面の色が意味を持つ。事例02のスタディコーナー・収納・シューズクローク）
  if (plan.joineryFills?.length && !(globalThis as { __NO_JOINERY_FILLS?: boolean }).__NO_JOINERY_FILLS) {
    const seatPts = (ctx?.candidates ?? []).filter((cd) => !cd.kind && cd.w >= 350 && cd.w <= 720 && cd.h >= 350 && cd.h <= 720 && Math.abs(cd.w - cd.h) <= 200).map((cd) => ({ x: cd.cx, y: cd.cy }));
    const jn = readJoineryFills(plan.joineryFills, rooms, stairs, mergedItems, seatPts, level, uniqueSegs(plan.segs));
    if (jn.items.length || jn.trace.length) {
      const drop = new Set([...jn.consumed, ...jn.replaced]);
      mergedItems = [...mergedItems.filter((it) => !drop.has(it.id)), ...jn.items];
      if (g.__ctxTrace) g.__ctxTrace.push(...jn.trace);
    }
  }
  // 記号の枠の中の字（本棚・AC・猫…）で種類を正す。字と形が合わない物は置かずに要確認（parser/symbolLabels.ts）
  if (ctx) {
    const lb = applySymbolLabels(mergedItems, ctx.candidates, plan.texts, level);
    mergedItems = lb.items;
    notes.push(...lb.notes);
    for (const n of lb.notes) warnings.push(`${level}階 ${n.text}`);
    if (g.__ctxTrace) g.__ctxTrace.push(...lb.trace);
  }
  // 壁沿いの細長い長方形 = 造作の洗面カウンター（中にボウル）・スタディカウンター（前に椅子）。parser/counterSymbols.ts
  if (ctx) {
    const chairPts = [
      ...symbolsOut.filter((s) => (s.kind === 'chair' || s.kind === 'chairBack' || s.kind === 'sofaModule') && Math.max(s.w, s.h) >= 280 && Math.max(s.w, s.h) <= 720).map((s) => ({ x: s.x, y: s.y })),
      ...ctx.candidates.filter((cd) => !cd.kind && cd.w >= 350 && cd.w <= 720 && cd.h >= 350 && cd.h <= 720 && Math.abs(cd.w - cd.h) <= 200).map((cd) => ({ x: cd.cx, y: cd.cy })),
    ];
    const cs = readCounterSymbols(ctx.candidates, segsU, plan.texts, rooms, chairPts, mergedItems, level);
    if (cs.items.length) {
      mergedItems = [...mergedItems, ...cs.items];
      if (g.__ctxTrace) g.__ctxTrace.push(...cs.trace);
    }
  }
  if (ctx) {
    // 壁沿いの小さなコンロ台（ホール・給湯室のミニキッチン）。parser/counterSymbols.ts
    const kt = readKitchenettes(ctx.candidates, symbolsOut.filter((sy) => sy.kind === 'sink').map((sy) => ({ x: sy.x, y: sy.y })), rooms, mergedItems, level);
    // 枕の帯が外形をまたぐベッド。parser/pillowBeds.ts
    const pb = readPillowBeds(ctx.candidates, segsU, rooms, mergedItems, level);
    mergedItems = [...mergedItems.filter((it) => !pb.drop.includes(it.id)), ...kt.items, ...pb.items];
    // ×印の四角（洗濯機・乾燥機・冷蔵庫）を、部屋の名前とキッチンからの近さで読む。parser/xBoxes.ts
    const xb = readXBoxes(symbolsOut.filter((sy) => sy.kind === 'xbox').map((sy) => ({ cx: sy.x, cy: sy.y, w: sy.w, h: sy.h })), ctx.candidates, plan.segs, rooms, mergedItems, level, plan.texts);
    mergedItems = xb.items;
    if (xb.notes?.length) {
      notes.push(...xb.notes);
      for (const n of xb.notes) warnings.push(`${level}階 ${n.text}`);
    }
    if (g.__ctxTrace) g.__ctxTrace.push(...kt.trace, ...pb.trace, ...xb.trace);
  }
  // 水まわりの記号: タンクを別の四角で描いた便器、ユニットバスの中の浴槽、洗面ボウルを便器に読んだもの（parser/wetSymbols.ts）
  if (ctx) {
    const wet = readWetSymbols(segsU, rooms, ctx.candidates, mergedItems, level);
    mergedItems = wet.items;
    if (g.__ctxTrace) g.__ctxTrace.push(...wet.trace);
  }
  // 流し・手洗いの記号と、洗面台・便器・洗濯機の取り違え（parser/basinSymbols.ts）
  if (ctx) {
    const chairSyms = symbolsOut.filter((s) => s.kind === 'chair' || s.kind === 'chairBack');
    const dt = readDetailToilets(chairSyms, segsU, rooms, mergedItems, level);
    const ww = readWasherWords(ctx.candidates, plan.texts, dt.items, level);
    const bs = readBasins(segsU, rooms, ctx.candidates, symbolsOut.filter((s) => s.kind === 'toilet').map((s) => ({ x: s.x, y: s.y })), chairSyms, ww.items, level);
    mergedItems = bs.items;
    // 二重の輪の丸い手洗い（parser/ringBasins.ts）
    const rb = readRingBasins(segsU, plan.arcs, plan.texts, rooms, mergedItems, level);
    mergedItems = [...mergedItems, ...rb.items];
    if (g.__ctxTrace) g.__ctxTrace.push(...dt.trace, ...ww.trace, ...bs.trace, ...rb.trace);
  }
  // 椅子の前の、まだ読めていない台（浅いカウンター・小さな机・3 辺＋壁で描いた台）。parser/chairDesks.ts
  if (ctx) {
    studyWithChairs(rooms, ctx.candidates);
    const cd = readChairDesks(segsU, rooms, ctx.candidates, mergedItems, level);
    if (cd.items.length) mergedItems = [...mergedItems, ...cd.items];
    if (g.__ctxTrace) g.__ctxTrace.push(...cd.trace);
  }
  // 壁付け I 型と読んだキッチンの前に、線で描いた島（シンクの台）があるとき → アイランド／Ⅱ型に読み直す（parser/kitchenIslands.ts）
  if (ctx) {
    const burners = findLoops(segsU, 120, 330, 200);
    const isl = readKitchenIslands(segsU, rooms, ctx.candidates, mergedItems, burners, level);
    // コの字の造作キッチン（parser/uKitchens.ts）
    const rings = isl.items.some((it) => it.kind === 'kitchen') ? burners : findLoops([...segsU, ...plan.arcs.map((a): Seg => ({ a: a.p0, b: a.p3, width: 0, dashed: false, source: 'stroke' }))], 100, 330, 200);
    const uk = readUKitchens(segsU, rooms, ctx.candidates, rings, isl.items, level);
    mergedItems = uk.items;
    if (g.__ctxTrace) g.__ctxTrace.push(...uk.trace);
    if (g.__ctxTrace) g.__ctxTrace.push(...isl.trace);
  }
  // まっすぐな線だけで描いたソファ（L 字の外形＋背の帯、背と両肘のある長方形）と、そのまわり（ローテーブル・丸いテーブル・斜めの 1 人掛け）。
  // parser/lineSofas.ts。壁掛けテレビ（ソファから見る壁）より先に読む
  if (ctx) {
    const rounds = findLoops(segsU, 550, 1300, 400).filter((lp) => lp.round >= 0.6).map((lp) => ({ x: (lp.minX + lp.maxX) / 2, y: (lp.minY + lp.maxY) / 2, d: Math.max(lp.maxX - lp.minX, lp.maxY - lp.minY) }));
    const ls = readLineSofas(segsU, rooms, ctx.candidates, mergedItems, rounds, level);
    if (ls.items.length || ls.drop.length) mergedItems = [...mergedItems.filter((it) => !ls.drop.includes(it.id)), ...ls.items];
    if (g.__ctxTrace) g.__ctxTrace.push(...ls.trace);
  }
  // 壁に平行な細長い四角 = 壁掛けテレビ（斜めの壁でも。事例02の LDK）
  if (!plan.scan && !plan.loose && !(globalThis as { __NO_WALL_TV?: boolean }).__NO_WALL_TV) {
    const tv = readWallTvs(plan.segs, outWalls, openings, rooms, mergedItems, level, stairs);
    if (tv.items.length) {
      mergedItems = [...mergedItems, ...tv.items];
      if (g.__ctxTrace) g.__ctxTrace.push(...tv.trace);
    }
  }
  // 地下の図に重ねて描かれた上の階の外形（上の notFloorRooms）を部屋の一覧から外す
  if (notFloorRooms.size) {
    for (let i = rooms.length - 1; i >= 0; i--) if (notFloorRooms.has(rooms[i])) rooms.splice(i, 1);
    if (level < 1) warnings.push(`${level}階: 図に重ねて描かれた上の階の外形（室名・戸・窓の無い区画）は、地下の部屋に入れませんでした`);
  }
  // 車の記号からガレージと分かった区画も含める（記号の読み取りの後）
  // ガレージの建て方: 家の外形の中ならビルトイン、外形に接していれば後付け、離れていれば離れのガレージ
  for (const r of rooms) {
    if (r.type !== 'garage' || r.garageKind) continue;
    const c = r.polygon.reduce((a0, q) => ({ x: a0.x + q.x / r.polygon.length, y: a0.y + q.y / r.polygon.length }), { x: 0, y: 0 });
    if (outline.some((l) => pointInPolygon(c, l))) {
      r.garageKind = 'builtin';
      continue;
    }
    let d = Infinity;
    for (const l of outline) for (const q of r.polygon) for (let i = 0; i < l.length; i++) d = Math.min(d, distPointSegment(q, l[i], l[(i + 1) % l.length]));
    r.garageKind = d <= 600 ? 'attached' : 'detached';
  }
  // ビルトインガレージの壁の無い辺（シャッター）に、外壁＋シャッターの開口を足す（壁だけから描き直しても消えないように）
  if (ensureGarageShutters(outWalls, openings, rooms, level, plan.scan || plan.loose ? undefined : plan.segs.filter((sg) => sg.source === 'stroke' && !sg.dashed))) warnings.push(`${level}階: ガレージの壁の無い辺にシャッターを置きました（違えば方眼の「シャッター」で直せます）`);
  // 部屋の名前・帖数を図面の文字で直す（ペットのトイレ・「P」のパントリー・同じ室名の 2 組。roomReadingFixes.ts）
  for (const t of fixRoomReadings(rooms, plan.texts, level)) warnings.push(t);
  // 帖数との照合: 開口付きの壁で分かれた LDK などを同じ部屋に（事例05の ＬＤＫ 24.7 帖 → 15.3 帖 ＋ pantry① 11.8 帖）
  {
    const late = reconcileTatami(rooms, outWalls, openings, level);
    const rec = earlyTatami ? { warnings: [...earlyTatami.warnings, ...late.warnings], renamed: [...earlyTatami.renamed, ...late.renamed] } : late;
    warnings.push(...rec.warnings);
    // 分かれた LDK の区画に役割（キッチン側／リビング側）。図面のキッチンの記号がある方がキッチン側
    for (const t of assignLdkRoles(rooms, rec.renamed, mergedItems, plan.texts)) warnings.push(`${level}階 ${t}`);
  }
  // 天井高の注記（「天井高2.6m」「CH=2400」）はその部屋だけの天井高
  // 室名から分かる床の段差（小上がり畳コーナー +400、ダウンリビング −400）
  for (const r of rooms) {
    const off = floorOffsetByName(r.name);
    if (off != null && r.floorOffset == null) r.floorOffset = off;
  }
  const heightNotes = readFloorHeightNotes({ rooms, walls: outWalls, openings, stairs }, plan.texts, [...plan.segs, ...plan.siteSegs], plan.siteTexts);
  for (const n of heightNotes) if (n.state === 'applied' && n.kind === 'level') notes.push({ text: `${n.rooms![0].name}: 床の高さ ${n.value! > 0 ? '+' : ''}${n.value} mm（図面の注記）`, x: n.rooms![0].x, y: n.rooms![0].y });
  for (const c of applyCeilingNotes(rooms, plan.texts)) {
    const r = rooms.find((x) => x.id === c.roomId)!;
    notes.push({ text: `${r.name}: 天井高 ${c.ch} mm（図面の注記）`, x: r.labelPos.x, y: r.labelPos.y, roomId: r.id });
  }
  // 図面の CH は、その部屋の床からの高さ。3D の高さ（FL から）にそろえる（parser/ceilingLevels.ts）
  for (const t of ceilingsFromFloor(rooms, heightNotes)) (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F ${t}`);
  // ニッチの注記と、壁の中のくぼみの線（parser/nicheMarks.ts）。くぼみの所を素通しの開口と読んでいたら取り消す
  const niche = plan.scan || plan.loose ? null : readNicheMarks([...plan.texts, ...plan.siteTexts.filter((t) => !plan.texts.some((q) => q.str === t.str && Math.hypot(q.x - t.x, q.y - t.y) < 5))], segsU, outWalls, openings, level);
  if (niche) {
    if (niche.openings.length < openings.length) openings.splice(0, openings.length, ...niche.openings);
    heightNotes.push(...niche.notes);
    (globalThis as { __ctxTrace?: string[] }).__ctxTrace?.push(...niche.trace);
  }
  // 戸・シャッター・玄関ドアが読めなかった部屋を常識で補う（事例01: 2 階の洋室・トイレに戸が無い、玄関ドア・シャッターが無い）
  for (const t of hints?.noAutoOpenings ? [] : ensureOpenings(outWalls, openings, rooms, level, { marksDoors: !!hints?.marksDoors })) {
    warnings.push(t);
    const rm = rooms.find((r) => t.startsWith(`${level}階 ${r.name}:`));
    if (rm) notes.push({ text: t.replace(/^\d+階 /, ''), x: rm.labelPos.x, y: rm.labelPos.y, roomId: rm.id });
  }
  // 補ったシャッターを、図面の柱・袖壁（壁の塗り）の間に合わせる
  if (plan.cutPolys?.length && !plan.scan && !plan.loose) fitShuttersToPosts(outWalls, openings, plan.cutPolys, plan.wideMasks);
  const treeCourtList = [...treeCourtRooms].map((i) => rooms[i]);
  // 戸の面していない推定のポーチは、ただの屋外（入隅）。部屋から外す（outdoorZones.ts。区画は屋外のまま = 面する壁は外壁）
  if (level === 1 && !plan.scan && !(globalThis as { __NO_DOORLESS_PORCH?: boolean }).__NO_DOORLESS_PORCH) {
    for (const idx of doorlessInferredPorches(rooms, outWalls, openings).reverse()) {
      const [gone] = rooms.splice(idx, 1);
      warnings.push(`${level}階: 室名の無い屋外の区画（${gone.area.toFixed(1)}㎡）は、戸が面していないので、ポーチにせず建物の外としました。ポーチ・テラスのときは、方眼で部屋を足してください`);
      (globalThis as { __zoneTrace?: string[] }).__zoneTrace?.push(`L${level} 戸の無いポーチを外へ ${gone.area.toFixed(2)}㎡`);
    }
  }
  if ((globalThis as any).__DBG_FURN) (globalThis as any).__DBG_FURN.push(structuredClone({ level, texts: plan.texts, items: mergedItems, candidates: ctx?.candidates ?? [], rooms, segs: segsU, arcs: plan.arcs, symbols }));
  // 斜めの壁に沿った直階段（縦横の段の線だけを見る上の読みでは拾えない。parser/tiltedStairs.ts）
  if (!plan.scan && !plan.loose) {
    const ts = readTiltedStairs(segsU, rooms, plan.texts, stairs, level);
    stairs.push(...ts.stairs);
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(...ts.trace);
  }
  // 階段の脇の、木の色の帯で描いた手すり壁（parser/stairBands.ts）
  if (plan.woodBands?.length && !plan.scan && !plan.loose) {
    const rails = stairSideRails(plan.woodBands, stairs, outWalls, rooms);
    rails.forEach((r, i) => outWalls.push({ id: `F${level}-WB${i + 1}`, a: r.a, b: r.b, thickness: r.thickness, exterior: false, topMm: 1100, drawn: 'thin' }));
    if (rails.length) warnings.push(`${level}階: 階段の脇の、木の色の帯で描かれた ${rails.length} か所を、手すり壁（高さ 1,100mm）として読みました。天井までの壁のときは、3D の「窓・戸」の道具で壁をクリックして高さを直してください`);
  }
  // 設備の点数の読み（部屋の名前・置かれ方・大きさ・形・文字の合計。描き方に頼らない）。parser/fixtureRead.ts
  if (!plan.scan && !plan.loose) {
    const fx = readFixtures(plan.segs, plan.arcs, readingOn('boundaryByFloor') ? asJoined(rooms, outWalls, openings) : rooms, plan.texts, mergedItems, level, inStair, !!plan.traced, (str) => {
      const nm = cleanRoomName(str);
      return nm != null && (classifyRoomName(nm) != null || looksLikeRoomName(nm));
    });
    mergedItems = fx.items;
    notes.push(...fx.notes);
    for (const n of fx.notes) warnings.push(`${level}階 ${n.text}`);
    if (g.__ctxTrace) g.__ctxTrace.push(...fx.trace.map((t) => `点数の読み ${t}`));
    // 棚の注記（可動棚5段・枕棚H1800・固定棚）と、その棚の線。注記は図の外に書いて引出線で指すこともある（parser/shelfMarks.ts）
    const sh = readShelfMarks([...plan.texts, ...plan.siteTexts.filter((t) => !plan.texts.some((q) => q.str === t.str && Math.hypot(q.x - t.x, q.y - t.y) < 5))], segsU, rooms, mergedItems, level);
    mergedItems = sh.items;
    if (g.__ctxTrace) g.__ctxTrace.push(...sh.trace);
  }
  // 天井の凹み（カーテンBOX・折上げ天井の文字と破線）。parser/ceilingMarks.ts
  const recess = plan.scan || plan.loose ? null : readCeilingMarks(plan.texts, segsU, rooms, outWalls, level);
  if (g.__ctxTrace && recess) g.__ctxTrace.push(...recess.trace);
  if (!plan.scan && !plan.loose) {
    domaBeforeStairs(rooms, stairs, plan.texts, plan.segs);
  }
  const floorOut: Floor = {
    level,
    elevation: 0,
    height: defaultStorey(),
    ceilingHeight: plan.scan || plan.loose ? 2400 : floorCeilingOf(rooms, 2400),
    walls: outWalls,
    openings,
    rooms,
    stairs,
    outline,
    planItems: mergedItems.length ? mergedItems : undefined,
    symbolCandidates: ctx?.candidates.length ? ctx.candidates : undefined,
    ...(heightNotes.length ? { heightNotes } : {}),
    ...(recess?.recesses.length ? { ceilingRecesses: recess.recesses } : {}),
    ...(niche?.niches.length ? { niches: niche.niches } : {}),
    exterior: sym.exterior.cars.length || sym.exterior.trees.length ? sym.exterior : undefined,
    notes: notes.length ? notes : undefined,
  };
  floorStairMarks.set(floorOut, {
    up: plan.texts.filter((t) => parseStairMark(t.str) === 'up').map((t) => ({ x: t.x, y: t.y })),
    down: plan.texts.filter((t) => parseStairMark(t.str) === 'down').map((t) => ({ x: t.x, y: t.y })),
  });
  if (treeCourtList.length) treeCourtsOf.set(floorOut, treeCourtList);
  stairRoomSplitters.set(floorOut, () => {
    // 部屋の一覧が差し替えられていたら（離れの統合など）触らない
    if (floorOut.rooms === rooms) {
      splitStairs(floorOut.stairs.filter((s) => !s.tilt));
      // 階段を分けたあと、階段の上にしか文字の無い名前（ホール・吹抜 の「吹抜」）をホールから外す（roomReadingFixes.ts）
      dropStrayNameParts(rooms, plan.texts);
      dropStairNamePart(rooms, floorOut.stairs.filter((s) => !s.tilt));
      // 階段の範囲の中に残った名前の無い区画は、階段の吹抜（roomReadingFixes.ts）
      voidInsideStairs(rooms, floorOut.stairs.filter((s) => !s.tilt));
    }
    (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F 階段を分けた後: ${rooms.map((r) => `${r.name}:${(r.area / 1.62).toFixed(1)}[${r.polygon.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(' ')}]`).join(' | ')}`);
  });
  (globalThis as { __roomTrace?: string[] }).__roomTrace?.push(`${level}F buildFloor: ${rooms.map((r) => `${r.name}:${(r.area / 1.62).toFixed(1)}[${r.polygon.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(' ')}]`).join(' | ')}`);
  return floorOut;
}

/** 階ごとの「階段を隣の部屋から分ける」処理（buildFloor が登録する。升目を持っているので、座標を動かす前に呼ぶ） */
const stairRoomSplitters = new WeakMap<Floor, () => void>();

/**
 * LDK・ホール・パントリーと一続きに読めた階段を、「階段」という別の部屋に分ける（その階の rooms を書き換える）。
 * 上下階で階段の範囲をそろえた後・格子へ寄せる前に 1 回だけ呼ぶ
 */
export function splitStairRooms(f: Floor): void {
  const run = stairRoomSplitters.get(f);
  if (!run) return;
  stairRoomSplitters.delete(f);
  run();
}

/** 方位記号から真北を読む（north.ts）。候補の点数がいちばん高いものを返す */
export function detectCompass(p: PageMm): number | null {
  const tr = (globalThis as { __compassTrace?: string[] }).__compassTrace;
  const cands = northCandidates(p, tr);
  const c = cands[0];
  tr?.push(...cands.map((o) => `${o.how} deg=${o.deg} score=${o.score} at=(${o.at.x.toFixed(0)},${o.at.y.toFixed(0)})`));
  return c && c.score >= 3 ? c.deg : null;
}

export function detectNorth(pages: PageMm[]): number | null {
  const c = pickNorth(pages);
  return c ? c.deg : null;
}

/**
 * 部屋の形をした塗り: 頂点が少なく、辺が 45° の倍数の向き。
 * カラー平面図の床のグラデーション（同心円の塗り）や家具の曲線は除く。
 */
function isRoomShaped(poly: Vec2[]): boolean {
  // ほぼ同じ点の重複を除く
  const pts = poly.filter((q, i) => i === 0 || Math.hypot(q.x - poly[i - 1].x, q.y - poly[i - 1].y) > 30);
  if (pts.length < 3 || pts.length > 14) return false;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 30) continue;
    const deg = (((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) % 45 + 45) % 45;
    if (Math.min(deg, 45 - deg) > 3) return false;
  }
  return true;
}

/** 細長い帯状の塗り（手すり壁・腰壁・曲面の壁など）: 幅 40〜180mm、長さ 600mm 以上 */
function isStripFill(poly: Vec2[]): boolean {
  const area = Math.abs(polygonArea(poly));
  let per = 0;
  for (let i = 0; i < poly.length; i++) per += Math.hypot(poly[(i + 1) % poly.length].x - poly[i].x, poly[(i + 1) % poly.length].y - poly[i].y);
  if (per < 1200) return false;
  const width = (2 * area) / per;
  return width >= 40 && width <= 180 && per / 2 >= 600;
}

/** 塗りの太さ（面積 ÷ 周長の半分）。細長い帯なら幅、矩形なら 幅×長さ÷(幅+長さ) */
export function fillWidth(poly: Vec2[]): number {
  let per = 0;
  for (let i = 0; i < poly.length; i++) per += Math.hypot(poly[(i + 1) % poly.length].x - poly[i].x, poly[(i + 1) % poly.length].y - poly[i].y);
  return per > 0 ? (2 * Math.abs(polygonArea(poly))) / per : 0;
}

/** 壁の塗りとして扱う太さの上限 (mm)。壁の塗りは壁の厚み（提案図で 40〜120mm、RC・1/50 でも 250mm まで）しか無い */
const WALL_FILL_MAX_W = 260;
/** これより太い塗りは、壁の色でも壁として塗らない（部屋・造作の塗り。600 角の柱は 300 なので壁のまま） */
const WALL_FILL_FAT_W = 400;

/**
 * 壁の塗りの色: その色の塗りの頂点の大半が検出した壁の上にあり、塗りの大半が壁の厚みしか無い色。
 *
 * 部屋の形の塗りも頂点は壁の上にあるので、太さで見分ける。奥行 455mm の収納の塗りは太さ 300〜340mm になる
 * （事例03: 収納 5 か所を桃色で塗った図面で、桃色が「壁の色」になり、物入・パントリーがまるごと壁として塗られて部屋が消えていた）。
 * 室名・帖数の入った塗りは部屋なので、1 つでもあればその色は壁の色ではない
 */
export function wallFillColors(fills: { poly: Vec2[]; color: string }[], walls: { a: Vec2; b: Vec2; d: number }[], labelPoints: Vec2[] = []): Set<string> {
  const stat = new Map<string, { n: number; on: number; polys: number; thin: number; room: boolean }>();
  for (const f of fills) {
    const st = stat.get(f.color) ?? { n: 0, on: 0, polys: 0, thin: 0, room: false };
    st.polys++;
    const wd = fillWidth(f.poly);
    if (wd > 0 && wd <= WALL_FILL_MAX_W) st.thin++;
    else if (!st.room && wd > WALL_FILL_MAX_W && labelPoints.length) {
      const bb = bboxOf(f.poly);
      if (labelPoints.some((t) => t.x > bb.minX && t.x < bb.maxX && t.y > bb.minY && t.y < bb.maxY && pointInPolygon(t, f.poly))) st.room = true;
    }
    for (const q of f.poly) {
      st.n++;
      if (walls.some((w) => distPointSegment(q, w.a, w.b) <= w.d / 2 + 40)) st.on++;
    }
    stat.set(f.color, st);
  }
  const out = new Set<string>();
  for (const [c, st] of stat) if (st.polys >= 5 && !st.room && st.on / st.n >= 0.6 && st.thin / st.polys >= 0.6) out.add(c);
  // 壁を灰色で塗り、手すり壁・腰壁（切られない低い壁）を木の色の帯で描き分けた図: 木の色の帯も壁の線の上に並ぶので数の上では「壁の色」になるが、
  // 天井までの壁ではない。木の色ではない壁の色がほかに（同じ数以上）あれば、木の色は壁の色にしない
  // （吹抜・階段を囲む手すり壁が、3D で天井までの壁になっていた）。元の動きに戻す切り替え: globalThis.__NO_WOOD_NOT_WALL
  if (!(globalThis as { __NO_WOOD_NOT_WALL?: boolean }).__NO_WOOD_NOT_WALL) {
    const solid = Math.max(0, ...[...out].filter((c) => !isWoodFillColor(c)).map((c) => stat.get(c)!.polys));
    for (const c of [...out]) if (isWoodFillColor(c) && stat.get(c)!.polys <= solid) out.delete(c);
  }
  return out;
}

/**
 * 壁ではない塗りの色: 壁の色でなく、その色の塗りの面積の 7 割以上が「太い塗り」（部屋・階段の段・造作・家具の形）の色。
 * 細い帯ばかりの色（柱・腰壁・手すり壁かもしれない）は入れない
 */
export function softFillColors(fills: { poly: Vec2[]; color: string }[], wallColors: Set<string>): Set<string> {
  const stat = new Map<string, { fat: number; all: number }>();
  for (const f of fills) {
    if (wallColors.has(f.color)) continue;
    const st = stat.get(f.color) ?? { fat: 0, all: 0 };
    const a = Math.abs(polygonArea(f.poly));
    st.all += a;
    if (fillWidth(f.poly) > WALL_FILL_MAX_W) st.fat += a;
    stat.set(f.color, st);
  }
  const out = new Set<string>();
  for (const [c, st] of stat) if (st.all > 0 && st.fat / st.all >= 0.7) out.add(c);
  return out;
}

/**
 * 図面に描かれた壁（壁の色の細長い塗り）を、検出した壁がどれだけ説明しているか:
 * 塗りの長い辺（300 mm 以上）の上の点（1/4・1/2・3/4）のうち、検出した壁の面の近くにある点の数
 */
export function wallStripCoverage(fills: { poly: Vec2[]; color: string }[], wallColors: Set<string>, walls: { a: Vec2; b: Vec2; d: number }[]): { n: number; on: number } {
  let n = 0;
  let on = 0;
  for (const f of fills) {
    if (!wallColors.has(f.color)) continue;
    const wd = fillWidth(f.poly);
    if (wd <= 0 || wd > WALL_FILL_MAX_W) continue;
    for (let i = 0; i < f.poly.length; i++) {
      const a = f.poly[i];
      const b = f.poly[(i + 1) % f.poly.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 300) continue;
      for (const t of [0.25, 0.5, 0.75]) {
        const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        n++;
        if (walls.some((w) => distPointSegment(q, w.a, w.b) <= w.d / 2 + 40)) on++;
      }
    }
  }
  return { n, on };
}

/**
 * ページが何の図面か（見出しと室名から）。
 * 事例01 1st プラン: 2 ページ目の立面図 4 面の外壁の線が平面図の区画のように見え、3〜7 階として読まれていた（「4 階・6 階」が残った）。
 * - elevation: 「立面図・断面図・矩計図・展開図」の見出しがあり「平面図」が無く、室名がほとんど無い → 平面図としては読まない（高さの寸法は別に読む）
 * - other: 他のページに室名があるのに、このページには室名も「平面図」の見出しも無い（表・図面枠・配置図など）
 * - plan: それ以外
 */
export function pageDrawingKind(texts: { str: string }[], opts: { raster?: boolean; traced?: boolean; docHasRooms: boolean; multiPage: boolean }): 'plan' | 'elevation' | 'other' {
  if (opts.raster) return 'plan';
  const norm = texts.map((t) => normalizeText(t.str));
  const hasPlanTitle = norm.some((s) => /平面図|平面|PLAN/.test(s));
  const hasElevTitle = norm.some((s) => /立面図|断面図|矩計図|展開図/.test(s));
  const roomTextN = texts.filter((t) => classifyRoomName(t.str) != null || parseAreaLabel(t.str) != null).length;
  if (hasElevTitle && !hasPlanTitle && roomTextN < 3) return 'elevation';
  // 断面図は室名がたくさん入る。題が断面・矩計（英語の SECTION も）か、斜線制限の線が 2 本以上書いてあり、平面図の題も階の題も無ければ平面図ではない
  // （3 階建ての断面図を「5 階」の平面図と読み、家の上に浮いた階ができていた）
  if (readingOn('sectionSheet') && !hasPlanTitle && !texts.some((t) => parseFloorTitle(t.str) != null)) {
    const sectionTitle = norm.some((s) => /断面図|矩計図|^SECTION|^ELEVATION/.test(s));
    const limits = norm.filter((s) => /^(道路|隣地|北側|高度(地区)?)斜線/.test(s)).length;
    if (sectionTitle || limits >= 2) return 'elevation';
  }
  // 画像の図面の立面図は、窓の脇に室名を書いた物も室名として読める。立面図の題が 2 つ以上あれば立面図のページ（切り替え: globalThis.__NO_SCAN_ELEV_PAGE）
  if (opts.traced && !hasPlanTitle && !(globalThis as { __NO_SCAN_ELEV_PAGE?: boolean }).__NO_SCAN_ELEV_PAGE && norm.filter((s) => /^[東西南北].*立面図$/.test(s)).length >= 2) return 'elevation';
  if (opts.multiPage && opts.docHasRooms && roomTextN === 0 && !hasPlanTitle) return 'other';
  return 'plan';
}

/** 同じページに平面図と立面図が並ぶとき: 区画にいちばん近い図面名が「立面図・断面図」なら、その区画は平面図ではない */
function nearestTitleIsElevation(bbox: BBox, texts: MmText[]): boolean {
  const w = bbox.maxX - bbox.minX;
  const hgt = bbox.maxY - bbox.minY;
  let best: { d: number; elev: boolean } | null = null;
  for (const t of texts) {
    const s = normalizeText(t.str);
    const elev = /立面図|断面図|矩計図|展開図/.test(s);
    if (!elev && !/平面図|PLAN/.test(s)) continue;
    const dx = Math.max(0, bbox.minX - t.x, t.x - bbox.maxX);
    const dy = Math.max(0, bbox.minY - t.y, t.y - bbox.maxY);
    if (dx > w * 0.3 || dy > hgt * 0.8) continue;
    const d = dx * 3 + dy;
    if (!best || d < best.d) best = { d, elev };
  }
  return !!best?.elev;
}

export interface DetectPlansOptions {
  /** 実施図（平面詳細図）で 90mm 未満の線の対を壁にしない（既定 true）。false で今までの読み方。ページの番号の集まりなら、そのページだけ */
  detailMin?: boolean | ReadonlySet<number>;
  /** 実施図のページがあったか（呼び出し側が読み方を比べるため） */
  seen?: { detail: boolean; pages?: number[] };
}

/**
 * 平面詳細図は、室名をそろった大きさで書き、造作・下地の注記を小さく書く。注記にも室名の語が入る（「脱衣室全体に…」「玄関収納 L1600」）ので、
 * 室名の大きさ（はっきりした室名の中央値）より 2 割以上小さい室名らしい文字は、室名の候補から外す。元の動きに戻す切り替え: globalThis.__NO_SMALL_NOTES
 */
export function dropSmallNotes(texts: MmText[]): MmText[] {
  if ((globalThis as { __NO_SMALL_NOTES?: boolean }).__NO_SMALL_NOTES) return texts;
  const nameOf = (t: MmText) => cleanRoomName(t.str);
  const sizes = texts.filter((t) => { const n = nameOf(t); return n != null && n.length <= 6 && classifyRoomName(n) != null; }).map((t) => t.size).sort((a, b) => a - b);
  if (sizes.length < 4) return texts;
  const lim = sizes[sizes.length >> 1] * 0.8;
  return texts.filter((t) => {
    if (t.size >= lim || parseAreaLabel(t.str) != null || parseStairMark(t.str) != null) return true;
    const n = nameOf(t);
    return n == null || (classifyRoomName(n) == null && !looksLikeRoomName(n));
  });
}

/**
 * 図面に散らばった記号の 1 文字（煙感知器の S・スイッチの W など）は室名ではない: 英字 1 字の同じ文字が 3 つ以上あれば外す。
 * 切り替え: globalThis.__NO_SYMBOL_LETTER
 */
export function dropSymbolLetters(texts: MmText[]): MmText[] {
  if ((globalThis as { __NO_SYMBOL_LETTER?: boolean }).__NO_SYMBOL_LETTER) return texts;
  const n = new Map<string, number>();
  const key = (t: MmText) => t.str.normalize('NFKC').trim().toUpperCase();
  for (const t of texts) if (/^[A-Z]$/.test(key(t))) n.set(key(t), (n.get(key(t)) ?? 0) + 1);
  return texts.filter((t) => (n.get(key(t)) ?? 0) < 3);
}

export function detectPlans(pages: PageMm[], warnings: string[], dopts: DetectPlansOptions = {}): PlanData[] {
  const plans: PlanData[] = [];
  // 面積表の領域名（中庭）を、同じ記号（A3 など）のある区画の室名として足す
  pages = pages.map((pg) => withAreaLegendNames(pg, warnings));
  const pageWallsOf = new Map<number, WWall[]>();
  const isRoomText = (t: MmText) => classifyRoomName(t.str) != null || parseAreaLabel(t.str) != null;
  const docHasRooms = pages.some((pg) => pg.texts.some(isRoomText));
  // 図面枠の「図面名」が平面図以外（配置図・求積図・立面図・断面図・展開図・仕上表…）のページは、他に平面図のページがあれば読まない
  // （意匠図一式で、建物の形と室名の入った配置図が「3 階」として読まれていた）
  const tbKind = pages.map((pg) => titleBlockKind(pg.texts));
  const NOT_PLAN = new Set(['site', 'area', 'elevation', 'section', 'interior', 'finish', 'fixture', 'location', 'index', 'roof', 'structure']);
  const hasPlanPage = pages.some((pg, i) => tbKind[i] === 'plan' || (tbKind[i] == null && pg.texts.some(isRoomText)));
  for (const page of pages) {
    const tk = tbKind[pages.indexOf(page)];
    if (tk && NOT_PLAN.has(tk) && hasPlanPage && pages.length > 1) {
      warnings.push(`${page.pageIndex + 1}ページ目: 図面名が「${PAGE_KIND_LABEL[tk as keyof typeof PAGE_KIND_LABEL]}」のページなので平面図としては読みません`);
      continue;
    }
    const kind = pageDrawingKind(page.texts, { raster: !!page.rasterMask, traced: !!page.traced, docHasRooms, multiPage: pages.length > 1 });
    if (kind === 'elevation') {
      warnings.push(`${page.pageIndex + 1}ページ目: 立面図・断面図のページなので平面図としては読みません（高さの寸法は使います）`);
      continue;
    }
    if (kind === 'other') {
      warnings.push(`${page.pageIndex + 1}ページ目: 室名の無いページ（表・図面枠・配置図など）は平面図としては読みません`);
      continue;
    }
    const pageExt =
      page.segs.length >= 50 || !page.rasterMask
        ? bboxOf(page.segs.flatMap((sg) => [sg.a, sg.b]))
        : { minX: 0, minY: 0, maxX: page.rasterMask.w * page.rasterMask.res, maxY: page.rasterMask.h * page.rasterMask.res };
    // ご契約後の実施図（平面詳細図 1/50）: 壁は「仕上げ・下地（約 50mm）・柱」の多重の線で描かれ、50mm の板の対まで壁と読むと
    // 壁が二重・三重になり、間に細い区画と偽の戸ができる（事例38・事例15・事例12・事例13）。この図面では 90mm 未満の対を壁にしない
    const detailPage = page.texts.some((t) => /平面詳細図|詳細平面図/.test(t.str.replace(/\s/g, '')));
    if (detailPage && dopts.seen) {
      dopts.seen.detail = true;
      dopts.seen.pages?.push(page.pageIndex);
    }
    const detailPlan = detailPage && (typeof dopts.detailMin === 'object' ? dopts.detailMin.has(page.pageIndex) : dopts.detailMin !== false) && !(globalThis as { __NO_DETAIL_MIN?: boolean }).__NO_DETAIL_MIN;
    const regular = readingOn('regularLines') && !page.traced ? regularLines(page.segs) : null;
    const wallSegs = regular?.size ? page.segs.filter((_, i) => !regular.has(i)) : page.segs;
    const solidBand = readingOn('solidWalls') && !page.traced && !page.wavy ? solidBandTest(page.fills) : null;
    const det0 = detectWalls(wallSegs, page.arcs, { ...(solidBand ? { solidBand } : {}), ...(page.wavy ? { wavy: true } : {}), ...((globalThis as { __wallBands?: boolean }).__wallBands ? { bands: true } : {}), ...(page.framed ? { fillWalls: page.framed, panels: page.framedDoors, sashes: page.framedSashes } : detailPlan ? { minThickness: 90 } : {}) }, page.masks);
    let ww = makeWalls(det0);
    // 開口を白抜きで描く図面か（読めなかった白抜きの位置つき）。壁を読み直したら、その結果のものに替える
    let maskInfo: { style: boolean; missed: Vec2[] } = { style: !!det0.maskStyle, missed: det0.maskMissed ?? [] };
    // 外壁の外側に重ねて描いた帯（ふかし。壁にしていない）: この帯の塗り・白抜きは、壁の升目にも塗らない
    let skinBands = det0.skinBands ?? [];
    joinWalls(ww, page.wavy);
    let groups = clusterPlans(ww, pageExt);
    if (!groups.length && page.framed) {
      const read = (openings: typeof det0.openings) => {
        const w = makeWalls({ ...det0, openings });
        joinWalls(w);
        return w;
      };
      const rest = cutPlanBridge(det0.openings, (o) => clusterPlans(read(o), pageExt));
      if (rest) {
        ww = read(rest);
        groups = clusterPlans(ww, pageExt);
      }
    }
    let sketchHeavy: Seg[] | null = null;
    let loose = false;
    let scan = false;
    // スキャン図面: 画像の太い線から壁を検出する
    if (!groups.length && page.rasterMask) {
      // 細い線は画像の段階で消してあるので、残った帯はすべて壁（最小の厚みは画素数で決める）
      const det2 = detectWallsRasterAuto(page.rasterMask, { closeRadius: 1, minThickness: page.rasterMask.res * 2.5, maxThickness: 400 });
      if (det2) {
        const w2all = makeWalls(det2);
        joinWalls(w2all);
        const w2 = (globalThis as { __NO_SCAN_DEBRIS?: boolean }).__NO_SCAN_DEBRIS ? w2all : dropScanDebris(w2all);
        // 途切れた外壁を、図面の線の続く所だけつなぐ（外周が開くと、床も屋根も無い板だけの家が立つ。scanOutline.ts）
        const outer = traceScanOutline(w2, page.rasterMask, collinearGaps(w2, 6500, 90));
        if (outer.length) {
          w2.push(...outer);
          joinWalls(w2);
          (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(...outer.map((w) => `外周 ${Math.round(w.a.x)},${Math.round(w.a.y)}-${Math.round(w.b.x)},${Math.round(w.b.y)} 窓 ${w.openings.map((q) => Math.round(q.t1 - q.t0)).join('/') || '-'}`));
        }
        const g2 = clusterPlans(w2, pageExt, 1200, 600);
        if (g2.length) {
          ww = w2;
          groups = g2;
          loose = true;
          scan = true;
        }
      }
    }
    // 平行線として壁が取れない図面（手描き風の線・揺れのある線）は、太線を画像にして帯として検出する
    if (!groups.length) {
      const det2 = rasterWallDetection(page);
      if (det2) {
        const w2 = makeWalls(det2);
        joinWalls(w2);
        // 窓などで壁が途切れやすいので、近い図はまとめる
        const g2 = clusterPlans(w2, pageExt, 1200, 600, page.segs.filter((sg) => sg.source === 'stroke'));
        if (g2.length) {
          ww = w2;
          groups = g2;
          loose = true;
          const st = page.segs.filter((sg) => !sg.dashed && sg.source === 'stroke');
          const hT = heavyWidthThreshold(st);
          sketchHeavy = hT == null ? st : st.filter((sg) => sg.width >= hT);
        }
      }
    }
    if ((globalThis as any).__DBG_PLANS) {
      ((globalThis as any).__DBG_PAGES ??= []).push(page);
      ((globalThis as any).__DBG_CLUSTERS ??= []).push(...groups.map((g) => ({ page: page.pageIndex, walls: g })));
      ((globalThis as any).__DBG_WALLS ??= []).push({ page: page.pageIndex, walls: ww.map((w) => ({ a: w.a, b: w.b, d: w.d })), ext: pageExt, texts: page.texts.filter((t) => /階|平面|プラン|提案/.test(t.str)).map((t) => ({ x: Math.round(t.x), y: Math.round(t.y), s: t.str })) });
      const lens = ww.map((w) => w.t1 - w.t0);
      console.log('walls', ww.length, 'len<300', lens.filter((l) => l < 300).length, '<1000', lens.filter((l) => l >= 300 && l < 1000).length, '>=1000', lens.filter((l) => l >= 1000).length, 'd', ww.slice(0, 12).map((w) => Math.round(w.d)).join('/'));
    }
    const roomLabelPts = page.texts.filter(isRoomText).map((t) => ({ x: t.x, y: t.y }));
    let wallColors = wallFillColors(page.colorFills, ww, roomLabelPts);
    // 壁を色の塗りで描く図面: 図面に描かれた壁（壁の色の細長い塗り）を取りこぼしていたら、
    // 壁ではない色（部屋・階段の段・造作）の塗りの輪郭を壁面の候補から外して読み直す。
    // 壁の両側に階段の色の帯が並ぶ所で、本物の壁の線の組が「帯に挟まれた入れ子」として捨てられる（事例06 2 階:
    // 寝室と階段ホールの間の壁 4.6 m と、2 つの階段の間の壁・引込み戸が消えていた）。取りこぼしの無い図面は 1 回目のまま
    if (wallColors.size && !loose && !scan && !(globalThis as { __NO_SOFT_FILLS?: boolean }).__NO_SOFT_FILLS) {
      const soft = softFillColors(page.colorFills, wallColors);
      const cov1 = wallStripCoverage(page.colorFills, wallColors, ww);
      if (soft.size && cov1.n >= 20 && cov1.on < cov1.n) {
        const det2 = detectWalls(wallSegs, page.arcs, { ...(solidBand ? { solidBand } : {}), ...(page.wavy ? { wavy: true } : {}), ...((globalThis as { __wallBands?: boolean }).__wallBands ? { bands: true } : {}), ...(page.framed ? { fillWalls: page.framed, panels: page.framedDoors, sashes: page.framedSashes } : {}), softFillColors: soft }, page.masks);
        const ww2 = makeWalls(det2);
        joinWalls(ww2, page.wavy);
        const cov2 = wallStripCoverage(page.colorFills, wallColors, ww2);
        (globalThis as { __softTrace?: string[] }).__softTrace?.push(`p${page.pageIndex + 1} 壁の塗りの縁 ${cov1.n} 点: 1 回目 ${cov1.on}・読み直し ${cov2.on}（壁 ${ww.length} → ${ww2.length}）soft=${[...soft].join(',')}`);
        // 読み直しのほうが、描かれた壁を 1% 以上多く説明できるときだけ切り替える
        if (cov2.on > cov1.on + Math.max(2, cov1.n * 0.01)) {
          const g2 = clusterPlans(ww2, pageExt);
          // 1 つの階が、壁の読めない所で分かれて 2 つの図に数えられていることがある（読み直すと 1 つにつながって、図の数は減る）。
          // 図の数ではなく、室名の数で確かめる（keepsPlans）
          const named = (gs: WWall[][]) => gs.map((g) => { const b = bboxOf(g.flatMap((w) => [w.a, w.b])); return roomLabelPts.filter((t) => t.x > b.minX && t.x < b.maxX && t.y > b.minY && t.y < b.maxY).length; });
          const [n1, n2] = [named(groups), named(g2)];
          (globalThis as { __softTrace?: string[] }).__softTrace?.push(`図 ${n1.join('/')} → ${n2.join('/')}`);
          if (g2.length >= groups.length || keepsPlans(n1, n2)) {
            ww = ww2;
            groups = g2;
            maskInfo = { style: !!det2.maskStyle, missed: det2.maskMissed ?? [] };
            skinBands = det2.skinBands ?? [];
            wallColors = wallFillColors(page.colorFills, ww, roomLabelPts);
          }
        }
      }
    }
    // 破断線などで面の線が途切れた壁を、壁の色の塗りが続く所まで伸ばす（wallFillExtend.ts）
    if (!loose && !scan && extendWallsAlongFills(ww, page.fills, wallColors, page.masks)) joinWalls(ww, page.wavy);
    // 確かめ用: 壁の色ではない細長い帯の塗り（框・笠木・カウンター・手すり）。globalThis.__stripTrace に配列を置くと入る
    const stripTrace = (globalThis as { __stripTrace?: string[] }).__stripTrace;
    if (stripTrace) {
      const softC = softFillColors(page.colorFills, wallColors);
      for (const f of page.colorFills) {
        if (wallColors.has(f.color) || !isStripFill(f.poly)) continue;
        const bb = bboxOf(f.poly);
        stripTrace.push(`p${page.pageIndex + 1} ${f.color}${softC.has(f.color) ? '(soft)' : ''} 幅 ${Math.round(fillWidth(f.poly))} 範囲 ${Math.round(bb.maxX - bb.minX)}×${Math.round(bb.maxY - bb.minY)} @${Math.round(bb.minX)},${Math.round(bb.minY)} 頂点 ${f.poly.length}`);
      }
    }
    if (!scan) groups = splitStackedPlans(groups, page.texts, pageExt);
    if (!groups.length && !page.rasterMask) warnings.push(`${page.pageIndex + 1}ページ目: 平面図の壁を検出できませんでした`);
    if (!loose && !scan) pageWallsOf.set(page.pageIndex, ww);
    // 平面図でないもの（立面図・図面枠・表・カタログ）を除く
    const pageHasRooms = page.texts.some(isRoomText);
    const boxes = groups.map((g) => bboxOf(g.flatMap((w) => [w.a, w.b])));
    const ext = pageExt;
    const inside = (a: BBox, b: BBox) => a.minX >= b.minX - 50 && a.maxX <= b.maxX + 50 && a.minY >= b.minY - 50 && a.maxY <= b.maxY + 50;
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const bbox = boxes[gi];
      // 他の図を丸ごと囲む（図面枠・敷地の枠など）、ページ全体に広がる枠
      const dbg = (globalThis as any).__DBG_PLANS;
      if (dbg) console.log('cluster', gi, g.length, Math.round(bbox.maxX - bbox.minX), Math.round(bbox.maxY - bbox.minY), 'ext', Math.round(ext.maxX - ext.minX), Math.round(ext.maxY - ext.minY), 'contains', boxes.some((b, j) => j !== gi && inside(b, bbox)));
      if (boxes.some((b, j) => j !== gi && inside(b, bbox))) continue;
      if (bbox.maxX - bbox.minX > (ext.maxX - ext.minX) * 0.8 && bbox.maxY - bbox.minY > (ext.maxY - ext.minY) * 0.8) continue;
      // 室名・帖数が1つも無い（立面図・表など）
      const roomTexts = page.texts.filter((t) => t.x > bbox.minX && t.x < bbox.maxX && t.y > bbox.minY && t.y < bbox.maxY && isRoomText(t)).length;
      // 骨組み（柱・間柱）から壁を読んだページは、室名が無くても平面図（電灯・設備の図は室名を書かないことがある）。ページでいちばん大きい図だけ
      const framedMain = !!page.framed && groups.every((q) => q.length <= g.length) && !boxes.some((b) => page.texts.some((t) => t.x > b.minX && t.x < b.maxX && t.y > b.minY && t.y < b.maxY && isRoomText(t)));
      if (pageHasRooms && roomTexts === 0 && !framedMain) continue;
      // 平面図と立面図が同じページに並ぶ図面: 立面図の見出しが付く区画は読まない
      if (roomTexts === 0 && nearestTitleIsElevation(bbox, page.texts)) continue;
      const margin = 400;
      const inBox = (x: number, y: number, m: number) => x > bbox.minX - m && x < bbox.maxX + m && y > bbox.minY - m && y < bbox.maxY + m;
      const texts0 = page.texts.filter((t) => inBox(t.x, t.y, margin));
      const texts = dropSymbolLetters(page.framed ? dropSmallNotes(texts0) : texts0);
      const segs = page.segs.filter((s) => inBox((s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2, margin));
      const siteTexts = page.texts.filter((t) => inBox(t.x, t.y, 30000));
      const siteSegs = page.segs.filter((s) => inBox(s.a.x, s.a.y, 30000) || inBox(s.b.x, s.b.y, 30000));
      // ふかしの帯の中に収まる塗り・白抜き（帯の厚み ±12mm・長さ ±60mm の中）
      const inSkin = (poly: Vec2[]) =>
        skinBands.some((sb) => {
          const L = Math.hypot(sb.b.x - sb.a.x, sb.b.y - sb.a.y) || 1;
          const u = { x: (sb.b.x - sb.a.x) / L, y: (sb.b.y - sb.a.y) / L };
          return poly.every((q) => {
            const t = (q.x - sb.a.x) * u.x + (q.y - sb.a.y) * u.y;
            const o = Math.abs(-(q.x - sb.a.x) * u.y + (q.y - sb.a.y) * u.x);
            return t >= -60 && t <= L + 60 && o <= sb.d / 2 + 12;
          });
        });
      const wallPolys = page.colorFills
        // 壁の色でも、太い塗り（部屋・造作の形）は壁として塗らない
        .filter((f) => f.poly.every((q) => inBox(q.x, q.y, margin)) && ((wallColors.has(f.color) && fillWidth(f.poly) <= WALL_FILL_FAT_W) || isStripFill(f.poly)) && !inSkin(f.poly))
        .map((f) => f.poly);
      const cutPolys = page.colorFills.filter((f) => wallColors.has(f.color) && fillWidth(f.poly) <= WALL_FILL_FAT_W && f.poly.every((q) => inBox(q.x, q.y, margin)) && !inSkin(f.poly)).map((f) => f.poly);
      // （シャッターの白抜きは、両脇の枠の形が付いて 13 点になるので、窓の白抜き（12 点まで）とは別に拾う）
      const wideMasks = page.fills.filter((f) => /^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(f.color ?? '') && f.polygon.length >= 4 && f.polygon.length <= 20).map((f) => f.polygon).filter((poly) => {
        if (!poly.every((q) => inBox(q.x, q.y, margin))) return false;
        // いちばん長い辺の向きで測る（斜めの壁の白抜きは、外接四角では太さが分からない）
        let long = 0;
        let u = { x: 1, y: 0 };
        poly.forEach((q, k) => {
          const r = poly[(k + 1) % poly.length];
          const l = Math.hypot(r.x - q.x, r.y - q.y);
          if (l > long) (long = l), (u = { x: (r.x - q.x) / l, y: (r.y - q.y) / l });
        });
        const os = poly.map((q) => -q.x * u.y + q.y * u.x);
        const thin = Math.max(...os) - Math.min(...os);
        return long >= 1800 && thin >= 40 && thin <= 400;
      });
      const sashPolys = page.masks.filter((poly) => {
        if (!poly.every((q) => inBox(q.x, q.y, margin)) || inSkin(poly)) return false;
        const b = bboxOf(poly);
        const w = b.maxX - b.minX;
        const h = b.maxY - b.minY;
        const thin = Math.min(w, h);
        const long = Math.max(w, h);
        return thin >= 40 && thin <= 220 && long >= 500;
      });
      const labelTexts = texts.filter((t) => {
        const nm = cleanRoomName(t.str);
        return (nm && classifyRoomName(nm) != null) || parseAreaLabel(t.str) != null || /階段/.test(t.str);
      });
      // グラデーションは同じ部屋の中で少しずつ小さくなる矩形の重ね塗りで描かれるので、
      // 同じ室名を含む入れ子の塗りは一番外側だけを使う
      const roomFills: Vec2[][] = [];
      const cand = page.colorFills
        .filter((f) => !wallColors.has(f.color) && !isStripFill(f.poly) && f.poly.every((q) => inBox(q.x, q.y, margin)))
        .map((f) => ({ poly: f.poly, area: Math.abs(polygonArea(f.poly)) / 1e6, bb: bboxOf(f.poly) }))
        .filter((c) => c.area >= 0.6 && c.area <= 150 && isRoomShaped(c.poly))
        .map((c) => ({ ...c, labels: labelTexts.filter((t) => pointInPolygon({ x: t.x, y: t.y }, c.poly)) }))
        // 80㎡ を超える塗りは車庫・カーポートだけ
        .filter((c) => c.labels.length && (c.area <= 80 || c.labels.some((t) => classifyRoomName(t.str) === 'garage')))
        // 段の線が並ぶ小さな塗りは、階段の 1 列を塗った物。「階段」のほかの室名（隣のホールなど）の文字が列の上に掛かって書かれていても、
        // その部屋の塗りではないので、輪郭を部屋の区切りにしない（木の色で塗った回り階段: 昇り始めの列が「ホール 0.4 帖」になり、段の線が区切りの升目に入って階段が読めなかった）。
        // 元の動きに戻す切り替え: globalThis.__NO_STAIR_FILL_ROOM
        .filter((c) => (globalThis as { __NO_STAIR_FILL_ROOM?: boolean }).__NO_STAIR_FILL_ROOM || c.labels.some((t) => /階段/.test(t.str)) || !isStairFlightFill(c.bb, page.segs))
        .sort((a, b) => b.area - a.area);
      const kept: typeof cand = [];
      for (const c of cand) {
        const inner = kept.some(
          (k) =>
            c.bb.minX >= k.bb.minX - 60 && c.bb.maxX <= k.bb.maxX + 60 && c.bb.minY >= k.bb.minY - 60 && c.bb.maxY <= k.bb.maxY + 60 &&
            c.labels.every((t) => k.labels.includes(t)),
        );
        if (inner) continue;
        kept.push(c);
        roomFills.push(c.poly);
      }
      // 壁の色ではない細長い帯（框・手すりの笠木）。壁を色で塗っている図面（壁の色が分かっている）のときだけ
      const trimBands = wallColors.size
        ? page.colorFills
            .filter((f) => {
              if (wallColors.has(f.color) || !isStripFill(f.poly) || !f.poly.every((q) => inBox(q.x, q.y, margin))) return false;
              const wd = fillWidth(f.poly);
              if (wd < 60 || wd > 135) return false;
              const bb = bboxOf(f.poly);
              return Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) >= 900;
            })
            .map((f) => f.poly)
        : [];
      // そのうち木の色の帯（框・式台の材）。細い線の読み分けで、框として外してよい帯（parser/thinLines.ts）
      const woodBands = trimBands.filter((poly) => page.colorFills.some((f) => f.poly === poly && isWoodFillColor(f.color)));
      // 木の色で塗られた四角（造作の棚・カウンター）。壁の色・細い帯（框・笠木）は除く
      const joineryFills = page.colorFills
        .filter((f) => !wallColors.has(f.color) && isWoodFillColor(f.color) && !isStripFill(f.poly) && f.poly.every((q) => inBox(q.x, q.y, margin)))
        .map((f) => joineryRectOf(f.poly))
        .filter((r): r is JoineryFill => !!r);
      const thinDark = readingOn('pocketBands') ? page.fills.filter((f) => isThinDark(f) && f.polygon.every((q) => inBox(q.x, q.y, margin))).map((f) => f.polygon) : [];
      const paint = readingOn('fillGaps') ? page.fills.filter((f) => f.polygon.some((q) => inBox(q.x, q.y, margin))) : [];
      const sketchLines = sketchHeavy ? sketchHeavy.filter((sg) => inBox(sg.a.x, sg.a.y, margin) && inBox(sg.b.x, sg.b.y, margin)) : undefined;
      // 正方形の塗り（柱の印の候補）: 壁の色か、手すり壁・框の色か
      const postMarks = loose || scan ? [] : squareMarksOf(page.colorFills.filter((f) => f.poly.every((q) => inBox(q.x, q.y, margin)) && !inSkin(f.poly)), wallColors);
      // 開口を白抜きで描く図面で、この図の範囲の白抜きがすべて開口として読めた（窓の無い部屋は図面どおり、と言える）
      const maskDrawn = maskInfo.style && !loose && !scan && !maskInfo.missed.some((q) => q.x > bbox.minX - 300 && q.x < bbox.maxX + 300 && q.y > bbox.minY - 300 && q.y < bbox.maxY + 300);
      plans.push({ pageIndex: page.pageIndex, ...(detailPlan ? { detail: true } : {}), ...(page.framed ? { framed: true } : {}), bbox, floorHint: null, walls: g, texts, segs, arcs: page.arcs, siteTexts, siteSegs, wallPolys, sashPolys, ...(wideMasks.length ? { wideMasks } : {}), roomFills, sketchLines, loose, scan, ...(page.traced ? { traced: true } : {}), ...(scan && page.scanColor ? { scanColor: { ...page.scanColor } } : {}), ...(maskDrawn ? { maskDrawn } : {}), ...(trimBands.length ? { trimBands } : {}), ...(woodBands.length ? { woodBands } : {}), ...(joineryFills.length ? { joineryFills } : {}), ...(thinDark.length ? { thinDark } : {}), ...(paint.length ? { paint } : {}), ...(postMarks.length ? { postMarks } : {}), ...(cutPolys.length ? { cutPolys } : {}) });
    }
  }
  assignFloorTitles(plans, pages);
  moreFloorTitles(plans, pages);
  // 玄関のある図は 1 階（見出しが図面名欄にしか無く、別の図に 1 階が割り当たっていたら入れ替える）
  for (const page of pages) {
    const onPage = plans.filter((p) => p.pageIndex === page.pageIndex);
    if (onPage.length < 2) continue;
    const hasEntrance = (p: PlanData) => p.texts.some((t) => {
      const nm = cleanRoomName(t.str);
      return nm != null && classifyRoomName(nm) === 'entrance' && !/吹抜|上部/.test(t.str);
    });
    const ent = onPage.filter(hasEntrance);
    // 見出しが地下の図は、玄関があっても地下のまま（坂の下の道路から入る家は、車庫の階に玄関がある）
    if (ent.length !== 1 || ent[0].floorHint === 1 || (ent[0].floorHint != null && ent[0].floorHint < 1)) continue;
    const other = onPage.find((p) => p.floorHint === 1);
    const old = ent[0].floorHint;
    ent[0].floorHint = 1;
    if (other) other.floorHint = old != null && old !== 1 ? old : 2;
  }
  // 見出しの無い図が、見出しのある図のすぐ近く（吹抜などで分かれた同じ階の一部）にあればまとめる
  for (const p of plans.slice()) {
    if (p.floorHint != null) continue;
    const near = plans
      .filter((q) => q !== p && q.pageIndex === p.pageIndex && q.floorHint != null)
      .map((q) => ({ q, gap: bboxGap(p.bbox, q.bbox) }))
      .filter((o) => o.gap < 3000)
      .sort((a, b) => a.gap - b.gap)[0];
    if (!near) continue;
    const q = near.q;
    // 室名が 2 つ以上重なる離れた図は、同じ階の一部ではなく別案・部分図（事例05の 2 階の脇に描かれた変更案が 2 階に合体し、漫画部屋・吹抜が 2 つずつになっていた）
    const namesOf = (pl: PlanData) => new Set(pl.texts.map((t) => cleanRoomName(t.str)).filter((n): n is string => !!n && classifyRoomName(n) != null));
    const np = namesOf(p);
    const nq = namesOf(q);
    let dup = 0;
    for (const n of np) if (nq.has(n)) dup++;
    if (dup >= 2 && near.gap > 300) {
      plans.splice(plans.indexOf(p), 1);
      warnings.push(`${p.pageIndex + 1}ページ目: ${near.q.floorHint}階の脇の小さな図（変更案・部分図）は読み飛ばしました`);
      continue;
    }
    q.walls.push(...p.walls);
    const seen = new Set(q.texts);
    q.texts.push(...p.texts.filter((t) => !seen.has(t)));
    q.segs.push(...p.segs);
    q.arcs.push(...p.arcs);
    q.wallPolys.push(...p.wallPolys);
    q.sashPolys.push(...p.sashPolys);
    if (p.wideMasks?.length) q.wideMasks = [...(q.wideMasks ?? []), ...p.wideMasks];
    q.roomFills.push(...p.roomFills);
    if (p.joineryFills?.length) q.joineryFills = [...(q.joineryFills ?? []), ...p.joineryFills];
    if (p.paint?.length) q.paint = [...(q.paint ?? []), ...p.paint];
    if (p.thinDark?.length) q.thinDark = [...(q.thinDark ?? []), ...p.thinDark];
    if (p.trimBands?.length) q.trimBands = [...(q.trimBands ?? []), ...p.trimBands];
    if (p.woodBands?.length) q.woodBands = [...(q.woodBands ?? []), ...p.woodBands];
    if (p.postMarks?.length) q.postMarks = [...(q.postMarks ?? []), ...p.postMarks];
    if (p.cutPolys?.length) q.cutPolys = [...(q.cutPolys ?? []), ...p.cutPolys];
    if (p.sketchLines) q.sketchLines = [...(q.sketchLines ?? []), ...p.sketchLines];
    if (p.loose) q.loose = true;
    q.bbox = { minX: Math.min(q.bbox.minX, p.bbox.minX), minY: Math.min(q.bbox.minY, p.bbox.minY), maxX: Math.max(q.bbox.maxX, p.bbox.maxX), maxY: Math.max(q.bbox.maxY, p.bbox.maxY) };
    plans.splice(plans.indexOf(p), 1);
  }
  // 周囲の線（敷地・車・植栽の読み取り用）から、同じページにある別の階の図面の範囲を除く
  for (const p of plans) {
    const others = plans.filter((q) => q !== p && q.pageIndex === p.pageIndex);
    if (!others.length) continue;
    const inOther = (q: Vec2) => others.some((o) => q.x > o.bbox.minX - 400 && q.x < o.bbox.maxX + 400 && q.y > o.bbox.minY - 400 && q.y < o.bbox.maxY + 400);
    p.siteSegs = p.siteSegs.filter((s) => !(inOther(s.a) && inOther(s.b)));
    p.siteTexts = p.siteTexts.filter((t) => !inOther(t));
  }
  keepOwnSiteMarks(plans);
  for (const p of plans) if (!p.loose) p.walls = checkedWalls(p.walls, p.segs, p.wallPolys, (globalThis as { __EVID?: unknown[] }).__EVID && ((w, e) => (globalThis as unknown as { __EVID: unknown[] }).__EVID.push({ page: p.pageIndex, level: p.floorHint, a: w.a, b: w.b, d: w.d, ops: w.openings.map((q) => [q.t0 - w.t0, q.t1 - w.t0, q.kind, q.confidence]), ...e })));
  // どの図にも入らなかった壁片を、近くの図に預ける（上の階を受ける袖壁・控え壁の候補。重ね位置が決まってから採る）
  for (const [pi, all] of pageWallsOf) for (const [pl, st] of collectStrayWalls(all, plans.filter((p) => p.pageIndex === pi))) pl.strayWalls = st;
  return plans;
}

/** 階段ごとの「UP の文字の側・DN の文字の側・矢印の始点の側」（最上階の階段を降り口に直すときに使う） */
const stairMarkSides = new WeakMap<Stair, { up: Stair['entry'] | null; down: Stair['entry'] | null; arrowTail: Stair['entry'] | null; downPos?: Vec2 | null }>();
/** 階段ごとの読み取りの根拠（段の線の数・列の数・向きの違う列を含むか）。上下階の読みが食い違ったとき、強い側に合わせる */
/** 文字も矢印も無く、まわりの部屋だけから昇り口を決めた階段 */
const unsureMouths = new WeakSet<Stair>();
const stairEvidence = new WeakMap<Stair, { treads: number; flights: number; mixed: boolean }>();
/** 階ごとの UP・DN の文字の位置（階段として読めなかった所の昇り口を、上の階の読みと突き合わせるのに使う） */
const floorStairMarks = new WeakMap<Floor, { up: Vec2[]; down: Vec2[] }>();
/** 横に並ぶ別々の階段として分けたもの（上下階の「同じ階段」の範囲合わせで、また 1 つにまとめないように） */
const stackedStairs = new WeakSet<Stair>();
/** 下の階の階段を、部屋を分けた後でかね折れに直す予定（幅の範囲と曲がる向き）。bendStackedStairs で使う */
const pendingBends = new WeakMap<Stair, { a0: number; a1: number; horiz: boolean; turn: 'left' | 'right'; lane: number }>();

/**
 * 3 階建ての途中の階では、下から上がってくる階段と、上へ昇る階段が横に並ぶことがある（段を重ねて納める）。
 * その階の図には両方の段が並んで描かれるので、1 つの折り返し階段に読めてしまう
 * （事例03 2 階: 1 階からの階段が北の列を東へ上がって角で南へ曲がり、3 階への直階段が南の列を西から東へ昇る。
 *  折り返しと読むと、3 階への階段が北の列を戻って 3 階の外壁の外へ出て行き、1 階からの階段の上に重なっていた）。
 * 上の階の「降りる直階段」が片方の列だけ、下の階の「昇る直階段」がもう片方の列だけに重なっていれば、別々の階段:
 *  - この階の階段: 上の階の階段と同じ列の直階段（昇り口は、上の階の降り口の反対の端）
 *  - 下の階の階段: この階の図の DN の文字が、上がり切る側の端の横（もう片方の列の外）にあれば、
 *    角で曲がって上がってくるかね折れ階段（範囲はこの階の階段室の幅いっぱい）
 */
export function splitStackedStairs(
  floors: Floor[],
  warnings?: string[],
  /** 階段のそばの文字の読み（テスト用に差し替えられる。ふだんは図面から読んだもの） */
  marksOf: (st: Stair) => { up?: Stair['entry'] | null; downPos?: Vec2 | null } | undefined = (st) => stairMarkSides.get(st),
): void {
  if ((globalThis as { __NO_STACKED_STAIRS?: boolean }).__NO_STACKED_STAIRS) return;
  yieldLeg(floors, (st) => stairEvidence.get(st)?.flights);
  straightenNarrow(floors);
  const opposite: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
  for (let i = 1; i + 1 < floors.length; i++) {
    const f = floors[i];
    const below = floors[i - 1];
    const above = floors[i + 1];
    for (const U of f.stairs) {
      if (!(U.kind === 'u' || U.kind === 'uOpen') || !U.goesUp) continue;
      const horiz = U.entry === 'w' || U.entry === 'e'; // 段の並ぶ向きが横（列は上下に分かれる）
      const run = (st: Stair): [number, number] => (horiz ? [st.minX, st.maxX] : [st.minY, st.maxY]);
      const across = (st: Stair): [number, number] => (horiz ? [st.minY, st.maxY] : [st.minX, st.maxX]);
      const [a0, a1] = across(U);
      const [r0, r1] = run(U);
      const W = a1 - a0;
      if (W < 1500 || r1 - r0 < 1800) continue;
      const mid = (a0 + a1) / 2;
      /** 片方の列だけに納まる階段なら、その列（0 = 上・左、1 = 下・右） */
      const laneOf = (st: Stair): 0 | 1 | null => {
        const [s0, s1] = across(st);
        if (s1 - s0 > W * 0.6 || s0 < a0 - 200 || s1 > a1 + 200) return null;
        const c = (s0 + s1) / 2;
        return c < mid - W * 0.1 ? 0 : c > mid + W * 0.1 ? 1 : null;
      };
      const sameAxis = (st: Stair) => (st.entry === 'w' || st.entry === 'e') === horiz;
      const runShare = (st: Stair) => {
        const [s0, s1] = run(st);
        return (Math.min(s1, r1) - Math.max(s0, r0)) / Math.max(1, s1 - s0);
      };
      // 上の階: この階から昇った先の、降りる直階段（片方の列・この階の階段の長さの半分以上。上の階の図は切断線の先の段が描かれない）
      // 切り替え（6 割以上）: globalThis.__NO_STACKED_HALF
      const A = above.stairs.find((st) => st.kind === 'straight' && !st.goesUp && sameAxis(st) && laneOf(st) != null && runShare(st) >= ((globalThis as { __NO_STACKED_REACH?: boolean }).__NO_STACKED_REACH ? 0.8 : 0.6) && run(st)[1] - run(st)[0] >= (r1 - r0) * ((globalThis as { __NO_STACKED_HALF?: boolean }).__NO_STACKED_HALF ? 0.6 : 0.5));
      if (!A) continue;
      const laneA = laneOf(A)!;
      // 下の階: この階へ上がってくる直階段（もう片方の列）
      // 升の先の短い脚まで読めて、かね折れになっているものは、脚を外した列で比べる（曲がる向きは下で DN の文字から決め直す）
      const isB = (st: Stair) => st.kind === 'straight' && st.goesUp && sameAxis(st) && laneOf(st) === (laneA === 0 ? 1 : 0) && runShare(st) >= 0.8;
      const B = below.stairs.find((st) => isB(withoutLeg(st) ?? st));
      if (!B) continue;
      // UP の文字の側が読めていて、上の階の降り口と食い違うなら決めない
      const ms = marksOf(U);
      const entry = opposite[A.entry];
      if (ms?.up && (ms.up === 'w' || ms.up === 'e') === horiz && ms.up !== entry) continue;
      // 幅だけから直階段に直したもの（折り返しの片方の列だけが読めた切れ端のことがある）は、UP の文字が反対の端にあると分かるときだけ
      if ((wasNarrowed(A) || wasNarrowed(B) || withoutLeg(B)) && ms?.up !== entry) continue;
      dropLeg(B);
      const before = { ...U };
      // この階: 上の階の階段と同じ列の直階段
      const [la0, la1] = across(A);
      if (horiz) {
        U.minY = Math.max(a0, la0);
        U.maxY = Math.min(a1, la1);
      } else {
        U.minX = Math.max(a0, la0);
        U.maxX = Math.min(a1, la1);
      }
      // 昇り口・昇り切る端: 上の階の図のほうが長ければ、そこまで（この階の図の範囲は、下からの階段の列に合わせて短く読めていることがある）
      if (!(globalThis as { __NO_STACKED_REACH?: boolean }).__NO_STACKED_REACH) {
        const [s0, s1] = run(A);
        const [n0, n1] = [r0 - s0 > 0 && r0 - s0 <= 1900 ? s0 : r0, s1 - r1 > 0 && s1 - r1 <= 1900 ? s1 : r1];
        if (horiz) [U.minX, U.maxX] = [n0, n1];
        else [U.minY, U.maxY] = [n0, n1];
      }
      U.kind = 'straight';
      U.entry = entry;
      delete U.turn;
      stackedStairs.add(U);
      stackedStairs.add(B);
      // 下の階: DN の文字が、上がり切る端の近くで、もう片方の列（laneA）の外にあれば、角で曲がるかね折れ階段
      const dn = ms?.downPos;
      const topEnd = opposite[B.entry]; // 直階段の上の端
      let bent = false;
      if (dn) {
        const along = horiz ? dn.x : dn.y;
        const side = horiz ? dn.y : dn.x;
        // 上がり切る端は、この階の階段室の端（下の階の図は切断線より上の段が描かれず、短く読めていることがある）
        const far = topEnd === 'e' || topEnd === 's';
        const nearTop = far ? along >= r1 - 1100 && along <= r1 + 300 : along <= r0 + 1100 && along >= r0 - 300;
        const beyond = laneA === 1 ? side >= a1 - 150 && side <= a1 + 900 : side <= a0 + 150 && side >= a0 - 900;
        if (nearTop && beyond) {
          // 昇る人から見た右向き（core/stairs.ts の stairFrame と同じ）
          const right = B.entry === 'n' ? { x: -1, y: 0 } : B.entry === 's' ? { x: 1, y: 0 } : B.entry === 'w' ? { x: 0, y: 1 } : { x: 0, y: -1 };
          const toA = horiz ? { x: 0, y: laneA === 1 ? 1 : -1 } : { x: laneA === 1 ? 1 : -1, y: 0 };
          // ここでは上がり切る端まで伸ばすだけ。かね折れへの変更は、階段の部屋を分けた後（bendStackedStairs）:
          // 先に範囲を階段室の幅いっぱいに広げると、ホールの床まで「階段」の区画に取り込もうとして、階段の部屋が分かれなくなる
          pendingBends.set(B, { a0, a1, horiz, turn: toA.x * right.x + toA.y * right.y > 0 ? 'right' : 'left', lane: across(B)[1] - across(B)[0] });
          if (horiz) {
            if (far) B.maxX = r1;
            else B.minX = r0;
          } else if (far) B.maxY = r1;
          else B.minY = r0;
          bent = true;
        }
      }
      if (!bent) {
        // 曲がらない直階段のまま: 上がり切る端だけ、この階の階段室の端まで伸ばす（切断線より上の段のぶん。1.9m まで）
        const far = topEnd === 'e' || topEnd === 's';
        const [b0, b1] = run(B);
        const d = far ? r1 - b1 : b0 - r0;
        if (d >= 300 && d <= 1900) {
          if (horiz) {
            if (far) B.maxX = r1;
            else B.minX = r0;
          } else if (far) B.maxY = r1;
          else B.minY = r0;
        }
      }
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(
        `${f.level}F 並んだ階段: ${Math.round(before.minX)},${Math.round(before.minY)}-${Math.round(before.maxX)},${Math.round(before.maxY)} の折り返し → 直階段 ${Math.round(U.minX)},${Math.round(U.minY)}-${Math.round(U.maxX)},${Math.round(U.maxY)} 口=${U.entry}／${below.level}F の階段は${bent ? `かね折れ（${pendingBends.get(B)?.turn === 'right' ? '右' : '左'}へ曲がる）` : '直階段のまま'}`,
      );
      warnings?.push(
        `${f.level}階: 階段は、${below.level}階から上がってくる階段と${above.level}階へ昇る階段が横に並ぶ形として読みました（${above.level}階への階段はまっすぐ${bent ? `、${below.level}階からの階段は角で曲がって上がります` : ''}）。違うときは、方眼・3D の「階段」で種類と昇り口を直してください`,
      );
    }
  }
}

/** 横に並ぶ階段のうち、下の階の階段をかね折れに直す（階段の部屋を分けた後に呼ぶ。splitStackedStairs の続き） */
export function bendStackedStairs(floors: Floor[]): void {
  for (const f of floors)
    for (const st of f.stairs) {
      const b = pendingBends.get(st);
      if (!b || st.kind !== 'straight') continue;
      pendingBends.delete(st);
      st.kind = 'l';
      st.turn = b.turn;
      // 列の幅は図面どおり（直階段として読めていた幅。半間なら 910）
      if (b.lane >= 700 && b.lane <= 1300) st.flightWidth = Math.round(b.lane);
      if (b.horiz) {
        st.minY = b.a0;
        st.maxY = b.a1;
      } else {
        st.minX = b.a0;
        st.maxX = b.a1;
      }
    }
}

/**
 * 最上階の階段は「降りる階段」。上の階が無いのに UP と読んだ階段（上階の図に下階の UP の文字と矢印がそのまま写る）を直す。
 * 降り口は DN の文字の側。文字が無く矢印だけの直階段は、矢印の始点（下階の昇り口）の反対側が降り口
 */
export function finishTopFloorStairs(
  floors: Floor[],
  marksOf: (st: Stair) => { up?: Stair['entry'] | null; down?: Stair['entry'] | null; arrowTail?: Stair['entry'] | null } | undefined = (st) => stairMarkSides.get(st),
  floorMarksOf: (f: Floor) => { up: Vec2[] } | undefined = (f) => floorStairMarks.get(f),
): void {
  if (floors.length < 2) return;
  const opposite: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
  const area = (s: Stair) => Math.max(1, (s.maxX - s.minX) * (s.maxY - s.minY));
  const overlaps = (st: Stair, list: Stair[]) =>
    list.some((b) => {
      const ix = Math.min(st.maxX, b.maxX) - Math.max(st.minX, b.minX);
      const iy = Math.min(st.maxY, b.maxY) - Math.max(st.minY, b.minY);
      return ix > 0 && iy > 0 && (ix * iy) / Math.min(area(st), area(b)) >= 0.3;
    });
  const toDown = (st: Stair) => {
    st.goesUp = false;
    const ms = marksOf(st);
    if (ms?.down) st.entry = ms.down;
    // 直階段は、昇り口（UP の文字・矢印の始点）の反対の端が上の階の降り口
    else if (st.kind === 'straight' && ((ms?.up && st.entry === ms.up) || (ms?.arrowTail && st.entry === ms.arrowTail))) st.entry = opposite[st.entry];
  };
  for (let i = 1; i < floors.length; i++) {
    const f = floors[i];
    const below = floors[i - 1];
    const above = floors[i + 1];
    for (const st of f.stairs) {
      if (!st.goesUp) continue;
      if (!above) {
        // 最上階: 下の階の階段と重なるもの（同じ階段室）だけ。重ならない「昇る階段」はロフトへの固定階段のことがあり、
        // 降りる階段にすると、その下の床に穴があいてしまう
        if (overlaps(st, below.stairs)) toDown(st);
        // UP と DN の両方が書かれた最上階の階段は、下からの階段の降り口（下の階の図で階段が読めていなくても）。
        // 階段の両端に UP と DN を書く図（下の階の昇り口の UP が上の階の図にも写る）で、下の階の段の線が切断線までの数本しか無いと、
        // 「3 階へ昇る階段」のまま残り、どちらの階にも階段が立たなかった（提案図: 家族用の折り返し階段）
        // ロフトへの固定階段にも UP と DN の両方が書かれることがある。下からの階段がこの階にほかに読めていて（別の階段が下の階の階段と重なる）、
        // 下の階のこの位置に階段のしるし（「階段」の部屋・UP の文字）が無ければ、ロフトへの階段として昇る階段のまま
        else if (!(globalThis as { __NO_TOP_BOTH_MARKS?: boolean }).__NO_TOP_BOTH_MARKS) {
          const ms = marksOf(st);
          if (ms?.up && ms?.down) {
            const servedElsewhere = f.stairs.some((o) => o !== st && overlaps(o, below.stairs));
            const signBelow =
              below.rooms.some((rm) => {
                if (rm.type !== 'stairs') return false;
                const b = bboxOf(rm.polygon);
                const ix = Math.min(st.maxX, b.maxX) - Math.max(st.minX, b.minX);
                const iy = Math.min(st.maxY, b.maxY) - Math.max(st.minY, b.minY);
                return ix > 0 && iy > 0 && (ix * iy) / area(st) >= 0.3;
              }) || (floorMarksOf(below)?.up ?? []).some((q) => q.x > st.minX - 900 && q.x < st.maxX + 900 && q.y > st.minY - 900 && q.y < st.maxY + 900);
            if (!servedElsewhere || signBelow || (globalThis as { __NO_LOFT_STAIR_KEEP?: boolean }).__NO_LOFT_STAIR_KEEP) toDown(st);
          }
        }
        continue;
      }
      // 途中の階: UP と DN の両方が書かれ、上の階のその位置に階段が無ければ、下からの階段の降り口
      // （事例05 2 階。事例06 2 階の 13 段は 1 階の階段が読めていなくても降り口）
      const ms = marksOf(st);
      if (ms?.up && ms?.down && !overlaps(st, above.stairs)) toDown(st);
    }
  }
}

/**
 * 踊り場で直角に曲がるかね折れ階段を、上下階の図から 1 つの形にまとめる。
 *
 * 下の階の図は切断線までの「昇り始めの列」だけ、上の階の図は「上がり切る列」だけが段の線として読め、どちらも短い直階段になる。
 * 2 つは重ならず、直角に並び、角の升（踊り場）をはさんでつながっている（提案図: 1 階は西から東へ 4 段、角の踊り場、
 * 2 階の図では南から北へ 8 段。別々の切れ端のままだと、1 階は 13 段を 0.7m に割った踏面 52mm のはしごになり、
 * 上の階の列は「真下に昇る階段を補う」で 2 本目の階段になっていた）。
 * 下の列の先（昇り口の反対）に、上の列の幅ぶんの升があり、その升の横から上の列が出ていれば、
 * 両方の階の階段を「列 → 踊り場 → 列」の同じ範囲・同じ形（かね折れ）にする
 */
export function joinCornerStairs(floors: Floor[], warnings?: string[]): void {
  const horizOf = (s: Stair) => s.entry === 'w' || s.entry === 'e';
  for (let i = 0; i + 1 < floors.length; i++) {
    const lower = floors[i];
    const upper = floors[i + 1];
    for (const A of lower.stairs) {
      // 1 列の幅しかない「折り返し」（縦横の比・歩行線の描き方からそう読んだだけの切れ端）も、昇り始めの列として見る
      const noFilled = !!(globalThis as { __NO_CORNER_JOIN_FILLED?: boolean }).__NO_CORNER_JOIN_FILLED;
      if (A.goesUp && A.kind === 'l' && A.turn && !(globalThis as { __NO_CORNER_LEG_JOIN?: boolean }).__NO_CORNER_LEG_JOIN) {
        extendCornerLeg(A, upper.stairs, lower.level);
        continue;
      }
      const stubU = !noFilled && A.kind === 'u' && !A.turn && Math.min(A.maxX - A.minX, A.maxY - A.minY) <= 1300 && Math.max(A.maxX - A.minX, A.maxY - A.minY) <= 2800;
      if (!A.goesUp || (A.kind !== 'straight' && !stubU)) continue;
      const hA = horizOf(A);
      // 列の幅（昇る向きと直交）と、昇る向きの範囲
      const laneA: [number, number] = hA ? [A.minY, A.maxY] : [A.minX, A.maxX];
      const wA = laneA[1] - laneA[0];
      if (wA < 700 || wA > 1300) continue;
      const fwd = A.entry === 'w' || A.entry === 'n' ? 1 : -1;
      const startA = hA ? (fwd > 0 ? A.minX : A.maxX) : fwd > 0 ? A.minY : A.maxY;
      const topA = hA ? (fwd > 0 ? A.maxX : A.minX) : fwd > 0 ? A.maxY : A.minY;
      for (const B of upper.stairs) {
        if (B.goesUp || B.kind !== 'straight' || horizOf(B) === hA) continue;
        // 上の列の幅 = 角の升の、下の列の向きの長さ
        const laneB: [number, number] = hA ? [B.minX, B.maxX] : [B.minY, B.maxY];
        const wB = laneB[1] - laneB[0];
        if (wB < 700 || wB > 1300) continue;
        // 升は下の列の先にある（下の階の図は切断線で短いことがあるので、列の先との間は 1.9m まで）
        const nearB = fwd > 0 ? laneB[0] : laneB[1];
        const gap = (nearB - topA) * fwd;
        // 下の階の図で角の升まで塗ってあるとき（塗りの範囲に合わせた列）は、列の先が升の向こうの縁にある
        const farB = fwd > 0 ? laneB[1] : laneB[0];
        const filledCorner = !noFilled && Math.abs(farB - topA) <= 150;
        if (!filledCorner && (gap < -150 || gap > 1900)) continue;
        // 上の列は、升の横（下の列の幅のどちらかの縁）から出て、降り口は升の反対の端
        const runB: [number, number] = hA ? [B.minY, B.maxY] : [B.minX, B.maxX];
        const entryLow = B.entry === 'n' || B.entry === 'w';
        const footB = entryLow ? runB[1] : runB[0]; // 降りていった先（升の側）
        let side: 1 | -1 | 0 = 0;
        if (entryLow && footB >= laneA[0] - 300 && footB <= laneA[1] + 150 && runB[0] < laneA[0] - 400) side = -1;
        else if (!entryLow && footB <= laneA[1] + 300 && footB >= laneA[0] - 150 && runB[1] > laneA[1] + 400) side = 1;
        if (!side) continue;
        // まとめた範囲: 下の列の昇り口 〜 升の先、下の列の幅 〜 上の列の降り口
        const farQ = fwd > 0 ? laneB[1] : laneB[0];
        const a0 = Math.min(startA, farQ);
        const a1 = Math.max(startA, farQ);
        const c0 = side < 0 ? runB[0] : laneA[0];
        const c1 = side < 0 ? laneA[1] : runB[1];
        if (a1 - a0 < 1500 || a1 - a0 > 4600 || c1 - c0 < 1500 || c1 - c0 > 4600) continue;
        const rect = hA ? { minX: a0, maxX: a1, minY: c0, maxY: c1 } : { minX: c0, maxX: c1, minY: a0, maxY: a1 };
        // 昇る人の右手側（core/stairs.ts の stairFrame と同じ向き）へ曲がるか
        const rightSign = A.entry === 'w' || A.entry === 'n' ? (hA ? 1 : -1) : hA ? -1 : 1;
        const turn: 'left' | 'right' = side === rightSign ? 'right' : 'left';
        const fw = Math.round(Math.min(wA, wB));
        // 上の階の階段は「降り口から降りていく向き」で持つ（fixTopEntry と同じ決まり）: 降り口は上の列の先の辺、曲がる向きは逆
        const rightOf: Record<Stair['entry'], Stair['entry']> = { n: 'w', s: 'e', w: 's', e: 'n' };
        const oppositeOf: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
        const topSide = turn === 'right' ? rightOf[A.entry] : oppositeOf[rightOf[A.entry]];
        Object.assign(A, rect);
        A.kind = 'l';
        A.turn = turn;
        A.flightWidth = fw;
        Object.assign(B, rect);
        B.kind = 'l';
        B.entry = topSide;
        B.turn = turn === 'right' ? 'left' : 'right';
        B.flightWidth = fw;
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${lower.level}F かね折れにまとめた: ${Math.round(rect.minX)},${Math.round(rect.minY)}-${Math.round(rect.maxX)},${Math.round(rect.maxY)} entry=${A.entry} turn=${turn} fw=${fw}`);
        warnings?.push(`${lower.level}階: 階段は、${upper.level}階の図の列と合わせて、踊り場で曲がるかね折れ階段として読みました（方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  }
}

const RIGHT_SIDE: Record<Stair['entry'], Stair['entry']> = { n: 'w', s: 'e', w: 's', e: 'n' };
const OPPOSITE_SIDE: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };

/**
 * 下の階の図だけでかね折れ（昇り始めの列 → 角 → 切断線までの先の列）と読めた階段の、先の列の残り。
 * 上の階の図では、先の列だけが直階段として読める。先の列と同じ通り（列の幅の位置が 200 以内）で、曲がった先へ出る直階段なら、
 * 同じ階段の続きなので、降り口までを範囲にして両方の階を同じかね折れにする。
 * 角の段数も写す（無いと、上の階だけ角の無いまっすぐな階段に描いていた。切り替え: globalThis.__NO_CORNER_STEPS_UP）。元の動きに戻す切り替え: globalThis.__NO_CORNER_LEG_JOIN
 */
function extendCornerLeg(A: Stair, uppers: Stair[], level: number): void {
  const topSide = A.turn === 'right' ? RIGHT_SIDE[A.entry] : OPPOSITE_SIDE[RIGHT_SIDE[A.entry]];
  const alongX = topSide === 'e' || topSide === 'w';
  const fw = A.flightWidth ?? 910;
  // 先の列の通り: 昇り口の反対の辺に沿う、列の幅ぶん
  const lane: [number, number] = A.entry === 'n' ? [A.maxY - fw, A.maxY] : A.entry === 's' ? [A.minY, A.minY + fw] : A.entry === 'w' ? [A.maxX - fw, A.maxX] : [A.minX, A.minX + fw];
  for (const B of uppers) {
    if (B.goesUp || B.kind !== 'straight' || B.entry !== topSide) continue;
    const laneB: [number, number] = alongX ? [B.minY, B.maxY] : [B.minX, B.maxX];
    if (Math.abs(laneB[0] - lane[0]) > 200 || Math.abs(laneB[1] - lane[1]) > 200) continue;
    const far = topSide === 'e' ? B.maxX - A.maxX : topSide === 'w' ? A.minX - B.minX : topSide === 's' ? B.maxY - A.maxY : A.minY - B.minY;
    const gap = topSide === 'e' ? B.minX - A.maxX : topSide === 'w' ? A.minX - B.maxX : topSide === 's' ? B.minY - A.maxY : A.minY - B.maxY;
    if (far < -300 || far > 3000 || gap > 300) continue;
    if (far > 0) {
      if (topSide === 'e') A.maxX = B.maxX;
      else if (topSide === 'w') A.minX = B.minX;
      else if (topSide === 's') A.maxY = B.maxY;
      else A.minY = B.minY;
    }
    Object.assign(B, { minX: A.minX, minY: A.minY, maxX: A.maxX, maxY: A.maxY, kind: 'l', turn: A.turn === 'right' ? 'left' : 'right', flightWidth: A.flightWidth, ...(A.cornerSteps && !(globalThis as { __NO_CORNER_STEPS_UP?: boolean }).__NO_CORNER_STEPS_UP ? { cornerSteps: A.cornerSteps } : {}) });
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F かね折れの先の列を上の階の図まで伸ばした: ${Math.round(A.minX)},${Math.round(A.minY)}-${Math.round(A.maxX)},${Math.round(A.maxY)}`);
    return;
  }
}

/** 折り返し階段の、昇る人から見た曲がる向き: 最初の列（lane = 幅の向きの範囲）が範囲のどちら側か（core/stairs.ts の stairFrame と同じ向き） */
function uTurnOf(rect: { minX: number; minY: number; maxX: number; maxY: number }, entry: Stair['entry'], firstLaneCenter: number): 'left' | 'right' {
  // 昇り口が北・東のときは、幅の向きの座標の大きい側が「昇る人の右手」の反対（t = 0）になる
  const horiz = entry === 'w' || entry === 'e';
  const lo = horiz ? rect.minY : rect.minX;
  const hi = horiz ? rect.maxY : rect.maxX;
  const t = entry === 's' || entry === 'w' ? firstLaneCenter - lo : hi - firstLaneCenter;
  // 左に折り返す = 最初の列は右側（t の大きい側）
  return t > (hi - lo) / 2 ? 'left' : 'right';
}

/**
 * 折り返し階段の最初の列（昇り始める列）の中心（幅の向きの座標）を、UP・DN の文字の位置から決める。決められなければ null。
 * UP の文字 = 昇り始める列の前。DN の文字 = 昇り切る列の前（最初の列はその反対）。両方が同じ列を指すときは決めない。
 * 文字は、昇り口の辺の外 900 まで〜内 1/3 まで、幅の端から 5% より内側で、中央の 2 割（中壁の前）を外れていること
 */
export function uTurnFirstLane(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  entry: Stair['entry'],
  goesUp: boolean,
  upMark: Vec2 | null,
  dnMark: Vec2 | null,
): number | null {
  const horiz = entry === 'w' || entry === 'e';
  const lo = horiz ? rect.minY : rect.minX;
  const hi = horiz ? rect.maxY : rect.maxX;
  const W = hi - lo;
  const Ls = horiz ? rect.maxX - rect.minX : rect.maxY - rect.minY;
  if (W < 1400) return null;
  const laneOf = (t: Vec2 | null): 'lo' | 'hi' | null => {
    if (!t) return null;
    // 昇り口の辺からの離れ（外が正）
    const out = entry === 'w' ? rect.minX - t.x : entry === 'e' ? t.x - rect.maxX : entry === 'n' ? rect.minY - t.y : t.y - rect.maxY;
    if (out > 900 || out < -Ls / 3) return null;
    const f = ((horiz ? t.y : t.x) - lo) / W;
    if (f < 0.05 || f > 0.95) return null;
    return f < 0.4 ? 'lo' : f > 0.6 ? 'hi' : null;
  };
  const up = laneOf(upMark);
  const dn = laneOf(dnMark);
  if (up && dn && up === dn) return null;
  const other = (l: 'lo' | 'hi') => (l === 'lo' ? 'hi' : 'lo');
  const first = goesUp ? (up ?? (dn ? other(dn) : null)) : dn ? other(dn) : up;
  if (!first) return null;
  return first === 'lo' ? lo + W / 4 : hi - W / 4;
}

/**
 * 折り返し階段の片方の列だけが読めた下の階の階段を、上の階の読みに合わせる。
 *
 * 下の階の図は切断線（床から 1.4m ほど）までしか段を描かないので、折り返した先の列は線が 1〜2 本しか無く、
 * 昇り始めの列だけの直階段に読める。上の階の図では同じ階段を上から見るので、2 列とも段の線が並ぶ。
 * 上下階は同じ 1 本の階段なので、根拠の強い側（2 列とも読めた上の階）に合わせる:
 * 下の階の直階段が、上の階の折り返し（2 列が読めたもの）の片方の列に納まり、段の並ぶ向きが同じなら、
 * 下の階も同じ範囲の折り返しにする（最初の列 = 下の階で読めた列）。
 * 昇り口の辺が食い違う（上の階の降り口が反対の端）ときは決めない（要確認に回る: core/stairCheck.ts）
 * （提案図: 回り段で折り返す 2 × 3.25m の階段が、1 階だけ幅 1m・長さ 4.5m の直階段になっていた）
 */
export function widenLowerToUTurn(
  floors: Floor[],
  warnings?: string[],
  evidenceOf: (st: Stair) => { flights: number; mixed: boolean } | undefined = (st) => stairEvidence.get(st),
): void {
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp) continue;
      const horiz = lo.entry === 'w' || lo.entry === 'e'; // 段の並ぶ向きが横
      const run = (st: Stair): [number, number] => (horiz ? [st.minX, st.maxX] : [st.minY, st.maxY]);
      const across = (st: Stair): [number, number] => (horiz ? [st.minY, st.maxY] : [st.minX, st.maxX]);
      const [l0, l1] = across(lo);
      if (l1 - l0 < 600 || l1 - l0 > 1300) continue;
      // 1 列だけ読めた階段: 直階段か、「折り返し」と読めていても幅が 1 列ぶんしか無いもの（短い列は縦横比だけで折り返しになる。
      // 2 列を並べられないので、段割りは直階段と同じ: core/stairs.ts の effectiveStair）
      // 端の角の升から横へ出ると読めた 1 列（折り返しの回り段の、手前の半分だけが見えている）も同じ
      if (lo.kind !== 'straight' && !isCornerL(lo) && !(lo.kind === 'u' && !(globalThis as { __NO_NARROW_U_WIDEN?: boolean }).__NO_NARROW_U_WIDEN)) continue;
      for (const up of floors[i + 1].stairs) {
        if (up.kind !== 'u') continue;
        if (stackedStairs.has(lo) && stackedStairs.has(up)) continue;
        if ((up.entry === 'w' || up.entry === 'e') !== horiz) continue;
        const ev = evidenceOf(up);
        if (!ev || ev.flights < 2 || ev.mixed) continue;
        const [a0, a1] = across(up);
        const W = a1 - a0;
        if (W < 1500 || l0 < a0 - 200 || l1 > a1 + 200 || l1 - l0 > W * 0.6) continue;
        const c = (l0 + l1) / 2;
        if (Math.abs(c - (a0 + a1) / 2) < W * 0.1) continue;
        const [r0, r1] = run(lo);
        const [u0, u1] = run(up);
        if (Math.min(r1, u1) - Math.max(r0, u0) < Math.min(r1 - r0, u1 - u0) * 0.6) continue;
        // 折り返しは、昇り口と上の階の降り口が同じ辺。上の階の降り口が反対の端なら、同じ形とは決めない
        if (up.entry !== lo.entry) continue;
        const turn = uTurnOf(up, lo.entry, c);
        lo.minX = up.minX;
        lo.minY = up.minY;
        lo.maxX = up.maxX;
        lo.maxY = up.maxY;
        lo.kind = 'u';
        delete lo.cornerSteps;
        delete lo.flightWidth;
        lo.turn = turn;
        up.turn = turn;
        (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${floors[i].level}F 直階段 → 折り返し（${floors[i + 1].level}F の 2 列の読みに合わせた）: ${Math.round(lo.minX)},${Math.round(lo.minY)}-${Math.round(lo.maxX)},${Math.round(lo.maxY)} entry=${lo.entry} turn=${turn}`);
        warnings?.push(`${floors[i].level}階: 階段は、${floors[i + 1].level}階の図で 2 列とも読めた形に合わせて、折り返し階段として読みました（${floors[i].level}階の図は昇り始めの列だけ。方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  }
}

/**
 * 下の階で階段として読めなかった折り返し階段を、上の階の列と下の階の UP の文字から立てる。
 *
 * 上の階の図に「降りる直階段」が 1 列だけあり、下の階のその位置に階段が無いとき、ふつうは真下に同じ直階段を補う（昇り口は反対の端）。
 * ただし、下の階の UP の文字が、上の階の降り口と同じ辺にあるなら、昇った人が元の辺へ戻ってくる = 折り返し階段:
 * 上の階の図の列は折り返した先の列で、昇り始めの列はその隣（階段室の残りの幅）にある。
 * 階段室（上下どちらかの階で「階段」と読めた部屋）が、列の幅の 1.7 倍以上・列の先に踊り場ぶんの奥行があるときだけ、
 * 階段室いっぱいの折り返しとして両方の階に持たせる。条件がそろわなければ何もしない（今までどおり真下に補う）
 * （提案図: 1 階は幅いっぱいの 3 段だけ、2 階は半分の幅の列だけが描かれた階段室 2.5 × 2m）
 */
export function inferUTurnBelow(
  floors: Floor[],
  warnings?: string[],
  marksOf: (f: Floor) => { up: Vec2[] } | undefined = (f) => floorStairMarks.get(f),
): void {
  const area = (st: { minX: number; minY: number; maxX: number; maxY: number }) => Math.max(1, (st.maxX - st.minX) * (st.maxY - st.minY));
  for (let i = 0; i + 1 < floors.length; i++) {
    const lower = floors[i];
    const upper = floors[i + 1];
    const ups = marksOf(lower)?.up ?? [];
    if (!ups.length) continue;
    for (const u of upper.stairs) {
      if (u.goesUp || u.kind !== 'straight') continue;
      const horiz = u.entry === 'w' || u.entry === 'e';
      const lane = horiz ? u.maxY - u.minY : u.maxX - u.minX;
      const len = horiz ? u.maxX - u.minX : u.maxY - u.minY;
      if (lane < 600 || lane > 1300 || len < 900) continue;
      // 下の階のその位置に階段が無い
      const covered = lower.stairs.some((st) => {
        const ix = Math.min(st.maxX, u.maxX) - Math.max(st.minX, u.minX);
        const iy = Math.min(st.maxY, u.maxY) - Math.max(st.minY, u.minY);
        return ix > 0 && iy > 0 && (ix * iy) / Math.min(area(st), area(u)) > 0.2;
      });
      if (covered) continue;
      // 階段室: 列を含む「階段」の部屋（下の階を優先）
      const roomBox = [lower, upper]
        .flatMap((f) => f.rooms.filter((r) => r.type === 'stairs').map((r) => bboxOf(r.polygon)))
        .find((b) => b.minX <= u.minX + 200 && b.maxX >= u.maxX - 200 && b.minY <= u.minY + 200 && b.maxY >= u.maxY - 200);
      if (!roomBox) continue;
      // 階段室は、下の階の家の外形の中にあること（上の階だけが張り出した所の下には、階段を立てない）
      if (lower.outline.length && !(globalThis as { __NO_UTURN_BELOW_OUTLINE?: boolean }).__NO_UTURN_BELOW_OUTLINE) {
        const corners = [
          { x: roomBox.minX + 150, y: roomBox.minY + 150 },
          { x: roomBox.maxX - 150, y: roomBox.minY + 150 },
          { x: roomBox.maxX - 150, y: roomBox.maxY - 150 },
          { x: roomBox.minX + 150, y: roomBox.maxY - 150 },
        ];
        if (!corners.every((q) => lower.outline.some((l) => pointInPolygon(q, l)))) continue;
      }
      const W = horiz ? roomBox.maxY - roomBox.minY : roomBox.maxX - roomBox.minX;
      const L = horiz ? roomBox.maxX - roomBox.minX : roomBox.maxY - roomBox.minY;
      // 2 列ぶんの幅・列の先に踊り場（600 以上）・住宅の階段室の大きさ
      if (W < lane * 1.7 || W > 2800 || L < len + 600 || L > 4200) continue;
      // 列は階段室の片側に寄り、降り口の端は階段室の端
      const c = horiz ? (u.minY + u.maxY) / 2 : (u.minX + u.maxX) / 2;
      const mid = horiz ? (roomBox.minY + roomBox.maxY) / 2 : (roomBox.minX + roomBox.maxX) / 2;
      if (Math.abs(c - mid) < W * 0.1) continue;
      const edge = u.entry === 'w' ? roomBox.minX : u.entry === 'e' ? roomBox.maxX : u.entry === 'n' ? roomBox.minY : roomBox.maxY;
      const uEdge = u.entry === 'w' ? u.minX : u.entry === 'e' ? u.maxX : u.entry === 'n' ? u.minY : u.maxY;
      if (Math.abs(edge - uEdge) > 300) continue;
      // 下の階の UP の文字: 降り口と同じ辺の外〜縁（±900）、階段室の幅の中
      const hit = ups.some((t) => {
        const along = horiz ? t.x : t.y;
        const cross = horiz ? t.y : t.x;
        const lo0 = horiz ? roomBox.minY : roomBox.minX;
        const hi0 = horiz ? roomBox.maxY : roomBox.maxX;
        return Math.abs(along - edge) <= 900 && cross > lo0 - 100 && cross < hi0 + 100;
      });
      if (!hit) continue;
      // 最初の列 = 上の階の列の反対側
      const first = c < mid ? (horiz ? roomBox.maxY : roomBox.maxX) - lane / 2 : (horiz ? roomBox.minY : roomBox.minX) + lane / 2;
      const turn = uTurnOf(roomBox, u.entry, first);
      const rect = { minX: roomBox.minX, minY: roomBox.minY, maxX: roomBox.maxX, maxY: roomBox.maxY };
      Object.assign(u, rect);
      u.kind = 'u';
      u.turn = turn;
      lower.stairs.push({ id: `F${lower.level}-S${lower.stairs.length + 1}`, ...rect, kind: 'u', turn, entry: u.entry, goesUp: true, ...(u.steps ? { steps: u.steps } : {}) });
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${lower.level}F 折り返しを立てた（${upper.level}F の列＋${lower.level}F の UP の文字が同じ辺）: ${Math.round(rect.minX)},${Math.round(rect.minY)}-${Math.round(rect.maxX)},${Math.round(rect.maxY)} entry=${u.entry} turn=${turn}`);
      warnings?.push(`${lower.level}階: 階段は、${upper.level}階の図の列と${lower.level}階の昇り口の印から、階段室いっぱいの折り返し階段として読みました（${lower.level}階の図では段の線が数本だけでした。方眼の「階段」で形と昇り口を確かめてください）`);
    }
  }
}

/**
 * 上下階で同じ階段の範囲をそろえる。下の階の図は切断線（床から 1.4m ほど）より上の段が描かれないことがあり、
 * 上の階の図は手すりの細い線だけで段が少ししか読めないことがある。重なる階段どうしで、読みの足りない側を補う。
 *  (a) 上の階の読みが下の階の 6 割に満たない → 下の階と同じ範囲（同じ吹抜けを上から見ている）
 *  (b) 下の階の読みが、昇り口の反対側（かね折れは曲がる側も）で上の階より短い → 上の階の範囲まで伸ばす
 */
export function reconcileStairs(
  floors: Floor[],
  warnings?: string[],
  /** 図面から読んだ手がかり（列の数・UP の文字）の差し替え。省略時は buildFloor が残したもの（テストから合成の手がかりを渡す） */
  evidence: { flightsOf?: (st: Stair) => { flights: number; mixed: boolean } | undefined; marksOf?: (f: Floor) => { up: Vec2[] } | undefined } = {},
): void {
  yieldLeg(floors, (st) => stairEvidence.get(st)?.flights);
  straightenNarrow(floors);
  joinShortLegStairs(floors, evidence.marksOf ?? ((f) => floorStairMarks.get(f)), warnings);
  joinStraightRuns(floors, warnings);
  bendByUpperMouth(floors, warnings);
  finishByNumbers(floors, warnings);
  joinUpperCorner(floors, warnings);
  joinLowerCorner(floors, warnings);
  exitByUpperFloor(floors, (st) => unsureMouths.has(st));
  if (!(globalThis as { __NO_CORNER_STAIR_JOIN?: boolean }).__NO_CORNER_STAIR_JOIN) joinCornerStairs(floors, warnings);
  if (!(globalThis as { __NO_UTURN_RECONCILE?: boolean }).__NO_UTURN_RECONCILE) {
    widenLowerToUTurn(floors, warnings, evidence.flightsOf);
    inferUTurnBelow(floors, warnings, evidence.marksOf);
  }
  const area = (s: Stair) => (s.maxX - s.minX) * (s.maxY - s.minY);
  const opposite: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
  // 上の階に降りる階段があるのに、下の階のその位置に階段が無い → 同じ範囲に昇る階段を補う。
  // 1 階の図は切断線（床から 1.4 m）までしか段を描かないので、階段下を物入にした折り返し階段は段の線が 3 本ほどしか無く、
  // 階段として読めないことがある（事例06 1 階: 2 階の床に穴だけあいて、昇る階段が無かった）
  for (let i = 0; i + 1 < floors.length; i++) {
    const lo = floors[i];
    for (const u of floors[i + 1].stairs) {
      if (u.goesUp || u.kind === 'l') continue;
      const m2 = area(u) / 1e6;
      if (m2 < 1.5 || m2 > 9) continue;
      const overlaps = lo.stairs.some((s) => {
        const ix = Math.min(s.maxX, u.maxX) - Math.max(s.minX, u.minX);
        const iy = Math.min(s.maxY, u.maxY) - Math.max(s.minY, u.minY);
        return ix > 0 && iy > 0 && (ix * iy) / Math.min(area(s), area(u)) > 0.2;
      });
      if (overlaps) continue;
      // 下の階の建物の中（四隅とも）
      const mgn = 120;
      const inside = (x: number, y: number) => lo.outline.some((l) => pointInPolygon({ x, y }, l));
      if (!lo.outline.length || !(inside(u.minX + mgn, u.minY + mgn) && inside(u.maxX - mgn, u.minY + mgn) && inside(u.maxX - mgn, u.maxY - mgn) && inside(u.minX + mgn, u.maxY - mgn))) continue;
      lo.stairs.push({
        id: `F${lo.level}-S${lo.stairs.length + 1}`,
        minX: u.minX,
        minY: u.minY,
        maxX: u.maxX,
        maxY: u.maxY,
        kind: u.kind,
        ...(u.turn ? { turn: u.turn } : {}),
        // 折り返しは上の階の降り口と同じ側から昇る。直階段は反対の端から
        entry: u.kind === 'straight' ? opposite[u.entry] : u.entry,
        goesUp: true,
        ...(u.steps ? { steps: u.steps } : {}),
      });
      warnings?.push(`${lo.level}階: ${floors[i + 1].level}階の降りる階段の真下に、昇る階段を補いました（${lo.level}階の図では段の線が読めませんでした。方眼の「階段」で位置と昇り口を確かめてください）`);
    }
  }
  // 範囲合わせは、変わらなくなるまで繰り返す（階の数まで）。1 回では 1 階分しか伝わらない:
  // 4 階の図で分かった階段室の奥行が 3 階 → 2 階 → 1 階へ伝わるのに 3 回かかり、事例04の 1 階の階段が
  // 切断線までの 1.9m（13 段を割ると踏面 158）のまま残っていた
  const maxPass = (globalThis as { __NO_RECONCILE_REPEAT?: boolean }).__NO_RECONCILE_REPEAT ? 1 : Math.max(1, floors.length - 1);
  for (let pass = 0, changed = true; changed && pass < maxPass; pass++) {
  changed = false;
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp) continue;
      let up: Stair | null = null;
      let best = 0;
      for (const u of floors[i + 1].stairs) {
        // 横に並ぶ別々の階段として分けたもの（下からの階段と、上へ昇る階段）は、同じ階段ではない
        if (stackedStairs.has(lo) && stackedStairs.has(u)) continue;
        const ix = Math.min(lo.maxX, u.maxX) - Math.max(lo.minX, u.minX);
        const iy = Math.min(lo.maxY, u.maxY) - Math.max(lo.minY, u.minY);
        if (ix <= 0 || iy <= 0) continue;
        const ov = (ix * iy) / Math.min(area(lo), area(u));
        if (ov >= 0.5 && ov > best) {
          up = u;
          best = ov;
        }
      }
      if (!up) continue;
      // 折り返し階段の回る向き（最初の列）を上下階でそろえる: 片方の階でしか読めていなければ写す。
      // 両方で読めて食い違うとき（図面の UP・DN の位置が上下階で合っていない）は、昇り始める階（下の階）の図に合わせ、お知らせに残す
      if (lo.kind === 'u' && up.kind === 'u' && !up.goesUp && lo.entry === up.entry && !(globalThis as { __NO_UTURN_MARK_LANE?: boolean }).__NO_UTURN_MARK_LANE) {
        if (lo.turn && up.turn && lo.turn !== up.turn) {
          up.turn = lo.turn;
          const msg = `${floors[i].level}階と${floors[i + 1].level}階の図で、階段の UP・DN の文字の位置（昇り始める列）が合っていません。${floors[i].level}階の図に合わせて読みました（図面を確かめてください）`;
          if (warnings && !warnings.includes(msg)) warnings.push(msg);
        } else if (lo.turn && !up.turn) up.turn = lo.turn;
        else if (up.turn && !lo.turn) lo.turn = up.turn;
      }
      // 両方の階でコの字（3 方回り）と読めた同じ階段: 範囲は同じはず。読めた縁の差が半間に満たない辺は、広いほうにそろえる
      // （昇り口の縁の最初の段の線が、片方の階の図では部屋の境の線として落ちる。提案図: 1 階だけ 229 短く読めていた）
      if (lo.kind === 'uOpen' && up.kind === 'uOpen' && lo.midRun != null && up.midRun != null && !(globalThis as { __NO_WRAP_RECT_UNIFY?: boolean }).__NO_WRAP_RECT_UNIFY) {
        for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) {
          const d = Math.abs(lo[k] - up[k]);
          if (d <= 40 || d > 400) continue;
          const v = k.startsWith('min') ? Math.min(lo[k], up[k]) : Math.max(lo[k], up[k]);
          lo[k] = v;
          up[k] = v;
          changed = true;
        }
      }
      if (area(up) < area(lo) * 0.6) {
        // 下の階の範囲が上の階の建物の中に納まっているときだけ（3 階が小さい家で、2 階の階段の範囲が 3 階の外壁の外へ出ないように）
        const outline = floors[i + 1].outline;
        const inside = (x: number, y: number) => outline.some((l) => pointInPolygon({ x, y }, l));
        const m = 120;
        if (!outline.length || (inside(lo.minX + m, lo.minY + m) && inside(lo.maxX - m, lo.minY + m) && inside(lo.maxX - m, lo.maxY - m) && inside(lo.minX + m, lo.maxY - m))) {
          if (up.minX !== lo.minX || up.minY !== lo.minY || up.maxX !== lo.maxX || up.maxY !== lo.maxY) changed = true;
          up.minX = lo.minX;
          up.minY = lo.minY;
          up.maxX = lo.maxX;
          up.maxY = lo.maxY;
          fixTopEntry(floors[i + 1], up, lo);
        }
        continue;
      }
      // 伸ばしてよい側: 昇り口の反対（切断線より上の段）。かね折れは曲がっていく側も。
      // 左右には伸ばさない（上下階の図面が半間ずれて重なっていると、隣のトイレまで階段になった: 事例01 1st-2）
      const right: Record<Stair['entry'], Stair['entry']> = { n: 'w', s: 'e', w: 's', e: 'n' };
      const sides: Stair['entry'][] = [opposite[lo.entry]];
      if (lo.kind === 'l') {
        const r = right[lo.entry];
        sides.push((lo.turn ?? 'right') === 'right' ? r : opposite[r]);
      }
      for (const sd of sides) {
        const d = sd === 'n' ? lo.minY - up.minY : sd === 's' ? up.maxY - lo.maxY : sd === 'w' ? lo.minX - up.minX : up.maxX - lo.maxX;
        // 段 1 枚ぶん（間隔の 7 割〜300）の差も、同じ階段の全長の差（下の階の最後の段の線が、切断線や壁の線に重なって落ちる）
        const least = lo.treadPitch && !(globalThis as { __NO_ONE_TREAD_JOIN?: boolean }).__NO_ONE_TREAD_JOIN ? Math.min(300, lo.treadPitch * 0.7) : 300;
        if (d < least || d > 1900) continue;
        if (sd === 'n') lo.minY -= d;
        else if (sd === 's') lo.maxY += d;
        else if (sd === 'w') lo.minX -= d;
        else lo.maxX += d;
        changed = true;
      }
      // 折り返し階段で、上の階の範囲が昇り口の側へ長い（幅は同じ）= 折り返した先の列が、下の階のホール・LDK の上を渡って上の階に着く。
      // 階段室の範囲は変えずに、先の列の伸び（overrun）として持つ。以前は 1 階の範囲（1 間角）に全部の段を詰めていて、
      // 踏面が 150 台の急な階段になっていた（事例02: 1 階 1,820 角・2 階は 910 長い → 昇り口 5 段 → 踊り場 → 折り返して 8 段）
      if (lo.kind === 'u' && lo.overrun == null && !(globalThis as { __NO_STAIR_OVERRUN?: boolean }).__NO_STAIR_OVERRUN) {
        const sd = lo.entry;
        const d = sd === 'n' ? lo.minY - up.minY : sd === 's' ? up.maxY - lo.maxY : sd === 'w' ? lo.minX - up.minX : up.maxX - lo.maxX;
        const across = sd === 'n' || sd === 's' ? Math.abs(lo.minX - up.minX) + Math.abs(lo.maxX - up.maxX) : Math.abs(lo.minY - up.minY) + Math.abs(lo.maxY - up.maxY);
        if (d >= 400 && d <= 1900 && across <= 400) {
          // 半間の割（455）に近ければそろえる（この時点の範囲は、まだ方眼にそろえる前）
          const snap = Math.round(d / 455) * 455;
          lo.overrun = Math.abs(snap - d) <= 100 ? snap : Math.round(d);
          warnings?.push(`${floors[i].level}階: 階段は、折り返した先の列が${floors[i + 1].level}階の図の範囲まで（昇り口の側へ ${lo.overrun.toLocaleString()}mm）伸びる形で読みました`);
        }
      }
    }
  }
  }
}

/**
 * 階段の口（昇り口・降り口）の前に UP・DN の文字があるのに、口の辺に戸も開口も無い内壁が通っている → 文字のある列の前を開口にする。
 *
 * 口の前の文字は「ここから昇る・ここへ降りてくる」の印なので、その前は必ず人が通れる。
 * 最上階の降り口は、手すり・腰壁を細い 2 本線で描き、上下の壁とひと続きの内壁に読めることがある
 * （提案図（3 階建て・回り段の階段）の 3 階: 階段室が壁で囲まれ、3D で降り口が壁になっていた）。
 * 外壁は開けない（外へ向く口は、昇る向きの読み違い）。開けたあとも口がふさがっているなら、元に戻す。
 * 元の動き（開口にしない）に戻す切り替え: globalThis.__NO_STAIR_MOUTH_OPEN
 */
export function openMarkedStairMouths(floors: Floor[], warnings: string[], marksOf: (f: Floor) => { up: Vec2[]; down: Vec2[] } | undefined = (f) => floorStairMarks.get(f)): number {
  if ((globalThis as { __NO_STAIR_MOUTH_OPEN?: boolean }).__NO_STAIR_MOUTH_OPEN) return 0;
  let opened = 0;
  for (const f of floors) {
    const m = marksOf(f);
    if (!m) continue;
    const marks = [...m.up.map((p) => ({ p, str: 'UP' })), ...m.down.map((p) => ({ p, str: 'DN' }))];
    if (!marks.length) continue;
    for (const st of f.stairs) {
      if (stairMouthBlock(f, st) !== '壁') continue;
      const horiz = st.entry === 'n' || st.entry === 's';
      const lo = horiz ? st.minX : st.minY;
      const hi = horiz ? st.maxX : st.maxY;
      const edge = st.entry === 'n' ? st.minY : st.entry === 's' ? st.maxY : st.entry === 'w' ? st.minX : st.maxX;
      const sign = st.entry === 'n' || st.entry === 'w' ? -1 : 1;
      // 口の辺のすぐ外（90cm まで）にある文字。辺に沿った位置が階段の幅の中
      const near = marks
        .map((q) => ({ ...q, out: ((horiz ? q.p.y : q.p.x) - edge) * sign, s: horiz ? q.p.x : q.p.y }))
        .filter((q) => q.out > 0 && q.out <= 900 && q.s >= lo + 100 && q.s <= hi - 100)
        .sort((a, b) => a.out - b.out)[0];
      if (!near) continue;
      // 文字のある列（折り返し・コの字は 2 列の片方、直階段・かね折れは口の辺いっぱい）
      const two = (st.kind === 'u' || st.kind === 'uOpen') && hi - lo >= 1400;
      const mid = (lo + hi) / 2;
      const [l0, l1] = two ? (near.s < mid ? [lo, mid] : [mid, hi]) : mouthSpan(st);
      const s0 = l0 + 65;
      const s1 = l1 - 65;
      if (s1 - s0 < 500) continue;
      // 口の辺に重なる内壁（辺と平行で、辺から 15cm 以内。文字のある列を通っている）
      const wall = f.walls.find((w) => {
        if (w.exterior || w.arc) return false;
        const wHoriz = Math.abs(w.a.y - w.b.y) < 1;
        const wVert = Math.abs(w.a.x - w.b.x) < 1;
        if (horiz ? !wHoriz : !wVert) return false;
        if (Math.abs((horiz ? w.a.y : w.a.x) - edge) > 150) return false;
        const a = horiz ? Math.min(w.a.x, w.b.x) : Math.min(w.a.y, w.b.y);
        const b = horiz ? Math.max(w.a.x, w.b.x) : Math.max(w.a.y, w.b.y);
        return a <= s0 + 1 && b >= s1 - 1;
      });
      if (!wall) continue;
      const tOf = (v: number) => Math.abs(v - (horiz ? wall.a.x : wall.a.y));
      const t0 = Math.min(tOf(s0), tOf(s1));
      const t1 = Math.max(tOf(s0), tOf(s1));
      if (f.openings.some((o) => o.wallId === wall.id && o.t1 > t0 && o.t0 < t1)) continue;
      let k = 1;
      while (f.openings.some((o) => o.id === `${wall.id}-M${k}`)) k++;
      const op: Opening = { id: `${wall.id}-M${k}`, wallId: wall.id, kind: 'open', t0, t1, sill: 0, height: 2000, confidence: 0.5 };
      f.openings.push(op);
      if (stairMouthBlock(f, st)) {
        // 開けても人の通れる所に出ない（先が外・収納）→ 文字は別の階段のもの。元に戻す
        f.openings.splice(f.openings.indexOf(op), 1);
        continue;
      }
      opened++;
      warnings.push(`${f.level}階 階段: ${st.goesUp ? '昇り口' : '降り口'}の前に ${near.str} の文字があるので、口の辺の壁（手すり・腰壁の線を壁と読んだ所）を開口にしました（方眼で確かめられます）`);
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${f.level}F 階段の口の壁を開口に: ${wall.id} [${Math.round(t0)}-${Math.round(t1)}]（${near.str} の文字が口の前 ${Math.round(near.out)}mm）`);
    }
  }
  return opened;
}

/**
 * コの字階段（3 方回り）を上下階でそろえる: 下の階の図は切断線より下、上の階の図は上からの見え方で、
 * 片方の階でしかコの字と読めないことがある（脇の列が見えない・範囲が列だけ）。重なる階段どうしで、
 * コの字と読めた側の形（昇り口・回る向き・奥の列の長さ・角の段数）をもう片方へ写す。
 * 範囲の大きさが大きく違う（500 以上）ときは写さない（別の階段・読み違い）
 */
export function finishWrapStairs(floors: Floor[]): void {
  const area = (s: Stair) => Math.max(1, (s.maxX - s.minX) * (s.maxY - s.minY));
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp) continue;
      let up: Stair | null = null;
      let best = 0;
      for (const u of floors[i + 1].stairs) {
        if (u.goesUp) continue;
        const ix = Math.min(lo.maxX, u.maxX) - Math.max(lo.minX, u.minX);
        const iy = Math.min(lo.maxY, u.maxY) - Math.max(lo.minY, u.minY);
        if (ix <= 0 || iy <= 0) continue;
        const ov = (ix * iy) / Math.min(area(lo), area(u));
        if (ov >= 0.5 && ov > best) {
          up = u;
          best = ov;
        }
      }
      if (!up) continue;
      const wrapOf = (s: Stair) => s.kind === 'uOpen' && s.midRun != null;
      if (!wrapOf(lo) && !wrapOf(up)) continue;
      if (Math.abs(lo.maxX - lo.minX - (up.maxX - up.minX)) > 500 || Math.abs(lo.maxY - lo.minY - (up.maxY - up.minY)) > 500) continue;
      // 下の階の図（昇り口の文字・最初の列が見える）を優先
      const src = wrapOf(lo) ? lo : up;
      const corner = Math.max(lo.cornerSteps ?? 1, up.cornerSteps ?? 1) as 1 | 2 | 3;
      // 昇り口の広い段（ひな壇）は下の階の図にだけ描かれる
      // 吹抜側の作り（腰壁）は、どちらかの階の図で読めたら両方に
      const rail = lo.rail ?? up.rail;
      const wideSrc = lo.wideSteps ? lo : up.wideSteps ? up : null;
      const wide = wideSrc?.wideSteps;
      const wideShape = wideSrc?.wideShape;
      for (const st of [lo, up]) {
        if (wide) st.wideSteps = wide;
        else delete st.wideSteps;
        if (wide && wideShape) st.wideShape = wideShape;
        else delete st.wideShape;
        if (rail) st.rail = rail;
        else delete st.rail;
        st.kind = 'uOpen';
        st.entry = src.entry;
        if (src.turn) st.turn = src.turn;
        st.midRun = src.midRun;
        if (corner > 1) st.cornerSteps = corner;
        else delete st.cornerSteps;
        if (st.treadPitch == null && src.treadPitch != null) st.treadPitch = src.treadPitch;
      }
    }
  }
}

/**
 * カウンター席の前の窓: 造作のカウンター（図面で、椅子が壁に向かって並ぶ）が付く壁の窓は、
 * カウンターの天端のすぐ上から立ち上がる横長の窓（腰高 780・高さ 900）にする。
 * 御社のご提案の「横長の連窓に沿ったスタディカウンター」。以前は、仕様の「サッシ上端＝天井」で天井際の高窓になり、
 * カウンターの前が壁になっていた。立面図・設計の 3D データで高さが分かっている窓、室内窓は変えない
 */
export function windowsOverCounters(floors: Floor[]): void {
  for (const f of floors) {
    for (const it of f.planItems ?? []) {
      if (it.kind !== 'builtin' || it.variant !== 'counter' || !it.seats) continue;
      const half = ((it.w ?? 1.8) * 1000) / 2;
      const rad = (it.rot * Math.PI) / 180;
      const ax = { x: Math.cos(rad), y: Math.sin(rad) };
      for (const wall of f.walls) {
        const L = Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y) || 1;
        const u = { x: (wall.b.x - wall.a.x) / L, y: (wall.b.y - wall.a.y) / L };
        // カウンターに沿う壁で、カウンターの背がその壁に付いている（壁芯から 250 以内）
        if (Math.abs(u.x * ax.x + u.y * ax.y) < 0.98) continue;
        const t = (it.x - wall.a.x) * u.x + (it.y - wall.a.y) * u.y;
        const off = Math.abs(-(it.x - wall.a.x) * u.y + (it.y - wall.a.y) * u.x);
        if (off > 250 || t < -half || t > L + half) continue;
        for (const o of f.openings) {
          if (o.wallId !== wall.id || o.kind !== 'window' || o.heightFrom || o.interior) continue;
          // 窓の半分以上（幅の広い窓は 1m 以上）がカウンターに掛かっている
          const ov = Math.min(o.t1, t + half) - Math.max(o.t0, t - half);
          if (ov < Math.min(1000, (o.t1 - o.t0) * 0.5)) continue;
          o.sill = 780;
          o.height = 900;
          o.windowStyle = 'koshi';
          o.heightFrom = 'joinery';
        }
      }
    }
  }
}

/**
 * 窓の開き方を記号で描き分けている図面（外に三角のあるすべり出し窓が家に 2 つ以上）での、窓の高さの決め直し。
 *  - すべり出し窓は人が出入りしない → 居間でも掃き出しにしない（幅が広ければ高い位置の横長、細ければ腰窓）
 *  - 三角の無い幅の広い窓（FIX・引違い）は庭を見る大きな窓。「掃き出しは 1 か所だけ」の決まりで高窓に変えたものを戻す
 *  - 小上がり（床の段差のある部屋）の FIX は、その床の高さから立ち上げる
 *  - 小上がりに面した幅の広い室内窓は、その床の高さから鴨居（2,100）まで。戸のすぐ脇の室内窓は床から戸の高さまで（袖のガラス）
 * 事例02: LDK の南の 3 連はすべり出し = 高い位置のスリット、畳コーナーの東の 2 枚は FIX = 畳の高さからの大きな窓、
 * ホールと畳コーナーの間は大きな額縁の室内窓。記号を見ないと、畳コーナーが高窓・LDK の南の 1 つが掃き出しと、逆に立ち上がっていた。
 * 立面図・設計の 3D データ・造作で高さが分かっている窓は変えない
 */
export function windowsBySashMarks(floors: Floor[]): void {
  if ((globalThis as { __NO_SASH_MARKS?: boolean }).__NO_SASH_MARKS) return;
  const living: RoomType[] = ['ldk', 'living', 'dining', 'japanese'];
  const marks = floors.reduce((n, f) => n + f.openings.filter((o) => o.kind === 'window' && o.sash === 'awning').length, 0);
  for (const f of floors) {
    const wallById = new Map(f.walls.map((w) => [w.id, w]));
    const sides = (o: Opening): { a: Room | null; b: Room | null; inside: Room | null } | null => {
      const w = wallById.get(o.wallId);
      if (!w) return null;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t = (o.t0 + o.t1) / 2;
      const c = { x: w.a.x + u.x * t, y: w.a.y + u.y * t };
      const at = (sg: number) => f.rooms.find((r) => pointInPolygon({ x: c.x + n.x * sg * (w.thickness / 2 + 150), y: c.y + n.y * sg * (w.thickness / 2 + 150) }, r.polygon)) ?? null;
      const a = at(1);
      const b = at(-1);
      const inside = w.exterior && w.outsideSign ? (w.outsideSign > 0 ? b : a) : (a && !OUTDOOR_TYPES.includes(a.type) ? a : b);
      return { a, b, inside };
    };
    for (const o of f.openings) {
      if (o.kind !== 'window' || o.heightFrom) continue;
      const sd = sides(o);
      if (!sd) continue;
      const width = o.t1 - o.t0;
      if (o.interior) {
        const raised = Math.max(sd.a?.floorOffset ?? 0, sd.b?.floorOffset ?? 0);
        // 戸のすぐ脇の室内窓は、床から戸の高さまでの袖のガラス
        const byDoor = f.openings.some((d) => d !== o && d.wallId === o.wallId && (d.kind === 'door' || d.kind === 'sliding') && (Math.abs(d.t0 - o.t1) <= 250 || Math.abs(o.t0 - d.t1) <= 250));
        if (byDoor && width <= 900) {
          o.sill = 0;
          o.height = 2000;
          o.windowStyle = 'hakidashi';
        } else if (raised >= 150 && raised <= 600 && width >= 1200) {
          o.sill = raised;
          o.height = 2100 - raised;
          o.windowStyle = 'koshi';
        }
        continue;
      }
      if (marks < 2) continue;
      const room = sd.inside;
      if (o.sash === 'awning') {
        if (o.windowStyle !== 'hakidashi') continue;
        if (width >= 1400) Object.assign(o, { windowStyle: 'high', sill: 1300, height: 700 });
        else Object.assign(o, { windowStyle: 'koshi', sill: 900, height: 1100 });
        continue;
      }
      if (!room || !living.includes(room.type)) continue;
      if (vocabDemoted.has(o) && width >= 1500) Object.assign(o, { windowStyle: 'hakidashi', sill: 0, height: 2200 });
      // 小上がりの大きな窓は、その床の高さから
      const off = room.floorOffset ?? 0;
      if (o.windowStyle === 'hakidashi' && o.sill === 0 && off >= 150 && off <= 600) {
        o.sill = off;
        o.height = Math.max(900, o.height - off);
      }
    }
  }
}

/**
 * 階段の範囲にすっぽり入る小さな区画（4 帖以下。範囲の 7 割以上が階段の中）は、名前が何であっても階段の一部。
 * 「階段ヌック」の名前から書斎と読んだ区画（奥の列の下の 1.4 帖）に、机と椅子を置いていた（事例36）。
 * コの字（3 方回り）と読めた階段だけ（ほかの形の階段の区画分けは、これまでの読み取りのまま）
 */
export function roomsUnderStairs(floors: Floor[]): void {
  for (const f of floors) {
    for (const st of f.stairs) {
      if (st.kind !== 'uOpen' || st.midRun == null) continue;
      for (const rm of f.rooms) {
        if (rm.type === 'stairs' || rm.area > 4 * 1.62) continue;
        const bx = bboxOf(rm.polygon);
        const ix = Math.min(bx.maxX, st.maxX) - Math.max(bx.minX, st.minX);
        const iy = Math.min(bx.maxY, st.maxY) - Math.max(bx.minY, st.minY);
        if (ix <= 0 || iy <= 0) continue;
        if ((ix * iy) / Math.max(1, (bx.maxX - bx.minX) * (bx.maxY - bx.minY)) < 0.7) continue;
        rm.type = 'stairs';
        // 図面の記号から読んだ家具は残す（置き直さない）。区画の種類だけを直す
      }
    }
  }
}

/**
 * 階段の吹抜の木（シンボルツリー）: コの字階段の中央の吹抜に掛かる大きな植物の記号（直径 760 以上）は、
 * 吹抜の中に地植えした木として読む（位置を吹抜の中へ寄せ、高さを上の階の腰の高さまで）。
 * 御社のご提案の「階段ヌック」: 階段が木を囲んで回り、玄関からも 2 階からも木が見える。
 * 以前は鉢植えの観葉植物（高さ 1.7m）を、階段の昇り口の前の床に置いていた。
 * ひな壇のある階段（吹抜の底が台）は対象外
 */
export function treesInStairWells(floors: Floor[]): void {
  for (const f of floors) {
    for (const it of f.planItems ?? []) {
      if (it.kind !== 'plant' || (it.w ?? 1) < 1.08 || (it.h ?? 0) >= 2) continue;
      const r = (it.w ?? 1) * 350;
      for (const st of f.stairs) {
        if (!st.goesUp || st.kind !== 'uOpen' || st.wideSteps) continue;
        const lay = stairLayout(st, effectiveStepCount(f.height || 2900, st));
        const w = lay.well;
        if (!w || w.maxX - w.minX < 700 || w.maxY - w.minY < 350) continue;
        // 記号の円が吹抜に掛かっている（中心が、吹抜から半径ぶん以内）
        const dx = Math.max(w.minX - it.x, 0, it.x - w.maxX);
        const dy = Math.max(w.minY - it.y, 0, it.y - w.maxY);
        if (Math.hypot(dx, dy) > r) continue;
        // 幹は吹抜の縁から 250 以上内側（狭い吹抜は中央）
        const inset = (lo: number, hi: number, v: number) => (hi - lo < 500 ? (lo + hi) / 2 : Math.min(hi - 250, Math.max(lo + 250, v)));
        it.x = Math.round(inset(w.minX, w.maxX, it.x));
        it.y = Math.round(inset(w.minY, w.maxY, it.y));
        it.h = +Math.min(4.2, (f.height || 2900) / 1000 + 0.9).toFixed(2);
        const room = f.rooms.find((rm) => pointInPolygon({ x: it.x, y: it.y }, rm.polygon));
        if (room) it.roomId = room.id;
        break;
      }
    }
  }
}

/**
 * 上下階の階段が「同じ大きさなのに半間の倍数だけずれて重なっている」とき、上の階を動かす量（ぴったり重なる位置へ）。
 * 動かさない（すでに重なっている・大きさが違う・壁の乗りが悪くなる・上の階が下の階からはみ出す）ときは null
 */
export function stairAlignShift(lower: Floor, upper: Floor): Vec2 | null {
  const m = matchStairs(lower, upper);
  if (!m || m.iou >= 0.8) return null;
  const a = m.lower;
  const b = m.upper;
  // 同じ大きさの階段（切断線の先まで読めた範囲どうし）
  if (Math.abs(a.maxX - a.minX - (b.maxX - b.minX)) > 150 || Math.abs(a.maxY - a.minY - (b.maxY - b.minY)) > 150) return null;
  const snap = (v: number) => Math.round(v / 455) * 455 || 0;
  const d = { x: snap(-m.dx), y: snap(-m.dy) };
  if ((!d.x && !d.y) || Math.max(Math.abs(d.x), Math.abs(d.y)) > 1820) return null;
  const moved: Stair = { ...b, minX: b.minX + d.x, maxX: b.maxX + d.x, minY: b.minY + d.y, maxY: b.maxY + d.y };
  if (stairIoU(a, moved) < 0.9) return null;
  // 壁の乗りが悪くならないこと、上の階が下の階の外へはみ出さないこと
  if (wallFitRatio(lower, upper, d) < wallFitRatio(lower, upper) - 0.02) return null;
  const shifted = { ...upper, outline: upper.outline.map((l) => l.map((q) => ({ x: q.x + d.x, y: q.y + d.y }))) };
  if (overhangArea(lower, shifted) > overhangArea(lower, upper) + 1) return null;
  return d;
}

/**
 * 上下階の重ね位置の検算（外壁）: 上の階の外壁が、下の階の外壁から半間（455）だけずれて平行に並んでいて、
 * 半間動かせば 1 面まるごと（2 間以上）そろうなら、そろう位置へ直す量を返す。
 *
 * 910 の格子に乗った家は、室内の壁の重なりだけでは半間ずれた位置も同じくらい良く見える。
 * 外壁が 1 面まるごと 455 だけはね出す・455 だけ下がる納まりはまず無い（柱・基礎・屋根がその分だけ増える）ので、
 * 階段が決め手にならないとき（片方が読み切れていない）は、外壁がそろう位置を取る。
 * 動かすと、いまそろっている外壁がずれる・壁の乗りが悪くなる・階段の重なりが大きく減る、のどれかなら直さない
 * （事例03: 1 階の階段がかね折れの 1 列目しか読めず、2 階は 2 本の階段が重なって 1 つに読めていて、1 階が 455 西にずれていた。
 *   東の外壁 5.5 m がそろう位置へ直すと、階段室の東の壁も上下でそろう）
 */
export function flushAlignShift(lower: Floor, upper: Floor): Vec2 | null {
  type AX = { v: boolean; c: number; t0: number; t1: number };
  const ext = (f: Floor): AX[] => {
    const out: AX[] = [];
    for (const w of f.walls) {
      if (!w.exterior) continue;
      if (Math.abs(w.a.x - w.b.x) < 1) out.push({ v: true, c: w.a.x, t0: Math.min(w.a.y, w.b.y), t1: Math.max(w.a.y, w.b.y) });
      else if (Math.abs(w.a.y - w.b.y) < 1) out.push({ v: false, c: w.a.y, t0: Math.min(w.a.x, w.b.x), t1: Math.max(w.a.x, w.b.x) });
    }
    return out;
  };
  const A = ext(lower);
  const B = ext(upper);
  if (!A.length || !B.length) return null;
  /** 上の階を d だけ動かしたとき、外壁どうしが同じ面にそろう長さ */
  const flush = (d: Vec2): number => {
    let sum = 0;
    for (const b of B)
      for (const a of A) {
        if (a.v !== b.v) continue;
        const dc = b.v ? d.x : d.y;
        const dt = b.v ? d.y : d.x;
        if (Math.abs(a.c - (b.c + dc)) > 40) continue;
        sum += Math.max(0, Math.min(a.t1, b.t1 + dt) - Math.max(a.t0, b.t0 + dt));
      }
    return sum;
  };
  const base = flush({ x: 0, y: 0 });
  let best: { d: Vec2; gain: number } | null = null;
  for (const d of [
    { x: 455, y: 0 },
    { x: -455, y: 0 },
    { x: 0, y: 455 },
    { x: 0, y: -455 },
  ]) {
    const gain = flush(d) - base;
    if (gain >= 3640 && (!best || gain > best.gain)) best = { d, gain };
  }
  if (!best) return null;
  const d = best.d;
  // 室内の壁も含めた壁の乗りが悪くならないこと
  if (wallFitRatio(lower, upper, d) < wallFitRatio(lower, upper)) return null;
  // 上の階が下の階の外へ大きくはみ出さないこと
  const shifted = { ...upper, outline: upper.outline.map((l) => l.map((q) => ({ x: q.x + d.x, y: q.y + d.y }))) };
  if (overhangArea(lower, shifted) > overhangArea(lower, upper) + 1) return null;
  // 階段: よく重なっている階段（同じ範囲に読めている）を引き離さない。動かした後も重なっていること
  const m = matchStairs(lower, upper);
  if (m) {
    const moved: Stair = { ...m.upper, minX: m.upper.minX + d.x, maxX: m.upper.maxX + d.x, minY: m.upper.minY + d.y, maxY: m.upper.maxY + d.y };
    const iou = stairIoU(m.lower, moved);
    // 小さいほうの階段（読み切れていない側）が、大きいほうの範囲に 7 割以上入っていること
    const ix = Math.max(0, Math.min(m.lower.maxX, moved.maxX) - Math.max(m.lower.minX, moved.minX));
    const iy = Math.max(0, Math.min(m.lower.maxY, moved.maxY) - Math.max(m.lower.minY, moved.minY));
    const small = Math.min((m.lower.maxX - m.lower.minX) * (m.lower.maxY - m.lower.minY), (moved.maxX - moved.minX) * (moved.maxY - moved.minY));
    if (small <= 0 || (ix * iy) / small < 0.7 || iou < m.iou - 0.12) return null;
  }
  return d;
}

/** 階段の辺 side の、辺に沿った位置 frac（0〜1。辺の左／上の端から）から外へ出られるか（400mm 先までに壁が無いか、そこに戸・開口がある） */
export function stairSideOpen(f: Pick<Floor, 'walls' | 'openings'>, st: Stair, side: Stair['entry'], frac = 0.5): boolean {
  const horiz = side === 'n' || side === 's';
  const along = horiz ? st.minX + (st.maxX - st.minX) * frac : st.minY + (st.maxY - st.minY) * frac;
  const edge = horiz ? { x: along, y: side === 'n' ? st.minY : st.maxY } : { x: side === 'w' ? st.minX : st.maxX, y: along };
  const dir = side === 'n' ? { x: 0, y: -1 } : side === 's' ? { x: 0, y: 1 } : side === 'e' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  // 範囲の縁は壁の芯に寄せてあることがある（内側 200mm から見る）
  const from = { x: edge.x - dir.x * 200, y: edge.y - dir.y * 200 };
  const to = { x: edge.x + dir.x * 400, y: edge.y + dir.y * 400 };
  const cross = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
    const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  };
  return !f.walls.some((w) => {
    if (!cross(from, to, w.a, w.b)) return false;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const t = ((edge.x - w.a.x) * (w.b.x - w.a.x) + (edge.y - w.a.y) * (w.b.y - w.a.y)) / L;
    return !f.openings.some((o) => o.wallId === w.id && o.kind !== 'window' && t >= o.t0 - 300 && t <= o.t1 + 300);
  });
}

/**
 * 上の階の階段（降りる階段）の範囲を下の階に合わせたあと、降り口が壁を向いていたら決め直す。
 * 下の階の階段の「上の端」（最後の列の先）から降りる: まっすぐ出られればその辺、壁なら上の端の横（開いている側）から入って曲がる
 * （事例37 2 階: 東の端の踊り場へ北から入り、西へ降りる。範囲を 4,550 に広げると東の壁向きの降り口になっていた）
 */
function fixTopEntry(fUp: Floor, up: Stair, lo: Stair): void {
  if (stairSideOpen(fUp, up, up.entry)) return;
  const opposite: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
  /** 昇る人の右手側の辺（stairFrame と同じ向き） */
  const rightOf: Record<Stair['entry'], Stair['entry']> = { n: 'w', s: 'e', w: 's', e: 'n' };
  // 下の階の階段の、上の端がある辺
  let top: Stair['entry'];
  if (lo.kind === 'straight') top = opposite[lo.entry];
  else if (lo.kind === 'l') top = (lo.turn ?? 'right') === 'right' ? rightOf[lo.entry] : opposite[rightOf[lo.entry]];
  else top = lo.entry;
  if (stairSideOpen(fUp, up, top)) {
    up.entry = top;
    if (lo.kind !== 'l') up.kind = lo.kind;
    return;
  }
  if (lo.kind === 'u' || lo.kind === 'uOpen') return;
  // 上の端の横: 端から半間の位置で、開いている側
  const horizTop = top === 'e' || top === 'w';
  const frac = (() => {
    const len = horizTop ? up.maxX - up.minX : up.maxY - up.minY;
    const f = Math.min(0.5, 455 / Math.max(1, len));
    return top === 'e' || top === 's' ? 1 - f : f;
  })();
  const sides: Stair['entry'][] = horizTop ? ['n', 's'] : ['w', 'e'];
  const open = sides.filter((sd) => stairSideOpen(fUp, up, sd, frac));
  if (open.length !== 1) return;
  const entry = open[0];
  // 入ってから、上の端と反対の向き（下の階へ降りていく向き）へ曲がる
  const runTo = opposite[top];
  up.kind = 'l';
  up.entry = entry;
  up.turn = rightOf[entry] === runTo ? 'right' : 'left';
}

/**
 * 同じ階段を 2 つに読まない: コの字階段の 2 つの折り返しが別々の候補になり、壁まで広げた矩形が重なる
 * （事例01 1st-2: 2,275×1,820 の階段の中に 1,365 角の「階段」がもう 1 つでき、3D に二重の階段が出ていた）。
 * 小さいほうの 5 割以上が大きいほうに入っていれば、大きいほうだけ残す。id は F{階}-S{番号} で振り直す
 */
export function dedupeStairs(stairs: Stair[], level: number): void {
  for (let i = stairs.length - 1; i >= 0; i--) {
    const a = stairs[i];
    const areaA = (a.maxX - a.minX) * (a.maxY - a.minY);
    const covered = stairs.some((b, j) => {
      if (j === i) return false;
      const areaB = (b.maxX - b.minX) * (b.maxY - b.minY);
      if (areaB < areaA || (areaB === areaA && j > i)) return false;
      const ix = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const iy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      return ix > 0 && iy > 0 && (ix * iy) / areaA >= 0.5;
    });
    if (covered) stairs.splice(i, 1);
  }
  stairs.forEach((st, i) => (st.id = `F${level}-S${i + 1}`));
}

/**
 * 「1階平面図」などの見出しを図面に1対1で割り当てる。
 * 見出しは図面の真下（または真上）に置かれることが多いので、横方向のずれを重く評価する。
 */
export function assignFloorTitles(plans: PlanData[], pages: PageMm[]) {
  const cands: { plan: PlanData; title: MmText; floor: number; score: number }[] = [];
  for (const page of pages) {
    const onPage = plans.filter((p) => p.pageIndex === page.pageIndex);
    // 見出しとみなす文字: 「1階平面図」、または「1階」の直後（同じ行の右）に「平面図」がある
    const isTitle = (t: MmText) => {
      const s0 = normalizeText(t.str);
      if (/平面|PLAN/.test(s0)) return true;
      return followingOnLine(t, page.texts, 12).some((q) => /^平面/.test(normalizeText(q.str).replace(/\s/g, '')));
    };
    for (const t of page.texts) {
      const f = withBasementPrefix(parseFloorTitle(t.str), t, page.texts);
      if (f == null || !isTitle(t)) continue;
      // 図面名欄の「1階平面図, 2階平面図」のように 1 行に複数の階が並ぶものは見出しではない
      const s0 = normalizeText(t.str);
      if (/[,、，]/.test(s0) && /平面/.test(s0)) continue;
      if (followingOnLine(t, page.texts, 3).some((q) => parseFloorTitle(q.str) != null && parseFloorTitle(q.str) !== f)) continue;
      const lenOf = (pl: PlanData) => pl.walls.reduce((s0, w) => s0 + Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), 0);
      const maxLen = Math.max(...onPage.map(lenOf));
      for (const p of onPage) {
        const b = p.bbox;
        const dx = Math.max(0, b.minX - t.x, t.x - b.maxX);
        const dy = Math.max(0, b.minY - t.y, t.y - b.maxY);
        const h = b.maxY - b.minY;
        const w = b.maxX - b.minX;
        // 見出しと図の間に面積表・注記が入ると図の高さの 0.9 倍より離れる（事例01 1st-2: 5.6 m 角の 2 階の 6.6 m 下に「2階 平面図」）
        if (onPage.length > 1 && (dy > Math.max(h * 0.9, 7000) || dx > w * 0.6)) continue;
        // 図面名は図の「下」に書くのが決まり。上下に図が並ぶ図面では、上の図の見出しが下の図の真上に来るので、
        // 「図の上にある見出し」は図の高さ分だけ遠いものとして扱う（事例03: 3 階の見出しが 2 階の図に付き、2 階と 3 階が入れ替わっていた）
        const above = t.y < b.minY;
        // 図と見出しの間に描かれた小さな図（変更案・部分図）が見出しを取らないように、小さな図は最後の候補にする
        const small = lenOf(p) < maxLen * 0.4;
        cands.push({ plan: p, title: t, floor: f, score: dx * 3 + dy + (above ? h : 0) + (small ? 100000 : 0) });
      }
    }
  }
  cands.sort((a, b) => a.score - b.score);
  const usedPlan = new Set<PlanData>();
  const usedTitle = new Set<MmText>();
  const usedFloor = new Set<string>();
  for (const c of cands) {
    const fk = `${c.plan.pageIndex}:${c.floor}`;
    if (usedPlan.has(c.plan) || usedTitle.has(c.title) || usedFloor.has(fk)) continue;
    c.plan.floorHint = c.floor;
    if (c.floor < 1 && isGarageFloorTitle(c.title.str)) c.plan.garageFloorTitle = true;
    usedPlan.add(c.plan);
    usedTitle.add(c.title);
    usedFloor.add(fk);
  }
}

/** 各階の外形を真上から重ねた面積（㎡。100mm の格子で数える。建築面積の検算用） */
export function outlineUnionArea(floors: { outline: Vec2[][] }[]): number {
  const loops = floors.flatMap((f) => f.outline).filter((l) => l.length >= 3);
  if (!loops.length) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const l of loops)
    for (const q of l) {
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
  const step = 100;
  let n = 0;
  for (let y = minY + step / 2; y < maxY; y += step) for (let x = minX + step / 2; x < maxX; x += step) if (loops.some((l) => pointInPolygon({ x, y }, l))) n++;
  return (n * step * step) / 1e6;
}

/** 上階の図面を下階に位置合わせするための平行移動量（壁の重なり・階段位置・外形の包含で評価） */
export function alignOffset(base: PlanData, other: PlanData, mode: 'walls' | 'stairs' = 'walls'): Vec2 {
  return alignOffsetRanked(base, other, mode)[0]?.d ?? { x: 0, y: 0 };
}

/** alignOffset の候補を点の高い順に（先頭が alignOffset の答え）。面積表の建築面積での検算が、2 番目以降の候補も試すのに使う */
export function alignOffsetRanked(base: PlanData, other: PlanData, mode: 'walls' | 'stairs' = 'walls'): { d: Vec2; score: number }[] {
  type AX = { c: number; t0: number; t1: number };
  const axesOf = (p: PlanData, vertical: boolean): AX[] =>
    p.walls
      .filter((w) => (vertical ? Math.abs(w.u.y) > 0.99 : Math.abs(w.u.x) > 0.99))
      .map((w) =>
        vertical
          ? { c: w.a.x, t0: Math.min(w.a.y, w.b.y), t1: Math.max(w.a.y, w.b.y) }
          : { c: w.a.y, t0: Math.min(w.a.x, w.b.x), t1: Math.max(w.a.x, w.b.x) },
      );
  const AV = axesOf(base, true);
  const AH = axesOf(base, false);
  const BV = axesOf(other, true);
  const BH = axesOf(other, false);
  const overlapScore = (A: AX[], B: AX[], dc: number, dt: number) => {
    let s = 0;
    for (const b of B) {
      for (const a of A) {
        if (Math.abs(a.c - (b.c + dc)) > 25) continue;
        s += Math.max(0, Math.min(a.t1, b.t1 + dt) - Math.max(a.t0, b.t0 + dt));
      }
    }
    return s;
  };
  // 1次元の候補（重みの大きい順に上位のみ）
  const cands1d = (A: AX[], B: AX[]) => {
    const m = new Map<number, number>();
    for (const a of A)
      for (const b of B) {
        const c = Math.round(a.c - b.c);
        m.set(c, (m.get(c) ?? 0) + Math.min(a.t1 - a.t0, b.t1 - b.t0));
      }
    return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([c]) => c);
  };
  const dxs = new Set(cands1d(AV, BV));
  const dys = new Set(cands1d(AH, BH));
  dxs.add(Math.round(base.bbox.minX - other.bbox.minX));
  dys.add(Math.round(base.bbox.minY - other.bbox.minY));
  // 階段の一致
  const sa = detectStairs(base.segs, base.bbox, !!base.traced);
  const sb = detectStairs(other.segs, other.bbox, !!other.traced);
  const dbg = (globalThis as { __alignDebug?: boolean }).__alignDebug;
  if (dbg) console.log(`[align] base stairs ${JSON.stringify(sa.map((s) => [s.minX, s.minY, s.maxX, s.maxY]))} other stairs ${JSON.stringify(sb.map((s) => [s.minX, s.minY, s.maxX, s.maxY]))} other bbox ${JSON.stringify(other.bbox)}`);
  for (const a of sa)
    for (const b of sb) {
      dxs.add(Math.round((a.minX + a.maxX) / 2 - (b.minX + b.maxX) / 2));
      dys.add(Math.round((a.minY + a.maxY) / 2 - (b.minY + b.maxY) / 2));
    }
  // エレベーター（EV）は上下階で同じ位置に通る → 文字の位置を合わせる候補と加点
  const evOf = (p: PlanData) => p.texts.filter((t) => /^(EV|ＥＶ|ELV|ＥＬＶ|エレベーター)$/i.test(normalizeText(t.str).replace(/\s/g, '')));
  const evA = evOf(base);
  const evB = evOf(other);
  for (const a of evA)
    for (const b of evB) {
      dxs.add(Math.round(a.x - b.x));
      dys.add(Math.round(a.y - b.y));
    }
  const areaB = (other.bbox.maxX - other.bbox.minX) * (other.bbox.maxY - other.bbox.minY);
  // 階段の昇り始めの端（下の階の図の UP の文字に近い端）。上下階の図で長さの違う階段は、昇り始めの端がそろう:
  // 下の階の図は切断線から先が描かれず、上の階の図は上がり切りまで描くので、長さが違うのは上の端の側。
  // 重なりの割合（IoU）は上の端をそろえても下の端をそろえても同じ値になるので、壁の少ない階（塔屋だけの階）は決め手が無かった
  // （事例04 4 階: 塔屋の北の壁が 3 階の階段の突き当たりの壁に、南の壁が 3 階の南の壁に、どちらも同じ長さで重なり、
  //   3 階の突き当たりの厚い壁が読めるようになったら、塔屋が段 2 つぶん（474mm）南へずれた）
  const upMarks = (globalThis as { __NO_ALIGN_STAIR_FOOT?: boolean }).__NO_ALIGN_STAIR_FOOT ? [] : base.texts.filter((t) => parseStairMark(t.str) === 'up');
  const footOf = (a: (typeof sa)[number]): { y: boolean; max: boolean } | null => {
    const y = a.treadOrient === 'h';
    let bestD = 1500;
    let max: boolean | null = null;
    for (const t of upMarks) {
      // 文字は階段のそば（昇り口の 1 段手前〜横）。離れた階段の文字は見ない
      if (t.x < a.minX - 1500 || t.x > a.maxX + 1500 || t.y < a.minY - 1500 || t.y > a.maxY + 1500) continue;
      const p = y ? t.y : t.x;
      const d0 = Math.abs(p - (y ? a.minY : a.minX));
      const d1 = Math.abs(p - (y ? a.maxY : a.maxX));
      if (Math.abs(d0 - d1) < 300) continue;
      if (Math.min(d0, d1) < bestD) {
        bestD = Math.min(d0, d1);
        max = d1 < d0;
      }
    }
    return max == null ? null : { y, max };
  };
  const feet = sa.map(footOf);
  const ranked: { d: Vec2; score: number }[] = [];
  for (const dx of dxs)
    for (const dy of dys) {
      const wallScore = overlapScore(AV, BV, dx, dy) + overlapScore(AH, BH, dy, dx);
      // 階段は上下階で必ず同じ位置に通る → いちばん良く重なる階段の組で壁の点を重み付けし、さらに加点する
      // （事例01: 2 階 5 × 6.4 m の壁は 1 階の玄関・ガレージの壁にも 910 の格子で良く重なり、階段から 6 m 離れた所に載っていた。
      //   壁の重なりだけでは小さな 2 階の位置は決まらない。階段が読めていない図面は壁だけで決める）
      // 重なりは IoU（重なり ÷ 合わせた範囲）で見る: 同じ大きさの階段が同じ位置にあるときだけ 1 に近づき、
      // 車の記号の縞（事例01のガレージで階段に見えた 1.3 × 0.9 m）に 2 階の階段 1.8 × 1.8 m が載っても 0.4 止まり
      let stairBest = 0;
      let footAligned = false;
      for (let ai = 0; ai < sa.length; ai++) {
        const a = sa[ai];
        for (const b of sb) {
          const ix = Math.max(0, Math.min(a.maxX, b.maxX + dx) - Math.max(a.minX, b.minX + dx));
          const iy = Math.max(0, Math.min(a.maxY, b.maxY + dy) - Math.max(a.minY, b.minY + dy));
          const inter = ix * iy;
          const union = (a.maxX - a.minX) * (a.maxY - a.minY) + (b.maxX - b.minX) * (b.maxY - b.minY) - inter;
          if (union > 0) stairBest = Math.max(stairBest, inter / union);
          // 昇り始めの端がそろっている（同じ向きの段の並び・半分以上重なる階段どうし）
          const ft = feet[ai];
          if (ft && union > 0 && inter / union >= 0.5 && (b.treadOrient === 'h') === ft.y) {
            const ea = ft.y ? (ft.max ? a.maxY : a.minY) : ft.max ? a.maxX : a.minX;
            const eb = ft.y ? (ft.max ? b.maxY : b.minY) + dy : (ft.max ? b.maxX : b.minX) + dx;
            if (Math.abs(ea - eb) <= 40) footAligned = true;
          }
        }
      }
      // 'walls': 壁の重なりが主で階段は加点（既定）。'stairs': 階段の重なりが主（面積表の建築面積が合わないときの再試行。
      // 既定にすると、デッキの縞・車の記号を階段と見た図面（事例07・事例05・事例08）で逆にずれる）
      let score = mode === 'stairs' && sa.length && sb.length ? wallScore * (0.15 + 0.85 * stairBest) + 80000 * stairBest : wallScore + 20000 * stairBest;
      // 同点に近いときの決め手（壁 0.8m ぶん）。壁の重なりがはっきり違うときは変わらない
      if (footAligned) score += 800;
      for (const a of evA) for (const b of evB) score += 30000 * Math.max(0, 1 - Math.hypot(a.x - (b.x + dx), a.y - (b.y + dy)) / 600);
      if (dbg && (stairBest > 0 || score > 20000 || (dbg as unknown) === 2)) console.log(`[align] d=(${dx},${dy}) wall=${Math.round(wallScore)} stair=${stairBest.toFixed(2)} score=${Math.round(score)}`);
      // 上階が下階の外形からはみ出す面積にペナルティ
      const ix = Math.max(0, Math.min(base.bbox.maxX, other.bbox.maxX + dx) - Math.max(base.bbox.minX, other.bbox.minX + dx));
      const iy = Math.max(0, Math.min(base.bbox.maxY, other.bbox.maxY + dy) - Math.max(base.bbox.minY, other.bbox.minY + dy));
      score -= 10000 * (1 - (ix * iy) / Math.max(1, areaB));
      ranked.push({ d: { x: dx, y: dy }, score });
    }
  // 同点は先に出た候補が先（安定ソート）
  return ranked.sort((a, b) => b.score - a.score);
}

/** 壁のうち、図面の縦横に沿わない（斜めの）壁の長さの割合 */
export function obliqueWallShare(p: Pick<PlanData, 'walls'>): number {
  let all = 0;
  let obl = 0;
  for (const w of p.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    all += L;
    if (Math.abs(w.u.x) < 0.995 && Math.abs(w.u.y) < 0.995) obl += L;
  }
  return all > 0 ? obl / all : 0;
}

/**
 * 斜めの壁も含めた、壁の重なりでの位置合わせ（地下の図 → 1 階の図）。alignOffset は図面の縦横に沿う壁しか見ないので、
 * 斜めに置かれた地下の車庫（16° 振れた外壁）は 1 階の縦横の壁の一部に合わさって、1 階の斜めの棟から 12m 離れた所に載っていた。
 * base の壁を 100mm の升に向き（5° 刻み）つきで塗り、other の壁の上の点が、同じ向きの base の壁に載る長さが最も長いずらし量を探す
 * （粗く 200mm で探してから 20mm で詰める）。戻り値の d は other に足すずらし量、score は載った長さ (mm)
 */
export function alignByWallRaster(base: Pick<PlanData, 'walls' | 'bbox'>, other: Pick<PlanData, 'walls' | 'bbox'>, near?: { d: Vec2; r: number }): { d: Vec2; score: number } {
  const RES = 100;
  const BINS = 36;
  const binOf = (u: Vec2) => {
    let a = (Math.atan2(u.y, u.x) * 180) / Math.PI;
    a = ((a % 180) + 180) % 180;
    return Math.floor(a / 5) % BINS;
  };
  const pad = 600;
  const x0 = base.bbox.minX - pad;
  const y0 = base.bbox.minY - pad;
  const w = Math.ceil((base.bbox.maxX - base.bbox.minX + 2 * pad) / RES) + 1;
  const h = Math.ceil((base.bbox.maxY - base.bbox.minY + 2 * pad) / RES) + 1;
  const mask = new Uint32Array(w * h);
  for (const wl of base.walls) {
    const L = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y);
    if (L < 300) continue;
    const b = binOf(wl.u);
    const bits = (1 << b) | (1 << ((b + 1) % BINS)) | (1 << ((b + BINS - 1) % BINS));
    const n = Math.ceil(L / (RES / 2));
    for (let i = 0; i <= n; i++) {
      const px = wl.a.x + ((wl.b.x - wl.a.x) * i) / n;
      const py = wl.a.y + ((wl.b.y - wl.a.y) * i) / n;
      // 壁芯の両側 ±150mm（線の太さと読み取りの揺れ）
      for (let k = -1; k <= 1; k++) {
        const cx = Math.floor((px + wl.n.x * k * 150 - x0) / RES);
        const cy = Math.floor((py + wl.n.y * k * 150 - y0) / RES);
        if (cx >= 0 && cy >= 0 && cx < w && cy < h) mask[cy * w + cx] |= bits;
      }
    }
  }
  const pts: { x: number; y: number; bit: number }[] = [];
  for (const wl of other.walls) {
    const L = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y);
    if (L < 300) continue;
    const bit = 1 << binOf(wl.u);
    const n = Math.max(1, Math.round(L / RES));
    for (let i = 0; i < n; i++) pts.push({ x: wl.a.x + ((wl.b.x - wl.a.x) * (i + 0.5)) / n, y: wl.a.y + ((wl.b.y - wl.a.y) * (i + 0.5)) / n, bit });
  }
  const score = (dx: number, dy: number) => {
    let s = 0;
    for (const q of pts) {
      const cx = Math.floor((q.x + dx - x0) / RES);
      const cy = Math.floor((q.y + dy - y0) / RES);
      if (cx >= 0 && cy >= 0 && cx < w && cy < h && mask[cy * w + cx] & q.bit) s++;
    }
    return s * RES;
  };
  let best = { d: { x: 0, y: 0 }, score: -1 };
  const search = (xa: number, xb: number, ya: number, yb: number, step: number) => {
    for (let dx = xa; dx <= xb; dx += step)
      for (let dy = ya; dy <= yb; dy += step) {
        const sc = score(dx, dy);
        if (sc > best.score) best = { d: { x: dx, y: dy }, score: sc };
      }
  };
  if (near) search(near.d.x - near.r, near.d.x + near.r, near.d.y - near.r, near.d.y + near.r, 200);
  else search(Math.floor((base.bbox.minX - other.bbox.maxX) / 200) * 200, base.bbox.maxX - other.bbox.minX, Math.floor((base.bbox.minY - other.bbox.maxY) / 200) * 200, base.bbox.maxY - other.bbox.minY, 200);
  const c = best.d;
  best = { d: c, score: score(c.x, c.y) };
  search(c.x - 300, c.x + 300, c.y - 300, c.y + 300, 20);
  return best;
}

export function translatePlan(p: PlanData, d: Vec2) {
  const tr = (q: Vec2) => ({ x: q.x + d.x, y: q.y + d.y });
  for (const w of p.walls) {
    w.a = tr(w.a);
    w.b = tr(w.b);
    const dt = d.x * w.u.x + d.y * w.u.y;
    const dO = d.x * w.n.x + d.y * w.n.y;
    w.t0 += dt;
    w.t1 += dt;
    w.o += dO;
    for (const op of w.openings) {
      op.t0 += dt;
      op.t1 += dt;
      op.o += dO;
    }
  }
  if ((globalThis as any).__DBG_PLANS) {
    console.log('translate page', p.pageIndex, 'floorHint', p.floorHint, 'by', Math.round(d.x), Math.round(d.y));
    const q = p as PlanData & { __dbgShift?: Vec2 };
    q.__dbgShift = { x: (q.__dbgShift?.x ?? 0) + d.x, y: (q.__dbgShift?.y ?? 0) + d.y };
  }
  p.texts = p.texts.map((t) => ({ ...t, x: t.x + d.x, y: t.y + d.y }));
  p.segs = p.segs.map((s) => ({ ...s, a: tr(s.a), b: tr(s.b) }));
  p.arcs = p.arcs.map((a) => ({ ...a, p0: tr(a.p0), p1: tr(a.p1), p2: tr(a.p2), p3: tr(a.p3) }));
  p.siteTexts = p.siteTexts.map((t) => ({ ...t, x: t.x + d.x, y: t.y + d.y }));
  p.siteSegs = p.siteSegs.map((s) => ({ ...s, a: tr(s.a), b: tr(s.b) }));
  p.wallPolys = p.wallPolys.map((poly) => poly.map(tr));
  p.sashPolys = p.sashPolys.map((poly) => poly.map(tr));
  if (p.wideMasks) p.wideMasks = p.wideMasks.map((poly) => poly.map(tr));
  p.roomFills = p.roomFills.map((poly) => poly.map(tr));
  if (p.joineryFills) p.joineryFills = p.joineryFills.map((r) => ({ minX: r.minX + d.x, minY: r.minY + d.y, maxX: r.maxX + d.x, maxY: r.maxY + d.y }));
  if (p.paint) p.paint = p.paint.map((f) => ({ ...f, polygon: f.polygon.map(tr) }));
  if (p.thinDark) p.thinDark = p.thinDark.map((poly) => poly.map(tr));
  if (p.trimBands) p.trimBands = p.trimBands.map((poly) => poly.map(tr));
  if (p.woodBands) p.woodBands = p.woodBands.map((poly) => poly.map(tr));
  if (p.postMarks) p.postMarks = p.postMarks.map((q) => ({ ...q, x: q.x + d.x, y: q.y + d.y }));
  if (p.strayWalls) p.strayWalls = translateStrayWalls(p.strayWalls, d);
  if (p.cutPolys) p.cutPolys = p.cutPolys.map((poly) => poly.map(tr));
  if (p.scanColor) p.scanColor = { ...p.scanColor, ox: p.scanColor.ox + d.x, oy: p.scanColor.oy + d.y };
  if (p.sketchLines) p.sketchLines = p.sketchLines.map((sg) => ({ ...sg, a: tr(sg.a), b: tr(sg.b) }));
  p.bbox = { minX: p.bbox.minX + d.x, maxX: p.bbox.maxX + d.x, minY: p.bbox.minY + d.y, maxY: p.bbox.maxY + d.y };
}

/**
 * 組み立てた階を木造のモジュール格子（半間 455 / 500）へ寄せる。
 * 部屋の区切りは図面の線のまま解析し、結果（壁芯・開口・部屋・外形・階段）だけを格子へ寄せる。
 * 縦横の壁の芯を格子へ寄せ、壁の端は接していた直交する壁の芯へ付け直し、部屋・外形の頂点は元の壁を追って動かす。
 * 斜めの壁・格子から大きく外れた壁はそのまま。
 * marks は、壁にしなかった柱の印（absorbPostMarks が外した短い壁）。壁としては持たないが、壁の端・部屋の頂点の寄せ先としては
 * これまでどおり使う: 柱の立つ所で止まる壁の端（半間の格子に乗らない袖壁の先の柱など）が、遠くの別の壁の通りへ引かれないように
 */
export function snapFloorWalls(f: Floor, m: ModuleFit, marks: Wall[] = []) {
  const tol = snapTolerance(m.grid);
  const tolEnd = endTolerance(m.grid);
  type Ax = { wall: Wall; horiz: boolean; oldAxis: number; newAxis: number; lo: number; hi: number };
  const axes: Ax[] = [];
  /** 寄せ先として見る芯（壁と、壁にしなかった柱の印） */
  const guides: Ax[] = [];
  for (const w of [...f.walls, ...marks]) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 1) continue;
    const horiz = Math.abs(w.b.y - w.a.y) < L * 0.02;
    const vert = Math.abs(w.b.x - w.a.x) < L * 0.02;
    if (!horiz && !vert) continue;
    const oldAxis = horiz ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2;
    const sn = snapCoord(oldAxis, horiz ? m.phaseY : m.phaseX, m.grid);
    const e0 = horiz ? w.a.x : w.a.y;
    const e1 = horiz ? w.b.x : w.b.y;
    const ax: Ax = { wall: w, horiz, oldAxis, newAxis: Math.abs(sn - oldAxis) <= tol ? sn : oldAxis, lo: Math.min(e0, e1), hi: Math.max(e0, e1) };
    guides.push(ax);
    if (!marks.includes(w)) axes.push(ax);
  }
  /** 元の位置 v に最も近かった（横 or 縦の）壁の芯 */
  const nearestAxis = (v: number, horiz: boolean, within: number): Ax | null => {
    let best: Ax | null = null;
    for (const ax of guides) {
      if (ax.horiz !== horiz) continue;
      const d = Math.abs(ax.oldAxis - v);
      if (d <= within && (!best || d < Math.abs(best.oldAxis - v))) best = ax;
    }
    return best;
  };
  /** 元の位置 v に最も近かった（横 or 縦の）壁の芯の、寄せた後の位置 */
  const follow = (v: number, horiz: boolean, within: number): number | null => nearestAxis(v, horiz, within)?.newAxis ?? null;
  // 壁: 芯を寄せ、端は接していた直交する壁の芯へ（無ければ格子へ）
  const shiftA = new Map<string, number>();
  for (const ax of axes) {
    const w = ax.wall;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const endPos = (p: Vec2) => (ax.horiz ? p.x : p.y);
    const newEnd = (p: Vec2, other: Vec2): number => {
      const v = endPos(p);
      // 柱の印で止まる端（端がその正方形の中にあり、その通りに直交する壁が来ていない = 壁の先の柱）は、柱の外の面まで。
      // 図面の壁は柱の先まで塗ってある。芯で止めると、柱の半分だけ壁が短く、柱と柱の間の開きが広くなる
      const here = (q: Ax, pad: number) => ax.oldAxis >= q.lo - pad && ax.oldAxis <= q.hi + pad;
      const cap = guides.find((q) => q.horiz !== ax.horiz && marks.includes(q.wall) && Math.abs(q.oldAxis - v) <= q.wall.thickness / 2 + 30 && here(q, 30));
      if (cap && !axes.some((q) => q.horiz === cap.horiz && Math.abs(q.oldAxis - cap.oldAxis) <= 60 && here(q, 200))) {
        return cap.newAxis + Math.sign(v - endPos(other)) * (cap.wall.thickness / 2);
      }
      const g0 = nearestAxis(v, !ax.horiz, 250);
      if (g0) return g0.newAxis;
      const sn = snapCoord(v, ax.horiz ? m.phaseX : m.phaseY, m.grid);
      return Math.abs(sn - v) <= tolEnd ? sn : v;
    };
    let ea = newEnd(w.a, w.b);
    let eb = newEnd(w.b, w.a);
    // 短い壁（柱型など）は両端が同じ直交壁へ寄ってしまうので、端は格子だけで寄せる
    if (Math.abs(ea - eb) < 200) {
      const gridEnd = (p: Vec2) => {
        const v = endPos(p);
        const sn = snapCoord(v, ax.horiz ? m.phaseX : m.phaseY, m.grid);
        return Math.abs(sn - v) <= tolEnd ? sn : v;
      };
      ea = gridEnd(w.a);
      eb = gridEnd(w.b);
      if (Math.abs(ea - eb) < 100) {
        ea = endPos(w.a);
        eb = endPos(w.b);
      }
    }
    // 柱ほどの短い壁（開口の中に立つ柱の印など、壁の一部にできなかったもの）は、格子へ寄せて倍より長くしない。
    // 通り芯が格子の半分の位置にあると、10cm の柱の両端が上下の格子へ引かれて 455 の「ひれ」になっていた
    if (L < 200 && Math.abs(ea - eb) > L * 2 && !(globalThis as { __NO_POST_MARKS?: boolean }).__NO_POST_MARKS) {
      ea = endPos(w.a);
      eb = endPos(w.b);
    }
    const na = ax.horiz ? { x: ea, y: ax.newAxis } : { x: ax.newAxis, y: ea };
    const nb = ax.horiz ? { x: eb, y: ax.newAxis } : { x: ax.newAxis, y: eb };
    // a が壁の向きに沿ってどれだけ動いたか（開口の位置は a からの距離なので差し引く）
    const da = (na.x - w.a.x) * u.x + (na.y - w.a.y) * u.y;
    shiftA.set(w.id, da);
    w.a = na;
    w.b = nb;
  }
  // 斜めの壁: 向きは変えないが、端が接していた縦・横の壁が格子へ動いたら、端もその壁の芯を追う。
  // そのままだと、動いた壁の角から斜めの壁の端が 5〜6cm 取り残され、外形の両端に小さな段ができる（事例03 2 階: 三角のバルコニーの斜めの手すり）
  const axisWalls = new Set(axes.map((ax) => ax.wall));
  /** p のそば（芯から 160mm 以内・壁の区間 ±300mm）を通っていた縦（horiz=false）・横（true）の壁の、寄せた後の芯 */
  const followAt = (p: Vec2, horiz: boolean): number | null => {
    let best: Ax | null = null;
    let bd = Infinity;
    for (const ax of guides) {
      if (ax.horiz !== horiz) continue;
      const d = Math.abs(ax.oldAxis - (horiz ? p.y : p.x));
      const t = horiz ? p.x : p.y;
      if (d > 160 || t < ax.lo - 300 || t > ax.hi + 300) continue;
      if (d < bd) {
        bd = d;
        best = ax;
      }
    }
    return best ? best.newAxis : null;
  };
  const diagMoves: { oldA: Vec2; oldB: Vec2; a: Vec2; b: Vec2 }[] = [];
  // 1 本の線の上に続く壁はまとめて動かし、図面の向きを保つ（skewSnap.ts）
  for (const chain of skewChains(f.walls.filter((w) => !axisWalls.has(w)))) {
    const e = chainEnds(chain);
    const L = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    if (L < 300) continue;
    const guide = (p: Vec2) => ({ x: followAt(p, false), y: followAt(p, true) });
    const m = skewSnapOff() ? { a: { x: guide(e.a).x ?? e.a.x, y: guide(e.a).y ?? e.a.y }, b: { x: guide(e.b).x ?? e.b.x, y: guide(e.b).y ?? e.b.y } } : snapSkewLine(e.a, e.b, guide(e.a), guide(e.b));
    if (!m || (Math.hypot(m.a.x - e.a.x, m.a.y - e.a.y) < 1 && Math.hypot(m.b.x - e.b.x, m.b.y - e.b.y) < 1)) continue;
    // 長さ・向きが大きく変わるなら触らない
    const L2 = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
    if (L2 < L * 0.85 || L2 > L * 1.15 || Math.abs((m.b.x - m.a.x) * (e.b.y - e.a.y) - (m.b.y - m.a.y) * (e.b.x - e.a.x)) / (L * L2) > 0.12) continue;
    for (const w of chain) {
      const na = onChain(w.a, e, m);
      const nb = onChain(w.b, e, m);
      const Lw = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const u = { x: (w.b.x - w.a.x) / Lw, y: (w.b.y - w.a.y) / Lw };
      shiftA.set(w.id, (na.x - w.a.x) * u.x + (na.y - w.a.y) * u.y);
      diagMoves.push({ oldA: { ...w.a }, oldB: { ...w.b }, a: na, b: nb });
      w.a = na;
      w.b = nb;
    }
  }
  for (const op of f.openings) {
    const da = shiftA.get(op.wallId);
    if (da == null) continue;
    const w = f.walls.find((q) => q.id === op.wallId)!;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const wd = op.t1 - op.t0;
    op.t0 = Math.max(0, Math.min(L - wd, op.t0 - da));
    op.t1 = Math.min(L, op.t0 + wd);
  }
  // 角の接合（直交する壁の芯まで伸ばした端を、相手の壁厚の半分だけ延長して角を埋める）を結び直す
  rejoinFloorWalls(f);
  // 部屋・外形の頂点は元の壁を追う（壁に乗っていなかった頂点はそのまま）
  const noNearAxis = !!(globalThis as { __NO_NEAR_AXIS?: boolean }).__NO_NEAR_AXIS;
  const movePoly = (poly: Vec2[]): Vec2[] => {
    const n = poly.length;
    const out: Vec2[] = [];
    /** 斜めの壁を追って動かした頂点 */
    const onDiag: boolean[] = [];
    for (let i = 0; i < n; i++) {
      const p = poly[i];
      const prev = poly[(i + n - 1) % n];
      const next = poly[(i + 1) % n];
      // 縦・横の辺。ほぼ縦・ほぼ横の辺（傾きが升目 1〜2 つ分 = 45mm まで）も縦・横として扱う: 升目でなぞった輪郭を間引くと、
      // 1 升の段が 1 本の斜めの辺になる（59 か所／提案図 11 件）。寄せないと、壁の無い境界（LDK とホールの間など）で隣の部屋の辺と
      // 5〜7cm ずれたまま残り、隣り合う部屋だと分からなくなる（事例02 1 階: ホールの左の辺が 7,229 → 7,209。LDK の辺は 7,280）
      const nearAxis = (minor: number, major: number) => (minor < 1 ? major >= 1 : !noNearAxis && minor <= 45 && major >= 300 && minor <= major * 0.08);
      const vertEdge = (q: Vec2) => nearAxis(Math.abs(q.x - p.x), Math.abs(q.y - p.y));
      const horizEdge = (q: Vec2) => nearAxis(Math.abs(q.y - p.y), Math.abs(q.x - p.x));
      let x = p.x;
      let y = p.y;
      // 壁に乗っていない頂点（吹抜・玄関の開口の縁など）は格子へ
      const gridOr = (v: number, phase: number) => {
        const sn = snapCoord(v, phase, m.grid);
        return Math.abs(sn - v) <= tol ? sn : v;
      };
      // 相手の頂点（ぴったり縦・横の辺を優先）。ほぼ縦・ほぼ横の辺は、辺の真ん中の位置で寄せ先を決めて両端を同じ線に乗せる
      const mate = (test: (q: Vec2) => boolean, off: (q: Vec2) => number) => [prev, next].filter(test).sort((a, b) => off(a) - off(b))[0];
      const vq = mate(vertEdge, (q) => Math.abs(q.x - p.x));
      const hq = mate(horizEdge, (q) => Math.abs(q.y - p.y));
      const hasV = !!vq;
      const hasH = !!hq;
      if (vq) {
        const vx = Math.abs(vq.x - p.x) < 1 ? p.x : (p.x + vq.x) / 2;
        x = follow(vx, false, 160) ?? gridOr(vx, m.phaseX);
      }
      if (hq) {
        const hy = Math.abs(hq.y - p.y) < 1 ? p.y : (p.y + hq.y) / 2;
        y = follow(hy, true, 160) ?? gridOr(hy, m.phaseY);
      }
      // 斜めの辺の端の頂点は、動いた斜めの壁の線の上へ（もう一方の辺が縦・横なら、その線との交点）
      if (diagMoves.length && !(hasV && hasH)) {
        let dm: (typeof diagMoves)[number] | null = null;
        let bd = 220;
        for (const d of diagMoves) {
          const dd = distPointSegment(p, d.oldA, d.oldB);
          if (dd >= bd) continue;
          // 隣の辺のどちらかが、その壁と平行（斜めの辺）であること
          const wl = Math.hypot(d.oldB.x - d.oldA.x, d.oldB.y - d.oldA.y) || 1;
          const par = [prev, next].some((q) => {
            const el = Math.hypot(q.x - p.x, q.y - p.y);
            return el > 1 && Math.abs((q.x - p.x) * (d.oldB.y - d.oldA.y) - (q.y - p.y) * (d.oldB.x - d.oldA.x)) / (el * wl) < 0.12;
          });
          if (!par) continue;
          bd = dd;
          dm = d;
        }
        if (dm) {
          const dx = dm.b.x - dm.a.x;
          const dy = dm.b.y - dm.a.y;
          let nx = x;
          let ny = y;
          if (hasH && Math.abs(dy) > 1) nx = dm.a.x + ((y - dm.a.y) * dx) / dy;
          else if (hasV && Math.abs(dx) > 1) ny = dm.a.y + ((x - dm.a.x) * dy) / dx;
          else {
            // 斜めの辺どうしの頂点: 近いほうの端
            const near = Math.hypot(p.x - dm.oldA.x, p.y - dm.oldA.y) <= Math.hypot(p.x - dm.oldB.x, p.y - dm.oldB.y) ? dm.a : dm.b;
            nx = near.x;
            ny = near.y;
          }
          if (Math.hypot(nx - p.x, ny - p.y) <= 300) {
            x = nx;
            y = ny;
            onDiag[i] = true;
          }
        }
      }
      out.push({ x, y });
    }
    // 斜めの壁の端へ動かした頂点のまわりを整える: すぐ隣（15mm 以内）の頂点は同じ角、
    // 隣へ続く辺がほぼ縦・ほぼ横（ずれ 12mm 以内）なら隣の頂点をこの線に合わせる（升目でなぞった輪郭の端数が残って、外形がわずかに傾く）
    for (let i = 0; i < n; i++) {
      if (!onDiag[i]) continue;
      for (const j of [(i + n - 1) % n, (i + 1) % n]) {
        const q = out[j];
        const dx = Math.abs(q.x - out[i].x);
        const dy = Math.abs(q.y - out[i].y);
        if (dx <= 15 && dy <= 15) out[i] = { x: q.x, y: q.y };
        else if (dx > 0 && dx <= 12 && dy > 200) out[j] = { x: out[i].x, y: q.y };
        else if (dy > 0 && dy <= 12 && dx > 200) out[j] = { x: q.x, y: out[i].y };
      }
    }
    return cleanPolygon(out, poly);
  };
  for (const r of f.rooms) {
    r.polygon = movePoly(r.polygon);
    r.area = Math.round((Math.abs(polygonArea(r.polygon)) / 1e6) * 100) / 100;
  }
  f.outline = f.outline.map(movePoly);
}

/** 同じ点になった頂点・一直線上の中間点を除く（3 点未満になったら元のまま） */
export function cleanPolygon(out: Vec2[], fallback: Vec2[]): Vec2[] {
  const dedup: Vec2[] = [];
  for (const p of out) {
    const last = dedup[dedup.length - 1];
    if (last && Math.abs(last.x - p.x) < 1 && Math.abs(last.y - p.y) < 1) continue;
    dedup.push(p);
  }
  while (dedup.length > 1 && Math.abs(dedup[0].x - dedup[dedup.length - 1].x) < 1 && Math.abs(dedup[0].y - dedup[dedup.length - 1].y) < 1) dedup.pop();
  // 行って戻るだけのとげ（a → p → a の側へ戻る。面積 0）を除く。格子へ寄せると、数 cm の欠けの両端が同じ線に乗ってとげになる
  // （事例06 2 階の階段: 5005,1820 → 4827,1820 → 5005,1820）
  const noWhisker = !!(globalThis as { __NO_POLY_WHISKER?: boolean }).__NO_POLY_WHISKER;
  for (let guard = 0; guard < 8 && dedup.length > 3; guard++) {
    let removed = false;
    for (let i = 0; i < dedup.length && dedup.length > 3; i++) {
      const a = dedup[(i + dedup.length - 1) % dedup.length];
      const p = dedup[i];
      const b = dedup[(i + 1) % dedup.length];
      const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
      const dot = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y);
      // 細いひげ: 行って、ほぼ同じ所（根元の幅 25mm 以下）へ戻る 20cm までの出っ張り。面積 0 のとげが、升目の端数で数 mm 開いたもの
      // （事例07の玄関: 5005,7735 → 5005,7688 → 5008,7735。框の上に読めていた壁を外した端）
      const la = Math.hypot(p.x - a.x, p.y - a.y);
      const lb = Math.hypot(b.x - p.x, b.y - p.y);
      const base = Math.hypot(b.x - a.x, b.y - a.y);
      const whisker = !noWhisker && dot < 0 && base <= 25 && Math.min(la, lb) >= base * 2 && Math.max(la, lb) <= 200;
      if ((Math.abs(cross) < 1 && dot < 0) || whisker) {
        dedup.splice(i, 1);
        // 戻った先が a と同じ点なら、それも 1 つにする
        const j = i % dedup.length;
        const q = dedup[(j + dedup.length - 1) % dedup.length];
        if (dedup.length > 3 && Math.abs(q.x - dedup[j].x) < 1 && Math.abs(q.y - dedup[j].y) < 1) dedup.splice(j, 1);
        removed = true;
        i--;
      }
    }
    if (!removed) break;
  }
  const clean: Vec2[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const a = dedup[(i + dedup.length - 1) % dedup.length];
    const p = dedup[i];
    const b = dedup[(i + 1) % dedup.length];
    const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
    if (Math.abs(cross) < 1 && (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y) > 0) continue;
    clean.push(p);
  }
  return clean.length >= 3 ? clean : fallback;
}

/** 階の壁を軸線の形に直して角の接合をやり直し、壁の端点・開口の位置・接合フラグを書き戻す */
export function rejoinFloorWalls(f: Floor) {
  const groups: { u: Vec2 }[] = [];
  const groupOf = (u: Vec2) => {
    let gi = groups.findIndex((g) => Math.abs(g.u.x * u.y - g.u.y * u.x) < 0.02 && g.u.x * u.x + g.u.y * u.y > 0);
    if (gi < 0) {
      groups.push({ u });
      gi = groups.length - 1;
    }
    return gi;
  };
  const ww: { w: Wall; ax: WWall; swapped: boolean }[] = [];
  for (const w of f.walls) {
    let a = w.a;
    let b = w.b;
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 30) continue;
    let u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const swapped = u.x < -1e-6 || (Math.abs(u.x) <= 1e-6 && u.y < 0);
    if (swapped) {
      [a, b] = [b, a];
      u = { x: -u.x, y: -u.y };
    }
    const n = { x: -u.y, y: u.x };
    const t0 = a.x * u.x + a.y * u.y;
    const o = a.x * n.x + a.y * n.y;
    ww.push({ w, swapped, ax: { a, b, u, n, d: w.thickness, t0, t1: t0 + L, o, g: groupOf(u), openings: [], joinedA: false, joinedB: false } });
  }
  joinWalls(ww.map((q) => q.ax));
  for (const { w, ax, swapped } of ww) {
    const na = swapped ? ax.b : ax.a;
    const nb = swapped ? ax.a : ax.b;
    const newL = Math.hypot(nb.x - na.x, nb.y - na.y);
    // a 側（元の向きでの a）がどれだけ手前へ伸びたか。向きを入れ替えて計算した壁（右から左へ・下から上へ引かれた壁。斜めの壁に多い）も、
    // 元の a からの距離で測る（以前は入れ替えた壁で元の b から測っていて、開口が壁の反対の端まで押しやられていた:
    // 事例01 1st の斜めの壁のテラス窓が 1.8 m ずれ、印のある出入口の位置が壁になっていた）
    const ext0 = Math.hypot(na.x - w.a.x, na.y - w.a.y);
    for (const op of f.openings) {
      if (op.wallId !== w.id) continue;
      const wd = op.t1 - op.t0;
      op.t0 = Math.max(0, Math.min(newL - wd, op.t0 + ext0));
      op.t1 = Math.min(newL, op.t0 + wd);
    }
    w.a = { x: Math.round(na.x * 10) / 10, y: Math.round(na.y * 10) / 10 };
    w.b = { x: Math.round(nb.x * 10) / 10, y: Math.round(nb.y * 10) / 10 };
    w.joinedA = w.joinedA || (swapped ? ax.joinedB : ax.joinedA);
    w.joinedB = w.joinedB || (swapped ? ax.joinedA : ax.joinedB);
  }
}

/**
 * 斜めの壁を突き抜けた、縦・横の壁の端を、斜めの壁の芯まで戻す。
 * 斜めの壁に突き当たる壁は、端を格子へ寄せると斜めの壁の向こう側（部屋の中）へ 100〜400mm はみ出すことがある
 * （事例02 1 階: 斜めの外壁の外にある袖壁の端が、LDK の中へ 180mm はみ出して、外壁の色の縦の帯が室内に見えていた）。
 * はみ出した先に別の壁がつながっているとき（斜めの壁を横切って続く壁）は触らない
 */
export function trimEndsThroughDiagonals(f: Floor): number {
  if ((globalThis as { __NO_DIAG_TRIM?: boolean }).__NO_DIAG_TRIM) return 0;
  const lenOf = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const diags = f.walls.filter((w) => {
    const L = lenOf(w);
    return L >= 600 && !w.arc && Math.abs(w.b.x - w.a.x) > L * 0.1 && Math.abs(w.b.y - w.a.y) > L * 0.1;
  });
  if (!diags.length) return 0;
  let n = 0;
  for (const w of f.walls) {
    const L = lenOf(w);
    if (L < 300 || w.arc) continue;
    const horiz = Math.abs(w.b.y - w.a.y) < L * 0.02;
    const vert = Math.abs(w.b.x - w.a.x) < L * 0.02;
    if (!horiz && !vert) continue;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    for (const d of diags) {
      if (d === w) continue;
      const Ld = lenOf(d);
      const v = { x: (d.b.x - d.a.x) / Ld, y: (d.b.y - d.a.y) / Ld };
      const den = u.x * v.y - u.y * v.x;
      if (Math.abs(den) < 0.15) continue;
      // 交点（w の上の距離 t・d の上の距離 s）
      const rx = d.a.x - w.a.x;
      const ry = d.a.y - w.a.y;
      const t = (rx * v.y - ry * v.x) / den;
      const sD = (rx * u.y - ry * u.x) / den;
      if (sD < 60 || sD > Ld - 60) continue;
      // どちらの端が、斜めの壁の向こうへ 40〜450mm はみ出しているか（残る側は 300mm 以上）
      const overA = t;
      const overB = L - t;
      const end: 'a' | 'b' | null = overA > 40 && overA <= 450 && overB >= 300 ? 'a' : overB > 40 && overB <= 450 && overA >= 300 ? 'b' : null;
      if (!end) continue;
      const tip = end === 'a' ? w.a : w.b;
      // はみ出した端に別の壁（斜めの壁・短い柱の印 以外）がつながっていれば、斜めの壁を横切って続く壁
      const attached = f.walls.some((o) => {
        if (o === w || o === d || lenOf(o) < 250) return false;
        return distPointSegment(tip, o.a, o.b) < Math.max(w.thickness, o.thickness) / 2 + 40;
      });
      if (attached) continue;
      // その区間に建具があれば触らない
      const cut = end === 'a' ? overA : overB;
      const hasOp = f.openings.some((o) => o.wallId === w.id && (end === 'a' ? o.t0 < cut + 20 : o.t1 > L - cut - 20));
      if (hasOp) continue;
      const p = { x: Math.round((w.a.x + u.x * t) * 10) / 10, y: Math.round((w.a.y + u.y * t) * 10) / 10 };
      if (end === 'a') {
        for (const o of f.openings) {
          if (o.wallId !== w.id) continue;
          o.t0 -= cut;
          o.t1 -= cut;
        }
        w.a = p;
        w.joinedA = true;
      } else {
        w.b = p;
        w.joinedB = true;
      }
      n++;
      (globalThis as { __diagTrimTrace?: string[] }).__diagTrimTrace?.push(`${f.level}F ${w.id}: 斜めの壁 ${d.id} を ${Math.round(cut)}mm 突き抜けた端を戻した`);
      break;
    }
  }
  return n;
}

export interface AssembleOptions {
  /** 木造のモジュール: auto = 図面から判定（尺／メーター）, shaku = 910, meter = 1000, none = 寄せない */
  module?: ModuleMode;
  /** 実施図の壁の読み方（detectPlans へ渡す） */
  detailMin?: boolean | ReadonlySet<number>;
  seen?: { detail: boolean; pages?: number[] };
}

export function assembleModel(pages: PageMm[], name: string, warnings: string[], opts: AssembleOptions = {}): Omit<BuildingModel, 'report'> & { thicknesses: number[]; northDetected: boolean; areaTable: Record<number, number>; floorPages: Record<number, number>; floorGuessed: number[]; sheetsDropped: { page: number; level: number; kept: number }[]; maskLevels: number[]; alignChecks: FloorAlignCheck[]; planRoofs: PlanRoof[]; eaveRoofs: EaveReading | null } {
  let plans = detectPlans(pages, warnings, { detailMin: opts.detailMin, seen: opts.seen });
  // 見出しの読めないスキャン図面が複数ページにある場合は、別案（打合せ用の比較案など）の可能性が高いので1ページ目だけを使う
  if (plans.length && plans.every((p) => p.scan && p.floorHint == null)) {
    const first = Math.min(...plans.map((p) => p.pageIndex));
    if (plans.some((p) => p.pageIndex !== first)) {
      plans = plans.filter((p) => p.pageIndex === first);
      warnings.push(`スキャン図面が複数ページあり階を判別できないため、${first + 1}ページ目の図面だけを解析しました（他のページは別案の可能性があります）`);
    }
  }
  // 同じ階の図が別のページにもあれば 1 枚だけ使う（parser/floorSheets.ts）
  const sheets = oneSheetPerFloor(plans, pages);
  plans = sheets.plans;
  for (const d of sheets.dropped) warnings.push(`${d.plan.pageIndex + 1}ページ目: ${floorName(d.level)}の図が ${d.kept.pageIndex + 1} ページ目にもあるので読んでいません`);
  // 階の決定
  const hinted = plans.filter((p) => p.floorHint != null);
  const wallLen = (p: PlanData) => p.walls.reduce((s0, w) => s0 + Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), 0);
  const ordered = plans.slice().sort((a, b) => {
    const fa = a.floorHint ?? 99;
    const fb = b.floorHint ?? 99;
    if (fa !== fb) return fa - fb;
    if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
    // 見出しの無いスキャン図面（色付きの配置図兼平面図など）は、いちばん大きい区画を 1 階にする（左端の区画が車庫だった）
    if (fa === 99 && a.scan && b.scan) return wallLen(b) - wallLen(a);
    return a.bbox.minX - b.bbox.minX;
  });
  // 見出しが 1 つも無い 1 ページの図面（配置図兼平面図）: 区画は同じ敷地の上に描かれているので、位置合わせはしない
  const samePageUnhinted = plans.length > 1 && plans.every((p) => p.floorHint == null && p.pageIndex === plans[0].pageIndex);
  const used = new Set<number>();
  const levelOf = new Map<PlanData, number>();
  let nextLevel = 1;
  // 「ガレージ階」の見出しは、1 階の見出しが別にあるときだけ地下（無ければ、その階が 1 階）
  if (!plans.some((p) => p.floorHint === 1)) for (const p of plans) if (p.garageFloorTitle && p.floorHint === 0) p.floorHint = 1;
  for (const p of ordered) {
    // 地下 1 階の番号は 0（core/basement.ts）。見出しが無い（null）ときだけ、空いている番号を配置順に割り当てる
    let lv = p.floorHint ?? 0;
    if (p.floorHint == null || used.has(lv)) {
      while (used.has(nextLevel)) nextLevel++;
      lv = nextLevel;
    }
    used.add(lv);
    levelOf.set(p, lv);
  }
  if (plans.length > 1 && hinted.length < plans.length) warnings.push('階の見出しが見つからない図面があり、配置順で階を割り当てました');

  const northDeg = detectNorth(pages);
  if (northDeg == null) warnings.push('方位記号が見つかりませんでした（図面の上を北として扱います）');
  const north = northDeg ?? 0;

  const sorted = ordered.slice().sort((a, b) => levelOf.get(a)! - levelOf.get(b)!);
  // 位置合わせ
  // 用紙の上の図の範囲（動かす前）: 同じ用紙に並べた図の通りがそろっているかを、根拠の数の検算（judgeFloorAlign）で見る
  const sheetBox = new Map(sorted.map((p) => [p, { ...p.bbox }]));
  const base = sorted[0];
  if (base) {
    // 上の階は「すぐ下の階」に順に合わせる（3 階を 1 階に合わせると、1 階が小さい 3 階建て（事例06: 1 階 5m 四方の下屋・駐車場）で手がかりが足りずにずれる）
    if (!samePageUnhinted) {
      let below = base;
      for (const p of sorted.slice(1)) {
        let d = alignOffset(below, p);
        // 地下の図の壁が斜め（斜めに置かれた掘り込みの車庫）: 縦横の壁だけでは 1 階のどこに載るか決まらないので、斜めの壁も含めて重ねる。
        // 今の位置より、壁の載る長さが 1.3 倍以上になるときだけ
        if (levelOf.get(below)! < 1 && levelOf.get(p) === 1 && obliqueWallShare(below) >= 0.4 && !(globalThis as { __NO_OBLIQUE_BASEMENT_ALIGN?: boolean }).__NO_OBLIQUE_BASEMENT_ALIGN) {
          const now = alignByWallRaster(below, p, { d, r: 0 });
          const ras = alignByWallRaster(below, p);
          if (ras.score >= now.score * 1.3 && ras.score >= 6000) {
            warnings.push(`${floorName(levelOf.get(below)!)}と 1 階の重ね位置を、斜めの壁の重なりで決めました（方眼の「上下階」で重なりを確かめてください）`);
            d = ras.d;
          }
        }
        translatePlan(p, d);
        below = p;
      }
    }
    // 原点を1階の左上へ
    const o = { x: -base.bbox.minX, y: -base.bbox.minY };
    if ((globalThis as any).__DBG_PLANS) console.log('origin(page→model)', Math.round(base.bbox.minX), Math.round(base.bbox.minY));
    for (const p of sorted) translatePlan(p, o);
  }
  // 壁の重なりで最初に置いた位置（このあとの検算でどれだけ動かしたかを、お知らせに出すため）
  const firstPlaced = new Map(sorted.map((p) => [p, { x: p.bbox.minX, y: p.bbox.minY }]));
  // 木造のモジュール: 全階の壁芯から格子（半間 455 / 500）の位相を求め、乗っている図面は壁芯を格子へ寄せる（柱は上下階で通るので位相は共通）
  const moduleMode: ModuleMode = opts.module ?? 'auto';
  const mfit = chooseModule(sorted.flatMap((p) => p.walls.map((w) => ({ a: w.a, b: w.b }))), moduleMode);
  const moduleInfo = mfit ? moduleInfoOf(mfit, moduleMode === 'auto' ? 'auto' : 'manual', true) : undefined;
  if (mfit) {
    if (mfit.onGrid < 0.7) warnings.push(`壁芯の ${Math.round(mfit.onGrid * 100)}% しか ${mfit.size === 910 ? '尺（910）' : 'メーター（1000）'}モジュールの格子に乗っていません（乗っていない壁はそのまま）`);
  } else if (moduleMode === 'auto') {
    warnings.push('壁芯が 910／1000 のモジュール格子にそろっていないため、図面の寸法のまま読み取りました（読み込みのやり直しでモジュールを指定できます）');
  }
  const areaTable = readAreaTable(pages);
  // 階の組み立てに渡す面積表の値（室名の無い区画を屋外に回す検算に使う）は地上の階だけ。地下の行は車庫を入れた値・入れない値の両方があり、検算の相手にならない
  const areaHint = (lv: number): number | undefined => (lv >= 1 ? areaTable[lv] : undefined);
  const floors: Floor[] = [];
  const thicknesses = new Set<number>();
  let elev = defaultFloor1();
  const planOf = new Map<Floor, PlanData>();
  const marksDoors = sorted.some((p) => !p.scan && !p.loose && detectPassMarks(p.segs, p.arcs).length >= 4);
  const singleStorey = sorted.length === 1 && (areaTable[2] === 0 || pages.some((pg) => pg.texts.some((t) => /平屋/.test(t.str))));
  for (const p of sorted) {
    const f = buildFloor(p, levelOf.get(p)!, north, warnings, areaHint(levelOf.get(p)!), { singleStorey, marksDoors });
    planOf.set(f, p);
    // 部屋が取れない図（凡例・断面など）は階として扱わない
    const roomArea = f.rooms.reduce((s0, r) => s0 + r.area, 0);
    if (f.rooms.length === 0 || roomArea < 4) continue;
    // 部屋が1〜2つで極端に広い（表・枠を部屋と誤認）
    if (f.rooms.length <= 2 && roomArea > 100) continue;
    f.elevation = elev;
    elev += f.height;
    f.walls.forEach((w) => thicknesses.add(w.thickness));
    floors.push(f);
  }
  // 地下階: 1 階の床の高さはそのまま、地下の床は 1 階から階高ぶん下げる。階高は平面図に無いので、確かめてもらう
  if (settleBasement({ floors })) {
    const bs = floors.filter((f) => f.level < 1);
    warnings.push(`${bs.map((f) => floorName(f.level)).join('・')}を、1階の下の階として読みました。地下の階高は既定値（${bs[0].height.toLocaleString()} mm）です。断面図の高さで確かめてください（読み込みの「方位・高さ」の「地下の階高」で直せます。地下でなければ、確認カードの「階」で「地上に戻す」）`);
  }
  if ((globalThis as any).__DBG_PLANS) {
    (globalThis as any).__DBG_PLANOF = floors.map((f) => {
      const p = planOf.get(f) as (PlanData & { __dbgShift?: Vec2 }) | undefined;
      return { level: f.level, pageIndex: p?.pageIndex, shift: p?.__dbgShift ?? { x: 0, y: 0 } };
    });
  }
  if (samePageUnhinted && floors.length > 1) {
    // 同じ敷地の上の離れた区画（車庫・離れ・物置）: 階段が無く、母屋より小さいものは「上の階」ではなく 1 階の一部
    const areaOf = (f: Floor) => f.rooms.reduce((s0, r) => s0 + r.area, 0);
    const boxArea = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
    const base = floors[0];
    for (const f of floors.slice(1)) {
      if (f.stairs.length || areaOf(f) >= areaOf(base) * 0.6) continue;
      // 画像の図面は部屋の壁が途切れて広さを数えられない。図の大きさが母屋の 4 割以上なら、上の階の図のまま（階は「見る所」で確かめてもらう）
      if (!(globalThis as { __NO_SCAN_UPPER?: boolean }).__NO_SCAN_UPPER && (planOf.get(f)?.scan || (planOf.get(f)?.traced && !(globalThis as { __NO_SCAN_UPPER_LINES?: boolean }).__NO_SCAN_UPPER_LINES)) && boxArea(planOf.get(f)!.bbox) >= boxArea(planOf.get(base)!.bbox) * 0.4) continue;
      base.walls.push(...f.walls);
      base.openings.push(...f.openings);
      base.rooms.push(...f.rooms);
      base.outline.push(...f.outline);
      if (f.planItems?.length) (base.planItems ??= []).push(...f.planItems);
      floors.splice(floors.indexOf(f), 1);
      warnings.push('離れた区画（車庫・離れなど）を上の階ではなく 1 階の一部として読みました（修正画面で確認してください）');
    }
    // 上の階として残した図は、用紙に並べて描かれたまま（1 階の何メートルも横）になっているので、下の階に重ねる
    if (!(globalThis as { __NO_SCAN_UPPER?: boolean }).__NO_SCAN_UPPER)
      for (let i = 1; i < floors.length; i++) {
        const lo = planOf.get(floors[i - 1])!;
        const up = planOf.get(floors[i])!;
        translatePlan(up, alignOffset(lo, up));
        const nf = buildFloor(up, floors[i].level, north, [], areaHint(floors[i].level), { singleStorey, marksDoors });
        planOf.set(nf, up);
        floors[i] = nf;
      }
    // 落ちた区画（敷地の枠など）の分だけ階番号が飛んでいたら詰める
    let lv = 1;
    let e = defaultFloor1();
    for (const f of floors) {
      f.level = lv++;
      f.elevation = e;
      e += f.height;
    }
  }
  finishTopFloorStairs(floors);
  // 面積表の建築面積で上下階の重ね位置を検算: 各階の外形を重ねた面積が建築面積と 5% 以上違い、上の階を半間・1 間だけずらすと 3% 以内に収まるなら、その位置に直す。
  // 910 の格子に乗った家は壁の重なりだけでは半間ずれた位置も同じくらい良く見える（事例08: 2 階が 910 北にずれて重なり、建築面積 77.29 → 84.28 ㎡、無いはずの張り出し 8.5 ㎡ が生まれていた）
  if (!samePageUnhinted && floors.length >= 2 && areaTable.build != null && areaTable.build > 5) {
    const build = areaTable.build;
    const err0 = Math.abs(outlineUnionArea(floors) - build) / build;
    if ((globalThis as { __alignDebug?: boolean }).__alignDebug) console.log(`[align-area] build=${build} union=${outlineUnionArea(floors).toFixed(2)} err0=${(err0 * 100).toFixed(1)}%`);
    if (err0 > 0.05) {
      for (let i = 1; i < floors.length; i++) {
        // 候補: 半間・1 間のずらし と、階段の重なりを主にした位置合わせ（事例01: 2 階の壁が 1 階の玄関・ガレージの壁に良く重なり、階段から 6 m 離れて載っていた）
        const shifts = [-910, -455, 0, 455, 910];
        const cands: Vec2[] = [];
        for (const dx of shifts) for (const dy of shifts) if (dx || dy) cands.push({ x: dx, y: dy });
        const pBelow = planOf.get(floors[i - 1]);
        const pThis = planOf.get(floors[i]);
        if (pBelow && pThis) {
          const d = alignOffset(pBelow, pThis, 'stairs');
          if (Math.abs(d.x) > 50 || Math.abs(d.y) > 50) cands.push(d);
        }
        // 上下階の階段がすでに重なっているなら、その重なりを崩すずらしは採らない。
        // 建築面積にはポーチ・庇の屋根も入るので、外形の重なりだけ合わせると階段が半間ずれた位置を選ぶことがある
        // （事例01 1st-2: 車庫が読めて外形が広がったら、2 階が 910 南へ動いて階段が外れた）
        const stairOverlap = (d: Vec2): number => {
          let ov = 0;
          for (const a of floors[i - 1].stairs)
            for (const b of floors[i].stairs) {
              const ix = Math.min(a.maxX, b.maxX + d.x) - Math.max(a.minX, b.minX + d.x);
              const iy = Math.min(a.maxY, b.maxY + d.y) - Math.max(a.minY, b.minY + d.y);
              if (ix <= 0 || iy <= 0) continue;
              ov = Math.max(ov, (ix * iy) / Math.max(1, Math.min((a.maxX - a.minX) * (a.maxY - a.minY), (b.maxX - b.minX) * (b.maxY - b.minY))));
            }
          return ov;
        };
        const ov0 = stairOverlap({ x: 0, y: 0 });
        let best: { d: Vec2; err: number } | null = null;
        for (const d of cands) {
          if (ov0 >= 0.5 && stairOverlap(d) < ov0 - 0.15) continue;
          const moved = floors.map((f, k) => (k >= i ? { ...f, outline: f.outline.map((l) => l.map((q) => ({ x: q.x + d.x, y: q.y + d.y }))) } : f));
          const err = Math.abs(outlineUnionArea(moved) - build) / build;
          if (!best || err < best.err) best = { d, err };
        }
        // 3% 以内に収まるか、差が 3/4 以下に縮んで 8% 以内なら採用
        let ok = !!best && ((best.err <= 0.03 && best.err < err0 * 0.75) || (best.err < err0 * 0.75 && best.err <= 0.08));
        // 壁の重なりで僅差の 2 番手・3 番手だった位置のうち、建築面積がぴったり（1.5% 以内。外形は 100mm の升目で数えるので端数は出る）合う所があれば、半間のずらしより先にそこを採る。
        // 小さな 2 階は下の階の壁に何通りにも重なり、壁の重なりの点だけでは決まらない。面積表の建築面積は CAD が同じ形から出した数字なので、
        // 正しい位置なら端数まで合う（2 階が 1 階のテラスの上へ 1,820 張り出す家: 壁の重なりは下屋の側へ寄せた位置が 2 割高く、
        // 張り出しの無い別の建物になっていた。半間のずらしは、たまたま面積が合う「1 階から 910 はみ出した位置」を選んでいた。
        // 正しい位置は壁の重なりが 3 番手・87.57 ㎡ で面積表と一致）。壁の重なりが 1 番手の 6 割に満たない位置は見ない（面積だけの偶然を採らない）
        if (pBelow && pThis && !(globalThis as { __NO_ALIGN_BY_BUILD_AREA?: boolean }).__NO_ALIGN_BY_BUILD_AREA) {
          const ranked = alignOffsetRanked(pBelow, pThis);
          const top = ranked[0]?.score ?? 0;
          const dbgA = (globalThis as { __alignDebug?: boolean }).__alignDebug;
          for (const c of ranked) {
            if (top <= 0 || c.score < top * 0.6) break;
            if (Math.abs(c.d.x) <= 50 && Math.abs(c.d.y) <= 50) continue;
            if (ov0 >= 0.5 && stairOverlap(c.d) < ov0 - 0.15) continue;
            const moved = floors.map((f, k) => (k >= i ? { ...f, outline: f.outline.map((l) => l.map((q) => ({ x: q.x + c.d.x, y: q.y + c.d.y }))) } : f));
            const err = Math.abs(outlineUnionArea(moved) - build) / build;
            if (dbgA) console.log(`[align-area] d=(${c.d.x},${c.d.y}) score=${Math.round(c.score)} top=${Math.round(top)} err=${(err * 100).toFixed(2)}%`);
            if (err > 0.015) continue;
            best = { d: c.d, err };
            ok = true;
            break;
          }
        }
        if (!best || !ok) continue;
        // その階とその上の階の図面をずらして組み立て直す（上の階はその階に合わせてあるので一緒に動く）
        for (let k = i; k < floors.length; k++) {
          const p = planOf.get(floors[k])!;
          translatePlan(p, best.d);
          const nf = buildFloor(p, floors[k].level, north, warnings, areaHint(floors[k].level), { singleStorey, marksDoors });
          nf.elevation = floors[k].elevation;
          planOf.set(nf, p);
          floors[k] = nf;
        }
        warnings.push(`${floors[i].level}階の重ね位置を面積表の建築面積（${build} ㎡）に合わせて ${best.d.x ? `左右 ${best.d.x} mm` : ''}${best.d.x && best.d.y ? '・' : ''}${best.d.y ? `上下 ${best.d.y} mm` : ''} 動かしました（方眼の「上下階」で重なりを確かめてください）`);
        break;
      }
    }
  }
  // 階段の重なりで上下階の重ね位置を検算: 読み終えた階段（切断線の先まで広げた範囲）が上下で同じ大きさなのに、
  // 半間・1 間ずれて重なっているなら、ぴったり重なる位置へ上の階を直す。910 の格子に乗った家は壁の重なりだけでは
  // 半間ずれた位置も同じくらい良く見え、図面の線だけで合わせた段階では階段の範囲が短くて決められないことがある
  // （事例01 1st-2: 1 階も 2 階も 2,730×1,820 の階段が 910 ずれて重なっていた。直すと壁の乗りも 40 → 48%）
  if (!samePageUnhinted && floors.length >= 2) {
    for (let i = 1; i < floors.length; i++) {
      const d = stairAlignShift(floors[i - 1], floors[i]);
      if (!d) continue;
      for (let k = i; k < floors.length; k++) {
        const p = planOf.get(floors[k]);
        if (!p) continue;
        translatePlan(p, d);
        const nf = buildFloor(p, floors[k].level, north, warnings, areaHint(floors[k].level), { singleStorey, marksDoors });
        nf.elevation = floors[k].elevation;
        planOf.set(nf, p);
        floors[k] = nf;
      }
      const how = [d.x ? `${d.x > 0 ? '右' : '左'}へ ${Math.abs(d.x).toLocaleString()} mm` : '', d.y ? `${d.y > 0 ? '下' : '上'}へ ${Math.abs(d.y).toLocaleString()} mm` : ''].filter(Boolean).join('・');
      warnings.push(`${floors[i].level}階の重ね位置を、階段が下の階の階段にぴったり重なる位置（${how}）へ直しました（方眼の「上下階」で重なりを確かめられます）`);
    }
  }
  // 外壁で上下階の重ね位置を検算: 上の階の外壁が下の階の外壁から半間だけずれて並び、半間動かせば 1 面まるごとそろうなら直す
  // （階段がよく重なっている家は動かさない。flushAlignShift）
  if (!samePageUnhinted && floors.length >= 2) {
    for (let i = 1; i < floors.length; i++) {
      const d = flushAlignShift(floors[i - 1], floors[i]);
      if (!d) continue;
      for (let k = i; k < floors.length; k++) {
        const p = planOf.get(floors[k]);
        if (!p) continue;
        translatePlan(p, d);
        const nf = buildFloor(p, floors[k].level, north, warnings, areaHint(floors[k].level), { singleStorey, marksDoors });
        nf.elevation = floors[k].elevation;
        planOf.set(nf, p);
        floors[k] = nf;
      }
      const how = [d.x ? `${d.x > 0 ? '右' : '左'}へ ${Math.abs(d.x).toLocaleString()} mm` : '', d.y ? `${d.y > 0 ? '下' : '上'}へ ${Math.abs(d.y).toLocaleString()} mm` : ''].filter(Boolean).join('・');
      warnings.push(`${floors[i].level}階の重ね位置を、外壁が下の階の外壁とそろう位置（${how}）へ直しました（方眼の「上下階」で重なりを確かめられます）`);
    }
  }
  // 根拠の数で上下階の重ね位置を検算（parser/floorAlignEvidence.ts）: 用紙の上の図の並び・面積表の建築面積・階段の重なりと着く位置・
  // 階段や EV の文字・通り芯の記号・下の階の屋根の形・吹抜の下の部屋・壁の重なりを 1 つずつ確かめ、今の位置より根拠が 2 つ以上多い候補が
  // 1 つに決まるときだけ動かす。僅差のときは動かさず、要確認として知らせる（__NO_ALIGN_EVIDENCE で元の動き）。
  // 壁の重なり・建築面積・階段のどれか 1 つで選んだ位置は、910 の格子に乗った家だと別の位置も同じくらい良く見える
  // （2 階が 1 階の外へはね出す提案図: 階段が読めず、建築面積が 1% 足らずの違いで合う「1 階の反対の端へ寄せた位置」を採って、吹抜が屋外の上に来ていた。
  //   3 階が 2 階より半間小さい 3 階建ての提案図: 3 階の外壁の 1 辺が 2 階の外壁に長くそろう位置を採り、2 階の階段が 3 階の反対側の外壁を半間またいでいた）
  const alignChecks: FloorAlignCheck[] = [];
  if (!samePageUnhinted && floors.length >= 2 && !(globalThis as { __NO_ALIGN_EVIDENCE?: boolean }).__NO_ALIGN_EVIDENCE) {
    const dbgE = (globalThis as { __alignDebug?: boolean }).__alignDebug;
    const sideOf = (f: Floor): AlignSide => {
      const p = planOf.get(f);
      const box = p ? sheetBox.get(p) : undefined;
      if (!p || !box) return { floor: f, texts: p?.texts };
      const shift = { x: p.bbox.minX - box.minX, y: p.bbox.minY - box.minY };
      // その階の図に重なる色の塗り（用紙の座標 → モデルの座標）。上の階の図に、下の階の屋根を塗って示す描き方がある
      const fills = (pages.find((pg) => pg.pageIndex === p.pageIndex)?.colorFills ?? [])
        .map((c) => ({ poly: c.poly, bb: bboxOf(c.poly) }))
        .filter((c) => c.bb.maxX - c.bb.minX > 2000 && c.bb.maxY - c.bb.minY > 2000 && c.bb.minX < box.maxX && c.bb.maxX > box.minX && c.bb.minY < box.maxY && c.bb.maxY > box.minY)
        .map((c) => c.poly.map((q) => ({ x: q.x + shift.x, y: q.y + shift.y })));
      return { floor: f, texts: p.texts, around: p.siteTexts, sheet: { page: p.pageIndex, bbox: box, shift }, fills };
    };
    // 壁の重なりで最初に置いた位置からの、すぐ下の階に対する動き（ここまでの検算の分も含む）
    const movedSinceFirst = (i: number): Vec2 => {
      const pu = planOf.get(floors[i]);
      const pl = planOf.get(floors[i - 1]);
      const u0 = pu && firstPlaced.get(pu);
      const l0 = pl && firstPlaced.get(pl);
      if (!pu || !pl || !u0 || !l0) return { x: 0, y: 0 };
      return { x: Math.round(pu.bbox.minX - u0.x - (pl.bbox.minX - l0.x)), y: Math.round(pu.bbox.minY - u0.y - (pl.bbox.minY - l0.y)) };
    };
    for (let i = 1; i < floors.length; i++) {
      const tJ = performance.now();
      const v = judgeFloorAlign(sideOf(floors[i - 1]), sideOf(floors[i]), {
        grid: mfit?.grid,
        buildArea: areaTable.build,
        fixedLoops: floors.slice(0, i).flatMap((f) => f.outline),
        movingLoops: floors.slice(i).flatMap((f) => f.outline),
        debug: dbgE ? (l) => console.log(l) : undefined,
      });
      const level = floors[i].level;
      if (dbgE) console.log(`[align-evidence] ${level}階 judge ${Math.round(performance.now() - tJ)}ms`);
      // 上下の図に同じ段の番号が振ってあれば、番号が重なる位置（今の位置から半間の格子で動かす）を採る
      const byNo = stepNumberShift(planOf.get(floors[i - 1])?.texts ?? [], planOf.get(floors[i])?.texts ?? [], floors[i + 1] != null);
      if (byNo) {
        const g = mfit?.grid ?? 455;
        const snap = (q: number) => (Math.abs(q - Math.round(q / g) * g) <= 120 ? Math.round(q / g) * g : Math.round(q));
        const d = { x: snap(byNo.x), y: snap(byNo.y) };
        v.uncertain = false;
        v.move = d.x || d.y ? d : null;
        if (v.move) v.best = { ...v.best, d, yes: ['stairs'] };
      }
      if (v.move) {
        const d = v.move;
        for (let k = i; k < floors.length; k++) {
          const p = planOf.get(floors[k]);
          if (!p) continue;
          translatePlan(p, d);
          const nf = buildFloor(p, floors[k].level, north, warnings, areaHint(floors[k].level), { singleStorey, marksDoors });
          nf.elevation = floors[k].elevation;
          planOf.set(nf, p);
          floors[k] = nf;
        }
        // この階について先の検算が出したお知らせは、ここで決めた位置に置き換える（同じ階に「動かしました」が 2 つ並ばないように）
        const head = `${level}階の重ね位置を`;
        for (let k = warnings.length - 1; k >= 0; k--) if (warnings[k].startsWith(head)) warnings.splice(k, 1);
        const total = movedSinceFirst(i);
        if (Math.abs(total.x) > 50 || Math.abs(total.y) > 50)
          warnings.push(`${head}、${alignEvidenceText(v.best.yes)}が合う位置（壁の重なりだけで選んだ位置から ${describeAlignShift(total)}）にしました（方眼の「上下階」で重なりを確かめられます）`);
        alignChecks.push({ level, status: 'moved', dx: total.x, dy: total.y, evidence: v.best.yes });
      } else if (v.uncertain) {
        const r = v.rivals[0];
        warnings.push(`${level}階の重ね位置が決めきれません: 今の位置に合う根拠は ${alignEvidenceText(v.current.yes)}、${describeAlignShift(r.d)} ずらした位置に合う根拠は ${alignEvidenceText(r.yes)} です（方眼の「上下階」で下の階と見比べて確かめてください）`);
        alignChecks.push({ level, status: 'uncertain', dx: 0, dy: 0, evidence: v.current.yes, rivals: v.rivals.map((c) => ({ dx: c.d.x, dy: c.d.y, evidence: c.yes })) });
      } else if (v.available.length) {
        alignChecks.push({ level, status: 'ok', dx: 0, dy: 0, evidence: v.current.yes });
      }
    }
  }
  // 1階の室名の無い区画で、上階に床が無く（2階図で空白）、周囲の大半がガラス戸・窓なら中庭（コの字プランの光庭）。
  // 面積表の無い図面（CAD 書き出し等）では面積の照合で見つけられないため、上下階の比較で判定する
  if (floors.length >= 2) {
    const f1 = floors[0];
    const f2 = floors[1];
    const pts: Vec2[] = [];
    // 室名の書かれていない図面（電灯図・設備図）では、「室名が無い」ことは庭の手がかりにならない。切り替え: globalThis.__NO_COURT_NEEDS_NAMES
    const named = planOf.get(f1)!.texts.filter((t) => { const nm = cleanRoomName(t.str); const ty = nm ? classifyRoomName(nm) : null; return ty != null && ty !== 'stairs' && ty !== 'hall'; }).length;
    const readable = named >= 3 || !!(globalThis as { __NO_COURT_NEEDS_NAMES?: boolean }).__NO_COURT_NEEDS_NAMES;
    for (const r of f1.rooms) {
      if (!readable || r.name !== '室' || r.area < 6 || r.area > 40) continue;
      const c = polygonCentroid(r.polygon);
      if (f2.outline.some((l) => pointInPolygon(c, l))) continue;
      // 区画の周囲のうち、窓・引戸・開口が占める長さ
      let perim = 0;
      let glass = 0;
      for (let i = 0; i < r.polygon.length; i++) {
        const a = r.polygon[i];
        const b = r.polygon[(i + 1) % r.polygon.length];
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        perim += L;
        for (const o of f1.openings) {
          if (o.kind === 'door' || o.kind === 'entrance') continue;
          const w = f1.walls.find((q) => q.id === o.wallId);
          if (!w) continue;
          const oa = { x: w.a.x + ((w.b.x - w.a.x) * o.t0) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), y: w.a.y + ((w.b.y - w.a.y) * o.t0) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) };
          const ob = { x: w.a.x + ((w.b.x - w.a.x) * o.t1) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), y: w.a.y + ((w.b.y - w.a.y) * o.t1) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) };
          // 開口が区画のこの辺の上にあるか（辺から 150mm 以内、辺の範囲内）
          const dist = (p: Vec2) => {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (L * L || 1)));
            return Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
          };
          if (dist(oa) < 150 && dist(ob) < 150) glass += o.t1 - o.t0;
        }
      }
      if (perim > 0 && glass / perim >= 0.4 && !courtIsIndoor(f1.rooms, r, areaHint(f1.level))) pts.push(c);
    }
    if (pts.length) {
      const p = planOf.get(f1)!;
      const nf = buildFloor(p, f1.level, north, warnings, areaHint(f1.level), { courtyards: pts, singleStorey, marksDoors });
      nf.elevation = f1.elevation;
      planOf.set(nf, p);
      floors[0] = nf;
    }
  }
  // 木のある庭（坪庭・中庭）の上: 上の階の同じ位置にある室名の無い区画は、床の無い屋外（木の上に床は張らない。上の階の図面に
  // 木が描かれていなくても、下の階の庭から分かる）。その階を「庭の上」として組み立て直す。室名のある部屋が載っていれば、そこで止める
  // 面積表・室名で「中庭」と書いてある区画の上も同じ（地下のある家では、庭は 2 番目の図にある）。元に戻す切り替え: globalThis.__NO_NAMED_COURT_ABOVE
  if (floors.length >= 2 && !(globalThis as { __NO_TREE_COURT?: boolean }).__NO_TREE_COURT) {
    const namedCourt = !(globalThis as { __NO_NAMED_COURT_ABOVE?: boolean }).__NO_NAMED_COURT_ABOVE;
    let courts = (treeCourtsOf.get(floors[0]) ?? []).filter((r) => floors[0].rooms.includes(r));
    for (let k = 1; k < floors.length; k++) {
      if (namedCourt) for (const r of floors[k - 1].rooms) if (r.name === '中庭' && r.type === 'balcony' && !r.inferred && r.area >= 3 && !courts.includes(r)) courts.push(r);
      if (!courts.length) continue;
      const f = floors[k];
      const texts = planOf.get(f)?.texts ?? [];
      // 図面に「吹抜」と書かれていないのに吹抜と読んだ区画（室名の無い広い区画）
      const unnamedVoid = (r: Room) => namedCourt && r.type === 'void' && !texts.some((t) => /吹抜|吹き抜/.test(t.str) && pointInPolygon({ x: t.x, y: t.y }, r.polygon));
      const pts: Vec2[] = [];
      const next: Room[] = [];
      for (const c of courts) {
        const pt = interiorPoint(c.polygon);
        const over = f.rooms.find((r) => (r.name === '室' || r.inferred || unnamedVoid(r)) && pointInPolygon(pt, r.polygon) && r.area > c.area * 0.6 && r.area < c.area * 1.6);
        if (over) {
          pts.push(pt);
          next.push(c);
        } else if (!f.outline.some((l) => pointInPolygon(pt, l))) next.push(c);
      }
      const p = planOf.get(f);
      if (pts.length && p) {
        const nf = buildFloor(p, f.level, north, warnings, areaHint(f.level), { openAbove: pts, singleStorey, marksDoors });
        nf.elevation = f.elevation;
        planOf.set(nf, p);
        floors[k] = nf;
        warnings.push(`${f.level}階: 下の階の庭（木の記号のある区画・「中庭」）の上にある室名の無い区画 ${pts.length} か所を、床の無い屋外として読みました。部屋があるときは、方眼で部屋を足してください`);
      }
      courts = next;
    }
    // 庭を囲う塀の上に、上の階でも壁が描かれている → 2 層分の目隠しの壁（1 階だけ低い塀にしない）
    const all = treeCourtsOf.get(floors[0]) ?? [];
    if (all.length) markCourtWallsContinuingUp(floors[0].walls, floors[0].rooms, all, floors[1].walls);
  }
  // 住宅の階段として大きすぎるもの（縞模様の床・デッキ材などを巻き込んだ）は、上下階の同じ位置の階段に合わせる
  for (const f of floors) {
    const implausible = (s: Stair) => {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      return Math.min(w, h) > 2800 || Math.max(w, h) > 5200;
    };
    f.stairs = f.stairs.flatMap((s) => {
      if (!implausible(s)) return [s];
      const idx = floors.indexOf(f);
      const near = [floors[idx - 1], floors[idx + 1]]
        .filter(Boolean)
        .flatMap((g) => g!.stairs)
        .filter((t) => !implausible(t) && t.minX >= s.minX - 300 && t.maxX <= s.maxX + 300 && t.minY >= s.minY - 300 && t.maxY <= s.maxY + 300);
      if (!near.length) return [];
      const t = near[0];
      return [{ ...t, id: s.id, goesUp: s.goesUp }];
    });
  }
  // 上下階で同じ階段の範囲をそろえてから、LDK・ホールと一続きに読めた階段を別の部屋に分ける（升目の座標のうちに）
  finishTopFloorStairs(floors);
  splitStackedStairs(floors, warnings);
  reconcileStairs(floors, warnings);
  for (const f of floors) splitStairRooms(f);
  // 補った戸が、分けたあとの階段の段へ開いていれば、ほかの壁へ移す
  for (const f of floors) for (const t of moveDoorsOffStairs(f.walls, f.openings, f.rooms, f.level)) warnings.push(t);
  bendStackedStairs(floors);
  // 柱の印（壁の中の □）を読んだ短い壁を整理する: 壁の中の柱は壁の一部、壁から離れた柱は柱（posts）に。袖壁・控え壁は残す。
  // 格子へ寄せる前に行う: 長さ 10cm の柱の印は、端が半間の格子へ引かれて 455 に伸び、外壁の外へ「ひれ」になって出ていた
  // （通り芯が格子の半分の位置にある車庫の壁の柱 2 本・通り芯から 196 外に描かれた外壁の柱 3 本）
  const markWalls = new Map<Floor, Wall[]>();
  if (!(globalThis as { __NO_POST_MARKS?: boolean }).__NO_POST_MARKS) {
    const trace = (globalThis as { __postTrace?: string[] }).__postTrace;
    for (const f of floors) {
      const p = planOf.get(f);
      if (p?.scan || p?.loose) continue;
      (globalThis as { __postPre?: (f: Floor, marks: SquareMark[]) => void }).__postPre?.(f, p?.postMarks ?? []);
      const r = absorbPostMarks(f, p?.postMarks ?? []);
      if (r.removed.length) markWalls.set(f, r.removed);
      trace?.push(`${f.level}F 柱の印: 壁の一部 ${r.absorbed.length}［${r.absorbed.join(' ')}］・壁の端 ${r.capped.length}［${r.capped.join(' ')}］・柱 ${r.posted.length}［${r.posted.join(' ')}］`);
    }
  }
  // 建物から離れて描かれた、上の階を受ける壁（袖壁・控え壁・表札の壁）と柱の印を立てる（parser/outerWalls.ts）
  if (!samePageUnhinted) adoptOuterWallsAll(floors, (f) => planOf.get(f)?.strayWalls, warnings);
  // 木造として: 部屋・外形・階段も格子へ寄せ、壁厚を在来木造の標準（外壁 160・内壁 130）にそろえる
  if (mfit && moduleInfo) {
    thicknesses.clear();
    for (const f of floors) {
      for (const w of f.walls) {
        w.thickness = woodWallThickness(w);
        thicknesses.add(w.thickness);
      }
      snapFloorWalls(f, mfit, markWalls.get(f));
      snapStairs(f, moduleInfo);
      // 図面から読んだ柱も、芯が格子のそばなら格子へ
      for (const q of f.posts ?? []) {
        const sx = snapCoord(q.x, mfit.phaseX, mfit.grid);
        const sy = snapCoord(q.y, mfit.phaseY, mfit.grid);
        if (Math.abs(sx - q.x) <= snapTolerance(mfit.grid)) q.x = sx;
        if (Math.abs(sy - q.y) <= snapTolerance(mfit.grid)) q.y = sy;
      }
    }
  }
  for (const f of floors) trimEndsThroughDiagonals(f);
  // 外形の斜めの辺を、斜めの外壁の線にそろえる（skewOutline.ts）
  for (const f of floors) alignSkewOutline(f);
  // 推定で足したシャッターの壁の端を、格子へ寄せたあとの袖壁の端に合わせ直す
  for (const f of floors) fitGarageShutterWalls(f);
  // 接道・敷地（1階の図面の周囲から）
  const site = base ? detectSite(base.siteTexts, base.siteSegs, base.bbox, north) : null;
  if (site?.warning) warnings.push(site.warning);
  // 道路の文字が無い図面: 隣地境界線の無い側、駐車場（車の記号）のある側を接道と見る
  if (site && base && !site.roads.length && site.edges?.length) {
    const c = { x: (base.bbox.minX + base.bbox.maxX) / 2, y: (base.bbox.minY + base.bbox.maxY) / 2 };
    const neighborSides = new Set(site.edges.filter((e) => e.kind === 'neighbor').map((e) => nearestSide({ x: (e.a.x + e.b.x) / 2 - c.x, y: (e.a.y + e.b.y) / 2 - c.y })));
    const open = SIDES.filter((sd) => !neighborSides.has(sd));
    const cars = floors[0]?.exterior?.cars ?? [];
    let pick: PlanSide | null = null;
    if (open.length && cars.length) {
      const count = new Map<PlanSide, number>();
      for (const car of cars) {
        const sd = nearestSide({ x: car.x - c.x, y: car.y - c.y });
        if (open.includes(sd)) count.set(sd, (count.get(sd) ?? 0) + 1);
      }
      pick = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    }
    if (!pick && open.length === 1 && neighborSides.size >= 2) pick = open[0];
    if (pick) site.roads.push({ side: pick, label: cars.length ? '隣地境界線の無い側（駐車場あり）' : '隣地境界線の無い側', source: 'inferred' });
  }
  // 常識で補ったガレージのシャッターは、接道が分かれば道路側の辺へ置き直す
  const roadSide = site?.roads[0]?.side;
  const f1 = floors[0];
  if (roadSide && f1 && relocateAutoShutters(f1.walls, f1.openings, f1.rooms, roadSide, f1.level, (site?.roads ?? []).map((r) => r.side))) warnings.push(`${floorName(f1.level)} 車庫: シャッターを道路側（${{ top: '上', bottom: '下', left: '左', right: '右' }[roadSide]}）の辺に置き直しました`);
  // 地下の車庫（掘り込み）は車の出入口が 1 面だけ: 常識で補ったシャッターが何面にも付いていたら、道路側の 1 面に絞る（ほかの面は土に面した壁）
  for (const q of stairlessRooms(floors)) warnings.push(`${floorName(q.level)} ${q.name}: 段の形を読めなかったので、階段を置いていません（斜めに描かれた階段など。方眼の「階段」で置いてください）`);
  for (const f of floors) if (keepOneBasementGarageEntrance(f, (site?.roads ?? []).map((r) => r.side))) warnings.push(`${floorName(f.level)} 車庫: 車の出入口（シャッター）を${site?.roads.length ? '道路側の' : ''} 1 面にしました（ほかの面は土に面した壁。違えば方眼の「シャッター」で直せます）`);
  // （上下階の検算で階を組み立て直したあとにも、もう一度）
  finishTopFloorStairs(floors);
  splitStackedStairs(floors);
  // 踊り場で折り返す階段の、昇り始めの列だけが短い直階段に読まれたもの（部屋の区画が決まってから見る）
  foldAtLanding(floors, warnings);
  reconcileStairs(floors);
  finishWrapStairs(floors);
  openMarkedStairMouths(floors, warnings);
  roomsUnderStairs(floors);
  dropItemClashes(floors);
  for (const f of floors) joinSplitHalls(f.rooms, f.walls, f.openings, f.stairs);
  // 壁も戸も無い境を、床の手がかりで引き直す（floorCues.ts）
  if (readingOn('boundaryByFloor'))
    for (const f of floors) {
      const plan = planOf.get(f);
      if (!plan || plan.scan || plan.loose) continue;
      for (const t of [...joinCueless(f.rooms, f.walls, f.openings, plan.segs, plan.texts), ...recutByLevel(f.rooms, f.walls, f.openings, plan.segs, plan.texts)]) warnings.push(`${floorName(f.level)} ${t}`);
    }
  // 片側が開いた部屋を閉じる（openSideRoom.ts）
  if (readingOn('openSideRoom'))
    for (const f of floors) {
      const plan = planOf.get(f);
      if (!plan || plan.scan || plan.loose) continue;
      for (const t of [...growToWalls(f.rooms, f.walls), ...closeOpenRooms(f.rooms, f.walls, [...plan.texts, ...plan.siteTexts], f.level)]) warnings.push(`${floorName(f.level)} ${t}`);
    }
  treesInStairWells(floors);
  windowsBySashMarks(floors);
  windowsOverCounters(floors);
  // 外壁の線の途中に残った、窓でも戸でもない隙間をふさぐ（立面・パースに細い穴を残さない）
  for (const f of floors) {
    const g = closeExteriorGaps(f);
    if (g.solid) warnings.push(`${floorName(f.level)} 外壁: 線の途切れていた所 ${g.solid} か所を、続いた壁としてつなぎました。戸や窓の所なら足してください`);
    if (g.doors) warnings.push(`${floorName(f.level)} 外壁: 戸 1 枚分の隙間 ${g.doors} か所を、外への戸と見て入れました。図面と見比べて確かめてください`);
  }
  // 高さの根拠が無い窓を、家全体を見て決め直す（上の階の掃き出し・並んだ窓・縁側・採光）
  warnings.push(...settleWindowHeights(floors).notes);
  warnings.push(...windowsByHouseStandard(floors));
  // R 壁: 重なり合う短い壁の集まりを、円の上の端と端がつながる弦に並べ直す（3D でなめらかな曲面になる）
  for (const f of floors) smoothArcWalls(f);
  // 階段の、図に段が描いてある範囲（切断線まで）。全長（3D・段数）とは別に持つ
  readDrawnStairs(floors, (f) => planOf.get(f)?.segs);
  // 段の線の並び（列ごとの段数・踊り場の大きさ・段の無い所）を読んで、3D の段を図のとおりにする
  readStairLines(floors, (f) => planOf.get(f));
  // 吹抜の縁の、壁の太さの 2 本線は腰壁（voidEdges.ts）
  readVoidEdges(floors, (f) => planOf.get(f));
  // 中庭の囲いの塀の高さの書き込み（courtNotes.ts）
  if (readingOn('courtStatement'))
    for (const f of floors)
      for (const mm of applyFenceHeights(f, planOf.get(f)?.texts ?? [])) warnings.push(`${f.level}階: 図面の書き込みから、中庭を囲う塀の高さを ${(mm / 1000).toFixed(1)}m にしました（3D の「窓・戸」の道具で直せます）`);
  // 根拠の弱い所を控える（weakSpots.ts。読みは変えない）
  if (readingOn('weakSpotMarks'))
    for (const f of floors) {
      const plan = planOf.get(f);
      if (plan && !plan.scan && !plan.loose) f.weakSpots = weakSpots(f, plan);
    }
  // 原点を1階外壁芯の左上に揃える（地下のある家も 1 階。地下の図は 1 階より小さいことがある）
  const o1 = groundFloorOf({ floors })?.outline.flat() ?? [];
  const originShift = { x: 0, y: 0 };
  if (o1.length) {
    const dx = -Math.min(...o1.map((p) => p.x));
    const dy = -Math.min(...o1.map((p) => p.y));
    originShift.x = dx;
    originShift.y = dy;
    for (const f of floors) translateFloor(f, dx, dy);
    if (site) translateSite(site, dx, dy);
    if (moduleInfo) translateModule(moduleInfo, dx, dy);
    // 点検用（図面の線に読み取り結果を重ねる）: 図面の座標 → モデルの座標のずらし量を、最後の原点合わせまで含めて残す
    if ((globalThis as any).__DBG_PLANS) {
      (globalThis as any).__DBG_PLANOF = floors.map((f) => {
        const p = planOf.get(f) as (PlanData & { __dbgShift?: Vec2 }) | undefined;
        return { level: f.level, pageIndex: p?.pageIndex, shift: { x: (p?.__dbgShift?.x ?? 0) + dx, y: (p?.__dbgShift?.y ?? 0) + dy } };
      });
    }
  }
  // 階ごとの元のページ（読み込み結果の「PDF の中身」で、どのページを何階として読んだかを見せる）
  const floorPages: Record<number, number> = {};
  // 見出しも玄関も無く、図の並び順で決めた階。1 階が分かっていて残りが 1 つだけなら、並び順でなくても決まるので数えない
  const openPlans = floors.filter((f) => { const p = planOf.get(f); return p && p.floorHint == null; });
  const entranceOnly = floors.length === 1 && floors[0].rooms.some((r) => r.type === 'entrance');
  const floorGuessed = entranceOnly || (openPlans.length === 1 && floors.some((f) => f.level === 1 && planOf.get(f)?.floorHint === 1)) ? [] : openPlans.map((f) => f.level);
  for (const f of floors) {
    const pg = planOf.get(f)?.pageIndex;
    if (pg != null) floorPages[f.level] = pg;
  }
  // 開口を白抜きで描く図面から読んだ階（窓の無い部屋が「図面どおり」と言える階）
  const maskLevels = floors.filter((f) => planOf.get(f)?.maskDrawn).map((f) => f.level);
  // 重ね位置の検算の結果に、仕上がった形での位置（下の階の外形の左上から見た、その階の外形の左上）を控える。
  // あとで人が階を動かしたら、決めきれなかったという知らせは古いので出さない（core/buildCheck）
  for (const c of alignChecks) {
    const rel = floorAlignRel(floors.find((f) => f.level === c.level - 1), floors.find((f) => f.level === c.level));
    if (rel) c.rel = rel;
  }
  // 上の階の平面図に描かれた、下の階の屋根の線（はぜの並び）
  const planRoofs = readPlanRoofs(floors, (f) => {
    const p = planOf.get(f);
    return p ? [...p.segs, ...(p.siteSegs ?? [])] : undefined;
  }, originShift);
  // 1 階の平面図に破線で描かれた軒先の線（屋根付きテラス・ポーチ）。面積表の建築面積に合うときだけ
  const ground = floors.find((f) => f.level === 1);
  const gp = ground && planOf.get(ground);
  const eaveRoofs = gp && !gp.scan && !gp.loose ? readEaveRoofs(floors, [...gp.segs, ...(gp.siteSegs ?? [])], originShift, areaTable.build) : null;
  // 途中の高さの床（中間のホール・スキップフロア）。高さは図の段数で決める（parser/midFloors.ts）
  readMidFloors(floors, (f) => {
    const p = planOf.get(f);
    return p && !p.scan && !p.loose ? p : undefined;
  }, originShift, warnings);
  // 1 階の平面図に描かれた、外の土間・段・スロープと、建物から離れて立つ塀・門柱
  attachDrawnExterior(floors, (f) => planOf.get(f), site, originShift);
  return { name, floors, northAngleDeg: north, site: site ?? undefined, module: moduleInfo, thicknesses: [...thicknesses].sort((a, b) => a - b), northDetected: northDeg != null, areaTable, floorPages, floorGuessed, sheetsDropped: sheets.dropped.map((d) => ({ page: d.plan.pageIndex, level: d.level, kept: d.kept.pageIndex })), maskLevels, alignChecks, planRoofs, eaveRoofs };
}

export function translateFloor(f: Floor, dx: number, dy: number) {
  const tr = (p: Vec2) => ({ x: Math.round((p.x + dx) * 10) / 10, y: Math.round((p.y + dy) * 10) / 10 });
  for (const w of f.walls) {
    w.a = tr(w.a);
    w.b = tr(w.b);
    if (w.arc) w.arc = { ...w.arc, cx: w.arc.cx + dx, cy: w.arc.cy + dy };
  }
  for (const r of f.rooms) {
    r.polygon = r.polygon.map(tr);
    r.labelPos = tr(r.labelPos);
    moveCut(r, dx, dy);
  }
  for (const s of f.stairs) {
    s.minX += dx;
    s.maxX += dx;
    s.minY += dy;
    s.maxY += dy;
  }
  for (const m of f.midLevels ?? []) moveMidLevel(m, tr);
  for (const n of f.niches ?? []) {
    n.a = tr(n.a);
    n.b = tr(n.b);
  }
  for (const c of f.ceilingRecesses ?? []) {
    c.minX += dx;
    c.maxX += dx;
    c.minY += dy;
    c.maxY += dy;
  }
  f.outline = f.outline.map((l) => l.map(tr));
  if (f.planItems) for (const it of f.planItems) { it.x = Math.round(it.x + dx); it.y = Math.round(it.y + dy); }
  if (f.notes) for (const n of f.notes) { n.x = Math.round(n.x + dx); n.y = Math.round(n.y + dy); }
  for (const n of f.weakSpots ?? []) n.at = tr(n.at);
  for (const n of f.heightNotes ?? []) for (const q of [n, ...(n.rooms ?? [])]) { q.x = Math.round(q.x + dx); q.y = Math.round(q.y + dy); }
  if (f.posts) for (const q of f.posts) { q.x = Math.round((q.x + dx) * 10) / 10; q.y = Math.round((q.y + dy) * 10) / 10; }
  if (f.exterior) {
    f.exterior.cars = f.exterior.cars.map((c) => ({ ...c, x: Math.round(c.x + dx), y: Math.round(c.y + dy) }));
    f.exterior.trees = f.exterior.trees.map((t) => ({ ...t, x: Math.round(t.x + dx), y: Math.round(t.y + dy) }));
    if (f.exterior.steps) f.exterior.steps = f.exterior.steps.map((s) => ({ ...s, polygon: s.polygon.map(tr) }));
    if (f.exterior.fences) f.exterior.fences = f.exterior.fences.map((w) => ({ ...w, a: tr(w.a), b: tr(w.b) }));
    if (f.exterior.lattices) f.exterior.lattices = f.exterior.lattices.map((w) => ({ ...w, a: tr(w.a), b: tr(w.b) }));
  }
}

export { normalizeText };

/** 部屋名のラベル（手修正で置く・既存の部屋から引き継ぐ） */
export interface RoomLabel {
  name: string;
  x: number;
  y: number;
  /** この部屋だけの天井高 (mm)（修正画面で範囲指定したもの） */
  ceilingHeight?: number;
  /** 用途を手で指定した場合（同じ名前の部屋に引き継ぐ） */
  type?: RoomType;
  /** ガレージの建て方を手で指定した場合 */
  garageKind?: GarageKind;
  /** 中庭（上は空・屋根なし）として扱う（方眼の用途「中庭」） */
  court?: boolean;
  /** 床の FL からの段差 (mm)（小上がり・ダウンリビング。修正画面・3D で指定） */
  floorOffset?: number;
  /** 大きな部屋から切り出した範囲（スキップフロア。Room.cut） */
  cut?: Room['cut'];
  /** 吹抜の落下防止の種類 */
  voidGuard?: VoidGuard;
  /** 床の仕上げの上書き（3D で指定） */
  floorFinish?: FloorFinish;
}

/**
 * 手で修正した壁・開口・部屋名から、その階の部屋・外壁・開口を作り直す。
 * 図面の読み取りと同じ処理（壁で囲まれた範囲を部屋にする）を、修正後の壁で実行する。
 */
export function rebuildFloor(f: Floor, labels: RoomLabel[], northAngleDeg: number, warnings: string[] = [], keep?: { rooms: Room[]; removed: { a: Vec2; b: Vec2 }[] }): Floor {
  // 以前の読み取り（シャッターの壁を足す前）のガレージ: 壁の無い辺に外壁＋シャッターを足してから作り直す
  if (keep?.rooms.length) ensureGarageShutters(f.walls, f.openings, keep.rooms, f.level);
  const groups: { u: Vec2 }[] = [];
  const groupOf = (u: Vec2) => {
    let gi = groups.findIndex((g) => Math.abs(g.u.x * u.y - g.u.y * u.x) < 0.02 && g.u.x * u.x + g.u.y * u.y > 0);
    if (gi < 0) {
      groups.push({ u });
      gi = groups.length - 1;
    }
    return gi;
  };
  const kindOf = (k: Opening['kind']): DetectedOpening['kind'] => (k === 'entrance' || k === 'shutter' ? 'door' : k === 'open' ? 'open' : k);
  const walls: WWall[] = [];
  for (const w of f.walls) {
    let a = w.a;
    let b = w.b;
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 30) continue;
    let u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    // 向きをそろえる（同じ直線上の壁を同じ組にするため）
    const swapped = u.x < -1e-6 || (Math.abs(u.x) <= 1e-6 && u.y < 0);
    if (swapped) {
      [a, b] = [b, a];
      u = { x: -u.x, y: -u.y };
    }
    const n = { x: -u.y, y: u.x };
    const g = groupOf(u);
    const t0 = a.x * u.x + a.y * u.y;
    const o = a.x * n.x + a.y * n.y;
    const openings: DetectedOpening[] = f.openings
      .filter((op) => op.wallId === w.id)
      .map((op) => {
        const s0 = swapped ? L - op.t1 : op.t0;
        const s1 = swapped ? L - op.t0 : op.t1;
        return {
          g,
          o,
          d: w.thickness,
          t0: t0 + s0,
          t1: t0 + s1,
          kind: kindOf(op.kind),
          hingeAtStart: op.hingeAtStart == null ? undefined : swapped ? !op.hingeAtStart : op.hingeAtStart,
          swingSign: op.swingSide == null ? undefined : ((swapped ? -op.swingSide : op.swingSide) as 1 | -1),
          confidence: 1,
        };
      });
    walls.push({ a, b, u, n, d: w.thickness, t0, t1: t0 + L, o, g, openings, joinedA: false, joinedB: false });
  }
  joinWalls(walls);
  const xs = walls.flatMap((w) => [w.a.x, w.b.x]);
  const ys = walls.flatMap((w) => [w.a.y, w.b.y]);
  const bbox = xs.length ? { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const plan: PlanData = {
    pageIndex: 0,
    bbox,
    floorHint: f.level,
    walls,
    texts: labels.filter((l) => !l.cut).map((l) => ({ str: l.name, x: l.x, y: l.y, size: 250, angle: 0 })),
    segs: [],
    arcs: [],
    siteTexts: [],
    siteSegs: [],
    wallPolys: [],
    sashPolys: [],
    roomFills: [],
  };
  // 手で外構・後付け／離れのガレージにした区画は家の外形から外す。元の読み取りで家の外だったガレージも同じ扱いを保つ
  const outdoorAt = labels
    .filter((l) => {
      if (l.type) return isExteriorWorks(l.type) || (l.type === 'garage' && (l.garageKind === 'attached' || l.garageKind === 'detached'));
      const prev = f.rooms.find((r) => pointInPolygon({ x: l.x, y: l.y }, r.polygon));
      return !!prev && (isExteriorWorks(prev.type) || (prev.type === 'garage' && (prev.garageKind === 'attached' || prev.garageKind === 'detached')));
    })
    .map((l) => ({ x: l.x, y: l.y }));
  const nf = buildFloor(plan, f.level, northAngleDeg, warnings, undefined, { outdoorAt, noAutoOpenings: true });
  // 階段（読み取ったもの・方眼で描いたもの）が LDK・ホールと一続きなら、読み取りのときと同じように「階段」の部屋に分ける
  // （作り直しのたびに LDK が階段の分だけ広くなったり戻ったりしないように）
  nf.stairs = f.stairs;
  splitStairRooms(nf);
  // 窓・ドアの種類は、修正前（読み取り結果や手で選んだもの）をそのまま引き継ぐ。
  // 作り直しの自動判定（外壁の引戸→窓、内壁の窓→引戸 など）で、手で選んだ種類が変わらないように
  const center = (fl: Floor, op: Opening) => {
    const w = fl.walls.find((x) => x.id === op.wallId);
    if (!w) return null;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (op.t0 + op.t1) / 2;
    return { p: { x: w.a.x + u.x * t, y: w.a.y + u.y * t }, u };
  };
  for (const op of nf.openings) {
    const c = center(nf, op);
    if (!c) continue;
    let best: { src: Opening; d: number; u: Vec2 } | null = null;
    for (const src of f.openings) {
      const sc = center(f, src);
      if (!sc) continue;
      if (Math.abs(sc.u.x * c.u.y - sc.u.y * c.u.x) > 0.1) continue;
      const d = Math.hypot(sc.p.x - c.p.x, sc.p.y - c.p.y);
      if (d < 200 && (!best || d < best.d)) best = { src, d, u: sc.u };
    }
    if (!best) continue;
    const src = best.src;
    const reversed = best.u.x * c.u.x + best.u.y * c.u.y < 0;
    op.kind = src.kind;
    if (src.kind === 'window') {
      // 修正前の腰高・高さ・形（掃き出し／腰窓／小窓…）をそのまま引き継ぐ。
      // 以前は作り直しで窓と判定された開口には引き継いでおらず、方眼で「掃き出し」に変えても作り直しで腰窓に戻っていた
      op.sill = src.sill ?? op.sill ?? 900;
      op.height = src.height || op.height || 1100;
      op.windowStyle = src.windowStyle ?? op.windowStyle;
      if (src.interior) op.interior = true;
      else delete op.interior;
    } else {
      op.sill = 0;
      op.height = src.kind === 'entrance' ? Math.max(2200, src.height) : src.kind === 'shutter' ? src.height || 2300 : src.height || 2000;
      op.windowStyle = undefined;
      delete op.interior;
    }
    if (src.hingeAtStart != null) op.hingeAtStart = reversed ? !src.hingeAtStart : src.hingeAtStart;
    if (src.swingSide != null) op.swingSide = (reversed ? -src.swingSide : src.swingSide) as 1 | -1;
    // 板の形（折れ戸・両開き・親子。図面の記号から読んだもの・方眼で選んだもの）も引き継ぐ。
    // 以前は引き継いでおらず、方眼で壁を 1 本動かすと、家じゅうの折れ戸・両開きが 1 枚の開き戸に戻っていた
    if (src.leaf && (op.kind === 'door' || op.kind === 'entrance')) {
      op.leaf = src.leaf;
      if (src.foldPanels) op.foldPanels = reversed ? [src.foldPanels[1], src.foldPanels[0]] : [src.foldPanels[0], src.foldPanels[1]];
      if (src.subLeaf != null) op.subLeaf = src.subLeaf;
    }
  }
  // 元の図面では壁以外（色の塗り・建具の記号など）で分かれていた部屋は、そのまま分けておく。
  // ただし、手で消した壁の所は分けない（部屋をつなげたい修正なので）
  if (keep?.rooms.length) {
    const out: Room[] = [];
    for (const r of nf.rooms) {
      const inside = keep.rooms.filter((q) => pointInPolygon(q.labelPos, r.polygon));
      const nearRemoved = keep.removed.some((w) => {
        const m = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
        return pointInPolygon(m, r.polygon) || r.polygon.some((p, i) => distPointSegment(m, p, r.polygon[(i + 1) % r.polygon.length]) < 300);
      });
      const cover = inside.reduce((a, q) => a + q.area, 0);
      if (inside.length >= 2 && !nearRemoved && Math.abs(cover - r.area) <= Math.max(0.6, r.area * 0.04)) out.push(...inside);
      else out.push(r);
    }
    nf.rooms = out;
  }
  // 大きな部屋から切り出した範囲（スキップフロア）は、作り直して 1 つに戻っていたら同じ範囲で切り直す
  for (const l of labels) {
    if (!l.cut) continue;
    const k = nf.rooms.findIndex((r) => pointInPolygon({ x: l.x, y: l.y }, r.polygon));
    if (k < 0) continue;
    // 元の部屋（keep.rooms）をそのまま使っていることがあるので、写しを切る
    const host = (nf.rooms[k] = { ...nf.rooms[k] });
    const b = bboxOf(host.polygon);
    if (b.minX < l.cut.minX - 50 || b.maxX > l.cut.maxX + 50 || b.minY < l.cut.minY - 50 || b.maxY > l.cut.maxY + 50) {
      cutRoom(nf, host, l.cut);
    } else host.cut = l.cut;
  }
  // 部屋名は、その部屋の中に置かれたラベルの名前に（手で付け直した名前・用途を反映）
  for (const r of nf.rooms) {
    const l = labels.find((x) => pointInPolygon({ x: x.x, y: x.y }, r.polygon));
    if (!l) continue;
    if (l.name !== r.name) {
      r.name = l.name;
      const c = classifyRoomName(l.name);
      if (c) r.type = c;
    }
    if (l.type) r.type = l.type;
    if (r.type === 'garage' && l.garageKind) r.garageKind = l.garageKind;
    if (l.court && r.type === 'balcony') r.court = true;
    else delete r.court;
    if (l.ceilingHeight) r.ceilingHeight = l.ceilingHeight;
    else delete r.ceilingHeight;
    // 床の段差・吹抜の手すり・床の仕上げ（修正画面・3D で決めたもの。無ければ室名から: 小上がり +400 など）
    const byName = floorOffsetByName(r.name);
    if (l.floorOffset != null && l.floorOffset !== 0) r.floorOffset = l.floorOffset;
    else if (l.floorOffset === 0 || byName == null) delete r.floorOffset;
    else r.floorOffset = byName;
    if (l.voidGuard) r.voidGuard = l.voidGuard;
    else delete r.voidGuard;
    if (l.floorFinish) r.floorFinish = l.floorFinish;
    else delete r.floorFinish;
    r.labelPos = { x: l.x, y: l.y };
  }
  // 図面から読んだ家具は、部屋が描き直されても同じ位置にあるものとして部屋を引き直す
  const planItems = f.planItems?.map((it) => ({ ...it, roomId: nf.rooms.find((r) => pointInPolygon({ x: it.x, y: it.y }, r.polygon))?.id ?? it.roomId }));
  const notes = f.notes?.map((n) => ({ ...n, roomId: nf.rooms.find((r) => pointInPolygon({ x: n.x, y: n.y }, r.polygon))?.id ?? n.roomId }));
  return { ...nf, elevation: f.elevation, height: f.height, ceilingHeight: f.ceilingHeight, stairs: f.stairs, planItems, exterior: f.exterior, notes, ...(f.heightNotes ? { heightNotes: f.heightNotes } : {}), ...(f.posts ? { posts: f.posts } : {}), ...(f.midLevels ? { midLevels: f.midLevels } : {}), ...(f.ceilingRecesses ? { ceilingRecesses: f.ceilingRecesses } : {}), ...(f.niches ? { niches: f.niches } : {}) };
}
