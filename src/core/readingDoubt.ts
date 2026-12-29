/**
 * 読み取りに自信の無い所（部品ごと）: 平面図の上に印で出す「どの部屋・どの戸が怪しいか」。
 *
 * 一覧（core/readingTodo.ts）は家全体の点数の話で、場所の無い指摘や設計の話も並ぶ。こちらは場所が 1 つに決まるものだけを、
 * 正解の分かっている図面 35 件で「印の半分以上が本当に間違っていた」理由に絞って出す（当たりの低い理由は、印が増えて見なくなるので出さない）。
 *
 *  - 人が直した所（読み込んだ直後の控えと違う所）と、「合っている」を押した所（model.confirmed）には出さない
 *  - ここは調べるだけで、モデルは変えない
 *  - 社内の画面だけで使う。お客様に見せる画面・資料・共有リンクからは読み込まない（tests/readingDoubt.test.ts で確かめている）
 */
import type { BuildingModel, Floor, Opening, Room, Vec2, WeakSpot } from './types';
import { interiorPoint, pointInPolygon } from './geometry';
import { DOUBT_PREFIX, floorMove, openingPlace, readFloor, readOpening, shifted, type AsRead } from './asRead';
import { stairCheck } from './stairCheck';
import type { Todo } from './readingTodo';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

export type DoubtRule =
  | 'tatami'
  | 'thin-room'
  | 'guess-name'
  | 'no-name'
  | 'guess-opening'
  | 'double-opening'
  | 'outside-window'
  | 'wet-doors'
  | 'outside-door'
  | 'door-in-room'
  | 'huge-window'
  | 'weak-window'
  | 'huge-door'
  | 'stair'
  | WeakSpot['rule'];

export interface Doubt {
  /** 確認の記録（model.confirmed）のキー。場所で決まるので、作り直しで部屋や壁の id が変わっても同じ所を指す */
  key: string;
  rule: DoubtRule;
  level: number;
  target: { type: 'room' | 'opening' | 'stair' | 'wall'; id: string };
  /** 印を置く所 */
  at: Vec2;
  /** 囲む範囲 */
  rect: Rect;
  /** 何の話か（「2階 洋室」「1階 引戸」） */
  name: string;
  /** 怪しいと思った理由（1 行） */
  reason: string;
  /** 見てほしい順（大きいほど先） */
  weight: number;
}

/** 同じ所とみなす距離（mm）。方眼の作り直しで名札の位置が少し動いても、「合っている」を覚えておく */
const SAME = 600;

const OUTSIDE = ['balcony', 'porch'];
const box = (ps: Vec2[]): Rect => ({ minX: Math.min(...ps.map((p) => p.x)), minY: Math.min(...ps.map((p) => p.y)), maxX: Math.max(...ps.map((p) => p.x)), maxY: Math.max(...ps.map((p) => p.y)) });
const jo = (v: number) => v.toFixed(1);
const OPENING_WORD: Record<Opening['kind'], string> = { window: '窓', door: '開き戸', sliding: '引戸', entrance: '玄関ドア', shutter: 'シャッター', open: '開口' };
const floorWord = (level: number) => (level < 1 ? `地下${1 - level}階` : `${level}階`);

function doubtKey(level: number, rule: DoubtRule, at: Vec2, value = ''): string {
  return `${DOUBT_PREFIX}${level}:${rule}:${Math.round(at.x)},${Math.round(at.y)}${value ? `:${value}` : ''}`;
}

/** 「合っている」を押した所か（同じ階・同じ理由・同じ場所。帖数は、値が変わったらまた出す） */
function isConfirmed(model: BuildingModel, d: Doubt): boolean {
  const [, lv, rule, , value] = d.key.split(':');
  return Object.keys(model.confirmed ?? {}).some((k) => {
    if (!k.startsWith(DOUBT_PREFIX)) return false;
    const p = k.split(':');
    if (p[1] !== lv || p[2] !== rule) return false;
    const [x, y] = (p[3] ?? '').split(',').map(Number);
    return Math.hypot(x - d.at.x, y - d.at.y) <= SAME && Math.abs(Number(p[4] ?? 0) - Number(value ?? 0)) < 0.5;
  });
}

/**
 * 人が直した（読み込んだ直後の控えと違う）窓・戸か。
 * 直していなければ、読み取りの確からしさも返す: 方眼で 1 か所直すと階が作り直され、ほかの戸の確からしさが消える（見ていない印まで消えないように）
 */
