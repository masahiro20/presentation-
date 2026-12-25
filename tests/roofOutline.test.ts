// 片流れの屋根を、塊ごとに 1 つの軒先の外形で作る（入隅・小さな段・斜めの角・袖壁）。
// どれも合成の外形で確かめる（お客様の図面の座標は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildRoofs } from '../src/scene/roof';
import type { MeshBuilder } from '../src/scene/meshBuilder';
import { exteriorById } from '../src/styles/presets';
import { cleanLoop, cutLoop, diagCuts, groupLoops, smoothJogs, strayVertices, unionRects } from '../src/core/roofFootprint';
import { rectsOutline } from '../src/core/rects';
import type { BuildingModel, Floor, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const floor = (level: number, elevation: number, outline: Vec2[][], walls: Wall[] = []): Floor => ({ level, elevation, height: 2900, ceilingHeight: 2400, walls, openings: [], rooms: [], stairs: [], outline });
const model = (floors: Floor[]): BuildingModel => ({
  name: 't',
  floors,
  northAngleDeg: 0,
  report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} },
});
const style = exteriorById('hl-jolypat-grey');
const G = globalThis as { __NO_ROOF_OUTLINE?: boolean };
afterEach(() => {
  delete G.__NO_ROOF_OUTLINE;
});

const meshOf = (mb: MeshBuilder, key: string): THREE.Mesh | undefined => mb.build(() => new THREE.MeshBasicMaterial()).children.find((c) => c.name === key) as THREE.Mesh | undefined;
/** 屋根の面が図面座標 (xMm, yMm) の真上を覆っているか */
const roofCovers = (mb: MeshBuilder, xMm: number, yMm: number): boolean => {
  const mesh = meshOf(mb, 'ext.roof');
  if (!mesh) return false;
  const pos = mesh.geometry.getAttribute('position');
  const px = xMm / 1000;
  const pz = yMm / 1000;
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const [ax, az, bx, bz, cx, cz] = [pos.getX(i), pos.getZ(i), pos.getX(i + 1), pos.getZ(i + 1), pos.getX(i + 2), pos.getZ(i + 2)];
    const s = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
    const t = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
    const u = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
    if ((s >= -1e-6 && t >= -1e-6 && u >= -1e-6) || (s <= 1e-6 && t <= 1e-6 && u <= 1e-6)) return true;
  }
  return false;
};
/** 鼻隠しの板（四角 1 枚 = 頂点 6 つ）ごとの、平面で見た両端（mm に丸めた "x,z"） */
const fasciaEdges = (mb: MeshBuilder): [string, string][] => {
  const mesh = meshOf(mb, 'ext.fascia');
  if (!mesh) return [];
  const pos = mesh.geometry.getAttribute('position');
  const out: [string, string][] = [];
  for (let i = 0; i + 5 < pos.count; i += 6) {
    const ends = new Set<string>();
    for (let k = i; k < i + 6; k++) ends.add(`${Math.round(pos.getX(k) * 1000)},${Math.round(pos.getZ(k) * 1000)}`);
    const [a, b] = [...ends];
    if (ends.size === 2) out.push([a, b]);
  }
  return out;
};
/** 鼻隠しが切れずにひと回りしているか（どの端にも板がちょうど 2 枚つながる） */
const fasciaClosed = (mb: MeshBuilder): boolean => {
  const deg = new Map<string, number>();
  const edges = fasciaEdges(mb);
  for (const [a, b] of edges) {
    deg.set(a, (deg.get(a) ?? 0) + 1);
    deg.set(b, (deg.get(b) ?? 0) + 1);
  }
  return edges.length > 0 && [...deg.values()].every((n) => n === 2);
};

