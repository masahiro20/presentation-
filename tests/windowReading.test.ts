// 窓の読み落とし・余計な窓:
//  - 外へ枠の出る窓（シャッター・面格子の付く窓）は、白抜きが壁の外へ枠の出の分だけはみ出す。これまでは「壁の帯からはみ出す白抜き」
//    として開口に数えず、窓が 1 つ無かった（提案図の 1 階ホールの西の窓 幅 1,690）
//  - 窓の記号の無い壁の切れ目で、室内側に部屋も無い所（家の外に立つ袖壁と門柱の壁の間）は、窓ではなく建具なしの開口。
//    これまでは「高窓つきの 1 枚の壁」になり、外観で窓の枠が宙に浮いていた
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, type MmText, type PageMm } from '../src/parser/assemble';
import { detectWalls, type Seg } from '../src/parser/walls';
import type { Floor, Opening, Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const GRAY = '#808080';
const T = 106;
const H = T / 2;
const O = 8000;
const g = globalThis as { __NO_FRAMED_MASK?: boolean; __NO_OPEN_GAP_CHECK?: boolean };
afterEach(() => {
  delete g.__NO_FRAMED_MASK;
  delete g.__NO_OPEN_GAP_CHECK;
});

const fillSegs = (poly: Vec2[]): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color: GRAY }));
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.36): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - H, O + Math.min(y0, y1) - H, O + x0 + H, O + Math.max(y0, y1) + H) : rect(O + Math.min(x0, x1) - H, O + y0 - H, O + Math.max(x0, x1) + H, O + y0 + H);
const hMask = (y: number, x0: number, x1: number): Vec2[] => rect(O + x0, O + y - H, O + x1, O + y + H);
const hSliding = (y: number, x0: number, x1: number): Seg[] => [stroke(x0, y - 15, (x0 + x1) / 2 + 40, y - 15), stroke((x0 + x1) / 2 - 40, y + 15, x1, y + 15)];

/**
 * 7,280 × 5,460 の家（西に LDK、東に洋室）。
 *  - 西の壁（x = 0）の y = 1,800〜3,472: 白抜きが外へ 72mm はみ出す窓（枠の出）。中にガラスと枠の線
 *  - 間仕切り（x = 3,640）の y = 3,000〜3,800: 壁の脇に描いた戸（通り口 800 に、戸の板が 1,700 伸びる白抜き）
 *  - 東の壁（x = 7,280）は北へ 1,820 伸びる袖壁。その先 2,730 あけて、長さ 910 の門柱の壁（間には何も描かれていない）
 */
