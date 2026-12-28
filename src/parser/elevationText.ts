/**
 * 立面図のページ（ARCHITREND の立面図など）に書かれた高さの寸法を読む。
 *
 * 平面図には高さが無いので、床の高さ・階高・屋根勾配はこれまで標準値の推定だった。立面図が同じ PDF に入っていれば
 *   「1階ＦＬ」「2階ＦＬ」… のラベルと、その間にある「2,580（階高）」、1 階ＦＬの GL 側にある「633」（GL から 1 階床）、
 *   「9,302（最高高さ）」「8,570（最高軒高）」、勾配「10」と「0.5」の組
 * から、各階の床の高さ・階高・最高高さ・屋根勾配を読む。ページが 90° 回して描かれていても、ラベルの並ぶ向きで判断する。
 */
import { dropImpossibleStairLines } from './stairLines';
import type { RawSegment, RawText } from './pdfExtract';

export interface ElevationHeights {
  /** GL から 1 階床 (mm) */
  floor1?: number;
  /** 各階の階高 (mm)。[0] = 1 階 */
  storyHeights: number[];
  maxHeight?: number;
  maxEave?: number;
  /** 屋根勾配（寸） */
  roofPitch?: number;
  /**
   * 地下 1 階の階高 (mm) = 1 階の床から、立面図の GL より下に描かれた地盤の線（掘り込みの車庫の前の地面 = 地下の床の高さ）まで。
   * 2 面以上の立面図で同じ深さに読めたときだけ入る（readBasementHeight）
   */
  basementHeight?: number;
}

const num = (s: string) => Number(s.replace(/[,，]/g, ''));
const z2h = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/ＦＬ/g, 'FL').replace(/（/g, '(').replace(/）/g, ')');

interface Pt {
  x: number;
  y: number;
}

