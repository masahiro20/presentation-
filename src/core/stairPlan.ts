/**
 * 3D で立てる階段の計画: モデルの階段（階ごとの図から読んだ、昇る階段・降りる階段）から、
 * 「どの階とどの階を、どんな形の階段 1 本でつなぐか」を決める。3D の階段・上の階の床の開口・社内向けのお知らせが、同じ計画を見る。
 *
 * 読み取りの結果は、上下の階の組がそろっていないことがある（下の階にだけある・上の階にだけある・昇る／降りるが食い違う）。
 * 以前の 3D は「上の階のある、昇る階段」だけを立てていたので、そろっていない家は、どちらの階にも階段が立たず、
 * 上の階の階段室はただの床になっていた。ここでは、ある情報から必ず 1 本の階段として立てる:
 *  1. 下の階の昇る階段は、そのまま立てる（上の階に相手が無くても）
 *  2. 上の階にしか無い降りる階段は、下の階から昇る階段に直して立てる（降り口から降りていく向きで持っているので、向きを直す）
 *  3. 最上階の「昇る階段」・最下階の「降りる階段」は、行き先の階が無い = 昇る／降りるの読み違いとして、ある階どうしをつなぐ
 *
 * 踏面・蹴上が建築として成り立たない読み取り（踏面 150 未満・蹴上 230 超。水平 1m で 1 階分を昇るはしご）は、そのままの形では立てない。
 * 根拠のある順に、成り立つ形を探す: 相手の階の図の範囲 → 上下を合わせた範囲 → 階段室の区画 → 図面の踏面の間隔から要る長さまで奥へ伸ばす。
 * どれも成り立たなければ立てない。モデル（図面の読み取り）は書き換えない: 3D の形だけを直し、どう直したかを社内向けに知らせる。
 */
import type { BuildingModel, Floor, Stair } from './types';
import { pointInPolygon, polygonArea } from './geometry';
import { STAIR_KIND_LABEL, effectiveStair, effectiveStepCount, lFlightWidth, stairFrame, stairLayout, stairTreadDepth, wrapFlights } from './stairs';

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
   * reshaped = 成り立つ形に直して立てた／not-built = 成り立つ形が無く、立てていない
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
  return e.kind === 'straight' ? long <= 4600 : e.kind === 'uOpen' ? long <= 4600 : long <= 2780;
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

/** 点が、階段の続きがあってよい所か（その階か上の階の「階段」の区画、または上の階の吹抜の中） */
function inStairSpace(lo: Floor, up: Floor | undefined, p: { x: number; y: number }): boolean {
  if (lo.rooms.some((r) => r.type === 'stairs' && pointInPolygon(p, r.polygon))) return true;
  return !!up && up.rooms.some((r) => (r.type === 'stairs' || r.type === 'void') && pointInPolygon(p, r.polygon));
}

/**
 * 図面の踏面の間隔（treadPitch）と段数から、要る奥行まで、昇り口の反対の側へ範囲を伸ばした四角。
 * 下の階の図は切断線（床から 1.4m ほど）より先を描かないので、読み取った範囲が短いことがある。
 * 伸ばす先が、階段の区画か上の階の吹抜の中にあるときだけ（部屋の中へは伸ばさない）。伸ばせなければ null
 */
