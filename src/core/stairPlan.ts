/**
 * 3D で立てる階段の計画: モデルの階段（階ごとの図から読んだ、昇る階段・降りる階段）から、
 * 「どの階とどの階を、どんな形の階段 1 本でつなぐか」を決める。3D の階段・上の階の床の開口・社内向けのお知らせが、同じ計画を見る。
 *
 * 読み取りの結果は、上下の階の組がそろっていないことがある（下の階にだけある・上の階にだけある・昇る／降りるが食い違う）。
 * 以前の 3D は「上の階のある、昇る階段」だけを立てていたので、そろっていない家は、どちらの階にも階段が立たず、
 * 上の階の階段室はただの床になっていた。ここでは、ある情報から必ず 1 本の階段として立てる:
 *  1. 下の階の昇る階段は、そのまま立てる（上の階に相手が無くても）
 *  2. 上の階にしか無い降りる階段は、下の階から昇る階段に直して立てる（降り口から降りていく向きで持っているので、向きを直す）
 *  3. 最上階の「昇る階段」・最下階の「降りる階段」は、行き先の階が無い。昇る／降りるの読み違いと分かる根拠があるときだけ、
 *     ある階どうしをつなぐ階段として立てる（根拠: 相手の階の同じ位置に階段の区画がある／その 2 つの階をつなぐ階段がほかに無い）。
 *     根拠が無いものは、ロフト・屋上へ昇る固定階段や、床下・半地下へ降りる階段のことがある。下の階の部屋の中に階段を立てて
 *     上の床に穴をあけてしまうので、立てない（読み取りも、そういう「昇る階段」をわざと残している: parser の finishTopFloorStairs）
 *
 * 踏面・蹴上が建築として成り立たない読み取り（踏面 150 未満・蹴上 230 超。水平 1m で 1 階分を昇るはしご）は、そのままの形では立てない。
 * 根拠のある順に、成り立つ形を探す: 相手の階の図の範囲 → 上下を合わせた範囲 → 階段室の区画 → 図面の踏面の間隔から要る長さまで奥へ伸ばす。
 * どれも成り立たなければ立てない。モデル（図面の読み取り）は書き換えない: 3D の形だけを直し、どう直したかを社内向けに知らせる。
 */
import type { BuildingModel, Floor, Room, Stair, Wall } from './types';
import { pointInPolygon, polygonArea } from './geometry';
import { isMidStair, stairSpan } from './midLevels';
import { isLinedStair, reversedFlights } from './stairFlights';
import { drawnSteps, stopsShort } from './shortStair';
import { STAIR_KIND_LABEL, effectiveStair, effectiveStepCount, isCornerL, lFlightWidth, stairFootprint, stairFrame, stairLayout, stairTreadDepth, wrapFlights } from './stairs';

/** 住宅の階段の法規の下限・上限（建築基準法施行令 23 条 1 項ただし書。core/buildCheck.ts の LAW と同じ値） */
const TREAD_MIN = 150;
const RISER_MAX = 230;
/** 1 列の幅の下限（読み取った範囲の寸法。これより狭い列は人が通れない） */
const WIDTH_MIN = 600;

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

/** どう決めたか（社内向け） */
export interface StairPlanNote {
  /** 立てる階（下の階）の階数 */
  level: number;
  /** 元にしたモデルの階段 */
  stairId: string;
  /** 元にした階段のある階の階数 */
  sourceLevel: number;
  /**
   * from-upper = 上の階の図の階段から立てた／direction = 昇る・降りるを読み替えた／
   * reshaped = 成り立つ形に直して立てた／not-built = 立てていない（成り立つ形が無い・行き先の階が無く、どの階をつなぐか決められない）
   */
  code: 'from-upper' | 'direction' | 'reshaped' | 'not-built';
  /** 何をしたか（1 行） */
  title: string;
  /** なぜ */
  reason: string;
  /** すすめる対応 */
  advice: string;
}

export interface PlannedStair {
  /** 立てる階（下の階）の階数。この階の床から、上の階の床まで昇る */
  level: number;
  /** 3D で立てる形（下の階の床から昇る向き。goesUp = true） */
  stair: Stair;
  /** 元にしたモデルの階段と、その階 */
  source: Stair;
  sourceLevel: number;
  /** 段数・踏面・蹴上（立てる形での値） */
  steps: number;
  tread: number;
  riser: number;
  /** モデルの形から変えたか（範囲・形） */
  reshaped: boolean;
  /** 図面から読めていた範囲（直す前。上の階の図から立てた階段は、上の階の図の範囲） */
  readRect: { minX: number; minY: number; maxX: number; maxY: number };
  /** 途中の高さの床に着く・途中の床から出る階段: 下の端・上の端の高さ（level の階の床から mm）。無ければ階の床から上の階の床まで */
  span?: { from: number; to: number };
}

export interface StairPlan {
  stairs: PlannedStair[];
  notes: StairPlanNote[];
}

const area = (r: Rect) => Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
const overlap = (a: Rect, b: Rect) => {
  const ix = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const iy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ix > 0 && iy > 0 ? (ix * iy) / Math.max(1, Math.min(area(a), area(b))) : 0;
};
const sameRect = (a: Rect, b: Rect, tol = 30) => Math.abs(a.minX - b.minX) <= tol && Math.abs(a.minY - b.minY) <= tol && Math.abs(a.maxX - b.maxX) <= tol && Math.abs(a.maxY - b.maxY) <= tol;
const union = (a: Rect, b: Rect): Rect => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
const rectOf = (s: Rect): Rect => ({ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY });
const mmText = (v: number) => Math.round(v).toLocaleString('ja-JP');
const sizeText = (r: Rect) => `${mmText(r.maxX - r.minX)}×${mmText(r.maxY - r.minY)}`;

const OPPOSITE: Record<Stair['entry'], Stair['entry']> = { n: 's', s: 'n', e: 'w', w: 'e' };
/** 昇る人の右手側の辺（stairFrame と同じ向き） */
const RIGHT_OF: Record<Stair['entry'], Stair['entry']> = { n: 'w', s: 'e', w: 's', e: 'n' };
const LEFT_OF: Record<Stair['entry'], Stair['entry']> = { w: 'n', e: 's', s: 'w', n: 'e' };

