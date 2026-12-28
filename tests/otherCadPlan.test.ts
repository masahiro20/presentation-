import { afterEach, describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/types';
import type { PageVectors, RawFill, RawSegment, RawText } from '../src/parser/pdfExtract';
import { cellBorderPage } from '../src/parser/cellBorders';
import { dashedSwings } from '../src/parser/dashedSwings';
import { filledShare, findBoxStuds, findPosts, findWidePosts, framingRuns, type FrameSash } from '../src/parser/framingWalls';
import { classifyRoomName } from '../src/parser/labels';
import { drawGlyphs, joinHalves, joinSplitNames, outlinedWord } from '../src/parser/outlinedText';
import { outsetSash, outsetSashRow } from '../src/parser/outsetSash';
import { cutPlanBridge } from '../src/parser/planBridge';
import { dimensionScaleAlong, evenPage, unevenRatio } from '../src/parser/unevenScale';
import { detectWalls, type Arc, type Seg } from '../src/parser/walls';

// 標準の CAD 以外で描いた平面図（作図ソフト・表計算ソフト）の読み方。どれも作りもののデータ

const G = globalThis as Record<string, unknown>;
const off = (k: string) => {
  G[k] = true;
};
afterEach(() => {
  for (const k of Object.keys(G)) if (k.startsWith('__NO_')) delete G[k];
});

const v = (x: number, y: number): Vec2 => ({ x, y });
const seg = (x0: number, y0: number, x1: number, y1: number, o: Partial<Seg> = {}): Seg => ({ a: v(x0, y0), b: v(x1, y1), width: 0.2, dashed: false, source: 'stroke', ...o }) as Seg;
const box = (x: number, y: number, w: number, h: number): Seg[] => {
  const [a, b, c, d] = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
  return [seg(a, b, c, b), seg(c, b, c, d), seg(c, d, a, d), seg(a, d, a, b)];
};
/** × 印の柱 */
const post = (x: number, y: number, w = 105, h = 105): Seg[] => [...box(x, y, w, h), seg(x - w / 2, y - h / 2, x + w / 2, y + h / 2), seg(x - w / 2, y + h / 2, x + w / 2, y - h / 2)];
const page = (o: Partial<PageVectors>): PageVectors => ({ pageIndex: 0, width: 842, height: 595, segments: [], curves: [], fills: [], texts: [], ...o }) as PageVectors;
const text = (str: string, cx: number, cy: number, o: Partial<RawText> = {}): RawText => ({ str, cx, cy, size: 6, width: str.length * 4, angle: 0, ...o }) as RawText;

describe('縦横で縮尺の違う図面', () => {
  const dims = (k: number): RawText[] => {
    const vals = [1820, 910, 2730, 455, 1365, 910, 1820, 2275, 910];
    const out: RawText[] = [];
    let at = 50;
    for (const n of vals) {
      const L = n / 35;
      out.push(text(n.toLocaleString('en-US'), at + L / 2, 20));
      out.push(text(n.toLocaleString('en-US'), 20, (at + L / 2) / k, { angle: -Math.PI / 2 }));
      at += L;
    }
    return out;
  };
  it('横書きと縦書きの寸法から、向きごとの縮尺が出る', () => {
    expect(dimensionScaleAlong(dims(1), false)!.mmPerPt).toBeCloseTo(35, 1);
    expect(dimensionScaleAlong(dims(1.06), true)!.mmPerPt).toBeCloseTo(37.1, 1);
  });
  it('2% 以上違うときだけ、縦を横に合わせる', () => {
    const p = page({ texts: dims(1.06), segments: [{ a: v(0, 0), b: v(0, 100), width: 0.2, dashed: false, source: 'stroke' } as RawSegment] });
    const q = evenPage(p);
    expect(q.yStretch).toBeCloseTo(1.06, 3);
    expect(q.segments[0].b.y).toBeCloseTo(106, 1);
    const same = page({ texts: dims(1.004) });
    expect(evenPage(same)).toBe(same);
    off('__NO_UNEVEN_SCALE');
    expect(unevenRatio(p)).toBe(1);
  });
  it('縦の寸法が無ければ何もしない', () => {
    const p = page({ texts: dims(1.06).filter((t) => t.angle === 0) });
    expect(evenPage(p)).toBe(p);
  });
});

describe('罫線がマス目ごとの細い塗りになった図面', () => {
  const cell = (x0: number, y0: number, x1: number, y1: number): RawFill => ({ color: '#000000', polygon: [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)] }) as RawFill;
  const cells = Array.from({ length: 30 }, (_, j) => Array.from({ length: 40 }, (_, i) => cell(i * 5, j * 10, i * 5 + 5, j * 10 + 0.3))).flat();
  it('つながる塗りを 1 本の線に戻す', () => {
    const room = cell(20, 20, 80, 80);
    const q = cellBorderPage(page({ fills: [...cells, room] }));
    expect(q.fills).toEqual([room]);
    expect(q.segments).toHaveLength(30);
    expect(q.segments[0].b.x - q.segments[0].a.x).toBeCloseTo(200, 5);
  });
  it('線で描いた図面・切り替えを入れたときは、もとのまま', () => {
    const lines = Array.from({ length: 1300 }, (_, i) => ({ a: v(i, 0), b: v(i, 9), width: 0.1, dashed: false, source: 'stroke' }) as RawSegment);
    const p = page({ fills: cells, segments: lines });
    expect(cellBorderPage(p)).toBe(p);
    off('__NO_CELL_BORDERS');
    const c = page({ fills: cells });
    expect(cellBorderPage(c)).toBe(c);
  });
});

