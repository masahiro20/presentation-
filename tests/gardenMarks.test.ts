import { afterEach, describe, expect, it } from 'vitest';
import { detectSymbols } from '../src/parser/symbols';
import { isCompass, notedTrees, readTreeMarks, treesOnSite } from '../src/parser/treeSymbols';
import { openWallsAtLattices, readExteriorLattices } from '../src/parser/exteriorLattice';
import { exteriorStepUnknowns } from '../src/core/exteriorUnknown';
import type { Seg } from '../src/parser/walls';
import type { BuildingModel, Floor, Vec2 } from '../src/core/types';

const G = globalThis as { __NO_TREE_SYMBOLS?: boolean; __NO_EXT_LATTICE?: boolean };
afterEach(() => {
  delete G.__NO_TREE_SYMBOLS;
  delete G.__NO_EXT_LATTICE;
});
const seg = (ax: number, ay: number, bx: number, by: number): Seg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, width: 0.12, dashed: false, source: 'stroke' });
const at = (c: Vec2, r: number, a: number): Vec2 => ({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });

/** 毛並みの輪（中心を向く短い線） */
const furRing = (c: Vec2, r: number, n = 40): Seg[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const p = at(c, r - 50, a);
    const q = at(c, r + 50, a);
    return seg(p.x, p.y, q.x, q.y);
  });
/** 1 点から枝が出て、先に細かな葉の線が茂る木 */
const branchTree = (c: Vec2, r: number): Seg[] => {
  const out: Seg[] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    let p = c;
    for (let k = 1; k <= 4; k++) {
      const q = at(c, (r * k) / 4, a + (k % 2 ? 0.05 : -0.05));
      out.push(seg(p.x, p.y, q.x, q.y));
      for (const d of [-0.6, -0.3, 0.3, 0.6]) {
        const l = at(q, r * 0.12, a + d);
        out.push(seg(q.x, q.y, l.x, l.y));
      }
      p = q;
    }
  }
  return out;
};
/** なめらかな円 */
const circle = (c: Vec2, r: number, n = 48): Seg[] =>
  Array.from({ length: n }, (_, i) => {
    const p = at(c, r, (i / n) * Math.PI * 2);
    const q = at(c, r, ((i + 1) / n) * Math.PI * 2);
    return seg(p.x, p.y, q.x, q.y);
  });
const plants = (s: Seg[]) => detectSymbols(s).filter((x) => x.kind === 'plant');

describe('平面図の植栽の記号', () => {
  const C = { x: 20000, y: 10000 };

  it('短い線が中心を向いて並ぶ輪を、中心と半径つきで木と読む（ばらばらの線なので、つながりでは読めない）', () => {
    const [t, ...rest] = plants(furRing(C, 700));
    expect(rest).toEqual([]);
    expect(Math.hypot(t.x - C.x, t.y - C.y)).toBeLessThan(60);
    expect(Math.abs(t.w / 2 - 700)).toBeLessThan(120);
  });

  it('枝の木を 1 本ずつ読む', () => {
    const m = readTreeMarks([...branchTree(C, 800), ...branchTree({ x: 24000, y: 10000 }, 500)]);
    expect(m).toHaveLength(2);
  });

  it('車の屋根・車輪のようななめらかな丸、方位記号は木と読まない', () => {
    // 車輪: なめらかな円と放射の線
    const wheel = [...circle(C, 330), ...Array.from({ length: 16 }, (_, i) => { const q = at(C, 330, (i / 16) * Math.PI * 2); return seg(C.x, C.y, q.x, q.y); })];
    expect(plants(wheel)).toEqual([]);
    const compass = [...circle(C, 500), seg(C.x, C.y + 700, C.x, C.y - 900), seg(C.x - 80, C.y - 700, C.x, C.y - 900)];
    expect(plants(compass)).toEqual([]);
    expect(isCompass({ ...C, w: 1000, h: 1000 }, compass)).toBe(true);
    expect(isCompass({ ...C, w: 1400, h: 1400 }, furRing(C, 700))).toBe(false);
  });

  it('実線の丸は「丸」として残す（木かどうかは、まわりを見て決める）', () => {
    const got = detectSymbols(circle(C, 460, 120));
    expect(got.filter((x) => x.kind === 'plant')).toEqual([]);
    expect(got.filter((x) => x.kind === 'round')).toHaveLength(1);
  });

  it('「ツリー」の注記の引き出し線が指す丸は木。ほかの言葉・ほかの丸は木にしない', () => {
    const near = { ...C, w: 920, h: 920 };
    const far = { x: C.x + 5000, y: C.y, w: 920, h: 920 };
    const note = (str: string) => ({ str, x: C.x + 1200, y: C.y - 2000, size: 150, angle: 0 });
    // 文字の下の線 → 折れて丸の中へ
    const lead = [seg(C.x + 500, C.y - 1880, C.x + 1900, C.y - 1880), seg(C.x + 500, C.y - 1880, C.x - 100, C.y - 50)];
    expect(notedTrees([near, far], [note('玄関からもツリーが見えます！')], lead)).toEqual([near]);
    expect(notedTrees([near, far], [note('丸柱は籐で巻いても素敵です')], lead)).toEqual([]);
  });

  it('敷地の外の木は採らない（敷地の線が無い側は家から 8m まで）', () => {
    const outline = [[{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }]];
    const trees = [{ x: 9000, y: 4000 }, { x: 11500, y: 4000 }, { x: -7500, y: 4000 }, { x: -9500, y: 4000 }];
    expect(treesOnSite(trees, outline, { right: 10000 })).toEqual([trees[0], trees[2]]);
    G.__NO_TREE_SYMBOLS = true;
    expect(treesOnSite(trees, outline, { right: 10000 })).toHaveLength(4);
  });

  it('__NO_TREE_SYMBOLS で枝の木は読まない（元の動き）', () => {
    G.__NO_TREE_SYMBOLS = true;
    expect(plants(furRing(C, 700))).toEqual([]);
  });
});

