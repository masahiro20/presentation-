// 読み取りの 6 巡目（チケット 51）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, type MmText, type PageMm } from '../src/parser/assemble';
import { findBalconyRails } from '../src/parser/balconyRails';
import { hallJoinSpans } from '../src/parser/hallJoin';
import { dropItemClashes } from '../src/parser/itemClash';
import { joinShortLegStairs } from '../src/parser/shortLegStair';
import { detectDoorSymbols, detectWalls, thicknessPeaks, type Arc, type Seg } from '../src/parser/walls';
import { buildProbe } from '../src/scene/elevationRepair';
import { auditEnvelopeOf } from '../src/scene/selfCheck';
import type { BuildingModel, Floor, FurnitureItem, Stair, Vec2 } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
const used: string[] = [];
const no = (k: string) => { used.push(`__NO_${k}`); G[`__NO_${k}`] = true; };
afterEach(() => { for (const k of used.splice(0)) delete G[k]; });

const P = (x: number, y: number): Vec2 => ({ x, y });
const HEAVY = 0.5;
const THIN = 0.12;
const ln = (x0: number, y0: number, x1: number, y1: number, width = THIN, dashed = false): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed, source: 'stroke' });
/** 太線の壁。faces = 壁芯からの線の位置 */
const hw = (x0: number, x1: number, y: number, faces: number[]) => faces.map((f) => ln(x0, y + f, x1, y + f, HEAVY));
const vw = (x: number, y0: number, y1: number, faces: number[]) => faces.map((f) => ln(x + f, y0, x + f, y1, HEAVY));
/** 細線の家具・寸法（太線と細線の境を決めるため） */
const noise = () => Array.from({ length: 40 }, (_, i) => ln(12000, 200 * i, 13500, 200 * i));

describe('壁の厚さと層', () => {
  it('厚さの近い内壁と外壁: 後ろの山のほうが高ければ、落とさずに残す', () => {
    // 5mm きざみ（60mm から）。内壁 130 前後の低い山と、外壁 145 前後の高い山
    const hist = new Float64Array(40);
    hist[13] = 14000;
    hist[14] = 6000;
    hist[16] = 6000;
    hist[17] = 30000;
    const near = (v: number) => thicknessPeaks(hist, 5, 60).some((p) => Math.abs(p - v) < 4);
    expect([near(130.5), near(147.5)]).toEqual([true, true]);
    no('PEAK_KEEP');
    expect([near(130.5), near(147.5)]).toEqual([true, false]);
  });
  /** 9,000 × 7,000 の家。下の外壁だけ、仕上げ ±75 と下地 ±45 の太線 4 本。x0〜4,600 が切れ目 */
  const F = [-75, 75];
  const L = [-75, -45, 45, 75];
  const layered = (mid: Seg[] = [], x0 = 3000) => [...hw(0, 9000, 0, F), ...hw(0, x0, 7000, L), ...hw(4600, 9000, 7000, L), ...[0, 3000, 6000, 9000].flatMap((x) => vw(x, 0, 7000, F)), ...mid, ...noise()];
  it('仕上げと下地を重ねて太線で描いた壁は、窓ではなく壁', () => {
    const bottom = () => detectWalls(layered(), []).pieces.filter((p) => Math.abs(Math.abs(p.o) - 7000) < 20).reduce((q, p) => q + p.t1 - p.t0, 0);
    expect(bottom()).toBeGreaterThan(7000);
    no('LAYERED_WALL');
    expect(bottom()).toBeLessThan(1500);
  });
  const midOp = (segs: Seg[]) => detectWalls(segs, []).openings.filter((o) => o.t0 > 2800 && o.t1 < 4800);
  it('重ね描きの図面で、中に線の無い細線 2 本だけの所は通り抜け。中に線があれば窓', () => {
    const lintel = [ln(3000, 6935, 4600, 6935), ln(3000, 7065, 4600, 7065)];
    expect(midOp(layered(lintel)).map((o) => o.kind)).toEqual(['open']);
    expect(midOp(layered([...lintel, ln(3000, 6992, 3850, 6992), ln(3750, 7008, 4600, 7008)])).map((o) => o.kind)).toEqual(['window']);
    no('LINTEL_GAP');
    expect(midOp(layered(lintel)).map((o) => o.kind)).toEqual(['window']);
  });
  it('破線の線種で描いた引込み戸の戸袋は、開口に数えない', () => {
    const f = [-60, 60];
    const segs = [...hw(0, 9000, 0, f), ...hw(0, 3000, 7000, f), ...hw(4700, 9000, 7000, f), ...vw(0, 0, 7000, f), ...vw(9000, 0, 7000, f), ...noise(),
      ln(3000, 6940, 4700, 6940), ln(3000, 7060, 4700, 7060), ln(3000, 7020, 3840, 7020, THIN, true), ln(3860, 6990, 4700, 6990), ln(3860, 7020, 4700, 7020), ln(3000, 6980, 4700, 6980)];
    const w = () => detectWalls(segs, []).openings.filter((o) => o.t0 > 2800 && o.t1 < 4900).map((o) => Math.round((o.t1 - o.t0) / 100) * 100);
    expect(w()).toEqual([900]);
    no('DASH_POCKET');
    expect(w()[0]).toBeGreaterThan(1500);
  });
});

