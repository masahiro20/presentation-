// 細い線の読み分け（合成のデータ）: 壁を色で塗る図面では、切られた壁は塗り、上がり框・手すり・腰壁は塗らない細い 2 本線。
// 2 本線の間隔が壁厚と同じだと壁に読めるので、塗りの有無と両側の部屋・書き込みから、框（壁を外す）・腰壁・手すり壁・要確認に分ける
import { describe, expect, it } from 'vitest';
import {
  applyThinSpans,
  classifyThinWalls,
  LOW_WALL_TOP_MM,
  lowWallNote,
  settleThinWalls,
  thinWallNotes,
  tileJointsBeside,
  trimGapToLines,
  trimmedSpansInOneRoom,
  restoreTrimmedIntoVoid,
  type ThinRoomLike,
  type ThinWallLike,
} from '../src/parser/thinLines';
import type { Floor, Room, RoomType, Vec2, Wall } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const T = 104;
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];

interface TW extends ThinWallLike {
  id: string;
}
/** 横の壁（y = o、x が t0〜t1） */
const hw = (id: string, y: number, x0: number, x1: number, openings: ThinWallLike['openings'] = []): TW => ({ id, u: P(1, 0), n: P(0, 1), o: y, t0: x0, t1: x1, d: T, g: 0, openings });
/** 縦の壁（x = o、y が t0〜t1） */
const vw = (id: string, x: number, y0: number, y1: number, openings: ThinWallLike['openings'] = []): TW => ({ id, u: P(0, 1), n: P(1, 0), o: x, t0: y0, t1: y1, d: T, g: 1, openings });
/** 壁の塗り（壁の全長、または [s0, s1] の区間だけ） */
const fillOf = (w: TW, s0 = w.t0, s1 = w.t1): Vec2[] => (w.u.x === 1 ? rect(s0, w.o - T / 2, s1, w.o + T / 2) : rect(w.o - T / 2, s0, w.o + T / 2, s1));

/**
 * 8m × 6m の家。外周の 4 辺は塗りの壁。
 *   左下 (0..2000, 0..2000) が玄関、その右 (2000..8000, 0..2000) がホール、上 (0..8000, 2000..6000) が居間。
 * 部屋の種類は test ごとに差し替える
 */
function house(types: { a?: RoomType; b?: RoomType; c?: RoomType; aName?: string } = {}) {
  const A: ThinRoomLike = { type: types.a ?? 'entrance', name: types.aName ?? '玄関' };
  const B: ThinRoomLike = { type: types.b ?? 'hall', name: 'ホール' };
  const C: ThinRoomLike = { type: types.c ?? 'living', name: '居間' };
  const outer = [hw('S', 0, 0, 8000), hw('N', 6000, 0, 8000), vw('W', 0, 0, 6000), vw('E', 8000, 0, 6000)];
  const mid = hw('M', 2000, 0, 8000); // 玄関・ホールと居間の間（塗り）
  const thin = vw('K', 2000, 0, 2000); // 玄関とホールの間（塗りなし = 細い 2 本線）
  const walls = [...outer, mid, thin];
  const cutPolys = [...outer, mid].map((w) => fillOf(w));
  const roomAt = (p: Vec2): ThinRoomLike | null => {
    if (p.x < 0 || p.x > 8000 || p.y < 0 || p.y > 6000) return null;
    if (p.y > 2000) return C;
    return p.x < 2000 ? A : B;
  };
  return { walls, cutPolys, roomAt, thin, mid, A, B, C };
}

