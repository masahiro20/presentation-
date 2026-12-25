// 読み取りの 10 巡目（チケット 62: 部屋の区切りと設備）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, FurnitureItem, Room, Vec2 } from '../src/core/types';
import { buildFloor, cleanRoomName, detectPlans, voidRectangles, type MmText, type PageMm } from '../src/parser/assemble';
import { areDiagonalsOf, crossInWalls, dashDiagonals, innerCross } from '../src/parser/dashDiagonals';
import { readFixtures } from '../src/parser/fixtureRead';
import { chainBits, hallJoinSpans } from '../src/parser/hallJoin';
import { classifyRoomName } from '../src/parser/labels';
import { openGarageFronts } from '../src/parser/openGarage';
import type { RawText } from '../src/parser/pdfExtract';
import { findPostGlass } from '../src/parser/postGlass';
import { loosePenalty, markCut } from '../src/parser/splitChoice';
import { dropOverprint, mergeTwoLineNames } from '../src/parser/textMerge';
import type { Seg } from '../src/parser/walls';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, width = 0.12, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const box = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg[] => rect(x0, y0, x1, y1).map((a, i, r) => ({ ...ln(0, 0, 0, 0, width), a, b: r[(i + 1) % 4] }));
const near = (v: number, w: number, t = 40) => Math.abs(v - w) < t;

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

describe('区切り線の選び方', () => {
  it('どの壁の続きでもない線は後回し', () => {
    expect(loosePenalty(120)).toBeGreaterThan(0);
    expect(loosePenalty(900)).toBe(0);
    no('SPLIT_ALIGN');
    expect(loosePenalty(120)).toBe(0);
  });
  it('通り口の印の真ん中を横切る線を、両側の壁まで延ばす', () => {
    const wall = (p: Vec2) => p.y < 0 || p.y > 900;
    const c = markCut({ a: P(1000, 400), b: P(1500, 400) }, wall, 20)!;
    expect(near(c.a.x, 1250)).toBe(true);
    expect(near(Math.abs(c.b.y - c.a.y), 920)).toBe(true);
    expect(markCut({ a: P(1000, 400), b: P(1500, 700) }, wall, 20)).toBeNull(); // 斜めの線は印ではない
    expect(markCut({ a: P(1000, 400), b: P(1500, 400) }, (p) => p.y < 0, 20)).toBeNull(); // 片側に壁が無い
    no('SPLIT_MARK');
    expect(markCut({ a: P(1000, 400), b: P(1500, 400) }, wall, 20)).toBeNull();
  });
});

describe('吹抜の×印', () => {
  const dash = (a: Vec2, b: Vec2): Seg[] => {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const at = (t: number) => P(a.x + ((b.x - a.x) * t) / L, a.y + ((b.y - a.y) * t) / L);
    return Array.from({ length: Math.floor(L / 150) }, (_, i) => { const [p, q] = [at(i * 150), at(i * 150 + 100)]; return ln(p.x, p.y, q.x, q.y); });
  };
  it('短い破線の並びを 1 本の対角線につなぐ', () => {
    const d = dashDiagonals([...dash(P(0, 0), P(3600, 2700)), ...dash(P(0, 2700), P(3600, 0))]);
    expect(d).toHaveLength(2);
    expect(areDiagonalsOf(d[0], d[1], { minX: 0, minY: 0, maxX: 3600, maxY: 2700 })).toBe(true);
    no('VOID_DASH');
    expect(dashDiagonals(dash(P(0, 0), P(3600, 2700)))).toHaveLength(0);
  });
  it('片方が両側へ延びた×印は、短い方の長方形。まわりの壁に合わない×印は採らない', () => {
    expect(innerCross(ln(0, 0, 2000, 1500), ln(-1000, 2250, 3000, -750))).toEqual({ minX: 0, maxX: 2000, minY: 0, maxY: 1500 });
    expect(innerCross(ln(0, 0, 2000, 1500), ln(0, 1500, 2000, 0))).toBeNull();
    const walls = box(0, 0, 3600, 2700);
    expect(crossInWalls(ln(200, 150, 3400, 2550), ln(200, 2550, 3400, 150), walls)).toEqual({ minX: 0, maxX: 3600, minY: 0, maxY: 2700 });
    expect(crossInWalls(ln(200, 150, 1400, 1050), ln(200, 1050, 1400, 150), walls)).toBeNull();
  });
  it('画像の図面の 2 階は、字の読めない×印も吹抜。1 階・線の図面では採らない', () => {
    const plan = { traced: true, segs: [ln(0, 0, 3600, 2700), ln(0, 2700, 3600, 0)], texts: [] as MmText[], walls: box(0, 0, 3600, 2700) };
    expect(voidRectangles(plan, 2)).toHaveLength(1);
    expect(voidRectangles(plan, 1)).toHaveLength(0);
    expect(voidRectangles({ ...plan, traced: false }, 2)).toHaveLength(0);
    no('SCAN_VOID');
    expect(voidRectangles(plan, 2)).toHaveLength(0);
  });
});

