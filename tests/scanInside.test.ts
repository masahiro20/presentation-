// 画像の図面の中身の読み（離れた短い英字・段の番号・紙の向き・行の切り分け・コンロの丸）。画像は全部ここで描いた合成の物、文字読みは決まった答えを返す代わりの物
import { afterEach, describe, expect, it } from 'vitest';
import type { OcrEngine } from '../src/parser/scanOcr';
import { buildFloor, detectPlans, pageDrawingKind, type PageMm } from '../src/parser/assemble';
import { readFixtures } from '../src/parser/fixtureRead';
import { estimateFromChains, PT_TO_MM } from '../src/parser/scale';
import { findRings, stoveRings } from '../src/parser/scanRings';
import { readShort, shortCells } from '../src/parser/scanShort';
import { readSteps } from '../src/parser/scanSteps';
import { isWriting, planWord, readScanText, splitRows, widenHead, type TextLine } from '../src/parser/scanText';
import { chooseTurn, turnBack, turnGray } from '../src/parser/scanTurn';

const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(G)) if (k.startsWith('__NO_SCAN')) delete G[k];
});

const MM = 300 / 25.4;
const SCALE = 300 / 72;
const paper = (w: number, h: number) => ({ g: new Uint8Array(w * h).fill(255), ink: new Uint8Array(w * h), w, h });
type Paper = ReturnType<typeof paper>;
/** 輪郭だけの四角（字の代わり） */
const glyph = (p: Paper, x0: number, y0: number, W: number, H: number, t = 3): TextLine => {
  for (let y = y0; y < y0 + H; y++)
    for (let x = x0; x < x0 + W; x++)
      if (x < x0 + t || x >= x0 + W - t || y < y0 + t || y >= y0 + H - t) {
        p.g[y * p.w + x] = 20;
        p.ink[y * p.w + x] = 1;
      }
  return { x0, y0, x1: x0 + W, y1: y0 + H, upright: false };
};
/** 呼ばれるたびに、順に答える */
const saying = (...a: [string, number][]): OcrEngine => {
  let i = 0;
  return { line: () => { const [text, conf] = a[Math.min(i++, a.length - 1)]; return { text, conf }; } };
};

describe('離れた短い英字', () => {
  const up = () => {
    const p = paper(200, 200);
    return { p, blobs: [glyph(p, 80, 80, 14, 26), glyph(p, 98, 80, 14, 26)] };
  };
  it('2 文字ぶんの塊を 1 つの語として読み、逆さの UP も拾う', () => {
    const { p, blobs } = up();
    expect(shortCells(blobs, p.ink, p.w, MM)).toHaveLength(1);
    const read = (e: OcrEngine) => readShort(p.g, p.w, p.h, { blobs, ink: p.ink }, MM, e, () => false).map(({ str, turned }) => ({ str, turned }));
    expect(read(saying(['U P', 92]))).toEqual([{ str: 'UP', turned: false }]);
    expect(read(saying(['', 0], ['DN', 88]))).toEqual([{ str: 'DN', turned: true }]);
    // 自信の無い読み・逆さの室名・決まった語でない物は受け取らない
    expect(read(saying(['UP', 60]))).toEqual([]);
    expect(read(saying(['', 0], ['WC', 95]))).toEqual([]);
    expect(read(saying(['TW', 95]))).toEqual([]);
  });
  it('続きの字がとなりにある物は、語の切れ端なので読まない', () => {
    const { p, blobs } = up();
    blobs.push(glyph(p, 116, 78, 40, 30));
    expect(shortCells(blobs, p.ink, p.w, MM).filter((c) => c.x0 === 80 && c.x1 === 112)).toEqual([]);
  });
});

