// 読み取りの 4 巡目（チケット 40）の決まり。どれも作り物の形で、決まりを切ると直す前に戻ることまで確かめる
import { afterEach, describe, expect, it } from 'vitest';
import { buildFloor, detectPlans, splitStairRooms, type MmText, type PageMm } from '../src/parser/assemble';
import { addFramedPanes, findFramedPanes } from '../src/parser/framedPanes';
import { drawnDoorSpan, ensureGarageShutters, fitGarageShutterWalls, fitShuttersToPosts } from '../src/parser/garageShutter';
import { findRoomPiece } from '../src/parser/roomPieces';
import { stairlessRooms } from '../src/parser/stairRooms';
import { detectWalls, type Seg } from '../src/parser/walls';
import { isTiledBox, tileGridAcross } from '../src/parser/weakWallLines';
import type { Floor, Opening, Room, Stair, Vec2, Wall } from '../src/core/types';

const G = globalThis as Record<string, unknown>;
const KEYS = ['__NO_ROOM_PIECES', '__NO_FRAMED_PANES', '__NO_TILE_GRID_ACROSS', '__NO_TILE_NOT_STAIR', '__NO_SKEW_FACE', '__NO_GS_SPAN', '__NO_SHUTTER_TO_POSTS', '__NO_STAIR_LANDING', '__NO_MARKED_NOT_FIX', '__NO_STAIRLESS_NOTE'];
afterEach(() => { for (const k of KEYS) delete G[k]; });
const P = (x: number, y: number): Vec2 => ({ x, y });
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const line = (x0: number, y0: number, x1: number, y1: number, width = 0.12): Seg => ({ a: P(x0, y0), b: P(x1, y1), width, dashed: false, source: 'stroke' });
const room = (id: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, more: Partial<Room> = {}): Room => ({ id, name: id, type, polygon: rect(x0, y0, x1, y1), area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: P((x0 + x1) / 2, (y0 + y1) / 2), ...more });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: 120, exterior: false });
const op = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, confidence: 0.8 }) as Opening;

describe('2 つに分かれて読まれた部屋', () => {
  // 洗面 2,730 × 2,730（7.45 ㎡ = 4.6 帖・図面 5.8 帖）の右に、折れ戸で仕切った洗濯機の並び 730 × 2,730（1.2 帖）
  const wash = room('A', 'washroom', 0, 0, 2730, 2730, { labeledTatami: 5.8 });
  const part = room('B', 'storage', 2730, 0, 3460, 2730, { inferred: true });
  const w = [wall('W', 2730, 0, 2730, 2730)];
  it('戸でつながる名前の無い区画を足すと、書いてある帖数に合う → 1 室', () => {
    const got = findRoomPiece([wash, part], w, [op('O', 'W', 'door', 300, 2400)]);
    expect(got?.keep).toBe(wash);
    expect(got?.gone).toBe(part);
    G.__NO_ROOM_PIECES = true;
    expect(findRoomPiece([wash, part], w, [op('O', 'W', 'door', 300, 2400)])).toBeNull();
  });
  it('名前の書いてある部屋・足しても帖数に合わない区画・壁で仕切られた区画は、そのまま', () => {
    const o = [op('O', 'W', 'door', 300, 2400)];
    expect(findRoomPiece([wash, { ...part, inferred: false }], w, o)).toBeNull();
    expect(findRoomPiece([{ ...wash, labeledTatami: 7 }, part], w, o)).toBeNull();
    expect(findRoomPiece([wash, part], w, [op('O', 'W', 'door', 300, 1000)])).toBeNull();
  });
  it('戸の無い口だけの、半帖ほどのくぼみは、その部屋の一部。戸のある物入は別の部屋', () => {
    const r = room('L', 'washroom', 0, 0, 1820, 1820);
    const nook = room('N', 'storage', 1820, 0, 2400, 910, { inferred: true });
    const nw = [wall('W', 1820, 0, 1820, 1820)];
    expect(findRoomPiece([r, nook], nw, [op('O', 'W', 'open', 100, 800)])?.why).toBe('nook');
    expect(findRoomPiece([r, nook], nw, [op('O', 'W', 'door', 100, 800)])).toBeNull();
  });
});

