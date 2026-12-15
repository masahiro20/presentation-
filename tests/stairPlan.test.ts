// 3D で立てる階段の計画: 上下の階の組がそろっていない読み取り・段が納まらない読み取りからも、成り立つ 1 本の階段を決める
// （合成データ。図面の読み取りは書き換えず、どう決めたかを社内向けの知らせに出す）
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lowerStairFromUpper, planStairs, stairDims, stairFeasible } from '../src/core/stairPlan';
import { buildCheck } from '../src/core/buildCheck';
import { autoFixModel } from '../src/core/autoFix';
import { stairFootprint, stairLayout } from '../src/core/stairs';
import { MeshBuilder, verticalClip } from '../src/scene/meshBuilder';
import type { BuildingModel, Floor, Room, Stair } from '../src/core/types';

const stair = (id: string, x0: number, y0: number, x1: number, y1: number, o: Partial<Stair> = {}): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'straight', entry: 's', goesUp: true, ...o }) as Stair;
const room = (id: string, type: string, x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name: type === 'stairs' ? '階段' : '洋室', type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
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

  it('最上階の「昇る階段」（上の階が無い）は、下の階から上がってくる階段として立てる', () => {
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

describe('最下階の「降りる階段」', () => {
  it('下の階が無いので、昇る階段として立てる', () => {
    const m = model(floor(1, { stairs: [stair('F1-S1', 0, 0, 910, 3185, { goesUp: false })] }), floor(2));
    const plan = planStairs(m);
    expect(plan.stairs).toHaveLength(1);
    expect(plan.stairs[0].stair.goesUp).toBe(true);
    expect(plan.notes.map((n) => n.code)).toEqual(['direction']);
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
