// 水まわりの記号（チケット 32）: タンクを別の四角で描いた便器、ユニットバスの中の浴槽、洗面ボウルを便器に読んだもの。
// 形はすべて作り物（お客様の図面は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import { readWetSymbols } from '../src/parser/wetSymbols';
import type { LineSeg } from '../src/parser/lineSofas';
import type { FurnitureItem, Room } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_TANK_TOILET', '__NO_UB_TUB', '__NO_BOWL_NOT_TOILET', '__NO_OPEN_TOILET']) delete g[k];
});
const seg = (ax: number, ay: number, bx: number, by: number): LineSeg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
const box = (x0: number, y0: number, x1: number, y1: number): LineSeg[] => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const inwardOf = (it: FurnitureItem) => ({ x: -Math.sin((it.rot * Math.PI) / 180), y: Math.cos((it.rot * Math.PI) / 180) });

describe('タンクを別の四角で描いた便器', () => {
  // 便所 1,820 × 910。左の壁から 150 離してタンクの四角（280 × 390）、その右に D 形の便座（410 × 390 の候補）
  const wc = room('wc', 'トイレ', 'toilet', 0, 0, 1820, 910);
  const segs = [...box(150, 260, 430, 650), seg(430, 260, 700, 260), seg(430, 650, 700, 650)];
  const bowl = { cx: 635, cy: 455, w: 410, h: 390, roomId: 'wc' };

  it('便座の候補 ＋ 後ろの四角 → 便器（基準点はタンクの奥、便座の方を向く）', () => {
    const r = readWetSymbols(segs, [wc], [bowl], [], 1);
    const t = r.items.find((i) => i.kind === 'toilet')!;
    expect(t).toBeTruthy();
    expect(t.x).toBe(150);
    expect(t.y).toBe(455);
    expect(inwardOf(t).x).toBeCloseTo(1, 5);
  });
  it('規則を切ると読まない', () => {
    g.__NO_TANK_TOILET = true;
    expect(readWetSymbols(segs, [wc], [bowl], [], 1).items).toHaveLength(0);
  });
  it('後ろに四角の無い候補（椅子・手洗い）、便所でない部屋、もう便器のある便所では読まない', () => {
    expect(readWetSymbols([], [wc], [bowl], [], 1).items).toHaveLength(0);
    const hall = room('wc', 'ホール', 'hall', 0, 0, 1820, 910);
    expect(readWetSymbols(segs, [hall], [bowl], [], 1).items).toHaveLength(0);
    const have: FurnitureItem = { id: 'ps1_1', kind: 'toilet', x: 1700, y: 455, rot: 90, roomId: 'wc' };
    expect(readWetSymbols(segs, [wc], [bowl], [have], 1).items).toEqual([have]);
  });
});

describe('背の線と丸い先だけで描いた便器', () => {
  // 便所 1,820 × 910。左の壁から 256 の線（収納の前）を背にして、幅 390・奥行 700 の形が右へ伸びる
  const wc = room('wc', 'トイレ', 'toilet', 0, 0, 1820, 910);
  const shape = (tip: number): LineSeg[] => {
    const arc = Array.from({ length: 21 }, (_, i) => {
      const t = (-90 + i * 9) * (Math.PI / 180);
      return { x: 540 + (tip - 540) * Math.cos(t), y: 455 + 195 * Math.sin(t) };
    });
    return [seg(256, 260, 256, 650), seg(256, 260, 540, 260), seg(256, 650, 540, 650), ...arc.slice(1).map((p, i) => seg(arc[i].x, arc[i].y, p.x, p.y))];
  };
  it('背の線を基準に、丸い先の方を向いた便器', () => {
    const t = readWetSymbols(shape(956), [wc], [], [], 1).items[0];
    expect([t.kind, t.x, t.y]).toEqual(['toilet', 256, 455]);
    expect(inwardOf(t).x).toBeCloseTo(1, 5);
    g.__NO_OPEN_TOILET = true;
    expect(readWetSymbols(shape(956), [wc], [], [], 1).items).toHaveLength(0);
  });
  it('奥行が短い形（手洗い）・四角・便所でない部屋では読まない', () => {
    expect(readWetSymbols(shape(700), [wc], [], [], 1).items).toHaveLength(0);
    expect(readWetSymbols(box(256, 260, 956, 650), [wc], [], [], 1).items).toHaveLength(0);
    expect(readWetSymbols(shape(956), [room('wc', 'ホール', 'hall', 0, 0, 1820, 910)], [], [], 1).items).toHaveLength(0);
  });
});

