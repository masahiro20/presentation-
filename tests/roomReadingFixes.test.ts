// 部屋の名前・帖数を図面の文字で直す（roomReadingFixes.ts）
import { afterEach, describe, expect, it } from 'vitest';
import { dropStrayNameParts, fixRoomReadings, voidInsideStairs } from '../src/parser/roomReadingFixes';
import type { Room, RoomType, Vec2 } from '../src/core/types';

const P = (x: number, y: number): Vec2 => ({ x, y });
const room = (id: string, name: string, type: RoomType, x0: number, y0: number, x1: number, y1: number, extra: Partial<Room> = {}): Room => ({
  id, name, type, polygon: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: P((x0 + x1) / 2, (y0 + y1) / 2), ...extra,
});
const t = (str: string, x: number, y: number) => ({ str, x, y });
const FLAGS = ['__NO_PET_TOILET', '__NO_LONE_P_PANTRY', '__NO_TWIN_LABEL_TATAMI', '__NO_STRAY_NAME_PART', '__NO_STAIR_WELL_VOID', '__NO_STAIR_LEG_ROOM'] as const;
afterEach(() => {
  for (const f of FLAGS) delete (globalThis as Record<string, unknown>)[f];
});

describe('ペットのトイレ', () => {
  // ガラス張りの猫部屋: 中に「ｷｬｯﾄｳｫｰｸ」と猫のトイレの「ﾄｲﾚ」
  const make = () => [room('R1', 'トイレ', 'toilet', 9326, 13000, 11500, 14500), room('R2', 'トイレ', 'toilet', 0, 0, 910, 1820)];
  const texts = [t('ｷｬｯﾄｳｫｰｸ', 10659, 13438), t('ﾄｲﾚ', 10769, 14261), t('トイレ', 455, 900)];
  it('猫・ペットの文字と同じ区画の「ﾄｲﾚ」は人のトイレにしない', () => {
    const rs = make();
    const notes = fixRoomReadings(rs, texts, 1);
    expect(rs[0].name).toBe('キャットウォーク');
    expect(rs[0].type).toBe('other');
    // 人のトイレはそのまま
    expect(rs[1].type).toBe('toilet');
    expect(notes.some((n) => n.includes('ペット用'))).toBe(true);
  });
  it('切り替え（__NO_PET_TOILET）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_PET_TOILET = true;
    const rs = make();
    fixRoomReadings(rs, texts, 1);
    expect(rs[0].type).toBe('toilet');
  });
});

describe('「P」1 文字の区画', () => {
  const make = () => [
    room('R1', 'シューズクローク', 'storage', 5000, 8500, 8000, 10000, { inferred: true }),
    room('R2', 'ＬＤＫ', 'ldk', 5000, 10000, 13000, 14500),
    room('R3', '玄関', 'entrance', 3000, 8500, 5000, 10000),
  ];
  it('キッチン・LDK に接するならパントリー', () => {
    const rs = make();
    fixRoomReadings(rs, [t('ｐ', 6501, 9256)], 1);
    expect(rs[0].name).toBe('パントリー');
    expect(rs[0].inferred).toBe(false);
  });
  it('キッチンに接しない・「P」が無い・推定でない名前の区画は変えない', () => {
    const rs = make();
    rs[1].type = 'bedroom';
    fixRoomReadings(rs, [t('ｐ', 6501, 9256)], 1);
    expect(rs[0].name).toBe('シューズクローク');
    const rs2 = make();
    fixRoomReadings(rs2, [t('S', 6501, 9256)], 1);
    expect(rs2[0].name).toBe('シューズクローク');
    const rs3 = make();
    rs3[0].inferred = false;
    fixRoomReadings(rs3, [t('ｐ', 6501, 9256)], 1);
    expect(rs3[0].name).toBe('シューズクローク');
  });
  it('切り替え（__NO_LONE_P_PANTRY）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_LONE_P_PANTRY = true;
    const rs = make();
    fixRoomReadings(rs, [t('ｐ', 6501, 9256)], 1);
    expect(rs[0].name).toBe('シューズクローク');
  });
});

describe('1 つの区画に同じ室名と帖数が 2 組', () => {
  // 壁の無い 1 室（2,730 × 5,460 = 14.91 ㎡ = 9.2 帖）に「洋室（4.5帖）」が 2 つ
  const make = () => [room('R2', '洋室', 'bedroom', 6370, 1820, 9100, 7280, { labeledTatami: 4.5 })];
  const texts = [t('洋室', 7735, 3000), t('(4.5帖)', 7735, 3300), t('洋室', 7735, 5800), t('(4.5帖)', 7735, 6100)];
  it('帖数は 2 つの合計（9 帖）', () => {
    const rs = make();
    const notes = fixRoomReadings(rs, texts, 2);
    expect(rs[0].labeledTatami).toBe(9);
    expect(notes[0]).toContain('1 室として');
  });
  it('名前が違う・帖数が 1 つだけなら変えない', () => {
    const rs = make();
    fixRoomReadings(rs, [t('洋室', 7735, 3000), t('(4.5帖)', 7735, 3300), t('WIC', 7735, 5800)], 2);
    expect(rs[0].labeledTatami).toBe(4.5);
  });
  it('切り替え（__NO_TWIN_LABEL_TATAMI）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_TWIN_LABEL_TATAMI = true;
    const rs = make();
    fixRoomReadings(rs, texts, 2);
    expect(rs[0].labeledTatami).toBe(4.5);
  });
});

