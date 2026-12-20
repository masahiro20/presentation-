// 外壁の角・継ぎ目の閉じ直し（core/wallCorners.ts）と、すき間の検査（core/cornerGaps.ts）。
// 補った外壁・内壁から切り出した外壁は、角の手前（壁芯の交点やその少し手前）で止まっていて、3D で床から軒までの
// 縦のすき間（向こうが見える・夜は室内の光が漏れる）になっていた。形はどれも合成（図面の丸写しではない）
import { afterEach, describe, expect, it } from 'vitest';
import { closeWallCorners, sealWallEnds } from '../src/core/wallCorners';
import { envelopeGaps } from '../src/core/cornerGaps';
import { alignUpperWalls, modelForBuild, trimInteriorEnds } from '../src/scene/building';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const room = (id: string, type: Room['type'], polygon: Vec2[]): Room => ({ id, name: id, type, polygon, area: 10, labelPos: polygon[0] });
const wall = (id: string, a: Vec2, b: Vec2, o: Partial<Wall> = {}): Wall => ({ id, a, b, thickness: 160, exterior: true, joinedA: true, joinedB: true, ...o });
const floor = (walls: Wall[], outline: Vec2[], rooms: Room[] = [], openings: Opening[] = [], level = 1): Floor => ({ level, elevation: level === 1 ? 500 : 3400, height: 2900, ceilingHeight: 2400, walls, openings, rooms, stairs: [], outline: [outline] });
const byId = (f: Pick<Floor, 'walls'>, id: string) => f.walls.find((w) => w.id === id)!;

const g = globalThis as { __NO_CORNER_CLOSE?: boolean };
afterEach(() => {
  delete g.__NO_CORNER_CLOSE;
});

/** 7,280 × 5,460 の箱。4 辺とも、壁は外形の点（壁芯の交点）で止まっている（補った外壁の形） */
function plainBox(): Floor {
  const o = rect(0, 0, 7280, 5460);
  return floor([wall('N', o[0], o[1]), wall('E', o[1], o[2]), wall('S', o[2], o[3]), wall('W', o[3], o[0])], o, [room('R', 'ldk', o)]);
}

describe('角・継ぎ目のすき間の検査', () => {
  it('壁芯の交点で止まった角は、角の四角が欠けている（4 か所）', () => {
    const gaps = envelopeGaps(plainBox());
    expect(gaps.map((x) => x.kind)).toEqual(['notch', 'notch', 'notch', 'notch']);
    expect(gaps[0].width).toBe(80);
  });

  it('外形の上の 5mm 以上・半間未満の切れ目を数える。半間以上の抜け（車庫の開いた面など）は数えない', () => {
    const o = rect(0, 0, 7280, 5460);
    const base = closeWallCorners(plainBox());
    // 南の壁を 2 本に分け、間を 40mm 空ける
    const split = (gap: number): Floor => ({
      ...base,
      walls: [...base.walls.filter((w) => w.id !== 'S'), wall('S1', P(7360, 5460), P(3000 + gap, 5460)), wall('S2', P(3000, 5460), P(-80, 5460))],
      outline: [o],
    } as Floor);
    const slit = envelopeGaps(split(40));
    expect(slit).toHaveLength(1);
    expect(slit[0].kind).toBe('slit');
    expect(Math.round(slit[0].width)).toBe(38); // 検査の許し 1mm ずつを引いた幅
    expect(envelopeGaps(split(3))).toHaveLength(0);
    expect(envelopeGaps(split(2000))).toHaveLength(0);
  });
});

