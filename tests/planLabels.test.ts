// 3D 間取り図の室名の文字の置き方（お客様が、部屋の並びと広さをひと目で読める絵にする）:
//  - 文字は部屋の幅・奥行きに収まる大きさへ縮める（読める下限まで）。収まらなければ、室名を 2 行に折る → 帖数を外す
//  - 重なる文字は、広い部屋を優先して残す
// 以前は、白い札が水まわりの小さな部屋より大きく、部屋の中・階段・家具を隠していた
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { layoutPlanLabels, pickNorthCorner, sightBlockedByBox, planLabelSpecs, planLookClean, planTextLabels, roomSpanAt, wrapRoomName, PLAN_LABEL_MIN_SCALE, type PlanLabelItem } from '../src/scene/planLabels';
import { finishAmounts } from '../src/scene/photoFinish';

const variants = [
  { key: 'n1s', w: 120, h: 50 },
  { key: 'n2s', w: 70, h: 78 },
  { key: 'n1', w: 120, h: 28 },
  { key: 'n2', w: 70, h: 56 },
];
const item = (id: string, x: number, y: number, roomW: number, roomH: number, priority = roomW * roomH): PlanLabelItem => ({ id, x, y, roomW, roomH, priority, variants });

describe('3D 間取り図の文字の置き方', () => {
  it('広い部屋: 室名＋帖数を等倍で置く', () => {
    const [a] = layoutPlanLabels([item('ldk', 400, 300, 400, 300)]);
    expect(a).toEqual({ id: 'ldk', key: 'n1s', scale: 1, show: true });
  });
  it('少し狭い部屋: 部屋の幅に収まる大きさへ縮める（下限まで）', () => {
    const [a] = layoutPlanLabels([item('r', 100, 100, 110, 200)]);
    expect(a.key).toBe('n1s');
    expect(a.scale).toBeLessThan(1);
    expect(a.scale).toBeGreaterThanOrEqual(PLAN_LABEL_MIN_SCALE);
    expect(120 * a.scale).toBeLessThanOrEqual(110);
  });
  it('幅の狭い部屋: 室名を 2 行に折って収める', () => {
    const [a] = layoutPlanLabels([item('wic', 100, 100, 70, 200)]);
    expect(a.key).toBe('n2s');
    expect(70 * a.scale).toBeLessThanOrEqual(70);
  });
  it('奥行きの浅い部屋: 帖数を外して室名だけ', () => {
    const [a] = layoutPlanLabels([item('hall', 100, 100, 200, 34)]);
    expect(a.key).toBe('n1');
    expect(28 * a.scale).toBeLessThanOrEqual(34);
  });
  it('どの形も収まらない小さな部屋: いちばんはみ出しの少ない形を、下限の大きさで置く（室名は消さない）', () => {
    const [a] = layoutPlanLabels([item('wc', 100, 100, 40, 40)]);
    expect(a.show).toBe(true);
    expect(a.scale).toBe(PLAN_LABEL_MIN_SCALE);
    expect(['n2', 'n1']).toContain(a.key);
  });
  it('重なるときは広い部屋を残し、狭い部屋は重ならない形を試して、だめなら出さない', () => {
    const out = layoutPlanLabels([item('small', 105, 100, 40, 40, 1), item('big', 100, 100, 300, 300, 9)]);
    expect(out.map((o) => o.id)).toEqual(['small', 'big']);
    expect(out[1].show).toBe(true);
    expect(out[0].show).toBe(false);
    // 縦にずれていて、室名だけなら重ならないとき
    const out2 = layoutPlanLabels([item('small', 100, 142, 130, 60, 1), item('big', 100, 100, 300, 300, 9)]);
    expect(out2[0]).toMatchObject({ show: true, key: 'n1' });
  });
  it('置いた文字どうしは重ならない', () => {
    const items = Array.from({ length: 12 }, (_, i) => item(`r${i}`, 60 + (i % 4) * 90, 60 + Math.floor(i / 4) * 40, 80, 36, 12 - i));
    const out = layoutPlanLabels(items);
    const rects = out.filter((o) => o.show).map((o) => {
      const it = items.find((x) => x.id === o.id)!;
      const v = variants.find((x) => x.key === o.key)!;
      return { x0: it.x - (v.w * o.scale) / 2, x1: it.x + (v.w * o.scale) / 2, y0: it.y - (v.h * o.scale) / 2, y1: it.y + (v.h * o.scale) / 2 };
    });
    expect(rects.length).toBeGreaterThan(3);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(rects[i].x0 < rects[j].x1 && rects[i].x1 > rects[j].x0 && rects[i].y0 < rects[j].y1 && rects[i].y1 > rects[j].y0).toBe(false);
  });
});

