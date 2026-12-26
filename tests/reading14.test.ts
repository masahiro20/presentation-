// 読み取りの 13 巡目（チケット 65: 何件もの図面に共通する外れ）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Opening, Room, Vec2, Wall } from '../src/core/types';
import { namesInRegion, type PageMm } from '../src/parser/assemble';
import { openPorchSides } from '../src/parser/envelope';
import { FRAME_WALL_COLOR, framedPage } from '../src/parser/framingWalls';
import { dropPaintedOver } from '../src/parser/paintOrder';
import { extractPageVectors, type PdfPageLike } from '../src/parser/pdfExtract';
import { detectWalls, heavyFacedGaps, type DetectedOpening, type Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed: false, source: 'stroke' });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const box = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg[] => rect(x0, y0, x1, y1).map((a, i, r) => ({ ...ln(0, 0, 0, 0, width), a, b: r[(i + 1) % 4] }));
const filled = (x0: number, y0: number, x1: number, y1: number, color: string): Seg[] => box(x0, y0, x1, y1, 0).map((s) => ({ ...s, source: 'fill', color }) as Seg);

describe('柱の印で壁を読む図面の、引違い窓', () => {
  const post = (x: number, y: number): Seg[] => [...box(x - 52.5, y - 52.5, x + 52.5, y + 52.5), ln(x - 52.5, y - 52.5, x + 52.5, y + 52.5), ln(x - 52.5, y + 52.5, x + 52.5, y - 52.5)];
  const Y = 7280;
  const [A, B] = [2782.5, 4497.5];
  /** 9,100 × 7,280 の外周。下の辺の柱 2,730 と 4,550 の間だけ、sash の線を描く */
  const plan = (sash: Seg[]): Seg[] => {
    const out: Seg[] = [];
    for (let x = 0; x <= 9100; x += 910) for (const y of [0, Y]) if (!(y > 0 && x > 2730 && x < 4550)) out.push(...post(x, y));
    for (let y = 910; y < Y; y += 910) for (const x of [0, 9100]) out.push(...post(x, y));
    for (const o of [-65, 65]) out.push(ln(0, o, 9100, o), ln(o, 0, o, Y), ln(9100 + o, 0, 9100 + o, Y), ln(0, Y + o, A, Y + o), ln(B, Y + o, 9100, Y + o));
    return [...out, ...sash];
  };
  const walled = (sash: Seg[], y0 = Y): number => {
    const page: PageMm = { pageIndex: 0, segs: plan(sash), arcs: [], texts: [], fills: [], masks: [], colorFills: [] };
    return (framedPage(page)?.colorFills ?? [])
      .filter((f) => f.color === FRAME_WALL_COLOR && f.poly.every((q) => Math.abs(q.y - y0) < 120))
      .reduce((n, f) => n + Math.max(0, Math.min(B, Math.max(...f.poly.map((q) => q.x))) - Math.max(A, Math.min(...f.poly.map((q) => q.x)))), 0);
  };
  const M = (A + B) / 2;
  // 壁の外寄りに付いたサッシ: 枠の線 2 本と、左右で段違いの障子 2 枚。右の障子だけが、柱の外の面（壁の面）に重なり、壁の面の線に見える
  const sash = (y: number): Seg[] => [
    ln(A, y, B, y), ln(A, y + 80, B, y + 80),
    ln(A, y + 15, M + 20, y + 15), ln(A, y + 37, M + 20, y + 37),
    ln(M - 20, y + 45, B, y + 45), ln(M + 20, y + 67, B, y + 67),
  ];
  it('枠の線の間に、左右の障子の線があれば、柱から柱まで窓（半分を壁にしない）', () => {
    expect(walled(sash(Y))).toBeLessThan(60);
    no('SASH_BAY');
    expect(walled(sash(Y))).toBeGreaterThan(600);
  });
  it('両面の線だけなら、壁のまま', () => {
    expect(walled([-65, 65].map((o) => ln(A, Y + o, B, Y + o)))).toBeGreaterThan(1600);
  });
  it('家の中の、端から端まで通る線ばかりの所（腰壁）も、壁のまま', () => {
    // 部屋の中の壁（y 3,640）の柱 2,730 と 4,550 の間に、壁の両面の線と、片側に張り出した笠木の線
    const V = 3640;
    const s: Seg[] = [];
    for (let x = 910; x < 9100; x += 910) if (x !== 3640) s.push(...post(x, V));
    for (const o of [-65, 65]) s.push(ln(65, V + o, A, V + o), ln(B, V + o, 9035, V + o));
    for (const o of [-65, 65, 78, 95, 120]) s.push(ln(A, V + o, B, V + o));
    expect(walled(s, V)).toBeGreaterThan(1600);
  });
});

