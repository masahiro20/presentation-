// 階段の読み取り: 上下階の図で描かれ方が違う同じ 1 本の階段をそろえる／そろえられないものは「要確認」にする
// どの図も合成（階段室の大きさは木造の半間の割・メーターモジュールのよくある寸法）
import { afterEach, describe, expect, it } from 'vitest';
import { finishTopFloorStairs, inferUTurnBelow, openMarkedStairMouths, reconcileStairs, uTurnFirstLane, widenLowerToUTurn } from '../src/parser/assemble';
import { trimOverlongRuns, type StairRunBox } from '../src/parser/stairs';
import { stairCheck, stairInferenceNotes, stairMouthBlock, stairRangeGap, stairReach, stairRow, stairStatus } from '../src/core/stairCheck';
import { livingCheck } from '../src/parser/livingCheck';
import { buildCheck } from '../src/core/buildCheck';
import { readingScore } from '../src/parser/readingScore';
import type { BuildingModel, Floor, Opening, Room, Stair, Vec2, Wall } from '../src/core/types';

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
  for (const k of ['__NO_UTURN_RECONCILE', '__NO_WRAP_RECT_UNIFY', '__NO_STAIR_PAIR_CHECK', '__NO_TOP_BOTH_MARKS', '__NO_LOFT_STAIR_KEEP', '__NO_UTURN_MARK_LANE', '__NO_NARROW_U_WIDEN', '__NO_UTURN_BELOW_OUTLINE', '__NO_STAIR_SELF_CHECK', '__NO_STAIR_MOUTH_OPEN']) delete g[k];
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
  const hall = (lv: number) => room(`F${lv}-R2`, 'ホール', 'hall', -3000, -1000, 0, 3000);
  const house = () => [floor(1, [], [room('F1-R1', '階段', 'stairs', 0, 0, 2500, 2000), hall(1)]), floor(2, [stair('F2-S1', 150, 1000, 1450, 2000, { entry: 'w', goesUp: false })], [room('F2-R1', '階段', 'stairs', 0, 0, 2500, 2000), hall(2)])];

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
    // 1 間（1,820）の長さしか無い直階段は、昇れない寸法（踏面 140）でもある
    expect(kinds(uPair({ kind: 'straight' }))).toEqual(['dimension:critical', 'shape-mismatch:critical']);
    // 1 間角の折り返しと 1.5 間のコの字: 重なり 67% → 要確認
    expect(kinds(uPair({}, { kind: 'uOpen', minX: -910 }))).toEqual(['range-mismatch:confirm']);
    expect(stairStatus(uPair({}, { kind: 'uOpen', minX: -910 })).state).toBe('confirm');
  });

  it('範囲の重なりが半分に満たないのは重大', () => {
    // 上の階が半間 2 つぶん横へずれている（重なり 33%）
    expect(kinds(uPair({}, { minX: 910, maxX: 2730 }))).toEqual(['range-mismatch:critical']);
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
      floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's' })], [room('F1-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F1-R2', '階段', 'stairs', 6000, 0, 8500, 2000), room('F1-R3', 'ホール', 'hall', -3000, -3000, 12000, 6000)]),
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
      floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'straight', entry: 'e', steps: 9 })]),
      floor(2, [stair('F2-S1', 0, 0, 2730, 1820, { kind: 'u', entry: 'e' })]),
      floor(3, [stair('F3-S1', 0, 0, 2730, 1820, { kind: 'u', entry: 'e', goesUp: false })]),
    );
    // 1 階は直階段・2 階は折り返しでも、形の違いは出さない（2 階の階段は 3 階へ昇る階段の形かもしれない）。範囲の違い（半間 2 つぶん）だけ
    expect(kinds(m).filter((k) => !k.startsWith('dimension'))).toEqual(['range-mismatch:confirm']);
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

// ---- ここから: 上下階の読みをそろえる決まりを、まとめの入口（reconcileStairs・finishTopFloorStairs）から通して確かめる ----

