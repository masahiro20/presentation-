// 上の階の平面図に描かれた、下の階の屋根の線（はぜの並び）を読む。
// どれも合成の線で確かめる（お客様の図面の座標は使わない）
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlanRoofs, findSeams, readPlanRoofs } from '../src/parser/planRoof';
import type { Seg } from '../src/parser/walls';
import type { Floor, RoofPatch, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const floor = (level: number, elevation: number, outline: Vec2[][]): Floor => ({ level, elevation, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline });
const seg = (ax: number, ay: number, bx: number, by: number, o: Partial<Seg> = {}): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.18, dashed: false, source: 'stroke', ...o });
/** 1 階 12m × 8m、2 階は東の 7m × 6m（北東の角をそろえる） */
const floors = () => [floor(1, 500, [rect(0, 0, 12000, 8000)]), floor(2, 3400, [rect(5000, 0, 12000, 6000)])];
/**
 * 2 階の図に描いた 1 階の屋根: はぜは東西の向き（2 本線・間隔 333）。西へ 1.4m、北へ 1m 出て、2 階の南も通る。
 * 2 階の所では、はぜは 2 階の壁で止まる
 */
const roofSegs = (pitch = 333): Seg[] => {
  const out: Seg[] = [];
  for (let y = -1000 + pitch; y < 8100 - 20; y += pitch) {
    const x1 = y > 6050 ? 12100 : 5000;
    out.push(seg(-1400, y - 5, x1, y - 5), seg(-1400, y + 5, x1, y + 5));
  }
  // 屋根の端の線（北・南・西・東）
  out.push(seg(-1400, -1000, 5000, -1000), seg(-1400, 8100, 12100, 8100), seg(-1400, -1000, -1400, 8100), seg(12100, 6050, 12100, 8100));
  return out;
};
const G = globalThis as { __NO_PLAN_ROOF?: boolean };
afterEach(() => {
  delete G.__NO_PLAN_ROOF;
});
const bbox = (loop: Vec2[]) => ({ minX: Math.min(...loop.map((p) => p.x)), maxX: Math.max(...loop.map((p) => p.x)), minY: Math.min(...loop.map((p) => p.y)), maxY: Math.max(...loop.map((p) => p.y)) });

describe('readPlanRoofs', () => {
  it('はぜの並びから、屋根の範囲（外形の外まで）と流れの軸を読む', () => {
    const fs = floors();
    const roofs = readPlanRoofs(fs, (f) => (f.level === 2 ? roofSegs() : []));
    expect(roofs.length).toBe(1);
    const r = roofs[0];
    expect(r.level).toBe(1);
    expect(r.fromLevel).toBe(2);
    expect(r.seam).toBe('x');
    expect(r.pitch).toBe(333);
    expect(r.lines).toBeGreaterThanOrEqual(20);
    expect(bbox(r.loop)).toEqual({ minX: -1400, maxX: 12100, minY: -1000, maxY: 8100 });
    // 北へ出るのは 2 階の西だけ（2 階の北は 2 階の壁のまま）
    expect(r.loop.some((p) => p.x === 5000 && p.y === -1000)).toBe(true);
  });
  it('図の座標がモデルとずれていても、ずらし量を足して読む', () => {
    const fs = floors();
    const moved = roofSegs().map((s) => ({ ...s, a: { x: s.a.x + 30000, y: s.a.y + 7000 }, b: { x: s.b.x + 30000, y: s.b.y + 7000 } }));
    const roofs = readPlanRoofs(fs, (f) => (f.level === 2 ? moved : []), { x: -30000, y: -7000 });
    expect(roofs.length).toBe(1);
    expect(bbox(roofs[0].loop).minX).toBe(-1400);
  });
  it('屋根ではない等間隔の線は読まない: 板の目地（間隔 120）・縦横の目地（タイル）・建物から離れた所・破線', () => {
    const fs = floors();
    // デッキの板（間隔 120）
    const deck: Seg[] = [];
    for (let y = 6100; y < 8000; y += 120) deck.push(seg(0, y, 4500, y));
    expect(readPlanRoofs(fs, (f) => (f.level === 2 ? deck : []))).toEqual([]);
    // タイル（縦横どちらも 333）
    const tile: Seg[] = [];
    for (let y = 200; y < 7900; y += 333) tile.push(seg(0, y, 4800, y));
    for (let x = 200; x < 4800; x += 333) tile.push(seg(x, 0, x, 8000));
    expect(readPlanRoofs(fs, (f) => (f.level === 2 ? tile : []))).toEqual([]);
    // 建物の外（駐車場の目地）: 下の階の上に載っていない
    const far: Seg[] = [];
    for (let y = 9000; y < 10400; y += 333) far.push(seg(0, y, 12000, y));
    expect(readPlanRoofs(fs, (f) => (f.level === 2 ? far : []))).toEqual([]);
    // 破線（上の階の図に描く、下の階の見え隠れの線）
    expect(readPlanRoofs(fs, (f) => (f.level === 2 ? roofSegs().map((s) => ({ ...s, dashed: true })) : []))).toEqual([]);
    // 本数が少ない
    expect(readPlanRoofs(fs, (f) => (f.level === 2 ? roofSegs().slice(0, 8) : []))).toEqual([]);
  });
  it('切り替え（__NO_PLAN_ROOF）で読まない', () => {
    G.__NO_PLAN_ROOF = true;
    expect(readPlanRoofs(floors(), (f) => (f.level === 2 ? roofSegs() : []))).toEqual([]);
  });
  it('findSeams: 2 本線のはぜを 1 本に数え、同じ位置の近くにある別の線（寸法線など）に邪魔されない', () => {
    const lines = [];
    for (let k = 0; k < 10; k++) lines.push({ c: k * 455 - 4, lo: 0, hi: 5000 }, { c: k * 455 + 4, lo: 0, hi: 5000 });
    // はぜのすぐ近く（20mm）にある、離れた所の短い線
    lines.push({ c: 3 * 455 + 20, lo: 9000, hi: 10500 }, { c: 7 * 455 - 18, lo: 9000, hi: 10500 });
    const f = findSeams(lines)!;
    expect(f).not.toBeNull();
    expect(f.seams.length).toBe(10);
    expect(Math.round(f.pitch)).toBe(455);
    expect(f.rest.length).toBe(2);
  });
});

