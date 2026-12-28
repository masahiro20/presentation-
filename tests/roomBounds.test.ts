import { describe, expect, it } from 'vitest';
import { guessNamelessEntry } from '../src/parser/namelessEntry';
import { shareInside, voidRoomIndex } from '../src/parser/voidRoom';
import { hallMouths, inMouth } from '../src/parser/hallMouths';
import { leafOnlyGaps } from '../src/parser/leafGaps';
import { splitAtFrame, withoutChainLines } from '../src/parser/entranceFrame';
import { storageNook } from '../src/parser/storageNooks';
import { courtIsIndoor } from '../src/parser/courtCheck';
import { cleanRoomName } from '../src/parser/assemble';

describe('玄関まわりの名前の無い区画', () => {
  const room = (label: number, name: string, type: string, neighbors: number[], nameless = false, area = 3) => ({ label, name, type: type as never, area, nameless, neighbors });
  it('外への戸があり玄関ホールの隣なら、玄関', () => {
    const rooms = [room(1, '玄関ホール', 'entrance', [2, 3]), room(2, '室', 'other', [1], true), room(3, 'トイレ', 'toilet', [1])];
    expect(guessNamelessEntry(rooms, [{ kind: 'door', width: 850, sides: [2, 0] }])).toEqual([{ label: 2, as: 'entrance' }]);
    // 外への戸が無ければ、今までどおり（シューズクローク）
    expect(guessNamelessEntry(rooms, [{ kind: 'door', width: 700, sides: [2, 1] }])).toEqual([]);
  });
  it('外へ出る戸の無い「玄関」から開き戸で出る先は、ポーチ', () => {
    const rooms = [room(1, '玄関', 'entrance', [2]), room(2, '室', 'other', [1], true)];
    expect(guessNamelessEntry(rooms, [{ kind: 'door', width: 900, sides: [1, 2] }])).toEqual([{ label: 2, as: 'porch' }]);
    // その先に部屋への戸があれば、玄関の先のホール
    expect(guessNamelessEntry([...rooms, room(3, 'トイレ', 'toilet', [2])], [{ kind: 'door', width: 900, sides: [1, 2] }, { kind: 'door', width: 700, sides: [3, 2] }])).toEqual([]);
    // 玄関に外への戸があれば、その先は収納
    expect(guessNamelessEntry(rooms, [{ kind: 'door', width: 900, sides: [1, 2] }, { kind: 'entrance', width: 900, sides: [0, 1] }])).toEqual([]);
  });
});

describe('廊下に開いた扉の線を引戸と読まない', () => {
  // 横の廊下（y 0〜900）。上の壁（y=0）の戸が廊下に開き、扉の線が x=0 の壁の延長に立っている
  const wall = (u: { x: number; y: number }, o: number, t0: number, t1: number, openings: { kind: string; confidence: number; t0: number; t1: number }[]) => ({ u, n: { x: -u.y, y: u.x }, d: 130, o, t0, t1, openings });
  const across = () => wall({ x: 0, y: 1 }, 0, -1800, 2700, [{ kind: 'window', confidence: 0.65, t0: 0, t1: 900 }]);
  const door = wall({ x: 1, y: 0 }, 0, 0, 3000, [{ kind: 'door', confidence: 0.95, t0: 40, t1: 860 }]);
  const quarter = { c: { x: 40, y: 0 }, r: 800, e0: { x: 40, y: 800 }, e1: { x: 840, y: 0 } };
  const leaf = { a: { x: 40, y: 0 }, b: { x: 40, y: 800 } };
  it('扉 1 本だけの切れ目は外す', () => {
    const w = across();
    expect(leafOnlyGaps([w, door], [quarter], [leaf])).toEqual([{ wall: w, span: [0, 900] }]);
  });
  it('敷居・召し合わせの線がある切れ目、戸の軌跡の無い切れ目は残す', () => {
    expect(leafOnlyGaps([across(), door], [quarter], [leaf, { a: { x: -30, y: 0 }, b: { x: -30, y: 900 } }])).toEqual([]);
    expect(leafOnlyGaps([across(), door], [], [leaf])).toEqual([]);
  });
});

