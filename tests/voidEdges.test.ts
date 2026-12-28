// 吹抜の縁の、壁の太さの 2 本線は腰壁。どれも作り物の形
import { afterEach, describe, expect, it } from 'vitest';
import type { Floor, Room, Vec2, Wall } from '../src/core/types';
import { readVoidEdges, wallWidePair } from '../src/parser/voidEdges';
import { voidGuardOfWall } from '../src/scene/building';
import { resolveSpec } from '../src/styles/spec';

const G = globalThis as Record<string, unknown>;
afterEach(() => { delete G.__NO_VOID_EDGE_WALLS; });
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