describe('段の番号', () => {
  const stairs = (gap: (i: number) => number) => {
    const p = paper(400, 100);
    const blobs = Array.from({ length: 6 }, (_, i) => glyph(p, 20 + gap(i), 40, 11, 18));
    return { p, blobs };
  };
  const digits = (...n: string[]) => saying(...n.map((s) => [s, 90] as [string, number]));
  const read = ({ p, blobs }: ReturnType<typeof stairs>, e: OcrEngine) => readSteps(p.g, p.w, p.h, { blobs, ink: p.ink }, MM, e).map((q) => q.n);
  it('同じ間隔で 1 ずつ増える並びだけを読み、読み違えた 1 つは並びから直す', () => {
    expect(read(stairs((i) => 50 * i), digits('1', '2', '8', '4', '5', '6'))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(read(stairs((i) => 50 * i), digits('7', '6', '5', '4', '3', '2'))).toEqual([7, 6, 5, 4, 3, 2]);
  });
  it('増えない数字・間隔のばらばらな物は段にしない', () => {
    expect(read(stairs((i) => 50 * i), digits('4', '4', '6', '4', '3', '1'))).toEqual([]);
    expect(read(stairs((i) => 24 * i * i * 0.4 + 24 * i), digits('1', '2', '3', '4', '5', '6'))).toEqual([]);
  });
});

describe('紙の向き', () => {
  it('回した紙の点は、もとの紙の点に戻る', () => {
    const [w, h] = [7, 4];
    const g = Uint8Array.from({ length: w * h }, (_, i) => i);
    for (const turn of [1, 2, 3]) {
      const v = turnGray(g, w, h, turn);
      for (let y = 0; y < v.h; y++)
        for (let x = 0; x < v.w; x++) {
          const [X, Y] = turnBack(x + 0.5, y + 0.5, w, h, turn);
          expect(v.gray[y * v.w + x]).toBe(g[Math.floor(Y) * w + Math.floor(X)]);
        }
    }
  });
  it('そのまま室名が読めれば回さず、読めなければいちばん読める向きにする', () => {
    const asked: number[] = [];
    expect(chooseTurn((t) => (asked.push(t), 3))).toBe(0);
    expect(asked).toEqual([0]);
    expect(chooseTurn((t) => [0, 5, 0, 1][t])).toBe(1);
    expect(chooseTurn((t) => [1, 2, 0, 1][t])).toBe(0);
  });
});

describe('行の切り分け', () => {
  it('室名と、すぐ下の天井高さの行を分ける', () => {
    const p = paper(200, 100);
    for (let i = 0; i < 3; i++) glyph(p, 20 + 26 * i, 20, 22, 24);
    for (let i = 0; i < 4; i++) glyph(p, 20 + 20 * i, 48, 14, 20);
    const all: TextLine = { x0: 20, y0: 20, x1: 100, y1: 68, upright: false };
    expect(splitRows(all, p.ink, p.w, 14).map((r) => [r.y0, r.y1])).toEqual([[20, 44], [48, 68]]);
    expect(splitRows({ ...all, y1: 44 }, p.ink, p.w, 14)).toHaveLength(1);
  });
  it('帖数の頭の「( 3.」まで行を広げる', () => {
    const at = (x0: number, W: number): TextLine => ({ x0, x1: x0 + W, y0: 20, y1: 44, upright: false });
    const line = at(80, 60);
    expect(widenHead(line, [at(40, 6), at(58, 12)])).toMatchObject({ x0: 40, x1: 140 });
    expect(widenHead(line, [])).toBeNull();
    // 読む向きの上に続く字（下から上へ書いた行の頭は下）
    const v = (y0: number, H: number): TextLine => ({ y0, y1: y0 + H, x0: 20, x1: 44, upright: true });
    expect(widenHead(v(80, 60), [v(152, 12)])).toMatchObject({ y0: 80, y1: 164 });
  });
});

describe('室名の受け取り', () => {
  it('一覧に無い「◯◯部屋」、英字のパントリー、点を打った LDK', () => {
    expect(planWord('支度 部屋', 90)?.str).toBe('支度部屋');
    expect(planWord('支度 部屋', 60)).toBeNull();
    expect(planWord('PANTRY', 70)?.str).toBe('pantry');
    expect(planWord('L・D・K', 80)?.str).toBe('LDK');
    expect(planWord('北 立 面 図', 88)?.str).toBe('北立面図');
    G.__NO_SCAN_WORDS = true;
    expect(planWord('北 立 面 図', 88)).toBeNull();
    expect(planWord('PANTRY', 70)?.str).not.toBe('pantry');
  });
  it('長い線を「一 一 一」と読んだ行は、字として消さない', () => {
    expect(isWriting({ text: 'ペー 一 一 一 一 一 ーー', conf: 79 })).toBe(false);
    expect(isWriting({ text: '開口 部 の 断熱 性 能', conf: 94 })).toBe(true);
    expect(isWriting({ text: '開口 部', conf: 60 })).toBe(false);
    G.__NO_SCAN_DASHES = true;
    expect(isWriting({ text: 'ペー 一 一 一 一 一 ーー', conf: 79 })).toBe(true);
  });
  it('文字の無い紙からは何も作らない', async () => {
    expect(await readScanText(new Uint8Array(300 * 300).fill(255), 300, 300, SCALE, saying(['洋室', 95]))).toMatchObject({ texts: [], erase: [] });
  });
});

describe('コンロの丸', () => {
  const ring = (p: Paper, cx: number, cy: number, r: number, hole = r - 2.5, ky = 1) => {
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const d = Math.hypot(x - cx, (y - cy) / ky);
      if (d <= r && d >= hole) p.g[y * p.w + x] = 20;
    }
  };
  it('近くに集まった、中の空いた丸を戻す', () => {
    const p = paper(200, 200);
    ring(p, 80, 70, 14);
    ring(p, 80, 110, 14);
    ring(p, 110, 90, 10);
    const c = stoveRings(p.g, p.w, p.h, SCALE, []);
    expect(c).toHaveLength(12);
    expect(c[0].p0.x * SCALE).toBeCloseTo(94.75, 0);
    // 文字として読めた所の丸は使わない
    expect(stoveRings(p.g, p.w, p.h, SCALE, [{ x0: 60, y0: 50, x1: 130, y1: 100 }])).toEqual([]);
    G.__NO_SCAN_RINGS = true;
    expect(stoveRings(p.g, p.w, p.h, SCALE, [])).toEqual([]);
  });
  it('台の線が長く読めても、キッチンはコンロの入る所に置く', () => {
    const room = { id: 'r', name: 'LDK', type: 'ldk', polygon: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 7000 }, { x: 0, y: 7000 }], area: 35, labelPos: { x: 2000, y: 3000 } } as unknown as Parameters<typeof readFixtures>[2][number];
    const k = 0.5523;
    const circle = (x: number, y: number, r: number) =>
      [[1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]].map(([a, b, c, d]) => ({
        p0: { x: x + r * a, y: y + r * b }, p1: { x: x + r * (a + k * c), y: y + r * (b + k * d) }, p2: { x: x + r * (c + k * a), y: y + r * (d + k * b) }, p3: { x: x + r * c, y: y + r * d },
      }));
    const arcs = [...circle(4600, 700, 110), ...circle(4600, 1000, 110)];
    const segs = [{ a: { x: 4300, y: 60 }, b: { x: 4300, y: 6900 }, width: 0.2, dashed: false, source: 'stroke' as const }];
    const at = (traced: boolean) => readFixtures(segs as never, arcs as never, [{ ...room }], [{ str: 'LDK', x: 2000, y: 3000 }], [], 1, () => false, traced).items.find((i) => i.kind === 'kitchen')!;
    expect(Math.abs(at(true).y - 850)).toBeLessThan(1400);
    expect(at(false).y).toBeGreaterThan(3000);
    G.__NO_SCAN_STOVE_IN = true;
    expect(at(true).y).toBeGreaterThan(3000);
  });
  it('1 つだけの丸・塗った点・縦長の輪は使わない', () => {
    const p = paper(300, 200);
    ring(p, 60, 60, 14);
    expect(findRings(p.g, p.w, p.h, MM)).toHaveLength(1);
    expect(stoveRings(p.g, p.w, p.h, SCALE, [])).toEqual([]);
    const q = paper(300, 200);
    ring(q, 60, 60, 14, 0);
    ring(q, 95, 60, 14, 0);
    ring(q, 160, 60, 10, 7, 1.5);
    ring(q, 185, 60, 10, 7, 1.5);
    expect(findRings(q.g, q.w, q.h, MM)).toEqual([]);
  });
});

