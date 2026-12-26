// 読み取りの 14 巡目（チケット 66: スマートフォンで撮った・スキャンした図面）の決まり。画像は全部ここで描いた合成の物。決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import { isDrawingLike } from '../src/parser/index';
import { fillHollowWalls } from '../src/parser/scanHollow';
import { applyPhoto, measurePhoto } from '../src/parser/scanPhoto';
import { findTextLines, planWord } from '../src/parser/scanText';
import { inkGray, isBlurred } from '../src/parser/scanVector';

const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(G)) if (k.startsWith('__NO_SCAN')) delete G[k];
});

type RGB = [number, number, number];
/** 画素ごとの色から rgba を作る */
function picture(w: number, h: number, at: (x: number, y: number) => RGB): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = at(x, y);
      const i = (y * w + x) * 4;
      [px[i], px[i + 1], px[i + 2], px[i + 3]] = [...c, 255];
    }
  return px;
}

describe('撮った紙を、白くまっすぐな紙に戻す', () => {
  // A4 横を 150dpi で
  const [W, H, S] = [1754, 1240, 150 / 72];
  const T = 0.013;
  /** 縦横の線の図面。tilt ぶん傾ける */
  const line = (x: number, y: number, tilt: number): boolean => {
    const X = x - W / 2 + tilt * (y - H / 2) + W / 2;
    const Y = y - H / 2 - tilt * (x - W / 2) + H / 2;
    if (X < 200 || X > W - 200 || Y < 150 || Y > H - 150) return false;
    return (X - 200) % 150 < 3 || (Y - 150) % 130 < 3;
  };
  const shade = (x: number, y: number) => 0.62 + 0.3 * (x / W) - 0.12 * (y / H);
  const photo = picture(W, H, (x, y) => {
    if (x < 22 || y > H - 20) return [70, 52, 40];
    const k = shade(x, y) * (line(x, y, T) ? 0.2 : 1);
    return [250 * k, 244 * k, 226 * k];
  });

  it('白くまっすぐな紙には何もしない', () => {
    expect(measurePhoto(picture(W, H, (x, y) => (line(x, y, 0) ? [30, 30, 30] : [255, 255, 255])), W, H, S)).toBeNull();
  });

  it('まっすぐな線のある紙は、下に斜めの線の束があっても回さない', () => {
    const skew = (x: number, y: number) => (y > 640 ? x > 200 && x < W - 200 && y < H - 150 && (y - 0.006 * (x - W / 2)) % 60 < 3 : line(x, y, 0));
    expect(measurePhoto(picture(W, H, (x, y) => (skew(x, y) ? [30, 30, 30] : [255, 255, 255])), W, H, S)).toBeNull();
  });

  it('影・紙の色・机の縁を消し、傾きを戻す', () => {
    const fix = measurePhoto(photo, W, H, S)!;
    expect(fix.flat).not.toBeNull();
    expect(fix.warp).not.toBeNull();
    const out = applyPhoto(photo, W, H, S, fix);
    const lum = (x: number, y: number) => out[(y * W + x) * 4 + 1];
    // 線の間の紙は、どこでも白い（机の縁も）
    for (const [x, y] of [[8, 600], [280, 210], [1470, 210], [280, 1000], [1470, 1000], [900, H - 6]]) expect(lum(x, y)).toBeGreaterThan(235);
    // 横の線は、左の端と右の端で同じ高さにある
    const top = (x: number) => { for (let y = 560; y < 700; y++) if (lum(x, y) < 130) return y; return -1; };
    expect(top(280)).toBeGreaterThan(0);
    expect(Math.abs(top(280) - top(1430))).toBeLessThanOrEqual(2);
    // 直す前は写真とみなして読まなかった
    expect(isDrawingLike(photo, W, H, [])).toBe(false);
    expect(isDrawingLike(out, W, H, [])).toBe(true);
  });

  it('切ると、直さない', () => {
    G.__NO_SCAN_FLATTEN = true;
    G.__NO_SCAN_STRAIGHT = true;
    expect(measurePhoto(photo, W, H, S)).toBeNull();
  });

  it('風景の写真は、直しても図面とはみなさない', () => {
    const view = picture(W, H, (x, y) => {
      const n = 40 * Math.sin(x / 37) * Math.cos(y / 23) + 30 * Math.sin((x + 2 * y) / 91);
      return y < H * 0.45 ? [120 + n, 160 + n, 205 + n / 2] : [95 + n, 120 + n, 70 + n];
    });
    expect(measurePhoto(view, W, H, S)).toBeNull();
    expect(isDrawingLike(view, W, H, [])).toBe(false);
  });
});

