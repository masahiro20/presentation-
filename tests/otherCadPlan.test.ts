import { afterEach, describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/types';
import type { PageVectors, RawFill, RawSegment, RawText } from '../src/parser/pdfExtract';
import { wallsCross } from '../src/parser/assemble';
import { cellBorderPage } from '../src/parser/cellBorders';
import { dashedChevrons } from '../src/parser/dashedFolds';
import { dashedSwings } from '../src/parser/dashedSwings';
import { filledShare, findBoxStuds, findPosts, findWidePosts, framingRuns, type FrameSash } from '../src/parser/framingWalls';
import { classifyRoomName } from '../src/parser/labels';
import { drawGlyphs, joinHalves, joinSplitNames, outlinedWord } from '../src/parser/outlinedText';
import { joinMullioned } from '../src/parser/mullionJoin';
import { outsetSash, outsetSashRow } from '../src/parser/outsetSash';
import { cutPlanBridge } from '../src/parser/planBridge';
import { slideFronts, slideRows } from '../src/parser/slideFronts';
import { doorTicks, hasTickLeaf } from '../src/parser/tickLeaves';
import { dimensionScaleAlong, evenPage, unevenRatio } from '../src/parser/unevenScale';
import { detectWalls, type Arc, type DetectedOpening, type Seg, type WallPiece } from '../src/parser/walls';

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

describe('破線・点線のくの字で描いた折れ戸', () => {
  // 足 (0,0)・(200,0)、頂点 (100,430)
  const legs: [Vec2, Vec2][] = [[v(0, 0), v(100, 430)], [v(200, 0), v(100, 430)]];
  const dots = ([a, b]: [Vec2, Vec2]): Seg[] =>
    Array.from({ length: 8 }, (_, i) => {
      const at = (k: number) => v(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k);
      const [p, q] = [at(i / 7.6), at(i / 7.6 + 0.0789)];
      return seg(p.x, p.y, q.x, q.y);
    });
  it('破線の線 2 本でも、短い線を並べた点線でも、くの字になる', () => {
    const line = dashedChevrons(legs.map(([a, b]) => seg(a.x, a.y, b.x, b.y, { dashed: true })));
    const dotted = dashedChevrons(legs.flatMap(dots));
    for (const got of [line, dotted]) {
      expect(got).toHaveLength(1);
      expect(got[0].apex.x).toBeCloseTo(100, 0);
      expect(got[0].leg).toBeGreaterThan(400);
    }
    off('__NO_DASHED_FOLD');
    expect(dashedChevrons(legs.flatMap(dots))).toEqual([]);
  });
  it('長さの違う 2 本・斜めに開く 2 本は見ない', () => {
    expect(dashedChevrons([seg(0, 0, 100, 430, { dashed: true }), seg(145, 230, 100, 430, { dashed: true })])).toEqual([]);
    expect(dashedChevrons([seg(0, 0, 300, 300, { dashed: true }), seg(150, -100, 300, 300, { dashed: true })])).toEqual([]);
  });
});

describe('方立で分かれた連窓', () => {
  const win = (t0: number, t1: number, o: Partial<DetectedOpening> = {}): DetectedOpening => ({ g: 0, o: 0, d: 120, t0, t1, kind: 'window', confidence: 0.85, ...o }) as DetectedOpening;
  const piece = (t0: number, t1: number): WallPiece => ({ g: 0, o: 0, d: 120, t0, t1 }) as WallPiece;
  it('30mm の方立をはさむ窓は 1 つ。柱をはさむ窓・戸はそのまま', () => {
    const run = () => {
      const ops = [win(0, 800), win(830, 2400), win(2430, 3200), win(3305, 4000), win(4030, 4800, { kind: 'door' })];
      const ps = [piece(800, 830), piece(2400, 2430), piece(3200, 3305), piece(4000, 4030)];
      joinMullioned(ops, ps);
      return { ops, ps };
    };
    const { ops, ps } = run();
    expect(ops.map((o) => [o.t0, o.t1])).toEqual([[0, 3200], [3305, 4000], [4030, 4800]]);
    expect(ps).toHaveLength(2);
    off('__NO_MULLION_JOIN');
    expect(run().ops).toHaveLength(5);
  });
});

describe('真ん中に目盛りの付いた戸', () => {
  const o = v(0, 0);
  const u = v(1, 0);
  const leaf = seg(1000, 60, 1800, 60);
  const on = (segs: Seg[]) => hasTickLeaf(segs, o, u, 1000, 1800, 60);
  it('1 本線の板の真ん中を短い線が横切れば引戸', () => {
    expect(on([leaf, seg(1400, 0, 1400, 120)])).toBe(true);
    off('__NO_TICK_LEAF');
    expect(on([leaf, seg(1400, 0, 1400, 120)])).toBe(false);
  });
  it('端の目盛り・何本も並ぶ線・一点鎖線の 1 節・長い線は、戸にしない', () => {
    expect(on([leaf])).toBe(false);
    expect(on([leaf, seg(1080, 0, 1080, 120)])).toBe(false);
    expect(on([leaf, seg(1300, 0, 1300, 120), seg(1400, 0, 1400, 120), seg(1500, 0, 1500, 120)])).toBe(false);
    expect(on([leaf, seg(1400, 0, 1400, 120), seg(1400, 150, 1400, 170), seg(1400, 200, 1400, 600)])).toBe(false);
    expect(on([leaf, seg(1400, -100, 1400, 220)])).toBe(false);
  });
  it('開き戸は、閉じた位置の側だけに目盛りがある', () => {
    const at = doorTicks([seg(400, -60, 400, 60)])!;
    expect(at(o, v(800, 0))).toBe(true);
    expect(at(o, v(0, 800))).toBe(false);
    off('__NO_DOOR_TICK');
    expect(doorTicks([])).toBeUndefined();
  });
  // 吊元 (x,0) から、横に閉じて下へ開く戸 5 枚。開いた側（縦）にも壁の線があり、目盛りだけが手がかり
  const K = 0.5523;
  const swings = Array.from({ length: 5 }, (_, i) => ({ p0: v(i * 3000, 800), p1: v(i * 3000 + 800 * K, 800), p2: v(i * 3000 + 800, 800 * K), p3: v(i * 3000 + 800, 0) }) as Arc);
  const ticks = swings.map((a) => seg(a.p3.x - 400, -60, a.p3.x - 400, 60));
  const walls = swings.flatMap((_, i) => {
    const x = i * 3000;
    return [-60, 60].flatMap((d) => [seg(x + 860, d, x + 2940, d), seg(x + d, 860, x + d, 4000), seg(x + d, -4000, x + d, -60)]);
  });
  const across = (extra: Seg[]) => detectWalls([...walls, ...extra], swings).openings.filter((q) => q.kind === 'door' && Math.abs(q.o) < 100 && q.t1 - q.t0 > 600);
  it('目盛りを付ける図面では、目盛りの側を閉じた位置にする', () => {
    const doors = across(ticks);
    expect(doors.length).toBe(5);
    expect(across([]).length).toBeLessThan(2);
  });
});

describe('塗りの壁と白抜きの開口', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
  const fill = (p: Vec2[]): Seg[] => p.map((q, i) => seg(q.x, q.y, p[(i + 1) % 4].x, p[(i + 1) % 4].y, { source: 'fill', color: '#969696' } as Partial<Seg>));
  const rows = [0, 10000, 20000];
  const ring = [...rows.map((y) => rect(0, y - 60, 12000, y + 60)), rect(-60, 0, 60, 20000), rect(11940, 0, 12060, 20000)];
  /** 横の壁 3 枚に、幅 600 の小窓を 4 つずつ。guide = 窓の並びの端から端まで壁の中を通る線 */
  const read = () => {
    const xs = [1500, 4000, 6500, 9000];
    const holes = rows.flatMap((y) => xs.map((x) => rect(x, y - 60, x + 600, y + 60)));
    const sash = rows.flatMap((y) => xs.flatMap((x) => [-15, 15].map((d) => seg(x, y + d, x + 600, y + d))));
    const guide = rows.flatMap((y) => [-20, 20].map((d) => seg(1400, y + d, 9700, y + d)));
    return detectWalls([...ring.flatMap(fill), ...sash, ...guide], [], {}, holes).openings.filter((q) => q.kind === 'window').map((q) => Math.round(q.t1 - q.t0));
  };
  it('壁の中を線が通っても、並んだ小窓を 1 つの広い窓にしない', () => {
    const w = read();
    expect(w).toHaveLength(12);
    expect(Math.max(...w)).toBeLessThan(700);
    off('__NO_WIDE_MASKED');
    expect(Math.max(...read())).toBeGreaterThan(3000);
  });
});

