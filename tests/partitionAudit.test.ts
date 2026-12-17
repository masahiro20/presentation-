// 間取りの壁（内壁も）が 3D に立っているかの点検（scripts/audit の一括点検・アプリの点検用フック）:
// 外壁の点検（auditEnvelopeOf）は外形の線の上しか見ないので、間仕切りが 3D に無くて隣の部屋が丸見え、を拾えなかった
import { describe, expect, it } from 'vitest';
import type { BuildingModel, Floor, Opening, Room, Wall } from '../src/core/types';
import { buildProbe } from '../src/scene/elevationRepair';
import { auditPartitionsOf } from '../src/scene/selfCheck';

const X = 7280;
const Y = 5460;
const P = (x: number, y: number) => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const room = (id: string, name: string, type: Room['type'], poly: { x: number; y: number }[]): Room => ({ id, name, type, polygon: poly, area: 10, labelPos: poly[0] }) as unknown as Room;

/** 四角い平屋を真ん中の間仕切り（W5）で 2 部屋に分ける。右の部屋の種類を変えられる */
function house(right: Room['type'] = 'bedroom', ops: Opening[] = []): BuildingModel {
  const c = rect(0, 0, X, Y);
  const walls: Wall[] = c.map((a, i) => {
    const b = c[(i + 1) % 4];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
    const out = n.x * ((a.x + b.x) / 2 - X / 2) + n.y * ((a.y + b.y) / 2 - Y / 2) > 0 ? 1 : -1;
    return { id: `W${i + 1}`, a, b, thickness: 160, exterior: true, outsideSign: out } as Wall;
  });
  walls.push({ id: 'W5', a: P(3640, 0), b: P(3640, Y), thickness: 120, exterior: false } as Wall);
  const rooms = [room('R1', 'LDK', 'ldk', rect(0, 0, 3640, Y)), room('R2', '右', right, rect(3640, 0, X, Y))];
  const f = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls, openings: ops, rooms, stairs: [], outline: [c] } as unknown as Floor;
  return { name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
}

describe('間取りの壁が 3D に立っているか（auditPartitionsOf）', () => {
  it('間取りどおりに作った 3D では抜けが 0', () => {
    const m = house();
    const r = auditPartitionsOf(m, buildProbe(m).targets);
    expect(r.samples).toBeGreaterThan(20);
    expect(r.missing).toEqual([]);
  });

  it('間仕切りが 3D に無い（間仕切りを抜いたモデルで作った 3D）と、その壁の長さだけ抜けとして数える', () => {
    const m = house();
    const without = JSON.parse(JSON.stringify(m)) as BuildingModel;
    without.floors[0].walls = without.floors[0].walls.filter((w) => w.id !== 'W5');
    const r = auditPartitionsOf(m, buildProbe(without).targets);
    expect(r.missing.map((x) => x.wallId)).toEqual(['W5']);
    expect(r.missing[0].len).toBeGreaterThan(4);
  });

  it('外壁が 3D に無いのも数える', () => {
    const m = house();
    const without = JSON.parse(JSON.stringify(m)) as BuildingModel;
    without.floors[0].walls = without.floors[0].walls.filter((w) => w.id !== 'W1');
    expect(auditPartitionsOf(m, buildProbe(without).targets).missing.map((x) => x.wallId)).toContain('W1');
  });

  it('窓・戸・建具なしの開口の所と、吹抜の手すりになる縁は数えない', () => {
    const open = { id: 'O1', wallId: 'W5', kind: 'open', t0: 400, t1: 5000, sill: 0, height: 2000 } as Opening;
    const m = house('ldk', [open]);
    expect(auditPartitionsOf(m, buildProbe(m).targets).missing).toEqual([]);
    const v = house('void');
    const without = JSON.parse(JSON.stringify(v)) as BuildingModel;
    without.floors[0].walls = without.floors[0].walls.filter((w) => w.id !== 'W5');
    expect(auditPartitionsOf(v, buildProbe(without).targets).missing.filter((x) => x.wallId === 'W5')).toEqual([]);
  });
});
