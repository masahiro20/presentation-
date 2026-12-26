// 読み取りの 11 巡目（チケット 63: 寸法の密な図の戸・連窓・余分の窓）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Opening, Vec2, Wall } from '../src/core/types';
import { cleanRoomName, type PageMm } from '../src/parser/assemble';
import { applyElevationWindows, type ElevationView } from '../src/parser/elevationWindows';
import { findBoxPosts, findPosts, framedPage } from '../src/parser/framingWalls';
import { findOutsetLeaves, placeOutsetDoors } from '../src/parser/outsetDoors';
import { detectWalls, heavyFacedGaps, mullionPosts, sketchDoorArcs, type DetectedOpening, type Seg, type WallPiece } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.12, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const box = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg[] => [ln(x0, y0, x1, y0, width), ln(x1, y0, x1, y1, width), ln(x1, y1, x0, y1, width), ln(x0, y1, x0, y0, width)];
const path = (ps: [number, number][], width = 0.12): Seg[] => ps.slice(1).map((p, i) => ln(...ps[i], ...p, width));
const GROUPS = [
  { theta: 0, u: P(1, 0), n: P(0, 1) },
  { theta: Math.PI / 2, u: P(0, 1), n: P(-1, 0) },
] as Parameters<typeof mullionPosts>[0];
const op = (t0: number, t1: number, kind: DetectedOpening['kind'], o = 0): DetectedOpening => ({ g: 0, o, d: 120, t0, t1, kind, confidence: 0.7 });

describe('柱の印で壁を読む図面（平面詳細図）', () => {
  const crossed = (x: number, y: number): Seg[] => [...box(x - 60, y - 60, x + 60, y + 60), ln(x - 60, y - 60, x + 60, y + 60), ln(x - 60, y + 60, x + 60, y - 60)];
  const H = 7280;
  const plan = (skip: number[], extra: Seg[]): Seg[] => {
    const out: Seg[] = [];
    for (let x = 0; x <= 9100; x += 910) for (const y of [0, 3640, H]) if (!(y === 3640 && skip.includes(x))) out.push(...crossed(x, y));
    for (let y = 910; y < H; y += 910) for (const x of [0, 9100]) if (y !== 3640) out.push(...crossed(x, y));
    for (const o of [-72, 72]) out.push(ln(0, o, 9100, o), ln(0, H + o, 9100, H + o), ln(o, 0, o, H), ln(9100 + o, 0, 9100 + o, H));
    return [...out, ...extra];
  };
  const page = (segs: Seg[]): PageMm => ({ pageIndex: 0, segs, arcs: [], texts: [], fills: [], masks: [], colorFills: [] });

  it('× の無い四角だけの柱も、× の柱と同じ大きさ・同じ通りなら柱', () => {
    const s = plan([4550], box(4490, 3580, 4610, 3700));
    expect(findBoxPosts(s, findPosts(s))).toHaveLength(1);
    // 通りから外れた四角・大きさの違う四角は、設備や注記の枠
    const t = plan([4550], [...box(4990, 5000, 5110, 5120), ...box(4470, 3560, 4630, 3720)]);
    expect(findBoxPosts(t, findPosts(t))).toHaveLength(0);
    no('BOX_POST');
    expect(findBoxPosts(s, findPosts(s))).toHaveLength(0);
  });

  // 室内の壁（y = 3,640）の、柱 2,730 と 4,550 の間に閉まった引戸
  const wallFaces = [-72, 72].flatMap((o) => [ln(0, 3640 + o, 2790, 3640 + o), ln(4490, 3640 + o, 9100, 3640 + o)]);
  const leaf = [...box(2800, 3625, 3680, 3660)];
  const pocket = [ln(3600, 3568, 4490, 3568), ln(3600, 3712, 4490, 3712)];
  it('柱の間に閉まった引戸の板と、引き込む側の壁の面の線があれば、板の側だけが戸', () => {
    const s = plan([3640], [...wallFaces, ...leaf, ...pocket]);
    const doors = framedPage(page(s))?.framedDoors ?? [];
    expect(doors).toHaveLength(1);
    expect(Math.abs(Math.min(doors[0].a.x, doors[0].b.x) - 2790)).toBeLessThan(20);
    expect(Math.abs(Math.max(doors[0].a.x, doors[0].b.x) - 3600)).toBeLessThan(100);
    no('BAY_PANEL');
    expect(framedPage(page(s))?.framedDoors ?? []).toHaveLength(0);
  });
  it('1.3m より長い板（手すり）と、壁の芯の上に一直線に並ぶ板（ライン照明）は戸ではない', () => {
    const rail = plan([3640], [...wallFaces, ...box(2790, 3625, 4490, 3660)]);
    expect(framedPage(page(rail))?.framedDoors ?? []).toHaveLength(0);
    const light = plan([3640], [...wallFaces, ...box(2790, 3625, 3630, 3660), ...box(3650, 3625, 4490, 3660)]);
    expect(framedPage(page(light))?.framedDoors ?? []).toHaveLength(0);
  });
  it('端を結ぶ線の無い 2 本線（ハンガーパイプ・棚の縁）は、戸の板ではない', () => {
    const pipe = plan([3640], [...wallFaces, ln(2800, 3625, 3680, 3625), ln(2800, 3660, 3680, 3660), ...pocket]);
    expect(framedPage(page(pipe))?.framedDoors ?? []).toHaveLength(0);
  });
  it('端から弧が出ている板は、直角の壁に開いた開き戸の板で、この通りの引戸ではない', () => {
    const s = plan([3640], [...wallFaces, ...leaf, ...pocket]);
    // 吊元 (2800, 3640)・半径 880 の 90°
    const k = 880 * 0.5523;
    const arc = { p0: P(3680, 3640), p1: P(3680, 3640 + k), p2: P(2800 + k, 4520), p3: P(2800, 4520), width: 0.12 };
    expect(framedPage({ ...page(s), arcs: [arc] } as PageMm)?.framedDoors ?? []).toHaveLength(0);
  });
});