/**
 * 上の階の図の「降りる階段」（降り口から降りていく向きで持つ。parser の fixTopEntry・joinCornerStairs と同じ決まり）を、
 * 下の階から昇る階段に直す。
 *  - 直階段: 降り口の反対の端が昇り口
 *  - 折り返し・コの字: 昇り口は降り口と同じ辺（曲がる向きは、読み取りが上下階で同じ値を持たせているので、そのまま）
 *  - かね折れ: 昇り口は、降りていった先の辺。曲がる向きは逆
 */
export function lowerStairFromUpper(u: Stair): Stair {
  const base: Stair = { ...u, goesUp: true };
  if (isLinedStair(u)) {
    // 図の段の線から読んだ列の並びは、昇る順・下の口の辺から見た割合に直す
    const { flights, ...rest } = u;
    const low = lowerStairFromUpper(rest);
    return { ...low, flights: reversedFlights(flights!, stairFrame(u), stairFrame(low)) };
  }
  // 段数の指定・踏面の間隔はそのまま使える（同じ階段を上から見ている）。上の列の伸び（overrun）は下の階の階段だけが持つ
  if (u.kind === 'straight') return { ...base, entry: OPPOSITE[u.entry] };
  if (u.kind === 'l') {
    // 下の階の階段の「上の端のある辺」= 上の階の降り口の辺。下の曲がる向き T は上の逆。
    // T = 右なら RIGHT_OF[昇り口] = 降り口、左なら OPPOSITE[RIGHT_OF[昇り口]] = 降り口
    const turn: 'left' | 'right' = (u.turn ?? 'right') === 'right' ? 'left' : 'right';
    const entry = turn === 'right' ? LEFT_OF[u.entry] : LEFT_OF[OPPOSITE[u.entry]];
    return { ...base, entry, turn };
  }
  return base;
}

/** 1 列の幅（読み取った範囲の寸法。core/buildCheck.ts の flightWidthOf と同じ見方） */
function flightWidth(s0: Stair): number {
  const s = effectiveStair(s0);
  const { Ls, Lt } = stairFrame(s);
  if (s.kind === 'straight') return Lt;
  const wrap = wrapFlights(s);
  if (wrap) return wrap.fw;
  if (s.kind === 'u') return Lt / 2;
  if (s.kind === 'uOpen') return Math.min(1000, Math.max(910, (Lt - 300) / 2));
  return lFlightWidth(s, Ls, Lt);
}

/** その形で立てたときの段数・踏面・蹴上・列の幅 */
export function stairDims(s: Stair, riseMm: number): { steps: number; tread: number; riser: number; width: number } {
  const steps = effectiveStepCount(riseMm, s);
  return { steps, tread: stairTreadDepth(s, steps), riser: riseMm / steps, width: flightWidth(s) };
}

/** 建築として成り立つか（法規の下限: 踏面 150 以上・蹴上 230 以下。列の幅 600 以上） */
export function stairFeasible(s: Stair, riseMm: number): boolean {
  const d = stairDims(s, riseMm);
  return d.tread >= TREAD_MIN - 0.5 && d.riser <= RISER_MAX + 0.5 && d.width >= WIDTH_MIN - 0.5;
}

/** 住宅の階段としてふつうの寸法か（踏面 180〜330。折り返し・かね折れは長い辺 2,780 まで、直階段は 4,600 まで） */
function stairPlausible(s: Stair, riseMm: number): boolean {
  if (!stairFeasible(s, riseMm)) return false;
  const d = stairDims(s, riseMm);
  if (d.tread < 180 || d.tread > 330) return false;
  const long = Math.max(s.maxX - s.minX, s.maxY - s.minY);
  const e = effectiveStair(s);
  return e.kind === 'straight' || isCornerL(e) ? long <= 4600 : e.kind === 'uOpen' ? long <= 4600 : long <= 2780;
}

/** 階段の区画（type = stairs の部屋）のうち、階段 s に掛かるものの外接の四角。四角に近い区画だけ（L 字の廊下を含む区画は、範囲の根拠にしない） */
function stairRoomRect(f: Floor | undefined, s: Rect): Rect | null {
  if (!f) return null;
  const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
  let best: Rect | null = null;
  let bestOv = 0;
  for (const r of f.rooms) {
    if (r.type !== 'stairs' || r.polygon.length < 3) continue;
    const xs = r.polygon.map((p) => p.x);
    const ys = r.polygon.map((p) => p.y);
    const bb: Rect = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    if (area(bb) < 1 || Math.abs(polygonArea(r.polygon)) < area(bb) * 0.85) continue;
    const ix = Math.min(bb.maxX, s.maxX) - Math.max(bb.minX, s.minX);
    const iy = Math.min(bb.maxY, s.maxY) - Math.max(bb.minY, s.minY);
    const ov = ix > 0 && iy > 0 ? (ix * iy) / Math.max(1, area(s)) : 0;
    if (ov < 0.5 && !pointInPolygon(c, r.polygon)) continue;
    if (ov > bestOv || !best) {
      best = bb;
      bestOv = ov;
    }
  }
  return best;
}

/** 範囲 s の中の 9 点のうち、階 f の「階段」の区画（withVoid なら吹抜も）に入る点の割合 */
function stairSpaceShare(f: Floor, s: Rect, withVoid: boolean): number {
  const rooms = f.rooms.filter((r) => r.polygon.length >= 3 && (r.type === 'stairs' || (withVoid && r.type === 'void')));
  if (!rooms.length) return 0;
  let n = 0;
  for (const u of [0.2, 0.5, 0.8]) for (const v of [0.2, 0.5, 0.8]) if (rooms.some((r) => pointInPolygon({ x: s.minX + (s.maxX - s.minX) * u, y: s.minY + (s.maxY - s.minY) * v }, r.polygon))) n++;
  return n / 9;
}

/** 点が、階段の続きがあってよい所か（その階か上の階の「階段」の区画、または上の階の吹抜の中） */
function inStairSpace(lo: Floor, up: Floor | undefined, p: { x: number; y: number }): boolean {
  if (lo.rooms.some((r) => r.type === 'stairs' && pointInPolygon(p, r.polygon))) return true;
  return !!up && up.rooms.some((r) => (r.type === 'stairs' || r.type === 'void') && pointInPolygon(p, r.polygon));
}