/** 中心 c・半径 r、角度 a0 から 90°の弧 */
const arc = (c: Vec2, r: number, a0: number, sign: 1 | -1): Arc => {
  const k = 0.5523 * r;
  const at = (t: number) => P(c.x + r * Math.cos(t), c.y + r * Math.sin(t));
  const a1 = a0 + (sign * Math.PI) / 2;
  const tan = (t: number) => P(-Math.sin(t) * sign, Math.cos(t) * sign);
  const p0 = at(a0);
  const p3 = at(a1);
  return { p0, p1: P(p0.x + tan(a0).x * k, p0.y + tan(a0).y * k), p2: P(p3.x - tan(a1).x * k, p3.y - tan(a1).y * k), p3 } as Arc;
};
const groups = [{ theta: 0, u: P(1, 0), n: P(0, 1) }, { theta: Math.PI / 2, u: P(0, 1), n: P(-1, 0) }] as Parameters<typeof detectDoorSymbols>[2];
describe('開き戸の記号', () => {
  it('壁の角の戸: 太線の壁の中を通る向きを、閉じた位置にしない', () => {
    // 吊元 (0,0)。y 軸の側は太線の壁、x 軸の側が開口。どちらの向きにも線がある
    const a = arc(P(0, 0), 800, Math.PI / 2, -1);
    const segs = [ln(0, 0, 800, 0), ln(0, 0, 0, 800), ln(0, -500, 0, 1500, HEAVY), ln(-120, -500, -120, 1500, HEAVY)];
    const gOf = () => detectDoorSymbols([a], segs, groups, 0.3).map((d) => d.g);
    const right = gOf();
    expect(right).toEqual([0]);
    // 弧の描き始めが逆でも同じ
    expect(detectDoorSymbols([arc(P(0, 0), 800, 0, 1)], segs, groups, 0.3).map((d) => d.g)).toEqual([0]);
    no('DOOR_SIDE_WALL');
    const both = [gOf()[0], detectDoorSymbols([arc(P(0, 0), 800, 0, 1)], segs, groups, 0.3)[0].g];
    expect(both).toContain(1);
  });
  it('幅 30cm ほどの小さい弧は、向かい合う 1 組だけを両開き戸にする', () => {
    const pair = [arc(P(0, 0), 330, 0, 1), arc(P(660, 0), 330, Math.PI, -1)];
    const leaves = [ln(0, 0, 0, 330), ln(660, 0, 660, 330)];
    const got = detectDoorSymbols(pair, leaves, groups);
    expect(got).toHaveLength(1);
    expect(Math.round(got[0].t1 - got[0].t0)).toBe(660);
    expect(detectDoorSymbols([pair[0]], leaves, groups)).toHaveLength(0);
    no('SMALL_PAIR');
    expect(detectDoorSymbols(pair, leaves, groups)).toHaveLength(0);
  });
});

