// 読み取りの 7 巡目（チケット 52）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, FurnitureItem, Room, Stair, Vec2 } from '../src/core/types';
import { cleanRoomName, dropSmallNotes, dropSymbolLetters, keepsPlans, splitStackedPlans, type MmText, type PageMm } from '../src/parser/assemble';
import { desketchedPage } from '../src/parser/desketch';
import { readFixtures } from '../src/parser/fixtureRead';
import { FRAME_WALL_COLOR, framedPage } from '../src/parser/framingWalls';
import { detectScale, PT_TO_MM } from '../src/parser/scale';
import { judgeFloorAlign } from '../src/parser/floorAlignEvidence';
import { finishByNumbers, mergeNumberedStairs, readNumberedStairs, stepNumberShift } from '../src/parser/stepNumbers';
import { bendByUpperMouth, joinStraightRuns } from '../src/parser/straightRun';
import { detectWalls, type Arc, type Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.12, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const box = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg[] => [ln(x0, y0, x1, y0, width), ln(x1, y0, x1, y1, width), ln(x1, y1, x0, y1, width), ln(x0, y1, x0, y0, width)];
const arc = (c: Vec2, r: number, a0: number, sign: 1 | -1): Arc => {
  const k = 0.5523 * r;
  const at = (t: number) => P(c.x + r * Math.cos(t), c.y + r * Math.sin(t));
  const a1 = a0 + (sign * Math.PI) / 2;
  const tan = (t: number) => P(-Math.sin(t) * sign, Math.cos(t) * sign);
  const [p0, p3] = [at(a0), at(a1)];
  return { p0, p1: P(p0.x + tan(a0).x * k, p0.y + tan(a0).y * k), p2: P(p3.x - tan(a1).x * k, p3.y - tan(a1).y * k), p3 } as Arc;
};
const text = (str: string, x: number, y: number, size = 200): MmText => ({ str, x, y, size, angle: 0 }) as MmText;

/** 柱（×の入った 105 角） */
const post = (x: number, y: number): Seg[] => [...box(x - 52.5, y - 52.5, x + 52.5, y + 52.5), ln(x - 52.5, y - 52.5, x + 52.5, y + 52.5), ln(x - 52.5, y + 52.5, x + 52.5, y - 52.5)];
const pageOf = (segs: Seg[], arcs: Arc[] = []): PageMm => ({ pageIndex: 0, segs, arcs, texts: [], fills: [], masks: [], colorFills: [] });
/** 9,100 × 7,280 の、柱だけで壁を描いた外周。bottom = 下の辺（y = 7,280）の x 2,730〜4,550 の描き方 */
const frame = (bottom: (y: number) => Seg[], skipFace: [number, number] = [2782.5, 4497.5]): Seg[] => {
  const out: Seg[] = [];
  for (let x = 0; x <= 9100; x += 910) for (const y of [0, 7280]) if (!(y > 0 && x > 2730 && x < 4550)) out.push(...post(x, y));
  for (let y = 910; y < 7280; y += 910) for (const x of [0, 9100]) out.push(...post(x, y));
  for (const o of [-65, 65]) {
    out.push(ln(0, o, 9100, o), ln(o, 0, o, 7280), ln(9100 + o, 0, 9100 + o, 7280));
    out.push(ln(0, 7280 + o, skipFace[0], 7280 + o), ln(skipFace[1], 7280 + o, 9100, 7280 + o));
  }
  return [...out, ...bottom(7280)];
};
/** 読んだ壁のうち、下の辺の x0〜x1 を覆う長さ */
const wallOn = (segs: Seg[], x0: number, x1: number, arcs: Arc[] = []): number => {
  const pg = framedPage(pageOf(segs, arcs));
  if (!pg) return -1;
  return pg.colorFills
    .filter((f) => f.color === FRAME_WALL_COLOR && f.poly.every((q) => Math.abs(q.y - 7280) < 120))
    .reduce((n, f) => n + Math.max(0, Math.min(x1, Math.max(...f.poly.map((q) => q.x))) - Math.max(x0, Math.min(...f.poly.map((q) => q.x)))), 0);
};

describe('柱の印だけで描いた壁（平面詳細図・設備図）', () => {
  it('柱の印の並びから壁の帯を作る。壁を塗りで描いた図面では働かない', () => {
    const s = frame(() => [], [4500, 4500]);
    expect(framedPage(pageOf(s))?.framed?.length).toBeGreaterThan(0);
    expect(wallOn(s, 5000, 9000)).toBeGreaterThan(3900);
    const filled = Array.from({ length: 12 }, (_, i): Seg => ({ ...ln(0, 20000 + i * 200, 6000, 20000 + i * 200), source: 'fill', color: '#808080' }) as Seg);
    // 塗りが壁の上にある図面。塗りが多くても、壁から離れた所（タイル・植栽）の塗りなら骨組みから読む
    const strip = (x0: number, y0: number, x1: number, y1: number) => ({ color: '#808080', poly: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)] });
    const walls = [strip(-65, -65, 9165, 65), strip(-65, 7215, 9165, 7345), strip(-65, -65, 65, 7345), strip(9035, -65, 9165, 7345)];
    expect(framedPage({ ...pageOf([...s, ...filled]), colorFills: walls } as PageMm)).toBeNull();
    expect(framedPage(pageOf([...s, ...filled]))?.framed?.length).toBeGreaterThan(0);
    no('FRAME_FILL_INSIDE');
    expect(framedPage(pageOf([...s, ...filled]))).toBeNull();
    no('FRAMING_WALLS');
    expect(framedPage(pageOf(s))).toBeNull();
  });
  it('面の線が通っていても、枠 2 か所と間のガラスの線があれば窓', () => {
    const w = frame((y) => [
      ...[-65, 65].map((o) => ln(2782, y + o, 4498, y + o)),
      ...[3000, 4300].flatMap((x) => [ln(x, y - 60, x, y + 60), ln(x + 25, y - 60, x + 25, y + 60)]),
      ln(3025, y, 4300, y), ln(3025, y + 90, 4300, y + 90),
    ]);
    expect(wallOn(w, 3100, 4250)).toBeLessThan(50);
    no('BAY_FRAME');
    expect(wallOn(w, 3100, 4250)).toBeGreaterThan(1000);
  });
  it('片引き戸: 戸の板の半分だけが開口で、引き込む側は壁', () => {
    const w = frame((y) => [ln(2790, y - 20, 3640, y - 20), ln(2790, y + 10, 3640, y + 10), ...[-65, 65].map((o) => ln(3640, y + o, 4498, y + o))]);
    expect(wallOn(w, 3700, 4450)).toBeGreaterThan(700);
    expect(wallOn(w, 2850, 3600)).toBeLessThan(50);
    no('BAY_POCKET');
    expect(wallOn(w, 3700, 4450)).toBeLessThan(50);
  });
  it('柱の描かれていない角は、面の線が続いていればつなぐ', () => {
    const w = [...frame(() => [], [4500, 4500]).filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > 300 || Math.hypot((s.a.x + s.b.x) / 2 - 9100, (s.a.y + s.b.y) / 2 - 7280) > 120), ...post(8700, 7280), ...post(9100, 6900)];
    expect(wallOn(w, 8760, 9100)).toBeGreaterThan(300);
    no('FRAME_CORNER');
    expect(wallOn(w, 8760, 9100)).toBeLessThan(50);
  });
  it('柱と柱の間に、壁の外を滑る戸の板があれば、ただの通り口ではなく引き戸', () => {
    const f = (x0: number, y0: number, x1: number, y1: number) => box(x0, y0, x1, y1, 0).map((s) => ({ ...s, source: 'fill', color: FRAME_WALL_COLOR }) as Seg);
    const segs = [...f(-52.5, -52.5, 9052.5, 52.5), ...f(-52.5, 5947.5, 9052.5, 6052.5), ...f(-52.5, 52.5, 52.5, 5947.5), ...f(8947.5, 52.5, 9052.5, 5947.5), ...f(52.5, 2947.5, 3000, 3052.5), ...f(3800, 2947.5, 8947.5, 3052.5),
      // 開口の両面の線（下がり壁。壁の面からわずかに外れる。面とぴったり重なる線は、壁の続きとして読む）と、壁の外の戸の板
      ln(3000, 2944, 3800, 2944), ln(3000, 3056, 3800, 3056), ln(3000, 3075, 3790, 3075), ln(3000, 3105, 3790, 3105)];
    const kinds = () => detectWalls(segs, [], { fillWalls: [105] }).openings.filter((o) => o.t0 > 2900 && o.t1 < 3900).map((o) => o.kind);
    expect(kinds()).toEqual(['window']); // 家の中の「窓」は、組み立てで引戸になる
    no('GAP_SLIDE');
    expect(kinds()).toEqual(['open']);
  });
  it('柱と柱の間が、途中の枠まで壁で先が戸のとき、壁は枠まで', () => {
    // 2,782〜3,500 が壁（両面の線）、枠、3,540〜4,498 が開口
    const w = frame((y) => [...[-65, 65].map((o) => ln(2782, y + o, 3500, y + o)), ln(3500, y - 60, 3500, y + 60), ln(3530, y - 60, 3530, y + 60), ln(3530, y, 4498, y), ln(3530, y - 30, 4498, y - 30)]);
    expect(wallOn(w, 2800, 3500)).toBeGreaterThan(650);
    expect(wallOn(w, 3600, 4450)).toBeLessThan(50);
    no('BAY_TRIM');
    expect(wallOn(w, 2800, 3500)).toBeLessThan(100);
  });
});

