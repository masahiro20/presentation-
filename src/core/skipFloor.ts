/**
 * 人が入れるスキップフロア（部屋の床が、階と階の途中の高さにある）。
 *
 * 部屋は今までどおり階の図の中の 1 室のまま（面積・見積の数え方も同じ）で、床の高さだけを Floor.midLevels（hand）に持つ。
 *  - 高さは、いつも「下の階の床から mm」。階高を変えても変わらない。部屋の floorOffset（階の床からの段差）は、ここから入れる（syncSkipFloors）
 *  - 部屋がどちらの階の図にあるか（in）で、床の下が違う: 下の階の図の部屋は床の下をふさいだ台、上の階の図の部屋は下の階の部屋の上に渡した板
 *  - 段は、縁の上の位置だけを持つ。上り下りの高さは両側の床から、段数は蹴上から決める（推定）
 *
 * 図面から読んだ途中のホール（階段の途中の床）は core/midLevels.ts のまま。
 * 切り替え: globalThis.__NO_SKIP_FLOOR（途中の高さに置かず、段も手すりも作らない）
 */
import type { BuildingModel, Floor, MidLevel, MidStep, Opening, Room, Stair, Vec2, Wall } from './types';
import { isHabitable, roomFloorOffsetMm, OUTDOOR_TYPES } from './types';
import { interiorPoint, pointInPolygon, polygonArea } from './geometry';
import { MID_FLOOR_THICK, midBox, midLevelsOf, midOffset, stairSpan } from './midLevels';
import { effectiveStepCount, stairFootprint, stairLayout } from './stairs';

type M = Pick<BuildingModel, 'floors'>;
export type Rect = { minX: number; minY: number; maxX: number; maxY: number };
type Run = [number, number];

const off = () => !!(globalThis as { __NO_SKIP_FLOOR?: boolean }).__NO_SKIP_FLOOR;

/** この高さ以上の落差がある縁に、手すりを自動で付ける（mm。社内で確認する目安の値） */
export const SKIP_GUARD_MIN = 600;
/** 段の蹴上の目安と、住宅の階段の蹴上の上限（mm。建築基準法施行令 23 条: 住宅の階段は 23cm 以下） */
const RISER_AIM = 200;
const RISER_MAX = 230;
const TREAD = 250;
const STEP_W = 900;

export interface SkipDeck {
  /** 高さを測る階（下の階）と、すぐ上の階 */
  lo: Floor;
  up?: Floor;
  /** 部屋のある図の階（lo か up） */
  g: Floor;
  m: MidLevel;
  room: Room;
  /** lo の床からの高さ・上の階の床の高さ（mm） */
  h: number;
  rise: number;
}

const upOf = (model: M, lo: Floor): Floor | undefined => model.floors.find((x) => x.level === lo.level + 1);
const riseOf = (lo: Floor, up?: Floor) => (up ? up.elevation - lo.elevation : lo.height);
/** 室内の床のある部屋か（吹抜・屋外・外構を除く） */
const hasFloor = (r: Room) => r.type !== 'void' && !OUTDOOR_TYPES.includes(r.type);

/** その階の床を基準に入れた、人の入れたスキップフロア */
export const handMids = (f: Pick<Floor, 'midLevels'> | undefined): MidLevel[] => (f?.midLevels ?? []).filter((m) => m.hand);

/** 家じゅうのスキップフロア（部屋と結び付いたものだけ） */
export function skipDecks(model: M): SkipDeck[] {
  if (off() || !model.floors.some((f) => f.midLevels?.some((m) => m.hand))) return [];
  return model.floors.flatMap((lo) => {
    const up = upOf(model, lo);
    return handMids(lo).flatMap((m): SkipDeck[] => {
      const g = m.in === 'up' ? up : lo;
      const room = m.at && g?.rooms.find((r) => pointInPolygon(m.at!, r.polygon));
      return g && room && hasFloor(room) ? [{ lo, up, g, m, room, h: m.offsetMm, rise: riseOf(lo, up) }] : [];
    });
  });
}

/** その部屋がスキップフロアなら、その床 */
export const deckOfRoom = (decks: SkipDeck[], room: Pick<Room, 'id'> | null | undefined, f: Floor): SkipDeck | undefined => (room ? decks.find((d) => d.room.id === room.id && d.g.level === f.level) : undefined);

const storey = (level: number) => (level < 1 ? `B${1 - level}` : `${level}`);
/** 「1FL+1,400」 */
export const skipLabel = (d: Pick<SkipDeck, 'lo' | 'h'>): string => `${storey(d.lo.level)}FL${d.h >= 0 ? '+' : '−'}${Math.abs(Math.round(d.h)).toLocaleString('ja-JP')}`;

/** 部屋の床の高さの文字: スキップフロアは「1FL+1,400」、ほかの段差は「FL+400」 */
export function floorOffsetText(decks: SkipDeck[], f: Floor, r: Room): string {
  const d = deckOfRoom(decks, r, f);
  if (d) return skipLabel(d);
  return r.floorOffset ? `FL${r.floorOffset > 0 ? '+' : '−'}${Math.abs(r.floorOffset)}` : '';
}

// ---------------------------------------------------------------------------
// 部屋との結び付き
// ---------------------------------------------------------------------------

/**
 * 人の入れた床と部屋をそろえる: 部屋の段差（floorOffset）を高さから入れ直し、形と名前を部屋に合わせる。
 * 部屋の側で段差を変えられていたら高さをそちらに合わせ、部屋が無くなった・段差が無くなった床は外す。
 * 階高・部屋を変えたあとに呼ぶ（何度呼んでも同じ）
 */
