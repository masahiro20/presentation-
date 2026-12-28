/**
 * 読み違いの記録: 読み込んだ直後の控え（core/asRead.ts）と今の間取りの差 = 人が直した所を、種類ごとに数える。
 * 「読み違いの記録を保存」で 1 つのファイルに書き出し、読み取りの改良の材料にする。
 *
 *  - 端末の中だけ。どこにも送らない
 *  - お客様名・住所・物件名・ファイル名・図面・位置の座標は入れない。部屋の名前は、住宅で普通に使う言葉だけでできた名前だけを書き、
 *    お子さまの名前などが混じるものは種類だけにする（plainRoomName）
 *  - 方眼は 1 か所触るたびに部屋を作り直すので、人が触っていない部屋の形も少し動く。小さな動きは数えない
 */
import { ROOM_TYPE_LABEL, type BuildingModel, type RoomType } from './types';
import { DOUBT_PREFIX, floorMove, shifted, snapshotRead, type AsRead, type ReadFloor, type ReadItem, type ReadOpening, type ReadRoom, type ReadStair } from './asRead';
import { readingDoubts, type DoubtRule } from './readingDoubt';

export type CorrectionKind = '部屋名' | '部屋の範囲' | '戸' | '窓' | '階段' | '設備' | '階';
export type CorrectionChange = '追加' | '削除' | '変更';

export interface Correction {
  kind: CorrectionKind;
  change: CorrectionChange;
  level: number;
  /** 直す前・直した後（種類・名前・大きさ。場所の座標は入れない） */
  from?: string;
  to?: string;
}

export const RECORD_FORMAT = 'madori-reading-record-v1';
export const CORRECTION_KINDS: CorrectionKind[] = ['部屋名', '部屋の範囲', '戸', '窓', '階段', '設備', '階'];

// ---- 名前: 住宅で普通に使う言葉だけでできているか ----
const WORDS =
  'ウォークスルークローゼット|ウォークインクローゼット|ファミリークローゼット|シューズクローゼット|シューズクローク|シューズインクローク|クローゼット|クローク|ウォークイン|ウォークスルー|ランドリールーム|ランドリースペース|ランドリー|ビルトインガレージ|インナーガレージ|ガレージ|カーポート|インナーバルコニー|ルーフバルコニー|バルコニー|ベランダ|テラス|ウッドデッキ|タイルデッキ|デッキ|サンルーム|リビング|ダイニング|キッチン|パントリー|PANTRY|セカンド|ゲストルーム|ゲスト|システムバス|ユニットバス|ユーティリティー|ユーティリティ|ヌック|スペース|コーナー|ルーム|トイレ|アトリエ|ロフト|ロッカー|ポーチ|ホール|サニタリー|スタディ|ワーク|カウンター|リネン|タタミ|ピアノ|ペット|ドッグ|キャンプ|サウナ|ジム|シアター|ストレージ|アプローチ|プレイ|キッズ|主寝室|寝室|子供部屋|子供室|子ども部屋|子ども室|子供|子ども|洋室|和室|客間|応接|仏間|床の間|押入|物入|物置|収納|納戸|倉庫|書斎|仕事|趣味|防音|音楽|予備|貴重品|食品庫|食品|階段下|階段|廊下|通路|玄関|土間|勝手口|洗面脱衣|洗面|脱衣|浴室|風呂|便所|吹き抜け|吹抜け|吹抜|中庭|坪庭|光庭|車庫|駐車場|駐輪場|小上がり|小上り|畳|居間|食堂|台所|広縁|縁側|書庫|化粧|小屋裏|屋根裏|屋上|踊り場|部屋|用品|上部|下部|機械|部分|LDK|DK|LD|SCL|WCL|WIC|WTC|SIC|SCL|FCL|CL|FC|SC|UB|WC|PS|DS|MB|EV|ST|PC|AV|[LDKSF]|室|所|庫|洗い場|洗|半|区画|ふとん|ワンちゃん|バックヤード|兼|付|の|側|用|1階|2階|3階';