describe('室名の折り方・文字の形', () => {
  it('6 文字以上の室名を真ん中で折る。長音・小書きで行を始めない', () => {
    expect(wrapRoomName('ＬＤＫ')).toBeNull();
    expect(wrapRoomName('ウォークインクローゼット')).toEqual(['ウォークイン', 'クローゼット']);
    expect(wrapRoomName('シューズクローク')).toEqual(['シューズ', 'クローク']);
    expect(wrapRoomName('ランドリールーム')![1][0]).not.toBe('ー');
  });
  it('見せたい順: 室名＋帖数 → 2 行＋帖数 → 室名だけ → 2 行', () => {
    expect(planLabelSpecs('ウォークインクローゼット', '2.7帖').map((s) => s.key)).toEqual(['n1s', 'n2s', 'n1', 'n2']);
    expect(planLabelSpecs('玄関', '1.5帖').map((s) => s.key)).toEqual(['n1s', 'n1']);
    expect(planLabelSpecs('PS', '').map((s) => s.key)).toEqual(['n1']);
  });
});

describe('文字を置く所の部屋の幅・奥行き', () => {
  it('L 字の部屋は、その位置を通る横線・縦線で切った区間', () => {
    // 6m × 4m の右上を 3m × 2m 欠いた L 字
    const L = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 4 }, { x: 0, y: 4 }];
    expect(roomSpanAt(L, 1.5, 1)).toEqual({ x0: 0, x1: 3, z0: 0, z1: 4 });
    expect(roomSpanAt(L, 4.5, 3)).toEqual({ x0: 0, x1: 6, z0: 2, z1: 4 });
  });
  it('点が部屋の外なら外接の箱', () => {
    const sq = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }];
    expect(roomSpanAt(sq, 5, 5)).toEqual({ x0: 0, x1: 2, z0: 0, z1: 2 });
  });
});

describe('3D 間取り図は図面のように澄んだ絵（白いかすみ・方位の円盤を出さない）', () => {
  it('写真の仕上げ: 3D 間取り図（flat）には、光のにじみ・局所コントラスト・粒子・周辺減光・色かぶりを掛けない', () => {
    const a = finishAmounts({ flat: planLookClean() });
    expect(a).toMatchObject({ bloom: 0, clarity: 0, grain: 0, vignette: 0, splitTone: 0 });
    // 外観・内観は今までどおり
    expect(finishAmounts({}).bloom).toBeGreaterThan(0);
    expect(finishAmounts({ interior: true }).vignette).toBeGreaterThan(0);
  });
  it('__NO_PLAN3D_CLEAN で切ると、以前の仕上げ（にじみ・周辺減光あり）に戻る', () => {
    const g = globalThis as { __NO_PLAN3D_CLEAN?: boolean };
    g.__NO_PLAN3D_CLEAN = true;
    try {
      expect(planLookClean()).toBe(false);
      expect(finishAmounts({ flat: planLookClean() }).bloom).toBeGreaterThan(0);
    } finally {
      delete g.__NO_PLAN3D_CLEAN;
    }
  });
  it('室名は文字だけで置く。__NO_PLAN3D_TEXT_LABELS で切ると以前の白い札', () => {
    expect(planTextLabels()).toBe(true);
    const g = globalThis as { __NO_PLAN3D_TEXT_LABELS?: boolean };
    g.__NO_PLAN3D_TEXT_LABELS = true;
    try {
      expect(planTextLabels()).toBe(false);
    } finally {
      delete g.__NO_PLAN3D_TEXT_LABELS;
    }
  });
});