/** ページの文字から立面図の高さを読む。立面図のページが無ければ null */
export function readElevationHeights(pages: { texts: RawText[]; segments?: RawSegment[] }[]): ElevationHeights | null {
  for (const page of pages) {
    const texts = page.texts.map((t) => ({ ...t, s: z2h(t.str).replace(/\s+/g, '') }));
    if (!texts.some((t) => /立面図/.test(t.s))) continue;
    // 「N階FL」ラベル: 立面図は 4 面あるので、1 階 FL ラベルごとに 1 つの図として読み、一番多く読めた図を使う
    const fl = (n: number) => texts.filter((t) => new RegExp(`^${n}階FL$`).test(t.s));
    const stories = texts.filter((t) => /^[\d,]{3,6}\(階高\)$/.test(t.s)).map((t) => ({ v: num(t.s.replace(/\(階高\)/, '')), p: { x: t.cx, y: t.cy } }));
    let best: ElevationHeights | null = null;
    for (const f1 of fl(1)) {
      // 同じ図の 2 階 FL（一番近いもの）で「上」の向きを決める
      const f2 = fl(2).sort((a, b) => dist(a, f1) - dist(b, f1))[0];
      if (!f2 || dist(f1, f2) > 400) continue;
      const o: Pt = { x: f1.cx, y: f1.cy };
      const dx = f2.cx - f1.cx;
      const dy = f2.cy - f1.cy;
      const L = Math.hypot(dx, dy);
      const u = { x: dx / L, y: dy / L };
      // 上の階の FL ラベルの位置（1 階 FL からの距離 / 1 階分の長さ）
      const levels: number[] = [0, 1];
      for (let n = 3; n <= 4; n++) {
        const fn = fl(n).map((t) => proj(t, o, u, L)).filter((q) => Math.abs(q.off) < 0.6 && q.t > levels[levels.length - 1]).sort((a, b) => a.t - b.t)[0];
        if (fn) levels.push(fn.t);
      }
      // 階高の文字: 同じ線の上（横ずれ小）にあって、i 階 FL と i+1 階 FL の間（最上階はその上）
      const along = stories.map((s) => ({ ...s, q: proj(s.p, o, u, L) })).filter((s) => Math.abs(s.q.off) < 0.6 && s.q.t > -0.2 && s.q.t < levels[levels.length - 1] + 1.6);
      const hs: number[] = [];
      for (let i = 0; i < levels.length; i++) {
        const lo = levels[i];
        const hi = levels[i + 1] ?? lo + 1.4;
        const c = along.filter((s) => s.q.t > lo - 0.15 && s.q.t < hi + 0.05).sort((a, b) => Math.abs(a.q.t - (lo + hi) / 2) - Math.abs(b.q.t - (lo + hi) / 2))[0];
        if (!c || c.v < 2000 || c.v > 4500) break;
        hs.push(c.v);
      }
      // GL から 1 階床: 1 階 FL ラベルのすぐそば（上の階と反対側か横）の 300〜1200 の数字
      const near = texts
        .filter((t) => /^\d{3,4}$/.test(t.s) && num(t.s) >= 300 && num(t.s) <= 1200)
        .map((t) => ({ v: num(t.s), q: proj({ x: t.cx, y: t.cy }, o, u, L) }))
        .filter((t) => t.q.t > -0.6 && t.q.t < 0.25 && Math.abs(t.q.off) < 0.6)
        .sort((a, b) => Math.hypot(a.q.t, a.q.off) - Math.hypot(b.q.t, b.q.off))[0];
      const r: ElevationHeights = { storyHeights: hs, floor1: near?.v };
      if (!best || hs.length > best.storyHeights.length) best = r;
    }
    if (!best) best = singleStoryHeights(texts) ?? { storyHeights: [] };
    const tagged = (re: RegExp) => {
      const t = texts.find((x) => re.test(x.s));
      return t ? num(t.s.replace(re, '$1')) : undefined;
    };
    best.maxHeight = tagged(/^([\d,]{3,6})\(最高高さ\)$/) ?? best.maxHeight;
    best.maxEave = tagged(/^([\d,]{3,6})\(最高軒高\)$/);
    // 勾配: 「10」の近くの小さい数（0.1 は陸屋根・バルコニーの水勾配なので除く）
    const tens = texts.filter((t) => t.s === '10');
    const votes = new Map<number, number>();
    for (const t of texts) {
      if (!/^\d+(\.\d+)?$/.test(t.s) || t.s === '10') continue;
      const v = Number(t.s);
      if (v < 0.3 || v > 12) continue;
      if (!tens.some((x) => dist(x, t) < Math.max(25, t.size * 4))) continue;
      votes.set(v, (votes.get(v) ?? 0) + 1);
    }
    const pitch = [...votes.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
    if (pitch != null) best.roofPitch = pitch;
    if (best.storyHeights.length || best.floor1 || best.maxHeight || best.roofPitch != null) {
      const b = readBasementHeight(pages, best);
      if (b) best.basementHeight = b.height;
      return best;
    }
  }
  return null;
}

/**
 * 平屋の立面図（2 階 FL が無い）: 「1階軒高」と「1階FL」の間の寸法 = 階高（床から軒まで）、「1階FL」のすぐ下の寸法 = GL から 1 階床。
 * 数字に「（階高）」の添え書きが無いので、足した値（1 階床 + 階高 = 軒高）が同じ紙に書いてあるときだけ採る。
 * 最高高さも「最高高さ」の文字と数字が離れているので、軒高との差が同じ紙に書いてある値だけ。切り替え: globalThis.__NO_ELEV_ONE_STORY
 */
function singleStoryHeights(texts: (RawText & { s: string })[]): ElevationHeights | null {
  if ((globalThis as { __NO_ELEV_ONE_STORY?: boolean }).__NO_ELEV_ONE_STORY || texts.some((t) => /^2階(FL|軒高)$/.test(t.s))) return null;
  const nums = texts.filter((t) => /^\d{1,2},?\d{3}$|^\d{3}$/.test(t.s)).map((t) => ({ v: num(t.s), t }));
  const written = (v: number) => nums.some((q) => Math.abs(q.v - v) <= 2);
  for (const fl of texts.filter((t) => /^1階FL$/.test(t.s))) {
    const eave = texts.filter((t) => /^1階軒高$/.test(t.s) && Math.abs(t.cx - fl.cx) < 15 && fl.cy - t.cy > 40).sort((a, b) => b.cy - a.cy)[0];
    if (!eave) continue;
    const col = nums.filter((q) => Math.abs(q.t.cx - fl.cx) < 45);
    for (const h of col.filter((q) => q.v >= 2200 && q.v <= 4500 && q.t.cy > eave.cy && q.t.cy < fl.cy))
      for (const b of col.filter((q) => q.v >= 300 && q.v <= 1200 && q.t.cy > fl.cy - 3 && q.t.cy < fl.cy + (fl.cy - eave.cy) * 0.5)) {
        const top = h.v + b.v;
        if (!written(top)) continue;
        const max = /最高高さ/.test(texts.map((t) => t.s).join('/')) ? nums.filter((q) => q.v > top + 100 && q.v < top + 4000 && written(q.v - top)).map((q) => q.v).sort((p, q) => q - p)[0] : undefined;
        return { storyHeights: [h.v], floor1: b.v, ...(max ? { maxHeight: max } : {}) };
      }
  }
  return null;
}

/** 黒に近い線（塗りの輪郭・灰色の寸法線ではない） */
const isDark = (c: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return !m || Math.max(parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)) <= 0x60;
};

