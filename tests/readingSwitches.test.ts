/** 読み方のスイッチ（既定はすべて切）の部品。図形はすべて作り物 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Opening, Room, Vec2, Wall } from '../src/core/types';
import { polygonArea } from '../src/core/geometry';
import { readingTodo } from '../src/core/readingTodo';
import { readingDoubts } from '../src/core/readingDoubt';
import { joinCueless, joinPolys, recutByLevel, splitPoly } from '../src/parser/floorCues';
import { fitClearWidth, leafRuns } from '../src/parser/leafRuns';
import { closeOpenRooms, growToWalls } from '../src/parser/openSideRoom';
import { readOpeningTags, tagsBeforeArcs } from '../src/parser/openingTags';
import { readingOn } from '../src/parser/readingSwitches';
import { thinPairs } from '../src/parser/thinPartition';
import { checkedWalls, type EvidenceWall } from '../src/parser/wallEvidence';
import { weakSpots } from '../src/parser/weakSpots';
import type { Arc, Seg } from '../src/parser/walls';
import { parseSample } from './pdfNode';

const G = globalThis as { __READ?: Record<string, boolean> };
afterEach(() => { delete G.__READ; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x: number, y: number, w: number, h: number) => [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
const seg = (x0: number, y0: number, x1: number, y1: number, more: Partial<Seg> = {}): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 10, dashed: false, source: 'stroke', ...more });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number, exterior = false): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: 130, exterior }) as Wall;
const room = (id: string, name: string, type: Room['type'], polygon: Vec2[], more: Partial<Room> = {}): Room => ({ id, name, type, polygon, area: Math.abs(polygonArea(polygon)) / 1e6, labelPos: P((polygon[0].x + polygon[2].x) / 2, (polygon[0].y + polygon[2].y) / 2), ...more }) as Room;
const open = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number, more: Partial<Opening> = {}): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, ...more }) as Opening;
const text = (str: string, x: number, y: number) => ({ str, x, y, angle: 0, size: 200 });
const ev = (w: Wall, t0 = 0): EvidenceWall => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const u = P((w.b.x - w.a.x) / L, (w.b.y - w.a.y) / L);
  const n = P(-u.y, u.x);
  const s = w.a.x * u.x + w.a.y * u.y + t0;
  return { a: w.a, b: w.b, u, n, d: w.thickness, t0: s, t1: s + L, o: w.a.x * n.x + w.a.y * n.y, openings: [], joinedA: true, joinedB: true };
};

describe('既定', () => {
  it('本番に出した読み方は入、それ以外は切。指定すれば 1 つずつ切れる', async () => {
    for (const k of ['wallEvidence', 'thinPartition', 'openingTagFirst', 'slidingClearWidth', 'slidingPartition', 'boundaryByFloor', 'openSideRoom', 'solidWalls', 'winderStairs', 'roomNames', 'sectionSheet'] as const) expect(readingOn(k)).toBe(true);
    for (const k of ['weakSpotMarks', 'houseHeights', 'eavesFromPlan'] as const) expect(readingOn(k)).toBe(false);
    G.__READ = { wallEvidence: false };
    expect(readingOn('wallEvidence')).toBe(false);
    delete G.__READ;
    const m = await parseSample('sample_house_A3.pdf');
    expect(m.floors.every((f) => f.weakSpots === undefined)).toBe(true);
    expect(readingTodo(m).sizes).toEqual([]);
  });
  it('旗だけのスイッチを入れても、読みは変わらない', async () => {
    const a = await parseSample('sample_house_A3.pdf');
    G.__READ = { weakSpotMarks: true };
    const b = await parseSample('sample_house_A3.pdf');
    expect(b.floors.every((f) => Array.isArray(f.weakSpots))).toBe(true);
    expect(b.floors.map((f) => ({ ...f, weakSpots: undefined }))).toEqual(a.floors.map((f) => ({ ...f, weakSpots: undefined })));
  });
});

describe('openingTagFirst: 札を弧より強い根拠にする', () => {
  it('窓の名前の付いた札のある開口は、弧があっても窓', () => {
    const f = { walls: [wall('w', 0, 0, 6000, 0, true)], openings: [open('o', 'w', 'door', 1000, 1650)], rooms: [room('r', '洋室', 'bedroom', rect(0, 0, 6000, 4000))] };
    const texts = [text('06011', 1325, -600), text('縦すべり出し窓', 1325, -900)];
    expect(readOpeningTags(texts)[0]).toMatchObject({ width: 600, height: 1170, named: true });
    tagsBeforeArcs(f, texts);
    expect(f.openings[0].kind).toBe('window');
  });
  it('札が無ければ、そのまま', () => {
    const f = { walls: [wall('w', 0, 0, 6000, 0, true)], openings: [open('o', 'w', 'door', 1000, 1650)], rooms: [] };
    tagsBeforeArcs(f, []);
    expect(f.openings[0].kind).toBe('door');
  });
});

describe('slidingClearWidth: 引戸は通れる幅', () => {
  /** 2 本線の板 2 枚を 40mm 重ねて並べる */
  const leaf = (x0: number, x1: number, y: number) => [seg(x0, y, x1, y), seg(x0, y + 30, x1, y + 30)];
  const segs = [...leaf(1000, 1820, 0), ...leaf(1780, 2600, 32)];
  it('板の並びの端から端までに合わせ、戸袋の側は壁に戻す', () => {
    const runs = leafRuns(segs, []);
    expect(runs).toHaveLength(1);
    expect([runs[0].t0, runs[0].t1]).toEqual([1000, 2600]);
    const os = [open('o', 'w', 'sliding', 1000, 3400)];
    expect(fitClearWidth([wall('w', 0, 20, 6000, 20)], os, segs, [])).toBe(1);
    expect([os[0].t0, os[0].t1]).toEqual([1000, 2600]);
  });
  it('離れて並ぶ 2 枚の板は、引戸の並びとみない', () => expect(leafRuns([...leaf(1000, 1820, 0), ...leaf(2400, 3220, 32)], [])).toEqual([]));
});

