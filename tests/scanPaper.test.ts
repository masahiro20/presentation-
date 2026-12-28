// 紙・画像の図面を「家」として読むための決まり: 灰色・斜線の壁（scanGray.ts）、紙の向き（scanTurn.ts）、中空の壁と棚の線（scanHollow.ts）、壁の厚みと窓の間の柱（scanVector.ts）。
// 図形は全部ここで描いた合成の物
import { afterEach, describe, expect, it } from 'vitest';
import { fillGrayWalls } from '../src/parser/scanGray';
import { hollowWalls } from '../src/parser/scanHollow';
import { uprightPage } from '../src/parser/pageFrame';
import { textTurn, turnGray, unturn } from '../src/parser/scanTurn';
import { looseBands, tidyBands, vectorizeScan } from '../src/parser/scanVector';
import { modelFromVectors } from '../src/parser/index';
import { criticalSpots, readingStats } from '../src/parser/readingGate';
import type { BuildingModel } from '../src/core/types';
import type { PageVectors, RawText } from '../src/parser/pdfExtract';

const MM = 300 / 25.4;
const SCALE = 300 / 72;
type Bar = Parameters<typeof tidyBands>[0][number];
const bar = (hor: boolean, o: number, t0: number, t1: number, d: number): Bar => ({ hor, o, t0, t1, d });
const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(G)) if (k.startsWith('__NO_SCAN')) delete G[k];
});

/** 60 × 50mm の四角い家を、2 本の濃い線と中の塗りで描く */
function house(fill: (x: number, y: number) => number) {
  const [w, h] = [Math.round(80 * MM), Math.round(70 * MM)];
  const g = new Uint8Array(w * h).fill(255);
  const box = (x0: number, y0: number, x1: number, y1: number) => {
    const [a, b, c, d] = [x0, y0, x1, y1].map((v) => Math.round(v * MM));
    for (let y = b; y < d; y++) for (let x = a; x < c; x++) g[y * w + x] = x < a + 2 || y < b + 2 || x >= c - 2 || y >= d - 2 ? 50 : fill(x, y);
  };
  box(10, 10, 70, 11.5);
  box(10, 58.5, 70, 60);
  box(10, 11.5, 11.5, 58.5);
  box(68.5, 11.5, 70, 58.5);
  return { g, w, h, at: (x: number, y: number) => g[Math.round(y * MM) * w + Math.round(x * MM)] };
}

describe('灰色・斜線で塗った壁', () => {
  it('墨と読めない灰色の壁の中を黒く塗る。部屋の中は紙のまま', () => {
    const p = house(() => 178);
    expect(fillGrayWalls(p.g, p.w, p.h, SCALE)).toBeGreaterThan(180);
    expect(p.at(40, 10.75)).toBeLessThan(60);
    expect(p.at(10.75, 35)).toBeLessThan(60);
    expect(p.at(40, 35)).toBe(255);
  });

  it('細かい斜線の壁も同じ', () => {
    const p = house((x, y) => ((x + y) % 4 < 2 ? 105 : 200));
    expect(fillGrayWalls(p.g, p.w, p.h, SCALE)).toBeGreaterThan(180);
    expect(p.at(40, 10.75)).toBeLessThan(60);
  });

  it('中が紙の白の 2 本線（中空の壁・図面枠）と、もう黒く塗ってある壁には触らない', () => {
    for (const v of [255, 60]) {
      const p = house(() => v);
      const before = p.g.slice();
      expect(fillGrayWalls(p.g, p.w, p.h, SCALE)).toBe(0);
      expect(Buffer.compare(p.g, before)).toBe(0);
    }
  });

  it('切り替えで前の動きに戻る', () => {
    G.__NO_SCAN_GRAY = true;
    const p = house(() => 178);
    expect(fillGrayWalls(p.g, p.w, p.h, SCALE)).toBe(0);
  });
});

describe('紙の向き', () => {
  const t = (str: string, angle: number): RawText => ({ str, cx: 0, cy: 0, size: 10, width: 30, angle });
  const none = () => 0;
  it('室名が横倒しなら起こす。縦書きの寸法の数字だけでは起こさない', () => {
    const up = -Math.PI / 2;
    expect(textTurn([t('洋室', up), t('トイレ', up), t('階段', up), t('ホール', up), t('1/100', 0)], none)).toBe(1);
    expect(textTurn([t('洋室', 0), t('トイレ', 0), t('階段', 0), t('ホール', 0), ...Array.from({ length: 12 }, () => t('1,820', up))], none)).toBe(0);
  });

  it('言葉が読めなければ、向きを変えて試した中で、はっきり読める向きにする', () => {
    expect(textTurn([], (k) => (k === 3 ? 9 : 1))).toBe(3);
    expect(textTurn([], (k) => (k === 3 ? 4 : 1))).toBe(0);
  });

  it('回した画素の位置が、もとの紙の位置に戻る', () => {
    const [w, h] = [7, 4];
    const g = new Uint8Array(w * h);
    g[1 * w + 5] = 9;
    for (const k of [0, 1, 2, 3]) {
      const r = turnGray(g, w, h, k);
      const i = r.g.indexOf(9);
      const p = unturn((i % r.w) + 0.5, Math.floor(i / r.w) + 0.5, w, h, k);
      expect([p.x, p.y]).toEqual([5.5, 1.5]);
    }
  });

  it('画像から線を起こしたページは、紙の見たままの向きで返す', () => {
    const texts = Array.from({ length: 30 }, () => ({ ...t('洋室', -Math.PI / 2), cx: 50, cy: 50 }));
    const page = { pageIndex: 0, width: 200, height: 100, segments: [], curves: [], fills: [], texts, images: [], fromScan: true } as unknown as PageVectors;
    expect(uprightPage(page)).toBe(page);
    expect(uprightPage({ ...page, fromScan: undefined } as PageVectors).width).toBe(100);
  });
});