export function syncSkipFloors(model: M): void {
  if (!model.floors.some((f) => f.midLevels?.some((m) => m.hand))) return;
  const taken = new Set<Room>();
  for (const lo of model.floors) {
    const up = upOf(model, lo);
    const rise = riseOf(lo, up);
    for (const m of handMids(lo)) {
      const g = m.in === 'up' ? up : lo;
      const room = m.at && g?.rooms.find((r) => pointInPolygon(m.at!, r.polygon));
      const drop = () => {
        lo.midLevels = lo.midLevels!.filter((x) => x !== m);
        if (!lo.midLevels.length) delete lo.midLevels;
      };
      if (!room || !hasFloor(room) || taken.has(room)) {
        if (room && !taken.has(room) && room.floorOffset === m.applied) delete room.floorOffset;
        drop();
        continue;
      }
      const base = m.in === 'up' ? rise : 0;
      if (m.applied != null && (room.floorOffset ?? 0) !== m.applied) {
        if (!room.floorOffset) {
          drop();
          continue;
        }
        m.offsetMm = base + room.floorOffset;
      }
      const want = Math.round(m.offsetMm - base);
      if (!want) {
        delete room.floorOffset;
        drop();
        continue;
      }
      taken.add(room);
      room.floorOffset = want;
      m.applied = want;
      m.polygon = room.polygon.map((p) => ({ ...p }));
      m.name = room.name;
    }
  }
}

/** 部屋をスキップフロアにする（すでになっていれば高さを変える）。h = 下の階（lo）の床から mm */
export function setSkipFloor(model: M, g: Floor, room: Room, side: 'lo' | 'up', h: number): MidLevel | null {
  const lo = side === 'lo' ? g : model.floors.find((x) => x.level === g.level - 1);
  if (!lo || !hasFloor(room)) return null;
  const old = model.floors.flatMap((f) => handMids(f).filter((m) => (m.in === 'up' ? upOf(model, f) : f) === g && m.at && pointInPolygon(m.at, room.polygon)).map((m) => ({ f, m })))[0];
  if (old && old.f !== lo) {
    old.f.midLevels = old.f.midLevels!.filter((x) => x !== old.m);
    if (!old.f.midLevels.length) delete old.f.midLevels;
  }
  let m = old?.f === lo ? old.m : undefined;
  if (!m) {
    let k = 1;
    while (lo.midLevels?.some((x) => x.id === `F${lo.level}-M${k}`)) k++;
    const at = pointInPolygon(room.labelPos, room.polygon) ? room.labelPos : interiorPoint(room.polygon);
    m = { id: `F${lo.level}-M${k}`, polygon: room.polygon, offsetMm: h, hand: true, in: side, at: { ...at } };
    lo.midLevels = [...(lo.midLevels ?? []), m];
  }
  m.offsetMm = Math.round(h);
  delete m.applied;
  syncSkipFloors(model);
  return lo.midLevels?.includes(m) ? m : null;
}

/** スキップフロアをやめて、部屋の床を階の高さに戻す（切り出した範囲を元の部屋に戻すのは joinCut） */
export function removeSkipFloor(model: M, m: MidLevel): void {
  const lo = model.floors.find((f) => f.midLevels?.includes(m));
  if (!lo) return;
  const g = m.in === 'up' ? upOf(model, lo) : lo;
  const room = m.at && g?.rooms.find((r) => pointInPolygon(m.at!, r.polygon));
  if (room) delete room.floorOffset;
  lo.midLevels = lo.midLevels!.filter((x) => x !== m);
  if (!lo.midLevels.length) delete lo.midLevels;
}

// ---------------------------------------------------------------------------
// 範囲の切り出し（縦横の辺だけの部屋）
// ---------------------------------------------------------------------------

/** 縦横の升目に分けて、ok の升をつないだ外形。1 つの輪にならなければ null */
function traceCells(polys: Vec2[][], extra: Rect[], ok: (p: Vec2) => boolean): Vec2[] | null {
  const uniq = (v: number[]) => [...new Set(v.map((x) => Math.round(x)))].sort((a, b) => a - b);
  const xs = uniq([...polys.flat().map((p) => p.x), ...extra.flatMap((r) => [r.minX, r.maxX])]);
  const ys = uniq([...polys.flat().map((p) => p.y), ...extra.flatMap((r) => [r.minY, r.maxY])]);
  const on = (i: number, j: number) => i >= 0 && j >= 0 && i + 1 < xs.length && j + 1 < ys.length && ok({ x: (xs[i] + xs[i + 1]) / 2, y: (ys[j] + ys[j + 1]) / 2 });
  const next = new Map<string, Vec2[]>();
  const add = (a: Vec2, b: Vec2) => next.set(`${a.x},${a.y}`, [...(next.get(`${a.x},${a.y}`) ?? []), b]);
  let n = 0;
  for (let i = 0; i + 1 < xs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++) {
      if (!on(i, j)) continue;
      const [x0, x1, y0, y1] = [xs[i], xs[i + 1], ys[j], ys[j + 1]];
      if (!on(i, j - 1)) add({ x: x0, y: y0 }, { x: x1, y: y0 }), n++;
      if (!on(i + 1, j)) add({ x: x1, y: y0 }, { x: x1, y: y1 }), n++;
      if (!on(i, j + 1)) add({ x: x1, y: y1 }, { x: x0, y: y1 }), n++;
      if (!on(i - 1, j)) add({ x: x0, y: y1 }, { x: x0, y: y0 }), n++;
    }
  if (!n || [...next.values()].some((v) => v.length > 1)) return null;
  const start = [...next.values()][0][0];
  const out: Vec2[] = [];
  let p = start;
  do {
    out.push(p);
    p = next.get(`${p.x},${p.y}`)![0];
  } while (p !== start && out.length <= n);
  if (out.length !== n) return null;
  return out.filter((q, i) => {
    const [a, b] = [out[(i + n - 1) % n], out[(i + 1) % n]];
    return !((a.x === q.x && q.x === b.x) || (a.y === q.y && q.y === b.y));
  });
}

const square = (poly: Vec2[]) => poly.every((a, i) => { const b = poly[(i + 1) % poly.length]; return Math.abs(a.x - b.x) < 2 || Math.abs(a.y - b.y) < 2; });