describe('柱 1 本を挟んで並ぶ 2 つの窓', () => {
  const glass = (a: number, b: number) => [-60, 0, 60].map((o) => ln(a, o, b, o));
  const post = [...box(1000, -60, 1120, 60, 0.5)];
  it('1 つの広い窓に読んでいれば、柱の所で分ける', () => {
    const s = [...glass(100, 1000), ...post, ...glass(1120, 2020)];
    const r = mullionPosts(GROUPS, [op(100, 2020, 'window')], s);
    expect(r.map((q) => [q.p, q.q])).toEqual([[1000, 1120]]);
    no('MULLION');
    expect(mullionPosts(GROUPS, [op(100, 2020, 'window')], s)).toHaveLength(0);
  });
  it('引違い窓（ガラスの線が真ん中で重なる）は分けない', () => {
    const s = [ln(100, -60, 2020, -60), ln(100, 60, 2020, 60), ln(100, -15, 1120, -15), ln(1000, 15, 2020, 15), ln(1000, -60, 1000, 60), ln(1120, -60, 1120, 60)];
    expect(mullionPosts(GROUPS, [op(100, 2020, 'window')], s)).toHaveLength(0);
  });
});

describe('手描き風の図面', () => {
  const wob = (y: number, w: number) => path([[0, y], [400, y + 12], [800, y - 10], [1200, y + 8], [1500, y]], w);
  it('壁の太さの線が両面に通っている通り抜けは、壁', () => {
    const s = [...wob(-60, 0.8), ...wob(60, 0.8)];
    expect(heavyFacedGaps(GROUPS, [op(0, 1500, 'open')], s, 0.5)).toHaveLength(1);
    // 細い線（床・家具）、片面だけ、中にガラスの線があるものは壁にしない
    expect(heavyFacedGaps(GROUPS, [op(0, 1500, 'open')], [...wob(-60, 0.2), ...wob(60, 0.2)], 0.5)).toHaveLength(0);
    expect(heavyFacedGaps(GROUPS, [op(0, 1500, 'open')], wob(60, 0.8), 0.5)).toHaveLength(0);
    expect(heavyFacedGaps(GROUPS, [op(0, 1500, 'open')], [...s, ln(0, 0, 1500, 0)], 0.5)).toHaveLength(0);
    no('HEAVY_FACES');
    expect(heavyFacedGaps(GROUPS, [op(0, 1500, 'open')], s, 0.5)).toHaveLength(0);
  });
  // 吊元 (0,0)・半径 780。弧は粗く揺れた 4 本
  const at = (deg: number, r: number): [number, number] => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
  const swing = path([at(0, 780), at(24, 765), at(47, 800), at(70, 770), at(90, 780)]);
  const panel = path([[0, 0], [300, 8], [775, -4]]);
  it('粗い折れ線の弧と戸の板があれば開き戸', () => {
    const r = sketchDoorArcs([...swing, ...panel]);
    expect(r).toHaveLength(1);
    expect(Math.hypot(r[0].p0.x, r[0].p0.y - 780)).toBeLessThan(30); // 閉じた位置
    expect(Math.hypot(r[0].p3.x - 780, r[0].p3.y)).toBeLessThan(30); // 板の先
    no('SKETCH_ARC');
    expect(sketchDoorArcs([...swing, ...panel])).toHaveLength(0);
  });
  it('板の線が無い弧・斜めを向いた弧は、家具や植栽の曲線', () => {
    expect(sketchDoorArcs(swing)).toHaveLength(0);
    const rot = (s: Seg): Seg => ({ ...s, a: P((s.a.x - s.a.y) * 0.7071, (s.a.x + s.a.y) * 0.7071), b: P((s.b.x - s.b.y) * 0.7071, (s.b.x + s.b.y) * 0.7071) });
    expect(sketchDoorArcs([...swing, ...panel].map(rot))).toHaveLength(0);
  });
});

