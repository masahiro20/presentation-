// 「中庭」と書いてある区画の上: 上の階の室名の無い広い区画は、吹抜ではなく床の無い屋外。面した窓の記号は外の窓（作り物の形）
import { afterEach, describe, expect, it } from 'vitest';
import { assembleModel, type MmText, type PageMm } from '../src/parser/assemble';
import type { Seg } from '../src/parser/walls';
import type { BuildingModel, Vec2 } from '../src/core/types';

const G = globalThis as { __NO_NAMED_COURT_ABOVE?: boolean };
afterEach(() => { delete G.__NO_NAMED_COURT_ABOVE; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const O = 5000;
const H = 60;
const GRAY = '#808080';
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.36): Seg => ({ a: P(O + x0, O + y0), b: P(O + x1, O + y1), width, dashed: false, source: 'stroke' });
const text = (str: string, x: number, y: number, size = 300): MmText => ({ str, x: O + x, y: O + y, size, angle: 0 });
/** 9,100 × 7,280 の家。右下 4,550 × 3,640 が中庭（上の階は室名なし）。中庭の上の辺に窓 1 つ */
function page(level: number): PageMm {
  const polys: Vec2[][] = [];
  const segs: Seg[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number) => {
    const r = x0 === x1 ? rect(O + x0 - H, O + y0 - H, O + x0 + H, O + y1 + H) : rect(O + x0 - H, O + y0 - H, O + x1 + H, O + y0 + H);
    polys.push(r);
    r.forEach((a, i) => {
      segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: GRAY }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' });
    });
  };
  wall(0, 0, 9100, 0);
  wall(0, 7280, 9100, 7280);
  wall(0, 0, 0, 7280);
  wall(9100, 0, 9100, 7280);
  wall(4550, 3640, 4550, 7280);
  wall(0, 3640, 5915, 3640);
  wall(7565, 3640, 9100, 3640);
  segs.push(stroke(5975, 3640 - H, 7505, 3640 - H), stroke(5975, 3640 + H, 7505, 3640 + H), stroke(5975, 3625, 6800, 3625), stroke(6680, 3655, 7505, 3655));
  segs.push({ a: P(0, 0), b: P(500, 0), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29000, 20500), b: P(29700, 20500), width: 0.2, dashed: false, source: 'stroke' }, { a: P(29700, 20000), b: P(29700, 21000), width: 0.2, dashed: false, source: 'stroke' });
  const texts = [text(level === 1 ? 'LDK' : '洋室', 3000, 1800), text(level === 1 ? '和室' : '寝室', 2200, 5400), ...(level === 1 ? [text('中庭', 6800, 5400)] : []), text(`${level} 階`, 1500, 8600, 398), text('平 面 図', 2950, 8600, 398)];
  return { pageIndex: level - 1, segs, arcs: [], texts, fills: [], masks: [], colorFills: polys.map((poly) => ({ poly, color: GRAY })) };
}
const read = () => assembleModel([page(1), page(2)], 'テスト', []);
const court = (m: Pick<BuildingModel, 'floors'>) => m.floors[1].rooms.find((r) => r.labelPos.x > 5000 && r.labelPos.y > 4200);

describe('「中庭」の上', () => {
  it('上の階の室名の無い区画は部屋にしない。面した記号は窓', () => {
    const m = read();
    expect(m.floors[0].rooms.some((r) => r.name === '中庭')).toBe(true);
    expect(court(m)).toBeUndefined();
    expect(m.floors[1].openings.filter((o) => o.kind === 'window')).toHaveLength(1);
  });
  it('切り替え（__NO_NAMED_COURT_ABOVE）で元の動き', () => {
    G.__NO_NAMED_COURT_ABOVE = true;
    expect(court(read())).toBeTruthy();
  });
});