describe('wallEvidence・thinPartition', () => {
  const outer = [wall('n', 0, 0, 8000, 0), wall('s', 0, 6000, 8000, 6000), wall('w', 0, 0, 0, 6000), wall('e', 8000, 0, 8000, 6000)];
  const fills = [rect(0, -65, 8000, 130), rect(0, 5935, 8000, 130), rect(-65, 0, 130, 6000), rect(7935, 0, 130, 6000)];
  it('塗りのある壁は残る', () => expect(checkedWalls(outer.map((w) => ev(w)), [], fills)).toHaveLength(4));
  const pair = [seg(3000, 2935, 8000, 2935), seg(3000, 3065, 8000, 3065), seg(2935, 65, 2935, 3000), seg(3065, 65, 3065, 3000)];
  it('吹抜の縁の細い 2 本線は拾い、字も吹抜も無い室内の 2 本線は拾わない', () => {
    const near = thinPairs(pair, outer.map((w) => ev(w)), [{ str: '吹抜', x: 5000, y: 1500 }]);
    expect(near.length).toBeGreaterThan(0);
    expect(near[0].kind).toBeNull();
    expect(thinPairs(pair, outer.map((w) => ev(w)), [])).toEqual([]);
  });
  it('「腰壁」の字があれば種類が決まる', () => {
    const got = thinPairs(pair, outer.map((w) => ev(w)), [{ str: '腰壁', x: 5000, y: 3300 }]);
    expect(got.some((g) => g.kind === '腰壁')).toBe(true);
  });
});

describe('boundaryByFloor: 床の手がかりで境を引く', () => {
  it('多角形をつなぐ・切る', () => {
    const u = joinPolys(rect(0, 0, 2000, 3000), rect(2000, 0, 3000, 3000))!;
    expect(Math.abs(polygonArea(u))).toBeCloseTo(15e6, -3);
    const [a, b] = splitPoly(u, [P(1200, 0 + 50), P(1200, 2950)])!;
    expect([a, b].map((p) => Math.round(Math.abs(polygonArea(p)) / 1e4) / 100).sort((x, y) => x - y)).toEqual([3.6, 11.4]);
    expect(joinPolys(rect(0, 0, 1000, 1000), rect(5000, 0, 1000, 1000))).toBeNull();
  });
  it('FL の数字が違う玄関とホールは、框の線で切り直す。框の線が無ければ今の引き方のまま', () => {
    const make = () => [room('e', '玄関', 'entrance', rect(0, 0, 3000, 2000)), room('h', 'ホール', 'hall', rect(3000, 0, 3000, 2000))];
    const texts = [{ str: '玄関', x: 800, y: 700 }, { str: 'FL-150', x: 800, y: 1000 }, { str: 'ホール', x: 4500, y: 700 }, { str: 'FL±0', x: 4500, y: 1000 }];
    const a = make();
    expect(recutByLevel(a, [], [], [seg(1980, 20, 1980, 1980), seg(2020, 20, 2020, 1980)], texts)).toHaveLength(1);
    expect(Math.max(...a[0].polygon.map((p) => p.x))).toBe(2000);
    expect(Math.min(...a[1].polygon.map((p) => p.x))).toBe(2000);
    const b = make();
    expect(recutByLevel(b, [], [], [], texts)).toEqual([]);
    expect(b[0].polygon).toEqual(make()[0].polygon);
  });
  it('名前の無い推定の区画は、壁無しでつながる部屋へ戻す。壁があれば戻さない', () => {
    const make = () => [room('a', 'LDK', 'ldk', rect(0, 0, 5000, 4000)), room('b', '収納', 'storage', rect(5000, 0, 1500, 4000), { inferred: true })];
    const a = make();
    joinCueless(a, [], []);
    expect(a.map((r) => [r.name, r.area])).toEqual([['LDK', 26]]);
    const b = make();
    joinCueless(b, [wall('w', 5000, 0, 5000, 4000)], []);
    expect(b).toHaveLength(2);
  });
});