describe('ユニットバスの中の浴槽', () => {
  // 浴室 1,820 角（壁芯）。ユニットバスの枠（二重線）の中を y=1,000 の線で分け、下の 0.75m が浴槽（縁の線 2 本）
  const ub = room('ub', 'ＵＢ', 'bath', 0, 0, 1820, 1820);
  const frame = [...box(90, 90, 1730, 1730), ...box(110, 110, 1710, 1710)];
  const split = seg(110, 1000, 1710, 1000);
  const rim = [seg(400, 1050, 1400, 1050), seg(400, 1660, 1400, 1660)];

  it('分ける線の片側に浴槽の縁の線 → 浴槽（その側の壁を背に）', () => {
    const r = readWetSymbols([...frame, split, ...rim], [ub], [], [], 1);
    const b = r.items.find((i) => i.kind === 'bath')!;
    expect(b).toBeTruthy();
    expect(b.x).toBe(910);
    expect(b.y).toBeGreaterThan(1700);
    expect(inwardOf(b).y).toBeCloseTo(-1, 5);
    expect(b.len).toBeGreaterThanOrEqual(1.2);
  });
  it('規則を切ると読まない', () => {
    g.__NO_UB_TUB = true;
    expect(readWetSymbols([...frame, split, ...rim], [ub], [], [], 1).items).toHaveLength(0);
  });
  it('縁の線が無い（枠と分ける線だけ）・分ける線が無い・もう浴槽がある浴室は読まない', () => {
    expect(readWetSymbols([...frame, split], [ub], [], [], 1).items).toHaveLength(0);
    expect(readWetSymbols([...frame, ...rim], [ub], [], [], 1).items).toHaveLength(0);
    const have: FurnitureItem = { id: 'pc1_1', kind: 'bath', x: 100, y: 910, rot: 270, roomId: 'ub', len: 1.6 };
    expect(readWetSymbols([...frame, split, ...rim], [ub], [], [have], 1).items).toEqual([have]);
  });
  it('両側に同じだけ縁の線があれば、どちらが浴槽か決められないので読まない', () => {
    const mid = seg(110, 910, 1710, 910);
    const both = [seg(400, 860, 1400, 860), seg(400, 960, 1400, 960)];
    expect(readWetSymbols([...frame, mid, ...both], [ub], [], [], 1).items).toHaveLength(0);
  });
});

describe('洗面ボウルを便器に読んだもの', () => {
  const wash = room('w', '洗面脱衣室', 'washroom', 0, 0, 1820, 1820);
  const stand: FurnitureItem = { id: 'pc1_1', kind: 'washstand', x: 1760, y: 900, rot: 90, roomId: 'w', w: 1.2 };
  const bowl: FurnitureItem = { id: 'ps1_1', kind: 'toilet', x: 1500, y: 650, rot: 0, roomId: 'w' };
  it('洗面脱衣室で洗面台に重なる便器は外す', () => {
    const r = readWetSymbols([], [wash], [], [stand, bowl], 1);
    expect(r.items).toEqual([stand]);
  });
  it('規則を切るとそのまま', () => {
    g.__NO_BOWL_NOT_TOILET = true;
    expect(readWetSymbols([], [wash], [], [stand, bowl], 1).items).toHaveLength(2);
  });
  it('洗面台から離れた便器・「洗面トイレ室」の便器はそのまま', () => {
    const far: FurnitureItem = { ...bowl, x: 300, y: 60 };
    expect(readWetSymbols([], [wash], [], [stand, far], 1).items).toHaveLength(2);
    const both = room('w', '洗面トイレ室', 'washroom', 0, 0, 1820, 1820);
    expect(readWetSymbols([], [both], [], [stand, bowl], 1).items).toHaveLength(2);
  });
});

