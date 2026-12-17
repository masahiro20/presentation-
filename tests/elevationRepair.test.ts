import { describe, expect, it, vi } from 'vitest';
import type { BuildingModel, Floor, Opening, Room, Wall } from '../src/core/types';
import { REPAIR_MAX_ROUNDS } from '../src/core/repair';
import { parseSample } from './pdfNode';

// 「直したら別の所が悪くなった」を作るためのつまみ（読み取りの見比べを、悪くなったと答えさせる）
const gate = vi.hoisted(() => ({ worse: false }));
vi.mock('../src/parser/readingGate', async (orig) => {
  const real = await orig<typeof import('../src/parser/readingGate')>();
  return { ...real, compareReadings: (...a: Parameters<typeof real.compareReadings>) => (gate.worse ? { ...real.compareReadings(...a), worse: true } : real.compareReadings(...a)) };
});

import { cellsOutline, elevationRepairMessage, elevationRepairsOf, repairElevation, undoElevationRepair } from '../src/scene/elevationRepair';

const X = 7280;
const Y = 5460;
/** 四角い総 2 階の家（各階: 外壁 4 枚・部屋 1 つ・南の窓 1 つ） */
function box(): BuildingModel {
  const floor = (level: number): Floor => {
    const c = [
      { x: 0, y: 0 },
      { x: X, y: 0 },
      { x: X, y: Y },
      { x: 0, y: Y },
    ];
    const walls: Wall[] = c.map((a, i) => {
      const b = c[(i + 1) % 4];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      // 外向き = (−dy, dx)·sign が、家の中心から離れる向き
      const n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
      const out = n.x * ((a.x + b.x) / 2 - X / 2) + n.y * ((a.y + b.y) / 2 - Y / 2) > 0 ? 1 : -1;
      return { id: `F${level}-W${i + 1}`, a, b, thickness: 160, exterior: true, outsideSign: out } as Wall;
    });
    const openings: Opening[] = [{ id: `F${level}-O1`, wallId: `F${level}-W3`, kind: 'window', t0: 2000, t1: 3690, sill: 900, height: 1100 } as Opening];
    const rooms: Room[] = [{ id: `F${level}-R1`, name: level === 1 ? 'LDK' : '洋室', type: level === 1 ? 'ldk' : 'bedroom', polygon: c, area: (X * Y) / 1e6, labelPos: { x: X / 2, y: Y / 2 } } as Room];
    return { level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls, openings, rooms, stairs: [], outline: [c] } as unknown as Floor;
  };
  return { name: 't', floors: [floor(1), floor(2)], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
}
const shape = (m: BuildingModel) => JSON.stringify(m.floors) + JSON.stringify(m.roofPatches ?? null);
const all = (m: BuildingModel) => JSON.stringify(m);

describe('成り立たない所の自動修正（立面を起こしたとき）', () => {
  it('成り立っている家は、何も変えない・何も残さない', () => {
    const m = box();
    const pre = all(m);
    const r = repairElevation(m);
    expect(r.repairs).toEqual([]);
    expect(r.left).toEqual([]);
    expect(r.changed).toBe(false);
    expect(all(m)).toBe(pre);
    expect(elevationRepairMessage(r)).toBeNull();
  });

  it('読み込んだ見本の図面（今正しく出ている家）を変えない', async () => {
    const m = await parseSample('sample_house_A3.pdf');
    const pre = shape(m);
    const r = repairElevation(m);
    expect(r.repairs).toEqual([]);
    expect(shape(m)).toBe(pre);
  });

  it('外壁が 1 枚抜けていたら、外形の線に沿って壁を足す。記録が残り、取り消すと元に戻り、取り消したものは直し直さない', () => {
    const m = box();
    m.floors[0].walls = m.floors[0].walls.filter((w) => w.id !== 'F1-W2');
    const broken = shape(m);
    const r = repairElevation(m);
    expect(r.before.wallHoles).toBeGreaterThan(0);
    expect(r.after.wallHoles).toBe(0);
    expect(r.changed).toBe(true);
    expect(r.rounds).toBeLessThanOrEqual(REPAIR_MAX_ROUNDS);
    expect(r.repairs).toHaveLength(1);
    expect(r.repairs[0]).toMatchObject({ stage: 'elevation', kind: 'wall-gap', level: 1 });
    expect(r.repairs[0].label && r.repairs[0].evidence.length && r.repairs[0].before && r.repairs[0].after).toBeTruthy();
    // 足した壁は、抜けていた辺（x = X の線）に乗っている
    const added = m.floors[0].walls.find((w) => w.id.startsWith('rep-w'))!;
    expect(added.exterior).toBe(true);
    expect([added.a.x, added.b.x]).toEqual([X, X]);
    expect(Math.abs(added.b.y - added.a.y)).toBe(Y);
    // モデルに残る（一覧につなぐ先）
    expect(elevationRepairsOf(m).repairs.map((x) => x.id)).toEqual([r.repairs[0].id]);
    expect(elevationRepairMessage(r)!.text).toContain('自動で直しました: 外壁の抜け 1 か所（図面読込で確認できます）');

    // 取り消す: 跡を残さず元の形へ
    expect(undoElevationRepair(m, r.repairs[0].id)).toBe(true);
    expect(shape(m)).toBe(broken);
    expect(elevationRepairsOf(m).repairs[0].undone).toBe(true);
    // もう一度回しても、取り消したものは直さない
    const again = repairElevation(m);
    expect(again.repairs).toEqual([]);
    expect(shape(m)).toBe(broken);
  });

  it('屋根が無い（立面から「架けない」とした所が、室内の上だった）なら、屋根を戻す。取り消せる', () => {
    const m = box();
    m.roofPatches = [{ id: 'e1', level: 2, at: { x: X / 2, y: Y / 2 }, omit: true, source: 'elevation', rect: { minX: -2000, minY: -2000, maxX: X + 2000, maxY: Y + 2000 } }] as BuildingModel['roofPatches'];
    const broken = shape(m);
    const r = repairElevation(m);
    expect(r.before.roofHoles).toBeGreaterThan(0);
    expect(r.after.roofHoles).toBe(0);
    expect(r.repairs.map((x) => x.kind)).toEqual(['roof-hole']);
    for (const x of r.repairs.slice().reverse()) undoElevationRepair(m, x.id);
    expect(shape(m)).toBe(broken);
  });

  it('設計士が「屋根を架けない」とした所は、直さずに理由を添えて残す', () => {
    const m = box();
    m.roofPatches = [{ id: 'u1', level: 2, at: { x: X / 2, y: Y / 2 }, omit: true, rect: { minX: -2000, minY: -2000, maxX: X + 2000, maxY: Y + 2000 } }] as BuildingModel['roofPatches'];
    const pre = shape(m);
    const r = repairElevation(m);
    expect(r.repairs).toEqual([]);
    expect(shape(m)).toBe(pre);
    expect(r.left.some((l) => l.stage === 'elevation' && l.kind === 'roof-hole' && l.reason.length > 0)).toBe(true);
    expect(elevationRepairsOf(m).left.length).toBe(r.left.length);
    expect(elevationRepairMessage(r)!.text).toContain('自動で直さない理由');
  });

  it('階と階の高さが食い違っていたら、積み直す。取り消せる', () => {
    const m = box();
    m.floors[1].elevation += 450;
    const broken = shape(m);
    const r = repairElevation(m);
    expect(r.before.levelGaps).toBe(1);
    expect(r.after.levelGaps).toBe(0);
    expect(m.floors[1].elevation).toBe(m.floors[0].elevation + m.floors[0].height);
    expect(r.repairs[0]).toMatchObject({ stage: 'elevation', kind: 'level-gap' });
    undoElevationRepair(m, r.repairs[0].id);
    expect(shape(m)).toBe(broken);
  });

  it('直すとほかが悪くなる直しは採らない: 跡を残さず戻し、直さなかった所として理由を残す', () => {
    const m = box();
    m.floors[0].walls = m.floors[0].walls.filter((w) => w.id !== 'F1-W2');
    const broken = shape(m);
    gate.worse = true;
    try {
      const r = repairElevation(m);
      expect(r.repairs).toEqual([]);
      expect(r.changed).toBe(false);
      expect(shape(m)).toBe(broken);
      expect(r.left.some((l) => l.kind === 'wall-gap' && l.reason.length > 0)).toBe(true);
      expect(elevationRepairsOf(m).repairs).toEqual([]);
    } finally {
      gate.worse = false;
    }
  });

  it('屋根の穴の格子点から、覆う形（外周の多角形）を作る', () => {
    const cells: number[][] = [];
    for (let x = 0; x <= 1400; x += 700) for (let y = 0; y <= 700; y += 700) cells.push([x, y]);
    const loop = cellsOutline(cells, 350)!;
    const xs = loop.map((p) => p.x);
    const ys = loop.map((p) => p.y);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([-350, 1750, -350, 1050]);
  });
});
