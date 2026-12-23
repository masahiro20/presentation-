// 想定の街並み・場所の種類（都心・傾斜地・農地・写真や道の線が取れない所）と、家・庭まわりの決まり
import { afterEach, describe, expect, it } from 'vitest';
import { drawTown } from '../src/town/draw';
import { fieldAt } from '../src/town/fields';
import { inRing } from '../src/town/geom';
import { roadsFromTile } from '../src/town/gsiRoads';
import { kindOf, schoolBuildings } from '../src/town/kind';
import { readSolar } from '../src/town/photoRead';
import { planTown, type TownPlan } from '../src/town/plan';
import { roadDist } from '../src/town/roadField';
import type { EN, Photo, TownBuilding, TownInput } from '../src/town/types';

const rect = (e: number, n: number, w: number, d: number): EN[] => [{ e, n }, { e: e + w, n }, { e: e + w, n: n + d }, { e, n: n + d }];
const G = globalThis as Record<string, unknown>;
const without = <T,>(name: string, f: () => T): T => {
  G[`__NO_${name}`] = true;
  try {
    return f();
  } finally {
    delete G[`__NO_${name}`];
  }
};
afterEach(() => Object.keys(G).filter((k) => k.startsWith('__NO_')).forEach((k) => delete G[k]));

function photo(paint?: (e: number, n: number) => [number, number, number]): Photo {
  const w = 400;
  const data = new Uint8ClampedArray(w * w * 4);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) data.set([...(paint?.((x + 0.5) / 2 - 100, 100 - (y + 0.5) / 2) ?? [150, 145, 135]), 255], (y * w + x) * 4);
  return { data, width: w, height: w, west: -100, east: 100, south: -100, north: 100 };
}
const row = (over: Partial<TownBuilding> = {}): TownBuilding[] =>
  [-4, -3, -2, -1, 1, 2, 3, 4].flatMap((i) => [
    { id: `n${i}`, ring: rect(i * 14 - 4.5, 7, 9, 7.5), baseY: 0, bottomY: -0.3, height: 7.5, eave: 5.8, ridge: 7.5, storeys: 2, usage: '住宅', ...over },
    { id: `s${i}`, ring: rect(i * 14 - 4.5, -15, 9, 7), baseY: 0, bottomY: -0.3, height: 7.5, eave: 5.8, ridge: 7.5, storeys: 2, usage: '住宅', ...over },
  ]);
const ROAD = { pts: [{ e: -90, n: 0 }, { e: 90, n: 0 }], width: 4.5 };
const EDGES = [[{ e: -90, n: 2.5 }, { e: 90, n: 2.5 }], [{ e: -90, n: -2.5 }, { e: 90, n: -2.5 }]];
const input = (over: Partial<TownInput> = {}): TownInput => ({ radius: 90, buildings: row(), roads: [ROAD], edges: EDGES, photo: photo(), site: rect(-6, 4, 12, 14), house: null, groundY: () => 0, ...over });

