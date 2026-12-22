// 建物の配置（回す・動かす・大きさを変える・吸い付き）の計算と、取り消し・やり直しの記録
import { describe, expect, it } from 'vitest';
import { EditHistory } from '../src/sun/editHistory';
import { plannedFootprint } from '../src/sun/plannedHouse';
import { alignedLabel, bearingFrom, boxCorners, insideBox, knobEN, lineTargets, moveBox, moveText, previewMatrix, resizeBox, rotateBox, rotText, sizeText, snapRotation, snapTargets, squareTurnDeg, turnDeg, type PlaceBox } from '../src/sun/placeMath';

const box: PlaceBox = { ce: 10, cn: -5, rotDeg: 90, width: 10, depth: 8 };
/** 12° 傾いた 14 × 10 m の敷地 */
const site = plannedFootprint({ ce: 0, cn: 0, rotDeg: 102, width: 14, depth: 10 });

describe('向きの差', () => {
  it('turnDeg は短い方へ回る（時計回りが +）', () => {
    expect(turnDeg(350, 10)).toBe(20);
    expect(turnDeg(10, 350)).toBe(-20);
  });
  it('squareTurnDeg は 90° おきを同じ向きと見る', () => {
    expect(squareTurnDeg(92, 0)).toBeCloseTo(-2);
    expect(squareTurnDeg(271, 3)).toBeCloseTo(2);
  });
  it('bearingFrom は真北から時計回り。中心と同じ点は null', () => {
    expect(bearingFrom({ e: 0, n: 0 }, { e: 1, n: 0 })).toBeCloseTo(90);
    expect(bearingFrom({ e: 0, n: 0 }, { e: 0, n: -1 })).toBeCloseTo(180);
    expect(bearingFrom({ e: 1, n: 1 }, { e: 1, n: 1 })).toBeNull();
  });
});

describe('回す', () => {
  const targets = snapTargets({ site, building: 30 });
  it('敷地の辺・計画の建物・真北が吸い付く相手になる', () => {
    expect(targets.map((t) => t.label)).toEqual(['敷地の辺', '計画の建物', '真北']);
  });
  it('近くまで回すと敷地の辺にぴったりそろう（どの 90° でも）', () => {
    expect(snapRotation(99.4, targets)).toEqual({ deg: 102, label: '敷地の辺' });
    expect(snapRotation(10.1, targets)).toEqual({ deg: 12, label: '敷地の辺' });
    expect(snapRotation(358.3, targets)).toEqual({ deg: 0, label: '真北' });
  });
  it('離れていれば 1° ずつ。Shift の間は吸い付かず 0.1° ずつ', () => {
    expect(snapRotation(50.4, targets)).toEqual({ deg: 50, label: null });
    expect(snapRotation(101.23, targets, { free: true })).toEqual({ deg: 101.2, label: null });
  });
  it('つかんだ所からの回りの分だけ回る（つかんだ瞬間に飛ばない）', () => {
    const from = { e: 10, n: 5 };
    expect(rotateBox(box, from, from, []).deg).toBe(90);
    // 北 → 東へ 90° 動かす
    expect(rotateBox(box, from, { e: 20, n: -5 }, []).deg).toBe(180);
  });
  it('中心の真上に来ても壊れない', () => {
    expect(rotateBox(box, { e: 10, n: 5 }, { e: 10, n: -5 }, []).deg).toBe(90);
  });
  it('そろっている相手の名前と表示', () => {
    expect(alignedLabel(102, targets)).toBe('敷地の辺');
    expect(alignedLabel(50, targets)).toBeNull();
    expect(rotText(102, '敷地の辺')).toBe('102°・敷地の辺にそろう');
    expect(rotText(359.97, null)).toBe('0°');
  });
  it('角切りの短い辺・遠い道路には吸い付かない', () => {
    expect(lineTargets([[{ e: 0, n: 0 }, { e: 1, n: 1 }]], '敷地の辺')).toEqual([]);
    const t = snapTargets({ roads: [[{ e: 200, n: 0 }, { e: 230, n: 20 }], [{ e: 5, n: -20 }, { e: 8, n: 20 }]] });
    expect(t.filter((x) => x.label === '道路')).toHaveLength(1);
  });
});

