// 読み取りの 13 巡目（チケット 64: 画像から起こした階段の段の線・文字の無いかね折れ・折り返しの中壁・途中の階の平面図）。
// どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildingModel, Floor, ModuleInfo, Room, Stair, Vec2 } from '../src/core/types';
import { stairArrival, stairDrawing, stairLayout } from '../src/core/stairs';
import { joinCornerStairs, splitStackedStairs } from '../src/parser/assemble';
import { cornerDiagonals, exitByUpperFloor, legEnds, reversedStair } from '../src/parser/cornerFlights';
import { findPostGlass } from '../src/parser/postGlass';
import { findStairCores } from '../src/parser/stairCore';
import { cornerFlight, detectStairs } from '../src/parser/stairs';
import { snapStairs } from '../src/parser/module';
import { endCorner } from '../src/parser/stairCorners';
import { mergeNumberedStairs, readNumberedStairs } from '../src/parser/stepNumbers';
import { joinStraightRuns } from '../src/parser/straightRun';
import type { Seg } from '../src/parser/walls';
import { floorPlanSvg } from '../src/drawings/plan';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (x0: number, y0: number, x1: number, y1: number, source: Seg['source'] = 'stroke'): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: source === 'fill' ? 0 : 0.2, dashed: false, source });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const ALL = { minX: -1000, minY: -1000, maxX: 9000, maxY: 9000 };
const st = (minX: number, minY: number, maxX: number, maxY: number, o: Partial<Stair>): Stair => ({ id: 'S', minX, minY, maxX, maxY, kind: 'straight', entry: 'w', goesUp: true, ...o });
const floor = (level: number, stairs: Stair[], rooms: Partial<Room>[] = []): Floor => ({ level, stairs, rooms, walls: [], openings: [], outline: [rect(-1000, -1000, 9000, 9000)], height: 2900, elevation: (level - 1) * 2900, ceilingHeight: 2400 }) as unknown as Floor;
const room = (id: string, type: Room['type'], polygon: Vec2[]): Partial<Room> => ({ id, type, name: id, polygon, area: 5 });
/** x0 から 227 間隔に n 本の縦の段の線（y0〜y1） */
const treads = (n: number, y0 = 0, y1 = 800, x0 = 0) => Array.from({ length: n }, (_, i) => ln(x0 + i * 227, y0, x0 + i * 227, y1));

describe('画像から起こした段の線', () => {
  it('踏板の先の 2 本線は、真ん中の 1 本にそろえる（1 本につぶれた所があっても列が切れない）', () => {
    // 3・6 段目だけ 1 本の太い線（2 本線の外側の位置）
    const segs = Array.from({ length: 9 }, (_, i) => (i === 3 || i === 6 ? [ln(i * 227 + 20, 0, i * 227 + 20, 800)] : [ln(i * 227, 0, i * 227, 800), ln(i * 227 + 40, 0, i * 227 + 40, 800)])).flat();
    const [c] = detectStairs(segs, ALL, true);
    expect(c.treadCount).toBe(9);
    expect(Math.abs((c.runs![0].maxX - c.runs![0].minX) - 8 * 227)).toBeLessThan(10);
    // 線のある図面では触らない
    const width = (cs: ReturnType<typeof detectStairs>) => cs[0]?.runs?.[0]?.minX;
    expect(width(detectStairs(segs, ALL, true))).toBeCloseTo(20, 0);
    no('SCAN_NOSING');
    expect(width(detectStairs(segs, ALL, true))).not.toBeCloseTo(20, 0);
  });
  it('長い 1 本につながった段の線を、両隣の真ん中にあるときだけ段として数える', () => {
    const at = (o: number) => [...treads(4), ln(o, 0, o, 1700), ...treads(4, 0, 800, 5 * 227)];
    expect(detectStairs(at(4 * 227), ALL)[0].treadCount).toBe(9);
    expect(detectStairs(at(4 * 227 + 60), ALL)[0]?.treadCount ?? 0).toBeLessThan(9);
    no('TREAD_LONG_LINE');
    expect(detectStairs(at(4 * 227), ALL)[0]?.treadCount ?? 0).toBeLessThan(9);
  });
  it('壁の塗りの輪郭が段の線の先に続いていても、段の幅にしない', () => {
    const segs = [...treads(9), ln(0, 810, 0, 1500, 'fill'), ln(8 * 227, 810, 8 * 227, 1500, 'fill')];
    expect(detectStairs(segs, ALL)[0].maxY).toBeLessThan(850);
    no('TREAD_FILL_JOIN');
    expect(detectStairs(segs, ALL)[0].maxY).toBeGreaterThan(1400);
  });
});