describe('塗りの壁の切れ目に付く開き戸', () => {
  const fill = (x0: number, y0: number, x1: number, y1: number): Seg[] => {
    const p = [v(x0, y0), v(x1, y0), v(x1, y1), v(x0, y1)];
    return p.map((q, i) => seg(q.x, q.y, p[(i + 1) % 4].x, p[(i + 1) % 4].y, { source: 'fill', color: '#969696' } as Partial<Seg>));
  };
  it('開いた板を描かない外開きの戸は、壁の切れ目に収まる側を閉じた位置にする', () => {
    const K = 0.5523;
    const walls = [...fill(0, -60, 2000, 60), ...fill(2800, -60, 12000, 60), ...fill(0, 7940, 12000, 8060), ...fill(-60, 0, 60, 8000), ...fill(11940, 0, 12060, 8000), ...fill(5940, 0, 6060, 8000)];
    const shut = [seg(2000, -20, 2800, -20), seg(2000, 20, 2800, 20)];
    const arc = { p0: v(2000, -800), p1: v(2000 + 800 * K, -800), p2: v(2800, -800 * K), p3: v(2800, 0) } as Arc;
    const read = () => detectWalls([...walls, ...shut], [arc]).openings.map((q) => [q.kind, Math.abs(Math.round(q.o))]);
    expect(read()).toEqual([['door', 0]]);
    off('__NO_FILL_DOOR_GAP');
    expect(read()).not.toEqual([['door', 0]]);
  });
});