/**
 * 地下 1 階の階高を立面図から読む。平面図にも立面図の文字にも地下の高さは書かれていないが、傾斜地・掘り込みの車庫の立面図には、
 * GL の線より下に「低い側の地面の線」（車庫の前の地面 = 地下の床の高さ）が描かれ、地下の外壁の線がそこから GL まで立ち上がる。
 *
 * 読み方:
 *  - 縮尺: 「1階FL」「2階FL」の文字の間隔 = 1 階の階高
 *  - 1 階の床の線の高さ: 「1階FL」の文字の下線（高さの印）。「GL」の文字しか無い図は、GL の下線から 1 階床の高さぶん上
 *  - 地盤の線: 1 階の床から 1.5〜5.5m 下の、長さ 3m 以上の黒い横線で、そこから GL の高さ（±0.3m）まで届く黒い縦線が立っているもの。
 *    その中でいちばん低い線（図の下に置かれた面積表・図面枠の線には、GL まで届く縦線が無い）
 *  - 別々の線 2 本以上（2 面以上）で 80mm 以内にそろったときだけ採る。10mm 単位に丸める。2,200〜4,800mm の外は採らない
 * 読めなければ null（地下の階高は既定値のまま、確かめてもらう）
 */
export function readBasementHeight(pages: { texts: RawText[]; segments?: RawSegment[] }[], elev: Pick<ElevationHeights, 'floor1' | 'storyHeights' | 'maxHeight'>): { height: number; lines: number } | null {
  if ((globalThis as { __NO_ELEV_BASEMENT?: boolean }).__NO_ELEV_BASEMENT) return null;
  const h1 = elev.storyHeights[0];
  if (!h1) return null;
  const votes: { h: number; page: number; y: number; x0: number; x1: number }[] = [];
  pages.forEach((page, pi) => {
    const segs = page.segments;
    if (!segs?.length) return;
    const texts = page.texts.map((t) => ({ ...t, s: z2h(t.str).replace(/\s+/g, '').replace(/ＧＬ/g, 'GL') }));
    if (!texts.some((t) => /立面図/.test(t.s))) return;
    const fl1 = texts.filter((t) => /^1階FL$/.test(t.s));
    const fl2 = texts.filter((t) => /^2階FL$/.test(t.s));
    // 縮尺 (mm / pt): 1 階 FL のすぐ上（同じ列）の 2 階 FL との間隔
    const ks: number[] = [];
    for (const a of fl1) {
      const b = fl2.filter((q) => Math.abs(q.cx - a.cx) < 30 && a.cy - q.cy > 20).sort((p, q) => q.cy - p.cy)[0];
      if (b) ks.push(h1 / (a.cy - b.cy));
    }
    ks.sort((a, b) => a - b);
    const k = ks[Math.floor(ks.length / 2)];
    if (!k || k < 8 || k > 150) return;
    const hs = segs.filter((sg) => Math.abs(sg.a.y - sg.b.y) < 0.25 && !sg.dashed && sg.source !== 'fill' && isDark(sg.color)).map((sg) => ({ y: (sg.a.y + sg.b.y) / 2, x0: Math.min(sg.a.x, sg.b.x), x1: Math.max(sg.a.x, sg.b.x) }));
    const vsAll = segs.filter((sg) => Math.abs(sg.a.x - sg.b.x) < 0.25 && !sg.dashed && sg.source !== 'fill' && isDark(sg.color)).map((sg) => ({ x: (sg.a.x + sg.b.x) / 2, top: Math.min(sg.a.y, sg.b.y), bottom: Math.max(sg.a.y, sg.b.y) }));
    // 高さの印（文字の下線）: 文字のすぐ下の短い横線。無ければ文字の下端のあたり
    const markOf = (t: { cx: number; cy: number; size: number }): number => {
      const u = hs.filter((l) => l.x1 - l.x0 >= 6 && l.x1 - l.x0 <= 120 && l.y > t.cy + 0.5 && l.y < t.cy + Math.max(7, t.size) && l.x0 < t.cx + 30 && l.x1 > t.cx - 30).sort((p, q) => p.y - q.y)[0];
      return u ? u.y : t.cy + t.size * 0.48;
    };
    // 1 階の床の線の高さ（図ごと）: 「1階FL」の印、または「GL」の印から 1 階床の高さぶん上
    const y1s: number[] = fl1.map(markOf);
    if (elev.floor1) for (const g of texts.filter((t) => /^(設計)?GL$/.test(t.s))) y1s.push(markOf(g) - elev.floor1 / k);
    // 同じ直線の上で切れた横線をつなぐ
    const merged: { y: number; x0: number; x1: number }[] = [];
    for (const l of hs.filter((q) => q.x1 - q.x0 > 2).sort((p, q) => p.y - q.y || p.x0 - q.x0)) {
      const m = merged.find((q) => Math.abs(q.y - l.y) < 0.6 && l.x0 <= q.x1 + 3 && l.x1 >= q.x0 - 3);
      if (m) {
        m.x0 = Math.min(m.x0, l.x0);
        m.x1 = Math.max(m.x1, l.x1);
      } else merged.push({ ...l });
    }
    for (const y1 of y1s) {
      const yGl = y1 + (elev.floor1 ?? 500) / k;
      // 建物より高く伸びる縦線（図面枠・表の罫線）は地下の外壁ではない
      const yTop = y1 - (elev.maxHeight ?? 12000) / k - 600 / k;
      const cands = merged.filter((l) => l.y > y1 + 1500 / k && l.y < y1 + 5500 / k && (l.x1 - l.x0) * k >= 3000 && vsAll.some((v) => Math.abs(v.bottom - l.y) < 1.5 && v.x > l.x0 - 1 && v.x < l.x1 + 1 && v.top <= yGl + 300 / k && v.top > yTop && (v.bottom - v.top) * k >= 1000));
      const lowY = Math.max(...cands.map((l) => l.y));
      // いちばん低い高さの線（同じ段に並ぶ図それぞれの地盤の線）。同じ線は 2 回数えない（GL と FL の両方の印から同じ線に当たったとき）
      for (const low of cands.filter((l) => lowY - l.y < 0.6)) {
        if (votes.some((v) => v.page === pi && Math.abs(v.y - low.y) < 0.6 && low.x0 < v.x1 && low.x1 > v.x0)) continue;
        votes.push({ h: (low.y - y1) * k, page: pi, y: low.y, x0: low.x0, x1: low.x1 });
      }
    }
  });
  if (votes.length < 2) return null;
  // いちばん多くそろう深さ（80mm 以内）
  let best: number[] = [];
  for (const v of votes) {
    const near = votes.filter((q) => Math.abs(q.h - v.h) <= 80).map((q) => q.h);
    if (near.length > best.length) best = near;
  }
  if (best.length < 2) return null;
  best.sort((a, b) => a - b);
  const height = Math.round(best[Math.floor(best.length / 2)] / 10) * 10;
  if (height < 2200 || height > 4800) return null;
  return { height, lines: best.length };
}

