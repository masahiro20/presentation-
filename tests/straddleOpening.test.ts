// 室内の境と、外（ポーチの切り欠き）との境にまたがって 1 本に読んだ開口:
// 玄関とホールの間（建具なしの通り口・上がり框）から、そのままポーチと LDK の間の壁まで 1 本の壁・1 つの開口として読むと、
// 外に面した所まで「建具なしの開口」になり、3D で LDK の外壁に穴が開いて、外から室内が丸見えになっていた。
// 外に面した区間は開口から外す（室内どうしの区間だけを開口として残す）。
import { describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, type MmText, type PageMm } from '../src/parser/assemble';
import type { Seg } from '../src/parser/walls';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const GRAY = '#808080';
const T = 106;
const H = T / 2;
const O = 5000;
const fillSegs = (poly: Vec2[]): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color: GRAY }));
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.36): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - H, O + Math.min(y0, y1) - H, O + x0 + H, O + Math.max(y0, y1) + H) : rect(O + Math.min(x0, x1) - H, O + y0 - H, O + Math.max(x0, x1) + H, O + y0 + H);
const hMask = (y: number, x0: number, x1: number): Vec2[] => rect(O + x0, O + y - H, O + x1, O + y + H);
const hSliding = (y: number, x0: number, x1: number): Seg[] => [stroke(x0, y - 15, (x0 + x1) / 2 + 40, y - 15), stroke((x0 + x1) / 2 - 40, y + 15, x1, y + 15)];

/**
 * 7,280 × 5,460 の家。右上 1,820 × 1,820 がポーチの切り欠き（家の外）。
 * 横の壁 y = 1,820 は x = 3,640〜7,280: 左半分は玄関｜ホール（室内どうし）、右半分はポーチ｜LDK（外に面する）。
 * その壁のほぼ全長（3,700〜7,200）が 1 つの白抜き＋平行線（1 つの開口）に読める描き方
 */
function page(): PageMm {
  const walls = [
    wallPoly(0, 0, 5460, 0), wallPoly(5460, 0, 5460, 1820), wallPoly(7280, 1820, 7280, 5460), wallPoly(0, 5460, 7280, 5460), wallPoly(0, 0, 0, 5460),
    wallPoly(3640, 0, 3640, 5460), wallPoly(3640, 1820, 7280, 1820), wallPoly(5460, 1820, 5460, 3200),
  ];
  const masks = [hMask(1820, 3700, 7200)];
  const segs: Seg[] = [
    ...walls.flatMap(fillSegs),
    ...hSliding(1820, 3700, 7200),
    { a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' },
    { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' },
    { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' },
  ];
  const texts = [
    text('洋室', 1820, 2700),
    text('（10.0帖）', 1820, 3100, 250),
    text('玄関', 4550, 900, 250),
    text('ホール', 4550, 3600, 250),
    text('ＬＤＫ', 6370, 3600),
    text('ポーチ', 6370, 900, 250),
    text('1 階', 3000, 6500, 398),
    text('平 面 図', 4450, 6500, 398),
  ];
  return { pageIndex: 0, segs, arcs: [], texts, fills: [], masks, colorFills: walls.map((poly) => ({ poly, color: GRAY })) };
}

describe('室内の境と外との境にまたがる開口', () => {
  it('外（ポーチ）に面した区間は開口にしない: LDK の外壁に穴を開けない', () => {
    const plans = detectPlans([page()], []);
    expect(plans.length).toBe(1);
    const f = buildFloor(plans[0], 1, 0, []);
    // 壁 y = 1,820 の上の開口（図面座標。O だけずれている）
    const onLine = f.openings
      .map((o) => ({ o, w: f.walls.find((q) => q.id === o.wallId)! }))
      .filter(({ w }) => Math.abs(w.a.y - w.b.y) < 1 && Math.abs(w.a.y - (O + 1820)) < 80);
    expect(onLine.length).toBeGreaterThan(0);
    for (const { o, w } of onLine) {
      const xs = w.a.x <= w.b.x ? [w.a.x + o.t0, w.a.x + o.t1] : [w.a.x - o.t1, w.a.x - o.t0];
      // 外に面した区間（x > 5,460 + 壁厚）に、窓以外の開口（建具なし・引戸・戸）が掛からない
      if (o.kind !== 'window') expect(Math.max(...xs)).toBeLessThan(O + 5460 + 150);
    }
  });
});
