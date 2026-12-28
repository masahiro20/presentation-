// 3D で立てる階段の計画: 上下の階の組がそろっていない読み取り・段が納まらない読み取りからも、成り立つ 1 本の階段を決める
// （合成データ。図面の読み取りは書き換えず、どう決めたかを社内向けの知らせに出す）
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lowerStairFromUpper, planStairs, stairDims, stairFeasible, stairOverRooms, wallsUnderStair } from '../src/core/stairPlan';
import { buildCheck } from '../src/core/buildCheck';
import { autoFixModel } from '../src/core/autoFix';
import { stairFootprint, stairLayout } from '../src/core/stairs';
import { MeshBuilder, verticalClip } from '../src/scene/meshBuilder';
import type { BuildingModel, Floor, Room, Stair, Wall } from '../src/core/types';

const stair = (id: string, x0: number, y0: number, x1: number, y1: number, o: Partial<Stair> = {}): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'straight', entry: 's', goesUp: true, ...o }) as Stair;
const ROOM_NAME: Record<string, string> = { stairs: '階段', void: '吹抜', ldk: 'LDK', storage: '納戸', toilet: 'トイレ', hall: 'ホール' };
const room = (id: string, type: string, x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name: ROOM_NAME[type] ?? '洋室', type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const floor = (level: number, o: Partial<Floor> = {}): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline: [], ...o }) as Floor;
const model = (...floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: {} }) as unknown as BuildingModel;
const RISE = 2900;
const rectOf = (s: Stair) => [s.minX, s.minY, s.maxX, s.maxY];
/** 最上段（上がり切る 1 つ手前の段）の中心。昇る向きが上下でそろっているかを見るのに使う */
const topTread = (s: Stair) => {
  const lay = stairLayout(s, stairDims(s, RISE).steps);
  const p = lay.pieces.reduce((a, b) => (b.i > a.i ? b : a));
  return { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 };
};

describe('上下の組がそろっている階段', () => {
  it('読み取りどおりに 1 本立て、知らせは出さない', () => {
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 3185, { steps: 14 })] }), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' })] }));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    expect(plan.stairs[0]).toMatchObject({ level: 1, sourceLevel: 1, reshaped: false, steps: 14 });
    expect(rectOf(plan.stairs[0].stair)).toEqual([0, 0, 910, 3185]);
    expect(plan.notes).toEqual([]);
    expect(buildCheck(m).filter((i) => i.kind.startsWith('3d-stair-'))).toEqual([]);
  });

  it('計画はモデルを書き換えない', () => {
    const m = model(floor(1), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 1000, { goesUp: false, entry: 'n' })], rooms: [room('R1', 'stairs', 0, 0, 1820, 1820)] }));
    const before = JSON.stringify(m);
    planStairs(m);
    buildCheck(m);
    expect(JSON.stringify(m)).toBe(before);
  });
});

