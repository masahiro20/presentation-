/**
 * 部屋名の文字の仕分け: 室名と帖数がひとつになった文字を分け、室名の言葉を含む注記（仕上げ・天井・建具・設備）を外し、
 * 1 つの区画に入った室名のうち、部屋の説明でしかない後ろの名前を落とす。
 *
 *  1. 「洋室5.5帖」「中庭12.5帖」→ 室名と帖数に分ける（帖数は labels.ts の parseAreaLabel が同じ文字から読む）。
 *     1 字ずつ空けて書いた室名（「主 寝 室」）は詰める。切り替え: globalThis.__NO_NAME_AREA_SPLIT
 *  2. 日本語の複合語は最後の語が中身を表す。「駐車場勾配」「ガレージシャッター」「LD四方折上げ」「タタミ下OPEN」は、
 *     室名の言葉のあとに別の語が続くので、部屋ではなく勾配・建具・天井・段差の注記。切り替え: globalThis.__NO_NAME_HEAD
 *     - 後ろの語が仕上げ・納まりの言葉なら、室名にしない
 *     - 後ろの語が分からないだけのとき（「寝室まさと」）は、その区画にほかの室名が無いときだけ室名にする
 *  3. 同じ用途の室名が 2 つ入った区画で、片方の字が小さいもの（「和室」と「半帖タタミ」）は、部屋の中の物の説明。
 *     切り替え: globalThis.__NO_NAME_SIZE
 *  4. 広さ（帖数・㎡）がすぐ下に付いている名前が、その区画の代表。切り替え: globalThis.__NO_NAME_OWN_AREA
 */
