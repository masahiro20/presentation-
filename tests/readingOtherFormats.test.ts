// 初めて見る描き方の図面（他社のソフト・間取り作成サービス）の読み方。線・塗りは全部ここで作った合成のもの
import { afterEach, describe, expect, it } from 'vitest';
import type { Opening, Room, Stair, Vec2, Wall } from '../src/core/types';
import { cleanRoomName, pageDrawingKind } from '../src/parser/assemble';
import { casementWindows } from '../src/parser/casementWindows';
import { fitToFillGaps } from '../src/parser/fillGaps';
import { classifyRoomName, isShaftName } from '../src/parser/labels';
import { panelChevrons } from '../src/parser/panelFolds';
import { trimPocketBands } from '../src/parser/pocketBands';
import { regularLines } from '../src/parser/regularLines';
import { solidBandTest } from '../src/parser/solidBands';
import { markSpecNotes } from '../src/parser/specNotes';
import { joinStackedMasks } from '../src/parser/stackedMasks';
import { findWinders, growByWinders, stairsFromWinders } from '../src/parser/winderStairs';
import type { Seg } from '../src/parser/walls';

const G = globalThis as { __READ?: Record<string, boolean> };
afterEach(() => { delete G.__READ; });

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const seg = (x0: number, y0: number, x1: number, y1: number, o: Partial<Seg> = {}): Seg => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, width: 0.1, dashed: false, source: 'stroke', ...o });
const wall = (id: string, x0: number, y0: number, x1: number, y1: number, o: Partial<Wall> = {}): Wall => ({ id, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: 150, exterior: false, ...o }) as Wall;
const op = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number, o: Partial<Opening> = {}): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, confidence: 0.8, ...o }) as Opening;

describe('壁の厚みの中で 2 枚に分けた白抜き', () => {
  it('長い辺が接する同じ長さの四角は 1 枚にする', () => {
    const out = joinStackedMasks([box(0, 0, 1600, 75), box(0, 75, 1600, 150)]);
    expect(out).toHaveLength(1);
    expect(Math.max(...out[0].map((p) => p.y)) - Math.min(...out[0].map((p) => p.y))).toBe(150);
  });
  it('長さの違うもの・離れたものはそのまま', () => {
    expect(joinStackedMasks([box(0, 0, 1600, 75), box(0, 75, 800, 150)])).toHaveLength(2);
    expect(joinStackedMasks([box(0, 0, 1600, 75), box(0, 175, 1600, 250)])).toHaveLength(2);
  });
});

describe('半分の厚みの濃い帯で描いた戸袋', () => {
  const walls = [wall('w', 0, 0, 5000, 0)];
  it('引戸の幅を、帯を除いた通れる幅にする', () => {
    const o = [op('o', 'w', 'sliding', 1000, 2700)];
    expect(trimPocketBands(walls, o, [box(1850, -75, 2700, -5)])).toBe(1);
    expect([o[0].t0, o[0].t1]).toEqual([1000, 1850]);
  });
  it('両側に帯のある引違い戸は変えない', () => {
    const o = [op('o', 'w', 'sliding', 1000, 2700)];
    expect(trimPocketBands(walls, o, [box(1850, -75, 2700, -5), box(1000, 5, 1850, 75)])).toBe(0);
  });
});

describe('外へ開く細い窓', () => {
  const walls = [wall('n', 0, 0, 8000, 0, { exterior: true })];
  const rooms = [{ id: 'r', name: '洋室', type: 'bedroom', polygon: box(0, 0, 8000, 4000), area: 32 }] as unknown as Room[];
  it('同じ階に 2 か所以上あれば窓にする', () => {
    const o = [op('a', 'n', 'door', 1000, 1600), op('b', 'n', 'door', 4000, 4600)];
    expect(casementWindows(walls, o, rooms, () => true)).toBe(2);
    expect(o.map((q) => q.kind)).toEqual(['window', 'window']);
  });
  it('1 か所だけ・人の通れる幅のものは戸のまま', () => {
    expect(casementWindows(walls, [op('a', 'n', 'door', 1000, 1600)], rooms, () => true)).toBe(0);
    expect(casementWindows(walls, [op('a', 'n', 'door', 1000, 1800), op('b', 'n', 'door', 4000, 4800)], rooms, () => true)).toBe(0);
  });
});

