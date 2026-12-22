// 室名の文字を横切る弱い壁を、その部屋の範囲だけ切り取る（nameCrossWalls.ts）。
// 玄関戸の枠と階段の縁が一直線に並んだ線が全長「開口」の壁になり、玄関の文字の真ん中を通って玄関が幅 910 に割れていた。
// ホールの文字を横切る階段の縁の線で、ホールが 2 室に割れていた（階段の縁の区間は残す）
import { afterEach, describe, expect, it } from 'vitest';
import { cutWeakWallsThroughNames, type NameCrossWall } from '../src/parser/nameCrossWalls';
import type { Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const t = (str: string, x: number, y: number) => ({ str, x, y, size: 280, angle: 0 });
/** 縦の弱い壁 x、y0〜y1。全長が「線 1 本を根拠にした窓」 */
const weak = (x: number, y0: number, y1: number): NameCrossWall => ({ a: P(x, y0), b: P(x, y1), u: P(0, 1), n: P(1, 0), d: 104, t0: y0, t1: y1, o: x, openings: [{ t0: y0, t1: y1 }], joinedA: true, joinedB: true, weak: true });
const hwall = (y: number, x0: number, x1: number): NameCrossWall => ({ a: P(x0, y), b: P(x1, y), u: P(1, 0), n: P(0, 1), d: 130, t0: x0, t1: x1, o: y, openings: [], joinedA: true, joinedB: true });
const seg = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1) });

afterEach(() => {
  delete (globalThis as { __NO_NAME_CROSS_WALL?: boolean }).__NO_NAME_CROSS_WALL;
});

describe('室名の文字を横切る弱い壁', () => {
  // 玄関: x = 5,005 の弱い壁（y 0〜4,146）。上がり框の線（y 1,365）は壁の軸を横切って両側へ抜ける。
  // 階段の上の縁（y 2,275）は西から来て壁の軸で止まる。y 4,095 に LDK との壁
  const entrance = () => [weak(5005, 0, 4146), hwall(0, 0, 9000), hwall(4095, 910, 9555)];
  const segs = [seg(4095, 1365, 5915, 1365), seg(2730, 2275, 5005, 2275)];
  it('玄関の文字から、框の線を越えて、階段の縁に突き当たるまでを切り取る。階段の縁の区間は弱い壁のまま残す', () => {
    const ws = entrance();
    expect(cutWeakWallsThroughNames(ws, [t('玄関', 5004, 684)], segs)).toBe(1);
    const rest = ws.filter((w) => w.o === 5005 && w.u.y === 1);
    expect(rest.map((w) => [Math.round(w.t0), Math.round(w.t1)])).toEqual([[2275, 4146]]);
    expect(rest[0].weak).toBe(true);
    expect(rest[0].openings).toEqual([{ t0: 2275, t1: 4146 }]);
    expect(rest[0].joinedA).toBe(false);
  });
  it('本物の壁（弱くない）、文字の端をかすめるだけ、室名でない文字、文字が壁の範囲の外なら切らない', () => {
    const real = entrance();
    real[0].weak = false;
    expect(cutWeakWallsThroughNames(real, [t('玄関', 5004, 684)], segs)).toBe(0);
    expect(cutWeakWallsThroughNames(entrance(), [t('玄関', 5005 + 101, 684)], segs)).toBe(0);
    expect(cutWeakWallsThroughNames(entrance(), [t('UP', 5004, 684), t('引違い', 5004, 900)], segs)).toBe(0);
    expect(cutWeakWallsThroughNames(entrance(), [t('玄関', 5004, 5000)], segs)).toBe(0);
  });
  it('ホールの文字の真ん中を階段の縁の線の延長が通るとき、階段の縁（y 0〜1,820）は残し、ホールの範囲だけ切る', () => {
    const ws = [weak(5124, 0, 2730), hwall(0, 0, 9000), hwall(2730, 3239, 10040)];
    // 階段の下の縁（y 1,820）は西から来て x = 5,124 で止まる
    cutWeakWallsThroughNames(ws, [t('ホール', 5100, 2050)], [seg(3304, 1820, 5124, 1820)]);
    const rest = ws.filter((w) => w.o === 5124 && w.u.y === 1);
    expect(rest.map((w) => [Math.round(w.t0), Math.round(w.t1)])).toEqual([[0, 1820]]);
  });
  it('切り替え（__NO_NAME_CROSS_WALL）で元の動き', () => {
    (globalThis as { __NO_NAME_CROSS_WALL?: boolean }).__NO_NAME_CROSS_WALL = true;
    const ws = entrance();
    expect(cutWeakWallsThroughNames(ws, [t('玄関', 5004, 684)], segs)).toBe(0);
    expect(ws[0].t1).toBe(4146);
  });
});
