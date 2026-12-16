/**
 * 室内の戸の仕上げ（クロスになじむ戸・木の戸・ガラスの戸・すりガラスの戸）。
 *
 * 戸の種類（開き戸・引戸 = Opening.kind）とは別の属性で、戸 1 枚ごとに持つ（Opening.finish）。
 * 省略時はテイストの決まりのまま: 壁と同じ色のフラット扉。LDK とホール・廊下・玄関の間だけ、細い框のガラス戸
 * （木の見切りのテイストでは、そこもフラット扉）。
 *
 * ここは間取りモデルの側の決まり（どの戸に付けられるか・まとめて変える範囲・作り直しでの引き継ぎ・数え方）。
 * 3D の形と素材は scene/doorFinish.ts。
 */
import { pointInPolygon } from './geometry';
import type { BuildingModel, DoorFinish, Floor, Opening, Room, RoomType, Wall } from './types';

export const DOOR_FINISHES: DoorFinish[] = ['blend', 'wood', 'glass', 'frosted'];

/** お客様にも通じる言い方 */
export const DOOR_FINISH_LABEL: Record<DoorFinish, string> = {
  blend: 'クロスになじむ戸',
  wood: '木の戸',
  glass: 'ガラスの戸',
  frosted: 'すりガラスの戸',
};

/** ひとことの説明（ボタンの補足） */
export const DOOR_FINISH_HINT: Record<DoorFinish, string> = {
  blend: '壁と同じ色で、枠を見せず天井まで。閉めると壁の続きに見えます',
  wood: '造作・家具と同じ木の面材（木目は縦）。高さと枠は「納まり」の仕様のまま',
  glass: '細い枠に透明なガラス。向こうの部屋が見え、光が通ります',
  frosted: '細い枠にすりガラス。光は通し、姿はぼかします',
};

/**
 * 写り方（3D・説明文で使う）: flat = 家全体の決まりの板の戸（壁になじむ色、またはコーディネートで選んだ戸の色）。
 * ほかは戸ごとに選んだ仕上げ、または決まりで決まるガラス戸
 */
export type DoorLook = 'flat' | DoorFinish;

const isLdk = (t?: RoomType | null) => t === 'ldk' || t === 'living' || t === 'dining';
const isPassage = (t?: RoomType | null) => t === 'hall' || t === 'entrance' || t === 'stairs';

/**
 * 仕上げを選んでいない戸の決まり: LDK（居間・食堂）とホール・廊下・玄関・階段の間の戸は、細い框のガラス戸
 * （御社の定番。玄関ホールから LDK へ光と視線を通す）。戸の両側の部屋の種類を渡す
 */
export function ldkEntryPair(a?: RoomType | null, b?: RoomType | null): boolean {
  return (isLdk(a) && isPassage(b)) || (isLdk(b) && isPassage(a));
}

/** 仕上げを選べる戸か: 室内（外壁でない壁）の開き戸・引戸。玄関ドア・勝手口・窓・戸なしの開口・シャッターは対象外 */
export function takesDoorFinish(f: Floor, o: Opening): boolean {
  if (o.kind !== 'door' && o.kind !== 'sliding') return false;
  if (o.service) return false;
  const w = f.walls.find((x) => x.id === o.wallId);
  return !!w && !w.exterior;
}

function centerOf(w: Wall, o: Opening) {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const t = (o.t0 + o.t1) / 2;
  return { p: { x: w.a.x + u.x * t, y: w.a.y + u.y * t }, u, n: { x: -u.y, y: u.x } };
}

/** 戸の両側の部屋（壁の面から 300mm 入った点で見る。3D の戸の決まりと同じ取り方） */
export function doorSides(f: Floor, o: Opening): { plus: Room | null; minus: Room | null } {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return { plus: null, minus: null };
  const c = centerOf(w, o);
  const at = (sg: number) => {
    const d = sg * (w.thickness / 2 + 300);
    const p = { x: c.p.x + c.n.x * d, y: c.p.y + c.n.y * d };
    return f.rooms.find((r) => pointInPolygon(p, r.polygon)) ?? null;
  };
  return { plus: at(1), minus: at(-1) };
}

/**
 * その戸の写り方。woodTrim = 木の見切りのテイスト（白い塗り壁 × オーク）: 黒い框を室内に立てないので、
 * 仕上げを選んでいない LDK の入口もフラット扉
 */