describe('片流れの屋根を 1 つの軒先の外形で作る', () => {
  it('L 字の家: 入隅でも鼻隠しがひと回りつながり、屋根の面は入隅の軒の帯まで覆う', () => {
    // 10m × 8m から北東の 4m × 3m を欠いた L 字
    const L: Vec2[] = [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 3000 },
      { x: 10000, y: 3000 },
      { x: 10000, y: 8000 },
      { x: 0, y: 8000 },
    ];
    const m = model([floor(1, 500, [L])]);
    const r = buildRoofs(m, style, 'shed', 0.5);
    expect(fasciaClosed(r.mb)).toBe(true);
    // 軒先の外形は 6 辺（L 字のまま外へ出した形）。四角ごとに作っていた頃は、四角の境で鼻隠しが切れていた
    expect(fasciaEdges(r.mb).length).toBe(6);
    expect(roofCovers(r.mb, 6050, 2950)).toBe(true); // 入隅のすぐ外（軒の帯）
    expect(roofCovers(r.mb, 8000, 1500)).toBe(false); // 欠いた所の中は覆わない
    expect(roofCovers(r.mb, 3000, 4000)).toBe(true);
  });
  it('外壁の 300mm 未満の段は、軒先をまっすぐ通す（壁はそのまま）', () => {
    // 東の壁が途中で 280mm だけ引っ込む家
    const o: Vec2[] = [
      { x: 0, y: 0 },
      { x: 9000, y: 0 },
      { x: 9000, y: 4000 },
      { x: 8720, y: 4000 },
      { x: 8720, y: 8000 },
      { x: 0, y: 8000 },
    ];
    const r = buildRoofs(model([floor(1, 500, [o])]), style, 'shed', 0.5);
    expect(fasciaClosed(r.mb)).toBe(true);
    expect(fasciaEdges(r.mb).length).toBe(4); // 段の無い四角い軒先
    expect(roofCovers(r.mb, 8900, 6000)).toBe(true); // 引っ込んだ壁の外も、同じ屋根の下
    // 600mm の段はならさない（図面どおりの段）
    const o2 = o.map((p) => (p.x === 8720 ? { ...p, x: 8400 } : p));
    const r2 = buildRoofs(model([floor(1, 500, [o2])]), style, 'shed', 0.5);
    expect(fasciaEdges(r2.mb).length).toBe(6);
    expect(fasciaClosed(r2.mb)).toBe(true);
    expect(roofCovers(r2.mb, 8900, 6000)).toBe(false);
  });
  it('外形から 1m 出る袖壁がある家でも、屋根の縁は外壁の面より外で終わり、袖壁の先端まで覆う', () => {
    const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 160, exterior: true }) as Wall;
    const walls = [
      wall('n', { x: 0, y: 0 }, { x: 7000, y: 0 }),
      wall('e', { x: 7000, y: -960 }, { x: 7000, y: 9000 }),
      wall('s', { x: 7000, y: 9000 }, { x: 0, y: 9000 }),
      wall('w', { x: 0, y: 9000 }, { x: 0, y: 0 }),
    ];
    const m = model([floor(1, 500, [rect(0, 0, 7000, 9000)], walls)]);
    const g = globalThis as { __NO_SLEEVE_STRAY?: boolean; __NO_ROOF_MIN_OUT?: boolean };
    const r = buildRoofs(m, style, 'shed', 0.5);
    expect(roofCovers(r.mb, -85, 4500)).toBe(true); // 西の外壁の面（芯から 80）のすぐ外
    expect(roofCovers(r.mb, 7000, -950)).toBe(true); // 袖壁の先端
    expect(roofCovers(r.mb, 3000, -500)).toBe(false); // 袖壁の脇は覆わない
    expect(roofCovers(r.mb, 7000, -1000)).toBe(false); // 袖壁の先に、屋根だけの箱が載らない
    g.__NO_SLEEVE_STRAY = true;
    g.__NO_ROOF_MIN_OUT = true;
    try {
      expect(roofCovers(buildRoofs(m, style, 'shed', 0.5).mb, -85, 4500)).toBe(false); // 元は壁の面より内側で止まっていた
    } finally {
      delete g.__NO_SLEEVE_STRAY;
      delete g.__NO_ROOF_MIN_OUT;
    }
  });
  it('切妻・寄棟でも、屋根の縁は外壁の面より外で終わる', () => {
    const o = rect(0, 0, 7000, 9000);
    const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 160, exterior: true }) as Wall;
    const m = model([floor(1, 500, [o], o.map((p, i) => wall(`w${i}`, p, o[(i + 1) % 4])))]);
    const g = globalThis as { __NO_ROOF_MIN_OUT?: boolean };
    for (const kind of ['gable', 'hip'] as const) {
      const r = buildRoofs(m, style, kind, 3);
      for (const [x, y] of [[-85, 4500], [7085, 4500], [3400, -85], [3400, 9085]]) expect(roofCovers(r.mb, x, y)).toBe(true);
      g.__NO_ROOF_MIN_OUT = true;
      try {
        expect(roofCovers(buildRoofs(m, style, kind, 3).mb, -85, 4500)).toBe(false);
      } finally {
        delete g.__NO_ROOF_MIN_OUT;
      }
    }
  });
  it('外壁の面から 10cm ほど出るだけの短い壁の上には、屋根の出っ張りを作らない', () => {
    const o = rect(0, 0, 7000, 9000);
    const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 160, exterior: true }) as Wall;
    const walls = [...o.map((p, i) => wall(`w${i}`, p, o[(i + 1) % 4])), wall('stub', { x: 2000, y: -180 }, { x: 2000, y: 60 })];
    const r = buildRoofs(model([floor(1, 500, [o], walls)]), style, 'shed', 0.5);
    expect(roofCovers(r.mb, 2000, -150)).toBe(false);
    expect(fasciaEdges(r.mb).length).toBe(4);
  });
  it('斜めの角: 鼻隠しは角を斜めにつなぎ、斜めの壁の先へ伸びる袖壁の先端まで屋根で覆う', () => {
    // 北西の角を 1820 × 1820 で斜めに落とした家。北と西の外壁は、斜めの壁の端から 455 先まで伸びる（袖壁）
    const o: Vec2[] = [
      { x: 1820, y: 0 },
      { x: 9000, y: 0 },
      { x: 9000, y: 8000 },
      { x: 0, y: 8000 },
      { x: 0, y: 1820 },
    ];
    const wall = (id: string, a: Vec2, b: Vec2): Wall => ({ id, a, b, thickness: 150, exterior: true }) as Wall;
    const walls = [
      wall('n', { x: 1365, y: 0 }, { x: 9000, y: 0 }),
      wall('e', { x: 9000, y: 0 }, { x: 9000, y: 8000 }),
      wall('s', { x: 9000, y: 8000 }, { x: 0, y: 8000 }),
      wall('w', { x: 0, y: 8000 }, { x: 0, y: 1365 }),
      wall('d', { x: 0, y: 1820 }, { x: 1820, y: 0 }),
    ];
    const r = buildRoofs(model([floor(1, 500, [o], walls)]), style, 'shed', 0.5);
    expect(fasciaClosed(r.mb)).toBe(true);
    expect(fasciaEdges(r.mb).length).toBe(5); // 四角の 4 辺 ＋ 斜めの 1 辺
    expect(roofCovers(r.mb, 1400, 0)).toBe(true); // 北の袖壁の先端
    expect(roofCovers(r.mb, 0, 1400)).toBe(true); // 西の袖壁の先端
    expect(roofCovers(r.mb, 200, 200)).toBe(false); // 落とした角の外は覆わない
    // 元の作り方（切り替え）でも作れる
    G.__NO_ROOF_OUTLINE = true;
    expect(() => buildRoofs(model([floor(1, 500, [o], walls)]), style, 'shed', 0.5)).not.toThrow();
  });
  it('上の階の脇から斜めに出る下屋: 斜めの辺の切り落としが上の階の所に掛かっても、屋根は斜めの壁から軒の出までで止まる', () => {
    // 1 階 = 上の 8,000 × 5,000（2 階が載る）＋ その下に、左の辺が斜めの下屋（左上が 2 階の角に入隅で取り付く）
    const o1: Vec2[] = [
      { x: 0, y: 0 },
      { x: 8000, y: 0 },
      { x: 8000, y: 9000 },
      { x: 3600, y: 9000 },
      { x: 2900, y: 5000 },
      { x: 0, y: 5000 },
    ];
    const r = buildRoofs(model([floor(1, 500, [o1]), floor(2, 3400, [rect(0, 0, 8000, 5000)])]), style, 'shed', 0.5);
    // 斜めの壁の外 1m（軒の出は 100）には屋根が無い。斜めの辺の格子に入れた升目がそのまま残ると、
    // 斜めの壁から 2.5m 以上外（2 階の角の真下の左）まで下屋が張り出していた
    expect(roofCovers(r.mb, 2000, 6000)).toBe(false);
    expect(roofCovers(r.mb, 500, 5600)).toBe(false);
    // 下屋そのもの・斜めの壁の際は覆う
    expect(roofCovers(r.mb, 5000, 7000)).toBe(true);
    expect(roofCovers(r.mb, 3300, 7000)).toBe(true);
  });

  it('下屋が上の階を囲む家: 屋根は上の階の所だけ穴のあいた 1 枚で、外周と穴のどちらの鼻隠しもつながる', () => {
    const m = model([floor(1, 500, [rect(0, 0, 12000, 9000)]), floor(2, 3400, [rect(3000, 2000, 9000, 7000)])]);
    const r = buildRoofs(m, style, 'shed', 0.5);
    expect(roofCovers(r.mb, 1000, 4500)).toBe(true);
    expect(roofCovers(r.mb, 11000, 4500)).toBe(true);
    expect(roofCovers(r.mb, 6000, 500)).toBe(true);
    expect(roofCovers(r.mb, 6000, 8500)).toBe(true);
  });
  it('平面図から読んだ屋根（source = plan）: 外形の外（ポーチの上）まで 1 枚で覆い、上の階の中には掛けない', () => {
    const m = model([floor(1, 500, [rect(0, 0, 12000, 8000)]), floor(2, 3400, [rect(5000, 0, 12000, 6000)])]);
    // 西へ 1.4m・北へ 1m 出て、上の階の南を通る屋根
    const loop: Vec2[] = [
      { x: -1400, y: -1000 },
      { x: 5000, y: -1000 },
      { x: 5000, y: 0 },
      { x: 12000, y: 0 },
      { x: 12000, y: 8100 },
      { x: -1400, y: 8100 },
    ];
    m.roofPatches = [{ id: 'P1-1', level: 1, at: { x: 1000, y: 1000 }, loop, kind: 'shed', high: 'e', source: 'plan' }];
    const r = buildRoofs(m, style, 'shed', 0.5);
    expect(roofCovers(r.mb, -1000, -500)).toBe(true);
    expect(roofCovers(r.mb, 2000, 7000)).toBe(true);
    expect(roofCovers(r.mb, 8000, 7000)).toBe(true);
    // 軒先は図面の線そのもの（さらに軒を足さない）
    expect(roofCovers(r.mb, -1450, 4000)).toBe(false);
    const xs = fasciaEdges(r.mb).flatMap(([a, b]) => [a, b]).map((s) => Number(s.split(',')[0]));
    expect(Math.min(...xs)).toBe(-1400);
  });
});