/** 部屋の形を、範囲の中と残りに分ける。端は壁（部屋の辺）に 300 以内なら合わせる。どちらかが 1 つの形にならない・小さすぎるなら null */
export function cutPolygon(poly: Vec2[], want: Rect): { piece: Vec2[]; rest: Vec2[]; rect: Rect } | null {
  if (!square(poly)) return null;
  const snap = (v: number, all: number[]) => { const c = all.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)); return Math.round(Math.abs(c - v) <= 300 ? c : v); };
  const [px, py] = [poly.map((p) => p.x), poly.map((p) => p.y)];
  const rect = { minX: snap(want.minX, px), maxX: snap(want.maxX, px), minY: snap(want.minY, py), maxY: snap(want.maxY, py) };
  const inR = (p: Vec2) => p.x > rect.minX && p.x < rect.maxX && p.y > rect.minY && p.y < rect.maxY;
  const piece = traceCells([poly], [rect], (p) => inR(p) && pointInPolygon(p, poly));
  const rest = traceCells([poly], [rect], (p) => !inR(p) && pointInPolygon(p, poly));
  if (!piece || !rest || Math.abs(polygonArea(piece)) < 0.5e6 || Math.abs(polygonArea(rest)) < 0.5e6) return null;
  return { piece, rest, rect };
}

const inRect = (r: Rect, p: Vec2) => p.x > r.minX && p.x < r.maxX && p.y > r.minY && p.y < r.maxY;

/** 切り出した区画を、階の部屋に作る（方眼・作り直しが使う）。host の部屋は残りの形になる */
export function cutRoom(f: Pick<Floor, 'level' | 'rooms'>, host: Room, want: Rect): Room | null {
  const c = cutPolygon(host.polygon, want);
  if (!c) return null;
  let k = f.rooms.length + 1;
  while (f.rooms.some((r) => r.id === `F${f.level}-R${k}`)) k++;
  const area = (p: Vec2[]) => Math.round(Math.abs(polygonArea(p)) / 1e4) / 100;
  host.polygon = c.rest;
  host.area = area(c.rest);
  delete host.labeledTatami;
  if (!pointInPolygon(host.labelPos, c.rest) || inRect(c.rect, host.labelPos)) host.labelPos = middleOf(c.rest);
  const piece: Room = { id: `F${f.level}-R${k}`, name: 'スキップフロア', type: 'hall', polygon: c.piece, area: area(c.piece), labelPos: middleOf(c.piece), cut: c.rect };
  f.rooms.push(piece);
  return piece;
}

/** 部屋の真ん中（部屋の中でなければ、中の 1 点） */
export const middleOf = (poly: Vec2[]): Vec2 => {
  const b = midBox(poly);
  const c = { x: Math.round((b.minX + b.maxX) / 2), y: Math.round((b.minY + b.maxY) / 2) };
  if (pointInPolygon(c, poly)) return c;
  const q = interiorPoint(poly);
  return { x: Math.round(q.x), y: Math.round(q.y) };
};

/** 切り出した区画を、壁の無い辺で接している部屋に戻す。戻す先が無ければ null（区画のまま残す） */
export function joinCut(f: Pick<Floor, 'rooms' | 'walls' | 'openings'>, piece: Room): Room | null {
  if (!piece.cut) return null;
  const cands = f.rooms
    .filter((r) => r !== piece && !OUTDOOR_TYPES.includes(r.type) && square(r.polygon))
    .map((r) => ({ r, len: openShare(f, piece.polygon, r) }))
    .filter((c) => c.len > 200)
    .sort((a, b) => b.len - a.len);
  for (const { r } of cands) {
    const u = traceCells([r.polygon, piece.polygon], [], (p) => pointInPolygon(p, r.polygon) || pointInPolygon(p, piece.polygon));
    if (!u) continue;
    r.polygon = u;
    r.area = Math.round(Math.abs(polygonArea(u)) / 1e4) / 100;
    f.rooms.splice(f.rooms.indexOf(piece), 1);
    return r;
  }
  return null;
}

/** 部屋の縁のうち、壁が無くて隣の部屋 r に接している長さ (mm) */
function openShare(f: Pick<Floor, 'walls' | 'rooms'>, poly: Vec2[], r: Room): number {
  let n = 0;
  for (const e of edgesOf(poly)) {
    const walls = wallRuns(f as Floor, e);
    for (let t = 25; t < e.L; t += 50) if (!within(walls, t) && pointInPolygon(e.at(t, 100), r.polygon)) n += 50;
  }
  return n;
}

// ---------------------------------------------------------------------------
// 縁: 壁・両側の床の高さ
// ---------------------------------------------------------------------------

interface Edge {
  a: Vec2;
  b: Vec2;
  L: number;
  /** 沿う向き・外向き */
  u: Vec2;
  n: Vec2;
  /** 始点から t、外へ o の点 */
  at: (t: number, o?: number) => Vec2;
}

export function edgesOf(poly: Vec2[]): Edge[] {
  return poly.flatMap((a, i): Edge[] => {
    const b = poly[(i + 1) % poly.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 50) return [];
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    let n = { x: u.y, y: -u.x };
    if (pointInPolygon({ x: (a.x + b.x) / 2 + n.x * 20, y: (a.y + b.y) / 2 + n.y * 20 }, poly)) n = { x: -n.x, y: -n.y };
    return [{ a, b, L, u, n, at: (t, o = 0) => ({ x: a.x + u.x * t + n.x * o, y: a.y + u.y * t + n.y * o }) }];
  });
}

const within = (runs: Run[], t: number) => runs.some(([p, q]) => t > p && t < q);
const minus = (runs: Run[], cut: Run[]): Run[] => cut.reduce<Run[]>((acc, [c0, c1]) => acc.flatMap(([a, b]): Run[] => (c1 <= a || c0 >= b ? [[a, b]] : [...(c0 > a ? [[a, c0] as Run] : []), ...(c1 < b ? [[c1, b] as Run] : [])])), runs);

/** 縁に沿う壁。t0〜t1 は縁の始点から */
function edgeWalls(f: Pick<Floor, 'walls'>, e: Edge): { w: Wall; t0: number; t1: number; flip: boolean }[] {
  const away = (p: Vec2) => Math.abs((p.y - e.a.y) * e.u.x - (p.x - e.a.x) * e.u.y);
  const along = (p: Vec2) => (p.x - e.a.x) * e.u.x + (p.y - e.a.y) * e.u.y;
  return f.walls
    .filter((w) => !w.arc && away(w.a) < 130 && away(w.b) < 130)
    .map((w) => ({ w, a: along(w.a), b: along(w.b) }))
    .map(({ w, a, b }) => ({ w, t0: Math.min(a, b), t1: Math.max(a, b), flip: a > b }))
    .filter((r) => Math.min(r.t1, e.L) - Math.max(r.t0, 0) > 50);
}

