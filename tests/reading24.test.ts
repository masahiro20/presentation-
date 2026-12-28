// 読み取りの 24 巡目: 部屋の区切りと小さい記号。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import { stairDims } from '../src/core/stairPlan';
import type { Floor, FurnitureItem, Opening, Room, Stair, Vec2, Wall } from '../src/core/types';
import { applyDoorLeaves, detectChevrons } from '../src/parser/doorLeaves';
import { foldsOnWalls } from '../src/parser/foldOnWall';
import { classifyRoomName } from '../src/parser/labels';
import type { RawText } from '../src/parser/pdfExtract';
import { readRingBasins, ringBowls } from '../src/parser/ringBasins';
import { findRoomPiece } from '../src/parser/roomPieces';
import { shaftBox } from '../src/parser/shaftBox';
import { endCorner, joinLowerCorner } from '../src/parser/stairCorners';
import { walkThroughStores } from '../src/parser/storageNooks';
import { mergeTextFragments } from '../src/parser/textMerge';
import type { Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.12, dashed: false, source: 'stroke' });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const box = (x0: number, y0: number, x1: number, y1: number): Seg[] => rect(x0, y0, x1, y1).map((a, i, r) => ({ ...ln(0, 0, 0, 0), a, b: r[(i + 1) % 4] }));
const room = (name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, more: Partial<Room> = {}): Room => ({ id: name, name, type, polygon: rect(x0, y0, x1, y1), area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: P((x0 + x1) / 2, (y0 + y1) / 2), ...more });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: 120, exterior: false });
const op = (wallId: string, kind: Opening['kind'], t0: number, t1: number): Opening => ({ id: `${wallId}-O1`, wallId, kind, t0, t1, sill: 0, height: 2000, confidence: 0.8 });

describe('縦穴の囲み', () => {
  // 400 × 900 の縦穴。同じ高さに、字の横を通らない線（ほかの部屋の棚）がたくさんある
  const far = Array.from({ length: 14 }, (_, i) => ln(250 + i * 9, 3000, 250 + i * 9, 3300));
  const none = () => false;
  it('字の真横を通らない線は、囲みの辺の候補に入れない', () => {
    const f = () => shaftBox(P(200, 400), [...far, ...box(0, 0, 400, 900)], none);
    expect(f()).toEqual({ minX: 0, minY: 0, maxX: 400, maxY: 900 });
    no('SHAFT_BESIDE');
    expect(f()).toBeNull();
  });
  it('重なった線をたどるのは壁の厚みまで。等間隔に並ぶ棚板は越えない', () => {
    const shelves = [1, 2, 3, 4].map((i) => ln(0, -80 * i, 400, -80 * i));
    const sides = [ln(0, -400, 0, 900), ln(400, -400, 400, 900)];
    const b = shaftBox(P(200, 400), [...box(0, 0, 400, 900), ...sides, ...shelves], none);
    expect(b && b.minY).toBeGreaterThanOrEqual(-130);
  });
});

describe('丸い手洗い（二重の輪）', () => {
  const ring = (x: number, y: number, d: number, n = 24): Seg[] => Array.from({ length: n }, (_, i) => {
    const q = (k: number) => P(x + (d / 2) * Math.cos((2 * Math.PI * k) / n), y + (d / 2) * Math.sin((2 * Math.PI * k) / n));
    return { ...ln(0, 0, 0, 0), a: q(i), b: q((i + 1) % n) };
  });
  const toilet = room('トイレ', 'toilet', 0, 0, 910, 1820);
  const read = (segs: Seg[], rooms = [toilet], texts: Vec2[] = [], items: FurnitureItem[] = []) => readRingBasins(segs, [], texts, rooms, items, 1).items;
  const bowl = [...ring(700, 1500, 300), ...ring(700, 1500, 270)];
  it('トイレの隅の二重の輪を、壁を背にした手洗いに', () => {
    expect(ringBowls(bowl, [])).toHaveLength(1);
    const [w] = read(bowl);
    expect(w.kind).toBe('washstand');
    expect(w.rot).toBe(90);
    no('RING_BASIN');
    expect(read(bowl)).toEqual([]);
  });
  it('1 本の円・字の入った丸・部屋の真ん中の丸・LDK の丸は、手洗いにしない', () => {
    expect(read(ring(700, 1500, 300))).toEqual([]);
    expect(read(bowl, [toilet], [P(700, 1500)])).toEqual([]);
    expect(read(bowl, [room('ホール', 'hall', -2000, -2000, 4000, 4000)])).toEqual([]);
    expect(read(bowl, [{ ...toilet, type: 'ldk' }])).toEqual([]);
    expect(read(bowl, [{ ...toilet, name: '縁側', type: 'hall' }])).toEqual([]);
  });
});

