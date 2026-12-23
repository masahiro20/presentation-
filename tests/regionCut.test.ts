import { afterEach, describe, expect, it } from 'vitest';
import type { Floor } from '../src/core/types';
import { rebuildFloor } from '../src/parser/assemble';
import { RegionCut } from '../src/parser/regionCut';

// 区画を線で分けられるかの判定（方眼で 1 か所直すたびに走る）。速さは時間ではなく、塗り広げた回数で固定する

const G = globalThis as { __NO_REGION_CUT?: boolean };
afterEach(() => {
  delete G.__NO_REGION_CUT;
});

/** 元の書き方: 毎回、A から全部を塗り広げる */
function plain(labels: Uint8Array, w: number, start: number, goal: number, cells: number[]): { count: number; seen: Uint8Array } | null {
  const blocked = new Set(cells);
  if (blocked.has(start) || blocked.has(goal)) return null;
  const seen = new Uint8Array(labels.length);
  const q = [start];
  seen[start] = 1;
  let count = 0;
  while (q.length) {
    const i = q.pop()!;
    count++;
    if (i === goal) return null;
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= labels.length || seen[j] || labels[j] !== 1 || blocked.has(j)) continue;
      seen[j] = 1;
      q.push(j);
    }
  }
  return { count, seen };
}

/** 決まった順の乱数 */
const rng = (s: number) => () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

describe('区画を線で分ける判定', () => {
  it('毎回塗り広げる元の書き方と、答え・A 側の広さ・A 側のセルが同じ', () => {
    let cutCount = 0;
    let lines = 0;
    RegionCut.floods = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const r = rng(seed * 7919);
      const [w, h] = [40, 30];
      const labels = new Uint8Array(w * h).map(() => (r() < 0.16 ? 0 : 1));
      const at = () => {
        for (;;) {
          const i = Math.floor(r() * labels.length);
          if (labels[i]) return i;
        }
      };
      const cut = new RegionCut(w, h);
      for (let pair = 0; pair < 3; pair++) {
        const [a, b] = [at(), at()];
        cut.begin(labels, 1, a, b);
        for (let k = 0; k < 60; k++) {
          const horiz = r() < 0.5;
          // 3 本に 1 本は端から端まで（分かれる線も十分に混ぜる）
          const full = r() < 0.33;
          const [x, y, L] = [full && horiz ? 0 : Math.floor(r() * w), full && !horiz ? 0 : Math.floor(r() * h), full ? 40 : 3 + Math.floor(r() * 37)];
          const cells: number[] = [];
          for (let t = 0; t < L; t++) {
            const [cx, cy] = horiz ? [x + t, y] : [x, y + t];
            if (cx < w && cy < h) cells.push(cy * w + cx);
          }
          lines++;
          const want = plain(labels, w, a, b, cells);
          const got = cut.sideOf(cells);
          expect(got).toBe(want ? want.count : null);
          if (!want) continue;
          cutCount++;
          for (let i = 0; i < labels.length; i++) expect(cut.inSide(i)).toBe(want.seen[i] === 1);
        }
      }
    }
    // 分かれる線・分かれない線の両方を確かめている
    expect(cutCount).toBeGreaterThan(100);
    expect(lines - cutCount).toBeGreaterThan(1000);
    // 分かれない線の大半は、塗り広げずに分かる
    expect(RegionCut.floods - cutCount).toBeLessThan((lines - cutCount) * 0.3);
  });

  /** 壁の端がたくさんある広い 1 区画に、室名が 2 つ（作り物） */
  const floor = (): Floor => {
    const walls: Floor['walls'] = [];
    const add = (ax: number, ay: number, bx: number, by: number, exterior = false) => walls.push({ id: `w${walls.length}`, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior } as Floor['walls'][number]);
    add(0, 0, 14560, 0, true);
    add(14560, 0, 14560, 9100, true);
    add(14560, 9100, 0, 9100, true);
    add(0, 9100, 0, 0, true);
    for (let x = 1820; x < 14560; x += 1820) {
      add(x, 0, x, 1820);
      add(x, 7280, x, 9100);
    }
    return { level: 1, name: '1F', height: 2900, ceilingHeight: 2500, walls, openings: [], rooms: [], outline: [], stairs: [], voids: [] } as unknown as Floor;
  };
  const labels = [
    { name: 'リビング', x: 900, y: 4500 },
    { name: '洋室', x: 13600, y: 4500 },
  ];
  const run = () => {
    RegionCut.floods = 0;
    const f = rebuildFloor(floor(), labels, 0, []);
    return { text: JSON.stringify(f), floods: RegionCut.floods };
  };

  it('方眼の作り直しで、結果は同じまま、塗り広げる回数が 1/5 以下になる', () => {
    const now = run();
    G.__NO_REGION_CUT = true;
    const before = run();
    expect(now.text).toBe(before.text);
    expect(before.floods).toBeGreaterThan(20);
    expect(now.floods).toBeLessThanOrEqual(before.floods / 5);
  });
});
