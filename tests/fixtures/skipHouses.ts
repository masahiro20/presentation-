/** 作り物の家（スキップフロアのテスト・点検用）。どのお客様の家でもない */
import type { BuildingModel, Floor, Opening, Room, Stair, Wall } from '../../src/core/types';

let n = 0;
const W = (ax: number, ay: number, bx: number, by: number, exterior = false): Wall => ({ id: `w${n++}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: exterior ? 150 : 120, exterior });
const R = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({
  id, name, type,
  polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
  area: Math.round(((x1 - x0) * (y1 - y0)) / 1e4) / 100,
  labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
});
const O = (wall: Wall, kind: Opening['kind'], t0: number, t1: number, sill = 0, height = 2000): Opening => ({ id: `o${n++}`, wallId: wall.id, kind, t0, t1, sill, height }) as Opening;
const [X, Y] = [9100, 7280];
const shell = () => [W(0, 0, X, 0, true), W(X, 0, X, Y, true), W(X, Y, 0, Y, true), W(0, Y, 0, 0, true)];
const outline = [[{ x: 0, y: 0 }, { x: X, y: 0 }, { x: X, y: Y }, { x: 0, y: Y }]];
const F = (level: number, rooms: Room[], walls: Wall[], openings: Opening[], stairs: Stair[]): Floor => ({ level, elevation: level === 1 ? 500 : 3400, height: level === 1 ? 2900 : 2700, ceilingHeight: 2400, walls, openings, rooms, stairs, outline: outline.map((r) => r.map((p) => ({ ...p }))) }) as Floor;
const model = (name: string, floors: Floor[]): BuildingModel => ({ name, floors, northAngleDeg: 0 }) as unknown as BuildingModel;

const L = (r: Room, poly: [number, number][], at: [number, number]): Room => ({ ...r, polygon: poly.map(([x, y]) => ({ x, y })), labelPos: { x: at[0], y: at[1] } });

/** 2 階建て。1 階: LDK・納戸・玄関・階段／2 階: ホール（L 形）・書斎（納戸の真上。ホールとの間に壁が無い）・寝室・洋室・階段 */
export function plainHouse(): BuildingModel {
  n = 0;
  const e1 = shell();
  const [a, a2, b, c] = [W(5460, 0, 5460, 3640), W(5460, 5460, 5460, Y), W(5460, 3640, X, 3640), W(5460, 5460, X, 5460)];
  const lo = F(
    1,
    [R('F1-R1', 'LDK', 'ldk', 0, 0, 5460, Y), R('F1-R2', '納戸', 'storage', 5460, 0, X, 3640), R('F1-R3', '階段', 'stairs', 5460, 3640, X, 5460), R('F1-R4', '玄関ホール', 'hall', 5460, 5460, X, Y)],
    [...e1, a, a2, b, c],
    [O(e1[0], 'window', 1000, 3600, 0, 2200), O(e1[3], 'window', 2000, 3700, 900, 1200), O(a, 'door', 2400, 3200), O(a2, 'sliding', 400, 1200), O(e1[2], 'door', 1000, 1900)],
    [{ id: 'F1-S1', minX: 5460, minY: 3640, maxX: X, maxY: 5460, kind: 'u', entry: 'w', goesUp: true } as Stair],
  );
  const e2 = shell();
  const [p, q, r, s, t] = [W(3640, 0, 3640, 3640), W(0, 3640, 3640, 3640), W(5460, 3640, X, 3640), W(5460, 5460, 5460, Y), W(5460, 5460, X, 5460)];
  const up = F(
    2,
    [
      R('F2-R1', '寝室', 'bedroom', 0, 0, 3640, 3640),
      R('F2-R2', '書斎', 'study', 5460, 0, X, 3640),
      L({ ...R('F2-R3', 'ホール', 'hall', 0, 3640, 5460, Y), area: 26.5 }, [[3640, 0], [5460, 0], [5460, Y], [0, Y], [0, 3640], [3640, 3640]], [2700, 5400]),
      R('F2-R4', '階段', 'stairs', 5460, 3640, X, 5460),
      R('F2-R5', '洋室', 'kids', 5460, 5460, X, Y),
    ],
    [...e2, p, q, r, s, t],
    [O(e2[0], 'window', 800, 2500, 900, 1200), O(e2[0], 'window', 6200, 8400, 900, 1200), O(e2[3], 'window', 1000, 2700, 900, 1200), O(q, 'sliding', 1200, 2000), O(s, 'door', 500, 1300), O(e2[1], 'window', 6000, 6900, 900, 1200)],
    [{ id: 'F2-S1', minX: 5460, minY: 3640, maxX: X, maxY: 5460, kind: 'u', entry: 'w', goesUp: false } as Stair],
  );
  return model('スキップフロアの作り物の家', [lo, up]);
}

/** 途中の床が 2 つ続く家: 1 階の「和室」（上は吹抜）→ 2 階の図の「書斎」（下は納戸）→ 2 階のホール */
export function twoStepHouse(): BuildingModel {
  const m = plainHouse();
  const [lo, up] = m.floors;
  lo.rooms = [R('F1-R1', 'LDK', 'ldk', 0, 0, 5460, Y), R('F1-R2', '納戸', 'storage', 3640, 0, 5460, 3640), R('F1-R5', '和室', 'japanese', 5460, 0, X, 3640), ...lo.rooms.slice(2)];
  Object.assign(lo.rooms[0], L(lo.rooms[0], [[0, 0], [3640, 0], [3640, 3640], [5460, 3640], [5460, Y], [0, Y]], [2700, 5400]), { area: 33.1 });
  const w = lo.walls.find((q) => !q.exterior && q.a.x === 5460 && q.a.y === 0)!;
  const d = lo.openings.find((o) => o.wallId === w.id)!;
  const near = W(3640, 0, 3640, 3640);
  const top = W(3640, 3640, 5460, 3640);
  lo.walls.push(near, top);
  d.wallId = near.id;
  up.rooms[2] = { ...R('F2-R3', 'ホール', 'hall', 0, 3640, 5460, Y) };
  up.rooms[1] = R('F2-R2', '書斎', 'study', 3640, 0, 5460, 3640);
  up.rooms.push(R('F2-R6', '吹抜', 'void', 5460, 0, X, 3640));
  m.name = '途中の床が 2 つ続く作り物の家';
  return m;
}

export const findRoom = (m: BuildingModel, level: number, name: string) => m.floors.find((f) => f.level === level)!.rooms.find((r) => r.name === name)!;
