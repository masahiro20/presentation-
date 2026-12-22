// 外の向きが途中で反対になる外壁を分ける: 1 本の長い壁が、離れの外壁（西が外）→ 両側とも部屋 → 中庭に面した壁（東が外）と続く家。
// 外の向きは壁 1 本に 1 つなので、反対向きの区間では室内の仕上げの面が外を向き、外から見ると外壁が抜けて見えた
import { afterEach, describe, expect, it } from 'vitest';
import { repairEnvelope } from '../src/parser/envelope';
import type { Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const room = (id: string, name: string, type: Room['type'], polygon: Vec2[]): Room => ({ id, name, type, polygon, area: 10, labelPos: polygon[0] });
const wall = (id: string, a: Vec2, b: Vec2, outsideSign?: 1 | -1): Wall => ({ id, a, b, thickness: 160, exterior: outsideSign != null, outsideSign, joinedA: true, joinedB: true });

/**
 * 外形: 離れ（x 5,000〜9,000 × y 0〜4,000）と母屋（x 0〜5,000 × y 1,500〜12,000）。中庭は x > 5,000・y > 4,000（外形の外）。
 * x = 5,000 の壁 1 本（y 0〜12,000）: y 0〜1,500 は西が外、1,500〜4,000 は両側とも部屋、4,000〜12,000 は東（中庭）が外。
 * 読み取りでは「東が外」の外壁 1 本になっている（長い方の向き）
 */
function build(): Floor {
  const outline = [P(5000, 0), P(9000, 0), P(9000, 4000), P(5000, 4000), P(5000, 12000), P(0, 12000), P(0, 1500), P(5000, 1500)];
  // a→b = (0,+1) のとき n = (-1, 0)。東（+x）が外 = outsideSign −1
  // 壁は角で厚みの半分だけ外形の外へ出ている（y −80 から）。その切れはしだけの壁は作らない
  const long = wall('W1', P(5000, -80), P(5000, 12000), -1);
  const others = [wall('W2', P(5000, 0), P(9000, 0), -1), wall('W3', P(9000, 0), P(9000, 4000), -1), wall('W4', P(9000, 4000), P(5000, 4000), -1), wall('W5', P(5000, 12000), P(0, 12000), -1), wall('W6', P(0, 12000), P(0, 1500), -1), wall('W7', P(0, 1500), P(5000, 1500), -1)];
  const openings: Opening[] = [{ id: 'O1', wallId: 'W1', kind: 'window', t0: 6080, t1: 8080, sill: 0, height: 2000, confidence: 0.9 } as Opening];
  const rooms = [room('R1', '土間', 'entrance', [P(5000, 0), P(9000, 0), P(9000, 4000), P(5000, 4000)]), room('R2', 'ＬＤＫ', 'ldk', [P(0, 1500), P(5000, 1500), P(5000, 12000), P(0, 12000)])];
  return { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls: [long, ...others], openings, rooms, stairs: [], outline: [outline] };
}
const outwardX = (w: Wall) => {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  return (-(w.b.y - w.a.y) / L) * (w.outsideSign ?? 0);
};
const onLine = (f: Floor) => f.walls.filter((w) => Math.abs(w.a.x - 5000) < 2 && Math.abs(w.b.x - 5000) < 2).sort((p, q) => Math.min(p.a.y, p.b.y) - Math.min(q.a.y, q.b.y));

afterEach(() => {
  delete (globalThis as { __NO_SPLIT_FLIPPED_EXTERIOR?: boolean }).__NO_SPLIT_FLIPPED_EXTERIOR;
});

describe('外の向きが途中で反対になる外壁', () => {
  it('向きごと・両側とも部屋の区間ごとに分ける。窓は自分の区間の壁に付け替える', () => {
    const f = build();
    const rep = repairEnvelope(f);
    expect(rep.split).toBe(1);
    const parts = onLine(f);
    expect(parts.length).toBe(3);
    // 離れの外壁（y 0〜1,500）: 西（−x）が外
    expect(parts[0].exterior).toBe(true);
    expect(outwardX(parts[0])).toBeLessThan(-0.9);
    expect(Math.abs(Math.max(parts[0].a.y, parts[0].b.y) - 1500)).toBeLessThanOrEqual(100);
    // 両側とも部屋（y 1,500〜4,000）: 内壁
    expect(parts[1].exterior).toBe(false);
    expect(parts[1].outsideSign).toBeUndefined();
    // 中庭に面した壁（y 4,000〜12,000）: 東（+x）が外
    expect(parts[2].exterior).toBe(true);
    expect(outwardX(parts[2])).toBeGreaterThan(0.9);
    const o = f.openings[0];
    expect(o.wallId).toBe(parts[2].id);
    const y0 = Math.min(parts[2].a.y, parts[2].b.y);
    expect(Math.round(y0 + o.t0)).toBe(6000);
    expect(Math.round(o.t1 - o.t0)).toBe(2000);
  });

  it('反対向きの区間が無い外壁（片側が外＋一部は両側とも部屋）は、今までどおり分けない', () => {
    const f = build();
    // 離れを無くす: x = 5,000 の壁は y 1,500 から。西が外になる区間が無い
    f.outline = [[P(0, 1500), P(9000, 1500), P(9000, 4000), P(5000, 4000), P(5000, 12000), P(0, 12000)]];
    f.walls[0] = wall('W1', P(5000, 1500), P(5000, 12000), -1);
    f.openings[0].t0 -= 1500;
    f.openings[0].t1 -= 1500;
    repairEnvelope(f);
    expect(onLine(f).length).toBe(1);
    expect(onLine(f)[0].exterior).toBe(true);
  });

  it('決まりを切ると分けない（直す前: 離れの外壁の区間も「東が外」のまま）', () => {
    (globalThis as { __NO_SPLIT_FLIPPED_EXTERIOR?: boolean }).__NO_SPLIT_FLIPPED_EXTERIOR = true;
    const f = build();
    repairEnvelope(f);
    const parts = onLine(f);
    expect(parts.length).toBe(1);
    expect(outwardX(parts[0])).toBeGreaterThan(0.9);
  });
});