describe('塗りの壁の戸', () => {
  /** 塗りの帯（x0〜x1 × y0〜y1） */
  const band = (x0: number, y0: number, x1: number, y1: number): Seg[] => box(x0, y0, x1, y1, 0).map((s) => ({ ...s, source: 'fill', color: '#404040' }) as Seg);
  /** 9,000 × 6,000。中の壁 y = 3,000 の 3,060〜3,840 が切れ目。吊元は、直交する壁 x = 3,000 の角 */
  const house = (y = 3000, leaf = true) => [
    ...band(-60, -60, 9060, 60), ...band(-60, 5940, 9060, 6060), ...band(-60, 60, 60, 5940), ...band(8940, 60, 9060, 5940),
    ...band(60, 2940, 3060, 3060), ...band(3840, 2940, 8940, 3060), ...band(2940, 3060, 3060, 5940),
    ...(leaf ? [ln(3060, y, 3060, y + 780)] : [ln(3060, y, 3840, y)]),
  ];
  it('戸は、壁の中を通る側ではなく、壁の切れ目の側に付く', () => {
    const doorOf = () => detectWalls(house(3030, false), [arc(P(3060, 3030), 780, Math.PI / 2, -1)]).openings.filter((o) => o.kind === 'door').map((o) => [o.g, Math.round(o.t0 / 100), Math.round(o.t1 / 100)]);
    expect(doorOf()).toEqual([[0, 31, 38]]);
    no('FILL_DOOR_SIDE');
    no('DOOR_IN_GAP');
    expect(doorOf()).not.toEqual([[0, 31, 38]]);
  });
  it('吊元が壁の芯から離れて描かれていても、幅がまるごと切れ目に入る壁の戸', () => {
    const segs = house(3150);
    const on = () => detectWalls(segs, [arc(P(3060, 3150), 780, Math.PI / 2, -1)]).openings.filter((o) => o.kind === 'door').map((o) => Math.round(o.o));
    expect(on()).toEqual([3000]);
    no('DOOR_IN_GAP');
    expect(on()).not.toEqual([3000]);
  });
});