describe('×印の範囲に当たる区画', () => {
  it('吹抜を囲むホールではなく、範囲の中の区画を選ぶ', () => {
    // 10×10 の升。外側 2 列がホール（1）、中の 6×6 が吹抜（2）
    const grid = { w: 10, h: 10, centerOf: (x: number, y: number) => ({ x: x + 0.5, y: y + 0.5 }) };
    const labels = Array.from({ length: 100 }, (_, i) => ((i % 10) >= 2 && i % 10 < 8 && Math.floor(i / 10) >= 2 && Math.floor(i / 10) < 8 ? 2 : 1));
    const share = shareInside(grid, labels, { minX: 1.9, minY: 1.9, maxX: 8.1, maxY: 8.1 });
    const cands = [{ index: 0, label: 1 }, { index: 1, label: 2 }];
    expect(voidRoomIndex(cands, share)).toBe(1);
    expect(voidRoomIndex(cands.slice(0, 1), share)).toBe(-1);
  });
});

describe('廊下の口', () => {
  const walls = [{ id: 'w', a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 130 }];
  it('壁の線の上でも、廊下幅の戸の無い開口の中は床が続く', () => {
    const m = hallMouths([{ kind: 'open', wallId: 'w', t0: 1000, t1: 2000 }], walls);
    expect(inMouth(m, { x: 1500, y: 40 })).toBe(true);
    expect(inMouth(m, { x: 2500, y: 0 })).toBe(false);
  });
  it('戸・狭い切れ目は口ではない', () => {
    expect(hallMouths([{ kind: 'sliding', wallId: 'w', t0: 1000, t1: 2000 }, { kind: 'open', wallId: 'w', t0: 0, t1: 500 }], walls)).toEqual([]);
  });
});

/** 20mm の升目。inside の所だけ区画 1 */
const cells = (w: number, h: number, inside: (x: number, y: number) => boolean) => {
  const res = 20;
  const labels = new Int32Array(w * h);
  const centerOf = (x: number, y: number) => ({ x: (x + 0.5) * res, y: (y + 0.5) * res });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = centerOf(x, y); if (inside(c.x, c.y)) labels[y * w + x] = 1; }
  const grid = { w, h, res, centerOf, cellOf: (p: { x: number; y: number }): [number, number] => [Math.floor(p.x / res), Math.floor(p.y / res)] };
  const has = (list: number[], x: number, y: number) => list.includes(Math.floor(y / res) * w + Math.floor(x / res));
  return { grid, labels, has };
};
const seg = (ax: number, ay: number, bx: number, by: number) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });

describe('玄関とホールを上がり框の線で分ける', () => {
  // 3.6m × 2.4m の 1 区画。左が玄関、右がホール
  const room = () => cells(200, 140, (x, y) => x > 100 && x < 3700 && y > 100 && y < 2500);
  const entrance = { x: 800, y: 1800 };
  const hall = { x: 3000, y: 1800 };
  it('まっすぐな 2 本線の框', () => {
    const { grid, labels, has } = room();
    const r = splitAtFrame(grid, labels, 1, [seg(1800, 100, 1800, 2500), seg(1840, 100, 1840, 2500)], entrance, [hall]);
    expect(r && has(r.cells, 3000, 1800)).toBe(true);
    expect(r && has(r.cells, 800, 1800)).toBe(false);
  });
  it('L 字に回る框', () => {
    const { grid, labels, has } = room();
    const r = splitAtFrame(grid, labels, 1, [seg(1800, 1000, 1800, 2500), seg(100, 1000, 1800, 1000)], entrance, [hall]);
    // 玄関の上（框の向こう）もホール
    expect(r && has(r.cells, 800, 500)).toBe(true);
    expect(r && has(r.cells, 800, 1800)).toBe(false);
  });
  it('離れた所に候補が 2 つあれば分けない。部屋を越えて続く線（通り芯・寸法）は框ではない', () => {
    const { grid, labels } = room();
    expect(splitAtFrame(grid, labels, 1, [seg(1200, 100, 1200, 2500), seg(2400, 100, 2400, 2500)], entrance, [hall])).toBeNull();
    expect(splitAtFrame(grid, labels, 1, [seg(1800, -1500, 1800, 4000)], entrance, [hall])).toBeNull();
  });
  it('土間に目地があれば、ホールにいちばん近い線で分ける', () => {
    const { grid, labels, has } = room();
    const grout = [400, 700, 1000, 1300, 1600].map((x) => seg(x, 100, x, 2500)).concat([400, 700, 1000, 1300, 1600, 1900, 2200].map((y) => seg(100, y, 1600, y)));
    const r = splitAtFrame(grid, labels, 1, grout, { x: 850, y: 1750 }, [hall]);
    expect(r && has(r.cells, 1500, 1800)).toBe(false);
    expect(r && has(r.cells, 1800, 1800)).toBe(true);
  });
  it('一点鎖線の部品と吹抜の × を除く', () => {
    const chain: ReturnType<typeof seg>[] = [];
    for (let i = 0; i < 5; i++) chain.push(seg(1000, i * 720, 1000, i * 720 + 600), seg(1000, i * 720 + 645, 1000, i * 720 + 670));
    const cross = [seg(0, 0, 2000, 1500), seg(0, 1500, 2000, 0)];
    const frame = seg(1500, 0, 1500, 2400);
    expect(withoutChainLines([...chain, ...cross, frame])).toEqual([frame]);
  });
});