describe('階段から離れた所の UP', () => {
  const O = 5000;
  const box = (x0: number, y0: number, x1: number, y1: number) => [{ x: O + x0 - 53, y: O + y0 - 53 }, { x: O + x1 + 53, y: O + y0 - 53 }, { x: O + x1 + 53, y: O + y1 + 53 }, { x: O + x0 - 53, y: O + y1 + 53 }];
  const line = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.2, dashed: false, source: 'stroke' as const });
  /** 左上に 8 段のまっすぐな階段（壁で囲んだ 910 × 2,730）。UP は反対の隅の段差の所にしか読めていない */
  const page = (traced: boolean): PageMm => {
    const walls = [box(0, 0, 7280, 0), box(0, 5460, 7280, 5460), box(0, 0, 0, 5460), box(7280, 0, 7280, 5460), box(910, 0, 910, 2730), box(910, 2730, 7280, 2730), box(3640, 0, 3640, 2730)];
    const text = (str: string, x: number, y: number, size = 300) => ({ str, x: O + x, y: O + y, size, angle: 0 });
    return {
      pageIndex: 0,
      segs: [
        ...walls.flatMap((w) => w.map((a, i) => ({ a, b: w[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#808080' }))),
        ...Array.from({ length: 9 }, (_, i) => line(O + 53, O + 300 + i * 240, O + 857, O + 300 + i * 240)),
        line(0, 0, 500, 0), line(29000, 20500, 29700, 20500), line(29700, 20000, 29700, 21000),
      ],
      arcs: [], fills: [], masks: [],
      texts: [text('洋室', 2200, 1300), text('洋室', 5400, 1300), text('LDK', 3600, 4000), text('UP', 6900, 5000, 200), text('1 階', 3000, 6500, 398), text('平 面 図', 4450, 6500, 398)],
      colorFills: walls.map((poly) => ({ poly, color: '#808080' })),
      ...(traced ? { traced: true } : {}),
    };
  };
  const stairs = (traced: boolean) => buildFloor(detectPlans([page(traced)], [])[0], 1, 0, []).stairs.length;
  it('画像の図面では、段の並びを階段として残す（CAD の図面は今までどおり）', () => {
    expect(stairs(true)).toBe(1);
    expect(stairs(false)).toBe(0);
    G.__NO_SCAN_FARMARK = true;
    expect(stairs(true)).toBe(0);
  });
});

describe('画像の図面の縮尺', () => {
  it('ありえない縮尺でそろった数字の並びは使わない', () => {
    // 1/100 の並び 3 つと、1/17 でそろう注記の数字
    const row = (y: number, den: number, n: number) => Array.from({ length: n }, (_, i) => ({ str: '910', cx: 100 + (i * 910) / (den * PT_TO_MM), cy: y, size: 6, width: 12, angle: 0 }));
    const page = (fromScan: boolean) => ({ texts: [...row(100, 100, 4), ...row(200, 17, 7)], fromScan }) as unknown as Parameters<typeof estimateFromChains>[0];
    expect(estimateFromChains(page(true))!.mmPerPt / PT_TO_MM).toBeCloseTo(100, 0);
    expect(estimateFromChains(page(false))!.mmPerPt / PT_TO_MM).toBeCloseTo(17, 0);
    G.__NO_SCAN_SANE_SCALE = true;
    expect(estimateFromChains(page(true))!.mmPerPt / PT_TO_MM).toBeCloseTo(17, 0);
  });
});

describe('立面図のページ', () => {
  it('窓の脇に室名があっても、立面図の題が 2 つ以上なら間取りとして読まない（画像の図面だけ）', () => {
    const texts = ['北立面図', '東立面図', '主寝室', '洋室', '洋室', 'トイレ'].map((str) => ({ str }));
    const kind = (traced: boolean) => pageDrawingKind(texts, { traced, docHasRooms: true, multiPage: true });
    expect(kind(true)).toBe('elevation');
    expect(kind(false)).toBe('plan');
    expect(pageDrawingKind([...texts, { str: '1階平面図' }], { traced: true, docHasRooms: true, multiPage: true })).toBe('plan');
    G.__NO_SCAN_ELEV_PAGE = true;
    expect(kind(true)).toBe('plan');
  });
});

describe('線だけが根拠の広い引戸', () => {
  const O = 5000;
  const box = (x0: number, y0: number, x1: number, y1: number) => [{ x: O + x0 - 53, y: O + y0 - 53 }, { x: O + x1 + 53, y: O + y0 - 53 }, { x: O + x1 + 53, y: O + y1 + 53 }, { x: O + x0 - 53, y: O + y1 + 53 }];
  const line = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.2, dashed: false, source: 'stroke' as const });
  /** 洋室と LDK の間の壁が、幅 gap だけ 2 本の線で描かれている */
  const page = (gap: number, tick: boolean, traced: boolean): PageMm => {
    const [a, b] = [3640 - gap / 2, 3640 + gap / 2];
    const walls = [box(0, 0, 7280, 0), box(0, 5460, 7280, 5460), box(0, 0, 0, 5460), box(7280, 0, 7280, 5460), box(0, 2730, a - 53, 2730), box(b + 53, 2730, 7280, 2730)];
    const text = (str: string, x: number, y: number, size = 300) => ({ str, x: O + x, y: O + y, size, angle: 0 });
    return {
      pageIndex: 0,
      segs: [
        ...walls.flatMap((w) => w.map((p, i) => ({ a: p, b: w[(i + 1) % 4], width: 0, dashed: false, source: 'fill' as const, color: '#808080' }))),
        line(O + a, O + 2700, O + b, O + 2700), line(O + a, O + 2760, O + b, O + 2760),
        ...(tick ? [line(O + 3640, O + 2430, O + 3640, O + 3030)] : []),
        line(0, 0, 500, 0), line(29000, 20500, 29700, 20500), line(29700, 20000, 29700, 21000),
      ],
      arcs: [], fills: [], masks: [],
      texts: [text('洋室', 3600, 1300), text('LDK', 3600, 4200), text('1 階', 3000, 6500, 398), text('平 面 図', 4450, 6500, 398)],
      colorFills: walls.map((poly) => ({ poly, color: '#808080' })),
      ...(traced ? { traced: true } : {}),
    };
  };
  const kinds = (gap: number, tick: boolean, traced: boolean) => buildFloor(detectPlans([page(gap, tick, traced)], [])[0], 1, 0, []).openings.map((o) => o.kind);
  it('画像の図面で、印の無い幅 1m 以上は建具なしの開口。印のある物・ふつうの幅・CAD の図面は引戸のまま', () => {
    expect(kinds(1820, false, true)).toEqual(['open']);
    expect(kinds(1820, true, true)).toEqual(['sliding']);
    expect(kinds(800, false, true)).toEqual(['sliding']);
    expect(kinds(1820, false, false)).toEqual(['sliding']);
    G.__NO_SCAN_SLIDE = true;
    expect(kinds(1820, false, true)).toEqual(['sliding']);
  });
});