describe('平面図の縦格子', () => {
  const outline = [[{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }]];
  const floor = { level: 1, elevation: 600, height: 2800, outline, walls: [], rooms: [], openings: [] } as unknown as Floor;
  const box = (x: number, y: number, w: number, h: number) => [seg(x, y, x + w, y), seg(x, y + h, x + w, y + h), seg(x, y, x, y + h), seg(x + w, y, x + w, y + h)];
  const row = (n: number, y: number, pitch = 105) => Array.from({ length: n }, (_, i) => box(1000 + i * pitch, y, 45, 90)).flat();

  it('家の外に同じ四角が等しい間隔で並ぶ所を、本数・幅・奥行つきで読む', () => {
    const l = readExteriorLattices(floor, row(17, 6500));
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ count: 17, slat: 45, depth: 90 });
    expect(l[0].b.x - l[0].a.x).toBe(16 * 105);
  });

  it('家の中の列・5 本以下・間隔の合わない列は読まない', () => {
    expect(readExteriorLattices(floor, row(17, 3000))).toEqual([]);
    expect(readExteriorLattices(floor, row(5, 6500))).toEqual([]);
    expect(readExteriorLattices(floor, [0, 105, 260, 330, 500, 690, 760, 1000].flatMap((x) => box(1000 + x, 6500, 45, 90)))).toEqual([]);
    G.__NO_EXT_LATTICE = true;
    expect(readExteriorLattices(floor, row(17, 6500))).toEqual([]);
  });

  it('高さが図面に無い格子は「要確認」に標準の高さと出す', () => {
    const f = { ...floor, exterior: { lattices: readExteriorLattices(floor, row(17, 6500)) } } as unknown as Floor;
    const [u] = exteriorStepUnknowns({ floors: [f] } as unknown as BuildingModel);
    expect(u.value).toContain('縦格子 桟 17 本（高さ 1.8m）');
    f.exterior!.lattices![0].top = 2600;
    expect(exteriorStepUnknowns({ floors: [f] } as unknown as BuildingModel)[0].basis).toContain('立面図の線から');
  });

  it('格子と同じ線の上に 1 本で読まれた外壁は、格子の範囲だけ外して、壁の高さまで格子にする', () => {
    const wall = { id: 'W1', a: { x: 0, y: 6080 }, b: { x: 8000, y: 6080 }, thickness: 160, exterior: true, outsideSign: 1, joinedA: true, joinedB: true };
    const op = { id: 'O1', wallId: 'W1', kind: 'window', t0: 5000, t1: 6000, sill: 900, height: 1100 };
    const f = { ...floor, walls: [{ ...wall }], openings: [{ ...op }] } as unknown as Floor;
    const l = readExteriorLattices(f, row(17, 6035));
    expect(openWallsAtLattices(f, l)).toBe(1);
    expect(f.walls.map((w) => [w.a.x, w.b.x].map((v) => Math.floor(v)))).toEqual([[0, 1000], [2725, 8000]]);
    expect(new Set(f.walls.map((w) => w.id)).size).toBe(2);
    // 残った壁の窓は、同じ位置のまま
    const o = f.openings[0];
    const w = f.walls.find((x) => x.id === o.wallId)!;
    expect(w.a.x + o.t0).toBe(5000);
    expect(l[0].wall).toBe(3400);
  });

  it('壁の全部が格子なら壁ごと外し、窓が乗る範囲・離れた壁はそのまま', () => {
    const w = (x0: number, x1: number, y: number) => ({ id: 'W1', a: { x: x0, y }, b: { x: x1, y }, thickness: 160, exterior: true });
    const run = (wall: object, openings: object[] = []) => {
      const f = { ...floor, walls: [wall], openings } as unknown as Floor;
      const l = readExteriorLattices(f, row(17, 6035));
      openWallsAtLattices(f, l);
      return [f.walls.length, l[0].wall];
    };
    expect(run(w(920, 2800, 6080))).toEqual([0, 3400]);
    expect(run(w(0, 8000, 6080), [{ id: 'O1', wallId: 'W1', kind: 'window', t0: 1200, t1: 2000 }])).toEqual([1, undefined]);
    expect(run(w(0, 8000, 5800))).toEqual([1, undefined]);
  });
});