describe('細い線の読み分け: 壁の区間の扱い', () => {
  it('玄関とホールの間の、塗りの無い 2 本線は上がり框（壁を外す）。塗りの壁は「切られた壁」', () => {
    const h = house();
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans).toHaveLength(1);
    expect(r.spans[0].wall).toBe(h.thin);
    expect(r.spans[0].kind).toBe('step');
    expect(r.spans[0].span[0]).toBeLessThanOrEqual(100);
    expect(r.spans[0].span[1]).toBeGreaterThanOrEqual(1900);
    expect(r.cut.map((w) => w.id).sort()).toEqual(['E', 'M', 'N', 'S', 'W']);
  });

  it('色の帯の上の線は、帯が木の色（框の材）のときだけ框。灰色などの帯（壁に近い色の腰壁）は従来の腰壁の処理に任せる', () => {
    const h = house();
    const band = [fillOf(h.thin)];
    const wood = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, trimBands: band, woodBands: band, roomAt: h.roomAt, texts: [], res: 50 });
    expect(wood.spans.map((s) => s.kind)).toEqual(['step']);
    const gray = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, trimBands: band, woodBands: [], roomAt: h.roomAt, texts: [], res: 50 });
    expect(gray.spans).toEqual([]);
  });

  it('土間の名の付く収納（土間収納）と床の部屋の間も框', () => {
    const h = house({ a: 'storage', aName: '土間収納' });
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans.map((s) => s.kind)).toEqual(['step']);
  });

  it('吹抜の縁の細い線は、印だけ（3D が仕様の手すりにする）', () => {
    const h = house({ a: 'void', aName: '吹抜' });
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans.map((s) => s.kind)).toEqual(['thin']);
  });

  it('階段とホールの間の細い線は手すり壁（1,100）。「笠木 H1000」の書き込みが近くにあればその高さ', () => {
    const h = house({ a: 'stairs', aName: '階段' });
    const plain = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(plain.spans.map((s) => [s.kind, s.topMm, !!s.noted])).toEqual([['low', LOW_WALL_TOP_MM, false]]);
    const noted = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [{ str: '笠木 D300 H1000', x: 2600, y: 1000 }], res: 50 });
    expect(noted.spans.map((s) => [s.kind, s.topMm, !!s.noted])).toEqual([['low', 1000, true]]);
    // 遠い書き込み（直交方向に 1.5m より先）は使わない
    const far = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [{ str: '笠木 H1000', x: 6000, y: 1000 }], res: 50 });
    expect(far.spans[0].topMm).toBe(LOW_WALL_TOP_MM);
  });

  it('寝室と居間の間のような、根拠の無い細い線は形を決めない（印だけ → 要確認）', () => {
    const h = house({ a: 'bedroom', aName: '寝室', b: 'living' });
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans.map((s) => s.kind)).toEqual(['thin']);
  });

  it('屋外（バルコニー）に面する細い線は触らない', () => {
    const h = house({ a: 'balcony', aName: 'バルコニー' });
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans).toEqual([]);
  });

  it('戸のすぐ隣の短い線（引戸の引き込み）は触らない', () => {
    const h = house({ a: 'washroom', aName: '洗面' });
    // 壁 K の下半分は塗り、上は 戸 (1000..1800) と、その手前の塗りの無い 800mm
    const k = vw('K2', 2000, 0, 2000, [{ t0: 1000, t1: 1800 }]);
    const walls = h.walls.filter((w) => w !== h.thin).concat(k);
    const r = classifyThinWalls({ walls, cutPolys: [...h.cutPolys, fillOf(k, 0, 200)], roomAt: h.roomAt, texts: [], res: 50 });
    expect(r.spans).toEqual([]);
  });

  it('片側の部屋がまだ決まらない線（階段の区画が出来る前）は、印だけ付けて後に任せる。書き込みがあれば腰壁', () => {
    const h = house({ a: 'ldk', aName: 'ＬＤＫ' });
    // ホールの側の 6 割が「部屋なし」（階段の読み取りの前）
    const roomAt = (p: Vec2): ThinRoomLike | null => (p.y < 2000 && p.x > 2000 && p.y < 1200 ? null : h.roomAt(p));
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt, texts: [], res: 50 });
    expect(r.spans.map((s) => s.kind)).toEqual(['thin']);
    const n = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt, texts: [{ str: '笠木を D300 H1000', x: 2500, y: 900 }], res: 50 });
    expect(n.spans.map((s) => [s.kind, s.topMm])).toEqual([['low', 1000]]);
  });

  it('壁を線だけで描く図面（塗りが無い・少ない）では何もしない', () => {
    const h = house();
    expect(classifyThinWalls({ walls: h.walls, cutPolys: [], roomAt: h.roomAt, texts: [], res: 50 })).toEqual({ spans: [], cut: [] });
    // 塗りが 1 辺だけ（7 割に届かない）
    const one = classifyThinWalls({ walls: h.walls, cutPolys: [h.cutPolys[0]], roomAt: h.roomAt, texts: [], res: 50 });
    expect(one).toEqual({ spans: [], cut: [] });
  });

  it('室名が土間でなくても、片側にだけタイルの目地（格子）があれば框', () => {
    const h = house({ a: 'storage', aName: '収納', b: 'hall' });
    // 壁 K の左（玄関の側 = n の負の向き）に 300 角の目地
    const strokes: { a: Vec2; b: Vec2 }[] = [];
    const face = 2000 - T / 2;
    for (let y = 150; y < 2000; y += 300) strokes.push({ a: P(face, y), b: P(200, y) });
    for (let x = face - 300; x > 200; x -= 300) strokes.push({ a: P(x, 60), b: P(x, 1940) });
    const r = classifyThinWalls({ walls: h.walls, cutPolys: h.cutPolys, roomAt: h.roomAt, texts: [], strokes, res: 50 });
    expect(r.spans.map((s) => s.kind)).toEqual(['step']);
    expect(tileJointsBeside(h.thin, 0, 2000, -1, strokes)).toBe(true);
    expect(tileJointsBeside(h.thin, 0, 2000, 1, strokes)).toBe(false);
    // 階段の段の線（突き当たる線だけが並び、平行の目地が無い）は目地ではない
    const treads = strokes.filter((s) => s.a.y === s.b.y);
    expect(tileJointsBeside(h.thin, 0, 2000, -1, treads)).toBe(false);
  });
});

