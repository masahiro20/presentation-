// 階段の読み取り: 上下階の図で描かれ方が違う同じ 1 本の階段をそろえる／そろえられないものは「要確認」にする
// どの図も合成（階段室の大きさは木造の半間の割・メーターモジュールのよくある寸法）
import { afterEach, describe, expect, it } from 'vitest';
import { inferUTurnBelow, reconcileStairs, widenLowerToUTurn } from '../src/parser/assemble';
import { trimOverlongRuns, type StairRunBox } from '../src/parser/stairs';
import { stairCheck, stairReach, stairStatus } from '../src/core/stairCheck';
import { buildCheck } from '../src/core/buildCheck';
import { readingScore } from '../src/parser/readingScore';
import type { BuildingModel, Floor, Room, Stair, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const stair = (id: string, x0: number, y0: number, x1: number, y1: number, o: Partial<Stair> = {}): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'straight', entry: 'n', goesUp: true, ...o }) as Stair;
const room = (id: string, name: string, type: string, x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name, type, polygon: rect(x0, y0, x1, y1), area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const floor = (level: number, stairs: Stair[], rooms: Room[] = []): Floor =>
  ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms, stairs, outline: [rect(-5000, -5000, 12000, 12000)] }) as unknown as Floor;
const model = (...floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: {} }) as unknown as BuildingModel;
const box = (s: Stair) => [s.minX, s.minY, s.maxX, s.maxY];
const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of ['__NO_UTURN_RECONCILE', '__NO_WRAP_RECT_UNIFY', '__NO_STAIR_PAIR_CHECK']) delete g[k];
});

describe('段の線が隣の造作の中まで引かれた列を、ほかの列の幅にそろえて詰める（trimOverlongRuns）', () => {
  // コの字: 左の列（段の線は横）→ 上の列（段の線は縦）→ 右の列（段の線は横。線が右隣の棚の中まで 455 長い）
  const members = (): (StairRunBox & { treadLen: number })[] => [
    { minX: 0, minY: 910, maxX: 910, maxY: 1820, orient: 'h', n: 4, treadLen: 910 },
    { minX: 910, minY: 0, maxX: 1820, maxY: 910, orient: 'v', n: 4, treadLen: 910 },
    { minX: 1820, minY: 910, maxX: 3185, maxY: 1820, orient: 'h', n: 4, treadLen: 1365 },
  ];
  const line = (x: number, y0: number, y1: number) => ({ a: { x, y: y0 }, b: { x, y: y1 }, dashed: false });

  it('ほかの列と同じ幅の位置に、列に沿う線（棚の前面）があれば、そこまで詰める', () => {
    const ms = members();
    expect(trimOverlongRuns(ms, [line(2730, 910, 1820)])).toBe(true);
    expect(ms[2].maxX).toBe(2730);
    expect(ms[2].minX).toBe(1820);
    expect(ms[2].trimmed).toBe('e');
    expect(ms[2].treadLen).toBe(910);
    // ほかの列は動かない
    expect([ms[0].minX, ms[0].maxX, ms[1].minY, ms[1].maxY]).toEqual([0, 910, 0, 910]);
  });

  it('その位置に線が無い・線が短い（列の 7 割に満たない）ときは詰めない', () => {
    const a = members();
    expect(trimOverlongRuns(a, [])).toBe(false);
    expect(a[2].maxX).toBe(3185);
    const b = members();
    expect(trimOverlongRuns(b, [line(2730, 910, 1300)])).toBe(false);
    expect(b[2].maxX).toBe(3185);
  });

  it('列の幅がそろっている階段・1 列だけの階段は触らない', () => {
    const even = members();
    even[2].maxX = 2730;
    even[2].treadLen = 910;
    expect(trimOverlongRuns(even, [line(2275, 910, 1820)])).toBe(false);
    const single = [members()[2]];
    expect(trimOverlongRuns(single, [line(2730, 910, 1820)])).toBe(false);
  });
});