describe('部屋の境いっぱいの引戸', () => {
  // 横向きの板 2 枚: 厚み 30、30 ずれて、端が 40 重なる
  const slab = (x0: number, x1: number, y: number): Seg[] => [seg(x0, y, x1, y), seg(x0, y + 30, x1, y + 30), seg(x0, y, x0, y + 30), seg(x1, y, x1, y + 30)];
  const pair = [...slab(60, 920, 0), ...slab(880, 1760, 30)];
  const wall = (a: Vec2, b: Vec2, openings: DetectedOpening[] = []) => ({ a, b, d: 120, openings });
  const sides = [wall(v(0, -2000), v(0, 2000)), wall(v(1820, -2000), v(1820, 2000))];
  it('両端が直交する壁に届けば、部屋の境にする', () => {
    expect(slideRows(pair).filter((r) => r.h)).toHaveLength(1);
    const got = slideFronts(pair, sides);
    expect(got).toHaveLength(1);
    expect([got[0].a.x, got[0].b.x]).toEqual([0, 1820]);
    off('__NO_SLIDE_FRONT');
    expect(slideFronts(pair, sides)).toEqual([]);
  });
  it('板 1 枚・片方が壁に届かない並び・同じ通りに壁がある所（引違い窓）は触らない', () => {
    expect(slideFronts(slab(60, 1760, 0), sides)).toEqual([]);
    expect(slideFronts(pair, sides.slice(0, 1))).toEqual([]);
    expect(slideFronts(pair, [...sides, wall(v(0, 30), v(1820, 30))])).toEqual([]);
  });
  it('建具なしと読んだ開口は、その場で引戸に直す', () => {
    const op = { g: 0, o: 30, d: 120, t0: 60, t1: 1760, kind: 'open', confidence: 0.7 } as DetectedOpening;
    expect(slideFronts(pair, [...sides, wall(v(0, 30), v(1820, 30), [op])])).toEqual([]);
    expect(op.kind).toBe('window');
  });
});

describe('途中どうしで交わる壁', () => {
  const w = (ax: number, ay: number, bx: number, by: number) => ({ a: v(ax, ay), b: v(bx, by) });
  it('十字に交わる袖壁はつながっている。届かない壁・平行な壁は違う', () => {
    expect(wallsCross(w(0, 0, 4000, 0), w(1000, -700, 1000, 700))).toBe(true);
    expect(wallsCross(w(0, 0, 4000, 0), w(1000, 100, 1000, 700))).toBe(false);
    expect(wallsCross(w(0, 0, 4000, 0), w(0, 100, 4000, 100))).toBe(false);
    off('__NO_CROSS_UNITE');
    expect(wallsCross(w(0, 0, 4000, 0), w(1000, -700, 1000, 700))).toBe(false);
  });
});
