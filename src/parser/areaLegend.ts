/**
 * 面積表の領域名を、平面図の中の同じ記号の位置の室名として読む。
 *
 * 面積を拾うための提案図は、区画の中に室名を書かず、丸で囲んだ記号（A1・A2・A3…）だけを置き、
 * 図の横の表（題「中庭」／見出し「形状・計算式・面積(㎡)」／行「A3 矩形 3.640×3.640 13.25」／「合計」）で名前を示す。
 * 室名が区画の中に無いので、壁に囲まれた中庭が名前の無い「室」（屋内）になり、3D で床・天井・屋根がかかっていた。
 *
 * いまは中庭の名前（中庭・坪庭・光庭・ライトコート・パティオ）の表だけを読む
 * （「ポーチ」「内部土間」などの表は、屋外の区画の読み取りの決まりと合わせてから広げる）。
 * 切り替え: globalThis.__NO_AREA_LEGEND = true で読まない。
 */
import type { MmText } from './assemble';

const COURT_TITLE = /^(中庭|坪庭|光庭|ライトコート|パティオ)$/;
/** 領域の記号（A3・B12 など。全角も） */
const MARK = /^[A-ZＡ-Ｚ][0-9０-９]{1,2}$/;
const flat = (s: string): string => s.replace(/[\s　]/g, '');

export interface AreaLegendName {
  /** 表の題（＝区画の名前） */
  title: string;
  /** 領域の記号 */
  mark: string;
  /** 平面図の中の記号の位置 */
  x: number;
  y: number;
  size: number;
}

/** 面積表の題と記号を読み、平面図の中の同じ記号の位置を返す */
export function areaLegendNames(texts: MmText[]): AreaLegendName[] {
  if ((globalThis as { __NO_AREA_LEGEND?: boolean }).__NO_AREA_LEGEND) return [];
  const heads = texts.filter((t) => flat(t.str) === '形状');
  if (!heads.length) return [];
  /** 表の中の記号（平面図の中の記号と区別する） */
  const inTable = new Set<MmText>();
  /** 記号 → 表の題（同じ記号が別の題の表に出たら、どちらとも決めない） */
  const titleOf = new Map<string, Set<string>>();
  for (const h of heads) {
    const s = h.size;
    // 見出しの行: 「形状」の右に「計算式」
    const calc = texts.find((t) => flat(t.str) === '計算式' && Math.abs(t.y - h.y) < s && t.x > h.x);
    if (!calc) continue;
    // 題: 見出しの行のすぐ上（文字 1〜3 つ分）で、表の幅の中
    const title = texts
      .filter((t) => t.y < h.y - s * 0.8 && t.y > h.y - s * 3.5 && t.x > h.x - s * 6 && t.x < calc.x + s * 14 && COURT_TITLE.test(flat(t.str)))
      .sort((a, b) => b.y - a.y)[0];
    // 表の下の端: 「合計」の行（無ければ 12 行ぶんまで）
    const total = texts.filter((t) => flat(t.str) === '合計' && t.y > h.y && t.y < h.y + s * 40 && t.x < calc.x).sort((a, b) => a.y - b.y)[0];
    const yEnd = total ? total.y - s * 0.3 : h.y + s * 12;
    // 行の記号: 「形状」の列の左
    const marks = texts.filter((t) => MARK.test(flat(t.str)) && t.y > h.y && t.y < yEnd && t.x < h.x && t.x > h.x - s * 8);
    for (const m of marks) {
      inTable.add(m);
      const key = flat(m.str);
      if (!titleOf.has(key)) titleOf.set(key, new Set());
      titleOf.get(key)!.add(title ? flat(title.str) : '');
    }
  }
  const out: AreaLegendName[] = [];
  for (const t of texts) {
    if (inTable.has(t)) continue;
    const key = flat(t.str);
    const titles = titleOf.get(key);
    if (!titles || titles.size !== 1) continue;
    const title = [...titles][0];
    if (!title) continue;
    out.push({ title, mark: key, x: t.x, y: t.y, size: t.size });
  }
  return out;
}

/** ページの文字に、面積表から分かった室名を（記号の位置に）足す。足す物が無ければ同じページをそのまま返す */
export function withAreaLegendNames<P extends { pageIndex: number; texts: MmText[] }>(page: P, warnings?: string[]): P {
  const names = areaLegendNames(page.texts);
  if (!names.length) return page;
  for (const n of names) warnings?.push(`${page.pageIndex + 1}ページ目: 面積表の「${n.title}」（${n.mark}）を、同じ記号のある区画の名前として読みました`);
  return { ...page, texts: [...page.texts, ...names.map((n) => ({ str: n.title, x: n.x, y: n.y, size: n.size, angle: 0 }))] };
}