describe('折り返し階段の上下階の読み合わせを reconcileStairs から通す（切り替え __NO_UTURN_RECONCILE で止まる）', () => {
  const twoFlights = () => ({ flights: 2, mixed: false });
  // 階段室 2,000 × 3,000。下の階の図は昇り始めの左の列だけ、上の階の図は 2 列
  const widenHouse = () => [floor(1, [stair('F1-S1', 0, 0, 1000, 2250)]), floor(2, [stair('F2-S1', 0, 0, 2000, 3000, { kind: 'u', entry: 'n', goesUp: false })])];
  // 階段室 2,500 × 2,000。上の階の図は南半分の列だけ（降り口は西）。下の階の図は UP の文字だけ
  const hall = (lv: number) => room(`F${lv}-R2`, 'ホール', 'hall', -3000, -1000, 0, 3000);
  const inferHouse = () => [floor(1, [], [room('F1-R1', '階段', 'stairs', 0, 0, 2500, 2000), hall(1)]), floor(2, [stair('F2-S1', 150, 1000, 1450, 2000, { entry: 'w', goesUp: false })], [room('F2-R1', '階段', 'stairs', 0, 0, 2500, 2000), hall(2)])];
  const upMark = () => ({ up: [{ x: -90, y: 1050 }] });

  it('下の階が 1 列だけ → 上の階の 2 列に合わせて折り返しになる', () => {
    const floors = widenHouse();
    const warnings: string[] = [];
    reconcileStairs(floors, warnings, { flightsOf: twoFlights });
    expect(floors[0].stairs[0]).toMatchObject({ kind: 'u', minX: 0, minY: 0, maxX: 2000, maxY: 3000 });
    expect(warnings.some((w) => /折り返し階段として読みました/.test(w))).toBe(true);
    expect(stairCheck(model(...floors))).toEqual([]);
  });

  it('切り替えを入れると、下の階は直階段のまま（形の食い違いは重大として残る）', () => {
    g.__NO_UTURN_RECONCILE = true;
    const floors = widenHouse();
    reconcileStairs(floors, [], { flightsOf: twoFlights });
    expect(floors[0].stairs[0].kind).toBe('straight');
    expect(stairCheck(model(...floors)).some((x) => x.kind === 'shape-mismatch')).toBe(true);
  });

  it('下の階に階段が読めていない → 上の階の列と UP の文字から、階段室いっぱいの折り返しを両方の階に持たせる', () => {
    const floors = inferHouse();
    const warnings: string[] = [];
    reconcileStairs(floors, warnings, { marksOf: upMark });
    expect(floors[0].stairs.length).toBe(1);
    expect(floors[0].stairs[0]).toMatchObject({ kind: 'u', entry: 'w', goesUp: true, minX: 0, minY: 0, maxX: 2500, maxY: 2000 });
    expect(floors[1].stairs[0]).toMatchObject({ kind: 'u', entry: 'w', goesUp: false });
    expect(stairStatus(model(...floors)).state).toBe('ok');
    // 成立はしているが、図から補って読んだ階段なので、パネルは ✓ ではなく「確認」
    expect(stairInferenceNotes(warnings).length).toBe(1);
    expect(stairRow(model(...floors), warnings)).toMatchObject({ ok: null, needsFix: true });
    expect(stairRow(model(...floors), warnings).detail).toMatch(/確認（図から補って読んだ階段）/);
  });

  it('切り替えを入れると、今までどおり真下に 1 列の直階段を補うだけ', () => {
    g.__NO_UTURN_RECONCILE = true;
    const floors = inferHouse();
    reconcileStairs(floors, [], { marksOf: upMark });
    expect(floors[1].stairs[0].kind).toBe('straight');
    expect(floors[0].stairs.every((st) => st.kind === 'straight')).toBe(true);
  });

  it('階段室が下の階の外形の外（上の階だけの張り出し）なら立てない', () => {
    const floors = inferHouse();
    // 下の階の外形は x = 1,000 から東だけ（階段室の西半分は外）
    floors[0].outline = [rect(1000, -5000, 12000, 12000)];
    inferUTurnBelow(floors, [], upMark);
    expect(floors[0].stairs).toEqual([]);
    g.__NO_UTURN_BELOW_OUTLINE = true;
    const old = inferHouse();
    old[0].outline = [rect(1000, -5000, 12000, 12000)];
    inferUTurnBelow(old, [], upMark);
    expect(old[0].stairs.length).toBe(1);
  });

  it('下の階が「1 列ぶんの幅しか無い折り返し」と読めていても、上の階の 2 列に合わせて広げる', () => {
    const house = () => [floor(1, [stair('F1-S1', 0, 0, 1820, 910, { kind: 'u', entry: 'e' })]), floor(2, [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'e', goesUp: false })])];
    const floors = house();
    widenLowerToUTurn(floors, [], twoFlights);
    expect(box(floors[0].stairs[0])).toEqual([0, 0, 1820, 1820]);
    expect(stairCheck(model(...floors))).toEqual([]);
    g.__NO_NARROW_U_WIDEN = true;
    const old = house();
    widenLowerToUTurn(old, [], twoFlights);
    expect(box(old[0].stairs[0])).toEqual([0, 0, 1820, 910]);
  });
});