const H = 53;
const O = 5000;
interface Draw { segs: Seg[]; arcs: Arc[]; texts: MmText[]; colorFills: { poly: Vec2[]; color: string }[] }
const draw = (): Draw => ({ segs: [], arcs: [], texts: [], colorFills: [] });
const wallTo = (d: Draw, x0: number, y0: number, x1: number, y1: number) => {
  const r = [P(O + x0 - H, O + y0 - H), P(O + x1 + H, O + y0 - H), P(O + x1 + H, O + y1 + H), P(O + x0 - H, O + y1 + H)];
  d.colorFills.push({ poly: r, color: '#808080' });
  r.forEach((a, i) => d.segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: '#808080' }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' }));
};
/** 窓（両面の線 2 本＋障子の線 2 本）つきの壁。wins = 壁に沿った位置 */
const wallWith = (d: Draw, x0: number, y0: number, x1: number, y1: number, wins: [number, number][], kind: 'window' | 'door' | 'gap' = 'window') => {
  const hz = y0 === y1;
  const at = (t: number, o: number) => (hz ? P(O + t, O + y0 + o) : P(O + x0 + o, O + t));
  let s = hz ? x0 : y0;
  const e = hz ? x1 : y1;
  const put = (a: number, b: number) => (hz ? wallTo(d, a, y0, b, y0) : wallTo(d, x0, a, x0, b));
  for (const [a, b] of wins) {
    put(s, a - H);
    s = b + H;
    const seg = (t0: number, o0: number, t1: number, o1: number) => d.segs.push({ a: at(t0, o0), b: at(t1, o1), width: 0.2, dashed: false, source: 'stroke' });
    if (kind === 'window') {
      for (const o of [-H, H]) seg(a, o, b, o);
      seg(a, -12, (a + b) / 2 + 40, -12);
      seg((a + b) / 2 - 40, 12, b, 12);
      for (const t of [a, b]) seg(t, -H, t, H);
    } else if (kind === 'door') {
      const c = at(a, 0);
      const base = hz ? 0 : Math.PI / 2;
      d.arcs.push(arc(c, b - a, base, hz ? 1 : -1));
      const tip = hz ? P(c.x, c.y + b - a) : P(c.x + b - a, c.y);
      d.segs.push({ a: c, b: tip, width: 0.2, dashed: false, source: 'stroke' });
    }
  }
  put(s, e);
};
const label = (d: Draw, str: string, x: number, y: number, size = 300) => d.texts.push({ str, x: O + x, y: O + y, size, angle: 0 });
const readPage = (d: Draw, level: number, area?: number, warnings: string[] = []): Floor => {
  const frame: Seg[] = [ln(0, 0, 500, 0, 0.2), ln(29000, 20500, 29700, 20500, 0.2), ln(29700, 20000, 29700, 21000, 0.2)];
  label(d, `${level} 階`, 1500, 10900, 398);
  label(d, '平 面 図', 2950, 10900, 398);
  const page: PageMm = { pageIndex: 0, segs: [...d.segs, ...frame], arcs: d.arcs, texts: d.texts, fills: [], masks: [], colorFills: d.colorFills };
  const plans = detectPlans([page], []);
  expect(plans).toHaveLength(1);
  return buildFloor(plans[0], level, 0, warnings, area);
};
const names = (f: Floor) => f.rooms.map((r) => r.name);

