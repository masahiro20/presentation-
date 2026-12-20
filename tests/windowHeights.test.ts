// 窓の高さ・種類の決め直し（平面図に高さの根拠が無い窓）:
//  - 上の階で、外にバルコニー・床の無い窓は掃き出しにしない
//  - 柱 1 本をはさんで並ぶ窓（連窓・コーナー窓）は同じ高さ
//  - 縁側の窓は床まで／メモ「窓前にベンチ」の脇の窓は腰窓
//  - 居室の窓のガラスが床面積の 1/7 に足りないときは、高窓を腰窓に
// 提案図（平面図だけ）で、2・3 階のバルコニーの無い外壁に掃き出し窓、コーナーの 3 連窓の下端がばらばら、
// 縁側が天井際の高窓、8 帖の寝室の窓が高さ 700 の高窓 1 つだけ、になっていた
import { afterEach, describe, expect, it } from 'vitest';
import { markWindowEvidence, settleWindowHeights } from '../src/parser/windowHeights';
import type { Floor, Opening, Room, RoomType, Vec2, Wall, WindowStyle } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const g = globalThis as { __NO_WINDOW_RULES?: boolean };
afterEach(() => {
  delete g.__NO_WINDOW_RULES;
});

const room = (id: string, name: string, type: RoomType, x0: number, y0: number, x1: number, y1: number): Room => ({
  id,
  name,
  type,
  polygon: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)],
  area: ((x1 - x0) * (y1 - y0)) / 1e6,
  labelPos: P((x0 + x1) / 2, (y0 + y1) / 2),
});
/** 外壁（a → b。out = 外の側にある 1 点） */
const wall = (id: string, a: Vec2, b: Vec2, out?: Vec2): Wall => {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  const n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
  const sign = out ? (((out.x - a.x) * n.x + (out.y - a.y) * n.y > 0 ? 1 : -1) as 1 | -1) : undefined;
  return { id, a, b, thickness: 120, exterior: !!out, ...(sign ? { outsideSign: sign } : {}) };
};
const SHAPES: Record<string, [number, number]> = { hakidashi: [0, 2200], koshi: [900, 1100], high: [1300, 700], hallHigh: [1500, 700], small: [1400, 600] };
const win = (id: string, wallId: string, t0: number, t1: number, shape: keyof typeof SHAPES, extra: Partial<Opening> = {}): Opening => ({
  id,
  wallId,
  kind: 'window',
  t0,
  t1,
  sill: SHAPES[shape][0],
  height: SHAPES[shape][1],
  windowStyle: (shape === 'hallHigh' ? 'high' : shape) as WindowStyle,
  ...extra,
});
const floor = (level: number, walls: Wall[], openings: Opening[], rooms: Room[], notes?: Floor['notes']): Floor => ({
  level,
  elevation: (level - 1) * 2800,
  height: 2800,
  ceilingHeight: 2400,
  walls,
  openings,
  rooms,
  stairs: [],
  outline: [],
  ...(notes ? { notes } : {}),
});
/** 7,280 × 5,460 の箱の外壁 4 枚（北 N・東 E・南 S・西 W） */
const box = (): Wall[] => [
  wall('N', P(0, 0), P(7280, 0), P(3640, -1000)),
  wall('E', P(7280, 0), P(7280, 5460), P(8280, 2730)),
  wall('S', P(0, 5460), P(7280, 5460), P(3640, 6460)),
  wall('W', P(0, 0), P(0, 5460), P(-1000, 2730)),
];
const shape = (o: Opening) => `${o.windowStyle} ${o.sill}-${o.sill + o.height}`;

describe('上の階の掃き出し窓', () => {
  const living = () => room('R1', '多目的室', 'living', 0, 0, 7280, 5460);

  it('2 階で外にバルコニーも向かい合う壁も無い掃き出し窓は、腰窓にする（幅・位置は変えない）', () => {
    const o = win('O1', 'N', 1000, 3560, 'hakidashi', { sash: 'slide' });
    const res = settleWindowHeights([floor(2, box(), [o], [living()])]);
    expect(shape(o)).toBe('koshi 900-2000');
    expect([o.t0, o.t1, o.sash]).toEqual([1000, 3560, 'slide']);
    expect(res.noFloor).toBe(1);
    expect(res.notes.join('')).toContain('バルコニーの無い掃き出し窓 1 か所');
  });

  it('外にバルコニーの区画があれば掃き出しのまま', () => {
    const o = win('O1', 'N', 1000, 3560, 'hakidashi');
    const res = settleWindowHeights([floor(2, box(), [o], [living(), room('R2', 'バルコニー', 'balcony', 0, -1820, 7280, 0)])]);
    expect(shape(o)).toBe('hakidashi 0-2200');
    expect(res.notes).toEqual([]);
  });

  it('区画として読めていなくても、窓の外 3m 以内に手すり壁が向かい合っていれば、床が無いとは言い切らない（掃き出しのまま）', () => {
    const o = win('O1', 'N', 1000, 3560, 'hakidashi');
    const rail = wall('RAIL', P(0, -1820), P(7280, -1820), P(3640, -3000));
    settleWindowHeights([floor(2, [...box(), rail], [o], [living()])]);
    expect(shape(o)).toBe('hakidashi 0-2200');
  });

  it('図面に高さの根拠がある窓（通り口の印・サッシ記号）と、1 階の窓は変えない', () => {
    const marked = win('O1', 'N', 1000, 3560, 'hakidashi');
    markWindowEvidence(marked);
    settleWindowHeights([floor(2, box(), [marked], [living()])]);
    expect(shape(marked)).toBe('hakidashi 0-2200');
    const ground = win('O1', 'N', 1000, 3560, 'hakidashi');
    settleWindowHeights([floor(1, box(), [ground], [living()])]);
    expect(shape(ground)).toBe('hakidashi 0-2200');
  });

  it('__NO_WINDOW_RULES で元の動き', () => {
    g.__NO_WINDOW_RULES = true;
    const o = win('O1', 'N', 1000, 3560, 'hakidashi');
    const res = settleWindowHeights([floor(2, box(), [o], [living()])]);
    expect(shape(o)).toBe('hakidashi 0-2200');
    expect(res.notes).toEqual([]);
  });
});