describe('中空の 2 本線で描いた壁', () => {
  const SC = 300 / 72;
  const MM = 300 / 25.4;
  /** 9.1m × 7.28m の家を 1/100 で。壁は厚み 1.5mm の 2 本線、910 ごとに間柱。上の壁の真ん中に、ガラスの線の通った窓 */
  function house(solid = false) {
    const w = Math.round(130 * MM);
    const h = Math.round(110 * MM);
    const g = new Uint8Array(w * h).fill(255);
    const rect = (x0: number, y0: number, x1: number, y1: number, v = 40) => {
      for (let y = Math.round(y0 * MM); y < Math.round(y1 * MM); y++) for (let x = Math.round(x0 * MM); x < Math.round(x1 * MM); x++) g[y * w + x] = v;
    };
    const t = 0.15;
    const [X0, Y0, X1, Y1] = [15, 15, 106, 87.8];
    const D = 1.5;
    for (const y of [Y0, Y1]) {
      if (solid) rect(X0, y, X1 + D, y + D);
      rect(X0, y, X1 + D, y + t);
      rect(X0, y + D - t, X1 + D, y + D);
      for (let x = X0; x <= X1 + 0.1; x += 9.1) if (y !== Y0 || x < 45 || x > 75) for (const k of [0, D - t]) rect(x + k, y, x + k + t, y + D);
    }
    for (const x of [X0, X1]) {
      if (solid) rect(x, Y0, x + D, Y1 + D);
      rect(x, Y0, x + t, Y1 + D);
      rect(x + D - t, Y0, x + D, Y1 + D);
      for (let y = Y0; y <= Y1 + 0.1; y += 9.1) for (const k of [0, D - t]) rect(x, y + k, x + D, y + k + t);
    }
    // 窓: 51.4 〜 69.6 にガラスの線と両端の枠
    if (!solid) {
      rect(51.4, Y0 + D / 2 - t / 2, 69.6, Y0 + D / 2 + t / 2);
      for (const x of [51.4, 69.6 - t]) rect(x, Y0, x + t, Y0 + D);
    }
    const at = (x: number, y: number) => g[Math.round(y * MM) * w + Math.round(x * MM)];
    return { g, w, h, at, mid: Y0 + D * 0.3 };
  }

  it('壁の中を塗り、ガラスの線の通る窓は塗らない', () => {
    const p = house();
    expect(p.at(30, p.mid)).toBe(255);
    expect(fillHollowWalls(p.g, p.w, p.h, SC, 100, [])).toBeGreaterThan(250);
    expect(p.at(30, p.mid)).toBe(40);
    expect(p.at(15.75, 60)).toBe(40);
    expect(p.at(60, p.mid)).toBe(255);
    // 部屋の中は塗らない
    expect(p.at(60, 50)).toBe(255);
  });

  it('もとから塗った壁の図面と、切ったときは、何もしない', () => {
    const p = house(true);
    expect(fillHollowWalls(p.g, p.w, p.h, SC, 100, [])).toBe(0);
    const q = house();
    G.__NO_SCAN_HOLLOW = true;
    expect(fillHollowWalls(q.g, q.w, q.h, SC, 100, [])).toBe(0);
    expect(q.at(30, q.mid)).toBe(255);
  });
});

describe('撮った図面の文字の並び', () => {
  const [W, H] = [400, 400];
  /** 寝かせた数字（幅 20 × 高さ 12 の輪）を縦に 4 つ積む */
  const stacked = () => {
    const g = new Uint8Array(W * H).fill(255);
    for (let k = 0; k < 4; k++)
      for (let y = 0; y < 12; y++) for (let x = 0; x < 20; x++) if (x < 3 || x > 16 || y < 3 || y > 8) g[(150 + k * 15 + y) * W + 100 + x] = 30;
    return g;
  };
  it('縦の寸法線の、寝かせた数字を 1 つの縦の行にまとめる', () => {
    const { lines } = findTextLines(stacked(), W, H, 300 / 72);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ upright: true, x0: 100, x1: 120, y0: 150, y1: 207 });
  });
  it('切ると、1 文字ずつの横の行に割れる', () => {
    G.__NO_SCAN_STACK = true;
    expect(findTextLines(stacked(), W, H, 300 / 72).lines.every((l) => !l.upright)).toBe(true);
  });
  it('にじんだ画像を見分ける', () => {
    const edge = (soft: number) => {
      const g = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = Math.max(40, Math.min(255, 40 + ((Math.abs((x % 40) - 20) - 3) * 215) / soft));
      return g;
    };
    expect(isBlurred(edge(1), W, H)).toBe(false);
    expect(isBlurred(edge(6), W, H)).toBe(true);
  });
});

describe('にじんだ字の読み違い', () => {
  it('片方の字だけで決まる名前と、線の切れ端の付いた名前を直す', () => {
    for (const [raw, conf, name] of [['収 負', 45, '収納'], ['物 信', 67, '物入'], ['玄 間', 55, '玄関'], ['唄 抜', 45, '吹抜'], ['脱衣 富', 49, '脱衣室'], ['し DK', 78, 'LDK'], ['U 巳', 44, 'UB'], ['UB1616', 92, 'UB'], ['1 物 入', 44, '物入'], ['バル コ ニ', 91, 'バルコニー']] as const)
      expect(planWord(raw, conf), raw).toEqual({ str: name, fixed: true });
    G.__NO_SCAN_MEND = true;
    expect(planWord('収 負', 45)).toBeNull();
  });
  it('別の言葉は、名前に直さない', () => {
    for (const [raw, conf] of [['物 干', 80], ['1 階 下', 40], ['浴室 換 !', 76], ['送 室', 35]] as const) expect(planWord(raw, conf)?.str ?? null, raw).toBeNull();
    expect(planWord('熱 玄 関', 91)?.str).not.toBe('玄関');
  });
  it('縮尺の斜線の読み違いを戻し、寸法とは混ぜない', () => {
    expect(planWord('17100', 89)).toEqual({ str: '1/100' });
    expect(planWord('17 100', 90)).toEqual({ str: '1/100' });
    expect(planWord('17, 100', 90)).toEqual({ str: '17,100' });
    expect(planWord('平面 図 S=1/60', 91)?.str).toContain('1/60');
    G.__NO_SCAN_RATIO = true;
    expect(planWord('17100', 89)).toBeNull();
  });
});