/** 縁に沿う壁のうち、通れる口（戸・開口）の範囲 */
function edgeDoors(f: Pick<Floor, 'walls' | 'openings'>, e: Edge): { o: Opening; w: Wall; t0: number; t1: number }[] {
  return edgeWalls(f, e).flatMap(({ w, t0, t1, flip }) =>
    f.openings
      .filter((o) => o.wallId === w.id && (o.kind === 'door' || o.kind === 'sliding' || o.kind === 'open'))
      .map((o) => ({ o, w, t0: flip ? t1 - o.t1 : t0 + o.t0, t1: flip ? t1 - o.t0 : t0 + o.t1 }))
      .filter((d) => d.t0 > -60 && d.t1 < e.L + 60),
  );
}

/** 縁をふさぐ壁の区間（扉の無い開口の所は開いているものとして抜く） */
function wallRuns(f: Pick<Floor, 'walls' | 'openings'>, e: Edge): Run[] {
  const walls = edgeWalls(f, e).filter((r) => r.w.topMm == null).map((r): Run => [Math.max(0, r.t0), Math.min(e.L, r.t1)]);
  const open = f.openings ? edgeDoors(f, e).filter((d) => d.o.kind === 'open').map((d): Run => [d.t0, d.t1]) : [];
  return minus(walls, open);
}

/**
 * 上の階の図の部屋（渡した床）の縁で、床より上に立つ下の階の壁の区間。
 * 上の階の図で壁が無く、すぐ外が吹抜の所は、下の階の壁は床で止まり、その上は開いている（3D の壁の頭と同じ決まり）
 */
function lowerRuns(d: SkipDeck, e: Edge): Run[] {
  const runs = wallRuns(d.lo, e);
  if (d.m.in !== 'up' || !d.up || !runs.length) return runs;
  const above = wallRuns(d.up, e);
  const open: Run[] = [];
  for (let t = 0; t < e.L; t += 50) if (!within(above, t + 25) && openSide(d.up, e.at(t + 25, 180))) open.push([t, t + 50]);
  return minus(runs, open);
}
/** 上の階の図で吹抜の所か */
export const openSide = (up: Pick<Floor, 'rooms'> | undefined, p: Vec2): boolean => up?.rooms.find((r) => pointInPolygon(p, r.polygon))?.type === 'void';

/** ある点の床の高さ（lo の床から mm）。下の階の床・上の階の床・途中の床 */
interface Surface {
  y: number;
  kind: 'lo' | 'up' | 'mid';
  deck?: SkipDeck;
}
export function surfacesAt(decks: SkipDeck[], lo: Floor, up: Floor | undefined, p: Vec2): Surface[] {
  const rise = riseOf(lo, up);
  const out: Surface[] = [];
  for (const [f, base, kind] of [[lo, 0, 'lo'], [up, rise, 'up']] as [Floor | undefined, number, 'lo' | 'up'][]) {
    const r = f?.rooms.find((q) => pointInPolygon(p, q.polygon));
    if (!f || !r || !hasFloor(r) || (kind === 'up' && r.type === 'stairs')) continue;
    const deck = deckOfRoom(decks, r, f);
    out.push(deck ? { y: deck.lo === lo ? deck.h : base + roomFloorOffsetMm(r), kind: 'mid', deck } : { y: base + roomFloorOffsetMm(r), kind });
  }
  for (const m of midLevelsOf(lo)) if (pointInPolygon(p, m.polygon)) out.push({ y: midOffset(m, rise), kind: 'mid' });
  return out.sort((a, b) => a.y - b.y);
}

// ---------------------------------------------------------------------------
// 段
// ---------------------------------------------------------------------------

/** 高低差 (mm) から、段の数（蹴上の数）。蹴上 200 を目安に 230 以下 */
export function risersFor(diff: number): number {
  const n = Math.max(1, Math.round(diff / RISER_AIM));
  return diff / n > RISER_MAX ? n + 1 : n;
}

/** 置いた段 1 組 */
export interface PlacedStep {
  step: MidStep;
  /** 低い側・高い側の床（lo の床から mm） */
  from: number;
  to: number;
  risers: number;
  /** 蹴上 (mm) */
  riser: number;
  width: number;
  /** 昇る向き（単位ベクトル） */
  dir: Vec2;
  /** 踏板（低い方から。top = lo の床から mm）。いちばん上の段は床そのもの */
  treads: { rect: Rect; top: number }[];
  /** 段の全体の範囲（踏板の無い 1 段だけのときは、手前 300） */
  rect: Rect;
}