describe('輪切り模型の方位の印を置く角', () => {
  const at = (x: number, y: number, z = 0.5) => ({ x, y, z });
  it('いまの角が画面にすっぽり入っていれば動かさない', () => {
    expect(pickNorthCorner([at(0.5, 0.2), at(0.1, -0.5), at(-0.4, 0), at(0, 0.6)], 0)).toBe(0);
    expect(pickNorthCorner([at(0.5, 0.2), at(0.1, -0.5), at(-0.4, 0), at(0, 0.6)], 3)).toBe(3);
  });
  it('いまの角が画面の縁に掛かる・外なら、すっぽり入る角のうち画面のいちばん下（手前）の角へ', () => {
    expect(pickNorthCorner([at(0.2, -0.95), at(0.6, -0.3), at(-0.5, -0.6), at(0, 0.5)], 0)).toBe(2);
    expect(pickNorthCorner([at(1.4, 0), at(0.6, 0.3), at(0.2, 2, 1.2), at(0, 0.5)], 0)).toBe(1);
  });
  it('どの角も入らなければ出さない（縁で半分に切れた印を出さない）', () => {
    expect(pickNorthCorner([at(0.2, -0.95), at(1.2, 0), at(-1.3, 0), at(0, 0.97)], 0)).toBe(-1);
  });
  it('__NO_NORTH_MARK_IN_FRAME で切ると、いつも最初の角', () => {
    const g = globalThis as { __NO_NORTH_MARK_IN_FRAME?: boolean };
    g.__NO_NORTH_MARK_IN_FRAME = true;
    try {
      expect(pickNorthCorner([at(0.2, -0.95), at(0.6, -0.3), at(-0.5, -0.6), at(0, 0.5)], 0)).toBe(0);
    } finally {
      delete g.__NO_NORTH_MARK_IN_FRAME;
    }
  });
});

describe('方位の印を、建物の陰になる角に置かない（sightBlockedByBox）', () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 4, z: 8 } };
  const eye = { x: 5, y: 20, z: 30 };
  it('建物の向こう側の地面の点は、建物にさえぎられる', () => {
    expect(sightBlockedByBox({ x: -10, y: 12, z: 25 }, { x: 11.6, y: 0, z: -1 }, box)).toBe(true);
    expect(sightBlockedByBox(eye, { x: 5, y: 0, z: -1 }, box)).toBe(true);
  });
  it('手前・横の地面の点は見える', () => {
    expect(sightBlockedByBox(eye, { x: 11.6, y: 0, z: 9 }, box)).toBe(false);
    expect(sightBlockedByBox(eye, { x: -1.6, y: 0, z: 9 }, box)).toBe(false);
    expect(sightBlockedByBox({ x: 30, y: 20, z: 4 }, { x: 11.6, y: 0, z: -1 }, box)).toBe(false);
  });
  it('真上から見れば、どの角も見える', () => {
    expect(sightBlockedByBox({ x: 5, y: 60, z: 4.01 }, { x: 11.6, y: 0, z: -1 }, box)).toBe(false);
  });
});

describe('3D 間取り図に光のにじみを掛けない（2 枚目からの白いかすみ）', () => {
  it('光のにじみを入れる所は、どこも 3D 間取り図の間は切る', () => {
    // 1 枚目は澄んでいたのに、階を替えた 2 枚目から白くかすんだ: 明るさを決め直す所（applyLook）だけが、3D 間取り図かどうかを見ずに入れ直していた
    const src = readFileSync(new URL('../src/scene/viewer.ts', import.meta.url), 'utf8');
    const sets = src.split('\n').filter((l) => /this\.bloom\.enabled\s*=/.test(l));
    expect(sets.length).toBeGreaterThanOrEqual(3);
    for (const l of sets) expect(l, l.trim()).toMatch(/!this\.planFlat\(\)/);
  });
});