describe('openSideRoom: 片側が開いた部屋を閉じる', () => {
  const three = [wall('l', 0, 0, 0, 5500), wall('t', 0, 0, 3000, 0), wall('r', 3000, 0, 3000, 5500)];
  it('3 方が壁の車庫は、開いた辺を閉じて 1 部屋', () => {
    const rooms: Room[] = [];
    closeOpenRooms(rooms, three, [{ str: '車庫', x: 1500, y: 2500 }], 1);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].area).toBeGreaterThan(16);
    expect(rooms[0].area).toBeLessThan(17);
  });
  it('2 方しか壁が無ければ部屋にしない', () => {
    const rooms: Room[] = [];
    closeOpenRooms(rooms, three.slice(0, 1), [{ str: '車庫', x: 1500, y: 2500 }], 1);
    expect(rooms).toEqual([]);
  });
  it('壁に届いている部屋は広げない', () => {
    const r = [room('a', '収納', 'storage', rect(0, 0, 3000, 5500))];
    growToWalls(r, [...three, wall('b', 0, 5500, 3000, 5500)]);
    expect(Math.round(r[0].area * 10)).toBe(165);
  });
});

describe('weakSpotMarks: 根拠の弱い所に旗を立てる', () => {
  const walls = [wall('n', 0, 0, 8000, 0, true), wall('m', 4000, 0, 4000, 4000)];
  const rooms = [room('a', '洋室', 'bedroom', rect(0, 0, 4000, 4000)), room('b', 'LDK', 'ldk', rect(4000, 0, 4000, 4000)), room('c', 'ホール', 'hall', rect(4000, 4000, 4000, 2000))];
  const arc: Arc = { p0: P(4000, 1800), p1: P(4442, 1800), p2: P(4800, 1442), p3: P(4800, 1000) };
  const plan = (more: object = {}) => ({ segs: [], arcs: [], texts: [], wallPolys: [rect(0, -65, 8000, 130), rect(3935, 0, 130, 4000)], ...more });
  it('引戸と読んだ所に開き戸の弧があれば旗', () => {
    const openings = [open('o', 'm', 'sliding', 1000, 1800)];
    expect(weakSpots({ walls, openings, rooms }, plan({ arcs: [arc] })).filter((s) => s.rule === 'kind-clash')).toHaveLength(1);
    expect(weakSpots({ walls, openings, rooms }, plan()).filter((s) => s.rule === 'kind-clash')).toHaveLength(0);
  });
  it('壁も線も無い境は「推定」の旗。床の高さの数字が違えば立てない', () => {
    const at = (texts: object[]) => weakSpots({ walls, openings: [], rooms }, plan({ texts })).filter((s) => s.rule === 'bare-border');
    expect(at([]).map((s) => s.reason)).toEqual([expect.stringContaining('LDK')]);
    expect(at([text('FL±0', 6000, 2000), text('FL-150', 6000, 5000)])).toEqual([]);
  });
  it('旗は「確かめたい所」に出て、合っていると確かめたら消える', async () => {
    const m = structuredClone(await parseSample('sample_house_A3.pdf'));
    const n = readingDoubts(m).length;
    const w = m.floors[0].walls[0];
    m.floors[0].weakSpots = [{ rule: 'bare-wall', at: w.a, reason: '線だけです', target: { type: 'wall', id: w.id } }];
    const ds = readingDoubts(m);
    expect(ds).toHaveLength(n + 1);
    const d = ds.find((q) => q.rule === 'bare-wall')!;
    m.confirmed = { ...(m.confirmed ?? {}), [(d as unknown as { key: string }).key]: true } as never;
    expect(readingDoubts(m)).toHaveLength(n);
  });
});