describe('文字の無いかね折れ', () => {
  // 下の列（縦に進む。x 0〜850）と、右へ進む列（y 0〜850）。角の升は左上
  const V = { minX: 0, minY: 900, maxX: 850, maxY: 1810, orient: 'h' as const, n: 5 };
  const H = { minX: 900, minY: 0, maxX: 1810, maxY: 850, orient: 'v' as const, n: 5 };
  it('直角の 2 列は、文字が無くてもかね折れ。昇り口は渡した決め方で選ぶ', () => {
    expect(cornerFlight([V, H], null)).toBeNull();
    expect(cornerFlight([V, H], null, (a) => a)).toMatchObject({ entry: 's', turn: 'right', flightWidth: 850 });
    expect(cornerFlight([V, H], null, (_a, b) => b)).toMatchObject({ entry: 'e', turn: 'left' });
    no('CORNER_NO_MARK');
    expect(cornerFlight([V, H], null, (a) => a)).toBeNull();
  });
  it('側桁の線が 1 段ぶん先まで伸びていれば、そこまでが列', () => {
    const run = (y: number) => [ln(850, 900, 850, y)];
    expect(legEnds([V, H], ['s', 'e'], run(2037))).toEqual([227, 0]);
    expect(legEnds([V, H], ['s', 'e'], run(2600))).toEqual([0, 0]); // 壁・手すりの長い線
    no('LEG_STRINGER');
    expect(legEnds([V, H], ['s', 'e'], run(2037))).toEqual([0, 0]);
  });
  it('角の升の斜めの線から、回り段の段数を決める', () => {
    expect(cornerDiagonals(V, H, [])).toBe(1);
    expect(cornerDiagonals(V, H, [ln(850, 850, 0, 0)])).toBe(2);
    expect(cornerDiagonals(V, H, [ln(850, 850, 360, 0), ln(850, 850, 0, 360)])).toBe(3);
  });
  it('昇り切る端の先に上の階の床が無く、昇り口の先に床があれば、逆に昇る', () => {
    const lo = () => st(0, 0, 2275, 2275, { kind: 'l', entry: 's', turn: 'right', flightWidth: 850 });
    const up = (south: Room['type'], east: Room['type']) => floor(2, [], [room('a', south, rect(-1000, 2275, 2275, 5000)), room('b', east, rect(2275, -1000, 5000, 2275))]);
    const run = (south: Room['type'], east: Room['type'], unsure = true) => {
      const f = [floor(1, [lo()]), up(south, east)];
      exitByUpperFloor(f, () => unsure);
      return f[0].stairs[0];
    };
    expect(run('hall', 'void')).toMatchObject({ entry: 'e', turn: 'left' });
    expect(run('void', 'hall').entry).toBe('s');
    expect(run('hall', 'hall').entry).toBe('s'); // 決まらなければ変えない
    expect(run('hall', 'void', false).entry).toBe('s'); // 文字・矢印のある階段は変えない
    no('EXIT_BY_UPPER');
    expect(run('hall', 'void').entry).toBe('s');
  });
  it('逆向きにした階段を、もう一度逆向きにすると元に戻る', () => {
    for (const entry of ['n', 's', 'e', 'w'] as const) for (const turn of ['left', 'right'] as const) expect(reversedStair(reversedStair(st(0, 0, 2000, 2000, { kind: 'l', entry, turn })))).toMatchObject({ entry, turn });
  });
});