describe('室名の字', () => {
  const T = (str: string, cx: number, cy: number, size = 10): RawText => ({ str, cx, cy, size, width: str.length * size, angle: 0 }) as RawText;
  it('2 行に分けた室名は 1 つ。離れた 2 つの室名はそのまま', () => {
    expect(mergeTwoLineNames([T('ファミリー', 100, 100), T('クローゼット', 100, 113)]).map((t) => t.str)).toEqual(['ファミリークローゼット']);
    expect(mergeTwoLineNames([T('玄関', 100, 100), T('ホール', 100, 170)])).toHaveLength(2);
    no('TWO_LINE_NAME');
    expect(mergeTwoLineNames([T('ファミリー', 100, 100), T('クローゼット', 100, 113)])).toHaveLength(2);
  });
  it('重ね描きの同じ字は 1 つ', () => {
    expect(dropOverprint([T('寝室', 100, 100), T('寝室', 100.3, 100), T('寝室', 300, 100)])).toHaveLength(2);
    no('TEXT_DEDUPE');
    expect(dropOverprint([T('寝室', 100, 100), T('寝室', 100.3, 100)])).toHaveLength(2);
  });
  it('番号の付いた略号', () => {
    expect(classifyRoomName('UB②')).toBe('bath');
    no('NAME_SUFFIX');
    expect(classifyRoomName('UB②')).toBeNull();
  });
  it('仕上げ・設備の品名は室名ではない。室名の括弧（帖数・天井高・番号）は今までどおり', () => {
    const notes = ['ﾄｲﾚ用ﾌﾛｱ(石目柄/大建)', 'ｼｽﾃﾑｷｯﾁﾝ(ﾀｶﾗ)', '壁面収納(Dinos)', '収納(W2,700/ﾀｶﾗ)', 'テラス戸'];
    for (const n of notes) expect(cleanRoomName(n), n).toBeNull();
    for (const n of ['収納(布団)', '洋室（6帖）', 'LDK(CH 2,400)', 'トイレ', '壁付収納庫', '主寝室(2)']) expect(cleanRoomName(n), n).not.toBeNull();
    no('PRODUCT_NAME');
    for (const n of notes) expect(cleanRoomName(n), n).not.toBeNull();
  });
});

describe('続きの床', () => {
  it('通り芯の一点鎖線は、床に描いた区切りではない。破線（同じ長さ）・1 本の線は区切り', () => {
    const chain = [0, 1, 2].flatMap((i) => [{ t0: i * 480, t1: i * 480 + 320, o: 0 }, { t0: i * 480 + 375, t1: i * 480 + 425, o: 0 }]);
    expect(chainBits(chain)).toHaveLength(6);
    expect(chainBits(Array.from({ length: 8 }, (_, i) => ({ t0: i * 150, t1: i * 150 + 100, o: 0 })))).toHaveLength(0);
    expect(chainBits([{ t0: 0, t1: 900, o: 0 }])).toHaveLength(0);
    const w = { u: P(1, 0), n: P(0, 1), o: 0, d: 120, t0: 0, t1: 1400, openings: [{ t0: 0, t1: 1400, kind: 'open', confidence: 0.5 }] };
    const spans = () => hallJoinSpans([w as never], (p) => (p.y > 0 ? 1 : 2), (l) => l === 1, (l) => l === 2, chain.map((c) => ln(c.t0, 0, c.t1, 0)), 20);
    expect(spans()).toHaveLength(1);
    no('HALL_CHAIN_LINE');
    expect(spans()).not.toHaveLength(1);
  });
  // 左の部屋は、両脇と真ん中の袖壁で上下に分かれる。間口には通り芯の一点鎖線だけが通る。室名と帖数の字は上下別々の側
  const wic = (label: string) => {
    const chain: Seg[] = [];
    for (let x = 60; x + 320 < 2670; x += 425) chain.push(ln(x, 1820, x + 320, 1820, 0.06), ln(x + 350, 1820, x + 400, 1820, 0.06));
    // 通り口の印を付ける描き方の図面（印の無い切れ目は、建具なしの開口）
    for (let i = 0; i < 4; i++) for (const [a, b, c, d] of [[-250, 0, 250, 0], [-250, 0, -160, 45], [250, 0, 160, -45]]) chain.push(ln(5460 + a, 500 + i * 800 + b, 5460 + c, 500 + i * 800 + d, 0.2));
    return floorOf([...FRAME(5460, 3640), [2730, 0, 2730, 3640], [0, 1820, 300, 1820], [2430, 1820, 2730, 1820], [1365, 900, 1365, 1820]], chain, [['WIC', 700, 1600], [label, 700, 1950], ['洋室', 4100, 1800]]);
  };
  it('図面の広さに合えば、袖壁の先の床もその部屋', () => {
    // 床をつないだ記録で見る（この形は、後の「帖数に合わせて 1 室に戻す」でも最後は同じ広さになる）
    const joined = (label: string) => {
      G.__roomTrace = [];
      const f = wic(label);
      const t = (G.__roomTrace as string[]).some((q) => q.includes('広さに合うよう'));
      delete G.__roomTrace;
      return { t, area: areaOf(f, /WIC/) };
    };
    expect(joined('（6.1帖）').t).toBe(true);
    expect(joined('（6.1帖）').area).toBeGreaterThan(8.5);
    expect(joined('（4帖）').t).toBe(false);
    no('AREA_SPAN_JOIN');
    expect(joined('（6.1帖）').t).toBe(false);
  });
});