describe('上の階の図にしか無い階段', () => {
  it('降りる階段（直階段）は、下の階から昇る階段として立てる（昇り口は降り口の反対の端）', () => {
    const m = model(floor(1), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' })] }));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    const p = plan.stairs[0];
    expect(p.level).toBe(1);
    expect(p.sourceLevel).toBe(2);
    expect(p.stair.goesUp).toBe(true);
    expect(p.stair.entry).toBe('s');
    expect(rectOf(p.stair)).toEqual([0, 0, 910, 3185]);
    // 上がり切る所は、上の階の降り口（北）の側
    expect(topTread(p.stair).y).toBeLessThan(600);
    expect(plan.notes.map((n) => n.code)).toEqual(['from-upper']);
  });

  it('最上階の「昇る階段」（上の階が無い）は、その階へ届く階段がほかに無ければ、下の階から上がってくる階段として立てる', () => {
    const m = model(floor(1), floor(2, { stairs: [stair('F2-S1', 0, 0, 1820, 2730, { kind: 'u', entry: 's', goesUp: true })] }));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    expect(plan.stairs[0]).toMatchObject({ level: 1, sourceLevel: 2 });
    expect(plan.stairs[0].stair.kind).toBe('u');
    expect(plan.notes.some((n) => n.code === 'from-upper')).toBe(true);
  });

  it('社内向けに「要確認」で知らせる。読み取りの重大な警告・自動修正の対象は増やさない', () => {
    const m = model(floor(1), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' })] }));
    const is = buildCheck(m).filter((i) => i.kind.startsWith('3d-stair-'));
    expect(is).toHaveLength(1);
    expect(is[0]).toMatchObject({ kind: '3d-stair-from-upper', severity: 'confirm', level: 2, target: { type: 'stair', id: 'F2-S1' } });
    expect(is[0].title).toMatch(/2階の図の階段から立てています/);
    expect(is.every((i) => !i.kind.startsWith('stair-'))).toBe(true);
    // 切り替え: 知らせを出さない（以前の動き）
    (globalThis as { __NO_STAIR_PLAN_NOTICE?: boolean }).__NO_STAIR_PLAN_NOTICE = true;
    try {
      expect(buildCheck(m).filter((i) => i.kind.startsWith('3d-stair-'))).toEqual([]);
    } finally {
      delete (globalThis as { __NO_STAIR_PLAN_NOTICE?: boolean }).__NO_STAIR_PLAN_NOTICE;
    }
  });
});

describe('行き先の階の無い階段を読み替えるのは、根拠があるときだけ', () => {
  // 主階段（西。上下でそろう）のある 2 階建て
  const main1 = stair('F1-S1', 0, 0, 910, 3185);
  const main2 = stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' });
  const mainRooms = (lv: number) => [room(`S${lv}`, 'stairs', 0, 0, 910, 3185)];
  const withFlag = <T>(flag: string, fn: () => T): T => {
    const g = globalThis as unknown as Record<string, boolean | undefined>;
    g[flag] = true;
    try {
      return fn();
    } finally {
      delete g[flag];
    }
  };

  it('ロフト・屋上へ昇る固定階段（最上階の「昇る階段」。真下は部屋）は、下の階に立てない。知らせる', () => {
    // 2 階の子ども室からロフトへ昇る階段。1 階の真下は LDK で、階段の区画は無い
    const mk = () =>
      model(
        floor(1, { stairs: [main1], rooms: [...mainRooms(1), room('L', 'ldk', 910, 0, 8000, 6000)] }),
        floor(2, { stairs: [main2, stair('F2-S2', 6000, 1000, 6910, 4185)], rooms: [...mainRooms(2), room('K', 'kids', 4000, 0, 8000, 6000)] }),
      );
    const plan = planStairs(mk());
    expect(plan.stairs.map((p) => p.source.id)).toEqual(['F1-S1']);
    expect(plan.notes.map((n) => `${n.code}:${n.stairId}:${n.sourceLevel}`)).toEqual(['not-built:F2-S2:2']);
    expect(plan.notes[0].title).toMatch(/2階の「昇る階段」: 3D には立てていません/);
    expect(plan.notes[0].reason).toMatch(/ロフト・屋上へ昇る階段なら、このままで構いません/);
    const i = buildCheck(mk()).find((x) => x.kind === '3d-stair-not-built')!;
    expect(i).toMatchObject({ severity: 'confirm', level: 2, target: { id: 'F2-S2' } });
    // 以前の動き（根拠なしで下から立てる）: 1 階の LDK の中に 2 本目が立っていた
    const old = withFlag('__NO_STAIR_FLIP_EVIDENCE', () => planStairs(mk()));
    expect(old.stairs.map((p) => p.source.id)).toEqual(['F1-S1', 'F2-S2']);
  });

  it('真下が階段の区画なら、下の階から上がってくる階段として立てる（主階段がほかにあっても）', () => {
    const m = model(
      floor(1, { stairs: [main1], rooms: [...mainRooms(1), room('S1b', 'stairs', 6000, 1000, 6910, 4185)] }),
      floor(2, { stairs: [main2, stair('F2-S2', 6000, 1000, 6910, 4185)], rooms: mainRooms(2) }),
    );
    const plan = planStairs(m);
    expect(plan.stairs.map((p) => `${p.level}:${p.source.id}`)).toEqual(['1:F1-S1', '1:F2-S2']);
    expect(plan.notes.map((n) => n.code)).toEqual(['from-upper']);
  });

  it('ほかに階段が無く、候補が 2 本あるときは、範囲の広い 1 本だけを立てる', () => {
    const m = model(floor(1), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 3185), stair('F2-S2', 6000, 1000, 6700, 3000)] }));
    const plan = planStairs(m);
    expect(plan.stairs.map((p) => p.source.id)).toEqual(['F2-S1']);
    expect(plan.notes.map((n) => `${n.code}:${n.stairId}`).sort()).toEqual(['from-upper:F2-S1', 'not-built:F2-S2']);
  });

  it('最下階の「降りる階段」: ほかに階段が無ければ、昇る階段として立てる', () => {
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 3185, { goesUp: false })] }), floor(2));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    expect(plan.stairs[0].stair.goesUp).toBe(true);
    expect(plan.notes.map((n) => n.code)).toEqual(['direction']);
  });

  it('最下階の「降りる階段」: 主階段がほかにあり、真上に階段・区画が無ければ立てない（床下・半地下へ降りる階段のことがある）', () => {
    const down = stair('F1-S2', 6000, 1000, 6910, 4185, { goesUp: false });
    const m = model(floor(1, { stairs: [main1, down], rooms: mainRooms(1) }), floor(2, { stairs: [main2], rooms: [...mainRooms(2), room('B', 'bedroom', 4000, 0, 8000, 6000)] }));
    const plan = planStairs(m);
    expect(plan.stairs.map((p) => p.source.id)).toEqual(['F1-S1']);
    expect(plan.notes.map((n) => `${n.code}:${n.stairId}:${n.sourceLevel}`)).toEqual(['not-built:F1-S2:1']);
    expect(plan.notes[0].title).toMatch(/1階の「降りる階段」: 3D には立てていません/);
    // 真上が吹抜（階段の開口）なら、昇る階段として立てる
    const m2 = model(floor(1, { stairs: [main1, down], rooms: mainRooms(1) }), floor(2, { stairs: [main2], rooms: [...mainRooms(2), room('V', 'void', 6000, 1000, 6910, 4185)] }));
    const plan2 = planStairs(m2);
    expect(plan2.stairs.map((p) => p.source.id)).toEqual(['F1-S1', 'F1-S2']);
    expect(plan2.notes.map((n) => n.code)).toEqual(['direction']);
  });

  it('「3D に階段を立てていません」は、要確認の先頭に並ぶ（取り込み画面は先頭の数件だけを出す）', () => {
    // 主階段は幅 700（1 階の要確認が出る）。立てていない階段は 2 階
    const m = model(
      floor(1, { stairs: [stair('F1-S1', 0, 0, 700, 3185)], rooms: [room('L', 'ldk', 910, 0, 8000, 6000)] }),
      floor(2, { stairs: [stair('F2-S1', 0, 0, 700, 3185, { goesUp: false, entry: 'n' }), stair('F2-S2', 6000, 1000, 6910, 4185)] }),
    );
    const confirms = buildCheck(m).filter((i) => i.severity === 'confirm');
    expect(confirms.length).toBeGreaterThan(1);
    expect(confirms.some((i) => i.level === 1)).toBe(true);
    expect(confirms[0].kind).toBe('3d-stair-not-built');
  });
});