describe('折り返し階段の中壁（stairCore.ts）', () => {
  // 横向きの中壁 y 850〜956。上下に段の線（227 間隔）
  const steps = (n: number, m: number) => [...treads(n, 0, 850), ...treads(m, 956, 1806)];
  const body = rect(50, 850, 1000, 956);
  const posts = [rect(0, 850, 106, 956), rect(947, 850, 1053, 956)];
  it('壁の色の塗りの両側に段の線が並べば、柱の印までつないだ 1 本の壁', () => {
    const [w, ...rest] = findStairCores(steps(6, 6), [body, ...posts], []);
    expect(rest).toEqual([]);
    expect(w).toMatchObject({ a: { x: 0 }, b: { x: 1053 }, d: 106 });
    // 切断線で片側が 2 本しか無くてもよい。片側だけ（階段の脇の壁）・段の線が無い所は違う
    expect(findStairCores(steps(6, 2), [body, ...posts], [])).toHaveLength(1);
    expect(findStairCores(steps(6, 0), [body], [])).toHaveLength(0);
    expect(findStairCores([], [body], [])).toHaveLength(0);
    // 塗りの無い帯（木目・白抜きの腰壁）は渡ってこないので、壁にならない。もう壁がある所も足さない
    expect(findStairCores(steps(6, 6), [], [])).toHaveLength(0);
    expect(findStairCores(steps(6, 6), [body], [{ a: P(0, 903), b: P(1053, 903), d: 106 }])).toHaveLength(0);
    no('STAIR_CORE_WALL');
    expect(findStairCores(steps(6, 6), [body], [])).toHaveLength(0);
  });
  it('先に壁として読めば、柱の間のガラス壁の決まりには拾われない', () => {
    const lines = [ln(106, 850, 947, 850), ln(106, 956, 947, 956)];
    expect(findPostGlass(lines, [body, ...posts], [])).toHaveLength(1);
    const core = findStairCores([...steps(6, 6), ...lines], [body, ...posts], []);
    expect(findPostGlass(lines, [body, ...posts], core)).toHaveLength(0);
  });
});

describe('3 階建ての、同じ所に重なる階段', () => {
  // 2 階の図は、昇ってくる列（上）と上への列（下）を折り返し 1 つに読む。3 階の図は切断線までの短い直階段
  const floors = (len: number) => [floor(1, [st(0, 0, 3200, 900, { entry: 'e' })]), floor(2, [st(0, 0, 3200, 2275, { kind: 'u', entry: 'w' })]), floor(3, [st(3200 - len, 1365, 3200, 2275, { entry: 'e', goesUp: false })])];
  it('上の階の図の階段が、この階の長さの半分あれば、並んだ別々の階段に分ける', () => {
    const run = (len: number) => {
      const f = floors(len);
      splitStackedStairs(f, [], () => ({ up: 'w' }));
      return f[1].stairs[0].kind;
    };
    expect(run(1820)).toBe('straight');
    expect(run(1400)).toBe('u');
    no('STACKED_HALF');
    expect(run(1820)).toBe('u');
    expect(run(2200)).toBe('straight');
  });
});

