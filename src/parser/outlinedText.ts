/**
 * 文字が図形になっている図面（作図ソフト・組版ソフトで文字をアウトラインにした PDF）の文字を読む。
 *
 * 室名も寸法も「小さな塗りの集まり」でしかないので、部屋の名前だけでなく縮尺も分からない。文字の形の塗りだけを白い紙に描き直して、
 * 画像の図面と同じ文字読み（scanText.ts）にかける。線・壁は混ざらないので、紙の図面より読みやすい。
 * 文字の入っている PDF では何もしない。切り替え: globalThis.__NO_OUTLINED_TEXT
 */
import { classifyRoomName } from './labels';
import type { Vec2 } from '../core/types';
import type { PageVectors, RawFill, RawText } from './pdfExtract';
import type { OcrEngine } from './scanOcr';

interface Glyph {
  f: RawFill;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 1 文字（の一部）らしい塗り。白は除く */
function glyphsOf(p: PageVectors): Glyph[] {
  const out: Glyph[] = [];
  for (const f of p.fills) {
    if (/^#[ef][0-9a-f][ef][0-9a-f][ef][0-9a-f]$/i.test(f.color) || f.polygon.length < 4) continue;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const q of f.polygon) [x0, y0, x1, y1] = [Math.min(x0, q.x), Math.min(y0, q.y), Math.max(x1, q.x), Math.max(y1, q.y)];
    const s = Math.max(x1 - x0, y1 - y0);
    if (s >= 0.6 && s <= 16) out.push({ f, x0, y0, x1, y1 });
  }
  return out;
}

/** 図の近くの文字だけにする（同じページの本文・見出しは、長い線のそばに無い） */
function nearLines(p: PageVectors, gs: Glyph[]): Glyph[] {
  const C = 20;
  const cells = new Set<string>();
  for (const s of p.segments) {
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    if (s.source !== 'stroke' || L < 15) continue;
    const n = Math.ceil(L / (C / 2));
    for (let i = 0; i <= n; i++) cells.add(`${Math.floor((s.a.x + ((s.b.x - s.a.x) * i) / n) / C)},${Math.floor((s.a.y + ((s.b.y - s.a.y) * i) / n) / C)}`);
  }
  return gs.filter((g) => {
    const i = Math.floor((g.x0 + g.x1) / 2 / C);
    const j = Math.floor((g.y0 + g.y1) / 2 / C);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) if (cells.has(`${i + di},${j + dj}`)) return true;
    return false;
  });
}

/** 文字の形の塗りだけを、白い紙に黒で描く（重なる画は塗りつぶし・字の中の穴は抜く: ノンゼロの決まり） */
export function drawGlyphs(polys: Vec2[][], x0: number, y0: number, w: number, h: number, k: number): Uint8Array {
  const out = new Uint8Array(w * h).fill(255);
  const rows: { x: number; d: number }[][] = Array.from({ length: h }, () => []);
  for (const poly of polys)
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      const [ax, ay, bx, by] = [(a.x - x0) * k, (a.y - y0) * k - 0.5, (b.x - x0) * k, (b.y - y0) * k - 0.5];
      if (ay === by) return;
      const [lo, hi] = ay < by ? [ay, by] : [by, ay];
      for (let y = Math.max(0, Math.ceil(lo)); y < hi && y < h; y++) rows[y].push({ x: ax + ((bx - ax) * (y - ay)) / (by - ay), d: ay < by ? 1 : -1 });
    });
  rows.forEach((r, y) => {
    r.sort((a, b) => a.x - b.x);
    let n = 0;
    r.forEach((c, i) => {
      n += c.d;
      if (n !== 0 && i + 1 < r.length) out.fill(0, y * w + Math.max(0, Math.round(c.x)), y * w + Math.min(w, Math.max(Math.round(c.x) + 1, Math.round(r[i + 1].x))));
    });
  });
  return out;
}

/** 文字が図形になっているページか */
export function hasOutlinedText(p: PageVectors): boolean {
  return !(globalThis as { __NO_OUTLINED_TEXT?: boolean }).__NO_OUTLINED_TEXT && !p.raster && p.texts.length < 10 && p.segments.length >= 300 && p.fills.length >= 100;
}

/** 読めた文字を、図面の文字として使える形にする。図面の言葉（室名・寸法・帖数）でなくても、はっきり読めた短い行は残す（「ルーム1」「通り庭」） */
export function outlinedWord(r: { text: string; conf: number }, known: string | null): string | null {
  const s = r.text.normalize('NFKC').replace(/\s+/g, '');
  // 図面の言葉に、送り仮名・番号などの短い続きがあるときは、書いてあるとおりに（「吹抜け」）
  if (known) return r.conf >= 85 && s.startsWith(known) && s.length <= known.length + 2 && classifyRoomName(s) === classifyRoomName(known) && classifyRoomName(s) != null ? s : known;
  if (r.conf < 80 || s.length < 2 || s.length > 30 || !/[ぁ-んァ-ヺー一-龥A-Z]{2}/i.test(s)) return null;
  return s;
}

