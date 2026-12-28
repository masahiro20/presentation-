// 読み取りの 14 巡目（チケット 67: 部屋と設備）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, FurnitureItem, Room, Vec2 } from '../src/core/types';
import { buildFloor, cleanRoomName, detectPlans, voidRectangles, type MmText, type PageMm } from '../src/parser/assemble';
import { readFixtures } from '../src/parser/fixtureRead';
import { crossesWall, stepPieces } from '../src/parser/floorEdges';
import { crossBoxes } from '../src/parser/fixtureScore';
import { hallJoinSpans, passLabels } from '../src/parser/hallJoin';
import { dropStairNamePart } from '../src/parser/roomReadingFixes';
import { isShaftName, isSpecialRoomName } from '../src/parser/labels';
import type { RawText } from '../src/parser/pdfExtract';
import { shaftBox } from '../src/parser/shaftBox';
import { mergeTextFragments } from '../src/parser/textMerge';
import type { Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.12, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const box = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg[] => rect(x0, y0, x1, y1).map((a, i, r) => ({ ...ln(0, 0, 0, 0, width), a, b: r[(i + 1) % 4] }));

/** 作り物の階: 壁（芯の線）・線・文字から buildFloor まで */
const O = 6000;
const H = 60;
type W = [number, number, number, number];
const floorOf = (ws: W[], segs0: Seg[], words: [string, number, number][], level = 1): Floor => {
  const segs: Seg[] = segs0.map((s) => ({ ...s, a: P(s.a.x + O, s.a.y + O), b: P(s.b.x + O, s.b.y + O) }));
  const colorFills: { poly: Vec2[]; color: string }[] = [];
  for (const [x0, y0, x1, y1] of ws) {
    const r = rect(O + x0 - H, O + y0 - H, O + x1 + H, O + y1 + H);
    colorFills.push({ poly: r, color: '#808080' });
    r.forEach((a, i) => segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: '#808080' }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' }));
  }
  segs.push(ln(0, 0, 500, 0), ln(29000, 20500, 29700, 20500), ln(29700, 20000, 29700, 21000));
  const t = (str: string, x: number, y: number, size = 220): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
  const page: PageMm = { pageIndex: 0, segs, arcs: [], texts: [...words.map(([s, x, y]) => t(s, x, y)), t(`${level} 階`, 1500, 11500, 398), t('平 面 図', 2950, 11500, 398)], fills: [], masks: [], colorFills };
  return buildFloor(detectPlans([page], [])[0], level, 0, [], undefined, { singleStorey: false });
};
const areaOf = (f: Floor, re: RegExp) => f.rooms.filter((r) => re.test(r.name)).reduce((n, r) => n + r.area, 0);
const FRAME = (w: number, h: number): W[] => [[0, 0, w, 0], [0, h, w, h], [0, 0, 0, h], [w, 0, w, h]];
const names = (f: Floor) => f.rooms.map((r) => r.name).sort();

describe('室名の字', () => {
  const T = (str: string, cx: number, cy = 100, size = 10): RawText => ({ str, cx, cy, size, width: str.length * size, angle: 0 }) as RawText;
  const words = (...t: RawText[]) => mergeTextFragments(t).map((q) => q.str).sort();
  it('隣どうしの部屋の室名が、すき間なく 1 行に並んでいても、つながない', () => {
    const row = () => words(T('洗面脱衣室', 100), T('トイレ', 141));
    expect(row()).toEqual(['トイレ', '洗面脱衣室']);
    expect(words(T('物入', 100), T('物入', 121))).toEqual(['物入', '物入']);
    no('NEIGHBOR_NAMES');
    expect(row()).toEqual(['洗面脱衣室トイレ']);
  });
  it('1 つの室名を分けて描いたもの（洗面＋脱衣室、玄関＋ホール、1 字ずつ）は、今までどおりつなぐ', () => {
    expect(words(T('洗面', 100), T('脱衣室', 126))).toEqual(['洗面脱衣室']);
    expect(words(T('玄関', 100), T('ホール', 126))).toEqual(['玄関ホール']);
    expect(words(T('ト', 100), T('イ', 110), T('レ', 120))).toEqual(['トイレ']);
  });
  it('部屋ではない物・寸法の注記は室名ではない', () => {
    const notes = ['収納ラック', '洗濯パン', '小窓', '階段状の扉', '床下収納', '通路850確保', '有効1100㎜の廊下', '横滑り'];
    for (const n of notes) expect(cleanRoomName(n), n).toBeNull();
    expect(cleanRoomName('タイルデッキ：外構工事')).toBe('タイルデッキ');
    for (const n of ['UB1616', '1620タイプUB', 'LDK 天井高2400', '洋室101', '廊下(有効910)', '土間収納(FL-150)', '階段下収納', '玄関収納']) expect(cleanRoomName(n), n).not.toBeNull();
    no('FITTING_NOTE');
    for (const n of notes) expect(cleanRoomName(n), n).not.toBeNull();
  });
});

describe('1 階の「上部吹抜」', () => {
  const cross = [ln(0, 0, 3640, 3640), ln(0, 3640, 3640, 0)];
  const plan = (str: string) => ({ segs: cross, texts: [{ str, x: 1820, y: 1820, size: 200, angle: 0 }] as MmText[], walls: box(0, 0, 3640, 3640) });
  it('床はある部屋なので、×印の範囲を吹抜の区画にしない。「吹抜」・2 階の図はそのまま', () => {
    expect(voidRectangles(plan('上部吹抜'), 1)).toHaveLength(0);
    expect(voidRectangles(plan('吹抜'), 1)).toHaveLength(1);
    expect(voidRectangles(plan('上部吹抜'), 2)).toHaveLength(1);
    no('UPPER_VOID');
    expect(voidRectangles(plan('上部吹抜'), 1)).toHaveLength(1);
  });
});

it('部屋の中の階段の字は、階段が別に読めていれば部屋の名前に付けない', () => {
  const r = () => [{ id: 'a', name: 'LDK・階段', type: 'ldk', polygon: rect(0, 0, 5000, 5000), area: 25, labelPos: P(1, 1) } as Room];
  const run = (stairs: { minX: number; minY: number; maxX: number; maxY: number }[]) => { const q = r(); dropStairNamePart(q, stairs); return q[0].name; };
  const st = { minX: 100, minY: 100, maxX: 1000, maxY: 3000 };
  expect(run([st])).toBe('LDK');
  expect(run([])).toBe('LDK・階段');
  no('STAIR_NAME_PART');
  expect(run([st])).toBe('LDK・階段');
});

describe('PS・DS の小さな区画', () => {
  const none = () => false;
  it('字のまわりの 4 辺が線で閉じた四角だけ。3 辺・部屋の大きさ・囲みの無い字は違う', () => {
    expect(isShaftName('Ｐ．Ｓ．')).toBe(true);
    expect(isShaftName('PC')).toBe(false);
    // 「用途の分からない部屋」には数えない
    expect(isSpecialRoomName('PS')).toBe(true);
    const b = shaftBox(P(200, 400), box(0, 0, 400, 900), none);
    expect(b).toEqual({ minX: 0, minY: 0, maxX: 400, maxY: 900 });
    expect(shaftBox(P(200, 400), box(0, 0, 400, 900).slice(0, 3), none)).toBeNull();
    expect(shaftBox(P(900, 900), box(0, 0, 1800, 1800), none)).toBeNull();
    // 1 辺は線が無く、壁に付いている
    expect(shaftBox(P(200, 400), box(0, 0, 400, 900).slice(0, 3), (q) => q.x < 0)).not.toBeNull();
  });
  it('ウォークインの隅の縦穴を、部屋から分ける', () => {
    const f = () => floorOf([...FRAME(5460, 3640), [2730, 0, 2730, 3640]], box(60, 60, 500, 1200), [['PS', 280, 600], ['WIC', 1400, 2200], ['洋室', 4100, 1800]]);
    expect(names(f())).toContain('PS');
    const cut = areaOf(f(), /WIC/);
    no('SHAFT');
    expect(names(f())).not.toContain('PS');
    expect(areaOf(f(), /WIC/) - cut).toBeGreaterThan(0.4);
  });
  it('室名の無い区画の「DS」は、その区画の名前。ほかに室名があれば変えない', () => {
    const f = (extra: [string, number, number][]) => names(floorOf([...FRAME(5460, 3640), [1365, 0, 1365, 3640]], [], [['DS', 700, 1800], ['洋室', 3400, 1800], ...extra]));
    expect(f([])).toEqual(['DS', '洋室']);
    expect(f([['納戸', 700, 2600]])).toEqual(['洋室', '納戸'].sort());
    no('SHAFT');
    expect(f([])).not.toContain('DS');
  });
});

describe('通り道の床', () => {
  // 上の無名の床（2）と下のホール（1）の境が、800 の開口。中に見切りの線が 1 本。無名の床には左右に戸が 1 つずつ
  const at = (p: Vec2) => (p.y > 0 ? 1 : p.x < 0 ? 3 : p.x > 1400 ? 4 : 2);
  const hall = { u: P(1, 0), n: P(0, 1), o: 0, d: 120, t0: 0, t1: 1400, openings: [{ t0: 300, t1: 1000, kind: 'open', confidence: 0.5 }] };
  const side = (x: number, kind: string, confidence: number) => ({ u: P(0, 1), n: P(1, 0), o: x, d: 120, t0: -2000, t1: 0, openings: [{ t0: -1500, t1: -750, kind, confidence }] });
  const nameless = (l: number) => l === 2;
  it('戸が 2 つ開く無名の床は、開口に線があってもホールの続き', () => {
    const walls = [hall, side(0, 'door', 0.9), side(1400, 'window', 0.85)] as never[];
    const pass = passLabels(walls, at, nameless, 20);
    expect([...pass]).toEqual([2]);
    const line = [ln(300, 0, 1000, 0)];
    const spans = (p: boolean) => hallJoinSpans(walls, at, (l) => l === 1, (l) => l === 2, line, 20, p);
    expect(spans(true)).toHaveLength(1);
    expect(spans(false)).toHaveLength(0);
    no('PASS_HALL');
    expect(passLabels(walls, at, nameless, 20).size).toBe(0);
  });
  it('戸が 1 つだけの床（収納）は違う', () => {
    expect(passLabels([hall, side(0, 'door', 0.9)] as never[], at, nameless, 20).size).toBe(0);
    expect(passLabels([hall, side(0, 'door', 0.9), side(1400, 'open', 0.5)] as never[], at, nameless, 20).size).toBe(0);
  });
});

describe('×印の四角の洗濯機', () => {
  const dash = (x0: number, y0: number, x1: number, y1: number): Seg[] => [[0, 0.3], [0.35, 0.65], [0.72, 1]].map(([s, t]) => ln(x0 + (x1 - x0) * s, y0 + (y1 - y0) * s, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t));
  const cross = (x: number, y: number, w: number) => [...dash(x, y, x + w, y + w), ...dash(x, y + w, x + w, y)];
  it('切れた対角線 2 本から四角を見つける。片方だけ・点検口の大きさは違う', () => {
    expect(crossBoxes(cross(0, 0, 700))).toHaveLength(1);
    expect(crossBoxes(cross(0, 0, 700).slice(0, 3))).toHaveLength(0);
    expect(crossBoxes(cross(0, 0, 450))).toHaveLength(0);
    no('CROSS_WASHER');
    expect(crossBoxes(cross(0, 0, 700))).toHaveLength(0);
  });
  const room = (id: string, name: string, type: string, x0: number, x1: number): Room => ({ id, name, type, polygon: rect(x0, 0, x1, 1820), area: ((x1 - x0) * 1.82) / 1000, labelPos: P((x0 + x1) / 2, 910) }) as Room;
  const washers = (name: string, type: string, texts: { str: string; x: number; y: number }[] = []) => {
    const rooms = [room('a', name, type, 0, 1820), room('b', '浴室', 'bath', 1820, 3640)];
    const items: FurnitureItem[] = [];
    return readFixtures(cross(60, 60, 700), [], rooms, [{ str: '浴室', x: 2700, y: 900 }, ...texts], items, 1).items.filter((i) => i.kind === 'washer').length;
  };
  it('脱衣室の壁ぎわにあれば洗濯機。室名の無い、浴室の隣の部屋でも同じ', () => {
    expect(washers('脱衣室', 'washroom')).toBe(1);
    expect(washers('室', 'other')).toBe(1);
    expect(washers('洋室', 'bedroom', [{ str: '洋室', x: 900, y: 1200 }])).toBe(0);
    expect(washers('脱衣室', 'washroom', [{ str: '天井点検口', x: 400, y: 400 }])).toBe(0);
  });
});

describe('玄関とホールの境 = 描かれた上がり框', () => {
  // 3.6m × 2.7m の一続きの床。左が玄関、右がホール。右の壁の向こうは LDK
  const ws: W[] = [...FRAME(8000, 6000), [3600, 0, 3600, 2700], [0, 2700, 8000, 2700]];
  const words: [string, number, number][] = [['玄関', 700, 1900], ['ホール', 2900, 1300], ['LDK', 5800, 1300], ['和室', 3000, 4400]];
  /** 折れ線を 90mm 間隔の 2 本で描く */
  const twin = (...p: Vec2[]): Seg[] => p.slice(1).flatMap((b, i) => [ln(p[i].x, p[i].y, b.x, b.y), ln(p[i].x + 90, p[i].y, b.x + 90, b.y)]);
  const area = (f: Floor, n: string) => f.rooms.find((r) => r.name === n)?.area ?? 0;

  it('壁から壁へ渡る 2 本線で分かれる。まっすぐでも、斜めに折れていても同じ', () => {
    const straight = floorOf(ws, twin(P(1500, 60), P(1500, 2640)), words);
    expect(area(straight, '玄関')).toBeCloseTo(1.545 * 2.7, 0);
    expect(area(straight, 'ホール')).toBeCloseTo(2.055 * 2.7, 0);
    const bent = floorOf(ws, twin(P(1000, 60), P(2000, 1200), P(2000, 2640)), words);
    expect(area(bent, '玄関')).toBeGreaterThan(4.0);
    expect(area(bent, '玄関')).toBeLessThan(5.2);
    expect(area(bent, '玄関') + area(bent, 'ホール')).toBeCloseTo(3.6 * 2.7, 0);
  });
  it('ホールの名前が無い玄関も框で分ける。目地が線をまたいで続いていれば、先も土間', () => {
    const ws1: W[] = [...FRAME(8000, 6000), [3600, 0, 3600, 2700], [0, 2700, 8000, 2700]];
    const w1 = words.filter(([n]) => n !== 'ホール');
    const step = twin(P(1500, 60), P(1500, 2640));
    const f = floorOf(ws1, step, w1);
    expect(area(f, '玄関')).toBeCloseTo(1.545 * 2.7, 0);
    const tiles = [300, 600, 900, 1200, 1500, 1800, 2100, 2400].map((y) => ln(60, y, 3540, y));
    expect(area(floorOf(ws1, [...step, ...tiles], w1), '玄関')).toBeGreaterThan(8);
  });
  it('途中で切れた 2 本線（家具・手すり）は境ではない。切り替えで前の動き', () => {
    const part = twin(P(1500, 60), P(1500, 1700));
    const on = names(floorOf(ws, part, words));
    no('STEP_EDGE');
    no('ENTRANCE_FRAME');
    expect(on).toEqual(names(floorOf(ws, part, words)));
    const bent = floorOf(ws, twin(P(1000, 60), P(2000, 1200), P(2000, 2640)), words);
    expect(area(bent, '玄関') > 4.0 && area(bent, '玄関') < 5.2).toBe(false);
  });
  it('床板・目地・ハッチのような繰り返しの線は框の候補にしない', () => {
    const boards = Array.from({ length: 12 }, (_, i) => ln(0, i * 75, 2000, i * 75));
    expect(stepPieces(boards)).toEqual([]);
    const hatch = Array.from({ length: 6 }, (_, i) => [ln(i * 700, 0, i * 700 + 1500, 1500), ln(i * 700 + 70, 0, i * 700 + 1570, 1500)]).flat();
    expect(stepPieces(hatch)).toEqual([]);
    expect(stepPieces([ln(0, 0, 1500, 900), ln(0, 60, 1500, 960)])).toHaveLength(1);
  });
  it('框が突き抜けている弱い開口は壁ではない。端・壁の面で止まる線は違う', () => {
    const w = { u: P(1, 0), n: P(0, 1), o: 0, d: 120 };
    const op = { t0: 0, t1: 2000 };
    expect(crossesWall(w, op, { a: P(1000, -900), b: P(1000, 900) })).toBe(true);
    expect(crossesWall(w, op, { a: P(1000, 60), b: P(1000, 900) })).toBe(false);
    expect(crossesWall(w, op, { a: P(2500, -900), b: P(2500, 900) })).toBe(false);
  });
});
