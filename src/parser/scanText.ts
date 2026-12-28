/**
 * 画像の図面の文字: 文字の並びを探し、1 行ずつ文字認識にかける。
 *
 *  1. 長い縦横の線を消し、文字の大きさの塊だけを残す
 *  2. 横に並ぶ塊を 1 行に、縦に積まれた塊（縦の寸法線の数字）は 90° 回した 1 行にまとめる
 *  3. 1 行ずつ同じ高さに拡大・縮小して読む
 *  4. 図面の言葉（室名・帖数・寸法・階の見出し）として読めた物だけを文字として使う
 */
import type { RawText } from './pdfExtract';
import type { OcrEngine } from './scanOcr';
import { classifyRoomName, normalizeText, parseFloorTitle, parseStairMark } from './labels';
import { readShort } from './scanShort';
import { readSteps } from './scanSteps';
import { chooseTurn, sampleLines, turnBack, turnGray } from './scanTurn';
import { bars, eachBlob, isBlurred } from './scanVector';

/** 決まりごとの切り替え（globalThis.__NO_SCAN_◯◯ = true で前の動き） */
const off = (name: 'MEND' | 'FAINT' | 'STACK' | 'RATIO' | 'SHORT' | 'HEAD' | 'WORDS' | 'DASHES' | 'CROSS' | 'RAW' | 'TURN' | 'ROWS' | 'ORDER' | 'STEPS'): boolean => !!(globalThis as Record<string, unknown>)[`__NO_SCAN_${name}`];

export interface TextLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 90° 左へ回して書かれた文字（下から上へ読む） */
  upright: boolean;
  /** 字の並びの上下（設備の線が重なって、行の四角が字より高くなっているとき） */
  row?: [number, number];
}