describe('戸の無い収納を口で分ける', () => {
  // 下がホール（y 100〜1100）、上に奥行 1.8m の収納（x 1100〜3100）。間の壁（y 1100〜1220）に 900mm の口
  const plan = () => cells(220, 170, (x, y) => (x > 100 && x < 4100 && y > 100 && y < 1100) || (x > 1100 && x < 3100 && y > 1220 && y < 3000) || (x > 1700 && x < 2600 && y >= 1100 && y <= 1220));
  const ends = [
    { p: { x: 1700, y: 1160 }, dir: { x: 1, y: 0 }, d: 120 },
    { p: { x: 2600, y: 1160 }, dir: { x: -1, y: 0 }, d: 120 },
  ];
  it('袖壁の間の口で、収納の側だけを返す', () => {
    const { grid, labels, has } = plan();
    const r = storageNook(grid, labels, 1, { x: 2100, y: 2200 }, [{ x: 600, y: 600 }], ends);
    expect(r?.mouths).toHaveLength(1);
    expect(r && has(r.cells, 1300, 2800)).toBe(true);
    expect(r && has(r.cells, 600, 600)).toBe(false);
  });
  it('ほかの室名を一緒に囲む・口が無いときは分けない', () => {
    const { grid, labels } = plan();
    expect(storageNook(grid, labels, 1, { x: 2100, y: 2200 }, [{ x: 1400, y: 2500 }], ends)).toBeNull();
    expect(storageNook(grid, labels, 1, { x: 2100, y: 2200 }, [{ x: 600, y: 600 }], [])).toBeNull();
  });
});

describe('窓の多い室内を中庭にしない', () => {
  const ldk = { type: 'ldk' as const, area: 43 };
  const kitchen = { type: 'other' as const, area: 13 };
  it('屋外にすると面積表から遠ざかる・帖数に足りない部屋をちょうど埋める区画は室内', () => {
    expect(courtIsIndoor([ldk, kitchen], kitchen, 56)).toBe(true);
    expect(courtIsIndoor([ldk, kitchen], kitchen, 43)).toBe(false);
    expect(courtIsIndoor([ldk, kitchen], kitchen, undefined)).toBe(false);
    expect(courtIsIndoor([ldk, kitchen], kitchen, undefined, (i) => (i === 0 ? 34.5 : undefined))).toBe(true);
    expect(courtIsIndoor([ldk, kitchen], kitchen, undefined, (i) => (i === 0 ? 26.5 : undefined))).toBe(false);
  });
  it('「中庭と繋がるように」は中庭の名前ではない', () => {
    expect(cleanRoomName('中庭')).toBe('中庭');
    expect(cleanRoomName('みんなで空を眺めるための中庭')).toBe('中庭');
    expect(cleanRoomName('広く見えて中庭と繋がるように')).toBeNull();
  });
});