describe('名前の無い区画', () => {
  /** コの字の家。へこみ 3,640 × 3,640 の下の辺は開いていて、3 面の窓が向く */
  const uHouse = () => {
    const d = draw();
    wallTo(d, 0, 0, 9100, 0);
    wallTo(d, 0, 0, 0, 7280);
    wallTo(d, 9100, 0, 9100, 7280);
    wallTo(d, 0, 7280, 2730, 7280);
    wallTo(d, 6370, 7280, 9100, 7280);
    wallWith(d, 2730, 3640, 2730, 7280, [[4500, 6200]]);
    wallWith(d, 6370, 3640, 6370, 7280, [[4500, 6200]]);
    wallWith(d, 2730, 3640, 6370, 3640, [[3600, 5400]]);
    label(d, 'LDK', 4500, 1800);
    label(d, '和室', 1300, 5400);
    label(d, '洋室', 7700, 5400);
    wallTo(d, 0, 3640, 2730, 3640);
    wallTo(d, 6370, 3640, 9100, 3640);
    return d;
  };
  it('一辺が開き、2 枚以上の壁の大きな窓が向く 1 階の区画は、中庭', () => {
    expect(names(readPage(uHouse(), 1))).toContain('中庭');
    no('OPEN_COURT');
    expect(names(readPage(uHouse(), 1))).not.toContain('中庭');
  });
  it('玄関に接し、トイレと居室へ戸で行ける区画は、ホール', () => {
    const house = () => {
      const d = draw();
      wallTo(d, 0, 0, 7280, 0);
      wallTo(d, 0, 0, 0, 5460);
      wallTo(d, 7280, 0, 7280, 5460);
      wallTo(d, 0, 5460, 7280, 5460);
      wallWith(d, 1820, 0, 1820, 5460, [[2200, 2950]], 'door');
      wallWith(d, 3640, 0, 3640, 5460, [[2200, 2950]], 'door');
      wallWith(d, 1820, 3640, 3640, 3640, [[2300, 3100]], 'door');
      wallTo(d, 0, 1820, 1820, 1820);
      wallTo(d, 0, 3640, 1820, 3640);
      wallTo(d, 1820, 1820, 3640, 1820);
      label(d, 'トイレ', 900, 2700);
      label(d, 'LDK', 5400, 2700);
      label(d, '玄関', 2700, 4550);
      label(d, '洗面', 900, 900);
      label(d, '収納', 900, 4550);
      label(d, '浴室', 2700, 900);
      return d;
    };
    expect(names(readPage(house(), 1))).toContain('ホール');
    no('HALL_BY_DOORS');
    expect(names(readPage(house(), 1))).not.toContain('ホール');
  });
  /** 7,280 × 5,460 の家の右下に、外側の辺の開いた 1,365 角の凹み。洗面の窓だけが向く */
  const recess = () => {
    const d = draw();
    wallTo(d, 0, 0, 7280, 0);
    wallTo(d, 0, 0, 0, 5460);
    wallTo(d, 7280, 0, 7280, 5460);
    wallTo(d, 0, 5460, 3640, 5460);
    wallTo(d, 5005, 5460, 7280, 5460);
    wallTo(d, 3640, 4095, 3640, 5460);
    wallTo(d, 5005, 4095, 5005, 5460);
    wallWith(d, 3640, 4095, 5005, 4095, [[3950, 4700]]);
    label(d, 'LDK', 3500, 2300);
    return d;
  };
  it('外側に壁の無い小さな区画を外すと面積表に合う → 外壁の凹み', () => {
    const full = (7.28 * 5.46);
    const table = full - 1.365 * 1.365;
    const w: string[] = [];
    const f = readPage(recess(), 1, table, w);
    expect(f.rooms.map((r) => r.name)).toEqual(['LDK']);
    expect(f.openings.map((o) => o.kind)).toEqual(['window']);
    expect(w.some((s) => s.includes('外壁の凹み'))).toBe(true);
    expect(w.some((s) => s.includes('地下の部屋'))).toBe(false);
    // 面積表がその区画まで含むなら、部屋のまま
    expect(readPage(recess(), 1, full).rooms.length).toBe(2);
    no('RECESS');
    expect(readPage(recess(), 1, table).rooms.length).toBe(2);
  });
});