export function doorLookOf(f: Floor, o: Opening, opts: { woodTrim?: boolean } = {}): DoorLook {
  if (!takesDoorFinish(f, o)) return 'flat';
  if (o.finish) return o.finish;
  if (opts.woodTrim) return 'flat';
  const s = doorSides(f, o);
  return ldkEntryPair(s.plus?.type, s.minus?.type) ? 'glass' : 'flat';
}

/** ユニットバス・ホームエレベーターの戸（本体に付いてくる戸。仕上げをまとめて変える対象にしない） */
const isUnitRoom = (r: Room | null) => !!r && (r.type === 'bath' || /^(ＵＢ|UB|浴室|バス|ＥＶ|EV|エレベーター|ホームエレベーター)$/.test(r.name.trim()));
/** 中が見えては困る部屋（まとめてガラスの戸にするとき、ここに付く戸は変えない） */
const isPrivateRoom = (r: Room | null) => !!r && (['toilet', 'washroom', 'bath', 'closet', 'storage'] as RoomType[]).includes(r.type);

/** まとめて変える範囲 */
export type DoorScope = { kind: 'room'; level: number; roomId: string } | { kind: 'house' };

export interface DoorRef {
  f: Floor;
  o: Opening;
}

/** その範囲の、仕上げを選べる戸（部屋 = その部屋に面した戸。家じゅう = 全部の階の室内の戸） */
export function doorsInScope(floors: Floor[], scope: DoorScope): DoorRef[] {
  const out: DoorRef[] = [];
  for (const f of floors) {
    if (scope.kind === 'room' && f.level !== scope.level) continue;
    for (const o of f.openings) {
      if (!takesDoorFinish(f, o)) continue;
      if (scope.kind === 'room') {
        const s = doorSides(f, o);
        if (s.plus?.id !== scope.roomId && s.minus?.id !== scope.roomId) continue;
      }
      out.push({ f, o });
    }
  }
  return out;
}

/** 戸 1 枚の仕上げを決める（null = おまかせ = テイストの決まりに戻す） */
export function setDoorFinish(o: Opening, finish: DoorFinish | null): void {
  if (finish) o.finish = finish;
  else delete o.finish;
}

/** 車庫・屋外の区画（土間・外部扱い）。そこへ出る戸は室内の戸と別物（防火・気密の戸）なので、まとめて変える対象にしない */
const isOutsideRoom = (r: Room | null) => !!r && (['garage', 'carport', 'parking', 'deck', 'terrace', 'shed', 'balcony', 'porch'] as RoomType[]).includes(r.type);

/** まとめて変えるときに、その戸を変えない理由（null = 変える）。unit = 本体に付く戸／outside = 車庫・屋外へ出る戸／private = 中が見えては困る部屋 */
export type DoorKeepWhy = 'unit' | 'outside' | 'private';
export function bulkKeepWhy(f: Floor, o: Opening, finish: DoorFinish | null): DoorKeepWhy | null {
  const s = doorSides(f, o);
  if (isUnitRoom(s.plus) || isUnitRoom(s.minus)) return 'unit';
  if (isOutsideRoom(s.plus) || isOutsideRoom(s.minus)) return 'outside';
  if ((finish === 'glass' || finish === 'frosted') && (isPrivateRoom(s.plus) || isPrivateRoom(s.minus))) return 'private';
  return null;
}

/**
 * 範囲の戸をまとめて同じ仕上げにする。
 * - ユニットバス・ホームエレベーターの戸は、本体に付いてくる戸なので変えない
 * - 車庫・屋外の区画へ出る戸は変えない（室内の戸と別物。1 枚ずつなら選べる）
 * - ガラス・すりガラスにするとき、トイレ・洗面・浴室・収納に付く戸は変えない（中が見えるため。1 枚ずつなら選べる）
 * 戻り値: 変えた枚数と、変えずに残した枚数（kept = 合計、why = 理由ごと）
 */
export function applyDoorFinish(floors: Floor[], scope: DoorScope, finish: DoorFinish | null): { changed: number; kept: number; why: Record<DoorKeepWhy, number> } {
  let changed = 0;
  let kept = 0;
  const why: Record<DoorKeepWhy, number> = { unit: 0, outside: 0, private: 0 };
  for (const { f, o } of doorsInScope(floors, scope)) {
    const k = bulkKeepWhy(f, o, finish);
    if (k) {
      kept++;
      why[k]++;
      continue;
    }
    if ((o.finish ?? null) !== finish) changed++;
    setDoorFinish(o, finish);
  }
  return { changed, kept, why };
}