describe('最上階の階段に UP と DN の両方が書かれていれば、下からの階段の降り口（finishTopFloorStairs）', () => {
  // 2 階建て。2 階（最上階）に「昇る階段」と読めた階段。1 階のその位置の階段は読めていない
  const house = (lowerRooms: Room[] = [], extra: { lo?: Stair[]; up?: Stair[] } = {}) => [floor(1, extra.lo ?? [], lowerRooms), floor(2, [stair('F2-S1', 0, 0, 2500, 2000, { kind: 'u', entry: 'w' }), ...(extra.up ?? [])])];
  const both = (st: Stair) => (st.id === 'F2-S1' ? { up: 'w' as const, down: 'w' as const } : undefined);

  it('UP と DN の両方 → 降りる階段になる。切り替えで元の「昇る階段」のまま', () => {
    const floors = house();
    finishTopFloorStairs(floors, both, () => undefined);
    expect(floors[1].stairs[0].goesUp).toBe(false);
    g.__NO_TOP_BOTH_MARKS = true;
    const old = house();
    finishTopFloorStairs(old, both, () => undefined);
    expect(old[1].stairs[0].goesUp).toBe(true);
  });

  it('UP だけなら触らない（ロフトへの階段かもしれない）', () => {
    const floors = house();
    finishTopFloorStairs(floors, () => ({ up: 'w' as const, down: null }), () => undefined);
    expect(floors[1].stairs[0].goesUp).toBe(true);
  });

  it('下からの階段がほかに読めていて、下の階のその位置に階段のしるしが無ければ、ロフトへの階段として昇る階段のまま', () => {
    // 1 階と 2 階の別の位置（x = 6,000〜）に、上下でそろった階段がある
    const other = { lo: [stair('F1-S1', 6000, 0, 7820, 1820, { kind: 'u', entry: 's' })], up: [stair('F2-S2', 6000, 0, 7820, 1820, { kind: 'u', entry: 's', goesUp: false })] };
    const loft = house([], other);
    finishTopFloorStairs(loft, both, () => undefined);
    expect(loft[1].stairs[0].goesUp).toBe(true);
    // 下の階のその位置に「階段」の部屋があれば、下からの階段の降り口（2 本目の階段）
    const second = house([room('F1-R1', '階段', 'stairs', 0, 0, 2500, 2000)], other);
    finishTopFloorStairs(second, both, () => undefined);
    expect(second[1].stairs[0].goesUp).toBe(false);
    // 下の階のその位置に UP の文字があるときも同じ
    const marked = house([], other);
    finishTopFloorStairs(marked, both, (f) => (f.level === 1 ? { up: [{ x: -200, y: 500 }] } : undefined));
    expect(marked[1].stairs[0].goesUp).toBe(false);
    // 切り替えで、しるしを見ずに降りる階段にする
    g.__NO_LOFT_STAIR_KEEP = true;
    const old = house([], other);
    finishTopFloorStairs(old, both, () => undefined);
    expect(old[1].stairs[0].goesUp).toBe(false);
  });
});

