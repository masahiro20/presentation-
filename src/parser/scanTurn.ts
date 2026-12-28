/**
 * 紙の向き: 間取りごと 90° 回して描いた図面（細長い敷地の図・横に置いた紙）や、逆さに取り込んだ紙では、
 * 字が横に並ばないので、室名も寸法も階の見出しも読めない。字がいちばん読める向きに画素を回して読み、読めた字の位置をもとの紙に戻す。
 * 線と壁は、紙の見たままの向きで起こす（回さない）。
 */
import type { RawText } from './pdfExtract';
import type { OcrEngine } from './scanOcr';
import { findTextLines, lineImage, readScanText, type TextLine } from './scanText';

type Read = Awaited<ReturnType<typeof readScanText>>;

/** 画素を時計まわりに 90° × k 回す */
export function turnGray(g: Uint8Array, w: number, h: number, k: number): { g: Uint8Array; w: number; h: number } {
  if (!k) return { g, w, h };
  const [W, H] = k === 2 ? [w, h] : [h, w];
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const j = k === 1 ? x * W + (h - 1 - y) : k === 2 ? (h - 1 - y) * W + (w - 1 - x) : (w - 1 - x) * W + y;
      out[j] = g[y * w + x];
    }
  return { g: out, w: W, h: H };
}

/** 回した絵の上の点を、もとの絵（w × h）に戻す */
export function unturn(x: number, y: number, w: number, h: number, k: number): { x: number; y: number } {
  return k === 1 ? { x: y, y: h - x } : k === 2 ? { x: w - x, y: h - y } : k === 3 ? { x: w - y, y: x } : { x, y };
}

/** その向きで、日本語としてはっきり読める行の数（行らしい並びを 36 本まで試す） */
function readable(g: Uint8Array, w: number, h: number, scale: number, ocr: OcrEngine): number {
  const { lines, ink } = findTextLines(g, w, h, scale);
  const row = lines.filter((q) => !q.upright && q.x1 - q.x0 >= 2.2 * (q.y1 - q.y0) && q.x1 - q.x0 <= 12 * (q.y1 - q.y0));
  const step = Math.max(1, row.length / 36);
  let n = 0;
  for (let i = 0; i < row.length; i += step) {
    const im = lineImage(g, ink, w, h, row[Math.floor(i)], 1, 1);
    const r = ocr.line(im.gray, im.w, im.h);
    if (r.conf >= 70 && /[ぁ-んァ-ヺ一-龥ー]{2}/.test(r.text.replace(/\s/g, ''))) n++;
  }
  return n;
}

/** 字の起きる向き（時計まわりに 90° × 何回か）。見たままの向きで室名などの言葉が読めていれば 0 */
export function textTurn(texts: RawText[], probe: (k: number) => number): number {
  // 寸法の数字は、ふつうの図面でも縦に書くので数えない
  const words = texts.filter((t) => /[ぁ-んァ-ヺ一-龥ー]{2}|\d階/.test(t.str) || /^[A-Z]{2,3}$/.test(t.str));
  const side = words.filter((t) => Math.abs(t.angle) > 0.1).length;
  const flat = words.length - side;
  if (flat >= 4 && flat * 2 > side) return 0;
  if (side >= 4 && side >= 3 * flat) return 1;
  const n = [probe(0), 0, 0, 0];
  for (const k of [1, 3, 2]) {
    n[k] = probe(k);
    if (n[k] >= 5 && n[k] >= 2 * n[0]) return k;
  }
  return 0;
}

const boxOf = (t: RawText, scale: number) => {
  const [a, b] = Math.abs(Math.sin(t.angle)) > 0.5 ? [t.size, t.width] : [t.width, t.size];
  return { x0: (t.cx - a / 2) * scale, y0: (t.cy - b / 2) * scale, x1: (t.cx + a / 2) * scale, y1: (t.cy + b / 2) * scale };
};

/** 文字を読み、字が横倒しの紙だったら、起こしてもう一度読む。戻り値の位置は、見たままの紙 */
export async function readTurnedText(gray: Uint8Array, w: number, h: number, scale: number, ocr: OcrEngine, onStep?: (done: number, all: number) => void): Promise<Read> {
  const first = await readScanText(gray, w, h, scale, ocr, onStep);
  if ((globalThis as Record<string, unknown>).__NO_SCAN_TURN) return first;
  const k = textTurn(first.texts, (q) => {
    const t = turnGray(gray, w, h, q);
    return readable(t.g, t.w, t.h, scale, ocr);
  });
  if (!k) return first;
  (globalThis as { __scanTrace?: string[] }).__scanTrace?.push(`字を ${k * 90}° 起こして読んだ`);
  const t = turnGray(gray, w, h, k);
  const read = await readScanText(t.g, t.w, t.h, scale, ocr, onStep);
  const angle = (a: number) => {
    const r = a - (k * Math.PI) / 2;
    return r <= -Math.PI - 1e-9 ? r + 2 * Math.PI : r;
  };
  const texts: RawText[] = read.texts.map((q) => {
    const p = unturn(q.cx * scale, q.cy * scale, w, h, k);
    return { ...q, cx: p.x / scale, cy: p.y / scale, angle: angle(q.angle) };
  });
  const erase = read.erase.map((q): TextLine => {
    const [a, b] = [unturn(q.x0, q.y0, w, h, k), unturn(q.x1, q.y1, w, h, k)];
    return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y), upright: k % 2 === 1 ? !q.upright : q.upright };
  });
  // 初めの読みからは、起こして読めた字と重ならない物（枠の縮尺など、見たままの向きの字）だけを足す
  const clear = (b: { x0: number; y0: number; x1: number; y1: number }) => !erase.some((e) => e.x0 < b.x1 && b.x0 < e.x1 && e.y0 < b.y1 && b.y0 < e.y1);
  return { texts: [...texts, ...first.texts.filter((q) => clear(boxOf(q, scale)))], erase: [...erase, ...first.erase.filter(clear)], fixed: [...read.fixed, ...first.fixed] };
}