/**
 * 読めた高さを間取りに当てる（1 階床・各階の階高・天井高・上の階の床の高さ）。読み取り直後と、別ファイルの立面図を後から足したときの両方で使う。
 * 戻り値は人に見せる要約（「1 階床 GL+618・階高 3200 / 2800・最高高さ 7009・屋根 0.5 寸」）
 */
export function applyElevationHeights(floors: { level: number; elevation: number; height: number; ceilingHeight: number }[], elev: ElevationHeights): string {
  // 立面図の高さは地上の階のもの（1 階床・1 階からの階高）。地下の階（番号が 1 より小さい）は core/basement の settleBasement が 1 階から下へ決める
  const fl = [...floors].filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  // 地下 1 階の階高（立面図の地盤の線から読めたとき）。地下が 1 層のときだけ当てる。床の高さは settleBasement が 1 階から下へ決める
  const below = floors.filter((f) => f.level < 1);
  if (elev.basementHeight && below.length === 1) {
    below[0].height = elev.basementHeight;
    if (elev.basementHeight > 2900) below[0].ceilingHeight = Math.max(below[0].ceilingHeight, elev.basementHeight - 500);
  }
  if (fl.length && elev.floor1) fl[0].elevation = elev.floor1;
  for (let i = 0; i < fl.length; i++) {
    const h = elev.storyHeights[i];
    if (h) fl[i].height = h;
    // 階高が標準（2,900）より高い階は天井も高い（事例01: 1 階 階高 3,200 → 天井 2,700。高天井の数量・3D の天井に効く。部屋ごとの注記が優先）
    if (h && h > 2900) fl[i].ceilingHeight = Math.max(fl[i].ceilingHeight, h - 500);
    if (i > 0 && elev.storyHeights[i - 1]) fl[i].elevation = fl[i - 1].elevation + elev.storyHeights[i - 1];
  }
  dropImpossibleStairLines(floors);
  return describeElevationHeights(elev, !!elev.basementHeight && below.length === 1);
}