describe('降りる階段を昇る階段に直す（lowerStairFromUpper）', () => {
  it('折り返しは昇り口・曲がる向きをそのまま持つ', () => {
    const u = stair('U', 0, 0, 1820, 2730, { kind: 'u', entry: 'w', turn: 'right', goesUp: false });
    expect(lowerStairFromUpper(u)).toMatchObject({ kind: 'u', entry: 'w', turn: 'right', goesUp: true });
  });

  it('かね折れは、降りていった先の辺が昇り口になり、曲がる向きが逆になる（上下で同じ所を占める）', () => {
    for (const entry of ['n', 's', 'e', 'w'] as const)
      for (const turn of ['left', 'right'] as const) {
        const up = stair('U', 0, 0, 1820, 2730, { kind: 'l', entry, turn, goesUp: false, flightWidth: 910 });
        const lo = lowerStairFromUpper(up);
        expect(lo.turn).toBe(turn === 'left' ? 'right' : 'left');
        const key = (s: Stair) =>
          stairFootprint(s)
            .map((r) => [r.minX, r.minY, r.maxX, r.maxY].map(Math.round).join(','))
            .sort()
            .join(' ');
        expect(key(lo)).toBe(key(up));
        // 下の階から昇った最上段は、上の階の降り口の辺にある
        const t = topTread(lo);
        const d = { n: t.y - up.minY, s: up.maxY - t.y, w: t.x - up.minX, e: up.maxX - t.x }[entry];
        expect(d).toBeLessThan(700);
      }
  });
});