describe('ホールの続き', () => {
  const w = { u: P(1, 0), n: P(0, 1), o: 0, d: 120, t0: 0, t1: 3000, openings: [{ t0: 0, t1: 2000, kind: 'open', confidence: 0.5 }] };
  const at = (p: Vec2) => (p.y > 0 ? 1 : 2);
  const run = (segs: { a: Vec2; b: Vec2 }[], nameless = true) => hallJoinSpans([w], at, (l) => l === 1, (l) => l === 2 && nameless, segs, 20);
  it('線の描かれていない区切りをはさむ、名前の無い床をつなぐ', () => {
    expect(run([])).toMatchObject([{ t0: 0, t1: 2000, from: 2, to: 1 }]);
    // 残りが 70cm に満たないほど線（框・戸）が描かれていれば、別の床
    expect(run([{ a: P(0, 10), b: P(1500, 10) }])).toEqual([]);
    expect(run([], false)).toEqual([]);
  });
});

describe('ホールの続き・短い印（図面 1 枚を通して）', () => {
  /** ホール 1,820 × 5,460 の真ん中に、左右から短い壁の端が向かい合う。先の床に名前は無い */
  const house = () => {
    const d = draw();
    wallTo(d, 0, 0, 7280, 0);
    wallTo(d, 0, 0, 0, 5460);
    wallTo(d, 7280, 0, 7280, 5460);
    wallTo(d, 0, 5460, 7280, 5460);
    wallTo(d, 2730, 0, 2730, 5460);
    wallTo(d, 4550, 0, 4550, 5460);
    wallTo(d, 0, 2730, 3000, 2730);
    wallTo(d, 4280, 2730, 7280, 2730);
    label(d, '洋室', 1300, 1300);
    label(d, '寝室', 1300, 4100);
    label(d, '和室', 5900, 1300);
    label(d, '書斎', 5900, 4100);
    label(d, 'ホール', 3640, 4100);
    return d;
  };
  const halls = () => readPage(house(), 2).rooms.filter((r) => r.type === 'hall').map((r) => r.area);
  it('ひと続きのホールは 1 室', () => {
    expect(halls()).toHaveLength(1);
    expect(halls()[0]).toBeGreaterThan(9);
    no('HALL_SPAN_JOIN');
    expect(Math.max(...halls())).toBeLessThan(6);
  });
  it('長さ 340mm の通り口の印でも、壁の脇に描いた引戸を置く', () => {
    const circle = (cx: number, cy: number) => Array.from({ length: 20 }, (_, i) => ln(cx + 12.5 * Math.cos((i * Math.PI) / 10), cy + 12.5 * Math.sin((i * Math.PI) / 10), cx + 12.5 * Math.cos(((i + 1) * Math.PI) / 10), cy + 12.5 * Math.sin(((i + 1) * Math.PI) / 10)));
    const mark = (cx: number, cy: number, half: number) => [ln(cx - half, cy, cx + half, cy, 0.5), ...circle(cx - half - 29.5, cy), ...circle(cx + half + 29.5, cy)];
    const read = () => {
      const d = house();
      for (const y of [500, 1200, 3400, 4400]) d.segs.push(...mark(O, O + y, 202));
      d.segs.push(...mark(O + 2730, O + 1400, 170), ln(O + 2830, O + 1000, O + 2830, O + 1800, 0.2));
      const f = readPage(d, 2);
      return f.openings.filter((o) => o.kind === 'sliding').length;
    };
    expect(read()).toBe(1);
    no('SHORT_MARK');
    expect(read()).toBe(0);
  });
});