/** withBasement: 地下の階高も書く（地下の階に当てたときだけ。地下の無い家の要約に「地下の階高」と出さない） */
export function describeElevationHeights(elev: ElevationHeights, withBasement = false): string {
  return [
    elev.floor1 ? `1 階床 GL+${elev.floor1}` : '',
    elev.storyHeights.length ? `階高 ${elev.storyHeights.join(' / ')}` : '',
    elev.maxHeight ? `最高高さ ${elev.maxHeight}` : '',
    elev.maxEave ? `最高軒高 ${elev.maxEave}` : '',
    elev.roofPitch != null ? `屋根 ${elev.roofPitch} 寸` : '',
    withBasement && elev.basementHeight ? `地下の階高 ${elev.basementHeight}` : '',
  ]
    .filter(Boolean)
    .join('・');
}

function dist(a: { cx: number; cy: number }, b: { cx: number; cy: number }) {
  return Math.hypot(a.cx - b.cx, a.cy - b.cy);
}

/** 1 階 FL から 2 階 FL を 1 とした座標（t）と、線からの横ずれ（off、同じ単位） */
function proj(p: Pt | { cx: number; cy: number }, o: Pt, u: Pt, L: number): { t: number; off: number } {
  const x = 'cx' in p ? p.cx : p.x;
  const y = 'cy' in p ? p.cy : p.y;
  const vx = x - o.x;
  const vy = y - o.y;
  return { t: (vx * u.x + vy * u.y) / L, off: (vx * -u.y + vy * u.x) / L };
}