describe('室名でない文字', () => {
  it('注記・但し書き・番号', () => {
    expect(cleanRoomName('洋室(2)')).toBe('洋室(2)');
    expect(cleanRoomName('寝室【納戸申請】')).toBe('寝室');
    expect([cleanRoomName('LAN'), cleanRoomName('中庭照明へ'), cleanRoomName('弱電盤')]).toEqual([null, null, null]);
    expect(cleanRoomName('点検口')).toBeNull();
    expect(cleanRoomName('WIC')).toBe('WIC');
    no('ROOM_NUMBER');
    expect(cleanRoomName('洋室(2)')).toBe('洋室');
    no('NAME_BRACKET');
    expect(cleanRoomName('寝室【納戸申請】')).not.toBe('寝室');
    no('NOTE_CODES');
    expect(cleanRoomName('LAN')).toBe('LAN');
    no('NOTE_WORDS');
    expect(cleanRoomName('点検口')).toBe('点検口');
  });
  it('同じ英字 1 字が 3 つ以上散らばっていれば記号。2 つまでは収納の S', () => {
    const s = [text('S', 0, 0), text('S', 3000, 0), text('LDK', 5000, 0)];
    expect(dropSymbolLetters(s)).toHaveLength(3);
    const many = [...s, text('S', 6000, 0)];
    expect(dropSymbolLetters(many).map((t) => t.str)).toEqual(['LDK']);
    no('SYMBOL_LETTER');
    expect(dropSymbolLetters(many)).toHaveLength(4);
  });
  it('室名よりはっきり小さい字の注記は、室名として読まない', () => {
    const t = [text('LDK', 0, 0), text('洋室', 1, 0), text('トイレ', 2, 0), text('玄関', 3, 0), text('浴室', 4, 0), text('トイレ', 5, 0, 90)];
    expect(dropSmallNotes(t)).toHaveLength(5);
    no('SMALL_NOTES');
    expect(dropSmallNotes(t)).toHaveLength(6);
  });
});

