import { afterEach, describe, expect, it } from 'vitest';
import type { FurnitureItem, Room, Vec2 } from '../src/core/types';
import { readLineSofas, type LineSeg } from '../src/parser/lineSofas';

// まっすぐな線だけで描いたソファ（L 字の外形＋背の帯／背と両肘のある長方形）と、そのまわりの家具の読み取り。
// 形はすべて作り物（お客様の図面は使わない）

const seg = (ax: number, ay: number, bx: number, by: number): LineSeg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
const box = (x0: number, y0: number, x1: number, y1: number): LineSeg[] => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({
  id,
  name: id,
  type,
  polygon: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
  area: ((x1 - x0) * (y1 - y0)) / 1e6,
  labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
});
const ldk = room('ldk', 'ldk', 0, 0, 8000, 6000);
const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_LINE_SOFAS', '__NO_ROUND_TABLE', '__NO_TILT_CHAIR', '__NO_FACING_TV']) delete g[k];
});

/** 左の壁から 1m 離して置いた L 型（本体は縦 2.5m・奥行 0.9m、袖は上端から右へ 1.76m）。背は左、背の帯は左から 230 */
const lSofa = (): LineSeg[] => [
  seg(1000, 1000, 1000, 3500), // 背（外側の縦の辺）
  seg(1000, 1000, 2760, 1000), // 袖の外側（上の辺）
  seg(2760, 1000, 2760, 1900), // 袖の先
  seg(2760, 1900, 1900, 1900), // 内側の横の辺
  seg(1900, 1900, 1900, 3500), // 内側の縦の辺
  seg(1900, 3500, 1000, 3500), // 本体の端
  seg(1230, 1000, 1230, 3500), // 背の帯
];
/** 背と両肘のある 2m のソファ（背は上、奥行 0.9m） */
const armSofa = (x0: number, y0: number): LineSeg[] => [...box(x0, y0, x0 + 2000, y0 + 900), seg(x0, y0 + 250, x0 + 2000, y0 + 250), seg(x0 + 200, y0 + 250, x0 + 200, y0 + 900), seg(x0 + 1800, y0 + 250, x0 + 1800, y0 + 900)];

describe('線で描いたソファ', () => {
  it('L 字の外形＋背の帯 → L 型ソファ（本体の長さ・袖の長さ・袖の付く側）', () => {
    const r = readLineSofas(lSofa(), [ldk], [], [], [], 1);
    const s = r.items.find((i) => i.kind === 'sofa')!;
    expect(s).toBeTruthy();
    expect(s.shape).toBe('l');
    expect(s.w).toBeCloseTo(2.5, 1);
    expect(s.leg).toBeCloseTo(1.76, 1);
    // 背は左の辺の中心、部屋側（+x）を向く
    expect(s.x).toBe(1000);
    expect(s.y).toBe(2250);
    const inward: Vec2 = { x: -Math.sin((s.rot * Math.PI) / 180), y: Math.cos((s.rot * Math.PI) / 180) };
    expect(inward.x).toBeCloseTo(1, 5);
    // 袖は上の端（-y）。並びの向き along = (cos, sin)
    const along: Vec2 = { x: Math.cos((s.rot * Math.PI) / 180), y: Math.sin((s.rot * Math.PI) / 180) };
    expect((s.legSide === 'right' ? 1 : -1) * along.y).toBeCloseTo(-1, 5);
  });

  it('規則を切ると読まない', () => {
    g.__NO_LINE_SOFAS = true;
    expect(readLineSofas(lSofa(), [ldk], [], [], [], 1).items.filter((i) => i.kind === 'sofa')).toHaveLength(0);
  });

  it('背の帯が無い L 字（カウンター・デッキ）は読まない', () => {
    const segs = lSofa().slice(0, 6);
    expect(readLineSofas(segs, [ldk], [], [], [], 1).items).toHaveLength(0);
  });

  it('背と両肘のある長方形 → ソファ。帯も肘も無い長方形（台）は読まない', () => {
    const r = readLineSofas(armSofa(3000, 1000), [ldk], [], [], [], 1);
    const s = r.items.find((i) => i.kind === 'sofa')!;
    expect(s).toBeTruthy();
    expect(s.shape).toBeUndefined();
    expect(s.w).toBeCloseTo(2.0, 1);
    expect(readLineSofas(box(3000, 1000, 5000, 1900), [ldk], [], [], [], 1).items).toHaveLength(0);
  });

  it('寝室・水まわりでは読まない', () => {
    const bed = room('bed', 'bedroom', 0, 0, 8000, 6000);
    expect(readLineSofas(lSofa(), [bed], [], [], [], 1).items).toHaveLength(0);
  });

  it('もうソファを読めている所は重ねない', () => {
    const prior: FurnitureItem = { id: 'pc1_1', kind: 'sofa', x: 1000, y: 2250, rot: 270, roomId: 'ldk', w: 2.5 };
    expect(readLineSofas(lSofa(), [ldk], [], [prior], [], 1).items.filter((i) => i.kind === 'sofa')).toHaveLength(0);
  });

  it('ソファの前の、種類の付いていない四角 → 図面の大きさのローテーブル（壁に付いた四角は違う）', () => {
    const table = { cx: 2900, cy: 2800, w: 700, h: 1200, inner: 0 };
    const atWall = { cx: 150, cy: 2800, w: 300, h: 1200, inner: 0 };
    const r = readLineSofas(lSofa(), [ldk], [table, atWall], [], [], 1);
    const t = r.items.filter((i) => i.kind === 'coffeeTable');
    expect(t).toHaveLength(1);
    expect(t[0].w).toBeCloseTo(1.2, 2);
    expect(t[0].d).toBeCloseTo(0.7, 2);
  });
});