describe('壁の前の折れ戸', () => {
  // 1,700mm の間口（左右に直角の壁）に、板 400 のくの字が 2 つ。間口は壁として続いている
  const chev = (x: number, leg = 400, half = 200): Seg[] => [ln(x - half, 60, x, 60 + Math.sqrt(leg * leg - half * half)), ln(x, 60 + Math.sqrt(leg * leg - half * half), x + half, 60)];
  const walls = [wall('W', 0, 0, 1820, 0), wall('L', 0, -900, 0, 900), wall('R', 1820, -900, 1820, 900)];
  const two = [...chev(290), ...chev(1530)];
  it('くの字の板の幅の合計が、壁の間の幅に合えば、間口を足して折れ戸にする', () => {
    const ops: Opening[] = [];
    expect(foldsOnWalls(walls, ops, two)).toBe(1);
    expect(ops[0].t1 - ops[0].t0).toBeGreaterThan(1500);
    applyDoorLeaves({ walls, openings: ops, segs: two, arcs: [] });
    expect(ops[0].kind).toBe('door');
    no('FOLD_ON_WALL');
    expect(foldsOnWalls(walls, [], two)).toBe(0);
  });
  it('幅が合わない・もう開き戸のある所は触らない', () => {
    expect(foldsOnWalls(walls, [], chev(290))).toBe(0);
    expect(foldsOnWalls(walls, [op('W', 'door', 100, 900)], two)).toBe(0);
  });
  it('なす角 65°のくの字も折れ戸の記号', () => {
    const half = 400 * Math.sin((32.5 * Math.PI) / 180);
    expect(detectChevrons(chev(1000, 400, half))).toHaveLength(1);
    no('FOLD_ON_WALL');
    expect(detectChevrons(chev(1000, 400, half))).toHaveLength(0);
  });
});

describe('ロフトの下と、名前の無い区画', () => {
  const bed = room('寝室', 'bedroom', 0, 0, 2730, 2184, { labeledTatami: 4.5 });
  const loft = room('ふとんロフト', 'storage', 2790, 0, 3400, 2184);
  it('間に壁の無い「ロフト」の札の区画は、下の部屋の床', () => {
    expect(findRoomPiece([bed, loft], [], [])?.gone).toBe(loft);
    no('LOFT_PIECE');
    expect(findRoomPiece([bed, loft], [], [])).toBeNull();
  });
  it('壁で仕切ったロフト・帖数の合わないロフト・ほかの名前の区画は、そのまま', () => {
    expect(findRoomPiece([bed, loft], [wall('W', 2760, 0, 2760, 2184)], [])).toBeNull();
    expect(findRoomPiece([{ ...bed, labeledTatami: 6 }, loft], [], [])).toBeNull();
    expect(findRoomPiece([bed, { ...loft, name: '納戸' }], [], [])).toBeNull();
  });
  it('字の無い「室」が広い口でつながり、足すと帖数に合えば 1 室', () => {
    const ldk = room('LDK', 'ldk', 0, 0, 5460, 4550, { labeledTatami: 20.4 });
    const part = room('室', 'other', 5460, 0, 7280, 4550);
    const w = [wall('W', 5460, 0, 5460, 4550)];
    expect(findRoomPiece([ldk, part], w, [op('W', 'sliding', 100, 3000)])?.gone).toBe(part);
    expect(findRoomPiece([ldk, part], w, [op('W', 'door', 100, 900)])).toBeNull();
  });
});

describe('室名の字', () => {
  const T = (str: string, cx: number, cy = 100, size = 10): RawText => ({ str, cx, cy, size, width: str.length * size, angle: 0 }) as RawText;
  const words = (...t: RawText[]) => mergeTextFragments(t).map((q) => q.str).sort();
  it('置く物の 1 字の札は、隣の収納の名前とつながない', () => {
    const f = () => words(T('本', 100), T('ウォークインクローゼット', 166));
    expect(f()).toEqual(['ウォークインクローゼット', '本']);
    no('ITEM_LABEL');
    expect(f()).toEqual(['本ウォークインクローゼット']);
  });
  it('ハイフンの入った収納の略号', () => {
    expect(classifyRoomName('F-CL')).toBe('closet');
    expect(classifyRoomName('W-CL')).toBe('closet');
  });
});