describe('枠つきのガラスだけの間仕切り', () => {
  // 右と左の壁の間に、1,400mm のガラス（中心の太い線＋両端の枠 2 本ずつ）
  const pane = (x0: number, x1: number, y: number): Seg[] => [line(x0, y, x1, y, 0.36), ...[x0, x0 - 24, x1, x1 + 24].map((x) => line(x, y - 52, x, y + 52, 0.36))];
  const ww = (x0: number, y0: number, x1: number, y1: number, g: number) => {
    const L = Math.hypot(x1 - x0, y1 - y0);
    const u = P((x1 - x0) / L, (y1 - y0) / L);
    const n = P(-u.y, u.x);
    return { a: P(x0, y0), b: P(x1, y1), u, n, d: 104, t0: x0 * u.x + y0 * u.y, t1: x0 * u.x + y0 * u.y + L, o: x0 * n.x + y0 * n.y, g, openings: [], joinedA: true, joinedB: true };
  };
  it('両端が壁に届くガラスを、壁ごと足す', () => {
    const walls = [ww(1000, 0, 1000, 3000, 1), ww(2560, 0, 2560, 3000, 1)];
    const got = addFramedPanes(walls, findFramedPanes(pane(1080, 2480, 1500)));
    expect(got).toHaveLength(1);
    expect(walls).toHaveLength(3);
    expect(walls[2].openings).toHaveLength(1);
    G.__NO_FRAMED_PANES = true;
    expect(findFramedPanes(pane(1080, 2480, 1500))).toEqual([]);
  });
  it('どこにも届かないもの（家具・庭の柵）と、枠の無い線は足さない', () => {
    const walls = [ww(0, 0, 0, 3000, 1)];
    expect(addFramedPanes(walls, findFramedPanes(pane(1080, 2480, 1500)))).toEqual([]);
    expect(findFramedPanes([line(1080, 1500, 2480, 1500, 0.36)])).toEqual([]);
  });
});

describe('床のタイルの升目', () => {
  const grid = (x0: number, y0: number, x1: number, y1: number, p: number): Seg[] => {
    const out: Seg[] = [];
    for (let x = x0; x <= x1; x += p) out.push(line(x, y0, x, y1));
    for (let y = y0; y <= y1; y += p) out.push(line(x0, y, x1, y));
    return out;
  };
  const nw = { a: P(0, 1500), b: P(3000, 1500), u: P(1, 0), n: P(0, 1), d: 100, t0: 0, t1: 3000, o: 1500 } as unknown as Parameters<typeof tileGridAcross>[0];
  it('升目がまたいで続く「壁」は壁ではない。等間隔でない線・片方の向きだけの線は升目ではない', () => {
    expect(tileGridAcross(nw, 0, 1820, grid(0, 0, 3000, 3000, 300).filter((s) => s.a.y !== 1500))).toBe(true);
    expect(tileGridAcross(nw, 0, 1820, [300, 700, 1250, 1500].map((x) => line(x, 0, x, 3000)))).toBe(false);
    G.__NO_TILE_GRID_ACROSS = true;
    expect(tileGridAcross(nw, 0, 1820, grid(0, 0, 3000, 3000, 300))).toBe(false);
  });
  it('両方の向きに同じ間隔で並ぶ線の範囲は、階段ではない。階段は、段に直交する線が等間隔に並ばない', () => {
    const box = { minX: 0, minY: 0, maxX: 1200, maxY: 1200, treadOrient: 'v' as const };
    expect(isTiledBox(box, grid(0, 0, 1200, 1200, 303))).toBe(true);
    const stair = [0, 1, 2, 3, 4, 5].map((k) => line(k * 240, 0, k * 240, 910));
    expect(isTiledBox({ ...box, maxY: 910 }, [...stair, line(0, 30, 1200, 30), line(0, 455, 1200, 455), line(0, 880, 1200, 880)])).toBe(false);
    G.__NO_TILE_NOT_STAIR = true;
    expect(isTiledBox(box, grid(0, 0, 1200, 1200, 303))).toBe(false);
  });
});

