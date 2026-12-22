// 家具・設備・造作の記号の読み違いと読み落とし（チケット 23・その 2）
//   ×印の四角（xBoxes.ts）、枕の帯がまたぐベッド（pillowBeds.ts）、ミニキッチン・続きの台・ホールの机（counterSymbols.ts）、
//   破線のベッド・キッチンの並びの収納・椅子の無い小さな台・ボウルのある洗面台（context.ts）、食卓から見るテレビ（wallTv.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { hasCross, readXBoxes } from '../src/parser/xBoxes';
import { readPillowBeds } from '../src/parser/pillowBeds';
import { readCounterSymbols, readKitchenettes, type CounterCand } from '../src/parser/counterSymbols';
import { readContextItems } from '../src/parser/context';
import { readWallTvs } from '../src/parser/wallTv';
import { reconcileBeforeFurniture } from '../src/parser/tatamiCheck';
import type { Seg } from '../src/parser/walls';
import type { FurnitureItem, Opening, Room, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
const FLAGS = ['__NO_XBOX_ROOMS', '__NO_PILLOW_BEDS', '__NO_KITCHENETTE', '__NO_COUNTER_JOIN', '__NO_HALL_DESK', '__NO_COUNTER_WORDS', '__NO_DASH_BED_TOL', '__NO_KITCHEN_RUN', '__NO_SMALL_TABLE', '__NO_BOWL_WASH', '__NO_TV_FROM_TABLE', '__NO_EARLY_TATAMI'];
afterEach(() => {
  for (const k of FLAGS) delete g[k];
});

const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, name = id): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.12, dashed: false, source: 'stroke' });
const rectSegs = (x0: number, y0: number, x1: number, y1: number): Seg[] => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
const cross = (x0: number, y0: number, x1: number, y1: number): Seg[] => [seg(x0, y0, x1, y1), seg(x0, y1, x1, y0)];
const wallsOf = (x0: number, y0: number, x1: number, y1: number): Wall[] =>
  [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ].map(([ax, ay, bx, by], i) => ({ id: `w${i}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 130, exterior: true }) as Wall);

describe('×印の四角: 部屋の名前とキッチンからの近さで、洗濯機・冷蔵庫', () => {
  const laundry = room('L', 'other', 0, 0, 2700, 1820, 'ランドリー');
  const pantry = room('P', 'storage', 2700, 0, 4500, 1820, 'パントリー');
  const ub = room('U', 'bath', 0, 1820, 1820, 3640, 'ＵＢ');
  const hall = room('H', 'hall', 4500, 0, 9000, 1820, 'ホール');
  const kitchen: FurnitureItem = { id: 'k', kind: 'kitchen', x: 3600, y: 3000, rot: 0, roomId: 'ldk' };
  const boxes = [
    { cx: 460, cy: 460, w: 800, h: 800 },
    { cx: 1370, cy: 460, w: 800, h: 800 },
    { cx: 4040, cy: 460, w: 800, h: 800 },
  ];

  it('ランドリーの 2 つ → 洗濯機 2 台（同じ壁を背に）、パントリーの 1 つ → 冷蔵庫', () => {
    const r = readXBoxes(boxes, [], [], [laundry, pantry, ub, hall], [kitchen], 1);
    const w = r.items.filter((it) => it.kind === 'washer');
    expect(w).toHaveLength(2);
    expect(w[0].rot).toBe(w[1].rot);
    expect(w.every((it) => it.roomId === 'L' && it.y === 60)).toBe(true);
    expect(r.items.filter((it) => it.kind === 'fridge')).toMatchObject([{ roomId: 'P' }]);
  });

  it('対角線のある正方形の候補も×印の四角（破線の対角線でも）。浴室・対角線の無い四角・キッチンから遠いホールは読まない', () => {
    const dashedDiag: Seg[] = [];
    for (let i = 0; i < 8; i++) {
      // 100 引いて 100 あける破線（対角線の半分が線）
      dashedDiag.push(seg(60 + i * 100, 2000 + i * 100, 110 + i * 100, 2050 + i * 100), seg(60 + i * 100, 2800 - i * 100, 110 + i * 100, 2750 - i * 100));
    }
    const sq = { cx: 460, cy: 460, w: 800, h: 800 };
    expect(hasCross(sq, cross(60, 60, 860, 860))).toBe(true);
    expect(hasCross(sq, rectSegs(60, 60, 860, 860))).toBe(false);
    expect(hasCross({ cx: 460, cy: 2400, w: 800, h: 800 }, dashedDiag)).toBe(true);
    const cands = [sq, { cx: 1370, cy: 460, w: 800, h: 800 }, { cx: 460, cy: 2400, w: 800, h: 800 }, { cx: 8000, cy: 460, w: 800, h: 800 }];
    const segs = [...cross(60, 60, 860, 860), ...dashedDiag, ...cross(7600, 60, 8400, 860)];
    const r = readXBoxes([], cands, segs, [laundry, pantry, ub, hall], [kitchen], 1);
    expect(r.items.filter((it) => it.kind === 'washer')).toMatchObject([{ roomId: 'L', x: 460 }]);
    expect(r.items.filter((it) => it.kind === 'fridge')).toHaveLength(0);
  });

  it('×印のある部屋の、×印の無い所の洗濯機（流しの四角を読んだもの）は外す。×印の上の物は置き直す', () => {
    const sinkWasher: FurnitureItem = { id: 'a', kind: 'washer', x: 2300, y: 1500, rot: 180, roomId: 'L' };
    const onBox: FurnitureItem = { id: 'b', kind: 'fridge', x: 460, y: 460, rot: 0, roomId: 'L' };
    const r = readXBoxes(boxes.slice(0, 2), [], [], [laundry], [sinkWasher, onBox], 1);
    expect(r.items.map((it) => it.kind)).toEqual(['washer', 'washer']);
    expect(r.items.some((it) => it.id === 'a' || it.id === 'b')).toBe(false);
  });

  it('__NO_XBOX_ROOMS で以前の動き（そのまま）', () => {
    g.__NO_XBOX_ROOMS = true;
    expect(readXBoxes(boxes, [], [], [laundry, pantry], [kitchen], 1).items).toEqual([kitchen]);
  });
});

describe('枕の帯が外形の線をまたぐベッド', () => {
  // 寝室 0..3640 × 0..3640。頭は西の壁。ベッド 1000 × 2100（頭の板 100 ＋ 帯 320 ＋ 足側 1680）
  const br = room('B', 'bedroom', 0, 0, 3640, 3640);
  const pillow: CounterCand = { id: 1, cx: 320, cy: 1000, w: 320, h: 1060, inner: 0, roomId: 'B' };
  const bed: Seg[] = [seg(60, 500, 160, 500), seg(60, 1500, 160, 1500), seg(60, 500, 60, 1500), seg(480, 500, 2160, 500), seg(480, 1500, 2160, 1500), seg(2160, 500, 2160, 1500)];

  it('帯の候補と足側の長い線 2 本 → ベッド（頭 = 帯の側・幅 = 2 本の間）', () => {
    const r = readPillowBeds([pillow], bed, [br], [], 2);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: 'bed', w: 1, x: 60, y: 1000, roomId: 'B' });
    // inward（along を +90° 回した向き）は、頭（西）から足（東）へ
    const a = (r.items[0].rot * Math.PI) / 180;
    expect(-Math.sin(a)).toBeCloseTo(1);
  });

  it('ベッドの上にあるソファ（枕の帯を背もたれに読んだもの）は外す。離れたソファは残す', () => {
    const onBed: FurnitureItem = { id: 's1', kind: 'sofa', x: 400, y: 1100, rot: 270, roomId: 'B' };
    const away: FurnitureItem = { id: 's2', kind: 'sofa', x: 3000, y: 3000, rot: 0, roomId: 'B' };
    expect(readPillowBeds([pillow], bed, [br], [onBed, away], 2).drop).toEqual(['s1']);
  });

  it('足側の線が短い・1 本だけ・寝室でない・すでにベッドがある ときは読まない', () => {
    expect(readPillowBeds([pillow], [seg(480, 500, 1200, 500), seg(480, 1500, 1200, 1500)], [br], [], 2).items).toHaveLength(0);
    expect(readPillowBeds([pillow], [seg(480, 500, 2160, 500)], [br], [], 2).items).toHaveLength(0);
    expect(readPillowBeds([pillow], bed, [room('B', 'ldk', 0, 0, 3640, 3640)], [], 2).items).toHaveLength(0);
    expect(readPillowBeds([pillow], bed, [br], [{ id: 'x', kind: 'bed', x: 100, y: 1000, rot: 270, roomId: 'B' }], 2).items).toHaveLength(0);
  });

  it('__NO_PILLOW_BEDS で以前の動き（読まない）', () => {
    g.__NO_PILLOW_BEDS = true;
    expect(readPillowBeds([pillow], bed, [br], [], 2).items).toHaveLength(0);
  });
});

describe('ホール・給湯室のミニキッチン、洗面カウンターの続きの台、ホールの机', () => {
  const hall = room('H', 'hall', 0, 0, 2730, 3640);
  const stove: CounterCand = { id: 1, cx: 325, cy: 1800, w: 650, h: 1950, inner: 40, arcs: 3, roomId: 'H' };

  it('壁沿いの台にコンロの輪 2 つ以上 → 壁付けのキッチン（流しの記号の反対がコンロ）。__NO_KITCHENETTE で読まない', () => {
    const r = readKitchenettes([stove], [{ x: 330, y: 2400 }], [hall], [], 3);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: 'kitchen', kitchenType: 'wall', x: 0, y: 1800, fridge: 'none', roomId: 'H' });
    // 輪が 1 つ（洗面の排水口）・LDK（文脈読みが読む）・近くにキッチンがある ときは読まない
    expect(readKitchenettes([{ ...stove, arcs: 1 }], [], [hall], [], 3).items).toHaveLength(0);
    expect(readKitchenettes([stove], [], [room('H', 'ldk', 0, 0, 2730, 3640)], [], 3).items).toHaveLength(0);
    expect(readKitchenettes([stove], [], [hall], [{ id: 'k', kind: 'kitchen', x: 1500, y: 1800, rot: 0, roomId: 'H' }], 3).items).toHaveLength(0);
    g.__NO_KITCHENETTE = true;
    expect(readKitchenettes([stove], [], [hall], [], 3).items).toHaveLength(0);
  });

  // 西の壁沿いに 550×1680 の台（ボウルの四角）と、その南に続く 550×530 の台
  const counter: CounterCand = { id: 1, cx: 275, cy: 1000, w: 550, h: 1680, inner: 6, arcs: 0, roomId: 'H' };
  const bowl: CounterCand = { id: 2, cx: 290, cy: 1300, w: 360, h: 560, inner: 4, arcs: 0, roomId: 'H' };
  const tail: CounterCand = { id: 3, cx: 275, cy: 2105, w: 550, h: 530, inner: 0, arcs: 0, roomId: 'H' };

  it('同じ奥行で長手に続く台は、ひと続きの洗面カウンター（長さ・中心）。__NO_COUNTER_JOIN で以前の動き', () => {
    const r = readCounterSymbols([counter, bowl, tail], [], [], [hall], [], [], 1);
    expect(r.items).toMatchObject([{ kind: 'washstand', w: 2.21, x: 0, y: 1265 }]);
    g.__NO_COUNTER_JOIN = true;
    expect(readCounterSymbols([counter, bowl, tail], [], [], [hall], [], [], 1).items).toMatchObject([{ kind: 'washstand', w: 1.68, y: 1000 }]);
  });

  it('台の中の「手洗い」の字は読む根拠（ほかの字は読まない）。__NO_COUNTER_WORDS で以前の動き', () => {
    const word = (str: string) => [{ str, x: 275, y: 600 }];
    expect(readCounterSymbols([counter, bowl], [], word('手洗い'), [hall], [], [], 1).items).toHaveLength(1);
    expect(readCounterSymbols([counter, bowl], [], word('猫ちゃん'), [hall], [], [], 1).items).toHaveLength(0);
    g.__NO_COUNTER_WORDS = true;
    expect(readCounterSymbols([counter, bowl], [], word('手洗い'), [hall], [], [], 1).items).toHaveLength(0);
  });

  it('ホールの壁沿いの台の前に椅子 → 造作のカウンター。__NO_HALL_DESK で以前の動き', () => {
    const desk: CounterCand = { id: 1, cx: 300, cy: 1800, w: 600, h: 1800, inner: 0, arcs: 0, roomId: 'H' };
    const r = readCounterSymbols([desk], [], [], [hall], [{ x: 800, y: 1800 }], [], 2);
    expect(r.items).toMatchObject([{ kind: 'builtin', variant: 'counter', seats: 1 }]);
    g.__NO_HALL_DESK = true;
    expect(readCounterSymbols([desk], [], [], [hall], [{ x: 800, y: 1800 }], [], 2).items).toHaveLength(0);
  });
});

describe('文脈読み（context.ts）', () => {
  it('壁際の破線のベッド（外形が壁芯の外へ 40 はみ出す）を読む。__NO_DASH_BED_TOL で以前の動き', () => {
    const br = room('B', 'bedroom', 0, 0, 2730, 2730);
    const dash = [{ minX: -40, minY: 1640, maxX: 2110, maxY: 2690, inner: 0, innerRects: 0, arcs: 0, width: 0, dashed: true }];
    const read = () => readContextItems([], [], [br], wallsOf(0, 0, 2730, 2730), 2, undefined, [], dash).items;
    expect(read()).toMatchObject([{ kind: 'bed', roomId: 'B' }]);
    g.__NO_DASH_BED_TOL = true;
    expect(read()).toHaveLength(0);
  });

  // LDK 0..7280 × 0..7280。東の壁沿いに、コンロ台 650×1800（輪 3 つ）と、その北に続く収納 715×2688。その前に流しの島
  const ldk = room('K', 'ldk', 0, 0, 7280, 7280);
  const ring = (cx: number, cy: number, r = 90): Seg[] => Array.from({ length: 12 }, (_, i) => seg(cx + r * Math.cos((i * Math.PI) / 6), cy + r * Math.sin((i * Math.PI) / 6), cx + r * Math.cos(((i + 1) * Math.PI) / 6), cy + r * Math.sin(((i + 1) * Math.PI) / 6)));
  const kitchenSegs = [
    ...rectSegs(6565, 4500, 7215, 6300),
    ...ring(6900, 4900),
    ...ring(6750, 5200),
    ...ring(7050, 5200),
    ...rectSegs(6500, 1812, 7215, 4500),
    ...rectSegs(4600, 4300, 5500, 6500),
    ...rectSegs(4800, 5300, 5300, 6100),
    ...ring(5050, 5700, 30),
  ];

  it('キッチンの壁側のカウンターに続く台は、ソファにしない。__NO_KITCHEN_RUN で以前の動き（ソファ）', () => {
    const read = () => readContextItems(kitchenSegs, [], [ldk], wallsOf(0, 0, 7280, 7280), 3).items;
    const now = read();
    expect(now.some((it) => it.kind === 'kitchen')).toBe(true);
    expect(now.some((it) => it.kind === 'sofa')).toBe(false);
    g.__NO_KITCHEN_RUN = true;
    expect(read().some((it) => it.kind === 'sofa')).toBe(true);
  });

  it('キッチン側の区画に隣の物入の名前が付いた LDK: 記号を読む前に部屋の種類を直すので、キッチンが読める。__NO_EARLY_TATAMI で以前の動き（読めない）', () => {
    // リビング側（24.7 帖と書いてある）は西、キッチン側の区画には「物入（2.6 帖）」の名前。間の壁に引戸
    const read = () => {
      const living = { ...room('A', 'ldk', -5010, 0, 0, 4960, 'ＬＤＫ'), labeledTatami: 24.7 } as Room;
      const kside = { ...room('K', 'storage', 0, 0, 3190, 6370, '物入'), labeledTatami: 2.6 } as Room;
      const mid = { id: 'M', a: { x: 0, y: 0 }, b: { x: 0, y: 6370 }, thickness: 130, exterior: false } as Wall;
      const door = { id: 'o', wallId: 'M', kind: 'sliding', t0: 2500, t1: 4300, sill: 0, height: 2000 } as Opening;
      const rooms = [living, kside];
      reconcileBeforeFurniture(rooms, [mid], [door], 1);
      const segs = [...rectSegs(2475, 3000, 3125, 4800), ...ring(2810, 3400), ...ring(2660, 3700), ...ring(2960, 3700), ...rectSegs(900, 2800, 1800, 5000), ...rectSegs(1100, 3800, 1600, 4600), ...ring(1350, 4200, 30)];
      return { rooms, items: readContextItems(segs, [], rooms, wallsOf(0, 0, 3190, 6370), 1).items };
    };
    const now = read();
    expect(now.rooms[1].type).toBe('ldk');
    expect(now.items.some((it) => it.kind === 'kitchen' && it.roomId === 'K')).toBe(true);
    g.__NO_EARLY_TATAMI = true;
    const before = read();
    expect(before.rooms[1].type).toBe('storage');
    expect(before.items.some((it) => it.kind === 'kitchen')).toBe(false);
  });

  it('椅子の無い小さな台（700×1200）は食卓にしない。__NO_SMALL_TABLE で以前の動き（食卓）', () => {
    const lv = room('V', 'living', 0, 0, 5460, 5460);
    const read = () => readContextItems(rectSegs(2000, 2000, 2700, 3200), [], [lv], wallsOf(0, 0, 5460, 5460), 1).items;
    expect(read().some((it) => it.kind === 'dining')).toBe(false);
    g.__NO_SMALL_TABLE = true;
    expect(read().some((it) => it.kind === 'dining')).toBe(true);
  });

  it('洗面室: ボウルのある台が洗面台（2.25m でも）。何も無い四角は洗面台にしない。__NO_BOWL_WASH で以前の動き', () => {
    const wr = room('W', 'washroom', 0, 0, 2730, 3640);
    const segs = [...rectSegs(2015, 300, 2665, 2550), ...rectSegs(2150, 900, 2550, 1500), ...rectSegs(2300, 1150, 2380, 1250), ...rectSegs(1983, 2600, 2665, 3510)];
    const read = () => readContextItems(segs, [], [wr], wallsOf(0, 0, 2730, 3640), 1).items.filter((it) => it.kind === 'washstand');
    expect(read()).toMatchObject([{ w: 2.25, washStyle: 'custom' }]);
    g.__NO_BOWL_WASH = true;
    expect(read()).toMatchObject([{ w: 0.91 }]);
  });
});

describe('ソファの無い部屋の壁掛けテレビは、食卓から見る', () => {
  it('食卓の正面の細い四角 → テレビ。__NO_TV_FROM_TABLE で以前の動き（読まない）。ソファのある部屋は、これまでどおりソファから', () => {
    const w = { id: 'W', a: { x: 0, y: 0 }, b: { x: 0, y: 6000 }, thickness: 160, exterior: true } as Wall;
    const dk = room('D', 'ldk', 0, 0, 6000, 6000);
    const table: FurnitureItem = { id: 't', kind: 'dining', x: 2400, y: 3000, rot: 90, roomId: 'D' };
    const awaySofa: FurnitureItem = { id: 's', kind: 'sofa', x: 4500, y: 500, rot: 0, roomId: 'D' };
    const tv = rectSegs(80, 2350, 185, 3662).map((sg) => ({ a: sg.a, b: sg.b }));
    expect(readWallTvs(tv, [w], [], [dk], [table], 3).items).toHaveLength(1);
    expect(readWallTvs(tv, [w], [], [dk], [table, awaySofa], 3).items).toHaveLength(0);
    g.__NO_TV_FROM_TABLE = true;
    expect(readWallTvs(tv, [w], [], [dk], [table], 3).items).toHaveLength(0);
  });
});
