import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { bakeFingerprint, layoutBake, PAD, type BakePart } from '../src/light/bakeLayout';
import { pngText, pngWithText } from '../src/light/develop';
import { backPane, facesAway, skyShare } from '../src/light/lightJob';
import { horizontalFov, verticalFov } from '../src/light/shotJob';
import { readLight } from '../src/light/bakedLight';
import { SceneLight } from '../src/light/sceneLight';
import { contactShadows } from '../src/scene/contactShadow';

/** 焼いた光（bakedLight）・決めの 1 枚（heroShot）の、形と記録の決まり */
const tris = (g: THREE.BufferGeometry, x = 0, y = 0, z = 0) => new Float32Array((g.index ? g.toNonIndexed() : g).translate(x, y, z).getAttribute('position').array);
const room = (): BakePart[] => [
  { key: 'int.wall', pos: tris(new THREE.BoxGeometry(4, 2.4, 0.12), 0, 1.2, 0) },
  { key: 'int.wall', pos: tris(new THREE.BoxGeometry(0.12, 2.4, 3), 2, 1.2, 1.5) },
  { key: 'int.floor', pos: tris(new THREE.BoxGeometry(4, 0.1, 3), 0, -0.05, 1.5) },
  { key: 'int.ceiling', pos: tris(new THREE.BoxGeometry(4, 0.1, 3), 0, 2.45, 1.5) },
  { key: 'glass', pos: tris(new THREE.BoxGeometry(1, 1, 0.006), 0, 1.2, 0) },
  { key: 'f.metal', pos: tris(new THREE.BoxGeometry(0.02, 1, 0.02), 1, 0.5, 1) },
];

describe('光の画像の割付', () => {
  it('島は画像からはみ出さず、余白を取って、重ならない', () => {
    for (const max of [2048, 512]) {
      const l = layoutBake(room(), max);
      expect(l.charts.length).toBeGreaterThan(10);
      for (const c of l.charts) {
        expect(c.x).toBeGreaterThanOrEqual(PAD);
        expect(c.x + c.w + PAD).toBeLessThanOrEqual(l.width);
        expect(c.y + c.h + PAD).toBeLessThanOrEqual(l.height);
      }
      for (const a of l.charts) for (const b of l.charts) if (a !== b) expect(a.x < b.x + b.w + PAD && b.x < a.x + a.w + PAD && a.y < b.y + b.h + PAD && b.y < a.y + a.h + PAD).toBe(false);
    }
  });
  it('頂点の位置は、島の式から元の場所に戻る。ガラスと小さい部材は画像に入れない', () => {
    const parts = room();
    const l = layoutBake(parts);
    for (const k of [4, 5]) expect(l.uv[k].every((x) => x === 0)).toBe(true);
    const uv = l.uv[0];
    for (let i = 0; i < uv.length; i += 3) {
      if (!uv[i + 2]) continue;
      const [x, y] = [uv[i] * l.width, uv[i + 1] * l.height];
      const c = l.charts.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h)!;
      const p = [0, 1, 2].map((k) => c.o[k] + (c.u[k] * (x - 0.5 - c.x)) / c.d + (c.v[k] * (y - 0.5 - c.y)) / c.d);
      for (const k of [0, 1, 2]) expect(Math.abs(p[k] - parts[0].pos[i + k])).toBeLessThan(0.002);
    }
  });
});

describe('照合値', () => {
  it('同じ形・同じ条件なら同じ。1mm 動かす・日時を変える・部材の種類を変えると変わる', () => {
    const base = bakeFingerprint(room(), { h: 12 });
    expect(bakeFingerprint(room(), { h: 12 })).toBe(base);
    expect(bakeFingerprint(room(), { h: 13 })).not.toBe(base);
    const moved = room();
    moved[0].pos[4] += 0.001;
    expect(bakeFingerprint(moved, { h: 12 })).not.toBe(base);
    const other = room();
    other[2].key = 'int.wetFloor';
    expect(bakeFingerprint(other, { h: 12 })).not.toBe(base);
  });
  it('光のファイルでない物は、読まずに断る', () => {
    expect(() => readLight(new ArrayBuffer(4))).toThrow('光のファイルではありません');
    expect(() => readLight(new TextEncoder().encode('PK\u0003\u0004 なにか別のファイル').buffer as ArrayBuffer)).toThrow('光のファイルではありません');
  });
});

