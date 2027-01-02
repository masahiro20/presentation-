/**
 * 室名テキストの解釈
 */
import type { RoomType } from '../core/types';
import { readingOn } from './readingSwitches';

/**
 * カタカナのあとの長音を、横棒の別の文字（全角ハイフン・ダッシュ・マイナスなど。CAD の書体・打ち間違い）で書いた文字を「ー」に直す。
 * 「ランドリ－」が用途の分からない部屋になっていた。次が数字・英字のときは番号の区切り（タイプ－2）なので直さない
 */
export function fixLongVowel(s: string): string {
  if ((globalThis as { __NO_LONG_VOWEL?: boolean }).__NO_LONG_VOWEL) return s;
  return s.replace(/([ァ-ヺｦ-ﾟ])[－‐‑‒–—―−─-](?![\s0-9０-９A-Za-zＡ-Ｚａ-ｚ①-⑳])/g, '$1ー');
}

export function normalizeText(s: string): string {
  return fixLongVowel(s)
    // 半角カナ（ﾗﾝﾄﾞﾘｰ など）は全角に
    .replace(/[\uff61-\uff9f]+/g, (m) => m.normalize('NFKC'))
    .replace(/[０-９Ａ-Ｚａ-ｚ．，：／＝（）]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .toUpperCase();
}

const RULES: [RegExp, RoomType][] = [
  [/吹抜|吹き抜け|VOID/, 'void'],
  [/中庭|坪庭|光庭|ライトコート|COURT|^庭[①-⑳0-9]*$/, 'balcony'],
  // 英語だけで書く図面の室名（normalizeText は大文字にして空白を取る）。家具・注記の語と紛れないよう、名前の全体が合うものだけ
  [/^(SHOES?|ENTRANCE)CLOSET$|^SHOESBOX$/, 'storage'],
  [/^(MASTER|FAMILY|WALK-?IN)?CLOSET\d*$|^CLO\.$/, 'closet'],
  [/^POWDERROOM\d*$|^DRY(ING)?ROOM$|^LAVATORY$|^LAVA?\.?$|^WASHROOM$/, 'washroom'],
  [/^RESTROOM$/, 'toilet'],
  [/^(ENT\.?)?DOMA$|^ENTRY$/, 'entrance'],
  [/^CORRIDOR$/, 'hall'],
  [/^(MAIN|MASTER)ROOM$|^ROOM-?[A-Z\d]$/, 'bedroom'],
  [/^LIV\.?$|^LIVE\.$/, 'living'],
  // 収納系は「〇〇クローゼット」「土間収納」など他の語を含むので先に判定
  [/土間収納|シューズ(クローク|クローゼット|イン|ボックス)?|^S\.?I\.?C|^S\.?C\.?L|^S\.?C$|^S\.?B$|玄関収納/, 'storage'],
  [/パントリー|PANTRY|^PAN$|^P\.?T$|食品庫/, 'storage'],
  [/ファミリークローゼット|ファミクロ|^F[.\-]?C\.?L|^F\.?C$/, 'closet'],
  [/W\.?I\.?C|W\.?I\.?C\.?L|ウォークイン|ウォーク・イン|W[.\-]?C\.?L|クローゼット|クロゼット|^CL\d*$|^C\.?L\d*$|^CLO$|押入|押し入れ|床の間|仏間|^物$|^収$|ロッカー/, 'closet'],
  [/^L[.・]?D[.・]?K|LDK|リビング.*ダイニング.*キッチン/, 'ldk'],
  [/^L\.?D$|^LD\b|^LD\d|リビングダイニング|リビング・ダイニング/, 'ldk'],
  [/^D\.?K$|^DK\d|ダイニングキッチン/, 'dining'],
  [/リビング|居間|LIVING|^L$|ファミリースペース|くつろぎ/, 'living'],
  [/ダイニング|食堂|DINING|^D$/, 'dining'],
  [/キッチン|台所|KITCHEN|^K$|^KIT$/, 'kitchen'],
  [/和室|座敷|客間|茶の間|茶室|畳コーナー|畳スペース|タタミ|小上がり|小上り|^畳$/, 'japanese'],
  [/子供|子ども|こども|キッズ|子室|KIDS|CHILD/, 'kids'],
  [/主寝室|寝室|ベッドルーム|MBR|BEDROOM|^BR\d*$|^B\.?R\d*$/, 'bedroom'],
  [/洋室|個室|^室\d*$|^居室|ゲストルーム|GUEST/, 'bedroom'],
  [/書斎|ワーク|スタディ|STUDY|^DEN$|趣味|ヌック|NOOK|テレワーク|WORK|ライブラリー|シアター|PCコーナー|ママコーナー|パパコーナー|アトリエ/, 'study'],
  [/ファミリーホール|セカンドリビング|フリースペース|多目的|プレイルーム|ファミリールーム/, 'living'],
  [/パウダー|サンルーム|ランドリールーム/, 'washroom'],
  [/ウォークスルー|W\.?T\.?C/, 'closet'],
  [/クローク|ワインセラー|備蓄|(ホール|廊下|通路|階段下|洗面|トイレ)収納/, 'storage'],
  [/リモステ|リモート|ワークスペース|仕事(部屋|場|室|スペース|コーナー)|オフィス|事務(室|所|スペース)|SOHO|勉強|学習|自習|ミシン|裁縫|漫画|マンガ|コミック|読書|図書|ゲーム|ホビー|プラモ|模型|コレクション/, 'study'],
  [/シャワー/, 'bath'],
  [/浴室|バスルーム|^バス$|風呂|^UB$|^U\.?B$|ユニットバス|BATH|^浴$/, 'bath'],
  [/洗面|脱衣|ランドリー|家事室|サニタリー|UTILITY|ユーティリティ|^UT$|^U\.?T$|洗濯|^洗$|LAUNDRY|ドレッサー|身支度/, 'washroom'],
  [/トイレ|便所|^W\.?C$|TOILET|^WC\d*$|^トイ$|化粧室/, 'toilet'],
  // 玄関ホールは床のある通路（土間の玄関とは別）
  [/玄関ホール|玄関ﾎｰﾙ/, 'hall'],
  [/玄関|エントランス|土間|ENTRANCE|^ENT$/, 'entrance'],
  [/ホール|廊下|HALL|ろうか|通路|縁側|エンガワ/, 'hall'],
  [/階段|STAIRS?/, 'stairs'],
  // 外構: 家の外に置く物置・カーポート・駐車場・デッキ・テラス（「ルーフテラス」「インナーテラス」は 2 階のバルコニー）
  [/外部物置|屋外物置|外物置|物置小屋|ストックヤード|サイクルポート|駐輪/, 'shed'],
  [/納戸|物入|収納|^S$|^P\.?S$|物置|倉庫|STORAGE|^収$|ロフト|LOFT|小屋裏|グルニエ|^ST$/, 'storage'],
  [/カーポート|CARPORT/, 'carport'],
  [/駐車場|駐車スペース|パーキング|PARKING/, 'parking'],
  [/ウッドデッキ|^デッキ|DECK/, 'deck'],
  [/^テラス|タイルテラス|TERRACE/, 'terrace'],
  [/バルコニー|ベランダ|テラス|ルーフバルコニー|デッキ|BALCONY|屋上|インナーバルコニー|ガーデン|ルーフ|^OPEN$|物干/, 'balcony'],
  [/ポーチ|PORCH|^庇$|^軒下$|^軒$/, 'porch'],
  [/ガレージ|車庫|ビルトイン|GARAGE/, 'garage'],
];

/** 英字だけで部屋を書く図面の略号（スイッチ roomNames）。LR は、洗面・浴室の並びにある小さな洗濯室（広ければ居間: assemble.ts） */
const ABBREVIATIONS: [RegExp, RoomType][] = [
  [/^P\.?R\.?$|^L\.?R\.?$|^LAUN\.?$/, 'washroom'],
  [/^BALC?\.?$|^VERANDA$/, 'balcony'],
  [/^TER\.?$/, 'terrace'],
  [/^STO\.?$|^STOR\.?$/, 'storage'],
  [/^GAR\.?$/, 'garage'],
  [/^M\.?B\.?R\.?$/, 'bedroom'],
];

export function classifyRoomName(raw: string): RoomType | null {
  const s = normalizeText(raw);
  if (!s) return null;
  for (const [re, t] of RULES) if (re.test(s)) return t;
  if (readingOn('roomNames')) {
    // 「BR-4」「DS-2」のように、ハイフンで番号を付けた略号。英字だけで書く図面の略号（PR = 化粧室・BAL = バルコニー など）
    let core = s.replace(/[（(].*$/, '').replace(/[-－‐‑–—−]\d{1,2}$/, '');
    // 「W・I・C」「S・I・C」の中黒
    if (/^[A-Z](・[A-Z])+$/.test(core)) core = core.replace(/・/g, '');
    for (const [re, t] of ABBREVIATIONS) if (re.test(core)) return t;
    if (core !== s && core.length >= 2 && !isShaftName(core)) for (const [re, t] of RULES) if (re.test(core)) return t;
  }
  // 番号の付いた略号（「UB②」「UB1」「FC2」）は、番号を外して見る（二世帯の図面の浴室が、隣から推定した「パントリー」になっていた）。
  // 1 文字の略号（S1・K2）は柱や窓の符号と紛れるので見ない。切り替え: globalThis.__NO_NAME_SUFFIX
  const base = (globalThis as { __NO_NAME_SUFFIX?: boolean }).__NO_NAME_SUFFIX ? s : s.replace(/[（(]?(\d{1,2}|[①-⑳])[)）]?$/, '');
  if (base !== s && base.length >= 2) for (const [re, t] of RULES) if (re.test(base)) return t;
  return null;
}

/** 室名の辞書の言葉が、文字（normalizeText 済み）の何字目で終わるか（いちばん後ろ）。辞書の言葉が無ければ -1 */
export function roomWordEnd(n: string): number {
  let end = -1;
  for (const [re] of RULES) for (const m of n.matchAll(new RegExp(re.source, 'g'))) end = Math.max(end, m.index + m[0].length);
  return end;
}

/**
 * 用途ははっきりしているが、家具・仕上げの決まりを持つ部屋の種類には当てはめない部屋（種類は other のまま）:
 * ペット室・猫部屋・ジム・音楽室（歌部屋）・サウナ・店舗・EV など。
 * 名前は読めているので「用途の分からない部屋」には数えず、内観では照明だけ付ける（机やベッドは置かない）
 */
const SPECIAL_ROOM = /ペット|猫|ネコ|犬|ドッグ|キャット|ジム|GYM|トレーニング|フィットネス|筋トレ|ヨガ|音楽|楽器|ピアノ|防音|歌|カラオケ|スタジオ|オーディオ|ダンス|サウナ|店舗|ショップ|診察|待合|教室|サロン|工房|機械室|設備室|電気室|^EV$|^ELV$|エレベーター?/;

/** 配管・ダクトの縦穴（PS・DS・EPS・MB）の字。区画は parser/shaftBox.ts。切り替え: globalThis.__NO_SHAFT */
export function isShaftName(str: string): boolean {
  if ((globalThis as { __NO_SHAFT?: boolean }).__NO_SHAFT) return false;
  const s = str.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  return /^(P\.?S|D\.?S|E\.?P\.?S|M\.?B)\.?$/.test(readingOn('roomNames') ? s.replace(/[-‐‑–—−]\d{1,2}$/, '') : s);
}

export function isSpecialRoomName(raw: string): boolean {
  return SPECIAL_ROOM.test(normalizeText(raw)) || isShaftName(raw);
}

/** 「20.0帖」「6畳」「12.5J」「16.56㎡」 */
export function parseAreaLabel(raw: string): { tatami?: number; m2?: number } | null {
  const s = normalizeText(raw);
  let m = /(\d+(?:\.\d+)?)(?:帖|畳|J|じょう|ジョウ)/.exec(s);
  if (m) return { tatami: parseFloat(m[1]) };
  m = /(\d+(?:\.\d+)?)(?:㎡|M2|M²|平米)/.exec(s);
  if (m) return { m2: parseFloat(m[1]) };
  return null;
}

export function parseStairMark(raw: string): 'up' | 'down' | null {
  const s = normalizeText(raw);
  if (/^(UP|上り?|↑)$/.test(s)) return 'up';
  if (/^(DN|DOWN|下り?|↓)$/.test(s)) return 'down';
  return null;
}

/**
 * 地下の見出し → 階の番号（地下 1 階 = 0、地下 2 階 = −1。core/basement.ts の決まり）。
 * 「地下1階平面図」「地下一階」「B1F」「B1階」「BF」「地階平面図」「半地下」「ガレージ階」「車庫階」。地下でなければ null
 */
export function parseBasementTitle(raw: string): number | null {
  const s = normalizeText(raw);
  const num: Record<string, number> = { 一: 1, 二: 2, 三: 3 };
  let m = /地下([1-3一二三])?階/.exec(s);
  if (m) return 1 - (m[1] ? (num[m[1]] ?? parseInt(m[1], 10)) : 1);
  m = /(?:^|[^A-Z0-9])B([1-3])?(?:F|FL|階)(?:平面|PLAN|$)/.exec(s);
  if (m) return 1 - (m[1] ? parseInt(m[1], 10) : 1);
  if (/地階|半地下/.test(s)) return 0;
  if (/(?:ガレージ|車庫|駐車場)階/.test(s)) return 0;
  return null;
}

/** 見出しが「ガレージ階」「車庫階」（地下とは書いていない。1 階の見出しが別に無ければ、その階が 1 階） */
export function isGarageFloorTitle(raw: string): boolean {
  const s = normalizeText(raw);
  return /(?:ガレージ|車庫|駐車場)階/.test(s) && !/地下|地階|半地下|(?:^|[^A-Z0-9])B[1-3]?(?:F|FL|階)/.test(s);
}

/**
 * 「地下」「1 階」「平面図」のように分かれて書き出された見出し: 「1 階」のすぐ左（同じ行）に「地下」「B」があれば地下の階にする。
 * level は parseFloorTitle の答え（1 以上）。t は見出しの文字、texts は同じページの文字
 */
export function withBasementPrefix<T extends { str: string; x: number; y: number; size: number; angle: number }>(level: number | null, t: T, texts: T[]): number | null {
  if (level == null || level < 1 || (globalThis as { __NO_BASEMENT_TITLE?: boolean }).__NO_BASEMENT_TITLE) return level;
  const ux = Math.cos(t.angle);
  const uy = Math.sin(t.angle);
  for (const q of texts) {
    if (q === t) continue;
    const dx = t.x - q.x;
    const dy = t.y - q.y;
    const along = dx * ux + dy * uy;
    const perp = Math.abs(-dx * uy + dy * ux);
    if (perp > t.size * 0.6 || along <= 0 || along > t.size * 4) continue;
    if (/^(地下|B|Ｂ)$/.test(normalizeText(q.str))) return 1 - level;
  }
  return level;
}

/** 「1階平面図」「2F」「１Ｆ平面図」→ 階数。地下は 0 以下（「地下1階平面図」「B1F」→ 0） */
export function parseFloorTitle(raw: string): number | null {
  const s = normalizeText(raw);
  // 地下の見出しを先に見る（「地下1階平面図」は、そのままだと「1階平面図」として 1 階になり、本当の 1 階と取り合っていた）
  if (!(globalThis as { __NO_BASEMENT_TITLE?: boolean }).__NO_BASEMENT_TITLE) {
    const b = parseBasementTitle(raw);
    if (b != null) return b;
  }
  const kanji: Record<string, number> = { 一: 1, 二: 2, 三: 3, 地下: -1 };
  let m = /([1-4])(?:階|F|FL)(?:平面|PLAN|$)/.exec(s);
  if (m) return parseInt(m[1], 10);
  m = /(一|二|三)階/.exec(s);
  if (m) return kanji[m[1]];
  m = /^([1-4])F$/.exec(s);
  if (m) return parseInt(m[1], 10);
  if (/屋根伏|ROOF/.test(s)) return null;
  return null;
}

/** サッシ記号の高さ記号 → 内法高さ (mm)。幅は上 3 桁 ×10 */
const SASH_HEIGHT: Record<string, number> = {
  '03': 370,
  '05': 570,
  '07': 770,
  '09': 970,
  '11': 1170,
  '13': 1370,
  '15': 1570,
  '18': 1830,
  '20': 2030,
  '22': 2230,
  '24': 2430,
};

/** 「16511」「07405」などのサッシ記号 → 幅・高さ (mm) */
export function parseSashCode(raw: string): { width: number; height: number } | null {
  const s = normalizeText(raw).replace(/^[A-Z]{1,2}[-・]?/, '');
  const m = /^(\d{3})(\d{2})$/.exec(s);
  if (!m) return null;
  const width = parseInt(m[1], 10) * 10;
  const height = SASH_HEIGHT[m[2]];
  if (!height || width < 300 || width > 4500) return null;
  return { width, height };
}

/** 「FL+2000」「FL+900」→ 床からの高さ (mm) */
export function parseFlOffset(raw: string): number | null {
  const s = normalizeText(raw);
  const m = /^FL\+?(\d{3,4})$/.exec(s);
  if (!m) return null;
  const v = parseInt(m[1], 10);
  return v >= 100 && v <= 2600 ? v : null;
}

/** 「14段」「１４段」→ 段数 */
export function parseStepCount(raw: string): number | null {
  const s = normalizeText(raw);
  const m = /^(\d{1,2})段$/.exec(s);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 8 && n <= 24 ? n : null;
}

/** 「開口」（建具の無い開口部）の注記 */
export function isOpenMark(raw: string): boolean {
  const s = normalizeText(raw);
  return /^開口(部)?$/.test(s) || /^(OPEN|W\/O)$/.test(s);
}

/** 「FIX」「引違」「片開」などの建具種別の注記 */
export function parseSashKind(raw: string): 'fix' | 'sliding' | 'swing' | null {
  const s = normalizeText(raw);
  if (/^FIX$|^はめ殺し$|^嵌め殺し$/.test(s)) return 'fix';
  if (/^引違い?$|^引き違い$|^引戸$|^引き戸$/.test(s)) return 'sliding';
  if (/^片開き?$|^両開き?$|^開き戸$/.test(s)) return 'swing';
  return null;
}