/** 2 行に分けた室名（「エント／ランス」）: どちらの行だけでも室名にならず、つなぐと室名になる、上下に並んだ同じ大きさの 2 行 */
export function joinSplitNames(texts: RawText[]): RawText[] {
  const out = texts.slice();
  for (const a of texts) {
    if (!out.includes(a) || Math.abs(a.angle) > 0.01 || classifyRoomName(a.str) != null) continue;
    const b = out.find((q) => q !== a && Math.abs(q.angle) < 0.01 && Math.abs(q.size / a.size - 1) < 0.25 && q.cy - a.cy > a.size * 0.8 && q.cy - a.cy < a.size * 1.9 && Math.abs(q.cx - a.cx) < a.size * 1.2);
    if (!b || classifyRoomName(b.str) != null || !/^[ァ-ヺー一-龥]+$/.test(a.str + b.str) || classifyRoomName(a.str + b.str) == null) continue;
    out.splice(out.indexOf(a), 1);
    out[out.indexOf(b)] = { ...a, str: a.str + b.str, cx: (a.cx + b.cx) / 2, cy: (a.cy + b.cy) / 2, width: Math.max(a.width, b.width) };
  }
  return out;
}

/** 図形になっている文字を読んで、文字として足したページ。読めた文字の塗りは、図の線から外す */
export async function readOutlinedText(p: PageVectors, ocr: OcrEngine, onStep?: (done: number, all: number) => void): Promise<PageVectors> {
  const gs = nearLines(p, glyphsOf(p));
  if (gs.length < 40) return p;
  const { findTextLines, lineImage, planWord } = await import('./scanText');
  const x0 = Math.min(...gs.map((g) => g.x0)) - 4;
  const y0 = Math.min(...gs.map((g) => g.y0)) - 4;
  const [W, H] = [Math.max(...gs.map((g) => g.x1)) + 4 - x0, Math.max(...gs.map((g) => g.y1)) + 4 - y0];
  // 小さい字でも、紙の図面のふつうの字（高さ 2.5mm ほど）と同じに見えるように、大きさの見当をずらして渡す
  const tall = gs.map((g) => Math.max(g.x1 - g.x0, g.y1 - g.y0)).filter((v) => v > 1.5).sort((a, b) => a - b);
  const size = tall[Math.floor(tall.length * 0.6)] ?? 5;
  const k = Math.min(32 / size, Math.sqrt(18e6 / (W * H)));
  const w = Math.ceil(W * k);
  const h = Math.ceil(H * k);
  const gray = drawGlyphs(gs.map((g) => g.f.polygon), x0, y0, w, h, k);
  const { lines: found, ink } = findTextLines(gray, w, h, k / Math.max(1, 7 / size));
  const lines = joinHalves(found);
  const read: RawText[] = [];
  let last = Date.now();
  for (const [i, g] of lines.slice(0, 500).entries()) {
    // 画面を止めない（文字認識は同じ所で動く）
    if (Date.now() - last > 60) {
      onStep?.(i, lines.length);
      await new Promise((r) => setTimeout(r, 0));
      last = Date.now();
    }
    const box = { x0: x0 + g.x0 / k, y0: y0 + g.y0 / k, x1: x0 + g.x1 / k, y1: y0 + g.y1 / k };
    const tryLine = (blur: number, textH = 40) => {
      const im = lineImage(gray, ink, w, h, g, 1, blur, textH);
      if (im.w > 2400) return null;
      const r = ocr.line(im.gray, im.w, im.h);
      const v = outlinedWord(r, planWord(r.text, r.conf)?.str ?? null);
      if (v || !/\d.*\d/.test(r.text)) return v;
      // 数字らしい行は、数字だけの中から読み直す
      const n = ocr.line(im.gray, im.w, im.h, '0123456789,');
      return planWord(n.text, n.conf)?.str ?? null;
    };
    const put = (str: string, upright: boolean) => {
      const [bw, bh] = [box.x1 - box.x0, box.y1 - box.y0];
      read.push({ str, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, size: (g.upright ? bw : bh) / 0.9, width: g.upright ? bh : bw, angle: upright ? -Math.PI / 2 : 0 });
    };
    let word = tryLine(0.35);
    // 縦に積んで書いた室名（パントリー・倉庫）: 1 字ずつ横に並べ直して読む
    if (g.upright && (!word || !/^\d{1,2}(,\d{3})?$|^\d{3}$/.test(word))) {
      const row = unstack(gs.filter((q) => q.x0 >= box.x0 - 0.3 && q.x1 <= box.x1 + 0.3 && q.y0 >= box.y0 - 0.3 && q.y1 <= box.y1 + 0.3), box.x1 - box.x0);
      if (row) {
        const kk = 40 / (box.x1 - box.x0);
        const [rw, rh] = [Math.ceil(row.width * kk) + 24, 64];
        const im = drawGlyphs(row.polys, -12 / kk, -12 / kk, rw, rh, kk);
        const r = ocr.line(im, rw, rh);
        const v = outlinedWord(r, planWord(r.text, r.conf)?.str ?? null);
        if (v) {
          put(v, false);
          continue;
        }
      }
    }
    if (!word && lines.length < 300) for (const [b, th] of [[1, 40], [0, 40], [0.35, 32], [0.35, 52]]) if ((word = tryLine(b, th))) break;
    if (word) put(word, g.upright);
  }
  if (!read.length) return p;
  const drop = new Set(gs.map((g) => g.f));
  const key = (q: Vec2) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`;
  const at = new Set(gs.flatMap((g) => g.f.polygon.map(key)));
  (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(`図形の文字 p${p.pageIndex + 1} ${gs.length} 片・${lines.length} 行 → ${read.map((t) => t.str).join('/')}`);
  return {
    ...p,
    texts: [...p.texts, ...joinSplitNames(read)],
    fills: p.fills.filter((f) => !drop.has(f)),
    segments: p.segments.filter((s) => s.source !== 'fill' || !(at.has(key(s.a)) && at.has(key(s.b)))),
    curves: p.curves.filter((c) => !(at.has(key(c.p0)) && at.has(key(c.p3)))),
  };
}

/** 画の間があいた字（浴・室）の上半分と下半分が、別の 2 行に分かれたものを 1 行に戻す（行と行の間は、もっとあいている） */
export function joinHalves<T extends { x0: number; y0: number; x1: number; y1: number; upright: boolean }>(lines: T[]): T[] {
  const out = lines.map((g) => ({ ...g }));
  for (let i = 0; i < out.length; i++)
    for (let j = out.length - 1; j >= 0; j--) {
      const [a, b] = [out[i], out[j]];
      if (i === j || !a || a.upright || b.upright) continue;
      const h = Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0);
      const over = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) > h * 0.1 || over < 0.8 * Math.max(a.x1 - a.x0, b.x1 - b.x0) || h > 0.65 * over) continue;
      Object.assign(a, { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
      out.splice(j, 1);
      if (j < i) i--;
    }
  return out;
}

/** 縦に積まれた字を、上から順に横へ並べ直す（字は四角い形。2 字以上に分かれないときは null） */
function unstack(gs: Glyph[], size: number): { polys: Vec2[][]; width: number } | null {
  const rows: { y0: number; y1: number; list: Glyph[] }[] = [];
  for (const g of gs.slice().sort((a, b) => a.y0 - b.y0)) {
    const r = rows[rows.length - 1];
    // 「ニ」「言」のように上下に離れた画は、1 字の高さ（字の幅ほど）に収まるうちは同じ字
    if (r && (g.y0 <= r.y1 + 0.02 || Math.max(r.y1, g.y1) - r.y0 <= size * 1.02)) {
      r.y1 = Math.max(r.y1, g.y1);
      r.list.push(g);
    } else rows.push({ y0: g.y0, y1: g.y1, list: [g] });
  }
  if (rows.length < 2 || rows.some((r) => r.y1 - r.y0 > size * 1.4)) return null;
  const mx = (Math.min(...gs.map((g) => g.x0)) + Math.max(...gs.map((g) => g.x1))) / 2;
  const polys = rows.flatMap((r, i) => {
    const w = Math.max(...r.list.map((g) => g.x1)) - Math.min(...r.list.map((g) => g.x0));
    const my = (r.y0 + r.y1) / 2;
    // 縦書きの長音は縦の棒。横に寝かせて「ー」に戻す
    const lay = r.y1 - r.y0 > size * 0.5 && w < (r.y1 - r.y0) * 0.3;
    return r.list.map((g) => g.f.polygon.map((q) => (lay ? { x: q.y - my, y: mx - q.x } : { x: q.x - mx, y: q.y - my })).map((q) => ({ x: q.x + size * (0.5 + i * 1.1), y: q.y + size / 2 })));
  });
  return { polys, width: size * 1.1 * rows.length };
}