/**
 * 図面の踏面の間隔（treadPitch）と段数から、要る奥行まで、昇り口の反対の側へ範囲を伸ばした四角。
 * 下の階の図は切断線（床から 1.4m ほど）より先を描かないので、読み取った範囲が短いことがある。
 * 伸ばす先が、階段の区画か上の階の吹抜の中にあるときだけ（部屋の中へは伸ばさない）。伸ばせなければ null。
 *
 * 要る奥行は、図面の描き方で数える: n 段の階段の踏面は n − 1 枚（上がり切る 1 段は上の階の床）。
 *  - 直階段: 踏面 n − 1 枚
 *  - 折り返し: 踊り場が 1 枚ぶんなので、踏面は n − 2 枚を 2 列に分ける。奥行 = 踊り場（列の幅）＋ 長いほうの列の踏面
 *    （14 段 = 6 枚 ＋ 踊り場 ＋ 6 枚、13 段 = 6 枚 ＋ 踊り場 ＋ 5 枚。どちらも 910 ＋ 6 × 227.5 = 2,275）。
 *    以前は (n − 1) 枚を 2 列に分けていて、14 段の折り返しが図面より踏面 1 枚ぶん長くなっていた（`__NO_STAIR_EXTEND_DRAWN` で元の数え方）
 */
function extendAlongRun(s: Stair, riseMm: number, lo: Floor, up: Floor | undefined): Rect | null {
  const g0 = globalThis as { __NO_STAIR_EXTEND_DRAWN?: boolean };
  const e = effectiveStair(s);
  if (e.kind !== 'straight' && e.kind !== 'u') return null;
  const pitch = s.treadPitch != null && s.treadPitch >= 180 && s.treadPitch <= 300 ? s.treadPitch : 228;
  const fixed = s.look?.steps ?? s.steps;
  const n = fixed && fixed >= 6 && fixed <= 30 ? fixed : Math.max(Math.ceil(riseMm / RISER_MAX), Math.round(riseMm / 200));
  const { Ls, Lt } = stairFrame(e);
  const need = e.kind === 'straight' ? (n - 1) * pitch : Lt / 2 + Math.ceil((g0.__NO_STAIR_EXTEND_DRAWN ? n - 1 : n - 2) / 2) * pitch;
  const grow = need - Ls;
  if (grow < 100 || grow > 2800) return null;
  // 半間の半分（227.5）の格子に乗る長さへ（読み取りの範囲は壁芯の格子に乗っている）
  const g = Math.ceil((grow - 20) / 227.5) * 227.5;
  const r = rectOf(s);
  if (s.entry === 'w') r.maxX += g;
  else if (s.entry === 'e') r.minX -= g;
  else if (s.entry === 'n') r.maxY += g;
  else r.minY -= g;
  // 伸ばした分の中ほど 3 点が、階段の続きがあってよい所か
  const horiz = s.entry === 'w' || s.entry === 'e';
  for (const t of [0.25, 0.5, 0.75]) {
    const p = horiz
      ? { x: s.entry === 'w' ? s.maxX + g * 0.6 : s.minX - g * 0.6, y: s.minY + (s.maxY - s.minY) * t }
      : { x: s.minX + (s.maxX - s.minX) * t, y: s.entry === 'n' ? s.maxY + g * 0.6 : s.minY - g * 0.6 };
    if (!inStairSpace(lo, up, p)) return null;
  }
  return r;
}

/**
 * 形 c で立てると床に開口があく、上の階の部屋（階段・吹抜でない区画 = 居室・収納）の名前。
 * 読めていた範囲 b の外へ広げた分だけを見る（広げた分の 1 割以上に掛かる部屋）。上の階の階段・吹抜の区画と重なって読めている所は数えない。
 * 下の階の図・区画は「階段はそこまで続く」と言い、上の階の図は「そこは部屋」と言っている = どちらかの読みが違うので、
 * その形は、ふつうの寸法になる形がほかに無いときだけ採り、知らせに部屋の名前を書く（`__NO_STAIR_UPPER_ROOM_CHECK` で見ない）
 */
function upperRoomsCut(c: Stair, b: Rect, up: Floor | undefined): string[] {
  if (!up || (globalThis as { __NO_STAIR_UPPER_ROOM_CHECK?: boolean }).__NO_STAIR_UPPER_ROOM_CHECK) return [];
  const open = up.rooms.filter((r) => (r.type === 'stairs' || r.type === 'void') && r.polygon.length >= 3);
  const rooms = up.rooms.filter((r) => r.type !== 'stairs' && r.type !== 'void' && r.polygon.length >= 3);
  if (!rooms.length) return [];
  const hits = new Map<Room, number>();
  let total = 0;
  for (const fp of stairFootprint(c))
    for (let i = 0; i < 7; i++)
      for (let j = 0; j < 7; j++) {
        const pt = { x: fp.minX + ((fp.maxX - fp.minX) * (i + 0.5)) / 7, y: fp.minY + ((fp.maxY - fp.minY) * (j + 0.5)) / 7 };
        if (pt.x > b.minX && pt.x < b.maxX && pt.y > b.minY && pt.y < b.maxY) continue;
        total++;
        if (open.some((r) => pointInPolygon(pt, r.polygon))) continue;
        const room = rooms.find((r) => pointInPolygon(pt, r.polygon));
        if (room) hits.set(room, (hits.get(room) ?? 0) + 1);
      }
  return [...hits].filter(([, n]) => n >= 2 && n >= total * 0.1).map(([r]) => r.name || '部屋');
}

interface Candidate {
  stair: Stair;
  /** 社内向けの説明（どの根拠で、どう直したか） */
  how: string;
  /** この形にすると床に開口があく、上の階の部屋（階段・吹抜でない区画）の名前（upperRoomsCut）。ふつうの寸法になる形がほかに無いときだけ採る */
  upperRooms?: string[];
  /** 上の階の図に描かれた、この階段そのものの形（範囲も種類も）。昇り始めの段が LDK・ホールに入っていてよい */
  drawn?: boolean;
}

/**
 * 1 列ぶんの直階段 b を、2 列ぶんの幅のある範囲 r の折り返し階段にする。
 * b が r の片側の帯にあるときは、その帯を「昇り始めの列」（下の階の図: 切断線までの列）か
 * 「上がり切る列」（上の階の図: 上の階の床に着く列）として、昇り口と曲がる向きを決める。帯に寄っていなければ、昇り口はそのまま
 */