describe('段が納まらない読み取り（踏面 150 未満のはしご）', () => {
  it('読み取りのままでは成り立たない', () => {
    expect(stairFeasible(stair('S', 0, 0, 910, 1000), RISE)).toBe(false);
    expect(stairFeasible(stair('S', 0, 0, 910, 3185), RISE)).toBe(true);
  });

  it('図面から読んだ段数で踏面が取れないだけなら、同じ範囲のまま段数を割り直す', () => {
    // 910×2400 に 18 段 → 踏面 141（成り立たない）。階高から決めた段数なら踏面 180 以上
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 2400, { steps: 18 })] }), floor(2));
    expect(stairFeasible(m.floors[0].stairs[0], RISE)).toBe(false);
    const plan = planStairs(m);
    const p = plan.stairs[0];
    expect(rectOf(p.stair)).toEqual([0, 0, 910, 2400]);
    expect(p.stair.kind).toBe('straight');
    expect(p.steps).toBeLessThan(18);
    expect(p.tread).toBeGreaterThanOrEqual(180);
    expect(p.riser).toBeLessThanOrEqual(230);
    expect(plan.notes[0]).toMatchObject({ code: 'reshaped' });
    expect(plan.notes[0].reason).toMatch(/段数を階高から \d+ 段に割り直して/);
    // 読み取り（モデル）の段数はそのまま
    expect(m.floors[0].stairs[0].steps).toBe(18);
  });

  it('階段室の区画が 2 列ぶんあれば、区画いっぱいの折り返し階段に直して立てる', () => {
    // 1 階の図は昇り始めの 1 列（西の帯の手前 1m）だけが読めている。階段室は 1820 角
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 820, 910, 1820, { entry: 's' })], rooms: [room('R1', 'stairs', 0, 0, 1820, 1820)] }), floor(2));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    const p = plan.stairs[0];
    expect(p.reshaped).toBe(true);
    expect(p.stair.kind).toBe('u');
    expect(rectOf(p.stair)).toEqual([0, 0, 1820, 1820]);
    expect(p.stair.entry).toBe('s');
    expect(p.tread).toBeGreaterThanOrEqual(150);
    expect(p.riser).toBeLessThanOrEqual(230);
    // 読めていた列（西の帯）が、昇り始めの列になる
    const first = stairLayout(p.stair, p.steps).pieces.find((q) => q.i === 1)!;
    expect((first.minX + first.maxX) / 2).toBeLessThan(910);
    expect(plan.notes.map((n) => n.code)).toEqual(['reshaped']);
    expect(plan.notes[0].title).toMatch(/成り立つ形に直して立てています/);
  });

  it('折り返しと読めているのに 1 列ぶんしか無い読みは、読めていた列から昇る折り返し階段にする（隣の部屋の側から昇らせない）', () => {
    // 階段の区画は L 字（外接は 1820 角。欠けた角は、階段の下のトイレ）。読めているのは南の列（y 910〜1820）で、昇り口は東
    const stairsRoom = { ...room('R1', 'stairs', 0, 0, 1820, 1820), polygon: [{ x: 0, y: 0 }, { x: 1365, y: 0 }, { x: 1365, y: 910 }, { x: 1820, y: 910 }, { x: 1820, y: 1820 }, { x: 0, y: 1820 }] } as Room;
    const m = model(
      floor(1, { stairs: [stair('F1-S1', 0, 910, 1820, 1820, { kind: 'u', entry: 'e' })], rooms: [stairsRoom, room('R2', 'toilet', 1365, 0, 3185, 910)] }),
      floor(2, { elevation: 500 + 2580 }),
    );
    const p = planStairs(m).stairs[0];
    expect(p.reshaped).toBe(true);
    expect(p.stair.kind).toBe('u');
    expect(rectOf(p.stair)).toEqual([0, 0, 1820, 1820]);
    expect(p.stair.entry).toBe('e');
    const pieces = stairLayout(p.stair, p.steps).pieces;
    // 昇り始めの段は、読めていた列（南）の、昇り口（東）の端
    const first = pieces.find((q) => q.i === 1)!;
    expect((first.minY + first.maxY) / 2).toBeGreaterThan(910);
    expect((first.minX + first.maxX) / 2).toBeGreaterThan(1365);
    // 低い段（床から 1.9m 未満）は、どれもトイレに入らない。上を渡るのは、上がり切る手前の高い段だけ
    for (const q of pieces) {
      const inToilet = (q.minX + q.maxX) / 2 > 1365 && (q.minY + q.maxY) / 2 < 910;
      if (inToilet) expect(q.i * p.riser).toBeGreaterThanOrEqual(1900);
    }
    // 高い段が上を渡るトイレの角（3D は、そこに下がり天井を張る）
    const over = stairOverRooms(p, m.floors[0], 2580);
    expect(over).toHaveLength(1);
    expect(over[0].room.id).toBe('R2');
    expect(over[0].rect).toEqual({ minX: 1365, minY: 0, maxX: 1820, maxY: 910 });
    expect(over[0].lowMm).toBeGreaterThanOrEqual(1900);
  });

  it('読み取りどおりに立てた階段・LDK の上を渡る段には、下がり天井を張らない', () => {
    const crossing = { id: 'W1', a: { x: 455, y: 100 }, b: { x: 455, y: 900 }, thickness: 130, exterior: false } as Wall;
    const asRead = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 1820, 2730, { kind: 'u', entry: 's' })], rooms: [room('T', 'toilet', 0, 0, 1820, 910)], walls: [crossing] }), floor(2));
    const p1 = planStairs(asRead).stairs[0];
    expect(p1.reshaped).toBe(false);
    expect(stairOverRooms(p1, asRead.floors[0], RISE)).toEqual([]);
    // 読み取りどおりの階段は、範囲の中の壁も読み取りどおり（止めない）
    expect(wallsUnderStair(p1, asRead.floors[0], RISE).size).toBe(0);
    // 直した階段の高い段が LDK の角の上を渡る（見せる階段）
    const stairsRoom = { ...room('R1', 'stairs', 0, 0, 1820, 1820), polygon: [{ x: 0, y: 0 }, { x: 1365, y: 0 }, { x: 1365, y: 910 }, { x: 1820, y: 910 }, { x: 1820, y: 1820 }, { x: 0, y: 1820 }] } as Room;
    const overLdk = model(floor(1, { stairs: [stair('F1-S1', 0, 910, 1820, 1820, { kind: 'u', entry: 'e' })], rooms: [stairsRoom, room('L', 'ldk', 1365, 0, 3185, 910)] }), floor(2, { elevation: 500 + 2580 }));
    const p2 = planStairs(overLdk).stairs[0];
    expect(p2.reshaped).toBe(true);
    expect(stairOverRooms(p2, overLdk.floors[0], 2580)).toEqual([]);
  });

  it('直した形の低い段・踊り場が隣の部屋に入り込むときは、その形を採らない', () => {
    // 上の階の階段の区画は 1820 角だが、下の階では東の半分がトイレ。折り返すと、2 つ目の列の低い段がトイレの中に来る
    const mk = () =>
      model(
        floor(1, { stairs: [stair('F1-S1', 0, 820, 910, 1820, { entry: 's' })], rooms: [room('H', 'hall', 0, 0, 910, 1820), room('T', 'toilet', 910, 0, 1820, 1820)] }),
        floor(2, { rooms: [room('R2', 'stairs', 0, 0, 1820, 1820)] }),
      );
    const plan = planStairs(mk());
    expect(plan.stairs).toEqual([]);
    expect(plan.notes.map((n) => n.code)).toEqual(['not-built']);
    const g = globalThis as { __NO_STAIR_PLAN_ROOM_CHECK?: boolean };
    g.__NO_STAIR_PLAN_ROOM_CHECK = true;
    try {
      const old = planStairs(mk());
      expect(old.stairs).toHaveLength(1);
      expect(old.stairs[0].stair.kind).toBe('u');
    } finally {
      delete g.__NO_STAIR_PLAN_ROOM_CHECK;
    }
  });

  it('図面の踏面の間隔が分かり、奥が階段室・吹抜なら、要る長さまで奥へ伸ばす', () => {
    const m = model(
      floor(1, { stairs: [stair('F1-S1', 0, 2000, 910, 3185, { entry: 's', treadPitch: 228 })], rooms: [room('R1', 'stairs', 0, 0, 910, 3185)] }),
      floor(2, { rooms: [room('R2', 'stairs', 0, 0, 910, 3185)] }),
    );
    const p = planStairs(m).stairs[0];
    expect(p.reshaped).toBe(true);
    expect(p.stair.maxY).toBe(3185);
    expect(p.stair.minY).toBeLessThan(500);
    expect(p.tread).toBeGreaterThanOrEqual(180);
  });

  it('折り返し階段を奥へ伸ばす: 踏面は 段数 − 2 枚を 2 列に（図面の描き方）。14 段 = 6 枚 ＋ 踊り場 ＋ 6 枚', () => {
    // 2 列の段（6 枚 × 227.5 = 1,365）だけが読めた折り返し階段。踊り場は、その先（東）の階段室の中
    const mk = () =>
      model(
        floor(1, { stairs: [stair('F1-S1', 0, 0, 1365, 1820, { kind: 'u', entry: 'w', steps: 14, treadPitch: 227.5 })], rooms: [room('R1', 'stairs', 0, 0, 3185, 1820)] }),
        floor(2, { rooms: [room('R2', 'stairs', 0, 0, 1365, 1820), room('V', 'void', 1365, 0, 3185, 1820)] }),
      );
    expect(stairFeasible(mk().floors[0].stairs[0], RISE)).toBe(false);
    const plan = planStairs(mk());
    const p = plan.stairs[0];
    expect(p.reshaped).toBe(true);
    expect(p.stair.kind).toBe('u');
    expect(p.stair.entry).toBe('w');
    // 踊り場 910 ＋ 踏面 6 枚 × 227.5 = 2,275
    expect(rectOf(p.stair)).toEqual([0, 0, 2275, 1820]);
    expect(p.steps).toBe(14);
    expect(p.tread).toBeGreaterThanOrEqual(180);
    // 段の列は、読めていた範囲（x 0〜1,365）の中。その先が踊り場
    const pieces = stairLayout(p.stair, p.steps).pieces;
    for (const q of pieces.filter((x) => x.kind === 'tread')) expect(q.maxX).toBeLessThanOrEqual(1365.5);
    expect(pieces.find((x) => x.kind === 'landing')).toMatchObject({ minX: 1365, maxX: 2275 });
    expect(plan.notes.map((n) => n.code)).toEqual(['reshaped']);
    expect(plan.notes[0].reason).not.toMatch(/広げた先は/);
    // 以前の数え方（段数 − 1 枚を 2 列に）は、踏面 1 枚ぶん長い
    const g = globalThis as { __NO_STAIR_EXTEND_DRAWN?: boolean };
    g.__NO_STAIR_EXTEND_DRAWN = true;
    try {
      expect(planStairs(mk()).stairs[0].stair.maxX).toBe(2502.5);
    } finally {
      delete g.__NO_STAIR_EXTEND_DRAWN;
    }
  });

  it('広げた先が上の階の部屋（居室・収納）のとき: 成り立たない読みは、ほかに形が無ければ立てて、部屋の名前を知らせる', () => {
    const m = model(
      floor(1, { stairs: [stair('F1-S1', 0, 0, 1365, 1820, { kind: 'u', entry: 'w', steps: 14, treadPitch: 227.5 })], rooms: [room('R1', 'stairs', 0, 0, 3185, 1820)] }),
      floor(2, { rooms: [room('R2', 'stairs', 0, 0, 1365, 1820), room('V', 'void', 1365, 0, 3185, 910), room('N', 'storage', 1365, 910, 3185, 1820)] }),
    );
    const plan = planStairs(m);
    expect(rectOf(plan.stairs[0].stair)).toEqual([0, 0, 2275, 1820]);
    expect(plan.notes.map((n) => n.code)).toEqual(['reshaped']);
    expect(plan.notes[0].reason).toMatch(/広げた先は、2階の図では「納戸」と読めています。3D では、そこの床に階段の開口があいています/);
  });

  it('広げた先が上の階の部屋のとき: 成り立っている読み（急なだけ）は、その形に直さない', () => {
    // 910 × 2,200 の直階段（13 段・踏面 169）。1 階の階段の区画は北へ 800 長いが、2 階のそこは洋室
    const mk = (upper: Room) =>
      model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 2200, { entry: 's' })], rooms: [room('R1', 'stairs', 0, -800, 910, 2200)] }), floor(2, { rooms: [room('R2', 'stairs', 0, 0, 910, 2200), upper] }));
    const d0 = stairDims(mk(room('B', 'bedroom', 0, -3000, 3000, 0)).floors[0].stairs[0], RISE);
    expect(d0.tread).toBeGreaterThanOrEqual(150);
    expect(d0.tread).toBeLessThan(180);
    const blocked = planStairs(mk(room('B', 'bedroom', 0, -3000, 3000, 0)));
    expect(blocked.stairs[0].reshaped).toBe(false);
    expect(rectOf(blocked.stairs[0].stair)).toEqual([0, 0, 910, 2200]);
    expect(blocked.notes).toEqual([]);
    // 上の階のそこが吹抜（階段の開口）なら、区画まで伸ばす
    const open = planStairs(mk(room('V', 'void', 0, -800, 910, 0)));
    expect(open.stairs[0].reshaped).toBe(true);
    expect(rectOf(open.stairs[0].stair)).toEqual([0, -800, 910, 2200]);
    // 切り替え: 上の階の部屋を見ない（以前の動き）
    const g = globalThis as { __NO_STAIR_UPPER_ROOM_CHECK?: boolean };
    g.__NO_STAIR_UPPER_ROOM_CHECK = true;
    try {
      expect(planStairs(mk(room('B', 'bedroom', 0, -3000, 3000, 0))).stairs[0].reshaped).toBe(true);
    } finally {
      delete g.__NO_STAIR_UPPER_ROOM_CHECK;
    }
  });

  it('上の階の図だけに読めた「上がり切る列」から、下の階の階段の区画いっぱいの折り返し階段を立てる（昇り口・曲がる向き・上がり切る位置）', () => {
    // 2 階の図: 南の列（y 910〜1,820）を、西の降り口から東へ降りていく直階段 1.5m。1 階は階段が読めておらず、階段の区画は 2,500 × 1,820
    const m = model(floor(1, { rooms: [room('R1', 'stairs', 0, 0, 2500, 1820)] }), floor(2, { stairs: [stair('F2-S1', 0, 910, 1500, 1820, { goesUp: false, entry: 'w' })], rooms: [room('R2', 'stairs', 0, 0, 2500, 1820)] }));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    const p = plan.stairs[0];
    expect(p).toMatchObject({ level: 1, sourceLevel: 2, reshaped: true });
    expect(p.stair).toMatchObject({ kind: 'u', entry: 'w', turn: 'right', goesUp: true });
    expect(rectOf(p.stair)).toEqual([0, 0, 2500, 1820]);
    expect(p.tread).toBeGreaterThanOrEqual(180);
    const pieces = stairLayout(p.stair, p.steps).pieces;
    // 昇り口: 西の辺の、読めていなかった列（北）
    const first = pieces.find((q) => q.i === 1)!;
    expect((first.minX + first.maxX) / 2).toBeLessThan(400);
    expect((first.minY + first.maxY) / 2).toBeLessThan(910);
    // 上がり切る所: 読めていた列（南）の、2 階の降り口（西）の端
    const t = topTread(p.stair);
    expect(t.y).toBeGreaterThan(910);
    expect(t.x).toBeLessThan(400);
    expect(plan.notes.map((n) => n.code).sort()).toEqual(['from-upper', 'reshaped']);
  });

  it('下の階の読みが浅い踏面（210 未満）で、上の階の図の「降りる階段」がそれを含む広い範囲なら、上の階の図の形で立てる', () => {
    // 1 階の図: 1,820 角の折り返し（13 段・踏面 182）。2 階の図: 2,730 × 1,820 のコの字（3 方回り。西の列を南から昇り、東の列を南へ降りて着く）
    const lower = stair('F1-S1', 910, 0, 2730, 1820, { kind: 'u', entry: 'n' });
    const upper = stair('F2-S1', 0, 0, 2730, 1820, { kind: 'uOpen', entry: 's', turn: 'right', goesUp: false, midRun: 910, treadPitch: 227.5 });
    const mk = () => model(floor(1, { stairs: [lower], rooms: [room('R1', 'stairs', 910, 0, 2730, 1820), room('L', 'ldk', -3000, 0, 910, 5000)] }), floor(2, { stairs: [upper], rooms: [room('R2', 'stairs', 0, 0, 2730, 1820)] }));
    const d0 = stairDims(lower, RISE);
    expect(d0.tread).toBeGreaterThanOrEqual(180);
    expect(d0.tread).toBeLessThan(210);
    const plan = planStairs(mk());
    const p = plan.stairs[0];
    expect(p.reshaped).toBe(true);
    expect(p.stair).toMatchObject({ kind: 'uOpen', entry: 's', turn: 'right', goesUp: true });
    expect(rectOf(p.stair)).toEqual([0, 0, 2730, 1820]);
    expect(p.tread).toBeGreaterThan(d0.tread + 15);
    // 昇り始めの列は LDK の側（西）。リビング階段なので、LDK に入っていてよい
    const first = stairLayout(p.stair, p.steps).pieces.find((q) => q.i === 1)!;
    expect((first.minX + first.maxX) / 2).toBeLessThan(910);
    expect(plan.notes.map((n) => n.code)).toEqual(['reshaped']);
    expect(plan.notes[0].reason).toMatch(/2階の図の階段（コの字階段・2,730×1,820。下の階の読みを含む広い範囲）の形で/);
    // 昇り始めが閉じた小部屋（トイレ）に入るなら、読み取りのまま
    const toilet = model(floor(1, { stairs: [lower], rooms: [room('R1', 'stairs', 910, 0, 2730, 1820), room('T', 'toilet', 0, 0, 910, 1820)] }), floor(2, { stairs: [upper] }));
    expect(planStairs(toilet).stairs[0].reshaped).toBe(false);
    // 切り替え: 以前の動き（下の階の読みのまま）
    const g = globalThis as { __NO_STAIR_UPPER_DRAWING?: boolean };
    g.__NO_STAIR_UPPER_DRAWING = true;
    try {
      const old = planStairs(mk());
      expect(old.stairs[0].reshaped).toBe(false);
      expect(old.notes).toEqual([]);
    } finally {
      delete g.__NO_STAIR_UPPER_DRAWING;
    }
  });

  it('上下で読みが同じ階段・踏面 210 以上の階段は、上の階の図に合わせ直さない', () => {
    // 踏面 182 でも、上の階の図が同じ範囲なら、そのまま
    const same = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'n' })] }), floor(2, { stairs: [stair('F2-S1', 0, 0, 1820, 1820, { kind: 'u', entry: 'n', goesUp: false })] }));
    expect(planStairs(same).stairs[0].reshaped).toBe(false);
    // 踏面 210 以上の読みは、上の階の図が広くても、そのまま（どちらが正しいかは決められない）
    const ok = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 3185)] }), floor(2, { stairs: [stair('F2-S1', 0, 0, 1820, 3185, { kind: 'u', entry: 'n', goesUp: false })] }));
    expect(stairDims(ok.floors[0].stairs[0], RISE).tread).toBeGreaterThanOrEqual(210);
    expect(planStairs(ok).stairs[0].reshaped).toBe(false);
  });

  it('上の階の「降りる階段」の範囲が成り立つなら、その範囲で立てる', () => {
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 2185, 910, 3185, { entry: 's' })] }), floor(2, { stairs: [stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' })] }));
    const p = planStairs(m).stairs[0];
    expect(p.reshaped).toBe(true);
    expect(rectOf(p.stair)).toEqual([0, 0, 910, 3185]);
    expect(p.stair.entry).toBe('s');
  });

  it('手がかりが無ければ立てない。黙って床にせず「3D に階段を立てていません」と知らせる', () => {
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 1000)] }), floor(2));
    const plan = planStairs(m);
    expect(plan.stairs).toEqual([]);
    expect(plan.notes.map((n) => n.code)).toEqual(['not-built']);
    const i = buildCheck(m).find((x) => x.kind === '3d-stair-not-built')!;
    expect(i).toMatchObject({ severity: 'confirm', level: 1, target: { id: 'F1-S1' } });
    expect(i.title).toMatch(/3D に階段を立てていません/);
  });

  it('知らせを足しても、階段の自動修正（重大な警告が対象）の動きは変わらない', () => {
    const mk = () => model(floor(1, { stairs: [stair('F1-S1', 0, 820, 910, 1820, { entry: 's' })], rooms: [room('R1', 'stairs', 0, 0, 1820, 1820)] }), floor(2));
    const a = mk();
    const b = mk();
    (globalThis as { __NO_STAIR_PLAN_NOTICE?: boolean }).__NO_STAIR_PLAN_NOTICE = true;
    try {
      autoFixModel(a);
    } finally {
      delete (globalThis as { __NO_STAIR_PLAN_NOTICE?: boolean }).__NO_STAIR_PLAN_NOTICE;
    }
    autoFixModel(b);
    expect(JSON.stringify(b.floors.map((f) => f.stairs))).toBe(JSON.stringify(a.floors.map((f) => f.stairs)));
  });
});