describe('ソファのそばの丸・斜めの椅子・正面の板', () => {
  const plant: FurnitureItem = { id: 'ps1_1', kind: 'plant', x: 3200, y: 2700, rot: 0, roomId: 'ldk', w: 1.3 };
  const rounds = [{ x: 3200, y: 2700, d: 900 }];

  it('実線の丸を鉢植えと読んでいたら、丸いローテーブルに読み直す', () => {
    const r = readLineSofas(lSofa(), [ldk], [], [plant], rounds, 1);
    expect(r.drop).toEqual(['ps1_1']);
    const t = r.items.find((i) => i.kind === 'coffeeTable')!;
    expect(t).toBeTruthy();
    // 3D のローテーブルは基準点から 0.3m 先が中心
    expect(Math.hypot(t.x - 3200, t.y + 300 - 2700)).toBeLessThan(5);
  });

  it('ソファから離れた実線の丸（3m 先の階段わき など）は鉢植えのまま', () => {
    const far: FurnitureItem = { ...plant, x: 3200 + 3400, y: 2700 + 2600 };
    const r = readLineSofas(lSofa(), [{ ...ldk, polygon: [{ x: 0, y: 0 }, { x: 9100, y: 0 }, { x: 9100, y: 7280 }, { x: 0, y: 7280 }] }], [], [far], [{ x: far.x, y: far.y, d: 900 }], 1);
    expect(r.drop).toHaveLength(0);
    expect(r.items.filter((i) => i.kind === 'coffeeTable')).toHaveLength(0);
  });

  it('規則を切ると鉢植えのまま', () => {
    g.__NO_ROUND_TABLE = true;
    const r = readLineSofas(lSofa(), [ldk], [], [plant], rounds, 1);
    expect(r.drop).toHaveLength(0);
    expect(r.items.filter((i) => i.kind === 'coffeeTable')).toHaveLength(0);
  });

  it('実線の丸が無い鉢植え（点線の丸 = 植栽の記号）はそのまま', () => {
    const r = readLineSofas(lSofa(), [ldk], [], [plant], [], 1);
    expect(r.drop).toHaveLength(0);
  });

  it('居間でもソファのそばでもない実線の丸は、鉢植えのまま', () => {
    const ent = room('ent', 'other', 9000, 0, 12000, 3000);
    const p2: FurnitureItem = { ...plant, x: 10000, y: 1500, roomId: 'ent' };
    const r = readLineSofas(lSofa(), [ldk, ent], [], [p2], [{ x: 10000, y: 1500, d: 700 }], 1);
    expect(r.drop).toHaveLength(0);
  });

  /** 45° に振った 1 辺 750 の正方形（中心 cx,cy）＋ 右上の辺に沿った背の帯 */
  const tilted = (cx: number, cy: number): LineSeg[] => {
    const hd = (750 * Math.SQRT2) / 2;
    const T = { x: cx, y: cy - hd };
    const R = { x: cx + hd, y: cy };
    const B = { x: cx, y: cy + hd };
    const L = { x: cx - hd, y: cy };
    const k = 150 / Math.SQRT2;
    return [seg(T.x, T.y, R.x, R.y), seg(R.x, R.y, B.x, B.y), seg(B.x, B.y, L.x, L.y), seg(L.x, L.y, T.x, T.y), seg(T.x - k, T.y + k, R.x - k, R.y + k)];
  };

  it('斜めに置いた正方形＋背の帯 → 1 人掛け（ソファのある部屋だけ）', () => {
    const r = readLineSofas([...lSofa(), ...tilted(4500, 1500)], [ldk], [], [], [], 1);
    const c = r.items.find((i) => i.kind === 'chair')!;
    expect(c).toBeTruthy();
    expect(Math.hypot(c.x - 4500, c.y - 1500)).toBeLessThan(30);
    // 背は右上 → 座は左下を向く
    const inward: Vec2 = { x: -Math.sin((c.rot * Math.PI) / 180), y: Math.cos((c.rot * Math.PI) / 180) };
    expect(inward.x).toBeLessThan(-0.5);
    expect(inward.y).toBeGreaterThan(0.5);
    // ソファが無ければ読まない
    expect(readLineSofas(tilted(4500, 1500), [ldk], [], [], [], 1).items).toHaveLength(0);
  });

  it('規則を切ると 1 人掛けを読まない', () => {
    g.__NO_TILT_CHAIR = true;
    const r = readLineSofas([...lSofa(), ...tilted(4500, 1500)], [ldk], [], [], [], 1);
    expect(r.items.filter((i) => i.kind === 'chair')).toHaveLength(0);
  });

  /** ソファの正面 3.5m の壁際: 厚み 120・長さ 2m の板と、その後ろの奥行 300 の台 */
  const tvWall = (withBoard: boolean): LineSeg[] => [...box(4500, 1250, 4620, 3250), ...(withBoard ? box(4680, 800, 4980, 3700) : [])];

  it('ソファの正面の薄い板 → 壁掛けテレビ。後ろに台があればテレビボード', () => {
    const a = readLineSofas([...lSofa(), ...tvWall(false)], [ldk], [], [], [], 1).items.find((i) => i.kind === 'tv')!;
    expect(a).toBeTruthy();
    expect(a.mount).toBe('wall');
    expect(a.w).toBeCloseTo(2.0, 1);
    const b = readLineSofas([...lSofa(), ...tvWall(true)], [ldk], [], [], [], 1).items.find((i) => i.kind === 'tv')!;
    expect(b.mount).toBeUndefined();
    expect(b.w).toBeCloseTo(2.9, 1);
    expect(b.x).toBe(4980);
    // ソファの方を向く
    expect(-Math.sin((b.rot * Math.PI) / 180)).toBeCloseTo(-1, 5);
  });

  it('規則を切るとテレビを読まない／もうテレビがある部屋では読まない', () => {
    const tv: FurnitureItem = { id: 'pc1_9', kind: 'tv', x: 7900, y: 3000, rot: 90, roomId: 'ldk', w: 1.8 };
    expect(readLineSofas([...lSofa(), ...tvWall(true)], [ldk], [], [tv], [], 1).items.filter((i) => i.kind === 'tv')).toHaveLength(0);
    g.__NO_FACING_TV = true;
    expect(readLineSofas([...lSofa(), ...tvWall(true)], [ldk], [], [], [], 1).items.filter((i) => i.kind === 'tv')).toHaveLength(0);
  });
});