describe('車庫のシャッターの位置と幅', () => {
  // 7,280 の辺の中ほど、900〜6,400 に扉。両脇のレールと、開閉機の中央のレール
  const garage = room('G', 'garage', 0, 0, 7280, 7000, { garageKind: 'builtin' });
  const three = [wall('W1', 0, 0, 7280, 0), wall('W2', 7280, 0, 7280, 7000), wall('W3', 0, 0, 0, 7000)];
  const rails = [line(900, 6950, 900, 4400), line(6400, 6950, 6400, 4400), line(3620, 6950, 3620, 3800), line(3680, 6950, 3680, 3800)];
  const panel = line(880, 7010, 6420, 7010);
  const read = (lines: Seg[]) => {
    const walls = three.map((w) => ({ ...w }));
    const openings: Opening[] = [];
    ensureGarageShutters(walls, openings, [garage], 1, lines);
    fitGarageShutterWalls({ walls, openings });
    return openings.map((o) => Math.round(o.t1 - o.t0));
  };
  it('両脇のレールの間を、切れずに通る扉の線があれば 1 枚の扉', () => {
    expect(read([...rails, panel])).toEqual([5500]);
    G.__NO_GS_SPAN = true;
    const before = read([...rails, panel]);
    expect(before.reduce((s, q) => s + q, 0)).toBeGreaterThan(6000);
  });
  it('扉の線が通っていなければ、中央のレールで 2 枚。レールが片側だけ・左右がそろわないときは、辺いっぱいのまま', () => {
    expect(read(rails)).toHaveLength(2);
    const at = (l: Seg[]) => drawnDoorSpan(P(0, 7000), P(7280, 7000), P(0, -1), l);
    expect(at([rails[0]])).toBeNull();
    expect(at([rails[0], line(5400, 6950, 5400, 4400)])).toBeNull();
  });
  it('補ったシャッターを、柱・袖壁の塗りの間に合わせる（枚数が合うときだけ）', () => {
    const w = wall('W', 0, 0, 10000, 0);
    const mk = () => [op('F0-W-ASH1', 'W', 'shutter', 100, 4900), op('F0-W-ASH2', 'W', 'shutter', 5100, 9900)];
    const posts = [rect(0, -60, 900, 60), rect(5200, -60, 5500, 60), rect(9800, -60, 10000, 60)];
    const a = mk();
    expect(fitShuttersToPosts([w], a, posts)).toBe(2);
    expect(a.map((o) => Math.round(((o.t1 - o.t0) / 100)) * 100)).toEqual([4300, 4300]);
    // 塗りがずっと続いていて、扉の所だけ白く抜いて描いた図面
    const b = mk();
    expect(fitShuttersToPosts([w], b, [rect(0, -60, 10000, 60)], [rect(900, -70, 5200, 70), rect(5500, -70, 9800, 70)])).toBe(2);
    expect(fitShuttersToPosts([w], mk(), [posts[0], posts[2]])).toBe(0);
    G.__NO_SHUTTER_TO_POSTS = true;
    expect(fitShuttersToPosts([w], mk(), posts)).toBe(0);
  });
});