describe('細い線の読み分け: 壁への反映', () => {
  it('框は切り取り、腰壁は低くし、印だけの物は切り分ける。社内向けのお知らせを返す', () => {
    const w1 = vw('a', 2000, 0, 2000);
    const w2 = vw('b', 4000, 0, 2000);
    const w3 = vw('c', 6000, 0, 2000);
    const calls: string[] = [];
    const notes = applyThinSpans(
      [
        { wall: w1, span: [0, 2000], kind: 'step', pair: '玄関とホールの間' },
        { wall: w2, span: [0, 2000], kind: 'low', topMm: 1000, pair: '階段とホールの間', noted: true },
        { wall: w3, span: [0, 2000], kind: 'thin', pair: 'ホールと吹抜の間' },
      ],
      1,
      {
        cut: (w, sp) => calls.push(`cut ${w.id} ${sp.join()}`),
        lower: (w, sp, top) => calls.push(`lower ${w.id} ${sp.join()} ${top}`),
        mark: (w, sp) => calls.push(`mark ${w.id} ${sp.join()}`),
      },
    );
    expect(calls.sort()).toEqual(['cut a 0,2000', 'lower b 0,2000 1000', 'mark c 0,2000']);
    expect(notes.some((n) => n.includes('上がり框') && n.includes('玄関とホールの間'))).toBe(true);
    expect(notes.some((n) => n.includes('1,000mm') && n.includes('図面の書き込みから'))).toBe(true);
  });
});