describe('塗りの壁の切れ目に建具を合わせる', () => {
  // 20m の壁。3,000〜3,800 だけ塗りが切れている
  const walls = [wall('w', 0, 0, 20000, 0)];
  const paint = [{ polygon: box(0, -75, 3000, 75), color: '#333333' }, { polygon: box(3800, -75, 20000, 75), color: '#333333' }];
  it('塗りの上にはみ出した分を切り取る', () => {
    const o = [op('o', 'w', 'sliding', 2750, 3800)];
    expect(fitToFillGaps(walls, o, paint)).toEqual({ fitted: 1, dropped: 0 });
    expect(Math.abs(o[0].t0 - 3000)).toBeLessThan(40);
  });
  it('足りない分が大きいとき（戸袋まで切れている）は広げない', () => {
    const o = [op('o', 'w', 'sliding', 3300, 3800)];
    fitToFillGaps(walls, o, paint);
    expect(o[0].t0).toBe(3300);
  });
  it('壁を塗っていない図面には何もしない', () => {
    const o = [op('o', 'w', 'sliding', 2750, 3800)];
    expect(fitToFillGaps(walls, o, [])).toEqual({ fitted: 0, dropped: 0 });
  });
});

describe('等間隔の平行線', () => {
  it('タイルの目地は外し、壁の 2 本線・サッシの線の束は残す', () => {
    const tiles = [0, 300, 600, 900, 1200].map((y) => seg(0, y, 3000, y));
    expect(regularLines(tiles).size).toBe(5);
    expect(regularLines([0, 150].map((y) => seg(0, y, 3000, y))).size).toBe(0);
    expect(regularLines([0, 30, 60, 90].map((y) => seg(0, y, 1600, y))).size).toBe(0);
  });
});

describe('板を 2 本線で描いた折れ戸', () => {
  it('くの字を 1 つ拾う', () => {
    const panel = (ax: number, ay: number, bx: number, by: number): Seg[] => {
      const L = Math.hypot(bx - ax, by - ay);
      const [nx, ny] = [(-(by - ay) / L) * 25, ((bx - ax) / L) * 25];
      return [seg(ax, ay, bx, by), seg(ax + nx, ay + ny, bx + nx, by + ny), seg(ax, ay, ax + nx, ay + ny), seg(bx, by, bx + nx, by + ny)];
    };
    const found = panelChevrons([...panel(0, 0, 180, 360), ...panel(385, 0, 205, 360)]);
    expect(found).toHaveLength(1);
    expect(Math.abs(found[0].apex.y - 360)).toBeLessThan(40);
  });
});

describe('厚みの違う塗りの壁', () => {
  const fills = [...Array(6)].map((_, i) => ({ polygon: box(0, i * 1000, 3000, i * 1000 + 150), color: '#000000' }));
  const at = (o: number) => (t: number, s: number) => ({ x: t, y: o + s });
  it('塗りで埋まった帯だけを壁とする', () => {
    const t = solidBandTest([...fills, { polygon: box(0, 8000, 3000, 8215), color: '#000000' }])!;
    expect(t(at(8107.5), 100, 2900, 215)).toBe(true);
    // 壁と壁の間（塗られていない）
    expect(t(at(575), 100, 2900, 850)).toBe(false);
  });
  it('塗りの壁が無い図面では使わない', () => {
    expect(solidBandTest([{ polygon: box(0, 0, 10, 10), color: '#ffffff' }])).toBeNull();
  });
});