describe('途中の階の平面図に、下から昇ってくる階段を描く', () => {
  const U = (o: Partial<Stair> = {}) => st(0, 0, 1820, 2730, { kind: 'u', entry: 's', turn: 'left', ...o });
  it('降りる階段の○は、昇ってきた最初の列ではなく、先の列に付く', () => {
    // 南から昇って左へ折り返す: 最初の列は右（東）、降り始めは左（西）
    expect(stairDrawing(U(), 2900).start.x).toBeGreaterThan(910);
    expect(stairDrawing(U({ goesUp: false }), 2900).start.x).toBeLessThan(910);
    no('DN_LANE');
    expect(stairDrawing(U({ goesUp: false }), 2900).start.x).toBeGreaterThan(910);
  });
  it('同じ階段室の上への階段に隠れる手前まで、着く段から降りる向きに描く', () => {
    const a = stairArrival(U(), 2900, [U()], 2900)!;
    expect(a.start.x).toBeLessThan(910);
    expect(a.start.y).toBeGreaterThan(2300);
    expect(a.label.text).toMatch(/^DN 1\d$/);
    expect(a.lines.every((l) => l.a.x <= 911 && l.b.x <= 911)).toBe(true); // 最初の列（上への階段）には描かない
    expect(a.arrow[0].y).toBeLessThan(a.start.y);
    expect(a.up?.stair.kind).toBe('u');
    // 床の段差の数段は、上の階まで届かないので描かない
    expect(stairArrival(st(5000, 0, 5910, 910, { entry: 'e' }), 2900, [], 2900)).toBeNull();
    // 上への階段が別の所にあれば、昇り口までの全部が見える
    const b = stairArrival(U(), 2900, [st(4000, 0, 4910, 3640, { entry: 'n' })], 2900)!;
    expect(b.up).toBeUndefined();
    expect(b.lines.some((l) => l.a.x > 1700 || l.b.x > 1700)).toBe(true);
  });
  it('回り段の角では、歩行線が前後の列の中心線どうしの角で直角に曲がる', () => {
    const a = stairArrival(st(0, 0, 2275, 2275, { kind: 'l', entry: 'w', turn: 'right', flightWidth: 850, cornerSteps: 2 }), 2900, [], 2900)!;
    const pts = a.walkPath.slice(1).split(' L').map((q) => q.split(' ').map(Number));
    for (let i = 1; i < pts.length; i++) expect(Math.min(Math.abs(pts[i][0] - pts[i - 1][0]), Math.abs(pts[i][1] - pts[i - 1][1]))).toBeLessThan(2);
  });
  it('清書の平面図: 途中の階に DN が出る。降りる階段を持つ階・1 階には足さない', () => {
    const model = (two: Stair[]) => ({ floors: [floor(1, [U()]), floor(2, two), floor(3, [U({ goesUp: false })])], canopies: [] }) as unknown as BuildingModel;
    const dn = (m: BuildingModel, k: number) => (floorPlanSvg(m, m.floors[k], { showFurniture: false }).match(/DN 1\d</g) ?? []).length;
    const m = model([U()]);
    expect([0, 1, 2].map((k) => dn(m, k))).toEqual([0, 1, 1]);
    expect(dn(model([U({ goesUp: false })]), 1)).toBe(1);
    no('PLAN_ARRIVAL');
    expect(dn(m, 1)).toBe(0);
  });
});

describe('階段の範囲を格子へ寄せる', () => {
  const m = { grid: 455, phaseX: 0, phaseY: 0 } as unknown as ModuleInfo;
  const snap = (s: Stair, walls: number[] = []) => {
    const f = floor(1, [s]);
    f.walls = walls.map((y, i) => ({ id: `W${i}`, a: P(-500, y), b: P(4000, y), thickness: 130, exterior: false })) as Floor['walls'];
    snapStairs(f, m);
    return [s.minX, s.minY, s.maxX, s.maxY];
  };
  const U = () => st(0, 60, 1820, 1770, { kind: 'u' }); // 壁の内法で描かれた 1 間の折り返し
  it('両側が同時に内へ寄って縮むときは、図のままか、すぐ外の壁の芯まで', () => {
    const s = st(0, 285, 1820, 1995, { kind: 'u' }); // 格子 455・1820 のほうが近い
    expect(snap({ ...s })).toEqual([0, 285, 1820, 1995]);
    expect(snap(s, [230, 2050])).toEqual([0, 230, 1820, 2050]);
    no('STAIR_SNAP_KEEP');
    expect(snap(st(0, 285, 1820, 1995, { kind: 'u' }))).toEqual([0, 455, 1820, 1820]);
    expect(snap(U())).toEqual([0, 0, 1820, 1820]);
  });
  it('壁の内法で描かれた階段は、これまでどおり壁の芯（格子）まで広がる。片側だけ大きく縮む広い列は、その側だけ図のまま', () => {
    expect(snap(U())).toEqual([0, 0, 1820, 1820]);
    expect(snap(st(60, 0, 1090, 2730, { entry: 's' }))).toEqual([0, 0, 1090, 2730]);
    no('STAIR_SNAP_KEEP');
    expect(snap(st(60, 0, 1090, 2730, { entry: 's' }))).toEqual([0, 0, 910, 2730]);
  });
});