describe('大きさ', () => {
  it('角を動かすと向かいの角は止まったまま（4 つの角・傾いた家でも）', () => {
    for (const rotDeg of [0, 33, 90, 200])
      for (let c = 0; c < 4; c++) {
        const b = { ...box, rotDeg };
        const from = boxCorners(b)[c];
        const out = { e: (from.e - b.ce) * 1.3 + b.ce, n: (from.n - b.cn) * 1.3 + b.cn };
        const r = resizeBox(b, c, from, out);
        expect(r.width).toBeCloseTo(11.5, 5);
        expect(r.depth).toBeCloseTo(9.2, 5);
        const k = (c + 2) % 4;
        expect(boxCorners(r)[k].e).toBeCloseTo(boxCorners(b)[k].e, 6);
        expect(boxCorners(r)[k].n).toBeCloseTo(boxCorners(b)[k].n, 6);
      }
  });
  it('裏返らない。2 m より小さくならない。もとから小さい家はそのまま', () => {
    const from = boxCorners(box)[2];
    const r = resizeBox(box, 2, from, { e: from.e - 100, n: from.n - 100 });
    expect([r.width, r.depth]).toEqual([2, 2]);
    const small = { ...box, width: 1.2, depth: 1.2 };
    const f = boxCorners(small)[2];
    expect(resizeBox(small, 2, f, f)).toMatchObject({ width: 1.2, depth: 1.2, ce: 10, cn: -5 });
  });
  it('0.1 m ずつ。表示は「幅 × 奥行」', () => {
    const from = boxCorners(box)[2];
    const r = resizeBox(box, 2, from, { e: from.e + 0.537, n: from.n });
    expect(r.width).toBe(10.5);
    expect(sizeText(r)).toBe('10.5 × 8.0 m');
  });
});

describe('動かす・当たり判定・つまみの位置', () => {
  it('つかんだ点の動きだけ動く', () => {
    expect(moveBox(box, { e: 1, n: 1 }, { e: 3.456, n: 0 })).toMatchObject({ ce: 12.46, cn: -6, width: 10 });
    expect(moveText(0.4, 1.2)).toBe('北へ 1.2 m・東へ 0.4 m');
    expect(moveText(0, 0)).toBe('0.0 m');
  });
  it('家の中・外', () => {
    expect(insideBox(box, { e: 14.9, n: -5 })).toBe(true);
    expect(insideBox(box, { e: 15.1, n: -5 })).toBe(false);
    expect(insideBox(box, { e: 15.1, n: -5 }, 0.5)).toBe(true);
  });
  it('回すつまみは向き 90° のとき北（side = -1 で南）', () => {
    expect(knobEN(box, 3)).toMatchObject({ e: 10, n: 2 });
    expect(knobEN(box, 3, -1).n).toBeCloseTo(-12);
  });
});

describe('動かしている間の 3D の行列', () => {
  const apply = (m: number[], x: number, z: number) => ({ x: m[0] * x + m[8] * z + m[12], z: m[2] * x + m[10] * z + m[14] });
  it('動かす前の角が、動かした後の角に重なる（図面が傾いた本体の 3D でも）', () => {
    const after: PlaceBox = { ce: 3, cn: 7, rotDeg: 131, width: 12, depth: 6 };
    for (const a of [0, 25, -70].map((d) => (d * Math.PI) / 180)) {
      const w = (e: number, n: number) => ({ x: 4 + Math.cos(a) * e + Math.sin(a) * n, z: -2 + Math.sin(a) * e - Math.cos(a) * n });
      const m = previewMatrix(box, after, w);
      boxCorners(box).forEach((p, i) => {
        const s = w(p.e, p.n);
        const q = boxCorners(after)[i];
        const t = w(q.e, q.n);
        const r = apply(m, s.x, s.z);
        expect(r.x).toBeCloseTo(t.x, 6);
        expect(r.z).toBeCloseTo(t.z, 6);
      });
    }
  });
});

describe('取り消し・やり直し', () => {
  const make = () => {
    let t = 0;
    let v = 0;
    const h = new EditHistory(3, 900, () => t);
    const set = (n: number, merge?: string) => {
      const from = v;
      v = n;
      h.push({ label: `v${n}`, merge, undo: () => (v = from), redo: () => (v = n) });
    };
    return { h, set, get: () => v, tick: (ms: number) => (t += ms) };
  };
  it('戻して、やり直せる。新しい操作をするとやり直しは消える', () => {
    const { h, set, get } = make();
    set(1);
    set(2);
    expect(h.undo()).toBe('v2');
    expect(get()).toBe(1);
    h.redo();
    expect(get()).toBe(2);
    h.undo();
    set(5);
    expect(h.canRedo).toBe(false);
    h.undo();
    h.undo();
    expect(get()).toBe(0);
    expect(h.undo()).toBeNull();
  });
  it('続けて押した矢印キーは 1 回で戻る。間が空けば別の操作', () => {
    const { h, set, get, tick } = make();
    set(1, 'a');
    tick(100);
    set(2, 'a');
    tick(2000);
    set(3, 'a');
    h.undo();
    expect(get()).toBe(2);
    h.undo();
    expect(get()).toBe(0);
    h.redo();
    expect(get()).toBe(2);
  });
  it('取り消しの最中に起きた変更は記録しない', () => {
    const h = new EditHistory();
    h.push({ label: 'x', undo: () => h.push({ label: 'y', undo: () => {}, redo: () => {} }), redo: () => {} });
    h.undo();
    expect(h.canUndo).toBe(false);
    expect(h.canRedo).toBe(true);
  });
  it('古い記録から捨てる。clear で消える', () => {
    const { h, set, get } = make();
    [1, 2, 3, 4].forEach((n) => set(n));
    while (h.undo());
    expect(get()).toBe(1);
    h.clear();
    expect(h.canRedo).toBe(false);
  });
});