describe('並んだ窓（連窓・コーナー窓）', () => {
  it('掃き出し 1,650 と、柱 1 本をはさんだ FIX 780、角の先の FIX 780 は、いちばん幅の広い窓の高さにそろえる', () => {
    // 南の壁の東の端に 掃き出し＋FIX、東の壁の南の端に FIX（出隅をまたぐ 3 連）
    const a = win('O1', 'S', 4590, 6240, 'hakidashi', { sash: 'slide' });
    const b = win('O2', 'S', 6370, 7150, 'koshi', { sash: 'fix' });
    const c = win('O3', 'E', 4550, 5330, 'koshi', { sash: 'fix' });
    const res = settleWindowHeights([floor(1, box(), [a, b, c], [room('R1', 'ＬＤＫ', 'ldk', 0, 0, 7280, 5460)])]);
    expect([a, b, c].map(shape)).toEqual(['hakidashi 0-2200', 'hakidashi 0-2200', 'hakidashi 0-2200']);
    expect(res.aligned).toBe(2);
    expect([b.sash, c.sash]).toEqual(['fix', 'fix']);
    // お知らせの文が日本語として崩れない（「そろえしました」にならない）
    expect(res.notes).toEqual(['窓の高さ（平面図に記載が無いので推定）: 並んだ窓 2 か所の高さを隣の窓と同じにしました。立面図を一緒に読み込むか、方眼・3D の「窓・戸」で直せます']);
  });

  it('同じ幅なら下端の低い方にそろえる。離れた窓（間が 600）はそろえない', () => {
    const a = win('O1', 'N', 500, 2150, 'koshi');
    const b = win('O2', 'N', 2280, 3930, 'high');
    const far = win('O3', 'N', 4530, 5310, 'small');
    settleWindowHeights([floor(1, box(), [a, b, far], [room('R1', '納戸', 'storage', 0, 0, 7280, 5460)])]);
    expect([a, b, far].map(shape)).toEqual(['koshi 900-2000', 'koshi 900-2000', 'small 1400-2000']);
  });

  it('居室の窓と、となりの水まわり・階段の窓はそろえない。階段とホールの窓はそろえる', () => {
    const rooms = [room('R1', '洋室', 'bedroom', 0, 0, 1820, 2730), room('R2', 'ＵＢ', 'bath', 1820, 0, 3640, 2730), room('R3', '階段', 'stairs', 3640, 0, 5460, 2730), room('R4', 'ホール', 'hall', 5460, 0, 7280, 2730), room('R5', '納戸', 'storage', 0, 2730, 7280, 5460)];
    const bed = win('O1', 'N', 900, 1690, 'koshi');
    const bath = win('O2', 'N', 1950, 2730, 'small');
    const stairs = win('O3', 'N', 4000, 5330, 'hallHigh');
    const hall = win('O4', 'N', 5590, 7150, 'high');
    const inner = wall('I1', P(0, 2730), P(7280, 2730));
    settleWindowHeights([floor(2, [...box(), inner], [bed, bath, stairs, hall], rooms)]);
    expect([bed, bath].map(shape)).toEqual(['koshi 900-2000', 'small 1400-2000']);
    // 階段（腰高 1,500）は、幅の広いホールの窓（腰高 1,300）に合わせる
    expect([stairs, hall].map(shape)).toEqual(['high 1300-2000', 'high 1300-2000']);
  });

  it('造作で高さが決まった窓（カウンターの前の横長の窓）のとなりは、その高さに続ける', () => {
    const counter = win('O1', 'N', 500, 2150, 'koshi', { sill: 780, height: 900, heightFrom: 'joinery' });
    const next = win('O2', 'N', 2280, 3060, 'koshi');
    settleWindowHeights([floor(1, box(), [counter, next], [room('R1', '書斎', 'study', 0, 0, 7280, 5460)])]);
    expect([next.sill, next.height, next.heightFrom]).toEqual([780, 900, 'joinery']);
    expect([counter.sill, counter.height]).toEqual([780, 900]);
  });
});