function foldIntoRect(b: Stair, r: Rect, upperFlight: boolean): Stair {
  const horiz = b.entry === 'w' || b.entry === 'e';
  const lane: [number, number] = horiz ? [b.minY, b.maxY] : [b.minX, b.maxX];
  const span: [number, number] = horiz ? [r.minY, r.maxY] : [r.minX, r.maxX];
  const u: Stair = { ...b, ...r, kind: 'u' };
  delete u.treadPitch;
  delete u.flights;
  delete u.midRun;
  delete u.overrun;
  delete u.turn;
  const onLow = Math.abs(lane[0] - span[0]) < 200;
  const onHigh = Math.abs(lane[1] - span[1]) < 200;
  if (lane[1] - lane[0] > (span[1] - span[0]) * 0.62 || onLow === onHigh) return u;
  // 上がり切る列: 列を昇った先の辺に、上の階の床がある = 折り返し階段の昇り口も同じ辺
  if (upperFlight) u.entry = OPPOSITE[b.entry];
  // 昇る人の右手が、図面の座標の大きい側か（stairFrame: w → +y、e → −y、n → −x、s → +x）
  const rightIsHigh = u.entry === 'w' || u.entry === 's';
  const stripOnRight = onHigh === rightIsHigh;
  // 折り返しの最初の列は、左に曲がるなら右側（core/stairs.ts の stairLayout）。b の帯が最初の列（下の図）か、2 つ目の列（上の図）か
  const firstOnRight = upperFlight ? !stripOnRight : stripOnRight;
  u.turn = firstOnRight ? 'left' : 'right';
  return u;
}

/**
 * 成り立たない階段 b の、成り立つ形の候補（根拠のある順）。
 * mate = 相手の階の同じ位置の階段（下の階から昇る向きに直したもの）。mateStrong = 相手が上の階の「降りる階段」（この階段そのものを上から見た図）。
 * lo・up = 立てる階と上の階。fromUpper = b が上の階の図の読みから来た
 */
