// 外壁の外側に、同じ厚みの帯をもう 1 枚重ねて描く図面（提案図の 2 階の 2 辺）:
// 通り芯の壁（間仕切りが取り付く帯）と外の帯は 5mm 重なり、窓の白抜きは外の帯にだけ置かれる。
// 以前は 2 枚とも壁として読めず（面の線が 2 本並ぶと「サッシ線との組」として捨てていた）、2 階の外壁 2 辺と窓 3 か所が無かった
import { afterEach, describe, expect, it } from 'vitest';
import { detectWalls, foldSkinLayers, type AngleGroup, type DetectedOpening, type Seg, type WallPiece } from '../src/parser/walls';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const fillSegs = (poly: Vec2[], color: string): Seg[] => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], width: 0, dashed: false, source: 'fill' as const, color }));
const stroke = (x0: number, y0: number, x1: number, y1: number, width = 0.18): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed: false, source: 'stroke' });
const outline = (poly: Vec2[], width = 0.54): Seg[] => poly.map((a, i) => stroke(a.x, a.y, poly[(i + 1) % poly.length].x, poly[(i + 1) % poly.length].y, width));

const GRAY = '#808080';
const T = 104;
const H = T / 2;
const O = 5000;
const g = globalThis as { __NO_DOUBLE_FACE_PAIR?: boolean; __NO_SKIN_FOLD?: boolean };
afterEach(() => {
  delete g.__NO_DOUBLE_FACE_PAIR;
  delete g.__NO_SKIN_FOLD;
});

/** 壁の塗り（壁芯 (x0,y0)-(x1,y1)、厚み T） */
const wallPoly = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  x0 === x1 ? rect(O + x0 - H, O + Math.min(y0, y1) - H, O + x0 + H, O + Math.max(y0, y1) + H) : rect(O + Math.min(x0, x1) - H, O + y0 - H, O + Math.max(x0, x1) + H, O + y0 + H);

/**
 * 7,280 × 5,915 の 2 階。北（y = 0）と東（x = 7,280）の外壁の外に、厚み 106 の帯を 5mm 重ねて描く。
 * 窓は外の帯の白抜き: 北に 1,690 が 2 か所、東に 1,690 が 1 か所。南（2 か所）と西（1 か所）の窓は壁そのものの白抜き
 */
