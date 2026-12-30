// 中庭の書き込みを読む（parser/courtNotes）: 「約30帖の中庭です」は中庭と言い切る書き込み／「アートウォール4.8m程」は囲いの塀の高さ
import { afterEach, describe, expect, it } from 'vitest';
import { applyFenceHeights, fenceHeightNote, statesCourt } from '../src/parser/courtNotes';
import { readingOn } from '../src/parser/readingSwitches';
import type { Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const wall = (id: string, ax: number, ay: number, bx: number, by: number): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 160, exterior: true });

/** 家 8,000 × 6,000 の下（y 6,000〜10,000）に、三方を塀で囲った中庭。左の塀は家の外壁の続きで 1 本に読んでいる */
function house(court = '中庭', openings: Opening[] = []): Floor {
  const rooms = [
    { id: 'r1', name: 'LDK', type: 'ldk', polygon: rect(0, 0, 8000, 6000), area: 48 },
    { id: 'r2', name: court, type: court === '中庭' ? 'balcony' : 'porch', polygon: rect(0, 6000, 8000, 10000), area: 32 },
  ] as unknown as Room[];
  const walls = [wall('n', 0, 0, 8000, 0), wall('w', 0, 0, 0, 10000), wall('e', 8000, 0, 8000, 6000), wall('s', 0, 6000, 8000, 6000), wall('g', 0, 10000, 8000, 10000), wall('ge', 8000, 6000, 8000, 10000)];
  return { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, walls, openings, rooms, stairs: [], outline: [rect(0, 0, 8000, 6000)] } as unknown as Floor;
}
const NOTE = { str: '▼グランドアートウォール4.8m程を想定', x: 4000, y: 10800 };
const topOf = (f: Floor, id: string) => f.walls.find((w) => w.id === id)?.topMm;

afterEach(() => {
  delete (globalThis as { __READ?: unknown }).__READ;
});

describe('中庭と言い切る書き込み', () => {
  it('「約30帖の中庭です」（全角・句点つきも）は中庭', () => {
    for (const s of ['約30帖の中庭です', '約３０帖の中庭です。', '坪庭になります']) expect(statesCourt(s), s).toBe(true);
  });
  it('中庭のことに触れただけの書き込みは違う', () => {
    for (const s of ['中庭向きの洗面', '中庭へ出られます', '中庭が見えます', '※中庭の植栽は別途', 'この先は中庭です', '中庭']) expect(statesCourt(s), s).toBe(false);
  });
  it('スイッチで入・切できる', () => {
    (globalThis as { __READ?: unknown }).__READ = { courtStatement: true };
    expect(readingOn('courtStatement')).toBe(true);
    (globalThis as { __READ?: unknown }).__READ = { courtStatement: false };
    expect(readingOn('courtStatement')).toBe(false);
  });
});

describe('囲いの塀の高さの書き込み', () => {
  it('塀の名前と高さがそろったものだけ読む', () => {
    expect(fenceHeightNote('▼ｸﾞﾗﾝﾄﾞｱｰﾄｳｫｰﾙ4.8ｍ程を想定')).toBe(4800);
    expect(fenceHeightNote('目隠し塀 H=2.0m')).toBe(2000);
    for (const s of ['アートウォール', '道路幅員 4.8m', '塀 12㎡', '塀 4.8m2', '塀 0.4m']) expect(fenceHeightNote(s), s).toBeNull();
  });
  it('地面からの高さを、つながる囲いの壁だけに入れる。家の壁は変えない', () => {
    const f = house();
    expect(applyFenceHeights(f, [NOTE])).toEqual([4800]);
    // 床は地面 +500 なので、床からは 4,300
    expect([topOf(f, 'g'), topOf(f, 'ge')]).toEqual([4300, 4300]);
    expect([topOf(f, 'n'), topOf(f, 's'), topOf(f, 'e')]).toEqual([undefined, undefined, undefined]);
  });
  it('家の外壁の続きで 1 本に読んだ塀は、塀の部分だけ分けて上げる', () => {
    const f = house();
    applyFenceHeights(f, [NOTE]);
    const w = f.walls.find((q) => q.id === 'w')!;
    const tail = f.walls.find((q) => q.id === 'w-g')!;
    expect(w.topMm).toBeUndefined();
    expect(tail.topMm).toBe(4300);
    expect(w.b.y).toBeCloseTo(tail.a.y);
    expect(w.b.y).toBeGreaterThanOrEqual(5900);
    expect(w.b.y).toBeLessThan(6300);
  });
  it('家の側の窓は、分けた後も同じ位置に残る', () => {
    const f = house('中庭', [{ id: 'o1', wallId: 'w', t0: 2000, t1: 3600, kind: 'window', sill: 900, height: 1100 } as unknown as Opening]);
    applyFenceHeights(f, [NOTE]);
    expect(f.openings[0]).toMatchObject({ wallId: 'w', t0: 2000, t1: 3600 });
  });
  it('中庭の無い階・書き込みが遠いとき・書き込みが無いときは何もしない', () => {
    for (const [f, t] of [[house('ポーチ'), [NOTE]], [house(), [{ ...NOTE, y: 16000 }]], [house(), []]] as const) {
      const before = JSON.stringify(f.walls);
      expect(applyFenceHeights(f, [...t])).toEqual([]);
      expect(JSON.stringify(f.walls)).toBe(before);
    }
  });
});