describe('図形になった文字', () => {
  it('字の形を、中の穴を抜いて描く', () => {
    const o = [v(0, 0), v(10, 0), v(10, 10), v(0, 10)];
    const hole = [v(3, 3), v(3, 7), v(7, 7), v(7, 3)];
    const im = drawGlyphs([o, hole], 0, 0, 10, 10, 1);
    expect(im[1 * 10 + 1]).toBe(0);
    expect(im[5 * 10 + 5]).toBe(255);
  });
  it('はっきり読めた名前は辞書に無くても残し、あやしい読みは捨てる', () => {
    expect(outlinedWord({ text: 'ルーム1', conf: 92 }, null)).toBe('ルーム1');
    expect(outlinedWord({ text: 'ルーム1', conf: 60 }, null)).toBeNull();
    expect(outlinedWord({ text: '|-', conf: 95 }, null)).toBeNull();
    expect(outlinedWord({ text: '吹抜け', conf: 95 }, '吹抜')).toBe('吹抜け');
  });
  it('2 行に分けた室名をつなぐ。それぞれが室名の 2 行はつながない', () => {
    const j = joinSplitNames([text('エント', 100, 100), text('ランス', 100, 107)]);
    expect(j.map((t) => t.str)).toEqual(['エントランス']);
    expect(j[0].cy).toBeCloseTo(103.5);
    expect(joinSplitNames([text('玄関', 100, 100), text('ホール', 100, 107)])).toHaveLength(2);
  });
  it('上下に割れた 1 行を戻す', () => {
    const r = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1, upright: false });
    expect(joinHalves([r(0, 0, 40, 9), r(0, 10, 40, 20)])).toEqual([r(0, 0, 40, 20)]);
    expect(joinHalves([r(0, 0, 40, 20), r(0, 32, 40, 52)])).toHaveLength(2);
  });
});

describe('骨組み（柱・間柱）の描き方の違い', () => {
  // 4 × 3 通りの柱
  const posts = Array.from({ length: 12 }, (_, i) => post((i % 4) * 1820, Math.floor(i / 4) * 2730)).flat();
  it('斜線の無い四角だけの間柱を、柱の通りに並ぶものだけ拾う', () => {
    const studs = [455, 910, 1365, 2275, 2730, 3185].flatMap((x) => box(x, 0, 30, 105));
    const shelf = [500, 900].flatMap((x) => box(x, 1300, 30, 105));
    const all = [...posts, ...studs, ...shelf];
    const ps = findPosts(all);
    expect(ps).toHaveLength(12);
    const got = findBoxStuds(all, ps, []);
    expect(got).toHaveLength(6);
    expect(got.every((m) => Math.abs(m.y) < 1 && !m.post)).toBe(true);
    off('__NO_BOX_STUD');
    expect(findBoxStuds(all, ps, [])).toEqual([]);
  });
  it('長方形の柱を拾う。ただの × 印（四角の辺が無い）は拾わない', () => {
    const wide = [0, 2730, 5460, 8190].flatMap((y) => post(5460 + 900, y, 105, 360));
    const cross = [seg(9000, 0, 9105, 360), seg(9000, 360, 9105, 0)];
    const all = [...posts, ...wide, ...cross];
    const got = findWidePosts(all, findPosts(all));
    expect(got).toHaveLength(4);
    expect(findWidePosts([...posts, ...post(6360, 0, 105, 360)], findPosts(all))).toEqual([]);
    expect(got[0].len).toBeCloseTo(360, 0);
    expect(got[0].depth).toBeCloseTo(105, 0);
    off('__NO_WIDE_POST');
    expect(findWidePosts(all, findPosts(all))).toEqual([]);
  });
  it('壁の芯が細長い塗りの中にある割合。部屋の広い塗りは数えない', () => {
    const rect = (x0: number, y0: number, x1: number, y1: number) => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
    const run = [{ a: v(0, 0), b: v(4000, 0), depth: 105 }];
    expect(filledShare([{ poly: rect(0, -60, 4000, 60) }], [], run)).toBe(1);
    expect(filledShare([{ poly: rect(0, -60, 2000, 60) }], [], run)).toBeCloseTo(0.5, 1);
    expect(filledShare([{ poly: rect(0, -2000, 4000, 2000) }], [], run)).toBe(0);
  });
});