describe('通り抜けの収納', () => {
  // 100mm の升。廊下 x 1〜60・y 1〜10、右の廊下 x 45〜60、収納 x 15〜40・y 12〜30（左右の壁に 800 の口）、左は洗面 x 1〜13
  const w = 62;
  const h = 32;
  const labels = new Int32Array(w * h);
  for (let y = 1; y < 31; y++)
    for (let x = 1; x < 61; x++) {
      const inStore = x >= 15 && x <= 40 && y >= 12 && y <= 30;
      const ring = x >= 14 && x <= 41 && y >= 11;
      const mouth = (x === 14 || x === 41) && y >= 17 && y <= 24;
      labels[y * w + x] = !ring || inStore || mouth ? 1 : 0;
    }
  const grid = { w, h, res: 100, cellOf: (p: Vec2): [number, number] => [Math.floor(p.x / 100), Math.floor(p.y / 100)] };
  const ends = [1450, 4150].flatMap((x) => [{ p: P(x, 1700), dir: P(0, 1), d: 100 }, { p: P(x, 2500), dir: P(0, -1), d: 100 }]);
  const store = { ...P(2700, 2100), type: 'closet' as const };
  const hall = { ...P(5000, 500), type: 'hall' as const };
  it('両側の口でふさいで、収納だけを囲む', () => {
    const [n] = walkThroughStores(grid, labels, [store, hall], ends);
    expect(n?.mouths).toHaveLength(2);
    expect(n.cells.length).toBeLessThan(26 * 20 + 60);
    no('WALK_THROUGH_STORE');
    expect(walkThroughStores(grid, labels, [store, hall], ends)).toEqual([]);
  });
  it('収納の中に別の室名があれば分けない', () => {
    expect(walkThroughStores(grid, labels, [store, { ...hall, ...P(2000, 2800) }], ends)).toEqual([]);
  });
});

describe('手すりの内側だけに段の線を引いた、短いかね折れ階段', () => {
  // 上へ昇る列（幅 660・段の線は 566）の下に踊り場の升、左へ短い脚（段 2 枚。線の長さ 566、升の縁は手すりのぶん 173 先）
  const base = { r: { minX: 0, minY: -690, maxX: 660, maxY: 0 }, alongX: false, gapLo: null, gapHi: 840, marks: [P(-780, 450)], numbers: [] };
  const walk = [ln(280, -900, 280, 0), ln(280, 0, 280, 450), ln(280, 450, -173, 450), ln(-173, 450, -627, 450)];
  const treads = (xs: number[]) => xs.map((x) => ln(x, 170, x, 736));
  it('脚の段の線まで階段に入れる。間隔のそろわない線・1 本だけの線は脚にしない', () => {
    const f = () => endCorner({ ...base, segs: [...walk, ...treads([-173, -400, -627])] });
    expect(f()).toMatchObject({ end: 's', out: 'w', by: 'walk', leg: 627 });
    expect(endCorner({ ...base, segs: [...walk, ...treads([-173, -400])] })).toBeNull();
    expect(endCorner({ ...base, segs: [...walk, ...treads([-173, -360, -655])] })).toBeNull();
    no('RAILED_LEG');
    expect(f()).toBeNull();
  });
  const st = (more: Partial<Stair>): Stair => ({ id: 'S', minX: 0, minY: 0, maxX: 1300, maxY: 3100, kind: 'straight', entry: 'n', goesUp: true, ...more }) as Stair;
  const floor = (level: number, s: Stair) => ({ level, stairs: [s], rooms: [], walls: [], openings: [] }) as unknown as Floor;
  const pair = (upper: Partial<Stair> = {}) => [
    floor(1, st({ minY: 1500, kind: 'l', entry: 'w', turn: 'left', flightWidth: 666, cornerSteps: 1, treadPitch: 228 })),
    floor(2, st({ maxY: 2200, goesUp: false, treadPitch: 228, ...upper })),
  ];
  it('上の階が長い列だけの直階段なら、下の階のかね折れと同じ形・同じ範囲にする。踏面・蹴上げは昇れる寸法', () => {
    const fs = pair();
    expect(joinLowerCorner(fs)).toBe(1);
    const [lo, up] = fs.map((f) => f.stairs[0]);
    expect([lo.minY, lo.maxY, up.minY, up.maxY]).toEqual([0, 3100, 0, 3100]);
    expect(up).toMatchObject({ kind: 'l', entry: 'n', turn: 'right' });
    const d = stairDims(lo, 2900);
    expect(d.riser).toBeLessThanOrEqual(230);
    expect(d.riser).toBeGreaterThan(160);
    expect(d.tread).toBeGreaterThanOrEqual(150);
    no('LOWER_CORNER');
    expect(joinLowerCorner(pair())).toBe(0);
  });
  it('段の線を読んだ「開口だけの壁」は消す。戸のある壁は残す', () => {
    const run = (kind: Opening['kind']) => {
      const fs = pair();
      fs[1].walls = [wall('W', 0, 2230, 1300, 2230)];
      fs[1].openings = [op('W', kind, 40, 1290)];
      joinLowerCorner(fs);
      return fs[1].walls.length;
    };
    expect(run('open')).toBe(0);
    expect(run('door')).toBe(1);
  });
  it('降り口の辺が違う・同じ端まで続いている・別の通りの列は、そろえない', () => {
    expect(joinLowerCorner(pair({ entry: 's' }))).toBe(0);
    expect(joinLowerCorner(pair({ maxY: 3100 }))).toBe(0);
    expect(joinLowerCorner(pair({ minX: 0, maxX: 500 }))).toBe(0);
  });
});