describe('切り口を部材の素材で閉じる（MeshBuilder.capSelf）', () => {
  const build = (capSelf: boolean) => {
    const mb = new MeshBuilder();
    // x = 0.5 の鉛直面で切る（x < 0.5 を残す）
    mb.clip = verticalClip(1, 0, 0.5);
    mb.capSelf = capSelf;
    mb.aabb('int.stairs', new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0.04, 0.9));
    return mb;
  };
  const keysOf = (mb: MeshBuilder) => [...(mb as unknown as { buckets: Map<string, unknown> }).buckets.keys()];

  it('既定は白い切り口（cut.face）、capSelf のときは板そのものの素材', () => {
    expect(keysOf(build(false))).toContain('cut.face');
    const own = keysOf(build(true));
    expect(own).toContain('int.stairs');
    expect(own).not.toContain('cut.face');
  });
});

describe('図の段では上の階に届かない短い直階段', () => {
  const main = stair('F1-S1', 0, 0, 910, 3185);
  const down = stair('F2-S1', 0, 0, 910, 3185, { goesUp: false, entry: 'n' });
  /** 台へ上がる 3 段（踏面 300） */
  const low = (o: Partial<Stair> = {}) => stair('F1-S2', 6000, 0, 6910, 910, { entry: 'e', treadPitch: 303, ...o });
  const upRooms = [room('V', 'void', 3000, 0, 8000, 3000)];
  const built = (m: BuildingModel) => planStairs(m).stairs.map((p) => p.source.id);
  it('ほかに上下のそろった階段があれば、吹抜の中に引き伸ばして立てない。知らせに出す', () => {
    const m = model(floor(1, { stairs: [main, low()] }), floor(2, { stairs: [down], rooms: upRooms }));
    expect(built(m)).toEqual(['F1-S1']);
    expect(planStairs(m).notes.map((n) => [n.code, n.stairId])).toEqual([['not-built', 'F1-S2']]);
  });
  it('真上が部屋の床なら立てない（段の間隔が 180 未満の線は、踏面ではない）', () => {
    const board = stair('F1-S2', 3000, 0, 3910, 2275, { treadPitch: 150 });
    expect(built(model(floor(1, { stairs: [board] }), floor(2, { rooms: [room('L', 'ldk', 2000, 0, 8000, 5000)] })))).toEqual([]);
  });
  it('この階段しか無く真上が吹抜・ホールのとき、上に相手があるとき、段数を人が決めたときは、今までどおり', () => {
    const cut = stair('F1-S1', 0, 0, 910, 2275, { treadPitch: 228 });
    expect(built(model(floor(1, { stairs: [cut] }), floor(2, { rooms: [room('H', 'hall', 0, 0, 3000, 5000)] })))).toEqual(['F1-S1']);
    expect(built(model(floor(1, { stairs: [cut] }), floor(2, { stairs: [down] })))).toEqual(['F1-S1']);
    const hand = stair('F1-S2', 3000, 0, 3910, 2275, { treadPitch: 228, steps: 13 });
    expect(built(model(floor(1, { stairs: [hand] }), floor(2, { rooms: [room('L', 'ldk', 2000, 0, 8000, 5000)] })))).toEqual(['F1-S2']);
  });
  it('切り替えで元の動き', () => {
    const G = globalThis as Record<string, unknown>;
    G.__NO_SHORT_STAIR = true;
    try {
      expect(built(model(floor(1, { stairs: [main, low()] }), floor(2, { stairs: [down], rooms: upRooms })))).toEqual(['F1-S1', 'F1-S2']);
    } finally {
      delete G.__NO_SHORT_STAIR;
    }
  });
});