const PLAIN = new RegExp(`^(?:${WORDS})+$`);
/** 記録に書いてよい部屋の名前。普通の言葉だけならそのまま、違えば種類だけ（お子さまの名前・屋号などを書かない） */
export function plainRoomName(name: string, type: string): string {
  const s = name.normalize('NFKC').toUpperCase().replace(/[\s\d.・,、&＆＋+\-－~〜()（）\[\]①-⑳帖㎡]/g, '');
  if (!s) return name.trim() ? '（数字だけの名前）' : '（名前なし）';
  return PLAIN.test(s) ? name.normalize('NFKC').replace(/\s+/g, '') : `（${ROOM_TYPE_LABEL[type as RoomType] ?? 'その他'}・決まった言葉でない名前）`;
}

const OP_WORD: Record<string, string> = { window: '窓', door: '開き戸', sliding: '引戸', entrance: '玄関ドア', shutter: 'シャッター', open: '開口（戸なし）' };
const LEAF_WORD: Record<string, string> = { double: '両開き', oyako: '親子', fold: '折れ戸' };
const STAIR_WORD: Record<string, string> = { straight: '直階段', u: '折り返し', uOpen: 'コの字', l: 'かね折れ' };
const ITEM_WORD: Record<string, string> = { toilet: '便器', bath: '浴槽', washstand: '洗面台', kitchen: 'キッチン', washer: '洗濯機' };
const opText = (o: ReadOpening) => `${o[5] && LEAF_WORD[o[5]] ? LEAF_WORD[o[5]] : (OP_WORD[o[0]] ?? o[0])} 幅${o[3]}`;
const stText = (s: ReadStair) => `${STAIR_WORD[s[4]] ?? s[4]} ${s[2] - s[0]}×${s[3] - s[1]}`;
const m2 = (r: ReadRoom) => `${(r[2] / 100).toFixed(1)}㎡`;

type Box = [number, number, number, number];
const iou = (a: Box, b: Box) => {
  const i = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i;
  return u > 0 ? i / u : 0;
};
const roomBox = (r: ReadRoom): Box => [r[5], r[6], r[7], r[8]];

/** 点の高い組から 1 対 1 に結ぶ */
function pair<T>(a: T[], b: T[], score: (x: T, y: T) => number): { pairs: [T, T][]; onlyA: T[]; onlyB: T[] } {
  const all: [number, number, number][] = [];
  a.forEach((x, i) => b.forEach((y, j) => { const s = score(x, y); if (s > 0) all.push([s, i, j]); }));
  all.sort((p, q) => q[0] - p[0]);
  const ua = new Set<number>();
  const ub = new Set<number>();
  const pairs: [T, T][] = [];
  for (const [, i, j] of all) if (!ua.has(i) && !ub.has(j)) { ua.add(i); ub.add(j); pairs.push([a[i], b[j]]); }
  return { pairs, onlyA: a.filter((_, i) => !ua.has(i)), onlyB: b.filter((_, j) => !ub.has(j)) };
}

const isDoor = (o: ReadOpening) => o[0] !== 'window';
/** 向きが同じ（0 度と 179 度も同じ） */
const sameWay = (a: number, b: number) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d) < 20; };