/** 文字の並びを探す（画素の四角） */
export function findTextLines(gray: Uint8Array, w: number, h: number, scale: number): { lines: TextLine[]; ink: Uint8Array; blobs: TextLine[] } {
  const mm = (scale * 72) / 25.4;
  const bin = new Uint8Array(w * h);
  // 100dpi ほどで撮った図面の字は、細い画が薄い灰色に写る
  const dark = !off('FAINT') && isBlurred(gray, w, h) ? 185 : 150;
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < dark ? 1 : 0;
  for (const hor of [true, false])
    for (const b of bars(bin, w, h, hor, Math.round(4.6 * mm), Math.round(4 * mm), 1)) {
      const hw = b.d / 2 + 1;
      const o0 = Math.max(0, Math.floor(b.o - hw));
      const o1 = Math.min(hor ? h : w, Math.ceil(b.o + hw));
      const at = (o: number, t: number) => o >= 0 && o < (hor ? h : w) && bin[hor ? o * w + t : t * w + o];
      const thin = !off('CROSS') && b.d < 0.5 * mm;
      for (let t = b.t0; t < b.t1; t++) {
        // 細い線の上に字が乗っているとき、線をまたぐ字の画は残す（「寝」「物」の上半分が、線といっしょに消えていた）
        if (thin && at(o0 - 1, t) && at(o0 - 2, t) && at(o1, t) && at(o1 + 1, t)) continue;
        for (let o = o0; o < o1; o++) bin[hor ? o * w + t : t * w + o] = 0;
      }
    }
  const cs: TextLine[] = [];
  eachBlob(bin, w, h, (px, x0, y0, x1, y1) => {
    const a = Math.max(x1 - x0, y1 - y0) + 1;
    if (a > 5 * mm || a < 0.35 * mm || px.length < 4) {
      for (const i of px) bin[i] = 0;
      return;
    }
    cs.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, upright: false });
  });
  const group = (items: TextLine[], hor: boolean, space = 0.75): TextLine[] => {
    const lo = hor ? 'y0' : 'x0';
    const hi = hor ? 'y1' : 'x1';
    const s = hor ? 'x0' : 'y0';
    const e = hor ? 'x1' : 'y1';
    const parent = items.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const ord = items.map((_, i) => i).sort((i, j) => items[i][s] - items[j][s]);
    const H = (a: TextLine) => Math.max(a[hi] - a[lo], Math.min(a[e] - a[s], 3 * mm));
    for (let p = 0; p < ord.length; p++) {
      const a = items[ord[p]];
      for (let q = p + 1; q < ord.length; q++) {
        const b = items[ord[q]];
        if (b[s] - a[e] > 3 * mm) {
          if (b[s] - a[s] > 9 * mm) break;
          continue;
        }
        const t = Math.max(H(a), H(b));
        if (b[s] - a[e] > t * space) continue;
        // 間の広い字は、同じ高さの物どうしだけ（となりの家具の線とつながない）
        if (space > 1 && Math.max(a[hi] - a[lo], b[hi] - b[lo]) > 1.6 * Math.min(a[hi] - a[lo], b[hi] - b[lo])) continue;
        const ov = Math.min(a[hi], b[hi]) - Math.max(a[lo], b[lo]);
        if (ov < 0.45 * Math.min(a[hi] - a[lo], b[hi] - b[lo]) || ov <= 0) continue;
        parent[find(ord[p])] = find(ord[q]);
      }
    }
    const by = new Map<number, TextLine>();
    items.forEach((c, i) => {
      const g = by.get(find(i));
      if (!g) by.set(find(i), { ...c });
      else {
        g.x0 = Math.min(g.x0, c.x0);
        g.y0 = Math.min(g.y0, c.y0);
        g.x1 = Math.max(g.x1, c.x1);
        g.y1 = Math.max(g.y1, c.y1);
      }
    });
    return [...by.values()];
  };
  const wide = (g: TextLine) => g.x1 - g.x0 >= 1.5 * (g.y1 - g.y0);
  const hs = group(cs, true);
  // 塊 1 つだけの「行」は、縦の寸法線の数字（寝かせた「0」「5」）のことが多い。先に縦の並びへ回し、余れば最後に横の行として見る
  const alone = (g: TextLine) => !off('STACK') && cs.some((c) => c.x0 === g.x0 && c.x1 === g.x1 && c.y0 === g.y0 && c.y1 === g.y1);
  const out = hs.filter((g) => wide(g) && !alone(g));
  // 桁の点のあとの空きが広い数字（「1, 365」）: 行の頭の少し左に離れた 1 文字を、行に含める
  const lead = (g: TextLine, hor: boolean) => {
    const T = hor ? g.y1 - g.y0 : g.x1 - g.x0;
    for (const c of cs) {
      const gap = hor ? g.x0 - c.x1 : c.y0 - g.y1;
      if (gap < 0 || gap > 1.25 * T) continue;
      const [size, len, ov] = hor ? [c.y1 - c.y0, c.x1 - c.x0, Math.min(c.y1, g.y1) - Math.max(c.y0, g.y0)] : [c.x1 - c.x0, c.y1 - c.y0, Math.min(c.x1, g.x1) - Math.max(c.x0, g.x0)];
      if (size < 0.75 * T || size > 1.25 * T || len > T || ov < 0.7 * T) continue;
      if (hor) g.x0 = c.x0;
      else g.y1 = c.y1;
      break;
    }
  };
  for (const g of out) lead(g, true);
  // 横に並ばなかった塊: 縦に積まれていれば、回して書かれた数字。残りは、字の間の広い・2 文字だけの名前（U B・CL）
  const inside = (c: TextLine) => out.some((g) => c.x0 >= g.x0 - 1 && c.x1 <= g.x1 + 1 && c.y0 >= g.y0 - 1 && c.y1 <= g.y1 + 1);
  for (const g of group(cs.filter((c) => !inside(c)), false)) if (g.y1 - g.y0 >= 1.8 * (g.x1 - g.x0)) {
    const v = { ...g, upright: true };
    lead(v, false);
    out.push(v);
  }
  for (const g of group(cs.filter((c) => !inside(c)), true, 1.6)) if (g.x1 - g.x0 >= 1.05 * (g.y1 - g.y0)) out.push(g);
  const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  for (const g of out) {
    if (g.upright) continue;
    const mem = cs.filter((c) => c.x0 >= g.x0 && c.x1 <= g.x1 && c.y0 >= g.y0 && c.y1 <= g.y1 && c.y1 - c.y0 >= 0.2 * (g.y1 - g.y0));
    if (mem.length < 3) continue;
    const row: [number, number] = [mid(mem.map((c) => c.y0)) - 1, mid(mem.map((c) => c.y1)) + 1];
    if (row[1] - row[0] >= 1.1 * mm && g.y1 - g.y0 > 1.3 * (row[1] - row[0])) g.row = row;
  }
  const fits = out.filter((g) => {
    const T = g.upright ? g.x1 - g.x0 : g.y1 - g.y0;
    const L = g.upright ? g.y1 - g.y0 : g.x1 - g.x0;
    return T >= 1.1 * mm && T <= 6 * mm && L >= 1.4 * mm;
  });
  const rows = off('ROWS') ? fits : fits.flatMap((g) => splitRows(g, bin, w, 1.3 * mm));
  return { ink: bin, blobs: cs, lines: off('ORDER') ? rows : likelyFirst(rows, cs, bin, w, mm) };
}

