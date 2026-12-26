/**
 * スマートフォンで撮った・手で置いてスキャンした図面を、「白い紙にまっすぐ置いた」画像に直す。
 *
 *  1. 明るさ: 紙の明るさを小さな升目ごとに測って割る（影・むら・紙の色を消す）。紙の外（机）は白にする
 *  2. 傾き・台形のゆがみ: 横の線の傾きを上から下へ、縦の線の傾きを左から右へ測り、4 本の線の作る四角形を長方形に戻す
 *
 * 紙が白く、まっすぐなページには何もしない（null を返す）。写真のページにも何もしない。
 */

/** 3×3（行ごと）。直した紙の座標（pt）→ もとのページの座標（pt） */
export type Warp = [number, number, number][];

export interface PhotoFix {
  /** 紙の明るさ（升目ごと）と紙の色。null = もとから白い */
  flat: { level: Float32Array; tw: number; th: number; size: number; tint: [number, number, number] } | null;
  /** 紙の外（1 = 外）。1 画素 = 1/scale pt */
  outside: { mask: Uint8Array; w: number; h: number; scale: number } | null;
  warp: Warp | null;
}

const off = (name: 'FLATTEN' | 'STRAIGHT'): boolean => !!(globalThis as Record<string, unknown>)[`__NO_SCAN_${name}`];

/** 升目の明るさを、画素の位置で滑らかに読む */
function levelAt(f: NonNullable<PhotoFix['flat']>, x: number, y: number): number {
  const u = Math.min(f.tw - 1, Math.max(0, x / f.size - 0.5));
  const v = Math.min(f.th - 1, Math.max(0, y / f.size - 0.5));
  const i = Math.min(f.tw - 2, u | 0);
  const j = Math.min(f.th - 2, v | 0);
  const a = u - i;
  const b = v - j;
  const k = j * f.tw + i;
  const L = f.level;
  return (L[k] * (1 - a) + L[k + 1] * a) * (1 - b) + (L[k + f.tw] * (1 - a) + L[k + f.tw + 1] * a) * b;
}