describe('角の閉じ直し', () => {
  it('L 字: 厚みの違う 2 本を、どちらも相手の向こう側の面まで延ばす。窓の位置は動かない', () => {
    const o = rect(0, 0, 7280, 5460);
    // 北は厚 130（内壁から切り出した外壁）、東は厚 160 の補った外壁で、角の 20mm 手前から始まる
    const win: Opening = { id: 'O1', wallId: 'E', kind: 'window', t0: 1000, t1: 2690, sill: 900, height: 1100 };
    const f = floor([wall('N', o[0], o[1], { thickness: 130 }), wall('E', P(7280, 20), o[2]), wall('S', o[2], o[3]), wall('W', o[3], o[0])], o, [room('R', 'ldk', o)], [win]);
    const c = closeWallCorners(f);
    // 北の壁の東の端は、東の壁の外の面（7280 + 80）まで。東の壁の北の端は、北の壁の外の面（0 − 65）まで
    expect(byId(c, 'N').b.x).toBe(7360);
    expect(byId(c, 'E').a.y).toBe(-65);
    // 東の壁は a 側を 85 延ばしたので、窓の位置も 85 送る（建物の中での位置は同じ）
    const w2 = c.openings.find((x) => x.id === 'O1')!;
    expect(w2.t0).toBe(1085);
    expect(w2.t1).toBe(2775);
    expect(envelopeGaps(c)).toHaveLength(0);
    // 元の Floor は書き換えない
    expect(byId(f, 'E').a.y).toBe(20);
  });

  it('何度かけても同じ（読み取りの最後と 3D の直前の両方でかける）', () => {
    const once = closeWallCorners(plainBox());
    expect(closeWallCorners(once)).toBe(once);
    expect(envelopeGaps(once)).toHaveLength(0);
  });

  it('同じ通りで内壁 130 → 外壁 160 に替わる入隅: 厚い 2 本で角の四角を作り、薄い内壁はその中で止める', () => {
    // 入隅の点 X = (5000, 3000)。北へ外壁 V（15mm 手前から）、東へ外壁 E、南へ間仕切り A（厚 130）
    const outline = [P(0, 0), P(8000, 0), P(8000, 3000), P(5000, 3000), P(5000, 6000), P(0, 6000)];
    const f = floor(
      [
        wall('V', P(5000, 3015), P(5000, 6080)),
        wall('E', P(5000, 3000), P(8080, 3000)),
        wall('A', P(5000, 0), P(5000, 3000), { thickness: 130, exterior: false }),
        wall('N', P(-80, 0), P(8080, 0)),
        wall('E2', P(8000, -80), P(8000, 3080)),
        wall('S', P(5080, 6000), P(-80, 6000)),
        wall('W', P(0, 6080), P(0, -80)),
      ],
      outline,
      [room('R1', 'bedroom', rect(0, 0, 5000, 6000)), room('R2', 'study', rect(5000, 0, 8000, 3000))],
    );
    expect(envelopeGaps(f).length).toBeGreaterThan(0);
    const c = closeWallCorners(f);
    expect(byId(c, 'V').a.y).toBe(2920); // 東へ行く外壁の向こう側の面まで
    expect(byId(c, 'E').a.x).toBe(4920); // 北へ行く外壁の向こう側の面まで
    expect(byId(c, 'A')).toBe(byId(f, 'A')); // 薄い内壁は動かさない（角の四角の中で止まっている）
    expect(envelopeGaps(c)).toHaveLength(0);
    // 3 本とも、角の端は隠れている（小口を張らない = 同じ面に 2 枚重ねない）
    const s = sealWallEnds(c);
    expect(byId(s, 'V').joinedA).toBe(true);
    expect(byId(s, 'E').joinedA).toBe(true);
    expect(byId(s, 'A').joinedB).toBe(true);
  });

  it('間仕切りと外壁の L 字: 間仕切りは外壁の壁芯で止め、外壁を間仕切りの向こう側の面まで延ばす（外壁の小口は張る）', () => {
    // 東の外壁は y = 2730 から南へ。その北の端に、西から来る間仕切り（玄関ポーチとの境など）が取り付く
    const E = wall('E', P(9960, 2730), P(9960, 6905));
    const mk = (bx: number) => floor([E, wall('I', P(3000, 2730), P(bx, 2730), { thickness: 130, exterior: false })], rect(3000, 2730, 9960, 6905));
    for (const bx of [9960, 9800]) {
      const c = closeWallCorners(mk(bx));
      expect(byId(c, 'I').b.x).toBe(9960); // 外壁の外面（10040）までは延ばさない。届いていない端は壁芯まで
      expect(byId(c, 'E').a.y).toBe(2665);
      const sealed = sealWallEnds({ ...c, rooms: [] });
      expect(byId(sealed, 'E').joinedA).toBe(false); // 外へ向く小口は、外壁の仕上げで張る
      expect(byId(sealed, 'I').joinedB).toBe(true);
      expect(closeWallCorners(c)).toBe(c);
    }
    // 外壁の中まで来ている端（壁芯を越えた端）は触らない（3D で壁芯まで引く）
    expect(byId(closeWallCorners(mk(10000)), 'I').b.x).toBe(10000);
  });

  it('T 字・十字は触らない。突き当たる壁が相手に届いていないときだけ壁芯まで延ばす', () => {
    const o = rect(0, 0, 7280, 5460);
    const box = closeWallCorners(plainBox());
    // 間仕切り: 北の外壁の壁芯から南の外壁の壁芯まで
    const stem = wall('P', P(3640, 0), P(3640, 5460), { thickness: 130, exterior: false });
    const t = { ...box, walls: [...box.walls, stem], outline: [o] } as Floor;
    expect(closeWallCorners(t)).toBe(t);
    // 同じ厚みの 4 本が 1 点で突き合う十字
    const cross = floor([wall('a', P(0, 3000), P(3000, 3000)), wall('b', P(3000, 3000), P(6000, 3000)), wall('c', P(3000, 0), P(3000, 3000)), wall('d', P(3000, 3000), P(3000, 6000))].map((w) => ({ ...w, thickness: 130, exterior: false })), o);
    expect(closeWallCorners(cross)).toBe(cross);
    // 相手の面の 100mm 手前で止まっている間仕切り
    const short = { ...box, walls: [...box.walls, { ...stem, a: P(3640, 180) }], outline: [o] } as Floor;
    expect(byId(closeWallCorners(short), 'P').a.y).toBe(0);
  });

  it('同じ通りで同じ厚みの壁が続く所へ直交の壁が取り付く（3 本の T 字）: 重ねて延ばさない', () => {
    const o = rect(0, 0, 6000, 6000);
    const f = floor([wall('a', P(0, 3000), P(3000, 3000)), wall('b', P(3000, 3000), P(6000, 3000)), wall('c', P(3000, 3000), P(3000, 6000))].map((w) => ({ ...w, thickness: 130, exterior: false })), o);
    expect(closeWallCorners(f)).toBe(f);
  });

  it('斜めの壁・R 壁の弦・柱の印ほどの短い壁は触らない', () => {
    const o = [P(2000, 0), P(7280, 0), P(7280, 5460), P(0, 5460), P(0, 2000)];
    const diag = floor([wall('D', o[4], o[0]), wall('N', o[0], o[1]), wall('W', o[3], o[4])], o);
    const c = closeWallCorners(diag);
    expect(byId(c, 'D')).toBe(byId(diag, 'D'));
    expect(byId(c, 'N').a).toEqual(o[0]);
    expect(byId(c, 'W').b).toEqual(o[4]);
    // 半径 2,000 の円の弦（両端が円の上）と、その端に直交して付く壁
    const arc = { cx: 0, cy: 0, r: 2000 };
    const chord = wall('C', P(2000, 0), P(0, 2000), { arc });
    const withArc = floor([chord, wall('X', P(2000, 0), P(2000, -3000))], o);
    expect(byId(closeWallCorners(withArc), 'C')).toBe(chord);
    // 長さ 105 の柱の印は相手にしない（角の所にあっても、長い壁どうしで閉じる）
    const stub = wall('K', P(7280, 0), P(7280, 105), { thickness: 130, exterior: false });
    const withStub = { ...plainBox(), walls: [...plainBox().walls, stub] } as Floor;
    const cs = closeWallCorners(withStub);
    expect(byId(cs, 'K')).toBe(stub);
    expect(envelopeGaps(cs)).toHaveLength(0);
  });

  it('斜めの壁の端が、取り付く壁の向こう側の面から飛び出していれば、面まで引っ込める（小口が外壁の面に細い帯で出ない）', () => {
    // 北の壁（y = 0、外面は y = −80）は斜めの壁の先まで通る。斜めの壁（45°）の端は、壁芯の交点 (2000, 0) より 65 先まで延びている
    const k = 65 / Math.SQRT2;
    const D = wall('D', P(2000 + k, -k), P(0, 2000));
    const win: Opening = { id: 'O', wallId: 'D', kind: 'window', t0: 1000, t1: 1900, sill: 900, height: 1100 } as Opening;
    const f = floor([D, wall('N', P(1500, 0), P(7280, 0), { joinedA: false }), wall('W', P(0, 5460), P(0, 1500), { joinedB: false })], [P(2000, 0), P(7280, 0), P(7280, 5460), P(0, 5460), P(0, 2000)], [], [win]);
    const c = closeWallCorners(f);
    const d = byId(c, 'D');
    // 小口の外側の角 = 端 + (−1, −1)/√2 × 80 が、ちょうど y = −80 に乗る
    expect(d.a.y - 80 / Math.SQRT2).toBeCloseTo(-80, 3);
    expect(d.a.x + d.a.y).toBeCloseTo(2000, 3); // 壁芯の上を動くだけ
    expect(d.b).toEqual(D.b);
    const back = Math.hypot(d.a.x - D.a.x, d.a.y - D.a.y);
    expect(back).toBeGreaterThan(20);
    expect(back).toBeLessThan(45);
    expect(c.openings[0].t0).toBeCloseTo(1000 - back, 3);
    expect(D.a.x).toBeCloseTo(2000 + k, 6); // 元のデータは書き換えない
    // 引っ込めた端は北の壁の箱に隠れる（小口を張らない）。もう一度かけても動かない
    expect(byId(sealWallEnds({ ...c, rooms: [] }), 'D').joinedA).toBe(true);
    expect(closeWallCorners(c)).toBe(c);
    // 引っ込める前は、小口が北の壁の面から 20mm ほどのぞいていた
    expect(byId(sealWallEnds({ ...f, rooms: [] }), 'D').joinedA).toBe(false);
  });
});