/** 室名と、そのすぐ下の「CH=2500」が 1 つの四角になったものを、間の白い所で分ける */
export function splitRows(g: TextLine, ink: Uint8Array, w: number, least: number): TextLine[] {
  const hor = !g.upright;
  const [a0, a1, b0, b1] = hor ? [g.y0, g.y1, g.x0, g.x1] : [g.x0, g.x1, g.y0, g.y1];
  if (a1 - a0 < 2 * least) return [g];
  const n = Array.from({ length: a1 - a0 }, (_, i) => {
    let k = 0;
    for (let b = b0; b < b1; b++) k += ink[hor ? (a0 + i) * w + b : b * w + a0 + i];
    return k;
  });
  const few = Math.max(1, 0.02 * (b1 - b0));
  // いちばん真ん中に近い白い行
  let cut = -1;
  for (let i = Math.ceil(least); i <= a1 - a0 - least; i++) if (n[i] <= few && (cut < 0 || Math.abs(i - n.length / 2) < Math.abs(cut - n.length / 2))) cut = i;
  if (cut < 0) return [g];
  const part = (from: number, to: number): TextLine[] => {
    let [lo, hi, s, e] = [to, from, b1, b0];
    for (let a = from; a < to; a++)
      for (let b = b0; b < b1; b++)
        if (ink[hor ? a * w + b : b * w + a]) {
          lo = Math.min(lo, a);
          hi = Math.max(hi, a + 1);
          s = Math.min(s, b);
          e = Math.max(e, b + 1);
        }
    if (hi - lo < 0.7 * least || e - s < least) return [];
    return [hor ? { x0: s, x1: e, y0: lo, y1: hi, upright: false } : { x0: lo, x1: hi, y0: s, y1: e, upright: true }];
  };
  const parts = [...part(a0, a0 + cut), ...part(a0 + cut, a1)];
  return parts.length === 2 ? parts.flatMap((q) => splitRows(q, ink, w, least)) : [g];
}

