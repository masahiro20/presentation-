/**
 * 記号の枠の中の文字で、読んだ家具の種類を正す（文字は寸法より強い根拠）。
 *
 * 種類を外形の寸法で決めると、同じ大きさの別の物を取り違える（11 邸の点検）:
 *   「猫ちゃんｽﾍﾟｰｽ」と書いた 1,170×2,010 の枠 → ベッド（主寝室にベッドが 2 台）、
 *   「AC」と書いた 840×400 の四角（エアコン）→ 洗面台（出入口の前に洗面台）、
 *   「本棚」と書いた 457×1,820 の区画 → テレビ台。
 * 枠の中（縁から 80mm の余裕）に、種類の分かる字があれば字に従う:
 *   本棚・書棚 → 造作の棚、AC・エアコン・室外機・給湯器・エコキュート・DS・PS → 設備（家具にしない）、
 *   猫・犬・ペット → ペットのスペース（家具にしない）。
 * 字と種類が食い違って置けない物は外し、「要確認」の知らせを返す（形を決めない）。
 */
import type { FurnitureItem, FurnitureKind } from '../core/types';

export interface LabelRect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  kind?: FurnitureKind | string;
}

export interface LabelText {
  str: string;
  x: number;
  y: number;
}

type LabelClass = { kind: 'shelf' } | { kind: 'equipment'; name: string } | { kind: 'pet'; name: string };

/** 文字から、枠の中身の種類（決められる言葉だけ） */
export function labelClass(text: string): LabelClass | null {
  const t = text.normalize('NFKC').trim();
  if (/本棚|書棚|ブックシェルフ/.test(t)) return { kind: 'shelf' };
  if (/^(AC|A\/C)$|エアコン|室外機|給湯器|エコキュート|蓄電池|^(DS|PS|EPS)$/i.test(t)) return { kind: 'equipment', name: t };
  if (/猫|ねこ|ネコ|犬|いぬ|イヌ|ペット/.test(t)) return { kind: 'pet', name: t };
  return null;
}

/** 家具の名前（枠の中にあれば、設備の字より家具の字を信じる） */
const FURNITURE_WORD = /洗濯|乾燥機|乾太|冷蔵|洗面|手洗|ベッド|ソファ|テレビ|TV|机|デスク|カウンター|食卓|テーブル/i;

/** 字が「設備・ペットのスペース」のとき、外す家具の種類（読み違いになりやすい、形だけで決めた物） */
const NOT_THESE: FurnitureKind[] = ['bed', 'sofa', 'washstand', 'dining', 'desk', 'tv', 'cabinet', 'bookshelf', 'cupboard', 'shoeCabinet', 'toilet', 'washer', 'fridge', 'coffeeTable', 'lowTable', 'rug', 'plant', 'chair'];

export interface LabelResult {
  items: FurnitureItem[];
  /** 「要確認」の知らせ（図面の字と記号の形が合わない所） */
  notes: { text: string; x: number; y: number; roomId?: string }[];
  trace: string[];
}

/**
 * @param items 読めた家具（部屋ごとの文脈読み・形の読み・造作）
 * @param rects 家具の出どころの長方形（文脈読みの候補）。家具の位置（背の辺の中央）が枠の縁から 150 以内なら、その枠の家具とみなす
 */
export function applySymbolLabels(items: FurnitureItem[], rects: LabelRect[], texts: LabelText[], level: number): LabelResult {
  const out: FurnitureItem[] = [];
  const notes: LabelResult['notes'] = [];
  const trace: string[] = [];
  // `__NO_SYMBOL_LABELS` で以前の動き（字を見ない）
  if ((globalThis as { __NO_SYMBOL_LABELS?: boolean }).__NO_SYMBOL_LABELS) return { items, notes, trace };
  const hit = new Map<FurnitureItem, { cls: LabelClass; r: LabelRect; t: LabelText }>();
  for (const r of rects) {
    if (Math.max(r.w, r.h) > 3600) continue;
    const x0 = r.cx - r.w / 2;
    const x1 = r.cx + r.w / 2;
    const y0 = r.cy - r.h / 2;
    const y1 = r.cy + r.h / 2;
    const inR = texts.filter((q) => q.x > x0 - 80 && q.x < x1 + 80 && q.y > y0 - 80 && q.y < y1 + 80);
    const t = inR.find((q) => labelClass(q.str));
    if (!t) continue;
    // 同じ枠に家具の名前もある（「乾燥洗濯機」と「AC」）: 字どうしが食い違うので、形の読みのまま
    if (inR.some((q) => q !== t && FURNITURE_WORD.test(q.str.normalize('NFKC')))) continue;
    const cls = labelClass(t.str)!;
    for (const it of items) {
      if (hit.has(it)) continue;
      if (it.x < x0 - 150 || it.x > x1 + 150 || it.y < y0 - 150 || it.y > y1 + 150) continue;
      // 枠から読んだ種類が分かるときは、その種類の家具だけ
      if (r.kind && r.kind !== it.kind && !(r.kind === 'tv' && it.kind === 'tv')) continue;
      hit.set(it, { cls, r, t });
    }
  }
  for (const it of items) {
    const h = hit.get(it);
    if (!h) {
      out.push(it);
      continue;
    }
    const { cls, r, t } = h;
    if (cls.kind === 'shelf') {
      if (it.kind === 'builtin' || it.kind === 'bookshelf') {
        out.push(it);
        continue;
      }
      const S = Math.min(r.w, r.h);
      const L = Math.max(r.w, r.h);
      out.push({ id: it.id, kind: 'builtin', variant: 'shelves', x: it.x, y: it.y, rot: it.rot, roomId: it.roomId, w: +(L / 1000).toFixed(2), d: +(Math.min(0.6, S / 1000)).toFixed(2) });
      trace.push(`${level}F 枠の字「${t.str}」: ${it.kind} → 造作の棚`);
      continue;
    }
    if (!NOT_THESE.includes(it.kind)) {
      out.push(it);
      continue;
    }
    const what = cls.kind === 'equipment' ? '設備' : 'ペットのスペース';
    trace.push(`${level}F 枠の字「${t.str}」: ${it.kind} を外した（${what}）`);
    notes.push({ text: `図面の「${t.str}」の枠（${Math.round(L0(r))}×${Math.round(S0(r))}）は${what}として、家具を置いていません（要確認）`, x: Math.round(r.cx), y: Math.round(r.cy), roomId: it.roomId });
  }
  return { items: out, notes, trace };
}

const L0 = (r: LabelRect) => Math.max(r.w, r.h);
const S0 = (r: LabelRect) => Math.min(r.w, r.h);
