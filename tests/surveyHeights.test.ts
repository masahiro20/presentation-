// 現況図の高さの点の取り込み: 高さの文字の読み方、まとまりから外れる数字の除外、2 点の位置合わせ、基準を引いた高さの点
import { describe, expect, it } from 'vitest';
import { defaultDatum, findHeightLabels, parseHeightText, similarityFrom2, similarityScale, surveyToTerrainPoints } from '../src/core/surveyHeights';

describe('高さの文字', () => {
  it('よくある書き方を読む', () => {
    expect(parseHeightText('12.350')).toBe(12.35);
    expect(parseHeightText('+1.25')).toBe(1.25);
    expect(parseHeightText('−0.30')).toBe(-0.3);
    expect(parseHeightText('H=12.35')).toBe(12.35);
    expect(parseHeightText('GH 12.35')).toBe(12.35);
    expect(parseHeightText('▽12.35')).toBe(12.35);
    expect(parseHeightText('KBM±0.000')).toBe(0);
    expect(parseHeightText('ＴＰ ５２．４０')).toBe(52.4);
  });
  it('寸法・番号・面積の書き方は読まない', () => {
    expect(parseHeightText('3,640')).toBeNull();
    expect(parseHeightText('910')).toBeNull();
    expect(parseHeightText('0')).toBeNull();
    expect(parseHeightText('道路')).toBeNull();
    expect(parseHeightText('76.795031')).toBeNull();
  });
  it('まとまりから外れる数字（面積など）は除く', () => {
    const l = findHeightLabels([
      { str: '52.40', x: 0, y: 0 },
      { str: '52.85', x: 10, y: 0 },
      { str: '54.10', x: 10, y: 20 },
      { str: '365.77', x: 50, y: 50 },
      { str: '3,640', x: 1, y: 1 },
    ]);
    expect(l.map((x) => x.value)).toEqual([52.4, 52.85, 54.1]);
    expect(defaultDatum(l)).toBe(52.4);
  });
});

describe('位置合わせと高さの点', () => {
  it('2 点の対応で拡大・回転・平行移動', () => {
    // 図面の (0,0)→(10,0) を、間取りの (1000,2000)→(1000,4000)（90° 回転・200 倍）に
    const tf = similarityFrom2({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 1000, y: 2000 }, { x: 1000, y: 4000 })!;
    const p = tf({ x: 5, y: 5 });
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(3000);
    expect(similarityScale({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 1000, y: 2000 }, { x: 1000, y: 4000 })).toBeCloseTo(200);
    expect(similarityFrom2({ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeNull();
  });
  it('基準（前面道路の路面）を引いた mm の高さ。近すぎる点はまとめる', () => {
    const labels = [
      { value: 52.4, x: 0, y: 0, text: '52.40' },
      { value: 54.1, x: 10, y: 0, text: '54.10' },
      { value: 54.12, x: 10.001, y: 0, text: '54.12' },
    ];
    const pts = surveyToTerrainPoints(labels, (p) => ({ x: p.x * 1000, y: p.y * 1000 }), 52.4);
    expect(pts).toHaveLength(2);
    expect(pts[0]).toMatchObject({ x: 0, y: 0, mm: 0 });
    expect(pts[1]).toMatchObject({ x: 10000, mm: 1700 });
    expect(pts[1].label).toContain('現況図');
  });
});

describe('点の印への吸い付け', () => {
  it('近い組から 1 対 1 で、遠い印には付けない', async () => {
    const { snapLabels } = await import('../src/core/surveyHeights');
    const labels = [
      { value: 1, x: 10, y: 0, text: '1.00' },
      { value: 2, x: 100, y: 0, text: '2.00' },
      { value: 3, x: 300, y: 0, text: '3.00' },
    ];
    const out = snapLabels(labels, [{ x: 2, y: 3 }, { x: 95, y: -4 }], 20);
    expect(out[0]).toMatchObject({ x: 2, y: 3, snapped: true });
    expect(out[1]).toMatchObject({ x: 95, y: -4, snapped: true });
    expect(out[2]).toMatchObject({ x: 300, y: 0 });
    expect(out[2].snapped).toBeUndefined();
  });
});