describe('段の番号', () => {
  /** 折り返し: 左の列を下から上へ 1〜6、上で折り返して右の列を 8〜13（7 は読めない） */
  const uTurn = [...Array.from({ length: 6 }, (_, i) => text(String(i + 1), 455, 2600 - i * 230)), ...Array.from({ length: 6 }, (_, i) => text(String(i + 8), 1365, 1450 + i * 230))];
  const wall = (p: Vec2) => p.x < 0 || p.x > 1820 || p.y < 600;
  it('向かい合う 2 列は折り返し、直角の 2 列はかね折れ、1 列は直階段', () => {
    const [u] = readNumberedStairs(uTurn, [], wall);
    expect([u.kind, u.entry, u.turn]).toEqual(['u', 's', 'right']);
    expect(Math.abs(u.maxX - u.minX - 1820)).toBeLessThan(60);
    const l = readNumberedStairs([...Array.from({ length: 5 }, (_, i) => text(String(i + 1), 3000, 1000 + i * 230)), ...Array.from({ length: 5 }, (_, i) => text(String(i + 7), 2100 - i * 230, 2700))], [], () => false)[0];
    expect([l.kind, l.entry, l.turn, l.topEntry]).toEqual(['l', 'n', 'right', 'w']);
    const s = readNumberedStairs(Array.from({ length: 6 }, (_, i) => text(String(i + 1), 1000 + i * 230, 500)), [], () => false)[0];
    expect([s.kind, s.entry]).toEqual(['straight', 'w']);
    no('STEP_NUMBERS');
    expect(readNumberedStairs(uTurn, [], wall)).toHaveLength(0);
  });
  it('通り芯の番号（910 おき）や寸法は段の番号ではない', () => {
    expect(readNumberedStairs(Array.from({ length: 12 }, (_, i) => text(String(i + 1), i * 910, 0)), [], () => false)).toHaveLength(0);
  });
  it('線で読めた階段とほぼ同じならそのまま。下の階が切れ端なら上の階の図の形に合わせる', () => {
    const q = readNumberedStairs(uTurn, [], wall);
    const lineRead: Stair = { id: 'a', minX: q[0].minX, minY: q[0].minY, maxX: q[0].maxX, maxY: q[0].maxY, kind: 'u', entry: 's', goesUp: false };
    expect(mergeNumberedStairs([lineRead], q, 2, { up: [], down: [] }, () => true)).toHaveLength(0);
    const upper: Stair[] = [];
    mergeNumberedStairs(upper, q, 2, { up: [], down: [P(1365, 2900)] }, () => true);
    expect(upper[0].goesUp).toBe(false);
    const lower: Stair = { id: 'b', minX: 0, minY: 1300, maxX: 910, maxY: 2700, kind: 'straight', entry: 's', goesUp: true };
    const fl = (level: number, stairs: Stair[]) => ({ level, stairs }) as unknown as Floor;
    expect(finishByNumbers([fl(1, [lower]), fl(2, upper)])).toBe(1);
    expect([lower.kind, lower.turn, Math.round(lower.maxX / 100)]).toEqual(['u', 'right', 18]);
  });
  it('上下の階の同じ番号が重なる動かし方を返す。降り口から数えた番号は使わない', () => {
    const moved = uTurn.map((t) => ({ ...t, x: t.x - 2275, y: t.y + 455 }));
    expect(stepNumberShift(uTurn, moved)).toEqual({ x: 2275, y: -455 });
    const fromTop = uTurn.map((t) => ({ ...t, str: String(14 - Number(t.str)) }));
    expect(stepNumberShift(uTurn, fromTop)).toBeNull();
    no('ALIGN_NUMBERS');
    expect(stepNumberShift(uTurn, moved)).toBeNull();
  });
});

