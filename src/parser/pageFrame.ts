/**
 * ページごとの読み方: 向き・縮尺・読むページの選び。1 つの PDF にまとめても、階ごとに別々の PDF でも、同じ結果になるように、
 * 書類全体で 1 つに決めていたことをページごとに決める。
 */
import type { Vec2 } from '../core/types';
import { normalizeText } from './labels';
import { estimateFromChains, estimateFromDimensions, parseScaleText, PT_TO_MM, snapScale } from './scale';
import { namedFloors, roomTextCount } from './floorSheets';
import type { PageVectors } from './pdfExtract';
import { readingOn } from './readingSwitches';

const off = (name: string) => !!(globalThis as Record<string, unknown>)[`__NO_${name}`];
const trace = (s: string) => void (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(s);

/** ページを 90° 単位で回す（k = 時計回りに何回） */
export function rotatePage(p: PageVectors, k: 1 | 2 | 3): PageVectors {
  const f = (q: Vec2): Vec2 => (k === 1 ? { x: p.height - q.y, y: q.x } : k === 2 ? { x: p.width - q.x, y: p.height - q.y } : { x: q.y, y: p.width - q.x });
  const turn = (a: number) => {
    let r = a + (k * Math.PI) / 2;
    while (r > Math.PI + 1e-9) r -= 2 * Math.PI;
    return Math.abs(r) < 1e-9 ? 0 : r;
  };
  return {
    ...p,
    width: k === 2 ? p.width : p.height,
    height: k === 2 ? p.height : p.width,
    segments: p.segments.map((s) => ({ ...s, a: f(s.a), b: f(s.b) })),
    curves: p.curves.map((c) => ({ ...c, p0: f(c.p0), p1: f(c.p1), p2: f(c.p2), p3: f(c.p3) })),
    fills: p.fills.map((c) => ({ ...c, polygon: c.polygon.map(f) })),
    texts: p.texts.map((t) => {
      const q = f({ x: t.cx, y: t.cy });
      return { ...t, cx: q.x, cy: q.y, angle: turn(t.angle) };
    }),
    ...(p.images ? { images: p.images.map((r) => {
      const a = f({ x: r.x0, y: r.y0 });
      const b = f({ x: r.x1, y: r.y1 });
      return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
    }) } : {}),
  };
}

/**
 * 横向きに綴じたページ: 文字のほとんど（95% 以上）が同じ向きに回っていれば、文字が起きる向きに回して読む。
 * 縦の寸法の文字は普通の図面でも回っているので、寸法の数字は数えない。画像のページは回さない（画素を持つので。線を起こした物も、紙の見たままの向きで返す）
 */
export function uprightPage(p: PageVectors): PageVectors {
  const k = turnOf(p);
  if (!k) return p;
  trace(`向き p${p.pageIndex + 1} ${k * 90}°`);
  return rotatePage(p, (4 - k) as 1 | 2 | 3);
}

/** 読める向きにするのに戻す回数（90 度単位）。0・undefined = そのまま。share: その向きの文字の割合（既定は 95% 以上） */
function turnOf(p: PageVectors, share = 0.95): 1 | 2 | 3 | undefined {
  if (off('UPRIGHT') || p.raster || (p.fromScan && !off('SCAN_AS_SEEN'))) return undefined;
  const n = [0, 0, 0, 0];
  let all = 0;
  for (const t of p.texts) {
    const s = t.str.trim();
    if (s.length < 2 || /^[\d,.\s×xX+\-=/()]+$/.test(s)) continue;
    all += s.length;
    const q = t.angle / (Math.PI / 2);
    if (Math.abs(q - Math.round(q)) < 0.02) n[((Math.round(q) % 4) + 4) % 4] += s.length;
  }
  if (all < 20) return undefined;
  // 立面図のページは、階高・最高高さの寸法が縦書きで混じるので、文字の向きが 95% までそろわない（横倒しのまま読めず、窓も屋根も立面図から取れていなかった）。
  // 「南側」「立面図」の見出しの向きで決める。切り替え: globalThis.__NO_UPRIGHT_ELEV
  const heads = off('UPRIGHT_ELEV') ? [] : p.texts.filter((t) => /^((東|西|南|北)(側|面)(立面図?)?|立面図)$/.test(normalizeText(t.str).replace(/\s/g, '')));
  const turned = heads.length >= 4 ? ([1, 2, 3] as const).find((i) => heads.filter((t) => Math.abs((((t.angle / (Math.PI / 2)) % 4) + 4) % 4 - i) < 0.02).length >= heads.length * 0.8) : undefined;
  return turned ?? ([1, 2, 3] as const).find((i) => n[i] >= all * share);
}

/**
 * 書類の全ページを、読める向きにそろえる。
 * 1 ページずつ決めると、縦書きの注記が混じる階だけ 95% に届かず横倒しのまま残り、1 階と 2 階が 90 度ずれて重なる。
 * 回すページがあるとき、残りのページも文字の半分より多くが同じ向きなら、一緒に回す
 */
export function uprightPages(pages: PageVectors[]): PageVectors[] {
  const out = pages.map(uprightPage);
  if (!readingOn('sameUpright')) return out;
  const turns = pages.map((p) => turnOf(p));
  const k = ([1, 2, 3] as const).find((i) => turns.includes(i));
  if (!k) return out;
  return out.map((p, i) => {
    if (turns[i] || turnOf(pages[i], 0.5) !== k) return p;
    trace(`向き p${p.pageIndex + 1} ${k * 90}°（ほかのページにそろえた）`);
    return rotatePage(p, (4 - k) as 1 | 2 | 3);
  });
}

/**
 * 平面図のページの縮尺が、書類全体で決めた縮尺と違うとき（1 階が 1/50・2 階が 1/100 など）の、ページごとの倍率。
 * そのページの寸法（5 か所以上。「S=1/50」の表記と合えば 3 か所）か、寸法から読めないページの「S=1/50」があるときだけ。根拠の無いページは書類全体の縮尺のまま
 */
export function pageScaleRatios(pages: PageVectors[], mmPerPt: number): Map<number, number> {
  const out = new Map<number, number>();
  if (off('PAGE_SCALE') || pages.length < 2) return out;
  for (const p of pages) {
    if (p.raster || (roomTextCount(p.texts) < 3 && !namedFloors([p]).size)) continue;
    const den = parseScaleText(p.texts);
    const agree = (mm: number) => den != null && Math.abs(mm / (den * PT_TO_MM) - 1) < 0.03;
    const d = estimateFromDimensions(p);
    const c = d && d.matches >= 8 ? null : estimateFromChains(p);
    const e = d && c && Math.abs(d.mmPerPt / c.mmPerPt - 1) > 0.03 ? (d.matches >= c.matches ? d : c) : d ?? c;
    let own = e && (e.matches >= 5 || (e.matches >= 3 && agree(e.mmPerPt))) ? snapScale(e.mmPerPt) : null;
    if (own == null && den && (!e || e.matches < 3)) own = den * PT_TO_MM;
    if (own == null) continue;
    // 書類全体と同じなら 1（根拠があって同じことと、根拠が無いことを分ける）
    const same = Math.abs(own / mmPerPt - 1) < 0.03;
    out.set(p.pageIndex, same ? 1 : own / mmPerPt);
    if (!same) trace(`縮尺 p${p.pageIndex + 1} 1/${Math.round(own / PT_TO_MM)}（全体 1/${Math.round(mmPerPt / PT_TO_MM)}）`);
  }
  return out;
}

/** ページの多い PDF で、読むページを選ぶときの点（平面図の見出し・室名・立面図） */
export function pageWorth(texts: { str: string }[]): number {
  const s = texts.map((t) => normalizeText(t.str).replace(/\s/g, ''));
  const joined = s.join(' ');
  let v = 0;
  if (namedFloors([{ pageIndex: 0, texts }]).size) v += 6;
  else if (/平面(詳細)?図|PLAN/.test(joined)) v += 2;
  v += Math.min(4, roomTextCount(texts) / 2);
  if ((joined.match(/立面図/g) ?? []).length) v += 2;
  if (/伏図|展開図|建具表|仕上表|求積/.test(joined)) v -= 2;
  return v;
}

/** 何枚かの PDF のページを、1 つの PDF と同じようにつなぐ（ページの番号は通し） */
export function joinPages(files: { name: string; pages: PageVectors[] }[]): PageVectors[] {
  if (files.length === 1) return files[0].pages;
  let n = 0;
  return files.flatMap((f) => f.pages.map((p) => ({ ...p, pageIndex: n++, source: f.name })));
}

/** 一度に選んだ PDF の並び: 名前の順（1階 → 2階 → 10 の順に、数字は数として比べる） */
export const byFileName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja', { numeric: true });

/**
 * 平面詳細図の新しい読み方（薄い線の対を壁にしない）で読むページ。はっきり良くなるページは新しい読み方、悪くなるだけのページは今までの読み方。
 * 良し悪しの混ざるページは、書類全体で選んだ読み方（whole）のまま。切り替え: globalThis.__NO_PAGE_DETAIL（全ページ同じ読み方）
 */
export function thinPages(pages: number[], whole: boolean, verdictOf: (page: number) => { adopt: boolean; worse: boolean; reasons: string[] }): Set<number> {
  if ((globalThis as { __NO_PAGE_DETAIL?: boolean }).__NO_PAGE_DETAIL) return new Set(whole ? pages : []);
  return new Set(
    pages.filter((pg) => {
      const v = verdictOf(pg);
      return v.adopt || (whole && !(v.worse && v.reasons.every((r) => r.endsWith('（悪化）'))));
    }),
  );
}