describe('段の番号の、くっついた番号と幅', () => {
  const t = (str: string, x: number, y = 700) => ({ str, x, y });
  const read = (texts: ReturnType<typeof t>[], segs: Seg[]) => readNumberedStairs(texts, segs, () => false)[0];
  it('「14 13」のように 1 つの文字列になった 2 つの番号を分ける', () => {
    const texts = [t('14 13', 0), t('12', 340), t('11', 567), t('10', 794), t('9', 1021)];
    const q = read(texts, treads(6));
    expect(q.last.n).toBe(14);
    expect(q.minX).toBeCloseTo(0, 0);
    no('NUMBER_PAIR');
    expect(read(texts, treads(6)).last.n).toBe(12);
  });
  it('線の読みの幅に隣のホールの線が入っていれば、番号をまたぐ段の線の幅にする', () => {
    const texts = [t('1', 113), t('2', 340), t('3', 567), t('4', 794)];
    const run = () => {
      const s = st(0, -700, 908, 800, { entry: 'w' });
      mergeNumberedStairs([s], [read(texts, treads(5))], 1, { up: [], down: [] }, () => true);
      return [s.minY, s.maxY];
    };
    expect(run()).toEqual([0, 800]);
    no('NUMBER_LANE');
    expect(run()).toEqual([-700, 800]);
  });
});

describe('途中の階から上への、段が数本だけの昇り始め', () => {
  it('1 列の幅しか無い短い「折り返し」は、上の階の図と合わせて昇り切れる長さなら、1 本の直階段', () => {
    const run = (w = 910) => {
      const lo = st(0, 0, 910, w, { kind: 'u', entry: 'w', treadPitch: 227 });
      const up = st(1365, 0, 3185, w, { entry: 'e', goesUp: false, treadPitch: 227 });
      joinStraightRuns([floor(2, [lo]), floor(3, [up])]);
      return [lo.kind, lo.maxX, up.minX];
    };
    expect(run()).toEqual(['straight', 3185, 0]);
    expect(run(1820)[0]).toBe('u'); // 2 列の幅がある折り返しは、そのまま
    no('RUN_JOIN_STUB');
    expect(run()).toEqual(['u', 910, 1365]);
  });
});

describe('端の踊り場から横へ出入りする直階段', () => {
  it('歩行線が縁を越えて UP の文字まで出ていれば、縁に壁（下がり壁）の線があっても、そこが昇り口', () => {
    const lane = Array.from({ length: 5 }, (_, i) => ln(0, i * 227, 800, i * 227));
    const q = { r: { minX: 0, minY: 0, maxX: 800, maxY: 908 }, alongX: false, gapLo: null, gapHi: 850, segs: [...lane, ln(400, 0, 400, 1360), ln(400, 1360, 860, 1360)], numbers: [], wallAt: (p: Vec2) => p.x > 800 && p.x < 900 };
    const mark = [P(1000, 1360)];
    expect(endCorner({ ...q, marks: mark })).toMatchObject({ end: 's', out: 'e', steps: 1 });
    expect(endCorner({ ...q, marks: [] })).toBeNull();
    no('CORNER_THROUGH');
    expect(endCorner({ ...q, marks: mark })).toBeNull();
  });
});

describe('角で曲がる階段の、上の階の図', () => {
  it('下の階で読めた角の段数を写すので、上の階でも角の升で曲がる（まっすぐな階段に戻らない）', () => {
    const run = () => {
      const lo = st(0, 0, 910, 3640, { kind: 'l', entry: 'e', turn: 'right', flightWidth: 805, cornerSteps: 1, treadPitch: 227 });
      const up = st(0, 0, 910, 3640, { entry: 'n', goesUp: false, treadPitch: 227 });
      joinCornerStairs([floor(1, [lo]), floor(2, [up])]);
      return [up.kind, stairLayout(up).pieces.some((q) => q.maxY - q.minY > 700)]; // 角の升（段より大きい 1 枚）
    };
    expect(run()).toEqual(['l', true]);
    no('CORNER_STEPS_UP');
    expect(run()).toEqual(['l', false]);
  });
});