describe('折り返し階段の昇り始める列を、UP・DN の文字の位置から決める（uTurnFirstLane）', () => {
  // 階段 1,820 × 1,820、昇り口は西。北の列の中心 y = 455、南の列の中心 y = 1,365
  const r = { minX: 0, minY: 0, maxX: 1820, maxY: 1820 };
  it('UP の文字のある列が最初の列。DN の文字のある列は最後の列（最初はその反対）', () => {
    expect(uTurnFirstLane(r, 'w', true, { x: -200, y: 400 }, null)).toBe(455);
    expect(uTurnFirstLane(r, 'w', true, { x: -200, y: 1400 }, null)).toBe(1365);
    expect(uTurnFirstLane(r, 'w', true, null, { x: -200, y: 400 })).toBe(1365);
    expect(uTurnFirstLane(r, 'w', false, null, { x: -200, y: 1400 })).toBe(455);
  });
  it('文字が遠い・中壁の前（真ん中）・両方が同じ列のときは決めない', () => {
    expect(uTurnFirstLane(r, 'w', true, { x: -1200, y: 400 }, null)).toBeNull();
    expect(uTurnFirstLane(r, 'w', true, { x: -200, y: 910 }, null)).toBeNull();
    expect(uTurnFirstLane(r, 'w', true, { x: -200, y: 400 }, { x: -200, y: 500 })).toBeNull();
    // 1 列ぶんの幅しか無い階段は決めない
    expect(uTurnFirstLane({ ...r, maxY: 910 }, 'w', true, { x: -200, y: 400 }, null)).toBeNull();
  });
  it('上下階で回る向きの読みが違えば、下の階の図に合わせて、注意書きを出す（reconcileStairs）', () => {
    const house = () => [floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'w', turn: 'left' })]), floor(2, [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'w', turn: 'right', goesUp: false })])];
    const floors = house();
    const warnings: string[] = [];
    reconcileStairs(floors, warnings);
    expect(floors[1].stairs[0].turn).toBe('left');
    expect(warnings.some((w) => /UP・DN の文字の位置.*合っていません/.test(w))).toBe(true);
    expect(stairCheck(model(...floors))).toEqual([]);
    // 片方の階だけ読めていれば、読めたほうを写す（注意書きなし）
    const half = house();
    delete half[0].stairs[0].turn;
    const w2: string[] = [];
    reconcileStairs(half, w2);
    expect(half[0].stairs[0].turn).toBe('right');
    expect(w2).toEqual([]);
    // 切り替えで、食い違ったまま（成立の確認で重大になる）
    g.__NO_UTURN_MARK_LANE = true;
    const old = house();
    reconcileStairs(old, []);
    expect(old[1].stairs[0].turn).toBe('right');
    expect(stairCheck(model(...old)).map((x) => x.kind)).toEqual(['entry-mismatch']);
  });
});

describe('上下階の範囲の食い違いは、辺ごとのずれで見る（stairRangeGap）', () => {
  it('半間（455）のずれは、重なりがちょうど 75% でも「合っていない」', () => {
    const a = stair('a', 0, 0, 1820, 1820, { kind: 'u', entry: 'w' });
    const b = stair('b', 0, 0, 1365, 1820, { kind: 'u', entry: 'w', goesUp: false });
    const gap = stairRangeGap(a, b);
    expect(gap.iou).toBeCloseTo(0.75, 5);
    expect(gap.maxEdge).toBe(455);
    expect(gap.mismatch).toBe(true);
    const m = model(floor(1, [a]), floor(2, [b]));
    expect(stairCheck(m).map((x) => `${x.kind}:${x.severity}`)).toEqual(['range-mismatch:confirm']);
    // 建築の検証にも出る（重なりの割合だけで見ていたときは、ここが抜けていた）
    expect(buildCheck(m).some((i) => i.kind === 'stair-range-mismatch')).toBe(true);
  });
  it('壁厚ぶんの端数（〜130）は拾わない。折り返した先の列の伸び（overrun）は、伸びた先までで比べる', () => {
    const a = stair('a', 0, 0, 1820, 1820, { kind: 'u', entry: 's' });
    expect(stairRangeGap(a, stair('b', 0, 65, 1820, 1950, { kind: 'u', entry: 's', goesUp: false })).mismatch).toBe(false);
    const over = stair('a', 0, 0, 1820, 1820, { kind: 'u', entry: 's', overrun: 910 });
    const up = stair('b', 0, 0, 1820, 2730, { kind: 'u', entry: 's', goesUp: false });
    expect(stairRangeGap(over, up)).toMatchObject({ maxEdge: 0, mismatch: false });
    // 以前は、伸びを見ずに「重なり 67%」の要確認を出していた
    expect(buildCheck(model(floor(1, [over]), floor(2, [up]))).some((i) => i.kind === 'stair-range-mismatch')).toBe(false);
  });
});