describe('中空の壁', () => {
  it('壁の面に沿った棚の線まで、2 枚目の壁として塗らない', () => {
    // 1500 画素の壁（面の線 2 本＋間柱）の下に、同じ間隔で棚の線がある
    const face = [bar(true, 100, 0, 1500, 2), bar(true, 118, 0, 1500, 2), bar(true, 136, 300, 700, 2)];
    const studs = Array.from({ length: 16 }, (_, i) => bar(false, i * 100, 100, 118, 2));
    const shelf = [300, 500, 700].map((o) => bar(false, o, 118, 136, 2));
    const run = () => hollowWalls([...face, ...studs, ...shelf], [], MM, 100);
    expect(run().every((b) => b.hi < 125)).toBe(true);
    G.__NO_SCAN_HOLLOW_SIDE = true;
    expect(run().some((b) => b.hi > 130)).toBe(true);
  });
});

describe('壁の帯の厚みと、窓の間の柱', () => {
  it('画素のゆれで厚みの分かれた壁は、いちばん多い厚みにそろう', () => {
    const list = () => [bar(true, 10, 0, 300, 25), bar(true, 200, 0, 900, 28), bar(true, 400, 0, 900, 31), bar(false, 10, 0, 900, 31)];
    const ds = () => new Set(tidyBands(list(), MM).map((b) => b.d));
    expect(ds().size).toBe(1);
    G.__NO_SCAN_MAIN_THICK = true;
    expect(ds().size).toBe(2);
  });

  it('面の線を 2 重に描いて少しだけ厚くなった所も、ふつうの厚みにする。広く使われた厚みは残す', () => {
    const d = (len: number) => tidyBands([bar(true, 10, 0, 3000, 12), bar(true, 400, 0, 3000, 12), bar(false, 10, 0, len, 16)], MM).find((b) => !b.hor)!.d;
    expect(d(300)).toBe(12);
    expect(d(2500)).toBe(16);
  });

  it('壁に突き当たる線の上の柱は壁。家の外に並ぶ▼の印は壁ではない', () => {
    const wall = bar(false, 1000, 100, 900, 12);
    const posts = [600, 750, 880].map((x) => bar(true, 106, x, x + 24, 12));
    const marks = [600, 750, 880].map((x) => bar(true, 60, x, x + 24, 12));
    const l = looseBands([wall, ...posts, ...marks], MM);
    expect(posts.some((b) => l.has(b))).toBe(false);
    expect(marks.every((b) => l.has(b))).toBe(true);
    G.__NO_SCAN_LOOSE_LINE = true;
    expect(posts.some((b) => looseBands([wall, ...posts, ...marks], MM).has(b))).toBe(true);
  });
});

describe('家として出すかどうか', () => {
  it('起こした線の図面に並ぶ 2 つの図は、片方の部屋が少なくても 1 階と 2 階', () => {
    const [w, h] = [Math.round(200 * MM), Math.round(100 * MM)];
    const g = new Uint8Array(w * h).fill(255);
    const bar2 = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = Math.round(y0 * MM); y < Math.round(y1 * MM); y++) g.fill(60, y * w + Math.round(x0 * MM), y * w + Math.round(x1 * MM));
    };
    const box = (x: number, y: number, bw: number, bh: number) => [[x, y, x + bw, y + 1.4], [x, y + bh - 1.4, x + bw, y + bh], [x, y, x + 1.4, y + bh], [x + bw - 1.4, y, x + bw, y + bh]].forEach(([a, b, c, d]) => bar2(a, b, c, d));
    box(10, 20, 72, 56);
    bar2(46, 20, 47.4, 76);
    bar2(10, 48, 82, 49.4);
    // 2 階: 外壁は同じくらいの大きさ。右半分は壁が途切れていて部屋にならない
    box(110, 20, 30, 56);
    bar2(138, 20, 182, 21.4);
    bar2(138, 74.6, 160, 76);
    const page = { pageIndex: 0, width: w / SCALE, height: h / SCALE, texts: [], imageCount: 1, fromScan: true, ...vectorizeScan(g, w, h, SCALE) } as unknown as PageVectors;
    const levels = () => modelFromVectors([page], { scaleDenominator: 100 }).floors.map((f) => f.level);
    expect(levels()).toEqual([1, 2]);
    G.__NO_SCAN_UPPER_LINES = true;
    expect(levels()).toEqual([1]);
  });

  it('読み違えた階段 1 つから出る何件もの指摘は、1 か所と数える', () => {
    const stair = { id: 'F1-S1', kind: 'straight', entry: 's', goesUp: true, minX: 0, minY: 0, maxX: 400, maxY: 900, steps: 9 };
    const f = { level: 1, elevation: 0, height: 2900, ceilingHeight: 2400, rooms: [], walls: [], openings: [], stairs: [stair], outline: [] };
    const m = { name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
    expect(readingStats(m).critical).toBeGreaterThan(1);
    expect(criticalSpots(m)).toBe(1);
    G.__NO_SCAN_GATE_SPOTS = true;
    expect(criticalSpots(m)).toBe(readingStats(m).critical);
  });
});