function openingRead(read: AsRead | undefined, f: Floor, o: Opening): { touched: boolean; conf?: number } {
  const base = read?.floors.find((x) => x.level === f.level);
  const now = readOpening(f, o);
  if (!base || !now) return { touched: false, conf: o.confidence };
  const b = base.openings.find((x) => x[0] === now[0] && x[5] === now[5] && Math.hypot(x[1] - now[1], x[2] - now[2]) <= 60 && Math.abs(x[3] - now[3]) <= 60);
  return b ? { touched: false, conf: b[6] } : { touched: true };
}
/** 人が名前を直した部屋か。直していなければ、まわりの部屋から付けた名前かも返す（同じく作り直しで消える） */
function nameRead(read: AsRead | undefined, f: Floor, r: Room): { touched: boolean; inferred: boolean } {
  const base = read?.floors.find((x) => x.level === f.level);
  const was = base ? base.rooms.filter((b) => pointInPolygon({ x: b[3], y: b[4] }, r.polygon)) : [];
  const same = was.filter((b) => b[0] === r.name);
  if (same.length) return { touched: false, inferred: same.every((b) => !!b[9]) };
  const redrawn = base?.rebuilt?.some((b) => b[0] === r.name && pointInPolygon({ x: b[3], y: b[4] }, r.polygon));
  return { touched: was.length > 0 && !redrawn, inferred: !!r.inferred };
}

/** 控え。上下階の重ね位置を直して階ごと動かしていたら、控えも同じだけ動かす（動かしただけの戸を、直した戸とみなさない） */
function alignedRead(model: BuildingModel): AsRead | undefined {
  const read = model.report?.asRead;
  if (!read) return undefined;
  return {
    v: 1,
    floors: read.floors.map((b) => {
      const f = model.floors.find((x) => x.level === b.level);
      const mv = f ? floorMove(b, readFloor(model, f)) : { dx: 0, dy: 0 };
      return shifted(b, mv.dx, mv.dy);
    }),
  };
}

/** 怪しい所（重い順。「合っている」を押した所・人が直した所は除く） */
export function readingDoubts(model: BuildingModel): Doubt[] {
  const read = alignedRead(model);
  const out: Doubt[] = [];
  for (const f of model.floors) {
    const push = (rule: DoubtRule, target: Doubt['target'], at: Vec2, rect: Rect, name: string, reason: string, weight: number, value = '') => out.push({ key: doubtKey(f.level, rule, at, value), rule, level: f.level, target, at, rect, name: `${floorWord(f.level)} ${name}`, reason, weight });
    roomDoubts(f, read, push);
    openingDoubts(f, read, push);
    weakSpotDoubts(f, read, push);
  }
  stairDoubts(model, out);
  const open = out.filter((d) => !isConfirmed(model, d));
  // 同じ物の印は 1 つ（重い理由を残す）
  open.sort((a, b) => b.weight - a.weight || a.level - b.level);
  const seen = new Set<string>();
  return open.filter((d) => {
    const k = `${d.level}:${d.target.type}:${d.target.id}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

/** 読み取りの時に控えた、根拠の弱い所（parser/weakSpots.ts。スイッチが切なら空）。直された・無くなった窓や戸のものは出さない */
function weakSpotDoubts(f: Floor, read: AsRead | undefined, push: Push) {
  for (const s of f.weakSpots ?? []) {
    const near = (p: Vec2) => Math.hypot(p.x - s.at.x, p.y - s.at.y);
    let target: Doubt['target'];
    let name = f.rooms.find((r) => pointInPolygon(s.at, r.polygon))?.name ?? '';
    if (s.target?.type === 'opening') {
      const o = f.openings.map((q) => ({ q, p: openingPlace(f, q) })).filter((x) => x.p && near(x.p.c) < 300).sort((a, b) => near(a.p!.c) - near(b.p!.c))[0];
      if (!o || openingRead(read, f, o.q).touched) continue;
      target = { type: 'opening', id: o.q.id };
      name = OPENING_WORD[o.q.kind];
    } else if (s.target?.type === 'wall') {
      if (!f.walls.some((w) => w.id === s.target!.id)) continue;
      target = { type: 'wall', id: s.target.id };
      name = '壁';
    } else {
      const r = f.rooms.find((q) => q.id === s.target?.id) ?? f.rooms.find((q) => pointInPolygon(s.at, q.polygon));
      if (!r) continue;
      // 境・設備の印は部屋そのものの印とは別の話なので、理由を付けて分ける
      target = { type: 'room', id: `${r.id}#${s.rule}${s.rule === 'bare-border' ? `:${Math.round(s.at.x)},${Math.round(s.at.y)}` : ''}` };
      name = r.name;
    }
    const R = 300;
    push(s.rule, target, s.at, { minX: s.at.x - R, minY: s.at.y - R, maxX: s.at.x + R, maxY: s.at.y + R }, name, s.reason, s.rule === 'bare-border' ? 45 : 60);
  }
}