describe('回り段の線', () => {
  // 内側の角 (1000,1000)。升は左上、段は右へ 8 段
  const fan = [seg(1000, 1000, 100, 480), seg(1000, 1000, 480, 100)];
  const treads = [...Array(8)].map((_, i) => seg(1000 + 250 * (i + 1), 100, 1000 + 250 * (i + 1), 1000));
  it('角の升と、そこから続く列を見つける', () => {
    const w = findWinders([...fan, ...treads]);
    expect(w).toHaveLength(1);
    expect(w[0].cell).toEqual(box(100, 100, 1000, 1000).reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), { minX: 1e9, minY: 1e9, maxX: -1e9, maxY: -1e9 }));
    expect(w[0].lanes.x).toEqual({ len: 2000, n: 8 });
  });
  it('段の続かない扇・四方に開く線は階段ではない', () => {
    expect(findWinders(fan)).toHaveLength(0);
    expect(findWinders([...fan, seg(1000, 1000, 1900, 1520), ...treads])).toHaveLength(0);
  });
  it('列だけ読めていた直階段に升を足して、かね折れにする', () => {
    const s: Stair = { id: 's', minX: 1000, minY: 100, maxX: 3000, maxY: 1000, kind: 'straight', entry: 'w', goesUp: true };
    growByWinders([s], findWinders([...fan, ...treads]));
    expect([s.kind, s.minX, s.entry, s.turn]).toEqual(['l', 100, 's', 'right']);
  });
  it('切断線の手前の数段だけの図も、UP の文字があれば階段にする', () => {
    const w = findWinders([...fan, ...treads.slice(0, 2)]);
    expect(stairsFromWinders([], w, 1, { up: [], down: [] })).toHaveLength(0);
    const [s] = stairsFromWinders([], w, 1, { up: [{ x: 550, y: 1200 }], down: [] });
    expect([s.minX, s.maxX, s.entry, s.goesUp]).toEqual([100, 1500, 's', true]);
  });
});

describe('室名', () => {
  it('切のままなら今までどおり', () => {
    G.__READ = { roomNames: false };
    expect(classifyRoomName('BR-4')).toBeNull();
    expect(isShaftName('DS-2')).toBe(false);
  });
  it('番号付き・英字の略号・中黒の入った略号', () => {
    G.__READ = { roomNames: true };
    expect(['BR-4', 'PR', 'BAL', 'W・I・C-2', 'W・I・C'].map(classifyRoomName)).toEqual(['bedroom', 'washroom', 'balcony', 'closet', 'closet']);
    expect(isShaftName('DS-2')).toBe(true);
    expect(cleanRoomName('DS-2')).toBeNull();
  });
  it('建材の注記の途中の行は室名にしない', () => {
    const t = (str: string, y: number, size = 150) => ({ str, x: 1000, y, size, angle: 0 });
    const out = markSpecNotes([t('収納ドア、両開、0812、', 0), t('プレーン（ホワイト）', 220), t('・床見切', 440), t('0604、クローゼット用', 2000), t('クローゼット', 4000), t('洗面、脱衣室', 6000)]);
    expect(out.map((q) => q.str.startsWith('※'))).toEqual([true, true, true, true, false, false]);
  });
});

describe('断面図の紙', () => {
  const page = (...xs: string[]) => xs.map((str) => ({ str }));
  const o = { docHasRooms: true, multiPage: true };
  it('室名が並んでいても、題が断面なら平面図として読まない', () => {
    const t = page('LDK', '洋室', 'トイレ', '玄関', 'S E C T I O N 1 / 1 0 0');
    G.__READ = { sectionSheet: false };
    expect(pageDrawingKind(t, o)).toBe('plan');
    G.__READ = { sectionSheet: true };
    expect(pageDrawingKind(t, o)).toBe('elevation');
    expect(pageDrawingKind(page('LDK', '洋室', 'トイレ', '道路斜線', '隣地斜線'), o)).toBe('elevation');
  });
  it('平面図の題・階の題が一緒にある紙は、平面図として読む', () => {
    G.__READ = { sectionSheet: true };
    expect(pageDrawingKind(page('LDK', '洋室', 'トイレ', '断面図', '1階平面図'), o)).toBe('plan');
    expect(pageDrawingKind(page('LDK', '洋室', 'トイレ', '断面図', '2F'), o)).toBe('plan');
  });
});