function roomCorrections(was: ReadRoom[], now: ReadRoom[], level: number): Correction[] {
  const out: Correction[] = [];
  const add = (kind: CorrectionKind, change: CorrectionChange, from?: string, to?: string) => out.push({ kind, change, level, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const rooms = pair(was, now, (x, y) => {
    const s = iou(roomBox(x), roomBox(y));
    const same = x[0] === y[0];
    return s >= 0.3 || (same && Math.hypot(x[3] - y[3], x[4] - y[4]) < 800) ? s + (same ? 0.4 : 0) + 0.01 : 0;
  });
  const nm = (r: ReadRoom) => plainRoomName(r[0], r[1]);
  const use = (r: ReadRoom) => `${nm(r)}／${ROOM_TYPE_LABEL[r[1] as RoomType] ?? r[1]}`;
  for (const [x, y] of rooms.pairs) {
    if (x[0] !== y[0] || x[1] !== y[1]) add('部屋名', '変更', use(x), use(y));
    const d = Math.abs(x[2] - y[2]);
    if (d >= 50 && d >= x[2] * 0.08) add('部屋の範囲', '変更', `${nm(x)} ${m2(x)}`, m2(y));
  }
  for (const r of rooms.onlyA) add('部屋の範囲', '削除', `${nm(r)} ${m2(r)}`);
  for (const r of rooms.onlyB) add('部屋の範囲', '追加', undefined, `${nm(r)} ${m2(r)}`);
  return out;
}

function diffFloor(a0: ReadFloor, b: ReadFloor, out: Correction[]) {
  const level = b.level;
  const mv = floorMove(a0, b);
  if (mv.dx || mv.dy) out.push({ kind: '階', change: '変更', level, from: '重ね位置', to: `横 ${mv.dx}・縦 ${mv.dy} mm` });
  const a = shifted(a0, mv.dx, mv.dy);
  const add = (kind: CorrectionKind, change: CorrectionChange, from?: string, to?: string) => out.push({ kind, change, level, ...(from ? { from } : {}), ...(to ? { to } : {}) });

  // 部屋: 控えのままか、何も変えずに作り直した形か、差の少ないほうと比べる（人が触っていない部屋の動きを数えない）
  const byRead = roomCorrections(a.rooms, b.rooms, level);
  const byRebuilt = a.rebuilt ? roomCorrections(a.rebuilt, b.rooms, level) : byRead;
  out.push(...(byRebuilt.length < byRead.length ? byRebuilt : byRead));

  // 戸・窓: 近い所の同じ向きのものを同じ物とみなす。戸の無い開口は、戸に変わった・戸から変わったときだけ数える
  const ops = pair(a.openings, b.openings, (x, y) => {
    const d = Math.hypot(x[1] - y[1], x[2] - y[2]);
    return d < 700 && sameWay(x[4], y[4]) ? 1 - d / 800 + (x[0] === y[0] ? 0.5 : 0) : 0;
  });
  const kindOf = (o: ReadOpening): CorrectionKind => (isDoor(o) ? '戸' : '窓');
  for (const [x, y] of ops.pairs) {
    const moved = Math.hypot(x[1] - y[1], x[2] - y[2]) > 100 || Math.abs(x[3] - y[3]) > 60;
    if (x[0] === y[0] && x[5] === y[5] && (!moved || x[0] === 'open')) continue;
    if (x[0] === 'open') add(kindOf(y), '追加', opText(x), opText(y));
    else if (y[0] === 'open') add(kindOf(x), '削除', opText(x), opText(y));
    else add(kindOf(y), '変更', opText(x), opText(y));
  }
  for (const o of ops.onlyA) if (o[0] !== 'open') add(kindOf(o), '削除', opText(o));
  for (const o of ops.onlyB) if (o[0] !== 'open') add(kindOf(o), '追加', undefined, opText(o));

  // 階段
  const st = pair(a.stairs, b.stairs, (x, y) => iou([x[0], x[1], x[2], x[3]], [y[0], y[1], y[2], y[3]]));
  for (const [x, y] of st.pairs) if (x[4] !== y[4] || x[5] !== y[5] || [0, 1, 2, 3].some((k) => Math.abs((x[k] as number) - (y[k] as number)) > 100)) add('階段', '変更', stText(x), stText(y) + (x[5] !== y[5] ? '・昇り口の向き' : ''));
  for (const s of st.onlyA) add('階段', '削除', stText(s));
  for (const s of st.onlyB) add('階段', '追加', undefined, stText(s));

  // 設備: 読み取った設備は id が残る。自動で置いた設備（id が fi…）は読み取りではないので数えず、手で足したもの（fu…）は追加
  const byId = new Map(b.items.map((i) => [i[0], i]));
  const w = (i: ReadItem) => ITEM_WORD[i[1]] ?? i[1];
  for (const i of a.items) {
    const now = byId.get(i[0]);
    if (!now) add('設備', '削除', w(i));
    else if (now[1] !== i[1]) add('設備', '変更', w(i), w(now));
    else if (Math.hypot(now[2] - i[2], now[3] - i[3]) > 150) add('設備', '変更', w(i), '位置');
  }
  for (const i of b.items) if (/^fu/.test(i[0])) add('設備', '追加', undefined, w(i));
}

/** 階どうしの似かた（階を消して番号が詰まったとき、どの階が残ったかを見る） */
const likeness = (a: ReadFloor, b: ReadFloor) => {
  const n = a.rooms.filter((r) => b.rooms.some((q) => q[0] === r[0] && iou(roomBox(q), roomBox(r)) > 0.7)).length;
  return n / Math.max(1, a.rooms.length) + (a.level === b.level ? 0.05 : 0);
};

export function diffRead(base: AsRead, now: AsRead): Correction[] {
  const out: Correction[] = [];
  const sameLevels = base.floors.length === now.floors.length && base.floors.every((f) => now.floors.some((g) => g.level === f.level));
  const fl = pair(base.floors, now.floors, (a, b) => (sameLevels ? (a.level === b.level ? 1 : 0) : likeness(a, b)));
  for (const [a, b] of fl.pairs.sort((p, q) => p[1].level - q[1].level)) diffFloor(a, b, out);
  for (const f of fl.onlyA) out.push({ kind: '階', change: '削除', level: f.level, from: `${f.rooms.length} 室` });
  for (const f of fl.onlyB) out.push({ kind: '階', change: '追加', level: f.level, to: `${f.rooms.length} 室` });
  return out;
}

/** 人が直した所。控えの無い（前の版で保存した）プロジェクトは null */
export function corrections(model: BuildingModel): Correction[] | null {
  const base = model.report?.asRead;
  return base ? diffRead(base, snapshotRead(model)) : null;
}

export type CorrectionCounts = Record<CorrectionKind, Record<CorrectionChange, number>>;
export function countCorrections(list: Correction[]): CorrectionCounts {
  const c = Object.fromEntries(CORRECTION_KINDS.map((k) => [k, { 追加: 0, 削除: 0, 変更: 0 }])) as CorrectionCounts;
  for (const x of list) c[x.kind][x.change]++;
  return c;
}

export interface ReadingRecord {
  format: typeof RECORD_FORMAT;
  /** 保存した日（時刻は入れない） */
  date: string;
  /** 図面の読み方（どんな図面で間違えたかの手がかり。図面そのもの・名前は入れない） */
  drawing: { floors: number; rooms: number; scale: number | null; scaleSource: string; module?: number };
  counts: CorrectionCounts;
  corrections: Correction[];
  /** 平面図の印: 理由ごとに、いま残っている数と「合っている」を押した数（印の当たり具合を量る） */
  marks: Partial<Record<DoubtRule, { open: number; ok: number }>>;
}

export function buildRecord(model: BuildingModel, today = new Date()): ReadingRecord | null {
  const list = corrections(model);
  if (!list) return null;
  const marks: ReadingRecord['marks'] = {};
  const m = (r: string) => (marks[r as DoubtRule] ??= { open: 0, ok: 0 });
  for (const d of readingDoubts(model)) m(d.rule).open++;
  for (const k of Object.keys(model.confirmed ?? {})) if (k.startsWith(DOUBT_PREFIX)) m(k.split(':')[2]).ok++;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return {
    format: RECORD_FORMAT,
    date: `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`,
    drawing: { floors: model.floors.length, rooms: model.floors.reduce((s, f) => s + f.rooms.length, 0), scale: model.report.scaleDenominator, scaleSource: model.report.scaleSource, ...(model.module?.size ? { module: model.module.size } : {}) },
    counts: countCorrections(list),
    corrections: list,
    marks,
  };
}