describe('上下 2 枚の図から 1 本の階段', () => {
  const st = (o: Partial<Stair>): Stair => ({ id: 's', minX: 0, minY: 0, maxX: 910, maxY: 1000, kind: 'straight', entry: 's', goesUp: true, treadPitch: 230, ...o });
  const fl = (level: number, s: Stair) => ({ level, stairs: [s], rooms: [], walls: [], openings: [], outline: [[P(-5000, -5000), P(9000, -5000), P(9000, 9000), P(-5000, 9000)]] }) as unknown as Floor;
  it('切断線で分かれた直階段は、昇り口から降り口までの 1 本にそろえる', () => {
    const make = () => [fl(1, st({ minY: 1800, maxY: 3200 })), fl(2, st({ minY: 0, maxY: 2000, entry: 'n', goesUp: false }))];
    const a = make();
    expect(joinStraightRuns(a)).toBe(1);
    expect(a.map((f) => [f.stairs[0].minY, f.stairs[0].maxY])).toEqual([[0, 3200], [0, 3200]]);
    no('STRAIGHT_RUN_JOIN');
    expect(joinStraightRuns(make())).toBe(0);
  });
  it('昇り口から降り口までの踏面の枚数を、上下階の重ね位置の検算に使う', () => {
    const wall = (x0: number, y0: number, x1: number, y1: number, i: number) => ({ id: `w${i}`, a: P(x0, y0), b: P(x1, y1), thickness: 120 });
    const house = (level: number, s: Stair) => ({ ...fl(level, s), outline: [[P(0, 0), P(5460, 0), P(5460, 5460), P(0, 5460)]], walls: [wall(0, 0, 5460, 0, 1), wall(5460, 0, 5460, 5460, 2), wall(5460, 5460, 0, 5460, 3), wall(0, 5460, 0, 0, 4)] }) as unknown as Floor;
    const v = () => judgeFloorAlign({ floor: house(1, st({ minY: 1800, maxY: 3200 })) }, { floor: house(2, st({ minY: 0, maxY: 2000, entry: 'n', goesUp: false })) });
    expect(v().current.yes).toContain('climb');
    no('ALIGN_CLIMB');
    expect(v().current.yes).not.toContain('climb');
  });
  it('昇り口と降り口が直角なら、かね折れ', () => {
    // 下の階: 奥（左）の縁に沿って上へ。上の階: 右の辺から降りる 2 列幅
    const make = () => [fl(1, st({ minX: 0, maxX: 910, minY: 900, maxY: 2700 })), fl(2, st({ minX: 0, maxX: 2700, minY: 0, maxY: 2700, kind: 'u', entry: 'e', goesUp: false }))];
    const a = make();
    expect(bendByUpperMouth(a)).toBe(1);
    expect(a.map((f) => f.stairs[0].kind)).toEqual(['l', 'l']);
    no('BEND_BY_MOUTH');
    expect(bendByUpperMouth(make())).toBe(0);
  });
});

