// パースの画面で「押せない・固まる」を起こさないための決まり（docs/specs/presentation-quality/issues/48-ui-press.md）
import { describe, expect, it } from 'vitest';
import { afterPaint } from '../src/app/afterPaint';
import { LookCache } from '../src/styles/lookCache';
import { ValueNoise } from '../src/styles/noise';
import { photoToneTable } from '../src/styles/photoTextures';
import { baseNoise } from '../src/styles/textures';

describe('押した反応を先に出してから、重い処理を 1 回だけ', () => {
  const setup = () => {
    const queue: (() => void)[] = [];
    let runs = 0;
    const a = afterPaint(() => runs++, (fn) => void queue.push(fn));
    return { a, runs: () => runs, paint: () => queue.splice(0).forEach((f) => f()) };
  };

  it('押した瞬間には始めない。続けて押しても、描いた後の 1 回にまとめる', () => {
    const t = setup();
    t.a.request();
    t.a.request();
    t.a.request();
    expect(t.runs()).toBe(0);
    expect(t.a.pending).toBe(true);
    t.paint();
    expect(t.runs()).toBe(1);
    t.a.request();
    t.paint();
    expect(t.runs()).toBe(2);
  });

  it('先に済ませた（flush）分は、後でもう一度は行わない。予約が無ければ何もしない', () => {
    const t = setup();
    t.a.flush();
    expect(t.runs()).toBe(0);
    t.a.request();
    t.a.flush();
    expect(t.runs()).toBe(1);
    t.a.request();
    t.paint(); // 前の予約と新しい予約が、どちらも届く
    expect(t.runs()).toBe(2);
    t.paint();
    expect(t.runs()).toBe(2);
  });
});

describe('素材の絵を軽く作っても、絵は変わらない', () => {
  it('実写の素材: 256 とおりの表が、画素ごとに計算した値と同じ', () => {
    const toLin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));
    const toSrgb8 = (v: number) => {
      const x = Math.max(0, Math.min(1, v));
      return Math.round((x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055) * 255);
    };
    for (const [mean, k, det] of [[0.21, 1.4, 1], [0.6, 0.35, 0.45], [0.02, 9, 1.3]]) {
      const t = photoToneTable(mean, k, det);
      for (let v = 0; v < 256; v++) expect(t[v]).toBe(toSrgb8((mean + (toLin(v) - mean) * det) * k));
    }
  });

  it('土台のむらは 1 回だけ作って使い回し、値はそのつど計算したものと同じ', () => {
    const N = 64;
    const b = baseNoise(N, 7);
    expect(baseNoise(N, 7)).toBe(b);
    expect(baseNoise(N, 8)).not.toBe(b);
    const n = new ValueNoise(7);
    for (const [x, y] of [[0, 0], [5, 60], [63, 63], [31, 2]]) {
      expect(b.n1[y * N + x]).toBe(n.fbm(x, y, N, 8, 5));
      expect(b.n2[y * N + x]).toBe(n.fbm(x + 71, y + 13, N, 32, 3));
    }
  });

  it('むらは周期で継ぎ目なくつながる（負の側も）', () => {
    const n = new ValueNoise(3);
    for (const [x, y] of [[0.3, 0.7], [-0.4, 2.2], [7.6, -3.1]]) {
      expect(n.noise2(x + 8, y, 8)).toBeCloseTo(n.noise2(x, y, 8), 12);
      expect(n.noise2(x, y - 8, 8)).toBeCloseTo(n.noise2(x, y, 8), 12);
    }
  });
});

describe('テイストを見比べ続けても、素材の絵が溜まり続けない', () => {
  it('直近の見た目で使った物は残し、しばらく使っていない物だけを手放す', () => {
    const dropped: string[] = [];
    const c = new LookCache<string>((v) => dropped.push(v));
    c.set('共通', 'common');
    for (let i = 0; i < 6; i++) {
      c.get('共通');
      c.set(`t${i}`, `t${i}`);
      c.nextLook(3);
    }
    // 今 ＋ 直前の 2 つ（t3〜t5）と、ずっと使っている物が残る
    expect(dropped).toEqual(['t0', 't1', 't2']);
    expect(c.get('t3')).toBe('t3');
    expect(c.get('共通')).toBe('common');
    expect(c.size).toBe(4);
  });
});
