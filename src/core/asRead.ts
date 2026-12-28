/**
 * 読み込んだ直後の控え（どこを人が直したかを、あとから数えるため）。
 *
 * 図面を読んだときの部屋・戸窓・階段・水まわりの「場所と種類」だけを、短い数字の並びで report.asRead に残す（1 軒で 3〜5 KB）。
 * モデルと一緒に保存されるので、プロジェクトを閉じて開き直しても比べられる。壁や線は残さない。
 *
 *  - 平面図の印（core/readingDoubt.ts）: 控えと違う所 = もう人が直した所なので、印を出さない
 *  - 読み違いの記録（core/readingRecord.ts）: 控えと今の差を種類ごとに数える
 *
 * 立面図や 3D データが窓を足したときは、人の直しではないので absorbAuto で控えの側も動かす。
 * お客様に渡すデータ（app/project.ts の publicProject）には入れない。
 */
import type { BuildingModel, Floor, Opening, Vec2 } from './types';

/** [名前, 種類, 面積㎡×100, 名札 x, y, 範囲 minX, minY, maxX, maxY, まわりから付けた名前なら 1] */
export type ReadRoom = [string, string, number, number, number, number, number, number, number, 1?];
/** [種類, 中心 x, y, 幅, 向き（0〜179 度）, 開き方, 読み取りの確からしさ]。確からしさと、まわりから付けた名前の別は、方眼の作り直しで消えるので控えておく */
export type ReadOpening = [string, number, number, number, number, string, number?];
/** [minX, minY, maxX, maxY, 形, 昇り口] */
export type ReadStair = [number, number, number, number, string, string];
/** [id, 種類, x, y] */
export type ReadItem = [string, string, number, number];

export interface ReadFloor {
  level: number;
  rooms: ReadRoom[];
  openings: ReadOpening[];
  stairs: ReadStair[];
  items: ReadItem[];
  /**
   * 何も変えずに方眼で作り直したときの部屋（階を最初に作り直したときに入れる）。方眼は 1 か所触ると階の部屋を全部作り直し、
   * 人が触っていない部屋の形や名前も動く（正解つきの図面 35 件のうち 34 件）。その動きを「人の直し」と数えないための控え
   */
  rebuilt?: ReadRoom[];
}

export interface AsRead {
  v: 1;
  floors: ReadFloor[];
}

/** 直した記録に入れる水まわりの設備（ソファ・ベッドなどの家具は、読み違いではなく提案の話なので数えない） */
export const READ_ITEMS = ['toilet', 'bath', 'washstand', 'kitchen', 'washer'];

/** 平面図の印（core/readingDoubt.ts）の「合っている」を model.confirmed に残すときの頭 */
export const DOUBT_PREFIX = 'doubt:';

const n0 = Math.round;

/** 窓・戸の中心と向き（壁が見つからなければ null） */
export function openingPlace(f: Floor, o: Opening): { a: Vec2; b: Vec2; c: Vec2; u: Vec2 } | null {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return null;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const at = (t: number) => ({ x: w.a.x + u.x * t, y: w.a.y + u.y * t });
  return { a: at(o.t0), b: at(o.t1), c: at((o.t0 + o.t1) / 2), u };
}

export function readOpening(f: Floor, o: Opening): ReadOpening | null {
  const p = openingPlace(f, o);
  if (!p) return null;
  const deg = ((n0((Math.atan2(p.u.y, p.u.x) * 180) / Math.PI) % 180) + 180) % 180;
  const row: ReadOpening = [o.kind, n0(p.c.x), n0(p.c.y), n0(o.t1 - o.t0), deg, o.leaf ?? ''];
  if (o.confidence != null) row[6] = Math.round(o.confidence * 100) / 100;
  return row;
}

const readRooms = (f: Floor): ReadRoom[] =>
  f.rooms.map((r) => {
    const xs = r.polygon.map((p) => p.x);
    const ys = r.polygon.map((p) => p.y);
    const row: ReadRoom = [r.name, r.type, n0(r.area * 100), n0(r.labelPos.x), n0(r.labelPos.y), n0(Math.min(...xs)), n0(Math.min(...ys)), n0(Math.max(...xs)), n0(Math.max(...ys))];
    if (r.inferred) row[9] = 1;
    return row;
  });

export function readFloor(model: Pick<BuildingModel, 'furniture'>, f: Floor): ReadFloor {
  // 家具を手で置き直した階は、その置き方。読み取りの設備は id が変わらない
  const items = model.furniture?.find((x) => x.level === f.level)?.items ?? f.planItems ?? [];
  return {
    level: f.level,
    rooms: readRooms(f),
    openings: f.openings.map((o) => readOpening(f, o)).filter((x): x is ReadOpening => !!x),
    stairs: f.stairs.map((s) => [n0(s.minX), n0(s.minY), n0(s.maxX), n0(s.maxY), s.kind, s.entry]),
    items: items.filter((i) => READ_ITEMS.includes(i.kind)).map((i) => [i.id, i.kind, n0(i.x), n0(i.y)]),
  };
}

