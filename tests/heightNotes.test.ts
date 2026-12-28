/** 図面の高さの書き込み（parser/heightNotes.ts）。根拠があるときだけ 3D に入れ、弱いものは要確認 */
import { afterEach, describe, expect, it } from 'vitest';
import { applyHouseHeightNotes, parseCeilingMark, parseLevelMark, readFloorHeightNotes, readHouseHeightNotes } from '../src/parser/heightNotes';
import type { Floor, Opening, Room, RoomType, Stair, Vec2, Wall } from '../src/core/types';

const g = globalThis as { __NO_HEIGHT_NOTES?: boolean; __NO_STAIR_STORY?: boolean };
afterEach(() => { delete g.__NO_HEIGHT_NOTES; delete g.__NO_STAIR_STORY; });

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const room = (id: string, name: string, type: RoomType, p: Vec2[]): Room => ({ id, name, type, polygon: p, labelPos: { x: (p[0].x + p[2].x) / 2, y: (p[0].y + p[2].y) / 2 }, area: 10 }) as Room;
const t = (str: string, x: number, y: number) => ({ str, x, y, size: 200 });
const house = (stairs: Stair[] = []) => {
  const ldk = room('l', 'LDK', 'ldk', rect(0, 0, 6000, 5000));
  const tatami = room('t', '畳コーナー', 'japanese', rect(6000, 0, 9000, 5000));
  const bath = room('b', '洗面', 'washroom', rect(0, 5000, 9000, 8000));
  return { rooms: [ldk, tatami, bath], walls: [] as Wall[], openings: [] as Opening[], stairs, ldk, tatami, bath };
};
const floors = (): Floor[] => [1, 2].map((level) => ({ level, elevation: level === 1 ? 550 : 3450, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [room(`r${level}`, 'LDK', 'ldk', rect(0, 0, 5000, 5000))], stairs: [], outline: [] }));

describe('床の高さの文字', () => {
  it.each([['FL+150', 150, 'fl'], ['1FL-100', -100, 'fl'], ['FL±0', 0, 'fl'], ['±0', 0, 'bare'], ['＋150', 150, 'bare'], ['段差300上がり', 300, 'word'], ['小上がり H=400', 400, 'word'], ['床下げ150', null, null], ['150下がり', -150, 'word']])('%s', (s, v, k) => {
    const m = parseLevelMark(s as string);
    expect(m && m.value).toBe(v);
    expect(m && m.strength).toBe(k);
  });
  it('GL からの高さ・寸法・窓の記号は床の段差ではない', () => {
    for (const s of ['GL+600', '設計GL-300', '3,640', '16520', 'H2200', '±50', 'W2000']) expect(parseLevelMark(s)).toBeNull();
  });
});

describe('天井の文字', () => {
  it('高さのあるもの・無いもの', () => {
    expect(parseCeilingMark('天井高２．６ｍ')).toEqual({ value: 2600, low: false });
    expect(parseCeilingMark('下がり天井 CH=2,200')).toEqual({ value: 2200, low: true });
    expect(parseCeilingMark('天井高低い物入')).toEqual({ low: true });
    expect(parseCeilingMark('天井付け窓')).toBeNull();
  });
});

describe('勾配天井', () => {
  it('天井は平らなまま、階ごとに 1 件の要確認。脇に書いた高さも添える', () => {
    const h = house();
    const n = readFloorHeightNotes(h, [t('勾配天井', 1000, 1000), t('H2400～3400', 1000, 1250), t('勾配天井', 3000, 6000), t('上部勾配天井', 7000, 1000)]);
    expect(n.filter((q) => q.kind === 'slopeCeiling')).toMatchObject([{ state: 'ask', text: '勾配天井 H2400~3400・勾配天井', rooms: [{ name: 'LDK' }, { name: '洗面' }] }]);
    expect(h.ldk.ceilingHeight).toBeUndefined();
  });
  it('「CH 4000～」も勾配天井の書き込みとして確かめてもらう', () => {
    expect(readFloorHeightNotes(house(), [t('（CH 4,000～）', 1000, 1000)]).some((q) => q.kind === 'slopeCeiling')).toBe(true);
  });
});