describe('下の階で 1 列しか読めなかった折り返し階段を、2 列とも読めた上の階に合わせる（widenLowerToUTurn）', () => {
  // 階段室 2,000 × 3,000。下の階の図は昇り始めの左の列だけ、上の階の図は 2 列
  const house = (upEntry: Stair['entry'] = 'n') => [floor(1, [stair('F1-S1', 0, 0, 1000, 2250)]), floor(2, [stair('F2-S1', 0, 0, 2000, 3000, { kind: 'u', entry: upEntry, goesUp: false })])];
  const twoFlights = () => ({ flights: 2, mixed: false });

  it('下の階も同じ範囲の折り返しになり、最初の列は下の階で読めた列', () => {
    const floors = house();
    const warnings: string[] = [];
    widenLowerToUTurn(floors, warnings, twoFlights);
    const [lo] = floors[0].stairs;
    const [up] = floors[1].stairs;
    expect(lo.kind).toBe('u');
    expect(box(lo)).toEqual([0, 0, 2000, 3000]);
    expect(lo.entry).toBe('n');
    // 北から昇る人から見て、最初の列（西側）は右手 → 左へ折り返す
    expect(lo.turn).toBe('left');
    expect(up.turn).toBe('left');
    expect(warnings.some((w) => /折り返し階段として読みました/.test(w))).toBe(true);
    expect(stairCheck(model(...floors))).toEqual([]);
  });

  it('最初の列が反対側なら、回る向きも反対', () => {
    const floors = house();
    Object.assign(floors[0].stairs[0], { minX: 1000, maxX: 2000 });
    widenLowerToUTurn(floors, undefined, twoFlights);
    expect(floors[0].stairs[0].turn).toBe('right');
  });

  it('上の階が 1 列しか読めていない・降り口が反対の端のときは決めない（要確認に回る）', () => {
    const one = house();
    widenLowerToUTurn(one, undefined, () => ({ flights: 1, mixed: false }));
    expect(one[0].stairs[0].kind).toBe('straight');
    const opposite = house('s');
    widenLowerToUTurn(opposite, undefined, twoFlights);
    expect(opposite[0].stairs[0].kind).toBe('straight');
    expect(box(opposite[0].stairs[0])).toEqual([0, 0, 1000, 2250]);
    // 形が食い違ったままなので、成立していない（重大）
    expect(stairCheck(model(...opposite)).map((x) => [x.kind, x.severity])).toEqual([['shape-mismatch', 'critical']]);
  });

  it('列が階段室の真ん中にある（片側に寄っていない）ときは別の階段として触らない', () => {
    const floors = house();
    Object.assign(floors[0].stairs[0], { minX: 500, maxX: 1500 });
    widenLowerToUTurn(floors, undefined, twoFlights);
    expect(floors[0].stairs[0].kind).toBe('straight');
  });
});

describe('下の階で読めなかった折り返し階段を、上の階の列と下の階の UP の文字から立てる（inferUTurnBelow）', () => {
  // 階段室 2,500 × 2,000（「階段」の部屋）。上の階の図は南半分の列だけ（降り口は西）。下の階の図は UP の文字だけが西の縁にある
  const house = () => [floor(1, [], [room('F1-R1', '階段', 'stairs', 0, 0, 2500, 2000)]), floor(2, [stair('F2-S1', 150, 1000, 1450, 2000, { entry: 'w', goesUp: false })], [room('F2-R1', '階段', 'stairs', 0, 0, 2500, 2000)])];

  it('UP が上の階の降り口と同じ辺にあれば、階段室いっぱいの折り返しを両方の階に持たせる', () => {
    const floors = house();
    const warnings: string[] = [];
    inferUTurnBelow(floors, warnings, () => ({ up: [{ x: -90, y: 1050 }] }));
    const [lo] = floors[0].stairs;
    const [up] = floors[1].stairs;
    expect(lo).toMatchObject({ kind: 'u', entry: 'w', goesUp: true });
    expect(up).toMatchObject({ kind: 'u', entry: 'w', goesUp: false });
    expect(box(lo)).toEqual([0, 0, 2500, 2000]);
    expect(box(up)).toEqual([0, 0, 2500, 2000]);
    // 最初の列は、上の階の列（南）の反対 = 北側。西から昇る人の左手 → 右へ折り返す
    expect(lo.turn).toBe('right');
    expect(up.turn).toBe('right');
    expect(warnings.length).toBe(1);
    expect(stairCheck(model(...floors))).toEqual([]);
  });

  it('UP の文字が無い・反対の辺にあるときは何もしない（今までどおり、真下に直階段を補う）', () => {
    for (const up of [[], [{ x: 2600, y: 1050 }]]) {
      const floors = house();
      inferUTurnBelow(floors, undefined, () => ({ up }));
      expect(floors[0].stairs).toEqual([]);
      expect(floors[1].stairs[0].kind).toBe('straight');
    }
  });

  it('階段室が 1 列ぶんの幅しか無い・踊り場の奥行が無いときは立てない', () => {
    const narrow = house();
    narrow[0].rooms = [room('F1-R1', '階段', 'stairs', 0, 900, 2500, 2000)];
    narrow[1].rooms = [];
    inferUTurnBelow(narrow, undefined, () => ({ up: [{ x: -90, y: 1500 }] }));
    expect(narrow[0].stairs).toEqual([]);
    const short = house();
    short[0].rooms = [room('F1-R1', '階段', 'stairs', 0, 0, 1700, 2000)];
    short[1].rooms = [];
    inferUTurnBelow(short, undefined, () => ({ up: [{ x: -90, y: 1050 }] }));
    expect(short[0].stairs).toEqual([]);
  });
});