function page(): PageMm {
  const walls = [
    wallPoly(0, 0, 7280, 0), wallPoly(0, 5460, 7280, 5460), wallPoly(0, 0, 0, 5460), wallPoly(7280, -1820, 7280, 5460),
    wallPoly(3640, 0, 3640, 5460), wallPoly(7280, -5460, 7280, -4550),
  ];
  const framed: Vec2[] = [P(O - H, O + 1800), P(O + H, O + 1800), P(O + H, O + 3472), P(O - H, O + 3472), P(O - H, O + 3455), P(O - H - 72, O + 3455), P(O - H - 72, O + 1817), P(O - H, O + 1817)];
  const outset: Vec2[] = [P(O + 3640 - H, O + 3000), P(O + 3640 + H + 60, O + 3000), P(O + 3640 + H + 60, O + 4700), P(O + 3640 + H, O + 4700), P(O + 3640 + H, O + 3800), P(O + 3640 - H, O + 3800)];
  const masks = [framed, outset, hMask(5460, 1000, 2690), hMask(5460, 4500, 6190), hMask(0, 1000, 2690)];
  const segs: Seg[] = [
    ...walls.flatMap(fillSegs),
    // 枠の出る窓: 外の枠・壁の面・ガラスの線
    stroke(-H - 72, 1817, -H - 72, 3455), stroke(-H, 1817, -H, 3455), stroke(0, 1817, 0, 3455), stroke(H, 1817, H, 3455), stroke(-H - 72, 1817, -H, 1817), stroke(-H - 72, 3455, -H, 3455),
    // 壁の脇の戸: 戸の板の線
    stroke(3640 + H + 30, 3000, 3640 + H + 30, 4700),
    ...hSliding(5460, 1000, 2690), ...hSliding(5460, 4500, 6190), ...hSliding(0, 1000, 2690),
    // 用紙の隅の線（図がページ全体を占めると図面枠として除かれる）
    { a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' },
    { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' },
    { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' },
  ];
  const texts = [text('ＬＤＫ', 1820, 2500), text('（12.0帖）', 1820, 2900, 250), text('洋室', 5460, 2500), text('（12.0帖）', 5460, 2900, 250), text('1 階', 3000, 6500, 398), text('平 面 図', 4450, 6500, 398)];
  return { pageIndex: 0, segs, arcs: [], texts, fills: [], masks, colorFills: walls.map((poly) => ({ poly, color: GRAY })) };
}

const read = (): Floor => {
  const plans = detectPlans([page()], []);
  expect(plans.length).toBe(1);
  return buildFloor(plans[0], 1, 0, []);
};
/** 縦の壁（壁芯 x）の開口 */
const onWall = (f: Floor, x: number): Opening[] =>
  f.openings.filter((o) => {
    const w = f.walls.find((q) => q.id === o.wallId)!;
    return Math.abs(w.a.x - w.b.x) < 1 && Math.abs(w.a.x - (O + x)) < 80;
  });
const detOn = (x: number) => {
  const pg = page();
  const det = detectWalls(pg.segs, [], {}, pg.masks);
  return det.openings.filter((o) => Math.abs(det.groups[o.g].u.y) > 0.9 && Math.abs(Math.abs(o.o) - (O + x)) < 20).map((o) => `${o.kind} ${Math.round(o.t0 - O)}-${Math.round(o.t1 - O)}`);
};

describe('外へ枠の出る窓（白抜きが壁の外へはみ出す）', () => {
  it('はみ出した枠が開口の内に収まる白抜きは、窓として読む（幅は白抜きの幅）', () => {
    expect(detOn(0)).toEqual(['window 1800-3472']);
    const f = read();
    const ws = onWall(f, 0);
    expect(ws.map((o) => o.kind)).toEqual(['window']);
    expect(Math.round(ws[0].t1 - ws[0].t0)).toBe(1672);
  });

  it('壁の脇に描いた戸（戸の板が通り口より長く伸びる白抜き）は、今までどおり白抜きからは開口にしない', () => {
    const now = detOn(3640);
    g.__NO_FRAMED_MASK = true;
    expect(detOn(3640)).toEqual(now);
    expect(now.some((s) => s.startsWith('window 3000'))).toBe(false);
  });

  it('__NO_FRAMED_MASK で元の動き（窓が読めない）', () => {
    g.__NO_FRAMED_MASK = true;
    expect(detOn(0)).toEqual([]);
    expect(onWall(read(), 0)).toEqual([]);
  });
});

describe('窓の記号の無い壁の切れ目', () => {
  it('家の外に立つ壁（袖壁と門柱の壁）の間の切れ目は、窓にしない（建具なしの開口）', () => {
    const f = read();
    const ops = onWall(f, 7280);
    expect(ops.map((o) => o.kind)).toEqual(['open']);
    expect(Math.round(ops[0].t1 - ops[0].t0)).toBe(2624);
    // 家の窓（北 1・南 2・西 1）はそのまま
    expect(f.openings.filter((o) => o.kind === 'window').length).toBe(4);
  });

  it('__NO_OPEN_GAP_CHECK で元の動き（切れ目が窓になる）', () => {
    g.__NO_OPEN_GAP_CHECK = true;
    expect(onWall(read(), 7280).map((o) => o.kind)).toEqual(['window']);
  });
});