describe('建物の種類の見分け', () => {
  const b = (w: number, d: number, height: number, over: Partial<TownBuilding> = {}) => ({ ring: rect(0, 0, w, d), height, ...over });
  it('用途があれば用途から、無ければ国土地理院の種別・大きさ・階数から', () => {
    expect(kindOf(b(10, 8, 7.5, { usage: '住宅', storeys: 2 })).cls).toBe('house');
    expect(kindOf(b(20, 14, 30, { usage: '共同住宅', storeys: 10 })).cls).toBe('apartment');
    expect(kindOf(b(20, 14, 30, { usage: '業務施設', storeys: 8 })).cls).toBe('office');
    expect(kindOf(b(30, 20, 9, { usage: '運輸倉庫施設' })).cls).toBe('works');
    expect(kindOf(b(10, 8, 7.5, { usage: '店舗等併用住宅', storeys: 2 }))).toEqual({ cls: 'house', storefront: true });
    expect(kindOf(b(10, 8, 7, { label: '普通建物' })).cls).toBe('house');
    expect(kindOf(b(20, 16, 6.5, { label: '普通建物' })).cls).toBe('works');
    expect(kindOf(b(18, 14, 35, { label: '高層建物' })).cls).toBe('apartment');
    expect(kindOf(b(6, 3, 3, { label: '普通建物' })).cls).toBe('shed');
    expect(kindOf(b(12, 3, 3, { label: '無壁舎' })).cls).toBe('canopy');
    // 郡部の大きな母屋は家のまま。都心の高い建物は家にしない
    expect(kindOf(b(20, 14, 7.5, { label: '普通建物', storeys: 2 })).cls).toBe('house');
    expect(kindOf(b(9, 9, 16, { label: '普通建物' }), { dense: 0.5 }).cls).not.toBe('house');
    expect(without('townKind', () => kindOf(b(20, 14, 30, { usage: '共同住宅' })).cls)).toBe('house');
  });
  it('学校の記号のそばの大きな建物と、つながる棟を学校にする。離れた家はしない', () => {
    const l = [
      { id: 'a', ring: rect(0, 0, 50, 12), height: 14 },
      { id: 'gym', ring: rect(55, 0, 25, 20), height: 10 },
      { id: 'home', ring: rect(20, -30, 9, 8), height: 7 },
    ];
    expect([...schoolBuildings(l, [{ p: { e: 25, n: 20 }, kind: 'school' }])].sort()).toEqual(['a', 'gym']);
    expect(schoolBuildings(l, [{ p: { e: 25, n: 20 }, kind: 'temple' }]).size).toBe(0);
  });
  it('壁の無い屋根は、柱だけで窓を付けない。工場に住宅の窓・バルコニーを付けない', () => {
    const p = planTown(input({ buildings: [{ ...row()[0], id: 'c', height: 2.6, eave: undefined, ridge: undefined, usage: undefined, label: '無壁舎' }, { ...row()[2], id: 'w', ring: rect(20, 7, 26, 18), usage: '工場' }] }));
    const [c, w] = p.houses;
    expect(c.panes.length).toBe(0);
    expect(c.boxes.every((x) => x.part === 'post')).toBe(true);
    expect(w.boxes.some((x) => /balcony|aircon/.test(x.part))).toBe(false);
  });
  it('家の広い外壁には、階ごとに窓が 1 つはある（のっぺらぼうの面を残さない）', () => {
    for (const h of planTown(input()).houses)
      h.ring.forEach((a, i) => {
        const b2 = h.ring[(i + 1) % 4];
        const L = Math.hypot(b2.e - a.e, b2.n - a.n);
        const u = { e: (b2.e - a.e) / L, n: (b2.n - a.n) / L };
        const on = h.panes.filter((w) => Math.abs((w.c.e - a.e) * u.n - (w.c.n - a.n) * u.e) < 0.2);
        expect(on.length, h.id).toBeGreaterThan(0);
        expect(on.some((w) => w.y > h.baseY + h.floorH - 0.2), h.id).toBe(true);
      });
  });
});

describe('傾斜地', () => {
  // 北へ 12% の上り坂に、谷側の高さで建つ家
  const slope = (_: number, n: number) => n * 0.12;
  const hill = (): TownInput => input({ groundY: slope, buildings: row().map((b) => { const lo = Math.min(...b.ring.map((p) => p.n * 0.12)); return { ...b, baseY: lo + 0.3, bottomY: lo - 0.3 }; }) });
  const buried = (p: TownPlan) => p.houses.flatMap((h) => h.panes.map((w) => slope(w.c.e, w.c.n) - w.y)).filter((d) => d > 0.05).length;
  it('窓が地面に埋まらない。玄関は地面の高さ', () => {
    const p = planTown(hill());
    expect(buried(p)).toBe(0);
    for (const h of p.houses) if (h.door) expect(h.baseY - slope(h.door.p.e, h.door.p.n)).toBeGreaterThan(-1.3);
    // 屋根の高さは影の計算の形のまま
    for (const h of p.houses) expect(Math.max(...h.roofs.map((r) => r.ridgeY))).toBeCloseTo(Math.min(...h.ring.map((q) => q.n * 0.12)) + 0.3 + 7.5, 1);
  });
  it('段の低い側は擁壁になる。擁壁・階段・庭の敷物は、道にも敷地にも入らない。塀は宙に浮かない', () => {
    const i = hill();
    const p = planTown(i);
    const re = p.street.boxes.filter((b) => b.part === 'retain');
    expect(re.length).toBeGreaterThan(3);
    const corners = (b: { c: EN; u: EN; lx: number; lz: number }) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => ({ e: b.c.e + (b.u.e * s * b.lx - b.u.n * t * b.lz) / 2, n: b.c.n + (b.u.n * s * b.lx + b.u.e * t * b.lz) / 2 }));
    for (const b of p.street.boxes.filter((x) => /retain|step|storage/.test(x.part)))
      for (const q of corners(b)) {
        expect(roadDist(p.field!, q), b.part).toBeLessThan(0.45);
        expect(inRing(q, i.site!), b.part).toBe(false);
      }
    for (const b of p.street.boxes.filter((x) => /fence|gate|retain|storage/.test(x.part) && x.lz > 0.1 && x.ly > 0.2)) for (const q of corners(b)) if (!re.some((r) => r !== b && Math.hypot(r.c.e - q.e, r.c.n - q.n) < Math.hypot(r.lx, r.lz) / 2 + 0.3)) expect(b.y - slope(q.e, q.n), b.part).toBeLessThan(0.12);
    expect(without('townTerrace', () => planTown(hill())).street.boxes.some((b) => b.part === 'retain')).toBe(false);
  });
  it('平らな所では、擁壁も階段も作らない', () => {
    expect(planTown(input()).street.boxes.some((b) => /retain|step/.test(b.part))).toBe(false);
  });
});