describe('バルコニー・設備・階段', () => {
  it('植栽で端の消えた手すりの二重線を、壁まで延ばして囲む', () => {
    const W = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1), d: 106 });
    const walls = [W(0, 0, 0, 6825), W(-1820, 0, 0, 0), W(-1820, 6825, 0, 6825)];
    const lines = [-1870, -1770].map((x) => ({ a: P(x, 800), b: P(x, 6000) }));
    const find = () => findBalconyRails({ bbox: { minX: -1820, minY: 0, maxX: 0, maxY: 6825 }, labels: [P(-900, 3400)], walls, wallPolys: [], closers: [], lines });
    expect(find()).toHaveLength(1);
    expect(find()[0].area).toBeGreaterThan(10);
    no('RAIL_EXTEND');
    expect(find()).toHaveLength(0);
  });
  it('洗濯機と同じ所・階段の段の上の、大きさだけで当てた洗面台を外す', () => {
    const item = (id: string, kind: FurnitureItem['kind'], x: number, y: number, w: number): FurnitureItem => ({ id, kind, x, y, rot: 0, w, roomId: 'h' });
    const f = () => ({ level: 1, rooms: [{ id: 'h', type: 'hall' }], stairs: [{ minX: 3000, minY: 0, maxX: 5000, maxY: 1000 }],
      planItems: [item('px1_1', 'washer', 500, 0, 0.7), item('pc1_1', 'washstand', 500, 0, 1.2), item('pc1_2', 'washstand', 4000, 100, 0.8), item('pc1_3', 'washstand', 2000, 0, 0.8), item('pn1_1', 'washstand', 4500, 100, 0.6)] }) as unknown as Floor;
    const run = () => { const a = f(); dropItemClashes([a]); return a.planItems!.map((i) => i.id); };
    expect(run()).toEqual(['px1_1', 'pc1_3', 'pn1_1']);
    no('ITEM_CLASH');
    expect(run()).toHaveLength(5);
  });
  it('角の升の先に UP の文字がある → 最初の列が短いかね折れ', () => {
    const st = (o: Partial<Stair>): Stair => ({ id: 's', minX: 0, minY: 0, maxX: 3185, maxY: 1365, kind: 'u', entry: 'e', goesUp: false, ...o });
    const run = (up: Vec2) => {
      const a = st({ minX: 910, maxY: 910, entry: 'w', goesUp: true });
      const b = st({});
      joinShortLegStairs([{ level: 1, stairs: [a] }, { level: 2, stairs: [b] }] as unknown as Floor[], (f) => (f.level === 1 ? { up: [up] } : undefined));
      return [a, b];
    };
    expect(run(P(455, 1500))).toMatchObject([{ kind: 'l', entry: 's', turn: 'right', minX: 0, maxY: 1365, flightWidth: 910 }, { kind: 'l', entry: 'e', turn: 'left' }]);
    // 文字が長い列の昇り口の側にあれば、そのまま
    expect(run(P(3300, 455))[0].kind).toBe('u');
    no('SHORT_LEG_STAIR');
    expect(run(P(455, 1500))[0].kind).toBe('u');
  });
});

describe('外壁の抜けの点検', () => {
  // 7,280 × 5,460 の平屋の左の辺に、幅 1,365・奥行 910 のくぼみ
  const loop = [P(0, 0), P(7280, 0), P(7280, 5460), P(0, 5460), P(0, 3185), P(910, 3185), P(910, 1820), P(0, 1820)];
  const house = (drop?: number): BuildingModel => {
    const walls = loop.map((a, i) => ({ id: `W${i}`, a, b: loop[(i + 1) % loop.length], thickness: 160, exterior: true, outsideSign: -1 })).filter((_, i) => i !== drop);
    const f = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls, openings: [], rooms: [{ id: 'R', name: 'LDK', type: 'ldk', polygon: loop, area: 38, labelPos: P(4000, 2700) }], stairs: [], outline: [loop] } as unknown as Floor;
    return { name: 't', floors: [f], northAngleDeg: 0, report: {} } as unknown as BuildingModel;
  };
  it('狭いくぼみの壁を、向かいの部屋の中から調べない。本当に壁が無ければ数える', () => {
    const at = (built: BuildingModel) => auditEnvelopeOf(house(), buildProbe(built).targets).walls;
    expect(at(house())).toEqual([]);
    expect(at(house(4)).length).toBeGreaterThan(0);
    no('NARROW_COURT_RAY');
    expect(at(house()).length).toBeGreaterThan(0);
  });
});
