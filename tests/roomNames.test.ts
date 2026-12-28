// 部屋名の文字の仕分け（帖数を分ける・注記を外す・代表を選ぶ）。文字は作り物
import { afterEach, describe, expect, it } from 'vitest';
import { cleanRoomName } from '../src/parser/assemble';
import { chanSentence, cornerInLdk, coversRect, dropDescriptors, fallbackName, hasOwnArea, nameHead, splitNameArea } from '../src/parser/roomNames';
import { dropStairNamePart } from '../src/parser/roomReadingFixes';
import type { RoomType } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(g)) if (/^__NO_NAME_/.test(k)) delete g[k];
});
const nt = (str: string, type: RoomType, size = 150, x = 0, y = 0) => ({ str, type, size, x, y });

describe('室名と帖数を分ける', () => {
  it('帖・畳・㎡・J が付いた室名は、室名だけにする', () => {
    expect(splitNameArea('洋室5.5帖')).toBe('洋室');
    expect(splitNameArea('ＬＤＫ15.7帖')).toBe('ＬＤＫ');
    expect(splitNameArea('中庭 12.5畳')).toBe('中庭');
    expect(splitNameArea('洋室A 6J')).toBe('洋室A');
  });
  it('帖数だけの文字・数字の前が室名でないもの・半帖の説明は、そのまま', () => {
    for (const s of ['5.5帖', '約6帖', '半帖タタミ', '洋室1', '2F6帖']) expect(splitNameArea(s)).toBe(s);
  });
  it('1 字ずつ空けた室名は詰める', () => {
    expect(splitNameArea('主 寝 室')).toBe('主寝室');
    expect(splitNameArea('洋室 A')).toBe('洋室 A');
  });
  it('切り替えで元に戻る', () => {
    g.__NO_NAME_AREA_SPLIT = true;
    expect(splitNameArea('洋室5.5帖')).toBe('洋室5.5帖');
  });
});

describe('室名の言葉を含む注記', () => {
  it('最後の語が仕上げ・建具・設備なら室名にしない', () => {
    for (const s of ['駐車場勾配', 'ガレージシャッター', 'LD四方折上げ', 'タタミ下OPEN', '浮かし収納:FL+300', 'キッチンパネル貼り']) {
      expect(nameHead(s), s).toBe('note');
      expect(cleanRoomName(s), s).toBeNull();
    }
  });
  it('部屋の名前は、広がり・番号・かっこが付いてもそのまま', () => {
    for (const s of ['洋室', '洋室1', '洗面脱衣室', 'ファミリークローゼット', '玄関ホール', 'タタミコーナー', '子供部屋(将来)', 'LDK', 'シューズクローク', '納戸A']) {
      expect(nameHead(s), s).toBe('room');
      expect(cleanRoomName(s), s).not.toBeNull();
    }
  });
  it('後ろの語が分からない名前は、ほかに室名があるときだけ外す', () => {
    expect(nameHead('寝室まさと')).toBe('weak');
    expect(dropDescriptors([nt('寝室まさと', 'bedroom')])).toHaveLength(1);
    expect(dropDescriptors([nt('寝室まさと', 'bedroom'), nt('寝室', 'bedroom')]).map((n) => n.str)).toEqual(['寝室']);
  });
});

describe('1 つの区画の中の名前', () => {
  it('同じ用途で字の小さいものは、中の物の説明', () => {
    expect(dropDescriptors([nt('和室', 'japanese', 150), nt('半帖タタミ', 'japanese', 125)]).map((n) => n.str)).toEqual(['和室']);
    expect(dropDescriptors([nt('LDK', 'ldk', 150), nt('和室', 'japanese', 125)])).toHaveLength(2);
  });
  it('帖数がすぐ下に付いた名前が分かる', () => {
    expect(hasOwnArea(nt('LDK', 'ldk', 150), [{ x: 20, y: 250 }])).toBe(true);
    expect(hasOwnArea(nt('LDK', 'ldk', 150), [{ x: 20, y: 900 }])).toBe(false);
  });
  it('LDK の中のコーナー・下部物入・階段の種類', () => {
    expect(cornerInLdk('畳コーナー')).toBe(true);
    expect(cornerInLdk('和室')).toBe(false);
    expect(fallbackName('下部物入')?.type).toBe('storage');
    expect(fallbackName('物入')).toBeNull();
    expect(fallbackName('キッチンパネル貼り')?.str).toBe('キッチン');
    expect(fallbackName('キッチン設備：開口有り')).toBeNull();
    const rooms = [{ id: 'r', name: '玄関・スケルトン階段', type: 'entrance' as RoomType, polygon: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }] }];
    dropStairNamePart(rooms as never, [{ minX: 0, minY: 0, maxX: 10, maxY: 10 }]);
    expect(rooms[0].name).toBe('玄関');
  });
  it('「ちゃん」は、助詞が続く文だけ説明文', () => {
    expect(chanSentence('ワンちゃん洗い場')).toBe(false);
    expect(chanSentence('ワンちゃんの部屋')).toBe(false);
    expect(chanSentence('ワンちゃんが入ってこれない')).toBe(true);
  });
});

describe('吹抜の範囲と区画', () => {
  const vr = { minX: 1000, minY: 1000, maxX: 4000, maxY: 4000 };
  const box = (a: number, b: number) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }];
  it('吹抜を囲むコの字の廊下は、覆っていない', () => {
    const u = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 4000, y: 5000 }, { x: 4000, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 5000 }, { x: 0, y: 5000 }];
    expect(coversRect(u, vr)).toBe(false);
    expect(coversRect(box(900, 4100), vr)).toBe(true);
  });
});
