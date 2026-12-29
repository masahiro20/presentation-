// 吹抜の縁の、壁の太さの 2 本線は腰壁。どれも作り物の形
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Room, Stair, Vec2, Wall } from '../src/core/types';
import { readVoidEdges, wallWidePair } from '../src/parser/voidEdges';
import { besideSteps, stairHoles, stairMouths, withoutHoles } from '../src/scene/stairMouths';
import { voidGuardOfWall } from '../src/scene/building';
import { resolveSpec } from '../src/styles/spec';

const G = globalThis as Record<string, unknown>;
afterEach(() => { delete G.__NO_VOID_EDGE_WALLS; delete G.__NO_VOID_EDGE_EVEN; delete G.__NO_STAIR_MOUTH_OPEN; delete G.__NO_STAIR_EDGE_OPEN; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const ln = (y: number, x0 = 0, x1 = 3000, dashed = false) => ({ a: P(x0, y), b: P(x1, y), dashed });
const room = (type: Room['type'], y0: number, y1: number, o: Partial<Room> = {}) => ({ id: type, name: type, type, polygon: [P(0, y0), P(3000, y0), P(3000, y1), P(0, y1)], labelPos: P(1500, (y0 + y1) / 2), ...o }) as Room;
const wall = (o: Partial<Wall> = {}): Wall => ({ id: 'W', a: P(0, 0), b: P(3000, 0), thickness: 130, exterior: false, drawn: 'thin', ...o });
const floor = (w: Wall, voidO: Partial<Room> = {}) => ({ level: 2, height: 2900, elevation: 2900, ceilingHeight: 2400, walls: [w], rooms: [room('void', -3000, 0, voidO), room('hall', 0, 2000)], openings: [], stairs: [] }) as unknown as Floor;
const read = (f: Floor, segs: ReturnType<typeof ln>[]) => { readVoidEdges([f], () => ({ segs })); return f; };
const rail = resolveSpec('minimal-lines', undefined);

describe('吹抜の縁の腰壁', () => {
  it('壁の太さの 2 本線は腰壁で立てる', () => {
    const f = read(floor(wall()), [ln(-52), ln(53)]);
    expect(f.walls[0].guard).toBe('half');
    expect(voidGuardOfWall(f, f.walls[0], rail)).toBe('half');
  });
  it('細い二重線・破線・途中までの線は、今までどおり仕様の手すり', () => {
    for (const segs of [[ln(-15), ln(14)], [ln(-52, 0, 3000, true), ln(53)], [ln(-52, 0, 900), ln(53)]]) {
      const f = read(floor(wall()), segs);
      expect(f.walls[0].guard).toBeUndefined();
      expect(voidGuardOfWall(f, f.walls[0], rail)).toBe('steel');
    }
  });
  it('壁の色で塗られた壁・印の無い壁・外壁は触らない', () => {
    for (const w of [wall({ drawn: 'cut' }), wall({ drawn: undefined }), wall({ exterior: true })]) expect(read(floor(w), [ln(-52), ln(53)]).walls[0].guard).toBeUndefined();
  });
  it('高さの書き込みから腰壁と読んだ壁（天端 1,000）も、手すりに替えない', () => {
    const f = floor(wall({ topMm: 1000 }));
    expect(voidGuardOfWall(f, f.walls[0], rail)).toBe('half');
  });
  it('塗りの帯から低い壁と読んだ壁（印は無い。曲がった壁の切れ端も）は、続きの腰壁と同じに立てる', () => {
    const f = floor(wall({ drawn: undefined, topMm: 1100, b: P(150, 0), arc: { cx: 0, cy: 900, r: 900, mid: 0 } }));
    f.rooms.forEach((r) => (r.polygon = r.polygon.map((p) => P(p.x - 1000, p.y))));
    expect(voidGuardOfWall(f, f.walls[0], rail)).toBe('half');
  });
  it('人の指定（吹抜ごと・「納まり」）が優先', () => {
    const f = read(floor(wall(), { voidGuard: 'glass' }), [ln(-52), ln(53)]);
    expect(voidGuardOfWall(f, f.walls[0], rail)).toBe('glass');
    const g = read(floor(wall()), [ln(-52), ln(53)]);
    expect(voidGuardOfWall(g, g.walls[0], resolveSpec('minimal-lines', { voidGuard: 'rail' }))).toBe('steel');
  });
  it('切り替えで元の動き', () => {
    G.__NO_VOID_EDGE_WALLS = true;
    const f = read(floor(wall()), [ln(-52), ln(53)]);
    expect(f.walls[0].guard).toBeUndefined();
  });
  it('2 本線の間隔は 85〜170', () => {
    expect(wallWidePair(P(0, 0), P(3000, 0), [ln(-52), ln(53)])).toBe(true);
    expect(wallWidePair(P(0, 0), P(3000, 0), [ln(-30), ln(30)])).toBe(false);
  });
});

describe('ひと続きの縁は、大半が腰壁なら腰壁でそろえる', () => {
  // 吹抜の下の縁 y = 0 を、x = 0〜2000（図から腰壁）と 2000〜3000（印の無い壁）の 2 本に分けて読んだ形
  const two = (o: Partial<Wall> = {}, at = 2000) => {
    const f = floor(wall({ b: P(at, 0) }));
    f.walls.push(wall({ id: 'V', a: P(at, 0), drawn: undefined, ...o }));
    return f;
  };
  const band = [ln(-52), ln(53)];
  it('印の無い続きの壁も腰壁にする', () => {
    const f = read(two(), band);
    expect(f.walls.map((w) => w.guard)).toEqual(['half', 'half']);
    expect(voidGuardOfWall(f, f.walls[1], rail)).toBe('half');
  });
  it('高さの書き込みのある低い壁の続きも同じ', () => {
    const f = two();
    Object.assign(f.walls[0], { drawn: undefined, topMm: 1100 });
    expect(read(f, []).walls[1].guard).toBe('half');
  });
  it('細い手すりの線がはっきり描かれている所は、描き分けのまま', () => {
    expect(read(two(), [ln(-52, 0, 2000), ln(53, 0, 2000), ln(-22, 2000), ln(22, 2000)]).walls[1].guard).toBeUndefined();
  });
  it('腰壁のほうが短い縁・天井までの壁は触らない', () => {
    expect(read(two({}, 1200), [ln(-52, 0, 1200), ln(53, 0, 1200)]).walls[1].guard).toBeUndefined();
    expect(read(two({ drawn: 'cut' }), band).walls[1].guard).toBeUndefined();
  });
  it('壁の無い短い縁も、続きなら腰壁の印を付ける。階段の脇と、細い手すりの線のある所には付けない', () => {
    const open = (segs: ReturnType<typeof ln>[], other: Room['type'] = 'hall') => {
      const f = floor(wall({ b: P(2000, 0) }));
      f.rooms[1].type = other;
      return read(f, segs).rooms[0].lowEdges?.map((e) => [e.i, Math.round(e.t0 * 3000), Math.round(e.t1 * 3000)]);
    };
    expect(open([ln(-52, 0, 2000), ln(53, 0, 2000)])).toEqual([[2, 0, 1000]]);
    expect(open([ln(-52, 0, 2000), ln(53, 0, 2000), ln(100, 2000), ln(145, 2000)])).toBeUndefined();
    expect(open([ln(-52, 0, 2000), ln(53, 0, 2000)], 'stairs')).toBeUndefined();
  });
  it('切り替えで元の動き', () => {
    G.__NO_VOID_EDGE_EVEN = true;
    expect(read(two(), band).walls.map((w) => w.guard)).toEqual(['half', undefined]);
  });
});

describe('吹抜の中の階段の降り口', () => {
  const s = { id: 'S', minX: 0, minY: -2730, maxX: 910, maxY: 0, kind: 'straight', entry: 'n', goesUp: true } as Stair;
  const plan = { stairs: [{ level: 1, stair: s, steps: 13 }], notes: [] } as never;
  it('昇り切った先（最後の段の向こう）を返す。別の階には返さない', () => {
    const [m] = stairMouths(plan, 2);
    expect([m.minX < 455, m.maxX > 455, m.minY < 200, m.maxY > 200]).toEqual([true, true, true, true]);
    expect(stairMouths(plan, 3)).toEqual([]);
  });
  it('切り替えで元の動き', () => {
    G.__NO_STAIR_MOUTH_OPEN = true;
    expect(stairMouths(plan, 2)).toEqual([]);
  });
  it('階段の開口との境には、上の階の高さの手すりを付けない（床のある所の続きは残す）', () => {
    const holes = stairHoles(plan, 2);
    // 吹抜が階段の右（x = 910）にあり、縁が階段より 1000 長い
    expect(withoutHoles(P(910, -3730), P(910, 0), P(-200, 0), [[0, 1]], holes).map(([a, b]) => [Math.round(a * 3730), Math.round(b * 3730 / 25) * 25])).toEqual([[0, 1000]]);
    expect(withoutHoles(P(910, -2730), P(910, 0), P(200, 0), [[0, 1]], holes)).toEqual([[0, 1]]);
    G.__NO_STAIR_EDGE_OPEN = true;
    expect(stairHoles(plan, 2)).toEqual([]);
  });
  it('階段の部屋の中でも、曲がる内側の段の無い所は開いている（階段の手すりを付ける）', () => {
    const steps = [{ minX: 0, minY: 0, maxX: 910, maxY: 2730 }, { minX: 910, minY: 1820, maxX: 2730, maxY: 2730 }];
    const all = { minX: 0, minY: 0, maxX: 2730, maxY: 2730 };
    // 曲がる内側・先の列の上・階段の外
    expect([{ x: 1200, y: 900 }, { x: 1200, y: 2000 }, { x: -300, y: 900 }].map((q) => besideSteps(q, all, steps))).toEqual([true, false, false]);
  });
});