describe('上下階がそろっていても、使えない階段は「読めた」と数えない（1 本ずつの成立）', () => {
  const wall = (id: string, x0: number, y0: number, x1: number, y1: number, exterior = false): Wall => ({ id, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: 130, exterior }) as Wall;
  const open = (wallId: string, t0: number, t1: number): Opening => ({ id: `${wallId}-O1`, wallId, kind: 'open', t0, t1, sill: 0, height: 2000 }) as Opening;
  /** 1 間角の折り返し（昇り口は南。最初の列は東）。南にホール、まわりに居室 */
  const house = (o: { loWalls?: Wall[]; loOpenings?: Opening[]; upWalls?: Wall[]; upRooms?: Room[]; loRooms?: Room[]; lo?: Partial<Stair>; up?: Partial<Stair> } = {}) => {
    const f1 = floor(1, [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's', ...o.lo })], o.loRooms ?? [room('F1-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F1-R2', 'ホール', 'hall', -2000, 1820, 6000, 5000)]);
    const f2 = floor(2, [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 's', goesUp: false, ...o.up })], o.upRooms ?? [room('F2-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F2-R2', 'ホール', 'hall', -2000, 1820, 6000, 5000)]);
    f1.walls = o.loWalls ?? [];
    f1.openings = o.loOpenings ?? [];
    f2.walls = o.upWalls ?? [];
    return model(f1, f2);
  };
  const kinds = (m: BuildingModel) => stairCheck(m).map((x) => `${x.kind}:${x.severity}`);

  it('何も無ければ成立（✓）', () => {
    expect(stairCheck(house())).toEqual([]);
    expect(stairRow(house())).toEqual({ ok: true, detail: '1階 1・2階 1 か所', needsFix: false });
  });

  it('読めた範囲では昇れない寸法（踏面 150 未満）は重大。パネルは ✓ にならず、点数も下がる', () => {
    // 3 階建ての 2 階 → 3 階の階段が、上下階とも奥行 1,365（踊り場＋3 段ぶん）しか読めていない（上下階はそろっている）
    const short = { minY: 455 };
    const m = house({ lo: short, up: short });
    const out = stairCheck(m);
    expect(out.map((x) => `${x.kind}:${x.severity}`)).toEqual(['dimension:critical']);
    expect(out[0].title).toMatch(/昇れない寸法です（踏面 \d+mm/);
    expect(stairStatus(m).state).toBe('broken');
    const row = stairRow(m);
    expect(row.ok).toBe(false);
    expect(row.detail).toMatch(/直してください: 1階の昇る階段は、読めた範囲では昇れない寸法です/);
    const part = (mm: BuildingModel) => readingScore(mm).parts.find((p) => p.id === 'floors')!.got;
    expect(part(house()) - part(m)).toBe(7);
    // 切り替えで、以前の「上下階がそろっていれば ✓」に戻る
    g.__NO_STAIR_SELF_CHECK = true;
    expect(stairCheck(m)).toEqual([]);
  });

  it('昇り口の辺が、戸も開口も無い壁でふさがっていれば重大。開口があれば成立', () => {
    const w = wall('F1-W1', -500, 1820, 2500, 1820);
    expect(kinds(house({ loWalls: [w] }))).toEqual(['mouth-blocked:critical']);
    expect(stairCheck(house({ loWalls: [w] }))[0].title).toMatch(/昇り口（南（下））が、壁に向いています/);
    // 最初の列（東）の前に開口
    expect(kinds(house({ loWalls: [w], loOpenings: [open('F1-W1', 1475, 2255)] }))).toEqual([]);
  });

  it('昇り口が収納に向いているのは、部屋の区切りの読み違いでも起きるので、階段の成立の重大には数えない（住まいの成立の指摘には出る）', () => {
    const m = house({ loRooms: [room('F1-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F1-R2', '土間収納', 'storage', -2000, 1820, 6000, 5000)] });
    expect(stairCheck(m)).toEqual([]);
    expect(stairMouthBlock(m.floors[0], m.floors[0].stairs[0])).toBe('土間収納');
    expect(livingCheck(m).some((i) => /昇り口.*土間収納に向いています/.test(i.title))).toBe(true);
  });

  it('口は開いているのに、昇り始める列（東）の 1 段目の前だけが壁なら重大。半分ほど開いていれば要確認', () => {
    // 東の列（x = 910〜1,820）の前いっぱいの壁
    expect(kinds(house({ loWalls: [wall('F1-W1', 910, 1820, 2500, 1820)] }))).toEqual(['first-step:critical']);
    // 東の列の前の 2/3 だけ壁（開いている幅 約 20cm）→ 重大
    expect(kinds(house({ loWalls: [wall('F1-W1', 1100, 1820, 2500, 1820)] }))).toEqual(['first-step:critical']);
    // 東の列の前の半分ほどが壁（開いている幅 約 40cm）→ 要確認（階段の前の壁の読みすぎ）
    const half = house({ loWalls: [wall('F1-W1', 1300, 1820, 2500, 1820)] });
    expect(kinds(half)).toEqual(['first-step:confirm']);
    expect(stairCheck(half)[0].title).toMatch(/狭くなっています（開いている幅 約40cm）/);
    expect(stairRow(half).ok).toBeNull();
    expect(stairRow(half).detail).toMatch(/要確認: /);
    // 回る向きを逆（最初の列は西）にすれば、東の列の前の壁は問題にならない
    expect(kinds(house({ loWalls: [wall('F1-W1', 910, 1820, 2500, 1820)], lo: { turn: 'right' }, up: { turn: 'right' } }))).toEqual([]);
  });

  it('昇り切った先（上の階）が壁・吹抜なら重大。上下階で形が違うと分かっている階段では重ねて出さない', () => {
    // 昇り切る列は西（x = 0〜910）。上の階のその前に壁
    const blocked = house({ upWalls: [wall('F2-W1', -500, 1820, 910, 1820)] });
    expect(kinds(blocked)).toEqual(['arrival:critical']);
    expect(stairCheck(blocked)[0].title).toMatch(/昇り切った先（2階）が、壁でふさがっています/);
    // 上の階の降り口の前が吹抜
    const overVoid = house({ upRooms: [room('F2-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F2-R3', '吹抜', 'void', -2000, 1820, 910, 5000), room('F2-R2', 'ホール', 'hall', 910, 1820, 6000, 5000)] });
    expect(kinds(overVoid)).toEqual(['arrival:critical']);
    // 建築の検証にも重大として出る
    expect(buildCheck(blocked).filter((i) => i.kind.startsWith('updown-')).map((i) => [i.kind, i.severity])).toEqual([['updown-arrival', 'critical']]);
    // 上の階の降り口が反対の辺（昇り口の食い違い）のときは、根っこの食い違いだけを出す
    const rooted = house({ up: { entry: 'n' }, upWalls: [wall('F2-W1', -500, 1820, 910, 1820)] });
    expect(kinds(rooted).filter((k) => k.startsWith('arrival'))).toEqual([]);
    expect(kinds(rooted)).toContain('entry-mismatch:critical');
  });
});