export const snapshotRead = (model: Pick<BuildingModel, 'floors' | 'furniture'>): AsRead => ({ v: 1, floors: model.floors.map((f) => readFloor(model, f)) });

/** 読み込んだ直後に 1 回だけ呼ぶ */
export function keepAsRead(model: BuildingModel): void {
  model.report.asRead = snapshotRead(model);
}

/** その階を、何も変えずに作り直した結果を控える（階ごとに最初の 1 回だけ。app/rebuildTracked.ts が呼ぶ） */
export function keepRebuilt(read: AsRead | undefined, level: number, opened: Floor, rebuilt: () => Floor): void {
  const f = read?.floors.find((x) => x.level === level);
  // 開いたときにもう人が直していた階（一覧の「直す」で名前を変えたなど）は、その直しまで控えに入ってしまうので控えない
  if (!f || f.rebuilt || JSON.stringify(readRooms(opened)) !== JSON.stringify(f.rooms)) return;
  try {
    f.rebuilt = readRooms(rebuilt());
  } catch {
    /* 作り直せない階は控えない（部屋の差が多めに数えられるだけ） */
  }
}

/**
 * 人ではなく道具が直した分（立面図・3D データの取り込み）を、控えにも当てる。
 * before = 取り込みの前に取った snapshotRead。前後で変わった行だけを入れ替えるので、それまでに人が直した差は残る
 */
export function absorbAuto(model: BuildingModel, before: AsRead): void {
  const kept = model.report.asRead;
  if (!kept) return;
  for (const now of snapshotRead(model).floors) {
    const old = before.floors.find((f) => f.level === now.level);
    const base = kept.floors.find((f) => f.level === now.level);
    if (!old || !base) continue;
    for (const k of ['rooms', 'openings', 'stairs', 'items'] as const) {
      const key = (x: unknown) => JSON.stringify(x);
      const was = new Set((old[k] as unknown[]).map(key));
      const is = new Set((now[k] as unknown[]).map(key));
      const rest = (base[k] as unknown[]).filter((x) => is.has(key(x)) || !was.has(key(x)));
      const have = new Set(rest.map(key));
      (base as unknown as Record<string, unknown[]>)[k] = [...rest, ...(now[k] as unknown[]).filter((x) => !was.has(key(x)) && !have.has(key(x)))];
    }
  }
}

/** 控えの階を、まるごと動かす */
export function shifted(f: ReadFloor, dx: number, dy: number): ReadFloor {
  if (!dx && !dy) return f;
  const rooms = (l: ReadRoom[]) => l.map((r): ReadRoom => [r[0], r[1], r[2], r[3] + dx, r[4] + dy, r[5] + dx, r[6] + dy, r[7] + dx, r[8] + dy, r[9]]);
  return {
    level: f.level,
    rooms: rooms(f.rooms),
    ...(f.rebuilt ? { rebuilt: rooms(f.rebuilt) } : {}),
    openings: f.openings.map((o) => [o[0], o[1] + dx, o[2] + dy, o[3], o[4], o[5], o[6]]),
    stairs: f.stairs.map((s) => [s[0] + dx, s[1] + dy, s[2] + dx, s[3] + dy, s[4], s[5]]),
    items: f.items.map((i) => [i[0], i[1], i[2] + dx, i[3] + dy]),
  };
}

/** 階ごと動かした量（上下階の重ね位置の直し）。半分以上の部屋が同じだけ動いていれば、それを階の動きとみなす */
export function floorMove(a: ReadFloor, b: ReadFloor): { dx: number; dy: number } {
  const moves = a.rooms.flatMap((r) => b.rooms.filter((q) => q[0] === r[0] && Math.abs(q[2] - r[2]) < 30).map((q) => [q[5] - r[5], q[6] - r[6]] as const));
  let best = { n: 0, dx: 0, dy: 0 };
  for (const [dx, dy] of moves) {
    const n = moves.filter((m) => Math.abs(m[0] - dx) <= 20 && Math.abs(m[1] - dy) <= 20).length;
    if (n > best.n || (n === best.n && Math.hypot(dx, dy) < Math.hypot(best.dx, best.dy))) best = { n, dx, dy };
  }
  return best.n >= 3 && best.n >= a.rooms.length * 0.5 && Math.hypot(best.dx, best.dy) > 40 ? { dx: best.dx, dy: best.dy } : { dx: 0, dy: 0 };
}
