import { describe, it, expect } from 'vitest';
import { readElevationHeights } from '../src/parser/elevationText';
import type { RawText } from '../src/parser/pdfExtract';

const t = (str: string, cx: number, cy: number, size = 4): RawText => ({ str, cx, cy, size, width: str.length * size, angle: 0 }) as RawText;

describe('elevation heights', () => {
  it('reads FL labels, story heights, GL to 1FL, max height and roof pitch (page drawn rotated 90°)', () => {
    // ARCHITREND の立面図を 90° 回したページ: 1 階 FL → 2 階 FL → 3 階 FL が x の減る向きに並ぶ
    const texts = [
      t('南側 立面図', 380, 370),
      t('1階ＦＬ', 331, 122), t('2,580（階高）', 277, 110), t('633', 340, 110),
      t('2階ＦＬ', 258, 122), t('2,700（階高）', 202, 110),
      t('3階ＦＬ', 181, 122), t('2,657（階高）', 126, 110),
      t('9,302（最高高さ）', 90, 60), t('8,570（最高軒高）', 95, 70),
      t('10', 75, 354), t('0.5', 79, 365),
      // 別の階の平面図にある数字は拾わない
      t('910', 600, 500),
    ];
    const r = readElevationHeights([{ texts }]);
    expect(r).toEqual({ storyHeights: [2580, 2700, 2657], floor1: 633, maxHeight: 9302, maxEave: 8570, roofPitch: 0.5 });
  });
  it('ignores pages without an elevation', () => {
    expect(readElevationHeights([{ texts: [t('LDK', 10, 10), t('2,580（階高）', 20, 20)] }])).toBeNull();
  });

  describe('平屋（2 階 FL が無い）', () => {
    const one = (extra: RawText[] = []) => [
      t('南側 立面図', 380, 370), t('東側 立面図', 800, 370),
      t('最高高さ', 78, 42), t('1階軒高', 78, 70), t('GL', 73, 169), t('3,000', 62, 115), t('400', 62, 166), t('3,450', 47, 122), t('950', 47, 59), t('4,400', 33, 108),
      t('1階軒高', 709, 70), t('1階FL', 709, 152), t('2,850', 722, 114), t('600', 722, 163), ...extra,
    ];
    it('1階軒高と 1階FL の間を階高、FL の下を床高、足して合う値を最高高さに読む', () => {
      expect(readElevationHeights([{ texts: one() }])).toMatchObject({ storyHeights: [2850], floor1: 600, maxHeight: 4400 });
    });
    it('足した値（床高＋階高）が紙に書かれていなければ決めない', () => {
      expect(readElevationHeights([{ texts: one().filter((q) => q.str !== '3,450') }])?.storyHeights ?? []).toEqual([]);
    });
    it('2 階のある家には使わない', () => {
      expect(readElevationHeights([{ texts: one([t('2階軒高', 709, 10)]) }])?.storyHeights ?? []).toEqual([]);
    });
  });
});