describe('細い線の読み分け: 書き込みと隙間', () => {
  it('腰壁・手すりの高さの書き込み', () => {
    expect(lowWallNote('笠木を D300 H1000 にする')).toBe(1000);
    expect(lowWallNote('腰壁 Ｈ＝１，２００')).toBe(1200);
    expect(lowWallNote('手すり')).toBe(LOW_WALL_TOP_MM);
    expect(lowWallNote('腰壁 H2400')).toBe(LOW_WALL_TOP_MM); // 腰壁の高さではない数字は使わない
    expect(lowWallNote('CH2400')).toBeNull();
    expect(lowWallNote('カウンター W1800 D450 H1000')).toBeNull();
  });

  it('壁の端の隙間は、線の通っている範囲に縮める（線の無い通路までふさがない）', () => {
    // 隙間 0..3000 のうち、線は 1400..3000 だけ
    expect(trimGapToLines([{ o: 5000, t0: 1400, t1: 3000 }], 5000, T, 0, 3000)).toEqual([1400, 3000]);
    // 線の無い端が短い（600 未満）なら元のまま
    expect(trimGapToLines([{ o: 5000, t0: 300, t1: 3000 }], 5000, T, 0, 3000)).toEqual([0, 3000]);
    // 帯の外の線は数えない・線が無ければ開口にしない
    expect(trimGapToLines([{ o: 5200, t0: 0, t1: 3000 }], 5000, T, 0, 3000)).toBeNull();
    expect(trimGapToLines([{ o: 5000, t0: 0, t1: 100 }], 5000, T, 0, 3000)).toBeNull();
  });
});

describe('細い線の読み分け: 縮めた窓が同じ区画の中に残ったとき', () => {
  // 区画の番号: x < 4000 が 1、それより右が 2、壁の升と建物の外は 0
  const labelAt = (p: Vec2): number => (p.x < 0 || p.x > 8000 || p.y < 0 || p.y > 6000 ? 0 : p.x < 4000 ? 1 : 2);
  it('両側が同じ区画なら切り取る（階段の中央の線）。区画の境・屋外に面する所・縮めていない開口は残す', () => {
    const inside = hw('in', 3000, 500, 3500, [{ t0: 1500, t1: 3500, trimmed: true }]);
    const border = vw('bd', 4000, 0, 3000, [{ t0: 1000, t1: 3000, trimmed: true }]);
    const outer = vw('ex', 0, 0, 3000, [{ t0: 1000, t1: 3000, trimmed: true }]);
    const plain = hw('pl', 5000, 500, 3500, [{ t0: 1500, t1: 3500 }]);
    const r = trimmedSpansInOneRoom([inside, border, outer, plain], labelAt, 50);
    expect(r.map((x) => [x.wall.id, x.span])).toEqual([['in', [1500, 3500]]]);
  });
  it('面のすぐ外が区画の無い升でも、60cm 先までに同じ区画があれば同じ区画とみなす', () => {
    const w = hw('in', 3000, 500, 3500, [{ t0: 1500, t1: 3500, trimmed: true }]);
    const holed = (p: Vec2): number => (p.y > 3000 && p.y < 3400 ? 0 : labelAt(p));
    expect(trimmedSpansInOneRoom([w], holed, 50)).toHaveLength(1);
  });
});