/** 読む数には限りがあるので、字らしい並び（同じ高さの塊がいくつも並ぶ・ほどよい濃さ）を先に読む */
function likelyFirst(lines: TextLine[], blobs: TextLine[], ink: Uint8Array, w: number, mm: number): TextLine[] {
  const score = (g: TextLine) => {
    const T = g.upright ? g.x1 - g.x0 : g.y1 - g.y0;
    const L = g.upright ? g.y1 - g.y0 : g.x1 - g.x0;
    let k = 0;
    for (let y = g.y0; y < g.y1; y++) for (let x = g.x0; x < g.x1; x++) k += ink[y * w + x];
    const d = k / ((g.x1 - g.x0) * (g.y1 - g.y0));
    let tall = 0;
    for (const c of blobs) if (c.x0 >= g.x0 && c.x1 <= g.x1 && c.y0 >= g.y0 && c.y1 <= g.y1 && (g.upright ? c.x1 - c.x0 : c.y1 - c.y0) >= 0.6 * T) tall++;
    return (tall >= 2 ? 2 : 0) + (d > 0.14 && d < 0.6 ? 1 : 0) + (T >= 1.3 * mm && T <= 3.8 * mm ? 1 : 0) + (L / T < 12 ? 1 : 0);
  };
  return lines
    .map((g, i) => ({ g, i, s: score(g) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((q) => q.g);
}

/** 図面の言葉としては受け取らなくても、字の行（線を起こすときに消す所）か。壁や寸法の長い線は「一 一 一」「ーー」と読めるので、それだけの行は字ではない */
export function isWriting(r: { text: string; conf: number }): boolean {
  const s = r.text.replace(off('DASHES') ? /\s/g : /[\s一ー二三工]/g, '');
  return r.conf >= 75 && /[ぁ-んァ-ヺ一-龥]{2}|\d{2}/.test(s);
}

/** 行の頭の前に離れて置かれた字（「( 3. 8帖 )」の「( 3.」。字の間が空いていて、行に入らなかった）まで、行を広げる。無ければ null */
export function widenHead(g: TextLine, blobs: TextLine[]): TextLine | null {
  const hor = !g.upright;
  const T = hor ? g.y1 - g.y0 : g.x1 - g.x0;
  const mid = hor ? (g.y0 + g.y1) / 2 : (g.x0 + g.x1) / 2;
  const v = { ...g };
  for (let k = 0; k < 5; k++) {
    let best: TextLine | null = null;
    let near = 1.2 * T;
    for (const c of blobs) {
      const gap = hor ? v.x0 - c.x1 : c.y0 - v.y1;
      const [size, len, m] = hor ? [c.y1 - c.y0, c.x1 - c.x0, (c.y0 + c.y1) / 2] : [c.x1 - c.x0, c.y1 - c.y0, (c.x0 + c.x1) / 2];
      if (gap < -0.1 * T || gap >= near || size > 1.6 * T || len > 1.2 * T || Math.abs(m - mid) > 0.62 * T) continue;
      [best, near] = [c, gap];
    }
    if (!best) break;
    [v.x0, v.x1] = hor ? [Math.min(v.x0, best.x0), Math.max(v.x1, best.x1)] : [v.x0, v.x1];
    [v.y0, v.y1] = hor ? [v.y0, v.y1] : [Math.min(v.y0, best.y0), Math.max(v.y1, best.y1)];
    // かっこ（背が高く幅の狭い塊）まで来たら終わり
    const [size, len] = hor ? [best.y1 - best.y0, best.x1 - best.x0] : [best.x1 - best.x0, best.y1 - best.y0];
    if (size > 0.95 * T && len < 0.45 * T && k > 0) break;
  }
  return v.x1 - v.x0 > g.x1 - g.x0 || v.y1 - v.y0 > g.y1 - g.y0 ? v : null;
}

/** 1 行を、字の高さ 40 画素の白地の画像に切り出す（文字のない所の線は消す） */
export function lineImage(gray: Uint8Array, ink: Uint8Array | null, w: number, h: number, g: TextLine, stretch = 1, blur = 1, textH = 40): { gray: Uint8Array; w: number; h: number } {
  const T = g.upright ? g.x1 - g.x0 : g.y1 - g.y0;
  const L = g.upright ? g.y1 - g.y0 : g.x1 - g.x0;
  const k = T / textH;
  const pad = 12;
  const W = Math.max(8, Math.round((L / k) * stretch)) + 2 * pad;
  const H = textH + 2 * pad;
  const out = new Uint8Array(W * H).fill(255);
  // 文字の画素から 2 画素より離れた所は紙とみなす
  const at = (x: number, y: number) => {
    const X = Math.round(x);
    const Y = Math.round(y);
    if (X < 0 || Y < 0 || X >= w || Y >= h) return 255;
    if (!ink) return gray[Y * w + X];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (X + dx >= 0 && Y + dy >= 0 && X + dx < w && Y + dy < h && ink[(Y + dy) * w + X + dx]) return gray[Y * w + X];
    return 255;
  };
  const lin = (x: number, y: number) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  for (let v = 0; v < H; v++)
    for (let u = 0; u < W; u++) {
      const a = ((u - pad + 0.5) * k) / stretch - 0.5;
      const b = (v - pad + 0.5) * k - 0.5;
      // 行の外（すぐ上・下の行の字の端、寸法線）は紙とみなす
      if (b < -1 || b > T + 1) continue;
      const val = g.upright ? lin(g.x0 + b, g.y1 - 1 - a) : lin(g.x0 + a, g.y0 + b);
      // 薄い字も黒くする
      out[v * W + u] = val >= 215 ? 255 : val <= 70 ? 0 : Math.round(((val - 70) / 145) * 255);
    }
  return { gray: soften(out, W, H, Math.max(1, Math.round(2 * ((0.9 * textH) / T) ** 2 * blur))), w: W, h: H };
}

/** 小さい字を引きのばしたときの階段状の輪郭をならす（ぎざぎざのままだと、数字を漢字・かなに読み違える） */
function soften(src: Uint8Array, w: number, h: number, times: number): Uint8Array {
  let a = src;
  for (let k = 0; k < Math.min(times, 40); k++) {
    const b = a.slice();
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        b[i] = (4 * a[i] + 2 * (a[i - 1] + a[i + 1] + a[i - w] + a[i + w]) + a[i - w - 1] + a[i - w + 1] + a[i + w - 1] + a[i + w + 1]) >> 4;
      }
    a = b;
  }
  return a;
}
/** 図面の室名としてよく使う言葉（読み違いを 1〜2 文字直すときの答え） */
const NAMES = [
  'LDK', 'リビング', 'ダイニング', 'キッチン', 'パントリー', '食品庫', '玄関', '玄関ホール', '玄関収納', 'ホール', '廊下', '土間収納', 'シューズクローク', 'シューズクローゼット', 'クローゼット',
  'ウォークインクローゼット', 'ウォークイン', 'ファミリークローゼット', '収納', '納戸', '物入', '押入', '階段下収納', '洗面', '洗面所', '洗面室', '居間', '台所', 'テラス', 'クロゼット', '洗面脱衣室', '洗面脱衣', '脱衣室', '脱衣所', '脱衣', '脱衣ランドリー', 'ランドリー',
  'ランドリールーム', '浴室', 'トイレ', '便所', '主寝室', '寝室', '洋室', '和室', '子供室', '子ども部屋', '書斎', 'ワークスペース', '吹抜', '吹き抜け', '上部吹抜', '上部吹抜け', 'バルコニー', 'ポーチ', '玄関ポーチ', 'ガレージ', '車庫', '中庭', 'ウッドデッキ',
  '階段', '高天井', 'カーポート', 'ロフト', '小屋裏収納', 'ファミリースペース', 'フリースペース', 'サンルーム', '家事室', 'リビングダイニング',
];
/** 1〜2 文字の読み違いを直すとき・はっきり読めたときに使う、もう少し珍しい名前 */
const MORE = ['ユーティリティ', 'ユーティリティー', '倉庫', 'サウナ', '応接室', '予備室', 'インナーバルコニー', 'セカンドリビング', '脱衣ランドリールーム', '駐車場', '客間', '仏間', '広縁', '縁側', '書庫', '多目的室', '勝手口'];
const words = (): string[] => (off('WORDS') ? NAMES : [...NAMES, ...MORE]);
const known = (s: string): boolean => words().includes(s);
/** 英字の略した名前（1 文字違えば別の部屋なので、そのまま読めたときだけ） */
const SHORT = /^(LDK|LD|DK|UB|FC|FCL|CL|WIC|W\.I\.C|SIC|S\.I\.C|SCL|SC|WC|WTC|PS|DEN)$/;

/** 図面の漢字 2 文字の名前で、片方の字だけで決まるもの（1 文字目, 2 文字目）。後ろは、同じ字で別の言葉になる相手 */
const PAIRS: [RegExp, string][] = [
  [/^(玄[一-龥]|[一-龥]関)$/, '玄関'],
  [/^(収[一-龥]|[一-龥]納)$/, '収納'],
  [/^(書[一-龥]|[一-龥]斎)$/, '書斎'],
  [/^(吹[一-龥]|[一-龥]抜)$/, '吹抜'],
  [/^廊[一-龥]$/, '廊下'],
  [/^物(?![干千置品])[一-龥]$/, '物入'],
  [/^階(?![下高数])[一-龥]$/, '階段'],
  [/^脱衣(?!所)[一-龥]$/, '脱衣室'],
  // 「L」は「し」、「B」は「巳」「8」に読めやすい
  [/^([しレ|Il1古][DＤ]K|LD[ド下])$/, 'LDK'],
  [/^(U巳|し巳|しB巳|UB巳|UBB|U8|UB1[0-9]1[0-9])$/, 'UB'],
];

/** 小さい・にじんだ字の読み違いを、図面の言葉に戻す（前後に付いた線の切れ端を外し、名前の片方の字だけで決まるものを直す） */
function mendWord(raw: string, conf: number): string | null {
  const parts = raw
    .replace(/[^0-9A-Za-zぁ-んァ-ヺー一-龥①-⑳・\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t && !/^[ー一・]+$/.test(t));
  const known = (t: string) => {
    if (t.length >= 2 && NAMES.includes(t.replace(/[①-⑳]$/, ''))) return t;
    return PAIRS.find(([re]) => re.test(t))?.[1] ?? null;
  };
  const all = known(parts.join(''));
  if (all) return conf >= (all.length === 2 ? 5 : 15) ? all : null;
  if (parts.length < 2 || conf < 30) return null;
  // はっきり読めた漢字が付いているときは、線の切れ端ではなく別の言葉（「断熱玄関」「浴室換気」）
  const scrap = (t: string) => t.length === 1 && (conf < 70 || !/[一-龥]/.test(t));
  const cut = (t: string[]) => (NAMES.includes(t.join('')) ? t.join('') : null);
  return (scrap(parts[0]) ? cut(parts.slice(1)) : null) ?? (scrap(parts[parts.length - 1]) ? cut(parts.slice(0, -1)) : null);
}

/** 文字の置き換え・抜け・余りの数 */
function editDistance(a: string[], b: string[]): number {
  let row = b.map((_, j) => j + 1);
  row.unshift(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/**
 * 読めた文字を、図面の言葉に直す。図面の言葉でなければ null
 * @returns fixed: 文字を直して読んだ（元の文字のままでは部屋の名前にならない）
 */
export function planWord(raw: string, conf: number): { str: string; fixed?: boolean } | null {
  const spaced = raw.replace(/[０-９Ａ-Ｚａ-ｚ．，：／＝（）]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim();
  const s = normalizeText(raw).replace(/[|_'"`~]/g, '');
  if (!s) return null;
  // 縮尺（「1/100」の斜線は 7 に読めやすい。桁の点の無い 17100 は寸法ではない）
  if (!off('RATIO')) {
    const r = /^(?:S[=:]?)?17(50|60|75|80|100|200)$/.exec(spaced.replace(/\s/g, ''));
    if (r && conf >= 45 && !/[.,]/.test(spaced)) return { str: `1/${r[1]}` };
    const t = /(?:平面図|設備図|縮尺)\(?(?:S[=:])?1\/(50|60|75|80|100|200)\)?$/.exec(s);
    if (t && conf >= 70) return { str: s };
    const u = /^(?:S[=:])?1\/(50|60|75|80|100|200)$/.exec(s);
    if (u && conf >= 30) return { str: `${u[1] === '75' || u[1] === '80' ? 'S=' : ''}1/${u[1]}` };
  }
  // 寸法（「7. 735」「2, 048」「10 759」の区切りは桁の点）
  let m = /^(\d{1,2})\s?[.,\s]+\s?(\d{3})$/.exec(spaced);
  if (m && conf >= 50) return { str: `${m[1]},${m[2]}` };
  if (/^\d{3}$/.test(spaced) && conf >= 80 && +spaced >= 300) return { str: spaced };
  // 帖数（小数点が空きになって読めることが多い）。片側のかっこだけのものは、頭の数字が欠けている
  const tidy = off('HEAD') ? spaced : spaced.replace(/^[「『|\s]+\(/, '(').replace(/\)[」』|\s]+$/, ')');
  m = /^\(?\s?(\d{1,2})(?:\s?[.,\s]\s?(\d))?\s?[帖畳貼]\s?\)?$/.exec(tidy);
  if (m && conf >= 60 && /^\(/.test(tidy) === /\)$/.test(tidy)) return { str: `${m[1]}${m[2] ? `.${m[2]}` : ''}帖` };
  // かっこ付きの「数字＋漢字 1 文字」は、帖の読み違い（図面でこの形になるのは帖数だけ）
  m = /^\(\s?(\d{1,2})(?:\s?[.,\s]\s?(\d))?\s?[一-龥]{1,2}\s?\)$/.exec(spaced);
  if (m && conf >= 45 && !/[人台室階]/.test(spaced)) return { str: `${m[1]}${m[2] ? `.${m[2]}` : ''}帖` };
  // 室名の前後に、線の切れ端が 1 文字ぶん付いて読めている（「し LDK」）
  m = /^(?:[^A-Z\s]\s)?(LDK|WIC|SIC)(?:\s[^A-Z\s\d])?$/.exec(spaced.replace(/[|_'"`~]/g, ''));
  if (m && conf >= 55) return { str: m[1] };
  m = /^(?:S=)?1\/(\d{2,3})$/.exec(s);
  if (m && conf >= 70) return { str: `1/${m[1]}` };
  if (parseFloorTitle(s) != null && conf >= 70 && /階|平面|PLAN/.test(s)) return { str: s };
  if (parseStairMark(s) && conf >= 70) return { str: s };
  if (SHORT.test(s)) return conf >= 55 ? { str: s } : null;
  const core = s.replace(/[①-⑳\d]+$/, '');
  const no = s.slice(core.length);
  if (known(core)) return conf >= [0, 60, 32, 15][Math.min(3, core.length)] ? { str: s } : null;
  // 便器の線が「イ」に重なって消えた「トレ」（ほかにこの形の室名は無い）
  if (core === 'トレ' && conf >= 40) return { str: 'トイレ', fixed: true };
  // 後ろに付いた丸数字などが、別の 1 文字に読めている（「洋室 し」）
  const head = NAMES.filter((n) => n.length >= 2 && core.length === n.length + 1 && core.startsWith(n))[0];
  if (head && conf >= 60) return { str: head };
  const ch = [...core];
  // 番号の付いた「◯室」は洋室（1 文字目の読み違い）
  if (/^.室$/.test(core) && no && conf >= 45) return { str: `洋室${no}`, fixed: true };
  if (!/^[ぁ-んァ-ヺー一-龥・]+$/.test(core.replace(/LDK/g, '')) && ch.length > 14) return null;
  // 1 文字違い（長い名前は 3 割まで）で、答えが 1 つに決まるとき
  if (ch.length >= 3) {
    // 答えの一部でしかない語（コーナー → 畳コーナー、フリースペースの「スペース」）は、直しではなく作り話になる
    const near = words().filter((n) => n.length >= 3 && !/^[A-Z]/.test(n) && !n.includes(core) && !core.includes(n))
      .map((n) => ({ n, d: editDistance(ch, [...n]) / Math.max(ch.length, n.length), same: [...n].filter((c) => ch.includes(c)).length }))
      .sort((a, b) => a.d - b.d);
    if (near[0].d <= 0.34 && near[0].same >= 2 && near[1].d - near[0].d > 0.02) return { str: near[0].n + no, fixed: true };
  }
  if (!off('MEND')) {
    const mended = mendWord(raw.normalize('NFKC'), conf);
    if (mended) return { str: mended, fixed: true };
    // 最後の長音だけ欠けた「バルコニ」「パントリ」
    if (ch.length >= 4 && conf >= 40 && NAMES.includes(`${core}ー`)) return { str: `${core}ー${no}`, fixed: true };
  }
  if (!off('WORDS')) {
    // 図の題（立面図・断面図などのページを、間取りとして読まないために使う）
    if (/^[東西南北]*(立面図|断面図|矩計図|展開図|配置図|屋根伏図)$/.test(s) && conf >= 70) return { str: s };
    // 英字で書いたパントリー（頭の p を別の字に読みやすい）
    if (/^.?ANTRY$/.test(s) && conf >= 60) return { str: 'pantry' };
    // 間の点を打った「L・D・K」
    if (/^[L乚し][・.]D[・.]K$/.test(s) && conf >= 60) return { str: 'LDK' };
    // 用途の一覧に無くても、「◯◯部屋」「◯◯室」とはっきり読めれば部屋の名前（支度部屋・応接室）
    if (conf >= 85 && ch.length >= 3 && ch.length <= 12 && /^[ぁ-んァ-ヺー一-龥・A-Z]+(部屋|室|ルーム|コーナー|スペース)$/.test(core)) return { str: s };
  }
  // 言葉の一覧に無い名前（ポケモンコーナー・猫部屋）は、はっきり読めたときだけ
  if (conf >= 85 && ch.length >= 2 && ch.length <= 14 && classifyRoomName(s) && /^[ぁ-んァ-ヺー一-龥・A-Z]+$/.test(core)) return { str: s };
  return null;
}

type Step = (done: number, all: number) => void;
export interface ScanTexts {
  texts: RawText[];
  erase: TextLine[];
  fixed: string[];
}

/** 画像の中の文字を読む。erase は、文字として扱い線にしない四角（画素） */
export async function readScanText(gray: Uint8Array, w: number, h: number, scale: number, ocr: OcrEngine, onStep?: Step): Promise<ScanTexts> {
  if (off('TURN')) return readLines(gray, w, h, scale, ocr, onStep);
  const mm = (scale * 72) / 25.4;
  const turn = chooseTurn((turn) => {
    const v = turnGray(gray, w, h, turn);
    const { lines, ink } = findTextLines(v.gray, v.w, v.h, scale);
    let n = 0;
    for (const g of sampleLines(lines, mm, 60)) {
      const im = lineImage(v.gray, ink, v.w, v.h, g, 1, g.y1 - g.y0 < 20 ? 1 : 0.35);
      const r = ocr.line(im.gray, im.w, im.h);
      const t = planWord(r.text, r.conf);
      if (t && !t.fixed && classifyRoomName(t.str) && ++n >= 8) break;
    }
    return n;
  });
  (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(`文字の向き ${turn * 90}°`);
  const v = turnGray(gray, w, h, turn);
  const r = await readLines(v.gray, v.w, v.h, scale, ocr, onStep);
  if (!turn) return r;
  return {
    fixed: r.fixed,
    texts: r.texts.map((t) => {
      const [cx, cy] = turnBack(t.cx, t.cy, w / scale, h / scale, turn);
      return { ...t, cx, cy, angle: t.angle - (turn * Math.PI) / 2 };
    }),
    erase: r.erase.map((g) => {
      const [xa, ya] = turnBack(g.x0, g.y0, w, h, turn);
      const [xb, yb] = turnBack(g.x1, g.y1, w, h, turn);
      return { x0: Math.min(xa, xb), y0: Math.min(ya, yb), x1: Math.max(xa, xb), y1: Math.max(ya, yb), upright: turn % 2 ? !g.upright : g.upright };
    }),
  };
}

type Read = { text: string; conf: number };
/** 1 枚で読み直す回数の上限（1 回 15〜40 ミリ秒） */
const RETRY = { first: 260, more: 300 };

async function readLines(gray: Uint8Array, w: number, h: number, scale: number, ocr: OcrEngine, onStep?: Step): Promise<ScanTexts> {
  const { lines, ink, blobs } = findTextLines(gray, w, h, scale);
  const texts: RawText[] = [];
  const erase: TextLine[] = [];
  const fixed: string[] = [];
  const mm = (scale * 72) / 25.4;
  const jobs: { g: TextLine; r: Read; word: ReturnType<typeof planWord>; long: number; b0: number }[] = [];
  const all = lines.slice(0, 450);
  let done = 0;
  let last = Date.now();
  // 画面を止めない（文字認識は同じ所で動く）
  const breathe = async () => {
    if (Date.now() - last <= 60) return;
    onStep?.(Math.min(done, all.length), all.length);
    await new Promise((r) => setTimeout(r, 0));
    last = Date.now();
  };
  const at = (g: TextLine, blur: number, stretch = 1, mask: Uint8Array | null = ink): Read => {
    const q = lineImage(gray, mask, w, h, g, stretch, blur);
    return q.w > 2400 ? { text: '', conf: 0 } : ocr.line(q.gray, q.w, q.h);
  };
  const size = (g: TextLine) => (g.upright ? g.x1 - g.x0 : g.y1 - g.y0);
  for (let g of all) {
    done++;
    await breathe();
    const T = size(g);
    // 字が大きく写っていれば、ならすのは少しだけ
    const b0 = T < 20 ? 1 : 0.35;
    const im = lineImage(gray, ink, w, h, g, 1, b0);
    if (im.w > 2400) continue;
    let r = ocr.line(im.gray, im.w, im.h);
    let word = planWord(r.text, r.conf);
    // 帖数の頭（かっこと、小数点の前の数字）が、行の外に残っている
    if (!word && !off('HEAD') && /[帖畳]\s?[)）]?$/.test(r.text) && !/[(（]/.test(r.text)) {
      const v = widenHead(g, blobs);
      const d = v && at(v, b0);
      const t = d && planWord(d.text, d.conf);
      if (t) [g, r, word] = [v!, d!, t];
    }
    jobs.push({ g, r, word, long: im.w / im.h, b0 });
  }
  // 読めなかった行の読み直し。図面の言葉ではないとはっきり読めた行（「可動棚5段」「CH=2400」）は、直しようがない
  const again = jobs.filter((j) => !j.word && j.long < 9 && size(j.g) < 4.5 * mm && !(j.r.conf >= 88 && j.r.text.replace(/\s/g, '').length >= 4));
  const take = (j: (typeof jobs)[number], d: Read): boolean => {
    const v = planWord(d.text, d.conf);
    if (v) [j.r, j.word] = [d, v];
    return !!v;
  };
  // 線を消すときに画が欠けた字は、消す前の画素で、少し広く切り出して読む
  const raw = (j: (typeof jobs)[number], p: number): Read => {
    const b = Math.round(p * size(j.g));
    const e = p > 0.2 ? b : 0;
    const [px, py] = j.g.upright ? [b, e] : [e, b];
    return at({ ...j.g, x0: j.g.x0 - px, x1: j.g.x1 + px, y0: j.g.y0 - py, y1: j.g.y1 + py }, j.b0, 1, null);
  };
  if (!off('RAW'))
    for (const p of [0.12, 0.3])
      for (const j of again.filter((q) => !q.word).slice(0, RETRY.first)) {
        await breathe();
        take(j, raw(j, p));
      }
  // 日本語らしく読めた行から順に、ほかの読み方も試す: ならし方を弱く・強く → 数字だけとして → 幅の狭い字（半角のカナ）を広げて
  const kana = (j: (typeof jobs)[number]) => (/[ァ-ヺ一-龥]{2}/.test(j.r.text.replace(/\s/g, '')) ? 0 : j.r.conf > 0 ? 1 : 2);
  let left = RETRY.more;
  for (const j of again.filter((q) => !q.word).sort((a, b) => kana(a) - kana(b))) {
    if (left <= 0) break;
    await breathe();
    const { g, b0, long, r } = j;
    // 英字の略した室名だけを受け取る
    const abbr = (d: Read): Read => (SHORT.test(d.text.replace(/\s/g, '')) ? d : { text: '', conf: 0 });
    const only = (letters: string): Read => {
      const q = lineImage(gray, ink, w, h, g, 1, b0);
      return ocr.line(q.gray, q.w, q.h, letters);
    };
    const tries: (() => Read)[] = [
      ...(b0 < 1 ? [0, 1] : [0.6, 1.7]).map((b) => () => at(g, b)),
      ...(/\d/.test(r.text) && long < 4 ? [() => only('0123456789.,')] : []),
      ...(long < 3.5 ? [() => abbr(only('BCDFIKLPSTUW'))] : []),
      () => at(g, b0, 1.7),
      ...(g.row ? [1, 1.5].map((st) => () => at({ ...g, y0: g.row![0], y1: g.row![1] }, b0, st)) : []),
    ];
    for (const t of tries) if (left-- <= 0 || take(j, t())) break;
  }
  const trace = (g: TextLine, s: string) =>
    (globalThis as { __ocrLines?: string[] }).__ocrLines?.push(`${s} @${((g.x0 + g.x1) / 2 / scale).toFixed(0)},${((g.y0 + g.y1) / 2 / scale).toFixed(0)} ${((g.x1 - g.x0) / mm).toFixed(1)}x${((g.y1 - g.y0) / mm).toFixed(1)}${g.upright ? ' 縦' : ''}`);
  for (const { g, r, word } of jobs) {
    trace(g, `${r.conf} ${r.text} → ${word?.str ?? '-'}${word?.fixed ? '（直した）' : ''}`);
    if (word || isWriting(r)) erase.push(g.row ? { ...g, y0: g.row[0], y1: g.row[1] } : g);
    if (!word) continue;
    if (word.fixed) fixed.push(word.str);
    texts.push({ str: word.str, cx: (g.x0 + g.x1) / 2 / scale, cy: (g.y0 + g.y1) / 2 / scale, size: size(g) / 0.9 / scale, width: (g.upright ? g.y1 - g.y0 : g.x1 - g.x0) / scale, angle: g.upright ? -Math.PI / 2 : 0 });
  }
  if (!off('SHORT')) {
    // 行として読めた所の中は見ない
    const read = (g: TextLine) => erase.some((e) => Math.min(e.x1, g.x1) - Math.max(e.x0, g.x0) > 0.5 * (g.x1 - g.x0) && Math.min(e.y1, g.y1) - Math.max(e.y0, g.y0) > 0.5 * (g.y1 - g.y0));
    for (const { str, g, turned } of readShort(gray, w, h, { blobs, ink }, mm, ocr, read)) {
      trace(g, `短い字 → ${str}`);
      erase.push(g);
      texts.push({ str, cx: (g.x0 + g.x1) / 2 / scale, cy: (g.y0 + g.y1) / 2 / scale, size: size(g) / 0.9 / scale, width: (g.upright ? g.y1 - g.y0 : g.x1 - g.x0) / scale, angle: (g.upright ? -Math.PI / 2 : 0) + (turned ? Math.PI : 0) });
    }
  }
  if (!off('STEPS'))
    for (const { n, g } of readSteps(gray, w, h, { blobs, ink }, mm, ocr)) {
      trace(g, `段の番号 → ${n}`);
      erase.push(g);
      texts.push({ str: String(n), cx: (g.x0 + g.x1) / 2 / scale, cy: (g.y0 + g.y1) / 2 / scale, size: size(g) / 0.9 / scale, width: (g.upright ? g.y1 - g.y0 : g.x1 - g.x0) / scale, angle: g.upright ? -Math.PI / 2 : 0 });
    }
  // 「浴室」のすぐ下に書いた型番（UB1616）を、もう 1 つの部屋の名前にしない
  const bath = texts.filter((t) => t.str === '浴室');
  return { texts: off('WORDS') ? texts : texts.filter((t) => t.str !== 'UB' || !bath.some((b) => Math.hypot(b.cx - t.cx, b.cy - t.cy) < 4 * b.size)), erase, fixed };
}