describe('小口を張るかどうかの決め直し', () => {
  it('同じ通りの外壁が、間仕切りの取り付く所で半間未満だけ切れている（斜めの壁でも）: 両側から延ばしてつなぐ。窓の位置は動かない', () => {
    // 斜め 16° の外壁が、浴室の間仕切りの取り付く所で 330mm 切れている（読み取りで壁が 2 本に分かれ、間の 1 本が落ちた形）
    const ux = Math.cos((16 * Math.PI) / 180);
    const uy = Math.sin((16 * Math.PI) / 180);
    const at = (t: number, off = 0): Vec2 => P(Math.round(ux * t - uy * off), Math.round(uy * t + ux * off));
    const a = wall('A', at(0), at(6000));
    const b = wall('B', at(6330), at(9000));
    const win: Opening = { id: 'O1', wallId: 'B', kind: 'window', t0: 800, t1: 1600, sill: 900, height: 1100 };
    const part = wall('X', at(5935, -3000), at(5935, -65), { exterior: false, thickness: 130 });
    const o = [at(0), at(9000), at(9000, -3000), at(0, -3000)];
    const f = floor([a, b, part], o, [], [win]);
    expect(envelopeGaps({ ...f, walls: [a, b] }).filter((x) => x.kind === 'slit')).toHaveLength(1);
    const c = closeWallCorners(f);
    // 両側から半分ずつ延ばして、切れ目の中ほどで突き合わせる（継ぎ目から光が漏れないよう 5mm ずつ重ねる）
    const A2 = byId(c, 'A');
    const B2 = byId(c, 'B');
    const ov = (A2.b.x - B2.a.x) * ux + (A2.b.y - B2.a.y) * uy;
    expect(ov).toBeGreaterThan(8);
    expect(ov).toBeLessThan(12);
    expect(envelopeGaps({ ...c, walls: c.walls.filter((w) => w.exterior) }).filter((x) => x.kind === 'slit')).toHaveLength(0);
    // B は a 側を延ばしたので、窓の位置も同じだけ送る（建物の中での位置は同じ）
    const w2 = c.openings.find((x) => x.id === 'O1')!;
    expect(w2.t0).toBeCloseTo(800 + 170, 0);
    // 何度かけても同じ
    expect(closeWallCorners(c)).toBe(c);
    // 半間以上の抜け（車庫の開いた面・通り抜け）はつながない
    const far = wall('B', at(6600), at(9000));
    const c2 = closeWallCorners(floor([a, far], o));
    expect(byId(c2, 'B').a).toEqual(far.a);
    // 向きのちがう壁（平行でない）・ずれて並ぶ壁（通りが違う）はつながない
    const off = wall('B', at(6330, 200), at(9000, 200));
    expect(byId(closeWallCorners(floor([a, off], o)), 'B').a).toEqual(off.a);
  });

  it('間仕切りの端が外壁の外の面から少し（数 mm〜数 cm）飛び出していても、外壁の芯まで引っ込める（外の面に間仕切りの帯が出ない）', () => {
    const o = rect(0, 0, 7280, 5460);
    for (const poke of [3, 9, 25]) {
      // 南の外壁（芯 y = 5460、外の面 y = 5540）に取り付く間仕切りの端が、外の面より poke だけ外にある
      const part = wall('X', P(3640, 0), P(3640, 5540 + poke), { exterior: false, thickness: 130 });
      const f = floor([wall('N', o[0], o[1]), wall('E', o[1], o[2]), wall('S', o[2], o[3]), wall('W', o[3], o[0]), part], o, [room('R', 'ldk', o)]);
      const m = { name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
      expect([poke, byId(trimInteriorEnds(m).floors[0], 'X').b.y]).toEqual([poke, 5460]);
    }
  });

  it('つながっているとされた端でも、ほかの壁に隠れていなければ小口を張る。隠れた端は張らない', () => {
    const open = plainBox(); // どの端も「つながっている」だが、角の四角が欠けている
    const s = sealWallEnds(open);
    expect(s.walls.every((w) => w.joinedA === false && w.joinedB === false)).toBe(true);
    const closed = sealWallEnds(closeWallCorners(plainBox()));
    expect(closed.walls.every((w) => w.joinedA && w.joinedB)).toBe(true);
  });

  it('腰壁（天端の指定がある壁）に突き当たる天井までの壁の端は、隠れていない（小口を張る）', () => {
    const o = rect(0, 0, 7280, 5460);
    const box = closeWallCorners(plainBox());
    const low = wall('L', P(0, 2730), P(7280, 2730), { thickness: 130, exterior: false, topMm: 1100 });
    const stem = wall('P', P(3640, 2730), P(3640, 5460), { thickness: 130, exterior: false });
    const s = sealWallEnds({ ...box, walls: [...box.walls, low, stem], outline: [o] } as Floor);
    expect(byId(s, 'P').joinedA).toBe(false); // 腰壁の上に小口が見える
    expect(byId(s, 'P').joinedB).toBe(true); // 外壁の中
    expect(byId(s, 'L').joinedA).toBe(true); // 腰壁の端は外壁の中
  });
});

describe('3D に立てる直前の形', () => {
  const model = (floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: { pages: 1, warnings: [] } }) as unknown as BuildingModel;

  it('読み取ったままの形（角が欠けた保存データ）でも、3D の直前に角を閉じる。切り替えで元の動きに戻せる', () => {
    const m = model([plainBox()]);
    expect(envelopeGaps(modelForBuild(m).floors[0])).toHaveLength(0);
    g.__NO_CORNER_CLOSE = true;
    expect(envelopeGaps(modelForBuild(m).floors[0])).toHaveLength(4);
  });

  it('手で足した庇は、壁の始点を延ばしても同じ場所に残る（始点からの距離を送る）', () => {
    // 南の壁 S は (7280, 5460) → (0, 5460)。角を閉じると始点が東へ 80 延びる
    const m = { ...model([plainBox()]), canopies: [{ id: 'c1', level: 1, wallId: 'S', t0: 2000, t1: 3500, bottomMm: 2200, depth: 900 }] } as BuildingModel;
    const built = modelForBuild(m);
    expect(byId(built.floors[0], 'S').a.x).toBe(7360);
    expect(built.canopies![0].t0).toBeCloseTo(2080, 3);
    expect(built.canopies![0].t1).toBeCloseTo(3580, 3);
    expect(m.canopies![0].t0).toBe(2000); // 元のデータは書き換えない
    // すでに閉じてあるデータ（読み取りの最後で閉じたもの）は、もう動かない
    const again = modelForBuild(built);
    expect(again.canopies![0].t0).toBeCloseTo(2080, 3);
  });

  it('上階の外壁を下階の面へ寄せるとき、取り付く斜めの壁の端も付いて来る', () => {
    // 1 階の西の外壁は x = 0、2 階の西の外壁は x = 100（読み取りのずれ）。2 階の北西は斜めの壁
    const o1 = rect(0, 0, 7000, 7000);
    const f1 = closeWallCorners(floor([wall('N', o1[0], o1[1], { outsideSign: -1 }), wall('E', o1[1], o1[2], { outsideSign: -1 }), wall('S', o1[2], o1[3], { outsideSign: -1 }), wall('W', o1[3], o1[0], { outsideSign: -1 })], o1));
    const o2 = [P(2000, 0), P(7000, 0), P(7000, 7000), P(100, 7000), P(100, 2000)];
    const f2 = floor(
      [
        // 動かす壁（W）が、取り付く壁（D）より先に並ぶ
        wall('W', P(100, 7000), P(100, 2000), { outsideSign: -1 }),
        wall('D', P(100, 2000), P(2000, 0), { outsideSign: -1 }),
        wall('N', o2[0], o2[1], { outsideSign: -1 }),
        wall('E', o2[1], o2[2], { outsideSign: -1 }),
        wall('S', o2[2], P(100, 7000), { outsideSign: -1 }),
      ],
      o2,
      [],
      [],
      2,
    );
    const up = alignUpperWalls(model([f1, f2])).floors[1];
    expect(byId(up, 'W').a.x).toBeCloseTo(0, 3);
    expect(byId(up, 'D').a.x).toBeCloseTo(0, 3); // 以前は 100 のまま残り、斜めの壁との間にすき間が開いていた
  });

  it('下階の外壁に段があり、上階の壁がその長い方とそろっているなら動かさない', () => {
    // 1 階の西の外壁: y 0〜4000 は x = 120、y 4000〜7000 は x = 0（120 の段）。2 階の西の外壁は x = 120 で通る
    const f1 = floor(
      [wall('Wa', P(120, 4000), P(120, 0), { outsideSign: -1 }), wall('Wb', P(0, 7000), P(0, 4000), { outsideSign: -1 })],
      [P(120, 0), P(7000, 0), P(7000, 7000), P(0, 7000), P(0, 4000), P(120, 4000)],
    );
    const f2 = floor([wall('W', P(120, 7000), P(120, 0), { outsideSign: -1 })], rect(120, 0, 7000, 7000), [], [], 2);
    const up = alignUpperWalls(model([f1, f2])).floors[1];
    expect(byId(up, 'W').a.x).toBe(120);
    expect(byId(up, 'W').b.x).toBe(120);
  });
});