describe('柱と間柱の間の「窓」', () => {
  const groups = [{ theta: 0, u: P(1, 0), n: P(0, 1) }] as Parameters<typeof heavyFacedGaps>[0];
  const op = (w: number, confidence: number): DetectedOpening => ({ g: 0, o: 0, d: 120, t0: 0, t1: w, kind: 'window', confidence });
  const faces = (w: number, t: number) => [ln(0, -60, w, -60, t), ln(0, 60, w, 60, t)];
  it('両面に壁の太さの線が通っていれば、中に線があっても壁', () => {
    const s = [...faces(400, 0.5), ln(0, 0, 400, 0)];
    expect(heavyFacedGaps(groups, [op(400, 0.85)], s, 0.5)).toHaveLength(1);
    no('HEAVY_WINDOW');
    expect(heavyFacedGaps(groups, [op(400, 0.85)], s, 0.5)).toHaveLength(0);
  });
  it('面の線が細いもの（窓の枠）・半間より広いもの（太い線で枠を描いた引戸）・別の根拠で読んだ窓は、窓のまま', () => {
    expect(heavyFacedGaps(groups, [op(400, 0.85)], [...faces(400, 0.12), ln(0, 0, 400, 0)], 0.5)).toHaveLength(0);
    expect(heavyFacedGaps(groups, [op(830, 0.85)], [...faces(830, 0.5), ln(0, 0, 400, 0)], 0.5)).toHaveLength(0);
    expect(heavyFacedGaps(groups, [op(400, 0.7)], [...faces(400, 0.5), ln(0, 0, 400, 0)], 0.5)).toHaveLength(0);
  });
});

describe('LDK の中のコーナーの名前', () => {
  const ldk = { str: 'LDK', type: 'ldk' as const };
  const names = [ldk, { str: 'ヌック', type: 'other' as const }, { str: 'パントリー', type: 'storage' as const }];
  it('帖数が区画の広さと合えば、部屋の名前は LDK だけ', () => {
    expect(namesInRegion(ldk, names, 20 * 1.62, 20)).toEqual(['LDK']);
    no('CORNER_NAME');
    expect(namesInRegion(ldk, names, 20 * 1.62, 20)).toEqual(['LDK', 'ヌック', 'パントリー']);
  });
  it('帖数が無い・広さが合わない（隣の部屋まで 1 つになっている）ときと、別の部屋の名前は残す', () => {
    expect(namesInRegion(ldk, names, 20 * 1.62)).toHaveLength(3);
    expect(namesInRegion(ldk, names, 26 * 1.62, 20)).toHaveLength(3);
    expect(namesInRegion(ldk, [...names, { str: '和室', type: 'japanese' }], 20 * 1.62, 20)).toEqual(['LDK', '和室']);
  });
});

describe('ポーチの開いた側', () => {
  const room = (id: string, type: Room['type'], polygon: Vec2[]): Room => ({ id, name: id, type, polygon, area: 0, labelPos: polygon[0] }) as unknown as Room;
  const win = (id: string, wallId: string, more: Partial<Opening> = {}): Opening => ({ id, wallId, kind: 'window', t0: 300, t1: 2100, sill: 900, height: 1100, confidence: 0.7, ...more });
  // 家は x 0〜6,000・y 0〜5,000。その下（y 5,000〜6,500）にポーチ。w1 = ポーチの外の辺、w2 = 家の外壁
  const floor = (level: number, ops: Opening[]): Floor => ({
    level, elevation: 0, height: 2900, ceilingHeight: 2400, stairs: [], outline: [rect(0, 0, 6000, 5000)],
    rooms: [room('LDK', 'ldk', rect(0, 0, 6000, 5000)), room('ポーチ', 'porch', rect(0, 5000, 2400, 6500))],
    walls: [
      { id: 'w1', a: P(0, 6500), b: P(2400, 6500), thickness: 150, exterior: true, outsideSign: 1 },
      { id: 'w2', a: P(0, 5000), b: P(6000, 5000), thickness: 150, exterior: true, outsideSign: 1 },
    ] as Wall[],
    openings: ops,
  });
  it('両側とも屋外の窓は、壁の無い開いた所', () => {
    const f = floor(1, [win('a', 'w1'), win('b', 'w2')]);
    expect(openPorchSides(f)).toBe(1);
    expect(f.openings.map((o) => o.kind)).toEqual(['open', 'window']);
    expect(f.openings[0].sill).toBe(0);
    no('PORCH_OPEN');
    const g = floor(1, [win('a', 'w1')]);
    expect(openPorchSides(g)).toBe(0);
    expect(g.openings[0].kind).toBe('window');
  });
  it('窓の札・立面図で確かめた窓と、2 階は変えない', () => {
    expect(openPorchSides(floor(1, [win('a', 'w1', { heightFrom: 'label' as Opening['heightFrom'] })]))).toBe(0);
    expect(openPorchSides(floor(1, [win('a', 'w1', { confidence: 0.9 })]))).toBe(0);
    expect(openPorchSides(floor(2, [win('a', 'w1')]))).toBe(0);
  });
});

