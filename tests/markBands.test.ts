// 通り口の印が横切るのに読めていない幅の広い引戸と、真ん中に壁が突き当たる印の無い開口（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, type MmText, type PageMm } from '../src/parser/assemble';
import { bandsAtMarks } from '../src/parser/markBands';
import type { Seg } from '../src/parser/walls';
import type { Floor, Vec2 } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
afterEach(() => { for (const k of ['__NO_MARK_BAND', '__NO_UNMARKED_SIDE_PROBE']) delete G[k]; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const O = 5000;
const H = 53;
const line = (x0: number, y0: number, x1: number, y1: number, width = 0.36): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const circle = (cx: number, cy: number): Seg[] => Array.from({ length: 20 }, (_, i) => line(cx + 12.5 * Math.cos((i * Math.PI) / 10), cy + 12.5 * Math.sin((i * Math.PI) / 10), cx + 12.5 * Math.cos(((i + 1) * Math.PI) / 10), cy + 12.5 * Math.sin(((i + 1) * Math.PI) / 10)));
const hMark = (cx: number, cy: number): Seg[] => [line(cx - 202, cy, cx + 202, cy, 0.5), ...circle(cx - 231.5, cy), ...circle(cx + 231.5, cy)];

/** 7,280 × 4,550 の階。真ん中の壁 (x=3,640) は、上 900・下 900 だけが塗りの壁で、間 2,750 が中身 mid の線。右の部屋は split なら y=2,275 の壁で上下に分かれる */
function page(mid: Seg[], split: boolean): PageMm {
  const segs: Seg[] = [];
  const colorFills: { poly: Vec2[]; color: string }[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number) => {
    const r = [P(O + x0 - H, O + y0 - H), P(O + x1 + H, O + y0 - H), P(O + x1 + H, O + y1 + H), P(O + x0 - H, O + y1 + H)];
    colorFills.push({ poly: r, color: '#808080' });
    r.forEach((a, i) => segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: '#808080' }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' }));
  };
  wall(0, 0, 7280, 0);
  wall(0, 4550, 7280, 4550);
  wall(0, 0, 0, 4550);
  wall(7280, 0, 7280, 4550);
  wall(3640, 0, 3640, 900 - H);
  wall(3640, 3650 + H, 3640, 4550);
  if (split) wall(3640 + 2 * H, 2275, 7280, 2275);
  segs.push(...mid);
  // ほかの所の印（印を使う図面になるように）
  for (const y of [600, 1500, 2600, 3600]) segs.push(...hMark(0, y));
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' });
  const t = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
  const right = split ? [t('洋室', 5400, 1100), t('寝室', 5400, 3400)] : [t('洋室', 5400, 2275)];
  return { pageIndex: 0, segs, arcs: [], texts: [t('LDK', 1800, 2275), ...right, t('2 階', 1500, 5900, 398), t('平 面 図', 2950, 5900, 398)], fills: [], masks: [], colorFills };
}
const read = (mid: Seg[], split = false): Floor => {
  const plans = detectPlans([page(mid, split)], []);
  expect(plans).toHaveLength(1);
  return buildFloor(plans[0], 2, 0, []);
};
const midOps = (f: Floor) => f.openings.filter((o) => {
  const w = f.walls.find((q) => q.id === o.wallId)!;
  return Math.abs(w.a.x - w.b.x) < 5 && Math.abs(w.a.x - (O + 3640)) < 120;
});
const frame = [line(3640 - H, 900, 3640 - H, 3650), line(3640 + H, 900, 3640 + H, 3650), line(3630, 900, 3630, 2300), line(3650, 2250, 3650, 3650)];

describe('枠の線だけで描いた幅の広い引戸', () => {
  const at = (x: number, y: number) => ({ a: P(x - 202, y), b: P(x + 202, y), len: 404 });
  it('印をはさむ 2 本の枠の線の区間を引戸の壁にする。2 つの印が同じ帯にあれば 1 つ', () => {
    const got = bandsAtMarks([at(O + 3640, O + 1800), at(O + 3640, O + 2700)], frame, () => false);
    expect(got).toHaveLength(1);
    expect(got[0].d).toBeCloseTo(106, 0);
    expect(Math.abs(got[0].b.y - got[0].a.y)).toBeCloseTo(2750, 0);
    G.__NO_MARK_BAND = true;
    expect(bandsAtMarks([at(O + 3640, O + 1800)], frame, () => false)).toEqual([]);
  });
  it('もう壁のある所・枠の線が片側だけ・短い枠・細い線には足さない', () => {
    const k = [at(O + 3640, O + 2275)];
    expect(bandsAtMarks(k, frame, () => true)).toEqual([]);
    expect(bandsAtMarks(k, [frame[0]], () => false)).toEqual([]);
    expect(bandsAtMarks(k, [line(3587, 1800, 3587, 2750), line(3693, 1800, 3693, 2750)], () => false)).toEqual([]);
    expect(bandsAtMarks(k, frame.map((s) => ({ ...s, width: 0.12 })), () => false)).toEqual([]);
  });
});

describe('印の無い開口', () => {
  const thin = [line(3625, 900, 3625, 3650, 0.12), line(3655, 900, 3655, 3650, 0.12)];
  it('真ん中に直交する壁が突き当たっていても、両側に部屋があれば建具なしの開口', () => {
    const kinds = () => midOps(read(thin, true)).map((o) => o.kind);
    expect(kinds()).not.toContain('sliding');
    G.__NO_UNMARKED_SIDE_PROBE = true;
    expect(kinds()).toContain('sliding');
  });
});