describe('上下階ともコの字と読めた階段の範囲をそろえる（reconcileStairs）', () => {
  const wrap = (id: string, y1: number, goesUp: boolean) => stair(id, 0, 0, 2730, y1, { kind: 'uOpen', entry: 's', turn: 'right', midRun: 910, cornerSteps: 2, goesUp });
  it('昇り口の縁が片方の階で 1 段ぶん短く読めたら、広いほうにそろえる', () => {
    const floors = [floor(1, [wrap('F1-S1', 1591, true)]), floor(2, [wrap('F2-S1', 1820, false)])];
    reconcileStairs(floors);
    expect(box(floors[0].stairs[0])).toEqual([0, 0, 2730, 1820]);
    expect(box(floors[1].stairs[0])).toEqual([0, 0, 2730, 1820]);
  });
  it('切り替え（__NO_WRAP_RECT_UNIFY）で元の動きに戻る', () => {
    g.__NO_WRAP_RECT_UNIFY = true;
    const floors = [floor(1, [wrap('F1-S1', 1591, true)]), floor(2, [wrap('F2-S1', 1820, false)])];
    reconcileStairs(floors);
    expect(floors[0].stairs[0].maxY).toBe(1591);
  });
});

describe('上下階をつなぐ 1 本の階段として成立しているか（stairCheck）', () => {
  const uPair = (lo: Partial<Stair> = {}, up: Partial<Stair> = {}) =>
    model(floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's', ...lo })]), floor(2, [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's', goesUp: false, ...up })]));
  const kinds = (m: BuildingModel) => stairCheck(m).map((x) => `${x.kind}:${x.severity}`);

  it('範囲・形・昇り口がそろっていれば何も出さない', () => {
    expect(stairCheck(uPair())).toEqual([]);
    expect(stairStatus(uPair()).state).toBe('ok');
    // 直階段の昇り口は比べない（上の階の entry の持ち方が 2 通りある）
    for (const entry of ['n', 's'] as const) {
      const straight = model(floor(1, [stair('F1-S1', 0, 0, 910, 3185, { entry: 's' })]), floor(2, [stair('F2-S1', 0, 0, 910, 3185, { entry, goesUp: false })]));
      expect(stairCheck(straight)).toEqual([]);
    }
    // 平屋は見ない
    expect(stairCheck(model(floor(1, [])))).toEqual([]);
  });

  it('折り返した先の列が昇り口の側へ伸びる階段（overrun）は、伸びた先までを範囲として比べる', () => {
    const m = uPair({ overrun: 910 }, { maxY: 2730 });
    expect(stairReach(m.floors[0].stairs[0]).maxY).toBe(2730);
    expect(stairCheck(m)).toEqual([]);
  });

  it('昇り口が上下階で逆・回る向きが逆は重大', () => {
    expect(kinds(uPair({}, { entry: 'n' }))).toEqual(['entry-mismatch:critical']);
    expect(kinds(uPair({ turn: 'left' }, { turn: 'right' }))).toEqual(['entry-mismatch:critical']);
  });

  it('形が違う（下は直階段・上は折り返し）は重大。折り返しとコの字は同じ仲間として範囲で見る', () => {
    expect(kinds(uPair({ kind: 'straight' }))).toEqual(['shape-mismatch:critical']);
    // 1 間角の折り返しと 1.5 間のコの字: 重なり 67% → 要確認
    expect(kinds(uPair({}, { kind: 'uOpen', minX: -910 }))).toEqual(['range-mismatch:confirm']);
    expect(stairStatus(uPair({}, { kind: 'uOpen', minX: -910 })).state).toBe('confirm');
  });

  it('範囲の重なりが半分に満たないのは重大', () => {
    expect(kinds(uPair({ minY: 910 }, { minX: -910 }))).toEqual(['range-mismatch:critical']);
  });

  it('上の階があるのに昇る階段が無い・昇った先に降り口が無い・降りる階段の下に階段が無い', () => {
    expect(kinds(model(floor(1, []), floor(2, [])))).toEqual(['no-up:critical']);
    expect(kinds(model(floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u' })]), floor(2, [])))).toEqual(['no-mate:critical']);
    const farAway = model(floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u' })]), floor(2, [stair('F2-S1', 5000, 0, 6820, 1820, { kind: 'u', goesUp: false })]));
    expect(kinds(farAway).sort()).toEqual(['no-below:critical', 'no-mate:critical']);
  });

  it('「階段」の部屋に階段が 1 本も無いのは重大（ほかの階段が読めていても ✓ にしない）', () => {
    // 1 階に 2 つの階段室。片方は階段が読めていない
    const m = model(
      floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's' })], [room('F1-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F1-R2', '階段', 'stairs', 6000, 0, 8500, 2000)]),
      floor(2, [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's', goesUp: false })]),
    );
    const out = stairCheck(m);
    expect(out.map((x) => x.kind)).toEqual(['room-empty']);
    expect(out[0]).toMatchObject({ severity: 'critical', level: 1 });
    expect(out[0].rect).toEqual({ minX: 6000, minY: 0, maxX: 8500, maxY: 2000 });
    expect(stairStatus(m).state).toBe('broken');
  });

  it('3 階建ての中間の階で 1 本が上下を兼ねるときは、形は比べず範囲だけ見る', () => {
    const m = model(
      floor(1, [stair('F1-S1', 0, 910, 1820, 1820, { kind: 'u', entry: 'e' })]),
      floor(2, [stair('F2-S1', 0, 0, 2730, 1820, { kind: 'u', entry: 'e' })]),
      floor(3, [stair('F3-S1', 0, 0, 2730, 1820, { kind: 'u', entry: 'e', goesUp: false })]),
    );
    expect(kinds(m)).toEqual(['range-mismatch:critical']);
  });

  it('切り替え（__NO_STAIR_PAIR_CHECK）で確認なしに戻る', () => {
    g.__NO_STAIR_PAIR_CHECK = true;
    expect(stairCheck(uPair({ kind: 'straight' }))).toEqual([]);
  });
});