const spanRect = (a: Vec2, b: Vec2): Rect => ({ minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
const near = (v: number, y: number) => Math.abs(v - y) < 60;

/** 縁の上の点から段を組む。低い側に床が無い・高低差が無いなら null */
function placeStep(decks: SkipDeck[], d: SkipDeck, step: MidStep): PlacedStep | null {
  let best: { e: Edge; t: number; gap: number } | null = null;
  for (const e of edgesOf(d.room.polygon)) {
    const t = Math.max(0, Math.min(e.L, (step.x - e.a.x) * e.u.x + (step.y - e.a.y) * e.u.y));
    const q = e.at(t);
    const gap = Math.hypot(q.x - step.x, q.y - step.y);
    if (!best || gap < best.gap - 1) best = { e, t, gap };
  }
  if (!best || best.gap > 400) return null;
  const { e } = best;
  const width = Math.min(step.width ?? STEP_W, e.L);
  const t = Math.max(width / 2, Math.min(e.L - width / 2, best.t));
  const other = surfacesAt(decks, d.lo, d.up, e.at(t, 250)).filter((s) => !near(s.y, d.h));
  const to = step.up ? other.find((s) => s.y > d.h)?.y : d.h;
  const from = step.up ? d.h : other.filter((s) => s.y < d.h).slice(-1)[0]?.y;
  if (to == null || from == null) return null;
  const sgn = step.up ? -1 : 1; // 段は低い側: 昇り口なら床の内側、降り口なら外側
  const g = d.g.walls.length ? edgeWalls(d.g, e).find((r) => r.t0 < t && r.t1 > t) : undefined;
  const wall = g ? g.w.thickness / 2 : 0;
  const risers = risersFor(to - from);
  const riser = (to - from) / risers;
  const treads = Array.from({ length: risers - 1 }, (_, i) => {
    const k = risers - 1 - i; // 縁から数えて何枚目か（1 = いちばん上の踏板）
    return { rect: spanRect(e.at(t - width / 2, sgn * (wall + (k - 1) * TREAD)), e.at(t + width / 2, sgn * (wall + k * TREAD))), top: from + riser * (i + 1) };
  });
  const run = Math.max(300, (risers - 1) * TREAD);
  const c = e.at(t);
  return {
    step: { ...step, x: Math.round(c.x), y: Math.round(c.y) },
    from,
    to,
    risers,
    riser,
    width,
    dir: { x: -sgn * e.n.x, y: -sgn * e.n.y },
    treads,
    rect: spanRect(e.at(t - width / 2, 0), e.at(t + width / 2, sgn * (wall + run))),
  };
}

const overlap = (a: Rect, b: Rect) => Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > 30 && Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > 30;

/** 段を置ける場所の候補（良い順）。up = 高い側へ昇る段、false = この床へ昇ってくる段 */
export function stepSpots(model: M, decks: SkipDeck[], d: SkipDeck, up: boolean): MidStep[] {
  const res: { s: MidStep; score: number }[] = [];
  const stairs = [...d.lo.stairs.filter((s) => s.goesUp), ...(d.up?.stairs ?? [])].flatMap((s) => stairFootprint(s));
  for (const e of edgesOf(d.room.polygon)) {
    // 下の階の図の部屋の縁は下の階の壁、上の階の図の部屋の縁は上の階の壁（下の階の側へ降りるなら、下の階の壁も）
    const runs = [...wallRuns(d.g, e), ...(d.g === d.up && !up ? lowerRuns(d, e) : [])];
    const doors = edgeDoors(d.g, e);
    const open = minus([[0, e.L]], runs);
    const tries: { t: number; w: number; door: boolean }[] = doors.filter((q) => q.o.kind !== 'open').map((q) => ({ t: (q.t0 + q.t1) / 2, w: Math.max(700, Math.min(STEP_W, q.t1 - q.t0)), door: true }));
    for (const [p, q] of open) {
      if (q - p < 600) continue;
      const w = q - p <= 1200 ? q - p : STEP_W;
      tries.push({ t: p + w / 2, w, door: false });
      if (q - p > w + 300) tries.push({ t: q - w / 2, w, door: false });
      if (q - p > 3 * w) tries.push({ t: (p + q) / 2, w, door: false });
    }
    for (const { t, w, door } of tries) {
      const c = e.at(t);
      const s: MidStep = { x: Math.round(c.x), y: Math.round(c.y), up, width: Math.round(w) };
      const pl = placeStep(decks, d, s);
      if (!pl) continue;
      const foot = up ? d.g : pl.from > d.rise - 100 ? d.up! : d.lo;
      // 段の範囲が、低い側の床の上に収まり、壁・階段に当たらない
      const inset = { minX: pl.rect.minX + 80, maxX: pl.rect.maxX - 80, minY: pl.rect.minY + 80, maxY: pl.rect.maxY - 80 };
      const corners = [{ x: inset.minX, y: inset.minY }, { x: inset.maxX, y: inset.minY }, { x: inset.minX, y: inset.maxY }, { x: inset.maxX, y: inset.maxY }];
      const onFloor = corners.every((p) => surfacesAt(decks, d.lo, d.up, p).some((q) => near(q.y, pl.from)));
      const hitsWall = foot.walls.some((q) => overlap(inset, { minX: Math.min(q.a.x, q.b.x) - q.thickness / 2, maxX: Math.max(q.a.x, q.b.x) + q.thickness / 2, minY: Math.min(q.a.y, q.b.y) - q.thickness / 2, maxY: Math.max(q.a.y, q.b.y) + q.thickness / 2 }));
      const hitsStair = stairs.some((r) => overlap(pl.rect, r));
      if (!onFloor || hitsWall || hitsStair) continue;
      res.push({ s, score: pl.to - pl.from + (door ? 300 : 0) - Math.min(e.L, 3000) / 10 });
    }
  }
  return res.sort((a, b) => a.score - b.score).map((r) => r.s);
}

/** 自動で置く段: 部屋のある階の床へ 1 組。上の階の図の部屋で、隣により低いスキップフロアがあれば、そこからも 1 組（2 つ続く形） */
function autoSteps(model: M, decks: SkipDeck[], d: SkipDeck): MidStep[] {
  const inUp = d.m.in === 'up';
  const down = stepSpots(model, decks, d, false);
  const ups = inUp ? stepSpots(model, decks, d, true) : [];
  const out: MidStep[] = ups.slice(0, 1);
  const fromDeck = down.find((s) => {
    const p = placeStep(decks, d, s);
    return p && decks.some((q) => q !== d && near(q.h, p.from) && q.lo === d.lo && q.h < d.h);
  });
  if (fromDeck) out.push(fromDeck);
  else if (!out.length || !inUp) out.push(...down.slice(0, 1));
  return out;
}

/** スキップフロアの段（人が置いたもの。無ければ自動） */
export function skipSteps(model: M, decks: SkipDeck[], d: SkipDeck): PlacedStep[] {
  return (d.m.steps ?? autoSteps(model, decks, d)).map((s) => placeStep(decks, d, s)).filter((s): s is PlacedStep => !!s);
}

/** 床の高さが違うのに段の無い戸（スキップフロアの縁の戸・開口） */
export function doorsWithoutStep(model: M, decks: SkipDeck[], d: SkipDeck): { x: number; y: number; gap: number; up: boolean; width: number; other: string }[] {
  const all = decks.filter((q) => q.lo === d.lo || q.g === d.g).flatMap((q) => skipSteps(model, decks, q));
  return edgesOf(d.room.polygon).flatMap((e) =>
    edgeDoors(d.g, e).flatMap(({ t0, t1 }) => {
      const c = e.at((t0 + t1) / 2);
      if (all.some((s) => Math.hypot(s.step.x - c.x, s.step.y - c.y) < s.width / 2 + 150)) return [];
      const out = surfacesAt(decks, d.lo, d.up, e.at((t0 + t1) / 2, 250));
      if (!out.length || out.some((s) => near(s.y, d.h))) return [];
      // 戸のある図の階の床（無ければ、いちばん近い床）
      const own = out.find((s) => s.kind === (d.m.in === 'up' ? 'up' : 'lo') || s.deck?.g === d.g) ?? out.sort((a, b) => Math.abs(a.y - d.h) - Math.abs(b.y - d.h))[0];
      const r = d.g.rooms.find((q) => pointInPolygon(e.at((t0 + t1) / 2, 250), q.polygon));
      return [{ x: Math.round(c.x), y: Math.round(c.y), gap: Math.abs(own.y - d.h), up: own.y > d.h, width: Math.round(Math.max(700, Math.min(STEP_W, t1 - t0))), other: r?.name ?? '床' }];
    }),
  );
}

/** 外の壁の窓・戸が 3D で付く高さの、階の図からの差 (mm)。窓は室内の床に合わせる（下げるのは上の階の床まで）。外へ出る戸は、床を下げても動かさない */
export function exteriorLift(o: Pick<Opening, 'kind' | 'sill'>, roomOffset: number): number {
  if (o.kind === 'entrance' || o.kind === 'shutter') return 0;
  return roomOffset >= 0 ? roomOffset : o.kind === 'window' ? Math.max(roomOffset, -o.sill) : 0;
}

/** 3D で付く高さに直した、その階の開口（明るさ・見え方・点検が使う）。スキップフロアの無い階はそのまま */
export function skipOpenings(decks: SkipDeck[], f: Floor): Opening[] {
  const mine = decks.filter((d) => d.g.level === f.level);
  if (!mine.length) return f.openings;
  return f.openings.map((o) => {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w?.exterior) return o;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (o.t0 + o.t1) / 2;
    const e = w.thickness / 2 + 80;
    const d = mine.find((q) => [e, -e].some((k) => pointInPolygon({ x: w.a.x + u.x * t - u.y * k, y: w.a.y + u.y * t + u.x * k }, q.room.polygon)));
    const lift = d ? exteriorLift(o, d.room.floorOffset ?? 0) : 0;
    return lift ? { ...o, sill: o.sill + lift, height: Math.max(300, Math.min(o.height, f.ceilingHeight - lift - o.sill - 30)) } : o;
  });
}

/** 家具を置くときの家: スキップフロアの段を、その足元の階の階段と同じに避ける。スキップフロアが無ければそのまま */
export function withStepBlocks<T extends M>(model: T): T {
  const decks = skipDecks(model);
  if (!decks.length) return model;
  const add = new Map<number, Stair[]>();
  decks.forEach((d) =>
    skipSteps(model, decks, d).forEach((s, i) => {
      const c = { x: (s.rect.minX + s.rect.maxX) / 2, y: (s.rect.minY + s.rect.maxY) / 2 };
      const on = surfacesAt(decks, d.lo, d.up, c).find((q) => near(q.y, s.from));
      const level = on?.deck?.g.level ?? (on?.kind === 'up' ? d.up!.level : d.lo.level);
      const st: Stair = { id: `skip-${d.m.id}-${i}`, ...s.rect, kind: 'straight', entry: s.dir.x > 0.5 ? 'w' : s.dir.x < -0.5 ? 'e' : s.dir.y > 0.5 ? 'n' : 's', goesUp: false };
      add.set(level, [...(add.get(level) ?? []), st]);
    }),
  );
  // 手すりの際（壁の無い縁）には、棚などを背付けしない
  for (const d of decks)
    skipGuards(model, decks, d)
      .filter((g) => near(g.y, d.h))
      .forEach((g, i) => {
        const b = spanRect(g.a, g.b);
        const st: Stair = { id: `skip-${d.m.id}-g${i}`, minX: b.minX - 150, maxX: b.maxX + 150, minY: b.minY - 150, maxY: b.maxY + 150, kind: 'straight', entry: 'n', goesUp: false };
        add.set(d.g.level, [...(add.get(d.g.level) ?? []), st]);
      });
  return { ...model, floors: model.floors.map((f) => (add.has(f.level) ? { ...f, stairs: [...f.stairs, ...add.get(f.level)!] } : f)) };
}

// ---------------------------------------------------------------------------
// 手すり
// ---------------------------------------------------------------------------

export interface SkipGuard {
  a: Vec2;
  b: Vec2;
  /** 立つ床の高さ（lo の床から mm） */
  y: number;
  /** 落ちる高さ (mm) */
  drop: number;
}

/** 縁の落下防止の要る区間: この床から低い側へ落ちる所（床の内側に立てる）と、上の階の床からこの床へ落ちる所（上の階の側に立てる） */
export function skipGuards(model: M, decks: SkipDeck[], d: SkipDeck, steps = skipSteps(model, decks, d)): SkipGuard[] {
  if (d.m.guard === 'none') return [];
  const mouths = [...steps, ...decks.filter((q) => q !== d && q.lo === d.lo).flatMap((q) => skipSteps(model, decks, q))];
  const res: SkipGuard[] = [];
  for (const e of edgesOf(d.room.polygon)) {
    const low = lowerRuns(d, e);
    const high = d.up ? wallRuns(d.up, e) : [];
    // この床より上に立つ壁: 下の階の壁（天井まで）と、上の階の図の部屋なら、床まで下ろした上の階の壁
    const mine = d.m.in === 'up' ? [...low, ...high] : low;
    const mouth = mouths.flatMap((s): Run[] => {
      const p = { x: s.step.x, y: s.step.y };
      const t = (p.x - e.a.x) * e.u.x + (p.y - e.a.y) * e.u.y;
      return Math.abs((p.x - e.a.x) * e.n.x + (p.y - e.a.y) * e.n.y) < 80 && Math.abs(s.dir.x * e.n.x + s.dir.y * e.n.y) > 0.9 ? [[t - s.width / 2, t + s.width / 2]] : [];
    });
    const flat: { t0: number; t1: number; y: number; drop: number; o: number }[] = [];
    const put = (t0: number, y: number, drop: number, o: number) => {
      const last = flat.filter((q) => q.o === o).slice(-1)[0];
      const t1 = Math.min(e.L, t0 + 50);
      if (last && Math.abs(last.t1 - t0) < 1 && near(last.y, y)) (last.t1 = t1), (last.drop = Math.max(last.drop, drop));
      else flat.push({ t0, t1, y, drop, o });
    };
    for (let t = 0; t < e.L; t += 50) {
      const c = Math.min(e.L, t + 25);
      if (within(mouth, c)) continue;
      const out = surfacesAt(decks, d.lo, d.up, e.at(c, 180));
      if (out.some((s) => Math.abs(s.y - d.h) < 150)) continue;
      const below = out.filter((s) => s.y < d.h).slice(-1)[0];
      if (!within(mine, c) && out.length && d.h - (below?.y ?? 0) >= SKIP_GUARD_MIN) put(t, d.h, d.h - (below?.y ?? 0), -60);
      // 上の階の床の側。この床の真上にも上の階の床が続いているなら、縁ではない
      const above = out.find((s) => s.y > d.h && s.kind === 'up');
      const covered = surfacesAt(decks, d.lo, d.up, e.at(c, -180)).some((s) => s.kind === 'up');
      if (above && !covered && !within(high, c) && above.y - d.h >= SKIP_GUARD_MIN) put(t, above.y, above.y - d.h, 60);
    }
    for (const q of flat) if (q.t1 - q.t0 >= 150) res.push({ a: e.at(q.t0, q.o), b: e.at(q.t1, q.o), y: q.y, drop: q.drop });
  }
  return res;
}

/** 上の階の図の部屋（下の階の部屋の上に渡した床）: 上の階の床に、この範囲の穴があく */
export const skipHoles = (decks: SkipDeck[], f: Floor): SkipDeck[] => decks.filter((d) => d.m.in === 'up' && d.up?.level === f.level && d.h < d.rise);

// ---------------------------------------------------------------------------
// 頭の上の高さ
// ---------------------------------------------------------------------------

/** 居室の天井の高さの下限（mm。建築基準法施行令 21 条） */
export const HABITABLE_CEILING = 2100;
/** 居室でない所・段の上で、頭が当たらないかを確かめてもらう目安（mm。社内で確認する値） */
export const HEAD_ROOM = 2000;

export interface HeadIssue {
  where: 'above' | 'under' | 'steps' | 'stairs';
  room?: Room;
  level: number;
  /** 高さ (mm) */
  head: number;
  rects: Rect[];
  /** 図面から読んだ途中の床の下 */
  read?: boolean;
}

/** 床の上に立ったときの頭の上（lo の床から mm の y0 より上で、いちばん低い天井・床の裏）。吹き抜けていれば、上の階の天井 */
function overAt(decks: SkipDeck[], lo: Floor, up: Floor | undefined, p: Vec2, y0: number): number {
  const rise = riseOf(lo, up);
  let top = Infinity;
  for (const s of surfacesAt(decks, lo, up, p)) if (s.kind === 'mid' && s.y > y0 + 60 && !(s.deck?.m.in === 'lo')) top = Math.min(top, s.y - MID_FLOOR_THICK);
  const r = lo.rooms.find((q) => pointInPolygon(p, q.polygon));
  const ur = up?.rooms.find((q) => pointInPolygon(p, q.polygon));
  const upFloor = ur && hasFloor(ur) && !deckOfRoom(decks, ur, up!) && ur.type !== 'stairs';
  if (y0 < rise - 60) {
    if (!up || upFloor || !ur) top = Math.min(top, r?.ceilingHeight ?? lo.ceilingHeight);
    else top = Math.min(top, rise + (ur.ceilingHeight ?? up.ceilingHeight));
  } else if (up) top = Math.min(top, rise + (ur?.ceilingHeight ?? up.ceilingHeight));
  return top;
}

/** 途中の床（人が入れたもの・図面から読んだもの）の上と下、段と階段の上で、頭の上が足りない所 */
export function headIssues(model: M): HeadIssue[] {
  const decks = skipDecks(model);
  const out: HeadIssue[] = [];
  const need = (r: Room) => (isHabitable(r.type) ? HABITABLE_CEILING : HEAD_ROOM);
  for (const d of decks) {
    const b = midBox(d.room.polygon);
    const above = overAt(decks, d.lo, d.up, d.m.at ?? middleOf(d.room.polygon), d.h) - d.h;
    if (above < need(d.room)) out.push({ where: 'above', room: d.room, level: d.g.level, head: above, rects: [b] });
    if (d.m.in === 'up') underRooms(d.lo, d.room.polygon).forEach((r) => {
      const head = d.h - MID_FLOOR_THICK;
      if (head < need(r)) out.push({ where: 'under', room: r, level: d.lo.level, head, rects: [b] });
    });
    for (const s of skipSteps(model, decks, d)) {
      const heads = [...s.treads, { rect: s.rect, top: s.to }].map((q, i) => {
        const c = i < s.treads.length ? { x: (q.rect.minX + q.rect.maxX) / 2, y: (q.rect.minY + q.rect.maxY) / 2 } : { x: s.step.x + s.dir.x * 200, y: s.step.y + s.dir.y * 200 };
        return overAt(decks, d.lo, d.up, c, q.top) - q.top;
      });
      const head = Math.min(...heads);
      // 床の上の低さと同じ話は、2 回書かない
      if (head < HEAD_ROOM && !(above < need(d.room) && head > above - 30)) out.push({ where: 'steps', room: d.room, level: d.g.level, head, rects: [s.rect] });
    }
  }
  // 図面から読んだ途中の床の下にある部屋
  for (const lo of model.floors) {
    const up = upOf(model, lo);
    const rise = riseOf(lo, up);
    for (const m of midLevelsOf(lo))
      for (const r of underRooms(lo, m.polygon)) {
        const head = midOffset(m, rise) - MID_FLOOR_THICK;
        if (r.type !== 'stairs' && head < need(r)) out.push({ where: 'under', room: r, level: lo.level, head, rects: [midBox(m.polygon)], read: true });
      }
    // 途中の床の下をくぐる階段
    const mids = [...midLevelsOf(lo).map((m) => ({ id: m.id, polygon: m.polygon, y: midOffset(m, rise) })), ...decks.filter((d) => d.lo === lo && d.m.in === 'up').map((d) => ({ id: d.m.id, polygon: d.room.polygon, y: d.h }))];
    for (const s of mids.length ? lo.stairs.filter((q) => q.goesUp && !q.tilt) : []) {
      const { from, to } = stairSpan(s, lo, rise);
      const n = effectiveStepCount(to - from, s);
      let head = Infinity;
      let rect: Rect | null = null;
      for (const p of stairLayout(s, n).pieces) {
        const y = from + ((to - from) * p.i) / n;
        for (const m of mids) {
          const c = { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 };
          const h = m.y - MID_FLOOR_THICK - y;
          if (y < m.y - 60 && pointInPolygon(c, m.polygon) && h < head) (head = h), (rect = { minX: p.minX, minY: p.minY, maxX: p.maxX, maxY: p.maxY });
        }
      }
      if (rect && head < HEAD_ROOM) out.push({ where: 'stairs', level: lo.level, head: Math.max(0, head), rects: [rect] });
    }
  }
  return out;
}

/** 途中の床の下に、0.5㎡ 以上（または部屋の 3 割以上）かかる部屋 */
export function underRooms(lo: Floor, poly: Vec2[]): Room[] {
  const b = midBox(poly);
  const hit = new Map<Room, number>();
  for (let x = b.minX + 100; x < b.maxX; x += 200)
    for (let y = b.minY + 100; y < b.maxY; y += 200) {
      if (!pointInPolygon({ x, y }, poly)) continue;
      const r = lo.rooms.find((q) => pointInPolygon({ x, y }, q.polygon));
      if (r && hasFloor(r)) hit.set(r, (hit.get(r) ?? 0) + 0.04);
    }
  return [...hit].filter(([r, a]) => a >= 0.5 || a >= r.area * 0.3).map(([r]) => r);
}

/** 見積の拾い: 床は部屋として数えてあるので、縁の手すりの長さと、金額に入れない物の数だけ */
export interface SkipTakeoff {
  count: number;
  area: number;
  /** 縁の手すり（m。鉄骨のもの） */
  guard: number;
  /** 縁の腰壁（m） */
  half: number;
  /** 段の組・踏板と蹴上の数の合計 */
  steps: number;
  risers: number;
}
export function skipTakeoff(model: M): SkipTakeoff | null {
  const decks = skipDecks(model);
  if (!decks.length) return null;
  const t: SkipTakeoff = { count: decks.length, area: 0, guard: 0, half: 0, steps: 0, risers: 0 };
  for (const d of decks) {
    const steps = skipSteps(model, decks, d);
    t.area += Math.abs(polygonArea(d.room.polygon)) / 1e6;
    for (const g of skipGuards(model, decks, d, steps)) t[d.m.guard === 'half' ? 'half' : 'guard'] += Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) / 1000;
    t.steps += steps.length;
    t.risers += steps.reduce((s, q) => s + q.risers, 0);
  }
  const r = (v: number, k: number) => Math.round(v * k) / k;
  return { ...t, area: r(t.area, 100), guard: r(t.guard, 10), half: r(t.half, 10) };
}