describe('柱の列から外れて付くサッシ', () => {
  const line = (o: number, t0: number, t1: number) => ({ o, t0, t1 });
  it('端のそろった 2 本と、間のガラスの線', () => {
    const s = outsetSash([line(60, 200, 1800), line(160, 200, 1800), line(110, 200, 1010)], 0, 105, 100, 1900)!;
    expect(s).toMatchObject({ t0: 200, t1: 1800, o0: 60, o1: 160 });
    off('__NO_OUTSET_SASH');
    expect(outsetSash([line(60, 200, 1800), line(160, 200, 1800), line(110, 200, 1010)], 0, 105, 100, 1900)).toBeNull();
  });
  it('壁の面の 2 本だけ・芯の両側に同じだけの線は、サッシにしない', () => {
    expect(outsetSash([line(60, 200, 1800), line(160, 200, 1800)], 0, 105, 100, 1900)).toBeNull();
    expect(outsetSash([line(-52, 200, 1800), line(52, 200, 1800), line(0, 200, 1800)], 0, 105, 100, 1900)).toBeNull();
  });
  it('方立で継いだ長いガラスの面は、端から端まで続くときだけ', () => {
    const one = (t: number) => [line(60, t, t + 1900), line(160, t, t + 1900), line(110, t, t + 1900)];
    expect(outsetSashRow([...one(100), ...one(2100), ...one(4100)], 0, 105, 50, 6050)).toHaveLength(3);
    expect(outsetSashRow([...one(100), ...one(4100)], 0, 105, 50, 6050)).toEqual([]);
  });
  it('間口の両脇まで壁にして、サッシを別に渡す', () => {
    const xs = [0, 910, 1820, 3640, 4550, 5460];
    const segs = [...[0, 2730].flatMap((y) => xs.flatMap((x) => post(x, y))), ...[90, 140, 190].map((y) => seg(1900, y, 3560, y))];
    const sashes: FrameSash[] = [];
    const runs = framingRuns(segs, findPosts(segs), [], [], sashes);
    expect(sashes).toHaveLength(1);
    expect(sashes[0].a.x).toBeCloseTo(1900, 0);
    expect(sashes[0].b.x).toBeCloseTo(3560, 0);
    expect(runs.some((r) => Math.abs(r.a.y) < 5 && Math.min(r.a.x, r.b.x) < 2700 && Math.max(r.a.x, r.b.x) > 2700)).toBe(false);
  });
  it('線だけで描く CAD の図面では、壁の外を滑る引戸と紛れる 2.4m 未満の帯はサッシにしない', () => {
    const read = (x1: number) => {
      const xs = [0, 910, 1820, x1 + 80, x1 + 990, x1 + 1900];
      const segs = [...[0, 2730].flatMap((y) => xs.flatMap((x) => post(x, y))), ...[90, 140, 190].map((y) => seg(1900, y, x1, y))];
      const sashes: FrameSash[] = [];
      framingRuns(segs, findPosts(segs), [], [], sashes, false);
      return sashes.length;
    };
    expect(read(3560)).toBe(0);
    expect(read(5000)).toBe(1);
  });
});