/** 紙の明るさのむらと、紙の外 */
function measurePaper(rgba: Uint8ClampedArray, w: number, h: number, scale: number): Pick<PhotoFix, 'flat' | 'outside'> | null {
  const none = { flat: null, outside: null };
  const mm = (scale * 72) / 25.4;
  const size = Math.max(8, Math.round(5 * mm));
  const tw = Math.ceil(w / size);
  const th = Math.ceil(h / size);
  if (tw < 4 || th < 4) return none;
  const lum = new Uint8Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
  const raw = new Float32Array(tw * th);
  for (let ty = 0; ty < th; ty++)
    for (let tx = 0; tx < tw; tx++) {
      const hist = new Uint32Array(256);
      let n = 0;
      for (let y = ty * size; y < Math.min(h, (ty + 1) * size); y += 2) for (let x = tx * size; x < Math.min(w, (tx + 1) * size); x += 2) {
        hist[lum[y * w + x]]++;
        n++;
      }
      let c = 0;
      let v = 255;
      while (v > 0 && (c += hist[v]) < n * 0.2) v--;
      raw[ty * tw + tx] = v;
    }
  const sorted = [...raw].sort((a, b) => a - b);
  const paper = sorted[Math.floor(sorted.length * 0.75)];
  // ほとんどの升目が白ければ、もとから白い紙（きれいなスキャン・CAD から出した画像）
  if (sorted.filter((v) => v >= 243).length >= sorted.length * 0.9 || paper < 70) return none;
  // 紙なら、影が差していても、となりの升目との明るさの差はごくわずか（撮った図面で 8 割の升目が 1% 以内、パース・航空写真は 4% 以上）。
  // 写真を紙とみなすと、升目ごとに明るさをならして白くしてしまい、「図面」と見分けがつかなくなる
  const step: number[] = [];
  for (let y = 0; y < th; y++) for (let x = 1; x < tw; x++) step.push(Math.abs(Math.log((raw[y * tw + x] + 1) / (raw[y * tw + x - 1] + 1))));
  if (step.sort((a, b) => a - b)[Math.floor(step.length * 0.8)] > 0.025) return null;
  // 紙の外 = ページの縁につながる、暗い（紙の半分より暗い）太い所。細い線（図面の枠）を伝って中へ入らないよう、細い所を消してからたどる
  const q = Math.max(1, Math.round(mm * 0.35));
  const sw = Math.ceil(w / q);
  const sh = Math.ceil(h / q);
  const dark = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) dark[y * sw + x] = lum[Math.min(h - 1, y * q) * w + Math.min(w - 1, x * q)] < paper * 0.52 ? 1 : 0;
  const R = 2;
  const thick = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      let ok = 1;
      for (let dy = -R; dy <= R && ok; dy++) for (let dx = -R; dx <= R; dx++) {
        const X = x + dx;
        const Y = y + dy;
        if (X >= 0 && Y >= 0 && X < sw && Y < sh && !dark[Y * sw + X]) {
          ok = 0;
          break;
        }
      }
      thick[y * sw + x] = ok;
    }
  const out = new Uint8Array(sw * sh);
  const stack: number[] = [];
  const push = (i: number) => {
    if (thick[i] && !out[i]) {
      out[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < sw; x++) (push(x), push((sh - 1) * sw + x));
  for (let y = 0; y < sh; y++) (push(y * sw), push(y * sw + sw - 1));
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % sw;
    if (x) push(i - 1);
    if (x < sw - 1) push(i + 1);
    if (i >= sw) push(i - sw);
    if (i < sw * (sh - 1)) push(i + sw);
  }
  // 縁のぼけた所まで広げる。ページの縁の 1mm も外とみなす
  const mask = new Uint8Array(sw * sh);
  const G = R + 3;
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      if (x < 3 || y < 3 || x >= sw - 3 || y >= sh - 3) mask[y * sw + x] = 1;
      if (!out[y * sw + x]) continue;
      for (let dy = -G; dy <= G; dy++) for (let dx = -G; dx <= G; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < sw && y + dy < sh) mask[(y + dy) * sw + x + dx] = 1;
    }
  // 紙の外・黒く塗った所の升目は、まわりの紙の明るさで埋める
  let level = Float32Array.from(raw, (v, i) => {
    const x = Math.min(sw - 1, Math.round((((i % tw) + 0.5) * size) / q));
    const y = Math.min(sh - 1, Math.round((((i / tw) | 0) + 0.5) * size / q));
    return mask[y * sw + x] || v < paper * 0.45 ? 0 : v;
  });
  for (let n = 0; n < tw + th && level.some((v) => !v); n++) {
    const next = level.slice();
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      if (level[y * tw + x]) continue;
      let s = 0;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const v = x + dx >= 0 && y + dy >= 0 && x + dx < tw && y + dy < th ? level[(y + dy) * tw + x + dx] : 0;
        if (v) (s += v), c++;
      }
      if (c) next[y * tw + x] = s / c;
    }
    level = next;
  }
  // 塗った部屋・濃い所で下がった升目は、まわり（5×5）の真ん中の値の 0.88 倍までに
  const med = level.map((_, i) => {
    const v: number[] = [];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const [x, y] = [(i % tw) + dx, ((i / tw) | 0) + dy];
      if (x >= 0 && y >= 0 && x < tw && y < th) v.push(level[y * tw + x]);
    }
    return v.sort((a, b) => a - b)[Math.floor(v.length * 0.6)];
  });
  level = level.map((v, i) => Math.max(v, med[i] * 0.88));
  // 紙の色: 明るい画素の R・G・B の平均の比
  const sum = [0, 0, 0];
  for (let y = 0; y < h; y += 5) for (let x = 0; x < w; x += 5) {
    const i = y * w + x;
    if (mask[Math.min(sh - 1, (y / q) | 0) * sw + Math.min(sw - 1, (x / q) | 0)] || lum[i] < level[Math.min(th - 1, (y / size) | 0) * tw + Math.min(tw - 1, (x / size) | 0)] * 0.97) continue;
    for (let c = 0; c < 3; c++) sum[c] += rgba[i * 4 + c];
  }
  const m = (sum[0] * 77 + sum[1] * 150 + sum[2] * 29) / 256 || 1;
  const tint = sum.map((s) => Math.min(1.25, Math.max(0.8, s / m || 1))) as [number, number, number];
  return { flat: { level, tw, th, size: size / scale, tint }, outside: { mask, w: sw, h: sh, scale: scale / q } };
}

/**
 * 横（縦）の線の傾きを、紙を帯に分けて測る。戻り値は、帯の真ん中の位置 at での傾き（横の線なら dy/dx）と確かさ
 */