type Push = (rule: DoubtRule, target: Doubt['target'], at: Vec2, rect: Rect, name: string, reason: string, weight: number, value?: string) => void;

function roomDoubts(f: Floor, read: AsRead | undefined, push: Push) {
  for (const r of f.rooms) {
    if (r.type === 'porch' || r.type === 'stairs' || r.polygon.length < 3) continue;
    const b = box(r.polygon);
    const at = pointInPolygon(r.labelPos, r.polygon) ? r.labelPos : interiorPoint(r.polygon);
    const add = (rule: DoubtRule, reason: string, weight: number, value = '') => push(rule, { type: 'room', id: r.id }, at, b, r.name, reason, weight, value);
    const t = r.area / 1.62;
    // 書いてある帖数が、中で仕切った隣の部屋の分まで含んでいる（根拠の弱い所を控える読み方のときだけ見る）
    const whole = !!f.weakSpots && !!r.labeledTatami && f.rooms.some((q) => q !== r && Math.abs((r.area + q.area) / 1.62 - r.labeledTatami!) < r.labeledTatami! * 0.03 && q.polygon.some((p) => r.polygon.some((k) => Math.hypot(p.x - k.x, p.y - k.y) < 100)));
    // 図面の帖数と大きく違う（1 割 5 分以上。小さな差は一覧の「帖数」で見る）
    if (!whole && r.labeledTatami && Math.abs(t - r.labeledTatami) > Math.max(0.8, r.labeledTatami * 0.15)) add('tatami', `図面の帖数 ${jo(r.labeledTatami)} に対して、読みは ${jo(t)} です`, 90 + Math.min(9, Math.abs(t - r.labeledTatami)), jo(t));
    const short = Math.min(b.maxX - b.minX, b.maxY - b.minY);
    // 人が入る部屋なのに、いちばん広い所でも半間に足りない（配管・ダクトの場所は狭いのが普通）
    if (short < 850 && !['closet', 'storage', 'void', 'balcony'].includes(r.type) && !/^(PS|DS|MB|EPS|SK)/i.test(r.name.normalize('NFKC').trim())) add('thin-room', `幅が ${(short / 1000).toFixed(2)} m しかありません。壁の位置がずれているかもしれません`, 80);
    const nr = nameRead(read, f, r);
    if (nr.touched) continue;
    if (/^(室|部屋)$/.test(r.name.trim())) add('no-name', '図面に部屋の名前が見つかりませんでした', 40);
    else if (nr.inferred && (r.area < 2.5 || r.type === 'hall' || r.type === 'void') && !['bath', 'toilet', 'entrance'].includes(r.type)) add('guess-name', '図面に名前が無く、まわりの部屋から見て付けた名前です', 60);
  }
}