describe('辺の途中が切れている×印の四角', () => {
  // 0.75m 角。4 辺とも中ほどに 50 のすき間、対角線は中心の手前で切れた 4 本
  const broken = (x0: number, y0: number): LineSeg[] => {
    const x1 = x0 + 750;
    const y1 = y0 + 750;
    const m = 375;
    return [
      seg(x0, y0, x0 + m - 25, y0), seg(x0 + m + 25, y0, x1, y0),
      seg(x0, y1, x0 + m - 25, y1), seg(x0 + m + 25, y1, x1, y1),
      seg(x0, y0, x0, y0 + m - 25), seg(x0, y0 + m + 25, x0, y1),
      seg(x1, y0, x1, y0 + m - 25), seg(x1, y0 + m + 25, x1, y1),
      seg(x0, y0, x0 + m - 25, y0 + m - 25), seg(x0 + m + 25, y0 + m + 25, x1, y1),
      seg(x0, y1, x0 + m - 25, y0 + m + 25), seg(x0 + m + 25, y0 + m - 25, x1, y0),
    ];
  };
  const laundry = room('L', '脱衣ランドリー', 'washroom', 0, 0, 2730, 2730);
  const segs = [...broken(110, 110), ...broken(110, 1020)];
  it('ランドリーの 2 つ → 洗濯機 2 台。流しの四角を洗濯機と読んでいた分は外す', async () => {
    const { findBrokenXBoxes, readXBoxes } = await import('../src/parser/xBoxes');
    expect(findBrokenXBoxes(segs)).toHaveLength(2);
    const sinkAsWasher: FurnitureItem = { id: 'pc1_3', kind: 'washer', x: 2100, y: 60, rot: 0, roomId: 'L' };
    const r = readXBoxes([], [], segs, [laundry], [sinkAsWasher], 1);
    const w = r.items.filter((i) => i.kind === 'washer');
    expect(w).toHaveLength(2);
    expect(w.every((i) => i.x < 300)).toBe(true);
  });
  it('破線で描いた×印の四角（線も対角線も 50 の短い線の並び）も拾う', async () => {
    const { findBrokenXBoxes } = await import('../src/parser/xBoxes');
    const dashed: LineSeg[] = [];
    for (let t = 0; t < 700; t += 70) {
      dashed.push(seg(1000 + t, 1000, 1050 + t, 1000), seg(1000 + t, 1700, 1050 + t, 1700), seg(1000, 1000 + t, 1000, 1050 + t), seg(1700, 1000 + t, 1700, 1050 + t));
      dashed.push(seg(1000 + t, 1000 + t, 1050 + t, 1050 + t), seg(1000 + t, 1700 - t, 1050 + t, 1650 - t));
    }
    const found = findBrokenXBoxes(dashed);
    expect(found).toHaveLength(1);
    expect(found[0].cx).toBeCloseTo(1340, -2);
  });
  it('対角線の無い四角は違う。規則を切ると読まない', async () => {
    const { findBrokenXBoxes, readXBoxes } = await import('../src/parser/xBoxes');
    expect(findBrokenXBoxes(broken(110, 110).slice(0, 8))).toHaveLength(0);
    g.__NO_XBOX_BROKEN = true;
    expect(readXBoxes([], [], segs, [laundry], [], 1).items).toHaveLength(0);
    delete g.__NO_XBOX_BROKEN;
  });
});

describe('冷蔵庫の×印: 根拠の弱い所は要確認に出す', () => {
  const xbox = (x0: number, y0: number): LineSeg[] => [
    seg(x0, y0, x0 + 700, y0), seg(x0, y0 + 700, x0 + 700, y0 + 700), seg(x0, y0, x0, y0 + 700), seg(x0 + 700, y0, x0 + 700, y0 + 700),
    seg(x0, y0, x0 + 700, y0 + 700), seg(x0, y0 + 700, x0 + 700, y0),
  ];
  const ldk = room('K', 'ＬＤＫ', 'ldk', 0, 0, 5460, 5460);
  const pantry = room('P', 'パントリー', 'storage', -1820, 0, 0, 2730);
  const store = room('S', '収納', 'storage', -1820, 2730, 0, 5460);
  const kitchen: FurnitureItem = { id: 'pc1_1', kind: 'kitchen', x: 1500, y: 3000, rot: 0, roomId: 'K' };
  const rect = (x0: number, y0: number) => ({ cx: x0 + 350, cy: y0 + 350, w: 700, h: 700 });
  afterEach(() => {
    delete g.__NO_XBOX_NOTES;
  });

  it('キッチン 1 つに×印が 2 つ → 近い方に冷蔵庫、もう 1 つは置かずに要確認', async () => {
    const { readXBoxes } = await import('../src/parser/xBoxes');
    const segs = [...xbox(2600, 2700), ...xbox(-1700, 100)];
    const r = readXBoxes([rect(2600, 2700), rect(-1700, 100)], [], segs, [ldk, pantry], [kitchen], 1);
    expect(r.items.filter((i) => i.kind === 'fridge')).toHaveLength(1);
    expect(r.notes).toHaveLength(1);
    expect(r.notes![0].text).toMatch(/パントリー.*要確認/);
    expect(r.notes![0].roomId).toBe('P');
  });
  it('名前では決まらず、キッチンに近いだけで冷蔵庫とした×印 → 置いて要確認', async () => {
    const { readXBoxes } = await import('../src/parser/xBoxes');
    const r = readXBoxes([rect(-800, 2900)], [], xbox(-800, 2900), [ldk, store], [kitchen], 1);
    expect(r.items.filter((i) => i.kind === 'fridge')).toHaveLength(1);
    expect(r.notes).toHaveLength(1);
    expect(r.notes![0].text).toMatch(/キッチンに近い.*要確認/);
  });
  it('LDK の中の 1 つだけの×印は要確認にしない。規則を切ると知らせない', async () => {
    const { readXBoxes } = await import('../src/parser/xBoxes');
    expect(readXBoxes([rect(2600, 2700)], [], xbox(2600, 2700), [ldk], [kitchen], 1).notes).toHaveLength(0);
    g.__NO_XBOX_NOTES = true;
    expect(readXBoxes([rect(-800, 2900)], [], xbox(-800, 2900), [ldk, store], [kitchen], 1).notes).toHaveLength(0);
  });
});