describe('点数で読む設備', () => {
  const room = (name: string, type: Room['type'], w: number, h: number): Room => ({ id: 'r', name, type, polygon: [P(0, 0), P(w, 0), P(w, h), P(0, h)], area: (w * h) / 1e6, labelPos: P(w / 2, h / 2) }) as unknown as Room;
  const read = (r: Room, segs: Seg[], arcs: Arc[] = [], items: FurnitureItem[] = []) => readFixtures(segs, arcs, [r], [], items, 1).items.map((i) => i.kind);
  /** 便器: 後ろのタンク 400 × 180 と、前がすぼまる 400 × 520 の鉢（折れ線） */
  const bowl = Array.from({ length: 13 }, (_, i) => P(455 + 190 * Math.cos((Math.PI * i) / 12), 380 + 350 * Math.sin((Math.PI * i) / 12)));
  const toilet = [...box(255, 60, 655, 200), ln(265, 200, 265, 380), ln(645, 200, 645, 380), ...bowl.slice(1).map((p, i) => ln(bowl[i].x, bowl[i].y, p.x, p.y))];
  it('便器', () => {
    const r = () => room('トイレ', 'toilet', 910, 1820);
    expect(read(r(), toilet)).toEqual(['toilet']);
    no('SCORE_TOILET');
    expect(read(r(), toilet)).toEqual([]);
  });
  it('浴槽: 角の丸い 1,600 × 750', () => {
    const [x0, y0, x1, y1, q] = [60, 60, 1660, 810, 120];
    const tub = [ln(x0 + q, y0, x1 - q, y0), ln(x1, y0 + q, x1, y1 - q), ln(x1 - q, y1, x0 + q, y1), ln(x0, y1 - q, x0, y0 + q)];
    const cs = [arc(P(x0 + q, y0 + q), q, Math.PI, 1), arc(P(x1 - q, y0 + q), q, -Math.PI / 2, 1), arc(P(x1 - q, y1 - q), q, 0, 1), arc(P(x0 + q, y1 - q), q, Math.PI / 2, 1)];
    const r = () => room('浴室', 'bath', 1720, 1720);
    expect(read(r(), tub, cs)).toEqual(['bath']);
    no('SCORE_BATH');
    expect(read(r(), tub, cs)).toEqual([]);
  });
  it('洗濯機: 洗面脱衣室の角の、×の入った 640 角', () => {
    const pan = [...box(40, 40, 680, 680), ln(40, 40, 680, 680), ln(40, 680, 680, 40)];
    const r = () => room('脱衣室', 'washroom', 1820, 1820);
    expect(read(r(), pan)).toContain('washer');
    no('SCORE_WASHER');
    expect(read(r(), pan)).not.toContain('washer');
  });
  it('キッチン: 部屋の中ほどの台に、コンロの丸と流し', () => {
    const ring = (x: number, y: number, q: number) => [0, 1, 2, 3].map((i) => arc(P(x, y), q, (i * Math.PI) / 2, 1));
    const segs = [...box(2000, 2000, 4600, 2900), ...box(2300, 2200, 3050, 2650), ...box(2640, 2400, 2700, 2460)];
    const cs = [...ring(4000, 2300, 90), ...ring(4300, 2300, 90), ...ring(4150, 2550, 80)];
    const r = () => room('LDK', 'ldk', 7280, 5460);
    expect(read(r(), segs, cs)).toEqual(['kitchen']);
    no('SCORE_KITCHEN');
    expect(read(r(), segs, cs)).toEqual([]);
  });
  it('洗面台: 台の前の線と、二重の鉢', () => {
    const basin = [...box(40, 40, 940, 560), ...box(240, 120, 740, 460), ...box(290, 160, 690, 420), ...box(470, 270, 510, 310)];
    const r = () => room('洗面室', 'washroom', 1820, 1820);
    expect(read(r(), basin)).toContain('washstand');
    no('SCORE_BASIN');
    expect(read(r(), basin)).not.toContain('washstand');
  });
});