describe('図面の言葉から', () => {
  it('縁側（1 階）の窓は床までの窓にする。2 階の「縁側」は変えない', () => {
    const mk = (level: number) => {
      const a = win('O1', 'S', 1000, 2230, 'hallHigh', { sash: 'fix' });
      const b = win('O2', 'S', 2360, 3600, 'hallHigh', { sash: 'fix' });
      const inner = wall('I1', P(0, 3640), P(7280, 3640));
      const res = settleWindowHeights([floor(level, [...box(), inner], [a, b], [room('R1', 'ＬＤＫ', 'ldk', 0, 0, 7280, 3640), room('R2', '縁側', 'hall', 0, 3640, 7280, 5460)])]);
      return { a, b, res };
    };
    const g1 = mk(1);
    expect([g1.a, g1.b].map(shape)).toEqual(['hakidashi 0-2200', 'hakidashi 0-2200']);
    expect(g1.res.engawa).toBe(2);
    const g2 = mk(2);
    expect([g2.a, g2.b].map(shape)).toEqual(['high 1500-2200', 'high 1500-2200']);
  });

  it('メモ「窓前にベンチ」のいちばん近い窓は、高窓のままにせず腰窓にする。離れたメモ・別の話のメモでは変えない', () => {
    const mk = (text: string, x: number, y: number) => {
      const hall = win('O1', 'N', 4000, 6170, 'hallHigh', { sash: 'fix' });
      const wash = win('O2', 'W', 300, 1990, 'small');
      const inner = wall('I1', P(3640, 0), P(3640, 5460));
      settleWindowHeights([floor(1, [...box(), inner], [hall, wash], [room('R1', '洗面', 'washroom', 0, 0, 3640, 5460), room('R2', 'ホール', 'hall', 3640, 0, 7280, 5460)], [{ text, x, y }])]);
      return [hall, wash].map(shape);
    };
    expect(mk('少し建物大きくなりますが窓前にベンチを設けても素敵です!', 6500, -700)).toEqual(['koshi 900-2000', 'small 1400-2000']);
    expect(mk('窓前にベンチを設けても素敵です!', 5000, 4800)).toEqual(['high 1500-2200', 'small 1400-2000']);
    expect(mk('階段一段目と兼ねたベンチ', 6500, -700)).toEqual(['high 1500-2200', 'small 1400-2000']);
  });
});

describe('居室の採光（床面積の 1/7）', () => {
  it('8 帖の寝室の窓が幅 1,650 の高窓 1 つだけなら腰窓にする。4.5 帖の部屋の高窓は足りているのでそのまま', () => {
    const inner = wall('I1', P(3640, 0), P(3640, 5460));
    const rooms = [room('R1', '洋室', 'bedroom', 0, 1820, 3640, 5460), room('R2', '洋室', 'bedroom', 4550, 2730, 7280, 5460), room('R3', 'ホール', 'hall', 0, 0, 3640, 1820), room('R4', '納戸', 'storage', 3640, 0, 7280, 2730), room('R5', '物入', 'closet', 3640, 2730, 4550, 5460)];
    const big = win('O1', 'S', 1000, 2650, 'high', { sash: 'slide' });
    const small = win('O2', 'S', 5000, 6650, 'high', { sash: 'slide' });
    const res = settleWindowHeights([floor(2, [...box(), inner], [big, small], rooms)]);
    expect(rooms[0].area).toBeCloseTo(13.25, 1);
    expect([big, small].map(shape)).toEqual(['koshi 900-2000', 'high 1300-2000']);
    expect(res.daylight).toBe(1);
  });

  it('並んだ高窓は一緒に腰窓にする。図面に根拠のある窓・水まわりの小窓は変えない', () => {
    const a = win('O1', 'S', 1000, 2650, 'high');
    const b = win('O2', 'S', 2780, 3560, 'high');
    const noted = win('O3', 'N', 1000, 1780, 'high');
    markWindowEvidence(noted);
    settleWindowHeights([floor(1, box(), [a, b, noted], [room('R1', '寝室', 'bedroom', 0, 0, 7280, 5460)])]);
    expect([a, b, noted].map(shape)).toEqual(['koshi 900-2000', 'koshi 900-2000', 'high 1300-2000']);
  });

  it('居室なのに水まわり用の小窓（くもりガラス）のままの窓は、居室の窓にする', () => {
    const a = win('O1', 'S', 1000, 1780, 'small', { sash: 'fix' });
    const b = win('O2', 'S', 1910, 2690, 'small', { sash: 'fix' });
    const res = settleWindowHeights([floor(1, box(), [a, b, win('O3', 'N', 1000, 3560, 'hakidashi')], [room('R1', 'ＬＤＫ', 'ldk', 0, 0, 7280, 5460)])]);
    expect([a, b].map(shape)).toEqual(['koshi 900-2000', 'koshi 900-2000']);
    expect(res.roomKind).toBe(2);
  });
});