describe('部屋に入れる・入れない', () => {
  it('FL の印・段差の語は、その部屋の床に入れる', () => {
    const h = house();
    const n = readFloorHeightNotes(h, [t('FL+300', 7000, 1000), t('100下がり', 1000, 6000)]);
    expect(h.tatami.floorOffset).toBe(300);
    expect(h.bath.floorOffset).toBe(-100);
    expect(n.map((x) => x.state)).toEqual(['applied', 'applied']);
  });
  it('「+150」だけなら要確認。±0 と書き分けた図なら入れる', () => {
    const a = house();
    expect(readFloorHeightNotes(a, [t('+150', 1000, 6000)])).toMatchObject([{ kind: 'level', state: 'ask', value: 150 }]);
    expect(a.bath.floorOffset).toBeUndefined();
    const b = house();
    readFloorHeightNotes(b, [t('±0', 1000, 1000), t('+150', 1000, 6000)]);
    expect(b.bath.floorOffset).toBe(150);
  });
  it('同じ部屋に違う高さが 2 つあるときは決めない', () => {
    const h = house();
    const n = readFloorHeightNotes(h, [t('FL+150', 1000, 6000), t('FL+300', 8000, 6000)]);
    expect(h.bath.floorOffset).toBeUndefined();
    expect(n).toMatchObject([{ state: 'ask' }]);
    expect(n[0].value).toBeUndefined();
  });
  it('窓のそばの「FL+900」は窓の腰高。床を上げない', () => {
    const h = house();
    h.walls = [{ id: 'w', a: { x: 0, y: 8000 }, b: { x: 9000, y: 8000 }, thickness: 150, exterior: true } as Wall];
    h.openings = [{ id: 'o', wallId: 'w', t0: 1000, t1: 2600, kind: 'window' } as Opening];
    expect(readFloorHeightNotes(h, [t('FL+900', 1800, 7500)])).toEqual([]);
    expect(h.bath.floorOffset).toBeUndefined();
  });
  it('「スイッチニッチ」「笠木」のすぐ下の FL+ は、その物の取付の高さ。床を上げない', () => {
    const f = house();
    readFloorHeightNotes(f, [t('スイッチニッチ', 3000, 2000), t('FL+1300', 3000, 2250)]);
    expect(f.ldk.floorOffset ?? 0).toBe(0);
    const far = house();
    readFloorHeightNotes(far, [t('スイッチニッチ', 500, 500), t('FL+150', 4500, 4000)]);
    expect(far.ldk.floorOffset).toBe(150);
  });
  it('居室の中の DN は段差の要確認。階段のそばの DN は何も言わない', () => {
    expect(readFloorHeightNotes(house(), [t('DN', 3000, 3000)])).toMatchObject([{ kind: 'step', state: 'ask' }]);
    const st = { id: 's', minX: 3200, maxX: 4200, minY: 2000, maxY: 4500 } as Stair;
    expect(readFloorHeightNotes(house([st]), [t('DN', 3000, 3000)])).toEqual([]);
  });
  it('建物の外の「天井低い」「H2200」は、線と矢印の先の部屋を候補にして要確認（天井は変えない）', () => {
    const h = house();
    const line = { a: { x: 0, y: 5000 }, b: { x: 11000, y: 5000 } };
    const arrow = { a: { x: 10000, y: 6400 }, b: { x: 10000, y: 5000 } };
    const n = readFloorHeightNotes(h, [], [line, arrow], [t('天井低い', 10000, 6600), t('H2200', 11200, 6600)]);
    expect(n).toMatchObject([{ kind: 'lowCeiling', state: 'ask', value: 2200, rooms: [{ name: '洗面' }] }]);
    expect(h.bath.ceilingHeight).toBeUndefined();
  });
  it('切ると読まない', () => {
    g.__NO_HEIGHT_NOTES = true;
    expect(readFloorHeightNotes(house(), [t('FL+300', 7000, 1000)])).toEqual([]);
  });
});

describe('家ぜんたいの書き込み', () => {
  it('階の付いた階高・1FL=GL+600 は入れて、上の階の床も動かす', () => {
    const f = floors();
    const w = applyHouseHeightNotes(f, readHouseHeightNotes(['1階階高 3,000', '1FL=GL+600']), false);
    expect(f[0].height).toBe(3000);
    expect(f[0].elevation).toBe(600);
    expect(f[1].elevation).toBe(3600);
    expect(w).toHaveLength(2);
  });
  it('どの階か書いていない階高・「〜ほど上げる」・蹴上をそろえるは要確認', () => {
    const f = floors();
    applyHouseHeightNotes(f, readHouseHeightNotes(['階高2850', '深基礎か高基礎で床を通常より200ほど上げる', '階段の蹴上をそろえる']), false);
    expect(f[0].height).toBe(2900);
    expect(f[0].elevation).toBe(550);
    expect(f[0].heightNotes!.map((n) => [n.kind, n.state, n.value])).toEqual([['story', 'ask', 2850], ['footing', 'ask', 200], ['riser', 'ask', undefined]]);
  });
  it('段数とそろって書いてある階高は、2 階建てなら 1 階から 2 階へ昇る高さ（1 段 150〜230mm のとき）', () => {
    const f = floors();
    applyHouseHeightNotes(f, readHouseHeightNotes(['階高：3300', '段数：16段']), false);
    expect(f[0].height).toBe(3300);
    expect(f[1].elevation).toBe(f[0].elevation + 3300);
    const odd = floors();
    applyHouseHeightNotes(odd, readHouseHeightNotes(['階高：3300', '段数：8段']), false);
    expect(odd[0].height).toBe(2900);
    g.__NO_STAIR_STORY = true;
    const was = floors();
    applyHouseHeightNotes(was, readHouseHeightNotes(['階高：3300', '段数：16段']), false);
    expect(was[0].height).toBe(2900);
  });
  it('立面図の高さがあれば、平面図の書き込みでは動かさない（食い違うときだけ要確認）', () => {
    const f = floors();
    applyHouseHeightNotes(f, readHouseHeightNotes(['1階階高 3000', '2階階高 2900', '基礎を200上げる']), true);
    expect(f[0].height).toBe(2900);
    expect((f[0].heightNotes ?? []).length).toBe(1);
    expect(f[1].heightNotes).toBeUndefined();
  });
});