describe('手描き風の線・縮尺・2 枚並んだ図', () => {
  it('揺れた折れ線は、1 本のまっすぐな線に戻す', () => {
    const wavy = Array.from({ length: 6 }, (_, k) => Array.from({ length: 20 }, (_, i) => ln(i * 200, k * 1000 + (i % 2) * 8, (i + 1) * 200, k * 1000 + ((i + 1) % 2) * 8))).flat();
    expect(desketchedPage({ segs: wavy }).segs).toHaveLength(6);
    const straight = Array.from({ length: 6 }, (_, k) => ln(0, k * 1000, 4000, k * 1000));
    const pg = { segs: straight };
    expect(desketchedPage(pg)).toBe(pg);
    no('DESKETCH');
    expect(desketchedPage({ segs: wavy }).segs).toHaveLength(120);
  });
  it('手描き風の黒塗りの壁: 壁の線のすぐ脇の塗りの縁だけを外す。壁から離れた塗りは残す', () => {
    const wavy = Array.from({ length: 6 }, (_, k) => Array.from({ length: 20 }, (_, i) => ln(i * 200, k * 1000 + (i % 2) * 8, (i + 1) * 200, k * 1000 + ((i + 1) % 2) * 8))).flat();
    const edge = (y: number): Seg => ({ ...ln(500, y, 1500, y), source: 'fill' }) as Seg;
    const across: Seg = { ...ln(800, 990, 800, 1050), source: 'fill' } as Seg;
    const fills = () => desketchedPage({ segs: [...wavy, edge(1030), edge(1500), across] }).segs.filter((s) => s.source === 'fill');
    G.__READ = { sketchFills: false };
    expect(fills()).toHaveLength(3);
    G.__READ = { sketchFills: true };
    // 残るのは、線の無い所の塗り（y = 1,500）と、壁の線に直交する縁
    expect(fills().map((s) => Math.round(s.a.y))).toEqual([1500, 990]);
    delete G.__READ;
  });
  it('手描き風の図面: 91〜118mm に散らばった壁の厚みを 1 つの厚みとして読む。普通の図面の読みは変えない', () => {
    const wall = (y: number, d: number) => [ln(0, y, 6000, y, 0.54), ln(0, y + d, 6000, y + d, 0.54)];
    const side = (x: number, d: number) => [ln(x, 0, x, 6000, 0.54), ln(x + d, 0, x + d, 6000, 0.54)];
    const segs = [...wall(0, 105), ...wall(2000, 91), ...wall(4000, 118), ...wall(6000, 105), ...side(0, 105), ...side(6000, 105)];
    const n = (o: object) => {
      const { groups, pieces } = detectWalls(segs, [], o);
      const len = (y: number) => pieces.filter((w) => Math.abs(Math.sin(groups[w.g].theta)) < 0.1 && Math.abs(Math.abs(w.o) - y - 50) < 30).reduce((a, w) => a + w.t1 - w.t0, 0);
      return [0, 2000, 4000, 6000].filter((y) => len(y) > 5000).length;
    };
    expect(n({ wavy: true })).toBe(4);
    expect(n({})).toBe(3);
    G.__READ = { sketchWalls: true };
    const pg = { segs };
    expect(desketchedPage(pg)).toBe(pg);
    delete G.__READ;
  });
  it('読み直して図の数が減っても、階らしい図と室名が減らなければ採る', () => {
    // 図ごとの室名の数。1 つの階が 10 と 2 に分かれていた → 12
    expect(keepsPlans([9, 10, 2], [9, 12])).toBe(true);
    // 2 つの階が 1 つにくっついた・室名を取りこぼした
    expect([keepsPlans([9, 10], [19]), keepsPlans([9, 10, 2], [9, 10])]).toEqual([false, false]);
    no('SOFT_REJOIN');
    expect(keepsPlans([9, 10, 2], [9, 12])).toBe(false);
  });
  it('2 つの階が 1 つにつながった図は、間の寸法の欄で分ける', () => {
    const w = (x0: number, y0: number, x1: number, y1: number) => { const L = Math.hypot(x1 - x0, y1 - y0); return { a: P(x0, y0), b: P(x1, y1), u: P((x1 - x0) / L, (y1 - y0) / L), n: P(-(y1 - y0) / L, (x1 - x0) / L), o: x0 === x1 ? -x0 : y0, t0: x0 === x1 ? y0 : x0, t1: (x0 === x1 ? y0 : x0) + L, d: 120, openings: [] } as unknown as Parameters<typeof splitStackedPlans>[0][number][number]; };
    const plan = (y: number) => [w(0, y, 9000, y), w(0, y + 3000, 9000, y + 3000), w(0, y + 6000, 9000, y + 6000)];
    // 左右の外壁の線が、寸法線とつながって上から下まで通っている
    const g = [...plan(0), ...plan(10000), w(0, 0, 0, 16000), w(9000, 0, 9000, 16000)];
    const names = (y: number) => ['LDK', '洋室', '和室', '玄関'].map((s, i) => text(s, 1000 + i * 2000, y));
    const t = [...names(1500), ...names(4500), ...names(11500), ...names(14500), text('1階平面図', 4000, 6500), text('2階平面図', 4000, 16500), ...[1, 2, 3, 4].map((i) => text('1,820', i * 1500, 8000))];
    const ext = { minX: 0, minY: 0, maxX: 9000, maxY: 16000 } as Parameters<typeof splitStackedPlans>[2];
    expect(splitStackedPlans([g], t, ext)).toHaveLength(2);
    no('SPLIT_STACKED');
    expect(splitStackedPlans([g], t, ext)).toHaveLength(1);
  });
  it('意匠図一式では、室名のあるページの寸法で縮尺を決める', () => {
    type Pg = Parameters<typeof detectScale>[0][number];
    // den 分の 1 の寸法線 n 本
    const dims = (den: number, n: number, names: string[]): Pg => {
      const k = 1 / (PT_TO_MM * den);
      const t = (str: string, x: number, y: number) => ({ str, x, y, cx: x, cy: y, size: 6, angle: 0, width: str.length * 3 });
      return {
        pageIndex: 0, width: 1190, height: 842, curves: [], fills: [],
        segments: Array.from({ length: n }, (_, i) => ({ a: P(20, 20 + i * 14), b: P(20 + (2730 + i * 455) * k, 20 + i * 14), width: 0.1, dashed: false, source: 'stroke', color: '#000000' })),
        texts: [...Array.from({ length: n }, (_, i) => t(String(2730 + i * 455), 20 + ((2730 + i * 455) * k) / 2, 17 + i * 14)), ...names.map((s, i) => t(s, 500 + i * 40, 700))],
      } as unknown as Pg;
    };
    const set = [dims(100, 8, ['LDK', '洋室', '和室', '玄関', '浴室', 'トイレ']), dims(50, 20, [])];
    expect(detectScale(set).denominator).toBe(100);
    no('PLAN_PAGE_SCALE');
    expect(detectScale(set).denominator).toBe(50);
  });
});
