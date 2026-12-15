// 戸を補う前に「入口があるか」を通り口（壁の切れ目）まで見て確かめる。補うのは、入口が 1 つも無い部屋だけ
import { describe, expect, it } from 'vitest';
import type { Opening, Room, Wall } from '../src/core/types';
import { ensureOpenings } from '../src/parser/ensureOpenings';
import { estimatedShutterLayout, openRun, reachesGoal } from '../src/parser/roomAccess';

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
let n = 0;
const wall = (x0: number, y0: number, x1: number, y1: number, exterior = false): Wall => ({ id: `W${++n}`, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: exterior ? 160 : 120, exterior });
const room = (name: string, type: Room['type'], poly: { x: number; y: number }[], extra: Partial<Room> = {}): Room => ({ id: name, name, type, polygon: poly, area: 10, labelPos: { x: (poly[0].x + poly[2].x) / 2, y: (poly[0].y + poly[2].y) / 2 }, ...extra });
const flag = (k: string, fn: () => void) => {
  (globalThis as Record<string, unknown>)[k] = true;
  try {
    fn();
  } finally {
    delete (globalThis as Record<string, unknown>)[k];
  }
};

/**
 * ホール (0..1820) | 納戸 (1820..3640)。境の壁 x = 1820 は y = 0〜2000 だけで、その先 2000〜2800 が通り口、2800〜3640 がまた壁。
 * 辺の中点（y = 1820）は壁に掛かっている
 */
const gapPlan = () => {
  const walls = [wall(0, 0, 3640, 0, true), wall(0, 3640, 3640, 3640, true), wall(0, 0, 0, 3640, true), wall(3640, 0, 3640, 3640, true), wall(1820, 0, 1820, 2000), wall(1820, 2800, 1820, 3640)];
  const rooms = [room('ホール', 'hall', rect(0, 0, 1820, 3640)), room('納戸', 'storage', rect(1820, 0, 3640, 3640))];
  return { walls, rooms };
};

describe('壁の切れ目（通り口）でつながっている部屋', () => {
  it('辺の中点が壁に掛かっていても、辺の途中に 600mm 以上の切れ目があれば、つながっている', () => {
    const { walls, rooms } = gapPlan();
    expect(openRun(rooms[1], rooms[0], walls, rooms)).toBe(true);
    expect(openRun(rooms[0], rooms[1], walls, rooms)).toBe(true);
  });
  it('切れ目が 600mm に満たない（柱の間のすき間）・壁が端から端まである辺は、つながっていない', () => {
    const { walls, rooms } = gapPlan();
    walls[5] = wall(1820, 2400, 1820, 3640);
    expect(openRun(rooms[1], rooms[0], walls, rooms)).toBe(false);
    walls[4] = wall(1820, 0, 1820, 3640);
    expect(openRun(rooms[1], rooms[0], walls, rooms)).toBe(false);
  });
  it('通り口のある部屋には戸を補わない（以前は、通り口の隣の壁に戸を足していた）', () => {
    const { walls, rooms } = gapPlan();
    const openings: Opening[] = [];
    const notes = ensureOpenings(walls, openings, rooms, 1);
    expect(openings).toHaveLength(0);
    expect(notes).toHaveLength(0);
    // 切り替えで以前の読み方（辺の中点だけ）に戻すと、戸を足す
    flag('__NO_EDGE_RUN', () =>
      flag('__NO_REACH_SKIP', () => {
        const ops: Opening[] = [];
        ensureOpenings(walls, ops, rooms, 1);
        expect(ops.filter((o) => o.kind === 'door' || o.kind === 'sliding')).toHaveLength(1);
      }),
    );
  });
});

describe('隣の部屋を通って入れる部屋', () => {
  /**
   * 廊下 (0..910) | 物入 (910..1820, 0..1820) | 洋室 (1820..4550, 0..3640)。
   * 物入は廊下との壁に戸があり、洋室とは壁なしでつながる（辺 x = 1820 の y = 0〜1820 に壁が無い）。洋室の壁には戸が無い
   */
  const plan = () => {
    const walls = [wall(0, 0, 4550, 0, true), wall(0, 3640, 4550, 3640, true), wall(0, 0, 0, 3640, true), wall(4550, 0, 4550, 3640, true), wall(910, 0, 910, 3640), wall(910, 1820, 1820, 1820), wall(1820, 1820, 1820, 3640)];
    const rooms = [room('廊下', 'hall', rect(0, 0, 910, 3640)), room('物入', 'storage', rect(910, 0, 1820, 1820)), room('洋室', 'bedroom', rect(1820, 0, 4550, 3640)), room('書斎', 'study', rect(910, 1820, 1820, 3640))];
    const openings: Opening[] = [{ id: 'd1', wallId: walls[4].id, kind: 'door', t0: 500, t1: 1280, sill: 0, height: 2000 }];
    return { walls, rooms, openings };
  };
  it('壁なしでつながる物入の先に戸があれば、洋室には入口がある → 別の壁に戸を補わない', () => {
    const { walls, rooms, openings } = plan();
    const notes = ensureOpenings(walls, openings, rooms, 2);
    // 補うのは、どこからも入れない書斎だけ
    expect(notes.filter((t) => /洋室/.test(t))).toHaveLength(0);
    expect(notes.filter((t) => /書斎/.test(t))).toHaveLength(1);
    expect(openings.filter((o) => /-A\d+$/.test(o.id))).toHaveLength(1);
  });
  it('切り替えで戻すと、洋室にも戸を足す（以前の読み方）', () => {
    const { walls, rooms, openings } = plan();
    flag('__NO_REACH_SKIP', () => {
      const notes = ensureOpenings(walls, openings, rooms, 2);
      expect(notes.filter((t) => /洋室/.test(t))).toHaveLength(1);
    });
  });
  it('つながる先のどこにも通路への戸が無ければ、入口は無い', () => {
    const { walls, rooms } = plan();
    const shared: Parameters<typeof reachesGoal>[4] = [];
    expect(reachesGoal(rooms[2], rooms, walls, [], shared, (r) => r.type === 'hall')).toBe(false);
  });
});

describe('常識で補うシャッターの枚数', () => {
  it('幅 7.5m までは 1 枚（中柱を立てない）。それより広ければ 2 枚', () => {
    expect(estimatedShutterLayout(3000)).toBe('single');
    expect(estimatedShutterLayout(5400)).toBe('wide');
    expect(estimatedShutterLayout(7000)).toBe('wide');
    expect(estimatedShutterLayout(9000)).toBe('double');
    flag('__NO_ONE_SHUTTER', () => expect(estimatedShutterLayout(7000)).toBe('double'));
  });
  it('外に面した 7m の辺に補うシャッターは 1 枚', () => {
    // 車庫 (0..7000, 0..6000) の北は外、南にホール
    const walls = [wall(0, 0, 7000, 0, true), wall(0, 0, 0, 6000, true), wall(7000, 0, 7000, 6000, true), wall(0, 6000, 7000, 6000)];
    const rooms = [room('車庫', 'garage', rect(0, 0, 7000, 6000), { garageKind: 'builtin' }), room('ホール', 'hall', rect(0, 6000, 7000, 8000))];
    const openings: Opening[] = [];
    ensureOpenings(walls, openings, rooms, 1);
    const sh = openings.filter((o) => o.kind === 'shutter');
    expect(sh).toHaveLength(1);
    expect(sh[0].t1 - sh[0].t0).toBeGreaterThanOrEqual(6000);
  });
});