export function bandSlopes(ink: Uint8Array, w: number, h: number, hor: boolean, minRun: number, bands = 6): { at: number; slope: number; weight: number }[] {
  const n = hor ? w : h;
  const m = hor ? h : w;
  const at = hor ? (t: number, o: number) => ink[o * w + t] : (t: number, o: number) => ink[t * w + o];
  const T: number[][] = Array.from({ length: bands }, () => []);
  const O: number[][] = Array.from({ length: bands }, () => []);
  for (let o = 1; o < m - 1; o++) {
    const b = Math.min(bands - 1, Math.floor((o * bands) / m));
    let s = -1;
    for (let t = 0; t <= n; t++) {
      if (t < n && at(t, o)) {
        if (s < 0) s = t;
        continue;
      }
      if (s >= 0 && t - s >= minRun) for (let k = s; k < t; k += 3) if (!at(k, o - 1) || !at(k, o + 1)) (T[b].push(k - n / 2), O[b].push(o));
      s = -1;
    }
  }
  const pad = Math.ceil(n * 0.03) + 2;
  return T.flatMap((ts, b) => {
    const os = O[b];
    if (ts.length < 200) return [];
    const hist = new Float32Array(m + 2 * pad);
    const score = (s: number) => {
      hist.fill(0);
      for (let i = 0; i < ts.length; i++) hist[Math.round(os[i] - s * ts[i]) + pad]++;
      let v = 0;
      // 隣の 2 列をまとめて数える（線の太さの分）
      for (let i = 1; i < hist.length; i++) v += (hist[i] + hist[i - 1]) ** 2;
      return v;
    };
    let best = { s: 0, v: 0 };
    const all: number[] = [];
    for (let s = -0.05; s <= 0.0501; s += 0.001) {
      const v = score(s);
      all.push(v);
      if (v > best.v) best = { s, v };
    }
    for (const st of [0.0004, 0.00015]) for (const c = best.s, k = [-3, -2, -1, 1, 2, 3], i = { n: 0 }; i.n < k.length; i.n++) {
      const s = c + k[i.n] * st;
      const v = score(s);
      if (v > best.v) best = { s, v };
    }
    const mid = all.sort((p, q) => p - q)[all.length >> 1];
    return best.v > mid * 1.6 ? [{ at: ((b + 0.5) * m) / bands, slope: best.s, weight: Math.sqrt(best.v) }] : [];
  });
}

/** 帯ごとの傾き → 位置の 1 次式 a + b·(at − 真ん中)。離れた値は外す */
export function fitSlopes(v: { at: number; slope: number; weight: number }[], len: number): { a: number; b: number } | null {
  if (!v.length) return null;
  const sorted = [...v].sort((p, q) => p.slope - q.slope);
  const all = sorted.reduce((s, q) => s + q.weight, 0);
  let c = 0;
  const med = sorted.find((q) => (c += q.weight) * 2 >= all)!.slope;
  let use = v.filter((q) => Math.abs(q.slope - med) < 0.013);
  for (let round = 0; ; round++) {
    const W = use.reduce((s, q) => s + q.weight, 0);
    const mx = use.reduce((s, q) => s + q.weight * (q.at - len / 2), 0) / W;
    const my = use.reduce((s, q) => s + q.weight * q.slope, 0) / W;
    const xx = use.reduce((s, q) => s + q.weight * (q.at - len / 2 - mx) ** 2, 0);
    const xy = use.reduce((s, q) => s + q.weight * (q.at - len / 2 - mx) * (q.slope - my), 0);
    const spread = Math.max(...use.map((q) => q.at)) - Math.min(...use.map((q) => q.at));
    const b = use.length >= 3 && spread > len * 0.3 && xx > 0 ? xy / xx : 0;
    const a = my - b * mx;
    const keep = use.filter((q) => Math.abs(a + b * (q.at - len / 2) - q.slope) < 0.0016);
    if (keep.length === use.length || keep.length < 2 || round > 4) return { a, b };
    use = keep;
  }
}

/** 4 点 → 4 点の射影（3×3） */
export function homography(src: [number, number][], dst: [number, number][]): Warp {
  const A: number[][] = [];
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      for (let j = c; j < 9; j++) A[r][j] -= k * A[c][j];
    }
  }
  const s = A.map((r, i) => r[8] / r[i]);
  return [[s[0], s[1], s[2]], [s[3], s[4], s[5]], [s[6], s[7], 1]];
}