function reshapeCandidates(b: Stair, mate: Stair | null, mateStrong: boolean, riseMm: number, lo: Floor, up: Floor | undefined, fromUpper: boolean): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (stair: Stair, how: string) => {
    const key = `${Math.round(stair.minX)}|${Math.round(stair.minY)}|${Math.round(stair.maxX)}|${Math.round(stair.maxY)}|${stair.kind}|${stair.entry}|${stair.turn ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ stair, how, ...(drawn ? { drawn } : {}) });
  };
  /** いま積んでいる候補が、上の階の図の階段そのものの形か */
  let drawn = false;
  /** 折り返しと読めているのに、範囲の幅が 1 列ぶんしか無い読み（段割りは直階段に落ちている） */
  const demotedU = (b.kind === 'u' || b.kind === 'uOpen') && effectiveStair(b).kind === 'straight';
  /** 範囲 r に b の形を当てる。幅が 2 列ぶんある直階段は、折り返しを先に（幅 1.5m をこえる 1 列の直階段は住宅に無い） */
  const shapes = (r: Rect, why: string) => {
    const same: Stair = { ...b, ...r };
    // 範囲が変わると、奥の列の長さ・上の列の伸びは合わなくなる。段の線の間隔は直階段のときだけ残す
    if (!sameRect(r, b)) {
      delete same.midRun;
      delete same.overrun;
      delete same.flights;
      if (same.kind !== 'straight') delete same.treadPitch;
    }
    if (effectiveStair(same).kind === 'straight' && stairFrame(same).Lt >= 1500) push(foldIntoRect({ ...b, kind: 'straight' }, r, fromUpper), `${why}、幅が 2 列ぶんあるので折り返し階段として`);
    else if (demotedU && !sameRect(r, b) && effectiveStair(same).kind !== 'straight') {
      // 折り返しと読めているのに 1 列ぶんの幅しか無かった読み: 読めていた帯は「昇り始めの列」（上の階の図なら、上がり切る列）。
      // 広げた範囲のどちらの列から昇るかを、その帯で決める（決めないと、もう一方の列 = 隣の部屋の側から昇る階段になることがある）
      const f = foldIntoRect({ ...b, kind: 'straight' }, r, fromUpper);
      same.entry = f.entry;
      if (f.turn) same.turn = f.turn;
    }
    push(same, why);
  };
  const mateShape = () => {
    if (!mate) return;
    // 相手の階の図の読み（範囲も形も）。上の階の図は切断線が無く、階段の全体が描かれる
    if (mateStrong) {
      drawn = true;
      push({ ...mate, id: b.id, goesUp: true, look: b.look ?? mate.look }, `相手の階の図の階段（${STAIR_KIND_LABEL[mate.kind].replace(/（.*$/, '')}・${sizeText(mate)}）の形で`);
      drawn = false;
    }
    if (!sameRect(mate, b)) shapes(rectOf(mate), `範囲を相手の階の図の階段（${sizeText(mate)}）に合わせ`);
  };
  // 同じ範囲のまま、段数だけ割り直す: 図面から読んだ段数（steps）では踏面・蹴上が納まらないが、階高から決めた段数なら納まるとき。
  // 範囲も形も変えないので、いちばん先に見る
  if ((b.look?.steps ?? b.steps) != null) {
    const free: Stair = { ...b, look: b.look ? { ...b.look } : undefined };
    delete free.steps;
    if (free.look) delete free.look.steps;
    const n = effectiveStepCount(riseMm, free);
    if (n !== effectiveStepCount(riseMm, b)) push(free, `範囲はそのまま、段数を階高から ${n} 段に割り直して`);
  }
  // 上の階の「降りる階段」は、この階段そのものの図なので先に。同じ位置に重なる別の階段（中間の階の昇る階段）は、階段の区画のあと
  if (mateStrong) mateShape();
  for (const [f, name] of [
    [lo, `${lo.level}階`],
    [up, up ? `${up.level}階` : ''],
  ] as [Floor | undefined, string][]) {
    const rr = stairRoomRect(f, b);
    if (!rr || sameRect(rr, b)) continue;
    // 区画が階段より小さいときは根拠にならない（区画の読みが欠けている）
    if (rr.maxX - rr.minX < b.maxX - b.minX - 150 || rr.maxY - rr.minY < b.maxY - b.minY - 150) continue;
    shapes(rr, `範囲を${name}の階段の区画（${sizeText(rr)}）に合わせ`);
  }
  if (!mateStrong) mateShape();
  if (mate && !sameRect(mate, b)) {
    const un = union(b, mate);
    if (!sameRect(un, mate) && !sameRect(un, b)) shapes(un, `範囲を上下の階の図を合わせた ${sizeText(un)} に広げ`);
  }
  const ext = extendAlongRun(b, riseMm, lo, up);
  if (ext) shapes(ext, `範囲を、図面の踏面の間隔で段が納まる ${sizeText(ext)} まで奥へ伸ばし`);
  return out;
}

/** 階段の昇り始めがあってよい、人が通り抜ける部屋（リビング階段・ホールの階段）。閉じた小部屋（トイレ・洗面・収納・個室）は入らない */
const OPEN_ROOMS = new Set<Room['type']>(['ldk', 'living', 'dining', 'hall', 'entrance']);

/**
 * 階 lo の部屋を、読み取った階段の範囲 b から見て「階段の場所」（階段の区画と、b の掛かっている部屋）と「隣の部屋」に分ける
 */
function roomsAround(b: Rect, lo: Floor): { own: Room[]; others: Room[] } {
  const samples = [0.5, 0.2, 0.8].flatMap((u) => [0.5, 0.2, 0.8].map((v) => ({ x: b.minX + (b.maxX - b.minX) * u, y: b.minY + (b.maxY - b.minY) * v })));
  const rooms = lo.rooms.filter((r) => r.polygon.length >= 3);
  const own = rooms.filter((r) => r.type === 'stairs' || samples.some((p) => pointInPolygon(p, r.polygon)));
  return { own, others: rooms.filter((r) => !own.includes(r)) };
}

/**
 * 立てた階段 p の高い段が上を渡る、隣の部屋（読み取った階段の範囲の掛かっていない部屋。階段の下のトイレ・収納の角）と、
 * その部屋の中の範囲 rect、そこを渡る段のいちばん低い高さ lowMm（下の階の床から、踏板の上面まで）。
 * 3D は、その部屋の天井を階段の下で下げてふさぐ（scene/building.ts。ふさがないと、部屋の中から踏板と上の階が見える）。
 * 読み取りどおりに立てた階段は、どの部屋も「階段の場所」なので空。閉じた小部屋だけ（LDK・ホールの上を渡る段は、見せる階段）
 */
export function stairOverRooms(p: PlannedStair, lo: Floor, riseMm: number): { room: Room; rect: { minX: number; minY: number; maxX: number; maxY: number }; lowMm: number }[] {
  if (!p.reshaped) return [];
  const { own, others } = roomsAround(p.readRect, lo);
  if (!others.length) return [];
  const riser = riseMm / p.steps;
  const pieces = stairLayout(p.stair, p.steps).pieces;
  const stopped = wallsUnderStair(p, lo, riseMm);
  const out: { room: Room; rect: Rect; lowMm: number }[] = [];
  for (const fp of stairFootprint(p.stair))
    for (const room of others) {
      // LDK・ホールの上を渡る段は、見せる階段（リビング階段）なのでふさがない
      if (OPEN_ROOMS.has(room.type)) continue;
      const xs = room.polygon.map((q) => q.x);
      const ys = room.polygon.map((q) => q.y);
      const r: Rect = { minX: Math.max(fp.minX, Math.min(...xs)), minY: Math.max(fp.minY, Math.min(...ys)), maxX: Math.min(fp.maxX, Math.max(...xs)), maxY: Math.min(fp.maxY, Math.max(...ys)) };
      if (r.maxX - r.minX < 200 || r.maxY - r.minY < 200) continue;
      // 重なりの中の 9 点の過半が、その部屋の中で、階段の場所（階段の区画・読めていた範囲の掛かる部屋）ではないこと
      let hit = 0;
      for (const u of [0.2, 0.5, 0.8])
        for (const v of [0.2, 0.5, 0.8]) {
          const pt = { x: r.minX + (r.maxX - r.minX) * u, y: r.minY + (r.maxY - r.minY) * v };
          if (pointInPolygon(pt, room.polygon) && !own.some((q) => pointInPolygon(pt, q.polygon))) hit++;
        }
      if (hit < 5) continue;
      let lowMm = Infinity;
      for (const q of pieces) if (Math.min(q.maxX, r.maxX) - Math.max(q.minX, r.minX) > 20 && Math.min(q.maxY, r.maxY) - Math.max(q.minY, r.minY) > 20) lowMm = Math.min(lowMm, q.i * riser);
      // その範囲の縁で、段の下で止めた壁（wallsUnderStair）があれば、その壁の天端に合わせる（壁と天井の間にすき間を残さない）
      for (const [w, top] of stopped) {
        const cx = (w.a.x + w.b.x) / 2;
        const cy = (w.a.y + w.b.y) / 2;
        if (cx > r.minX - 100 && cx < r.maxX + 100 && cy > r.minY - 100 && cy < r.maxY + 100) lowMm = Math.min(lowMm, top + riser + 100);
      }
      // 頭の上を渡る段だけ（床から 1.9m 以上）。低い段が入る部屋は、ふさぐ天井にならない
      if (Number.isFinite(lowMm) && lowMm >= 1900) out.push({ room, rect: r, lowMm });
    }
  return out;
}

/**
 * 立てた階段 p の列を横切って立つ間仕切り（階段の下の部屋の壁）と、その壁を止める高さ（下の階の床から mm）。
 * 成り立つ形に直した階段は、読めていた範囲の外で、隣の部屋の壁の上を渡ることがある。壁を天井まで立てると、踏板を突き抜けて列をふさぐ。
 * 頭の上を渡る段（床から 1.9m 以上）の下の壁だけを、段の下（そこを渡るいちばん低い段の、1 段と 100 下 = 下がり天井と同じ高さ）で止める。
 *  - 階段の範囲の内側にある壁だけ（外まわりの壁・折り返しの真ん中の壁は、そのまま）
 *  - 列の昇る向きと直交する壁だけ（列に沿う壁は、列の脇の壁）
 *  - 低い段の所に立つ壁は、そのまま（読み取りのどちらかが違う。3D では決められない）
 * 読み取りどおりに立てた階段は空（壁も読み取りどおり）
 */
export function wallsUnderStair(p: PlannedStair, lo: Floor, riseMm: number): Map<Wall, number> {
  const out = new Map<Wall, number>();
  if (!p.reshaped || p.stair.tilt) return out;
  const riser = riseMm / p.steps;
  const treads = stairLayout(p.stair, p.steps).pieces.filter((q) => q.kind === 'tread');
  const foot = stairFootprint(p.stair);
  for (const w of lo.walls) {
    if (w.exterior || w.arc || w.topMm != null) continue;
    const alongX = Math.abs(w.a.y - w.b.y) < 1;
    if (!alongX && Math.abs(w.a.x - w.b.x) >= 1) continue;
    const h = w.thickness / 2;
    const r: Rect = alongX ? { minX: Math.min(w.a.x, w.b.x), maxX: Math.max(w.a.x, w.b.x), minY: w.a.y - h, maxY: w.a.y + h } : { minX: w.a.x - h, maxX: w.a.x + h, minY: Math.min(w.a.y, w.b.y), maxY: Math.max(w.a.y, w.b.y) };
    // 壁の芯が、階段の範囲の縁から厚さの半分 ＋ 30 より内側を、200 以上通ること
    const inside = foot.some((f) => {
      const m = h + 30;
      const len = alongX ? Math.min(r.maxX, f.maxX - m) - Math.max(r.minX, f.minX + m) : Math.min(r.maxY, f.maxY - m) - Math.max(r.minY, f.minY + m);
      const c = alongX ? w.a.y : w.a.x;
      return len >= 200 && (alongX ? c > f.minY + m && c < f.maxY - m : c > f.minX + m && c < f.maxX - m);
    });
    if (!inside) continue;
    let low = Infinity;
    let blocked = false;
    for (const q of treads) {
      const ox = Math.min(q.maxX, r.maxX) - Math.max(q.minX, r.minX);
      const oy = Math.min(q.maxY, r.maxY) - Math.max(q.minY, r.minY);
      if (ox <= 0 || oy <= 0) continue;
      // 昇る向きと直交する壁で、列の幅の 200 以上をふさぐもの
      const runX = Math.abs(q.dir.x) > 0.5;
      if (runX === alongX || (runX ? oy : ox) < 200) continue;
      blocked = true;
      low = Math.min(low, q.i * riser);
    }
    if (blocked && low >= 1900) out.set(w, low - riser - 100);
  }
  return out;
}

/**
 * 直した形 c の低い段（床から 1.9m 未満 = 下を人が通れず、壁や物と当たる高さの段・踊り場）が、
 * 読み取った階段 b の掛かっていない別の部屋へ入り込まないか。
 * 階段の区画の外接の四角・上の階の図の範囲は、下の階では隣の部屋（階段の下のトイレ・収納）に掛かることがある。
 * 高い段がその上を渡るのはふつうの納まりだが、昇り口や踊り場が隣の部屋の中に来る形は採らない。
 * 読み取った範囲の中・階段の区画・どの部屋でもない所は、階段があってよい（`__NO_STAIR_PLAN_ROOM_CHECK` で見ない）。
 * openOk = 上の階の図に描かれた階段そのものの形: 昇り始めが LDK・ホール・玄関に入っていてよい（リビング階段。下の階の図では、
 * 昇り始めの列が LDK の区画に入って読めていることがある）。閉じた小部屋に入る形は、これも採らない
 */
function lowPartClear(c: Stair, b: Rect, riseMm: number, lo: Floor, openOk = false): boolean {
  if ((globalThis as { __NO_STAIR_PLAN_ROOM_CHECK?: boolean }).__NO_STAIR_PLAN_ROOM_CHECK) return true;
  const steps = effectiveStepCount(riseMm, c);
  const riser = riseMm / steps;
  const { own, others: all } = roomsAround(b, lo);
  const others = openOk ? all.filter((r) => !OPEN_ROOMS.has(r.type)) : all;
  if (!others.length) return true;
  for (const p of stairLayout(c, steps).pieces) {
    if (p.i * riser >= 1900) continue;
    const pt = { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 };
    if (pt.x >= b.minX && pt.x <= b.maxX && pt.y >= b.minY && pt.y <= b.maxY) continue;
    if (own.some((r) => pointInPolygon(pt, r.polygon))) continue;
    if (others.some((r) => pointInPolygon(pt, r.polygon))) return false;
  }
  return true;
}

/**
 * 3D で立てる階段の計画を作る。モデルは書き換えない
 */
export function planStairs(model: BuildingModel): StairPlan {
  const floors = model.floors;
  const stairs: PlannedStair[] = [];
  const notes: StairPlanNote[] = [];
  for (let i = 0; i + 1 < floors.length; i++) {
    const lo = floors[i];
    const up = floors[i + 1];
    const rise = up.elevation - lo.elevation;
    if (!(rise > 500)) continue;
    const bottom = i === 0;
    const top = i + 1 === floors.length - 1;
    // 下の階の図から: 昇る階段。最下階の「降りる階段」は行き先の階が無いので、昇る階段として扱う（同じ位置に昇る階段があれば、そちらだけ）
    // 途中の高さの床に着く・途中の床から出る階段は、図の段のとおりに立てる（上下階の突き合わせ・成り立つ形への直しはしない）
    const mids = lo.stairs.filter((s) => s.goesUp && isMidStair(s));
    for (const s of mids) {
      const span = stairSpan(s, lo, rise);
      const d = stairDims(s, span.to - span.from);
      stairs.push({ level: lo.level, stair: s, source: s, sourceLevel: lo.level, steps: d.steps, tread: d.tread, riser: d.riser, reshaped: false, readRect: rectOf(s), span });
    }
    const ups = lo.stairs.filter((s) => s.goesUp && !mids.includes(s));
    const lows: { s: Stair; flipped: boolean }[] = ups.map((s) => ({ s, flipped: false }));
    const downs: { s: Stair; flipped: boolean }[] = up.stairs.filter((s) => !s.goesUp && !isMidStair(s)).map((s) => ({ s, flipped: false }));
    // 行き先の階の無い階段（最下階の「降りる階段」・最上階の「昇る階段」）を、この 2 つの階をつなぐ階段に読み替えるのは、根拠があるときだけ:
    //  (1) 相手の階の同じ位置が階段の場所（階段・階段の区画。上の階なら吹抜も）
    //  (2) この 2 つの階をつなぐ階段が、ほかに 1 本も無い（その階へ行けない家は無い）。候補が 2 本以上なら、範囲の広い 1 本だけ
    // 根拠の無いもの（ロフト・屋上への固定階段、床下・半地下へ降りる階段のことがある）は立てず、そのことを知らせる
    const noEvidence = (globalThis as { __NO_STAIR_FLIP_EVIDENCE?: boolean }).__NO_STAIR_FLIP_EVIDENCE === true;
    const linked = lows.length + downs.length + mids.length > 0;
    const flipLow = bottom ? lo.stairs.filter((s) => !s.goesUp && !ups.some((q) => overlap(q, s) >= 0.2)) : [];
    const flipTop = top ? up.stairs.filter((s) => s.goesUp && !downs.some((q) => overlap(q.s, s) >= 0.2)) : [];
    const lowOk = (s: Stair) => noEvidence || up.stairs.some((q) => overlap(q, s) >= 0.2) || stairSpaceShare(up, s, true) >= 0.5;
    const topOk = (s: Stair) => noEvidence || lo.stairs.some((q) => overlap(q, s) >= 0.2) || stairSpaceShare(lo, s, false) >= 0.5;
    const sure = new Set<Stair>([...flipLow.filter(lowOk), ...flipTop.filter(topOk)]);
    if (!linked && !sure.size) {
      // ほかに階段が無い: いちばん広い 1 本を、この 2 つの階をつなぐ階段とする
      const only = [...flipLow, ...flipTop].sort((a, b) => area(b) - area(a))[0];
      if (only) sure.add(only);
    }
    for (const s of flipLow) {
      if (sure.has(s)) lows.push({ s: { ...s, goesUp: true }, flipped: true });
      else
        notes.push({
          level: lo.level,
          stairId: s.id,
          sourceLevel: lo.level,
          code: 'not-built',
          title: `${lo.level}階の「降りる階段」: 3D には立てていません（降りた先の階がありません）`,
          reason: `${lo.level}階がいちばん下の階で、真上の${up.level}階の同じ位置に、階段・階段の区画・吹抜が読めていません。${up.level}階へ昇る階段とは決められないので、立てていません（床下・半地下へ降りる階段なら、このままで構いません）。`,
          advice: `${up.level}階へ昇る階段なら、方眼の「階段」で「昇る階段」に直してください（直すと 3D に立ちます）。`,
        });
    }
    for (const s of flipTop) {
      if (sure.has(s)) downs.push({ s, flipped: true });
      else
        notes.push({
          level: up.level,
          stairId: s.id,
          sourceLevel: up.level,
          code: 'not-built',
          title: `${up.level}階の「昇る階段」: 3D には立てていません（昇った先の階がありません）`,
          reason: `${up.level}階がいちばん上の階で、真下の${lo.level}階の同じ位置に、階段・階段の区画が読めていません。${lo.level}階から上がってくる階段とは決められないので、立てていません（ロフト・屋上へ昇る階段なら、このままで構いません。下の階の床に穴もあけません）。`,
          advice: `${lo.level}階から上がってくる階段なら、方眼の「階段」で「降りる階段」に直してください（直すと 3D に立ちます）。`,
        });
    }

    const todo: { b: Stair; source: Stair; sourceLevel: number; mate: Stair | null; mateStrong: boolean; fromUpper: boolean; flipped: boolean }[] = [];
    for (const L of lows) {
      // 相手: 上の階の同じ位置の階段（向きは問わない。中間の階は、下から来た階段と上へ行く階段を 1 つで持つことがある）
      let mate: Stair | null = null;
      let best = 0.2;
      for (const u of up.stairs) {
        const ov = overlap(L.s, u);
        if (ov >= best) {
          best = ov;
          mate = u;
        }
      }
      // 図の段だけでは上の階に届かず、上の階の図にも着く所が無い短い階段は、引き伸ばして立てない（core/shortStair.ts）
      if (!mate && !L.flipped && stopsShort(L.s, rise, up, lows.some((o) => o !== L && downs.some((d) => overlap(o.s, d.s) >= 0.2)))) {
        const n = drawnSteps(L.s);
        notes.push({
          level: lo.level,
          stairId: L.s.id,
          sourceLevel: lo.level,
          code: 'not-built',
          title: `${lo.level}階の短い階段: 3D には立てていません（図の段では${up.level}階に届きません）`,
          reason: `${n ? `図の段は ${n} 段で、` : '線の間隔が段の奥行（180mm 以上）に足りず、'}${up.level}階の図の同じ位置にも階段がありません。小上がり・台へ上がる段か、床の線を段と読んだものと見ています。`,
          advice: `${up.level}階へ昇る階段なら、方眼の「階段」で段数か範囲を直してください（直すと 3D に立ちます）。`,
        });
        continue;
      }
      // 相手は、降りる階段なら昇る向きに直してから比べる。昇る階段（中間の階・最上階の読み違い）は、範囲だけを使う
      const mateUp = mate ? (!mate.goesUp ? lowerStairFromUpper(mate) : ({ ...L.s, ...rectOf(mate), flights: undefined } as Stair)) : null;
      todo.push({ b: L.s, source: L.s, sourceLevel: lo.level, mate: mateUp, mateStrong: !!mate && !mate.goesUp, fromUpper: false, flipped: L.flipped });
    }
    for (const U of downs) {
      if (lows.some((L) => overlap(L.s, U.s) >= 0.2)) continue;
      // 下の階の同じ位置の階段（降りる階段 = もう 1 つ下の階から上がってきた階段）があれば、範囲の手がかりにする
      const under = lo.stairs.find((q) => overlap(q, U.s) >= 0.2) ?? null;
      const b = U.flipped ? ({ ...U.s, goesUp: true } as Stair) : lowerStairFromUpper(U.s);
      todo.push({ b, source: U.s, sourceLevel: up.level, mate: under ? ({ ...b, ...rectOf(under), flights: undefined } as Stair) : null, mateStrong: false, fromUpper: true, flipped: U.flipped });
    }

    for (const t of todo) {
      const label = `${lo.level}階から${up.level}階への階段`;
      const fix = '方眼の「階段」で、範囲・形・昇り口を図面と見比べて直してください（直すと 3D も図面どおりになります）。';
      let built: Stair | null = t.b;
      const d0 = stairDims(t.b, rise);
      const feasible = stairFeasible(t.b, rise);
      // 「折り返し・かね折れ」と読めているのに、範囲の幅が 1 列ぶんしか無い（段割りは直階段に落ちる）: 範囲の読みが欠けている
      const demoted = t.b.kind !== 'straight' && effectiveStair(t.b).kind === 'straight';
      // 上の階の図の「降りる階段」が、下の階の読みを含む広い範囲を示しているのに、下の読みは踏面が浅い（210 未満 = 木造チェックの「足を載せる奥行が浅い」）:
      // 下の階の図は切断線から先を描かないので、読めた範囲が階段の一部だけのことがある。上の階の図は階段の全体を描く。
      // 上の階の図の形ならふつうの寸法になるときは、その形で立てる（上の階の階段室の一部がただの床になり、図面より急な階段になっていた）
      const mate = t.mate;
      const upperWider =
        feasible && !demoted && !t.b.flights && d0.tread >= 180 && d0.tread < 210 && t.mateStrong && !!mate && !sameRect(mate, t.b) && mate.minX <= t.b.minX + 60 && mate.minY <= t.b.minY + 60 && mate.maxX >= t.b.maxX - 60 && mate.maxY >= t.b.maxY - 60 && !(globalThis as { __NO_STAIR_UPPER_DRAWING?: boolean }).__NO_STAIR_UPPER_DRAWING;
      if (!feasible || demoted || d0.tread < 180 || upperWider) {
        const cands: Candidate[] =
          upperWider && mate
            ? [{ drawn: true, stair: { ...mate, id: t.b.id, goesUp: true, look: t.b.look ?? mate.look }, how: `${up.level}階の図の階段（${STAIR_KIND_LABEL[mate.kind].replace(/（.*$/, '')}・${sizeText(mate)}。下の階の読みを含む広い範囲）の形で` }].filter((c) => stairDims(c.stair, rise).tread >= d0.tread + 15)
            : reshapeCandidates(t.b, t.mate, t.mateStrong, rise, lo, up, t.fromUpper);
        // 成り立っている読みは、ふつうの寸法になる候補があるときだけ直す。成り立たない読みは、成り立つ候補なら採る
        const clear = cands.filter((c) => lowPartClear(c.stair, t.b, rise, lo, c.drawn));
        for (const c of clear) c.upperRooms = upperRoomsCut(c.stair, t.b, up);
        // 上の階の部屋の床に開口があく形（広げた先が、上の階では居室・収納）は、あとまわし:
        // 成り立っている読み（急なだけ）は、その形には直さない。成り立たない読みは、ふつうの寸法になる形がほかに無いときだけ採り、そのことを知らせに書く
        // （下の階の階段の区画は「階段はそこまで続く」と言い、上の階の図は「そこは部屋」と言っている。どちらかの読みが違う）
        const clean = clear.filter((c) => !c.upperRooms?.length);
        const pick =
          clean.find((c) => stairPlausible(c.stair, rise)) ??
          (feasible ? null : (clear.find((c) => stairPlausible(c.stair, rise)) ?? clean.find((c) => stairFeasible(c.stair, rise)) ?? clear.find((c) => stairFeasible(c.stair, rise)) ?? null));
        const kindName = STAIR_KIND_LABEL[effectiveStair(t.b).kind].replace(/（.*$/, '');
        const why = feasible
          ? `読み取った範囲 ${sizeText(t.b)}（${kindName}）に ${d0.steps} 段を割ると、踏面 ${Math.round(d0.tread)} mm・蹴上 ${Math.round(d0.riser)} mm の急な階段になります${demoted ? `（図面の読みは${STAIR_KIND_LABEL[t.b.kind].replace(/（.*$/, '')}ですが、幅が 1 列ぶんしかありません）` : ''}`
          : `読み取った範囲 ${sizeText(t.b)}（${kindName}）に ${d0.steps} 段を割ると、踏面 ${Math.round(d0.tread)} mm・蹴上 ${Math.round(d0.riser)} mm で、階段として成り立ちません`;
        if (pick) {
          built = pick.stair;
          const d1 = stairDims(built, rise);
          notes.push({
            level: lo.level,
            stairId: t.source.id,
            sourceLevel: t.sourceLevel,
            code: 'reshaped',
            title: `${label}: 3D は、成り立つ形に直して立てています（${STAIR_KIND_LABEL[effectiveStair(built).kind].replace(/（.*$/, '')}・${sizeText(built)}・${d1.steps} 段・踏面 ${Math.round(d1.tread)} mm）`,
            reason:
              `${why}。${pick.how}立てました（図面の読み取りは変えていません）。` +
              (pick.upperRooms?.length ? `広げた先は、${up.level}階の図では「${pick.upperRooms.join('」「')}」と読めています。3D では、そこの床に階段の開口があいています（階段の吹抜なら、${up.level}階の区画の読み取りが違います）。` : ''),
            advice: fix,
          });
        } else if (!feasible) {
          built = null;
          notes.push({
            level: lo.level,
            stairId: t.source.id,
            sourceLevel: t.sourceLevel,
            code: 'not-built',
            title: `${label}: 3D に階段を立てていません（読み取った範囲では段が納まりません）`,
            reason: `${why}。相手の階の図・階段の区画からも、成り立つ形が決められませんでした。`,
            advice: fix,
          });
        }
      }
      if (!built) continue;
      if (t.fromUpper)
        notes.push({
          level: lo.level,
          stairId: t.source.id,
          sourceLevel: t.sourceLevel,
          code: 'from-upper',
          title: `${label}: ${lo.level}階の図に階段が読めていないので、${up.level}階の図の階段から立てています`,
          reason: t.flipped
            ? `${up.level}階の階段は「昇る階段」と読めていますが、その上の階がありません。下の階から上がってくる階段として、同じ範囲に立てました。`
            : `${up.level}階の「降りる階段」の真下に、${lo.level}階から昇る階段を立てました（昇り口の向きは、降り口から決めています）。`,
          advice: `${lo.level}階の` + fix,
        });
      else if (t.flipped)
        notes.push({
          level: lo.level,
          stairId: t.source.id,
          sourceLevel: t.sourceLevel,
          code: 'direction',
          title: `${label}: 「降りる階段」と読めていますが、下の階が無いので、昇る階段として立てています`,
          reason: `${lo.level}階がいちばん下の階です。`,
          advice: fix,
        });
      const d = stairDims(built, rise);
      stairs.push({ level: lo.level, stair: { ...built, goesUp: true }, source: t.source, sourceLevel: t.sourceLevel, steps: d.steps, tread: d.tread, riser: d.riser, reshaped: built !== t.b, readRect: rectOf(t.b) });
    }
  }
  return { stairs, notes };
}

/** 立てる階（下の階）ごとの、3D で立てる階段 */
export function plannedStairsOn(plan: StairPlan, level: number): PlannedStair[] {
  return plan.stairs.filter((p) => p.level === level);
}