describe('斜めの壁の面の線', () => {
  // 16° の壁。塗りの面の線は通しで、柱の間の面の線は 11mm 内側に描かれている
  const th = (16 * Math.PI) / 180;
  const u = P(Math.cos(th), Math.sin(th));
  const at = (t: number, o: number) => P(5000 + u.x * t - u.y * o, 5000 + u.y * t + u.x * o);
  const segs = (): Seg[] => {
    const s = (t0: number, t1: number, o: number): Seg => ({ a: at(t0, o), b: at(t1, o), width: 0.36, dashed: false, source: 'stroke' });
    const poly = [at(0, -53), at(9000, -53), at(9000, 53), at(0, 53)];
    return [...poly.map((a, i): Seg => ({ a, b: poly[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: '#808080' })), s(0, 9000, -53), s(0, 9000, 53), s(3000, 4700, -42), s(3000, 4700, 42)];
  };
  /** 壁の区間の数（面の線を窓の線と数えると、そこで切れる） */
  const parts = () => detectWalls(segs(), []).pieces.length;
  it('面から 12mm までの線は、面の線（窓のガラスの線ではない）', () => {
    expect(parts()).toBe(1);
    G.__NO_SKEW_FACE = true;
    expect(parts()).toBeGreaterThan(1);
  });
});

/** 塗りの壁の図面の 1 ページ */
function sheet(level: string) {
  const O = 5000;
  const H = 53;
  const segs: Seg[] = [line(0, 0, 500, 0), line(29000, 20500, 29700, 20500), line(29700, 20000, 29700, 21000)];
  const colorFills: PageMm['colorFills'] = [];
  const texts: MmText[] = [];
  const t = (str: string, x: number, y: number, size = 300) => texts.push({ str, x: O + x, y: O + y, size, angle: 0 });
  t(`${level} 階`, 1500, 9600, 398);
  t('平 面 図', 2950, 9600, 398);
  const w = (x0: number, y0: number, x1: number, y1: number, e0 = H, e1 = H) => {
    const r = x0 === x1 ? rect(O + x0 - H, O + y0 - e0, O + x0 + H, O + y1 + e1) : rect(O + x0 - e0, O + y0 - H, O + x1 + e1, O + y0 + H);
    colorFills.push({ poly: r, color: '#808080' });
    r.forEach((a, i) => segs.push({ a, b: r[(i + 1) % 4], width: 0, dashed: false, source: 'fill', color: '#808080' }, { a, b: r[(i + 1) % 4], width: 0.5, dashed: false, source: 'stroke' }));
  };
  const l = (x0: number, y0: number, x1: number, y1: number, width = 0.12) => segs.push(line(O + x0, O + y0, O + x1, O + y1, width));
  const read = (lv: number): Floor => {
    const plans = detectPlans([{ pageIndex: 0, segs, arcs: [], texts, fills: [], masks: [], colorFills }], []);
    expect(plans).toHaveLength(1);
    const f = buildFloor(plans[0], lv, 0, []);
    splitStairRooms(f);
    return f;
  };
  return { t, w, l, read };
}

describe('階段の昇り口の前の床', () => {
  // 左の縦長の部屋（幅 1,820）: 上から、床 1,100・折り返し階段・パントリー。右は LDK
  const read = () => {
    const s = sheet('1');
    s.w(0, 0, 7280, 0);
    s.w(0, 8190, 7280, 8190);
    s.w(0, 0, 0, 8190);
    s.w(7280, 0, 7280, 8190);
    s.w(1820, 0, 1820, 8190);
    s.w(0, 2730, 1820, 2730);
    s.w(910, 3900, 910, 5700, 0, 0);
    for (let k = 0; k < 9; k++) {
      s.l(60, 3900 + 227.5 * k, 850, 3900 + 227.5 * k);
      s.l(970, 3900 + 227.5 * k, 1760, 3900 + 227.5 * k);
    }
    s.l(60, 6500, 1760, 6500);
    s.t('UP', 455, 3700, 200);
    s.t('階段', 910, 4400, 250);
    s.t('パントリー', 910, 7300, 250);
    s.t('ＬＤＫ', 4500, 4000);
    s.t('玄関', 910, 1300);
    return s.read(1);
  };
  it('階段ではなくホール。決まりを切ると階段に入る（直す前）', () => {
    const f = read();
    const st = f.rooms.find((r) => r.type === 'stairs')!;
    expect(f.rooms.some((r) => r.type === 'hall' && r.area > 1.2)).toBe(true);
    G.__NO_STAIR_LANDING = true;
    const g = read();
    expect(g.rooms.find((r) => r.type === 'stairs')!.area).toBeGreaterThan(st.area + 1.2);
  });
});

describe('通り口の印のある窓', () => {
  const read = () => {
    const s = sheet('2');
    s.w(0, 0, 7280, 0);
    s.w(0, 8190, 7280, 8190);
    s.w(0, 0, 0, 8190);
    s.w(7280, 0, 7280, 8190);
    // バルコニー（左 1,820）と洋室の間。2,000〜2,900 が片引き戸
    s.w(1820, 0, 1820, 2000, 53, 0);
    s.w(1820, 2900, 1820, 8190, 0);
    for (const x of [1820 - 53, 1820 + 53]) s.l(x, 2000, x, 2900);
    for (const x of [1820 - 24, 1820 - 10]) s.l(x, 2000, x, 2900, 0.36);
    for (const y of [2000, 2024, 2876, 2900]) s.l(1820 - 53, y, 1820 + 53, y, 0.36);
    const mark = (x: number, y: number) => {
      s.l(x - 200, y, x + 200, y, 0.36);
      for (const c of [x - 229.5, x + 229.5]) for (let i = 0; i < 20; i++) s.l(c + 12.5 * Math.cos((i / 10) * Math.PI), y + 12.5 * Math.sin((i / 10) * Math.PI), c + 12.5 * Math.cos(((i + 1) / 10) * Math.PI), y + 12.5 * Math.sin(((i + 1) / 10) * Math.PI));
    };
    mark(1820, 2450);
    for (const y of [5000, 5600, 6200, 6800]) mark(5000, y);
    s.t('バルコニー', 900, 5000, 250);
    s.t('洋室', 4500, 3500);
    return s.read(2);
  };
  it('開かないガラス（FIX）と読まない', () => {
    const o = read().openings.find((q) => q.kind === 'window')!;
    expect(o.sill).toBe(0);
    expect(o.sash).toBe('slide');
    G.__NO_MARKED_NOT_FIX = true;
    expect(read().openings.find((q) => q.kind === 'window')!.sash).toBe('fix');
  });
});

describe('段の形を読めなかった階段', () => {
  const st = { id: 'S', minX: 0, minY: 0, maxX: 910, maxY: 2730, kind: 'straight', entry: 's', goesUp: true } as Stair;
  const r = room('階段', 'stairs', 0, 0, 910, 2730);
  it('その階にも上下の階にも段が無ければ、要確認に出す', () => {
    expect(stairlessRooms([{ level: 1, rooms: [r], stairs: [] }])).toEqual([{ level: 1, name: '階段' }]);
    expect(stairlessRooms([{ level: 1, rooms: [r], stairs: [st] }])).toEqual([]);
    expect(stairlessRooms([{ level: 1, rooms: [], stairs: [st] }, { level: 2, rooms: [r], stairs: [] }])).toEqual([]);
    G.__NO_STAIRLESS_NOTE = true;
    expect(stairlessRooms([{ level: 1, rooms: [r], stairs: [] }])).toEqual([]);
  });
});