describe('壁の脇に描いた閉まった引戸（板の四角＋引き込み先の破線）', () => {
  const wall = (t0: number, t1: number, o = 0): WallPiece => ({ g: 0, o, d: 105, t0, t1 });
  const leaf = [...box(980, 70, 1840, 105)];
  const dash = Array.from({ length: 12 }, (_, i) => ln(1850 + i * 75, 88, 1890 + i * 75, 88));
  it('通り抜けの所に戸を置く。破線の無い四角（棚・カウンター）では置かない', () => {
    const ops: DetectedOpening[] = [];
    expect(placeOutsetDoors(GROUPS, [wall(0, 1000), wall(1800, 4000)], ops, [...leaf, ...dash])).toBe(1);
    expect(ops).toMatchObject([{ t0: 1000, t1: 1800, kind: 'window' }]);
    expect(findOutsetLeaves(GROUPS, leaf)).toHaveLength(0);
    no('OUTSET_LEAF');
    expect(placeOutsetDoors(GROUPS, [wall(0, 1000), wall(1800, 4000)], [], [...leaf, ...dash])).toBe(0);
  });
  it('となりとひと続きの広い開口は、戸と残りに分ける（引き込み先の壁は壁に戻す）', () => {
    const pieces = [wall(0, 1000), wall(3300, 5000)];
    // 引き込み先の壁（1800〜3300）が読めておらず、横切る壁が 1800 にある
    pieces.push({ g: 1, o: -1852, d: 104, t0: -1500, t1: 0 });
    const ops = [op(1000, 3300, 'window')];
    expect(placeOutsetDoors(GROUPS, pieces, ops, [...leaf, ...dash])).toBe(1);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ t0: 1000, t1: 1800 });
    expect(pieces.some((p) => p.g === 0 && p.t0 > 1800 && p.t0 < 1950 && p.t1 === 3300)).toBe(true);
  });
  it('detectWalls からも戸になる', () => {
    const faces = [-52, 52].flatMap((o) => [ln(0, o, 1000, o, 0.5), ln(1800, o, 4000, o, 0.5)]);
    const ends = [ln(1000, -52, 1000, 52, 0.5), ln(1800, -52, 1800, 52, 0.5), ln(0, -52, 0, 52, 0.5), ln(4000, -52, 4000, 52, 0.5)];
    const s = [...faces, ...ends, ...leaf, ...dash];
    const hit = () => detectWalls(s, []).openings.filter((o) => o.kind === 'window' && o.t0 > 900 && o.t1 < 1900).length;
    expect(hit()).toBe(1);
  });
});

describe('立面図の窓を足す', () => {
  // 9,100 × 7,280 の箱の家。南の面（図の下の辺）の窓を x の範囲で指定する
  const outline = [P(0, 0), P(9100, 0), P(9100, 7280), P(0, 7280)];
  const floor = (wins: [number, number][]): Floor => ({
    level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, rooms: [], stairs: [], outline: [outline],
    walls: outline.map((a, i): Wall => ({ id: `w${i}`, a, b: outline[(i + 1) % 4], thickness: 160, exterior: true, outsideSign: -1 })),
    openings: wins.map(([x0, x1], i): Opening => ({ id: `o${i}`, wallId: 'w2', kind: 'window', t0: 9100 - x1, t1: 9100 - x0, sill: 900, height: 1100, windowStyle: 'koshi' })),
  });
  const view = (wins: [number, number][]): ElevationView => ({
    facing: 'S', pageIndex: 0, mmPerPt: 35.28, width: 9260, scaleFromLabels: true, glY: 0, bx0: 0, bx1: 0,
    windows: wins.map(([x0, x1]) => ({ u0: x0 + 80, u1: x1 + 80, z0: 1700, z1: 2700, panes: 1 })),
  });
  const plan: [number, number][] = [[600, 1400], [4000, 5700], [7000, 7800]];
  it('平面図で位置を動かした窓（同じ幅の相手が、立面図の別の位置にある）は足さない', () => {
    const elev: [number, number][] = [[1900, 2700], [4000, 5700], [7000, 7800]];
    const f = floor(plan);
    applyElevationWindows([f], [view(elev)], 0);
    expect(f.openings).toHaveLength(3);
    no('MOVED_WINDOW');
    const g = floor(plan);
    applyElevationWindows([g], [view(elev)], 0);
    expect(g.openings).toHaveLength(4);
  });
  it('平面図に相手のいない窓は、今までどおり足す', () => {
    const f = floor(plan.slice(1));
    applyElevationWindows([f], [view([[1900, 2700], [4000, 5700], [7000, 7800]])], 0);
    expect(f.openings).toHaveLength(3);
  });
});

describe('室名', () => {
  it('13 字を超える片仮名の収納の名も室名', () => {
    expect(cleanRoomName('ｳｫｰｸｽﾙｰｸﾛｰｾﾞｯﾄ')).toBe('ウォークスルークローゼット');
    expect(cleanRoomName('コンクリートブロックフェンス')).toBeNull();
    no('LONG_KANA_NAME');
    expect(cleanRoomName('ｳｫｰｸｽﾙｰｸﾛｰｾﾞｯﾄ')).toBeNull();
  });
  it('配管・水槽の注記は室名ではない', () => {
    expect(cleanRoomName('排水(立上げ)')).toBeNull();
    expect(cleanRoomName('水槽')).toBeNull();
    no('PIPE_NOTE');
    expect(cleanRoomName('水槽')).toBe('水槽');
  });
});