describe('applyPlanRoofs', () => {
  const read = () => {
    const fs = floors();
    return { fs, roofs: readPlanRoofs(fs, (f) => (f.level === 2 ? roofSegs() : [])) };
  };
  it('片流れの手直しになる: 高い側は、はぜの向きで上の階のある側', () => {
    const { fs, roofs } = read();
    const m: { floors: Floor[]; roofPatches?: RoofPatch[] } = { floors: fs };
    const res = applyPlanRoofs(m, roofs, 0);
    expect(res.added).toBe(1);
    const p = m.roofPatches![0];
    expect(p).toMatchObject({ id: 'P1-1', level: 1, kind: 'shed', high: 'e', source: 'plan' });
    expect(p.pitch).toBeUndefined(); // 勾配は平面図に無い
    expect(res.notes[0]).toContain('東が高い');
    // 読み直しても増えない
    expect(applyPlanRoofs(m, roofs, 0).added).toBe(1);
    expect(m.roofPatches!.length).toBe(1);
  });
  it('立面図から読んだ同じ下屋の勾配があれば使い、上の階をあとで動かしたら屋根の線も同じだけ動く', () => {
    const { fs, roofs } = read();
    const m: { floors: Floor[]; roofPatches?: RoofPatch[] } = { floors: fs, roofPatches: [{ id: 'E1-1', level: 1, at: { x: 2000, y: 4000 }, kind: 'shed', high: 'e', pitch: 1, source: 'elevation' }] };
    fs[1].outline = [rect(5000, 100, 12000, 6100)]; // 重ね位置の検算で 100 動いた
    applyPlanRoofs(m, roofs, 0);
    const p = m.roofPatches!.find((x) => x.source === 'plan')!;
    expect(p.pitch).toBe(1);
    expect(bbox(p.loop!).minY).toBe(-900);
  });
  it('流れの向きを決められないとき（上の階が、はぜの向きの真ん中にある）は入れずに、その旨を出す', () => {
    const fs = [floor(1, 500, [rect(0, 0, 12000, 8000)]), floor(2, 3400, [rect(3000, 0, 9000, 6000)])];
    const segs: Seg[] = [];
    for (let y = 6200; y < 8000; y += 333) segs.push(seg(-100, y, 12100, y));
    for (let y = 150; y < 6000; y += 333) segs.push(seg(-100, y, 3000, y), seg(9000, y, 12100, y));
    const roofs = readPlanRoofs(fs, (f) => (f.level === 2 ? segs : []));
    expect(roofs.length).toBe(1);
    const m: { floors: Floor[]; roofPatches?: RoofPatch[] } = { floors: fs };
    const res = applyPlanRoofs(m, roofs, 0);
    expect(res.added).toBe(0);
    expect(m.roofPatches).toBeUndefined();
    expect(res.notes[0]).toContain('決められない');
  });
  it('手で描いた屋根がすでにある階は触らない', () => {
    const { fs, roofs } = read();
    const m: { floors: Floor[]; roofPatches?: RoofPatch[] } = { floors: fs, roofPatches: [{ id: 'u', level: 1, at: { x: 2000, y: 4000 }, loop: rect(0, 0, 5000, 8000), kind: 'flat' }] };
    expect(applyPlanRoofs(m, roofs, 0).added).toBe(0);
    expect(m.roofPatches!.length).toBe(1);
  });
});
