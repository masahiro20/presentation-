// 壁の色で塗られた壁の、階段の線による「入れ子」の取りこぼし（walls.ts）。
// 寝室と階段の間の灰色の壁（1,365）の階段側に、段の線と段の塗りの縁が壁と平行に並ぶと、
// 「その線と向こうの壁面の組」が手前の壁面をはさみ、描かれた壁が丸ごと捨てられていた（寝室が階段の吹抜に筒抜け）
import { afterEach, describe, expect, it } from 'vitest';
import { detectWalls, type Seg } from '../src/parser/walls';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const fillSegs = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const stroke = (x0: number, y0: number, x1: number, y1: number): Seg => ({ a: P(x0, y0), b: P(x1, y1), width: 0.375, dashed: false, source: 'stroke' });
const GRAY = '#808080';
const BEIGE = '#eedbbb';
const T = 106;
const H = T / 2;

/** 7,280 × 5,460 の家。x = 3,640 に長さ 1,365 の灰色の壁（y = 0〜1,365）、その東に階段の段（線と塗り） */
function segs(): Seg[] {
  const wall = (x0: number, y0: number, x1: number, y1: number) => fillSegs(x0 === x1 ? rect(x0 - H, y0 - H, x0 + H, y1 + H) : rect(x0 - H, y0 - H, x1 + H, y0 + H), GRAY);
  const out: Seg[] = [
    ...wall(0, 0, 7280, 0), ...wall(0, 5460, 7280, 5460), ...wall(0, 0, 0, 5460), ...wall(7280, 0, 7280, 5460),
    ...wall(0, 2730, 7280, 2730), ...wall(1820, 2730, 1820, 5460), ...wall(5460, 2730, 5460, 5460),
    // 寝室と階段の間の壁
    ...wall(3640, 0, 3640, 1365),
  ];
  // 階段の段: 壁の東の面（3,693）から 67 mm に段の線、118 mm に段の塗りの縁（壁の長さの 8 割）
  const x = 3640 + H;
  out.push(stroke(x + 67, 150, x + 67, 1250));
  out.push(...fillSegs(rect(x + 118, 150, x + 900, 1250), BEIGE));
  for (let k = 0; k < 5; k++) out.push(...fillSegs(rect(x, 150 + k * 220, x + 118, 150 + k * 220 + 200), BEIGE));
  return out;
}
/** x = 3,640（±20）の縦の壁片の長さ */
const lenAt = (det: ReturnType<typeof detectWalls>, xc: number) =>
  det.pieces
    .filter((p) => Math.abs(det.groups[p.g].u.y) > 0.9 && Math.abs(Math.abs(p.o) - xc) < 20 && p.d > 90 && p.d < 125)
    .reduce((s, p) => s + (p.t1 - p.t0), 0);

afterEach(() => {
  delete (globalThis as { __NO_FILLED_WALL_NEST?: boolean }).__NO_FILLED_WALL_NEST;
});

describe('壁の色で塗られた壁は、階段の線にはさまれても捨てない', () => {
  it('寝室と階段の間の灰色の壁を読む', () => {
    const det = detectWalls(segs(), [], {}, []);
    expect(lenAt(det, 3640)).toBeGreaterThan(1200);
  });
  it('切り替え（__NO_FILLED_WALL_NEST）で元の動き: 入れ子として捨てる', () => {
    (globalThis as { __NO_FILLED_WALL_NEST?: boolean }).__NO_FILLED_WALL_NEST = true;
    const det = detectWalls(segs(), [], {}, []);
    expect(lenAt(det, 3640)).toBeLessThan(700);
  });
});