describe('塗りの読み取り', () => {
  const OPS = { setFillRGBColor: 1, constructPath: 2, fill: 3, stroke: 4 } as Record<string, number>;
  const page = (paths: { color: string; pts: [number, number][] }[]): PdfPageLike => ({
    getViewport: () => ({ width: 600, height: 400, transform: [1, 0, 0, 1, 0, 0] }),
    getOperatorList: async () => ({
      fnArray: paths.flatMap(() => [OPS.setFillRGBColor, OPS.constructPath]),
      argsArray: paths.flatMap(({ color, pts }) => [[color], [OPS.fill, [pts.flatMap(([x, y], i) => [i ? 1 : 0, x, y])]]]),
    }),
    getTextContent: async () => ({ items: [] }),
  });
  const bar = { color: '#111111', pts: [[0, 0], [100, 0], [100, 6], [0, 6]] as [number, number][] };
  it('閉じる指示の無い塗りも、始点まで閉じた 4 辺', async () => {
    const ring = await extractPageVectors(page([bar]), OPS);
    expect(ring.segments).toHaveLength(4);
    expect(ring.segments[3]).toMatchObject({ a: P(0, 6), b: P(0, 0), source: 'fill' });
    // 始点まで描いてあれば、足さない
    expect((await extractPageVectors(page([{ ...bar, pts: [...bar.pts, [0, 0]] }]), OPS)).segments).toHaveLength(4);
    no('FILL_CLOSE');
    expect((await extractPageVectors(page([bar]), OPS)).segments).toHaveLength(3);
  });
  it('濃い塗りの下に隠れた線は、見えている所だけ残す。先に塗った濃い色・淡い色は隠さない', async () => {
    const floorFill = { color: '#f5e6c8', pts: [[-50, 3], [150, 3], [150, 200], [-50, 200]] as [number, number][] };
    const across = (v: { segments: { a: Vec2; b: Vec2 }[] }) => v.segments.filter((s) => s.a.y === 3 && s.b.y === 3).map((s) => [Math.round(Math.min(s.a.x, s.b.x)), Math.round(Math.max(s.a.x, s.b.x))]).sort((p, q) => p[0] - q[0]);
    expect(across(await extractPageVectors(page([floorFill, bar]), OPS))).toEqual([[-50, 0], [100, 150]]);
    expect(across(await extractPageVectors(page([bar, floorFill]), OPS))).toEqual([[-50, 150]]);
    expect(across(await extractPageVectors(page([floorFill, { ...bar, color: '#dddddd' }]), OPS))).toEqual([[-50, 150]]);
    no('PAINT_ORDER');
    expect(across(await extractPageVectors(page([floorFill, bar]), OPS))).toEqual([[-50, 150]]);
  });
  it('濃い塗りに半分以上隠れた白い塗りは、開口の白抜きではない', () => {
    const dark = { polygon: rect(0, 0, 100, 6), color: '#111111', at: 0 };
    const white = (y1: number, at = 0) => ({ polygon: rect(0, 0, 100, y1), color: '#ffffff', at });
    expect(dropPaintedOver([], [white(8), dark]).fills).toHaveLength(1);
    expect(dropPaintedOver([], [white(20), dark]).fills).toHaveLength(2);
    expect(dropPaintedOver([], [dark, white(6)]).fills).toHaveLength(2); // 壁のあとに塗った白 = 白抜き
  });
});

describe('壁を濃い色で塗る図面', () => {
  const D = '#222222';
  /** 9,000 × 6,000 の箱。上の壁は 3 本目の引数で差し替える */
  const house = (top: Seg[]): Seg[] => [...top, ...filled(0, 5850, 9000, 6000, D), ...filled(0, 150, 150, 5850, D), ...filled(8850, 150, 9000, 5850, D)];
  it('間仕切り壁の取り付く所をはさんだ 2 つの窓は、1 つにつながらない', () => {
    const thin = (x0: number, x1: number) => [0, 50, 100, 150].map((y) => ln(x0, y, x1, y));
    // 窓 2,000〜3,425 と 3,575〜5,000。その間 150mm に、上から来る間仕切り（内側の面で止まる）
    const s = house([...filled(0, 0, 2000, 150, D), ...filled(5000, 0, 9000, 150, D), ...thin(2000, 3425), ...thin(3575, 5000), ...filled(3425, 150, 3575, 5850, D)]);
    const wide = () => detectWalls(s, []).openings.filter((o) => o.kind === 'window' && o.t1 - o.t0 > 2000).length;
    expect(wide()).toBe(0);
    no('TEE_POST');
    expect(wide()).toBe(1);
  });
});