function drawing(): { segs: Seg[]; masks: Vec2[][] } {
  const walls = [
    wallPoly(0, 0, 7280, 0), wallPoly(0, 5915, 7280, 5915), wallPoly(0, 0, 0, 5915), wallPoly(7280, 0, 7280, 5915),
    wallPoly(1365, 0, 1365, 2275), wallPoly(3185, 0, 3185, 3185), wallPoly(0, 3185, 7280, 3185), wallPoly(2730, 3185, 2730, 5915), wallPoly(5460, 3185, 5460, 5915), wallPoly(0, 2275, 3185, 2275),
  ];
  // 外の帯: 北は y = -153〜-47（壁の上の面 -52 と 5mm 重なる）、東は x = 7,327〜7,433
  const skinN = rect(O - H, O - H - 101, O + 7280 + H + 101, O - H + 5);
  const skinE = rect(O + 7280 + H - 5, O - H - 101, O + 7280 + H + 101, O + 5915 + H);
  const maskN1 = rect(O + 3290, O - H - 101, O + 4980, O - H + 5);
  const maskN2 = rect(O + 5110, O - H - 101, O + 6800, O - H + 5);
  const maskE = rect(O + 7280 + H - 5, O + 150, O + 7280 + H + 101, O + 1840);
  const maskS = rect(O + 910, O + 5915 - H, O + 2600, O + 5915 + H);
  const maskS2 = rect(O + 3640, O + 5915 - H, O + 5330, O + 5915 + H);
  const maskW = rect(O - H, O + 3640, O + H, O + 5330);
  // サッシの記号: 中央のガラス線（0.36）と、その両脇の枠の細線（0.18）。実際の図面と同じく 2 通り以上の位置に線がある
  const glass = (m: Vec2[], vertical: boolean): Seg[] => {
    const xs = m.map((q) => q.x);
    const ys = m.map((q) => q.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    return [0, -25, 25].map((off) =>
      vertical ? stroke(cx + off, Math.min(...ys) + 34, cx + off, Math.max(...ys) - 34, off ? 0.18 : 0.36) : stroke(Math.min(...xs) + 34, cy + off, Math.max(...xs) - 34, cy + off, off ? 0.18 : 0.36),
    );
  };
  const segs: Seg[] = [
    ...walls.flatMap((p) => [...fillSegs(p, GRAY), ...outline(p)]),
    ...fillSegs(skinN, GRAY), ...fillSegs(skinE, GRAY),
    ...glass(maskN1, false), ...glass(maskN2, false), ...glass(maskE, true), ...glass(maskS, false), ...glass(maskS2, false), ...glass(maskW, true),
  ];
  return { segs, masks: [maskN1, maskN2, maskE, maskS, maskS2, maskW] };
}

const isH = (det: ReturnType<typeof detectWalls>, gi: number) => Math.abs(det.groups[gi].u.x) > 0.9;
const at = (v: number, target: number) => Math.abs(Math.abs(v) - target) < 12;

describe('外壁の外側に重ねて描いた帯（ふかし）', () => {
  it('通り芯の壁が読め、外の帯は壁にならない', () => {
    const d = drawing();
    const det = detectWalls(d.segs, [], {}, d.masks);
    const north = det.pieces.filter((p) => isH(det, p.g) && at(p.o, O));
    const northLen = north.reduce((s, p) => s + (p.t1 - p.t0), 0);
    // 窓 2 か所（計 3,380）を除いた長さ
    expect(northLen).toBeGreaterThan(7280 - 3380 - 200);
    expect(northLen).toBeLessThan(7280 - 3380 + 250);
    expect(det.pieces.filter((p) => isH(det, p.g) && at(p.o, O - 101))).toHaveLength(0);
    expect(det.pieces.filter((p) => !isH(det, p.g) && at(p.o, O + 7280 + 101))).toHaveLength(0);
    const east = det.pieces.filter((p) => !isH(det, p.g) && at(p.o, O + 7280));
    expect(east.reduce((s, p) => s + (p.t1 - p.t0), 0)).toBeGreaterThan(5915 - 1690 - 200);
    expect(det.skinBands).toHaveLength(2);
  });

  it('外の帯に描かれた窓は、通り芯の壁の同じ位置の窓になる', () => {
    const d = drawing();
    const det = detectWalls(d.segs, [], {}, d.masks);
    const north = det.openings.filter((o) => isH(det, o.g) && at(o.o, O)).sort((a, b) => a.t0 - b.t0);
    expect(north.map((o) => o.kind)).toEqual(['window', 'window']);
    expect(north.map((o) => Math.round(o.t1 - o.t0))).toEqual([1690, 1690]);
    expect(north.every((o) => o.skin === true)).toBe(true);
    const east = det.openings.filter((o) => !isH(det, o.g) && at(o.o, O + 7280));
    expect(east).toHaveLength(1);
    expect(Math.round(east[0].t1 - east[0].t0)).toBe(1690);
    // 壁そのものの白抜きの窓はそのまま
    const south = det.openings.filter((o) => isH(det, o.g) && at(o.o, O + 5915));
    expect(south).toHaveLength(2);
    expect(south.every((o) => o.skin === undefined)).toBe(true);
  });

  it('直す前: 面の線が 2 本並ぶ二重の帯は、どちらも壁として読めなかった', () => {
    g.__NO_DOUBLE_FACE_PAIR = true;
    const d = drawing();
    const det = detectWalls(d.segs, [], {}, d.masks);
    expect(det.pieces.filter((p) => isH(det, p.g) && at(p.o, O) && p.t1 - p.t0 > 500)).toHaveLength(0);
    expect(det.openings.filter((o) => isH(det, o.g) && (at(o.o, O) || at(o.o, O - 101)))).toHaveLength(0);
  });
});

describe('foldSkinLayers', () => {
  const groups: AngleGroup[] = [
    { theta: 0, u: P(1, 0), n: P(0, 1) },
    { theta: Math.PI / 2, u: P(0, 1), n: P(-1, 0) },
  ];
  const piece = (gi: number, o: number, t0: number, t1: number, d = 105): WallPiece => ({ g: gi, o, d, t0, t1 });
  const win = (gi: number, o: number, t0: number, t1: number, d = 105): DetectedOpening => ({ g: gi, o, d, t0, t1, kind: 'window', confidence: 0.85 });

  it('間仕切りが両側に取り付く二重壁（外壁の内側にもう 1 枚の壁）はたたまない', () => {
    // 横の 2 枚（y = 0 と 105）。上の帯には上から、下の帯には下から、縦の壁が 2 本ずつ取り付く
    const pieces = [
      piece(0, 0, 0, 6000), piece(0, 105, 0, 6000),
      piece(1, -1000, -3000, 0), piece(1, -4000, -3000, 0),
      piece(1, -2000, 105, 3000), piece(1, -5000, 105, 3000),
    ];
    const r = foldSkinLayers(groups, pieces, []);
    expect(r.skins).toHaveLength(0);
    expect(r.pieces).toHaveLength(pieces.length);
  });

  it('壁が取り付かない側の帯をたたみ、その開口を通り芯の壁へ移して壁片を切る', () => {
    const pieces = [
      // 外の帯（y = -100）: 窓 2,000〜3,500 の両脇
      piece(0, -100, 0, 2000), piece(0, -100, 3500, 6000),
      // 通り芯の壁（y = 5）
      piece(0, 5, 0, 6000),
      // 下へ伸びる間仕切り 2 本
      piece(1, -1000, 5, 3000), piece(1, -5000, 5, 3000),
    ];
    const ops = [win(0, -100, 2000, 3500)];
    const r = foldSkinLayers(groups, pieces, ops);
    expect(r.skins).toHaveLength(1);
    expect(r.pieces.filter((p) => p.g === 0 && p.o === -100)).toHaveLength(0);
    const main = r.pieces.filter((p) => p.g === 0 && p.o === 5).sort((a, b) => a.t0 - b.t0);
    expect(main.map((p) => [p.t0, p.t1])).toEqual([[0, 2000], [3500, 6000]]);
    expect(r.openings).toHaveLength(1);
    expect(r.openings[0].o).toBe(5);
    expect(r.openings[0].skin).toBe(true);
  });
});