describe('軒先の外形の部品（core/roofFootprint）', () => {
  it('strayVertices: 外形から limit より遠い軒先の頂点を数える（これがあると、その塊は四角ごとの作り方に戻す）', () => {
    const o = [rect(0, 0, 6000, 4000)];
    expect(strayVertices([rect(-100, -100, 6100, 4100)], o, 600)).toBe(0);
    expect(strayVertices([[...rect(-100, -100, 6100, 4100).slice(0, 3), { x: -900, y: 4100 }]], o, 600)).toBe(1);
  });

  it('cleanLoop: 重なった点・一直線の点・行って戻るだけのとげを除く', () => {
    const l = [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 1000, y: 1000 },
      { x: 1500, y: 1000 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ];
    expect(cleanLoop(l)).toEqual([
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ]);
  });

  it('smoothJogs: 幅 300 未満の列の欠けを埋める。広い欠けは埋めない', () => {
    // x: 0〜8720 は全部屋根、8720〜9000（幅 280）は上半分だけ屋根
    const xs = [0, 8720, 9000];
    const zs = [0, 4000, 8000];
    const mask = new Uint8Array([1, 1, 1, 0]); // (i, j) = j * nx + i
    expect(smoothJogs(xs, zs, mask, () => true, 300)).toBe(1);
    expect([...mask]).toEqual([1, 1, 1, 1]);
    const wide = new Uint8Array([1, 1, 1, 0]);
    expect(smoothJogs([0, 8400, 9000], zs, wide, () => true, 300)).toBe(0);
    expect([...wide]).toEqual([1, 1, 1, 0]);
  });
  it('unionRects → rectsOutline: 重なる四角をまとめて 1 つの外形にする', () => {
    const loops = rectsOutline(unionRects([
      { minX: 0, minY: 0, maxX: 6000, maxY: 8000 },
      { minX: 5000, minY: 3000, maxX: 10000, maxY: 8000 },
      { minX: -100, minY: -100, maxX: 6100, maxY: 100 },
    ]));
    expect(loops.length).toBe(1);
    const g = groupLoops(loops);
    expect(g.length).toBe(1);
    expect(g[0].holes.length).toBe(0);
  });
  it('diagCuts / cutLoop: 斜めの辺の外へ出た角を、斜めの線で落とす', () => {
    const o: Vec2[] = [
      { x: 1820, y: 0 },
      { x: 9000, y: 0 },
      { x: 9000, y: 8000 },
      { x: 0, y: 8000 },
      { x: 0, y: 1820 },
    ];
    const cuts = diagCuts([o], 100, 100);
    expect(cuts.length).toBe(1);
    const sq = rect(-100, -100, 9100, 8100);
    const res = cutLoop(sq, cuts[0]);
    expect(res.cut).toBe(true);
    expect(res.loop.length).toBe(5);
    // 落とした角（-100, -100）は残らない
    expect(res.loop.some((p) => Math.abs(p.x + 100) < 1 && Math.abs(p.y + 100) < 1)).toBe(false);
  });
});