describe('ガラス', () => {
  it('表裏 2 枚の面のうち片方だけを渡す（光を 2 度弱めない）', () => {
    for (const g of [new THREE.PlaneGeometry(1, 1), new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2), new THREE.PlaneGeometry(1, 1).rotateX(-1)]) {
      const front = tris(g.clone());
      const back = tris(g.clone());
      for (let t = 0; t < back.length; t += 9) for (let k = 0; k < 3; k++) [back[t + 3 + k], back[t + 6 + k]] = [back[t + 6 + k], back[t + 3 + k]];
      expect(backPane(front, 0)).not.toBe(backPane(back, 0));
    }
  });
  it('決めの 1 枚では、どちらから見ても、見えている側の面を残す（奥の面だと厚みの分だけ輪郭がずれる）', () => {
    const near = tris(new THREE.PlaneGeometry(1, 1).translate(0, 0, 0.003));
    const far = tris(new THREE.PlaneGeometry(1, 1).rotateY(Math.PI).translate(0, 0, -0.003));
    const seen = (eye: number[]) => [near, far].map((p) => !facesAway(p, 0, eye));
    expect(seen([0.4, 0.2, 2])).toEqual([true, false]);
    expect(seen([0.4, 0.2, -2])).toEqual([false, true]);
  });
  it('空の光の割合は、太陽が低いほど大きい', () => {
    expect(skyShare(0.15)).toBeGreaterThan(skyShare(0.5));
    expect(skyShare(0.5)).toBeGreaterThan(0.1);
    expect(skyShare(0.5)).toBeLessThan(0.2);
  });
});

describe('決めの 1 枚の記録', () => {
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  it('PNG に入れた日本語の記録が、そのまま読める。絵の中身は変わらない', () => {
    const text = JSON.stringify({ at: '冬至 12:00', materials: ['床: オーク 158mm'] });
    const out = pngWithText(png, 'Description', text);
    expect(pngText(out, 'Description')).toBe(text);
    expect(pngText(png, 'Description')).toBeNull();
    expect([...out.slice(-(png.length - 33))]).toEqual([...png.slice(33)]);
  });
  it('画角の縦と横は、行って戻ると同じ', () => {
    expect(verticalFov(horizontalFov(38, 16 / 9), 16 / 9)).toBeCloseTo(38, 9);
  });
});

describe('影の板（cleanShade）', () => {
  it('床から浮かせた家具の底には置かず、床の家具には置く', () => {
    const fp = (baseY: number) => ({ minX: 0, maxX: 1, minZ: 0, maxZ: 0.5, baseY, maxY: baseY + 0.5 }) as never;
    const occ = new Map([['a', [fp(0.5), fp(0.9)]]]);
    expect(contactShadows(occ, undefined, new Map([['a', 0.5]])).children).toHaveLength(1);
    expect(contactShadows(occ).children).toHaveLength(2);
  });
});

describe('部屋の明るさの倍率', () => {
  const light = (tod: string) => {
    const avg: Record<string, THREE.Vector3> = { ldk: new THREE.Vector3(0.03, 0.025, 0.018), ent: new THREE.Vector3(0.0011, 0.0009, 0.0005) };
    const s = new SceneLight({ state: { meta: { rooms: Object.keys(avg).map((id) => ({ room: { id } })) } }, design: {} } as never);
    s.pack = { conditions: { tod } } as never;
    Object.assign(s, { average: (id: string) => avg[id] ?? null });
    return s;
  };
  it('暗い部屋は持ち上げる。外から見るときは、どの部屋から出ても同じで、持ち上げない（窓が白く光らない）', () => {
    const s = light('day');
    expect(s.gain('ent').y / s.gain('ldk').y).toBeGreaterThan(15);
    for (const tod of ['day', 'evening', 'night']) expect(light(tod).gain('outside').y).toBeLessThan(2);
  });
  it('夜は昼より暗く、灯りの暖かい色を残す', () => {
    const [d, n] = [light('day').gain('ldk'), light('night').gain('ldk')];
    expect(n.y / d.y).toBeLessThan(0.6);
    expect(n.z / n.x).toBeLessThan(d.z / d.x);
  });
});

describe('昼に焼く光の色', () => {
  it('昼だけ、照明と空の色の寄りを、明るさを変えずに半分ほどにする', async () => {
    const { bakeConditions } = await import('../src/light/lightJob');
    const c = (tod: string) => ({ version: 4, tod, sun: { dir: [0, 1, 0], e: 6, color: [1, 0.9, 0.8] }, sky: { e: 0.85, color: [0.9, 0.99, 1.14] }, lamps: [{ pos: [0, 2, 0], kind: 'down', candela: 1, color: [1, 0.7, 0.33] }], strip: null, glass: 0.75 }) as never;
    const day = bakeConditions(c('day'));
    const lum = (v: number[]) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    const [r, , b] = day.lamps[0].color;
    expect(r / b).toBeLessThan((1 / 0.33) ** 0.5);
    expect(lum(day.lamps[0].color)).toBeCloseTo(lum([1, 0.7, 0.33]), 3);
    expect(day.sun.color).toEqual([1, 0.9, 0.8]);
    expect(bakeConditions(c('night')).lamps[0].color).toEqual([1, 0.7, 0.33]);
  });
});