describe('つないだ名前の、区画の外にしか文字の無い部分', () => {
  const make = () => [room('R2', 'ホール・吹抜', 'hall', 2395, 2730, 5125, 3640)];
  // 「吹抜」の文字は階段の中（区画の外）
  const texts = [t('ホール', 3000, 3200), t('吹抜', 4215, 1300)];
  it('外す', () => {
    const rs = make();
    fixRoomReadings(rs, texts, 2);
    expect(rs[0].name).toBe('ホール');
  });
  it('文字が区画の中にあれば残す', () => {
    const rs = make();
    fixRoomReadings(rs, [t('ホール', 3000, 3200), t('吹抜', 4500, 3300)], 2);
    expect(rs[0].name).toBe('ホール・吹抜');
  });
  it('切り替え（__NO_STRAY_NAME_PART）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_STRAY_NAME_PART = true;
    const rs = make();
    fixRoomReadings(rs, texts, 2);
    expect(rs[0].name).toBe('ホール・吹抜');
  });
});

describe('階段を分けたあとの名前', () => {
  // 階段を別の区画に分ける前は「ホール・吹抜」（吹抜の文字は階段の範囲の中）。分けたあとのホールに「吹抜」の文字は無い
  it('分けたあとの区画に文字の無い名前（吹抜）は外す', () => {
    const rs = [room('R1', 'ホール・吹抜', 'hall', 0, 0, 1820, 910), room('R2', '階段', 'stairs', 0, 910, 1820, 2730)];
    dropStrayNameParts(rs, [t('ホール', 900, 450), t('吹抜', 900, 1800)]);
    expect(rs[0].name).toBe('ホール');
  });
  it('切り替え（__NO_STRAY_NAME_PART）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_STRAY_NAME_PART = true;
    const rs = [room('R1', 'ホール・吹抜', 'hall', 0, 0, 1820, 910)];
    dropStrayNameParts(rs, [t('ホール', 900, 450), t('吹抜', 900, 1800)]);
    expect(rs[0].name).toBe('ホール・吹抜');
  });
});

describe('階段の範囲の中の名前の無い区画', () => {
  const stairs = [{ minX: 3000, minY: 1000, maxX: 4820, maxY: 3730 }];
  const make = () => [
    room('R1', 'パントリー', 'storage', 3910, 1000, 4820, 2800, { inferred: true }),
    room('R2', 'パントリー', 'storage', 4820, 1000, 6000, 2800, { inferred: true }),
    room('R3', '物入', 'storage', 3000, 2800, 3910, 3730),
  ];
  it('推定の名前の区画が階段の範囲にすっぽり入れば吹抜（範囲の外・図面に名前のある区画は変えない）', () => {
    const rs = make();
    expect(voidInsideStairs(rs, stairs)).toBe(1);
    expect(rs[0].name).toBe('吹抜');
    expect(rs[0].type).toBe('void');
    expect(rs[1].type).toBe('storage');
    expect(rs[2].type).toBe('storage');
  });
  it('かね折れ階段の片方の列そのものは、吹抜ではなく階段', () => {
    const l = [{ id: 'S', minX: 0, minY: 0, maxX: 3185, maxY: 1820, kind: 'l' as const, entry: 'e' as const, goesUp: false, treadPitch: 227.5, turn: 'right' as const, flightWidth: 910 }];
    const mk = () => [room('R1', '通路', 'hall', 0, 910, 3185, 1820, { inferred: true })];
    const rs = mk();
    voidInsideStairs(rs, l);
    expect(rs[0].type).toBe('stairs');
    expect(rs[0].stairDir).toBe('down');
    (globalThis as Record<string, unknown>).__NO_STAIR_LEG_ROOM = true;
    const old = mk();
    voidInsideStairs(old, l);
    expect(old[0].type).toBe('void');
  });
  it('切り替え（__NO_STAIR_WELL_VOID）で元の動き', () => {
    (globalThis as Record<string, unknown>).__NO_STAIR_WELL_VOID = true;
    const rs = make();
    expect(voidInsideStairs(rs, stairs)).toBe(0);
    expect(rs[0].type).toBe('storage');
  });
});