/** まとめて変えたときに、対象になる枚数（ボタンに出す数） */
export function countDoorsToApply(floors: Floor[], scope: DoorScope, finish: DoorFinish | null): number {
  return doorsInScope(floors, scope).filter(({ f, o }) => !bulkKeepWhy(f, o, finish)).length;
}

/**
 * 階を作り直した（方眼の修正で壁から部屋を作り直す・同じ図面を読み直す）とき、選んであった戸の仕上げを同じ位置の戸へ引き継ぐ。
 * 作り直すと開口は新しく作られ ID も変わるので、位置（戸の中心が 250mm 以内・壁の向きが同じ）で突き合わせる。
 * 引き継ぐのは、新しい側も室内の開き戸・引戸のときだけ（窓・戸なしの開口に変わった所には付けない）
 */
export function carryDoorFinish(prev: Floor, next: Floor): number {
  const had = prev.openings.filter((o) => o.finish && (o.kind === 'door' || o.kind === 'sliding'));
  if (!had.length) return 0;
  const src = had
    .map((o) => {
      const w = prev.walls.find((x) => x.id === o.wallId);
      return w ? { o, c: centerOf(w, o) } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  let n = 0;
  const used = new Set<Opening>();
  for (const o of next.openings) {
    if (o.finish || !takesDoorFinish(next, o)) continue;
    const w = next.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const c = centerOf(w, o);
    let best: { o: Opening; d: number } | null = null;
    for (const s of src) {
      if (used.has(s.o)) continue;
      if (Math.abs(s.c.u.x * c.u.y - s.c.u.y * c.u.x) > 0.1) continue;
      const d = Math.hypot(s.c.p.x - c.p.x, s.c.p.y - c.p.y);
      if (d <= 250 && (!best || d < best.d)) best = { o: s.o, d };
    }
    if (!best) continue;
    used.add(best.o);
    o.finish = best.o.finish;
    n++;
  }
  return n;
}

/** 同じ図面を読み直したとき: 階ごとに、選んであった戸の仕上げを新しいモデルへ引き継ぐ。戻り値は引き継いだ枚数 */
export function carryDoorFinishes(prev: BuildingModel, next: BuildingModel): number {
  let n = 0;
  for (const nf of next.floors) {
    const pf = prev.floors.find((x) => x.level === nf.level);
    if (pf) n += carryDoorFinish(pf, nf);
  }
  return n;
}

/** 戸ごとに仕上げを選んだ枚数（仕様の一覧・資料に出す。選んでいない戸は数えない） */
export function doorFinishCounts(floors: Floor[]): Partial<Record<DoorFinish, number>> {
  const out: Partial<Record<DoorFinish, number>> = {};
  for (const f of floors) for (const o of f.openings) if (o.finish && takesDoorFinish(f, o)) out[o.finish] = (out[o.finish] ?? 0) + 1;
  return out;
}

/** 「木の戸 2 枚・ガラスの戸 1 枚」（選んだものが無ければ空文字） */
export function doorFinishSummary(floors: Floor[]): string {
  const c = doorFinishCounts(floors);
  return DOOR_FINISHES.filter((k) => c[k]).map((k) => `${DOOR_FINISH_LABEL[k]} ${c[k]} 枚`).join('・');
}

/** 仕様の一覧・資料の「建具」の行に添える文（選んだものが無ければ空文字） */
export function doorFinishNote(floors: Floor[] | undefined): string {
  const t = floors ? doorFinishSummary(floors) : '';
  return t ? `戸ごとの指定: ${t}` : '';
}

/** その部屋に面した戸の写り方（重複なし）。内観のカットの説明文で、写る戸の仕上げを固定するために使う */
export function doorLooksOfRoom(f: Floor, roomId: string, opts: { woodTrim?: boolean } = {}): DoorLook[] {
  const out = new Set<DoorLook>();
  for (const { o } of doorsInScope([f], { kind: 'room', level: f.level, roomId })) out.add(doorLookOf(f, o, opts));
  return [...out];
}