describe('壁と間口', () => {
  it('壁のわずかな切れ目で、室名の無い区画とつながらない', () => {
    // 真ん中の壁に 200 の切れ目。右の区画には室名が無い
    // （この単純な形は決まりを切っても分かれる。切ったときの違いは練習図面で確かめた: チケット 62）
    const f = () => areaOf(floorOf([...FRAME(7280, 3640), [3640, 0, 3640, 1500], [3640, 1820, 3640, 3640]], [], [['寝室', 1800, 1800]]), /^寝室$/);
    expect(near(f(), 13.2, 0.6)).toBe(true);
  });
  const posts = [rect(-60, -60, 60, 60), rect(2670, -60, 2790, 60)];
  it('柱と柱の間の平行線はガラスの壁。線が 1 本だけ・柱が無い所は壁にしない', () => {
    const glass = [ln(60, -20, 2670, -20), ln(60, 20, 2670, 20)];
    expect(findPostGlass(glass, posts, [])).toHaveLength(1);
    expect(findPostGlass(glass.slice(1), posts, [])).toHaveLength(0);
    expect(findPostGlass(glass, [], [])).toHaveLength(0);
    no('POST_GLASS');
    expect(findPostGlass(glass, posts, [])).toHaveLength(0);
  });
  it('柱と壁の端の間の、壁の面の外を滑る引戸 1 枚。戸の厚みでない線の組は戸ではない', () => {
    const wall = { a: P(1000, 0), b: P(3000, 0), d: 120 };
    const leaf = (d: number) => [ln(20, 70, 960, 70), ln(20, 70 + d, 960, 70 + d)];
    const run = findPostGlass(leaf(35), posts.slice(0, 1), [wall]);
    expect(run).toHaveLength(1);
    expect(Math.abs(run[0].a.y)).toBeLessThan(5);
    expect(findPostGlass(leaf(90), posts.slice(0, 1), [wall])).toHaveLength(0);
    no('POST_PANEL');
    expect(findPostGlass(leaf(35), posts.slice(0, 1), [wall])).toHaveLength(0);
  });
  it('前面が開いた車庫: 平行な 2 枚の壁の端がそろい、間に線が通っている所', () => {
    const walls = [{ a: P(0, 0), b: P(5000, 0), d: 120 }, { a: P(0, 3000), b: P(5000, 3000), d: 120 }];
    const eaves = [ln(0, 60, 0, 2940)];
    const got = openGarageFronts([P(2500, 1500)], eaves, walls);
    expect(got).toHaveLength(1);
    expect(near(got[0].a.x, 60) && near(got[0].b.x, 60)).toBe(true);
    expect(openGarageFronts([P(2500, 1500)], [], walls)).toHaveLength(0);
    expect(openGarageFronts([P(2500, 4500)], eaves, walls)).toHaveLength(0); // 字が 2 枚の壁の外
    no('OPEN_GARAGE');
    expect(openGarageFronts([P(2500, 1500)], eaves, walls)).toHaveLength(0);
  });
  it('前面が開いた車庫は部屋になり、図面に無いシャッターを足さない', () => {
    const f = () => floorOf([[0, 0, 9100, 0], [0, 3640, 9100, 3640], [9100, 0, 9100, 3640], [5460, 0, 5460, 3640]], [ln(0, 60, 0, 3580)], [['車庫', 2700, 1800], ['洋室', 7300, 1800]]);
    expect(areaOf(f(), /車庫/)).toBeGreaterThan(17);
    expect(f().openings.filter((o) => o.kind === 'shutter')).toHaveLength(0);
    no('OPEN_GARAGE');
    expect(areaOf(f(), /車庫/) < 17 || f().openings.some((o) => o.kind === 'shutter')).toBe(true);
  });
  it('「※中庭の…」の注記だけがある区画は中庭', () => {
    const f = (note: string) => floorOf([...FRAME(9100, 3640), [3640, 0, 3640, 3640], [7280, 0, 7280, 3640]], [], [['LDK', 1800, 1800], [note, 5400, 1800], ['洋室', 8200, 1800]]);
    expect(f('※中庭の照明を検討').rooms.some((r) => r.name === '中庭')).toBe(true);
    expect(f('※北側の中庭照明へ').rooms.some((r) => r.name === '中庭')).toBe(false);
    no('COURT_NOTE');
    expect(f('※中庭の照明を検討').rooms.some((r) => r.name === '中庭')).toBe(false);
  });
});