function openingDoubts(f: Floor, read: AsRead | undefined, push: Push) {
  const items = f.openings
    .filter((o) => o.kind !== 'open')
    .map((o) => {
      const p = openingPlace(f, o);
      if (!p) return null;
      const side = (s: 1 | -1) => f.rooms.find((r) => pointInPolygon({ x: p.c.x - p.u.y * 300 * s, y: p.c.y + p.u.x * 300 * s }, r.polygon)) ?? null;
      return { o, p, w: o.t1 - o.t0, sides: [side(1), side(-1)] as const };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  const reads = new Map(items.map((x) => [x.o.id, openingRead(read, f, x.o)]));
  const touched = { get: (id: string) => !!reads.get(id)?.touched };
  const out = (r: Room | null) => !r || OUTSIDE.includes(r.type);
  const paired = new Set<string>();
  for (const x of items) {
    const { o, p, w, sides } = x;
    const where = sides.find((r) => r && !OUTSIDE.includes(r.type))?.name;
    const add = (rule: DoubtRule, reason: string, weight: number) => push(rule, { type: 'opening', id: o.id }, p.c, box([p.a, p.b]), `${where ? `${where}の` : ''}${OPENING_WORD[o.kind]}`, reason, weight);
    if (touched.get(o.id)) continue;
    const conf = reads.get(o.id)?.conf;
    if (conf != null && conf <= 0.5) add('guess-opening', `図面から読めなかったので、${o.kind === 'window' ? '窓' : o.kind === 'shutter' ? 'シャッター' : '戸'}を補って置きました`, 85);
    // すぐ近くの平行な壁に、同じ所を向いた窓・戸がもう 1 つ（1 つの戸を 2 つに読んだ疑い）
    const twin = items.find((y) => {
      if (y === x || touched.get(y.o.id)) return false;
      const dx = y.p.c.x - p.c.x;
      const dy = y.p.c.y - p.c.y;
      const along = Math.abs(dx * p.u.x + dy * p.u.y);
      const off = Math.abs(-dx * p.u.y + dy * p.u.x);
      return Math.abs(p.u.x * y.p.u.x + p.u.y * y.p.u.y) > 0.9 && along < (w + y.w) / 2 - 100 && off > 60 && off < 700;
    });
    if (twin && !paired.has(twin.o.id)) {
      paired.add(o.id);
      add('double-opening', `すぐ向かいにも${OPENING_WORD[twin.o.kind]}があります。1 つを 2 つに読んだかもしれません`, 88);
    } else if (twin) paired.add(o.id);
    if (o.kind === 'window') {
      if (out(sides[0]) && out(sides[1])) add('outside-window', '両側とも外になる窓です。壁か窓の位置がずれているかもしれません', 82);
      else if (w > 3700) add('huge-window', `幅が ${(w / 1000).toFixed(1)} m あります。いくつかの窓がつながって読まれたかもしれません`, 70);
      else if (conf != null && conf > 0.5 && conf <= 0.6) add('weak-window', '窓の線がはっきり読めませんでした。窓か、掃き出しの戸か見てください', 62);
      continue;
    }
    if (o.kind !== 'door' && o.kind !== 'sliding') continue;
    if (!twin && !o.service && !sides[0] !== !sides[1] && !out(sides[0] ?? sides[1])) add('outside-door', '外へ出る戸になっています。窓か、図面に無い戸かもしれません', 65);
    if (!twin && o.kind === 'sliding' && w > 2600 && sides[0] && sides[1]) add('huge-door', `幅が ${(w / 1000).toFixed(1)} m ある引戸です。開いたままの間口か、壁かもしれません`, 66);
    if (o.kind === 'sliding' && sides[0] && sides[0] === sides[1]) add('door-in-room', '1 つの部屋の中に引戸があります。部屋を分ける壁が抜けているかもしれません', 68);
  }
  // トイレ・浴室に戸が 2 つ以上: どれか 1 つが余分
  for (const r of f.rooms) {
    if (r.type !== 'toilet' && r.type !== 'bath') continue;
    const doors = items.filter((x) => x.o.kind !== 'window' && x.sides.includes(r));
    if (doors.length < 2 || doors.some((x) => touched.get(x.o.id))) continue;
    const at = pointInPolygon(r.labelPos, r.polygon) ? r.labelPos : interiorPoint(r.polygon);
    push('wet-doors', { type: 'room', id: r.id }, at, box(r.polygon), r.name, `戸が ${doors.length} つあります。どれかが余分かもしれません`, 78);
  }
}

function stairDoubts(model: BuildingModel, out: Doubt[]) {
  for (const x of stairCheck(model)) {
    const reason =
      x.kind === 'dimension' ? '人が昇れない寸法になっています。段の数か範囲を見てください' : x.kind === 'no-mate' ? '昇った先の階に、階段の降り口が読めていません' : null;
    if (!reason) continue;
    const at = { x: (x.rect.minX + x.rect.maxX) / 2, y: (x.rect.minY + x.rect.maxY) / 2 };
    out.push({ key: doubtKey(x.level, 'stair', at), rule: 'stair', level: x.level, target: { type: 'stair', id: x.stairId ?? '' }, at, rect: x.rect, name: `${floorWord(x.level)} 階段`, reason, weight: 86 });
  }
}

/** 理由と、確認の一覧（core/readingTodo.ts）の話題の対応。無いものは一覧に同じ話が無い */
const TOPICS: Partial<Record<DoubtRule, string[]>> = {
  tatami: ['area'],
  'thin-room': ['room', 'wall'],
  'no-name': ['room'],
  'guess-opening': ['door', 'window'],
  'wet-doors': ['door'],
};
/** 一覧の 1 件が、この印と同じ所の同じ話か（場所が 1 つに決まる指摘だけ） */
const samePlace = (d: Doubt, t: Todo) =>
  t.level === d.level && t.rects?.length === 1 && !!TOPICS[d.rule]?.includes(t.score?.topic ?? '') && d.at.x >= t.rects[0].minX - 200 && d.at.x <= t.rects[0].maxX + 200 && d.at.y >= t.rects[0].minY - 200 && d.at.y <= t.rects[0].maxY + 200;
/** 印を「合っている」にしたとき、一緒に確認済みにする一覧のキー */
export const todoKeysOf = (d: Doubt, todos: Todo[]): string[] => todos.filter((t) => t.sev === 'check' && t.okKeys && samePlace(d, t)).flatMap((t) => t.okKeys!);
/** 一覧で「図面どおり」を押した 1 件と同じ所の印のキー */
export const doubtKeysOf = (t: Todo, doubts: Doubt[]): string[] => doubts.filter((d) => samePlace(d, t)).map((d) => d.key);
