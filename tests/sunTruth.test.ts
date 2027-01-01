/**
 * 太陽の位置を、国立天文台 暦計算室「日の出入り」の公表値と比べる（2026 年の表。https://eco.mtk.nao.ac.jp/koyomi/dni/2026/ の s1303・s2406・s2412）。
 * 表の決まり: 出入りは太陽の上辺が地平線に一致する時刻（1 分単位）、方位は北を 0° とし東回り、高度と方位は 0.1° 単位、標高 0 m、日本標準時
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { estimatedCastersAt, sunCautions } from '../src/sun/keyNeighbors';
import { fitCasterBox } from '../src/sunstudy/shadowFit';
import { localDate, sunPosition, sunriseSunset } from '../src/sun/solar';

const TOKYO = [35.6581, 139.7414] as const;
const NAGOYA = [35.1667, 136.9167] as const;
type Row = [place: readonly [number, number], month: number, day: number, rise: string, riseAz: number, noon: string, alt: number, set: string, setAz: number];
const TABLE: Row[] = [
  [TOKYO, 3, 1, '6:11', 98.9, '11:53', 46.7, '17:36', 261.3],
  [TOKYO, 3, 10, '5:59', 94.6, '11:51', 50.2, '17:44', 265.6],
  [TOKYO, 3, 15, '5:52', 92.2, '11:50', 52.2, '17:48', 268.1],
  [NAGOYA, 6, 1, '4:39', 62.0, '11:50', 76.9, '19:01', 298.1],
  [NAGOYA, 6, 10, '4:37', 60.8, '11:52', 77.8, '19:06', 299.3],
  [NAGOYA, 6, 15, '4:37', 60.4, '11:53', 78.1, '19:08', 299.6],
  [NAGOYA, 12, 1, '6:42', 116.3, '11:41', 33.1, '16:40', 243.6],
  [NAGOYA, 12, 10, '6:49', 117.7, '11:45', 32.0, '16:40', 242.2],
  [NAGOYA, 12, 15, '6:53', 118.2, '11:47', 31.6, '16:42', 241.8],
];
const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h + m / 60;
};

const g = globalThis as { __FOCUS?: Record<string, boolean> };
beforeAll(() => void (g.__FOCUS = { sunView: true }));
afterAll(() => void delete g.__FOCUS);

describe('国立天文台の公表値との照合', () => {
  const worst = { alt: 0, az: 0, min: 0 };
  it.each(TABLE)('%s %d/%d', (p, m, d, rise, riseAz, noon, alt, set, setAz) => {
    const at = (h: number) => sunPosition(localDate(2026, m, d, h), p[0], p[1]);
    const r = sunriseSunset(2026, m, d, p[0], p[1]);
    const a = Math.abs(at(r.noon).elevation - alt);
    const z = Math.max(Math.abs(at(r.sunrise).azimuth - riseAz), Math.abs(at(r.sunset).azimuth - setAz));
    const t = 60 * Math.max(Math.abs(r.sunrise - hm(rise)), Math.abs(r.sunset - hm(set)), Math.abs(r.noon - hm(noon)));
    worst.alt = Math.max(worst.alt, a);
    worst.az = Math.max(worst.az, z);
    worst.min = Math.max(worst.min, t);
    // 依頼の合格は 0.5 度以内。影の長さの 2% を冬の朝夕でも守るには 0.2 度が要るので、そちらで見る
    expect(a).toBeLessThan(0.2);
    expect(z).toBeLessThan(0.2);
    expect(t).toBeLessThan(1);
  });
  it('冬至の前後（東京 12/20〜23）の南中高度は 30.9 度', () => {
    for (const d of [20, 21, 22, 23]) {
      const n = sunriseSunset(2026, 12, d, ...TOKYO).noon;
      expect(Math.abs(sunPosition(localDate(2026, 12, d, n), ...TOKYO).elevation - 30.9)).toBeLessThan(0.1);
    }
    if (process.env.SHOW) console.log('最大の差', worst);
  });
});

describe('影の箱（日照の画面）', () => {
  const region = { x: 3, z: -2, radius: 20, y0: -1, y1: 9 };
  it.each([[0.2, 0.3], [0.5, 2], [0.95, 4]])('太陽の高さ %f: 範囲の地面に影を落としうる所が、全部入る', (s, a) => {
    const c = Math.sqrt(1 - s * s);
    const d = { x: c * Math.cos(a), y: s, z: c * Math.sin(a) };
    const top = 25;
    const b = fitCasterBox(d, region, top);
    const cam = new THREE.OrthographicCamera(b.left, b.right, b.top, b.bottom, b.near, b.far);
    cam.position.set(...b.position);
    cam.lookAt(...b.target);
    cam.updateMatrixWorld();
    for (let i = 0; i < 12; i++) {
      const t = (i / 12) * 2 * Math.PI;
      const ground = new THREE.Vector3(region.x + 19.9 * Math.cos(t), 0, region.z + 19.9 * Math.sin(t));
      // 地面の点と、そこから太陽へ向かって、いちばん高い物の上を越えるまで
      for (const y of [0, top * 0.5, top]) {
        const q = ground.clone().addScaledVector(new THREE.Vector3(d.x, d.y, d.z), y / d.y).project(cam);
        for (const k of [q.x, q.y, q.z]) expect(Math.abs(k)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('推定の注意', () => {
  const box = (e: number, n: number, height: number, more = {}) => ({ ring: [{ e: e - 4, n: n - 4 }, { e: e + 4, n: n - 4 }, { e: e + 4, n: n + 4 }, { e: e - 4, n: n + 4 }], height, source: 'gsi', heightKind: 'estimated' as const, ...more });
  const target = [{ e: -5, n: -5 }, { e: 5, n: -5 }, { e: 5, n: 5 }, { e: -5, n: 5 }];
  it('いま影が敷地に届いている建物だけを数え、現地で確かめた建物は推定に入れない', () => {
    const list = [box(0, -14, 7), box(0, -14, 7, { heightKind: undefined, source: 'osm' }), box(0, -14, 7, { confirmed: true }), box(0, 20, 7), box(0, -60, 7), box(0, -14, 7, { hidden: true })];
    expect(estimatedCastersAt(list, target, 180, 31)).toEqual({ casters: 3, estimated: 1 });
    // 太陽が高ければ届かない・日没後は数えない
    expect(estimatedCastersAt(list, target, 180, 78).casters).toBe(0);
    expect(estimatedCastersAt(list, target, 180, -3).casters).toBe(0);
  });
  it('推定が影に効いていないときは、何も出さない', () => {
    expect(sunCautions({ casters: 4, estimated: 0, north: 'drawing', site: true })).toEqual([]);
    expect(sunCautions({ casters: 4, estimated: 2, north: 'guess', site: true })).toEqual(['真北は推定（図面の上を北としています）', '周辺の高さは推定（いま影を落とす 4 棟のうち 2 棟）']);
  });
});