import type { RoomType, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { normalizeText, roomWordEnd } from './labels';

const off = (k: string) => !!(globalThis as Record<string, unknown>)[k];

/** 室名に付いた帖数・㎡ を外す。帖数だけの文字・室名の無い文字はそのまま */
export function splitNameArea(s: string): string {
  if (off('__NO_NAME_AREA_SPLIT')) return s;
  // 1 字ずつ空けた室名（字のあいだが全部空いているものだけ。「洋室 A」のような語の区切りは残す）
  const tight = /^[^\x00-\x7f](?:[ \u3000]+[^\x00-\x7f]){1,5}$/.test(s) ? s.replace(/[ \u3000]+/g, '') : s;
  const m = /^(.*[^\d０-９.．,，約\s])\s*約?\s*[\d０-９]+(?:[.．][\d０-９]+)?\s*(?:帖|畳|㎡|m2|m²|[JＪ])$/i.exec(tight);
  // 「1.5帖」「2F6帖」のように、数字の前が室名でないものは分けない
  if (!m || !/[\u3040-\u30ff\u3400-\u9fff]{2}|[A-ZＡ-Ｚ]{2}/i.test(m[1]) || /[@×xX*＊＝=:：]$/.test(m[1])) return tight;
  return m[1].trim();
}

/** 室名の言葉のあとに続いてよい語（部屋の広がり・番号・使う人の区別） */
const ROOM_TAIL = /^ー?(将来|予定|け|げ|室|所|部屋|場|庫|内|側|用|スペース|コーナー|ルーム|エリア|ゾーン|区画|ホール|[東西南北上下左右中前奥]側?)*([A-Z0-9①-⑳]{1,2})?([（(・兼].*|[?？])?$/;
/** 仕上げ・納まり・建具・設備・天井・段差の言葉（室名の言葉のあとに来たら、その部屋の注記） */
const NOTE_TAIL = /(勾配|折り?上げ?|下げ|上げ|貼り?|張り?|塗り?|塗装|仕上げ?|仕様|設置|設け?る?|取付け?|造作|シャッター|パネル|ボウル|カウンター|排気|給気|換気|吸気|フード|局所|天井|床|壁|段差|段|框|OPEN|オープン|別途|既存|新設|撤去|参照|同[士様]|[をへ]|[ぁ-ん]*(いて|って))$/;

/**
 * 室名の辞書の言葉を含む文字の、最後の語が部屋か。
 *  room = 部屋の名前、note = 注記、weak = 後ろの語が分からない（ほかに室名が無ければ部屋の名前）
 */
export function nameHead(raw: string): 'room' | 'note' | 'weak' {
  if (off('__NO_NAME_HEAD')) return 'room';
  const n = normalizeText(raw);
  // 「浮かし収納：FL+300」: 付ける高さを書いた造作
  if (/[:：](FL|GL|CH|H|W|D|L)[=＝+＋\-−]?\d/.test(n)) return 'note';
  const end = roomWordEnd(n);
  if (end < 0 || end >= n.length) return 'room';
  const tail = n.slice(end);
  if (ROOM_TAIL.test(tail)) return 'room';
  // 「タタミ下OPEN」「キッチン排気・局所」
  if (NOTE_TAIL.test(tail)) return 'note';
  return 'weak';
}

export interface NameText {
  str: string;
  type: RoomType;
  size: number;
  x: number;
  y: number;
}

/** 広さの文字 a が、名前 n のすぐ下（同じ行の並び）に付いているか */
export function hasOwnArea(n: { str: string; x: number; y: number; size: number }, areas: { x: number; y: number }[]): boolean {
  if (off('__NO_NAME_OWN_AREA')) return false;
  return areas.some((a) => Math.hypot(a.x - n.x, a.y - n.y) <= n.size * 2.6);
}

/** 1 つの区画の室名から、注記でしかないものを外す（少なくとも 1 つは残す） */
export function dropDescriptors<T extends NameText>(names: T[]): T[] {
  if (names.length < 2) return names;
  let out = names;
  const strong = out.filter((n) => nameHead(n.str) === 'room');
  if (strong.length && strong.length < out.length) out = strong;
  if (!off('__NO_NAME_SIZE')) {
    const small = (n: T) => out.some((m) => m !== n && m.type === n.type && m.size > n.size * 1.12);
    out = out.filter((n) => !small(n));
  }
  return out;
}

/**
 * 「ワンちゃん洗い場」「〇〇ちゃんの部屋」は部屋の名前。「ワンちゃんが入ってこれない」「ワンちゃんのための」のように、
 * 「ちゃん」のあとに助詞が続いて部屋の言葉で終わらないものが説明文。切り替え: globalThis.__NO_CHAN_NAME
 */
export function chanSentence(n: string): boolean {
  if (!n.includes('ちゃん')) return false;
  if (off('__NO_CHAN_NAME')) return true;
  return /ちゃん[がはをにもでと]/.test(n) || (/ちゃんの/.test(n) && !/(部屋|室|スペース|コーナー|場所?|ルーム|ハウス)$/.test(n)) || n.length > 10;
}

/** 帖数の合う LDK の中の「畳コーナー」「小上がりコーナー」は、LDK の帖数に入っている場所の名前（KEEP_IN_LDK の例外）。切り替え: globalThis.__NO_LDK_CORNER */
export function cornerInLdk(name: string): boolean {
  return !off('__NO_LDK_CORNER') && /(コーナー|スペース)$/.test(normalizeText(name));
}

/**
 * 室名の文字が 1 つも無い区画で、名前に使える注記: 「下部物入」（床の高さの収納。壁で囲まれて、ほかに名前が無いとき）。
 * 切り替え: globalThis.__NO_LOWER_STORAGE_NAME
 * 「キッチンパネル貼り」は壁の仕上げの注記だが、ほかに名前の無い区画なら、そこがキッチン。切り替え: globalThis.__NO_PANEL_KITCHEN
 * maxM2 = この注記だけで名前を付けてよい広さの上限
 */
export function fallbackName(str: string): { str: string; type: RoomType; maxM2: number } | null {
  const n = normalizeText(str);
  if (!off('__NO_LOWER_STORAGE_NAME') && /^下部(物入|収納|クローゼット)$/.test(n)) return { str: n, type: 'storage', maxM2: 4 };
  if (!off('__NO_PANEL_KITCHEN') && /^(壁面?)?キッチンパネル(貼り?|張り?|設置)$/.test(n)) return { str: 'キッチン', type: 'kitchen', maxM2: 12 };
  return null;
}

/**
 * 区画が、吹抜の範囲（×印・囲みの線）を本当に覆っているか。吹抜をぐるりと囲む廊下は、頂点の平均が吹抜の中に落ち、
 * 広さも近いので、廊下のほうが「吹抜」、吹抜のほうが「ホール」と入れ替わっていた。切り替え: globalThis.__NO_VOID_COVER
 */
export function coversRect(poly: Vec2[], r: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  if (off('__NO_VOID_COVER')) return true;
  let n = 0;
  for (let i = 1; i < 10; i += 2) for (let j = 1; j < 10; j += 2) if (pointInPolygon({ x: r.minX + ((r.maxX - r.minX) * i) / 10, y: r.minY + ((r.maxY - r.minY) * j) / 10 }, poly)) n++;
  return n >= 13;
}