describe('庭まわり', () => {
  it('敷物・木・物置は、道・計画の敷地・ほかの家に入らない', () => {
    const i = input();
    const p = planTown(i);
    expect(p.street.patches.length).toBeGreaterThan(20);
    for (const q of p.street.patches) {
      const c = { e: q.pts.reduce((a, v) => a + v.e, 0) / 4, n: q.pts.reduce((a, v) => a + v.n, 0) / 4 };
      expect(roadDist(p.field!, c)).toBeLessThan(0.15);
      for (const v of [...q.pts, c]) expect(inRing(v, i.site!)).toBe(false);
    }
    for (const t of p.street.trees) {
      expect(roadDist(p.field!, t)).toBeLessThan(0);
      for (const h of p.houses) expect(inRing(t, h.ring)).toBe(false);
    }
    expect(p.street.boxes.some((b) => b.part === 'storage')).toBe(true);
  });
  it('庭の写真が緑なら芝、灰色なら芝にしない（道側・狭い所）', () => {
    const count = (c: [number, number, number]) => planTown(input({ photo: photo((_, n) => (Math.abs(n) < 2.5 ? [150, 146, 140] : c)) })).street.patches.filter((q) => q.kind === 3).length;
    expect(count([96, 128, 66])).toBeGreaterThan(count([150, 146, 140]) * 2);
  });
});