/** 傾き・台形を測って、まっすぐに戻す射影（ずれがどこでも 0.4mm に届かなければ null） */
export function measureTilt(ink: Uint8Array, w: number, h: number, scale: number): Warp | null {
  const mm = (scale * 72) / 25.4;
  const run = Math.round(2.5 * mm);
  const hs = bandSlopes(ink, w, h, true, run);
  const vs = bandSlopes(ink, w, h, false, run);
  // 画素の並びにぴったり沿う帯が 2 つあれば、傾いていない紙（残りの帯の傾きは、斜めの線や戸の弧の見まちがい）
  if ([...hs, ...vs].filter((q) => Math.abs(q.slope) < 0.0002).length >= 2) return null;
  const H = fitSlopes(hs, h);
  const V = fitSlopes(vs, w);
  if (!H && !V) return null;
  // 片方しか測れなければ、同じ角度だけ回っているとみなす
  const sh = H ?? { a: -V!.a, b: 0 };
  const sv = V ?? { a: -H!.a, b: 0 };
  const [x0, x1, y0, y1] = [w * 0.1, w * 0.9, h * 0.1, h * 0.9];
  /** 横線 y = Y + s(x − w/2) と縦線 x = X + t(y − h/2) の交点 */
  const cross = (X: number, Y: number): [number, number] => {
    const s = sh.a + sh.b * (Y - h / 2);
    const t = sv.a + sv.b * (X - w / 2);
    const y = (Y + s * (X - w / 2) - s * t * (h / 2)) / (1 - s * t);
    return [X + t * (y - h / 2), y];
  };
  const rect: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const quad = rect.map(([x, y]) => cross(x, y));
  if (Math.max(...quad.map((p, i) => Math.hypot(p[0] - rect[i][0], p[1] - rect[i][1]))) < 0.4 * mm) return null;
  return homography(rect.map(([x, y]) => [x / scale, y / scale]), quad.map(([x, y]) => [x / scale, y / scale]));
}

/** ページの画素（rgba、1pt = scale 画素）を見て、直し方を決める。直す所が無ければ null */
export function measurePhoto(rgba: Uint8ClampedArray, w: number, h: number, scale: number): PhotoFix | null {
  const paper = off('FLATTEN') ? { flat: null, outside: null } : measurePaper(rgba, w, h, scale);
  if (!paper) return null;
  let warp: Warp | null = null;
  if (!off('STRAIGHT')) {
    const px = paper.flat ? applyPhoto(rgba, w, h, scale, { ...paper, warp: null }) : rgba;
    const ink = new Uint8Array(w * h);
    for (let i = 0; i < ink.length; i++) ink[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11 < 190 ? 1 : 0;
    warp = measureTilt(ink, w, h, scale);
  }
  return paper.flat || warp ? { ...paper, warp } : null;
}

/** 直した画素（同じ大きさ） */
export function applyPhoto(rgba: Uint8ClampedArray, w: number, h: number, scale: number, fix: PhotoFix): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const { flat, outside, warp } = fix;
  const M = warp;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      out[o + 3] = 255;
      let X = x;
      let Y = y;
      if (M) {
        const u = (x + 0.5) / scale;
        const v = (y + 0.5) / scale;
        const d = M[2][0] * u + M[2][1] * v + M[2][2];
        X = ((M[0][0] * u + M[0][1] * v + M[0][2]) / d) * scale - 0.5;
        Y = ((M[1][0] * u + M[1][1] * v + M[1][2]) / d) * scale - 0.5;
      }
      if (X < 0 || Y < 0 || X > w - 1 || Y > h - 1 || (outside && outside.mask[Math.min(outside.h - 1, ((Y / scale) * outside.scale) | 0) * outside.w + Math.min(outside.w - 1, ((X / scale) * outside.scale) | 0)])) {
        out[o] = out[o + 1] = out[o + 2] = 255;
        continue;
      }
      const x0 = X | 0;
      const y0 = Y | 0;
      const a = X - x0;
      const b = Y - y0;
      const i = (y0 * w + x0) * 4;
      const r = x0 < w - 1 ? 4 : 0;
      const q = y0 < h - 1 ? w * 4 : 0;
      const k = flat ? 262 / levelAt(flat, X / scale, Y / scale) : 1;
      for (let c = 0; c < 3; c++) {
        const v = (rgba[i + c] * (1 - a) + rgba[i + r + c] * a) * (1 - b) + (rgba[i + q + c] * (1 - a) + rgba[i + q + r + c] * a) * b;
        out[o + c] = flat ? (v * k) / flat.tint[c] : v;
      }
    }
  return out;
}