describe('破線で描いた開き戸', () => {
  const K = 0.5523;
  /** 吊元 (x,y)・閉じると右、開くと下 */
  const swing = (x: number, y: number, r: number): Arc => ({ p0: v(x + r, y), p1: v(x + r, y + r * K), p2: v(x + r * K, y + r), p3: v(x, y + r) }) as Arc;
  const arcs = Array.from({ length: 6 }, (_, i) => swing(i * 2000, 0, 750));
  const leaves = arcs.map((_, i) => seg(i * 2000, 0, i * 2000, 750, { dashed: true }));
  it('戸の弧がすべて破線なら戸として渡し、板のある側を戸先にする', () => {
    const got = dashedSwings([], arcs, leaves);
    expect(got).toHaveLength(6);
    expect(got[0].tip).toEqual(arcs[0].p3);
  });
  it('実線の戸がある図面・本数が少ない図面では見ない', () => {
    expect(dashedSwings(arcs, arcs, leaves)).toEqual([]);
    expect(dashedSwings([], arcs.slice(0, 4), leaves)).toEqual([]);
    off('__NO_DASHED_SWING');
    expect(dashedSwings([], arcs, leaves)).toEqual([]);
  });
});

describe('骨組みの壁の切れ目と戸', () => {
  const K = 0.5523;
  const band = (x0: number, y0: number, x1: number, y1: number): Seg[] => [seg(x0, y0, x1, y0, { source: 'fill' }), seg(x1, y0, x1, y1, { source: 'fill' }), seg(x1, y1, x0, y1, { source: 'fill' }), seg(x0, y1, x0, y0, { source: 'fill' })];
  it('板の線が両側に見える戸は、壁の切れ目に収まる側を閉じた位置にする', () => {
    // 横の壁に 800 の切れ目。吊元の左端から、下へ開く
    const segs = [...band(0, -60, 2000, 60), ...band(2800, -60, 6000, 60), ...band(0, 60, 120, 4000), ...band(5880, 60, 6000, 4000), ...band(0, 4000, 6000, 4120), seg(2000, 0, 2000, 800)];
    const arc = { p0: v(2000, 800), p1: v(2000 + 800 * K, 800), p2: v(2800, 800 * K), p3: v(2800, 0) } as Arc;
    const doors = detectWalls(segs, [arc], { fillWalls: [120] }).openings.filter((o) => o.kind === 'door');
    expect(doors).toHaveLength(1);
    expect(Math.abs(doors[0].o)).toBeLessThan(5);
    expect(doors[0].t1 - doors[0].t0).toBeCloseTo(800, -2);
  });
  it('外れたサッシを寄せた間口は窓になる', () => {
    const segs = [...band(0, -60, 2000, 60), ...band(3600, -60, 6000, 60), ...band(0, 60, 120, 4000), ...band(5880, 60, 6000, 4000), ...band(0, 4000, 6000, 4120)];
    const read = (sashes: { a: Vec2; b: Vec2; depth: number }[]) => detectWalls(segs, [], { fillWalls: [120], sashes }).openings.filter((o) => o.kind === 'window' && o.confidence >= 0.85);
    expect(read([])).toHaveLength(0);
    const w = read([{ a: v(2000, 0), b: v(3600, 0), depth: 120 }]);
    expect(w).toHaveLength(1);
    expect(w[0].t1 - w[0].t0).toBeCloseTo(1600, 0);
  });
});

describe('横に並んだ 2 つの階', () => {
  it('すき間を渡る窓だけを切る。切っても分かれないときは何もしない', () => {
    const ops = [
      { kind: 'window', t0: 0, t1: 1600 },
      { kind: 'window', t0: 4000, t1: 7000 },
      { kind: 'door', t0: 0, t1: 800 },
    ];
    const two = (rest: typeof ops) => (rest.some((o) => o.t1 === 7000) ? [] : [{ length: 12 }, { length: 10 }]);
    expect(cutPlanBridge(ops, two)).toEqual([ops[0], ops[2]]);
    expect(cutPlanBridge(ops, () => [{ length: 20 }, { length: 2 }])).toBeNull();
    off('__NO_PLAN_BRIDGE');
    expect(cutPlanBridge(ops, two)).toBeNull();
  });
});

describe('英語の室名', () => {
  it.each([
    ['SHOES CLOSET', 'storage'],
    ['Closet', 'closet'],
    ['POWDER ROOM', 'washroom'],
    ['Dry room', 'washroom'],
    ['ent.doma', 'entrance'],
    ['Room A', 'bedroom'],
  ])('%s', (s, t) => expect(classifyRoomName(s)).toBe(t));
  it('家具・注記の語は室名にしない', () => {
    for (const s of ['TV BOARD', 'CLOSE', 'LIVE', 'ROOM', 'DISPLAY CASE']) expect(classifyRoomName(s)).toBeNull();
  });
});