describe('口の前に UP・DN の文字があるのに壁でふさがった階段の口を開ける（openMarkedStairMouths）', () => {
  const wall = (id: string, x0: number, y0: number, x1: number, y1: number, exterior = false): Wall => ({ id, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: 130, exterior }) as Wall;
  /** 最上階: 1 間角の折り返し（降り口は東）。東の辺に、上下の壁とひと続きの内壁が通っている。DN の文字は北の列の前 */
  const top = (exterior = false) => {
    const f = floor(3, [stair('F3-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'e', turn: 'right', goesUp: false })], [room('F3-R1', '階段', 'stairs', 0, 0, 1820, 1820), room('F3-R2', 'ＤＫ', 'dining', 1820, -2000, 6000, 4000)]);
    f.walls = [wall('F3-W1', 1820, -1000, 1820, 3500, exterior)];
    return f;
  };
  const dn = () => ({ up: [], down: [{ x: 1990, y: 380 }] });

  it('文字のある列の前を開口にして、注意書きを出す', () => {
    const f = top();
    const warnings: string[] = [];
    expect(stairMouthBlock(f, f.stairs[0])).toBe('壁');
    expect(openMarkedStairMouths([f], warnings, dn)).toBe(1);
    expect(f.openings.length).toBe(1);
    // 北の列（y = 0〜910）の前。壁の始点は y = −1,000
    expect(f.openings[0]).toMatchObject({ wallId: 'F3-W1', kind: 'open', t0: 1065, t1: 1845 });
    expect(stairMouthBlock(f, f.stairs[0])).toBeNull();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toMatch(/3階 階段: 降り口の前に DN の文字/);
    // 補って読んだ階段として、パネルは「確認」
    expect(stairInferenceNotes(warnings).length).toBe(1);
  });

  it('文字が無い・外壁・切り替えのときは開けない', () => {
    const none = top();
    expect(openMarkedStairMouths([none], [], () => ({ up: [], down: [] }))).toBe(0);
    const far = top();
    expect(openMarkedStairMouths([far], [], () => ({ up: [], down: [{ x: 3200, y: 380 }] }))).toBe(0);
    const ext = top(true);
    expect(openMarkedStairMouths([ext], [], dn)).toBe(0);
    g.__NO_STAIR_MOUTH_OPEN = true;
    const off = top();
    expect(openMarkedStairMouths([off], [], dn)).toBe(0);
    expect(off.openings).toEqual([]);
  });

  it('開けた先が収納なら、文字は別の階段のもの。元に戻す', () => {
    const f = top();
    f.rooms[1] = room('F3-R2', '納戸', 'storage', 1820, -2000, 6000, 4000);
    expect(openMarkedStairMouths([f], [], dn)).toBe(0);
    expect(f.openings).toEqual([]);
  });
});
