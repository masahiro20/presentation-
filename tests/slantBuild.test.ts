// 斜めの壁を 3D に立てたとき: 角はとがった留め・手すり壁の角に階いっぱいの柱を立てない・斜めの壁の上に張り出した所の軒天は形どおり
import { afterEach, describe, expect, it } from 'vitest';
import { buildBuilding } from '../src/scene/building';
import { buildRoofs } from '../src/scene/roof';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Room, RoomType, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { for (const k of ['__NO_SLANT_CORNERS', '__NO_SLANT_SOFFIT', '__NO_SLANT_SPLIT']) delete G[k]; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
const ring = (lv: number, O: Vec2[]): Wall[] => O.map((a, i) => ({ id: `F${lv}w${i}`, a, b: O[(i + 1) % O.length], thickness: 160, exterior: true, outsideSign: -1 as const }));
const room = (id: string, type: RoomType, polygon: Vec2[]): Room => ({ id, name: id, type, polygon, labelPos: P(polygon.reduce((s, p) => s + p.x, 0) / polygon.length, polygon.reduce((s, p) => s + p.y, 0) / polygon.length), area: 40 });
const floor = (level: number, O: Vec2[], rooms: Room[], walls = ring(level, O)): Floor => ({ level, elevation: level === 1 ? 500 : 3400, height: 2900, ceilingHeight: 2400, outline: [O], rooms, stairs: [], openings: [], walls });
/** 右下の角を 45° に落とした 1 階の形 */
const CUT = [P(0, 0), P(8000, 0), P(8000, 4000), P(6000, 6000), P(0, 6000)];
const BOX = [P(0, 0), P(8000, 0), P(8000, 6000), P(0, 6000)];
const modelOf = (floors: Floor[]) =>
  ({ name: 't', floors, northAngleDeg: 0, site: { roads: [], bounds: { top: -5000, bottom: 11000, left: -3000, right: 11000 } }, report }) as BuildingModel;
const build = (floors: Floor[]) => {
  const { mb } = buildBuilding(modelOf(floors), { exterior: exteriorById('hl-jolypat-grey') });
  return (mb as unknown as { buckets: Map<string, { pos: number[] }> }).buckets;
};
type B = ReturnType<typeof build>;
/** 点 (x, y)（mm）から半径 r（mm）以内の外壁の頂点の、高さの最大（m） */
const wallTopNear = (b: B, x: number, y: number, r: number) => {
  let top = -Infinity;
  for (const [k, { pos }] of b) if (k.startsWith('ext.wall')) for (let i = 0; i < pos.length; i += 3) if (Math.hypot(pos[i] * 1000 - x, pos[i + 2] * 1000 - y) <= r) top = Math.max(top, pos[i + 1]);
  return top;
};
/** 真下から見て、点 (x, y)（mm）に高さ h の軒天があるか */
const soffitAt = (b: B, x: number, y: number, h: number) => {
  const pos = b.get('ext.soffit')?.pos ?? [];
  for (let i = 0; i < pos.length; i += 9) {
    if (Math.abs(pos[i + 1] - h) > 0.002) continue;
    const q = [0, 3, 6].map((k) => P(pos[i + k] * 1000, pos[i + k + 2] * 1000));
    const s = q.map((a, k) => { const c = q[(k + 1) % 3]; return (c.x - a.x) * (y - a.y) - (c.y - a.y) * (x - a.x); });
    if (s.every((v) => v >= 0) || s.every((v) => v <= 0)) return true;
  }
  return false;
};

describe('斜めの壁の立体', () => {
  it('外の角は、図面どおり 2 本の外の面が 1 点で合う（丸柱ではない）', () => {
    // 外の面は壁芯から 80。右の縦の壁（x = 8080）と 45° の壁の外の面の交点
    const tip = P(8080, 4000 + 80 * (Math.SQRT2 - 1));
    expect(wallTopNear(build([floor(1, CUT, [room('LDK', 'ldk', CUT)])]), tip.x, tip.y, 2)).toBeGreaterThan(2);
    G.__NO_SLANT_CORNERS = true;
    expect(wallTopNear(build([floor(1, CUT, [room('LDK', 'ldk', CUT)])]), tip.x, tip.y, 2)).toBe(-Infinity);
  });
  it('バルコニーの手すり壁の斜めの角は、手すり壁の高さで止まる', () => {
    const inner = [P(0, 0), P(8000, 0), P(8000, 3000), P(0, 3000)];
    const bal = [P(0, 3000), P(8000, 3000), P(8000, 4000), P(6000, 6000), P(0, 6000)];
    const walls = [...ring(2, CUT), { id: 'mid', a: P(0, 3000), b: P(8000, 3000), thickness: 160, exterior: true, outsideSign: 1 as const }];
    const two = () => build([floor(1, CUT, [room('LDK', 'ldk', CUT)]), floor(2, CUT, [room('洋室', 'bedroom', inner), room('バルコニー', 'balcony', bal)], walls)]);
    expect(wallTopNear(two(), 6000, 6000, 130)).toBeCloseTo(3.4 + 1.1, 1);
    G.__NO_SLANT_CORNERS = true;
    expect(wallTopNear(two(), 6000, 6000, 130)).toBeGreaterThan(5.5);
  });
  it('斜めの壁の外に張り出した 2 階の裏は、三角の端まで軒天で、建物の中には張らない', () => {
    // 左の壁に段があり、長方形に直すと斜めの辺の外まで建物に数えてしまう形
    const step = [P(0, 0), P(8000, 0), P(8000, 3000), P(5000, 6000), P(1000, 6000), P(1000, 5000), P(0, 5000)];
    const two = () => build([floor(1, step, [room('LDK', 'ldk', step)]), floor(2, BOX, [room('洋室', 'bedroom', BOX)])]);
    const pts = Array.from({ length: 29 }, (_, i) => 100 + i * 100).map((t) => P(8000 - t + 60, 3000 + t + 60));
    const b = two();
    expect(pts.every((p) => soffitAt(b, p.x, p.y, 3.15))).toBe(true);
    expect(pts.some((p) => soffitAt(b, p.x - 150, p.y - 150, 3.15))).toBe(false);
    G.__NO_SLANT_SOFFIT = true;
    const old = two();
    expect(pts.every((p) => soffitAt(old, p.x, p.y, 3.15))).toBe(false);
  });
  it('振れた 2 階が載る 1 階の屋根は、2 階の部屋の中へ入り込まない', () => {
    const low = [P(0, 0), P(12000, 0), P(12000, 9000), P(0, 9000)];
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    const up = [P(0, 0), P(9000, 0), P(9000, 5000), P(0, 5000)].map((p) => P(3000 + p.x * c - p.y * s, 500 + p.x * s + p.y * c));
    /** 2 階の部屋の中（壁から 500mm 以上内側）で、下屋の屋根が重なる点の数 */
    const intrude = () => {
      const { mb } = buildRoofs(modelOf([floor(1, low, [room('LDK', 'ldk', low)]), floor(2, up, [room('洋室', 'bedroom', up)])]), exteriorById('hl-jolypat-grey'));
      const pos = (mb as unknown as { buckets: B }).buckets.get('ext.roof')?.pos ?? [];
      let n = 0;
      for (let u = 500; u <= 8500; u += 100)
        for (let v = 500; v <= 4500; v += 100) {
          const [x, y] = [3000 + u * c - v * s, 500 + u * s + v * c];
          for (let i = 0; i < pos.length; i += 9) {
            if (Math.min(pos[i + 1], pos[i + 4], pos[i + 7]) > 5) continue;
            const q = [0, 3, 6].map((k) => P(pos[i + k] * 1000, pos[i + k + 2] * 1000));
            const d = q.map((a, k) => { const e = q[(k + 1) % 3]; return (e.x - a.x) * (y - a.y) - (e.y - a.y) * (x - a.x); });
            if (!d.every((w) => w > 0) && !d.every((w) => w < 0)) continue;
            n++;
            break;
          }
        }
      return n;
    };
    const now = intrude();
    G.__NO_SLANT_SPLIT = true;
    expect(intrude()).toBeGreaterThan(now);
    expect(now).toBe(0);
  });
});