describe('農地・歩行者の道・水面', () => {
  const spots = [{ p: { e: 40, n: 50 }, kind: 'paddy' as const }];
  const g: [number, number, number] = [140, 132, 112];
  it('田の記号から、道と家に当たるまでを農地にする。うね・あぜは道・敷地に入らない', () => {
    const i = input({ spots, photo: photo((_, n) => (Math.abs(n) < 2.5 ? [150, 146, 140] : g)) });
    const p = planTown(i);
    expect(fieldAt(p.fields, { e: 40, n: 50 })).toBe(1);
    expect(fieldAt(p.fields, { e: 0, n: 0 })).toBe(0);
    expect(fieldAt(p.fields, { e: 14, n: 10 })).toBe(0);
    expect(fieldAt(p.fields, { e: 0, n: -40 })).toBe(0);
    expect(p.rows.length).toBeGreaterThan(20);
    for (const r of [...p.rows, ...p.banks]) for (const q of [r.a, r.b]) {
      expect(roadDist(p.field!, q)).toBeLessThan(0);
      expect(inRing(q, i.site!)).toBe(false);
    }
    expect(without('townFields', () => planTown(i)).rows.length).toBe(0);
    expect(planTown(input()).rows.length).toBe(0);
  });
  it('歩行者だけの道に、電柱・白線を付けない', () => {
    const foot = (f: boolean): TownInput => input({ roads: [ROAD, { pts: [{ e: -85, n: 30 }, { e: 85, n: 30 }], width: 3, foot: f }] });
    const near = (p: TownPlan) => p.street.poles.filter((q) => Math.abs(q.p.n - 30) < 4).length;
    expect(near(planTown(foot(true)))).toBe(0);
    expect(near(without('townFoot', () => planTown(foot(true))))).toBeGreaterThan(0);
  });
  it('タイルから、田の記号・学校の記号・水面・歩行者の道を読む（施設の名前は持たない）', () => {
    const f = (type: number, props: Record<string, string | number>, ring: [number, number][]) => ({ type, props, rings: [ring] });
    const L = (name: string, features: ReturnType<typeof f>[]) => ({ name, extent: 4096, features });
    const d = roadsFromTile(
      {
        RdCL: L('RdCL', [f(2, { vt_code: 2701, vt_rnkwidth: '3m-5.5m未満' }, [[0, 0], [4096, 4096]]), f(2, { vt_code: 2721 }, [[0, 0], [4096, 4096]]), f(2, { vt_code: 2704 }, [[0, 0], [4096, 4096]])]),
        WA: L('WA', [f(3, { vt_code: 5000 }, [[0, 0], [400, 0], [400, 400]])]),
        Anno: L('Anno', [f(1, { vt_code: 6311 }, [[2000, 2000]]), f(1, { vt_code: 3213, vt_text: '架空の学校' }, [[2000, 2000]]), f(1, { vt_code: 110 }, [[2000, 2000]])]),
      },
      58190, 25806, 16, 35.6, 139.6, 1e7,
    );
    expect(d.roads.map((r) => !!r.foot)).toEqual([false, true]);
    expect(d.roads[1].width).toBeLessThanOrEqual(3);
    expect(d.water.length).toBe(1);
    expect(d.spots.map((s) => s.kind)).toEqual(['paddy', 'school']);
    expect(JSON.stringify(d.spots)).not.toContain('架空');
  });
});

describe('データが取れない所', () => {
  it('写真が無くても、道の線があれば地面に道を描く。屋根の色は写真からとは言わない', () => {
    const i = input({ photo: null });
    const p = planTown(i);
    expect(drawTown(p, i).ground).toBeTruthy();
    expect(p.summary.roofColorFromPhoto).toBe(0);
    expect(p.summary.treesFromPhoto).toBe(0);
    expect(without('townBlank', () => drawTown(planTown(i), i).ground)).toBeNull();
  });
  it('道の線が無くても、家と庭が作れて壊れない', () => {
    const i = input({ roads: [], edges: [] });
    const t = drawTown(planTown(i), i);
    expect(t.ground).toBeTruthy();
    expect(t.stats.triangles).toBeGreaterThan(1000);
  });
});

describe('太陽光パネルは、写真から読めるときだけ', () => {
  const r = { c: { e: 0, n: 0 }, u: { e: 1, n: 0 }, long: 12, short: 9 };
  const roof = (e: number, n: number): [number, number, number] | null => (Math.abs(e) < 6 && Math.abs(n) < 4.5 ? (n < 0 ? [165, 160, 155] : [120, 117, 114]) : null);
  it('南の面の、暗く青い長方形を読む', () => {
    const s = readSolar(photo((e, n) => (Math.abs(e) < 3.5 && n < -0.9 && n > -3.5 ? [42, 50, 72] : roof(e, n) ?? [150, 145, 135])), r, false)!;
    expect(s).toBeTruthy();
    expect(s.s1 - s.s0).toBeGreaterThan(5.5);
    expect(s.s1 - s.s0).toBeLessThan(8.5);
    expect(Math.max(s.t0, s.t1)).toBeLessThan(0);
  });
  it('暗い屋根・影・北の面・茶色のしみは、パネルにしない', () => {
    expect(readSolar(photo((e, n) => roof(e, n) ?? [150, 145, 135]), r, false)).toBeNull();
    expect(readSolar(photo((e, n) => (roof(e, n) ? [48, 52, 62] : [150, 145, 135])), r, false)).toBeNull();
    expect(readSolar(photo((e, n) => (Math.abs(e) < 3.5 && n > 0.9 && n < 3.5 ? [42, 50, 72] : roof(e, n) ?? [150, 145, 135])), r, false)).toBeNull();
    expect(readSolar(photo((e, n) => (Math.abs(e) < 3.5 && n < -0.9 && n > -3.5 ? [72, 58, 45] : roof(e, n) ?? [150, 145, 135])), r, false)).toBeNull();
  });
});