// ---------------------------------------------------------------------------
// 図面に描く印
// ---------------------------------------------------------------------------

export interface SkipMarks {
  steps: PlacedStep[];
  guards: [Vec2, Vec2][];
  /** 部屋の高さの文字を置く所（部屋のある図） */
  here: SkipDeck[];
  /** 頭の上を渡る床（下の階の図に破線で描く） */
  over: SkipDeck[];
}

/** その階の図に描くもの。スキップフロアの無い家は null */
export function skipMarks(model: M, f: Floor): SkipMarks | null {
  const decks = skipDecks(model);
  const here = decks.filter((d) => d.g.level === f.level);
  const over = decks.filter((d) => d.m.in === 'up' && d.lo.level === f.level);
  if (!here.length && !over.length) return null;
  const steps: PlacedStep[] = [];
  const guards: [Vec2, Vec2][] = [];
  for (const d of here) {
    const s = skipSteps(model, decks, d);
    steps.push(...s);
    guards.push(...skipGuards(model, decks, d, s).map((g): [Vec2, Vec2] => [g.a, g.b]));
  }
  // 下の階の床から昇ってくる段は、下の階の図にも
  for (const d of over) steps.push(...skipSteps(model, decks, d).filter((s) => !s.step.up));
  return { steps, guards, here, over };
}

/** 段の線（踏板の境）と歩行線（昇る向き）。文字は「UP 5段」 */
export function stepLines(s: PlacedStep): { lines: [Vec2, Vec2][]; from: Vec2; to: Vec2; text: string; at: Vec2 } {
  const { rect: r, dir } = s;
  const lines: [Vec2, Vec2][] = s.treads.flatMap(({ rect: q }): [Vec2, Vec2][] => {
    const [a, b, c, d] = [{ x: q.minX, y: q.minY }, { x: q.maxX, y: q.minY }, { x: q.maxX, y: q.maxY }, { x: q.minX, y: q.maxY }];
    return [[a, b], [b, c], [c, d], [d, a]];
  });
  const c = { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 };
  const half = Math.abs(dir.x) > 0.5 ? (r.maxX - r.minX) / 2 : (r.maxY - r.minY) / 2;
  const from = { x: c.x - dir.x * (half - 60), y: c.y - dir.y * (half - 60) };
  const to = { x: c.x + dir.x * half, y: c.y + dir.y * half };
  return { lines, from, to, text: `UP ${s.risers}段`, at: { x: c.x, y: c.y } };
}