describe('設備', () => {
  const room = (name: string, type: Room['type'], w: number, h: number): Room => ({ id: 'r', name, type, polygon: rect(0, 0, w, h), area: (w * h) / 1e6, labelPos: P(w / 2, h / 2) }) as unknown as Room;
  const read = (r: Room, segs: Seg[], items: FurnitureItem[] = [], texts: { str: string; x: number; y: number }[] = []) => readFixtures(segs, [], [r], texts, items, 1, undefined, false, (s) => classifyRoomName(s) != null).items.map((i) => i.kind);
  const cross = (x: number, y: number, s: number): Seg[] => [...box(x, y, x + s, y + s), ln(x, y, x + s, y + s), ln(x, y + s, x + s, y)];
  it('点検口（二重の枠）を洗濯機にしない', () => {
    const w: FurnitureItem = { id: 'w', kind: 'washer', x: 900, y: 600, rot: 0, roomId: 'r' } as FurnitureItem;
    const hatch = [...cross(650, 650, 500), ...box(600, 600, 1200, 1200)];
    const r = () => room('脱衣室', 'washroom', 1820, 1820);
    expect(read(r(), hatch, [w])).toEqual([]);
    no('HATCH_BOX');
    expect(read(r(), hatch, [w])).toEqual(['washer']);
  });
  it('室名の字が無い 1 坪の区画に「1616」と浴槽の四角 → 浴室。室名の字があれば変えない', () => {
    const tub = [...box(60, 60, 1660, 810), ...box(130, 130, 1590, 740)];
    const r = room('室', 'other', 1720, 1720);
    expect(read(r, tub, [], [{ str: '1616', x: 860, y: 1300 }])).toContain('bath');
    expect(r.type).toBe('bath');
    const named = room('書斎', 'study', 1720, 1720);
    read(named, tub, [], [{ str: '書斎', x: 860, y: 1300 }]);
    expect(named.type).toBe('study');
    no('UNNAMED_WET');
    const q = room('室', 'other', 1720, 1720);
    read(q, tub, [], [{ str: '1616', x: 860, y: 1300 }]);
    expect(q.type).toBe('other');
  });
  it('同じ楕円が 3 つ並ぶ置物を洗面ボウルにしない。2 つ並びはボウル', () => {
    const oval = (cx: number, cy: number, rx: number, ry: number) => {
      const p = Array.from({ length: 33 }, (_, i) => P(cx + rx * Math.cos((i * Math.PI) / 16), cy + ry * Math.sin((i * Math.PI) / 16)));
      return p.slice(1).map((q, i) => ({ p0: p[i], p1: p[i], p2: q, p3: q }));
    };
    const top = [ln(0, 600, 2600, 600)];
    const n = (k: number) => readFixtures(top, [500, 1200, 1900].slice(0, k).flatMap((x) => oval(x, 290, 230, 170)), [room('ホール', 'hall', 2600, 1800)], [], [], 1, undefined, false).items.filter((i) => i.kind === 'washstand').length;
    expect(n(2)).toBeGreaterThan(0);
    expect(n(3)).toBe(0);
    no('OVAL_ROW');
    expect(n(3)).toBeGreaterThan(0);
  });
});