describe('成立していない階段は、建築の検証（重大）と読み取りの点数に出る', () => {
  const pair = (lo: Partial<Stair> = {}) =>
    model(
      floor(1, [stair('F1-S1', 0, 0, 1820, 2730, { kind: 'u', entry: 's', steps: 14, ...lo })], [room('F1-R1', 'ＬＤＫ', 'ldk', 2000, 0, 9000, 6000), room('F1-R2', '玄関', 'entrance', 0, 3000, 2000, 6000), room('F1-R3', 'ホール', 'hall', 0, 0, 2000, 3000)]),
      floor(2, [stair('F2-S1', 0, 0, 1820, 2730, { kind: 'u', entry: 's', goesUp: false })], [room('F2-R1', '洋室', 'bedroom', 2000, 0, 9000, 6000), room('F2-R2', 'ホール', 'hall', 0, 0, 2000, 6000)]),
    );
  const updown = (m: BuildingModel) => buildCheck(m).filter((i) => i.kind.startsWith('updown-'));

  it('そろっていれば建築の検証に出ない。形が違えば重大（寸法の自動修正の対象 stair- にはしない）', () => {
    expect(updown(pair())).toEqual([]);
    const bad = updown(pair({ kind: 'straight' }));
    expect(bad.map((i) => [i.kind, i.severity, i.target.id])).toEqual([['updown-shape-mismatch', 'critical', 'F1-S1']]);
    expect(buildCheck(pair({ kind: 'straight' })).some((i) => i.kind.startsWith('stair-') && /形が違/.test(i.title))).toBe(false);
  });

  it('読み取りの点数（上下階）が下がり、「まず直す」に出る', () => {
    const floorsPart = (m: BuildingModel) => readingScore(m).parts.find((p) => p.id === 'floors')!;
    const ok = floorsPart(pair());
    const ng = floorsPart(pair({ kind: 'straight' }));
    expect(ok.got - ng.got).toBe(7);
    expect(ng.note).toMatch(/形が違って読めています/);
    expect(readingScore(pair({ kind: 'straight' })).fixes.some((f) => /形が違って読めています/.test(f.title) && f.lost === 7)).toBe(true);
    // 範囲が少し違うだけ（要確認）は −3
    const near = pair();
    near.floors[1].stairs[0].maxY = 4095;
    expect(ok.got - floorsPart(near).got).toBe(3);
  });
});