describe('細い線の読み分け: 縮めたせいで床が吹抜の区画に入るとき', () => {
  // 区画の番号: x < 4000 が 1（吹抜とホールがひと続き）、それより右が 2
  const labelAt = (p: Vec2): number => (p.x < 0 || p.x > 8000 || p.y < 0 || p.y > 6000 ? 0 : p.x < 4000 ? 1 : 2);
  it('縮めた窓の両側が同じ吹抜の区画なら、縮める前の隙間いっぱいに戻す（階段の脇の線の先のホールを吹抜にしない）', () => {
    // 壁の端（y = 3500）から外壁（y = 0）までの隙間 0..3500 のうち、線は 0..2000 だけ（階段の縁の線）。ホールは 2000..3500 の先
    const w = hw('in', 3000, 500, 3500, [{ t0: 500, t1: 2000, trimmed: true, cutBack: [0, 1500] }]);
    w.t0 = 500;
    w.t1 = 2000;
    const r = restoreTrimmedIntoVoid([w], labelAt, new Set([1]), 50);
    expect(r.map((x) => [x.wall.id, x.span])).toEqual([['in', [500, 3500]]]);
    expect(w.openings[0]).toMatchObject({ t0: 500, t1: 3500, trimmed: false });
    expect([w.t0, w.t1]).toEqual([500, 3500]);
  });
  it('吹抜でない区画（U 字の階段の中）・区画の境の窓・縮める前の隙間を覚えていない窓は戻さない', () => {
    const stair = hw('st', 3000, 500, 2000, [{ t0: 500, t1: 2000, trimmed: true, cutBack: [0, 1500] }]);
    const border = vw('bd', 4000, 0, 3000, [{ t0: 1000, t1: 3000, trimmed: true, cutBack: [1000, 0] }]);
    const noGap = hw('ng', 4000, 500, 2000, [{ t0: 500, t1: 2000, trimmed: true }]);
    expect(restoreTrimmedIntoVoid([stair], labelAt, new Set([2]), 50)).toEqual([]);
    expect(restoreTrimmedIntoVoid([border, noGap], labelAt, new Set([1, 2]), 50)).toEqual([]);
    expect(stair.openings[0]).toMatchObject({ t0: 500, t1: 2000, trimmed: true });
  });
});

describe('細い線の読み分け: 階段と部屋が決まったあとの仕上げ', () => {
  const room = (id: string, name: string, type: RoomType, x0: number, y0: number, x1: number, y1: number): Room => ({ id, name, type, polygon: rect(x0, y0, x1, y1) }) as unknown as Room;
  const wall = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<Wall> = {}): Wall => ({ id, a: P(ax, ay), b: P(bx, by), thickness: 130, exterior: false, drawn: 'thin', ...extra }) as unknown as Wall;
  const floor = (rooms: Room[], walls: Wall[], stairs: { minX: number; minY: number; maxX: number; maxY: number }[] = []): Floor => ({ level: 2, rooms, walls, openings: [], stairs }) as unknown as Floor;

  it('階段とホールの間の細い線は手すり壁（1,100）。吹抜の縁・切られた壁・寝室どうしの間は触らない', () => {
    const rooms = [room('r1', '階段', 'stairs', 0, 0, 2000, 3000), room('r2', 'ホール', 'hall', 2000, 0, 4000, 3000), room('r3', '吹抜', 'void', 4000, 0, 6000, 3000), room('r4', '寝室', 'bedroom', 6000, 0, 8000, 3000), room('r5', '子供室', 'kids', 8000, 0, 10000, 3000)];
    const a = wall('a', 2000, 0, 2000, 3000);
    const b = wall('b', 4000, 0, 4000, 3000);
    const c = wall('c', 8000, 0, 8000, 3000);
    const d = wall('d', 2000, 0, 2000, 3000, { drawn: 'cut' });
    const f = floor(rooms, [a, b, c, d]);
    const r = settleThinWalls(f);
    expect(a.topMm).toBe(LOW_WALL_TOP_MM);
    expect(b.topMm).toBeUndefined();
    expect(c.topMm).toBeUndefined();
    expect(d.topMm).toBeUndefined();
    expect(r.lowered).toBe(1);
    expect(r.unknown).toEqual(['寝室と子供室の間']);
    const notes = thinWallNotes(2, r);
    expect(notes.some((n) => n.includes('手すり壁'))).toBe(true);
    expect(notes.some((n) => n.includes('寝室と子供室の間'))).toBe(true);
  });

  it('階段の区画が無くても、階段の範囲（bbox）に面していれば手すり壁', () => {
    const rooms = [room('r1', 'ホール', 'hall', 0, 0, 6000, 3000)];
    const a = wall('a', 2000, 0, 2000, 3000);
    const f = floor(rooms, [a], [{ minX: 0, minY: 0, maxX: 1935, maxY: 3000 }]);
    expect(settleThinWalls(f).lowered).toBe(1);
    expect(a.topMm).toBe(LOW_WALL_TOP_MM);
  });
});