function extendAlongRun(s: Stair, riseMm: number, lo: Floor, up: Floor | undefined): Rect | null {
  const e = effectiveStair(s);
  if (e.kind !== 'straight' && e.kind !== 'u') return null;
  const pitch = s.treadPitch != null && s.treadPitch >= 180 && s.treadPitch <= 300 ? s.treadPitch : 228;
  const fixed = s.look?.steps ?? s.steps;
  const n = fixed && fixed >= 6 && fixed <= 30 ? fixed : Math.max(Math.ceil(riseMm / RISER_MAX), Math.round(riseMm / 200));
  const { Ls, Lt } = stairFrame(e);
  // 要る奥行: 直階段 = 踏面 (n − 1) 枚、折り返し = 踊り場（列の幅）＋ 長いほうの列の踏面
  const need = e.kind === 'straight' ? (n - 1) * pitch : Lt / 2 + Math.ceil((n - 1) / 2) * pitch;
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

interface Candidate {
  stair: Stair;
  /** 社内向けの説明（どの根拠で、どう直したか） */
  how: string;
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
    out.push({ stair, how });
  };
  /** 折り返しと読めているのに、範囲の幅が 1 列ぶんしか無い読み（段割りは直階段に落ちている） */
  const demotedU = (b.kind === 'u' || b.kind === 'uOpen') && effectiveStair(b).kind === 'straight';
  /** 範囲 r に b の形を当てる。幅が 2 列ぶんある直階段は、折り返しを先に（幅 1.5m をこえる 1 列の直階段は住宅に無い） */
  const shapes = (r: Rect, why: string) => {
    const same: Stair = { ...b, ...r };
    // 範囲が変わると、奥の列の長さ・上の列の伸びは合わなくなる。段の線の間隔は直階段のときだけ残す
    if (!sameRect(r, b)) {
      delete same.midRun;
      delete same.overrun;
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
    if (mateStrong) push({ ...mate, id: b.id, goesUp: true, look: b.look ?? mate.look }, `相手の階の図の階段（${STAIR_KIND_LABEL[mate.kind].replace(/（.*$/, '')}・${sizeText(mate)}）の形で`);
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

/**
 * 直した形 c の低い段（床から 1.9m 未満 = 下を人が通れず、壁や物と当たる高さの段・踊り場）が、
 * 読み取った階段 b の掛かっていない別の部屋へ入り込まないか。
 * 階段の区画の外接の四角・上の階の図の範囲は、下の階では隣の部屋（階段の下のトイレ・収納）に掛かることがある。
 * 高い段がその上を渡るのはふつうの納まりだが、昇り口や踊り場が隣の部屋の中に来る形は採らない。
 * 読み取った範囲の中・階段の区画・どの部屋でもない所は、階段があってよい（`__NO_STAIR_PLAN_ROOM_CHECK` で見ない）
 */
function lowPartClear(c: Stair, b: Rect, riseMm: number, lo: Floor): boolean {
  if ((globalThis as { __NO_STAIR_PLAN_ROOM_CHECK?: boolean }).__NO_STAIR_PLAN_ROOM_CHECK) return true;
  const steps = effectiveStepCount(riseMm, c);
  const riser = riseMm / steps;
  const samples = [0.5, 0.2, 0.8].flatMap((u) => [0.5, 0.2, 0.8].map((v) => ({ x: b.minX + (b.maxX - b.minX) * u, y: b.minY + (b.maxY - b.minY) * v })));
  const rooms = lo.rooms.filter((r) => r.polygon.length >= 3);
  const own = rooms.filter((r) => r.type === 'stairs' || samples.some((p) => pointInPolygon(p, r.polygon)));
  const others = rooms.filter((r) => !own.includes(r));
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
    const ups = lo.stairs.filter((s) => s.goesUp);
    const lows: { s: Stair; flipped: boolean }[] = ups.map((s) => ({ s, flipped: false }));
    if (bottom) for (const s of lo.stairs) if (!s.goesUp && !ups.some((q) => overlap(q, s) >= 0.2)) lows.push({ s: { ...s, goesUp: true }, flipped: true });
    // 上の階の図から: 降りる階段。最上階の「昇る階段」は行き先の階が無いので、下から上がってくる階段として扱う
    const downs: { s: Stair; flipped: boolean }[] = up.stairs.filter((s) => !s.goesUp).map((s) => ({ s, flipped: false }));
    if (top) for (const s of up.stairs) if (s.goesUp && !downs.some((q) => overlap(q.s, s) >= 0.2)) downs.push({ s, flipped: true });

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
      // 相手は、降りる階段なら昇る向きに直してから比べる。昇る階段（中間の階・最上階の読み違い）は、範囲だけを使う
      const mateUp = mate ? (!mate.goesUp ? lowerStairFromUpper(mate) : ({ ...L.s, ...rectOf(mate) } as Stair)) : null;
      todo.push({ b: L.s, source: L.s, sourceLevel: lo.level, mate: mateUp, mateStrong: !!mate && !mate.goesUp, fromUpper: false, flipped: L.flipped });
    }
    for (const U of downs) {
      if (lows.some((L) => overlap(L.s, U.s) >= 0.2)) continue;
      // 下の階の同じ位置の階段（降りる階段 = もう 1 つ下の階から上がってきた階段）があれば、範囲の手がかりにする
      const under = lo.stairs.find((q) => overlap(q, U.s) >= 0.2) ?? null;
      const b = U.flipped ? ({ ...U.s, goesUp: true } as Stair) : lowerStairFromUpper(U.s);
      todo.push({ b, source: U.s, sourceLevel: up.level, mate: under ? ({ ...b, ...rectOf(under) } as Stair) : null, mateStrong: false, fromUpper: true, flipped: U.flipped });
    }

    for (const t of todo) {
      const label = `${lo.level}階から${up.level}階への階段`;
      const fix = '方眼の「階段」で、範囲・形・昇り口を図面と見比べて直してください（直すと 3D も図面どおりになります）。';
      let built: Stair | null = t.b;
      const d0 = stairDims(t.b, rise);
      const feasible = stairFeasible(t.b, rise);
      // 「折り返し・かね折れ」と読めているのに、範囲の幅が 1 列ぶんしか無い（段割りは直階段に落ちる）: 範囲の読みが欠けている
      const demoted = t.b.kind !== 'straight' && effectiveStair(t.b).kind === 'straight';
      if (!feasible || demoted || d0.tread < 180) {
        const cands = reshapeCandidates(t.b, t.mate, t.mateStrong, rise, lo, up, t.fromUpper);
        // 成り立っている読みは、ふつうの寸法になる候補があるときだけ直す。成り立たない読みは、成り立つ候補なら採る
        const clear = cands.filter((c) => lowPartClear(c.stair, t.b, rise, lo));
        const pick = clear.find((c) => stairPlausible(c.stair, rise)) ?? (feasible ? null : (clear.find((c) => stairFeasible(c.stair, rise)) ?? null));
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
            reason: `${why}。${pick.how}立てました（図面の読み取りは変えていません）。`,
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
      stairs.push({ level: lo.level, stair: { ...built, goesUp: true }, source: t.source, sourceLevel: t.sourceLevel, steps: d.steps, tread: d.tread, riser: d.riser, reshaped: built !== t.b });
    }
  }
  return { stairs, notes };
}

/** 立てる階（下の階）ごとの、3D で立てる階段 */
export function plannedStairsOn(plan: StairPlan, level: number): PlannedStair[] {
  return plan.stairs.filter((p) => p.level === level);
}
